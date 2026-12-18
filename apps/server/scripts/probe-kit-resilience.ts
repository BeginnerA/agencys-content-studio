/**
 * 宿主侧断网/重启续跑接线探针（离线 fetch 桩 + 隔离库，零真实外发、零计费）：
 *   1) 画布图像路径：onAccepted 把受理号落库，续跑传 resumeTaskId 跳过提交（零 POST）；
 *   2) 自动重投唯一判据：仅 ProviderHttpError && retryable===true 才重试一次
 *      （429 可重试；submit 超时/结果未知与普通 Error 不重试）；
 *   3) 视频路径：adapter.fetchResult 存在时走 fetchResult 取产物，凭持久化 taskId 续取不重新提交；
 *   4) recoverCanvasTasks：pending 重新入队 / processing+taskId 自动续跑且零第二次 POST /
 *      processing 无受理号置 failed 待人工核对；
 *   5) recoverEntityRefTasks 同类语义，且续跑同样不重复提交；
 *   6) 音乐生成：真 pipeline 上下文持久化受理号并支持 resumeTaskId 续跑，假上下文保持旧行为。
 *
 * 运行（apps/server 目录）：
 *   node --import tsx scripts/probe-kit-resilience.ts
 */
import type { InputPlan, NodeSpec } from '../src/services/creation'
import { isolatedEnv, makeChecker } from './probe-lib'

const ENV = isolatedEnv('kit-resilience')

type Reply = Response
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const bytes = (data: Buffer | Uint8Array | string, type: string): Response =>
  new Response(data, { status: 200, headers: { 'content-type': type } })

const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const PNG_BYTES = Buffer.from(PNG_1X1, 'base64')
const MP3_BYTES = Uint8Array.from([0x49, 0x44, 0x33, 0x00, 0x01, 0x02])

async function main(): Promise<void> {
  const { initDb, db } = await import('../src/db')
  await initDb()
  const {
    projects,
    canvases,
    canvasNodes,
    apiConfigs,
    genTasks,
    characters,
    pipelineRuns,
    pipelineSteps,
  } = await import('../src/db/schema')
  const { and, eq, desc } = await import('drizzle-orm')
  const { createLogger } = await import('../src/logger')
  const { ensureProjectDirs } = await import('../src/services/storage')
  const { executeOnce } = await import('../src/services/creation/gen/execute')
  const { startCanvasNodeRun, recoverCanvasTasks } = await import('../src/services/creation/gen')
  const { recoverEntityRefTasks, REFGEN_SOURCE } = await import('../src/services/entity-refgen')
  const { generateMusicAsset } = await import('../src/services/music-gen')
  const { makeCreateTask } = await import('../src/pipeline/context')
  const { ProviderHttpError, getVideoAdapter, registerVideoAdapter } = await import('@agencys/ai-provider-kit')
  const { isRetryableProviderError } = await import('../src/services/provider-error')

  const log = createLogger('probe-kit-resilience')
  const checker = makeChecker(log)
  const { check } = checker

  const T0 = Date.now()
  process.env.PROBE_KIT_RESILIENCE_KEY = 'probe-key-resilience'
  const pid = (
    await db
      .insert(projects)
      .values({ name: '宿主断网重启探针', genre: 'other', templateKey: 'probe-kit-resilience', settings: '{}', tags: '[]', createdAt: T0, updatedAt: T0 })
      .returning()
  )[0]!.id
  ensureProjectDirs(pid)
  const canvas = (
    await db.insert(canvases).values({ projectId: pid, name: '恢复探针画布', createdAt: T0, updatedAt: T0 }).returning()
  )[0]!

  // 实例配置：comfyui 图像（异步内部轮询 + 受理号续跑）、openai 图像（重试判据）、google 视频、mureka 音乐
  await db.insert(apiConfigs).values([
    {
      providerKey: 'comfyui_image',
      serviceType: 'image',
      name: 'probe comfy image',
      baseUrl: 'http://probe-comfy.local',
      apiKeyRef: 'env:PROBE_KIT_RESILIENCE_KEY',
      model: 'probe-model',
      extra: JSON.stringify({ workflow_json: JSON.stringify({ '1': { inputs: {} } }) }),
      priority: 0,
      isDefault: 1,
      isActive: 1,
      createdAt: T0,
      updatedAt: T0,
    },
    {
      providerKey: 'openai_image',
      serviceType: 'image',
      name: 'probe openai image',
      baseUrl: 'http://probe-openai.local/v1',
      apiKeyRef: 'env:PROBE_KIT_RESILIENCE_KEY',
      model: 'gpt-image-2',
      extra: '{}',
      priority: 1,
      isDefault: 0,
      isActive: 1,
      createdAt: T0,
      updatedAt: T0,
    },
    {
      providerKey: 'google_video',
      serviceType: 'video',
      name: 'probe google video',
      baseUrl: 'http://probe-video.local',
      apiKeyRef: 'env:PROBE_KIT_RESILIENCE_KEY',
      model: 'gemini-omni-1.1-flash',
      extra: '{}',
      priority: 0,
      isDefault: 1,
      isActive: 1,
      createdAt: T0,
      updatedAt: T0,
    },
    {
      providerKey: 'mureka_music',
      serviceType: 'music',
      name: 'probe mureka music',
      baseUrl: 'http://probe-music.local',
      apiKeyRef: 'env:PROBE_KIT_RESILIENCE_KEY',
      model: 'auto',
      extra: '{}',
      priority: 0,
      isDefault: 1,
      isActive: 1,
      createdAt: T0,
      updatedAt: T0,
    },
  ])

  const emptyPlan = (over: Partial<InputPlan> = {}): InputPlan => ({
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
    ...over,
  })

  const mkNode = async (spec: NodeSpec) =>
    (
      await db
        .insert(canvasNodes)
        .values({ canvasId: canvas.id, kind: 'gen', spec: JSON.stringify(spec), createdAt: T0, updatedAt: T0 })
        .returning()
    )[0]!

  type Sent = { url: string; method: string; body?: string }
  let sent: Sent[] = []
  let handler: (url: string, method: string, init?: RequestInit) => Promise<Reply> = async (url) => {
    throw new Error(`未配置 fetch 桩：${url}`)
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    const method = String(init?.method || 'GET').toUpperCase()
    sent.push({ url, method, ...(typeof init?.body === 'string' ? { body: init.body } : {}) })
    return handler(url, method, init)
  }) as typeof fetch

  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const waitTerminal = async (taskId: number, timeoutMs = 20_000): Promise<void> => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const row = (await db.select().from(genTasks).where(eq(genTasks.id, taskId)))[0]
      if (!row || ['succeeded', 'failed', 'cancelled'].includes(row.status)) return
      await sleep(100)
    }
  }

  try {
    // ================= 1) 画布图像：onAccepted 落库 + resumeTaskId 零 POST =================
    {
      let comfyPromptSeq = 0
      handler = async (url, method) => {
        if (url === 'http://probe-comfy.local/prompt' && method === 'POST') {
          comfyPromptSeq += 1
          return json({ prompt_id: `canvas-img-${comfyPromptSeq}` })
        }
        if (url.startsWith('http://probe-comfy.local/history/')) {
          const id = decodeURIComponent(url.split('/history/')[1]!.split('?')[0]!)
          return json({ [id]: { outputs: { '9': { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } } } })
        }
        if (url.startsWith('http://probe-comfy.local/view?')) return bytes(PNG_BYTES, 'image/png')
        throw new Error(`未知请求：${method} ${url}`)
      }
      const spec: NodeSpec = { genKind: 'image', prompt: 'onAccepted probe', provider: 'comfyui_image', model: 'probe-model' }
      const node = await mkNode(spec)
      const task = (
        await db
          .insert(genTasks)
          .values({
            projectId: pid,
            canvasNodeId: node.id,
            kind: 'image',
            provider: 'comfyui_image',
            model: 'probe-model',
            prompt: 'onAccepted probe',
            params: '{}',
            status: 'processing',
            attempts: 1,
            createdAt: T0,
            updatedAt: T0,
          })
          .returning()
      )[0]!
      sent = []
      await executeOnce(task.id, task, node, canvas, spec, emptyPlan())
      const after = (await db.select().from(genTasks).where(eq(genTasks.id, task.id)))[0]!
      check(
        after.status === 'succeeded' && after.taskId === 'canvas-img-1' && after.resultAssetId !== null,
        `画布图像 onAccepted 落库 taskId（实得 status=${after.status}/taskId=${after.taskId}）`,
      )
      check(
        sent.filter((r) => r.method === 'POST').length === 1 && sent.some((r) => r.url.endsWith('/prompt')),
        `画布图像首次提交恰好 1 次 POST（实得 ${sent.filter((r) => r.method === 'POST').length}）`,
      )

      // 续跑：另一条已持受理号的任务直接以 resumeTaskId 取回，零 POST
      const resumeTask = (
        await db
          .insert(genTasks)
          .values({
            projectId: pid,
            canvasNodeId: node.id,
            kind: 'image',
            provider: 'comfyui_image',
            model: 'probe-model',
            prompt: 'resume probe',
            params: '{}',
            taskId: 'canvas-img-resume',
            status: 'processing',
            attempts: 1,
            createdAt: T0,
            updatedAt: T0,
          })
          .returning()
      )[0]!
      sent = []
      await executeOnce(resumeTask.id, resumeTask, node, canvas, spec, emptyPlan())
      const resumeAfter = (await db.select().from(genTasks).where(eq(genTasks.id, resumeTask.id)))[0]!
      check(
        resumeAfter.status === 'succeeded' && resumeAfter.taskId === 'canvas-img-resume' && resumeAfter.resultAssetId !== null,
        `画布图像续跑成功并保留受理号（实得 ${resumeAfter.status}/${resumeAfter.taskId}）`,
      )
      check(
        sent.length > 0 && sent.every((r) => r.method === 'GET') && sent.some((r) => r.url.includes('/history/canvas-img-resume')),
        `画布图像续跑传 resumeTaskId 零 POST（请求方法：${sent.map((r) => r.method).join(',')}）`,
      )
    }

    // ================= 2) 自动重投判据：仅 ProviderHttpError && retryable===true =================
    {
      check(
        !isRetryableProviderError(new Error('plain')) &&
          isRetryableProviderError(
            new ProviderHttpError({ provider: 'p', stage: 'submit', status: 429, kind: 'rate_limit', message: '429' }),
          ) &&
          !isRetryableProviderError(
            new ProviderHttpError({ provider: 'p', stage: 'submit', kind: 'timeout', message: 'timeout' }),
          ),
        '自动重投判据：仅 ProviderHttpError && retryable===true（429 可重试；timeout 结果未知与普通 Error 否）',
      )

      const openaiSpec: NodeSpec = { genKind: 'image', prompt: '重试判据', provider: 'openai_image', model: 'gpt-image-2' }
      const node = await mkNode(openaiSpec)
      let calls = 0
      let mode: '429' | 'timeout' | 'plain' = '429'
      handler = async (url, method) => {
        if (!url.startsWith('http://probe-openai.local/v1/images/generations')) throw new Error(`未知请求：${method} ${url}`)
        calls += 1
        if (mode === '429') {
          if (calls === 1) return json({ error: { message: 'rate limit' } }, 429)
          return json({ data: [{ b64_json: PNG_1X1 }] })
        }
        if (mode === 'timeout') throw new DOMException('This operation was aborted', 'AbortError')
        return json({})
      }

      // 429：可重试一次成功
      mode = '429'
      calls = 0
      sent = []
      const r429 = await startCanvasNodeRun(node.id)
      await waitTerminal(r429.taskId)
      const row429 = (await db.select().from(genTasks).where(eq(genTasks.id, r429.taskId)))[0]!
      check(
        row429.status === 'succeeded' && row429.attempts === 2 && calls === 2,
        `429 可重试：重试一次后成功（status=${row429.status}/attempts=${row429.attempts}/calls=${calls}）`,
      )

      // submit 超时（outcomeUnknown=true, retryable=false）：不重试
      mode = 'timeout'
      calls = 0
      sent = []
      const rTimeout = await startCanvasNodeRun(node.id)
      await waitTerminal(rTimeout.taskId)
      const rowTimeout = (await db.select().from(genTasks).where(eq(genTasks.id, rTimeout.taskId)))[0]!
      check(
        rowTimeout.status === 'failed' && rowTimeout.attempts === 1 && calls === 1,
        `submit 超时结果未知不重试（status=${rowTimeout.status}/attempts=${rowTimeout.attempts}/calls=${calls}）`,
      )

      // 普通 Error（200 缺产物）：不重试
      mode = 'plain'
      calls = 0
      sent = []
      const rPlain = await startCanvasNodeRun(node.id)
      await waitTerminal(rPlain.taskId)
      const rowPlain = (await db.select().from(genTasks).where(eq(genTasks.id, rPlain.taskId)))[0]!
      check(
        rowPlain.status === 'failed' && rowPlain.attempts === 1 && calls === 1,
        `普通 Error 不自动重投（status=${rowPlain.status}/attempts=${rowPlain.attempts}/calls=${calls}）`,
      )
    }

    // ================= 3) 视频 fetchResult 路径 + 重启凭 taskId 续取不提交 =================
    {
      const originalVideoAdapter = getVideoAdapter('google_video')
      let videoGenerateCalls = 0
      const fetchResultCalls: string[] = []
      const fakeVideoAdapter = {
        provider: 'google_video',
        generate: async () => {
          videoGenerateCalls += 1
          throw new Error('不应重新提交视频任务')
        },
        query: async () => {
          throw new Error('不应调用 query（存在 fetchResult 时应走 fetchResult）')
        },
        fetchResult: async (taskId: string) => {
          fetchResultCalls.push(taskId)
          return { kind: 'base64' as const, data: PNG_1X1, mime: 'image/png' }
        },
      }
      registerVideoAdapter('google_video', fakeVideoAdapter as never)
      try {
        const videoSpec: NodeSpec = {
          genKind: 'video',
          prompt: '重启视频续取',
          provider: 'google_video',
          model: 'gemini-omni-1.1-flash',
        }
        const node = await mkNode(videoSpec)
        const task = (
          await db
            .insert(genTasks)
            .values({
              projectId: pid,
              canvasNodeId: node.id,
              kind: 'video',
              provider: 'google_video',
              model: 'gemini-omni-1.1-flash',
              prompt: '重启视频续取',
              params: '{}',
              taskId: 'video-task-resume-1',
              status: 'processing',
              attempts: 1,
              createdAt: T0,
              updatedAt: T0,
            })
            .returning()
        )[0]!
        await executeOnce(task.id, task, node, canvas, videoSpec, emptyPlan())
        const after = (await db.select().from(genTasks).where(eq(genTasks.id, task.id)))[0]!
        check(
          after.status === 'succeeded' && after.resultAssetId !== null && after.taskId === 'video-task-resume-1',
          `视频续取成功且保留受理号（实得 ${after.status}/${after.taskId}）`,
        )
        check(
          videoGenerateCalls === 0 && fetchResultCalls.length === 1 && fetchResultCalls[0] === 'video-task-resume-1',
          `视频存在 fetchResult 时走 fetchResult 且凭 taskId 续取不提交（generate=${videoGenerateCalls}/fetchResult=${fetchResultCalls.join(',')}）`,
        )
      } finally {
        registerVideoAdapter('google_video', originalVideoAdapter)
      }
    }

    // ================= 4) recoverCanvasTasks 新语义 =================
    {
      let promptSeq = 0
      handler = async (url, method) => {
        if (url === 'http://probe-comfy.local/prompt' && method === 'POST') {
          promptSeq += 1
          return json({ prompt_id: promptSeq === 1 ? 'canvas-auto-1' : `canvas-auto-${promptSeq}` })
        }
        if (url.startsWith('http://probe-comfy.local/history/')) {
          const id = decodeURIComponent(url.split('/history/')[1]!.split('?')[0]!)
          return json({ [id]: { outputs: { '9': { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } } } })
        }
        if (url.startsWith('http://probe-comfy.local/view?')) return bytes(PNG_BYTES, 'image/png')
        throw new Error(`未知请求：${method} ${url}`)
      }
      const spec: NodeSpec = { genKind: 'image', prompt: '恢复续跑', provider: 'comfyui_image', model: 'probe-model' }
      const node = await mkNode(spec)
      const now = Date.now()
      const mk = async (opts: { status: string; taskId?: string | null; attempts?: number }) =>
        (
          await db
            .insert(genTasks)
            .values({
              projectId: pid,
              canvasNodeId: node.id,
              kind: 'image',
              provider: 'comfyui_image',
              model: 'probe-model',
              prompt: '恢复续跑',
              params: '{}',
              status: opts.status,
              taskId: opts.taskId ?? null,
              attempts: opts.attempts ?? 0,
              createdAt: now,
              updatedAt: now,
            })
            .returning({ id: genTasks.id })
        )[0]!.id
      const tPending = await mk({ status: 'pending' })
      const tResumed = await mk({ status: 'processing', taskId: 'resume-canvas-1', attempts: 2 })
      const tInFlight = await mk({ status: 'processing', attempts: 1 })
      sent = []
      const rec = await recoverCanvasTasks()
      check(
        rec.failed >= 1 && rec.resumed >= 1 && rec.requeued >= 1,
        `recoverCanvasTasks 返回 {failed,resumed,requeued}（${JSON.stringify(rec)}）`,
      )
      await waitTerminal(tPending)
      await waitTerminal(tResumed)
      const pendingAfter = (await db.select().from(genTasks).where(eq(genTasks.id, tPending)))[0]!
      const resumedAfter = (await db.select().from(genTasks).where(eq(genTasks.id, tResumed)))[0]!
      const inFlightAfter = (await db.select().from(genTasks).where(eq(genTasks.id, tInFlight)))[0]!
      check(
        pendingAfter.status === 'succeeded' && pendingAfter.taskId === 'canvas-auto-1',
        `recoverCanvasTasks：pending 重新入队并执行成功（taskId=${pendingAfter.taskId}）`,
      )
      check(
        resumedAfter.status === 'succeeded' && resumedAfter.taskId === 'resume-canvas-1' && resumedAfter.attempts === 3,
        `recoverCanvasTasks：processing+taskId 自动续跑（status=${resumedAfter.status}/taskId=${resumedAfter.taskId}/attempts=${resumedAfter.attempts}）`,
      )
      check(
        sent.filter((r) => r.method === 'POST').length === 1 && sent.filter((r) => r.method === 'POST')[0]!.url.endsWith('/prompt'),
        `recoverCanvasTasks：续跑任务零第二次 POST（POST=${sent.filter((r) => r.method === 'POST').length}）`,
      )
      check(
        inFlightAfter.status === 'failed' &&
          inFlightAfter.errorMsg === '服务重启中断：提交在途无受理号，结果未知，待人工核对（未自动重投）',
        'recoverCanvasTasks：processing 无受理号 → failed 待人工核对',
      )
    }

    // ================= 5) recoverEntityRefTasks 同类语义 =================
    {
      await db
        .update(projects)
        .set({ settings: JSON.stringify({ image: { provider: 'comfyui_image', model: 'probe-model', size: '1024x1024' } }) })
        .where(eq(projects.id, pid))
      const entityId = (
        await db
          .insert(characters)
          .values({
            projectId: pid,
            kind: 'character',
            name: '恢复探针角色',
            aliases: '[]',
            appearance: '黑发少年，藏青长衫',
            states: '[]',
            refAssetIds: '[]',
            createdAt: T0,
            updatedAt: T0,
          })
          .returning()
      )[0]!.id
      let promptSeq = 0
      handler = async (url, method) => {
        if (url === 'http://probe-comfy.local/prompt' && method === 'POST') {
          promptSeq += 1
          return json({ prompt_id: `ref-pending-${promptSeq}` })
        }
        if (url.startsWith('http://probe-comfy.local/history/')) {
          const id = decodeURIComponent(url.split('/history/')[1]!.split('?')[0]!)
          return json({ [id]: { outputs: { '9': { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } } } })
        }
        if (url.startsWith('http://probe-comfy.local/view?')) return bytes(PNG_BYTES, 'image/png')
        throw new Error(`未知请求：${method} ${url}`)
      }
      const params = JSON.stringify({ source: REFGEN_SOURCE, entity_id: entityId, variant_index: 0, size: '1024x1024' })
      const now = Date.now()
      const mk = async (opts: { status: string; taskId?: string | null; attempts?: number }) =>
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
              prompt: '恢复探针角色',
              params,
              status: opts.status,
              taskId: opts.taskId ?? null,
              attempts: opts.attempts ?? 0,
              createdAt: now,
              updatedAt: now,
            })
            .returning({ id: genTasks.id })
        )[0]!.id
      const tPending = await mk({ status: 'pending' })
      const tResumed = await mk({ status: 'processing', taskId: 'ref-resume-1', attempts: 2 })
      const tInFlight = await mk({ status: 'processing', attempts: 1 })
      sent = []
      const rec = await recoverEntityRefTasks()
      check(
        rec.failed >= 1 && rec.resumed >= 1 && rec.requeued >= 1,
        `recoverEntityRefTasks 返回 {failed,resumed,requeued}（${JSON.stringify(rec)}）`,
      )
      await waitTerminal(tPending)
      await waitTerminal(tResumed)
      const pendingAfter = (await db.select().from(genTasks).where(eq(genTasks.id, tPending)))[0]!
      const resumedAfter = (await db.select().from(genTasks).where(eq(genTasks.id, tResumed)))[0]!
      const inFlightAfter = (await db.select().from(genTasks).where(eq(genTasks.id, tInFlight)))[0]!
      check(
        pendingAfter.status === 'succeeded' && pendingAfter.taskId === 'ref-pending-1' && pendingAfter.resultAssetId !== null,
        `recoverEntityRefTasks：pending 重新入队并成功（taskId=${pendingAfter.taskId}）`,
      )
      check(
        resumedAfter.status === 'succeeded' &&
          resumedAfter.taskId === 'ref-resume-1' &&
          resumedAfter.attempts === 3 &&
          resumedAfter.resultAssetId !== null,
        `recoverEntityRefTasks：processing+taskId 自动续跑（attempts=${resumedAfter.attempts}/taskId=${resumedAfter.taskId}）`,
      )
      check(
        sent.filter((r) => r.method === 'POST').length === 1,
        `recoverEntityRefTasks：续跑不重复提交（POST=${sent.filter((r) => r.method === 'POST').length}）`,
      )
      check(
        inFlightAfter.status === 'failed' &&
          inFlightAfter.errorMsg === '服务重启中断：提交在途无受理号，结果未知，待人工核对（未自动重投）',
        'recoverEntityRefTasks：processing 无受理号 → failed 待人工核对',
      )
    }

    // ================= 6) 音乐生成：onAccepted 落库 + resumeTaskId 续跑 + 假上下文旧行为 =================
    {
      const now = Date.now()
      const runId = (
        await db
          .insert(pipelineRuns)
          .values({ projectId: pid, templateKey: 'probe-kit-resilience', status: 'running', input: '{}', createdAt: now, updatedAt: now })
          .returning()
      )[0]!.id
      const stepId = (
        await db
          .insert(pipelineSteps)
          .values({ runId, seq: 0, stepKey: 'music', actionKey: 'bgm_merge', title: '生乐', status: 'running', attempts: 1, createdAt: now, updatedAt: now })
          .returning()
      )[0]!.id
      const createTask = makeCreateTask({ id: runId, projectId: pid }, { id: stepId })
      const mkCtx = (withCreateTask: boolean) =>
        ({
          run: { id: runId, projectId: pid },
          step: { id: stepId },
          log: (s: string) => logs.push(s),
          ...(withCreateTask ? { createTask } : {}),
        }) as never
      let logs: string[] = []
      let mode: 'first' | 'resume' | 'fake' = 'first'
      handler = async (url, method) => {
        if (url === 'http://probe-music.local/v1/instrumental/generate' && method === 'POST') {
          if (mode === 'resume') throw new Error('resume 路径不应出现 POST')
          return json({ id: mode === 'fake' ? 'music-task-fake' : 'music-task-1', status: 'preparing' })
        }
        if (url.startsWith('http://probe-music.local/v1/instrumental/query/')) {
          const id = decodeURIComponent(url.split('/query/')[1]!.split('?')[0]!)
          return json({ status: 'succeeded', choices: [{ url: `http://probe-music.local/${id}.mp3`, duration: 1000 }] })
        }
        if (url.endsWith('.mp3')) return bytes(MP3_BYTES, 'audio/mpeg')
        throw new Error(`未知请求：${method} ${url}`)
      }
      const ctx = mkCtx(true)
      sent = []
      logs = []
      const asset1 = await generateMusicAsset(ctx, '轻快开场纯音乐')
      const rows1 = await db
        .select()
        .from(genTasks)
        .where(and(eq(genTasks.runId, runId), eq(genTasks.stepId, stepId)))
        .orderBy(desc(genTasks.id))
      const musicRow = rows1.find((r) => r.kind === 'music')
      check(
        asset1 !== null && !!musicRow && musicRow.taskId === 'music-task-1' && musicRow.status === 'succeeded' && musicRow.resultAssetId === asset1.id,
        `音乐生成 onAccepted 落库任务行（taskId=${musicRow?.taskId}/status=${musicRow?.status}）`,
      )
      check(
        sent.filter((r) => r.method === 'POST').length === 1,
        `音乐生成首次提交 1 次 POST（实得 ${sent.filter((r) => r.method === 'POST').length}）`,
      )

      // 同 run/step/同 prompt 再跑：已有 taskId → resumeTaskId 零 POST
      mode = 'resume'
      sent = []
      logs = []
      const asset2 = await generateMusicAsset(ctx, '轻快开场纯音乐')
      check(
        asset2 !== null && sent.length >= 2 && sent.every((r) => r.method === 'GET'),
        `音乐生成 resumeTaskId 续跑零 POST（请求方法：${sent.map((r) => r.method).join(',')}）`,
      )
      check(
        logs.some((s) => s.includes('复用已受理任务') && s.includes('music-task-1')),
        `音乐生成续跑日志区分复用已受理任务（日志：${logs.find((s) => s.includes('复用已受理任务')) ?? '无'}）`,
      )

      // 假上下文（无 createTask）：保持旧行为，不持久化任务行
      mode = 'fake'
      sent = []
      logs = []
      const assetFake = await generateMusicAsset(mkCtx(false), '假上下文音乐')
      const rowsAfterFake = await db
        .select()
        .from(genTasks)
        .where(and(eq(genTasks.runId, runId), eq(genTasks.stepId, stepId)))
      check(
        assetFake !== null && rowsAfterFake.length === 1 && sent.filter((r) => r.method === 'POST').length === 1,
        `假上下文音乐生成走旧行为（不新建任务行；行数=${rowsAfterFake.length}）`,
      )
    }
  } finally {
    globalThis.fetch = realFetch
  }

  console.log(`\n==== kit 断网/重启韧性宿主探针结果: ${checker.failed > 0 ? `${checker.failed} 项失败` : '全部通过'} ====`)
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
