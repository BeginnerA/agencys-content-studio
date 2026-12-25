/**
 * 对话工作区 turn 引擎：一轮用户消息 = 一条后台执行的 Agent 循环。
 *
 * 循环内核与旧自主循环同源（工具执行器、预算单点、用量记账、资产防伪），但补齐了工作区需要的
 * 流式叙述、挂起等待（ask_user / propose_changes 批准）、交付即版本（present_result）与交付后继续对话。
 * 每轮循环状态落 creation_turns.loop_state，挂起后由用户回答续跑同一条消息链。
 */
import { and, asc, desc, eq, inArray, isNull, ne } from 'drizzle-orm'
import { db } from '../../db'
import {
  assets,
  creationSessions,
  creationTurns,
  creationVersions,
  pipelineRuns,
  projects,
  type Asset,
  type CreationSession,
  type CreationTurn,
  type CreationVersion,
  type PipelineRun,
} from '../../db/schema'
import { createLogger } from '../../logger'
import { CreationError } from '../creation-chat/contract'
import { creationWrite, sessionRow } from '../creation-chat/store'
import { requiredEndpoint } from '../creation-chat/preflight'
import { applyCreationPresets } from '../creation-chat/presets'
import { resolveDefaultTemplateKey } from '../creation-chat/project-meta'
import { assertBudgetAllows, BudgetBlockedError } from '../budget'
import { recordLlmUsage } from '../usage'
import { AGENT_TOOL_SCHEMAS } from '../creation-chat/agent-tool-schemas'
import { agentLoopSpec, executeAgentTool, type AgentToolResult } from '../creation-chat/agent-tools'
import { createAgentLoopRunRow } from '../creation-chat/agent-loop'
import {
  chatWithToolsStream,
  type ToolChannelEndpoint,
  type ToolChannelOptions,
  type ToolChannelResponse,
} from '../creation-chat/agent-tool-channel'
import { readTextAsset } from '../storage'
import { appendWorkspaceEvent, emitWorkspaceDelta } from './events'
import { buildTurnMessages } from './context'
import {
  WORKSPACE_MAX_STEPS,
  WORKSPACE_RUNTIME_VERSION,
  isActiveTurnStatus,
  type TurnStatus,
} from './contract'
import {
  WORKSPACE_TOOL_SCHEMAS,
  approvedTargetsOf,
  buildProposalPreview,
  parseAskUserArgs,
  suspendedToolResults,
  toolBriefOf,
  workspaceToolTitle,
  type ProposalTarget,
} from './workspace-tools'
import {
  assetIdsFromResult,
  currentVersionOf,
  fail,
  getVersionAction,
  listVersionsAction,
  parseJson,
  presentResultAction,
  type ActionResultState,
} from './workspace-actions'

const log = createLogger('creation-workspace')

const ALL_TOOL_SCHEMAS = [...AGENT_TOOL_SCHEMAS, ...WORKSPACE_TOOL_SCHEMAS]
const TERMINAL: readonly TurnStatus[] = ['completed', 'failed', 'cancelled']

/** 循环状态快照：挂起续跑与诊断用；knownAssetIds 含当前版本资产，交付防伪据此判定 */
interface LoopState extends ActionResultState {
  messages: Record<string, unknown>[]
  rounds: number
  steps: number
}

interface ResolvedChannel extends ToolChannelEndpoint {
  providerKey: string
  vision: boolean
}

export interface WorkspaceTurnDeps {
  /** 模型通道（探针可注入假实现）；缺省走流式真实通道 */
  chat?: typeof chatWithToolsStream
  /** 模型端点解析；缺省取 AI 配置默认 LLM 实例 */
  resolveEndpoint?: () => Promise<ResolvedChannel>
  /** 标准工具执行（探针可注入假实现避免真实付费与外部依赖） */
  executeTool?: (turn: CreationTurn, name: string, args: Record<string, unknown>, callId: string) => Promise<AgentToolResult>
}

const cancelled = new Set<number>()
const aborts = new Map<number, AbortController>()
let activeDone = new Map<number, Promise<void>>()

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function turnRow(turnId: number): Promise<CreationTurn | null> {
  const [row] = await db.select().from(creationTurns).where(eq(creationTurns.id, turnId)).limit(1)
  return row ?? null
}

function parseToolArgs(raw: string): Record<string, unknown> {
  if (!raw || !raw.trim()) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

async function budgetBlockMessage(projectId: number): Promise<string | null> {
  try {
    await assertBudgetAllows({ projectId })
    return null
  } catch (error) {
    if (error instanceof BudgetBlockedError) return error.message
    throw error
  }
}


export interface PrepareWorkspaceInput {
  content: string
  requestKey: string
}

export interface PreparedWorkspace {
  sessionId: number
  projectId: number
}

/** 准备会话：建 draft 影子项目 + 工作区会话（按 requestKey 幂等），不发起轮次；随后上传附件再调 startTurn */
export async function prepareWorkspace(input: PrepareWorkspaceInput): Promise<PreparedWorkspace> {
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
  stylePresetIds?: number[]
  characterPresetIds?: number[]
}

export interface StartedTurn {
  turnId: number
  duplicate: boolean
  done: Promise<void>
}

/** 发起一轮：落 turn（queued）+ 会话 working，立即返回；循环在后台执行 */
export async function startTurn(input: StartTurnInput, deps: WorkspaceTurnDeps = {}): Promise<StartedTurn> {
  const session0 = await sessionRow(input.sessionId)
  if (session0.runtimeVersion !== WORKSPACE_RUNTIME_VERSION) {
    throw new CreationError('legacy_session', '该会话属于旧版创作链路，仅可查看历史产物', 409)
  }
  const attachmentIds = [...new Set(input.attachmentIds ?? [])]
  const created = await creationWrite(() =>
    db.transaction(async (tx) => {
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
          if (active.status === 'waiting_user') {
            throw new CreationError('awaiting_answer', '上一轮还在等你回答或确认，请先处理后再发新消息', 409)
          }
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
  if (created.duplicate) {
    const pending = activeDone.get(created.turn.id)
    return { turnId: created.turn.id, duplicate: true, done: pending ?? Promise.resolve() }
  }
  if (input.stylePresetIds?.length || input.characterPresetIds?.length) {
    try {
      await applyCreationPresets(session0.projectId, input.stylePresetIds, input.characterPresetIds)
    } catch (error) {
      log.warn(`写入风格/角色预设失败（不影响本轮）：${errMsg(error)}`)
    }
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
}

/** 回答挂起项（提问或改动批准）：追加 tool result 后原轮续跑 */
export async function answerTurn(input: AnswerTurnInput, deps: WorkspaceTurnDeps = {}): Promise<{ done: Promise<void> }> {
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
      let result: Record<string, unknown>
      let eventPayload: Record<string, unknown>
      if (turn.pendingKind === 'ask') {
        const answer = (input.answer ?? '').trim()
        if (!answer) throw new CreationError('bad_answer', '请填写回答后再提交', 422)
        result = { ok: true, answer }
        eventPayload = { callId: input.callId, await: 'ask', answer }
      } else {
        if (typeof input.approved !== 'boolean') throw new CreationError('bad_answer', '请明确批准或拒绝这次改动', 422)
        result = { ok: true, approved: input.approved }
        eventPayload = { callId: input.callId, await: 'approval', approved: input.approved }
      }
      const state = parseJson<LoopState | null>(turn.loopState, null)
      if (!state || !Array.isArray(state.messages)) {
        throw new CreationError('bad_state', '挂起状态已丢失，请取消这一轮后重新发送', 409)
      }
      const toolContent = JSON.stringify(result)
      const pendingIndex = state.messages.findIndex((m) => m.role === 'tool' && String(m.tool_call_id ?? '') === input.callId)
      if (pendingIndex >= 0) {
        state.messages[pendingIndex] = { ...state.messages[pendingIndex], role: 'tool', tool_call_id: input.callId, content: toolContent }
      } else {
        state.messages.push({ role: 'tool', tool_call_id: input.callId, content: toolContent })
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
  await appendWorkspaceEvent(input.turnId, input.sessionId, 'user_answer', outcome.eventPayload)
  await appendWorkspaceEvent(input.turnId, input.sessionId, 'tool_finished', {
    callId: input.callId,
    name: outcome.kind === 'ask' ? 'ask_user' : 'propose_changes',
    title: workspaceToolTitle(outcome.kind === 'ask' ? 'ask_user' : 'propose_changes'),
    ok: true,
    brief: outcome.kind === 'ask' ? '已收到你的回答' : input.approved ? '已批准，开始重做' : '已拒绝这次改动',
  })
  const done = continueLoop(input.turnId, deps)
  return { done }
}

/** 取消进行中的轮次：中止流式请求并把该轮收口为 cancelled */
export async function cancelTurn(sessionId: number, turnId: number): Promise<void> {
  const turn = await turnRow(turnId)
  if (!turn || turn.sessionId !== sessionId) throw new CreationError('bad_turn', '这一轮不存在或不属于该会话', 404)
  cancelled.add(turnId)
  aborts.get(turnId)?.abort()
  await settleCancelled(turnId, sessionId)
}

// ---------- 终态收口 ----------

async function finalizeTurn(
  turnId: number,
  sessionId: number,
  patch: { status: TurnStatus; summary?: string | null; error?: string | null },
): Promise<boolean> {
  return creationWrite(() =>
    db.transaction(async (tx) => {
      const [turn] = await tx.select().from(creationTurns).where(eq(creationTurns.id, turnId)).limit(1)
      if (!turn || (TERMINAL as readonly string[]).includes(turn.status)) return false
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
            status: patch.status === 'completed' ? 'completed' : patch.status === 'failed' ? 'failed' : 'cancelled',
            error: patch.error ?? null,
            completedAt: now,
            updatedAt: now,
          })
          .where(and(eq(pipelineRuns.id, turn.runId), inArray(pipelineRuns.status, ['queued', 'running', 'waiting_input'])))
      }
      await tx
        .update(creationSessions)
        .set({ status: 'idle', activeTurnId: null, updatedAt: now })
        .where(and(eq(creationSessions.id, sessionId), eq(creationSessions.activeTurnId, turnId)))
      return true
    }),
  )
}

async function completeTurn(turnId: number, sessionId: number, summary: string): Promise<void> {
  const changed = await finalizeTurn(turnId, sessionId, { status: 'completed', summary, error: null })
  if (changed) await appendWorkspaceEvent(turnId, sessionId, 'turn_finished', { status: 'completed', summary })
}

async function failTurn(turnId: number, sessionId: number, message: string): Promise<void> {
  const changed = await finalizeTurn(turnId, sessionId, { status: 'failed', error: message })
  if (!changed) return
  await appendWorkspaceEvent(turnId, sessionId, 'error', { message })
  await appendWorkspaceEvent(turnId, sessionId, 'turn_finished', { status: 'failed', error: message })
}

async function settleCancelled(turnId: number, sessionId: number): Promise<void> {
  cancelled.delete(turnId)
  const changed = await finalizeTurn(turnId, sessionId, { status: 'cancelled', error: '已取消' })
  if (changed) await appendWorkspaceEvent(turnId, sessionId, 'turn_finished', { status: 'cancelled' })
}

// ---------- 后台循环 ----------

async function resolveDefaultChannel(): Promise<ResolvedChannel> {
  const ep = await requiredEndpoint('llm')
  return {
    baseUrl: ep.baseUrl.replace(/\/+$/, ''),
    apiKey: ep.apiKey,
    model: ep.model!,
    providerKey: ep.providerKey,
    vision: ep.extra?.vision === true,
  }
}

async function ensureRun(turn: CreationTurn, session: CreationSession, state: LoopState): Promise<PipelineRun> {
  if (state.runId) {
    const [row] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, state.runId)).limit(1)
    if (row) return row
  }
  const run = await createAgentLoopRunRow({
    projectId: session.projectId,
    goal: turn.userContent,
    inputExtra: { session_id: session.id, turn_id: turn.id },
  })
  state.runId = run.id
  await db.update(creationTurns).set({ runId: run.id, updatedAt: Date.now() }).where(eq(creationTurns.id, turn.id))
  return run
}

function loopStateOf(turn: CreationTurn): LoopState | null {
  const state = parseJson<LoopState | null>(turn.loopState, null)
  return state && Array.isArray(state.messages) ? state : null
}

async function suspendTurn(
  turnId: number,
  sessionId: number,
  state: LoopState,
  kind: 'ask' | 'approval',
  pending: Record<string, unknown>,
): Promise<void> {
  state.steps += 1
  const now = Date.now()
  await creationWrite(() =>
    db.transaction(async (tx) => {
      await tx
        .update(creationTurns)
        .set({
          status: 'waiting_user',
          pendingKind: kind,
          pendingPayload: JSON.stringify(pending),
          loopState: JSON.stringify(state),
          updatedAt: now,
        })
        .where(eq(creationTurns.id, turnId))
      await tx
        .update(creationSessions)
        .set({ status: 'waiting_user', updatedAt: now })
        .where(eq(creationSessions.id, sessionId))
    }),
  )
}

export async function runWorkspaceTurn(turnId: number, deps: WorkspaceTurnDeps = {}): Promise<void> {
  const run = continueLoop(turnId, deps)
  activeDone.set(turnId, run)
  try {
    await run
  } finally {
    activeDone.delete(turnId)
  }
}

async function continueLoop(turnId: number, deps: WorkspaceTurnDeps): Promise<void> {
  let sessionId = 0
  try {
    const turn = await turnRow(turnId)
    if (!turn) return
    sessionId = turn.sessionId
    if (cancelled.has(turnId)) {
      await settleCancelled(turnId, sessionId)
      return
    }
    if (turn.status === 'waiting_user') {
      // 挂起态由 answerTurn 续跑，不在此处自动开跑
      return
    }
    const now = Date.now()
    if (turn.status === 'queued') {
      await creationWrite(async () => {
        await db
          .update(creationTurns)
          .set({ status: 'running', startedAt: turn.startedAt ?? now, updatedAt: now })
          .where(eq(creationTurns.id, turnId))
        await db.update(creationSessions).set({ status: 'working', updatedAt: now }).where(eq(creationSessions.id, sessionId))
      })
      await appendWorkspaceEvent(turnId, sessionId, 'turn_started', {})
    }
    const session = await sessionRow(sessionId)
    if (session.runtimeVersion !== WORKSPACE_RUNTIME_VERSION) {
      await failTurn(turnId, sessionId, '该会话不属于对话工作区运行时')
      return
    }
    const projectId = session.projectId
    let channel: ResolvedChannel
    try {
      channel = deps.resolveEndpoint ? await deps.resolveEndpoint() : await resolveDefaultChannel()
    } catch (error) {
      if (error instanceof CreationError) {
        await failTurn(turnId, sessionId, error.message)
      } else {
        await failTurn(turnId, sessionId, `模型端点不可用：${errMsg(error)}`)
      }
      return
    }
    const chat = deps.chat ?? chatWithToolsStream
    let state = loopStateOf((await turnRow(turnId)) ?? turn)
    if (!state) {
      const currentVersion = await currentVersionOf(session)
      const historyRows = await db
        .select()
        .from(creationTurns)
        .where(and(eq(creationTurns.sessionId, sessionId), ne(creationTurns.id, turnId)))
        .orderBy(asc(creationTurns.id))
      const attachmentIds = parseJson<number[]>(turn.attachments, [])
      const messages = await buildTurnMessages({
        session,
        projectId,
        currentVersion,
        historyTurns: historyRows,
        content: turn.userContent,
        attachmentIds,
        vision: channel.vision,
      })
      state = {
        messages,
        rounds: 0,
        steps: 0,
        knownAssetIds: currentVersion ? parseJson<number[]>(currentVersion.assetIds, []) : [],
        runId: null,
        presented: false,
      }
    }
    const active = state
    // 模型请求前先落 run 行：首轮尚未触发工具调用时的 token 也必须能归属到本轮 run，而不是落到项目级空归属。
    await ensureRun(turn, session, active)

    while (true) {
      if (cancelled.has(turnId)) {
        await settleCancelled(turnId, sessionId)
        return
      }
      if (active.steps >= WORKSPACE_MAX_STEPS) {
        await failTurn(turnId, sessionId, `已达到单轮步数上限（${WORKSPACE_MAX_STEPS} 步），本轮中止`)
        return
      }
      const blockedBeforeModel = await budgetBlockMessage(projectId)
      if (blockedBeforeModel) {
        await failTurn(turnId, sessionId, `预算阻断（模型请求前）：${blockedBeforeModel}`)
        return
      }
      const abort = new AbortController()
      aborts.set(turnId, abort)
      let response: ToolChannelResponse
      try {
        response = await chat(
          channel,
          active.messages,
          { tools: ALL_TOOL_SCHEMAS, toolChoice: 'auto', temperature: 0.4, maxTokens: 64000, timeoutMs: 600_000 },
          (delta) => emitWorkspaceDelta(sessionId, turnId, delta),
          abort.signal,
        )
      } catch (error) {
        if (cancelled.has(turnId)) {
          await settleCancelled(turnId, sessionId)
          return
        }
        await failTurn(turnId, sessionId, `模型请求失败：${errMsg(error)}`)
        return
      } finally {
        aborts.delete(turnId)
      }
      active.rounds += 1
      if (response.usage) {
        try {
          await recordLlmUsage({ projectId, runId: active.runId, provider: channel.providerKey, model: channel.model, usage: response.usage })
        } catch (error) {
          log.warn(`模型用量记账失败（不阻断循环）：${errMsg(error)}`)
        }
      }
      const text = (response.content ?? '').trim()
      if (text) await appendWorkspaceEvent(turnId, sessionId, 'narration', { text, round: active.rounds })
      if (response.toolCalls.length === 0) {
        if (!text) {
          await failTurn(turnId, sessionId, '模型没有返回有效内容，请重新发送')
          return
        }
        await completeTurn(turnId, sessionId, text)
        return
      }
      active.messages.push({
        role: 'assistant',
        content: response.content || null,
        tool_calls: response.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: tc.arguments },
        })),
      })
      for (let tcIndex = 0; tcIndex < response.toolCalls.length; tcIndex += 1) {
        const tc = response.toolCalls[tcIndex]!
        if (cancelled.has(turnId)) {
          await settleCancelled(turnId, sessionId)
          return
        }
        if (active.steps >= WORKSPACE_MAX_STEPS) {
          await failTurn(turnId, sessionId, `已达到单轮步数上限（${WORKSPACE_MAX_STEPS} 步），本轮中止`)
          return
        }
        const args = parseToolArgs(tc.arguments)
        const title = workspaceToolTitle(tc.name)

        if (tc.name === 'ask_user') {
          await appendWorkspaceEvent(turnId, sessionId, 'tool_started', { callId: tc.id, name: tc.name, title, brief: toolBriefOf(tc.name, args) })
          const parsed = parseAskUserArgs(args)
          if (!parsed.ok) {
            active.steps += 1
            active.messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(fail('bad_arguments', parsed.message)) })
            await appendWorkspaceEvent(turnId, sessionId, 'tool_finished', { callId: tc.id, name: tc.name, title, ok: false, error: parsed.message })
            continue
          }
          await appendWorkspaceEvent(turnId, sessionId, 'ask_user', {
            callId: tc.id,
            question: parsed.value.question,
            options: parsed.value.options,
            allow_free_text: parsed.value.allow_free_text,
          })
          active.messages.push(
            ...suspendedToolResults(response.toolCalls, tcIndex, tc.id, `等待用户回答「${parsed.value.question}」，回答后将自动继续。`),
          )
          await suspendTurn(turnId, sessionId, active, 'ask', { callId: tc.id, ...parsed.value })
          return
        }

        if (tc.name === 'propose_changes') {
          const current = await currentVersionOf(await sessionRow(sessionId))
          const preview = buildProposalPreview(current, args)
          await appendWorkspaceEvent(turnId, sessionId, 'tool_started', { callId: tc.id, name: tc.name, title, brief: toolBriefOf(tc.name, args) })
          if (!preview.ok) {
            active.steps += 1
            active.messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(fail('invalid_proposal', preview.message)) })
            await appendWorkspaceEvent(turnId, sessionId, 'tool_finished', { callId: tc.id, name: tc.name, title, ok: false, error: preview.message })
            continue
          }
          await appendWorkspaceEvent(turnId, sessionId, 'changes_proposed', {
            callId: tc.id,
            reason: preview.value.reason,
            targets: preview.value.targets,
            notes: preview.value.notes,
          })
          active.messages.push(
            ...suspendedToolResults(response.toolCalls, tcIndex, tc.id, '等待用户确认这次改动，确认后将自动继续。'),
          )
          await suspendTurn(turnId, sessionId, active, 'approval', { callId: tc.id, ...preview.value })
          return
        }

        const blockedBeforeTool = await budgetBlockMessage(projectId)
        if (blockedBeforeTool) {
          await failTurn(turnId, sessionId, `预算阻断（工具「${title}」执行前）：${blockedBeforeTool}`)
          return
        }
        await appendWorkspaceEvent(turnId, sessionId, 'tool_started', { callId: tc.id, name: tc.name, title, brief: toolBriefOf(tc.name, args) })
        let result: AgentToolResult
        try {
          if (tc.name === 'present_result') {
            result = await presentResultAction(turn, session, active, args)
          } else if (tc.name === 'list_versions') {
            result = await listVersionsAction(sessionId)
          } else if (tc.name === 'get_version') {
            result = await getVersionAction(session, args)
          } else if (deps.executeTool) {
            result = await deps.executeTool(turn, tc.name, args, tc.id)
          } else {
            const run = await ensureRun(turn, session, active)
            result = await executeAgentTool({ run, template: agentLoopSpec, toolCallId: tc.id }, tc.name, tc.arguments)
          }
        } catch (error) {
          if (error instanceof BudgetBlockedError) {
            await failTurn(turnId, sessionId, `预算阻断（工具「${title}」执行前）：${error.message}`)
            return
          }
          result = { ok: false, error: { code: 'tool_failed', message: errMsg(error) }, step_attribution: 'unknown' }
        }
        active.steps += 1
        active.messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(result) })
        if (result.ok === true) {
          for (const id of assetIdsFromResult(result as unknown as Record<string, unknown>)) {
            if (!active.knownAssetIds.includes(id)) active.knownAssetIds.push(id)
          }
          const produced = assetIdsFromResult(result as unknown as Record<string, unknown>)
          await appendWorkspaceEvent(turnId, sessionId, 'tool_finished', {
            callId: tc.id,
            name: tc.name,
            title,
            ok: true,
            brief: toolBriefOf(tc.name, args),
            ...(produced.length ? { asset_ids: produced } : {}),
          })
        } else {
          await appendWorkspaceEvent(turnId, sessionId, 'tool_finished', {
            callId: tc.id,
            name: tc.name,
            title,
            ok: false,
            error: result.error?.message ?? '工具执行失败',
          })
        }
      }
      await db.update(creationTurns).set({ loopState: JSON.stringify(active), updatedAt: Date.now() }).where(eq(creationTurns.id, turnId))
      if (active.presented) {
        await completeTurn(turnId, sessionId, active.presentedSummary ?? '已交付新版本')
        return
      }
    }
  } catch (error) {
    if (sessionId) {
      await failTurn(turnId, sessionId, errMsg(error))
    } else {
      log.error(`turn ${turnId} 循环异常（会话未知）`, error)
    }
  }
}

// ---------- 工作区专用工具执行体 ----------


/** 启动期收口进程重启前遗留在 queued/running 的轮次；waiting_user 保留（挂起状态可继续回答） */
export async function recoverWorkspaceTurns(): Promise<number> {
  const stale = await db.select().from(creationTurns).where(inArray(creationTurns.status, ['queued', 'running']))
  let count = 0
  for (const turn of stale) {
    const changed = await finalizeTurn(turn.id, turn.sessionId, {
      status: 'failed',
      error: '服务重启导致本轮中断，请重新发送',
    })
    if (changed) {
      await appendWorkspaceEvent(turn.id, turn.sessionId, 'error', { message: '服务重启导致本轮中断，请重新发送' })
      await appendWorkspaceEvent(turn.id, turn.sessionId, 'turn_finished', { status: 'failed', error: '服务重启导致本轮中断，请重新发送' })
      count += 1
    }
  }
  return count
}
