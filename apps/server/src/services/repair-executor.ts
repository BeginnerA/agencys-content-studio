/**
 * 修复执行服务：按低分维度定位目标步骤与生成任务，经同 run 断点续跑通道定向重执行，
 * 每轮费用从新增用量记录的真实成本聚合；无法定位目标或缺少对应修复能力时明确拒绝，
 * 不累加尝试次数、不累计费用、不改写修复后分数。
 */
import { and, desc, eq, gt, inArray, isNotNull, isNull } from 'drizzle-orm'
import { db } from '../db'
import {
  contentVersions,
  execInputs,
  execSnapshots,
  genTasks,
  pipelineRuns,
  pipelineSteps,
  repairRuns,
  usageRecords,
} from '../db/schema'
import { assertBudgetAllows, BudgetBlockedError } from './budget'
import { scoreQuality } from './eval-quality'
import { emitRepairUpdated } from './repair-service'
import {
  InPlaceResumeError,
  assertNoDerivedSuccessor,
  assertResumeTasksEligible,
  claimRunForResume,
  isResubmittableTask,
  resetRunForResume,
  resumeClaimWrite,
  startResumedRunInPlace,
  type InPlaceResumeStartState,
} from './run-resume'
import { createLogger } from '../logger'

const log = createLogger('repair-executor')

/** 修复执行结果 */
export interface RepairExecutionResult {
  repairRunId: string
  finalStatus: string
  attemptCount: number
  totalCost: number
  scoreBefore: number
  /** 至少完成一轮真实重跑后才写入；拒绝或未完成时为 null */
  scoreAfter: number | null
  stopReason: string
}

interface ExecutionContext {
  repairRunId: string
  sourceRunId: number
  episodeIdx: number
  attemptCount: number
  totalCost: number
  scoreBefore: number
  previousOverallScore: number
  noImprovementStreak: number
  stopReason?: string
  /** 本轮修复是否真正完成过至少一次定向重跑并把结果写回修复记录 */
  resultPersisted: boolean
  /** 检测到修复已被取消时记录的停止说明 */
  cancelledReason?: string
}

interface RepairTargets {
  stepIds: number[]
  taskIds: number[]
  rejectReason: string | null
}

const MAX_RETRY_COUNT = 3
const MAX_TOTAL_COST = 10.0
const MIN_IMPROVEMENT_THRESHOLD = 5
const MAX_NO_IMPROVEMENT_STREAK = 2
const SCORE_SCALE_FACTOR = 100
const RERUN_TIMEOUT_MS = 30 * 60_000
const POLL_INTERVAL_MS = 50
/** 修复只重跑目标步骤，合成与下游步骤不在本次范围内，结果文案必须如实说明成片未更新。 */
const DOWNSTREAM_NOT_UPDATED_NOTE = '本轮未重跑合成与下游步骤，成片产物未随之更新，需要成片版本请走合成输入返修'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const roundCostValue = (value: number): number => Math.round(value * 1e6) / 1e6

const RESUME_START_STATES: ReadonlySet<string> = new Set<InPlaceResumeStartState>(['started', 'deferred', 'running', 'batch_deferred'])

function isResumeStartState(value: unknown): value is InPlaceResumeStartState {
  return typeof value === 'string' && RESUME_START_STATES.has(value)
}

export async function executeRepair(repairRunId: string): Promise<RepairExecutionResult> {
  const rows = await db
    .select()
    .from(repairRuns)
    .where(eq(repairRuns.id, repairRunId))
    .limit(1)

  if (rows.length === 0) {
    throw new Error(`executeRepair: repair run '${repairRunId}' not found`)
  }

  const repairRun = rows[0]!

  if (repairRun.status !== 'approved') {
    throw new Error(
      `executeRepair: repair run '${repairRunId}' status is '${repairRun.status}', expected 'approved'`,
    )
  }

  await updateRepairStatus(repairRunId, 'running')
  emitRepairUpdated(repairRun, 'running')

  try {
    const beforeScore = await scoreQuality({
      runId: repairRun.sourceRunId,
      episodeIdx: repairRun.episodeIdx,
    })
    const scoreBefore = (beforeScore.overallScore ?? 0) * SCORE_SCALE_FACTOR

    log.info('executeRepair: starting repair', {
      repairRunId,
      sourceRunId: repairRun.sourceRunId,
      episodeIdx: repairRun.episodeIdx,
      scoreBefore: Math.round(scoreBefore * 100) / 100,
    })

    const ctx: ExecutionContext = {
      repairRunId,
      sourceRunId: repairRun.sourceRunId,
      episodeIdx: repairRun.episodeIdx,
      attemptCount: repairRun.attemptCount,
      totalCost: repairRun.totalCost,
      scoreBefore,
      previousOverallScore: scoreBefore,
      noImprovementStreak: 0,
      resultPersisted: false,
    }

    const targets = await resolveRepairTargets(repairRun.sourceRunId, repairRun.issues)
    if (targets.rejectReason) {
      ctx.stopReason =
        `${targets.rejectReason}；本轮未执行重跑，尝试次数保持 ${ctx.attemptCount} 次、` +
        `累计费用保持 ${ctx.totalCost} 元、修复后分数未更新`
      await updateRepairScoreBefore(repairRunId, scoreBefore)
    } else {
      await runRepairLoop(ctx, targets)
      if (ctx.resultPersisted) {
        await updateRepairResult(
          repairRunId,
          ctx.attemptCount,
          ctx.totalCost,
          ctx.scoreBefore,
          ctx.previousOverallScore,
        )
      }
    }

    const finalScore = ctx.resultPersisted ? ctx.previousOverallScore : (repairRun.scoreAfter ?? null)
    const latest = await getRepairRun(repairRunId)
    if (latest?.status === 'cancelled') {
      const cancelReason = withDownstreamNote(ctx.cancelledReason ?? '修复已被取消，后续轮次未执行')
      await updateRepairStatus(repairRunId, 'cancelled', cancelReason)
      const finalRow = (await getRepairRun(repairRunId)) ?? latest
      emitRepairUpdated(finalRow, 'cancelled')

      log.info('executeRepair: cancelled', {
        repairRunId,
        attemptCount: ctx.attemptCount,
        totalCost: Math.round(ctx.totalCost * 100) / 100,
        stopReason: cancelReason,
      })

      return {
        repairRunId,
        finalStatus: 'cancelled',
        attemptCount: ctx.attemptCount,
        totalCost: ctx.totalCost,
        scoreBefore: ctx.scoreBefore,
        scoreAfter: finalScore,
        stopReason: finalRow.stopReason ?? cancelReason,
      }
    }

    const completedReason = withDownstreamNote(ctx.stopReason ?? '')
    await updateRepairStatus(repairRunId, 'completed', completedReason)
    const finalRow = (await getRepairRun(repairRunId)) ?? repairRun
    emitRepairUpdated(finalRow, 'completed')

    log.info('executeRepair: completed', {
      repairRunId,
      attemptCount: ctx.attemptCount,
      totalCost: Math.round(ctx.totalCost * 100) / 100,
      scoreBefore: Math.round(ctx.scoreBefore * 100) / 100,
      scoreAfter: finalScore === null ? null : Math.round(finalScore * 100) / 100,
      stopReason: completedReason,
    })

    return {
      repairRunId,
      finalStatus: 'completed',
      attemptCount: ctx.attemptCount,
      totalCost: ctx.totalCost,
      scoreBefore: ctx.scoreBefore,
      scoreAfter: finalScore,
      stopReason: completedReason,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await updateRepairStatus(repairRunId, 'failed', `执行异常: ${message}`)
    emitRepairUpdated(repairRun, 'failed')

    log.error('executeRepair: failed', { repairRunId, error: message })

    return {
      repairRunId,
      finalStatus: 'failed',
      attemptCount: repairRun.attemptCount,
      totalCost: repairRun.totalCost,
      scoreBefore: repairRun.scoreBefore ?? 0,
      scoreAfter: repairRun.scoreAfter ?? null,
      stopReason: `执行异常: ${message}`,
    }
  }
}

// ─── 目标定位 ────────────────────────────────────────────────────────────────

function parseIssueDimensions(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const dims: string[] = []
    for (const item of parsed) {
      if (item && typeof item === 'object') {
        const dim = (item as { dimension?: unknown }).dimension
        if (typeof dim === 'string' && dim.length > 0 && !dims.includes(dim)) dims.push(dim)
      }
    }
    return dims
  } catch {
    return []
  }
}

/**
 * 将低分维度映射到本次运行内可定向重跑的步骤与生成任务。
 * 任一维度无法定位目标或缺少对应修复能力时记录原因；全部维度都无法定位时返回拒绝原因。
 */
async function resolveRepairTargets(sourceRunId: number, issuesRaw: string): Promise<RepairTargets> {
  const dimensions = parseIssueDimensions(issuesRaw)
  if (dimensions.length === 0) {
    return {
      stepIds: [],
      taskIds: [],
      rejectReason: '无法定向重跑：修复记录没有可定位的低分维度问题，缺少可重跑目标',
    }
  }

  const steps = await db
    .select({ id: pipelineSteps.id })
    .from(pipelineSteps)
    .where(eq(pipelineSteps.runId, sourceRunId))
  const stepIdSet = new Set(steps.map((s) => s.id))

  const tasks = await db
    .select({ id: genTasks.id, stepId: genTasks.stepId })
    .from(genTasks)
    .where(eq(genTasks.runId, sourceRunId))
  const taskById = new Map(tasks.map((t) => [t.id, t]))

  const snapshots = await db
    .select({ id: execSnapshots.id, stepId: execSnapshots.stepId, taskId: execSnapshots.taskId })
    .from(execSnapshots)
    .where(eq(execSnapshots.runId, sourceRunId))
  const snapshotIds = snapshots.map((s) => s.id)
  const snapshotById = new Map(snapshots.map((s) => [s.id, s]))

  const stepIds = new Set<number>()
  const taskIds = new Set<number>()

  const mapSnapshots = (offendingSnapshotIds: number[]): { mapped: number; unmapped: number } => {
    let mapped = 0
    let unmapped = 0
    for (const snapshotId of offendingSnapshotIds) {
      const snapshot = snapshotById.get(snapshotId)
      if (!snapshot) {
        unmapped++
        continue
      }
      let hit = false
      if (snapshot.stepId !== null && stepIdSet.has(snapshot.stepId)) {
        stepIds.add(snapshot.stepId)
        hit = true
      }
      if (snapshot.taskId !== null) {
        const task = taskById.get(snapshot.taskId)
        if (task && task.stepId !== null && stepIdSet.has(task.stepId)) {
          stepIds.add(task.stepId)
          taskIds.add(task.id)
          hit = true
        }
      }
      if (hit) mapped++
      else unmapped++
    }
    return { mapped, unmapped }
  }

  const unsupported: string[] = []

  for (const dim of dimensions) {
    if (dim === 'citation') {
      if (snapshotIds.length === 0) {
        unsupported.push('引文完整度问题对应运行没有执行快照，缺少可定位的重跑步骤')
        continue
      }
      const rows = await db
        .select({ snapshotId: execInputs.snapshotId })
        .from(execInputs)
        .where(and(inArray(execInputs.snapshotId, snapshotIds), isNull(execInputs.versionId)))
      const offending = [...new Set(rows.map((r) => r.snapshotId))]
      if (offending.length === 0) {
        unsupported.push('引文完整度问题未找到缺少版本指针的执行输入，缺少可定位的重跑步骤')
        continue
      }
      const { mapped } = mapSnapshots(offending)
      if (mapped === 0) {
        unsupported.push('引文完整度问题对应的执行快照没有归属步骤或生成任务，无法定位可重跑步骤')
      }
      continue
    }

    if (dim === 'consistency') {
      if (snapshotIds.length === 0) {
        unsupported.push('角色一致性问题对应运行没有执行快照，缺少可定位的重跑步骤')
        continue
      }
      const entityInputs = await db
        .select({ snapshotId: execInputs.snapshotId, versionId: execInputs.versionId })
        .from(execInputs)
        .where(
          and(
            inArray(execInputs.snapshotId, snapshotIds),
            eq(execInputs.srcKind, 'entity'),
            isNotNull(execInputs.versionId),
          ),
        )
      if (entityInputs.length === 0) {
        unsupported.push('角色一致性问题未找到实体版本引用，缺少可定位的重跑步骤')
        continue
      }
      const versionIds = [...new Set(entityInputs.map((r) => r.versionId as number))]
      const versions = await db
        .select({ id: contentVersions.id, source: contentVersions.source })
        .from(contentVersions)
        .where(inArray(contentVersions.id, versionIds))
      const unstable = new Set(['superseded', 'failed'])
      const stableIds = new Set(versions.filter((v) => !unstable.has(v.source)).map((v) => v.id))
      const offending = [
        ...new Set(
          entityInputs
            .filter((r) => !stableIds.has(r.versionId as number))
            .map((r) => r.snapshotId),
        ),
      ]
      if (offending.length === 0) {
        unsupported.push('角色一致性问题未找到不稳定或缺失的实体版本，缺少可定位的重跑步骤')
        continue
      }
      const { mapped } = mapSnapshots(offending)
      if (mapped === 0) {
        unsupported.push('角色一致性问题对应的执行快照没有归属步骤或生成任务，无法定位可重跑步骤')
      }
      continue
    }

    if (dim === 'coherence') {
      unsupported.push('剧情连贯度问题来自连续性台账中 context 记录的确认状态，重跑流水线步骤不会改写台账，缺少自动确认台账记录的能力')
      continue
    }

    if (dim === 'cost') {
      unsupported.push('费用效率问题来自已落库用量记录缺少计价配置，重跑流水线步骤不会改写既有用量记录，缺少自动补价的能力')
      continue
    }

    unsupported.push(`问题维度「${dim}」没有对应的定向重跑能力`)
  }

  if (stepIds.size === 0) {
    return {
      stepIds: [],
      taskIds: [],
      rejectReason: `无法定向重跑：${unsupported.join('；')}`,
    }
  }

  return {
    stepIds: [...stepIds],
    taskIds: [...taskIds],
    rejectReason: null,
  }
}

// ─── 修复执行循环 ────────────────────────────────────────────────────────────

async function runRepairLoop(ctx: ExecutionContext, targets: RepairTargets): Promise<void> {
  while (true) {
    const current = await getRepairRun(ctx.repairRunId)
    if (!current) {
      ctx.stopReason = '修复记录已不存在，后续轮次未执行'
      return
    }
    if (current.status === 'cancelled') {
      ctx.cancelledReason = '修复已被取消，后续轮次未执行'
      ctx.stopReason = ctx.cancelledReason
      return
    }
    const outcome = await executeTargetedRerun({
      repairRunId: ctx.repairRunId,
      sourceRunId: ctx.sourceRunId,
      stepIds: targets.stepIds,
      taskIds: targets.taskIds,
    })
    if (!outcome.ok) {
      ctx.stopReason = `定向重跑未完成：${outcome.reason}；本轮不计入尝试次数、累计费用与修复后分数`
      return
    }

    ctx.attemptCount++
    ctx.totalCost = roundCostValue(ctx.totalCost + outcome.roundCost)

    const previousOverall = ctx.previousOverallScore
    const newScore = await scoreQuality({
      runId: ctx.sourceRunId,
      episodeIdx: ctx.episodeIdx,
    })
    const newOverall = (newScore.overallScore ?? 0) * SCORE_SCALE_FACTOR
    ctx.previousOverallScore = newOverall
    ctx.resultPersisted = true

    await updateRepairResult(
      ctx.repairRunId,
      ctx.attemptCount,
      ctx.totalCost,
      ctx.scoreBefore,
      newOverall,
    )

    log.info('runRepairLoop: iteration done', {
      repairRunId: ctx.repairRunId,
      attempt: ctx.attemptCount,
      roundCost: outcome.roundCost,
      usageRows: outcome.usageRows,
      unpricedRows: outcome.unpricedRows,
      newOverall: Math.round(newOverall * 100) / 100,
    })

    const improvement = newOverall - previousOverall
    ctx.noImprovementStreak = improvement < MIN_IMPROVEMENT_THRESHOLD
      ? ctx.noImprovementStreak + 1
      : 0

    const stopResult = shouldStop(ctx, newOverall)
    if (stopResult.shouldStop) {
      ctx.stopReason = stopResult.reason
      return
    }
  }
}

interface StopCheckResult {
  shouldStop: boolean
  reason?: string
}

function shouldStop(ctx: ExecutionContext, _currentOverallScore: number): StopCheckResult {
  if (ctx.attemptCount >= MAX_RETRY_COUNT) {
    return {
      shouldStop: true,
      reason: `已达最大重试次数（${MAX_RETRY_COUNT} 次），终止修复`,
    }
  }

  if (ctx.totalCost >= MAX_TOTAL_COST) {
    return {
      shouldStop: true,
      reason: `累计费用 ${ctx.totalCost.toFixed(2)} 元已达上限 ${MAX_TOTAL_COST} 元，终止修复`,
    }
  }

  if (ctx.noImprovementStreak >= MAX_NO_IMPROVEMENT_STREAK) {
    return {
      shouldStop: true,
      reason: `连续 ${MAX_NO_IMPROVEMENT_STREAK} 次提升不足 ${MIN_IMPROVEMENT_THRESHOLD} 分，终止修复`,
    }
  }

  return { shouldStop: false }
}

export function needsMoreRepair(ctx: ExecutionContext, currentOverallScore: number): boolean {
  return !shouldStop(ctx, currentOverallScore).shouldStop
}

// ─── 定向重跑 ────────────────────────────────────────────────────────────────

type RerunOutcome =
  | { ok: true; roundCost: number; usageRows: number; unpricedRows: number }
  | { ok: false; reason: string }

async function executeTargetedRerun(input: {
  repairRunId: string
  sourceRunId: number
  stepIds: number[]
  taskIds: number[]
}): Promise<RerunOutcome> {
  const [sourceRun] = await db
    .select({ projectId: pipelineRuns.projectId })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, input.sourceRunId))
    .limit(1)
  if (sourceRun) {
    try {
      await assertBudgetAllows({ projectId: sourceRun.projectId })
    } catch (error) {
      if (error instanceof BudgetBlockedError) {
        return { ok: false, reason: `预算拦截：${error.message}；未下发重跑` }
      }
      throw error
    }
  }

  const [lastUsage] = await db
    .select({ id: usageRecords.id })
    .from(usageRecords)
    .where(eq(usageRecords.runId, input.sourceRunId))
    .orderBy(desc(usageRecords.id))
    .limit(1)
  const beforeUsageId = lastUsage?.id ?? 0

  let claimed: Awaited<ReturnType<typeof claimRunForResume>>
  try {
    claimed = await resumeClaimWrite(() =>
      db.transaction(async (tx) => {
        await assertNoDerivedSuccessor(tx, input.sourceRunId)
        const run = await claimRunForResume(tx, input.sourceRunId, { allowCompleted: true })
        const targetTaskSet = input.taskIds.length ? new Set(input.taskIds) : null
        const targetStepSet = new Set(input.stepIds)
        const candidateTasks = await tx
          .select({
            id: genTasks.id,
            stepId: genTasks.stepId,
            status: genTasks.status,
            attempts: genTasks.attempts,
            taskId: genTasks.taskId,
            resultAssetId: genTasks.resultAssetId,
            errorMsg: genTasks.errorMsg,
          })
          .from(genTasks)
          .where(eq(genTasks.runId, input.sourceRunId))
        const clearIds = candidateTasks
          .filter((task) => {
            const inScope = targetTaskSet
              ? targetTaskSet.has(task.id)
              : task.stepId !== null && targetStepSet.has(task.stepId)
            return inScope && isResubmittableTask(task)
          })
          .map((task) => task.id)
        await assertResumeTasksEligible(tx, input.sourceRunId, clearIds)
        await resetRunForResume(tx, run, {
          verifiedFailedTaskIds: clearIds,
          continuity: { kind: 'off' },
          source: 'repair',
          previousError: null,
          targetStepIds: input.stepIds,
          ...(input.taskIds.length ? { targetTaskIds: input.taskIds } : {}),
          keepRepairRunId: input.repairRunId,
          keepEvaluation: true,
        })
        return run
      }),
    )
  } catch (error) {
    if (error instanceof InPlaceResumeError) {
      return { ok: false, reason: `${error.message}（${error.code}）` }
    }
    throw error
  }

  let startState: InPlaceResumeStartState
  try {
    startState = await startResumedRunInPlace(claimed)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, reason: `启动重跑失败：${message}` }
  }
  if (!isResumeStartState(startState)) {
    return { ok: false, reason: `启动重跑失败：启动入口返回未知状态 ${String(startState)}` }
  }
  if (startState === 'deferred' || startState === 'batch_deferred') {
    log.info('executeTargetedRerun: rerun deferred by scheduler', {
      repairRunId: input.repairRunId,
      sourceRunId: input.sourceRunId,
      startState,
    })
  }
  const runningElsewhere = startState === 'running'
  if (runningElsewhere) {
    log.info('executeTargetedRerun: run already active in another chain', {
      repairRunId: input.repairRunId,
      sourceRunId: input.sourceRunId,
    })
  }

  const deadline = Date.now() + RERUN_TIMEOUT_MS
  while (true) {
    const [run] = await db
      .select({ status: pipelineRuns.status, error: pipelineRuns.error })
      .from(pipelineRuns)
      .where(eq(pipelineRuns.id, input.sourceRunId))
      .limit(1)
    const status = run?.status ?? 'missing'
    if (['completed', 'failed', 'cancelled', 'waiting_input'].includes(status)) {
      if (runningElsewhere) {
        return {
          ok: false,
          reason: `该运行正被其他恢复链执行，本轮未下发重跑（运行结束状态为 ${status}）`,
        }
      }
      if (status !== 'completed') {
        return {
          ok: false,
          reason: `运行结束状态为 ${status}${run?.error ? `：${run.error}` : ''}`,
        }
      }
      break
    }
    if (Date.now() > deadline) {
      if (runningElsewhere) {
        return {
          ok: false,
          reason: `该运行正被其他恢复链执行，本轮未下发重跑（等待运行结束超时，当前状态 ${status}）`,
        }
      }
      return { ok: false, reason: `等待运行结束超时（当前状态 ${status}）` }
    }
    await sleep(POLL_INTERVAL_MS)
  }

  const newUsage = await db
    .select({ cost: usageRecords.cost })
    .from(usageRecords)
    .where(and(eq(usageRecords.runId, input.sourceRunId), gt(usageRecords.id, beforeUsageId)))
  let sum = 0
  let unpricedRows = 0
  for (const row of newUsage) {
    if (row.cost === null) unpricedRows++
    else sum += Number(row.cost)
  }

  return {
    ok: true,
    roundCost: roundCostValue(sum),
    usageRows: newUsage.length,
    unpricedRows,
  }
}

// ─── 数据库更新辅助 ──────────────────────────────────────────────────────────

async function getRepairRun(repairRunId: string) {
  const rows = await db
    .select()
    .from(repairRuns)
    .where(eq(repairRuns.id, repairRunId))
    .limit(1)
  return rows[0] ?? null
}

function withDownstreamNote(reason: string): string {
  if (reason.includes(DOWNSTREAM_NOT_UPDATED_NOTE)) return reason
  return reason ? `${reason}；${DOWNSTREAM_NOT_UPDATED_NOTE}` : DOWNSTREAM_NOT_UPDATED_NOTE
}

async function updateRepairStatus(
  repairRunId: string,
  status: string,
  stopReason?: string,
): Promise<void> {
  const now = Date.now()
  await db
    .update(repairRuns)
    .set({ status, stopReason: stopReason ?? null, updatedAt: now })
    .where(eq(repairRuns.id, repairRunId))
}

async function updateRepairScoreBefore(repairRunId: string, scoreBefore: number): Promise<void> {
  const now = Date.now()
  await db
    .update(repairRuns)
    .set({ scoreBefore, updatedAt: now })
    .where(eq(repairRuns.id, repairRunId))
}

async function updateRepairResult(
  repairRunId: string,
  attemptCount: number,
  totalCost: number,
  scoreBefore: number,
  scoreAfter: number,
): Promise<void> {
  const now = Date.now()
  await db
    .update(repairRuns)
    .set({ attemptCount, totalCost, scoreBefore, scoreAfter, updatedAt: now })
    .where(eq(repairRuns.id, repairRunId))
}
