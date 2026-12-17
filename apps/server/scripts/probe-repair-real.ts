/**
 * 修复执行真实行为探针——手动执行：
 *   cd apps/server && npx tsx scripts/probe-repair-real.ts
 *
 * 判据：
 *   ① 能力接不上时响亮拒绝：只有已计价用量可修而缺少定向补价能力时，修复终止为 completed 并写明
 *      无法定向重跑与缺少的能力；attemptCount、totalCost 保持 0，scoreAfter 保持为空，源运行不产生
 *      新资产/新用量/新步骤执行。
 *   ② 成本真记：可定位的引文低分维度经同 run 定向重跑后，每轮费用等于该轮新增用量记录的真实成本之和，
 *      不等于固定常数；轮次与尝试次数来自真实重执行，终态写回修复后分数。
 *   ③ 零外发：全部模型请求由本进程桩响应，且地址必须落在环回桩前缀内。
 *   ④ 旧草稿在定向重跑后保留可读且回收站无新增，步骤输出指针唯一指向新产物。
 *
 * 夹具全部经 HTTP 端点与服务出口创建/读取（模板、项目、运行、修复、设置、资产列表、用量汇总），
 * 不直接插入数据库行；临时库与临时工作区由 isolatedEnv 隔离，不触碰真实库。
 */
import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, REPO_ROOT, runSections, type Checker } from './probe-lib'

const { cleanup } = isolatedEnv('repair-real')
cpSync(join(REPO_ROOT, 'workspace', 'templates'), join(process.env.CSTUDIO_WORKSPACE!, 'templates'), {
  recursive: true,
})

const STUB_BASE_URL = 'http://127.0.0.1:9/acs-repair-real'
const STUB_KEY = 'sk-probe-repair-real-not-a-real-key'

process.env.AGENT_LLM_BASE_URL = STUB_BASE_URL
process.env.AGENT_LLM_API_KEY = STUB_KEY

const TEMPLATE_A_KEY = 'probe-repair-cost-only'
const TEMPLATE_A_YAML = [`key: ${TEMPLATE_A_KEY}`, 'name: 探针费用维度修复', 'steps:', '  - key: draft', '    action: ai_text', '    title: 草稿生成', '    inputs: {}', '    params:', '      prompt_inline: 生成一段简短草稿', '      output_purpose: text', '      name_tpl: "draft-a.txt"'].join('\n')

const TEMPLATE_B_KEY = 'probe-repair-citation'
const TEMPLATE_B_YAML = [`key: ${TEMPLATE_B_KEY}`, 'name: 探针引文维度修复', 'steps:', '  - key: seed', '    action: literal', '    title: 种子文本', '    inputs: {}', '    params:', '      payload: 种子文本内容', '      output_purpose: text', '      name_tpl: "seed.txt"', '  - key: draft', '    action: ai_text', '    title: 草稿生成', '    after: [seed]', '    inputs:', '      seed_text: steps.seed.asset', '    params:', '      prompt_inline: 基于输入生成简短草稿', '      output_purpose: text', '      name_tpl: "draft.txt"'].join('\n')

interface StubReply {
  content: string
  promptTokens: number
  completionTokens: number
}

const stubQueue: StubReply[] = [
  { content: '费用维度初稿', promptTokens: 10, completionTokens: 5 },
  { content: '引文维度初稿', promptTokens: 80, completionTokens: 40 },
  { content: '引文维度修复稿一', promptTokens: 120, completionTokens: 100 },
  { content: '引文维度修复稿二', promptTokens: 50, completionTokens: 25 },
]

const sentUrls: string[] = []
let originalFetch: typeof fetch | undefined

function installStubFetch(): void {
  originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    sentUrls.push(url)
    const active = stubQueue.shift() ?? {
      content: '兜底响应',
      promptTokens: 1,
      completionTokens: 1,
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
  const { createLogger } = await import('../src/logger')
  const { usageSummary } = await import('../src/services/usage')
  const log = createLogger('probe-repair-real')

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
      if (status === 'completed' || status === 'failed' || status === 'cancelled') {
        return got.body?.repair
      }
      if (Date.now() >= deadline) return got.body?.repair
      await sleep(25)
    }
  }

  const createTemplate = async (key: string, yaml: string): Promise<void> => {
    const res = await jreq('POST', '/api/v1/templates', { key, yaml })
    check(res.status === 201, `模板 ${key} 注册成功（HTTP ${res.status}）`)
  }

  const createProjectAndRun = async (projectName: string, templateKey: string): Promise<{ projectId: number; runId: number; detail: any }> => {
    const proj = await jreq('POST', '/api/v1/projects', {
      name: projectName,
      template_key: templateKey,
    })
    const projectId = proj.body?.project?.id
    const runRes = await jreq('POST', `/api/v1/projects/${projectId}/runs`, {
      template_key: templateKey,
      input: {},
    })
    const runId = runRes.body?.run?.id
    const detail = await waitRunCompleted(runId)
    return { projectId, runId, detail }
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

  // ── 夹具 A：费用维度只有已落库未计价用量，缺少补价能力 → 响亮拒绝 ─────────────
  await createTemplate(TEMPLATE_A_KEY, TEMPLATE_A_YAML)
  const fixtureA = await createProjectAndRun('修复探针·费用拒绝', TEMPLATE_A_KEY)
  check(fixtureA.detail?.run?.status === 'completed', `夹具 A 初始运行完成（实际 ${String(fixtureA.detail?.run?.status)}）`)
  const assetsBeforeA = await assetTotal(fixtureA.projectId)
  const draftBeforeA = stepOutputAsset(fixtureA.detail, 'draft')
  const usageBeforeA = await usageSummary({ runId: fixtureA.runId, groupBy: 'run' })

  const proposeA = await jreq('POST', `/api/v1/runs/${fixtureA.runId}/repair`, { episodeIdx: 0 })
  const repairIdA = proposeA.body?.repairId
  const issuesA = Array.isArray(proposeA.body?.proposal?.issues) ? proposeA.body.proposal.issues.map((i: any) => i.dimension) : []
  check(proposeA.status === 202 && typeof repairIdA === 'string' && issuesA.includes('cost'), `夹具 A 提案识别费用低分维度（HTTP ${proposeA.status}，维度 ${issuesA.join(',') || '无'}）`)
  const approveA = await jreq('POST', `/api/v1/repairs/${repairIdA}/approve`, {})
  check(approveA.status === 200, `夹具 A 批准成功（HTTP ${approveA.status}）`)
  const repairA = await waitRepairSettled(repairIdA)
  check(repairA?.status === 'completed' && repairA?.attemptCount === 0 && repairA?.totalCost === 0 && repairA?.scoreAfter === null, `夹具 A 拒绝后 completed 且 attemptCount=${String(repairA?.attemptCount)}/totalCost=${String(repairA?.totalCost)}/scoreAfter=${String(repairA?.scoreAfter)} 均未动`)
  check(typeof repairA?.stopReason === 'string' && /无法定向重跑/.test(repairA.stopReason) && /缺少/.test(repairA.stopReason) && /0 次/.test(repairA.stopReason) && /0 元/.test(repairA.stopReason) && !/模拟/.test(repairA.stopReason), `夹具 A 终止原因可回读且说明缺少能力与保持不变的计数（实际 ${String(repairA?.stopReason)}）`)
  const assetsAfterA = await assetTotal(fixtureA.projectId)
  const detailAfterA = await jreq('GET', `/api/v1/runs/${fixtureA.runId}`)
  const usageAfterA = await usageSummary({ runId: fixtureA.runId, groupBy: 'run' })
  check(assetsAfterA === assetsBeforeA && stepOutputAsset(detailAfterA.body, 'draft') === draftBeforeA && usageRows(usageAfterA) === usageRows(usageBeforeA) && usageAfterA.totals.cost === 0 && usageAfterA.totals.unpriced === usageBeforeA.totals.unpriced, `夹具 A 未发生真实重执行：资产 ${assetsAfterA}、步骤产物 ${String(stepOutputAsset(detailAfterA.body, 'draft'))}、用量 ${usageRows(usageAfterA)} 行/费用 ${usageAfterA.totals.cost} 元均不变`)

  // ── 夹具 B：引文维度可定位到草稿步骤 → 同 run 真实定向重跑 → 成本真实聚合 ─────
  const pricingRes = await jreq('PUT', '/api/v1/settings/pricing', {
    llm: { 'env:*': { tokens_in: 10000, tokens_out: 10000 } },
  })
  check(pricingRes.status === 200, `写入全局 LLM 定价成功（HTTP ${pricingRes.status}）`)

  await createTemplate(TEMPLATE_B_KEY, TEMPLATE_B_YAML)
  const fixtureB = await createProjectAndRun('修复探针·引文真跑', TEMPLATE_B_KEY)
  check(fixtureB.detail?.run?.status === 'completed', `夹具 B 初始运行完成（实际 ${String(fixtureB.detail?.run?.status)}）`)
  const assetsBeforeB = await assetTotal(fixtureB.projectId)
  const draftBeforeB = stepOutputAsset(fixtureB.detail, 'draft')
  const seedBeforeB = stepOutputAsset(fixtureB.detail, 'seed')
  const usageBeforeB = await usageSummary({ runId: fixtureB.runId, groupBy: 'run' })
  check(usageRows(usageBeforeB) === 2 && approx(usageBeforeB.totals.cost, 1.2), `夹具 B 初始用量为 2 行、真实成本 1.2 元（实际 ${usageRows(usageBeforeB)} 行 / ${usageBeforeB.totals.cost} 元）`)

  const proposeB = await jreq('POST', `/api/v1/runs/${fixtureB.runId}/repair`, { episodeIdx: 0 })
  const repairIdB = proposeB.body?.repairId
  const issuesB = Array.isArray(proposeB.body?.proposal?.issues) ? proposeB.body.proposal.issues.map((i: any) => i.dimension) : []
  check(proposeB.status === 202 && typeof repairIdB === 'string' && issuesB.includes('citation'), `夹具 B 提案识别引文低分维度（HTTP ${proposeB.status}，维度 ${issuesB.join(',') || '无'}）`)
  const approveB = await jreq('POST', `/api/v1/repairs/${repairIdB}/approve`, {})
  check(approveB.status === 200, `夹具 B 批准成功（HTTP ${approveB.status}）`)
  const repairB = await waitRepairSettled(repairIdB)

  const usageAfterB = await usageSummary({ runId: fixtureB.runId, groupBy: 'run' })
  const assetsAfterB = await assetTotal(fixtureB.projectId)
  const detailAfterB = await jreq('GET', `/api/v1/runs/${fixtureB.runId}`)
  const draftAfterB = stepOutputAsset(detailAfterB.body, 'draft')
  const seedAfterB = stepOutputAsset(detailAfterB.body, 'seed')
  const runsB = await jreq('GET', `/api/v1/runs?project_id=${fixtureB.projectId}`)
  const addedCostB = round6(usageAfterB.totals.cost - usageBeforeB.totals.cost)

  check(repairB?.status === 'completed' && repairB?.attemptCount === 2, `夹具 B 连续两轮提升不足 5 分后按平台期提前停止（status=${String(repairB?.status)}，attemptCount=${String(repairB?.attemptCount)}）`)
  check(approx(repairB?.totalCost, 2.95) && repairB?.totalCost !== 0.5 * (repairB?.attemptCount ?? 0), `夹具 B 累计费用来自真实任务成本 ${repairB?.totalCost} 元（非固定常数 0.5×${String(repairB?.attemptCount)}）`)
  check(usageRows(usageAfterB) === 6 && approx(usageAfterB.totals.cost, 4.15) && approx(addedCostB, 2.95) && approx(repairB?.totalCost, addedCostB), `夹具 B 两轮新增用量 4 行、新增成本 ${addedCostB} 元与修复累计费用一致（总计 ${usageRows(usageAfterB)} 行 / ${usageAfterB.totals.cost} 元）`)
  check(approx(repairB?.scoreAfter, 40) && typeof repairB?.scoreBefore === 'number', `夹具 B 修复后分数已落库为真实重评分（scoreBefore=${String(repairB?.scoreBefore)}，scoreAfter=${String(repairB?.scoreAfter)}）`)
  check(typeof repairB?.stopReason === 'string' && /提升不足 5 分/.test(repairB.stopReason) && /连续 2 次/.test(repairB.stopReason) && !/最大重试次数/.test(repairB.stopReason), `夹具 B 终止原因写平台期且不越线写重试上限（实际 ${String(repairB?.stopReason)}）`)
  const draftStepAfterB = (detailAfterB.body?.steps ?? []).find((s: any) => s.stepKey === 'draft')
  const draftOutputIds = Array.isArray(draftStepAfterB?.output?.asset_ids) ? draftStepAfterB.output.asset_ids : []
  const trashResB = await jreq('GET', `/api/v1/projects/${fixtureB.projectId}/assets?trash=1`)
  const liveListB = await jreq('GET', `/api/v1/projects/${fixtureB.projectId}/assets`)
  const trashIdsB = (trashResB.body?.items ?? []).map((a: any) => a.id)
  const liveIdsB = (liveListB.body?.items ?? []).map((a: any) => a.id)
  const oldDraftAfterB = draftBeforeB === null ? null : await jreq('GET', `/api/v1/assets/${draftBeforeB}`)
  check(assetsAfterB === assetsBeforeB + 2 && draftAfterB !== null && draftAfterB !== draftBeforeB && seedAfterB === seedBeforeB && oldDraftAfterB?.status === 200 && oldDraftAfterB.body?.asset?.deletedAt === null, `夹具 B 两轮重跑仅草稿步骤产出新指针且旧草稿保留未被软删（活资产 ${assetsBeforeB}→${assetsAfterB}，草稿产物 ${String(draftBeforeB)}→${String(draftAfterB)}，旧稿 deletedAt=${String(oldDraftAfterB?.body?.asset?.deletedAt)}，种子产物保持 ${String(seedAfterB)}）`)
  check(draftOutputIds.length === 1 && draftOutputIds[0] === draftAfterB && !trashIdsB.includes(draftBeforeB) && liveIdsB.includes(draftAfterB) && liveIdsB.includes(draftBeforeB as number), `夹具 B 步骤输出指针唯一指向新产物且历史草稿仍在活列表（输出指针 [${draftOutputIds.join(',')}]，回收站 ${trashIdsB.length} 条不含旧稿 ${String(draftBeforeB)}，活列表含旧稿与新稿 ${String(draftAfterB)}）`)
  const seedStepAfterB = (detailAfterB.body?.steps ?? []).find((s: any) => s.stepKey === 'seed')
  check(seedStepAfterB?.status === 'succeeded' && typeof repairB?.stopReason === 'string' && repairB.stopReason.includes('本轮未重跑合成与下游步骤，成片产物未随之更新，需要成片版本请走合成输入返修'), `夹具 B 目标步骤外保持 succeeded 且结果文案声明成片未更新（seed=${String(seedStepAfterB?.status)}，stopReason=${String(repairB?.stopReason)}）`)
  check(Array.isArray(runsB.body?.items) && runsB.body.items.length === 1 && runsB.body.items[0]?.id === fixtureB.runId, `夹具 B 定向重跑落在同一运行且未派生新运行（项目运行数 ${String(runsB.body?.items?.length)}）`)

  const violations = sentUrls.filter((u) => !u.startsWith(STUB_BASE_URL))
  check(sentUrls.length === 4 && violations.length === 0, `全部模型请求命中环回桩：${sentUrls.length} 次调用、白名单外 ${violations.length} 次（${violations.join(',') || '无'}）`)
}

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-repair-real')
  const checker = makeChecker(log)
  await runSections({
    log,
    title: 'repair-real',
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
