/**
 * 工作区的模板执行通道：把「按模板目录里的现成模板制作」接进对话循环。
 *
 * 与生成式工具（preflight / generate_* / compose）并列，但执行体是真正的模板运行：
 * 经建 run 咽喉固化模板快照（声线闸、链路预检同一口径）→ pipeline 引擎执行 →
 * 产物与步骤归属都落在这条 run 上，审阅闸、重跑、审计沿用专业端同一套记录。
 * 本模块只做两件事：校验并启动（run_template，按调用编号幂等，崩溃重放不重复建 run）、
 * 等待结果或审阅闸（wait_run）。审阅闸的决定不由模型作出：运行停在 waiting_input 时由
 * 对话循环挂出审阅卡等用户批准/驳回（answerTurn → applyTemplateGateDecision）。
 *
 * 等待语义：两枚工具都只在运行到达「稳定点」（completed/failed/cancelled/waiting_input）
 * 或等待超时后才返回。引擎执行期间对话循环停在这里只做只读轮询，不与引擎的异步写事务交错——
 * 本地 sqlite 驱动的忙等是同步阻塞的，两边同时持有/争用写事务会把事件循环冻住直到 busy 超时。
 */
import { and, asc, desc, eq, inArray, ne } from 'drizzle-orm'
import { db } from '../../db'
import { creationSessions, pipelineRuns, pipelineSteps, projects, type CreationSession, type PipelineRun } from '../../db/schema'
import { engine } from '../../pipeline/engine'
import { AGENT_LOOP_KIND } from '../../pipeline/agent-loop-kind'
import { loadTemplate, templateForRun } from '../../pipeline/loader'
import { unconsumedInputKeys } from '../../pipeline/input-usage'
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
import { workspaceToolTitle } from './workspace-tools'
import { WORKSPACE_WAIT_DEFAULT_SECONDS, WORKSPACE_WAIT_MAX_SECONDS } from './contract'

const log = createLogger('creation-workspace:template-runs')

const TERMINAL_STATUSES: readonly string[] = ['completed', 'failed', 'cancelled']
const ACTIVE_STATUSES = ['queued', 'running', 'waiting_input'] as const
const DEFAULT_POLL_MS = 250

export interface TemplateRunContext {
  session: Pick<CreationSession, 'id' | 'projectId'>
  /** 本轮已取消（用户点了取消）：等待途中据此提前返回；在途模板运行由取消入口统一中止 */
  isCancelled: () => boolean
  /** 本轮内置 run 编号与工具调用编号：run_template 以「调用编号」做崩溃重放幂等标记（挂在内置 run 名下） */
  agentRunId?: number
  callId?: string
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
      hint: '运行停在人工审阅闸：由对话循环挂出审阅卡等用户批准或驳回，决定后系统自动续跑并把结果回给你。',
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

/** 等一条模板运行到稳定点或超时，并把状态翻成模型回执（无行 = 运行已不存在）；供本模块与审阅闸续跑共用 */
export async function waitTemplateRunOutcome(
  ctx: TemplateRunContext,
  runId: number,
  timeoutSeconds = WORKSPACE_WAIT_DEFAULT_SECONDS,
): Promise<{ stoppedByCancel: boolean; described: Record<string, unknown> | null }> {
  const waited = await waitUntilStable(ctx, runId, timeoutSeconds)
  if (waited.stoppedByCancel) return { stoppedByCancel: true, described: null }
  if (!waited.row) return { stoppedByCancel: false, described: null }
  return { stoppedByCancel: false, described: await describeRun(waited.row) }
}

/** 在人工审阅闸上落用户的决定（由 answerTurn 在收集到审阅卡答复后调用；模型侧没有这条通道） */
export async function applyTemplateGateDecision(
  runId: number,
  stepKey: string,
  decision: 'approve' | 'reject',
  note: string,
  textOverride = '',
): Promise<void> {
  if (decision === 'approve') {
    await engine.approveGate(runId, stepKey, {
      ...(note ? { note } : {}),
      ...(textOverride ? { textOverride } : {}),
    })
  } else {
    await engine.rejectGate(runId, stepKey, note ? { note } : {})
  }
}

async function findRunTemplateMarker(agentRunId: number, markerKey: string): Promise<{ id: number; output: string | null } | null> {
  const [row] = await db
    .select({ id: pipelineSteps.id, output: pipelineSteps.output })
    .from(pipelineSteps)
    .where(and(eq(pipelineSteps.runId, agentRunId), eq(pipelineSteps.stepKey, markerKey)))
    .limit(1)
  return row ?? null
}

/**
 * 回执里的「输入披露」字段名清单：这些键说明用户/模型要的调整到底有没有落到成品上。
 * 运行停在人工审阅闸时当次回执不交给模型，续跑回填要按这份清单原样补回（见 runner 的挂起态搬运），
 * 新增一类披露只需在这里加一个键，搬运侧不用逐字段再补一手。
 */
export const INPUT_NOTICE_KEYS = ['ignored_keys', 'ineffective_keys'] as const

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
  // 未声明的输入键会在归一化阶段被丢弃（不报错）；回执点名这些键，模型才知道哪些要求没被采纳
  const declaredKeys = new Set(template.inputs.map((def) => def.key))
  const ignoredKeys = Object.keys(input).filter((key) => !key.startsWith('_') && !declaredKeys.has(key))
  // 声明了却没有任何消费点的键：值照样进了 run.input，但成品不会因此改变。回执点名它，
  // 模型才不会把「我填了」当成「我做到了」，也不会向用户复述一句起不了作用的调整。
  const deadKeys = new Set(unconsumedInputKeys(template))
  const ineffectiveKeys = Object.keys(input).filter((key) => deadKeys.has(key))
  const notices: Record<string, unknown> = {}
  if (ignoredKeys.length) notices['ignored_keys'] = ignoredKeys
  if (ineffectiveKeys.length) notices['ineffective_keys'] = ineffectiveKeys
  const withInputNotices = (receipt: Record<string, unknown>): Record<string, unknown> =>
    Object.keys(notices).length ? { ...receipt, ...notices } : receipt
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
  // 崩溃重放幂等：同一工具调用编号已建过 run（标记行与建 run 同事务提交）时直接复用那一条，
  // 不重复建 run、不重复计费；续等后按当前状态回执
  const markerKey = ctx.agentRunId && ctx.callId ? `run_template:${ctx.callId}` : null
  const existingMarker = markerKey && ctx.agentRunId ? await findRunTemplateMarker(ctx.agentRunId, markerKey) : null
  const priorRunId = existingMarker ? positiveInt(parseJsonObject(existingMarker.output)['run_id']) : null
  if (priorRunId) {
    const outcome = await waitTemplateRunOutcome(ctx, priorRunId, WORKSPACE_WAIT_DEFAULT_SECONDS)
    if (outcome.stoppedByCancel) return cancelledResult(priorRunId)
    if (!outcome.described) return fail('run_not_found', `模板运行 #${priorRunId} 在等待期间已不存在`)
    return { ...withInputNotices(outcome.described), idempotent_replay: true } as unknown as AgentToolResult
  }
  // 同一项目已有在途模板运行时拒绝再开一条：避免模型重复启动把同一次制作打两遍费
  const inFlight = await db
    .select({ id: pipelineRuns.id, templateKey: pipelineRuns.templateKey, status: pipelineRuns.status })
    .from(pipelineRuns)
    .where(and(eq(pipelineRuns.projectId, ctx.session.projectId), ne(pipelineRuns.templateKey, AGENT_LOOP_KIND), inArray(pipelineRuns.status, [...ACTIVE_STATUSES])))
    .limit(1)
  if (inFlight[0]) {
    return fail('run_in_flight', `已有模板运行 #${inFlight[0].id}（${inFlight[0].templateKey}，${inFlight[0].status}）在进行中，请先用 wait_run 等待它，不要重复启动`)
  }
  let run: PipelineRun
  try {
    // 建 run、挂回会话、回写项目模板键、写幂等标记四件事同一事务提交：
    // 崩溃后重放只会看到「全有」或「全无」，不会出现建了 run 却查不到标记的孤儿
    run = await creationWrite(() =>
      db.transaction(async (tx) => {
        const created = await createRunRow({ projectId: ctx.session.projectId, templateKey, input }, tx)
        const now = Date.now()
        await tx.update(creationSessions).set({ runId: created.id, updatedAt: now }).where(eq(creationSessions.id, ctx.session.id))
        await tx.update(projects).set({ templateKey, updatedAt: now }).where(eq(projects.id, ctx.session.projectId))
        if (markerKey && ctx.agentRunId) {
          const markerIn = JSON.stringify({ template_key: templateKey, call_id: ctx.callId ?? null })
          const markerOut = JSON.stringify({ run_id: created.id, template_key: templateKey })
          if (existingMarker) {
            await tx
              .update(pipelineSteps)
              .set({ status: 'succeeded', input: markerIn, output: markerOut, error: null, completedAt: now, updatedAt: now })
              .where(eq(pipelineSteps.id, existingMarker.id))
          } else {
            const [lastSeq] = await tx
              .select({ seq: pipelineSteps.seq })
              .from(pipelineSteps)
              .where(eq(pipelineSteps.runId, ctx.agentRunId))
              .orderBy(desc(pipelineSteps.seq))
              .limit(1)
            await tx.insert(pipelineSteps).values({
              runId: ctx.agentRunId,
              seq: (lastSeq?.seq ?? 0) + 1,
              stepKey: markerKey,
              actionKey: 'run_template',
              title: workspaceToolTitle('run_template'),
              status: 'succeeded',
              input: markerIn,
              output: markerOut,
              attempts: 1,
              startedAt: now,
              completedAt: now,
              createdAt: now,
              updatedAt: now,
            })
          }
        }
        return created
      }),
    )
  } catch (error) {
    if (error instanceof InvalidRunInputError) return fail(error.code, error.message)
    if (error instanceof ContinuityError) return fail(error.code, error.message)
    throw error
  }
  engine.startRun(run.id)
  const outcome = await waitTemplateRunOutcome(ctx, run.id, WORKSPACE_WAIT_DEFAULT_SECONDS)
  if (outcome.stoppedByCancel) return cancelledResult(run.id)
  if (!outcome.described) return fail('run_not_found', `模板运行 #${run.id} 在等待期间已不存在`)
  return withInputNotices(outcome.described) as unknown as AgentToolResult
}

/** 等待已有模板运行推进：阻塞到稳定点、审阅闸或等待超时后把当前状态与产物编号交回模型 */
export async function waitRunAction(ctx: TemplateRunContext, args: Record<string, unknown>): Promise<AgentToolResult> {
  const runId = positiveInt(args['run_id'])
  if (!runId) return fail('bad_arguments', 'run_id 必须为正整数')
  const row = await readRunRow(runId)
  if (!row || row.projectId !== ctx.session.projectId) return fail('run_not_found', `运行 #${runId} 不存在或不属于本项目`)
  if (row.templateKey === AGENT_LOOP_KIND) return fail('bad_run', 'run_id 需取自 run_template 的返回，不能是对话自身的运行编号')
  // 等待时长不钳制：越界与乱值都响亮拒绝。静默收敛会把「模型以为等了 20 分钟」洗成「实际等了 5 分钟」，
  // 也会把写错的取值洗成默认值——两种都让模型拿着错的前提继续向用户交代进度。
  const rawTimeout = args['timeout_seconds']
  let timeoutSeconds = WORKSPACE_WAIT_DEFAULT_SECONDS
  if (rawTimeout !== undefined && rawTimeout !== null && rawTimeout !== '') {
    const asked = Number(rawTimeout)
    if (!Number.isInteger(asked) || asked < 1) {
      return fail('bad_arguments', `timeout_seconds 需是不小于 1 的整数秒（收到 ${JSON.stringify(rawTimeout)}）；不填即按默认 ${WORKSPACE_WAIT_DEFAULT_SECONDS} 秒等待`)
    }
    if (asked > WORKSPACE_WAIT_MAX_SECONDS) {
      return fail('bad_arguments', `timeout_seconds 上限 ${WORKSPACE_WAIT_MAX_SECONDS} 秒（收到 ${asked}）：到点返回的是当前状态，接着再调一次 wait_run 继续等即可，不必一次押更长`)
    }
    timeoutSeconds = asked
  }
  const outcome = await waitTemplateRunOutcome(ctx, runId, timeoutSeconds)
  if (outcome.stoppedByCancel) return cancelledResult(runId)
  if (!outcome.described) return fail('run_not_found', `运行 #${runId} 在等待期间已不存在`)
  return outcome.described as unknown as AgentToolResult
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
  return name === 'run_template' || name === 'wait_run'
}

export async function executeTemplateTool(ctx: TemplateRunContext, name: string, args: Record<string, unknown>): Promise<AgentToolResult> {
  if (name === 'run_template') return await runTemplateAction(ctx, args)
  if (name === 'wait_run') return await waitRunAction(ctx, args)
  return fail('unknown_tool', `未知工具「${name}」`)
}
