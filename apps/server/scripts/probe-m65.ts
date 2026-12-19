/**
 * 离线回归探针：执行链状态与计费安全。
 * 不读取正式库，不访问网络；供应商适配器由本探针注册为内存假实现。
 * 覆盖：视频重试续轮询、云端轨档位对账（流水线与画布两条落点均记实发时长/分辨率与逐字段归一台账）、
 * 本地轨原值透传但越界须上报、人工闸门驳回重做、并行步期间的批准唤醒。
 */
import { isolatedEnv, makeChecker, runSections } from './probe-lib'

const { cleanup } = isolatedEnv('m65')
const { createLogger } = await import('../src/logger')
const log = createLogger('probe-m65')
const checker = makeChecker(log)
const check = checker.check

/** 视频重试：取得第三方 task_id 后，下载失败重试不得再次提交生成任务。 */
async function probeVideoRetryReusesSubmission(): Promise<void> {
  const { db, initDb } = await import('../src/db')
  const { pipelineRuns, pipelineSteps, projects, genTasks, apiConfigs } = await import('../src/db/schema')
  const { writeTextAsset } = await import('../src/services/storage')
  const { registerVideoAdapter } = await import('@agencys/ai-provider-kit')
  const { aiVideo } = await import('../src/pipeline/actions/ai-video')
  const { eq } = await import('drizzle-orm')

  await initDb()
  const now = Date.now()
  const [project] = await db.insert(projects).values({ name: 'M65 视频重试', createdAt: now, updatedAt: now }).returning()
  const [run] = await db
    .insert(pipelineRuns)
    .values({
      projectId: project!.id,
      templateKey: 'm65-video-retry',
      chainKind: 'route',
      status: 'running',
      input: '{}',
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  const [step] = await db
    .insert(pipelineSteps)
    .values({
      runId: run!.id,
      seq: 1,
      stepKey: 'motion',
      actionKey: 'ai_video',
      status: 'running',
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  await db.insert(apiConfigs).values({
    providerKey: 'localai_video',
    serviceType: 'video',
    name: 'M65 假视频实例',
    baseUrl: 'http://fake.local',
    apiKeyRef: 'local',
    model: 'fake-video',
    extra: '{}',
    isDefault: 1,
    isActive: 1,
    createdAt: now,
    updatedAt: now,
  })
  const shotsAsset = await writeTextAsset(project!.id, {
    name: 'shots.json',
    content: JSON.stringify([{ id: 's1', image_prompt: '推镜', duration: 5 }]),
    purpose: 'shots',
  })

  let generateCalls = 0
  let queryCalls = 0
  registerVideoAdapter('localai_video', {
    provider: 'localai_video',
    firstFrame: 'none',
    referenceImages: 'none',
    async generate() {
      generateCalls += 1
      return { kind: 'poll', taskId: 'M65-EXT-1' }
    },
    async query() {
      queryCalls += 1
      return { status: 'completed', url: 'http://fake.local/video.mp4' }
    },
  })

  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('M65 强制下载失败')
  }) as typeof fetch

  try {
    const ctx = {
      run,
      step,
      template: { key: 'm65-video-retry', version: 1, name: 'M65', genre: 'test', inputs: [], steps: [] },
      def: { key: 'motion', action: 'ai_video', title: '视频', inputs: {}, batch: { field: 'shots', maxConcurrent: 1, retry: 1 } },
      input: {},
      settings: { video: { provider: 'localai_video', model: 'fake-video', duration: 5 } },
      log: () => undefined,
      assetIdsOf: (key: string) => (key === 'shots' ? [shotsAsset.id] : []),
      readText: async () => JSON.stringify([{ id: 's1', image_prompt: '推镜', duration: 5 }]),
      pathOf: async () => '',
      assetsOf: async () => [],
      createTask: (await import('../src/pipeline/context')).makeCreateTask(run!, step!),
    } as unknown as Parameters<typeof aiVideo>[0]

    let failed = false
    try {
      await aiVideo(ctx)
    } catch {
      failed = true
    }
    const [task] = await db.select().from(genTasks).where(eq(genTasks.runId, run!.id))
    check(failed, '下载持续失败时动作最终报错')
    check(task?.taskId === 'M65-EXT-1', '第三方 task_id 已持久化')
    check(task?.status === 'failed', '重试耗尽后任务为 failed')
    check(generateCalls === 1, `下载失败重试只提交一次生成（实际 ${generateCalls} 次）`)
    // 首轮已取到成片地址：落盘失败重试直接复用，既不再提交也不重复查询
    check(queryCalls === 1, `下载失败重试复用已受理成片，不重复查询（实际 ${queryCalls} 次）`)
  } finally {
    globalThis.fetch = originalFetch
  }
}

/** 驳回非 stop 闸门：媒体任务必须重排队、清外部 task_id，重做后重新挂审阅。 */
async function probeGateRejectRedoesAndReReviews(): Promise<void> {
  const { db, initDb } = await import('../src/db')
  const { pipelineRuns, pipelineSteps, projects, genTasks } = await import('../src/db/schema')
  const { engine } = await import('../src/pipeline/engine')
  const { eq, and } = await import('drizzle-orm')

  await initDb()
  const now = Date.now()
  const [project] = await db.insert(projects).values({ name: 'M65 闸门驳回', createdAt: now, updatedAt: now }).returning()
  const template = {
    key: 'm65-gate-reject',
    version: 1,
    name: 'M65 闸门',
    genre: 'test',
    inputs: [],
    steps: [
      {
        key: 'frames',
        action: 'literal',
        title: '画面',
        inputs: {},
        params: { payload: 'frames' },
        gate: { mode: 'required', message: '请审阅画面' },
      },
    ],
  }
  const [run] = await db
    .insert(pipelineRuns)
    .values({
      projectId: project!.id,
      templateKey: template.key,
      chainKind: 'route',
      templateSnapshot: JSON.stringify(template),
      status: 'waiting_input',
      currentStepKey: 'frames',
      input: '{}',
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  const [step] = await db
    .insert(pipelineSteps)
    .values({
      runId: run!.id,
      seq: 1,
      stepKey: 'frames',
      actionKey: 'literal',
      status: 'waiting_input',
      output: JSON.stringify({ asset_ids: [] }),
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  const [task] = await db
    .insert(genTasks)
    .values({
      projectId: project!.id,
      runId: run!.id,
      stepId: step!.id,
      kind: 'video',
      provider: 'localai_video',
      prompt: '旧镜头',
      params: JSON.stringify({ shotId: 's1' }),
      taskId: 'M65-OLD-TASK',
      status: 'succeeded',
      attempts: 1,
      resultAssetId: null,
      createdAt: now,
      updatedAt: now,
    })
    .returning()

  await engine.rejectGate(run!.id, 'frames', { note: '重新生成' })
  for (let i = 0; i < 200; i++) {
    if (!engine.isRunning(run!.id)) break
    await new Promise((r) => setTimeout(r, 25))
  }

  const [freshTask] = await db.select().from(genTasks).where(eq(genTasks.id, task!.id))
  const [freshStep] = await db
    .select()
    .from(pipelineSteps)
    .where(and(eq(pipelineSteps.runId, run!.id), eq(pipelineSteps.stepKey, 'frames')))
  const [freshRun] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, run!.id))
  check(freshTask?.status === 'pending' && freshTask.attempts === 0, '驳回后旧成功媒体任务重排队且尝试数归零')
  check(freshTask?.taskId === null, '驳回后清空第三方 task_id，重做不得续轮询旧成片')
  check(freshStep?.status === 'waiting_input', '重做完成后再次挂起审阅，不因旧 reject 免审')
  check(freshStep?.attempts === 1, '重做确实执行了一轮')
  check(freshRun?.status === 'waiting_input', 'run 回到等待审阅状态')
}

/** 并行执行中批准：另一并行步尚未收敛时，批准不能丢失续跑唤醒。 */
async function probeApproveDuringParallelKeepsWakeup(): Promise<void> {
  const { db, initDb } = await import('../src/db')
  const { pipelineRuns, pipelineSteps, projects } = await import('../src/db/schema')
  const { engine } = await import('../src/pipeline/engine')
  const { eq } = await import('drizzle-orm')

  await initDb()
  const now = Date.now()
  const [project] = await db.insert(projects).values({ name: 'M65 并行审批', createdAt: now, updatedAt: now }).returning()
  const template = {
    key: 'm65-parallel-gate',
    version: 1,
    name: 'M65 并行闸门',
    genre: 'test',
    inputs: [],
    steps: [
      {
        key: 'frames',
        action: 'literal',
        title: '画面',
        inputs: {},
        params: { payload: 'frames' },
        after: [],
        gate: { mode: 'required', message: '请审阅画面' },
      },
      { key: 'slow', action: 'literal', title: '慢步骤', inputs: {}, params: { payload: 'slow' }, after: [] },
    ],
  }
  const [run] = await db
    .insert(pipelineRuns)
    .values({
      projectId: project!.id,
      templateKey: template.key,
      chainKind: 'route',
      templateSnapshot: JSON.stringify(template),
      status: 'queued',
      input: '{}',
      createdAt: now,
      updatedAt: now,
    })
    .returning()

  const target = engine as unknown as {
    executeStep: (...args: unknown[]) => Promise<'ok' | 'waiting' | 'failed' | 'skipped'>
  }
  const original = target.executeStep.bind(engine)
  target.executeStep = async (...args: unknown[]) => {
    const def = args[2] as { key?: string }
    if (def?.key === 'slow') await new Promise((r) => setTimeout(r, 200))
    return original(...args)
  }

  try {
    engine.startRun(run!.id)
    // 等闸门步挂起（并行慢步仍在执行）
    for (let i = 0; i < 100; i++) {
      const [current] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, run!.id))
      if (current?.status === 'waiting_input') break
      await new Promise((r) => setTimeout(r, 10))
    }
    const [before] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, run!.id))
    check(before?.status === 'waiting_input', '并行慢步执行期间闸门步先挂起')
    await engine.approveGate(run!.id, 'frames', { note: '通过' })
    for (let i = 0; i < 200; i++) {
      if (!engine.isRunning(run!.id)) break
      await new Promise((r) => setTimeout(r, 25))
    }
    const [after] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, run!.id))
    const steps = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, run!.id))
    check(after?.status === 'completed', `并行步收敛后继续执行并完成（实际 ${after?.status}）`)
    check(steps.every((s) => s.status === 'succeeded'), '批准步与并行步均成功')
  } finally {
    target.executeStep = original
  }
}

/** 探针自备的极小视频字节（落盘走 base64 轨，不触网） */
const FAKE_MP4_B64 = Buffer.from('fake-video-bytes-for-probe').toString('base64')

/**
 * 档位对账：火山适配器会静默把越界时长夹到背书档上界、分辨率收敛到 720p，
 * 宿主必须记「实发档」而非「请求档」——否则用量按 20 秒计费而供应商只产出 15 秒，
 * 成本/预算与产物溯源双双失真。同时留归一痕，让用户看得见系统替他改了什么。
 */
async function probeVideoTierReconcileRecordsSentTier(): Promise<void> {
  const { db, initDb } = await import('../src/db')
  const { pipelineRuns, pipelineSteps, projects, genTasks, assets, usageRecords, apiConfigs } = await import('../src/db/schema')
  const { writeTextAsset } = await import('../src/services/storage')
  const { registerVideoAdapter } = await import('@agencys/ai-provider-kit')
  const { aiVideo } = await import('../src/pipeline/actions/ai-video')
  const { eq } = await import('drizzle-orm')

  await initDb()
  const now = Date.now()
  process.env.ACS_PROBE_M65_VIDEO_KEY = 'probe-key'
  const [project] = await db.insert(projects).values({ name: 'M65 档位对账', createdAt: now, updatedAt: now }).returning()
  const [run] = await db
    .insert(pipelineRuns)
    .values({
      projectId: project!.id,
      templateKey: 'm65-tier-reconcile',
      chainKind: 'route',
      status: 'running',
      input: '{}',
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  const [step] = await db
    .insert(pipelineSteps)
    .values({
      runId: run!.id,
      seq: 1,
      stepKey: 'motion',
      actionKey: 'ai_video',
      status: 'running',
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  await db.insert(apiConfigs).values({
    providerKey: 'volcengine_video',
    serviceType: 'video',
    name: 'M65 火山假实例',
    baseUrl: 'http://fake.local',
    apiKeyRef: 'env:ACS_PROBE_M65_VIDEO_KEY',
    model: 'doubao-seedance-2-0-260128',
    extra: '{}',
    isDefault: 1,
    isActive: 1,
    createdAt: now,
    updatedAt: now,
  })
  // 请求档 20 秒 + 2k：火山背书档时长上界 15、分辨率背书档 480p/720p/1080p/4k（2k 越界须被收敛）
  const shotsAsset = await writeTextAsset(project!.id, {
    name: 'shots.json',
    content: JSON.stringify([{ id: 's1', image_prompt: '推镜', duration: 20 }]),
    purpose: 'shots',
  })

  let sent: { duration?: number; resolution?: string } = {}
  registerVideoAdapter('volcengine_video', {
    provider: 'volcengine_video',
    firstFrame: 'none',
    referenceImages: 'none',
    async generate(req) {
      sent = { duration: req.duration, resolution: req.resolution }
      return { kind: 'base64', data: FAKE_MP4_B64, mime: 'video/mp4' }
    },
    async query() {
      return { status: 'completed', url: 'http://fake.local/video.mp4' }
    },
  })

  const logs: string[] = []
  const ctx = {
    run,
    step,
    template: { key: 'm65-tier-reconcile', version: 1, name: 'M65', genre: 'test', inputs: [], steps: [] },
    def: { key: 'motion', action: 'ai_video', title: '视频', inputs: {}, batch: { field: 'shots', maxConcurrent: 1, retry: 1 } },
    input: {},
    settings: { video: { provider: 'volcengine_video', model: 'doubao-seedance-2-0-260128', resolution: '2k' } },
    log: (msg: string) => logs.push(msg),
    assetIdsOf: (key: string) => (key === 'shots' ? [shotsAsset.id] : []),
    readText: async () => JSON.stringify([{ id: 's1', image_prompt: '推镜', duration: 20 }]),
    pathOf: async () => '',
    assetsOf: async () => [],
    createTask: (await import('../src/pipeline/context')).makeCreateTask(run!, step!),
  } as unknown as Parameters<typeof aiVideo>[0]

  await aiVideo(ctx)

  const [task] = await db.select().from(genTasks).where(eq(genTasks.runId, run!.id))
  const [asset] = await db.select().from(assets).where(eq(assets.taskId, task!.id))
  const [usage] = await db.select().from(usageRecords).where(eq(usageRecords.taskId, task!.id))
  const assetParams = JSON.parse(asset?.params ?? '{}') as {
    duration?: number
    resolution?: string
    tierAdjustments?: Array<{ field?: string; requested?: unknown; applied?: unknown }>
  }
  const taskParams = JSON.parse(task?.params ?? '{}') as { duration?: number; resolution?: string }

  check(sent.duration === 15, `下发请求按背书档收敛为 15 秒（实际 ${String(sent.duration)}）`)
  check(sent.resolution === '720p', `下发分辨率收敛为已背书档（实际 ${String(sent.resolution)}）`)
  check(assetParams.duration === 15, `资产溯源记实发时长 15（实际 ${String(assetParams.duration)}）`)
  check(assetParams.resolution === '720p', `资产溯源记实发分辨率 720p（实际 ${String(assetParams.resolution)}）`)
  check(asset?.duration === 15, `资产时长列记实发 15 秒（实际 ${String(asset?.duration)}）`)
  check(usage?.quantity === 15, `视频用量按实发 15 秒计（实际 ${String(usage?.quantity)}）`)
  check(
    (assetParams.tierAdjustments ?? []).length === 2 &&
      (assetParams.tierAdjustments ?? []).some((a) => a.field === 'duration' && a.requested === 20 && a.applied === 15) &&
      (assetParams.tierAdjustments ?? []).some((a) => a.field === 'resolution' && a.requested === '2k' && a.applied === '720p'),
    `资产溯源带逐字段归一台账（实际 ${JSON.stringify(assetParams.tierAdjustments ?? null)}）`,
  )
  // 用户声明的分镜意图不被改写：对账只改「记什么」，不改「要什么」
  check(taskParams.duration === 20, `任务参数保留请求档 20 秒（实际 ${String(taskParams.duration)}）`)
  check(
    logs.some((l) => l.includes('20 → 15') || l.includes('20s → 15s')),
    '步骤日志留时长归一痕（请求档 → 实发档）',
  )
  check(
    logs.some((l) => l.includes('2k → 720p')),
    '步骤日志留分辨率归一痕（请求档 → 实发档）',
  )
  delete process.env.ACS_PROBE_M65_VIDEO_KEY
}

/**
 * LocalAI 轨不夹取（本地模型自定产出），越界只诊断不改值：
 * 宿主必须把「超出背书档」上报到步骤日志，否则用户看到登记 20 秒、实拿全凭本地运行时裁定。
 */
async function probeLocalAITierDiagnostic(): Promise<void> {
  const { db, initDb } = await import('../src/db')
  const { pipelineRuns, pipelineSteps, projects, genTasks, assets, usageRecords, apiConfigs } = await import('../src/db/schema')
  const { writeTextAsset } = await import('../src/services/storage')
  const { registerVideoAdapter } = await import('@agencys/ai-provider-kit')
  const { aiVideo } = await import('../src/pipeline/actions/ai-video')
  const { eq } = await import('drizzle-orm')

  await initDb()
  const now = Date.now()
  const [project] = await db.insert(projects).values({ name: 'M65 本地轨越界', createdAt: now, updatedAt: now }).returning()
  const [run] = await db
    .insert(pipelineRuns)
    .values({
      projectId: project!.id,
      templateKey: 'm65-localai-tier',
      chainKind: 'route',
      status: 'running',
      input: '{}',
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  const [step] = await db
    .insert(pipelineSteps)
    .values({
      runId: run!.id,
      seq: 1,
      stepKey: 'motion',
      actionKey: 'ai_video',
      status: 'running',
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  await db.insert(apiConfigs).values({
    providerKey: 'localai_video',
    serviceType: 'video',
    name: 'M65 本地假实例（越界档）',
    baseUrl: 'http://fake.local',
    apiKeyRef: 'local',
    model: 'fake-video',
    extra: '{}',
    isDefault: 0,
    isActive: 1,
    createdAt: now,
    updatedAt: now,
  })
  const shotsAsset = await writeTextAsset(project!.id, {
    name: 'shots.json',
    content: JSON.stringify([{ id: 's1', image_prompt: '推镜', duration: 20 }]),
    purpose: 'shots',
  })

  let sent: { duration?: number } = {}
  registerVideoAdapter('localai_video', {
    provider: 'localai_video',
    firstFrame: 'none',
    referenceImages: 'none',
    async generate(req) {
      sent = { duration: req.duration }
      return { kind: 'base64', data: FAKE_MP4_B64, mime: 'video/mp4' }
    },
    async query() {
      return { status: 'completed', url: 'http://fake.local/video.mp4' }
    },
  })

  const logs: string[] = []
  const ctx = {
    run,
    step,
    template: { key: 'm65-localai-tier', version: 1, name: 'M65', genre: 'test', inputs: [], steps: [] },
    def: { key: 'motion', action: 'ai_video', title: '视频', inputs: {}, batch: { field: 'shots', maxConcurrent: 1, retry: 1 } },
    input: {},
    settings: { video: { provider: 'localai_video', model: 'fake-video' } },
    log: (msg: string) => logs.push(msg),
    assetIdsOf: (key: string) => (key === 'shots' ? [shotsAsset.id] : []),
    readText: async () => JSON.stringify([{ id: 's1', image_prompt: '推镜', duration: 20 }]),
    pathOf: async () => '',
    assetsOf: async () => [],
    createTask: (await import('../src/pipeline/context')).makeCreateTask(run!, step!),
  } as unknown as Parameters<typeof aiVideo>[0]

  await aiVideo(ctx)

  const [task] = await db.select().from(genTasks).where(eq(genTasks.runId, run!.id))
  const [asset] = await db.select().from(assets).where(eq(assets.taskId, task!.id))
  const [usage] = await db.select().from(usageRecords).where(eq(usageRecords.taskId, task!.id))

  check(sent.duration === 20, `本地轨原值透传，不静默夹取（实际下发 ${String(sent.duration)}）`)
  check(asset?.duration === 20, `本地轨资产时长仍记 20 秒（实际 ${String(asset?.duration)}）`)
  check(usage?.quantity === 20, `本地轨用量仍按 20 秒记（实际 ${String(usage?.quantity)}）`)
  check(
    logs.some((l) => l.includes('超出背书档')),
    '本地轨越界档位须上报步骤日志（不静默）',
  )
}

/**
 * 画布视频节点同一条对账链。可灵是「型号级不背书、族级仍会静默夹取」的形态：
 * 轻松创作按未核实档位拒绝执行，模板/画布路径却照样下发并把 20 秒记进用量——
 * 账与实发必须同源，否则同一型号在两条路径上给出两个成本数。
 */
async function probeCanvasVideoTierReconcile(): Promise<void> {
  const { db, initDb } = await import('../src/db')
  const { projects, assets, usageRecords, apiConfigs } = await import('../src/db/schema')
  const { registerVideoAdapter } = await import('@agencys/ai-provider-kit')
  const { executeOnce } = await import('../src/services/creation/gen/execute')
  const { ensureProjectDirs } = await import('../src/services/storage')
  const { eq } = await import('drizzle-orm')

  await initDb()
  const now = Date.now()
  process.env.ACS_PROBE_M65_KLING_KEY = 'probe-key'
  const [project] = await db.insert(projects).values({ name: 'M65 画布档位', createdAt: now, updatedAt: now }).returning()
  ensureProjectDirs(project!.id)
  await db.insert(apiConfigs).values({
    providerKey: 'kling_video',
    serviceType: 'video',
    name: 'M65 可灵假实例',
    baseUrl: 'http://fake.local',
    apiKeyRef: 'env:ACS_PROBE_M65_KLING_KEY',
    model: 'kling-v1',
    extra: '{}',
    isDefault: 1,
    isActive: 1,
    createdAt: now,
    updatedAt: now,
  })

  let sent: { duration?: number; resolution?: string } = {}
  registerVideoAdapter('kling_video', {
    provider: 'kling_video',
    firstFrame: 'none',
    referenceImages: 'none',
    async generate(req) {
      sent = { duration: req.duration, resolution: req.resolution }
      return { kind: 'base64', data: FAKE_MP4_B64, mime: 'video/mp4' }
    },
    async query() {
      return { status: 'completed', url: 'http://fake.local/video.mp4' }
    },
  })

  const canvasId = 996001
  const nodeId = 996002
  const canvasTaskId = 996003
  const canvasArg = { id: canvasId, projectId: project!.id } as never
  const nodeArg = { id: nodeId, canvasId } as never
  const taskArg = { id: canvasTaskId, attempts: 0 } as never
  const specArg = {
    genKind: 'video',
    prompt: '城市夜景航拍',
    provider: 'kling_video',
    model: 'kling-v1',
    duration: 20,
    resolution: '1080p',
  } as never
  const planArg = { problems: [], textInputs: [], textSources: [], referenceAssetIds: [], entitySources: [], promptText: null } as never

  await executeOnce(canvasTaskId, taskArg, nodeArg, canvasArg, specArg, planArg)

  const [asset] = await db.select().from(assets).where(eq(assets.taskId, canvasTaskId))
  const [usage] = await db.select().from(usageRecords).where(eq(usageRecords.taskId, canvasTaskId))
  const assetParams = JSON.parse(asset?.params ?? '{}') as {
    duration?: number
    resolution?: string
    tierAdjustments?: Array<{ field?: string; requested?: unknown; applied?: unknown }>
  }

  check(sent.duration === 15, `画布节点下发时长按族级上界收敛为 15 秒（实际 ${String(sent.duration)}）`)
  check(sent.resolution === '1080p', `画布节点分辨率无归一依据时原样下发（实际 ${String(sent.resolution)}）`)
  check(assetParams.duration === 15, `画布资产溯源记实发 15 秒（实际 ${String(assetParams.duration)}）`)
  check(asset?.duration === 15, `画布资产时长列记实发 15 秒（实际 ${String(asset?.duration)}）`)
  check(usage?.quantity === 15, `画布视频用量按实发 15 秒计（实际 ${String(usage?.quantity)}）`)
  check(
    (assetParams.tierAdjustments ?? []).length === 1 &&
      assetParams.tierAdjustments?.[0]?.field === 'duration' &&
      assetParams.tierAdjustments?.[0]?.requested === 20 &&
      assetParams.tierAdjustments?.[0]?.applied === 15,
    `画布资产只记真正发生的改写（实际 ${JSON.stringify(assetParams.tierAdjustments ?? null)}）`,
  )
  delete process.env.ACS_PROBE_M65_KLING_KEY
}

await runSections({
  log,
  title: 'M65',
  checker,
  cleanup,
  sections: ['video-retry', 'tier-reconcile', 'localai-tier', 'canvas-tier', 'gate-reject', 'parallel-approve'],
  runners: {
    'video-retry': probeVideoRetryReusesSubmission,
    'tier-reconcile': probeVideoTierReconcileRecordsSentTier,
    'localai-tier': probeLocalAITierDiagnostic,
    'canvas-tier': probeCanvasVideoTierReconcile,
    'gate-reject': probeGateRejectRedoesAndReReviews,
    'parallel-approve': probeApproveDuringParallelKeepsWakeup,
  },
})
