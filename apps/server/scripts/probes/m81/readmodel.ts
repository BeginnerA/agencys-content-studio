/** 画布读模型扩展：画布钉住、统计、实体形象分层、采纳优先产物、运行摘要、集统计与集过滤（含分组祖先链裁剪） */
import type { M81ProbeCtx } from './ctx'

export async function runReadmodel(ctx: M81ProbeCtx): Promise<void> {
  const { check, jreq, db, mkFileAsset, T0, getEgress } = ctx
  const { assets, genTasks, pipelineRuns, pipelineSteps } = await import('../../../src/db/schema')
  const { eq } = await import('drizzle-orm')

  const proj = await ctx.mkProject('读模型探针', { video: { aspect_ratio: '21:9' }, style_preset_ids: [2, 1] })
  check(proj.status === 201 && Number.isInteger(Number(proj.body?.project?.id)), `读模型项目创建（实得 ${proj.status}）`)
  const pid = Number(proj.body.project.id)

  const ser = await jreq('POST', `/api/v1/projects/${pid}/series`, { name: '读模型短剧', total_episodes: 2 })
  const eps = (ser.body?.episodes ?? []) as Array<{ id: number; number: number }>
  const ep1 = Number(eps.find((e) => e.number === 1)?.id)
  const ep2 = Number(eps.find((e) => e.number === 2)?.id)
  check(ser.status === 201 && Number.isInteger(ep1) && ep1 > 0 && Number.isInteger(ep2) && ep2 > 0, `读模型剧集夹具建立（实得 ${ser.status}/${eps.length}）`)

  const can = await jreq('POST', `/api/v1/projects/${pid}/canvases`, { name: '读模型画布' })
  const cid = Number(can.body?.canvas?.id)
  check(can.status === 201 && Number.isInteger(cid) && cid > 0, `读模型画布创建（实得 ${can.status}）`)

  const mkNode = async (body: Record<string, unknown>): Promise<number> => {
    const r = await jreq('POST', `/api/v1/canvases/${cid}/nodes`, body)
    if (r.status !== 201 || !r.body?.node?.id) throw new Error(`读模型节点创建失败：${JSON.stringify(r.body)}`)
    return Number(r.body.node.id)
  }
  const link = async (episodeId: number, targetKind: 'asset' | 'entity', targetId: number): Promise<number> => {
    const r = await jreq('POST', '/api/v1/episode-links', { episode_id: episodeId, target_kind: targetKind, target_id: targetId })
    if (r.status !== 201 && r.status !== 200) throw new Error(`读模型集关联失败：${JSON.stringify(r.body)}`)
    return r.status
  }

  const imgA = await mkFileAsset(pid, '读模型图甲')
  const imgB = await mkFileAsset(pid, '读模型图乙')
  const imgC = await mkFileAsset(pid, '读模型图丙')
  const imgD = await mkFileAsset(pid, '读模型图丁')
  const imgE1 = await mkFileAsset(pid, '读模型形象基准')
  const imgE2 = await mkFileAsset(pid, '读模型形象状态')

  const entR = await jreq('POST', '/api/v1/entities', { kind: 'character', name: '读模型角色甲', project_id: pid, states: ['怒'] })
  check(entR.status === 201 && Number.isInteger(Number(entR.body?.entity?.id)), `读模型实体创建（实得 ${entR.status}）`)
  const ent = Number(entR.body.entity.id)

  const ref1R = await jreq('POST', `/api/v1/entities/${ent}/references`, { assetId: imgE1.id, role: 'base' })
  const ref1 = Number(ref1R.body?.id)
  check(ref1R.status === 201 && Number.isInteger(ref1) && ref1 > 0, `实体基准形象登记（实得 ${ref1R.status}）`)
  const ref2R = await jreq('POST', `/api/v1/entities/${ent}/references`, { assetId: imgE2.id, role: 'state', stateKey: '怒', viewKey: 'front' })
  const ref2 = Number(ref2R.body?.id)
  check(ref2R.status === 201 && Number.isInteger(ref2) && ref2 > 0, `实体状态形象登记（实得 ${ref2R.status}）`)
  const disR = await jreq('PATCH', `/api/v1/entity-references/${ref2}`, { enabled: false })
  check(disR.status === 200 && disR.body?.enabled === false, `停用状态形象（实得 ${disR.status}）`)
  await db.update(assets).set({ deletedAt: T0 }).where(eq(assets.id, imgE2.id))

  const NA = await mkNode({ kind: 'asset', assetId: imgA.id, x: 0, y: 0 })
  const NB = await mkNode({ kind: 'asset', assetId: imgB.id, x: 0, y: 100 })
  const NE = await mkNode({ kind: 'entity', entityId: ent, x: 0, y: 200 })
  const NV = await mkNode({ kind: 'variant', entityId: ent, referenceId: ref1, x: 0, y: 300 })
  const NG = await mkNode({ kind: 'gen', spec: { genKind: 'image', prompt: '读模型生成' }, x: 400, y: 0 })
  const NT = await mkNode({ kind: 'text', spec: { text: '读模型文本' }, x: 400, y: 100 })

  const oldTask = (
    await db
      .insert(genTasks)
      .values({
        projectId: pid,
        canvasNodeId: NG,
        kind: 'image',
        prompt: '读模型旧产物',
        params: '{}',
        status: 'succeeded',
        resultAssetId: imgD.id,
        attempts: 1,
        createdAt: T0,
        updatedAt: T0,
        completedAt: T0,
      })
      .returning({ id: genTasks.id })
  )[0]!
  const newTask = (
    await db
      .insert(genTasks)
      .values({
        projectId: pid,
        canvasNodeId: NG,
        kind: 'image',
        prompt: '读模型新产物',
        params: '{}',
        status: 'succeeded',
        resultAssetId: imgC.id,
        attempts: 1,
        createdAt: T0 + 1,
        updatedAt: T0 + 1,
        completedAt: T0 + 1,
      })
      .returning({ id: genTasks.id })
  )[0]!
  const adoptR = await jreq('PATCH', `/api/v1/nodes/${NG}`, { adoptedTaskId: oldTask.id })
  check(adoptR.status === 200 && adoptR.body?.node?.adoptedTaskId === oldTask.id, `采纳旧产物任务（实得 ${adoptR.status}）`)

  const runRow = (
    await db
      .insert(pipelineRuns)
      .values({
        projectId: pid,
        templateKey: 'probe-m81',
        chainKind: 'route',
        status: 'completed',
        input: '{}',
        startedAt: T0,
        completedAt: T0 + 10,
        createdAt: T0,
        updatedAt: T0 + 10,
      })
      .returning({ id: pipelineRuns.id })
  )[0]!
  await db.insert(pipelineSteps).values([
    { runId: runRow.id, seq: 1, stepKey: 's1', actionKey: 'ai_image', status: 'succeeded', attempts: 1, createdAt: T0, updatedAt: T0 },
    { runId: runRow.id, seq: 2, stepKey: 's2', actionKey: 'ai_video', status: 'failed', attempts: 1, createdAt: T0, updatedAt: T0 },
  ])
  const NR = await mkNode({ kind: 'run', runId: runRow.id, x: 400, y: 200 })

  const linkStatuses = [await link(ep2, 'asset', imgA.id), await link(ep1, 'asset', imgB.id), await link(ep2, 'entity', ent), await link(ep1, 'asset', imgE1.id), await link(ep1, 'asset', imgD.id), await link(ep2, 'asset', imgC.id)]
  check(linkStatuses.length === 6, '读模型集关联夹具全部建立')

  const e1R = await jreq('POST', `/api/v1/canvases/${cid}/edges`, { from: NB, to: NG, port: 'reference' })
  const e2R = await jreq('POST', `/api/v1/canvases/${cid}/edges`, { from: NA, to: NG, port: 'reference' })
  check(e1R.status === 201 && e2R.status === 201, `读模型边夹具建立（实得 ${e1R.status}/${e2R.status}）`)

  const g1R = await jreq('POST', `/api/v1/canvases/${cid}/groups`, { nodeIds: [NB], title: '组一' })
  const G1 = Number(g1R.body?.group?.id)
  const g2R = await jreq('POST', `/api/v1/canvases/${cid}/groups`, { nodeIds: [NA], title: '组二' })
  const G2 = Number(g2R.body?.group?.id)
  const nestR = await jreq('PATCH', `/api/v1/canvases/${cid}/groups/${G2}`, { parentId: G1 })
  const g3R = await jreq('POST', `/api/v1/canvases/${cid}/groups`, { nodeIds: [NT], title: '组三' })
  const G3 = Number(g3R.body?.group?.id)
  check(g1R.status === 201 && g2R.status === 201 && nestR.status === 200 && nestR.body?.group?.parentId === G1 && g3R.status === 201, `读模型分组夹具建立（实得 ${g1R.status}/${g2R.status}/${nestR.status}/${g3R.status}）`)

  const full = await jreq('GET', `/api/v1/canvases/${cid}`)
  const doc = full.body
  check(full.status === 200 && doc != null, `读模型全集文档读取（实得 ${full.status}）`)
  check(JSON.stringify(doc?.canvas?.pinned) === JSON.stringify({ stylePresetIds: [2, 1], aspectRatio: '21:9' }), `画布钉住回传项目风格多选与画幅（实得 ${JSON.stringify(doc?.canvas?.pinned)}）`)
  const nodeOf = (d: any, id: number): any => (d?.nodes ?? []).find((n: { id?: number }) => n?.id === id)
  check(doc?.nodes?.length === 7 && doc?.stats?.total === 7, `全集节点数与统计一致（节点 ${doc?.nodes?.length} / 统计 ${doc?.stats?.total}）`)
  check(JSON.stringify(doc?.stats?.byKind) === JSON.stringify({ asset: 2, gen: 1, text: 1, entity: 1, variant: 1, run: 1, stage3d: 0 }), `全集按类型统计（实得 ${JSON.stringify(doc?.stats?.byKind)}）`)
  const epStat = (d: any, eid: number): any => (d?.episodes ?? []).find((e: { episodeId?: number }) => e?.episodeId === eid)
  check(doc?.episodes?.length === 2 && epStat(doc, ep1)?.number === 1 && epStat(doc, ep1)?.nodeCount === 3 && epStat(doc, ep1)?.title === null && epStat(doc, ep2)?.number === 2 && epStat(doc, ep2)?.nodeCount === 2 && doc.episodes[0]?.episodeId === ep1, `画布集统计按节点数降序回传（实得 ${JSON.stringify(doc?.episodes)}）`)

  const ne = nodeOf(doc, NE)
  const variants = ne?.entity?.variants ?? []
  check(ne?.entity?.id === ent && ne?.entity?.refCount === 1 && ne?.entity?.asset?.id === imgE1.id && variants.length === 2, `实体节点回传分层形象与首图缩略（refCount=${ne?.entity?.refCount} 缩略=${ne?.entity?.asset?.id} 形象数=${variants.length}）`)
  check(variants[0]?.referenceId === ref1 && variants[0]?.assetId === imgE1.id && variants[0]?.role === 'base' && variants[0]?.stateKey === null && variants[0]?.viewKey === null && variants[0]?.enabled === true && variants[0]?.asset?.id === imgE1.id, `启用基准形象行字段完整（实得 ${JSON.stringify(variants[0])}）`)
  check(variants[1]?.referenceId === ref2 && variants[1]?.assetId === imgE2.id && variants[1]?.role === 'state' && variants[1]?.stateKey === '怒' && variants[1]?.viewKey === 'front' && variants[1]?.enabled === false && variants[1]?.asset === null, `停用且已删资产的形象行回传空缩略（实得 ${JSON.stringify(variants[1])}）`)

  const nv = nodeOf(doc, NV)
  check(nv?.variant?.entityId === ent && nv?.variant?.referenceId === ref1 && nv?.variant?.role === 'base' && nv?.variant?.asset?.id === imgE1.id && nv?.assetId === imgE1.id && nv?.readiness?.ready === true, `variant 节点回传形象信息与资产（实得 ${JSON.stringify(nv?.variant)}）`)

  const ng = nodeOf(doc, NG)
  check(ng?.adoptedTaskId === oldTask.id && ng?.displayTaskId === oldTask.id && ng?.displayTask?.id === oldTask.id && ng?.displayTask?.asset?.id === imgD.id && ng?.assetId === imgD.id && ng?.status === 'succeeded' && ng?.latestTask?.id === newTask.id && ng?.tasks?.length === 2 && ng?.tasks?.[0]?.id === newTask.id, `gen 节点采纳优先显示与任务倒序（display=${ng?.displayTaskId} latest=${ng?.latestTask?.id}）`)

  const nr = nodeOf(doc, NR)
  check(nr?.run?.id === runRow.id && nr?.run?.templateKey === 'probe-m81' && nr?.run?.status === 'completed' && nr?.run?.startedAt === T0 && nr?.run?.completedAt === T0 + 10 && nr?.run?.steps?.succeeded === 1 && nr?.run?.steps?.total === 2 && nr?.status === 'completed', `run 节点回传运行摘要与步骤计数（实得 ${JSON.stringify(nr?.run)}）`)

  const fullGroups = (doc?.groups ?? []) as Array<{ id: number; parentId: number | null }>
  check(fullGroups.length === 3 && fullGroups[0]?.id === G1 && fullGroups[1]?.id === G2 && fullGroups[1]?.parentId === G1 && fullGroups[2]?.id === G3, `全集分组保持原序与父子关系（实得 ${JSON.stringify(fullGroups)}）`)

  const ep1R = await jreq('GET', `/api/v1/canvases/${cid}?episode=${ep1}`)
  const d1 = ep1R.body
  const ids1 = ((d1?.nodes ?? []) as Array<{ id: number }>).map((n) => n.id).sort((a, b) => a - b)
  check(ep1R.status === 200 && JSON.stringify(ids1) === JSON.stringify([NB, NV, NG].sort((a, b) => a - b)), `按第一集过滤命中节点（实得 ${JSON.stringify(ids1)}）`)
  check(d1?.stats?.total === 3 && d1?.stats?.byKind?.asset === 1 && d1?.stats?.byKind?.gen === 1 && d1?.stats?.byKind?.variant === 1 && d1?.stats?.byKind?.text === 0 && d1?.stats?.byKind?.entity === 0 && d1?.stats?.byKind?.run === 0, `第一集过滤统计随可见节点重算（实得 ${JSON.stringify(d1?.stats)}）`)
  check(d1?.edges?.length === 1 && d1?.edges?.[0]?.from === NB && d1?.edges?.[0]?.to === NG && d1?.edges?.[0]?.port === 'reference', `第一集过滤保留两端可见的边（实得 ${JSON.stringify(d1?.edges)}）`)
  check(d1?.groups?.length === 1 && d1?.groups?.[0]?.id === G1, `第一集过滤仅保留可见节点所属分组（实得 ${JSON.stringify(d1?.groups?.map((g: { id: number }) => g.id))}）`)
  check(d1?.episodes?.length === 2 && epStat(d1, ep1)?.nodeCount === 3 && epStat(d1, ep2)?.nodeCount === 2, `集过滤不改写全画布集统计（实得 ${JSON.stringify(d1?.episodes)}）`)

  const ep2R = await jreq('GET', `/api/v1/canvases/${cid}?episode=${ep2}`)
  const d2 = ep2R.body
  const ids2 = ((d2?.nodes ?? []) as Array<{ id: number }>).map((n) => n.id).sort((a, b) => a - b)
  check(ep2R.status === 200 && JSON.stringify(ids2) === JSON.stringify([NA, NE].sort((a, b) => a - b)), `按第二集过滤命中节点（实得 ${JSON.stringify(ids2)}）`)
  check(d2?.stats?.total === 2 && d2?.stats?.byKind?.asset === 1 && d2?.stats?.byKind?.entity === 1 && d2?.stats?.byKind?.gen === 0 && d2?.stats?.byKind?.variant === 0, `第二集过滤统计（实得 ${JSON.stringify(d2?.stats)}）`)
  check(Array.isArray(d2?.edges) && d2.edges.length === 0, `第二集过滤无两端可见的边（实得 ${d2?.edges?.length}）`)
  const g2Ids = ((d2?.groups ?? []) as Array<{ id: number }>).map((g) => g.id)
  check(JSON.stringify(g2Ids) === JSON.stringify([G1, G2]) && (d2?.groups ?? []).find((g: { id: number }) => g.id === G2)?.parentId === G1, `第二集过滤保留可见节点所属组及其祖先链（实得 ${JSON.stringify(g2Ids)}）`)
  check(d2?.episodes?.length === 2 && epStat(d2, ep1)?.nodeCount === 3 && epStat(d2, ep2)?.nodeCount === 2, `第二集过滤仍回传全画布集统计（实得 ${JSON.stringify(d2?.episodes)}）`)

  const epEmptyR = await jreq('GET', `/api/v1/canvases/${cid}?episode=999999`)
  const dE = epEmptyR.body
  check(epEmptyR.status === 200 && Array.isArray(dE?.nodes) && dE.nodes.length === 0 && Array.isArray(dE?.edges) && dE.edges.length === 0 && Array.isArray(dE?.groups) && dE.groups.length === 0 && dE?.stats?.total === 0 && Object.values(dE?.stats?.byKind ?? {}).every((v) => v === 0), `无关联集过滤返回空节点/边/组且统计归零（实得 ${JSON.stringify(dE?.stats)}）`)
  check(dE?.episodes?.length === 2 && epStat(dE, ep1)?.nodeCount === 3 && epStat(dE, ep2)?.nodeCount === 2, `无关联集过滤仍回传全画布集统计（实得 ${JSON.stringify(dE?.episodes)}）`)

  const epBlankR = await jreq('GET', `/api/v1/canvases/${cid}?episode=`)
  check(epBlankR.status === 200 && epBlankR.body?.nodes?.length === 7, `空 episode 查询参数等同全集（实得 ${epBlankR.body?.nodes?.length}）`)
  const badEpAlpha = await jreq('GET', `/api/v1/canvases/${cid}?episode=abc`)
  const badEpZero = await jreq('GET', `/api/v1/canvases/${cid}?episode=0`)
  check(badEpAlpha.status === 400 && badEpAlpha.body?.error?.code === 'bad_episode' && badEpZero.status === 400 && badEpZero.body?.error?.code === 'bad_episode', `非正整数 episode 查询参数拒 400 bad_episode（实得 ${badEpAlpha.status}/${badEpZero.status}）`)
  check(getEgress() === 0, 'readmodel 节全程零出网')
}
