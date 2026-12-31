/**
 * 画布创作 Agent 工具执行体：一律调用既有画布服务（addGenNode / addEdge / runCanvasNodes 等），
 * 不复制业务判定；每次写操作后广播 canvas.changed 让画布页实时对账。
 * 工具失败返回 { ok:false, error:{ code, message } } 交给模型自行改道；预算阻断原样上抛由循环收口。
 */
import { and, desc, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { assets, canvasNodes, genTasks } from '../../db/schema'
import type { Canvas } from '../../db/schema'
import { BudgetBlockedError } from '../budget'
import { addAssetNode, addGenNode, addTextNode, findNode, updateNode, type NodePatch } from '../creation/nodes'
import { addEdge } from '../creation/edges'
import { arrangeNodes, deleteNodes, runCanvasNodes } from '../creation/ops'
import { cancelCanvasTasks } from '../creation/gen'
import { emitCanvasChanged } from '../creation/gen/video'
import {
  EDGE_PORTS,
  GEN_KINDS,
  parseNodeSpec,
  parseTextSpec,
  safeParseSpec,
  type GenKind,
  type NodeSpec,
} from '../creation/spec'
import { ARRANGE_MODES } from '../creation/ops'
import { CANVAS_AGENT_WAIT_DEFAULT_SECONDS, CANVAS_AGENT_WAIT_MAX_SECONDS, CANVAS_AGENT_WAIT_POLL_MS } from './contract'
import { buildAgentCanvasSnapshot } from './snapshot'
import { CANVAS_AGENT_TOOL_NAMES, GEN_SPEC_FIELDS } from './tools'

export interface CanvasToolContext {
  canvas: Canvas
  projectId: number
  /** 取消检查：wait_nodes 的长轮询每轮询问一次 */
  isCancelled?: () => boolean
}

export interface CanvasToolFailure {
  ok: false
  error: { code: string; message: string }
}

export interface CanvasToolSuccess {
  ok: true
  [key: string]: unknown
}

export type CanvasToolResult = CanvasToolSuccess | CanvasToolFailure

function failTool(code: string, message: string): CanvasToolFailure {
  return { ok: false, error: { code, message } }
}

/** 工具参数不合法：dispatcher 统一转成 bad_arguments 回执 */
class ToolArgError extends Error {}

const ASSET_KINDS = ['image', 'video', 'audio', 'text'] as const
const ACTIVE_TASK_STATUSES = ['pending', 'processing']

function requirePositiveInt(value: unknown, label: string): number {
  const n = Number(value)
  if (!Number.isInteger(n) || n <= 0) throw new ToolArgError(`${label} 需为正整数`)
  return n
}

function requirePositiveIntArray(value: unknown, label: string): number[] {
  if (!Array.isArray(value) || value.length === 0) throw new ToolArgError(`${label} 需为非空正整数数组`)
  const ids = [...new Set(value.map(Number))]
  if (ids.some((n) => !Number.isInteger(n) || n <= 0)) throw new ToolArgError(`${label} 需为非空正整数数组`)
  return ids
}

/** 显式坐标：x/y 同时给或同时省（省的走自动网格落位） */
function explicitPos(args: Record<string, unknown>): { x: number; y: number } | null {
  const hasX = args['x'] !== undefined && args['x'] !== null
  const hasY = args['y'] !== undefined && args['y'] !== null
  if (!hasX && !hasY) return null
  if (!hasX || !hasY) throw new ToolArgError('x 与 y 需同时给出（或都省略自动落位）')
  const x = Number(args['x'])
  const y = Number(args['y'])
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new ToolArgError('坐标 x/y 需为数字')
  return { x, y }
}

/** 新节点的自动落位：按现有节点数排成 4 列网格，之后可用 arrange_nodes 整理 */
async function autoPosition(canvas: Canvas): Promise<{ x: number; y: number }> {
  const rows = await db
    .select({ id: canvasNodes.id })
    .from(canvasNodes)
    .where(eq(canvasNodes.canvasId, canvas.id))
  const i = rows.length
  return { x: 80 + (i % 4) * 340, y: 80 + Math.floor(i / 4) * 260 }
}

async function resolvePos(canvas: Canvas, args: Record<string, unknown>): Promise<{ x: number; y: number }> {
  return explicitPos(args) ?? autoPosition(canvas)
}

/** 把工具参数里的 gen 规格字段并到基准规格上，再用 parseNodeSpec 校验（与建/改节点同一份规则） */
function mergeGenSpec(args: Record<string, unknown>, base: NodeSpec): NodeSpec {
  const out: Record<string, unknown> = { ...base }
  if ('genKind' in args && args['genKind'] !== undefined) out['genKind'] = args['genKind']
  for (const key of GEN_SPEC_FIELDS) {
    if (key in args && args[key] !== undefined) out[key] = args[key]
  }
  try {
    return parseNodeSpec(out)
  } catch (error) {
    throw new ToolArgError(error instanceof Error ? error.message : String(error))
  }
}

// ---------- 只读工具 ----------

async function getCanvasStateAction(canvas: Canvas): Promise<CanvasToolResult> {
  const snapshot = await buildAgentCanvasSnapshot(canvas.id, { clip: 1500, maxNodes: 200 })
  if (!snapshot) return failTool('not_found', '画布不存在或已删除')
  return { ok: true, ...snapshot }
}

async function listAssetsAction(canvas: Canvas, args: Record<string, unknown>): Promise<CanvasToolResult> {
  const kind = args['kind']
  if (kind !== undefined && kind !== null && (typeof kind !== 'string' || !(ASSET_KINDS as readonly string[]).includes(kind))) {
    throw new ToolArgError(`kind 需为 ${ASSET_KINDS.join(' / ')} 之一`)
  }
  const rawLimit = args['limit'] === undefined || args['limit'] === null ? 30 : Number(args['limit'])
  if (!Number.isInteger(rawLimit) || rawLimit < 1) throw new ToolArgError('limit 需为正整数')
  const conds = [eq(assets.projectId, canvas.projectId), isNull(assets.deletedAt)]
  if (typeof kind === 'string') conds.push(eq(assets.kind, kind))
  const rows = await db
    .select({
      id: assets.id,
      name: assets.name,
      kind: assets.kind,
      purpose: assets.purpose,
      mime: assets.mime,
      duration: assets.duration,
      createdAt: assets.createdAt,
    })
    .from(assets)
    .where(and(...conds))
    .orderBy(desc(assets.id))
    .limit(Math.min(100, rawLimit))
  return {
    ok: true,
    assets: rows.map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      purpose: r.purpose,
      mime: r.mime,
      duration: r.duration,
      created_at: r.createdAt,
    })),
  }
}

// ---------- 写工具 ----------

async function addTextNodeAction(canvas: Canvas, args: Record<string, unknown>): Promise<CanvasToolResult> {
  const text = args['text']
  if (typeof text !== 'string') throw new ToolArgError('text 需为字符串')
  parseTextSpec({ text })
  const pos = await resolvePos(canvas, args)
  const node = await addTextNode(canvas, { text }, pos.x, pos.y, args['title'])
  if (args['seq'] !== undefined && args['seq'] !== null) await updateNode(node.id, { seq: args['seq'] })
  emitCanvasChanged(canvas, node.id)
  return { ok: true, node_id: node.id, kind: 'text', x: pos.x, y: pos.y }
}

async function addGenNodeAction(canvas: Canvas, args: Record<string, unknown>): Promise<CanvasToolResult> {
  const genKind = args['genKind']
  if (typeof genKind !== 'string' || !(GEN_KINDS as readonly string[]).includes(genKind)) {
    throw new ToolArgError(`genKind 需为 ${GEN_KINDS.join(' / ')} 之一`)
  }
  const base: NodeSpec = {
    genKind: genKind as GenKind,
    prompt: typeof args['prompt'] === 'string' ? args['prompt'] : '',
  }
  const spec = mergeGenSpec(args, base)
  const pos = await resolvePos(canvas, args)
  const node = await addGenNode(canvas, spec, pos.x, pos.y, args['title'])
  if (args['seq'] !== undefined && args['seq'] !== null) await updateNode(node.id, { seq: args['seq'] })
  emitCanvasChanged(canvas, node.id)
  const snap = await buildAgentCanvasSnapshot(canvas.id, { clip: 200 })
  const view = snap?.nodes.find((n) => n.id === node.id)
  return {
    ok: true,
    node_id: node.id,
    kind: 'gen',
    gen_kind: spec.genKind,
    x: pos.x,
    y: pos.y,
    ...(view?.problems ? { problems: view.problems } : {}),
  }
}

async function addAssetNodeAction(canvas: Canvas, args: Record<string, unknown>): Promise<CanvasToolResult> {
  const assetId = requirePositiveInt(args['assetId'], 'assetId')
  const pos = await resolvePos(canvas, args)
  const node = await addAssetNode(canvas, assetId, pos.x, pos.y, args['title'])
  emitCanvasChanged(canvas, node.id)
  return { ok: true, node_id: node.id, kind: 'asset', asset_id: assetId, x: pos.x, y: pos.y }
}

async function updateNodeAction(canvas: Canvas, args: Record<string, unknown>): Promise<CanvasToolResult> {
  const nodeId = requirePositiveInt(args['node_id'], 'node_id')
  const node = await findNode(nodeId)
  if (!node || node.canvasId !== canvas.id) throw new ToolArgError(`节点 #${nodeId} 不存在或不属于当前画布`)
  const patch: NodePatch = {}
  if (args['title'] !== undefined) patch.title = args['title']
  if (args['x'] !== undefined) patch.x = args['x']
  if (args['y'] !== undefined) patch.y = args['y']
  if (args['seq'] !== undefined) patch.seq = args['seq']
  const hasSpecField = GEN_SPEC_FIELDS.some((key) => key in args && args[key] !== undefined)
  const hasText = 'text' in args && args['text'] !== undefined
  if (node.kind === 'gen') {
    if (hasText) throw new ToolArgError('生成节点不用 text 字段：提示词请用 prompt')
    if (hasSpecField) {
      const cur = safeParseSpec(node.spec)
      if (!cur.spec) throw new ToolArgError(`节点 #${nodeId} 的规格损坏，无法修改：${cur.error ?? '解析失败'}`)
      patch.spec = mergeGenSpec(args, cur.spec)
    }
  } else if (node.kind === 'text') {
    if (hasSpecField) {
      if ('prompt' in args && args['prompt'] !== undefined) throw new ToolArgError('文本节点不用 prompt 字段：正文请用 text')
      throw new ToolArgError('文本节点只支持改 text 与标题 / 位置 / 序号')
    }
    if (hasText) {
      if (typeof args['text'] !== 'string') throw new ToolArgError('text 需为字符串')
      patch.spec = parseTextSpec({ text: args['text'] })
    }
  } else if (hasSpecField || hasText) {
    throw new ToolArgError('仅文本节点与生成节点可修改内容字段')
  }
  if (Object.keys(patch).length === 0) throw new ToolArgError('没有可修改的字段')
  await updateNode(nodeId, patch)
  emitCanvasChanged(canvas, nodeId)
  const result: CanvasToolResult = { ok: true, node_id: nodeId, updated: Object.keys(patch) }
  if (node.kind === 'gen' && patch.spec) {
    const snap = await buildAgentCanvasSnapshot(canvas.id, { clip: 200 })
    const view = snap?.nodes.find((n) => n.id === nodeId)
    if (view?.problems) result['problems'] = view.problems
  }
  return result
}

async function connectNodesAction(canvas: Canvas, args: Record<string, unknown>): Promise<CanvasToolResult> {
  const from = requirePositiveInt(args['from'], 'from')
  const to = requirePositiveInt(args['to'], 'to')
  const port = args['port']
  if (typeof port !== 'string' || !(EDGE_PORTS as readonly string[]).includes(port)) {
    throw new ToolArgError(`port 需为 ${EDGE_PORTS.join(' / ')} 之一`)
  }
  const edge = await addEdge(canvas, from, to, port)
  emitCanvasChanged(canvas)
  return { ok: true, edge_id: edge.id, from: edge.from, to: edge.to, port: edge.port }
}

async function deleteNodesAction(canvas: Canvas, args: Record<string, unknown>): Promise<CanvasToolResult> {
  const ids = requirePositiveIntArray(args['node_ids'], 'node_ids')
  const out = await deleteNodes(canvas, ids)
  emitCanvasChanged(canvas)
  return { ok: true, deleted: out.deleted, edges: out.edges }
}

async function arrangeNodesAction(canvas: Canvas, args: Record<string, unknown>): Promise<CanvasToolResult> {
  const mode = args['mode'] === undefined || args['mode'] === null ? 'layered' : args['mode']
  if (typeof mode !== 'string' || !(ARRANGE_MODES as readonly string[]).includes(mode)) {
    throw new ToolArgError(`mode 非法：可选 ${ARRANGE_MODES.join(' / ')}`)
  }
  const nodeIds = args['node_ids'] === undefined || args['node_ids'] === null ? undefined : requirePositiveIntArray(args['node_ids'], 'node_ids')
  const out = await arrangeNodes(canvas, { mode, ...(nodeIds ? { nodeIds } : {}) })
  emitCanvasChanged(canvas)
  return { ok: true, updated: out.updated, positions: out.positions }
}

async function runNodesAction(canvas: Canvas, args: Record<string, unknown>): Promise<CanvasToolResult> {
  const nodeIds = args['node_ids'] === undefined || args['node_ids'] === null ? undefined : requirePositiveIntArray(args['node_ids'], 'node_ids')
  let variants: number | undefined
  if (args['variants'] !== undefined && args['variants'] !== null) {
    variants = Number(args['variants'])
    if (!Number.isInteger(variants) || variants < 1 || variants > 4) throw new ToolArgError('variants 需为 1-4 的整数')
  }
  const onlyFailed = args['only_failed']
  if (onlyFailed !== undefined && onlyFailed !== null && typeof onlyFailed !== 'boolean') {
    throw new ToolArgError('only_failed 需为布尔值')
  }
  const out = await runCanvasNodes(canvas, {
    ...(nodeIds ? { nodeIds } : {}),
    ...(variants !== undefined ? { variants } : {}),
    ...(onlyFailed === true ? { onlyFailed: true } : {}),
  })
  let hint: string
  if (out.started.length > 0 && out.skipped.length > 0) hint = '已入队的任务请用 wait_nodes 等待；skipped 里的节点按 problems 补齐后重新 run_nodes'
  else if (out.started.length > 0) hint = '任务已入队，请调用 wait_nodes 等待任务落定'
  else if (out.skipped.length > 0) hint = '没有节点入队：按 skipped 里的 problems 补齐后重新调用 run_nodes'
  else hint = '画布上没有可执行的生成节点'
  return { ok: true, run_id: out.runId, started: out.started, skipped: out.skipped, hint }
}

interface NodeTaskStatusView {
  node_id: number
  status: string
  latest_task_id: number | null
  result_asset_id: number | null
  last_success_asset_id: number | null
  error: string | null
}

async function nodeTaskStatuses(nodeIds: number[]): Promise<NodeTaskStatusView[]> {
  if (nodeIds.length === 0) return []
  const rows = await db
    .select({
      id: genTasks.id,
      canvasNodeId: genTasks.canvasNodeId,
      status: genTasks.status,
      resultAssetId: genTasks.resultAssetId,
      errorMsg: genTasks.errorMsg,
    })
    .from(genTasks)
    .where(inArray(genTasks.canvasNodeId, nodeIds))
    .orderBy(desc(genTasks.id))
  const latest = new Map<number, (typeof rows)[number]>()
  const lastSuccess = new Map<number, number>()
  for (const row of rows) {
    if (row.canvasNodeId == null) continue
    if (!latest.has(row.canvasNodeId)) latest.set(row.canvasNodeId, row)
    if (!lastSuccess.has(row.canvasNodeId) && row.status === 'succeeded' && row.resultAssetId != null) {
      lastSuccess.set(row.canvasNodeId, row.resultAssetId)
    }
  }
  return nodeIds.map((nodeId) => {
    const t = latest.get(nodeId)
    return {
      node_id: nodeId,
      status: t?.status ?? 'idle',
      latest_task_id: t?.id ?? null,
      result_asset_id: t?.resultAssetId ?? null,
      last_success_asset_id: lastSuccess.get(nodeId) ?? null,
      error: t?.errorMsg ?? null,
    }
  })
}

async function canvasGenNodeIds(canvas: Canvas): Promise<number[]> {
  const rows = await db
    .select({ id: canvasNodes.id })
    .from(canvasNodes)
    .where(and(eq(canvasNodes.canvasId, canvas.id), eq(canvasNodes.kind, 'gen')))
  return rows.map((r) => r.id)
}

async function assertNodesOnCanvas(canvas: Canvas, ids: number[], label: string): Promise<void> {
  if (ids.length === 0) return
  const rows = await db
    .select({ id: canvasNodes.id })
    .from(canvasNodes)
    .where(and(eq(canvasNodes.canvasId, canvas.id), inArray(canvasNodes.id, ids)))
  const owned = new Set(rows.map((r) => r.id))
  const missing = ids.filter((id) => !owned.has(id))
  if (missing.length) throw new ToolArgError(`${label} 中的节点 #${missing.join('、#')} 不存在或不属于当前画布`)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitNodesAction(canvas: Canvas, args: Record<string, unknown>, ctx: CanvasToolContext): Promise<CanvasToolResult> {
  let nodeIds: number[]
  if (args['node_ids'] === undefined || args['node_ids'] === null) {
    nodeIds = await canvasGenNodeIds(canvas)
  } else {
    nodeIds = requirePositiveIntArray(args['node_ids'], 'node_ids')
    await assertNodesOnCanvas(canvas, nodeIds, 'node_ids')
  }
  const rawTimeout = args['timeout_seconds'] === undefined || args['timeout_seconds'] === null
    ? CANVAS_AGENT_WAIT_DEFAULT_SECONDS
    : Number(args['timeout_seconds'])
  if (!Number.isFinite(rawTimeout) || rawTimeout < 1) {
    throw new ToolArgError(`timeout_seconds 需为 1-${CANVAS_AGENT_WAIT_MAX_SECONDS} 的秒数`)
  }
  const timeoutSeconds = Math.min(CANVAS_AGENT_WAIT_MAX_SECONDS, Math.floor(rawTimeout))
  const deadline = Date.now() + timeoutSeconds * 1000
  for (;;) {
    if (ctx.isCancelled?.()) return failTool('cancelled', '本轮已取消')
    const statuses = await nodeTaskStatuses(nodeIds)
    const busy = statuses.some((s) => ACTIVE_TASK_STATUSES.includes(s.status))
    if (!busy) return { ok: true, settled: true, nodes: statuses }
    if (Date.now() >= deadline) {
      return {
        ok: true,
        settled: false,
        timed_out: true,
        nodes: statuses,
        hint: '仍有任务在进行中，请再次调用 wait_nodes 继续等待',
      }
    }
    await sleep(CANVAS_AGENT_WAIT_POLL_MS)
  }
}

async function cancelTasksAction(canvas: Canvas): Promise<CanvasToolResult> {
  const out = await cancelCanvasTasks(canvas)
  return { ok: true, cancelled: out.cancelled }
}

export async function executeCanvasTool(
  ctx: CanvasToolContext,
  name: string,
  rawArguments: unknown,
): Promise<CanvasToolResult> {
  let args: Record<string, unknown> = {}
  if (typeof rawArguments === 'string' && rawArguments.trim()) {
    try {
      const parsed = JSON.parse(rawArguments) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return failTool('bad_arguments', '工具参数必须是 JSON 对象')
      }
      args = parsed as Record<string, unknown>
    } catch {
      return failTool('bad_arguments', `工具参数不是有效 JSON 对象：${rawArguments.slice(0, 200)}`)
    }
  } else if (rawArguments && typeof rawArguments === 'object' && !Array.isArray(rawArguments)) {
    args = rawArguments as Record<string, unknown>
  }
  if (!CANVAS_AGENT_TOOL_NAMES.includes(name)) {
    return failTool('unknown_tool', `未知工具「${name}」；可用工具：${CANVAS_AGENT_TOOL_NAMES.join(' / ')}`)
  }
  try {
    switch (name) {
      case 'get_canvas_state':
        return await getCanvasStateAction(ctx.canvas)
      case 'list_assets':
        return await listAssetsAction(ctx.canvas, args)
      case 'add_text_node':
        return await addTextNodeAction(ctx.canvas, args)
      case 'add_gen_node':
        return await addGenNodeAction(ctx.canvas, args)
      case 'add_asset_node':
        return await addAssetNodeAction(ctx.canvas, args)
      case 'update_node':
        return await updateNodeAction(ctx.canvas, args)
      case 'connect_nodes':
        return await connectNodesAction(ctx.canvas, args)
      case 'delete_nodes':
        return await deleteNodesAction(ctx.canvas, args)
      case 'arrange_nodes':
        return await arrangeNodesAction(ctx.canvas, args)
      case 'run_nodes':
        return await runNodesAction(ctx.canvas, args)
      case 'wait_nodes':
        return await waitNodesAction(ctx.canvas, args, ctx)
      case 'cancel_tasks':
        return await cancelTasksAction(ctx.canvas)
      default:
        return failTool('unknown_tool', `未知工具「${name}」`)
    }
  } catch (error) {
    if (error instanceof BudgetBlockedError) throw error
    if (error instanceof ToolArgError) return failTool('bad_arguments', error.message)
    return failTool('action_failed', error instanceof Error ? error.message : String(error))
  }
}
