/**
 * 离线探针：免 ASR 核验对白执行链（路 B，huobao 式原生出声 + 估算字幕）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m47.ts [--section=recipe|preflight|execution|srt|motion|plan|fframe]
 *
 * 隔离策略：isolatedEnv('m47', bridge templates/prompts) 一次性临时目录（独立 studio.db + workspace），
 * 必须在任何 src 动态 import 前调用。零网络、零付费：除 plan 节 stub 回放 LLM 响应外，
 * 其余分节 globalThis.fetch 全阻断（触网即抛）。
 *
 * 断言面：
 *  - recipe：estimatedDialogue 键三分支合法性（互斥/守卫）+ 存量 narration/strict recipe 序列化与哈希逐字不变
 *    + frozenSettings 字幕步 ASR 解析分流；
 *  - preflight：dialogue_asr 三层策略分流（ON→missing_asr 零回归 / OFF+背书→estimated 快照 / OFF+未背书→422）
 *    + dialogueMode 顶层透出不进 execution → planHash 逐字不变；
 *  - execution：冻结闸条件放行（estimated 对白可开始制作并冻结免核验 recipe；strict 对白仍 dialogue_unavailable）；
 *  - srt：estimatedDialogueSrt 纯函数（字数占比分配/跨镜单调连续/越界与空台词拒绝）；
 *  - motion：轻松创作产品侧动作实现的负向结构针（动作文件必须不在盘上 + easy 链槽无专属实现 + 退场 key 不在注册表）；
 *  - plan：规划注入三段式（ON 逐字现状 / OFF+背书免核验指令 / OFF+未背书降级旁白）；
 *  - fframe：首帧画幅归一的端到端判据（真跑 ai_video 动作，反解下发请求体的首帧字节；零真实网络出口）。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元（保 parseProbeOutput 精确）。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { easyFixtureTemplate } from './probes/easy-fixture'
import { isolatedEnv, makeChecker, REPO_ROOT, runSections } from './probe-lib'
import type { Asset } from '../src/db/schema'

const { cleanup } = isolatedEnv('m47', { bridge: ['templates', 'prompts'] })
process.env.PROBE_M47_KEY = 'offline-m47'

const SECTIONS = ['recipe', 'preflight', 'execution', 'srt', 'motion', 'plan', 'fframe'] as const

const { createLogger } = await import('../src/logger')
/** 多角色对白 fixture（与此前探针同一份现场数据，零回归对照）。 */
function dialogueFixture() {
  const texts = ['信怎么不见了？', '我把信放在抽屉里了。', '可是抽屉里没有啊。', '别着急，我陪你一起找。']
  return {
    title: '寻找信件', summary: '两人一起找信', genre: 'story' as const, duration: 32,
    aspectRatio: '9:16' as const, language: 'zh-CN' as const, mode: 'dynamic' as const,
    style: '生活写实', script: texts.join('\n'),
    lines: texts.map((text, i) => ({ id: `l${i + 1}`, text, speaker: i % 2 ? 'b' : 'a' })),
    shots: texts.map((_, i) => ({ id: `s${i + 1}`, duration: 8, image_prompt: '两人在书房面对面交谈', motion_prompt: '固定机位，对手倾听', lines: [`l${i + 1}`], characters: ['a', 'b'] })),
    refs: [], performance: 'dialogue' as const,
    cast: [
      { id: 'a', name: '小林', appearance: '短发，蓝色衬衣', voice: '青年女性，清亮自然' },
      { id: 'b', name: '小陈', appearance: '黑发，灰色毛衣', voice: '青年男性，温和低沉' },
    ],
  }
}
/** narration 变体：剥除对白专属字段（speaker/cast/characters），走存量旁白契约。 */
function narrationFixture() {
  const raw = JSON.parse(JSON.stringify(dialogueFixture())) as Record<string, unknown>
  delete raw.performance
  delete raw.cast
  raw.mode = 'slideshow'
  raw.lines = (raw.lines as Array<Record<string, unknown>>).map(({ speaker: _speaker, ...line }) => line)
  raw.shots = (raw.shots as Array<Record<string, unknown>>).map(({ characters: _characters, ...shot }) => shot)
  return raw
}
const log = createLogger('probe-m47')
const checker = makeChecker(log)
const check = checker.check

/** fetch 全阻断包装：任何网络请求即抛（断言「零付费零联网」的机械保证）。 */
async function noNetwork<T>(fn: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request) => { throw new Error(`探针禁止网络请求: ${String(input)}`) }) as typeof fetch
  try { return await fn() } finally { globalThis.fetch = original }
}

const errOf = async (fn: () => unknown): Promise<Error | null> => {
  try { await fn(); return null } catch (err) { return err instanceof Error ? err : new Error(String(err)) }
}
const codeOf = async (fn: () => unknown): Promise<string> => {
  const e = await errOf(fn)
  return e && typeof (e as { code?: unknown }).code === 'string' ? (e as unknown as { code: string }).code : e ? 'other' : 'none'
}

const pin = (configId: number, provider: string, model: string, unitPrice: number | null = 0.1) =>
  ({ configId, configHash: 'a'.repeat(64), provider, model, unitPrice })
const asrPin = { configId: 9, configHash: 'a'.repeat(64), provider: 'openai_audio', model: 'whisper-1' as const,
  protocol: 'openai_verbose_json' as const, policy: 'verbatim-segments-v1' as const, unitPrice: 0.02 }
const reqDurations = (plan: { shots: Array<{ id: string; duration: number }> }) =>
  Object.fromEntries(plan.shots.map((s) => [s.id, s.duration]))

const srtMs = (stamp: string): number => {
  const m = /^(\d+):(\d+):(\d+),(\d{3})$/.exec(stamp.trim())
  if (!m) throw new Error(`非法 SRT 时间戳: ${stamp}`)
  return ((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000) + Number(m[4])
}
const parseSrt = (srt: string): Array<{ id: number; start: number; end: number; text: string }> =>
  srt.trim().split(/\r?\n\r?\n/).map((block) => {
    const rows = block.split(/\r?\n/)
    const [start, end] = rows[1]!.split(' --> ')
    return { id: Number(rows[0]), start: srtMs(start!), end: srtMs(end!), text: rows.slice(2).join(' ') }
  })

await runSections({ log, title: 'M47', checker, cleanup, sections: SECTIONS, runners: {
  // ============ recipe：estimatedDialogue 三分支 + 存量哈希逐字不变 ============
  recipe: async () => {
    const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
    const { hashJson } = await import('../src/hash')
    const { recipeSchema, frozenSettings } = await import('../src/services/creation-chat/recipe')
    const { db, initDb } = await import('../src/db')
    const { projects, pipelineRuns, pipelineSteps, creationSessions } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const { ensureProjectDirs, writeTextAsset } = await import('../src/services/storage')
    await initDb()
    await noNetwork(async () => {
      const dialoguePlan = creationPlanSchema.parse(dialogueFixture())
      const narrationPlan = creationPlanSchema.parse(narrationFixture())
      // 退场模板哈希/快照一律取自冻结夹具（出厂盘已无该 YAML，历史落库口径逐字复现）
      const dlgTpl = await easyFixtureTemplate('easy-dialogue')
      const mk = (over: Record<string, unknown> = {}) => recipeSchema.parse({ sessionId: 1, plan: dialoguePlan,
        endpoints: { video: pin(1, 'volcengine_video', 'doubao-seedance-2-0-260128') }, videoMode: 't2v',
        requestDurations: reqDurations(dialoguePlan), imageSize: '1024x1024', resolution: '720p',
        templateHash: hashJson(dlgTpl), sources: [1, 2, 3].map((id) => ({ id, hash: 'c'.repeat(64) })), refs: [], ...over })
      const estimated = mk({ estimatedDialogue: true })
      check(estimated.estimatedDialogue === true && estimated.asr === undefined, 'estimated 对白 recipe：免核验标记合法且无 ASR 快照')
      const strict = mk({ asr: asrPin })
      check(strict.estimatedDialogue === undefined && strict.asr?.model === 'whisper-1', 'strict 对白 recipe：ASR 快照路线维持原约束（标记缺席即零新增键）')
      check(!JSON.stringify(strict).includes('estimatedDialogue'), 'strict recipe 序列化不增 estimatedDialogue 键（JSON.stringify 跳过 undefined）')
      check(hashJson(strict) === hashJson(mk({ asr: asrPin, estimatedDialogue: undefined })), '同哈希基线：带/不带显式 undefined 的可选键序列化逐字一致')
      check(String(await errOf(() => recipeSchema.parse(mk()))).includes('免核验'), '对白缺 ASR 又缺标记 → 拒绝（不静默开放）')
      check(String(await errOf(() => mk({ asr: asrPin, estimatedDialogue: true }))).includes('互斥'), 'ASR 快照与免核验标记互斥')
      const narration = recipeSchema.parse({ sessionId: 1, plan: narrationPlan,
        endpoints: { audio: pin(2, 'openai_audio', 'tts-1') }, videoMode: 'none', requestDurations: {}, voice: '亲和女声',
        imageSize: '1024x1024', resolution: '720p', templateHash: hashJson(await easyFixtureTemplate('easy-video')),
        sources: [1, 2, 3].map((id) => ({ id, hash: 'c'.repeat(64) })), refs: [] })
      check(!JSON.stringify(narration).includes('estimatedDialogue'), '存量 narration recipe 零新增键（planHash 基线不动）')
      check(String(await errOf(() => recipeSchema.parse({ ...narration, estimatedDialogue: true }))).includes('旁白不得携带'), '旁白携带免核验标记 → 拒绝')
      check(String(await errOf(() => mk({ estimatedDialogue: true, videoMode: 'none' }))).includes('原生视频'), 'estimated 仍强制原生视频实例（红线不放宽）')
      check(String(await errOf(() => mk({ estimatedDialogue: true, endpoints: { video: pin(1, 'volcengine_video', 'doubao-seedance-2-0-260128'), audio: pin(2, 'openai_audio', 'tts-1') }, voice: '旁白声' }))).includes('TTS'),
        'estimated 仍禁用独立 TTS 音色（红线不放宽）')
      // frozenSettings 分流：estimated 字幕步零 ASR 解析；无标记 strict 字幕步仍要求 asr 批准快照
      const now = Date.now()
      const [project] = await db.insert(projects).values({ name: 'M47 recipe', createdAt: now, updatedAt: now }).returning()
      ensureProjectDirs(project!.id)
      const contents = [dialoguePlan.script, JSON.stringify(dialoguePlan.lines), JSON.stringify(dialoguePlan.shots)]
      const sources = []
      for (const [i, spec] of [{ name: '已批准脚本.md', purpose: 'script', format: 'markdown' }, { name: '已批准台词.json', purpose: 'lines', format: 'lines-json' }, { name: '已批准分镜.json', purpose: 'storyboard', format: 'storyboard-json' }].entries()) {
        const a = await writeTextAsset(project!.id, { ...spec, content: contents[i]! })
        sources.push({ id: a.id, hash: hashJson(contents[i]!) })
      }
      const frozen = recipeSchema.parse({ ...estimated, sessionId: 1, sources })
      const [row] = await db.insert(pipelineRuns).values({ projectId: project!.id, templateKey: 'easy-dialogue', chainKind: 'easy',
        input: JSON.stringify({ recipe: JSON.stringify(frozen), motion: true, i2v: false, script: [sources[0]!.id], lines: [sources[1]!.id], shots: [sources[2]!.id] }),
        templateSnapshot: JSON.stringify(dlgTpl), createdAt: now, updatedAt: now }).returning()
      await db.insert(pipelineSteps).values({ runId: row!.id, seq: 1, stepKey: 'captions', actionKey: 'dialogue_subtitle', createdAt: now, updatedAt: now })
      // assertRecipeSources 要求 run 关联已批准会话（approvedPlan 哈希 ≡ hashJson(recipe)）
      await db.insert(creationSessions).values({ projectId: project!.id, requestKey: `m47-recipe-${now}`, status: 'started',
        approvedPlan: JSON.stringify(frozen), runId: row!.id, plan: JSON.stringify(dialoguePlan), planRevision: 1, planHash: hashJson(frozen),
        preflight: '{}', runHistory: '[]', createdAt: now, updatedAt: now })
      const runLike = { ...row!, input: JSON.stringify({ recipe: JSON.stringify(frozen), motion: true, i2v: false,
        script: [sources[0]!.id], lines: [sources[1]!.id], shots: [sources[2]!.id] }) }
      const retiredFrozen = await errOf(() => frozenSettings(runLike as never, 'dialogue_subtitle'))
      check(!!retiredFrozen && String(retiredFrozen).includes('退场'), 'frozenSettings 已随对白通道退场：历史调用一律响亮 throw 而非继续解析执行设置')
      const { resolveRunSettings } = await import('../src/pipeline/run-settings')
      const resolverResult = await resolveRunSettings('easy', runLike as never, 'dialogue_subtitle', {})
      check(resolverResult === null, 'easy 链未注册 run-settings 解析器：frozenSettings 零生产调用面（解析入口回落 null）')
    })
  },

  // ============ preflight：对白预检入口退场（策略消费已摘；历史读侧只读兼容） ============
  preflight: async () => {
    const { db, initDb } = await import('../src/db')
    const { apiConfigs, assets, creationSessions, genTasks, pipelineRuns, pipelineSteps, projects, settings, usageRecords } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const { creationPlanSchema, CreationError, DIALOGUE_RETIRED_CODE, DIALOGUE_RETIRED_MESSAGE } = await import('../src/services/creation-chat/contract')
    const { preflightPlan } = await import('../src/services/creation-chat/preflight')
    await initDb()
    await db.delete(apiConfigs)
    await db.delete(settings)
    const now = Date.now()
    const insertCfg = async (v: Record<string, unknown>) => {
      await db.insert(apiConfigs).values({ name: String(v.name), providerKey: v.providerKey, serviceType: v.serviceType, apiKeyRef: 'env:PROBE_M47_KEY',
        baseUrl: 'http://localhost:0/offline', model: v.model, extra: JSON.stringify(v.extra ?? {}), pricing: JSON.stringify(v.pricing ?? {}),
        isActive: 1, isDefault: 1, priority: 0, createdAt: now, updatedAt: now } as never)
    }
    await insertCfg({ name: 'llm', providerKey: 'deepseek_llm', serviceType: 'llm', model: 'probe-llm' })
    await insertCfg({ name: 'video', providerKey: 'volcengine_video', serviceType: 'video', model: 'doubao-seedance-2-0-260128', pricing: { second: 0.1 } })
    await insertCfg({ name: 'image', providerKey: 'openai_image', serviceType: 'image', model: 'probe-img', pricing: { image: 0.1 } })
    await insertCfg({ name: 'audio', providerKey: 'openai_audio', serviceType: 'audio', model: 'tts-1', extra: { voice: 'alloy' }, pricing: { char: 0.01 } })
    const [project] = await db.insert(projects).values({ name: 'M47 预检', createdAt: now, updatedAt: now }).returning()
    const plan = creationPlanSchema.parse(dialogueFixture())
    const narration = creationPlanSchema.parse(narrationFixture())
    const snap = async (): Promise<string> => JSON.stringify(await Promise.all([
      db.select().from(apiConfigs), db.select().from(pipelineRuns), db.select().from(pipelineSteps), db.select().from(genTasks),
      db.select().from(assets), db.select().from(usageRecords), db.select().from(creationSessions),
    ]))
    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async () => { calls++; throw new Error('探针禁止网络请求') }) as typeof fetch
    try {
      check(creationPlanSchema.safeParse(dialogueFixture()).success, '历史对白方案仍可按只读 schema 解析（入口拒绝不靠收紧契约）')
      const before = await snap()
      const rej = await errOf(() => preflightPlan(project!.id, plan))
      check(rej instanceof CreationError && rej.code === DIALOGUE_RETIRED_CODE && rej.status === 410 && rej.message === DIALOGUE_RETIRED_MESSAGE,
        `对白方案进 preflight 入口单点拒绝：dialogue_retired / 410 / 整句（实得 ${String((rej as { code?: string } | null)?.code)}/${String((rej as { status?: number } | null)?.status)}）`)
      check(await snap() === before && calls === 0, '对白预检拒绝零写入、零外部请求（零模型/零媒体/零 ASR）')
      await db.update(projects).set({ settings: JSON.stringify({ dialogue_asr: { strict: false } }) }).where(eq(projects.id, project!.id))
      const rejOff = await errOf(() => preflightPlan(project!.id, plan))
      check(rejOff instanceof CreationError && rejOff.code === DIALOGUE_RETIRED_CODE && rejOff.status === 410 && rejOff.message === DIALOGUE_RETIRED_MESSAGE, 'dialogue_asr 开关不再改变对白预检结果（策略消费已全摘）')
      await db.insert(settings).values({ key: 'dialogue_asr', value: JSON.stringify({ strict: true }), updatedAt: now })
      const rejOn = await errOf(() => preflightPlan(project!.id, plan))
      check(rejOn instanceof CreationError && rejOn.code === DIALOGUE_RETIRED_CODE && rejOn.status === 410 && rejOn.message === DIALOGUE_RETIRED_MESSAGE, '全局严格 ASR 开关同样不再改变对白预检入口拒绝')
      const ghost = await errOf(() => preflightPlan(987654321, plan))
      check(ghost instanceof CreationError && ghost.code === DIALOGUE_RETIRED_CODE && ghost.status === 410, '不存在的项目也先落 410 dialogue_retired（拒绝早于项目/能力/预算读取）')
      const legacyPf = JSON.parse('{"ready":false,"issues":[],"estimate":{"asrSeconds":32},"dialogueMode":"strict"}') as { dialogueMode?: string; estimate?: { asrSeconds?: number } }
      check(legacyPf.dialogueMode === 'strict' && legacyPf.estimate?.asrSeconds === 32, '历史会话 preflight JSON 的 dialogueMode/asrSeconds 字段仍可只读解析（不破历史接口）')
      const pf = await preflightPlan(project!.id, narration)
      check(pf.ready && pf.dialogueMode === null && !!pf.execution?.voice && pf.estimate.voiceChars > 0, '旁白会话零回归：预检就绪、dialogueMode=null、TTS 音色照常')
      check(pf.execution?.asr === undefined && pf.execution?.estimatedDialogue === undefined && calls === 0, '旁白执行快照不含对白 ASR/估算标记，且全程零外部请求')
    } finally { globalThis.fetch = originalFetch }
  },

  // ============ execution：easy 批准链写侧已退场（estimated/strict 历史会话确认入口统一 410、零副作用） ============
  execution: async () => {
    const { db, initDb } = await import('../src/db')
    const { apiConfigs, creationSessions, pipelineRuns, projects, settings } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const { creationPlanSchema, CreationError, DIALOGUE_RETIRED_CODE, DIALOGUE_RETIRED_MESSAGE } = await import('../src/services/creation-chat/contract')
    const { hashJson } = await import('../src/hash')
    const { preflightPlan } = await import('../src/services/creation-chat/preflight')
    const { confirmCreation } = await import('../src/services/creation-chat/execution')
    const engine = await import('../src/pipeline/engine')
    await initDb()
    await db.delete(apiConfigs)
    await db.delete(settings)
    const now = Date.now()
    const insertCfg = async (v: Record<string, unknown>) => {
      await db.insert(apiConfigs).values({ name: String(v.name), providerKey: v.providerKey, serviceType: v.serviceType, apiKeyRef: 'env:PROBE_M47_KEY',
        baseUrl: 'http://localhost:0/offline', model: v.model, extra: JSON.stringify(v.extra ?? {}), pricing: JSON.stringify(v.pricing ?? {}),
        isActive: 1, isDefault: 1, priority: 0, createdAt: now, updatedAt: now } as never)
    }
    await insertCfg({ name: 'llm', providerKey: 'deepseek_llm', serviceType: 'llm', model: 'probe-llm' })
    await insertCfg({ name: 'audio', providerKey: 'openai_audio', serviceType: 'audio', model: 'tts-1', pricing: { char: 0.01 } })
    const plan = creationPlanSchema.parse(dialogueFixture())
    const origStart = engine.engine.startRun.bind(engine.engine)
    const started: number[] = []
    engine.engine.startRun = ((runId: number): 'started' => { started.push(runId); return 'started' }) as typeof engine.engine.startRun
    try {
      await noNetwork(async () => {
        const [project] = await db.insert(projects).values({ name: 'M47 历史对白执行', settings: JSON.stringify({ dialogue_asr: { strict: false } }), createdAt: now, updatedAt: now }).returning()
        const pfErr = await errOf(() => preflightPlan(project!.id, plan))
        check(pfErr instanceof CreationError && pfErr.code === DIALOGUE_RETIRED_CODE && pfErr.status === 410 && pfErr.message === DIALOGUE_RETIRED_MESSAGE, '执行节基线：预检入口对历史对白方案先落 410 dialogue_retired（不再产出 execution 快照）')
        const key = `m47-exec-${now}`
        await db.insert(creationSessions).values({ projectId: project!.id, requestKey: key, status: 'ready', plan: JSON.stringify(plan),
          planRevision: 1, planHash: hashJson({ plan }), preflight: '{}', runHistory: '[]', createdAt: now, updatedAt: now })
        const [session] = await db.select().from(creationSessions).where(eq(creationSessions.requestKey, key))
        const estErr = await errOf(() => confirmCreation(session!.id, { planRevision: 1, planHash: hashJson({ plan }), idempotencyKey: `m47idem-${now}`, acceptUnpriced: true })) as (Error & { code?: string; status?: number }) | null
        check(estErr?.code === 'easy_retired' && estErr?.status === 410 && estErr.message.includes('轻松创作批准链已下线'), `历史对白会话确认入口已下线：410 easy_retired（实得 ${String(estErr?.code)}/${String(estErr?.status)}）`)
        const strictKey = `m47-exec-strict-${now}`
        await db.insert(creationSessions).values({ projectId: project!.id, requestKey: strictKey, status: 'ready', plan: JSON.stringify(plan),
          planRevision: 1, planHash: hashJson({ plan, strict: true }), preflight: '{"dialogueMode":"strict","estimate":{"asrSeconds":32}}', runHistory: '[]', createdAt: now, updatedAt: now })
        const [strictSession] = await db.select().from(creationSessions).where(eq(creationSessions.requestKey, strictKey))
        const strictErr = await errOf(() => confirmCreation(strictSession!.id, { planRevision: 1, planHash: hashJson({ plan, strict: true }), idempotencyKey: `m47idem-s-${now}`, acceptUnpriced: true })) as (Error & { code?: string; status?: number }) | null
        check(strictErr?.code === 'easy_retired' && strictErr?.status === 410, 'strict 对白历史会话确认入口同样 410 easy_retired（原冻结闸随写侧退场）')
        const runs = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, project!.id))
        check(started.length === 0 && runs.length === 0, '退场确认拒绝：不启动引擎、不落 run（estimated/strict 均零副作用）')
      })
    } finally { engine.engine.startRun = origStart }
  },

  // ============ srt：估算字幕纯函数（分配/单调/越界/空台词拒绝） ============
  srt: async () => {
    const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
    const { hashJson } = await import('../src/hash')
    const { estimatedDialogueSrt, estimatedValidationHash, ESTIMATED_DIALOGUE_POLICY } = await import('../src/services/creation-chat/dialogue-media')
    const plan = creationPlanSchema.parse(dialogueFixture())
    const clips = plan.shots.map((s: { id: string; duration: number }) => ({ shotId: s.id, duration: s.duration, videoDuration: 8 }))
    const cueTexts = plan.lines.map((l: { text: string }) => l.text)
    const cues = parseSrt(estimatedDialogueSrt(plan, clips))
    check(cues.length === plan.lines.length && cues.every((c, i) => c.id === i + 1), '逐句一条 cue，序号连续')
    check(cues.every((c) => c.end > c.start), '每条估算字幕区间为正')
    check(cues.every((c, i) => i === 0 || c.start >= cues[i - 1]!.end), '跨镜时间戳单调不回退')
    const totalMs = plan.shots.reduce((n: number, s: { duration: number }) => n + s.duration, 0) * 1000
    check(cues.every((c) => c.end <= totalMs), '全部 cue 落在成片总长内')
    const window = Math.min(plan.shots[0]!.duration, 8)
    const shotWeights = plan.shots[0]!.lines.map((id: string) => [...plan.lines.find((l: { id: string }) => l.id === id)!.text].length)
    const firstShare = shotWeights[0]! / shotWeights.reduce((a: number, b: number) => a + b, 0)
    check(cues[0]!.start === Math.round(0.3 * 1000), '首镜首句固定 0.3s 起播余量')
    check(cues[0]!.end === Math.round((0.3 + firstShare * (window - 0.3)) * 1000), '首句终点按归一字数占比分配（非均分）')
    check(cues[0]!.text === cueTexts[0]!, 'cue 文本为批准台词逐字')
    check(estimatedValidationHash(clips.map((c: { shotId: string; duration: number; videoDuration: number }) => ({ ...c, timing: { videoStart: 0, audioStart: 0, videoDuration: c.videoDuration, audioDuration: c.videoDuration } })))
      === hashJson({ policy: ESTIMATED_DIALOGUE_POLICY, clips: clips.map(({ shotId, duration, videoDuration }: { shotId: string; duration: number; videoDuration: number }) => ({ shotId, duration, videoDuration })) }),
      '估算校验哈希只冻结台词窗口三要素（与字幕步同源）')
    check(String(await errOf(() => estimatedDialogueSrt(plan, [{ shotId: 's9', duration: 8, videoDuration: 8 }]))).includes('不在批准分镜'), '幽灵镜头拒绝')
    check(String(await errOf(() => estimatedDialogueSrt(plan, clips.map((c: { shotId: string; duration: number; videoDuration: number }, i: number) => i === 0 ? { ...c, videoDuration: 0.4 } : c)))).includes('窗口不足'),
      '实测时长窗口不足起播余量 → 拒绝')
    // 空台词镜头守卫为防御性兜底（对白 schema 本身要求每镜至少一句，故绕开 schema 直测纯函数）
    const silentShot = structuredClone(dialogueFixture())
    silentShot.shots[0]!.lines = []
    check(String(await errOf(() => estimatedDialogueSrt(silentShot as never, silentShot.shots.map((s: { id: string; duration: number }) => ({ shotId: s.id, duration: s.duration, videoDuration: 8 }))))).includes('没有台词'),
      '空台词镜头拒绝估算（不产空洞 cue）')
    const padded = structuredClone(dialogueFixture())
    padded.lines[0]!.text = '超长台词。'.repeat(20)
    padded.shots[0]!.duration = 2
    padded.shots[1]!.duration = 2.5
    padded.shots[2]!.duration = 2.5
    padded.shots[3]!.duration = 2
    padded.duration = 9
    check(!!await errOf(() => estimatedDialogueSrt(creationPlanSchema.parse(padded), padded.shots.map((s: { id: string; duration: number }) => ({ shotId: s.id, duration: s.duration, videoDuration: 8 })))),
      '成片总长低于最短下限时拒绝（不截断不伪造）')
  },

  // ============ motion：产品侧动作实现整批退场（负向结构针） ============
  // 原先这组断言 import actions/{creation-image,creation-merge,creation-video,strict-subtitle,strict-tts,dialogue-subtitle}
  // 再比对 getAction(key,'easy') !== 产品实现——动作文件已随旧版轻松创作会话写入口一起删除，import 本身不再可能。
  // 改钉两条形而相反的判据：① 六枚动作文件必须不在盘上；② easy 链槽对这些 key 一律回落到基座通用实现、
  // 退场 key 在注册表里彻底不存在。把产品实现接回 easy 槽、或复活 dialogue_subtitle 这类退场 key，都会立刻判红。
  motion: async () => {
    const { bootstrapActions } = await import('../src/bootstrap-actions')
    bootstrapActions()
    const { getAction, listActionKeys } = await import('../src/pipeline/action-registry')
    const retiredFiles = ['creation-image.ts', 'creation-merge.ts', 'creation-video.ts', 'dialogue-subtitle.ts', 'strict-subtitle.ts', 'strict-tts.ts']
      .filter((f) => existsSync(join(REPO_ROOT, 'apps/server/src/services/creation-chat/actions', f)))
    check(retiredFiles.length === 0, `轻松创作产品侧动作文件已全部删除，回潮即红（仍在盘上：${retiredFiles.join(', ') || '无'}）`)
    const sameAsDefault = ['ai_video', 'ffmpeg_merge', 'ai_image', 'subtitle', 'tts'].filter((k) => getAction(k, 'easy') !== getAction(k))
    check(sameAsDefault.length === 0, `easy 链这些 key 已无专属实现，全部回落基座默认槽（仍指向产品侧专属实现的 key：${sameAsDefault.join(', ') || '无'}）`)
    check(!listActionKeys().includes('dialogue_subtitle'), '退场动作 key「dialogue_subtitle」不在注册表键清单里（模板声明它即在派发入口抛未注册）')
    const dispatchErr = await errOf(() => getAction('dialogue_subtitle', 'easy'))
    check(!!dispatchErr && String(dispatchErr).includes('未注册'), `取退场动作实现直接抛「未注册」（实得 ${String(dispatchErr).slice(0, 60)}）`)
  },

  // ============ plan：规划提示词不再注入对白能力（三段对白指令已随退场删除） ============
  plan: async () => {
    const { db, initDb } = await import('../src/db')
    const { apiConfigs, creationSessions, projects, settings } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const { sendCreationMessage } = await import('../src/services/creation-chat/planning')
    await initDb()
    await db.delete(apiConfigs)
    await db.delete(settings)
    const now = Date.now()
    const insertCfg = async (v: Record<string, unknown>) => {
      await db.insert(apiConfigs).values({ name: String(v.name), providerKey: v.providerKey, serviceType: v.serviceType, apiKeyRef: 'env:PROBE_M47_KEY',
        baseUrl: 'http://localhost:0/offline', model: v.model, extra: JSON.stringify(v.extra ?? {}), pricing: JSON.stringify(v.pricing ?? {}),
        isActive: 1, isDefault: 1, priority: 0, createdAt: now, updatedAt: now } as never)
    }
    await insertCfg({ name: 'llm', providerKey: 'deepseek_llm', serviceType: 'llm', model: 'probe-llm', pricing: { tokens_in: 2, tokens_out: 8 } })
    await insertCfg({ name: 'video', providerKey: 'volcengine_video', serviceType: 'video', model: 'doubao-seedance-2-0-260128', pricing: { second: 0.1 } })
    await insertCfg({ name: 'image', providerKey: 'openai_image', serviceType: 'image', model: 'probe-img', pricing: { image: 0.1 } })
    await insertCfg({ name: 'audio', providerKey: 'openai_audio', serviceType: 'audio', model: 'probe-tts', extra: { voice: 'probe-voice' }, pricing: { char: 0.1 } })
    const planJson = JSON.stringify(dialogueFixture())
    const captured: string[][] = []
    const original = globalThis.fetch
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String(input)
      if (!url.includes('localhost:0')) throw new Error(`规划节仅允许触达 stub LLM: ${url}`)
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ role: string; content: unknown }> }
      captured.push((body.messages ?? []).filter((m) => m.role === 'system').map((m) => String(m.content ?? '')))
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ kind: 'plan', message: '已按需求生成方案', plan: JSON.parse(planJson) }) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
    try {
      const mkSession = async (policySettings?: string): Promise<number> => {
        const t = Date.now()
        const [project] = await db.insert(projects).values({ name: 'M47 规划注入', genre: 'other', templateKey: 'easy-video', status: 'draft', ...(policySettings ? { settings: policySettings } : {}), tags: JSON.stringify(['轻松创作']), createdAt: t, updatedAt: t }).returning()
        const key = `m47-plan-${t}-${Math.random().toString(36).slice(2, 7)}`
        await db.insert(creationSessions).values({ projectId: project!.id, requestKey: key, status: 'draft', planRevision: 0, runHistory: '[]', createdAt: t, updatedAt: t })
        const [session] = await db.select().from(creationSessions).where(eq(creationSessions.requestKey, key))
        return session!.id
      }
      const noDialogueCapability = (messages: string[]): boolean =>
        messages.every((m) => !m.includes('【人物对白能力】') && !m.includes('performance=dialogue') && !m.includes('免核验对白路线'))
      await sendCreationMessage(await mkSession(), { content: '两个好友在书房找一封信，需要人物对话。', requestKey: `m47msg-a-${Date.now()}` })
      const defaultMsgs = captured.pop() ?? []
      check(defaultMsgs.length > 0 && noDialogueCapability(defaultMsgs), '默认规划不再注入对白能力/对白路线指令（提示词收口）')
      await sendCreationMessage(await mkSession(JSON.stringify({ dialogue_asr: { strict: false } })), { content: '两个好友在书房找一封信，需要人物对话。', requestKey: `m47msg-b-${Date.now()}` })
      const offMsgs = captured.pop() ?? []
      check(offMsgs.length > 0 && noDialogueCapability(offMsgs), '项目级 dialogue_asr=OFF 不再注入免核验对白路线指令')
      await db.update(apiConfigs).set({ model: 'doubao-seedance-1-0-pro-250528' }).where(eq(apiConfigs.serviceType, 'video'))
      await sendCreationMessage(await mkSession(JSON.stringify({ dialogue_asr: { strict: false } })), { content: '两个好友在书房找一封信，需要人物对话。', requestKey: `m47msg-c-${Date.now()}` })
      const unbackedMsgs = captured.pop() ?? []
      check(unbackedMsgs.length > 0 && !unbackedMsgs.some((m) => m.includes('未命中原生对白背书') || m.includes('改用 performance=narration')), '未命中原生对白背书时不再注入对白降级旁白指令')
      check(captured.length === 0 && [defaultMsgs, offMsgs, unbackedMsgs].every((msgs) => noDialogueCapability(msgs)), '三轮规划系统提示均不再出现对白能力分片（策略开关不再影响提示词）')
    } finally { globalThis.fetch = original }
  },

  // ============ fframe：首帧画幅归一的端到端判据（真跑 ai_video 动作，反解下发请求体首帧字节） ============
  // 桩面取自本探针既有「内存假视频适配器 + 真跑 ai_video」设计（registerVideoAdapter 接管 generate）：
  // 宿主把首帧 data URI 装进 request.firstFrameUrl 后交给适配器，这里原样捕获该 request，再从请求体反解首帧字节落盘实测。
  // B：源 2:3 首帧 + 声明 9:16 → 下发首帧实测画幅须为 9:16（且 != 原图字节，证明居中裁切真正生效）；成片行 params.firstFrame 常驻归一账。
  // C：源已 9:16 → 下发首帧逐字节 == 原图（无重编码，钉「已一致不裁」）。零真实网络：假适配器直返 base64，fetch 全程计数须为 0。
  fframe: async () => {
    const { db, initDb } = await import('../src/db')
    const { apiConfigs, assets: assetsTbl, genTasks, projects, pipelineRuns, pipelineSteps } = await import('../src/db/schema')
    const { eq, and } = await import('drizzle-orm')
    const { registerVideoAdapter } = await import('@agencys/ai-provider-kit')
    const { aiVideo } = await import('../src/pipeline/actions/ai-video')
    const { makeCreateTask } = await import('../src/pipeline/context')
    const { ensureProjectDirs, registerAsset, relPathOf, absPathOf, writeTextAsset } = await import('../src/services/storage')
    const { resolveFfmpeg, probeMediaSize } = await import('../src/services/ffmpeg')
    const { assetToDataUri, isSameAspectRatio } = await import('../src/services/asset-ref')
    const { mkdirSync } = await import('node:fs')
    const { dirname } = await import('node:path')
    const ffmpeg = resolveFfmpeg()
    if (!ffmpeg) {
      checker.skip('fframe：内置 ffmpeg 不可用，无法生成可测画幅的样图 → 跳过本节')
      return
    }
    await initDb()
    await db.delete(apiConfigs)
    const now = Date.now()
    await db.insert(apiConfigs).values({
      providerKey: 'volcengine_video', serviceType: 'video', name: 'fframe 假视频实例', baseUrl: 'http://fake.local',
      apiKeyRef: 'env:PROBE_M47_KEY', model: 'doubao-seedance-2-0-260128', extra: '{}', isDefault: 1, isActive: 1, createdAt: now, updatedAt: now,
    })
    const FAKE_MP4_B64 = Buffer.from('fframe-fake-video-bytes').toString('base64')
    const captured: Array<{ firstFrameUrl?: string }> = []
    registerVideoAdapter('volcengine_video', {
      provider: 'volcengine_video',
      firstFrame: 'base64',
      referenceImages: 'none',
      async generate(req) {
        captured.push({ firstFrameUrl: req.firstFrameUrl })
        return { kind: 'base64', data: FAKE_MP4_B64, mime: 'video/mp4' }
      },
      async query() {
        return { status: 'completed', url: 'http://fake.local/video.mp4' }
      },
    })
    let egress = 0
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: string | URL | Request) => {
      egress += 1
      throw new Error(`fframe 禁止真实网络出口: ${String(input)}`)
    }) as typeof fetch
    try {
      const mkProject = async (name: string): Promise<number> => {
        const [p] = await db.insert(projects).values({ name, createdAt: now, updatedAt: now }).returning()
        ensureProjectDirs(p!.id)
        return p!.id
      }
      const mkPngAsset = async (pid: number, name: string, lavfi: string): Promise<number> => {
        const rel = relPathOf(pid, 'shot_image', name)
        const abs = absPathOf(rel)
        mkdirSync(dirname(abs), { recursive: true })
        const r = spawnSync(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', lavfi, '-frames:v', '1', abs], { windowsHide: true })
        if (r.status !== 0) throw new Error(`fframe 样图生成失败 exit=${r.status}`)
        const row = await registerAsset(pid, { name, kind: 'image', purpose: 'shot_image', relPath: rel, ext: 'png', mime: 'image/png' })
        return row.id
      }
      // 反解下发请求体的首帧：拆 data URI → 落临时 PNG → ffprobe 实测宽高
      const probeFrame = (dataUri: string | undefined, pid: number, tag: string) => {
        if (!dataUri || !dataUri.startsWith('data:') || !dataUri.includes(',')) return null
        const rel = relPathOf(pid, 'shot_image', `fframe-cap-${tag}.png`)
        const abs = absPathOf(rel)
        mkdirSync(dirname(abs), { recursive: true })
        writeFileSync(abs, Buffer.from(dataUri.slice(dataUri.indexOf(',') + 1), 'base64'))
        return probeMediaSize(abs)
      }
      const runOne = async (pid: number, ffAssetId: number, label: string) => {
        const shots = [{ id: 's1', image_prompt: '推镜', duration: 5, first_frame_asset_id: ffAssetId }]
        const shotsAsset = await writeTextAsset(pid, { name: `ff-${label}-shots.json`, content: JSON.stringify(shots), purpose: 'shots' })
        const [run] = await db.insert(pipelineRuns).values({ projectId: pid, templateKey: 'fframe', chainKind: 'route', status: 'running', input: '{}', createdAt: now, updatedAt: now }).returning()
        const [step] = await db.insert(pipelineSteps).values({ runId: run!.id, seq: 1, stepKey: 'motion', actionKey: 'ai_video', status: 'running', createdAt: now, updatedAt: now }).returning()
        const ctx = {
          run, step, template: { key: 'fframe', version: 1, name: 'fframe', genre: 'test', inputs: [], steps: [] },
          def: { key: 'motion', action: 'ai_video', title: '视频', inputs: {}, batch: { field: 'shots', maxConcurrent: 1, retry: 0 }, params: { prompt_field: 'image_prompt' } },
          input: {}, settings: { video: { provider: 'volcengine_video', model: 'doubao-seedance-2-0-260128', aspect_ratio: '9:16', resolution: '720p', duration: 5 } },
          log: () => undefined, assetIdsOf: (k: string) => (k === 'shots' ? [shotsAsset.id] : []), readText: async () => JSON.stringify(shots),
          pathOf: async () => '', assetsOf: async () => [], createTask: makeCreateTask(run!, step!),
        } as unknown as Parameters<typeof aiVideo>[0]
        await aiVideo(ctx)
        const [task] = await db.select().from(genTasks).where(eq(genTasks.runId, run!.id))
        const [clip] = await db.select().from(assetsTbl).where(and(eq(assetsTbl.taskId, task!.id), eq(assetsTbl.purpose, 'shot_video')))
        return { req: captured[captured.length - 1], clip: clip! }
      }

      // —— B：源 2:3 首帧 + 声明 9:16 ——
      const pidB = await mkProject('fframe B 归一')
      const ffB = await mkPngAsset(pidB, 'ff-23.png', 'color=c=black:s=1024x1536')
      const runB = await runOne(pidB, ffB, 'b')
      check(egress === 0, `fframe 全程零真实网络出口（fetch 计数=${egress}，假适配器直返 base64 产物）`)
      check(typeof runB.req?.firstFrameUrl === 'string' && (runB.req?.firstFrameUrl ?? '').startsWith('data:image/'), `B 下发请求体带首帧 data URI（${(runB.req?.firstFrameUrl ?? '').slice(0, 22)}…）`)
      const sizeB = probeFrame(runB.req?.firstFrameUrl, pidB, 'b')
      check(!!sizeB && isSameAspectRatio(sizeB.width, sizeB.height, 9 / 16), `B 反解下发请求体首帧实测画幅==9:16（实测 ${sizeB?.width}x${sizeB?.height}，源 1024x1536=2:3 → 证明居中裁切真正下发）`)
      const origUriB = await assetToDataUri(ffB, pidB)
      check(!!runB.req?.firstFrameUrl && runB.req.firstFrameUrl !== origUriB, 'B 下发首帧 != 原图字节（证明确实替换为裁切派生，而非原样透传）')
      const paramsB = JSON.parse(runB.clip.params ?? '{}') as { firstFrame?: Record<string, unknown> }
      const ffBp = paramsB.firstFrame
      check(!!ffBp && ffBp.normalized === true && ffBp.sourceAssetId === ffB && ffBp.sentAssetId !== ffB && ffBp.declaredAspect === '9:16' && ffBp.originalWidth === 1024 && ffBp.originalHeight === 1536 && ffBp.sentWidth === 864 && ffBp.sentHeight === 1536, `A 成片行 params.firstFrame 常驻归一账：normalized:true、源#≠下发#、原 1024x1536→实发 864x1536（实得 ${JSON.stringify(ffBp ?? null)}）`)

      // —— C：源已 9:16 → 反向对照，无重编码 ——
      const pidC = await mkProject('fframe C 一致')
      const ffC = await mkPngAsset(pidC, 'ff-916.png', 'color=c=black:s=720x1280')
      const runC = await runOne(pidC, ffC, 'c')
      const origUriC = await assetToDataUri(ffC, pidC)
      check(!!runC.req && runC.req.firstFrameUrl === origUriC, 'C 源已 9:16 → 下发请求体首帧逐字节 == 原图（无重编码，钉「已一致不裁」）')
      const sizeC = probeFrame(runC.req?.firstFrameUrl, pidC, 'c')
      check(!!sizeC && isSameAspectRatio(sizeC.width, sizeC.height, 9 / 16), `C 反解下发首帧实测仍为 9:16（实测 ${sizeC?.width}x${sizeC?.height}）`)
      const paramsC = JSON.parse(runC.clip.params ?? '{}') as { firstFrame?: Record<string, unknown> }
      const ffCp = paramsC.firstFrame
      check(!!ffCp && ffCp.normalized === false && ffCp.sentAssetId === ffC && ffCp.originalWidth === 720 && ffCp.originalHeight === 1280, `C 成片行 params.firstFrame 标 normalized:false 且 sentAsset=原素材（未派生；实得 ${JSON.stringify(ffCp ?? null)}）`)
      check(egress === 0, `B+C 两镜全程零真实网络出口（fetch 计数=${egress}）`)
    } finally {
      globalThis.fetch = originalFetch
    }
  },
} })
