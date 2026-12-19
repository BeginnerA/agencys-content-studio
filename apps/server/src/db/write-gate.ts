import { createLogger } from '../logger'

/**
 * 驱动层锁冲突（同一物理连接上并发写事务）是可重试的：赢家提交后输家重跑即可看到已落库的行。
 * 判定只认 SQLITE_BUSY 的 code 与 message 两种载体形态——drizzle 会把 libsql 原生错误包一层，
 * 真身可能落在 code，也可能只在 message 里。
 */
export const isBusyError = (e: unknown): boolean =>
  e instanceof Error && ((e as { code?: string }).code === 'SQLITE_BUSY' || e.message.includes('SQLITE_BUSY'))

/** 忙等重试上界与退避基数（毫秒）：与原两处续跑闸逐字一致——attempt≥4 即放弃，按 25·2^n 递增等待。 */
const MAX_BUSY_RETRY = 4
const BACKOFF_BASE_MS = 25

export interface WriteGate {
  run<T>(fn: () => Promise<T>): Promise<T>
}

/**
 * 写事务串行闸的唯一实现：一个实例 = 一条 promise-tail 队列 + 可选的 SQLITE_BUSY 有界重试。
 * - tail 串行：同一实例的调用首尾相接，从源头消除「同连接并发写事务」这个触发条件。
 * - retry=true 时给队列里每个任务套有界忙等重试，让被别的连接抢先的输家重跑；抛错原样透传、绝不包一层——
 *   调用侧按 code/message 分流错误种类，改写会静默改变判定。
 * - 实例之间不合并 tail：各出网域各自串行即可，合成一条会让无关写操作互等、放大争用（有实测反证）。
 * - ⚠ 同一实例不可重入：把 A 交给 gate.run 后，若 A 的 await 链又把 B 交给同一个 gate.run，B 排在 A 之后
 *   而 A 永不完成 → 自锁。跨域调用须用各自实例，或让被调方不经同一闸（fire-and-forget、叶子事务）。
 */
export function createWriteGate(opts: { name: string; retry?: boolean }): WriteGate {
  const log = opts.retry ? createLogger('write-gate') : null
  let tail: Promise<unknown> = Promise.resolve()
  const invoke = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (!opts.retry) return fn()
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn()
      } catch (e) {
        if (attempt >= MAX_BUSY_RETRY || !isBusyError(e)) throw e
        log?.debug(`${opts.name}: busy retry ${attempt + 1}/${MAX_BUSY_RETRY} backoff ${BACKOFF_BASE_MS * 2 ** attempt}ms`)
        await new Promise((resolve) => setTimeout(resolve, BACKOFF_BASE_MS * 2 ** attempt))
      }
    }
  }
  return {
    run<T>(fn: () => Promise<T>): Promise<T> {
      const job = (): Promise<T> => invoke(fn)
      // 传 job 作 onFulfilled 与 onRejected 双回调：前序任务失败也不跳过本任务；tail 恒不 reject，链不断。
      const next = tail.then(job, job)
      tail = next.catch(() => undefined)
      return next
    },
  }
}
