/**
 * 对话工作区轮次断点恢复：把 failed/cancelled 的中断轮次原地认领回 queued 并续跑同一条消息链。
 * 认领与内置 run 状态同步在单一事务内完成，并发重复请求返回 duplicate；
 * 工作区入口与运行详情「断点续跑」共用本模块，保证两边看到同一次恢复。
 */
import { and, desc, eq } from 'drizzle-orm'
import { db } from '../../db'
import { creationSessions, creationTurns, pipelineRuns } from '../../db/schema'
import { CreationError } from '../creation-chat/contract'
import { creationWrite, sessionRow } from '../creation-chat/store'
import { WORKSPACE_RUNTIME_VERSION } from './contract'
import { runWorkspaceTurn, activeDone, type WorkspaceTurnDeps } from './runner'

const RESUMABLE_TURN_STATUSES: readonly string[] = ['failed', 'cancelled', 'completed_awaiting_delivery']
const ACTIVE_TURN_STATUSES: readonly string[] = ['queued', 'running', 'waiting_user']

export interface ResumeTurnInput {
  sessionId: number
  turnId: number
}

export interface ResumedTurn {
  turnId: number
  duplicate: boolean
  done: Promise<void>
}

function parseLoopState(raw: string | null): (Record<string, unknown> & { steps?: number }) | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const state = parsed as Record<string, unknown>
    return Array.isArray(state.messages) ? state : null
  } catch {
    return null
  }
}

/** 恢复指定轮次：只认未完成的中断（failed/cancelled）；已在途的轮次按重复恢复吸收 */
export async function resumeTurn(input: ResumeTurnInput, deps: WorkspaceTurnDeps = {}): Promise<ResumedTurn> {
  const session = await sessionRow(input.sessionId)
  if (session.runtimeVersion !== WORKSPACE_RUNTIME_VERSION) {
    throw new CreationError('legacy_session', '该会话属于旧版创作链路，仅可查看历史产物', 409)
  }
  type Claimed = { duplicate: true } | { duplicate: false; turnId: number }
  const claimed: Claimed = await creationWrite(() =>
    db.transaction(async (tx) => {
      const [turn] = await tx
        .select()
        .from(creationTurns)
        .where(and(eq(creationTurns.id, input.turnId), eq(creationTurns.sessionId, input.sessionId)))
        .limit(1)
      if (!turn) throw new CreationError('bad_turn', '这一轮不存在或不属于该会话', 404)
      if (turn.status === 'queued' || turn.status === 'running') return { duplicate: true as const }
      if (turn.status === 'waiting_user') {
        throw new CreationError('awaiting_answer', '这一轮在等你回答或确认卡片，请先处理卡片后再继续', 409)
      }
      if (!RESUMABLE_TURN_STATUSES.includes(turn.status)) {
        throw new CreationError('not_resumable', '这一轮已经完成，不能恢复；请直接发送新的创作需求', 409)
      }
      // 取消后的旧循环可能仍在收尾（不可中断的工具动作）：等它退出前拒绝恢复，避免两条循环同时写同一轮状态
      if (activeDone.has(turn.id)) {
        throw new CreationError('busy', '上一轮仍在收尾，请稍候再试', 409)
      }
      const [current] = await tx.select().from(creationSessions).where(eq(creationSessions.id, input.sessionId)).limit(1)
      if (!current) throw new CreationError('bad_session', '创作会话不存在', 404)
      if (current.activeTurnId !== null && current.activeTurnId !== turn.id) {
        const [active] = await tx.select().from(creationTurns).where(eq(creationTurns.id, current.activeTurnId)).limit(1)
        if (active && ACTIVE_TURN_STATUSES.includes(active.status)) {
          if (active.status === 'waiting_user') {
            throw new CreationError('awaiting_answer', '上一轮还在等你回答或确认，请先处理后再恢复', 409)
          }
          throw new CreationError('busy', '上一轮还在制作中，请稍候或先取消', 409)
        }
      }
      const now = Date.now()
      const state = parseLoopState(turn.loopState)
      // 步数上限中止的轮次：人工恢复给同一条消息链一段新预算，否则恢复后会立刻再次撞上限
      if (state && (turn.error ?? '').includes('步数上限')) state.steps = 0
      await tx
        .update(creationTurns)
        .set({
          status: 'queued',
          error: null,
          pendingKind: null,
          pendingPayload: null,
          completedAt: null,
          ...(state ? { loopState: JSON.stringify(state) } : {}),
          updatedAt: now,
        })
        .where(eq(creationTurns.id, turn.id))
      await tx
        .update(creationSessions)
        .set({ status: 'working', activeTurnId: turn.id, updatedAt: now })
        .where(eq(creationSessions.id, input.sessionId))
      if (turn.runId) {
        // 内置 run 同步回 running，运行详情与轻松创作看到同一时刻恢复
        await tx
          .update(pipelineRuns)
          .set({ status: 'running', error: null, completedAt: null, currentStepKey: null, updatedAt: now })
          .where(eq(pipelineRuns.id, turn.runId))
      }
      return { duplicate: false as const, turnId: turn.id }
    }),
  )
  if (claimed.duplicate) return { turnId: input.turnId, duplicate: true, done: Promise.resolve() }
  const done = runWorkspaceTurn(claimed.turnId, deps)
  return { turnId: claimed.turnId, duplicate: false, done }
}

/** 最近一轮处于未完成中断时恢复它；否则返回 null，由调用方按普通新消息处理 */
export async function resumeLatestInterruptedTurn(sessionId: number, deps: WorkspaceTurnDeps = {}): Promise<ResumedTurn | null> {
  const [latest] = await db
    .select()
    .from(creationTurns)
    .where(eq(creationTurns.sessionId, sessionId))
    .orderBy(desc(creationTurns.id))
    .limit(1)
  if (!latest || !RESUMABLE_TURN_STATUSES.includes(latest.status)) return null
  return resumeTurn({ sessionId, turnId: latest.id }, deps)
}

/** 运行详情断点续跑同步恢复：按 run 反查工作区轮次并恢复；非工作区轮次返回 null 交回通用续跑 */
export async function resumeWorkspaceTurnByRun(runId: number, deps: WorkspaceTurnDeps = {}): Promise<ResumedTurn | null> {
  const [turn] = await db
    .select()
    .from(creationTurns)
    .where(eq(creationTurns.runId, runId))
    .orderBy(desc(creationTurns.id))
    .limit(1)
  if (!turn) return null
  return resumeTurn({ sessionId: turn.sessionId, turnId: turn.id }, deps)
}
