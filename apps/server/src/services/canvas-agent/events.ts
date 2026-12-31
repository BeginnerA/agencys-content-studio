/**
 * 画布创作 Agent 事件流写入与实时派发：画布级 seq 单调递增、落库为真源；
 * 每次落库同时经进程内事件总线广播（画布 Agent 的 SSE 端点订阅后实时下发），
 * 瞬态叙述增量只广播不落库。
 */
import { desc, eq } from 'drizzle-orm'
import { db } from '../../db'
import { canvasAgentEvents } from '../../db/schema'
import { emitStudioEvent } from '../events'
import { canvasAgentWrite } from './store'

export type CanvasAgentEventType =
  | 'user_message'
  | 'turn_started'
  | 'narration'
  | 'tool_started'
  | 'tool_finished'
  | 'confirmation_requested'
  | 'confirmation_resolved'
  | 'turn_finished'

export async function appendCanvasAgentEvent(
  turnId: number,
  canvasId: number,
  type: CanvasAgentEventType,
  payload: Record<string, unknown>,
): Promise<number> {
  const seq = await canvasAgentWrite(async () => {
    const [latest] = await db
      .select({ seq: canvasAgentEvents.seq })
      .from(canvasAgentEvents)
      .where(eq(canvasAgentEvents.canvasId, canvasId))
      .orderBy(desc(canvasAgentEvents.seq))
      .limit(1)
    const next = (latest?.seq ?? 0) + 1
    await db.insert(canvasAgentEvents).values({
      canvasId,
      turnId,
      seq: next,
      type,
      payload: JSON.stringify(payload ?? {}),
      createdAt: Date.now(),
    })
    return next
  })
  emitStudioEvent({ type: 'canvas.agent', canvasId, turnId, seq, eventType: type, payload })
  return seq
}

/** 瞬态流式增量：不落库、只广播；刷新后由持久化 narration 事件补齐全文 */
export function emitCanvasAgentDelta(canvasId: number, turnId: number, delta: string): void {
  emitStudioEvent({
    type: 'canvas.agent',
    canvasId,
    turnId,
    seq: 0,
    eventType: 'turn_delta',
    payload: { delta },
  })
}
