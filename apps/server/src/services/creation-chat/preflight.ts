import { z } from 'zod'
import { effectiveImageRefCap, getImageAdapter, resolveEndpoint, resolveImageModelCaps, type ResolvedEndpoint } from '../../adapters/provider'
import { getVideoAdapter } from '../../adapters/video'
import { canonicalizeResolution, mapResolution, parseVendorPixelSize, RESOLUTION_DOMAIN_HINT, resolveVideoCaps, resolveVideoResolutionConsumption, type CapsResolution, type VideoModelCaps, type VideoResolutionConsumption } from '../../adapters/video-capabilities'
import { loadTemplate } from '../../pipeline/loader'
import { resolveFfmpeg, resolveFfprobe } from '../ffmpeg'
import { defaultImageSize } from '@agencys/ai-provider-kit'
import { defaultTtsModel, resolveTtsVoice } from '../tts'
import { checkBudget } from '../budget'
import { resolveBrandConfig } from '../brand-config'
import { resolveUnitPrice, type UsageKind, type UsageUnit } from '../usage'
import { CreationError, resolutionTierSchema, type CreationPlan, type CreationRef } from './contract'
import { hashJson } from '../../hash'
import type { CreationRecipe, EndpointSnapshot } from './recipe'
import { snapshotStrictAsr } from '../strict-asr'
import { resolveDialogueAsrPolicy } from '../dialogue-asr-policy'
import { assertDialogueCapacity, dialogueAudioOptions } from './dialogue'
import { countBgmCandidates } from '../smart-bgm'

/** 声明绑定精确模型；仅记录经供应商文档/实测核实的能力，不按名称推测。档位按等价写法归一后入库。
 *  resolution 可缺省：只认像素尺寸或请求体不读该字段的通道没有档位可声明，写一个档位反而是记假账。 */
export const videoCapabilitiesSchema = z.object({
  model: z.string().min(1), verified: z.literal(true),
  modes: z.array(z.enum(['i2v', 't2v'])).min(1),
  durations: z.array(z.number().int().min(1).max(30)).min(1).max(30),
  aspectRatios: z.array(z.enum(['9:16', '16:9', '1:1'])).min(1),
  resolution: resolutionTierSchema.optional(),
}).strict()
type DeclaredCaps = z.infer<typeof videoCapabilitiesSchema>

/** 生效档位集：不按档位消费的端点（只认像素尺寸或压根不读该字段）没有档位可给，故可为 null */
export type EffectiveVideoCaps = Omit<DeclaredCaps, 'resolution'> & { resolution: CapsResolution | null }

export type VideoCapabilityResolution =
  | { kind: 'declared'; caps: EffectiveVideoCaps; issue: CreationError | null; modelCaps: VideoModelCaps; resolutionConsumption: VideoResolutionConsumption }
  | { kind: 'endorsed'; caps: EffectiveVideoCaps; endorsed: VideoModelCaps; modelCaps: VideoModelCaps; resolutionConsumption: VideoResolutionConsumption }
  | { kind: 'unverified'; error: CreationError; modelCaps: null; resolutionConsumption: VideoResolutionConsumption }

function modelCapsOfDeclared(caps: EffectiveVideoCaps): VideoModelCaps {
  const durations = [...new Set(caps.durations)].sort((a, b) => a - b)
  return {
    modes: caps.modes,
    durations,
    aspectRatios: caps.aspectRatios,
    resolutions: caps.resolution ? [caps.resolution] : [],
    defaultDuration: durations.find((d) => d >= 5) ?? durations[durations.length - 1] ?? 5,
    defaultResolution: caps.resolution,
  }
}

/**
 * 视频实例当前生效的单镜能力唯一读侧真源（预检与规划钳制共用，零副作用）：
 * - 实例显式声明的 creationCapabilities 且 model 精确匹配 → 命中声明；
 * - 有效声明须落在平台背书表内（否则附带可行动的配置拒绝 issue，供预检原样抛出）；
 * - 无有效声明回落平台背书表；两者皆无判为未核实（附原 capabilities_unverified 拒绝）。
 * 规划钳制按 modelCaps 判断方案可满足性，预检按 issue 拒绝越界配置。
 */
export function resolveVideoInstanceCapabilities(
  providerKey: string,
  model: string,
  extra: Record<string, unknown>,
): VideoCapabilityResolution {
  const declared = resolveVideoCaps(providerKey, model)
  const resolutionConsumption = resolveVideoResolutionConsumption(providerKey)
  const stored = videoCapabilitiesSchema.safeParse(extra.creationCapabilities)
  if (stored.success && stored.data.model === model) {
    const raw = stored.data
    let issue: CreationError | null = null
    if (declared) {
      if (raw.durations.some((d) => !declared.durations.includes(d))) {
        issue = new CreationError('duration_unsupported', `声明时长超出「${providerKey} / ${model}」适配器支持档位（${declared.durations.join('/')} 秒），请校正能力声明`, 422)
      } else if (declared.resolutions.length && raw.resolution && !declared.resolutions.includes(raw.resolution)) {
        // 背书表无档位 = 这家不按档位消费（只认像素尺寸或压根不读该字段）；此时空集不得把任何声明判成越界
        issue = new CreationError('capabilities_unverified', `声明分辨率超出适配器支持档位（${declared.resolutions.join('/')}），请校正`, 422)
      }
    } else if (providerKey === 'siliconflow_video' && raw.durations.length !== 1) {
      issue = new CreationError('duration_unsupported', '当前硅基流动适配器不下发 duration，仅允许声明一个经核实的固定产出时长', 422)
    }
    // 生效档顺序：实例声明档 → 背书表默认档 → null（无档可记）。非档位通道一律 null——
    // 记一个不会下发的档位，会让资产溯源上的画质与实际产物各说各话。
    const effectiveTier: CapsResolution | null =
      resolutionConsumption === 'tier' ? (raw.resolution ?? declared?.defaultResolution ?? null) : null
    // 缺档只在「这条通道确实按档位消费」时才是缺口：既不猜一个档填上，也不让像素通道为凑字段记假档
    if (!issue && resolutionConsumption === 'tier' && !effectiveTier) {
      issue = new CreationError('capabilities_unverified', `该通道按画质档位消费，但能力声明未给 resolution（可选档：${RESOLUTION_DOMAIN_HINT}），请补齐声明或改用已背书模型`, 422)
    }
    const caps: EffectiveVideoCaps = { ...raw, resolution: effectiveTier }
    return { kind: 'declared', caps, issue, modelCaps: modelCapsOfDeclared(caps), resolutionConsumption }
  }
  if (declared) {
    return {
      kind: 'endorsed',
      caps: { model, verified: true, modes: declared.modes, durations: declared.durations, aspectRatios: declared.aspectRatios, resolution: declared.defaultResolution },
      endorsed: declared,
      modelCaps: declared,
      resolutionConsumption,
    }
  }
  return {
    kind: 'unverified',
    error: new CreationError('capabilities_unverified', `视频模型能力待核实：该模型暂无平台背书档位，可在该视频实例「高级 · 其他透传参数」JSON 的 creationCapabilities 中声明精确 model、verified、modes、durations、aspectRatios${resolutionConsumption === 'tier' ? `和 resolution（可选档：${RESOLUTION_DOMAIN_HINT}）` : '（该通道不按档位消费画质，无需声明 resolution）'}，或更换已支持模型`, 422),
    modelCaps: null,
    resolutionConsumption,
  }
}
/**
 * 实例能力声明的写侧闸门（保存 api-configs 时调用，零副作用）。
 * 读侧一直按这份声明工作，但写侧过去一律放行：越界时长、绑错型号、给像素通道记一个不下发的档位，
 * 都要等用户起 run 才在预检里炸——那时规划请求可能已经计费，而「声明 model 与实例不符」更是
 * 连炸都不炸（读侧静默回落背书表），配置等于白填。这里复用同一个能力解析出口，不另抄判定规则。
 * 返回 errors 列表（空 = 可保存）；未声明（缺键 / null）合法，语义就是「回落平台背书表」。
 */
export function videoCapsDeclarationIssues(providerKey: string, model: string | null | undefined, raw: unknown): string[] {
  if (raw === undefined || raw === null) return []
  const parsed = videoCapabilitiesSchema.safeParse(raw)
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `${i.path.join('.') || '声明'}: ${i.message}`).join('；')
    return [`能力声明结构非法（${detail}）`]
  }
  const current = typeof model === 'string' ? model.trim() : ''
  if (!current) return ['实例未填模型，能力声明按「声明 model == 实例 model」才生效——先补模型，或删掉这条声明（留着等于没填）']
  if (parsed.data.model !== current) {
    return [`能力声明绑定模型「${parsed.data.model}」与实例模型「${current}」不一致：读侧会当作未声明静默回落背书表，请改成同名或删掉声明`]
  }
  const errors: string[] = []
  const resolutionConsumption = resolveVideoResolutionConsumption(providerKey)
  const resolved = resolveVideoInstanceCapabilities(providerKey, current, { creationCapabilities: raw })
  if (resolved.kind !== 'declared') return ['能力声明对本实例不生效（读侧判为未核实），请核对供应商键与模型是否对应']
  if (resolved.issue) errors.push(resolved.issue.message)
  // 档位记在不按档位消费的通道上，读侧会把它清成 null：与其让账上留一条不下发的档位，不如保存时就说明
  if (resolutionConsumption !== 'tier' && parsed.data.resolution) {
    errors.push(`「${providerKey}」通道${resolutionConsumption === 'wh' ? '按像素尺寸（WxH）下发画质' : '请求体不读分辨率字段'}，声明的画质档位不会下发（读侧一律置空），请删掉 resolution`)
  }
  return errors
}
export type PreparedRecipe = Omit<CreationRecipe, 'sessionId' | 'sources'>
export interface CreationPreflight {
  ready: boolean
  issues: Array<{ code: string; message: string }>
  execution: PreparedRecipe | null
  estimate: { knownCost: number; unpriced: string[]; imageCount: number; videoSeconds: number; voiceChars: number; refCount: number; videoAnalysisCount: number; asrSeconds?: number }
  planningModel: { provider: string; model: string } | null
  /** 确认卡画质候选：仅 dynamic 且该端点按档位消费画质时非 null（像素端点与忽略档位的端点一律 null）。
   *  只在 pf 顶层透出（planHash = hashJson({plan, execution}) 仅含 execution）：顶层加法不改任何现存会话哈希。
   *  档位越界不猜：无真源表且无显式声明 → null（无可选，维持现状）。
   *  choices 与 default 同为 canonical 档形（小写），不是供应商线上字面量。 */
  resolutionOptions: { choices: CapsResolution[]; default: CapsResolution } | null
  /** 品牌叠加摘要（仅确认卡信息透出）：available = 平台/项目已配任一叠加（水印/片头/片尾/字幕）。
   *  与 resolutionOptions 同一先例：只在 pf 顶层透出，不进 execution → 不改 planHash；未配品牌 available=false。 */
  brandSummary: { available: boolean; watermark: boolean; intro: boolean; outro: boolean; subtitle: boolean } | null
  /** 对白执行路线（仅信息透出，仿 resolutionOptions 顶层加法先例：不进 execution → 不改 planHash）：
   *  strict = 严格 ASR 路线（执行链仍冻结）；estimated = 免核验原生出声 + 估算字幕；null = 非对白。 */
  dialogueMode: 'strict' | 'estimated' | null
  /** 配乐摘要（仅确认卡信息透出，仿 resolutionOptions 顶层加法先例：不进 execution → 不改 planHash）。
   *  plan.music 缺省（存量方案）时为 null，不打扰；choices 恒为三档全集（改档是用户权利）。 */
  musicPreview: {
    mode: 'library' | 'generated' | 'off'
    library: { count: number; unlicensed: number }
    generated: { available: boolean; provider: string | null; model: string | null; unitPrice: number | null } | null
    choices: Array<'library' | 'generated' | 'off'>
  } | null
}

export async function requiredEndpoint(service: 'image' | 'video' | 'audio' | 'llm'): Promise<ResolvedEndpoint> {
  try {
    const ep = await resolveEndpoint(service === 'llm' ? 'chat' : service)
    if (!ep.model?.trim()) throw new Error('model')
    return ep
  } catch {
    throw new CreationError('missing_' + service, `请在 AI 配置中启用 ${service} 实例，并填写模型、端点和密钥`, 422)
  }
}

async function snapshot(ep: ResolvedEndpoint, kind: UsageKind, unit: UsageUnit): Promise<EndpointSnapshot> {
  const unitPrice = await resolveUnitPrice({ configId: ep.configId, provider: ep.providerKey, model: ep.model, kind, unit })
  return { configId: ep.configId, configHash: ep.configHash, provider: ep.providerKey, model: ep.model!, unitPrice: unitPrice !== null && unitPrice >= 0 ? unitPrice : null }
}

export async function preflightPlan(projectId: number, plan: CreationPlan): Promise<CreationPreflight> {
  const dialogue = plan.performance === 'dialogue'
  // 路 B 入口：仅当用户显式关闭「人物对白严格 ASR 核验」（全局/项目三层解析）时，对白改走
  // 免核验路线（原生出声 + 估算字幕，不取 ASR 快照、零 ASR 计费）；默认 ON 逐字维持现状 strict 路线。
  // 硬闸不放宽：下方 dialogueAudioOptions 仍要求命中原生对白背书型号，未命中照常 422 可行动拒绝。
  const estimatedDialogue = dialogue && (await resolveDialogueAsrPolicy(projectId)).strict === false
  const result: CreationPreflight = {
    ready: false, issues: [], execution: null, planningModel: null, resolutionOptions: null, brandSummary: null, musicPreview: null, dialogueMode: dialogue ? (estimatedDialogue ? 'estimated' : 'strict') : null,
    estimate: { knownCost: 0, unpriced: [], imageCount: 0, videoSeconds: 0, voiceChars: dialogue ? 0 : plan.lines.reduce((n, l) => n + l.text.length, 0), refCount: plan.refs.length, videoAnalysisCount: plan.refs.filter((r) => r.role === 'content').length, ...(dialogue && !estimatedDialogue ? { asrSeconds: 0 } : {}) },
  }
  try {
    if (dialogue) assertDialogueCapacity(plan)
    const llm = await requiredEndpoint('llm')
    result.planningModel = { provider: llm.providerKey, model: llm.model! }
    if (!resolveFfmpeg() || !resolveFfprobe()) throw new CreationError('missing_ffmpeg', '请安装可用的 ffmpeg 和 ffprobe 后重新预检', 422)
    const audio = dialogue ? null : await requiredEndpoint('audio')
    const audioModel = audio ? audio.model || (await defaultTtsModel(audio.providerKey)) : undefined
    const asr = dialogue && !estimatedDialogue ? await snapshotStrictAsr() : undefined
    const configured = typeof audio?.extra.voice === 'string' ? audio.extra.voice.trim() : ''
    // 音色 Tier A 收敛：未配置时按供应商真源默认兜底（不再强制用户手填裸 JSON）；
    // 兜底升级为逐模型：命中 profile 用模型级默认（如 qwen-audio→longanhuan_v3.6、CosyVoice2→alex），未命中回落 provider 级；
    // 克隆音色（clone:）仍拒（轻松创作不用克隆声音，既定红线）；两层均无安全默认（如 elevenlabs 未核实集）仍须显式配置（不猜）。
    if (configured.startsWith('clone:')) throw new CreationError('missing_voice', '轻松创作不使用克隆声音；请在语音实例选择现成音色', 422)
    const resolvedVoice = audio ? resolveTtsVoice(audio.providerKey, audioModel, configured) : { voice: undefined, issue: null }
    const voice = resolvedVoice.voice
    // issue 先判：退场型号的解析结论是「无默认 + 已停服务」，泛化缺声文案会淹没「换型号」这一唯一出路；
    // 跨协议音色（如 qwen-audio 配了 qwen3 的 Cherry）在供应商侧只会得到 400：付费提交前拦截并给出改正路径
    if (!dialogue && resolvedVoice.issue) throw new CreationError('voice_incompatible', resolvedVoice.issue, 422)
    if (!dialogue && !voice) throw new CreationError('missing_voice', '该语音供应商无通用默认音色（需「模型:音色」格式），请在语音实例的「音色」中显式填写', 422)
    const execution: PreparedRecipe = {
      plan, endpoints: audio ? { audio: await snapshot(audio, 'tts', 'char') } : {},
      videoMode: 'none', requestDurations: {}, ...(dialogue ? {} : { voice }), imageSize: '1024x1024', resolution: null,
      templateHash: hashJson(loadTemplate(dialogue ? 'easy-dialogue' : 'easy-video')),
      ...(asr ? { asr } : {}),
      ...(estimatedDialogue ? { estimatedDialogue: true as const } : {}),
      // 参考素材随方案进入执行快照（进 planHash → 确认即执行）；缺失项不编造，仅按现有能力核验
      refs: plan.refs as CreationRef[],
    }
    if (plan.mode === 'dynamic') {
      const video = await requiredEndpoint('video')
      if (dialogue) dialogueAudioOptions(video.providerKey, video.model!)
      const capability = resolveVideoInstanceCapabilities(video.providerKey, video.model ?? '', video.extra)
      if (capability.kind === 'unverified') throw capability.error
      if (capability.kind === 'declared' && capability.issue) throw capability.issue
      const c = capability.caps
      if (!c.aspectRatios.includes(plan.aspectRatio)) throw new CreationError('aspect_unsupported', '已核实的视频模型不支持本方案画幅，请修改方案', 422)
      const adapter = getVideoAdapter(video.providerKey)
      execution.videoMode = c.modes.includes('i2v') && adapter.firstFrame === 'base64' ? 'i2v' : c.modes.includes('t2v') ? 't2v' : 'none'
      if (execution.videoMode === 'none') throw new CreationError('first_frame_unsupported', '当前适配器无法严格传递首帧，且模型未声明文生视频能力', 422)
      if (video.providerKey === 'siliconflow_video' && execution.videoMode === 'i2v' && !/i2v/i.test(video.model!)) throw new CreationError('first_frame_unsupported', '当前硅基流动适配器要求明确的 I2V 模型', 422)
      // 首帧参考不可用即停机：能力不支持图生视频首帧时，绝不静默降级为文生
      if (execution.videoMode !== 'i2v' && plan.refs.some((r) => r.role === 'first_frame')) throw new CreationError('first_frame_unsupported', '方案含首帧参考但当前能力不支持图生视频首帧，请改用图文模式或更换支持 i2v 的实例', 422)
      // 只有按档位消费的端点才有档位可登记：像素端点（只认 WxH）与请求体不读该字段的端点一律记 null，
      // 免得账上写着 720p、产物却由工作流或模型默认决定——实发档由真源表归一，与适配器 normalize 同源。
      execution.resolution = capability.resolutionConsumption === 'tier' && c.resolution
        ? (mapResolution(video.providerKey, c.resolution, video.model) || c.resolution)
        : null
      // 画质候选 = 能力出口的档位集（背书态给全档，实例显式声明态只给所声明那一档，越界已在上方 422）。
      // default 取实发档的 canonical 形态，与 choices 同形，界面「模型默认」标注才可能对上。
      const tiers = capability.modelCaps.resolutions
      const defaultTier = canonicalizeResolution(execution.resolution)
      result.resolutionOptions = capability.resolutionConsumption === 'tier' && defaultTier
        ? { choices: [...tiers], default: defaultTier }
        : null
      const durations = [...c.durations].sort((a, b) => a - b)
      for (const shot of plan.shots) {
        const duration = durations.find((n) => n >= shot.duration)
        if (!duration) throw new CreationError('duration_unsupported', `镜头 ${shot.id} 超过已核实时长，请修改分镜`, 422)
        execution.requestDurations[shot.id] = duration
        result.estimate.videoSeconds += duration
      }
      execution.endpoints.video = await snapshot(video, 'video', 'second')
    }
    if (plan.mode === 'slideshow' || execution.videoMode === 'i2v') {
      const image = await requiredEndpoint('image')
      const adapter = getImageAdapter(image.providerKey)
      // 能力 = 传输层上限 × 型号级目录事实（unknown 按通道尝试，只有已证伪/无通道才停机）
      const imageModelCaps = image.model ? resolveImageModelCaps(image.model, image.baseUrl) : null
      const imageRefCap = effectiveImageRefCap(adapter.referenceImages, imageModelCaps)
      const perShotRefLimit = Math.min(6, imageModelCaps?.maxRefs ?? 6)
      if (dialogue && plan.shots.some((s) => {
        const count = plan.refs.filter((r) => r.kind === 'image' && ['style', 'subject', 'first_frame'].includes(r.role) && (!r.shotId || r.shotId === s.id)).length
        return count > perShotRefLimit || (count > 0 && imageRefCap === 'none')
      })) throw new CreationError('ref_image_unsupported', `批准参考图无法完整注入首帧，请减少每镜参考到 ${perShotRefLimit} 张以内或配置支持参考图的实例`, 422)
      execution.endpoints.image = await snapshot(image, 'image', 'image')
      // 尺寸合法性扩展官方档位形态 [1-4]K（万相 2.7 系）；未配置/非法时兜底改逐模型默认（qwen-image-max/plus 仅固定 5 档，1024x1024 对其非法）
      const rawSize = typeof image.extra.size === 'string' ? image.extra.size.trim() : ''
      // 乘号写法（`1024*1024`）只在这条读供应商配置的路径上容错，原样保留入库值；方言判定共用接入层出口
      execution.imageSize = parseVendorPixelSize(rawSize) !== null || /^[1-4]K$/i.test(rawSize)
        ? rawSize
        : defaultImageSize(image.providerKey, image.model)
      result.estimate.imageCount = plan.shots.length
    }
    // 图片主体/风格参考需图像端点消费（无图像端点时无法注入参考图 → 停机，不静默忽略）
    if (!execution.endpoints.image && plan.refs.some((r) => r.kind === 'image' && r.role !== 'first_frame')) {
      throw new CreationError('ref_image_unsupported', '方案含图片参考（主体/风格）但未解析到可用图像实例，请检查 AI 配置', 422)
    }
    // 配乐档位闸门：库内档要求真有候选（空库必须显式给三条出路，绝不静默按无 BGM 继续）；
    // 生乐档要求已解析音乐实例并钉快照（进 planHash → 实例/价格变化即作废旧确认）。
    // plan.music 缺省（存量方案）不进任何分支：逐字节现状。
    if (plan.music === 'library') {
      const lib = await countBgmCandidates(projectId)
      if (lib.total === 0) throw new CreationError('bgm_library_empty', '当前没有可用背景音乐：曲库为空。可在对话里挂一段音频作为参考、改用 AI 生成配乐，或选择不配乐', 422)
    }
    if (plan.music === 'generated') {
      let musicEp
      try {
        musicEp = await resolveEndpoint('music')
        if (!musicEp.model?.trim()) throw new Error('model')
      } catch {
        throw new CreationError('missing_music', '请在 AI 配置启用音乐实例，或改用库内配乐 / 不配乐', 422)
      }
      execution.endpoints.music = await snapshot(musicEp, 'music', 'second')
    }
    for (const [key, qty] of [['audio', result.estimate.voiceChars], ['image', result.estimate.imageCount], ['video', result.estimate.videoSeconds], ['music', plan.duration]] as const) {
      const ep = execution.endpoints[key]
      if (!ep) continue
      if (ep.unitPrice === null) result.estimate.unpriced.push(`${ep.provider} / ${ep.model}（${key}）`)
      else result.estimate.knownCost += qty * ep.unitPrice
    }
    if (asr) {
      result.estimate.asrSeconds = result.estimate.videoSeconds
      if (asr.unitPrice === null) result.estimate.unpriced.push(`${asr.provider} / ${asr.model}（ASR）`)
      else result.estimate.knownCost += result.estimate.asrSeconds * asr.unitPrice
    }
    result.estimate.knownCost = Math.round(result.estimate.knownCost * 1e6) / 1e6
    // 视频内容解析 = 多模态 token + ASR，离线不可定价 → 显式列入未计价（不按零元），确认时须接受
    if (result.estimate.videoAnalysisCount > 0) result.estimate.unpriced.push(`参考视频解析 × ${result.estimate.videoAnalysisCount}（多模态 + 语音转写，价格依供应商）`)
    result.execution = execution
    const budget = await checkBudget({ projectId, estimatedCost: result.estimate.knownCost })
    if (budget) result.issues.push(budget)
    result.ready = result.issues.length === 0
  } catch (error) {
    result.issues.push(error instanceof CreationError ? { code: error.code, message: error.message } : { code: 'preflight_failed', message: '模板或供应商参数不可用，请检查 AI 配置后重新预检' })
  }
  // 品牌叠加摘要：仅取平台+项目两层合并真值（run 层传 null）；resolveBrandConfig 全链宽容降级（无配→{}）。
  // 信息性透出：解析异常不左摇预检结论（不 push issues），保持 brandSummary=null。
  try {
    const b = await resolveBrandConfig(projectId, null)
    result.brandSummary = {
      available: !!(b.watermark || b.intro || b.outro || b.subtitle),
      watermark: !!b.watermark, intro: !!b.intro, outro: !!b.outro, subtitle: !!b.subtitle,
    }
  } catch { /* brandSummary 仅信息透出，失败不影响预检 */ }
  // 配乐摘要：try 之外计算（仿 brandSummary），统计/解析失败降级为 null，不左摇预检结论。
  if (plan.music) {
    try {
      const lib = await countBgmCandidates(projectId)
      let generated: NonNullable<CreationPreflight['musicPreview']>['generated'] = null
      // 生乐可用性 = 音乐端点真的可用：已钉住（本方案预检走到音乐闸门）用批准快照；
      // 未钉住（别的闸门先失败、执行快照整体未产出）独立解析当前实例，否则确认卡会把别的缺口误报成「没配音乐」。
      const pin = result.execution?.endpoints.music
      if (pin) generated = { available: true, provider: pin.provider, model: pin.model, unitPrice: pin.unitPrice }
      else {
        try {
          const ep = await resolveEndpoint('music')
          const price = ep.model ? await resolveUnitPrice({ configId: ep.configId, provider: ep.providerKey, model: ep.model, kind: 'music', unit: 'second' }) : null
          generated = { available: !!ep.model?.trim(), provider: ep.providerKey, model: ep.model ?? null, unitPrice: price !== null && price >= 0 ? price : null }
        } catch {
          generated = { available: false, provider: null, model: null, unitPrice: null }
        }
      }
      result.musicPreview = { mode: plan.music, library: { count: lib.total, unlicensed: lib.unlicensed }, generated, choices: ['library', 'generated', 'off'] }
    } catch { /* 配乐摘要仅信息透出，失败不影响预检结论 */ }
  }
  return result
}
