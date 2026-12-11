/**
 * 宿主侧图像模型参考图能力表。
 * 能力分两层：kit 适配器的 referenceImages 只是传输层上限（该协议线有没有参考图通道），
 * 型号是否真的接收参考图由 kit 的型号级目录收窄（resolveImageModelCaps，按 baseUrl 网关主机生效；
 * 网关别名迁移成 openai_image 后主机名仍在端点里，型号事实不随实例键名丢失）。
 * 合成结果 unknown（通道存在、型号未核实）按通道尝试、由供应商显式拒绝，不静默丢图。
 * maxRefs/负向通道为宿主登记策略：型号码未给上限时落保守缺省 4，
 * 真实供应商上限按官方文档校准后逐条登记（探针只断言缺省与登记行为，不锁死供应商数值）。
 */
import {
  effectiveImageRefCap,
  getImageAdapter,
  resolveImageModelCaps,
  resolveImageRoute,
  type EndpointPin,
  type ImageModelCaps,
  type ImageRoute,
} from '../adapters/provider'
import { sanitizeErrorNote } from './error-note'

export interface ImageCaps {
  /** 两层合成后的能力：none=已证伪/传输层无通道；base64=型号已核实收图；unknown=未核实（按通道尝试） */
  refStatus: 'none' | 'base64' | 'unknown'
  /** 该模型能否实际接收参考图（refStatus !== 'none'，绝不抛穿）；解析失败按不支持处理，失败原因另记入 notes 留痕 */
  supportsRefs: boolean
  /** 参考图上限：型号级目录值优先，缺省落宿主登记策略/保守缺省（用于在总量内收紧取用） */
  maxRefs: number
  /** 是否走 kit extra 负向提示词通道（ComfyUI / Kling） */
  supportsNegativePrompt: boolean
  /** 本轮实际出图型号：请求侧指定值优先，缺省取端点配置值（供提示词语言闸与快照溯源；两者皆空为 null） */
  model: string | null
  /** 提示词语言能力：en-only = 已实证只认英文（中文提示词会产出与描述无关的画面）；unknown = 未登记，不拦截 */
  promptLanguage: 'en-only' | 'unknown'
  /** 面向日志与快照的能力说明（为何取该上限） */
  notes: string[]
  /**
   * 路由一致性判定：非 null 即应拒绝执行——目录已登记的型号没有任何活跃实例声明它。
   * 表外型号（中转站自定型号）为 null：未核实不拦。
   */
  routingError: string | null
}

/** 未登记模型的保守参考图上限（宿主总量之内收紧，避免越界发送被供应商拒绝） */
export const DEFAULT_MAX_REFS = 4

/**
 * 已实证只认英文提示词的型号族。
 * BLACK FOREST LABS FLUX（经 Pollinations 网关）对中文提示词（短到「一只红苹果放在白色桌面上」）
 * 会产出与描述无关的古风插画——同端点同型号换英文提示词即恢复正常，故登记为 en-only。
 * 只登记已实证的族；未登记一律放行，宁可漏拦也不误杀。
 */
const EN_ONLY_MODEL = /flux/i

/** 中日韩文字判定：提示词里出现即视为含中文成分（标点与数字不触发） */
const CJK_TEXT = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/g

/**
 * 中文占比阈值：中文字符数 / 字母数字总数。
 * 只认英文的型号对「中文为主」的提示词会整段跑偏（已实证：中文场景描述出一张无关古风插画）；
 * 但英文主提示词尾部混入中文锚定（角色外貌、负向词）仍能正确出图（已实证），
 * 因此按占比而不是「出现即拦」，避免误杀英文分镜 + 中文锚定的正常链路。
 */
const CJK_DOMINANT_RATIO = 0.3

function cjkRatio(text: string): number {
  const cjk = text.match(CJK_TEXT)?.length ?? 0
  if (cjk === 0) return 0
  const letters = text.replace(/[^\p{L}\p{N}]/gu, '').length
  return letters === 0 ? 0 : cjk / letters
}

interface CapEntry {
  provider: RegExp
  maxRefs: number
  note: string
}

/** 供应商上限登记表：保守起步为空——空表时全部落到 DEFAULT_MAX_REFS，逐条按官方文档校准后再登记 */
const CAP_TABLE: CapEntry[] = []

/** kit extra.negative_prompt 透传白名单（对齐 kit catalog/extra-params 实际行为：ComfyUI / Kling） */
const NEGATIVE_PROMPT_PROVIDERS = ['comfy', 'kling']

/**
 * 能力解析失败的说明前缀。
 * 端点未配置 / 适配器未注册 与「该模型确实不支持参考图」在 kit 取值上都落为空，若不落痕就会被压成
 * 同一个 supportsRefs:false，事后既看不出是宿主配置缺失、也看不出是供应商能力不足。
 * 因此失败分支把脱敏截断后的失败原因写进 notes（以该前缀开头），随任务参数快照留档，供日志与审计区分两种成因。
 * 脱敏/压平/截断的共享口径见 error-note.ts（与一致性评分失败说明同一家族）。
 */
export const CAPS_FAILURE_NOTE_PREFIX = '图像端点/适配器解析失败'

/**
 * 本次能力解析是否走了失败降级（而非供应商真实声明不支持）：命中则返回该失败说明原文，否则返回 null。
 * 判据两条同时成立——supportsRefs 为假，且 notes 里有以解析失败前缀开头的说明（只有 catch 分支会写）。
 * 调用方据此在运行日志里把「宿主配置缺失」与「供应商能力不足」分开陈述。
 */
export function capsResolutionFailure(caps: ImageCaps): string | null {
  if (caps.supportsRefs) return null
  return caps.notes.find((note) => note.startsWith(CAPS_FAILURE_NOTE_PREFIX)) ?? null
}

/**
 * 能力静态判定（纯同步，不触达端点/网络）：型号码给了上限用目录值，否则命中登记表用登记值，未命中取保守缺省。
 * 负向通道仅由供应商键是否含白名单项决定。
 * notes 里必须写清负向词的生效通道（记录而非静默）：产品对两种供应商都把「必须剔除：」段注进提示词，
 * 差别只在供应商是否有原生字段可用——谎称已路由到供应商字段会让排查负向词失效时找错地方。
 */
export function capsForProvider(
  providerKey?: string,
  model?: string,
  modelCaps?: ImageModelCaps | null,
): { maxRefs: number; supportsNegativePrompt: boolean; notes: string[] } {
  const key = (providerKey ?? '').toLowerCase()
  const supportsNegativePrompt = NEGATIVE_PROMPT_PROVIDERS.some((token) => key.includes(token))
  const negativeNote = supportsNegativePrompt
    ? '该供应商有原生负向提示词字段（kit extra 透传白名单），产品当前仍统一走提示词锚点通道下发负向词'
    : '该供应商无原生负向提示词字段，负向词经提示词锚点（必须剔除：）生效，非供应商字段'
  if (modelCaps) {
    const note = modelCaps.maxRefs != null
      ? `型号参考图上限 ${modelCaps.maxRefs} 张：${modelCaps.evidence}`
      : `型号参考图上限未公布：取宿主保守缺省 ${DEFAULT_MAX_REFS} 张`
    return { maxRefs: modelCaps.maxRefs ?? DEFAULT_MAX_REFS, supportsNegativePrompt, notes: [note, negativeNote] }
  }
  const entry = CAP_TABLE.find((e) => e.provider.test(key))
  if (entry) return { maxRefs: entry.maxRefs, supportsNegativePrompt, notes: [entry.note, negativeNote] }
  const label = providerKey ? `未登记模型：${providerKey}${model ? `/${model}` : ''}` : '未登记模型'
  return { maxRefs: DEFAULT_MAX_REFS, supportsNegativePrompt, notes: [`${label}：参考图上限取保守缺省 ${DEFAULT_MAX_REFS}，实际以供应商文档为准`, negativeNote] }
}

/**
 * 解析一次图像出图所用模型的真实参考图能力。
 * 传输层上限走 kit 适配器，型号事实走 kit 目录（按端点 baseUrl 的网关主机生效），两层合成见 effectiveImageRefCap；
 * 端点解析/适配器取值任一异常都降级为不支持（不阻断主线、不抛穿），
 * 并把清洗过的失败原因作为一条 notes 说明留在结果里（去凭据、限长度，供参数快照与运行日志区分「配置缺失」与「供应商能力不足」）；
 * providerKey 判定优先用入参，缺省回落到解析出的端点供应商键；pin 用于断点续跑时锁定同一实例（与出图请求共用同一份配置）。
 * model 优先用入参：ai-image 把同一个值原样发给 buildImageRequest，请求侧覆盖值就是本轮真正出图的型号；
 * 端点配置值只在入参缺省时生效。语言能力与快照若跟着端点值走，会在「实例配 flux、模板指定别的型号」时
 * 把闸挂到错误的型号上（既可能误拦中文提示词，也可能漏拦真正只认英文的型号）。
 */
export async function resolveImageCaps(providerKey?: string, model?: string, pin?: EndpointPin): Promise<ImageCaps> {
  let ceiling: 'none' | 'base64' = 'none'
  let capsProviderKey = providerKey
  let resolvedModel: string | null = String(model || '').trim() || null
  let modelCaps: ImageModelCaps | null = null
  let failureNote: string | null = null
  let route: ImageRoute | null = null
  try {
    route = await resolveImageRoute(providerKey, model, pin)
    const endpoint = route.endpoint
    ceiling = getImageAdapter(endpoint.providerKey).referenceImages ?? 'none'
    capsProviderKey = providerKey ?? endpoint.providerKey
    resolvedModel = resolvedModel ?? endpoint.model ?? null
    if (resolvedModel) modelCaps = resolveImageModelCaps(resolvedModel, endpoint.baseUrl)
  } catch (err) {
    // 端点缺失/适配器未注册：视为不支持参考图，交由纯文本锚定降级，不影响入队；清洗过的原因进 notes 留痕
    failureNote = `${CAPS_FAILURE_NOTE_PREFIX}：${sanitizeErrorNote((err as Error).message)}，按不支持参考图处理`
  }
  const refStatus = effectiveImageRefCap(ceiling, modelCaps)
  const { maxRefs, supportsNegativePrompt, notes: policyNotes } = capsForProvider(capsProviderKey, model, modelCaps)
  const notes = [...policyNotes]
  if (refStatus === 'unknown') {
    notes.push(`型号「${resolvedModel ?? '未配置'}」的参考图能力未核实：按传输层通道尝试，供应商拒绝时显式报错（不静默丢图）`)
  } else if (refStatus === 'none' && modelCaps) {
    notes.push(`型号「${resolvedModel ?? '未配置'}」不接收参考图：${modelCaps.evidence}`)
  }
  if (route && (route.matchedBy === 'config-model' || route.matchedBy === 'catalog-host')) {
    const by = route.matchedBy === 'config-model' ? '实例配置型号' : '网关目录声明'
    notes.push(`显式型号「${resolvedModel ?? ''}」按${by}路由到实例 #${route.endpoint.configId}`)
  }
  const promptLanguage: ImageCaps['promptLanguage'] = EN_ONLY_MODEL.test(String(resolvedModel ?? '')) ? 'en-only' : 'unknown'
  return {
    refStatus,
    supportsRefs: refStatus !== 'none',
    maxRefs,
    supportsNegativePrompt,
    model: resolvedModel,
    promptLanguage,
    notes: failureNote ? [...notes, failureNote] : notes,
    routingError: routingIssueOf(route, model),
  }
}

/** kit 未导出目录主机集合，只能拿一个已知主机向 kit 问一次「该型号是否登记在目录里」，不按型号名猜厂商 */
const GATEWAY_CATALOG_HOST = 'gen.pollinations.ai'

function hostOf(baseUrl?: string): string {
  const raw = String(baseUrl || '').trim()
  if (!raw) return ''
  try {
    return new URL(raw.includes('://') ? raw : `https://${raw}`).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/** 路由一致性闸：型号已登记却没有任何活跃实例声明它时返回可执行错误；未显式指定型号与表外型号都不拦 */
function routingIssueOf(route: ImageRoute | null, model?: string): string | null {
  const wanted = String(model ?? '').trim()
  if (!route || !wanted || route.matchedBy !== 'none') return null
  if (resolveImageModelCaps(wanted, `https://${GATEWAY_CATALOG_HOST}`) === null) return null
  const landed = `${route.endpoint.providerKey} @ ${hostOf(route.endpoint.baseUrl) || '未知主机'}`
  return (
    `型号「${wanted}」只在网关目录（${GATEWAY_CATALOG_HOST}）登记，当前解析到的图像实例（${landed}）不声明该型号，` +
    `请求已在提交前拦截；请在 AI 配置中启用 base_url 指向 ${GATEWAY_CATALOG_HOST} 的图像实例，或改用当前实例可用的型号`
  )
}

/**
 * 提示词语言闸：型号登记为 en-only 而提示词以中文为主（中文占比 ≥ 阈值）时返回可执行错误说明，否则 null。
 * 不拦会造成静默失败——中文为主的提示词不会报错，只会产出一张与描述无关的画面，用户要到审片才发现跑偏。
 */
export function promptLanguageIssue(prompt: string, caps: ImageCaps): string | null {
  if (caps.promptLanguage !== 'en-only') return null
  if (cjkRatio(prompt) < CJK_DOMINANT_RATIO) return null
  return (
    `当前图像模型「${caps.model ?? '未配置'}」只接受英文提示词，中文为主的提示词会生成与描述无关的画面（已实证）。` +
    `请改用支持中文的图像实例，或把 image_prompt 改写为英文后重跑`
  )
}
