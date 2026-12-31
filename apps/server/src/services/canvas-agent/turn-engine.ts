/**
 * 画布创作 Agent 轮次引擎：发起一轮（落轮次 + 后台循环）、取消与启动恢复。
 * 同一画布同时只允许一条活动轮次（queued/running）；requestKey 幂等。
 */
import { and, eq, inArray } from 'drizzle-orm'
import { db } from '../../db'
import { canvasAgentTurns, type CanvasAgentTurn } from '../../db/schema'
import { findCanvas } from '../creation/canvas'
import {
  CANVAS_AGENT_ACTIVE_STATUSES,
  CanvasAgentError,
  isActiveCanvasAgentTurnStatus,
} from './contract'
import { appendCanvasAgentEvent } from './events'
import {
  activeDone,
  aborts,
  cancelled,
  launchCanvasAgentTurn,
  releaseCanvasAgentConfirmation,
  resolveCanvasAgentConfirmation,
  type CanvasAgentDeps,
} from './runner'
import { canvasAgentWrite, finalizeTurnRow, turnRow } from './store'

export interface StartCanvasAgentTurnInput {
  canvasId: number
  content: string
  requestKey: string
}

export interface StartedCanvasAgentTurn {
  turnId: number
  duplicate: boolean
  done: Promise<void>
}

export async function startCanvasAgentTurn(
  input: StartCanvasAgentTurnInput,
  deps: CanvasAgentDeps = {},
): Promise<StartedCanvasAgentTurn> {
  const canvas = await findCanvas(input.canvasId)
  if (!canvas) throw new CanvasAgentError('not_found', '画布不存在或已删除', 404)
  const created = await canvasAgentWrite(() =>
    db.transaction(async (tx): Promise<{ turn: CanvasAgentTurn; duplicate: boolean }> => {
      const [dup] = await tx
        .select()
        .from(canvasAgentTurns)
        .where(and(eq(canvasAgentTurns.canvasId, input.canvasId), eq(canvasAgentTurns.requestKey, input.requestKey)))
        .limit(1)
      if (dup) return { turn: dup, duplicate: true }
      const [active] = await tx
        .select()
        .from(canvasAgentTurns)
        .where(
          and(
            eq(canvasAgentTurns.canvasId, input.canvasId),
            inArray(canvasAgentTurns.status, [...CANVAS_AGENT_ACTIVE_STATUSES]),
          ),
        )
        .limit(1)
      if (active) throw new CanvasAgentError('busy', '上一轮还在进行中，请稍候或先取消', 409)
      const now = Date.now()
      const [turn] = await tx
        .insert(canvasAgentTurns)
        .values({
          canvasId: input.canvasId,
          requestKey: input.requestKey,
          userContent: input.content,
          status: 'queued',
          createdAt: now,
          updatedAt: now,
        })
        .returning()
      return { turn: turn!, duplicate: false }
    }),
  )
  if (created.duplicate) {
    const pending = activeDone.get(created.turn.id)
    return { turnId: created.turn.id, duplicate: true, done: pending ?? Promise.resolve() }
  }
  await appendCanvasAgentEvent(created.turn.id, input.canvasId, 'user_message', { content: input.content })
  const done = launchCanvasAgentTurn(created.turn.id, deps)
  return { turnId: created.turn.id, duplicate: false, done }
}

export async function cancelCanvasAgentTurn(canvasId: number, turnId: number): Promise<{ ok: true }> {
  const turn = await turnRow(turnId)
  if (!turn || turn.canvasId !== canvasId) throw new CanvasAgentError('not_found', '轮次不存在', 404)
  if (!isActiveCanvasAgentTurnStatus(turn.status)) {
    if (turn.status === 'cancelled') return { ok: true }
    throw new CanvasAgentError('not_active', '本轮已结束，无需取消', 409)
  }
  cancelled.add(turnId)
  aborts.get(turnId)?.abort()
  releaseCanvasAgentConfirmation(turnId)
  const changed = await finalizeTurnRow(turnId, { status: 'cancelled', error: '已取消' })
  if (changed) await appendCanvasAgentEvent(turnId, canvasId, 'turn_finished', { status: 'cancelled' })
  return { ok: true }
}

export interface ConfirmCanvasAgentTurnInput {
  callId: string
  approved: boolean
}

/** 用户对等待确认的执行请求作答：放行或拒绝后轮次回到 running 继续循环 */
export async function confirmCanvasAgentTurn(
  canvasId: number,
  turnId: number,
  input: ConfirmCanvasAgentTurnInput,
): Promise<{ ok: true; approved: boolean }> {
  const turn = await turnRow(turnId)
  if (!turn || turn.canvasId !== canvasId) throw new CanvasAgentError('not_found', '轮次不存在', 404)
  if (!isActiveCanvasAgentTurnStatus(turn.status)) {
    throw new CanvasAgentError('not_pending', '当前轮次没有等待确认的执行请求', 409)
  }
  const resolved = resolveCanvasAgentConfirmation(
    turnId,
    input.callId,
    input.approved ? 'approved' : 'rejected',
  )
  if (!resolved) {
    throw new CanvasAgentError('not_pending', '待确认的执行请求与本次提交不匹配（可能已处理）', 409)
  }
  return { ok: true, approved: input.approved }
}

/** 启动恢复：上一进程遗留的活动态轮次一律按失败收口并说明服务重启中断 */
export async function recoverCanvasAgentTurns(): Promise<number> {
  const rows = await db
    .select()
    .from(canvasAgentTurns)
    .where(inArray(canvasAgentTurns.status, [...CANVAS_AGENT_ACTIVE_STATUSES]))
  let recovered = 0
  for (const row of rows) {
    const changed = await finalizeTurnRow(row.id, { status: 'failed', error: '服务重启中断，请重新发送' })
    if (changed) {
      recovered += 1
      await appendCanvasAgentEvent(row.id, row.canvasId, 'turn_finished', {
        status: 'failed',
        error: '服务重启中断，请重新发送',
      })
    }
  }
  return recovered
}
