/**
 * 无人值守失败自愈：run 终态失败后，仅在开关生效（项目显式开启，或项目未覆盖时全局默认开启）
 * 且供应商明确未受理时，同一失败面至多自动就地重投一次；
 * 受理不明或非拒绝类失败一律不动，人工闸从不自动批准。
 *
 * 决策与结果写回 run.input 的内部键，随 GET /runs/:id 可回读；重投复用断点续跑认领原语。
 */
import { and, desc, eq } from 'drizzle-orm'
import { db } from '../db'
import { AUTO_HEAL_LOG_KEY } from './internal-run-keys'
import {
  creationSessions,
  genTasks,
  pipelineRuns,
  projects,
  type GenTask,
  type PipelineRun,
} from '../db/schema'
import type { Executor } from './continuity/contract'
import { isAmbiguousSubmitted } from './creation-chat/recipe'
import { AGENT_LOOP_KIND } from './creation-chat/agent-tools'
import { checkBudget } from './budget'
import { AUTO_HEAL_GLOBAL_KEY, readGlobalSwitchEnabled, resolveAutoHealSwitch } from './switch-defaults'
import {
  assertNoDerivedSuccessor,
  claimRunForResume,
  InPlaceResumeError,
  resetRunForResume,
  resumeClaimWrite,
  startResumedRunInPlace,
} from './run-resume'
import { createLogger } from '../logger'
import { emitStudioEvent } from './events'
import { notifyRunSettled } from '../pipeline/engine'
import { revertAgentLoopReentry, runAgentLoopAutoReentry } from './creation-chat/agent-loop-autoheal'

const log = createLogger('run-autoheal')

/** 自愈决策留痕广播：事务提交后发送，payload 带 runId 与 projectId 以命中 run 与 project 房间。 */
function emitAutoHealUpdated(
  runId: number,
  projectId: number,
  decision: AutoHealDecision,
  reason: string,
): void {
  emitStudioEvent({ type: 'autoheal.updated', runId, projectId, decision, reason })
}

/** 项目 settings 内的开关键；未登记键由项目设置校验放行。 */
export const AUTO_HEAL_SETTING_KEY = '_auto_heal'
/** run.input 内的决策留痕键（真源在 internal-run-keys，与连续性哈希排除清单同源）。 */
export { AUTO_HEAL_LOG_KEY } from './internal-run-keys'

const MAX_LOG_ENTRIES = 20
const DETAIL_LIMIT = 300

/** dispatch = 已登记重投但尚未发出；发出成功后才改写为 retry。 */
export type AutoHealDecision = 'dispatch' | 'retry' | 'skip' | 'result' | 'stop'

export interface AutoHealEntry {
  at: number
  actor: 'auto_heal'
  decision: AutoHealDecision
  reason: string
  detail: string
  attempt: number
  failedAt?: number
  previousError?: string | null
}

function parseJsonObject(text: unknown): Record<string, unknown> {
  if (typeof text !== 'string' || !text.trim()) return {}
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/** 项目内部键的单级只读视图（显式 true 才开）；两级生效口径见 switch-defaults 服务，运行收尾判定走两级。 */
export function readAutoHealEnabled(settings: unknown): boolean {
  const parsed = typeof settings === 'string' ? parseJsonObject(settings) : settings
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false
  return (parsed as Record<string, unknown>)[AUTO_HEAL_SETTING_KEY] === true
}

/** 读取留痕；外部写入的畸形条目直接丢弃，不阻断判定。 */
export function parseAutoHealLog(input: Record<string, unknown>): AutoHealEntry[] {
  const raw = input[AUTO_HEAL_LOG_KEY]
  if (!Array.isArray(raw)) return []
  return raw.filter((item): item is AutoHealEntry => {
    if (!item || typeof item !== 'object') return false
    const row = item as Record<string, unknown>
    return typeof row['decision'] === 'string' && typeof row['reason'] === 'string'
  })
}

export function withAutoHealEntry(
  input: Record<string, unknown>,
  entry: AutoHealEntry,
): Record<string, unknown> {
  return { ...input, [AUTO_HEAL_LOG_KEY]: [...parseAutoHealLog(input), entry].slice(-MAX_LOG_ENTRIES) }
}

function truncate(text: string | null | undefined): string {
  const value = (text ?? '').trim()
  return value.length > DETAIL_LIMIT ? `${value.slice(0, DETAIL_LIMIT)}…` : value
}

export interface AutoHealVerdict {
  decision: 'retry' | 'skip'
  reason: string
  detail: string
}

export interface AutoHealFacts {
  run: PipelineRun
  input: Record<string, unknown>
  tasks: GenTask[]
}

/** 自主循环按终态分派：仅供应商明确拒绝的模型错误允许重试，其余终态留可见中文跳过原因。 */
function classifyAgentLoopRun(run: PipelineRun): AutoHealVerdict | null {
  if (run.templateKey !== AGENT_LOOP_KIND) return null
  const summary = parseJsonObject(run.summary)
  const termination = typeof summary['termination'] === 'string' ? summary['termination'] : ''
  const summaryError = typeof summary['error'] === 'string' ? summary['error'] : ''
  const error = (run.error ?? summaryError).trim()
  const steps = Number(summary['steps'])
  const maxSteps = Number(summary['max_steps'])
  if (termination === 'delivered') {
    return { decision: 'skip', reason: 'delivered', detail: '本轮已成功交付，属正常完成，不进入自愈重试' }
  }
  if (termination === 'max_steps') {
    const progress = Number.isFinite(steps) ? `已执行 ${steps}${Number.isFinite(maxSteps) && maxSteps > 0 ? `/${maxSteps}` : ''} 步` : '步数已耗尽'
    return { decision: 'skip', reason: 'max_steps', detail: `命中步数上限（${progress}），交由用户决定，不自动重试` }
  }
  if (termination === 'budget_blocked') {
    const rawBlock = summary['budget_block']
    const block = rawBlock && typeof rawBlock === 'object' && !Array.isArray(rawBlock) ? (rawBlock as Record<string, unknown>) : {}
    const blockMessage = typeof block['message'] === 'string' ? block['message'].trim() : ''
    return {
      decision: 'skip',
      reason: 'budget_blocked',
      detail: blockMessage ? `命中预算闸（${truncate(blockMessage)}），交由用户决定，不自动重试` : '命中预算闸，交由用户决定，不自动重试',
    }
  }
  if (termination === 'model_error') {
    if (/HTTP\s*\d{3}/.test(error)) return { decision: 'retry', reason: 'provider_rejected', detail: truncate(error) }
    return {
      decision: 'skip',
      reason: 'model_error',
      detail: error ? `模型错误（非供应商明确拒绝）：${truncate(error)}；交由用户决定，不自动重试` : '模型错误且缺少可判定详情，交由用户决定，不自动重试',
    }
  }
  return null
}

/** 纯判定：先排除不该动的形态，再确认失败来自供应商明确拒绝。 */
export function classifyAutoHeal(facts: AutoHealFacts): AutoHealVerdict {
  const { run, input, tasks } = facts
  if (run.workflowId !== null) {
    return { decision: 'skip', reason: 'chain_segment', detail: '编排链分段由链推进逻辑负责，自愈不介入' }
  }
  if (run.batchId !== null) {
    return { decision: 'skip', reason: 'batch_member', detail: '批次成员由批次调度负责重排队' }
  }
  if (input['with_continuity'] === true || Array.isArray(input['continuity_context'])) {
    return {
      decision: 'skip',
      reason: 'continuity_requires_approval',
      detail: '连续性续跑需要人工确认上下文，自愈不代为决定',
    }
  }
  // 受理判据与用户侧重投核验同源：已拿外部任务号，或已提交过却没拿到任务号，都按「可能已受理」处理。
  const ambiguousTasks = tasks.filter(
    (task) => (task.status !== 'succeeded' && task.taskId !== null) || isAmbiguousSubmitted(task),
  )
  if (ambiguousTasks.length) {
    // 提交记录里全是明确的 4xx 拒绝 = 供应商未受理，别让用户去核验一个不存在的在途请求。
    const rejected = ambiguousTasks.every((task) => /HTTP\s*4\d{2}/.test(task.errorMsg ?? ''))
    return {
      decision: 'skip',
      reason: 'submission_ambiguous',
      detail: rejected
        ? '提交记录均被供应商明确拒绝（HTTP 4xx），可确认未受理；已提交过的生成任务不自动重投，请在运行详情手动重试'
        : '存在外部任务号或提交记录，供应商可能已受理；自动重投会重复计费',
    }
  }
  const error = (run.error ?? '').trim()
  const agentLoopVerdict = classifyAgentLoopRun(run)
  if (agentLoopVerdict) return agentLoopVerdict
  if (!/HTTP\s*\d{3}/.test(error)) {
    return {
      decision: 'skip',
      reason: 'not_provider_rejection',
      detail: error ? `失败原因不是供应商拒绝：${truncate(error)}` : '缺少可判定的失败原因',
    }
  }
  return { decision: 'retry', reason: 'provider_rejected', detail: truncate(error) }
}

async function writeInput(
  ex: Executor,
  runId: number,
  input: Record<string, unknown>,
): Promise<void> {
  await ex
    .update(pipelineRuns)
    .set({ input: JSON.stringify(input), updatedAt: Date.now() })
    .where(eq(pipelineRuns.id, runId))
}

async function recordResumeRejected(runId: number, err: InPlaceResumeError): Promise<void> {
  const written: { projectId: number | null } = { projectId: null }
  await resumeClaimWrite(() =>
    db.transaction(async (tx) => {
      const [run] = await tx.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId)).limit(1)
      if (!run || run.status !== 'failed') return
      const input = parseJsonObject(run.input)
      const entries = parseAutoHealLog(input)
      const last = entries[entries.length - 1]
      if (last?.decision === 'retry' || last?.decision === 'dispatch') return
      if (last?.decision === 'skip' && last.reason === 'resume_rejected') return
      await writeInput(
        tx,
        run.id,
        withAutoHealEntry(input, {
          at: Date.now(),
          actor: 'auto_heal',
          decision: 'skip',
          reason: 'resume_rejected',
          detail: truncate(err.message),
          attempt: 0,
        }),
      )
      written.projectId = run.projectId
    }),
  )
  if (written.projectId != null)
    emitAutoHealUpdated(runId, written.projectId, 'skip', 'resume_rejected')
}

/** easy 会话链的转接锚点：按 creation 会话的就地恢复入口重投，保留会话与对话留痕。 */
export interface AutoHealEasyHandoff {
  sessionId: number
  runId: number
  anchors: {
    runId: number
    planHash: string
    planRevision: number
    idempotencyKey: string
    verifiedFailedTaskIds: number[]
  }
  /** 预标 retry 条目的 failedAt 指纹：转接失败时按它把预标撤销为 stop */
  markedFailedAt: number
}

export interface AutoHealDeps {
  retryEasy?: (sessionId: number, anchors: AutoHealEasyHandoff['anchors']) => Promise<unknown>
  reentryAgentLoop?: (run: PipelineRun) => Promise<unknown>
}

/** 默认转接：走创作会话恢复的既有全守卫链（端点漂移、未估价、核验名单等护栏一律生效）。 */
async function defaultRetryEasy(
  sessionId: number,
  anchors: AutoHealEasyHandoff['anchors'],
): Promise<unknown> {
  const { retryCreation } = await import('./creation-chat/execution')
  return retryCreation(sessionId, anchors)
}

/**
 * 终态监听入口：fire-and-forget 调用方须自行吞掉异常。
 * deps.retryEasy 为 easy 分支注入点（探针挂假实现断言转接参数），缺省走 retryCreation 真链。
 */
export async function handleAutoHealSettled(runId: number, deps: AutoHealDeps = {}): Promise<void> {
  let claimed: PipelineRun | null = null
  // 事务闭包内写入需走对象属性：局部变量的控制流收窄不追踪闭包赋值
  const pending: {
    handoff: AutoHealEasyHandoff | null
    notices: Array<{
      runId: number
      projectId: number
      decision: AutoHealDecision
      reason: string
    }>
    dispatch: { runId: number; projectId: number; reason: string } | null
  } = { handoff: null, notices: [], dispatch: null }
  const note = (run: PipelineRun, decision: AutoHealDecision, reason: string): void => {
    pending.notices.push({ runId: run.id, projectId: run.projectId, decision, reason })
  }
  // 全局默认先取一次：事务内只做「项目显式值 > 全局 > 硬默认」合成，不在写事务里再读 KV
  const globalAutoHeal = await readGlobalSwitchEnabled(AUTO_HEAL_GLOBAL_KEY)
  try {
    claimed = await resumeClaimWrite(() =>
      db.transaction(async (tx) => {
        const [run] = await tx.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId)).limit(1)
        if (!run) return null
        const [project] = await tx
          .select({ settings: projects.settings })
          .from(projects)
          .where(eq(projects.id, run.projectId))
          .limit(1)
        if (!resolveAutoHealSwitch(project?.settings, globalAutoHeal).enabled) return null
        const input = parseJsonObject(run.input)
        const entries = parseAutoHealLog(input)
        const last = entries[entries.length - 1]
        const failedAt = run.completedAt ?? run.updatedAt

        if (run.status === 'completed') {
          if (last?.decision === 'retry' || last?.decision === 'dispatch') {
            await writeInput(
              tx,
              run.id,
              withAutoHealEntry(input, {
                at: Date.now(),
                actor: 'auto_heal',
                decision: 'result',
                reason: 'retry_succeeded',
                detail: '自动重投后运行完成',
                attempt: last.attempt,
                failedAt,
              }),
            )
            note(run, 'result', 'retry_succeeded')
          } else if (run.templateKey === AGENT_LOOP_KIND && !(last?.decision === 'skip' && last.failedAt === failedAt && last.reason === 'delivered')) {
            await writeInput(
              tx,
              run.id,
              withAutoHealEntry(input, {
                at: Date.now(),
                actor: 'auto_heal',
                decision: 'skip',
                reason: 'delivered',
                detail: '本轮已成功交付，属正常完成，不进入自愈重试',
                attempt: 0,
                failedAt,
                previousError: run.error,
              }),
            )
            note(run, 'skip', 'delivered')
          }
          return null
        }
        if (run.status !== 'failed') return null

        // dispatch 与 retry 同计：登记过就算用掉了这一次，崩溃后不能被当成从未重投。
        const retries = entries.filter((entry) => entry.decision === 'retry' || entry.decision === 'dispatch').length
        if (retries >= 1) {
          if (last?.decision === 'retry' || last?.decision === 'dispatch') {
            await writeInput(
              tx,
              run.id,
              withAutoHealEntry(input, {
                at: Date.now(),
                actor: 'auto_heal',
                decision: 'stop',
                reason: 'retry_exhausted',
                detail: truncate(run.error) || '自动重投后仍未成功',
                attempt: retries,
                failedAt,
                previousError: run.error,
              }),
            )
            note(run, 'stop', 'retry_exhausted')
          }
          return null
        }

        if (last?.decision === 'skip' && last.failedAt === failedAt) return null

        const tasks = await tx.select().from(genTasks).where(eq(genTasks.runId, run.id))
        const verdict = classifyAutoHeal({ run, input, tasks })
        if (verdict.decision === 'skip') {
          await writeInput(
            tx,
            run.id,
            withAutoHealEntry(input, {
              at: Date.now(),
              actor: 'auto_heal',
              decision: 'skip',
              reason: verdict.reason,
              detail: verdict.detail,
              attempt: 0,
              failedAt,
              previousError: run.error,
            }),
          )
          note(run, 'skip', verdict.reason)
          return null
        }

        // 与新建/批次/人工续跑同一预算硬闸：批次与任务重投都会真花钱，不能只在入口拦一次。
        const budgetHit = await checkBudget({ projectId: run.projectId })
        if (budgetHit) {
          await writeInput(
            tx,
            run.id,
            withAutoHealEntry(input, {
              at: Date.now(),
              actor: 'auto_heal',
              decision: 'skip',
              reason: budgetHit.code,
              detail: truncate(budgetHit.message),
              attempt: 0,
              failedAt,
              previousError: run.error,
            }),
          )
          note(run, 'skip', budgetHit.code)
          return null
        }

        if (run.templateKey === AGENT_LOOP_KIND) {
          // 自主循环：不重放模板步骤，改用同一 run 就地再入循环；先登记 dispatch 再翻 running。
          const now = Date.now()
          const nextInput = withAutoHealEntry(input, {
            at: now,
            actor: 'auto_heal',
            decision: 'dispatch',
            reason: verdict.reason,
            detail: verdict.detail,
            attempt: 1,
            failedAt,
            previousError: run.error,
          })
          const [updated] = await tx
            .update(pipelineRuns)
            .set({
              status: 'running',
              error: null,
              completedAt: null,
              currentStepKey: null,
              input: JSON.stringify(nextInput),
              updatedAt: now,
            })
            .where(and(eq(pipelineRuns.id, run.id), eq(pipelineRuns.status, 'failed')))
            .returning()
          if (!updated) return null
          note(run, 'dispatch', verdict.reason)
          pending.dispatch = { runId: run.id, projectId: run.projectId, reason: verdict.reason }
          return updated
        }

        if (run.chainKind === 'easy') {
          // easy 会话链：状态真源在创作会话，必须转接会话恢复入口（自带护栏与对话留痕），
          // 不能走 generic 的原地认领——那会让会话投影（runHistory/状态）与 run 脱节。
          const [sess] = await tx
            .select({
              id: creationSessions.id,
              planHash: creationSessions.planHash,
              planRevision: creationSessions.planRevision,
            })
            .from(creationSessions)
            .where(and(eq(creationSessions.runId, run.id), eq(creationSessions.status, 'started')))
            .orderBy(desc(creationSessions.id))
            .limit(1)
          if (!sess || !sess.planHash || sess.planRevision <= 0) {
            await writeInput(
              tx,
              run.id,
              withAutoHealEntry(input, {
                at: Date.now(),
                actor: 'auto_heal',
                decision: 'skip',
                reason: 'easy_anchor_missing',
                detail: '会话缺少可转接的启动态与方案锚点，自愈不代为发起',
                attempt: 0,
                failedAt,
                previousError: run.error,
              }),
            )
            note(run, 'skip', 'easy_anchor_missing')
            return null
          }
          // 提交前预标 dispatch：并发 settle 见到即不再重投；转接成功后才改写为 retry，
          // 进程在两者之间崩溃时留痕不会谎称「已重投」。
          await writeInput(
            tx,
            run.id,
            withAutoHealEntry(input, {
              at: Date.now(),
              actor: 'auto_heal',
              decision: 'dispatch',
              reason: verdict.reason,
              detail: verdict.detail,
              attempt: 1,
              failedAt,
              previousError: run.error,
            }),
          )
          note(run, 'dispatch', verdict.reason)
          pending.dispatch = { runId: run.id, projectId: run.projectId, reason: verdict.reason }
          pending.handoff = {
            sessionId: sess.id,
            runId: run.id,
            markedFailedAt: failedAt,
            anchors: {
              runId: run.id,
              planHash: sess.planHash,
              planRevision: sess.planRevision,
              idempotencyKey: `auto-heal-run-${run.id}`,
              verifiedFailedTaskIds: [],
            },
          }
          return null
        }

        const fresh = await claimRunForResume(tx, run.id)
        await assertNoDerivedSuccessor(tx, run.id)
        const patched: PipelineRun = {
          ...fresh,
          input: JSON.stringify(
            withAutoHealEntry(input, {
              at: Date.now(),
              actor: 'auto_heal',
              decision: 'dispatch',
              reason: verdict.reason,
              detail: verdict.detail,
              attempt: 1,
              failedAt,
              previousError: run.error,
            }),
          ),
        }
        await resetRunForResume(tx, patched, {
          verifiedFailedTaskIds: [],
          continuity: { kind: 'off' },
          source: 'auto_heal',
          previousError: run.error,
        })
        note(run, 'dispatch', verdict.reason)
        pending.dispatch = { runId: run.id, projectId: run.projectId, reason: verdict.reason }
        return patched
      }),
    )
  } catch (err) {
    if (err instanceof InPlaceResumeError) {
      await recordResumeRejected(runId, err)
      return
    }
    throw err
  }
  // 事务已提交后再广播，回滚的事务不留虚报事件
  for (const n of pending.notices)
    emitAutoHealUpdated(n.runId, n.projectId, n.decision, n.reason)
  // handoff 经对象属性回读（闭包写入不参与局部变量收窄）
  const pendingHandoff = pending.handoff
  const dispatch = pending.dispatch
  if (claimed) {
    const marked = [...parseAutoHealLog(parseJsonObject(claimed.input))].reverse().find((entry) => entry.decision === 'dispatch')
    const isAgentLoop = claimed.templateKey === AGENT_LOOP_KIND
    try {
      if (isAgentLoop) {
        const reentry = deps.reentryAgentLoop ?? runAgentLoopAutoReentry
        log.info(`run ${runId} 自主循环同 run 再入（供应商明确未受理）`)
        await reentry(claimed)
      } else {
        log.info(`run ${runId} 自动重投（供应商明确未受理）`)
        await startResumedRunInPlace(claimed)
      }
      if (marked?.failedAt !== undefined) await markRetryDispatched(claimed.id, marked.failedAt)
      if (dispatch)
        emitAutoHealUpdated(dispatch.runId, dispatch.projectId, 'retry', dispatch.reason)
      if (isAgentLoop) notifyRunSettled(claimed.id)
    } catch (err) {
      if (!isAgentLoop) throw err
      await revertAgentLoopReentry(claimed, err)
      log.warn(
        `run ${runId} 自主循环再入失败（run ${runId}，不再重投）：${err instanceof Error ? err.message : String(err)}`,
        {},
      )
    }
  }
  if (pendingHandoff) {
    const retryEasy = deps.retryEasy ?? defaultRetryEasy
    try {
      await retryEasy(pendingHandoff.sessionId, pendingHandoff.anchors)
      await markRetryDispatched(pendingHandoff.runId, pendingHandoff.markedFailedAt)
      if (dispatch)
        emitAutoHealUpdated(dispatch.runId, dispatch.projectId, 'retry', dispatch.reason)
      log.info(`run ${runId} 经会话 #${pendingHandoff.sessionId} 自动转接恢复（供应商明确未受理）`)
    } catch (err) {
      await revertEasyHandoff(pendingHandoff, err)
      log.warn(
        `run ${runId} 自愈转接被护栏拒绝（run ${runId}，不再重投）：${err instanceof Error ? err.message : String(err)}`,
        {},
      )
    }
  }
}

/** 重投已真正发出：把预标的 dispatch 改写为 retry（唯一表示「这次已经投出去」的证据）。 */
async function markRetryDispatched(runId: number, failedAt: number): Promise<void> {
  await resumeClaimWrite(() =>
    db.transaction(async (tx) => {
      const [run] = await tx.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId)).limit(1)
      if (!run) return
      const input = parseJsonObject(run.input)
      const entries = parseAutoHealLog(input)
      const last = entries[entries.length - 1]
      if (last?.decision !== 'dispatch' || last.failedAt !== failedAt) return
      const retry: AutoHealEntry = { ...last, decision: 'retry' }
      await writeInput(tx, run.id, {
        ...input,
        [AUTO_HEAL_LOG_KEY]: [...entries.slice(0, -1), retry].slice(-MAX_LOG_ENTRIES),
      })
    }),
  )
}

/**
 * 启动对账：进程在「登记重投」与「真正发出」之间崩溃时，run 仍是同一失败面、
 * 留痕停在 dispatch。补写 stop 说明本次重投未发出，并凭 dispatch 已计入次数避免再次自动重投。
 */
export async function reconcileAutoHealDispatches(): Promise<number> {
  const runs = await db.select().from(pipelineRuns).where(eq(pipelineRuns.status, 'failed'))
  let fixed = 0
  for (const run of runs) {
    const input = parseJsonObject(run.input)
    const entries = parseAutoHealLog(input)
    const last = entries[entries.length - 1]
    const failedAt = run.completedAt ?? run.updatedAt
    const isAgentLoopDispatch = run.templateKey === AGENT_LOOP_KIND
    if (last?.decision !== 'dispatch' || (!isAgentLoopDispatch && last.failedAt !== failedAt)) continue
    await writeInput(db, run.id, {
      ...input,
      [AUTO_HEAL_LOG_KEY]: [
        ...entries,
        {
          at: Date.now(),
          actor: 'auto_heal' as const,
          decision: 'stop' as const,
          reason: 'dispatcher_interrupted',
          detail: '自动重投已登记但未发出（进程中断），本次不再重投；确认后可从运行详情手动续跑',
          attempt: last.attempt,
          failedAt,
          previousError: run.error,
        },
      ].slice(-MAX_LOG_ENTRIES),
    })
    emitAutoHealUpdated(run.id, run.projectId, 'stop', 'dispatcher_interrupted')
    fixed += 1
  }
  if (fixed) log.info(`启动对账：${fixed} 个未发出的自动重投已收敛为停止留痕`)
  return fixed
}

/** 转接失败回滚：撤掉事务里预标的 dispatch，换成可读的 stop 留痕（护栏拒绝不是重试成功）。 */
async function revertEasyHandoff(h: AutoHealEasyHandoff, err: unknown): Promise<void> {
  const message = err instanceof Error ? err.message : String(err)
  const written: { changed: boolean; projectId: number } = {
    changed: false,
    projectId: 0,
  }
  await resumeClaimWrite(() =>
    db.transaction(async (tx) => {
      const [run] = await tx.select().from(pipelineRuns).where(eq(pipelineRuns.id, h.runId)).limit(1)
      if (!run) return
      const input = parseJsonObject(run.input)
      const entries = parseAutoHealLog(input)
      const last = entries[entries.length - 1]
      if (last?.decision !== 'dispatch' || last.failedAt !== h.markedFailedAt) return
      const stop: AutoHealEntry = {
        at: Date.now(),
        actor: 'auto_heal',
        decision: 'stop',
        reason: 'retry_blocked',
        detail: truncate(message) || '会话恢复入口拒绝了本次转接',
        attempt: 0,
        failedAt: h.markedFailedAt,
        previousError: run.error,
      }
      await writeInput(tx, run.id, {
        ...input,
        [AUTO_HEAL_LOG_KEY]: [...entries.slice(0, -1), stop].slice(-MAX_LOG_ENTRIES),
      })
      written.changed = true
      written.projectId = run.projectId
    }),
  )
  if (written.changed)
    emitAutoHealUpdated(h.runId, written.projectId, 'stop', 'retry_blocked')
}
