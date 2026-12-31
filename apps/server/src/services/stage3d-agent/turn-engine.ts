/**
 * 导演台 Agent 轮次引擎：发起一轮（落轮次 + 后台循环）、取消与启动恢复。
 * 同一舞台同时只允许一条活动轮次（queued/running）；requestKey 幂等。
 */
import { and, eq, inArray } from 'drizzle-orm'
import { db } from '../../db'
import { stage3dAgentTurns, type Stage3dAgentTurn } from '../../db/schema'
import { getStage } from '../stage3d'
import { STAGE3D_AGENT_ACTIVE_STATUSES, Stage3dAgentError, isActiveStage3dAgentTurnStatus } from './contract'
import { appendStage3dAgentEvent } from './events'
import { activeDone, aborts, cancelled, launchStage3dAgentTurn, type Stage3dAgentDeps } from './runner'
import { finalizeTurnRow, stage3dAgentWrite, turnRow } from './store'

export interface StartStage3dAgentTurnInput {
  stageId: number
  content: string
  requestKey: string
}

export interface StartedStage3dAgentTurn {
  turnId: number
  duplicate: boolean
  done: Promise<void>
}

export async function startStage3dAgentTurn(input: StartStage3dAgentTurnInput, deps: Stage3dAgentDeps = {}): Promise<StartedStage3dAgentTurn> {
  const stage = await getStage(input.stageId)
  if (!stage) throw new Stage3dAgentError('not_found', '舞台不存在或已删除', 404)
  const created = await stage3dAgentWrite(() =>
    db.transaction(async (tx): Promise<{ turn: Stage3dAgentTurn; duplicate: boolean }> => {
      const [dup] = await tx
        .select()
        .from(stage3dAgentTurns)
        .where(and(eq(stage3dAgentTurns.stageId, input.stageId), eq(stage3dAgentTurns.requestKey, input.requestKey)))
        .limit(1)
      if (dup) return { turn: dup, duplicate: true }
      const [active] = await tx
        .select()
        .from(stage3dAgentTurns)
        .where(
          and(
            eq(stage3dAgentTurns.stageId, input.stageId),
            inArray(stage3dAgentTurns.status, [...STAGE3D_AGENT_ACTIVE_STATUSES]),
          ),
        )
        .limit(1)
      if (active) throw new Stage3dAgentError('busy', '上一轮还在进行中，请稍候或先取消', 409)
      const now = Date.now()
      const [turn] = await tx
        .insert(stage3dAgentTurns)
        .values({
          stageId: input.stageId,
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
  await appendStage3dAgentEvent(created.turn.id, input.stageId, 'user_message', { content: input.content })
  const done = launchStage3dAgentTurn(created.turn.id, deps)
  return { turnId: created.turn.id, duplicate: false, done }
}

export async function cancelStage3dAgentTurn(stageId: number, turnId: number): Promise<{ ok: true }> {
  const turn = await turnRow(turnId)
  if (!turn || turn.stageId !== stageId) throw new Stage3dAgentError('not_found', '轮次不存在', 404)
  if (!isActiveStage3dAgentTurnStatus(turn.status)) {
    if (turn.status === 'cancelled') return { ok: true }
    throw new Stage3dAgentError('not_active', '本轮已结束，无需取消', 409)
  }
  cancelled.add(turnId)
  aborts.get(turnId)?.abort()
  const changed = await finalizeTurnRow(turnId, { status: 'cancelled', error: '已取消' })
  if (changed) await appendStage3dAgentEvent(turnId, stageId, 'turn_finished', { status: 'cancelled' })
  return { ok: true }
}

/** 启动恢复：上一进程遗留的活动态轮次一律按失败收口并说明服务重启中断 */
export async function recoverStage3dAgentTurns(): Promise<number> {
  const rows = await db
    .select()
    .from(stage3dAgentTurns)
    .where(inArray(stage3dAgentTurns.status, [...STAGE3D_AGENT_ACTIVE_STATUSES]))
  let recovered = 0
  for (const row of rows) {
    const changed = await finalizeTurnRow(row.id, { status: 'failed', error: '服务重启中断，请重新发送' })
    if (changed) {
      recovered += 1
      await appendStage3dAgentEvent(row.id, row.stageId, 'turn_finished', {
        status: 'failed',
        error: '服务重启中断，请重新发送',
      })
    }
  }
  return recovered
}
