/**
 * 同 run 断点续跑原语：能安全恢复的失败都回到原 run，不再派生新 run。
 * 并发认领由「条件更新 + 进程内串行闸」双保险：先到者 202，后到者 409 already_resuming。
 *
 * 事务由调用方持有（prepare → claim → reset 同一事务），提交后由调用方调用
 * startResumedRunInPlace 启动；engine.startRun 绝不放进事务内。
 */
import { and, desc, eq, inArray, ne } from 'drizzle-orm'
import { db } from '../db'
import {
  batches,
  creationSessions,
  genTasks,
  pipelineRuns,
  pipelineSteps,
  qualityGates,
  qualityIssues,
  qualityScores,
  repairRuns,
  type PipelineRun,
} from '../db/schema'
import type { Executor } from './continuity/contract'
import { bindContinuityResume, continuityRerunInput, type ResumeDecision } from './continuity/resume'
import { isAmbiguousSubmitted } from './creation-chat/recipe'
import { activatePausedWorkflow } from './creation-chat/run-link'
import { notifyRunSettled, recountBatch } from './batch'
import { engine, refreshGlobalConcurrency } from '../pipeline/engine'
import { isRestartInterruptedTask } from '../pipeline/step-reconcile'
import type { CreationRecipe } from './creation-chat/recipe'

import { RESUME_LOG_KEY } from './internal-run-keys'

export class InPlaceResumeError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: 400 | 404 | 409 | 422,
    message: string,
  ) {
    super(message)
    this.name = 'InPlaceResumeError'
  }
}

/**
 * 界面可勾选重投：供应商侧终态失败、带外部任务号且没有已捕获产物。
 * 有 resultAssetId 的任务是已落库的供应商响应，续跑会确定性复用；把它列成「重投」会清掉缓存并重复付费。
 * 服务重启中断的任务同样排除：它的受理号还有效，产物多半已在供应商侧就绪，续跑只查询即可取回；
 * 勾上重投会清掉受理号，把一次免费取回变成一次重新付费。
 */
export function isResubmittableTask(t: {
  status: string
  attempts: number
  taskId: string | null
  resultAssetId: number | null
  errorMsg: string | null
}): boolean {
  return (
    (t.status === 'failed' || t.status === 'cancelled')
    && t.taskId !== null
    && t.resultAssetId === null
    && !isRestartInterruptedTask(t)
  )
}

/** 核验名单可接受的任务：终态失败且无缓存产物，或受理状态不明（confirm_ambiguous 换算出的 id）。 */
export function isResubmissionEligible(t: {
  status: string
  attempts: number
  taskId: string | null
  resultAssetId: number | null
  errorMsg: string | null
}): boolean {
  if (t.status === 'failed' || t.status === 'cancelled') {
    // 重启中断且受理号仍在的任务不在上面名单里，但旧界面缓存仍可能把它勾进核验名单：
    // 放过去就会清掉受理号，把一次免费取回变成一次重新付费，所以在闸门处一并拒掉。
    if (t.taskId !== null && isRestartInterruptedTask(t)) return false
    return t.resultAssetId === null
  }
  return isAmbiguousSubmitted(t)
}

/** 只保留最近 10 条续跑审计，避免 run.input 无限增长。 */
export function appendResumeLog(
  input: Record<string, unknown>,
  entry: Record<string, unknown>,
): Record<string, unknown> {
  const prior = Array.isArray(input[RESUME_LOG_KEY])
    ? (input[RESUME_LOG_KEY] as Record<string, unknown>[])
    : []
  return { ...input, [RESUME_LOG_KEY]: [...prior, entry].slice(-10) }
}

/** 核验重投名单必须属于本 run 且确实可重投；成功或在途任务一律 422。 */
export async function assertResumeTasksEligible(
  ex: Executor,
  runId: number,
  verifiedIds: number[],
): Promise<void> {
  if (!verifiedIds.length) return
  const rows = await ex
    .select()
    .from(genTasks)
    .where(and(eq(genTasks.runId, runId), inArray(genTasks.id, verifiedIds)))
  const byId = new Map(rows.map((t) => [t.id, t]))
  for (const id of verifiedIds) {
    const task = byId.get(id)
    if (!task) throw new InPlaceResumeError('bad_task', 422, `任务 #${id} 不属于该运行，不能核验重投`)
    if (!isResubmissionEligible(task)) {
      throw new InPlaceResumeError('bad_task', 422, `任务 #${id} 已成功、仍在途或已有缓存产物，重新提交会重复计费`)
    }
  }
}

/** 历史派生后继（任意状态）都必须阻断：任务已迁到后继 run，在祖先上续跑会重新付费。 */
export async function assertNoDerivedSuccessor(ex: Executor, runId: number): Promise<void> {
  const [successor] = await ex
    .select({ id: pipelineRuns.id })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.resumedFromRunId, runId))
    .limit(1)
  if (successor) {
    throw new InPlaceResumeError(
      'already_resumed',
      409,
      `该运行已有派生后继 run #${successor.id}；续跑应在链上最新的运行上进行`,
    )
  }
}

/** 驱动层锁冲突（同一连接上并发写事务）可重试；有界重试让输家看到已提交的赢家。 */
const isBusyError = (e: unknown): boolean =>
  e instanceof Error
  && ((e as { code?: string }).code === 'SQLITE_BUSY' || e.message.includes('SQLITE_BUSY'))

let resumeTail: Promise<unknown> = Promise.resolve()

/**
 * 续跑认领写入闸：本进程内的续跑事务串行执行，并对驱动层锁冲突做有界重试。
 * 单连接 libsql 不允许并发写事务；不串行时输家会拿到 SQLITE_BUSY 而被兜底成 400，
 * 串行后输家的条件更新读到已 queued 的 run，按认领语义自然返回 409 already_resuming。
 */
export function resumeClaimWrite<T>(fn: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn()
      } catch (e) {
        if (attempt >= 4 || !isBusyError(e)) throw e
        await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** attempt))
      }
    }
  }
  const next = resumeTail.then(run, run)
  resumeTail = next.catch(() => undefined)
  return next
}

/** failed/cancelled → queued 的条件更新；批次已取消不复活。默认不认领 completed，只有显式放宽时才允许。 */
export async function claimRunForResume(
  ex: Executor,
  runId: number,
  opts?: { allowCompleted?: boolean },
): Promise<PipelineRun> {
  const [src] = await ex.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId)).limit(1)
  if (!src) throw new InPlaceResumeError('not_found', 404, `run ${runId} 不存在`)
  if (src.batchId !== null) {
    const [batch] = await ex
      .select({ status: batches.status })
      .from(batches)
      .where(eq(batches.id, src.batchId))
      .limit(1)
    if (!batch || batch.status === 'cancelled') {
      throw new InPlaceResumeError('batch_cancelled', 409, '所属批次已取消或不可用；请新建批次恢复制作')
    }
  }
  const t = Date.now()
  const claimable = opts?.allowCompleted
    ? ['failed', 'cancelled', 'completed']
    : ['failed', 'cancelled']
  const [run] = await ex
    .update(pipelineRuns)
    .set({ status: 'queued', error: null, completedAt: null, currentStepKey: null, updatedAt: t })
    .where(and(eq(pipelineRuns.id, runId), inArray(pipelineRuns.status, claimable)))
    .returning()
  if (!run) {
    throw new InPlaceResumeError('already_resuming', 409, '该运行已被其他恢复请求受理，请刷新后查看')
  }
  return run
}

export interface InPlaceResumeOptions {
  verifiedFailedTaskIds: number[]
  continuity: ResumeDecision
  source: 'run_detail' | 'creation_retry' | 'auto_heal' | 'repair'
  previousError: string | null
  configRepin?: {
    recipe: CreationRecipe
    previousRecipeHash: string
    drift: Array<{ service: string; from: string; to: string | null }>
  }
  /** 定向重跑的目标步骤（只重置这些步骤，即使此前已成功）；未传时保持整链断点续跑语义。 */
  targetStepIds?: number[]
  /** 定向重跑的目标生成任务（只重置这些任务，即使此前已成功）；未传时按步骤粒度重置。 */
  targetTaskIds?: number[]
  /** 本次重跑由指定的修复记录发起：不清掉该修复记录本身，只取消同源 run 的其他在途修复。 */
  keepRepairRunId?: string
  /** 保留既有质量问题与闸门记录；评分记录按同 run+集 upsert，本轮重评会覆盖分数。 */
  keepEvaluation?: boolean
}

/** 重置步骤/任务、就地改写输入与批准锚点、清理派生评估、重开批次、绑定连续性。 */
export async function resetRunForResume(
  ex: Executor,
  run: PipelineRun,
  opts: InPlaceResumeOptions,
): Promise<void> {
  const t = Date.now()
  const steps = await ex.select().from(pipelineSteps).where(eq(pipelineSteps.runId, run.id))
  const tasks = await ex.select().from(genTasks).where(eq(genTasks.runId, run.id))
  const targeted = opts.targetStepIds !== undefined || opts.targetTaskIds !== undefined
  const targetSteps = new Set(opts.targetStepIds ?? [])
  const targetTasks = opts.targetTaskIds !== undefined ? new Set(opts.targetTaskIds) : null
  if (targeted) {
    if (opts.targetStepIds !== undefined && opts.targetStepIds.length === 0) {
      throw new InPlaceResumeError('bad_task', 422, '未指定定向重跑步骤')
    }
    const knownSteps = new Set(steps.map((s) => s.id))
    for (const id of targetSteps) {
      if (!knownSteps.has(id)) {
        throw new InPlaceResumeError('bad_task', 422, `步骤 #${id} 不属于该运行，不能定向重跑`)
      }
    }
    if (targetTasks) {
      const taskById = new Map(tasks.map((task) => [task.id, task]))
      for (const id of targetTasks) {
        const task = taskById.get(id)
        if (!task) throw new InPlaceResumeError('bad_task', 422, `任务 #${id} 不属于该运行，不能定向重跑`)
        if (opts.targetStepIds === undefined) {
          if (task.stepId === null) {
            throw new InPlaceResumeError('bad_task', 422, `任务 #${id} 未关联步骤，不能定向重跑`)
          }
          targetSteps.add(task.stepId)
        } else if (task.stepId === null || !targetSteps.has(task.stepId)) {
          throw new InPlaceResumeError('bad_task', 422, `任务 #${id} 不在指定重跑步骤内，不能定向重跑`)
        }
      }
    }
  }
  const kept = new Set(
    steps
      .filter((s) => !targetSteps.has(s.id) && (s.status === 'succeeded' || s.status === 'skipped'))
      .map((s) => s.id),
  )
  const resetIds = targeted
    ? steps.filter((s) => targetSteps.has(s.id)).map((s) => s.id)
    : steps.filter((s) => !kept.has(s.id)).map((s) => s.id)
  if (resetIds.length) {
    await ex
      .update(pipelineSteps)
      .set({
        status: 'pending',
        input: null,
        output: null,
        error: null,
        completedAt: null,
        attempts: 0,
        updatedAt: t,
      })
      .where(inArray(pipelineSteps.id, resetIds))
  }
  const verified = new Set(opts.verifiedFailedTaskIds)
  for (const task of tasks) {
    if (targeted) {
      const shouldReset = targetTasks
        ? targetTasks.has(task.id)
        : task.stepId !== null && targetSteps.has(task.stepId)
      if (!shouldReset) continue
    } else if (task.stepId !== null && kept.has(task.stepId)) {
      continue
    }
    if (task.status === 'succeeded') continue
    const resubmit = verified.has(task.id)
    await ex
      .update(genTasks)
      .set({
        status: 'pending',
        attempts: 0,
        errorMsg: null,
        completedAt: null,
        ...(resubmit ? { taskId: null, resultAssetId: null } : {}),
        updatedAt: t,
      })
      .where(eq(genTasks.id, task.id))
  }
  let input = JSON.parse(run.input) as Record<string, unknown>
  const previousContextAssetId = Array.isArray(input['continuity_context'])
    ? input['continuity_context'][0]
    : undefined
  if (opts.continuity.kind === 'rerun') {
    input = continuityRerunInput(input, opts.continuity.approval)
  }
  if (opts.configRepin) {
    input['recipe'] = JSON.stringify(opts.configRepin.recipe)
    const [session] = await ex
      .select({ id: creationSessions.id })
      .from(creationSessions)
      .where(eq(creationSessions.runId, run.id))
      .orderBy(desc(creationSessions.id))
      .limit(1)
    if (session) {
      await ex
        .update(creationSessions)
        .set({ approvedPlan: JSON.stringify(opts.configRepin.recipe), updatedAt: t })
        .where(eq(creationSessions.id, session.id))
    }
  }
  input = appendResumeLog(input, {
    at: t,
    source: opts.source,
    mode: 'same_run',
    continuity: {
      kind: opts.continuity.kind,
      ...(opts.continuity.kind === 'rerun'
        ? {
            contextAssetId: opts.continuity.approval.document.assetId,
            contextId: opts.continuity.approval.contextId,
            ...(typeof previousContextAssetId === 'number' ? { previousContextAssetId } : {}),
          }
        : {}),
    },
    ...(opts.configRepin
      ? {
          configRepin: {
            previousRecipeHash: opts.configRepin.previousRecipeHash,
            services: opts.configRepin.drift,
          },
        }
      : {}),
    ...(opts.verifiedFailedTaskIds.length
      ? { verified_failed_task_ids: opts.verifiedFailedTaskIds }
      : {}),
    ...(opts.targetStepIds !== undefined ? { target_step_ids: opts.targetStepIds } : {}),
    ...(opts.targetTaskIds !== undefined ? { target_task_ids: opts.targetTaskIds } : {}),
    previous_error: opts.previousError,
  })
  const [updated] = await ex
    .update(pipelineRuns)
    .set({ input: JSON.stringify(input), updatedAt: t })
    .where(eq(pipelineRuns.id, run.id))
    .returning()
  await bindContinuityResume(ex, updated ?? run, opts.continuity)
  if (!opts.keepEvaluation) {
    // 这些是「针对已失败半成品」的派生评估，重跑后继续展示会与新结果矛盾；review_findings 是用户资产，保留。
    await ex.delete(qualityGates).where(eq(qualityGates.runId, run.id))
    await ex.delete(qualityIssues).where(eq(qualityIssues.runId, run.id))
    await ex.delete(qualityScores).where(eq(qualityScores.runId, run.id))
  }
  const cancelCond = [
    eq(repairRuns.sourceRunId, run.id),
    inArray(repairRuns.status, ['proposed', 'approved', 'running']),
  ]
  if (opts.keepRepairRunId) cancelCond.push(ne(repairRuns.id, opts.keepRepairRunId))
  await ex
    .update(repairRuns)
    .set({ status: 'cancelled', stopReason: 'source_run_resumed', updatedAt: t })
    .where(and(...cancelCond))
  if (run.batchId !== null) {
    await ex
      .update(batches)
      .set({ status: 'running', updatedAt: t })
      .where(and(eq(batches.id, run.batchId), ne(batches.status, 'cancelled')))
    await recountBatch(run.batchId, ex)
  }
}

/** 启动同 run 续跑后的真源状态：引擎三态，批次 run 交给批次泵排程并记为等价延后。 */
export type InPlaceResumeStartState = 'started' | 'deferred' | 'running' | 'batch_deferred'

/** 提交后启动：先激活暂停链；批次 run 交给批次泵以尊重批内并发上限。 */
export async function startResumedRunInPlace(run: PipelineRun): Promise<InPlaceResumeStartState> {
  // 与人工续跑同口径：先刷新全局并发缓存，避免陈旧上限把本应延后的 run 立刻拉起。
  await refreshGlobalConcurrency()
  if (run.workflowId !== null) await activatePausedWorkflow(run.workflowId)
  if (run.batchId !== null) {
    await notifyRunSettled(run.id)
    return 'batch_deferred'
  }
  return engine.startRun(run.id)
}
