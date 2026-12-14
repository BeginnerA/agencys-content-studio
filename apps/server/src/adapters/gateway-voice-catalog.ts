/**
 * 网关逐型号声线目录真源（本仓自建）。
 *
 * 背景：@agencys/ai-provider-kit 2.x 删除了 OpenAI 兼容网关的逐型号音色目录（硅基流动
 * CosyVoice2 八字色、Pollinations qwen-audio-3.0 十二音色等），只剩 provider 级 OpenAI 六音色 +
 * 默认 alloy——「非 OpenAI 音色体系的模型拿到 alloy」的静默错声因此复活（女主人设播男声、
 * 提交被供应商 400）。kit 目录按 provider 键组织，而库内网关行的 provider_key 已归一为
 * openai_audio，宿主无法只修键名，必须按 model 命中。本模块是被删目录的单一真源：
 * 1.1.0 快照口径打底，2026-12-12 按网关在线 models 目录逐型号复核——qwen 系旧登记的
 * 「qwen/* 通配」是被推翻的归属（12 音色只属 qwen/qwen-audio-3.0-tts-flash），已拆为逐型号精确登记：
 * - 命中规则：只按 model 串命中（型号名本身是事实），provider 键不作入口——归一后的
 *   openai_audio 网关行与历史 siliconflow_audio / pollinations_audio 形态同判；登记一律用
 *   锚定的完整型号名，不用命名空间通配（通配会把 A 型号的音色目录错配给 B 型号）；
 * - 存库形态：CosyVoice2 为「{实际模型}:{音色}」完整串（SiliconFlow 协议要求前缀）；
 *   qwen-audio-3.0 为裸令牌（加「模型:音色」前缀会被网关 400 Invalid voice 拒绝）；
 * - 默认值：模型级（CosyVoice2 → {model}:alex；qwen-audio-3.0 → longanhuan_v3.6），
 *   绝不回落 openai_audio 的 provider 级 alloy；
 * - 性别标注：CosyVoice2 八字色 label 保留官方「男声/女声」字样（parseVoiceGender
 *   据此推导）；qwen-audio-3.0 十二音色 label 即令牌、无性别事实（在线目录与 1.1.0 快照同）——
 *   保持 null，禁止按名字猜性别；
 * - 宁缺勿错：elevenlabs/ hexgrad/ qwen/qwen3-tts-flash qwen/qwen-audio-3.1-tts-flash
 *   等音色集未核实（2026-12-12 在线复核）的网关型号登记为文本型（无枚举、无默认，须显式配置）；
 *   0.6.0 独有的 Cherry 等旧口径条目不取；
 * - 退役/停售：本目录不承载任何退场事实——目录条目没有私有退场字段，也没有第二份名单。
 *   退场判定在读取时按全域表（adapters/model-retirement）的精确命中派生（retired 才拒），
 *   gatewayVoiceRetirement / gatewayVoiceRetirementMessage 与该表永远同源同刻；
 *   命中退场一律响亮拒绝（无候选、无默认、兼容性判定与面板标注同形），不设「可确认放行」通道
 *   ——确认不能确认一个已停服务的型号。
 *
 * 消费面：voice-effective 候选/启动闸、services/tts 的 resolveTtsVoice 宿主覆写、
 * 执行链末级兜底（pipeline/actions/tts 与 synthSpeech 的 alloy 位）、
 * 设置页扩展参数出口（routes/api-configs extra-schema 的 overlayGatewayVoiceSchema）。
 * kit 仍持有的目录（百炼/OpenAI/火山/MiniMax/Google）不在本模块复制，避免双真源漂移。
 */
import type { ExtraField } from '@agencys/ai-provider-kit'
import { modelRetirementOf, type ModelRetirementEntry } from './model-retirement'

/** 网关声线条目：value 为存库形态（{model} 占位按实例实际型号拼接）；label 保留性别等官方标注字样 */
export interface GatewayVoiceOption {
  value: string
  label: string
}

/**
 * 网关逐型号声线 profile（还原 kit 1.1.0 AUDIO_VOICE_PROFILES 的网关段，2026-12-12 在线复核）：
 * - enum：已核实音色集（含默认，默认必为集内值）；
 * - text：供应商真实支持但枚举未核实 → 无候选、无默认，须显式填写；
 * - retirement：只读指针——gatewayVoiceProfile 读取时按全域退场表派生，目录静态登记本身
 *   不含退场维度；命中即在服事实失效（候选/默认/help 走拒绝形态，见 gatewayVoiceProfile）。
 */
export interface GatewayVoiceProfile {
  match: RegExp
  kind: 'enum' | 'text'
  voices: GatewayVoiceOption[]
  /** 存库模板（可含 {model} 占位）；null = 无已核实默认，不得拿其它音色体系的令牌补位 */
  defaultVoice: string | null
  help: string
  retirement?: ModelRetirementEntry
}

/** {model} 占位拼接：存模板解析为实例实际模型的完整串（SiliconFlow「模型:音色」形态） */
export function composeGatewayVoice(template: string, model: string): string {
  return template.replace('{model}', model)
}

const GATEWAY_VOICE_PROFILES: GatewayVoiceProfile[] = [
  {
    // 硅基流动官方《语音合成》文档：CosyVoice2-0.5B 系统预置 8 音色，使用时需加模型名前缀
    match: /^FunAudioLLM\/CosyVoice2-0\.5B/i,
    kind: 'enum',
    voices: (
      [
        ['alex', '沉稳男声'],
        ['benjamin', '低沉男声'],
        ['charles', '磁性男声'],
        ['david', '欢快男声'],
        ['anna', '沉稳女声'],
        ['bella', '激情女声'],
        ['claire', '温柔女声'],
        ['diana', '欢快女声'],
      ] as [string, string][]
    ).map(([v, d]) => ({ value: '{model}:' + v, label: `${v}（${d}）` })),
    defaultVoice: '{model}:alex',
    help: '官方系统预置 8 音色；选后自动拼为「模型:音色」存库（实名认证后亦可上传克隆音色，那类 uri 请在高级透传手填）',
  },
  {
    // Pollinations 网关，2026-12-12 在线 models 目录复核：qwen/qwen-audio-3.0-tts-flash 的
    // voices 字段声明 12 项 CosyVoice 系令牌；label 即令牌、无性别事实——不得从名字猜性别，
    // 性别注入对该族天然关闭。旧登记用「qwen/*」通配把本目录错配给整个命名空间，已拆为逐型号锚定。
    match: /^qwen\/qwen-audio-3\.0-tts-flash$/i,
    kind: 'enum',
    voices: [
      'loongeva_v3.6',
      'loongjohn',
      'loongmary',
      'longanfengyue',
      'longanyuanfei',
      'longanlingxi',
      'longanxiaoxin',
      'longanhuan_v3.6',
      'longjielidou_v3.6',
      'longpaopao_v3.6',
      'longhuohuo_v3.6',
      'longchuanshu_v3.6',
    ].map((v) => ({ value: v, label: v })),
    defaultVoice: 'longanhuan_v3.6',
    help: '网关模型目录 voices 字段登记的音色（2026-12-12 在线核实）；SiliconFlow 风「模型:音色」会被拒（400 Invalid voice）',
  },
  {
    // Pollinations 网关，2026-12-12 在线 models 目录复核：qwen/qwen3-tts-flash 的目录未声明
    // voices 字段——枚举无从核实，绝不借用 3.0 的 12 令牌（那是另一型号的归属）
    match: /^qwen\/qwen3-tts-flash$/i,
    kind: 'text',
    voices: [],
    defaultVoice: null,
    help: '该型号在线目录未声明音色集（2026-12-12 核实），须显式填写音色名；错误音色会在连通测试/预检暴露',
  },
  {
    // Pollinations 网关，2026-12-12 在线 models 目录复核：qwen/qwen-audio-3.1-tts-flash 的目录未声明
    // voices 字段——12 枚令牌只核实属 3.0，绝不按家族名相近推给 3.1（无斜杠裸名是百炼专用接口形态，
    // 不属网关命名空间，本目录零作用面，id=32 女声链不受影响）
    match: /^qwen\/qwen-audio-3\.1-tts-flash$/i,
    kind: 'text',
    voices: [],
    defaultVoice: null,
    help: '该型号在线目录未声明音色集（2026-12-12 核实），须显式填写音色名；不得借用 3.0 的枚举',
  },
  {
    // ElevenLabs 独立 voice 体系（非 OpenAI 枚举），音色集未核实 → 不猜枚举、不配默认
    match: /^elevenlabs\//i,
    kind: 'text',
    voices: [],
    defaultVoice: null,
    help: 'ElevenLabs 音色为独立 voice 体系（非 OpenAI 枚举），枚举未核实，请显式填写',
  },
  {
    // Kokoro（hexgrad）音色集未核实 → 不猜枚举、不配默认
    match: /^hexgrad\//i,
    kind: 'text',
    voices: [],
    defaultVoice: null,
    help: 'Kokoro 音色集未核实，请显式填写（错误音色会在连通测试/预检暴露）',
  },
]

/**
 * 退场判定为调用时派生：全域表 model-retirement 是唯一名单（本模块不持有第二份投影），
 * 命中「已停服务（retired）」才算退场；scheduled/unconfirmed 不进硬拒绝。
 * 探针注入合成条目直接改全域表（建删同源，断言完即复原）。
 */
function findRetirement(m: string): ModelRetirementEntry | null {
  const r = modelRetirementOf(m)
  return r && r.kind === 'retired' ? r : null
}

/** 按型号命中退场事实（全域表派生）；在服/非网关/未登记型号 → null */
export function gatewayVoiceRetirement(model: string | undefined): ModelRetirementEntry | null {
  const m = (model ?? '').trim()
  return m ? findRetirement(m) : null
}

/** 退场响亮拒绝文案（闸/预检/连通测试/面板共用措辞，判定事实仍在目录单点）；在服 → null */
export function gatewayVoiceRetirementMessage(model: string | undefined): string | null {
  const m = (model ?? '').trim()
  const r = m ? findRetirement(m) : null
  if (!r) return null
  return (
    `型号「${m}」已于 ${r.serviceEnd} 停止服务` +
    (r.newPurchaseUntil ? `（${r.newPurchaseUntil} 起停止新购）` : '') +
    '，音色配置无效，请改用其它在服型号'
  )
}

/** 命中退场即返回拒绝形态 profile（无候选、无默认、help 点明停服务）——候选/默认/兼容判定/面板自动继承 */
function retiredProfile(m: string, r: ModelRetirementEntry): GatewayVoiceProfile {
  return {
    match: /$^/,
    kind: 'enum',
    voices: [],
    defaultVoice: null,
    help: gatewayVoiceRetirementMessage(m) ?? '',
    retirement: r,
  }
}

/** 按型号命中网关声线 profile；已停服务 → 退场拒绝形态；未命中 → null（交回 kit 目录链路） */
export function gatewayVoiceProfile(model: string | undefined): GatewayVoiceProfile | null {
  const m = (model ?? '').trim()
  if (!m) return null
  const ret = findRetirement(m)
  if (ret) return retiredProfile(m, ret)
  return GATEWAY_VOICE_PROFILES.find((p) => p.match.test(m)) ?? null
}

/** 实例模型的核实候选（{model} 已按实际型号拼接）；text 型或未登记 → 空数组；非网关型号 → null（区别于「网关型号但无枚举」） */
export function gatewayVoiceCandidates(
  model: string | undefined,
): GatewayVoiceOption[] | null {
  const p = gatewayVoiceProfile(model)
  if (!p) return null
  if (p.kind !== 'enum') return []
  const m = (model ?? '').trim()
  return p.voices.map((v) => ({ value: composeGatewayVoice(v.value, m), label: v.label }))
}

/** 实例模型的目录默认声线（已拼接）；无已核实默认（text 型/未登记）→ null，调用方据此响亮缺声而非补 alloy */
export function gatewayVoiceDefault(model: string | undefined): string | null {
  const p = gatewayVoiceProfile(model)
  if (!p?.defaultVoice) return null
  return composeGatewayVoice(p.defaultVoice, (model ?? '').trim())
}

/** OpenAI 官方语音型号族（tts-1* / gpt-4o*tts）——alloy 等 OpenAI 六/十一音色属这些体系的合法值 */
export function isOpenAiVoiceModel(model: string | undefined): boolean {
  const m = (model ?? '').trim()
  return /^tts-1/i.test(m) || /gpt-4o.*tts/i.test(m)
}

/**
 * 已知非 OpenAI 音色体系的网关型号：命中本目录，或「机构/型号」命名空间形态
 * （OpenAI 官方语音型号从不带 '/'）。本判定面供探针与目录消费方核对；执行链的
 * alloy 补位拦截在 resolveTtsVoice 宿主覆写中以「目录命中优先 + isOpenAiVoiceModel」
 * 表达——口径更宽（openai_audio 键下任何非 OpenAI 官方族型号都不补 alloy，含无斜杠未知型号）。
 */
export function isNonOpenAiVoiceModel(model: string | undefined): boolean {
  const m = (model ?? '').trim()
  if (!m) return false
  return gatewayVoiceProfile(m) !== null || /^[A-Za-z0-9._-]+\//.test(m)
}

/**
 * 网关型号 + 已配置声线的兼容性判定（预检响亮 voice_incompatible 的素材）：
 * - qwen 系收到「模型:音色」形态 → 网关按 400 Invalid voice 拒绝（1.1.0 目录实测事实）；
 * - enum 型目录收到集外值（如 qwen 收到 alloy、CosyVoice2 收到裸 alex）→ 供应商侧裸 400。
 * 兼容/无法判定 → null。
 */
export function gatewayVoiceConfigIssue(
  model: string | undefined,
  configured: string,
): string | null {
  const m = (model ?? '').trim()
  const v = (configured ?? '').trim()
  const p = gatewayVoiceProfile(m)
  if (!p || !v) return null
  // 退场优先于一切形态判定：型号已停服务，任何音色（含「模型:音色」前缀与集外值）都发不出去
  if (p.retirement) return `配音无法下发：${p.help}`
  if (p.kind === 'enum' && v.includes(':') && !v.startsWith(`${m}:`)) {
    return `声线「${v}」是「模型:音色」拼接形态，但型号与令牌前缀不符或该端点不吃此形态（网关会 400 Invalid voice）；${p.help}`
  }
  if (p.kind === 'enum') {
    const inSet = p.voices.some((o) => composeGatewayVoice(o.value, m) === v)
    if (!inSet) {
      const list = p.voices.map((o) => o.label).join('、')
      return `声线「${v}」不在型号 ${m} 的已核实音色目录内，提交会被供应商拒绝。候选：${list}`
    }
  }
  return null
}

/**
 * 设置页扩展参数出口的宿主叠加（不改 kit）：型号命中网关目录时，voice 字段按模型级事实改写——
 * enum 型给核实候选 + 模型默认（替换 kit provider 级 OpenAI 六音色 + alloy 假默认），
 * text 型给显式填写文本框（不给可选项与默认）。否则「qwen 实例收到 alloy」会在 UI 里以
 * 「官方默认」姿态复活。只动 voice 键，其余字段原样；非网关型号不干预。
 */
export function overlayGatewayVoiceSchema(fields: ExtraField[], model: string | undefined): ExtraField[] {
  const p = gatewayVoiceProfile(model)
  if (!p) return fields
  const m = (model ?? '').trim()
  const retired = !!p.retirement
  // 逐字段显式覆盖（含清空）：kit 原字段的 allowCustom/placeholder 等形态残留会让目录外值在 UI 里像合法输入
  const voice: Partial<ExtraField> = retired
    // 已停服务不给任何可选/可填姿态，help 显式标注退场日期——候选面板不得静默列出
    ? { label: '音色', type: 'text', placeholder: '该型号已停止服务，请改用其它在服型号', options: undefined, default: undefined, allowCustom: undefined, help: p.help }
    : p.kind === 'enum'
    ? { label: '音色', type: 'select', options: gatewayVoiceCandidates(m) ?? [], default: gatewayVoiceDefault(m) ?? undefined, placeholder: undefined, allowCustom: undefined, help: p.help }
    : { label: '音色', type: 'text', placeholder: '音色名 / voice id（枚举未核实，须显式填写）', options: undefined, default: undefined, allowCustom: undefined, help: p.help }
  const has = fields.some((f) => f.key === 'voice')
  return has
    ? fields.map((f) => (f.key === 'voice' ? ({ ...f, ...voice, key: 'voice' } as ExtraField) : f))
    : [({ key: 'voice', ...voice } as ExtraField), ...fields]
}
