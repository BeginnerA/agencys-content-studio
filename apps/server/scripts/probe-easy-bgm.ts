/**
 * 探针（轻松创作配乐：工作台写面诚实性 / 配乐契约 / 预检闸门 / 合成期补乐 / 成本恢复）——手动执行：
 *   cd apps/server && node --import tsx scripts/probe-easy-bgm.ts [--section=honesty|contract|preflight|compose|resume]
 *
 * 隔离策略：isolatedEnv('easy-bgm', { bridge: ['prompts'] }) 一次性临时目录（独立 studio.db + workspace），
 * 必须先于任何 src import；模板目录只读拷贝进隔离区。零网络零付费：fetch 只放行离线 llm 端点，
 * engine.startRun 全程打桩，绝不触发媒体或音乐供应商请求。
 *
 * 合成期的严格分支（批准档位直读、批准参考优先、批准端点快照钉住出乐）随之退场，补乐只剩「已绑定复用」与「模板映射 bgm_mode」两条活路；
 * 已退场面：旧版规划的方案落库链（默认档 / 空曲库 / 键序三类落库案例）随批准链下线，无运行时触发者，整节摘除；
 * 配乐档位仍按直接落库的历史 easy run 夹具与预检纯函数断言。
 * 授权到期只作用于「自动补乐的候选装配」这一处（选曲与预检共用同一口径）：已绑定本 run 的复用链与用户手绑
 * 都不设闸——那是用户的显式选择，系统只在候选侧排除授权窗口确实已关的曲目。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { easyFixtureTemplate } from './probes/easy-fixture'
import { isolatedEnv, makeChecker, REPO_ROOT, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup, tmp } = isolatedEnv('easy-bgm', { bridge: ['prompts'] })
cpSync(join(REPO_ROOT, 'workspace', 'templates'), join(tmp, 'workspace', 'templates'), { recursive: true })
process.env.PROBE_EASY_BGM_KEY = 'probe-offline-secret-key-bgm'
// 隔离策略补一条：预检的曲库候选统计会把 MONTAGE_BGM_DIR 目录内文件计入，
// 若沿用开发机真实曲库，候选数会随机器漂移。这里指向隔离区下的空目录，让候选数只由夹具决定。
process.env.MONTAGE_BGM_DIR = join(tmp, 'bgm-library')
mkdirSync(process.env.MONTAGE_BGM_DIR, { recursive: true })

const SECTIONS = ['honesty', 'contract', 'preflight', 'compose', 'resume'] as const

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
  const { apiConfigs, assets, creationSessions, pipelineRuns, projects, usageRecords } = await import('../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const { hashJson } = await import('../src/hash')
  const { preflightPlan } = await import('../src/services/creation-chat/preflight')
  const { createRunRow } = await import('../src/services/run-create')

  const mkProject = async (name: string): Promise<number> => {
    const t = Date.now()
    // 声线闸门凭证：makeProRun 经 createRunRow 建 quick-video 对照 run（含配音步骤），本探针验合成设置链种守卫，
    // 与声线取值无关 → 项目音频默认声线取夹具实例现配音（显式档命中且在该端点候选内，零执行影响）
    return (await db.insert(projects).values({ name, brief: 'b', genre: 'other', templateKey: 'quick-video', status: 'draft', settings: JSON.stringify({ audio: { voice: 'alloy' } }), tags: '[]', createdAt: t, updatedAt: t }).returning())[0]!.id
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

  /** 历史 easy run 直插夹具：轻松创作确认写侧已退场（确认入口统一 410），
   *  按已批准链形状直接落 run 行（chainKind='easy'、recipe、templateSnapshot、会话 runId 绑定），
   *  不开放产品确认入口、不启动引擎；供合成锁/配乐选曲/读侧恢复等仍存活的服务层断言使用。 */
  const makeHistoricalEasyRun = async (mode: 'dynamic' | 'slideshow' = 'slideshow', planOver: Record<string, unknown> = {}, projectId?: number) => {
    const ready = await makeReadySession(mode, planOver, projectId)
    if (!ready.pf.ready || !ready.pf.execution) throw new Error('历史 easy run 夹具前置预检未通过：' + ready.pf.issues.map((i) => i.code).join(','))
    const { recipeSchema } = await import('../src/services/creation-chat/recipe')
    const { writeTextAsset } = await import('../src/services/storage')
    // 退场模板形状取自冻结快照夹具：出厂盘已无 easy-video.yaml，历史 run 快照与哈希口径逐字不变
    const template = await easyFixtureTemplate('easy-video')
    const sources = []
    for (const [i, content] of [ready.plan.script, JSON.stringify(ready.plan.lines), JSON.stringify(ready.plan.shots)].entries()) {
      const asset = await writeTextAsset(ready.projectId, {
        content,
        name: ['批准脚本.md', '批准台词.json', '批准分镜.json'][i]!,
        purpose: ['script', 'lines', 'storyboard'][i]!,
      })
      sources.push({ id: asset.id, hash: hashJson(content) })
    }
    const recipe = recipeSchema.parse({ ...ready.pf.execution, sessionId: ready.sessionId, sources, templateHash: hashJson(template) })
    const t = Date.now()
    const [run] = await db.insert(pipelineRuns).values({
      projectId: ready.projectId, templateKey: 'easy-video', chainKind: 'easy', templateSnapshot: JSON.stringify(template),
      status: 'completed', createdAt: t, updatedAt: t,
      input: JSON.stringify({ recipe: JSON.stringify(recipe), script: [sources[0]!.id], lines: [sources[1]!.id], shots: [sources[2]!.id], motion: ready.plan.mode === 'dynamic', i2v: recipe.videoMode === 'i2v' }),
    }).returning()
    await db.update(creationSessions).set({ approvedPlan: JSON.stringify(recipe), runId: run!.id, status: 'started', updatedAt: t }).where(eq(creationSessions.id, ready.sessionId))
    return { ...ready, run: run! }
  }
  const makeProRun = async (projectId: number) => {
    const run = await createRunRow({ projectId, templateKey: 'quick-video', input: { idea: '配乐对照组' } })
    // 同 makeHistoricalEasyRun：补到终态使合成设置写面可达；非创作模板 chainKind=null → 链种守卫不命中（对照能力不回退）。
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
      const easy = await makeHistoricalEasyRun()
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
      // 写面对称退场：音量微调严格来说只是配置键，但已下线的批准链不再重新合成，改它不会有任何效果——
      // 读面用 easyChain 隐藏入口，写面就必须真拒，否则前端漏一层就是一个改完不生效的假承诺。
      const cfgBefore = JSON.stringify(cfg.config)
      const volWrite = await errOf(() => updateComposeConfig(easy.run.id, { bgm_volume: 0.15 }))
      check(volWrite.code === 'easy_retired' && volWrite.status === 410, '轻松创作 run 写合成配置 → 410（返修写面同族拒绝，不给假承诺）')
      check(JSON.stringify((await getComposeConfig(easy.run.id)).config) === cfgBefore, '410 拒绝发生在写入之前：落库配置逐键未变')

      const pro = await makeProRun(easy.projectId)
      const proCfg = await getComposeConfig(pro.id)
      check(proCfg.easyChain === false, '非创作链 run 透出 easyChain=false')
      // 阳性对照：同一读面在开放 run 上确实反映写入，上面的「逐键未变」才不是空值恒等式（写面一旦整体失效也会在此判红）。
      await updateComposeConfig(pro.id, { bgm_volume: 0.15 })
      check((await getComposeConfig(pro.id)).config.bgm_volume === 0.15, '开放 run 写 bgm_volume 后读面即时反映（上一条零预写断言的阳性对照）')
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
      const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
      const { recipeSchema } = await import('../src/services/creation-chat/recipe')
      const base = makePlan('slideshow')
      check(!('music' in creationPlanSchema.parse(base)), '存量方案不带配乐键 → 解析后仍无该键（不补默认值，零漂移）')
      check(JSON.stringify(creationPlanSchema.parse(base)) === JSON.stringify(creationPlanSchema.parse({ ...base, music: undefined })), '显式 undefined 与缺省序列化逐字一致')
      for (const mode of ['library', 'generated', 'off'] as const) {
        check(creationPlanSchema.parse({ ...base, music: mode }).music === mode, `配乐档 ${mode} 可解析`)
      }
      check(!creationPlanSchema.safeParse({ ...base, music: 'auto' }).success, '档外值被拒（不猜映射）')
      // 旧版确认卡逐次改档的请求体契约随批准链删除（盘上已无该写入口），导出面消失由 probe-m45 的孤儿符号针看守；
      // 配乐档位的三档值域仍由上面的方案契约与下面的 recipe 快照断。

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
      const filled = await preflightPlan(projectId, plan)
      check(filled.ready === true && filled.musicPreview?.library.count === 1, '曲库放 1 支后同方案预检通过')

      // —— 授权到期闸（与自动选曲同一装配口径）：预检是外部可观察面，报「曲库为空」前得先排除「全过期」——
      const licParams = (expires: string | null): string => JSON.stringify({ license: { source: '曲多多', scope: 'commercial', expires }, has_license: true })
      await db.update(assets).set({ params: licParams(new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10)) }).where(eq(assets.id, assetId))
      const expiredCnt = await countBgmCandidates(projectId)
      check(expiredCnt.total === 0 && expiredCnt.expired === 1, `项目行授权已到期被候选闸剔出并单独计数（${expiredCnt.total}/${expiredCnt.expired}，期望 0/1）`)
      const expiredPf = await preflightPlan(projectId, plan)
      const expiredMsg = expiredPf.issues.find((i) => i.code === 'bgm_library_empty')?.message ?? ''
      check(expiredPf.ready === false && expiredMsg.includes('到期') && !expiredMsg.includes('曲库为空'), `唯一一支已到期时报「到期」而非谎报「曲库为空」：${expiredMsg || '无文案'}`)
      // 误剔是静默故障（候选变少而全程无报错），故「判不了」与「临期」两形都必须留在候选内
      await db.update(assets).set({ params: licParams('长期') }).where(eq(assets.id, assetId))
      const openCnt = await countBgmCandidates(projectId)
      check(openCnt.total === 1 && openCnt.expired === 0, `到期日写成「长期」判不了 → 仍计入候选（${openCnt.total}/${openCnt.expired}）`)
      await db.update(assets).set({ params: licParams(new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10)) }).where(eq(assets.id, assetId))
      const soonCnt = await countBgmCandidates(projectId)
      check(soonCnt.total === 1 && soonCnt.expired === 0, '临期（仍在授权期内）照常计入候选：闸只挡已过期，不挡快到期')
      await db.update(assets).set({ params: '{}' }).where(eq(assets.id, assetId))
      const restoredCnt = await countBgmCandidates(projectId)
      check(restoredCnt.total === 1 && restoredCnt.expired === 0, '抹掉到期日后候选照常可用（未声明到期日不受该闸影响）')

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
    compose: async () => {
      const { resolveMergeBgm } = await import('../src/services/smart-bgm')
      const { recipeOf } = await import('../src/services/creation-chat/recipe')
      const { loadBgmAsset } = await import('../src/services/compose-config')
      await seedEndpoints({ withMusic: true })
      // 夹具顺序：库内档必须先穿过「曲库非空」预检闸门，故先建项目、登记音频，再把同一项目交给历史 run 夹具。
      const projectId = await mkProject(`probe-bgm-compose-${Date.now()}`)
      await seedAudioAsset(projectId, 'probe-lib-track.mp3')
      const easy = await makeHistoricalEasyRun('slideshow', { music: 'library' }, projectId)
      const recipe = recipeOf(easy.run)!
      check(recipe.plan.music === 'library', '历史 easy run 的 recipe 仍冻结库内档（读侧契约不变）')
      check(!recipe.endpoints.music, '库内档 recipe 不挂计费端点')

      const ctx = { run: easy.run, step: { id: 1, key: 'merge' }, log: () => undefined, params: {} } as never
      // 批准链退场后合成只看两处：本 run 已绑定的 BGM 行、模板是否映射 bgm_mode。
      // plan.music='library' 不再被合成读取，所以未映射必须零补乐——这条就是「批准档位不再自动兑现」的行为面。
      const unmapped = await resolveMergeBgm({ ctx, params: {}, total: 30 })
      check(unmapped.asset === null && unmapped.path === null && unmapped.autoSelected === false, '方案选库内档但模板未映射 bgm_mode → 零补乐（不把批准档位兑现成选曲）')

      // 模板映射 auto：真的从曲库选出一支并绑定本 run；第二次解析复用绑定行、不重跑选曲。
      const first = await resolveMergeBgm({ ctx, params: { bgm_mode: 'auto' }, total: 30 })
      const firstId = first.asset?.id ?? -1
      check(firstId > 0 && first.autoSelected === true && !!first.path, 'bgm_mode=auto + 有候选 → 真的选出乐曲并给出可混音路径（auto_selected）')
      const bound = await loadBgmAsset(easy.run.id)
      check(firstId > 0 && bound?.id === firstId, '选中即绑定到本 run（重合成/续跑复用同一支，不重复选曲）')
      const second = await resolveMergeBgm({ ctx, params: { bgm_mode: 'auto' }, total: 30 })
      // 只比 id 时，若复用被去掉、重选一次恰好又落回同一支，断言照样成立；autoSelected=false 才是「没重跑选曲」的证据。
      check(firstId > 0 && second.asset?.id === firstId && second.autoSelected === false, '第二次解析复用已绑定乐曲（不重选、不算自动选曲）')
      const boundReused = await resolveMergeBgm({ ctx, params: {}, total: 30 })
      check(boundReused.asset?.id === firstId && boundReused.autoSelected === false && !!boundReused.path, '已绑定 run 在未映射档位下照常复用绑定行（补乐块不执行不等于丢已绑配乐）')

      // —— AI 生乐档：出乐实例取「当前默认」，确认期冻结的快照只服务成本预估与漂移判定 ——
      const { resolveEndpoint } = await import('../src/adapters/provider')
      const { ensureProjectDirs } = await import('../src/services/storage')
      const genProjectId = await mkProject(`probe-bgm-gen-${Date.now()}`)
      ensureProjectDirs(genProjectId)
      const gen = await makeHistoricalEasyRun('slideshow', { music: 'generated' }, genProjectId)
      const frozen = recipeOf(gen.run)!.endpoints.music!
      check(frozen.model === 'fun-music-v1' && frozen.unitPrice === 0.1, '前置：recipe 仍冻结生乐端点快照（成本预估与漂移判定的读侧真源）')

      // 再登记一台同供应商实例（独立 baseUrl 与独立单价）并把默认位换过去：
      // 请求打到哪一台、用量按哪一台的单价记账，就是「执行期钉住快照」与「沿用当前默认」的分水岭。
      const altId = (await db.insert(apiConfigs).values({ name: 'music-alt', providerKey: 'aliyun_bailian_music', serviceType: 'music', apiKeyRef: 'env:PROBE_EASY_BGM_KEY', baseUrl: 'http://localhost:0/alt-music', model: 'fun-music-pinned', extra: '{}', pricing: JSON.stringify({ second: 0.3 }), isActive: 1, isDefault: 0, priority: 0, createdAt: Date.now(), updatedAt: Date.now() }).returning())[0]!.id
      await db.update(apiConfigs).set({ isDefault: 0 }).where(eq(apiConfigs.id, frozen.configId))
      await db.update(apiConfigs).set({ isDefault: 1 }).where(eq(apiConfigs.id, altId))
      const nowDefault = await resolveEndpoint('music')
      check(nowDefault.configId === altId && nowDefault.model === 'fun-music-pinned', '前置：当前默认生乐实例已换台，与 recipe 冻结的那台不同（否则下面两条分流没有分辨力）')

      // 百炼协议桩：两台域都放行，请求实际落在哪一台由断言判定（离线，零真实付费）。
      const musicCalls: Array<{ url: string; body: Record<string, unknown> }> = []
      const mp3 = Uint8Array.from([0x49, 0x44, 0x33, 0x00, 0x01, 0x02])
      const baseOf = (u: string): string => (u.startsWith('http://localhost:0/alt-music') ? 'http://localhost:0/alt-music' : u.startsWith('http://localhost:0/offline') ? 'http://localhost:0/offline' : '')
      const offlineFetch = globalThis.fetch
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        const base = baseOf(url)
        if (base && url === `${base}/api/v1/services/audio/music/generation`) {
          musicCalls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> })
          return new Response(JSON.stringify({ output: { audio: { url: `${base}/music/gen.mp3` }, finish_reason: 'stop' }, usage: { duration: 12 }, request_id: 'r-probe' }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        if (base && url === `${base}/music/gen.mp3`) return new Response(mp3, { status: 200 })
        throw new Error(`生乐桩仅放行两台离线端点：${url}`)
      }) as typeof fetch
      let genPick
      try {
        genPick = await resolveMergeBgm({ ctx: { run: gen.run, step: { id: 1, key: 'merge' }, log: () => undefined, params: {} } as never, params: { bgm_mode: 'music_gen' }, total: 30 })
      } finally {
        globalThis.fetch = offlineFetch
        // 夹具复位也放 finally：解析抛错时，换台设置与 alt 行同样不得泄漏到后续节。
        await db.update(apiConfigs).set({ isDefault: 1 }).where(eq(apiConfigs.id, frozen.configId))
        await db.delete(apiConfigs).where(eq(apiConfigs.id, altId))
      }
      check(!!genPick.asset && genPick.autoSelected === true && !!genPick.path, 'bgm_mode=music_gen → 生乐档真的生成并绑定 BGM（auto_selected）')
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
      check(musicCalls.length === 1 && musicCalls[0]!.url === 'http://localhost:0/alt-music/api/v1/services/audio/music/generation', '出乐请求落在当前默认实例的 baseUrl（recipe 冻结的那台不再被执行期钉住）')
      check(musicCalls.length === 1 && musicCalls[0]!.body.model === 'fun-music-pinned', '出乐型号取当前默认实例（不是冻结快照里的 fun-music-v1）')
      const genUsage = (await db.select().from(usageRecords).where(eq(usageRecords.runId, gen.run.id))).filter((u) => u.kind === 'music')
      check(genUsage.length === 1 && genUsage[0]!.unitPrice === 0.3 && genUsage[0]!.quantity === 12 && genUsage[0]!.unit === 'second', '用量按当前默认实例的单价与真实出乐秒数记账（不再回填批准单价）')
      check((await resolveEndpoint('music')).configId === frozen.configId, '夹具复位：默认生乐实例回到 recipe 冻结的那台')

      // —— 生乐不可用降级：music 实例整族缺失 → 端点解析期即失败，降级库内选曲，不硬断链、不记账 ——
      const degProjectId = await mkProject(`probe-bgm-degrade-${Date.now()}`)
      const degTrackId = await seedAudioAsset(degProjectId, 'probe-degrade-track.mp3')
      const deg = await makeHistoricalEasyRun('slideshow', { music: 'generated' }, degProjectId)
      // 夹具顺序：建 run 时 music 实例必须在（预检要过生乐档闸门），摘掉实例只发生在解析之前，
      // 才能区分「解析期即失败」与「请求发出去之后才失败」。
      await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, 'music'))
      const degCalls: string[] = []
      const degFetch = globalThis.fetch
      globalThis.fetch = (async (input: string | URL | Request) => {
        degCalls.push(String(input))
        throw new Error('降级夹具不允许任何出乐请求')
      }) as typeof fetch
      let degPick
      try {
        degPick = await resolveMergeBgm({ ctx: { run: deg.run, step: { id: 1, key: 'merge' }, log: () => undefined, params: {} } as never, params: { bgm_mode: 'music_gen' }, total: 30 })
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
      check(degCalls.length === 0, '生乐实例缺失在端点解析期即被拦下（未发出任何出乐请求）')
      const degUsage = (await db.select().from(usageRecords).where(eq(usageRecords.runId, deg.run.id))).filter((u) => u.kind === 'music')
      check(degUsage.length === 0, '降级路径不产生任何生乐计费记录')
    },
    resume: async () => {
      const { recipeOf, remainingUnpriced, describeRunConfigDrift } = await import('../src/services/creation-chat/recipe')
      const { loadBgmAsset } = await import('../src/services/compose-config')
      const { registerAsset, relPathOf, absPathOf } = await import('../src/services/storage')
      // 让图文画面与音乐同时无价：这样「跳过生乐」与「函数什么都不返回」可以区分，空集不再恒真。
      await seedEndpoints({ withMusic: true, unpriced: ['image', 'music'] })
      const easy = await makeHistoricalEasyRun('slideshow', { music: 'generated' })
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
      // 执行侧 retryCreation 已随批次②写侧退场统一 410 easy_retired；保留路由与投影读侧同一剩余未计价清单及 410 断言。
      const { retryCreation } = await import('../src/services/creation-chat/execution')
      const { projectCreation } = await import('../src/services/creation-chat/projection')
      await seedEndpoints({ withMusic: true, unpriced: ['music'] })
      const gate = await makeHistoricalEasyRun('slideshow', { music: 'generated' })
      await db.update(pipelineRuns).set({ status: 'failed', updatedAt: Date.now() }).where(eq(pipelineRuns.id, gate.run.id))
      const gateRun = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, gate.run.id)))[0]!
      const gateSess = (await db.select().from(creationSessions).where(eq(creationSessions.id, gate.sessionId)))[0]!
      const unpricedGate = await errOf(() => retryCreation(gate.sessionId))
      check(unpricedGate.code === 'easy_retired' && unpricedGate.status === 410, '执行侧续跑入口已随写侧退场：统一 410 easy_retired（原 409 unpriced 闸门案例下线）')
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
      // 同一判据的绑定事实：真登记一支乐曲到本 run，读侧两处必须同时改口。
      const gateRel = relPathOf(gate.projectId, 'audio', 'probe-gate-bound.mp3')
      mkdirSync(join(absPathOf(gateRel), '..'), { recursive: true })
      writeFileSync(absPathOf(gateRel), Buffer.from('ID3 gate bound'))
      await registerAsset(gate.projectId, { name: 'probe-gate-bound.mp3', kind: 'audio', purpose: 'bgm', relPath: gateRel, ext: 'mp3', mime: 'audio/mpeg', fileSize: 14, duration: 30, tags: [], params: {}, runId: gate.run.id })
      check(!(await routeOf()).some((s) => s.includes('AI 生乐')), '路由侧：真绑定后不再列 AI 生乐')
      check(!(await projOf()).some((s) => s.includes('AI 生乐')), '投影侧：真绑定后不再列 AI 生乐')
      const resumed = await errOf(() => retryCreation(gate.sessionId))
      check(resumed.code === 'easy_retired' && resumed.status === 410, '执行侧写入口真绑定后仍 410 easy_retired（历史 run 仅可查看产物）')

      // 续跑剩余估算第三参原以会话重投预算夹逼验证；执行写侧退场后已无该入口，预算夹逼案例随批下线。
    },
  }

  await runSections({ log, title: '轻松创作配乐', checker, sections: SECTIONS, runners, cleanup: () => { globalThis.fetch = originalFetch; envCleanup() } })
}
void main()