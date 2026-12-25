/**
 * 探针：route 目标承接包契约与待承接投影（route 节）
 * - route 目标冻结出的台账形状（会话派生、段号不预支、预览/冻结零模型调用）；
 *   同 operationKey 换包 409 continuity_conflict、同位置独立 key 并存两包互不覆盖；
 * - LLM 决策塞包：agent 契约 strict 拒绝 + 被篡改决策的确认入口 410 easy_retired 零副作用；
 * - 待承接投影走历史 chain 会话详情读侧：active 等待 → paused 带阻塞签名 → 预算熔断不伪装 → 解除恢复 → 段失败不伪装；
 * - 未声明/batch 目标步 route 冻结 unsupported 400。
 * 退场说明：原 8.1/8.5 的「确认建 run 并绑定台账」「advance-chain 携批准推进」腿，主体是已 410 退场的
 * 轻松创作批准链写入口，无生产者也不再安排生产；同一承接包绑定与推进语义由 workflow 节经活服务看守，
 * 退场承诺本身由退场专项探针（真实 HTTP 的 410 + easy_retired + 中文话术）看守，本面不重复。
 * 隔离：临时 SQLite（bootstrap 每次新建），fixtures 模板仅写临时目录；fetch 全程桩死；不启动媒体生成。
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { seedLegacySession } from '../legacy-session'
import { mkdirSync } from 'node:fs'
import type { Checker } from '../../probe-lib'
import { ContinuityError, type Approval, type PreviewRequest, type TargetRequest } from '../../../src/services/continuity/contract'
import { withContinuityIO } from '../../../src/services/continuity/runtime'
import { initDatabase } from './bootstrap'
import { confirmEpisode, fakeIO, installTargetFixture, seedStartedChain, seedStory } from './fixtures'
import { test } from './fold'

const empty = { content: JSON.stringify({ subjects: [], topics: [], items: [], warnings: [], noChanges: true }),
  usage: { promptTokens: 40, completionTokens: 20, totalTokens: 60 }, provider: 'fixture', model: 'fixture' }

export async function runRoute(checker: Checker) {
  installTargetFixture()
  await initDatabase()
  await runRouteBody(checker)
}

async function runRouteBody(checker: Checker) {
  // libsql 0.18 连接池自愈（仅探针基础设施，不涉产品代码）：并发下某条池化连接可能被
  // 「未 finalize 的语句」钉住 WAL 读快照——该连接 autocommit=ON（release 守卫的 inTransaction
  // 看不见），其后落在它上面的读会看到过期视图（新表/新行不可见）、写会 SQLITE_BUSY_SNAPSHOT(517)。
  // 全量回归 9 节共用一库一池时在 route 节后段稳定触发。这里用金丝雀表探测，命中即
  // client.reopen() 重开全部池化连接；reopen 后仍不一致才算真故障（不掩盖产品缺陷）。
  const { db: rawDb, sqlite } = await import('../../../src/db')
  const { sql } = await import('drizzle-orm')
  await rawDb.run(sql`CREATE TABLE IF NOT EXISTS _m70_probe_canary (v integer NOT NULL)`)
  let canarySeq = 0
  const reopenPool = async () => { await (sqlite as unknown as { reconnect(): Promise<void> }).reconnect() }
  const healIfStale = async (tag: string): Promise<void> => {
    const probe = async (v: number): Promise<boolean> => {
      await rawDb.run(sql`INSERT INTO _m70_probe_canary (v) VALUES (${v})`)
      const row = await rawDb.get(sql`SELECT MAX(v) AS m FROM _m70_probe_canary`) as { m?: number } | undefined
      return row?.m === v
    }
    canarySeq++
    let ok: boolean
    try { ok = await probe(canarySeq) } catch { ok = false }
    if (ok) return
    console.error(`[m70-probe] 池化连接快照过期（${tag}）→ sqlite.reconnect() 自愈`)
    await reopenPool()
    canarySeq++
    assert.equal(await probe(canarySeq), true, `连接池 reopen 后金丝雀仍不一致（${tag}）`)
  }
  const t = (name: string, body: () => void | Promise<void>) => test(checker, name, async () => {
    await healIfStale(name.slice(0, 30))
    await body()
  })
  const { db } = await import('../../../src/db')
  const { and, eq } = await import('drizzle-orm')
  const { contentContinuityRecords: records, creationMessages, creationSessions, pipelineRuns, projects, usageRecords, workflows } = await import('../../../src/db/schema')
  const { previewContext, freezeContext, readContext } = await import('../../../src/services/continuity/context')
  const { readWorkflowContinuityBlock } = await import('../../../src/services/continuity/workflow-bridge')
  const { requestNextSegment } = await import('../../../src/services/workflow')
  const { saveBudget } = await import('../../../src/services/budget')
  const { loadTemplate } = await import('../../../src/pipeline/loader')
  const { prepareRunInput } = await import('../../../src/services/run-create')
  const { engine } = await import('../../../src/pipeline/engine')
  const { RUN_LOGS_DIR } = await import('../../../src/env')
  const { Hono } = await import('hono')
  const { creationChatRoutes } = await import('../../../src/routes/creation-chat')
  const { agentDecisionSchema, agentRouteReplySchema } = await import('../../../src/services/creation-chat/agent/decision-schema')
  const { hashJson } = await import('../../../src/hash')

  mkdirSync(RUN_LOGS_DIR, { recursive: true })
  type Story = Awaited<ReturnType<typeof seedStory>>
  const codeOf = (status: number, name?: string) => (e: unknown) =>
    e instanceof ContinuityError && e.status === status && (!name || e.code === name)
  const specOf = (brief: string, episode: number) => ({
    brief: { kind: 'text', value: brief }, episode_number: { kind: 'number', value: episode },
    with_continuity: { kind: 'boolean', value: true },
  })
  const templateDecision = (brief: string, templateKey = 'm70-fixture-episode') => ({
    mode: 'template' as const, roleKey: 'planner', rationale: '单模板直出，段间无链',
    templateRun: { templateKey, catalogSnapshot: { key: templateKey, version: 1 }, inputSpec: specOf(brief, 2) },
  })

  /** 确认前两集（仅推进临时 DB 台账，无任何图像/音频动作）。 */
  const setupStory = async () => {
    const f = await seedStory(), ef = fakeIO(empty)
    await withContinuityIO(ef.io, async () => {
      for (let i = 0; i < 2; i++) await confirmEpisode(f, i, ef.io)
    })
    return { f, ef }
  }

  /** 已有三集项目的 route 会话：影子会话落库 → 重指项目 → 冻结 decision（rev1/ready）。 */
  const makeRouteSession = async (story: Story, decisionInput: unknown): Promise<{ sessionId: number; decisionHash: string; revision: number }> => {
    const { sessionId } = await seedLegacySession('M70 route 探针：为已有三集项目接承接包', `route_probe_${randomUUID()}`)
    const decision = agentDecisionSchema.parse(decisionInput)
    const decisionHash = hashJson(decision)
    await db.update(creationSessions).set({ projectId: story.projectId, status: 'ready', decision: JSON.stringify(decision),
      decisionHash, planRevision: 1, preflight: JSON.stringify({ ready: true, issues: [], summary: { mode: decision.mode, templateKeys: [] } }),
      error: null, updatedAt: Date.now() }).where(eq(creationSessions.id, sessionId))
    return { sessionId, decisionHash, revision: 1 }
  }

  const routeTarget = (sessionId: number, decisionRevision: number, decisionHash: string): Extract<TargetRequest, { kind: 'route' }> =>
    ({ kind: 'route', sessionId, decisionRevision, decisionHash })

  /** route 目标包冻结（re-preview → re-approve 同源）：预览/freeze 零模型调用。 */
  const freezeRoutePack = async (story: Story, ef: ReturnType<typeof fakeIO>, sessionId: number,
    decisionRevision: number, decisionHash: string): Promise<Approval> => {
    const target = routeTarget(sessionId, decisionRevision, decisionHash)
    const p = await withContinuityIO(ef.io, () => previewContext(story.projectId, { target, includePlans: false } satisfies PreviewRequest))
    assert.deepEqual(p.blockers, [])
    return withContinuityIO(ef.io, () => freezeContext(story.projectId, { target, includePlans: false,
      previewHash: p.doc.previewHash,
      acceptedGaps: p.doc.gaps.map(g => ({ key: g.key, fingerprint: g.fingerprint, reason: '已核对' })),
      operationKey: randomUUID() }))
  }

  const patchStartRun = (): { calls: number[]; restore: () => void } => {
    const calls: number[] = []
    const original = engine.startRun.bind(engine)
    ;(engine as unknown as { startRun: unknown }).startRun = (id: number): string => { calls.push(id); return 'started' }
    return { calls, restore: () => { delete (engine as unknown as { startRun?: unknown }).startRun; void original } }
  }
  // 节级引擎桩：本节全程不得真实执行 run（真实 startRun 会异步触发全局 pump，污染共享 SQLite）。
  const engineGuard = patchStartRun()
  const resetEngineCalls = () => { engineGuard.calls.length = 0 }

  const app = new (Hono as typeof import('hono').Hono)()
  app.route('/api/v1', creationChatRoutes)
  const confirmUrl = (sessionId: number) => '/api/v1/creation-sessions/' + sessionId + '/confirm'
  const detailUrl = (sessionId: number) => '/api/v1/creation-sessions/' + sessionId
  type Res = Response
  const post = async (path: string, body: unknown): Promise<Res> => {
    const res = await app.request(path, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    await healIfStale('post ' + path)
    return res
  }
  const get = async (path: string): Promise<Res> => {
    const res = await app.request(path, { method: 'GET' })
    await healIfStale('get ' + path)
    return res
  }
  const errBody = async (res: Res) => (await res.json()) as { error?: { code?: string }; advance?: { outcome?: string; runId?: number }; session?: { chainAwaiting?: boolean; chainContinuityBlock?: { code: string; target: unknown } | null } }

  const projectRuns = async (projectId: number) =>
    (await db.select({ id: pipelineRuns.id }).from(pipelineRuns).where(eq(pipelineRuns.projectId, projectId))).length
  const projectContexts = async (projectId: number) =>
    (await db.select({ id: records.id }).from(records).where(and(eq(records.projectId, projectId), eq(records.rowType, 'context')))).length
  const contextRow = async (contextId: number) =>
    (await db.select().from(records).where(eq(records.id, contextId)))[0]!
  /** 直接置 completed（引擎钩子由探针手动模拟，不真实执行任何步骤）。 */
  const completeRun = async (runId: number) => {
    await db.update(pipelineRuns).set({ status: 'completed', updatedAt: Date.now() }).where(eq(pipelineRuns.id, runId))
  }
  /** 只读 blocked 投影（服务级，供与 detail 投影互证）。 */
  const blockOf = async (projectId: number, workflowId: number) => readWorkflowContinuityBlock(projectId, workflowId, db)
  /** 项目 run 基线（seedStory 预置三集 completed run；断言相对基线，不误计预置）。 */
  const runsBaseline = async (projectId: number) => projectRuns(projectId)

  // ===== 测试主体（节级引擎桩全程生效，任何路径都不得真实执行 run）=====
  try {
  // 批准链的确认入口已对外退场（410，见本文件下方「旧 easy 分支」与退场专项探针），本节省下的是仍活着的
  // 承接包契约：route 目标冻结出的台账形状、以及同 operationKey 冲突闸——这两条不依赖任何退场入口。
  await t('8.1 route 目标承接包冻结：台账落库为会话派生的 route 目标（段号不预支、预览/冻结零模型调用）', async () => {
    const { f, ef } = await setupStory()
    const s = await makeRouteSession(f, templateDecision('R第一集简报'))
    const callsBefore = ef.calls()
    const approval = await freezeRoutePack(f, ef, s.sessionId, s.revision, s.decisionHash)
    const record = await readContext(f.projectId, approval, db)
    assert.equal(record.target.request.kind, 'route')
    if (record.target.request.kind === 'route') {
      assert.equal(record.target.request.sessionId, s.sessionId)
      assert.equal(record.target.request.decisionRevision, 1)
    }
    assert.equal(record.target.unit.unitOrdinal, 2)
    assert.equal((await contextRow(approval.contextId)).status, 'frozen')
    assert.equal(ef.calls(), callsBefore)
  })

  await t('8.2 同 operationKey 换包冻结 409 conflict；同位置独立 key 另冻结一包，两包各自保持 frozen 互不覆盖', async () => {
    const { f, ef } = await setupStory()
    const s = await makeRouteSession(f, templateDecision('R幂等简报'))
    const target = routeTarget(s.sessionId, s.revision, s.decisionHash)
    const p = await withContinuityIO(ef.io, () => previewContext(f.projectId, { target, includePlans: false }))
    const approval = await withContinuityIO(ef.io, () => freezeContext(f.projectId, { target, includePlans: false,
      previewHash: p.doc.previewHash,
      acceptedGaps: p.doc.gaps.map(g => ({ key: g.key, fingerprint: g.fingerprint, reason: '已核对' })),
      operationKey: 'route_op_key_01' }))
    // 同 operationKey 不同请求（换预览哈希）→ 冲突拒绝，绝不覆盖原包
    await assert.rejects(withContinuityIO(ef.io, () => freezeContext(f.projectId, { target, includePlans: false,
      previewHash: 'f'.repeat(64), acceptedGaps: [], operationKey: 'route_op_key_01' })), codeOf(409, 'continuity_conflict'))
    assert.equal((await contextRow(approval.contextId)).status, 'frozen')
    // 同位置另一包（独立 operationKey）可并存冻结
    const other = await freezeRoutePack(f, ef, s.sessionId, s.revision, s.decisionHash)
    assert.notEqual(other.contextId, approval.contextId)
    assert.equal((await contextRow(other.contextId)).status, 'frozen')
    assert.equal((await contextRow(approval.contextId)).status, 'frozen')
  })

  await t('8.2 LLM 决策塞包：契约级拒绝（agent 契约 strict），被篡改决策解析失败后确认入口 410 退场且零副作用', async () => {
    const { f, ef } = await setupStory()
    const s = await makeRouteSession(f, templateDecision('R塞包简报'))
    const approval = await freezeRoutePack(f, ef, s.sessionId, s.revision, s.decisionHash)
    // 契约级：LLM 回复/权威决策契约均 strict，不收 continuityApproval 键
    const decision = agentDecisionSchema.parse(templateDecision('R塞包简报'))
    assert.equal(agentDecisionSchema.safeParse({ ...decision, continuityApproval: approval }).success, false)
    assert.equal(agentRouteReplySchema.safeParse({ kind: 'route', mode: 'template', message: '塞包', rationale: '塞包',
      continuityApproval: approval }).success, false)
    // 请求级：被篡改决策（模拟 LLM 塞包落库）解析失败 → routeDecisionOf null → 轻松创作批准链已退场，确认入口 410 easy_retired，零 run
    const [row] = await db.select().from(creationSessions).where(eq(creationSessions.id, s.sessionId))
    const tampered = { ...JSON.parse(row!.decision!), continuityApproval: approval }
    await db.update(creationSessions).set({ decision: JSON.stringify(tampered), updatedAt: Date.now() }).where(eq(creationSessions.id, s.sessionId))
    resetEngineCalls()
    const runs0 = await runsBaseline(f.projectId)
    const res = await withContinuityIO(ef.io, () => post(confirmUrl(s.sessionId),
      { decisionRevision: s.revision, decisionHash: s.decisionHash, idempotencyKey: 'route_confirm_04', acceptUnpriced: true }))
    assert.equal(res.status, 410)
    assert.equal(((await res.json()) as { error: { code: string } }).error.code, 'easy_retired')
    assert.equal(await projectRuns(f.projectId), runs0)
    assert.equal(engineGuard.calls.length, 0)
    assert.equal((await contextRow(approval.contextId)).status, 'frozen')
  })

  // 待承接投影走的是历史 chain 会话详情读侧（仍在线）；现场由活服务起链，不再借已退场的确认/推进入口。
  await t('8.4 等待投影行走：active 等待 → paused 带阻塞 → budget 熔断不伪装 → 解除恢复 → 失败不伪装', async () => {
    const { f, ef } = await setupStory()
    const chain = await seedStartedChain(f, ef, 'C投影一段', 'C投影二段')
    await completeRun(chain.runId)
    const readAwaiting = async () => {
      const res = await get(detailUrl(chain.sessionId))
      assert.equal(res.status, 200)
      const body = await errBody(res)
      return { awaiting: body.session?.chainAwaiting, block: body.session?.chainContinuityBlock ?? null }
    }
    // ① active 正常等待（既有口径不变）：待批且无阻塞签名
    assert.deepEqual(await readAwaiting(), { awaiting: true, block: null })
    // ② paused + 明确 continuity input 阻塞 → 仍算等待，附阻塞签名
    const blocked = await withContinuityIO(ef.io, () => requestNextSegment(chain.workflowId))
    assert.deepEqual(blocked, { kind: 'blocked', reason: 'input' })
    const pausedView = await readAwaiting()
    assert.equal(pausedView.awaiting, true)
    assert.equal(pausedView.block?.code, 'continuity_gaps_unaccepted')
    assert.deepEqual(pausedView.block?.target, { kind: 'workflow', workflowId: chain.workflowId, nextSeq: 1, previousRunId: chain.runId })
    // ③ 项目预算熔断：不伪装待承接（阻塞签名仍在，仅不出卡）
    await db.insert(usageRecords).values({ projectId: f.projectId, kind: 'llm', quantity: 1, unit: 'tokens_in', unitPrice: 1, cost: 1, createdAt: Date.now() })
    await saveBudget({ projects: { [String(f.projectId)]: { total: 0 } } })
    assert.equal(await readAwaiting().then(v => v.awaiting), false)
    assert.ok(await blockOf(f.projectId, chain.workflowId))
    // ④ 预算解除 → 恢复待批投影
    await saveBudget({})
    assert.equal(await readAwaiting().then(v => v.awaiting), true)
    // ⑤ 段落失败：不伪装待承接（bridge 仍报 conflict 签名，卡不出现）
    await db.update(pipelineRuns).set({ status: 'failed', updatedAt: Date.now() }).where(eq(pipelineRuns.id, chain.runId))
    assert.equal(await readAwaiting().then(v => v.awaiting), false)
    assert.ok(await blockOf(f.projectId, chain.workflowId))
  })

  await t('8.4 旧 easy 分支确认入口已退场：历史 plan 会话确认 410 easy_retired，不进入任何连续性/批准逻辑且零副作用', async () => {
    const { f } = await setupStory()
    const plan = {
      title: 'E计划', summary: 'E摘要', genre: 'story', duration: 30, aspectRatio: '9:16', language: 'zh-CN',
      mode: 'dynamic', style: 'E风格', script: 'E脚本内容。',
      lines: [ { id: 'l1', text: '第一句台词。' }, { id: 'l2', text: '第二句台词。' } ],
      shots: [
        { id: 's1', duration: 15, image_prompt: '画面一', motion_prompt: '运动一', lines: ['l1'] },
        { id: 's2', duration: 15, image_prompt: '画面二', motion_prompt: '运动二', lines: ['l2'] },
      ],
    }
    const [session] = await db.insert(creationSessions).values({ projectId: f.projectId, requestKey: `easy_probe_${randomUUID()}`,
      status: 'ready', plan: JSON.stringify(plan), planHash: 'a'.repeat(64), planRevision: 1,
      preflight: JSON.stringify({ ready: true, issues: [] }), createdAt: Date.now(), updatedAt: Date.now() }).returning()
    const runs0 = await runsBaseline(f.projectId)
    const base = { planRevision: 1, planHash: 'a'.repeat(64), idempotencyKey: 'easy_confirm_01', acceptUnpriced: true }
    const res = await post(confirmUrl(session!.id), base)
    assert.equal(res.status, 410)
    const body = (await res.json()) as { error: { code: string; message: string } }
    assert.equal(body.error.code, 'easy_retired')
    assert.ok(body.error.message.includes('轻松创作批准链已下线'), `410 文案应说明批准链已下线：${body.error.message}`)
    assert.equal(await projectRuns(f.projectId), runs0)
    const packed = await post(confirmUrl(session!.id), { ...base, idempotencyKey: 'easy_confirm_02',
      continuityApproval: { contextId: 1, document: { assetId: 1, versionId: 1, hash: 'b'.repeat(64) }, approvalHash: 'c'.repeat(64) } })
    assert.equal(packed.status, 410)
    assert.equal(((await packed.json()) as { error: { code: string } }).error.code, 'easy_retired')
    assert.equal(await projectRuns(f.projectId), runs0)
  })

  await t('8.3 未声明/batch 目标步：route 冻结 unsupported 400，不临时改 YAML 伪装批准', async () => {
    const { f, ef } = await setupStory()
    const runs0 = await runsBaseline(f.projectId)
    for (const key of ['m70-fixture-dup', 'm70-fixture-batchrole']) {
      const s = await makeRouteSession(f, templateDecision(`R${key}简报`, key))
      await assert.rejects(withContinuityIO(ef.io, () => previewContext(f.projectId,
        { target: routeTarget(s.sessionId, s.revision, s.decisionHash), includePlans: false })), codeOf(400, 'continuity_unsupported'))
    }
    assert.equal(await projectRuns(f.projectId), runs0)
    assert.equal(await projectContexts(f.projectId), 0)
  })

  } finally { engineGuard.restore() }
}
