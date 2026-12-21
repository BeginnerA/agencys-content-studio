/**
 * 轻松创作「创作过程」反馈可见性六缺口探针——离线零付费、隔离数据目录。
 * 覆盖：规划建 run 即盖 session.runId（含失败清空反例）/ planning 有 run 侧栏进度卡 /
 * easy-create 房间 join-leave 事件序列（保留轮询与 studioOn）/ 成果墙空态分流 /
 * agent 工具步骤标题人话映射（含真实 bind_bgm 落库步骤行）/ 交付消息只落可核验事实。
 * 手动执行：cd apps/server && npx tsx scripts/probe-feedback-visibility.ts
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import vm from 'node:vm'
import { isolatedEnv, makeChecker, runSections, REPO_ROOT } from './probe-lib'

const { cleanup } = isolatedEnv('feedback-visibility', { bridge: ['templates', 'prompts'] })
const SECTIONS = ['run-binding', 'side-cards', 'socket-rooms', 'artifacts-empty', 'tool-titles', 'delivery-summary', 'review-19'] as const

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-feedback-visibility')
const checker = makeChecker(log)
const check = checker.check

const webRequire = createRequire(join(REPO_ROOT, 'apps/web/package.json'))
const tsLib = webRequire('typescript') as {
  ModuleKind: { CommonJS: number }
  ScriptTarget: { ES2022: number }
  transpileModule: (src: string, opts: unknown) => { outputText: string }
}

function loadWeb<T>(relPath: string, stubs: Record<string, unknown>): T {
  const filename = join(REPO_ROOT, 'apps/web/src', relPath)
  const source = readFileSync(filename, 'utf8')
  const emitted = tsLib.transpileModule(source, {
    compilerOptions: { module: tsLib.ModuleKind.CommonJS, target: tsLib.ScriptTarget.ES2022 },
    fileName: filename,
  }).outputText
  const moduleObj = { exports: {} as Record<string, unknown> }
  const context: Record<string, unknown> = {
    module: moduleObj,
    exports: moduleObj.exports,
    window: {},
    console,
    require: (id: string): unknown => {
      if (id in stubs) return stubs[id]
      throw new Error(`探针未桩化依赖 ${id}（来自 ${relPath}）`)
    },
  }
  vm.runInContext(emitted, vm.createContext(context), { filename })
  return moduleObj.exports as T
}

let sequence = 0
type LoopSummary = {
  termination: 'delivered'
  goal: string
  max_steps: number
  steps: number
  rounds: number
  model_calls: number
  delivery: { asset_ids: number[]; summary: string } | null
  tool_events: Array<Record<string, unknown>>
  budget_block: null
  error: null
}

const baseSummary = (assetId: number, summary = 'delivery'): LoopSummary => ({
  termination: 'delivered',
  goal: 'probe-feedback',
  max_steps: 20,
  steps: 2,
  rounds: 2,
  model_calls: 2,
  delivery: { asset_ids: [assetId], summary },
  tool_events: [],
  budget_block: null,
  error: null,
})

await runSections({
  log,
  title: 'FEEDBACK-VISIBILITY',
  checker,
  cleanup,
  sections: SECTIONS,
  registry: async () => {
    const { initDb } = await import('../src/db')
    await initDb()
  },
  runners: {
    'run-binding': async () => {
      const { db } = await import('../src/db')
      const { creationSessions, pipelineRuns, pipelineSteps, projects } = await import('../src/db/schema')
      const { bindPlanningSessionRun, persistAgentLoopFailure } = await import('../src/services/creation-chat/planning-agent-delivery')
      const { creationDetail } = await import('../src/services/creation-chat/store')
      const { eq } = await import('drizzle-orm')
      const t = Date.now()
      const [project] = await db
        .insert(projects)
        .values({ name: `fb-bind-${++sequence}`, genre: 'other', templateKey: 'easy-video', status: 'draft', brief: 'b', tags: '[]', settings: '{}', createdAt: t, updatedAt: t })
        .returning()
      const [run] = await db.insert(pipelineRuns).values({ projectId: project!.id, templateKey: 'agent-loop', chainKind: 'route', status: 'running', input: '{}', templateSnapshot: '{}', createdAt: t, updatedAt: t }).returning()
      const [session] = await db
        .insert(creationSessions)
        .values({ projectId: project!.id, requestKey: `fb-bind-${++sequence}-${t}`, status: 'planning', agentMode: 1, planRevision: 1, runHistory: '[]', createdAt: t, updatedAt: t })
        .returning()
      check((await creationDetail(session!.id)).progress === null, '未绑定 runId 前读面 projection=null（复现原断点）')
      await bindPlanningSessionRun(session!.id, run!.id)
      await db.insert(pipelineSteps).values({ runId: run!.id, seq: 1, stepKey: 'generate_text:turn1', actionKey: 'ai_text', title: 'AI 写文本', status: 'running', createdAt: t, updatedAt: t })
      const detail = await creationDetail(session!.id)
      check(detail.session.runId === run!.id && detail.progress?.runId === run!.id && detail.progress.steps.length === 1 && detail.progress.steps[0]?.status === 'running', '建 run 即盖 session.runId：下一次读面拿到该 run 步骤态（不再 projection=null）')
      check(detail.sideCards.some((c) => c.key === 'planning') && detail.sideCards.some((c) => c.key === 'progress'), '规划中侧栏可读：planning 卡 + 真实步骤 progress 卡')
      const claimed = (await db.select().from(creationSessions).where(eq(creationSessions.id, session!.id)))[0]!
      await persistAgentLoopFailure({ sessionId: session!.id, claimed, run: run!, runSummary: baseSummary(0), termination: 'model_error', error: 'probe failure' })
      const afterFail = await creationDetail(session!.id)
      check(afterFail.session.status === 'draft' && afterFail.session.runId === null && afterFail.progress === null, '失败路径清空 runId 且读面不再指向失效 run（无悬空 runId）')
      const [draftSession] = await db
        .insert(creationSessions)
        .values({ projectId: project!.id, requestKey: `fb-draft-${++sequence}-${t}`, status: 'draft', agentMode: 1, planRevision: 1, runHistory: '[]', createdAt: t, updatedAt: t })
        .returning()
      await bindPlanningSessionRun(draftSession!.id, run!.id)
      const [draftAfter] = await db.select().from(creationSessions).where(eq(creationSessions.id, draftSession!.id))
      check(draftAfter?.runId === null, '非 planning 会话绑定为 no-op（不悬空盖上失效 runId）')
      // 重启对账（规划中断）与解析兜底回落 draft 同样清 runId（反例：不留悬空 runId）
      const { reconcileCreationSessions } = await import('../src/services/creation-chat/store')
      const [reconcileSession] = await db
        .insert(creationSessions)
        .values({ projectId: project!.id, requestKey: `fb-reconcile-${++sequence}-${t}`, status: 'planning', agentMode: 1, planRevision: 1, runHistory: '[]', createdAt: t, updatedAt: t })
        .returning()
      await bindPlanningSessionRun(reconcileSession!.id, run!.id)
      await reconcileCreationSessions()
      const [reconciled] = await db.select().from(creationSessions).where(eq(creationSessions.id, reconcileSession!.id))
      check(reconciled?.status === 'draft' && reconciled?.runId === null, '重启对账回落 draft 时清空 runId（不把已中断规划留成悬空绑定）')
      const { persistParseFallback } = await import('../src/services/creation-chat/planning')
      const [fallbackSession] = await db
        .insert(creationSessions)
        .values({ projectId: project!.id, requestKey: `fb-fallback-${++sequence}-${t}`, status: 'planning', agentMode: 1, planRevision: 1, runHistory: '[]', createdAt: t, updatedAt: t })
        .returning()
      await bindPlanningSessionRun(fallbackSession!.id, run!.id)
      const [fallbackClaimed] = await db.select().from(creationSessions).where(eq(creationSessions.id, fallbackSession!.id))
      await persistParseFallback(fallbackSession!.id, fallbackClaimed!, { montage: false })
      const [fallbackAfter] = await db.select().from(creationSessions).where(eq(creationSessions.id, fallbackSession!.id))
      check(fallbackAfter?.status === 'draft' && fallbackAfter?.runId === null, '规划解析兜底回落 draft 时清空 runId（不留悬空绑定）')
      const planningSrc = readFileSync(join(REPO_ROOT, 'apps/server/src/services/creation-chat/planning.ts'), 'utf8')
      const loopSrc = readFileSync(join(REPO_ROOT, 'apps/server/src/services/creation-chat/agent-loop.ts'), 'utf8')
      check(/await bindPlanningSessionRun\(id, created\.id\)/.test(planningSrc) && planningSrc.includes('onRunCreated: (created) => bindPlanningSessionRun(id, created.id)'), '规划主链与 plan 安全网均在 run 创建时绑定 session.runId')
      check(loopSrc.includes('if (opts.onRunCreated) await opts.onRunCreated(run)'), 'executeAgentLoopAssembly 在新建 run 后立即回调（主链同源）')
    },

    'side-cards': async () => {
      const { computeSideCards } = await import('../src/services/creation-chat/side-cards')
      const base = { agentMode: true, decisionMode: null, hasPlan: false, confirmable: false, reason: null, workflowId: null, chainAwaiting: false, hasRun: false, runStatus: null, hasReview: false, hasResult: false, hasArtifacts: false, hasReverseDeliverable: false, awaitingClarify: false } as const
      const keysOf = (cards: { key: string }[]) => cards.map((c) => c.key).join('>')
      check(keysOf(computeSideCards({ ...base, status: 'planning' })) === 'planning', 'planning 未起 run → 仍仅 planning（既有契约）')
      check(keysOf(computeSideCards({ ...base, status: 'planning', hasRun: true, runStatus: 'running' })) === 'planning>progress', 'planning 已建 run → planning + progress 可读步骤态')
      const routeCard = computeSideCards({ ...base, status: 'ready', decisionMode: 'template', confirmable: false, reason: '预检未过' })
      check(keysOf(routeCard) === 'decisionCard' && routeCard[0]?.props.confirmable === false && routeCard[0]?.props.reason === '预检未过', '待确认 route 契约不回退：decisionCard 透传 confirmable=false/reason')
      const easyCard = computeSideCards({ ...base, status: 'ready', hasPlan: true })
      check(keysOf(easyCard) === 'guide', 'ready 历史 easy 方案契约不回退（guide）')
    },

    'socket-rooms': async () => {
      const emitted: Array<[string, string]> = []
      const subscribed: string[] = []
      const polling = loadWeb<{
        createRoomJoiner: (emit: (event: 'join' | 'leave', room: string) => void) => { sync: (d: unknown) => void; leave: () => void }
        createPolling: (opts: { detailOf: () => unknown; currentIdOf: () => number; refresh: (id: number) => void }) => {
          ensurePolling: () => void
          stopPolling: () => void
          wireSocket: () => void
          syncRooms: () => void
        }
      }>('views/easy-create/use-creation-polling.ts', {
        '../../lib/socket': {
          getSocket: () => ({ emit: (event: string, room: string) => emitted.push([event, room]) }),
          studioOn: (event: string) => subscribed.push(event),
        },
      })
      const joiner = polling.createRoomJoiner((event, room) => emitted.push([event, room]))
      const detail = (runId: number, projectId: number) => ({ session: { runId, projectId, status: 'planning' }, progress: { runId, status: 'running' } })
      joiner.sync(detail(7, 3))
      check(
        JSON.stringify(emitted) ===
          JSON.stringify([
            ['join', 'run:7'],
            ['join', 'project:3'],
          ]),
        '首次详情进入 run/project 房间（真实 emit join run:7 + project:3）',
      )
      joiner.sync(detail(7, 3))
      check(emitted.length === 2, '同一房间重复同步不重复 join（去重）')
      joiner.sync(detail(8, 3))
      check(
        JSON.stringify(emitted.slice(2)) ===
          JSON.stringify([
            ['leave', 'run:7'],
            ['join', 'run:8'],
          ]),
        '运行切换先 leave 旧 run 再 join 新 run',
      )
      joiner.leave()
      check(
        JSON.stringify(emitted.slice(4)) ===
          JSON.stringify([
            ['leave', 'run:8'],
            ['leave', 'project:3'],
          ]),
        '离开/终态 leave 全部已加入房间',
      )
      joiner.leave()
      check(emitted.length === 6, '重复 leave 幂等（不产生多余事件）')

      let current: unknown = null
      const p = polling.createPolling({ detailOf: () => current, currentIdOf: () => 9, refresh: () => {} })
      p.wireSocket()
      check(
        ['run.completed', 'run.failed', 'run.step', 'run.gate', 'task.updated'].every((e) => subscribed.includes(e)),
        '既有 studioOn 事件订阅保留（事件到达即时重拉）',
      )
      p.syncRooms()
      current = detail(11, 4)
      p.syncRooms()
      check(emitted.slice(-2).some(([e, r]) => e === 'join' && r === 'run:11') && emitted.slice(-2).some(([e, r]) => e === 'join' && r === 'project:4'), 'createPolling.syncRooms 按详情实际加入 run:11/project:4')
      p.stopPolling()
      check(emitted.slice(-2).some(([e, r]) => e === 'leave' && r === 'run:11') && emitted.slice(-2).some(([e, r]) => e === 'leave' && r === 'project:4'), 'stopPolling 成对 leave 房间（离开/删除/终态不空订阅）')
      const pollSrc = readFileSync(join(REPO_ROOT, 'apps/web/src/views/easy-create/use-creation-polling.ts'), 'utf8')
      const chatSrc = readFileSync(join(REPO_ROOT, 'apps/web/src/views/easy-create/use-creation-chat.ts'), 'utf8')
      check(pollSrc.includes('setInterval(tickPoll, 4000)') && chatSrc.includes('polling.syncRooms()'), '既有 4s 轮询兜底保留，commit 写入详情后同步房间')
    },

    'artifacts-empty': async () => {
      const mod = loadWeb<{ artifactEmptyState: (shots: number, docs: number, shown: number) => string | null }>('views/easy-create/use-creation-artifacts.ts', {
        vue: {},
        '../../lib/api': { assetApi: {}, creationChatApi: {} },
        '../../lib/confirm': { confirmDialog: async () => true },
      })
      const state = mod.artifactEmptyState
      check(state(0, 0, 0) === 'none', '空态正例：无镜头无文档 → 还没产出（none）')
      check(state(0, 2, 0) === 'no-shots', '空态反例：有文档无镜头 → no-shots（不得误报筛选无命中）')
      check(state(3, 0, 0) === 'filter', '筛选无命中有镜头 → filter（仅此路径显示「没有命中该筛选的镜头」）')
      check(state(3, 2, 2) === null, '有命中镜头 → 不渲染空态')
      const sfc = readFileSync(join(REPO_ROOT, 'apps/web/src/views/easy-create/CreationArtifacts.vue'), 'utf8')
      check(sfc.includes("emptyState === 'none'") && sfc.includes("emptyState === 'no-shots'") && sfc.includes("emptyState === 'filter'"), '成果墙模板按三态分流渲染')
      check(!sfc.includes('v-if="!artifacts?.shots.length && !artifacts?.documents.length"') && !sfc.includes('v-else-if="!shownShots.length"'), '旧二段式假空态条件（芯片隐藏仍报筛选无命中）已移除')
    },

    'tool-titles': async () => {
      const { AGENT_TOOL_NAMES, AGENT_TOOL_TITLES, agentToolTitle, stepDisplayTitle } = await import('../src/services/creation-chat/agent-tool-schemas')
      check(JSON.stringify(Object.keys(AGENT_TOOL_TITLES).sort()) === JSON.stringify([...AGENT_TOOL_NAMES].sort()), '11 枚工具全部有标题映射（键集与工具声明相等）')
      check(
        AGENT_TOOL_NAMES.every((n) => {
          const t = agentToolTitle(n)
          return !!t && t !== n && /[\u4e00-\u9fff]/.test(t) && !t.includes('_')
        }),
        '每个工具标题为人话且不等于内部 toolName',
      )
      check(stepDisplayTitle('generate_text', 'step-1') === 'AI 写文本' && stepDisplayTitle('generate_audio', 'generate_audio:bad') === '配音合成' && stepDisplayTitle('generate_audio:plan-2108-voice-v2', 'x') === '配音合成' && stepDisplayTitle(null, 'compose:final') === '合成成片' && stepDisplayTitle('自定义分镜标题', 'compose') === '自定义分镜标题', '标题兜底查表：历史内部动作名/带后缀键/空标题按 AGENT_TOOL_TITLES 翻译，已是人话的存量标题原样保留')
      check(stepDisplayTitle(null, 'analyze_script:1') === '未命名阶段（键：analyze_script:1）' && agentToolTitle('unknown_tool') === '未命名阶段（键：unknown_tool）', '未知键不猜人话名：步骤标题与工具标题都落显式「未命名阶段（键：…）」')
      const toolsSrc = readFileSync(join(REPO_ROOT, 'apps/server/src/services/creation-chat/agent-tools.ts'), 'utf8')
      check(!toolsSrc.includes('title: toolName') && (toolsSrc.match(/title: agentToolTitle\(toolName\)/g)?.length ?? 0) >= 2, 'agent-tools 两处 title 写入均经人话映射（无 title: toolName 残留）')
      // 真实执行一枚写工具（bind_bgm，纯本地零付费）验证落库步骤行标题
      const { db } = await import('../src/db')
      const { assets, pipelineRuns, pipelineSteps, projects } = await import('../src/db/schema')
      const { executeAgentTool, agentLoopSpec } = await import('../src/services/creation-chat/agent-tools')
      const { eq } = await import('drizzle-orm')
      const t = Date.now()
      const [project] = await db
        .insert(projects)
        .values({ name: `fb-tool-${++sequence}`, genre: 'other', templateKey: 'easy-video', status: 'active', brief: 'b', tags: '[]', settings: '{}', createdAt: t, updatedAt: t })
        .returning()
      const [run] = await db.insert(pipelineRuns).values({ projectId: project!.id, templateKey: 'agent-loop', chainKind: 'route', status: 'running', input: '{}', templateSnapshot: '{}', createdAt: t, updatedAt: t }).returning()
      const [audio] = await db
        .insert(assets)
        .values({ projectId: project!.id, kind: 'audio', purpose: 'source', name: 'probe.mp3', mime: 'audio/mpeg', ext: 'mp3', relPath: 'audio/probe.mp3', fileSize: 4, sha256: '0'.repeat(64), tags: '[]', params: '{}', createdAt: t, updatedAt: t })
        .returning()
      const result = await executeAgentTool({ run: run!, template: agentLoopSpec, toolCallId: 'fb-bind-bgm' }, 'bind_bgm', { source_asset_id: audio!.id, idempotency_key: 'fb-bgm' })
      check(result.ok === true && typeof result.step_id === 'number', '零付费写工具 bind_bgm 执行成功并落步骤行')
      const [step] = await db
        .select()
        .from(pipelineSteps)
        .where(eq(pipelineSteps.id, Number(result.step_id)))
      const stepTitle = String(step?.title ?? '')
      check(stepTitle === '绑定背景音乐' && !stepTitle.includes('bind_bgm') && !stepTitle.includes('_'), '真实工具步骤行 title 为人话（非内部 actionKey/toolName）')
    },

    'delivery-summary': async () => {
      const { db } = await import('../src/db')
      const { creationMessages, creationSessions, pipelineRuns, pipelineSteps, projects } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { groundedDeliveryText, supportedDeliveryNarration, persistAgentDelivery, persistAgentLoopReentryDelivery } = await import('../src/services/creation-chat/planning-agent-delivery')
      const { creationDetail } = await import('../src/services/creation-chat/store')
      const { writeTextAsset } = await import('../src/services/storage')
      const t = Date.now()
      const [project] = await db
        .insert(projects)
        .values({ name: `fb-delivery-${++sequence}`, genre: 'other', templateKey: 'easy-video', status: 'draft', brief: 'b', tags: '[]', settings: '{}', createdAt: t, updatedAt: t })
        .returning()
      const [run] = await db.insert(pipelineRuns).values({ projectId: project!.id, templateKey: 'agent-loop', chainKind: 'route', status: 'running', input: '{}', templateSnapshot: '{}', createdAt: t, updatedAt: t }).returning()
      const [session] = await db
        .insert(creationSessions)
        .values({ projectId: project!.id, requestKey: `fb-delivery-${++sequence}-${t}`, status: 'planning', agentMode: 1, planRevision: 1, runHistory: '[]', createdAt: t, updatedAt: t })
        .returning()
      const asset = await writeTextAsset(project!.id, { name: 'fb.txt', content: 'ok', purpose: 'text', runId: run!.id })
      await db.insert(pipelineSteps).values([
        { runId: run!.id, seq: 1, stepKey: 'generate_video:bad', actionKey: 'ai_video', title: 'AI 生成视频', status: 'failed', error: 'boom', createdAt: t, updatedAt: t },
        { runId: run!.id, seq: 2, stepKey: 'generate_text:ok', actionKey: 'ai_text', title: 'AI 写文本', status: 'succeeded', output: JSON.stringify({ asset_ids: [asset.id] }), createdAt: t, updatedAt: t },
      ])
      const modelSummary = '按你选的电影模式为你制作 3 个镜头'
      await persistAgentDelivery({
        sessionId: session!.id,
        claimed: (await db.select().from(creationSessions).where(eq(creationSessions.id, session!.id)))[0]!,
        run: run!,
        delivery: { asset_ids: [asset.id], summary: modelSummary },
        runSummary: baseSummary(asset.id, modelSummary),
      })
      const detail = await creationDetail(session!.id)
      const runMsg = detail.messages.find((m) => m.role === 'assistant' && (m.payload as { kind?: string } | null)?.kind === 'run') as { content: string; payload?: { delivery?: { summary?: string } } } | undefined
      const payload = runMsg?.payload as { delivery?: { summary?: string } } | undefined
      const health = detail.progress?.stepHealth
      const facts = groundedDeliveryText({ runId: run!.id, assetIds: [asset.id], usableCount: 1, health: health! })
      const expected = groundedDeliveryText({ runId: run!.id, assetIds: [asset.id], usableCount: 1, health: health!, summary: modelSummary })
      check(!!runMsg && runMsg.content === expected && payload?.delivery?.summary === expected, '无据文案态：正文与 payload.delivery.summary 同源回落纯事实行（run/产物数/step_health）')
      check(expected === facts && !!runMsg && !runMsg.content.includes('按你选') && !runMsg.content.includes('模式') && !runMsg.content.includes('3 个镜头'), '无据文案态反例：按你选/模式等归属措辞整句剔除且不落库')
      check(!!runMsg && runMsg.content.includes(`运行 #${run!.id}`) && runMsg.content.includes('可用产物 1 个') && runMsg.content.includes('步骤失败 1 步') && runMsg.content.includes('阻塞 1 步') && runMsg.content.includes('已降级'), '交付事实含 run 号、真实可用产物数、failed/blocking/degraded 读数')
      // 单一过滤点：有据叙述保留、无据归属剔除、空文案回落纯事实行；事实行恒置末尾
      check(supportedDeliveryNarration('按你选的电影模式为你制作 3 个镜头') === '' && supportedDeliveryNarration('按你的要求制作。按您确认的方案完成。') === '' && supportedDeliveryNarration('我为你采用了电影模式。') === '', '无据归属正例：你选择/按要求/您确认/为你采用模式整句剔除')
      const mixedNarration = '完成了一段暴雨夜赛事的口播，节奏紧凑。按你选的电影模式制作。'
      check(supportedDeliveryNarration(mixedNarration) === '完成了一段暴雨夜赛事的口播，节奏紧凑。', '有据文案正例：保留模型原句，仅剔除其中无据归属句')
      check(supportedDeliveryNarration('已为你完成口播与配音合成。') === '已为你完成口播与配音合成。', '有据文案反例：普通“为你完成”叙述不被误删')
      const mixedText = groundedDeliveryText({ runId: run!.id, assetIds: [asset.id], usableCount: 1, health: health!, summary: mixedNarration })
      check(mixedText === `完成了一段暴雨夜赛事的口播，节奏紧凑。${facts}` && mixedText.endsWith(facts) && !mixedText.includes('按你选'), '有据文案+事实行：模型声音保留且结构化事实行恒置正文末尾')
      const warmText = groundedDeliveryText({ runId: run!.id, assetIds: [asset.id], usableCount: 1, health: health!, summary: '已为你完成口播与配音合成。' })
      check(warmText === `已为你完成口播与配音合成。${facts}` && warmText.endsWith(facts), '有据文案纯模型句：正文以模型句开头、事实行置尾')
      const emptyText = groundedDeliveryText({ runId: run!.id, assetIds: [asset.id], usableCount: 1, health: health!, summary: '   ' })
      check(emptyText === facts && supportedDeliveryNarration('') === '' && supportedDeliveryNarration(null) === '', '空文案态：回落纯事实行且不插入模型/空标记')
      const fake = groundedDeliveryText({ runId: 9, assetIds: [999999], usableCount: 0, health: { failed_step_count: 0, failed_step_keys: [], blocking_failed_step_count: 0, blocking_failed_step_keys: [], retry_recovered_step_count: 0, retry_recovered_step_keys: [], skipped_step_count: 0, skipped_step_keys: [], skipped_reason_counts: {}, degraded: true, has_usable_artifact: false } })
      check(fake.includes('可用产物 0 个') && fake.includes('已降级') && fake.includes('提交资产 #999999'), '无可用产物反例按真实可用数 0 与已降级陈述')
      // 自愈再入交付同样写事实正文
      const t2 = Date.now()
      const [project2] = await db
        .insert(projects)
        .values({ name: `fb-reentry-${++sequence}`, genre: 'other', templateKey: 'easy-video', status: 'active', brief: 'b', tags: '[]', settings: '{}', createdAt: t2, updatedAt: t2 })
        .returning()
      const [run2] = await db.insert(pipelineRuns).values({ projectId: project2!.id, templateKey: 'agent-loop', chainKind: 'route', status: 'running', input: '{}', templateSnapshot: '{}', createdAt: t2, updatedAt: t2 }).returning()
      const [session2] = await db
        .insert(creationSessions)
        .values({ projectId: project2!.id, requestKey: `fb-reentry-${++sequence}-${t2}`, status: 'draft', agentMode: 1, planRevision: 1, runHistory: '[]', createdAt: t2, updatedAt: t2 })
        .returning()
      const asset2 = await writeTextAsset(project2!.id, { name: 'fb2.txt', content: 'ok', purpose: 'text', runId: run2!.id })
      await db.insert(pipelineSteps).values({ runId: run2!.id, seq: 1, stepKey: 'generate_text:ok', actionKey: 'ai_text', title: 'AI 写文本', status: 'succeeded', output: JSON.stringify({ asset_ids: [asset2.id] }), createdAt: t2, updatedAt: t2 })
      await persistAgentLoopReentryDelivery({
        sessionId: session2!.id,
        run: run2!,
        delivery: { asset_ids: [asset2.id], summary: '按你选的模式继续制作' },
        runSummary: baseSummary(asset2.id, '按你选的模式继续制作'),
      })
      const msg2 = (await db.select().from(creationMessages).where(eq(creationMessages.sessionId, session2!.id)))[0]
      check(!!msg2 && msg2.content.includes(`运行 #${run2!.id}`) && msg2.content.includes('可用产物 1 个') && msg2.content.includes('未降级') && !msg2.content.includes('按你选'), '自愈再入交付消息同样只写可核验事实（与首次交付同源）')
    },

    'review-19': async () => {
      const { db } = await import('../src/db')
      const { assets, creationMessages, creationSessions, pipelineRuns, pipelineSteps, projects } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { creationDetail } = await import('../src/services/creation-chat/store')
      const { stepHealthLabel } = await import('../../web/src/lib/format')
      const { creationStatusLabel } = await import('../../web/src/lib/types/creation-chat')
      const { supportedDeliveryNarration, groundedDeliveryText, persistAgentDelivery } = await import('../src/services/creation-chat/planning-agent-delivery')
      const { classifyReverseIntent, classifyTextOnlyIntent, wantsPhotoMontage } = await import('../src/services/creation-chat/route-hint')
      const { persistTextOnlyDelivery } = await import('../src/services/creation-chat/reverse-delivery')
      const { runAgentToolLoop } = await import('../src/services/creation-chat/agent-loop')
      const { outputAssetIdsOfSteps, usableRunArtifactsOf, summarizeStepHealth } = await import('../src/services/creation-chat/diagnosis')
      const { writeTextAsset } = await import('../src/services/storage')
      const t = Date.now()
      const mkProject = async (tag: string) =>
        (
          await db
            .insert(projects)
            .values({ name: `rv-${tag}-${++sequence}`, genre: 'other', templateKey: 'easy-video', status: 'draft', brief: 'b', tags: '[]', settings: '{}', createdAt: t, updatedAt: t })
            .returning()
        )[0]!
      const mkRun = async (projectId: number, status: string, summary: string | null = null) => (await db.insert(pipelineRuns).values({ projectId, templateKey: 'agent-loop', chainKind: 'route', status, input: '{}', templateSnapshot: '{}', summary, createdAt: t, updatedAt: t }).returning())[0]!
      const mkSession = async (projectId: number, status: string, runId: number | null, extra: Record<string, unknown> = {}) =>
        (
          await db
            .insert(creationSessions)
            .values({ projectId, requestKey: `rv-${++sequence}-${t}`, status, agentMode: 1, planRevision: 1, runHistory: '[]', runId, createdAt: t, updatedAt: t, ...extra } as never)
            .returning()
        )[0]!
      const addStep = async (runId: number, seq: number, stepKey: string, actionKey: string, status: string, output: string | null = null) => {
        await db.insert(pipelineSteps).values({ runId, seq, stepKey, actionKey, title: stepKey, status, output, error: status === 'failed' ? 'boom' : null, createdAt: t, updatedAt: t })
      }

      // ---- 终态才下发降级；徽标附加不遮蔽会话状态 ----
      const p1 = await mkProject('terminal')
      const rRun = await mkRun(p1.id, 'running')
      const sRun = await mkSession(p1.id, 'started', rRun.id)
      const dRun = await creationDetail(sRun.id)
      check(dRun.progress?.stepHealth === null && stepHealthLabel(dRun.progress?.stepHealth) === null && creationStatusLabel('started', false, false, 'running') === '制作中', 'F1 在途正例：running + 0 失败 + 0 产物 → stepHealth=null、无「已降级」、会话状态仍「制作中」')
      check(creationStatusLabel('started', false, false, 'waiting_input') === '等待审阅' && creationStatusLabel('started', false, false, 'completed') === '已完成', 'F1 状态正例：等待审阅/已完成标签独立可读（不被降级位替换）')
      const rBlock = await mkRun(p1.id, 'completed')
      await addStep(rBlock.id, 1, 'generate_video:bad', 'ai_video', 'failed')
      const sBlock = await mkSession(p1.id, 'started', rBlock.id)
      const dBlock = await creationDetail(sBlock.id)
      const blockLabel = stepHealthLabel(dBlock.progress?.stepHealth)
      check(dBlock.progress?.stepHealth?.degraded === true && (dBlock.progress?.stepHealth?.blocking_failed_step_count ?? 0) === 1 && !!blockLabel && blockLabel.includes('已降级') && blockLabel.includes('阻塞 1 步'), 'F1 终态正例：completed + blocking>0 → 必须出现降级标签且含阻塞原因')
      const rHist = await mkRun(p1.id, 'completed')
      const aHist = await writeTextAsset(p1.id, { name: 'rv-hist.txt', content: 'ok', purpose: 'text', runId: rHist.id })
      await addStep(rHist.id, 1, 'tts:bad', 'tts', 'failed')
      await addStep(rHist.id, 2, 'tts:ok', 'tts', 'succeeded', JSON.stringify({ asset_ids: [aHist.id] }))
      const sHist = await mkSession(p1.id, 'started', rHist.id)
      const [rHistRow] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, rHist.id))
      const dHist = await creationDetail(sHist.id)
      check(rHistRow?.summary === null && dHist.progress?.stepHealth?.failed_step_count === 1 && dHist.progress?.stepHealth?.blocking_failed_step_count === 0 && dHist.progress?.stepHealth?.has_usable_artifact === true && dHist.progress?.stepHealth?.degraded === false && stepHealthLabel(dHist.progress?.stepHealth) === null, 'F1 历史 delivered 反例：仅有同族重试失败 + 本 run 产出 → live 回算不翻红（真降级才红）')
      const storedSummary = JSON.stringify({ step_health: { failed_step_count: 0, failed_step_keys: [], blocking_failed_step_count: 0, blocking_failed_step_keys: [], retry_recovered_step_count: 0, retry_recovered_step_keys: [], degraded: false, has_usable_artifact: true } })
      const rStored = await mkRun(p1.id, 'completed', storedSummary)
      const sStored = await mkSession(p1.id, 'started', rStored.id)
      const dStored = await creationDetail(sStored.id)
      check(dStored.progress?.stepHealth?.has_usable_artifact === false && dStored.progress?.stepHealth?.degraded === true && !!stepHealthLabel(dStored.progress?.stepHealth)?.includes('无可用产物'), 'F8 单点化：stored 快照与 live 回算共用本 run 产出谓词（无本 run 产出时快照假 true 被归一为 false/降级）')
      const detailSrc = readFileSync(join(REPO_ROOT, 'apps/web/src/views/easy-create/detail.vue'), 'utf8')
      const progressSrc = readFileSync(join(REPO_ROOT, 'apps/web/src/views/easy-create/CreationProgress.vue'), 'utf8')
      check(detailSrc.includes('v-if="degradedLabel" class="badge partial_failed"') && !/const statusLabel = computed\(\(\) =>\s*degradedLabel/.test(detailSrc), 'F1 徽标附加：detail.vue 状态标签独立，降级另挂并列 badge')
      check(progressSrc.includes('v-if="degradedLabel" class="badge partial_failed"') && !/if \(degradedLabel\.value\)\s*return \{ text: degradedLabel\.value/.test(progressSrc), 'F1 徽标附加：CreationProgress runMeta 不再被降级替换（等待审阅/运行态可读）')

      // ---- 跨 run 资产拒绝 + 本 run 归属计数 ----
      const p2 = await mkProject('owned')
      const rA = await mkRun(p2.id, 'completed')
      const rB = await mkRun(p2.id, 'running')
      const crossAsset = await writeTextAsset(p2.id, { name: 'rv-cross.txt', content: 'cross', purpose: 'text', runId: rA.id })
      const calls: Array<Record<string, unknown>> = []
      const fetch0 = globalThis.fetch
      let replyIdx = 0
      try {
        globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
          let body: Record<string, unknown> = {}
          try {
            body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
          } catch {
            /* ignore */
          }
          calls.push(body)
          replyIdx += 1
          const message = replyIdx === 1 ? { role: 'assistant', content: null, tool_calls: [{ id: 'c_cross', type: 'function', function: { name: 'list_project_assets', arguments: '{}' } }] } : replyIdx === 2 ? { role: 'assistant', content: JSON.stringify({ delivery: { asset_ids: [crossAsset.id], summary: '引用跨运行资产' } }) } : { role: 'assistant', content: JSON.stringify({ kind: 'clarify', message: '先停一下' }) }
          return new Response(JSON.stringify({ choices: [{ message, finish_reason: replyIdx === 1 ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }), { status: 200, headers: { 'content-type': 'application/json' } })
        }) as typeof fetch
        const crossCore = await runAgentToolLoop({
          projectId: p2.id,
          messages: [{ role: 'user', content: '把旧资产交给我' }],
          endpoint: { baseUrl: 'http://localhost:0/offline', apiKey: 'offline-key', model: 'probe-llm' },
          maxSteps: 3,
          channel: { tools: [] },
          guardBudget: async () => null,
          deliveryRunIdOf: () => rB.id,
          executeTool: async () => ({ ok: true, assets: [{ id: crossAsset.id }] }),
        })
        const thirdMsgs = JSON.stringify(calls[2]?.messages ?? [])
        check(calls.length === 3 && thirdMsgs.includes(`资产编号 ${crossAsset.id} 归属其他运行，不能作为本轮交付产物`), 'F2 跨 run 资产拒绝：反馈明确指出归属其他运行（不静默受理）')
        check(crossCore.delivery === null && crossCore.termination !== 'delivered', 'F2 跨 run 资产拒绝：非法交付不进入 delivered')
      } finally {
        globalThis.fetch = fetch0
      }
      const ownedAsset = await writeTextAsset(p2.id, { name: 'rv-owned.txt', content: 'owned', purpose: 'text', runId: rB.id })
      const legacyAsset = await writeTextAsset(p2.id, { name: 'rv-legacy.txt', content: 'old', purpose: 'text' })
      await addStep(rB.id, 1, 'generate_text:ok', 'ai_text', 'succeeded', JSON.stringify({ asset_ids: [ownedAsset.id] }))
      const sB = await mkSession(p2.id, 'planning', rB.id)
      const claimedB = (await db.select().from(creationSessions).where(eq(creationSessions.id, sB.id)))[0]!
      await persistAgentDelivery({ sessionId: sB.id, claimed: claimedB, run: rB, delivery: { asset_ids: [ownedAsset.id, legacyAsset.id], summary: '完成交付。' }, runSummary: baseSummary(ownedAsset.id, '完成交付。') })
      const dB = await creationDetail(sB.id)
      const msgB = dB.messages.find((m) => (m.payload as { kind?: string } | null)?.kind === 'run') as { content: string } | undefined
      const [rBafter] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, rB.id))
      const sumB = JSON.parse(rBafter?.summary ?? '{}') as { step_health?: { has_usable_artifact?: boolean; degraded?: boolean } }
      check(sumB.step_health?.has_usable_artifact === true && sumB.step_health?.degraded === false && !!msgB && msgB.content.includes('本轮产出可用产物 1 个') && msgB.content.includes('引用既有资产 1 个'), 'F2 归属计数：本 run 产出计入可用产物，既有资产单列为引用既有（不共用一个计数）')
      const helperRows = [
        { id: 1, runId: 5, deletedAt: null },
        { id: 2, runId: 6, deletedAt: null },
        { id: 3, runId: 5, deletedAt: 1 },
        { id: 4, runId: null, deletedAt: null },
      ]
      const ownedRows = usableRunArtifactsOf(helperRows, 5)
      check(ownedRows.length === 1 && ownedRows[0]?.id === 1 && outputAssetIdsOfSteps([{ seq: 0, stepKey: 's', actionKey: 'a', status: 'succeeded', output: JSON.stringify({ asset_ids: [1] }) }]).has(1) && summarizeStepHealth([{ seq: 0, stepKey: 's', actionKey: 'a', status: 'succeeded', output: JSON.stringify({ asset_ids: [1] }) }], true).degraded === false, 'F2/F8 单点谓词：跨 run/已删除/无主资产均不计入本 run 可用产物')
      const planningSrc = readFileSync(join(REPO_ROOT, 'apps/server/src/services/creation-chat/planning.ts'), 'utf8')
      check(planningSrc.includes('core.tool_events.length === 0') && planningSrc.includes("termination: 'empty_delivery'"), 'F2 零工具事件：delivered 不受理，走可见失败（不建 run/不写 completed+active+kind:run）')

      // ---- 意图闸 7 句式对照 + 纯文本交付保留方案/决策 ----
      const image = { hasImageRef: true, hasVideoContentRef: false }
      const video = { hasImageRef: false, hasVideoContentRef: true }
      const none = { hasImageRef: false, hasVideoContentRef: false }
      const intentRows: Array<{ text: string; refs: typeof none; rev?: string; textOnly?: string; mont?: boolean }> = [
        { text: '不要字幕，做成视频', refs: none, rev: 'none', textOnly: 'none', mont: false },
        { text: '我不用字幕，直接出片', refs: none, rev: 'none', textOnly: 'none', mont: false },
        { text: '字幕错了，帮我改一下重新出片', refs: none, rev: 'none', textOnly: 'none', mont: false },
        { text: '帮我做一条关于手工皂的视频', refs: none, rev: 'none', textOnly: 'none', mont: false },
        { text: '把这几张图剪辑成一个视频', refs: image, rev: 'none', textOnly: 'none', mont: true },
        { text: '给我写个标题和简介还有话题标签', refs: none, rev: 'none', textOnly: 'text_only', mont: false },
        { text: '把这个视频反推成提示词', refs: video, rev: 'prompt_only', mont: false },
      ]
      intentRows.forEach((row, i) => {
        const rev = classifyReverseIntent(row.text, row.refs)
        const textOnly = classifyTextOnlyIntent(row.text, row.refs)
        const mont = wantsPhotoMontage(row.text, row.refs.hasImageRef === true)
        const ok = (row.rev === undefined || rev === row.rev) && (row.textOnly === undefined || textOnly === row.textOnly) && (row.mont === undefined || mont === row.mont)
        check(ok, `F3 七句式#${i + 1}「${row.text}」→ rev=${rev} / textOnly=${textOnly} / montage=${mont}`)
      })
      const pIntent = await mkProject('intent')
      const planJson = JSON.stringify({ title: '待确认方案' })
      const decisionJson = JSON.stringify({ mode: 'template' })
      const sReady = await mkSession(pIntent.id, 'ready', null, { plan: planJson, planHash: 'a'.repeat(64), decision: decisionJson, decisionHash: 'b'.repeat(64), preflight: JSON.stringify({ ready: true }), planRevision: 3 })
      const claimedReady = (await db.select().from(creationSessions).where(eq(creationSessions.id, sReady.id)))[0]!
      await db.update(creationSessions).set({ status: 'planning' }).where(eq(creationSessions.id, sReady.id))
      await persistTextOnlyDelivery(sReady.id, claimedReady, 'text_only')
      const [sReadyAfter] = await db.select().from(creationSessions).where(eq(creationSessions.id, sReady.id))
      const intentMsgs = await db.select().from(creationMessages).where(eq(creationMessages.sessionId, sReady.id))
      const intentPayload = intentMsgs[0]?.payload ? (JSON.parse(intentMsgs[0].payload) as { textDelivery?: string }) : {}
      check(sReadyAfter?.status === 'ready' && sReadyAfter?.plan === planJson && sReadyAfter?.planHash === 'a'.repeat(64) && sReadyAfter?.decision === decisionJson && sReadyAfter?.decisionHash === 'b'.repeat(64) && sReadyAfter?.preflight === JSON.stringify({ ready: true }) && sReadyAfter?.planRevision === 3 && sReadyAfter?.runId === null && intentPayload.textDelivery === 'text_only', 'F3 纯文本交付零副作用：保留 plan/planHash/decision/decisionHash/preflight 与修订号，状态回 ready（确认键不失效）')

      // ---- 无据归属第四支收窄（5 句有据事实保留；无据归属仍剔除；漏网三句不收紧） ----
      const keepFive = ['帮你把画面调成复古风格。', '为你生成 9:16 模式的成片。', '给你两条不同风格的口播稿。', '帮你按 15 秒时长做了剪辑，成片可直接发布。', '给你做好的封面图风格偏明亮。']
      keepFive.forEach((sentence, i) => {
        check(supportedDeliveryNarration(sentence) === sentence, `F5 保留#${i + 1}「${sentence}」`)
      })
      const dropFour = ['按你选的电影模式制作。', '按你的要求制作。', '按您确认的方案完成。', '我为你采用了电影模式。', '为你按 X 模式制作。', '你选择的电影模式。']
      dropFour.forEach((sentence, i) => {
        check(supportedDeliveryNarration(sentence) === '', `F5 剔除#${i + 1}「${sentence}」`)
      })
      const lenientThree = ['按你说的做。', '照你的意思调整。', '按之前确认的方案继续。']
      check(
        lenientThree.every((sentence) => supportedDeliveryNarration(sentence) === sentence),
        'F5 漏网三句不收紧：按你说的/照你的意思/按之前确认的方案原样保留',
      )
    },
  },
})
