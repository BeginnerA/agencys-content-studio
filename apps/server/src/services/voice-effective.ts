/**
 * 生效声线解析服务（只读、零成本、不发起任何供应商调用）。
 *
 * 背景：配音链路里声线若模板/项目/人设三层都未显式指定，会静默回落到全局
 * 默认音频实例的 extra.voice（voiceSource='instance'）——实例恰好是男声时，
 * 女主播人设就播出了男声，用户要到成片才发现。本服务把「这一集用什么声音」
 * 变成启动前可见、可解释的一等事实：
 *   - 生效值与来源：与 TTS 声线链同序（步骤参数 > run 覆盖 > 项目设置 >
 *     模板默认 > 实例 extra.voice），标注 run/template/settings/instance/unset；
 *   - 实例选择：配音实例经能力择优（adapters/audio-select 单一真源，与执行链同函数）——
 *     能力声明（extra.audio_caps）优先，未声明按已知型号族与配音登记兜底推断，
 *     判不出的行不入配音池；池内无一可配音时给出逐行成因的结构化 audioBlocked，
 *     并列命中有确定终键，展示与闸都拒绝静默回落；
 *     provider 偏好先按执行链三层合并同序取（run 覆盖 > 项目设置 > 模板 defaults），
 *     并经宿主别名表归一 key——模板钉死 provider 时绝不回落到平台默认的其它供应商实例
 *     （否则「本集生效」是对照不出成片的虚值）；
 *   - 候选：从供应商目录真源（宿主网关逐型号目录 adapters/gateway-voice-catalog 优先，其次
 *     kit extra-schema）列出当前音频实例的 voice 枚举，解析按「型号级 profile 优先」——
 *     OpenAI 兼容网关行 provider key 已归一，硅基流动 CosyVoice2 / qwen 系等被 kit 删除的
 *     逐型号目录与性别标注由宿主目录按 model 命中兜住；无枚举的供应商 → 空候选（消费方回退自由文本）；
 *   - 人设性别：读角色行 meta.gender（run input 按名命中角色实体），据此从候选中
 *     推导同性别声线（仅采用目录里明确标注性别的候选，不猜）；推导结果注入前须过
 *     可用性闸——实例现配声线在候选集内（目录与该端点实际一致），或与之仅版本后缀
 *     不同（同名词干的族谱对齐：同一声线人设的不同版本，目录登记 v3.6 时实例现配
 *     v3.1 属该端点真实可服务）；实例未配音时仅认可型号级 profile 的候选，二者皆非
 *     则不注入（宁走确认，不把可用声线换成未核实令牌）；注入被拦时给出成因码
 *     genderBlocked，面板据此解释而非静默转为待确认；
 *   - 启动闸：生效来源为全局实例/未设置时禁止静默放行——须满足其一：
 *     已有显式声线、性别推导注入、用户确认凭证（_params.audio.ack_default）。
 *     确认凭证只确认「该端点的有效默认声线」：实例现配音色与型号核实目录不符时确认不放行
 *     （不放行不兼容令牌），实例未配音色时确认对象解析为模型级目录默认并注入，无核实默认
 *     即响亮拒绝（不拿其它音色体系的令牌补位）。
 *   - 显式声线核验：显式档（步骤/run/项目/模板默认）的声线也要过目——非 ASCII 令牌
 *     执行链按无效静默丢弃（与男声事故同形的静默回落）、与目录枚举候选不符的令牌供应商
 *     侧只会 400，均在启动前给出可读拒绝；目录无枚举的供应商（自由文本音色）不判。
 *     clone: 令牌按音色库真实状态核验：ready 克隆引用直通（执行链按克隆专属档换真实
 *     voiceId，不经端点枚举）；引用不存在/未完成/语法非法时执行链会静默跳过克隆档
 *     回落下层默认声线——「用户指定了一个声音、系统悄悄换成另一个」同形，启动前拦截。
 *     run 级非法形态（_params 整容器为字符串/数组、数字或非 ASCII 声线等未过参数白名单的原始值）
 *     闸门让位参数白名单精确拒绝——否则入口预闸会用推导值顶掉用户的错误写法，非法变成隐形成功。
 *
 * 边界：闸的落点在 run 创建公共咽喉（services/run-create createRunRow，所有新建 run
 * 入口共用），直启与批量两条入口另有同源预闸（提前拦截、批量需逐组定位）；
 * 轻松创作批准链与启用跨集连续性的 run 按各自快照一致性契约豁免（见 run-create 注释）；
 * 不改 DB schema、不影响存量 run 的快照/续跑语义；
 * 执行链本身（resolveVoiceChain）档位顺序保持原样。
 */
import { and, eq, isNull } from 'drizzle-orm'
import { listAudioProviderKeys, resolveExtraSchema } from '@agencys/ai-provider-kit'
import { audioBlockedText, pickDubbingInstance, type AudioBlockedInfo, type DubbingInstance } from '../adapters/audio-select'
import { gatewayVoiceCandidates, gatewayVoiceRetirementMessage } from '../adapters/gateway-voice-catalog'
import { modelRetirementRejection } from '../adapters/model-retirement'
import { createLogger } from '../logger'
import { db } from '../db'
import { assets, projects } from '../db/schema'
import type { CharacterRow } from '../db/schema'
import type { Template } from '../pipeline/types'
import { pickSettingsValue, resolveSettingsLayers, type RunSettings, type SettingsLayer, type SettingsLayers } from '../pipeline/run-settings'
import { loadCharacterIndex } from './character'
import { parseJsonObjectColumn } from './json-column'
import { resolveTtsVoice } from './tts'
import { validateRunParams } from './run-params'
import { CLONE_REF_PREFIX, getVoiceClone, parseCloneRef } from './tts-clone'

const log = createLogger('voice-effective')

export type VoiceSourceId = 'template' | 'run' | 'settings' | 'instance' | 'unset'
export type VoiceGender = 'female' | 'male'

/** clone: 令牌核验结论（生效声线为克隆引用时才有值）：ok=音色库存在且已完成；missing=条目不存在；not_ready=存在但未完成；malformed=clone: 前缀后非数字 ID */
export type CloneIssue = 'ok' | 'missing' | 'not_ready' | 'malformed'

/** 声线候选（来自供应商目录真源；gender = 标签/token 中明确标注的性别，未标注为 null） */
export interface VoiceCandidate {
  value: string
  label: string
  gender: VoiceGender | null
}

/**
 * 性别注入被拦的成因码（needsAck 为 true 且人设性别已识别时给出，面板据此解释「为什么不自动换声」）：
 * no_catalog=该实例型号在目录里没有声线枚举可比对；unaligned=实例现配音色与目录候选既非同值也非同族
 * （不把可用声线换成未核实令牌）；no_gendered=候选可用但无同性别标注。
 */
export type GenderBlocked = 'no_catalog' | 'unaligned' | 'no_gendered'

/** 生效声线快照（启动表单与服务端启动闸共用；prefill 响应在 VoiceInfo 上追加 lastRunVoice） */
export interface VoiceInfo {
  /** 模板是否含配音步骤；false 时其余字段均为空壳（非配音模板零影响） */
  hasTts: boolean
  providerKey: string | null
  model: string | null
  /** 当前默认音频实例的 extra.voice（生效来源为 instance 时即用户将听到的声音） */
  instanceVoice: string | null
  candidates: VoiceCandidate[]
  /** 生效声线值（source=unset 时为 null） */
  voice: string | null
  source: VoiceSourceId
  /** run input 命中的人设性别（无命中 → null） */
  gender: VoiceGender | null
  /** 命中性别来源的角色名（可追溯「为何是这个值」） */
  genderCharacter: string | null
  /** 按人设性别从候选推导出的同性别声线（无法推导 → null） */
  genderVoice: string | null
  /** true = 将静默落到全局实例或未设置且无法按性别推导 → 需用户显式确认后才放行 */
  needsAck: boolean
  /** 生效声线为 clone: 令牌时的核验结论（其余情况 null）；显式档幽灵引用据此拒绝启动 */
  cloneIssue: CloneIssue | null
  /** 非 null = 配音能力过滤后域内仍有实例但全部按转写登记：无可用配音实例（闸绝对拒绝，确认不放行） */
  audioBlocked: AudioBlockedInfo | null
  /** 人设性别已识别但声线注入被拦的成因（needsAck 场景的解释位；可注入或不涉及 → null） */
  genderBlocked: GenderBlocked | null
  /** 候选来自按实例型号的核实目录（型号级 profile）——确认闸的未对齐拒绝只据此收紧，provider 级兜底枚举不声称端点全集、不参与拒绝 */
  modelScoped: boolean
  /** 实例型号在网关目录登记为已停服务时的响亮拒绝文案（在服/非网关型号 → null）：确认不能确认一个已停服务的型号，闸与显式档核验据此绝对拒绝 */
  retirement: string | null
}

/** 声线链是否命中有效值（非空字符串；对齐 resolveVoiceChain 的取值口径） */
const voiceHit = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v.trim() : null

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** 性别标注识别：只认目录里明确写出的事实（女声/男声字样、female-/male- 前缀），不给无标注声线猜性别 */
export function parseVoiceGender(label: string, value: string): VoiceGender | null {
  const hay = `${label} ${value}`
  if (/女声|女性/.test(hay) || /^female[-_]/i.test(value)) return 'female'
  if (/男声|男性/.test(hay) || /^male[-_]/i.test(value)) return 'male'
  return null
}

/** meta.gender 归一（兼容中英文写法；无法识别 → null，不猜） */
function normalizeGender(raw: unknown): VoiceGender | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim().toLowerCase()
  if (s === 'female' || s === 'f' || s === '女' || s === '女声') return 'female'
  if (s === 'male' || s === 'm' || s === '男' || s === '男声') return 'male'
  return null
}

/** 声线候选 + 出处（modelScoped = 候选来自按实例所选型号的逐模型 profile，而非 provider 级兜底枚举） */
export interface VoiceCandidatesInfo {
  candidates: VoiceCandidate[]
  modelScoped: boolean
}

/** voice 字段形态指纹：provider 级兜底不随型号变化，型号级 profile 命中必然改变形态——以此判定 profile 命中 */
const voiceFieldShape = (f: { type: string; options?: { value: string }[] } | undefined): string =>
  f ? `${f.type}|${(f.options ?? []).map((o) => o.value).join(',')}` : ''

function audioVoiceField(providerKey: string, model?: string) {
  const fields = resolveExtraSchema(providerKey, 'audio', model)
  return fields?.find((f) => f.key === 'voice')
}

const toCandidates = (options: { value: string; label: string }[]): VoiceCandidate[] =>
  options.map((o) => ({ value: o.value, label: o.label, gender: parseVoiceGender(o.label, o.value) }))

/**
 * 从供应商目录真源提取 voice 候选（型号优先）：
 * 0. 命中宿主网关目录（adapters/gateway-voice-catalog）→ 型号级候选——OpenAI 兼容网关行的
 *    provider_key 已归一为 openai_audio，kit 2.x 又删除了网关逐型号 profile，按型号命中是
 *    硅基流动 CosyVoice2 / qwen 系候选与性别标注的唯一真源通道；
 * 1. 实例自身 provider 传型号后字段形态变化 → 型号级 profile（如豆包/百炼按型号登记的音色族）；
 * 2. 否则跨语音键查找登记了该型号的 profile；
 * 3. 都未命中 → provider 级枚举；无枚举 → 空候选（消费方回退自由文本）。
 */
export function voiceCandidatesInfo(providerKey: string, model?: string): VoiceCandidatesInfo {
  const m = (model ?? '').trim()
  const gw = m ? gatewayVoiceCandidates(m) : null
  if (gw) {
    return { candidates: toCandidates(gw), modelScoped: true }
  }
  const withModel = audioVoiceField(providerKey, m || undefined)
  if (!m) {
    return { candidates: withModel?.options ? toCandidates(withModel.options) : [], modelScoped: false }
  }
  if (withModel?.options?.length && voiceFieldShape(withModel) !== voiceFieldShape(audioVoiceField(providerKey))) {
    return { candidates: toCandidates(withModel.options), modelScoped: true }
  }
  for (const key of listAudioProviderKeys()) {
    if (key === providerKey) continue
    const f = audioVoiceField(key, m)
    if (f?.options?.length && voiceFieldShape(f) !== voiceFieldShape(audioVoiceField(key))) {
      return { candidates: toCandidates(f.options), modelScoped: true }
    }
  }
  return { candidates: withModel?.options ? toCandidates(withModel.options) : [], modelScoped: false }
}

/** 兼容旧调用面：只要候选数组（出处不关心时使用） */
export function voiceCandidates(providerKey: string, model?: string): VoiceCandidate[] {
  return voiceCandidatesInfo(providerKey, model).candidates
}

/** 设置轴命中层 → 声线来源标注：defaults 与步骤参数同属「模板作者写的」，展示层不再细分 */
const LAYER_TO_VOICE_SOURCE: Record<SettingsLayer, VoiceSourceId> = {
  run: 'run',
  settings: 'settings',
  defaults: 'template',
}

/** 声线的「这层算不算填了」判据：空白/非字符串视同未设并继续向下找（不是把下层遮蔽成空） */
const voiceFilled = (v: unknown): boolean => voiceHit(v) !== null

/**
 * 声线来源裁决纯函数（与执行链同序）：步骤参数 > 设置轴三层 > 实例现配 > 未设置。
 * 中间三层不在本文件重写顺序——它走 `pickSettingsValue`，与 `mergeRunSettings` 共用同一份层序真源，
 * 差别只在判据：叠加按键在场，声线按 `voiceHit` 的合法值判据（空白要能穿过去落到下层）。
 */
export function pickEffectiveVoice(p: {
  stepVoice?: unknown
  /** 设置轴三层（模板 defaults 的引用位已解算） */
  layers: SettingsLayers
  instanceVoice?: unknown
}): { voice: string | null; source: VoiceSourceId } {
  const step = voiceHit(p.stepVoice)
  if (step) return { voice: step, source: 'template' }
  const hit = pickSettingsValue(p.layers, 'audio', 'voice', voiceFilled)
  if (hit) return { voice: voiceHit(hit.value), source: LAYER_TO_VOICE_SOURCE[hit.layer] }
  const instance = voiceHit(p.instanceVoice)
  if (instance) return { voice: instance, source: 'instance' }
  return { voice: null, source: 'unset' }
}

/**
 * 实例选择偏好（`audio.provider`）在设置轴上的生效值：与声线同一条层序、同一「空白视同未设」判据。
 * 命中即模板/项目/集级真的钉过供应商——下游据此拒绝回落到平台默认的其它供应商实例。
 */
export function pickEffectiveProvider(layers: SettingsLayers): string | null {
  return voiceHit(pickSettingsValue(layers, 'audio', 'provider', voiceFilled)?.value)
}

/**
 * 声线族谱键：剥去尾部版本后缀（_v3 / _v3.1 / _V2 等）得到词干。
 * 同一供应商家族里目录登记与实例配置常只差版本号（如龙安欢 v3.6 登记、v3.1 直连在用）——
 * 同词干即同一声线人设的不同版本，视为该端点真实可服务的对齐；不同词干不对齐（不猜）。
 */
export function voiceFamilyKey(voice: string): string {
  return voice.trim().replace(/_v\d+(?:\.\d+)*$/i, '').toLowerCase()
}

/** 性别→声线推导：只在带性别标注的候选里取；实例当前声线同性别则沿用（不漂移），否则取首个 */
export function deriveGenderVoice(
  cands: VoiceCandidate[],
  gender: VoiceGender | null,
  instanceVoice: string | null,
): string | null {
  if (!gender) return null
  const hits = cands.filter((c) => c.gender === gender)
  if (hits.length === 0) return null
  if (instanceVoice) {
    const cur = hits.find((c) => c.value === instanceVoice)
    if (cur) return cur.value
  }
  return hits[0]!.value
}

/** 声线意图无法落到目录在册令牌时的错误码：由工具层原样回传模型修正参数 */
export const VOICE_INTENT_UNRESOLVED_CODE = 'voice_intent_unresolved'

export class VoiceIntentError extends Error {
  readonly code = VOICE_INTENT_UNRESOLVED_CODE
  constructor(message: string) {
    super(message)
    this.name = 'VoiceIntentError'
  }
}

const genderLabel = (gender: VoiceGender): string => (gender === 'male' ? '男声' : '女声')

function candidateCatalogText(cands: VoiceCandidate[]): string {
  if (cands.length === 0) return '无'
  return cands.map((c) => `${c.value}（${c.gender ? genderLabel(c.gender) : '未标注性别'}）`).join('、')
}

/**
 * 把声线描述解析成端点目录在册的供应商令牌。
 * 只按目录明确标注的性别匹配（parseVoiceGender 与候选 gender 真源），不猜性别、不回落实例声线；
 * 无性别意图、目录无同性别候选或无可用令牌时抛出可读的 VoiceIntentError。
 */
export function resolveVoiceIntent(
  intent: string,
  providerKey: string,
  model?: string,
  instanceVoice?: string | null,
): { voice: string; gender: VoiceGender } {
  const raw = intent.trim()
  const info = voiceCandidatesInfo(providerKey, model)
  const gender = parseVoiceGender(raw, raw)
  const endpoint = `${providerKey}/${model ?? '未知型号'}`
  if (!gender) {
    throw new VoiceIntentError(
      `声线描述「${raw}」无法解析为供应商在册令牌：未包含可核实的性别意图（男声/女声），拒绝静默回落到实例声线。` +
        `请改用 ${endpoint} 目录候选：${candidateCatalogText(info.candidates)}。`,
    )
  }
  const hits = info.candidates.filter((c) => c.gender === gender && /^[\x20-\x7e]+$/.test(c.value))
  if (hits.length === 0) {
    throw new VoiceIntentError(
      `声线意图「${raw}」要求${genderLabel(gender)}，但配音端点 ${endpoint} 的在册声线目录没有可核实的${genderLabel(gender)}候选` +
        `（${info.candidates.length === 0 ? '该型号未登记声线枚举' : '现有候选均未标注该性别'}），拒绝静默回落到实例声线。` +
        `请更换带性别标注的配音型号/实例，或直接指定目录候选：${candidateCatalogText(info.candidates)}。`,
    )
  }
  const voice = deriveGenderVoice(hits, gender, instanceVoice ?? null) ?? hits[0]!.value
  return { voice, gender }
}

export interface CrossInstanceVoiceResolution {
  voice: string
  gender: VoiceGender
  /** 实际提供该声线的在册配音实例（调用方须按其 configId 解析端点并下发合成） */
  instance: DubbingInstance
}

/**
 * 跨全部在册配音实例解析声线意图：意图声明性别（男声／女声）时按确定序遍历实例，
 * 在目录明确标注该性别的候选里选出令牌并返回承载实例；命中退场真源的实例一律跳过不选中。
 * 全部实例都无可核实候选时抛可读 VoiceIntentError，绝不静默回落到任一实例的现有声线。
 */
export function resolveVoiceIntentAcrossInstances(intent: string, instances: DubbingInstance[]): CrossInstanceVoiceResolution {
  const raw = intent.trim()
  const gender = parseVoiceGender(raw, raw)
  if (!gender) {
    const catalogs = instances.map((inst) => `${inst.providerKey}/${inst.model ?? '未知型号'}：${candidateCatalogText(voiceCandidatesInfo(inst.providerKey, inst.model ?? undefined).candidates)}`)
    throw new VoiceIntentError(
      `声线描述「${raw}」无法解析为供应商在册令牌：未包含可核实的性别意图（男声/女声），拒绝静默回落到实例声线。` +
        `已核查全部在册配音实例候选：${catalogs.join('；') || '无'}。`,
    )
  }
  const retiredOrEmpty: string[] = []
  for (const inst of instances) {
    const endpoint = `${inst.providerKey}/${inst.model ?? '未知型号'}`
    const retired = inst.model ? gatewayVoiceRetirementMessage(inst.model) ?? modelRetirementRejection(inst.model) : null
    if (retired) {
      retiredOrEmpty.push(`${endpoint}（已停服务：${retired}）`)
      continue
    }
    const info = voiceCandidatesInfo(inst.providerKey, inst.model ?? undefined)
    const hits = info.candidates.filter((c) => c.gender === gender && /^[ -~]+$/.test(c.value))
    if (hits.length === 0) {
      retiredOrEmpty.push(`${endpoint}（${info.candidates.length === 0 ? '未登记声线枚举' : '现有候选均未标注该性别'}）`)
      continue
    }
    const voice = deriveGenderVoice(hits, gender, inst.voice ?? null) ?? hits[0]!.value
    return { voice, gender, instance: inst }
  }
  throw new VoiceIntentError(
    `声线意图「${raw}」要求${genderLabel(gender)}，但全部在册配音实例均没有可核实的${genderLabel(gender)}候选` +
      `（${retiredOrEmpty.join('；') || '无可用实例'}），拒绝静默回落到实例声线。` +
      `请更换带性别标注的配音型号/实例，或直接指定目录候选。`,
  )
}

/** 按实际执行令牌查询目录在册性别：精确命中优先；其次同词干族谱且性别唯一的候选；判不出返回 null（不猜） */
export function catalogVoiceGender(
  providerKey: string | null | undefined,
  model: string | null | undefined,
  voice: string | null | undefined,
): VoiceGender | null {
  const v = (voice ?? '').trim()
  if (!v || !providerKey) return null
  const { candidates } = voiceCandidatesInfo(providerKey, model ?? undefined)
  const exact = candidates.find((c) => c.value === v)
  if (exact) return exact.gender
  const fam = voiceFamilyKey(v)
  if (!fam) return null
  const family = candidates.filter((c) => c.gender !== null && voiceFamilyKey(c.value) === fam)
  if (family.length === 0) return null
  const genders = new Set(family.map((c) => c.gender))
  return genders.size === 1 ? (family[0]!.gender ?? null) : null
}

/** 本 run 已实际执行的声线资产在目录中的共同性别；无资产、任一句判不出或性别混合时返回 null */
export async function executedVoiceGenderOfRun(runId: number): Promise<VoiceGender | null> {
  const rows = await db
    .select({ params: assets.params })
    .from(assets)
    .where(and(eq(assets.runId, runId), eq(assets.kind, 'audio'), eq(assets.purpose, 'voice'), isNull(assets.deletedAt)))
  if (rows.length === 0) return null
  let found: VoiceGender | null = null
  for (const row of rows) {
    const params = parseJsonObjectColumn<Record<string, unknown>>(row.params, {})
    const gender = catalogVoiceGender(
      typeof params['provider'] === 'string' ? params['provider'] : null,
      typeof params['model'] === 'string' ? params['model'] : null,
      typeof params['voice'] === 'string' ? params['voice'] : null,
    )
    if (!gender) return null
    if (found && found !== gender) return null
    found = gender
  }
  return found
}

/** 交付文案性别宣称按执行真值纠正：判不出性别时移除全部性别词，不保留模型自述 */
export function applyVoiceGenderTruth(summary: string, truth: VoiceGender | null): string {
  if (!summary) return summary
  if (truth === null) {
    return summary
      .replace(/中文(?:男声|女声|男性|女性)/g, '中文')
      .replace(/男声|女声|男性|女性/g, '')
      .replace(/\s{2,}/g, ' ')
      .replace(/[，,、]\s*(?=[，,、。！？；;]|$)/g, '')
      .trim()
  }
  if (truth === 'male') {
    return summary.replace(/女声/g, '男声').replace(/女性/g, '男性')
  }
  return summary.replace(/男声/g, '女声').replace(/男性/g, '女性')
}

const ttsSteps = (t: Template) => t.steps.filter((s) => s.action === 'tts')

/** 模板是否含配音步骤（启动闸与 prefill 声线块的总开关） */
export function templateHasTts(t: Template): boolean {
  return ttsSteps(t).length > 0
}

/**
 * 项目设置（`projects.settings` 解析后的三层之一）。
 * 整表交给设置轴而不是只取音频段：各组的形态由写入侧闸门保证，缺组或坏形态在层序里按未填跳过。
 */
async function projectSettingsBlock(projectId: number): Promise<RunSettings> {
  const rows = await db
    .select({ settings: projects.settings })
    .from(projects)
    .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)))
    .limit(1)
  return parseJsonObjectColumn<Record<string, unknown>>(rows[0]?.settings, {}) as RunSettings
}

/**
 * 人设性别：run input 的字符串值按名命中角色实体（与声线链同口径的精确名匹配），
 * 读其 meta.gender。多值命中取第一个带性别标注的（典型为「主播/旁白」类字段）。
 */
async function personaGender(
  projectId: number,
  input: Record<string, unknown>,
): Promise<{ gender: VoiceGender; name: string } | null> {
  const index = await loadCharacterIndex(projectId)
  if (index.size === 0) return null
  for (const [key, value] of Object.entries(input)) {
    if (key.startsWith('_')) continue
    if (typeof value !== 'string' || !value.trim()) continue
    const name = value.trim()
    const row: CharacterRow | undefined = index.get(name) ?? index.get(name.toLowerCase())
    if (!row) continue
    const meta = parseJsonObjectColumn<Record<string, unknown>>(row.meta, {})
    const gender = normalizeGender(meta.gender)
    if (gender) return { gender, name: row.name }
  }
  return null
}

const emptyInfo: VoiceInfo = {
  hasTts: false,
  providerKey: null,
  model: null,
  instanceVoice: null,
  candidates: [],
  voice: null,
  source: 'unset',
  gender: null,
  genderCharacter: null,
  genderVoice: null,
  needsAck: false,
  cloneIssue: null,
  audioBlocked: null,
  genderBlocked: null,
  modelScoped: false,
  retirement: null,
}

/**
 * 解析 (项目, 模板, 草稿 run input) 的生效声线快照。
 * 模板无配音步骤 → hasTts=false 空壳（非配音模板零影响、零额外查询语义）。
 */
export async function resolveEffectiveVoice(opts: {
  projectId: number
  template: Template
  input?: Record<string, unknown>
}): Promise<VoiceInfo> {
  const { projectId, template, input = {} } = opts
  const steps = ttsSteps(template)
  if (steps.length === 0) return { ...emptyInfo }

  const runParams = validateRunParams(input._params).params
  const stepVoice = voiceHit(steps.map((s) => s.params?.voice).find((v) => voiceHit(v)))
  // 设置轴三层（模板 defaults < 项目 settings < run 覆盖）与执行链同源：defaults 的引用位在这里
  // 一并解算，声线与供应商偏好都从这份层序取值，本文件不再各写一份顺序
  const layers = resolveSettingsLayers(
    template.defaults as RunSettings | undefined,
    await projectSettingsBlock(projectId),
    runParams,
    input,
  )
  // 实例选择偏好与声线同序；都缺省时不限定供应商。
  // 配音择优（能力过滤 + 确定序 + 池空成因）与执行侧 resolveAudioEndpoint 同源同函数。
  const providerPref = pickEffectiveProvider(layers)
  const { inst, blocked: audioBlocked } = await pickDubbingInstance(providerPref)

  const eff = pickEffectiveVoice({ stepVoice, layers, instanceVoice: inst?.voice ?? null })
  // 克隆引用核验（仅 clone: 令牌触发一次主键查询，其余零额外开销）：执行链克隆档只认
  // 音色库 ready 行，未命中即静默跳过该级继续降级——闸按同一真源判存在性与状态。
  let cloneIssue: CloneIssue | null = null
  if (eff.voice?.startsWith(CLONE_REF_PREFIX)) {
    const cid = parseCloneRef(eff.voice)
    if (cid === null) cloneIssue = 'malformed'
    else {
      const row = await getVoiceClone(cid)
      cloneIssue = row ? (row.status === 'ready' ? 'ok' : 'not_ready') : 'missing'
    }
  }
  const candInfo = inst
    ? voiceCandidatesInfo(inst.providerKey, inst.model ?? undefined)
    : { candidates: [] as VoiceCandidate[], modelScoped: false }
  // 退场判定与候选同一消费链（面板/闸/核验都读 info.retirement）：网关形态命中目录名单投影，
  // 非网关裸名命中全域真源（model-retirement）的「已停服务」精确项；计划下线批现有服务未停，
  // 不在这里拒绝——命中已停服务型号时闸绝对拒绝、面板显式标注。
  const retirement = inst?.model
    ? gatewayVoiceRetirementMessage(inst.model) ?? modelRetirementRejection(inst.model)
    : null
  const instVoice = inst?.voice ?? null
  // 同族版本对齐：实例现配音色与某候选仅版本后缀不同（同名词干）= 目录族谱内同一声线人设，
  // 该端点真实可服务——以族谱性别进候选并认可可用；目录真源枚举不改，对齐发生在候选推导层。
  let candidates = candInfo.candidates
  let injectUsable = instVoice ? candidates.some((c) => c.value === instVoice) : candInfo.modelScoped
  if (instVoice && !injectUsable) {
    const fam = voiceFamilyKey(instVoice)
    const kin = candidates.find((c) => c.gender && voiceFamilyKey(c.value) === fam)
    if (kin) {
      candidates = [...candidates, { value: instVoice, label: kin.label, gender: kin.gender }]
      injectUsable = true
    }
  }
  const pg = await personaGender(projectId, input)
  const fallback = eff.source === 'instance' || eff.source === 'unset'
  // 性别注入可用性闸（零供应商调用）：实例现配声线在候选集内或与候选同族对齐 =
  // 候选集与该端点实际可用集一致（非同族的目录外令牌不认可，不把可用声线换成未核实值）；
  // 实例未配音时仅认可型号级 profile 的候选（provider 级兜底枚举可能跨型号不通）。
  const genderVoice =
    fallback && injectUsable ? deriveGenderVoice(candidates, pg?.gender ?? null, instVoice) : null
  const genderBlocked: GenderBlocked | null =
    inst && pg && fallback && !genderVoice
      ? candidates.length === 0
        ? 'no_catalog'
        : !injectUsable
          ? 'unaligned'
          : 'no_gendered'
      : null
  return {
    hasTts: true,
    providerKey: inst?.providerKey ?? null,
    model: inst?.model ?? null,
    instanceVoice: inst?.voice ?? null,
    candidates,
    voice: eff.voice,
    source: eff.source,
    gender: pg?.gender ?? null,
    genderCharacter: pg ? pg.name : null,
    genderVoice,
    needsAck: fallback && !genderVoice,
    cloneIssue,
    audioBlocked,
    genderBlocked,
    modelScoped: candInfo.modelScoped,
    retirement,
  }
}

/** 启动闸判定：injectVoice=按人设性别注入的声线；error=需用户确认时的可执行指引（两者互斥，均 null=直接放行） */
export interface VoiceGateVerdict {
  injectVoice: string | null
  error: string | null
}

/** 克隆引用核验结论 → 成因短语（显式档核验与实例档破克隆拒绝共用，两口径措辞不漂移） */
function cloneIssueReason(issue: CloneIssue): string {
  return issue === 'malformed'
    ? '「clone:」前缀后必须是音色库条目数字 ID（如 clone:12），当前写法无法解析'
    : issue === 'not_ready'
      ? '在音色库中存在但尚未完成（克隆音色需状态就绪后才能配音）'
      : '在音色库中不存在'
}

/**
 * 显式档声线核验（run/项目/模板/步骤参数命中时的启动前判读，零供应商调用）：
 * - 非 ASCII：执行链按「无效声线令牌」静默丢弃并回落下层（instance 档），与「女声人设
 *   播出实例男声」同形的静默事故——不接受，报可读错误让用户改值；
 * - 目录有枚举却不含该值：付费提交只会在供应商侧换回一句裸 400，启动前对照候选拦截并列出候选；
 * - clone: 令牌不属端点枚举语义（ready 克隆由执行链克隆专属档换成供应商真实 voiceId），
 *   但按音色库核验：引用不存在/未完成/语法非法时克隆档会被整级跳过、静默回落下层默认声线，
 *   等同「指定了声音却被换掉还报成功」——启动前拒绝并给指引；核验结论由 resolveEffectiveVoice
 *   查音色库真源得出（cloneIssue），未核验的 clone 令牌不放行。
 * - 目录无枚举（自由文本音色供应商）：无对照真源，不判（放行是正确语义而非漏判）。
 */
export function checkExplicitVoice(info: VoiceInfo): string | null {
  const v = info.voice
  if (!v) return null
  // 型号已停服务：任何显式令牌发过去都是必然失败，先于取值形态核验绝对拒绝
  if (info.retirement) {
    return `配音端点无效：${info.retirement}。显式声线「${v}」发往已停服务的型号同样会被拒绝，不允许这样启动（修改位置：系统设置 → API 实例更换在服型号，或本集改用其它配音实例）。`
  }
  if (!/^[\x20-\x7e]+$/.test(v)) {
    return `显式声线「${v}」含非 ASCII 字符，供应商声线令牌不接受该写法，执行时将静默回落到默认实例声线（等于没指定）。请改用目录候选或供应商文档中的 ASCII 音色名（修改位置：项目设置 → 音频默认声线，或启动表单的本集声线覆盖）。`
  }
  if (v.startsWith(CLONE_REF_PREFIX)) {
    if (info.cloneIssue === 'ok') return null
    const reason = cloneIssueReason(info.cloneIssue ?? 'missing')
    return (
      `显式声线「${v}」${reason}。执行链会跳过该克隆引用并静默回落到下层默认声线` +
      `（等于指定了声音却被换成另一个），不允许这样启动。` +
      `请在音色库选择已就绪的克隆音色，或改用候选声线（修改位置：项目设置 → 音频默认声线，或启动表单的本集声线覆盖）。`
    )
  }
  if (info.candidates.length > 0 && !info.candidates.some((c) => c.value === v)) {
    const instDesc = `${info.providerKey ?? '?'}/${info.model ?? '?'}`
    const list = info.candidates.map((c) => (c.label && c.label !== c.value ? `${c.value}（${c.label}）` : c.value)).join('、')
    return `显式声线「${v}」不在配音端点 ${instDesc} 的候选声线内，提交会被供应商拒绝。候选：${list}。若确认该端点支持目录外音色，请改用候选值或在角色/项目层配置可核实的声线（修改位置：项目设置 → 音频默认声线，或启动表单的本集声线覆盖）。`
  }
  return null
}

/**
 * 新 run 启动闸：含配音步骤且声线将静默落到全局实例/未设置时，禁止无声放行。
 * 放行途径：任一显式声线（步骤/run/项目/模板默认）、性别推导注入、用户确认凭证
 * （_params.audio.ack_default=true，由启动表单勾选后传入）。
 * 显式声线本身也过核验（见 checkExplicitVoice），核验不过同样拒绝启动；
 * 实例档生效声线为已破克隆引用时确认通道同样不放行（确认对象无效，见 assertLaunchVoice 内注释）。
 * 本服务自身读取失败不拦截启动（解析噪音不误杀），执行链按原行为兜底。
 */
export async function assertLaunchVoice(
  projectId: number,
  template: Template,
  input: Record<string, unknown>,
): Promise<VoiceGateVerdict> {
  let info: VoiceInfo
  try {
    info = await resolveEffectiveVoice({ projectId, template, input })
  } catch (err) {
    // 降级放行是有意决定（解析噪音不误杀启动），但必须留痕：静默吞掉会让「男声又播出来了」无从回溯
    log.warn('声线闸解析失败，本次启动降级放行', { message: (err as Error)?.message ?? String(err) })
    return { injectVoice: null, error: null }
  }
  if (!info.hasTts) return { injectVoice: null, error: null }
  if (info.source !== 'instance' && info.source !== 'unset') {
    return { injectVoice: null, error: checkExplicitVoice(info) }
  }
  // run 级 _params 存在未过白名单的非法形态（容器为字符串/数组、非法声线值等）：闸门让位——
  // 注入/确认都建立在「解析后的合法参数」上，会对非法容器重建顶掉用户原写法（非法变成隐形成功），
  // 报错还会把白名单问题错位成声线缺失。建 run 链路的严格白名单按 bad_params 精确拒绝，闸不抢它的报错。
  // 判据与白名单同源，但只取形态档：退场准入同样让建 run 必拒，可它是「这一枚型号已停服」而不是
  // 「这份参数读不懂」——历史快照里一条已下线的视频型号不该把配音注入一起带停，故不参与本让位。
  // 批量入口阶段 A 已先跑同一校验，本让位只影响直启预闸的执行顺序。
  if (validateRunParams(input['_params'], 'shape').errors.length > 0) return { injectVoice: null, error: null }
  // 平台默认音频实例的型号已停服务：注入与确认都建立在「该端点还能出声」上——确认不能确认
  // 一个已停服务的型号，与「没有可确认的对象」同一判据，绝对拒绝（不给勾选放行通道）。
  if (info.retirement) {
    return {
      injectVoice: null,
      error:
        `${info.retirement}——平台默认音频实例已停服务，勾选确认不能放行一个不成立的端点。` +
        `请到系统设置 → API 实例改用在服型号并配置音色，或为本集显式选择在服端点支持的配音声线。`,
    }
  }
  if (info.genderVoice) return { injectVoice: info.genderVoice, error: null }
  // 配音池经能力过滤后为空（活跃音频行全是转写登记）：确认通道没有可确认的对象——
  // 勾选放行只会把配音请求发给转写端点，与「不得静默挑一个」同判据，绝对拒绝。
  if (info.audioBlocked) return { injectVoice: null, error: audioBlockedText(info.audioBlocked) }
  // 实例现配音色本身是已破的克隆引用：执行链会跳过 instance 档整体、静默改用供应商默认声线。
  // 「确认使用平台默认声线」确认的就是这个克隆——确认对象无效时确认通道不得放行（放行=被换声还报成功）；
  // ready 克隆引用不受影响：执行链真实换成该克隆的 voiceId，确认属知情沿用。
  if (info.cloneIssue && info.cloneIssue !== 'ok') {
    const instDesc = info.providerKey ? `${info.providerKey}/${info.model ?? '?'}` : '默认音频实例'
    return {
      injectVoice: null,
      error:
        `平台默认音频实例（${instDesc}）当前配置的声线「${info.voice}」${cloneIssueReason(info.cloneIssue)}。` +
        `执行链会跳过这个无效引用、改用供应商默认声线，确认使用的结果是被静默换声，不允许这样启动。` +
        `请先到系统设置 → API 实例修正该实例的默认声线，或为本集显式选择配音声线/在项目设置配置默认声线。`,
    }
  }
  const ack = validateRunParams(input._params).params.audio?.ack_default === true
  if (ack) {
    // 确认凭证的含义是「同意使用该端点的有效默认声线」，不是「同意把任何令牌发给任何模型」：
    // 型号级核实目录已判定实例现配音色与端点音色体系不符时，确认不放行（alloy 发给
    // CosyVoice2/qwen 这类必然 400 的假放行正是本闸要堵死的事故形态）。
    // provider 级兜底枚举不声称端点全集（allowCustom 供应商存在目录外真实音色），不参与该拒绝；
    // text 型网关目录候选为空 = 枚举未核实，同样不构成「集外」证据——拒绝只在候选非空时成立。
    const iv = info.instanceVoice
    if (iv && !iv.startsWith(CLONE_REF_PREFIX) && info.modelScoped && info.candidates.length > 0 && !info.candidates.some((c) => c.value === iv)) {
      const instDesc = `${info.providerKey ?? '?'}/${info.model ?? '?'}`
      const list = info.candidates
        .map((c) => (c.label && c.label !== c.value ? `${c.value}（${c.label}）` : c.value))
        .join('、')
      return {
        injectVoice: null,
        error:
          `「确认使用平台默认声线」未通过：平台默认音频实例（${instDesc}）当前配置的声线「${iv}」` +
          `不在该型号的核实音色目录内，提交会被供应商拒绝，勾选确认不能放行一个不成立的音色。` +
          `候选：${list}。请到系统设置 → API 实例修正该实例的音色，或在启动表单为本集显式选择候选声线。`,
      }
    }
    if (!iv) {
      // 完全没有平台默认音频实例：ack 按既有契约放行（执行侧 resolveAudioEndpoint 报未配置实例的可读指引），
      // 闸不在「无实例」场景新增语义——本闸收紧针对的是「有实例但音色对不上型号」。
      if (!info.providerKey) return { injectVoice: null, error: null }
      // 实例未配音色：确认的对象是「该模型的目录默认」——有核实默认则注入固化（执行按 run 档取值），
      // 无核实默认（未知型号、text 型网关音色）则响亮拒绝，不拿其它音色体系的令牌补位。
      const fb = resolveTtsVoice(info.providerKey, info.model ?? undefined, undefined)
      if (fb.voice) return { injectVoice: fb.voice, error: null }
      const instDesc = `${info.providerKey}/${info.model ?? '?'}`
      return {
        injectVoice: null,
        error:
          `「确认使用平台默认声线」未通过：${instDesc} 未配置音色，且该型号没有已核实的目录默认音色，` +
          `没有可确认的对象（未知型号与未核实音色集不能拿其它体系的音色补位）。` +
          `请到系统设置 → API 实例为该型号配置音色，或在启动表单显式选择配音声线。`,
      }
    }
    return { injectVoice: null, error: null }
  }
  const instDesc = info.providerKey
    ? `${info.providerKey}/${info.model ?? '?'}${info.instanceVoice ? `（当前默认声线 ${info.instanceVoice}）` : ''}`
    : '尚未配置默认音频实例'
  return {
    injectVoice: null,
    error:
      `该模板含配音步骤，但模板/项目/人设均未指定声线，且无法按人设性别推导出声线，` +
      `不允许静默使用平台默认声音（${instDesc}）。请在启动表单显式选择配音声线，` +
      `或勾选「确认使用平台默认声线」，或到项目设置中配置默认声线（settings.audio.voice）。`,
  }
}

/**
 * 把闸门推导的声线写入 run input 的 _params.audio.voice（原地修改）。
 * 直启与批量两条启动链路共用：注入即固化为集级覆盖，执行链按 run 档取值，
 * 后续项目设置变动不影响本集。仅应在 assertLaunchVoice 返回 injectVoice 后调用。
 */
export function applyGateVoiceInjection(input: Record<string, unknown>, voice: string): void {
  const p = isPlainObject(input['_params']) ? (input['_params'] as Record<string, unknown>) : {}
  const audio = isPlainObject(p.audio) ? (p.audio as Record<string, unknown>) : {}
  input['_params'] = { ...p, audio: { ...audio, voice } }
}
