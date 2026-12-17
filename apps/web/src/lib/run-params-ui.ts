/**
 * 参数热调面板的使用者视图契约（界面措辞与控件选型的唯一声明处）。
 *
 * 这里只放「给第一次打开面板的人看的东西」：中文标签、这个参数改变什么、用什么控件去选。
 * 值域本身仍以服务端 services/run-params 的白名单与校验为真源——本模块的字段集必须与它
 * 逐键对齐（探针 web-run-params-audit 逐组求差集，界面给出会被 400 的字段即判红），
 * 预设值也必须通过服务端同一判据，避免界面与写侧各留一份规则。
 */

/** 控件选型：决定一个字段渲染成下拉、可搜索候选、数字输入还是声线选择 */
export type ParamControl =
  | 'channel'
  | 'model'
  | 'pixel'
  | 'tier'
  | 'seconds'
  | 'voice'
  | 'style'
  | 'tokens'

export interface ParamFieldUi {
  /** 服务端白名单里的键名（提交用，绝不上屏） */
  key: string
  /** 上屏标签：中文，不带内部键名 */
  label: string
  /** 一句话说明「改了它会发生什么、什么时候需要改」 */
  help: string
  control: ParamControl
  /** 通道与型号属专家项：主面收起，只进「高级」区 */
  advanced?: boolean
  /** 提交前转数字（与服务端 number 规则对应） */
  numeric?: boolean
  /** 只有含该 action 的 run 才露出此字段（其余 run 改了不生效，属死字段） */
  needAction?: string
}

export interface ParamGroupUi {
  key: string
  label: string
  /** 组级一句话：说明这一组管的是成片里的哪一层 */
  blurb: string
  fields: ParamFieldUi[]
}

/**
 * 一个字段渲染所需的界面上下文，由面板算好后交给字段渲染器。
 * 渲染器不取数、也不判服务端契约，因此同一套控件能在主面与「高级」区之间复用。
 */
export interface FieldCtx {
  /** 下拉预设候选；空集表示该字段此刻只能手填 */
  choices: Array<{ value: string; label: string }>
  /** 未覆盖时空值选项怎么写：要说清「留空会跟随谁」 */
  blank: string
  /** 控件下方一行事实：推荐值、可选范围、或这一项此刻不生效的成因 */
  note: string
  /** 非空 = 此刻没有可覆盖的对象，只呈现这句成因，不给填了也不生效的输入框 */
  lock: string
  /** 型号候选（可搜索下拉按纯字符串承载） */
  suggest: string[]
  /** 声线候选（输入框 + datalist） */
  datalist: Array<{ value: string; label: string }>
  /** 预设之外是否放开手填：通道与画质档的手填值服务端按真源拒，不放开 */
  allowCustom?: boolean
  placeholder?: string
  min?: number
  max?: number
  step?: number
}

/** 下拉里「手动填写」这一项的哨兵值（不是任何字段的真实取值，因此不会与服务端值域相撞） */
export const CUSTOM_CHOICE = '__acs_custom__'

/**
 * 一个字段此刻该出哪些控件——渲染器与探针共用的唯一判据。
 *
 * 空值 = 未覆盖，只留下拉：把「未填」当成「填了个不在预设里的值」会多出一个手填框，
 * 一个字段同时出现下拉与输入框就没有可读的顺序可言。手填框只在两种时候出现：
 * 压根没有候选（退回手填，交服务端裁决），或使用者显式选了「其他」。
 * 已填但不在候选里的值（通道换过、档位收窄）原样留在下拉里标出来，不当成没填、也不另开输入框。
 */
export function renderPlanOf(
  ctx: Pick<FieldCtx, 'choices' | 'allowCustom' | 'lock'>,
  value: string,
  forcedCustom: boolean,
): {
  select: boolean
  input: boolean
  selectValue: string
  keepValue: string
} {
  if (ctx.lock)
    return { select: false, input: false, selectValue: '', keepValue: '' }
  const trimmed = (value ?? '').trim()
  if (!ctx.choices.length)
    return { select: false, input: true, selectValue: '', keepValue: '' }
  const hit = ctx.choices.some((c) => c.value === trimmed)
  const keepValue = trimmed && !hit ? trimmed : ''
  const input = ctx.allowCustom === true && forcedCustom
  return {
    select: true,
    input,
    selectValue: hit ? trimmed : forcedCustom ? CUSTOM_CHOICE : keepValue,
    keepValue,
  }
}

export const ALL_PARAM_GROUPS = ['image', 'video', 'audio', 'llm'] as const
export type ParamGroupKey = (typeof ALL_PARAM_GROUPS)[number]

/** 参数组 → AI 配置里的通道类型（供应商/型号候选按它筛已配置实例） */
export const SERVICE_TYPE_OF_GROUP: Record<ParamGroupKey, string> = {
  image: 'image',
  video: 'video',
  audio: 'audio',
  llm: 'llm',
}

/**
 * 白名单字段的界面视图。每个字段都要求 label 与 help 非空：
 * 只给一个英文键名等于把「这个参数干什么」留给读者猜。
 */
export const PARAM_GROUPS_UI: ParamGroupUi[] = [
  {
    key: 'image',
    label: '出图',
    blurb: '分镜插画用什么通道画、画多大',
    fields: [
      {
        key: 'size',
        label: '出图尺寸',
        help: '每张分镜图的像素宽×高。竖屏短视频选竖幅；数值越大越贵，合成时会按成片尺寸裁切。留空 = 用项目设置。',
        control: 'pixel',
      },
      {
        key: 'provider',
        label: '出图服务商',
        help: '换成另一家的出图通道，画风与单价都会跟着变。留空 = 用 AI 配置里的默认实例。',
        control: 'channel',
        advanced: true,
      },
      {
        key: 'model',
        label: '出图型号',
        help: '所选服务商下的具体模型。留空 = 用该通道配置的默认型号。',
        control: 'model',
        advanced: true,
      },
    ],
  },
  {
    key: 'video',
    label: '视频',
    blurb: '镜头动起来之后的清晰度、画幅与时长',
    fields: [
      {
        key: 'resolution',
        label: '画面清晰度',
        help: '发给视频模型的画质档位，档位越高越贵。可选档位由模型能力决定；成片文件的分辨率请改「成片尺寸」。',
        control: 'tier',
      },
      {
        key: 'output_size',
        label: '成片尺寸',
        help: '合成后视频文件的像素宽×高，边长须为正偶数。发布平台要求不同尺寸时改这里，不影响模型出片清晰度。',
        control: 'pixel',
        needAction: 'ffmpeg_merge',
      },
      {
        key: 'duration',
        label: '单镜时长（秒）',
        help: '每个镜头生成多少秒。镜头越多、时长越长，费用越高。留空 = 用项目设置。',
        control: 'seconds',
        numeric: true,
      },
      {
        key: 'provider',
        label: '视频服务商',
        help: '换成另一家的视频通道，可用档位与时长范围会随之变化。留空 = 用 AI 配置里的默认实例。',
        control: 'channel',
        advanced: true,
      },
      {
        key: 'model',
        label: '视频型号',
        help: '所选服务商下的具体模型。留空 = 用该通道配置的默认型号。',
        control: 'model',
        advanced: true,
      },
    ],
  },
  {
    key: 'audio',
    label: '配音',
    blurb: '旁白由哪个声音念',
    fields: [
      {
        key: 'voice',
        label: '配音声线',
        help: '决定旁白听起来是谁。优先从候选里选（候选由当前配音通道给出）；留空 = 用项目设置或平台默认实例的声线。',
        control: 'voice',
      },
      {
        key: 'provider',
        label: '配音服务商',
        help: '换成另一家配音通道，可用声线会全部跟着换。留空 = 用 AI 配置里的默认实例。',
        control: 'channel',
        advanced: true,
      },
    ],
  },
  {
    key: 'llm',
    label: '文案',
    blurb: '口播文案与字幕由模型写时的风格与上限',
    fields: [
      {
        key: 'temperature',
        label: '措辞风格',
        help: '越小越稳（每次几乎一样、用词保守），越大越活（更有变化、也更容易跑题）。多数情况用「均衡」即可。',
        control: 'style',
        numeric: true,
      },
      {
        key: 'max_tokens',
        label: '单次输出上限',
        help: '模型一次最多写多少 token（约 1 token ≈ 0.6 个汉字）。文案结尾被截断时调大它。留空 = 用项目设置。',
        control: 'tokens',
        numeric: true,
        advanced: true,
      },
    ],
  },
]

/**
 * 措辞风格档位：把 0–2 的浮点换成使用者能判断的说法。
 * 取值必须严格递增且落在服务端 [0,2] 区间内（探针按服务端 clamp 边界复验）。
 */
export const TEMPERATURE_CHOICES: Array<{
  value: string
  label: string
  note: string
}> = [
  { value: '0.2', label: '稳妥一致', note: '每次几乎一样，适合事实型口播' },
  { value: '0.7', label: '均衡', note: '既有变化又不跑题，推荐' },
  { value: '1.2', label: '活泼', note: '更有变化，偶尔跑题需人工复核' },
]

/** 输出上限档位（服务端值域 256–65536） */
export const MAX_TOKEN_CHOICES: Array<{ value: string; label: string }> = [
  { value: '1024', label: '1024（短口播）' },
  { value: '2048', label: '2048（常规一集）' },
  { value: '4096', label: '4096（长文案）' },
  { value: '8192', label: '8192（超长）' },
]

/** 出图尺寸预设：像素串形状由服务端 parsePixelSize 复验 */
export const IMAGE_SIZE_CHOICES: Array<{ value: string; label: string }> = [
  { value: '1024x1024', label: '方图 1024×1024' },
  { value: '832x1248', label: '竖幅 832×1248' },
  { value: '1248x832', label: '横幅 1248×832' },
  { value: '1080x1920', label: '竖屏 1080×1920' },
  { value: '1920x1080', label: '横屏 1920×1080' },
]

/** 成片尺寸预设：边长须为正偶数，由服务端 parseComposePixelSize 复验 */
export const OUTPUT_SIZE_CHOICES: Array<{ value: string; label: string }> = [
  { value: '1080x1920', label: '竖屏 1080×1920（抖音/视频号）' },
  { value: '720x1280', label: '竖屏 720×1280（省流）' },
  { value: '1920x1080', label: '横屏 1920×1080（B 站/YouTube）' },
  { value: '1440x1440', label: '方屏 1440×1440' },
]

/** 按字段用途取尺寸预设（未知组返回空集，交由手填） */
export function pixelChoicesOf(
  group: string,
): Array<{ value: string; label: string }> {
  if (group === 'image') return IMAGE_SIZE_CHOICES
  if (group === 'video') return OUTPUT_SIZE_CHOICES
  return []
}

/** 组内字段的界面视图查表（键名 → 定义） */
export function fieldUiOf(
  group: string,
  key: string,
): ParamFieldUi | undefined {
  const g = PARAM_GROUPS_UI.find((x) => x.key === group)
  return g?.fields.find((f) => f.key === key)
}

/** 该组内某键的中文标签；未命中白名单（历史脏键）原样带出键名，不把审计数据改写空 */
export function fieldLabelOf(group: string, key: string): string {
  return fieldUiOf(group, key)?.label ?? key
}

/** 留痕行的字段名：带组前缀，读者不必知道它属于哪一组 */
export function paramFieldLabel(group: string, key: string): string {
  return `${groupLabelOf(group)}·${fieldLabelOf(group, key)}`
}

export function groupLabelOf(group: string): string {
  return PARAM_GROUPS_UI.find((x) => x.key === group)?.label ?? group
}

/**
 * 参数组可见性：只暴露「本 run 步骤实际会读取」的组。
 * 服务端仅这些 action 读 ctx.settings.<group>，热调对其余步骤无意义（改了不生效），隐藏以免死字段误导：
 * ai_image→image；ai_video/ffmpeg_merge→video；tts→audio；ai_text/subtitle→llm。
 * 步骤未加载或该模板无上述动作时保守全显示，避免误隐藏。
 */
const ACTION_GROUP: Record<string, ParamGroupKey> = {
  ai_image: 'image',
  ai_video: 'video',
  ffmpeg_merge: 'video',
  tts: 'audio',
  ai_text: 'llm',
  subtitle: 'llm',
}

export function visibleGroupsOf(actionKeys: string[]): ParamGroupKey[] {
  if (!actionKeys.length) return [...ALL_PARAM_GROUPS]
  const used = new Set<ParamGroupKey>()
  for (const k of actionKeys) {
    const g = ACTION_GROUP[k]
    if (g) used.add(g)
  }
  return used.size
    ? ALL_PARAM_GROUPS.filter((g) => used.has(g))
    : [...ALL_PARAM_GROUPS]
}

/** 字段过滤：与组可见性同一口径——步骤未加载时不过滤，避免拿不到 actionKeys 就少显示字段 */
export function fieldsOf(
  group: ParamGroupUi,
  actionKeys: string[],
  tier: 'basic' | 'advanced',
): ParamFieldUi[] {
  const hasActions = actionKeys.length > 0
  return group.fields.filter((f) => {
    if (hasActions && f.needAction && !actionKeys.includes(f.needAction))
      return false
    return tier === 'advanced' ? f.advanced === true : f.advanced !== true
  })
}

/** 该组是否有可收进「高级」的字段（全无则不渲染折叠条） */
export function hasAdvancedFields(
  group: ParamGroupUi,
  actionKeys: string[],
): boolean {
  return fieldsOf(group, actionKeys, 'advanced').length > 0
}

/**
 * 画质档控件的三态，判据取自服务端能力出口（本模块不另抄档位表）：
 * - `select`：该通道按档位下发且有背书档位 → 只给候选，不给手填
 * - `none`：该通道按像素尺寸下发或压根不读分辨率 → 没有可覆盖的档位，连手填都不该出现
 * - `text`：能力出口没取到（预检失败/模板已换） → 退回手填，交服务端裁决
 */
export function tierModeOf(
  caps: { consumption: string; selectableResolutions: string[] } | null,
): 'select' | 'text' | 'none' {
  if (!caps) return 'text'
  if (caps.consumption !== 'tier' || !caps.selectableResolutions.length)
    return 'none'
  return 'select'
}
