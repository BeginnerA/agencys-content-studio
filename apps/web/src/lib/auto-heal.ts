/**
 * 项目级失败自愈开关与 run 留痕的读写口径（键名必须与服务端 run-autoheal 保持一致）。
 *
 * 服务端读侧是两级链（项目显式值 > 全局默认 > 内置默认，见服务端 switch-defaults 服务）：
 * 本模块的 `readAutoHealEnabled` 只是**项目内部键的单级两值视图**——显式 true 才开，
 * 未设置/null（删键）表达的是「跟随全局」，不是关闭。界面三态读写与生效合成用 lib/switch-defaults。
 * 判定用严格布尔相等，与服务端单级读侧 `=== true` 一一对应；脏值（字符串等）视为未显式设置。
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
