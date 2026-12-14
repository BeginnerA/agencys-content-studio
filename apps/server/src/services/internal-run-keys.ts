/**
 * 服务端写入 run.input、但不属于执行输入的内部键（单一真源）。
 *
 * 这些键在运行生命周期内追加（归属戳、续跑审计、自愈审计），不是用户提交的执行参数。
 * 连续性目标做 inputHash 时必须逐个剔除：它们会随每次续跑变化，留在哈希里会让
 * 同一次承接包被自己的历史误判为来源漂移（continuity_context_changed）。
 *
 * 新增同类键时登记到这里，并同步到 services/continuity/targets 的排除清单；
 * 静态门禁会核对两侧集合相等，差集非空即判红。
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
