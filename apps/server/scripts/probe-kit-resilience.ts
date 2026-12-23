/**
 * 宿主侧断网/重启续跑接线探针（离线 fetch 桩 + 隔离库，零真实外发、零计费）：
 *   1) 画布图像路径：onAccepted 把受理号落库，续跑传 resumeTaskId 跳过提交（零 POST）；
 *   2) 自动重投唯一判据：仅 ProviderHttpError && retryable===true 才重试一次
 *      （429 可重试；submit 超时/结果未知与普通 Error 不重试）；
 *   3) 视频路径：adapter.fetchResult 存在时走 fetchResult 取产物，凭持久化 taskId 续取不重新提交；
 *   4) recoverCanvasTasks：pending 重新入队 / processing+taskId 自动续跑且零第二次 POST /
 *      processing 无受理号置 failed 待人工核对；
 *   5) recoverEntityRefTasks 同类语义，且续跑同样不重复提交；
 *   6) 音乐生成：真 pipeline 上下文持久化受理号并支持 resumeTaskId 续跑，假上下文保持旧行为；
 *   7) 真实适配器面对不再被取回协议承认的受理号形态：本地判定终态失败、零外发、判为不可自动重投。
 *
 * 运行（apps/server 目录）：
 *   node --import tsx scripts/probe-kit-resilience.ts
 */
import type { NodeSpec } from '../src/services/creation'
import { isolatedEnv, makeChecker } from './probe-lib'
import { bytes, json, makeEmptyPlan, makeNodeFactory, makeWaitTerminal, MP3_BYTES, PNG_1X1, PNG_BYTES, seedResilienceWorkspace } from './probes/kit-resilience-lib'

const ENV = isolatedEnv('kit-resilience')

async function main(): Promise<void> {
  const { initDb, db, sqlite } = await import('../src/db')
  await initDb()
  const { projects, canvases, canvasNodes, apiConfigs, genTasks, characters, pipelineRuns, pipelineSteps } = await import('../src/db/schema')
  const { and, eq, desc } = await import('drizzle-orm')
  const { createLogger } = await import('../src/logger')
  const { ensureProjectDirs } = await import('../src/services/storage')
  const { executeOnce } = await import('../src/services/creation/gen/execute')
  const { startCanvasNodeRun, recoverCanvasTasks } = await import('../src/services/creation/gen')
  const { recoverEntityRefTasks, REFGEN_SOURCE } = await import('../src/services/entity-refgen')
  const { generateMusicAsset } = await import('../src/services/music-gen')
  const { makeCreateTask } = await import('../src/pipeline/context')
  const { ProviderHttpError, getVideoAdapter, registerVideoAdapter } = await import('@agencys/ai-provider-kit')
  const { isRetryableProviderError, extractAcceptedTaskId } = await import('../src/services/provider-error')

  const log = createLogger('probe-kit-resilience')
  const checker = makeChecker(log)
  const { check } = checker

  const T0 = Date.now()
  process.env.PROBE_KIT_RESILIENCE_KEY = 'probe-key-resilience'
  const { pid, canvas } = await seedResilienceWorkspace({
    db,
    projects,
    canvases,
    apiConfigs,
    ensureProjectDirs,
    T0,
  })

  const emptyPlan = makeEmptyPlan
  const mkNode = makeNodeFactory({ db, canvasNodes, canvasId: canvas.id, T0 })

  type Sent = { url: string; method: string; body?: string }
  let sent: Sent[] = []
  let handler: (url: string, method: string, init?: RequestInit) => Promise<Response> = async (url) => {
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
  const waitTerminal = makeWaitTerminal({ db, genTasks, eq, sleep })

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
      check(after.status === 'succeeded' && after.taskId === 'canvas-img-1' && after.resultAssetId !== null, `画布图像 onAccepted 落库 taskId（实得 status=${after.status}/taskId=${after.taskId}）`)
      check(sent.filter((r) => r.method === 'POST').length === 1 && sent.some((r) => r.url.endsWith('/prompt')), `画布图像首次提交恰好 1 次 POST（实得 ${sent.filter((r) => r.method === 'POST').length}）`)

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
      check(resumeAfter.status === 'succeeded' && resumeAfter.taskId === 'canvas-img-resume' && resumeAfter.resultAssetId !== null, `画布图像续跑成功并保留受理号（实得 ${resumeAfter.status}/${resumeAfter.taskId}）`)
      check(sent.length > 0 && sent.every((r) => r.method === 'GET') && sent.some((r) => r.url.includes('/history/canvas-img-resume')), `画布图像续跑传 resumeTaskId 零 POST（请求方法：${sent.map((r) => r.method).join(',')}）`)
    }

    // ================= 2) 自动重投判据：仅 ProviderHttpError && retryable===true =================
    {
      check(!isRetryableProviderError(new Error('plain')) && isRetryableProviderError(new ProviderHttpError({ provider: 'p', stage: 'submit', status: 429, kind: 'rate_limit', message: '429' })) && !isRetryableProviderError(new ProviderHttpError({ provider: 'p', stage: 'submit', kind: 'timeout', message: 'timeout' })), '自动重投判据：仅 ProviderHttpError && retryable===true（429 可重试；timeout 结果未知与普通 Error 否）')
      check(extractAcceptedTaskId(new ProviderHttpError({ provider: 'p', stage: 'query', taskId: 'accepted-42', message: '落库失败' })) === 'accepted-42' && extractAcceptedTaskId(new Error('plain')) === undefined && extractAcceptedTaskId(new ProviderHttpError({ provider: 'p', stage: 'query', message: '无受理号' })) === undefined, 'extractAcceptedTaskId：仅带非空 taskId 的 ProviderHttpError 返回受理号（普通 Error/无 taskId 返回 undefined）')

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
      check(row429.status === 'succeeded' && row429.attempts === 2 && calls === 2, `429 可重试：重试一次后成功（status=${row429.status}/attempts=${row429.attempts}/calls=${calls}）`)

      // submit 超时（outcomeUnknown=true, retryable=false）：不重试
      mode = 'timeout'
      calls = 0
      sent = []
      const rTimeout = await startCanvasNodeRun(node.id)
      await waitTerminal(rTimeout.taskId)
      const rowTimeout = (await db.select().from(genTasks).where(eq(genTasks.id, rTimeout.taskId)))[0]!
      check(rowTimeout.status === 'failed' && rowTimeout.attempts === 1 && calls === 1, `submit 超时结果未知不重试（status=${rowTimeout.status}/attempts=${rowTimeout.attempts}/calls=${calls}）`)

      // 普通 Error（200 缺产物）：不重试
      mode = 'plain'
      calls = 0
      sent = []
      const rPlain = await startCanvasNodeRun(node.id)
      await waitTerminal(rPlain.taskId)
      const rowPlain = (await db.select().from(genTasks).where(eq(genTasks.id, rPlain.taskId)))[0]!
      check(rowPlain.status === 'failed' && rowPlain.attempts === 1 && calls === 1, `普通 Error 不自动重投（status=${rowPlain.status}/attempts=${rowPlain.attempts}/calls=${calls}）`)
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
        check(after.status === 'succeeded' && after.resultAssetId !== null && after.taskId === 'video-task-resume-1', `视频续取成功且保留受理号（实得 ${after.status}/${after.taskId}）`)
        check(videoGenerateCalls === 0 && fetchResultCalls.length === 1 && fetchResultCalls[0] === 'video-task-resume-1', `视频存在 fetchResult 时走 fetchResult 且凭 taskId 续取不提交（generate=${videoGenerateCalls}/fetchResult=${fetchResultCalls.join(',')}）`)
      } finally {
        registerVideoAdapter('google_video', originalVideoAdapter)
      }

      // 轮询错误分诊：普通 Error 与非可重试 ProviderHttpError 立即抛出（不再空转到超时）；可重试错误继续轮询
      const { pollCanvasVideoTask } = await import('../src/services/creation/gen/video')
      const errRow = (
        await db
          .insert(genTasks)
          .values({
            projectId: pid,
            runId: null,
            stepId: null,
            canvasNodeId: null,
            kind: 'video',
            params: '{}',
            status: 'processing',
            attempts: 1,
            createdAt: T0,
            updatedAt: T0,
          })
          .returning()
      )[0]!
      const dummyReq = { prompt: '视频轮询分诊', baseUrl: 'http://probe-video.local', apiKey: 'k' }
      const plainErr = new Error('适配器本地解析失败')
      const plainStart = Date.now()
      const plainCaught = await (async () => {
        try {
          await pollCanvasVideoTask(
            errRow.id,
            {
              provider: 'google_video',
              query: async () => {
                throw plainErr
              },
            } as never,
            dummyReq,
            'task-plain',
          )
          return null
        } catch (e) {
          return e
        }
      })()
      check(plainCaught === plainErr && Date.now() - plainStart < 1_000, `视频轮询普通 Error 立即抛出（不再等 10 分钟；耗时 ${Date.now() - plainStart}ms）`)
      const authErr = new ProviderHttpError({ provider: 'google_video', stage: 'query', status: 401, kind: 'auth', message: 'auth' })
      const authCaught = await (async () => {
        try {
          await pollCanvasVideoTask(
            errRow.id,
            {
              provider: 'google_video',
              query: async () => {
                throw authErr
              },
            } as never,
            dummyReq,
            'task-auth',
          )
          return null
        } catch (e) {
          return e
        }
      })()
      check(authCaught === authErr, '视频轮询非可重试 ProviderHttpError 立即抛出')
      let retryableCalls = 0
      const retryableResult = await pollCanvasVideoTask(
        errRow.id,
        {
          provider: 'google_video',
          query: async () => ({ status: 'processing' }),
          fetchResult: async () => {
            retryableCalls += 1
            if (retryableCalls === 1) {
              throw new ProviderHttpError({ provider: 'google_video', stage: 'query', status: 503, kind: 'server', message: '503' })
            }
            return { kind: 'base64' as const, data: PNG_1X1, mime: 'image/png' }
          },
        } as never,
        dummyReq,
        'task-retryable',
      )
      check(retryableCalls === 2 && retryableResult?.kind === 'base64', `视频轮询可重试 ProviderHttpError 继续轮询并取回产物（calls=${retryableCalls}）`)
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
      check(rec.failed >= 1 && rec.resumed >= 1 && rec.requeued >= 1, `recoverCanvasTasks 返回 {failed,resumed,requeued}（${JSON.stringify(rec)}）`)
      await waitTerminal(tPending)
      await waitTerminal(tResumed)
      const pendingAfter = (await db.select().from(genTasks).where(eq(genTasks.id, tPending)))[0]!
      const resumedAfter = (await db.select().from(genTasks).where(eq(genTasks.id, tResumed)))[0]!
      const inFlightAfter = (await db.select().from(genTasks).where(eq(genTasks.id, tInFlight)))[0]!
      check(pendingAfter.status === 'succeeded' && pendingAfter.taskId === 'canvas-auto-1', `recoverCanvasTasks：pending 重新入队并执行成功（taskId=${pendingAfter.taskId}）`)
      check(resumedAfter.status === 'succeeded' && resumedAfter.taskId === 'resume-canvas-1' && resumedAfter.attempts === 3, `recoverCanvasTasks：processing+taskId 自动续跑（status=${resumedAfter.status}/taskId=${resumedAfter.taskId}/attempts=${resumedAfter.attempts}）`)
      check(sent.filter((r) => r.method === 'POST').length === 1 && sent.filter((r) => r.method === 'POST')[0]!.url.endsWith('/prompt'), `recoverCanvasTasks：续跑任务零第二次 POST（POST=${sent.filter((r) => r.method === 'POST').length}）`)
      check(inFlightAfter.status === 'failed' && inFlightAfter.errorMsg === '服务重启中断：提交在途无受理号，结果未知，待人工核对（未自动重投）', 'recoverCanvasTasks：processing 无受理号 → failed 待人工核对')

      // 并发两次恢复：同一 pending / processing+taskId 任务只被一个 runner 认领执行（只出一次 POST）
      const raceNode = await mkNode(spec)
      const mkRace = async (opts: { status: string; taskId?: string | null; attempts?: number }) =>
        (
          await db
            .insert(genTasks)
            .values({
              projectId: pid,
              canvasNodeId: raceNode.id,
              kind: 'image',
              provider: 'comfyui_image',
              model: 'probe-model',
              prompt: '并发恢复',
              params: '{}',
              status: opts.status,
              taskId: opts.taskId ?? null,
              attempts: opts.attempts ?? 0,
              createdAt: now,
              updatedAt: now,
            })
            .returning({ id: genTasks.id })
        )[0]!.id
      const racePending = await mkRace({ status: 'pending' })
      const raceResumed = await mkRace({ status: 'processing', taskId: 'resume-race-canvas', attempts: 1 })
      promptSeq = 100
      sent = []
      await Promise.all([recoverCanvasTasks(), recoverCanvasTasks()])
      await waitTerminal(racePending)
      await waitTerminal(raceResumed)
      const racePendingAfter = (await db.select().from(genTasks).where(eq(genTasks.id, racePending)))[0]!
      const raceResumedAfter = (await db.select().from(genTasks).where(eq(genTasks.id, raceResumed)))[0]!
      check(racePendingAfter.status === 'succeeded' && raceResumedAfter.status === 'succeeded' && raceResumedAfter.taskId === 'resume-race-canvas' && sent.filter((r) => r.method === 'POST').length === 1, `并发两次 recoverCanvasTasks 只执行一次（POST=${sent.filter((r) => r.method === 'POST').length}）`)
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
      check(rec.failed >= 1 && rec.resumed >= 1 && rec.requeued >= 1, `recoverEntityRefTasks 返回 {failed,resumed,requeued}（${JSON.stringify(rec)}）`)
      await waitTerminal(tPending)
      await waitTerminal(tResumed)
      const pendingAfter = (await db.select().from(genTasks).where(eq(genTasks.id, tPending)))[0]!
      const resumedAfter = (await db.select().from(genTasks).where(eq(genTasks.id, tResumed)))[0]!
      const inFlightAfter = (await db.select().from(genTasks).where(eq(genTasks.id, tInFlight)))[0]!
      check(pendingAfter.status === 'succeeded' && pendingAfter.taskId === 'ref-pending-1' && pendingAfter.resultAssetId !== null, `recoverEntityRefTasks：pending 重新入队并成功（taskId=${pendingAfter.taskId}）`)
      check(resumedAfter.status === 'succeeded' && resumedAfter.taskId === 'ref-resume-1' && resumedAfter.attempts === 3 && resumedAfter.resultAssetId !== null, `recoverEntityRefTasks：processing+taskId 自动续跑（attempts=${resumedAfter.attempts}/taskId=${resumedAfter.taskId}）`)
      check(sent.filter((r) => r.method === 'POST').length === 1, `recoverEntityRefTasks：续跑不重复提交（POST=${sent.filter((r) => r.method === 'POST').length}）`)
      check(inFlightAfter.status === 'failed' && inFlightAfter.errorMsg === '服务重启中断：提交在途无受理号，结果未知，待人工核对（未自动重投）', 'recoverEntityRefTasks：processing 无受理号 → failed 待人工核对')

      // 并发两次恢复：同一 pending / processing+taskId 任务只被一个 runner 认领执行（只出一次 POST）
      await db.update(characters).set({ refAssetIds: '[]' }).where(eq(characters.id, entityId))
      const racePending = await mk({ status: 'pending' })
      const raceResumed = await mk({ status: 'processing', taskId: 'ref-resume-race', attempts: 1 })
      promptSeq = 100
      sent = []
      await Promise.all([recoverEntityRefTasks(), recoverEntityRefTasks()])
      await waitTerminal(racePending)
      await waitTerminal(raceResumed)
      const racePendingAfter = (await db.select().from(genTasks).where(eq(genTasks.id, racePending)))[0]!
      const raceResumedAfter = (await db.select().from(genTasks).where(eq(genTasks.id, raceResumed)))[0]!
      check(racePendingAfter.status === 'succeeded' && raceResumedAfter.status === 'succeeded' && raceResumedAfter.taskId === 'ref-resume-race' && sent.filter((r) => r.method === 'POST').length === 1, `并发两次 recoverEntityRefTasks 只执行一次（POST=${sent.filter((r) => r.method === 'POST').length}）`)
    }

    // ================= 6) 音乐生成：受理号落库 / 结果未知不重投 / 成功行复用 / 续跑 / 假上下文 =================
    {
      const now = Date.now()
      const runId = (await db.insert(pipelineRuns).values({ chainKind: 'route', projectId: pid, templateKey: 'probe-kit-resilience', status: 'running', input: '{}', createdAt: now, updatedAt: now }).returning())[0]!.id
      const stepId = (await db.insert(pipelineSteps).values({ runId, seq: 0, stepKey: 'music', actionKey: 'bgm_merge', title: '生乐', status: 'running', attempts: 1, createdAt: now, updatedAt: now }).returning())[0]!.id
      const createTask = makeCreateTask({ id: runId, projectId: pid }, { id: stepId })
      const mkCtx = (withCreateTask: boolean) =>
        ({
          run: { id: runId, projectId: pid },
          step: { id: stepId },
          log: (s: string) => logs.push(s),
          ...(withCreateTask ? { createTask } : {}),
        }) as never
      let logs: string[] = []
      let mode: 'first' | 'resume' | 'fake' | 'timeout' | 'after-reset' | 'trigger' = 'first'
      handler = async (url, method) => {
        if (url === 'http://probe-music.local/v1/instrumental/generate' && method === 'POST') {
          if (mode === 'resume') throw new Error('resume 路径不应出现 POST')
          if (mode === 'timeout') throw new TypeError('fetch failed')
          const id = mode === 'fake' ? 'music-task-fake' : mode === 'after-reset' ? 'music-task-after-reset' : mode === 'trigger' ? 'music-task-trigger' : 'music-task-1'
          return json({ id, status: 'preparing' })
        }
        if (url.startsWith('http://probe-music.local/v1/instrumental/query/')) {
          const id = decodeURIComponent(url.split('/query/')[1]!.split('?')[0]!)
          return json({ status: 'succeeded', choices: [{ url: `http://probe-music.local/${id}.mp3`, duration: 1000 }] })
        }
        if (url.endsWith('.mp3')) return bytes(MP3_BYTES, 'audio/mpeg')
        throw new Error(`未知请求：${method} ${url}`)
      }
      const musicRows = async () =>
        await db
          .select()
          .from(genTasks)
          .where(and(eq(genTasks.runId, runId), eq(genTasks.stepId, stepId)))
          .orderBy(desc(genTasks.id))
      const ctx = mkCtx(true)
      sent = []
      logs = []
      const asset1 = await generateMusicAsset(ctx, '轻快开场纯音乐')
      const rows1 = await musicRows()
      const musicRow = rows1.find((r) => r.kind === 'music')
      check(asset1 !== null && !!musicRow && musicRow.taskId === 'music-task-1' && musicRow.status === 'succeeded' && musicRow.resultAssetId === asset1.id && musicRow.attempts === 1, `音乐生成 onAccepted 落库任务行（taskId=${musicRow?.taskId}/status=${musicRow?.status}/attempts=${musicRow?.attempts}）`)
      check(sent.filter((r) => r.method === 'POST').length === 1, `音乐生成首次提交 1 次 POST（实得 ${sent.filter((r) => r.method === 'POST').length}）`)

      // 已成功行同 prompt 重入：直接复用既有资产，不再查询/下载/登记资产与用量
      sent = []
      logs = []
      const assetReuse = await generateMusicAsset(ctx, '轻快开场纯音乐')
      check(asset1 !== null && assetReuse !== null && assetReuse.id === asset1.id && sent.length === 0 && logs.some((s) => s.includes('复用既有成功产物')), `音乐已成功行重入直接复用既有资产（asset#${assetReuse?.id}，请求数=${sent.length}）`)

      // 已受理但未成功（模拟中断后保留 taskId）：同 prompt 走 resumeTaskId 零 POST
      await db.update(genTasks).set({ status: 'failed', resultAssetId: null, errorMsg: '中断后续跑' }).where(eq(genTasks.id, musicRow!.id))
      mode = 'resume'
      sent = []
      logs = []
      const asset2 = await generateMusicAsset(ctx, '轻快开场纯音乐')
      check(asset2 !== null && sent.length >= 2 && sent.every((r) => r.method === 'GET'), `音乐生成 resumeTaskId 续跑零 POST（请求方法：${sent.map((r) => r.method).join(',')}）`)
      check(
        logs.some((s) => s.includes('复用已受理任务') && s.includes('music-task-1')),
        `音乐生成续跑日志区分复用已受理任务（日志：${logs.find((s) => s.includes('复用已受理任务')) ?? '无'}）`,
      )

      // 提交网络失败（无受理号）：attempts≥1 且 errorMsg 落库；同 prompt 再入零 POST 返回 null；重置 attempts=0 后才可重发
      mode = 'timeout'
      sent = []
      logs = []
      const assetTimeout = await generateMusicAsset(ctx, '超时失败测试音乐')
      const timeoutRow = (await musicRows())[0]!
      check(assetTimeout === null && timeoutRow.status === 'failed' && timeoutRow.attempts === 1 && timeoutRow.taskId === null && !!timeoutRow.errorMsg && sent.filter((r) => r.method === 'POST').length === 1, `音乐提交网络失败落 attempts/errorMsg 且无受理号（attempts=${timeoutRow.attempts}/errorMsg=${String(timeoutRow.errorMsg).slice(0, 30)}）`)
      mode = 'resume'
      sent = []
      logs = []
      const assetGuard = await generateMusicAsset(ctx, '超时失败测试音乐')
      check(assetGuard === null && sent.length === 0 && logs.some((s) => s.includes('结果未知') && s.includes('不自动重投')), `同 prompt 结果未知再入零 POST 且降级返回 null（请求数=${sent.length}）`)
      await db.update(genTasks).set({ attempts: 0 }).where(eq(genTasks.id, timeoutRow.id))
      mode = 'after-reset'
      sent = []
      logs = []
      const assetReset = await generateMusicAsset(ctx, '超时失败测试音乐')
      const resetRow = (await musicRows())[0]!
      check(assetReset !== null && resetRow.status === 'succeeded' && resetRow.taskId === 'music-task-after-reset' && sent.filter((r) => r.method === 'POST').length === 1, `显式重置 attempts=0 后才允许重新提交（taskId=${resetRow.taskId}）`)

      // 受理号落库失败（模拟 DB 更新被拒）：受理号写入持久 errorMsg 并写日志，绝不静默丢弃
      await sqlite.execute(`CREATE TRIGGER probe_block_taskid_update BEFORE UPDATE ON gen_tasks WHEN NEW.task_id IS NOT NULL AND OLD.task_id IS NULL BEGIN SELECT RAISE(ABORT, 'probe db down'); END`)
      try {
        mode = 'trigger'
        sent = []
        logs = []
        const assetTrigger = await generateMusicAsset(ctx, '落库失败受理号保留测试')
        const triggerRow = (await musicRows())[0]!
        check(assetTrigger === null && triggerRow.status === 'failed' && triggerRow.taskId === null && String(triggerRow.errorMsg).includes('已产生受理号 music-task-trigger') && String(triggerRow.errorMsg).includes('落库失败请人工补录'), `受理号落库失败写入持久 errorMsg（errorMsg=${String(triggerRow.errorMsg).slice(-48)}）`)
        check(
          logs.some((s) => s.includes('music-task-trigger') && s.includes('落库失败')),
          `受理号落库失败写日志（日志含受理号）`,
        )
      } finally {
        await sqlite.execute('DROP TRIGGER IF EXISTS probe_block_taskid_update')
      }

      // 假上下文（无 createTask）：保持旧行为，不持久化任务行
      mode = 'fake'
      sent = []
      logs = []
      const rowsBeforeFake = (await musicRows()).length
      const assetFake = await generateMusicAsset(mkCtx(false), '假上下文音乐')
      const rowsAfterFake = await musicRows()
      check(assetFake !== null && rowsAfterFake.length === rowsBeforeFake && sent.filter((r) => r.method === 'POST').length === 1, `假上下文音乐生成走旧行为（不新建任务行；行数=${rowsAfterFake.length}）`)
    }

    // ================= 7) 陈旧受理号形态：供应商换取回协议后立即失败、零外发、不可重投 =================
    {
      const { pollCanvasVideoTask } = await import('../src/services/creation/gen/video')
      const { makeEndpointFingerprint } = await import('../src/services/endpoint-fingerprint')
      const omniAdapter = getVideoAdapter('google_video')
      const resumeEndpoint = { baseUrl: 'http://probe-omni.local', apiKey: 'probe-key-omni' }
      // 长轮询操作名：该形态已不再被本通道取回协议承认，续跑时必须识别出来而不是照着新端点发请求
      const staleHandle = 'models/veo-3.1-generate-preview/operations/probe-op-1'
      const staleRow = (
        await db
          .insert(genTasks)
          .values({
            projectId: pid,
            runId: null,
            stepId: null,
            canvasNodeId: null,
            kind: 'video',
            provider: 'google_video',
            model: 'gemini-omni-1.2-flash',
            prompt: '陈旧受理号续取',
            params: '{}',
            taskId: staleHandle,
            status: 'processing',
            attempts: 1,
            createdAt: T0,
            updatedAt: T0,
          })
          .returning()
      )[0]!
      handler = async () => json({ state: 'PROCESSING' })

      // 正向对照：带前缀与裸 id 两种现役写法都要归一到 files 通道，否则「拒绝旧形态」会连有效续跑一起拒掉
      sent = []
      const prefixed = await omniAdapter.query('files/probe-file-1', resumeEndpoint)
      const bare = await omniAdapter.query('probe-file-2', resumeEndpoint)
      const hitPaths = sent.map((r) => r.url.split('/v1beta')[1] ?? r.url)
      check(prefixed.status === 'processing' && bare.status === 'processing' && sent.length === 2 && hitPaths.every((p) => p.startsWith('/files/')), `有效受理号两种写法都归一到 files 取回通道（请求路径：${hitPaths.join(' + ')}）`)

      // 陈旧形态在本地判定即终态失败，一笔请求都不发：发往新端点只会拿到厂商 4xx，且响应文案可能被判成可重试而空转
      sent = []
      const stale = await omniAdapter.query(staleHandle, resumeEndpoint)
      check(stale.status === 'failed' && stale.errorKind === 'invalid_request' && String(stale.error).includes('无法识别') && sent.length === 0, `陈旧受理号判失败且零外发（实得 ${stale.status}/${stale.errorKind}/请求数=${sent.length}）`)

      sent = []
      const staleStarted = Date.now()
      let staleCaught: unknown = null
      try {
        await pollCanvasVideoTask(staleRow.id, omniAdapter, { prompt: '陈旧受理号续取', ...resumeEndpoint }, staleHandle)
      } catch (err) {
        staleCaught = err
      }
      const staleElapsed = Date.now() - staleStarted
      check(staleCaught !== null && staleElapsed < 1_000 && sent.length === 0, `陈旧受理号在宿主轮询层首跳即抛且全程零外发（耗时 ${staleElapsed}ms/请求数=${sent.length}）`)
      // 不可重投是关键一环：判成可重试就会自动重新提交，对已受理的旧单再付一次费
      check(staleCaught instanceof ProviderHttpError && isRetryableProviderError(staleCaught) === false, `陈旧受理号的失败结构化判为不可自动重投（kind=${staleCaught instanceof ProviderHttpError ? staleCaught.kind : '非 ProviderHttpError'}）`)

      // 端点指纹只承载通道与型号事实：把依赖版本掺进来会让每次升级都清掉仍然有效的外部受理号，等于用重投付费换假保险
      const fpKeys = Object.keys(makeEndpointFingerprint({ configId: 7, configHash: 'probe-hash', providerKey: 'google_video', model: 'gemini-omni-1.2-flash' }))
        .sort()
        .join(',')
      check(fpKeys === 'configHash,configId,model,providerKey', `端点指纹字段面钉死为通道与型号事实（实得 ${fpKeys}）`)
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
