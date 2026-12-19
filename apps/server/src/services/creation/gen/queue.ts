import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import { db } from '../../../db'
import { canvasEdges, canvasNodes, genTasks } from '../../../db/schema'
import type { Canvas, CanvasNode, GenTask } from '../../../db/schema'
import { createLogger } from '../../../logger'
import { extractAcceptedTaskId, isRetryableProviderError } from '../../provider-error'
import { resolveProjectStyleSnippets } from '../../style-preset'
import { loadInputPlan } from '../inputs'
import { canvasOfNode, findNode } from '../nodes'
import { safeParseSpec, type InputPlan, type NodeSpec } from '../spec'
import { executeOnce } from './execute'
import { buildNodeTaskParams, extendTaskParams } from './params'
import { preflightNode } from './preflight'
import { decodeExecSnapshot, encodeExecSnapshot } from './snapshot'
import { CanvasTaskCancelled, emitCanvasChanged, nowMs, sleep, taskCancelled } from './video'
import { WorkbenchError } from '../../shot'
import { classifyEndpointFingerprint, type EndpointFingerprint } from '../../endpoint-fingerprint'
import { ENDPOINT_RECOVERY_CHANGED_MSG, ENDPOINT_RECOVERY_UNVERIFIED_MSG } from '../../task-endpoint-fingerprint'
import { resolveCanvasSpecFingerprint } from './task-fingerprint'

const log = createLogger('creation-gen')

export const CANVAS_MAX_CONCURRENCY = 2

const MAX_ATTEMPTS = 2 // 自动重试 1 次（镜像 ai_image maxRetry=1）

const isBusyError = (e: unknown): boolean =>
  e instanceof Error && ((e as { code?: string }).code === 'SQLITE_BUSY' || e.message.includes('SQLITE_BUSY'))
let resumeWriteTail: Promise<unknown> = Promise.resolve()

/** 画布续跑认领写闸：进程内串行 + SQLITE_BUSY 有界重试，避免单连接并发写事务让输家泄漏成 400 */
function serializedResumeWrite<T>(fn: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await fn()
      } catch (e) {
        if (attempt >= 4 || !isBusyError(e)) throw e
        await sleep(25 * 2 ** attempt)
      }
    }
  }
  const next = resumeWriteTail.then(run, run)
  resumeWriteTail = next.catch(() => undefined)
  return next
}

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
 * 入队执行（variants 1-4）：预检（含预算硬闸）→ 任务行 + 执行快照落库 → 异步排队执行。
 *
 * 快照冻结：`exec_snapshot = {spec, edges, plan}` 与任务行同一事务语义落库，执行期（含进程内
 * 自动重试）一律以它为准——排队期间改节点配置 / 改连线 / 改上游文本不再改变本次真实计费输入。
 */
export async function startCanvasNodeRun(
  nodeId: number,
  variants = 1,
): Promise<{ taskId: number; taskIds: number[] }> {
  if (!Number.isInteger(variants) || variants < 1 || variants > 4) throw new Error('variants 需为 1-4 的整数')
  const { node, canvas, spec, plan, edges, problems } = await preflightNode(nodeId, variants)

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
  const params = extendTaskParams(buildNodeTaskParams(spec, { stylePresetIds: styleResolved.map((s) => s.id), plan }), spec)
  const execSnapshot = encodeExecSnapshot({ spec, edges, plan })
  const now = nowMs()
  const taskIds: number[] = []
  for (let i = 0; i < variants; i += 1) {
    const [task] = await db
      .insert(genTasks)
      .values({
        projectId: canvas.projectId,
        runId: null,
        stepId: null,
        canvasNodeId: node.id,
        kind: spec.genKind,
        provider: spec.provider ?? null,
        model: spec.model ?? null,
        prompt: spec.prompt,
        params: JSON.stringify(params),
        execSnapshot,
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: genTasks.id })
    taskIds.push(task!.id)
  }
  emitCanvasChanged(canvas, node.id)
  for (const id of taskIds) {
    void runCanvasTask(id).catch((err) => log.error(`canvas task ${id} crashed: ${(err as Error).message}`))
  }
  return { taskId: taskIds[0]!, taskIds }
}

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
      await serializedResumeWrite(() =>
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
  let currentFp: EndpointFingerprint
  try {
    currentFp = await resolveCanvasSpecFingerprint(resolved.input.spec)
  } catch {
    return ENDPOINT_RECOVERY_UNVERIFIED_MSG
  }
  const match = classifyEndpointFingerprint(task.params, { provider: task.provider, model: task.model }, currentFp)
  if (match === 'mismatch') return ENDPOINT_RECOVERY_CHANGED_MSG
  if (match === 'unverified') return ENDPOINT_RECOVERY_UNVERIFIED_MSG
  return null
}

/**
 * 启动恢复：仅处理画布任务（canvasNodeId 非空）：
 * - pending → 保持 pending 重新入队；
 * - processing 且持受理号且 kind∈image/video → 置回 pending 续跑（保留 taskId / attempts）；
 * - 其余 processing → failed「提交在途无受理号，结果未知，待人工核对」。
 */
export async function recoverCanvasTasks(): Promise<{ failed: number; resumed: number; requeued: number }> {
  const now = nowMs()
  const rows = await db
    .select()
    .from(genTasks)
    .where(and(isNotNull(genTasks.canvasNodeId), inArray(genTasks.status, ['pending', 'processing'])))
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
 * 一键停止全部：该画布全部 pending/processing 任务 → cancelled
 * （复刻 tasks.ts 单任务取消语义：errorMsg='user cancelled' + completedAt）；返回停止数。
 */
export async function cancelCanvasTasks(canvas: Canvas): Promise<{ cancelled: number }> {
  const now = nowMs()
  const targets = await db
    .select({ id: genTasks.id })
    .from(genTasks)
    .innerJoin(canvasNodes, eq(genTasks.canvasNodeId, canvasNodes.id))
    .where(and(eq(canvasNodes.canvasId, canvas.id), inArray(genTasks.status, ['pending', 'processing'])))
  if (targets.length > 0) {
    await db
      .update(genTasks)
      .set({ status: 'cancelled', errorMsg: 'user cancelled', completedAt: now, updatedAt: now })
      .where(inArray(genTasks.id, targets.map((t) => t.id)))
    emitCanvasChanged(canvas)
  }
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
    currentFp = await resolveCanvasSpecFingerprint(resolved.input.spec)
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
  void runCanvasTask(taskId).catch((err) => log.error(`canvas task ${taskId} crashed: ${(err as Error).message}`))
  return { ok: true }
}

/** 画布续跑入口：整个校验+认领事务串行执行，避免并发请求在单连接上互相触发 SQLITE_BUSY */
export function resumeCanvasTask(taskId: number): Promise<{ ok: true }> {
  return serializedResumeWrite(() => resumeCanvasTaskInner(taskId))
}
