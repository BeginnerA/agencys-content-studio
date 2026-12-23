import { z } from 'zod'
import { hashJson } from '../../hash'
import { CAPS_RESOLUTIONS, parseTierSpelling, type CapsResolution } from '../../adapters/video-capabilities'

/** 方案内一切标识符的唯一形状（镜头 id / 台词 id / 角色 id / 说话人 / 逐镜绑定）。
 *  工具面的形状说明由派生出的 JSON Schema 原样带出这条正则，呈现层不再抄第二份。 */
const id = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/)
const text = (max: number) => z.string().trim().min(1).max(max)
/** 参考解析产物条目上限（每个已采纳视频内容参考至多一条，与 refs 总上限同量级，服务端 slice 收口后进 schema） */
export const MAX_REFS_ANALYSIS = 12

// 视频分辨率档位的值域只有一个出口（kit 的 CAPS_RESOLUTIONS）：宿主各处曾各抄一份数组，
// 值域加了档而抄写面没跟上，于是用户选不到的档照样被下发、选得到的档反被拒。zod 要非空 tuple 形态，
// 值域恒非空，故这里只做形态收窄、不新增成员。
// 确认级档位可选但不入 planHash 的成立前提：价格注册表无 resolution 维度（视频按秒单价，档位不改变预估）；
// 若未来注册表加分档定价，此字段必须改随方案入 hash（改档位即改价格，旧确认必须作废）。
const [firstResolution, ...restResolutions] = CAPS_RESOLUTIONS
export const CREATION_VIDEO_RESOLUTIONS = [firstResolution, ...restResolutions] as [CapsResolution, ...CapsResolution[]]
export type CreationVideoResolution = CapsResolution

/**
 * 档位宽容读、严格写：`480P` / `480` 这类等价写法先归成 canonical 档再进枚举；
 * 像素串（`1280x720`）与值域外档名解析不出 → 原样交给枚举报错，不猜最近档。
 */
export const resolutionTierSchema = z.preprocess(
  (v) => (typeof v === 'string' ? (parseTierSpelling(v) ?? v) : v),
  z.enum(CREATION_VIDEO_RESOLUTIONS),
)

// 对话式参考输入：受方案约束的参考素材（上传后编译进 refs → 进 planHash，确认即执行）。
// role 语义：style 风格参考 / first_frame 首帧 / subject 主体一致性 / content 视频内容解析 / bgm 背景乐。
export const refRoleSchema = z.enum(['style', 'first_frame', 'subject', 'content', 'bgm'])
export type CreationRefRole = z.infer<typeof refRoleSchema>
export const refSchema = z.object({
  assetId: z.number().int().positive(),
  kind: z.enum(['image', 'video', 'audio']),
  role: refRoleSchema,
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  shotId: id.optional(),
}).strict()
export type CreationRef = z.infer<typeof refSchema>

// 参考视频解析产物（服务端规划期编译写入，LLM 不产出也不采信其同名键）。
// 进 plan → 进 planHash：参考变化或反推摘要变化 → 旧确认作废重确认（延续参考输入「不臆造可核实」先例:用户能检视系统从参考里读到了什么）。
export const refsAnalysisEntrySchema = z.object({
  assetId: z.number().int().positive(),
  name: text(200),
  duration: z.number().min(0).max(36000),
  /** 时间轴场景摘要（≤24 段，超限截断并置 truncated.scenes；desc 取解析原文视觉描述+景别注记，无描述给占位不编造） */
  scenes: z.array(z.object({ t: z.number().min(0), desc: text(400) }).strict()).max(24),
  /** 可听内容转写（≤2000 字，超限截断并置 truncated.transcript；无人声缺省不挂键） */
  transcript: z.string().max(2100).optional(),
  transcribed: z.boolean(),
  truncated: z.object({ scenes: z.boolean().optional(), transcript: z.boolean().optional() }).strict().optional(),
}).strict()
export type RefsAnalysisEntry = z.infer<typeof refsAnalysisEntrySchema>

/** 图片反推产物条目上限（对话内每次至多反推 8 图，控多模态成本；与 image_analyze 默认同量级） */
export const MAX_IMAGE_ANALYSIS = 8
// 图片反推产物（服务端规划期经多模态 image_analyze 核心反推写入，LLM 不产出也不采信其同名键）。
// 与 refsAnalysis（视频形态）平行：进 plan → 进 planHash（参考图/反推变化 → 旧确认作废，同「参考变化→冲突」律）；
// 无图片反推时缺省不挂键 → 老方案 JSON 逐字零漂移。字段仅取图中真实反推所得，缺失不编造。
export const imageAnalysisEntrySchema = z.object({
  assetId: z.number().int().positive(),
  name: text(200),
  /** 主体（图中可见，一句话；反推无则不挂键） */
  subject: z.string().max(400).optional(),
  /** 艺术风格/媒介（反推无则不挂键） */
  style: z.string().max(400).optional(),
  /** 可投产正向提示词（产物核心，必非空） */
  imagePrompt: text(1600),
  /** 负向提示词（反推无则不挂键） */
  negativePrompt: z.string().max(1200).optional(),
  /** 主色板 hex（≤8，反推无则空数组） */
  palette: z.array(z.string().max(16)).max(8).default([]),
}).strict()
export type ImageAnalysisEntry = z.infer<typeof imageAnalysisEntrySchema>

// 成片时长区间单一真源（下限 10 秒容纳短片；上限可回退：若上线后截断/成本问题显著，把 MAX 下调即全链同步）。
// 消费点：本文件 schema / clamp.ts 钳制 / planning.ts caps 注入 / route-hint.ts 超上限信号 / dialogue.ts 文案。
// 单镜上界只是平台上界兜底，真正生效的档位由所选实例的能力档决定（见 clamp.ts 的 usableDurations 与预检选档）。
// >90s 长内容走毕业通道，不靠膨胀 easy-*。
export const PLAN_DURATION_MIN = 10
export const PLAN_DURATION_MAX = 90
export const PLAN_SHOTS_MAX = 16
export const PLAN_LINES_MAX = 48
/**
 * 单镜时长平台上界（秒）：契约 schema 与选档共用此常数。
 * 它不描述模型能力——可用上界始终由所选实例的能力档位决定（实例只背书到 15 秒时不会出 16 秒镜头）。
 * 本常数只兜住「实例声明的档位高于平台允许值」这一形态：超出部分不参与选档，也不钳出违反 schema 的方案。
 */
export const PLAN_SHOT_DURATION_MAX = 45

const creationPlanObject = z.object({
  title: text(100),
  summary: text(1200),
  genre: z.enum(['science', 'story', 'product']),
  duration: z.number().int().min(PLAN_DURATION_MIN).max(PLAN_DURATION_MAX).default(30),
  aspectRatio: z.enum(['9:16', '16:9', '1:1']).default('9:16'),
  language: z.literal('zh-CN').default('zh-CN'),
  mode: z.enum(['dynamic', 'slideshow']).default('dynamic'),
  style: text(300),
  script: text(6000),
  // emotion_hint 可选：`基调词——六维细节`，按 audio 端点的情绪声明透传（实例 extra 显式声明优先，未声明按该型号协议固定字段兜底；缺省 → 不带情绪，旧方案不受影响）
  lines: z.array(z.object({ id, text: text(300), emotion_hint: z.string().trim().min(1).max(200).optional(), speaker: id.optional() }).strict()).min(1).max(PLAN_LINES_MAX),
  shots: z.array(z.object({
    id,
    duration: z.number().min(1).max(PLAN_SHOT_DURATION_MAX),
    image_prompt: text(1600),
    motion_prompt: text(1200),
    lines: z.array(id).max(12),
    characters: z.array(id).min(1).max(4).optional(),
    // 反推初稿权威标记：本镜来自参考视频反推初稿（服务端权威写/清：本轮真用了分镜初稿才标，LLM 同名键不采信）
    source: z.literal('reverse').optional(),
  }).strict()).min(2).max(PLAN_SHOTS_MAX),
  // 已采纳参考素材（服务端在规划时编译写入；LLM 不产出，缺省空数组向后兼容）
  refs: z.array(refSchema).max(12).default([]),
  // 参考视频解析产物（服务端编译写入；有视频参考才有此键，无则缺省不挂——老方案逐字零漂移）
  refsAnalysis: z.array(refsAnalysisEntrySchema).max(MAX_REFS_ANALYSIS).optional(),
  // 参考图片反推产物（服务端规划期多模态反推写入；有图片反推才有此键，无则缺省不挂——零漂移）
    imageAnalysis: z.array(imageAnalysisEntrySchema).max(MAX_IMAGE_ANALYSIS).optional(),
  // 缺省字段不补值：历史批准 JSON 与哈希保持逐字一致。
  performance: z.enum(['narration', 'dialogue']).optional(),
  // 配乐模式（服务端权威写，LLM 同名键在规划期先剥再写）：library = 库内自动选曲（免费）/
  // generated = AI 生乐（供应商计费）/ off = 明确不配乐。
  // 缺省不挂键 = 存量方案逐字节零漂移，执行期按「无配乐」现状处理。
  music: z.enum(['library', 'generated', 'off']).optional(),
  cast: z.array(z.object({ id, name: text(40), appearance: text(400), voice: text(200) }).strict()).min(2).max(4).optional(),
}).strict()

type ParsedPlan = z.infer<typeof creationPlanObject>

/**
 * 方案跨字段不变量的唯一真源：契约判定（下面的 superRefine）、工具面的形状说明、
 * 以及拒绝回执里的「本次已符合的关键约束」三处都读这一份，呈现层不再另抄规则。
 * `issues` 返回「此刻该说出口的每一条中文原因」——逐镜不变量对不合格的每一镜各给一条，
 * 判定值域与文案与逐条写法完全一致；返回空数组即代表该条成立。
 */
export interface PlanInvariant {
  /** narration = 仅非人物对白方案判；dialogue = 仅人物对白方案判；all = 两种形态都判 */
  applies: 'all' | 'dialogue' | 'narration'
  /** 供形状说明与已符合项引用的一句话标签 */
  label: string
  issues: (plan: ParsedPlan) => string[]
}

export const PLAN_INVARIANTS: readonly PlanInvariant[] = [
  { applies: 'all', label: '镜头 ID 互不重复', issues: (p) => (new Set(p.shots.map((s) => s.id)).size === p.shots.length ? [] : ['镜头 ID 必须唯一']) },
  { applies: 'all', label: '台词 ID 互不重复', issues: (p) => (new Set(p.lines.map((l) => l.id)).size === p.lines.length ? [] : ['台词 ID 必须唯一']) },
  {
    applies: 'all',
    label: '每句台词恰好挂在一名镜头下',
    issues: (p) => {
      const mapped = p.shots.flatMap((s) => s.lines)
      const ids = new Set(p.lines.map((l) => l.id))
      return mapped.length !== ids.size || new Set(mapped).size !== mapped.length || mapped.some((l) => !ids.has(l)) ? ['每句台词必须且只能关联一个镜头，不允许遗漏或幽灵台词'] : []
    },
  },
  { applies: 'all', label: '台词顺序与镜头播放顺序一致', issues: (p) => (p.shots.flatMap((s) => s.lines).join('|') === p.lines.map((l) => l.id).join('|') ? [] : ['台词顺序必须与镜头播放顺序一致']) },
  { applies: 'all', label: '镜头时长总和等于成片时长', issues: (p) => (Math.abs(p.shots.reduce((n, s) => n + s.duration, 0) - p.duration) <= 0.01 ? [] : ['镜头时长总和必须等于成片时长']) },
  {
    applies: 'narration',
    label: '非对白方案不带角色与说话人字段',
    issues: (p) => (p.cast || p.lines.some((l) => l.speaker !== undefined) || p.shots.some((s) => s.characters !== undefined) ? ['角色与说话人字段仅适用于人物对白'] : []),
  },
  { applies: 'dialogue', label: '人物对白必须动态视频', issues: (p) => (p.mode === 'dynamic' ? [] : ['人物对白必须使用动态视频，不可降级为图文']) },
  { applies: 'dialogue', label: '人物对白必须带角色表', issues: (p) => (p.cast ? [] : ['人物对白必须包含角色表']) },
  { applies: 'dialogue', label: '角色 ID 互不重复', issues: (p) => (new Set(p.cast?.map((c) => c.id) ?? []).size === p.cast?.length ? [] : ['角色 ID 必须唯一']) },
  { applies: 'dialogue', label: '每句对白指定已登记角色', issues: (p) => { const castIds = new Set(p.cast?.map((c) => c.id) ?? []); return p.lines.some((l) => !l.speaker || !castIds.has(l.speaker)) ? ['每句对白必须指定已登记角色'] : [] } },
  { applies: 'dialogue', label: '至少两名角色实际发言', issues: (p) => (new Set(p.lines.map((l) => l.speaker)).size >= 2 ? [] : ['人物对白至少需要两名角色实际发言']) },
  {
    applies: 'dialogue',
    label: '至少三次交替发言',
    issues: (p) => (p.lines.filter((l, i) => i === 0 || l.speaker !== p.lines[i - 1]!.speaker).length >= 3 ? [] : ['人物对白至少需要三次交替发言']),
  },
  {
    applies: 'dialogue',
    label: '每镜出场角色齐全且唯一发言',
    issues: (p) => {
      const castIds = new Set(p.cast?.map((c) => c.id) ?? [])
      const messages: string[] = []
      for (const shot of p.shots) {
        const present = new Set(shot.characters ?? [])
        if (!present.size || present.size !== shot.characters?.length || [...present].some((c) => !castIds.has(c))) messages.push(`镜头 ${shot.id} 的出场角色缺失、重复或未登记`)
        const lines = p.lines.filter((l) => shot.lines.includes(l.id))
        if (!lines.length || new Set(lines.map((l) => l.speaker)).size !== 1) messages.push(`镜头 ${shot.id} 必须且只能有一名发言角色`)
        if (lines.some((l) => !l.speaker || !present.has(l.speaker))) messages.push(`镜头 ${shot.id} 的发言角色必须出场`)
      }
      return messages
    },
  },
]

/** 该条不变量对当前方案是否参与判定（人物对白与非对白分属两套附加约束） */
export function planInvariantApplies(applies: PlanInvariant['applies'], plan: { performance?: string }): boolean {
  const dialogue = plan.performance === 'dialogue'
  return applies === 'all' || (applies === 'dialogue' ? dialogue : !dialogue)
}

/** 逐条不变量的判定结论（空数组 = 本条不适用于该方案形态）：供工具面回执列出「已符合项」，不改判定值域 */
export function planInvariantAudit(plan: ParsedPlan): Array<{ label: string; applies: boolean; messages: string[] }> {
  return PLAN_INVARIANTS.map((inv) => ({ label: inv.label, applies: planInvariantApplies(inv.applies, plan), messages: planInvariantApplies(inv.applies, plan) ? inv.issues(plan) : [] }))
}

export const creationPlanSchema = creationPlanObject.superRefine((plan, ctx) => {
  for (const inv of PLAN_INVARIANTS) {
    if (!planInvariantApplies(inv.applies, plan)) continue
    for (const message of inv.issues(plan)) ctx.addIssue({ code: z.ZodIssueCode.custom, message })
  }
})
export type CreationPlan = z.infer<typeof creationPlanSchema>

/** 形状层（= 方案校验器去掉跨字段不变量的同一份声明，不新增任何规则）：
 *  工具面回执要把「结构合没合」与「跨字段不变量合没合」分两段说，故单独露一个只判形状的出口。 */
export const creationPlanShapeSchema = creationPlanObject
export type ParsedPlanShape = ParsedPlan

/** 人物对白通道已正式退场：所有写侧入口（预检与方案草稿）共用这一份判据与领域码/整句文案。 */
export const DIALOGUE_RETIRED_CODE = 'dialogue_retired'
export const DIALOGUE_RETIRED_MESSAGE = '人物对白通道已正式退场，不再受理对白方案；请改用旁白方案或专业模板重新规划'
export function isDialoguePlan(plan: unknown): boolean {
  return !!plan && typeof plan === 'object' && (plan as { performance?: unknown }).performance === 'dialogue'
}

// ===== 立项信息（名称 / 载体 / 模板 / 标签 / 简介）=====
// 项目行在「发送一句话」时即以 draft 影子态存在（规划记账与参考素材需归属），
// 但项目列表 / 统计 / 搜索一律不可见；点「开始制作」确认时才智能填写并转正。
// 载体字典与 web/src/lib/scene PROJECT_GENRES 同源（新增取值两端同改）。
export const PROJECT_GENRE_VALUES = ['drama_short', 'note', 'article', 'talking_head', 'other'] as const
export type ProjectGenre = (typeof PROJECT_GENRE_VALUES)[number]
export const PROJECT_NAME_MAX = 60
export const PROJECT_BRIEF_MAX = 500
export const PROJECT_TAG_MAX = 20
export const PROJECT_TAG_COUNT_MAX = 6

/** 立项信息严格形（入库前必过此 schema） */
export const projectMetaSchema = z.object({
  name: text(PROJECT_NAME_MAX),
  genre: z.enum(PROJECT_GENRE_VALUES),
  templateKey: z.string().trim().min(1).max(60),
  tags: z.array(z.string().trim().min(1).max(PROJECT_TAG_MAX)).min(1).max(PROJECT_TAG_COUNT_MAX),
  brief: z.string().trim().min(1).max(PROJECT_BRIEF_MAX),
}).strict()
export type ProjectMeta = z.infer<typeof projectMetaSchema>

/** LLM / 前端提交的立项信息为「建议值」：缺项与越界不致命（catchall 忽略多余键，
 *  避免一个标签超长就把已花钱的整份方案判为 invalid_plan），由 sanitizeProjectMeta 归一。 */
export const projectMetaInputSchema = z
  .object({ name: z.unknown().optional(), genre: z.unknown().optional(), templateKey: z.unknown().optional(), tags: z.unknown().optional(), brief: z.unknown().optional() })
  .catchall(z.unknown())
export type ProjectMetaInput = z.infer<typeof projectMetaInputSchema>

export const planningReplySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('clarify'), message: text(1200), questions: z.array(text(300)).min(1).max(2) }).strict(),
  // project 与 plan 同级（LLM 建议值；不入 planHash → 改立项信息不会作废已确认的方案）
  z.object({ kind: z.literal('plan'), message: text(1200), plan: creationPlanSchema, project: projectMetaInputSchema.optional() }).strict(),
])
export type PlanningReply = z.infer<typeof planningReplySchema>
export const requestKeySchema = z.string().min(8).max(120).regex(/^[a-zA-Z0-9_-]+$/)
export const messageSchema = z.object({
  content: z.string().trim().min(1).max(6000),
  requestKey: requestKeySchema,
  attachments: z.array(z.number().int().positive()).max(12).optional(),
  // [batch5] 风格 / 角色预设 id：项目级软提示旁信道，仅实时落 projects.settings，
  // 不进入 messageFingerprint（幂等指纹）/票据——改预选不作废已确认方案、不改计费不变量。
  stylePresetIds: z.array(z.number().int().positive()).max(6).optional(),
  characterPresetIds: z.array(z.number().int().positive()).max(4).optional(),
}).strict()
export const createSessionSchema = messageSchema.extend({ deferPlanning: z.boolean().optional() }).strict()
export const initialDraftSchema = z.object({
  kind: z.literal('initial_draft'),
  content: z.string().min(1).max(6000),
  requestKey: requestKeySchema,
  deferPlanning: z.boolean(),
  fingerprint: z.string(),
}).strict()
export function messageFingerprint(input: z.infer<typeof messageSchema>): string {
  return hashJson({ content: input.content.trim(), attachments: [...new Set(input.attachments ?? [])] })
}

export const confirmationSchema = z.object({
  planRevision: z.number().int().positive(),
  planHash: z.string().regex(/^[a-f0-9]{64}$/),
  idempotencyKey: requestKeySchema,
  acceptUnpriced: z.boolean().default(false),
  // 确认即立项：前端「将创建的项目」可覆盖值（缺项沿用草稿行现值）
  project: projectMetaInputSchema.optional(),
  // 审阅闸：true 时本次 run 用 easy-video-review 变体模板（画面/首帧完成后挂起等审阅）；
  // 不入 planHash（与立项覆盖同理：是启动方式而非执行数据），恢复/重试沿用 run 自身模板键。
  reviewGate: z.boolean().default(false),
  // 画质选择：仅 ∈ 预检透出的已背书档位（resolutionOptions.choices）可确认；缺省 = 模型默认档，
  // 请求体与旧版逐字一致。与 reviewGate 的先例差异：画质是执行数据，但不作废方案的唯一理由是预估不随档变（见文件头注）。
  resolution: resolutionTierSchema.optional(),
  // 品牌叠加开关：默认 true = 轻松创作成片继承平台/项目已配品牌（水印/片头尾/字幕样式）；
  // 仅显式传 false 时确认卡逐次关闭。与 reviewGate/resolution 同一先例：是启动方式而非执行数据，
  // 不入 planHash（改开关不作废已确认方案）；缺省 true 时请求体与旧版逐字一致。
  brandApply: z.boolean().default(true),
  // 字幕烧录开关：默认 true = 成片烧录硬字幕；仅显式传 false 时确认卡逐次关闭 → 成片画面不含字幕，
  // 但 captions 步骤字幕文件（.srt）仍照常生成/校验、可单独下载。同 brandApply 先例：不入 planHash、零计费。
  subtitleBurn: z.boolean().default(true),
}).strict()
export type Confirmation = z.infer<typeof confirmationSchema>

// 闸门决策（会话侧代理）：仅 approve/reject——skip 需模板声明 skip_label，审阅变体不提供免审。
export const gateDecisionSchema = z.object({
  stepKey: text(40),
  decision: z.enum(['approve', 'reject']),
  note: z.string().trim().max(500).optional(),
  /** 驳回范围：被点名重跑的镜头 id；缺省 = 整阶段重做 */
  shotIds: z.array(text(80)).min(1).max(100).optional(),
  idempotencyKey: requestKeySchema,
}).strict()
export type GateDecision = z.infer<typeof gateDecisionSchema>

// 候选版本可视化只放开这三个生成步（配音/字幕/合成无多版本选片语义）。
export const CREATION_CANDIDATE_STEPS = ['images', 'frames', 'motion'] as const
export const candidateStepSchema = z.enum(CREATION_CANDIDATE_STEPS)

/**
 * 选片提交：前端只报「这一镜我要哪一个」，服务端把未提及镜头按当前在用补全为全量
 * （底层 applyShotSelection 是子集替换语义，漏提即剔除——不能交给前端裸拼）。
 */
export const shotSelectionSchema = z.object({
  stepKey: candidateStepSchema,
  picks: z.array(z.object({ shot_id: id, asset_id: z.number().int().positive() }).strict()).min(1).max(12),
  idempotencyKey: requestKeySchema,
}).strict()
export type ShotSelection = z.infer<typeof shotSelectionSchema>

/** 本地重新合成：仅重置 ffmpeg_merge 步，不调用任何付费模型；
 *  可选 subtitleBurn 逐次改写成片字幕烧录（落 _compose，与 confirm 同内部键）——覆盖「已有成果 → 重新合成」这一 confirm 卡之外的入口；
 *  不传 = 不改，沿用 run 既有值（默认烧录）。 */
export const recomposeSchema = z.object({ idempotencyKey: requestKeySchema, subtitleBurn: z.boolean().optional() }).strict()

/**
 * 参考登记变更（用途 + 逐镜绑定共用一个写入口）：role 缺省不改；
 * shotId：null = 回到整片级，缺省不改，字符串 = 绑到该镜（仅 image 类可带）。
 * 至少给一个变更键，否则拒绝（空 PATCH 不刷哈希、不抬 revision）。
 */
export const refBindSchema = z.object({
  role: refRoleSchema.optional(),
  shotId: id.nullable().optional(),
}).strict().refine((v) => v.role !== undefined || v.shotId !== undefined, { message: 'role 与 shotId 至少提供一项' })
export type RefBind = z.infer<typeof refBindSchema>

/** 确认卡改配乐档位的写入口请求体：只此一键，.strict() 拒夹带 */
export const musicBindSchema = z.object({ music: z.enum(['library', 'generated', 'off']) }).strict()
export type MusicBind = z.infer<typeof musicBindSchema>

/**
 * 局部返修——第一步：自然语言指令解析（只花文本模型小额费用，零媒体计费）。
 * 与消息输入框完全独立：默认发信「记录下一版建议」的语义不得被劫持成返修费用。
 */
export const reworkRequestSchema = z.object({
  instruction: z.string().trim().min(2).max(2000),
  requestKey: requestKeySchema,
}).strict()
export type ReworkRequest = z.infer<typeof reworkRequestSchema>

/** 返修单项（= 解析预览的 targets，前端确认时原样回传；服务端仍按当前方案重算） */
export const reworkOpSchema = z.object({
  shot_id: id,
  image_prompt: text(1600).optional(),
  motion_prompt: text(1200).optional(),
}).strict().refine((op) => op.image_prompt !== undefined || op.motion_prompt !== undefined, { message: '每个返修镜头至少需给出一个提示词改动' })
export type ReworkOp = z.infer<typeof reworkOpSchema>

/** 返修——第二步：确认执行（带 planRevision/planHash 复核与显式费用接受） */
export const reworkApplySchema = z.object({
  planRevision: z.number().int().positive(),
  planHash: z.string().regex(/^[a-f0-9]{64}$/),
  idempotencyKey: requestKeySchema,
  acceptUnpriced: z.boolean().default(false),
  ops: z.array(reworkOpSchema).min(1).max(12),
}).strict()
export type ReworkApply = z.infer<typeof reworkApplySchema>

/**
 * LLM 返修解析回复 = 建议值（与 projectMetaInputSchema 同先例：多余键忽略、
 * 单字段坏不致整次已花钱解析作废），逐字段在 rework.ts 归一后再进客户端契约。
 */
export const reworkReplySchema = z.object({ targets: z.unknown().optional(), unclear: z.unknown().optional() }).catchall(z.unknown())
export type ReworkReplyInput = z.infer<typeof reworkReplySchema>

export function parsePlanningReply(content: string, finishReason?: string | null): PlanningReply {
  if (finishReason === 'length') throw new CreationError('invalid_plan', '方案输出被截断，请缩短要求后重新发送', 422)
  if (content.length > 65000) throw new CreationError('invalid_plan', '方案超过长度上限', 422)
  try {
    return planningReplySchema.parse(JSON.parse(content))
  } catch {
    throw new CreationError('invalid_plan', '方案不符合结构契约，请修改要求后重新发送；尚未启动媒体生成', 422)
  }
}

export class CreationError extends Error {
  constructor(
    public code: string,
    message: string,
    public status: 400 | 403 | 404 | 409 | 410 | 422 | 503 = 400,
    /** 路由层原样并入 error 对象的附加字段（如 422 拒绝指向已落库的草稿会话 id） */
    public extra?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'CreationError'
  }
}
