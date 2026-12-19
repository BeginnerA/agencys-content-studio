/**
 * 成本预算熔断与告警服务（B4）
 * - 预算存储：settings 表 key='budgets'，JSON { project?: { monthly, total }, global: { monthly, total } }
 * - 预检：run 创建前调用 checkBudget，超阈返回拦截码（应用层 409）
 * - 告警：用量记录后调用 checkAlerts，超阈写入 budget_alerts 并 emit 事件
 * - 红线：不引重型编排引擎；预算仅做读取+比对+告警，不改执行语义
 */
import { and, eq, gte, sum } from 'drizzle-orm'
import { db } from '../db'
import { budgetAlerts, settings, usageRecords } from '../db/schema'
import { createLogger } from '../logger'
import { emitStudioEvent } from './events'

const log = createLogger('budget')

export interface BudgetConfig {
  /** 项目级预算（projectId → 配置） */
  projects?: Record<string, { monthly?: number; total?: number }>
  /** 全局预算（无 projectId 时的兜底） */
  global?: { monthly?: number; total?: number }
  /** 告警阈值比例（0-1），默认 0.8 = 80% 时告警 */
  alertRatio?: number
}

export interface BudgetAlert {
  id: number
  scope: string // project|global
  scopeId: number | null // projectId（global 为 null）
  kind: string // monthly|total
  budget: number
  spent: number
  ratio: number
  createdAt: number
}

export interface BudgetGuard {
  configured: boolean
  scopes: Array<'project_monthly' | 'project_total' | 'global_monthly' | 'global_total'>
}

const DAY = 86_400_000

/** 读取预算配置。JSON 缺失/损坏 → 空配置 = 不限制；但 DB 读取本身失败不再被吞成空配置——钱闸的降级语义必须是「没配预算」，不能是「读不到」。可选 ex 供事务内复用同一连接（缺省走模块 db）。 */
export async function loadBudget(ex: Pick<typeof db, 'select'> = db): Promise<BudgetConfig> {
  const rows = await ex.select({ value: settings.value }).from(settings).where(eq(settings.key, 'budgets')).limit(1)
  const raw = rows[0]?.value
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null ? (parsed as BudgetConfig) : {}
  } catch {
    return {}
  }
}

/** 保存预算配置 */
export async function saveBudget(cfg: BudgetConfig): Promise<void> {
  const t = Date.now()
  const existing = await db.select({ id: settings.id }).from(settings).where(eq(settings.key, 'budgets')).limit(1)
  if (existing[0]) {
    await db.update(settings).set({ value: JSON.stringify(cfg), updatedAt: t }).where(eq(settings.key, 'budgets'))
  } else {
    await db.insert(settings).values({ key: 'budgets', value: JSON.stringify(cfg), updatedAt: t })
  }
}

/** 查询指定范围已花费成本。可选 ex 供事务内复用同一连接（缺省走模块 db）。 */
async function getSpent(q: { projectId?: number; monthly: boolean }, ex: Pick<typeof db, 'select'> = db): Promise<number> {
  const conds = []
  if (q.projectId !== undefined) conds.push(eq(usageRecords.projectId, q.projectId))
  if (q.monthly) {
    const d = new Date()
    d.setDate(1)
    d.setHours(0, 0, 0, 0)
    conds.push(gte(usageRecords.createdAt, d.getTime()))
  }
  const rows = await ex
    .select({ v: sum(usageRecords.cost) })
    .from(usageRecords)
    .where(conds.length ? and(...conds) : undefined)
  return Number(rows[0]?.v ?? 0)
}

/**
 * 预算拦截错误（service 层创建新付费承诺入口抛出；路由层转 409）
 * [审计G3] 与 runs POST / workflow 同源：凡「创建新 run/批」的入口超阈即拦。
 * 携带 checkBudget 返回的 code，便于前端按熔断类型差异化提示。
 */
export class BudgetBlockedError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'BudgetBlockedError'
  }
}

/**
 * 没有项目归属的出网点走哪一档判定：真实项目 id 都是自增正整数，取 -1 让项目档在配置里必然查不到，
 * 于是只剩全局月度/全局总额两档参与判定。「拿不到项目」收窄成「只判全局」，不是放行。
 * 同样用作无项目归属花费的台账保留槽：全局求和走全表（保留槽计入全局合计），
 * 项目档一律经 projectTier 排除哨兵键——两侧都不会误配、也不会让全局花费被某个项目替买单。
 */
export const GLOBAL_ONLY_PROJECT_ID = -1

type TierBudget = { monthly?: number; total?: number }

/**
 * 项目档配置查询的唯一入口。预算配置是可直接改写的 JSON，`"-1"` / `"0"` / 负数 / 非整数这类
 * 键不得被当成某个真实项目——命中即视为「没有项目档」，只剩全局档参与判定与告警。
 * 判定（checkBudget）、告警（checkAlerts）、护栏清单（budgetGuard）三条通道必须同源于此，
 * 否则同一份配置在三个面上会得出不同结论。
 */
function projectTier(cfg: BudgetConfig, projectId: number | null | undefined): TierBudget | undefined {
  return typeof projectId === 'number' && Number.isInteger(projectId) && projectId > 0 ? cfg.projects?.[String(projectId)] : undefined
}

/**
 * 付费出网前的断言出口——「不通过就抛」这件事只有这一处实现。
 * 内部只做两件事：调 checkBudget 读判定结论 → 命中即抛 BudgetBlockedError；不抛即代表放行。
 * 宿主出网点（润色 / 参考图 / 一句话解析 / 画风提取 / 一致性评分 / 画布建议 / 提示词扩写 /
 * 记忆摘要 / 供应商连通测试 / 音色试听）一律接这里，不要再各自写一遍命中判断。
 * - 带 projectId：项目档 + 全局档（与 checkBudget 同序）
 * - 不带 projectId（全局素材、平台级音色、供应商实例、运行期钩子）：只判全局档
 */
export async function assertBudgetAllows(q: { projectId?: number | null; estimatedCost?: number } = {}): Promise<void> {
  const pid = Number.isInteger(q.projectId) && Number(q.projectId) > 0 ? Number(q.projectId) : GLOBAL_ONLY_PROJECT_ID
  const hit = await checkBudget({ projectId: pid, estimatedCost: q.estimatedCost })
  if (hit) throw new BudgetBlockedError(hit.code, hit.message)
}

/**
 * 该项目实际可命中的预算上限清单（只读配置，不查用量、不写配置）。
 * 用于让「没有熔断在生效」在确认面可见；不改变 checkBudget 的拦截语义。
 */
export async function budgetGuard(projectId: number): Promise<BudgetGuard> {
  const cfg = await loadBudget()
  const scopes: BudgetGuard['scopes'] = []
  const project = projectTier(cfg, projectId)
  if (project?.monthly !== undefined) scopes.push('project_monthly')
  if (project?.total !== undefined) scopes.push('project_total')
  if (cfg.global?.monthly !== undefined) scopes.push('global_monthly')
  if (cfg.global?.total !== undefined) scopes.push('global_total')
  return { configured: scopes.length > 0, scopes }
}

/**
 * 预算预检（run 创建前调用）
 * - 返回 null = 通过；返回 { code, message } = 拦截
 * - ex 透传给内部读预算：在已打开的事务体内调用时必须传该事务的 executor，否则单连接下会取到第二条连接而抛 TRANSACTION_ACTIVE。
 */
export async function checkBudget(q: { projectId: number; estimatedCost?: number }, ex: Pick<typeof db, 'select'> = db): Promise<{
  code: string
  message: string
} | null> {
  const cfg = await loadBudget(ex)
  const est = Math.max(0, q.estimatedCost ?? 0)
  // 项目档正整数前提由 projectTier 单点把关：预算配置是用户可手改的 JSON，写进 "-1"/"0" 这类哨兵键
  // 不得被无主出网判定误命中——脏键静默不参与，而不是反向放行全局档。
  const projBudget = projectTier(cfg, q.projectId)
  const scopes = [
    { projectId: projBudget ? q.projectId : undefined, budget: projBudget, prefix: '', label: '项目' },
    { projectId: undefined, budget: cfg.global, prefix: 'global_', label: '全局' },
  ]
  for (const scope of scopes) {
    for (const kind of ['monthly', 'total'] as const) {
      const limit = scope.budget?.[kind]
      if (limit === undefined) continue
      const spent = await getSpent({ projectId: scope.projectId, monthly: kind === 'monthly' }, ex)
      // 预检独立于告警阈值；低用量的大任务同样可能超预算。
      // 放行边界（与 run 入口同源，勿单点改动）：estimatedCost 省略按 0 计（只判既有花费）；
      // spent 恰好等于 limit 仍放行，spent+est 严格大于 limit 才拦。
      if (spent + est > limit) return {
        code: `budget_${scope.prefix}${kind}_exceeded`,
        message: `${scope.label}${kind === 'monthly' ? '月度' : '总'}预算 ${limit} 元，已用 ${spent.toFixed(2)} 元，本次已知预计 ${est.toFixed(2)} 元将超限`,
      }
    }
  }
  return null
}

/**
 * 用量记录后告警检查（异步，不阻断流水线）
 * - 检查当前花费是否超过告警阈值
 * - 同一 scope+kind 24h 内不重复告警（去抖）
 */
export async function checkAlerts(q: { projectId: number }): Promise<void> {
  const cfg = await loadBudget()
  const alertRatio = cfg.alertRatio ?? 0.8

  const checks: Array<{ scope: 'project' | 'global'; scopeId: number | null; kind: 'monthly' | 'total'; budget: number }> = []

  // 项目级（同源于 projectTier：无项目归属的保留槽不会命中任何项目档，也不替项目报告警）
  const projBudget = projectTier(cfg, q.projectId)
  if (projBudget?.monthly !== undefined) checks.push({ scope: 'project', scopeId: q.projectId, kind: 'monthly', budget: projBudget.monthly })
  if (projBudget?.total !== undefined) checks.push({ scope: 'project', scopeId: q.projectId, kind: 'total', budget: projBudget.total })

  // 全局
  if (cfg.global?.monthly !== undefined) checks.push({ scope: 'global', scopeId: null, kind: 'monthly', budget: cfg.global.monthly })

  for (const c of checks) {
    const spent = await getSpent({ projectId: c.scopeId ?? undefined, monthly: c.kind === 'monthly' })
    const ratio = c.budget > 0 ? spent / c.budget : 0
    if (ratio >= alertRatio) {
      // 去抖：24h 内同 scope+kind 已告警则跳过。
      // 去抖是尽力而为——下面的「查近期告警」与「插新告警」不在同一事务，极端并发下两条检阈可能都读到
      // 无近期告警而各写一行。取舍是宁可重复告警也不给检阈加锁串行化：告警是提示面，不是资金动作。
      const recentAlert = await db
        .select({ id: budgetAlerts.id })
        .from(budgetAlerts)
        .where(
          and(
            eq(budgetAlerts.scope, c.scope),
            eq(budgetAlerts.kind, c.kind),
            gte(budgetAlerts.createdAt, Date.now() - DAY),
            c.scopeId !== null ? eq(budgetAlerts.scopeId, c.scopeId) : undefined,
          ),
        )
        .limit(1)
      if (recentAlert[0]) continue

      const alert = (
        await db
          .insert(budgetAlerts)
          .values({
            scope: c.scope,
            scopeId: c.scopeId,
            kind: c.kind,
            budget: c.budget,
            spent: Math.round(spent * 1e4) / 1e4,
            ratio: Math.round(ratio * 1e4) / 1e4,
            createdAt: Date.now(),
          })
          .returning()
      )[0]!
      log.warn(`budget alert: ${c.scope} ${c.kind} ${Math.round(ratio * 100)}% (spent ${spent.toFixed(2)}/${c.budget})`)
      emitStudioEvent({
        type: 'budget.alert',
        runId: null,
        alertId: alert.id,
        projectId: c.scopeId,
        scope: c.scope,
        kind: c.kind,
        ratio: alert.ratio,
      } as never)
    }
  }
}

/** 获取告警历史（最近 50 条） */
export async function listAlerts(q: { projectId?: number }): Promise<BudgetAlert[]> {
  const conds = []
  if (q.projectId !== undefined) {
    conds.push(eq(budgetAlerts.scopeId, q.projectId))
  }
  return db
    .select()
    .from(budgetAlerts)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(budgetAlerts.createdAt)
    .limit(50)
}

/** 获取预算状态概览（前端预算面板用） */
export async function budgetOverview(): Promise<{
  config: BudgetConfig
  projects: Array<{
    projectId: number
    monthly: { budget: number; spent: number; ratio: number }
    total: { budget: number; spent: number; ratio: number }
  }>
  global: {
    monthly: { budget: number; spent: number; ratio: number } | null
  }
}> {
  const cfg = await loadBudget()
  const result: {
    config: BudgetConfig
    projects: Array<{
      projectId: number
      monthly: { budget: number; spent: number; ratio: number }
      total: { budget: number; spent: number; ratio: number }
    }>
    global: { monthly: { budget: number; spent: number; ratio: number } | null }
  } = { config: cfg, projects: [], global: { monthly: null } }

  // 项目级
  if (cfg.projects) {
    for (const [pidStr, b] of Object.entries(cfg.projects)) {
      const pid = Number(pidStr)
      const monthlySpent = b.monthly !== undefined ? await getSpent({ projectId: pid, monthly: true }) : 0
      const totalSpent = b.total !== undefined ? await getSpent({ projectId: pid, monthly: false }) : 0
      result.projects.push({
        projectId: pid,
        monthly: { budget: b.monthly ?? 0, spent: monthlySpent, ratio: b.monthly ? monthlySpent / b.monthly : 0 },
        total: { budget: b.total ?? 0, spent: totalSpent, ratio: b.total ? totalSpent / b.total : 0 },
      })
    }
  }

  // 全局
  if (cfg.global?.monthly !== undefined) {
    const spent = await getSpent({ monthly: true })
    result.global.monthly = { budget: cfg.global.monthly, spent, ratio: spent / cfg.global.monthly }
  }

  return result
}
