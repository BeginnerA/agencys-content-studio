/**
 * 对话工作区 turn 引擎：准备会话、发起/回答/取消轮次与断点恢复入口。
 * 循环执行内核与中断重放位于 runner.ts；每轮状态落 creation_turns.loop_state，
 * 挂起后由用户回答续跑同一条消息链，失败/取消的中断轮次由 resume.ts 原地认领后再交由 runner 续跑。
 */
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { assets, creationSessions, creationTurns, projects } from '../../db/schema'
import { CreationError } from '../creation-chat/contract'
import { creationWrite, sessionRow } from '../creation-chat/store'
import { resolveDefaultTemplateKey } from '../creation-chat/project-meta'
import { CALLER_KEY, readCallerId } from '../run-delete'
import { appendWorkspaceEvent } from './events'
import { WORKSPACE_RUNTIME_VERSION, isActiveTurnStatus } from './contract'
import { approvedTargetsOf, workspaceToolTitle, type ProposalTarget } from './workspace-tools'
import { parseJson } from './workspace-actions'
import {
  aborts,
  activeDone,
  cancelled,
  launchTurnLoop,
  runWorkspaceTurn,
  settleCancelled,
  turnRow,
  type LoopState,
  type WorkspaceTurnDeps,
} from './runner'
import { failTurn, recoverWorkspaceTurns } from './turn-terminal'
import { isContinueCommand } from './continue-command'
import { resumeLatestInterruptedTurn } from './resume'
import { cancelActiveTemplateRuns, applyTemplateGateDecision } from './template-runs'

export type { WorkspaceTurnDeps } from './runner'
export { recoverWorkspaceTurns }

export interface PrepareWorkspaceInput {
  content: string
  requestKey: string
}

export interface PreparedWorkspace {
  sessionId: number
  projectId: number
}

/** 准备会话：建 draft 影子项目 + 工作区会话（按 requestKey 幂等），不发起轮次；随后上传附件再调 startTurn。
 *  影子项目按请求声明的调用方盖归属戳（与旧版立项同一口径），删除记录时建删同源才不用逐个放行。 */
export async function prepareWorkspace(input: PrepareWorkspaceInput, callerId?: string | null): Promise<PreparedWorkspace> {
  const caller = readCallerId(callerId)
  return creationWrite(() =>
    db.transaction(async (tx) => {
      const [existing] = await tx.select().from(creationSessions).where(eq(creationSessions.requestKey, input.requestKey)).limit(1)
      if (existing) {
        if (existing.runtimeVersion !== WORKSPACE_RUNTIME_VERSION) {
          throw new CreationError('idempotency_conflict', '该创建键已被旧版会话占用，请更换后重试', 409)
        }
        return { sessionId: existing.id, projectId: existing.projectId }
      }
      const now = Date.now()
      const [project] = await tx
        .insert(projects)
        .values({
          name: input.content.slice(0, 40),
          brief: input.content,
          genre: 'other',
          templateKey: resolveDefaultTemplateKey('other'),
          status: 'draft',
          tags: JSON.stringify(['智能创作']),
          ...(caller ? { settings: JSON.stringify({ [CALLER_KEY]: caller }) } : {}),
          createdAt: now,
          updatedAt: now,
        })
        .returning()
      const [session] = await tx
        .insert(creationSessions)
        .values({
          projectId: project!.id,
          requestKey: input.requestKey,
          status: 'idle',
          runtimeVersion: WORKSPACE_RUNTIME_VERSION,
          agentMode: 1,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
      return { sessionId: session!.id, projectId: project!.id }
    }),
  )
}

export interface StartTurnInput {
  sessionId: number
  content: string
  requestKey: string
  attachmentIds?: number[]
}

export interface StartedTurn {
  turnId: number
  duplicate: boolean
  done: Promise<void>
}

/** 发起轮次的写事务结论：要么拿到本轮行，要么发现上一轮还挂在待回答上（此时把这句话记到那一轮，而不是新起一轮） */
type StartOutcome = { turn: { id: number }; duplicate: boolean } | { waitingTurnId: number }

/** 卡片挂起期间收到的补充话写进本轮状态：只在轮次仍停在 waiting_user 时落笔，抢不过回答就不写——
 *  续跑已经开始再改 loopState 会和循环自身的写入互相覆盖，那种情况下宁可如实拒绝这条消息。 */
async function recordPendingNote(turnId: number, content: string): Promise<string | null> {
  const text = content.trim().slice(0, 4000)
  if (!text) return null
  return creationWrite(() =>
    db.transaction(async (tx) => {
      const [turn] = await tx.select().from(creationTurns).where(eq(creationTurns.id, turnId)).limit(1)
      if (!turn || turn.status !== 'waiting_user') return null
      const state = parseJson<LoopState | null>(turn.loopState, null)
      if (!state || !Array.isArray(state.messages)) return null
      state.pendingNotes = [...(state.pendingNotes ?? []), text]
      await tx
        .update(creationTurns)
        .set({ loopState: JSON.stringify(state), updatedAt: Date.now() })
        .where(eq(creationTurns.id, turnId))
      return text
    }),
  )
}

/** 发起一轮：落 turn（queued）+ 会话 working，立即返回；循环在后台执行。
 *  内容只是「继续」类指令且没有附带新素材时，最近一轮若停在未完成中断上就原地恢复它，不另起新轮次。
 *  上一轮停在待回答上时不起新轮次，但这句话会记到那一轮的状态与时间线上，回答卡片时随消息链带给助手。 */
export async function startTurn(input: StartTurnInput, deps: WorkspaceTurnDeps = {}): Promise<StartedTurn> {
  const session0 = await sessionRow(input.sessionId)
  if (session0.runtimeVersion !== WORKSPACE_RUNTIME_VERSION) {
    throw new CreationError('legacy_session', '该会话属于旧版创作链路，仅可查看历史产物', 409)
  }
  const attachmentIds = [...new Set(input.attachmentIds ?? [])]
  if (!attachmentIds.length && isContinueCommand(input.content)) {
    const resumed = await resumeLatestInterruptedTurn(input.sessionId, deps)
    if (resumed) {
      // 「继续」原地复用旧轮次，不另起新轮次：这句话本身也要在时间线留痕，否则用户回头看不到自己说过继续
      await appendWorkspaceEvent(resumed.turnId, input.sessionId, 'user_message', { content: input.content, resumed: true })
      return { turnId: resumed.turnId, duplicate: resumed.duplicate, done: resumed.done }
    }
  }
  const created = await creationWrite<StartOutcome>(() =>
    db.transaction(async (tx): Promise<StartOutcome> => {
      const [dup] = await tx
        .select()
        .from(creationTurns)
        .where(and(eq(creationTurns.sessionId, input.sessionId), eq(creationTurns.requestKey, input.requestKey)))
        .limit(1)
      if (dup) return { turn: dup, duplicate: true }
      const [session] = await tx.select().from(creationSessions).where(eq(creationSessions.id, input.sessionId)).limit(1)
      if (!session) throw new CreationError('bad_session', '创作会话不存在', 404)
      if (session.activeTurnId) {
        const [active] = await tx.select().from(creationTurns).where(eq(creationTurns.id, session.activeTurnId)).limit(1)
        if (active && isActiveTurnStatus(active.status)) {
          // 挂起中发来的消息不再整条丢弃：把这句话记在这一轮的状态上，回答卡片时随消息链交给助手；仍不起新轮次。
          if (active.status === 'waiting_user') return { waitingTurnId: active.id }
          throw new CreationError('busy', '上一轮还在制作中，请稍候或先取消', 409)
        }
      }
      if (attachmentIds.length) {
        const rows = await tx
          .select({ id: assets.id })
          .from(assets)
          .where(and(eq(assets.projectId, session.projectId), isNull(assets.deletedAt), inArray(assets.id, attachmentIds)))
        const owned = new Set(rows.map((row) => row.id))
        const missing = attachmentIds.filter((id) => !owned.has(id))
        if (missing.length) {
          throw new CreationError('bad_attachment', `参考资产 #${missing.join('、#')} 不存在或不属于本项目`, 422)
        }
      }
      const now = Date.now()
      const [turn] = await tx
        .insert(creationTurns)
        .values({
          sessionId: input.sessionId,
          requestKey: input.requestKey,
          userContent: input.content,
          attachments: JSON.stringify(attachmentIds),
          status: 'queued',
          createdAt: now,
          updatedAt: now,
        })
        .returning()
      await tx
        .update(creationSessions)
        .set({ status: 'working', activeTurnId: turn!.id, updatedAt: now })
        .where(eq(creationSessions.id, input.sessionId))
      return { turn: turn!, duplicate: false }
    }),
  )
  if ('waitingTurnId' in created) {
    // 卡片还挂着时的补充话只接纯文本：参考素材要落成本轮附件必须新开一轮，混着记会让「说了什么」与「带了什么」对不上
    if (attachmentIds.length) {
      throw new CreationError('awaiting_answer', '上一轮还在等你回答或确认；带参考素材的消息请等卡片处理完再发', 409)
    }
    const recorded = await recordPendingNote(created.waitingTurnId, input.content)
    if (recorded) {
      await appendWorkspaceEvent(created.waitingTurnId, input.sessionId, 'user_message', { content: recorded, supplement: true })
      // noteRecorded 是给前端的机器可读字段：这句话已经落账，输入框该清空——按中文文案判断等于把契约写在句子里
      throw new CreationError('awaiting_answer', '上一轮还在等你回答或确认；这句话已记在本轮上，回答卡片时会一起带给助手', 409, { noteRecorded: true })
    }
    throw new CreationError('awaiting_answer', '上一轮还在等你回答或确认，请先处理后再发新消息', 409)
  }
  if (created.duplicate) {
    const pending = activeDone.get(created.turn.id)
    return { turnId: created.turn.id, duplicate: true, done: pending ?? Promise.resolve() }
  }
  await appendWorkspaceEvent(created.turn.id, input.sessionId, 'user_message', {
    content: input.content,
    attachments: attachmentIds,
  })
  const done = runWorkspaceTurn(created.turn.id, deps)
  return { turnId: created.turn.id, duplicate: false, done }
}

// ---------- 挂起后回答 ----------

export interface AnswerTurnInput {
  sessionId: number
  turnId: number
  callId: string
  answer?: string
  approved?: boolean
  /** 审阅闸驳回意见或批准附言（仅 pendingKind=gate 时可带） */
  note?: string
  /** 审阅闸批准时改写待审文本产物（仅 pendingKind=gate 且 approved=true 时生效） */
  textOverride?: string
}

/** 回答挂起项（提问 / 改动批准 / 模板审阅闸）：追加 tool result 或落实审阅决定后原轮续跑 */
export async function answerTurn(input: AnswerTurnInput, deps: WorkspaceTurnDeps = {}): Promise<{ done: Promise<void> }> {
  const preRow = await turnRow(input.turnId)
  if (!preRow || preRow.sessionId !== input.sessionId) throw new CreationError('bad_turn', '这一轮不存在或不属于该会话', 404)
  if (preRow.status !== 'waiting_user' || !preRow.pendingKind) throw new CreationError('not_waiting', '这一轮当前不在等待回答', 409)
  const prePending = parseJson<Record<string, unknown> | null>(preRow.pendingPayload, null)
  if (!prePending || String(prePending.callId ?? '') !== input.callId) throw new CreationError('pending_mismatch', '要回答的问题已变化，请刷新后重试', 409)
  const gateNote = typeof input.note === 'string' ? input.note.trim().slice(0, 2000) : ''
  const gateTextOverride = typeof input.textOverride === 'string' && input.textOverride.trim() ? input.textOverride : ''
  let gateTarget: { runId: number; stepKey: string; approved: boolean } | null = null
  if (preRow.pendingKind === 'gate') {
    if (typeof input.approved !== 'boolean') throw new CreationError('bad_answer', '请明确批准或驳回这次审阅', 422)
    const runId = Number(prePending.runId)
    const stepKey = typeof prePending.stepKey === 'string' ? prePending.stepKey : ''
    if (!Number.isInteger(runId) || runId <= 0 || !stepKey) throw new CreationError('bad_state', '审阅闸状态已丢失，请取消这一轮后重新发送', 409)
    gateTarget = { runId, stepKey, approved: input.approved }
  }
  const outcome = await creationWrite(() =>
    db.transaction(async (tx) => {
      const [turn] = await tx
        .select()
        .from(creationTurns)
        .where(and(eq(creationTurns.id, input.turnId), eq(creationTurns.sessionId, input.sessionId)))
        .limit(1)
      if (!turn) throw new CreationError('bad_turn', '这一轮不存在或不属于该会话', 404)
      if (turn.status !== 'waiting_user' || !turn.pendingKind) {
        throw new CreationError('not_waiting', '这一轮当前不在等待回答', 409)
      }
      const pending = parseJson<Record<string, unknown> | null>(turn.pendingPayload, null)
      if (!pending || String(pending.callId ?? '') !== input.callId) {
        throw new CreationError('pending_mismatch', '要回答的问题已变化，请刷新后重试', 409)
      }
      let result: Record<string, unknown> | null = null
      let eventPayload: Record<string, unknown>
      if (turn.pendingKind === 'ask') {
        const answer = (input.answer ?? '').trim()
        if (!answer) throw new CreationError('bad_answer', '请填写回答后再提交', 422)
        result = { ok: true, answer }
        eventPayload = { callId: input.callId, await: 'ask', answer }
      } else if (turn.pendingKind === 'approval') {
        if (typeof input.approved !== 'boolean') throw new CreationError('bad_answer', '请明确批准或拒绝这次改动', 422)
        result = { ok: true, approved: input.approved }
        eventPayload = { callId: input.callId, await: 'approval', approved: input.approved }
      } else {
        if (typeof input.approved !== 'boolean') throw new CreationError('bad_answer', '请明确批准或驳回这次审阅', 422)
        eventPayload = { callId: input.callId, await: 'gate', approved: input.approved, ...(gateNote ? { note: gateNote } : {}) }
      }
      const state = parseJson<LoopState | null>(turn.loopState, null)
      if (!state || !Array.isArray(state.messages)) {
        throw new CreationError('bad_state', '挂起状态已丢失，请取消这一轮后重新发送', 409)
      }
      // gate 不在这里回填回执：占位保留到闸门续跑到稳定点后由 runner 写入最终结果
      if (result) {
        const toolContent = JSON.stringify(result)
        const pendingIndex = state.messages.findIndex((m) => m.role === 'tool' && String(m.tool_call_id ?? '') === input.callId)
        if (pendingIndex >= 0) {
          state.messages[pendingIndex] = { ...state.messages[pendingIndex], role: 'tool', tool_call_id: input.callId, content: toolContent }
        } else {
          state.messages.push({ role: 'tool', tool_call_id: input.callId, content: toolContent })
        }
      }
      if (turn.pendingKind === 'gate' && state.awaitingGate) {
        state.awaitingGate.decision = { approved: input.approved === true, ...(gateNote ? { note: gateNote } : {}) }
      }
      if (turn.pendingKind === 'approval' && input.approved === true) {
        const approved = approvedTargetsOf(pending)
        if (approved.length) {
          const merged = new Map<string, ProposalTarget>()
          for (const item of state.approvedChanges ?? []) merged.set(`${item.shot_id}:${item.field}`, item)
          for (const item of approved) merged.set(`${item.shot_id}:${item.field}`, item)
          state.approvedChanges = [...merged.values()]
        }
      }
      const now = Date.now()
      await tx
        .update(creationTurns)
        .set({
          status: 'running',
          pendingKind: null,
          pendingPayload: null,
          loopState: JSON.stringify(state),
          updatedAt: now,
        })
        .where(eq(creationTurns.id, input.turnId))
      await tx
        .update(creationSessions)
        .set({ status: 'working', updatedAt: now })
        .where(eq(creationSessions.id, input.sessionId))
      return { kind: turn.pendingKind, eventPayload }
    }),
  )
  // 审阅闸决定要在本域事务提交之后再交给模板引擎：引擎放行后会立刻续跑写库，
  // 与未提交的写事务并发会在本地同步 sqlite 上互等冻住事件循环（busy 超时后整条链才报错）
  if (outcome.kind === 'gate' && gateTarget) {
    try {
      await applyTemplateGateDecision(
        gateTarget.runId,
        gateTarget.stepKey,
        gateTarget.approved ? 'approve' : 'reject',
        gateNote,
        gateTarget.approved ? gateTextOverride : '',
      )
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      await failTurn(input.turnId, input.sessionId, `审阅决定未生效：${msg}`)
      throw new CreationError('gate_failed', `审阅决定未生效：${msg}`, 409)
    }
  }
  await appendWorkspaceEvent(input.turnId, input.sessionId, 'user_answer', outcome.eventPayload)
  if (outcome.kind !== 'gate') {
    await appendWorkspaceEvent(input.turnId, input.sessionId, 'tool_finished', {
      callId: input.callId,
      name: outcome.kind === 'ask' ? 'ask_user' : 'propose_changes',
      title: workspaceToolTitle(outcome.kind === 'ask' ? 'ask_user' : 'propose_changes'),
      ok: true,
      brief: outcome.kind === 'ask' ? '已收到你的回答' : input.approved ? '已批准，开始重做' : '已拒绝这次改动',
    })
  }
  const done = launchTurnLoop(input.turnId, deps)
  return { done }
}

/** 取消进行中的轮次：中止流式请求、停掉在途模板运行，并把该轮收口为 cancelled */
export async function cancelTurn(sessionId: number, turnId: number): Promise<void> {
  const turn = await turnRow(turnId)
  if (!turn || turn.sessionId !== sessionId) throw new CreationError('bad_turn', '这一轮不存在或不属于该会话', 404)
  cancelled.add(turnId)
  aborts.get(turnId)?.abort()
  await cancelActiveTemplateRuns(sessionId)
  await settleCancelled(turnId, sessionId)
}
