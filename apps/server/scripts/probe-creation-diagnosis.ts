/**
 * 轻松创作自愈诊断与 start_key 唯一索引探针 —— 手动执行：
 *   cd apps/server && npx tsx scripts/probe-creation-diagnosis.ts [--section=diagnosis|start-key]
 *
 * 隔离策略：isolatedEnv('creation-diagnosis') 一次性临时库，零网络、零模型调用、零付费 run。
 * 断言聚焦「读派生诊断」与「启动键跨会话唯一」：
 *   - diagnosis：五类状态（waiting/stalled/healthy/cancelled/gate_rejected）与优先级、resumeVia 分流、
 *     连续两次读取除 at 外深度相等且四表行数不变（零写入）。
 *   - start-key：跨会话同键 → 409 start_key_conflict 且零新 run；同会话重放 → 同一 run；
 *     sqlite_master 索引为 UNIQUE … WHERE；0011 迁移只含索引语句；重复非空键被唯一索引拦截。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, runSections, REPO_ROOT, type Checker } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('creation-diagnosis', { bridge: ['templates', 'prompts'] })

const SECTIONS = ['diagnosis', 'start-key'] as const

const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-creation-diagnosis')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const mkProject = async (name: string): Promise<number> => {
    const { initDb, db } = await import('../src/db')
    const { projects } = await import('../src/db/schema')
    await initDb()
    const t = Date.now()
    return (await db.insert(projects).values({ name, genre: 'talking_head', templateKey: 'easy-video', status: 'active', settings: '{}', tags: '[]', createdAt: t, updatedAt: t }).returning())[0]!.id
  }

  /** 建 run + 可选步骤；easy/route 由 chainKind 决定，其余状态由调用方指定 */
  const mkRun = async (projectId: number, opts: {
    chainKind: 'easy' | 'route'
    status: string
    updatedAt?: number
    templateSnapshot?: string
    steps?: Array<{ stepKey: string; status: string; title?: string; output?: string; updatedAt?: number }>
  }): Promise<{ runId: number; stepIds: number[] }> => {
    const { db } = await import('../src/db')
    const { pipelineRuns, pipelineSteps } = await import('../src/db/schema')
    const t = opts.updatedAt ?? Date.now()
    const [run] = await db.insert(pipelineRuns).values({ projectId, templateKey: opts.chainKind === 'easy' ? 'easy-video' : 'm70-fixture-episode',
      chainKind: opts.chainKind, status: opts.status, input: '{}', templateSnapshot: opts.templateSnapshot ?? null,
      createdAt: t, updatedAt: t }).returning()
    const stepIds: number[] = []
    let seq = 1
    for (const s of opts.steps ?? []) {
      const [step] = await db.insert(pipelineSteps).values({ runId: run!.id, seq: seq++, stepKey: s.stepKey,
        actionKey: 'literal', title: s.title ?? s.stepKey, status: s.status, output: s.output ?? null,
        createdAt: t, updatedAt: s.updatedAt ?? t }).returning()
      stepIds.push(step!.id)
    }
    return { runId: run!.id, stepIds }
  }

  const mkSession = async (projectId: number, over: Record<string, unknown> = {}): Promise<number> => {
    const { db } = await import('../src/db')
    const { creationSessions } = await import('../src/db/schema')
    const t = Date.now()
    const [s] = await db.insert(creationSessions).values({ projectId, requestKey: `req-${t}-${Math.random().toString(36).slice(2)}`,
      status: 'started', planRevision: 1, runHistory: '[]', createdAt: t, updatedAt: t, ...over } as never).returning()
    return s!.id
  }

  const mkTask = async (projectId: number, runId: number, stepId: number | null, over: Record<string, unknown>): Promise<number> => {
    const { db } = await import('../src/db')
    const { genTasks } = await import('../src/db/schema')
    const t = Date.now()
    const [task] = await db.insert(genTasks).values({ projectId, runId, stepId, kind: 'image', params: '{}', createdAt: t, updatedAt: t, ...over } as never).returning()
    return task!.id
  }

  const detailOf = async (sessionId: number) => {
    const { creationDetail } = await import('../src/services/creation-chat/store')
    return creationDetail(sessionId)
  }

  const runners: Record<string, () => Promise<void>> = {
    // ================= diagnosis：五类状态 + 优先级 + resumeVia + 零写入 =================
    diagnosis: async () => {
      const projectId = await mkProject(`probe-diagnosis-${Date.now()}`)

      // 1) 受理/完成状态不明（可能已计费）：优先级高于普通失败
      const amb = await mkRun(projectId, { chainKind: 'easy', status: 'failed', steps: [{ stepKey: 'images', status: 'running' }] })
      const uncertainTaskId = await mkTask(projectId, amb.runId, amb.stepIds[0]!, { attempts: 1, status: 'failed' })
      const ambSession = await mkSession(projectId, { runId: amb.runId })
      const ambDetail = await detailOf(ambSession)
      const ambDiag = ambDetail.progress?.diagnosis ?? null
      check(ambDiag?.cause.code === 'ambiguous_submission', '失败 easy 会话：受理状态不明 → ambiguous_submission')
      check(!!ambDiag?.suggestions.some((s) => s.id === 'verify_then_resume'), '受理状态不明建议含 verify_then_resume')
      check(!!ambDiag?.suggestions.every((s) => s.action === 'focus_recovery'), '受理状态不明建议只聚焦既有核验勾选（不新增写动作）')
      check(ambDetail.progress?.recovery.requiredTaskIds.includes(uncertainTaskId) === true, 'recovery.requiredTaskIds 原样包含待核实无编号任务')

      // 2) 连续两次读取：除 at 外深度相等，且四表零写入
      const { db } = await import('../src/db')
      const { creationMessages, genTasks, usageRecords, settings } = await import('../src/db/schema')
      const counts = async (): Promise<string> => JSON.stringify([
        (await db.select().from(creationMessages)).length,
        (await db.select().from(genTasks)).length,
        (await db.select().from(usageRecords)).length,
        (await db.select().from(settings)).length,
      ])
      const before = await counts()
      const second = await detailOf(ambSession)
      const after = await counts()
      const stripAt = (d: unknown) => JSON.stringify({ ...(d as Record<string, unknown>), at: 0 })
      check(stripAt(ambDiag) === stripAt(second.progress?.diagnosis ?? null), '连续两次读取：诊断除 at 外深度相等（读派生稳定）')
      check(before === after, '连续两次读取：消息/任务/用量/设置行数不变（零写入）')

      // 3) waiting_input 35 天：只报等待，不置败、不改状态
      const longAgo = Date.now() - 35 * DAY
      const wait = await mkRun(projectId, { chainKind: 'easy', status: 'waiting_input', updatedAt: longAgo,
        steps: [{ stepKey: 'compose', status: 'waiting_input', title: '合成与交付检查', updatedAt: longAgo }] })
      const waitSession = await mkSession(projectId, { runId: wait.runId })
      const waitDiag = (await detailOf(waitSession)).progress?.diagnosis ?? null
      check(waitDiag?.state === 'waiting' && waitDiag.cause.code === 'waiting_review', '等待审阅 35 天：state=waiting·waiting_review（不置败）')
      check(!!waitDiag?.hang && waitDiag.hang.kind === 'waiting_review' && waitDiag.hang.sinceMs >= 34 * DAY && waitDiag.hang.sinceMs <= 36 * DAY, '等待审阅超过阈值：hang.sinceMs 约 35 天')
      check(!!waitDiag?.facts.some((f) => f.includes('35 天')), '等待审阅事实透出等待天数')

      // 4) running 3 小时无进展：stalled，只建议看运行详情
      const stale = Date.now() - 3 * HOUR
      const stall = await mkRun(projectId, { chainKind: 'easy', status: 'running', updatedAt: stale,
        steps: [{ stepKey: 'images', status: 'running', updatedAt: stale }] })
      const stallSession = await mkSession(projectId, { runId: stall.runId })
      const stallDetail = await detailOf(stallSession)
      check(stallDetail.progress?.diagnosis?.state === 'stalled' && !!stallDetail.progress.diagnosis.suggestions.some((s) => s.id === 'open_run'), 'running 停滞 3 小时 → stalled·建议看运行详情')
      const { pipelineRuns } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const [stallRunAfter] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, stall.runId))
      check(stallRunAfter?.status === 'running', '停滞诊断不改写 run 状态（不自动置败）')

      // 5) 健康 running：诊断为空，不改变既有卡片流
      const fresh = await mkRun(projectId, { chainKind: 'easy', status: 'running' })
      const freshSession = await mkSession(projectId, { runId: fresh.runId })
      check((await detailOf(freshSession)).progress?.diagnosis === null, '健康 running（刚更新）→ diagnosis=null')

      // 6) 已取消：resumeVia=creation_session 且建议就地恢复
      const cancel = await mkRun(projectId, { chainKind: 'easy', status: 'cancelled' })
      const cancelSession = await mkSession(projectId, { runId: cancel.runId })
      const cancelDetail = await detailOf(cancelSession)
      check(cancelDetail.progress?.diagnosis?.cause.code === 'cancelled', '取消的 easy 会话 → cancelled')
      check(cancelDetail.progress?.recovery.resumeVia === 'creation_session', 'easy 会话恢复入口 resumeVia=creation_session')
      const cancelSuggestions = cancelDetail.progress?.diagnosis?.suggestions ?? []
      check(!!cancelSuggestions.some((s) => s.id === 'resume' && s.action === 'open_run' && /退场/.test(s.detail ?? '') && /历史产物/.test(s.label + (s.detail ?? '')) && /自主循环/.test(s.detail ?? '')), '取消的 easy 会话只给只读退场提示（不提供 focus_recovery）')
      check(cancelSuggestions.every((s) => s.action !== 'focus_recovery'), '取消的 easy 会话无 focus_recovery 可点恢复入口')

      // 7) easy 失败且无阻塞：建议 resume；route 失败：resumeVia=run_detail 且无「恢复制作」建议
      const easyFail = await mkRun(projectId, { chainKind: 'easy', status: 'failed', steps: [{ stepKey: 'images', status: 'failed' }] })
      const easyFailSession = await mkSession(projectId, { runId: easyFail.runId })
      const easyFailDetail = await detailOf(easyFailSession)
      const easyFailSug = easyFailDetail.progress?.diagnosis?.suggestions ?? []
      check(easyFailDetail.progress?.diagnosis?.cause.code === 'provider_failed' && !!easyFailSug.some((s) => s.id === 'resume' && s.action === 'open_run' && /退场/.test(s.detail ?? '')), 'easy 失败无阻塞 → provider_failed 且只读退场提示（无 focus_recovery）')
      check(easyFailSug.every((s) => s.action !== 'focus_recovery'), 'easy 失败诊断无 focus_recovery 可点恢复入口')
      const routeFail = await mkRun(projectId, { chainKind: 'route', status: 'failed', steps: [{ stepKey: 'say', status: 'failed' }] })
      const routeFailSession = await mkSession(projectId, { runId: routeFail.runId })
      const routeFailDetail = await detailOf(routeFailSession)
      check(routeFailDetail.progress?.recovery.resumeVia === 'run_detail', 'route 会话恢复入口 resumeVia=run_detail')
      const routeSug = routeFailDetail.progress?.diagnosis?.suggestions ?? []
      check(routeSug.length > 0 && routeSug.every((s) => s.id !== 'resume'), 'route 失败不给出会 409 的会话内恢复建议')
      const routeSuggestionIds = routeSug.map((s) => s.id)
      check(new Set(routeSuggestionIds).size === routeSuggestionIds.length, `route 失败诊断的建议 id 全局唯一（实际：${routeSuggestionIds.join(',')}）`)
      check(routeSuggestionIds.filter((id) => id === 'open_run').length === 1, `route 失败诊断中 open_run 恰好出现一次（实际 ${routeSuggestionIds.filter((id) => id === 'open_run').length} 次）`)

      // 8) 人工驳回 reject:stop：gate_rejected，建议返修/重新规划而不突出续跑
      const gateSnapshot = JSON.stringify({ steps: [{ key: 'compose', gate: { reject: 'stop' } }] })
      const gate = await mkRun(projectId, { chainKind: 'easy', status: 'failed', templateSnapshot: gateSnapshot,
        steps: [{ stepKey: 'compose', status: 'failed', output: JSON.stringify({ gate: { decision: 'reject' } }) }] })
      const gateSession = await mkSession(projectId, { runId: gate.runId })
      const gateDiag = (await detailOf(gateSession)).progress?.diagnosis ?? null
      check(gateDiag?.cause.code === 'gate_rejected', '人工驳回 + gate.reject=stop → gate_rejected')
      check(!!gateDiag?.suggestions.some((s) => s.id === 'rework') && !!gateDiag.suggestions.some((s) => s.id === 'replan' && s.action === 'prefill_replan'), '驳回建议含 rework 与 replan（prefill_replan）')
      check(gateDiag?.suggestions.every((s) => s.id !== 'resume') === true, '驳回不建议整步续跑（避免重复计费）')

      // 8.1) completed 但缺交付：投影把进度状态派生为 failed，诊断据此落到 delivery_missing
      const undelivered = await mkRun(projectId, { chainKind: 'easy', status: 'completed', steps: [{ stepKey: 'compose', status: 'completed' }] })
      const undeliveredSession = await mkSession(projectId, { runId: undelivered.runId })
      const undeliveredDiag = (await detailOf(undeliveredSession)).progress?.diagnosis ?? null
      check(undeliveredDiag?.state === 'failed' && undeliveredDiag.cause.code === 'delivery_missing',
        `completed 但未交付 → 诊断 failed·delivery_missing（实际 state=${String(undeliveredDiag?.state)} code=${String(undeliveredDiag?.cause.code)}）`)

      // 8.2) 配置漂移：纯读函数的分支覆盖，不建库行
      const { diagnoseRun } = await import('../src/services/creation-chat/diagnosis')
      const driftDiag = diagnoseRun({
        run: { chainKind: 'easy', status: 'failed', updatedAt: Date.now() },
        steps: [],
        tasks: [],
        progress: { status: 'failed', review: null, uncertainTasks: [], recovery: { configDrift: [{ service: 'audio', from: 'x', to: null }] } },
      } as never, Date.now())
      check(driftDiag?.cause.code === 'config_drift', `合成输入：已批准配置漂移 → config_drift（实际 ${String(driftDiag?.cause.code)}）`)
      check(driftDiag?.suggestions.some((s) => s.id === 'accept_config_drift') === true, '配置漂移建议含 accept_config_drift（重钉后原地恢复）')

      // 9) 开关：CSTUDIO_DIAGNOSIS=0 时读路径立即隐藏诊断
      process.env.CSTUDIO_DIAGNOSIS = '0'
      check((await detailOf(ambSession)).progress?.diagnosis === null, 'CSTUDIO_DIAGNOSIS=0 → 诊断隐藏（不影响执行闸）')
      delete process.env.CSTUDIO_DIAGNOSIS

      // 10) 会话内重试入口已随轻松创作批准链一并下线：历史会话统一 410 easy_retired，不改动任何状态。
      // 原用例断言「非 easy 运行会话内重试 → not_resumable_in_session 409」；该会话内重试分支随批次②删除。
      const retryRun = await mkRun(projectId, { chainKind: 'route', status: 'failed' })
      const retryHash = 'd'.repeat(64)
      const retrySession = await mkSession(projectId, { runId: retryRun.runId, planHash: retryHash, planRevision: 1, runHistory: '[]' })
      const { retryCreation } = await import('../src/services/creation-chat/execution')
      let retryErr: { code?: unknown; status?: unknown; message?: unknown } | null = null
      try {
        await retryCreation(retrySession, { runId: retryRun.runId, planRevision: 1, planHash: retryHash, idempotencyKey: 'probe-retry-guard-1' })
      } catch (err) {
        retryErr = err as { code?: unknown; status?: unknown; message?: unknown }
      }
      check(retryErr?.code === 'easy_retired' && retryErr?.status === 410 && String(retryErr?.message ?? '').includes('轻松创作批准链已下线'),
        `会话内重试入口已下线：410 easy_retired 中文提示（实际 code=${String(retryErr?.code)} status=${String(retryErr?.status)}）`)
    },

    // ================= start-key：跨会话唯一 + 同会话幂等 + 迁移形态 =================
    'start-key': async () => {
      const { db, sqlite } = await import('../src/db')
      const { creationSessions, pipelineRuns } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      await (await import('../src/db')).initDb()
      const projectId = await mkProject(`probe-start-key-${Date.now()}`)
      const runCount = async (): Promise<number> => (await db.select().from(pipelineRuns)).length
      const takenKey = 'probe-taken-key-01'

      const owner = await mkSession(projectId, { status: 'started', startKey: takenKey })
      const other = await mkSession(projectId, { status: 'draft', planRevision: 1, planHash: 'b'.repeat(64) })
      const beforeRuns = await runCount()
      const { confirmCreation } = await import('../src/services/creation-chat/execution')
      // 原用例经 confirmCreation 触发跨会话启动键冲突/同会话重放；轻松创作批准链已退场，确认入口统一 410。
      // 启动键唯一性仍由下方部分索引与 mapStartKeyConflict 映射断言覆盖；此处钉住确认入口不再写入。
      let conflictCode = 'none'
      try {
        await confirmCreation(other, { planRevision: 1, planHash: 'b'.repeat(64), idempotencyKey: takenKey })
      } catch (err) {
        conflictCode = String((err as { code?: unknown }).code ?? 'other')
      }
      check(conflictCode === 'easy_retired', '已退场的确认入口返回 easy_retired（不再经确认路径写入启动键）')
      const [otherAfter] = await db.select().from(creationSessions).where(eq(creationSessions.id, other))
      check(otherAfter?.status === 'draft', '被拒会话保持原状态（零立项）')
      check((await runCount()) === beforeRuns, '确认入口拒绝零新建 run')

      // 同会话同键重放：确认入口已退场，重放同样拒绝且零新建 run
      const replayRun = await mkRun(projectId, { chainKind: 'easy', status: 'running' })
      const replaySession = await mkSession(projectId, { status: 'started', runId: replayRun.runId, planHash: 'c'.repeat(64), startKey: 'probe-replay-key-1' })
      const beforeReplayRuns = await runCount()
      let replayCode = 'none'
      try {
        await confirmCreation(replaySession, { planRevision: 1, planHash: 'c'.repeat(64), idempotencyKey: 'probe-replay-key-1' })
      } catch (err) {
        replayCode = String((err as { code?: unknown }).code ?? 'other')
      }
      check(replayCode === 'easy_retired' && (await runCount()) === beforeReplayRuns, '已退场的确认入口重放仍拒绝且零新建 run')

      // 唯一索引真实存在且为部分索引
      const rs = await sqlite.execute("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_creation_sessions_start_key'")
      const indexSql = String((rs.rows as unknown as Array<Record<string, unknown>>)[0]?.sql ?? '')
      check(indexSql.includes('UNIQUE') && indexSql.includes('WHERE'), `start_key 索引为 UNIQUE … WHERE（实际：${indexSql}）`)
      check(/start_key`?\s+IS\s+NOT\s+NULL/i.test(indexSql), '部分索引条件为 start_key IS NOT NULL（空键不参与唯一性）')

      // 重复非空键被唯一索引拦截（Drizzle 只透出 outer message，原始约束错误在 cause）
      let dupRejected = false
      let dupMessage = '未抛错'
      try {
        await mkSession(projectId, { startKey: takenKey })
      } catch (err) {
        const e = err as Error & { cause?: Error }
        dupMessage = `${e.message} | cause: ${e.cause?.message ?? ''}`
        dupRejected = /UNIQUE constraint failed: creation_sessions\.start_key/.test(dupMessage)
      }
      check(dupRejected, `重复非空 start_key 插入被唯一索引拒绝（实际：${dupMessage}）`)

      // 并发竞态兜底：Drizzle 把约束错误挂在 cause 链上，映射层必须穿透识别
      const { mapStartKeyConflict } = await import('../src/services/creation-chat/start-key')
      const wrapped = new Error('Failed query: insert into creation_sessions', {
        cause: new Error('SQLITE_CONSTRAINT: UNIQUE constraint failed: creation_sessions.start_key'),
      })
      const mapped = mapStartKeyConflict(wrapped) as { code?: string; status?: number }
      check(mapped.code === 'start_key_conflict' && mapped.status === 409, '唯一约束冲突（cause 链）映射为 start_key_conflict 409')

      // 迁移文件 index-only：只建索引，不动表与数据
      const migration = readFileSync(join(REPO_ROOT, 'apps/server', 'drizzle', '0011_start_key_unique.sql'), 'utf8')
      check(/CREATE UNIQUE INDEX/i.test(migration) && !/CREATE TABLE|ALTER TABLE|INSERT INTO|UPDATE /i.test(migration), '0011 迁移只含唯一索引语句（无建表/改表/回填）')

      // 非空键为 NULL 的会话不受唯一性影响（多个 NULL 可共存）
      let nullOk = true
      try {
        await mkSession(projectId, {})
        await mkSession(projectId, {})
      } catch { nullOk = false }
      check(nullOk, 'start_key 为空的多个会话可共存（部分索引不误伤）')
      void owner
    },
  }

  await runSections({ log, title: 'CREATION-DIAGNOSIS', checker, sections: SECTIONS, runners, cleanup: envCleanup })
}

void main()
