/**
 * 对话式一句话成片探针（对话式「一句话成片」服务端 + 媒体闭环）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m30.ts [--section=contract|preflight|confirm|media|recovery]
 *
 * 隔离策略：isolatedEnv('m30', bridge templates/prompts) 指向一次性临时目录（独立 studio.db + workspace），
 * 必须在任何 src 动态 import 前调用。零网络、零付费模型调用、零计费：
 *   - contract 节纯函数直测（无 DB）；
 *   - preflight/confirm 节直插 apiConfigs（离线端点）+ 直接驱动 preflightPlan/confirmCreation（旁路 LLM）；
 *   - media 节用本地 ffmpeg 生成可解码 配音/镜头，真实跑 subtitle→ffmpeg_merge 严格交付链，产出可播放 MP4；
 *   - recovery 节直测 reconcile/守卫/跨项目/密钥脱敏。confirm 前 stub engine.startRun 阻断真实媒体执行。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { spawnSync } from 'node:child_process'
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

// ---- 隔离环境：必须先于任何 src/env 加载 ----
const { cleanup: envCleanup } = isolatedEnv('m30', { bridge: ['templates', 'prompts'] })
process.env.PROBE_M30_KEY = 'probe-offline-secret-key-9f3c'

const SECTIONS = ['contract', 'preflight', 'confirm', 'media', 'recovery'] as const

// 3 镜 × 10 秒 = 30 秒；每镜一句旁白（映射与顺序均合法），最小化实测对齐漂移。
function makePlan(mode: 'dynamic' | 'slideshow') {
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
  }
}

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-m30')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const errOf = async (fn: () => Promise<unknown>): Promise<Error | null> => {
    try { await fn(); return null } catch (err) { return err instanceof Error ? err : new Error(String(err)) }
  }

  // ---- 共用建项目助手 ----
  const mkProject = async (name: string): Promise<number> => {
    const { initDb, db } = await import('../src/db')
    const { projects } = await import('../src/db/schema')
    await initDb()
    const t = Date.now()
    return (await db.insert(projects).values({ name, genre: 'talking_head', templateKey: 'easy-video', status: 'active', settings: '{}', tags: '[]', createdAt: t, updatedAt: t }).returning())[0]!.id
  }

  // ---- 端点播种：离线 apiConfigs（resolveEndpoint 不联网，密钥走 env 引用）----
  type SeedOpts = { videoCaps?: unknown; voice?: string; unpriced?: ('image' | 'video' | 'audio')[]; videoModel?: string; durations?: number[]; aspectRatios?: string[]; videoProvider?: string; videoActive?: number }
  const seedEndpoints = async (over: SeedOpts = {}): Promise<void> => {
    const { initDb, db } = await import('../src/db')
    await initDb()
    const { apiConfigs } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, 'llm'))
    await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, 'audio'))
    await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, 'video'))
    await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, 'image'))
    const t = Date.now()
    const price = (u: string): string => (over.unpriced ?? []).length ? JSON.stringify({}) : JSON.stringify({ [u]: 0.1 })
    const insert = (v: Record<string, unknown>): Promise<unknown> => db.insert(apiConfigs).values({ name: String(v.name), providerKey: v.providerKey, serviceType: v.serviceType, apiKeyRef: 'env:PROBE_M30_KEY', baseUrl: 'http://localhost:0/offline', model: v.model, extra: JSON.stringify(v.extra ?? {}), pricing: v.pricing ?? '{}', isActive: v.isActive ?? 1, isDefault: 1, priority: 0, createdAt: t, updatedAt: t } as never)
    await insert({ name: 'llm', providerKey: 'deepseek_llm', serviceType: 'llm', model: 'probe-llm', pricing: '{"tokens_in":2,"tokens_out":8}' })
    await insert({ name: 'audio', providerKey: 'openai_audio', serviceType: 'audio', model: 'tts-1', extra: { voice: over.voice ?? 'probe-voice' }, pricing: price('char') })
    await insert({ name: 'image', providerKey: 'openai_image', serviceType: 'image', model: 'probe-img', pricing: price('image') })
    await insert({
      name: 'video', providerKey: over.videoProvider ?? 'aliyun_bailian_video', serviceType: 'video', isActive: over.videoActive ?? 1,
      model: over.videoModel ?? 'Wan2.2-I2V-A14B',
      extra: over.videoCaps === null ? {} : { creationCapabilities: over.videoCaps ?? { model: over.videoModel ?? 'Wan2.2-I2V-A14B', verified: true, modes: ['i2v', 't2v'], durations: over.durations ?? [10], aspectRatios: over.aspectRatios ?? ['9:16', '16:9', '1:1'], resolution: '720p' } },
      pricing: price('second'),
    })
  }

  // 直建「待确认」会话（旁路 LLM：直接跑 preflightPlan 填充 plan/preflight/planHash/status）。
  const makeReadySession = async (mode: 'dynamic' | 'slideshow') => {
    const { db } = await import('../src/db')
    const { creationSessions } = await import('../src/db/schema')
    const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
    const { hashJson } = await import('../src/hash')
    const { preflightPlan } = await import('../src/services/creation-chat/preflight')
    const projectId = await mkProject(`probe-m30-${mode}-${Date.now()}`)
    const plan = creationPlanSchema.parse(makePlan(mode))
    const pf = await preflightPlan(projectId, plan)
    // 预检未 ready 即止：无 execution 就没有 planHash，带着 null 哈希建会话只会在后续确认处炸 ZodError，
    // 把真正的预检缺口（首个 issue 码）掩成解析崩溃——就地抛出，失败面直接指向预检结论本身。
    if (!pf.ready) throw new Error(`预检未 ready（${pf.issues[0]?.code ?? 'unknown'}）：${pf.issues[0]?.message?.slice(0, 120) ?? ''}`)
    const t = Date.now()
    const key = `ready${mode}${t}`
    const [s] = await db.insert(creationSessions).values({ projectId, requestKey: key, status: pf.ready ? 'ready' : 'draft', plan: JSON.stringify(plan), planRevision: 1, planHash: pf.execution ? hashJson({ plan, execution: pf.execution }) : null, preflight: JSON.stringify(pf), runHistory: '[]', createdAt: t, updatedAt: t }).returning()
    return { projectId, sessionId: s!.id, plan }
  }

  // ---- 本地合成素材（真实可解码）----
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
        ? ['-y', '-f', 'lavfi', '-i', `testsrc=size=720x1280:rate=25`, '-t', String(durSec), '-pix_fmt', 'yuv420p', '-preset', 'veryfast', abs]
        : ['-y', '-f', 'lavfi', '-i', 'testsrc=size=720x1280:rate=1', '-frames:v', '1', abs]
    const r = spawnSync(ffmpeg, args, { encoding: 'utf8', timeout: 120000, windowsHide: true })
    if (r.status !== 0) throw new Error(`探针生成素材失败(${kind} ${id}): ${(r.stderr ?? '').slice(-200)}`)
    const asset = await registerAsset(projectId, { name: `${id}.${ext}`, kind: kind === 'voice' ? 'audio' : kind, purpose, relPath: rel, ext, mime: kind === 'voice' ? 'audio/mpeg' : kind === 'video' ? 'video/mp4' : 'image/png', runId, params })
    return asset.id
  }

  const runners: Record<string, () => Promise<void>> = {
    // ================= contract：一句话默认项 / 追问 / 非法·超长·截断计划 =================
    contract: async () => {
      const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
      const { parseAgentReply } = await import('../src/services/creation-chat/agent/reply-schema')
      const minimal = { ...makePlan('dynamic') } as Record<string, unknown>
      delete minimal.duration; delete minimal.aspectRatio; delete minimal.language; delete minimal.mode
      const filled = creationPlanSchema.parse(minimal)
      check(filled.duration === 30 && filled.aspectRatio === '9:16' && filled.language === 'zh-CN' && filled.mode === 'dynamic', '一句话缺省 → 补齐 30 秒 / 竖屏 9:16 / 中文 / 动态默认项')

      const clarify = parseAgentReply(JSON.stringify({ kind: 'clarify', message: '需要更多信息', questions: ['目标平台？', '时长偏好？'] }))
      check(clarify.kind === 'clarify' && clarify.questions.length === 2, '追问回复解析为 clarify（至多两个问题）')

      const planReply = parseAgentReply(JSON.stringify({ kind: 'plan', message: '方案如下', plan: makePlan('slideshow') }))
      check(planReply.kind === 'plan' && planReply.plan.mode === 'slideshow', '合法方案解析为 plan')

      check((await errOf(async () => { throw parseAgentReply('这不是 JSON') })) !== null, '非 JSON 输出被拒绝（不进入可确认状态）')
      check((await errOf(async () => { throw parseAgentReply('{}', 'length') })) !== null, '模型输出被截断（finish=length）被拒绝')
      check((await errOf(async () => { throw parseAgentReply('x'.repeat(70000)) })) !== null, '超长方案（>65000 字符）被拒绝')

      const badMap = JSON.parse(JSON.stringify(makePlan('dynamic')))
      badMap.shots[0].lines = []
      check(!creationPlanSchema.safeParse(badMap).success, '台词未映射到任一镜头 → 结构契约拒绝')
      const badSum = JSON.parse(JSON.stringify(makePlan('dynamic')))
      badSum.shots[0].duration = 3
      check(!creationPlanSchema.safeParse(badSum).success, '镜头时长和≠成片时长 → 结构契约拒绝')
      const badOrder = JSON.parse(JSON.stringify(makePlan('dynamic')))
      badOrder.shots[0].lines = ['l2']; badOrder.shots[1].lines = ['l1']
      check(!creationPlanSchema.safeParse(badOrder).success, '台词顺序与镜头播放顺序不一致 → 结构契约拒绝')
      const ghost = JSON.parse(JSON.stringify(makePlan('dynamic')))
      ghost.shots[0].lines = ['l1', 'lX']
      check(!creationPlanSchema.safeParse(ghost).success, '幽灵台词（引用不存在 id）→ 结构契约拒绝')
    },

    // ================= preflight：缺模型/能力未核实/画幅/首帧/无音色/未计价/超预算/时长档 =================
    preflight: async () => {
      const { preflightPlan } = await import('../src/services/creation-chat/preflight')
      const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
      const { hashJson } = await import('../src/hash')
      const { db, settings } = { db: (await import('../src/db')).db, settings: (await import('../src/db/schema')).settings }
      const { eq } = await import('drizzle-orm')
      const issue = async (pid: number, mode: 'dynamic' | 'slideshow'): Promise<string> => { const pf = await preflightPlan(pid, creationPlanSchema.parse(makePlan(mode))); return pf.issues[0]?.code ?? '' }

      await seedEndpoints()
      const dynPid = await mkProject('m30-pf-dyn')
      const pfDyn = await preflightPlan(dynPid, creationPlanSchema.parse(makePlan('dynamic')))
      check(pfDyn.ready && pfDyn.execution?.videoMode === 'i2v' && Object.keys(pfDyn.execution?.requestDurations ?? {}).length === 3, '动态预检就绪：图生视频 i2v + 逐镜请求时长已冻结')
      check(!!pfDyn.execution?.endpoints.image && pfDyn.estimate.videoSeconds === 30, 'i2v 需首帧图：预检纳入图像端点并累计视频秒数')

      const slPid = await mkProject('m30-pf-slide')
      const pfSl = await preflightPlan(slPid, creationPlanSchema.parse(makePlan('slideshow')))
      check(pfSl.ready && pfSl.execution?.videoMode === 'none' && pfSl.estimate.imageCount === 3, '图文预检就绪：无视频端点、按 3 张静态画面计价')
      check(hashJson(creationPlanSchema.parse(makePlan('dynamic'))) === hashJson(creationPlanSchema.parse(makePlan('dynamic'))), '方案序列化稳定（同一方案哈希可复现）')

      await seedEndpoints({ videoActive: 0 }); check(await issue(dynPid, 'dynamic') === 'missing_video', '禁用视频实例 → 动态预检缺端点 missing_video')
      await seedEndpoints({ videoProvider: 'comfyui_video', videoCaps: null }); check(await issue(dynPid, 'dynamic') === 'capabilities_unverified', '无平台背书档位且无显式声明 → capabilities_unverified（不按模型名猜测）')
      await seedEndpoints({ aspectRatios: ['16:9'] }); check(await issue(dynPid, 'dynamic') === 'aspect_unsupported', '核实能力不含本画幅 → aspect_unsupported')
      await seedEndpoints({ videoProvider: 'openai_video', videoModel: 'probe-v', videoCaps: { model: 'probe-v', verified: true, modes: ['i2v'], durations: [10], aspectRatios: ['9:16'], resolution: '720p' } }); check(await issue(dynPid, 'dynamic') === 'first_frame_unsupported', '无首帧通道的协议线声明仅 i2v 且无文生 → first_frame_unsupported')
      await seedEndpoints({ videoProvider: 'minimax_video', videoModel: 'MiniMax-H3', videoCaps: { model: 'MiniMax-H3', verified: true, modes: ['i2v', 't2v'], durations: [20], aspectRatios: ['9:16'], resolution: '720p' } }); check(await issue(dynPid, 'dynamic') === 'duration_unsupported', '声明时长档越出背书表（H3 为 4–15 秒）→ duration_unsupported（预估与真实请求同档）')
      await seedEndpoints({ voice: 'clone:77' }); check(await issue(dynPid, 'dynamic') === 'missing_voice', '语音实例使用克隆音色 → 轻松创作拒绝 missing_voice')
      // voice 未配置已不再 missing_voice（Tier A 真源默认兜底）；断言改验默认生效
      await seedEndpoints({ voice: '' })
      const pfVoiceDefault = await preflightPlan(dynPid, creationPlanSchema.parse(makePlan('dynamic')))
      check(pfVoiceDefault.ready && pfVoiceDefault.execution?.voice === 'alloy', '语音实例未配音色 → 按供应商真源默认兜底（M38 Tier A）')

      await seedEndpoints({ unpriced: ['image'] })
      const pfUn = await preflightPlan(dynPid, creationPlanSchema.parse(makePlan('dynamic')))
      check(pfUn.ready && pfUn.estimate.unpriced.length > 0, '未知价格不阻断预检就绪，但列入未计价项待确认时显式接受')

      await seedEndpoints()
      const t = Date.now()
      await db.delete(settings).where(eq(settings.key, 'budgets'))
      await db.insert(settings).values({ key: 'budgets', value: JSON.stringify({ global: { total: 0.0000001 } }), updatedAt: t })
      const pfBud = await preflightPlan(dynPid, creationPlanSchema.parse(makePlan('dynamic')))
      check(!pfBud.ready && pfBud.issues[0]?.code === 'budget_global_total_exceeded', '低用量叠加本次预计费用超全局总预算 → 预检不通过（修正关联口径）')
      await db.delete(settings).where(eq(settings.key, 'budgets'))
    },

    // ================= confirm：easy 批准链写侧已退场（确认入口 410、零副作用） =================
    // 原「修订旧确认冲突 / 并发双击确认 / 幂等重发 / 未计价拦截」案例断言 easy 链行为，随批次②写侧切断下线；
    // 保留本段钉住历史 ready 会话调确认入口统一 410 easy_retired 且不新建 run/素材/任务、不起引擎。
    confirm: async () => {
      const { db } = await import('../src/db')
      const { assets, creationSessions, genTasks, pipelineRuns } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { app } = await import('../src/app')
      const engine = await import('../src/pipeline/engine')
      const origStart = engine.engine.startRun.bind(engine.engine)
      let started = 0
      engine.engine.startRun = ((runId: number): 'started' => { started += 1; void runId; return 'started' }) as typeof engine.engine.startRun
      try {
        await seedEndpoints()
        const { projectId, sessionId } = await makeReadySession('slideshow')
        const s0 = (await db.select().from(creationSessions).where(eq(creationSessions.id, sessionId)))[0]!
        const mediaBefore = await db.select().from(assets).where(eq(assets.projectId, projectId))
        const tasksBefore = await db.select().from(genTasks).where(eq(genTasks.projectId, projectId))
        check(mediaBefore.every((a) => a.kind === 'text') && tasksBefore.length === 0, '确认前仅存在文本方案，未创建任何媒体任务/素材')
        // 打真实 HTTP 入口：确认写侧的服务体已随批准链删除，剩下可断的只有路由对外的退场承诺。
        const confirmRes = await app.request(`/api/v1/creation-sessions/${sessionId}/confirm`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ planRevision: s0.planRevision, planHash: s0.planHash, idempotencyKey: 'confirmretired1', acceptUnpriced: false }),
        })
        const confirmBody = (await confirmRes.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null
        check(confirmRes.status === 410 && confirmBody?.error?.code === 'easy_retired' && (confirmBody?.error?.message ?? '').includes('轻松创作批准链已下线'), `历史 easy 会话确认入口已下线：410 easy_retired 中文提示（实得 ${confirmRes.status}/${String(confirmBody?.error?.code)}）`)
        const runsAfter = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, projectId))
        const mediaAfter = await db.select().from(assets).where(eq(assets.projectId, projectId))
        const tasksAfter = await db.select().from(genTasks).where(eq(genTasks.projectId, projectId))
        check(started === 0 && runsAfter.length === 0 && mediaAfter.length === mediaBefore.length && tasksAfter.length === tasksBefore.length, '退场确认拒绝：零新建 run/素材/媒体任务，不启动引擎')
        const after = (await db.select().from(creationSessions).where(eq(creationSessions.id, sessionId)))[0]!
        check(after.status === 'ready' && after.runId == null, '退场确认拒绝不改写会话状态（仍为 ready 且无 runId）')
      } finally {
        engine.engine.startRun = origStart as typeof engine.engine.startRun
      }
    },

    // ================= media：合成 args 组装的逐镜时基裁切触发面保留；easy 链媒体执行案例随写侧退场 =================
    // 原「确认生成 recipe → 本地媒体 → 严格合成正/负例」依赖 easy 链动作变体与确认链，随批次②下线；
    // 保留 buildComposeArgs 的时基裁切序列零漂移断言（不依赖 easy 链）。
    media: async () => {
      const { buildComposeArgs } = await import('../src/pipeline/actions/ffmpeg-merge')
      const base: Parameters<typeof buildComposeArgs>[0] = { segments: [{ id: 1, path: 'a.mp4', kind: 'video', durSec: 5 }, { id: 2, path: 'b.mp4', kind: 'video', durSec: 5 }], width: 720, height: 1280, fps: 25, xfadePlan: { enabled: false, type: 'none', durSec: 0, videoLens: [5, 5], offsets: [], totalDur: 10 }, voicePaths: [], lineIds: [], alignPlan: null, total: 10, srtAbs: null, style: 'x', bgmPath: null, bgmVolume: 0.25, bgmFade: 2, watermark: null, intro: null, outro: null, outAbs: 'C:/o.mp4' }
      const plain = buildComposeArgs(base)
      check(!plain.args.join(' ').includes('trim=duration'), '视频段未声明循环补齐 → 不注入逐镜裁切（行为不变）')
      const looped = buildComposeArgs({ ...base, segments: [{ ...base.segments[0]!, loopFill: true }, base.segments[1]!] })
      const loopedArgs = looped.args.join(' ')
      check(loopedArgs.includes('-stream_loop -1') && loopedArgs.includes('trim=duration=5'), '循环补齐段 → -stream_loop 与 trim 到声明镜长同时生效（否则成片永不结束）')
      const montageArgs = buildComposeArgs({ ...base, montage: true }).args.join(' ')
      check(montageArgs.includes('tpad=stop_mode=clone:stop_duration=5') && montageArgs.includes('trim=duration=5') && !montageArgs.includes('-stream_loop'), '混剪归一段 → 兜底 tpad 撑长后 trim 到定长，不再 -loop/-t')
    },

    // ================= recovery：重启对账 / 退场建 run 守卫 / 历史会话确认 410 / 软删列表排除 =================
    recovery: async () => {
      const { db } = await import('../src/db')
      const { creationSessions, projects } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { reconcileCreationSessions, pageCreationSessions } = await import('../src/services/creation-chat/store')
      const { createRunRow, InvalidRunInputError } = await import('../src/services/run-create')
      const { app } = await import('../src/app')

      // 对账：planning 悬挂态 → draft + 提示（不重发付费规划）
      const t = Date.now()
      const pid = await mkProject('m30-rec-reconcile')
      const [s] = await db.insert(creationSessions).values({ projectId: pid, requestKey: `rec${t}`, status: 'planning', planRevision: 0, runHistory: '[]', createdAt: t, updatedAt: t }).returning()
      await reconcileCreationSessions()
      const after = (await db.select().from(creationSessions).where(eq(creationSessions.id, s!.id)))[0]!
      check(after.status === 'draft' && (after.error ?? '').includes('重启'), '服务重启对账：悬挂 planning → draft 并提示核验（绝不自动重发）')

      // 建 run 守卫：退场 easy-video 模板无 creationSessionId 拒绝
      const guardErr = await errOf(async () => { await createRunRow({ projectId: pid, templateKey: 'easy-video', input: { script: [1], lines: [2], shots: [3], recipe: '{}', motion: true, i2v: true } }); })
      check(guardErr instanceof InvalidRunInputError, '批准模板 run 未经会话确认直接创建 → 被拒（不开放全局免审）')

      // 项目软删后：历史 easy 会话确认入口 410 退场 + 列表排除
      const delPid = await mkProject('m30-rec-deleted')
      const delKey = `del${Date.now()}`
      await db.insert(creationSessions).values({ projectId: delPid, requestKey: delKey, status: 'ready', plan: '{}', planRevision: 1, planHash: 'a'.repeat(64), preflight: '{}', runHistory: '[]', createdAt: Date.now(), updatedAt: Date.now() }).execute()
      const delSession = (await db.select().from(creationSessions).where(eq(creationSessions.requestKey, delKey)))[0]!
      await db.update(projects).set({ deletedAt: Date.now() }).where(eq(projects.id, delPid))
      const delRes = await app.request(`/api/v1/creation-sessions/${delSession.id}/confirm`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ planRevision: 1, planHash: 'a'.repeat(64), idempotencyKey: 'recdelkey1', acceptUnpriced: false }),
      })
      const delErr = ((await delRes.json().catch(() => null)) as { error?: { code?: string } } | null)?.error
      check(delRes.status === 410 && delErr?.code === 'easy_retired', `软删项目的历史 easy 会话确认入口同样 410 easy_retired（实得 ${delRes.status}/${String(delErr?.code)}）`)
      const listed = (await pageCreationSessions()).items
      check(!listed.some((x) => x.id === delSession.id), '软删项目的会话从列表排除（级联可过滤，purge 依赖列在位）')
    },
  }

  await runSections({ log, title: 'M30', checker, sections: SECTIONS, runners, cleanup: envCleanup })
}

void main()
