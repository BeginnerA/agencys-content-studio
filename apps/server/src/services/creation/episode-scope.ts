/**
 * 画布节点的集归属推导：episode_links 是「出现集数」的唯一真源。
 * - 节点归属集 = 其引用目标（asset / entity / variant 指向的资产 / gen 显示产物资产）的 episode_links 并集；
 * - text / run / stage3d 无目标 → 空集（只在全集视图出现）；
 * - CanvasDoc 集过滤与项目集节点计数共用本模块，避免两处规则分叉。
 */
import { and, desc, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { canvasNodes, canvases, episodeLinks, entityReferences, genTasks } from '../../db/schema'
import { pickDisplayTask } from './inputs'
import { safeParseEntitySpec, safeParseVariantSpec } from './spec'

export interface EpisodeLinkIndex {
  entity: Map<number, Set<number>>
  asset: Map<number, Set<number>>
}

export interface NodeEpisodeContext {
  /** variant 节点 spec.referenceId → entity_references 行摘要 */
  variantRefById: Map<number, { entityId: number; assetId: number }>
  /** gen 节点 → 显示产物（采纳优先）资产 id */
  genDisplayAssetIdByNodeId: Map<number, number>
}

export interface EpisodeTargets {
  entityId: number | null
  assetId: number | null
}

/** 项目内全部 episode_links 按目标分索引（projectId 由集归属侧写入） */
export async function loadEpisodeLinkIndex(projectId: number): Promise<EpisodeLinkIndex> {
  const rows = await db
    .select({ targetKind: episodeLinks.targetKind, targetId: episodeLinks.targetId, episodeId: episodeLinks.episodeId })
    .from(episodeLinks)
    .where(eq(episodeLinks.projectId, projectId))
  const index: EpisodeLinkIndex = { entity: new Map(), asset: new Map() }
  for (const r of rows) {
    const bucket = r.targetKind === 'entity' ? index.entity : r.targetKind === 'asset' ? index.asset : null
    if (!bucket) continue
    const set = bucket.get(r.targetId) ?? new Set<number>()
    set.add(r.episodeId)
    bucket.set(r.targetId, set)
  }
  return index
}

/** 节点引用的目标（asset 节点自身 / entity 节点实体 / variant 指向资产 / gen 显示产物资产） */
export function episodeTargetsOfNode(
  node: { id: number; kind: string; assetId: number | null; spec: string | null },
  ctx: NodeEpisodeContext,
): EpisodeTargets {
  if (node.kind === 'asset') return { entityId: null, assetId: node.assetId }
  if (node.kind === 'entity') return { entityId: safeParseEntitySpec(node.spec).spec?.entityId ?? null, assetId: null }
  if (node.kind === 'variant') {
    const vs = safeParseVariantSpec(node.spec).spec
    const ref = vs ? ctx.variantRefById.get(vs.referenceId) : undefined
    return { entityId: null, assetId: ref && vs && ref.entityId === vs.entityId ? ref.assetId : null }
  }
  if (node.kind === 'gen') return { entityId: null, assetId: ctx.genDisplayAssetIdByNodeId.get(node.id) ?? null }
  return { entityId: null, assetId: null }
}

/** 目标 → 集 id 升序（无任何关联 → 空数组） */
export function episodeIdsForTargets(index: EpisodeLinkIndex, targets: EpisodeTargets): number[] {
  const out = new Set<number>()
  if (targets.entityId != null) {
    for (const id of index.entity.get(targets.entityId) ?? []) out.add(id)
  }
  if (targets.assetId != null) {
    for (const id of index.asset.get(targets.assetId) ?? []) out.add(id)
  }
  return [...out].sort((a, b) => a - b)
}

/** 节点 → 归属集 id 升序 */
export function episodeIdsOfNode(
  index: EpisodeLinkIndex,
  node: { id: number; kind: string; assetId: number | null; spec: string | null },
  ctx: NodeEpisodeContext,
): number[] {
  return episodeIdsForTargets(index, episodeTargetsOfNode(node, ctx))
}

/**
 * 项目内 live 画布的全部节点按集计数（每个节点对某集计 1；跨画布累计）。
 * 只统计 live 画布（回收站里的画布不计入）。
 */
export async function countProjectEpisodeNodes(projectId: number): Promise<Map<number, number>> {
  const counts = new Map<number, number>()
  const liveCanvasRows = await db
    .select({ id: canvases.id })
    .from(canvases)
    .where(and(eq(canvases.projectId, projectId), isNull(canvases.deletedAt)))
  const canvasIds = liveCanvasRows.map((c) => c.id)
  if (canvasIds.length === 0) return counts
  const nodeRows = await db
    .select({ id: canvasNodes.id, kind: canvasNodes.kind, assetId: canvasNodes.assetId, spec: canvasNodes.spec, adoptedTaskId: canvasNodes.adoptedTaskId })
    .from(canvasNodes)
    .where(inArray(canvasNodes.canvasId, canvasIds))
  if (nodeRows.length === 0) return counts

  const refIds: number[] = []
  for (const n of nodeRows) {
    if (n.kind !== 'variant') continue
    const vs = safeParseVariantSpec(n.spec).spec
    if (vs) refIds.push(vs.referenceId)
  }
  const variantRefById = new Map<number, { entityId: number; assetId: number }>()
  if (refIds.length > 0) {
    const refRows = await db
      .select({ id: entityReferences.id, entityId: entityReferences.entityId, assetId: entityReferences.assetId })
      .from(entityReferences)
      .where(inArray(entityReferences.id, [...new Set(refIds)]))
    for (const r of refRows) variantRefById.set(r.id, { entityId: r.entityId, assetId: r.assetId })
  }

  const genNodeIds = nodeRows.filter((n) => n.kind === 'gen').map((n) => n.id)
  const tasksByNode = new Map<number, Array<{ id: number; status: string; resultAssetId: number | null }>>()
  if (genNodeIds.length > 0) {
    const taskRows = await db
      .select({ id: genTasks.id, canvasNodeId: genTasks.canvasNodeId, status: genTasks.status, resultAssetId: genTasks.resultAssetId })
      .from(genTasks)
      .where(inArray(genTasks.canvasNodeId, genNodeIds))
      .orderBy(desc(genTasks.id))
    for (const t of taskRows) {
      if (t.canvasNodeId == null) continue
      const list = tasksByNode.get(t.canvasNodeId) ?? []
      list.push({ id: t.id, status: t.status, resultAssetId: t.resultAssetId })
      tasksByNode.set(t.canvasNodeId, list)
    }
  }
  const genDisplayAssetIdByNodeId = new Map<number, number>()
  for (const n of nodeRows) {
    if (n.kind !== 'gen') continue
    const display = pickDisplayTask(n.adoptedTaskId ?? null, tasksByNode.get(n.id) ?? [])
    if (display?.resultAssetId != null) genDisplayAssetIdByNodeId.set(n.id, display.resultAssetId)
  }

  const index = await loadEpisodeLinkIndex(projectId)
  const ctx: NodeEpisodeContext = { variantRefById, genDisplayAssetIdByNodeId }
  for (const n of nodeRows) {
    for (const episodeId of episodeIdsOfNode(index, n, ctx)) {
      counts.set(episodeId, (counts.get(episodeId) ?? 0) + 1)
    }
  }
  return counts
}
