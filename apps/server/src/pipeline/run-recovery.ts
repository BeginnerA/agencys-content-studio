/**
 * run 停下之后的状态补齐（进程级收口，不参与 DAG 调度）：
 * 一是终态 run 的滞留步骤收敛——画布节点状态直读步骤行，链没写到的步必须被补齐，否则节点永久停在「执行中」；
 * 二是服务重启后对在途 gen_tasks 与 running run 的一次性对账。
 * 两者都不读内存执行态、不启动执行链，只按库里的 run 身份回写步骤与运行行。
 * 单独成文件而非内联 engine：engine.ts 已撞拆分审计 800 行红线，且这两处本就是模块级自由函数。
 * 对外名仍由 engine 再导出，既有消费者（启动恢复、批服务、路由、探针）的导入路径不变。
 */
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm'
import { db } from '../db'
import { genTasks, pipelineRuns, pipelineSteps } from '../db/schema'
import { createLogger } from '../logger'
import { RESTART_INTERRUPTED_MSG } from './step-reconcile'

const log = createLogger('engine')

const now = (): number => Date.now()

/**
 * 终态 run 的步骤收敛（不变式：run 终态 ⇒ 步骤不得停留 pending/running/waiting_input）。
 * 画布节点状态直读步骤行：崩溃恢复只把 run 置 failed 而步骤留 running 时，节点会永久显示
 * 「执行中」且无法重跑/取消。failed run 的残留步 → failed（保留自有 error，缺失时用 run.error）；
 * cancelled run 的残留步 → cancelled。幂等：仅动非终态行，不清除已完成步骤。
 * @param runId 限定单个 run（引擎内收敛用）；缺省 = 全库对账（启动恢复 / 手动 recover）
 * @returns 收敛的步骤数
 */
export async function settleDanglingSteps(runId?: number): Promise<number> {
  const rows = await db
    .select({
      id: pipelineSteps.id,
      status: pipelineSteps.status,
      error: pipelineSteps.error,
      runStatus: pipelineRuns.status,
      runError: pipelineRuns.error,
    })
    .from(pipelineSteps)
    .innerJoin(pipelineRuns, eq(pipelineSteps.runId, pipelineRuns.id))
    .where(
      and(
        inArray(pipelineRuns.status, ['failed', 'cancelled']),
        inArray(pipelineSteps.status, ['pending', 'running', 'waiting_input']),
        runId === undefined ? undefined : eq(pipelineSteps.runId, runId),
      ),
    )
  if (!rows.length) return 0
  const t = now()
  for (const row of rows) {
    const settled = row.runStatus === 'cancelled' ? 'cancelled' : 'failed'
    await db
      .update(pipelineSteps)
      .set({
        status: settled,
        error: settled === 'failed' ? (row.error ?? row.runError ?? '运行已中断：步骤未完成') : row.error,
        completedAt: t,
        updatedAt: t,
      })
      // 条件写：仅当该步仍非终态（与在途步骤收尾并发时不覆盖 succeeded）
      .where(and(eq(pipelineSteps.id, row.id), inArray(pipelineSteps.status, ['pending', 'running', 'waiting_input'])))
  }
  return rows.length
}

/**
 * 崩溃恢复（启动时调用一次）：
 * - pending/processing 的 gen_tasks → failed（可手动 retry）
 * - running 的 run → failed(interrupted)，UI 以「从断点续跑」重建
 * - waiting_input 保留（人工闸是持久状态）；queued 的 run 返回待重新执行
 */
export async function recoverInterruptedState(): Promise<{ requeued: number[] }> {
  const t = now()
  const stuckTasks = await db
    .select()
    .from(genTasks)
    .where(and(isNotNull(genTasks.runId), inArray(genTasks.status, ['pending', 'processing'])))
  for (const task of stuckTasks) {
    const errorMsg = !task.taskId && task.attempts > 0 ? `${RESTART_INTERRUPTED_MSG}（提交在途无受理号，结果未知，待人工核对，未自动重投）` : RESTART_INTERRUPTED_MSG
    await db.update(genTasks).set({ status: 'failed', errorMsg, completedAt: t, updatedAt: t }).where(eq(genTasks.id, task.id))
  }
  const runningRuns = await db.select().from(pipelineRuns).where(eq(pipelineRuns.status, 'running'))
  for (const run of runningRuns) {
    await db
      .update(pipelineRuns)
      .set({
        status: 'failed',
        error: 'interrupted：服务重启。可在运行详情页「从断点续跑」（已完成步骤将跳过）',
        completedAt: t,
        updatedAt: t,
      })
      .where(eq(pipelineRuns.id, run.id))
  }
  // 批内 queued run 不在此 requeue——由 reconcileBatches 按槽位约束推进（防恢复瞬间绕过批内并发限制）
  const settledSteps = await settleDanglingSteps()
  const queued = await db
    .select({ id: pipelineRuns.id })
    .from(pipelineRuns)
    .where(and(eq(pipelineRuns.status, 'queued'), isNull(pipelineRuns.batchId)))
  if (stuckTasks.length || runningRuns.length || queued.length || settledSteps) {
    log.info(
      `崩溃恢复: tasks=${stuckTasks.length} 置 failed, runs=${runningRuns.length} 置 failed(interrupted), steps=${settledSteps} 置终态, queued=${queued.length}`,
    )
  }
  return { requeued: queued.map((r) => r.id) }
}
