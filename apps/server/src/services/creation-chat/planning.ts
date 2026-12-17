import { and, desc, eq, inArray, isNull, ne } from 'drizzle-orm'
import { ZodError } from 'zod'
import { db } from '../../db'
import { assets, creationMessages, creationSessions, projects, type CreationSession } from '../../db/schema'
import { chatCompleteDetailed, loadPromptTemplate, type ChatContentPart, type ChatMessage } from '../llm'
import { assetToDataUri } from '../asset-ref'
import { absPathOf } from '../storage'
import { analyzeVideoSource, renderVideoReferenceSummary } from '../../pipeline/actions/video-analyze'
import { analyzeImageSources } from '../../pipeline/actions/image-analyze'
import type { VideoModelCaps } from '../../adapters/video-capabilities'
import { clampPlanToCaps, usableDurations, type ClampReport } from './clamp'
import { buildProjectMemoryContext } from './memory-context'
import { resolveNativeDialogueCaps } from '@agencys/ai-provider-kit'
import { resolveStrictAsrEndpoint } from '../strict-asr'
import { resolveDialogueAsrPolicy } from '../dialogue-asr-policy'
import { attachPlanningTurnUsageToRun, PLANNING_TURN_META_KEY, recordUsage, resolveUnitPrice, recordLlmUsage } from '../usage'
import { createLogger } from '../../logger'
import { checkBudget } from '../budget'
import { creationPlanSchema, CreationError, parsePlanningReply, createSessionSchema, initialDraftSchema, messageSchema, messageFingerprint, MAX_REFS_ANALYSIS, MAX_IMAGE_ANALYSIS, PLAN_DURATION_MIN, PLAN_DURATION_MAX, PLAN_SHOT_DURATION_MAX, type CreationPlan, type CreationRef, type RefsAnalysisEntry, type ImageAnalysisEntry } from './contract'
import { hashJson } from '../../hash'
import { resolveAttachmentRefs, MAX_REFS } from './attachments'
import { preflightPlan, requiredEndpoint, resolveVideoInstanceCapabilities } from './preflight'
import { projectMetaPrompt, renderMetaNotes, resolveDefaultTemplateKey, sanitizeProjectMeta } from './project-meta'
import { deriveRouteHint, wantsReverseIntent, wantsPhotoMontage } from './route-hint'
import { normalizeRefsAnalysis, normalizeImageAnalysis, parseStoryboardDraft, renderStoryboardDraft, renderImageReverseBrief, renderReverseFacts, renderReverseFactsLine, type StoryboardDraftShot } from './refs-analysis'
import { loadReverseSeed, seedContext, selectUnseededRefs } from './reverse-pack'
import { countBgmCandidates } from '../smart-bgm'
import { applyCreationPresets, resolveCreationPresetHint } from './presets'
import { activeProject, creationDetail, creationWrite, readyStatusFromPreflight, sessionRow } from './store'
import { beginPlanningProgress, endPlanningProgress, setPlanningPhase } from './planning-progress'
import { parseAgentReply, type AgentReply, type PlanningReply } from './agent/reply-schema'
import { normalizeAgentReply, decisionHashOf } from './agent/normalize'
import { buildTemplateCatalog, type CatalogEntry } from './agent/template-catalog'
import { getRole, resolveRole } from './agent/roles'
import { agentModeEnabled, buildAgentSystemMessages, persistRouteDecision, insertHandoffIfChanged } from './agent-run'
import { AGENT_TOOL_SCHEMAS } from './agent-tool-schemas'
import type { ToolChannelUsage } from './agent-tool-channel'
import { agentLoopSpec, executeAgentTool } from './agent-tools'
import { AGENT_LOOP_DEFAULT_MAX_STEPS, createAgentLoopRunRow, runAgentToolLoop, type AgentLoopSummary } from './agent-loop'
import { DIRECT_EXECUTION_SYSTEM_MESSAGE, persistAgentDelivery, persistAgentLoopFailure } from './planning-agent-delivery'


const log = createLogger('creation-planning')

/** 规划期模型请求前的既有预算闸：与规划首轮共用同一个 checkBudget 判定单点 */
async function assertPlanningBudget(projectId: number, messages: unknown[], prices: Array<number | null>): Promise<void> {
  const budget = await checkBudget({ projectId, estimatedCost: Buffer.byteLength(JSON.stringify(messages)) * (prices[0] ?? 0) + 24000 * (prices[1] ?? 0) })
  if (budget) throw new CreationError(budget.code, budget.message, 409)
}

/** 规划期每次模型请求（含工具中间轮）的用量入账：沿用规划既有 tokens_in/tokens_out 口径 */
async function recordPlanningAgentUsage(params: {
  projectId: number
  runId: number | null
  provider: string
  model: string | null | undefined
  prices: Array<number | null>
  sessionId: number
  requestKey: string
  planningTurn: string
  usage: ToolChannelUsage | null
}): Promise<void> {
  for (const [index, unit] of (['tokens_in', 'tokens_out'] as const).entries()) {
    await recordUsage({
      projectId: params.projectId,
      runId: params.runId,
      kind: 'llm',
      provider: params.provider,
      model: params.model,
      quantity: params.usage ? (index === 0 ? params.usage.promptTokens : params.usage.completionTokens) : 0,
      unit,
      unitPrice: params.usage ? params.prices[index] : null,
      meta: { sessionId: params.sessionId, requestKey: params.requestKey, usageMissing: !params.usage, [PLANNING_TURN_META_KEY]: params.planningTurn },
    })
  }
}

import { jsonRecord } from './projection'
export { messageSchema, createSessionSchema } from './contract'
/**
 * 首次发送一句话：建 draft 影子项目 + 会话 + 规划（可能产生 LLM 费用）。
 * 项目以 status='draft' 落库：项目列表 / 统计 / 搜索一律不可见（规划记账与参考素材需归属，
 * 故行必须在），点「开始制作」确认时才填好立项信息并转正——用户不会再看到需要顺手改一的草稿项目。
 */
export async function createSession(raw: unknown) {
  const input = createSessionSchema.parse(raw)
  const snapshot = { kind: 'initial_draft' as const, content: input.content, requestKey: input.requestKey, deferPlanning: input.deferPlanning === true, fingerprint: messageFingerprint(input) }
  const id = await creationWrite(() => db.transaction(async (tx) => {
    const [existing] = await tx.select().from(creationSessions).where(eq(creationSessions.requestKey, input.requestKey))
    if (existing) {
      const metadata = await tx.select().from(creationMessages).where(and(eq(creationMessages.sessionId, existing.id), eq(creationMessages.role, 'system')))
      const prior = metadata.map((m) => initialDraftSchema.safeParse(jsonRecord(m.payload))).find((p) => p.success)
      if (prior?.success && (prior.data.fingerprint !== snapshot.fingerprint || prior.data.deferPlanning !== snapshot.deferPlanning)) throw new CreationError('idempotency_conflict', '同一创建键不能用于不同内容或创建模式', 409)
      return existing.id
    }
    const now = Date.now()
    const [project] = await tx.insert(projects).values({ name: input.content.slice(0, 40), brief: input.content, genre: 'other', templateKey: resolveDefaultTemplateKey('other'), status: 'draft', tags: JSON.stringify(['轻松创作']), createdAt: now, updatedAt: now }).returning()
    const [session] = await tx.insert(creationSessions).values({ projectId: project!.id, requestKey: input.requestKey, agentMode: agentModeEnabled() ? 1 : null, createdAt: now, updatedAt: now }).returning()
    await tx.insert(creationMessages).values({ sessionId: session!.id, role: 'system', content: '', payload: JSON.stringify(snapshot), createdAt: now })
    return session!.id
  }))
  await activeProject((await sessionRow(id)).projectId)
  if (input.deferPlanning) return creationDetail(id)
  const { deferPlanning: _deferPlanning, ...message } = input
  return sendCreationMessage(id, message)
}

/** 规划前参考素材注入（有界、可核实、不编造）：
 *  - 风格/主体/首帧图片：命中反推意图 + vision → 多模态逐图反推产可投产 image_prompt（复用 image_analyze 核心）注入反推文本简报；否则仅 vision 实例以 image_url 分片注入供约束画面；无 vision 明告「未纳入理解，仅作生成参考」，不假称看到。
 *  - 参考视频：执行 video_analyze 产出可见/可听摘要注入；需 vision+可用实例，缺失/失败即 blocker（不静默跳过、不编造）。
 *  - BGM：不进 LLM 上下文（仅在 refs 里登记，执行期消费）。
 * 参考解析：视频参考的结构化解析产物不再即弃——随 messages 一并返回（analyses），由调用方编进 plan.refsAnalysis。
 * 图片反推：产物同理随 imageAnalyses 返回，由调用方编进 plan.imageAnalysis（与 refsAnalysis 平行进 planHash）。 */
export async function compileReferenceContext(projectId: number, refs: CreationRef[], vision: boolean, reverseIntent: boolean): Promise<{ messages: ChatMessage[]; analyses: RefsAnalysisEntry[]; imageAnalyses: ImageAnalysisEntry[] }> {
  const out: ChatMessage[] = []
  const analyses: RefsAnalysisEntry[] = []
  const imageAnalyses: ImageAnalysisEntry[] = []
  const imageRefs = refs.filter((r) => r.kind === 'image' && r.role !== 'content')
  if (imageRefs.length > 0) {
    if (vision && reverseIntent) {
      // 图片反推：命中反推措辞 + vision → 逐图多模态反推产 image_prompt（与专业 image-reverse 同源核心），
      // 反推文本简报喂规划作 shots 画面/风格基准；不再重复注入原图 image_url（省一次多模态往返）。
      // 失败/无可用图/非契约输出 → blocker 不静默、不编造（与视频反推同律）。
      const rows = await db.select().from(assets).where(inArray(assets.id, imageRefs.map((r) => r.assetId)))
      const byId = new Map(rows.map((a) => [a.id, a]))
      const selected = imageRefs
        .map((r) => byId.get(r.assetId))
        .filter((a): a is NonNullable<typeof a> => !!a && a.kind === 'image' && !!a.relPath)
        .slice(0, MAX_IMAGE_ANALYSIS)
      if (selected.length === 0) throw new CreationError('image_reverse_failed', '参考图片文件缺失或不可读，无法反推提示词；未跳过、未编造图片内容', 422)
      try {
        const { items, included } = await analyzeImageSources({
          assets: selected, projectId, log: () => {},
          onUsage: async (u) => { await recordLlmUsage({ projectId, provider: u.provider, model: u.model, usage: u.usage }) },
        })
        // 逐图按序归一（与 image_analyze 位置回填同语义：included 即实际送多模态的图，items 与之位置对应）
        items.forEach((it, i) => {
          const a = included[Math.min(i, included.length - 1)]!
          imageAnalyses.push(normalizeImageAnalysis({ assetId: a.id, name: a.name, item: it }))
        })
        if (imageAnalyses.length) {
          out.push({ role: 'system', content: `【参考图反推提示词（多模态反推，可检视）】以下提示词由参考图实际可见内容反推得出，请以其为 shots 画面提示词与风格基准（贴近原作画面），并按本方案契约调整镜头数与总时长；图中没有的信息不得臆造：\n${renderImageReverseBrief(imageAnalyses)}` })
        } else {
          out.push({ role: 'user', content: '用户上传了参考图并要求反推，但本轮多模态未返回可投产 image_prompt（未编造图片内容）；如需完整反推文案包请走专业端 image-reverse 模板。' })
        }
      } catch (err) {
        if (err instanceof CreationError) throw err
        throw new CreationError('image_reverse_failed', `参考图片反推未完成（${err instanceof Error ? err.message : String(err)}）；未跳过、未编造图片内容，请检查视觉模型实例后重试`, 422)
      }
    } else if (vision) {
      const parts: ChatContentPart[] = [{ type: 'text', text: '以下是用户上传的参考图（用于约束风格/主体；请仅依据其中真实可见的内容，不得编造图中没有的信息）：' }]
      const cache = new Map<number, string>()
      for (const r of imageRefs) {
        try { parts.push({ type: 'image_url', image_url: { url: await assetToDataUri(r.assetId, projectId, cache) } }) } catch { /* 单图不可读：跳过，不假装理解 */ }
      }
      out.push({ role: 'user', content: parts })
    } else {
      const ids = imageRefs.map((r) => `#${r.assetId}（${r.role}）`).join('、')
      out.push({ role: 'user', content: `用户上传了参考图 ${ids}，但当前规划模型未声明视觉理解（extra.vision）：我不会描述其内容，这些图仅会在生成阶段作为首帧/主体参考约束画面。` })
    }
  }
  const videoRefs = refs.filter((r) => r.role === 'content')
  if (videoRefs.length > 0) {
    if (!vision) throw new CreationError('video_analysis_unavailable', '参考视频内容解析需要支持视觉理解的模型实例（extra.vision），当前规划模型不具备；未跳过也未编造视频内容', 422)
    const rows = await db.select().from(assets).where(inArray(assets.id, videoRefs.map((r) => r.assetId)))
    for (const r of videoRefs) {
      const a = rows.find((row) => row.id === r.assetId)
      if (!a || !a.relPath) throw new CreationError('video_analysis_failed', `参考视频 #${r.assetId} 文件缺失，无法解析`, 422)
      try {
        const outcome = await analyzeVideoSource({
          srcAbs: absPathOf(a.relPath), name: a.name,
          durationHint: typeof a.duration === 'number' && a.duration > 0 ? a.duration : null,
          log: () => {}, onUsage: async (u) => { await recordLlmUsage({ projectId, provider: u.provider, model: u.model, usage: u.usage }) },
        })
        out.push({ role: 'user', content: `${renderVideoReferenceSummary(outcome, a.name)}\n（以上为参考视频实际可见/可听内容；请仅据此约束方案，视频里没有的信息不得臆造。）` })
        analyses.push(normalizeRefsAnalysis({ assetId: a.id, name: a.name, outcome }))
      } catch (err) {
        if (err instanceof CreationError) throw err
        throw new CreationError('video_analysis_failed', `参考视频解析未完成（${err instanceof Error ? err.message : String(err)}）；未跳过、未编造视频内容，请检查视频/多模态实例后重试`, 422)
      }
    }
  }
  return { messages: out, analyses: analyses.slice(0, MAX_REFS_ANALYSIS), imageAnalyses: imageAnalyses.slice(0, MAX_IMAGE_ANALYSIS) }
}

export async function sendCreationMessage(id: number, raw: unknown) {
  const input = messageSchema.parse(raw)
  const claimed = await creationWrite(async () => {
    const s = await sessionRow(id)
    await activeProject(s.projectId)
    return db.transaction(async (tx) => {
      const [duplicate] = await tx.select().from(creationMessages).where(and(eq(creationMessages.sessionId, id), eq(creationMessages.requestKey, input.requestKey)))
      if (duplicate) {
        const prior = jsonRecord(duplicate.payload)
        if (duplicate.content !== input.content || (prior.kind === 'input' && prior.fingerprint !== messageFingerprint(input))) throw new CreationError('idempotency_conflict', '同一请求键不能用于不同文字或附件', 409)
        return null
      }
      if (s.status === 'planning' || s.status === 'starting') throw new CreationError('busy', '上一条请求正在处理，请稍候', 409)
      const now = Date.now()
      await tx.insert(creationMessages).values({ sessionId: id, role: 'user', content: input.content, requestKey: input.requestKey, payload: JSON.stringify({ kind: 'input', fingerprint: messageFingerprint(input), attachments: [...new Set(input.attachments ?? [])] }), createdAt: now })
      if (s.runId) {
        await tx.insert(creationMessages).values({ sessionId: id, role: 'assistant', content: '已记为下一版建议，不会修改当前制作。可查看制作详情；重新创作请复制需求并确认新方案。', payload: JSON.stringify({ kind: 'suggestion' }), createdAt: now })
        return null
      }
      const rows = await tx.update(creationSessions).set({ status: 'planning', preflight: null, error: null, updatedAt: now })
        .where(and(eq(creationSessions.id, id), eq(creationSessions.status, s.status), isNull(creationSessions.runId))).returning()
      if (!rows.length) throw new CreationError('conflict', '会话已变化，请刷新后重试', 409)
      return s
    })
  })
  if (!claimed) return creationDetail(id)
  // agent 模式：新会话默认进入，legacy 会话（agentMode 非 1）逐字走旧路径零回归。
  const isAgent = claimed.agentMode === 1
  const planningTurn = isAgent ? `p${id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` : null
  const catalog: CatalogEntry[] = isAgent ? buildTemplateCatalog() : []
  // 阶段进度登记（内存旁信道）：等待期 detail.session.planning 实时透出「阶段 + 已进行秒数」，
  // 把「只有转圈」升级为阶段式反馈；未claimed（重复/建议路径）不经过此处，无泄漏。
  beginPlanningProgress(id)
  try {
    // [batch5] 预设软提示：把本次输入携带的风格/角色预选 id 落项目 settings（旁信道，不进幂等指纹），
    // 再据项目绑定构建基线软提示喂给规划模型。未携带且未绑定 → 零变更（applyCreationPresets 空转、hint 为 null）。
    await applyCreationPresets(claimed.projectId, input.stylePresetIds, input.characterPresetIds)
    const presetHint = await resolveCreationPresetHint(claimed.projectId)
    const ep = await requiredEndpoint('llm')
    const vision = ep.extra.vision === true
    const prices = await Promise.all(['tokens_in', 'tokens_out'].map((unit) => resolveUnitPrice({ configId: ep.configId, provider: ep.providerKey, model: ep.model, kind: 'llm', unit: unit as 'tokens_in' | 'tokens_out' })))
    setPlanningPhase(id, 'refs')
    // 参考素材：本条消息附件→核验编译； 跨轮合并取代旧「整体替换」（服务端无删除参考入口，
    // 替换致旧参考静默丢失属缺陷）：同资产本轮覆盖（保位；role/hash 取新，编译链保留已绑 shotId），
    // prior 其余保序保留，新资产追加；合并超上限服务端权威拒绝，不静默截断。
    const thisTurnRefs = await resolveAttachmentRefs(id, claimed.projectId, input.attachments ?? [])
    const priorRefs: CreationRef[] = claimed.plan ? creationPlanSchema.parse(JSON.parse(claimed.plan)).refs : []
    const effectiveRefs = mergeRefs(priorRefs, thisTurnRefs)
    // route 物化输入的 asset 引用只能落此集合（已编译 refs ∪ 本轮上传附件）；幽灵 id 由归一层剔除并留痕。
    const allowedAssetIds = new Set<number>([...effectiveRefs.map((r) => r.assetId), ...(input.attachments ?? [])])
    const reverseIntent = wantsReverseIntent(input.content)
    // 反推参考包种子：应用包时已把反推产物与参考素材冻结进会话。种子覆盖的参考不再重复解析（零额外视觉/文本计费），
    // 分镜蓝本直接进规划上下文；同轮新上传/新绑定的参考仍走常规编译链（增量分析，不丢新输入）。
    const seed = await loadReverseSeed(id)
    const unseededRefs = selectUnseededRefs(effectiveRefs, seed)
    const refComp = unseededRefs.length ? await compileReferenceContext(claimed.projectId, unseededRefs, vision, reverseIntent) : { messages: [] as ChatMessage[], analyses: [] as RefsAnalysisEntry[], imageAnalyses: [] as ImageAnalysisEntry[] }
    const seedComp = seed
      ? seedContext(seed, effectiveRefs)
      : { messages: [] as ChatMessage[], analyses: [] as RefsAnalysisEntry[], imageAnalyses: [] as ImageAnalysisEntry[], shots: [] as StoryboardDraftShot[] }
    const analyses = [...seedComp.analyses, ...refComp.analyses].slice(0, MAX_REFS_ANALYSIS)
    const imageAnalyses = [...seedComp.imageAnalyses, ...refComp.imageAnalyses].slice(0, MAX_IMAGE_ANALYSIS)
    // 反推分镜初稿：命中反推措辞（措辞真源与 route-hint 同源）且本轮已有解析产物时，用现成 video-storyboard.md
    // 把时间轴转成 shots 蓝本喂进规划上下文（复用同一 llm 端点、tokens 计价同口径入账，不新增付费面）。
    // 失败/非契约输出：可见说明不静默，方案仍基于时间轴摘要规划；真产出初稿才给 shots 权威标 source:'reverse'。
    // 计费口径沿用参考解析分析期事实（解析/初稿先入账后进预算闸）：creationDetail.planningUsage 自动含本笔。
    let draftNote: ChatMessage | null = null
    let draftShots: StoryboardDraftShot[] | null = seedComp.shots.length ? seedComp.shots : null
    if (!draftShots && refComp.analyses.length > 0 && wantsReverseIntent(input.content)) {
      try {
        const draftMessages: ChatMessage[] = [
          { role: 'system', content: loadPromptTemplate('video-storyboard.md') },
          { role: 'user', content: `以下是用户采纳的参考视频实际解析出的时间轴（scenes=可见画面，speech=可听内容）。请按契约反推为可复拍的分镜；只依据时间轴里真实存在的内容，缺失的留空不编造：\n${refComp.analyses.map((an) => JSON.stringify({ name: an.name, duration: an.duration, scenes: an.scenes, speech: an.transcript ?? '' })).join('\n')}` },
        ]
        // [推理预算修复] 反推初稿是分镜类输出（同 ai-text 口径）：reasoning 18-19K + 正文 5-6K，24000 会在 JSON 中途截断 → 64000 + 10 分钟
        const draftResult = await chatCompleteDetailed(draftMessages, { ...ep, baseUrl: ep.baseUrl.replace(/\/+$/, ''), model: ep.model! }, { maxTokens: 64000, temperature: 0.3, allowEmptyContent: true, timeoutMs: 600_000 })
        for (const [index, unit] of (['tokens_in', 'tokens_out'] as const).entries()) await recordUsage({
          projectId: claimed.projectId, kind: 'llm', provider: ep.providerKey, model: ep.model,
          quantity: draftResult.usage ? (index === 0 ? draftResult.usage.promptTokens : draftResult.usage.completionTokens) : 0,
          unit, unitPrice: draftResult.usage ? prices[index] : null, meta: { sessionId: id, requestKey: input.requestKey, purpose: 'storyboard_draft', ...(planningTurn ? { [PLANNING_TURN_META_KEY]: planningTurn } : {}) },
        })
        const draft = parseStoryboardDraft(draftResult.content)
        if (draft) {
          draftShots = draft
          draftNote = { role: 'system', content: `【反推分镜初稿（来自参考视频解析）】以下初稿由参考视频时间轴反推得出，请以其为 shots 蓝本（画面/景别/运镜/切镜节奏贴近原作），并按本方案契约调整镜头数与总时长、补齐台词与镜头映射；不得加入参考里没有的剧情元素：\n${renderStoryboardDraft(draft)}` }
        } else {
          draftNote = { role: 'system', content: '【反推分镜初稿】本轮未产出（模型输出不符合 storyboard-json 契约）：方案直接基于参考视频时间轴摘要规划，shots 不标反推来源。' }
        }
      } catch (err) {
        draftNote = { role: 'system', content: `【反推分镜初稿】生成失败（${err instanceof Error ? err.message : String(err)}）：方案直接基于参考视频时间轴摘要规划，shots 不标反推来源；参考解析摘要仍可用。` }
      }
    }
    // 参考视频实测事实：把解析产物的真实数字与体裁纪律独立成条注入（不依赖模型从摘要转述），
    // 并在方案说明尾部追加同源摘要——正文与解析卡数字必须一致（实测把关键帧数当场景段数、给虚构剧情贴错体裁）。
    const reverseFacts = analyses.length ? renderReverseFacts(analyses, draftShots) : null
    setPlanningPhase(id, 'caps')
    const recent = await db.select().from(creationMessages).where(and(eq(creationMessages.sessionId, id), ne(creationMessages.role, 'system'))).orderBy(desc(creationMessages.id)).limit(12)
    // Tier A 能力约束注入：探测当前 video 实例，命中真源表则向 LLM 预先告知合法镜头时长/画幅档位；
    // 无 video 实例 → 提示使用 slideshow（不假称动态能力）。失败不阻断主流程，仅缺约束上下文。
    let caps: VideoModelCaps | null = null
    let hasVideo = false
    let hasNativeDialogue = false
    let hasStrictAsr = false
    try { await resolveStrictAsrEndpoint(); hasStrictAsr = true } catch { /* 仅告知能力，预检保留明确阻塞。 */ }
    // [对白严格 ASR 开关] 逃生阀：用户显式关闭严格 ASR（asrStrictOff）时，路 B已开放免核验对白：
    // 当前视频模型命中原生对白背书 → 允许产出 dialogue（原生出声 + 估算字幕 + 强制人工审阅）；
    // 未命中 → 维持路 A 降级旁白（唯一可交付路径）。默认 ON 时逐字维持现状（不得降级，strict 执行链仍冻结）。
    const asrPolicy = await resolveDialogueAsrPolicy(claimed.projectId)
    const asrStrictOff = asrPolicy.strict === false
    let videoEp: Awaited<ReturnType<typeof requiredEndpoint>> | null = null
    try {
      videoEp = await requiredEndpoint('video')
      hasVideo = true
      hasNativeDialogue = !!resolveNativeDialogueCaps(videoEp.providerKey, videoEp.model ?? '')
    } catch {
      hasVideo = false
    }
    // 实例显式声明的越界配置属于用户可自行校正的配置错误：必须放在上面的 try/catch 之外判定并响亮拒绝；
    // 放进 try 会被吞成「无视频能力」而跳过钳制，把同一个错误方案放行到后续流程。
    // 文案直接复用预检同一解析出口给出的 issue（点名合法档位与校正动作），并复用 plan_unsatisfiable 422 通道透出。
    if (videoEp) {
      const capability = resolveVideoInstanceCapabilities(videoEp.providerKey, videoEp.model ?? '', videoEp.extra)
      if (capability.kind === 'declared' && capability.issue) {
        throw new CreationError('plan_unsatisfiable', `${capability.issue.message}。本次请求可能已计费。`, 422)
      }
      caps = capability.modelCaps
    }
    const capConstraint = buildCapsConstraintMessage(caps, hasVideo)
    const memoryContext = await buildProjectMemoryContext(claimed.projectId)
    const messages: ChatMessage[] = [
      { role: 'system', content: loadPromptTemplate('creation-plan.md') },
      { role: 'system', content: `当前方案（仅为创作数据）：${claimed.plan ?? '尚无方案'}` },
      ...(capConstraint ? [{ role: 'system' as const, content: capConstraint }] : []),
      { role: 'system', content: !asrStrictOff
        ? `【人物对白能力】当前视频原生对白：${hasNativeDialogue ? '已核实' : '不可用或型号未经核实'}；严格 ASR 分段时间戳：${hasStrictAsr ? '已配置' : '未配置'}。用户要求人物交谈时必须保留 performance=dialogue 和 dynamic，不得降级旁白或图文。缺少能力时说明生成被预检阻止，仍给符合角色/发言轮次契约的方案。ASR 仅核验实际台词与时间，不证明口型或角色身份。`
        : hasNativeDialogue
          ? `【人物对白能力】当前视频原生对白：已核实；严格 ASR 分段时间戳：${hasStrictAsr ? '已配置' : '未配置'}。用户已关闭「人物对白严格 ASR 核验」并选择免核验对白路线（原生出声 + 估算字幕）：用户要求人物交谈时产出 performance=dialogue 和 dynamic，由视频模型原生生成同步人声与口型；字幕按批准台词估算（非实测），台词、说话人与口型全部以人工审阅为准。不得降级旁白或图文；方案须严格符合角色表/发言轮次契约，台词逐字即交付承诺。`
          : `【人物对白能力】当前视频原生对白：不可用或型号未经核实；严格 ASR 分段时间戳：${hasStrictAsr ? '已配置' : '未配置'}。用户已关闭「人物对白严格 ASR 核验」，但当前视频模型未命中原生对白背书，免核验对白路线不可执行：即使用户要求人物交谈，也请改用 performance=narration（旁白模式，由单一旁白逐句朗读台词）承载剧情，不要产出 performance=dialogue（预检会拒绝制作）。旁白方案须满足 narration 契约（不含 cast/speaker/characters 字段）。` },
      // 立项信息真源注入（载体字典 + 模板候选），使 project 建议可直接入库而不靠猜
      { role: 'system', content: projectMetaPrompt() },
      // 项目记忆注入（确定性读侧，零模型调用）：关闭或读不到时整段不追加，提示词与未启用时逐字节一致
      ...(memoryContext ? [{ role: 'system' as const, content: memoryContext }] : []),
      ...(presetHint ? [{ role: 'system' as const, content: presetHint }] : []),
      ...seedComp.messages,
      ...refComp.messages,
      ...(reverseFacts ? [{ role: 'system' as const, content: reverseFacts }] : []),
      ...(draftNote ? [draftNote] : []),
      ...recent.reverse().map((m) => ({ role: m.role === 'user' ? 'user' as const : 'assistant' as const, content: m.content.slice(0, 6000) })),
    ]
    // agent 模式追加路由上下文（四模式判定 + 可调度目录 + 角色注册表 + 本会话可用素材 id）；legacy 会话不注入，旧提示词逐字不变。
    if (isAgent) messages.push(...await buildAgentSystemMessages({ catalog, allowedAssetIds: [...allowedAssetIds] }))
    // 上传素材拼片意图的确定性路由指令（agent 模式）：命中混剪措辞 + 有图片参考 → 显式令模型 route 到 photo-montage 并把原图 id 填进 photos，
    // 兜住「模型把上传图当风格参考、面对『把这些图剪成视频』无所适从吐散文」这一实弹暴露的路由盲区。
    if (isAgent) messages.push(...buildMontageRouteNudge(input.content, effectiveRefs.filter((r) => r.kind === 'image').map((r) => r.assetId)))
    // 反推参考视频：解析与分镜初稿已在规划期产出 → 确定性令模型走 plan 形直出方案（与图片反推同形），
    // 不再落 video-reverse 的「确认执行计划」决策卡（专业独立交付包只作升级建议）。
    if (isAgent) messages.push(...buildVideoReversePlanNudge(input.content, analyses.length))
    let finalContent: string
    let finalFinishReason: string | null | undefined
    if (isAgent) {
      // 直接执行模式：与自主 run 共用同一套循环核心，下发全部工具并跳过确认直接交付
      messages.push({ role: 'system', content: DIRECT_EXECUTION_SYSTEM_MESSAGE })
      const toolEndpoint = { baseUrl: ep.baseUrl.replace(/\/+$/, ''), apiKey: ep.apiKey, model: ep.model! }
      const agentMessages: Record<string, unknown>[] = messages.map((m) => ({ ...m }))
      const activePlanningTurn = planningTurn as string
      let run: Awaited<ReturnType<typeof createAgentLoopRunRow>> | null = null
      const ensureRun = async () => {
        if (!run) {
          const created = await createAgentLoopRunRow({ projectId: claimed.projectId, goal: input.content, inputExtra: { session_id: id } })
          run = created
          try {
            await attachPlanningTurnUsageToRun({ projectId: claimed.projectId, runId: created.id, planningTurn: activePlanningTurn })
          } catch (error) {
            log.warn(`规划轮用量回填 run 失败（不影响制作流程）：${String(error)}`)
          }
          return created
        }
        return run
      }
      const maxSteps = AGENT_LOOP_DEFAULT_MAX_STEPS
      type CompatReply = { reply: AgentReply; content: string; finishReason: string | null }
      setPlanningPhase(id, 'model')
      const core = await runAgentToolLoop<CompatReply>({
        projectId: claimed.projectId,
        messages: agentMessages,
        endpoint: toolEndpoint,
        maxSteps,
        channel: {
          tools: AGENT_TOOL_SCHEMAS,
          toolChoice: 'auto',
          temperature: 0.5,
          maxTokens: 64000,
          timeoutMs: 600_000,
        },
        guardBudget: async (ctx) => {
          try {
            await assertPlanningBudget(claimed.projectId, ctx.messages, prices)
            return null
          } catch (error) {
            if (error instanceof CreationError) return { code: error.code, message: error.message }
            throw error
          }
        },
        onModelResponse: async (response) => {
          await recordPlanningAgentUsage({
            projectId: claimed.projectId,
            runId: run?.id ?? null,
            provider: ep.providerKey,
            model: ep.model,
            prices,
            sessionId: id,
            requestKey: input.requestKey,
            planningTurn: activePlanningTurn,
            usage: response.usage,
          })
        },
        executeTool: async (tc) => {
          const activeRun = await ensureRun()
          return await executeAgentTool({ run: activeRun, template: agentLoopSpec, toolCallId: tc.id }, tc.name, tc.arguments)
        },
        onNoToolText: (content, finishReason) => {
          if (run) {
            return {
              matched: false,
              feedback: '本轮已调用工具并产生真实产物，不能退回方案或确认流程；请依据工具真实返回的资产编号直接输出 {"delivery":{"asset_ids":[...],"summary":"..."}}，仍需操作请继续调用工具。',
            }
          }
          try {
            const reply = parseAgentReply(content, finishReason)
            return { matched: true, value: { reply, content, finishReason } }
          } catch {
            return { matched: false }
          }
        },
      })
      const summaryForRun = (termination: AgentLoopSummary['termination']): AgentLoopSummary => ({
        termination,
        goal: input.content,
        max_steps: maxSteps,
        steps: core.steps,
        rounds: core.rounds,
        model_calls: core.model_calls,
        delivery: core.delivery,
        tool_events: core.tool_events,
        budget_block: core.budget_block,
        error: core.error,
      })
      if (core.termination === 'delivered' && core.delivery) {
        const deliveredRun = await ensureRun()
        const delivery = core.delivery
        if (ep.apiKey && JSON.stringify(delivery).includes(ep.apiKey)) {
          const message = '模型输出包含敏感信息，已拒绝保存'
          await persistAgentLoopFailure({
            sessionId: id,
            claimed,
            run: deliveredRun,
            runSummary: { ...summaryForRun('model_error'), error: message },
            termination: 'model_error',
            error: message,
          })
          endPlanningProgress(id)
          return creationDetail(id)
        }
        await persistAgentDelivery({
          sessionId: id,
          claimed,
          run: deliveredRun,
          delivery,
          runSummary: summaryForRun('delivered'),
        })
        endPlanningProgress(id)
        return creationDetail(id)
      }
      if (core.termination !== 'compat' || !core.compat) {
        const termination = core.termination === 'compat' ? 'model_error' : core.termination
        const error = core.error ?? '制作未完成'
        await persistAgentLoopFailure({
          sessionId: id,
          claimed,
          run,
          runSummary: run ? summaryForRun(termination) : null,
          termination,
          error,
        })
        endPlanningProgress(id)
        return creationDetail(id)
      }
      finalContent = core.compat.content
      finalFinishReason = core.compat.finishReason
    } else {
      // 预算估算取 reasoning+正文 的典型用量（24000）而非上限——上限只用于防 provider 拒单，不该把预算内规划硬挡
      await assertPlanningBudget(claimed.projectId, messages, prices)
      setPlanningPhase(id, 'model')
      // [截断修复] 与 ai-text 同源实测：deepseek-flash 等推理模型先产 reasoning_content 挤占输出预算，
      // 10000 上限在方案正文写出前即 finish_reason=length（表层报「方案输出被截断」，缩短要求也无法规避）；
      // 放宽到 64000（deepseek 可用上限），并把超时从默认 120s 放宽到 10 分钟（长思维链下 2 分钟会被 abort）
      const result = await chatCompleteDetailed(messages, { ...ep, baseUrl: ep.baseUrl.replace(/\/+$/, ''), model: ep.model! }, { maxTokens: 64000, temperature: 0.5, allowEmptyContent: true, timeoutMs: 600_000 })
      for (const [index, unit] of (['tokens_in', 'tokens_out'] as const).entries()) await recordUsage({
        projectId: claimed.projectId, kind: 'llm', provider: ep.providerKey, model: ep.model,
        quantity: result.usage ? (index === 0 ? result.usage.promptTokens : result.usage.completionTokens) : 0,
        unit, unitPrice: result.usage ? prices[index] : null, meta: { sessionId: id, requestKey: input.requestKey, usageMissing: !result.usage },
      })
      finalContent = result.content
      finalFinishReason = result.finishReason
    }
    if (ep.apiKey && finalContent.includes(ep.apiKey)) throw new CreationError('unsafe_output', '模型输出包含敏感信息，已拒绝保存', 422)
    setPlanningPhase(id, 'validating')
    let parsed: AgentReply | PlanningReply
    try {
      parsed = isAgent ? parseAgentReply(finalContent, finalFinishReason) : parsePlanningReply(finalContent, finalFinishReason)
    } catch (err) {
      // 纯图片反推意图 + 本轮已反推出交付物：决策模型未产出合法视频方案（clarify/plan/route 三形皆不合）时不判死，
      // 把已从参考图反推出的可投产提示词作为交付物透出（前端随 payload.imageAnalysis 渲染），并追问下一步。
      // 判定与落库各抽为可探针直测的导出单元（行为等价重构）；普通成片诉求解析失败仍按 invalid_plan 可见拒绝。
      if (shouldDeliverReverseFallback({ reverseIntent, imageAnalysisCount: imageAnalyses.length, error: err })) {
        await persistReverseFallback(id, claimed, imageAnalyses)
        endPlanningProgress(id)
        return creationDetail(id)
      }
      // agent 决策解析失败的通用兜底（反推之外的所有 invalid_plan/截断）：不再死胡同红字，回落为一次「已理解 + 下一步追问」。
      // 混剪意图给专属追问（素材混剪 vs 生成新画面）；其余给通用重述引导。easy/legacy 会话（isAgent=false）逐字零回归。
      if (isAgent && shouldDeliverParseFallback(err)) {
        await persistParseFallback(id, claimed, { montage: wantsPhotoMontage(input.content, effectiveRefs.some((r) => r.kind === 'image')) })
        endPlanningProgress(id)
        return creationDetail(id)
      }
      throw err
    }
    // route 形（template/chain/synth）：归一 + 结构校验 + 决策落库后直接返回，不进入 easy 方案下游（easy 零回归）。
    if (isAgent && parsed.kind === 'route') {
      await persistRouteDecision(id, claimed, parsed, catalog, { sessionId: id, allowedAssetIds })
      endPlanningProgress(id)
      return creationDetail(id)
    }
    const reply = parsed as PlanningReply
    // 方案后置钳制：LLM 可能给出越界时长/画幅/无能力下动态 → clamp 到合法域，同时候选钳制描述追到 assistant message（不静默降级）。
    if (reply.kind === 'plan') {
      const { plan: clampedPlan, report } = clampPlanToCaps(reply.plan, caps, hasVideo)
      rejectUnsatisfiablePlan(report)
      if (report.changed) reply.plan = clampedPlan
      if (report.notes.length) reply.message = `${reply.message}\n\n（视频能力检查：${report.notes.join('；')}）`
    }
    // 已采纳参考编译进方案（服务端写入，LLM 不产出 refs）→ 进 planHash，确认即执行
    if (reply.kind === 'plan') {
      reply.plan.refs = effectiveRefs
      // 参考解析：产物随方案持久化（服务端权威写/清：无视频参考则 undefined → JSON 落库时键自动脱落，老路径零漂移）
      reply.plan.refsAnalysis = analyses.length ? analyses : undefined
      // 图片反推产物同理服务端权威写/清（无图片反推 → undefined 落库时键自动脱落，老路径零漂移）
      reply.plan.imageAnalysis = imageAnalyses.length ? imageAnalyses : undefined
      // 反推初稿来源权威标记——先剥 LLM 自报的同名键再按本轮是否真用初稿统一写/清（整条成片基于反推蓝本，不逐镜猜）
      const draftUsed = draftShots !== null
      reply.plan.shots = reply.plan.shots.map((s) => {
        const { source: _llmSource, ...rest } = s
        return draftUsed ? { ...rest, source: 'reverse' as const } : rest
      })
      // 配乐模式服务端权威写：先剥 LLM 自报同名键（方案契约是 .strict()，加键后不剥就会被静默采信），
      // 再统一写库内默认档——新方案给用户「成片有配乐」的起点，而不是又一个要自己发现的开关。
      const { music: _llmMusic, ...planRest } = reply.plan
      void _llmMusic
      // 经契约重解析归一：planHash 键序敏感，展开追键会把 music 排到 cast 之后，
      // 确认期按 schema 序重解析即哈希不等（首次确认被误判配置漂移）。解析输出即契约序。
      reply.plan = creationPlanSchema.parse({ ...planRest, music: 'library' })
    }
    // 立项信息归一：不入库 plan（不入 planHash），只写 draft 项目行；回落必可见
    const projectMeta = reply.kind === 'plan' ? sanitizeProjectMeta(reply.project, reply.plan) : null
    if (reply.kind === 'plan' && projectMeta) reply.message = `${reply.message}${renderMetaNotes(projectMeta.notes)}`
    // 参考视频实测摘要：服务端权威追加（数字与 plan.refsAnalysis 同源），正文不再与解析卡自相矛盾。
    if (reply.kind === 'plan' && analyses.length) reply.message = `${reply.message}\n\n${renderReverseFactsLine(analyses, draftShots)}`
    if (reply.kind === 'plan') {
      // 配乐说明与候选统计同源（只读，不复制入库）：曲库为空时如实说「需在确认卡选择」，不假承诺已有配乐。
      // 统计失败只省这一行提示，不能连累整份方案：方案本身已按默认档落库，确认卡仍会按预检结果给出选择。
      try {
        const lib = await countBgmCandidates(claimed.projectId)
        reply.message = `${reply.message}\n\n背景音乐：${lib.total > 0 ? `库内自动选曲（候选 ${lib.total} 段）` : '当前无可用曲库候选，需在确认卡选择配乐方式'}`
      } catch { /* 说明行仅提示，统计失败不影响方案采纳 */ }
    }
    const pf = reply.kind === 'plan' ? await preflightPlan(claimed.projectId, reply.plan) : null
    // 载体路由：方案产出时由服务端**确定性派生**一条专业链方向建议（零计费、不调模型、绝不改本次执行载体）。
    // 存进方案消息 payload → 天然不进 planHash=hashJson({plan,execution})（改建议不作废已确认方案）；前端在方案卡渲染非阻断提示条。
    const routeHint = reply.kind === 'plan'
      ? deriveRouteHint({ userText: input.content, plan: reply.plan, hasVideoContentRef: effectiveRefs.some((r) => r.role === 'content' && r.kind === 'video'), hasImageRef: effectiveRefs.some((r) => r.kind === 'image' && r.role !== 'content'), hasVision: vision })
      : null
    // 图片反推产物随 assistant 消息 payload 透出（plan/clarify 皆带）——用户「反推图片提示词」的
    // 直接交付物应在对话流可见，不受「本轮规划模型返回 clarify 而非 plan」影响（旧逻辑仅 plan 才写方案卡，
    // clarify 轮反推虽已在 L180 算出却不可见，即用户所报「反推不对」根因）。无图片反推 → 无此键（老路径零漂移）。
    const imgAnalysisPayload = imageAnalyses.length ? { imageAnalysis: imageAnalyses } : {}
    // easy 决策旁注（仅 agent 模式）：plan 形派生展示用 decision + 角色署名；clarify 无决策 → 不写。legacy 会话恒 null，零回归。
    const easyDecision = isAgent && reply.kind === 'plan' ? normalizeAgentReply(parsed as AgentReply, catalog, { sessionId: id, allowedAssetIds }) : null
    const agentRoleKey = easyDecision?.roleKey ?? null
    await creationWrite(() => db.transaction(async (tx) => {
      const [project] = await tx.select().from(projects).where(and(eq(projects.id, claimed.projectId), isNull(projects.deletedAt)))
      if (!project) throw new CreationError('project_deleted', '项目已删除，规划结果未采纳', 409)
      const plan = reply.kind === 'plan' ? reply.plan : null
      const updated = await tx.update(creationSessions).set({ status: readyStatusFromPreflight(!!plan, pf), plan: plan ? JSON.stringify(plan) : null,
        planRevision: claimed.planRevision + 1, planHash: plan ? hashJson({ plan, execution: pf?.execution }) : null,
        preflight: pf ? JSON.stringify(pf) : null, updatedAt: Date.now(), error: null,
        ...(easyDecision ? { decision: JSON.stringify(easyDecision), decisionHash: decisionHashOf(easyDecision) } : {}),
      }).where(and(eq(creationSessions.id, id), eq(creationSessions.status, 'planning'), eq(creationSessions.planRevision, claimed.planRevision))).returning()
      if (!updated.length) throw new CreationError('conflict', '会话版本已变化，旧回复未采纳', 409)
      if (agentRoleKey) await insertHandoffIfChanged(tx, id, agentRoleKey, `⏭ 本次方案由「${(getRole(agentRoleKey) ?? resolveRole(agentRoleKey)).name}」为你规划`)
      await tx.insert(creationMessages).values({ sessionId: id, role: 'assistant', ...(agentRoleKey ? { agentRole: agentRoleKey } : {}), content: reply.message, payload: JSON.stringify(reply.kind === 'clarify' ? { kind: reply.kind, questions: reply.questions, ...imgAnalysisPayload } : { kind: reply.kind, revision: claimed.planRevision + 1, ...(routeHint ? { routeHint } : {}), ...imgAnalysisPayload }), createdAt: Date.now() })
      // 智能填写立项信息（仅未转正的 draft 行；已立项项目归用户所有，不再被规划覆写）
      if (plan && projectMeta && project.status === 'draft') {
        const m = projectMeta.meta
        await tx.update(projects).set({ name: m.name, genre: m.genre, templateKey: m.templateKey, tags: JSON.stringify(m.tags), brief: m.brief, updatedAt: Date.now() }).where(eq(projects.id, claimed.projectId))
      }
    }))
    endPlanningProgress(id)
  } catch (error) {
    endPlanningProgress(id)
    const message = planningFailureMessage(error)
    await creationWrite(async () => {
      await db.update(creationSessions).set({ status: 'draft', error: message, preflight: null, planHash: null, runId: null, updatedAt: Date.now() })
        .where(and(eq(creationSessions.id, id), eq(creationSessions.status, 'planning'), eq(creationSessions.planRevision, claimed.planRevision)))
    })
    // 方案在当前视频能力档位下不可满足属于确定的用户可见拒绝：会话行保留原因后交路由层按 422 返回；
    // 其余规划失败（配置缺失、预算、模型输出解析等）维持既有回落，由会话详情的 error 字段承载给界面。
    if (error instanceof CreationError && error.code === 'plan_unsatisfiable') {
      // 会话行已按 draft 落库；把会话 id 并入既有 errorExtra 通道，让 422 调用方能直接回读这条草稿，
      // 不必列举全量会话做差集查找，也不新增顶层响应字段。
      error.extra = { ...(error.extra ?? {}), sessionId: id }
      throw error
    }
  }
  return creationDetail(id)
}

/**
 * 钳制报告若判定方案在当前模型档位下不可满足，直接以可行动原因拒绝；
 * 绝不把「镜头和与总时长不一致」的方案交给契约 schema 去抛通用错误（用户只会看到配置问题）。
 */
export function rejectUnsatisfiablePlan(report: ClampReport): void {
  if (report.unsatisfiable) throw new CreationError('plan_unsatisfiable', report.unsatisfiable.message, 422)
}

/**
 * 规划失败的唯一人读映射：
 * - 可诊断的业务拒绝（如能力档位下方案不可满足）保留其自带原因与后续动作；
 * - 方案契约校验失败点明是哪条约束没过，不与「AI 配置不可用」混成同一句兼容兜底；
 * - 其余异常才回落为配置/响应异常提示。三者都保留「本次请求可能已计费」的事实。
 */
export function planningFailureMessage(error: unknown): string {
  if (error instanceof CreationError) return error.message
  if (error instanceof ZodError) {
    const issues = error.issues.map((issue) => issue.message).filter(Boolean).slice(0, 3)
    const detail = issues.length ? `：${issues.join('；')}` : ''
    return (
      `规划结果未通过方案契约校验${detail}。` +
      `本次请求可能已计费；请按上述缺项调整描述或缩短方案要求后重新发送。`
    )
  }
  return '规划未完成，请检查 AI 配置后发送新消息重试；本次请求可能已计费'
}

/** 跨轮参考合并：thisTurn 为空 → 沿用 prior（既有 refinement 行为逐字不变）；
 *  否则同 assetId 以本轮为准并占据 prior 原位，本轮新资产追加末尾；合并后 >12 拒绝（不截断）。 */
function mergeRefs(prior: CreationRef[], thisTurn: CreationRef[]): CreationRef[] {
  if (!thisTurn.length) return prior
  const byId = new Map(thisTurn.map((r) => [r.assetId, r]))
  const merged = prior.map((r) => byId.get(r.assetId) ?? r)
  const added = thisTurn.filter((r) => !prior.some((p) => p.assetId === r.assetId))
  const all = [...merged, ...added]
  if (all.length > MAX_REFS) throw new CreationError('too_many_refs', `参考素材最多 ${MAX_REFS} 个（含历轮已采纳的），请先减少后重试`, 422)
  return all
}

/**
 * 纯图片反推 fallback 判定（导出供探针直测，零副作用）：仅当「反推措辞 + 本轮已产出反推交付物 + 决策解析抛 invalid_plan」
 * 三者同时成立才接管透出反推结果。imageAnalyses 本就只在 vision && reverseIntent 下产出，reverseIntent 判断为显式防御。
 */
export function shouldDeliverReverseFallback(opts: { reverseIntent: boolean; imageAnalysisCount: number; error: unknown }): boolean {
  return opts.reverseIntent && opts.imageAnalysisCount > 0 && opts.error instanceof CreationError && opts.error.code === 'invalid_plan'
}

/**
 * 纯图片反推 fallback 落库（导出供探针直测）：乐观锁将 planning 态会话回 draft（清空 plan/decision/preflight/error），
 * 插一条带 payload.imageAnalysis 的 clarify 助手消息（前端据此渲染反推交付物 + 追问下一步）。与主路径同事务范式。
 */
export async function persistReverseFallback(id: number, claimed: CreationSession, imageAnalyses: ImageAnalysisEntry[]): Promise<void> {
  await creationWrite(() => db.transaction(async (tx) => {
    const [project] = await tx.select().from(projects).where(and(eq(projects.id, claimed.projectId), isNull(projects.deletedAt)))
    if (!project) throw new CreationError('project_deleted', '项目已删除，规划结果未采纳', 409)
    const updated = await tx.update(creationSessions).set({
      status: 'draft', plan: null, planHash: null, preflight: null, decision: null, decisionHash: null, error: null,
      planRevision: claimed.planRevision + 1, updatedAt: Date.now(),
    }).where(and(eq(creationSessions.id, id), eq(creationSessions.status, 'planning'), eq(creationSessions.planRevision, claimed.planRevision))).returning()
    if (!updated.length) throw new CreationError('conflict', '会话版本已变化，旧回复未采纳', 409)
    await tx.insert(creationMessages).values({
      sessionId: id, role: 'assistant',
      content: '已从你上传的参考图反推出可投产提示词（见反推结果卡，可直接复制使用）。这属于图片反推能力，本轮未生成视频方案。要我据此再规划一条成片，还是调整风格/主体后重新反推？',
      payload: JSON.stringify({ kind: 'clarify', questions: ['据此反推提示词规划一条成片', '调整风格/主体后重新反推'], imageAnalysis: imageAnalyses }),
      createdAt: Date.now(),
    })
  }))
}

/**
 * 上传素材拼片意图的确定性路由指令（agent 模式专用，纯函数可探针直测）：命中 wantsPhotoMontage 且有可用图片 assetId → 返回一条决定性 system 指令，
 * 令模型 route 到 photo-montage 并把原图 id 填进 photos；未命中（非混剪措辞 / 无图片）→ 空数组（不干扰其它意图）。
 */
export function buildMontageRouteNudge(content: string, imageAssetIds: number[]): ChatMessage[] {
  if (!imageAssetIds.length || !wantsPhotoMontage(content, true)) return []
  return [{ role: 'system', content: `【本轮路由指令】检测到「把已上传素材直接拼成成片」意图（相册/混剪/剪辑成视频）。请输出 kind="route"、mode="template"、templateKey="photo-montage"：photos 用 {"kind":"assets","assetIds":[${imageAssetIds.join(', ')}],"source":"用户上传的图片"}，视频片段（若有）填 clips，其余字段用 {"kind":"default"}。不要产出 easy 生成式方案（那会重新生成画面而非使用原图），也不要因「没有脚本/台词」而降级或澄清。` }]
}

/**
 * 反推参考视频的确定性路由指令（agent 模式专用，纯函数可探针直测）：命中反推措辞且本轮已有视频解析产物 → 一条决定性 system 指令，
 * 令模型输出 plan 形并直接以反推初稿为 shots 蓝本（与图片反推同形：对话内直接交付反推结果与方案）。
 * 禁止 route 到 video-reverse：那是专业端的独立交付包（分镜 JSON + 文案包，带分镜审阅闸门），
 * 在轻松创作里应作为升级建议而非本轮执行载体。未命中（非反推措辞 / 无解析产物）→ 空数组（不干扰其它意图）。
 */
export function buildVideoReversePlanNudge(content: string, videoAnalysisCount: number): ChatMessage[] {
  if (!videoAnalysisCount || !wantsReverseIntent(content)) return []
  return [{ role: 'system', content: '【本轮路由指令】检测到「反推参考视频」意图；系统已随消息注入参考视频的时间轴事实与反推分镜初稿。请输出 kind="plan" 的完整方案，shots 以初稿为蓝本（画面/景别/运镜/切镜节奏贴近原作）并按《方案契约》调整镜头数与总时长。不要输出 route、也不要选 templateKey="video-reverse"：video-reverse 是专业端的独立交付包（分镜 JSON + 文案包），本轮对话内的反推结果应随方案直接可见。若用户明确只要独立反推交付物而无成片方案，请在 message 里说明并建议升级专业链。' }]
}

/**
 * agent 决策解析失败的通用兜底判定（纯谓词，探针直测）：仅 invalid_plan（含输出截断）触发。反推交付已在上游单独处理，此处接其余所有解析失败。
 * 作用：任何真实模型输出不合三形契约的情况都不再是死胡同红字，而是回落为一次「已理解 + 下一步追问」。easy/legacy 会话不走此路径（isAgent 前置）。
 */
export function shouldDeliverParseFallback(error: unknown): boolean {
  return error instanceof CreationError && error.code === 'invalid_plan'
}

/**
 * agent 决策解析失败的通用兜底落库（探针直测）：乐观锁回 draft（清 plan/decision/preflight/error），插一条 clarify 助手消息携下一步追问 chips。
 * 混剪意图 → 追问「素材混剪成片 / 生成新画面短视频 / 我再补充」；否则通用「换种说法 / 按常见设置出一条」。绝不静默、不产生媒体费用。
 */
export async function persistParseFallback(id: number, claimed: CreationSession, opts: { montage: boolean }): Promise<void> {
  const message = opts.montage
    ? '我理解你想把上传的图片/片段直接拼成一条视频（相册·混剪）。刚才没能生成可执行计划（模型返回格式异常，未产生任何媒体费用，也不会自动开始制作）。要我按「素材混剪」用这些原图直接拼片（不重新生成画面），还是改成生成带新画面的短视频？'
    : '我收到了你的想法，但这次没能整理成可执行的方案（模型返回格式异常，未产生任何媒体费用，也不会自动开始制作）。可以换种说法，或补充一句目标时长 / 画面风格吗？'
  const questions = opts.montage
    ? ['用这些图片做素材混剪成片', '改成生成带新画面的短视频', '我再补充说明']
    : ['我换个说法重新描述', '先按常见设置帮我出一条']
  await creationWrite(() => db.transaction(async (tx) => {
    const [project] = await tx.select().from(projects).where(and(eq(projects.id, claimed.projectId), isNull(projects.deletedAt)))
    if (!project) throw new CreationError('project_deleted', '项目已删除，规划结果未采纳', 409)
    const updated = await tx.update(creationSessions).set({
      status: 'draft', plan: null, planHash: null, preflight: null, decision: null, decisionHash: null, error: null,
      planRevision: claimed.planRevision + 1, updatedAt: Date.now(),
    }).where(and(eq(creationSessions.id, id), eq(creationSessions.status, 'planning'), eq(creationSessions.planRevision, claimed.planRevision))).returning()
    if (!updated.length) throw new CreationError('conflict', '会话版本已变化，旧回复未采纳', 409)
    await tx.insert(creationMessages).values({
      sessionId: id, role: 'assistant', content: message,
      payload: JSON.stringify({ kind: 'clarify', questions }),
      createdAt: Date.now(),
    })
  }))
}

/**
 * 能力约束注入消息（向 LLM 预先告知真源表已核实档位，避免方案越界造成 preflight 422）。
 * - caps 命中 → 列出 durations / aspectRatios / 建议总时长与镜头数（总时长区间取契约真源常数，防漂移）
 * - 无 video 实例 → 提示默认使用 slideshow（不假称动态能力）
 * - hasVideo=true 但 caps=null（未登记模型，如老库直连的旧目录 key 或自定义中转） → 仅提醒“能力未背书”，不列档位
 */
export function buildCapsConstraintMessage(caps: VideoModelCaps | null, hasVideo: boolean): string | null {
  if (!hasVideo) return '【Tier A 能力约束】当前未配置可用的视频生成实例 → 若用户未明确要求动态画面，默认 mode="slideshow"（多图配音），不承诺逐镜头动态化；若用户坚持动态，请依旧给 dynamic 方案；仅旁白模式可能降级并告知，人物对白必须保留 dynamic 并说明阻塞。'
  if (!caps) return '【Tier A 能力约束】当前视频实例未登记到平台能力真源表（如部分适配器不下发 duration）。若用户不要求动态，建议优先 mode="slideshow"；若需动态，镜头时长建议 5–10 秒、不主动取极端值，系统预检会在真源层面确认。'
  const usable = usableDurations(caps.durations)
  if (!usable.length) return `【Tier A 能力约束】当前视频模型声明的单镜时长档位没有任何可用值落在契约单镜时长上界 ${PLAN_SHOT_DURATION_MAX} 秒以内。不要生成具体方案或列出不可用档位；请直接告知用户需改用支持单镜时长不超过 ${PLAN_SHOT_DURATION_MAX} 秒档位的视频模型，或调整该模型的单镜档位配置后重新规划。`
  const durList = usable.join(' / ')
  const aspectList = caps.aspectRatios.join(' / ')
  const defaultDur = usable.find((d) => d >= caps.defaultDuration) ?? usable[usable.length - 1]!
  return `【Tier A 能力约束】当前视频模型已平台背书，方案必须落在以下档位内（否则预检会 422 失败，造成您需重新规划）：\n- 镜头时长档位（秒，shots[].duration 必须命中此列表）：${durList}；默认推荐 ${defaultDur}s\n- 支持画幅（plan.aspectRatio 必须 ∈ 此集合）：${aspectList}\n- 成片总时长（plan.duration）：${PLAN_DURATION_MIN}–${PLAN_DURATION_MAX} 秒，镜头数 4–10 段，镜头时长和 = duration。\n若与用户明示诉求冲突，仍以上述约束为准，并在 message 里说明理由。`
}

export async function refreshPreflight(id: number) {
  return creationWrite(async () => {
    const s = await sessionRow(id)
    await activeProject(s.projectId)
    if (s.status !== 'ready' || s.runId || !s.plan) throw new CreationError('not_ready', '当前没有可确认的方案，请先完成对话规划', 409)
    const plan = creationPlanSchema.parse(JSON.parse(s.plan))
    const pf = await preflightPlan(s.projectId, plan)
    const hash = hashJson({ plan, execution: pf.execution })
    await db.update(creationSessions).set({ status: readyStatusFromPreflight(true, pf), preflight: JSON.stringify(pf), planHash: hash, planRevision: s.planRevision + (hash !== s.planHash ? 1 : 0), updatedAt: Date.now() }).where(eq(creationSessions.id, id))
    return creationDetail(id)
  })
}
