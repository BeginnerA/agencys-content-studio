/**
 * 角色注册表（轻松创作 Agent 化的「注册制角色 + 智能编队」真源）。
 * 设计取舍（拍板）：
 * - 角色 = 人设片段（workspace/prompts/roles/*.md，零代码扩展）+ 代码侧能力声明（modes / 模板子集 / 附加调度闸）。
 *   纯 LLM 临场造角色被否决：人设无边界会风格漂移、不可探针断言，且"自动角色"给用户
 *   "什么都能做"的错觉——角色必须绑定真实可调度的模板，LLM 造不出"调不出色的调色师"。
 * - LLM 的智能体现在「点将」：decision.roleKey 决定这条建议由谁署名、team 决定后续环节由谁规划；
 *   说话者恒在注册表内——未注册 roleKey 归一回落 planner（不静默：由调用方在 message 注明）。
 * - persona 文件缺失不致命（仅人设语气缺失，能力声明在代码里仍是权威），读不到返回空。
 */
import { eq } from 'drizzle-orm'
import { loadPromptTemplate } from '../../llm'
import { db } from '../../../db/index'
import { roleConfigs } from '../../../db/schema'
import type { AgentMode } from './decision-schema'
import type { CatalogEntry } from './template-catalog'

export interface RoleCard {
  key: string
  /** 署名（对话气泡与编队展示用中文名） */
  name: string
  /** 一句话定位（注入路由提示词的角色目录） */
  blurb: string
  /** 人设提示词文件（相对 PROMPTS_DIR） */
  personaFile: string
  /** 允许该角色产出的执行模式 */
  modes: AgentMode[]
  /** 允许该角色调度的模板 key 子集；'*' = 全目录兜底 */
  templateKeys: string[] | '*'
  /**
   * 排产衔接闸：链式调度时，后一段必须落在前一段于模板里登记的「推荐下游」内。
   * 归属制片——它按已登记产线排产，衔接可复算；未声明的角色不受此闸约束（仍可用任意链）。
   */
  chainNextOnly?: boolean
  /**
   * 审片闸口核验：只能调度「自带不可免审人工审阅闸」的模板（gate.mode=required 且未给 skip_label）。
   * 归属审片质检——没有强制审片闸口的链跑完不会停下来等人审，署名为它即是空头问责。
   */
  reviewGateOnly?: boolean
  /**
   * 配音环节核验：只能调度「链上真有配音步骤」的模板（步骤 action = tts，真源见目录 voiceTrack 字段）。
   * 归属声音设计——不产人声轨的链上，声线／语速／情绪这些判断没有作用点（合成期的背景音乐混音由
   * 成片链自身处理，不是可指派的独立声线能力），署名为它即是空头问责。
   */
  voiceTrackOnly?: boolean
  /**
   * 剪辑合成核验：只能调度「链上真有成片合成或字幕步骤」的模板（步骤 action = ffmpeg_merge / subtitle，
   * 真源见目录 postEdit 字段）。归属剪辑合成——没有时间线与字幕的链上，镜长、拼接点、字幕时序
   * 都没有可返修的产物，署名为它即是空头问责。
   */
  postEditOnly?: boolean
  /**
   * 合规核验闸口：只能调度「链上真跑合规核验步骤」的模板（步骤 action = compliance_check，真源见目录
   * complianceCheck 字段）。归属合规审校——没跑词库核验的链不产命中与分级记录，「改哪条词、为什么会被限流」
   * 在它身上无法指认，署名为它即是空头问责。
   */
  complianceOnly?: boolean
}

export const FALLBACK_ROLE = 'planner'

export const ROLE_CARDS: readonly RoleCard[] = [
  {
    key: 'planner',
    name: '策划',
    blurb: '全能兜底：需求含糊、跨环节、未命中专精领域时由策划发言；唯一可产出 synth 临时模板的角色。',
    personaFile: 'roles/planner.md',
    modes: ['template', 'chain', 'synth'],
    templateKeys: '*',
  },
  {
    key: 'screenwriter',
    name: '编剧',
    blurb: '文字与叙事：小说改编、连载立项、一致性回查、选题与脚本类诉求。',
    personaFile: 'roles/screenwriter.md',
    modes: ['template', 'chain'],
    templateKeys: ['novel-adapt', 'novel-audit', 'series-setup', 'topic-radar', 'video-plan', 'article-clip', 'note-clip'],
  },
  {
    key: 'storyboard',
    name: '分镜师',
    blurb: '画面与视觉：反推（图/视频→提示词/分镜）、混剪、快速视频、单集制作等视觉生产链。',
    personaFile: 'roles/storyboard.md',
    modes: ['template', 'chain'],
    templateKeys: ['image-reverse', 'video-reverse', 'photo-montage', 'quick-video', 'talking-clip', 'mengbao-episode', 'note-clip'],
  },
  {
    key: 'operator',
    name: '运营',
    blurb: '分发与复盘：多平台适配、出海翻译、数据复盘回灌等发布后链路。',
    personaFile: 'roles/operator.md',
    modes: ['template', 'chain'],
    templateKeys: ['platform-adapt', 'translate-export', 'review-restock', 'topic-radar'],
  },
  {
    key: 'producer',
    name: '制片',
    blurb: '排产与交付节奏：从立项、成片到分发回灌的整条产线，链式排产只沿模板已登记的下游衔接走，优先讲批量、成本与进度。',
    personaFile: 'roles/producer.md',
    modes: ['template', 'chain'],
    templateKeys: ['article-clip', 'note-clip', 'match-day-brief', 'mengbao-episode', 'talking-clip', 'quick-video', 'photo-montage', 'series-setup', 'platform-adapt', 'translate-export', 'review-restock'],
    chainNextOnly: true,
  },
  {
    key: 'qc',
    name: '审片质检',
    blurb: '审片口径与返修建议：只接跑完会强制停下来等人工审阅的产线（自带不可免审的审阅闸口），逐段说清审什么、不合格怎么返修。',
    personaFile: 'roles/qc.md',
    modes: ['template', 'chain'],
    templateKeys: ['article-clip', 'match-day-brief', 'mengbao-episode', 'note-clip', 'photo-montage', 'series-setup', 'talking-clip'],
    reviewGateOnly: true,
  },
  {
    key: 'voice',
    name: '声音设计',
    blurb: '配音与声线：只接链上真有配音环节的产线（声线选型、语速与情绪、逐句口播节奏在这类链上才真正作用），说清用哪路声线、哪里会发僵、怎么返修。',
    personaFile: 'roles/voice.md',
    modes: ['template', 'chain'],
    templateKeys: ['match-day-brief', 'mengbao-episode', 'quick-video', 'talking-clip'],
    voiceTrackOnly: true,
  },
  {
    key: 'editor',
    name: '剪辑合成',
    blurb: '成片节奏与字幕：只接链上真有成片合成或字幕环节的产线（镜长、拼接点、字幕时序与样式在这类链上才有可返修的产物），说清哪一段拖、哪一句字幕压不住画面、走哪个返修入口。',
    personaFile: 'roles/editor.md',
    modes: ['template', 'chain'],
    templateKeys: ['match-day-brief', 'mengbao-episode', 'photo-montage', 'quick-video', 'talking-clip'],
    postEditOnly: true,
  },
  {
    key: 'compliance',
    name: '合规审校',
    blurb: '规则与后果：只接链上真跑合规核验的产线（词库命中、风险分级、改写建议在这类链上才有可指认的事实），说清命中哪一档、改哪个词、为什么这类表述会被限流或下架；不代替人工审阅闸。',
    personaFile: 'roles/compliance.md',
    modes: ['template', 'chain'],
    templateKeys: ['article-clip', 'match-day-brief', 'note-clip', 'platform-adapt', 'quick-video', 'talking-clip'],
    complianceOnly: true,
  },
]

const byKey = new Map(ROLE_CARDS.map((r) => [r.key, r]))

/** 是否自带附加调度闸（modes / templateKeys 声明面之外的能力核验）。
 *  新增一道闸时同步这里：路由提示词渲染与探针取样都以此分辨「范围闸样本」与「附加闸样本」，避免两处各列一份旗标名。 */
export function hasExtraGate(role: RoleCard): boolean {
  return !!role.chainNextOnly || !!role.reviewGateOnly || !!role.voiceTrackOnly || !!role.postEditOnly || !!role.complianceOnly
}

export function isRegisteredRole(key: unknown): key is string {
  return typeof key === 'string' && byKey.has(key)
}

export function getRole(key: string): RoleCard | undefined {
  return byKey.get(key)
}

/** 未注册 key 归一回落策划（兜底角色能力最全，不欺骗：回落后可做的事与 planner 声明一致） */
export function resolveRole(key: unknown): RoleCard {
  return getRole(isRegisteredRole(key) ? key : FALLBACK_ROLE)!
}

/** 角色能力核验：mode 与目标模板是否在该角色声明范围内（'*' 放行全目录） */
export function roleCan(role: RoleCard, mode: AgentMode, templateKey?: string): boolean {
  if (!role.modes.includes(mode)) return false
  if (!templateKey || role.templateKeys === '*') return true
  return role.templateKeys.includes(templateKey)
}

/** 注入路由提示词的紧凑角色目录（key｜名字｜blurb｜可执行模式｜可调度模板｜附加调度闸） */
export function renderRolesForPrompt(): string {
  return ROLE_CARDS.map((r) => {
    const gates: string[] = []
    if (r.chainNextOnly) gates.push('链式排产须沿目录登记的推荐下游衔接，越界改由策划承接')
    if (r.reviewGateOnly) gates.push('只接自带不可免审人工审阅闸的模板')
    if (r.voiceTrackOnly) gates.push('只接链上含配音（tts）环节的模板')
    if (r.postEditOnly) gates.push('只接链上含成片合成或字幕（ffmpeg_merge／subtitle）环节的模板')
    if (r.complianceOnly) gates.push('只接链上含合规核验（compliance_check）环节的模板')
    return `- ${r.key}「${r.name}」: ${r.blurb} 可执行模式: ${r.modes.join('/')}；可调度模板: ${r.templateKeys === '*' ? '全部' : r.templateKeys.join(', ')}${gates.length ? `；附加调度闸: ${gates.join('；')}` : ''}`
  }).join('\n')
}

/** 人设片段（读失败返回空串：仅损失语气风格，不损失能力与问责边界） */
export function personaPrompt(key: string): string {
  const card = getRole(key)
  if (!card) return ''
  try {
    return loadPromptTemplate(card.personaFile)
  } catch {
    return ''
  }
}

/** 单角色人设注入上限（字符）：超长截断保留前段，避免挤占规划输出预算 */
const PERSONA_MAX_CHARS = 1200

/** 单轮注入人设正文的角色数上限（含兜底角色）：人设正文按轮按需注入，成本不随角色数增长 */
export const PERSONA_CANDIDATES_MAX = 2

/** 话语抽词：中文连续段取二元词，拉丁/数字取整词（小写）。只服务候选挑选这一弱信号，不参与能力判定 */
function signalTerms(text: string): string[] {
  const out = new Set<string>()
  const lower = text.toLowerCase()
  for (const m of lower.matchAll(/[\u4e00-\u9fff]+/g)) {
    for (let i = 0; i + 1 < m[0].length; i++) out.add(m[0].slice(i, i + 2))
  }
  for (const m of lower.matchAll(/[a-z0-9][a-z0-9_-]{2,}/g)) out.add(m[0])
  return [...out]
}

/** 角色的可调度面文本（定位 + 其可调度模板的名称/描述）：只喂候选打分 */
function roleScopeText(role: RoleCard, catalog: readonly CatalogEntry[]): string {
  const entries = role.templateKeys === '*'
    ? catalog
    : catalog.filter((t) => (role.templateKeys as string[]).includes(t.key))
  return [role.blurb, ...entries.map((t) => `${t.key} ${t.name} ${t.description ?? ''} ${t.scene ?? ''}`)].join(' ').toLowerCase()
}

/**
 * 人设候选挑选（确定性纯函数）：返回本轮注入人设正文的角色 key，兜底角色恒在、总数 ≤ limit。
 * 打分 = 用户话语词元命中「角色定位 + 其可调度模板的名称/描述」的加权数，命中越多角色共有的词权重越低。
 * 这是弱信号，只决定谁的人设正文进 system；能力与路由仍全量看角色注册表与模板目录，
 * 挑偏只损失语气与关注点，不会改变可执行范围。
 */
export function selectPersonaCandidates(text: string, catalog: readonly CatalogEntry[], limit = PERSONA_CANDIDATES_MAX): string[] {
  if (limit <= 0) return []
  const picked = [FALLBACK_ROLE]
  if (limit === 1) return picked
  const terms = signalTerms(text)
  const others = ROLE_CARDS.filter((r) => r.key !== FALLBACK_ROLE)
  if (!terms.length || !others.length) return picked
  const scopes = new Map(others.map((r) => [r.key, roleScopeText(r, catalog)]))
  const weight = new Map(terms.map((t) => {
    const holders = others.filter((r) => scopes.get(r.key)!.includes(t)).length
    return [t, holders ? 1 / holders : 0] as const
  }))
  const ranked = others
    .map((r, index) => ({
      key: r.key,
      index,
      score: terms.reduce((sum, t) => sum + (scopes.get(r.key)!.includes(t) ? (weight.get(t) ?? 0) : 0), 0),
    }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
  return [...picked, ...ranked.slice(0, limit - 1).map((s) => s.key)]
}

/**
 * 角色人设注入包（数据库覆盖文件优先，代码默认文件兜底）：
 * 一次读取 role_configs 覆盖表，避免逐角色查询；覆盖文件读取失败回落默认人设，
 * 两者都读不到的角色段省略（能力声明仍由注册表承担）。
 * 传 roleKeys 时只装载这些角色（规划期按候选拉取）；缺省装载全部（诊断与验收入口）。
 */
export async function rolePersonaBundle(roleKeys?: readonly string[]): Promise<Array<{ roleKey: string; name: string; content: string }>> {
  let override = new Map<string, string>()
  try {
    const rows = await db.query.roleConfigs.findMany()
    override = new Map(rows.flatMap((r) => r.personaFile ? [[r.roleKey, r.personaFile] as const] : []))
  } catch {
    override = new Map()
  }
  return ROLE_CARDS.filter((card) => !roleKeys || roleKeys.includes(card.key)).flatMap((card) => {
    const file = override.get(card.key) ?? card.personaFile
    let content = ''
    try {
      content = loadPromptTemplate(file)
    } catch {
      content = override.has(card.key) ? personaPrompt(card.key) : ''
    }
    content = content.trim()
    return content ? [{ roleKey: card.key, name: card.name, content: Array.from(content).slice(0, PERSONA_MAX_CHARS).join('') }] : []
  })
}

/**
 * 从数据库读取角色人设文件引用（动态覆盖）；未配置时回落代码侧默认值。
 * 角色能力声明（modes/templateKeys）仍以代码注册表为真源，数据库仅覆盖 personaFile。
 */
export async function getRolePersona(roleKey: string): Promise<string> {
  const card = getRole(roleKey)
  const defaultFile = card?.personaFile ?? ''
  const row = await db.query.roleConfigs.findFirst({
    where: eq(roleConfigs.roleKey, roleKey),
  })
  return row?.personaFile || defaultFile
}

/** 列出所有注册角色的当前 personaFile 配置（含代码默认值与数据库覆盖） */
export async function listRoleConfigs(): Promise<Array<{ roleKey: string; name: string; personaFile: string; blurb: string }>> {
  const rows = await db.query.roleConfigs.findMany()
  const overrideMap = new Map(rows.map((r) => [r.roleKey, r.personaFile ?? '']))
  return ROLE_CARDS.map((card) => ({
    roleKey: card.key,
    name: card.name,
    blurb: card.blurb,
    personaFile: overrideMap.get(card.key) || card.personaFile,
  }))
}

/** 更新角色 personaFile 覆盖（upsert：存在则更新，不存在则插入） */
export async function setRolePersona(roleKey: string, personaFile: string): Promise<void> {
  if (!isRegisteredRole(roleKey)) {
    throw new Error(`未知角色 key：${roleKey}`)
  }
  const now = Date.now()
  await db.insert(roleConfigs).values({
    roleKey,
    personaFile,
    updatedAt: now,
  }).onConflictDoUpdate({
    target: roleConfigs.roleKey,
    set: { personaFile, updatedAt: now },
  })
}
