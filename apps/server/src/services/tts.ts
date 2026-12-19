import { eq } from 'drizzle-orm'
import { resolveEndpoint, type EndpointPin } from '../adapters/provider'
import { audioBlockedText, pickDubbingInstance } from '../adapters/audio-select'
import {
  gatewayVoiceConfigIssue,
  gatewayVoiceDefault,
  gatewayVoiceProfile,
  isOpenAiVoiceModel,
} from '../adapters/gateway-voice-catalog'
import { db } from '../db'
import { apiProviders, projects } from '../db/schema'
import { synthAliyunQwenSpeech, synthGeminiSpeech, synthMiniMaxSpeech, synthVolcengineSpeech, resolveTtsVoice as kitResolveTtsVoice, parseEmotionDecl, defaultEmotionDecl, type ResolvedEndpoint } from '@agencys/ai-provider-kit'

/**
 * 音色解析（宿主覆写 kit 同名函数，网关目录真源见 adapters/gateway-voice-catalog）：
 * kit 2.x 删除了 OpenAI 兼容网关的逐型号目录后，openai_audio 下任何型号都拿到 provider 级
 * alloy——非 OpenAI 音色体系（CosyVoice2/qwen 系）因此静默收到必然 400 的令牌。本覆写按型号命中
 * 宿主目录：显式值永远优先（目录不符时给响亮 issue 而非替换）；未配置时取模型级目录默认，
 * 网关 text 型与未知型号一律返回空——「无可用默认」交由预检报 missing_voice，不补 alloy。
 */
export function resolveTtsVoice(
  providerKey: string,
  model: string | undefined,
  configured: string | undefined,
): { voice: string | undefined; issue: string | null } {
  const m = (model ?? '').trim()
  const v = (configured ?? '').trim()
  if (v) {
    // 已配置值永远优先（不替换）；clone: 引用不经端点枚举语义（执行链克隆档换真实 voiceId），目录兼容性不判
    const issue = v.startsWith('clone:') || !m ? null : gatewayVoiceConfigIssue(m, v)
    // 目录未命中的形态（如百炼无斜杠 qwen-audio 裸名）回落 kit 已核实族闸判定（只认 qwen3-tts
    // 跨族令牌、目录外自定义音色不猜）——宿主早返回不得吞掉该 issue，否则跨族假默认从执行链复现
    return { voice: v, issue: issue ?? (m ? kitResolveTtsVoice(providerKey, m, v).issue : null) }
  }
  const profile = m ? gatewayVoiceProfile(m) : null
  if (profile) {
    // 命中退场名单：未配置也带响亮 issue（预检据此报「已停服务」而非泛化缺声，无确认通道）
    if (profile.retirement) return { voice: undefined, issue: profile.help }
    // 命中网关目录即以模型级事实为准：有核实默认用默认；text 型无默认 → 空（不回落 provider 级）
    const d = gatewayVoiceDefault(m)
    return { voice: d ?? undefined, issue: null }
  }
  if (providerKey === 'openai_audio' && m && !isOpenAiVoiceModel(m)) {
    // 带命名空间等明显非 OpenAI 体系、又不在核实目录内的型号，以及 OpenAI 键下的未知用途：
    // 不能当 OpenAI 音色体系补 alloy（能力/端点事实不足），返回空走响亮缺声
    return { voice: undefined, issue: null }
  }
  return kitResolveTtsVoice(providerKey, m || undefined, v || undefined)
}

/**
 * TTS 语音合成服务（默认 OpenAI 兼容 /audio/speech）。
 * 端点取 service_type=audio 的 api_configs（Settings → 语音合成 tab）；
 * 模型默认取供应商目录预设首项（如 aliyun_bailian_tts → qwen-tts），无目录时 OpenAI 系回退 tts-1；
 * aliyun_bailian_tts 为 DashScope 私有协议（kit protocols/speech/aliyun，按模型族分流 qwen-audio / qwen3-tts）；
 * volcengine_audio 为豆包语音大模型 V3 私有协议（kit protocols/speech/volcengine，仅需 API Key）；
 * minimax_audio 为 MiniMax T2A V2 同步私有协议（kit protocols/speech/minimax，voice_id 音色）；
 * google_audio 为 Gemini 原生 TTS（kit protocols/speech/gemini，/v1beta generateContent responseModalities=AUDIO，音色 voiceName prebuilt 枚举，PCM 包 WAV）。
 */

export interface AudioEndpoint {
  providerKey: string
  baseUrl: string
  apiKey: string
  model: string
  /** 实例级默认音色（config.extra.voice；如 SiliconFlow 需 "模型:音色" 格式） */
  voice?: string
  /** 情绪透传声明：实例 extra.emotion_param 优先，未声明时取 kit 的协议固定字段兜底（见 resolveEmotionDecl） */
  emotion?: { param: string; map?: Record<string, string> }
  /** 实例原始扩展参数（api_configs.extra 解析产物；私有协议供应商自取，如火山 TTS 的 resource_id） */
  extra: Record<string, unknown>
}

/** 模型兜底：实例未配置时取供应商目录预设首项（如 aliyun_bailian_tts → qwen-tts）；无目录则 OpenAI 系 'tts-1' */
export async function defaultTtsModel(providerKey: string): Promise<string> {
  const rows = await db
    .select({ preset: apiProviders.presetModels })
    .from(apiProviders)
    .where(eq(apiProviders.key, providerKey))
    .limit(1)
  try {
    const presets = rows[0]?.preset ? (JSON.parse(rows[0].preset) as unknown[]) : []
    const first = presets.find((m): m is string => typeof m === 'string' && !!m)
    if (first) return first
  } catch {
    /* 预置目录损坏时走默认 */
  }
  return 'tts-1'
}

/**
 * 解析 audio 端点：未配置实例时报错并附 Settings 指引。
 * 无钉行的配音解析走能力择优（adapters/audio-select 单一真源，与展示/启动闸同序）：
 * 判为转写或用途不明的行不作为配音端点，池内无一可配音时抛可读指引而非静默发错端点；
 * 命中后按 id 钉行交给 kit，保证执行与展示落到同一实例。带 pin 的直调（严格钉行、配方）
 * 不经配音过滤——转写按 configId 解析自身行是合法形态。
 */
export async function resolveAudioEndpoint(providerKey?: string, pin?: EndpointPin): Promise<AudioEndpoint> {
  if (!pin) {
    const { inst, blocked } = await pickDubbingInstance(providerKey)
    if (blocked) throw new Error(audioBlockedText(blocked))
    if (inst) return toAudioEndpoint(await resolveEndpoint('audio', providerKey, { configId: inst.id }))
  }
  return toAudioEndpoint(await resolveEndpoint('audio', providerKey, pin))
}

async function toAudioEndpoint(endpoint: ResolvedEndpoint): Promise<AudioEndpoint> {
  const model = endpoint.model ?? (await defaultTtsModel(endpoint.providerKey))
  return {
    providerKey: endpoint.providerKey,
    baseUrl: endpoint.baseUrl,
    apiKey: endpoint.apiKey,
    model,
    voice: typeof endpoint.extra['voice'] === 'string' && endpoint.extra['voice'] ? endpoint.extra['voice'] : undefined,
    emotion: resolveEmotionDecl(endpoint.providerKey, model, endpoint.extra),
    extra: endpoint.extra,
  }
}

/** 字符串值对象（基调词 → 值）：非对象 / 数组 / 含非字符串值时只取字符串值项；空表视为未声明 */
function stringMapOf(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const map: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string') map[k] = v
  }
  return Object.keys(map).length > 0 ? map : undefined
}

/**
 * 情绪声明的单点解析（宿主唯一决定点，端点解析时定型）：
 * 1. 实例显式 `extra.emotion_param` → 以实例值优先（连同实例 `emotion_map` 底表）；
 * 2. 实例未声明 → 复用 kit 导出的协议固定情绪字段兜底：qwen-audio 族固定 `instruction`、Gemini TTS
 *    固定 `speech_metadata.style`——界面 help 承诺的「均可留空」必须在执行链成立，留空即走这里；
 * 3. kit 兜底也无声明的通道（openai_audio / volcengine / minimax / 未知族）返回 undefined →
 *    resolveEmotionPayload 判空后不透传，绝不向供应商发未知字段。
 * 型号名单只活在 kit `defaultEmotionDecl` 一处：宿主不另抄一份型号判断，也不在各合成调用点散落加防护层。
 */
export function resolveEmotionDecl(
  providerKey: string,
  model: string | undefined,
  extra: Record<string, unknown>,
): { param: string; map?: Record<string, string> } | undefined {
  return parseEmotionDecl(extra) ?? defaultEmotionDecl(providerKey, model)
}

/**
 * 项目/集级情绪映射覆盖（settings.audio.emotion_map，同键同形态）：基调词→网关枚举值的映射
 * 随创作口径走——不同项目/模板的台词可能用不同基调词，同一网关下各配各的。
 * 未声明（缺失/空对象/非对象）→ undefined；`emotion_param` 字段名不由项目层决定，见 resolveEmotionDecl。
 */
export function parseEmotionMapOverride(raw: unknown): Record<string, string> | undefined {
  return stringMapOf(raw)
}

/**
 * 项目级声音设置块（projects.settings.audio）：项目覆盖声线与情绪映射的来源。
 * 缺失/损坏/非对象一律 {}，由读侧逐键取用（与各读侧既有回落口径一致）。
 */
export async function projectAudioSettings(projectId: number): Promise<Record<string, unknown>> {
  const rows = await db.select({ settings: projects.settings }).from(projects).where(eq(projects.id, projectId)).limit(1)
  try {
    const settings = JSON.parse(rows[0]?.settings ?? '{}') as Record<string, unknown>
    const audio = settings['audio']
    return audio && typeof audio === 'object' && !Array.isArray(audio) ? (audio as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/**
 * 情绪透传载荷：`emotion` 声明由 resolveEmotionDecl 给出（实例 emotion_param 或 kit 协议固定兜底）；
 * 声明为空（无实例值且 kit 也无兜底）→ null，调用方据此不下发情绪字段（兼容任意网关，不发未知字段）。
 * 入参为**完整 emotion_hint**（形如 `基调词——六维细节`）：
 * - 「——」前的基调词命中映射 → 下发映射后的网关枚举值（供只认枚举值的网关）；
 * - 映射 = 实例 emotion_map 打底 + 项目/集级覆盖同名键（overrideMap 未给键沿用实例值）；
 * - 无 map / 未命中 → 透传完整 emotion_hint（含六维细节，供吃自然语言情绪/风格描述的模型，不再截断）。
 */
export function resolveEmotionPayload(
  hint: string,
  emotion?: { param: string; map?: Record<string, string> },
  overrideMap?: Record<string, string>,
): { param: string; value: string } | null {
  const trimmed = hint.trim()
  if (!trimmed || !emotion) return null
  const idx = trimmed.indexOf('——')
  const key = idx >= 0 ? trimmed.slice(0, idx).trim() : trimmed
  const map = overrideMap ? { ...(emotion.map ?? {}), ...overrideMap } : emotion.map
  const value = map?.[key] ?? trimmed
  return { param: emotion.param, value }
}

export interface SynthSpeechOptions {
  voice?: string
  speed?: number
  timeoutMs?: number
  /** 情绪透传：resolveEmotionPayload 产物；无情绪声明（无实例值且无 kit 协议兜底）时为 undefined，不下发 */
  emotion?: { param: string; value: string }
}

/** 合成协议族（按供应商分派；阿里百炼内部再按模型族分流 qwen-audio / qwen3-tts）。 */
export type TtsProtocol = 'aliyun_qwen' | 'volcengine' | 'minimax' | 'gemini' | 'openai_compatible'

export function resolveTtsProtocol(providerKey: string): TtsProtocol {
  if (providerKey === 'aliyun_bailian_tts') return 'aliyun_qwen'
  if (providerKey === 'volcengine_audio') return 'volcengine'
  if (providerKey === 'minimax_audio') return 'minimax'
  if (providerKey === 'google_audio') return 'gemini'
  return 'openai_compatible'
}

/** 文本 → mp3 音频 Buffer；非 2xx 抛错含 HTTP 细节 */
export async function synthSpeech(
  text: string,
  ep: AudioEndpoint,
  opts: SynthSpeechOptions = {},
): Promise<Uint8Array> {
  if (!text.trim()) throw new Error('TTS 输入文本为空')
  // 阿里云百炼两套互斥协议由 kit 按模型族内部分流；火山/MiniMax/Gemini 各自私有协议；其余统一 OpenAI 兼容 /audio/speech
  switch (resolveTtsProtocol(ep.providerKey)) {
    case 'aliyun_qwen':
      return synthAliyunQwenSpeech(text, ep, opts)
    case 'volcengine':
      return synthVolcengineSpeech(text, ep, opts)
    case 'minimax':
      return synthMiniMaxSpeech(text, ep, opts)
    case 'gemini':
      return synthGeminiSpeech(text, ep, opts)
  }
  const body: Record<string, unknown> = {
    model: ep.model,
    input: text,
    response_format: 'mp3',
  }
  // OpenAI 兼容端点的缺省音色只允许落在 OpenAI 官方型号族（tts-1*/gpt-4o*tts）；
  // 其余型号按宿主目录取模型级默认，无核实默认即响亮拒绝——alloy 静默补位是「非 OpenAI
  // 音色体系收到必然 400 的令牌」事故的直接成因，不允许在末级复活。
  if (opts.voice) {
    body.voice = opts.voice
  } else {
    const fb = resolveTtsVoice(ep.providerKey, ep.model, undefined)
    if (!fb.voice) {
      throw new Error(
        `配音被拒绝：端点 ${ep.providerKey}/${ep.model} 不是 OpenAI 音色体系且无已核实的目录默认音色，` +
          `拒绝静默按 alloy 下发（提交只会被供应商 400 打回）。请在系统设置 → API 实例为该型号配置音色，或在启动参数/项目设置显式指定声线。`,
      )
    }
    body.voice = fb.voice
  }
  if (opts.emotion) body[opts.emotion.param] = opts.emotion.value
  if (typeof opts.speed === 'number' && opts.speed > 0) body.speed = opts.speed

  const timeoutMs = opts.timeoutMs ?? 120_000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${ep.baseUrl.replace(/\/+$/, '')}/audio/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ep.apiKey}` },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    if (!res.ok) {
      const textDetail = await res.text().catch(() => '')
      throw new Error(`语音合成失败 HTTP ${res.status}: ${textDetail.slice(0, 300)}`)
    }
    const buf = new Uint8Array(await res.arrayBuffer())
    if (buf.byteLength === 0) throw new Error('语音合成响应为空（0 字节）')
    return buf
  } finally {
    clearTimeout(timer)
  }
}
