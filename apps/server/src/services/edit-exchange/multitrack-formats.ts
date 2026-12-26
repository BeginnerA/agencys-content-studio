/**
 * 多轨剪辑文档 → 剪辑工程交换格式（FCPXML / EDL / OTIO）。
 * 与单轨成片快照导出（EditTimeline 版本）并存：本模块只消费 edit_documents 的 tracks/clips，
 * 按文档轨分包内媒体引用，时间字段沿用秒→帧/RationalTime/时码的既有单一真源。
 * EDL 语义上限：仅视频/叠加（压平为 V）与音频（AA），文字轨不导出（由 manifest/README 声明）。
 */
import { basename } from 'node:path'
import { clipDurationSec, clipEndSec, docTotalSec, type EditClip, type EditDoc, type EditTrack } from '../edit-timeline/doc'
import type { FormatCtx } from './render-context'
import { secToFrames, secToTimecode } from './timecode'

export interface EditDocMediaInfo {
  assetId: number
  relPath: string
  name: string
  kind: string
}

export interface EditDocFormatMeta {
  documentId: number
  docRev: number
  fps: number
  width: number
  height: number
  totalSec: number
}

function sortedClips(track: EditTrack): EditClip[] {
  return [...track.clips].sort((a, b) => a.startSec - b.startSec || a.id.localeCompare(b.id))
}

function xmlEsc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

// ---------- OTIO ----------

const OTIO_SCHEMA = (t: string): string => `Opentimelineio.${t}.1`

function rt(sec: number, fps: number): Record<string, unknown> {
  return { OTIO_SCHEMA: OTIO_SCHEMA('RationalTime'), rate: fps, value: secToFrames(sec, fps) }
}

function timeRange(startSec: number, durSec: number, fps: number): Record<string, unknown> {
  return {
    OTIO_SCHEMA: OTIO_SCHEMA('TimeRange'),
    start_time: rt(startSec, fps),
    duration: rt(Math.max(0, durSec), fps),
  }
}

function otioGap(durSec: number, fps: number): Record<string, unknown> {
  return { OTIO_SCHEMA: OTIO_SCHEMA('Gap'), name: 'Gap', source_range: rt(Math.max(0, durSec), fps), metadata: {} }
}

function otioClip(
  clip: EditClip,
  track: EditTrack,
  media: Map<number, EditDocMediaInfo>,
  fps: number,
  ctx: FormatCtx,
): Record<string, unknown> {
  const info = clip.assetId !== null ? media.get(clip.assetId) : undefined
  const dur = clipDurationSec(clip)
  const mediaRef = info
    ? { OTIO_SCHEMA: OTIO_SCHEMA('ExternalReference'), target_url: ctx.nameOf(info.relPath) }
    : { OTIO_SCHEMA: OTIO_SCHEMA('MissingReference') }
  const metadata: Record<string, unknown> = {
    timeline_start: rt(clip.startSec, fps),
    track_id: track.id,
    track_kind: track.kind,
    asset_id: clip.assetId,
  }
  if (clip.volume !== undefined) metadata['volume'] = clip.volume
  if (clip.fadeInSec !== undefined) metadata['fade_in_sec'] = clip.fadeInSec
  if (clip.fadeOutSec !== undefined) metadata['fade_out_sec'] = clip.fadeOutSec
  if (clip.transition !== undefined) metadata['transition'] = clip.transition
  if (clip.transform !== undefined) metadata['transform'] = clip.transform
  if (clip.text !== undefined) metadata['text'] = clip.text
  if (clip.style !== undefined) metadata['style'] = clip.style
  return {
    OTIO_SCHEMA: OTIO_SCHEMA('Clip'),
    name: clip.id,
    media_reference: mediaRef,
    source_range: timeRange(clip.inSec, dur, fps),
    metadata,
    effects: [],
    markers: [],
  }
}

function otioTrackChildren(
  track: EditTrack,
  media: Map<number, EditDocMediaInfo>,
  fps: number,
  ctx: FormatCtx,
): Record<string, unknown>[] {
  const children: Record<string, unknown>[] = []
  let cursor = 0
  for (const clip of sortedClips(track)) {
    if (clip.startSec > cursor + 1e-6) children.push(otioGap(clip.startSec - cursor, fps))
    children.push(otioClip(clip, track, media, fps, ctx))
    cursor = Math.max(cursor, clipEndSec(clip))
  }
  return children
}

export function buildOtioMultiTrack(
  doc: EditDoc,
  media: Map<number, EditDocMediaInfo>,
  ctx: FormatCtx,
  meta: EditDocFormatMeta,
): string {
  const tracks = doc.tracks.map((track) => ({
    OTIO_SCHEMA: OTIO_SCHEMA('Track'),
    name: track.name,
    kind: track.kind === 'audio' ? 'Audio' : track.kind === 'text' ? 'Markdown' : 'Video',
    children: otioTrackChildren(track, media, meta.fps, ctx),
    source_range: null,
    metadata: { track_id: track.id, track_kind: track.kind, muted: track.muted, locked: track.locked },
    transition_items: [],
  }))
  const timeline = {
    OTIO_SCHEMA: OTIO_SCHEMA('Timeline'),
    name: ctx.title,
    source_range: timeRange(0, meta.totalSec, meta.fps),
    metadata: {
      generated_by: 'agencys-content-studio/edit-timeline',
      document_id: meta.documentId,
      doc_rev: meta.docRev,
      fps: meta.fps,
      width: meta.width,
      height: meta.height,
      total_sec: meta.totalSec,
    },
    tracks: {
      OTIO_SCHEMA: OTIO_SCHEMA('Stack'),
      name: 'tracks',
      children: tracks,
      source_range: null,
      metadata: {},
    },
  }
  return JSON.stringify(timeline, null, 2)
}

// ---------- FCPXML ----------

interface FcpxmlAsset {
  id: string
  relPath: string
  name: string
  hasVideo: boolean
  hasAudio: boolean
  durSec: number
}

function collectFcpxmlAssets(doc: EditDoc, media: Map<number, EditDocMediaInfo>): { list: FcpxmlAsset[]; byRel: Map<string, string> } {
  const list: FcpxmlAsset[] = []
  const byRel = new Map<string, string>()
  for (const track of doc.tracks) {
    for (const clip of track.clips) {
      if (clip.assetId === null) continue
      const info = media.get(clip.assetId)
      if (!info) continue
      const dur = Math.max(clip.outSec, 0.001)
      const existed = byRel.get(info.relPath)
      if (existed) {
        const a = list.find((x) => x.id === existed)
        if (a) a.durSec = Math.max(a.durSec, dur)
        continue
      }
      const id = `r${list.length + 2}`
      byRel.set(info.relPath, id)
      list.push({
        id,
        relPath: info.relPath,
        name: info.name || basename(info.relPath),
        hasVideo: track.kind !== 'audio',
        hasAudio: track.kind === 'audio',
        durSec: dur,
      })
    }
  }
  return { list, byRel }
}

export function buildFcpxmlMultiTrack(
  doc: EditDoc,
  media: Map<number, EditDocMediaInfo>,
  ctx: FormatCtx,
  meta: EditDocFormatMeta,
): string {
  const fps = meta.fps
  const totalSec = docTotalSec(doc)
  const { list, byRel } = collectFcpxmlAssets(doc, media)
  const tr = (sec: number): string => `${secToFrames(sec, fps)}/${fps}s`
  const lines: string[] = []
  lines.push('<?xml version="1.0" encoding="UTF-8"?>')
  lines.push('<!DOCTYPE fcpxml>')
  lines.push('<fcpxml version="1.10">')
  lines.push('  <resources>')
  lines.push(`    <format id="r1" frameDuration="1/${Math.round(fps)}s" width="${meta.width}" height="${meta.height}"/>`)
  for (const a of list) {
    const src = `file://${encodeURI(ctx.nameOf(a.relPath))}`
    const audio = a.hasAudio ? ' hasAudio="1" audioSources="1" audioChannels="2"' : ''
    const video = a.hasVideo ? ' hasVideo="1"' : ''
    lines.push(`    <asset id="${a.id}" name="${xmlEsc(a.name)}" src="${src}" start="0s" duration="${tr(a.durSec)}"${video}${audio} format="r1"/>`)
  }
  lines.push('    <effect id="rTitle" name="Basic Title" uid=".../Titles.localized/Basic Title.localized/Basic Title.moti" version="1.0.0" title="Basic Title"/>')
  lines.push('    <style id="ts1"/>')
  lines.push('  </resources>')
  lines.push('  <library>')
  lines.push('    <event>')
  lines.push(`      <project name="${xmlEsc(ctx.title)}">`)
  lines.push(`        <sequence duration="${tr(totalSec)}" format="r1" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">`)
  lines.push('          <spines>')
  for (const track of doc.tracks) {
    const role = track.kind === 'audio' ? ' role="audio"' : track.kind === 'text' ? ' role="titles"' : ''
    lines.push(`            <spine${role} name="${xmlEsc(track.name)}">`)
    for (const clip of sortedClips(track)) {
      const dur = clipDurationSec(clip)
      if (track.kind === 'text') {
        lines.push(`              <title ref="rTitle" style="ts1" offset="${tr(clip.startSec)}" duration="${tr(dur)}" name="${xmlEsc(clip.id)}">`)
        lines.push(`                <text><text-style ref="ts1">${xmlEsc(clip.text ?? '')}</text-style></text>`)
        lines.push('              </title>')
        continue
      }
      if (clip.transition) {
        lines.push(`              <transition name="${xmlEsc(clip.transition.type)}" offset="${tr(clip.startSec)}" duration="${tr(clip.transition.durSec)}"/>`)
      }
      const info = clip.assetId !== null ? media.get(clip.assetId) : undefined
      const ref = info ? (byRel.get(info.relPath) ?? 'r1') : 'r1'
      lines.push(
        `              <asset-clip ref="${ref}" offset="${tr(clip.startSec)}" duration="${tr(dur)}" start="${tr(clip.inSec)}" format="r1" name="${xmlEsc(clip.id)}"/>`,
      )
    }
    lines.push('            </spine>')
  }
  lines.push('          </spines>')
  lines.push('        </sequence>')
  lines.push('      </project>')
  lines.push('    </event>')
  lines.push('  </library>')
  lines.push('</fcpxml>')
  return lines.join('\n') + '\n'
}

// ---------- EDL ----------

function edlReel(ctx: FormatCtx, relPath: string | null): string {
  if (!relPath) return 'AX'
  const stem = basename(ctx.nameOf(relPath)).replace(/\.[^.]+$/, '')
  const clean = stem.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8)
  return clean || 'AX'
}

export function buildEdlMultiTrack(
  doc: EditDoc,
  media: Map<number, EditDocMediaInfo>,
  ctx: FormatCtx,
  meta: EditDocFormatMeta,
): string {
  const fps = meta.fps
  const pad = (n: number): string => String(n).padStart(4, '0')
  const tc = (sec: number): string => secToTimecode(sec, fps)
  const out: string[] = [`TITLE: ${ctx.title}`, 'FCM: NON-DROP FRAME', '']
  let num = 1
  const emit = (track: 'V' | 'AA', type: 'C' | 'D', clip: EditClip, transField?: string): void => {
    const info = clip.assetId !== null ? media.get(clip.assetId) : undefined
    const reel = edlReel(ctx, info?.relPath ?? null)
    const dur = clipDurationSec(clip)
    const t = type === 'D' && transField ? `D  ${transField}` : type
    out.push(
      `${pad(num++)}  ${reel.padEnd(8)} ${track.padEnd(5)} ${t.padEnd(8)} ${tc(clip.inSec)} ${tc(clip.outSec)} ${tc(clip.startSec)} ${tc(clip.startSec + dur)}`,
    )
  }
  for (const track of doc.tracks) {
    if (track.kind !== 'video' && track.kind !== 'overlay') continue
    for (const clip of sortedClips(track)) {
      if (clip.transition) {
        const frames = secToFrames(clip.transition.durSec, fps) % 100
        emit('V', 'D', clip, `00.${pad(frames).slice(-2)}`)
      } else {
        emit('V', 'C', clip)
      }
    }
  }
  for (const track of doc.tracks) {
    if (track.kind !== 'audio') continue
    for (const clip of sortedClips(track)) emit('AA', 'C', clip)
  }
  return out.join('\r\n') + '\r\n'
}
