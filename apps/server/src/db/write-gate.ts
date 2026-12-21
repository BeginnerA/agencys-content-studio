import { createLogger } from '../logger'

/**
 * 判定一个错误是否为 SQLITE_BUSY 形态的驱动层锁冲突（drizzle 会把原生错误包一层，真身可能落在 code，
 * 也可能只在 message 里）。供 retry 判别「锁被占着、赢家提交后重跑即可拿到」那一类使用。
 */
export const isBusyError = (e: unknown): boolean =>
  e instanceof Error && ((e as { code?: string }).code === 'SQLITE_BUSY' || e.message.includes('SQLITE_BUSY'))

/** 忙等重试上界与退避基数（毫秒）：attempt≥4 即放弃，按 25·2^n 递增等待。 */
const MAX_BUSY_RETRY = 4
const BACKOFF_BASE_MS = 25

export interface WriteGate {
  run<T>(fn: () => Promise<T>): Promise<T>
}

/**
 * 写事务串行闸的唯一实现：一个实例 = 一条 promise-tail 队列 + 可选的 SQLITE_BUSY 有界重试。
 *
 * 写锁冲突分三种形态，本闸只消第一种，别把它们混为一谈：
 * - 同域自踩：本进程内同段业务代码几乎同时投递两笔写。tail 队列让同实例调用首尾相接，从源头消除这一类。
 * - 跨连接抢锁：libsql 默认 20 条物理连接成池、写锁按连接各自持有；tail 只在单实例内排队，别的连接持锁时仍会抛
 *   SQLITE_BUSY（database is locked）。这一类靠连接层构造参数 busy_timeout 兜（见 db/index.ts），不在本闸职责内。
 * - 提交点未 finalize：同一连接上还留着未 finalize 的语句时，COMMIT 抛 cannot commit transaction。tail 与
 *   busy_timeout 都治不了它，重试只会把同一半提交状态反复重放——是否给某域开 retry 须据此逐域判断，别默认全开。
 * retry=true 时给队列里每个任务套有界忙等重试，仅对 isBusyError 命中的形态重跑；其余错误原样透传、绝不包一层
 * （调用侧按 code/message 分流错误种类，改写会静默改变判定）。
 * 实例之间不合并 tail：各出网域各自串行即可，合成一条会让无关写操作互等、放大争用（有实测反证）。
 * ⚠ 同一实例不可重入：把 A 交给 gate.run 后，若 A 的 await 链又把 B 交给同一个 gate.run，B 排在 A 之后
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
