/**
 * 交付终态步骤健康探针（全成功 / 设计内择优重试 / 真实阻塞降级 / 无可用产物）——离线零付费。
 * 手动执行：cd apps/server && npx tsx scripts/probe-run-terminal.ts
 * 隔离策略：isolatedEnv 先于任何 src 动态导入；不触网、不建真实 run、不写真实 DB。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { isolatedEnv, makeChecker, runSections, REPO_ROOT } from './probe-lib'

const { cleanup } = isolatedEnv('run-terminal', { bridge: ['templates', 'prompts'] })
const SECTIONS = ['delivery', 'reentry', 'template-semantics', 'delivery-skipped'] as const

let sequence = 0
type Summary = {
  termination: 'delivered'
  goal: string
  max_steps: number
  steps: number
  rounds: number
  model_calls: number
  delivery: { asset_ids: number[]; summary: string } | null
  tool_events: Array<Record<string, unknown>>
  budget_block: null
  error: null
}

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-run-terminal')
const checker = makeChecker(log)
const check = checker.check

await runSections({
  log,
  title: 'RUN-TERMINAL',
  checker,
  cleanup,
  sections: SECTIONS,
  registry: async () => {
    const { initDb } = await import('../src/db')
    await initDb()
  },
  runners: {
    delivery: async () => {
      const { db } = await import('../src/db')
      const { assets, creationSessions, pipelineRuns, pipelineSteps, projects } = await import('../src/db/schema')
      const { and, eq, isNull } = await import('drizzle-orm')
      const { persistAgentDelivery } = await import('../src/services/creation-chat/planning-agent-delivery')
      const { creationDetail } = await import('../src/services/creation-chat/store')
      const { writeTextAsset } = await import('../src/services/storage')
      const { stepHealthLabel } = await import('../../web/src/lib/format')

      const baseSummary = (assetId: number): Summary => ({
        termination: 'delivered',
        goal: 'probe-terminal',
        max_steps: 20,
        steps: 3,
        rounds: 2,
        model_calls: 2,
        delivery: { asset_ids: [assetId], summary: 'delivery summary' },
        tool_events: [],
        budget_block: null,
        error: null,
      })

      const seedCase = async (): Promise<{ pid: number; sid: number; runId: number; assetId: number }> => {
        const t = Date.now()
        const [project] = await db
          .insert(projects)
          .values({ name: `terminal-${++sequence}`, genre: 'other', templateKey: 'easy-video', status: 'draft', brief: 'b', tags: '[]', settings: '{}', createdAt: t, updatedAt: t })
          .returning()
        const [run] = await db
          .insert(pipelineRuns)
          .values({ projectId: project!.id, templateKey: 'agent-loop', chainKind: 'route', status: 'running', input: JSON.stringify({ goal: 'probe-terminal' }), templateSnapshot: '{}', createdAt: t, updatedAt: t })
          .returning()
        const [session] = await db
          .insert(creationSessions)
          .values({ projectId: project!.id, requestKey: `terminal-req-${++sequence}-${t}`, status: 'planning', agentMode: 1, planRevision: 1, runHistory: '[]', createdAt: t, updatedAt: t })
          .returning()
        const asset = await writeTextAsset(project!.id, { name: 'delivered.txt', content: 'ok', purpose: 'text', runId: run!.id })
        return { pid: project!.id, sid: session!.id, runId: run!.id, assetId: asset.id }
      }

      const addStep = async (runId: number, seq: number, stepKey: string, actionKey: string, status: string, output: string | null): Promise<void> => {
        const t = Date.now()
        await db.insert(pipelineSteps).values({ runId, seq, stepKey, actionKey, title: stepKey, status, output, error: status === 'failed' ? 'boom' : null, createdAt: t, updatedAt: t })
      }

      const deliver = async (seed: { pid: number; sid: number; runId: number }, assetIds: number[]): Promise<{ summary: Record<string, unknown>; progress: unknown }> => {
        const [run] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, seed.runId))
        const [claimed] = await db.select().from(creationSessions).where(eq(creationSessions.id, seed.sid))
        const base = baseSummary(assetIds[0] ?? 0)
        await persistAgentDelivery({
          sessionId: seed.sid,
          claimed: claimed!,
          run: run!,
          delivery: { asset_ids: assetIds, summary: base.delivery!.summary },
          runSummary: { ...base, delivery: { asset_ids: assetIds, summary: base.delivery!.summary } },
        })
        const [updated] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, seed.runId))
        const detail = await creationDetail(seed.sid)
        return { summary: JSON.parse(updated?.summary ?? '{}') as Record<string, unknown>, progress: detail.progress }
      }

      // ① 全步骤成功：不降级、无失败步骤、有可用产物
      const ok = await seedCase()
      await addStep(ok.runId, 1, 'generate_text:ok', 'ai_text', 'succeeded', JSON.stringify({ asset_ids: [ok.assetId] }))
      await addStep(ok.runId, 2, 'compose:ok', 'ffmpeg_merge', 'succeeded', JSON.stringify({ asset_ids: [] }))
      const okOut = await deliver(ok, [ok.assetId])
      const okHealth = okOut.summary.step_health as Record<string, unknown>
      const okProgress = okOut.progress as { stepHealth?: Record<string, unknown> }
      check(okHealth.failed_step_count === 0 && okHealth.blocking_failed_step_count === 0 && okHealth.retry_recovered_step_count === 0 && okHealth.degraded === false && okHealth.has_usable_artifact === true, '全步骤成功：summary.step_health 无失败、不降级、有可用产物')
      check(okProgress.stepHealth?.degraded === false && okProgress.stepHealth?.has_usable_artifact === true, '全步骤成功：投影 progress.stepHealth 与 summary 同源')
      check(stepHealthLabel(okHealth as never) === null, '全步骤成功：界面降级标签不渲染')

      // ② 设计内择优重试：失败步骤同工具族已有成功产物 → 不计「需处理」、不算降级
      const retry = await seedCase()
      await addStep(retry.runId, 1, 'generate_audio:bad1', 'tts', 'failed', null)
      await addStep(retry.runId, 2, 'generate_audio:bad2', 'tts', 'failed', null)
      await addStep(retry.runId, 3, 'generate_audio:ok', 'tts', 'succeeded', JSON.stringify({ asset_ids: [retry.assetId] }))
      await addStep(retry.runId, 4, 'generate_text:ok', 'ai_text', 'succeeded', JSON.stringify({ asset_ids: [retry.assetId] }))
      const retryOut = await deliver(retry, [retry.assetId])
      const retryHealth = retryOut.summary.step_health as Record<string, unknown>
      const retryProgress = retryOut.progress as { stepHealth?: Record<string, unknown> }
      check(retryHealth.failed_step_count === 2 && retryHealth.blocking_failed_step_count === 0 && retryHealth.retry_recovered_step_count === 2 && retryHealth.degraded === false && retryHealth.has_usable_artifact === true && Array.isArray(retryHealth.retry_recovered_step_keys) && (retryHealth.retry_recovered_step_keys as string[]).join(',') === 'generate_audio:bad1,generate_audio:bad2', '设计内择优重试：失败计入 failed_step_count 但阻塞=0、不降级（同工具族已有成功产物）')
      check(retryProgress.stepHealth?.blocking_failed_step_count === 0 && retryProgress.stepHealth?.degraded === false, '设计内择优重试：投影 blocking=0 不计需处理')
      check(stepHealthLabel(retryHealth as never) === null, '设计内择优重试：界面不显示降级标签')

      // ③ 部分步骤失败但有可用产物（真实阻塞降级）：结构化失败事实 + 降级标签
      const degraded = await seedCase()
      await addStep(degraded.runId, 1, 'generate_video:bad', 'ai_video', 'failed', null)
      await addStep(degraded.runId, 2, 'generate_audio:bad', 'tts', 'failed', null)
      await addStep(degraded.runId, 3, 'generate_audio:ok', 'tts', 'succeeded', JSON.stringify({ asset_ids: [degraded.assetId] }))
      await addStep(degraded.runId, 4, 'compose:ok', 'ffmpeg_merge', 'succeeded', JSON.stringify({ asset_ids: [degraded.assetId] }))
      const degradedOut = await deliver(degraded, [degraded.assetId])
      const degradedHealth = degradedOut.summary.step_health as Record<string, unknown>
      const degradedProgress = degradedOut.progress as { stepHealth?: Record<string, unknown> }
      check(degradedHealth.failed_step_count === 2 && degradedHealth.blocking_failed_step_count === 1 && degradedHealth.retry_recovered_step_count === 1 && (degradedHealth.blocking_failed_step_keys as string[]).join(',') === 'generate_video:bad' && (degradedHealth.failed_step_keys as string[]).join(',') === 'generate_video:bad,generate_audio:bad' && degradedHealth.degraded === true && degradedHealth.has_usable_artifact === true, '真实阻塞降级：summary step_health 记失败步数/stepKey/阻塞与设计内分档/有可用产物')
      check(degradedProgress.stepHealth?.blocking_failed_step_count === 1 && degradedProgress.stepHealth?.failed_step_count === 2 && degradedProgress.stepHealth?.degraded === true, '真实阻塞降级：投影 progress.stepHealth 与 summary 同源（界面可读）')
      check(stepHealthLabel(degradedHealth as never) === '2 步未成功·阻塞 1 步·已降级', '真实阻塞降级：界面标签读数含阻塞原因')

      // ④ 失败且无可用产物：degraded=true、has_usable_artifact=false
      const noArtifact = await seedCase()
      await addStep(noArtifact.runId, 1, 'generate_video:bad', 'ai_video', 'failed', null)
      const noArtifactOut = await deliver(noArtifact, [999999])
      const noArtifactHealth = noArtifactOut.summary.step_health as Record<string, unknown>
      check(noArtifactHealth.failed_step_count === 1 && noArtifactHealth.blocking_failed_step_count === 1 && noArtifactHealth.has_usable_artifact === false && noArtifactHealth.degraded === true && (noArtifactHealth.blocking_failed_step_keys as string[]).join(',') === 'generate_video:bad', '失败且无可用产物：summary 结构化记录阻塞失败与 has_usable_artifact=false')
      check(stepHealthLabel(noArtifactHealth as never) === '1 步未成功·阻塞 1 步·无可用产物·已降级', '失败且无可用产物：界面标签读数含阻塞与无可用产物原因')
      const [runRow] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, noArtifact.runId))
      check(runRow?.status === 'completed' && runRow?.error === null, '交付事务仍以 completed 收口（降级事实由 summary.step_health 承载，不靠 error 文本）')

      // 交付消息仍落库且会话绑定 run（既有契约不回退）
      const detailNoArt = await creationDetail(noArtifact.sid)
      const noArtMessages = detailNoArt.messages as unknown as Array<{ payload?: Record<string, unknown> }>
      const runMsg = noArtMessages.find((m) => m.payload?.kind === 'run')
      check(detailNoArt.session.status === 'started' && detailNoArt.session.runId === noArtifact.runId && runMsg?.payload?.termination === 'delivered', '既有交付落库契约保持（会话 started、绑定 run、kind:run 消息）')
      const assetCount = await db
        .select()
        .from(assets)
        .where(and(eq(assets.projectId, noArtifact.pid), isNull(assets.deletedAt)))
      check(assetCount.length >= 1, '交付资产仍归属项目（has_usable_artifact=false 仅因本轮未交付真实资产）')
    },

    reentry: async () => {
      const { db } = await import('../src/db')
      const { creationSessions, pipelineRuns, pipelineSteps, projects } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { persistAgentLoopReentryDelivery } = await import('../src/services/creation-chat/planning-agent-delivery')
      const { writeTextAsset } = await import('../src/services/storage')
      const t = Date.now()
      const [project] = await db
        .insert(projects)
        .values({ name: `terminal-reentry-${++sequence}`, genre: 'other', templateKey: 'easy-video', status: 'active', brief: 'b', tags: '[]', settings: '{}', createdAt: t, updatedAt: t })
        .returning()
      const [run] = await db.insert(pipelineRuns).values({ projectId: project!.id, templateKey: 'agent-loop', chainKind: 'route', status: 'running', input: '{}', templateSnapshot: '{}', createdAt: t, updatedAt: t }).returning()
      const [session] = await db
        .insert(creationSessions)
        .values({ projectId: project!.id, requestKey: `terminal-reentry-${++sequence}`, status: 'draft', agentMode: 1, planRevision: 1, runHistory: '[]', createdAt: t, updatedAt: t })
        .returning()
      const asset = await writeTextAsset(project!.id, { name: 'reentry.txt', content: 'ok', purpose: 'text', runId: run!.id })
      await db.insert(pipelineSteps).values([
        { runId: run!.id, seq: 1, stepKey: 'generate_video:bad', actionKey: 'ai_video', title: 'v', status: 'failed', error: 'bad', createdAt: t, updatedAt: t },
        { runId: run!.id, seq: 2, stepKey: 'generate_text:ok', actionKey: 'ai_text', title: 't', status: 'succeeded', output: JSON.stringify({ asset_ids: [asset.id] }), createdAt: t, updatedAt: t },
      ])
      await persistAgentLoopReentryDelivery({
        sessionId: session!.id,
        run: (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, run!.id)))[0]!,
        delivery: { asset_ids: [asset.id], summary: 'reentry' },
        runSummary: {
          termination: 'delivered',
          goal: 'reentry',
          max_steps: 20,
          steps: 2,
          rounds: 1,
          model_calls: 1,
          delivery: { asset_ids: [asset.id], summary: 'reentry' },
          tool_events: [],
          budget_block: null,
          error: null,
        },
      })
      const [updated] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, run!.id))
      const health = (JSON.parse(updated?.summary ?? '{}') as { step_health?: Record<string, unknown> }).step_health
      check(health?.failed_step_count === 1 && health?.blocking_failed_step_count === 1 && health?.degraded === true && health?.has_usable_artifact === true, '自愈再入交付同样在 summary 结构化聚合 step_health（降级不可静默）')
    },

    'template-semantics': async () => {
      const engineSrc = readFileSync(join(REPO_ROOT, 'apps', 'server', 'src', 'pipeline', 'engine.ts'), 'utf8')
      check(/const allDone = template\.steps\.every\(\(s\) => \{[\s\S]*?\['succeeded', 'skipped'\]\.includes\(r\.status\)/.test(engineSrc), '模板链 completed 仅当全部步骤 succeeded/skipped（与 agent 链 step_health 降级口径同批钉住）')
      const deliverySrc = readFileSync(join(REPO_ROOT, 'apps', 'server', 'src', 'services', 'creation-chat', 'planning-agent-delivery.ts'), 'utf8')
      check(deliverySrc.includes('step_health') && deliverySrc.includes('summarizeStepHealth') && deliverySrc.includes('stepHealthOf'), 'agent 交付终态在落库事务内聚合步骤态（单点落点）')
    },

    'delivery-skipped': async () => {
      const { db } = await import('../src/db')
      const { creationSessions, pipelineRuns, pipelineSteps, projects } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { persistAgentDelivery } = await import('../src/services/creation-chat/planning-agent-delivery')
      const { writeTextAsset } = await import('../src/services/storage')
      const { app } = await import('../src/app')

      const baseSummary = (assetId: number): Summary => ({
        termination: 'delivered',
        goal: 'probe-terminal-skip',
        max_steps: 20,
        steps: 3,
        rounds: 2,
        model_calls: 2,
        delivery: { asset_ids: [assetId], summary: 'delivery summary' },
        tool_events: [],
        budget_block: null,
        error: null,
      })
      const seedCase = async (): Promise<{ pid: number; sid: number; runId: number; assetId: number }> => {
        const t = Date.now()
        const [project] = await db
          .insert(projects)
          .values({ name: `terminal-skip-${++sequence}`, genre: 'other', templateKey: 'easy-video', status: 'draft', brief: 'b', tags: '[]', settings: '{}', createdAt: t, updatedAt: t })
          .returning()
        const [run] = await db
          .insert(pipelineRuns)
          .values({ projectId: project!.id, templateKey: 'agent-loop', chainKind: 'route', status: 'running', input: JSON.stringify({ goal: 'probe-terminal-skip' }), templateSnapshot: '{}', createdAt: t, updatedAt: t })
          .returning()
        const [session] = await db
          .insert(creationSessions)
          .values({ projectId: project!.id, requestKey: `terminal-skip-req-${++sequence}-${t}`, status: 'planning', agentMode: 1, planRevision: 1, runHistory: '[]', createdAt: t, updatedAt: t })
          .returning()
        const asset = await writeTextAsset(project!.id, { name: 'delivered-skip.txt', content: 'ok', purpose: 'text', runId: run!.id })
        return { pid: project!.id, sid: session!.id, runId: run!.id, assetId: asset.id }
      }
      const addStep = async (runId: number, seq: number, stepKey: string, actionKey: string, status: string, output: string | null): Promise<void> => {
        const t = Date.now()
        await db.insert(pipelineSteps).values({ runId, seq, stepKey, actionKey, title: stepKey, status, output, error: status === 'failed' ? 'boom' : null, createdAt: t, updatedAt: t })
      }
      const deliver = async (seed: { pid: number; sid: number; runId: number }, assetIds: number[]): Promise<Record<string, unknown>> => {
        const [run] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, seed.runId))
        const [claimed] = await db.select().from(creationSessions).where(eq(creationSessions.id, seed.sid))
        const base = baseSummary(assetIds[0] ?? 0)
        await persistAgentDelivery({
          sessionId: seed.sid,
          claimed: claimed!,
          run: run!,
          delivery: { asset_ids: assetIds, summary: base.delivery!.summary },
          runSummary: { ...base, delivery: { asset_ids: assetIds, summary: base.delivery!.summary } },
        })
        const [updated] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, seed.runId))
        return JSON.parse(updated?.summary ?? '{}') as Record<string, unknown>
      }
      const restHealthOf = async (runId: number): Promise<{ status: number; health: Record<string, unknown> | null }> => {
        const res = await app.request(`/api/v1/runs/${runId}`)
        const body = res.status === 200 ? ((await res.json()) as { run?: { summary?: { step_health?: Record<string, unknown> } } }) : null
        return { status: res.status, health: body?.run?.summary?.step_health ?? null }
      }
      const sameSkippedHealth = (stored: Record<string, unknown> | null, rest: Record<string, unknown> | null): boolean => !!stored && !!rest && ['skipped_step_count', 'skipped_step_keys', 'skipped_reason_counts', 'degraded'].every((key) => JSON.stringify(stored[key]) === JSON.stringify(rest[key]))

      // 正例：故意按非 seq 顺序插入；交付步 seq=3 skipped 先插，旧写路径按 DB 返回末行取交付步会误判
      const skippedSeed = await seedCase()
      await addStep(skippedSeed.runId, 3, 'compose:final', 'ffmpeg_merge', 'skipped', JSON.stringify({ asset_ids: [], skipped: { reason: 'when_condition', at: Date.now() } }))
      await addStep(skippedSeed.runId, 1, 'generate_text:ok', 'ai_text', 'succeeded', JSON.stringify({ asset_ids: [skippedSeed.assetId] }))
      await addStep(skippedSeed.runId, 2, 'generate_audio:ok', 'tts', 'succeeded', JSON.stringify({ asset_ids: [] }))
      const skippedStored = (await deliver(skippedSeed, [skippedSeed.assetId])).step_health as Record<string, unknown> | null
      const skippedRest = await restHealthOf(skippedSeed.runId)
      const persistedSkipOk = skippedStored?.degraded === true && typeof skippedStored?.skipped_step_count === 'number' && skippedStored.skipped_step_count >= 1 && (skippedStored?.skipped_reason_counts as Record<string, number> | undefined)?.when_condition === 1
      const restSameOk = skippedRest.status === 200 && sameSkippedHealth(skippedStored, skippedRest.health)

      // 负例：交付步 seq=3 succeeded 先插、中间步 seq=2 skipped 后插 ⇒ 必须不降级
      const negSeed = await seedCase()
      await addStep(negSeed.runId, 3, 'compose:final', 'ffmpeg_merge', 'succeeded', JSON.stringify({ asset_ids: [] }))
      await addStep(negSeed.runId, 1, 'generate_text:ok', 'ai_text', 'succeeded', JSON.stringify({ asset_ids: [negSeed.assetId] }))
      await addStep(negSeed.runId, 2, 'generate_audio:variant', 'tts', 'skipped', JSON.stringify({ asset_ids: [], skipped: { reason: 'when_condition', at: Date.now() } }))
      const negStored = (await deliver(negSeed, [negSeed.assetId])).step_health as Record<string, unknown> | null
      const negRest = await restHealthOf(negSeed.runId)
      const negativeOk = negStored?.degraded === false && negStored?.skipped_step_count === 1 && (negStored?.skipped_reason_counts as Record<string, number> | undefined)?.when_condition === 1 && negRest.status === 200 && sameSkippedHealth(negStored, negRest.health)

      const collectTs = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
          const full = join(dir, entry.name)
          return entry.isDirectory() ? collectTs(full) : entry.name.endsWith('.ts') ? [full] : []
        })
      const skippedWriterFiles = [
        ...new Set(
          collectTs(join(REPO_ROOT, 'apps/server/src')).flatMap((file) =>
            readFileSync(file, 'utf8')
              .split('\n')
              .filter((line) => /status\s*:\s*['"]skipped['"]/.test(line))
              .map(() => relative(REPO_ROOT, file).replace(/\\/g, '/')),
          ),
        ),
      ]
      const unexpectedWriterFiles = skippedWriterFiles.filter((rel) => rel !== 'apps/server/src/pipeline/engine.ts')
      const planningSrc = readFileSync(join(REPO_ROOT, 'apps/server/src/services/creation-chat/planning-agent-delivery.ts'), 'utf8')
      const diagnosisSrc = readFileSync(join(REPO_ROOT, 'apps/server/src/services/creation-chat/diagnosis.ts'), 'utf8')
      const writeContractIssues: string[] = []
      if (!planningSrc.includes('seq: pipelineSteps.seq') || !planningSrc.includes('orderBy(asc(pipelineSteps.seq))')) {
        writeContractIssues.push('apps/server/src/services/creation-chat/planning-agent-delivery.ts 缺 seq/orderBy')
      }
      if (/steps\s*\[\s*steps\.length\s*-\s*1\s*\]/.test(diagnosisSrc)) {
        writeContractIssues.push('apps/server/src/services/creation-chat/diagnosis.ts 交付步判定保留末项回落')
      }
      check(persistedSkipOk && restSameOk && negativeOk && unexpectedWriterFiles.length === 0 && writeContractIssues.length === 0, `D-6 交付写路径端到端（planning-agent-delivery.ts stepHealthOf 取数 seq+orderBy、交付步判定与写读同源）：落库 degraded/skipped 事实与 REST 读侧同值（persisted=${persistedSkipOk} / restSame=${restSameOk} / negative=${negativeOk}）；写路径/判定违规：${writeContractIssues.join('；') || '无'}；域外 skipped 写点违规：${unexpectedWriterFiles.join('、') || '无'}`)
    },
  },
})
