import { eq } from 'drizzle-orm'
import { db } from '../../db'
import { pipelineRuns, type PipelineRun, type CreationSession } from '../../db/schema'
import { buildShotBoard } from '../shot/board'
import { WorkbenchError } from '../shot/helpers'
import type { ShotBoard } from '../shot/board'
import { CreationError, candidateStepSchema } from './contract'
import { sessionRow } from './store'

/**
 * 会话侧候选版本看板（只读）：轻松创作不开放专业工作台路由，但历史会话的产物检视复用同一套镜头投影。
 * 归属校验（session.runId → run.projectId）在 creation 层做，业务校验留在 shot 服务层，
 * 不在这里重写一遍矩阵；shot 层的 WorkbenchError 原样翻译成 HTTP 状态，避免一律塌成 503 掩盖真实原因。
 * 选片与本地重合成属旧版会话写面，已随批准链整体退场（镜头级写入口在 `/runs/:id/shots/**`）。
 */

/**
 * 工作台领域错误 → 会话领域错误（保留 code/message/status，不吞真实原因）； 返修通道同用此翻译。
 * 状态透发放行集合 = CreationError['status'] 的类型域（400/403/404/409/410/422/503）：
 * 退场闸抛的 410 easy_retired 属设计内显式拒绝，必须原样回给会话侧，塌成 400 即掩盖；
 * WorkbenchError 的 status 在类型上是不受限的 number（如个别上传校验抛 413），域外状态一律回落 400，不透传域外码。
 */
const CREATION_STATUS_DOMAIN: readonly number[] = [400, 403, 404, 409, 410, 422, 503]
export async function throughShotLayer<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof WorkbenchError) throw new CreationError(err.code, err.message, (CREATION_STATUS_DOMAIN.includes(err.status) ? err.status : 400) as CreationError['status'])
    throw err
  }
}

async function ownedRun(id: number): Promise<{ session: CreationSession; run: PipelineRun }> {
  const session = await sessionRow(id)
  if (!session.runId) throw new CreationError('no_run', '会话尚未开始制作，没有可选定的镜头版本', 409)
  const [run] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, session.runId))
  if (!run || run.projectId !== session.projectId) throw new CreationError('bad_run', '制作记录归属异常，不能改选镜头版本', 409)
  return { session, run }
}

/** 候选看板（只读聚合）：版本 × 任务 × 在用选中 × 合成新鲜度，直返工作台同一份投影 */
export async function creationShotBoard(id: number, rawStep: unknown): Promise<ShotBoard> {
  const parsed = candidateStepSchema.safeParse(rawStep)
  if (!parsed.success) throw new CreationError('bad_step', '该步骤没有镜头候选（仅图文画面 / 动态首帧 / 动态镜头可查）')
  const { run } = await ownedRun(id)
  return await throughShotLayer(() => buildShotBoard(run.id, parsed.data))
}
