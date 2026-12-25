/**
 * 决策归一（LLM 输出 = 建议值，服务端权威归一）。
 * 归一不是转录：每一项越界/编造都可能变成真实计费，所以能力越界拉回、幽灵引用剔除、
 * synth 全文过校验器，全部「可见不静默」（capabilityNotes 随决策落库、面板可检视）。
 */
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { CreationError } from '../contract'
import { hashJson } from '../../../hash'
import type { AgentReply } from './reply-schema'
import { SYNTH_FORBIDDEN_ACTIONS, SYNTH_STEPS_MAX, agentDecisionSchema, inputSpecItemSchema, type AgentDecision, type AgentMode, type InputSpecItem } from './decision-schema'
import { FALLBACK_ROLE, getRole, resolveRole, roleCan, type RoleCard } from './roles'
import type { CatalogEntry } from './template-catalog'

export interface NormalizeContext {
  sessionId: number
  /** 本会话可用资产 id（已编译 refs ∪ 本轮上传附件）：inputSpec 的 asset/assets 引用只能落在此集合，禁止 LLM 编造 */
  allowedAssetIds: Set<number>
  /**
   * 模板调度范围闸是否生效，缺省生效。一句话任务把目录锁在用户已经点选的那一枚模板上、
   * 模型只补必填输入不做选型，此时按角色范围拉回只会产出一条用户无从行动的越界备注。
   */
  roleScope?: boolean
}

/**
 * 未注册角色 → 回落策划（兜底角色能力最全）；执行模式或模板调度范围越界 → 由 planner（全能）承接并留痕。
 * 除声明面范围（modes / templateKeys）外，还核验从目录事实取数的附加调度闸：
 * - reviewGateOnly：目标模板必须真的自带不可免审的人工审阅闸口（审片质检的问责前提）；
 * - voiceTrackOnly：目标模板必须真的有配音步骤（声音设计的问责前提——无人声轨就无声线可设计）；
 * - postEditOnly：目标模板必须真的有成片合成或字幕步骤（剪辑合成的问责前提——无时间线就无镜长可返修）；
 * - complianceOnly：目标模板必须真的跑合规核验步骤（合规审校的问责前提——不跑核验就没有命中记录可指认）；
 * - chainNextOnly：链式排产逐段必须落在前一段登记的推荐下游内（制片的可复算前提）。
 * 范围闸按整条决策生效：一条决策只有一个署名位，链式逐段换角会把问责面撕开，
 * 所以任一段越界即整链改由兜底角色承接（留痕点名具体越界模板，读者不必回看代码即知为何换人）。
 */
function applyCapability(
  role: RoleCard,
  mode: AgentMode,
  targetKeys: string[],
  catalog: CatalogEntry[],
  ctx: NormalizeContext,
  notes: string[],
): RoleCard {
  const planner = getRole(FALLBACK_ROLE)!
  if (!roleCan(role, mode)) {
    notes.push(`${role.name}不具备「${mode}」执行能力，已由${planner.name}承接本次规划`)
    return planner
  }
  if (ctx.roleScope === false) return role
  // 空串是「模板键缺失」形态，由目录核验点名，不在这里冒充一枚越界模板
  const offenders = [...new Set(targetKeys.filter((key) => key && !roleCan(role, mode, key)))]
  if (offenders.length) {
    notes.push(`${role.name}的调度范围不含模板「${offenders.join('、')}」，已由${planner.name}承接本次规划`)
    return planner
  }
  const entryOf = (key: string): CatalogEntry | undefined => (key ? catalog.find((t) => t.key === key) : undefined)
  // 事实型调度闸同形（注册表旗标 × 目录能力字段 × 留痕措辞）：再加一枚同类闸只动这张表和角色声明，
  // 不复制判定分支——缺目录事实的角色保守放行，与 templateOrigin 的宽松口径一致。
  const factGates: Array<{ on?: boolean; field: 'reviewGate' | 'voiceTrack' | 'postEdit' | 'complianceCheck'; reason: (keys: string[]) => string }> = [
    {
      on: role.reviewGateOnly, field: 'reviewGate',
      reason: (k) => `${role.name}只接自带「不可免审人工审阅闸口」的产线，模板「${k.join('、')}」跑完不会停下来等人工审`,
    },
    {
      on: role.voiceTrackOnly, field: 'voiceTrack',
      reason: (k) => `${role.name}只接链上真有配音环节的产线，模板「${k.join('、')}」不产人声轨、运行期声线在它身上没有作用点`,
    },
    {
      on: role.postEditOnly, field: 'postEdit',
      reason: (k) => `${role.name}只接链上真有成片合成或字幕环节的产线，模板「${k.join('、')}」不产时间线与字幕、镜长与字幕时序在它身上没有返修入口`,
    },
    {
      on: role.complianceOnly, field: 'complianceCheck',
      reason: (k) => `${role.name}只接链上真跑合规核验的产线，模板「${k.join('、')}」不跑词库核验、没有命中与分级记录可供指认`,
    },
  ]
  for (const gate of factGates) {
    if (!gate.on) continue
    const misses = [...new Set(targetKeys.filter((key) => (entryOf(key)?.[gate.field] ?? true) === false))]
    if (misses.length) {
      notes.push(`${gate.reason(misses)}，已由${planner.name}承接本次规划`)
      return planner
    }
  }
  if (role.chainNextOnly && mode === 'chain') {
    const unregistered: string[] = []
    for (let i = 1; i < targetKeys.length; i++) {
      const prev = entryOf(targetKeys[i - 1]!)
      const cur = targetKeys[i]!
      if (!prev || !cur) continue
      if (!prev.next?.includes(cur)) unregistered.push(`${targetKeys[i - 1]}→${cur}`)
    }
    if (unregistered.length) {
      notes.push(`${role.name}的排产须沿目录登记的推荐下游衔接，未登记的衔接（${unregistered.join('、')}）已由${planner.name}承接本次规划`)
      return planner
    }
  }
  return role
}

/** 模板引用核验：必须命中目录（conversationOnly 天然不在目录内） */
function requireCatalogEntry(catalog: CatalogEntry[], key: unknown, what: string): CatalogEntry {
  if (typeof key !== 'string' || !key) throw new CreationError('route_invalid', `${what}缺少有效模板 key`, 422)
  const entry = catalog.find((t) => t.key === key)
  if (!entry) throw new CreationError('route_invalid', `${what}引用的模板「${key}」不在可调度目录内（对话专用模板或不存在），请重新规划`, 422)
  return entry
}

/** 输入物化声明核验：asset 引用必须在会话可用集合内（幽灵 id 剔除并留痕，不编造执行输入） */
function sanitizeInputSpec(raw: Record<string, unknown> | undefined, ctx: NormalizeContext, notes: string[]): Record<string, InputSpecItem> {
  const out: Record<string, InputSpecItem> = {}
  for (const [field, value] of Object.entries(raw ?? {})) {
    const parsed = inputSpecItemSchema.safeParse(value)
    if (!parsed.success) {
      notes.push(`输入「${field}」的取值声明不符合契约，已剔除（将按模板默认值或预检拦截处理）`)
      continue
    }
    const item = parsed.data
    if (item.kind === 'asset' && !ctx.allowedAssetIds.has(item.assetId)) {
      notes.push(`输入「${field}」引用的素材 #${item.assetId} 不在本会话可用集合内，已剔除（不编造来料）`)
      continue
    }
    if (item.kind === 'assets') {
      const kept = item.assetIds.filter((id) => ctx.allowedAssetIds.has(id))
      if (kept.length !== item.assetIds.length) notes.push(`输入「${field}」有 ${item.assetIds.length - kept.length} 个素材不在本会话可用集合内，已剔除`)
      if (!kept.length) continue
      out[field] = { ...item, assetIds: kept }
      continue
    }
    out[field] = item
  }
  return out
}

/** InputSpecItem → workflow inputSpec token 文法（$prev.* 产物 / 字面量字符串，int/bool 由下游 normalizeInput 转型） */
export function toWorkflowToken(item: InputSpecItem): string | undefined {
  switch (item.kind) {
    case 'text': return item.value
    case 'number': return String(item.value)
    case 'boolean': return String(item.value)
    case 'asset': return String(item.assetId)
    case 'assets': return JSON.stringify(item.assetIds)
    case 'prev': return item.ref.startsWith('$prev.') ? item.ref : `$prev.assets:${item.ref}`
    case 'default': return undefined
  }
}

/** synth YAML 权威重写：key 强制为仿制前缀键、注入 visibility/builtin、危险动作与步数闸门在过校验器之前先行拒绝 */
function sanitizeSynthYaml(rawYaml: unknown, ctx: NormalizeContext, notes: string[]): { name: string; templateKey: string; yaml: string; stepCount: number; yamlHash: string } {
  if (typeof rawYaml !== 'string' || !rawYaml.trim()) throw new CreationError('route_invalid', '临时模板缺少 YAML 内容', 422)
  let doc: unknown
  try {
    doc = parseYaml(rawYaml)
  } catch (err) {
    throw new CreationError('synth_invalid', `临时模板 YAML 解析失败：${(err as Error).message}`, 422)
  }
  if (typeof doc !== 'object' || !doc || Array.isArray(doc)) throw new CreationError('synth_invalid', '临时模板内容为空或非对象', 422)
  const obj = doc as Record<string, unknown>
  const steps = obj['steps']
  if (!Array.isArray(steps) || !steps.length) throw new CreationError('synth_invalid', '临时模板缺少 steps', 422)
  if (steps.length > SYNTH_STEPS_MAX) throw new CreationError('synth_invalid', `临时模板步数 ${steps.length} 超过上限 ${SYNTH_STEPS_MAX}`, 422)
  const actions = steps.map((s) => (s && typeof s === 'object' ? (s as { action?: unknown }).action : undefined)).filter((a): a is string => typeof a === 'string')
  const dangerous = actions.filter((a) => (SYNTH_FORBIDDEN_ACTIONS as readonly string[]).includes(a) || /^delete|_drop|overwrite/i.test(a))
  if (dangerous.length) throw new CreationError('synth_invalid', `临时模板含高危动作（${dangerous.join(', ')}），不允许执行`, 422)
  const name = typeof obj['name'] === 'string' && obj['name'].trim() ? String(obj['name']).trim().slice(0, 100) : `智能临时流程 ${ctx.sessionId}`
  // 仿制 key：agent-s{会话id}- 前缀（会话清理据此删除；不进专业选择器）
  const slug = String(obj['key'] ?? name).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'flow'
  const templateKey = `agent-s${ctx.sessionId}-${slug}`.slice(0, 60)
  obj['key'] = templateKey
  obj['name'] = name
  obj['visibility'] = 'conversation'
  obj['builtin'] = false
  const yaml = stringifyYaml(obj, { lineWidth: 0 })
  return { name, templateKey, yaml, stepCount: steps.length, yamlHash: hashJson(yaml) }
}

/** 三形回复 → 权威决策（clarify 无决策返回 null；plan 派生 easy 旁注；route 全量归一） */
export function normalizeAgentReply(reply: AgentReply, catalog: CatalogEntry[], ctx: NormalizeContext): AgentDecision | null {
  if (reply.kind === 'clarify') return null
  const notes: string[] = []
  // plan 形回复不产出执行决策：旧版规划写侧（方案落库、预检、确认链）已随批准链退场，
  // 归一层的现盘调用方只取 route 形的 template/chain/synth，拿到 plan 即按「无决策」处理。
  if (reply.kind === 'plan') return null
  // route：mode 决定载荷形态，逐形归一；所有失败都是「可见拒绝」（抛错→draft 态透出，不静默执行）
  let mode = reply.mode
  const templateKeys: string[] = []
  if (mode === 'template') templateKeys.push(typeof reply.templateRun?.templateKey === 'string' ? reply.templateRun.templateKey : '')
  if (mode === 'chain') reply.chain?.forEach((seg) => templateKeys.push(typeof seg?.templateKey === 'string' ? seg.templateKey : ''))
  // 越界的具体原因（缺执行能力 / 模板不在调度范围）由 applyCapability 逐条留痕，不再叠一条同义复述
  const role = applyCapability(resolveRole(reply.roleKey), mode, templateKeys, catalog, ctx, notes)
  const escalateTo = reply.escalateTo
    ? (() => {
      const key = typeof reply.escalateTo?.templateKey === 'string' ? reply.escalateTo.templateKey : ''
      const reason = typeof reply.escalateTo?.reason === 'string' ? reply.escalateTo.reason.slice(0, 300) : ''
      if (!key || !catalog.some((t) => t.key === key)) {
        notes.push('升级建议的目标模板不在可调度目录内，已剔除')
        return undefined
      }
      return { templateKey: key, reason: reason || '建议升级到专业链' }
    })()
    : undefined
  const base = {
    mode,
    roleKey: role.key,
    // 编队无执行消费，停止产出；schema 保留可选 team 只为读兼容存量决策
    team: [],
    confidence: reply.confidence ?? 0.5,
    rationale: reply.rationale,
    ...(escalateTo ? { escalateTo } : {}),
    // 持 live notes 引用：sanitizeInputSpec 在各 mode 分支内追加留痕（幽灵 asset 剔除等），
    // 分支末尾的 parse 在其后执行 → 实时反映全部「可见不静默」记录（不能在此按 length 早判，否则丢痕）。
    capabilityNotes: notes,
  }
  if (mode === 'template') {
    const entry = requireCatalogEntry(catalog, reply.templateRun?.templateKey, '单模板执行')
    const inputSpec = sanitizeInputSpec(reply.templateRun?.inputSpec as Record<string, unknown> | undefined, ctx, notes)
    return agentDecisionSchema.parse({ ...base, templateRun: { templateKey: entry.key, catalogSnapshot: { key: entry.key, version: entry.version }, inputSpec } })
  }
  if (mode === 'chain') {
    const segs = reply.chain ?? []
    if (segs.length < 2) throw new CreationError('route_invalid', '链式执行至少需要两个段落', 422)
    const chain = segs.map((seg, i) => {
      const entry = requireCatalogEntry(catalog, seg.templateKey, `链第 ${i + 1} 段`)
      const inputSpec = sanitizeInputSpec(seg.inputSpec as Record<string, unknown> | undefined, ctx, notes)
      return {
        templateKey: entry.key,
        catalogSnapshot: { key: entry.key, version: entry.version },
        title: (typeof seg.title === 'string' && seg.title.trim() ? seg.title.trim() : entry.name).slice(0, 100),
        inputSpec,
      }
    })
    return agentDecisionSchema.parse({ ...base, chain })
  }
  // synth：全 planner 专属（applyCapability 已保证）；yaml 重写 → 校验器硬闸在 preflight 执行前，这里只做前置危险拦截
  const synth = sanitizeSynthYaml(reply.synth?.yaml, ctx, notes)
  const inputSpec = sanitizeInputSpec(reply.synth?.inputSpec as Record<string, unknown> | undefined, ctx, notes)
  return agentDecisionSchema.parse({ ...base, synth: { ...synth, inputSpec } })
}

/** 确认闸哈希：语义同 planHash（决策任何实质变化都作废旧确认） */
export function decisionHashOf(decision: AgentDecision): string {
  return hashJson(decision)
}
