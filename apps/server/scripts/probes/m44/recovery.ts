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
  const startRun = engine.startRun
  let starts = 0
  engine.startRun = ((runId: number) => { void runId; starts++; return 'started' }) as typeof engine.startRun
  const fetch0 = globalThis.fetch
  let netCalls = 0
  globalThis.fetch = async () => { netCalls++; throw new Error('M44 恢复探针禁止网络请求') }
  try {
    // 场景 A：严格 ASR 实例配置漂移 → 恢复前阻止，不进入复制。
    {
      const f = await seedDialogueRun(plan)
      await setupDialogue({ db, pipelineSteps, genTasks }, plan, f, { status: 'failed', attempts: 1, resultAssetId: f.recipe.sources[0]!.id })
      await db.update(apiConfigs).set({ pricing: JSON.stringify({ asr: { model: 'whisper-1', second: 0.09 } }) }).where(eq(apiConfigs.id, f.recipe.asr!.configId))
      const snapshot = async () => JSON.stringify(await Promise.all([
        db.select().from(pipelineRuns), db.select().from(pipelineSteps), db.select().from(genTasks),
        db.select().from(creationSessions), db.select().from(creationMessages),
      ]))
      const before = await snapshot()
      const startsBefore = starts
      const callsBefore = netCalls
      let code = '', status = 0
      try { await retryCreation(f.session.id, { runId: f.run.id, planRevision: f.session.planRevision, planHash: f.session.planHash, idempotencyKey: 'm44-rec-a' }) }
      catch (err) { if (err instanceof CreationError) { code = err.code; status = err.status } }
      check(code === 'configuration_changed' && status === 409, '恢复层统一返回 configuration_changed/409，未确认时拒绝 ASR 配置漂移')
      check(await snapshot() === before, '拒绝漂移后运行、步骤、任务、批准快照和消息均原样保留')
      check(starts === startsBefore, '拒绝漂移不启动引擎')
      check(netCalls === callsBefore, '拒绝漂移不发起供应商请求')
    }
    // 场景 B：转写已落原始响应、仅校验未过 → 不被当作结果不明，原 run 内恢复且零联网零重发。
    {
      const f = await seedDialogueRun(plan)
      await setupDialogue({ db, pipelineSteps, genTasks }, plan, f, { status: 'failed', attempts: 1, resultAssetId: f.recipe.sources[0]!.id })
      const before = netCalls
      const res = await retryCreation(f.session.id, { runId: f.run.id, planRevision: f.session.planRevision, planHash: f.session.planHash, idempotencyKey: 'm44-rec-b' })
      const [sameRun] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, f.run.id))
      const videoTasks = await db.select().from(genTasks).where(and(eq(genTasks.runId, f.run.id), eq(genTasks.kind, 'video')))
      const [asrTask] = await db.select().from(genTasks).where(and(eq(genTasks.runId, f.run.id), eq(genTasks.kind, 'asr')))
      check(res.runId === f.run.id && res.mode === 'same_run' && starts === 1 && netCalls === before, '已捕获原始响应的失败转写在同一运行内恢复，不重发请求')
      check(sameRun!.status === 'queued' && videoTasks.filter((t) => t.status === 'succeeded' && t.resultAssetId === f.recipe.sources[0]!.id).length === 4 && asrTask!.status === 'pending' && asrTask!.resultAssetId === f.recipe.sources[0]!.id, '同一运行复用已成功视频、转写回待办并保留已捕获产物')
    }
    // 场景 C：ASR 有提交次数但无已捕获产物（受理状态确实不明）→ 仍要求显式核验。
    {
      const f = await seedDialogueRun(plan)
      await setupDialogue({ db, pipelineSteps, genTasks }, plan, f, { status: 'failed', attempts: 1, resultAssetId: null })
      let code = ''
      try { await retryCreation(f.session.id, { runId: f.run.id, planRevision: f.session.planRevision, planHash: f.session.planHash, idempotencyKey: 'm44-rec-c' }) }
      catch (err) { code = err instanceof CreationError ? err.code : '' }
      check(code === 'needs_verification', '结果确实不明的 ASR 提交仍阻止自动重发，要求显式核验')
    }
    // 场景 D：祖先 run 已有派生后继（任务已迁走）→ 恢复认领必须回滚并 409 already_resumed。
    {
      const { InPlaceResumeError } = await import('../../../src/services/run-resume')
      const f = await seedDialogueRun(plan)
      await setupDialogue({ db, pipelineSteps, genTasks }, plan, f, { status: 'failed', attempts: 1, resultAssetId: f.recipe.sources[0]!.id })
      const now = Date.now()
      const [successor] = await db.insert(pipelineRuns).values({
        projectId: f.project.id, templateKey: f.run.templateKey, templateSnapshot: f.run.templateSnapshot,
        status: 'completed', resumedFromRunId: f.run.id, input: '{}', createdAt: now, updatedAt: now,
      }).returning()
      const startsBefore = starts
      const callsBefore = netCalls
      let code = '', status = 0
      try { await retryCreation(f.session.id, { runId: f.run.id, planRevision: f.session.planRevision, planHash: f.session.planHash, idempotencyKey: 'm44-rec-d' }) }
      catch (err) { if (err instanceof InPlaceResumeError) { code = err.code; status = err.status } }
      const [ancestor] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, f.run.id))
      check(code === 'already_resumed' && status === 409, `存在派生后继时恢复拒绝并报 already_resumed/409（实得 ${code}/${status}）`)
      check(ancestor!.status === 'failed', `拒绝派生后继后祖先 run 保持 failed，认领已回滚（实得 ${ancestor!.status}）`)
      check(starts === startsBefore && netCalls === callsBefore, '拒绝派生后继不启动引擎、不请求供应商')
      const [next] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, successor!.id))
      check(next!.status === 'completed', '派生后继本身不被改动')
    }
    // 两个恢复入口共用漂移读模型；仅改价也须确认，停用/协议失配不能虚报可用。
    const { Hono } = await import('hono')
    const { runsRoutes } = await import('../../../src/routes/runs')
    const { creationChatRoutes } = await import('../../../src/routes/creation-chat')
    const { recipeOf, assertRecipeSources } = await import('../../../src/services/creation-chat/recipe')
    const app = new Hono().route('/api/v1', runsRoutes).route('/api/v1', creationChatRoutes)
    type Drift = { service: string; from: string; to: string | null }
    for (const mode of ['price-run', 'price-session', 'disabled', 'protocol']) {
      const f = await seedDialogueRun(plan)
      await setupDialogue({ db, pipelineSteps, genTasks }, plan, f, { status: 'failed', attempts: 1, resultAssetId: f.recipe.sources[0]!.id })
      const runPath = `/api/v1/runs/${f.run.id}`
      const sessionPath = `/api/v1/creation-sessions/${f.session.id}`
      const getDrift = async () => {
        const r = await (await app.request(runPath)).json() as { resumeConfigDrift?: Drift[] }
        const s = await (await app.request(sessionPath)).json() as { progress?: { recovery?: { configDrift?: Drift[] } } }
        return { run: r.resumeConfigDrift ?? [], session: s.progress?.recovery?.configDrift ?? [] }
      }
      const clean = await getDrift()
      check(clean.run.length === 0 && clean.session.length === 0, `${mode}：配置未变化时两个详情均无漂移`)
      const change = mode === 'disabled' ? { isActive: 0 } : mode === 'protocol' ? { extra: JSON.stringify({ asr_model: 'whisper-1', asr_protocol: 'unsupported' }) } : { pricing: JSON.stringify({ asr: { model: 'whisper-1', second: 0.09 } }) }
      await db.update(apiConfigs).set(change).where(eq(apiConfigs.id, f.audio.id))
      const startsBefore = starts, callsBefore = netCalls
      const drift = await getDrift()
      const expected = [{ service: 'asr', from: 'whisper-1', to: mode.startsWith('price') ? 'whisper-1' : null }]
      check(JSON.stringify(drift.run) === JSON.stringify(expected), `${mode}：运行详情暴露独立 ASR 漂移（非 TTS 型号）`)
      check(JSON.stringify(drift.session) === JSON.stringify(expected), `${mode}：会话详情与运行详情使用同一漂移清单`)
      const viaSession = mode === 'price-session'
      const retryPath = viaSession ? `${sessionPath}/retry` : `${runPath}/resume`
      const base = viaSession ? { runId: f.run.id, planRevision: f.session.planRevision, planHash: f.session.planHash, idempotencyKey: 'm44-drift-session' } : {}
      const post = (body: object) => app.request(retryPath, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const denied = await post(base)
      const deniedBody = await denied.json() as { error?: { code: string } }
      check(denied.status === 409 && deniedBody.error?.code === 'configuration_changed' && starts === startsBefore, `${mode}：未确认通过 HTTP 拒绝，不启动引擎`)
      const accepted = await post({ ...base, ...(viaSession ? { acceptConfigDrift: true } : { accept_config_drift: true }) })
      if (mode.startsWith('price')) {
        const body = await accepted.json() as { run?: { id: number }; runId?: number }
        const sameId = body.runId ?? body.run?.id ?? -1
        check(accepted.status === 202 && sameId === f.run.id && starts === startsBefore + 1, `${mode}：明确接受后在原运行内继续`)
        const [sameRun] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, f.run.id))
        const recipe = recipeOf(sameRun!)!
        check(recipe.asr?.unitPrice === 0.09 && recipe.asr.configHash !== f.recipe.asr!.configHash, `${mode}：原 run 冻结当前 ASR 价格和配置指纹`)
        await assertRecipeSources(sameRun!, recipe)
        const input = JSON.parse(sameRun!.input) as Record<string, unknown>
        const log = input['_resumeLog'] as Array<{ configRepin?: { previousRecipeHash?: string } }>
        check(JSON.parse(String(input['recipe'])).asr.unitPrice === 0.09 && log.length === 1 && typeof log[0]!.configRepin?.previousRecipeHash === 'string', `${mode}：原 run 输入已重钉且审计记录旧 recipe 哈希`)
        const [sessionRow] = await db.select().from(creationSessions).where(eq(creationSessions.id, f.session.id))
        check(JSON.parse(String(sessionRow!.approvedPlan)).asr.unitPrice === 0.09, `${mode}：会话批准锚点已同步刷新`)
      } else {
        check(accepted.status !== 202 && starts === startsBefore, `${mode}：没有可用严格 ASR 时即使确认也不启动`)
      }
      check(netCalls === callsBefore, `${mode}：详情、拒绝与确认恢复决策均不请求供应商`)
    }
    // 场景 E：旧预检残留规划期未计价项、且已成功端点的单价未知 —— 剩余工作全部有价时必须放行。
    // 原样复现「参考视频解析」残留把续跑永久钉死的现网故障：该解析在规划期已消费，不属于剩余工作。
    {
      const f = await seedDialogueRun(plan)
      await setupDialogue({ db, pipelineSteps, genTasks }, plan, f, { status: 'failed', attempts: 1, resultAssetId: f.recipe.sources[0]!.id })
      const preflight = JSON.parse(String(f.session.preflight)) as { estimate: { unpriced: string[] } }
      preflight.estimate.unpriced.push('参考视频解析 × 1（多模态 + 语音转写，价格依供应商）')
      await db.update(creationSessions).set({ preflight: JSON.stringify(preflight) }).where(eq(creationSessions.id, f.session.id))
      // 已成功的视频任务不会重跑，其端点单价未知不构成剩余未计价。
      await setRecipeUnitPrice({ runId: f.run.id, sessionId: f.session.id }, 'video', null)
      const runDetail = await (await app.request(`/api/v1/runs/${f.run.id}`)).json() as { resumeUnpriced?: string[] }
      check(JSON.stringify(runDetail.resumeUnpriced) === '[]', `运行详情把已消费/已成功的未计价项排除在剩余工作之外（实得 ${JSON.stringify(runDetail.resumeUnpriced)}）`)
      const sessionDetail = await (await app.request(`/api/v1/creation-sessions/${f.session.id}`)).json() as { progress?: { recovery?: { unpriced?: string[] } } }
      check(JSON.stringify(sessionDetail.progress?.recovery?.unpriced) === '[]', `会话进度投影与续跑闸门同源，不展示已消费/已成功的未计价项（实得 ${JSON.stringify(sessionDetail.progress?.recovery?.unpriced)}）`)
      const startsBefore = starts, callsBefore = netCalls
      const res = await retryCreation(f.session.id, { runId: f.run.id, planRevision: f.session.planRevision, planHash: f.session.planHash, idempotencyKey: 'm44-rec-e' })
      const [run] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, f.run.id))
      const [asrTask] = await db.select().from(genTasks).where(and(eq(genTasks.runId, f.run.id), eq(genTasks.kind, 'asr')))
      check(res.runId === f.run.id && res.mode === 'same_run' && starts === startsBefore + 1 && netCalls === callsBefore,
        '旧预检残留与已成功端点的未计价不阻断剩余有价的恢复')
      check(run!.status === 'queued' && asrTask!.status === 'pending', '放行后原运行回到队列，未成功转写重新待办')
    }
    // 场景 F：剩余工作确有未计价端点时仍须显式接受（放宽旧残留不能放过真实未知费用）。
    {
      const f = await seedDialogueRun(plan)
      await setupDialogue({ db, pipelineSteps, genTasks }, plan, f, { status: 'failed', attempts: 1, resultAssetId: f.recipe.sources[0]!.id })
      await setRecipeUnitPrice({ runId: f.run.id, sessionId: f.session.id }, 'asr', null)
      const startsBefore = starts, callsBefore = netCalls
      let code = '', status = 0, message = ''
      try { await retryCreation(f.session.id, { runId: f.run.id, planRevision: f.session.planRevision, planHash: f.session.planHash, idempotencyKey: 'm44-rec-f' }) }
      catch (err) { if (err instanceof CreationError) { code = err.code; status = err.status; message = err.message } }
      const [blocked] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, f.run.id))
      check(code === 'unpriced' && status === 409, `剩余工作端点无价时恢复拒绝并报 unpriced/409（实得 ${code}/${status}）`)
      check(message.includes('whisper-1') && message.includes('原声转写'), '未计价提示点名剩余工作的端点与阶段')
      check(blocked!.status === 'failed' && starts === startsBefore && netCalls === callsBefore, '未接受时不放行、不启动引擎、不请求供应商')
      const res = await retryCreation(f.session.id, { runId: f.run.id, planRevision: f.session.planRevision, planHash: f.session.planHash, idempotencyKey: 'm44-rec-f-accepted', acceptUnpriced: true })
      const [run] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, f.run.id))
      check(res.runId === f.run.id && res.mode === 'same_run' && run!.status === 'queued' && starts === startsBefore + 1 && netCalls === callsBefore,
        '显式接受未计价后原运行就地续跑，仍不请求供应商')
    }
    // 场景 G：专业端运行详情透出剩余未计价并接受 accept_unpriced，续跑不再死路。
    {
      const f = await seedDialogueRun(plan)
      await setupDialogue({ db, pipelineSteps, genTasks }, plan, f, { status: 'failed', attempts: 1, resultAssetId: f.recipe.sources[0]!.id })
      await setRecipeUnitPrice({ runId: f.run.id, sessionId: f.session.id }, 'asr', null)
      const detail = await (await app.request(`/api/v1/runs/${f.run.id}`)).json() as { resumeUnpriced?: string[]; resumeMode?: string }
      check(detail.resumeMode === 'same_run' && Array.isArray(detail.resumeUnpriced) && detail.resumeUnpriced.length === 1 && detail.resumeUnpriced[0]!.includes('whisper-1') && detail.resumeUnpriced[0]!.includes('原声转写'),
        '运行详情暴露剩余未计价项，专业端可据此请求确认')
      const post = (body: object) => app.request(`/api/v1/runs/${f.run.id}/resume`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const startsBefore = starts, callsBefore = netCalls
      const denied = await post({})
      const deniedBody = await denied.json() as { error?: { code: string } }
      check(denied.status === 409 && deniedBody.error?.code === 'unpriced' && starts === startsBefore, '未携带 accept_unpriced 时 HTTP 拒绝且不启动引擎')
      const accepted = await post({ accept_unpriced: true })
      const body = await accepted.json() as { run?: { id: number; status: string }; mode?: string }
      check(accepted.status === 202 && body.mode === 'same_run' && body.run?.id === f.run.id && body.run?.status === 'queued' && starts === startsBefore + 1,
        '显式接受后原运行就地续跑')
      check(netCalls === callsBefore, '未计价确认与续跑均不请求供应商')
    }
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
        throw new Error(`页面意外依赖：${id}`)
      }, module)
      const entryScope = vue.effectScope()
      const page = entryScope.run(() => entry.endsWith('.vue') ? module.default.setup({}, { expose: () => {} }) : module.useRunDetail({}))
      if (entry.endsWith('.vue')) page.runId.value = 41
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
