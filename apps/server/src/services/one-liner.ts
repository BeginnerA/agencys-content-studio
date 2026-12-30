/**
 * 「一句话任务」解析：自然语言 → 结构化 run 输入（只到「候选输入」为止，零执行）。
 *
 * 复用既有能力，不另起一套判定：
 * - 选型：`template-recommend`（语义向量 → 关键词回落 → 空）；
 * - 决策契约：轻松创作的目录 / 路由提示词 / 回复结构契约 / 归一层（同一份 `inputSpec` 文法，
 *   含幽灵素材剔除与目录命中核验），只是把目录面收窄成本轮选定的那一条模板；
 * - 预填：`run-prefill`（模板默认 / 上次 run / 项目简介），继承值与「这句话里说到的值」分开记账；
 * - 权威校验：`run-create.prepareRunInput`——解析侧不复制任何校验规则，与建 run 同一函数。
 *
 * 边界（刻意为之）：
 * - 零执行：本服务只做读取 + 至多一次 LLM 文本调用（用量照常入账），不建 run、不起 workflow、
 *   不碰配音/出图/出视频端点；启动仍由前端拿解析结果走 `POST /projects/:id/runs` 既有咽喉。
 * - 声线不参与解析：一句话只填模板声明的输入，绝不写 `_params`、绝不生成放行凭证，
 *   只回显当前生效声线供确认——否则这里会变成绕开启动闸的第二条通道。
 * - 澄清最多一次：请求带 `clarify` 即视为最后一轮；仍不齐备判 `manual`，不追问第二次。
 * - 附件类输入（素材 / 发布记录）不由一句话决定，一律列入「没能映射」交回表单手选。
 */
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../db'
import { projects } from '../db/schema'
import { loadTemplate } from '../pipeline/loader'
import { applyAutoInputs, applyInputDefaults, inputVisible } from '../pipeline/refs'
import { formatInputRange, isValidDateInput, type Template, type TemplateInputDef } from '../pipeline/types'
import { assertBudgetAllows } from './budget'
import { chatCompleteDetailed, LlmNotConfiguredError, type ChatMessage } from './llm'
import { recordLlmUsage } from './usage'
import { recommendTemplates, type RecommendSource } from './template-recommend'
import { buildAgentSystemMessages, materializeInputSpec } from './creation-chat/agent-run'
import { normalizeAgentReply } from './creation-chat/agent/normalize'
import { parseAgentReply } from './creation-chat/agent/reply-schema'
import { buildTemplateCatalog, type CatalogEntry } from './creation-chat/agent/template-catalog'
import { CreationError } from './creation-chat/contract'
import { resolveRunPrefill } from './run-prefill'
import { InvalidRunInputError, prepareRunInput } from './run-create'
import { resolveEffectiveVoice, templateHasTts, type VoiceInfo } from './voice-effective'
import { createLogger } from '../logger'

const log = createLogger('one-liner')

/** 一句话长度上限（超长说明这不是一句话，交给表单；也让进提示词的体积可控）。
 *  与前端一句话面板的输入上限同值——跨包无常量共享，改一处必须同步另一处 */
export const ONE_LINER_TEXT_MAX = 500
/** 候选短名单长度：收窄进目录面，既省 token 也把「模型能选谁」限制在人已经看得见的范围外（此处只补字段） */
const CANDIDATE_TOP = 5
/** 语义相似度领先优势不足即视为无法定夺（关键词回落档分数是命中密度，同分即并列） */
const SCORE_MARGIN = 0.04
/** 候选项文本在句中的最长匹配上限（防超长候选把整句当候选） */
const OPTION_MAX_SCAN = 24

export type OneLinerOutcome = 'ready' | 'clarify' | 'no_match' | 'manual' | 'failed'
export type ClarifyReason = 'multi_match' | 'missing_required'
/** 已落值的字段来源：继承（模板默认/上次 run/项目简介）、句式抽取、模型抽取、用户补答 */
export type OneLinerValueSource = 'inherit' | 'derived' | 'model' | 'user'

export interface OneLinerClarify {
  template_key?: string
  answers?: Record<string, unknown>
}

export interface OneLinerField {
  key: string
  label: string
  kind: TemplateInputDef['kind']
  required: boolean
  options?: string[]
  option_labels?: string[]
  /** 数值输入值域（闭区间）：澄清卡与缺项提示据此说明合法取值范围 */
  range?: TemplateInputDef['range']
}

export interface OneLinerParsed {
  templateKey: string
  templateName: string
  version: number
  /** 已过 prepareRunInput 的输入（可直接作为建 run 请求的 input；不含 _params） */
  input: Record<string, unknown>
  sources: Record<string, OneLinerValueSource>
  /** 这句话没能映射上的东西，逐条写明，不假装已理解 */
  unmapped: string[]
}

export interface OneLinerResult {
  outcome: OneLinerOutcome
  reason?: ClarifyReason
  question?: string
  candidates?: Array<{ key: string; name: string; description: string; score: number }>
  fields?: OneLinerField[]
  parsed?: OneLinerParsed | null
  voice?: VoiceInfo | null
  /** 用户补答里格式不合声明的项（原样带出，不静默丢弃） */
  invalid?: Array<{ key: string; value: unknown; why: string }>
  notes: string[]
  /** 唯一一次澄清机会是否已用掉（true 时前端不再提供澄清入口） */
  clarify_used: boolean
  source?: RecommendSource
  llm: { used: boolean; model?: string; error?: string }
}

/** 请求契约/资源缺失（路由层转 4xx；解析业务态不走这里） */
export class OneLinerError extends Error {
  constructor(readonly code: 'bad_text' | 'bad_clarify' | 'project_not_found' | 'bad_template', message: string) {
    super(message)
    this.name = 'OneLinerError'
  }
}

/** 一句话解析总开关（关闭后只走确定性的选型 + 句式抽取，缺必填一律转澄清/手填） */
export function oneLinerLlmEnabled(): boolean {
  const v = (process.env.ONE_LINER_LLM ?? '').trim().toLowerCase()
  return !(v === '0' || v === 'off' || v === 'false')
}

/** 目录面与推荐面同源（两者都排除对话专用模板，但真源各一处，此处再对齐一次防漂移） */
function selectableCatalog(): CatalogEntry[] {
  return buildTemplateCatalog()
}

/** 句子里的候选项命中：候选值与显示名都算，长者优先（防「抖音」抢走「抖音短视频」的命中） */
function optionsInText(text: string, def: TemplateInputDef): string[] {
  const opts = def.options ?? []
  const labels = def.option_labels ?? []
  const pairs: Array<[string, string]> = []
  opts.forEach((o, i) => {
    pairs.push([o, o])
    const l = labels[i]
    if (l) pairs.push([l, o])
  })
  const hits = pairs
    .filter(([probe]) => probe.length <= OPTION_MAX_SCAN && text.includes(probe))
    .sort((a, b) => b[0].length - a[0].length)
  const seen = new Set<string>()
  const out: string[] = []
  for (const [, value] of hits) {
    if (seen.has(value)) continue
    seen.add(value)
    out.push(value)
  }
  return out
}

/** 模型/用户给的标量收敛到声明候选：只认逐字的候选值或候选显示名，不做模糊匹配（猜错就是错产物） */
function coerceOption(raw: string, def: TemplateInputDef): string | null {
  const opts = def.options ?? []
  const labels = def.option_labels ?? []
  const needle = raw.trim()
  if (opts.includes(needle)) return needle
  const i = labels.findIndex((l) => l.trim() === needle)
  return i >= 0 && opts[i] !== undefined ? opts[i] : null
}

const EPISODE_RE = /第\s*(\d{1,4})\s*(?:集|期|话|回|幕)/
const EPISODE_HINT = /(集|期|episode|seq|序号)/i
/** 只认秒级写法：分钟要换算单位，宁可抽不到也不猜单位（猜错直接体现为产物时长） */
const DURATION_RE = /(\d+(?:\.\d+)?)\s*(?:秒|s(?![a-z]))/i
const DURATION_HINT = /(时长|长度|duration|length|秒)/i
const COUNT_RE = /(?:数量|条数|个数|篇数|共)\s*[:：]?\s*(\d{1,4})/
const COUNT_HINT = /(数量|条数|个数|篇数|count|num)/i
const ISO_DATE_RE = /(\d{4})-(\d{1,2})-(\d{1,2})/
const CN_DATE_RE = /(?:(\d{4})\s*年)?\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?/
const DATE_HINT = /(日期|时间|发布|date|deadline)/i
const NEG_RE = /(不|别|无|没|禁止|关闭|去掉|取消|无需)/

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** 输入声明的可搜索文本面（key + label），命中判据用同一份，防两处漂移 */
function hintText(def: TemplateInputDef): string {
  return `${def.key} ${def.label ?? ''}`
}

/** 从一句话里确定性抽取某条声明输入的值（抽不到 → undefined；text 类一律不猜，交给模型与表单） */
function deriveOne(text: string, def: TemplateInputDef): unknown | undefined {
  const hay = hintText(def)
  switch (def.kind) {
    case 'select': {
      const hits = optionsInText(text, def)
      return hits[0]
    }
    case 'multi_select': {
      const hits = optionsInText(text, def)
      return hits.length ? hits : undefined
    }
    case 'int':
    case 'float': {
      const ep = EPISODE_RE.exec(text)
      if (ep && EPISODE_HINT.test(hay)) return Number(ep[1])
      const du = DURATION_RE.exec(text)
      if (du && DURATION_HINT.test(hay)) {
        const n = Number(du[1])
        return def.kind === 'int' ? Math.round(n) : n
      }
      const ct = COUNT_RE.exec(text)
      if (ct && COUNT_HINT.test(hay)) return Number(ct[1])
      return undefined
    }
    case 'date': {
      if (!DATE_HINT.test(hay)) return undefined
      const iso = ISO_DATE_RE.exec(text)
      if (iso) return `${iso[1]}-${pad2(Number(iso[2]))}-${pad2(Number(iso[3]))}`
      const cn = CN_DATE_RE.exec(text)
      if (cn) {
        const y = cn[1] ? Number(cn[1]) : new Date().getFullYear()
        return `${y}-${pad2(Number(cn[2]))}-${pad2(Number(cn[3]))}`
      }
      return undefined
    }
    case 'bool': {
      const core = String(def.label ?? def.key).replace(/^是否/, '').trim()
      if (!core || core.length > 12 || !text.includes(core)) return undefined
      return !NEG_RE.test(text.slice(Math.max(0, text.indexOf(core) - 4), text.indexOf(core) + core.length))
    }
    default:
      return undefined
  }
}

/** 把任意来源的值收敛到声明类型；不合声明 → 带原因退回（绝不塞进去让启动时 400） */
function coerceValue(raw: unknown, def: TemplateInputDef): { ok: true; value: unknown } | { ok: false; why: string } {
  if (raw === undefined || raw === null) return { ok: false, why: '值为空' }
  if (def.kind === 'files' || def.kind === 'publications') {
    return Array.isArray(raw) && raw.length && raw.every((x) => Number.isInteger(Number(x)) && Number(x) > 0)
      ? { ok: true, value: raw.map(Number) }
      : { ok: false, why: '附件/发布记录需给资产 id 数组，且须来自本项目已有素材' }
  }
  if (def.kind === 'multi_select') {
    const list = Array.isArray(raw) ? raw.map((x) => String(x)) : String(raw).split(/[、,，;；/\s]+/).filter(Boolean)
    const vals: string[] = []
    for (const x of list) {
      const hit = coerceOption(x, def)
      if (!hit) return { ok: false, why: `「${x}」不在候选项（${(def.options ?? []).join(' / ')}）` }
      if (!vals.includes(hit)) vals.push(hit)
    }
    return vals.length ? { ok: true, value: vals } : { ok: false, why: '候选项为空' }
  }
  if (def.kind === 'select') {
    const hit = coerceOption(String(raw), def)
    return hit ? { ok: true, value: hit } : { ok: false, why: `「${String(raw)}」不在候选项（${(def.options ?? []).join(' / ')}）` }
  }
  if (def.kind === 'int') {
    const n = Number(raw)
    return Number.isInteger(n) ? { ok: true, value: n } : { ok: false, why: `需为整数（收到「${String(raw)}」）` }
  }
  if (def.kind === 'float') {
    const n = Number(raw)
    return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, why: `需为数字（收到「${String(raw)}」）` }
  }
  if (def.kind === 'bool') {
    if (typeof raw === 'boolean') return { ok: true, value: raw }
    const s = String(raw).trim()
    if (/^(true|1|是|要|开|启用|yes)$/i.test(s)) return { ok: true, value: true }
    if (/^(false|0|否|不要|关|关闭|no)$/i.test(s)) return { ok: true, value: false }
    return { ok: false, why: `需为布尔（收到「${s}」）` }
  }
  if (def.kind === 'date') {
    const s = String(raw).trim()
    const iso = ISO_DATE_RE.exec(s)
    const cn = CN_DATE_RE.exec(s)
    const norm = iso
      ? `${iso[1]}-${pad2(Number(iso[2]))}-${pad2(Number(iso[3]))}`
      : cn
        ? `${cn[1] ? Number(cn[1]) : new Date().getFullYear()}-${pad2(Number(cn[2]))}-${pad2(Number(cn[3]))}`
        : s
    return isValidDateInput(norm) ? { ok: true, value: norm } : { ok: false, why: `需为日期 YYYY-MM-DD（收到「${s}」）` }
  }
  const s = typeof raw === 'string' ? raw.trim() : String(raw)
  return s ? { ok: true, value: s } : { ok: false, why: '文本为空' }
}

function fieldOf(def: TemplateInputDef): OneLinerField {
  return {
    key: def.key,
    label: def.label ?? def.key,
    kind: def.kind,
    required: def.required,
    ...(def.options ? { options: def.options } : {}),
    ...(def.option_labels ? { option_labels: def.option_labels } : {}),
    ...(def.range ? { range: def.range } : {}),
  }
}

/** 候选模板的中文说明（供澄清卡展示；目录已带 description，缺失回落 genre） */
function candidateViews(items: Array<{ key: string; name: string; score: number }>, catalog: CatalogEntry[]) {
  return items.map((i) => {
    const e = catalog.find((c) => c.key === i.key)
    return { key: i.key, name: i.name, description: e?.description ?? e?.genre ?? '', score: Number(i.score.toFixed(4)) }
  })
}

/** 限定本轮输出形态的系统指令（决策契约与轻松创作同源，只是把「可选形态」收到一条） */
function scopeMessage(defs: TemplateInputDef[]): string {
  const declared = defs.length
    ? defs.map((d) => `${d.key}(${d.kind}${d.required ? ',必填' : ''}${d.options ? `，可选值=${d.options.join('|')}` : ''}${d.range ? `，范围=${formatInputRange(d.range)}` : ''})`).join('；')
    : '（该模板无声明输入）'
  return [
    '【本轮形态限定】这不是轻松创作对话，而是「一句话启动单条流水线」的一次性字段解析：',
    '- 只输出 {"kind":"route","mode":"template"}，templateKey 必须逐字等于目录里唯一那条模板；',
    '- 不许 clarify / plan / chain / synth；一句话里没说的字段一律用 {"kind":"default"} 让模板默认值接手；',
    '- inputSpec 的 key 只能取自下方声明输入，未声明的 key 不许出现；',
    '- 文本字段宁可 default，也不要编造内容——编造会直接变成真实计费产出；',
    '- 附件类输入（files/publications）不许引用任何素材 id，用 default 省略（由用户在表单手选）。',
    `【声明输入】${declared}`,
  ].join('\n')
}

/**
 * 解析入口。抛 OneLinerError 表示请求本身不合法（路由转 4xx）；
 * 业务态（含解析失败）一律 200 + outcome，前端按 outcome 分派，不靠异常文案驱动界面。
 */
export async function parseOneLiner(opts: { projectId: number; text: string; clarify?: OneLinerClarify }): Promise<OneLinerResult> {
  const text = String(opts.text ?? '').trim()
  if (!text) throw new OneLinerError('bad_text', 'text 需为非空字符串')
  if (text.length > ONE_LINER_TEXT_MAX) throw new OneLinerError('bad_text', `一句话描述请控制在 ${ONE_LINER_TEXT_MAX} 字以内（当前 ${text.length} 字）`)
  const clarifyUsed = opts.clarify !== undefined && opts.clarify !== null
  const [proj] = await db.select().from(projects).where(and(eq(projects.id, opts.projectId), isNull(projects.deletedAt))).limit(1)
  if (!proj) throw new OneLinerError('project_not_found', `项目 #${opts.projectId} 不存在`)

  const catalog = selectableCatalog()
  const rec = await recommendTemplates(text, CANDIDATE_TOP)
  const items = rec.items.filter((i) => catalog.some((c) => c.key === i.key))
  const base: Pick<OneLinerResult, 'notes' | 'clarify_used' | 'source' | 'llm'> = {
    notes: [] as string[],
    clarify_used: clarifyUsed,
    source: rec.source,
    llm: { used: false },
  }

  if (items.length === 0) {
    return {
      ...base,
      outcome: 'no_match',
      parsed: null,
      question: '这句话里没找到能对应的模板。可以换一种说法点明「做什么成品」（如口播短视频、小说改编、多平台适配），或直接手动选模板。',
    }
  }

  // 选型只由「相似度 + 人」决定，模型不参与改选：澄清卡上看得见的人选，才是最终执行的那条模板
  let pickedKey: string
  if (clarifyUsed && typeof opts.clarify?.template_key === 'string' && opts.clarify.template_key) {
    pickedKey = opts.clarify.template_key
    if (!catalog.some((c) => c.key === pickedKey)) throw new OneLinerError('bad_clarify', `澄清选定的模板「${pickedKey}」不在可调度目录内，请重新选择`)
  } else {
    if (clarifyUsed && opts.clarify?.template_key !== undefined) throw new OneLinerError('bad_clarify', 'clarify.template_key 需为非空字符串')
    const tie = items.length >= 2 && (rec.source === 'keyword' ? items[0]!.score === items[1]!.score : items[0]!.score - items[1]!.score < SCORE_MARGIN)
    if (tie && !clarifyUsed) {
      return {
        ...base,
        outcome: 'clarify',
        reason: 'multi_match',
        parsed: null,
        question: '这句话同时像下面几件事，先确认本期做哪一条。',
        candidates: candidateViews(items.slice(0, 4), catalog),
      }
    }
    pickedKey = items[0]!.key
    if (items.length >= 2) base.notes.push(tie ? `同时像几件事，按最接近的「${items[0]!.name}」先填，选错可在表单里改` : `按最接近的「${items[0]!.name}」先填（次选「${items[1]!.name}」），选错可在表单里改`)
  }

  let template: Template
  try {
    template = loadTemplate(pickedKey)
  } catch (err) {
    throw new OneLinerError('bad_template', `模板「${pickedKey}」不可用：${(err as Error).message}`)
  }
  const entry = catalog.find((c) => c.key === pickedKey)!
  const valueSources: Partial<Record<string, OneLinerValueSource>> = {}
  const merged: Record<string, unknown> = {}
  const invalid: Array<{ key: string; value: unknown; why: string }> = []
  const order: Record<OneLinerValueSource, number> = { inherit: 0, derived: 1, model: 2, user: 3 }

  const put = (def: TemplateInputDef, raw: unknown, from: OneLinerValueSource, why?: string): void => {
    const got = coerceValue(raw, def)
    if (!got.ok) {
      if (from !== 'inherit') invalid.push({ key: def.key, value: raw, why: got.why })
      return
    }
    const prev = valueSources[def.key]
    if (prev && order[prev] > order[from]) return
    merged[def.key] = got.value
    valueSources[def.key] = from
    if (why) base.notes.push(why)
  }

  // ① 继承层（模板默认 / 上次 run / 项目简介）——与表单预填同一真源
  try {
    const pf = await resolveRunPrefill(opts.projectId, pickedKey)
    for (const [k, iv] of Object.entries(pf.inputs)) {
      const def = template.inputs.find((d) => d.key === k)
      if (def) put(def, iv.value, 'inherit')
    }
  } catch (err) {
    base.notes.push(`预填不可用（${(err as Error)?.message ?? String(err)}），本次仅按这句话抽取`)
  }

  // ② 句式层（确定性、零成本）
  for (const def of template.inputs) {
    const v = deriveOne(text, def)
    if (v !== undefined) put(def, v, 'derived', `「${def.label ?? def.key}」按句式取 ${String(v)}`)
  }

  // ③ 澄清补答层（人说的优先于任何推断）
  if (clarifyUsed && opts.clarify?.answers) {
    const known = new Set(template.inputs.map((d) => d.key))
    for (const [k, v] of Object.entries(opts.clarify.answers)) {
      const def = template.inputs.find((d) => d.key === k)
      if (!def) {
        if (!known.has(k)) invalid.push({ key: k, value: v, why: '该模板没有这条输入声明' })
        continue
      }
      put(def, v, 'user')
    }
  }

  // 缺口判定与启动校验同口径：先套默认值 / 自动取值再判「未填」（undefined|null|''），
  // 否则会对着模板已给默认值的必填项多问一次人——那段判定在 validateRunInput 里，这里复用它的两个前置步骤。
  const gaps = (): TemplateInputDef[] => {
    const probe: Record<string, unknown> = { ...merged }
    applyInputDefaults(template, probe)
    applyAutoInputs(template, probe)
    return template.inputs.filter((d) => {
      if (!inputVisible(d, probe) || !d.required) return false
      const v = probe[d.key]
      return v === undefined || v === null || v === ''
    })
  }
  const missing = gaps()

  // ④ 模型层（只补必填缺口；非必填留默认，省一次成本也少一处编造面）
  let llmFailed: string | null = null
  if (missing.length && oneLinerLlmEnabled()) {
    // 熔断闸只挡「确实要调模型补缺口」这条路径（缺口已齐或模型层关闭时本就不出网，不受影响）；
    // 写在 try 之外：命中是响亮拒绝，不能被下面的降级 catch 吞成一条「模型补全失败」备注
    await assertBudgetAllows({ projectId: opts.projectId })
    const messages: ChatMessage[] = [
      ...(await buildAgentSystemMessages({ catalog: [entry], allowedAssetIds: [], userText: text })),
      { role: 'system', content: scopeMessage(template.inputs) },
      {
        role: 'user',
        content: `一句话任务：${text}\n${missing.length ? `\n待补的必填输入：${missing.map((d) => `${d.key}(${d.label ?? d.key})`).join('、')}` : ''}\n请按 route/template 形态输出 inputSpec。`,
      },
    ]
    try {
      const res = await chatCompleteDetailed(messages, undefined, { temperature: 0 })
      await recordLlmUsage({ projectId: opts.projectId, runId: null, provider: res.provider, model: res.model, usage: res.usage })
      base.llm = { used: true, model: res.model }
      const reply = parseAgentReply(res.content, res.finishReason)
      const decision = normalizeAgentReply(reply, [entry], { sessionId: 0, allowedAssetIds: new Set<number>(), roleScope: false })
      if (!decision || decision.mode !== 'template' || !decision.templateRun) {
        throw new CreationError('invalid_plan', '模型没有给出「单条模板启动」的决策，未能确定输入取值', 422)
      }
      const spec = materializeInputSpec(decision)
      for (const [k, v] of Object.entries(spec)) {
        const def = template.inputs.find((d) => d.key === k)
        if (!def) continue
        put(def, v, 'model')
      }
      for (const n of decision.capabilityNotes) base.notes.push(n)
    } catch (err) {
      // 端点没配好是「环境缺配置」，不是「这句话解析失败」：按既有先例透传给路由转 400 引导 Settings
      if (err instanceof LlmNotConfiguredError) throw err
      llmFailed = err instanceof Error ? err.message : String(err)
      log.warn('一句话解析的模型补全失败，降级为「已抽取部分 + 表单补齐」', { projectId: opts.projectId, message: llmFailed })
      base.llm = { ...base.llm, error: llmFailed }
    }
  }

  const stillMissing = gaps()
  const finish = (input: Record<string, unknown>, unmappedExtra: string[] = []): OneLinerParsed => {
    const unmapped: string[] = []
    for (const def of template.inputs) {
      if (!inputVisible(def, input)) continue
      if (def.kind === 'files' || def.kind === 'publications') {
        unmapped.push(`「${def.label ?? def.key}」是${def.kind === 'files' ? '素材' : '发布记录'}选择项，一句话不代填，请在表单里手选`)
        continue
      }
      if (input[def.key] === undefined && !def.required) unmapped.push(`「${def.label ?? def.key}」这句话没提到，按模板默认值运行`)
    }
    if (templateHasTts(template)) {
      unmapped.push('配音声线不由这句话决定：按模板/项目/人设既有链路取值，缺来源时启动闸会拦下（本入口不代你做声线决定）')
    }
    const sources: Record<string, OneLinerValueSource> = {}
    for (const k of Object.keys(input)) sources[k] = valueSources[k] ?? 'inherit'
    return {
      templateKey: pickedKey,
      templateName: entry.name,
      version: entry.version,
      input,
      sources,
      unmapped: [...unmapped, ...unmappedExtra],
    }
  }

  // 权威校验：与建 run 同一函数（默认值、可见性剔除、类型与候选项收敛都在它里面）
  /**
   * 解析失败口径：模型补全失败时不再追问第二次澄清 —— 「机器没读懂这句话」是必须让人看见的事实，
   * 但已抽到的值与仍缺的必填一并带出，把人送到表单继续，而不是堵死。
   */
  const failedResult = (input: Record<string, unknown>, extraNote: string | null, voiceInfo?: VoiceInfo | null): OneLinerResult => ({
    ...base,
    outcome: 'failed',
    parsed: finish(input, extraNote ? [extraNote] : []),
    question: `模型补全没成功：${llmFailed}`,
    fields: stillMissing.length ? stillMissing.map(fieldOf) : undefined,
    invalid: invalid.length ? invalid : undefined,
    ...(voiceInfo ? { voice: voiceInfo } : {}),
  })
  let prepared: Record<string, unknown>
  try {
    prepared = prepareRunInput(template, merged)
  } catch (err) {
    const why = err instanceof InvalidRunInputError ? err.message : (err as Error).message
    if (llmFailed) return failedResult(merged, `抽出的输入也没通过校验：${why}`)
    if (stillMissing.length && !clarifyUsed) {
      return { ...base, outcome: 'clarify', reason: 'missing_required', parsed: null, question: `要用「${entry.name}」还差 ${stillMissing.length} 项必填，请补一下。`, fields: stillMissing.map(fieldOf) }
    }
    return { ...base, outcome: 'manual', parsed: finish(merged, [`这句话抽出的输入未通过校验：${why}`]), question: why, fields: stillMissing.map(fieldOf) }
  }

  if (stillMissing.length) {
    if (llmFailed) return failedResult(prepared, null)
    if (!clarifyUsed) {
      return { ...base, outcome: 'clarify', reason: 'missing_required', parsed: null, question: `要用「${entry.name}」还差 ${stillMissing.length} 项必填，请补一下。`, fields: stillMissing.map(fieldOf) }
    }
    return {
      ...base,
      outcome: 'manual',
      parsed: finish(prepared),
      question: `补答后仍有必填未填：${stillMissing.map((d) => d.label ?? d.key).join('、')}（已用掉唯一一次澄清，请在表单里补齐）`,
      fields: stillMissing.map(fieldOf),
      invalid: invalid.length ? invalid : undefined,
    }
  }

  let voice: VoiceInfo | null = null
  if (templateHasTts(template)) {
    try {
      voice = await resolveEffectiveVoice({ projectId: opts.projectId, template, input: prepared })
    } catch (err) {
      base.notes.push(`声线生效值暂不可读（${(err as Error)?.message ?? String(err)}），启动时仍以服务端启动闸判定为准`)
    }
  }
  if (llmFailed) return failedResult(prepared, null, voice)
  return { ...base, outcome: 'ready', parsed: finish(prepared), voice, invalid: invalid.length ? invalid : undefined }
}
