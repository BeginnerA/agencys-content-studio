/**
 * 预算态文案与上限范围名称的唯一真源（各付费入口的确认面共用）。
 * 服务端 budgetGuard 只报「配置了哪些上限」，这里不推算额度与用量；
 * 未配置提示与轻松创作决策卡保持同一句，改这里即全入口同步。
 */
import type { BudgetGuard } from './types'

export const BUDGET_UNCONFIGURED_HEAD =
  '未配置预算上限：本次执行不受预算熔断保护。可在'
export const BUDGET_SETTINGS_LINK_LABEL = '「统计 → 预算」'
export const BUDGET_UNCONFIGURED_TAIL = '设置。'

export const BUDGET_SCOPE_LABELS: Record<
  BudgetGuard['scopes'][number],
  string
> = {
  project_monthly: '项目本月上限',
  project_total: '项目总预算',
  global_monthly: '全局本月上限',
  global_total: '全局总预算',
}

/** 已配置时的命中清单（用 budgetGuard.scopes 派生）；空清单回退泛称，不隐藏配置事实。 */
export function budgetScopeText(guard: BudgetGuard): string {
  const labels = guard.scopes.map((s) => BUDGET_SCOPE_LABELS[s])
  return labels.length ? labels.join('、') : '已配置上限'
}
