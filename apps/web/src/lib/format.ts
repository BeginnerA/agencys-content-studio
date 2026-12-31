import type {
  Asset,
  AssetLinkInfo,
  ImageQuality,
  RunStatus,
  StepStatus,
  TaskStatus,
} from './types'
import { actionText } from './template-dict'

export function fmtTime(ms: number | null | undefined): string {
  if (!ms) return '—'
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** 分精度时间（列表/卡片紧凑展示：MM-DD HH:mm） */
export function fmtTimeShort(ms: number | null | undefined): string {
  if (!ms) return '—'
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 项目状态中文标签与徽标类（active/archived/draft 三态；未知值原样透出） */
export function projectStatusMeta(status: string): StatusMeta {
  if (status === 'active') return { text: '进行中', cls: 'completed' }
  if (status === 'archived') return { text: '已归档', cls: 'cancelled' }
  if (status === 'draft') return { text: '草稿', cls: 'skip' }
  return { text: status, cls: '' }
}

export function fmtSize(bytes: number | null | undefined): string {
  if (!bytes) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** 降级交付的人话标签（单一格式化真源；非降级返回 null 不渲染；给出阻塞/无可用产物原因维度）。 */
export function stepHealthLabel(
  health?: {
    degraded?: boolean
    failed_step_count?: number
    blocking_failed_step_count?: number
    has_usable_artifact?: boolean
  } | null,
): string | null {
  if (!health?.degraded) return null
  const reasons: string[] = []
  const blocking = health.blocking_failed_step_count ?? 0
  if (blocking > 0) reasons.push(`阻塞 ${blocking} 步`)
  if (health.has_usable_artifact === false) reasons.push('无可用产物')
  const failed = health.failed_step_count ?? 0
  const head = failed > 0 ? `${failed} 步未成功` : '交付'
  return `${head}${reasons.length ? `·${reasons.join('·')}` : ''}·已降级`
}

export function fmtDur(sec: number | null | undefined): string {
  if (!sec) return '—'
  const m = Math.floor(sec / 60)
  const s = Math.round(sec % 60)
  return m > 0 ? `${m}m${s}s` : `${s}s`
}

export function fmtMs(ms: number | null | undefined): string {
  if (!ms) return '—'
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

export interface StatusMeta {
  text: string
  cls: string
}

const RUN_TEXT: Record<RunStatus, string> = {
  queued: '排队中',
  running: '运行中',
  waiting_input: '待审阅',
  completed: '已完成',
  completed_awaiting_delivery: '已完成待交付',
  failed: '失败',
  cancelled: '已取消',
}

export function runStatus(s: RunStatus): StatusMeta {
  return { text: RUN_TEXT[s] ?? s, cls: s }
}

const STEP_TEXT: Record<StepStatus, string> = {
  pending: '等待',
  running: '执行中',
  waiting_input: '待审阅',
  succeeded: '成功',
  skipped: '已跳过',
  failed: '失败',
  cancelled: '已取消',
}

export function stepStatus(s: StepStatus): StatusMeta {
  return { text: STEP_TEXT[s] ?? s, cls: s }
}

const SKIP_REASON_TEXT: Record<string, string> = {
  user_skip: '免审放行',
  upstream_skipped: '上游依赖已跳过',
  when_condition: '条件不满足',
  action_skip: '动作自行跳过',
}

/** skipped 原因（step.output.skipped.reason）展示文案；未识别码回落通用「已跳过」 */
export function skipReasonText(reason: string | undefined): string {
  return (reason ? SKIP_REASON_TEXT[reason] : undefined) ?? '已跳过'
}

const TASK_TEXT: Record<TaskStatus, string> = {
  pending: '等待',
  processing: '生成中',
  succeeded: '成功',
  failed: '失败',
  cancelled: '已取消',
}

export function taskStatus(s: TaskStatus): StatusMeta {
  return { text: TASK_TEXT[s] ?? s, cls: s }
}

export const PURPOSE_TEXT: Record<string, string> = {
  source: '素材',
  brief: '题材简报',
  script: '剧本',
  storyboard: '分镜',
  shot_image: '镜头图',
  final_video: '成片',
  // 多画幅派生产物（A 端点 / B 合成内多路）
  final_video_derived: '成片派生画幅',
  thumbnail: '封面',
  reference_character: '角色参考',
  reference_scene: '场景参考',
  reference_prop: '道具参考',
  archive: '归档',
  characters: '角色设定',
  sets: '场景道具',
  set_log: '素材建档',
  subtitle: '字幕',
  voice: '配音',
  // per-shot 音效绑定行
  sfx: '镜头音效',
  lines: '台词',
  export: '成稿',
  // 小说改编链
  chapters: '章节',
  events: '事件',
  graph: '事件图谱',
  plan: '分集规划',
  regex: '切分正则',
  // 创作画布
  creation: '画布产物',
  creation_video: '画布视频',
  mask: '蒙版',
  // 记忆系统
  memory: '记忆召回',
  memory_log: '记忆日志',
  // 轻松创作反推复用：图片/视频反推结果归档成的可携带参考包
  reverse_pack: '反推参考包',
  // 网址资产（kind=link）默认 purpose
  link: '网址出处',
  // 服务端自写标签与用途补全（与写侧生产点对齐；标签/用途共用 tagText 渲染链）
  text: '文本',
  aigc: 'AI 生成',
  'agent-loop': '自主循环',
  // 自主 Agent 规划轮的位置参数产物（写侧 services/creation-chat/agent-tools-exec.ts 按位次传 purpose，
  // 非 purpose: 字面量形状）；命名与画布链的「立项方案」「分镜草稿」区分开，前者固定步序、后者自主轮次
  agent_lines: '自主循环台词清单',
  agent_plan_draft: '自主循环方案草稿',
  agent_plan_shots: '自主循环规划分镜',
  agent_shots: '自主循环镜头清单',
  asset_library_export: '资产库导出包',
  audit: '改编回查',
  audit_report: '改编回查报告',
  auto: '自动',
  bgm: '背景音乐',
  bgm_ai: 'AI 配乐',
  bgm_library: '曲库配乐',
  chapter: '章节',
  chapter_manifest: '章节清单',
  character_log: '角色建档记录',
  compliance: '合规检查',
  compliance_failed: '合规未通过',
  compliance_report: '合规报告',
  continuity_context: '连续性上下文',
  continuity_entry: '连续性条目',
  continuity_use: '连续性引用',
  cover: '封面',
  'creation-plan': '立项方案',
  creation_audio: '画布音频',
  creation_compose: '画布成片',
  creation_export: '画布导出包',
  creation_frame: '画布帧图',
  creation_image: '画布图片',
  creation_llm: '画布文案',
  creation_subtitle: '画布字幕',
  creation_svg: '画布布局图',
  derived: '派生画幅',
  dialogue_audio: '对白原声',
  dialogue_transcript: '对白转写',
  edit_exchange: '剪辑工程包',
  edit_render: '剪辑成片',
  eval: '评测',
  eval_report: '评测报告',
  final: '成片',
  first_frame: '首帧图',
  first_frame_normalized: '首帧归一',
  frame: '画面帧',
  image: '图片',
  image_analysis: '图片反推',
  'lines-single': '单句台词',
  llm: 'AI 文本',
  manual: '手动',
  materials: '汇编材料',
  mixed: '混合素材',
  monetization: '商业结构设计',
  // 赛事贴片声明式产物（模板 output_purpose 直接落库，非服务端字面量）
  overlay: '赛事贴片',
  prompt_pack: '反推提示词包',
  raw: '原始文本',
  research_sources: '检索来源',
  'review-input': '审阅输入',
  reviewed: '已审阅',
  rework_plan: '返修方案',
  shot_video: '镜头视频',
  stage3d_character: '3D 角色',
  stage3d_model: '3D 模型',
  stage3d_render: '3D 渲染图',
  'storyboard-single': '单镜分镜',
  storyboard_draft: '分镜草稿',
  subtitle_display: '字幕展示',
  subtitle_parse: '字幕解析',
  summary: '摘要',
  // 片首标题字卡的 AI 背景底图（模板 output_purpose 声明，仅字卡选 ai 档时产出）
  title_card_bg: '字卡背景图',
  '9x16': '9:16 竖屏',
  '16x9': '16:9 横屏',
  '1x1': '1:1 方形',
  '4x5': '4:5 竖幅',
  '4x3': '4:3 横屏',
  '3x4': '3:4 竖屏',
  '21x9': '21:9 宽银幕',
  url_fetch: '网址抓取',
  video: '视频',
  video_analysis: '视频解析',
  video_first_frame: '视频首帧',
  with_audio: '含配音',
  with_subtitle: '含字幕',
  workbench: '分镜工作台',
}

export function purposeText(p: string): string {
  return PURPOSE_TEXT[p] ?? p
}

/** 资产标签/用途的统一可见文本链：actionText（action 字典含 TAG_TEXT）→ purposeText → 原样 */
export function tagText(value: string | undefined): string {
  if (!value) return ''
  const action = actionText(value)
  return action !== value ? action : purposeText(value)
}

/** 运行失败原因的历史前缀转写：`<stepKey>: <msg>` 中前缀经人话名链转写，映射不到整串原样返回 */
export function runErrorText(
  raw: string | null | undefined,
  labelOf?: (key: string) => string | undefined,
): string {
  if (!raw) return ''
  const m = /^([a-z_]+): ([\s\S]+)$/.exec(raw)
  if (!m) return raw
  const key = m[1]!
  const msg = m[2]!
  const fromLabel = labelOf?.(key)
  const human =
    fromLabel && fromLabel !== key
      ? fromLabel
      : (() => {
          const mapped = tagText(key)
          return mapped !== key ? mapped : ''
        })()
  return human ? `${human}: ${msg}` : raw
}

/** 失败步骤身份徽标：空标题不渲染；错误正文已含同名步骤标题时不重复显示（标题来自已加载步骤，不另建字典） */
export function failedStepBadgeOf(
  errorText: string,
  stepTitle: string | undefined | null,
): string {
  const title = stepTitle?.trim()
  if (!title) return ''
  if (errorText.includes(title)) return ''
  return `失败步骤：${title}`
}

/** 运行失败原因摘要：先经 runErrorText 人话转写，再按站点档位截断并加省略号；空值返回空串 */
export function summarizeRunError(
  raw: string | null | undefined,
  cap: number,
  labelOf?: (key: string) => string | undefined,
): string {
  const text = runErrorText(raw, labelOf)
  if (!text) return ''
  return text.length > cap ? `${text.slice(0, cap)}…` : text
}

export const KIND_TEXT: Record<string, string> = {
  text: '文本',
  image: '图片',
  video: '视频',
  audio: '音频',
  file: '文件',
  archive: '归档',
  link: '网址',
}

/** 用量计费类型的中文标签（stats usage 的 kind 维度；llm / 图片 / 视频 / 语音 / 转写 / 音乐） */
export const COST_KIND_TEXT: Record<string, string> = {
  llm: 'LLM',
  image: '图片',
  video: '视频',
  tts: '语音',
  asr: '转写',
  music: '音乐',
}

export const PLATFORM_TEXT: Record<string, string> = {
  douyin: '抖音',
  wechat_channels: '视频号',
  kuaishou: '快手',
  xiaohongshu: '小红书',
  bilibili: 'B站',
  other: '其他',
}

/** 成本展示：0 → ¥0；< 1 元 4 位小数；否则 2 位（null/undefined → —） */
export function fmtCost(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  if (n === 0) return '¥0'
  return `¥${n < 1 ? n.toFixed(4) : n.toFixed(2)}`
}

/** 非货币量纲的中文单位（币种走符号，不在此表） */
const BALANCE_UNIT_TEXT: Record<string, string> = {
  count: '次',
  token: 'token',
  characters: '字符',
  seconds: '秒',
  percent: '%',
  quota: '额度',
}

/**
 * 余额数值展示：CNY/USD 前挂符号，其余量纲后缀带单位（不拿「次」吞掉秒 / 字符）。
 * 欠费为负原样带符号，绝不夹到 0；整数量不补小数位，非整数按量级收敛到 4 位 / 2 位。
 */
export function fmtBalanceAmount(
  n: number | null | undefined,
  unit: string | null | undefined,
): string {
  if (n === null || n === undefined) return '—'
  const u = unit ?? 'count'
  const sign = n < 0 ? '-' : ''
  const abs = Math.abs(n)
  const num = Number.isInteger(abs)
    ? String(abs)
    : abs < 1
      ? abs.toFixed(4)
      : abs.toFixed(2)
  if (u === 'CNY') return `${sign}¥${num}`
  if (u === 'USD') return `${sign}$${num}`
  return `${num} ${BALANCE_UNIT_TEXT[u] ?? u}`
}

const BATCH_TEXT: Record<string, string> = {
  running: '进行中',
  completed: '已完成',
  partial_failed: '部分失败',
  failed: '失败',
  cancelled: '已取消',
}

/** 批次状态展示（badge class 直接用 batch status；partial_failed 全局补 warn 色） */
export function batchStatus(s: string): StatusMeta {
  return { text: BATCH_TEXT[s] ?? s, cls: s }
}

const WORKFLOW_TEXT: Record<string, string> = {
  draft: '草稿',
  active: '进行中',
  paused: '已暂停',
  done: '已完成',
  cancelled: '已取消',
}
// 链态 badge 复用 run 状态色类（queued/running/waiting_input/completed/cancelled），避免新增样式
const WORKFLOW_CLS: Record<string, string> = {
  draft: 'queued',
  active: 'running',
  paused: 'waiting_input',
  done: 'completed',
  cancelled: 'cancelled',
}

/** 编排链状态展示（文字徽章 + 复用色类，非仅色编码） */
export function workflowStatus(s: string): StatusMeta {
  return { text: WORKFLOW_TEXT[s] ?? s, cls: WORKFLOW_CLS[s] ?? s }
}

/** 数量展示（≥1 万缩为「x.x 万」） */
export function fmtQty(n: number): string {
  return n >= 10000 ? `${(n / 10000).toFixed(1)} 万` : String(Math.round(n))
}

/**
 * 输入摘要（前 3 键，超 80 字截断；批次内运行的行内标识）。
 * `_` 前缀键是链路内部字段（调用方戳、运行参数包等），不是用户输入的素材——上屏即泄露内部术语，
 * 一律不进摘要；UI 建的 run 只有 {idea,_params,_caller} 三键时，摘要只剩 idea。
 */
export function inputSummary(
  input: Record<string, unknown> | null | undefined,
): string {
  if (!input) return '—'
  const s = Object.entries(input)
    .filter(
      ([k, v]) =>
        !k.startsWith('_') && v !== null && v !== undefined && v !== '',
    )
    .slice(0, 3)
    .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(' · ')
  return s.length > 80 ? s.slice(0, 80) + '…' : s || '—'
}

// ===== 图像检测展示 =====

export const QUALITY_TEXT: Record<string, string> = {
  ok: '正常',
  black: '疑似黑图',
  flat: '疑似纯色空白图',
  broken: '疑似损坏图',
  no_file: '文件缺失',
  ffmpeg_unavailable: '无法检测（ffmpeg 不可用）',
}

/** 检测原因 → 中文文案（未知原因原样展示） */
export function qualityText(reason: string | null | undefined): string {
  if (!reason) return '未知'
  return QUALITY_TEXT[reason] ?? reason
}

/** 取资产 params.quality（无/脏数据 → null；调用方仅对 ok===false 显示异常徽标） */
export function parseAssetQuality(a: Asset): ImageQuality | null {
  const raw = a.params?.['quality']
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  return {
    ok: typeof rec['ok'] === 'boolean' ? rec['ok'] : null,
    reason: typeof rec['reason'] === 'string' ? rec['reason'] : 'unknown',
  }
}

// ===== 合规审核标记展示（前端最小面：params.compliance → 状态徽章） =====

export interface AssetCompliance {
  status: 'pass' | 'warn' | 'block'
  hits: number
  checkedAt: number | null
}

const COMPLIANCE_STATUS = new Set(['pass', 'warn', 'block'])

/** 取资产 params.compliance（ compliance_check 写回；无/脏数据 → null） */
export function parseAssetCompliance(a: Asset): AssetCompliance | null {
  const raw = a.params?.['compliance']
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  if (
    typeof rec['status'] !== 'string' ||
    !COMPLIANCE_STATUS.has(rec['status'])
  )
    return null
  return {
    status: rec['status'] as AssetCompliance['status'],
    hits: Array.isArray(rec['hits']) ? rec['hits'].length : 0,
    checkedAt: typeof rec['checkedAt'] === 'number' ? rec['checkedAt'] : null,
  }
}

// ===== 网址资产出处（kind=link：params.link → 预览舞台与缩略图域名角标） =====

/** 取网址资产的 params.link（非 link 资产 / 脏数据 → null；url 缺失即视为不可用） */
export function parseAssetLink(a: Asset): AssetLinkInfo | null {
  if (a.kind !== 'link') return null
  const raw = a.params?.['link']
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  if (typeof rec['url'] !== 'string' || !rec['url']) return null
  return {
    url: rec['url'],
    host: typeof rec['host'] === 'string' ? rec['host'] : safeHost(rec['url']),
    title: typeof rec['title'] === 'string' ? rec['title'] : null,
    at: typeof rec['at'] === 'number' ? rec['at'] : 0,
  }
}

/** 实体参考图角色文案（基准/状态/视角） */
export const ENTITY_REF_ROLE_TEXT: Record<string, string> = {
  base: '基准',
  state: '状态',
  view: '视角',
}

export function entityRefRoleText(role: string): string {
  return ENTITY_REF_ROLE_TEXT[role] ?? role
}

/** 形象摘要文案：角色 · 状态 · 视角（空键略过） */
export function variantCaption(v: {
  role: string
  stateKey: string | null
  viewKey: string | null
}): string {
  const parts = [entityRefRoleText(v.role)]
  if (v.stateKey) parts.push(v.stateKey)
  if (v.viewKey) parts.push(v.viewKey)
  return parts.join(' · ')
}

/** params.host 缺失时的兜底解析；非法 URL 返回空串（调用方按无域名展示） */
function safeHost(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}
