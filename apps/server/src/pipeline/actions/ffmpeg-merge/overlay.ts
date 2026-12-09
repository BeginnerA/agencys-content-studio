/**
 * 贴片时间轴：成片内限时文字层（顶部对阵条 / 中上大字 / 居中 / 下区提示）。
 * 计划来自 overlay-json 文本资产；本模块只做解析规整与 drawtext 发射，不碰音频、字幕与水印链路。
 * 时间一律为成片绝对秒（含片头位移），与 cover_at 同一口径；字号按 1920 设计高给出，输出按高度等比换算。
 */
import { escapeDrawtext, escapeFilterPath } from './title-card'
import { round3 } from './util'

export type OverlayPosition = 'top' | 'upper-center' | 'center' | 'lower-center'

export interface OverlaySpec {
  start: number
  end: number
  text: string
  position: OverlayPosition
  size: number
  color: string
  outlineColor: string
  outline: number
}

export const OVERLAY_MAX_COUNT = 24
const POSITIONS: readonly OverlayPosition[] = ['top', 'upper-center', 'center', 'lower-center']

function hexColor(v: unknown, fallback: string): string {
  if (typeof v !== 'string') return fallback
  const m = /^#?([0-9a-fA-F]{6})$/.exec(v.trim())
  return m ? `#${m[1]!.toUpperCase()}` : fallback
}

function finiteNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/** 解析 overlay-json：非法 JSON 抛错（契约破坏不静默放行）；逐条非法只丢弃计数，不阻断成片 */
export function parseOverlayPlan(
  raw: string,
  opts: { totalSec: number; defaultSize: number },
): { overlays: OverlaySpec[]; dropped: number } {
  const obj = JSON.parse(raw) as { overlays?: unknown }
  const list = Array.isArray(obj?.overlays) ? obj.overlays : []
  const out: OverlaySpec[] = []
  let dropped = 0
  for (const item of list) {
    if (out.length >= OVERLAY_MAX_COUNT) {
      dropped += 1
      continue
    }
    const rec = (item ?? {}) as Record<string, unknown>
    const text = typeof rec['text'] === 'string' ? rec['text'].replace(/[\r\n]+/g, ' ').trim() : ''
    const startRaw = finiteNum(rec['start'])
    const endRaw = finiteNum(rec['end'])
    if (!text || startRaw === null || endRaw === null) {
      dropped += 1
      continue
    }
    const start = round3(Math.max(0, Math.min(startRaw, opts.totalSec)))
    const end = round3(Math.max(0, Math.min(endRaw, opts.totalSec)))
    if (end - start <= 0.05) {
      dropped += 1
      continue
    }
    const posRaw = typeof rec['position'] === 'string' ? rec['position'].trim() : ''
    const position = (POSITIONS as readonly string[]).includes(posRaw) ? (posRaw as OverlayPosition) : 'upper-center'
    const sizeRaw = finiteNum(rec['size'])
    const outlineRaw = finiteNum(rec['outline'])
    out.push({
      start,
      end,
      text,
      position,
      size: sizeRaw !== null && sizeRaw > 0 ? Math.round(sizeRaw) : opts.defaultSize,
      color: hexColor(rec['color'], '#FFFFFF'),
      outlineColor: hexColor(rec['outline_color'], '#000000'),
      outline: outlineRaw !== null && outlineRaw >= 0 ? Math.round(outlineRaw) : 4,
    })
  }
  return { overlays: out, dropped }
}

const yExpr = (p: OverlayPosition): string =>
  p === 'top' ? 'h*0.06' : p === 'upper-center' ? 'h*0.26' : p === 'center' ? '(h-text_h)/2' : 'h*0.76'

const ffColor = (c: string): string => `0x${c.slice(1)}`

/** 一条贴片一个 drawtext，时间窗走 enable='between(t,a,b)'；纯函数，探针直测 */
export function buildOverlayFilters(
  overlays: OverlaySpec[],
  opts: { fontAbs: string; width: number; height: number },
): string[] {
  const font = escapeFilterPath(opts.fontAbs)
  const scale = opts.height / 1920
  return overlays.map((o) => {
    const fontSize = Math.max(8, Math.round(o.size * scale))
    return `drawtext=fontfile='${font}':text='${escapeDrawtext(o.text)}':x=(w-text_w)/2:y=${yExpr(o.position)}:fontsize=${fontSize}:fontcolor=${ffColor(o.color)}:borderw=${o.outline}:bordercolor=${ffColor(o.outlineColor)}:enable='between(t,${o.start},${o.end})'`
  })
}