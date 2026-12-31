/**
 * 多轨剪辑文档（doc）的版本化契约、帧对齐与默认值。
 * 文档由视频轨 / 叠加轨 / 文字轨 / 音频轨构成，每轨持有不重叠的片段；
 * 全量在本文件做 Zod 校验（字段缺失、取值越界、同轨重叠、时间倒挂、id 重复、跨轨字段混用均拒收）。
 * 时间字段（startSec / inSec / outSec）按文档 fps 对齐到最近帧，再由服务层落库。
 */
import { z } from 'zod'
import { TRANSITIONS } from '../compose-config'

export const EDIT_DOC_VERSION = 1 as const

/** 可用转场类型（与合成域转场枚举同源，排除表示「无转场」的 none） */
export const EDIT_TRANSITION_TYPES = TRANSITIONS.filter((t) => t !== 'none')

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/
const hexColor = z.string().regex(HEX_COLOR, '颜色需为 #rrggbb')
const positiveId = z.number().int().positive()
const timeSec = z.number().finite().min(0).max(86_400)

const transitionSchema = z.strictObject({
  type: z.string().refine((v) => (EDIT_TRANSITION_TYPES as readonly string[]).includes(v), `转场类型需为 ${EDIT_TRANSITION_TYPES.join('/')} 之一`),
  durSec: z.number().finite().positive().max(10),
})

const transformSchema = z.strictObject({
  x: z.number().finite(),
  y: z.number().finite(),
  w: z.number().finite().positive(),
  h: z.number().finite().positive(),
  opacity: z.number().finite().min(0).max(1),
})

const textStyleSchema = z.strictObject({
  fontSize: z.number().int().min(8).max(500).optional(),
  color: hexColor.optional(),
  outlineColor: hexColor.optional(),
  outlineWidth: z.number().finite().min(0).max(20).optional(),
  align: z.enum(['top', 'center', 'bottom']).optional(),
  /** 自由摆放时文字块中心的归一化坐标（画布宽/高 0..1）；缺省走 align 的默认位置 */
  x: z.number().finite().min(0).max(1).optional(),
  y: z.number().finite().min(0).max(1).optional(),
})

const clipBaseShape = {
  id: z.string().min(1).max(64),
  assetId: positiveId.nullable(),
  startSec: timeSec,
  inSec: timeSec,
  outSec: timeSec,
  volume: z.number().finite().min(0).max(2).optional(),
  fadeInSec: z.number().finite().min(0).max(600).optional(),
  fadeOutSec: z.number().finite().min(0).max(600).optional(),
  transition: transitionSchema.optional(),
  text: z.string().max(2000).optional(),
  style: textStyleSchema.optional(),
  transform: transformSchema.optional(),
}

const clipSchema = z.strictObject(clipBaseShape)

const trackSchema = z.strictObject({
  id: z.string().min(1).max(64),
  kind: z.enum(['video', 'overlay', 'audio', 'text']),
  name: z.string().min(1).max(80),
  muted: z.boolean(),
  locked: z.boolean(),
  clips: z.array(clipSchema).max(500),
})

const docBaseSchema = z.strictObject({
  version: z.literal(EDIT_DOC_VERSION),
  tracks: z.array(trackSchema).max(64),
})

export type EditTrackKind = 'video' | 'overlay' | 'audio' | 'text'
export type EditTransition = z.infer<typeof transitionSchema>
export type EditTransform = z.infer<typeof transformSchema>
export type EditTextStyle = z.infer<typeof textStyleSchema>
export type EditClip = z.infer<typeof clipSchema>
export type EditTrack = z.infer<typeof trackSchema>
export type EditDoc = z.infer<typeof docBaseSchema>

export class EditDocError extends Error {
  constructor(public readonly issues: string[]) {
    super(`剪辑文档非法: ${issues.join('；')}`)
    this.name = 'EditDocError'
  }
}

export interface EditDocParseResult {
  ok: boolean
  doc: EditDoc | null
  issues: string[]
  /** 帧对齐时被取整修正的时间字段数（0 = 原本就在帧格上） */
  snapped: number
}

/** 片段时长：素材裁切区间长度（时间轴上占据的秒数） */
export function clipDurationSec(clip: Pick<EditClip, 'inSec' | 'outSec'>): number {
  return Math.max(0, clip.outSec - clip.inSec)
}

/** 片段结束点（轨道内绝对秒） */
export function clipEndSec(clip: Pick<EditClip, 'startSec' | 'inSec' | 'outSec'>): number {
  return clip.startSec + clipDurationSec(clip)
}

/** 文档总时长 = 全部轨片段最远结束点（空文档为 0） */
export function docTotalSec(doc: EditDoc): number {
  let max = 0
  for (const track of doc.tracks) {
    for (const clip of track.clips) max = Math.max(max, clipEndSec(clip))
  }
  return Math.round(max * 1000) / 1000
}

export function docClipCount(doc: EditDoc): number {
  return doc.tracks.reduce((n, t) => n + t.clips.length, 0)
}

/**
 * 卡片封面候选：时间轴上最早出现的那一帧「画面」素材 id。
 * 主画面轨优先，其次叠加轨——音频轨与字幕轨没有画面可取。
 * 返回 null 表示文档里没有任何能出封面的画面，由视图侧回落到画幅轮廓。
 */
export function docCoverAssetId(doc: EditDoc): number | null {
  for (const kind of ['video', 'overlay'] as const) {
    let best: number | null = null
    let bestStart = Number.POSITIVE_INFINITY
    for (const track of doc.tracks) {
      if (track.kind !== kind) continue
      for (const clip of track.clips) {
        if (clip.assetId === null || clip.startSec >= bestStart) continue
        best = clip.assetId
        bestStart = clip.startSec
      }
    }
    if (best !== null) return best
  }
  return null
}

/** 秒对齐到最近帧（保留 6 位小数，避免浮点尾差） */
export function snapToFrame(sec: number, fps: number): number {
  if (!(fps > 0)) return sec
  return Math.round((Math.round(sec * fps) / fps) * 1e6) / 1e6
}

function snapDocTimes(doc: EditDoc, fps: number): { doc: EditDoc; snapped: number } {
  let snapped = 0
  const snap = (v: number): number => {
    const next = snapToFrame(v, fps)
    if (Math.abs(next - v) > 1e-9) snapped += 1
    return next
  }
  const tracks = doc.tracks.map((t) => ({
    ...t,
    clips: t.clips.map((c) => ({
      ...c,
      startSec: snap(c.startSec),
      inSec: snap(c.inSec),
      outSec: snap(c.outSec),
    })),
  }))
  return { doc: { ...doc, tracks }, snapped }
}

/** 结构不变量检查：id 唯一、时间倒挂、同轨重叠、按轨类型禁止无关字段 */
function collectDocIssues(doc: EditDoc): string[] {
  const issues: string[] = []
  const trackIds = new Set<string>()
  const clipIds = new Set<string>()
  doc.tracks.forEach((track, ti) => {
    const tp = `tracks.${ti}`
    if (trackIds.has(track.id)) issues.push(`${tp}.id: 轨道 id 重复: ${track.id}`)
    trackIds.add(track.id)
    track.clips.forEach((clip, ci) => {
      const cp = `${tp}.clips.${ci}`
      if (clipIds.has(clip.id)) issues.push(`${cp}.id: 片段 id 重复: ${clip.id}`)
      clipIds.add(clip.id)
      if (!(clip.outSec > clip.inSec)) issues.push(`${cp}: outSec(${clip.outSec}) 须大于 inSec(${clip.inSec})`)
      if (track.kind !== 'text' && clip.assetId === null) issues.push(`${cp}.assetId: ${track.kind} 轨片段需引用资产`)
      if (track.kind !== 'audio' && (clip.volume !== undefined || clip.fadeInSec !== undefined || clip.fadeOutSec !== undefined)) {
        issues.push(`${cp}: volume/fade 仅适用于 audio 轨`)
      }
      if (track.kind !== 'text' && (clip.text !== undefined || clip.style !== undefined)) {
        issues.push(`${cp}: text/style 仅适用于 text 轨`)
      }
      if (track.kind !== 'overlay' && clip.transform !== undefined) issues.push(`${cp}: transform 仅适用于 overlay 轨`)
      if (track.kind !== 'video' && clip.transition !== undefined) issues.push(`${cp}: transition 仅适用于 video 轨`)
      if (track.kind === 'text' && !(clip.text && clip.text.trim())) issues.push(`${cp}.text: text 轨片段需填写文字`)
    })
    // 同轨重叠：按起点升序，后一段起点不得早于前一段结束点
    const sorted = [...track.clips].sort((a, b) => a.startSec - b.startSec || a.id.localeCompare(b.id))
    for (let i = 1; i < sorted.length; i += 1) {
      const prev = sorted[i - 1]!
      const cur = sorted[i]!
      const prevEnd = clipEndSec(prev)
      if (cur.startSec < prevEnd - 1e-6) {
        issues.push(`${tp}.clips: 同轨片段重叠（${prev.id} 结束于 ${prevEnd}s，${cur.id} 起于 ${cur.startSec}s）`)
      }
    }
  })
  return issues
}

/**
 * 校验任意输入是否为合法剪辑文档；不抛错，供路由与探针直接读判据。
 * 传入 fps 时先对齐时间字段到帧格再跑结构检查（「按 fps 取整」的唯一实现点）。
 */
export function parseEditDoc(raw: unknown, opts: { fps?: number } = {}): EditDocParseResult {
  const base = docBaseSchema.safeParse(raw)
  if (!base.success) {
    const issues = base.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
    return { ok: false, doc: null, issues, snapped: 0 }
  }
  let doc = base.data
  let snapped = 0
  if (opts.fps !== undefined && opts.fps > 0) {
    const s = snapDocTimes(doc, opts.fps)
    doc = s.doc
    snapped = s.snapped
  }
  const issues = collectDocIssues(doc)
  if (issues.length > 0) return { ok: false, doc: null, issues, snapped }
  return { ok: true, doc, issues: [], snapped }
}

/** 解析并要求合法，非法抛 EditDocError（服务层唯一入口） */
export function requireEditDoc(raw: unknown, opts: { fps?: number } = {}): EditDoc {
  const r = parseEditDoc(raw, opts)
  if (!r.doc) throw new EditDocError(r.issues)
  return r.doc
}

/** 空文档（新建默认） */
export function defaultEditDoc(): EditDoc {
  return { version: EDIT_DOC_VERSION, tracks: [] }
}

/** 标准四轨模板（视频 / 叠加 / 字幕 / 音频，均为空轨） */
export function standardEditDoc(): EditDoc {
  return {
    version: EDIT_DOC_VERSION,
    tracks: [
      { id: 'track-video', kind: 'video', name: '视频', muted: false, locked: false, clips: [] },
      { id: 'track-overlay', kind: 'overlay', name: '叠加', muted: false, locked: false, clips: [] },
      { id: 'track-text', kind: 'text', name: '字幕', muted: false, locked: false, clips: [] },
      { id: 'track-audio', kind: 'audio', name: '音频', muted: false, locked: false, clips: [] },
    ],
  }
}
