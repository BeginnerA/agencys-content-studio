import { and, eq, inArray } from 'drizzle-orm'
import { db } from '../db'
import { genTasks, pipelineRuns, pipelineSteps, type PipelineRun, type PipelineStep } from '../db/schema'
import { emitStudioEvent } from '../services/events'
import { requeuePatch } from '../services/shot/helpers'
import { templateForRun } from './loader'

/** gate 决策记录挂在 step.output（保留审阅痕迹供 UI 展示） */
export interface StepOutputDoc {
  asset_ids: number[]
  /** 智能复用溯源：镜头 → 对象库既有资产 id（工作台读回候选；改选只改 asset_ids，不丢本记录） */
  reuse_by_shot?: Record<string, number>
  gate?: {
    decision: 'approve' | 'reject'
    note?: string
    /** 驳回范围：被点名的镜头 id（缺省 = 整步全部重跑） */
    shots?: string[]
    at: number
  }
  /** 跳过痕迹：user_skip=免审放行（产物保留）/ upstream_skipped=依赖全跳过 / when_condition=条件不满足 / action_skip=动作内部判定不执行 */
  skipped?: { reason: 'user_skip' | 'upstream_skipped' | 'when_condition' | 'action_skip'; note?: string; at: number }
}

export interface RejectGateOptions {
  note?: string
  /** 被点名重跑的镜头 id；缺省 = 整步全部重跑 */
  shotIds?: string[]
}

/** 生成任务对应的镜头 id（params.shotId）；无镜头归属 / 坏 JSON → null */
function taskShotId(paramsJson: string): string | null {
  try {
    const p = JSON.parse(paramsJson) as { shotId?: unknown }
    return typeof p.shotId === 'string' && p.shotId ? p.shotId : null
  } catch {
    return null
  }
}

/** 点名镜头的可重跑任务 id；任一点名镜头没有可重跑任务即整单拒绝（先校验后写库） */
async function eligibleTaskIds(runId: number, stepId: number, shotIds: string[]): Promise<number[]> {
  const rows = await db
    .select({ id: genTasks.id, params: genTasks.params })
    .from(genTasks)
    .where(
      and(
        eq(genTasks.runId, runId),
        eq(genTasks.stepId, stepId),
        inArray(genTasks.status, ['succeeded', 'failed']),
      ),
    )
  const eligibleByShot = new Map<string, number[]>()
  for (const row of rows) {
    const shotId = taskShotId(row.params)
    if (!shotId) continue
    const ids = eligibleByShot.get(shotId) ?? []
    ids.push(row.id)
    eligibleByShot.set(shotId, ids)
  }
  const missing = shotIds.filter((shotId) => !eligibleByShot.get(shotId)?.length)
  if (missing.length > 0) {
    throw new Error(`镜头「${missing.join('、')}」没有可重跑的生成任务，请刷新镜头列表后重试`)
  }
  return shotIds.flatMap((shotId) => eligibleByShot.get(shotId)!)
}

/**
 * 闸门驳回：本步置回 pending（携带修改意见重跑，attempts+1）。
 * 传入 shotIds 时按镜头驳回：只重排被点名镜头的成功/失败任务，未点名镜头的产物与尝试数原样保留。
 */
export async function rejectGateStep(
  run: PipelineRun,
  step: PipelineStep,
  doc: StepOutputDoc,
  opts: RejectGateOptions,
  resume: () => Promise<void>,
  settled: () => void,
): Promise<void> {
  const t = Date.now()
  const output: StepOutputDoc = {
    asset_ids: doc.asset_ids,
    gate: {
      decision: 'reject',
      note: opts.note,
      ...(opts.shotIds ? { shots: opts.shotIds } : {}),
      at: t,
    },
  }
  if (templateForRun(run).steps.find((s) => s.key === step.stepKey)?.gate?.reject === 'stop') {
    const error = '人工审阅未接受；成果已保留。可在运行详情页做局部返修/本地重合成后再审，或按意见调整后重跑本模板'
    await db.transaction(async (tx) => {
      await tx.update(pipelineSteps).set({ status: 'failed', output: JSON.stringify(output), error, completedAt: t, updatedAt: t }).where(eq(pipelineSteps.id, step.id))
      await tx.update(pipelineRuns).set({ status: 'failed', currentStepKey: step.stepKey, error, completedAt: t, updatedAt: t }).where(eq(pipelineRuns.id, run.id))
    })
    emitStudioEvent({ type: 'run.failed', runId: run.id, stepKey: step.stepKey, error })
    settled()
    return
  }
  const requeueIds = opts.shotIds ? await eligibleTaskIds(run.id, step.id, opts.shotIds) : undefined
  await db.transaction(async (tx) => {
    await tx
      .update(pipelineSteps)
      .set({ status: 'pending', output: JSON.stringify(output), error: null, updatedAt: t })
      .where(eq(pipelineSteps.id, step.id))
    // 驳回 = 用户不接受本轮产物，必须重做：旧成功/失败媒体任务重排队并清空第三方受理，
    // 否则 ai_image/ai_video 的断点续跑会直接复用被拒产物或轮询旧成片。
    // 镜头级驳回只动被点名的任务——未点名镜头继续走断点续跑，复用既有产物、不重复计费。
    await tx
      .update(genTasks)
      .set(requeuePatch(true, t))
      .where(
        requeueIds
          ? and(eq(genTasks.runId, run.id), eq(genTasks.stepId, step.id), inArray(genTasks.id, requeueIds))
          : and(
              eq(genTasks.runId, run.id),
              eq(genTasks.stepId, step.id),
              inArray(genTasks.status, ['succeeded', 'failed']),
            ),
      )
  })
  await resume()
}
