/**
 * 步骤行的重入对账：上游被重新入队后，下游那行失败记录属于过期判定，不是终态。
 *
 * 症状：「重试任务」「单步重跑」「单镜重生成」只把被重跑那一步退回 pending，下游步骤行还停在
 * 上一次级联写下的 failed。调度主循环的失败收敛取第一条 failed 行即判死整链，于是先撞上这条
 * 过期记录——刚入队的步骤一次都没执行，端点却返回 200，运行日志里找不到该步的任何输出。
 *
 * 判据只认「存在非终态祖先」：自身失败、兄弟步失败、上游已确证失败的下游一律不动，
 * 原有的失败收敛语义（含并行兄弟步产物保留）保持不变。
 */
import { and, eq, inArray } from 'drizzle-orm'
import { db } from '../db'
import { pipelineSteps, type PipelineStep } from '../db/schema'
import { stepDeps } from './dag'
import type { Template } from './types'

/** 步骤终态：其余状态（pending/running/waiting_input）都还可能被执行链改写，视为「在途」。 */
const STEP_TERMINAL_STATUSES = ['succeeded', 'skipped', 'failed', 'cancelled']

/**
 * 服务重启中断标记：崩溃恢复给在飞任务写这句话。
 * 它和「供应商确证失败」必须分开读——中断行仍持有效受理号，产物在供应商侧已就绪，
 * 只查询就能取回；把它列进重投名单会清掉受理号并重复付费。
 */
export const RESTART_INTERRUPTED_MSG = '服务重启导致任务中断，可手动重试'

export function isRestartInterruptedTask(task: { errorMsg: string | null }): boolean {
  return task.errorMsg !== null && task.errorMsg.includes(RESTART_INTERRUPTED_MSG)
}

/** 失败行中仍有非终态祖先的那些——它们的输入即将变化，上一轮结论不再描述当前链路。 */
export function staleFailedStepKeys(
  template: Template,
  orderByKey: Map<string, number>,
  rowsByKey: Map<string, PipelineStep>,
): string[] {
  const defByKey = new Map(template.steps.map((s) => [s.key, s]))
  const hasNonTerminalAncestor = (stepKey: string, seen: Set<string>): boolean => {
    const def = defByKey.get(stepKey)
    if (!def) return false
    for (const dep of stepDeps(def, template, orderByKey)) {
      if (seen.has(dep) || !orderByKey.has(dep)) continue
      seen.add(dep)
      const row = rowsByKey.get(dep)
      if (!row) continue
      if (!STEP_TERMINAL_STATUSES.includes(row.status)) return true
      if (hasNonTerminalAncestor(dep, seen)) return true
    }
    return false
  }
  const stale: string[] = []
  for (const [stepKey, row] of rowsByKey) {
    if (row.status !== 'failed') continue
    if (hasNonTerminalAncestor(stepKey, new Set([stepKey]))) stale.push(stepKey)
  }
  return stale
}

/** 解冻过期失败行（置回 pending 并擦掉上一轮结论），同步回写内存行供本轮就绪判定消费。 */
export async function requeueStaleFailedSteps(
  runId: number,
  template: Template,
  orderByKey: Map<string, number>,
  rowsByKey: Map<string, PipelineStep>,
): Promise<string[]> {
  const stale = staleFailedStepKeys(template, orderByKey, rowsByKey)
  if (!stale.length) return stale
  const t = Date.now()
  await db
    .update(pipelineSteps)
    .set({ status: 'pending', error: null, attempts: 0, completedAt: null, updatedAt: t })
    .where(and(eq(pipelineSteps.runId, runId), inArray(pipelineSteps.stepKey, stale)))
  for (const stepKey of stale) {
    const row = rowsByKey.get(stepKey)
    if (row) rowsByKey.set(stepKey, { ...row, status: 'pending', error: null, attempts: 0 })
  }
  return stale
}
