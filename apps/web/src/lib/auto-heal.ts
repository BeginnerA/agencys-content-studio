/**
 * 项目级失败自愈开关与 run 留痕的读写口径（键名必须与服务端 run-autoheal 保持一致）。
 * 服务端只认布尔真值；这里同样以严格布尔判断，避免字符串误开。
 */

export const AUTO_HEAL_SETTING_KEY = '_auto_heal'
export const AUTO_HEAL_LOG_KEY = '_autoHeal'

export type AutoHealDecision = 'dispatch' | 'retry' | 'skip' | 'result' | 'stop'

export interface AutoHealEntry {
  at: number
  actor: string
  decision: AutoHealDecision
  reason: string
  detail: string
  attempt: number
  previousError?: string | null
}

export function readAutoHealEnabled(
  settings: Record<string, unknown> | null | undefined,
): boolean {
  return settings?.[AUTO_HEAL_SETTING_KEY] === true
}

export function readAutoHealLog(
  input: Record<string, unknown> | null | undefined,
): AutoHealEntry[] {
  const raw = input?.[AUTO_HEAL_LOG_KEY]
  if (!Array.isArray(raw)) return []
  return raw.filter((item): item is AutoHealEntry => {
    if (!item || typeof item !== 'object') return false
    const row = item as Record<string, unknown>
    return (
      typeof row['decision'] === 'string' && typeof row['reason'] === 'string'
    )
  })
}

const DECISION_LABEL: Record<AutoHealDecision, string> = {
  dispatch: '已登记待重投',
  retry: '自动重投一次',
  result: '重投后完成',
  stop: '已停止，不再重投',
  skip: '未自动重投',
}

export function autoHealDecisionLabel(decision: AutoHealDecision): string {
  return DECISION_LABEL[decision] ?? decision
}
