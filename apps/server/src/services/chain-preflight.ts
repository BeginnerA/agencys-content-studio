/**
 * 链路可执行性预检（只读、零外发、零写库）。
 *
 * 与执行链共用同一套端点解析函数（resolveEndpoint / resolveImageRoute / resolveLlmEndpoint /
 * resolveAudioEndpoint）与同一份设置合并（mergeRunSettings），在起跑前回答：
 * 这条 run 将要执行的每个通道，能否落到一个当前可执行（型号受适配器支持且未退场）的实例上。
 * 调用点覆盖建 run 咽喉（createRunRow）、续跑、单步/级联重跑、审批闸放行、参数热调与换配置。
 */
import { eq } from 'drizzle-orm'
import { db } from '../db'
import { pipelineRuns, pipelineSteps, projects, type PipelineRun } from '../db/schema'
import { loadTemplate } from '../pipeline/loader'
import { evaluateWhen } from '../pipeline/refs'
import { mergeRunSettings, type RunSettings } from '../pipeline/run-settings'
import type { Template, TemplateStepDef } from '../pipeline/types'
import { modelExecutability } from '../adapters/model-executability'
import { resolveEndpoint, resolveImageRoute } from '../adapters/provider'
import { getVideoAdapter } from '../adapters/video'
import { pinOf } from './endpoint-pin'
import { resolveFfmpeg } from './ffmpeg'
import { resolveLlmEndpoint } from './llm'
import { validateRunParams } from './run-params'
import { stepDisplayTitle } from './creation-chat/agent-tool-schemas'

export type ChainIssueCode = 'channel_unconfigured' | 'model_unsupported' | 'model_retired' | 'frame_unsupported' | 'ffmpeg_missing'

export interface ChainIssue {
  code: ChainIssueCode
  channel: string
  /** 触发该问题的步骤 key；整链级问题（如 easy 配方端点）为 null */
  stepKey: string | null
  providerKey?: string
  model?: string
  message: string
}

type Channel = 'video' | 'image' | 'llm' | 'ffmpeg'

/**
 * 通道 → 动作映射。音频（tts）不在预检内：配音有独立的生效声线启动闸（voice-effective，
 * 含无实例确认语义与声线候选核验），这里重复判会把其「无实例可确认」契约误纠成缺配置。
 */
const ACTION_CHANNEL: Readonly<Record<string, Channel>> = {
  ai_video: 'video',
  ai_image: 'image',
  ai_text: 'llm',
  research: 'llm',
  ffmpeg_merge: 'ffmpeg',
}

export interface PreflightArgs {
  template: Template
  input: Record<string, unknown>
  projectId: number
  chainKind?: 'easy' | 'route' | null
  /** 只校验这些步骤（续跑=未终态步骤；单步重跑=目标步；缺省=全部将执行步骤） */
  onlyStepKeys?: string[]
}

interface ChannelSettings {
  provider?: string
  model?: string
  pin?: ReturnType<typeof pinOf>
}

function channelSettingsOf(settings: Record<string, unknown> | undefined): ChannelSettings {
  const provider = typeof settings?.['provider'] === 'string' && settings['provider'].trim() ? settings['provider'].trim() : undefined
  const model = typeof settings?.['model'] === 'string' && settings['model'].trim() ? settings['model'].trim() : undefined
  return { provider, model, pin: pinOf(settings) }
}

/** 读取项目 settings 的四组通道块（坏 JSON / 非对象容错为空） */
export async function loadProjectSettings(projectId: number): Promise<RunSettings> {
  const rows = await db.select({ settings: projects.settings }).from(projects).where(eq(projects.id, projectId)).limit(1)
  let obj: Record<string, unknown> = {}
  try {
    const parsed = rows[0]?.settings ? JSON.parse(rows[0].settings) : {}
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) obj = parsed as Record<string, unknown>
  } catch {
    obj = {}
  }
  const pick = (k: string): Record<string, unknown> | undefined => {
    const v = obj[k]
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
  }
  return { llm: pick('llm'), image: pick('image'), video: pick('video'), audio: pick('audio') }
}

/** 步骤是否会执行：input 条件可静态求值；含 steps.*.count 的条件保守视为将执行 */
function stepActive(def: TemplateStepDef, input: Record<string, unknown>): boolean {
  const exprs = [
    ...(Array.isArray(def.when) ? def.when : def.when ? [def.when] : []),
    ...(def.when_any ?? []),
  ]
  if (exprs.some((e) => /\bsteps\./.test(e))) return true
  try {
    return evaluateWhen(def.when, def.when_any, { runInput: input, stepOutputs: new Map() })
  } catch {
    return true
  }
}

async function easyRecipeIssues(input: Record<string, unknown>): Promise<ChainIssue[]> {
  const raw = input['recipe']
  if (typeof raw !== 'string' || !raw.trim()) return []
  let recipe: Record<string, unknown>
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return []
    recipe = parsed as Record<string, unknown>
  } catch {
    return []
  }
  const endpoints = recipe['endpoints']
  if (!endpoints || typeof endpoints !== 'object' || Array.isArray(endpoints)) return []
  const issues: ChainIssue[] = []
  for (const service of ['video', 'image', 'audio', 'music'] as const) {
    const pinRaw = (endpoints as Record<string, unknown>)[service]
    if (!pinRaw || typeof pinRaw !== 'object' || Array.isArray(pinRaw)) continue
    const pin = pinRaw as { configId?: number; configHash?: string; provider?: string; model?: string }
    if (typeof pin.configId !== 'number' || typeof pin.provider !== 'string') continue
    try {
      const ep = await resolveEndpoint(service, pin.provider, { configId: pin.configId, configHash: String(pin.configHash ?? '') })
      const ex = modelExecutability(service, ep.providerKey, pin.model ?? ep.model)
      if (!ex.executable) {
        issues.push({ code: ex.code! === 'model_retired' ? 'model_retired' : 'model_unsupported', channel: service, stepKey: null, providerKey: ep.providerKey, model: pin.model ?? ep.model, message: ex.message ?? '型号不可执行' })
      }
    } catch (err) {
      issues.push({ code: 'channel_unconfigured', channel: service, stepKey: null, providerKey: pin.provider, model: pin.model, message: `${service} 通道不可用：${(err as Error).message}` })
    }
  }
  return issues
}

export async function preflightChain(args: PreflightArgs): Promise<ChainIssue[]> {
  const { template, input, projectId } = args
  const chainKind = args.chainKind ?? 'route'
  if (chainKind === 'easy') return easyRecipeIssues(input)

  const projectSettings = await loadProjectSettings(projectId)
  const runParams = validateRunParams(input['_params']).params
  // 预检拿到的是用户原始输入（模板 default 尚未回填）：defaults 轴引用未填的输入位时该默认值不出现在叠加结果里，
  // 与「模板未写该默认值」同形——预检只判通道/型号可执行性，不消费数字默认位，故不影响结论。
  const merged = mergeRunSettings(template.defaults as RunSettings | undefined, projectSettings, runParams, input)
  const only = args.onlyStepKeys ? new Set(args.onlyStepKeys) : null

  const issues: ChainIssue[] = []
  const seen = new Set<string>()
  const push = (issue: ChainIssue): void => {
    const key = `${issue.channel}|${issue.code}|${issue.message}`
    if (seen.has(key)) return
    seen.add(key)
    issues.push(issue)
  }

  const checkChannel = async (channel: Channel, def: TemplateStepDef): Promise<void> => {
    if (channel === 'ffmpeg') {
      if (!resolveFfmpeg()) {
        push({ code: 'ffmpeg_missing', channel, stepKey: def.key, message: '未找到 ffmpeg 可执行文件（内置二进制或 PATH），合成步骤无法执行' })
      }
      return
    }
    const cfg = channelSettingsOf(merged[channel] as Record<string, unknown> | undefined)
    try {
      if (channel === 'video') {
        const ep = await resolveEndpoint('video', cfg.provider, cfg.pin)
        const effModel = cfg.model ?? ep.model
        const ex = modelExecutability('video', ep.providerKey, effModel)
        if (!ex.executable) {
          push({
            code: ex.code === 'model_retired' ? 'model_retired' : 'model_unsupported',
            channel, stepKey: def.key, providerKey: ep.providerKey, model: effModel, message: ex.message ?? '视频型号不可执行',
          })
        }
        if (def.inputs && 'first_frame' in def.inputs) {
          const adapter = getVideoAdapter(ep.providerKey)
          if ((adapter.firstFrame ?? 'none') === 'none') {
            push({
              code: 'frame_unsupported', channel, stepKey: def.key, providerKey: ep.providerKey, model: effModel,
              message: `步骤接入了首帧输入，但视频实例「${ep.providerKey}」适配器不支持首帧注入`,
            })
          }
        }
        return
      }
      if (channel === 'image') {
        const route = await resolveImageRoute(cfg.provider, cfg.model, cfg.pin)
        const effModel = cfg.model ?? route.endpoint.model
        const ex = modelExecutability('image', route.endpoint.providerKey, effModel)
        if (!ex.executable) {
          push({
            code: ex.code === 'model_retired' ? 'model_retired' : 'model_unsupported',
            channel, stepKey: def.key, providerKey: route.endpoint.providerKey, model: effModel, message: ex.message ?? '图像型号不可执行',
          })
        }
        return
      }
      // llm
      const ep = await resolveLlmEndpoint()
      const ex = modelExecutability('llm', ep.providerKey, ep.model)
      if (!ex.executable) {
        push({
          code: ex.code === 'model_retired' ? 'model_retired' : 'model_unsupported',
          channel, stepKey: def.key, providerKey: ep.providerKey, model: ep.model, message: ex.message ?? 'LLM 型号不可执行',
        })
      }
    } catch (err) {
      push({ code: 'channel_unconfigured', channel, stepKey: def.key, message: `${channel} 通道不可用：${(err as Error).message}` })
    }
  }

  for (const def of template.steps) {
    if (only && !only.has(def.key)) continue
    if (!stepActive(def, input)) continue
    const channel = ACTION_CHANNEL[def.action]
    if (!channel) continue
    await checkChannel(channel, def)
  }
  return issues
}

/** 读取既有 run 的待执行步骤 keys（未成功/未跳过）；无步骤行时返回 undefined（不筛选） */
export async function pendingStepKeysOf(runId: number): Promise<string[] | undefined> {
  const rows = await db
    .select({ stepKey: pipelineSteps.stepKey, status: pipelineSteps.status })
    .from(pipelineSteps)
    .where(eq(pipelineSteps.runId, runId))
  if (!rows.length) return undefined
  const keys = rows.filter((r) => r.status !== 'succeeded' && r.status !== 'skipped').map((r) => r.stepKey)
  return keys.length ? [...new Set(keys)] : undefined
}

/** 对既有 run 做预检（模板取 run 的快照；可选叠加待生效的 input 覆盖用于参数热调预演） */
export async function preflightExistingRun(
  run: PipelineRun,
  opts?: { onlyStepKeys?: string[]; inputOverride?: Record<string, unknown> },
): Promise<ChainIssue[]> {
  let template: Template | null = null
  try {
    const parsed = JSON.parse(run.templateSnapshot ?? '') as Template
    if (parsed && Array.isArray(parsed.steps)) template = parsed
  } catch {
    template = null
  }
  if (!template) {
    try {
      template = loadTemplate(run.templateKey)
    } catch {
      // 无模板快照且当前模板不可读（历史行/测试夹具）→ 无从预检，交由执行期既有路径处理
      return []
    }
  }
  let input: Record<string, unknown>
  if (opts?.inputOverride) input = opts.inputOverride
  else {
    try {
      const parsed = JSON.parse(run.input) as unknown
      input = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
    } catch {
      input = {}
    }
  }
  return preflightChain({
    template, input, projectId: run.projectId,
    chainKind: run.chainKind === 'easy' ? 'easy' : 'route',
    onlyStepKeys: opts?.onlyStepKeys,
  })
}

export function formatChainIssues(issues: ChainIssue[]): string {
  const lines = issues.map((i) => `${i.stepKey ? `步骤 ${stepDisplayTitle(null, i.stepKey)} ` : ''}[${i.channel}] ${i.message}`)
  return `链路预检未通过（${issues.length} 项）：${lines.join('；')}`
}
