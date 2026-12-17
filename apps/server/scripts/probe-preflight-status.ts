/**
 * 探针（预检未过时 ready 态的唯一判定与三写入口收敛）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-preflight-status.ts
 *
 * 隔离策略：isolatedEnv('preflight-status', { bridge: ['prompts'] }) 一次性临时目录（独立 studio.db + workspace），
 * 必须先于任何 src 动态 import；模板只读拷贝进隔离区，LLM 走离线桩，engine.startRun 打桩，零网络零付费。
 *
 * 行为契约：
 * - 预检未通过：方案落库后会话不是 ready，确认可确认标记为假，开工被拒且文案与预检问题同义；
 * - 预检通过：会话 ready、可确认标记为真、开工成功；
 * - 刷新预检遇到配置转不过时降级且不会自动升回，只有用户显式重新规划才恢复 ready；
 * - 旧规划写入口与 Agent 决策写入口对同一通过/失败结论给出一致状态。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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

function makePlan() {
  return {
    title: '预检状态探针短片',
    summary: '两段说明状态判定',
    genre: 'science' as const,
    duration: 30,
    aspectRatio: '9:16' as const,
    language: 'zh-CN' as const,
    mode: 'slideshow' as const,
    style: '轻松科普',
    script: '第一段。\n第二段。',
    lines: [
      { id: 'l1', text: '第一段' },
      { id: 'l2', text: '第二段' },
    ],
    shots: [
      {
        id: 's1',
        duration: 15,
        image_prompt: '特写一',
        motion_prompt: '缓推',
        lines: ['l1'],
      },
      {
        id: 's2',
        duration: 15,
        image_prompt: '特写二',
        motion_prompt: '缓推',
        lines: ['l2'],
      },
    ],
  }
}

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
      const { apiConfigs, creationSessions } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { createSession, refreshPreflight, sendCreationMessage } = await import('../src/services/creation-chat/planning')
      const { confirmCreation } = await import('../src/services/creation-chat/execution')
      const { listCreationSessions, sessionRow } = await import('../src/services/creation-chat/store')
      const { buildTemplateCatalog } = await import('../src/services/creation-chat/agent/template-catalog')
      const { persistRouteDecision } = await import('../src/services/creation-chat/agent-run')
      const { registerAsset, relPathOf, absPathOf } = await import('../src/services/storage')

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
      const seedEndpoints = async (withImage: boolean): Promise<void> => {
        for (const kind of ['llm', 'audio', 'image', 'video', 'music'] as const) await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, kind))
        await insertConfig({
          name: 'llm',
          providerKey: 'deepseek_llm',
          serviceType: 'llm',
          model: 'probe-llm',
          pricing: '{"tokens_in":2,"tokens_out":8}',
        })
        await insertConfig({
          name: 'audio',
          providerKey: 'openai_audio',
          serviceType: 'audio',
          model: 'probe-tts',
          extra: { voice: 'alloy' },
          pricing: '{"char":0.1}',
        })
        if (withImage)
          await insertConfig({
            name: 'image',
            providerKey: 'openai_image',
            serviceType: 'image',
            model: 'probe-img',
            pricing: '{"image":0.1}',
          })
      }
      const seedAudioCandidate = async (projectId: number): Promise<void> => {
        const rel = relPathOf(projectId, 'audio', 'probe-bgm.mp3')
        mkdirSync(join(absPathOf(rel), '..'), { recursive: true })
        writeFileSync(absPathOf(rel), Buffer.from('ID3 probe bgm placeholder'))
        await registerAsset(projectId, {
          name: 'probe-bgm.mp3',
          kind: 'audio',
          purpose: 'source',
          relPath: rel,
          ext: 'mp3',
          mime: 'audio/mpeg',
          fileSize: 27,
          tags: [],
          params: {},
        })
      }
      const newPlanningSession = async (legacy: boolean): Promise<{ sessionId: number; projectId: number }> => {
        const created = await createSession({
          content: '做一条短片。',
          requestKey: `pfs${Date.now()}${Math.random().toString(36).slice(2, 7)}`,
          deferPlanning: true,
        })
        const sessionId = created.session.id
        if (legacy) await db.update(creationSessions).set({ agentMode: null }).where(eq(creationSessions.id, sessionId))
        await seedAudioCandidate(created.session.projectId)
        return { sessionId, projectId: created.session.projectId }
      }
      const errOf = async (
        fn: () => Promise<unknown>,
      ): Promise<{
        code: string
        message: string
        status?: number
        threw: boolean
      }> => {
        try {
          await fn()
          return { code: '', message: '未抛错', threw: false }
        } catch (e) {
          const err = e as { code?: string; message: string; status?: number }
          return {
            code: String(err.code ?? ''),
            message: err.message,
            ...(err.status !== undefined ? { status: err.status } : {}),
            threw: true,
          }
        }
      }
      const listConfirmable = async (sessionId: number): Promise<boolean | null> => {
        const row = (await listCreationSessions()).find((s) => s.id === sessionId)
        return row ? row.confirmable : null
      }

      // ========== 预检未通过：真实规划入口落库后状态不是 ready，开工被同一句预检问题拒绝 ==========
      await seedEndpoints(false)
      llmContent = JSON.stringify({
        kind: 'plan',
        message: '方案已生成',
        plan: makePlan(),
      })
      const failed = await newPlanningSession(true)
      await sendCreationMessage(failed.sessionId, {
        content: '做一条短片。',
        requestKey: `pfsfail${Date.now()}`,
      })
      const failedRow = await sessionRow(failed.sessionId)
      const failedPf = JSON.parse(failedRow.preflight ?? 'null') as {
        ready?: boolean
        issues?: Array<{ code: string; message: string }>
      } | null
      const missingImage = failedPf?.issues?.find((i) => i.code === 'missing_image')
      check(failedRow.status === 'draft' && failedPf?.ready === false && !!missingImage, `预检未过方案落库后会话为非 ready（实得 ${failedRow.status}）且预检记录 ready=false / missing_image`)
      check((await listConfirmable(failed.sessionId)) === false, '预检未过方案在会话列表中的可确认标记为假')
      const { creationDetail } = await import('../src/services/creation-chat/store')
      const failedDetail = await creationDetail(failed.sessionId)
      const failedCard = failedDetail.sideCards.find((c) => c.key === 'planCard')
      check(failedDetail.session.status === 'draft' && failedDetail.sideCards.length === 1 && failedCard?.props.confirmable === false && typeof failedCard?.props.reason === 'string' && failedCard.props.reason.includes(missingImage?.message ?? '') && failedDetail.session.hasExecutable === true && failedDetail.session.confirmable === false, '预检未过方案在会话详情中保留方案卡（不可确认）并携预检中文原因')
      const refuse = await errOf(() =>
        confirmCreation(failed.sessionId, {
          planRevision: failedRow.planRevision,
          planHash: failedRow.planHash,
          idempotencyKey: `pfsrefuse${Date.now()}`,
          acceptUnpriced: true,
        }),
      )
      check(refuse.threw && refuse.status === 409 && refuse.code === missingImage?.code && refuse.message === missingImage?.message, `预检未过开工被拒：HTTP 409，拒绝码与文案同源于预检问题（实得 ${refuse.status}/${refuse.code}）`)

      // ========== 预检通过：同一规划入口 ready、可确认、开工成功 ==========
      await seedEndpoints(true)
      const passed = await newPlanningSession(true)
      await sendCreationMessage(passed.sessionId, {
        content: '做一条短片。',
        requestKey: `pfspass${Date.now()}`,
      })
      const passedRow = await sessionRow(passed.sessionId)
      const passedPf = JSON.parse(passedRow.preflight ?? 'null') as {
        ready?: boolean
      } | null
      check(passedRow.status === 'ready' && passedPf?.ready === true, '预检通过方案落库后会话 ready 且预检记录 ready=true')
      check((await listConfirmable(passed.sessionId)) === true, '预检通过方案在会话列表中的可确认标记为真')
      const passedDetail = await creationDetail(passed.sessionId)
      const passedCard = passedDetail.sideCards.find((c) => c.key === 'planCard')
      check(passedCard?.props.confirmable === true, '预检通过方案在会话详情中的方案卡可确认标记为真')
      const legacyPassConfirmable = await listConfirmable(passed.sessionId)
      const started = await confirmCreation(passed.sessionId, {
        planRevision: passedRow.planRevision,
        planHash: passedRow.planHash,
        idempotencyKey: `pfsstart${Date.now()}`,
        acceptUnpriced: true,
      })
      const startedRow = await sessionRow(passed.sessionId)
      check(started.runId > 0 && startedRow.status === 'started' && startedRow.runId === started.runId, '预检通过方案开工成功并进入 started 态')

      // ========== 刷新预检：配置变化转不过时降级，且不会自动升回 ==========
      const refreshCase = await newPlanningSession(true)
      await sendCreationMessage(refreshCase.sessionId, {
        content: '做一条短片。',
        requestKey: `pfsrefresh${Date.now()}`,
      })
      const readyBefore = await sessionRow(refreshCase.sessionId)
      check(readyBefore.status === 'ready', '刷新预检夹具：初始规划通过处于 ready 态')
      await seedEndpoints(false)
      const degraded = await refreshPreflight(refreshCase.sessionId)
      const degradedRow = await sessionRow(refreshCase.sessionId)
      const degradedPf = JSON.parse(degradedRow.preflight ?? 'null') as {
        ready?: boolean
        issues?: Array<{ code: string; message: string }>
      } | null
      const degradedIssue = degradedPf?.issues?.find((i) => i.code === 'missing_image')
      const degradedCard = degraded.sideCards.find((c) => c.key === 'planCard')
      check(degradedRow.status === 'draft' && degradedPf?.ready === false && !!degradedIssue && degraded.session.status === 'draft' && degraded.session.hasExecutable === true && degraded.session.confirmable === false && degradedCard?.props.confirmable === false && typeof degradedCard?.props.reason === 'string' && degradedCard.props.reason.includes(degradedIssue.message) && (await listConfirmable(refreshCase.sessionId)) === false, '刷新预检转不过时降级为非 ready（记录、详情、方案卡原因、可确认标记同步）')
      await seedEndpoints(true)
      const reRefresh = await errOf(() => refreshPreflight(refreshCase.sessionId))
      const afterReRefresh = await sessionRow(refreshCase.sessionId)
      check(reRefresh.threw && reRefresh.code === 'not_ready' && reRefresh.status === 409 && afterReRefresh.status === 'draft', '配置修复后刷新预检不会自动升回 ready（仍非 ready 且刷新被拒 not_ready）')
      llmContent = JSON.stringify({
        kind: 'plan',
        message: '重新规划方案',
        plan: makePlan(),
      })
      await sendCreationMessage(refreshCase.sessionId, {
        content: '按修复后的配置重新规划。',
        requestKey: `pfsreplan${Date.now()}`,
      })
      const replanned = await sessionRow(refreshCase.sessionId)
      const replannedPf = JSON.parse(replanned.preflight ?? 'null') as {
        ready?: boolean
      } | null
      check(replanned.status === 'ready' && replannedPf?.ready === true && (await listConfirmable(refreshCase.sessionId)) === true, '用户显式重新规划后才恢复 ready 与可确认')

      // ========== 两写入口对照：旧规划入口与 Agent 决策入口对同一夹具给出一致状态 ==========
      const catalog = buildTemplateCatalog()
      check(catalog.some((t) => t.key === 'quick-video') && catalog.some((t) => t.key === 'photo-montage'), 'Agent 决策夹具：模板目录含 quick-video 与 photo-montage')
      const newAgentPlanningRow = async (): Promise<{
        sessionId: number
        claimed: Awaited<ReturnType<typeof sessionRow>>
      }> => {
        const created = await createSession({
          content: '走模板执行。',
          requestKey: `pfsagent${Date.now()}${Math.random().toString(36).slice(2, 7)}`,
          deferPlanning: true,
        })
        const sessionId = created.session.id
        await db
          .update(creationSessions)
          .set({
            status: 'planning',
            agentMode: 1,
            planRevision: 1,
            plan: null,
            planHash: null,
            preflight: null,
            decision: null,
            decisionHash: null,
            error: null,
            updatedAt: Date.now(),
          })
          .where(eq(creationSessions.id, sessionId))
        return { sessionId, claimed: await sessionRow(sessionId) }
      }
      const agentFail = await newAgentPlanningRow()
      await persistRouteDecision(
        agentFail.sessionId,
        agentFail.claimed,
        {
          kind: 'route',
          roleKey: 'planner',
          mode: 'template',
          message: '走快速视频模板',
          rationale: '缺少必填创意输入',
          templateRun: { templateKey: 'quick-video' },
        } as never,
        catalog,
        { sessionId: agentFail.sessionId, allowedAssetIds: new Set<number>() },
      )
      const agentFailRow = await sessionRow(agentFail.sessionId)
      const agentFailPf = JSON.parse(agentFailRow.preflight ?? 'null') as {
        ready?: boolean
        issues?: Array<{ code: string; message: string }>
      } | null
      const agentFailIssue = agentFailPf?.issues?.find((i) => i.code === 'route_input_invalid')
      const agentFailConfirmable = await listConfirmable(agentFail.sessionId)
      const agentFailDetail = await creationDetail(agentFail.sessionId)
      const agentFailCard = agentFailDetail.sideCards.find((c) => c.key === 'decisionCard')
      check(agentFailRow.status === 'draft' && agentFailPf?.ready === false && !!agentFailIssue && agentFailConfirmable === false && agentFailDetail.session.hasExecutable === true && agentFailCard?.props.confirmable === false && typeof agentFailCard?.props.reason === 'string' && agentFailCard.props.reason.includes(agentFailIssue.message), 'Agent 决策入口：结构预检未过时落库为非 ready，决策卡不可确认且携预检中文原因')
      check(agentFailRow.status === failedRow.status && agentFailConfirmable === (await listConfirmable(failed.sessionId)), '两写入口对照（未过）：旧规划入口与 Agent 决策入口落库状态一致')

      const agentPass = await newAgentPlanningRow()
      await persistRouteDecision(
        agentPass.sessionId,
        agentPass.claimed,
        {
          kind: 'route',
          roleKey: 'planner',
          mode: 'template',
          message: '走混剪模板',
          rationale: '无需必填输入',
          templateRun: { templateKey: 'photo-montage' },
        } as never,
        catalog,
        { sessionId: agentPass.sessionId, allowedAssetIds: new Set<number>() },
      )
      const agentPassRow = await sessionRow(agentPass.sessionId)
      const agentPassPf = JSON.parse(agentPassRow.preflight ?? 'null') as {
        ready?: boolean
      } | null
      const agentPassConfirmable = await listConfirmable(agentPass.sessionId)
      check(agentPassRow.status === 'ready' && agentPassPf?.ready === true && agentPassConfirmable === true, 'Agent 决策入口：结构预检通过时落库为 ready 且可确认标记为真')
      check(agentPassRow.status === passedRow.status && agentPassConfirmable === legacyPassConfirmable, '两写入口对照（通过）：旧规划入口与 Agent 决策入口落库状态一致')
      const agentPassDetail = await creationDetail(agentPass.sessionId)
      const agentPassCard = agentPassDetail.sideCards.find((c) => c.key === 'decisionCard')
      check(agentPassCard?.props.confirmable === true && agentPassCard.props.reason === null && agentPassDetail.session.hasExecutable === true && agentPassDetail.session.confirmable === true, 'Agent 决策入口：预检通过时详情决策卡可确认标记为真且无待完善原因')

      // ========== 无方案 draft 仍出引导/澄清卡；已有 run 态不受卡片分派调整影响 ==========
      const noPlan = await newPlanningSession(true)
      const noPlanDetail = await creationDetail(noPlan.sessionId)
      check(noPlanDetail.session.status === 'draft' && noPlanDetail.session.hasExecutable === false && noPlanDetail.sideCards.length === 1 && noPlanDetail.sideCards[0]?.key === 'guide', '无方案草稿会话仍出引导卡（不误出方案卡/决策卡）')
      const clarifying = await newPlanningSession(true)
      const { creationMessages } = await import('../src/db/schema')
      await db.insert(creationMessages).values({
        sessionId: clarifying.sessionId,
        role: 'assistant',
        content: '还需要补充信息。',
        payload: JSON.stringify({ kind: 'clarify', questions: ['希望多长？'] }),
        createdAt: Date.now(),
      })
      const clarifyDetail = await creationDetail(clarifying.sessionId)
      check(clarifyDetail.session.hasExecutable === false && clarifyDetail.sideCards.length === 1 && clarifyDetail.sideCards[0]?.key === 'clarify', '无方案且待补充的草稿会话仍出澄清卡')
      const startedDetail = await creationDetail(passed.sessionId)
      check(startedDetail.session.status === 'started' && startedDetail.sideCards.some((c) => c.key === 'progress') && startedDetail.sideCards.every((c) => c.key !== 'planCard' && c.key !== 'decisionCard'), '已有 run 的会话维持 run 态卡片流，不回到方案卡/决策卡')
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
        {
          name: 'AssetPickerModal.vue',
          src: readFileSync(web('views', 'easy-create', 'AssetPickerModal.vue'), 'utf8'),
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
      check([fetchSurfaces[0]!.src, fetchSurfaces[2]!.src, fetchSurfaces[3]!.src, reworkModalSrc].every((s) => s.includes('audioCandidatesEmptyHint(')) && [fetchSurfaces[0]!.src, fetchSurfaces[2]!.src, reworkModalSrc].every((s) => s.includes('hiddenBgmBindings')), '候选过滤后为空时统一走共享中文空态文案（含隐藏绑定行计数）')
      check(fetchSurfaces[0]!.src.includes('isBgmBindingAsset(bgm.value)') && fetchSurfaces[2]!.src.includes('isBgmBindingAsset(current.value)') && fetchSurfaces[1]!.src.includes('isBgmBindingAsset(bgmRes.bgm)') && fetchSurfaces[1]!.src.includes('isBindingRow: isBgmBindingAsset(x.asset)') && reworkModalSrc.includes('baseBgm.isBindingRow') && reworkModalSrc.includes('s.isBindingRow'), '已选中的历史绑定行在三处界面均可见且标明保留当前选择')

      const chatSrc = readFileSync(web('lib', 'types', 'creation-chat.ts'), 'utf8')
      const fnBody = (name: string, src: string): string => {
        const m = src.match(new RegExp(`export function ${name}\\([\\s\\S]*?\\n\\}`))
        return m ? m[0] : ''
      }
      const pendingBody = fnBody('isPendingConfiguration', chatSrc)
      const labelBody = fnBody('creationStatusLabel', chatSrc)
      const toneBody = fnBody('creationStatusTone', chatSrc)
      check((chatSrc.match(/export function isPendingConfiguration\(/g) ?? []).length === 1 && pendingBody.includes('hasExecutable && !confirmable') && !pendingBody.includes("'ready'") && labelBody.includes('isPendingConfiguration(status, hasExecutable, confirmable)') && toneBody.includes('isPendingConfiguration(status, hasExecutable, confirmable)') && !labelBody.includes("status === 'ready'") && (chatSrc.match(/return '待完善配置'/g) ?? []).length === 1, '「待完善配置」文案与色调共用唯一判定表达式（有可执行方案且不可确认），不退回 status===ready')
      check(chatSrc.includes('hasExecutable: boolean') && chatSrc.includes('confirmable: boolean') && (chatSrc.match(/hasExecutable: boolean/g) ?? []).length >= 2, '会话详情与列表类型均带 hasExecutable/confirmable 字段供徽标调用方取值')
      const detailSrc = readFileSync(web('views', 'easy-create', 'detail.vue'), 'utf8')
      const indexSrc = readFileSync(web('views', 'easy-create', 'index.vue'), 'utf8')
      check((detailSrc.match(/creationStatusLabel\(/g) ?? []).length === 1 && (detailSrc.match(/creationStatusTone\(/g) ?? []).length === 1 && /creationStatusLabel\([\s\S]{0,160}?hasExecutable\.value/.test(detailSrc) && /creationStatusTone\([\s\S]{0,160}?hasExecutable\.value/.test(detailSrc) && (indexSrc.match(/creationStatusTone\(/g) ?? []).length === 2 && (indexSrc.match(/creationStatusLabel\(/g) ?? []).length === 1 && (indexSrc.match(/creationStatusTone\([\s\S]{0,160}?c\.hasExecutable/g) ?? []).length === 2 && /creationStatusLabel\([\s\S]{0,160}?c\.hasExecutable/.test(indexSrc) && !/creationStatusLabel\([\s\S]{0,80}?status === 'ready'/.test(detailSrc), '徽标文案与色调全部调用点同批传入 hasExecutable/confirmable（无遗留旧签名调用）')
    },
  },
})
