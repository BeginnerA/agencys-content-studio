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

const SECTIONS = ['diagnosis', 'start-key', 'task-retry', 'rework-gates'] as const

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
    steps?: Array<{ stepKey: string; status: string; title?: string; output?: string; updatedAt?: number; actionKey?: string }>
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
        actionKey: s.actionKey ?? 'literal', title: s.title ?? s.stepKey, status: s.status, output: s.output ?? null,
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

    // ================= task-retry：任务级重试的退场闸与画布读侧同源 =================
    'task-retry': async () => {
      const { app } = await import('../src/app')
      const { db } = await import('../src/db')
      const { genTasks, pipelineRuns, pipelineSteps } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { engine } = await import('../src/pipeline/engine')
      const startRun = engine.startRun
      let started = 0
      engine.startRun = ((runId: number) => { void runId; started += 1; return 'started' }) as typeof engine.startRun
      try {
        const projectId = await mkProject(`probe-task-retry-${Date.now()}`)
        const readSix = async (taskId: number, stepId: number, runId: number) => {
          const [task] = await db.select().from(genTasks).where(eq(genTasks.id, taskId))
          const [step] = await db.select().from(pipelineSteps).where(eq(pipelineSteps.id, stepId))
          const [run] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId))
          return {
            taskStatus: task?.status ?? null,
            attempts: task?.attempts ?? null,
            errorMsg: task?.errorMsg ?? null,
            stepStatus: step?.status ?? null,
            runStatus: run?.status ?? null,
            currentStepKey: run?.currentStepKey ?? null,
          }
        }

        // easy 失败 run 的 failed 任务：任务级重试必须在任何写之前 410 easy_retired，六值保持不变
        const easy = await mkRun(projectId, { chainKind: 'easy', status: 'failed', steps: [{ stepKey: 'images', status: 'failed' }] })
        await db.update(pipelineRuns).set({ currentStepKey: 'images' }).where(eq(pipelineRuns.id, easy.runId))
        const easyTaskId = await mkTask(projectId, easy.runId, easy.stepIds[0]!, { status: 'failed', attempts: 2, errorMsg: 'probe easy task failed' })
        const before = await readSix(easyTaskId, easy.stepIds[0]!, easy.runId)
        const easyRes = await app.request(`/api/v1/tasks/${easyTaskId}/retry`, { method: 'POST' })
        const easyBody = await easyRes.json() as { error?: { code?: string; message?: string } }
        const after = await readSix(easyTaskId, easy.stepIds[0]!, easy.runId)
        const unchanged = JSON.stringify(before) === JSON.stringify(after)
        check(
          easyRes.status === 410 &&
            easyBody.error?.code === 'easy_retired' &&
            easyBody.error?.message === '所属运行来自已下线的轻松创作批准链，不再提供任务级重试；历史产物可在运行详情与素材库查看' &&
            unchanged &&
            started === 0,
          `easy 失败 run 的 failed 任务重试 → 410 easy_retired 且零写入（before=${JSON.stringify(before)} after=${JSON.stringify(after)} started=${started}）`,
        )

        // 反向对照：非 easy route 失败 run 的 failed 任务不返回 410，原路径照常重置任务/步骤/run
        const routeRun = await mkRun(projectId, { chainKind: 'route', status: 'failed', steps: [{ stepKey: 'say', status: 'failed' }] })
        const routeTaskId = await mkTask(projectId, routeRun.runId, routeRun.stepIds[0]!, { status: 'failed', attempts: 1, errorMsg: 'probe route task failed' })
        const startedBefore = started
        const routeRes = await app.request(`/api/v1/tasks/${routeTaskId}/retry`, { method: 'POST' })
        const routeBody = await routeRes.json() as { ok?: boolean; error?: { code?: string } }
        const routeAfter = await readSix(routeTaskId, routeRun.stepIds[0]!, routeRun.runId)
        check(
          routeRes.status === 200 &&
            routeBody.ok === true &&
            routeBody.error?.code !== 'easy_retired' &&
            routeAfter.taskStatus === 'pending' &&
            routeAfter.attempts === 0 &&
            routeAfter.errorMsg === null &&
            routeAfter.stepStatus === 'pending' &&
            routeAfter.runStatus === 'queued' &&
            started === startedBefore + 1,
          `非 easy route 失败 run 任务重试不返回 410，原路径照常执行（status=${routeRes.status} state=${JSON.stringify(routeAfter)} started=${started}）`,
        )

        // 画布读侧同源：easy 节点不给出 taskRetry；route 对照组仍给出 taskRetry
        const easyCanvasRun = await mkRun(projectId, { chainKind: 'easy', status: 'failed', steps: [{ stepKey: 'images', status: 'failed' }] })
        // 带真实第三方 taskId 的 failed 任务明确不命中「受理状态不明」判据（真源见 creation-chat/recipe.ts 的 isAmbiguousSubmitted），
        // 否则它会同时被 runAllowsRetry 末尾的 ambiguous 分支关掉，本枚针就验不到轻松创作批准链退场那半条谓词。
        await mkTask(projectId, easyCanvasRun.runId, easyCanvasRun.stepIds[0]!, {
          status: 'failed', attempts: 1, errorMsg: 'probe', taskId: 'probe-easy-canvas-submitted',
        })
        const easyCanvasRes = await app.request(`/api/v1/runs/${easyCanvasRun.runId}/canvas`)
        const easyCanvasBody = await easyCanvasRes.json() as {
          runActions?: Record<string, unknown>
          nodes?: Array<{
            key: string
            actions?: { taskRetry?: { count?: number } | null }
            tasks?: { total?: number; failed?: number; cancelled?: number; ambiguous?: number }
          }>
        }
        const easyCanvasNode = easyCanvasBody.nodes?.find((n) => n.key === 'images')
        check(
          easyCanvasRes.status === 200 && easyCanvasNode?.actions?.taskRetry === null,
          `画布：easy 失败 run 节点 actions.taskRetry === null（实际 ${JSON.stringify(easyCanvasNode?.actions?.taskRetry ?? null)}）`,
        )

        // 同一条任务的反向对照：证明它确实落在可重试集合内（retryables = failed + cancelled 计到 1、ambiguous 计到 0），
        // 于是上一枚 null 只能由轻松创作批准链退场那半条谓词得出，而不是「压根没有可重试任务」或「受理状态不明」顺带关掉。
        const easyCanvasAgg = easyCanvasNode?.tasks
        check(
          easyCanvasRes.status === 200 &&
            easyCanvasAgg?.failed === 1 &&
            easyCanvasAgg?.cancelled === 0 &&
            easyCanvasAgg?.ambiguous === 0,
          `画布：easy 失败 run 节点确有 1 条非状态不明的可重试任务（实际 tasks=${JSON.stringify(easyCanvasAgg ?? null)}）`,
        )

        // 画布 runActions 形状钉：链型代理标记 isCreation 与孤儿字段 resumeNeedsVerification 已从两个读模型收敛掉，
        // 计费确认只由节点自身 tasks.ambiguous 表达、退场态只由 resumeRetired 表达。
        // resumeNeedsVerification 的同名口径仍属于运行详情响应体（由 GET 详情探针钉住），此处只约束画布不再重复下发。
        const easyRunActions = easyCanvasBody.runActions ?? {}
        const raKeys = Object.keys(easyRunActions).sort()
        check(
          easyCanvasRes.status === 200 &&
            !('isCreation' in easyRunActions) &&
            !('resumeNeedsVerification' in easyRunActions) &&
            easyRunActions.resumeRetired === true,
          `画布 runActions 不再下发 isCreation / resumeNeedsVerification，且保留 resumeRetired=true（实际键 [${raKeys.join(',')}]）`,
        )

        const routeCanvasRun = await mkRun(projectId, { chainKind: 'route', status: 'failed', steps: [{ stepKey: 'say', status: 'failed' }] })
        await mkTask(projectId, routeCanvasRun.runId, routeCanvasRun.stepIds[0]!, { status: 'failed', attempts: 1, errorMsg: 'probe' })
        const routeCanvasRes = await app.request(`/api/v1/runs/${routeCanvasRun.runId}/canvas`)
        const routeCanvasBody = await routeCanvasRes.json() as { nodes?: Array<{ key: string; actions?: { taskRetry?: { count?: number } | null } }> }
        const routeCanvasNode = routeCanvasBody.nodes?.find((n) => n.key === 'say')
        check(
          routeCanvasRes.status === 200 && routeCanvasNode?.actions?.taskRetry?.count === 1,
          `画布：route 失败 run 节点仍给出 taskRetry（实际 ${JSON.stringify(routeCanvasNode?.actions?.taskRetry ?? null)}）`,
        )
      } finally {
        engine.startRun = startRun
      }
    },

    // ============ rework-gates：返修写面四道链闸（单步重跑 / 镜头返修 / 重新合成 / 级联）+ 画布同源 ============
    'rework-gates': async () => {
      const { app } = await import('../src/app')
      const { db } = await import('../src/db')
      const { genTasks, pipelineRuns, pipelineSteps } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { engine } = await import('../src/pipeline/engine')
      const startRun = engine.startRun
      let started = 0
      engine.startRun = ((runId: number) => { void runId; started += 1; return 'started' }) as typeof engine.startRun
      try {
        const projectId = await mkProject(`probe-rework-gates-${Date.now()}`)
        // 行级快照（不含 updatedAt：拦截成功路径本就不得触碰任何行，放行对照则必然刷新 updatedAt，零写入断言只用于 easy 侧）
        const rowOf = async (table: typeof pipelineRuns | typeof pipelineSteps | typeof genTasks, id: number): Promise<string> => {
          const [row] = await db.select().from(table).where(eq((table as typeof pipelineRuns).id, id))
          const { updatedAt: _u, ...rest } = (row ?? {}) as Record<string, unknown>
          return JSON.stringify(rest)
        }
        const snapshot = async (runId: number, stepIds: number[], taskIds: number[]): Promise<string> =>
          JSON.stringify({
            run: await rowOf(pipelineRuns, runId),
            steps: await Promise.all(stepIds.map((s) => rowOf(pipelineSteps, s))),
            tasks: await Promise.all(taskIds.map((t) => rowOf(genTasks, t))),
          })
        /** 退场拒绝的形状钉：410 + easy_retired + 「所属运行来自已下线的轻松创作批准链…历史产物可在运行详情与素材库查看」句式 */
        const retired410 = (status: number, body: { error?: { code?: string; message?: string } }): boolean =>
          status === 410 &&
          body.error?.code === 'easy_retired' &&
          String(body.error?.message).startsWith('所属运行来自已下线的轻松创作批准链') &&
          String(body.error?.message).endsWith('；历史产物可在运行详情与素材库查看')
        // 夹具统一带真实第三方 taskId：轻松创作 run 的失败任务因此明确不命中「受理状态不明」判据
        // （真源见 creation-chat/recipe.ts 的 isAmbiguousSubmitted），针只测链身份那半条谓词。
        const snapOf = (key: string) => JSON.stringify({
          key, version: 1, name: 'rework-gates fixture', genre: 'other', inputs: [], defaults: {},
          steps: [
            { key: 'images', action: 'ai_image', title: '生成画面', inputs: {} },
            { key: 'compose', action: 'ffmpeg_merge', title: '合成', inputs: {}, after: ['images'] },
          ],
        })
        // route 对照分两类：POST 重跑/重新合成类不带快照（模板不可读时路由级预检跳过，针只测链闸差异）；
        // 级联预览与画布类必须带可解析快照（computeChainKeys 无快照直接 bad_chain）。
        const mkGateRun = async (
          chainKind: 'easy' | 'route',
          opts: { snapshot?: boolean } = {},
        ): Promise<{ runId: number; imageStepId: number; composeStepId: number; taskId: number }> => {
          const snapshot = chainKind === 'easy' ? (opts.snapshot ?? true) : (opts.snapshot ?? false)
          const { runId, stepIds } = await mkRun(projectId, {
            chainKind, status: 'completed',
            templateSnapshot: snapshot ? snapOf(chainKind === 'easy' ? 'easy-video' : 'm70-fixture-episode') : undefined,
            steps: [
              { stepKey: 'images', status: 'succeeded', actionKey: 'ai_image' },
              { stepKey: 'compose', status: 'succeeded', actionKey: 'ffmpeg_merge' },
            ],
          })
          const taskId = await mkTask(projectId, runId, stepIds[0]!, {
            status: 'succeeded', attempts: 1, taskId: `probe-gates-${chainKind}-submitted`, params: JSON.stringify({ shotId: 's1' }),
          })
          return { runId, imageStepId: stepIds[0]!, composeStepId: stepIds[1]!, taskId }
        }

        // ---- 闸一：单步重跑 POST /runs/:id/steps/:stepKey/rerun ----
        const g1 = await mkGateRun('easy')
        const g1Before = await snapshot(g1.runId, [g1.imageStepId, g1.composeStepId], [g1.taskId])
        const g1Started = started
        const g1Res = await app.request(`/api/v1/runs/${g1.runId}/steps/images/rerun`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
        const g1Body = await g1Res.json() as { error?: { code?: string; message?: string } }
        const g1After = await snapshot(g1.runId, [g1.imageStepId, g1.composeStepId], [g1.taskId])
        check(
          retired410(g1Res.status, g1Body) && g1Before === g1After && started === g1Started,
          `闸一 easy 单步重跑 → 410 easy_retired 且 run/步骤/任务全行不变、零启动（status=${g1Res.status} code=${String(g1Body.error?.code)} started=${started}/${g1Started} 不变=${g1Before === g1After}）`,
        )
        const r1 = await mkGateRun('route')
        const r1Started = started
        const r1Res = await app.request(`/api/v1/runs/${r1.runId}/steps/images/rerun`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
        const r1Run = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, r1.runId)))[0]!
        const r1Step = (await db.select().from(pipelineSteps).where(eq(pipelineSteps.id, r1.imageStepId)))[0]!
        check(
          r1Res.status === 200 && r1Run.status === 'queued' && r1Step.status === 'pending' && started === r1Started + 1,
          `闸一反向对照 route 单步重跑照常放行（status=${r1Res.status} run=${r1Run.status} step=${r1Step.status} started=${started}）`,
        )

        // ---- 闸二：重新合成 POST /runs/:id/recompose ----
        const g2 = await mkGateRun('easy')
        const g2Before = await snapshot(g2.runId, [g2.imageStepId, g2.composeStepId], [g2.taskId])
        const g2Started = started
        const g2Res = await app.request(`/api/v1/runs/${g2.runId}/recompose`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ step_key: 'compose' }) })
        const g2Body = await g2Res.json() as { error?: { code?: string; message?: string } }
        const g2After = await snapshot(g2.runId, [g2.imageStepId, g2.composeStepId], [g2.taskId])
        check(
          retired410(g2Res.status, g2Body) && g2Before === g2After && started === g2Started,
          `闸二 easy 重新合成 → 410 easy_retired 且全行不变、零启动（status=${g2Res.status} code=${String(g2Body.error?.code)} started=${started}/${g2Started} 不变=${g2Before === g2After}）`,
        )
        const r2 = await mkGateRun('route')
        const r2Started = started
        const r2Res = await app.request(`/api/v1/runs/${r2.runId}/recompose`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ step_key: 'compose' }) })
        const r2Run = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, r2.runId)))[0]!
        const r2Step = (await db.select().from(pipelineSteps).where(eq(pipelineSteps.id, r2.composeStepId)))[0]!
        check(
          r2Res.status === 200 && r2Run.status === 'queued' && r2Step.status === 'pending' && started === r2Started + 1,
          `闸二反向对照 route 重新合成照常放行（status=${r2Res.status} run=${r2Run.status} step=${r2Step.status} started=${started}）`,
        )

        // ---- 闸三：级联重跑 GET/POST /runs/:id/steps/:stepKey/rerun-cascade ----
        const g3 = await mkGateRun('easy')
        const g3Before = await snapshot(g3.runId, [g3.imageStepId, g3.composeStepId], [g3.taskId])
        const g3Started = started
        const g3Get = await app.request(`/api/v1/runs/${g3.runId}/steps/images/rerun-cascade`, { method: 'GET' })
        const g3GetBody = await g3Get.json() as { error?: { code?: string; message?: string } }
        const g3Post = await app.request(`/api/v1/runs/${g3.runId}/steps/images/rerun-cascade`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
        const g3PostBody = await g3Post.json() as { error?: { code?: string; message?: string } }
        const g3After = await snapshot(g3.runId, [g3.imageStepId, g3.composeStepId], [g3.taskId])
        check(
          retired410(g3Get.status, g3GetBody) && retired410(g3Post.status, g3PostBody) && g3Before === g3After && started === g3Started,
          `闸三 easy 级联预览与执行同落点 → 双 410 easy_retired 且全行不变（get=${g3Get.status}/${String(g3GetBody.error?.code)} post=${g3Post.status}/${String(g3PostBody.error?.code)} started=${started}/${g3Started} 不变=${g3Before === g3After}）`,
        )
        const r3 = await mkGateRun('route', { snapshot: true })
        const r3Get = await app.request(`/api/v1/runs/${r3.runId}/steps/images/rerun-cascade`, { method: 'GET' })
        const r3GetBody = await r3Get.json() as { chain?: Array<{ stepKey: string }> }
        check(
          r3Get.status === 200 && JSON.stringify(r3GetBody.chain?.map((c) => c.stepKey)) === JSON.stringify(['images', 'compose']),
          `闸三反向对照 route 级联预览照常给出级联集合（status=${r3Get.status} chain=${JSON.stringify(r3GetBody.chain?.map((c) => c.stepKey) ?? null)}）`,
        )

        // ---- 闸四：镜头批量返修 resetShotsForRework（会话侧入口属后续单，此处钉共享原语本身）----
        const g4 = await mkGateRun('easy')
        const g4Before = await snapshot(g4.runId, [g4.imageStepId, g4.composeStepId], [g4.taskId])
        const { resetShotsForRework } = await import('../src/services/shot/reset')
        const g4Err = await resetShotsForRework(g4.runId, [{ stepKey: 'images', shots: [{ shotId: 's1', prompt: 'x' }] }], { allowCreation: true }).then(() => null, (e: unknown) => e as { code?: string; status?: number; message?: string })
        const g4After = await snapshot(g4.runId, [g4.imageStepId, g4.composeStepId], [g4.taskId])
        check(
          g4Err?.code === 'easy_retired' && g4Err?.status === 410 && String(g4Err?.message).startsWith('所属运行来自已下线的轻松创作批准链') && g4Before === g4After,
          `闸四 easy 批量返修在 allowCreation=true 下仍 410 easy_retired 且全行不变（code=${String(g4Err?.code)} status=${String(g4Err?.status)} 不变=${g4Before === g4After}）`,
        )
        const r4 = await mkGateRun('route')
        const r4Err = await resetShotsForRework(r4.runId, [{ stepKey: 'images', shots: [{ shotId: 'ghost', prompt: 'x' }] }], { allowCreation: true }).then(() => null, (e: unknown) => e as { code?: string })
        check(r4Err?.code === 'no_task', `闸四反向对照 route 返修过链闸后继续走既有校验（幽灵镜头得 no_task，实际 ${String(r4Err?.code)}）`)

        // ---- 闸五：对白重新合成 resetDialogueForRecompose（easy 拒绝 + route 原语对照）----
        // 会话侧 recomposeCreation 的对白分支要求 recipeOf(run) 非空，而 recipeOf 对 route run 按链身份恒 null
        // （真源 creation-chat/recipe.ts），故「会话侧对白重合成 + 引擎启动一次」在 route 链上没有可达夹具——此面登记无覆盖；
        // 本针直接钉共享原语：easy 在任何写之前 410，route 的重置语义（转写/合成双 pending、清产出、run 回 queued、
        // ASR 任务保留不归零）逐位不变。原语自身从不启动引擎，started 计数只钉「拒绝路径零启动」一侧。
        const mkDialogueRun = async (chainKind: 'easy' | 'route'): Promise<{ runId: number; captionsStepId: number; composeStepId: number; taskId: number }> => {
          const { runId, stepIds } = await mkRun(projectId, {
            chainKind, status: 'completed',
            steps: [
              { stepKey: 'captions', status: 'succeeded', actionKey: 'dialogue_subtitle' },
              { stepKey: 'compose', status: 'succeeded', actionKey: 'ffmpeg_merge' },
            ],
          })
          const taskId = await mkTask(projectId, runId, stepIds[0]!, { kind: 'asr', status: 'succeeded', attempts: 1, resultAssetId: null, params: JSON.stringify({ shotId: 's1' }) })
          return { runId, captionsStepId: stepIds[0]!, composeStepId: stepIds[1]!, taskId }
        }
        const { resetDialogueForRecompose } = await import('../src/services/shot/reset')
        const g6 = await mkDialogueRun('easy')
        const g6Before = await snapshot(g6.runId, [g6.captionsStepId, g6.composeStepId], [g6.taskId])
        const g6Started = started
        const g6Err = await resetDialogueForRecompose(g6.runId).then(() => null, (e: unknown) => e as { code?: string; status?: number; message?: string })
        const g6After = await snapshot(g6.runId, [g6.captionsStepId, g6.composeStepId], [g6.taskId])
        check(
          g6Err?.code === 'easy_retired' && g6Err?.status === 410 && String(g6Err?.message).startsWith('所属运行来自已下线的轻松创作批准链') && g6Before === g6After && started === g6Started,
          `闸五 easy 对白重合成 → 410 easy_retired 且 run/步骤/任务全行不变、零启动（code=${String(g6Err?.code)} status=${String(g6Err?.status)} 不变=${g6Before === g6After} started=${started}/${g6Started}）`,
        )
        const r6 = await mkDialogueRun('route')
        const r6Ok = await resetDialogueForRecompose(r6.runId).then((v) => v, () => null)
        const r6Run = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, r6.runId)))[0]!
        const r6Captions = (await db.select().from(pipelineSteps).where(eq(pipelineSteps.id, r6.captionsStepId)))[0]!
        const r6Compose = (await db.select().from(pipelineSteps).where(eq(pipelineSteps.id, r6.composeStepId)))[0]!
        const r6Task = (await db.select().from(genTasks).where(eq(genTasks.id, r6.taskId)))[0]!
        check(
          r6Ok?.runId === r6.runId && r6Run.status === 'queued' && r6Captions.status === 'pending' && r6Captions.output === null && r6Compose.status === 'pending' && r6Task.status === 'succeeded' && r6Task.attempts === 1,
          `闸五反向对照 route 对白重置逐位不变：转写/合成双 pending 且清产出、run 回 queued、ASR 任务保留不归零（run=${r6Run.status} captions=${r6Captions.status}/${String(r6Captions.output)} compose=${r6Compose.status} asr=${r6Task.status}/${r6Task.attempts}）`,
        )

        // ---- 画布读模型同源：easy 节点 rerun/recompose 关闭并带退场文案；route 对照保持放行 ----
        const g5 = await mkGateRun('easy')
        const g5Canvas = await app.request(`/api/v1/runs/${g5.runId}/canvas`)
        const g5Body = await g5Canvas.json() as { nodes?: Array<{ key: string; actions?: { rerun?: { allowed?: boolean; reason?: string | null } | null; recompose?: { allowed?: boolean; reason?: string | null } | null } }> }
        const g5Node = g5Body.nodes?.find((n) => n.key === 'images')
        const g5ComposeNode = g5Body.nodes?.find((n) => n.key === 'compose')
        check(
          g5Canvas.status === 200 &&
            g5Node?.actions?.rerun?.allowed === false &&
            String(g5Node?.actions?.rerun?.reason).includes('已下线的轻松创作批准链') &&
            String(g5Node?.actions?.rerun?.reason).includes('不再提供单步重跑或重新合成'),
          `画布同源 easy 节点 rerun 关闭并给退场文案（allowed=${String(g5Node?.actions?.rerun?.allowed)} reason=${String(g5Node?.actions?.rerun?.reason)}）`,
        )
        check(
          g5ComposeNode?.actions?.recompose?.allowed === false && String(g5ComposeNode?.actions?.recompose?.reason).includes('已下线的轻松创作批准链'),
          `画布同源 easy ffmpeg_merge 节点 recompose 同步关闭（allowed=${String(g5ComposeNode?.actions?.recompose?.allowed)} reason=${String(g5ComposeNode?.actions?.recompose?.reason)}）`,
        )
        const r5 = await mkGateRun('route', { snapshot: true })
        const r5Canvas = await app.request(`/api/v1/runs/${r5.runId}/canvas`)
        const r5Body = await r5Canvas.json() as { nodes?: Array<{ key: string; actions?: { rerun?: { allowed?: boolean } | null; recompose?: { allowed?: boolean } | null } }> }
        const r5Node = r5Body.nodes?.find((n) => n.key === 'images')
        const r5ComposeNode = r5Body.nodes?.find((n) => n.key === 'compose')
        check(
          r5Canvas.status === 200 && r5Node?.actions?.rerun?.allowed === true && r5ComposeNode?.actions?.recompose?.allowed === true,
          `画布同源反向对照 route 节点 rerun/recompose 仍放行（rerun=${String(r5Node?.actions?.rerun?.allowed)} recompose=${String(r5ComposeNode?.actions?.recompose?.allowed)}）`,
        )
      } finally {
        engine.startRun = startRun
      }
    },
  }

  await runSections({ log, title: 'CREATION-DIAGNOSIS', checker, sections: SECTIONS, runners, cleanup: envCleanup })
}

void main()
