// 自 services/creation.ts 拆分：buildCanvasDoc 读模型组装（全型节点/端口/采纳优先/结果画廊）。
import { asc, count, desc, eq, inArray } from 'drizzle-orm'
import { db } from '../../db'
import { assets, canvasEdges, canvasGroups, canvasNodes, characters, entityReferences, episodes as episodesTable, genTasks, pipelineRuns, pipelineSteps, stage3dScenes } from '../../db/schema'
import { findCanvas, toAssetLite } from './canvas'
import { episodeIdsOfNode, loadEpisodeLinkIndex, type NodeEpisodeContext } from './episode-scope'
import { pickDisplayTask, planNodeInputs } from './inputs'
import { editCapabilityOf } from './ports'
import { loadProjectPinned } from './pinned'
import { parseJsonColumn } from '../json-column'
import {
  NODE_KINDS,
  parseRefIds,
  parseViewport,
  safeParseEntitySpec,
  safeParseRunSpec,
  safeParseSpec,
  safeParseStage3dSpec,
  safeParseTextSpec,
  safeParseVariantSpec,
  specProblems,
  type CanvasDoc,
  type CanvasDocGroup,
  type CanvasDocNode,
  type CanvasEntityInfo,
  type CanvasEntityVariant,
  type CanvasEpisodeStat,
  type CanvasRunInfo,
  type CanvasResultItem,
  type CanvasStage3dInfo,
  type CanvasStats,
  type CanvasVariantInfo,
  type EditCapability,
  type GenTaskLite,
  type NodeKind,
  type NodeSpec,
  type UpstreamInfo,
} from './spec'

function toTaskLite(t: typeof genTasks.$inferSelect): GenTaskLite {
  return {
    id: t.id,
    status: t.status,
    attempts: t.attempts,
    errorMsg: t.errorMsg,
    taskId: t.taskId,
    resultAssetId: t.resultAssetId,
    createdAt: t.createdAt,
    completedAt: t.completedAt,
  }
}

// ---------- 读模型组装 ----------

export interface CanvasDocOptions {
  /** 按集过滤节点/边/组（episode_links 派生）；省略或 null = 全集视图 */
  episode?: number | null
}

export async function buildCanvasDoc(canvasId: number, opts: CanvasDocOptions = {}): Promise<CanvasDoc | null> {
  const canvas = await findCanvas(canvasId)
  if (!canvas) return null
  const pinned = await loadProjectPinned(canvas.projectId)
  const nodeRows = await db.select().from(canvasNodes).where(eq(canvasNodes.canvasId, canvasId)).orderBy(asc(canvasNodes.id))
  const edgeRows = await db.select().from(canvasEdges).where(eq(canvasEdges.canvasId, canvasId)).orderBy(asc(canvasEdges.id))
  const groupRows = await db.select().from(canvasGroups).where(eq(canvasGroups.canvasId, canvasId)).orderBy(asc(canvasGroups.id))
  const nodeIds = nodeRows.map((n) => n.id)

  // 任务：全量按节点分组（新→旧）；最新一条 = tasks[0]
  const taskRows = nodeIds.length
    ? await db.select().from(genTasks).where(inArray(genTasks.canvasNodeId, nodeIds)).orderBy(desc(genTasks.id))
    : []
  const tasksByNode = new Map<number, Array<typeof genTasks.$inferSelect>>()
  for (const t of taskRows) {
    if (t.canvasNodeId == null) continue
    const list = tasksByNode.get(t.canvasNodeId) ?? []
    list.push(t)
    tasksByNode.set(t.canvasNodeId, list)
  }

  // entity 节点：批查实体（参考图集 + 首图缩略）与形象登记（entity_references，升序）
  const entityRefsByNodeId = new Map<number, number[]>()
  const entityByNodeId = new Map<number, CanvasEntityInfo>()
  const entityRefRowsByEntityId = new Map<number, Array<typeof entityReferences.$inferSelect>>()
  const entityNodeRows = nodeRows.filter((n) => n.kind === 'entity')
  if (entityNodeRows.length) {
    const eids = entityNodeRows.map((n) => safeParseEntitySpec(n.spec).spec?.entityId).filter((x): x is number => x != null)
    const uniqueEids = [...new Set(eids)]
    const entRows = eids.length ? await db.select().from(characters).where(inArray(characters.id, eids)) : []
    const entById = new Map(entRows.map((c) => [c.id, c]))
    const entRefRows = uniqueEids.length
      ? await db.select().from(entityReferences).where(inArray(entityReferences.entityId, uniqueEids)).orderBy(asc(entityReferences.id))
      : []
    for (const r of entRefRows) {
      const list = entityRefRowsByEntityId.get(r.entityId) ?? []
      list.push(r)
      entityRefRowsByEntityId.set(r.entityId, list)
    }
    for (const n of entityNodeRows) {
      const eid = safeParseEntitySpec(n.spec).spec?.entityId
      const ent = eid != null ? entById.get(eid) : undefined
      if (!ent) continue
      const refIds = parseRefIds(ent.refAssetIds)
      entityRefsByNodeId.set(n.id, refIds)
      entityByNodeId.set(n.id, { id: ent.id, name: ent.name, kind: ent.kind, refCount: refIds.length, asset: null, variants: [] })
    }
  }

  // variant 节点：批查形象登记行与实体存在性（资产在下方资产批查后回填）
  const variantNodeRows = nodeRows.filter((n) => n.kind === 'variant')
  const variantRefById = new Map<number, typeof entityReferences.$inferSelect>()
  const variantEntityIds = new Set<number>()
  if (variantNodeRows.length) {
    const refIds: number[] = []
    for (const n of variantNodeRows) {
      const vs = safeParseVariantSpec(n.spec).spec
      if (!vs) continue
      refIds.push(vs.referenceId)
      variantEntityIds.add(vs.entityId)
    }
    const refRows = refIds.length ? await db.select().from(entityReferences).where(inArray(entityReferences.id, refIds)) : []
    for (const r of refRows) variantRefById.set(r.id, r)
  }
  const variantEntityExists = new Set<number>()
  if (variantEntityIds.size) {
    const entRows = await db
      .select({ id: characters.id })
      .from(characters)
      .where(inArray(characters.id, [...variantEntityIds]))
    for (const r of entRows) variantEntityExists.add(r.id)
  }

  // run 节点：批查 pipeline_runs + steps 状态计数
  const runByNodeId = new Map<number, CanvasRunInfo>()
  const runNodeRows = nodeRows.filter((n) => n.kind === 'run')
  if (runNodeRows.length) {
    const rids = runNodeRows.map((n) => safeParseRunSpec(n.spec).spec?.runId).filter((x): x is number => x != null)
    const runRows = rids.length ? await db.select().from(pipelineRuns).where(inArray(pipelineRuns.id, rids)) : []
    const runById = new Map(runRows.map((r) => [r.id, r]))
    const stepRows = rids.length
      ? await db
          .select({ runId: pipelineSteps.runId, status: pipelineSteps.status, n: count() })
          .from(pipelineSteps)
          .where(inArray(pipelineSteps.runId, rids))
          .groupBy(pipelineSteps.runId, pipelineSteps.status)
      : []
    for (const n of runNodeRows) {
      const rid = safeParseRunSpec(n.spec).spec?.runId
      const run = rid != null ? runById.get(rid) : undefined
      if (!run) continue
      let total = 0
      let succeeded = 0
      for (const s of stepRows) {
        if (s.runId !== run.id) continue
        total += Number(s.n)
        if (s.status === 'succeeded') succeeded += Number(s.n)
      }
      runByNodeId.set(n.id, {
        id: run.id,
        templateKey: run.templateKey,
        status: run.status,
        startedAt: run.startedAt,
        completedAt: run.completedAt,
        steps: { succeeded, total },
      })
    }
  }

  // stage3d 节点：批查舞台行（角色 / 机位计数与封面资产 id；封面缩略在下方资产批查后回填）
  const stage3dNodeRows = nodeRows.filter((n) => n.kind === 'stage3d')
  const stage3dRowById = new Map<number, typeof stage3dScenes.$inferSelect>()
  if (stage3dNodeRows.length) {
    const sids = stage3dNodeRows.map((n) => safeParseStage3dSpec(n.spec).spec?.stageId).filter((x): x is number => x != null)
    const stageRows = sids.length ? await db.select().from(stage3dScenes).where(inArray(stage3dScenes.id, [...new Set(sids)])) : []
    for (const s of stageRows) stage3dRowById.set(s.id, s)
  }

  // 资产：素材节点 assetId + 全部任务 resultAssetId（含历史）+ 实体首张参考图 + 实体形象资产 + stage3d 封面 + 锁版 pin 指向资产
  const assetIdSet = new Set<number>()
  for (const n of nodeRows) if (n.assetId != null) assetIdSet.add(n.assetId)
  for (const t of taskRows) if (t.resultAssetId != null) assetIdSet.add(t.resultAssetId)
  for (const [, refIds] of entityRefsByNodeId) if (refIds[0] != null) assetIdSet.add(refIds[0])
  for (const [, refs] of entityRefRowsByEntityId) for (const r of refs) assetIdSet.add(r.assetId)
  for (const [, ref] of variantRefById) assetIdSet.add(ref.assetId)
  for (const st of stage3dRowById.values()) if (st.coverAssetId != null) assetIdSet.add(st.coverAssetId)
  // 锁版 pin 指向的资产可能既非画布素材也非任务产物，需一并预载（与执行路径 loadInputPlan 对齐）
  for (const n of nodeRows) {
    if (n.kind !== 'gen') continue
    const ps = safeParseSpec(n.spec).spec
    if (ps?.pin) for (const v of Object.values(ps.pin)) assetIdSet.add(v)
  }
  const assetRows = assetIdSet.size
    ? await db.select().from(assets).where(inArray(assets.id, [...assetIdSet]))
    : []
  const assetById = new Map(assetRows.map((a) => [a.id, a]))
  for (const [nodeId, refIds] of entityRefsByNodeId) {
    const info = entityByNodeId.get(nodeId)
    if (!info) continue
    const first = refIds[0] != null ? assetById.get(refIds[0]) : undefined
    info.asset = first ? toAssetLite(first) : null
    const variants: CanvasEntityVariant[] = (entityRefRowsByEntityId.get(info.id) ?? []).map((r) => {
      const a = assetById.get(r.assetId)
      return {
        referenceId: r.id,
        assetId: r.assetId,
        role: r.role,
        stateKey: r.stateKey ?? null,
        viewKey: r.viewKey ?? null,
        enabled: r.enabled === 1,
        asset: a && a.deletedAt == null ? toAssetLite(a) : null,
      }
    })
    info.variants = variants
  }

  const stage3dInfoByNodeId = new Map<number, CanvasStage3dInfo>()
  for (const n of stage3dNodeRows) {
    const parsed = safeParseStage3dSpec(n.spec)
    const sid = parsed.spec?.stageId
    const row = sid != null ? stage3dRowById.get(sid) : undefined
    if (!row || row.projectId !== canvas.projectId) continue
    const parsedDoc = parseJsonColumn<unknown>(row.doc, null)
    const docObj =
      parsedDoc && typeof parsedDoc === 'object'
        ? (parsedDoc as { actors?: unknown[]; cameras?: unknown[] })
        : null
    const cover = row.coverAssetId != null ? assetById.get(row.coverAssetId) : undefined
    stage3dInfoByNodeId.set(n.id, {
      id: row.id,
      projectId: row.projectId,
      name: row.name,
      actorCount: Array.isArray(docObj?.actors) ? docObj.actors.length : 0,
      cameraCount: Array.isArray(docObj?.cameras) ? docObj.cameras.length : 0,
      coverAssetId: row.coverAssetId ?? null,
      cover: cover && cover.deletedAt == null ? toAssetLite(cover) : null,
      updatedAt: row.updatedAt,
    })
  }

  // 集归属：节点 → 目标（asset/entity/variant 资产/gen 显示产物资产）→ episode_links 并集
  const episodeIndex = await loadEpisodeLinkIndex(canvas.projectId)
  const genDisplayAssetIdByNodeId = new Map<number, number>()
  for (const n of nodeRows) {
    if (n.kind !== 'gen') continue
    const display = pickDisplayTask(n.adoptedTaskId ?? null, tasksByNode.get(n.id) ?? [])
    if (display?.resultAssetId != null) genDisplayAssetIdByNodeId.set(n.id, display.resultAssetId)
  }
  const episodeCtx: NodeEpisodeContext = {
    variantRefById: new Map([...variantRefById.entries()].map(([id, r]) => [id, { entityId: r.entityId, assetId: r.assetId }])),
    genDisplayAssetIdByNodeId,
  }
  const nodeEpisodeIds = new Map<number, number[]>()
  for (const n of nodeRows) nodeEpisodeIds.set(n.id, episodeIdsOfNode(episodeIndex, n, episodeCtx))
  const episodeNodeCounts = new Map<number, number>()
  for (const ids of nodeEpisodeIds.values()) {
    for (const episodeId of ids) episodeNodeCounts.set(episodeId, (episodeNodeCounts.get(episodeId) ?? 0) + 1)
  }
  let episodes: CanvasEpisodeStat[] = []
  if (episodeNodeCounts.size > 0) {
    const epRows = await db
      .select({ id: episodesTable.id, number: episodesTable.number, title: episodesTable.title })
      .from(episodesTable)
      .where(inArray(episodesTable.id, [...episodeNodeCounts.keys()]))
    const epById = new Map(epRows.map((e) => [e.id, e]))
    episodes = [...episodeNodeCounts.entries()]
      .filter(([episodeId]) => epById.has(episodeId))
      .map(([episodeId, nodeCount]) => {
        const e = epById.get(episodeId)!
        return { episodeId, number: e.number, title: e.title ?? null, nodeCount }
      })
      .sort((a, b) => b.nodeCount - a.nodeCount || a.number - b.number || a.episodeId - b.episodeId)
  }

  // 上游产物索引 v2：asset→引用资产；gen→采纳优先产物；text→内容；entity→参考图集；run→空
  const upstream = new Map<number, UpstreamInfo>()
  for (const n of nodeRows) {
    if (n.kind === 'asset') {
      const a = n.assetId != null ? assetById.get(n.assetId) : undefined
      upstream.set(n.id, { assetId: a?.id ?? null, mediaKind: a?.kind ?? null })
    } else if (n.kind === 'gen') {
      const display = pickDisplayTask(n.adoptedTaskId ?? null, tasksByNode.get(n.id) ?? [])
      const a = display?.resultAssetId != null ? assetById.get(display.resultAssetId) : undefined
      upstream.set(n.id, { assetId: a?.id ?? null, mediaKind: a?.kind ?? null })
    } else if (n.kind === 'text') {
      const ts = safeParseTextSpec(n.spec)
      upstream.set(n.id, { assetId: null, mediaKind: null, text: ts.spec?.text ?? null })
    } else if (n.kind === 'entity') {
      upstream.set(n.id, { assetId: null, mediaKind: null, refAssetIds: entityRefsByNodeId.get(n.id) ?? [] })
    } else if (n.kind === 'variant') {
      const vs = safeParseVariantSpec(n.spec).spec
      const ref = vs ? variantRefById.get(vs.referenceId) : undefined
      const a = ref && vs && ref.entityId === vs.entityId ? assetById.get(ref.assetId) : undefined
      upstream.set(n.id, { assetId: a?.id ?? null, mediaKind: a?.kind ?? null })
    } else {
      upstream.set(n.id, { assetId: null, mediaKind: null })
    }
  }
  /** 节点 id → kind（锁版 pin 覆盖时校验来源节点类型：仅 asset/gen 上游可被锁） */
  const nodeKindById = new Map(nodeRows.map((r) => [r.id, r.kind as string]))

  const capCache = new Map<string, Promise<EditCapability>>()
  const capOf = (provider?: string): Promise<EditCapability> => {
    const key = provider ?? ''
    const hit = capCache.get(key)
    if (hit) return hit
    const p = editCapabilityOf(provider)
    capCache.set(key, p)
    return p
  }

  const nodes: CanvasDocNode[] = []
  for (const n of nodeRows) {
    const base = {
      id: n.id,
      kind: n.kind as NodeKind,
      x: n.x,
      y: n.y,
      seq: n.seq ?? null,
      groupId: n.groupId ?? null,
    }
    if (n.kind === 'asset') {
      const a = n.assetId != null ? assetById.get(n.assetId) : undefined
      nodes.push({
        ...base,
        title: n.title ?? a?.name ?? `素材 #${n.assetId ?? '?'}`,
        assetId: n.assetId ?? null,
        asset: a ? toAssetLite(a) : null,
        spec: null,
        specError: null,
        status: null,
        latestTask: null,
        tasks: [],
        adoptedTaskId: null,
        displayTaskId: null,
        displayTask: null,
        results: [],
        readiness: null,
        editCapability: null,
        canRun: null,
        canCancel: null,
        entity: null,
        run: null,
      })
      continue
    }
    if (n.kind === 'text') {
      const ts = safeParseTextSpec(n.spec)
      const problems: string[] = []
      if (ts.error) problems.push(ts.error)
      if (ts.spec && !ts.spec.text.trim()) problems.push('文本为空')
      nodes.push({
        ...base,
        title: n.title ?? `文本 #${n.id}`,
        assetId: null,
        asset: null,
        spec: ts.spec,
        specError: ts.error,
        status: null,
        latestTask: null,
        tasks: [],
        adoptedTaskId: null,
        displayTaskId: null,
        displayTask: null,
        results: [],
        readiness: { ready: problems.length === 0, problems, notes: [] },
        editCapability: null,
        canRun: null,
        canCancel: null,
        entity: null,
        run: null,
      })
      continue
    }
    if (n.kind === 'entity') {
      const es = safeParseEntitySpec(n.spec)
      const info = entityByNodeId.get(n.id) ?? null
      const problems: string[] = []
      if (es.error) problems.push(es.error)
      if (es.spec && !info) problems.push('实体不存在或已删除')
      if (info && info.refCount === 0) problems.push('实体无参考图（请在实体库上传定妆照）')
      nodes.push({
        ...base,
        title: n.title ?? info?.name ?? `实体 #${n.id}`,
        assetId: null,
        asset: null,
        spec: es.spec,
        specError: es.error,
        status: null,
        latestTask: null,
        tasks: [],
        adoptedTaskId: null,
        displayTaskId: null,
        displayTask: null,
        results: [],
        readiness: { ready: problems.length === 0, problems, notes: [] },
        editCapability: null,
        canRun: null,
        canCancel: null,
        entity: info,
        run: null,
      })
      continue
    }
    if (n.kind === 'variant') {
      const vs = safeParseVariantSpec(n.spec)
      const refRaw = vs.spec ? variantRefById.get(vs.spec.referenceId) : undefined
      const ref = refRaw && vs.spec && refRaw.entityId === vs.spec.entityId ? refRaw : null
      const a = ref ? assetById.get(ref.assetId) : undefined
      const problems: string[] = []
      if (vs.error) problems.push(vs.error)
      if (vs.spec && !variantEntityExists.has(vs.spec.entityId)) problems.push('实体不存在或已删除')
      else if (vs.spec && !ref) problems.push('形象不存在或不属于该实体')
      if (ref && (!a || a.deletedAt != null)) problems.push('形象资产不存在或已删除')
      const info: CanvasVariantInfo | null =
        vs.spec && ref
          ? {
              entityId: vs.spec.entityId,
              referenceId: vs.spec.referenceId,
              role: ref.role,
              stateKey: ref.stateKey ?? null,
              viewKey: ref.viewKey ?? null,
              enabled: ref.enabled === 1,
              asset: a && a.deletedAt == null ? toAssetLite(a) : null,
            }
          : null
      nodes.push({
        ...base,
        title: n.title ?? (ref ? `形象 #${ref.id}` : `形象 #${n.id}`),
        assetId: info?.asset?.id ?? null,
        asset: info?.asset ?? null,
        spec: vs.spec,
        specError: vs.error,
        status: null,
        latestTask: null,
        tasks: [],
        adoptedTaskId: null,
        displayTaskId: null,
        displayTask: null,
        results: [],
        readiness: { ready: problems.length === 0, problems, notes: [] },
        editCapability: null,
        canRun: null,
        canCancel: null,
        entity: null,
        variant: info,
        run: null,
      })
      continue
    }
    if (n.kind === 'run') {
      const rs = safeParseRunSpec(n.spec)
      const run = runByNodeId.get(n.id) ?? null
      nodes.push({
        ...base,
        title: n.title ?? `运行 #${rs.spec?.runId ?? '?'}`,
        assetId: null,
        asset: null,
        spec: rs.spec,
        specError: rs.error,
        status: run?.status ?? null,
        latestTask: null,
        tasks: [],
        adoptedTaskId: null,
        displayTaskId: null,
        displayTask: null,
        results: [],
        readiness: null,
        editCapability: null,
        canRun: null,
        canCancel: null,
        entity: null,
        run,
      })
      continue
    }
    if (n.kind === 'stage3d') {
      const ss = safeParseStage3dSpec(n.spec)
      const info = stage3dInfoByNodeId.get(n.id) ?? null
      const problems: string[] = []
      if (ss.error) problems.push(ss.error)
      if (ss.spec && !info) problems.push('3D 舞台不存在或已删除')
      nodes.push({
        ...base,
        title: n.title ?? info?.name ?? `3D 导演台 #${ss.spec?.stageId ?? '?'}`,
        assetId: null,
        asset: null,
        spec: ss.spec,
        specError: ss.error,
        status: null,
        latestTask: null,
        tasks: [],
        adoptedTaskId: null,
        displayTaskId: null,
        displayTask: null,
        results: [],
        readiness: { ready: problems.length === 0, problems, notes: [] },
        editCapability: null,
        canRun: null,
        canCancel: null,
        entity: null,
        stage3d: info,
      })
      continue
    }
    // gen：任务派生 + 采纳优先显示
    const parsed = safeParseSpec(n.spec)
    const allTasks = tasksByNode.get(n.id) ?? []
    const tasks = allTasks.slice(0, 5).map(toTaskLite)
    const latest = allTasks[0] ?? null
    const status = latest?.status ?? 'idle'
    const busy = status === 'pending' || status === 'processing'
    const adoptedTaskId = n.adoptedTaskId ?? null
    const display = pickDisplayTask(adoptedTaskId, allTasks)
    const displayTaskId = display?.id ?? null
    const results: CanvasResultItem[] = allTasks
      .filter((t) => t.status === 'succeeded' && t.resultAssetId != null)
      .slice(0, 12)
      .map((t) => {
        const a = t.resultAssetId != null ? assetById.get(t.resultAssetId) : undefined
        return { taskId: t.id, assetId: t.resultAssetId!, asset: a ? toAssetLite(a) : null, createdAt: t.createdAt }
      })
    const displayAsset = display?.resultAssetId != null ? assetById.get(display.resultAssetId) : undefined
    const displayTask = display ? { ...toTaskLite(display), asset: displayAsset ? toAssetLite(displayAsset) : null } : null
    const problems: string[] = []
    let notes: string[] = []
    if (parsed.error) problems.push(parsed.error)
    if (parsed.spec) {
      // 锁版 pin（spec.pin：上游节点 id → 锁定资产 id）：读模型与执行路径 loadInputPlan 对齐——
      // 仅覆盖 asset/gen 上游的产物解析（资产存在且未删时生效）；无 pin 时复用共享 upstream（零行为变化）
      let planUpstream = upstream
      const pinKeys = parsed.spec.pin ? Object.keys(parsed.spec.pin) : []
      if (pinKeys.length > 0) {
        planUpstream = new Map(upstream)
        for (const k of pinKeys) {
          const fromId = Number(k)
          const srcKind = nodeKindById.get(fromId)
          if (!Number.isInteger(fromId) || fromId <= 0 || (srcKind !== 'asset' && srcKind !== 'gen')) continue
          const a = assetById.get(parsed.spec.pin![k]!)
          if (!a || a.deletedAt != null) continue
          const cur = planUpstream.get(fromId)
          if (!cur) continue
          planUpstream.set(fromId, { ...cur, assetId: a.id, mediaKind: a.kind })
        }
      }
      const plan = planNodeInputs(parsed.spec, n.id, edgeRows, planUpstream)
      problems.push(...specProblems(parsed.spec, plan.promptText != null), ...plan.problems)
      notes = plan.notes
    }
    const isEdit = Boolean(parsed.spec?.edit)
    nodes.push({
      ...base,
      title: n.title ?? defaultGenTitle(parsed.spec, n.id),
      assetId: display?.resultAssetId ?? null,
      asset: displayAsset ? toAssetLite(displayAsset) : null,
      spec: parsed.spec,
      specError: parsed.error,
      status,
      latestTask: latest ? toTaskLite(latest) : null,
      tasks,
      adoptedTaskId,
      displayTaskId,
      displayTask,
      results,
      readiness: { ready: problems.length === 0, problems, notes },
      editCapability: isEdit && parsed.spec ? await capOf(parsed.spec.provider) : null,
      canRun: Boolean(parsed.spec) && problems.length === 0 && !busy,
      canCancel: busy,
      entity: null,
      run: null,
    })
  }

  const viewport = parseViewport(parseJsonColumn<unknown>(canvas.viewport, null)) ?? { x: 0, y: 0, zoom: 1 }
  const episodeFilter = opts.episode ?? null
  const visibleIdSet =
    episodeFilter != null ? new Set([...nodeEpisodeIds.entries()].filter(([, ids]) => ids.includes(episodeFilter)).map(([id]) => id)) : null
  const outNodes = visibleIdSet ? nodes.filter((n) => visibleIdSet.has(n.id)) : nodes
  const outEdges = (visibleIdSet ? edgeRows.filter((e) => visibleIdSet.has(e.from) && visibleIdSet.has(e.to)) : edgeRows).map((e) => ({
    id: e.id,
    from: e.from,
    to: e.to,
    port: e.port,
  }))
  const outGroupRows = visibleIdSet ? filterGroupsForNodes(groupRows, outNodes) : groupRows
  const outGroups: CanvasDocGroup[] = outGroupRows.map((g) => ({
    id: g.id,
    title: g.title,
    color: g.color,
    collapsed: g.collapsed === 1,
    x: g.x,
    y: g.y,
    parentId: g.parentId ?? null,
  }))
  const byKind = Object.fromEntries(NODE_KINDS.map((k) => [k, 0])) as Record<NodeKind, number>
  for (const n of outNodes) byKind[n.kind] += 1
  const stats: CanvasStats = { total: outNodes.length, byKind }
  return {
    canvas: { id: canvas.id, projectId: canvas.projectId, name: canvas.name, viewport, pinned },
    nodes: outNodes,
    edges: outEdges,
    groups: outGroups,
    episodes,
    stats,
  }
}

/** 集过滤下的分组裁剪：保留可见节点所属分组及其祖先链（原序） */
function filterGroupsForNodes(groups: Array<typeof canvasGroups.$inferSelect>, nodes: CanvasDocNode[]): Array<typeof canvasGroups.$inferSelect> {
  const byId = new Map(groups.map((g) => [g.id, g]))
  const keep = new Set<number>()
  for (const n of nodes) {
    let gid = n.groupId ?? null
    while (gid != null && !keep.has(gid)) {
      const g = byId.get(gid)
      if (!g) break
      keep.add(gid)
      gid = g.parentId ?? null
    }
  }
  return groups.filter((g) => keep.has(g.id))
}

/** gen 节点默认标题（按 genKind / edit 分派） */
function defaultGenTitle(spec: NodeSpec | null, id: number): string {
  if (!spec) return `节点 #${id}`
  if (spec.edit) return `编辑 #${id}`
  if (spec.genKind === 'video') return `视频 #${id}`
  if (spec.genKind === 'audio') return `音频 #${id}`
  if (spec.genKind === 'compose') return `合成 #${id}`
  if (spec.genKind === 'llm') return `LLM #${id}`
  return `图片 #${id}`
}



