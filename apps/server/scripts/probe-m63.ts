/**
 * 轻松创作Agent化探针（轻松创作 Agent 化：四模式决策契约 + 归一 + 结构确认闸 + 动态面板 + 角色注册表）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m63.ts [--section=route|confirm|side-cards|legacy|roles|role-gates]
 *
 * 隔离策略：isolatedEnv('m63', bridge templates+prompts) 即可——本探针只断言「纯函数契约」：
 *   决策 schema / 归一 / preflightDecision 结构闸 / computeSideCards 投影 / roles 注册表。
 *   零 DB、零网络、零模型调用、零 run/workflow（确认执行链由确认环节落地，其可测部分收敛到 routeDecisionOf 分派 + preflightDecision）。
 *
 * 断言聚焦本交付契约（护栏「可见不静默」逐条锚定）：
 *   - route：agentRouteReplySchema/agentReplySchema strict；buildTemplateCatalog 非空且排除 easy-*（conversationOnly）；
 *     normalizeAgentReply 四形归一（clarify→null / plan→easy 旁注 / template / chain / synth）；route 承载 easy 抛错；
 *     未注册 roleKey / 能力越界回落 planner 并留痕；幽灵 asset 剔除；synth 高危 action / 步数上限拒绝；decisionHash 确定性。
 *   - confirm：routeDecisionOf 分派（agentMode≠1 / easy 决策 → null；route 决策 → 权威决策）；preflightDecision 目录漂移 /
 *     链段漂移 / synth 正过闸 / route 缺载荷；materializeInputSpec + toWorkflowToken 的 prev 语义。
 *   - side-cards：planning / ready+route / ready+plan / ready 空 / draft / 有 run（review→chainProgress→result→progress→artifacts）逐态断言。
 *   - legacy：无 roleKey/team 的旧 plan 形归一为 easy·planner；agentMode=false 会话侧卡走 planCard；老 clarify/plan 形仍可解析（零回归）。
 *   - roles：注册表规模下限、resolveRole 回落、兜底角色不变式（templateKeys='*' 且独占 synth）、声明面禁 easy、
 *     人设正文非空、注册表全量进 system 而人设正文按话语信号按需注入候选（兜底恒在、枚数封顶；无信号只留兜底；
 *     独占模板话语名中对应专精角色；内存加人后人设注入不增长）、模板调度范围真闸（范围外拉回＋点名留痕／
 *     范围内保持署名的阳性对照／链一段越界整链承接／synth 与缺键不被误伤／内存变异注册表后拉回消失并逐位还原）；
 *     链式与塞入变异的样本只取不带附加调度闸的专精角色，免得把范围闸与附加闸读成同一道题。
 *     样本全部由「注册表 × 可调度目录」派生，加角色或改清单不必回来补断言字面量。
 *   - role-gates：角色自带附加调度闸（排产只沿目录登记的推荐下游衔接／审片只接自带不可免审人工审阅闸的产线／
 *     声音设计只接链上真有配音环节的产线／剪辑合成只接有成片合成或字幕环节的产线／合规审校只接真跑合规核验的产线）——
 *     闸主资格与样本从「注册表 × 可调度目录」派生（不认角色名也不认模板名），事实型闸按「旗标 × 目录字段 × 留痕词 ×
 *     注入标记 × 出厂步骤判据」一张轴表逐轴跑同一套判据，新增同类闸只加一行：先复算目录字段确实来自出厂 YAML 的步骤
 *     （动作名写错一位即判漂移），再断言目录字段有区分度（无区分度时闸是恒真式）、声明面与目录事实同源、越界拉回＋点名留痕、
 *     合规（单模板与相邻段两两成对）保持署名零留痕、衔接闸不管单模板、关范围闸时附加闸一并让位；并以目录侧内存变异证明
 *     判据真读目录字段——逐台抹掉能力事实、逐段抹掉后只点名被抹那一段、逐条删掉已登记下游边（带同源兄弟边对照），
 *     变异在 finally 逐位还原并复跑合规样本确认未污染；闸口事实同时核验对模型可见（角色注入行按各自旗标显式声明、
 *     目录注入块逐枚标注四项能力事实且不漏标不误标）。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元（保 parseProbeOutput 精确）。
 */
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('m63', { bridge: ['templates', 'prompts'] })

const SECTIONS = ['route', 'confirm', 'side-cards', 'legacy', 'roles', 'role-gates'] as const

/** 最小合法轻方案（3 镜×10 秒=30 秒，narration；plan 形内嵌 creationPlanSchema，同此前逐字复用） */
function makePlan() {
  return {
    title: '小镖客', summary: '一次护送', genre: 'story' as const, duration: 30,
    aspectRatio: '9:16' as const, language: 'zh-CN' as const, mode: 'slideshow' as const, style: '古风',
    script: '风沙起。刀出鞘。人未归。',
    lines: [{ id: 'l1', text: '风沙起' }, { id: 'l2', text: '刀出鞘' }, { id: 'l3', text: '人未归' }],
    shots: [
      { id: 's1', duration: 10, image_prompt: '大漠', motion_prompt: '推近', lines: ['l1'] },
      { id: 's2', duration: 10, image_prompt: '少年', motion_prompt: '环绕', lines: ['l2'] },
      { id: 's3', duration: 10, image_prompt: '归马', motion_prompt: '下移', lines: ['l3'] },
    ],
  }
}

/** synth 正例 YAML：单 literal 步（无 prompt_tpl、无外部依赖 → validateTemplateText ok、无 warnings）。key 由归一层强制重写为 agent-s{sid}-*。 */
const SYNTH_OK_YAML = 'name: 智能临时流程\nsteps:\n  - key: say\n    action: literal\n    inputs:\n      text: hello\n'

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-m63')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const { agentDecisionSchema, storedAgentDecisionSchema, agentRouteReplySchema, inputSpecItemSchema, SYNTH_STEPS_MAX } = await import('../src/services/creation-chat/agent/decision-schema')
  const { agentReplySchema, parseAgentReply } = await import('../src/services/creation-chat/agent/reply-schema')
  const { normalizeAgentReply, decisionHashOf, toWorkflowToken } = await import('../src/services/creation-chat/agent/normalize')
  const { buildTemplateCatalog } = await import('../src/services/creation-chat/agent/template-catalog')
  const { computeSideCards } = await import('../src/services/creation-chat/side-cards')
  const { preflightDecision, materializeInputSpec } = await import('../src/services/creation-chat/agent-run')
  const { routeDecisionOf } = await import('../src/services/creation-chat/route-execution')
  const { ROLE_CARDS, resolveRole, getRole, isRegisteredRole, roleCan, renderRolesForPrompt, personaPrompt, rolePersonaBundle, selectPersonaCandidates, PERSONA_CANDIDATES_MAX, FALLBACK_ROLE, hasExtraGate } = await import('../src/services/creation-chat/agent/roles')
  const { creationPlanSchema } = await import('../src/services/creation-chat/contract')

  const catalog = buildTemplateCatalog()
  const ctx = { sessionId: 7, allowedAssetIds: new Set<number>([1, 2]) }
  const keysOf = (cards: { key: string }[]) => cards.map((c) => c.key).join('>')

  const runners: Record<string, () => Promise<void>> = {
    // ================= route：契约 strict + 目录 + 四形归一 + 可见拒绝 =================
    route: async () => {
      check(catalog.length > 0 && !catalog.some((t) => t.key.startsWith('easy-')), `可调度目录非空（${catalog.length} 项）且不含 easy-* 批准链`)
      // 目录项均带 version（snapshot 依赖）
      check(catalog.every((t) => Number.isInteger(t.version) && t.version > 0), '目录每项均为正整数 version（快照/漂移核验前置）')
      // agentRouteReplySchema strict：多余键拒
      const tplKey = catalog[0]!.key
      const goodRoute = { kind: 'route', mode: 'template', message: '走专业模板', rationale: '需求匹配', templateRun: { templateKey: tplKey } }
      check(agentRouteReplySchema.safeParse(goodRoute).success, '合法 route·template 回复通过 strict schema')
      check(!agentRouteReplySchema.safeParse({ ...goodRoute, bogus: 1 }).success, 'route 回复带未知键 → strict 拒绝')
      // agentReplySchema 三形判别联合
      check(agentReplySchema.safeParse({ kind: 'clarify', message: '再说明下', questions: ['想要多长'] }).success, 'clarify 形通过三形联合')
      check(agentReplySchema.safeParse({ kind: 'plan', message: '方案如下', plan: makePlan() }).success, 'plan 形（无 roleKey/team）通过三形联合（旧形超集）')
      // parseAgentReply：截断 / 非法 → invalid_plan（可见拒绝，不静默猜测）
      let trunc = false
      try { parseAgentReply('{"kind":"clarify"', 'length') } catch { trunc = true }
      check(trunc, 'parseAgentReply finishReason=length → 抛 invalid_plan（截断不猜测）')
      let badJson = false
      try { parseAgentReply('not json') } catch { badJson = true }
      check(badJson, 'parseAgentReply 非 JSON → 抛 invalid_plan')
      // normalizeAgentReply 四形
      check(normalizeAgentReply({ kind: 'clarify', message: 'x', questions: ['y'] } as never, catalog, ctx) === null, 'clarify 归一 → null（无决策）')
      const planDecision = normalizeAgentReply({ kind: 'plan', message: '好', plan: makePlan() } as never, catalog, ctx)
      check(planDecision === null, 'plan 形不再派生决策（改道自主循环直接执行）')
      // route·template 归一：命中目录 + snapshot 注入 + 幽灵 asset 剔除
      const tplDecision = normalizeAgentReply({
        kind: 'route', mode: 'template', message: 'm', rationale: 'r', roleKey: 'ghost-role',
        templateRun: { templateKey: tplKey, inputSpec: { cover: { kind: 'asset', assetId: 999, source: 'x' }, ok: { kind: 'asset', assetId: 1, source: 'y' } } },
      } as never, catalog, ctx)
      check(tplDecision?.mode === 'template' && tplDecision.roleKey === 'planner', '未注册 roleKey 归一回落 planner')
      check(!!tplDecision?.templateRun && tplDecision.templateRun.catalogSnapshot.key === tplKey && tplDecision.templateRun.catalogSnapshot.version === catalog[0]!.version, 'template 归一注入 catalogSnapshot（key+version）')
      const coverKept = tplDecision?.templateRun?.inputSpec?.['cover']
      const okKept = tplDecision?.templateRun?.inputSpec?.['ok']
      check(!coverKept && okKept?.kind === 'asset', '幽灵 asset(999) 剔除、会话内 asset(1) 保留（不编造来料）')
      check(!!tplDecision && tplDecision.capabilityNotes.some((n) => n.includes('999')), '剔除幽灵 asset 留痕 capabilityNotes')
      // 引号化 id：模型常把素材 id 写成 "1"，契约层归一为数字后再过白名单——不因引号整条判格式异常，也不因引号放行任意字符串
      const quotedRoute = (inputSpec: Record<string, unknown>) => JSON.stringify({
        kind: 'route', mode: 'template', message: 'm', rationale: 'r', templateRun: { templateKey: tplKey, inputSpec },
      })
      const quotedReply = (() => { try { return parseAgentReply(quotedRoute({ video: { kind: 'asset', assetId: '1', source: '本轮上传' } })) } catch { return null } })()
      check(quotedReply !== null, 'assetId 为数字串 "1" 的 route 回复仍可解析（不整条判格式异常）')
      const quotedDec = quotedReply ? normalizeAgentReply(quotedReply, catalog, ctx) : null
      const quotedVideo = quotedDec?.templateRun?.inputSpec?.['video']
      check(quotedVideo?.kind === 'asset' && (quotedVideo as { assetId: unknown }).assetId === 1, '数字串 assetId 归一为数字 1（物化/哈希同数字口径）')
      const quotedMany = (() => {
        try {
          const parsed = parseAgentReply(quotedRoute({ pics: { kind: 'assets', assetIds: ['1', '2'], source: '本轮上传' } }))
          return normalizeAgentReply(parsed, catalog, ctx)?.templateRun?.inputSpec?.['pics']
        } catch { return null }
      })()
      check(quotedMany?.kind === 'assets' && JSON.stringify((quotedMany as { assetIds: unknown }).assetIds) === '[1,2]', '数字串 assetIds 逐项归一为数字数组 [1,2]')
      const quotedGhost = quotedReply && normalizeAgentReply(parseAgentReply(quotedRoute({ ghost: { kind: 'asset', assetId: '999', source: 'x' } })), catalog, ctx)
      check(!quotedGhost?.templateRun?.inputSpec?.['ghost'] && !!quotedGhost?.capabilityNotes.some((n) => n.includes('999')), '数字串幽灵 asset("999") 仍按白名单剔除并留痕（引号不放行编造）')
      const badIdAccepted = ['', 'abc', '1.5', '-1', ' 1', '1e3'].filter((bad) =>
        agentReplySchema.safeParse(JSON.parse(quotedRoute({ x: { kind: 'asset', assetId: bad, source: 'x' } }))).success)
      check(badIdAccepted.length === 0, `非纯十进制 id（空串/字母/小数/负数/空白/科学计数）仍拒：${badIdAccepted.join(',') || '无'}`)
      // route·chain 归一（≥2 段）
      const chainKeys = [catalog[0]!.key, catalog[1]!.key]
      const chainDecision = normalizeAgentReply({ kind: 'route', mode: 'chain', message: 'm', rationale: 'r', chain: chainKeys.map((k) => ({ templateKey: k })) } as never, catalog, ctx)
      check(chainDecision?.mode === 'chain' && (chainDecision.chain?.length ?? 0) === 2, 'chain 归一：两段模板各成段')
      // route 不再接受 easy：route 回复枚举已收窄为三形
      check(!agentRouteReplySchema.safeParse({ kind: 'route', mode: 'easy', message: 'm', rationale: 'r' }).success, 'route 回复 mode=easy 被枚举拒收（防绕开 creationPlanSchema 硬闸）')
      let easyViaRouteRejected = false
      try { easyViaRouteRejected = normalizeAgentReply({ kind: 'route', mode: 'easy', message: 'm', rationale: 'r' } as never, catalog, ctx) === null } catch { easyViaRouteRejected = true }
      check(easyViaRouteRejected, 'route 形承载 mode=easy 不产生有效决策（可见拒绝）')
      // route·template 目标不在目录 → route_invalid
      let notInCat = false
      try { normalizeAgentReply({ kind: 'route', mode: 'template', message: 'm', rationale: 'r', templateRun: { templateKey: 'no-such-template-xyz' } } as never, catalog, ctx) } catch { notInCat = true }
      check(notInCat, 'route·template 目标不在可调度目录 → 抛错（可见拒绝）')
      // synth 高危 action / 步数上限
      let danger = false
      try { normalizeAgentReply({ kind: 'route', mode: 'synth', message: 'm', rationale: 'r', synth: { yaml: 'name: x\nsteps:\n  - key: d\n    action: asset_delete\n    inputs: {}\n' } } as never, catalog, ctx) } catch { danger = true }
      check(danger, 'synth 高危动作(asset_delete) → 拒绝（前置危险拦截）')
      const manySteps = Array.from({ length: SYNTH_STEPS_MAX + 1 }, (_, i) => `  - key: s${i}\n    action: literal\n    inputs:\n      text: x`).join('\n')
      let tooMany = false
      try { normalizeAgentReply({ kind: 'route', mode: 'synth', message: 'm', rationale: 'r', synth: { yaml: `name: x\nsteps:\n${manySteps}\n` } } as never, catalog, ctx) } catch { tooMany = true }
      check(tooMany, `synth 步数超上限(${SYNTH_STEPS_MAX}) → 拒绝`)
      // decisionHash 确定性（同决策同哈希 → 确认闸语义）
      const d1 = normalizeAgentReply(goodRoute as never, catalog, ctx)
      const d2 = normalizeAgentReply(goodRoute as never, catalog, ctx)
      check(!!d1 && !!d2 && decisionHashOf(d1) === decisionHashOf(d2), 'decisionHash 对同一归一决策确定性一致（幂等/作废语义基座）')
      // inputSpecItemSchema discriminatedUnion：kind 越界拒
      check(!inputSpecItemSchema.safeParse({ kind: 'unknown', value: 1 }).success, 'inputSpec kind 越界 → 契约拒绝')
    },

    // ================= confirm：routeDecisionOf 分派 + preflightDecision 结构闸 =================
    confirm: async () => {
      // routeDecisionOf：agentMode≠1 → null（legacy/easy 会话逐字走旧路）
      const asSession = (o: Record<string, unknown>) => o as unknown as Parameters<typeof routeDecisionOf>[0]
      check(routeDecisionOf(asSession({ agentMode: 0, decision: null })) === null, 'agentMode=0 会话 routeDecisionOf → null（分派回 easy）')
      // 历史 mode=easy 决策行：读宽容 schema 可解析，写侧 schema 拒收，routeDecisionOf 返回 null（不走确认）
      const legacyEasyRaw = { mode: 'easy', roleKey: 'planner', team: [], confidence: 1, rationale: '历史旁注', plan: makePlan() }
      check(!agentDecisionSchema.safeParse(legacyEasyRaw).success && storedAgentDecisionSchema.safeParse(legacyEasyRaw).success && routeDecisionOf(asSession({ agentMode: 1, decision: JSON.stringify(legacyEasyRaw) })) === null, '历史 mode=easy 行：仅读宽容可解析，写侧拒收且 routeDecisionOf 返回 null（只读旁注，不走确认）')
      const tplDecision = normalizeAgentReply({ kind: 'route', mode: 'template', message: 'm', rationale: 'r', templateRun: { templateKey: catalog[0]!.key } } as never, catalog, ctx)
      check(routeDecisionOf(asSession({ agentMode: 1, decision: JSON.stringify(tplDecision) }))?.mode === 'template', 'agent 会话 mode=template → routeDecisionOf 返回权威决策（分派 confirmRoute）')
      check(routeDecisionOf(asSession({ agentMode: 1, decision: '{bad json' })) === null, 'decision 解析失败 → routeDecisionOf 兜底 null（不崩）')
      // preflightDecision：目录漂移（版本不符）→ template_drift，绝不 ready
      const staleTpl = normalizeAgentReply({ kind: 'route', mode: 'template', message: 'm', rationale: 'r', templateRun: { templateKey: catalog[0]!.key } } as never, catalog, ctx)!
      const drifted = { ...staleTpl, templateRun: { ...staleTpl.templateRun!, catalogSnapshot: { key: staleTpl.templateRun!.catalogSnapshot.key, version: staleTpl.templateRun!.catalogSnapshot.version + 999 } } }
      const pfDrift = preflightDecision(drifted, catalog)
      check(pfDrift.ready === false && pfDrift.issues.some((i) => i.code === 'template_drift'), 'preflight：模板版本漂移 → template_drift 且不 ready')
      // preflight：synth 正例 YAML → ready（validateTemplateText 过、无 warnings）
      const synthDecision = normalizeAgentReply({ kind: 'route', mode: 'synth', message: 'm', rationale: 'r', synth: { yaml: SYNTH_OK_YAML } } as never, catalog, ctx)!
      const pfSynth = preflightDecision(synthDecision, catalog)
      check(pfSynth.ready === true && pfSynth.summary?.mode === 'synth', 'preflight：合法 synth 模板 → ready（结构闸通过）')
      // preflight：route 缺载荷 → route_invalid
      const emptyDecision = agentDecisionSchema.parse({ mode: 'template', roleKey: 'planner', confidence: 0.6, rationale: 'r' })
      const pfEmpty = preflightDecision(emptyDecision, catalog)
      check(pfEmpty.ready === false && pfEmpty.summary === null, 'preflight：template 决策缺 templateRun 载荷 → route_invalid·summary=null')
      // materializeInputSpec + toWorkflowToken：prev 语义
      const withInput = normalizeAgentReply({
        kind: 'route', mode: 'template', message: 'm', rationale: 'r',
        templateRun: { templateKey: catalog[0]!.key, inputSpec: { t: { kind: 'text', value: 'hi' }, n: { kind: 'number', value: 3 }, d: { kind: 'default' } } },
      } as never, catalog, ctx)!
      const mat = materializeInputSpec(withInput)
      check(mat['t'] === 'hi' && mat['n'] === 3 && !('d' in mat), 'materializeInputSpec：text/number 落值、default 不参与物化')
      check(toWorkflowToken({ kind: 'text', value: 'hi' }) === 'hi' && toWorkflowToken({ kind: 'prev', ref: 'script' }) === '$prev.assets:script' && toWorkflowToken({ kind: 'default' }) === undefined, 'toWorkflowToken：text 透传 / prev 补 $prev.assets: 前缀 / default→undefined')
    },

    // ================= side-cards：各会话态 → 卡片流投影（顺序敏感） =================
    'side-cards': async () => {
      const base = { agentMode: true, decisionMode: null, hasPlan: false, confirmable: false, workflowId: null, chainAwaiting: false, hasRun: false, runStatus: null, hasReview: false, hasResult: false, hasArtifacts: false, hasReverseDeliverable: false, awaitingClarify: false } as const
      check(keysOf(computeSideCards({ ...base, status: 'planning' })) === 'planning', 'planning 态 → 仅 planning 卡')
      check(keysOf(computeSideCards({ ...base, status: 'draft' })) === 'guide', 'draft 无 run 无反推产物 → guide 引导卡')
      // 纯图片反推交付：draft·无方案·无 run 但携反推产物 → 右侧抬 reverseAnalysis 成果卡（取代 guide）
      check(keysOf(computeSideCards({ ...base, status: 'draft', hasReverseDeliverable: true })) === 'reverseAnalysis', 'draft + 反推产物 → reverseAnalysis 成果卡')
      // clarify 追问态：draft·无方案·无 run 时抬「待你补充」卡，取代固定 guide（体现对话上下文）
      check(keysOf(computeSideCards({ ...base, status: 'draft', awaitingClarify: true })) === 'clarify', 'draft + clarify 追问 → clarify 待补充卡')
      check(keysOf(computeSideCards({ ...base, status: 'draft', awaitingClarify: true, hasReverseDeliverable: true })) === 'reverseAnalysis', '反推产物优先于 clarify 卡（交付不被追问遮盖）')
      // 历史 easy 方案只读不再出确认卡：ready+plan 携反推产物 → reverseAnalysis，纯 plan → guide
      check(keysOf(computeSideCards({ ...base, status: 'ready', hasPlan: true, hasReverseDeliverable: true })) === 'reverseAnalysis', 'ready+plan 携反推产物 → reverseAnalysis（历史 plan 不再占确认卡）')
      check(keysOf(computeSideCards({ ...base, status: 'ready', decisionMode: 'template' })) === 'decisionCard', 'ready + route 决策 → decisionCard')
      check(keysOf(computeSideCards({ ...base, status: 'ready', hasPlan: true })) === 'guide', 'ready + 历史 easy 方案 → guide（只读不再出确认卡）')
      check(keysOf(computeSideCards({ ...base, status: 'ready' })) === 'guide', 'ready 但无方案/决策 → guide（兜底）')
      // 有 run：review→chainProgress→result→progress→artifacts 定序
      const full = computeSideCards({ ...base, status: 'started', hasRun: true, runStatus: 'running', hasReview: true, workflowId: 12, hasResult: true, hasArtifacts: true })
      check(keysOf(full) === 'review>chainProgress>result>progress>artifacts', '有 run 全态 → review>chainProgress>result>progress>artifacts 定序')
      // 完成态无审阅/无链：result>progress>artifacts
      const done = computeSideCards({ ...base, status: 'started', hasRun: true, runStatus: 'completed', hasResult: true, hasArtifacts: true })
      check(keysOf(done) === 'result>progress>artifacts', '完成态（无 review/chain）→ result>progress>artifacts')
      // 制作中裸 run：仅 progress
      check(keysOf(computeSideCards({ ...base, status: 'started', hasRun: true, runStatus: 'running' })) === 'progress', '裸 run 制作中 → 仅 progress')
    },

    // ================= legacy：老会话逐字旧路径（零回归锁） =================
    legacy: async () => {
      // 无 roleKey/team 的旧 plan 形不再派生决策（改道直接执行）
      const d = normalizeAgentReply({ kind: 'plan', message: '好', plan: makePlan() } as never, catalog, ctx)
      check(d === null, '旧 plan 形归一 → null（easy 旁注不再产生）')
      // agentMode=false 会话侧卡 → guide（历史 plan 只读，不再出确认卡）
      check(keysOf(computeSideCards({ status: 'ready', agentMode: false, decisionMode: null, hasPlan: true, confirmable: false, workflowId: null, chainAwaiting: false, hasRun: false, runStatus: null, hasReview: false, hasResult: false, hasArtifacts: false, hasReverseDeliverable: false, awaitingClarify: false })) === 'guide', 'legacy/easy 会话 ready → guide（只读不再出确认卡）')
      // 老三形联合可解析老 clarify / 老 plan（新字段可选，向后兼容）
      check(agentReplySchema.safeParse({ kind: 'clarify', message: '问', questions: ['问题'] }).success, '老 clarify 回复仍解析（联合向后兼容）')
      check(agentReplySchema.safeParse({ kind: 'plan', message: '方案', plan: makePlan() }).success, '老 plan 回复仍解析（roleKey/team 可选）')
      // creationPlanSchema 逐字不动：基线轻方案仍通过（哈希不变式基座）
      check(creationPlanSchema.safeParse(makePlan()).success, '基线轻方案通过 creationPlanSchema（逐字零回归）')
      // route 分支为 strict 且缺必填键被拒（新增分支不放宽、也不影响老 plan/clarify 解析）
      check(!agentReplySchema.safeParse({ kind: 'route', mode: 'template' }).success, 'route 分支缺 message/rationale → strict 拒绝（新形不放宽契约）')
    },

    // ============ roles：注册表派生 + 兜底不变式 + 模板调度范围真闸（正负对照 + 变异自证） ============
    roles: async () => {
      const keys = ROLE_CARDS.map((r) => r.key)
      const catalogKeys = catalog.map((t) => t.key)
      const fallback = getRole(FALLBACK_ROLE)
      // 规模下限：注册表被误删到只剩兜底角色时，本探针不得继续报绿
      check(keys.length >= 4 && keys.includes(FALLBACK_ROLE), `角色注册表规模达标（${keys.length} 角：${keys.join(', ')}）`)
      check(resolveRole('no-such-role').key === FALLBACK_ROLE && isRegisteredRole('no-such-role') === false, '未注册 key 归一回落 planner + isRegisteredRole=false')
      // 兜底角色必须全目录放行：否则「越界拉回兜底」这个动作自身可能仍越界，留痕就成了假话
      check(fallback?.templateKeys === '*', `兜底角色 templateKeys='*'（拉回后必然落在自身范围内，不会二次越界）`)
      check(!!fallback && roleCan(fallback, 'template', catalogKeys[0]!) && roleCan(fallback, 'synth'), `兜底角色 mode 全档可产出且 '*' 放行任意目录模板`)
      // 声明面收口：easy 已退场，任何角色重新声明它都是把批准链从后门接回来
      const synthRoles = ROLE_CARDS.filter((r) => r.modes.includes('synth')).map((r) => r.key)
      const easyRoles = ROLE_CARDS.filter((r) => r.modes.includes('easy')).map((r) => r.key)
      check(synthRoles.length === 1 && synthRoles[0] === FALLBACK_ROLE, `synth 临时编排仍单角色独占（在册：${synthRoles.join(', ') || '无'}）`)
      check(easyRoles.length === 0, `无角色声明 easy（复活迹象：${easyRoles.join(', ') || '无'}）`)
      check(keys.every((k) => {
        const card = getRole(k)!
        return !!card.name && !!card.blurb && !!card.personaFile
      }), '每角均有署名中文名／一句话定位／人设文件路径（缺项即无法被路由提示点名）')

      // 人设正文非空：只有注册表条目、没有 md 正文的角色就是一枚纯署名装饰
      let personaThrew = false
      const personaEmpty: string[] = []
      for (const k of keys) {
        try {
          if (!personaPrompt(k).trim()) personaEmpty.push(k)
        } catch {
          personaThrew = true
        }
      }
      check(!personaThrew && personaEmpty.length === 0, `全角色人设文件可读且非空（抛错 ${String(personaThrew)}／空正文：${personaEmpty.join(', ') || '无'}）`)
      const prompt = renderRolesForPrompt()
      check(keys.every((k) => prompt.includes(k)), 'renderRolesForPrompt 覆盖全部角色 key（注入路由提示）')
      const { buildAgentSystemMessages } = await import('../src/services/creation-chat/agent-run')
      const markersOf = (text: string) => [...text.matchAll(/【角色人设｜([a-z0-9_-]+)】/g)].map((m) => m[1]!)
      // 路由信息全量进 system，人设正文按候选注入：注册表每角 key 与定位一个都不能少，人设正文只给 ≤2 位
      const sys = (await buildAgentSystemMessages({ catalog, allowedAssetIds: [], userText: '帮我做一条短视频' })).map((m) => m.content).join('\n')
      check(keys.every((k) => sys.includes(k) && sys.includes(getRole(k)!.blurb)), '规划 system 注入全量角色注册表（每角 key 与定位均在）')
      const sysMarkers = markersOf(sys)
      check(sysMarkers.length <= PERSONA_CANDIDATES_MAX && sysMarkers.includes(FALLBACK_ROLE),
        `人设正文只注入候选角色（本轮注入 ${sysMarkers.join(', ')}；上限 ${PERSONA_CANDIDATES_MAX} 且必含兜底角色）`)
      // 期望值取「当前生效人设」（运营可改 role_configs.personaFile），与注入侧同源，避免运营态假 FAIL。
      const bundle = await rolePersonaBundle()
      const plannerHead = (bundle.find((b) => b.roleKey === FALLBACK_ROLE)?.content ?? '').slice(0, 40)
      check(!!plannerHead && sys.includes(plannerHead), '注入内容确为人设文件正文（兜底角色前 40 字命中当前生效人设）')

      // 范围闸样本全部从「注册表 × 可调度目录」派生：探针不认角色名也不认模板名，
      // 加角色／改清单只动真源，不必回来补断言字面量。
      const scoped = ROLE_CARDS.filter((r) => r.templateKeys !== '*' && r.modes.includes('template'))
      const scopeRows = scoped.map((role) => {
        const allowed = (role.templateKeys as string[]).filter((k) => catalogKeys.includes(k))
        return {
          role,
          inside: allowed[0] ?? '',
          inside2: allowed[1] ?? '',
          outside: catalogKeys.find((k) => !allowed.includes(k)) ?? '',
        }
      })
      check(scopeRows.length >= 3 && scopeRows.every((r) => r.inside && r.inside2 && r.outside),
        `每个专精角色都能从目录取到清单内两枚与清单外一枚样本（样本不足：${scopeRows.filter((r) => !r.inside || !r.inside2 || !r.outside).map((r) => r.role.key).join(', ') || '无'}）`)

      const routeAs = (roleKey: string, templateKey: string) => normalizeAgentReply(
        { kind: 'route', mode: 'template', message: 'm', rationale: 'r', roleKey, templateRun: { templateKey } } as never, catalog, ctx)
      const chainAs = (roleKey: string, templateKeys: string[]) => normalizeAgentReply(
        { kind: 'route', mode: 'chain', message: 'm', rationale: 'r', roleKey, chain: templateKeys.map((k) => ({ templateKey: k })) } as never, catalog, ctx)

      // 负向：调度范围外模板 → 署名换成兜底角色，且留痕点名越界的那一枚
      const blocked = scopeRows.map(({ role, outside }) => {
        const d = routeAs(role.key, outside)
        return { key: role.key, kept: d?.roleKey === role.key, toFallback: d?.roleKey === FALLBACK_ROLE, named: d?.capabilityNotes.some((n) => n.includes(outside)) ?? false }
      })
      check(blocked.every((b) => b.toFallback && b.named && !b.kept),
        `调度范围外模板被拉回兜底角色并点名留痕（未拦住：${blocked.filter((b) => !b.toFallback || !b.named).map((b) => b.key).join(', ') || '无'}）`)
      // 阳性对照：清单内模板逐角色保持署名且零留痕——缺这一条，「恒拉回兜底」也能把上一条撑绿
      const kept = scopeRows.map(({ role, inside }) => {
        const d = routeAs(role.key, inside)
        return { key: role.key, ok: d?.roleKey === role.key && (d?.capabilityNotes.length ?? -1) === 0 }
      })
      check(kept.every((k) => k.ok), `清单内模板不误伤专精角色（被误拉回或误留痕：${kept.filter((k) => !k.ok).map((k) => k.key).join(', ') || '无'}）`)
      // 一句话任务把目录锁在用户点选的模板上、模型不选型：该路径关掉范围闸，
      // 否则每次点选跨角色范围的模板都会挤进一条用户无从行动的越界备注。
      const offScope = scopeRows.map(({ role, outside }) => {
        const d = normalizeAgentReply(
          { kind: 'route', mode: 'template', message: 'm', rationale: 'r', roleKey: role.key, templateRun: { templateKey: outside } } as never,
          catalog, { ...ctx, roleScope: false })
        return { key: role.key, ok: d?.roleKey === role.key && (d?.capabilityNotes.length ?? -1) === 0 }
      })
      check(offScope.every((o) => o.ok), `关掉范围闸后清单外模板保持署名且零留痕（一句话任务路径）：${offScope.filter((o) => !o.ok).map((o) => o.key).join(', ') || '全部保持'}`)
      // 关闸只关范围，不关 mode 能力：缺执行能力的角色仍必须被兜底角色承接
      const modeStillGated = scopeRows.map(({ role, inside }) => {
        const d = normalizeAgentReply(
          { kind: 'route', mode: 'synth', message: 'm', rationale: 'r', roleKey: role.key, synth: { yaml: SYNTH_OK_YAML } } as never,
          catalog, { ...ctx, roleScope: false })
        return { key: role.key, toFallback: d?.roleKey === FALLBACK_ROLE, inside }
      })
      check(modeStillGated.every((m) => m.toFallback), `关范围闸不关能力闸：无 synth 的角色仍被兜底承接（未拦：${modeStillGated.filter((m) => !m.toFallback).map((m) => m.key).join(', ') || '无'}）`)
      // 链式：任一段越界即整链换署名（一条决策只有一个署名位，逐段换角会撕开问责面）。
      // 样本只取不带附加调度闸的专精角色：范围内但未登记衔接／未带审片闸的链会被那道闸另外拉回，
      // 那是另一道题（由角色附加调度闸段逐条核验），混进来会把两道闸的判据读成一道。
      const plainRows = scopeRows.filter(({ role }) => !hasExtraGate(role))
      check(plainRows.length >= 2, `范围闸样本能取到不带附加调度闸的专精角色（实得 ${plainRows.length} 枚：${plainRows.map((r) => r.role.key).join(', ') || '无'}）`)
      const chainRows = plainRows.map(({ role, inside, inside2, outside }) => ({
        key: role.key,
        mixed: chainAs(role.key, [inside, outside])?.roleKey,
        clean: chainAs(role.key, [inside, inside2])?.roleKey,
      }))
      check(chainRows.every((c) => c.mixed === FALLBACK_ROLE && c.clean === c.key),
        `链一段越界即整链由兜底承接、全段合规则保持原角色（不符：${chainRows.filter((c) => c.mixed !== FALLBACK_ROLE || c.clean !== c.key).map((c) => c.key).join(', ') || '无'}）`)
      // synth 无目标模板：空样本不得被范围闸当成越界（否则临时编排永远落不到任何角色）
      const synthDec = normalizeAgentReply({ kind: 'route', mode: 'synth', message: 'm', rationale: 'r', roleKey: FALLBACK_ROLE, synth: { yaml: SYNTH_OK_YAML } } as never, catalog, ctx)
      check(synthDec?.mode === 'synth' && (synthDec?.capabilityNotes.length ?? -1) === 0, 'synth 归一不被范围闸误伤（无目标模板即无越界）')
      // 模板键缺失（空串）由目录核验拒绝，不得被范围闸冒充成一枚越界模板名
      const missingKey = (() => {
        try {
          normalizeAgentReply({ kind: 'route', mode: 'template', message: 'm', rationale: 'r', roleKey: scopeRows[0]!.role.key, templateRun: { templateKey: '' } } as never, catalog, ctx)
          return { threw: false, note: '' }
        } catch (err) {
          return { threw: true, note: String((err as Error).message) }
        }
      })()
      check(missingKey.threw && !missingKey.note.includes('的调度范围不含模板「」'), `模板键缺失走目录核验拒绝、不产生空模板名的范围留痕（${missingKey.threw ? '已拒绝' : '未拒绝'}）`)

      // 变异自证（内存改注册表、不落盘、finally 还原）：把越界样本塞进该角色调度范围，拉回必须消失。
      // 缺这一条，上面的负向断言可能只是「该角色本来就调度不了任何东西」的恒真。
      // 同样只用不带附加调度闸的角色：给 qc 塞一枚无闸模板后，拦住它的已是审片闸口而非范围闸，读数会假红。
      const registrySnapshot = ROLE_CARDS.map((r) => `${r.key}:${String(r.templateKeys)}`).join('|')
      const patched: Array<{ role: (typeof ROLE_CARDS)[number], before: (typeof ROLE_CARDS)[number]['templateKeys'] }> = []
      let healed = 0
      try {
        for (const { role, outside } of plainRows) {
          patched.push({ role, before: role.templateKeys })
          role.templateKeys = [...(role.templateKeys as string[]), outside]
        }
        healed = plainRows.filter(({ role, outside }) => {
          const d = routeAs(role.key, outside)
          return d?.roleKey === role.key && !d.capabilityNotes.some((n) => n.includes(outside))
        }).length
      } finally {
        for (const { role, before } of patched) role.templateKeys = before
      }
      check(healed === plainRows.length && plainRows.length > 0, `变异自证：塞进调度范围后拉回消失（${healed}/${plainRows.length} 枚角色转为放行）`)
      check(ROLE_CARDS.map((r) => `${r.key}:${String(r.templateKeys)}`).join('|') === registrySnapshot, `变异还原后注册表逐位一致（复原 ${patched.length} 枚）`)

      // 人设按需注入：无领域信号只留兜底角色；用某专精角色「独占模板」（其它专精角色都调度不了）的名称/描述作话语，该角色必入选
      check(JSON.stringify(selectPersonaCandidates('改短一点', catalog)) === JSON.stringify([FALLBACK_ROLE]), '无领域信号的话语只注入兜底角色人设（不白付专精人设的预算）')
      const exclusiveSamples = scoped.map((role) => {
        const others = scoped.filter((r) => r.key !== role.key)
        const own = (role.templateKeys as string[]).filter((k) => catalogKeys.includes(k) && others.every((o) => !(o.templateKeys as string[]).includes(k)))
        return { role, templateKey: own[0] ?? '' }
      }).filter((s) => s.templateKey)
      const pickedRight = exclusiveSamples.map(({ role, templateKey }) => {
        const entry = catalog.find((t) => t.key === templateKey)!
        const cands = selectPersonaCandidates(`请用「${entry.name}」：${entry.description ?? ''}`, catalog)
        return { key: role.key, ok: cands.includes(role.key) && cands.length <= PERSONA_CANDIDATES_MAX && cands.includes(FALLBACK_ROLE), cands }
      })
      check(exclusiveSamples.length > 0 && pickedRight.every((p) => p.ok),
        `独占模板的话语信号选中对应专精角色（命中 ${pickedRight.filter((p) => p.ok).length}/${exclusiveSamples.length}${pickedRight.some((p) => !p.ok) ? `；未中：${pickedRight.filter((p) => !p.ok).map((p) => p.key).join(', ')}` : ''}）`)

      // 变异自证（内存扩充注册表、不落盘、finally 还原）：再加三枚角色，注册表行数确实增长，
      // 但注入的人设正文枚数不随之增长——「注册表全量注入人设」的回退会在这里立刻变红。
      const sampleText = (() => {
        const s = exclusiveSamples[0]!
        const entry = catalog.find((t) => t.key === s.templateKey)!
        return `请用「${entry.name}」：${entry.description ?? ''}`
      })()
      const injectProfile = async () => {
        const msgs = await buildAgentSystemMessages({ catalog, allowedAssetIds: [], userText: sampleText })
        const textOf = (needle: string) => {
          const hit = msgs.find((m) => typeof m.content === 'string' && m.content.includes(needle))
          return typeof hit?.content === 'string' ? hit.content : ''
        }
        return { personas: markersOf(textOf('【角色人设｜')), registryText: textOf('【角色注册表】') }
      }
      const before = await injectProfile()
      const cards = ROLE_CARDS as unknown as Array<Record<string, unknown>>
      const added: Array<Record<string, unknown>> = []
      let grownRows = 0
      let afterPersonas: string[] = []
      try {
        for (let i = 0; i < 3; i++) {
          const src = scoped[i % scoped.length]!
          const clone: Record<string, unknown> = { ...src, key: `probe-extra-${i}`, name: `加位${i}` }
          added.push(clone)
          cards.push(clone)
        }
        const after = await injectProfile()
        grownRows = added.filter((c) => after.registryText.includes(String(c.name))).length
        afterPersonas = after.personas
      } finally {
        for (const c of added) {
          const idx = cards.indexOf(c)
          if (idx >= 0) cards.splice(idx, 1)
        }
      }
      check(grownRows === added.length, `变异生效：内存加位后注册表多出 ${grownRows}/${added.length} 行（证明变异真的进了注入面）`)
      check(afterPersonas.length === before.personas.length && afterPersonas.length <= PERSONA_CANDIDATES_MAX,
        `变异自证：注册表加人后人设注入枚数不增长（加人前 ${before.personas.length} → 加人后 ${afterPersonas.length}，上限 ${PERSONA_CANDIDATES_MAX}）`)
      check(ROLE_CARDS.length === keys.length, `变异还原后注册表规模复原（${ROLE_CARDS.length}/${keys.length}）`)
    },

    // ============ role-gates：角色自带附加调度闸（排产衔接／审片闸口／配音／剪辑合成／合规核验）真闸 + 目录侧变异自证 ============
    'role-gates': async () => {
      const catalogKeys = catalog.map((t) => t.key)
      const ownKeys = (r: (typeof ROLE_CARDS)[number]) =>
        r.templateKeys === '*' ? catalogKeys : (r.templateKeys as string[]).filter((k) => catalogKeys.includes(k))
      const routeAs = (roleKey: string, templateKey: string, extra?: { roleScope?: boolean }) => normalizeAgentReply(
        { kind: 'route', mode: 'template', message: 'm', rationale: 'r', roleKey, templateRun: { templateKey } } as never,
        catalog, extra?.roleScope === false ? { ...ctx, roleScope: false } : ctx)
      const chainAs = (roleKey: string, templateKeys: string[]) => normalizeAgentReply(
        { kind: 'route', mode: 'chain', message: 'm', rationale: 'r', roleKey, chain: templateKeys.map((k) => ({ templateKey: k })) } as never, catalog, ctx)
      const clean = (d: { roleKey: string; capabilityNotes: string[] } | null | undefined, roleKey: string) =>
        !!d && d.roleKey === roleKey && d.capabilityNotes.length === 0

      // 附加调度闸的在册判据全部从「注册表 × 可调度目录」派生：不认角色名也不认模板名
      const gateOwners = ROLE_CARDS.filter(hasExtraGate)
      check(gateOwners.length >= 5, `至少五枚角色自带附加调度闸（在册：${gateOwners.map((r) => r.key).join(', ') || '无'}）`)
      const ghosts = ROLE_CARDS.filter((r) => r.templateKeys !== '*')
        .flatMap((r) => (r.templateKeys as string[]).filter((k) => !catalogKeys.includes(k)).map((k) => `${r.key}:${k}`))
      check(ghosts.length === 0, `各角色调度范围全部命中可调度目录（幽灵模板名：${ghosts.join(', ') || '无'}）`)

      // 事实型调度闸同形：注册表旗标 × 目录能力字段 × 留痕词 × 注入标记 × 出厂步骤判据。再加一枚同类闸只在这张表加一行。
      type RawStep = { action: string; gate?: { mode?: string; skip_label?: string } }
      const factAxes = [
        {
          flag: 'reviewGateOnly', field: 'reviewGate', token: '审片闸口', note: '审阅闸口', marker: '人工审阅闸口', line: '只接自带不可免审',
          derive: (s: RawStep) => s.gate?.mode === 'required' && !s.gate.skip_label,
        },
        {
          flag: 'voiceTrackOnly', field: 'voiceTrack', token: '配音环节', note: '配音环节', marker: '含配音环节', line: '只接链上含配音',
          derive: (s: RawStep) => s.action === 'tts',
        },
        {
          flag: 'postEditOnly', field: 'postEdit', token: '剪辑合成', note: '成片合成', marker: '含剪辑合成环节', line: '只接链上含成片合成',
          derive: (s: RawStep) => s.action === 'ffmpeg_merge' || s.action === 'subtitle',
        },
        {
          flag: 'complianceOnly', field: 'complianceCheck', token: '合规核验', note: '合规核验', marker: '含合规核验环节', line: '只接链上含合规核验',
          derive: (s: RawStep) => s.action === 'compliance_check',
        },
      ] as const
      const { loadTemplate } = await import('../src/pipeline/loader')
      for (const axis of factAxes) {
        // 目录字段必须与出厂 YAML 的步骤判据同源：动作名写错一位，闸就会静默挂在别的能力上
        const drift = catalog.filter((t) => t[axis.field] !== (loadTemplate(t.key).steps as RawStep[]).some(axis.derive)).map((t) => t.key)
        check(drift.length === 0, `目录${axis.token}字段逐枚复算自出厂步骤（漂移：${drift.join(', ') || '无'}）`)
        const yes = catalog.filter((t) => t[axis.field]).map((t) => t.key)
        const no = catalog.filter((t) => !t[axis.field]).map((t) => t.key)
        // 目录侧无区分度（全具或全不具）时这道闸是恒真式，正向断言会冒充通过
        check(yes.length > 0 && no.length > 0, `目录${axis.token}事实有区分度（具备 ${yes.length} 枚／不具备 ${no.length} 枚）`)
        const owners = ROLE_CARDS.filter((r) => r[axis.flag])
        const idle = owners.filter((r) => !ownKeys(r).some((k) => yes.includes(k))).map((r) => r.key)
        const bad = owners.flatMap((r) => ownKeys(r).filter((k) => !yes.includes(k)).map((k) => `${r.key}:${k}`))
        // 声明面与目录事实必须同源：清单里混进不具备该事实的模板，就是拿角色名当判据写出来的范围
        check(owners.length > 0 && idle.length === 0 && bad.length === 0,
          `${axis.token}角色都真有可调度目标且声明的模板全具备该目录事实（空闸面：${idle.join(', ') || '无'}；不符：${bad.join(', ') || '无'}）`)
        const entryOfKey = (k: string) => catalog.find((t) => t.key === k)!
        const rows = owners.map((r) => {
          // 逐台记下目录条目与变异前取值：一台记一次会把「其余各台」漏在变异面之外
          const cells = ownKeys(r).filter((k) => yes.includes(k)).map((k) => ({ target: k, entry: entryOfKey(k), was: entryOfKey(k)[axis.field] }))
          return { key: r.key, cells }
        })
        // 链式取样须两段起（单段会被「链至少两段」拒绝，那是契约错而非闸错）：相邻段两两成对，逐对既作正向也作变异面
        const pairRows = rows.filter((x) => x.cells.length >= 2)
        const adjPairs = pairRows.flatMap((x) => x.cells.slice(0, -1).map((head, i) => ({ key: x.key, head, tail: x.cells[i + 1]! })))
        const singles = rows.flatMap((x) => x.cells.map((c) => ({ key: x.key, target: c.target })))
        check(adjPairs.length > 0 && singles.every((s) => clean(routeAs(s.key, s.target), s.key)) && adjPairs.every((p) => clean(chainAs(p.key, [p.head.target, p.tail.target]), p.key)),
          `具备${axis.token}的目标在单模板与链式下都保持本角色署名且零留痕（取样 ${singles.length} 枚单模板、${adjPairs.length} 对链；误伤：${[...singles.filter((s) => !clean(routeAs(s.key, s.target), s.key)).map((s) => s.key), ...adjPairs.filter((p) => !clean(chainAs(p.key, [p.head.target, p.tail.target]), p.key)).map((p) => p.key)].join(', ') || '无'}）`)
        check(singles.every((s) => clean(routeAs(s.key, s.target, { roleScope: false }), s.key)),
          `关掉调度范围闸时${axis.token}闸同样让位（一句话任务路径 ${singles.length} 枚零留痕）`)

        // 变异自证（内存改目录事实、finally 逐位还原）：抹掉事实 → 拉回必须出现。
        // 缺这一条，上一条正向断言可能只是「该角色本来就拦不住任何事」的恒绿。
        const snapshot = catalog.map((t) => `${t.key}:${t[axis.field]}`).join('|')
        // 逐枚变异该角色清单内的每一台合格模板：只验一台可能只是「这一台恰好走对了分支」
        let flipped = 0
        try {
          for (const x of rows) for (const c of x.cells) c.entry[axis.field] = false
          flipped = rows.reduce((n, x) => n + x.cells.filter((c) => {
            const d = routeAs(x.key, c.target)
            return d?.roleKey === FALLBACK_ROLE && !!d?.capabilityNotes.some((nn) => nn.includes(c.target) && nn.includes(axis.note))
          }).length, 0)
        } finally {
          for (const x of rows) for (const c of x.cells) c.entry[axis.field] = c.was
        }
        const total = rows.reduce((n, x) => n + x.cells.length, 0)
        check(flipped === total && total > 0,
          `变异自证：抹掉目标模板的${axis.token}事实后该角色署名即被拉回并点名模板（${flipped}/${total} 枚转为拦截）`)
        check(catalog.map((t) => `${t.key}:${t[axis.field]}`).join('|') === snapshot, `目录变异还原后${axis.token}事实逐位一致`)

        // 链式逐段核验：每一对相邻段，抹头段与抹尾段各自只点名被抹那一段——两段一起抹分不清「闸真读事实」与「一律判死」
        let namedHead = 0
        let namedTail = 0
        const blameOnly = (d: { roleKey: string; capabilityNotes: string[] } | null, hit: string, keep: string) =>
          d?.roleKey === FALLBACK_ROLE && d.capabilityNotes.some((nn) => nn.includes(`「${hit}」`) && !nn.includes(`「${keep}」`))
        try {
          for (const p of adjPairs) {
            const pair = [p.head.target, p.tail.target]
            p.head.entry[axis.field] = false
            if (blameOnly(chainAs(p.key, pair), p.head.target, p.tail.target)) namedHead++
            p.head.entry[axis.field] = p.head.was
            p.tail.entry[axis.field] = false
            if (blameOnly(chainAs(p.key, pair), p.tail.target, p.head.target)) namedTail++
            p.tail.entry[axis.field] = p.tail.was
          }
        } finally {
          for (const x of pairRows) for (const c of x.cells) c.entry[axis.field] = c.was
        }
        check(adjPairs.length > 0 && namedHead === adjPairs.length && namedTail === adjPairs.length,
          `变异自证：链式逐段核验${axis.token}且备注只点名被抹掉事实的那一段（相邻段 ${adjPairs.length} 对，头段 ${namedHead}、尾段 ${namedTail} 枚命中）`)
        check(catalog.map((t) => `${t.key}:${t[axis.field]}`).join('|') === snapshot, `链式变异还原后${axis.token}事实逐位一致`)
        check(singles.every((s) => clean(routeAs(s.key, s.target), s.key)) && adjPairs.every((p) => clean(chainAs(p.key, [p.head.target, p.tail.target]), p.key)),
          `目录变异还原后${axis.token}的正向取样复原（变异未污染后续判定）`)
      }

      // —— 排产衔接闸：只认目录登记的推荐下游，未登记的衔接整链改由兜底角色承接
      const nextOwners = ROLE_CARDS.filter((r) => r.chainNextOnly)
      const entryOf = (k: string) => catalog.find((t) => t.key === k)
      const nextOf = (k: string) => entryOf(k)?.next ?? []
      const edgesOf = (r: (typeof ROLE_CARDS)[number]): Array<readonly [string, string]> => {
        const list = ownKeys(r)
        return list.flatMap((a) => nextOf(a).filter((n) => list.includes(n)).map((b) => [a, b] as const))
      }
      const nextRows = nextOwners.flatMap((r) => {
        const list = ownKeys(r)
        return edgesOf(r).map((edge) => {
          // 反例须落在该角色自己的调度范围内：否则先被范围闸拦下，测不到衔接闸
          const stray = list.find((k) => k !== edge[0] && !nextOf(edge[0]).includes(k)) ?? ''
          return {
            key: r.key, edge, stray,
            kept: chainAs(r.key, [edge[0], edge[1]]),
            broken: stray ? chainAs(r.key, [edge[0], stray]) : null,
            single: routeAs(r.key, edge[0]),
          }
        })
      })
      check(nextOwners.length > 0 && nextRows.length > 0 && nextRows.every((x) => !!x.stray),
        `排产衔接闸角色均有可走的已登记产线、且每条边都取到一枚范围内未登记衔接作反例（缺样本：${nextRows.filter((x) => !x.stray).map((x) => x.key).join(', ') || '无'}；边数 ${nextRows.length}）`)
      check(nextRows.every((x) => clean(x.kept, x.key)),
        `沿已登记下游衔接的排产链保持署名且零留痕（误伤：${nextRows.filter((x) => !clean(x.kept, x.key)).map((x) => `${x.key}:${x.edge.join('→')}`).join(', ') || '无'}）`)
      const unhooked = nextRows.filter((x) => x.broken?.roleKey === FALLBACK_ROLE && !!x.broken?.capabilityNotes.some((n) => n.includes(`${x.edge[0]}→${x.stray}`)))
      check(unhooked.length === nextRows.length && nextRows.length > 0,
        `未登记的衔接被拉回兜底角色并点名衔接对（未拦住：${nextRows.filter((x) => !unhooked.includes(x)).map((x) => `${x.key}:${x.edge[0]}→${x.stray}`).join(', ') || '无'}）`)
      // 三段链的第三段越界也必须拦住：判据要逐对复核相邻衔接，不能只看头一段。
      // 越界对直接从目录算出（不假设「一定越界」）：目录若把这条衔接登记上了，判据就该反过来保持署名。
      const unregisteredPairs = (ks: string[]) => ks.slice(1).map((k, i) => [ks[i]!, k] as const).filter(([p, c]) => !nextOf(p).includes(c))
      const tailRows = nextRows.map((x) => {
        const keys = [x.edge[0], x.edge[1], x.stray]
        const bad = unregisteredPairs(keys)
        return { ...x, keys, bad, decision: chainAs(x.key, keys) }
      })
      const tailWrong = tailRows.filter((x) => {
        const named = (x.decision?.capabilityNotes ?? []).every((n) => x.bad.every(([p, c]) => n.includes(`${p}→${c}`)))
        return x.bad.length ? x.decision?.roleKey !== FALLBACK_ROLE || !named : !clean(x.decision, x.key)
      })
      check(tailRows.length > 0 && tailWrong.length === 0,
        `三段链逐对复核衔接（尾段越界同样拉回并点名、全登记则保持署名；不符：${tailWrong.map((x) => `${x.key}:${x.keys.join('→')}`).join(', ') || '无'}）`)
      check(nextRows.every((x) => clean(x.single, x.key)),
        '衔接闸只管链式不管单模板（不误伤 mode=template）')

      // 变异自证（逐条删掉已登记下游边）：原本合规的排产链必须转为被拉回——证明判据真读推荐下游而非硬编码角色名
      const edgeRestore = nextRows.map((x) => {
        const entry = entryOf(x.edge[0])!
        return { key: x.key, pair: x.edge, entry, before: [...(entry.next ?? [])] }
      })
      // 变异自证（逐条删掉已登记下游边）：原本合规的排产链必须转为被拉回——证明判据真读推荐下游而非硬编码角色名。
      // 逐条独立变异并当场还原：同源的兄弟边若一次性改同一入口，后写会覆盖前写，未断的边会冒充成"仍然拦住"。
      const nextSnapshot = catalog.map((t) => `${t.key}:${String(t.next)}`).join('|')
      let severed = 0
      let siblingRows = 0
      let siblingsKept = 0
      for (const r of edgeRestore) {
        try {
          r.entry.next = r.before.filter((n) => n !== r.pair[1])
          if (chainAs(r.key, [r.pair[0], r.pair[1]])?.roleKey === FALLBACK_ROLE) severed++
          // 对照：同源的其它已登记衔接仍须放行（闸按边判定，不是一断就把整枚角色判死）
          const sibling = edgeRestore.find((o) => o !== r && o.key === r.key && o.pair[0] === r.pair[0] && o.pair[1] !== r.pair[1])
          if (sibling) {
            siblingRows++
            if (clean(chainAs(sibling.key, [sibling.pair[0], sibling.pair[1]]), sibling.key)) siblingsKept++
          }
        } finally {
          r.entry.next = r.before
        }
      }
      check(severed === edgeRestore.length && edgeRestore.length > 0,
        `变异自证：逐条删掉已登记下游边后合规链均转为被拉回（${severed}/${edgeRestore.length} 枚转为拦截）`)
      check(siblingRows === 0 || siblingsKept === siblingRows,
        `断一条边不误伤同源其它登记边（对照 ${siblingsKept}/${siblingRows} 枚仍放行）`)
      check(catalog.map((t) => `${t.key}:${String(t.next)}`).join('|') === nextSnapshot, '目录变异还原后推荐下游逐位一致')
      check(nextRows.every((x) => clean(x.kept, x.key) && clean(chainAs(x.key, [x.edge[0], x.edge[1]]), x.key)),
        '两笔目录变异还原后合规链复原（变异未污染后续判定）')

      // 闸口必须对模型可见：看不见的约束只会让每一轮规划都被动挨一次拉回
      const rolePrompt = renderRolesForPrompt()
      const roleLine = (k: string) => rolePrompt.split('\n').find((l) => l.startsWith(`- ${k}「`)) ?? ''
      const undeclared = gateOwners.filter((r) => {
        const axis = factAxes.find((a) => r[a.flag])
        return !(axis ? roleLine(r.key).includes(axis.line) : roleLine(r.key).includes('推荐下游衔接'))
      }).map((r) => r.key)
      check(undeclared.length === 0,
        `角色注册表注入行显式声明各自的附加调度闸（未声明：${undeclared.join(', ') || '无'}）`)
      const { renderCatalogForPrompt } = await import('../src/services/creation-chat/agent/template-catalog')
      // 每模板一块（块内是缩进续行），按「行首 - 」切块而非按分隔符，避免首块无前导分隔符时被漏掉
      const catBlocks: string[] = []
      for (const line of renderCatalogForPrompt(catalog).split('\n')) {
        if (/^- /.test(line)) catBlocks.push(line)
        else if (catBlocks.length) catBlocks[catBlocks.length - 1] += `\n${line}`
      }
      const blockOf = (k: string) => catBlocks.find((b) => b.startsWith(`- ${k} v`)) ?? ''
      // 具备该能力的都标、不具备的都不标：漏标让模型瞎选后挨拉回，误标把不具备能力的链说成具备
      const markerBad = factAxes.flatMap((axis) => {
        const has = catalog.filter((t) => t[axis.field])
        const lacks = catalog.filter((t) => !t[axis.field])
        return [
          ...has.filter((t) => !blockOf(t.key).includes(axis.marker)).map((t) => `${axis.token}漏标:${t.key}`),
          ...lacks.filter((t) => blockOf(t.key).includes(axis.marker)).map((t) => `${axis.token}误标:${t.key}`),
        ]
      })
      check(catBlocks.length === catalog.length && markerBad.length === 0,
        `目录注入块逐枚标注事实型闸口（成块 ${catBlocks.length}/${catalog.length}；不符：${markerBad.join(', ') || '无'}）`)
      const nextBad = catalog.filter((t) => (t.next?.length ?? 0) > 0 !== blockOf(t.key).includes('推荐下游')).map((t) => t.key)
      check(nextBad.length === 0, `目录注入块逐枚标注已登记的推荐下游（不符：${nextBad.join(', ') || '无'}）`)
    },
  }

  await runSections({ log, title: 'M63', checker, sections: SECTIONS, runners, cleanup: envCleanup })
}

void main()
