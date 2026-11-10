/**
 * Endpoint contract tests — verify the 5 REST endpoints for quality gates.
 *
 * Tests cover:
 *   - POST /runs/:id/quality-gates: trigger all-stage check (valid/invalid body)
 *   - GET /runs/:id/quality-gates: query all gates for a run
 *   - GET /runs/:id/quality-gates/:stage: query single stage gate + issues
 *   - POST /quality-gates/issues/:id/exempt: exempt a blocking issue
 *   - POST /quality-gates/issues/:id/unexempt: cancel an exemption
 */
import assert from 'node:assert/strict'
import type { Checker } from '../../probe-lib'
import { initDatabase, getSeededRunId } from './bootstrap'
import { test } from './helpers'

/** Parse response body as JSON (typed accessor for Hono Response). */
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

  // Build test Hono app with quality gates routes mounted at root
  const app = new Hono()
  app.route('/', qualityGatesRoutes)

  const runId = await getSeededRunId()

  // Helper: clean up all issues and gates for this run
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
    // First trigger to create gates
    await app.request(`/runs/${runId}/quality-gates`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ episodeIdx: 0 }),
    })

    // Then query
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
    // Create gates for episode 0
    await app.request(`/runs/${runId}/quality-gates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episodeIdx: 0 }),
    })

    // Query without episodeIdx param
    const res = await app.request(`/runs/${runId}/quality-gates`)
    assert.equal(res.status, 200, `status must be 200, got ${res.status}`)
    const data = await json(res)
    assert.ok(Array.isArray(data.gates), 'response must contain gates array')
    await cleanupRun()
  })

  // ─── GET /runs/:id/quality-gates/:stage ───────────────────────────────────

  await t('GET /runs/:id/quality-gates/:stage: returns gate + issues for valid stage', async () => {
    await cleanupRun()
    // Trigger first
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
    // Trigger to create issues
    await app.request(`/runs/${runId}/quality-gates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episodeIdx: 0 }),
    })

    // The seeded open review finding makes the dialogue stage emit a review.findings issue every run,
    // so this assertion is unconditional: an empty dialogue issue set is a regression, not a pass.
    const res = await app.request(`/runs/${runId}/quality-gates/dialogue?episodeIdx=0`)
    assert.equal(res.status, 200, `status must be 200, got ${res.status}`)
    const data = await json(res)
    assert.ok(Array.isArray(data.issues), 'response must contain issues array')
    assert.ok(data.issues.length > 0, 'dialogue stage must carry the seeded review.findings issue')
    for (const issue of data.issues) {
      // Evidence must be parsed from its stored JSON string into an object by the endpoint
      assert.equal(typeof issue.evidence, 'object', `evidence must be parsed to an object, got ${typeof issue.evidence}`)
      assert.notEqual(issue.evidence, null, 'parsed evidence must not be null')
    }
    // The review.findings issue in particular carries the findings array in its evidence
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

    // Trigger to create issues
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

    // The exempted issue flips its flag and, once it was the only blocking issue in its stage,
    // the re-evaluated gate reads exempt — proving the write actually reached the source of truth.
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
    // Create a blocking issue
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
}
