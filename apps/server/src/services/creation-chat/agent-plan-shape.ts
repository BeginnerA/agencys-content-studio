/**
 * 方案契约在工具面的投影：把宿主方案校验器（creationPlanSchema）已经写着的规则「读出来」，
 * 变成模型能直接照抄的 JSON Schema 形状、中文形状说明、最小合法骨架与拒绝回执。
 *
 * 本文件不做任何判定：形状与约束全部来自校验器本身（zod 的 JSON Schema 导出 + 契约不变量清单），
 * 数值一处都不手抄。校验器改了，这里产出的形状、说明与骨架随之改变，对账针即红。
 */
import { z } from 'zod'
import { PLAN_INVARIANTS, PLAN_DURATION_MIN, PLAN_SHOT_DURATION_MAX, creationPlanShapeSchema, creationPlanSchema, planInvariantAudit, type ParsedPlanShape } from './contract'

type JsonNode = Record<string, unknown>

function asNode(value: unknown): JsonNode {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonNode) : {}
}
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}
function num(value: unknown, fallback: number): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

/** 派生自方案校验器的输入侧 JSON Schema（必填/枚举/长度/正则/上下界/项数/严格键集都在里面） */
function derivePlanShape(): JsonNode {
  const node = asNode(z.toJSONSchema(creationPlanShapeSchema, { io: 'input' }))
  // 根文档键与 id 属 JSON Schema 载体自身的元数据，作为工具参数子节点嵌入时无意义
  delete node.$schema
  delete node.$defs
  delete node.id
  return node
}

export const PLAN_SHAPE_SCHEMA: JsonNode = derivePlanShape()
const PLAN_PROPERTIES: JsonNode = asNode(PLAN_SHAPE_SCHEMA.properties)
const PLAN_REQUIRED: string[] = asArray(PLAN_SHAPE_SCHEMA.required).map(String)
const PLAN_OPTIONAL_WITH_DEFAULT: string[] = Object.keys(PLAN_PROPERTIES).filter((k) => PLAN_REQUIRED.includes(k) === false && PLAN_PROPERTIES[k] && asNode(PLAN_PROPERTIES[k]).default !== undefined)
const PLAN_OPTIONAL_KEYS: string[] = Object.keys(PLAN_PROPERTIES).filter((k) => PLAN_REQUIRED.includes(k) === false && PLAN_OPTIONAL_WITH_DEFAULT.includes(k) === false)

/** 分镜条目（方案 shots[] 一项）的派生形状：分镜 JSON 文本资产与它同形，故工具面复用同一份 */
export const PLAN_SHOT_ITEM_SCHEMA: JsonNode = asNode(asNode(asNode(PLAN_PROPERTIES.shots).items))
/** 台词条目（方案 lines[] 一项）的派生形状 */
export const PLAN_LINE_ITEM_SCHEMA: JsonNode = asNode(asNode(asNode(PLAN_PROPERTIES.lines).items))
/** compose 的 shots 参数里嵌的派生形状文本的机器可读锚点（对账针按它取回 JSON 再与校验器逐字比键集）：
 *  锚点后的 JSON 必须是这段说明的收尾，否则按锚点切到的尾巴带中文，取回的那份形状解析不出来 */
export const SHOT_SHAPE_MARKER = '分镜条目形状JSON='
export const SHOT_ASSET_SHAPE_TEXT = `分镜 JSON 文本资产的内容形状与创作方案的分镜条目同形，照抄方案里的 shots 即可，不要另造字段。${SHOT_SHAPE_MARKER}${JSON.stringify({ shots: [PLAN_SHOT_ITEM_SCHEMA] })}`

/** 逐层键集（路径 → 该层对象键名）：形状声明与校验器对账用，两侧同一套走法 */
export function jsonSchemaKeySets(root: JsonNode, prefix = ''): Record<string, string[]> {
  const sets: Record<string, string[]> = {}
  const walk = (node: JsonNode, path: string): void => {
    const props = asNode(node.properties)
    const keys = Object.keys(props)
    if (keys.length) {
      const existing = sets[path]
      if (existing && existing.join('|') !== keys.join('|')) sets[path] = [...new Set([...existing, ...keys])]
      else sets[path] = keys
    }
    for (const [key, child] of Object.entries(props)) walk(asNode(child), path ? `${path}.${key}` : key)
    const items = node.items
    if (items && typeof items === 'object' && !Array.isArray(items)) walk(asNode(items), `${path}[]`)
  }
  walk(root, prefix)
  return sets
}

const TYPE_CN: Record<string, string> = { string: '文本', number: '数字', integer: '整数', boolean: '布尔', array: '数组', object: '对象' }
function typeName(node: JsonNode): string {
  const t = typeof node.type === 'string' ? node.type : asArray(node.type).map(String)[0] ?? ''
  return TYPE_CN[t] ?? t ?? '值'
}

/** 一条正则约束的呈现形态：形状声明侧（JSON Schema 的 pattern）与拒绝回执侧（校验器回传的 /源/ 形态）
 *  必须写成同一串文本，否则模型按回执改完仍与声明对不上。校验器给的是带斜杠的字面量，这里剥掉载体只留源文本。 */
function patternSource(raw: string): string {
  const bare = /^\/([\s\S]*?)(?:\/[a-z]*)?$/.exec(raw)
  return bare?.[1] ?? raw
}

/** 一个节点的约束摘要（数值一律读自派生形状，不含本文件写死的常量）；deep=false 只到键名一层 */
function constraintNote(node: JsonNode, deep = true): string {
  const bits: string[] = [typeName(node)]
  if (node.const !== undefined) bits.push(`恒为「${String(node.const)}」`)
  else if (Array.isArray(node.enum)) bits.push(`取值只能是 ${node.enum.map(String).join(' / ')}`)
  if (typeof node.pattern === 'string') bits.push(`必须匹配 ${patternSource(node.pattern)}`)
  if (typeof node.minLength === 'number' || typeof node.maxLength === 'number') bits.push(`长度 ${num(node.minLength, 1)}..${node.maxLength === undefined ? '不限' : num(node.maxLength, 0)} 字`)
  if (typeof node.minimum === 'number' || typeof node.maximum === 'number' || typeof node.exclusiveMinimum === 'number') {
    const low = typeof node.minimum === 'number' ? node.minimum : num(node.exclusiveMinimum, 0) + (node.type === 'integer' ? 1 : 0)
    bits.push(`取值 ${node.minimum === undefined && node.exclusiveMinimum === undefined ? '不限' : low}..${node.maximum === undefined ? '不限' : num(node.maximum, 0)}`)
  }
  if (Array.isArray(node.enum) === false && node.default !== undefined) bits.push(`缺省补「${JSON.stringify(node.default)}」`)
  if (Array.isArray(node.enum) && node.default !== undefined) bits.push(`缺省即「${String(node.default)}」`)
  const props = asNode(node.properties)
  const propKeys = Object.keys(props)
  if (propKeys.length) {
    const required = asArray(node.required).map(String)
    if (node.additionalProperties === false) bits.push('不接受未声明的键')
    bits.push(`键：${propKeys.map((k) => (required.includes(k) ? k : `${k}?`)).join(' / ')}`)
    if (deep) for (const k of propKeys) bits.push(`　↳ ${k}：${constraintNote(asNode(props[k]), false)}`)
  }
  const items = asNode(node.items)
  if (Object.keys(items).length) {
    bits.push(`${num(node.minItems, 0)}..${node.maxItems === undefined ? '不限' : num(node.maxItems, 0)} 项`)
    bits.push(`条目：${constraintNote(items, deep && propKeys.length === 0)}`)
  }
  return bits.join('，')
}

/** 本次实值的紧凑写法：只报长度/项数/键名，不复述整段内容 */
function valueSummary(value: unknown): string {
  if (typeof value === 'string') return `${value.length} 字「${value.slice(0, 24)}${value.length > 24 ? '…' : ''}」`
  if (Array.isArray(value)) {
    const first = value[0]
    const keys = first && typeof first === 'object' && !Array.isArray(first) ? `，条目键 ${Object.keys(first as object).join('/')}` : ''
    return `${value.length} 项${keys}`
  }
  if (value && typeof value === 'object') return `键 ${Object.keys(value as object).join('/')}`
  return JSON.stringify(value) ?? String(value)
}

/** 中文形状说明：写进 preflight 的工具声明，让模型第一遍就写得出合法方案 */
export function planShapeBrief(): string {
  const lines: string[] = [
    '创作方案（plan）的载荷形状逐条来自宿主方案校验器本身（改校验器即改这段说明，不是另写一份契约）：',
    `必填键：${PLAN_REQUIRED.join('、')}——缺任何一个整份拒绝。`,
    PLAN_OPTIONAL_WITH_DEFAULT.length ? `可缺省键（省略即由宿主补默认）：${PLAN_OPTIONAL_WITH_DEFAULT.join('、')}。` : '',
    PLAN_OPTIONAL_KEYS.length ? `其余可选键：${PLAN_OPTIONAL_KEYS.join('、')}（不写就不启用该特性）。` : '',
    PLAN_SHAPE_SCHEMA.additionalProperties === false ? '方案对象是严格契约：出现未声明的键（例如把 aspectRatio 写成 aspect_ratio、或自造 stages）不会忽略、不会兼容，整份直接拒绝。' : '',
    '每个键的形状：',
    ...Object.keys(PLAN_PROPERTIES).map((key) => `- ${key}${PLAN_REQUIRED.includes(key) ? '（必填）' : ''}：${constraintNote(asNode(PLAN_PROPERTIES[key]))}`),
    '跨字段不变量（形状对了还要逐条成立）：' + PLAN_INVARIANTS.map((inv) => `${inv.label}${inv.applies === 'dialogue' ? '（仅人物对白）' : inv.applies === 'narration' ? '（仅非对白）' : ''}`).join('；') + '。',
    '最小合法骨架见本工具拒绝返回体的最后一段，可直接整段替换后改内容。',
  ]
  return lines.filter((l) => l !== '').join('\n')
}

const EXEMPLAR: Record<string, string> = {
  title: '替换成你的成片标题',
  summary: '替换成一句话内容概要',
  style: '替换成画面风格',
  script: '替换成完整口播稿正文',
  image_prompt: '替换成这一镜的画面提示词',
  motion_prompt: '替换成这一镜的运镜提示词',
  text: '替换成这一镜要念的台词',
}
const EXEMPLAR_FALLBACK = '替换为你的中文内容'

/** 按派生形状填一个标量示例值（枚举取首值、常量取常量、其余给占位文本；数值取下界） */
function sampleScalar(node: JsonNode, key: string): unknown {
  if (node.const !== undefined) return node.const
  if (Array.isArray(node.enum) && node.enum.length) return node.enum[0]
  const type = node.type
  if (type === 'string') return EXEMPLAR[key] ?? EXEMPLAR_FALLBACK
  if (type === 'number' || type === 'integer') return num(node.minimum, 1)
  if (type === 'boolean') return false
  return EXEMPLAR[key] ?? EXEMPLAR_FALLBACK
}

/** 把成片总时长拆到 count 个镜头上，每镜落在契约的 [min,max] 区间内且求和恰好等于总时长 */
function splitDuration(total: number, count: number, min: number, max: number): number[] {
  let base = Math.floor(total / count)
  if (base > max) base = max
  if (base < min) base = min
  const durations = new Array(count).fill(base) as number[]
  let rest = total - base * count
  for (let i = 0; rest > 0 && i < count; i += 1) {
    const add = Math.min(max - durations[i]!, rest)
    durations[i] = (durations[i] ?? 0) + add
    rest -= add
  }
  if (rest > 0 || durations.some((d) => d < min || d > max)) {
    throw new Error(`最小骨架无法在每镜 ${min}..${max} 秒内凑出总时长 ${total} 秒（镜头数上限 ${count}）`)
  }
  return durations
}

/** 生成一份真正能通过方案校验器的最小合法骨架：键名/边界/枚举/正则全部读自派生形状 */
export function minimalPlanSkeleton(): Record<string, unknown> {
  const durationNode = asNode(PLAN_PROPERTIES.duration)
  const duration = typeof durationNode.default === 'number' ? durationNode.default : num(durationNode.minimum, PLAN_DURATION_MIN)
  const shotsNode = asNode(PLAN_PROPERTIES.shots)
  const shotItem = asNode(PLAN_SHOT_ITEM_SCHEMA)
  const shotProps = asNode(shotItem.properties)
  const shotDuration = asNode(shotProps.duration)
  const shotMin = num(shotDuration.minimum, 1)
  const shotMax = num(shotDuration.maximum, PLAN_SHOT_DURATION_MAX)
  const shotCount = Math.max(num(shotsNode.minItems, 2), Math.min(num(shotsNode.maxItems, 16), Math.ceil(duration / shotMax)))
  const durations = splitDuration(duration, shotCount, shotMin, shotMax)
  const idPattern = typeof asNode(shotProps.id).pattern === 'string' ? String(asNode(shotProps.id).pattern) : null
  const lineItem = asNode(PLAN_LINE_ITEM_SCHEMA)
  const lineProps = asNode(lineItem.properties)
  const linePattern = typeof asNode(lineProps.id).pattern === 'string' ? String(asNode(lineProps.id).pattern) : null
  const shotIds = durations.map((_, i) => `s${i + 1}`)
  const lineIds = shotIds.map((_, i) => `l${i + 1}`)
  for (const [index, value] of shotIds.entries()) {
    if (idPattern && !new RegExp(idPattern).test(value)) throw new Error(`最小骨架的镜头 id「${value}」不匹配契约正则 ${idPattern}`)
    if (lineIds[index] && linePattern && !new RegExp(linePattern).test(lineIds[index]!)) throw new Error(`最小骨架的台词 id「${lineIds[index]}」不匹配契约正则 ${linePattern}`)
  }
  const requiredOf = (node: JsonNode): string[] => asArray(node.required).map(String)
  const shots = durations.map((value, i) => {
    const shot: Record<string, unknown> = { id: shotIds[i], duration: value }
    for (const key of requiredOf(shotItem)) {
      if (key === 'id' || key === 'duration') continue
      shot[key] = key === 'lines' ? [lineIds[i]] : sampleScalar(asNode(shotProps[key]), key)
    }
    return Object.fromEntries(Object.keys(shotProps).filter((k) => shot[k] !== undefined).map((k) => [k, shot[k]]))
  })
  const lines = shotIds.map((_, i) => {
    const entry: Record<string, unknown> = { id: lineIds[i] }
    for (const key of requiredOf(lineItem)) if (key !== 'id') entry[key] = sampleScalar(asNode(lineProps[key]), key)
    return entry
  })
  const plan: Record<string, unknown> = {}
  for (const key of Object.keys(PLAN_PROPERTIES)) {
    const node = asNode(PLAN_PROPERTIES[key])
    const use = PLAN_REQUIRED.includes(key) || node.default !== undefined
    if (!use) continue
    if (key === 'shots') plan[key] = shots
    else if (key === 'lines') plan[key] = lines
    else if (node.default !== undefined) plan[key] = node.default
    else plan[key] = sampleScalar(node, key)  }
  const parsed = creationPlanShapeSchema.safeParse(plan)
  if (!parsed.success) throw new Error(`最小骨架未通过方案契约的形状层：${JSON.stringify(parsed.error.issues).slice(0, 300)}`)
  const checked = creationPlanSchema.safeParse(plan)
  if (!checked.success) throw new Error(`最小骨架未通过方案契约的跨字段不变量：${JSON.stringify(checked.error.issues).slice(0, 400)}`)
  return plan
}

/** 拒绝回执里的骨架段（一段可直接改的 JSON 文本） */
export function planSkeletonBlock(): string {
  return `【最小合法骨架（整段拿去改内容即可通过方案契约）】\n${JSON.stringify(minimalPlanSkeleton(), null, 1)}`
}

const CODE_TEXT: Record<string, string> = { string: '文本', number: '数字', integer: '整数', object: '对象', array: '数组', boolean: '布尔' }
function valueKind(value: unknown): string {
  if (value === undefined) return '未提供'
  if (value === null) return '空值'
  return CODE_TEXT[typeof value] ?? typeof value
}

/** 一条 zod issue → 中文（数值一律取 issue 自带的约束，不在这里另写） */
function issueText(issue: JsonNode, submitted: unknown): string {
  const pathArr = asArray(issue.path)
  const path = pathArr.length ? pathArr.join('.') : '整份方案'
  const code = String(issue.code ?? '')
  const message = String(issue.message ?? '')
  const leaf = pathArr.length ? pathArr[pathArr.length - 1] : undefined
  const parent = pathArr.length > 1 ? pathArr.slice(0, -1).reduce<unknown>((acc, key) => (acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[key as string] : undefined), submitted) : submitted
  const current = Array.isArray(parent) && typeof leaf === 'number' ? parent[leaf] : parent && typeof parent === 'object' ? (parent as Record<string, unknown>)[String(leaf)] : undefined
  const got = `（当前值：${code === 'invalid_type' ? valueKind(current) : JSON.stringify(current)?.slice(0, 60) ?? valueKind(current)}）`
  if (code === 'unrecognized_keys') return `未声明的键会被整份拒绝：${asArray(issue.keys).map((k) => `「${String(k)}」`).join('')}`
  if (code === 'custom') return `${path}：${message}`
  if (code === 'invalid_type') return `${path}：应为${CODE_TEXT[String(issue.expected)] ?? String(issue.expected)}，${valueKind(current) === '未提供' ? '本次未提供' : `本次给的是${valueKind(current)}`}${got}`
  if (code === 'invalid_union' || code === 'invalid_literal') return `${path}：${message}${got}`
  if (code === 'invalid_enum_value') return `${path}：取值只能是 ${asArray(issue.options).map((o) => `「${String(o)}」`).join(' / ')}${got}`
  if (code === 'string_format' || code === 'invalid_format') return `${path}：${typeof issue.pattern === 'string' ? `必须匹配 ${patternSource(issue.pattern)}` : message}${got}`
  const origin = String(issue.origin ?? issue.type ?? '')
  if (code === 'too_small') {
    if (origin === 'array') return `${path}：至少 ${num(issue.minimum, 0)} 项${Array.isArray(current) ? `（本次 ${current.length} 项）` : ''}`
    if (origin === 'string') return `${path}：至少 ${num(issue.minimum, 0)} 字${typeof current === 'string' ? `（本次 ${current.length} 字）` : ''}`
    return `${path}：不得小于 ${num(issue.minimum, 0)}${got}`
  }
  if (code === 'too_big') {
    if (origin === 'array') return `${path}：至多 ${num(issue.maximum, 0)} 项${Array.isArray(current) ? `（本次 ${current.length} 项）` : ''}`
    if (origin === 'string') return `${path}：至多 ${num(issue.maximum, 0)} 字${typeof current === 'string' ? `（本次 ${current.length} 字）` : ''}`
    return `${path}：不得大于 ${num(issue.maximum, 0)}${got}`
  }
  return `${path}：${message}${got}`
}

/** 已符合项：本键的约束摘要（浅层）+ 本次实值概况，供模型跳过它只改被点名的部分 */
function satisfiedNote(key: string, value: unknown): string {
  return `${key} 已符合（${constraintNote(asNode(PLAN_PROPERTIES[key]), false)}），本次=${valueSummary(value)}`
}

/**
 * 方案拒绝回执：一次性列出全部不合格项（不做「首个错误即返回」的截断），
 * 再分节列出本次已符合的关键约束与仍不符合的跨字段不变量，最后附最小合法骨架。
 * 判定值域不变——这里只改报告面。
 */
export function planContractReport(submitted: unknown, issues: unknown[]): string {
  const head = [`方案不符合契约（${issues.length} 项一次列全，不必一轮只改一处）：`]
  issues.forEach((issue, index) => head.push(`${index + 1}. ${issueText(asNode(issue), submitted)}`))
  // 被点名到顶层键的位置不再算「已符合」；其余按模型本次真正交上来的键（不是宿主补的默认）复述约束
  const implicated = new Set(issues.map((raw) => String(asArray(asNode(raw).path)[0] ?? '')))
  const raw = submitted && typeof submitted === 'object' && !Array.isArray(submitted) ? (submitted as Record<string, unknown>) : {}
  const declared = new Set(Object.keys(PLAN_PROPERTIES))
  const satisfied = Object.keys(raw)
    .filter((key) => declared.has(key) && !implicated.has(key) && raw[key] !== undefined)
    .map((key) => satisfiedNote(key, raw[key]))
  const sections: string[] = []
  const shapeParse = creationPlanShapeSchema.safeParse(submitted)
  if (shapeParse.success) {
    let failing: Array<{ label: string; messages: string[] }> = []
    let passed: string[] = []
    try {
      const audit = planInvariantAudit(shapeParse.data as ParsedPlanShape)
      failing = audit.filter((inv) => inv.applies && inv.messages.length)
      passed = audit.filter((inv) => inv.applies && !inv.messages.length).map((inv) => inv.label)
    } catch {
      /* 不变量清点异常时只报形状项，不让回执构建把工具打挂 */
    }
    if (failing.length) sections.push('【仍不符合项 · 跨字段不变量】\n' + failing.map((inv) => `- ${inv.label}：${inv.messages.join('；')}`).join('\n'))
    if (passed.length) sections.push(`【已成立的跨字段不变量】${passed.join('；')}`)
  } else {
    sections.push('【跨字段不变量本轮未判定】结构形状先不合，宿主先修形状；形状全对后才会逐条核对不变量。')
  }
  if (satisfied.length) sections.push(`【本次已符合的形状约束（${shapeParse.success ? '被上面不变量点名的键仍要改' : '这些键的形状不用重写'}）】\n` + satisfied.map((s) => `- ${s}`).join('\n'))
  const unknown = Object.keys(raw).filter((key) => !declared.has(key))
  if (unknown.length) sections.push(`【方案契约里没有这些键】${unknown.map((k) => `「${k}」`).join('、')}——严格契约下多写的键不会忽略、不会兼容，删掉它们。`)
  return [...head, ...sections, planSkeletonBlock()].join('\n')
}

/** 供工具声明与探针共用：模块加载期即派生一次，让契约漂移在启动时响亮失败，不在用户请求里抛 */
export const PLAN_SHAPE_BRIEF = planShapeBrief()
