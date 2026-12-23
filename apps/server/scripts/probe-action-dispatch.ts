/**
 * 动作链分派探针——手动执行：
 *   cd apps/server && npx tsx scripts/probe-action-dispatch.ts [--section=registry|chain|settings|engine]
 *
 * 在隔离临时库中验证同一 action key 的默认实现与链级变体可以共存，引擎按 run 的链身份分派，
 * 链级设置解析器可以覆盖默认设置。engine 节先在独立进程调用真实 bootstrapActions 核对 tts、subtitle 与 ai_image 双实现，
 * 再使用真实数据库、真实引擎与真实 literal 默认实现，仅把 literal 的 easy/pro 槽替换为
 * 检查设置注入的哨兵，避免网络与媒体副作用。engine 节同时钉住退场事实：easy 链 run 在派发入口即被拒绝，
 * 哨兵只在 route 链（含存量回填后的 run）被调用。
 *
 * 退出码：0 = 全部断言通过；1 = 有失败或探针异常。
 *
 * chain 节另钉存量回填的判据分档：模板键属于已退场轻松创作名单的行一律收敛为 easy（含已被误标成 route 的
 * 存量行），不看冻结快照哈希与会话对账；退场名单之外的行仍走原证据链，其正反例都用 quick-video 建夹具，
 * 使「会话归属」与「批准哈希」两枚判据继续被钉住，不被退场键的无条件规则盖成盲区。
 *
 * registry 节另钉已退场动作的派发面事实：动作 key 不在任何注册槽位，唯一派发入口在 route 链由注册表抛
 * 「未注册」、在 easy 链先撞链身份退场闸——历史对白模板的逐镜转写步骤在任何链都到不了动作体。
 */
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { EASY_FIXTURE_KEYS, easyFixtureTemplate, type EasyFixtureKey } from './probes/easy-fixture'
import { isolatedEnv, makeChecker, runSections } from './probe-lib'

const { cleanup } = isolatedEnv('action-dispatch', { bridge: ['templates'] })
const SECTIONS = ['registry', 'chain', 'settings', 'engine'] as const

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-action-dispatch')
  const checker = makeChecker(log)
  const { check } = checker

  const registerProbeSettings = async (): Promise<void> => {
    const { registerRunSettingsResolver } = await import('../src/pipeline/run-settings')
    registerRunSettingsResolver('easy', async (_run, action, receivedDefaults) => {
      if (action === 'tts') {
        return { ...receivedDefaults, audio: { ...receivedDefaults.audio, frozen: true } }
      }
      if (action === 'literal') return { audio: { frozen: true } }
      return null
    })
  }

  const registry = async (): Promise<void> => {
    const { registerAction, registerChainAction, getAction, listActionKeys } =
      await import('../src/pipeline/action-registry')
    const key = 'probe_chain_registry'
    const defaultFn = async () => ({ assetIds: [] })
    const easyFn = async () => ({ assetIds: [1] })
    const proFn = async () => ({ assetIds: [2] })

    registerAction(key, defaultFn)
    registerChainAction(key, 'easy', easyFn)
    registerChainAction(key, 'pro', proFn)

    check(getAction(key) === defaultFn, '省略 chain 时取得默认实现')
    check(getAction(key, 'easy') === easyFn, '指定 easy 时取得对应链级实现')
    check(getAction(key, 'pro') === proFn, '指定 pro 时取得对应链级实现')
    check(getAction(key, 'easy') !== getAction(key, 'pro'), '同一 key 的 easy/pro 实现相互独立')
    check(listActionKeys().filter((actionKey) => actionKey === key).length === 1, '多链变体在 key 清单中去重')

    const fallbackKey = 'probe_chain_registry_fallback'
    registerAction(fallbackKey, defaultFn)
    check(getAction(fallbackKey, 'easy') === defaultFn, '指定链无变体时回退 default 实现')

    const easyOnlyKey = 'probe_chain_registry_easy_only'
    registerChainAction(easyOnlyKey, 'easy', easyFn)
    check(getAction(easyOnlyKey, 'easy') === easyFn, '只有 easy 变体的 key 仍可取得 easy 实现')
    let omittedChain = false
    try { getAction(easyOnlyKey) } catch { omittedChain = true }
    check(omittedChain, '只有 easy 变体的 key 省略 chain 时必须抛错')
    let missingPro = false
    try { getAction(easyOnlyKey, 'pro') } catch { missingPro = true }
    check(missingPro, '只有 easy 变体的 key 指定 pro 时必须抛错')
    check(listActionKeys().filter((actionKey) => actionKey === easyOnlyKey).length === 1, '单链变体在 key 清单中去重')

    let duplicate = false
    try { registerChainAction(key, 'easy', defaultFn) } catch { duplicate = true }
    check(duplicate, '同一 key 同一链槽重复注册必须抛错')

    let missing = false
    try { getAction('probe_missing_action', 'easy') } catch { missing = true }
    check(missing, '未知 key 在指定链时仍抛错')

    // 已退场动作的派发面事实：组合根装配后 key 仍不在任何槽位，唯一派发入口在两条链上都到不了动作体——
    // route 链由注册表抛「未注册」，easy 链在取实现前先撞链身份退场闸。
    // 先调 bootstrapActions：产品侧注册只发生在组合根，跳过它这条针在未装配的进程里恒绿（自证失效）。
    const { bootstrapActions } = await import('../src/bootstrap-actions')
    bootstrapActions()
    const { resolveStepAction } = await import('../src/pipeline/chain-dispatch')
    const retiredDispatch = (chainKind: 'easy' | 'route'): string => {
      try {
        resolveStepAction('dialogue_subtitle', { templateKey: chainKind === 'easy' ? 'easy-dialogue' : 'quick-video', chainKind })
        return ''
      } catch (err) {
        return (err as Error).message
      }
    }
    const routeRefusal = retiredDispatch('route')
    const easyRefusal = retiredDispatch('easy')
    check(routeRefusal.includes('未注册'), `route 链派发退场动作由注册表拒绝（实得 ${routeRefusal || '未抛错'}）`)
    check(easyRefusal.includes('已下线的轻松创作批准链'), `easy 链派发退场动作先撞链身份退场闸（实得 ${easyRefusal || '未抛错'}）`)
  }

  const chain = async (): Promise<void> => {
    const { actionChainOf } = await import('../src/pipeline/chain')
    check(actionChainOf({ templateKey: 'easy-video', chainKind: 'easy' }) === 'easy', '显式 easy 标记优先')
    check(actionChainOf({ templateKey: 'easy-video', chainKind: 'route' }) === 'pro', '显式 route 标记压过模板可见性')
    let missingChain = false
    try { actionChainOf({ templateKey: 'easy-video', chainKind: null }) } catch { missingChain = true }
    check(missingChain, '未回填的 NULL 链身份必须抛错，禁止按实时模板猜链')
    let invalidChain = false
    try { actionChainOf({ templateKey: 'easy-video', chainKind: 'broken' }) } catch { invalidChain = true }
    check(invalidChain, '未知链身份必须抛错，禁止静默降级到通用链')

    const { db, initDb } = await import('../src/db')
    const { projects, pipelineRuns, creationSessions } = await import('../src/db/schema')
    const { and, eq, inArray, isNull } = await import('drizzle-orm')
    const { createRunRow } = await import('../src/services/run-create')
    const { RETIRED_EASY_TEMPLATE_KEYS } = await import('../src/services/creation-chat/retired-easy-templates')
    await initDb()
    await (await import('./probes/channel-seed')).ensureProbeChannelConfigs({ image: true })
    const now = Date.now()
    // 声线闸门凭证：本探针经 createRunRow 建 quick-video run 验链身份冻结，与声线取值无关 →
    // 项目携音频默认声线走显式档放行（其余夹具为直插 run 行，不经建 run 闸，无需凭证）
    const project = (
      await db
        .insert(projects)
        .values({ name: '链身份探针', settings: JSON.stringify({ audio: { voice: 'Cherry' } }), createdAt: now, updatedAt: now })
        .returning()
    )[0]
    if (!project) throw new Error('链身份探针项目插入失败')

    const created = await createRunRow({ projectId: project.id, templateKey: 'quick-video', input: { idea: '链身份' } })
    check(created.chainKind === 'route', '新建普通 run 显式冻结 route 链身份')

    const { backfillLegacyRunChains } = await import('../src/services/creation-chat/chain-backfill')
    const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
    const { recipeSchema } = await import('../src/services/creation-chat/recipe')
    const { loadTemplate } = await import('../src/pipeline/loader')
    const { hashJson } = await import('../src/hash')
    // 历史轻松创作 run 的模板基准取自退场冻结夹具（出厂盘已无该文件，快照口径与历史落库逐字一致）
    const easyVideoTpl = await easyFixtureTemplate('easy-video')
    const plan = creationPlanSchema.parse({
      title: '链身份探针', summary: '完整批准旁白方案', genre: 'story', duration: 30,
      aspectRatio: '9:16', language: 'zh-CN', mode: 'slideshow', style: '纪实',
      script: '第一句。\n第二句。',
      lines: [{ id: 'l1', text: '第一句。' }, { id: 'l2', text: '第二句。' }],
      shots: [
        { id: 's1', duration: 15, image_prompt: '第一幕', motion_prompt: '固定机位', lines: ['l1'] },
        { id: 's2', duration: 15, image_prompt: '第二幕', motion_prompt: '固定机位', lines: ['l2'] },
      ],
    })
    const recipeFixture = (sessionId: number, overrides: Record<string, unknown> = {}) => ({
      sessionId,
      plan,
      endpoints: { audio: { configId: 1, configHash: 'a'.repeat(64), provider: 'openai_audio', model: 'tts-1', unitPrice: 0.1 } },
      videoMode: 'none',
      requestDurations: {},
      voice: '亲和女声',
      imageSize: '1024x1024',
      resolution: '720p',
      templateHash: hashJson(easyVideoTpl),
      sources: [1, 2, 3].map((id) => ({ id, hash: 'c'.repeat(64) })),
      refs: [],
      ...overrides,
    })
    const approvedRecipe = (sessionId: number, overrides: Record<string, unknown> = {}): string =>
      JSON.stringify(recipeSchema.parse(recipeFixture(sessionId, overrides)))
    // 退场名单之外的模板键：证据链（会话归属 / 批准内容 / 冻结快照哈希）只对这类行有判定权，
    // 因此证据链的正反例一律用出厂盘在场的 quick-video 建夹具，避免退场键的无条件规则把证据链盖成全盲。
    const quickTpl = loadTemplate('quick-video')
    const proRecipe = (sessionId: number, overrides: Record<string, unknown> = {}): string =>
      JSON.stringify(recipeSchema.parse(recipeFixture(sessionId, { templateHash: hashJson(quickTpl), ...overrides })))
    check(recipeSchema.safeParse(recipeFixture(1)).success, '回填正例夹具通过完整 recipeSchema')
    const insertLegacy = async (
      key: string,
      chainKind: 'easy' | 'route' | null,
      options: {
        linked?: boolean
        linkedProjectId?: number
        linkedRunId?: number
        approvedPlan?: string
        approvedPlanSessionId?: number
        decisionMode?: 'template' | 'synth' | 'chain'
        input?: string
        templateSnapshot?: string | null
      } = {},
    ): Promise<number> => {
      const snapshotFallback = EASY_FIXTURE_KEYS.includes(key as EasyFixtureKey)
        ? await easyFixtureTemplate(key as EasyFixtureKey) // 退场键的快照来自冻结夹具，不再要求出厂盘有文件
        : loadTemplate(key)
      const run = (
        await db.insert(pipelineRuns).values({
          projectId: project.id,
          templateKey: key,
          templateSnapshot:
            options.templateSnapshot === undefined ? JSON.stringify(snapshotFallback) : options.templateSnapshot,
          input: options.input ?? '{}',
          chainKind,
          status: 'queued',
          createdAt: now,
          updatedAt: now,
        }).returning()
      )[0]
      if (!run) throw new Error('存量链身份夹具插入失败')
      if (options.linked) {
        const [session] = await db.insert(creationSessions).values({
          projectId: options.linkedProjectId ?? project.id,
          requestKey: `chain-probe-${run.id}`,
          runId: options.linkedRunId ?? run.id,
          agentMode: options.decisionMode ? 1 : null,
          decision: options.decisionMode ? JSON.stringify({ mode: options.decisionMode }) : null,
          createdAt: now,
          updatedAt: now,
        }).returning()
        if (options.approvedPlan && session) {
          let approvedPlan = options.approvedPlan
          try {
            const approved: unknown = JSON.parse(approvedPlan)
            if (approved && typeof approved === 'object' && !Array.isArray(approved)) {
              approvedPlan = JSON.stringify({ ...approved, sessionId: options.approvedPlanSessionId ?? session.id })
            }
          } catch { /* 保留非法原文，验证回填不会把它当作批准证据 */ }
          await db.update(creationSessions).set({ approvedPlan }).where(eq(creationSessions.id, session.id))
        }
      }
      return run.id
    }
    const linkedSessionOf = async (runId: number) => (
      await db.select().from(creationSessions).where(eq(creationSessions.runId, runId))
    )[0]
    const legacyEasyId = await insertLegacy('easy-video', null, { linked: true, approvedPlan: approvedRecipe(1) })
    const legacyRecipeId = await insertLegacy('easy-video', null, {
      input: JSON.stringify({ recipe: approvedRecipe(900001) }),
    })
    const linkedInputMatchId = await insertLegacy('easy-video', null, {
      linked: true, approvedPlan: approvedRecipe(1),
    })
    const linkedInputMatchSession = await linkedSessionOf(linkedInputMatchId)
    if (!linkedInputMatchSession) throw new Error('批准内容一致会话夹具查询失败')
    await db.update(pipelineRuns).set({ input: JSON.stringify({ recipe: approvedRecipe(linkedInputMatchSession.id) }) })
      .where(eq(pipelineRuns.id, linkedInputMatchId))
    const legacyProId = await insertLegacy('quick-video', null)
    const routeTemplateId = await insertLegacy('quick-video', null, { linked: true, decisionMode: 'template' })
    const routeSynthId = await insertLegacy('quick-video', null, { linked: true, decisionMode: 'synth' })
    const routeChainId = await insertLegacy('quick-video', null, { linked: true, decisionMode: 'chain' })
    const invalidApprovalId = await insertLegacy('quick-video', null, { linked: true, approvedPlan: 'not-json' })
    const otherProject = (
      await db.insert(projects).values({ name: '其他项目', createdAt: now, updatedAt: now }).returning()
    )[0]
    if (!otherProject) throw new Error('跨项目链身份探针项目插入失败')
    const crossProjectId = await insertLegacy('easy-video', null, {
      linked: true, linkedProjectId: otherProject.id, approvedPlan: approvedRecipe(1),
    })
    const mismatchedSessionId = await insertLegacy('easy-video', null, {
      linked: true, approvedPlan: approvedRecipe(1), approvedPlanSessionId: 999999,
    })
    const malformedInputId = await insertLegacy('quick-video', null, { input: 'not-json' })
    const malformedRecipeId = await insertLegacy('quick-video', null, {
      input: JSON.stringify({ recipe: { sessionId: 900002, plan: {}, endpoints: {}, sources: [{ id: 1 }, { id: 2 }] } }),
    })
    const shallowPlan = recipeFixture(1, { plan: { title: '只有标题' } })
    const shallowPlanId = await insertLegacy('easy-video', null, {
      linked: true, approvedPlan: JSON.stringify(shallowPlan),
    })
    const missingSourceHash = JSON.parse(approvedRecipe(1)) as { sources: Array<Record<string, unknown>> }
    delete missingSourceHash.sources[0]!.hash
    const missingSourceHashId = await insertLegacy('easy-video', null, {
      linked: true, approvedPlan: JSON.stringify(missingSourceHash),
    })
    const missingExecution = JSON.parse(approvedRecipe(1)) as Record<string, unknown>
    delete missingExecution.videoMode
    delete missingExecution.requestDurations
    delete missingExecution.templateHash
    const missingExecutionId = await insertLegacy('easy-video', null, {
      linked: true, approvedPlan: JSON.stringify(missingExecution),
    })
    const linkedTemplateMismatchId = await insertLegacy('easy-video', null, {
      linked: true, approvedPlan: approvedRecipe(1), templateSnapshot: '{}',
    })
    const deletedTemplateMismatchId = await insertLegacy('easy-video', null, {
      input: JSON.stringify({ recipe: approvedRecipe(900003) }), templateSnapshot: '{}',
    })
    const linkedDeletedInputId = await insertLegacy('easy-video', null, {
      linked: true, approvedPlan: approvedRecipe(1),
    })
    const linkedDeletedInputSession = await linkedSessionOf(linkedDeletedInputId)
    if (!linkedDeletedInputSession) throw new Error('已关联会话的删除兼容夹具查询失败')
    await db.update(pipelineRuns).set({ input: JSON.stringify({ recipe: approvedRecipe(900004) }) })
      .where(eq(pipelineRuns.id, linkedDeletedInputId))
    const [foreignSession] = await db.insert(creationSessions).values({
      projectId: otherProject.id, requestKey: `chain-probe-foreign-${now}`, createdAt: now, updatedAt: now,
    }).returning()
    if (!foreignSession) throw new Error('跨项目会话夹具插入失败')
    await db.update(creationSessions).set({ approvedPlan: approvedRecipe(foreignSession.id) })
      .where(eq(creationSessions.id, foreignSession.id))
    const foreignInputId = await insertLegacy('easy-video', null, {
      input: JSON.stringify({ recipe: approvedRecipe(foreignSession.id) }),
    })
    const ownerRunId = await insertLegacy('easy-video', 'route')
    const [otherRunSession] = await db.insert(creationSessions).values({
      projectId: project.id, requestKey: `chain-probe-other-run-${now}`, runId: ownerRunId, createdAt: now, updatedAt: now,
    }).returning()
    if (!otherRunSession) throw new Error('跨 run 会话夹具插入失败')
    await db.update(creationSessions).set({ approvedPlan: approvedRecipe(otherRunSession.id) })
      .where(eq(creationSessions.id, otherRunSession.id))
    const otherRunInputId = await insertLegacy('easy-video', null, {
      input: JSON.stringify({ recipe: approvedRecipe(otherRunSession.id) }),
    })
    const unapprovedInputId = await insertLegacy('easy-video', null, { linked: true })
    const unapprovedSession = await linkedSessionOf(unapprovedInputId)
    if (!unapprovedSession) throw new Error('未批准会话夹具查询失败')
    await db.update(pipelineRuns).set({ input: JSON.stringify({ recipe: approvedRecipe(unapprovedSession.id) }) })
      .where(eq(pipelineRuns.id, unapprovedInputId))
    const approvalMismatchId = await insertLegacy('easy-video', null, {
      linked: true, approvedPlan: approvedRecipe(1),
    })
    const approvalMismatchSession = await linkedSessionOf(approvalMismatchId)
    if (!approvalMismatchSession) throw new Error('批准内容不一致会话夹具查询失败')
    await db.update(pipelineRuns).set({ input: JSON.stringify({ recipe: approvedRecipe(approvalMismatchSession.id, { voice: '不同音色' }) }) })
      .where(eq(pipelineRuns.id, approvalMismatchId))
    // 证据链夹具（非退场键）：会话归属与批准哈希这两类判据在退场键上已不参与判定，
    // 只有 quick-video 这类行能证明它们仍在生效，故整套证据链正反例都迁到这里重钉。
    const proEvidenceEasyId = await insertLegacy('quick-video', null, { linked: true, approvedPlan: proRecipe(1) })
    const proRecipeInputId = await insertLegacy('quick-video', null, { input: JSON.stringify({ recipe: proRecipe(900011) }) })
    const proCrossProjectId = await insertLegacy('quick-video', null, {
      linked: true, linkedProjectId: otherProject.id, approvedPlan: proRecipe(1),
    })
    const proHashMismatchId = await insertLegacy('quick-video', null, {
      linked: true, approvedPlan: proRecipe(1), templateSnapshot: '{}',
    })
    const proNullSnapshotId = await insertLegacy('quick-video', null, {
      linked: true, approvedPlan: proRecipe(1), templateSnapshot: null,
    })
    const retiredNullSnapshotId = await insertLegacy('easy-video', null, {
      linked: true, approvedPlan: approvedRecipe(1), templateSnapshot: null,
    })
    // 已被误判成 route 的退场键行：回填只跑一次且刷完不再是 NULL，这一步必须把误判收回 easy。
    const mislabeledEasyVideoId = await insertLegacy('easy-video', 'route')
    const mislabeledEasyDialogueId = await insertLegacy('easy-dialogue', 'route')
    const mislabeledEasyReviewId = await insertLegacy('easy-video-review', 'route')
    const explicitEasyId = await insertLegacy('easy-video', 'easy')
    const explicitRouteId = await insertLegacy('quick-video', 'route')
    await backfillLegacyRunChains()
    const rows = await db.select({ id: pipelineRuns.id, chainKind: pipelineRuns.chainKind }).from(pipelineRuns)
      .where(eq(pipelineRuns.projectId, project.id))
    const chainOf = (id: number): string | null | undefined => rows.find((row) => row.id === id)?.chainKind
    check(chainOf(legacyEasyId) === 'easy', '退场键存量 NULL run 回填为 easy')
    check(chainOf(legacyRecipeId) === 'easy', '退场键且 input 含完整 recipe 的存量 NULL run 回填为 easy')
    check(chainOf(linkedInputMatchId) === 'easy', '退场键且 input.recipe 与所属会话 approvedPlan 一致的存量 NULL run 回填为 easy')
    check(chainOf(legacyProId) === 'route', '无创作证据的存量 NULL run 回填为 route')
    check(chainOf(routeTemplateId) === 'route', 'template 路由会话关联本身不构成轻松创作证据')
    check(chainOf(routeSynthId) === 'route', 'synth 路由会话关联本身不构成轻松创作证据')
    check(chainOf(routeChainId) === 'route', 'chain 路由会话关联本身不构成轻松创作证据')
    check(chainOf(invalidApprovalId) === 'route', '会话 approvedPlan 非有效批准 recipe 时回填为 route')
    check(chainOf(malformedInputId) === 'route', 'run.input 非合法 JSON 时回填为 route 且不中断')
    check(chainOf(malformedRecipeId) === 'route', 'input.recipe 结构不完整时回填为 route')
    // 退场键的无条件判定：以下每一枚钉的都是「证据链失败也照样判 easy」，因为放行到 route 等于让派发闸
    // 继续真实付费，而错标 easy 只多拒一步——这些行过去靠哈希与会话对账被判成 route，正是不可回退的误判面。
    check(chainOf(crossProjectId) === 'easy', '退场键不因会话归属不符落 route：批准 recipe 所属会话与 run 项目不一致仍回填 easy（归属校验对已退场链不再构成放行理由）')
    check(chainOf(mismatchedSessionId) === 'easy', '退场键不因会话 id 不符落 route：approvedPlan.sessionId 与所属会话 id 不一致仍回填 easy（批准内容自证不足时按后果取保守档）')
    check(chainOf(shallowPlanId) === 'easy', '退场键不因批准方案浅层失效落 route：approvedPlan 只有浅层 plan 字段仍回填 easy（历史会话的方案字段完整度不可追证）')
    check(chainOf(missingSourceHashId) === 'easy', '退场键不因批准 source 缺哈希落 route：缺少哈希仍回填 easy（素材哈希缺失只说明台账破损，不说明该行属于通用链）')
    check(chainOf(missingExecutionId) === 'easy', '退场键不因缺执行快照字段落 route：批准 recipe 缺 videoMode/requestDurations/templateHash 仍回填 easy（哈希闸失配不再给退场链放行）')
    check(chainOf(linkedTemplateMismatchId) === 'easy', '退场键不因快照哈希不一致落 route：关联会话的批准模板与冻结快照不匹配仍回填 easy（本枚即收口前会误判 route 的那条分支）')
    check(chainOf(deletedTemplateMismatchId) === 'easy', '退场键不因会话已删＋快照哈希不一致落 route：仍回填 easy（会话删除后无任何可对账证据，只能按模板键身份定档）')
    check(chainOf(linkedDeletedInputId) === 'easy', '退场键不因 input.recipe 伪装会话已删落 route：run 已关联会话时仍回填 easy（该形态本就属退场链，判定不再依赖真伪自证）')
    check(chainOf(foreignInputId) === 'easy', '退场键不因 input.recipe 指向跨项目会话落 route：仍回填 easy（跨项目自证不构成通用链身份）')
    check(chainOf(otherRunInputId) === 'easy', '退场键不因 input.recipe 指向同项目其他 run 的会话落 route：仍回填 easy（借用他人批准内容不改变本行模板键身份）')
    check(chainOf(unapprovedInputId) === 'easy', '退场键不因会话未批准落 route：input.recipe 指向未批准会话仍回填 easy（未批准只说明方案未定，不说明链身份是 route）')
    check(chainOf(approvalMismatchId) === 'easy', '退场键不因批准内容不一致落 route：input.recipe 与会话 approvedPlan 不一致仍回填 easy（两份历史台账互相矛盾时取保守档）')
    check(chainOf(retiredNullSnapshotId) === 'easy', '退场键不因 templateSnapshot 为 NULL 落 route：快照缺失三枚判据全部无从对账，仍按模板键回填 easy')
    // 证据链在非退场键上的行为必须逐条不变：这是「不敲弱正向对照」的那半边。
    check(chainOf(proEvidenceEasyId) === 'easy', '非退场键仍按证据链判 easy：会话归属与批准内容一致且冻结快照哈希匹配')
    check(chainOf(proRecipeInputId) === 'easy', '非退场键的会话删除支路不变：input 含完整 recipe 且冻结快照哈希匹配时判 easy')
    check(chainOf(proCrossProjectId) === 'route', '非退场键的会话归属校验不变：批准 recipe 所属会话与 run 项目不一致仍落 route')
    check(chainOf(proHashMismatchId) === 'route', '非退场键的批准哈希校验不变：批准模板与冻结快照不匹配仍落 route')
    check(chainOf(proNullSnapshotId) === 'route', '非退场键无快照即无哈希证据：templateSnapshot 为 NULL 时落 route')
    check(chainOf(mislabeledEasyVideoId) === 'easy', '已误标 route 的 easy-video 行被回填收敛为 easy')
    check(chainOf(mislabeledEasyDialogueId) === 'easy', '已误标 route 的 easy-dialogue 行被回填收敛为 easy')
    check(chainOf(mislabeledEasyReviewId) === 'easy', '已误标 route 的 easy-video-review 行被回填收敛为 easy')
    check(chainOf(explicitEasyId) === 'easy', '回填不覆盖已有 easy 链身份')
    check(chainOf(explicitRouteId) === 'route', '回填不覆盖已有 route 链身份（仅限退场名单之外的模板键）')
    const retiredRouteRows = await db.select({ id: pipelineRuns.id, templateKey: pipelineRuns.templateKey }).from(pipelineRuns)
      .where(and(inArray(pipelineRuns.templateKey, [...RETIRED_EASY_TEMPLATE_KEYS]), eq(pipelineRuns.chainKind, 'route')))
    check(retiredRouteRows.length === 0, `回填后全表不存在「退场键 + route」的行（实得 ${retiredRouteRows.length} 行：${retiredRouteRows.map((r) => `${r.id}/${r.templateKey}`).join('、') || '无'}）`)
    const stillNullRows = await db.select({ id: pipelineRuns.id }).from(pipelineRuns).where(isNull(pipelineRuns.chainKind))
    check(stillNullRows.length === 0, `回填收尾不留 NULL 链身份（实得 ${stillNullRows.length} 行）`)
    // engine 节的全局补位泵会拾取所有 queued run；链身份夹具验收后必须退出可执行队列。
    await db.update(pipelineRuns).set({ status: 'failed' }).where(eq(pipelineRuns.projectId, project.id))
  }

  const settings = async (): Promise<void> => {
    const { registerRunSettingsResolver, resolveRunSettings } =
      await import('../src/pipeline/run-settings')
    const defaults = {
      audio: { frozen: false, voice: 'default-voice' },
      llm: { temperature: 0.25 },
    }
    const run = { id: 1, projectId: 1, templateKey: 'easy-video', chainKind: 'easy' } as unknown as Parameters<typeof resolveRunSettings>[1]

    const resolved = await resolveRunSettings('easy', run, 'tts', defaults)
    check(
      resolved?.audio?.frozen === true
        && resolved?.audio?.voice === 'default-voice'
        && resolved?.llm?.temperature === 0.25,
      'easy 设置解析器接收 action 与默认设置并返回覆盖结果',
    )
    check(await resolveRunSettings('easy', run, 'ai_text', defaults) === null, '已注册 easy 解析器对非目标 action 返回 null')
    check(await resolveRunSettings('pro', run, 'tts', defaults) === null, '未注册的 pro 解析器返回 null')
    const replaced = await resolveRunSettings('easy', run, 'literal', defaults)
    check(
      replaced?.audio?.frozen === true && replaced?.llm === undefined && replaced?.image === undefined && replaced?.video === undefined,
      '解析器返回值整体替换默认设置，缺失字段不继续继承',
    )

    let duplicate = false
    try { registerRunSettingsResolver('easy', async () => null) } catch { duplicate = true }
    check(duplicate, '同一链设置解析器重复注册必须抛错')
  }

  const engineDispatch = async (): Promise<void> => {
    const moduleUrl = (relativePath: string): string => new URL(relativePath, import.meta.url).href
    const bootstrapCheck = spawnSync(process.execPath, [
      '--import', 'tsx', '--input-type=module', '--eval', `
        const { bootstrapActions } = await import(${JSON.stringify(moduleUrl('../src/bootstrap-actions.ts'))})
        bootstrapActions()
        const { getAction } = await import(${JSON.stringify(moduleUrl('../src/pipeline/action-registry.ts'))})
        const { tts } = await import(${JSON.stringify(moduleUrl('../src/pipeline/actions/tts.ts'))})
        const { strictTts } = await import(${JSON.stringify(moduleUrl('../src/services/creation-chat/actions/strict-tts.ts'))})
        const { subtitle } = await import(${JSON.stringify(moduleUrl('../src/pipeline/actions/subtitle.ts'))})
        const { strictSubtitle } = await import(${JSON.stringify(moduleUrl('../src/services/creation-chat/actions/strict-subtitle.ts'))})
        const { aiImage } = await import(${JSON.stringify(moduleUrl('../src/pipeline/actions/ai-image.ts'))})
        const { aiVideo } = await import(${JSON.stringify(moduleUrl('../src/pipeline/actions/ai-video.ts'))})
        const { ffmpegMerge } = await import(${JSON.stringify(moduleUrl('../src/pipeline/actions/ffmpeg-merge/index.ts'))})
        let creationImage
        try {
          creationImage = (await import(${JSON.stringify(moduleUrl('../src/services/creation-chat/actions/creation-image.ts'))})).creationImage
        } catch { /* 产品实现尚未创建时保留其余身份断言，easy 身份单独失败 */ }
        let creationVideo
        try {
          creationVideo = (await import(${JSON.stringify(moduleUrl('../src/services/creation-chat/actions/creation-video.ts'))})).creationVideo
        } catch { /* 产品实现尚未创建时保留其余身份断言，easy 身份单独失败 */ }
        let creationMerge
        try {
          creationMerge = (await import(${JSON.stringify(moduleUrl('../src/services/creation-chat/actions/creation-merge.ts'))})).creationMerge
        } catch { /* 产品实现尚未创建时保留其余身份断言，easy 身份单独失败 */ }
        console.log(JSON.stringify({
          defaultTts: getAction('tts') === tts,
          easyTts: getAction('tts', 'easy') === strictTts,
          defaultSubtitle: getAction('subtitle') === subtitle,
          easySubtitle: getAction('subtitle', 'easy') === strictSubtitle,
          defaultAiImage: getAction('ai_image') === aiImage,
          easyAiImage: getAction('ai_image', 'easy') === creationImage,
          defaultAiVideo: getAction('ai_video') === aiVideo,
          easyAiVideo: getAction('ai_video', 'easy') === creationVideo,
          defaultFfmpegMerge: getAction('ffmpeg_merge') === ffmpegMerge,
          easyFfmpegMerge: getAction('ffmpeg_merge', 'easy') === creationMerge,
        }))
      `,
    ], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: process.env,
      encoding: 'utf8',
      timeout: 30000,
    })
    let bootstrapIdentities = { defaultTts: false, easyTts: false, defaultSubtitle: false, easySubtitle: false, defaultAiImage: false, easyAiImage: false, defaultAiVideo: false, easyAiVideo: false, defaultFfmpegMerge: false, easyFfmpegMerge: false }
    try {
      bootstrapIdentities = JSON.parse(bootstrapCheck.stdout.trim().split(/\r?\n/).at(-1) ?? '{}') as typeof bootstrapIdentities
    } catch { /* 子进程无有效结果时身份断言均失败 */ }
    if (bootstrapCheck.status !== 0 || !bootstrapIdentities.defaultAiImage) {
      log.error(`bootstrap 子进程诊断: status=${String(bootstrapCheck.status)} stdout=${bootstrapCheck.stdout.trim()} stderr=${bootstrapCheck.stderr.trim()}`)
    }
    check(
      bootstrapCheck.status === 0 && bootstrapIdentities.defaultTts,
      '真实 bootstrapActions 注册 tts 默认实现',
    )
    check(
      bootstrapCheck.status === 0 && !bootstrapIdentities.easyTts,
      '真实 bootstrapActions 不再注册 tts/easy 严格实现（轻松创作链写侧已退场）',
    )
    check(
      bootstrapCheck.status === 0 && bootstrapIdentities.defaultSubtitle,
      '真实 bootstrapActions 注册 subtitle 默认实现',
    )
    check(
      bootstrapCheck.status === 0 && !bootstrapIdentities.easySubtitle,
      '真实 bootstrapActions 不再注册 subtitle/easy 严格实现（轻松创作链写侧已退场）',
    )
    check(
      bootstrapCheck.status === 0 && bootstrapIdentities.defaultAiImage,
      '真实 bootstrapActions 注册 ai_image 默认实现',
    )
    check(
      bootstrapCheck.status === 0 && !bootstrapIdentities.easyAiImage,
      '真实 bootstrapActions 不再注册 ai_image/easy 批准实现（轻松创作链写侧已退场）',
    )
    check(
      bootstrapCheck.status === 0 && bootstrapIdentities.defaultAiVideo,
      '真实 bootstrapActions 注册 ai_video 默认实现',
    )
    check(
      bootstrapCheck.status === 0 && !bootstrapIdentities.easyAiVideo,
      '真实 bootstrapActions 不再注册 ai_video/easy 批准实现（轻松创作链写侧已退场）',
    )
    check(
      bootstrapCheck.status === 0 && bootstrapIdentities.defaultFfmpegMerge,
      '真实 bootstrapActions 注册 ffmpeg_merge 默认实现',
    )
    check(
      bootstrapCheck.status === 0 && !bootstrapIdentities.easyFfmpegMerge,
      '真实 bootstrapActions 不再注册 ffmpeg_merge/easy 批准实现（轻松创作链写侧已退场）',
    )

    const { db, initDb } = await import('../src/db')
    const { projects, pipelineRuns, pipelineSteps } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const { getAction, registerChainAction } = await import('../src/pipeline/action-registry')
    const { literal } = await import('../src/pipeline/actions/literal')
    const { engine } = await import('../src/pipeline/engine')
    const { backfillLegacyRunChains } = await import('../src/services/creation-chat/chain-backfill')

    await initDb()
    const now = Date.now()
    const project = (
      await db
        .insert(projects)
        .values({ name: '链分派探针', createdAt: now, updatedAt: now })
        .returning()
    )[0]
    if (!project) throw new Error('链分派探针项目插入失败')

    const template = structuredClone(await easyFixtureTemplate('easy-video'))
    template.key = 'probe-action-chain-engine'
    template.defaults = { audio: { frozen: false } }
    template.steps = [{
      key: 'only',
      action: 'literal',
      title: 'only',
      inputs: {},
      params: { payload: 'ok' },
    }]
    check(getAction('literal') === literal, 'engine 使用真实 literal 默认实现')

    const calls: string[] = []
    registerChainAction('literal', 'easy', async (ctx) => {
      calls.push('easy')
      check(ctx.settings.audio?.frozen === true, 'easy 哨兵回调收到冻结设置')
      return { assetIds: [] }
    })
    registerChainAction('literal', 'pro', async (ctx) => {
      calls.push('pro')
      check(ctx.settings.audio?.frozen === false, 'pro 哨兵回调收到未冻结设置')
      return { assetIds: [] }
    })

    const settle = async (runId: number): Promise<void> => {
      const deadline = Date.now() + 10000
      while (engine.isRunning(runId)) {
        if (Date.now() > deadline) throw new Error(`run ${runId} 等待引擎收敛超时`)
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
    }

    for (const chainKind of ['easy', 'route', null] as const) {
      const run = (
        await db
          .insert(pipelineRuns)
          .values({
            projectId: project.id,
            templateKey: template.key,
            templateSnapshot: JSON.stringify(template),
            input: '{}',
            chainKind,
            status: 'queued',
            createdAt: now,
            updatedAt: now,
          })
          .returning()
      )[0]
      if (!run) throw new Error(`chainKind=${String(chainKind)} 的 run 插入失败`)
      if (chainKind === null) await backfillLegacyRunChains()

      engine.startRun(run.id)
      await settle(run.id)

      const runRow = (
        await db.select({ status: pipelineRuns.status }).from(pipelineRuns).where(eq(pipelineRuns.id, run.id)).limit(1)
      )[0]
      const stepRows = (
        await db.select({ status: pipelineSteps.status, error: pipelineSteps.error }).from(pipelineSteps).where(eq(pipelineSteps.runId, run.id))
      )
      if (chainKind === 'easy') {
        // 轻松创作批准链写侧已退场：引擎取不到动作实现，步骤在执行前即失败，且不写任何供应商任务
        check(
          runRow?.status === 'failed' && stepRows.length === 1 && stepRows[0]?.status === 'failed',
          `真实 engine 不完成 chainKind=easy 的 run（实得 run=${String(runRow?.status)}、step=${String(stepRows[0]?.status)}）`,
        )
        check(
          String(stepRows[0]?.error ?? '').includes('所属运行来自已下线的轻松创作批准链'),
          `easy run 的失败原因写明派发入口的退场拒绝（实得 ${String(stepRows[0]?.error ?? '').slice(0, 80) || '无错误'}）`,
        )
      } else {
        check(
          runRow?.status === 'completed' && stepRows.length === 1 && stepRows[0]?.status === 'succeeded',
          `真实 engine 完成 chainKind=${String(chainKind)} 的 run 与单步执行`,
        )
      }
    }

    check(
      calls.length === 2 && calls.every((c) => c === 'pro'),
      `engine 只为 route 链（含回填后的存量 run）派发动作实现，easy 槽一次都没被调用（实际 ${calls.join('、') || '无调用'}）`,
    )
  }

  await runSections({
    log,
    title: 'action chain dispatch',
    checker,
    sections: SECTIONS,
    runners: { registry, chain, settings, engine: engineDispatch },
    registry: registerProbeSettings,
    cleanup,
  })
}

void main()
