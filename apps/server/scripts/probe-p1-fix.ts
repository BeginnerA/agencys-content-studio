/**
 * 第十六刀收口探针：早退收口（A）/ 计数真值（B）/ 告警生命周期（D）/ 复用身份与覆盖（E）。
 * 手动执行：cd apps/server && npx tsx scripts/probe-p1-fix.ts [--section=...]
 * 隔离策略：isolatedEnv('p1-fix') 先于任何 src 动态导入；fetch 全阻断，仅放行离线 /audio/speech 桩，零网络零付费。
 */
import { isolatedEnv, makeChecker, runSections } from './probe-lib'

const { cleanup } = isolatedEnv('p1-fix')
process.env.PROBE_P1_FIX_KEY = 'offline-p1-fix'

const SECTIONS = ['a-early-exit', 'b-attempt-truth', 'd-issue-lifecycle', 'e-reuse-identity'] as const
const AUDIO_BASE = 'http://localhost:0/offline'

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-p1-fix')
const checker = makeChecker(log)
const check = checker.check

let synthCalls = 0
let synthMode: 'ok' | 'fail' = 'ok'
function installStub(): void {
  synthCalls = 0
  synthMode = 'ok'
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ((input as { url?: string })?.url ?? String(input))
    if (url.includes('/audio/speech')) {
      synthCalls += 1
      if (synthMode === 'fail') throw new Error('probe synth failed')
      const bytes = new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3, 4, 5])
      return { ok: true, status: 200, arrayBuffer: async () => bytes.buffer, text: async () => '' } as unknown as Response
    }
    throw new Error(`探针禁止网络请求: ${url}`)
  }) as typeof fetch
}

async function seedAudioConfig(): Promise<void> {
  const { db } = await import('../src/db')
  const { apiConfigs } = await import('../src/db/schema')
  const now = Date.now()
  await db.delete(apiConfigs)
  await db.insert(apiConfigs).values({
    name: 'audio',
    providerKey: 'openai_audio',
    serviceType: 'audio',
    model: 'tts-1',
    apiKeyRef: 'env:PROBE_P1_FIX_KEY',
    baseUrl: AUDIO_BASE,
    extra: '{}',
    pricing: '{}',
    isActive: 1,
    isDefault: 1,
    priority: 0,
    createdAt: now,
    updatedAt: now,
  } as never)
}

interface LineInput {
  id: string
  text: string
  voice_hint?: string
}
async function buildTtsScene(name: string, opts: { lines: LineInput[]; templateKey?: string; defParams?: Record<string, unknown>; runStatus?: string }) {
  const { db } = await import('../src/db')
  const { projects, pipelineRuns, pipelineSteps, assets } = await import('../src/db/schema')
  const { inArray } = await import('drizzle-orm')
  const { ensureProjectDirs, writeTextAsset, readTextAsset } = await import('../src/services/storage')
  const { makeCreateTask } = await import('../src/pipeline/context')
  const now = Date.now()
  const [project] = await db.insert(projects).values({ name, createdAt: now, updatedAt: now }).returning()
  const [run] = await db
    .insert(pipelineRuns)
    .values({
      chainKind: 'route',
      projectId: project!.id,
      templateKey: opts.templateKey ?? 'tts-probe',
      input: '{}',
      status: opts.runStatus ?? 'running',
      createdAt: now,
      updatedAt: now,
    } as never)
    .returning()
  const [step] = await db
    .insert(pipelineSteps)
    .values({
      runId: run!.id,
      seq: 1,
      stepKey: 'voice',
      actionKey: 'tts',
      createdAt: now,
      updatedAt: now,
    } as never)
    .returning()
  ensureProjectDirs(project!.id)
  const la = await writeTextAsset(project!.id, { name: 'lines.json', purpose: 'lines', format: 'json', content: JSON.stringify({ lines: opts.lines }) })
  const ctx = {
    run: run!,
    step: step!,
    template: { key: opts.templateKey ?? 'tts-probe', version: 1, name: '探针', genre: 'story', inputs: [], steps: [] },
    def: { key: 'voice', action: 'tts', title: '配音', inputs: { lines: 'lines' }, params: opts.defParams ?? {} },
    input: { lines: [la.id] },
    settings: {},
    log: () => {},
    assetIdsOf: (k: string) => (k === 'lines' ? [la.id] : []),
    readText: (id: number) => readTextAsset(id),
    pathOf: async () => {
      throw new Error('probe 不支持 pathOf')
    },
    assetsOf: async (ids: number[]) => (ids.length ? db.select().from(assets).where(inArray(assets.id, ids)) : []),
    createTask: makeCreateTask(run!, step!),
  }
  return { db, project: project!, run: run!, step: step!, ctx: ctx as never, now }
}

await runSections({
  log,
  title: 'P1-FIX',
  checker,
  cleanup,
  sections: SECTIONS,
  registry: async () => {
    const { initDb } = await import('../src/db')
    await initDb()
    check(true, '初始化隔离库完成')
  },
  runners: {
    'a-early-exit': async () => {
      const { tts } = await import('../src/pipeline/actions/tts')
      const { genTasks, pipelineSteps, qualityIssues } = await import('../src/db/schema')
      const { and, eq } = await import('drizzle-orm')
      await seedAudioConfig()
      installStub()
      synthMode = 'fail'

      // 反例夹具：同 run 另一步 pending、别的 run 同形 pending、本步既有 succeeded 行
      const scene = await buildTtsScene('p1-a-early', {
        defParams: { retry: 0 },
        lines: [
          { id: 'l1', text: '第一句台词内容测试' },
          { id: 'l2', text: '第二句台词内容测试' },
          { id: 'l3', text: '第三句台词内容测试' },
          { id: 'l4', text: '第四句台词内容测试' },
        ],
      })
      const { db, run, step } = scene
      const legacyAt = scene.now - 5000
      await db.insert(genTasks).values({ projectId: scene.project.id, runId: run.id, stepId: step.id, kind: 'audio', params: JSON.stringify({ lineId: 'legacy-done' }), status: 'succeeded', attempts: 1, resultAssetId: 999, createdAt: legacyAt, updatedAt: legacyAt, completedAt: legacyAt })
      const [otherStep] = await db
        .insert(pipelineSteps)
        .values({ runId: run.id, seq: 2, stepKey: 'other', actionKey: 'tts', createdAt: scene.now, updatedAt: scene.now } as never)
        .returning()
      const otherScene = await buildTtsScene('p1-a-other', { lines: [{ id: 'ol1', text: '别的 run 台词' }] })
      await db.insert(genTasks).values([
        { projectId: scene.project.id, runId: run.id, stepId: otherStep!.id, kind: 'audio', params: '{}', status: 'pending', attempts: 0, createdAt: scene.now, updatedAt: scene.now },
        { projectId: scene.project.id, runId: otherScene.run.id, stepId: otherScene.step.id, kind: 'audio', params: '{}', status: 'processing', attempts: 1, createdAt: scene.now, updatedAt: scene.now },
      ])

      let threw: unknown = null
      try {
        await tts(scene.ctx)
      } catch (err) {
        threw = err
      }
      check(threw instanceof Error && threw.message.includes('probe synth failed'), '首句合成抛错原样向上交回')
      check(synthCalls === 1, `首句失败即停：后续句不提交合成（synthCalls=${synthCalls}）`)
      const ownTasks = await db
        .select()
        .from(genTasks)
        .where(and(eq(genTasks.runId, run.id), eq(genTasks.stepId, step.id)))
      const newRows = ownTasks.filter((t) => t.resultAssetId !== 999)
      const pendingOwn = ownTasks.filter((t) => t.status === 'pending' || t.status === 'processing').length
      check(newRows.length === 4 && newRows.every((t) => t.status === 'failed' && String(t.errorMsg).includes('probe synth failed') && t.completedAt != null), '本步 4 句失败收口：全部 failed 且带原因与完成时间')
      check(pendingOwn === 0, `本步终态后无 pending/processing（残留 ${pendingOwn}）`)
      const legacy = ownTasks.find((t) => t.resultAssetId === 999)!
      check(legacy.status === 'succeeded' && legacy.errorMsg === null && legacy.updatedAt === legacyAt, '反例：本步既有 succeeded 行不被改写')
      const otherStepRow = (await db.select().from(genTasks).where(eq(genTasks.stepId, otherStep!.id)))[0]!
      const otherRunRow = (
        await db
          .select()
          .from(genTasks)
          .where(and(eq(genTasks.runId, otherScene.run.id), eq(genTasks.stepId, otherScene.step.id)))
      )[0]!
      check(otherStepRow.status === 'pending' && otherRunRow.status === 'processing', '反例：同 run 别的步骤与别的 run 在飞行不被误杀')
      const issues = await db
        .select()
        .from(qualityIssues)
        .where(and(eq(qualityIssues.runId, run.id), eq(qualityIssues.checker, 'runtime.voice_retry_exhausted')))
      check(issues.length === 1 && issues[0]!.issueKey === `runtime.voice_retry_exhausted:${step.id}:l1`, '首句失败写一条 runtime.voice_retry_exhausted 测量告警')

      // VoiceIntentError 早退（未进入任何合成）：同样收口剩余句
      installStub()
      const strictScene = await buildTtsScene('p1-a-voice-intent', {
        templateKey: 'agent-loop',
        lines: [
          { id: 's1', text: '第一句', voice_hint: '请用某种声音' },
          { id: 's2', text: '第二句' },
          { id: 's3', text: '第三句' },
          { id: 's4', text: '第四句' },
        ],
      })
      let strictThrew: unknown = null
      try {
        await tts(strictScene.ctx)
      } catch (err) {
        strictThrew = err
      }
      const strictTasks = await db
        .select()
        .from(genTasks)
        .where(and(eq(genTasks.runId, strictScene.run.id), eq(genTasks.stepId, strictScene.step.id)))
      const strictPending = strictTasks.filter((t) => t.status === 'pending' || t.status === 'processing').length
      check(strictThrew instanceof Error && strictThrew.name === 'VoiceIntentError' && synthCalls === 0, '声线意图拒绝在合成前早退且零合成调用')
      check(strictTasks.length === 4 && strictTasks.every((t) => t.status === 'failed' && t.errorMsg) && strictPending === 0, '声线意图拒绝：4 句全部 failed 收口，无 pending 残留')
    },

    'b-attempt-truth': async () => {
      const { attemptCountTruthOfToolEvents, applyAttemptCountTruth } = await import('../src/services/creation-chat/agent-loop')
      const events = [
        { round: 1, tool: 'generate_audio', ok: false },
        { round: 2, tool: 'generate_audio', ok: false },
        { round: 3, tool: 'generate_audio', ok: false },
        { round: 4, tool: 'generate_audio', ok: false },
        { round: 5, tool: 'generate_audio', ok: false },
        { round: 6, tool: 'generate_audio', ok: false },
        { round: 7, tool: 'generate_audio', ok: false },
        { round: 8, tool: 'generate_text', ok: true },
        { round: 8, tool: 'preflight', ok: false },
      ]
      const truth = attemptCountTruthOfToolEvents(events)
      check(
        Object.values(attemptCountTruthOfToolEvents([])).every((v) => v === null),
        '无生成事件：各族真值均未知返回 null（不猜 0）',
      )
      check(truth.audio === 7 && truth.text === 0 && truth.image === null && truth.video === null, '生成类工具失败按工具族求真值（audio 7 / text 0，成功生成与 preflight 不计）')
      const run164 = '未达标项：配音失败，6 次尝试（含显式指定 male-qn-qingse）均被 voice_intent_unresolved 拒绝；按要求不使用。'
      const rewritten = applyAttemptCountTruth(run164, truth)
      check(rewritten.includes('7 次尝试') && !rewritten.includes('6 次尝试'), '自述 6 次 / 同族真值 7 ⇒ 交付文案改为 7 次尝试')
      check(rewritten.includes('male-qn-qingse') && rewritten.includes('voice_intent_unresolved'), '计数改写不改证据说明其它文本')
      check(applyAttemptCountTruth('配音尝试 6 次均失败', truth) === '配音尝试 7 次均失败', '后置形态「尝试 6 次」同被改写')
      const mixed = attemptCountTruthOfToolEvents([
        { round: 1, tool: 'generate_audio', ok: false },
        { round: 2, tool: 'generate_audio', ok: false },
        { round: 3, tool: 'generate_image', ok: false },
        { round: 4, tool: 'preflight', ok: false },
      ])
      check(mixed.audio === 2 && mixed.image === 1 && mixed.text === null && mixed.video === null, '跨族失败分别统计：音频 2 / 图像 1 / 文本未知')
      const mixedAudio = applyAttemptCountTruth('未达标项：旁白配音仍失败，3 次尝试均被拒绝。', mixed)
      check(mixedAudio.includes('2 次尝试') && !mixedAudio.includes('3 次尝试'), '负例：音频 2 次＋图像 1 次时配音句改写为 2 而不是 3')
      const mixedClauses = applyAttemptCountTruth('配音失败，3 次尝试；配图失败，2 次尝试。', mixed)
      check(mixedClauses === '配音失败，2 次尝试；配图失败，1 次尝试。', '同文案分句按各自工具族真值改写')
      const noAudioTruth = attemptCountTruthOfToolEvents([{ round: 1, tool: 'generate_image', ok: false }])
      const unknownFamily = applyAttemptCountTruth('配音失败，6 次尝试均被拒绝。', noAudioTruth)
      check(unknownFamily === '配音失败，多次尝试均被拒绝。' && !/\d/.test(unknownFamily), '该族真值不可得：删数走无数字措辞且不残留数字')
      const ambiguous = applyAttemptCountTruth('配音与配图均失败，6 次尝试。', mixed)
      check(ambiguous === '配音与配图均失败，多次尝试。' && !/\d/.test(ambiguous), '归属不明（同句多族）：删数走无数字措辞')
      const unknownBefore = applyAttemptCountTruth('共 6 次尝试均失败', null)
      const unknownAfter = applyAttemptCountTruth('尝试 6 次均失败', null)
      check(unknownBefore === '共多次尝试均失败' && !/\d/.test(unknownBefore), '无族关键词且真值未知：改写为无数字固定措辞（前置信）')
      check(unknownAfter === '尝试多次均失败' && !/\d/.test(unknownAfter), '无族关键词且真值未知：改写为无数字固定措辞（后置信）')
      check(applyAttemptCountTruth('共  6 次尝试均失败', null) === '共多次尝试均失败', '前导多空白同样不残留多余空格')
      check(applyAttemptCountTruth('交付完成，没有失败重试。', truth) === '交付完成，没有失败重试。', '无计数文案不受影响')
    },

    'd-issue-lifecycle': async () => {
      const { tts } = await import('../src/pipeline/actions/tts')
      const { genTasks, qualityIssues } = await import('../src/db/schema')
      const { and, eq, inArray } = await import('drizzle-orm')
      await seedAudioConfig()
      installStub()
      const scene = await buildTtsScene('p1-d-lifecycle', {
        lines: [
          { id: 'l1', text: '第一句台词内容测试' },
          { id: 'l2', text: '第二句台词内容测试' },
        ],
        defParams: { retry: 0 },
      })
      const { db, run, step } = scene
      synthMode = 'fail'
      let threw: unknown = null
      try {
        await tts(scene.ctx)
      } catch (err) {
        threw = err
      }
      check(threw instanceof Error, '首轮配音失败抛出')
      const targetKey = `runtime.voice_retry_exhausted:${step.id}:l1`
      const seeded = await db
        .select()
        .from(qualityIssues)
        .where(and(eq(qualityIssues.runId, run.id), eq(qualityIssues.issueKey, targetKey)))
      check(seeded.length === 1 && seeded[0]!.checker === 'runtime.voice_retry_exhausted', '失败轮落 retry_exhausted 测量告警')

      const otherScene = await buildTtsScene('p1-d-other', { lines: [{ id: 'x1', text: '别的 run' }] })
      const decoyBase = {
        episodeIdx: 0,
        stage: 'final',
        dimension: 'voice',
        severity: 'warning',
        checkType: 'deterministic',
        targetType: 'line',
        targetId: 'l1',
        evidence: '{}',
        suggestion: 'x',
        lifecycle: 'measurement',
        createdAt: scene.now,
      }
      const decoys = await db
        .insert(qualityIssues)
        .values([
          { ...decoyBase, runId: run.id, checker: 'runtime.voice_retry_exhausted', issueKey: `runtime.voice_retry_exhausted:${step.id + 777}:l1` },
          { ...decoyBase, runId: run.id, checker: 'other.checker', issueKey: 'other.checker:l1' },
          { ...decoyBase, runId: otherScene.run.id, checker: 'runtime.voice_retry_exhausted', issueKey: targetKey },
        ] as never)
        .returning()

      synthMode = 'ok'
      const res = await tts(scene.ctx)
      check(res.assetIds.length === 2, '重跑成功：两句均产出音频资产')
      const targetLeft = await db
        .select()
        .from(qualityIssues)
        .where(and(eq(qualityIssues.runId, run.id), eq(qualityIssues.issueKey, targetKey)))
      check(targetLeft.length === 0, '成功分支按 run+checker+步骤前缀清掉本轮 retry_exhausted 告警')
      const decoyLeft = await db
        .select()
        .from(qualityIssues)
        .where(
          inArray(
            qualityIssues.id,
            decoys.map((d) => d.id),
          ),
        )
      check(decoyLeft.length === 3, `反例：别的步骤/别的 checker/别的 run 告警均不被牵连（剩余 ${decoyLeft.length}/3）`)
      const tasks = await db
        .select()
        .from(genTasks)
        .where(and(eq(genTasks.runId, run.id), eq(genTasks.stepId, step.id)))
      check(tasks.length === 2 && tasks.every((t) => t.status === 'succeeded'), '重跑成功后本步任务全部 succeeded 无残留')
    },

    'e-reuse-identity': async () => {
      const { finalVideoIdentity, findReusableFinalVideo } = await import('../src/pipeline/actions/ffmpeg-merge/compose-guard')
      const { db } = await import('../src/db')
      const { projects, pipelineRuns, assets } = await import('../src/db/schema')
      const now = Date.now()
      const [project] = await db.insert(projects).values({ name: 'p1-e-identity', createdAt: now, updatedAt: now }).returning()
      const [run] = await db
        .insert(pipelineRuns)
        .values({ chainKind: 'route', projectId: project!.id, templateKey: 'probe-p1', status: 'completed', input: '{}', createdAt: now, updatedAt: now } as never)
        .returning()
      const sha = 'a'.repeat(64)
      const mkAsset = async (sha256: string | null, params: Record<string, unknown>) =>
        (
          await db
            .insert(assets)
            .values({
              projectId: project!.id,
              kind: 'video',
              purpose: 'final_video',
              name: 'final.mp4',
              relPath: `p1/video/f-${Math.random().toString(36).slice(2)}.mp4`,
              mime: 'video/mp4',
              ext: 'mp4',
              sha256,
              fileSize: 100,
              params: JSON.stringify(params),
              tags: '[]',
              runId: run!.id,
              createdAt: now,
              updatedAt: now,
            })
            .returning()
        )[0]!

      const baseParams = { subtitle: 0, strict_delivery: false, cover: false, cover_at: null, derived_aspects: [] as string[], timeline: { subtitle: { sha256: 's1', versionId: null } } }
      const a1 = await mkAsset(sha, baseParams)
      const baseId = finalVideoIdentity({ subtitle: 0, subtitleSha: 's1', subtitleVersionId: null, strict: false, cover: false, coverAt: null, derivedAspects: [] })
      const hit1 = await findReusableFinalVideo(run!.id, sha, baseId)
      check(hit1?.id === a1.id, '基础身份命中既有成片（同字节同身份复用）')
      const coverId = finalVideoIdentity({ subtitle: 0, subtitleSha: 's1', subtitleVersionId: null, strict: false, cover: true, coverAt: 0.2, derivedAspects: [] })
      check((await findReusableFinalVideo(run!.id, sha, coverId)) === null, '同字节但新开封面：身份不同不复用（不被静默丢弃）')

      const a2 = await mkAsset(sha, { ...baseParams, cover: true, cover_at: 0.2, derived_aspects: ['9:16', '1:1'] })
      const coverNormId = finalVideoIdentity({ subtitle: 0, subtitleSha: 's1', subtitleVersionId: null, strict: false, cover: true, coverAt: 0.2004, derivedAspects: ['1:1', '9:16', '9:16'] })
      check((await findReusableFinalVideo(run!.id, sha, coverNormId))?.id === a2.id, '封面时间 round3 与派生画幅去重排序后同身份复用既有资产')
      const plusAspect = finalVideoIdentity({ subtitle: 0, subtitleSha: 's1', subtitleVersionId: null, strict: false, cover: true, coverAt: 0.2, derivedAspects: ['1:1', '9:16', '4:3'] })
      check((await findReusableFinalVideo(run!.id, sha, plusAspect)) === null, '同字节但新增派生画幅：身份不同不复用')
      const diffCoverAt = finalVideoIdentity({ subtitle: 0, subtitleSha: 's1', subtitleVersionId: null, strict: false, cover: true, coverAt: 0.5, derivedAspects: ['1:1', '9:16'] })
      check((await findReusableFinalVideo(run!.id, sha, diffCoverAt)) === null, '同字节但封面时间不同：身份不同不复用')
      const diffStrict = finalVideoIdentity({ subtitle: 0, subtitleSha: 's1', subtitleVersionId: null, strict: true, cover: true, coverAt: 0.2, derivedAspects: ['1:1', '9:16'] })
      check((await findReusableFinalVideo(run!.id, sha, diffStrict)) === null, '严格交付标记参与身份区分')

      const legacySha = 'c'.repeat(64)
      const legacyAsset = await mkAsset(legacySha, { subtitle: 0, timeline: { subtitle: { sha256: 'legacy-s', versionId: null } }, strict_delivery: false })
      const legacyId = finalVideoIdentity({ subtitle: 0, subtitleSha: 'legacy-s', subtitleVersionId: null, strict: false, cover: false, coverAt: null, derivedAspects: [] })
      check((await findReusableFinalVideo(run!.id, legacySha, legacyId))?.id === legacyAsset.id, '旧 params 缺封面/画幅键：按 false/null/[] 默认口径参与身份匹配')

      await mkAsset(null, { ...baseParams, timeline: { subtitle: { sha256: 'null-sha', versionId: null } } })
      const nullShaId = finalVideoIdentity({ subtitle: 0, subtitleSha: 'null-sha', subtitleVersionId: null, strict: false, cover: false, coverAt: null, derivedAspects: [] })
      check((await findReusableFinalVideo(run!.id, 'b'.repeat(64), nullShaId)) === null && (await findReusableFinalVideo(run!.id, sha, nullShaId)) === null, '存量 sha 为 NULL 的行不参与复用（半开面，不回填）')
    },
  },
})
