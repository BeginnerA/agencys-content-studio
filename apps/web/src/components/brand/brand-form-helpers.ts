/**
 * 品牌设置纯逻辑辅助
 * 无响应式依赖：类型守卫 / 百分比换算 / 位置规范化 / 常量表 / 品牌浅合并 / 槽文件路径 /
 * 上层继承态换算（表单回填与「只写偏离字段」的补丁共用同一套缺省判据）/ 上层摘要行文案。
 * 三 scope 的默认值只有本文件一份：界面不再各自兜底，全局改了才会跟着改。
 */
import type {
  BrandConfig,
  BrandMaterialSlot,
  SubtitleStyleConfig,
  WatermarkConfig,
  BrandSlotKey,
  WatermarkPosition,
} from '../../lib/types'

export const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)
export function normBrand(v: unknown): BrandConfig {
  return isObj(v) ? (v as BrandConfig) : {}
}

export const WM_POSITIONS: Array<{ v: WatermarkPosition; t: string }> = [
  { v: 'tl', t: '左上' },
  { v: 'tc', t: '上中' },
  { v: 'tr', t: '右上' },
  { v: 'ml', t: '左中' },
  { v: 'mc', t: '正中' },
  { v: 'mr', t: '右中' },
  { v: 'bl', t: '左下' },
  { v: 'bc', t: '下中' },
  { v: 'br', t: '右下' },
]

/** 存储值 → 显示百分比（容忍脏数据） */
export function pctShow(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v)
    ? +(v * 100).toFixed(3)
    : fallback
}
/** 显示百分比 → 存储值（前端温和 clamp，服务端硬 clamp 兜底） */
export function pctStore(v: number, lo: number, hi: number): number {
  const c = Math.min(hi, Math.max(lo, Number(v) || 0))
  return Number((c / 100).toFixed(5))
}
export function posOf(v: unknown): WatermarkPosition {
  return WM_POSITIONS.some((p) => p.v === v) ? (v as WatermarkPosition) : 'br'
}
export function marginOf(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v)
    ? Math.round(Math.min(200, Math.max(0, v)))
    : 24
}

/** 字幕样式表单（与服务端 buildSubtitleStyle 公式基线一致的展示默认值） */
export const SUB_DEFAULTS = {
  font: 'Noto Sans CJK SC',
  size: 4,
  color: '#FFFFFF',
  outlineColor: '#000000',
  outline: 0.09,
  shadow: 0,
  marginV: 2,
  alignment: 2 as 2 | 5 | 8,
  bold: false,
}

/** 前端镜像 mergeBrand：槽内字段级浅合并（展示用） */
export function mergeFront(...layers: unknown[]): BrandConfig {
  const out: BrandConfig = {}
  for (const layer of layers) {
    if (!isObj(layer)) continue
    const l = layer as BrandConfig
    if (isObj(l.subtitle)) out.subtitle = { ...out.subtitle, ...l.subtitle }
    if (isObj(l.watermark)) out.watermark = { ...out.watermark, ...l.watermark }
    if (isObj(l.intro)) out.intro = { ...out.intro, ...l.intro }
    if (isObj(l.outro)) out.outro = { ...out.outro, ...l.outro }
    if (isObj(l.compliance))
      out.compliance = { ...out.compliance, ...l.compliance }
  }
  return out
}

export function fileOf(b: BrandConfig, slot: BrandSlotKey): string {
  const f = b[slot]?.file
  return typeof f === 'string' ? f : ''
}

// ---------- 上层继承态（表单显示单位） ----------

/** 水印的继承态显示值：镜像服务端 sanitizeWatermark 的 clamp 前缺省 + enabled 缺省即开 */
export interface WmEffective {
  enabled: boolean
  position: WatermarkPosition
  /** 显示 % */
  opacity: number
  /** 显示 % */
  width: number
  /** px */
  margin: number
}

export function wmEffective(
  wm: WatermarkConfig | null | undefined,
): WmEffective {
  return {
    enabled: wm ? wm.enabled !== false : true,
    position: posOf(wm?.position),
    opacity: pctShow(wm?.opacity, 90),
    width: pctShow(wm?.width_pct, 15),
    margin: marginOf(wm?.margin_px),
  }
}

/** 字幕样式的继承态显示值：与 buildSubtitleStyle 的字段缺省同形（也是表单各控件的初值来源） */
export interface SubEffective {
  font: string
  /** 显示 %（成片短边）：竖屏取窄边，与 subtitleFontSize 同口径 */
  size: number
  color: string
  outlineColor: string
  /** 显示 %（帧高） */
  outline: number
  /** ASS Shadow 原值 */
  shadow: number
  /** 显示 %（帧高） */
  marginV: number
  align: 2 | 5 | 8
  bold: boolean
}

export function subEffective(
  s: SubtitleStyleConfig | null | undefined,
): SubEffective {
  const cfg = s && typeof s === 'object' ? s : undefined
  return {
    font:
      typeof cfg?.font === 'string' && cfg.font ? cfg.font : SUB_DEFAULTS.font,
    size: pctShow(cfg?.size_pct, SUB_DEFAULTS.size),
    color: typeof cfg?.color === 'string' ? cfg.color : SUB_DEFAULTS.color,
    outlineColor:
      typeof cfg?.outline_color === 'string'
        ? cfg.outline_color
        : SUB_DEFAULTS.outlineColor,
    outline: pctShow(cfg?.outline_pct, SUB_DEFAULTS.outline),
    shadow:
      typeof cfg?.shadow === 'number' && Number.isFinite(cfg.shadow)
        ? cfg.shadow
        : SUB_DEFAULTS.shadow,
    marginV: pctShow(cfg?.margin_v_pct, SUB_DEFAULTS.marginV),
    align: cfg?.alignment === 5 || cfg?.alignment === 8 ? cfg.alignment : 2,
    bold: cfg?.bold === true,
  }
}

/**
 * 下层只写「与继承值真正偏离」的水印字段：数值相等就不写进下层，
 * 否则一次保存会把上层的当前观感钉成快照，之后改全局再也跟不上。
 * 比较落在要写出去的那个值上：40.4px 取整后与继承的 40px 相同，算跟随不算偏离。
 */
export function wmDiffPatch(
  form: WmEffective,
  base: WmEffective,
): WatermarkConfig {
  const out: WatermarkConfig = {}
  if (form.position !== base.position) out.position = form.position
  const opacity = pctStore(form.opacity, 5, 100)
  if (opacity !== pctStore(base.opacity, 5, 100)) out.opacity = opacity
  const width = pctStore(form.width, 3, 50)
  if (width !== pctStore(base.width, 3, 50)) out.width_pct = width
  const margin = Math.round(Math.min(200, Math.max(0, form.margin)))
  if (margin !== Math.round(base.margin)) out.margin_px = margin
  if (form.enabled !== base.enabled) out.enabled = form.enabled
  return out
}

/** 合规两开关的继承态（缺省即开，仅显式 false 关闭——与服务端 sanitizeCompliance 同判据） */
export function complianceEffective(c: BrandConfig['compliance']) {
  return {
    enabled: c ? c.enabled !== false : true,
    checkEnabled: c ? c.check_enabled !== false : true,
  }
}

/**
 * 字幕字体可选表。值是写进 ASS 的 FontName，必须与系统字体族名逐字对齐；
 * 本机（Windows + 随包 ffmpeg）实测这些名字各自能解析出不同字形，而未安装的字族
 * 会被 libass 静默回落到默认字形——所以标「需已安装」的项只在装了的机器上才有效果。
 */
export const SUB_FONT_OPTIONS: Array<{ v: string; t: string }> = [
  { v: 'Noto Sans CJK SC', t: '思源黑体（服务端默认名）' },
  { v: 'Microsoft YaHei', t: '微软雅黑' },
  { v: 'SimHei', t: '黑体' },
  { v: 'SimSun', t: '宋体' },
  { v: 'KaiTi', t: '楷体' },
  { v: 'FangSong', t: '仿宋' },
  { v: 'LiSu', t: '隶书' },
  { v: 'YouYuan', t: '幼圆' },
  { v: 'STXihei', t: '华文细黑（需已安装）' },
  { v: 'Noto Sans SC', t: '思源黑体 SC（需已安装）' },
]

/**
 * 当前值不在可选表里时补一枚原样选项置顶：存量配置里手填过的字体名，不会因为
 * 输入框换成下拉框就被改写成列表中的另一个字族（改写等于偷偷改了成片字形）。
 */
export function fontOptionsWith(
  current: string,
): Array<{ v: string; t: string }> {
  const c = current.trim()
  if (!c || SUB_FONT_OPTIONS.some((o) => o.v === c)) return SUB_FONT_OPTIONS
  return [{ v: c, t: `${c}（自定义，不在内置列表）` }, ...SUB_FONT_OPTIONS]
}

/** 素材槽来源描述（asset_id 优先 → file → 无；镜像服务端 resolveMaterialPath 语义），不含层名前缀 */
export function slotSourceDetail(
  slot: BrandMaterialSlot | null | undefined,
  assetName?: (id: number) => string,
): string {
  if (!slot) return '未配置（合成时跳过）'
  if (slot.enabled === false) return '已禁用（合成时跳过）'
  if (typeof slot.asset_id === 'number' && slot.asset_id > 0) {
    const name = assetName?.(slot.asset_id)
    return name ? `项目资产 ${name}` : `项目资产 #${slot.asset_id}`
  }
  if (slot.file) return `平台文件「${slot.file}」`
  return '未配置来源（合成时跳过）'
}

/** 水印参数摘要（清洗前缺省同 wmEffective），不含层名前缀 */
export function wmParamsDetail(wm: WatermarkConfig | null | undefined): string {
  const e = wmEffective(wm)
  const posText = WM_POSITIONS.find((p) => p.v === e.position)?.t ?? '右下'
  return `位置 ${posText} · 透明度 ${Math.round(e.opacity)}% · 宽度 ${Math.round(e.width)}% · 边距 ${e.margin}px`
}

export const SLOT_TEXT: Record<BrandSlotKey, string> = {
  watermark: '水印',
  intro: '片头',
  outro: '片尾',
}

/** 摘要行能覆盖的区块：三个素材槽 + 字幕样式 + 合规两开关 */
export type LayerKind =
  'watermark' | 'intro' | 'outro' | 'subtitle' | 'compliance'

/**
 * 某一层品牌配置的一行摘要（project 层展示平台层、run 层展示平台+项目合并层，
 * 两处共用同一套措辞与缺省判据，避免界面各写一份「继承值」文案）。
 * `label` 是前缀（'全局' / '继承'），`assetName` 仅用于把 asset_id 翻成可读名。
 */
export function layerSummary(
  label: string,
  b: BrandConfig,
  kind: LayerKind,
  assetName?: (id: number) => string,
): string {
  if (kind === 'subtitle') {
    const s = subEffective(b.subtitle)
    return `${label}：字体 ${s.font} · 字号 ${s.size}% 短边 · 底边距 ${s.marginV}%`
  }
  if (kind === 'compliance') {
    const c = complianceEffective(b.compliance)
    return `${label}：角标${c.enabled ? '启用' : '关闭'} · 检查${c.checkEnabled ? '启用' : '关闭'}`
  }
  if (kind === 'watermark') {
    return `${label}：${slotSourceDetail(b.watermark, assetName)} · ${wmParamsDetail(b.watermark)}`
  }
  return `${label}：${slotSourceDetail(b[kind], assetName)}`
}
