/**
 * 探针（预检未过时 ready 态的唯一判定与三写入口收敛）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-preflight-status.ts
 *
 * 隔离策略：isolatedEnv('preflight-status', { bridge: ['prompts'] }) 一次性临时目录（独立 studio.db + workspace），
 * 必须先于任何 src 动态 import；模板只读拷贝进隔离区，LLM 走离线桩，engine.startRun 打桩，零网络零付费。
 *
 * 行为契约：
 * - 历史 Agent 决策行·预检未过（非 ready）：列表与详情决策卡的可确认标记一致为假，决策卡按落库顺序带出中文预检原因；
 * - 历史 Agent 决策行·预检通过（ready）：列表 / 详情 / 决策卡三处可确认标记一致为真、原因为空；
 * - 无方案的历史草稿会话仍只出引导卡 / 澄清卡，不会误出方案卡或决策卡；
 * - 已退场的旧版写入口（确认开工、刷新预检、发消息）统一 410 easy_retired 且对库零副作用。
 *
 * 已退场面：旧版规划的方案落库与「刷新预检降级后不自动升回」两条腿原先钉在 planning 写侧上，随批准链下线后
 * 运行时不再有触发者，整块摘除；Agent 侧的「决策落库 + 结构预检」写入口也已删除（新对话工作区每轮直接起 run，
 * 模板漂移与必填输入缺项由引擎加载模板、校验输入那一步响亮拒绝），所以预检两态改为按落库口径直插历史行、
 * 只断读侧回显；被删符号的导出面不复活由全仓孤儿符号针看守。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { cpSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isolatedEnv, makeChecker, REPO_ROOT, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup, tmp } = isolatedEnv('preflight-status', {
  bridge: ['prompts'],
})
cpSync(join(REPO_ROOT, 'workspace', 'templates'), join(tmp, 'workspace', 'templates'), { recursive: true })
process.env.PROBE_PREFLIGHT_KEY = 'probe-offline-secret-key-preflight'
process.env.MONTAGE_BGM_DIR = join(tmp, 'bgm-library')
mkdirSync(process.env.MONTAGE_BGM_DIR, { recursive: true })

const SECTIONS = ['writer-status', 'web-structure'] as const

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-preflight-status')
const checker: Checker = makeChecker(log)
const check = checker.check

let llmContent = ''

globalThis.fetch = (async (input: string | URL | Request) => {
  const url = typeof input === 'string' ? input : String(input)
  if (!url.startsWith('http://localhost:0/offline') || !url.includes('/chat/completions')) throw new Error('探针禁止外部网络 / 媒体生成')
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: llmContent }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )
}) as typeof fetch

await runSections({
  log,
  title: 'PREFLIGHT-STATUS',
  checker,
  cleanup: envCleanup,
  sections: SECTIONS,
  registry: async () => {
    const { initDb } = await import('../src/db')
    await initDb()
    const { engine } = await import('../src/pipeline/engine')
    engine.startRun = ((runId: number) => {
      void runId
      return 'started'
    }) as typeof engine.startRun
    engine.isRunning = (() => false) as typeof engine.isRunning
    check(true, '初始化隔离库、模板拷贝与执行打桩完成（零真实执行）')
  },
  runners: {
    'writer-status': async () => {
      const { db } = await import('../src/db')
      const { apiConfigs, creationMessages, creationSessions, pipelineRuns, projects } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { app } = await import('../src/app')
      const { creationDetail, pageCreationSessions, sessionRow } = await import('../src/services/creation-chat/store')
      const { buildTemplateCatalog } = await import('../src/services/creation-chat/agent/template-catalog')
      const { normalizeAgentReply } = await import('../src/services/creation-chat/agent/normalize')
      const { hashJson } = await import('../src/hash')

      const now = Date.now()
      const insertConfig = async (v: { name: string; providerKey: string; serviceType: string; model: string; extra?: Record<string, unknown>; pricing?: string }): Promise<void> => {
        await db.insert(apiConfigs).values({
          name: v.name,
          providerKey: v.providerKey,
          serviceType: v.serviceType,
          apiKeyRef: 'env:PROBE_PREFLIGHT_KEY',
          baseUrl: 'http://localhost:0/offline',
          model: v.model,
          extra: JSON.stringify(v.extra ?? {}),
          pricing: v.pricing ?? '{}',
          isActive: 1,
          isDefault: 1,
          priority: 0,
          createdAt: now,
          updatedAt: now,
        } as never)
      }
      const seedEndpoints = async (): Promise<void> => {
        for (const kind of ['llm', 'audio', 'image', 'video', 'music'] as const) await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, kind))
        await insertConfig({ name: 'llm', providerKey: 'deepseek_llm', serviceType: 'llm', model: 'probe-llm', pricing: '{"tokens_in":2,"tokens_out":8}' })
        await insertConfig({ name: 'audio', providerKey: 'openai_audio', serviceType: 'audio', model: 'probe-tts', extra: { voice: 'alloy' }, pricing: '{"char":0.1}' })
        await insertConfig({ name: 'image', providerKey: 'openai_image', serviceType: 'image', model: 'probe-img', pricing: '{"image":0.1}' })
      }
      /** 直接落库布置一条旧版会话：会话创建写入口已随批准链退场，历史会话形态改由库行给出。agentMode=null 即 legacy 会话 */
      const newSession = async (agentMode: number | null): Promise<{ sessionId: number; projectId: number }> => {
        const t = Date.now()
        const suffix = `${t}${Math.random().toString(36).slice(2, 7)}`
        const [project] = await db
          .insert(projects)
          .values({ name: `pfs-${suffix}`, brief: 'b', genre: 'other', templateKey: 'easy-video', status: 'draft', tags: '[]', settings: '{}', createdAt: t, updatedAt: t })
          .returning()
        const [session] = await db
          .insert(creationSessions)
          .values({ projectId: project!.id, requestKey: `pfs${suffix}`, status: 'draft', planRevision: 1, runHistory: '[]', agentMode, runtimeVersion: 1, createdAt: t, updatedAt: t })
          .returning()
        return { sessionId: session!.id, projectId: project!.id }
      }
      /** 旧版写入口的退场拒绝：打真实 HTTP 入口，取回状态码与统一错误体 */
      const retiredPost = async (path: string): Promise<{ status: number; code: string; message: string }> => {
        const res = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
        const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } }
        return { status: res.status, code: String(body.error?.code ?? ''), message: String(body.error?.message ?? '') }
      }
      const writeFace = async (): Promise<string> =>
        JSON.stringify({
          runs: (await db.select({ id: pipelineRuns.id }).from(pipelineRuns)).length,
          messages: (await db.select({ id: creationMessages.id }).from(creationMessages)).length,
        })
      const listConfirmable = async (sessionId: number): Promise<boolean | null> => {
        const row = (await pageCreationSessions()).items.find((s) => s.id === sessionId)
        return row ? row.confirmable : null
      }

      await seedEndpoints()

      // ========== 旧版会话写入口退场：确认开工与刷新预检统一 410 easy_retired，且对库零副作用 ==========
      // 原先这三条腿靠旧版规划消息把 legacy 会话推成「收到 plan 后回落 draft」，再打服务层确认/刷新预检入口；
      // 消息写侧与刷新预检写侧已随批准链退场，运行时不再有触发者，故方案落库那半段摘除，只钉仍可达的真实入口行为。
      const legacy = await newSession(null)
      const legacyBefore = await writeFace()
      const legacyRow = await sessionRow(legacy.sessionId)
      const legacyDetail = await creationDetail(legacy.sessionId)
      const legacyConfirm = await retiredPost(`/api/v1/creation-sessions/${legacy.sessionId}/confirm`)
      const legacyPreflight = await retiredPost(`/api/v1/creation-sessions/${legacy.sessionId}/preflight`)
      const legacyMessages = await retiredPost(`/api/v1/creation-sessions/${legacy.sessionId}/messages`)
      check(legacyConfirm.status === 410 && legacyConfirm.code === 'easy_retired' && legacyConfirm.message.includes('批准链已下线'), `确认开工入口已下线：HTTP 410 easy_retired 携中文退场说明（实得 ${legacyConfirm.status}/${legacyConfirm.code}）`)
      check(legacyPreflight.status === 410 && legacyPreflight.code === 'easy_retired', `刷新预检入口已下线：HTTP 410 easy_retired（实得 ${legacyPreflight.status}/${legacyPreflight.code}）`)
      check(legacyMessages.status === 410 && legacyMessages.code === 'easy_retired', `旧版发消息入口已下线：HTTP 410 easy_retired（实得 ${legacyMessages.status}/${legacyMessages.code}）`)
      check((await writeFace()) === legacyBefore && legacyRow.status === 'draft' && legacyRow.plan === null && legacyRow.preflight === null && legacyDetail.sideCards.every((c) => c.key !== 'decisionCard'), '退场拒绝零副作用：不新建 run、不落消息，会话仍草稿且无方案/预检/决策卡')
      check((await listConfirmable(legacy.sessionId)) === false && legacyDetail.session.hasExecutable === false && legacyDetail.session.confirmable === false, '历史无方案会话不再可执行/可确认：详情与列表两侧标记一致为假')

      // ========== route 决策两态：未过不可确认、通过可确认 ==========
      const catalog = buildTemplateCatalog()
      check(catalog.some((t) => t.key === 'quick-video') && catalog.some((t) => t.key === 'photo-montage'), 'Agent 决策夹具：模板目录含 quick-video 与 photo-montage')
      /**
       * 历史 Agent 决策行的落库形状：决策由归一层当场给出（保证读侧宽容 schema 真解析得动），
       * 预检结论与状态列按退场前「结构闸通过→ready、未过→draft」的口径直接落列——决策落库写入口已随
       * 批准链删除，运行时不再有触发者，这里只布置读侧真正会面对的两种存量行。
       */
      const seedDecisionRow = async (templateKey: string, pf: { ready: boolean; issues?: Array<{ code: string; message: string }> }): Promise<number> => {
        const base = await newSession(1)
        const decision = normalizeAgentReply({ kind: 'route', mode: 'template', message: '走模板', rationale: '探针历史行', templateRun: { templateKey } } as never, catalog, { sessionId: base.sessionId, allowedAssetIds: new Set<number>() })
        if (!decision) throw new Error('探针夹具：route 决策须归一成功，否则布置不出读侧要面对的存量行')
        await db
          .update(creationSessions)
          .set({
            status: pf.ready ? 'ready' : 'draft',
            decision: JSON.stringify(decision),
            decisionHash: hashJson(decision),
            preflight: JSON.stringify(pf),
            planRevision: 1,
            error: null,
            updatedAt: Date.now(),
          })
          .where(eq(creationSessions.id, base.sessionId))
        return base.sessionId
      }
      // 两条腿只差预检结论与状态列，其余同形：可确认标记的差异只能来自预检两态，不来自夹具本身
      const FAIL_REASON_A = '模板 quick-video 缺少必填的创意输入 '
      const FAIL_REASON_B = '模板版本与可调度目录不一致'
      const agentFailId = await seedDecisionRow('quick-video', {
        ready: false,
        issues: [
          { code: 'route_input_invalid', message: FAIL_REASON_A },
          { code: 'template_drift', message: FAIL_REASON_B },
        ],
      })
      const agentFailRow = await sessionRow(agentFailId)
      const agentFailPf = JSON.parse(agentFailRow.preflight ?? 'null') as { ready?: boolean } | null
      const agentFailConfirmable = await listConfirmable(agentFailId)
      const agentFailDetail = await creationDetail(agentFailId)
      const agentFailCard = agentFailDetail.sideCards.find((c) => c.key === 'decisionCard')
      check(agentFailRow.status === 'draft' && agentFailPf?.ready === false && agentFailConfirmable === false && agentFailDetail.session.hasExecutable === true && agentFailCard?.props.confirmable === false, '历史决策行·预检未过：列表与详情的可确认标记一致为假，但决策仍读得出（hasExecutable 为真）')
      check(agentFailCard?.props.reason === `${FAIL_REASON_A.trim()}；${FAIL_REASON_B}`, '决策卡原因逐字带出落库的预检意见：多条按落库顺序以；拼接、首尾空白已去掉')

      const agentPassId = await seedDecisionRow('photo-montage', { ready: true, issues: [] })
      const agentPassRow = await sessionRow(agentPassId)
      const agentPassPf = JSON.parse(agentPassRow.preflight ?? 'null') as { ready?: boolean } | null
      const agentPassConfirmable = await listConfirmable(agentPassId)
      const agentPassDetail = await creationDetail(agentPassId)
      const agentPassCard = agentPassDetail.sideCards.find((c) => c.key === 'decisionCard')
      check(agentPassRow.status === 'ready' && agentPassPf?.ready === true && agentPassConfirmable === true && agentPassCard?.props.confirmable === true && agentPassCard.props.reason === null && agentPassDetail.session.hasExecutable === true && agentPassDetail.session.confirmable === true, '历史决策行·预检通过（阳性对照）：ready 态下列表/详情/决策卡三处可确认标记一致为真、原因为空')

      // ========== 无方案 draft 仍出引导/澄清卡 ==========
      const noPlan = await newSession(null)
      const noPlanDetail = await creationDetail(noPlan.sessionId)
      check(noPlanDetail.session.status === 'draft' && noPlanDetail.session.hasExecutable === false && noPlanDetail.sideCards.length === 1 && noPlanDetail.sideCards[0]?.key === 'guide', '无方案草稿会话仍出引导卡（不误出方案卡/决策卡）')
      const clarifying = await newSession(null)
      await db.insert(creationMessages).values({
        sessionId: clarifying.sessionId,
        role: 'assistant',
        content: '还需要补充信息。',
        payload: JSON.stringify({ kind: 'clarify', questions: ['希望多长？'] }),
        createdAt: Date.now(),
      })
      const clarifyDetail = await creationDetail(clarifying.sessionId)
      check(clarifyDetail.session.hasExecutable === false && clarifyDetail.sideCards.length === 1 && clarifyDetail.sideCards[0]?.key === 'clarify', '无方案且待补充的草稿会话仍出澄清卡')
    },
    'web-structure': async () => {
      const web = (...parts: string[]): string => join(REPO_ROOT, 'apps', 'web', 'src', ...parts)
      const utilSrc = readFileSync(web('lib', 'audio-candidates.ts'), 'utf8')
      const fetchSurfaces = [
        {
          name: 'ComposeSettingsModal.vue',
          src: readFileSync(web('components', 'run', 'ComposeSettingsModal.vue'), 'utf8'),
        },
        {
          name: 'use-compose-input-rework.ts',
          src: readFileSync(web('components', 'run', 'compose-input-rework', 'use-compose-input-rework.ts'), 'utf8'),
        },
        {
          name: 'ShotSfxModal.vue',
          src: readFileSync(web('components', 'shot', 'ShotSfxModal.vue'), 'utf8'),
        },
      ]
      const reworkModalSrc = readFileSync(web('components', 'run', 'compose-input-rework', 'ComposeInputReworkModal.vue'), 'utf8')
      const literalCount = (s: string): number => (s.match(/purpose\s*===\s*['"]bgm['"]/g) ?? []).length
      check(literalCount(utilSrc) === 1 && fetchSurfaces.every((f) => literalCount(f.src) === 0), '候选过滤谓词 purpose===bgm 只在共享工具中出现一次，各候选面不重复字面量')
      const bindingFnBody = utilSrc.match(/export function isBgmBindingAsset\([\s\S]*?\n\}/)?.[0] ?? ''
      check(/purpose\s*===\s*['"]bgm['"]/.test(bindingFnBody) && bindingFnBody.includes('source_asset_id') && /Number\.isSafeInteger|Number\(/.test(bindingFnBody) && />\s*0/.test(bindingFnBody), 'web 绑定行谓词同时要求 purpose=bgm 与合法正整数 params.source_asset_id（与服务端身份凭据同源）')
      const audioCandidatesMod = (await import(pathToFileURL(web('lib', 'audio-candidates.ts')).href)) as {
        isBgmBindingAsset: (asset: { purpose?: string; params?: Record<string, unknown> | null } | null | undefined) => boolean
        filterAudioCandidates: <T extends { id: number; purpose?: string; params?: Record<string, unknown> | null }>(items: readonly T[]) => { candidates: T[]; hiddenBgmBindings: number }
      }
      const legacyNull = { id: 1, purpose: 'bgm', params: null }
      const legacyEmpty = { id: 2, purpose: 'bgm', params: {} }
      const legacyZero = { id: 3, purpose: 'bgm', params: { source_asset_id: 0 } }
      const legacyStr = { id: 4, purpose: 'bgm', params: { source_asset_id: '7' } }
      const bindingRow = { id: 5, purpose: 'bgm', params: { source_asset_id: 7 } }
      const sourceRow = { id: 6, purpose: 'source', params: { source_asset_id: 7 } }
      const filteredWeb = audioCandidatesMod.filterAudioCandidates([legacyNull, legacyEmpty, legacyZero, legacyStr, bindingRow, sourceRow])
      check(audioCandidatesMod.isBgmBindingAsset(legacyNull) === false && audioCandidatesMod.isBgmBindingAsset(legacyEmpty) === false && audioCandidatesMod.isBgmBindingAsset(legacyZero) === false && audioCandidatesMod.isBgmBindingAsset(legacyStr) === false && audioCandidatesMod.isBgmBindingAsset(bindingRow) === true && audioCandidatesMod.isBgmBindingAsset(sourceRow) === false && filteredWeb.hiddenBgmBindings === 1 && filteredWeb.candidates.map((x) => x.id).join(',') === '1,2,3,4,6', 'web 过滤判定与服务端同源：仅 purpose=bgm 且 params.source_asset_id 为合法正整数的绑定行才从候选清单隐藏，无回指历史 bgm 行保持可见可选')
      check(fetchSurfaces.every((f) => (f.src.match(/filterAudioCandidates\(/g) ?? []).length === 1) && fetchSurfaces.every((f) => !f.src.includes('purpose ===')), '全部音频候选取数面均调用同一过滤工具而非自行实现')
      check([fetchSurfaces[0]!.src, fetchSurfaces[2]!.src, reworkModalSrc].every((s) => s.includes('audioCandidatesEmptyHint(')) && [fetchSurfaces[0]!.src, fetchSurfaces[2]!.src, reworkModalSrc].every((s) => s.includes('hiddenBgmBindings')), '候选过滤后为空时统一走共享中文空态文案（含隐藏绑定行计数）')
      check(fetchSurfaces[0]!.src.includes('isBgmBindingAsset(bgm.value)') && fetchSurfaces[2]!.src.includes('isBgmBindingAsset(current.value)') && fetchSurfaces[1]!.src.includes('isBgmBindingAsset(bgmRes.bgm)') && fetchSurfaces[1]!.src.includes('isBindingRow: isBgmBindingAsset(x.asset)') && reworkModalSrc.includes('baseBgm.isBindingRow') && reworkModalSrc.includes('s.isBindingRow'), '已选中的历史绑定行在三处界面均可见且标明保留当前选择')
    },
  },
})
