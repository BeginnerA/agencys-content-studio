/**
 * 画布创作 Agent 存储助手：本域写串行化闸、轮次行读取、终态收口写入与循环状态落库。
 * 写闸只串行本域短写（模型/媒体调用不进队列），实现真源在 db/write-gate.ts。
 */
import { and, eq, inArray } from 'drizzle-orm'
import { db } from '../../db'
import { createWriteGate } from '../../db/write-gate'
import { canvasAgentTurns, type CanvasAgentTurn } from '../../db/schema'
import { CANVAS_AGENT_ACTIVE_STATUSES } from './contract'

const canvasAgentGate = createWriteGate({ name: 'canvas-agent', retry: false })

export function canvasAgentWrite<T>(fn: () => Promise<T>): Promise<T> {
  return canvasAgentGate.run(fn)
}

export async function turnRow(turnId: number): Promise<CanvasAgentTurn | null> {
  const [row] = await db
    .select()
    .from(canvasAgentTurns)
    .where(eq(canvasAgentTurns.id, turnId))
    .limit(1)
  return row ?? null
}

export interface TurnTerminalPatch {
  status: 'completed' | 'failed' | 'cancelled'
  summary?: string | null
  error?: string | null
}

/**
 * 终态收口：仅当轮次仍在活动态（queued/running）时写入，返回是否真的改了行。
 * 取消与完成可能同时到达，谁先写谁生效，后到者拿不到行就不重复记事件。
 */
export async function finalizeTurnRow(turnId: number, patch: TurnTerminalPatch): Promise<boolean> {
  const now = Date.now()
  const rows = await canvasAgentWrite(() =>
    db
      .update(canvasAgentTurns)
      .set({
        status: patch.status,
        ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
        ...(patch.error !== undefined ? { error: patch.error } : {}),
        completedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(canvasAgentTurns.id, turnId),
          inArray(canvasAgentTurns.status, [...CANVAS_AGENT_ACTIVE_STATUSES]),
        ),
      )
      .returning({ id: canvasAgentTurns.id }),
  )
  return rows.length > 0
}

export async function saveLoopState(turnId: number, loopState: string): Promise<void> {
  await canvasAgentWrite(() =>
    db
      .update(canvasAgentTurns)
      .set({ loopState, updatedAt: Date.now() })
      .where(eq(canvasAgentTurns.id, turnId)),
  )
}
