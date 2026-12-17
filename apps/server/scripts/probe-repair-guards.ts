/**
 * 修复环资金闸与状态机收口行为探针——手动执行：
 *   cd apps/server && npx tsx scripts/probe-repair-guards.ts
 *
 * 判据：
 *   ① 预算闸：项目预算耗尽时批准修复，修复记录落到带原因的终态，生成任务数、用量行与费用、
 *      资产数、模型请求四项零新增，且不累计尝试次数与修复后分数。
 *   ② 定向重跑缓存分流：目标步骤内已成功且带缓存产物的任务保留 taskId 与结果资产且零请求；
 *      真正可重投的失败任务清掉旧任务号并重新提交、产出新资产，旧产物保留可读且不写入回收站标记；
 *      目标步骤输出指针唯一指向新产物。直接续跑核验已成功任务仍 422。
 *   ③ 轮间取消：第一轮落库后修复被取消，后续轮次不再执行、终态保持 cancelled 且文案说明原因，
 *      取消后用量/资产/请求零新增。
 *   ④ 并发已满延后：并发槽被占满导致下发后延后排队时，日志记录调度延后透传状态，修复环继续按既有
 *      执行上界轮询，不把延后误判为启动失败，占槽释放后正常收敛。
 *   ⑤ 启动异常：启动入口抛错时按拒绝语义立即收口，尝试次数与累计费用不变且终态可读。
 *   ⑥ 已有运行在别链执行：不累计尝试次数、累计费用与修复后分数，不采信等待期旁路链新增的用量行。
 *   ⑦ 全部模型请求命中环回桩前缀，无白名单外调用。
 *
 * 夹具经 HTTP 端点与隔离临时库创建/读取；临时库与临时工作区由 isolatedEnv 隔离，不触碰真实库。
 */
import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, REPO_ROOT, runSections, type Checker } from './probe-lib'

const { cleanup } = isolatedEnv('repair-guards')
cpSync(join(REPO_ROOT, 'workspace', 'templates'), join(process.env.CSTUDIO_WORKSPACE!, 'templates'), { recursive: true })

const STUB_BASE_URL = 'http://127.0.0.1:9/acs-repair-guards'
const STUB_KEY = 'sk-probe-repair-guards-not-a-real-key'

process.env.AGENT_LLM_BASE_URL = STUB_BASE_URL
process.env.AGENT_LLM_API_KEY = STUB_KEY

const TEMPLATE_BATCH_KEY = 'probe-guards-batch'
const TEMPLATE_BATCH_YAML = [`key: ${TEMPLATE_BATCH_KEY}`, 'name: 探针批量草稿修复', 'steps:', '  - key: seed', '    action: literal', '    title: 列表种子', '    inputs: {}', '    params:', '      payload: \'{"items":[{"id":"keep-a"},{"id":"resub-b"}]}\'', '      output_purpose: text', '      name_tpl: "items.json"', '  - key: drafts', '    action: ai_text', '    title: 批量草稿生成', '    after: [seed]', '    inputs:', '      items: steps.seed.asset', '    params:', '      prompt_inline: 按条目生成简短文本', '      output_purpose: text', '      item_key: id', '      name_tpl: "draft-{id}.txt"', '    batch:', '      field: items', '      max_concurrent: 1', '      retry: 0'].join('\n')

const TEMPLATE_SIMPLE_KEY = 'probe-guards-simple'
const TEMPLATE_SIMPLE_YAML = [`key: ${TEMPLATE_SIMPLE_KEY}`, 'name: 探针引文单步修复', 'steps:', '  - key: seed', '    action: literal', '    title: 种子文本', '    inputs: {}', '    params:', '      payload: 种子文本内容', '      output_purpose: text', '      name_tpl: "seed-simple.txt"', '  - key: draft', '    action: ai_text', '    title: 草稿生成', '    after: [seed]', '    inputs:', '      seed_text: steps.seed.asset', '    params:', '      prompt_inline: 基于输入生成简短草稿', '      output_purpose: text', '      name_tpl: "draft-simple.txt"'].join('\n')

interface StubReply {
  content: string
  promptTokens: number
  completionTokens: number
}

const stubQueue: StubReply[] = []
const sentUrls: string[] = []
const sentBodies: string[] = []
let originalFetch: typeof fetch | undefined
let holdNext = false
let holdEntered: (() => void) | null = null
let holdWait: Promise<void> | null = null
let holdRelease: (() => void) | null = null

function armHold(): { entered: Promise<void>; release: () => void } {
  holdNext = true
  let markEntered!: () => void
  const entered = new Promise<void>((resolve) => {
    markEntered = resolve
  })
  holdEntered = markEntered
  holdWait = new Promise<void>((resolve) => {
    holdRelease = resolve
  })
  return {
    entered,
    release: () => {
      holdNext = false
      holdRelease?.()
    },
  }
}

function installStubFetch(): void {
  originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    sentUrls.push(url)
    let bodyText = ''
    if (typeof init?.body === 'string') bodyText = init.body
    else if (init?.body instanceof URLSearchParams) bodyText = init.body.toString()
    else if (typeof input !== 'string' && !(input instanceof URL)) {
      try {
        bodyText = await input.clone().text()
      } catch {
        bodyText = ''
      }
    }
    sentBodies.push(bodyText)
    const active = stubQueue.shift() ?? { content: '兜底响应', promptTokens: 1, completionTokens: 1 }
    if (holdNext && holdWait) {
      holdNext = false
      holdEntered?.()
      await holdWait
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { role: 'assistant', content: active.content }, finish_reason: 'stop' }],
        usage: {
          prompt_tokens: active.promptTokens,
          completion_tokens: active.completionTokens,
          total_tokens: active.promptTokens + active.completionTokens,
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }) as typeof fetch
}

const usageRows = (summary: { items: Array<{ count: number }> }): number => summary.items.reduce((sum, item) => sum + item.count, 0)
const approx = (actual: unknown, expected: number, eps = 0.01): boolean => typeof actual === 'number' && Math.abs(actual - expected) <= eps

async function runBehavior(checker: Checker): Promise<void> {
  const check = checker.check
  installStubFetch()

  const { initDb, sqlite, db } = await import('../src/db')
  await initDb()
  const { bootstrapActions } = await import('../src/bootstrap-actions')
  bootstrapActions()
  const { app } = await import('../src/app')
  const { usageSummary, recordUsage } = await import('../src/services/usage')
  const { genTasks } = await import('../src/db/schema')
  const { eq } = await import('drizzle-orm')

  const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

  const jreq = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const init: RequestInit = { method }
    if (body !== undefined) {
      init.headers = { 'content-type': 'application/json' }
      init.body = JSON.stringify(body)
    }
    const res = await app.request(path, init)
    let json: any = null
    try {
      json = await res.json()
    } catch {
      json = null
    }
    return { status: res.status, body: json }
  }

  const waitRunCompleted = async (runId: number, timeoutMs = 30_000): Promise<any> => {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const got = await jreq('GET', `/api/v1/runs/${runId}`)
      const status = got.body?.run?.status
      if (status === 'completed' || status === 'failed' || status === 'cancelled') return got.body
      if (Date.now() >= deadline) return got.body
      await sleep(25)
    }
  }

  const waitRepairSettled = async (repairId: string, timeoutMs = 60_000): Promise<any> => {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const got = await jreq('GET', `/api/v1/repairs/${repairId}`)
      const status = got.body?.repair?.status
      if (status === 'completed' || status === 'failed' || status === 'cancelled') return got.body?.repair
      if (Date.now() >= deadline) return got.body?.repair
      await sleep(25)
    }
  }

  const waitCancelFinalized = async (repairId: string, timeoutMs = 10_000): Promise<any> => {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const got = await jreq('GET', `/api/v1/repairs/${repairId}`)
      const repair = got.body?.repair
      if (repair?.status === 'completed' || repair?.status === 'failed') return repair
      if (repair?.status === 'cancelled' && typeof repair.stopReason === 'string' && repair.stopReason !== 'user_cancelled') return repair
      if (Date.now() >= deadline) return repair
      await sleep(25)
    }
  }

  const createTemplate = async (key: string, yaml: string): Promise<void> => {
    const res = await jreq('POST', '/api/v1/templates', { key, yaml })
    check(res.status === 201, `模板 ${key} 注册成功（HTTP ${res.status}）`)
  }

  const createFixture = async (name: string, templateKey: string, wait = true): Promise<{ projectId: number; runId: number; detail: any }> => {
    const proj = await jreq('POST', '/api/v1/projects', { name, template_key: templateKey })
    const projectId = proj.body?.project?.id
    const runRes = await jreq('POST', `/api/v1/projects/${projectId}/runs`, { template_key: templateKey, input: {} })
    const runId = runRes.body?.run?.id
    const detail = wait ? await waitRunCompleted(runId) : null
    return { projectId, runId, detail }
  }

  const assetTotal = async (projectId: number): Promise<number> => {
    const res = await jreq('GET', `/api/v1/projects/${projectId}/assets`)
    return Number(res.body?.total ?? -1)
  }

  const taskTotal = async (runId: number): Promise<number> => {
    const res = await jreq('GET', `/api/v1/tasks?run_id=${runId}`)
    return Array.isArray(res.body?.items) ? res.body.items.length : -1
  }

  const readTask = async (id: number): Promise<{ status: string | null; taskId: string | null; resultAssetId: number | null }> => {
    const rows = await db.select().from(genTasks).where(eq(genTasks.id, id)).limit(1)
    const row = rows[0]
    return { status: row?.status ?? null, taskId: row?.taskId ?? null, resultAssetId: row?.resultAssetId ?? null }
  }

  const proposeAndApprove = async (runId: number, expectedDimension: string): Promise<{ repairId: string }> => {
    const propose = await jreq('POST', `/api/v1/runs/${runId}/repair`, { episodeIdx: 0 })
    const repairId = propose.body?.repairId
    const issueDims = Array.isArray(propose.body?.proposal?.issues) ? propose.body.proposal.issues.map((i: any) => i.dimension) : []
    check(propose.status === 202 && typeof repairId === 'string' && issueDims.includes(expectedDimension), `提案识别低分维度 ${expectedDimension}（HTTP ${propose.status}，维度 ${issueDims.join(',') || '无'}）`)
    const approve = await jreq('POST', `/api/v1/repairs/${repairId}/approve`, {})
    check(approve.status === 200, `批准修复成功（HTTP ${approve.status}）`)
    return { repairId }
  }

  await createTemplate(TEMPLATE_BATCH_KEY, TEMPLATE_BATCH_YAML)
  await createTemplate(TEMPLATE_SIMPLE_KEY, TEMPLATE_SIMPLE_YAML)
  const pricingRes = await jreq('PUT', '/api/v1/settings/pricing', { llm: { 'env:*': { tokens_in: 10000, tokens_out: 10000 } } })
  check(pricingRes.status === 200, `写入全局 LLM 定价成功（HTTP ${pricingRes.status}）`)

  // ── 场景 A：定向重跑默认保留缓存产物，只重投可重投的失败任务；核验闸对已成功任务仍 422 ──
  stubQueue.push({ content: '保留项初稿', promptTokens: 80, completionTokens: 40 }, { content: '重投项初稿', promptTokens: 80, completionTokens: 40 })
  const cacheFixture = await createFixture('护栏探针·缓存分流', TEMPLATE_BATCH_KEY)
  check(cacheFixture.detail?.run?.status === 'completed', `缓存分流夹具初始运行完成（实际 ${String(cacheFixture.detail?.run?.status)}）`)
  const cacheTasksBefore = (await jreq('GET', `/api/v1/tasks?run_id=${cacheFixture.runId}`)).body?.items ?? []
  const keepTaskBefore = cacheTasksBefore.find((t: any) => t?.params?.itemId === 'keep-a')
  const resubTaskBefore = cacheTasksBefore.find((t: any) => t?.params?.itemId === 'resub-b')
  const keepTaskId = Number(keepTaskBefore?.id)
  const resubTaskId = Number(resubTaskBefore?.id)
  const keepAssetId = Number(keepTaskBefore?.resultAsset?.id)
  const resubAssetBefore = Number(resubTaskBefore?.resultAsset?.id)
  check(Number.isInteger(keepTaskId) && Number.isInteger(resubTaskId) && keepAssetId > 0, `批量夹具生成两条任务且保留项有缓存产物（keep=#${keepTaskId}/asset#${keepAssetId}，resub=#${resubTaskId}）`)
  await sqlite.execute({ sql: 'UPDATE gen_tasks SET task_id = ? WHERE id = ?', args: ['ext-keep-a', keepTaskId] })
  await sqlite.execute({
    sql: "UPDATE gen_tasks SET status = 'failed', task_id = ?, result_asset_id = NULL, attempts = 0, error_msg = 'supplier failed' WHERE id = ?",
    args: ['ext-resub-b', resubTaskId],
  })
  const cacheAssetsBefore = await assetTotal(cacheFixture.projectId)
  const cacheSentBefore = sentUrls.length
  const cacheProposal = await proposeAndApprove(cacheFixture.runId, 'citation')
  const cacheRepair = await waitRepairSettled(cacheProposal.repairId, 30_000)
  const keepAfter = await readTask(keepTaskId)
  const resubAfter = await readTask(resubTaskId)
  const cacheAssetsAfter = await assetTotal(cacheFixture.projectId)
  const repairBodies = sentBodies.slice(cacheSentBefore)
  const repairUrls = sentUrls.slice(cacheSentBefore)
  const keepAssetDetail = await jreq('GET', `/api/v1/assets/${keepAssetId}`)
  const oldResubAssetDetail = resubAssetBefore > 0 ? await jreq('GET', `/api/v1/assets/${resubAssetBefore}`) : null
  const newResubAssetDetail = typeof resubAfter.resultAssetId === 'number' ? await jreq('GET', `/api/v1/assets/${resubAfter.resultAssetId}`) : null
  check(keepAfter.status === 'succeeded' && keepAfter.taskId === 'ext-keep-a' && keepAfter.resultAssetId === keepAssetId && keepAssetDetail.status === 200 && keepAssetDetail.body?.asset?.deletedAt === null && repairBodies.every((b) => !b.includes('keep-a')) && repairBodies.length === 1, `已成功且带缓存产物的任务保留 taskId 与结果资产且零请求（status=${String(keepAfter.status)}，taskId=${String(keepAfter.taskId)}，asset=${String(keepAfter.resultAssetId)}，重跑请求 ${repairBodies.length} 次）`)
  check(resubAfter.status === 'succeeded' && resubAfter.taskId === null && typeof resubAfter.resultAssetId === 'number' && resubAfter.resultAssetId !== resubAssetBefore && cacheAssetsAfter === cacheAssetsBefore + 1 && repairBodies.some((b) => b.includes('resub-b')) && oldResubAssetDetail?.status === 200 && oldResubAssetDetail.body?.asset?.deletedAt === null && newResubAssetDetail?.status === 200 && newResubAssetDetail.body?.asset?.deletedAt === null, `可重投失败任务清掉旧任务号并真实重投产出新资产，旧产物 deletedAt 仍为空且任务结果指针指向可读资产（status=${String(resubAfter.status)}，taskId=${String(resubAfter.taskId)}，asset=${String(resubAfter.resultAssetId)}，旧资产 #${String(resubAssetBefore)} deletedAt=${String(oldResubAssetDetail?.body?.asset?.deletedAt)}，活资产 ${cacheAssetsBefore}→${cacheAssetsAfter}）`)
  const repairUrl = repairUrls[0] ?? ''
  const repairBody = repairBodies[0] ?? ''
  check(cacheRepair?.status === 'completed' && repairUrls.length === 1 && repairUrl === `${STUB_BASE_URL}/chat/completions` && repairBodies.length === 1 && repairBody.includes('resub-b') && !repairBody.includes('keep-a'), `缓存分流修复有限步收口且重跑仅一次发往指定补全地址的模型调用（status=${String(cacheRepair?.status)}，URL=${repairUrl}，请求体含 resub-b=${Boolean(repairBody.includes('resub-b'))}）`)
  await sqlite.execute({ sql: "UPDATE pipeline_runs SET status = 'failed', error = 'resume gate probe' WHERE id = ?", args: [cacheFixture.runId] })
  const gateRes = await jreq('POST', `/api/v1/runs/${cacheFixture.runId}/resume`, { verified_failed_task_ids: [keepTaskId] })
  check(gateRes.status === 422 && JSON.stringify(gateRes.body).includes('已成功'), `核验重投拒绝已成功且带缓存产物任务（HTTP ${gateRes.status}，响应 ${JSON.stringify(gateRes.body)}）`)

  // ── 场景 B：预算耗尽时修复派发前被拦截，四项零新增 ──────────────────────────
  stubQueue.push({ content: '预算项初稿一', promptTokens: 80, completionTokens: 40 }, { content: '预算项初稿二', promptTokens: 80, completionTokens: 40 })
  const budgetFixture = await createFixture('护栏探针·预算拦截', TEMPLATE_BATCH_KEY)
  check(budgetFixture.detail?.run?.status === 'completed', `预算夹具初始运行完成（实际 ${String(budgetFixture.detail?.run?.status)}）`)
  const budgetTasksBefore = await taskTotal(budgetFixture.runId)
  const budgetAssetsBefore = await assetTotal(budgetFixture.projectId)
  const budgetUsageBefore = await usageSummary({ runId: budgetFixture.runId, groupBy: 'run' })
  const budgetSentBefore = sentUrls.length
  const budgetPut = await jreq('PUT', '/api/v1/budget', { projects: { [String(budgetFixture.projectId)]: { total: 1 } } })
  check(budgetPut.status === 200, `写入项目总预算 1 元成功（HTTP ${budgetPut.status}）`)
  const budgetProposal = await proposeAndApprove(budgetFixture.runId, 'citation')
  const budgetRepair = await waitRepairSettled(budgetProposal.repairId, 10_000)
  const budgetTasksAfter = await taskTotal(budgetFixture.runId)
  const budgetAssetsAfter = await assetTotal(budgetFixture.projectId)
  const budgetUsageAfter = await usageSummary({ runId: budgetFixture.runId, groupBy: 'run' })
  check(budgetRepair?.status === 'completed' && budgetRepair?.attemptCount === 0 && budgetRepair?.totalCost === 0 && budgetRepair?.scoreAfter === null, `预算拦截后不计数不累计费用（status=${String(budgetRepair?.status)}，attemptCount=${String(budgetRepair?.attemptCount)}，totalCost=${String(budgetRepair?.totalCost)}，scoreAfter=${String(budgetRepair?.scoreAfter)}）`)
  check(typeof budgetRepair?.stopReason === 'string' && budgetRepair.stopReason.includes('预算拦截') && budgetRepair.stopReason.includes('项目总预算 1 元') && budgetRepair.stopReason.includes('已用 2.40 元') && budgetRepair.stopReason.includes('未下发重跑') && budgetRepair.stopReason.includes('本轮未重跑合成与下游步骤，成片产物未随之更新，需要成片版本请走合成输入返修'), `预算拦截终态可读且指名累计与上限（实际 ${String(budgetRepair?.stopReason)}）`)
  check(budgetTasksAfter === budgetTasksBefore && budgetAssetsAfter === budgetAssetsBefore && usageRows(budgetUsageAfter) === usageRows(budgetUsageBefore) && approx(budgetUsageAfter.totals.cost, budgetUsageBefore.totals.cost, 1e-6) && sentUrls.length === budgetSentBefore, `预算拦截后生成任务/用量/资产/请求四项零新增（任务 ${budgetTasksBefore}→${budgetTasksAfter}，资产 ${budgetAssetsBefore}→${budgetAssetsAfter}，用量 ${usageRows(budgetUsageBefore)}→${usageRows(budgetUsageAfter)} 行，请求新增 ${sentUrls.length - budgetSentBefore} 次）`)
  await jreq('PUT', '/api/v1/budget', {})

  // ── 场景 C：两轮之间注入取消，终态保持 cancelled 且取消后零新增 ─────────────────
  stubQueue.push({ content: '取消夹具初稿', promptTokens: 80, completionTokens: 40 }, { content: '取消夹具修复稿一', promptTokens: 120, completionTokens: 100 })
  const cancelFixture = await createFixture('护栏探针·轮间取消', TEMPLATE_SIMPLE_KEY)
  check(cancelFixture.detail?.run?.status === 'completed', `取消夹具初始运行完成（实际 ${String(cancelFixture.detail?.run?.status)}）`)
  const cancelPropose = await jreq('POST', `/api/v1/runs/${cancelFixture.runId}/repair`, { episodeIdx: 0 })
  const cancelRepairId = cancelPropose.body?.repairId
  const cancelDims = Array.isArray(cancelPropose.body?.proposal?.issues) ? cancelPropose.body.proposal.issues.map((i: any) => i.dimension) : []
  check(cancelPropose.status === 202 && typeof cancelRepairId === 'string' && cancelDims.includes('citation'), `取消夹具提案成功（HTTP ${cancelPropose.status}，维度 ${cancelDims.join(',') || '无'}）`)
  await sqlite.execute(`CREATE TRIGGER probe_cancel_after_round AFTER UPDATE OF attempt_count ON repair_runs WHEN NEW.id = '${cancelRepairId}' AND NEW.attempt_count = 1 BEGIN UPDATE repair_runs SET status = 'cancelled', stop_reason = 'user_cancelled' WHERE id = NEW.id; END`)
  const cancelUsageBefore = await usageSummary({ runId: cancelFixture.runId, groupBy: 'run' })
  const cancelAssetsBefore = await assetTotal(cancelFixture.projectId)
  const cancelSentBefore = sentUrls.length
  const cancelApprove = await jreq('POST', `/api/v1/repairs/${cancelRepairId}/approve`, {})
  check(cancelApprove.status === 200, `取消夹具批准成功（HTTP ${cancelApprove.status}）`)
  const cancelRepair = await waitCancelFinalized(cancelRepairId, 10_000)
  await sqlite.execute('DROP TRIGGER probe_cancel_after_round')
  const cancelUsageAfter = await usageSummary({ runId: cancelFixture.runId, groupBy: 'run' })
  const cancelAssetsAfter = await assetTotal(cancelFixture.projectId)
  const cancelSentAfter = sentUrls.length
  const cancelRepairSettledAt = cancelRepair?.updatedAt
  await sleep(300)
  const cancelRepairLater = (await jreq('GET', `/api/v1/repairs/${cancelRepairId}`)).body?.repair
  const cancelUsageLater = await usageSummary({ runId: cancelFixture.runId, groupBy: 'run' })
  const cancelAssetsLater = await assetTotal(cancelFixture.projectId)
  check(cancelRepair?.status === 'cancelled' && cancelRepairLater?.status === 'cancelled' && cancelRepair?.attemptCount === 1 && approx(cancelRepair?.totalCost, 2.2, 1e-6), `取消未被覆盖成 completed 且停在已执行轮次（status=${String(cancelRepair?.status)}/${String(cancelRepairLater?.status)}，attemptCount=${String(cancelRepair?.attemptCount)}，totalCost=${String(cancelRepair?.totalCost)}）`)
  check(typeof cancelRepair?.stopReason === 'string' && cancelRepair.stopReason.includes('已被取消，后续轮次未执行') && cancelRepair.stopReason.includes('本轮未重跑合成与下游步骤，成片产物未随之更新，需要成片版本请走合成输入返修'), `取消终态文案说明后续轮次未执行（实际 ${String(cancelRepair?.stopReason)}）`)
  check(usageRows(cancelUsageAfter) === usageRows(cancelUsageBefore) + 2 && approx(cancelUsageAfter.totals.cost, 3.4, 1e-6) && cancelAssetsAfter === cancelAssetsBefore + 1 && cancelSentAfter - cancelSentBefore === 1 && usageRows(cancelUsageLater) === usageRows(cancelUsageAfter) && approx(cancelUsageLater.totals.cost, cancelUsageAfter.totals.cost, 1e-6) && cancelAssetsLater === cancelAssetsAfter && sentUrls.length === cancelSentAfter && cancelRepairLater?.updatedAt === cancelRepairSettledAt, `取消后后续轮次零新增用量/活资产/请求（用量新增 ${usageRows(cancelUsageAfter) - usageRows(cancelUsageBefore)} 行，活资产 ${cancelAssetsBefore}→${cancelAssetsAfter}→${cancelAssetsLater} 且旧稿保留，请求新增 ${cancelSentAfter - cancelSentBefore} 次）`)

  // ── 场景 D：并发槽占满导致启动延后，修复环持续轮询并在释放后正常收敛 ──────────
  stubQueue.push({ content: '并发满夹具初稿', promptTokens: 80, completionTokens: 40 })
  const deferredFixture = await createFixture('护栏探针·并发满延后', TEMPLATE_SIMPLE_KEY)
  check(deferredFixture.detail?.run?.status === 'completed', `并发满夹具初始运行完成（实际 ${String(deferredFixture.detail?.run?.status)}）`)
  const deferredPropose = await jreq('POST', `/api/v1/runs/${deferredFixture.runId}/repair`, { episodeIdx: 0 })
  const deferredRepairId = deferredPropose.body?.repairId
  const deferredDims = Array.isArray(deferredPropose.body?.proposal?.issues) ? deferredPropose.body.proposal.issues.map((i: any) => i.dimension) : []
  check(deferredPropose.status === 202 && typeof deferredRepairId === 'string' && deferredDims.includes('citation'), `并发满夹具提案成功（HTTP ${deferredPropose.status}，维度 ${deferredDims.join(',') || '无'}）`)
  const concRes = await jreq('PUT', '/api/v1/settings/concurrency', { max: 1 })
  check(concRes.status === 200, `并发上限设为 1 成功（HTTP ${concRes.status}）`)
  const hold = armHold()
  stubQueue.push({ content: '占槽响应', promptTokens: 10, completionTokens: 5 })
  const holdFixture = await createFixture('护栏探针·占槽运行', TEMPLATE_SIMPLE_KEY, false)
  const enteredOk = await Promise.race([hold.entered.then(() => true), sleep(5_000).then(() => false)])
  check(enteredOk && typeof holdFixture.runId === 'number', `占槽运行的模型请求已发出并挂起（entered=${String(enteredOk)}）`)
  let deferredRepair: any = null
  let repairDuringHold: any = null
  const executorLogs: Array<Record<string, any>> = []
  const originalConsoleLog = console.log
  console.log = ((...args: unknown[]) => {
    if (typeof args[0] === 'string') {
      try {
        const parsed = JSON.parse(args[0]) as Record<string, any>
        if (parsed?.scope === 'repair-executor') executorLogs.push(parsed)
      } catch {}
    }
    originalConsoleLog(...args)
  }) as typeof console.log
  try {
    const deferredApprove = await jreq('POST', `/api/v1/repairs/${deferredRepairId}/approve`, {})
    check(deferredApprove.status === 200, `并发满夹具批准成功（HTTP ${deferredApprove.status}）`)
    await sleep(6_200)
    repairDuringHold = (await jreq('GET', `/api/v1/repairs/${deferredRepairId}`)).body?.repair
    check(repairDuringHold?.status === 'running' && (repairDuringHold?.attemptCount ?? 0) === 0 && typeof repairDuringHold?.stopReason !== 'string', `并发槽持续占满超过旧启动观察窗口时修复仍按延后轮询且未写失败（status=${String(repairDuringHold?.status)}，attemptCount=${String(repairDuringHold?.attemptCount)}，stopReason=${String(repairDuringHold?.stopReason)}）`)
    stubQueue.push({ content: '并发满修复稿一', promptTokens: 120, completionTokens: 100 }, { content: '并发满修复稿二', promptTokens: 50, completionTokens: 25 })
    hold.release()
    await jreq('PUT', '/api/v1/settings/concurrency', { max: 3 })
    deferredRepair = await waitRepairSettled(deferredRepairId, 30_000)
  } finally {
    console.log = originalConsoleLog
    hold.release()
    await jreq('PUT', '/api/v1/settings/concurrency', { max: 3 })
    await jreq('POST', `/api/v1/runs/${holdFixture.runId}/cancel`)
  }
  const deferredLog = executorLogs.find((line) => line?.msg === 'executeTargetedRerun: rerun deferred by scheduler' && line?.extra?.startState === 'deferred' && line?.extra?.sourceRunId === deferredFixture.runId)
  check(Boolean(deferredLog), `并发满夹具的调度延后透传在等待期被真实记录（日志 startState=${String(deferredLog?.extra?.startState)}，sourceRunId=${String(deferredLog?.extra?.sourceRunId)}）`)
  check(deferredRepair?.status === 'completed' && deferredRepair?.attemptCount === 2 && approx(deferredRepair?.totalCost, 2.95, 1e-6) && typeof deferredRepair?.stopReason === 'string' && deferredRepair.stopReason.includes('连续 2 次提升不足 5 分') && !deferredRepair.stopReason.includes('启动重跑失败') && !deferredRepair.stopReason.includes('未开始执行'), `占槽释放后延后运行正常收敛为平台期终止且不报启动失败（status=${String(deferredRepair?.status)}，attemptCount=${String(deferredRepair?.attemptCount)}，totalCost=${String(deferredRepair?.totalCost)}，stopReason=${String(deferredRepair?.stopReason)}）`)

  // ── 场景 E：启动入口抛错按拒绝语义立即收口，四项零新增 ────────────────────────
  stubQueue.push({ content: '启动异常夹具初稿', promptTokens: 80, completionTokens: 40 })
  const exceptionFixture = await createFixture('护栏探针·启动异常', TEMPLATE_SIMPLE_KEY)
  check(exceptionFixture.detail?.run?.status === 'completed', `启动异常夹具初始运行完成（实际 ${String(exceptionFixture.detail?.run?.status)}）`)
  const exceptionPropose = await jreq('POST', `/api/v1/runs/${exceptionFixture.runId}/repair`, { episodeIdx: 0 })
  const exceptionRepairId = exceptionPropose.body?.repairId
  const exceptionDims = Array.isArray(exceptionPropose.body?.proposal?.issues) ? exceptionPropose.body.proposal.issues.map((i: any) => i.dimension) : []
  check(exceptionPropose.status === 202 && typeof exceptionRepairId === 'string' && exceptionDims.includes('citation'), `启动异常夹具提案成功（HTTP ${exceptionPropose.status}，维度 ${exceptionDims.join(',') || '无'}）`)
  const exceptionUsageBefore = await usageSummary({ runId: exceptionFixture.runId, groupBy: 'run' })
  const exceptionAssetsBefore = await assetTotal(exceptionFixture.projectId)
  const exceptionSentBefore = sentUrls.length
  const { engine } = await import('../src/pipeline/engine')
  const originalStartRun = engine.startRun.bind(engine)
  let exceptionRepair: any = null
  const exceptionStartedAt = Date.now()
  try {
    engine.startRun = (() => {
      throw new Error('probe startup failure')
    }) as typeof engine.startRun
    const exceptionApprove = await jreq('POST', `/api/v1/repairs/${exceptionRepairId}/approve`, {})
    check(exceptionApprove.status === 200, `启动异常夹具批准成功（HTTP ${exceptionApprove.status}）`)
    exceptionRepair = await waitRepairSettled(exceptionRepairId, 10_000)
  } finally {
    engine.startRun = originalStartRun
  }
  const exceptionElapsed = Date.now() - exceptionStartedAt
  const exceptionUsageAfter = await usageSummary({ runId: exceptionFixture.runId, groupBy: 'run' })
  const exceptionAssetsAfter = await assetTotal(exceptionFixture.projectId)
  check(exceptionRepair?.status === 'completed' && exceptionRepair?.attemptCount === 0 && exceptionRepair?.totalCost === 0 && exceptionRepair?.scoreAfter === null, `启动异常走拒绝语义不计数不累计费用（status=${String(exceptionRepair?.status)}，attemptCount=${String(exceptionRepair?.attemptCount)}，totalCost=${String(exceptionRepair?.totalCost)}，scoreAfter=${String(exceptionRepair?.scoreAfter)}）`)
  check(typeof exceptionRepair?.stopReason === 'string' && exceptionRepair.stopReason.includes('启动重跑失败') && exceptionRepair.stopReason.includes('probe startup failure') && !exceptionRepair.stopReason.includes('未开始执行') && exceptionRepair.stopReason.includes('本轮未重跑合成与下游步骤，成片产物未随之更新，需要成片版本请走合成输入返修'), `启动异常终态可读且指名启动入口异常（实际 ${String(exceptionRepair?.stopReason)}）`)
  check(exceptionElapsed < 5_000, `启动异常在远小于执行上界的耗时内返回（耗时 ${exceptionElapsed} 毫秒）`)
  check(usageRows(exceptionUsageAfter) === usageRows(exceptionUsageBefore) && approx(exceptionUsageAfter.totals.cost, exceptionUsageBefore.totals.cost, 1e-6) && exceptionAssetsAfter === exceptionAssetsBefore && sentUrls.length === exceptionSentBefore, `启动异常不新增用量/活资产/请求（用量 ${usageRows(exceptionUsageBefore)}→${usageRows(exceptionUsageAfter)} 行，活资产 ${exceptionAssetsBefore}→${exceptionAssetsAfter}，请求新增 ${sentUrls.length - exceptionSentBefore} 次）`)
  await jreq('POST', `/api/v1/runs/${exceptionFixture.runId}/cancel`)

  // ── 场景 F：运行已被别链占用（幂等吸收）时本轮不归属旁路用量与完成判定 ─────────
  stubQueue.push({ content: '别链占用夹具初稿', promptTokens: 80, completionTokens: 40 })
  const runningFixture = await createFixture('护栏探针·别链占用', TEMPLATE_SIMPLE_KEY)
  check(runningFixture.detail?.run?.status === 'completed', `别链占用夹具初始运行完成（实际 ${String(runningFixture.detail?.run?.status)}）`)
  const runningPropose = await jreq('POST', `/api/v1/runs/${runningFixture.runId}/repair`, { episodeIdx: 0 })
  const runningRepairId = runningPropose.body?.repairId
  const runningDims = Array.isArray(runningPropose.body?.proposal?.issues) ? runningPropose.body.proposal.issues.map((i: any) => i.dimension) : []
  check(runningPropose.status === 202 && typeof runningRepairId === 'string' && runningDims.includes('citation'), `别链占用夹具提案成功（HTTP ${runningPropose.status}，维度 ${runningDims.join(',') || '无'}）`)
  const runningUsageBefore = await usageSummary({ runId: runningFixture.runId, groupBy: 'run' })
  const runningSentBefore = sentUrls.length
  const originalStartRunForRunning = engine.startRun.bind(engine)
  let bypassTriggered = false
  let runningRepair: any = null
  try {
    engine.startRun = ((runId: number) => {
      if (runId !== runningFixture.runId) return originalStartRunForRunning(runId)
      bypassTriggered = true
      void (async () => {
        await sleep(150)
        await recordUsage({
          projectId: runningFixture.projectId,
          runId: runningFixture.runId,
          kind: 'llm',
          provider: 'probe-bypass',
          model: '旁路恢复链',
          quantity: 1,
          unit: 'image',
          unitPrice: 7.5,
        })
        await sqlite.execute({
          sql: "UPDATE pipeline_runs SET status = 'completed', completed_at = ? WHERE id = ?",
          args: [Date.now(), runId],
        })
      })()
      return 'running' as const
    }) as typeof engine.startRun
    const runningApprove = await jreq('POST', `/api/v1/repairs/${runningRepairId}/approve`, {})
    check(runningApprove.status === 200, `别链占用夹具批准成功（HTTP ${runningApprove.status}）`)
    runningRepair = await waitRepairSettled(runningRepairId, 10_000)
  } finally {
    engine.startRun = originalStartRunForRunning
  }
  const runningUsageAfter = await usageSummary({ runId: runningFixture.runId, groupBy: 'run' })
  const runningAddedRows = usageRows(runningUsageAfter) - usageRows(runningUsageBefore)
  const runningAddedCost = runningUsageAfter.totals.cost - runningUsageBefore.totals.cost
  check(bypassTriggered && runningAddedRows === 1 && approx(runningAddedCost, 7.5, 1e-6), `别链占用夹具中旁路链写入可区分用量并推完成运行（触发=${String(bypassTriggered)}，新增 ${runningAddedRows} 行 / ${runningAddedCost} 元）`)
  check(runningRepair?.status === 'completed' && runningRepair?.attemptCount === 0 && runningRepair?.totalCost === 0 && runningRepair?.scoreAfter === null, `别链已占用的运行按未下发拒绝且不累计尝试次数/费用/修复后分数（status=${String(runningRepair?.status)}，attemptCount=${String(runningRepair?.attemptCount)}，totalCost=${String(runningRepair?.totalCost)}，scoreAfter=${String(runningRepair?.scoreAfter)}）`)
  check(typeof runningRepair?.stopReason === 'string' && runningRepair.stopReason.includes('该运行正被其他恢复链执行') && runningRepair.stopReason.includes('本轮不计入尝试次数、累计费用与修复后分数') && runningRepair.stopReason.includes('本轮未重跑合成与下游步骤，成片产物未随之更新，需要成片版本请走合成输入返修') && !runningRepair.stopReason.includes('启动重跑失败'), `别链占用终态可读并写明该运行正被其他恢复链执行且不记为启动失败（实际 ${String(runningRepair?.stopReason)}）`)
  check(sentUrls.length === runningSentBefore, `别链占用下本环未下发模型请求（请求新增 ${sentUrls.length - runningSentBefore} 次）`)
  await jreq('POST', `/api/v1/runs/${runningFixture.runId}/cancel`)

  const violations = sentUrls.filter((u) => !u.startsWith(STUB_BASE_URL))
  check(violations.length === 0 && sentUrls.length === 13, `全部模型请求命中环回桩：${sentUrls.length} 次调用、白名单外 ${violations.length} 次（${violations.join(',') || '无'}）`)
}

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-repair-guards')
  const checker = makeChecker(log)
  await runSections({
    log,
    title: 'repair-guards',
    checker,
    sections: ['behavior'],
    runners: { behavior: () => runBehavior(checker) },
    cleanup: () => {
      if (holdRelease) holdRelease()
      if (originalFetch) globalThis.fetch = originalFetch
      cleanup()
    },
  })
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
