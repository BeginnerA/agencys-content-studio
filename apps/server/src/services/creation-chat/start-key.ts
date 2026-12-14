/**
 * 启动幂等键（creation_sessions.start_key）的预检与冲突映射。
 * 同会话同键重放由确认入口的 runId 早退负责；跨会话同键在此预检为 409，
 * 并发竞态由 start_key 的部分唯一索引兜底并映射为同一码 —— 两种情况都零 run 创建。
 */
import { eq } from 'drizzle-orm'
import { db } from '../../db'
import { creationSessions } from '../../db/schema'
import { CreationError } from './contract'

/** 确认幂等早退之后调用：键已被其他会话占用时拒绝本次确认。 */
export async function assertStartKeyAvailable(sessionId: number, key: string): Promise<void> {
  const [owner] = await db.select({ id: creationSessions.id }).from(creationSessions)
    .where(eq(creationSessions.startKey, key)).limit(1)
  if (owner && owner.id !== sessionId) {
    throw new CreationError('start_key_conflict', '该启动请求键已被其他会话占用；请刷新后重新确认', 409)
  }
}

/** libSQL 唯一约束报错识别（并发写入突破预检时的兜底；Drizzle 把原始约束错误挂在 cause 链上）。 */
export function isStartKeyUniqueViolation(err: unknown): boolean {
  const seen = new Set<unknown>()
  let cur: unknown = err
  while (cur && typeof cur === 'object' && !seen.has(cur)) {
    seen.add(cur)
    const message = cur instanceof Error ? cur.message : String(cur)
    if (message.includes('UNIQUE constraint failed: creation_sessions.start_key')) return true
    cur = (cur as { cause?: unknown }).cause
  }
  return false
}

/** 唯一约束冲突映射为统一领域码；其它错误原样返回。 */
export function mapStartKeyConflict(err: unknown): unknown {
  if (!isStartKeyUniqueViolation(err)) return err
  return new CreationError('start_key_conflict', '该启动请求键已被其他会话占用；请刷新后重新确认', 409)
}
