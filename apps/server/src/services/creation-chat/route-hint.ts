/**
 * 意图驱动的智能载体路由（轻松创作 → 专业链方向建议）。
 *
 * 本质是一个**确定性纯函数路由器**：不调用任何模型、零计费、绝不改本次出片载体
 * （轻松创作执行模板恒由 execution.ts 的 recipe 决定，见 project-meta.ts 同源注释）。
 * 仅当用户意图明显越出轻内容能力（整本小说改编 / 连载 / 多角色短剧质感 / 视频反推 / 现成素材拼片 / 超总时长上限单条）时，
 * 产出一条**人话方向建议**（Tier B 非阻断），前端渲染为方案卡上的「更合适的选择」提示条，
 * 一键引导至毕业通道或专业端建项目。命中不了信号返回 null——不猜、不打扰。
 * 反推类信号带「已完成」闸：本次方案已按参考反推产出（视频 shots 标 reverse / 已交付图片反推）时不再建议反推。
 *
 * 原 spec 的机制差异（已按实态修正）：routeHint 由服务端确定性派生而非 LLM 产出，
 * 故不注入钱路径提示词、不改 planningReplySchema；routeHint 存进 assistant 方案消息 payload，
 * 天然不进 planHash=hashJson({plan,execution})——改建议不作废已确认方案（沿用 project 建议先例）。
 *
 * 信号集是可扩展枚举：**新增信号必须同步 probe-m57 / probe-m62 断言**。
 */
import { listTemplates } from '../../pipeline/loader'
import { isCreationTemplate } from './recipe'
import { PLAN_DURATION_MAX, type CreationPlan } from './contract'

export interface RouteHint {
  /** 建议的专业模板 key（∈ ROUTE_TARGETS，且模板真源存在） */
  target: string
  /** 模板中文显示名（sanitize 时按 listTemplates 真源回填，不采信入参） */
  label: string
  /** 给用户的可见理由（≤80 字，说清「为什么这个载体更合适」） */
  reason: string
}

export interface RouteSignalInput {
  /** 本轮用户输入原文（信号主要来源于此） */
  userText: string
  /** 当前方案（可为空——clarify 轮也可给方向建议） */
  plan: CreationPlan | null
  /** 本轮已采纳「视频内容解析」参考（role=content 且 kind=video） */
  hasVideoContentRef: boolean
  /** 本轮已采纳图片参考（kind=image 且非 content）；图片反推：路由信号前置（undefined 当 false，既有调用零改动） */
  hasImageRef?: boolean
  /** 规划模型声明视觉理解（extra.vision）；无则反推类建议不产出（沿用参考输入不降级先例） */
  hasVision: boolean
}

/** 可路由的专业家族目标：新增目标须在此登记且保证模板真源在位（越界/删档一律 sanitize 丢弃）。 */
const ROUTE_TARGETS = ['novel-adapt', 'series-setup', 'mengbao-episode', 'video-reverse', 'image-reverse', 'photo-montage', 'video-plan'] as const
const REASON_MAX = 80

const includes = (text: string, ...words: string[]): boolean => words.some((w) => text.includes(w))

/** 「视频反推」意图措辞单一真源：载体路由信号③与反推分镜初稿触发共用，防两处漂移。 */
export const REVERSE_INTENT_WORDS = ['反推', '类似这个视频', '像这个视频', '照这个视频', '同款视频', '这个视频的风格'] as const

/** 文本是否含反推意图措辞（仅措辞判定；能力/参考前置由调用方把关：载体路由看 vision+内容参考，反推初稿看解析产物存在）。 */
export function wantsReverseIntent(text: string, explicitOnly = false): boolean {
  return explicitOnly ? text.includes(REVERSE_INTENT_WORDS[0]!) : includes(text, ...REVERSE_INTENT_WORDS)
}

/** 反推意图三档：无反推参考/措辞 → none；只要提示词、文案、分镜等文本交付 → prompt_only；明确要做同款成片 → recreate。 */
export type ReverseIntentClass = 'none' | 'prompt_only' | 'recreate'
export interface ReverseIntentRefs {
  hasImageRef?: boolean
  hasVideoContentRef?: boolean
}

// 行为判据而非整句枚举：参考存在 × 反推/文本交付措辞 × 成片动作 × 否定/撤回式组合判别；拿不准一律落不花钱那侧，绝不默默出片。
const PROMPT_DELIVERABLE_RE =
  /(提示词|prompt|描述词|关键词|文案|分镜|脚本|storyboard|画面描述|台词|字幕稿|字幕|srt|口播稿|标题|简介|话题标签|推文)/i
// 泛化的「文字/文本」只在显式索要文本的句式中算文本交付；裸提及不算（避免把「旧文字直达」「生成文本后交付」误拦成纯文本）。
const TEXT_ONLY_MENTION_RE = /(给我|只要|只需|仅要|只给|留给我|只写|只出)[^。！？]{0,6}(文字|文本)|(文字|文本)(就行|即可|就好)/i
// 附带化措辞邻近成片组成件词（文案/标题/字幕等）时只算组成件提及，不当作唯一交付物文本诉求。
const INCIDENTAL_TEXT_WORD_RE =
  /(记得|顺便|再配|一并|同时|别忘了|也要|直接烧|加上|写好|写得)[^。！？]{0,10}(文案|标题|简介|字幕|台词|脚本|分镜)|(文案|标题|简介|字幕|台词|脚本|分镜)[^。！？]{0,6}(记得|顺便|再配|一并|同时|别忘了|也要|直接烧|烧进去|写好|写得)/i
function hasSoleTextDeliverableAsk(raw: string, hasVideoCreate = false): boolean {
  const asksText = PROMPT_DELIVERABLE_RE.test(raw) || TEXT_ONLY_MENTION_RE.test(raw)
  return asksText && !(hasVideoCreate && INCIDENTAL_TEXT_WORD_RE.test(raw))
}
const PROMPT_ONLY_RE =
  /(只要|只需要|仅要|仅需|只出|只给|只做|只交付|只保留|只生成|只写|仅写|仅输出|只输出)[^。！？\n]{0,12}(提示词|文案|分镜|脚本|文本|文字|prompt|字幕稿|字幕|srt|口播稿|标题|简介|话题标签|推文)/i
const NEGATED_VIDEO_RE =
  /(?:不要|不用|别|先别|先不要|不需要|无需|不必|不生成|不做成|不制作|不出片|拒绝)(?![^。！？!?，,\n]{0,8}(?:字幕|配音|配乐|背景音乐|封面|水印|台词|文案))[^。！？!?，,\n]{0,10}(?:做成|生成|制作|拍成|出|来|做)?[^。！？!?，,\n]{0,8}(?:视频|成片|短片|影片|片子|mp4)|(?:不要|不用|别|先别|先不要|不需要|无需|不必|不|拒绝|暂不|暂时别|暂时不要) *出片/i
const DEFERRED_ACTION_RE =
  /(先别|先不要|先不|暂时别|暂时不要|暂不|暂缓|别真的|不要真的|别急着|先缓一缓|先等等|等等再)[^。！？\n]{0,12}(做成|生成|制作|拍成|出片|出图|合成|输出|开始|动手|调用|真的|马上|立刻|做|跑|走|发)/i
const PREVIEW_TEXT_RE =
  /(先给我看|给我看|先让我看|先看|先给|先出|先写|先给我|先要)[^。！？\n]{0,8}(提示词|文案|分镜|脚本|文字|文本|字幕|口播稿|标题|简介|话题标签|推文|prompt)/i
const VIDEO_CREATE_RE =
  /(做成|做出|做个|做一条|做一段|做一支|做条|做段|做支|做|生成|制作|拍成|拍一条|拍条|剪成|剪辑成|合成|拼成|变成|复刻|输出|出片|来一条|来一段|来条|照着做|仿照)[^。！？\n]{0,16}(视频|成片|短片|影片|片子|mp4)/i
const SAME_STYLE_VIDEO_RE = /(做成|做出|做个|做|来|生成|制作|复刻|拍成|拍|照着做)[^。！？\n]{0,6}同款(?!.{0,4}(提示词|文案|分镜|脚本|prompt|图|图片|照片))/i
const NEGATED_OUT_RE = /(?:不要|不用|别|先别|先不要|不需要|无需|不必|不出|不|拒绝|暂不|暂时别|暂时不要) *出片/i
// 参考素材由上下文承担宾语时的成片动作（句内不再出现「视频/成片」名词；须有参考才可达）。
const CONTEXTUAL_VIDEO_CREATE_RE = /(?:做|来|拍|剪|合成|生成|制作)(?:一条|一段|一支|一个|条|段|支)|照着做|仿照|我要拍(?:一条|一段|一支|个)/i

type VideoCreateMode = 'explicit' | 'contextual' | null

/** 成片动作唯一判定：既有 VIDEO_CREATE_RE/SAME_STYLE 真源 + 独立「出片」动作 + 有参考时的上下文成片动作（否定形态不算）。 */
function videoCreateMode(raw: string, hasReference: boolean): VideoCreateMode {
  const stripped = raw.replace(NEGATED_VIDEO_RE, ' ').replace(DEFERRED_ACTION_RE, ' ')
  if (VIDEO_CREATE_RE.test(stripped) || SAME_STYLE_VIDEO_RE.test(stripped) || (raw.includes('出片') && !NEGATED_OUT_RE.test(raw))) return 'explicit'
  if (hasReference && CONTEXTUAL_VIDEO_CREATE_RE.test(stripped)) return 'contextual'
  return null
}
function hasVideoCreateAction(raw: string, hasReference = false): boolean {
  return videoCreateMode(raw, hasReference) !== null
}

/** 反推意图单点分类器：只按行为组合判定（参考类型 + 交付物 + 动作 + 否定/撤回），不在别处另建词表。 */
export function classifyReverseIntent(text: string, refs: ReverseIntentRefs = {}): ReverseIntentClass {
  const raw = typeof text === 'string' ? text.trim() : ''
  const hasReference = refs.hasImageRef === true || refs.hasVideoContentRef === true
  const hasReverseWord = wantsReverseIntent(raw)
  const videoMode = videoCreateMode(raw, hasReference)
  const hasVideoCreate = videoMode !== null
  const hasPromptAsk = hasSoleTextDeliverableAsk(raw, hasVideoCreate)
  const montage = hasReference && wantsPhotoMontage(raw, refs.hasImageRef === true)
  const reverseMention = hasReverseWord || (hasReference && videoMode === 'contextual') || (hasReference && hasPromptAsk && !hasVideoCreate && !montage && !MONTAGE_NEGATION_RE.test(raw) && !DEFERRED_ACTION_RE.test(raw))
  if (!hasReference || !reverseMention) return 'none'
  if (
    PROMPT_ONLY_RE.test(raw) ||
    NEGATED_VIDEO_RE.test(raw) ||
    DEFERRED_ACTION_RE.test(raw) ||
    PREVIEW_TEXT_RE.test(raw)
  ) {
    return 'prompt_only'
  }
  if (hasVideoCreate) return 'recreate'
  return 'prompt_only'
}

/**
 * 纯文本/否定出片诉求判定（与反推分类器同域、独立于参考是否存在）：
 * - 有文本交付诉求且没有明确的成片动作 → 走免费文本交付（不调媒体、不进工具循环）；
 * - 明确否定或暂缓生成视频/相册成片 → 不给生产出口（无文本诉求时按「明确不出片」处理）；
 * - 合法拼片成片（wantsPhotoMontage 已自身排除否定/文本交付）→ none，继续走拼片路由。
 */
export type TextOnlyIntent = 'none' | 'text_only' | 'declined_media'
export function classifyTextOnlyIntent(text: string, refs: ReverseIntentRefs = {}): TextOnlyIntent {
  const raw = typeof text === 'string' ? text.trim() : ''
  if (!raw) return 'none'
  const hasVideoCreate = hasVideoCreateAction(raw, refs.hasImageRef === true || refs.hasVideoContentRef === true)
  const hasTextAsk = hasSoleTextDeliverableAsk(raw, hasVideoCreate)
  const negatedVideo = NEGATED_VIDEO_RE.test(raw)
  const heldOrDeferred =
    DEFERRED_ACTION_RE.test(raw) ||
    PREVIEW_TEXT_RE.test(raw) ||
    MONTAGE_NEGATION_RE.test(raw) ||
    MONTAGE_NEGATED_WORD_RE.test(raw)
  if (wantsPhotoMontage(raw, refs.hasImageRef === true)) return 'none'
  if (heldOrDeferred) return hasTextAsk ? 'text_only' : 'declined_media'
  if (negatedVideo && !hasVideoCreate) return hasTextAsk ? 'text_only' : 'declined_media'
  if (hasTextAsk && !hasVideoCreate) return 'text_only'
  return 'none'
}

/** 本方案是否已从参考视频反推产出（shots 由服务端权威标 source:'reverse'）——反推已完成，不再建议「先去反推」。 */
function reversedFromVideo(plan: CreationPlan | null): boolean {
  return !!plan?.shots.some((s) => s.source === 'reverse')
}

/** 本方案是否已随交付图片反推产物（plan.imageAnalysis 由服务端写入）——同上，避免建议去执行刚完成的事。 */
function reversedFromImage(plan: CreationPlan | null): boolean {
  return (plan?.imageAnalysis?.length ?? 0) > 0
}

/** 是否有「明确长于轻松成片总时长上限」诉求（上限真源 = contract PLAN_DURATION_MAX（放宽上限时自动同步），防误路由上限内请求）。 */
function wantsLongerThanCap(text: string): boolean {
  let maxSec = 0
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s*分钟/g)) maxSec = Math.max(maxSec, Number(m[1]) * 60)
  for (const m of text.matchAll(/(\d+)\s*(?:秒|s)/gi)) maxSec = Math.max(maxSec, Number(m[1]))
  return maxSec > PLAN_DURATION_MAX
}

/** 「整本小说改编」= 小说/原著/网文 + 改编动作 复合判定；片段/梗概/选段/简介类排除（有节选走轻成片即可，不误报）。 */
function wantsNovelAdapt(text: string): boolean {
  if (includes(text, '片段', '梗概', '选段', '简介')) return false
  const isNovel = includes(text, '小说', '原著', '网文')
  const isAdapt = includes(text, '改编', '改写成', '改成短剧', '改成剧本', '改剧本', '转剧本', '转成剧本', '剧本化', '拆章', '切章', '章节切分', '分集剧本', '改成连载')
  return isNovel && isAdapt
}

/** 「混剪/相册片」强词表——无须其他前置；词表取舍：婚宴/年会/拼贴/裸「相册」不入表，防误报。 */
const MONTAGE_INTENT_WORDS = ['混剪', '电子相册', '纪念相册', '音乐相册', '相册视频', '相册短片', '照片拼', '拼照片', '照片配乐', '照片配音乐'] as const
/** 弱词句式 + 双前置（须已采纳图片参考 + 文本含图/照片/素材：防「把这段文案做成视频」误报）。动词表含「剪成/剪辑成/混剪成」（用户常以「把这些图剪辑成一个视频」表达拼片诉求，旧表漏判）。 */
const MONTAGE_WEAK_RE = /(合成|拼成|做成|变成|剪成|剪辑成|混剪成|合到|拼到).{0,4}(视频|短片|成片)/
const MONTAGE_NEGATION_RE =
  /(别|不要|不用|先别|先不要|暂时别|暂时不要|暂不|先不|不需要|无需|不必|不想|不打算|拒绝)(?![^。！？!?，,\n]{0,8}(?:字幕|配音|配乐|背景音乐|封面|水印|台词|文案))[^。！？!?，,\n]{0,12}(做成|做|合成|拼成|变成|剪成|剪辑成|混剪成|合到|拼到|出片|生成|制作|拍成)[^。！？!?，,\n]{0,10}(视频|短片|成片|相册|混剪|拼片|片子|mp4)/i
const MONTAGE_NEGATED_WORD_RE =
  /(别|不要|不用|先别|先不要|暂时别|暂时不要|不需要|无需|不想|拒绝)[^。！？\n]{0,8}(混剪|电子相册|纪念相册|音乐相册|相册视频|相册短片|照片拼|拼照片|照片配乐|照片配音乐)/i
const MONTAGE_TEXT_ONLY_RE =
  /(只要|只需要|仅要|仅需|只写|只出|只给|只做|只交付|只保留|只生成|仅输出|只输出)[^。！？\n]{0,6}(文案|文字|文本|口播稿|字幕|分镜|脚本|提示词|prompt|标题|简介|话题标签|推文)/i
const MONTAGE_TEXT_ONLY_TAIL_RE = /(给我|留给我)[^。！？\n]{0,4}(文字|文本|文案)|(文字|文本|文案)(就行|即可|就好)/i

/** 拼片意图单点判定：先排除否定/暂缓/只要文本，再匹配强词或「图片参考 + 图类词 + 合成句式」。 */
export function wantsPhotoMontage(text: string, hasImageRef: boolean): boolean {
  if (
    MONTAGE_NEGATION_RE.test(text) ||
    MONTAGE_NEGATED_WORD_RE.test(text) ||
    MONTAGE_TEXT_ONLY_RE.test(text) ||
    MONTAGE_TEXT_ONLY_TAIL_RE.test(text) ||
    DEFERRED_ACTION_RE.test(text) ||
    PREVIEW_TEXT_RE.test(text)
  ) {
    return false
  }
  if (includes(text, ...MONTAGE_INTENT_WORDS)) return true
  return hasImageRef && includes(text, '图', '照片', '素材') && MONTAGE_WEAK_RE.test(text)
}

/**
 * 信号判定表（自上而下优先，取首个命中）。每条附**人话理由**，命中不了返回 null。
 * 纯文本/参考/能力谓词，无副作用——可被 probe-m57 逐信号与反例断言。
 */
function detect(input: RouteSignalInput): { target: string; reason: string } | null {
  const t = input.userText
  // 1 整本小说改编（置顶于连载）：小说/原著/网文 + 改编动作 → 专业改编链（切章节→事件图谱→分集规划→逐集剧本，next 即连载立项）
  if (wantsNovelAdapt(t)) {
    return { target: 'novel-adapt', reason: '你做的是小说改编：专业链按章节切分→事件图谱→分集规划→逐集剧本，再接力连载立项；轻成片只产单条短片。' }
  }
  // 2 连载意图：多集 / 季 / 续集 / 分集 / 第 N 集 → 立项为连载系列（→ series-setup 连载立项）
  if (includes(t, '连载', '多集', '续集', '分集', '新一季', '第二季') || /第\s*[0-9一二三四五六七八九十百]+\s*(?:集|季)/.test(t)) {
    return { target: 'series-setup', reason: '你要的是多集连载，轻松成片只产单条短片；立项为连载系列可建立角色档案与分集地图，再逐集出片' }
  }
  // 3 多角色短剧质感：定妆 / 形象一致 / 逐句配音 / BGM 对手戏 → 专业单集成片（→ mengbao-episode 专业单集）
  if (includes(t, '对手戏', '定妆', '形象一致', '角色一致', '逐句配音', '背景音乐', 'BGM', '多角色短剧')) {
    return { target: 'mengbao-episode', reason: '多角色短剧质感（定妆照、逐句配音、背景音乐）是专业链能力，升级专业单集成片即可点亮' }
  }
  // 4 视频反推：已采纳内容解析参考 + vision 可用 + 明确要做同款成片 → 反推分镜（→ video-reverse）
  // 只反推提示词/文案/分镜（prompt_only）由对话内直接交付，不发反推升级提醒；本次方案已按参考视频反推时同样不重复建议。
  const reverseIntentClass = classifyReverseIntent(t, { hasImageRef: input.hasImageRef === true, hasVideoContentRef: input.hasVideoContentRef })
  const explicitReverseAsk = wantsReverseIntent(t, true)
  if (input.hasVideoContentRef && input.hasVision && explicitReverseAsk && reverseIntentClass === 'recreate' && !reversedFromVideo(input.plan)) {
    return { target: 'video-reverse', reason: '你上传了参考视频并想要同款成片，先反推分镜与脚本再产出，比单条轻成片更贴近原作' }
  }
  // 5 图片反推：已采纳图片参考 + vision 可用 + 明确要做同款成片 → 专业图片反推链（prompt_only 由对话内直接交付，不产路线建议）
  if (input.hasImageRef && input.hasVision && explicitReverseAsk && reverseIntentClass === 'recreate' && !reversedFromImage(input.plan)) {
    return { target: 'image-reverse', reason: '你上传了参考图并想做成同款成片，专业图片反推链可逐图产出可投产提示词与发布文案包，比单条轻成片更完整' }
  }
  // 6 现成素材拼片：强混剪词或「图片参考 + 图类词 + 合成句式」弱词 → 专业混剪链（以原素材为画面，不重新生成）；先于超时长——「3 分钟相册」不得误路由 video-plan
  if (wantsPhotoMontage(t, input.hasImageRef === true)) {
    return { target: 'photo-montage', reason: '你要把现成照片/片段直接拼成成片：专业混剪链以原素材为画面（缓推/拼贴/BGM/字卡），不重新生成画面。' }
  }
  // 7 超总时长上限单条：明确要更长成片 → 专业策划链承载（阈值随 PLAN_DURATION_MAX 同步，而非为它再放宽）
  if (wantsLongerThanCap(t)) {
    return { target: 'video-plan', reason: `这条超过轻松成片 ${PLAN_DURATION_MAX} 秒上限，专业策划链能承载更完整的节奏分段与分镜` }
  }
  return null
}

/** 路由目标白名单真源：∈ ROUTE_TARGETS 且模板存在且非轻松创作批准链；返回其中文显示名，否则 null。 */
function routableLabel(target: string): string | null {
  if (!(ROUTE_TARGETS as readonly string[]).includes(target)) return null
  if (isCreationTemplate(target)) return null
  return listTemplates().find((m) => m.key === target)?.name ?? null
}

/**
 * 建议归一（防御式，即使 detect 只产合法目标也复用）：
 * - target 越界 / 模板已删 / 落在批准链 → 丢弃（不 noise、不静默保留非法建议）
 * - label 恒按模板真源回填；reason 非空且截断 ≤80 字，否则丢弃
 */
export function sanitizeRouteHint(raw: { target: string; reason: string } | null | undefined): RouteHint | null {
  if (!raw) return null
  const label = routableLabel(raw.target)
  const reason = typeof raw.reason === 'string' ? raw.reason.trim().slice(0, REASON_MAX) : ''
  if (!label || !reason) return null
  return { target: raw.target, label, reason }
}

/** 路由入口：确定性信号检测 → sanitize 白名单收口。命中不了返回 null。 */
export function deriveRouteHint(input: RouteSignalInput): RouteHint | null {
  return sanitizeRouteHint(detect(input))
}
