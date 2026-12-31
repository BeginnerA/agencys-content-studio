/**
 * 轮次终态收口与启动恢复：一条对话轮次只能有一次终态，落库时同批收口它内建的运行行与会话占用。
 *
 * 从循环内核（runner.ts）里分出来的理由：这里只写「怎么把一轮判死」，不看模型返回了什么；
 * 循环内核管的是消息链、工具派发与挂起续跑。两面的改动节奏不同——新增一种终态只动本文件。
 * 取消路径（settleCancelled）留在内核：它要先清在途登记表，那张表是循环自己持有的。
 */
import { and, eq, inArray } from 'drizzle-orm'
import { db } from '../../db'
import {
  creationSessions,
  creationTurns,
  pipelineRuns,
  pipelineSteps,
  type CreationTurn,
} from '../../db/schema'
import { creationWrite } from '../creation-chat/store'
import { findFinalVideoAssetOfRuns } from '../creation-chat/agent-loop'
import { appendWorkspaceEvent } from './events'
import { parseJson } from './workspace-actions'
import { isSettledTurnStatus, type TurnStatus } from './contract'

const RESTART_INTERRUPTED = '服务重启导致本轮中断，可点击「恢复」或发送「继续」从断点续跑'

// ---------- 终态收口 ----------

export async function finalizeTurn(
  turnId: number,
  sessionId: number,
  patch: { status: TurnStatus; summary?: string | null; error?: string | null },
): Promise<boolean> {
  return creationWrite(() =>
    db.transaction(async (tx) => {
      const [turn] = await tx.select().from(creationTurns).where(eq(creationTurns.id, turnId)).limit(1)
      if (!turn || isSettledTurnStatus(turn.status)) return false
      const now = Date.now()
      await tx
        .update(creationTurns)
        .set({
          status: patch.status,
          summary: patch.summary ?? turn.summary,
          error: patch.error ?? null,
          pendingKind: null,
          pendingPayload: null,
          completedAt: now,
          updatedAt: now,
        })
        .where(eq(creationTurns.id, turnId))
      if (turn.runId) {
        // 工作区轮次内建的 agent-loop 运行行随轮次终态一起收口；不广播 settle，避免触发只服务旧自主循环的自愈再入。
        await tx
          .update(pipelineRuns)
          .set({
            status:
              patch.status === 'completed' || patch.status === 'completed_awaiting_delivery' || patch.status === 'failed'
                ? patch.status
                : 'cancelled',
            error: patch.error ?? null,
            completedAt: now,
            updatedAt: now,
          })
          .where(eq(pipelineRuns.id, turn.runId))
      }
      await tx
        .update(creationSessions)
        .set({ status: 'idle', activeTurnId: null, updatedAt: now })
        .where(and(eq(creationSessions.id, sessionId), eq(creationSessions.activeTurnId, turnId)))
      return true
    }),
  )
}

export async function completeTurn(turnId: number, sessionId: number, summary: string): Promise<void> {
  const changed = await finalizeTurn(turnId, sessionId, { status: 'completed', summary, error: null })
  if (changed) await appendWorkspaceEvent(turnId, sessionId, 'turn_finished', { status: 'completed', summary })
}

/** 失败收口的实际终态：本轮内置 run（含经 run_template 拉起的模板运行）已产出成片时记「已完成待交付」而非 failed */
async function failedTerminalStatusOf(turn: Pick<CreationTurn, 'runId'>): Promise<TurnStatus> {
  if (!turn.runId) return 'failed'
  const markers = await db
    .select({ output: pipelineSteps.output })
    .from(pipelineSteps)
    .where(and(eq(pipelineSteps.runId, turn.runId), eq(pipelineSteps.actionKey, 'run_template')))
  const runIds: number[] = [turn.runId]
  for (const marker of markers) {
    const runId = Number(parseJson<Record<string, unknown>>(marker.output, {})['run_id'])
    if (Number.isInteger(runId) && runId > 0 && !runIds.includes(runId)) runIds.push(runId)
  }
  return (await findFinalVideoAssetOfRuns(runIds)) !== null ? 'completed_awaiting_delivery' : 'failed'
}

export async function failTurn(turnId: number, sessionId: number, message: string): Promise<void> {
  const [row] = await db.select({ runId: creationTurns.runId }).from(creationTurns).where(eq(creationTurns.id, turnId)).limit(1)
  const status = row ? await failedTerminalStatusOf(row) : 'failed'
  const changed = await finalizeTurn(turnId, sessionId, { status, error: message })
  if (!changed) return
  await appendWorkspaceEvent(turnId, sessionId, 'error', { message })
  await appendWorkspaceEvent(turnId, sessionId, 'turn_finished', { status, error: message })
}

/** 启动期收口进程重启前遗留在 queued/running 的轮次；waiting_user 保留（挂起状态可继续回答） */
export async function recoverWorkspaceTurns(): Promise<number> {
  const stale = await db.select().from(creationTurns).where(inArray(creationTurns.status, ['queued', 'running']))
  let count = 0
  for (const turn of stale) {
    const status = await failedTerminalStatusOf(turn)
    const changed = await finalizeTurn(turn.id, turn.sessionId, {
      status,
      error: RESTART_INTERRUPTED,
    })
    if (changed) {
      await appendWorkspaceEvent(turn.id, turn.sessionId, 'error', { message: RESTART_INTERRUPTED })
      await appendWorkspaceEvent(turn.id, turn.sessionId, 'turn_finished', { status, error: RESTART_INTERRUPTED })
      count += 1
    }
  }
  return count
}
