import { and, eq } from 'drizzle-orm'
import type { Checker } from '../../probe-lib'
import type { CreationPlan } from '../../../src/services/creation-chat/contract'
import { seedDialogueRun } from './fixture'

/**
 * 对白恢复闭环（服务层）：ASR 批准快照漂移即阻止、已存原始响应的失败转写不被当作结果不明、
 * 已成功任务零重做零重复计费。engine.startRun 打桩，只验恢复决策不跑媒体。
 */
async function setupDialogue({ db, pipelineSteps, genTasks }: {
  db: typeof import('../../../src/db').db
  pipelineSteps: typeof import('../../../src/db/schema').pipelineSteps
  genTasks: typeof import('../../../src/db/schema').genTasks
}, plan: CreationPlan, f: Awaited<ReturnType<typeof seedDialogueRun>>, asr: { status: string; attempts: number; resultAssetId: number | null }) {
  const now = Date.now()
  const steps = await db.insert(pipelineSteps).values(f.template.steps.map((s, seq) => ({
    runId: f.run.id, seq, stepKey: s.key, actionKey: s.action, title: s.title,
    status: s.key === 'frames' ? 'skipped' : s.key === 'motion' ? 'succeeded' : s.key === 'captions' ? 'failed' : 'pending',
    createdAt: now, updatedAt: now,
  }))).returning()
  const motion = steps.find((s) => s.stepKey === 'motion')!
  const captions = steps.find((s) => s.stepKey === 'captions')!
  const videoTaskId = f.recipe.sources[0]!.id
  await db.insert(genTasks).values([
    ...plan.shots.map((s) => ({ projectId: f.project.id, runId: f.run.id, stepId: motion.id, kind: 'video', provider: 'volcengine_video', model: 'doubao-seedance-2-0-260128', prompt: '', params: JSON.stringify({ shotId: s.id }), status: 'succeeded', attempts: 1, taskId: 'vid-' + s.id, resultAssetId: videoTaskId, createdAt: now, updatedAt: now })),
    { projectId: f.project.id, runId: f.run.id, stepId: captions.id, kind: 'asr', provider: 'openai_audio', model: 'whisper-1', prompt: '', params: JSON.stringify({ shotId: 's1' }), status: asr.status, attempts: asr.attempts, resultAssetId: asr.resultAssetId, createdAt: now, updatedAt: now },
  ])
  return { steps, captions }
}

/** 修改冻结 recipe 的价格快照：run.input.recipe 与会话 approvedPlan 必须同步，
 *  否则 assertRecipeSources 会先判批准锚点漂移，测不到续跑闸门本身。 */
async function setRecipeUnitPrice(
  ids: { runId: number; sessionId: number },
  service: 'video' | 'asr',
  unitPrice: number | null,
): Promise<void> {
  const { db } = await import('../../../src/db')
  const { creationSessions, pipelineRuns } = await import('../../../src/db/schema')
  const [run] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, ids.runId))
  const input = JSON.parse(run!.input) as Record<string, unknown>
  const recipe = JSON.parse(String(input['recipe'])) as Record<string, unknown>
  const endpoints = recipe['endpoints'] as Record<string, Record<string, unknown> | undefined>
  const target = service === 'asr' ? (recipe['asr'] as Record<string, unknown> | undefined) : endpoints['video']
  if (!target) throw new Error(`夹具缺少 ${service} 端点快照`)
  target['unitPrice'] = unitPrice
  input['recipe'] = JSON.stringify(recipe)
  await db.update(pipelineRuns).set({ input: JSON.stringify(input) }).where(eq(pipelineRuns.id, ids.runId))
  await db.update(creationSessions).set({ approvedPlan: JSON.stringify(recipe) }).where(eq(creationSessions.id, ids.sessionId))
}

export async function probeDialogueRecovery({ check }: Checker, plan: CreationPlan): Promise<void> {
  const { db } = await import('../../../src/db')
  const { apiConfigs, creationMessages, creationSessions, genTasks, pipelineRuns, pipelineSteps } = await import('../../../src/db/schema')
  const { retryCreation } = await import('../../../src/services/creation-chat/execution')
  const { CreationError } = await import('../../../src/services/creation-chat/contract')
  const { engine } = await import('../../../src/pipeline/engine')
  const { Hono } = await import('hono')
  const { runsRoutes } = await import('../../../src/routes/runs')
  const { creationChatRoutes } = await import('../../../src/routes/creation-chat')
  const startRun = engine.startRun
  let starts = 0
  engine.startRun = ((runId: number) => { void runId; starts++; return 'started' }) as typeof engine.startRun
  const fetch0 = globalThis.fetch
  let netCalls = 0
  globalThis.fetch = async () => { netCalls++; throw new Error('M44 恢复探针禁止网络请求') }
  const app = new Hono().route('/api/v1', runsRoutes).route('/api/v1', creationChatRoutes)
  try {
    // 场景 A：历史 easy run 读侧详情照常可读（配置漂移投影不因写侧退场而抛错）。
    const f = await seedDialogueRun(plan)
    await setupDialogue({ db, pipelineSteps, genTasks }, plan, f, { status: 'failed', attempts: 1, resultAssetId: f.recipe.sources[0]!.id })
    const runPath = `/api/v1/runs/${f.run.id}`
    const sessionPath = `/api/v1/creation-sessions/${f.session.id}`
    const cleanRunRes = await app.request(runPath)
    const cleanRun = await cleanRunRes.json() as { resumeConfigDrift?: unknown[]; resumeMode?: string }
    const cleanSessionRes = await app.request(sessionPath)
    const cleanSession = await cleanSessionRes.json() as { progress?: { recovery?: { configDrift?: unknown[] } } }
    check(cleanRunRes.status === 200 && cleanRun.resumeMode === 'same_run' && cleanRun.resumeConfigDrift?.length === 0, '历史 easy run 读侧运行详情照常可读，未漂移时无漂移项')
    check(cleanSessionRes.status === 200 && cleanSession.progress?.recovery?.configDrift?.length === 0, '历史 easy 会话读侧进度投影照常可读，与运行详情同一漂移清单')
    // 配置漂移：读侧仍透出独立 ASR 漂移（价格/停用），会话与运行详情同源。
    for (const mode of ['price', 'disabled'] as const) {
      const change = mode === 'price'
        ? { pricing: JSON.stringify({ asr: { model: 'whisper-1', second: 0.09 } }) }
        : { isActive: 0 }
      await db.update(apiConfigs).set(change).where(eq(apiConfigs.id, f.audio.id))
      const expected = JSON.stringify([{ service: 'asr', from: 'whisper-1', to: mode === 'price' ? 'whisper-1' : null }])
      const runRes = await app.request(runPath)
      const runDetail = await runRes.json() as { resumeConfigDrift?: unknown[] }
      const sessRes = await app.request(sessionPath)
      const sessDetail = await sessRes.json() as { progress?: { recovery?: { configDrift?: unknown[] } } }
      check(runRes.status === 200 && JSON.stringify(runDetail.resumeConfigDrift) === expected, `${mode}：历史 easy run 运行详情仍暴露独立 ASR 漂移（非 TTS 型号）`)
      check(sessRes.status === 200 && JSON.stringify(sessDetail.progress?.recovery?.configDrift) === expected, `${mode}：会话进度投影与运行详情使用同一漂移清单`)
    }
    // 剩余未计价读侧：ASR 快照单价未知时照常列出，会话投影与运行详情同源。
    await db.update(apiConfigs).set({ isActive: 1, pricing: JSON.stringify({ asr: { model: 'whisper-1', second: 0.02 } }) }).where(eq(apiConfigs.id, f.audio.id))
    await setRecipeUnitPrice({ runId: f.run.id, sessionId: f.session.id }, 'asr', null)
    const unpricedRun = await (await app.request(runPath)).json() as { resumeUnpriced?: string[] }
    const unpricedSession = await (await app.request(sessionPath)).json() as { progress?: { recovery?: { unpriced?: string[] } } }
    check(Array.isArray(unpricedRun.resumeUnpriced) && unpricedRun.resumeUnpriced.length === 1 && unpricedRun.resumeUnpriced[0]!.includes('whisper-1') && unpricedRun.resumeUnpriced[0]!.includes('原声转写'),
      '历史 easy run 运行详情仍暴露剩余未计价项，专业端可据此确认')
    check(JSON.stringify(unpricedSession.progress?.recovery?.unpriced) === JSON.stringify(unpricedRun.resumeUnpriced), '会话进度投影与运行详情使用同一剩余未计价清单')

    // 场景 B：历史 easy 会话重试/续跑入口统一 410 easy_retired，零副作用、零引擎、零联网。
    const snapshot = async () => JSON.stringify(await Promise.all([
      db.select().from(pipelineRuns), db.select().from(pipelineSteps), db.select().from(genTasks),
      db.select().from(creationSessions), db.select().from(creationMessages),
    ]))
    const before = await snapshot()
    const startsBefore = starts
    const callsBefore = netCalls
    let code = '', status = 0
    try { await retryCreation(f.session.id, { runId: f.run.id, planRevision: f.session.planRevision, planHash: f.session.planHash, idempotencyKey: 'm44-rec-retired' }) }
    catch (err) { if (err instanceof CreationError) { code = err.code; status = err.status } }
    check(code === 'easy_retired' && status === 410, `历史 easy 会话重试入口已下线：410 easy_retired（实得 ${code}/${status}）`)
    const sessionRetryRes = await app.request(`${sessionPath}/retry`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runId: f.run.id, planRevision: f.session.planRevision, planHash: f.session.planHash, idempotencyKey: 'm44-rec-http-session' }) })
    const sessionRetryBody = await sessionRetryRes.json() as { error?: { code?: string } }
    check(sessionRetryRes.status === 410 && sessionRetryBody.error?.code === 'easy_retired', `会话 HTTP 重试入口统一 410 easy_retired（实得 ${sessionRetryRes.status}/${String(sessionRetryBody.error?.code)}）`)
    const runResumeRes = await app.request(`${runPath}/resume`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) })
    const runResumeBody = await runResumeRes.json() as { error?: { code?: string } }
    check(runResumeRes.status === 410 && runResumeBody.error?.code === 'easy_retired', `专业端运行 HTTP 续跑入口对历史 easy run 同样 410 easy_retired（实得 ${runResumeRes.status}/${String(runResumeBody.error?.code)}）`)
    check(await snapshot() === before, '410 拒绝后运行、步骤、任务、会话与消息均原样保留')
    check(starts === startsBefore, '410 拒绝不启动引擎')
    check(netCalls === callsBefore, '历史读侧展示与 410 拒绝均不发起供应商请求')
  } finally { engine.startRun = startRun; globalThis.fetch = fetch0 }
}

/** 执行真实前端确认器、状态机及 SFC setup；API 打桩，不连接浏览器或生产服务。 */
export async function probeRecoveryClient({ check }: Checker): Promise<void> {
  const { runApi } = await import('../../../../web/src/lib/api/runs')
  const { creationChatApi } = await import('../../../../web/src/lib/api/creation-chat')
  const confirm = await import('../../../../web/src/lib/confirm')
  const deleteOwnership = await import('../../../../web/src/lib/delete-ownership')
  const { useEasyCreate } = await import('../../../../web/src/views/easy-create/use-creation-chat')
  const { ApiError } = await import('../../../../web/src/lib/api/core')
  type Detail = import('../../../../web/src/lib/types/creation-chat').CreationDetail
  type Retry = import('../../../../web/src/lib/types/creation-chat').CreationRetryBody
  type RunDetail = import('../../../../web/src/lib/types/base').RunDetail
  const original = { detail: runApi.detail, resume: runApi.resume, chatDetail: creationChatApi.detail, retry: creationChatApi.retry }
  const s = useEasyCreate()
  const drift = [{ service: 'asr', from: 'whisper-1', to: 'whisper-1' as string | null }]
  let rd = {
    run: { id: 41, status: 'failed' },
    steps: [],
    creationSessionId: 7,
    resumeConfigDrift: drift,
    continuityResume: { kind: 'off' },
    resumeMode: 'same_run',
    resumeTasks: [
      { id: 7, kind: 'video', label: '视频任务 #7', status: 'failed', attempts: 1, has_task_id: true, has_result_asset: false, resubmittable: true, error: '供应商失败' },
    ],
  } as unknown as RunDetail
  let posts: Record<string, unknown>[] = [], reads = 0
  let detail = { session: { id: 7, planRevision: 1, planHash: 'probe', status: 'started', project: null }, progress: { runId: 41, status: 'failed', uncertainTasks: [], recovery: { resumable: true, requiredTaskIds: [], queryTaskCount: 0, unpriced: [], configDrift: drift } }, result: null } as unknown as Detail
  const retries: Retry[] = []
  const fetch0 = globalThis.fetch
  let network = 0
  globalThis.fetch = async () => { network++; throw new Error('前端恢复探针禁止网络') }
  runApi.detail = async () => { reads++; return structuredClone(rd) }
  runApi.resume = async (_id, body) => { posts.push(body ?? {}); return { run: { ...rd.run, id: 42 }, mode: 'derived' } }
  creationChatApi.detail = async () => structuredClone(detail)
  creationChatApi.retry = async (_id, body) => { retries.push(body); return { runId: 42 } }
  const tick = async () => { await Promise.resolve(); await Promise.resolve() }
  const seed = () => { s.state.currentId = detail.session.id; s.state.detail = structuredClone(detail); s.state.busyAction = false }
  try {
    let pending = confirm.confirmRunResume(41, () => true)
    await tick()
    check(confirm.confirmState.active?.opts.message.includes('原声转写 ASR') === true && confirm.confirmState.active.opts.message.includes('价格'), '共享确认器显示独立 ASR，型号相同时仍提示改价')
    confirm.settleConfirm(false)
    check(await pending === null && posts.length === 0 && reads === 1, '取消恢复只读取详情，不提交')
    pending = confirm.confirmRunResume(41, () => true); await tick(); confirm.settleConfirm(true); await pending
    check(posts.length === 1 && posts[0]!.accept_config_drift === true && !posts[0]!.confirm_ambiguous, '明确接受才传配置确认，不附带未知受理授权')
    check(
      Array.isArray(posts[0]!.verified_failed_task_ids) &&
        (posts[0]!.verified_failed_task_ids as number[]).includes(7),
      '有编号且已失败的任务在确认后作为核验重投名单上送',
    )
    rd.resumeNeedsVerification = true; rd.ambiguousTaskIds = [99]
    pending = confirm.confirmRunResume(41, () => true); await tick()
    check(confirm.confirmState.active?.opts.confirmText === '已核验并接受当前配置', '双重风险在同一确认动作中明确说明')
    confirm.settleConfirm(true); await pending
    check(posts[1]!.confirm_ambiguous === true && posts[1]!.accept_config_drift === true, '两类显式确认均按原恢复契约传递')
    let current = true
    pending = confirm.confirmRunResume(41, () => current); await tick(); current = false; confirm.settleConfirm(true)
    check(await pending === null && posts.length === 2, '确认期间切换目标不提交旧运行')
    rd.resumeConfigDrift = [{ ...drift[0]!, to: null }]
    let error = ''
    try { await confirm.confirmRunResume(41, () => true) } catch (e) { error = String(e) }
    check(error.includes('当前无可用配置') && !error.includes('实例已删除') && !confirm.confirmState.active && posts.length === 2, '不可用实例给出修复提示，不展示可接受并提交的入口')
    rd.resumeConfigDrift = []; rd.resumeNeedsVerification = false
    pending = confirm.confirmRunResume(41, () => true); await tick(); confirm.settleConfirm(true); await pending
    // 核验重投名单是用户在这张确认面里逐条看到并同意后才上送的；配置与受理授权仍需勾选。
    check(!('accept_config_drift' in posts[2]!) && !('confirm_ambiguous' in posts[2]!), '未漂移恢复不自动发送风险接受字段')
    check(JSON.stringify(posts[2]!.verified_failed_task_ids) === '[7]', '未漂移恢复仍上送用户已确认的核验重投名单')
    runApi.detail = async () => { throw new Error('详情读取失败') }
    try { await confirm.confirmRunResume(41, () => true) } catch { /* 只读失败必须阻止 */ }
    check(posts.length === 3 && !confirm.confirmState.active, '读详情失败不依赖旧详情绕过确认')

    // 剩余工作存在未计价端点：确认面逐项列出，并在同一次确认中显式上送 accept_unpriced。
    runApi.detail = async () => { reads++; return structuredClone(rd) }
    rd.resumeUnpriced = ['openai_audio / whisper-1（原声转写 × 4 镜）']
    pending = confirm.confirmRunResume(41, () => true); await tick()
    check(confirm.confirmState.active?.opts.message.includes('未计价') === true && confirm.confirmState.active.opts.message.includes('whisper-1'), '共享确认器列出剩余未计价项')
    confirm.settleConfirm(true); await pending
    check(posts.at(-1)?.accept_unpriced === true, '确认后上送 accept_unpriced')
    rd.resumeUnpriced = []
    pending = confirm.confirmRunResume(41, () => true); await tick(); confirm.settleConfirm(true); await pending
    check(posts.at(-1) !== undefined && !('accept_unpriced' in posts.at(-1)!), '剩余无未计价时不发送 accept_unpriced')

    seed()
    check(await s.retry([]) === null && retries.length === 0, '轻松创作未明确接受漂移时不发恢复请求')
    check(await s.retry([], false, true) === 42 && retries[0]?.acceptConfigDrift === true, '轻松创作明确接受后使用 camelCase 恢复契约')
    const firstKey = retries[0]!.idempotencyKey
    await s.retry([], false, true)
    check(retries[1]?.idempotencyKey === firstKey, '同一恢复决策重试复用幂等键')
    detail.progress!.recovery.configDrift = [{ ...drift[0]!, to: 'new-model' }]; seed(); await s.retry([], false, true)
    check(retries[2]?.idempotencyKey !== firstKey, '漂移清单改变使旧幂等票据失效')
    detail.progress!.recovery.configDrift = [{ ...drift[0]!, to: null }]; seed()
    check(await s.retry([], false, true) === null && retries.length === 3, '轻松创作即使传入接受也不能恢复不可用配置')
    detail.progress!.recovery.configDrift = []; seed(); await s.retry([], false, true)
    check(retries[3]?.acceptConfigDrift === undefined, '无漂移时不携带残留接受标志')
    detail.progress!.recovery.configDrift = drift
    creationChatApi.retry = async () => { throw new ApiError(409, 'configuration_changed', '配置已变更') }
    await s.retry([])
    check(s.state.detail?.progress?.recovery.configDrift?.length === 1, '旧详情收到配置冲突后只刷新本地风险清单，不自动确认重试')
    let resolveRetry!: (value: { runId: number }) => void
    creationChatApi.retry = async () => new Promise((resolve) => { resolveRetry = resolve })
    seed(); const oldRequest = s.retry([], false, true)
    s.leave(); s.state.currentId = 8; s.state.busyAction = true; s.state.error = '新会话状态'
    resolveRetry({ runId: 42 })
    check(await oldRequest === null && s.state.busyAction && s.state.error === '新会话状态', '切会话后旧恢复响应不导航、不清新会话忙态或错误')

    // 编译真实 SFC setup，执行 computed/watch/点击回调；仅图标渲染桩化，不复制确认状态逻辑。
    const { createRequire } = await import('node:module')
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { REPO_ROOT } = await import('../../probe-lib')
    const requireWeb = createRequire(join(REPO_ROOT, 'apps/web/package.json'))
    const vue = requireWeb('vue')
    const { parse, compileScript } = requireWeb('vue/compiler-sfc')
    const ts = requireWeb('typescript')
    const file = join(REPO_ROOT, 'apps/web/src/views/easy-create/CreationProgress.vue')
    const { descriptor } = parse(readFileSync(file, 'utf8'), { filename: file })
    const script = compileScript(descriptor, { id: 'm44-recovery-client' }).content
    const js = ts.transpileModule(script, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
    const format = await import('../../../../web/src/lib/format')
    const exports: { default?: { setup: (props: unknown, ctx: unknown) => any } } = {}
    new Function('require', 'exports', js)((id: string) => {
      if (id === 'vue') return vue
      if (id === 'vue-router') return { useRouter: () => ({ push: () => Promise.resolve() }) }
      if (id.endsWith('/Icon.vue')) return { default: {} }
      if (id.endsWith('/format')) return format
      if (id.endsWith('/confirm')) return confirm
      if (id.endsWith('/idea-prefill')) return { setIdeaPrefill: () => {} }
      throw new Error(`SFC 意外依赖：${id}`)
    }, exports)
    const scope = vue.effectScope()
    seed()
    const ui = scope.run(() => exports.default!.setup({ s }, { expose: () => {} }))!
    try {
      check(ui.acceptConfigDrift.value === false && ui.canRetry.value === false, '恢复面板默认未勾选配置接受且禁用恢复')
      ui.acceptConfigDrift.value = true
      check(ui.canRetry.value === true, '明确勾选后恢复面板才可提交')
      for (const change of [
        () => { s.state.detail!.session.id++ },
        () => { s.state.detail!.progress!.runId++ },
        () => { s.state.detail!.session.planRevision++ },
        () => { s.state.detail!.session.planHash += '-changed' },
        () => { s.state.detail!.progress!.recovery.configDrift = [{ ...drift[0]!, to: 'another-model' }] },
      ]) {
        ui.acceptConfigDrift.value = true; ui.acceptUnpriced.value = true; ui.resubmitIds.value = [99]
        change()
        check(!ui.acceptConfigDrift.value && !ui.acceptUnpriced.value && ui.resubmitIds.value.length === 0, '会话、运行、方案或漂移变化同步清除旧确认')
      }
      s.state.detail!.progress!.recovery.configDrift = [{ ...drift[0]!, to: null }]
      ui.acceptConfigDrift.value = true
      check(ui.configUnavailable.value && !ui.canRetry.value, '不可用配置即使残留勾选仍禁用恢复')
      s.state.detail!.progress!.recovery.configDrift = drift
      let submitted: unknown[] = []
      const retry0 = s.retry
      s.retry = async (...args) => { submitted = args; return 42 }
      try {
        await ui.onRetry(); check(submitted.length === 0, '恢复面板未勾选时点击回调也不提交')
        ui.acceptConfigDrift.value = true; await ui.onRetry()
        check(submitted[2] === true, '恢复面板将明确勾选传入真实状态机参数')
      } finally { s.retry = retry0 }

      // 有供应商编号且已失败的任务单独成组：勾选后并入重投名单，不挤占无编号任务的必选核实。
      detail.progress!.uncertainTasks = [
        { id: 7, kind: 'video', provider: 'fixture', hasExternalId: true, label: '视频任务 #7', status: 'failed' },
      ]
      detail.progress!.recovery = {
        ...detail.progress!.recovery!,
        resubmitTasks: [{ id: 7, label: '视频任务 #7' }],
      }
      seed()
      // 旧详情仍带配置漂移，恢复前必须显式接受当前配置。
      ui.acceptConfigDrift.value = true
      // 勾选状态由面板持有；实现缺失时只报红该断言，不中断整段探针。
      const verifiedIds: { value: number[] } | undefined = ui.resubmitVerifiedIds
      if (verifiedIds) verifiedIds.value = [7]
      const retryStub = s.retry
      let merged: number[] = []
      s.retry = async (ids) => { merged = ids; return 42 }
      try {
        await ui.onRetry()
        check(verifiedIds !== undefined && merged.includes(7), '恢复面板将已核实失败的有编号任务并入重投名单')
      } finally {
        s.retry = retryStub
      }
    } finally { scope.stop() }

    // 全景目标解析是画布页的真实依赖：该件只 import type，装载的是同一份生产实现，页面里的派生 computed 才跑得动。
    const overviewTarget = await import('../../../../web/src/views/canvas/overview-target')
    // 步骤返修闸是 run 详情页的真实依赖：装载同一份生产实现，空壳满足不了页面在依赖图里对它的真实取用。
    const stepRepairGates = await import('../../../../web/src/lib/step-repair-gates')

    // 两个页面使用真实恢复回调；仅挂载副作用、路由导航和无关画布域打桩。
    for (const entry of ['run-detail/use-run-detail.ts', 'canvas/index.vue']) {
      const route = vue.reactive({ params: { id: '41' }, query: { run: '41' }, fullPath: '/original' })
      const disposed: Array<() => void> = []
      const navigations: unknown[] = []
      const module: any = {}
      const filename = join(REPO_ROOT, 'apps/web/src/views', entry)
      const source = readFileSync(filename, 'utf8')
      const content = entry.endsWith('.vue') ? compileScript(parse(source, { filename }).descriptor, { id: 'm44-entry' }).content : source
      const compiled = ts.transpileModule(content, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
      new Function('require', 'exports', compiled)((id: string) => {
        if (id === 'vue') return { ...vue, onMounted: () => {}, onBeforeUnmount: (fn: () => void) => disposed.push(fn) }
        if (id === 'vue-router') return { useRoute: () => route, useRouter: () => ({ push: (v: unknown) => navigations.push(v), replace: (v: unknown) => navigations.push(v) }) }
        if (id.endsWith('.vue')) return { default: {} }
        if (id.endsWith('/api')) return { runApi }
        if (id.endsWith('/confirm')) return confirm
        // 删除归属二段确认（run 详情页真实依赖；其内部 confirm 与本探针同一实例，弹窗状态可对账）
        if (id.endsWith('/delete-ownership')) return deleteOwnership
        if (id.endsWith('/format')) return format
        if (id.endsWith('/socket')) return { useStudio: () => ({ join: () => {}, leave: () => {}, on: () => {}, dispose: () => {} }) }
        if (id === './use-canvas-edit') return { useCanvasEdit: () => ({ editMode: vue.ref(false), dirty: vue.ref(false), overriddenCount: vue.ref(0) }) }
        if (id === './use-canvas-design') return { useCanvasDesign: () => ({}) }
        if (id === './use-canvas-realtime') return { useCanvasRealtime: () => ({ logText: vue.ref('') }) }
        // 全景项目 query 解析（画布页真实依赖）：页面取 id / needsNormalize / rawText / reason 四个返回字段，此处给同一实现而非空壳。
        if (id === './overview-target') return overviewTarget
        // 步骤返修闸（run 详情页真实依赖）：此处给同一实现而非空壳，与上方 overview-target / delete-ownership 同一约定。
        if (id.endsWith('/step-repair-gates')) return stepRepairGates
        throw new Error(`页面意外依赖：${id}`)
      }, module)
      const entryScope = vue.effectScope()
      const page = entryScope.run(() => entry.endsWith('.vue') ? module.default.setup({}, { expose: () => {} }) : module.useRunDetail({}))
      if (entry.endsWith('.vue')) {
        page.runId.value = 41
        // 项目册尚未加载：真实解析函数把无参数的全景目标回落为空项目；换成空壳依赖会在这里失配或抛错。
        check(page.overviewProjectId?.value === null, '画布页全景目标经真实解析依赖派生，项目册未就绪时回落空目标')
      }
      rd.resumeConfigDrift = drift
      runApi.detail = async () => { reads++; return structuredClone(rd) }
      const before = posts.length, readsBefore = reads
      try {
        let action = page.resumeRun(); await tick(); await page.resumeRun()
        check(!!confirm.confirmState.active && reads === readsBefore + 1, `${entry}：进入共享确认，弹窗期间连点只读一次详情`)
        confirm.settleConfirm(false); await action
        check(posts.length === before && navigations.length === 0, `${entry}：取消不提交、不跳转`)
        action = page.resumeRun(); await tick(); confirm.settleConfirm(true); await action
        check(posts.length === before + 1 && posts.at(-1)!.accept_config_drift === true && navigations.length === 1, `${entry}：明确接受才提交配置确认并导航`)
        const resumeStub = runApi.resume
        runApi.resume = async () => ({ run: { ...rd.run, id: 41 }, mode: 'same_run' })
        try {
          action = page.resumeRun(); await tick(); confirm.settleConfirm(true); await action
          check(navigations.length === 1, `${entry}：返回同一 run 不重复导航`)
        } finally {
          runApi.resume = resumeStub
        }
        action = page.resumeRun(); await tick()
        route.fullPath = '/another'; route.fullPath = '/original'
        confirm.settleConfirm(true); await action
        check(posts.length === before + 1 && navigations.length === 1, `${entry}：切走再切回也不能复用旧确认`)
        action = page.resumeRun(); await tick(); disposed.forEach((fn) => fn()); confirm.settleConfirm(true); await action
        check(posts.length === before + 1, `${entry}：页面卸载后确认不提交`)
      } finally { entryScope.stop(); confirm.settleConfirm(false) }
    }
    check(network === 0, '前端确认、恢复与状态重置验证零网络请求')
  } finally {
    s.leave(); confirm.settleConfirm(false)
    runApi.detail = original.detail; runApi.resume = original.resume
    creationChatApi.detail = original.chatDetail; creationChatApi.retry = original.retry
    globalThis.fetch = fetch0
  }
}
