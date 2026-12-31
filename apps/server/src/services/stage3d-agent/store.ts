/**
 * 导演台 Agent 存储助手：本域写串行化闸、轮次行读取、终态收口写入与循环状态落库。
 * 写闸只串行本域短写（模型调用不进队列），实现真源在 db/write-gate.ts。
 */
import { and, eq, inArray } from 'drizzle-orm'
import { db } from '../../db'
import { createWriteGate } from '../../db/write-gate'
import { stage3dAgentTurns, type Stage3dAgentTurn } from '../../db/schema'
import { STAGE3D_AGENT_ACTIVE_STATUSES } from './contract'

const stage3dAgentGate = createWriteGate({ name: 'stage3d-agent', retry: false })

export function stage3dAgentWrite<T>(fn: () => Promise<T>): Promise<T> {
  return stage3dAgentGate.run(fn)
}

export async function turnRow(turnId: number): Promise<Stage3dAgentTurn | null> {
  const [row] = await db
    .select()
    .from(stage3dAgentTurns)
    .where(eq(stage3dAgentTurns.id, turnId))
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
  const rows = await stage3dAgentWrite(() =>
    db
      .update(stage3dAgentTurns)
      .set({
        status: patch.status,
        ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
        ...(patch.error !== undefined ? { error: patch.error } : {}),
        completedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(stage3dAgentTurns.id, turnId),
          inArray(stage3dAgentTurns.status, [...STAGE3D_AGENT_ACTIVE_STATUSES]),
        ),
      )
      .returning({ id: stage3dAgentTurns.id }),
  )
  return rows.length > 0
}

export async function saveLoopState(turnId: number, loopState: string): Promise<void> {
  await stage3dAgentWrite(() =>
    db
      .update(stage3dAgentTurns)
      .set({ loopState, updatedAt: Date.now() })
      .where(eq(stage3dAgentTurns.id, turnId)),
  )
}
