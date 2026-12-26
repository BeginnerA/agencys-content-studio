/** 画幅继承：显式节点画幅优先于项目钉住画幅、项目钉住写入即生效、视频执行实际下发 ratio 与节点画幅一致 */
import type { M81ProbeCtx } from './ctx'

export async function runAspect(ctx: M81ProbeCtx): Promise<void> {
  const { check, jreq, db, T0, getEgress } = ctx
  const { apiConfigs, assets, genTasks } = await import('../../../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const { buildNodeTaskParams } = await import('../../../src/services/creation/gen/params')
  const { prepareCanvasNodeRun } = await import('../../../src/services/creation/gen/queue')
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const TERMINAL_TASK = new Set(['succeeded', 'failed', 'cancelled'])

  // ---- 纯函数：buildNodeTaskParams 画幅优先级 ----
  const plan = {
    referenceAssetIds: [],
    firstFrameAssetId: null,
    lastFrameAssetId: null,
    sourceAssetId: null,
    promptText: null,
    videoAssetIds: [],
    audioAssetIds: [],
    textInputs: [],
    promptSource: null,
    textSources: [],
    entitySources: [],
    problems: [],
    notes: [],
  }
  const baseSpec = { genKind: 'image', prompt: '画幅' }
  const callParams = buildNodeTaskParams as (spec: any, opts: any) => Record<string, unknown>
  const arOf = (spec: any, opts: any): unknown => callParams(spec, opts)['aspectRatio']
  check(arOf(baseSpec, { stylePresetIds: [], plan }) === null, `无节点画幅且无钉住画幅时回空（实得 ${String(arOf(baseSpec, { stylePresetIds: [], plan }))}）`)
  check(arOf({ ...baseSpec, aspectRatio: '4:3' }, { stylePresetIds: [], plan }) === '4:3', '节点显式画幅直接写入任务参数')
  check(arOf(baseSpec, { stylePresetIds: [], plan, pinnedAspectRatio: '21:9' }) === '21:9', '节点未声明画幅时继承项目钉住画幅')
  check(arOf({ ...baseSpec, aspectRatio: '4:3' }, { stylePresetIds: [], plan, pinnedAspectRatio: '21:9' }) === '4:3', `节点显式画幅优先于项目钉住画幅（实得 ${String(arOf({ ...baseSpec, aspectRatio: '4:3' }, { stylePresetIds: [], plan, pinnedAspectRatio: '21:9' }))}）`)
  check(arOf(baseSpec, { stylePresetIds: [], plan, pinnedAspectRatio: null }) === null, '钉住画幅为空时任务参数回空')

  // ---- 路由级：项目钉住变更传导到节点准备参数且不落任务 ----
  const proj = await ctx.mkProject('画幅继承探针', { video: { aspect_ratio: '21:9' } })
  check(proj.status === 201 && Number.isInteger(Number(proj.body?.project?.id)), `画幅继承项目创建（实得 ${proj.status}）`)
  const pid = Number(proj.body.project.id)
  const can = await jreq('POST', `/api/v1/projects/${pid}/canvases`, { name: '画幅继承画布' })
  const cid = Number(can.body?.canvas?.id)
  check(can.status === 201 && Number.isInteger(cid) && cid > 0, `画幅继承画布创建（实得 ${can.status}）`)
  const mkGenNode = async (spec: Record<string, unknown>, y: number): Promise<number> => {
    const r = await jreq('POST', `/api/v1/canvases/${cid}/nodes`, { kind: 'gen', spec, x: 0, y })
    if (r.status !== 201 || !r.body?.node?.id) throw new Error(`画幅继承节点创建失败：${JSON.stringify(r.body)}`)
    return Number(r.body.node.id)
  }
  const NI = await mkGenNode({ genKind: 'image', prompt: '继承画幅' }, 0)
  const NV = await mkGenNode({ genKind: 'video', prompt: '视频画幅继承', provider: 'volcengine_video', model: 'doubao-seedance-2-0-mini-260615' }, 100)
  const NE = await mkGenNode({ genKind: 'image', prompt: '显式画幅', aspectRatio: '4:3' }, 200)

  const preparedAr = async (nodeId: number): Promise<unknown> => {
    const entry = await prepareCanvasNodeRun(nodeId, 1)
    return (JSON.parse(entry.params) as Record<string, unknown>)['aspectRatio']
  }
  const countTasks = async (): Promise<number> => (await db.select().from(genTasks).where(eq(genTasks.projectId, pid))).length
  const tasksBefore = await countTasks()
  const arNI = await preparedAr(NI)
  const arNV = await preparedAr(NV)
  const arNE = await preparedAr(NE)
  check(arNI === '21:9', `图片节点准备参数继承项目钉住画幅（实得 ${String(arNI)}）`)
  check(arNV === '21:9', `视频节点准备参数继承项目钉住画幅（实得 ${String(arNV)}）`)
  check(arNE === '4:3', `显式画幅节点不被项目钉住覆盖（实得 ${String(arNE)}）`)
  check((await countTasks()) === tasksBefore, `节点准备不写生成任务（计数 ${tasksBefore}→${await countTasks()}）`)

  const patch16 = await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { video: { aspect_ratio: '16:9' } } })
  const ar16 = await preparedAr(NI)
  check(patch16.status === 200 && ar16 === '16:9', `项目钉住画幅改为 16:9 后节点准备跟随（实得 ${patch16.status}/${String(ar16)}）`)
  const patchBlank = await jreq('PATCH', `/api/v1/projects/${pid}`, { settings: { video: { aspect_ratio: '  ' } } })
  const arBlank = await preparedAr(NI)
  check(patchBlank.status === 200 && arBlank === null, `项目钉住画幅清空为空白后节点准备不再继承画幅（实得 ${patchBlank.status}/${String(arBlank)}）`)

  // ---- 执行级：真实路由视频生成按继承/显式画幅下发 ratio ----
  const projV = await ctx.mkProject('画幅继承视频探针', { video: { aspect_ratio: '21:9' } })
  const pidV = Number(projV.body?.project?.id)
  const canV = await jreq('POST', `/api/v1/projects/${pidV}/canvases`, { name: '画幅继承视频画布' })
  const cidV = Number(canV.body?.canvas?.id)
  check(projV.status === 201 && Number.isInteger(pidV) && canV.status === 201 && Number.isInteger(cidV), `视频画幅项目与画布建立（实得 ${projV.status}/${canV.status}）`)
  const mkVNode = async (spec: Record<string, unknown>, x: number): Promise<number> => {
    const r = await jreq('POST', `/api/v1/canvases/${cidV}/nodes`, { kind: 'gen', spec, x, y: 0 })
    if (r.status !== 201 || !r.body?.node?.id) throw new Error(`视频画幅节点创建失败：${JSON.stringify(r.body)}`)
    return Number(r.body.node.id)
  }
  const V21 = await mkVNode({ genKind: 'video', prompt: '视频画幅继承', provider: 'volcengine_video', model: 'doubao-seedance-2-0-mini-260615' }, 0)
  const V43 = await mkVNode({ genKind: 'video', prompt: '显式画幅', provider: 'volcengine_video', model: 'doubao-seedance-2-0-mini-260615', aspectRatio: '4:3' }, 200)

  const nowCfg = T0
  const [vidCfg] = await db
    .insert(apiConfigs)
    .values({
      providerKey: 'volcengine_video',
      serviceType: 'video',
      name: 'probe-m81-video',
      baseUrl: 'http://probe-m81.local/v1',
      apiKeyRef: 'env:PROBE_M81_VID_KEY',
      model: 'doubao-seedance-2-0-mini-260615',
      extra: '{}',
      pricing: '{}',
      priority: 0,
      isDefault: 1,
      isActive: 1,
      createdAt: nowCfg,
      updatedAt: nowCfg,
    })
    .returning({ id: apiConfigs.id })
  process.env['PROBE_M81_VID_KEY'] = 'probe-m81-video-key'
  const guardFetch = globalThis.fetch
  const mockCalls: string[] = []
  const submitted: Array<{ ratio: string; text: string }> = []
  const VIDEO_URL = 'http://probe-m81.local/gen.mp4'
  globalThis.fetch = (async (input: unknown, init?: unknown): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : String((input as { url?: string } | null)?.url ?? input)
    mockCalls.push(url)
    if (url.includes('/contents/generations/tasks')) {
      const opts = (init ?? {}) as { body?: unknown }
      let rawBody = ''
      if (typeof opts.body === 'string') rawBody = opts.body
      else if (opts.body instanceof Uint8Array) rawBody = new TextDecoder().decode(opts.body)
      else if (input instanceof Request) rawBody = await input.clone().text()
      let parsed: any = {}
      try {
        parsed = JSON.parse(rawBody || '{}')
      } catch {
        parsed = {}
      }
      const content = Array.isArray(parsed?.content) ? parsed.content : []
      const textItem = content.find((c: { type?: string }) => c?.type === 'text')
      submitted.push({ ratio: String(parsed?.ratio ?? ''), text: String(textItem?.text ?? '') })
      return Response.json({ video_url: VIDEO_URL })
    }
    if (url === VIDEO_URL) {
      const bytes = Uint8Array.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00, 0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d])
      return new Response(bytes, { status: 200, headers: { 'content-type': 'video/mp4' } })
    }
    return Response.json({ error: { message: 'probe-m81-video-blocked' } }, { status: 400 })
  }) as typeof fetch

  try {
    const runNode = async (nodeId: number): Promise<number> => {
      const r = await jreq('POST', `/api/v1/nodes/${nodeId}/run`, {})
      if (r.status !== 200 || !Number.isInteger(Number(r.body?.taskId))) throw new Error(`视频画幅节点入队失败：${JSON.stringify(r.body)}`)
      return Number(r.body.taskId)
    }
    const waitTask = async (taskId: number, timeoutMs = 30_000) => {
      const deadline = Date.now() + timeoutMs
      for (;;) {
        const row = (await db.select().from(genTasks).where(eq(genTasks.id, taskId)))[0]
        if (row && TERMINAL_TASK.has(row.status)) return row
        if (Date.now() > deadline) return row
        await sleep(120)
      }
    }
    const t21 = await runNode(V21)
    const row21 = await waitTask(t21)
    check(row21?.status === 'succeeded' && row21?.resultAssetId != null, `继承画幅视频任务成功产出资产（状态 ${row21?.status} / 资产 ${row21?.resultAssetId}）`)
    const t43 = await runNode(V43)
    const row43 = await waitTask(t43)
    check(row43?.status === 'succeeded' && row43?.resultAssetId != null, `显式画幅视频任务成功产出资产（状态 ${row43?.status} / 资产 ${row43?.resultAssetId}）`)

    const assetRow = (
      await db
        .select()
        .from(assets)
        .where(eq(assets.id, Number(row21?.resultAssetId)))
    )[0]
    check(assetRow?.kind === 'video' && assetRow?.purpose === 'creation_video', `视频产物登记为 creation_video 资产（实得 kind=${assetRow?.kind} purpose=${assetRow?.purpose}）`)

    const subInherit = submitted.find((s) => s.text.includes('视频画幅继承'))
    const subExplicit = submitted.find((s) => s.text.includes('显式画幅'))
    check(submitted.length === 2 && subInherit?.ratio === '21:9' && subExplicit?.ratio === '4:3', `视频提交 body 的 ratio 取节点显式画幅优先、否则继承项目钉住（实得 ${JSON.stringify(submitted)}）`)
  } finally {
    globalThis.fetch = guardFetch
    if (vidCfg?.id != null) await db.delete(apiConfigs).where(eq(apiConfigs.id, vidCfg.id))
    delete process.env['PROBE_M81_VID_KEY']
  }

  check(getEgress() === 0, 'aspect 节全程零出网')
  check(mockCalls.length > 0 && mockCalls.every((u) => u.startsWith('http://probe-m81.local/')), `视频模拟通道仅命中本机桩域名（实得 ${JSON.stringify(mockCalls)}）`)
}
