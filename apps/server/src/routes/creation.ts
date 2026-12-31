import { Hono, type Context } from 'hono'
import { eq } from 'drizzle-orm'
import { db } from '../db'
import type { CanvasNode } from '../db/schema'
import { characters, projects } from '../db/schema'
import { assertRefAssetsForScope } from '../services/global-pool'
import { attachRefAssetsById } from '../services/character'
import {
  addAssetNode,
  addEdge,
  addEntityNode,
  addGenNode,
  addRunNode,
  addStage3dNode,
  addTextNode,
  addVariantNode,
  assertRestorableSource,
  branchSnapshot,
  buildCanvasDoc,
  buildTemplateDraft,
  claimNodeTasks,
  createCanvas,
  createSnapshot,
  deleteEdge,
  deleteNode,
  deleteSnapshot,
  diffSnapshotAgainst,
  duplicateCanvas,
  extractTextNode,
  findCanvas,
  findNode,
  listCanvases,
  listSnapshots,
  purgeCanvas,
  restoreCanvas,
  restoreSnapshot,
  SnapshotConflictError,
  softDeleteCanvas,
  tryRunTemplate,
  TemplateTryError,
  updateCanvas,
  updateNode,
} from '../services/creation'
import { cancelCanvasTasks, extractNodeFrame, previewCanvasRun, startCanvasNodeRun } from '../services/creation/gen'
import { createGroup, deleteGroup, GroupError, updateGroup } from '../services/creation/groups'
import { exportCanvas } from '../services/creation/export'
import { canvasAdvice } from '../services/creation/advice'
import { arrangeNodes, batchNodes, chainNodes, copyNodes, deleteNodes, promptExpandNode, runCanvasNodes } from '../services/creation/ops'
import { copyNodesToCanvas } from '../services/creation/copy-to'
import { buildCanvasSvg } from '../services/creation/export-svg'
import { writeTextAsset } from '../services/storage'
import { LlmNotConfiguredError } from '../services/llm'
import { HttpError, h, idParam, notFound } from './helpers'

/**
 * 创作画布路由（14 枚 + 9 枚 + 14 枚 = 37 枚）：
 * - 文档 CRUD：画布/节点/边（服务端全量校验——端口矩阵 v2 / 环检测 / 项目域资产 / from 侧类型）；
 * - 节点类型扩展：text / entity / run（全型节点建/改/删）；extract 文本提取；
 * - 批量操控：batch（预校验回滚）/ delete / copy / chain（规则串联）/ arrange（整理·对齐·分布）/ canvases/run（批量执行）；
 * - 执行入口 run（variants 1-4 超集；readiness 不过 → 400 附问题清单）；单任务取消复用 POST /tasks/:id/cancel；
 * canvases/:id/tasks/cancel 一键停止全部；
 * - 产出与辅助：export（zip 打包 → archive 资产）/ prompt-expand（AI 扩写，未配置 LLM → 400 引导 Settings）；
 * - 快赢：extract-frame（视频抽帧 → asset 节点）/ run-preview（执行成本预估）；
 * - 安全：DELETE 软删 + 回收站（trash 列表 / restore / purge）+ 文档快照（snapshots 创建/列表/恢复/删除）；
 * - 快照扩展：diff（快照 ↔ live/快照 字段级差异）+ branch（从快照分支为新画布）；组嵌套（groupIds/parentId 透传）；
 * - 建议式编排：advice（确定性摘要 + LLM 建议；未配置 → 400 llm_unavailable；仅建议不执行）；
 * - 深度：template-try（模板试跑建 run）；规模：groups（成组 CRUD）；
 * - 沉淀：duplicate（深拷）/ template-draft（低保真导出 + 既有校验自检）；
 * - 联动：/entities/:id/ref-assets（画布产物并集挂接实体，复用 attachRefAssets）。
 */
export const creationRoutes = new Hono()

// GET /projects/:id/canvases —— 画布列表（含节点数/更新时间） ?trash=1 → 回收站列表
creationRoutes.get('/projects/:id/canvases', h(async (c) => {
  const trash = c.req.query('trash') === '1'
  const items = await listCanvases(idParam(c), { trash })
  return c.json({ items })
}))

// POST /projects/:id/canvases —— 新建画布 { name? }
creationRoutes.post('/projects/:id/canvases', h(async (c) => {
  const projectId = idParam(c)
  const exists = await db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1)
  if (!exists[0]) return notFound(c, `项目 ${projectId}`)
  const body = await readJson(c)
  const name = body['name']
  if (name !== undefined && name !== null && typeof name !== 'string') {
    throw new HttpError(400, 'bad_name', 'name 需为字符串')
  }
  const canvas = await createCanvas(projectId, typeof name === 'string' ? name : undefined)
  return c.json({ canvas }, 201)
}))

// GET /canvases/:id —— 画布文档（全量读模型：节点/边/状态派生/readiness 预检；?episode= 按集过滤）
creationRoutes.get('/canvases/:id', h(async (c) => {
  const rawEpisode = c.req.query('episode')
  let episode: number | null = null
  if (rawEpisode !== undefined && rawEpisode !== '') {
    const n = Number(rawEpisode)
    if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'bad_episode', `episode 需为正整数: ${rawEpisode}`)
    episode = n
  }
  const doc = await buildCanvasDoc(idParam(c), { episode })
  if (!doc) return notFound(c, `画布 ${c.req.param('id')}`)
  return c.json(doc)
}))

// PATCH /canvases/:id —— 改名 / 存视口 { name?, viewport? }
creationRoutes.patch('/canvases/:id', h(async (c) => {
  const body = await readJson(c)
  const canvas = await updateCanvas(idParam(c), { name: body['name'], viewport: body['viewport'] })
  if (!canvas) return notFound(c, `画布 ${c.req.param('id')}`)
  return c.json({ canvas })
}))

// DELETE /canvases/:id —— 软删入回收站（子行保留；在途任务自动取消；purge 才彻底删除）
creationRoutes.delete('/canvases/:id', h(async (c) => {
  const canvas = await findCanvas(idParam(c))
  if (!canvas) return notFound(c, `画布 ${c.req.param('id')}`)
  const row = await softDeleteCanvas(canvas)
  const { cancelled } = await cancelCanvasTasks(canvas)
  return c.json({ ok: true, mode: 'trashed', deletedAt: row.deletedAt, cancelled })
}))

// POST /canvases/:id/restore —— 回收站恢复（未在回收站 → 400 bad_state）→ { canvas }
creationRoutes.post('/canvases/:id/restore', h(async (c) => {
  const canvas = await findCanvas(idParam(c), { includeDeleted: true })
  if (!canvas) return notFound(c, `画布 ${c.req.param('id')}`)
  if (canvas.deletedAt == null) throw new HttpError(400, 'bad_state', '画布不在回收站中')
  const row = await restoreCanvas(canvas)
  return c.json({ canvas: row })
}))

// POST /canvases/:id/purge —— 彻底删除（要求先软删；级联删 nodes/edges/groups/snapshots；gen_tasks 留痕）
creationRoutes.post('/canvases/:id/purge', h(async (c) => {
  const canvas = await findCanvas(idParam(c), { includeDeleted: true })
  if (!canvas) return notFound(c, `画布 ${c.req.param('id')}`)
  if (canvas.deletedAt == null) throw new HttpError(400, 'bad_state', '仅回收站中的画布可彻底删除')
  await purgeCanvas(canvas.id)
  return c.json({ ok: true })
}))

// POST /canvases/:id/snapshots —— 创建快照 { label? }（默认「快照 N」；上限 20 满额 → 400）→ { snapshot }（201）
creationRoutes.post('/canvases/:id/snapshots', h(async (c) => {
  const id = idParam(c)
  if (!(await findCanvas(id))) return notFound(c, `画布 ${c.req.param('id')}`)
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const snap = await createSnapshot(id, body['label'])
  return c.json({ snapshot: { id: snap.id, label: snap.label, createdAt: snap.createdAt } }, 201)
}))

// GET /canvases/:id/snapshots —— 快照列表（元信息新→旧；不含 doc 全文）
creationRoutes.get('/canvases/:id/snapshots', h(async (c) => {
  const items = await listSnapshots(idParam(c))
  if (!items) return notFound(c, `画布 ${c.req.param('id')}`)
  return c.json({ items })
}))

// POST /canvases/:id/snapshots/:sid/restore —— 保留 id 重放恢复（先自动备份；id 占用冲突 → 409）
creationRoutes.post('/canvases/:id/snapshots/:sid/restore', h(async (c) => {
  try {
    const result = await restoreSnapshot(idParam(c), idParam(c, 'sid'))
    if (!result) return notFound(c, '快照')
    return c.json({ ok: true, ...result })
  } catch (err) {
    if (err instanceof SnapshotConflictError) throw new HttpError(409, 'conflict', err.message)
    throw err
  }
}))

// DELETE /canvases/:id/snapshots/:sid —— 删除快照（画布域限定；不存在/不属本画布 → 404）
creationRoutes.delete('/canvases/:id/snapshots/:sid', h(async (c) => {
  const okDel = await deleteSnapshot(idParam(c), idParam(c, 'sid'))
  if (!okDel) return notFound(c, '快照')
  return c.json({ ok: true })
}))

// GET /canvases/:id/snapshots/:sid/diff?against=live|<sid2> —— 快照 ↔ live/另一快照 字段级差异（快照缺失 → 404）
creationRoutes.get('/canvases/:id/snapshots/:sid/diff', h(async (c) => {
  const result = await diffSnapshotAgainst(idParam(c), idParam(c, 'sid'), c.req.query('against') ?? 'live')
  if (!result) return notFound(c, '快照')
  return c.json(result)
}))

// POST /canvases/:id/snapshots/:sid/branch —— 从快照分支为新画布（新 id 重放；{ name? } 缺省「{源名} 分支」）→ { canvas }（201）
creationRoutes.post('/canvases/:id/snapshots/:sid/branch', h(async (c) => {
  const body = await readJson(c)
  const canvasRow = await branchSnapshot(idParam(c), idParam(c, 'sid'), body['name'])
  if (!canvasRow) return notFound(c, '快照')
  return c.json({ canvas: canvasRow }, 201)
}))

// POST /canvases/:id/nodes —— 建节点：
//   { kind:'asset', assetId, x, y } / { kind:'gen', spec, x, y }
// { kind:'text', spec:{text}, x, y } / { kind:'entity', entityId, x, y } / { kind:'variant', entityId, referenceId, x, y }
// { kind:'run', runId, x, y } / { kind:'stage3d', stageId, x, y }
// 可选 restoreFromNodeId：撤销删除重建时认领已删节点任务历史（仅 gen；源节点须已删）→ { node, claimed }
creationRoutes.post('/canvases/:id/nodes', h(async (c) => {
  const canvas = await findCanvas(idParam(c))
  if (!canvas) return notFound(c, `画布 ${c.req.param('id')}`)
  const body = await readJson(c)
  const kind = body['kind']
  // 快照重建认领前置校验：失败 → 400 且不建节点（避免残留；文案与 claimNodeTasks 同源）
  const restoreFrom = body['restoreFromNodeId']
  const doClaim = restoreFrom !== undefined && restoreFrom !== null
  if (doClaim) {
    if (kind !== 'gen') throw new HttpError(400, 'bad_restore', '仅生成节点可认领任务历史')
    await assertRestorableSource(restoreFrom)
  }
  let node: CanvasNode
  if (kind === 'asset') {
    node = await addAssetNode(canvas, body['assetId'], body['x'], body['y'], body['title'])
  } else if (kind === 'gen') {
    node = await addGenNode(canvas, body['spec'], body['x'], body['y'], body['title'])
  } else if (kind === 'text') {
    node = await addTextNode(canvas, body['spec'], body['x'], body['y'], body['title'])
  } else if (kind === 'entity') {
    node = await addEntityNode(canvas, body['entityId'], body['x'], body['y'], body['title'])
  } else if (kind === 'variant') {
    node = await addVariantNode(canvas, body['entityId'], body['referenceId'], body['x'], body['y'], body['title'])
  } else if (kind === 'run') {
    node = await addRunNode(canvas, body['runId'], body['x'], body['y'], body['title'])
  } else if (kind === 'stage3d') {
    node = await addStage3dNode(canvas, body['stageId'], body['x'], body['y'], body['title'])
  } else {
    throw new HttpError(400, 'bad_kind', `kind 非法（asset|gen|text|entity|variant|run|stage3d）: ${String(kind)}`)
  }
  if (!doClaim) return c.json({ node }, 201)
  const claimed = await claimNodeTasks(canvas, node, restoreFrom)
  return c.json({ node, claimed }, 201)
}))

// PATCH /nodes/:id —— 更新 { x?, y?, title?, spec?, seq?, adoptedTaskId? }（spec 合法校验；gen/text 可改 spec）
creationRoutes.patch('/nodes/:id', h(async (c) => {
  const body = await readJson(c)
  const node = await updateNode(idParam(c), {
    x: body['x'],
    y: body['y'],
    title: body['title'],
    spec: body['spec'],
    seq: body['seq'],
    adoptedTaskId: body['adoptedTaskId'],
  })
  if (!node) return notFound(c, `节点 ${c.req.param('id')}`)
  return c.json({ node })
}))

// DELETE /nodes/:id —— 删节点（级联其全部连线）
creationRoutes.delete('/nodes/:id', h(async (c) => {
  const okDel = await deleteNode(idParam(c))
  if (!okDel) return notFound(c, `节点 ${c.req.param('id')}`)
  return c.json({ ok: true })
}))

// POST /nodes/:id/extract —— 提取文本节点 { x?, y? }（gen: spec.prompt；asset: 文本资产全文）
// 宽容读体：缺省位置 = 源节点右侧偏移（web 常无 body 调用）
creationRoutes.post('/nodes/:id/extract', h(async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const node = await extractTextNode(idParam(c), body['x'], body['y'])
  if (!node) return notFound(c, `节点 ${c.req.param('id')}`)
  return c.json({ node }, 201)
}))

// POST /nodes/:id/extract-frame —— 视频抽帧 { mode?, time?, count?, x?, y? }（201）
// 源：gen(video) 显示产物 / asset 节点视频资产；缺省位置 = 源节点右下偏移（宽容读体）
// mode=uniform：count 2–9 均匀多帧 → 响应追加 { nodes, assets }（node/asset = 首帧兼容）
creationRoutes.post('/nodes/:id/extract-frame', h(async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const result = await extractNodeFrame(idParam(c), {
    mode: body['mode'],
    time: body['time'],
    count: body['count'],
    x: body['x'],
    y: body['y'],
  })
  return c.json(result, 201)
}))

// POST /canvases/:id/nodes/batch —— 批量部分更新 { updates:[{id,x?,y?,title?,spec?,seq?,adoptedTaskId?}] }
//（预校验全量合法才写；spec 校验同 PATCH → 失败零写入）
creationRoutes.post('/canvases/:id/nodes/batch', h(async (c) => {
  const canvas = await findCanvas(idParam(c))
  if (!canvas) return notFound(c, `画布 ${c.req.param('id')}`)
  const body = await readJson(c)
  const { updated } = await batchNodes(canvas, body['updates'])
  return c.json({ ok: true, updated })
}))

// POST /canvases/:id/nodes/delete —— 批量删除 { ids }（级联边）→ { deleted, edges }
creationRoutes.post('/canvases/:id/nodes/delete', h(async (c) => {
  const canvas = await findCanvas(idParam(c))
  if (!canvas) return notFound(c, `画布 ${c.req.param('id')}`)
  const body = await readJson(c)
  const { deleted, edges } = await deleteNodes(canvas, body['ids'])
  return c.json({ deleted, edges })
}))

// POST /canvases/:id/nodes/copy —— 批量复制 { ids, offset? }（深拷；集合内部边重映射）→ { nodes, edges }
creationRoutes.post('/canvases/:id/nodes/copy', h(async (c) => {
  const canvas = await findCanvas(idParam(c))
  if (!canvas) return notFound(c, `画布 ${c.req.param('id')}`)
  const body = await readJson(c)
  const { nodes, edges } = await copyNodes(canvas, body['ids'], body['offset'])
  return c.json({ nodes, edges }, 201)
}))

// POST /canvases/:id/nodes/copy-to —— 跨画布复制 { targetCanvasId, ids, offset? }（同项目直接引用 / 跨项目资产级联拷贝）→ { nodes, edges, skipped, assetsCopied, warnings }
creationRoutes.post('/canvases/:id/nodes/copy-to', h(async (c) => {
  const src = await findCanvas(idParam(c))
  if (!src) return notFound(c, `画布 ${c.req.param('id')}`)
  const body = await readJson(c)
  const targetId = Number(body['targetCanvasId'])
  if (!Number.isInteger(targetId) || targetId <= 0) throw new HttpError(400, 'bad_target', 'targetCanvasId 需为正整数')
  const target = await findCanvas(targetId)
  if (!target) return notFound(c, `目标画布 ${targetId}`)
  if (target.id === src.id) throw new HttpError(400, 'self_copy', '目标画布不能是源画布自身（同画布复制请用 /nodes/copy）')
  const result = await copyNodesToCanvas(src, target, body['ids'], body['offset'])
  return c.json(result, 201)
}))

// POST /canvases/:id/nodes/chain —— 规则式串联 { ids } → { created, skipped:[{from,to,reason}] }
creationRoutes.post('/canvases/:id/nodes/chain', h(async (c) => {
  const canvas = await findCanvas(idParam(c))
  if (!canvas) return notFound(c, `画布 ${c.req.param('id')}`)
  const body = await readJson(c)
  const { created, skipped } = await chainNodes(canvas, body['ids'])
  return c.json({ created, skipped })
}))

// POST /canvases/:id/edges —— 建边 { from, to, port }（端口矩阵 + 环检测）
creationRoutes.post('/canvases/:id/edges', h(async (c) => {
  const canvas = await findCanvas(idParam(c))
  if (!canvas) return notFound(c, `画布 ${c.req.param('id')}`)
  const body = await readJson(c)
  const edge = await addEdge(canvas, body['from'], body['to'], body['port'])
  return c.json({ edge }, 201)
}))

// DELETE /edges/:id —— 删边
creationRoutes.delete('/edges/:id', h(async (c) => {
  const okDel = await deleteEdge(idParam(c))
  if (!okDel) return notFound(c, `连线 ${c.req.param('id')}`)
  return c.json({ ok: true })
}))

// POST /nodes/:id/run —— 执行 gen 节点 { variants?: 1-4 }（readiness/spec 不过 → 400 附问题；成功 → 建一个 pipeline_run 并返回 runId）
// 宽容读体： 旧调用不带 body（默认 ×1）；响应保留 taskId（= 首条）+ taskIds 超集，新增 runId
creationRoutes.post('/nodes/:id/run', h(async (c) => {
  const id = idParam(c)
  const node = await findNode(id)
  if (!node) return notFound(c, `节点 ${id}`)
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const variantsRaw = body['variants']
  let variants = 1
  if (variantsRaw !== undefined && variantsRaw !== null) {
    const v = Number(variantsRaw)
    if (!Number.isInteger(v) || v < 1 || v > 4) throw new HttpError(400, 'bad_variants', 'variants 需为 1-4 的整数')
    variants = v
  }
  const { taskId, taskIds, runId } = await startCanvasNodeRun(id, variants)
  return c.json({ ok: true, taskId, taskIds, runId })
}))

// POST /nodes/:id/prompt-expand —— AI 扩写 { instruction? } → { prompt, provider, model }（不落库；未配置 LLM → 400 引导 Settings）
creationRoutes.post('/nodes/:id/prompt-expand', h(async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const result = await promptExpandNode(idParam(c), body['instruction'])
  if (!result) return notFound(c, `节点 ${c.req.param('id')}`)
  return c.json(result)
}))

// POST /canvases/:id/advice —— LLM 建议式编排（确定性摘要 + canvas-advice.md；仅建议不执行）
// → { advice, mode, provider, model, usage }；LLM 未配置 → 400 llm_unavailable；画布缺失 → 404
creationRoutes.post('/canvases/:id/advice', h(async (c) => {
  try {
    const result = await canvasAdvice(idParam(c))
    if (!result) return notFound(c, `画布 ${c.req.param('id')}`)
    return c.json(result)
  } catch (err) {
    if (err instanceof LlmNotConfiguredError) throw new HttpError(400, 'llm_unavailable', err.message)
    throw err
  }
}))

// POST /canvases/:id/arrange —— 整理/对齐/分布 { mode, nodeIds?, sortBy? } → { updated, positions }
creationRoutes.post('/canvases/:id/arrange', h(async (c) => {
  const canvas = await findCanvas(idParam(c))
  if (!canvas) return notFound(c, `画布 ${c.req.param('id')}`)
  const body = await readJson(c)
  const { updated, positions } = await arrangeNodes(canvas, {
    mode: body['mode'],
    nodeIds: body['nodeIds'],
    sortBy: body['sortBy'],
  })
  return c.json({ updated, positions })
}))

// POST /canvases/:id/run —— 批量执行 { nodeIds?, variants?, onlyFailed? } → { runId, started, skipped:[{nodeId,problems}] }
//（一次执行 = 一个 pipeline_run；onlyFailed=true 只重跑最新任务失败的节点，已成功节点不重新生成；无就绪目标时 runId 为 null）
creationRoutes.post('/canvases/:id/run', h(async (c) => {
  const canvas = await findCanvas(idParam(c))
  if (!canvas) return notFound(c, `画布 ${c.req.param('id')}`)
  // 宽容读体：web 全量执行不带 body（缺省 = 全画布）；variants/nodeIds/onlyFailed 非法 → runCanvasNodes 领域错误 400
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const { runId, started, skipped } = await runCanvasNodes(canvas, {
    nodeIds: body['nodeIds'],
    variants: body['variants'],
    onlyFailed: body['onlyFailed'],
  })
  return c.json({ runId, started, skipped })
}))

// POST /canvases/:id/run-preview —— 执行成本预估 { nodeIds? } → { nodes, total }（零副作用）
// 节点集合缺省 = 全部 gen 节点；ready = 无 problems 且非 busy；compose 零成本 / llm unpriced
creationRoutes.post('/canvases/:id/run-preview', h(async (c) => {
  const canvas = await findCanvas(idParam(c))
  if (!canvas) return notFound(c, `画布 ${c.req.param('id')}`)
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const result = await previewCanvasRun(canvas, body['nodeIds'])
  return c.json(result)
}))

// POST /canvases/:id/tasks/cancel —— 一键停止全部（pending/processing → cancelled）→ { cancelled: n }
creationRoutes.post('/canvases/:id/tasks/cancel', h(async (c) => {
  const canvas = await findCanvas(idParam(c))
  if (!canvas) return notFound(c, `画布 ${c.req.param('id')}`)
  const result = await cancelCanvasTasks(canvas)
  return c.json(result)
}))

// POST /canvases/:id/export —— 打包导出 { nodeIds? }（zip → archive 资产；下载复用 GET /assets/:id/file?download=1）
creationRoutes.post('/canvases/:id/export', h(async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const result = await exportCanvas(idParam(c), body['nodeIds'])
  if (!result) return notFound(c, `画布 ${c.req.param('id')}`)
  return c.json(
    { asset: { id: result.asset.id, name: result.asset.name, size: result.asset.fileSize }, stats: result.stats },
    201,
  )
}))

// POST /canvases/:id/export-image —— 布局图导出 { format?: 'svg' }（v1 仅 svg）→ buildCanvasSvg 落资产库 → { assetId, svg }
creationRoutes.post('/canvases/:id/export-image', h(async (c) => {
  const canvas = await findCanvas(idParam(c))
  if (!canvas) return notFound(c, `画布 ${c.req.param('id')}`)
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const format = body['format'] ?? 'svg'
  if (format !== 'svg') throw new HttpError(400, 'bad_format', 'format 仅支持 svg（v1）')
  const doc = await buildCanvasDoc(canvas.id)
  if (!doc) return notFound(c, `画布 ${c.req.param('id')}`)
  const svg = buildCanvasSvg(doc)
  const asset = await writeTextAsset(canvas.projectId, {
    name: `${canvas.name}.svg`,
    content: svg,
    purpose: 'creation_svg',
    format: 'svg',
    params: { canvasId: canvas.id, nodes: doc.nodes.length, edges: doc.edges.length, groups: doc.groups.length },
  })
  return c.json({ assetId: asset.id, svg }, 201)
}))

// POST /canvases/:id/duplicate —— 复制画布 { name? }（节点 id 映射后重建边）
creationRoutes.post('/canvases/:id/duplicate', h(async (c) => {
  const body = await readJson(c)
  const name = body['name']
  if (name !== undefined && name !== null && typeof name !== 'string') {
    throw new HttpError(400, 'bad_name', 'name 需为字符串')
  }
  const canvas = await duplicateCanvas(idParam(c), typeof name === 'string' ? name : undefined)
  if (!canvas) return notFound(c, `画布 ${c.req.param('id')}`)
  return c.json({ canvas }, 201)
}))

// POST /canvases/:id/template-draft —— 模板草案 { key? } → { yaml, validation }
creationRoutes.post('/canvases/:id/template-draft', h(async (c) => {
  const body = await readJson(c)
  const key = body['key']
  if (key !== undefined && key !== null && typeof key !== 'string') {
    throw new HttpError(400, 'bad_key', 'key 需为字符串')
  }
  const draft = await buildTemplateDraft(idParam(c), typeof key === 'string' ? key : undefined)
  if (!draft) return notFound(c, `画布 ${c.req.param('id')}`)
  return c.json(draft)
}))

// POST /canvases/:id/template-try —— 一键试跑 { nodeIds?, key? } → { templateKey, runId, lossy, input }
creationRoutes.post('/canvases/:id/template-try', h(async (c) => {
  const body = await readJson(c)
  const keyRaw = body['key']
  if (keyRaw !== undefined && keyRaw !== null && typeof keyRaw !== 'string') {
    throw new HttpError(400, 'bad_key', 'key 需为字符串')
  }
  const nodeIdsRaw = body['nodeIds']
  let nodeIds: number[] | undefined
  if (nodeIdsRaw !== undefined && nodeIdsRaw !== null) {
    if (!Array.isArray(nodeIdsRaw) || nodeIdsRaw.some((x) => !Number.isInteger(x) || (x as number) <= 0)) {
      throw new HttpError(400, 'bad_node_ids', 'nodeIds 需为正整数数组')
    }
    nodeIds = nodeIdsRaw as number[]
  }
  try {
    const result = await tryRunTemplate(idParam(c), {
      key: typeof keyRaw === 'string' ? keyRaw : undefined,
      nodeIds,
    })
    if (!result) return notFound(c, `画布 ${c.req.param('id')}`)
    return c.json(result, 201)
  } catch (err) {
    if (err instanceof TemplateTryError) {
      const status = err.code === 'key_conflict' ? 409 : 400
      throw new HttpError(status, err.code, err.message)
    }
    throw err
  }
}))

// POST /canvases/:id/groups —— 成组 { nodeIds?, groupIds?, parentId?, title?, color? } → { group }（201）
creationRoutes.post('/canvases/:id/groups', h(async (c) => {
  const cid = idParam(c)
  if (!(await findCanvas(cid))) return notFound(c, `画布 ${cid}`)
  const body = await readJson(c)
  try {
    const group = await createGroup(cid, {
      nodeIds: body['nodeIds'],
      groupIds: body['groupIds'],
      parentId: body['parentId'],
      title: body['title'],
      color: body['color'],
    })
    return c.json({ group }, 201)
  } catch (err) {
    if (err instanceof GroupError) throw new HttpError(400, err.code, err.message)
    throw err
  }
}))

// PATCH /canvases/:id/groups/:gid —— 改组 { title?, color?, collapsed?, x?, y?, parentId? } → { group }
creationRoutes.patch('/canvases/:id/groups/:gid', h(async (c) => {
  const cid = idParam(c)
  if (!(await findCanvas(cid))) return notFound(c, `画布 ${cid}`)
  const gid = idParam(c, 'gid')
  const body = await readJson(c)
  try {
    const group = await updateGroup(cid, gid, {
      title: body['title'], color: body['color'], collapsed: body['collapsed'], x: body['x'], y: body['y'],
      // 移组：显式 null=提升顶层；缺失=不改（undefined 跳过）
      parentId: body['parentId'],
    })
    if (!group) return notFound(c, `分组 ${gid}`)
    return c.json({ group })
  } catch (err) {
    if (err instanceof GroupError) throw new HttpError(400, err.code, err.message)
    throw err
  }
}))

// DELETE /canvases/:id/groups/:gid —— 解组（成员归属清空，组行删除）→ { ok }
creationRoutes.delete('/canvases/:id/groups/:gid', h(async (c) => {
  const cid = idParam(c)
  if (!(await findCanvas(cid))) return notFound(c, `画布 ${cid}`)
  const gid = idParam(c, 'gid')
  const okDel = await deleteGroup(cid, gid)
  if (!okDel) return notFound(c, `分组 ${gid}`)
  return c.json({ ok: true })
}))

// POST /entities/:id/ref-assets —— 联动：资产并集挂接实体 { asset_ids }（项目域校验本项目、全局域仅接受全局素材池资产）
creationRoutes.post('/entities/:id/ref-assets', h(async (c) => {
  const id = idParam(c)
  const rows = await db.select().from(characters).where(eq(characters.id, id)).limit(1)
  const cur = rows[0]
  if (!cur) return notFound(c, `素材 ${id}`)
  const body = await readJson(c)
  const rawIds = body['asset_ids']
  if (!Array.isArray(rawIds)) throw new HttpError(400, 'bad_asset_ids', 'asset_ids 需为正整数数组')
  const ids = [...new Set(rawIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
  if (ids.length === 0) throw new HttpError(400, 'bad_asset_ids', 'asset_ids 需为正整数数组')
  const verified = await assertRefAssetsForScope(cur.projectId, ids, 'asset_ids')
  const added = await attachRefAssetsById(cur.id, verified, 'edit', cur.projectId)
  return c.json({ ok: true, added })
}))

/** 请求体 JSON 对象读取（非对象 → 400） */
async function readJson(c: Context): Promise<Record<string, unknown>> {
  const body = await c.req.json().catch(() => {
    throw new HttpError(400, 'bad_json', '请求体非合法 JSON')
  })
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'bad_json', '请求体需为 JSON 对象')
  }
  return body as Record<string, unknown>
}
