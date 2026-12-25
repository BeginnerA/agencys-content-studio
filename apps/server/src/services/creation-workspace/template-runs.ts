/**
 * 工作区的模板执行通道：把「按模板目录里的现成模板制作」接进对话循环。
 *
 * 与生成式工具（preflight / generate_* / compose）并列，但执行体是真正的模板运行：
 * 经建 run 咽喉固化模板快照（声线闸、链路预检同一口径）→ pipeline 引擎执行 →
 * 产物与步骤归属都落在这条 run 上，审阅闸、重跑、审计沿用专业端同一套记录。
 * 本模块只做三件事：校验并启动（run_template）、等待结果或审阅闸（wait_run）、
 * 把用户在审阅闸上的决定交给引擎（review_run）。
 *
 * 等待语义：三枚工具都只在运行到达「稳定点」（completed/failed/cancelled/waiting_input）
 * 或等待超时后才返回。引擎执行期间对话循环停在这里只做只读轮询，不与引擎的异步写事务交错——
 * 本地 sqlite 驱动的忙等是同步阻塞的，两边同时持有/争用写事务会把事件循环冻住直到 busy 超时。
 */
import { and, asc, eq, inArray, ne } from 'drizzle-orm'
import { db } from '../../db'
import { creationSessions, pipelineRuns, pipelineSteps, projects, type CreationSession, type PipelineRun } from '../../db/schema'
import { engine } from '../../pipeline/engine'
import { AGENT_LOOP_KIND } from '../../pipeline/agent-loop-kind'
import { loadTemplate, templateForRun } from '../../pipeline/loader'
import { assertProjectAssets, interpolate } from '../../pipeline/refs'
import type { Template } from '../../pipeline/types'
import { createLogger } from '../../logger'
import { ContinuityError } from '../continuity/contract'
import { buildTemplateCatalog } from '../creation-chat/agent/template-catalog'
import { creationWrite, sessionRow } from '../creation-chat/store'
import { InvalidRunInputError, createRunRow } from '../run-create'
import type { AgentToolResult } from '../creation-chat/agent-tools'
import { stepDisplayTitle } from '../creation-chat/agent-tool-schemas'
import { fail } from './workspace-actions'

const log = createLogger('creation-workspace:template-runs')

const TERMINAL_STATUSES: readonly string[] = ['completed', 'failed', 'cancelled']
const ACTIVE_STATUSES = ['queued', 'running', 'waiting_input'] as const
/** 工具调用内默认等待上限：到点仍未稳定就交回模型，由模型再调 wait_run 继续等 */
const DEFAULT_WAIT_SECONDS = 300
const MAX_WAIT_SECONDS = 600
const DEFAULT_POLL_MS = 250

export interface TemplateRunContext {
  session: Pick<CreationSession, 'id' | 'projectId'>
  /** 本轮已取消（用户点了取消）：等待途中据此提前返回；在途模板运行由取消入口统一中止 */
  isCancelled: () => boolean
  /** 等待轮询间隔（探针可调小）；缺省 250ms */
  pollMs?: number
}

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function positiveInt(value: unknown): number | null {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : null
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function outputAssetIds(output: string | null): number[] {
  const doc = parseJsonObject(output)
  const raw = Array.isArray(doc['asset_ids']) ? doc['asset_ids'] : []
  return raw.map(Number).filter((n) => Number.isInteger(n) && n > 0)
}

async function readRunRow(runId: number): Promise<PipelineRun | null> {
  const [row] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId)).limit(1)
  return row ?? null
}

function safeTemplateOf(run: PipelineRun): Template | null {
  try {
    return templateForRun(run)
  } catch (error) {
    log.warn(`run #${run.id} 模板快照不可读：${errMsg(error)}`)
    return null
  }
}

function gateMessageOf(template: Template | null, stepKey: string, runInput: Record<string, unknown>): { title: string; message: string } {
  const def = template?.steps.find((s) => s.key === stepKey)
  const title = def?.title ?? stepDisplayTitle(null, stepKey)
  const raw = def?.gate?.message ?? '请审阅'
  try {
    return { title, message: interpolate(raw, runInput) }
  } catch {
    return { title, message: raw }
  }
}

function isStableStatus(status: string): boolean {
  return TERMINAL_STATUSES.includes(status) || status === 'waiting_input'
}

/**
 * 等到运行到达稳定点或超时；用户取消本轮时提前返回（stoppedByCancel）。
 * 轮询只读，不写库——引擎自己在写，这里不能在等待窗口里开事务。
 */
async function waitUntilStable(
  ctx: TemplateRunContext,
  runId: number,
  timeoutSeconds: number,
): Promise<{ row: PipelineRun | null; stoppedByCancel: boolean }> {
  const pollMs = ctx.pollMs ?? DEFAULT_POLL_MS
  const deadline = Date.now() + timeoutSeconds * 1000
  let row = await readRunRow(runId)
  while (row && !isStableStatus(row.status)) {
    if (ctx.isCancelled()) return { row, stoppedByCancel: true }
    if (Date.now() >= deadline) break
    await sleep(pollMs)
    row = (await readRunRow(runId)) ?? row
  }
  return { row, stoppedByCancel: false }
}

/** 把一条模板运行的当前状态翻译成给模型看的回执（含产物编号、步骤进展、审阅闸或失败原因） */
async function describeRun(row: PipelineRun): Promise<Record<string, unknown>> {
  const steps = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, row.id)).orderBy(asc(pipelineSteps.seq))
  const template = safeTemplateOf(row)
  const assetIds: number[] = []
  const stepViews = steps.map((step) => {
    const def = template?.steps.find((d) => d.key === step.stepKey)
    const ids = outputAssetIds(step.output)
    for (const id of ids) if (!assetIds.includes(id)) assetIds.push(id)
    return {
      key: step.stepKey,
      title: def?.title ?? stepDisplayTitle(null, step.stepKey),
      status: step.status,
      ...(ids.length ? { asset_ids: ids } : {}),
      ...(step.error ? { error: step.error } : {}),
    }
  })
  const base = {
    run_id: row.id,
    template_key: row.templateKey,
    template_name: template?.name ?? row.templateKey,
    steps: stepViews,
  }
  if (row.status === 'completed') {
    return { ok: true, ...base, status: 'completed', asset_ids: assetIds, message: `模板运行 #${row.id} 已完成` }
  }
  if (row.status === 'failed' || row.status === 'cancelled') {
    const what = row.status === 'failed' ? '失败' : '已取消'
    return {
      ok: false,
      ...base,
      status: row.status,
      asset_ids: assetIds,
      error: { code: row.status === 'failed' ? 'run_failed' : 'run_cancelled', message: `模板运行 #${row.id} ${what}：${row.error ?? '（无错误信息）'}` },
      step_attribution: 'created',
    }
  }
  if (row.status === 'waiting_input') {
    const waiting = steps.find((step) => step.status === 'waiting_input')
    if (!waiting) {
      return { ok: true, ...base, status: 'waiting_input', asset_ids: assetIds, hint: '运行停在等待人工处理的步骤，请先向用户说明并确认后再继续。' }
    }
    const gate = gateMessageOf(template, waiting.stepKey, parseJsonObject(row.input))
    return {
      ok: true,
      ...base,
      status: 'waiting_input',
      asset_ids: assetIds,
      gate: {
        step_key: waiting.stepKey,
        title: gate.title,
        message: gate.message,
        preview_asset_ids: outputAssetIds(waiting.output),
      },
      hint: '运行停在人工审阅闸：先向用户说明并请用户明确表态（ask_user），用户同意后调用 review_run(decision="approve")，不同意或要修改则 review_run(decision="reject", note=...)；用户未明确同意前不得自行批准。',
    }
  }
  return {
    ok: true,
    ...base,
    status: row.status,
    asset_ids: assetIds,
    hint: '运行仍在进行：继续调用 wait_run(run_id) 等待，不要直接结束本轮。',
  }
}

function cancelledResult(runId: number): AgentToolResult {
  return fail('cancelled', `本轮已取消：已停止等待模板运行 #${runId}（在途运行随本轮取消一并中止）`)
}

/** 启动一条模板运行：建 run、挂回会话、起跑，并等到稳定点（完成/失败/审阅闸）或等待超时 */
export async function runTemplateAction(ctx: TemplateRunContext, args: Record<string, unknown>): Promise<AgentToolResult> {
  const templateKey = typeof args['template_key'] === 'string' ? args['template_key'].trim() : ''
  if (!templateKey) return fail('bad_arguments', 'template_key 必须是非空字符串')
  const catalog = buildTemplateCatalog()
  const entry = catalog.find((item) => item.key === templateKey)
  if (!entry) {
    const keys = catalog.map((item) => item.key).join(' / ')
    return fail('template_not_found', `模板「${templateKey}」不在可调度模板目录中${keys ? `；可选：${keys}` : '（当前没有可用模板）'}`)
  }
  const rawInput = args['input']
  if (rawInput !== undefined && rawInput !== null && (typeof rawInput !== 'object' || Array.isArray(rawInput))) {
    return fail('bad_arguments', 'input 需为对象：键为模板声明的输入键')
  }
  const input: Record<string, unknown> = { ...((rawInput ?? {}) as Record<string, unknown>) }
  const template = loadTemplate(templateKey)
  for (const def of template.inputs) {
    if (def.kind !== 'files') continue
    const value = input[def.key]
    if (value === undefined || value === null || value === '') continue
    const ids = Array.isArray(value) ? value : [value]
    try {
      await assertProjectAssets(ctx.session.projectId, ids, `input.${def.key}`)
    } catch (error) {
      return fail('bad_asset', errMsg(error))
    }
  }
  // 同一项目已有在途模板运行时拒绝再开一条：避免模型重复启动把同一次制作打两遍费
  const inFlight = await db
    .select({ id: pipelineRuns.id, templateKey: pipelineRuns.templateKey, status: pipelineRuns.status })
    .from(pipelineRuns)
    .where(and(eq(pipelineRuns.projectId, ctx.session.projectId), ne(pipelineRuns.templateKey, AGENT_LOOP_KIND), inArray(pipelineRuns.status, [...ACTIVE_STATUSES])))
    .limit(1)
  if (inFlight[0]) {
    return fail('run_in_flight', `已有模板运行 #${inFlight[0].id}（${inFlight[0].templateKey}，${inFlight[0].status}）在进行中，请先用 wait_run 等待或 review_run 处理它，不要重复启动`)
  }
  let run: PipelineRun
  try {
    run = await createRunRow({ projectId: ctx.session.projectId, templateKey, input })
  } catch (error) {
    if (error instanceof InvalidRunInputError) return fail(error.code, error.message)
    if (error instanceof ContinuityError) return fail(error.code, error.message)
    throw error
  }
  // 挂回本会话：会话的当前制作运行指向这条模板 run（运行详情可反查会话，删除守卫按会话/轮次名下 run 活性拦截）；
  // 同时把项目模板键回写为真实跑过的模板（建影子项目时的默认键只是占位，项目页/专业端默认模板要以真跑过的为准）
  await creationWrite(async () => {
    const now = Date.now()
    await db.update(creationSessions).set({ runId: run.id, updatedAt: now }).where(eq(creationSessions.id, ctx.session.id))
    await db.update(projects).set({ templateKey, updatedAt: now }).where(eq(projects.id, ctx.session.projectId))
  })
  engine.startRun(run.id)
  const waited = await waitUntilStable(ctx, run.id, DEFAULT_WAIT_SECONDS)
  if (waited.stoppedByCancel) return cancelledResult(run.id)
  if (!waited.row) return fail('run_not_found', `模板运行 #${run.id} 在等待期间已不存在`)
  return (await describeRun(waited.row)) as unknown as AgentToolResult
}

/** 等待已有模板运行推进：阻塞到稳定点、审阅闸或等待超时后把当前状态与产物编号交回模型 */
export async function waitRunAction(ctx: TemplateRunContext, args: Record<string, unknown>): Promise<AgentToolResult> {
  const runId = positiveInt(args['run_id'])
  if (!runId) return fail('bad_arguments', 'run_id 必须为正整数')
  const row = await readRunRow(runId)
  if (!row || row.projectId !== ctx.session.projectId) return fail('run_not_found', `运行 #${runId} 不存在或不属于本项目`)
  if (row.templateKey === AGENT_LOOP_KIND) return fail('bad_run', 'run_id 需取自 run_template 的返回，不能是对话自身的运行编号')
  const rawTimeout = Number(args['timeout_seconds'])
  const timeoutSeconds = Number.isFinite(rawTimeout) && rawTimeout > 0 ? Math.min(Math.floor(rawTimeout), MAX_WAIT_SECONDS) : DEFAULT_WAIT_SECONDS
  const waited = await waitUntilStable(ctx, runId, timeoutSeconds)
  if (waited.stoppedByCancel) return cancelledResult(runId)
  if (!waited.row) return fail('run_not_found', `运行 #${runId} 在等待期间已不存在`)
  return (await describeRun(waited.row)) as unknown as AgentToolResult
}

/** 在人工审阅闸上替用户落决定（approve 继续/交付；reject 驳回，重做或停止取决于模板），并等到下一个稳定点 */
export async function reviewRunAction(ctx: TemplateRunContext, args: Record<string, unknown>): Promise<AgentToolResult> {
  const runId = positiveInt(args['run_id'])
  if (!runId) return fail('bad_arguments', 'run_id 必须为正整数')
  const decision = args['decision'] === 'approve' || args['decision'] === 'reject' ? args['decision'] : null
  if (!decision) return fail('bad_arguments', 'decision 只支持 approve | reject')
  const note = typeof args['note'] === 'string' ? args['note'].trim().slice(0, 500) : ''
  const row = await readRunRow(runId)
  if (!row || row.projectId !== ctx.session.projectId) return fail('run_not_found', `运行 #${runId} 不存在或不属于本项目`)
  if (row.templateKey === AGENT_LOOP_KIND) return fail('bad_run', '不能对对话自身的运行做审阅决定')
  if (row.status !== 'waiting_input') {
    return fail('not_waiting_gate', `模板运行 #${runId} 当前不在人工审阅闸（状态：${row.status}）`)
  }
  const [step] = await db
    .select()
    .from(pipelineSteps)
    .where(and(eq(pipelineSteps.runId, runId), eq(pipelineSteps.status, 'waiting_input')))
    .orderBy(asc(pipelineSteps.seq))
    .limit(1)
  if (!step) return fail('not_waiting_gate', `模板运行 #${runId} 没有等待审阅的步骤`)
  try {
    if (decision === 'approve') await engine.approveGate(runId, step.stepKey, note ? { note } : {})
    else await engine.rejectGate(runId, step.stepKey, note ? { note } : {})
  } catch (error) {
    return fail('gate_failed', `审阅决定未生效：${errMsg(error)}`)
  }
  const waited = await waitUntilStable(ctx, runId, DEFAULT_WAIT_SECONDS)
  if (!waited.row) return fail('run_not_found', `运行 #${runId} 在等待期间已不存在`)
  const described = await describeRun(waited.row)
  return { ...described, decision, step_key: step.stepKey } as unknown as AgentToolResult
}

/** 用户取消本轮：中止该项目所有在途模板运行（先停引擎、等工作链退出后再由调用方收口轮次，避免与写事务抢锁） */
export async function cancelActiveTemplateRuns(sessionId: number): Promise<number> {
  const session = await sessionRow(sessionId)
  const rows = await db
    .select({ id: pipelineRuns.id })
    .from(pipelineRuns)
    .where(and(eq(pipelineRuns.projectId, session.projectId), ne(pipelineRuns.templateKey, AGENT_LOOP_KIND), inArray(pipelineRuns.status, [...ACTIVE_STATUSES])))
  for (const row of rows) {
    await engine.cancelRun(row.id).catch((error) => log.warn(`取消模板运行 #${row.id} 失败：${errMsg(error)}`))
    const deadline = Date.now() + 1500
    while (engine.isRunning(row.id) && Date.now() < deadline) await sleep(50)
  }
  return rows.length
}

export function isTemplateToolName(name: string): boolean {
  return name === 'run_template' || name === 'wait_run' || name === 'review_run'
}

export async function executeTemplateTool(ctx: TemplateRunContext, name: string, args: Record<string, unknown>): Promise<AgentToolResult> {
  if (name === 'run_template') return await runTemplateAction(ctx, args)
  if (name === 'wait_run') return await waitRunAction(ctx, args)
  if (name === 'review_run') return await reviewRunAction(ctx, args)
  return fail('unknown_tool', `未知工具「${name}」`)
}

/** 会话当前是否还有在途模板运行（供其它模块/探针查询；只读） */
export async function hasActiveTemplateRun(projectId: number): Promise<boolean> {
  const rows = await db
    .select({ id: pipelineRuns.id })
    .from(pipelineRuns)
    .where(and(eq(pipelineRuns.projectId, projectId), ne(pipelineRuns.templateKey, AGENT_LOOP_KIND), inArray(pipelineRuns.status, [...ACTIVE_STATUSES])))
    .limit(1)
  return rows.length > 0
}
