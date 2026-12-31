import { readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { PROMPTS_DIR, TEMPLATES_DIR } from '../env'
import { createLogger } from '../logger'
import type { Template, TemplateInputDef, TemplateMeta, TemplateStepDef } from './types'
import { formatInputRange, isValidDateInput, rangeViolation } from './types'
import { parseWhenExpr, whenRefs } from './refs'
import { unconsumedInputKeys } from './input-usage'
import { validateTemplateDefaults } from '../services/project-settings'

const log = createLogger('loader')

/** 允许的 action 集合（registry 同步维护；loader 用它做校验）：这是「新模板能声明什么」的写侧硬闸，
 *  保存 / 发布 / Agent 合成 / CI 模板对账四条路径都以它为准；执行侧另有真源是动作注册表。 */
export const KNOWN_ACTIONS = [
  'manual_ingest',
  'publication_ingest', // 复盘回灌：发布记录直接入库
  'literal',
  'ai_text',
  'ai_image',
  'ffmpeg_merge',
  'ai_video',
  'tts',
  'subtitle',
  'memory_write',
  'memory_recall',
  'memory_summary',
  'compliance_check',
  'character_sync',
  'entity_sync',
  'text_split',
  'adapt_audit', // 一致性回查（批 2 接线）
  'video_analyze', // 视频解析含 ASR（批 3 接线）
  'image_analyze', // 图片反推：多模态逐图反推生成提示词（image-reverse 链，video_analyze 同源形态）
  'research', // 材料准备：手动素材合并 / 自动联网检索（赛事口播双模式的统一入料口）
] as const

/** 已退场动作名：动作 key 已从注册表摘除，任何链都派发不到（派发入口取不到实现即抛「未注册」），
 *  因此这里同时把它们从写侧白名单移除——新模板声明即校验失败，自主 Agent 合成的模板也走这条闸。
 *  名单本身保留是为了只读面：历史 run 的模板快照与磁盘上仍可能留存的旧模板文件要能读回步骤形状
 *  （运行详情、返修基准、探针冻结夹具重建都靠它），故 loadTemplate 与 validateRetiredTemplateText
 *  按本名单放行，而 validateTemplateText 与 CI 模板对账不放行。收口点是注册表，不是这份名单。 */
export const RETIRED_ACTIONS = ['dialogue_subtitle'] as const

const cache = new Map<string, Template>()

/** 模板文件路径（null = 不存在；.yaml/.yml 按序探测） */
export function templateFileOf(key: string): string | null {
  for (const ext of ['.yaml', '.yml']) {
    const p = join(TEMPLATES_DIR, `${key}${ext}`)
    try {
      if (statSync(p).isFile()) return p
    } catch {
      // 尝试下一扩展名
    }
  }
  return null
}

/**
 * 模板 key 避让：base 未被占用 → 原样返回；否则追加后缀 -2/-3/…（最多 30 层）；
 * 仍冲突 → null（调用方报错）。template-try 与 edit-save 共用。
 */
export function avoidTemplateKeyConflict(baseKey: string): string | null {
  let finalKey = baseKey
  let suffix = 2
  while (templateFileOf(finalKey) && suffix < 32) {
    finalKey = `${baseKey}-${suffix}`
    suffix += 1
  }
  return templateFileOf(finalKey) ? null : finalKey
}

/** 模板轻量校验：缺关键字段/引用未知 step → 抛错（含模板名与路径提示）。
 *  allowRetired=true 只放开 RETIRED_ACTIONS 里的历史动作名（只读加载口径），现行白名单之外的 key 仍判非法。 */
function validate(raw: Record<string, unknown>, key: string, allowRetired = false): Template {
  const name = typeof raw.name === 'string' ? raw.name : key
  const fail = (msg: string): never => {
    throw new Error(`模板「${name}」(${key}.yaml) 非法：${msg}`)
  }
  if (!Array.isArray(raw.steps) || raw.steps.length === 0) fail('steps 缺失或为空')
  // inputs 声明深校验（kind 合法集 + options 约束 + default 类型与 kind 一致）
  const inputDefs: TemplateInputDef[] = []
  const declaredInputs = new Set<string>()
  const pendingVisible: Array<{ key: string; expr: string }> = []
  if (raw.inputs !== undefined) {
    if (!Array.isArray(raw.inputs)) fail('inputs 需为数组')
    for (const d of raw.inputs as Array<Record<string, unknown>>) {
      const ik = d['key']
      if (typeof ik !== 'string' || !ik) fail('inputs 存在缺 key 的项')
      const kind = d['kind']
      if (!['text', 'files', 'int', 'float', 'bool', 'select', 'multi_select', 'date', 'publications'].includes(String(kind))) {
        return fail(`输入 ${ik} 的 kind「${kind}」非法（支持 text/files/int/float/bool/select/multi_select/date/publications）`)
      }
      if (d['required'] !== undefined && typeof d['required'] !== 'boolean') {
        return fail(`输入 ${ik} 的 required 需为布尔`)
      }
      // select / multi_select 候选项：非空字符串数组且选项不重复
      let options: string[] | undefined
      if (kind === 'select' || kind === 'multi_select') {
        if (!Array.isArray(d['options']) || d['options'].length === 0 || d['options'].some((o) => typeof o !== 'string' || !o.trim())) {
          return fail(`输入 ${ik}（kind: ${kind}）的 options 需为非空字符串数组`)
        }
        options = d['options'] as string[]
        if (new Set(options).size !== options.length) return fail(`输入 ${ik} 的 options 存在重复选项`)
      } else if (d['options'] !== undefined) {
        return fail(`输入 ${ik} 声明了 options 但 kind(${kind}) 不支持（仅 select/multi_select）`)
      }
      // option_labels 候选显示名：仅随 options 出现，需与 options 逐位对齐且非空字符串（仅供 UI 展示，存储/校验仍用原值）
      let optionLabels: string[] | undefined
      if (d['option_labels'] !== undefined) {
        if (!options) return fail(`输入 ${ik} 声明了 option_labels 但无 options（仅 select/multi_select 可用）`)
        if (!Array.isArray(d['option_labels']) || d['option_labels'].length !== options.length || d['option_labels'].some((o) => typeof o !== 'string' || !o.trim())) {
          return fail(`输入 ${ik} 的 option_labels 需为非空字符串数组且与 options 逐位对齐`)
        }
        optionLabels = d['option_labels'] as string[]
      }
      // 值域：仅 int/float 可声明，闭区间、两端至少写其一；default 必须落在值域内（加载期就挡住自相矛盾的模板）
      let range: TemplateInputDef['range']
      if (d['range'] !== undefined) {
        if (kind !== 'int' && kind !== 'float') {
          return fail(`输入 ${ik} 声明了 range 但 kind(${kind}) 不支持（仅 int/float）`)
        }
        const r = d['range']
        if (!r || typeof r !== 'object' || Array.isArray(r)) {
          return fail(`输入 ${ik} 的 range 需为对象（如 {min: 1, max: 60}）`)
        }
        const ro = r as Record<string, unknown>
        const unknownBounds = Object.keys(ro).filter((k) => k !== 'min' && k !== 'max')
        if (unknownBounds.length) return fail(`输入 ${ik} 的 range 仅支持 min / max（收到 ${unknownBounds.join(', ')}）`)
        if (ro['min'] === undefined && ro['max'] === undefined) {
          return fail(`输入 ${ik} 的 range 至少需声明 min 或 max 之一`)
        }
        for (const bound of ['min', 'max'] as const) {
          const bv = ro[bound]
          if (bv === undefined) continue
          if (typeof bv !== 'number' || !Number.isFinite(bv)) return fail(`输入 ${ik} 的 range.${bound} 需为有限数字`)
          if (kind === 'int' && !Number.isInteger(bv)) return fail(`输入 ${ik}（kind: int）的 range.${bound} 需为整数`)
        }
        const min = ro['min'] as number | undefined
        const max = ro['max'] as number | undefined
        if (min !== undefined && max !== undefined && min > max) {
          return fail(`输入 ${ik} 的 range 下限 ${min} 大于上限 ${max}`)
        }
        range = { ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) }
      }
      const dv = d['default']
      if (dv !== undefined) {
        const typeOk =
          kind === 'bool' ? typeof dv === 'boolean'
          : kind === 'int' ? typeof dv === 'number' && Number.isInteger(dv)
          : kind === 'float' ? typeof dv === 'number' && Number.isFinite(dv)
          : kind === 'multi_select' ? Array.isArray(dv) && dv.every((x) => typeof x === 'string')
          : typeof dv === 'string'
        if (!typeOk) return fail(`输入 ${ik} 的 default 类型与 kind(${kind}) 不一致`)
        if (kind === 'select' && !options!.includes(dv as string)) return fail(`输入 ${ik} 的 default「${String(dv)}」不在 options 候选项内`)
        if (kind === 'multi_select' && (dv as string[]).some((x) => !options!.includes(x))) return fail(`输入 ${ik} 的 default 含不在 options 候选项内的选项`)
        if (kind === 'date' && !isValidDateInput(dv)) return fail(`输入 ${ik} 的 default 需为合法日期（YYYY-MM-DD）`)
        if (range && rangeViolation(range, dv as number)) {
          return fail(`输入 ${ik} 的 default「${String(dv)}」超出值域（${formatInputRange(range)}）`)
        }
      }
      // 条件显隐：表达式必须可解析且只引用 input.*（步骤计数在表单里没有意义）
      if (d['visible_when'] !== undefined) {
        if (typeof d['visible_when'] !== 'string' || !d['visible_when'].trim()) {
          return fail(`输入 ${ik} 的 visible_when 需为非空字符串`)
        }
        try {
          const op = parseWhenExpr(d['visible_when'])
          if (op.t === 'step_count') return fail(`输入 ${ik} 的 visible_when 不支持步骤计数（仅 input.* 表达式）`)
          pendingVisible.push({ key: ik as string, expr: d['visible_when'] })
        } catch (err) {
          return fail(`输入 ${ik} 的 visible_when 无法解析：${(err as Error).message}`)
        }
      }
      if (d['auto'] !== undefined && d['auto'] !== 'date_compact' && d['auto'] !== 'timestamp') {
        return fail(`输入 ${ik} 的 auto「${String(d['auto'])}」非法（支持 date_compact / timestamp）`)
      }
      inputDefs.push({
        key: ik as string,
        label: typeof d['label'] === 'string' ? d['label'] : undefined,
        kind: kind as TemplateInputDef['kind'],
        required: d['required'] === true,
        accept: Array.isArray(d['accept']) ? (d['accept'] as string[]) : undefined,
        options,
        option_labels: optionLabels,
        range,
        default: dv as TemplateInputDef['default'],
        visible_when: typeof d['visible_when'] === 'string' ? d['visible_when'] : undefined,
        auto: d['auto'] as TemplateInputDef['auto'],
      })
      declaredInputs.add(ik as string)
    }
    // 引用校验后置：visible_when 可引用声明在它后面的输入
    for (const pv of pendingVisible) {
      const ref = whenRefs(parseWhenExpr(pv.expr))
      if (!ref.inputKey || !declaredInputs.has(ref.inputKey)) {
        return fail(`输入 ${pv.key} 的 visible_when 引用了未声明的输入「${ref.inputKey ?? '?'}」`)
      }
    }
  }
  const steps: TemplateStepDef[] = []
  const seenKeys = new Set<string>()
  const order = new Map<string, number>()
  for (const sRaw of raw.steps as Array<Record<string, unknown>>) {
    const key = sRaw['key']
    if (typeof key !== 'string' || key === '') return fail('存在无 key 的步骤')
    if (seenKeys.has(key)) return fail(`步骤 key 重复: ${key}`)
    seenKeys.add(key)
    const action = sRaw['action']
    if (typeof action !== 'string') return fail(`步骤 ${key} 缺 action`)
    if (!(KNOWN_ACTIONS as readonly string[]).includes(action) && !(allowRetired && (RETIRED_ACTIONS as readonly string[]).includes(action))) {
      return fail(`步骤 ${key} 的 action「${action}」未注册（已知: ${KNOWN_ACTIONS.join('/')}）`)
    }
    const inputs = sRaw['inputs']
    if (!inputs || typeof inputs !== 'object') return fail(`步骤 ${key} 缺 inputs`)
    if (sRaw['gate']) {
      const g = sRaw['gate'] as Record<string, unknown>
      if (g.mode !== 'required' || typeof g.message !== 'string') {
        return fail(`步骤 ${key} 的 gate 需为 {mode: required, message: string}`)
      }
      if (g['skip_label'] !== undefined && typeof g['skip_label'] !== 'string') {
        return fail(`步骤 ${key} 的 gate.skip_label 需为字符串`)
      }
      if (g['reject'] !== undefined && g['reject'] !== 'stop') return fail(`步骤 ${key} 的 gate.reject 仅支持 stop`)
      if (g['reject'] === 'stop' && g['skip_label']) return fail(`步骤 ${key} 的停止型审阅不允许免审跳过`)
      if (g['when'] !== undefined && !isExprList(g['when'])) {
        return fail(`步骤 ${key} 的 gate.when 需为字符串或字符串数组`)
      }
    }
    if (sRaw['batch']) {
      const b = sRaw['batch'] as Record<string, unknown>
      if (typeof b.field !== 'string' || !b.field) return fail(`步骤 ${key} 的 batch 缺 field`)
      const mc = b['max_concurrent'] ?? b['maxConcurrent']
      if (mc !== undefined && (typeof mc !== 'number' || !Number.isInteger(mc) || mc < 1)) {
        return fail(`步骤 ${key} 的 batch.max_concurrent 需为 ≥1 的整数`)
      }
      if (b['retry'] !== undefined && (typeof b['retry'] !== 'number' || !Number.isInteger(b['retry']) || b['retry'] < 0)) {
        return fail(`步骤 ${key} 的 batch.retry 需为 ≥0 的整数`)
      }
    }
    const title = sRaw['title']
    const when = sRaw['when']
    if (when !== undefined && !isExprList(when)) {
      return fail(`步骤 ${key} 的 when 需为字符串或字符串数组`)
    }
    const whenAny = sRaw['when_any']
    if (whenAny !== undefined && (!Array.isArray(whenAny) || whenAny.some((x) => typeof x !== 'string'))) {
      return fail(`步骤 ${key} 的 when_any 需为字符串数组`)
    }
    const after = sRaw['after']
    if (after !== undefined && (!Array.isArray(after) || after.some((x) => typeof x !== 'string'))) {
      return fail(`步骤 ${key} 的 after 需为字符串数组（步骤 key 列表）`)
    }
    if (sRaw['after_skipped'] !== undefined && sRaw['after_skipped'] !== 'continue') return fail(`步骤 ${key} 的 after_skipped 仅支持 continue`)
    steps.push({
      key,
      action,
      title: typeof title === 'string' ? title : key,
      inputs: inputs as Record<string, unknown>,
      params: (sRaw['params'] as Record<string, unknown> | undefined) ?? {},
      gate: sRaw['gate'] as TemplateStepDef['gate'],
      batch: normalizeBatch(sRaw['batch']),
      output: sRaw['output'] as TemplateStepDef['output'],
      when: when as TemplateStepDef['when'],
      when_any: whenAny as TemplateStepDef['when_any'],
      after: after as TemplateStepDef['after'],
      ...(sRaw['after_skipped'] === 'continue' ? { after_skipped: 'continue' as const } : {}),
    })
    order.set(key, steps.length - 1)
  }
  // 条件表达式静态校验：when/when_any/gate.when 引用的 input 键必须在 inputs 声明、
  // steps.x.count 与 after 引用的步骤必须存在且位于本步骤之前
  const checkStepRef = (s: TemplateStepDef, target: string, what: string): void => {
    if (!seenKeys.has(target)) return fail(`步骤 ${s.key} 的 ${what} 引用了不存在的步骤 ${target}`)
    if ((order.get(s.key) ?? 0) <= (order.get(target) ?? -1)) {
      return fail(`步骤 ${s.key} 的 ${what} 引用了非前置步骤 ${target}（仅可引用上游）`)
    }
  }
  for (const s of steps) {
    const exprs = [
      ...(Array.isArray(s.when) ? s.when : s.when ? [s.when] : []),
      ...(s.when_any ?? []),
      ...(s.gate?.when ? (Array.isArray(s.gate.when) ? s.gate.when : [s.gate.when]) : []),
    ]
    for (const rawExpr of exprs) {
      let op
      try {
        op = parseWhenExpr(rawExpr)
      } catch (err) {
        return fail(`步骤 ${s.key} 的条件表达式非法：${(err as Error).message}`)
      }
      const refs = whenRefs(op)
      if (refs.inputKey && !declaredInputs.has(refs.inputKey)) {
        return fail(`步骤 ${s.key} 的条件表达式「${rawExpr}」引用了未声明的输入 ${refs.inputKey}`)
      }
      if (refs.stepKey) checkStepRef(s, refs.stepKey, `条件表达式「${rawExpr}」`)
    }
    for (const target of s.after ?? []) {
      checkStepRef(s, target, 'after')
    }
  }
  // 引用前向校验：steps.x.xxx 必须指向前置步骤
  for (const s of steps) {
    for (const [k, v] of Object.entries(s.inputs)) {
      if (typeof v !== 'string') continue
      const m = /^steps\.([\w-]+)\.(asset|assets)$/.exec(v)
      if (m) {
        const target = m[1]!
        if (!seenKeys.has(target)) return fail(`步骤 ${s.key} 的 inputs.${k} 引用了不存在的步骤 ${target}`)
        if ((order.get(s.key) ?? 0) <= (order.get(target) ?? -1)) {
          return fail(`步骤 ${s.key} 的 inputs.${k} 引用了非前置步骤 ${target}（仅可引用上游）`)
        }
      }
    }
  }
  // params 引用校验：与 inputs 同一套引用形态（input.x 须已声明、steps.x.asset(s) 须为前置步骤；
  // assets purpose=p 不限前置，与 inputs 同口径）；嵌套对象/数组逐层检出，无引用字面量原样放行。
  const collectParamStrings = (v: unknown, out: string[]): void => {
    if (typeof v === 'string') out.push(v)
    else if (Array.isArray(v)) for (const x of v) collectParamStrings(x, out)
    else if (v && typeof v === 'object') for (const x of Object.values(v as Record<string, unknown>)) collectParamStrings(x, out)
  }
  for (const s of steps) {
    const vals: string[] = []
    collectParamStrings(s.params ?? {}, vals)
    for (const v of vals) {
      const im = /^input\.([\w-]+)$/.exec(v)
      if (im) {
        if (!declaredInputs.has(im[1]!)) return fail(`步骤 ${s.key} 的 params 引用了未声明的输入 ${im[1]}`)
        continue
      }
      const sm = /^steps\.([\w-]+)\.(asset|assets)$/.exec(v)
      if (sm) {
        const target = sm[1]!
        if (!seenKeys.has(target)) return fail(`步骤 ${s.key} 的 params 引用了不存在的步骤 ${target}`)
        if ((order.get(s.key) ?? 0) <= (order.get(target) ?? -1)) {
          return fail(`步骤 ${s.key} 的 params 引用了非前置步骤 ${target}（仅可引用上游）`)
        }
      }
    }
  }
  // 展示元数据（scene/next）：类型非法即报错；缺省 undefined（不参与引擎执行）
  const sceneRaw = raw['scene']
  if (sceneRaw !== undefined && (typeof sceneRaw !== 'string' || !sceneRaw)) {
    return fail('scene 需为非空字符串（produce/plan/operate）')
  }
  const nextRaw = raw['next']
  if (nextRaw !== undefined && (!Array.isArray(nextRaw) || nextRaw.some((x) => typeof x !== 'string' || !x))) {
    return fail('next 需为模板 key 字符串数组')
  }
  // 跨字段必填组：至少两项、键不重复、且都必须已在 inputs 声明——写成一项等于 required，写没声明的键永远判不过
  const requireAnyRaw = raw['require_any']
  let requireAny: string[] | undefined
  if (requireAnyRaw !== undefined) {
    if (!Array.isArray(requireAnyRaw) || requireAnyRaw.length < 2 || requireAnyRaw.some((x) => typeof x !== 'string' || !x)) {
      return fail('require_any 需为至少两个输入键的字符串数组（如 [photos, clips]）')
    }
    const keys = requireAnyRaw as string[]
    if (new Set(keys).size !== keys.length) return fail('require_any 存在重复输入键')
    const undeclared = keys.filter((k) => !declaredInputs.has(k))
    if (undeclared.length) return fail(`require_any 引用了未声明的输入 ${undeclared.join('、')}`)
    requireAny = keys
  }
  return {
    key,
    version: typeof raw.version === 'number' ? raw.version : 1,
    name,
    description: typeof raw.description === 'string' ? raw.description : undefined,
    genre: typeof raw.genre === 'string' ? raw.genre : 'other',
    scene: typeof sceneRaw === 'string' ? sceneRaw : undefined,
    next: Array.isArray(nextRaw) ? (nextRaw as string[]) : undefined,
    inputs: inputDefs,
    require_any: requireAny,
    defaults: (raw.defaults as Record<string, unknown> | undefined) ?? {},
    steps,
  }
}

/** when/gate.when 字段形态检查：字符串或字符串数组 */
function isExprList(v: unknown): v is string | string[] {
  if (typeof v === 'string') return true
  return Array.isArray(v) && v.every((x) => typeof x === 'string')
}

/**
 * batch 归一化：YAML 惯用 snake_case（max_concurrent）→ 类型层 camelCase（maxConcurrent）。
 * 此前未归一化导致模板写的 max_concurrent 从未生效（恒走默认 2）——模板写法保持不变。
 */
function normalizeBatch(v: unknown): TemplateStepDef['batch'] {
  if (!v || typeof v !== 'object') return undefined
  const b = v as Record<string, unknown>
  return {
    field: String(b['field']),
    maxConcurrent: (b['max_concurrent'] ?? b['maxConcurrent']) as number | undefined,
    retry: b['retry'] as number | undefined,
  }
}

/** 读取并校验模板（进程内缓存；改文件后重启或 force 刷新） */
export function loadTemplate(key: string, force = false): Template {
  const hit = cache.get(key)
  if (hit && !force) return hit
  const file = templateFileOf(key)
  if (!file) throw new Error(`模板「${key}」不存在于 ${TEMPLATES_DIR}`)
  let raw: Record<string, unknown>
  try {
    raw = parseYaml(readFileSync(file, 'utf8')) as Record<string, unknown>
  } catch (err) {
    throw new Error(`模板「${key}」YAML 解析失败: ${(err as Error).message}`)
  }
  if (typeof raw !== 'object' || !raw) throw new Error(`模板「${key}」内容为空`)
  // 只读加载口径：退场动作名仍允许出现（历史模板文件回磁盘时不阻断运行详情与摘要对账），执行侧由注册表拒绝
  const tpl = validate(raw, key, true)
  cache.set(key, tpl)
  return tpl
}

/** 分类元数据标记位：独立于 loadTemplate 的原始 YAML 顶层读取路径，绝不进入被哈希的 Template 对象，
 *  因此改这些字段不改 templateHash、不误伤存量 run（分类是治理属性，非执行数据）。 */
export interface TemplateFlags {
  /** 轻松创作批准链内部模板（仅对话页调度，专业端选择器据此过滤） */
  conversationOnly: boolean
  /** 出厂内置模板（用户只读，不可改删） */
  builtin: boolean
  /** 审阅闸勾选时切换到的同构带闸变体模板 key（缺省 → 勾选无效） */
  reviewVariant?: string
}

const flagCache = new Map<string, TemplateFlags>()

/**
 * 读取模板分类元数据（单一真源 = 各 YAML 顶层 visibility/builtin/review_variant 字段）。
 * 自带缓存；文件缺失或解析失败保守返回全 false（不抛错，执行合法性由 loadTemplate 另管）。
 */
export function templateFlags(key: string): TemplateFlags {
  const k = key.toLowerCase()
  const hit = flagCache.get(k)
  if (hit) return hit
  const flags: TemplateFlags = { conversationOnly: false, builtin: false }
  const file = templateFileOf(k)
  if (file) {
    try {
      const raw = parseYaml(readFileSync(file, 'utf8')) as Record<string, unknown>
      flags.conversationOnly = raw['visibility'] === 'conversation'
      flags.builtin = raw['builtin'] === true
      const rv = raw['review_variant']
      if (typeof rv === 'string' && rv) flags.reviewVariant = rv
    } catch {
      /* 坏文件视为非内置/非专用；真正的解析错误由 loadTemplate 负责抛出 */
    }
  }
  flagCache.set(k, flags)
  return flags
}

/** prompt_tpl 引用体检：返回缺失的提示词文件（相对 PROMPTS_DIR 路径）列表 */
export function missingPromptsOf(tpl: Template): string[] {
  const missing = new Set<string>()
  for (const s of tpl.steps) {
    const p = s.params?.['prompt_tpl']
    if (typeof p !== 'string' || !p) continue
    try {
      if (!statSync(join(PROMPTS_DIR, p)).isFile()) missing.add(p)
    } catch {
      missing.add(p)
    }
  }
  return [...missing]
}

/** 模板文本校验结果（POST /templates/validate 与保存前检查共用） */
export interface TemplateValidation {
  ok: boolean
  errors: string[]
  warnings: string[]
  template?: Template
}

/**
 * 模板 defaults 不得钉供应商：模板只表达画幅/时长/档位等通道需求，具体供应商实例由「AI 配置」的
 * 默认实例（或项目 settings / run 参数覆盖）决定。钉死 provider 会让「换默认实例」对模板失效，
 * 并把模板与某家供应商的型号生命周期绑死。历史 run 快照不受本校验影响（只校验模板文本层）。
 */
function defaultsProviderPinErrors(defaults: unknown): string[] {
  if (!defaults || typeof defaults !== 'object' || Array.isArray(defaults)) return []
  const errors: string[] = []
  for (const group of ['video', 'image', 'audio', 'llm'] as const) {
    const block = (defaults as Record<string, unknown>)[group]
    if (!block || typeof block !== 'object' || Array.isArray(block)) continue
    const provider = (block as Record<string, unknown>)['provider']
    if (typeof provider === 'string' && provider.trim()) {
      errors.push(`defaults.${group}.provider 不允许写死在模板中（收到「${provider.trim()}」）：供应商实例由「AI 配置」默认实例决定；确需指定请在项目设置或 run 参数覆盖`)
    }
  }
  return errors
}

/**
 * 纯文本校验（不落盘）：YAML 语法/结构/引用错误 → errors；
 * prompt_tpl 文件缺失 → warnings（运行时才致命，编辑期放行）。
 * allowRetired 只由下面两个导出口决定：写侧放行 false，历史只读重建放行 true。
 */
function validateTemplateTextWith(text: string, expectKey: string | undefined, allowRetired: boolean): TemplateValidation {
  const errors: string[] = []
  const warnings: string[] = []
  let raw: unknown
  try {
    raw = parseYaml(text)
  } catch (err) {
    return { ok: false, errors: [`YAML 解析失败: ${(err as Error).message}`], warnings }
  }
  if (typeof raw !== 'object' || !raw || Array.isArray(raw)) {
    return { ok: false, errors: ['内容为空或非对象'], warnings }
  }
  const rawObj = raw as Record<string, unknown>
  const keyInYaml = typeof rawObj['key'] === 'string' && rawObj['key'] ? (rawObj['key'] as string) : undefined
  const key = expectKey ?? keyInYaml
  if (!key) return { ok: false, errors: ['缺少 key 字段'], warnings }
  if (!/^[\w-]+$/.test(key)) {
    return { ok: false, errors: [`key「${key}」非法（仅字母/数字/下划线/中划线）`], warnings }
  }
  if (keyInYaml && keyInYaml !== key) {
    return { ok: false, errors: [`YAML 内 key「${keyInYaml}」与目标 key「${key}」不一致（key 不可改）`], warnings }
  }
  try {
    const tpl = validate(rawObj, key, allowRetired)
    // 模板默认值与项目设置同形同闸：`defaults.video` 写错档位/尺寸的修法与后果都一样，
    // 判定复用服务层的字段白名单，只把报错前缀换成 `defaults`；在此之上再加一层引用规则——
    // 数字默认位可以写 `input.<key>` 跟随运行输入（名单与解析器同源，见 project-settings）。
    // 落在文本校验而不是 loadTemplate，是为了让保存 / 发布 / Agent 合成 / CI 四条写路径都被拦住，
    // 而历史文件仍能加载执行（不误伤存量 run）。
    errors.push(...validateTemplateDefaults(rawObj['defaults'], tpl.inputs))
    errors.push(...defaultsProviderPinErrors(rawObj['defaults']))
    // 说明书与步骤消费面必须对得上：没有任何取值点的声明键会让用户填了不生效，而二选一（require_any）
    // 里混进这种键更糟——只填那一侧照样过启动校验，跑到需要值的步骤才炸，可能已烧掉一次付费调用。
    // 判「无消费点」是保守结论（YAML 无引用且不在代码直读名单内），写在文本校验里而不是加载期，历史模板仍可加载。
    const unconsumed = unconsumedInputKeys(tpl)
    if (unconsumed.length) {
      const dead = new Set(unconsumed)
      const labelOf = (inputKey: string) => {
        const def = tpl.inputs.find((i) => i.key === inputKey)
        return `「${def?.label ?? inputKey}」(${inputKey})`
      }
      const deadGroup = (tpl.require_any ?? []).filter((inputKey) => dead.has(inputKey))
      if (deadGroup.length) {
        errors.push(
          `require_any 组里的 ${deadGroup.map(labelOf).join('、')} 没有任何步骤引用它：填了等于没填，` +
            '「至少填一项」会退化成必须填另一侧。请把它接进步骤输入/参数/条件，或从 require_any 里删掉',
        )
      }
      for (const inputKey of unconsumed) {
        if (deadGroup.includes(inputKey)) continue
        warnings.push(
          `输入${labelOf(inputKey)} 没有任何步骤引用它：${tpl.inputs.find((i) => i.key === inputKey)?.required ? '它还被标成必填，等于要求用户填一项不影响产物的东西' : '填了不会生效'}。` +
            '确认无用的话从 inputs 里删掉，要生效就接进步骤',
        )
      }
    }
    for (const miss of missingPromptsOf(tpl)) warnings.push(`params.prompt_tpl 引用的提示词文件不存在: ${miss}`)
    for (const nk of tpl.next ?? []) {
      if (!templateFileOf(nk)) warnings.push(`next 引用的模板不存在: ${nk}`)
    }
    return { ok: errors.length === 0, errors, warnings, template: tpl }
  } catch (err) {
    return { ok: false, errors: [(err as Error).message], warnings }
  }
}

/** 写侧文本校验：保存 / 发布 / Agent 合成模板 / CI 模板对账都以这份白名单为准，声明退场动作即失败。 */
export function validateTemplateText(text: string, expectKey?: string): TemplateValidation {
  return validateTemplateTextWith(text, expectKey, false)
}

/** 退场动作的历史重建口径（与 loadTemplate 同一份放行名单）：只服务只读面——探针按退场时刻逐字冻结的
 *  YAML 重建 Template 对象，以及历史 run 的模板回退。任何写路径改用它，等于把退场动作重新接回。 */
export function validateRetiredTemplateText(text: string, expectKey: string): TemplateValidation {
  return validateTemplateTextWith(text, expectKey, true)
}

/** 原子保存模板（临时文件 → 校验 → rename 覆盖；失败保留原文件并清理临时件） */
export function saveTemplate(key: string, text: string): Template {
  if (!/^[\w-]+$/.test(key)) throw new Error(`模板 key「${key}」非法`)
  // [内置保护] 兜底拦截：系统内置模板不可覆盖（routes 层已先行 409；此处防任何未来调用路径误伤出厂资产）
  if (templateFlags(key).builtin) throw new Error(`模板「${key}」是系统内置模板，不可修改`)
  const res = validateTemplateText(text, key)
  if (!res.ok || !res.template) throw new Error(`模板「${key}」校验未通过：${res.errors.join('；')}`)
  const target = templateFileOf(key) ?? join(TEMPLATES_DIR, `${key}.yaml`)
  const tmp = join(TEMPLATES_DIR, `.${key}.tmp-${Date.now()}.yaml`)
  writeFileSync(tmp, text, 'utf8')
  try {
    renameSync(tmp, target)
  } catch (err) {
    try {
      unlinkSync(tmp)
    } catch {
      // 清理失败忽略
    }
    throw new Error(`模板「${key}」写入失败: ${(err as Error).message}`)
  }
  invalidateTemplate(key)
  log.info(`模板「${key}」已保存（${text.length} 字符）`)
  return res.template
}

/** 删除模板文件（不存在 → 抛错） */
export function deleteTemplate(key: string): void {
  const file = templateFileOf(key)
  if (!file) throw new Error(`模板「${key}」不存在`)
  // [内置保护] 兜底拦截：系统内置模板不可删除（routes 层已先行 409）
  if (templateFlags(key).builtin) throw new Error(`模板「${key}」是系统内置模板，不可删除`)
  unlinkSync(file)
  invalidateTemplate(key)
  log.info(`模板「${key}」已删除`)
}

/** 扫描模板目录（坏文件跳过并告警） */
export function listTemplates(): TemplateMeta[] {
  const metas: TemplateMeta[] = []
  for (const name of readdirSync(TEMPLATES_DIR)) {
    const m = /^([\w-]+)\.ya?ml$/.exec(name)
    if (!m) continue
    const key = m[1]!
    try {
      const tpl = loadTemplate(key)
      metas.push({
        key,
        name: tpl.name,
        description: tpl.description,
        genre: tpl.genre,
        version: tpl.version,
        stepCount: tpl.steps.length,
        updatedAt: statSync(join(TEMPLATES_DIR, name)).mtimeMs,
        promptsDirty: missingPromptsOf(tpl).length > 0,
        scene: tpl.scene,
        next: tpl.next,
      })
    } catch (err) {
      log.warn(`模板 ${name} 被跳过: ${(err as Error).message}`)
    }
  }
  return metas.sort((a, b) => a.key.localeCompare(b.key))
}

/** 清除缓存（模板文件热更新时用） */
export function invalidateTemplate(key?: string): void {
  if (key) {
    cache.delete(key)
    flagCache.delete(key.toLowerCase())
  } else {
    cache.clear()
    flagCache.clear()
  }
}

export interface RunTemplateSource {
  templateKey: string
  templateSnapshot: string | null
}

/**
 * run 的模板来源：优先 template_snapshot（run 创建时固化），
 * 缺失/损坏 → 回退 loadTemplate 并告警（存量 run 兼容）。
 */
export function templateForRun(run: RunTemplateSource): Template {
  if (run.templateSnapshot) {
    try {
      const tpl = JSON.parse(run.templateSnapshot) as Template
      if (tpl && typeof tpl === 'object' && tpl.key === run.templateKey && Array.isArray(tpl.steps)) return tpl
      log.warn(`run「${run.templateKey}」模板快照损坏，回退文件加载`)
    } catch {
      log.warn(`run「${run.templateKey}」模板快照解析失败，回退文件加载`)
    }
  }
  return loadTemplate(run.templateKey)
}
