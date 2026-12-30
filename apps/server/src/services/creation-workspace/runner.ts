/**
 * 对话工作区后台循环执行器：一轮用户消息 = 一条后台执行的 Agent 循环。
 *
 * 循环状态快照（messages / rounds / steps / knownAssetIds / runId / presented）在每次模型响应与
 * 每个工具结果之后都写回 creation_turns.loop_state，进程中断后可从断点续跑同一条消息链：
 * 缺少回执的 tool_call 用同一 callId 重放，步骤幂等键含 callId，已完成步骤只复放产物、不重复计费。
 */
import { and, asc, eq, inArray, ne } from 'drizzle-orm'
import { db } from '../../db'
import {
  creationSessions,
  creationTurns,
  pipelineRuns,
  pipelineSteps,
  type CreationSession,
  type CreationTurn,
  type PipelineRun,
} from '../../db/schema'
import { createLogger } from '../../logger'
import { CreationError } from '../creation-chat/contract'
import { creationWrite, sessionRow } from '../creation-chat/store'
import { requiredEndpoint } from '../creation-chat/preflight'
import { assertBudgetAllows, BudgetBlockedError } from '../budget'
import { recordLlmUsage } from '../usage'
import { AGENT_TOOL_SCHEMAS } from '../creation-chat/agent-tool-schemas'
import { agentLoopSpec, executeAgentTool, type AgentToolResult } from '../creation-chat/agent-tools'
import { createAgentLoopRunRow, findFinalVideoAssetOfRuns } from '../creation-chat/agent-loop'
import {
  chatWithToolsStream,
  type ToolChannelEndpoint,
  type ToolChannelResponse,
} from '../creation-chat/agent-tool-channel'
import { appendWorkspaceEvent, emitWorkspaceDelta } from './events'
import { buildTurnMessages, expandMessageImages } from './context'
import { executeTemplateTool, isTemplateToolName, waitTemplateRunOutcome } from './template-runs'
import { WORKSPACE_MAX_STEPS, WORKSPACE_RUNTIME_VERSION, type TurnStatus } from './contract'
import {
  WORKSPACE_TOOL_SCHEMAS,
  buildProposalPreview,
  parseAskUserArgs,
  suspendedToolResults,
  toolBriefOf,
  workspaceToolTitle,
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
const TERMINAL: readonly TurnStatus[] = ['completed', 'completed_awaiting_delivery', 'failed', 'cancelled']
const RESTART_INTERRUPTED = '服务重启导致本轮中断，可点击「恢复」或发送「继续」从断点续跑'

/** 循环状态快照：挂起续跑与诊断用；knownAssetIds 含当前版本资产，交付防伪据此判定 */
export interface LoopState extends ActionResultState {
  messages: Record<string, unknown>[]
  rounds: number
  steps: number
  /** 模板运行停在人工审阅闸、挂起等用户答复期间：同一工具调用的回执待闸门续跑后回填 */
  awaitingGate?: {
    callId: string
    runId: number
    toolName: string
    brief: string
    /** 用户在审阅卡上的决定（批准/驳回与附言）：回填回执时随 gate_decision 一并交给模型 */
    decision?: { approved: boolean; note?: string }
    /** 发起运行时被模板丢弃的未声明输入键：挂起分支不把当次回执交给模型，不随状态存住，回填后模型就永远不知道自己哪些要求没被采纳 */
    ignoredKeys?: string[]
  }
  /** 挂起等回答期间用户又发来的话：先攒在本轮状态上，续跑时补成一条用户消息（不丢掉用户说过的内容） */
  pendingNotes?: string[]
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

export const cancelled = new Set<number>()
export const aborts = new Map<number, AbortController>()
export const activeDone = new Map<number, Promise<void>>()

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function turnRow(turnId: number): Promise<CreationTurn | null> {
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

async function completeTurn(turnId: number, sessionId: number, summary: string): Promise<void> {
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

export async function settleCancelled(turnId: number, sessionId: number): Promise<void> {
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

/** 循环状态快照落库：模型响应后与每个工具结果后各写一次，供进程中断后从断点续跑同一消息链 */
async function saveLoopState(turnId: number, state: LoopState): Promise<void> {
  await db.update(creationTurns).set({ loopState: JSON.stringify(state), updatedAt: Date.now() }).where(eq(creationTurns.id, turnId))
}

async function suspendTurn(
  turnId: number,
  sessionId: number,
  state: LoopState,
  kind: 'ask' | 'approval' | 'gate',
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

/** 取消生效判定：内存标记或落库终态为 cancelled 都算（取消请求总是先把轮次收口为 cancelled） */
async function stopIfCancelled(turnId: number, sessionId: number): Promise<boolean> {
  if (!cancelled.has(turnId)) {
    const row = await turnRow(turnId)
    if (row?.status !== 'cancelled') return false
  }
  await settleCancelled(turnId, sessionId)
  return true
}

export function launchTurnLoop(turnId: number, deps: WorkspaceTurnDeps = {}): Promise<void> {
  const existing = activeDone.get(turnId)
  if (existing) return existing
  const run = continueLoop(turnId, deps)
  activeDone.set(turnId, run)
  void run
    .finally(() => {
      if (activeDone.get(turnId) === run) activeDone.delete(turnId)
    })
    .catch(() => {})
  return run
}

export async function runWorkspaceTurn(turnId: number, deps: WorkspaceTurnDeps = {}): Promise<void> {
  await launchTurnLoop(turnId, deps)
}

interface ToolCallShape {
  id: string
  name: string
  arguments: string
}

interface ToolRunContext {
  turn: CreationTurn
  session: CreationSession
  state: LoopState
  sessionId: number
  projectId: number
  deps: WorkspaceTurnDeps
  toolCalls: ToolCallShape[]
}

type ToolRunOutcome =
  | { kind: 'continue' }
  | { kind: 'suspended' }
  | { kind: 'failed'; message: string }

/** 执行一枚工具调用并追加回执：主循环与中断重放共用同一入口，事件与循环状态落库保持一致 */
async function runToolCall(ctx: ToolRunContext, tc: ToolCallShape, tcIndex: number): Promise<ToolRunOutcome> {
  const { turn, session, state: active, sessionId, projectId, deps } = ctx
  const turnId = turn.id
  const args = parseToolArgs(tc.arguments)
  const title = workspaceToolTitle(tc.name)

  if (tc.name === 'ask_user') {
    await appendWorkspaceEvent(turnId, sessionId, 'tool_started', { callId: tc.id, name: tc.name, title, brief: toolBriefOf(tc.name, args) })
    const parsed = parseAskUserArgs(args)
    if (!parsed.ok) {
      active.steps += 1
      active.messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(fail('bad_arguments', parsed.message)) })
      await appendWorkspaceEvent(turnId, sessionId, 'tool_finished', { callId: tc.id, name: tc.name, title, ok: false, error: parsed.message })
      await saveLoopState(turnId, active)
      return { kind: 'continue' }
    }
    await appendWorkspaceEvent(turnId, sessionId, 'ask_user', {
      callId: tc.id,
      question: parsed.value.question,
      options: parsed.value.options,
      allow_free_text: parsed.value.allow_free_text,
    })
    active.messages.push(
      ...suspendedToolResults(ctx.toolCalls, tcIndex, tc.id, `等待用户回答「${parsed.value.question}」，回答后将自动继续。`),
    )
    await suspendTurn(turnId, sessionId, active, 'ask', { callId: tc.id, ...parsed.value })
    return { kind: 'suspended' }
  }

  if (tc.name === 'propose_changes') {
    const current = await currentVersionOf(await sessionRow(sessionId))
    const preview = buildProposalPreview(current, args)
    await appendWorkspaceEvent(turnId, sessionId, 'tool_started', { callId: tc.id, name: tc.name, title, brief: toolBriefOf(tc.name, args) })
    if (!preview.ok) {
      active.steps += 1
      active.messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(fail('invalid_proposal', preview.message)) })
      await appendWorkspaceEvent(turnId, sessionId, 'tool_finished', { callId: tc.id, name: tc.name, title, ok: false, error: preview.message })
      await saveLoopState(turnId, active)
      return { kind: 'continue' }
    }
    await appendWorkspaceEvent(turnId, sessionId, 'changes_proposed', {
      callId: tc.id,
      reason: preview.value.reason,
      targets: preview.value.targets,
      notes: preview.value.notes,
    })
    active.messages.push(
      ...suspendedToolResults(ctx.toolCalls, tcIndex, tc.id, '等待用户确认这次改动，确认后将自动继续。'),
    )
    await suspendTurn(turnId, sessionId, active, 'approval', { callId: tc.id, ...preview.value })
    return { kind: 'suspended' }
  }

  const blockedBeforeTool = await budgetBlockMessage(projectId)
  if (blockedBeforeTool) return { kind: 'failed', message: `预算阻断（工具「${title}」执行前）：${blockedBeforeTool}` }
  await appendWorkspaceEvent(turnId, sessionId, 'tool_started', { callId: tc.id, name: tc.name, title, brief: toolBriefOf(tc.name, args) })
  let result: AgentToolResult
  try {
    if (tc.name === 'present_result') {
      result = await presentResultAction(turn, session, active, args)
    } else if (tc.name === 'list_versions') {
      result = await listVersionsAction(sessionId)
    } else if (tc.name === 'get_version') {
      result = await getVersionAction(session, args)
    } else if (isTemplateToolName(tc.name)) {
      result = await executeTemplateTool({ session, isCancelled: () => cancelled.has(turnId), agentRunId: active.runId ?? undefined, callId: tc.id }, tc.name, args)
    } else if (deps.executeTool) {
      result = await deps.executeTool(turn, tc.name, args, tc.id)
    } else {
      const run = await ensureRun(turn, session, active)
      result = await executeAgentTool({ run, template: agentLoopSpec, toolCallId: tc.id }, tc.name, tc.arguments)
    }
  } catch (error) {
    if (error instanceof BudgetBlockedError) {
      return { kind: 'failed', message: `预算阻断（工具「${title}」执行前）：${error.message}` }
    }
    result = { ok: false, error: { code: 'tool_failed', message: errMsg(error) }, step_attribution: 'unknown' }
  }
  // 模板运行停在人工审阅闸：不把闸门回执交给模型，而是挂起本轮挂审阅卡等用户决定
  if (result.ok === true && result.status === 'waiting_input') {
    const gate = gateOfResult(result as unknown as Record<string, unknown>)
    if (gate) {
      const payload = gatePendingPayload(tc.id, gate)
      await appendWorkspaceEvent(turnId, sessionId, 'gate_waiting', payload)
      const carried = ((result as unknown as Record<string, unknown>)['ignored_keys'] ?? []) as unknown[]
      active.awaitingGate = { callId: tc.id, runId: gate.runId, toolName: tc.name, brief: toolBriefOf(tc.name, args), ...(carried.length ? { ignoredKeys: carried.map(String) } : {}) }
      active.messages.push(...suspendedToolResults(ctx.toolCalls, tcIndex, tc.id, '模板运行停在人工审阅闸，等待用户在审阅卡上批准或驳回。'))
      await suspendTurn(turnId, sessionId, active, 'gate', payload)
      return { kind: 'suspended' }
    }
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
      ...(typeof result.run_id === 'number' ? { run_id: result.run_id } : {}),
      ...(produced.length ? { asset_ids: produced } : {}),
    })
  } else {
    await appendWorkspaceEvent(turnId, sessionId, 'tool_finished', {
      callId: tc.id,
      name: tc.name,
      title,
      ok: false,
      brief: toolBriefOf(tc.name, args),
      error: result.error?.message ?? '工具执行失败',
    })
  }
  await saveLoopState(turnId, active)
  return { kind: 'continue' }
}

interface DanglingToolCalls {
  toolCalls: ToolCallShape[]
  missing: Array<ToolCallShape & { index: number }>
}

/** 找出消息链末尾尚未拿到回执的 tool_call：进程崩在工具执行中途时会留下这种半开回合 */
function danglingToolCalls(messages: Record<string, unknown>[]): DanglingToolCalls | null {
  let lastAssistant = -1
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!
    if (message.role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
      lastAssistant = i
      break
    }
  }
  if (lastAssistant < 0) return null
  const rawCalls = messages[lastAssistant]!.tool_calls as Array<{ id?: unknown; function?: { name?: unknown; arguments?: unknown } }>
  const toolCalls: ToolCallShape[] = rawCalls
    .map((tc) => ({
      id: String(tc?.id ?? ''),
      name: String(tc?.function?.name ?? ''),
      arguments: typeof tc?.function?.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc?.function?.arguments ?? {}),
    }))
    .filter((c) => c.id && c.name)
  if (!toolCalls.length) return null
  const answered = new Set<string>()
  for (let i = lastAssistant + 1; i < messages.length; i += 1) {
    const message = messages[i]!
    if (message.role === 'tool') answered.add(String(message.tool_call_id ?? ''))
  }
  const missing = toolCalls.map((call, index) => ({ ...call, index })).filter((call) => !answered.has(call.id))
  return missing.length ? { toolCalls, missing } : null
}

/** 工具回执里的人工审阅闸信息（run_template / wait_run 停在 waiting_input 时携带） */
function gateOfResult(result: Record<string, unknown>): { runId: number; stepKey: string; title: string; message: string; previewAssetIds: number[] } | null {
  const runId = Number(result['run_id'])
  const gate = result['gate'] as { step_key?: unknown; title?: unknown; message?: unknown; preview_asset_ids?: unknown } | undefined
  if (!Number.isInteger(runId) || runId <= 0 || !gate || typeof gate !== 'object') return null
  const stepKey = typeof gate.step_key === 'string' ? gate.step_key : ''
  if (!stepKey) return null
  const preview = Array.isArray(gate.preview_asset_ids) ? gate.preview_asset_ids : []
  return {
    runId,
    stepKey,
    title: typeof gate.title === 'string' ? gate.title : '',
    message: typeof gate.message === 'string' && gate.message ? gate.message : '请审阅',
    previewAssetIds: preview.map(Number).filter((n) => Number.isInteger(n) && n > 0),
  }
}

function gatePendingPayload(
  callId: string,
  gate: { runId: number; stepKey: string; title: string; message: string; previewAssetIds: number[] },
): Record<string, unknown> {
  return { callId, runId: gate.runId, stepKey: gate.stepKey, title: gate.title, message: gate.message, previewAssetIds: gate.previewAssetIds }
}

function toolFinishedEventOf(gate: { callId: string; runId: number; toolName: string; brief: string }, payload: Record<string, unknown>): Record<string, unknown> {
  const ok = payload['ok'] === true
  const produced = assetIdsFromResult(payload)
  const err = payload['error'] as { message?: unknown } | undefined
  return {
    callId: gate.callId,
    name: gate.toolName,
    title: workspaceToolTitle(gate.toolName),
    ok,
    brief: gate.brief,
    ...(typeof payload['run_id'] === 'number' ? { run_id: payload['run_id'] } : {}),
    ...(produced.length ? { asset_ids: produced } : {}),
    ...(ok ? {} : { error: String(err?.message ?? '模板运行失败') }),
  }
}

/** 审阅卡答复后：等模板运行从闸门续跑到下一个稳定点，回填工具回执（再停闸门则重新挂卡） */
async function settleAwaitingGate(turn: CreationTurn, session: CreationSession, state: LoopState, sessionId: number): Promise<'continue' | 'suspended' | 'cancelled'> {
  const gate = state.awaitingGate!
  const outcome = await waitTemplateRunOutcome({ session, isCancelled: () => cancelled.has(turn.id) }, gate.runId)
  if (outcome.stoppedByCancel) return 'cancelled'
  const described = outcome.described
  if (described && described['status'] === 'waiting_input') {
    const next = gateOfResult(described)
    if (next) {
      const payload = gatePendingPayload(gate.callId, next)
      await appendWorkspaceEvent(turn.id, sessionId, 'gate_waiting', payload)
      await suspendTurn(turn.id, sessionId, state, 'gate', payload)
      return 'suspended'
    }
  }
  const payload = described ?? { ok: false, error: { code: 'run_not_found', message: `模板运行 #${gate.runId} 已不存在` }, step_attribution: 'unknown' }
  // 用户在审阅卡上的决定随回执交给模型：否则「驳回意见/批准附话」只进引擎、不进消息链，模型无从知道
  const receipt = {
    ...payload,
    ...(gate.decision ? { gate_decision: gate.decision } : {}),
    ...(gate.ignoredKeys?.length ? { ignored_keys: gate.ignoredKeys } : {}),
  }
  // 闸门续跑后的产物编号进本轮白名单：挂起分支在白名单累加之前就 return 了，
  // 不补上的话模型拿回执里真实产出的编号去交付会被判成编造（invalid_delivery）
  if (payload['ok'] === true) {
    for (const id of assetIdsFromResult(receipt)) {
      if (!state.knownAssetIds.includes(id)) state.knownAssetIds.push(id)
    }
  }
  const content = JSON.stringify(receipt)
  state.messages = state.messages.map((message) =>
    message.role === 'tool' && String(message.tool_call_id ?? '') === gate.callId
      ? { ...message, role: 'tool', tool_call_id: gate.callId, content }
      : message,
  )
  delete state.awaitingGate
  await appendWorkspaceEvent(turn.id, sessionId, 'tool_finished', toolFinishedEventOf(gate, payload))
  await saveLoopState(turn.id, state)
  return 'continue'
}

export async function continueLoop(turnId: number, deps: WorkspaceTurnDeps): Promise<void> {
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
    // 图片占位 → 缩放 data URI 的本轮缓存（loop_state 里只存占位，真正发请求前才展开）
    const imageUriCache = new Map<number, string>()
    // 模型请求前先落 run 行：首轮尚未触发工具调用时的 token 也必须能归属到本轮 run，而不是落到项目级空归属。
    await ensureRun(turn, session, active)
    await saveLoopState(turnId, active)

    // 审阅卡答复后从闸门续跑：等模板运行到下一个稳定点并回填工具回执（再停闸门则重新挂卡）
    if (active.awaitingGate) {
      if (await stopIfCancelled(turnId, sessionId)) return
      const resumed = await settleAwaitingGate(turn, session, active, sessionId)
      if (resumed === 'suspended') return
      if (resumed === 'cancelled') {
        await settleCancelled(turnId, sessionId)
        return
      }
    }

    // 中断续跑：消息链末尾缺回执的 tool_call 用同一 callId 重放，已完成步骤只复放产物、不重复计费。
    const dangling = danglingToolCalls(active.messages)
    if (dangling) {
      const turnNow = (await turnRow(turnId)) ?? turn
      for (const call of dangling.missing) {
        if (await stopIfCancelled(turnId, sessionId)) return
        if (active.steps >= WORKSPACE_MAX_STEPS) {
          await failTurn(turnId, sessionId, `已达到单轮步数上限（${WORKSPACE_MAX_STEPS} 步），本轮中止`)
          return
        }
        const outcome = await runToolCall(
          { turn: turnNow, session, state: active, sessionId, projectId, deps, toolCalls: dangling.toolCalls },
          call,
          call.index,
        )
        if (outcome.kind === 'failed') {
          await failTurn(turnId, sessionId, outcome.message)
          return
        }
        if (outcome.kind === 'suspended') return
      }
    }
    // 挂起期用户补的话在此进链：要等工具回执全部落定之后再追加——
    // 把用户消息插在「带 tool_calls 的 assistant」与它对应的 tool 回执之间，通道会判成非法消息序列拒掉整个请求。
    if (active.pendingNotes?.length) {
      const notes = active.pendingNotes
      active.pendingNotes = []
      active.messages.push({ role: 'user', content: `（用户在你等他处理卡片期间又说了这些）\n${notes.map((note) => `- ${note}`).join('\n')}` })
      await saveLoopState(turnId, active)
    }
    if (active.presented) {
      await completeTurn(turnId, sessionId, active.presentedSummary ?? '已交付新版本')
      return
    }

    while (true) {
      if (await stopIfCancelled(turnId, sessionId)) return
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
          await expandMessageImages(active.messages, projectId, imageUriCache),
          { tools: ALL_TOOL_SCHEMAS, toolChoice: 'auto', temperature: 0.4, maxTokens: 64000, timeoutMs: 600_000 },
          (delta) => emitWorkspaceDelta(sessionId, turnId, delta),
          abort.signal,
        )
      } catch (error) {
        if (await stopIfCancelled(turnId, sessionId)) return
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
        // thinking 模式供应商要求下一轮把本轮推理内容原样带回，丢了会被 400 拒绝
        ...(typeof response.reasoningContent === 'string' ? { reasoning_content: response.reasoningContent } : {}),
        tool_calls: response.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: tc.arguments },
        })),
      })
      await saveLoopState(turnId, active)
      const toolCalls: ToolCallShape[] = response.toolCalls.map((tc) => ({ id: tc.id, name: tc.name, arguments: tc.arguments }))
      for (let tcIndex = 0; tcIndex < toolCalls.length; tcIndex += 1) {
        const tc = toolCalls[tcIndex]!
        if (await stopIfCancelled(turnId, sessionId)) return
        if (active.steps >= WORKSPACE_MAX_STEPS) {
          await failTurn(turnId, sessionId, `已达到单轮步数上限（${WORKSPACE_MAX_STEPS} 步），本轮中止`)
          return
        }
        const outcome = await runToolCall({ turn, session, state: active, sessionId, projectId, deps, toolCalls }, tc, tcIndex)
        if (outcome.kind === 'failed') {
          await failTurn(turnId, sessionId, outcome.message)
          return
        }
        if (outcome.kind === 'suspended') return
      }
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
