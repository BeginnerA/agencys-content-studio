/**
 * 工作区事件流写入与实时派发：会话级 seq 单调递增，落库为真源；
 * 每次落库同时经进程内事件总线广播（SSE 订阅方实时收到），瞬态叙述增量只广播不落库。
 */
import { desc, eq } from 'drizzle-orm'
import { db } from '../../db'
import { creationTurnEvents } from '../../db/schema'
import { emitStudioEvent } from '../events'
import { creationWrite } from '../creation-chat/store'

export type WorkspaceEventType =
  | 'user_message'
  | 'turn_started'
  | 'narration'
  | 'tool_started'
  | 'tool_finished'
  | 'ask_user'
  | 'changes_proposed'
  | 'gate_waiting'
  | 'user_answer'
  | 'version_created'
  | 'error'
  | 'turn_finished'

/** 追加一条持久化事件并广播，返回本次分配的会话级序号 */
export async function appendWorkspaceEvent(
  turnId: number,
  sessionId: number,
  type: WorkspaceEventType,
  payload: Record<string, unknown>,
): Promise<number> {
  const seq = await creationWrite(async () => {
    const [latest] = await db
      .select({ seq: creationTurnEvents.seq })
      .from(creationTurnEvents)
      .where(eq(creationTurnEvents.sessionId, sessionId))
      .orderBy(desc(creationTurnEvents.seq))
      .limit(1)
    const next = (latest?.seq ?? 0) + 1
    await db.insert(creationTurnEvents).values({
      sessionId,
      turnId,
      seq: next,
      type,
      payload: JSON.stringify(payload ?? {}),
      createdAt: Date.now(),
    })
    return next
  })
  emitStudioEvent({ type: 'creation.event', sessionId, turnId, seq, eventType: type, payload })
  return seq
}

/** 瞬态流式增量：不落库、只广播；刷新后由持久化 narration 事件补齐全文 */
export function emitWorkspaceDelta(sessionId: number, turnId: number, delta: string): void {
  emitStudioEvent({ type: 'creation.event', sessionId, turnId, seq: 0, eventType: 'turn_delta', payload: { delta } })
}
