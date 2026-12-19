/**
 * 端点指纹漂移 + 画布失败任务凭受理号续跑探针（离线 fetch 桩 + 隔离库，零真实外发/零计费）：
 *   1) 流水线 ai-image：入队 params 落生效端点指纹；指纹未变时仍传 resumeTaskId 零 POST 续取；
 *      实例 configHash 变化后旧 taskId 不再查询，清掉后按新端点重新提交并更新 taskId；
 *   2) music-gen：已成功产物端点漂移仍直接复用零请求；未成功行端点漂移清旧 taskId/resultAssetId 后重提；
 *   3) 画布失败任务凭 taskId 续跑（POST /tasks/:id/retry）：行复位 pending 后只查询成功、零新 POST、resultAssetId 落库；
 *      无 taskId → 400 no_task_id；节点忙碌 → 409 node_busy（并发仅一个成功）；端点漂移 → 409 endpoint_changed；
 *      旧行缺指纹且无 provider/model → 409 endpoint_unverified；
 *   4) F-1 画布/entity-refgen 执行期与恢复期端点漂移：不静默清 taskId、不新提交，保留 taskId 落 failed 带端点变更语义；
 *   5) 非画布且无 run/step 任务重试保持原行为 400 no_step。
 *
 * 运行（apps/server 目录）：
 *   npx tsx scripts/probe-canvas-resume.ts
 */
import { and, desc, eq, inArray } from 'drizzle-orm'
import type { NodeSpec } from '../src/services/creation'
import { isolatedEnv, makeChecker } from './probe-lib'
import {
  bytes,
  json,
  makeWaitTerminal,
  MP3_BYTES,
  PNG_BYTES,
  seedResilienceWorkspace,
} from './probes/kit-resilience-lib'

const ENV = isolatedEnv('canvas-resume')

async function main(): Promise<void> {
  const { initDb, db } = await import('../src/db')
  await initDb()
  const { apiConfigs, assets, canvases, canvasNodes, characters, genTasks, pipelineRuns, pipelineSteps, projects } =
    await import('../src/db/schema')
  const { createLogger } = await import('../src/logger')
  const { ensureProjectDirs, writeTextAsset } = await import('../src/services/storage')
  const { app } = await import('../src/app')
  const { aiImage } = await import('../src/pipeline/actions/ai-image')
  const { generateMusicAsset } = await import('../src/services/music-gen')
  const { recoverEntityRefTasks } = await import('../src/services/entity-refgen')
  const { recoverCanvasTasks } = await import('../src/services/creation/gen')
  const { makeCreateTask } = await import('../src/pipeline/context')

  const log = createLogger('probe-canvas-resume')
  const checker = makeChecker(log)
  const { check } = checker
  const T0 = Date.now()
  process.env.PROBE_KIT_RESILIENCE_KEY = 'probe-key-canvas-resume'
  const { pid, canvas } = await seedResilienceWorkspace({
    db,
    projects,
    canvases,
    apiConfigs,
    ensureProjectDirs,
    T0,
  })

  type Sent = { url: string; method: string }
  let sent: Sent[] = []
  let handler: (url: string, method: string, init?: RequestInit) => Promise<Response> = async (url) => {
    throw new Error(`未配置 fetch 桩：${url}`)
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    const method = String(init?.method || 'GET').toUpperCase()
    sent.push({ url, method })
    return handler(url, method, init)
  }) as typeof fetch

  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const waitTerminal = makeWaitTerminal({ db, genTasks, eq, sleep })
  const jreq = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const init: RequestInit = { method }
    if (body !== undefined) {
      init.headers = { 'content-type': 'application/json' }
      init.body = JSON.stringify(body)
    }
    const res = await app.request(path, init)
    let parsed: any = null
    try {
      parsed = await res.json()
    } catch {
      /* 非 JSON */
    }
    return { status: res.status, body: parsed }
  }

  let comfySeq = 0
  const comfyHandler = async (url: string, method: string): Promise<Response> => {
    if (url === 'http://probe-comfy.local/prompt' && method === 'POST') {
      comfySeq += 1
      return json({ prompt_id: `comfy-${comfySeq}` })
    }
    if (url.startsWith('http://probe-comfy.local/history/')) {
      const id = decodeURIComponent(url.split('/history/')[1]!.split('?')[0]!)
      return json({ [id]: { outputs: { '9': { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } } } })
    }
    if (url.startsWith('http://probe-comfy.local/view?')) return bytes(PNG_BYTES, 'image/png')
    throw new Error(`未知 comfy 请求：${method} ${url}`)
  }

  const mkNode = async (spec: NodeSpec): Promise<number> =>
    (
      await db
        .insert(canvasNodes)
        .values({ canvasId: canvas.id, kind: 'gen', spec: JSON.stringify(spec), createdAt: T0, updatedAt: T0 })
        .returning({ id: canvasNodes.id })
    )[0]!.id

  const mkCanvasTask = async (
    nodeId: number,
    opts: {
      status: string
      taskId?: string | null
      params?: string
      prompt?: string
      provider?: string | null
      model?: string | null
    },
  ) =>
    (
      await db
        .insert(genTasks)
        .values({
          projectId: pid,
          canvasNodeId: nodeId,
          kind: 'image',
          provider: opts.provider === undefined ? 'comfyui_image' : opts.provider,
          model: opts.model === undefined ? 'probe-model' : opts.model,
          prompt: opts.prompt ?? 'canvas resume probe',
          params: opts.params ?? '{}',
          taskId: opts.taskId ?? null,
          status: opts.status,
          attempts: 1,
          errorMsg: opts.status === 'failed' ? 'old failure' : null,
          completedAt: opts.status === 'failed' ? T0 : null,
          createdAt: T0,
          updatedAt: T0,
        })
        .returning()
    )[0]!

  try {
    // ================= 1) 流水线 ai-image：指纹未变零 POST 续取 / 实例配置漂移清旧 taskId 重提 =================
    {
      handler = comfyHandler
      const shotsAsset = await writeTextAsset(pid, {
        name: 'probe-shots.json',
        content: JSON.stringify([{ id: 's1', image_prompt: 'a probe cat' }]),
        purpose: 'storyboard',
        format: 'storyboard-json',
        params: {},
      })
      const [run] = await db
        .insert(pipelineRuns)
        .values({ projectId: pid, templateKey: 'mengbao-episode', chainKind: 'route', input: '{}', createdAt: T0, updatedAt: T0 })
        .returning()
      const [step] = await db
        .insert(pipelineSteps)
        .values({
          runId: run!.id,
          seq: 0,
          stepKey: 'frames',
          actionKey: 'ai_image',
          title: '首帧',
          status: 'running',
          attempts: 1,
          createdAt: T0,
          updatedAt: T0,
        })
        .returning()
      const logs: string[] = []
      const storage = await import('../src/services/storage')
      const ctx = {
        run: run!,
        step: step!,
        template: { key: 'mengbao-episode', version: 1, name: '探针', genre: 'story', inputs: [], steps: [] },
        def: {
          key: 'frames',
          action: 'ai_image',
          title: '首帧',
          inputs: {},
          params: { use_character_refs: false, use_style_preset: false },
          batch: { field: 'shots', maxConcurrent: 1, retry: 0 },
        },
        input: {},
        settings: { image: { provider: 'comfyui_image', model: 'probe-model', size: '1024x1024' } },
        log: (s: string) => logs.push(s),
        assetIdsOf: (key: string) => (key === 'shots' ? [shotsAsset.id] : []),
        readText: storage.readTextAsset,
        pathOf: async (id: number) =>
          storage.absPathOf((await db.select().from(assets).where(eq(assets.id, id)).limit(1))[0]!.relPath!),
        assetsOf: async (ids: number[]) => (ids.length ? await db.select().from(assets).where(inArray(assets.id, ids)) : []),
        createTask: makeCreateTask(run!, step!),
      } as never
      const taskRows = async () =>
        await db.select().from(genTasks).where(and(eq(genTasks.runId, run!.id), eq(genTasks.stepId, step!.id)))

      sent = []
      await aiImage(ctx)
      const row1 = (await taskRows())[0]!
      const fp1 = (JSON.parse(row1.params) as { endpointFingerprint?: { configHash?: string; configId?: number } })
        .endpointFingerprint
      check(
        row1.status === 'succeeded' && row1.taskId === 'comfy-1' && row1.resultAssetId != null && !!fp1?.configHash && Number.isInteger(fp1?.configId),
        `ai-image 首次提交落 taskId 与端点指纹（status=${row1.status}/taskId=${row1.taskId}/fp=${JSON.stringify(fp1)}）`,
      )

      // 指纹未变：failed + 已持 taskId → 只查询历史，零 POST
      await db
        .update(genTasks)
        .set({ status: 'failed', resultAssetId: null, errorMsg: 'probe keep taskId', attempts: 0, completedAt: null })
        .where(eq(genTasks.id, row1.id))
      sent = []
      await aiImage(ctx)
      const row2 = (await taskRows())[0]!
      check(
        row2.status === 'succeeded' && row2.taskId === 'comfy-1' && row2.resultAssetId != null,
        `ai-image 指纹未变复用旧受理号续跑成功（status=${row2.status}/taskId=${row2.taskId}）`,
      )
      check(
        sent.filter((r) => r.method === 'POST').length === 0 && sent.some((r) => r.url.includes('/history/comfy-1')),
        `ai-image 指纹未变续跑零 POST（方法=${sent.map((r) => r.method).join(',')}）`,
      )

      // 实例 configHash 漂移：清旧 taskId，重新提交并更新 taskId；旧 taskId 不再查询
      await db
        .update(genTasks)
        .set({ status: 'failed', resultAssetId: null, taskId: 'comfy-old-stale', errorMsg: 'probe drift', attempts: 0, completedAt: null })
        .where(eq(genTasks.id, row1.id))
      const comfyCfg = (
        await db
          .select()
          .from(apiConfigs)
          .where(and(eq(apiConfigs.providerKey, 'comfyui_image'), eq(apiConfigs.serviceType, 'image')))
          .limit(1)
      )[0]!
      await db
        .update(apiConfigs)
        .set({
          extra: JSON.stringify({ workflow_json: JSON.stringify({ '1': { inputs: {} } }), probe: 'config-drift' }),
          updatedAt: Date.now(),
        })
        .where(eq(apiConfigs.id, comfyCfg.id))
      sent = []
      logs.length = 0
      await aiImage(ctx)
      const row3 = (await taskRows())[0]!
      check(
        row3.status === 'succeeded' && row3.taskId === 'comfy-2' && row3.resultAssetId != null,
        `ai-image 端点 configHash 漂移后重提并更新 taskId（taskId=${row3.taskId}/status=${row3.status}）`,
      )
      check(
        sent.filter((r) => r.method === 'POST').length === 1 &&
          !sent.some((r) => r.url.includes('comfy-old-stale')) &&
          sent.some((r) => r.url.includes('/history/comfy-2')),
        `ai-image 漂移后仅新提交 1 次 POST 且不查询旧 taskId（请求=${sent.map((r) => `${r.method} ${r.url}`).join(' | ')}）`,
      )
    }

    // ================= 2) music-gen：端点漂移清旧 taskId/resultAssetId 并重新提交 =================
    {
      let musicSeq = 0
      handler = async (url, method) => {
        if (url === 'http://probe-music.local/v1/instrumental/generate' && method === 'POST') {
          musicSeq += 1
          return json({ id: `music-${musicSeq}`, status: 'preparing' })
        }
        if (url.startsWith('http://probe-music.local/v1/instrumental/query/')) {
          const id = decodeURIComponent(url.split('/query/')[1]!.split('?')[0]!)
          return json({ status: 'succeeded', choices: [{ url: `http://probe-music.local/${id}.mp3`, duration: 1000 }] })
        }
        if (url.endsWith('.mp3')) return bytes(MP3_BYTES, 'audio/mpeg')
        throw new Error(`未知 music 请求：${method} ${url}`)
      }
      const [mrun] = await db
        .insert(pipelineRuns)
        .values({ projectId: pid, templateKey: 'probe-canvas-resume', status: 'running', input: '{}', createdAt: T0, updatedAt: T0 })
        .returning()
      const [mstep] = await db
        .insert(pipelineSteps)
        .values({
          runId: mrun!.id,
          seq: 0,
          stepKey: 'music',
          actionKey: 'bgm_merge',
          title: '生乐',
          status: 'running',
          attempts: 1,
          createdAt: T0,
          updatedAt: T0,
        })
        .returning()
      const mlogs: string[] = []
      const createMusicTask = makeCreateTask({ id: mrun!.id, projectId: pid }, { id: mstep!.id })
      const mctx = {
        run: { id: mrun!.id, projectId: pid },
        step: { id: mstep!.id },
        log: (s: string) => mlogs.push(s),
        createTask: createMusicTask,
      } as never
      const musicRows = async () =>
        await db
          .select()
          .from(genTasks)
          .where(and(eq(genTasks.runId, mrun!.id), eq(genTasks.stepId, mstep!.id)))
          .orderBy(desc(genTasks.id))
      sent = []
      const a1 = await generateMusicAsset(mctx, '探针纯音乐')
      const mrow1 = (await musicRows())[0]!
      check(
        a1 !== null && mrow1.status === 'succeeded' && mrow1.taskId === 'music-1',
        `music-gen 首次提交落 taskId 与指纹（taskId=${mrow1.taskId}/status=${mrow1.status}）`,
      )
      const musicCfg = (
        await db
          .select()
          .from(apiConfigs)
          .where(and(eq(apiConfigs.providerKey, 'mureka_music'), eq(apiConfigs.serviceType, 'music')))
          .limit(1)
      )[0]!
      await db
        .update(apiConfigs)
        .set({ extra: JSON.stringify({ probe: 'music-drift' }), updatedAt: Date.now() })
        .where(eq(apiConfigs.id, musicCfg.id))
      sent = []
      mlogs.length = 0
      const a2 = await generateMusicAsset(mctx, '探针纯音乐')
      const mrow2 = (await musicRows())[0]!
      check(
        a1 !== null &&
          a2 !== null &&
          a2.id === a1.id &&
          mrow2.id === mrow1.id &&
          mrow2.status === 'succeeded' &&
          mrow2.taskId === 'music-1' &&
          mrow2.resultAssetId === mrow1.resultAssetId &&
          sent.length === 0,
        `music-gen 已成功产物端点漂移仍直接复用（asset#${a2?.id}/taskId=${mrow2.taskId}/请求数=${sent.length}）`,
      )
      await db
        .update(genTasks)
        .set({ status: 'failed', resultAssetId: null, errorMsg: 'probe failed', attempts: 1, completedAt: null })
        .where(eq(genTasks.id, mrow1.id))
      sent = []
      mlogs.length = 0
      const a3 = await generateMusicAsset(mctx, '探针纯音乐')
      const mrow3 = (await musicRows())[0]!
      check(
        a3 !== null &&
          mrow3.id === mrow1.id &&
          mrow3.status === 'succeeded' &&
          mrow3.taskId === 'music-2' &&
          mrow3.attempts === 1 &&
          mrow3.resultAssetId !== mrow1.resultAssetId,
        `music-gen 未成功行端点漂移清旧 taskId/resultAssetId 后重提（taskId=${mrow3.taskId}/attempts=${mrow3.attempts}/asset=${mrow3.resultAssetId}）`,
      )
      check(
        sent.filter((r) => r.method === 'POST').length === 1 &&
          !sent.some((r) => r.url.includes('/query/music-1')) &&
          sent.some((r) => r.url.includes('/query/music-2')),
        `music-gen 未成功行漂移重新提交 1 次且不查询旧 taskId（请求=${sent.map((r) => `${r.method} ${r.url}`).join(' | ')}）`,
      )
    }

    // ================= 3) 画布失败任务凭 taskId 续跑（新入口） =================
    {
      handler = comfyHandler
      const imageSpec: NodeSpec = {
        genKind: 'image',
        prompt: 'canvas resume probe',
        provider: 'comfyui_image',
        model: 'probe-model',
      }

      // 3a) failed + taskId：复位 pending → 执行器只查询（零新 POST）→ resultAssetId 落库
      const nodeOk = await mkNode(imageSpec)
      const tOk = await mkCanvasTask(nodeOk, { status: 'failed', taskId: 'canvas-resume-1' })
      sent = []
      const rOk = await jreq('POST', `/api/v1/tasks/${tOk.id}/retry`)
      check(rOk.status === 200 && rOk.body?.ok === true, `画布续跑入口：failed+taskId → 200 ok（status=${rOk.status}/body=${JSON.stringify(rOk.body)}）`)
      await waitTerminal(tOk.id, 20_000)
      const tOkAfter = (await db.select().from(genTasks).where(eq(genTasks.id, tOk.id)))[0]!
      check(
        tOkAfter.status === 'succeeded' && tOkAfter.taskId === 'canvas-resume-1' && tOkAfter.resultAssetId != null && tOkAfter.attempts === 1,
        `画布续跑：续跑成功并保留 taskId/落库产物（status=${tOkAfter.status}/taskId=${tOkAfter.taskId}/asset=${tOkAfter.resultAssetId}/attempts=${tOkAfter.attempts}）`,
      )
      check(
        sent.filter((r) => r.method === 'POST').length === 0 && sent.some((r) => r.url.includes('/history/canvas-resume-1')),
        `画布续跑凭 taskId 只查询零新 POST（请求=${sent.map((r) => `${r.method} ${r.url}`).join(' | ')}）`,
      )

      // 3b) failed 但无 taskId → 400 no_task_id 且不启动新任务
      const nodeNo = await mkNode(imageSpec)
      const tNo = await mkCanvasTask(nodeNo, { status: 'failed', taskId: null })
      sent = []
      const rNo = await jreq('POST', `/api/v1/tasks/${tNo.id}/retry`)
      await sleep(100)
      const tNoAfter = (await db.select().from(genTasks).where(eq(genTasks.id, tNo.id)))[0]!
      const noRows = await db.select().from(genTasks).where(eq(genTasks.canvasNodeId, nodeNo))
      check(
        rNo.status === 400 && rNo.body?.error?.code === 'no_task_id' && String(rNo.body?.error?.message ?? '').includes('无外部受理号'),
        `画布续跑：无 taskId → 400 no_task_id 明确报错（status=${rNo.status}/code=${rNo.body?.error?.code}）`,
      )
      check(tNoAfter.status === 'failed' && noRows.length === 1 && sent.length === 0, '画布续跑：无 taskId 不启动任务/不外发请求')

      // 3c) 同节点已有 processing 任务 → 409 node_busy
      const nodeBusy = await mkNode(imageSpec)
      await db.insert(genTasks).values({
        projectId: pid,
        canvasNodeId: nodeBusy,
        kind: 'image',
        provider: 'comfyui_image',
        model: 'probe-model',
        prompt: 'busy blocker',
        params: '{}',
        status: 'processing',
        attempts: 1,
        createdAt: T0,
        updatedAt: T0,
      })
      const tBusy = await mkCanvasTask(nodeBusy, { status: 'failed', taskId: 'canvas-busy-1' })
      sent = []
      const rBusy = await jreq('POST', `/api/v1/tasks/${tBusy.id}/retry`)
      const tBusyAfter = (await db.select().from(genTasks).where(eq(genTasks.id, tBusy.id)))[0]!
      check(
        rBusy.status === 409 && rBusy.body?.error?.code === 'node_busy',
        `画布续跑：节点忙碌 → 409 node_busy（status=${rBusy.status}/code=${rBusy.body?.error?.code}）`,
      )
      check(tBusyAfter.status === 'failed' && sent.length === 0, '画布续跑：节点忙碌时不改行/不外发')

      // 3d) 端点指纹漂移 → 409 endpoint_changed（绝不静默新付费提交）
      const nodeDrift = await mkNode(imageSpec)
      const ccfg = (
        await db
          .select()
          .from(apiConfigs)
          .where(and(eq(apiConfigs.providerKey, 'comfyui_image'), eq(apiConfigs.serviceType, 'image')))
          .limit(1)
      )[0]!
      const staleParams = JSON.stringify({
        endpointFingerprint: { providerKey: 'comfyui_image', model: 'probe-model', configId: ccfg.id, configHash: 'stale-hash' },
      })
      const tDrift = await mkCanvasTask(nodeDrift, { status: 'failed', taskId: 'canvas-drift-1', params: staleParams })
      sent = []
      const rDrift = await jreq('POST', `/api/v1/tasks/${tDrift.id}/retry`)
      const tDriftAfter = (await db.select().from(genTasks).where(eq(genTasks.id, tDrift.id)))[0]!
      check(
        rDrift.status === 409 && rDrift.body?.error?.code === 'endpoint_changed',
        `画布续跑：端点指纹漂移 → 409 endpoint_changed（status=${rDrift.status}/code=${rDrift.body?.error?.code}）`,
      )
      check(
        tDriftAfter.status === 'failed' && tDriftAfter.taskId === 'canvas-drift-1' && sent.length === 0,
        '画布续跑：指纹漂移拒绝且保留失败行/不外发新请求',
      )

      // 3e) 旧行无指纹且 provider/model 列均空 → 409 endpoint_unverified（fail-closed）
      const nodeUnv = await mkNode(imageSpec)
      const tUnv = await mkCanvasTask(nodeUnv, {
        status: 'failed',
        taskId: 'canvas-unverified-1',
        provider: null,
        model: null,
      })
      sent = []
      const rUnv = await jreq('POST', `/api/v1/tasks/${tUnv.id}/retry`)
      const tUnvAfter = (await db.select().from(genTasks).where(eq(genTasks.id, tUnv.id)))[0]!
      check(
        rUnv.status === 409 &&
          rUnv.body?.error?.code === 'endpoint_unverified' &&
          String(rUnv.body?.error?.message ?? '').includes('无法核验'),
        `画布续跑：旧行无指纹且无 provider/model → 409 endpoint_unverified（status=${rUnv.status}/code=${rUnv.body?.error?.code}）`,
      )
      check(
        tUnvAfter.status === 'failed' && tUnvAfter.taskId === 'canvas-unverified-1' && sent.length === 0,
        '画布续跑：无法核验端点时拒绝并保留失败行/不外发',
      )

      // 3f) 同节点两个不同 failed 任务并发续跑：仅一个成功，另一个 409 node_busy
      const nodeConc = await mkNode(imageSpec)
      const tConc1 = await mkCanvasTask(nodeConc, { status: 'failed', taskId: 'canvas-conc-1' })
      const tConc2 = await mkCanvasTask(nodeConc, { status: 'failed', taskId: 'canvas-conc-2' })
      sent = []
      const [rConc1, rConc2] = await Promise.all([
        jreq('POST', `/api/v1/tasks/${tConc1.id}/retry`),
        jreq('POST', `/api/v1/tasks/${tConc2.id}/retry`),
      ])
      const concStatuses = [rConc1.status, rConc2.status].sort((a, b) => a - b)
      const concRejected = rConc1.status === 409 ? rConc1 : rConc2
      check(
        concStatuses[0] === 200 && concStatuses[1] === 409 && concRejected.body?.error?.code === 'node_busy',
        `并发续跑同节点两个不同 failed 任务：仅一个 200 另一个 409 node_busy（status=${rConc1.status}/${rConc2.status}/code=${concRejected.body?.error?.code}）`,
      )
      await waitTerminal(tConc1.id, 20_000)
      await waitTerminal(tConc2.id, 20_000)
      const concRows = await db.select().from(genTasks).where(inArray(genTasks.id, [tConc1.id, tConc2.id]))
      const concSucceeded = concRows.filter((r) => r.status === 'succeeded')
      const concFailed = concRows.filter((r) => r.status === 'failed')
      check(
        concSucceeded.length === 1 &&
          concFailed.length === 1 &&
          concSucceeded[0]!.resultAssetId != null &&
          concFailed[0]!.errorMsg === 'old failure' &&
          sent.filter((r) => r.method === 'POST').length === 0,
        `并发续跑：恰一条成功落产物、另一条保持 failed，全程零新 POST（成功=${concSucceeded.length}/失败=${concFailed.length}）`,
      )

      // 3g) F-1 执行期漂移：pending+taskId 行被恢复入队后执行器拒绝，保留 taskId、零新提交
      const nodeExecDrift = await mkNode(imageSpec)
      const tExecDrift = await mkCanvasTask(nodeExecDrift, {
        status: 'pending',
        taskId: 'canvas-exec-drift-1',
        params: staleParams,
      })
      sent = []
      await recoverCanvasTasks()
      await waitTerminal(tExecDrift.id, 20_000)
      const tExecAfter = (await db.select().from(genTasks).where(eq(genTasks.id, tExecDrift.id)))[0]!
      check(
        tExecAfter.status === 'failed' &&
          tExecAfter.taskId === 'canvas-exec-drift-1' &&
          String(tExecAfter.errorMsg ?? '').includes('端点/型号已变更') &&
          String(tExecAfter.errorMsg ?? '').includes('无法续跑'),
        `F-1 执行期端点漂移：拒绝续跑并落 failed 带端点变更语义（taskId=${tExecAfter.taskId}/errorMsg=${String(tExecAfter.errorMsg).slice(0, 60)}）`,
      )
      check(sent.length === 0, `F-1 执行期端点漂移：零新请求（实得 ${sent.length}）`)

      // 3h) F-1 恢复期漂移：processing+taskId 不重新入队、不清 taskId，直接 failed
      const nodeRecDrift = await mkNode(imageSpec)
      const tRecDrift = await mkCanvasTask(nodeRecDrift, {
        status: 'processing',
        taskId: 'canvas-recover-drift-1',
        params: staleParams,
      })
      sent = []
      const recDrift = await recoverCanvasTasks()
      const tRecDriftAfter = (await db.select().from(genTasks).where(eq(genTasks.id, tRecDrift.id)))[0]!
      check(
        recDrift.failed >= 1 &&
          tRecDriftAfter.status === 'failed' &&
          tRecDriftAfter.taskId === 'canvas-recover-drift-1' &&
          String(tRecDriftAfter.errorMsg ?? '').includes('端点/型号已变更') &&
          String(tRecDriftAfter.errorMsg ?? '').includes('不可自动续跑'),
        `F-1 恢复期端点漂移：直接 failed 且保留 taskId（status=${tRecDriftAfter.status}/taskId=${tRecDriftAfter.taskId}/errorMsg=${String(tRecDriftAfter.errorMsg).slice(0, 60)}）`,
      )
      check(sent.length === 0, `F-1 恢复期端点漂移：不重新入队/零新请求（实得 ${sent.length}）`)

      // 3i) F-1/M-3 恢复期无法核验：旧行无指纹也无 provider/model → failed 且不自动续跑
      const nodeRecUnv = await mkNode(imageSpec)
      const tRecUnv = await mkCanvasTask(nodeRecUnv, {
        status: 'processing',
        taskId: 'canvas-recover-unverified-1',
        provider: null,
        model: null,
      })
      sent = []
      await recoverCanvasTasks()
      const tRecUnvAfter = (await db.select().from(genTasks).where(eq(genTasks.id, tRecUnv.id)))[0]!
      check(
        tRecUnvAfter.status === 'failed' &&
          tRecUnvAfter.taskId === 'canvas-recover-unverified-1' &&
          String(tRecUnvAfter.errorMsg ?? '').includes('无法核验') &&
          String(tRecUnvAfter.errorMsg ?? '').includes('不可自动续跑') &&
          sent.length === 0,
        `F-1/M-3 恢复期无法核验端点：直接 failed 保留 taskId/零新请求（errorMsg=${String(tRecUnvAfter.errorMsg).slice(0, 60)}）`,
      )
    }

    // ================= 4) entity-refgen 端点漂移：执行期/恢复期均不静默新提交 =================
    {
      handler = comfyHandler
      await db
        .update(projects)
        .set({ settings: JSON.stringify({ image: { provider: 'comfyui_image', model: 'probe-model', size: '1024x1024' } }) })
        .where(eq(projects.id, pid))
      const [entity] = await db
        .insert(characters)
        .values({
          projectId: pid,
          kind: 'character',
          name: '指纹探针角色',
          aliases: '[]',
          appearance: '黑发少年，藏青长衫',
          states: '[]',
          refAssetIds: '[]',
          createdAt: T0,
          updatedAt: T0,
        })
        .returning()
      const ccfg = (
        await db
          .select()
          .from(apiConfigs)
          .where(and(eq(apiConfigs.providerKey, 'comfyui_image'), eq(apiConfigs.serviceType, 'image')))
          .limit(1)
      )[0]!
      const refStale = JSON.stringify({
        source: 'entity_ref_gen',
        entity_id: entity!.id,
        variant_index: 0,
        size: '1024x1024',
        endpointFingerprint: { providerKey: 'comfyui_image', model: 'probe-model', configId: ccfg.id, configHash: 'stale-ref-hash' },
      })
      const mkRefTask = async (status: string, taskId: string, params: string) =>
        (
          await db
            .insert(genTasks)
            .values({
              projectId: pid,
              runId: null,
              stepId: null,
              canvasNodeId: null,
              kind: 'image',
              provider: 'comfyui_image',
              model: 'probe-model',
              prompt: 'ref drift probe',
              params,
              taskId,
              status,
              attempts: 1,
              errorMsg: status === 'failed' ? 'old failure' : null,
              completedAt: null,
              createdAt: T0,
              updatedAt: T0,
            })
            .returning()
        )[0]!

      // 4a) 恢复期漂移：processing+taskId 不自动续跑
      const tRefRec = await mkRefTask('processing', 'ref-recover-drift-1', refStale)
      sent = []
      const refRec = await recoverEntityRefTasks()
      const tRefRecAfter = (await db.select().from(genTasks).where(eq(genTasks.id, tRefRec.id)))[0]!
      check(
        refRec.failed >= 1 &&
          tRefRecAfter.status === 'failed' &&
          tRefRecAfter.taskId === 'ref-recover-drift-1' &&
          String(tRefRecAfter.errorMsg ?? '').includes('端点/型号已变更') &&
          String(tRefRecAfter.errorMsg ?? '').includes('不可自动续跑') &&
          sent.length === 0,
        `F-1 entity-refgen 恢复期漂移：直接 failed 保留 taskId/零新请求（taskId=${tRefRecAfter.taskId}/errorMsg=${String(tRefRecAfter.errorMsg).slice(0, 60)}）`,
      )

      // 4b) 执行期漂移：pending+taskId 重新入队后执行器拒绝，零新提交
      const tRefExec = await mkRefTask('pending', 'ref-exec-drift-1', refStale)
      sent = []
      await recoverEntityRefTasks()
      await waitTerminal(tRefExec.id, 20_000)
      const tRefExecAfter = (await db.select().from(genTasks).where(eq(genTasks.id, tRefExec.id)))[0]!
      check(
        tRefExecAfter.status === 'failed' &&
          tRefExecAfter.taskId === 'ref-exec-drift-1' &&
          String(tRefExecAfter.errorMsg ?? '').includes('端点/型号已变更') &&
          String(tRefExecAfter.errorMsg ?? '').includes('无法续跑原已受理任务') &&
          sent.length === 0,
        `F-1 entity-refgen 执行期漂移：拒绝续跑保留 taskId/零新请求（taskId=${tRefExecAfter.taskId}/errorMsg=${String(tRefExecAfter.errorMsg).slice(0, 60)}）`,
      )
    }

    // ================= 5) 非画布且无 run/step 任务重试保持原行为 =================
    {
      const [tNon] = await db
        .insert(genTasks)
        .values({
          projectId: pid,
          runId: null,
          stepId: null,
          canvasNodeId: null,
          kind: 'image',
          prompt: 'non canvas retry',
          params: '{}',
          status: 'failed',
          attempts: 1,
          createdAt: T0,
          updatedAt: T0,
        })
        .returning()
      const rNon = await jreq('POST', `/api/v1/tasks/${tNon!.id}/retry`)
      check(
        rNon.status === 400 && rNon.body?.error?.code === 'no_step',
        `非画布无 run/step 任务重试保持 400 no_step（status=${rNon.status}/code=${rNon.body?.error?.code}）`,
      )
    }
  } finally {
    globalThis.fetch = realFetch
  }

  console.log(`\n==== 画布续跑与端点指纹漂移探针结果: ${checker.failed > 0 ? `${checker.failed} 项失败` : '全部通过'} ====`)
  process.exitCode = checker.failed > 0 ? 1 : 0
}

try {
  await main()
} catch (err) {
  console.error(`探针异常终止: ${(err as Error).stack ?? String(err)}`)
  process.exitCode = 1
} finally {
  ENV.cleanup()
}
