import { eq } from 'drizzle-orm'
import { db } from '../db'
import { genTasks, type GenTask } from '../db/schema'
import { WorkbenchError } from './shot/helpers'
import {
  classifyEndpointFingerprint,
  paramsWithEndpointFingerprint,
  parseEndpointFingerprint,
  sameEndpointFingerprint,
  type EndpointFingerprint,
} from './endpoint-fingerprint'

export const ENDPOINT_CHANGED_MSG = '供应商端点/型号已变更，无法续跑原已受理任务；请在确认后重新运行'
export const ENDPOINT_UNVERIFIED_MSG =
  '供应商端点/型号无法核验（旧任务缺少端点指纹与供应商/型号信息），无法续跑原已受理任务；请在确认后重新运行'
export const ENDPOINT_RECOVERY_CHANGED_MSG = '端点/型号已变更，旧任务不可自动续跑，请核验或重新运行'
export const ENDPOINT_RECOVERY_UNVERIFIED_MSG = '端点/型号无法核验，旧任务不可自动续跑，请核验或重新运行'

async function persistTaskFingerprint(task: GenTask, fp: EndpointFingerprint, needsWrite: boolean): Promise<void> {
  if (!needsWrite) return
  const nextParams = paramsWithEndpointFingerprint(task.params, fp)
  await db
    .update(genTasks)
    .set({ params: nextParams, provider: fp.providerKey, model: fp.model, taskId: task.taskId, updatedAt: Date.now() })
    .where(eq(genTasks.id, task.id))
  task.params = nextParams
  task.provider = fp.providerKey
  task.model = fp.model
}

/** 端点策略错误（endpoint_changed/endpoint_unverified）取原文，避免被脱敏/计费泛化文案覆盖 */
export function endpointPolicyErrorMessage(err: unknown): string | null {
  return err instanceof WorkbenchError && (err.code === 'endpoint_changed' || err.code === 'endpoint_unverified')
    ? err.message
    : null
}

/** 流水线自动续跑：指纹漂移清 taskId 并按新端点重提（批准链先拒）；旧行信息缺失 fail-closed 不盲续 */
export async function applyTaskEndpointFingerprint(
  task: GenTask,
  fp: EndpointFingerprint,
  opts: { label?: string; log?: (msg: string) => void; rejectParamDrift?: () => void } = {},
): Promise<boolean> {
  const stored = parseEndpointFingerprint(task.params)
  const match = classifyEndpointFingerprint(task.params, { provider: task.provider, model: task.model }, fp)
  let cleared = false
  if (task.taskId) {
    if (match === 'unverified') throw new WorkbenchError('endpoint_unverified', ENDPOINT_UNVERIFIED_MSG, 409)
    if (match === 'mismatch') {
      if (opts.rejectParamDrift) opts.rejectParamDrift()
      task.taskId = null
      cleared = true
      opts.log?.(`${opts.label ?? '任务'}端点/型号已变更，清空旧受理号按新端点重新提交`)
    }
  }
  const needsWrite = task.taskId == null ? !sameEndpointFingerprint(stored, fp) : stored == null
  await persistTaskFingerprint(task, fp, needsWrite)
  return cleared
}

/** 画布/素材批量执行器：持 taskId 时端点漂移或无法核验一律拒绝（保留 taskId，不静默新付费提交）；匹配才续跑 */
export async function guardTaskEndpointFingerprintForResume(
  task: GenTask,
  fp: EndpointFingerprint,
): Promise<void> {
  const stored = parseEndpointFingerprint(task.params)
  const match = classifyEndpointFingerprint(task.params, { provider: task.provider, model: task.model }, fp)
  if (task.taskId) {
    if (match === 'mismatch') throw new WorkbenchError('endpoint_changed', ENDPOINT_CHANGED_MSG, 409)
    if (match === 'unverified') throw new WorkbenchError('endpoint_unverified', ENDPOINT_UNVERIFIED_MSG, 409)
  }
  const needsWrite = task.taskId == null ? !sameEndpointFingerprint(stored, fp) : stored == null
  await persistTaskFingerprint(task, fp, needsWrite)
}
