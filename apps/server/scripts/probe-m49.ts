/**
 * 离线探针：「计费与幂等深化」审计修复 G1–G4——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m49.ts [--section=claim|resume|budget]
 *
 * 隔离策略：isolatedEnv('m49') 一次性临时目录（独立 studio.db + workspace），必须在任何 src 动态 import 前调用。
 * 零网络、零付费：占槽策略——settings concurrency.max=1 + engine.active 预占哨兵 runId，
 * 所有 engine.startRun 一律 deferred 归一 queued（不拉起真实执行链，零第三方提交），
 * 使 resume/批创建的终态断言无后台竞态。真实模板经复制 quick-video.yaml 进隔离 TEMPLATES_DIR 提供。
 *
 * 断言面：
 *  - claim（G1）：同一条 pending 排产计划并发双触发 → CAS 单赢家，仅建 1 批 2 run；重复触发零新建；
 *    空 inputTemplate → failed 终态（不再悬 pending 风暴）；
 *  - resume（G2+G4）：首跑 202 在原 run 内继续（不写 resumedFromRunId / 步骤不复制、终态保留且失败步重置 /
 *    gen_tasks 留在原 step、succeeded 保产物、非终态归零）；已 queued 时二次 resume 400 bad_status；
 *    再次失败后允许继续在原 run 续跑；
 *  - budget（G3）：超限项目 resume → 409 budget_monthly_exceeded；createBatch service → BudgetBlockedError；
 *    POST /projects/:id/batches route → 409 同 code。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元（保 parseProbeOutput 精确）。
 */
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, runSections } from './probe-lib'

const { cleanup } = isolatedEnv('m49')

const SECTIONS = ['claim', 'resume', 'budget'] as const

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-m49')
const checker = makeChecker(log)
const check = checker.check

/** 复制真实模板进隔离 workspace（loader 从 TEMPLATES_DIR 读；quick-video 仅 1 个必填输入 idea） */
async function seedTemplate(): Promise<void> {
  const { TEMPLATES_DIR } = await import('../src/env')
  mkdirSync(TEMPLATES_DIR, { recursive: true })
  copyFileSync(join(process.cwd(), '../../workspace/templates/quick-video.yaml'), join(TEMPLATES_DIR, 'quick-video.yaml'))
}

/** 占满全局槽位（max=1 + 哨兵占 1）：此后一切 startRun 均 deferred → 探针零真实执行 */
async function holdSlots(): Promise<void> {
  const { db } = await import('../src/db')
  const { settings } = await import('../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const { refreshGlobalConcurrency, engine } = await import('../src/pipeline/engine')
  await db.delete(settings).where(eq(settings.key, 'concurrency'))
  await db.insert(settings).values({ key: 'concurrency', value: JSON.stringify({ max: 1 }), updatedAt: Date.now() } as never)
  await refreshGlobalConcurrency()
  ;(engine as unknown as { active: Set<number> }).active.add(999_999)
}

/** 建 run + 步骤 + 子任务（gen_tasks 1 succeeded 带产物 + 1 pending）；status 由调用方给 */
async function buildRunScene(name: string, runStatus: string) {
  const { db } = await import('../src/db')
  const { projects, pipelineRuns, pipelineSteps, genTasks } = await import('../src/db/schema')
  const { loadTemplate } = await import('../src/pipeline/loader')
  const now = Date.now()
  // 声线闸门凭证（入口契约新增，本探针验的是 CAS/resume/预算契约，与声线取值无关）：
  // 项目携音频默认声线 = 显式档命中（isolatedEnv 无音频实例 → 无候选枚举可对照，放行）；
  // 选项目设置而非 _params 注入，run.input 形状保持探针既有断言口径不变。
  const [project] = await db
    .insert(projects)
    .values({ name, settings: JSON.stringify({ audio: { voice: 'Cherry' } }), createdAt: now, updatedAt: now })
    .returning()
  const [run] = await db.insert(pipelineRuns).values({
    projectId: project!.id, templateKey: 'quick-video', chainKind: 'route', input: JSON.stringify({ idea: '探针创意' }),
    status: runStatus, templateSnapshot: JSON.stringify(loadTemplate('quick-video')), createdAt: now, updatedAt: now,
  } as never).returning()
  const stepA = (await db.insert(pipelineSteps).values({
    runId: run!.id, seq: 1, stepKey: 'draft', actionKey: 'ai_text', title: '步骤A', status: 'succeeded', output: '{"ok":1}', createdAt: now, updatedAt: now,
  } as never).returning())[0]!
  const stepB = (await db.insert(pipelineSteps).values({
    runId: run!.id, seq: 2, stepKey: 'voice', actionKey: 'tts', title: '步骤B', status: 'failed', error: 'boom', createdAt: now, updatedAt: now,
  } as never).returning())[0]!
  await db.insert(genTasks).values([
    { projectId: project!.id, runId: run!.id, stepId: stepA!.id, kind: 'text', status: 'succeeded', params: '{}', attempts: 1, resultAssetId: 4242, createdAt: now, updatedAt: now },
    { projectId: project!.id, runId: run!.id, stepId: stepB!.id, kind: 'audio', status: 'pending', params: '{}', attempts: 2, errorMsg: 'x', createdAt: now, updatedAt: now },
  ] as never)
  return { db, project: project!, run: run!, stepA: stepA!, stepB: stepB!, genTasks, pipelineRuns, now }
}

await runSections({ log, title: 'M49', checker, cleanup, sections: SECTIONS, registry: async () => {
  const { initDb } = await import('../src/db')
  await initDb()
  await (await import('./probes/channel-seed')).ensureProbeChannelConfigs({ image: true, video: true })
  await seedTemplate()
  await holdSlots()
  check(true, '初始化隔离库 + 模板复制 + 占槽完成（零真实执行）')
}, runners: {
  // ============ G1：排产触发 CAS（并发单赢家，不双建批次） ============
  claim: async () => {
    const { db } = await import('../src/db')
    const { schedules, batches, pipelineRuns, projects } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const { triggerSchedule } = await import('../src/services/schedule')
    const scene = await buildRunScene('m49-claim', 'completed')
    const now = Date.now()
    const [sched] = await db.insert(schedules).values({
      projectId: scene.project.id, name: '排产探针', templateKey: 'quick-video', cronExpr: 'once',
      scheduledAt: now - 1000, status: 'pending', isActive: 1,
      inputTemplate: JSON.stringify([{ idea: '探针一' }, { idea: '探针二' }]), createdAt: now, updatedAt: now,
    } as never).returning()
    // 并发双触发：模拟 tick 异步链交错（setInterval 允许重叠），CAS 必须只放一个赢家
    await Promise.all([triggerSchedule(sched!.id), triggerSchedule(sched!.id)])
    const bs = await db.select().from(batches)
    check(bs.length === 1, `G1 排产 CAS：并发双触发仅建 1 批（实际 ${bs.length}）`)
    // 0 批时不再解引用崩溃（TypeError 会掐掉后续 section）：哨兵 -1 让下面断言按失败计
    const batchId = bs[0]?.id ?? -1
    const runs = await db.select().from(pipelineRuns).where(eq(pipelineRuns.batchId, batchId))
    check(runs.length === 2, `G1 排产 CAS：批内 2 条 run 原子落库（实际 ${runs.length}）`)
    const [fresh] = await db.select().from(schedules).where(eq(schedules.id, sched!.id))
    check(fresh!.status === 'triggered' && fresh!.lastBatchId === batchId, 'G1 排产 CAS：计划终态 triggered 且指向唯一批')
    // 再触发一次：非 pending → claim 失败 → 零新建（幂等）
    await triggerSchedule(sched!.id)
    check((await db.select().from(batches)).length === 1, 'G1 排产 CAS：triggered 后重复触发零新建批')
    // 空 inputTemplate → failed 定终态（不再悬 pending 被每轮扫描）
    const [empty] = await db.insert(schedules).values({
      projectId: scene.project.id, name: '空模板排产', templateKey: 'quick-video', cronExpr: 'once',
      scheduledAt: now - 1000, status: 'pending', isActive: 1, inputTemplate: '[]', createdAt: now, updatedAt: now,
    } as never).returning()
    await triggerSchedule(empty!.id)
    const [emptyFresh] = await db.select().from(schedules).where(eq(schedules.id, empty!.id))
    check(emptyFresh!.status === 'failed', `G1 排产附带：空输入数组定终态 failed（实际 ${emptyFresh!.status}）`)
    // 无凭证排产语义钉（声线闸与 CAS 收口链路的组合判据）：声线闸在 createBatch 阶段 A 拒绝 →
    // 零建批、排程置 failed——排产页经 schedule.failed 事件拿到 voice_required 码与定位文案，属有意拦截。
    const [bareProject] = await db.insert(projects).values({ name: 'm49-bare', createdAt: now, updatedAt: now }).returning()
    const [bare] = await db.insert(schedules).values({
      projectId: bareProject!.id, name: '无声线凭证排产', templateKey: 'quick-video', cronExpr: 'once',
      scheduledAt: now - 1000, status: 'pending', isActive: 1,
      inputTemplate: JSON.stringify([{ idea: '无声线凭证' }]), createdAt: now, updatedAt: now,
    } as never).returning()
    const bsBefore = (await db.select().from(batches)).length
    await triggerSchedule(bare!.id)
    check((await db.select().from(batches)).length === bsBefore, '声线闸排产语义：无凭证触发零建批（闸先于一切写入）')
    const [bareFresh] = await db.select().from(schedules).where(eq(schedules.id, bare!.id))
    check(bareFresh!.status === 'failed', `声线闸排产语义：拒绝后排程定 failed 不悬重试（实际 ${bareFresh!.status}）`)
  },

  // ============ G2+G4：resume 去重 + 原子迁移（route 级全栈验证） ============
  resume: async () => {
    const { app } = await import('../src/app')
    const scene = await buildRunScene('m49-resume', 'failed')
    const callResume = async (runId: number) =>
      app.request(`/api/v1/runs/${runId}/resume`, { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm_ambiguous: true }) })
    // 夹具的 pending 子任务 attempts>0 且无 taskId，属受理状态不明：未确认不得自动重投
    const unconfirmed = await app.request(`/api/v1/runs/${scene.run.id}/resume`, { method: 'POST' })
    const unconfirmedBody = await unconfirmed.json() as { error?: { code?: string } }
    check(unconfirmed.status === 409 && unconfirmedBody.error?.code === 'needs_verification',
      `G2 未确认闸门：受理状态不明任务必须先核验（${unconfirmed.status}/${unconfirmedBody.error?.code}）`)
    const first = await callResume(scene.run.id)
    check(first.status === 202, `G2 resume 首跑：202 受理（实际 HTTP ${first.status}）`)
    const body = await first.json() as { run: { id: number }; mode?: string }
    check(body.run.id === scene.run.id && body.mode === 'same_run', 'G2 resume 首跑：在原 run 内继续，不派生新 run')
    const { db, genTasks, pipelineRuns } = scene
    const { pipelineSteps } = await import('../src/db/schema')
    const { eq, and, asc } = await import('drizzle-orm')
    const [same] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, scene.run.id))
    check(same!.resumedFromRunId === null, 'G2 resume 首跑：原 run 不写派生关系')
    const steps = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, scene.run.id)).orderBy(asc(pipelineSteps.seq))
    check(steps.length === 2 && steps[0]!.status === 'succeeded' && steps[1]!.status === 'pending',
      `G4 就地重置：原 run 步骤数不变且终态保留/失败重置正确（实际 ${steps.map((s) => s.status).join('/')}）`)
    const [taskSucceeded] = await db.select().from(genTasks).where(and(eq(genTasks.runId, scene.run.id), eq(genTasks.kind, 'text')))
    const [taskPending] = await db.select().from(genTasks).where(and(eq(genTasks.runId, scene.run.id), eq(genTasks.kind, 'audio')))
    check(taskSucceeded?.resultAssetId === 4242, 'G4 就地重置：succeeded 子任务保留 resultAssetId（复用不二次计费）')
    check(taskPending?.status === 'pending' && taskPending.attempts === 0 && taskPending.stepId === steps[1]!.id,
      'G4 就地重置：非终态子任务归零并留在原 step')
    // 已 queued 的 run 二次 resume → 400 bad_status（不再有「活跃派生」概念）
    const second = await callResume(scene.run.id)
    const secondBody = await second.json() as { error?: { code?: string } }
    check(second.status === 400 && secondBody.error?.code === 'bad_status',
      `G2 防双击：同 run 已受理后二次 resume 由状态闸拦截（${second.status}/${secondBody.error?.code}）`)
    // 再次失败后允许继续在原 run 续跑
    await db.update(pipelineRuns).set({ status: 'failed' }).where(eq(pipelineRuns.id, scene.run.id))
    const third = await callResume(scene.run.id)
    const thirdBody = await third.json() as { run?: { id?: number } }
    check(third.status === 202 && thirdBody.run?.id === scene.run.id, `G2 再次失败后仍在原 run 续跑（实际 HTTP ${third.status}）`)
    // 两个续跑请求同时到达：认领串行化后恰一次受理，输家按认领语义得到 409 already_resuming
    await db.update(pipelineRuns).set({ status: 'failed' }).where(eq(pipelineRuns.id, scene.run.id))
    const racing = await Promise.all([callResume(scene.run.id), callResume(scene.run.id)])
    const raced = await Promise.all(racing.map(async (r) => ({ status: r.status, body: await r.json() as Record<string, unknown> })))
    const winners = raced.filter((r) => r.status === 202)
    const losers = raced.filter((r) => r.status === 409)
    check(winners.length === 1 && winners[0]!.body['mode'] === 'same_run',
      `G2 并发续跑：恰一个 202 且同一 run（实际 ${raced.map((r) => r.status).join('/')}）`)
    check(losers.length === 1
      && ((losers[0]!.body['error'] as { code?: string } | undefined)?.code === 'already_resuming'),
      'G2 并发续跑：输家 409 already_resuming，不退化为驱动层错误')
    // 已捕获供应商产物的失败任务不得列为可重投：缓存会被续跑复用，重投会清缓存并重复付费
    const cached = await buildRunScene('m49-cached', 'failed')
    const [cachedTask] = await db.select().from(genTasks).where(and(eq(genTasks.runId, cached.run.id), eq(genTasks.kind, 'audio')))
    await db.update(genTasks).set({ status: 'failed', taskId: 'ext-cached', resultAssetId: 777 }).where(eq(genTasks.id, cachedTask!.id))
    const cachedDetail = await app.request(`/api/v1/runs/${cached.run.id}`)
    const cachedBody = await cachedDetail.json() as { resumeTasks: Array<{ id: number; resubmittable: boolean; has_result_asset: boolean }> }
    const cachedItem = cachedBody.resumeTasks.find((t) => t.id === cachedTask!.id)!
    check(cachedItem.resubmittable === false && cachedItem.has_result_asset === true,
      'G2 缓存判定：已捕获产物的失败任务不列为可重投')
    const cachedResume = await app.request(`/api/v1/runs/${cached.run.id}/resume`, { method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirm_ambiguous: true, verified_failed_task_ids: [cachedTask!.id] }) })
    const cachedResumeBody = await cachedResume.json() as { error?: { code?: string } }
    check(cachedResume.status === 422 && cachedResumeBody.error?.code === 'bad_task',
      'G2 缓存判定：把缓存任务列入重投名单被 422 bad_task 拒绝')
  },

  // ============ G3：新承诺入口预算闸门（resume route + createBatch service/route） ============
  budget: async () => {
    const { db } = await import('../src/db')
    const { usageRecords, batches } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const { saveBudget, BudgetBlockedError } = await import('../src/services/budget')
    const batchesBefore = (await db.select().from(batches)).length
    const scene = await buildRunScene('m49-budget', 'failed')
    const now = Date.now()
    // 已累计花费 50 元（直插带 cost 用量行），月预算 40 → 一切新承诺入口应拦
    await db.insert(usageRecords).values({
      projectId: scene.project.id, kind: 'tts', unit: 'char', quantity: 1000, unitPrice: 0.05, cost: 50, currency: 'CNY', meta: '{}', createdAt: now,
    } as never)
    await saveBudget({ projects: { [String(scene.project.id)]: { monthly: 40 } } })
    const { app } = await import('../src/app')
    // 夹具的 pending 子任务受理状态不明，先显式确认才能走到预算闸门
    const res = await app.request(`/api/v1/runs/${scene.run.id}/resume`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm_ambiguous: true }),
    })
    const resBody = await res.json() as { error?: { code?: string } }
    check(res.status === 409 && resBody.error?.code === 'budget_monthly_exceeded',
      `G3 预算闸门：resume 超限拦截（${res.status}/${resBody.error?.code}）`)
    const { createBatch } = await import('../src/services/batch')
    let threw: unknown = null
    try {
      await createBatch({ projectId: scene.project.id, templateKey: 'quick-video', inputs: [{ idea: '超限一批' }] })
    } catch (err) { threw = err }
    check(threw instanceof BudgetBlockedError && threw.code === 'budget_monthly_exceeded',
      `G3 预算闸门：createBatch service 抛 BudgetBlockedError（实际 ${threw instanceof Error ? threw.constructor.name : String(threw)}）`)
    check((await db.select().from(batches)).length === batchesBefore, 'G3 预算闸门：超限批创建零新增落库（阶段 A/B 校验先于一切写）')
    const routeRes = await app.request(`/api/v1/projects/${scene.project.id}/batches`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ template_key: 'quick-video', inputs: [{ idea: '超限一批' }] }),
    })
    const routeBody = await routeRes.json() as { error?: { code?: string } }
    check(routeRes.status === 409 && routeBody.error?.code === 'budget_monthly_exceeded',
      `G3 预算闸门：POST /projects/:id/batches route 转 409（${routeRes.status}/${routeBody.error?.code}）`)
  },
} })
