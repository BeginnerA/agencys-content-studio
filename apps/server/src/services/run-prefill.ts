/**
 * 运行入参预填服务（输入预填 + 视频覆盖合法档位）。
 *
 * 治理「选模板 → 填 inputs → 覆盖参数」里系统本已知/可确定推导却逼用户手填的缺口：
 *   - 输入预填：按「上次同模板 run 真实入参（Tier A 精确复用）+ 项目 brief（Tier B 白名单放置）」预填；
 *   - 视频覆盖：清晰度/时长覆盖项按能力真源表给合法档位（时长边界为主，域对齐防 400）。
 *
 * 纪律（对齐既有真源，不降级）：
 *   - **零成本**：纯 DB 读取 + 静态真源表推导，不发起任何 LLM / 网络调用
 *     （区别于「一句话任务」解析链——那条至多走一次文本模型补全，本服务不走）。
 *   - **不猜测 / 不误填**：媒体类（files/publications）输入不从历史 run 复用；brief 仅放置原文、不改写。
 *   - **可追溯**：每个自动值携 `source`（template_default / last_run / brief / caps_suggest），前端标注来源。
 *   - **不改执行契约**：仅产出建 run 前表单候选值；`_params` 三层叠加语义零触碰。
 */
import { and, desc, eq, isNull } from 'drizzle-orm'
import { db } from '../db'
import { apiConfigs, pipelineRuns, projects } from '../db/schema'
import { loadTemplate } from '../pipeline/loader'
import type { Template, TemplateInputDef } from '../pipeline/types'
import type { CapsResolution, VideoResolutionConsumption } from '../adapters/video-capabilities'
import { resolveVideoInstanceCapabilities } from './creation-chat/preflight'
import { createLogger } from '../logger'
import { parseJsonObjectColumn } from './json-column'
import { validateRunParams } from './run-params'
import { resolveEffectiveVoice, templateHasTts, type VoiceInfo } from './voice-effective'

const log = createLogger('run-prefill')

export type PrefillSource = 'template_default' | 'last_run' | 'brief'

export interface PrefillInputValue {
  value: string | number | boolean
  source: PrefillSource
}

/** 视频覆盖候选（域对齐：可选项 = 能力真源背书档位，不再与手抄白名单求交后回落） */
export interface VideoOverride {
  providerKey: string
  model: string
  /** 合法时长档位（秒，升序）——用于收窄时长数字输入 min/max */
  durations: number[]
  defaultDuration: number
  /** 该端点如何消费画质：tier=按档位、wh=只认像素尺寸、ignored=请求体不读该字段 */
  consumption: VideoResolutionConsumption
  /** 覆盖下拉实际可选项 = 能力背书档位；非档位端点为空集（界面不提供档位选择，也不虚构档位） */
  selectableResolutions: CapsResolution[]
  /** 推荐默认（仅当 ∈ selectableResolutions 否则 null） */
  defaultResolution: CapsResolution | null
  source: 'caps_suggest'
}

/**
 * 配音声线预填块：生效声线 + 来源 + 候选 + 人设性别推导（见 voice-effective 服务），
 * 并附带上次 run 的集级覆盖声线（仅作候选提示，不自动回填生效值）。
 * 模板无配音步骤 → null（非配音模板零影响）。
 */
export interface PrefillVoice extends VoiceInfo {
  lastRunVoice: string | null
}

export interface PrefillResult {
  projectId: number
  templateKey: string
  inputs: Record<string, PrefillInputValue>
  lastRunId: number | null
  overrides: { video: VideoOverride | null; voice: PrefillVoice | null }
}

/** 资源不存在（路由层转 404） */
export class PrefillError extends Error {
  constructor(
    public code: 'template_not_found' | 'project_not_found',
    message: string,
  ) {
    super(message)
    this.name = 'PrefillError'
  }
}

/** 连续性保留键：预填永不复用（with_continuity 一律重置 false；continuity_context 为 files 已被媒体排除，双保险） */
const CONTINUITY_KEYS = ['with_continuity', 'continuity_context'] as const

/** brief 放置白名单：key 或 label 命中其一（大小写不敏感）方视为「可承接项目简介」的文本输入 */
const BRIEF_RE =
  /(简介|主题|选题|方向|标题|文案|大纲|梗概|idea|topic|theme|title|brief|description|summary|outline|synopsis)/i

function isMediaInput(inp: TemplateInputDef): boolean {
  return inp.kind === 'files' || inp.kind === 'publications'
}


/** 按输入 kind 归一标量值（int/float→number、bool→boolean、其余→string；multi_select 数组值由 usableScalar 拦在预填之外） */
function coerce(v: unknown, inp: TemplateInputDef): string | number | boolean {
  if (inp.kind === 'int' || inp.kind === 'float') {
    const n = Number(v)
    return Number.isFinite(n) ? n : 0
  }
  if (inp.kind === 'bool') return v === true || v === 'true'
  return typeof v === 'string' ? v : String(v)
}

/** 有效值判定：非空标量（跳过 undefined/null/空串/对象/数组） */
/**
 * prefill 的 draft 查询参数解析（当前表单草稿 JSON → 标量入料集）：
 * 下划线前缀键与容器值不进草稿（run 级覆盖与媒体选择不属草稿语义，防伪造来源）；
 * 任何非法形态宽容返回空集——prefill 是咨询面，不因草稿写法报错。
 */
export function parsePrefillDraft(raw: string | undefined | null): Record<string, unknown> {
  if (!raw) return {}
  let obj: unknown
  try {
    obj = JSON.parse(raw)
  } catch {
    return {}
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {}
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (!k || k.startsWith('_') || k.length > 64) continue
    if (!usableScalar(v)) continue
    if (typeof v === 'string' && v.length > 512) continue
    out[k] = v
  }
  return out
}

function usableScalar(v: unknown): boolean {
  if (v === undefined || v === null) return false
  if (typeof v === 'object') return false
  if (typeof v === 'string' && v.trim() === '') return false
  return true
}

/** 解析有效视频实例档位（project.settings.video 优先，回落默认 video 实例），消费与规划/预检同一能力解析出口 */
async function resolveVideoOverride(
  template: Template,
  settingsVideo: Record<string, unknown> | null,
): Promise<VideoOverride | null> {
  const usesVideo = template.steps.some((s) => s.action === 'ai_video' || s.action === 'ffmpeg_merge')
  if (!usesVideo) return null

  let providerKey = ''
  let model = ''
  let extra: Record<string, unknown> = {}
  if (settingsVideo && typeof settingsVideo.provider === 'string' && typeof settingsVideo.model === 'string') {
    providerKey = settingsVideo.provider.trim()
    model = settingsVideo.model.trim()
  }
  if (!providerKey || !model) {
    const [inst] = await db
      .select({ providerKey: apiConfigs.providerKey, model: apiConfigs.model, extra: apiConfigs.extra })
      .from(apiConfigs)
      .where(and(eq(apiConfigs.serviceType, 'video'), eq(apiConfigs.isDefault, 1)))
      .limit(1)
    if (inst) {
      providerKey = inst.providerKey
      model = inst.model ?? ''
      extra = parseJsonObjectColumn<Record<string, unknown>>(inst.extra, {})
    }
  } else {
    // settings.video 指向具体 provider/model 时也回查同型号实例的扩展参数，实例声明优先于平台背书表
    const [inst] = await db
      .select({ extra: apiConfigs.extra })
      .from(apiConfigs)
      .where(
        and(
          eq(apiConfigs.serviceType, 'video'),
          eq(apiConfigs.providerKey, providerKey),
          eq(apiConfigs.model, model),
        ),
      )
      .orderBy(desc(apiConfigs.isDefault), desc(apiConfigs.isActive))
      .limit(1)
    if (inst) extra = parseJsonObjectColumn<Record<string, unknown>>(inst.extra, {})
  }
  if (!providerKey || !model) return null

  const capability = resolveVideoInstanceCapabilities(providerKey, model, extra)
  const caps = capability.modelCaps
  if (!caps) return null // 未登记模型且无合法实例声明 → 不背书（前端回退手填）

  // 不按档位消费的端点（像素尺寸/请求体不读该字段）没有「合法档位」可给：给空集而不是拿全量档冒充。
  const tierConsuming = capability.resolutionConsumption === 'tier'
  const selectable = tierConsuming ? [...caps.resolutions] : []
  const defaultResolution = caps.defaultResolution && selectable.includes(caps.defaultResolution) ? caps.defaultResolution : null
  return {
    providerKey,
    model,
    durations: caps.durations,
    defaultDuration: caps.defaultDuration,
    consumption: capability.resolutionConsumption,
    selectableResolutions: selectable,
    defaultResolution,
    source: 'caps_suggest',
  }
}

/**
 * 依 (projectId, templateKey) 解析预填候选值。
 * 输入值优先级（后覆盖前，逐 key 记最终 source）：template_default < last_run < brief。
 * template/project 不存在 → 抛 PrefillError（路由转 404）。
 */
export async function resolveRunPrefill(
  projectId: number,
  templateKey: string,
  draft?: Record<string, unknown>,
): Promise<PrefillResult> {
  let template: Template
  try {
    template = loadTemplate(templateKey)
  } catch {
    throw new PrefillError('template_not_found', `模板「${templateKey}」不存在`)
  }

  const [proj] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)))
    .limit(1)
  if (!proj) throw new PrefillError('project_not_found', `项目 #${projectId} 不存在`)

  const inputs: Record<string, PrefillInputValue> = {}
  const defaults = (template.defaults ?? {}) as Record<string, unknown>

  // ① template_default（模板声明级，兼容旧 defaults[key]）；连续性开关强制重置 false（不继承模板真值以外的任何来源）
  for (const inp of template.inputs) {
    if (isMediaInput(inp)) continue
    if ((CONTINUITY_KEYS as readonly string[]).includes(inp.key)) {
      if (inp.key === 'with_continuity') inputs['with_continuity'] = { value: false, source: 'template_default' }
      continue
    }
    const d = inp.default !== undefined ? inp.default : defaults[inp.key]
    if (usableScalar(d)) inputs[inp.key] = { value: coerce(d, inp), source: 'template_default' }
  }

  // ② last_run（最近一条 input 可解析的同模板 run 的精确标量值复用；媒体类 / 内部键 _ 前缀排除）
  let lastRunId: number | null = null
  let lastRunVoice: string | null = null
  const runRows = await db
    .select({ id: pipelineRuns.id, input: pipelineRuns.input })
    .from(pipelineRuns)
    .where(and(eq(pipelineRuns.projectId, projectId), eq(pipelineRuns.templateKey, templateKey)))
    .orderBy(desc(pipelineRuns.updatedAt))
    .limit(10)
  for (const r of runRows) {
    const parsed = parseJsonObjectColumn<Record<string, unknown> | null>(r.input, null)
    if (!parsed) continue
    lastRunId = r.id
    for (const inp of template.inputs) {
      // 媒体类 / 连续性保留键不复用（默认/last_run/客户端 prefill 均不可带回连续性批准）
      if (isMediaInput(inp) || (CONTINUITY_KEYS as readonly string[]).includes(inp.key)) continue
      const v = parsed[inp.key]
      if (!usableScalar(v)) continue
      inputs[inp.key] = { value: coerce(v, inp), source: 'last_run' }
    }
    // 上次 run 的集级覆盖声线：只作候选提示（绝不自动进本集 _params，防临时选择污染）
    const rp = validateRunParams(parsed['_params']).params
    if (typeof rp.audio?.voice === 'string' && rp.audio.voice) lastRunVoice = rp.audio.voice
    break // 仅取最近一条可解析 run
  }

  // ③ brief（白名单命中的仍为空 text 输入 → 放置项目简介原文，不改写；无 brief 回落项目名）
  const briefText = (proj.brief && proj.brief.trim()) || (proj.name && proj.name.trim()) || ''
  if (briefText) {
    for (const inp of template.inputs) {
      if (inp.kind !== 'text') continue
      if (inputs[inp.key]) continue // 已有 default / last_run 值不覆盖
      const hay = `${inp.key} ${inp.label ?? ''}`
      if (BRIEF_RE.test(hay)) inputs[inp.key] = { value: briefText, source: 'brief' }
    }
  }

  // ④ 视频覆盖合法档位
  const settingsJson = parseJsonObjectColumn<Record<string, unknown> | null>(proj.settings, null)
  const settingsVideo =
    settingsJson && settingsJson.video && typeof settingsJson.video === 'object' && !Array.isArray(settingsJson.video)
      ? (settingsJson.video as Record<string, unknown>)
      : null
  const video = await resolveVideoOverride(template, settingsVideo)

  // ⑤ 配音声线块（仅含 tts 步骤的模板；人设性别按预填后的输入值试算，供启动表单展示生效值与候选）
  let voice: PrefillVoice | null = null
  if (templateHasTts(template)) {
    const draftInput: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(inputs)) draftInput[k] = v.value
    // 表单当前草稿盖在候选值之上（仅影响声线块的人设试算，不改动 inputs 候选）：
    // 手播出镜人物即触发性别推荐，不必等历史 run 或预设值成形
    for (const [k, v] of Object.entries(draft ?? {})) draftInput[k] = v
    try {
      voice = { ...(await resolveEffectiveVoice({ projectId, template, input: draftInput })), lastRunVoice }
    } catch (err) {
      // 声线解析失败不拖垮整个预填（表单回退自由文本 + 服务端启动闸兜底），但降级须留痕可回溯
      log.warn('预填声线块解析失败，本表单静默缺省声线块', { templateKey, message: (err as Error)?.message ?? String(err) })
      voice = null
    }
  }

  return { projectId, templateKey, inputs, lastRunId, overrides: { video, voice } }
}
