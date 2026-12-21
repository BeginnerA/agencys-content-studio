/**
 * run 级步骤健康同源探针——聊天投影（creationDetail）与专业 run 详情读侧（GET /api/v1/runs/:id）
 * 必须对同一 run 给出相同 blocking_failed_step_count / degraded，并钉住前端不再回退数原始 failed 行。
 * 手动执行：cd apps/server && npx tsx scripts/probe-run-detail-health.ts
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { isolatedEnv, makeChecker, runSections, REPO_ROOT } from './probe-lib'

const { cleanup } = isolatedEnv('run-detail-health', { bridge: ['templates', 'prompts'] })
const SECTIONS = ['two-sides-same', 'frontend-no-raw-fallback'] as const

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-run-detail-health')
const checker = makeChecker(log)
const check = checker.check

let sequence = 0

type Health = {
  failed_step_count: number
  blocking_failed_step_count: number
  retry_recovered_step_count: number
  degraded: boolean
  has_usable_artifact: boolean
}

async function getJson(path: string): Promise<{ status: number; body: any }> {
  const { app } = await import('../src/app')
  const res = await app.request(path)
  let body: any = null
  try {
    body = await res.json()
  } catch {
    /* 非 JSON */
  }
  return { status: res.status, body }
}

await runSections({
  log,
  title: 'RUN-DETAIL-HEALTH',
  checker,
  cleanup,
  sections: SECTIONS,
  registry: async () => {
    const { initDb } = await import('../src/db')
    await initDb()
  },
  runners: {
    'two-sides-same': async () => {
      const { db } = await import('../src/db')
      const { creationSessions, pipelineRuns, pipelineSteps, projects } = await import('../src/db/schema')
      const { creationDetail } = await import('../src/services/creation-chat/store')
      const { writeTextAsset } = await import('../src/services/storage')
      const t = Date.now()
      const mkProject = async (tag: string): Promise<number> =>
        (
          await db
            .insert(projects)
            .values({ name: `rdh-${tag}-${++sequence}`, genre: 'other', templateKey: 'easy-video', status: 'draft', brief: 'b', tags: '[]', settings: '{}', createdAt: t, updatedAt: t })
            .returning()
        )[0]!.id
      const mkRun = async (projectId: number, status: string, summary: string | null): Promise<number> => (await db.insert(pipelineRuns).values({ projectId, templateKey: 'agent-loop', chainKind: 'route', status, input: '{}', summary, templateSnapshot: '{}', createdAt: t, updatedAt: t }).returning())[0]!.id
      const mkSession = async (projectId: number, runId: number): Promise<number> =>
        (
          await db
            .insert(creationSessions)
            .values({ projectId, requestKey: `rdh-${++sequence}-${t}`, status: 'started', agentMode: 1, planRevision: 1, runHistory: '[]', runId, createdAt: t, updatedAt: t })
            .returning()
        )[0]!.id
      const addStep = async (runId: number, seq: number, stepKey: string, actionKey: string, title: string, status: string, output: string | null = null): Promise<void> => {
        await db.insert(pipelineSteps).values({ runId, seq, stepKey, actionKey, title, status, output, error: status === 'failed' ? 'boom' : null, createdAt: t, updatedAt: t })
      }
      const compare = async (label: string, runId: number, sessionId: number, expected: { blocking: number; degraded: boolean; failed: number; retry: number; usable: boolean }) => {
        const api = await getJson(`/api/v1/runs/${runId}`)
        const detail = await creationDetail(sessionId)
        const apiHealth = api.body?.run?.summary?.step_health as Health | undefined
        const chatHealth = detail.progress?.stepHealth as Health | null | undefined
        check(api.status === 200 && !!apiHealth && !!chatHealth, `${label}：run 详情响应与聊天投影都带出 step_health 结构`)
        check(JSON.stringify(apiHealth) === JSON.stringify(chatHealth), `${label}：两读侧 step_health 整对象同值（同为 blocking=${expected.blocking} / degraded=${expected.degraded}）`)
        check(apiHealth?.blocking_failed_step_count === expected.blocking && apiHealth?.degraded === expected.degraded && apiHealth?.failed_step_count === expected.failed && apiHealth?.retry_recovered_step_count === expected.retry && apiHealth?.has_usable_artifact === expected.usable && chatHealth?.blocking_failed_step_count === expected.blocking && chatHealth?.degraded === expected.degraded, `${label}：blocking=${expected.blocking}、degraded=${expected.degraded}、failed=${expected.failed}、retry=${expected.retry}、usable=${expected.usable} 双面一致`)
        return { api, detail }
      }

      // 正例：有 stored 快照（旧快照把 degraded 写成 false），读侧必须用本 run 产物归一化，且两界面同数。
      const pPos = await mkProject('stored')
      const rPos = await mkRun(
        pPos,
        'completed',
        JSON.stringify({
          step_health: {
            failed_step_count: 2,
            failed_step_keys: ['generate_video:bad1', 'generate_audio:bad1'],
            blocking_failed_step_count: 1,
            blocking_failed_step_keys: ['generate_video:bad1'],
            retry_recovered_step_count: 1,
            retry_recovered_step_keys: ['generate_audio:bad1'],
            degraded: false,
            has_usable_artifact: false,
          },
        }),
      )
      const aPos = await writeTextAsset(pPos, { name: 'rdh-pos.txt', content: 'ok', purpose: 'text', runId: rPos })
      await addStep(rPos, 1, 'generate_video:bad1', 'ai_video', 'generate_video', 'failed')
      await addStep(rPos, 2, 'generate_audio:bad1', 'tts', 'generate_audio', 'failed')
      await addStep(rPos, 3, 'generate_text:ok', 'ai_text', 'generate_text', 'succeeded', JSON.stringify({ asset_ids: [aPos.id] }))
      const sPos = await mkSession(pPos, rPos)
      await compare('有快照正例', rPos, sPos, { blocking: 1, degraded: true, failed: 2, retry: 1, usable: true })

      // 反例：历史无 step_health 快照的终态 run（run166 同形：4 枚 tts 设计内重试 + 1 枚视频阻塞，仍有可用产物）。
      const pNeg = await mkProject('historical')
      const rNeg = await mkRun(pNeg, 'completed', JSON.stringify({ termination: 'delivered', goal: 'historical' }))
      const aNeg = await writeTextAsset(pNeg, { name: 'rdh-neg.txt', content: 'ok', purpose: 'text', runId: rNeg })
      await addStep(rNeg, 1, 'generate_text:ok', 'ai_text', 'generate_text', 'succeeded')
      await addStep(rNeg, 2, 'generate_image:ok', 'ai_image', 'generate_image', 'succeeded')
      for (const [seq, key] of [
        [3, 'generate_audio:t1'],
        [4, 'generate_audio:t2'],
        [5, 'generate_audio:t3'],
        [6, 'generate_audio:t4'],
      ] as const) {
        await addStep(rNeg, seq, key, 'tts', 'generate_audio', 'failed')
      }
      await addStep(rNeg, 7, 'generate_audio:ok', 'tts', 'generate_audio', 'succeeded', JSON.stringify({ asset_ids: [aNeg.id] }))
      await addStep(rNeg, 8, 'generate_video:bad', 'ai_video', 'generate_video', 'failed')
      await addStep(rNeg, 9, 'compose:final', 'ffmpeg_merge', 'compose', 'succeeded', JSON.stringify({ asset_ids: [aNeg.id] }))
      const sNeg = await mkSession(pNeg, rNeg)
      const { api: negApi, detail: negDetail } = await compare('历史无快照反例', rNeg, sNeg, { blocking: 1, degraded: true, failed: 5, retry: 4, usable: true })
      check(negApi.body?.steps?.filter((s: { status: string }) => s.status === 'failed').length === 5 && negDetail.progress?.steps?.filter((s: { status: string }) => s.status === 'failed').length === 5, '历史反例原始 failed 行仍为 5（不为了对数改行状态），但需处理口径只取阻塞 1')
      const expectedTitles = new Set(['AI 写文本', 'AI 出图', '配音合成', 'AI 生成视频', '合成成片'])
      const apiTitles = (negApi.body?.steps ?? []).map((s: { title?: string }) => String(s.title ?? ''))
      const chatTitles = (negDetail.progress?.steps ?? []).map((s: { title?: string }) => String(s.title ?? ''))
      check(apiTitles.length > 0 && apiTitles.every((title: string) => expectedTitles.has(title)) && chatTitles.every((title: string) => expectedTitles.has(title)), '历史内部动作名标题经 AGENT_TOOL_TITLES 兜底：run 详情与聊天投影均不再吐 generate_*/compose')

      // 在途反例：非终态不下发降级快照（两界面同为无值）。
      const pRun = await mkProject('running')
      const rRun = await mkRun(pRun, 'running', JSON.stringify({ step_health: { failed_step_count: 1, blocking_failed_step_count: 1, degraded: true } }))
      await addStep(rRun, 1, 'generate_video:bad', 'ai_video', 'generate_video', 'failed')
      const sRun = await mkSession(pRun, rRun)
      const runApi = await getJson(`/api/v1/runs/${rRun}`)
      const runDetail = await creationDetail(sRun)
      check(runApi.status === 200 && runApi.body?.run?.summary?.step_health === undefined && (runDetail.progress?.stepHealth ?? null) === null, '在途反例：running + 失败步骤 → 两读侧都不下发 step_health（降级只在终态可见）')

      const { summarizeStepHealth } = await import('../src/services/creation-chat/diagnosis')
      const skipOut = (reason: string) => JSON.stringify({ asset_ids: [], skipped: { reason, at: Date.now() } })
      const pSkip = await mkProject('delivery-skip')
      const rSkip = await mkRun(pSkip, 'completed', null)
      const aSkip = await writeTextAsset(pSkip, { name: 'p25-delivery.txt', content: 'ok', purpose: 'text', runId: rSkip })
      await addStep(rSkip, 0, 'generate_text:ok', 'ai_text', 'generate_text', 'succeeded', JSON.stringify({ asset_ids: [aSkip.id] }))
      await addStep(rSkip, 1, 'compose:final', 'ffmpeg_merge', 'compose', 'skipped', skipOut('action_skip'))
      const sSkip = await mkSession(pSkip, rSkip)
      const apiSkip = await getJson(`/api/v1/runs/${rSkip}`)
      const detailSkip = await creationDetail(sSkip)
      const hSkip = apiSkip.body?.run?.summary?.step_health
      const cSkip = detailSkip.progress?.stepHealth
      const deliverySkippedOk = apiSkip.status === 200 && JSON.stringify(hSkip) === JSON.stringify(cSkip) && hSkip?.skipped_step_count === 1 && Array.isArray(hSkip?.skipped_step_keys) && hSkip.skipped_step_keys.join(',') === 'compose:final' && hSkip?.skipped_reason_counts?.action_skip === 1 && Object.keys(hSkip?.skipped_reason_counts ?? {}).length === 1 && hSkip?.degraded === true && hSkip?.has_usable_artifact === true && hSkip?.failed_step_count === 0 && hSkip?.blocking_failed_step_count === 0

      const pMid = await mkProject('middle-skip')
      const rMid = await mkRun(pMid, 'completed', null)
      const aMid = await writeTextAsset(pMid, { name: 'p25-middle.txt', content: 'ok', purpose: 'text', runId: rMid })
      await addStep(rMid, 0, 'generate_text:ok', 'ai_text', 'generate_text', 'succeeded', JSON.stringify({ asset_ids: [aMid.id] }))
      await addStep(rMid, 1, 'generate_text:variant', 'ai_text', 'generate_text', 'skipped', skipOut('when_condition'))
      await addStep(rMid, 2, 'compose:final', 'ffmpeg_merge', 'compose', 'succeeded', JSON.stringify({ asset_ids: [] }))
      const sMid = await mkSession(pMid, rMid)
      const apiMid = await getJson(`/api/v1/runs/${rMid}`)
      const detailMid = await creationDetail(sMid)
      const hMid = apiMid.body?.run?.summary?.step_health
      const cMid = detailMid.progress?.stepHealth
      const middleSkippedOk = apiMid.status === 200 && JSON.stringify(hMid) === JSON.stringify(cMid) && hMid?.skipped_step_count === 1 && Array.isArray(hMid?.skipped_step_keys) && hMid.skipped_step_keys.join(',') === 'generate_text:variant' && hMid?.skipped_reason_counts?.when_condition === 1 && Object.keys(hMid?.skipped_reason_counts ?? {}).length === 1 && hMid?.degraded === false && hMid?.has_usable_artifact === true

      const oldStored = JSON.stringify({
        step_health: {
          failed_step_count: 0,
          failed_step_keys: [],
          blocking_failed_step_count: 0,
          blocking_failed_step_keys: [],
          retry_recovered_step_count: 0,
          retry_recovered_step_keys: [],
          degraded: false,
          has_usable_artifact: true,
        },
      })
      const pStoredSkip = await mkProject('stored-skip')
      const rStoredSkip = await mkRun(pStoredSkip, 'completed', oldStored)
      const aStoredSkip = await writeTextAsset(pStoredSkip, { name: 'p25-stored.txt', content: 'ok', purpose: 'text', runId: rStoredSkip })
      await addStep(rStoredSkip, 0, 'generate_text:ok', 'ai_text', 'generate_text', 'succeeded', JSON.stringify({ asset_ids: [aStoredSkip.id] }))
      await addStep(rStoredSkip, 1, 'compose:stored', 'ffmpeg_merge', 'compose', 'skipped', skipOut('upstream_skipped'))
      const sStoredSkip = await mkSession(pStoredSkip, rStoredSkip)
      const apiStoredSkip = await getJson(`/api/v1/runs/${rStoredSkip}`)
      const detailStoredSkip = await creationDetail(sStoredSkip)
      const hStoredSkip = apiStoredSkip.body?.run?.summary?.step_health
      const cStoredSkip = detailStoredSkip.progress?.stepHealth
      const storedSkippedOk = apiStoredSkip.status === 200 && JSON.stringify(hStoredSkip) === JSON.stringify(cStoredSkip) && hStoredSkip?.skipped_step_count === 1 && Array.isArray(hStoredSkip?.skipped_step_keys) && hStoredSkip.skipped_step_keys.join(',') === 'compose:stored' && hStoredSkip?.skipped_reason_counts?.upstream_skipped === 1 && hStoredSkip?.degraded === true && hStoredSkip?.has_usable_artifact === true

      const pureSkip = summarizeStepHealth(
        [
          { seq: 0, stepKey: 'generate_text:a', actionKey: 'ai_text', status: 'skipped', output: JSON.stringify({ skipped: { reason: 'upstream_skipped' } }) },
          { seq: 1, stepKey: 'generate_text:a', actionKey: 'ai_text', status: 'skipped', output: JSON.stringify({ skipped: { reason: 'when_condition' } }) },
          { seq: 2, stepKey: 'compose:final', actionKey: 'ffmpeg_merge', status: 'succeeded', output: '{}' },
        ],
        true,
      )
      const pureSkipOk = pureSkip.skipped_step_count === 2 && pureSkip.skipped_step_keys.join(',') === 'generate_text:a' && pureSkip.skipped_reason_counts.upstream_skipped === 1 && pureSkip.skipped_reason_counts.when_condition === 1 && Object.keys(pureSkip.skipped_reason_counts).length === 2 && pureSkip.degraded === false
      const collectServerTs = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
          const full = join(dir, entry.name)
          return entry.isDirectory() ? collectServerTs(full) : entry.name.endsWith('.ts') ? [full] : []
        })
      const serverTsSources = collectServerTs(join(REPO_ROOT, 'apps/server/src')).map((file) => ({
        rel: relative(REPO_ROOT, file).replace(/\\/g, '/'),
        src: readFileSync(file, 'utf8'),
      }))
      const diagnosisSrc = serverTsSources.find((item) => item.rel === 'apps/server/src/services/creation-chat/diagnosis.ts')?.src ?? ''
      const duplicateSkipFactsFiles = serverTsSources.filter((item) => item.rel !== 'apps/server/src/services/creation-chat/diagnosis.ts' && /\b(?:function|const|let|var)\s+(?:skippedFactsOf|summarizeStepHealth)\b/.test(item.src)).map((item) => item.rel)
      check(deliverySkippedOk && middleSkippedOk && storedSkippedOk && pureSkipOk && diagnosisSrc.includes('function skippedFactsOf') && diagnosisSrc.includes('delivery_step_skipped') && duplicateSkipFactsFiles.length === 0, `D-6 服务端 skipped 事实与降级判定：交付步 skipped→degraded、中间 skipped 不误降、历史快照补算（delivery=${deliverySkippedOk} / middle=${middleSkippedOk} / stored=${storedSkippedOk} / pure=${pureSkipOk}；重复定义违规：${duplicateSkipFactsFiles.join('、') || '无'}）`)

      const planningRel = 'apps/server/src/services/creation-chat/planning-agent-delivery.ts'
      const planningSrc = serverTsSources.find((item) => item.rel === planningRel)?.src ?? ''
      const fallbackPattern = /steps\s*\[\s*steps\.length\s*-\s*1\s*\]/
      const fallbackOffenders = serverTsSources.filter((item) => fallbackPattern.test(item.src)).map((item) => item.rel)
      const contractIssues: string[] = []
      if (!planningSrc.includes('seq: pipelineSteps.seq')) contractIssues.push(`${planningRel} 缺 seq: pipelineSteps.seq`)
      if (!planningSrc.includes('orderBy(asc(pipelineSteps.seq))')) contractIssues.push(`${planningRel} 缺 orderBy(asc(pipelineSteps.seq))`)
      if (fallbackPattern.test(diagnosisSrc)) contractIssues.push('apps/server/src/services/creation-chat/diagnosis.ts 交付步判定保留 steps[steps.length - 1] 末项回落')
      if (fallbackOffenders.length) contractIssues.push(`域外末项回落文件：${fallbackOffenders.join('、')}`)
      check(contractIssues.length === 0, `D-6 交付写路径 seq 契约针：planning-agent-delivery.ts 取数含 seq+orderBy、diagnosis.ts 无末项回落（违规：${contractIssues.join('；') || '无'}）`)

      const skippedStatusSites = serverTsSources.flatMap((item) =>
        item.src
          .split('\n')
          .map((line, idx) => ({ rel: item.rel, line: idx + 1, text: line }))
          .filter((site) => /status\s*:\s*['"]skipped['"]/.test(site.text)),
      )
      const skippedStatusWriteFiles = [...new Set(skippedStatusSites.map((site) => site.rel))]
      const unexpectedSkippedWriteFiles = skippedStatusWriteFiles.filter((rel) => rel !== 'apps/server/src/pipeline/engine.ts')
      const reasonlessSkippedSites = skippedStatusSites.filter((site) => !/\boutput\s*:/.test(site.text)).map((site) => `${site.rel}:${site.line}`)
      const skippedStatusSummary = skippedStatusSites.map((site) => `${site.rel}:${site.line}`).join('、')
      const skippedCount = typeof hSkip?.skipped_step_count === 'number' ? hSkip.skipped_step_count : -1
      const skipReasonCounts = (hSkip?.skipped_reason_counts ?? {}) as Record<string, number>
      const reasonSum = Object.values(skipReasonCounts).reduce((sum: number, n: number) => sum + Number(n || 0), 0)
      const reasonlessFixture = summarizeStepHealth(
        [
          { seq: 0, stepKey: 'skip:reasonless', actionKey: 'ai_text', status: 'skipped', output: null },
          { seq: 1, stepKey: 'compose:final', actionKey: 'ffmpeg_merge', status: 'succeeded', output: '{}' },
        ],
        true,
      )
      const reasonlessFixtureOk = reasonlessFixture.skipped_step_count === 1 && Object.keys(reasonlessFixture.skipped_reason_counts).length === 0 && reasonlessFixture.skipped_step_count >= 0
      check(skippedCount >= 0 && skippedCount >= reasonSum && reasonlessFixtureOk && skippedStatusSites.length >= 1 && unexpectedSkippedWriteFiles.length === 0, `D-6 skipped 差额与写点枚举针：同一夹具 skipped_step_count=${skippedCount} >= Σreason_counts=${reasonSum}；置 skipped 写点=${skippedStatusSummary || '无'}；未写 output.skipped.reason 站点=${reasonlessSkippedSites.join('、') || '无'}；域外写点违规=${unexpectedSkippedWriteFiles.join('、') || '无'}`)

      const skipOrderPositive = [
        { seq: 1, stepKey: 'generate_text:ok', actionKey: 'ai_text', status: 'succeeded', output: JSON.stringify({ asset_ids: [1] }) },
        { seq: 2, stepKey: 'generate_audio:ok', actionKey: 'tts', status: 'succeeded', output: JSON.stringify({ asset_ids: [] }) },
        { seq: 3, stepKey: 'compose:final', actionKey: 'ffmpeg_merge', status: 'skipped', output: JSON.stringify({ asset_ids: [], skipped: { reason: 'when_condition' } }) },
      ]
      const skipOrderNegative = [
        { seq: 1, stepKey: 'generate_text:ok', actionKey: 'ai_text', status: 'succeeded', output: JSON.stringify({ asset_ids: [1] }) },
        { seq: 2, stepKey: 'generate_audio:variant', actionKey: 'tts', status: 'skipped', output: JSON.stringify({ asset_ids: [], skipped: { reason: 'when_condition' } }) },
        { seq: 3, stepKey: 'compose:final', actionKey: 'ffmpeg_merge', status: 'succeeded', output: JSON.stringify({ asset_ids: [] }) },
      ]
      const orderPerms = (steps: typeof skipOrderPositive) => [
        [steps[0]!, steps[1]!, steps[2]!],
        [steps[2]!, steps[1]!, steps[0]!],
        [steps[1]!, steps[0]!, steps[2]!],
      ]
      const skipReadingOf = (h: ReturnType<typeof summarizeStepHealth>) => ({
        delivery_step_skipped: h.degraded && h.failed_step_count === 0 && h.blocking_failed_step_count === 0 && h.has_usable_artifact === true,
        degraded: h.degraded,
        skipped_step_count: h.skipped_step_count,
        skipped_reason_counts: JSON.stringify(h.skipped_reason_counts),
      })
      const posOrderReadings = orderPerms(skipOrderPositive).map((p) => skipReadingOf(summarizeStepHealth(p, true)))
      const posOrderSignature = JSON.stringify(posOrderReadings[0])
      const posOrderAllSame = posOrderReadings.every((r) => JSON.stringify(r) === posOrderSignature)
      const posOrderOk = posOrderAllSame && posOrderReadings.every((r) => r.delivery_step_skipped === true && r.degraded === true && r.skipped_step_count === 1 && r.skipped_reason_counts === JSON.stringify({ when_condition: 1 }))
      check(posOrderOk, `D-6 交付步顺序无关行为针（正例）：升序/降序/乱序三排列的 delivery_step_skipped/degraded/skipped_step_count/skipped_reason_counts 全等且交付步被跳过（全等=${posOrderAllSame} delivery_step_skipped=${posOrderReadings.map((r) => r.delivery_step_skipped).join('/')} degraded=${posOrderReadings.map((r) => r.degraded).join('/')} count=${posOrderReadings.map((r) => r.skipped_step_count).join('/')} reasons=${posOrderReadings.map((r) => r.skipped_reason_counts).join('/')}）`)

      const negOrderReadings = orderPerms(skipOrderNegative).map((p) => skipReadingOf(summarizeStepHealth(p, true)))
      const negOrderSignature = JSON.stringify(negOrderReadings[0])
      const negOrderAllSame = negOrderReadings.every((r) => JSON.stringify(r) === negOrderSignature)
      const negOrderOk = negOrderAllSame && negOrderReadings.every((r) => r.delivery_step_skipped === false && r.degraded === false && r.skipped_step_count === 1 && r.skipped_reason_counts === JSON.stringify({ when_condition: 1 }))
      check(negOrderOk, `D-6 交付步顺序无关行为针（反例）：中间步 skipped 且交付步 succeeded 时三排列 degraded 恒 false、读数全等（全等=${negOrderAllSame} delivery_step_skipped=${negOrderReadings.map((r) => r.delivery_step_skipped).join('/')} degraded=${negOrderReadings.map((r) => r.degraded).join('/')} count=${negOrderReadings.map((r) => r.skipped_step_count).join('/')} reasons=${negOrderReadings.map((r) => r.skipped_reason_counts).join('/')}）`)
    },

    'frontend-no-raw-fallback': async () => {
      const inspector = readFileSync(join(REPO_ROOT, 'apps/web/src/views/run-detail/RunInspector.vue'), 'utf8')
      check(!/steps\.value\.filter\(\(s\)\s*=>\s*s\.status\s*===\s*'failed'\)\.length/.test(inspector) && !/steps\.value\.filter\(\(s\)\s*=>\s*s\.status\s*===\s*"failed"\)\.length/.test(inspector), 'RunInspector 已移除「无快照即数原始 failed 行」回退分支（源码级）')
      check(inspector.includes('blocking_failed_step_count') && inspector.includes("from '../../lib/format'") && inspector.includes('stepHealthLabel') && inspector.includes('v-if="degradedLabel"') && inspector.includes('class="badge partial_failed"'), 'RunInspector 只读服务端归一化 blocking 并复用 stepHealthLabel 渲染降级标签')
      check(!/const\s+actionableFailed\s*=\s*computed\(\s*\(\)\s*=>\s*steps\.value\.filter/.test(inspector), 'RunInspector actionableFailed 不再从前端步骤列表自算')
      const projection = readFileSync(join(REPO_ROOT, 'apps/server/src/services/creation-chat/projection.ts'), 'utf8')
      const runsRoute = readFileSync(join(REPO_ROOT, 'apps/server/src/routes/runs.ts'), 'utf8')
      const diagnosis = readFileSync(join(REPO_ROOT, 'apps/server/src/services/creation-chat/diagnosis.ts'), 'utf8')
      check(!projection.includes('function stepHealthFor(') && projection.includes('runStepHealthOf(run, steps, media)') && runsRoute.includes("from '../services/creation-chat/diagnosis'") && runsRoute.includes('withRunStepHealth(toRunView(run), run, steps, runAssets)') && diagnosis.includes('runStepHealthOf(run, steps, assets)') && diagnosis.includes('step_health: health'), '服务端归一化单点：聊天投影与 GET /runs/:id 共同消费 diagnosis.runStepHealthOf/withRunStepHealth')

      const webRead = (rel: string): string => readFileSync(join(REPO_ROOT, 'apps/web/src', rel), 'utf8')
      const templateOf = (src: string): string => {
        const start = src.indexOf('<template>')
        const end = src.lastIndexOf('</template>')
        return start >= 0 && end > start ? src.slice(start, end) : ''
      }
      const visibleInterpolations = (tpl: string): string[] => {
        const cleaned = tpl.replace(/<!--[\s\S]*?-->/g, '')
        const mustache = [...cleaned.matchAll(/{{[\s\S]*?}}/g)].map((m) => m[0])
        const attrs = [...cleaned.matchAll(/\bv-(?:text|html)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? '')
        return [...mustache, ...attrs]
      }
      const webTargets = {
        RunStepRow: webRead('views/run-detail/RunStepRow.vue'),
        RunStepCard: webRead('views/run-detail/RunStepCard.vue'),
        RerunModal: webRead('components/run/RerunModal.vue'),
        notify: webRead('lib/notify.ts'),
      }
      const collectVueFiles = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
          const full = join(dir, entry.name)
          return entry.isDirectory() ? collectVueFiles(full) : entry.name.endsWith('.vue') ? [full] : []
        })
      const vueFiles = collectVueFiles(join(REPO_ROOT, 'apps/web/src')).sort()
      const visibleKeyExprs = vueFiles.flatMap((file) =>
        visibleInterpolations(templateOf(readFileSync(file, 'utf8')))
          .filter((expr) => /stepkey|actionkey/i.test(expr))
          .map((expr) => `${relative(REPO_ROOT, file).replace(/\\/g, '/')}:${expr.replace(/\s+/g, ' ')}`),
      )
      check(vueFiles.length > 0 && visibleKeyExprs.length === 0, `界面可见文本不含内部键插值（递归枚举 apps/web/src/**/*.vue 共 ${vueFiles.length} 枚；含跨行/任意空白/v-text/v-html）：${visibleKeyExprs.length ? visibleKeyExprs.join(' | ') : '零命中'}`)

      const rowTitle = /\[props\.s\.title,\s*props\.s\.actionKey,\s*tail\.value\]/.test(webTargets.RunStepRow) && /<button[^>]*:title="full"/.test(templateOf(webTargets.RunStepRow))
      const cardTitle = /<span(?=[^>]*class="tt")(?=[^>]*:title="s\.actionKey")[^>]*>\s*\{\{\s*s\.title\s*\}\}\s*<\/span>/.test(templateOf(webTargets.RunStepCard))
      const rerunTargetTitle = /<span(?=[^>]*class="tt")(?=[^>]*:title="step\.stepKey")[^>]*>\s*\{\{\s*step\.title\s*\}\}\s*<\/span>/.test(templateOf(webTargets.RerunModal))
      const rerunChainTitle = /<span(?=[^>]*class="nm")(?=[^>]*:title="c\.actionKey")[^>]*>\s*\{\{\s*c\.title\s*\}\}\s*<\/span>/.test(templateOf(webTargets.RerunModal))
      const titleKept: Array<[string, boolean]> = [
        ['RunStepRow 整行 title=full 含 actionKey', rowTitle],
        ['RunStepCard .tt title=s.actionKey', cardTitle],
        ['RerunModal 目标 .tt title=step.stepKey', rerunTargetTitle],
        ['RerunModal 链路 .nm title=c.actionKey', rerunChainTitle],
      ]
      const missingTitle = titleKept.filter(([, ok]) => !ok).map(([label]) => label)
      check(missingTitle.length === 0, `每个删除点所在元素仍以 title 保留内部键（逐点点名）：${missingTitle.length ? `缺失 ${missingTitle.join('；')}` : 'RunStepRow/RunStepCard/RerunModal目标/RerunModal链路 全部命中'}`)

      check(!/\$\{\s*p\.stepKey\s*\}/.test(webTargets.notify) && webTargets.notify.includes('点进运行详情查看失败步骤') && webTargets.notify.includes('有步骤等待你审阅'), 'notify.ts 可见通知文案不再拼 p.stepKey，失败/闸门兜底为人话')

      const sourcePickerSrc = webRead('components/project/continuity/SourcePicker.vue')
      const sourcePickerTpl = templateOf(sourcePickerSrc)
      const spMetaOk = sourcePickerTpl.includes(':title="`步骤 ${s.stepKey}`"') && /<span(?=[^>]*class="[^"]*sp-meta")[^>]*:title="`步骤 \$\{s\.stepKey\}`"/.test(sourcePickerTpl) && /Run\s*#\{\{\s*s\.runId/.test(sourcePickerTpl) && /继承自\s*#\{\{\s*s\.inheritedViaRunId/.test(sourcePickerTpl) && visibleInterpolations(sourcePickerTpl).every((expr) => !/stepkey|actionkey/i.test(expr))
      check(spMetaOk, 'SourcePicker 来源 meta 逐点：可见键插值已移除、Run #/继承自保留、步骤键只在 :title 中')
      const spEmptyOk = !sourcePickerSrc.includes('write_script') && sourcePickerSrc.includes('本项目还没有可作来源的剧本产物（先把剧本步骤跑出来）。')
      check(spEmptyOk, 'SourcePicker 空态文案逐点：write_script 动作名已移除，人话句存在')
      const kindsSrc = webRead('views/entities/entity-kinds.ts')
      const noKindKeys = !kindsSrc.includes('（character_sync）') && !kindsSrc.includes('（entity_sync）')
      const kindChecks: Array<[string, boolean]> = [
        ['角色空态', noKindKeys && kindsSrc.includes('还没有角色。运行角色建档类模板自动入库，或手动新建；定妆照用于出图一致性锚定。')],
        ['场景空态', noKindKeys && kindsSrc.includes('还没有场景。运行素材建档模板自动入库，或手动新建；场景参考图用于空镜一致性锚定。')],
        ['道具空态', noKindKeys && kindsSrc.includes('还没有道具。运行素材建档模板自动入库，或手动新建；道具参考图用于出图一致性锚定。')],
      ]
      const kindMissing = kindChecks.filter(([, ok]) => !ok).map(([label]) => label)
      check(kindMissing.length === 0, `entity-kinds 三句空态逐点：${kindMissing.length ? `缺失 ${kindMissing.join('；')}` : '角色/场景/道具三句均去键且人话句存在'}`)

      const inspectSrc = readFileSync(join(REPO_ROOT, 'apps/server/src/services/shot/inspect.ts'), 'utf8')
      const inspectReasonOk = /others\.map\(\(r\)\s*=>\s*stepDisplayTitle\(r\.title,\s*r\.stepKey\)\)/.test(inspectSrc) && !inspectSrc.includes("others.map((r) => r.stepKey).join('、')") && inspectSrc.includes('others.map((r) => r.stepKey)')
      check(inspectReasonOk, 'shot/inspect.ts 的 other_failed reason 逐点：可见名单经 stepDisplayTitle、原始键集合保留在结构化字段')
      const canvasSrc = readFileSync(join(REPO_ROOT, 'apps/server/src/services/canvas.ts'), 'utf8')
      const canvasReasonOk = /others\.map\(\(s\)\s*=>\s*stepDisplayTitle\(s\.title,\s*s\.stepKey\)\)/.test(canvasSrc) && !canvasSrc.includes("others.map((s) => s.stepKey).join('、')") && canvasSrc.includes('keys: others.map((s) => s.stepKey)')
      check(canvasReasonOk, 'canvas.ts 的 computeRerun reason 逐点：可见名单经 stepDisplayTitle、原始键集合保留在 keys')
      const runsPanelSrc = webRead('views/project-detail/RunsPanel.vue')
      const runsPanelTpl = templateOf(runsPanelSrc)
      const runsPanelOk = /:title="r\.currentStepKey/.test(runsPanelTpl) && /停在\s*\{\{\s*waitingStepText\(r\)\s*\}\}/.test(runsPanelTpl) && !/停在\s*\{\{\s*r\.currentStepKey/.test(runsPanelTpl) && runsPanelSrc.includes("from '../../lib/template-dict'") && runsPanelSrc.includes('actionText')
      check(runsPanelOk, 'RunsPanel 停在文案逐点：可见文本走人话映射、currentStepKey 只在 :title')
      const assetGridSrc = webRead('components/asset/AssetGrid.vue')
      const assetGridTpl = templateOf(assetGridSrc)
      const assetGridOk = assetGridSrc.includes("from '../../lib/template-dict'") && assetGridSrc.includes('actionText') && !/\{\{\s*a\.tags\[0\]\s*\}\}/.test(assetGridTpl) && !/\{\{\s*a\.tags\[1\]\s*\}\}/.test(assetGridTpl) && /tagText\(\s*a\.tags\[0\]\s*\)/.test(assetGridTpl) && /tagText\(\s*a\.tags\[1\]\s*\)/.test(assetGridTpl) && /:title="a\.tags\.join\('、'\)"/.test(assetGridTpl)
      check(assetGridOk, 'AssetGrid 标签胶囊逐点：可见文本走 actionText 映射、:title 保留原值数组')
      const chainSrc = readFileSync(join(REPO_ROOT, 'apps/server/src/services/chain-preflight.ts'), 'utf8')
      const chainOk = /步骤 \$\{stepDisplayTitle\(null,\s*i\.stepKey\)\}/.test(chainSrc) && !/步骤 \$\{i\.stepKey\}/.test(chainSrc) && chainSrc.includes("from './creation-chat/agent-tool-schemas'")
      check(chainOk, 'chain-preflight formatChainIssues 逐点：可见步骤名经 stepDisplayTitle(null, i.stepKey) 真源、无裸键直拼')

      const serverSrcRoot = join(REPO_ROOT, 'apps/server/src')
      const collectServerFiles = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
          const full = join(dir, entry.name)
          return entry.isDirectory() ? collectServerFiles(full) : entry.name.endsWith('.ts') ? [full] : []
        })
      const serverFiles = collectServerFiles(serverSrcRoot).sort()
      const serverSources = serverFiles.map((file) => ({ rel: relative(REPO_ROOT, file).replace(/\\/g, '/'), src: readFileSync(file, 'utf8') }))
      const serverSource = (rel: string): string => serverSources.find((item) => item.rel === rel)?.src ?? ''
      const offendingFiles = (re: RegExp): string[] => serverSources.filter((item) => re.test(item.src)).map((item) => item.rel)

      const canvasBoardSrc = webRead('components/pipeline-canvas/CanvasBoard.vue')
      const canvasBoardTpl = templateOf(canvasBoardSrc)
      const rawAliasActionFiles = vueFiles.filter((file) => visibleInterpolations(templateOf(readFileSync(file, 'utf8'))).some((expr) => /^\{\{\s*n\.action\s*\}\}$/.test(expr))).map((file) => relative(REPO_ROOT, file).replace(/\\/g, '/'))
      const canvasBoardOk = canvasBoardSrc.includes("from '../../lib/template-dict'") && canvasBoardTpl.includes('actionText(n.action)') && /:title="n\.action"/.test(canvasBoardTpl) && rawAliasActionFiles.length === 0
      check(canvasBoardOk, `CanvasBoard 画布节点动作芯片逐点：可见 actionText(n.action)、裸键退 :title、无 {{ n.action }} 原形（违规：${rawAliasActionFiles.join('、') || '无'}）`)

      const drawerSrc = webRead('components/pipeline-canvas/drawer/index.vue')
      const drawerTpl = templateOf(drawerSrc)
      const rawAliasDrawerFiles = vueFiles.filter((file) => visibleInterpolations(templateOf(readFileSync(file, 'utf8'))).some((expr) => /^\{\{\s*sel\.node\.(?:key|action)\s*\}\}$/.test(expr))).map((file) => relative(REPO_ROOT, file).replace(/\\/g, '/'))
      const drawerOk = drawerSrc.includes("from '../../../lib/template-dict'") && drawerTpl.includes('actionText(sel.node.action)') && /:title="[^"]*sel\.node\.key[^"]*sel\.node\.action[^"]*"/.test(drawerTpl) && /按「\{\{\s*sel\.node\.title\s*\}\}」过滤/.test(drawerTpl) && rawAliasDrawerFiles.length === 0
      check(drawerOk, `抽屉头部/日志过滤逐点：可见 actionText(sel.node.action)、键退 :title、无 sel.node.key/action 原形（违规：${rawAliasDrawerFiles.join('、') || '无'}）`)

      const routesRunsSrc = serverSource('apps/server/src/routes/runs.ts')
      const resetRawOff = offendingFiles(/已重置「\$\{(?!stepDisplayTitle)[^}]*stepKey[^}]*\}」/)
      const resetNotesOk = (routesRunsSrc.match(/已重置「\$\{stepDisplayTitle\(null,\s*result\.stepKey\)\}」/g)?.length ?? 0) === 3 && routesRunsSrc.includes('step_key: result.stepKey') && !routesRunsSrc.includes('已重置「${result.stepKey}」') && resetRawOff.length === 0
      check(resetNotesOk, `routes/runs 重跑 note 逐点：3 条经 stepDisplayTitle、step_key 留痕仍在、无裸键（违规：${resetRawOff.join('、') || '无'}）`)
      const revisionRawOff = offendingFiles(/notFound\(c,\s*`步骤 \$\{(?!stepDisplayTitle)[^}]*stepKey[^}]*\}`\)/)
      const revisionOk = routesRunsSrc.includes('notFound(c, `步骤 ${stepDisplayTitle(null, stepKey)}`)') && !routesRunsSrc.includes('notFound(c, `步骤 ${stepKey}`)') && revisionRawOff.length === 0
      check(revisionOk, `routes/runs 修订 404 逐点：步骤名经 stepDisplayTitle、无裸键（违规：${revisionRawOff.join('、') || '无'}）`)

      const shotResetSrc = serverSource('apps/server/src/services/shot/reset.ts')
      const resetTargetRawOff = offendingFiles(/步骤 \$\{target\.stepKey\} 不存在/)
      const shotResetNfOk = shotResetSrc.includes('步骤 ${stepDisplayTitle(null, target.stepKey)} 不存在') && shotResetSrc.includes('步骤 ${stepDisplayTitle(null, stepKey)} 不存在') && shotResetSrc.includes('404, [target.stepKey])') && shotResetSrc.includes('404, [stepKey])') && !shotResetSrc.includes('步骤 ${target.stepKey} 不存在') && !shotResetSrc.includes('步骤 ${stepKey} 不存在') && resetTargetRawOff.length === 0
      check(shotResetNfOk, `shot/reset 步骤 404 逐点：两处经 stepDisplayTitle、WorkbenchError.keys 保留、无裸键（违规：${resetTargetRawOff.join('、') || '无'}）`)

      const shotHelpersSrc = serverSource('apps/server/src/services/shot/helpers.ts')
      const helpersRawOff = offendingFiles(/步骤 \$\{stepKey\} 不存在/)
      const helpersOk = shotHelpersSrc.includes('步骤 ${stepDisplayTitle(null, stepKey)} 不存在') && shotHelpersSrc.includes('404, [stepKey])') && shotHelpersSrc.includes("from '../creation-chat/agent-tool-schemas'") && !shotHelpersSrc.includes('步骤 ${stepKey} 不存在') && helpersRawOff.length === 0
      check(helpersOk, `shot/helpers 步骤 404 逐点：经 stepDisplayTitle、keys 保留、无裸键（违规：${helpersRawOff.join('、') || '无'}）`)

      const gateSrc = serverSource('apps/server/src/services/creation-chat/gate.ts')
      const gateRawOff = offendingFiles(/步骤「\$\{request\.stepKey\}」/)
      const gateOk = gateSrc.includes('步骤「${stepDisplayTitle(null, request.stepKey)}」不在等待审阅状态') && !gateSrc.includes('步骤「${request.stepKey}」') && gateRawOff.length === 0
      check(gateOk, `creation-chat/gate 等待审阅步骤句逐点：经 stepDisplayTitle、无裸键（违规：${gateRawOff.join('、') || '无'}）`)

      const reviewSrc = serverSource('apps/server/src/services/review/service.ts')
      const reviewRawOff = offendingFiles(/步骤 \$\{(?:stepKey|row\.stepKey)\} 当前没有成片/)
      const reviewMismatchRawOff = offendingFiles(/返修请求属于步骤 \$\{req\.stepKey\}，与问题单步骤 \$\{row\.stepKey\} 不一致/)
      const reviewOk = reviewSrc.includes('步骤 ${stepDisplayTitle(null, stepKey)} 当前没有成片') && reviewSrc.includes('步骤 ${stepDisplayTitle(null, row.stepKey)} 当前没有成片') && reviewSrc.includes('返修请求属于步骤 ${stepDisplayTitle(null, req.stepKey)}，与问题单步骤 ${stepDisplayTitle(null, row.stepKey)} 不一致') && reviewSrc.includes("from '../creation-chat/agent-tool-schemas'") && reviewRawOff.length === 0 && reviewMismatchRawOff.length === 0
      check(reviewOk, `review/service 三句步骤名逐点：经 stepDisplayTitle、无裸键（违规：${[...new Set([...reviewRawOff, ...reviewMismatchRawOff])].join('、') || '无'}）`)

      const nextStepsSrc = serverSource('apps/server/src/services/next-steps.ts')
      const nextStepsRawOff = offendingFiles(/当前步「\$\{inFlight\.currentStepKey\}」/)
      const nextStepsOk = nextStepsSrc.includes('当前步「${stepDisplayTitle(null, inFlight.currentStepKey)}」') && nextStepsSrc.includes("from './creation-chat/agent-tool-schemas'") && nextStepsRawOff.length === 0
      check(nextStepsOk, `next-steps 当前步提示逐点：经 stepDisplayTitle、无裸键（违规：${nextStepsRawOff.join('、') || '无'}）`)

      const engineSrc = serverSource('apps/server/src/pipeline/engine.ts')
      const engineRawOff = offendingFiles(/步骤 \$\{stepKey\} 不在等待状态|步骤 \$\{failedRow\.stepKey\} 失败|无步骤 \$\{stepKey\}/)
      const engineOk = (engineSrc.match(/步骤 \$\{stepDisplayTitle\(null, stepKey\)\} 不在等待状态/g)?.length ?? 0) === 3 && engineSrc.includes('步骤 ${stepDisplayTitle(null, failedRow.stepKey)} 失败') && engineSrc.includes('无步骤 ${stepDisplayTitle(null, stepKey)}') && engineSrc.includes("from '../services/creation-chat/agent-tool-schemas'") && engineRawOff.length === 0
      check(engineOk, `pipeline/engine 5 处步骤句逐点：经 stepDisplayTitle、无裸键（违规：${engineRawOff.join('、') || '无'}）`)

      const rawAliasOff = vueFiles.flatMap((file) =>
        visibleInterpolations(templateOf(readFileSync(file, 'utf8')))
          .filter((expr) => /^\{\{\s*(?:n\.action|sel\.node\.key|sel\.node\.action)\s*\}\}$/.test(expr))
          .map((expr) => `${relative(REPO_ROOT, file).replace(/\\/g, '/')}:${expr.replace(/\s+/g, ' ')}`),
      )
      check(rawAliasOff.length === 0, `别名域可见插值零命中（CanvasBoard/drawer 原形，递归 ${vueFiles.length} 枚 .vue）：${rawAliasOff.join(' | ') || '零命中'}`)

      const tagLiteralsByFile = new Map<string, Set<string>>()
      for (const { rel, src } of serverSources) {
        const tagRe = /\btags\s*:\s*/g
        let m: RegExpExecArray | null
        while ((m = tagRe.exec(src))) {
          let i = m.index + m[0].length
          while (i < src.length && /\s/.test(src[i] ?? '')) i += 1
          let expr = ''
          if (src[i] === '[') {
            let depth = 0
            for (let j = i; j < src.length; j += 1) {
              const ch = src[j]
              if (ch === '[') depth += 1
              else if (ch === ']') {
                depth -= 1
                if (depth === 0) {
                  expr = src.slice(i, j + 1)
                  break
                }
              }
            }
          } else {
            const nl = src.indexOf('\n', i)
            expr = src.slice(i, nl < 0 ? src.length : nl)
          }
          for (const sm of expr.matchAll(/(['"])([^'"]+)\1/g)) {
            const lit = sm[2] ?? ''
            if (!lit) continue
            const set = tagLiteralsByFile.get(rel) ?? new Set<string>()
            set.add(lit)
            tagLiteralsByFile.set(rel, set)
          }
        }
      }
      const { AGENT_TOOL_TITLES } = await import('../src/services/creation-chat/agent-tool-schemas')
      const { actionText, ACTION_TEXT, TAG_TEXT } = await import('../../web/src/lib/template-dict')
      const systemTagFiles = new Map<string, string[]>()
      for (const [rel, lits] of tagLiteralsByFile) {
        for (const lit of lits) {
          if (Object.prototype.hasOwnProperty.call(ACTION_TEXT, lit) || Object.prototype.hasOwnProperty.call(AGENT_TOOL_TITLES, lit)) {
            const files = systemTagFiles.get(lit) ?? []
            files.push(rel)
            systemTagFiles.set(lit, files)
          }
        }
      }
      const systemTagIssues = [...systemTagFiles.entries()]
        .filter(([key]) => {
          const mapped = ACTION_TEXT[key] ?? TAG_TEXT[key] ?? key
          return mapped === key || !/[\u4e00-\u9fff]/.test(mapped) || actionText(key) !== mapped
        })
        .map(([key, files]) => `${key}@${files.join(',')}`)
      const freeTags = ['auto', 'link', 'aigc', 'voice']
      const freePreserved = freeTags.every((tag) => actionText(tag) === tag)
      check(systemTagFiles.size >= 1 && systemTagIssues.length === 0 && freePreserved, `标签转写封闭集：生产者字面量∩(ACTION_TEXT∪AGENT_TOOL_TITLES) 共 ${systemTagFiles.size} 键全部经 actionText 出人话，自由标签原样透传（未映射：${systemTagIssues.join(' | ') || '无'}；自由标签透传=${freePreserved}）`)

      const reworkBaselineSrc = serverSource('apps/server/src/services/rework/baseline.ts')
      const reworkCapabilitySrc = serverSource('apps/server/src/services/rework/capability.ts')
      const parentheticalActionKeyRe = /[（(]\s*\$\{[^}]*actionKey[^}]*\}\s*[）)]/
      const parentheticalActionKeyOff = offendingFiles(parentheticalActionKeyRe)
      const reworkBaselineOk = reworkBaselineSrc.includes('下游步骤「${stepDisplayTitle(s.title, s.stepKey)}」不在本地安全链路白名单内，本切片不接管') && reworkBaselineSrc.includes("cap('downstream_unsupported'") && !parentheticalActionKeyRe.test(reworkBaselineSrc) && parentheticalActionKeyOff.length === 0
      check(reworkBaselineOk, `rework/baseline 下游步骤白名单句逐点：可见人话名不含括注裸键、downstream_unsupported 保留（违规：${parentheticalActionKeyOff.join('、') || '无'}）`)
      const reworkCapabilityOk = reworkCapabilitySrc.includes('下游步骤「${stepDisplayTitle(s.title, s.stepKey)}」不在本地安全链路白名单内，本切片不接管') && reworkCapabilitySrc.includes("cap('downstream_unsupported'") && !parentheticalActionKeyRe.test(reworkCapabilitySrc) && parentheticalActionKeyOff.length === 0
      check(reworkCapabilityOk, `rework/capability 下游步骤白名单句逐点：可见人话名不含括注裸键、downstream_unsupported 保留（违规：${parentheticalActionKeyOff.join('、') || '无'}）`)

      const assetsPanelSrc = webRead('views/project-detail/AssetsPanel.vue')
      const assetsPanelTpl = templateOf(assetsPanelSrc)
      const assetsPanelTagSelectOk = assetsPanelSrc.includes("from '../../lib/template-dict'") && assetsPanelTpl.includes('actionText(t)') && /<option\b[^>]*v-for="t in allTags"[^>]*:key="t"[^>]*:value="t"[^>]*:title="t"[^>]*>\s*\{\{\s*actionText\(t\)\s*\}\}\s*<\/option>/.test(assetsPanelTpl)
      check(assetsPanelTagSelectOk, `AssetsPanel 标签筛选下拉逐点：可见 actionText(t)、:key/:value 仍原键、:title 留原键（文件：${assetsPanelTagSelectOk ? 'apps/web/src/views/project-detail/AssetsPanel.vue 命中' : 'apps/web/src/views/project-detail/AssetsPanel.vue'}）`)

      const TAG_COLLECTION_EXEMPTIONS: Array<{ file: string; code: string; reason: string }> = [
        {
          file: 'apps/web/src/views/projects/index.vue',
          code: 'project-tags-are-human-edited-labels',
          reason: 'project-tags-are-human-edited-labels：项目标签不承载 step/action 键——真库只读副本 13 个项目的 projects.tags 全为中文人话标签（如「轻松创作」「赛事」「预测」）；系统侧生产者 services/creation-chat/project-meta.ts:79 写「轻松创作」/projectGenreLabel(genre)/「动态视频」｜「图文配音」/「竖屏」；用户侧入口 components/project/ProjectFormModal.vue:293 自由文本 tagsInput；属「键本身就是被编辑的对象」，原样显示合法',
        },
      ]
      const exemptTagFiles = new Set(TAG_COLLECTION_EXEMPTIONS.map((item) => item.file))
      const tagCollectionSites = vueFiles.flatMap((file) => {
        const rel = relative(REPO_ROOT, file).replace(/\\/g, '/')
        const src = readFileSync(file, 'utf8')
        const tpl = templateOf(src)
        const tplStart = src.indexOf('<template>')
        const sites: Array<{ rel: string; line: number; coll: string; domain: string; visible: string[]; throughDict: boolean }> = []
        for (const m of tpl.matchAll(/\bv-for\s*=\s*(?:"([^"]+)"|'([^']+)')/g)) {
          const expr = m[1] ?? m[2] ?? ''
          const inMatch = /^\s*\(?\s*[A-Za-z_$][\w$]*(?:\s*,\s*[A-Za-z_$][\w$]*)?\s*\)?\s+(?:in|of)\s+([\s\S]+?)\s*$/.exec(expr)
          const coll = inMatch?.[1]?.trim() ?? ''
          if (!/[A-Za-z]*Tags\b/.test(coll)) continue
          const idx = m.index ?? 0
          const openStart = tpl.lastIndexOf('<', idx)
          if (openStart < 0) continue
          const tagName = /^<([A-Za-z][\w-]*)/.exec(tpl.slice(openStart))?.[1]
          if (!tagName) continue
          let cursor = openStart + 1
          let quote: string | null = null
          for (; cursor < tpl.length; cursor += 1) {
            const ch = tpl[cursor]
            if (quote) {
              if (ch === quote) quote = null
            } else if (ch === '"' || ch === "'") quote = ch
            else if (ch === '>') break
          }
          const openEnd = cursor + 1
          let depth = 1
          let content = ''
          const tagRe = new RegExp(`<\\/?${tagName}\\b[^>]*>`, 'g')
          tagRe.lastIndex = openEnd
          let tm: RegExpExecArray | null
          while ((tm = tagRe.exec(tpl))) {
            if (tm[0].startsWith('</')) {
              depth -= 1
              if (depth === 0) {
                content = tpl.slice(openEnd, tm.index)
                break
              }
            } else if (!tm[0].endsWith('/>')) depth += 1
          }
          const visible = visibleInterpolations(content)
          const throughDict = visible.length > 0 && visible.every((item) => /\b(?:actionText|tagText)\s*\(/.test(item))
          const domain = rel.startsWith('apps/web/src/views/projects/') ? 'project' : rel.includes('/components/asset/') || rel.includes('/views/project-detail/') ? 'asset' : 'other'
          sites.push({ rel, line: src.slice(0, tplStart + idx).split('\n').length, coll, domain, visible, throughDict })
        }
        return sites
      })
      const tagSiteViolations = tagCollectionSites.filter((site) => !site.throughDict && !exemptTagFiles.has(site.rel))
      const tagSiteViolationSummary = tagSiteViolations.map((site) => `${site.rel}:${site.line}`).join('、')
      const tagSiteSummary = tagCollectionSites.map((site) => `${site.rel}:${site.line}[${site.domain}/${site.coll}]`).join('、')
      const exemptionOk = TAG_COLLECTION_EXEMPTIONS.length === 1 && TAG_COLLECTION_EXEMPTIONS[0]?.file === 'apps/web/src/views/projects/index.vue' && TAG_COLLECTION_EXEMPTIONS[0]?.code === 'project-tags-are-human-edited-labels'
      check(tagCollectionSites.length >= 1 && tagSiteViolations.length === 0 && exemptionOk, `标签集合站点可见文本经真源（v-for <v> in *Tags，递归 ${vueFiles.length} 枚 .vue）：命中 ${tagCollectionSites.length} 站点（${tagSiteSummary}）；非豁免未走真源违规：${tagSiteViolationSummary || '零命中'}；豁免：${TAG_COLLECTION_EXEMPTIONS.map((item) => `${item.file}（${item.code}）`).join('、')}`)

      const previewerSrc = webRead('components/asset/previewer/index.vue')
      const previewerTpl = templateOf(previewerSrc)
      const previewerChipOk = previewerSrc.includes("from '../../../lib/template-dict'") && /<span\b(?=[^>]*v-for="t in curTags")(?=[^>]*:key="t")(?=[^>]*:title="t")[^>]*>\s*\{\{\s*actionText\(t\)\s*\}\}/.test(previewerTpl) && previewerTpl.includes(':aria-label="`删除标签 ${t}`"') && previewerTpl.includes('@click="removeTag(t)"') && previewerTpl.includes('v-model="tagDraft"') && previewerTpl.includes('@keydown.enter.prevent="addTag"') && tagSiteViolations.length === 0
      check(previewerChipOk, `previewer 标签胶囊逐点：可见 actionText(t)、:key/removeTag 入参仍原键、:title 留原键、无裸 *Tags 站点（违规：${tagSiteViolationSummary || '无'}）`)

      const collectWebSources = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
          const full = join(dir, entry.name)
          return entry.isDirectory() ? collectWebSources(full) : entry.name.endsWith('.ts') || entry.name.endsWith('.vue') ? [full] : []
        })
      const webSourceFiles = collectWebSources(join(REPO_ROOT, 'apps/web/src')).sort()
      const engineSkipCodes = [...new Set([...[...engineSrc.matchAll(/markStepSkipped\(\s*[^,]+,\s*'([^']+)'/g)].map((m) => m[1] ?? ''), ...[...engineSrc.matchAll(/skipped:\s*\{\s*reason:\s*'([^']+)'/g)].map((m) => m[1] ?? '')].filter(Boolean))].sort()
      const { skipReasonText } = await import('../../web/src/lib/format')
      const fallbackSkipText = skipReasonText('__p25_unknown_skip_reason__')
      const missingSkipReasons = engineSkipCodes.filter((code) => {
        const text = skipReasonText(code)
        return !text || text === fallbackSkipText
      })
      const duplicateSkipReasonFiles = webSourceFiles
        .map((file) => ({ rel: relative(REPO_ROOT, file).replace(/\\/g, '/'), src: readFileSync(file, 'utf8') }))
        .filter((item) => item.rel !== 'apps/web/src/lib/format.ts' && /\b(?:function|const|let|var)\s+skipReasonText\b/.test(item.src))
        .map((item) => item.rel)
      check(engineSkipCodes.length >= 4 && missingSkipReasons.length === 0 && duplicateSkipReasonFiles.length === 0, `skipReasonText 映射表覆盖写侧跳过原因码（引擎 ${engineSkipCodes.join('/')}）：缺失：${missingSkipReasons.length ? `${missingSkipReasons.join('、')}@apps/web/src/lib/format.ts` : '无'}；重复定义：${duplicateSkipReasonFiles.join('、') || '无'}；未知码兜底=${fallbackSkipText}`)

      const baseSrc = webRead('lib/types/base.ts')
      const baseSkipFieldsOk = baseSrc.includes('skipped_step_count?: number') && baseSrc.includes('skipped_step_keys?: string[]') && baseSrc.includes('skipped_reason_counts?: Record<string, number>') && baseSrc.includes('历史快照')
      const runInspectorSkipSrc = webRead('views/run-detail/RunInspector.vue')
      const runInspectorSkipTpl = templateOf(runInspectorSkipSrc)
      const rawSkipVisibleOff = vueFiles.flatMap((file) =>
        visibleInterpolations(templateOf(readFileSync(file, 'utf8')))
          .filter((expr) => /\bskipped_(?:step_count|step_keys|reason_counts)\b/.test(expr))
          .map((expr) => `${relative(REPO_ROOT, file).replace(/\\/g, '/')}:${expr.replace(/\s+/g, ' ')}`),
      )
      const runInspectorSkipOk = runInspectorSkipSrc.includes("from '../../lib/format'") && /\bskipReasonText\(\s*code\s*\)/.test(runInspectorSkipSrc) && runInspectorSkipSrc.includes('skipped_step_count') && runInspectorSkipSrc.includes('skipped_reason_counts') && runInspectorSkipSrc.includes('未评估') && runInspectorSkipSrc.includes('无跳过') && runInspectorSkipTpl.includes('degraded-bar') && runInspectorSkipTpl.includes('skipHealth') && /\{\{\s*skipHealth\.text\s*\}\}/.test(runInspectorSkipTpl) && /:title="skipHealth\.title/.test(runInspectorSkipTpl) && rawSkipVisibleOff.length === 0
      check(baseSkipFieldsOk && runInspectorSkipOk, `D-6 前端健康行跳过读数与三态（类型字段可选=${baseSkipFieldsOk}；健康行=${runInspectorSkipOk}；可见裸跳过字段违规：${rawSkipVisibleOff.join('、') || '无'}）`)
    },
  },
})
