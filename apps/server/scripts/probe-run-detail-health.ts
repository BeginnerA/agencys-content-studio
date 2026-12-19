/**
 * run 级步骤健康同源探针——聊天投影（creationDetail）与专业 run 详情读侧（GET /api/v1/runs/:id）
 * 必须对同一 run 给出相同 blocking_failed_step_count / degraded，并钉住前端不再回退数原始 failed 行。
 * 手动执行：cd apps/server && npx tsx scripts/probe-run-detail-health.ts
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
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
    },
  },
})
