/**
 * 端点契约测试 — 核验质量门禁的 5 条 REST 端点。
 *
 * 覆盖面：
 *   - POST /runs/:id/quality-gates：触发全阶段核验（合法/非法请求体）
 *   - GET /runs/:id/quality-gates：查询一个 run 的全部门禁
 *   - GET /runs/:id/quality-gates/:stage：查询单阶段门禁 + 问题清单
 *   - POST /quality-gates/issues/:id/exempt：豁免一条阻断级问题
 *   - POST /quality-gates/issues/:id/unexempt：撤销一次豁免
 *   - 全部拒因响应体：error.message 含中文、error.code 非空
 */
import assert from 'node:assert/strict'
import type { Checker } from '../../probe-lib'
import { initDatabase, getSeededRunId } from './bootstrap'
import { test } from './helpers'

/** 把响应体解析为 JSON（Hono Response 的带类型访问器）。 */
async function json(res: Response): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  return res.json()
}

export async function runEndpoints(checker: Checker) {
  await initDatabase()
  const t = (name: string, body: () => void | Promise<void>) => test(checker, name, body)

  const { db } = await import('../../../src/db')
  const { qualityGates, qualityIssues, pipelineRuns, projects, assets } = await import('../../../src/db/schema')
  const { and, eq } = await import('drizzle-orm')
  const { qualityGatesRoutes } = await import('../../../src/routes/quality-gates')
  const { Hono } = await import('hono')

  // 构建测试用 Hono 应用，把质量门禁路由挂载在根路径
  const app = new Hono()
  app.route('/', qualityGatesRoutes)

  const runId = await getSeededRunId()

  // 辅助函数：清空这个 run 的全部 issue 与 gate
  async function cleanupRun() {
    await db.delete(qualityIssues).where(eq(qualityIssues.runId, runId))
    await db.delete(qualityGates).where(eq(qualityGates.runId, runId))
  }

  // ─── POST /runs/:id/quality-gates ─────────────────────────────────────────

  await t('POST /runs/:id/quality-gates: valid request returns 201 with gates array', async () => {
    await cleanupRun()
    const res = await app.request(`/runs/${runId}/quality-gates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episodeIdx: 0 }),
    })
    assert.equal(res.status, 201, `status must be 201, got ${res.status}`)
    const data = await json(res)
    assert.ok(Array.isArray(data.gates), 'response must contain gates array')
    // 门禁只覆盖本 run 有可校验产物的阶段：正文资产令大纲适用、未处理审片问题令台词适用；
    // 本集无台账、无画面、无成片，因此分集 / 分场 / 成片不适用，也不应写出门禁结论。
    assert.deepEqual(
      data.applicableStages,
      ['outline', 'dialogue'],
      `applicableStages must match fixture, got ${JSON.stringify(data.applicableStages)}`,
    )
    assert.deepEqual(
      data.gates.map((g: { stage: string }) => g.stage),
      ['outline', 'dialogue'],
      `gates must match applicable stages, got ${data.gates.map((g: { stage: string }) => g.stage).join(',')}`,
    )
    await cleanupRun()
  })

  await t('POST /runs/:id/quality-gates: each gate has correct shape', async () => {
    await cleanupRun()
    const res = await app.request(`/runs/${runId}/quality-gates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episodeIdx: 0 }),
    })
    const data = await json(res)
    for (const gate of data.gates) {
      assert.equal(gate.runId, runId, 'gate.runId must match')
      assert.equal(gate.episodeIdx, 0, 'gate.episodeIdx must match')
      assert.ok(typeof gate.stage === 'string', 'gate.stage must be a string')
      assert.ok(['pass', 'fail', 'exempt', 'pending'].includes(gate.status), `gate.status=${gate.status} must be valid`)
      assert.ok(typeof gate.blockingCount === 'number', 'gate.blockingCount must be a number')
      assert.ok(typeof gate.warningCount === 'number', 'gate.warningCount must be a number')
    }
    await cleanupRun()
  })

  await t('POST /runs/:id/quality-gates: bad JSON body → 400', async () => {
    const res = await app.request(`/runs/${runId}/quality-gates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'not json',
    })
    assert.equal(res.status, 400, `status must be 400, got ${res.status}`)
    const data = await json(res)
    assert.equal(data.error.code, 'bad_json', 'error code must be bad_json')
  })

  await t('POST /runs/:id/quality-gates: missing episodeIdx → 400', async () => {
    const res = await app.request(`/runs/${runId}/quality-gates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    assert.equal(res.status, 400, `status must be 400, got ${res.status}`)
    const data = await json(res)
    assert.equal(data.error.code, 'bad_episode_idx', 'error code must be bad_episode_idx')
  })

  await t('POST /runs/:id/quality-gates: negative episodeIdx → 400', async () => {
    const res = await app.request(`/runs/${runId}/quality-gates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episodeIdx: -1 }),
    })
    assert.equal(res.status, 400, `status must be 400, got ${res.status}`)
  })

  await t('POST /runs/:id/quality-gates: non-integer episodeIdx → 400', async () => {
    const res = await app.request(`/runs/${runId}/quality-gates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episodeIdx: 1.5 }),
    })
    assert.equal(res.status, 400, `status must be 400, got ${res.status}`)
  })

  // ─── GET /runs/:id/quality-gates ──────────────────────────────────────────

  await t('GET /runs/:id/quality-gates: returns gates after trigger', async () => {
    await cleanupRun()
    // 先触发一次以创建门禁
    await app.request(`/runs/${runId}/quality-gates`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ episodeIdx: 0 }),
    })

    // 然后查询
    const res = await app.request(`/runs/${runId}/quality-gates?episodeIdx=0`)
    assert.equal(res.status, 200, `status must be 200, got ${res.status}`)
    const data = await json(res)
    assert.ok(Array.isArray(data.gates), 'response must contain gates array')
    // 门禁行与适用阶段严格一一对应：不适用阶段不写门禁，漏写或多写都必须失败。
    // 查询接口按 stage 名排序返回，与 POST 的流水线顺序不同，故两侧都排序后再比对集合。
    assert.deepEqual(
      data.gates.map((g: { stage: string }) => g.stage).sort(),
      ['dialogue', 'outline'],
      `trigger creates exactly one gate per applicable stage, got ${data.gates.map((g: { stage: string }) => g.stage).join(',')}`,
    )
    await cleanupRun()
  })

  await t('GET /runs/:id/quality-gates: defaults episodeIdx to 0 when omitted', async () => {
    await cleanupRun()
    // 为分集 0 创建门禁
    await app.request(`/runs/${runId}/quality-gates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episodeIdx: 0 }),
    })

    // 不带 episodeIdx 参数查询
    const res = await app.request(`/runs/${runId}/quality-gates`)
    assert.equal(res.status, 200, `status must be 200, got ${res.status}`)
    const data = await json(res)
    assert.ok(Array.isArray(data.gates), 'response must contain gates array')
    await cleanupRun()
  })

  // ─── GET /runs/:id/quality-gates/:stage ───────────────────────────────────

  await t('GET /runs/:id/quality-gates/:stage: returns gate + issues for valid stage', async () => {
    await cleanupRun()
    // 先触发
    await app.request(`/runs/${runId}/quality-gates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episodeIdx: 0 }),
    })

    const res = await app.request(`/runs/${runId}/quality-gates/outline?episodeIdx=0`)
    assert.equal(res.status, 200, `status must be 200, got ${res.status}`)
    const data = await json(res)
    assert.ok(data.gate, 'response must contain gate object')
    assert.equal(data.gate.stage, 'outline', 'gate.stage must be outline')
    assert.ok(Array.isArray(data.issues), 'response must contain issues array')
    await cleanupRun()
  })

  await t('GET /runs/:id/quality-gates/:stage: invalid stage → 400', async () => {
    const res = await app.request(`/runs/${runId}/quality-gates/invalid_stage`)
    assert.equal(res.status, 400, `status must be 400, got ${res.status}`)
    const data = await json(res)
    assert.equal(data.error.code, 'bad_stage', 'error code must be bad_stage')
  })

  await t('GET /runs/:id/quality-gates/:stage: non-existent gate → 404', async () => {
    await cleanupRun()
    const res = await app.request(`/runs/${runId}/quality-gates/scene?episodeIdx=0`)
    assert.equal(res.status, 404, `status must be 404, got ${res.status}`)
    const data = await json(res)
    assert.equal(data.error.code, 'not_found', 'error code must be not_found')
    await cleanupRun()
  })

  await t('GET /runs/:id/quality-gates/:stage: issues have parsed evidence JSON', async () => {
    await cleanupRun()
    // 触发以生成 issue
    await app.request(`/runs/${runId}/quality-gates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episodeIdx: 0 }),
    })

    // 已播种的未决评审发现会让 dialogue 阶段在每次运行都产出一条 review.findings issue，
    // 所以此断言是无条件的：dialogue 的 issue 集为空属于回归，而不是通过。
    const res = await app.request(`/runs/${runId}/quality-gates/dialogue?episodeIdx=0`)
    assert.equal(res.status, 200, `status must be 200, got ${res.status}`)
    const data = await json(res)
    assert.ok(Array.isArray(data.issues), 'response must contain issues array')
    assert.ok(data.issues.length > 0, 'dialogue stage must carry the seeded review.findings issue')
    for (const issue of data.issues) {
      // evidence 必须由端点从存储的 JSON 字符串解析成对象
      assert.equal(typeof issue.evidence, 'object', `evidence must be parsed to an object, got ${typeof issue.evidence}`)
      assert.notEqual(issue.evidence, null, 'parsed evidence must not be null')
    }
    // 其中 review.findings issue 的 evidence 里携带 findings 数组
    const reviewIssue = data.issues.find((i: { checker: string }) => i.checker === 'review.findings')
    assert.ok(reviewIssue, 'dialogue stage must expose the review.findings checker issue')
    assert.ok(Array.isArray(reviewIssue.evidence.findings), 'review.findings evidence carries the findings list')
    await cleanupRun()
  })

  // ─── POST /quality-gates/issues/:id/exempt ────────────────────────────────

  await t('POST /quality-gates/issues/:id/exempt: valid exemption returns gate', async () => {
    await cleanupRun()
    // 阶段适用性与检查项同源后，成片阶段没有成片就不适用、也不再产出阻断问题；
    // 因此豁免夹具改用「只有零字节正文的运行」：大纲阶段适用，内容完整性检查判阻断。
    const [exemptionProject] = await db.insert(projects).values({
      name: '豁免夹具项目', createdAt: 1, updatedAt: 1,
    }).returning()
    const [exemptionRun] = await db.insert(pipelineRuns).values({
      chainKind: 'route',
      projectId: exemptionProject!.id,
      templateKey: 'mengbao-episode',
      input: JSON.stringify({ episode_number: 1 }),
      status: 'completed',
      createdAt: 1, updatedAt: 1,
    }).returning()
    await db.insert(assets).values({
      projectId: exemptionProject!.id, runId: exemptionRun!.id,
      kind: 'text', purpose: 'script',
      name: '空正文.md', ext: 'md', mime: 'text/markdown', fileSize: 0,
      createdAt: 1, updatedAt: 1,
    })
    const exemptionRunId = exemptionRun!.id

    // 触发以生成 issue
    await app.request(`/runs/${exemptionRunId}/quality-gates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episodeIdx: 0 }),
    })

    const blockingIssues = await db.select().from(qualityIssues).where(
      and(eq(qualityIssues.runId, exemptionRunId), eq(qualityIssues.severity, 'blocking'), eq(qualityIssues.exempted, 0)),
    )
    assert.ok(blockingIssues.length > 0, 'fixture must produce a blocking issue to exempt (outline content.completeness)')

    const issueId = blockingIssues[0]!.id
    const res = await app.request(`/quality-gates/issues/${issueId}/exempt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'acceptable for testing' }),
    })
    assert.equal(res.status, 200, `status must be 200, got ${res.status}`)
    const data = await json(res)
    assert.ok(data.gate, 'response must contain gate object')

    // 被豁免的 issue 翻转了自身标记；当它曾是该阶段唯一的阻断级 issue 时，
    // 重估后的门禁应读作 exempt —— 证明这次写入真正到达了真源。
    const [row] = await db.select().from(qualityIssues).where(eq(qualityIssues.id, issueId)).limit(1)
    assert.equal(row!.exempted, 1, 'issue row must record the exemption')
    assert.equal(row!.exemptReason, 'acceptable for testing', 'exemption reason persisted verbatim')
    const [gateRow] = await db.select().from(qualityGates).where(
      and(eq(qualityGates.runId, exemptionRunId), eq(qualityGates.episodeIdx, 0), eq(qualityGates.stage, row!.stage)),
    ).limit(1)
    assert.ok(gateRow, 're-evaluated gate row must exist for the stage')
    assert.equal(gateRow!.status, 'exempt', `stage gate becomes exempt once its blocking issue is waived, got ${gateRow!.status}`)

    await db.delete(qualityIssues).where(eq(qualityIssues.runId, exemptionRunId))
    await db.delete(qualityGates).where(eq(qualityGates.runId, exemptionRunId))
    await db.delete(assets).where(eq(assets.runId, exemptionRunId))
    await db.delete(pipelineRuns).where(eq(pipelineRuns.id, exemptionRunId))
    await db.delete(projects).where(eq(projects.id, exemptionProject!.id))
    await cleanupRun()
  })

  await t('POST /quality-gates/issues/:id/exempt: bad id → 400', async () => {
    const res = await app.request('/quality-gates/issues/abc/exempt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'test' }),
    })
    assert.equal(res.status, 400, `status must be 400, got ${res.status}`)
  })

  await t('POST /quality-gates/issues/:id/exempt: missing reason → 400', async () => {
    const res = await app.request('/quality-gates/issues/1/exempt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    assert.equal(res.status, 400, `status must be 400, got ${res.status}`)
    const data = await json(res)
    assert.equal(data.error.code, 'bad_reason', 'error code must be bad_reason')
  })

  await t('POST /quality-gates/issues/:id/exempt: empty reason → 400', async () => {
    const res = await app.request('/quality-gates/issues/1/exempt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: '   ' }),
    })
    assert.equal(res.status, 400, `status must be 400, got ${res.status}`)
  })

  await t('POST /quality-gates/issues/:id/exempt: bad JSON → 400', async () => {
    const res = await app.request('/quality-gates/issues/1/exempt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'not json',
    })
    assert.equal(res.status, 400, `status must be 400, got ${res.status}`)
  })

  // ─── POST /quality-gates/issues/:id/unexempt ──────────────────────────────

  await t('POST /quality-gates/issues/:id/unexempt: bad id → 400', async () => {
    const res = await app.request('/quality-gates/issues/abc/unexempt', {
      method: 'POST',
    })
    assert.equal(res.status, 400, `status must be 400, got ${res.status}`)
  })

  await t('POST /quality-gates/issues/:id/unexempt: non-existent issue → 400', async () => {
    const res = await app.request('/quality-gates/issues/999999/unexempt', {
      method: 'POST',
    })
    assert.equal(res.status, 400, `status must be 400, got ${res.status}`)
    const data = await json(res)
    assert.ok(data.error, 'error object must exist')
  })

  await t('POST /quality-gates/issues/:id/unexempt: non-exempted issue → 400', async () => {
    await cleanupRun()
    // 创建一条阻断级 issue
    const now = Date.now()
    const [inserted] = await db.insert(qualityIssues).values({
      runId, episodeIdx: 0, stage: 'outline',
      checker: 'test.endpoint', dimension: 'test',
      severity: 'blocking', checkType: 'deterministic',
      evidence: '{}', createdAt: now,
    }).returning()

    const res = await app.request(`/quality-gates/issues/${inserted!.id}/unexempt`, {
      method: 'POST',
    })
    assert.equal(res.status, 400, `status must be 400, got ${res.status}`)
    await cleanupRun()
  })

  // ─── 拒因文案的可读性 ─────────────────────────────────────────────────────
  //
  // 界面（运行详情 → 质量门禁）把响应里的 error.message 原样显示给使用者，code 才是给程序看的键。
  // 所以每条拒因都必须带汉字，否则改动一句英文文案就能让面板出现没人负责翻译的红字。

  /** 是否含汉字：只判码点区间，文案改版不会让判据落空。 */
  const hanzi = (text: string): boolean =>
    [...text].some((ch) => {
      const cp = ch.codePointAt(0) ?? 0
      return (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf)
    })

  const postJson = (payload: unknown): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })

  async function readableRejection(label: string, path: string, init?: RequestInit): Promise<void> {
    const res = await app.request(path, init)
    assert.ok(res.status === 400 || res.status === 404, `${label}：期望 400/404 拒因，实得 ${res.status}`)
    const body = await json(res)
    const message = String(body?.error?.message ?? '')
    assert.ok(hanzi(message), `${label}：error.message 要含汉字（面板原样显示它），实得 ${JSON.stringify(message)}`)
    assert.ok(String(body?.error?.code ?? '').length > 0, `${label}：机读键 error.code 不能为空`)
  }

  await t('六条拒因给使用者的文案都是中文，机读键留在 code', async () => {
    await cleanupRun()
    await readableRejection('请求体不是 JSON', `/runs/${runId}/quality-gates`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'not json' })
    await readableRejection('episodeIdx 非法', `/runs/${runId}/quality-gates`, postJson({ episodeIdx: -1 }))
    await readableRejection('阶段名非法', `/runs/${runId}/quality-gates/nope?episodeIdx=0`)
    await readableRejection('该阶段还没跑过检查', `/runs/${runId}/quality-gates/outline?episodeIdx=0`)
    await readableRejection('问题 id 非法', '/quality-gates/issues/abc/exempt', postJson({ reason: '试一条' }))
    await readableRejection('豁免没给理由', '/quality-gates/issues/1/exempt', postJson({}))
    await cleanupRun()
  })

  await t('服务层抛出的拒因经路由透传后仍是中文（豁免只作用于阻断级的测量行）', async () => {
    await cleanupRun()
    const [warn] = await db.insert(qualityIssues).values({
      runId,
      episodeIdx: 0,
      stage: 'outline',
      checker: 'test.endpoint',
      dimension: 'test',
      severity: 'warning',
      checkType: 'deterministic',
      evidence: '{}',
      createdAt: Date.now(),
    }).returning()
    await readableRejection('非阻断级不可豁免', `/quality-gates/issues/${warn!.id}/exempt`, postJson({ reason: '试一条' }))

    const [blocking] = await db.insert(qualityIssues).values({
      runId,
      episodeIdx: 0,
      stage: 'outline',
      checker: 'test.endpoint',
      dimension: 'test',
      severity: 'blocking',
      checkType: 'deterministic',
      evidence: '{}',
      createdAt: Date.now(),
    }).returning()
    await readableRejection('未豁免过的记录无从撤销', `/quality-gates/issues/${blocking!.id}/unexempt`, { method: 'POST' })
    await cleanupRun()
  })
}
