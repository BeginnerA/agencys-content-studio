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
 * 自愈留痕的窗口规则、单条文本体积预算与判定谓词都登记在这里：重投计数的判定读的是全量历史，裁剪只作用于非额度类条目，
 * 所以裁剪必须有一个所有写点共用的唯一落点，体积钳制与条数窗口并进同一个函数（分两处就会各写各的），
 * 额度判定与尾部收口判定也必须是同一处导出的具名谓词
 * （各消费方内联复刻一份同形比较，就会随读取范围不同而悄悄分叉成两个语义）。放在键真源旁边
 * （本文件不 import 任何模块）是因为写这个键的服务分属自愈环与自主循环执行器两条链，
 * 从任一条链导出函数给另一条用都会新增一条跨模块依赖边。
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

/**
 * 自愈留痕里单条文本的体积预算（`detail` 与 `previousError` 同档，两侧共用这一个数字）。
 *
 * 额度类条目改为全量保留后，带大段错误原文的那几条不再被窗口滑掉，未钳制的 `previousError`
 * 就成了 `run.input` 的体积上界：引擎与自主循环执行器写 `run.error` 时不截断，供应商返回的
 * 错误体可达数 KB，而留痕窗口每写一次就多留一条。判定与排障读的是错误的**头部**（状态码、
 * 失败原因都在前几百字符内），所以钳制只保头部并留下省略号标记，不改判据形状。
 */
export const AUTO_HEAL_TEXT_LIMIT = 300

/** 自愈留痕窗口预算：只约束未占用额度的条目（skip/result 与不计额度的 stop）保留的最近条数，不作为重投计数的依据。 */
export const AUTO_HEAL_LOG_WINDOW = 20

/**
 * 该条留痕是否已经占用掉这个 run 唯一的一次付费再入额度——判定读的是**全量历史**，
 * 只要历史里出现过下面任一枚就算用过，因此这类条目不参与窗口裁剪：
 * dispatch/retry 表示登记过或真投出去过；stop/retry_blocked 表示再入执行器抛错后被回滚。
 *
 * 计入那枚停止痕是资金安全的要求：回滚会把尾部唯一的 dispatch 换成 stop/retry_blocked，
 * 等于抹掉本次再入的存在证据；额度侧若不认这枚停止痕，「人工续跑→再失败」就会重新放行一次
 * 付费再入（自主循环按步付费，默认 20 步、上限 50 步），而回滚当时写下的告警已经承诺「不再重投」。
 * 回滚痕自身占用额度，所以新的写入序列里一条 run 至多一枚；缺陷修复前遗留的历史停止痕一并计入额度，
 * 偏差方向是少投而非多投。
 */
export function usesAutoHealReentryQuota(entry: { decision?: unknown; reason?: unknown } | undefined): boolean {
  if (entry?.decision === 'retry' || entry?.decision === 'dispatch') return true
  return entry?.decision === 'stop' && entry?.reason === 'retry_blocked'
}

/**
 * 该条留痕是否表示「这笔派发/重投还没写下收口痕」——判定只读**尾部一条**，
 * 用于完成态收口为 result/retry_succeeded、失败态收口为 stop/retry_exhausted，以及重复收尾的去重。
 * 与额度谓词刻意不合并：这里把 stop 算进来会让回滚留下的停止痕在运行转完成时被读成「重投成功」，
 * 而额度谓词要读全量历史、本谓词只看尾巴，两者语义不同。
 */
export function isAutoHealReentryPending(entry: { decision?: unknown } | undefined): boolean {
  return entry?.decision === 'retry' || entry?.decision === 'dispatch'
}

/**
 * 单条留痕的错误原文钳制：只在确实超长时浅拷贝该条，其余条目原样透传（保持对象身份不变，
 * 让「写点把自己刚构造的对象再读回来」的调用方照旧读到同一引用）。
 */
function clampEntryEvidence<T>(entry: T): T {
  const row = entry as T & { previousError?: unknown }
  if (!row || typeof row !== 'object') return entry
  const value = row.previousError
  if (typeof value !== 'string' || value.length <= AUTO_HEAL_TEXT_LIMIT) return entry
  return { ...row, previousError: `${value.slice(0, AUTO_HEAL_TEXT_LIMIT)}…` }
}

/**
 * 自愈留痕裁剪的唯一落点（该键的每一处写入都必须经此）：占用重投额度的条目全量保留，剩余预算给
 * 展示类条目的最近若干条；留下的每一条再按体积预算钳制错误原文。相对顺序不变；额度类条目数已超过
 * 窗口预算时仍保留最新一条展示类条目，让「同一失败面已留痕就不再重复写」的尾部判定照常读到尾巴。
 * 条目形状取最小面（只读 decision/reason/previousError），自愈环与自主循环两侧各自的留痕结构都能直接传入。
 */
export function trimAutoHealLog<T extends { decision?: unknown; reason?: unknown }>(entries: T[]): T[] {
  const evidence = entries.filter(usesAutoHealReentryQuota)
  const tailBudget = Math.max(1, AUTO_HEAL_LOG_WINDOW - evidence.length)
  const rest = entries.filter((entry) => !usesAutoHealReentryQuota(entry))
  const dropCount = Math.max(0, rest.length - tailBudget)
  let dropped = 0
  return entries
    .filter((entry) => {
      if (usesAutoHealReentryQuota(entry)) return true
      if (dropped < dropCount) {
        dropped += 1
        return false
      }
      return true
    })
    .map(clampEntryEvidence)
}
