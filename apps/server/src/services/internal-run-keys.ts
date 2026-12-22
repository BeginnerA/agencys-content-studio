/**
 * 服务端写入 run.input、但不属于执行输入的内部键（单一真源）。
 *
 * 这些键在运行生命周期内追加（归属戳、续跑审计、自愈审计），不是用户提交的执行参数。
 * 连续性目标做 inputHash 时必须逐个剔除：它们会随每次续跑变化，留在哈希里会让
 * 同一次承接包被自己的历史误判为来源漂移（continuity_context_changed）。
 *
 * 新增同类键时登记到这里，并同步到 services/continuity/targets 的排除清单；
 * 静态门禁会核对两侧集合相等，差集非空即判红。
 *
 * 自愈留痕的窗口规则也登记在这里：重投计数的判定读的是全量证据，裁剪只作用于展示类条目，
 * 所以裁剪必须有一个所有写点共用的唯一落点。放在键真源旁边（本文件不 import 任何模块）
 * 是因为写这个键的服务分属自愈环与自主循环执行器两条链，从任一条链导出函数给另一条用
 * 都会新增一条跨模块依赖边。
 */
/** run.input / projects.settings 的归属戳（删除护栏出示用） */
export const CALLER_KEY = '_caller'
/** 同 run 原地续跑的审计日志 */
export const RESUME_LOG_KEY = '_resumeLog'
/** 无人值守失败自愈的判定与结果留痕 */
export const AUTO_HEAL_LOG_KEY = '_autoHeal'
/** 参数热调的变更台账（审计用；执行参数本身是 _params，仍参与哈希） */
export const PARAMS_LOG_KEY = '_params_log'

export const NON_EXECUTION_INPUT_KEYS = [CALLER_KEY, RESUME_LOG_KEY, AUTO_HEAL_LOG_KEY, PARAMS_LOG_KEY] as const

/** 自愈留痕窗口预算：只约束展示类条目（skip/result/stop）保留的最近条数，不作为重投计数的依据。 */
export const AUTO_HEAL_LOG_WINDOW = 20

/**
 * 重投计数的证据条目：dispatch/retry 记录「这一次付费再入已经用过」，判定读的是全量历史。
 * 它们不参与窗口裁剪——否则累积的留痕会把早期重投挤出尾部，让「同一 run 至多自动重投一次」
 * 只在窗口内成立、窗口滑过后又放行一次付费再入。
 */
export function isAutoHealReentryEvidence(entry: { decision?: unknown }): boolean {
  return entry.decision === 'retry' || entry.decision === 'dispatch'
}

/**
 * 自愈留痕裁剪的唯一落点（该键的每一处写入都必须经此）：重投证据全量保留，剩余预算给
 * 展示类条目的最近若干条。相对顺序不变；证据条目数已超过窗口预算时仍保留最新一条展示类条目，
 * 让「同一失败面已留痕就不再重复写」的尾部判定照常读到尾巴。
 * 条目形状取最小面（只读 decision），自愈环与自主循环两侧各自的留痕结构都能直接传入。
 */
export function trimAutoHealLog<T extends { decision?: unknown }>(entries: T[]): T[] {
  const evidence = entries.filter(isAutoHealReentryEvidence)
  const tailBudget = Math.max(1, AUTO_HEAL_LOG_WINDOW - evidence.length)
  const rest = entries.filter((entry) => !isAutoHealReentryEvidence(entry))
  const dropCount = Math.max(0, rest.length - tailBudget)
  let dropped = 0
  return entries.filter((entry) => {
    if (isAutoHealReentryEvidence(entry)) return true
    if (dropped < dropCount) {
      dropped += 1
      return false
    }
    return true
  })
}
