/** 画布执行经 run 基座：动态模板/步骤映射/变体与依赖边/8 端口/跳过与失败收敛 */
import type { makeJreq } from '../voice-effective/lib'

export interface M81ExecuteCtx {
  check: (cond: boolean, msg: string) => void
  jreq: ReturnType<typeof makeJreq>
  db: typeof import('../../../src/db').db
  pidOf: (name: string) => Promise<number>
  mkLooseAsset: (projectId: number, name: string) => Promise<{ id: number }>
  T0: number
  getEgress: () => number
}

export async function runExecute(ctx: M81ExecuteCtx): Promise<void> {
  const { check, jreq, db, pidOf, mkLooseAsset, T0, getEgress } = ctx
  const { apiConfigs, assets, genTasks, pipelineRuns, pipelineSteps, usageRecords } = await import('../../../src/db/schema')
  const { and, eq, inArray } = await import('drizzle-orm')
  const { CANVAS_EXEC_TEMPLATE_KEY, UNEXECUTED_TASK_ERROR, CANVAS_ACTION_BY_GEN_KIND, canvasActionKeyOf, canvasStepKey } = await import('../../../src/services/creation/gen/canvas-run')
  const { EDGE_PORTS } = await import('../../../src/services/creation/spec')
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const TERMINAL_RUN = new Set(['completed', 'failed', 'cancelled'])
  const TERMINAL_TASK = new Set(['succeeded', 'failed', 'cancelled'])
  const waitTasks = async (ids: number[], timeoutMs = 30_000) => {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const rows = await db.select().from(genTasks).where(inArray(genTasks.id, ids))
      if (rows.length === ids.length && rows.every((r) => TERMINAL_TASK.has(r.status))) return rows
      if (Date.now() > deadline) return rows
      await sleep(120)
    }
  }
  const waitRun = async (runId: number, timeoutMs = 30_000) => {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const row = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId)))[0]
      if (row && TERMINAL_RUN.has(row.status)) return row
      if (Date.now() > deadline) return row
      await sleep(120)
    }
  }
  const stepsOf = async (runId: number) => {
    const rows = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, runId))
    return [...rows].sort((a, b) => a.seq - b.seq)
  }
  const tasksOf = async (runId: number) => {
    const rows = await db.select().from(genTasks).where(eq(genTasks.runId, runId))
    return [...rows].sort((a, b) => a.id - b.id)
  }
  const parseJson = (raw: unknown): any => {
    try {
      return JSON.parse(String(raw ?? ''))
    } catch {
      return null
    }
  }
  const guardFetch = globalThis.fetch
  const IMG_KEY = 'PROBE_M81_IMG_KEY'
  const LLM_KEY = 'PROBE_M81_LLM_KEY'
  process.env[IMG_KEY] = 'probe-m81-image-key'
  process.env[LLM_KEY] = 'probe-m81-llm-key'
  const nowCfg = Date.now()
  const [imgCfg] = await db
    .insert(apiConfigs)
    .values({
      providerKey: 'openai_image',
      serviceType: 'image',
      name: 'probe-m81-image',
      baseUrl: 'http://probe-m81.local/v1',
      apiKeyRef: `env:${IMG_KEY}`,
      model: 'probe-m81-image-model',
      extra: '{}',
      priority: 0,
      isDefault: 1,
      isActive: 1,
      createdAt: nowCfg,
      updatedAt: nowCfg,
    })
    .returning({ id: apiConfigs.id })
  const [llmCfg] = await db
    .insert(apiConfigs)
    .values({
      providerKey: 'deepseek_llm',
      serviceType: 'llm',
      name: 'probe-m81-llm',
      baseUrl: 'http://probe-m81.local/v1',
      apiKeyRef: `env:${LLM_KEY}`,
      model: 'probe-m81-llm-model',
      extra: '{}',
      priority: 0,
      isDefault: 1,
      isActive: 1,
      createdAt: nowCfg,
      updatedAt: nowCfg,
    })
    .returning({ id: apiConfigs.id })
  const PNG1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  let stubMode: 'all-ok' | 'first-ok' | 'all-fail' = 'all-ok'
  let imageCallInScenario = 0
  const mockCalls: string[] = []
  const resetScenario = (mode: typeof stubMode): void => {
    stubMode = mode
    imageCallInScenario = 0
  }
  globalThis.fetch = (async (input: unknown): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : String((input as Request | null)?.url ?? input)
    mockCalls.push(url)
    if (url.endsWith('/images/generations')) {
      imageCallInScenario += 1
      const ok = stubMode === 'all-ok' || (stubMode === 'first-ok' && imageCallInScenario === 1)
      if (ok) return Response.json({ data: [{ b64_json: PNG1X1 }] })
      return Response.json({ error: { message: 'probe-m81-image-fail' } }, { status: 400 })
    }
    return Response.json({ error: { message: 'probe-m81-endpoint-blocked' } }, { status: 400 })
  }) as typeof fetch

  try {
    // ---- 单节点执行：模板/步骤/任务归属、mock 成功收敛与变体采纳 ----
    resetScenario('all-ok')
    const pid = await pidOf('画布执行探针')
    const C1 = Number((await jreq('POST', `/api/v1/projects/${pid}/canvases`, { name: '单节点执行画布' })).body?.canvas?.id)
    const mkGen = async (canvasId: number, spec: Record<string, unknown>, x = 0, y = 0): Promise<number> => Number((await jreq('POST', `/api/v1/canvases/${canvasId}/nodes`, { kind: 'gen', spec, x, y })).body?.node?.id)
    const N1 = await mkGen(C1, { genKind: 'image', prompt: '单节点执行' }, 10, 10)
    check(Number.isInteger(C1) && C1 > 0 && Number.isInteger(N1) && N1 > 0, '夹具：项目/画布/生成节点就位')
    const r1 = await jreq('POST', `/api/v1/nodes/${N1}/run`, { variants: 2 })
    const run1Id = Number(r1.body?.runId)
    check(r1.status === 200 && r1.body?.ok === true && Number.isInteger(run1Id) && run1Id > 0 && Array.isArray(r1.body?.taskIds) && r1.body.taskIds.length === 2 && r1.body.taskId === r1.body.taskIds[0], `nodes/run：返回 runId + taskId/taskIds×2（实得 ${r1.status}）`)
    const run1Row = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, run1Id)))[0]
    const snap1 = parseJson(run1Row?.templateSnapshot)
    check(run1Row?.projectId === pid && run1Row?.templateKey === CANVAS_EXEC_TEMPLATE_KEY && run1Row?.chainKind === 'route', '单节点执行：落一条 canvas-exec 的 pipeline_run（route 链）')
    check(snap1?.key === CANVAS_EXEC_TEMPLATE_KEY && snap1?.canvas?.canvasId === C1 && snap1?.canvas?.projectId === pid && Array.isArray(snap1?.canvas?.nodes) && snap1.canvas.nodes.length === 1 && snap1.canvas.nodes[0]?.id === N1 && Array.isArray(snap1?.canvas?.edges) && snap1.canvas.edges.length === 0 && snap1?.canvas?.spec?.genKind === 'image' && snap1?.canvas?.spec?.prompt === '单节点执行', '单节点执行：template_snapshot 冻结节点/空边/单 spec 对象')
    const steps1 = await stepsOf(run1Id)
    const s1 = snap1?.steps?.[0]
    check(steps1.length === 1 && steps1[0]?.seq === 0 && steps1[0]?.stepKey === canvasStepKey(N1) && steps1[0]?.actionKey === CANVAS_ACTION_BY_GEN_KIND['image'] && CANVAS_ACTION_BY_GEN_KIND['image'] === 'ai_image', '单节点执行：节点=step（canvas_node_<id> / ai_image）')
    check(snap1?.steps?.length === 1 && s1?.key === canvasStepKey(N1) && s1?.action === 'ai_image' && s1?.inputs?.canvas_node === N1 && s1?.inputs?.canvas_canvas === C1 && s1?.inputs?.canvas_variants === 2 && JSON.stringify(s1?.inputs?.canvas_ports) === '{}' && Array.isArray(s1?.after) && s1.after.length === 0, '单节点执行：步骤冻结节点归属/变体数/空端口映射/空依赖')
    const ids1 = (r1.body?.taskIds ?? []) as number[]
    const taskRows1 = await tasksOf(run1Id)
    const stepId1 = steps1[0]?.id
    check(taskRows1.length === 2 && ids1.every((tid) => taskRows1.some((t) => t.id === tid)) && taskRows1.every((t) => t.runId === run1Id && t.stepId === stepId1 && t.canvasNodeId === N1 && typeof t.execSnapshot === 'string' && t.execSnapshot.length > 2 && String(t.params).includes('referenceAssetIds')), '单节点执行：变体 2 条 gen_tasks 归同一 run/step，带执行快照与输入参数')
    const settledTasks1 = await waitTasks(ids1)
    const settledRun1 = await waitRun(run1Id)
    const settledSteps1 = await stepsOf(run1Id)
    check(settledTasks1.length === 2 && settledTasks1.every((t) => t.status === 'succeeded' && t.resultAssetId != null), `单节点执行：mock 成功 → 2 变体任务 succeeded 且各有产物（实际 ${settledTasks1.map((t) => t.status).join('/')}）`)
    check(settledSteps1.length === 1 && settledSteps1[0]?.status === 'succeeded' && settledRun1?.status === 'completed', '单节点执行：任一成功 → 步骤 succeeded、run completed')
    const usage1 = await db
      .select()
      .from(usageRecords)
      .where(and(eq(usageRecords.projectId, pid), eq(usageRecords.runId, run1Id)))
    check(usage1.length === 2 && usage1.every((u) => u.runId === run1Id && (u.cost == null || u.cost === 0)), '单节点执行：用量归 run 且未配定价（cost 为空/0，零计费）')
    const sortedIds1 = [...ids1].sort((a, b) => a - b)
    const chosen = sortedIds1[0]!
    const latest = sortedIds1[sortedIds1.length - 1]!
    const adopt = await jreq('PATCH', `/api/v1/nodes/${N1}`, { adoptedTaskId: chosen })
    const doc1 = (await jreq('GET', `/api/v1/canvases/${C1}`)).body as { nodes?: Array<Record<string, any>> }
    const n1 = (doc1.nodes ?? []).find((n) => n['id'] === N1)
    check(adopt.status === 200 && chosen !== latest && n1?.['adoptedTaskId'] === chosen && n1?.['displayTaskId'] === chosen && n1?.['results']?.length === 2, '节点选片：采纳较早变体后 displayTask 与结果画廊按采纳语义回显')

    // ---- 混合成功/失败：任一成功即 succeeded，不可重试失败不重投 ----
    resetScenario('first-ok')
    const N2 = await mkGen(C1, { genKind: 'image', prompt: '混合变体' }, 200, 10)
    const r2 = await jreq('POST', `/api/v1/nodes/${N2}/run`, { variants: 2 })
    const run2Id = Number(r2.body?.runId)
    check(r2.status === 200 && Number.isInteger(run2Id) && run2Id > 0 && run2Id !== run1Id && r2.body?.taskIds?.length === 2, '混合变体：每次执行派生独立 run（2 变体）')
    const ids2 = (r2.body?.taskIds ?? []) as number[]
    const tasks2 = await waitTasks(ids2)
    const run2 = await waitRun(run2Id)
    const steps2 = await stepsOf(run2Id)
    const ok2 = tasks2.filter((t) => t.status === 'succeeded')
    const bad2 = tasks2.filter((t) => t.status === 'failed')
    check(ok2.length === 1 && ok2[0]?.resultAssetId != null && bad2.length === 1 && String(bad2[0]?.errorMsg ?? '').length > 0, `混合变体：一条 succeeded、一条 failed（实际 ${tasks2.map((t) => t.status).join('/')}）`)
    check(steps2.length === 1 && steps2[0]?.status === 'succeeded' && run2?.status === 'completed', '混合变体：任一变体成功 → 步骤 succeeded、run completed')
    check(imageCallInScenario === 2, `混合变体：失败请求为不可重试 400，不自动重投（实际图片桩调用 ${imageCallInScenario} 次）`)

    // ---- 全部失败：所有变体失败 → 步骤 failed、run failed ----
    resetScenario('all-fail')
    const N3 = await mkGen(C1, { genKind: 'image', prompt: '全失败' }, 380, 10)
    const r3 = await jreq('POST', `/api/v1/nodes/${N3}/run`, {})
    const run3Id = Number(r3.body?.runId)
    const ids3 = (r3.body?.taskIds ?? []) as number[]
    const tasks3 = await waitTasks(ids3)
    const run3 = await waitRun(run3Id)
    const steps3 = await stepsOf(run3Id)
    check(r3.status === 200 && tasks3.length === 1 && tasks3.every((t) => t.status === 'failed' && String(t.errorMsg ?? '').length > 0), `全失败：任务 failed 且附 errorMsg（实际 ${tasks3.map((t) => t.status).join('/')}）`)
    check(steps3.length === 1 && steps3[0]?.status === 'failed' && run3?.status === 'failed', '全失败：步骤 failed、run failed')
    check(imageCallInScenario === 1, `全失败：400 非可重试不重投（实际图片桩调用 ${imageCallInScenario} 次）`)

    // ---- 整画布执行：一个 run、依赖边、跳过未就绪节点 ----
    resetScenario('all-ok')
    const C3 = Number((await jreq('POST', `/api/v1/projects/${pid}/canvases`, { name: '依赖边画布' })).body?.canvas?.id)
    const upAsset = await mkLooseAsset(pid, '上游历史图')
    const U = await mkGen(C3, { genKind: 'image', prompt: '上游节点' }, 0, 0)
    const D = await mkGen(C3, { genKind: 'image', prompt: '下游节点' }, 200, 0)
    const NR = await mkGen(C3, { genKind: 'image', prompt: '   ' }, 400, 0)
    const edgeRes = await jreq('POST', `/api/v1/canvases/${C3}/edges`, { from: U, to: D, port: 'reference' })
    check(edgeRes.status === 201, '依赖边夹具：U→D reference 建立')
    await db.insert(genTasks).values({
      projectId: pid,
      runId: null,
      stepId: null,
      canvasNodeId: U,
      kind: 'image',
      prompt: 'hist',
      params: '{}',
      status: 'succeeded',
      resultAssetId: upAsset.id,
      attempts: 1,
      createdAt: T0,
      updatedAt: T0,
      completedAt: T0,
    })
    const r4 = await jreq('POST', `/api/v1/canvases/${C3}/run`, {})
    const run4Id = Number(r4.body?.runId)
    check(r4.status === 200 && Number.isInteger(run4Id) && run4Id > 0 && r4.body?.started?.length === 2 && r4.body?.skipped?.length === 1 && r4.body.skipped[0]?.nodeId === NR && (r4.body.skipped[0]?.problems ?? []).some((p: string) => p.includes('prompt 为空')), '整画布执行：一次执行=一个 run（就绪 2 节点入队，空提示词节点 skipped）')
    const started4 = (r4.body?.started ?? []) as Array<{ nodeId: number; taskId: number; taskIds: number[] }>
    check(started4.some((s) => s.nodeId === U) && started4.some((s) => s.nodeId === D) && !started4.some((s) => s.nodeId === NR), '整画布执行：started 精确覆盖就绪节点')
    const run4Row = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, run4Id)))[0]
    const snap4 = parseJson(run4Row?.templateSnapshot)
    check(Array.isArray(snap4?.canvas?.nodes) && snap4.canvas.nodes.length === 2 && snap4.canvas.nodes.every((n: { id?: number }) => n.id === U || n.id === D), '整画布执行：快照 canvas.nodes 仅纳入实际执行节点')
    check(Array.isArray(snap4?.canvas?.edges) && snap4.canvas.edges.length === 1 && snap4.canvas.edges[0]?.from === U && snap4.canvas.edges[0]?.to === D && snap4.canvas.edges[0]?.port === 'reference', '整画布执行：快照冻结画布边')
    check(Array.isArray(snap4?.canvas?.spec) && snap4.canvas.spec.length === 2 && snap4.canvas.spec.some((x: { nodeId?: number; spec?: { genKind?: string } }) => x.nodeId === U && x.spec?.genKind === 'image') && snap4.canvas.spec.some((x: { nodeId?: number; spec?: { prompt?: string } }) => x.nodeId === D && x.spec?.prompt === '下游节点'), '整画布执行：多节点 spec 冻结为 [{nodeId, spec}] 数组')
    const steps4 = await stepsOf(run4Id)
    const stepU = steps4.find((s) => s.stepKey === canvasStepKey(U))
    const stepD = steps4.find((s) => s.stepKey === canvasStepKey(D))
    check(steps4.length === 2 && steps4[0]?.seq === 0 && steps4[1]?.seq === 1 && stepU?.id != null && stepD?.id != null, '整画布执行：每节点一条 pipeline_step（按序）')
    const sU = (snap4?.steps ?? []).find((s: { key?: string }) => s.key === canvasStepKey(U))
    const sD = (snap4?.steps ?? []).find((s: { key?: string }) => s.key === canvasStepKey(D))
    check(JSON.stringify(sU?.after) === '[]' && JSON.stringify(sD?.after) === JSON.stringify([canvasStepKey(U)]), '整画布执行：边=步骤依赖（D after=[U stepKey]，U after=[]）')
    check(sD?.inputs?.canvas_ports?.reference?.length === 1 && sD.inputs.canvas_ports.reference[0]?.from === U, '整画布执行：端口映射冻结（D.reference ← U）')
    const tasks4 = await tasksOf(run4Id)
    const taskU = tasks4.find((t) => t.canvasNodeId === U)
    const taskD = tasks4.find((t) => t.canvasNodeId === D)
    const paramsD = parseJson(taskD?.params)
    check(tasks4.length === 2 && taskU?.stepId === stepU?.id && taskD?.stepId === stepD?.id && tasks4.every((t) => t.runId === run4Id), '整画布执行：任务行按 step 归属同一 run')
    check(JSON.stringify(paramsD?.input?.referenceAssetIds ?? null) === JSON.stringify([upAsset.id]), '整画布执行：下游任务输入快照取上游成功产物')
    const ids4 = started4.flatMap((s) => s.taskIds)
    const settled4 = await waitTasks(ids4)
    const settledRun4 = await waitRun(run4Id)
    const settledSteps4 = await stepsOf(run4Id)
    check(settled4.length === 2 && settled4.every((t) => t.status === 'succeeded' && t.resultAssetId != null), `整画布执行：mock 成功 → 两节点任务 succeeded（实际 ${settled4.map((t) => t.status).join('/')}）`)
    check(settledSteps4.length === 2 && settledSteps4.every((s) => s.status === 'succeeded') && settledRun4?.status === 'completed', '整画布执行：依赖链完成 → 两步 succeeded、run completed')

    // ---- 全部未就绪：不建 run ----
    const beforeRuns = (await db.select({ id: pipelineRuns.id }).from(pipelineRuns).where(eq(pipelineRuns.projectId, pid))).length
    const C5 = Number((await jreq('POST', `/api/v1/projects/${pid}/canvases`, { name: '全未就绪画布' })).body?.canvas?.id)
    const NB = await mkGen(C5, { genKind: 'image', prompt: '' }, 0, 0)
    const r5 = await jreq('POST', `/api/v1/canvases/${C5}/run`, {})
    check(r5.status === 200 && r5.body?.runId === null && Array.isArray(r5.body?.started) && r5.body.started.length === 0 && r5.body?.skipped?.length === 1 && r5.body.skipped[0]?.nodeId === NB && (r5.body.skipped[0]?.problems ?? []).some((p: string) => p.includes('prompt 为空')), '全部未就绪：不建 run（runId=null、started 空、skipped 附原因）')
    const afterRuns = (await db.select({ id: pipelineRuns.id }).from(pipelineRuns).where(eq(pipelineRuns.projectId, pid))).length
    check(afterRuns === beforeRuns, '全部未就绪：pipeline_runs 行数不增')

    // ---- 8 端口转换与各 genKind 步骤映射实跑 ----
    const C4 = Number((await jreq('POST', `/api/v1/projects/${pid}/canvases`, { name: '八端口画布' })).body?.canvas?.id)
    const mkNodeC4 = async (body: Record<string, unknown>): Promise<number> => Number((await jreq('POST', `/api/v1/canvases/${C4}/nodes`, body)).body?.node?.id)
    const mkAssetRow = async (kind: string, name: string) => (await db.insert(assets).values({ projectId: pid, kind, name, purpose: 'reference', createdAt: T0, updatedAt: T0 }).returning())[0]!
    const aImg1 = await mkLooseAsset(pid, '端口图甲')
    const aImg2 = await mkLooseAsset(pid, '端口图乙')
    const aImg3 = await mkLooseAsset(pid, '端口图丙')
    const aVid = await mkAssetRow('video', '端口视频')
    const aAud = await mkAssetRow('audio', '端口音频')
    const nImg1 = await mkNodeC4({ kind: 'asset', assetId: aImg1.id, x: 0, y: 0 })
    const nImg2 = await mkNodeC4({ kind: 'asset', assetId: aImg2.id, x: 0, y: 60 })
    const nImg3 = await mkNodeC4({ kind: 'asset', assetId: aImg3.id, x: 0, y: 120 })
    const nVid = await mkNodeC4({ kind: 'asset', assetId: aVid.id, x: 0, y: 180 })
    const nAud = await mkNodeC4({ kind: 'asset', assetId: aAud.id, x: 0, y: 240 })
    const nT1 = await mkNodeC4({ kind: 'text', spec: { text: '提示词一' }, x: 0, y: 300 })
    const nT2 = await mkNodeC4({ kind: 'text', spec: { text: '提示词二' }, x: 0, y: 360 })
    const V = await mkNodeC4({ kind: 'gen', spec: { genKind: 'video', prompt: '', provider: 'probe-m81-missing-video' }, x: 400, y: 0 })
    const E = await mkNodeC4({
      kind: 'gen',
      spec: { genKind: 'image', prompt: '', provider: 'probe-m81-missing-image', edit: { mode: 'outpaint' } },
      x: 400,
      y: 100,
    })
    const L = await mkNodeC4({ kind: 'gen', spec: { genKind: 'llm', prompt: '' }, x: 400, y: 200 })
    const M = await mkNodeC4({ kind: 'gen', spec: { genKind: 'compose' }, x: 400, y: 300 })
    const AU = await mkNodeC4({ kind: 'gen', spec: { genKind: 'audio', prompt: '朗读文本' }, x: 400, y: 400 })
    const edgeSpecs: Array<[number, number, string]> = [
      [nImg1, V, 'reference'],
      [nImg2, V, 'first_frame'],
      [nImg3, V, 'last_frame'],
      [nT1, V, 'prompt'],
      [nImg1, E, 'source'],
      [nImg2, E, 'reference'],
      [nT1, E, 'prompt'],
      [nImg1, L, 'reference'],
      [nT1, L, 'text'],
      [nT2, L, 'prompt'],
      [nVid, M, 'video'],
      [nAud, M, 'audio'],
    ]
    const edgeStatuses: number[] = []
    for (const [from, to, port] of edgeSpecs) {
      edgeStatuses.push((await jreq('POST', `/api/v1/canvases/${C4}/edges`, { from, to, port })).status)
    }
    check(
      edgeStatuses.every((s) => s === 201),
      `8 端口夹具：12 条边全部建立（${edgeStatuses.join('/')}）`,
    )
    resetScenario('all-fail')
    const r6 = await jreq('POST', `/api/v1/canvases/${C4}/run`, { nodeIds: [V, E, L, M, AU] })
    const run6Id = Number(r6.body?.runId)
    check(r6.status === 200 && Number.isInteger(run6Id) && run6Id > 0 && r6.body?.started?.length === 5 && r6.body?.skipped?.length === 0, `8 端口执行：5 genKind 全部入队（started=${r6.body?.started?.length ?? '?'}/skipped=${JSON.stringify(r6.body?.skipped ?? [])}）`)
    const run6Row = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, run6Id)))[0]
    const snap6 = parseJson(run6Row?.templateSnapshot)
    const steps6 = await stepsOf(run6Id)
    const stepByKey = new Map(steps6.map((s) => [s.stepKey, s]))
    check(steps6.length === 5 && stepByKey.get(canvasStepKey(V))?.actionKey === 'ai_video' && stepByKey.get(canvasStepKey(E))?.actionKey === 'ai_image' && stepByKey.get(canvasStepKey(L))?.actionKey === 'ai_text' && stepByKey.get(canvasStepKey(M))?.actionKey === 'ffmpeg_merge' && stepByKey.get(canvasStepKey(AU))?.actionKey === 'tts', '各 genKind 的步骤 actionKey 落库正确（ai_video/ai_image/ai_text/ffmpeg_merge/tts）')
    check(canvasActionKeyOf('image') === 'ai_image' && canvasActionKeyOf('video') === 'ai_video' && canvasActionKeyOf('audio') === 'tts' && canvasActionKeyOf('llm') === 'ai_text' && canvasActionKeyOf('compose') === 'ffmpeg_merge', 'genKind → actionKey 映射与步骤落库一致')
    const allPorts = new Set<string>()
    for (const edge of (snap6?.canvas?.edges ?? []) as Array<{ port?: string }>) allPorts.add(String(edge?.port))
    check(snap6?.canvas?.edges?.length === 12 && EDGE_PORTS.every((p) => allPorts.has(p)) && allPorts.size === EDGE_PORTS.length, `8 端口转换：快照边端口集合恰好覆盖 ${EDGE_PORTS.length} 个端口`)
    const snapStep = (nodeId: number): any => (snap6?.steps ?? []).find((s: { inputs?: { canvas_node?: number } }) => s?.inputs?.canvas_node === nodeId)
    const portsOf = (nodeId: number): Record<string, Array<{ from: number }>> => snapStep(nodeId)?.inputs?.canvas_ports ?? {}
    const froms = (nodeId: number, port: string): number[] => (portsOf(nodeId)[port] ?? []).map((e) => e.from)
    check(JSON.stringify(froms(V, 'reference')) === JSON.stringify([nImg1]) && JSON.stringify(froms(V, 'first_frame')) === JSON.stringify([nImg2]) && JSON.stringify(froms(V, 'last_frame')) === JSON.stringify([nImg3]) && JSON.stringify(froms(V, 'prompt')) === JSON.stringify([nT1]), '8 端口转换：视频目标 reference/first_frame/last_frame/prompt 映射')
    check(JSON.stringify(froms(E, 'source')) === JSON.stringify([nImg1]) && JSON.stringify(froms(E, 'reference')) === JSON.stringify([nImg2]) && JSON.stringify(froms(E, 'prompt')) === JSON.stringify([nT1]), '8 端口转换：编辑目标 source/reference/prompt 映射')
    check(JSON.stringify(froms(L, 'reference')) === JSON.stringify([nImg1]) && JSON.stringify(froms(L, 'text')) === JSON.stringify([nT1]) && JSON.stringify(froms(L, 'prompt')) === JSON.stringify([nT2]), '8 端口转换：LLM 目标 reference/text/prompt 映射')
    check(JSON.stringify(froms(M, 'video')) === JSON.stringify([nVid]) && JSON.stringify(froms(M, 'audio')) === JSON.stringify([nAud]), '8 端口转换：合成目标 video/audio 映射')
    check(
      (snap6?.steps ?? []).every((s: { after?: unknown[] }) => Array.isArray(s?.after) && s.after.length === 0),
      '8 端口转换：上游素材不在本次执行集合 → 无步骤依赖',
    )
    const ids6 = ((r6.body?.started ?? []) as Array<{ taskIds: number[] }>).flatMap((s) => s.taskIds)
    const settled6 = await waitTasks(ids6)
    const settledRun6 = await waitRun(run6Id)
    const settledSteps6 = await stepsOf(run6Id)
    check(settled6.length === 5 && settled6.every((t) => t.status === 'failed' && String(t.errorMsg ?? '').length > 0), `8 端口执行：all-fail 桩下 5 类任务均失败收敛（实际 ${settled6.map((t) => t.status).join('/')}）`)
    const executed6 = settled6.filter((t) => String(t.errorMsg ?? '') !== UNEXECUTED_TASK_ERROR)
    const swept6 = settled6.filter((t) => String(t.errorMsg ?? '') === UNEXECUTED_TASK_ERROR)
    check(executed6.length === 2 && swept6.length === 3, `8 端口执行：首批 2 步真实执行失败，其余 3 步预建任务由失败清扫收口（实得 执行=${executed6.length}/清扫=${swept6.length}）`)
    check(settledSteps6.length === 5 && settledSteps6.every((s) => s.status === 'failed') && settledRun6?.status === 'failed', '8 端口执行：全失败 → 各 step failed、run failed')
    const docC4 = await jreq('GET', `/api/v1/canvases/${C4}`)
    const nodeOfDoc = (nodeId: number): { status?: string; canRun?: boolean; canCancel?: boolean } | undefined => (docC4.body?.nodes ?? []).find((n: { id?: number }) => n?.id === nodeId)
    check(
      [V, E, L, M, AU].every((id) => {
        const n = nodeOfDoc(id)
        return n?.status === 'failed' && n?.canRun === true && n?.canCancel === false
      }),
      `8 端口执行：失败清扫后 5 节点均为 failed/可重跑/非在途（实际 ${[V, E, L, M, AU].map((id) => `${nodeOfDoc(id)?.status}/${nodeOfDoc(id)?.canRun}/${nodeOfDoc(id)?.canCancel}`).join(' ')}）`,
    )
    // 首批未触达的 llm/compose/audio 逐个单节点执行，验证各自 genKind 真实进入执行路径
    const runSingle = async (nodeId: number) => {
      const resp = await jreq('POST', `/api/v1/nodes/${nodeId}/run`, {})
      const runId = Number(resp.body?.runId)
      const taskIds = ((resp.body?.taskIds ?? []) as number[]).slice()
      const tasks = taskIds.length ? await waitTasks(taskIds) : []
      const runRow = Number.isInteger(runId) && runId > 0 ? await waitRun(runId) : null
      const steps = Number.isInteger(runId) && runId > 0 ? await stepsOf(runId) : []
      return { resp, task: tasks[0], runRow, steps }
    }
    const runL = await runSingle(L)
    check(runL.resp.status === 200 && runL.task?.status === 'failed' && !!runL.task?.errorMsg && runL.task.errorMsg !== UNEXECUTED_TASK_ERROR && runL.runRow?.status === 'failed' && runL.steps.length === 1 && runL.steps[0]?.actionKey === 'ai_text' && runL.steps[0]?.status === 'failed', `llm 单节点执行：ai_text 路径真实失败（${String(runL.task?.errorMsg ?? '').slice(0, 60)}）`)
    const runM = await runSingle(M)
    check(runM.resp.status === 200 && runM.task?.status === 'failed' && !!runM.task?.errorMsg && runM.task.errorMsg !== UNEXECUTED_TASK_ERROR && runM.runRow?.status === 'failed' && runM.steps.length === 1 && runM.steps[0]?.actionKey === 'ffmpeg_merge' && runM.steps[0]?.status === 'failed', `compose 单节点执行：ffmpeg_merge 路径真实失败（${String(runM.task?.errorMsg ?? '').slice(0, 60)}）`)
    const runAU = await runSingle(AU)
    check(runAU.resp.status === 200 && runAU.task?.status === 'failed' && !!runAU.task?.errorMsg && runAU.task.errorMsg !== UNEXECUTED_TASK_ERROR && runAU.runRow?.status === 'failed' && runAU.steps.length === 1 && runAU.steps[0]?.actionKey === 'tts' && runAU.steps[0]?.status === 'failed', `audio 单节点执行：tts 路径真实失败（${String(runAU.task?.errorMsg ?? '').slice(0, 60)}）`)
  } finally {
    globalThis.fetch = guardFetch
    if (imgCfg) await db.delete(apiConfigs).where(eq(apiConfigs.id, imgCfg.id))
    if (llmCfg) await db.delete(apiConfigs).where(eq(apiConfigs.id, llmCfg.id))
    delete process.env[IMG_KEY]
    delete process.env[LLM_KEY]
  }
  check(getEgress() === 0, 'execute 节全程零出网')
  check(mockCalls.length > 0 && mockCalls.every((u) => u.startsWith('http://probe-m81.local/')), `execute 节出网全部落在本地桩（${mockCalls.length} 次）`)
}
