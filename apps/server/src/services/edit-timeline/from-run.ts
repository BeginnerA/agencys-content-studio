/**
 * 从既有运行的成片时间轴快照（params.timeline，经 resolveEditTimeline 取 stored / recomputed）
 * 单向导入为多轨剪辑文档：镜头段 → 视频轨、逐句配音 → 对白音轨、音效 → 音效音轨、
 * BGM → 音乐音轨、字幕 cue → 文字轨。导入后文档与快照解耦，不再跟随运行变化。
 * 坐标统一到成片绝对轴：视频段与对白位移 +introSec，音效与字幕 cue 本就是绝对轴。
 */
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { assets, pipelineRuns } from '../../db/schema'
import { absPathOf } from '../storage'
import { probeMediaDuration } from '../ffmpeg'
import { EditExchangeError, resolveEditTimeline } from '../edit-exchange/timeline-source'
import { readSubtitleCues } from '../edit-exchange/subtitle-cues'
import {
  EDIT_DOC_VERSION,
  EDIT_TRANSITION_TYPES,
  type EditClip,
  type EditDoc,
  type EditTrack,
} from './doc'
import { EditTimelineError } from './errors'
import { cleanDocName, createDocument, parseOptionalPositiveId, type EditDocumentView } from './index'
import type { EditTimeline } from '../../pipeline/actions/ffmpeg-merge/timeline-snapshot'

interface AssetInfo {
  id: number
  relPath: string | null
  duration: number | null
}

const round3 = (n: number): number => Math.round(n * 1000) / 1000

function validTransition(tl: EditTimeline): { type: string; durSec: number } | null {
  const tr = tl.transition
  if (!tr) return null
  if (!(EDIT_TRANSITION_TYPES as readonly string[]).includes(tr.type)) return null
  if (!(tr.durSec > 0) || tr.durSec > 10) return null
  return { type: tr.type, durSec: round3(tr.durSec) }
}

/** 时长兜底：资产行 duration 字段优先，其次 ffprobe 实测（文件缺失返回 null） */
function durationOf(asset: AssetInfo | undefined, resolveFile: (a: AssetInfo) => number | null): number | null {
  if (!asset) return null
  if (typeof asset.duration === 'number' && asset.duration > 0) return asset.duration
  if (!asset.relPath) return null
  return resolveFile(asset)
}

async function loadAssetLookup(
  projectId: number,
  ids: number[],
  relPaths: string[],
): Promise<{ byId: Map<number, AssetInfo>; byRel: Map<string, number> }> {
  const byId = new Map<number, AssetInfo>()
  const byRel = new Map<string, number>()
  const uniqueIds = [...new Set(ids.filter((n) => Number.isInteger(n) && n > 0))]
  const uniqueRels = [...new Set(relPaths.filter((p) => typeof p === 'string' && p.length > 0))]
  const rows = []
  if (uniqueIds.length > 0) {
    rows.push(
      ...(await db
        .select({ id: assets.id, relPath: assets.relPath, duration: assets.duration })
        .from(assets)
        .where(and(eq(assets.projectId, projectId), inArray(assets.id, uniqueIds), isNull(assets.deletedAt)))),
    )
  }
  if (uniqueRels.length > 0) {
    rows.push(
      ...(await db
        .select({ id: assets.id, relPath: assets.relPath, duration: assets.duration })
        .from(assets)
        .where(and(eq(assets.projectId, projectId), inArray(assets.relPath, uniqueRels), isNull(assets.deletedAt)))),
    )
  }
  for (const r of rows) {
    byId.set(r.id, r)
    if (r.relPath) byRel.set(r.relPath, r.id)
  }
  return { byId, byRel }
}

/** 纯映射：EditTimeline → EditDoc（所需资产信息由调用方查好传入） */
export function mapTimelineToEditDoc(
  tl: EditTimeline,
  lookup: { byId: Map<number, AssetInfo>; byRel: Map<string, number> },
  resolveFile: (asset: AssetInfo) => number | null,
): EditDoc {
  const tracks: EditTrack[] = []
  const pushTrack = (id: string, kind: EditTrack['kind'], name: string, clips: EditClip[]): void => {
    if (clips.length > 0) tracks.push({ id, kind, name, muted: false, locked: false, clips })
  }

  const transition = validTransition(tl)
  const videoClips: EditClip[] = []
  tl.segments.forEach((seg, i) => {
    if (!(seg.durSec > 0)) return
    const clip: EditClip = {
      id: `seg-${i + 1}`,
      assetId: seg.assetId,
      startSec: round3(tl.introSec + seg.startSec),
      inSec: 0,
      outSec: round3(seg.durSec),
    }
    if (transition && i > 0) clip.transition = transition
    videoClips.push(clip)
  })
  pushTrack('track-video', 'video', '视频', videoClips)

  const voiceClips: EditClip[] = []
  tl.lines.forEach((l, i) => {
    const assetId = l.assetId ?? (l.relPath ? (lookup.byRel.get(l.relPath) ?? null) : null)
    if (assetId === null) return
    const dur = l.durSec ?? durationOf(lookup.byId.get(assetId), resolveFile)
    if (dur === null || !(dur > 0)) return
    voiceClips.push({
      id: `line-${i + 1}`,
      assetId,
      startSec: round3(tl.introSec + l.timelineStart),
      inSec: 0,
      outSec: round3(dur),
    })
  })
  pushTrack('track-voice', 'audio', '对白', voiceClips)

  const sfxClips: EditClip[] = []
  tl.sfx.forEach((s, i) => {
    const assetId = s.assetId ?? lookup.byRel.get(s.relPath) ?? null
    if (assetId === null) return
    const dur = durationOf(lookup.byId.get(assetId), resolveFile)
    if (dur === null || !(dur > 0)) return
    sfxClips.push({
      id: `sfx-${i + 1}`,
      assetId,
      startSec: round3(s.startSec),
      inSec: 0,
      outSec: round3(dur),
    })
  })
  pushTrack('track-sfx', 'audio', '音效', sfxClips)

  const bgmClips: EditClip[] = []
  if (tl.bgm) {
    const assetId = tl.bgm.assetId ?? lookup.byRel.get(tl.bgm.relPath) ?? null
    if (assetId !== null && tl.totalSec > 0) {
      const clip: EditClip = {
        id: 'bgm-1',
        assetId,
        startSec: 0,
        inSec: 0,
        outSec: round3(tl.totalSec),
        volume: Math.min(2, Math.max(0, tl.bgm.volume)),
      }
      const fade = Math.min(600, Math.max(0, tl.bgm.fadeSec))
      if (fade > 0) {
        clip.fadeInSec = round3(fade)
        clip.fadeOutSec = round3(fade)
      }
      bgmClips.push(clip)
    }
  }
  pushTrack('track-bgm', 'audio', '音乐', bgmClips)

  const subRead = readSubtitleCues(tl)
  const subAssetId = tl.subtitle?.assetId ?? (tl.subtitle?.relPath ? (lookup.byRel.get(tl.subtitle.relPath) ?? null) : null)
  const textClips: EditClip[] = []
  subRead.cues.forEach((cue, i) => {
    if (!(cue.durSec > 0) || !cue.text.trim()) return
    textClips.push({
      id: `cue-${i + 1}`,
      assetId: subAssetId,
      startSec: round3(cue.startSec),
      inSec: 0,
      outSec: round3(cue.durSec),
      text: cue.text,
    })
  })
  pushTrack('track-text', 'text', '字幕', textClips)

  return { version: EDIT_DOC_VERSION, tracks }
}

/** 从运行导入初始文档：校验 run 归属 → 解析时间轴快照 → 映射 → 新建文档并帧对齐落库 */
export async function importEditDocFromRun(
  projectId: number,
  body: { runId?: unknown; name?: unknown; episodeId?: unknown },
): Promise<EditDocumentView> {
  const runId = parseOptionalPositiveId(body.runId, 'runId', 'bad_run')
  if (runId === null) throw new EditTimelineError(400, 'bad_run', 'runId 需为正整数')
  const run = (
    await db
      .select({ id: pipelineRuns.id })
      .from(pipelineRuns)
      .where(and(eq(pipelineRuns.id, runId), eq(pipelineRuns.projectId, projectId)))
      .limit(1)
  )[0]
  if (!run) throw new EditTimelineError(404, 'not_found', `运行 ${runId} 不存在`)

  let resolved
  try {
    resolved = await resolveEditTimeline(runId)
  } catch (err) {
    if (err instanceof EditExchangeError) throw new EditTimelineError(400, err.code, err.message)
    throw err
  }
  const tl = resolved.timeline
  const ids: number[] = []
  const rels: string[] = []
  for (const s of tl.segments) ids.push(s.assetId)
  for (const l of tl.lines) {
    if (l.assetId !== null) ids.push(l.assetId)
    if (l.relPath) rels.push(l.relPath)
  }
  for (const s of tl.sfx) {
    if (s.assetId !== null) ids.push(s.assetId)
    if (s.relPath) rels.push(s.relPath)
  }
  if (tl.bgm) {
    if (tl.bgm.assetId !== null) ids.push(tl.bgm.assetId)
    rels.push(tl.bgm.relPath)
  }
  if (tl.subtitle) {
    if (tl.subtitle.assetId !== null) ids.push(tl.subtitle.assetId)
    rels.push(tl.subtitle.relPath)
  }
  const lookup = await loadAssetLookup(projectId, ids, rels)
  const doc = mapTimelineToEditDoc(tl, lookup, (a) => (a.relPath ? probeMediaDuration(absPathOf(a.relPath)) : null))

  return createDocument(projectId, {
    name: cleanDocName(body.name, `从运行 #${runId} 导入`),
    episodeId: body.episodeId,
    runId,
    fps: tl.fps,
    width: tl.width,
    height: tl.height,
    doc,
  })
}
