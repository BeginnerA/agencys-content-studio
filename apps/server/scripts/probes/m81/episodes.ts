/** 项目集列表的节点计数：按节点引用目标推导归属集（采纳优先产物、形象指向资产、跨画布累计、回收站不计数） */
import type { M81ProbeCtx } from './ctx'

export async function runEpisodes(ctx: M81ProbeCtx): Promise<void> {
  const { check, jreq, db, pidOf, mkFileAsset, T0, getEgress } = ctx
  const { genTasks, pipelineRuns } = await import('../../../src/db/schema')

  const pid1 = await pidOf('集计数探针')
  const pid2 = await pidOf('集计数探针-无剧')
  const ser = await jreq('POST', `/api/v1/projects/${pid1}/series`, { name: '集计数短剧', total_episodes: 2 })
  const eps = (ser.body?.episodes ?? []) as Array<{ id: number; number: number }>
  const ep1 = Number(eps.find((e) => e.number === 1)?.id)
  const ep2 = Number(eps.find((e) => e.number === 2)?.id)
  check(ser.status === 201 && eps.length === 2 && Number.isInteger(ep1) && Number.isInteger(ep2), `集计数剧集夹具建立（实得 ${ser.status}/${eps.length}）`)

  const mkCanvas = async (name: string): Promise<number> => {
    const r = await jreq('POST', `/api/v1/projects/${pid1}/canvases`, { name })
    if (r.status !== 201 || !r.body?.canvas?.id) throw new Error(`集计数画布创建失败：${JSON.stringify(r.body)}`)
    return Number(r.body.canvas.id)
  }
  const mkNode = async (cid: number, body: Record<string, unknown>): Promise<number> => {
    const r = await jreq('POST', `/api/v1/canvases/${cid}/nodes`, body)
    if (r.status !== 201 || !r.body?.node?.id) throw new Error(`集计数节点创建失败：${JSON.stringify(r.body)}`)
    return Number(r.body.node.id)
  }
  const linkTo = async (episodeId: number, targetKind: 'asset' | 'entity', targetId: number): Promise<void> => {
    const r = await jreq('POST', '/api/v1/episode-links', { episode_id: episodeId, target_kind: targetKind, target_id: targetId })
    if (r.status !== 201 && r.status !== 200) throw new Error(`集计数关联失败：${JSON.stringify(r.body)}`)
  }

  // 首份导出的空剧集列表：节点计数全为 0 且字段齐全
  const epR0 = await jreq('GET', `/api/v1/projects/${pid1}/episodes`)
  const list0 = (epR0.body?.episodes ?? []) as Array<Record<string, any>>
  check(epR0.status === 200 && list0.length === 2 && list0[0]?.number === 1 && list0[1]?.number === 2 && list0[0]?.nodeCount === 0 && list0[1]?.nodeCount === 0 && ['id', 'number', 'title'].every((k) => k in (list0[0] ?? {})), `空剧集列表回传每集字段与零计数（实得 ${JSON.stringify(list0)}）`)

  // ---- 画布 1：资产 / 实体 / 生成节点（采纳旧产物改变归属）/ 文本 / 运行 ----
  const C1 = await mkCanvas('集计数画布一')
  const imgA = await mkFileAsset(pid1, '集图甲')
  await linkTo(ep1, 'asset', imgA.id)
  await mkNode(C1, { kind: 'asset', assetId: imgA.id, x: 0, y: 0 })

  const ent = await ctx.mkEntity('集实体甲', pid1)
  await linkTo(ep1, 'entity', ent)
  await linkTo(ep2, 'entity', ent)
  await mkNode(C1, { kind: 'entity', entityId: ent, x: 0, y: 100 })

  const imgOld = await mkFileAsset(pid1, '集生成旧图')
  const imgNew = await mkFileAsset(pid1, '集生成新图')
  await linkTo(ep2, 'asset', imgOld.id)
  await linkTo(ep1, 'asset', imgNew.id)
  const NG = await mkNode(C1, { kind: 'gen', spec: { genKind: 'image', prompt: '集计数生成' }, x: 300, y: 0 })
  const oldTask = (
    await db
      .insert(genTasks)
      .values({
        projectId: pid1,
        canvasNodeId: NG,
        kind: 'image',
        prompt: '集计数旧产物',
        params: '{}',
        status: 'succeeded',
        resultAssetId: imgOld.id,
        attempts: 1,
        createdAt: T0,
        updatedAt: T0,
        completedAt: T0,
      })
      .returning({ id: genTasks.id })
  )[0]!
  await db.insert(genTasks).values({
    projectId: pid1,
    canvasNodeId: NG,
    kind: 'image',
    prompt: '集计数新产物',
    params: '{}',
    status: 'succeeded',
    resultAssetId: imgNew.id,
    attempts: 1,
    createdAt: T0 + 1,
    updatedAt: T0 + 1,
    completedAt: T0 + 1,
  })
  const adoptR = await jreq('PATCH', `/api/v1/nodes/${NG}`, { adoptedTaskId: oldTask.id })
  check(adoptR.status === 200 && adoptR.body?.node?.adoptedTaskId === oldTask.id, `采纳旧产物任务（实得 ${adoptR.status}）`)

  await mkNode(C1, { kind: 'text', spec: { text: '集计数文本' }, x: 300, y: 100 })
  const runRow = (
    await db
      .insert(pipelineRuns)
      .values({ projectId: pid1, templateKey: 'probe-m81', chainKind: 'route', status: 'completed', input: '{}', createdAt: T0, updatedAt: T0, startedAt: T0, completedAt: T0 + 5 })
      .returning({ id: pipelineRuns.id })
  )[0]!
  await mkNode(C1, { kind: 'run', runId: runRow.id, x: 300, y: 200 })

  // ---- 画布 2：形象节点指向参考图所属集 + 资产节点归属另一集 ----
  const C2 = await mkCanvas('集计数画布二')
  const ent2 = await ctx.mkEntity('集实体乙', pid1)
  const imgRef = await mkFileAsset(pid1, '集形象参考图')
  await linkTo(ep1, 'asset', imgRef.id)
  const refR = await jreq('POST', `/api/v1/entities/${ent2}/references`, { assetId: imgRef.id, role: 'base' })
  const refId = Number(refR.body?.id)
  check(refR.status === 201 && Number.isInteger(refId) && refId > 0, `形象参考登记（实得 ${refR.status}）`)
  const vR = await jreq('POST', `/api/v1/canvases/${C2}/nodes`, { kind: 'variant', entityId: ent2, referenceId: refId, x: 0, y: 0 })
  check(vR.status === 201, `variant 节点创建（实得 ${vR.status}）`)

  const imgB = await mkFileAsset(pid1, '集图乙')
  await linkTo(ep2, 'asset', imgB.id)
  await mkNode(C2, { kind: 'asset', assetId: imgB.id, x: 0, y: 100 })

  // ---- 画布 3：软删入回收站后不计入 ----
  const C3 = await mkCanvas('集计数画布三')
  const imgC = await mkFileAsset(pid1, '集图丙')
  await linkTo(ep1, 'asset', imgC.id)
  await mkNode(C3, { kind: 'asset', assetId: imgC.id, x: 0, y: 0 })
  const delC3 = await jreq('DELETE', `/api/v1/canvases/${C3}`)
  check(delC3.status === 200, `回收站画布软删（实得 ${delC3.status}）`)

  const epR = await jreq('GET', `/api/v1/projects/${pid1}/episodes`)
  const list = (epR.body?.episodes ?? []) as Array<Record<string, any>>
  const ep1Row = list.find((e) => e.id === ep1)
  const ep2Row = list.find((e) => e.id === ep2)
  check(epR.status === 200 && ep1Row?.nodeCount === 3 && ep2Row?.nodeCount === 3 && list[0]?.id === ep1 && list[1]?.id === ep2, `集节点计数：第一集=资产+实体+形象（回收站不计），第二集=实体+采纳旧产物+资产（实得 ${JSON.stringify(list.map((e) => ({ n: e.number, c: e.nodeCount })))}）`)

  const noSeriesR = await jreq('GET', `/api/v1/projects/${pid2}/episodes`)
  check(noSeriesR.status === 200 && Array.isArray(noSeriesR.body?.episodes) && noSeriesR.body.episodes.length === 0, `无剧项目集列表为空数组（实得 ${noSeriesR.status}/${JSON.stringify(noSeriesR.body)}）`)
  const missingR = await jreq('GET', '/api/v1/projects/999999/episodes')
  check(missingR.status === 404 && missingR.body?.error?.code === 'not_found', `不存在的项目集列表 → 404 not_found（实得 ${missingR.status}/${missingR.body?.error?.code ?? ''}）`)

  check(getEgress() === 0, 'episodes 节全程零出网')
}
