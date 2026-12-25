/**
 * 对话式参考输入探针（对话式参考输入：图 / 视频 / 角色 / BGM）——手动执行：
[--section=attachment|hashguard|capability|bgm|firstframe]
 *
 * 隔离策略：isolatedEnv('m31', bridge templates/prompts) 一次性临时目录（独立 studio.db + workspace），
 * 必须先于任何 src 动态 import。零网络、零付费模型调用、零计费：
   - attachment：直调 addAttachment（真实本地文件落盘、sha256 去重、类型/大小/用途拒绝）；
 *   - hashguard：预检执行快照与批准运行都冻结参考（引用与内容摘要进方案哈希）；无参考零回归；
 *   - capability：无 i2v 拒绝降级、无图像端点拒绝图片参考、成本可见（预检纯函数）；
 *   - bgm：严格合成 BGM 窄口径 opt-in（有 role:'bgm' 才混音、无则 params.bgm=null）；
   - firstframe：首帧参考冻结进批准方案、预检按 i2v 不降级（读侧；i2v 严格合成产出 MP4 的案例随该机器删除一并退役）。
 * 确认前 stub engine.startRun 阻断真实媒体执行；compose 用本地 ffmpeg 生成可解码素材，不触网。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'
import { easyFixtureTemplate } from './probes/easy-fixture'

const { cleanup: envCleanup } = isolatedEnv('m31', { bridge: ['templates', 'prompts'] })
process.env.PROBE_M31_KEY = 'probe-m31-offline-secret-key-7a1d'

const SECTIONS = ['attachment', 'hashguard', 'capability', 'bgm', 'firstframe'] as const

// 1x1 透明 PNG（合法可解码图像字节，供参考图资产）
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)
// 1x1 蓝色 PNG（内容不同 → 与 PNG_1X1 不被 sha256 去重合并，供多参考核验）
const PNG_1X1_ALT = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)
// 拼接字节 PNG（第三份不同内容，供「文件缺失」拒绝面）
const PNG_UNIQUE = Buffer.concat([PNG_1X1, PNG_1X1_ALT])

function makePlan(mode: 'dynamic' | 'slideshow', refs: unknown[] = []) {
  return {
    title: '咖啡冲煮三分钟', summary: '用三段讲清风味来源', genre: 'science' as const, duration: 30,
    aspectRatio: '9:16' as const, language: 'zh-CN' as const, mode, style: '轻松科普',
    script: '豆子决定风味。\n水温影响萃取。\n研磨匹配时间。',
    lines: [
      { id: 'l1', text: '豆子决定风味' },
      { id: 'l2', text: '水温影响萃取' },
      { id: 'l3', text: '研磨匹配时间' },
    ],
    shots: [
      { id: 's1', duration: 10, image_prompt: '咖啡豆特写', motion_prompt: '缓慢推近', lines: ['l1'] },
      { id: 's2', duration: 10, image_prompt: '手冲注水', motion_prompt: '水流环绕', lines: ['l2'] },
      { id: 's3', duration: 10, image_prompt: '研磨刻度', motion_prompt: '镜头下移', lines: ['l3'] },
    ],
    refs,
  }
}

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-m31')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const errOf = async (fn: () => Promise<unknown>): Promise<Error | null> => {
    try { await fn(); return null } catch (err) { return err instanceof Error ? err : new Error(String(err)) }
  }
  const codeOf = async (fn: () => Promise<unknown>): Promise<string> => {
    const e = await errOf(fn)
    return e && typeof (e as unknown as { code?: unknown }).code === 'string' ? (e as unknown as { code: string }).code : e ? 'other' : 'none'
  }

  const mkProject = async (name: string): Promise<number> => {
    const { initDb, db } = await import('../src/db')
    const { projects } = await import('../src/db/schema')
    await initDb()
    const t = Date.now()
    return (await db.insert(projects).values({ name, genre: 'talking_head', templateKey: 'easy-video', status: 'active', settings: '{}', tags: '[]', createdAt: t, updatedAt: t }).returning())[0]!.id
  }

  const mkSession = async (projectId: number): Promise<number> => {
    const { db } = await import('../src/db')
    const { creationSessions } = await import('../src/db/schema')
    const t = Date.now()
    return (await db.insert(creationSessions).values({ projectId, requestKey: `m31s${t}`, status: 'draft', planRevision: 0, runHistory: '[]', createdAt: t, updatedAt: t }).returning())[0]!.id
  }

  const seedEndpoints = async (over: { videoActive?: number; videoProvider?: string; videoModel?: string; videoCaps?: unknown; durations?: number[]; aspectRatios?: string[] } = {}): Promise<void> => {
    const { initDb, db } = await import('../src/db')
    await initDb()
    const { apiConfigs } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    for (const s of ['llm', 'audio', 'video', 'image']) await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, s))
    const t = Date.now()
    const insert = (v: Record<string, unknown>): Promise<unknown> => db.insert(apiConfigs).values({ name: String(v.name), providerKey: v.providerKey, serviceType: v.serviceType, apiKeyRef: 'env:PROBE_M31_KEY', baseUrl: 'http://localhost:0/offline', model: v.model, extra: JSON.stringify(v.extra ?? {}), pricing: v.pricing ?? '{}', isActive: v.isActive ?? 1, isDefault: 1, priority: 0, createdAt: t, updatedAt: t } as never)
    await insert({ name: 'llm', providerKey: 'deepseek_llm', serviceType: 'llm', model: 'probe-llm', pricing: '{"tokens_in":2,"tokens_out":8}' })
    await insert({ name: 'audio', providerKey: 'openai_audio', serviceType: 'audio', model: 'probe-tts', extra: { voice: 'probe-voice' }, pricing: '{"char":0.1}' })
    await insert({ name: 'image', providerKey: 'openai_image', serviceType: 'image', model: 'probe-img', pricing: '{"image":0.1}' })
    await insert({
      name: 'video', providerKey: over.videoProvider ?? 'aliyun_bailian_video', serviceType: 'video', isActive: over.videoActive ?? 1,
      model: over.videoModel ?? 'Wan2.2-I2V-A14B',
      extra: over.videoCaps === null ? {} : { creationCapabilities: over.videoCaps ?? { model: over.videoModel ?? 'Wan2.2-I2V-A14B', verified: true, modes: ['i2v', 't2v'], durations: over.durations ?? [10], aspectRatios: over.aspectRatios ?? ['9:16', '16:9', '1:1'], resolution: '720p' } },
      pricing: '{"second":0.1}',
    })
  }

  // 本地生成可解码素材并登记资产（不触网）：voice=静音 mp3 / video=testsrc mp4 / image=testsrc png
  const genMedia = async (projectId: number, kind: 'voice' | 'video' | 'image', id: string, durSec: number, runId: number, params: Record<string, unknown>): Promise<number> => {
    const { ensureProjectDirs, relPathOf, absPathOf, registerAsset } = await import('../src/services/storage')
    const { resolveFfmpeg } = await import('../src/services/ffmpeg')
    const ffmpeg = resolveFfmpeg()!
    ensureProjectDirs(projectId)
    const purpose = kind === 'voice' ? 'voice' : kind === 'video' ? 'shot_video' : 'shot_image'
    const ext = kind === 'voice' ? 'mp3' : kind === 'video' ? 'mp4' : 'png'
    const rel = relPathOf(projectId, purpose, `${id}-${Date.now()}.${ext}`)
    const abs = absPathOf(rel)
    const args = kind === 'voice'
      ? ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-t', String(durSec), '-q:a', '4', abs]
      : kind === 'video'
        ? ['-y', '-f', 'lavfi', '-i', 'testsrc=size=720x1280:rate=25', '-t', String(durSec), '-pix_fmt', 'yuv420p', '-preset', 'veryfast', abs]
        : ['-y', '-f', 'lavfi', '-i', 'testsrc=size=720x1280:rate=1', '-frames:v', '1', abs]
    const r = spawnSync(ffmpeg, args, { encoding: 'utf8', timeout: 120000, windowsHide: true })
    if (r.status !== 0) throw new Error(`探针生成素材失败(${kind} ${id}): ${(r.stderr ?? '').slice(-200)}`)
    const asset = await registerAsset(projectId, { name: `${id}.${ext}`, kind: kind === 'voice' ? 'audio' : kind, purpose, relPath: rel, ext, mime: kind === 'voice' ? 'audio/mpeg' : kind === 'video' ? 'video/mp4' : 'image/png', duration: kind === 'video' ? durSec : undefined, runId, params })
    return asset.id
  }

  // 直建「待确认」会话（旁路 LLM：直接 preflightPlan 填充 plan/preflight/planHash）
  const makeReadySession = async (mode: 'dynamic' | 'slideshow', refs: unknown[] = []) => {
    const { db } = await import('../src/db')
    const { creationSessions } = await import('../src/db/schema')
    const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
    const { hashJson } = await import('../src/hash')
    const { preflightPlan } = await import('../src/services/creation-chat/preflight')
    const projectId = await mkProject(`probe-m31-${mode}-${Date.now()}`)
    const plan = creationPlanSchema.parse(makePlan(mode, refs))
    const pf = await preflightPlan(projectId, plan)
    // 预检未 ready 即止：无 execution 就没有 planHash，带 null 哈希建会话只会在确认处炸 ZodError，
    // 把预检缺口掩成解析崩溃——就地抛出，失败面直接指向预检结论本身。
    if (!pf.ready) throw new Error(`预检未 ready（${pf.issues[0]?.code ?? 'unknown'}）：${pf.issues[0]?.message?.slice(0, 120) ?? ''}`)
    const t = Date.now()
    const [s] = await db.insert(creationSessions).values({ projectId, requestKey: `ready${t}`, status: pf.ready ? 'ready' : 'draft', plan: JSON.stringify(plan), planRevision: 1, planHash: pf.execution ? hashJson({ plan, execution: pf.execution }) : null, preflight: JSON.stringify(pf), runHistory: '[]', createdAt: t, updatedAt: t }).returning()
    return { projectId, sessionId: s!.id, plan, pf, planHash: pf.execution ? hashJson({ plan, execution: pf.execution }) : null }
  }

  /**
   * 历史 easy 批准链夹具：确认写侧已退场，本助手按原确认落库口径直建 run/recipe/源文本资产/模板快照/会话批准态
   * （不起引擎、零网络），供参考素材核验（hashguard/bgm/firstframe）等仍在位的读侧与严格合成断言使用。
   */
  const makeEasyRun = async (ready: Awaited<ReturnType<typeof makeReadySession>>) => {
    const { db } = await import('../src/db')
    const { assets, creationSessions, pipelineRuns, projects } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const { writeTextAsset } = await import('../src/services/storage')
    const { hashJson } = await import('../src/hash')
    const { recipeSchema } = await import('../src/services/creation-chat/recipe')
    const templateKey = 'easy-video'
    // 退场模板出厂盘已无 YAML：历史落库口径的模板对象取自冻结夹具
    const template = await easyFixtureTemplate(templateKey)
    const s0 = (await db.select().from(creationSessions).where(eq(creationSessions.id, ready.sessionId)))[0]!
    const contents = [ready.plan.script, JSON.stringify(ready.plan.lines), JSON.stringify(ready.plan.shots)]
    const specs = [
      { name: '已批准脚本.md', purpose: 'script', format: 'markdown' },
      { name: '已批准台词.json', purpose: 'lines', format: 'lines-json' },
      { name: '已批准分镜.json', purpose: 'storyboard', format: 'storyboard-json' },
    ]
    const sources: Array<{ id: number; hash: string }> = []
    for (let i = 0; i < specs.length; i++) {
      const a = await writeTextAsset(ready.projectId, {
        ...specs[i]!,
        content: contents[i]!,
        params: { creationSessionId: ready.sessionId, revision: s0.planRevision },
      })
      sources.push({ id: a.id, hash: hashJson(contents[i]) })
    }
    const recipe = recipeSchema.parse({
      ...ready.pf.execution,
      sessionId: ready.sessionId,
      sources,
      templateHash: hashJson(template),
    })
    const tRun = Date.now()
    const [run] = await db
      .insert(pipelineRuns)
      .values({
        projectId: ready.projectId,
        templateKey,
        chainKind: 'easy',
        status: 'queued',
        templateSnapshot: JSON.stringify(template),
        input: JSON.stringify({
          script: [sources[0]!.id],
          lines: [sources[1]!.id],
          shots: [sources[2]!.id],
          recipe: JSON.stringify(recipe),
          motion: ready.plan.mode === 'dynamic',
          i2v: recipe.videoMode === 'i2v',
        }),
        createdAt: tRun,
        updatedAt: tRun,
      })
      .returning()
    await db.update(assets).set({ runId: run!.id }).where(eq(assets.id, sources[0]!.id))
    await db.update(projects).set({ status: 'active', updatedAt: Date.now() }).where(eq(projects.id, ready.projectId))
    await db.update(creationSessions).set({ approvedPlan: JSON.stringify(recipe), status: 'started', runId: run!.id, updatedAt: Date.now(), error: null }).where(eq(creationSessions.id, ready.sessionId))
    return { ...ready, runId: run!.id, recipe }
  }

  const runners: Record<string, () => Promise<void>> = {
    // ================= attachment：类型 / 大小 / 归属 / role 匹配 / 去重 / 跨项目拒绝 =================
    attachment: async () => {
      const { addAttachment } = await import('../src/services/creation-chat/attachments')
      await seedEndpoints()
      const pid = await mkProject('m31-att-main')
      const sid = await mkSession(pid)

      const img = await addAttachment(sid, { name: 'style.png', data: PNG_1X1 })
      check(img.kind === 'image' && img.role === 'style' && /^[a-f0-9]{64}$/.test(img.hash) && (img.thumbUrl ?? '').includes('/thumb'), '图片附件默认 role=style、返回内容摘要与缩略图 URL')
      const subj = await addAttachment(sid, { name: 'subject.png', data: PNG_1X1_ALT }, 'subject')
      check(subj.role === 'subject' && subj.assetId > 0, '显式指定 role=subject 通过图片用途校验')

      check(await codeOf(() => addAttachment(sid, { name: 'notes.txt', data: new Uint8Array(Buffer.from('hi')) })) === 'bad_kind', '非图/视频/音频文件被拒绝（不静默收为参考）')
      check(await codeOf(() => addAttachment(sid, { name: 'song.mp3', data: new Uint8Array(Buffer.from('f'.repeat(64))) }, 'first_frame')) === 'bad_role', '音频用作 first_frame → role 与 kind 不匹配被拒')
      check(await codeOf(() => addAttachment(sid, { name: 'x.png', data: new Uint8Array(0) })) === 'empty_file', '空文件被拒绝')
      check(await codeOf(() => addAttachment(sid, { name: 'huge.png', data: new Uint8Array(21 * 1024 * 1024) })) === 'too_large', '图片超过 20MB 上限被拒（不入库不计费）')

      const dup = await addAttachment(sid, { name: 'style-copy.png', data: PNG_1X1 })
      check(dup.assetId === img.assetId, '相同内容附件按 sha256 去重复用同一资产')

      // 同内容改用途重传：应原地更新既有 attachment 消息的 role，不再插新行（防对话流出现多条同图卡片）
      const { db: pdb } = await import('../src/db')
      const { creationMessages: pcm } = await import('../src/db/schema')
      const { eq: peq } = await import('drizzle-orm')
      await addAttachment(sid, { name: 'style.png', data: PNG_1X1 }, 'subject')
      const attRows = await pdb.select().from(pcm).where(peq(pcm.sessionId, sid))
      const dupRows = attRows.filter((r) => {
        try { return (JSON.parse(r.payload ?? '{}') as { assetId?: number }).assetId === img.assetId } catch { return false }
      })
      const dupRole = (() => { try { return (JSON.parse(dupRows[0]?.payload ?? '{}') as { ref?: { role?: string } }).ref?.role } catch { return undefined } })()
      check(dupRows.length === 1 && dupRole === 'subject', '同内容改用途重传 → 单条 attachment 消息原地更新 role，不插新行')
    },

    // ================= hashguard：refs 进批准快照与方案哈希零回归 =================
    hashguard: async () => {
      const { db } = await import('../src/db')
      const { assets, pipelineRuns } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
      const { hashJson } = await import('../src/hash')
      const { recipeOf } = await import('../src/services/creation-chat/recipe')
      const { addAttachment } = await import('../src/services/creation-chat/attachments')
      const engine = await import('../src/pipeline/engine')
      const origStart = engine.engine.startRun.bind(engine.engine)
      engine.engine.startRun = ((runId: number): 'started' => { void runId; return 'started' }) as typeof engine.engine.startRun
      try {
        await seedEndpoints()
        const a = creationPlanSchema.parse(makePlan('slideshow'))
        const b = creationPlanSchema.parse(makePlan('slideshow', []))
        check(a.refs.length === 0 && hashJson(a) === hashJson(b), '旧无参考方案：refs 缺省空数组，序列化哈希与显式空一致（零回归）')

        const pid = await mkProject('m31-hg')
        const sess = await mkSession(pid)
        const att = await addAttachment(sess, { name: 'subject.png', data: PNG_1X1 }, 'subject')
        const refs = [{ assetId: att.assetId, kind: 'image' as const, role: 'subject' as const, hash: att.hash }]
        const withRef = await makeReadySession('slideshow', refs)
        await db.update(assets).set({ projectId: withRef.projectId }).where(eq(assets.id, att.assetId))
        // 原「含参考方案 planHash 与无参考不同 → 确认即执行」一条已删除：它钉的是确认闸按方案哈希作废
        // 旧确认那条写链，而会话侧确认入口已随批准链退场（历史会话确认统一被拒），运行时不再有任何读
        // planHash 决定是否开工的消费者。参考仍进执行快照并被冻结进运行，由下面两条钉住。
        check(JSON.stringify(withRef.pf.execution?.refs) === JSON.stringify(refs), '预检执行快照携带 refs（PreparedRecipe 随之哈希）')

        const fxA = await makeEasyRun(withRef)
        const run = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, fxA.runId)))[0]!
        const recipe = recipeOf(run)!
        check(recipe.refs.length === 1 && recipe.refs[0]!.assetId === att.assetId, '历史批准 run.recipe 冻结参考素材')
      } finally {
        engine.engine.startRun = origStart as typeof engine.engine.startRun
      }
    },

    // ================= capability：不静默降级 / 能力 blocker / 成本可见 =================
    capability: async () => {
      const { preflightPlan } = await import('../src/services/creation-chat/preflight')
      const { creationPlanSchema, refSchema } = await import('../src/services/creation-chat/contract')
      const issue = async (pid: number, mode: 'dynamic' | 'slideshow', refs: unknown[]): Promise<string> => (await preflightPlan(pid, creationPlanSchema.parse(makePlan(mode, refs)))).issues[0]?.code ?? ''

      await seedEndpoints()
      const pid = await mkProject('m31-cap')
      const imgRef = refSchema.parse({ assetId: 901, kind: 'image', role: 'subject', hash: 'a'.repeat(64) })
      const vidRef = refSchema.parse({ assetId: 902, kind: 'video', role: 'content', hash: 'b'.repeat(64) })

      // 原两条「服务端编译参考上下文」断言（无视觉实例时图片参考明告只作生成参考、无解析实例的参考视频
      // 直接拒绝）已删除：编译入口随旧版批准链退场，全仓已无该错误码与提示词分片的生产者，新的对话工作区
      // 按轮次把参考原样交给生成动作，不再预编译参考说明。能落地的同义闸门仍在预检里，见下方两条拒绝码。

      const t2vCaps = { model: 'Wan2.2-T2V-A14B', verified: true, modes: ['t2v'], durations: [10], aspectRatios: ['9:16'], resolution: '720p' }
      await seedEndpoints({ videoCaps: t2vCaps, videoModel: 'Wan2.2-T2V-A14B' })
      const ffRef = refSchema.parse({ assetId: 903, kind: 'image', role: 'first_frame', hash: 'c'.repeat(64) })
      check(await issue(pid, 'dynamic', [ffRef]) === 'first_frame_unsupported', '含首帧参考但能力非 i2v → first_frame_unsupported（不改文生）')
      check(await issue(pid, 'dynamic', [imgRef]) === 'ref_image_unsupported', '含图片参考但动态文生无图像实例 → ref_image_unsupported（不静默忽略）')

      await seedEndpoints()
      const pfCost = await preflightPlan(pid, creationPlanSchema.parse(makePlan('slideshow', [vidRef, imgRef])))
      check(pfCost.ready && pfCost.estimate.refCount === 2 && pfCost.estimate.videoAnalysisCount === 1, '预检 estimate 计入参考数量与视频解析数')
      check(pfCost.estimate.unpriced.some((u) => u.includes('参考视频解析')), '参考视频解析列入未计价项（不按零元，须显式接受）')
    },

    // ================= bgm：批准方案参考引用冻结（严格合成本体的 easy 链执行已随写侧退场） =================
    // 原「默认无 BGM / role:bgm 混入严格合成」案例驱动 easy 链严格合成分派（creationMerge/strictSubtitle 槽已随批次②退场），
      // 随写侧一并退役；此处保留仍生效的读侧断言：无参考方案快照不带任何引用、role:bgm 参考被批准快照冻结。
    bgm: async () => {
      const { db } = await import('../src/db')
      const { assets, pipelineRuns } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { recipeOf } = await import('../src/services/creation-chat/recipe')
      const { addAttachment } = await import('../src/services/creation-chat/attachments')
      try {
        await seedEndpoints()
        // 默认无 BGM：slideshow 无 bgm ref → 批准快照 refs 为空（不注入隐含参考）
        const plain = await makeReadySession('slideshow')
        const plainRun = await makeEasyRun(plain)
        const plainRecipe = recipeOf((await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, plainRun.runId)))[0]!)!
        check(plainRecipe.refs.length === 0, '无参考方案的历史批准快照 refs 为空（不注入默认 BGM 引用）')

        // BGM opt-in：用户上传音轨 → 附件资产落本会话项目 → 方案含 role:'bgm' ref → 批准快照冻结该引用
        const bgmProject = await mkProject('m31-bgm')
        const bgmSess = await mkSession(bgmProject)
        const bgmAbs = await genMediaAbs(bgmProject, 'voice', 'theme', 3)
        const att = await addAttachment(bgmSess, { name: 'theme.mp3', data: new Uint8Array(readFileSync(bgmAbs)) }, 'bgm')
        const ref = [{ assetId: att.assetId, kind: 'audio' as const, role: 'bgm' as const, hash: att.hash }]
        const withBgm = await makeReadySession('slideshow', ref)
        await db.update(assets).set({ projectId: withBgm.projectId }).where(eq(assets.id, att.assetId))
        const bgmRun = await makeEasyRun(withBgm)
        const bgmRow = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, bgmRun.runId)))[0]!
        const bgmRecipe = recipeOf(bgmRow)!
        const frozenBgm = bgmRecipe.refs.find((r) => r.kind === 'audio' && r.role === 'bgm')
        check(!!frozenBgm && frozenBgm.assetId === att.assetId, '方案批准 role:bgm → 批准快照冻结该用户上传音轨引用')
      } finally {
        // 无引擎启动 stub：本分册不再走 easy 链执行
      }
    },

    // ================= firstframe：首帧参考冻结进批准方案、预检不降级（读侧） =================
    firstframe: async () => {
      const { db } = await import('../src/db')
      const { assets, pipelineRuns } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { recipeOf } = await import('../src/services/creation-chat/recipe')
      const { addAttachment } = await import('../src/services/creation-chat/attachments')
      const engine = await import('../src/pipeline/engine')
      const origStart = engine.engine.startRun.bind(engine.engine)
      engine.engine.startRun = ((runId: number): 'started' => { void runId; return 'started' }) as typeof engine.engine.startRun

      try {
        await seedEndpoints()
        // 附件先落临时会话项目，再迁移到 dynamic ready 会话项目（与 hashguard/bgm 同法，取附件登记的摘要）
        const scratch = await mkProject('m31-ff-scratch')
        const scratchSess = await mkSession(scratch)
        const att = await addAttachment(scratchSess, { name: 'first.png', data: PNG_1X1 }, 'first_frame')
        const refs = [{ assetId: att.assetId, kind: 'image' as const, role: 'first_frame' as const, hash: att.hash, shotId: 's1' }]
        const session = await makeReadySession('dynamic', refs)
        await db.update(assets).set({ projectId: session.projectId }).where(eq(assets.id, att.assetId))
        check(session.pf.ready && session.pf.execution?.videoMode === 'i2v', 'i2v 方案含首帧参考：预检就绪且 videoMode=i2v（不降级文生）')
        const run = await makeEasyRun(session)
        const rr = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, run.runId)))[0]!

        // 原「首帧参考进入 i2v 严格合成链后产出可解码 MP4」案例依赖 easy 链严格合成机器（services/creation-chat/strict-merge.ts
        // 与产品侧动作模块已整批删除），随写侧退役；本册不再 import 该机器，残留 import 会让 tsc 报模块不存在。
      // 首帧进批准方案的冻结字段（videoMode 与 refs.role）仍在下方钉住；按镜解析首帧的纯函数随批准策略一并退场。
        const ffRecipe = recipeOf(rr)!
        check(ffRecipe.videoMode === 'i2v' && ffRecipe.refs.map((r) => r.role).join('/') === 'first_frame', `首帧参考冻结进批准方案且 i2v 不降级（videoMode=${String(ffRecipe.videoMode)} refs=${ffRecipe.refs.map((r) => r.role).join('/')}）`)
      } finally {
        engine.engine.startRun = origStart as typeof engine.engine.startRun
      }
    },
  }

  // 生成素材文件并返回绝对路径（供 addAttachment 读取字节）
  async function genMediaAbs(projectId: number, kind: 'voice', id: string, durSec: number): Promise<string> {
    const { ensureProjectDirs, relPathOf, absPathOf } = await import('../src/services/storage')
    const { resolveFfmpeg } = await import('../src/services/ffmpeg')
    ensureProjectDirs(projectId)
    const rel = relPathOf(projectId, 'source', `${id}-${Date.now()}.mp3`)
    const abs = absPathOf(rel)
    const r = spawnSync(resolveFfmpeg()!, ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-t', String(durSec), '-q:a', '4', abs], { encoding: 'utf8', timeout: 120000, windowsHide: true })
    if (r.status !== 0) throw new Error(`探针生成 BGM 失败: ${(r.stderr ?? '').slice(-200)}`)
    return abs
  }

  await runSections({ log, title: 'M31', checker, sections: SECTIONS, runners, cleanup: envCleanup })
}

void main()
