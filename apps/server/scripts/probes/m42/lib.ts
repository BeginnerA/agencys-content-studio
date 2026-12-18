/**
 * 轻松创作第二批探针分册的共享夹具与建域助手（入口完成隔离环境装配后由各分册调用）。
 * 本文件只能在函数体内动态 import src 模块：隔离环境必须在任何 src import 之前装配，
 * 静态 import 会把 src 拉到隔离之前加载。
 */
import { type Checker } from '../../probe-lib'
import { EASY_FIXTURE_KEYS, easyFixtureTemplate, type EasyFixtureKey } from '../easy-fixture'

/** 3 镜 × 10 秒 = 30 秒（与此前同夹具，最小化漂移） */
export function makePlan(mode: 'dynamic' | 'slideshow') {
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

/** 离线探针模板：literal 产物（零网络零计费）+ required 闸，用于真跑引擎的挂起/放行/驳回语义 */
export const PROBE_TPL = `key: m42-gate-probe
version: 1
name: M42 闸门探针
description: 离线探针模板（literal 产物 + required gate），验证中途审阅暂停与决策续跑
genre: other
scene: produce
inputs:
  - { key: topic, label: 主题, kind: text, required: false, default: probe }
steps:
  - key: draft
    action: literal
    title: 生成待审草案
    inputs: {}
    params: { payload: '离线草案', name_tpl: 'draft.txt' }
    gate: { mode: required, message: '草案已生成，请审阅后继续' }
  - key: polish
    action: literal
    title: 审阅后终稿
    after: [draft]
    inputs: {}
    params: { payload: '终稿', name_tpl: 'final.txt' }
`

export type SeedOpts = { unpriced?: ('image' | 'video' | 'audio')[]; videoModel?: string; durations?: number[]; aspectRatios?: string[] }

export function makeCtx(checker: Checker, tmp: string) {
  const check = checker.check
  const errOf = async (fn: () => Promise<unknown>): Promise<Error | null> => {
    try { await fn(); return null } catch (err) { return err instanceof Error ? err : new Error(String(err)) }
  }
  const codeOf = async (fn: () => Promise<unknown>): Promise<string> => {
    const e = await errOf(fn)
    return e && typeof (e as { code?: unknown }).code === 'string' ? (e as unknown as { code: string }).code : e ? 'other' : 'none'
  }
  const until = async (fn: () => Promise<boolean>, ms = 12000): Promise<boolean> => {
    const deadline = Date.now() + ms
    while (Date.now() < deadline) {
      if (await fn()) return true
      await new Promise((r) => setTimeout(r, 50))
    }
    return false
  }

  const mkProject = async (name: string): Promise<number> => {
    const { initDb, db } = await import('../../../src/db')
    const { projects } = await import('../../../src/db/schema')
    await initDb()
    const t = Date.now()
    return (await db.insert(projects).values({ name, genre: 'talking_head', templateKey: 'talking-clip', status: 'draft', settings: '{}', tags: '[]', createdAt: t, updatedAt: t }).returning())[0]!.id
  }

  const seedEndpoints = async (over: SeedOpts = {}): Promise<void> => {
    const { initDb, db } = await import('../../../src/db')
    await initDb()
    const { apiConfigs } = await import('../../../src/db/schema')
    const { eq } = await import('drizzle-orm')
    for (const kind of ['llm', 'audio', 'image', 'video'] as const) await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, kind))
    const t = Date.now()
    const price = (u: string): string => (over.unpriced ?? []).length ? JSON.stringify({}) : JSON.stringify({ [u]: 0.1 })
    const insert = (v: Record<string, unknown>): Promise<unknown> => db.insert(apiConfigs).values({ name: String(v.name), providerKey: v.providerKey, serviceType: v.serviceType, apiKeyRef: 'env:PROBE_M42_KEY', baseUrl: 'http://localhost:0/offline', model: v.model, extra: JSON.stringify(v.extra ?? {}), pricing: v.pricing ?? '{}', isActive: v.isActive ?? 1, isDefault: 1, priority: 0, createdAt: t, updatedAt: t } as never)
    await insert({ name: 'llm', providerKey: 'deepseek_llm', serviceType: 'llm', model: 'probe-llm', pricing: '{"tokens_in":2,"tokens_out":8}' })
    await insert({ name: 'audio', providerKey: 'openai_audio', serviceType: 'audio', model: 'probe-tts', extra: { voice: 'alloy' }, pricing: price('char') })
    await insert({ name: 'image', providerKey: 'openai_image', serviceType: 'image', model: 'probe-img', pricing: price('image') })
    await insert({
      name: 'video', providerKey: 'aliyun_bailian_video', serviceType: 'video', model: over.videoModel ?? 'Wan2.2-I2V-A14B',
      extra: { creationCapabilities: { model: over.videoModel ?? 'Wan2.2-I2V-A14B', verified: true, modes: ['i2v', 't2v'], durations: over.durations ?? [10], aspectRatios: over.aspectRatios ?? ['9:16', '16:9', '1:1'], resolution: '720p' } },
      pricing: price('second'),
    })
  }

  /** 旁路 LLM 直建「待确认」会话（与此前同口径） */
  const makeReadySession = async (mode: 'dynamic' | 'slideshow') => {
    const { db } = await import('../../../src/db')
    const { creationSessions } = await import('../../../src/db/schema')
    const { creationPlanSchema } = await import('../../../src/services/creation-chat/contract')
    const { hashJson } = await import('../../../src/hash')
    const { preflightPlan } = await import('../../../src/services/creation-chat/preflight')
    const projectId = await mkProject(`probe-m42-${mode}-${Date.now()}`)
    const plan = creationPlanSchema.parse(makePlan(mode))
    const pf = await preflightPlan(projectId, plan)
    // 预检未 ready 即止：无 execution 就没有 planHash，带 null 哈希建会话只会在确认处炸 ZodError，
    // 把预检缺口掩成解析崩溃——就地抛出，失败面直接指向预检结论本身。
    if (!pf.ready) throw new Error(`预检未 ready（${pf.issues[0]?.code ?? 'unknown'}）：${pf.issues[0]?.message?.slice(0, 120) ?? ''}`)
    const t = Date.now()
    const [s] = await db.insert(creationSessions).values({
      projectId, requestKey: `m42ready${mode}${t}`, status: pf.ready ? 'ready' : 'draft', plan: JSON.stringify(plan),
      planRevision: 1, planHash: pf.execution ? hashJson({ plan, execution: pf.execution }) : null, preflight: JSON.stringify(pf), runHistory: '[]', createdAt: t, updatedAt: t,
    }).returning()
    return { projectId, sessionId: s!.id, plan, pf }
  }


  /**
   * 历史 easy 批准链夹具：轻松创作确认链写侧已退场，本助手按原确认落库口径直接构造
   * run/recipe/源文本资产/模板快照/会话批准态（不起引擎、零网络），供返修与审阅投影等仍在位的读侧断言使用。
   */
  const makeEasyRun = async (
    ready: Awaited<ReturnType<typeof makeReadySession>>,
    opts: { templateKey?: string } = {},
  ) => {
    const { db } = await import('../../../src/db')
    const { assets, creationMessages, creationSessions, pipelineRuns, projects } = await import('../../../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const { writeTextAsset } = await import('../../../src/services/storage')
    const { hashJson } = await import('../../../src/hash')
    const { recipeSchema } = await import('../../../src/services/creation-chat/recipe')
    const { loadTemplate } = await import('../../../src/pipeline/loader')
    const templateKey = opts.templateKey ?? 'easy-video'
    // 退场批准模板出厂盘已无 YAML：历史落库口径的模板对象取自冻结夹具，未退场键仍走盘
    const template = EASY_FIXTURE_KEYS.includes(templateKey as EasyFixtureKey)
      ? await easyFixtureTemplate(templateKey as EasyFixtureKey)
      : loadTemplate(templateKey)
    const s = (await db.select().from(creationSessions).where(eq(creationSessions.id, ready.sessionId)))[0]!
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
        params: { creationSessionId: ready.sessionId, revision: s.planRevision },
      })
      sources.push({ id: a.id, hash: hashJson(contents[i]) })
    }
    const recipe = recipeSchema.parse({
      ...ready.pf.execution,
      sessionId: ready.sessionId,
      sources,
      templateHash: hashJson(template),
    })
    // 建 run 入口已拒绝对退场批准模板建行：按历史落库口径直插 pipeline_runs（chainKind='easy' 历史身份 + 冻结模板快照）
    const tRun = Date.now()
    const [runRow] = await db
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
    const run = runRow!
    await db.update(assets).set({ runId: run.id }).where(eq(assets.id, sources[0]!.id))
    await db.update(projects).set({ status: 'active', updatedAt: Date.now() }).where(eq(projects.id, ready.projectId))
    await db.update(creationSessions).set({ approvedPlan: JSON.stringify(recipe), status: 'started', runId: run.id, updatedAt: Date.now(), error: null }).where(eq(creationSessions.id, ready.sessionId))
    await db.insert(creationMessages).values({
      sessionId: ready.sessionId,
      role: 'assistant',
      content: '方案已确认，正在自动制作。取消只停止后续提交，在途请求仍可能计费。',
      payload: JSON.stringify({ kind: 'run', runId: run.id }),
      createdAt: Date.now(),
    })
    return { ...ready, runId: run.id, recipe, sources }
  }

  return { check, errOf, codeOf, until, mkProject, seedEndpoints, makeReadySession, makeEasyRun, tmp }
}

export type M42Ctx = ReturnType<typeof makeCtx>
