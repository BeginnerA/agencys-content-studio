/**
 * 质量 Tab 的卡片规划：先由本 run 实际跑出来的产物推导模板具备哪些产物能力，
 * 再据此决定显示哪几张质量卡片。
 *
 * 起因：六张质量卡片原样铺开，纯文本模板（选题雷达 / 图文笔记）既没有成片也没有出镜实体，
 * 质量核验 / 审片问题 / 逐出镜实体一致性 永远停在空占位上，用户分不清「还没跑」和
 * 「这套模板根本不产这类产物」。这里把两件事拆开：
 *   - 模板能不能产出这类产物 → 渲染前就定死，不产就不渲染；
 *   - 跑没跑过 → 交给各面板自己的空态（按钮可直接触发）。
 *
 * 能力来源取本 run 已产出的步骤，而不是模板文件声明的步骤：模板改版后既有 run 仍按启动时的
 * 快照执行，且声明了的步骤可能被 when 条件整步跳过（素材混剪的字幕 / 字卡默认就跳过）。
 * 只看声明会让一个只合成成片的 run 显出文本、出图相关卡片。
 */

/** 规划用的步骤摘要：只用到动作键与执行状态 */
export interface QualityStepInput {
  action: string
  /** 步骤状态；缺省视为未产出（模板声明回落时用） */
  status?: string
}

/** 已产出资产的状态：等人工闸的步骤产物已落库，同样算产出 */
const PRODUCED_STATUSES = new Set(['succeeded', 'waiting_input'])

/** 模板产物能力（由步骤动作键推导） */
export interface QualityCaps {
  /** 文本产物：大纲 / 剧本 / 选题清单 */
  text: boolean
  /** 镜头出图或参考图出图 */
  image: boolean
  /** 镜头动效视频 */
  video: boolean
  /** 合成成片 */
  final: boolean
  /** 出镜实体建档（角色 / 场景 / 道具） */
  entities: boolean
}

/**
 * 动作键 → 能力分组。新增动作时必须落进对应分组，否则引用它的模板会被误判成
 * 「不具备该能力」，对应的质量卡片就被错误隐藏了。
 */
const ACTION_GROUPS: Record<keyof QualityCaps, readonly string[]> = {
  text: [
    'ai_text',
    'text_split',
    'adapt_audit',
    'manual_ingest',
    'publication_ingest',
  ],
  image: ['ai_image', 'image_analyze'],
  video: ['ai_video', 'video_analyze'],
  final: ['ffmpeg_merge'],
  entities: ['character_sync', 'entity_sync'],
}

/** 由动作键推导能力；空数组 = 模板没有任何已知动作（全部为 false） */
export function qualityCapsOf(actionKeys: readonly string[]): QualityCaps {
  const keys = new Set(actionKeys)
  const has = (group: keyof QualityCaps) =>
    ACTION_GROUPS[group].some((k) => keys.has(k))
  return {
    text: has('text'),
    image: has('image'),
    video: has('video'),
    final: has('final'),
    entities: has('entities'),
  }
}

export type QualityCardKey =
  'qc' | 'gate' | 'findings' | 'repair' | 'consistency' | 'score'

export interface QualityCardPlan {
  key: QualityCardKey
  label: string
}

export interface QualityPlan {
  /** 按右栏阅读顺序排好的可显示卡片 */
  cards: QualityCardPlan[]
  /** 因模板缺对应产物而隐藏的卡片（界面给一行说明，免得用户以为卡片丢了） */
  hidden: QualityCardPlan[]
}

const CARD_LABELS: Record<QualityCardKey, string> = {
  qc: '质量核验',
  gate: '质量门禁',
  findings: '审片问题',
  repair: '质量修复',
  consistency: '逐出镜实体一致性',
  score: '质量评分',
}

/** 卡片阅读顺序（与右栏既有排列一致，改顺序只改这里） */
const CARD_ORDER: QualityCardKey[] = [
  'qc',
  'gate',
  'findings',
  'repair',
  'consistency',
  'score',
]

/** 有内容产物：四维评分（引文 / 费用）与修复提案都以产物与用量为输入 */
function hasContent(caps: QualityCaps): boolean {
  return caps.text || caps.image || caps.video || caps.final
}

function appliesTo(key: QualityCardKey, caps: QualityCaps): boolean {
  switch (key) {
    // 成片核验与审片问题都围绕最终视频，无成片恒空
    case 'qc':
    case 'findings':
      return caps.final
    case 'gate':
      return hasContent(caps)
    // 修复与评分是运行级基线（不挑模板），仅完全无产物时才无意义
    case 'repair':
    case 'score':
      return hasContent(caps)
    // 逐出镜一致性要先有实体建档，再去比对它们的出镜画面
    case 'consistency':
      return caps.entities && (caps.image || caps.video)
  }
}

function cardOf(key: QualityCardKey): QualityCardPlan {
  return { key, label: CARD_LABELS[key] }
}

/**
 * 规划质量卡片。
 *
 * `steps` 传 null 表示「还不知道本 run 有哪些步骤」（详情未加载完）：此时全量显示，
 * 宁可多一张可自解释的空卡，也不要在加载间隙把用户需要的卡片藏掉。
 *
 * 能传本 run 已产出的步骤时，卡片就只看这些产物；一步都没跑成（刚创建 / 全部被跳过）
 * 时回落到传入的全部步骤（可能是模板声明的动作），以便用户提前看到会用到哪些卡片。
 */
export function planQualityCards(
  steps: readonly QualityStepInput[] | null,
): QualityPlan {
  if (steps === null) {
    return {
      cards: CARD_ORDER.map((key) => cardOf(key)),
      hidden: [],
    }
  }

  const produced = steps.filter(
    (s) => s.status !== undefined && PRODUCED_STATUSES.has(s.status),
  )
  const actions = (produced.length > 0 ? produced : steps).map((s) => s.action)
  const caps = qualityCapsOf(actions)

  const cards: QualityCardPlan[] = []
  const hidden: QualityCardPlan[] = []
  for (const key of CARD_ORDER) {
    const card = cardOf(key)
    if (appliesTo(key, caps)) cards.push(card)
    else hidden.push(card)
  }
  return { cards, hidden }
}
