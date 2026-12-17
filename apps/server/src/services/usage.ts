/**
 * 用量记录与定价服务
 * - 定价口径：settings.pricing JSON；四级查找 {provider}:{model} → {provider}:* → {provider} → {model}；
 *   基数 tokens=1e6、char=1e3、image/second=1。
 * - 快照语义：写入时定价并落列，后续改价只影响新记录。
 * - 纪律：成本记录绝不阻断流水线（recordUsage 异常仅 log.warn）。
 * - 告警咽喉：有价用量落库后在此触发 checkAlerts（不 await、失败仅 log），使全部写入方自动获得告警，
 *   不依赖调用方各自记得调；POST /budget/check-alerts 仍保留为手动补查入口。
 */
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql, sum, type SQL } from 'drizzle-orm'
import { db } from '../db'
import { apiConfigs, pipelineRuns, projects, settings, usageRecords } from '../db/schema'
import { createLogger } from '../logger'
import { checkAlerts, GLOBAL_ONLY_PROJECT_ID } from './budget'
import type { LlmUsage } from './llm'
import type { UsageUnit } from '@agencys/ai-provider-kit'

const log = createLogger('usage')

export type UsageKind = 'llm' | 'image' | 'video' | 'tts' | 'asr' | 'music'
// 计价单位唯一事实源已上收至 kit（pricing-capabilities）；此处透传保持既有引用点零改动
export type { UsageUnit }
export type UsageGroupBy = 'kind' | 'provider' | 'model' | 'provider_model' | 'unit' | 'day' | 'project' | 'run'

/**
 * 项目维度下不代表任何真实项目的用量桶键（服务端只读面的单一声明处）：
 * 保留槽键——出网点拿不到项目归属时显式记账，花费仍计入全局合计与全局预算判定，
 * 但 usage_records.project_id 是 NOT NULL 且无外键，库里没有编号为负的项目。
 * 界面文案真源在 web 侧（消费本集合派生的判定字段），此处只声明哪些键属于「无主花费」。
 */
export const UNATTRIBUTED_USAGE_KEYS: ReadonlySet<string> = new Set([String(GLOBAL_ONLY_PROJECT_ID)])

export interface UsageInput {
  projectId: number
  runId?: number | null
  stepId?: number | null
  taskId?: number | null
  assetId?: number | null
  kind: UsageKind
  provider?: string | null
  model?: string | null
  quantity: number
  unit: UsageUnit
  meta?: Record<string, unknown>
  /** 已批准实例价格快照；null 明确表示未计价。 */
  unitPrice?: number | null
}

export interface UsageSummaryItem {
  key: string
  quantity: number
  cost: number
  unpriced: number
  count: number
  /**
   * 仅 groupBy='project' 时给出：该桶不是任何真实项目，而是台账保留槽（出网点拿不到项目归属时显式记账）。
   * 消费面（成本面板的项目维度）据此不再把它渲染成编号项目，避免读成库里不存在的项目。
   */
  unattributed?: boolean
  /**
   * 仅成本分解的项目维度由 withProjectNames 带出：该行键对应项目的名称（不看状态）。
   * null = projects 表没有该行（无主保留槽、已删除项目），界面按标签真源回落编号显示。
   */
  projectName?: string | null
}

export interface UsageSummaryResult {
  items: UsageSummaryItem[]
  totals: { quantity: number; cost: number; unpriced: number }
}

/** 配置基数：每「1 个计价单位」对应的原始数量 */
export function unitBase(unit: UsageUnit): number {
  if (unit === 'tokens_in' || unit === 'tokens_out') return 1_000_000
  if (unit === 'char') return 1_000
  return 1
}

/** 读取 settings.pricing（缺失/损坏 → {}） */
async function loadPricing(): Promise<Record<string, unknown>> {
  try {
    const rows = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, 'pricing')).limit(1)
    const raw = rows[0]?.value
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
  } catch (e) {
    log.warn(`pricing 读取失败（按未计价处理）：${String(e)}`)
    return {}
  }
}

/**
 * 定价查找（返回元/单位，已含基数换算）
 * 四级：{provider}:{model} → {provider}:* → {provider} → {model}；未命中 null
 */
export function priceOf(
  pricing: Record<string, unknown>,
  kind: UsageKind,
  provider: string | null | undefined,
  model: string | null | undefined,
  unit: UsageUnit,
): number | null {
  const byKind = pricing[kind]
  if (typeof byKind !== 'object' || byKind === null) return null
  const table = byKind as Record<string, unknown>
  const candidates: Array<string | null> = [
    provider && model ? `${provider}:${model}` : null,
    provider ? `${provider}:*` : null,
    provider ?? null,
    model ?? null,
  ]
  for (const key of candidates) {
    if (!key) continue
    const entry = table[key]
    if (typeof entry !== 'object' || entry === null) continue
    const value = (entry as Record<string, unknown>)[unit]
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value / unitBase(unit)
  }
  return null
}

/**
 * 定价解析（返回元/单位，已含基数换算）：实例级 apiConfigs.pricing → 全局 settings.pricing → null。
 * recordUsage（写入快照）与 run-preview（成本预估）共用，保证两条链路口径零漂移。
 */
export async function resolveUnitPrice(q: {
  configId?: number
  kind: UsageKind
  provider?: string | null
  model?: string | null
  unit: UsageUnit
}): Promise<number | null> {
  let unitPrice: number | null = null
  // 1) 实例级定价：按 providerKey + model 查找匹配的活跃实例
  if (q.provider && (q.kind !== 'asr' || q.configId)) {
    const cfgRows = await db
      .select({ pricing: apiConfigs.pricing })
      .from(apiConfigs)
      .where(and(
        eq(apiConfigs.providerKey, q.provider),
        eq(apiConfigs.isActive, 1),
        ...(q.configId ? [eq(apiConfigs.id, q.configId)] : []),
        ...(q.kind === 'asr' ? [eq(apiConfigs.serviceType, 'audio')] : q.model ? [eq(apiConfigs.model, q.model)] : []),
      ))
      .orderBy(desc(apiConfigs.isDefault), asc(apiConfigs.priority))
      .limit(1)
    if (cfgRows[0]?.pricing) {
      try {
        const instPricing = JSON.parse(cfgRows[0].pricing) as Record<string, unknown>
        // ASR 与宿主 TTS 共享实例但不共享单价，必须显式绑定实际转写模型。
        const asr = instPricing.asr as Record<string, unknown> | undefined
        const val = q.kind === 'asr'
          ? asr && asr.model === q.model && q.unit === 'second' ? asr.second : undefined
          : instPricing[q.unit]
        if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
          unitPrice = val / unitBase(q.unit)
        }
      } catch { /* pricing JSON 损坏，跳过 */ }
    }
  }
  // 2) 全局定价兜底
  if (unitPrice === null) {
    const pricing = await loadPricing()
    unitPrice = priceOf(pricing, q.kind, q.provider, q.model, q.unit)
  }
  return unitPrice
}

/** 记录一条用量（写入时定价快照；异常仅 log.warn，不抛） */
export async function recordUsage(input: UsageInput): Promise<void> {
  try {
    // 定价查找优先级：实例级 pricing → 全局 settings.pricing → null（ 抽取 resolveUnitPrice 与 run-preview 共用）
    const unitPrice = input.unitPrice !== undefined ? input.unitPrice : await resolveUnitPrice({
      kind: input.kind,
      provider: input.provider,
      model: input.model,
      unit: input.unit,
    })
    const cost = unitPrice === null ? null : Math.round(input.quantity * unitPrice * 1e6) / 1e6
    await db.insert(usageRecords).values({
      projectId: input.projectId,
      runId: input.runId ?? null,
      stepId: input.stepId ?? null,
      taskId: input.taskId ?? null,
      assetId: input.assetId ?? null,
      kind: input.kind,
      provider: input.provider ?? null,
      model: input.model ?? null,
      quantity: input.quantity,
      unit: input.unit,
      unitPrice,
      cost,
      currency: 'CNY',
      meta: JSON.stringify(input.meta ?? {}),
      createdAt: Date.now(),
    })
    // 未计价行（cost 为 null）不改「已花费」合计，跳过告警检查避免空转查询
    if (cost !== null) triggerBudgetAlerts(input.projectId)
  } catch (e) {
    log.warn(`用量记录失败（不影响流水线）：${String(e)}`)
  }
}

/**
 * 用量落库后的预算告警触发：fire-and-forget 是刻意的——告警检查（读配置 + 三次求和 + 写行）
 * 既不该拖慢也不该打断业务写入；异常在此吞掉并 log，绝不让它冒泡成 unhandledRejection。
 */
function triggerBudgetAlerts(projectId: number): void {
  void checkAlerts({ projectId }).catch((e) =>
    log.warn(`预算告警检查失败（不影响用量记录）：${String(e)}`),
  )
}

/**
 * 规划轮回合标记在 usage_records.meta 中的唯一键名：
 * 写入侧与按回合回填 run 归属的读侧共用同一常量，避免字面量漂移。
 */
export const PLANNING_TURN_META_KEY = 'planningTurn'

/**
 * 把本回合（同一 planningTurn）在项目下尚未挂 run 的用量行补挂到指定 run：
 * 只在 run_id IS NULL 时更新 run_id，不改 cost/unitPrice/meta，重复调用天然幂等。
 * 返回本次实际更新的行数。
 */
export async function attachPlanningTurnUsageToRun(input: { projectId: number; runId: number; planningTurn: string }): Promise<number> {
  const rows = await db
    .update(usageRecords)
    .set({ runId: input.runId })
    .where(and(
      eq(usageRecords.projectId, input.projectId),
      isNull(usageRecords.runId),
      sql`json_extract(${usageRecords.meta}, ${`$.${PLANNING_TURN_META_KEY}`}) = ${input.planningTurn}`,
    ))
    .returning({ id: usageRecords.id })
  return rows.length
}

/** LLM 用量落库（usage 为空或 total=0 → 不写；否则 tokens_in/out 两行） */
export async function recordLlmUsage(p: {
  projectId: number
  runId?: number | null
  stepId?: number | null
  provider: string
  model: string
  usage: LlmUsage | null
}): Promise<void> {
  if (!p.usage || p.usage.totalTokens === 0) return
  const meta = { total_tokens: p.usage.totalTokens, raw: p.usage }
  await recordUsage({
    projectId: p.projectId,
    runId: p.runId,
    stepId: p.stepId,
    kind: 'llm',
    provider: p.provider,
    model: p.model,
    quantity: p.usage.promptTokens,
    unit: 'tokens_in',
    meta,
  })
  await recordUsage({
    projectId: p.projectId,
    runId: p.runId,
    stepId: p.stepId,
    kind: 'llm',
    provider: p.provider,
    model: p.model,
    quantity: p.usage.completionTokens,
    unit: 'tokens_out',
    meta,
  })
}

/**
 * 用量聚合（八种分组）
 * - 过滤：projectId / runId / from(createdAt>=) / to(<=) / batchId（先查 runs 再 inArray）
 * - 指标：quantity 合计、cost 合计（null 记 0）、unpriced 计数（cost is null 行数）、count 行数
 * - totals 对 items 求和（与库内总量等价）
 */
export async function usageSummary(q: {
  projectId?: number
  runId?: number
  batchId?: number
  from?: number
  to?: number
  groupBy: UsageGroupBy
}): Promise<UsageSummaryResult> {
  const keyExpr = {
    kind: usageRecords.kind,
    provider: usageRecords.provider,
    model: usageRecords.model,
    provider_model: sql<string>`coalesce(${usageRecords.provider}, '') || ':' || coalesce(${usageRecords.model}, '')`,
    unit: usageRecords.unit,
    project: usageRecords.projectId,
    run: usageRecords.runId,
    day: sql<string>`strftime('%Y-%m-%d', ${usageRecords.createdAt} / 1000, 'unixepoch', 'localtime')`,
  }[q.groupBy]

  const conds: SQL[] = []
  if (q.projectId !== undefined) conds.push(eq(usageRecords.projectId, q.projectId))
  if (q.runId !== undefined) conds.push(eq(usageRecords.runId, q.runId))
  if (q.from !== undefined) conds.push(gte(usageRecords.createdAt, q.from))
  if (q.to !== undefined) conds.push(lte(usageRecords.createdAt, q.to))
  if (q.batchId !== undefined) {
    const batchRuns = await db
      .select({ id: pipelineRuns.id })
      .from(pipelineRuns)
      .where(eq(pipelineRuns.batchId, q.batchId))
    if (batchRuns.length === 0) return { items: [], totals: { quantity: 0, cost: 0, unpriced: 0 } }
    conds.push(inArray(usageRecords.runId, batchRuns.map((r) => r.id)))
  }

  const base = db
    .select({
      key: keyExpr,
      quantity: sum(usageRecords.quantity),
      cost: sql<number>`sum(coalesce(${usageRecords.cost}, 0))`,
      unpriced: sql<number>`sum(case when ${usageRecords.cost} is null then 1 else 0 end)`,
      count: sql<number>`count(*)`,
    })
    .from(usageRecords)
    .where(conds.length > 0 ? and(...conds) : undefined)
    .groupBy(keyExpr)
  const rows = await (q.groupBy === 'day' ? base.orderBy(asc(keyExpr)) : base)

  /** 项目维度里「不代表任何真实项目」的键，见 UNATTRIBUTED_USAGE_KEYS；其余分组维度不产出该标记。 */
  const unattributedKeys = q.groupBy === 'project' ? UNATTRIBUTED_USAGE_KEYS : null
  const items: UsageSummaryItem[] = rows.map((r) => {
    const key = r.key === null || r.key === undefined ? '' : String(r.key)
    return {
      key,
      quantity: Number(r.quantity ?? 0),
      cost: Number(r.cost ?? 0),
      unpriced: Number(r.unpriced ?? 0),
      count: Number(r.count ?? 0),
      ...(unattributedKeys ? { unattributed: unattributedKeys.has(key) } : {}),
    }
  })
  const totals = items.reduce(
    (acc, it) => {
      acc.quantity += it.quantity
      acc.cost += it.cost
      acc.unpriced += it.unpriced
      return acc
    },
    { quantity: 0, cost: 0, unpriced: 0 },
  )
  return { items, totals }
}

/**
 * 项目维度成本行的带名增强（成本分解读侧单点）：按行键从 projects 表取名称，**不按状态过滤**——
 * 轻松创作产生的 draft 影子项目被项目清单接口刻意隐藏（列表只放行 active|archived，那是界面表面规则），
 * 但它的花费是台账事实；若把清单闸渗进成本维度，draft 项目的成本行就永远只能显示编号。
 * 无主保留槽等非正整数键与已删除项目得到 null，显示回落由界面侧 usage-scope 单点负责；本函数零写入。
 */
export async function withProjectNames(items: UsageSummaryItem[]): Promise<UsageSummaryItem[]> {
  const ids = [...new Set(items.map((it) => Number(it.key)).filter((n) => Number.isInteger(n) && n > 0))]
  const rows = ids.length
    ? await db.select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, ids))
    : []
  const byId = new Map(rows.map((r) => [r.id, r.name]))
  return items.map((it) => ({ ...it, projectName: byId.get(Number(it.key)) ?? null }))
}
