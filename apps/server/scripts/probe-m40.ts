/**
 * 轻松创作批准链退场探针（旧会话的确认入口拒绝、影子草稿项目可见性、删会话级联、专业默认模板解析）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m40.ts [--section=meta|contract|draft|confirm|delete]
 *
 * 隔离策略：isolatedEnv('m40', bridge templates/prompts) 一次性临时目录（独立 studio.db + workspace），
 * 必须在任何 src 动态 import 前调用。零网络、零付费模型调用：
 *   - meta/contract 节纯函数直测（无 DB）：meta 只解析项目专业默认模板，contract 只钉回复解析律的容错边界；
 *   - draft 节直插 draft 项目 + 会话，走 app.request 内存 HTTP 核验「不进项目列表」；
 *   - confirm 节直插离线 apiConfigs + 待确认会话（旁路 LLM），stub engine.startRun 阻断真实媒体执行，
 *     确认改打真实 HTTP 入口（POST /creation-sessions/:id/confirm）断退场拒绝与零副作用；
 *     待确认会话的前置（预检就绪 + 计划哈希入库）逐次显式断言，不就绪时判红一条并结束本节，
 *     避免确认调用抛错把本节其余断言一起吞掉。
 *   - delete 节走 app.request 内存 HTTP 删会话，核验「未立项连影子项目一并清除 / 已立项只删记录 / 在途拒绝」。
 *
 * 已随批准链退场、本节不再覆盖的行为：多轮规划回复（智能填写落库、退场提示回写、clarify 不动立项值）——
 * 那段写侧服务体已整模块删除，运行时没有任何入口能触发它，继续断言只会断到不可达体。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元（保 parseProbeOutput 精确）。
 */
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup, tmp } = isolatedEnv('m40', { bridge: ['templates', 'prompts'] })
// 曲库候选只认项目内音频资产与 MONTAGE_BGM_DIR；把后者固定到隔离空目录，让预检通过/拒绝只由夹具决定。
process.env.MONTAGE_BGM_DIR = join(tmp, 'bgm-library')
mkdirSync(process.env.MONTAGE_BGM_DIR, { recursive: true })
process.env.PROBE_M40_KEY = 'probe-offline-secret-key-40a1'

const SECTIONS = ['meta', 'contract', 'draft', 'confirm', 'delete'] as const

/** 3 镜 × 10 秒 = 30 秒（与 m30 同构，最小合法方案） */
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
  const log = createLogger('probe-m40')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const errOf = async (fn: () => Promise<unknown>): Promise<Error | null> => {
    try { await fn(); return null } catch (err) { return err instanceof Error ? err : new Error(String(err)) }
  }
  const codeOf = async (fn: () => Promise<unknown>): Promise<string> => {
    const e = await errOf(fn)
    const code = (e as (Error & { code?: unknown }) | null)?.code
    return typeof code === 'string' ? code : e ? 'other' : 'none'
  }

  // ---- 立项建议（LLM 侧形状：与 plan 同级的 project 对象）----
  const suggestion = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    name: '咖啡冲煮风味指南', genre: 'talking_head', templateKey: 'mengbao-episode',
    tags: ['咖啡', '科普', '冲煮'], brief: '三段讲清咖啡风味来源的 30 秒短视频', ...over,
  })

  const runners: Record<string, () => Promise<void>> = {
    // ================= meta：项目专业默认模板按载体解析（纯函数，零 DB） =================
    meta: async () => {
      const { resolveDefaultTemplateKey } = await import('../src/services/creation-chat/project-meta')
      const { isCreationTemplate } = await import('../src/services/creation-chat/recipe')
      const { templateFileOf } = await import('../src/pipeline/loader')
      const pick = (genre: string) => resolveDefaultTemplateKey(genre)
      check(pick('note') === 'note-clip' && pick('article') === 'article-clip' && pick('talking_head') === 'talking-clip' && pick('drama_short') === 'mengbao-episode',
        '载体 → 专业默认模板按映射逐条命中（图文/长文/口播/短剧各取自己的产出模板）')
      check(['note', 'article', 'talking_head', 'drama_short', 'other', 'unknown_genre_x'].every((g) => templateFileOf(pick(g)) != null && !isCreationTemplate(pick(g))),
        '每个载体的解析结果都是文件存在且非批准链的专业模板（陌生载体走兜底链，不留空模板位）')
      check(pick('unknown_genre_x') === pick('other') && pick('other') === 'talking-clip', '映射未命中与 other 同走兜底专业模板（影子项目立项即取此值）')
      check(pick('') !== '' && !isCreationTemplate(pick('')), '空载体也不落到空串或批准链模板（列表首个非批准链模板兜底）')
    },

    // ================= contract：三形回复解析律对历史立项位的容错边界 =================
    // 立项建议的派生/归一/写侧随批准链退场，模型回复里的 project 位只剩「不校验的容错位」，
    // 因此这里只钉两条边界：附了这个位不能把已花钱的方案判死，方案自身的结构契约不能因此松掉。
    contract: async () => {
      const { parseAgentReply } = await import('../src/services/creation-chat/agent/reply-schema')
      const plan = makePlan('dynamic')
      const withMeta = parseAgentReply(JSON.stringify({ kind: 'plan', message: '方案来了', project: suggestion(), plan }))
      check(withMeta.kind === 'plan' && (withMeta as { project?: { name?: string } }).project?.name === '咖啡冲煮风味指南', '模型凭旧习惯附 project 建议 → 整份方案照旧解析成功（容错位不判非法）')
      const noMeta = parseAgentReply(JSON.stringify({ kind: 'plan', message: '方案来了', plan }))
      check(noMeta.kind === 'plan' && (noMeta as { project?: unknown }).project === undefined, '回复不含 project → 同样解析成功（该位可选，不要求模型产出）')
      const sloppy = parseAgentReply(JSON.stringify({ kind: 'plan', message: '方案来了', project: { name: 'z'.repeat(300), genre: 'story_time', extraKey: 1, tags: 'x' }, plan }))
      check(sloppy.kind === 'plan', 'project 建议越界/含未知键 → 整份已付费方案不致命（立项建议已无读侧，不为它作废方案）')
      const nested = await codeOf(async () => parseAgentReply(JSON.stringify({ kind: 'plan', message: 'm', plan: { ...plan, project: suggestion() } })))
      check(nested === 'invalid_plan', 'project 误写进 plan 内部 → 仍按方案结构契约拒绝（容错位只在外层，不静默接受错位）')
    },

    // ================= draft：未立项项目不进项目列表（HTTP 面） =================
    draft: async () => {
      const { db, initDb } = await import('../src/db')
      const { creationSessions, projects } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { app } = await import('../src/app')
      const { creationDetail } = await import('../src/services/creation-chat/store')
      await initDb()
      const t = Date.now()
      const [draft] = await db.insert(projects).values({ name: '做一条咖啡科普', genre: 'other', templateKey: 'easy-video', status: 'draft', brief: '做一条 30 秒的咖啡科普', tags: JSON.stringify(['轻松创作']), createdAt: t, updatedAt: t }).returning()
      const [kept] = await db.insert(projects).values({ name: '既有正式项目', genre: 'drama_short', templateKey: 'mengbao-episode', status: 'active', tags: '[]', createdAt: t, updatedAt: t }).returning()
      const key = `m40draft${t}`
      await db.insert(creationSessions).values({ projectId: draft!.id, requestKey: key, status: 'ready', plan: JSON.stringify(makePlan('dynamic')), planRevision: 1, planHash: 'b'.repeat(64), preflight: '{}', runHistory: '[]', createdAt: t, updatedAt: t })
      const [session] = await db.select().from(creationSessions).where(eq(creationSessions.requestKey, key))

      const listRes = await app.request('/api/v1/projects')
      const listBody = (await listRes.json()) as { items: Array<{ id: number }> }
      check(listRes.status === 200 && !listBody.items.some((x) => x.id === draft!.id) && listBody.items.some((x) => x.id === kept!.id), 'GET /projects：draft 不出列表、active 正常在列')
      const draftQ = (await (await app.request('/api/v1/projects?status=draft')).json()) as { items: Array<{ id: number }> }
      check(!draftQ.items.some((x) => x.id === draft!.id), '?status=draft 也不暴露影子草稿（只开放 active|archived）')
      const archivedQ = (await (await app.request('/api/v1/projects?status=archived')).json()) as { items: Array<{ id: number }> }
      check(!archivedQ.items.some((x) => x.id === draft!.id), '已归档列表同样不含草稿（不会换个 Tab 冒出来）')
      const detailRes = await app.request(`/api/v1/projects/${draft!.id}`)
      check(detailRes.status === 200, '直连项目详情仍可访问（草稿只是不进列表，不是权限隐藏）')
      const view = await creationDetail(session!.id)
      check(view.session.project?.isDraft === true && view.session.project?.id === draft!.id, '会话详情透出立项预览：isDraft=true + 当前 5 项值')
      check(Array.isArray(view.session.project?.tags) && view.session.project?.tags[0] === '轻松创作', '预览标签为数组（前端可直接编辑）')
      await db.delete(projects).where(eq(projects.id, kept!.id))
    },

    // ================= confirm：确认入口已退场（历史 ready 会话统一 410 easy_retired、零副作用） =================
    // 批准链的确认写侧服务体已随退场删除，但 HTTP 入口仍在线并统一回退场拒绝。本节改打真实入口
    // POST /api/v1/creation-sessions/:id/confirm，断 410 + easy_retired + 中文提示整句，并断零副作用
    // （项目不转正、覆盖值不落库、引擎不起、消息表不写、会话状态与 runId 不变）。
    // 退场闸插在编号与会话校验之后：不存在会话仍 404、非法 JSON 仍 400、超长请求体仍 422，
    // 三条顺序断言说明 410 没有把入口自身的请求契约一起吞掉。
    // 原「确认才转正立项 / 覆盖值入库 / 并发幂等 / 非法覆盖回落」等批准链成功案例随写侧退役，本节不再覆盖；
    // 「立项建议归一幂等」那条纯函数断言也随归一函数本身一并删除——运行时已没有任何入口能调用它。
    confirm: async () => {
      const { db, initDb } = await import('../src/db')
      const { apiConfigs, creationMessages, creationSessions, projects } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { app } = await import('../src/app')
      const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
      const { hashJson } = await import('../src/hash')
      const { preflightPlan } = await import('../src/services/creation-chat/preflight')
      const engine = await import('../src/pipeline/engine')
      const origStart = engine.engine.startRun.bind(engine.engine)
      let started = 0
      engine.engine.startRun = ((runId: number): 'started' => { started += 1; void runId; return 'started' }) as typeof engine.engine.startRun
      try {
        await initDb()
        for (const st of ['llm', 'audio', 'image', 'video']) await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, st))
        const t0 = Date.now()
        const insertCfg = (v: Record<string, unknown>): Promise<unknown> => db.insert(apiConfigs).values({ name: String(v.name), providerKey: v.providerKey, serviceType: v.serviceType, apiKeyRef: 'env:PROBE_M40_KEY', baseUrl: 'http://localhost:0/offline', model: v.model, extra: JSON.stringify(v.extra ?? {}), pricing: v.pricing ?? '{}', isActive: 1, isDefault: 1, priority: 0, createdAt: t0, updatedAt: t0 } as never)
        await insertCfg({ name: 'llm', providerKey: 'deepseek_llm', serviceType: 'llm', model: 'probe-llm', pricing: '{"tokens_in":2,"tokens_out":8}' })
        await insertCfg({ name: 'audio', providerKey: 'openai_audio', serviceType: 'audio', model: 'probe-tts', extra: { voice: 'probe-voice' }, pricing: '{"char":0.1}' })
        await insertCfg({ name: 'image', providerKey: 'openai_image', serviceType: 'image', model: 'probe-img', pricing: '{"image":0.1}' })
        await insertCfg({ name: 'video', providerKey: 'minimax_video', serviceType: 'video', model: 'MiniMax-H3', pricing: '{"second":0.1}' })

        // 直建「待确认」会话（项目为 draft 影子态，旁路 LLM）
        // 前置不就绪时判红一条并返回 null，调用方据此早退，避免后续退场断言在无夹具的会话上空转。
        const makeReadyDraftSession = async (meta: { name: string; genre: string; tags: string[] }): Promise<{ projectId: number; sessionId: number; planRevision: number; planHash: string } | null> => {
          const t = Date.now()
          const [p] = await db.insert(projects).values({ name: meta.name, genre: meta.genre, templateKey: 'easy-video', status: 'draft', brief: '规划阶段写入的简介', tags: JSON.stringify(meta.tags), createdAt: t, updatedAt: t }).returning()
          const plan = creationPlanSchema.parse(makePlan('slideshow'))
          const pf = p ? await preflightPlan(p.id, plan) : null
          const key = `m40cfm${t}${Math.random().toString(36).slice(2, 6)}`
          if (p && pf) await db.insert(creationSessions).values({ projectId: p.id, requestKey: key, status: pf.ready ? 'ready' : 'draft', plan: JSON.stringify(plan), planRevision: 1, planHash: pf.execution ? hashJson({ plan, execution: pf.execution }) : null, preflight: JSON.stringify(pf), runHistory: '[]', createdAt: t, updatedAt: t })
          const [s] = p && pf ? await db.select().from(creationSessions).where(eq(creationSessions.requestKey, key)) : []
          const ready = !!p && !!pf && pf.ready === true && !!s && typeof s.planHash === 'string' && s.planHash.length > 0
          check(ready, `待确认会话前置就绪（影子项目 ${p?.id ?? '未建行'} / 预检 ready=${String(pf?.ready)} / 会话状态 ${s?.status ?? '未建行'} / 计划哈希 ${s?.planHash ? '已生成' : '缺失'}）`)
          if (!ready) return null
          return { projectId: p!.id, sessionId: s!.id, planRevision: s!.planRevision, planHash: s!.planHash! }
        }

        const confirmPost = async (sessionId: number, bodyText: string): Promise<{ status: number; code?: string; message?: string }> => {
          const res = await app.request(`/api/v1/creation-sessions/${sessionId}/confirm`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: bodyText })
          const payload = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } }
          return { status: res.status, code: payload.error?.code, message: payload.error?.message }
        }
        const a = await makeReadyDraftSession({ name: '咖啡冲煮三分钟', genre: 'talking_head', tags: ['轻松创作', '口播'] })
        if (!a) return
        const blocked = await confirmPost(a.sessionId, JSON.stringify({ planRevision: a.planRevision, planHash: a.planHash, idempotencyKey: 'm40confirmA1', acceptUnpriced: false, project: { name: '我的咖啡课', genre: 'note', tags: ['咖啡', '教学'], templateKey: 'mengbao-episode', brief: '用户手改简介' } }))
        check(blocked.status === 410 && blocked.code === 'easy_retired' && String(blocked.message).includes('轻松创作批准链已下线'), `历史 ready 会话的确认入口回 410 easy_retired 中文提示（实得 ${blocked.status}/${String(blocked.code)}）`)
        const [pa] = await db.select().from(projects).where(eq(projects.id, a.projectId))
        check(pa!.status === 'draft' && pa!.name === '咖啡冲煮三分钟' && pa!.templateKey === 'easy-video' && JSON.parse(pa!.tags).join(',') === '轻松创作,口播', '退场确认拒绝：项目不转正、覆盖值不落库（保持草稿占位值）')
        check(started === 0, '退场确认拒绝：不启动引擎')
        const listed = (await (await app.request('/api/v1/projects')).json()) as { items: Array<{ id: number }> }
        check(!listed.items.some((x) => x.id === a.projectId), '项目仍不可见于项目列表（未立项）')
        const msgsA = await db.select().from(creationMessages).where(eq(creationMessages.sessionId, a.sessionId))
        check(msgsA.length === 0, '退场确认拒绝不写入任何对话消息')
        const [sa] = await db.select().from(creationSessions).where(eq(creationSessions.id, a.sessionId))
        check(sa!.status === 'ready' && sa!.runId == null, '退场确认拒绝不改写会话状态（仍 ready 且无 runId）')

        // 退场闸排在编号与会话校验之后：不存在会话仍 404、非法 JSON 仍 400、超长请求体仍 422，410 没有把入口自身的请求契约一起吞掉
        const missing = await confirmPost(9999999, '{}')
        check(missing.status === 404 && missing.code === 'not_found', `不存在的会话仍先回 404 not_found（实得 ${missing.status}/${String(missing.code)}）`)
        const badJson = await confirmPost(a.sessionId, 'not-a-json')
        check(badJson.status === 400 && badJson.code === 'bad_json', `非法 JSON 请求体仍先回 400 bad_json（实得 ${badJson.status}/${String(badJson.code)}）`)
        const oversize = await confirmPost(a.sessionId, JSON.stringify({ blob: 'x'.repeat(17000) }))
        check(oversize.status === 422 && oversize.code === 'too_large', `超长请求体仍先回 422 too_large（实得 ${oversize.status}/${String(oversize.code)}）`)
        const [sa2] = await db.select().from(creationSessions).where(eq(creationSessions.id, a.sessionId))
        check(sa2!.status === 'ready' && sa2!.runId == null && started === 0, '三条校验拒绝同样零副作用（会话仍 ready、无 runId、引擎未起）')
      } finally {
        engine.engine.startRun = origStart as typeof engine.engine.startRun
      }
    },

    // ================= delete：删会话（未立项连影子项目一并清除 / 已立项只删记录 / 在途拒绝） =================
    delete: async () => {
      const { db, initDb } = await import('../src/db')
      const { assets, creationMessages, creationSessions, pipelineRuns, projects } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { app } = await import('../src/app')
      const { ensureProjectDirs, projectAbsDir, writeTextAsset } = await import('../src/services/storage')
      const { pageCreationSessions } = await import('../src/services/creation-chat/store')
      const t = Date.now()
      const one = async <T,>(rows: Promise<T[]>): Promise<T | undefined> => (await rows)[0]
      const mkProj = async (status: 'draft' | 'active', name: string): Promise<number> => {
        const at = Date.now()
        const [p] = await db.insert(projects).values({ name, genre: 'other', templateKey: 'easy-video', status, brief: name, tags: JSON.stringify(['轻松创作']), settings: JSON.stringify({ _caller: 'probe-m40' }), createdAt: at, updatedAt: at }).returning()
        return p!.id
      }
      const mkSession = async (projectId: number, over: Record<string, unknown>): Promise<number> => {
        const at = Date.now()
        const key = `m40del${at}${Math.random().toString(36).slice(2, 8)}`
        await db.insert(creationSessions).values({ projectId, requestKey: key, status: 'draft', runHistory: '[]', createdAt: at, updatedAt: at, ...over })
        const [s] = await db.select().from(creationSessions).where(eq(creationSessions.requestKey, key))
        return s!.id
      }
      const mkRun = async (projectId: number, status: string): Promise<number> => {
        const at = Date.now()
        const [r] = await db.insert(pipelineRuns).values({ chainKind: 'easy', projectId, templateKey: 'easy-video', status, input: '{}', templateSnapshot: '{}', createdAt: at, updatedAt: at } as never).returning()
        return r!.id
      }
      const del = async (sessionId: number): Promise<{ status: number; body: Record<string, unknown> }> => {
        const res = await app.request(`/api/v1/creation-sessions/${sessionId}`, { method: 'DELETE', headers: { 'X-Caller-Id': 'probe-m40' } })
        return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> }
      }
      await initDb()

      // ① 未立项：会话 + 参考素材 + 影子项目一并清除（含磁盘目录）
      const p1 = await mkProj('draft', '聊了一半放弃的创作')
      const s1 = await mkSession(p1, { status: 'draft' })
      await db.insert(creationMessages).values([
        { sessionId: s1, role: 'user', content: '帮我做条视频', payload: null, createdAt: t },
        { sessionId: s1, role: 'assistant', content: '先确认一下时长', payload: null, createdAt: t },
      ])
      await writeTextAsset(p1, { name: '参考图.png', content: 'probe', purpose: 'reference' })
      ensureProjectDirs(p1)
      check(!!await one(db.select({ id: assets.id }).from(assets).where(eq(assets.projectId, p1))), 'delete 节备好了影子项目的参考素材行')
      const r1 = await del(s1)
      check(r1.status === 200 && r1.body.mode === 'draft_purged', '未立项会话删除 → 200 且 mode=draft_purged（连带回收影子项目）')
      check(!await one(db.select({ id: projects.id }).from(projects).where(eq(projects.id, p1))), '影子项目行已物理清除（库里不再积不可见行）')
      check(!await one(db.select({ id: creationSessions.id }).from(creationSessions).where(eq(creationSessions.id, s1))), '会话行已删除')
      check((await db.select({ id: creationMessages.id }).from(creationMessages).where(eq(creationMessages.sessionId, s1))).length === 0, '会话消息一并级联删除')
      check((await db.select({ id: assets.id }).from(assets).where(eq(assets.projectId, p1))).length === 0, '影子项目的参考素材记录一并清除')
      check(!existsSync(projectAbsDir(p1)), '影子项目磁盘目录已回收')
      check(!(await pageCreationSessions()).items.some((x) => x.id === s1), '删除后会话从轻松创作列表消失')

      // ② 已立项（项目 active + run 已完成）：只删会话记录，项目与产物保留
      const p2 = await mkProj('active', '用户已立项的作品')
      const s2 = await mkSession(p2, { status: 'started', runId: await mkRun(p2, 'completed') })
      await db.insert(creationMessages).values({ sessionId: s2, role: 'user', content: '已完成制作的会话', payload: null, createdAt: t })
      const r2 = await del(s2)
      check(r2.status === 200 && r2.body.mode === 'session_only', '已立项会话删除 → 200 且 mode=session_only（不越权删项目）')
      const kept = await one(db.select({ id: projects.id, name: projects.name, status: projects.status }).from(projects).where(eq(projects.id, p2)))
      check(!!kept && kept.name === '用户已立项的作品' && kept.status === 'active', '已立项项目与其名称原样保留（用户资产不被会话删除波及）')
      check(!!await one(db.select({ id: pipelineRuns.id }).from(pipelineRuns).where(eq(pipelineRuns.projectId, p2))), '立项后的 run 与产物记录保留')
      check(typeof r2.body.reason === 'string' && (r2.body.reason as string).includes('项目页'), '保留项目的原因随响应明告（不静默）')
      check(!!await one(db.select({ id: creationMessages.id }).from(creationMessages).where(eq(creationMessages.sessionId, s2))) === false, '已立项路径仅删本会话消息，不牵连其他')

      // ③ 在途保护：planning / run 运行中 → 拒绝删除
      const p3 = await mkProj('draft', '正在规划的会话')
      const s3 = await mkSession(p3, { status: 'planning' })
      const r3 = await del(s3)
      check(r3.status === 409 && (r3.body.error as Record<string, unknown>)?.code === 'session_busy', '规划中会话拒绝删除（session_busy），不打断在途规划')
      const p4 = await mkProj('active', '正在制作的会话')
      const s4 = await mkSession(p4, { status: 'started', runId: await mkRun(p4, 'running') })
      const r4 = await del(s4)
      check(r4.status === 409 && (r4.body.error as Record<string, unknown>)?.code === 'run_active', 'run 仍在跑时拒绝删除（先取消再删）')
      check(!!await one(db.select({ id: creationSessions.id }).from(creationSessions).where(eq(creationSessions.id, s4))), '被拒的删除不留副作用（会话行仍在）')

      // ④ 防御分支：draft 影子上竟挂着 run → 不冒险删项目
      const p5 = await mkProj('draft', '异常：草稿项目已有 run')
      await mkRun(p5, 'completed')
      const s5 = await mkSession(p5, { status: 'ready' })
      const r5 = await del(s5)
      check(r5.status === 200 && r5.body.mode === 'session_only' && !await one(db.select({ id: creationSessions.id }).from(creationSessions).where(eq(creationSessions.id, s5))), '异常 draft+run 组合 → 降级为只删会话（项目保守保留）')
      check(!!await one(db.select({ id: projects.id }).from(projects).where(eq(projects.id, p5))), '降级路径下项目行仍在（宁可少删）')

      // ⑤ 不存在 / 非法 id
      const r6 = await del(9999999)
      check(r6.status === 404 && (r6.body.error as Record<string, unknown>)?.code === 'not_found', '删不存在的会话 → 404 not_found')
      const bad = await app.request('/api/v1/creation-sessions/abc', { method: 'DELETE' })
      check(bad.status === 400, '非法会话编号 → 400 bad_id')
    },
  }

  await runSections({ log, title: 'M40', checker, sections: SECTIONS, runners, cleanup: envCleanup })
}

void main()
