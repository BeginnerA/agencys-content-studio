/**
 * 画布执行的动态模板与 run 落库：
 * - 一次执行（单节点 / 选区 / 整画布）= 一个 pipeline_run，模板 key 固定为 canvas-exec、不落 YAML，
 *   template_snapshot 冻结当前 {nodes, edges, spec} 子图；
 * - 画布节点 = 步骤：stepKey 由节点 id 派生 canvas_node_<id>，actionKey 按 genKind 映射到
 *   ai_image / ai_video / tts / ai_text / ffmpeg_merge；步骤实现由画布执行模块按 run.templateKey 注入；
 * - 画布边 = 步骤依赖（仅纳入本次执行的节点之间成依赖），端口（reference/first_frame/last_frame/source/
 *   prompt/video/audio/text）在步骤输入里冻结为 canvas_ports；
 * - 变体 1-4 由同一步骤下多条 gen_tasks 承载，任务行建 run/step 归属与执行快照，随后由引擎调度。
 */
import { and, eq } from 'drizzle-orm'
import { db } from '../../../db'
import { genTasks, pipelineRuns, pipelineSteps, type Canvas, type CanvasNode, type PipelineRun } from '../../../db/schema'
import { createLogger } from '../../../logger'
import { engine, onRunSettled, settleDanglingSteps } from '../../../pipeline/engine'
import { makeCreateTask } from '../../../pipeline/context'
import type { Template, TemplateStepDef } from '../../../pipeline/types'
import { emitStudioEvent } from '../../events'
import type { EndpointSelector } from '../../endpoint-pin'
import { resumeClaimWrite } from '../../run-resume'
import type { InputPlan } from '../spec'
import { emitCanvasChanged, nowMs } from './video'

const log = createLogger('creation-gen')

export const CANVAS_EXEC_TEMPLATE_KEY = 'canvas-exec' // tpl-ref-ok 内置动态模板不落 YAML，模板体由执行时冻结进 template_snapshot

export const UNEXECUTED_TASK_ERROR = '所属运行已失败，步骤未执行'

export const CANVAS_ACTION_BY_GEN_KIND: Readonly<Record<string, string>> = {
  image: 'ai_image',
  video: 'ai_video',
  audio: 'tts',
  llm: 'ai_text',
  compose: 'ffmpeg_merge',
}

export function canvasStepKey(nodeId: number): string {
  return `canvas_node_${nodeId}`
}

export function canvasActionKeyOf(genKind: string): string {
  return CANVAS_ACTION_BY_GEN_KIND[genKind] ?? 'ai_image'
}

export interface CanvasRunEntry {
  node: CanvasNode
  spec: { genKind: string; prompt: string; provider?: string | null; model?: string | null }
  /**
   * 节点生效的端点择优入参（`spec.provider/model` > 项目设置 / 集级热调），由预检解算。
   * 任务行的 provider/model 记它：提交前（无端点指纹）这两列就是续跑核验与台账的唯一依据，
   * 只记节点写的值会把「设置轴选的实例」这条真实意图抹掉。
   */
  choice: EndpointSelector | null
  canvas: Canvas
  plan: InputPlan
  edges: Array<{ from: number; to: number; port: string }>
  params: string
  execSnapshot: string
  variants: number
}

export interface CanvasRunStarted {
  nodeId: number
  taskId: number
  taskIds: number[]
}

interface CanvasExecTemplate extends Template {
  canvas: {
    canvasId: number
    projectId: number
    nodes: Array<{ id: number; kind: string; rawSpec: string | null; spec: unknown }>
    edges: Array<{ from: number; to: number; port: string }>
    spec: unknown
  }
}

function buildTemplate(entries: CanvasRunEntry[], includedIds: Set<number>): CanvasExecTemplate {
  const edges: Array<{ from: number; to: number; port: string }> = []
  const seenEdge = new Set<string>()
  for (const e of entries) {
    for (const edge of e.edges) {
      const k = `${edge.from}|${edge.to}|${edge.port}`
      if (seenEdge.has(k)) continue
      seenEdge.add(k)
      edges.push({ from: edge.from, to: edge.to, port: edge.port })
    }
  }
  const depEdges = edges.filter((e) => e.from !== e.to && includedIds.has(e.from) && includedIds.has(e.to))
  const steps: TemplateStepDef[] = entries.map((e) => {
    const ports: Record<string, Array<{ from: number }>> = {}
    for (const edge of e.edges) {
      const list = ports[edge.port] ?? []
      list.push({ from: edge.from })
      ports[edge.port] = list
    }
    return {
      key: canvasStepKey(e.node.id),
      action: canvasActionKeyOf(e.spec.genKind),
      title: e.node.title ?? `节点 #${e.node.id}`,
      inputs: {
        canvas_node: e.node.id,
        canvas_canvas: e.canvas.id,
        canvas_variants: e.variants,
        canvas_ports: ports,
      },
      after: depEdges.filter((d) => d.to === e.node.id).map((d) => canvasStepKey(d.from)),
    }
  })
  const first = entries[0]!
  return {
    key: CANVAS_EXEC_TEMPLATE_KEY,
    version: 1,
    name: '画布执行',
    genre: 'creation',
    inputs: [],
    defaults: {},
    steps,
    canvas: {
      canvasId: first.canvas.id,
      projectId: first.canvas.projectId,
      nodes: entries.map((e) => ({ id: e.node.id, kind: e.node.kind, rawSpec: e.node.spec, spec: e.spec })),
      edges,
      spec: entries.length === 1 ? entries[0]!.spec : entries.map((e) => ({ nodeId: e.node.id, spec: e.spec })),
    },
  }
}

/**
 * 建一个画布执行 run：冻结模板快照、预建步骤行与变体任务行（任务行同步可读），再交给引擎调度。
 * 调用方已完成 preflightNode / busy / problems 检查与任务参数组装。
 */
export async function createCanvasRun(entries: CanvasRunEntry[]): Promise<{ runId: number; started: CanvasRunStarted[] }> {
  if (entries.length === 0) throw new Error('画布执行缺少目标节点')
  const includedIds = new Set(entries.map((e) => e.node.id))
  const template = buildTemplate(entries, includedIds)
  const t = nowMs()
  const result = await resumeClaimWrite(() =>
    db.transaction(async (tx) => {
      const run = (
        await tx
          .insert(pipelineRuns)
          .values({
            projectId: entries[0]!.canvas.projectId,
            templateKey: CANVAS_EXEC_TEMPLATE_KEY,
            status: 'queued',
            input: '{}',
            templateSnapshot: JSON.stringify(template),
            chainKind: 'route',
            createdAt: t,
            updatedAt: t,
          })
          .returning()
      )[0] as PipelineRun
      const started: CanvasRunStarted[] = []
      for (let seq = 0; seq < entries.length; seq += 1) {
        const e = entries[seq]!
        const step = (
          await tx
            .insert(pipelineSteps)
            .values({
              runId: run.id,
              seq,
              stepKey: canvasStepKey(e.node.id),
              actionKey: canvasActionKeyOf(e.spec.genKind),
              title: e.node.title ?? `节点 #${e.node.id}`,
              status: 'pending',
              attempts: 0,
              createdAt: t,
              updatedAt: t,
            })
            .returning()
        )[0]!
        const taskIds: number[] = []
        const createTask = makeCreateTask({ id: run.id, projectId: e.canvas.projectId }, { id: step.id })
        for (let i = 0; i < e.variants; i += 1) {
          const task = await createTask({
            kind: e.spec.genKind,
            // 择优结果优先（节点值本就在它之上生效），轴上不带值的通道（配音型号、合成/LLM 无择优）回落节点声明
            provider: e.choice?.provider ?? e.spec.provider ?? null,
            model: e.choice?.model ?? e.spec.model ?? null,
            prompt: e.spec.prompt,
            params: e.params,
            canvasNodeId: e.node.id,
            execSnapshot: e.execSnapshot,
            tx,
          })
          taskIds.push(task.id)
        }
        started.push({ nodeId: e.node.id, taskId: taskIds[0]!, taskIds })
      }
      return { runId: run.id, started }
    }),
  )
  const canvas = entries[0]!.canvas
  emitCanvasChanged(canvas, entries.length === 1 ? entries[0]!.node.id : undefined)
  engine.startRun(result.runId)
  return result
}

/**
 * 失败收敛清扫：引擎遇到首个失败步骤即终止 run，并发批次外的节点不会被调度，
 * 其预建任务行会滞留 pending，而画布节点状态直读最新任务 → 永久 busy、无法重跑。
 * run 终态后把未执行的 pending 任务置 failed（续跑经 resetRunForResume 归零重排队），并补齐悬空步骤。
 */
async function settleFailedCanvasRun(runId: number): Promise<void> {
  const run = (
    await db
      .select({
        templateKey: pipelineRuns.templateKey,
        status: pipelineRuns.status,
        projectId: pipelineRuns.projectId,
        templateSnapshot: pipelineRuns.templateSnapshot,
      })
      .from(pipelineRuns)
      .where(eq(pipelineRuns.id, runId))
      .limit(1)
  )[0]
  if (!run || run.templateKey !== CANVAS_EXEC_TEMPLATE_KEY || run.status !== 'failed') return
  const settledSteps = await settleDanglingSteps(runId)
  const t = nowMs()
  const updated = await db
    .update(genTasks)
    .set({ status: 'failed', errorMsg: UNEXECUTED_TASK_ERROR, completedAt: t, updatedAt: t })
    .where(and(eq(genTasks.runId, runId), eq(genTasks.status, 'pending')))
    .returning({ id: genTasks.id })
  const snapshot = run.templateSnapshot
  let canvasId: number | undefined
  try {
    canvasId = (JSON.parse(snapshot ?? '{}') as { canvas?: { canvasId?: number } }).canvas?.canvasId
  } catch {
    canvasId = undefined
  }
  if (canvasId !== undefined) {
    emitStudioEvent({ type: 'canvas.changed', canvasId, projectId: run.projectId })
  }
  if (settledSteps || updated.length) {
    log.info(`canvas run ${runId} 失败清扫：悬空步骤 ${settledSteps}，未执行任务 ${updated.length}`)
  }
}

onRunSettled((runId) => {
  void settleFailedCanvasRun(runId).catch((err) => log.warn(`canvas run ${runId} 失败清扫异常`, { error: (err as Error).message }))
})
