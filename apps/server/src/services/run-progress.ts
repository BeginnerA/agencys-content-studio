/**
 * 运行步骤进度聚合（项目列表卡与运行列表共用的只读视图）。
 * 计数口径来自 pipeline_steps 的实际状态：成功 / 失败 / 跳过 / 取消视为已完成，
 * 其余（等待、执行中、待审阅）计入未完成；不补造未落库的步骤。
 */
import { inArray } from 'drizzle-orm'
import { db } from '../db'
import { pipelineSteps } from '../db/schema'

export interface StepProgress {
  total: number
  done: number
  succeeded: number
  failed: number
  skipped: number
  cancelled: number
}

export async function stepProgressByRun(
  runIds: number[],
): Promise<Map<number, StepProgress>> {
  const out = new Map<number, StepProgress>()
  if (runIds.length === 0) return out
  const rows = await db
    .select({ runId: pipelineSteps.runId, status: pipelineSteps.status })
    .from(pipelineSteps)
    .where(inArray(pipelineSteps.runId, runIds))
  for (const r of rows) {
    const cur =
      out.get(r.runId) ??
      {
        total: 0,
        done: 0,
        succeeded: 0,
        failed: 0,
        skipped: 0,
        cancelled: 0,
      }
    cur.total += 1
    if (r.status === 'succeeded') {
      cur.succeeded += 1
      cur.done += 1
    } else if (r.status === 'failed') {
      cur.failed += 1
      cur.done += 1
    } else if (r.status === 'skipped') {
      cur.skipped += 1
      cur.done += 1
    } else if (r.status === 'cancelled') {
      cur.cancelled += 1
      cur.done += 1
    }
    out.set(r.runId, cur)
  }
  return out
}
