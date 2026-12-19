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
    },
  },
})
