/**
 * 配音实例择优（能力判定 + 确定序的唯一真源，展示 / 启动闸 / 执行三侧共用）。
 *
 * 为何需要这一层：service_type=audio 是单池——转写（ASR）与配音（TTS）实例合法共存
 * （严格转写按 configId 钉行、配音按序回落，两侧都查这一池）。仅按 is_default/priority
 * 排序时，配音请求会静默落到转写端点：请求发出去了、声音却坏了，且并列无终键时
 * 命中随存储序漂移。因此：
 * 1. 能力判定是一等属性，先于排序——
 *    a. 声明档（最高优先）：api_configs.extra.audio_caps 自述能力，tokens tts/asr
 *       （数组或逗号/空格分隔串；同时声明两者按可配音处理，双能力实例合法）。
 *       声明赢过任何名称推断：登记成转写名但声明 tts 的实例按配音用（OpenAI 兼容
 *       网关挂第三方合成型号正是这种登记形态），反之声明 asr 的行即使带配音名也不入选。
 *    b. 未声明时的兜底推断（只作次级信号，边界如实）：型号命中已知转写族
 *       （whisper/paraformer/SenseVoice/-asr 等）判转写；命中已知配音族
 *       （tts 词根/speech/cosyvoice）或已登记配音声线（extra.voice 非空=登记者
 *       按其配音）判配音。名称枚举按已知族列举，新型号族（conformer/parakeet 等）
 *       不会命中——这正是枚举不能当唯一真源的原因。
 *    c. 推断不出的形态（未知族且无配音登记）判 unknown，**不入配音池**：静默把
 *       未知用途当配音用与「配音落转写端点」同形事故；宁可对用户响亮说明成因，
 *       等一次 audio_caps 声明即刻放行（fail-closed，方向可解释）。
 * 2. 并列确定序：is_default 降 → priority 升 → id 升（最早登记者胜），同配置重复解析稳定；
 * 3. 池空响亮失败——过滤后无配音行时返回逐行成因的结构化 blocked，由闸与面板呈现
 *    「无可用配音实例」及每个被排除行的理由与补救路径，绝不静默挑一个。
 * asr_model 扩展键不参与判定：配音实例也可声明对话转写能力，它不是登记形态信号；
 * 型号列与 audio_caps 才是。按 configId 钉行的直调（严格转写、配方锁定）不经过本模块：
 * 这里是配音侧的选择器，不是全局实例过滤器——转写行必须仍能按钉行被解析到。
 */
import { and, asc, desc, eq } from 'drizzle-orm'
import { db } from '../db'
import { apiConfigs } from '../db/schema'
import { normalizeProviderKey } from './provider'
import { parseJsonObjectColumn } from '../services/json-column'
import type { ExtraField } from '@agencys/ai-provider-kit'

/** 配音择优命中的实例行（voice = 实例登记的 extra.voice，未登记为 null） */
export interface DubbingInstance {
  id: number
  providerKey: string
  model: string | null
  voice: string | null
}

/** 行未入选配音池的成因：asr = 判为转写用途（声明或型号名）；unknown = 能力无法判定（兜底排除） */
export type DubbingExcludeReason = 'asr' | 'unknown'

/** 过滤后池空的结构化成因：作用域 provider + 被排除的活跃音频行（逐行带 reason） */
export interface AudioBlockedInfo {
  provider: string | null
  instances: Array<{ id: number; name: string; model: string | null; reason: DubbingExcludeReason }>
}

export interface DubbingPick {
  inst: DubbingInstance | null
  /** 非 null ⇔ 域内有活跃音频行但无一可作配音（无行时为 null，走「未配置实例」原语义） */
  blocked: AudioBlockedInfo | null
}

/**
 * 已知转写型号族（兜底推断 b 的转写侧）：宿主与 kit 已登记的转写族名——whisper、
 * paraformer / SenseVoice / fun-asr（阿里系与硅基流动转写）、以 -asr 结尾的型号名。
 * 只认这些明确成族的转写标识；不在表内的新型号族不在此判（落入 unknown 被排除，
 * 由声明档纠正），配音族名也绝不落入。
 * ⚠ 职责边界：本组枚举只是「型号名 → 本地能力分类」的兜底推断，不判供应商可用性——
 * 某族名型号是否仍在服，真源在 adapters/model-retirement（含日期），不得在这里加退场名单。
 */
const ASR_MODEL_RE = /whisper|paraformer|sense[-_ ]?voice|senseaudio|fun-asr|(^|[\/._-])asr($|[\/._-])/i

/**
 * 已知配音型号族（兜底推断 b 的配音侧）：tts 词根、speech、cosyvoice。
 * 先过转写表再过本表：sense-voice 等转写名含 voice 字样也不误判（转写优先）。
 * 同转写表一样只作未声明兜底，不是能力真源。
 */
const TTS_MODEL_RE = /(^|[\/._-])tts($|[\/._-])|speech|cosyvoice/i

/** 实例自述音频能力（extra.audio_caps：数组或逗号/空格分隔串；未知 token 忽略） */
function declaredCaps(extra: Record<string, unknown>): Set<string> {
  const raw = extra.audio_caps
  const items = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,\s]+/) : []
  const out = new Set<string>()
  for (const it of items) {
    const s = typeof it === 'string' ? it.trim().toLowerCase() : ''
    if (s === 'tts' || s === 'asr') out.add(s)
  }
  return out
}

/**
 * 在语音实例的扩展参数表单末尾补上「音频能力声明」项（extra-schema 出口调用）：
 * audio_caps 是声明档的真实写面（fail-closed 的 unknown 行靠它入选），语义只在这里维护，
 * 不在表单层另抄一份 token 表。kit 目录若将来自带该项则不重复追加。
 */
export function withAudioCapsField(fields: ExtraField[]): ExtraField[] {
  if (fields.some((f) => f.key === 'audio_caps')) return fields
  const field: ExtraField = {
    key: 'audio_caps',
    label: '音频能力声明（可选）',
    type: 'text',
    placeholder: '如 tts,asr（逗号分隔，可同时声明）',
    help: '声明本实例在音频池里的用途：tts=配音，asr=对白原声转写；可同时声明（写 tts,asr，两者并存时按可配音处理）。留空按型号名推断（whisper/paraformer 等判转写，tts/speech/cosyvoice 或已填音色判配音）；推断不出的型号会被排除出配音池——在这里声明后即可入选',
  }
  return [...fields, field]
}

/**
 * 音频行的用途判定（声明 > 名称/登记兜底推断 > unknown）。
 * 导出供展示与探针复用同一判据，界面措辞与择优不再各写一套。
 */
export function classifyAudioRow(
  model: string | null,
  voice: string | null,
  caps: Set<string>,
): 'dubbing' | 'transcription' | 'unknown' {
  if (caps.has('tts')) return 'dubbing'
  if (caps.has('asr')) return 'transcription'
  if (model && ASR_MODEL_RE.test(model)) return 'transcription'
  if (model && TTS_MODEL_RE.test(model)) return 'dubbing'
  if (voice) return 'dubbing'
  return 'unknown'
}

/** 配音实例全集（能力过滤 + 确定序，下游按声线意图跨实例择优时遍历本列表） */
export interface DubbingPool {
  instances: DubbingInstance[]
  /** 非 null ⇔ 域内有活跃音频行但无一可作配音（无行时为 null，走「未配置实例」原语义） */
  blocked: AudioBlockedInfo | null
}

/** 列出 provider 偏好（经宿主别名表归一；空=不限定）下全部可配音实例，保持 is_default 降 → priority 升 → id 升 */
export async function listDubbingInstances(providerKey?: string | null): Promise<DubbingPool> {
  const pref = providerKey ? normalizeProviderKey(providerKey) : null
  const conds = [eq(apiConfigs.serviceType, 'audio'), eq(apiConfigs.isActive, 1)]
  if (pref) conds.push(eq(apiConfigs.providerKey, pref))
  const rows = await db
    .select({
      id: apiConfigs.id,
      name: apiConfigs.name,
      providerKey: apiConfigs.providerKey,
      model: apiConfigs.model,
      extra: apiConfigs.extra,
    })
    .from(apiConfigs)
    .where(and(...conds))
    .orderBy(desc(apiConfigs.isDefault), asc(apiConfigs.priority), asc(apiConfigs.id))
  const instances: DubbingInstance[] = []
  const excluded: AudioBlockedInfo['instances'] = []
  for (const r of rows) {
    const model = typeof r.model === 'string' && r.model.trim() ? r.model.trim() : null
    const extra = parseJsonObjectColumn<Record<string, unknown>>(r.extra, {})
    const voice = typeof extra.voice === 'string' && extra.voice.trim() ? extra.voice.trim() : null
    const cap = classifyAudioRow(model, voice, declaredCaps(extra))
    if (cap === 'dubbing') {
      instances.push({ id: r.id, providerKey: r.providerKey, model, voice })
    } else {
      excluded.push({ id: r.id, name: r.name, model, reason: cap === 'unknown' ? 'unknown' : 'asr' })
    }
  }
  return {
    instances,
    blocked: instances.length === 0 && rows.length > 0 ? { provider: pref, instances: excluded } : null,
  }
}

/** 配音择优：provider 偏好（经宿主别名表归一；空=不限定）下取首个可配音实例 */
export async function pickDubbingInstance(providerKey?: string | null): Promise<DubbingPick> {
  const { instances, blocked } = await listDubbingInstances(providerKey)
  return { inst: instances[0] ?? null, blocked }
}

/** 池空成因文案（闸拒绝与面板说明共用；执行侧抛错同源） */
export function audioBlockedText(b: AudioBlockedInfo): string {
  const scope = b.provider ? `供应商 ${b.provider} ` : ''
  const fmt = (i: AudioBlockedInfo['instances'][number]) => `${i.name}（${i.model ?? '未填型号'}）`
  const asr = b.instances.filter((i) => i.reason === 'asr')
  const unknown = b.instances.filter((i) => i.reason === 'unknown')
  const causes: string[] = []
  if (asr.length > 0) causes.push(`按转写用途登记（${asr.map(fmt).join('、')}）`)
  if (unknown.length > 0)
    causes.push(`既不在已知转写/配音型号族、也未声明音频能力且未登记配音声线（${unknown.map(fmt).join('、')}）`)
  return (
    `${scope}的音频实例池内没有可用配音实例：现有活跃实例${causes.join('；')}。` +
    `把配音请求发给转写或未知用途端点不会得到可靠声音，系统不替你猜。` +
    `请到系统设置 → API 实例新建或启用一个配音实例；用途无法从型号名看出的实例，` +
    `在其扩展参数声明配音能力（audio_caps 含 "tts"）或登记配音声线后即可入选。`
  )
}
