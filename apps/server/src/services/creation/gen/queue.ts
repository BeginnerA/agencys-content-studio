import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { db } from '../../../db'
import { canvasEdges, canvasNodes, genTasks } from '../../../db/schema'
import type { Canvas, CanvasNode, GenTask } from '../../../db/schema'
import { createLogger } from '../../../logger'
import { registerRunActionResolver } from '../../../pipeline/chain-dispatch'
import { engine } from '../../../pipeline/engine'
import { StepError, type StepResult } from '../../../pipeline/types'
import type { StepContext } from '../../../pipeline/context'
import { extractAcceptedTaskId, isRetryableProviderError } from '../../provider-error'
import { resumeClaimWrite } from '../../run-resume'
import { resolveProjectStyleSnippets } from '../../style-preset'
import { loadProjectPinned } from '../pinned'
import { loadInputPlan } from '../inputs'
import { canvasOfNode, findNode } from '../nodes'
import { safeParseSpec, type InputPlan, type NodeSpec } from '../spec'
import { CANVAS_EXEC_TEMPLATE_KEY, createCanvasRun, type CanvasRunEntry } from './canvas-run'
import { executeOnce } from './execute'
import { buildNodeTaskParams, extendTaskParams } from './params'
import { preflightNode } from './preflight'
import { decodeExecSnapshot, encodeExecSnapshot } from './snapshot'
import { CanvasTaskCancelled, emitCanvasChanged, nowMs, sleep, taskCancelled } from './video'
import { WorkbenchError } from '../../shot'
import { classifyEndpointFingerprint, type EndpointFingerprint } from '../../endpoint-fingerprint'
import { ENDPOINT_RECOVERY_CHANGED_MSG, ENDPOINT_RECOVERY_UNVERIFIED_MSG } from '../../task-endpoint-fingerprint'
import { resolveCanvasEndpointFingerprint } from './task-fingerprint'

const log = createLogger('creation-gen')

export const CANVAS_MAX_CONCURRENCY = 2

const MAX_ATTEMPTS = 2 // 自动重试 1 次（镜像 ai_image maxRetry=1）

// ---------- 进程内信号量（≤2） ----------

let active = 0
const waiters: Array<() => void> = []

async function acquireSlot(): Promise<void> {
  if (active < CANVAS_MAX_CONCURRENCY) {
    active += 1
    return
  }
  await new Promise<void>((resolve) => waiters.push(resolve))
}

function releaseSlot(): void {
  const next = waiters.shift()
  if (next) {
    next() // 槽位移交（active 保持满额）
  } else {
    active -= 1
  }
}

/**
 * 节点执行准备：预检（含预算硬闸）→ 节点忙碌检查 → 变体参数与执行快照组装。
 * startCanvasNodeRun 与批量执行共用，完成写入前的一切计算。
 */
export async function prepareCanvasNodeRun(nodeId: number, variants = 1): Promise<CanvasRunEntry> {
  if (!Number.isInteger(variants) || variants < 1 || variants > 4) throw new Error('variants 需为 1-4 的整数')
  const { node, canvas, spec, plan, edges, choice, problems } = await preflightNode(nodeId, variants)

  const busy = await db
    .select({ id: genTasks.id })
    .from(genTasks)
    .where(and(eq(genTasks.canvasNodeId, nodeId), inArray(genTasks.status, ['pending', 'processing'])))
    .limit(1)
  if (busy.length > 0) throw new Error('节点已有进行中的任务（可先在检查器取消或等待完成）')
  if (problems.length > 0) throw new Error(`节点未就绪：${problems.join('；')}`)

  const styleResolved =
    spec.genKind === 'image' && spec.useStylePreset !== false
      ? await resolveProjectStyleSnippets(canvas.projectId)
      : []
  const pinned = await loadProjectPinned(canvas.projectId)
  const params = extendTaskParams(
    buildNodeTaskParams(spec, {
      stylePresetIds: styleResolved.map((s) => s.id),
      plan,
      pinnedAspectRatio: pinned.aspectRatio,
    }),
    spec,
  )
  const execSnapshot = encodeExecSnapshot({ spec, edges, plan })
  return { node, canvas, spec, plan, edges, choice, params: JSON.stringify(params), execSnapshot, variants }
}

/**
 * 单节点执行：预检通过后创建一次画布执行 run（模板 canvas-exec，节点 = step，变体 = 多条任务），
 * 同步返回 { taskId, taskIds, runId }；实际调度由引擎执行步骤动作完成。
 */
export async function startCanvasNodeRun(
  nodeId: number,
  variants = 1,
): Promise<{ taskId: number; taskIds: number[]; runId: number }> {
  const entry = await prepareCanvasNodeRun(nodeId, variants)
  const { runId, started } = await createCanvasRun([entry])
  const first = started[0]!
  return { taskId: first.taskId, taskIds: first.taskIds, runId }
}

/**
 * 画布执行步骤动作：取本步骤预建的 gen_tasks 全部跑完（变体 1-4 并行，内部受进程信号量约束）。
 * 判定：任一任务成功 → 步骤 succeeded（产物为全部成功任务的结果资产）；全失败/全取消 → 步骤 failed。
 */
async function executeCanvasStepAction(ctx: StepContext): Promise<StepResult> {
  const tasks = await db
    .select({ id: genTasks.id })
    .from(genTasks)
    .where(eq(genTasks.stepId, ctx.step.id))
    .orderBy(asc(genTasks.id))
  if (tasks.length === 0) throw new StepError('画布执行未找到任务行')
  const settled = await Promise.allSettled(tasks.map((t) => runCanvasTask(t.id)))
  const rows = await db.select().from(genTasks).where(eq(genTasks.stepId, ctx.step.id))
  const succeeded = rows.filter((t) => t.status === 'succeeded' && t.resultAssetId != null)
  if (succeeded.length > 0) {
    const assetIds = [...new Set(succeeded.map((t) => t.resultAssetId!))]
    ctx.log(`步骤完成：${succeeded.length}/${rows.length} 个任务成功`)
    return { assetIds }
  }
  const messages = [...new Set(rows.map((t) => t.errorMsg).filter((m): m is string => !!m))]
  if (messages.length > 0) throw new StepError(messages.join('；'))
  if (settled.some((r) => r.status === 'rejected')) throw new StepError('任务执行异常')
  throw new StepError('任务已取消')
}

registerRunActionResolver((_key, run) => (run.templateKey === CANVAS_EXEC_TEMPLATE_KEY ? executeCanvasStepAction : null))

// ---------- 任务执行（镜像 runOneTask 生命周期） ----------

/** 解算后的执行输入（spec + 输入计划；fromSnapshot = false 表示存量行实时回退） */
interface ResolvedExecInput {
  spec: NodeSpec
  plan: InputPlan
  fromSnapshot: boolean
}

/**
 * 执行输入解算：优先入队快照（`exec_snapshot`），无快照 / 结构漂移 → 回落实时读取（迁移前存量行）。
 * 节点行与画布行始终实读：产物落库与广播依赖其存在（节点被删则任务判失败，不猜测执行）。
 */
async function resolveExecInput(
  task: GenTask,
  node: CanvasNode,
): Promise<{ ok: true; input: ResolvedExecInput } | { ok: false; error: string }> {
  const snap = decodeExecSnapshot(task.execSnapshot)
  if (snap) return { ok: true, input: { spec: snap.spec, plan: snap.plan, fromSnapshot: true } }
  const parsed = safeParseSpec(node.spec)
  if (!parsed.spec) return { ok: false, error: parsed.error ?? 'spec 损坏' }
  const incoming = await db
    .select({ from: canvasEdges.from, to: canvasEdges.to, port: canvasEdges.port })
    .from(canvasEdges)
    .where(eq(canvasEdges.to, node.id))
  const plan = await loadInputPlan(node, incoming, parsed.spec)
  return { ok: true, input: { spec: parsed.spec, plan, fromSnapshot: false } }
}

async function runCanvasTask(taskId: number): Promise<void> {
  await acquireSlot()
  try {
    // 原子认领：仅 pending 行可被领取（并发恢复/重复入队只有一个 runner 命中）
    const task = (
      await resumeClaimWrite(() =>
        db
          .update(genTasks)
          .set({ status: 'processing', attempts: sql`${genTasks.attempts} + 1`, errorMsg: null, updatedAt: nowMs() })
          .where(and(eq(genTasks.id, taskId), eq(genTasks.status, 'pending')))
          .returning(),
      )
    )[0]
    if (!task) return // 已被其他 worker 认领 / 已取消
    const node = task.canvasNodeId != null ? await findNode(task.canvasNodeId) : null
    if (!node || node.kind !== 'gen') {
      await failTask(taskId, '画布节点缺失', null)
      return
    }
    const canvas = await canvasOfNode(node.id)
    if (!canvas) {
      await failTask(taskId, '画布缺失', null)
      return
    }
    const resolved = await resolveExecInput(task, node)
    if (!resolved.ok) {
      await failTask(taskId, `spec 损坏：${resolved.error}`, canvas, node.id)
      return
    }
    const { input } = resolved
    if (!input.fromSnapshot) log.info(`canvas task ${taskId} 无执行快照（存量行）→ 按当前节点配置实时解析`)
    let attempts = task.attempts
    let firstAttempt = true
    for (;;) {
      if (await taskCancelled(taskId)) return // 任务行已 cancelled（取消端点）
      if (!firstAttempt) {
        attempts += 1
        await db
          .update(genTasks)
          .set({ status: 'processing', attempts, errorMsg: null, updatedAt: nowMs() })
          .where(eq(genTasks.id, taskId))
      }
      firstAttempt = false
      emitCanvasChanged(canvas, node.id)
      try {
        await executeOnce(taskId, task, node, canvas, input.spec, input.plan)
        return
      } catch (err) {
        if (err instanceof CanvasTaskCancelled) return
        let msg = (err as Error).message
        const acceptedId = extractAcceptedTaskId(err) ?? (task.taskId || undefined)
        if (acceptedId) {
          task.taskId = acceptedId
          try {
            await db
              .update(genTasks)
              .set({ taskId: acceptedId, updatedAt: nowMs() })
              .where(eq(genTasks.id, taskId))
          } catch (persistErr) {
            msg = `${msg}（已产生受理号 ${acceptedId}，落库失败请人工补录）`
            log.warn(`canvas task ${taskId} 受理号 ${acceptedId} 落库失败（请人工补录）：${(persistErr as Error).message}`)
          }
        }
        const retryable = isRetryableProviderError(err)
        if (attempts >= MAX_ATTEMPTS || !retryable) {
          await failTask(taskId, msg, canvas, node.id)
          log.warn(
            `canvas task ${taskId} failed（${retryable ? `已尝试 ${attempts}/${MAX_ATTEMPTS} 次` : '不可重试或结果未知，不自动重投'}）：${msg}`,
          )
          return
        }
        log.warn(`canvas task ${taskId} attempt ${attempts}/${MAX_ATTEMPTS} failed（1.5s 后重试）：${msg}`)
        await sleep(1_500)
      }
    }
  } finally {
    releaseSlot()
  }
}

async function failTask(taskId: number, msg: string, canvas: Canvas | null, nodeId?: number): Promise<void> {
  await db
    .update(genTasks)
    .set({ status: 'failed', errorMsg: msg, completedAt: nowMs(), updatedAt: nowMs() })
    .where(eq(genTasks.id, taskId))
  if (canvas) emitCanvasChanged(canvas, nodeId)
}

const RESTART_IN_FLIGHT_MSG = '服务重启中断：提交在途无受理号，结果未知，待人工核对（未自动重投）'

/** 恢复期 processing+taskId 任务入队前端点核验：漂移或无法核验返回明确错误文案（交由调用方置 failed，不自动续跑） */
async function canvasRecoveryEndpointError(task: GenTask): Promise<string | null> {
  if (task.canvasNodeId == null) return ENDPOINT_RECOVERY_UNVERIFIED_MSG
  const node = await findNode(task.canvasNodeId)
  if (!node || node.kind !== 'gen') return '画布节点缺失，无法核验续跑端点，旧任务不可自动续跑，请核验或重新运行'
  const resolved = await resolveExecInput(task, node)
  if (!resolved.ok) return '节点配置损坏，无法核验续跑端点，旧任务不可自动续跑，请核验或重新运行'
  const canvas = await canvasOfNode(node.id)
  if (!canvas) return '画布不存在，无法核验续跑端点，旧任务不可自动续跑，请核验或重新运行'
  let currentFp: EndpointFingerprint
  try {
    // 设置轴解算需要项目档（这些历史任务按定义没有 run 归属，run 档缺席）
    currentFp = await resolveCanvasEndpointFingerprint(resolved.input.spec, canvas.projectId, task.runId ?? null)
  } catch {
    return ENDPOINT_RECOVERY_UNVERIFIED_MSG
  }
  const match = classifyEndpointFingerprint(task.params, { provider: task.provider, model: task.model }, currentFp)
  if (match === 'mismatch') return ENDPOINT_RECOVERY_CHANGED_MSG
  if (match === 'unverified') return ENDPOINT_RECOVERY_UNVERIFIED_MSG
  return null
}

/**
 * 启动恢复：仅处理历史画布任务（canvasNodeId 非空且无 run 归属，runId 为空）：
 * - pending → 保持 pending 重新入队；
 * - processing 且持受理号且 kind∈image/video → 置回 pending 续跑（保留 taskId / attempts）；
 * - 其余 processing → failed「提交在途无受理号，结果未知，待人工核对」。
 * 新执行产生的任务属于 pipeline_run，由引擎的中断恢复负责，不在此重复调度。
 */
export async function recoverCanvasTasks(): Promise<{ failed: number; resumed: number; requeued: number }> {
  const now = nowMs()
  const rows = await db
    .select()
    .from(genTasks)
    .where(and(isNotNull(genTasks.canvasNodeId), isNull(genTasks.runId), inArray(genTasks.status, ['pending', 'processing'])))
  let failed = 0
  let resumed = 0
  let requeued = 0
  const toRequeue: number[] = []
  for (const row of rows) {
    if (row.status === 'pending') {
      requeued += 1
      toRequeue.push(row.id)
      continue
    }
    if (row.taskId && (row.kind === 'image' || row.kind === 'video')) {
      const endpointError = await canvasRecoveryEndpointError(row)
      if (endpointError) {
        const failedRow = await db
          .update(genTasks)
          .set({ status: 'failed', errorMsg: endpointError, completedAt: now, updatedAt: now })
          .where(and(eq(genTasks.id, row.id), eq(genTasks.status, 'processing'), eq(genTasks.attempts, row.attempts)))
          .returning({ id: genTasks.id })
        if (failedRow.length > 0) failed += 1
        continue
      }
      const migrated = await db
        .update(genTasks)
        .set({ status: 'pending', errorMsg: null, updatedAt: now })
        .where(and(eq(genTasks.id, row.id), eq(genTasks.status, 'processing'), eq(genTasks.attempts, row.attempts)))
        .returning({ id: genTasks.id })
      if (migrated.length > 0) {
        resumed += 1
        toRequeue.push(row.id)
      }
      continue
    }
    const failedRow = await db
      .update(genTasks)
      .set({ status: 'failed', errorMsg: RESTART_IN_FLIGHT_MSG, completedAt: now, updatedAt: now })
      .where(and(eq(genTasks.id, row.id), eq(genTasks.status, 'processing'), eq(genTasks.attempts, row.attempts)))
      .returning({ id: genTasks.id })
    if (failedRow.length > 0) failed += 1
  }
  for (const id of toRequeue) {
    void runCanvasTask(id).catch((err) => log.error(`canvas task ${id} crashed: ${(err as Error).message}`))
  }
  if (failed > 0 || resumed > 0 || requeued > 0) {
    log.warn(`启动恢复画布任务：resumed=${resumed}, requeued=${requeued}, failed=${failed}`)
  }
  return { failed, resumed, requeued }
}

/**
 * 一键停止全部：该画布全部 pending/processing 任务 → cancelled。
 * 关联 pipeline_run 的任务经引擎取消整个 run（步骤/任务/广播由 run 基座统一处理）；
 * 无 run 归属的历史任务行仍按单任务取消语义置 cancelled（errorMsg='user cancelled' + completedAt）。
 * 返回取消涉及的任务数。
 */
export async function cancelCanvasTasks(canvas: Canvas): Promise<{ cancelled: number }> {
  const now = nowMs()
  const targets = await db
    .select({ id: genTasks.id, runId: genTasks.runId })
    .from(genTasks)
    .innerJoin(canvasNodes, eq(genTasks.canvasNodeId, canvasNodes.id))
    .where(and(eq(canvasNodes.canvasId, canvas.id), inArray(genTasks.status, ['pending', 'processing'])))
  if (targets.length === 0) return { cancelled: 0 }
  const runIds = [...new Set(targets.map((t) => t.runId).filter((id): id is number => id != null))]
  for (const runId of runIds) {
    try {
      await engine.cancelRun(runId)
    } catch (err) {
      log.warn(`cancel canvas run ${runId} failed: ${(err as Error).message}`)
    }
  }
  const legacyIds = targets.filter((t) => t.runId == null).map((t) => t.id)
  if (legacyIds.length > 0) {
    await db
      .update(genTasks)
      .set({ status: 'cancelled', errorMsg: 'user cancelled', completedAt: now, updatedAt: now })
      .where(inArray(genTasks.id, legacyIds))
  }
  emitCanvasChanged(canvas)
  return { cancelled: targets.length }
}

/**
 * 画布失败任务凭持久受理号续跑：校验节点/画布/当前端点指纹与节点空闲后，
 * 条件更新 failed 行回 pending（attempts=0，保留 taskId）再走既有执行器只查询不重新提交。
 */
async function resumeCanvasTaskInner(taskId: number): Promise<{ ok: true }> {
  const task = (await db.select().from(genTasks).where(eq(genTasks.id, taskId)).limit(1))[0]
  if (!task) throw new WorkbenchError('not_found', `任务 ${taskId} 不存在`, 404)
  if (task.canvasNodeId == null) throw new WorkbenchError('not_canvas', `任务 ${taskId} 非画布任务，无法续跑`)
  if (task.status !== 'failed') throw new WorkbenchError('bad_status', `仅 failed 任务可续跑（当前 ${task.status}）`)
  if (!task.taskId || !task.taskId.trim()) {
    throw new WorkbenchError('no_task_id', '任务无外部受理号，无法续跑；请重新运行节点')
  }
  if (task.kind !== 'image' && task.kind !== 'video') {
    throw new WorkbenchError('unsupported_kind', `任务类型 ${task.kind} 不支持凭受理号续跑`)
  }
  const node = await findNode(task.canvasNodeId)
  if (!node || node.kind !== 'gen') throw new WorkbenchError('node_missing', '画布节点不存在或已删除，无法续跑')
  const canvas = await canvasOfNode(node.id)
  if (!canvas) throw new WorkbenchError('canvas_missing', '画布不存在，无法续跑')
  const resolved = await resolveExecInput(task, node)
  if (!resolved.ok) throw new WorkbenchError('bad_spec', `节点配置损坏：${resolved.error}`)
  let currentFp: EndpointFingerprint
  try {
    currentFp = await resolveCanvasEndpointFingerprint(resolved.input.spec, canvas.projectId, task.runId ?? null)
  } catch (err) {
    throw new WorkbenchError('endpoint_changed', `端点/型号已变更或不可用，旧任务不可续跑：${(err as Error).message}`, 409)
  }
  const match = classifyEndpointFingerprint(task.params, { provider: task.provider, model: task.model }, currentFp)
  if (match === 'mismatch') {
    throw new WorkbenchError('endpoint_changed', '端点/型号已变更，旧任务不可续跑，请重新运行节点', 409)
  }
  if (match === 'unverified') {
    throw new WorkbenchError('endpoint_unverified', '旧任务缺少端点指纹与供应商/型号信息，无法核验续跑端点；请核验后重新运行节点', 409)
  }
  const now = nowMs()
  const canvasNodeId: number = task.canvasNodeId
  // 认领写段单独过续跑认领闸：只把「failed→pending 条件认领 + 变更广播 + 再派发」串进 tail。
  // 上面的校验读（多次 select 与可能触网的端点指纹解析）留在闸外，免得占住 tail 让无关认领互等。
  return resumeClaimWrite<{ ok: true }>(async () => {
    const outcome = await db.transaction(async (tx) => {
      const busy = await tx
        .select({ id: genTasks.id })
        .from(genTasks)
        .where(and(eq(genTasks.canvasNodeId, canvasNodeId), inArray(genTasks.status, ['pending', 'processing'])))
        .limit(1)
      if (busy.length > 0) return 'busy' as const
      const updated = await tx
        .update(genTasks)
        .set({ status: 'pending', attempts: 0, errorMsg: null, completedAt: null, updatedAt: now })
        .where(and(eq(genTasks.id, taskId), eq(genTasks.status, 'failed'), isNotNull(genTasks.taskId)))
        .returning({ id: genTasks.id })
      return updated.length > 0 ? ('ok' as const) : ('bad_status' as const)
    })
    if (outcome === 'busy') throw new WorkbenchError('node_busy', '节点已有进行中的任务（请等待完成或取消后再续跑）', 409)
    if (outcome === 'bad_status') throw new WorkbenchError('bad_status', '任务状态已变化，无法续跑', 409)
    emitCanvasChanged(canvas, node.id)
    // ⚠ 只能 fire-and-forget：本行已在续跑认领闸的回调体内，runCanvasTask 内部对同一闸的认领写会排进这条 tail 之后；
    //    一旦 await 它，外层回调永不返回 → 整条续跑 tail 自锁。派发语义本就不需要闸内拿到它的结果。
    void runCanvasTask(taskId).catch((err) => log.error(`canvas task ${taskId} crashed: ${(err as Error).message}`))
    return { ok: true }
  })
}

/**
 * 画布续跑入口：校验读在闸外执行，仅「失败→待处理」条件认领与派发进 run-resume 的续跑认领闸（resumeClaimWrite）——
 * 画布任务认领与运行续跑认领同为「短认领写入 + 单连接并发写」同形场景，共用同一串行实例与有界重试，不再在本文件另持一条 tail。
 */
export function resumeCanvasTask(taskId: number): Promise<{ ok: true }> {
  return resumeCanvasTaskInner(taskId)
}
