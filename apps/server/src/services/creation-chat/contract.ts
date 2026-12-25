import { z } from 'zod'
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
// 方案体不带 resolution 键：档位只在实例声明侧进 schema（预检的 videoCapabilitiesSchema.resolution，可缺省），
// 该不该有档位由通道消费形态决定，不由这里一刀切必填。价格注册表无 resolution 维度（视频按秒单价），
// 所以改档不作废已冻结的执行快照；若未来注册表加分档定价，这条前提必须重新审视。
const [firstResolution, ...restResolutions] = CAPS_RESOLUTIONS
export const CREATION_VIDEO_RESOLUTIONS = [firstResolution, ...restResolutions] as [CapsResolution, ...CapsResolution[]]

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

// 成片时长区间单一真源（下限 10 秒容纳短片；上限可回退：若上线后截断/成本问题显著，把 MAX 下调即全链同步）。
// 同文件之外的消费点只有两处：`agent-plan-shape.ts` 把工具面骨架的成片时长缺省与单镜时长上界回退到
// PLAN_DURATION_MIN / PLAN_SHOT_DURATION_MAX，`run-params.ts` 用 PLAN_SHOT_DURATION_MAX 夹集级参数的时长上界。
// 值域本体仍在本文件的 creationPlanSchema（成片时长、台词数、单镜时长、镜头数四处），取值由 probe-m59 钉死。
// 单镜上界只是平台上界兜底，真正生效的档位由所选实例的能力档决定（见 preflight.ts 的 resolveVideoInstanceCapabilities：
// 实例显式声明 → 平台背书表 → 未核实，三态给结论，不猜最近档）。
// 超过上限的长内容不靠抬高本常数迁就：决策契约的 escalateTo（目标模板 + 理由，非阻断提示）把人指向专业模板；
// 旧版轻松创作的毕业写入口已随批准链退场为拒绝，不再是这条路。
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

/** 创作画幅单一真源：方案契约、实例能力声明与合成输出尺寸共用这一份；视频实例实际可用的子集仍以该实例能力档为准 */
export const CREATION_ASPECTS = ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9'] as const

const creationPlanObject = z.object({
  title: text(100),
  summary: text(1200),
  genre: z.enum(['science', 'story', 'product']),
  duration: z.number().int().min(PLAN_DURATION_MIN).max(PLAN_DURATION_MAX).default(30),
  aspectRatio: z.enum(CREATION_ASPECTS).default('9:16'),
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

// 旧版写入口的请求体契约（建会话 / 发消息 / 批准确认 / 本地重合成 / 参考改绑 / 确认卡改配乐档）已随批准链
// 整模块退场：盘上没有能把它们喂进来的路由，历史消息与 run 的取值一律按落库 JSON 直读，不经请求体 schema 回校验。
// 这里只保留立项草稿的形状——运行详情与画布读侧仍在解析那条 system 留痕载荷。
const requestKeySchema = z.string().min(8).max(120).regex(/^[a-zA-Z0-9_-]+$/)
export const initialDraftSchema = z.object({
  kind: z.literal('initial_draft'),
  content: z.string().min(1).max(6000),
  requestKey: requestKeySchema,
  // deferPlanning：建会话时是否把规划推迟到后续消息，true 表示留痕本身不含方案
  deferPlanning: z.boolean(),
  // 旧版写入口按「内容去空白 + 附件去重集合」哈希出的幂等留痕，读侧只校验它是串
  fingerprint: z.string(),
}).strict()

// 候选版本可视化只放开这三个生成步（配音/字幕/合成无多版本选片语义）。
export const candidateStepSchema = z.enum(['images', 'frames', 'motion'] as const)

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
