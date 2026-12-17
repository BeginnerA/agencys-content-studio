/**
 * 探针（轻松创作第三批：画质选择 / 逐镜参考绑定 / 跨轮参考合并）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m43.ts [--section=quality|binding|carry]
 *
 * 隔离策略：isolatedEnv('m43') 一次性临时目录（独立 studio.db + workspace），必须在任何 src import 前调用。
 * 模板目录只读拷贝进隔离区（preflight 的 templateHash 需要 easy-video 模板），prompts 走 junction 桥接。
 * 零网络、零付费：fetch 全阻断，只放行 seedEndpoints 的假 LLM 端点（/chat/completions）；
 * 媒体调用计数断言 =0（画质选择与绑定都不得起任何生成）。engine.startRun 全程 stub。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, REPO_ROOT, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup, tmp } = isolatedEnv('m43', { bridge: ['prompts'] })
cpSync(join(REPO_ROOT, 'workspace', 'templates'), join(tmp, 'workspace', 'templates'), { recursive: true })
process.env.PROBE_M43_KEY = 'probe-offline-secret-key-43c7'

const SECTIONS = ['quality', 'binding', 'carry'] as const

/** 3 镜 × 10 秒 = 30 秒（与此前同夹具，最小化漂移） */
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

const ALIYUN = { providerKey: 'aliyun_bailian_video', model: 'Wan3.0-I2V' }
/**
 * 有适配器但无平台背书档位的协议线（可灵独立线路：档位未经核实 → 只能靠实例显式声明）：
 * 单档 720p 用来测「声明即固定档」——候选集来自声明而不是真源全档。
 */
const UNBACKED = {
  providerKey: 'kling_video', model: 'kling-v2-master',
  extra: { creationCapabilities: { model: 'kling-v2-master', verified: true, modes: ['i2v', 't2v'], durations: [10], aspectRatios: ['9:16', '16:9', '1:1'], resolution: '720p' } },
}
/** ComfyUI 画质由工作流图自行决定（只认 WxH 像素串）：显式声明里带档位也不该被登记成候选 */
const PIXEL_FORM = {
  providerKey: 'comfyui_video', model: 'Wan2.2-I2V-A14B',
  extra: { creationCapabilities: { model: 'Wan2.2-I2V-A14B', verified: true, modes: ['i2v', 't2v'], durations: [10], aspectRatios: ['9:16', '16:9', '1:1'], resolution: '720p' } },
}

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-m43')
  const checker: Checker = makeChecker(log)
  const check = checker.check
  const originalFetch = globalThis.fetch

  let llmCalls = 0
  let mediaCalls = 0
  let llmReply = '{}'
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (!url.startsWith('http://localhost:0/offline')) { mediaCalls += 1; throw new Error('探针禁止外部网络') }
    if (!url.includes('/chat/completions')) { mediaCalls += 1; throw new Error('M43 写路径不得直接调媒体生成') }
    llmCalls += 1
    void init
    return Response.json({ choices: [{ message: { content: llmReply }, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 30, total_tokens: 50 } })
  }
  // engine.startRun 全程 stub：confirm 只落 run 行不真执行管线（断言零引擎语义改动；文件头承诺）
  const { engine } = await import('../src/pipeline/engine')
  engine.startRun = ((runId: number) => { void runId; return 'started' }) as typeof engine.startRun
  const errOf = async (fn: () => Promise<unknown>): Promise<Error | null> => {
    try { await fn(); return null } catch (err) { return err instanceof Error ? err : new Error(String(err)) }
  }
  const codeOf = async (fn: () => Promise<unknown>): Promise<string> => {
    const e = await errOf(fn)
    return e && typeof (e as { code?: unknown }).code === 'string' ? (e as unknown as { code: string }).code : e ? 'other' : 'none'
  }

  const mkProject = async (name: string): Promise<number> => {
    const { initDb, db } = await import('../src/db')
    const { projects } = await import('../src/db/schema')
    await initDb()
    const t = Date.now()
    return (await db.insert(projects).values({ name, genre: 'talking_head', templateKey: 'easy-video', status: 'draft', settings: '{}', tags: '[]', createdAt: t, updatedAt: t }).returning())[0]!.id
  }

  type VideoSeed = { providerKey: string; model: string; extra?: Record<string, unknown> }
  const seedEndpoints = async (video: VideoSeed = ALIYUN): Promise<void> => {
    const { initDb, db } = await import('../src/db')
    await initDb()
    const { apiConfigs } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    for (const kind of ['llm', 'audio', 'image', 'video'] as const) await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, kind))
    const t = Date.now()
    const insert = (v: Record<string, unknown>): Promise<unknown> => db.insert(apiConfigs).values({ name: String(v.name), providerKey: v.providerKey, serviceType: v.serviceType, apiKeyRef: 'env:PROBE_M43_KEY', baseUrl: 'http://localhost:0/offline', model: v.model, extra: JSON.stringify(v.extra ?? {}), pricing: String(v.pricing ?? '{}'), isActive: 1, isDefault: 1, priority: 0, createdAt: t, updatedAt: t } as never)
    await insert({ name: 'llm', providerKey: 'deepseek_llm', serviceType: 'llm', model: 'probe-llm', pricing: '{"tokens_in":2,"tokens_out":8}' })
    await insert({ name: 'audio', providerKey: 'openai_audio', serviceType: 'audio', model: 'probe-tts', extra: { voice: 'alloy' }, pricing: '{"char":0.1}' })
    await insert({ name: 'image', providerKey: 'openai_image', serviceType: 'image', model: 'probe-img', pricing: '{"image":0.1}' })
    await insert({ name: 'video', serviceType: 'video', pricing: '{"second":0.1}', ...video })
  }

  /** 旁路 LLM 直建「待确认」会话（与此前同口径） */
  const makeReadySession = async (mode: 'dynamic' | 'slideshow') => {
    const { db } = await import('../src/db')
    const { creationSessions } = await import('../src/db/schema')
    const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
    const { hashJson } = await import('../src/hash')
    const { preflightPlan } = await import('../src/services/creation-chat/preflight')
    const projectId = await mkProject(`probe-m43-${mode}-${Date.now()}`)
    const plan = creationPlanSchema.parse(makePlan(mode))
    const pf = await preflightPlan(projectId, plan)
    const t = Date.now()
    const [s] = await db.insert(creationSessions).values({
      projectId, requestKey: `m43ready${mode}${t}`, status: pf.ready ? 'ready' : 'draft', plan: JSON.stringify(plan),
      planRevision: 1, planHash: pf.execution ? hashJson({ plan, execution: pf.execution }) : null, preflight: JSON.stringify(pf), runHistory: '[]', createdAt: t, updatedAt: t,
    }).returning()
    return { projectId, sessionId: s!.id, plan, pf }
  }

  const sessRow = async (id: number) => {
    const { db } = await import('../src/db')
    const { creationSessions } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    return (await db.select().from(creationSessions).where(eq(creationSessions.id, id)))[0]!
  }
  /** 历史方案夹具：规划写侧（kind:'plan' 落方案）已退场，仍经仍在位的 resolveAttachmentRefs 编译参考后直写方案行。 */
  const adoptPlanRefs = async (sess: { projectId: number; sessionId: number; plan: unknown }, assetIds: number[]) => {
    const { db } = await import('../src/db')
    const { creationSessions } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const { resolveAttachmentRefs } = await import('../src/services/creation-chat/attachments')
    const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
    const { hashJson } = await import('../src/hash')
    const { preflightPlan } = await import('../src/services/creation-chat/preflight')
    const refs = await resolveAttachmentRefs(sess.sessionId, sess.projectId, assetIds)
    const nextPlan = { ...creationPlanSchema.parse(sess.plan), refs }
    const pf = await preflightPlan(sess.projectId, nextPlan)
    const cur = await sessRow(sess.sessionId)
    await db.update(creationSessions).set({
      plan: JSON.stringify(nextPlan), preflight: JSON.stringify(pf),
      planHash: hashJson({ plan: nextPlan, execution: pf.execution }), planRevision: cur.planRevision + 1,
    }).where(eq(creationSessions.id, sess.sessionId))
    return nextPlan
  }
  /** 独立 png 内容 → 独立 sha256（importFiles 按哈希去重，探针要的是彼此不同的资产） */
  const pngData = (n: number): Uint8Array => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n & 0xff, (n * 7) & 0xff, (n * 13) & 0xff, n & 0xff])
  /** creationDetail.session.plan 的服务端类型被 parseJson fallback 收窄，探针按方案视图重声明 */
  type RefView = { assetId: number; role: string; shotId?: string }
  const refsOf = (d: { session: { plan: unknown } }): RefView[] => (d.session.plan as { refs?: RefView[] } | null)?.refs ?? []

  const runners: Record<string, () => Promise<void>> = {
    // ============ quality：预检档位投影保留；easy 确认写侧退场（携档/默认档一律 410、零副作用） ============
    quality: async () => {
      const { db } = await import('../src/db')
      const { pipelineRuns } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { app } = await import('../src/app')
      const { confirmCreation } = await import('../src/services/creation-chat/execution')
      await seedEndpoints(ALIYUN)
      const dyn = await makeReadySession('dynamic')
      check(!!dyn.pf.ready && dyn.pf.resolutionOptions?.choices.join(',') === '480p,720p,1080p' && dyn.pf.resolutionOptions?.default === '720p', '真源表自动背书 → 全档透出且 default 与候选同为 canonical 档形')
      const slide = await makeReadySession('slideshow')
      check(slide.pf.resolutionOptions === null, 'slideshow 无视频步 → 无画质候选（不虚构档位）')

      // —— 历史 easy 会话确认入口已退场（批次②）：携带画质档亦不进入覆写逻辑，统一 410 easy_retired ——
      // 原「默认档冻结 720P / 选 1080p 覆写 recipe / 越界 2K 与 slideshow 带档拒绝 / 旧哈希 stale_plan 优先 / 像素通道 null」
      // 等确认写链案例随写侧切断退役；保留预检投影与路由严格 schema 断言，并以退场 410 + 零副作用钉住新口径。
      const before = await sessRow(dyn.sessionId)
      const defErr = await errOf(() => confirmCreation(dyn.sessionId, { planRevision: before.planRevision, planHash: before.planHash, idempotencyKey: 'm43q-def001', acceptUnpriced: false })) as (Error & { code?: string; status?: number }) | null
      check(defErr?.code === 'easy_retired' && defErr?.status === 410 && defErr.message.includes('轻松创作批准链已下线'), `历史 easy 会话默认档确认入口已下线：410 easy_retired（实得 ${String(defErr?.code)}/${String(defErr?.status)}）`)
      const resErr = await errOf(() => confirmCreation(dyn.sessionId, { planRevision: before.planRevision, planHash: before.planHash, idempotencyKey: 'm43q-1080-1', acceptUnpriced: false, resolution: '1080p' })) as (Error & { code?: string; status?: number }) | null
      check(resErr?.code === 'easy_retired' && resErr?.status === 410, '携带合法画质档确认同样 410 easy_retired（画质覆写随批准链退场）')
      const dynRuns = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, dyn.projectId))
      const after = await sessRow(dyn.sessionId)
      check(dynRuns.length === 0 && after.status === 'ready' && after.runId === null && after.planHash === before.planHash && after.planRevision === before.planRevision, '退场确认拒绝：不建 run、不改会话状态/哈希/版本')
      const strictRes = await app.request(`/api/v1/creation-sessions/${dyn.sessionId}/confirm`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ planRevision: before.planRevision, planHash: before.planHash, idempotencyKey: 'm43q-strict', acceptUnpriced: false, hacker: 1 }) })
      check(strictRes.status === 410 && String((await strictRes.json() as { error?: { code?: string } }).error?.code) === 'easy_retired', '历史 easy 确认路由入口统一 410 easy_retired（早于请求体校验，写侧已切）')
      const { confirmationSchema } = await import('../src/services/creation-chat/contract')
      check(!confirmationSchema.safeParse({ planRevision: before.planRevision, planHash: before.planHash, idempotencyKey: 'm43q-strict', acceptUnpriced: false, hacker: 1 }).success, '确认请求契约 .strict() 拒未知键（route 确认路径仍在用）')

      // —— 声明式单档：换无背书种子后新建会话（重播种改了 audio/image 行，旧会话必现 configuration_changed，故哈希链须自洽）——
      await seedEndpoints(UNBACKED)
      const fixed = await makeReadySession('dynamic')
      check(JSON.stringify(fixed.pf.resolutionOptions?.choices) === '["720p"]', `实例显式声明即固定档位：只透出声明档（不放开真源全档）（实得 ${JSON.stringify(fixed.pf.resolutionOptions ?? null)}；ready=${fixed.pf.ready}；issues=${JSON.stringify((fixed.pf.issues ?? []).map((i) => i.message))}）`)
      const fixedS = await sessRow(fixed.sessionId)
      const fixedErr = await errOf(() => confirmCreation(fixed.sessionId, { planRevision: fixedS.planRevision, planHash: fixedS.planHash, idempotencyKey: 'm43q-bad-2', acceptUnpriced: false, resolution: '1080p' })) as (Error & { code?: string; status?: number }) | null
      check(fixedErr?.code === 'easy_retired' && fixedErr?.status === 410, '声明式单档实例携其他档确认 → 410 easy_retired（档位越界拒绝随写侧退役）')
      check((await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, fixed.projectId))).length === 0, '声明式单档退场拒绝：零 run')

      // —— 只认像素尺寸的通道：档位声明不升格成候选（预检读侧仍活） ——
      await seedEndpoints(PIXEL_FORM)
      const pixel = await makeReadySession('dynamic')
      check(pixel.pf.ready && pixel.pf.resolutionOptions === null, `ComfyUI 按 WxH 消费画质 → 无档位候选可给（实得 ${JSON.stringify(pixel.pf.resolutionOptions ?? null)}）`)
      const pixelS = await sessRow(pixel.sessionId)
      const pixelErr = await errOf(() => confirmCreation(pixel.sessionId, { planRevision: pixelS.planRevision, planHash: pixelS.planHash, idempotencyKey: 'm43q-pixel-1', acceptUnpriced: false, resolution: '720p' })) as (Error & { code?: string; status?: number }) | null
      check(pixelErr?.code === 'easy_retired' && pixelErr?.status === 410 && (await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, pixel.projectId))).length === 0, '像素通道会话确认入口同样 410 easy_retired 且零 run')
    },

    // ============ binding：PATCH 双写 / revision bump / 守卫矩阵 / 再规划保留 / 读链矩阵 ============
    binding: async () => {
      const { db } = await import('../src/db')
      const { creationMessages, creationSessions, pipelineRuns } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { app } = await import('../src/app')
      const { addAttachment, resolveAttachmentRefs } = await import('../src/services/creation-chat/attachments')
      const { bindCreationRef } = await import('../src/services/creation-chat/ref-bind')
      const { confirmCreation } = await import('../src/services/creation-chat/execution')
      const { recipeFirstFrameId, recipeRefImageIds } = await import('../src/services/creation-chat/recipe')
      await seedEndpoints(ALIYUN)

      const s = await makeReadySession('dynamic')
      // 规划写侧（kind:'plan' 落方案）已随批次②退场：参考采纳改用仍在位的 resolveAttachmentRefs 编译后直写历史方案行。
      const att = await addAttachment(s.sessionId, { name: `m43-ref-${Date.now()}.png`, data: pngData(1) })
      check(att.kind === 'image' && att.role === 'style', '图片参考默认用途 style（登记零计费）')
      const adoptedPlan = await adoptPlanRefs(s, [att.assetId])
      const adoptedRow = await sessRow(s.sessionId)
      check((adoptedPlan.refs as unknown[]).length === 1 && adoptedRow.planRevision === 2, '附件经 resolveAttachmentRefs 编译采纳进 plan.refs（基线 revision=2）')
      const hashBefore = adoptedRow.planHash

      const llmBefore = llmCalls
      const detail = await bindCreationRef(s.sessionId, att.assetId, { shotId: 's2' })
      const row = await sessRow(s.sessionId)
      const boundPlan = JSON.parse(String(row.plan)) as { refs: Array<{ assetId: number; shotId?: string }> }
      const attMsg = (await db.select().from(creationMessages).where(eq(creationMessages.sessionId, s.sessionId))).find((m) => JSON.parse(String(m.payload)).kind === 'attachment')
      check(detail.session.planRevision === 3 && row.planRevision === 3 && row.planHash !== hashBefore, '绑定 → plan.refs 变化重算哈希并抬 revision（旧确认自然失效）')
      check(boundPlan.refs[0]?.shotId === 's2', '变更后方案 refs 带镜号（plan 真源已 patch）')
      check(JSON.parse(String(attMsg!.payload)).ref.shotId === 's2', 'payload 同步写（再规划编译的权威源与方案不分叉）')
      check(llmCalls === llmBefore, '绑定全程零 LLM（只重算预检与哈希）')

      // 编译链保留 shotId（写链断点修复）
      const compiled = await resolveAttachmentRefs(s.sessionId, s.projectId, [att.assetId])
      check(compiled[0]?.shotId === 's2', 'resolveAttachmentRefs 编译保留 shotId（此前丢弃导致绑定进不了方案）')

      // 确认入口已退场：旧哈希/新哈希一律 410 easy_retired，零 run；原「stale_plan 校验 / 绑定随 recipe 冻结」随写侧退役。
      check(await codeOf(() => confirmCreation(s.sessionId, { planRevision: 2, planHash: hashBefore as string, idempotencyKey: 'm43b-stale', acceptUnpriced: false })) === 'easy_retired', '绑定后旧哈希确认 → 410 easy_retired（批准链已下线）')
      check(await codeOf(() => confirmCreation(s.sessionId, { planRevision: row.planRevision, planHash: String(row.planHash), idempotencyKey: 'm43b-ok001', acceptUnpriced: false })) === 'easy_retired', '新哈希确认 → 同样 410 easy_retired（不落 run）')
      check((await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, s.projectId))).length === 0, '退场确认拒绝：该项目零 run 行')
      // ref_locked 仍活：会话已持历史 runId 时绑定被拒（直接置历史 run 夹具）
      const [histRun] = await db.insert(pipelineRuns).values({ projectId: s.projectId, templateKey: 'easy-video', chainKind: 'easy', status: 'completed', input: '{}', createdAt: Date.now(), updatedAt: Date.now() }).returning()
      await db.update(creationSessions).set({ runId: histRun!.id }).where(eq(creationSessions.id, s.sessionId))
      check(await codeOf(() => bindCreationRef(s.sessionId, att.assetId, { shotId: 's1' })) === 'ref_locked', 'run 已启动 → 409 ref_locked（参考随方案冻结，改绑定须重新创作）')

      // —— 守卫矩阵（各用未启动的新会话）——
      const g1 = await makeReadySession('dynamic')
      const a1 = await addAttachment(g1.sessionId, { name: `m43-ghost-${Date.now()}.png`, data: pngData(2) })
      check(await codeOf(() => bindCreationRef(g1.sessionId, a1.assetId, { shotId: 'ghost' })) === 'shot_not_found', '绑不存在镜头 → 422（ready 态按当前方案真源校验）')
      const g2 = await makeReadySession('dynamic')
      const [draftRow] = await db.insert(creationSessions).values({ projectId: g2.projectId, requestKey: `m43b-draft${Date.now()}`, status: 'draft', planRevision: 0, runHistory: '[]', createdAt: Date.now(), updatedAt: Date.now() }).returning()
      const a2 = await addAttachment(draftRow!.id, { name: `m43-noplan-${Date.now()}.png`, data: pngData(3) })
      check(await codeOf(() => bindCreationRef(draftRow!.id, a2.assetId, { shotId: 's1' })) === 'no_plan_to_bind', '方案未生成即绑镜 → 409（规划前只有「整片」）')
      const g3 = await makeReadySession('dynamic')
      const a3 = await addAttachment(g3.sessionId, { name: `m43-aud-${Date.now()}.mp3`, data: pngData(4) })
      check(await codeOf(() => bindCreationRef(g3.sessionId, a3.assetId, { shotId: 's1' })) === 'shot_bind_unsupported', '音频带镜号 → 422（读链只消费 image 的 shotId，不受理无意义绑定）')
      check(await codeOf(() => bindCreationRef(g3.sessionId, a3.assetId, { role: 'style' })) === 'bad_role', '音频改 style → 422（role ∈ VALID_ROLES[kind] 服务端权威）')
      check(await codeOf(() => bindCreationRef(g3.sessionId, a3.assetId, { shotId: null })) === 'none', '音频回整片级（null 删键）是合法幂等操作')
      const g4 = await makeReadySession('dynamic')
      const a4 = await addAttachment(g4.sessionId, { name: `m43-role-${Date.now()}.png`, data: pngData(5) })
      await adoptPlanRefs(g4, [a4.assetId])
      await bindCreationRef(g4.sessionId, a4.assetId, { shotId: 's2' })
      const noChange = await bindCreationRef(g4.sessionId, a4.assetId, { role: 'style' })
      check(noChange.session.planRevision === 3, '重复提交同值绑定 → 哈希与 revision 不再变化（同值写不空转抬版本）')
      const undone = await bindCreationRef(g4.sessionId, a4.assetId, { shotId: null })
      check(!('shotId' in (refsOf(undone)[0] ?? {})), 'shotId null → 回整片级（refSchema .strict() 拒 null 值，服务端删键）')
      const g5 = await makeReadySession('dynamic')
      await db.update(creationSessions).set({ status: 'planning' }).where(eq(creationSessions.id, g5.sessionId))
      const a5 = await addAttachment(g5.sessionId, { name: `m43-busy-${Date.now()}.png`, data: pngData(6) })
      check(await codeOf(() => bindCreationRef(g5.sessionId, a5.assetId, { role: 'subject' })) === 'busy', '规划中 → 409 busy（与 attachmentsLocked 同源状态门）')

      // —— 路由接线（PATCH 端点 + Zod 422 通道）——
      const patch = (sid: number, aid: number, data: unknown) => app.request(`/api/v1/creation-sessions/${sid}/attachments/${aid}/ref`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
      const g6 = await makeReadySession('dynamic')
      const a6 = await addAttachment(g6.sessionId, { name: `m43-api-${Date.now()}.png`, data: pngData(7) })
      await adoptPlanRefs(g6, [a6.assetId])
      const apiOk = await patch(g6.sessionId, a6.assetId, { role: 'first_frame', shotId: 's3' })
      const apiBody = await apiOk.json() as { session: { plan: { refs: Array<{ role: string; shotId?: string }> } } }
      check(apiOk.status === 200 && apiBody.session.plan.refs[0]?.role === 'first_frame' && apiBody.session.plan.refs[0]?.shotId === 's3', 'PATCH 端点接线：role+shotId 一次提交双写生效')
      check((await patch(g6.sessionId, a6.assetId, { hacker: 1 })).status === 422, '未知字段 → 422（.strict() 两端对齐）')
      check((await patch(g6.sessionId, a6.assetId, {})).status === 422, '空 PATCH 被拒（不提供变更即不动哈希）')
      check((await patch(g6.sessionId, 999999, { shotId: null })).status === 404, '未在本会话登记的资产 → 404（不瞎写）')
      check((await app.request(`/api/v1/creation-sessions/${g6.sessionId}/attachments/abc/ref`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{"shotId":null}' })).status === 400, 'assetId 非法 → 400 bad_id 类拒绝（不吞进行锁内查询）')

      // —— 规划写侧退场后无「再规划落方案」；保留 resolveAttachmentRefs 编译保留已绑 shotId/role 的读编译链断言 ——
      const a7 = await addAttachment(g6.sessionId, { name: `m43-two-${Date.now()}.png`, data: pngData(8) })
      const compiledTwo = await resolveAttachmentRefs(g6.sessionId, g6.projectId, [a6.assetId, a7.assetId])
      check(compiledTwo.length === 2 && compiledTwo[0]?.assetId === a6.assetId && compiledTwo[0]?.shotId === 's3' && compiledTwo[0]?.role === 'first_frame', 'resolveAttachmentRefs 编译保留旧图镜号绑定与用途（payload 权威源）')
      check(compiledTwo[1]?.assetId === a7.assetId && compiledTwo[1]?.shotId === undefined, '新附图默认整片级（不虚构绑定）')

      // —— 读链矩阵（recipe 消费：shot 级 > 整片级 > null）——
      const H = 'a'.repeat(64)
      const recipe = { refs: [
        { assetId: 1, kind: 'image', role: 'first_frame', hash: H, shotId: 's1' },
        { assetId: 2, kind: 'image', role: 'first_frame', hash: H },
        { assetId: 3, kind: 'image', role: 'style', hash: H },
        { assetId: 4, kind: 'image', role: 'style', hash: H, shotId: 's2' },
      ] } as never
      check(recipeFirstFrameId(recipe, 's1') === 1 && recipeFirstFrameId(recipe, 's2') === 2, '首帧参考：shot 级优先，未命中回落整片级')
      const noGlobal = { refs: [{ assetId: 1, kind: 'image', role: 'first_frame', hash: H, shotId: 's1' }] } as never
      check(recipeFirstFrameId(noGlobal, 's2') === null, '既无本镜级也无整片级 → null（不拿别的镜的首帧凑数）')
      check(recipeRefImageIds(recipe, 's2', ['style', 'subject']).join(',') === '3,4', '图片参考注入：整片级 + 本镜级并集，他镜绑定项排除')
      check(mediaCalls === 0, '绑定节全程零媒体调用（PATCH 双写与预检重算都不起生成）')
    },

    // ============ carry：跨轮合并落方案已退场；保留编译链与合并超限事前拒绝（不花 LLM 钱） ============
    carry: async () => {
      const { sendCreationMessage } = await import('../src/services/creation-chat/planning')
      const { addAttachment, resolveAttachmentRefs } = await import('../src/services/creation-chat/attachments')
      await seedEndpoints(ALIYUN)
      llmReply = JSON.stringify({ kind: 'plan', message: '分轮采纳参考', plan: makePlan('dynamic') })
      // 原「跨轮 refs 保位/追加/覆盖」依赖规划 kind:'plan' 持久化方案，随批准链退场；保留编译链断言。
      const s = await makeReadySession('dynamic')
      const a1 = await addAttachment(s.sessionId, { name: `m43-c1-${Date.now()}.png`, data: pngData(11) })
      const compiled = await resolveAttachmentRefs(s.sessionId, s.projectId, [a1.assetId])
      check(compiled.length === 1 && compiled[0]?.assetId === a1.assetId, '附件经 resolveAttachmentRefs 编译为方案参考（编译链仍活）')

      // —— 合并超上限：服务端权威拒绝且不花 LLM 钱（方案已含 12 参考 + 本轮第 13 张）——
      const big = await makeReadySession('dynamic')
      const ids: number[] = []
      for (let i = 0; i < 12; i++) ids.push((await addAttachment(big.sessionId, { name: `m43-full-${i}-${Date.now()}.png`, data: pngData(20 + i) })).assetId)
      await adoptPlanRefs(big, ids)
      const fullRow = await sessRow(big.sessionId)
      check(!!fullRow.plan && (JSON.parse(String(fullRow.plan)).refs as unknown[]).length === 12, '12 张整收编进方案（上限内正常）')
      const extra = await addAttachment(big.sessionId, { name: `m43-extra-${Date.now()}.png`, data: pngData(99) })
      const callsBefore = llmCalls
      const rejected = await sendCreationMessage(big.sessionId, { content: '再加第 13 张', requestKey: `m43c-13-${Date.now()}`, attachments: [extra.assetId] })
      check(llmCalls === callsBefore, '合并超限在调用 LLM 前拒绝（注定无效的轮次不先花钱）')
      check(rejected.session.status === 'draft' && String(rejected.session.error).includes('最多 12'), '第 13 张 → too_many_refs 明告（不静默截断丢参考）')
      check((JSON.parse(String((await sessRow(big.sessionId)).plan)).refs as unknown[]).length === 12, '被拒轮次旧方案与 refs 原样（零部分写入）')
      check(mediaCalls === 0, '跨轮合并节零媒体调用')
    },
  }

  await runSections({ log, title: 'M43', checker, sections: SECTIONS, runners, cleanup: () => { globalThis.fetch = originalFetch; envCleanup() } })
}
void main()
