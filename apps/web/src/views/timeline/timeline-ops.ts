/**
 * 时间轴纯运算：帧对齐、吸附、同轨不重叠约束、移动/裁剪/拆分的目标值计算。
 * 不依赖 Vue，编辑器组件与组合式函数共用这一份几何规则。
 */
import type {
  EditClip,
  EditDoc,
  EditTrack,
  EditTrackKind,
} from '../../lib/types'

export const EPS = 1e-4

export function snapSec(sec: number, fps: number): number {
  if (!(fps > 0)) return sec
  return Math.round((Math.round(sec * fps) / fps) * 1e6) / 1e6
}

export function clipDur(clip: Pick<EditClip, 'inSec' | 'outSec'>): number {
  return Math.max(0, clip.outSec - clip.inSec)
}

export function clipEnd(
  clip: Pick<EditClip, 'startSec' | 'inSec' | 'outSec'>,
): number {
  return clip.startSec + clipDur(clip)
}

export function docTotalSec(doc: EditDoc): number {
  let max = 0
  for (const t of doc.tracks)
    for (const c of t.clips) max = Math.max(max, clipEnd(c))
  return Math.round(max * 1000) / 1000
}

export function sortedClips(track: EditTrack): EditClip[] {
  return [...track.clips].sort(
    (a, b) => a.startSec - b.startSec || a.id.localeCompare(b.id),
  )
}

/** 全部片段边界（含 0），供吸附候选使用 */
export function clipBoundaries(
  doc: EditDoc,
  exclude?: { trackId: string; clipId: string },
): number[] {
  const out = new Set<number>([0])
  for (const track of doc.tracks) {
    for (const c of track.clips) {
      if (exclude && track.id === exclude.trackId && c.id === exclude.clipId)
        continue
      out.add(snapSec(c.startSec, 6))
      out.add(snapSec(clipEnd(c), 6))
    }
  }
  return [...out]
}

/** 磁吸：value 距离最近候选在阈值内则吸到候选值，否则原样返回 */
export function snapWithMagnet(
  value: number,
  candidates: number[],
  thresholdSec: number,
): number {
  let best: number | null = null
  let bestDist = thresholdSec
  for (const c of candidates) {
    const d = Math.abs(c - value)
    if (d <= bestDist) {
      best = c
      bestDist = d
    }
  }
  return best ?? value
}

/** 从期望起点向后找最近的不与既有片段重叠的位置（用于新增/粘贴入轨） */
export function findFreeStart(
  track: EditTrack,
  desiredSec: number,
  dur: number,
  fps: number,
): number {
  const clips = sortedClips(track)
  let start = Math.max(0, snapSec(desiredSec, fps))
  const minDur = 1 / fps
  for (let guard = 0; guard < 500; guard += 1) {
    const hit = clips.find(
      (c) =>
        start < clipEnd(c) - EPS &&
        start + Math.max(dur, minDur) > c.startSec + EPS,
    )
    if (!hit) return start
    start = snapSec(clipEnd(hit), fps)
  }
  return start
}

/** 同轨夹紧移动：不得越过前一段结束点 / 后一段起点（返回吸附后的合法起点或原起点） */
export function clampMoveStart(
  track: EditTrack,
  clipId: string,
  desiredStart: number,
  fps: number,
): number {
  const cur = track.clips.find((c) => c.id === clipId)
  if (!cur) return 0
  const dur = clipDur(cur)
  const others = sortedClips(track).filter((c) => c.id !== clipId)
  let prevEnd = 0
  let nextStart = Number.POSITIVE_INFINITY
  for (const o of others) {
    const end = clipEnd(o)
    if (o.startSec < cur.startSec - EPS) prevEnd = Math.max(prevEnd, end)
    else if (
      o.startSec > cur.startSec + EPS ||
      (Math.abs(o.startSec - cur.startSec) <= EPS && o.id < clipId)
    ) {
      nextStart = Math.min(nextStart, o.startSec)
    }
  }
  const min = prevEnd
  const max = Number.isFinite(nextStart)
    ? nextStart - dur
    : Number.POSITIVE_INFINITY
  const want = Math.max(0, desiredStart)
  if (max < min - EPS) return snapSec(cur.startSec, fps)
  const clamped = Math.min(Math.max(want, min), max)
  return snapSec(Math.max(min, clamped), fps)
}

/** 拉左边缘：起点与素材入点同步右移/左移（保持片段尾部内容位置不变） */
export function trimStartTarget(
  track: EditTrack,
  clipId: string,
  desiredStart: number,
  fps: number,
): { startSec: number; inSec: number; outSec: number } | null {
  const cur = track.clips.find((c) => c.id === clipId)
  if (!cur) return null
  const minDur = 1 / fps
  const dur = clipDur(cur)
  const others = sortedClips(track).filter((c) => c.id !== clipId)
  let prevEnd = 0
  for (const o of others)
    if (clipEnd(o) <= cur.startSec + EPS)
      prevEnd = Math.max(prevEnd, clipEnd(o))
  let delta = snapSec(desiredStart, fps) - cur.startSec
  delta = Math.max(delta, -cur.inSec)
  delta = Math.min(delta, dur - minDur)
  delta = Math.max(delta, prevEnd - cur.startSec)
  const startSec = snapSec(cur.startSec + delta, fps)
  const inSec = Math.max(0, snapSec(cur.inSec + delta, fps))
  const outSec = cur.outSec
  if (!(outSec - inSec >= minDur - EPS)) return null
  return { startSec, inSec, outSec }
}

/** 拉右边缘：调整素材出点（起点不变） */
export function trimEndTarget(
  track: EditTrack,
  clipId: string,
  desiredEnd: number,
  fps: number,
): { startSec: number; inSec: number; outSec: number } | null {
  const cur = track.clips.find((c) => c.id === clipId)
  if (!cur) return null
  const minDur = 1 / fps
  const others = sortedClips(track).filter((c) => c.id !== clipId)
  let nextStart = Number.POSITIVE_INFINITY
  for (const o of others)
    if (o.startSec >= clipEnd(cur) - EPS)
      nextStart = Math.min(nextStart, o.startSec)
  const end = clipEnd(cur)
  let delta = snapSec(desiredEnd, fps) - end
  delta = Math.max(delta, cur.inSec + minDur - cur.outSec)
  if (Number.isFinite(nextStart)) delta = Math.min(delta, nextStart - end)
  const outSec = snapSec(cur.outSec + delta, fps)
  if (!(outSec - cur.inSec >= minDur - EPS)) return null
  return { startSec: cur.startSec, inSec: cur.inSec, outSec }
}

/** 在 atSec 处拆分；atSec 两侧都需至少 1 帧 */
export function splitClipAt(
  clip: EditClip,
  atSec: number,
  fps: number,
  newId: string,
): { left: EditClip; right: EditClip } | null {
  const minDur = 1 / fps
  const at = snapSec(atSec, fps)
  const start = clip.startSec
  const end = clipEnd(clip)
  if (!(at - start >= minDur - EPS) || !(end - at >= minDur - EPS)) return null
  const left: EditClip = {
    ...clip,
    outSec: snapSec(clip.inSec + (at - start), fps),
  }
  const right: EditClip = {
    ...clip,
    id: newId,
    startSec: at,
    inSec: left.outSec,
  }
  delete right.transition
  return { left, right }
}

export const TRACK_KINDS: Array<{
  kind: EditTrackKind
  label: string
  short: string
}> = [
  { kind: 'video', label: '视频轨', short: '视频' },
  { kind: 'overlay', label: '叠加轨', short: '叠加' },
  { kind: 'text', label: '字幕轨', short: '字幕' },
  { kind: 'audio', label: '音频轨', short: '音频' },
]

export const TRACK_LABEL: Record<EditTrackKind, string> = {
  video: '视频',
  overlay: '叠加',
  text: '字幕',
  audio: '音频',
}

export function defaultTrackName(kind: EditTrackKind): string {
  return TRACK_LABEL[kind]
}

export function assetAllowedOnTrack(
  kind: EditTrackKind,
  assetKind: string,
): boolean {
  if (kind === 'video' || kind === 'overlay')
    return assetKind === 'video' || assetKind === 'image'
  if (kind === 'audio') return assetKind === 'audio'
  return false
}

export function defaultClipDuration(
  assetKind: string,
  assetDuration: number | null,
): number {
  if (assetKind === 'image') return 4
  if (typeof assetDuration === 'number' && assetDuration > 0)
    return assetDuration
  return assetKind === 'audio' ? 5 : 5
}

/** 帧对齐的短标签（m:ss.cc） */
export function fmtShortTime(sec: number): string {
  const s = Math.max(0, sec)
  const m = Math.floor(s / 60)
  const rest = s - m * 60
  return `${m}:${rest.toFixed(2).padStart(5, '0')}`
}

/** 剪辑器时间码（HH:MM:SS:FF），按帧率取帧位；越界值先钳到 0 */
export function fmtTimecode(sec: number, fps: number): string {
  const safeFps = fps > 0 ? Math.round(fps) : 25
  const s = Math.max(0, sec)
  // 先按整帧取整，避免 0.9999 帧被拆成「下一秒 0 帧」再回退成 24 帧的跳变
  const totalFrames = Math.round(s * safeFps)
  const frames = totalFrames % safeFps
  const wholeSec = Math.floor(totalFrames / safeFps)
  const h = Math.floor(wholeSec / 3600)
  const m = Math.floor((wholeSec % 3600) / 60)
  const ss = wholeSec % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(h)}:${pad(m)}:${pad(ss)}:${pad(frames)}`
}

/** 时间轴标尺主刻度标签（mm:ss），分钟超过 99 时照常展开 */
export function fmtRulerClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec + 1e-6))
  const m = Math.floor(s / 60)
  return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

export interface AppendMediaItem {
  assetId: number
  kind: string
  duration: number | null
}

export interface AppendMediaResult {
  doc: EditDoc
  added: number
  skipped: number
  trackId: string
}

/**
 * 把一组资产按顺序追加到目标类型的轨道尾部（选第一条未锁定同类型轨；没有则新建一条）。
 * 仅接收与轨道类型兼容的素材（视频/叠加轨收图片与视频，音频轨收音频），其余计入 skipped。
 * 返回新文档副本，不修改入参。
 */
export function appendMediaClips(
  doc: EditDoc,
  fps: number,
  items: AppendMediaItem[],
  trackKind: 'video' | 'overlay' | 'audio',
): AppendMediaResult {
  const next = JSON.parse(JSON.stringify(doc)) as EditDoc
  const compatible = items.filter((it) =>
    assetAllowedOnTrack(trackKind, it.kind),
  )
  if (compatible.length === 0) {
    return { doc: next, added: 0, skipped: items.length, trackId: '' }
  }
  let track = next.tracks.find((t) => t.kind === trackKind && !t.locked)
  if (!track) {
    const same = next.tracks.filter((t) => t.kind === trackKind).length
    const base = defaultTrackName(trackKind)
    track = {
      id: `track-${trackKind}-${Date.now().toString(36)}-${same + 1}`,
      kind: trackKind,
      name: same > 0 ? `${base} ${same + 1}` : base,
      muted: false,
      locked: false,
      clips: [],
    }
    next.tracks.push(track)
  }
  const minDur = fps > 0 ? 1 / fps : 0.04
  let cursor = track.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0)
  const stamp = Date.now().toString(36)
  let added = 0
  compatible.forEach((it, i) => {
    const dur = Math.max(
      minDur,
      snapSec(defaultClipDuration(it.kind, it.duration), fps),
    )
    const start = snapSec(cursor, fps)
    track!.clips.push({
      id: `clip-${stamp}-${i}`,
      assetId: it.assetId,
      startSec: start,
      inSec: 0,
      outSec: dur,
    })
    cursor = start + dur
    added += 1
  })
  return { doc: next, added, skipped: items.length - added, trackId: track.id }
}
