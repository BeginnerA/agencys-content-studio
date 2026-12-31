/**
 * 导演台 Agent 事件流写入与实时派发：舞台级 seq 单调递增、落库为真源；
 * 每次落库同时经进程内事件总线广播（导演台 Agent 的 SSE 端点订阅后实时下发），
 * 瞬态叙述增量只广播不落库。
 */
import { desc, eq } from 'drizzle-orm'
import { db } from '../../db'
import { stage3dAgentEvents } from '../../db/schema'
import { emitStudioEvent } from '../events'
import { stage3dAgentWrite } from './store'

export type Stage3dAgentEventType =
  | 'user_message'
  | 'turn_started'
  | 'narration'
  | 'tool_started'
  | 'tool_finished'
  | 'turn_finished'

export async function appendStage3dAgentEvent(
  turnId: number,
  stageId: number,
  type: Stage3dAgentEventType,
  payload: Record<string, unknown>,
): Promise<number> {
  const seq = await stage3dAgentWrite(async () => {
    const [latest] = await db
      .select({ seq: stage3dAgentEvents.seq })
      .from(stage3dAgentEvents)
      .where(eq(stage3dAgentEvents.stageId, stageId))
      .orderBy(desc(stage3dAgentEvents.seq))
      .limit(1)
    const next = (latest?.seq ?? 0) + 1
    await db.insert(stage3dAgentEvents).values({
      stageId,
      turnId,
      seq: next,
      type,
      payload: JSON.stringify(payload ?? {}),
      createdAt: Date.now(),
    })
    return next
  })
  emitStudioEvent({ type: 'stage3d.agent', stageId, turnId, seq, eventType: type, payload })
  return seq
}

/** 瞬态流式增量：不落库、只广播；刷新后由持久化 narration 事件补齐全文 */
export function emitStage3dAgentDelta(stageId: number, turnId: number, delta: string): void {
  emitStudioEvent({
    type: 'stage3d.agent',
    stageId,
    turnId,
    seq: 0,
    eventType: 'turn_delta',
    payload: { delta },
  })
}
