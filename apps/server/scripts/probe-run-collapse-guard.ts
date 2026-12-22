/**
 * 失败收口写幂等守卫探针（隔离临时库 + 离线 fetch 桩，零真实外发、零计费）：
 *   1) 阳性注入：步收口写被顶死（SQLITE_BUSY 形态）时，run 行仍须落 failed 终态、真实病因文本、
 *      currentStepKey，run.failed 事件照常发出，终态监听照常触发；滞留的非终态步行由既有
 *      settleDanglingSteps 收敛并继承 run 的病因文本；
 *   2) 反向对照：不注入时正常失败链的 run/step 逐字段落库（failed + 真实文本 + completedAt + currentStepKey）；
 *   3) 守卫有牙：步行已为 succeeded（人工放行/在途收口抢跑形态）时，失败收口写与取消收口写都不得覆盖终态行。
 *
 * 走真实引擎入口 engine.startRun（模板经 run 快照注入，与线上续跑同源）。
 * 运行（apps/server 目录）：npx tsx scripts/probe-run-collapse-guard.ts
 */
import { eq } from 'drizzle-orm'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isolatedEnv, makeChecker, REPO_ROOT } from './probe-lib'

const ENV = isolatedEnv('run-collapse-guard')
/** 注入的供应商失败文本：真实病因必须原样抵达 run.error，而不是被兜底文案顶掉 */
const MARKER = 'collapse-injected-provider-failure-8841'

const SRC = join(REPO_ROOT, 'apps', 'server', 'src')
const imp = (p: string): Promise<any> => import(pathToFileURL(join(SRC, p)).href)

async function main(): Promise<void> {
  const { createLogger } = await imp('logger.ts')
  const log = createLogger('probe-run-collapse-guard')
  const checker = makeChecker(log)
  const { check, skip } = checker

  // ---------- 离线 fetch 桩：仅认探针离线端点；mode/hook 逐用例切换 ----------
  let mode: 'ok' | 'boom' = 'ok'
  let hook: (() => Promise<void>) | null = null
  let hookArmed = false
  globalThis.fetch = (async (input: unknown): Promise<Response> => {
    const url = String(input)
    if (!url.startsWith('http://127.0.0.1:9/probe-offline')) throw new Error(`探针禁止外部网络：${url}`)
    if (hook && hookArmed) {
      hookArmed = false
      await hook()
    }
    if (mode === 'boom') {
      return new Response(JSON.stringify({ error: { message: MARKER, type: 'server_error' } }), { status: 500, headers: { 'content-type': 'application/json' } })
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: '探针收口文本产物', finish_reason: 'stop' } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch

  // ---------- 前置装配（任一步失败 → 全部用例显式 SKIP，不冒充通过） ----------
  const events: Array<Record<string, any>> = []
  const settledIds: number[] = []
  let db: any = null
  let engine: any = null
  let pipelineRuns: any = null
  let pipelineSteps: any = null
  let projects: any = null
  let apiConfigs: any = null
  let storage: any = null
  let settleDanglingSteps: ((runId?: number) => Promise<number>) | null = null
  let setupError: string | null = null
  try {
    const dbMod = await imp('db/index.ts')
    await dbMod.initDb()
    db = dbMod.db
    const { bootstrapActions } = await imp('bootstrap-actions.ts')
    bootstrapActions()
    const schema = await imp('db/schema.ts')
    pipelineRuns = schema.pipelineRuns
    pipelineSteps = schema.pipelineSteps
    projects = schema.projects
    apiConfigs = schema.apiConfigs
    const engineMod = await imp('pipeline/engine.ts')
    engine = engineMod.engine
    settleDanglingSteps = engineMod.settleDanglingSteps
    engineMod.onRunSettled((runId: number) => settledIds.push(runId))
    storage = await imp('services/storage.ts')
    ;(await imp('services/events.ts')).onStudioEvent((e: any) => events.push(e))
    // 离线 LLM 实例：默认位最高优先，密钥经 env 引用注入，绝不指向真实端点
    const t = Date.now()
    process.env.PROBE_COLLAPSE_LLM_KEY = 'probe-key'
    await db.insert(apiConfigs).values({ providerKey: 'deepseek_llm', serviceType: 'llm', name: '探针离线 LLM', baseUrl: 'http://127.0.0.1:9/probe-offline', apiKeyRef: 'env:PROBE_COLLAPSE_LLM_KEY', model: 'probe-llm', isDefault: 1, createdAt: t, updatedAt: t })
  } catch (err) {
    setupError = (err as Error).message
  }
  if (setupError) {
    skip(`前置装配失败，全部用例显式跳过：${setupError}`)
    return
  }

  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

  // 注入器：让下一枚「写 pipeline_steps 且 status=failed」的收口写命中 SQLITE_BUSY 形态的抛错
  let busyInject = 0
  const origUpdate = db.update.bind(db)
  db.update = (table: any) => {
    const builder = origUpdate(table)
    if (table !== pipelineSteps) return builder
    const origSet = builder.set.bind(builder)
    builder.set = (values: any) => {
      if (busyInject > 0 && values && values.status === 'failed') {
        busyInject -= 1
        return { where: () => Promise.reject(new Error('database is locked (injected SQLITE_BUSY)')) }
      }
      return origSet(values)
    }
    return builder
  }

  const getRun = async (runId: number): Promise<any> => (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId)).limit(1))[0]
  const getStep = async (runId: number): Promise<any> => (await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, runId)).limit(1))[0]
  const waitRun = async (runId: number, timeoutMs = 20_000): Promise<any> => {
    const t0 = Date.now()
    let last = await getRun(runId)
    while (Date.now() - t0 < timeoutMs && !['completed', 'failed', 'cancelled'].includes(last?.status)) {
      await sleep(100)
      last = await getRun(runId)
    }
    return last
  }
  const waitSettled = async (runId: number, timeoutMs = 5_000): Promise<boolean> => {
    const t0 = Date.now()
    while (Date.now() - t0 < timeoutMs && !settledIds.includes(runId)) await sleep(50)
    return settledIds.includes(runId)
  }

  const TEMPLATE_KEY = 'probe-collapse-say'
  const SNAPSHOT = JSON.stringify({
    key: TEMPLATE_KEY,
    name: '探针失败收口链',
    steps: [{ key: 'say', action: 'ai_text', title: '产出探针文本', inputs: {}, params: { prompt_inline: '写一段探针文本' } }],
  })
  const mkRun = async (): Promise<number> => {
    const t = Date.now()
    const [proj] = await db
      .insert(projects)
      .values({ name: `probe-collapse-${t}`, brief: '探针收口用例', createdAt: t, updatedAt: t })
      .returning()
    storage.ensureProjectDirs(proj!.id)
    const [run] = await db.insert(pipelineRuns).values({ projectId: proj!.id, templateKey: TEMPLATE_KEY, chainKind: 'route', status: 'queued', input: '{}', templateSnapshot: SNAPSHOT, createdAt: t, updatedAt: t }).returning()
    engine.startRun(run!.id)
    return run!.id
  }

  try {
    // ---------- 用例一（阳性）：步收口写被顶死，run 收口与事件不得连带丢失 ----------
    {
      mode = 'boom'
      hook = null
      busyInject = 1
      const runId = await mkRun()
      const run = await waitRun(runId)
      check(run?.status === 'failed', `步写被顶死后 run 仍收口 failed（实际 ${run?.status}）`)
      check(String(run?.error ?? '').includes(MARKER), `run.error 保留真实病因文本而非兜底文案（实际 ${String(run?.error ?? '').slice(0, 60)}）`)
      check(run?.currentStepKey === 'say', `run.currentStepKey 指向失败步（实际 ${String(run?.currentStepKey)}）`)
      check(!!run?.completedAt, 'run.completedAt 已落值')
      const ev = events.find((e) => e.type === 'run.failed' && e.runId === runId)
      check(!!ev && ev.stepKey === 'say' && String(ev.error ?? '').includes(MARKER), 'run.failed 事件照常发出且携步骤键与真实病因')
      check(await waitSettled(runId), 'notifyRunSettled 终态监听照常触发')
      const dangling = await getStep(runId)
      check(dangling?.status === 'running', `被顶死的正是步行本身：失败后步行滞留非终态（实际 ${dangling?.status}）`)
      const settled = (await settleDanglingSteps!(runId)) ?? 0
      const stepAfter = await getStep(runId)
      check(settled >= 1 && stepAfter?.status === 'failed' && String(stepAfter?.error ?? '').includes(MARKER), '滞留步由既有 settleDanglingSteps 收敛并继承 run 病因文本')
    }

    // ---------- 用例二（反向对照）：不注入时正常失败链逐字段落库 ----------
    {
      mode = 'boom'
      hook = null
      busyInject = 0
      const runId = await mkRun()
      const run = await waitRun(runId)
      const step = await getStep(runId)
      check(run?.status === 'failed' && String(run?.error ?? '').includes(MARKER) && run?.currentStepKey === 'say' && !!run?.completedAt, '无注入失败链：run 落 failed + 真实病因 + currentStepKey + completedAt')
      check(step?.status === 'failed' && String(step?.error ?? '').includes(MARKER) && !!step?.completedAt, '无注入失败链：step 落 failed + 真实病因 + completedAt')
      const ev = events.find((e) => e.type === 'run.failed' && e.runId === runId)
      check(!!ev && String(ev.error ?? '').includes(MARKER), '无注入失败链照常发出 run.failed 事件')
      check(await waitSettled(runId), '无注入失败链终态通知照常触发')
    }

    // ---------- 用例三（守卫有牙）：已 succeeded 的步行不得被失败收口覆盖 ----------
    {
      let runId = 0
      mode = 'boom'
      busyInject = 0
      hook = async () => {
        const t = Date.now()
        await db.update(pipelineSteps).set({ status: 'succeeded', completedAt: t, updatedAt: t }).where(eq(pipelineSteps.runId, runId))
      }
      hookArmed = true
      runId = await mkRun()
      const run = await waitRun(runId)
      const step = await getStep(runId)
      check(step?.status === 'succeeded', `失败收口写不得覆盖已 succeeded 的步行（实际 ${step?.status}）`)
      check(run?.status === 'failed' && run?.currentStepKey === 'say' && String(run?.error ?? '').includes(MARKER), '步已终态时 run 仍以真实病因收口 failed')
    }

    // ---------- 用例四（守卫有牙）：已 succeeded 的步行不得被取消收口覆盖 ----------
    {
      let runId = 0
      mode = 'ok'
      busyInject = 0
      hook = async () => {
        const t = Date.now()
        await db.update(pipelineSteps).set({ status: 'succeeded', completedAt: t, updatedAt: t }).where(eq(pipelineSteps.runId, runId))
        await db.update(pipelineRuns).set({ status: 'cancelled', completedAt: t, updatedAt: t }).where(eq(pipelineRuns.id, runId))
      }
      hookArmed = true
      runId = await mkRun()
      const run = await waitRun(runId)
      const step = await getStep(runId)
      check(run?.status === 'cancelled', `取消链保持 run cancelled 终态（实际 ${run?.status}）`)
      check(step?.status === 'succeeded', `取消收口写不得覆盖已 succeeded 的步行（实际 ${step?.status}）`)
    }
  } catch (err) {
    check(false, `探针异常终止: ${(err as Error).stack ?? String(err)}`)
  }

  console.log(`\n==== 失败收口写守卫探针结果: ${checker.passed} 通过 / ${checker.failed} 失败 / ${checker.skipped} 跳过 ====`)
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
