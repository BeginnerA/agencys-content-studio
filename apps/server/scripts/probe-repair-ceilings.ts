/**
 * 修复执行计费与停止上限行为探针——手动执行：
 *   cd apps/server && npx tsx scripts/probe-repair-ceilings.ts
 *
 * 判据：
 *   ① 费用上限先响：单轮真实成本 5.5 元时第二轮累计 11 元先触 10 元上限，attemptCount=2、
 *      totalCost=11 与新增用量成本一致；终止后不再产生新增用量行、新增资产或模型请求。
 *   ② 重试上限先响：初始未计价、批准前才写入定价，每轮新增已计价用量推动分数逐轮上升（0→20→26.67→30），
 *      未触 10 元上限也不满足平台期，按最大重试次数 3 次终止；费用上限与平台期原因均不得越线出现。
 *      所有 completed 终态的结果文案都声明未重跑合成与下游步骤、成片未更新；重跑替换的旧产物保留可读，
 *      新产物追加为新增资产且不写回收站标记。
 *   ③ 拒绝轮次不计数不得空转：缺少补价能力时有限步内落到 completed，attemptCount/totalCost/scoreAfter
 *      不改写，不产生新增用量行、新增资产或模型请求，且观测窗口内状态不再变化。
 *
 * 夹具全部经 HTTP 端点与服务出口创建/读取（模板、项目、运行、修复、设置、资产列表、用量汇总），
 * 不直接插入数据库行；临时库与临时工作区由 isolatedEnv 隔离，全部模型请求由本进程环回桩响应。
 */
import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, REPO_ROOT, runSections, type Checker } from './probe-lib'

const { cleanup } = isolatedEnv('repair-ceilings')
cpSync(join(REPO_ROOT, 'workspace', 'templates'), join(process.env.CSTUDIO_WORKSPACE!, 'templates'), { recursive: true })

const STUB_BASE_URL = 'http://127.0.0.1:9/acs-repair-ceilings'
const STUB_KEY = 'sk-probe-repair-ceilings-not-a-real-key'

process.env.AGENT_LLM_BASE_URL = STUB_BASE_URL
process.env.AGENT_LLM_API_KEY = STUB_KEY

const TEMPLATE_COST_KEY = 'probe-ceilings-cost-only'
const TEMPLATE_COST_YAML = [`key: ${TEMPLATE_COST_KEY}`, 'name: 探针费用拒绝上限', 'steps:', '  - key: draft', '    action: ai_text', '    title: 草稿生成', '    inputs: {}', '    params:', '      prompt_inline: 生成一段简短草稿', '      output_purpose: text', '      name_tpl: "draft-cost.txt"'].join('\n')

const TEMPLATE_CITATION_KEY = 'probe-ceilings-citation'
const TEMPLATE_CITATION_YAML = [`key: ${TEMPLATE_CITATION_KEY}`, 'name: 探针计费与重试上限', 'steps:', '  - key: seed', '    action: literal', '    title: 种子文本', '    inputs: {}', '    params:', '      payload: 种子文本内容', '      output_purpose: text', '      name_tpl: "seed.txt"', '  - key: draft', '    action: ai_text', '    title: 草稿生成', '    after: [seed]', '    inputs:', '      seed_text: steps.seed.asset', '    params:', '      prompt_inline: 基于输入生成简短草稿', '      output_purpose: text', '      name_tpl: "draft.txt"'].join('\n')

interface StubReply {
  content: string
  promptTokens: number
  completionTokens: number
}

const stubQueue: StubReply[] = []
const sentUrls: string[] = []
let originalFetch: typeof fetch | undefined

function installStubFetch(): void {
  originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    sentUrls.push(url)
    const active = stubQueue.shift() ?? { content: '兜底响应', promptTokens: 1, completionTokens: 1 }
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

const round6 = (value: number): number => Math.round(value * 1e6) / 1e6
const usageRows = (summary: { items: Array<{ count: number }> }): number => summary.items.reduce((sum, item) => sum + item.count, 0)
const approx = (actual: unknown, expected: number, eps = 0.01): boolean => typeof actual === 'number' && Math.abs(actual - expected) <= eps

async function runBehavior(checker: Checker): Promise<void> {
  const check = checker.check
  installStubFetch()

  const { initDb } = await import('../src/db')
  await initDb()
  const { bootstrapActions } = await import('../src/bootstrap-actions')
  bootstrapActions()
  const { app } = await import('../src/app')
  const { usageSummary } = await import('../src/services/usage')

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

  const createTemplate = async (key: string, yaml: string): Promise<void> => {
    const res = await jreq('POST', '/api/v1/templates', { key, yaml })
    check(res.status === 201, `模板 ${key} 注册成功（HTTP ${res.status}）`)
  }

  const assetTotal = async (projectId: number): Promise<number> => {
    const res = await jreq('GET', `/api/v1/projects/${projectId}/assets`)
    return Number(res.body?.total ?? -1)
  }

  const stepOutputAsset = (detail: any, stepKey: string): number | null => {
    const step = (detail?.steps ?? []).find((s: any) => s.stepKey === stepKey)
    const out = step?.output
    if (!out) return null
    if (Array.isArray(out.asset_ids) && typeof out.asset_ids[0] === 'number') return out.asset_ids[0]
    if (Array.isArray(out.assetIds) && typeof out.assetIds[0] === 'number') return out.assetIds[0]
    if (typeof out.asset_id === 'number') return out.asset_id
    if (typeof out.assetId === 'number') return out.assetId
    return null
  }

  const setPricing = async (tokensIn: number, tokensOut: number): Promise<void> => {
    const res = await jreq('PUT', '/api/v1/settings/pricing', { llm: { 'env:*': { tokens_in: tokensIn, tokens_out: tokensOut } } })
    check(res.status === 200, `写入全局 LLM 定价（${tokensIn}/${tokensOut}）成功（HTTP ${res.status}）`)
  }

  const createFixture = async (name: string, templateKey: string): Promise<{ projectId: number; runId: number; detail: any }> => {
    const proj = await jreq('POST', '/api/v1/projects', { name, template_key: templateKey })
    const projectId = proj.body?.project?.id
    const runRes = await jreq('POST', `/api/v1/projects/${projectId}/runs`, { template_key: templateKey, input: {} })
    const runId = runRes.body?.run?.id
    const detail = await waitRunCompleted(runId)
    return { projectId, runId, detail }
  }

  const proposeAndApprove = async (runId: number, expectedDimension: string): Promise<{ repairId: string; issueDims: string[] }> => {
    const propose = await jreq('POST', `/api/v1/runs/${runId}/repair`, { episodeIdx: 0 })
    const repairId = propose.body?.repairId
    const issueDims = Array.isArray(propose.body?.proposal?.issues) ? propose.body.proposal.issues.map((i: any) => i.dimension) : []
    check(propose.status === 202 && typeof repairId === 'string' && issueDims.includes(expectedDimension), `提案识别低分维度 ${expectedDimension}（HTTP ${propose.status}，维度 ${issueDims.join(',') || '无'}）`)
    const approve = await jreq('POST', `/api/v1/repairs/${repairId}/approve`, {})
    check(approve.status === 200, `批准修复成功（HTTP ${approve.status}）`)
    return { repairId, issueDims }
  }

  // ── 场景 1：拒绝轮次不计数不得空转 ───────────────────────────────────────────
  await createTemplate(TEMPLATE_COST_KEY, TEMPLATE_COST_YAML)
  stubQueue.push({ content: '费用维度初稿', promptTokens: 10, completionTokens: 5 })
  const rejectFixture = await createFixture('上限探针·拒绝空转', TEMPLATE_COST_KEY)
  check(rejectFixture.detail?.run?.status === 'completed', `拒绝夹具初始运行完成（实际 ${String(rejectFixture.detail?.run?.status)}）`)
  const rejectAssetsBefore = await assetTotal(rejectFixture.projectId)
  const rejectDraftBefore = stepOutputAsset(rejectFixture.detail, 'draft')
  const rejectUsageBefore = await usageSummary({ runId: rejectFixture.runId, groupBy: 'run' })
  const rejectSentBefore = sentUrls.length
  const rejectProposal = await proposeAndApprove(rejectFixture.runId, 'cost')
  const rejectRepair = await waitRepairSettled(rejectProposal.repairId, 10_000)
  const rejectAssetsAfter = await assetTotal(rejectFixture.projectId)
  const rejectUsageAfter = await usageSummary({ runId: rejectFixture.runId, groupBy: 'run' })
  const rejectDetailAfter = await jreq('GET', `/api/v1/runs/${rejectFixture.runId}`)
  const rejectSettledAt = rejectRepair?.updatedAt
  await sleep(300)
  const rejectRepairLater = (await jreq('GET', `/api/v1/repairs/${rejectProposal.repairId}`)).body?.repair
  const rejectUsageLater = await usageSummary({ runId: rejectFixture.runId, groupBy: 'run' })
  const rejectAssetsLater = await assetTotal(rejectFixture.projectId)
  check(rejectRepair?.status === 'completed' && rejectRepair?.attemptCount === 0 && rejectRepair?.totalCost === 0 && rejectRepair?.scoreAfter === null && rejectRepairLater?.status === 'completed' && rejectRepairLater?.updatedAt === rejectSettledAt, `拒绝轮次有限步内落到终态且不再变化（status=${String(rejectRepair?.status)}，attemptCount=${String(rejectRepair?.attemptCount)}，totalCost=${String(rejectRepair?.totalCost)}，scoreAfter=${String(rejectRepair?.scoreAfter)}）`)
  check(typeof rejectRepair?.stopReason === 'string' && rejectRepair.stopReason.includes('本轮未重跑合成与下游步骤，成片产物未随之更新，需要成片版本请走合成输入返修'), `拒绝轮次终态文案声明成片未更新（实际 ${String(rejectRepair?.stopReason)}）`)
  check(rejectUsageAfter.totals.cost === 0 && usageRows(rejectUsageAfter) === usageRows(rejectUsageBefore) && usageRows(rejectUsageLater) === usageRows(rejectUsageBefore) && rejectAssetsAfter === rejectAssetsBefore && rejectAssetsLater === rejectAssetsBefore && stepOutputAsset(rejectDetailAfter.body, 'draft') === rejectDraftBefore && sentUrls.length === rejectSentBefore, `拒绝轮次零新增用量/资产/模型请求（用量 ${usageRows(rejectUsageLater)} 行、资产 ${rejectAssetsLater}、请求 ${sentUrls.length - rejectSentBefore} 次）`)

  // ── 场景 2：费用上限先于重试上限触发 ─────────────────────────────────────────
  await createTemplate(TEMPLATE_CITATION_KEY, TEMPLATE_CITATION_YAML)
  await setPricing(25000, 25000)
  stubQueue.push({ content: '计费夹具初稿', promptTokens: 80, completionTokens: 40 }, { content: '计费夹具修复稿一', promptTokens: 120, completionTokens: 100 }, { content: '计费夹具修复稿二', promptTokens: 120, completionTokens: 100 })
  const costFixture = await createFixture('上限探针·费用先响', TEMPLATE_CITATION_KEY)
  check(costFixture.detail?.run?.status === 'completed', `费用上限夹具初始运行完成（实际 ${String(costFixture.detail?.run?.status)}）`)
  const costAssetsBefore = await assetTotal(costFixture.projectId)
  const costDraftBefore = stepOutputAsset(costFixture.detail, 'draft')
  const costUsageBefore = await usageSummary({ runId: costFixture.runId, groupBy: 'run' })
  const costSentBefore = sentUrls.length
  const costProposal = await proposeAndApprove(costFixture.runId, 'citation')
  const costRepair = await waitRepairSettled(costProposal.repairId, 30_000)
  const costUsageAfter = await usageSummary({ runId: costFixture.runId, groupBy: 'run' })
  const costAssetsAfter = await assetTotal(costFixture.projectId)
  const costDetailAfter = await jreq('GET', `/api/v1/runs/${costFixture.runId}`)
  const costOldDraftAfter = costDraftBefore === null ? null : await jreq('GET', `/api/v1/assets/${costDraftBefore}`)
  const costSentAfter = sentUrls.length
  const costAddedRows = usageRows(costUsageAfter) - usageRows(costUsageBefore)
  const costAddedCost = round6(costUsageAfter.totals.cost - costUsageBefore.totals.cost)
  const costRepairSettledAt = costRepair?.updatedAt
  await sleep(300)
  const costRepairLater = (await jreq('GET', `/api/v1/repairs/${costProposal.repairId}`)).body?.repair
  const costUsageLater = await usageSummary({ runId: costFixture.runId, groupBy: 'run' })
  const costAssetsLater = await assetTotal(costFixture.projectId)
  check(costRepair?.status === 'completed' && costRepair?.attemptCount === 2 && approx(costRepair?.totalCost, 11.0, 1e-6) && costRepair?.stopReason.includes('累计费用') && costRepair?.stopReason.includes('11.00') && costRepair?.stopReason.includes('上限 10 元') && !costRepair?.stopReason.includes('最大重试次数'), `费用上限先响：第二轮累计 11 元触达 10 元上限并终止（attemptCount=${String(costRepair?.attemptCount)}，totalCost=${String(costRepair?.totalCost)}，stopReason=${String(costRepair?.stopReason)}）`)
  check(typeof costRepair?.stopReason === 'string' && costRepair.stopReason.includes('本轮未重跑合成与下游步骤，成片产物未随之更新，需要成片版本请走合成输入返修'), `费用上限终态文案声明成片未更新（实际 ${String(costRepair?.stopReason)}）`)
  check(costAddedRows === 4 && approx(costAddedCost, 11.0, 1e-6) && approx(costRepair?.totalCost, costAddedCost, 1e-6), `费用累计来自真实新增用量成本 ${costAddedCost} 元（${costAddedRows} 行）并与 totalCost 一致`)
  check(costAssetsAfter === costAssetsBefore + 2 && costDraftBefore !== null && stepOutputAsset(costDetailAfter.body, 'draft') !== costDraftBefore && costOldDraftAfter?.status === 200 && costOldDraftAfter.body?.asset?.deletedAt === null && costSentAfter - costSentBefore === 2 && usageRows(costUsageLater) === usageRows(costUsageAfter) && approx(costUsageLater.totals.cost, costUsageAfter.totals.cost, 1e-6) && costAssetsLater === costAssetsAfter && sentUrls.length === costSentAfter && costRepairLater?.updatedAt === costRepairSettledAt, `费用上限终止后不再新增用量行/活资产/请求，旧稿保留可读且不再打删除标记（活资产 ${costAssetsBefore}→${costAssetsAfter}→${costAssetsLater}，旧稿 #${String(costDraftBefore)} deletedAt=${String(costOldDraftAfter?.body?.asset?.deletedAt)}；用量 ${usageRows(costUsageAfter)}→${usageRows(costUsageLater)} 行，请求 ${costSentAfter - costSentBefore} 次）`)

  // ── 场景 3：重试上限先于费用上限触发（每轮都有提升的对照组） ───────────────────
  const clearPricing = await jreq('PUT', '/api/v1/settings/pricing', {})
  check(clearPricing.status === 200, `清空全局 LLM 定价以构造初始零分运行（HTTP ${clearPricing.status}）`)
  stubQueue.push({ content: '竞速夹具初稿', promptTokens: 80, completionTokens: 40 }, { content: '竞速夹具修复稿一', promptTokens: 120, completionTokens: 100 }, { content: '竞速夹具修复稿二', promptTokens: 120, completionTokens: 100 }, { content: '竞速夹具修复稿三', promptTokens: 120, completionTokens: 100 })
  const retryFixture = await createFixture('上限探针·重试先响', TEMPLATE_CITATION_KEY)
  check(retryFixture.detail?.run?.status === 'completed', `重试上限夹具初始运行完成（实际 ${String(retryFixture.detail?.run?.status)}）`)
  const retryAssetsBefore = await assetTotal(retryFixture.projectId)
  const retryUsageBefore = await usageSummary({ runId: retryFixture.runId, groupBy: 'run' })
  const retrySentBefore = sentUrls.length
  await setPricing(10000, 10000)
  const retryProposal = await proposeAndApprove(retryFixture.runId, 'citation')
  const retryRepair = await waitRepairSettled(retryProposal.repairId, 30_000)
  const retryUsageAfter = await usageSummary({ runId: retryFixture.runId, groupBy: 'run' })
  const retryAssetsAfter = await assetTotal(retryFixture.projectId)
  const retrySentAfter = sentUrls.length
  const retryAddedRows = usageRows(retryUsageAfter) - usageRows(retryUsageBefore)
  const retryAddedCost = round6(retryUsageAfter.totals.cost - retryUsageBefore.totals.cost)
  const retryRepairSettledAt = retryRepair?.updatedAt
  await sleep(300)
  const retryRepairLater = (await jreq('GET', `/api/v1/repairs/${retryProposal.repairId}`)).body?.repair
  const retryUsageLater = await usageSummary({ runId: retryFixture.runId, groupBy: 'run' })
  const retryAssetsLater = await assetTotal(retryFixture.projectId)
  check(retryRepair?.status === 'completed' && retryRepair?.attemptCount === 3 && approx(retryRepair?.totalCost, 6.6, 1e-6) && retryRepair.totalCost < 10 && retryRepair?.stopReason.includes('最大重试次数') && retryRepair?.stopReason.includes('3 次') && !retryRepair?.stopReason.includes('累计费用') && !retryRepair?.stopReason.includes('提升不足'), `重试上限先响：三轮累计 6.6 元未触费用上限且重试原因未被其他闸越线（attemptCount=${String(retryRepair?.attemptCount)}，totalCost=${String(retryRepair?.totalCost)}，stopReason=${String(retryRepair?.stopReason)}）`)
  check(retryRepair?.scoreBefore === 0 && approx(retryRepair?.scoreAfter, 30, 0.01), `重试上限对照组每轮均有提升且不被平台期提前截断（scoreBefore=${String(retryRepair?.scoreBefore)}，scoreAfter=${String(retryRepair?.scoreAfter)}）`)
  check(typeof retryRepair?.stopReason === 'string' && retryRepair.stopReason.includes('本轮未重跑合成与下游步骤，成片产物未随之更新，需要成片版本请走合成输入返修'), `重试上限终态文案声明成片未更新（实际 ${String(retryRepair?.stopReason)}）`)
  check(retryAddedRows === 6 && approx(retryAddedCost, 6.6, 1e-6) && approx(retryRepair?.totalCost, retryAddedCost, 1e-6), `重试夹具累计费用来自真实新增用量成本 ${retryAddedCost} 元（${retryAddedRows} 行）并与 totalCost 一致`)
  check(retryAssetsAfter === retryAssetsBefore + 3 && retrySentAfter - retrySentBefore === 3 && usageRows(retryUsageLater) === usageRows(retryUsageAfter) && approx(retryUsageLater.totals.cost, retryUsageAfter.totals.cost, 1e-6) && retryAssetsLater === retryAssetsAfter && retryRepairLater?.updatedAt === retryRepairSettledAt, `重试上限终止后无越线新增且旧稿保留不删（活资产 ${retryAssetsBefore}→${retryAssetsAfter}→${retryAssetsLater}；用量 ${usageRows(retryUsageAfter)}→${usageRows(retryUsageLater)} 行，请求 ${retrySentAfter - retrySentBefore} 次）`)

  const violations = sentUrls.filter((u) => !u.startsWith(STUB_BASE_URL))
  check(violations.length === 0 && sentUrls.length === rejectSentBefore + 1 + 2 + 1 + 3, `全部模型请求命中环回桩：${sentUrls.length} 次调用、白名单外 ${violations.length} 次（${violations.join(',') || '无'}）`)
}

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-repair-ceilings')
  const checker = makeChecker(log)
  await runSections({
    log,
    title: 'repair-ceilings',
    checker,
    sections: ['behavior'],
    runners: { behavior: () => runBehavior(checker) },
    cleanup: () => {
      if (originalFetch) globalThis.fetch = originalFetch
      cleanup()
    },
  })
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
