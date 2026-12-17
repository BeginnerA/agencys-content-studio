/**
 * 探针（轻松创作配乐：工作台写面诚实性 / 配乐契约 / 预检闸门 / 默认档 / 改档 / 严格合成选曲 / 成本恢复）——手动执行：
 *   cd apps/server && node --import tsx scripts/probe-easy-bgm.ts [--section=honesty|contract|preflight|plan|bind|compose|resume]
 *
 * 隔离策略：isolatedEnv('easy-bgm', { bridge: ['prompts'] }) 一次性临时目录（独立 studio.db + workspace），
 * 必须先于任何 src import；模板目录只读拷贝进隔离区。零网络零付费：fetch 只放行离线 llm 端点，
 * engine.startRun 全程打桩，绝不触发媒体或音乐供应商请求。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, REPO_ROOT, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup, tmp } = isolatedEnv('easy-bgm', { bridge: ['prompts'] })
cpSync(join(REPO_ROOT, 'workspace', 'templates'), join(tmp, 'workspace', 'templates'), { recursive: true })
process.env.PROBE_EASY_BGM_KEY = 'probe-offline-secret-key-bgm'
// 隔离策略补一条：预检的曲库候选统计会把 MONTAGE_BGM_DIR 目录内文件计入，
// 若沿用开发机真实曲库，候选数会随机器漂移。这里指向隔离区下的空目录，让候选数只由夹具决定。
process.env.MONTAGE_BGM_DIR = join(tmp, 'bgm-library')
mkdirSync(process.env.MONTAGE_BGM_DIR, { recursive: true })

const SECTIONS = ['honesty', 'contract', 'preflight', 'plan', 'bind', 'compose', 'resume'] as const

/** 3 镜 × 10 秒 = 30 秒（与既有创作探针同夹具，最小化漂移） */
function makePlan(mode: 'dynamic' | 'slideshow') {
  return {
    title: '配乐探针短片', summary: '三段讲清一件事', genre: 'science' as const, duration: 30,
    aspectRatio: '9:16' as const, language: 'zh-CN' as const, mode, style: '轻松科普',
    script: '第一段。\n第二段。\n第三段。',
    lines: [{ id: 'l1', text: '第一段' }, { id: 'l2', text: '第二段' }, { id: 'l3', text: '第三段' }],
    shots: [
      { id: 's1', duration: 10, image_prompt: '特写一', motion_prompt: '缓推', lines: ['l1'] },
      { id: 's2', duration: 10, image_prompt: '特写二', motion_prompt: '缓推', lines: ['l2'] },
      { id: 's3', duration: 10, image_prompt: '特写三', motion_prompt: '缓推', lines: ['l3'] },
    ],
  }
}

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-easy-bgm')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  // fetch 桩：只放行离线 llm；媒体/生乐一律拒绝（本轮探针不真出音）
  const originalFetch = globalThis.fetch
  let llmContent = ''
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input)
    if (!url.startsWith('http://localhost:0/offline') || !url.includes('/chat/completions')) throw new Error('探针禁止外部网络 / 媒体生成')
    void init
    return new Response(JSON.stringify({ choices: [{ message: { content: llmContent }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch

  const { engine } = await import('../src/pipeline/engine')
  engine.startRun = ((runId: number) => { void runId; return 'started' }) as typeof engine.startRun
  engine.isRunning = (() => false) as typeof engine.isRunning

  const { initDb, db } = await import('../src/db')
  await initDb()
  const { apiConfigs, assets, creationMessages, creationSessions, pipelineRuns, projects, settings, usageRecords } = await import('../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const { hashJson } = await import('../src/hash')
  const { preflightPlan } = await import('../src/services/creation-chat/preflight')
  const { confirmCreation } = await import('../src/services/creation-chat/execution')
  const { createRunRow } = await import('../src/services/run-create')

  const mkProject = async (name: string): Promise<number> => {
    const t = Date.now()
    // 声线闸门凭证：makeProRun 经 createRunRow 建 quick-video 对照 run（含配音步骤），本探针验合成设置链种守卫，
    // 与声线取值无关 → 项目音频默认声线取夹具实例现配音（显式档命中且在该端点候选内，零执行影响）
    return (await db.insert(projects).values({ name, brief: 'b', genre: 'other', templateKey: 'easy-video', status: 'draft', settings: JSON.stringify({ audio: { voice: 'alloy' } }), tags: '[]', createdAt: t, updatedAt: t }).returning())[0]!.id
  }

  type SeedOpts = { unpriced?: ('image' | 'video' | 'audio' | 'music')[]; withMusic?: boolean }
  const seedEndpoints = async (over: SeedOpts = {}): Promise<void> => {
    for (const kind of ['llm', 'audio', 'image', 'video', 'music'] as const) await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, kind))
    const t = Date.now()
    // 计价夹具按「服务类型」逐个判定是否未计价：只点名单一类型时其余类型仍保留单价，
    // 断言才能分辨「哪一类代价未知」，不会被整体无价淹没。
    const price = (kind: 'image' | 'video' | 'audio' | 'music', unit: string): string => (over.unpriced ?? []).includes(kind) ? '{}' : JSON.stringify({ [unit]: 0.1 })
    const insert = (v: Record<string, unknown>): Promise<unknown> => db.insert(apiConfigs).values({ name: String(v.name), providerKey: v.providerKey, serviceType: v.serviceType, apiKeyRef: 'env:PROBE_EASY_BGM_KEY', baseUrl: 'http://localhost:0/offline', model: v.model, extra: JSON.stringify(v.extra ?? {}), pricing: String(v.pricing ?? '{}'), isActive: 1, isDefault: 1, priority: 0, createdAt: t, updatedAt: t } as never)
    await insert({ name: 'llm', providerKey: 'deepseek_llm', serviceType: 'llm', model: 'probe-llm', pricing: '{"tokens_in":2,"tokens_out":8}' })
    await insert({ name: 'audio', providerKey: 'openai_audio', serviceType: 'audio', model: 'probe-tts', extra: { voice: 'alloy' }, pricing: price('audio', 'char') })
    await insert({ name: 'image', providerKey: 'openai_image', serviceType: 'image', model: 'probe-img', pricing: price('image', 'image') })
    await insert({ name: 'video', providerKey: 'siliconflow_video', serviceType: 'video', model: 'Wan2.2-I2V-A14B', extra: { creationCapabilities: { model: 'Wan2.2-I2V-A14B', verified: true, modes: ['i2v', 't2v'], durations: [10], aspectRatios: ['9:16', '16:9', '1:1'], resolution: '720p' } }, pricing: price('video', 'second') })
    if (over.withMusic) await insert({ name: 'music', providerKey: 'aliyun_bailian_music', serviceType: 'music', model: 'fun-music-v1', pricing: price('music', 'second') })
  }

  /** 直建「待确认」会话：绕过 LLM 规划，但预检与哈希走真源（与既有创作探针同口径）。
   *  projectId 仅在需要夹具前置（如先登记曲库音频）时由调用方传入；缺省自建项目，既有节行为不变。 */
  const makeReadySession = async (mode: 'dynamic' | 'slideshow', planOver: Record<string, unknown> = {}, projectId?: number) => {
    const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
    const pid = projectId ?? await mkProject(`probe-easy-bgm-${mode}-${Date.now()}`)
    const plan = creationPlanSchema.parse({ ...makePlan(mode), ...planOver })
    const pf = await preflightPlan(pid, plan)
    const t = Date.now()
    const [s] = await db.insert(creationSessions).values({
      projectId: pid, requestKey: `easybgm${mode}${t}`, status: pf.ready ? 'ready' : 'draft', plan: JSON.stringify(plan),
      planRevision: 1, planHash: pf.execution ? hashJson({ plan, execution: pf.execution }) : null, preflight: JSON.stringify(pf), runHistory: '[]', createdAt: t, updatedAt: t,
    }).returning()
    return { projectId: pid, sessionId: s!.id, plan, pf }
  }

  const errOf = async (fn: () => Promise<unknown>): Promise<{ code: string; message: string; status?: number }> => {
    try { await fn(); return { code: '', message: '未抛错' } }
    catch (e) {
      const err = e as { code?: string; message: string; status?: number }
      return { code: String(err.code ?? ''), message: err.message, ...(err.status !== undefined ? { status: err.status } : {}) }
    }
  }

  /** creationDetail 的 preflight 在类型层按 JSON 兜底推断为 null；探针只取运行时真实形状的两个视图字段 */
  type ProbePreflightView = {
    execution: { endpoints: { music?: { model: string } } } | null
    musicPreview: { mode: string } | null
  }
  const pfView = (detail: { session: { preflight: unknown } }): ProbePreflightView | null =>
    detail.session.preflight as ProbePreflightView | null

  /** 真确认 → 真轻松创作 run（chainKind='easy'）；对照 run 走非创作模板。
   *  projectId 仅夹具前置用（先登记曲库音频再走真确认），缺省沿用 makeReadySession 自建项目。 */
  const makeEasyRun = async (mode: 'dynamic' | 'slideshow' = 'slideshow', planOver: Record<string, unknown> = {}, projectId?: number) => {
    const ready = await makeReadySession(mode, planOver, projectId)
    const s = (await db.select().from(creationSessions).where(eq(creationSessions.id, ready.sessionId)))[0]!
    const { runId } = await confirmCreation(ready.sessionId, { planRevision: s.planRevision, planHash: s.planHash, idempotencyKey: `easybgm${Date.now()}${Math.random().toString(36).slice(2, 8)}`, acceptUnpriced: true })
    // 引擎 startRun 已打桩（零媒体零计费），run 停在 queued；而合成设置写面只对 completed/failed 开放
    // （requireEditableRun 先于链种守卫执行），故把执行痕迹补到终态再测。链种标记 chainKind='easy' 原样保留，
    // 守卫照常命中——这里补的是「可编辑」前置态，不是绕过链种判定（与既有创作探针补执行痕迹同法）。
    await db.update(pipelineRuns).set({ status: 'completed', updatedAt: Date.now() }).where(eq(pipelineRuns.id, runId))
    const run = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId)))[0]!
    return { ...ready, run }
  }
  const makeProRun = async (projectId: number) => {
    const run = await createRunRow({ projectId, templateKey: 'quick-video', input: { idea: '配乐对照组' } })
    // 同 makeEasyRun：补到终态使合成设置写面可达；非创作模板 chainKind=null → 链种守卫不命中（对照能力不回退）。
    await db.update(pipelineRuns).set({ status: 'completed', updatedAt: Date.now() }).where(eq(pipelineRuns.id, run.id))
    return (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, run.id)))[0]!
  }

  /** 项目内音频资产（真实登记入口）：曲库候选夹具 */
  const seedAudioAsset = async (projectId: number, name = 'probe-track.mp3'): Promise<number> => {
    const { registerAsset, relPathOf, absPathOf } = await import('../src/services/storage')
    const rel = relPathOf(projectId, 'audio', name)
    mkdirSync(join(absPathOf(rel), '..'), { recursive: true })
    writeFileSync(absPathOf(rel), Buffer.from('ID3 probe audio placeholder'))
    const a = await registerAsset(projectId, { name, kind: 'audio', purpose: 'source', relPath: rel, ext: 'mp3', mime: 'audio/mpeg', fileSize: 27, duration: 30, tags: [], params: {} })
    return a.id
  }

  const runners: Record<string, () => Promise<void>> = {
    honesty: async () => {
      const { bindBgmFromAsset, bindBgmFromUpload, bindSfxFromAsset, bindSfxFromUpload, getComposeConfig, updateComposeConfig } = await import('../src/services/compose-config')
      await seedEndpoints()
      const easy = await makeEasyRun()
      const assetId = await seedAudioAsset(easy.projectId)

      const bgmAsset = await errOf(() => bindBgmFromAsset(easy.run.id, assetId))
      check(bgmAsset.code === 'easy_chain_locked' && bgmAsset.status === 409, '轻松创作 run 从素材绑定 BGM → 409 easy_chain_locked')
      check(bgmAsset.message.includes('随批准方案冻结') && bgmAsset.message.includes('确认卡') && bgmAsset.message.includes('专业链'), 'BGM 拒绝文案给出三条可行动出路')
      const bgmUpload = await errOf(() => bindBgmFromUpload(easy.run.id, { name: 'x.mp3', data: new Uint8Array([1, 2, 3]) }))
      check(bgmUpload.code === 'easy_chain_locked' && bgmUpload.status === 409, '轻松创作 run 上传绑定 BGM → 409（multipart 分支同一守卫）')
      const sfxAsset = await errOf(() => bindSfxFromAsset(easy.run.id, 's1', assetId))
      check(sfxAsset.code === 'easy_chain_locked' && sfxAsset.status === 409, '轻松创作 run 逐镜音效绑定 → 409')
      check(sfxAsset.message.includes('不做逐镜音效') && sfxAsset.message.includes('专业链'), '音效拒绝文案如实说明能力归属')
      const sfxUpload = await errOf(() => bindSfxFromUpload(easy.run.id, 's1', { name: 'x.mp3', data: new Uint8Array([1, 2, 3]) }))
      check(sfxUpload.code === 'easy_chain_locked' && sfxUpload.status === 409, '轻松创作 run 上传音效 → 409')

      const cfg = await getComposeConfig(easy.run.id)
      check(cfg.easyChain === true, '合成配置读面透出 easyChain=true（前端据此隐藏假承诺入口）')
      const vol = await updateComposeConfig(easy.run.id, { bgm_volume: 0.15 })
      check(vol.bgm_volume === 0.15, '轻松创作 run 音量微调仍开放（严格合成确实读取该键）')

      const pro = await makeProRun(easy.projectId)
      const proCfg = await getComposeConfig(pro.id)
      check(proCfg.easyChain === false, '非创作链 run 透出 easyChain=false')
      const proBgm = await bindBgmFromAsset(pro.id, assetId)
      check(proBgm.id > 0 && proBgm.purpose === 'bgm', '非严格 run 绑定 BGM 仍成功（既有能力不回退）')
      const proSfx = await bindSfxFromAsset(pro.id, 's1', assetId)
      check(proSfx.id > 0, '非严格 run 逐镜音效仍成功')
      const proUpload = await bindBgmFromUpload(pro.id, { name: 'probe-upload.mp3', data: new Uint8Array([1, 2, 3, 4]) })
      check(proUpload.id > 0, '非严格 run 上传 BGM 仍成功')

      // 返修合成输入面：preview 与 apply 共用 validateAssetBindings，直接断言这一共享口径即证明两面同源。
      // current 按 ComposeInputCurrentState 契约构造最小合法形状（本组无 shot-select，不触发在用旧值回填）。
      const { EASY_CHAIN_BGM_MESSAGE, EASY_CHAIN_SFX_MESSAGE } = await import('../src/services/compose-config')
      const { validateAssetBindings } = await import('../src/services/rework/compose-input-preview')
      const reworkCurrent = { config: {}, bgmAssetId: null, sfxByShot: {}, selectedByShot: {} }
      const reworkBgm = await validateAssetBindings({ changes: [{ kind: 'bgm', assetId }], projectId: easy.projectId, runId: easy.run.id, current: reworkCurrent })
      check(reworkBgm.errors.some((e) => e.code === 'easy_chain_locked' && e.message === EASY_CHAIN_BGM_MESSAGE), '返修换绑 BGM：轻松创作 run 共享校验拒绝且文案与工作台常量逐字相同')
      const reworkSfx = await validateAssetBindings({ changes: [{ kind: 'sfx', shotId: 's1', assetId }], projectId: easy.projectId, runId: easy.run.id, current: reworkCurrent })
      check(reworkSfx.errors.some((e) => e.code === 'easy_chain_locked' && e.message === EASY_CHAIN_SFX_MESSAGE), '返修加逐镜音效：轻松创作 run 共享校验拒绝且文案与工作台常量逐字相同')
      const reworkRemove = await validateAssetBindings({ changes: [{ kind: 'bgm', assetId: null }], projectId: easy.projectId, runId: easy.run.id, current: reworkCurrent })
      check(reworkRemove.errors.length === 0, '轻松创作 run 返修移除 BGM 仍开放（assetId=null 不触发链种守卫）')
      // 同一批变更里既有「移除」又有「换绑」：移除开放不等于整批豁免，拒因只来自换绑那一项。
      const reworkMixed = await validateAssetBindings({ changes: [{ kind: 'bgm', assetId: null }, { kind: 'bgm', assetId }], projectId: easy.projectId, runId: easy.run.id, current: reworkCurrent })
      check(reworkMixed.errors.length === 1 && reworkMixed.errors[0]!.code === 'easy_chain_locked', '同批「移除 + 换绑」：移除不豁免换绑，恰一条 easy_chain_locked')
      // 非法资产同时命中「链种不允许」与「资产不存在」时，首条拒因必须是链种原因（compose-input 面 code 取 errors[0]）。
      const reworkGhost = await validateAssetBindings({ changes: [{ kind: 'bgm', assetId: 987_654_321 }], projectId: easy.projectId, runId: easy.run.id, current: reworkCurrent })
      check(reworkGhost.errors[0]?.code === 'easy_chain_locked' && reworkGhost.errors.some((e) => e.code === 'bad_asset'), '非法资产 + 轻松创作链：errors[0] 为 easy_chain_locked，bad_asset 随后')
      const reworkConfig = await validateAssetBindings({ changes: [{ kind: 'compose-config', patch: { bgm_volume: 0.2 } }], projectId: easy.projectId, runId: easy.run.id, current: reworkCurrent })
      const reworkDuration = await validateAssetBindings({ changes: [{ kind: 'shot-duration', shotId: 's1', sec: 12 }], projectId: easy.projectId, runId: easy.run.id, current: reworkCurrent })
      check(reworkConfig.errors.length === 0 && reworkDuration.errors.length === 0, '轻松创作 run 纯配置/纯时长返修不新增拒因（开放面不误伤）')
      const reworkProBgm = await validateAssetBindings({ changes: [{ kind: 'bgm', assetId }], projectId: easy.projectId, runId: pro.id, current: reworkCurrent })
      check(reworkProBgm.errors.length === 0, '非轻松创作 run 返修换绑 BGM 校验通过（对照能力逐字节不变）')
    },
    contract: async () => {
      const { creationPlanSchema, musicBindSchema } = await import('../src/services/creation-chat/contract')
      const { recipeSchema } = await import('../src/services/creation-chat/recipe')
      const base = makePlan('slideshow')
      check(!('music' in creationPlanSchema.parse(base)), '存量方案不带配乐键 → 解析后仍无该键（不补默认值，零漂移）')
      check(JSON.stringify(creationPlanSchema.parse(base)) === JSON.stringify(creationPlanSchema.parse({ ...base, music: undefined })), '显式 undefined 与缺省序列化逐字一致')
      for (const mode of ['library', 'generated', 'off'] as const) {
        check(creationPlanSchema.parse({ ...base, music: mode }).music === mode, `配乐档 ${mode} 可解析`)
      }
      check(!creationPlanSchema.safeParse({ ...base, music: 'auto' }).success, '档外值被拒（不猜映射）')
      check(!musicBindSchema.safeParse({ music: 'library', extra: 1 }).success, '改档请求体 .strict() 拒未知键')
      check(musicBindSchema.parse({ music: 'off' }).music === 'off', '改档请求体解析三档')

      await seedEndpoints({ withMusic: true })
      const ready = await makeReadySession('slideshow', { music: 'generated' })
      const pf = ready.pf
      check(!!pf.execution, '生乐档方案预检可产出执行体（端点已配）')
      const pin = { configId: 1, configHash: 'a'.repeat(64), provider: 'aliyun_bailian_music', model: 'fun-music-v1', unitPrice: 0.1 }
      // 生乐快照由本节夹具自造：基底先剥掉预检已钉的那份，否则「缺快照应拒」的负向断言会变成恒真。
      const baseEndpoints = { ...pf.execution!.endpoints }
      delete baseEndpoints.music
      const recipeBase = { ...pf.execution!, endpoints: baseEndpoints, sessionId: ready.sessionId, sources: [{ id: 1, hash: 'b'.repeat(64) }, { id: 2, hash: 'c'.repeat(64) }, { id: 3, hash: 'd'.repeat(64) }], templateHash: 'e'.repeat(64) }
      check(recipeSchema.safeParse({ ...recipeBase, endpoints: { ...recipeBase.endpoints, music: pin } }).success, '生乐档携带 music 快照 → 通过')
      check(!recipeSchema.safeParse(recipeBase).success, '生乐档缺 music 快照 → 拒（不许无批准端点出乐）')
      const libRecipe = { ...recipeBase, plan: { ...recipeBase.plan, music: 'library' as const }, endpoints: { ...recipeBase.endpoints, music: pin } }
      check(!recipeSchema.safeParse(libRecipe).success, '库内档携带 music 快照 → 拒（免费档不得挂计费端点）')
      const offRecipe = { ...recipeBase, plan: { ...recipeBase.plan, music: 'off' as const } }
      check(recipeSchema.safeParse(offRecipe).success, '不配乐档无快照 → 通过')
      const legacyRecipe = { ...recipeBase, plan: creationPlanSchema.parse(base) }
      check(recipeSchema.safeParse(legacyRecipe).success && !('music' in legacyRecipe.plan), '存量方案（无配乐键）recipe 逐字通过且不补键')
      // 对白方案的配乐守卫必须先于 performance 分支执行：若守卫误放进旁白分支，这里会漏检而放行。
      // 对白 plan 必须是契约合法形状，否则内层解析失败会跳过外层 superRefine，断言就测不到守卫。
      const dialoguePlan = creationPlanSchema.parse({
        ...makePlan('dynamic'),
        performance: 'dialogue',
        music: 'generated',
        lines: [
          { id: 'l1', text: '第一段', speaker: 'a' },
          { id: 'l2', text: '第二段', speaker: 'b' },
          { id: 'l3', text: '第三段', speaker: 'a' },
        ],
        shots: [
          { id: 's1', duration: 10, image_prompt: '特写一', motion_prompt: '缓推', lines: ['l1'], characters: ['a'] },
          { id: 's2', duration: 10, image_prompt: '特写二', motion_prompt: '缓推', lines: ['l2'], characters: ['b'] },
          { id: 's3', duration: 10, image_prompt: '特写三', motion_prompt: '缓推', lines: ['l3'], characters: ['a'] },
        ],
        cast: [
          { id: 'a', name: '甲', appearance: '短发自容', voice: '青年女' },
          { id: 'b', name: '乙', appearance: '长发少年', voice: '青年男' },
        ],
      })
      const dialogueRecipe = {
        ...recipeBase,
        plan: dialoguePlan,
        requestDurations: { s1: 10, s2: 10, s3: 10 },
        videoMode: 'i2v' as const,
        endpoints: { video: pin, image: pin },
        voice: undefined,
        estimatedDialogue: true as const,
      }
      const dialogueParsed = recipeSchema.safeParse(dialogueRecipe)
      const dialogueIssues = dialogueParsed.success ? [] : dialogueParsed.error.issues.map((i) => i.message)
      check(dialogueIssues.length === 1 && dialogueIssues[0] === 'AI 生乐缺少已批准端点快照', '对白方案生乐缺 music 快照 → 唯一拒因是配乐守卫（不因对白分支漏检）')
      const dialogueOk = recipeSchema.safeParse({ ...dialogueRecipe, endpoints: { ...dialogueRecipe.endpoints, music: pin } })
      check(dialogueOk.success, '对白方案生乐带 music 快照 → 通过（守卫只查快照有无，不误伤对白）')
    },
    preflight: async () => {
      const { countBgmCandidates } = await import('../src/services/smart-bgm')
      const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
      const { assets } = await import('../src/db/schema')
      const assetRows = async (pid: number): Promise<number> =>
        (await db.select().from(assets).where(eq(assets.projectId, pid))).length
      await seedEndpoints()
      const projectId = await mkProject(`probe-bgm-preflight-${Date.now()}`)
      const plan = creationPlanSchema.parse({ ...makePlan('slideshow'), music: 'library' })

      const empty = await preflightPlan(projectId, plan)
      check(empty.ready === false && empty.issues.some((i) => i.code === 'bgm_library_empty'), '曲库为空 + 库内档 → 预检不通过且给出 bgm_library_empty')
      const msg = empty.issues.find((i) => i.code === 'bgm_library_empty')?.message ?? ''
      check(msg.includes('参考') && msg.includes('AI 生成') && msg.includes('不配乐'), '空库拒绝文案给出三条出路')
      check(empty.musicPreview?.mode === 'library' && empty.musicPreview.library.count === 0, '空库仍透出 musicPreview（确认卡据此禁用库内档）')
      check(JSON.stringify(empty.musicPreview?.choices) === JSON.stringify(['library', 'generated', 'off']), 'choices 恒为三档全集（改档是用户权利）')
      check(empty.musicPreview?.generated?.available === false, '未配音乐实例 → generated.available=false（不假承诺）')

      const assetId = await seedAudioAsset(projectId)
      const counted = await countBgmCandidates(projectId)
      check(counted.total === 1, '项目内 1 支音频 → 候选统计 1（只读，不复制入库）')
      const rowsBefore = await assetRows(projectId)
      await countBgmCandidates(projectId)
      const rowsAfter = await assetRows(projectId)
      check(rowsAfter === rowsBefore, '重复统计不新增资产行（预检是只读面）')
      void assetId
      const filled = await preflightPlan(projectId, plan)
      check(filled.ready === true && filled.musicPreview?.library.count === 1, '曲库放 1 支后同方案预检通过')

      const legacy = creationPlanSchema.parse(makePlan('slideshow'))
      const legacyPf = await preflightPlan(projectId, legacy)
      check(legacyPf.musicPreview === null, '存量方案（无配乐键）→ musicPreview=null（不打扰）')
      const emptyProject = await mkProject(`probe-bgm-empty-${Date.now()}`)
      const legacyEmpty = await preflightPlan(emptyProject, legacy)
      check(legacyEmpty.ready === true && !legacyEmpty.issues.some((i) => i.code === 'bgm_library_empty'), '存量方案在空曲库项目仍照常通过（零漂移红线：闸门只对新档生效）')

      const off = await preflightPlan(emptyProject, creationPlanSchema.parse({ ...makePlan('slideshow'), music: 'off' }))
      check(off.ready === true && off.musicPreview?.mode === 'off', '不配乐档在空曲库项目无闸（明示无配乐）')

      const genNoEp = await preflightPlan(emptyProject, creationPlanSchema.parse({ ...makePlan('slideshow'), music: 'generated' }))
      check(genNoEp.ready === false && genNoEp.issues.some((i) => i.code === 'missing_music'), '生乐档无音乐实例 → missing_music')
      await seedEndpoints({ withMusic: true })
      // 音乐实例在、别的闸门失败（执行快照未产出）：确认卡不得把「图片实例缺失」误报成「请在 AI 配置启用音乐实例」。
      // 生乐端点可用性必须独立解析（钉住优先，未钉住按当前实例如实透出），与下方 blockers 各说各的真因。
      await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, 'image'))
      const genNoImage = await preflightPlan(emptyProject, creationPlanSchema.parse({ ...makePlan('slideshow'), music: 'generated' }))
      check(genNoImage.ready === false && genNoImage.issues.some((i) => i.code === 'missing_image'), '缺图片实例 → missing_image（真因不被音乐档吞掉）')
      check(genNoImage.musicPreview?.generated?.available === true && genNoImage.musicPreview.generated.model === 'fun-music-v1' && genNoImage.musicPreview.generated.unitPrice === 0.1, '执行快照失败时生乐端点仍如实可用（钉住优先，未钉住按实例解析）')
      await seedEndpoints({ withMusic: true })
      // 同方案关乐 / 开乐各预检一次：两者已知费用之差就是音乐一项，用它反证「音乐用量 = 片长 × 已钉单价」。
      const offPriced = await preflightPlan(emptyProject, creationPlanSchema.parse({ ...makePlan('slideshow'), music: 'off' }))
      const genPriced = await preflightPlan(emptyProject, creationPlanSchema.parse({ ...makePlan('slideshow'), music: 'generated' }))
      check(genPriced.ready === true && genPriced.execution?.endpoints.music?.model === 'fun-music-v1', '生乐档钉已批准端点快照')
      check(Math.abs((genPriced.estimate.knownCost - offPriced.estimate.knownCost) - plan.duration * 0.1) < 1e-6, '费用预估差额 = 片长 × 生乐单价（开乐与关乐同方案对比）')
      check(genPriced.musicPreview?.generated?.unitPrice === 0.1, 'musicPreview 透出生乐单价')
      await seedEndpoints({ withMusic: true, unpriced: ['music'] })
      const genUnpriced = await preflightPlan(emptyProject, creationPlanSchema.parse({ ...makePlan('slideshow'), music: 'generated' }))
      check(genUnpriced.ready === true && genUnpriced.estimate.unpriced.some((s) => s.includes('fun-music-v1')), '生乐无价 → 进 unpriced（不阻断，由 acceptUnpriced 显式接受）')
      check(genUnpriced.musicPreview?.generated?.unitPrice === null, 'musicPreview 如实透出未计价')
    },
    plan: async () => {
      const { createSession, sendCreationMessage } = await import('../src/services/creation-chat/planning')
      const { parsePlanningReply } = await import('../src/services/creation-chat/contract')
      await seedEndpoints()
      // 创建入口自己建草稿项目（不接受外部项目 id），故先延后规划建会话 → 把音频塞进该草稿项目 → 再发消息走真实规划路径。
      // 配乐候选必须由项目内真实登记的音频产生，探针不直插会话/消息。
      const first = await createSession({ content: '做一条带配乐的短片。', requestKey: `easybgmplan${Date.now()}`, deferPlanning: true })
      await seedAudioAsset(first.session.projectId)
      llmContent = JSON.stringify({ kind: 'plan', message: '方案已生成', plan: { ...makePlan('slideshow'), music: 'off' } })
      check(parsePlanningReply(llmContent).kind === 'plan', '规划桩回复符合 plan 契约（放行完整一轮）')
      const detail = await sendCreationMessage(first.session.id, { content: '做一条带配乐的短片。', requestKey: `easybgmplanmsg${Date.now()}` })
      const sid = detail.session.id
      const s = (await db.select().from(creationSessions).where(eq(creationSessions.id, sid)))[0]!
      const stored = JSON.parse(s.plan!) as { music?: string }
      check(stored.music === 'library', 'LLM 自报 off 被剥掉，服务端统一写库内默认档')
      const text = (await db.select().from(creationMessages).where(eq(creationMessages.sessionId, sid))).map((m) => m.content).join('\n')
      check(text.includes('背景音乐：库内自动选曲') && text.includes('候选 1 段'), '回复正文如实说明默认档与候选数（数字与真源同源）')
      check(!!s.planHash && s.status === 'ready' && (JSON.parse(s.preflight!) as { ready?: boolean }).ready === true, '默认档方案预检通过并落哈希（预检真通过，不是仅凭有方案就置 ready）')

      // 空曲库：同一条真实路径，候选数为 0 时正文如实说清「需在确认卡选择」，不假承诺已有配乐。
      const second = await createSession({ content: '做一条短片。', requestKey: `easybgmplan2${Date.now()}`, deferPlanning: true })
      const d2 = await sendCreationMessage(second.session.id, { content: '做一条短片。', requestKey: `easybgmplanmsg2${Date.now()}` })
      const s2 = (await db.select().from(creationSessions).where(eq(creationSessions.id, d2.session.id)))[0]!
      const text2 = (await db.select().from(creationMessages).where(eq(creationMessages.sessionId, d2.session.id))).map((m) => m.content).join('\n')
      check(text2.includes('当前无可用曲库候选，需在确认卡选择配乐方式'), '空曲库时正文如实说明需在确认卡选择（不假承诺已有配乐）')
      check((JSON.parse(s2.plan!) as { music?: string }).music === 'library', '空曲库仍写库内默认档（由确认卡闸门给三条出路，不在规划期擅自改档）')
      check((JSON.parse(s2.preflight!) as { ready?: boolean }).ready === false, '空曲库默认档方案预检不通过（确认卡必须显式处理）')

      // 键序不变量：落库方案必须逐字节等于契约解析结果。配乐键在契约里排在 cast 之前，
      // 若服务端用对象展开在尾部追写 music，带 cast 的对白方案落库键序就会漂移；
      // 确认期按 schema 重解析会把键序重排 → 哈希不等 → 首次确认被误判为配置漂移（409）。
      const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
      const third = await createSession({ content: '做一条人物对白短片。', requestKey: `easybgmplan3${Date.now()}`, deferPlanning: true })
      llmContent = JSON.stringify({
        kind: 'plan', message: '方案已生成', plan: {
          ...makePlan('dynamic'),
          performance: 'dialogue',
          lines: [{ id: 'l1', text: '第一段', speaker: 'a' }, { id: 'l2', text: '第二段', speaker: 'b' }, { id: 'l3', text: '第三段', speaker: 'a' }],
          shots: [
            { id: 's1', duration: 10, image_prompt: '特写一', motion_prompt: '缓推', lines: ['l1'], characters: ['a'] },
            { id: 's2', duration: 10, image_prompt: '特写二', motion_prompt: '缓推', lines: ['l2'], characters: ['b'] },
            { id: 's3', duration: 10, image_prompt: '特写三', motion_prompt: '缓推', lines: ['l3'], characters: ['a'] },
          ],
          cast: [{ id: 'a', name: '甲', appearance: '短发自容', voice: '青年女' }, { id: 'b', name: '乙', appearance: '长发少年', voice: '青年男' }],
        },
      })
      await sendCreationMessage(third.session.id, { content: '做一条人物对白短片。', requestKey: `easybgmplanmsg3${Date.now()}` })
      const s3 = (await db.select().from(creationSessions).where(eq(creationSessions.id, third.session.id)))[0]!
      const s3raw = JSON.parse(s3.plan!) as { music?: string; cast?: unknown }
      check(s3raw.music === 'library' && s3raw.cast !== undefined, '前置：对白方案落库同时带 cast 与 music')
      check(JSON.stringify(creationPlanSchema.parse(s3raw)) === s3.plan, '对白方案落库键序即契约序（确认期重解析不重排）')
      const s3plan = creationPlanSchema.parse(s3raw)
      const s3pf = await preflightPlan(s3.projectId, s3plan)
      check(hashJson({ plan: s3plan, execution: s3pf.execution }) === s3.planHash, '按确认期口径重算对白方案哈希与落库一致（首次确认不误判配置漂移）')
    },
    bind: async () => {
      const { bindCreationMusic } = await import('../src/services/creation-chat/music-bind')
      const { createSession } = await import('../src/services/creation-chat/planning')
      await seedEndpoints({ withMusic: true })
      // 夹具前置：曲库候选来自项目内真实登记的音频，故先建项目、登记音频，再把同一项目交给会话/确认夹具。
      const projectId = await mkProject(`probe-bgm-bind-${Date.now()}`)
      await seedAudioAsset(projectId)
      const ready = await makeReadySession('slideshow', { music: 'library' }, projectId)
      const rowOf = async () => (await db.select().from(creationSessions).where(eq(creationSessions.id, ready.sessionId)))[0]!
      const before = await rowOf()

      const off = await bindCreationMusic(ready.sessionId, { music: 'off' })
      const afterOff = await rowOf()
      check(afterOff.planRevision === before.planRevision + 1, '改档使 planRevision +1（配乐进 planHash，旧确认作废）')
      check(afterOff.planHash !== before.planHash && JSON.parse(afterOff.plan!).music === 'off', '改档重写方案与哈希')
      check(pfView(off)?.musicPreview?.mode === 'off', '返回最新确认卡快照')
      const stale = await errOf(() => confirmCreation(ready.sessionId, { planRevision: before.planRevision, planHash: before.planHash, idempotencyKey: `easybgmstale${Date.now()}`, acceptUnpriced: false }))
      check(stale.code === 'stale_plan' && stale.status === 409, '旧确认键改档后 → 409 stale_plan（须重新确认）')

      const gen = await bindCreationMusic(ready.sessionId, { music: 'generated' })
      check(pfView(gen)?.execution?.endpoints.music?.model === 'fun-music-v1', '改到生乐档即钉端点快照')
      // 同档重复提交：先读库内修订号，再调用并复读，用「调用前后库值」与「与首次生乐快照同哈希」双重证明没有无谓递增。
      const r1 = await rowOf()
      const same = await bindCreationMusic(ready.sessionId, { music: 'generated' })
      const r2 = await rowOf()
      check(r2.planRevision === r1.planRevision, '重复改同档不再无谓递增修订号')
      check(same.session.planHash === gen.session.planHash, '重复改同档方案哈希不变（旧确认不被无谓作废）')
      // 档外值必须在契约层被拒（ZodError），且拒绝发生在任何写库之前：方案与哈希保持上一次生乐档原样。
      const { ZodError } = await import('zod')
      const badErr = await (async () => { try { await bindCreationMusic(ready.sessionId, { music: 'auto' }); return null } catch (e) { return e } })()
      const afterBad = await rowOf()
      check(badErr instanceof ZodError, '档外值被契约拒绝（ZodError，而不是静默通过）')
      check(afterBad.planHash === r2.planHash && JSON.parse(afterBad.plan!).music === 'generated', '档外值被拒后方案与哈希未被改写')

      // 存量对白方案（无 music 键、带 cast）：改档后键序仍须是契约序，确认期重解析不重排、哈希不漂移。
      const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
      const legacyDialogue = await makeReadySession('dynamic', {
        performance: 'dialogue',
        lines: [{ id: 'l1', text: '第一段', speaker: 'a' }, { id: 'l2', text: '第二段', speaker: 'b' }, { id: 'l3', text: '第三段', speaker: 'a' }],
        shots: [
          { id: 's1', duration: 10, image_prompt: '特写一', motion_prompt: '缓推', lines: ['l1'], characters: ['a'] },
          { id: 's2', duration: 10, image_prompt: '特写二', motion_prompt: '缓推', lines: ['l2'], characters: ['b'] },
          { id: 's3', duration: 10, image_prompt: '特写三', motion_prompt: '缓推', lines: ['l3'], characters: ['a'] },
        ],
        cast: [{ id: 'a', name: '甲', appearance: '短发自容', voice: '青年女' }, { id: 'b', name: '乙', appearance: '长发少年', voice: '青年男' }],
      }, projectId)
      const dRowOf = async () => (await db.select().from(creationSessions).where(eq(creationSessions.id, legacyDialogue.sessionId)))[0]!
      check(!('music' in JSON.parse((await dRowOf()).plan!)), '前置：存量对白方案不带 music 键')
      await bindCreationMusic(legacyDialogue.sessionId, { music: 'off' })
      const dAfter = await dRowOf()
      const dPlan = creationPlanSchema.parse(JSON.parse(dAfter.plan!))
      check(JSON.stringify(dPlan) === dAfter.plan, '存量对白方案改档后落库键序仍为契约序（确认期不重排）')
      check(hashJson({ plan: dPlan, execution: JSON.parse(dAfter.preflight!).execution }) === dAfter.planHash, '改档后按确认期口径重算哈希与落库一致（首次确认不误判配置漂移）')

      const easy = await makeEasyRun('slideshow', { music: 'library' }, projectId)
      const locked = await errOf(() => bindCreationMusic(easy.sessionId, { music: 'off' }))
      check(locked.status === 409 && locked.code === 'music_locked' && locked.message.includes('冻结'), '已起 run 改档 → 409（配乐随批准方案冻结）')
      // 无方案会话由真实创建入口产出（deferPlanning 草稿态），不直插会话行。
      const draft = await createSession({ content: '先聊聊要做什么', requestKey: `easybgmnoplan${Date.now()}`, deferPlanning: true })
      // 状态门先于业务判断：同一无方案会话标为规划中时，拒因必须是 busy 而非 no_plan。
      await db.update(creationSessions).set({ status: 'planning' }).where(eq(creationSessions.id, draft.session.id))
      const busy = await errOf(() => bindCreationMusic(draft.session.id, { music: 'off' }))
      await db.update(creationSessions).set({ status: 'draft' }).where(eq(creationSessions.id, draft.session.id))
      check(busy.status === 409 && busy.code === 'busy', '规划中改档 → 409 busy（先于无方案判断，与参考绑定同源）')
      const noPlanErr = await errOf(() => bindCreationMusic(draft.session.id, { music: 'off' }))
      check(noPlanErr.status === 409 && noPlanErr.code === 'no_plan', '无方案时改档 → 409（先完成对话规划）')
    },
    compose: async () => {
      const { resolveMergeBgm, resolveAutoBgm } = await import('../src/services/smart-bgm')
      const { recipeOf } = await import('../src/services/creation-chat/recipe')
      const { loadBgmAsset } = await import('../src/services/compose-config')
      await seedEndpoints({ withMusic: true })
      // 夹具顺序：库内档必须先穿过「曲库非空」预检闸门，故先建项目、登记音频，再把同一项目交给确认夹具。
      const projectId = await mkProject(`probe-bgm-compose-${Date.now()}`)
      await seedAudioAsset(projectId, 'probe-lib-track.mp3')
      const easy = await makeEasyRun('slideshow', { music: 'library' }, projectId)
      const recipe = recipeOf(easy.run)!
      check(recipe.plan.music === 'library', '确认后的 recipe 冻结库内档')
      check(!recipe.endpoints.music, '库内档 recipe 不挂计费端点')

      const ctx = { run: easy.run, step: { id: 1, key: 'merge' }, log: () => undefined, params: {} } as never
      const base = { ctx, strict: true, params: {}, total: 30, strictBgmAssetId: null }
      // 不配乐档与存量方案先于任何绑定解析：先绑后测会把「本 run 已绑定优先」误当成补乐生效，
      // 而「已绑定 + 档位 off」在冻结方案下不可达（确认后档位不再改）。
      const off = await resolveMergeBgm({ ...base, musicMode: 'off', musicPin: null, musicStyle: '' })
      check(off.asset === null && off.path === null, '不配乐档 → 明确无 BGM')
      const legacy = await resolveMergeBgm({ ...base, musicMode: null, musicPin: null, musicStyle: '' })
      check(legacy.asset === null && legacy.autoSelected === false, '存量方案（musicMode=null）严格分支逐字现状：无 BGM、不智能补乐')

      const first = await resolveMergeBgm({ ...base, musicMode: 'library', musicPin: null, musicStyle: '轻松科普' })
      const firstId = first.asset?.id ?? -1
      check(firstId > 0 && first.autoSelected === true && !!first.path, '库内档 + 有候选 → 严格合成真的选出乐曲（auto_selected）')
      const bound = await loadBgmAsset(easy.run.id)
      check(firstId > 0 && bound?.id === firstId, '选中即绑定到本 run（重合成/续跑复用同一支，不重复选曲）')
      const second = await resolveMergeBgm({ ...base, musicMode: 'library', musicPin: null, musicStyle: '轻松科普' })
      // 只比 id 时，若复用被去掉、重选一次恰好又落回同一支，断言照样成立；autoSelected=false 才是「没重跑选曲」的证据。
      check(firstId > 0 && second.asset?.id === firstId && second.autoSelected === false, '第二次解析复用已绑定乐曲（不重选、不算自动选曲）')

      const refRun = await makeEasyRun('slideshow', { music: 'off' })
      const refAssetId = await seedAudioAsset(refRun.projectId, 'probe-ref-track.mp3')
      // 参考优先断言要有分辨力：档内必须另有可选候选，否则「用参考」与「无乐可选」不可区分。
      const extraId = await seedAudioAsset(refRun.projectId, 'probe-ref-extra.mp3')
      // 两支都是 30s，选曲以 updated_at desc 决胜；显式拉开时序，令「另有候选」不依赖两次插入是否落在同一毫秒。
      await db.update(assets).set({ updatedAt: 1 }).where(eq(assets.id, refAssetId))
      await db.update(assets).set({ updatedAt: 2 }).where(eq(assets.id, extraId))
      const refCtx = { run: refRun.run, step: { id: 1, key: 'merge' }, log: () => undefined, params: {} } as never
      // 对照实验：无参考时会自动选中哪支。它同时把该支绑到本 run —— 忽略参考的变异会退到「已绑定复用」，
      // 从而与被参考的分支产生可观测差异（仅比「档内有候选」仍可能靠巧合落回参考）。
      const autoWouldPick = await resolveAutoBgm(refCtx, 30)
      // 绑定行新建后返回的是本 run 的 purpose='bgm' 绑定行；源候选 id 由绑定行 params.source_asset_id 回指。
      const autoBound = autoWouldPick?.asset
      const extraSource = (await db.select().from(assets).where(eq(assets.id, extraId)))[0]
      let autoBoundParams: Record<string, unknown> = {}
      try { autoBoundParams = JSON.parse(autoBound?.params ?? '{}') as Record<string, unknown> } catch { /* 非法 JSON 按无回指处理 */ }
      check(
        !!autoBound && autoWouldPick?.autoSelected === true && autoBound.id !== extraId
          && autoBound.purpose === 'bgm' && autoBound.runId === refRun.run.id && !!extraSource && autoBound.relPath === extraSource.relPath
          && autoBoundParams['source_asset_id'] === extraId,
        '对照：若无参考，自动选曲应选另一支候选（参考优先断言有分辨力）',
      )
      const refPick = await resolveMergeBgm({ ctx: refCtx, strict: true, params: {}, total: 30, strictBgmAssetId: refAssetId, musicMode: 'library', musicPin: null, musicStyle: '' })
      check(refPick.asset?.id === refAssetId && refPick.autoSelected === false, '批准 bgm 参考优先级最高（即使档内另有候选、且已自动绑定一支，也用参考且不算自动选曲）')

      // 非严格链：模板 bgm_mode 智能补乐块行为不变（无手绑 + auto → 选曲）。
      // 库内档已把 probe-lib-track 绑到轻松创作 run，非严格 run 不可复用他 run 手绑乐曲，故另登记一支供其选曲。
      await seedAudioAsset(easy.projectId, 'probe-pro-track.mp3')
      const pro = await makeProRun(easy.projectId)
      const proCtx = { run: pro, step: { id: 1, key: 'merge' }, log: () => undefined, params: {} } as never
      const proPick = await resolveMergeBgm({ ctx: proCtx, strict: false, params: { bgm_mode: 'auto' }, total: 30, strictBgmAssetId: null, musicMode: null, musicPin: null, musicStyle: '' })
      check(!!proPick.asset && proPick.autoSelected === true, '非严格链 bgm_mode=auto 智能补乐仍生效（既有能力不回退）')

      // —— AI 生乐档：按确认期冻结的实例快照出乐（离线桩，零真实付费）——
      const { resolveEndpoint } = await import('../src/adapters/provider')
      const { ensureProjectDirs } = await import('../src/services/storage')
      const genProjectId = await mkProject(`probe-bgm-gen-${Date.now()}`)
      ensureProjectDirs(genProjectId)
      const gen = await makeEasyRun('slideshow', { music: 'generated' }, genProjectId)
      const approved = recipeOf(gen.run)!.endpoints.music!
      check(approved.model === 'fun-music-v1' && approved.unitPrice === 0.1, '前置：确认期冻结生乐端点快照（实例模型与批准单价）')

      // 再登记一台同供应商实例（独立 baseUrl）并把默认位换过去：执行期若不钉快照，请求就会落到这台新默认的域上。
      const altId = (await db.insert(apiConfigs).values({ name: 'music-alt', providerKey: 'aliyun_bailian_music', serviceType: 'music', apiKeyRef: 'env:PROBE_EASY_BGM_KEY', baseUrl: 'http://localhost:0/alt-music', model: 'fun-music-pinned', extra: '{}', pricing: JSON.stringify({ second: 0.1 }), isActive: 1, isDefault: 0, priority: 0, createdAt: Date.now(), updatedAt: Date.now() }).returning())[0]!.id
      await db.update(apiConfigs).set({ isDefault: 0 }).where(eq(apiConfigs.id, approved.configId))
      await db.update(apiConfigs).set({ isDefault: 1 }).where(eq(apiConfigs.id, altId))
      const nowDefault = await resolveEndpoint('music')
      check(nowDefault.configId === altId && nowDefault.model === 'fun-music-pinned', '前置：当前默认生乐实例已换台')

      // 百炼协议桩：只认已批准实例的域（默认那台换走后仍能出乐，就说明请求钉在批准实例上）。
      const musicCalls: Array<{ url: string; body: Record<string, unknown> }> = []
      const mp3 = Uint8Array.from([0x49, 0x44, 0x33, 0x00, 0x01, 0x02])
      const offlineFetch = globalThis.fetch
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        if (url === 'http://localhost:0/offline/api/v1/services/audio/music/generation') {
          musicCalls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> })
          return new Response(JSON.stringify({ output: { audio: { url: 'http://localhost:0/offline/music/gen.mp3' }, finish_reason: 'stop' }, usage: { duration: 12 }, request_id: 'r-probe' }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        if (url === 'http://localhost:0/offline/music/gen.mp3') return new Response(mp3, { status: 200 })
        throw new Error(`生乐桩仅放行离线端点：${url}`)
      }) as typeof fetch
      let genPick
      try {
        genPick = await resolveMergeBgm({ ctx: { run: gen.run, step: { id: 1, key: 'merge' }, log: () => undefined, params: {} } as never, strict: true, params: {}, total: 30, strictBgmAssetId: null, musicMode: 'generated', musicPin: { ...approved, unitPrice: 0.77 }, musicStyle: '轻松科普' })
      } finally {
        globalThis.fetch = offlineFetch
        // 夹具复位也放 finally：解析抛错时，换台设置与 alt 行同样不得泄漏到后续节。
        await db.update(apiConfigs).set({ isDefault: 1 }).where(eq(apiConfigs.id, approved.configId))
        await db.delete(apiConfigs).where(eq(apiConfigs.id, altId))
      }
      check(!!genPick.asset && genPick.autoSelected === true && !!genPick.path, '生乐档 → 严格合成真的生成并绑定 BGM（auto_selected）')
      // 生乐产物是独立源行（purpose='source'），绑定行只回指不改写源行；bgm_ai 标签留在付费产物行上。
      const genBound = genPick.asset
      let genBoundParams: Record<string, unknown> = {}
      try { genBoundParams = JSON.parse(genBound?.params ?? '{}') as Record<string, unknown> } catch { /* 非法 JSON 按无回指处理 */ }
      const genSourceId = typeof genBoundParams['source_asset_id'] === 'number' ? genBoundParams['source_asset_id'] : -1
      const genSourceRow = genSourceId > 0 ? (await db.select().from(assets).where(eq(assets.id, genSourceId)))[0] : undefined
      let genSourceTags: unknown[] = []
      try { genSourceTags = JSON.parse(genSourceRow?.tags ?? '[]') as unknown[] } catch { /* 非法 tags 按未打标处理 */ }
      check(
        !!genBound && genBound.purpose === 'bgm' && genBound.runId === gen.run.id && genBound.id !== genSourceId
          && !!genSourceRow && genSourceRow.purpose === 'source' && genSourceRow.runId === null && genSourceRow.deletedAt === null
          && genSourceTags.includes('bgm_ai'),
        '生乐产物按既有口径打 bgm_ai 标签',
      )
      check(musicCalls.length === 1 && musicCalls[0]!.url === 'http://localhost:0/offline/api/v1/services/audio/music/generation', '出乐请求落在已批准实例的 baseUrl（不是当前默认那台）')
      check(musicCalls.length === 1 && musicCalls[0]!.body.model === 'fun-music-v1', '出乐请求用已批准实例的模型')
      const genUsage = (await db.select().from(usageRecords).where(eq(usageRecords.runId, gen.run.id))).filter((u) => u.kind === 'music')
      check(genUsage.length === 1 && genUsage[0]!.unitPrice === 0.77 && genUsage[0]!.quantity === 12 && genUsage[0]!.unit === 'second', '用量按批准单价与真实出乐秒数记账（不走当前定价反查）')
      check((await resolveEndpoint('music')).configId === approved.configId, '夹具复位：默认生乐实例回到批准实例')

      // —— 生乐失败降级：快照指向的实例已不存在 → 降级库内选曲，不硬断链、不记账 ——
      const degProjectId = await mkProject(`probe-bgm-degrade-${Date.now()}`)
      const degTrackId = await seedAudioAsset(degProjectId, 'probe-degrade-track.mp3')
      const deg = await makeEasyRun('slideshow', { music: 'generated' }, degProjectId)
      // 降级必须在端点解析期就发生：记录并拒绝一切出乐请求，能区分「实例缺失」与「发出去后才失败」。
      const degCalls: string[] = []
      const degFetch = globalThis.fetch
      globalThis.fetch = (async (input: string | URL | Request) => {
        degCalls.push(String(input))
        throw new Error('降级夹具不允许任何出乐请求')
      }) as typeof fetch
      let degPick
      try {
        degPick = await resolveMergeBgm({ ctx: { run: deg.run, step: { id: 1, key: 'merge' }, log: () => undefined, params: {} } as never, strict: true, params: {}, total: 30, strictBgmAssetId: null, musicMode: 'generated', musicPin: { configId: 999999, configHash: '0'.repeat(64), provider: 'aliyun_bailian_music', model: 'gone', unitPrice: 0.5 }, musicStyle: '轻松科普' })
      } finally {
        globalThis.fetch = degFetch
      }
      const degBound = degPick?.asset
      let degBoundParams: Record<string, unknown> = {}
      try { degBoundParams = JSON.parse(degBound?.params ?? '{}') as Record<string, unknown> } catch { /* 非法 JSON 按无回指处理 */ }
      check(
        !!degBound && degPick?.autoSelected === true && !!degPick?.path && degBound.id !== degTrackId
          && degBound.purpose === 'bgm' && degBound.runId === deg.run.id && degBoundParams['source_asset_id'] === degTrackId,
        '生乐实例不可用 → 降级库内选曲（不硬断链）',
      )
      check(degCalls.length === 0, '钉实例缺失在端点解析期即被拦下（未发出任何出乐请求）')
      const degUsage = (await db.select().from(usageRecords).where(eq(usageRecords.runId, deg.run.id))).filter((u) => u.kind === 'music')
      check(degUsage.length === 0, '降级路径不产生任何生乐计费记录')
    },
    resume: async () => {
      const { recipeOf, remainingUnpriced, describeRunConfigDrift } = await import('../src/services/creation-chat/recipe')
      const { loadBgmAsset } = await import('../src/services/compose-config')
      const { registerAsset, relPathOf, absPathOf } = await import('../src/services/storage')
      // 让图文画面与音乐同时无价：这样「跳过生乐」与「函数什么都不返回」可以区分，空集不再恒真。
      await seedEndpoints({ withMusic: true, unpriced: ['image', 'music'] })
      const easy = await makeEasyRun('slideshow', { music: 'generated' })
      const recipe = recipeOf(easy.run)!
      check(!!recipe.endpoints.music && recipe.endpoints.music.unitPrice === null, '生乐未计价档随 recipe 冻结')
      const unbound = await loadBgmAsset(easy.run.id)
      check(unbound === null, '夹具起点：本 run 尚无已绑定乐曲')
      const pending = remainingUnpriced(recipe, [], true)
      check(pending.some((s) => s.includes('fun-music-v1') && s.includes('AI 生乐')), '未绑定乐曲 → 续跑未计价项列出生乐（中文标签）')
      const reuse = remainingUnpriced(recipe, [], false)
      check(reuse.some((s) => s.includes('图文画面')) && reuse.every((s) => !s.includes('AI 生乐')), '已有绑定乐曲 → 只跳过生乐，其余未计价项照列（不是空集即真）')
      check(remainingUnpriced(recipe, []).some((s) => s.includes('AI 生乐')), '第三参缺省保守为 true（宁可多问一次）')

      // 真实登记入口绑定本 run 的乐曲：loadBgmAsset 按同一张表判定，绑定后不再视为待出乐。
      const rel = relPathOf(easy.projectId, 'audio', 'probe-bound.mp3')
      mkdirSync(join(absPathOf(rel), '..'), { recursive: true })
      writeFileSync(absPathOf(rel), Buffer.from('ID3 bound'))
      await registerAsset(easy.projectId, { name: 'probe-bound.mp3', kind: 'audio', purpose: 'bgm', relPath: rel, ext: 'mp3', mime: 'audio/mpeg', fileSize: 9, duration: 30, tags: [], params: {}, runId: easy.run.id })
      check(!remainingUnpriced(recipe, [], (await loadBgmAsset(easy.run.id)) === null).some((s) => s.includes('AI 生乐')), '真绑定后按同一判据不再列生乐')

      // 漂移：删掉音乐实例 → 配置漂移报告 music（run 需处于 failed/cancelled）。
      // 必须排在三处调用点夹具之前：下面会重建音乐实例，重建后的实例 id 与本 run 冻结的快照不同，会抢先制造漂移。
      await db.update(pipelineRuns).set({ status: 'failed', updatedAt: Date.now() }).where(eq(pipelineRuns.id, easy.run.id))
      const failedRun = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, easy.run.id)))[0]!
      check((await describeRunConfigDrift(failedRun)).length === 0, '实例仍在 → 无漂移')
      // 本节会清空生乐实例，必须保持为最后一个节：后续节若依赖音乐实例，需要在此前重建夹具。
      await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, 'music'))
      const drift = await describeRunConfigDrift(failedRun)
      check(drift.some((d) => d.service === 'music' && d.from === 'fun-music-v1'), '音乐实例不可解析 → 报告 music 漂移（与 audio/image/video 同判据）')

      // —— 三处调用点同源（执行侧闸门 / 路由侧 resumeUnpriced / 投影侧 recovery.unpriced）——
      // 只让音乐无价，其余端点有价：一笔「只有生乐未知」的剩余账，才分得清谁把 musicPending 传丢了。
      const { retryCreation } = await import('../src/services/creation-chat/execution')
      const { projectCreation } = await import('../src/services/creation-chat/projection')
      await seedEndpoints({ withMusic: true, unpriced: ['music'] })
      const gate = await makeEasyRun('slideshow', { music: 'generated' })
      await db.update(pipelineRuns).set({ status: 'failed', updatedAt: Date.now() }).where(eq(pipelineRuns.id, gate.run.id))
      const gateRun = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, gate.run.id)))[0]!
      const gateSess = (await db.select().from(creationSessions).where(eq(creationSessions.id, gate.sessionId)))[0]!
      const gateArgs = { planRevision: gateSess.planRevision, planHash: gateSess.planHash, runId: gate.run.id }
      const unpricedGate = await errOf(() => retryCreation(gate.sessionId, { ...gateArgs, idempotencyKey: `easybgm-unpriced-${Date.now()}`, acceptUnpriced: false }))
      check(unpricedGate.code === 'unpriced' && unpricedGate.message.includes('AI 生乐'), '执行侧续跑闸门：未绑定乐曲 → 409 unpriced 且点名 AI 生乐')
      const { app } = await import('../src/app')
      const routeOf = async (): Promise<string[]> => {
        const res = await app.request(`/api/v1/runs/${gate.run.id}`)
        const body = (await res.json()) as { resumeUnpriced?: string[] }
        check(res.status === 200, '路由侧运行详情可读')
        return body.resumeUnpriced ?? []
      }
      const projOf = async (): Promise<string[]> => {
        const media = await db.select().from(assets).where(eq(assets.projectId, gate.projectId))
        const proj = projectCreation(gateSess as never, gateRun as never, [], [], media as never)
        return (proj as unknown as { progress: { recovery: { unpriced: string[] } } }).progress.recovery.unpriced
      }
      check((await routeOf()).some((s) => s.includes('AI 生乐')), '路由侧 resumeUnpriced：未绑定乐曲 → 列出 AI 生乐')
      check((await projOf()).some((s) => s.includes('AI 生乐')), '投影侧 recovery.unpriced：未绑定乐曲 → 列出 AI 生乐')
      // 同一判据的绑定事实：真登记一支乐曲到本 run，三处必须同时改口。
      const gateRel = relPathOf(gate.projectId, 'audio', 'probe-gate-bound.mp3')
      mkdirSync(join(absPathOf(gateRel), '..'), { recursive: true })
      writeFileSync(absPathOf(gateRel), Buffer.from('ID3 gate bound'))
      await registerAsset(gate.projectId, { name: 'probe-gate-bound.mp3', kind: 'audio', purpose: 'bgm', relPath: gateRel, ext: 'mp3', mime: 'audio/mpeg', fileSize: 14, duration: 30, tags: [], params: {}, runId: gate.run.id })
      check(!(await routeOf()).some((s) => s.includes('AI 生乐')), '路由侧：真绑定后不再列 AI 生乐')
      check(!(await projOf()).some((s) => s.includes('AI 生乐')), '投影侧：真绑定后不再列 AI 生乐')
      const resumed = await errOf(() => retryCreation(gate.sessionId, { ...gateArgs, idempotencyKey: `easybgm-resume-${Date.now()}`, acceptUnpriced: false }))
      check(resumed.code === '', `执行侧：真绑定后未计价项清空、恢复放行（remainingUnpriced 同用绑定事实，实得 ${resumed.code || '放行'}）`)

      // —— remainingCost 第三参同源：用「计价」乐曲做预算夹逼 ——
      // 未计价快照的单价为 null，remainingCost 对它是 0，量不出第三参；故另起一笔全计价方案，
      // 先让预算为 0 逼出「本次已知预计 X 元」= 其余剩余工作 + 生乐，再把预算压到两者之间：
      // 未绑定时仍超限、绑定后放行 —— 差额恰是 30 秒 × 0.1 元的生乐，证明 remainingCost 也吃绑定事实。
      await seedEndpoints({ withMusic: true })
      const cost = await makeEasyRun('slideshow', { music: 'generated' })
      await db.update(pipelineRuns).set({ status: 'failed', updatedAt: Date.now() }).where(eq(pipelineRuns.id, cost.run.id))
      const costSess = (await db.select().from(creationSessions).where(eq(creationSessions.id, cost.sessionId)))[0]!
      const costArgs = { planRevision: costSess.planRevision, planHash: costSess.planHash, runId: cost.run.id }
      const setBudget = async (total: number): Promise<void> => {
        const value = JSON.stringify({ projects: { [String(cost.projectId)]: { total } } })
        const row = await db.select({ id: settings.id }).from(settings).where(eq(settings.key, 'budgets')).limit(1)
        if (row[0]) await db.update(settings).set({ value, updatedAt: Date.now() }).where(eq(settings.key, 'budgets'))
        else await db.insert(settings).values({ key: 'budgets', value, updatedAt: Date.now() })
      }
      await setBudget(0)
      const probeBudget = await errOf(() => retryCreation(cost.sessionId, { ...costArgs, idempotencyKey: `easybgm-cost0-${Date.now()}`, acceptUnpriced: false }))
      const estimate = Number(/本次已知预计 ([\d.]+) 元/.exec(probeBudget.message)?.[1] ?? NaN)
      check(probeBudget.code === 'budget_total_exceeded' && Number.isFinite(estimate) && estimate > 0, '预算为 0 时透出本次剩余估算（夹逼基准）')
      await setBudget(estimate - 1)
      const stillBlocked = await errOf(() => retryCreation(cost.sessionId, { ...costArgs, idempotencyKey: `easybgm-cost1-${Date.now()}`, acceptUnpriced: false }))
      check(stillBlocked.code === 'budget_total_exceeded', '未绑定乐曲：预算压到「其余工作 < 预算 < 其余 + 生乐」仍超限')
      const costRel = relPathOf(cost.projectId, 'audio', 'probe-cost-bound.mp3')
      mkdirSync(join(absPathOf(costRel), '..'), { recursive: true })
      writeFileSync(absPathOf(costRel), Buffer.from('ID3 cost bound'))
      await registerAsset(cost.projectId, { name: 'probe-cost-bound.mp3', kind: 'audio', purpose: 'bgm', relPath: costRel, ext: 'mp3', mime: 'audio/mpeg', fileSize: 14, duration: 30, tags: [], params: {}, runId: cost.run.id })
      const afterBind = await errOf(() => retryCreation(cost.sessionId, { ...costArgs, idempotencyKey: `easybgm-cost2-${Date.now()}`, acceptUnpriced: false }))
      check(afterBind.code === '', `真绑定后同一预算放行：remainingCost 不再计生乐（差额恰为生乐单价 × 片长，实得 ${afterBind.code || '放行'}）`)
    },
  }

  await runSections({ log, title: '轻松创作配乐', checker, sections: SECTIONS, runners, cleanup: () => { globalThis.fetch = originalFetch; envCleanup() } })
}
void main()