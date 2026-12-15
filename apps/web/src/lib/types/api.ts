export interface ProviderConfigLite {
  id: number
  name: string
  serviceType: string
  model: string
  credentialId?: number | null
  isDefault: boolean
  isActive: boolean
  /** 编辑回显：自定义端点（GET /api-configs 提供；未设置为 null/undefined） */
  baseUrl?: string | null
  /** 编辑回显：Key 脱敏尾 4 位（未配置密钥为 null/undefined） */
  apiKeyMasked?: string | null
  /** 编辑回显：实例扩展参数（供适配器透传，如火山 TTS 的 resource_id；后端默认 {}） */
  extra?: Record<string, unknown> | null
  /** 实例级定价 JSON */
  pricing?: Record<string, number> | null
}

/**
 * 视频实例「轻松创作能力声明」（存于 extra.creationCapabilities）。
 * 与服务端 preflight 的 videoCapabilitiesSchema 严格对齐：verified 恒为 true（勾选即声明已核实），
 * 字段缺一不可，且 model 必须与实例所选模型一字不差，否则预检拒绝执行（不猜测、不静默降级）。
 */
export interface VideoCreationCapabilities {
  model: string
  verified: true
  modes: Array<'i2v' | 't2v'>
  durations: number[]
  aspectRatios: Array<'9:16' | '16:9' | '1:1'>
  /**
   * 画质档，可缺省：只认 WxH 像素尺寸或请求体不读该字段的通道没有档位可声明。
   * 取值域不在此抄写——由 GET /api-configs/video-caps 的 resolutionDomain 给出（canonical 小写档形）。
   */
  resolution?: string
}

/** 分辨率的真实消费形态：档位 / 只认 WxH 像素串 / 请求体压根不读 */
export type VideoResolutionConsumption = 'tier' | 'wh' | 'ignored'

/**
 * 视频模型能力单一真源表只读查询结果（GET /api-configs/video-caps）。
 * supported=true 时 caps 为平台背书档位（Tier A）——前端据此自动预填、免用户手填核实；
 * supported=false（如 siliconflow / 未知供应商）时前端回退到手填声明表单。
 * resolutionDomain / resolutionConsumption 无论命中与否都返回：前者是档位唯一值域，
 * 后者决定这条通道该不该有画质字段（缺档位不等于漏填）。
 */
export interface VideoModelCaps {
  modes: Array<'i2v' | 't2v'>
  durations: number[]
  aspectRatios: Array<'9:16' | '16:9' | '1:1'>
  /** 该模型背书档位集（canonical 小写）；不按档位消费的端点为空数组 */
  resolutions: string[]
  defaultDuration: number
  defaultResolution: string | null
}

export interface VideoCapsResult {
  supported: boolean
  providerKey: string
  model: string
  caps?: VideoModelCaps
  resolutionDomain: string[]
  resolutionConsumption: VideoResolutionConsumption
}

/**
 * 模型参考定价（Tier A，服务端定价真源表解析结果）。
 * prices 按计价单位索引（元/百万 token、元/张、元/秒、元/千字符），与实例 apiConfigs.pricing 同口径；
 * source 为供应商公开定价页锚点 + 口径说明，供前端「为何是这个值」提示。
 */
export interface ModelPricing {
  prices: Partial<
    Record<'tokens_in' | 'tokens_out' | 'image' | 'second' | 'char', number>
  >
  source: string
}

/**
 * GET /api-configs/model-suggest 响应：跨通道「选中即生成」Tier A 建议。
 * supported=是否有任一可自动带出的信息（参考定价 / 视频能力 / 默认通道建议）；
 * pricing 命中即预填（全通道），caps 仅视频命中（复用），suggestDefault=该类型当前无实例。
 */
export interface ModelSuggestResult {
  supported: boolean
  serviceType: string
  providerKey: string
  model: string
  pricing?: ModelPricing
  caps?: VideoModelCaps
  suggestDefault?: boolean
}

export interface ApiProvider {
  key: string
  name: string
  serviceType: 'llm' | 'image' | 'video' | 'audio' | 'music'
  vendor: string | null
  description: string
  defaultUrl: string | null
  presetModels: string[]
  isActive: boolean
  /** 是否支持「测试连接」：llm/image/audio 恒 true；video 仅具备连通探针的供应商为 true（其余需真实 run 验证） */
  testable: boolean
  configs: ProviderConfigLite[]
}

export interface ApiConfig {
  id: number
  providerKey: string
  serviceType: string
  credentialId: number | null
  credentialVendor: string | null
  credentialName: string | null
  name: string
  baseUrl: string | null
  apiKeyRef: string | null
  apiKeyMasked: string | null
  model: string | null
  extra: Record<string, unknown>
  pricing: Record<string, number>
  priority: number
  isDefault: boolean
  isActive: boolean
  createdAt: number
  updatedAt: number
}

/** 密钥保管条目（厂商/网关级，API Key 只配一次） */
export interface VendorCredential {
  id: number
  vendor: string
  name: string
  baseUrl: string | null
  apiKeyMasked: string
  hasKey: boolean
  extra: Record<string, unknown>
  isActive: boolean
  /** 条目来源：seed=内置厂商（页面删除为软删，不重启复活）；user=用户自建（可物理删） */
  source: 'seed' | 'user'
  configCount: number
  createdAt: number
  updatedAt: number
}

/**
 * 在线模型目录条目（fetch-models 归一结果）。
 * pricing 仅供应商接口明确返回且可归一时给出（阿里百炼 LLM 走 DashScope 原生带价口）；
 * 给不了则缺席 → 前端回落 model-suggest 核实表 / 手填 / 未计价（绝不猜价）。context 供展示，不参与计价。
 */
export interface ModelEntry {
  id: string
  name?: string
  pricing?: ModelPricing
  context?: { input?: number; output?: number }
}

/** POST /api-configs/fetch-models 响应：在线目录（含参考定价 ModelEntry[]）/ 预置回退 */
export interface FetchModelsResult {
  models: ModelEntry[]
  source: 'live' | 'preset'
  note?: string
}

/**
 * 扩展参数单一真源字段描述（GET /api-configs/extra-schema）。
 * 服务端经 @agencys/ai-provider-kit 目录逐条登记（仅核实事实，不猜）；前端据此按供应商动态渲染
 * 结构化表单（替代裸 JSON 天书框）。type 决定控件：select 下拉 / boolean 开关 / number 数字 /
 * text 文本 / url-list 多行 URL / json 对象。default 为 Tier A 预填（用户可覆盖），required 标必填。
 */
export type ExtraFieldType =
  'text' | 'select' | 'boolean' | 'number' | 'url-list' | 'json'
export interface ExtraFieldOption {
  value: string
  label: string
}
export interface ExtraField {
  key: string
  label: string
  type: ExtraFieldType
  options?: ExtraFieldOption[]
  default?: string | number | boolean | string[] | Record<string, unknown>
  required?: boolean
  /** select 是否「可选可输」（datalist）：候选为核实常用款，仍允许手输目录外当前/克隆值（如火山 speaker） */
  allowCustom?: boolean
  placeholder?: string
  help?: string
}

/** GET /api-configs/extra-schema 响应 */
export interface ExtraSchemaResult {
  providerKey: string
  serviceType: string
  fields: ExtraField[]
}

// ===== 音色库（声音克隆） =====

/** 克隆音色行（voice_clones；meta 为供应商留痕 JSON 字符串） */
export interface VoiceCloneItem {
  id: number
  /** 音色名（唯一；引用令牌 clone:{id} 按 id 定位） */
  name: string
  providerKey: string
  /** 克隆目标模型（合成必须同模型，服务端 cloneEndpoint 自动覆盖） */
  model: string
  /** 供应商返回的音色标识 */
  voiceId: string
  status: string
  meta: string
  createdAt: number
  updatedAt: number
}

/** 克隆能力位（audio 供应商目录全量；available=false → UI 置灰） */
export interface VoiceCloneProvider {
  key: string
  name: string
  available: boolean
}

// ===== 运行入参预填（G6 历史 run/brief + G8 视频合法档位） =====

/** 自动值来源（可追溯：前端据此标注「为何是这个值」） */
export type PrefillSource = 'template_default' | 'last_run' | 'brief'

/** 单个输入候选值 + 来源 */
export interface PrefillInputValue {
  value: string | number | boolean
  source: PrefillSource
}

/** G8 视频覆盖候选（档位候选由服务端能力出口一次给全，前端不再自行求交或回落手抄白名单） */
export interface VideoOverride {
  providerKey: string
  model: string
  durations: number[]
  defaultDuration: number
  /** 该端点的分辨率消费形态：只有 tier 才有档位候选可选 */
  consumption: VideoResolutionConsumption
  /** 画质下拉唯一候选（= 背书档位；非档位通道为空数组） */
  selectableResolutions: string[]
  /** 推荐默认（仅 ∈ 可选域时非空） */
  defaultResolution: string | null
  source: 'caps_suggest'
}

/**
 * 配音声线候选（服务端从供应商目录真源带出；gender 为目录明确标注，未标注 null）。
 * 无枚举的供应商 → candidates 空数组，前端回退自由文本输入。
 */
export interface VoiceCandidate {
  value: string
  label: string
  gender: 'female' | 'male' | null
}

/** 生效声线来源：本集覆盖 / 模板（步骤参数或模板默认）/ 项目设置 / 全局实例 / 未设置 */
export type VoiceSourceId =
  'template' | 'run' | 'settings' | 'instance' | 'unset'

/** 配音声线预填块（仅含配音步骤的模板非 null；与服务端 PrefillVoice 对齐） */
export interface VoiceOverride {
  hasTts: boolean
  providerKey: string | null
  model: string | null
  /** 全局默认实例的 extra.voice（source='instance' 时即本集将用的声音） */
  instanceVoice: string | null
  candidates: VoiceCandidate[]
  /** 生效声线（source='unset' 时 null） */
  voice: string | null
  source: VoiceSourceId
  /** run input 命中人设的性别（无命中 null） */
  gender: 'female' | 'male' | null
  /** 性别来源角色名（「为何是这个值」追溯） */
  genderCharacter: string | null
  /** 按人设性别从候选推导的同性别声线（无法推导 null） */
  genderVoice: string | null
  /** true = 将静默落全局实例/未设置且无法按性别推导 → 启动前需显式确认 */
  needsAck: boolean
  /** 生效声线为 clone: 令牌时按音色库核验的结论（非克隆引用 null）；ready 之外的值启动闸不放行，确认也不行 */
  cloneIssue: 'ok' | 'missing' | 'not_ready' | 'malformed' | null
  /** 上次 run 的集级覆盖声线（仅候选提示，不自动回填） */
  lastRunVoice: string | null
  /** 非 null = 音频实例池经能力判定后无可用配音实例（逐行成因：asr=转写用途，unknown=用途判不出）；闸绝对拒绝，确认不放行 */
  audioBlocked?: {
    provider: string | null
    instances: Array<{
      id: number
      name: string
      model: string | null
      reason?: 'asr' | 'unknown'
    }>
  } | null
  /** 人设性别已识别但声线注入被拦的成因（needsAck 场景解释位；可注入或不涉及 undefined/null） */
  genderBlocked?: 'no_catalog' | 'unaligned' | 'no_gendered' | null
}

/** GET /templates/:key/prefill 响应 */
export interface PrefillResult {
  projectId: number
  templateKey: string
  inputs: Record<string, PrefillInputValue>
  lastRunId: number | null
  overrides: { video: VideoOverride | null; voice?: VoiceOverride | null }
}

// ===== G7 自然语言→模板推荐 + G11 下一步建议 =====

/** G7 推荐命中项（embedding 优先、keyword 回落） */
export interface RecommendItem {
  key: string
  name: string
  score: number
}
export type RecommendSource = 'embedding' | 'keyword' | 'empty'
/** GET /templates/recommend 响应 */
export interface RecommendResult {
  items: RecommendItem[]
  source: RecommendSource
  /** true = embedding 就绪（语义匹配）；false = 回落关键词 */
  ready: boolean
  error?: string
}

/** G11 下一步建议条目（服务端规则引擎产 ≤3 条） */
export type NextStepKind =
  'run' | 'publish' | 'next_tpl' | 'progress' | 'workbench'
export interface NextStep {
  key: string
  kind: NextStepKind
  title: string
  hint?: string
  cta?: string
  route?: string
  templateKey?: string
  /** true = 纯状态提示（不显按钮） */
  auto?: boolean
}

// ===== 「一句话任务」自然语言启动入口（POST /projects/:id/one-liner）=====

/**
 * 解析终态。业务态一律走 200 + outcome，前端按此分派界面：
 * ready=可直接带去启动表单；clarify=等人一次（选型或补必填）；
 * no_match=没认出任何模板；manual=澄清额度已用尽仍需人补；failed=模型层没读懂这句话。
 */
export type OneLinerOutcome =
  'ready' | 'clarify' | 'no_match' | 'manual' | 'failed'
/** clarify 的两种成因 */
export type OneLinerReason = 'multi_match' | 'missing_required'
/** 取值来源：inherit=模板默认/上次 run/项目简介承接，derived=句式抽取，model=模型补全，user=人补的澄清答案 */
export type OneLinerValueSource = 'inherit' | 'derived' | 'model' | 'user'
/** 第二轮澄清回传：人选模板 + 补的字段值（服务端键名与模板声明一致） */
export interface OneLinerClarifyBody {
  template_key?: string
  answers?: Record<string, unknown>
}
/** 候选模板（多匹配时供人挑一条） */
export interface OneLinerCandidate {
  key: string
  name: string
  description: string
  score: number
}
/** 待补字段（按模板声明渲染控件；options/option_labels 仅选择类字段有） */
export interface OneLinerField {
  key: string
  label: string
  kind:
    | 'text'
    | 'int'
    | 'float'
    | 'bool'
    | 'date'
    | 'select'
    | 'multi_select'
    | 'files'
    | 'publications'
  required: boolean
  options?: string[]
  option_labels?: string[]
}
/** 结构化 run 输入候选（交回既有启动表单与既有启动闸，本入口不建 run） */
export interface OneLinerParsed {
  templateKey: string
  templateName: string
  version: number
  input: Record<string, unknown>
  sources: Record<string, OneLinerValueSource>
  /** 一句话无法承接的字段（素材手选、声线决定等），逐条留痕不静默 */
  unmapped: string[]
}
/** POST /projects/:id/one-liner 响应 */
export interface OneLinerResult {
  outcome: OneLinerOutcome
  reason?: OneLinerReason
  question?: string
  candidates?: OneLinerCandidate[]
  fields?: OneLinerField[]
  parsed?: OneLinerParsed | null
  /** 声线只读回显（与服务端 VoiceInfo 同形）；本入口不代做声线决定 */
  voice?: VoiceOverride | null
  invalid?: Array<{ key: string; value: unknown; why: string }>
  notes: string[]
  clarify_used: boolean
  source?: RecommendSource
  llm: { used: boolean; model?: string; error?: string }
}

// ===== G12 运营配置自动化 =====

/**
 * 平台导出规格单一真源目录条目（GET /exports/presets/catalog）。
 * 前端「从目录补全」据此一键带出缺失平台预设，替代逐项手填；机器键与 publications/export 域对齐（视频号=wechat_channels）。
 */
export interface PlatformCatalogEntry {
  platform: string
  label: string
  kind: 'video' | 'text'
  aspect: string
  maxDuration: number
  namingPattern: string
  includeCover: boolean
  includeSubtitle: boolean
  watermark: boolean
}

/**
 * 词库规则明细行（GET /compliance/rules/list）。
 * lineNo = 该条在 workspace/compliance/words.txt 里的 0-based 行号，改删时作为定位身份回传；
 * 词库文件缺失时列表回落内置基准地板，此时 editable=false（内置地板在代码里，按行改删不会生效）。
 */
export interface ComplianceRuleItem {
  lineNo: number
  category: string
  word: string
  level: 'block' | 'warn'
  /** 放行配额：出现 ≤ 该次数不算违规（0 = 出现一次即命中） */
  maxCount: number
  editable: boolean
}

export interface ComplianceRulesList {
  /** 过滤前生效条数 */
  total: number
  /** 当前过滤条件命中的条数 */
  matched: number
  items: ComplianceRuleItem[]
  byCategory: Record<string, number>
  byLevel: Record<string, number>
  /** 'file' = 用户词库在位；'builtin' = 文件缺失，明细来自代码内置基准地板（不可按行改删） */
  source: 'file' | 'builtin'
}

/** 新增/采纳回执：skipped 区分「写进去了」与「因重复或清洗后为空被跳过」 */
export interface ComplianceAddResult {
  added: number
  skipped: number
  total: number
}

/** 改/删回执 */
export interface ComplianceMutateResult {
  ok: true
  total: number
}

/**
 * 词库补充建议条目（GET /compliance/suggest，Tier B 零新计费）。
 * 从既有已付费复审结论聚合候选新词；level 一律 warn（升 block 属法务判断，保留人工）。
 */
export interface SuggestedRule {
  category: string
  word: string
  level: 'block' | 'warn'
  evidence: string
  times: number
}

/**
 * 发布节奏（Tier A 纯日期数学）：日更 / 隔 N 日 / 每周指定星期。
 * 与服务端 services/cadence.ts 的 Cadence 严格同构。
 */
export type Cadence =
  | { kind: 'daily' }
  | { kind: 'interval'; intervalDays: number }
  | { kind: 'weekly'; weekdays: number[] }

/** POST /schedules/cadence-preview 响应：展开后的未来时间戳（ms）+ 校验错误（errors 非空时 timestamps 为空） */
export interface CadencePreviewResult {
  timestamps: number[]
  errors: string[]
}
