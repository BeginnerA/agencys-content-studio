/**
 * 反推参考包（轻松创作：把图片/视频反推结果带到其它创作）——确定性纯函数 + 读取真源的薄查询。
 *
 * 背景：反推产物此前只活在本会话（图片提示词需手抄、视频分镜随原方案），新创作无法复用。
 * 本模块把反推结果固化为可携带文档（v1）：参考素材清单 + 图片反推提示词 + 视频解析 + 分镜蓝本；
 * 应用时按资产 id 重映射写进新会话的种子消息，规划期直接消费（跳过重复解析与分镜初稿计费），
 * 并保证「未带入的参考不冒充已解析、分镜蓝本仍可用」——不编造、不静默。
 *
 * 零网络零计费：文件读写与消息查询只发生在保存/应用/规划接线处。
 */
import { and, asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '../../db'
import { creationMessages } from '../../db/schema'
import { refRoleSchema, imageAnalysisEntrySchema, refsAnalysisEntrySchema, MAX_IMAGE_ANALYSIS, MAX_REFS_ANALYSIS, PLAN_SHOTS_MAX, type CreationPlan, type CreationRef, type ImageAnalysisEntry, type RefsAnalysisEntry } from './contract'
import type { StoryboardDraftShot } from './refs-analysis'
import { renderImageReverseBrief, renderStoryboardDraft } from './refs-analysis'
import type { ChatMessage } from '../llm'

export const REVERSE_PACK_PURPOSE = 'reverse_pack'
export const REVERSE_PACK_FORMAT = 'reverse-pack-json'

/** 参考包内引用的源素材（仅登记来源与用途，应用时按实际文件复制并重映射 id） */
const packRefSchema = z.object({
  assetId: z.number().int().positive(),
  kind: z.enum(['image', 'video', 'audio']),
  role: refRoleSchema,
  name: z.string().max(200).optional(),
}).strict()
export type ReversePackRef = z.infer<typeof packRefSchema>

/** 分镜蓝本：与视频反推初稿同形（时间轴 + 画面/运镜/台词），可直接喂规划并逐镜标 source='reverse' */
const packShotSchema = z.object({
  t0: z.number().min(0),
  t1: z.number().min(0),
  visual: z.string().min(1).max(400),
  shotType: z.string().max(40).optional(),
  camera: z.string().max(1200).optional(),
  dialogue: z.string().max(6000).optional(),
  imagePrompt: z.string().max(1600).optional(),
}).strict()

export const reversePackSchema = z.object({
  v: z.literal(1),
  kind: z.enum(['image', 'video', 'mixed']),
  title: z.string().trim().min(1).max(200),
  // 不写构建时间：同会话同产物重复保存必须字节一致（按 sha256 去重）；包创建时间取资产行的 createdAt。
  source: z.object({
    sessionId: z.number().int().positive(),
    projectId: z.number().int().positive(),
    planTitle: z.string().max(200).optional(),
  }).strict(),
  refs: z.array(packRefSchema).max(12),
  imageAnalysis: z.array(imageAnalysisEntrySchema).max(MAX_IMAGE_ANALYSIS).default([]),
  refsAnalysis: z.array(refsAnalysisEntrySchema).max(MAX_REFS_ANALYSIS).default([]),
  shots: z.array(packShotSchema).max(PLAN_SHOTS_MAX).default([]),
}).strict()
export type ReversePackDoc = z.infer<typeof reversePackSchema>

/** 种子消息 payload：应用时写入会话的冻结快照（资产 id 已重映射到新项目） */
export const reverseSeedSchema = z.object({
  kind: z.literal('reverse_seed'),
  packAssetId: z.number().int().positive(),
  packTitle: z.string().trim().min(1).max(200),
  packKind: z.enum(['image', 'video', 'mixed']),
  refs: z.array(z.object({
    assetId: z.number().int().positive(),
    sourceAssetId: z.number().int().positive(),
    kind: z.enum(['image', 'video', 'audio']),
    role: refRoleSchema,
    name: z.string().max(200).optional(),
  }).strict()).max(12),
  skipped: z.number().int().min(0),
  doc: reversePackSchema,
}).strict()
export type ReverseSeed = z.infer<typeof reverseSeedSchema>

/** 方案镜头 → 分镜蓝本（累积时间轴；画面/运镜/台词只取方案已有值，不补造） */
export function planShotsToDraft(plan: Pick<CreationPlan, 'shots' | 'lines'>): StoryboardDraftShot[] {
  const lineText = new Map(plan.lines.map((l) => [l.id, l.text]))
  let cursor = 0
  return plan.shots.map((s) => {
    const t0 = Number(cursor.toFixed(1))
    cursor += s.duration
    const dialogue = s.lines.map((id) => lineText.get(id)).filter((t): t is string => !!t).join(' ')
    return { t0, t1: Number(cursor.toFixed(1)), visual: s.image_prompt, camera: s.motion_prompt, ...(dialogue ? { dialogue } : {}) }
  })
}

function packKindOf(refs: ReversePackRef[], imageAnalysis: ImageAnalysisEntry[], refsAnalysis: RefsAnalysisEntry[], shots: StoryboardDraftShot[]): 'image' | 'video' | 'mixed' {
  const hasVideo = refsAnalysis.length > 0 || shots.length > 0 || refs.some((r) => r.kind === 'video')
  const hasImage = imageAnalysis.length > 0 || refs.some((r) => r.kind === 'image')
  return hasVideo && hasImage ? 'mixed' : hasVideo ? 'video' : 'image'
}

/**
 * 构建参考包（纯函数，探针直测）：refs 由调用方从方案或附件登记收集；图片反推/视频解析/分镜蓝本
 * 只取已有产物，缺失留空——保存侧在「三样皆空」时可见拒绝，不产空包。
 */
export function buildReversePack(input: {
  sessionId: number
  projectId: number
  planTitle?: string
  refs: ReversePackRef[]
  imageAnalysis?: ImageAnalysisEntry[]
  refsAnalysis?: RefsAnalysisEntry[]
  shots?: StoryboardDraftShot[]
}): ReversePackDoc {
  const refs = input.refs.map((r) => packRefSchema.parse(r))
  const imageAnalysis = input.imageAnalysis ?? []
  const refsAnalysis = input.refsAnalysis ?? []
  const shots = input.shots ?? []
  const title = (input.planTitle?.trim() || '反推结果').slice(0, 100)
  return reversePackSchema.parse({
    v: 1,
    kind: packKindOf(refs, imageAnalysis, refsAnalysis, shots),
    title,
    source: { sessionId: input.sessionId, projectId: input.projectId, ...(input.planTitle?.trim() ? { planTitle: input.planTitle.trim().slice(0, 200) } : {}) },
    refs,
    imageAnalysis,
    refsAnalysis,
    shots,
  })
}

export function serializeReversePack(pack: ReversePackDoc): string {
  return JSON.stringify(pack, null, 2)
}

/** 宽松解析：剥围栏取首个 JSON 对象 → schema 校验；非契约输出返回 null（调用方给可见失败） */
export function parseReversePack(text: string): ReversePackDoc | null {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let raw: unknown
  try { raw = JSON.parse(text.slice(start, end + 1)) } catch { return null }
  const parsed = reversePackSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

/** 资产 id 重映射：refs 只保留实际带入者；视频解析随视频丢弃；图片反推条目保留（提示词本身是产物） */
export function remapReversePack(pack: ReversePackDoc, idMap: Map<number, number>): ReversePackDoc {
  const refs = pack.refs.flatMap((r) => {
    const to = idMap.get(r.assetId)
    return to ? [{ ...r, assetId: to }] : []
  })
  const refsAnalysis = pack.refsAnalysis.flatMap((e) => {
    const to = idMap.get(e.assetId)
    return to ? [{ ...e, assetId: to }] : []
  })
  const imageAnalysis = pack.imageAnalysis.map((e) => {
    const to = idMap.get(e.assetId)
    return to ? { ...e, assetId: to } : e
  })
  return reversePackSchema.parse({ ...pack, refs, refsAnalysis, imageAnalysis })
}

/** 已由参考包覆盖的参考 id（规划期只编译本轮新增附件，避免重复解析/重复计费） */
export function selectUnseededRefs(refs: CreationRef[], seed: ReverseSeed | null): CreationRef[] {
  if (!seed) return refs
  const seeded = new Set(seed.doc.refs.map((r) => r.assetId))
  return refs.filter((r) => !seeded.has(r.assetId))
}

function seededVideoSummary(analyses: RefsAnalysisEntry[], title: string): string {
  const rows = analyses.map((a) => {
    const scenes = a.scenes.map((s) => `[${s.t}s] ${s.desc}`).join('；')
    const speech = a.transcript ? `；人声转写：${a.transcript}` : ''
    return `- ${a.name}（${a.duration}s）：${scenes}${speech}`
  })
  return `【参考视频解析（来自反推参考包「${title}」）】以下为参考包内已解析的时间轴，请仅据此约束方案，不得臆造包外内容：\n${rows.join('\n')}`
}

/**
 * 种子 → 规划上下文（纯函数）：图片反推提示词全量注入（提示词即可复用产物）；
 * 视频解析只在视频真正随包带入时注入（id 已重映射命中附件）；分镜蓝本始终注入，规划产出后
 * 由接线处把 shots 统一标 source='reverse'。
 */
export function seedContext(seed: ReverseSeed, refs: CreationRef[]): {
  messages: ChatMessage[]
  analyses: RefsAnalysisEntry[]
  imageAnalyses: ImageAnalysisEntry[]
  shots: StoryboardDraftShot[]
} {
  const carried = new Set(refs.map((r) => r.assetId))
  const carriedVideo = new Set(refs.filter((r) => r.kind === 'video').map((r) => r.assetId))
  const analyses = seed.doc.refsAnalysis.filter((e) => carried.has(e.assetId) && carriedVideo.has(e.assetId))
  const imageAnalyses = seed.doc.imageAnalysis
  const shots = seed.doc.shots
  const messages: ChatMessage[] = []
  if (imageAnalyses.length) {
    messages.push({
      role: 'system',
      content: `【参考图反推提示词（来自反推参考包「${seed.packTitle}」）】以下提示词由参考包内图片实际反推得出，请以其为 shots 画面提示词与风格基准（贴近原作画面），并按本方案契约调整镜头数与总时长；图中没有的信息不得臆造：\n${renderImageReverseBrief(imageAnalyses)}`,
    })
  }
  if (analyses.length) messages.push({ role: 'system', content: seededVideoSummary(analyses, seed.packTitle) })
  if (shots.length) {
    messages.push({
      role: 'system',
      content: `【反推分镜初稿（来自反推参考包「${seed.packTitle}」）】以下初稿为参考包内反推结果，请以其为 shots 蓝本（画面/景别/运镜/切镜节奏贴近原作），并按本方案契约调整镜头数与总时长、补齐台词与镜头映射；不得加入参考里没有的剧情元素：\n${renderStoryboardDraft(shots)}`,
    })
  }
  return { messages, analyses, imageAnalyses, shots }
}

/** 读取会话最新的反推种子（无则 null；损坏 payload 跳过不静默抛错——规划仍可继续，只是不复用） */
export async function loadReverseSeed(sessionId: number): Promise<ReverseSeed | null> {
  const rows = await db.select({ payload: creationMessages.payload })
    .from(creationMessages)
    .where(and(eq(creationMessages.sessionId, sessionId), eq(creationMessages.role, 'system')))
    .orderBy(asc(creationMessages.id))
  let found: ReverseSeed | null = null
  for (const row of rows) {
    if (!row.payload) continue
    try {
      const parsed = reverseSeedSchema.safeParse(JSON.parse(row.payload))
      if (parsed.success) found = parsed.data
    } catch { /* 非 JSON payload 忽略 */ }
  }
  return found
}
