/**
 * 多轨剪辑器渲染参数组装（纯函数，探针可直测）。
 * 将版本化剪辑文档 + 资产路径表翻译为 ffmpeg `filter_complex`：
 *   - 黑底画布承载全部视频/叠加片段（起点用 PTS 平移，区间用 overlay enable 控制）；
 *   - overlay 片段按 transform 缩放/定位/透明度叠加，video 片段铺满画幅；
 *   - 基础转场实现为片段边界处的淡出/淡入（前段末尾淡出、后段开头淡入）；
 *   - text 轨用 drawtext 烧录（需要 CJK 字体文件）；
 *   - audio 轨逐片段裁切/音量/淡入淡出/延迟后 amix 混合，并补齐到总时长。
 * 轨类型层序固定为 video → overlay → text → audio；同类型内按文档轨序叠放（后轨在上）。
 */
import { escapeDrawtext, escapeFilterPath, toDrawtextColor } from '../../pipeline/actions/ffmpeg-merge/title-card'
import { subtitleFontSize } from '../../pipeline/actions/ffmpeg-merge/subtitle-style'
import { clipDurationSec, clipEndSec, docTotalSec, type EditClip, type EditDoc, type EditTrack } from './doc'

export type MultiTrackAssetKind = 'video' | 'image' | 'audio'

export interface MultiTrackAssetRef {
  path: string
  kind: MultiTrackAssetKind
}

export type MultiTrackAssetMap = Record<number, MultiTrackAssetRef>

export interface MultiTrackBuildOptions {
  fps: number
  width: number
  height: number
  /** 文字轨烧录字体（绝对路径）；无文字轨时可为空 */
  fontFile?: string | null
  /** 视频编码器（默认 libx264） */
  videoCodec?: string
}

export interface MultiTrackBuildResult {
  args: string[]
  filterComplex: string
  totalSec: number
  width: number
  height: number
  fps: number
  hasAudio: boolean
  inputCount: number
  textClipCount: number
}

export class MultiTrackBuildError extends Error {
  constructor(
    public readonly code: 'empty_timeline' | 'missing_asset' | 'missing_font' | 'bad_config',
    message: string,
  ) {
    super(message)
    this.name = 'MultiTrackBuildError'
  }
}

const NUM = (n: number): string => String(Math.round(n * 1e6) / 1e6)

function sortedClips(track: EditTrack): EditClip[] {
  return [...track.clips].sort((a, b) => a.startSec - b.startSec || a.id.localeCompare(b.id))
}

function tracksOfKind(doc: EditDoc, kind: EditTrack['kind']): EditTrack[] {
  return doc.tracks.filter((t) => t.kind === kind && !t.muted)
}

interface FadePlan {
  fadeIn: Map<string, number>
  fadeOut: Map<string, number>
}

/** 基础转场：挂在片段起点边界（本片段开头淡入 + 同轨前一段末尾淡出）；首段只淡入 */
function planVideoFades(doc: EditDoc): FadePlan {
  const fadeIn = new Map<string, number>()
  const fadeOut = new Map<string, number>()
  for (const track of tracksOfKind(doc, 'video')) {
    const clips = sortedClips(track)
    clips.forEach((clip, i) => {
      const tr = clip.transition
      if (!tr) return
      const dur = clipDurationSec(clip)
      if (i === 0) {
        if (dur > 0) fadeIn.set(clip.id, Math.min(tr.durSec, dur))
        return
      }
      const prev = clips[i - 1]!
      const d = Math.min(tr.durSec, dur, clipDurationSec(prev))
      if (d <= 0) return
      fadeIn.set(clip.id, Math.max(fadeIn.get(clip.id) ?? 0, d))
      fadeOut.set(prev.id, Math.max(fadeOut.get(prev.id) ?? 0, d))
    })
  }
  return { fadeIn, fadeOut }
}

function buildInputRef(clip: EditClip, asset: MultiTrackAssetRef): string[] {
  const dur = clipDurationSec(clip)
  if (asset.kind === 'image') return ['-loop', '1', '-t', NUM(dur), '-i', asset.path]
  const args: string[] = []
  if (clip.inSec > 0) args.push('-ss', NUM(clip.inSec))
  args.push('-t', NUM(dur), '-i', asset.path)
  return args
}

function resolveAsset(assetMap: MultiTrackAssetMap, clip: EditClip): MultiTrackAssetRef {
  if (clip.assetId === null) throw new MultiTrackBuildError('missing_asset', `片段 ${clip.id} 未引用资产`)
  const asset = assetMap[clip.assetId]
  if (!asset) throw new MultiTrackBuildError('missing_asset', `片段 ${clip.id} 引用的资产 #${clip.assetId} 不存在或不可用`)
  return asset
}

function buildTextFilter(clip: EditClip, opts: { width: number; height: number; fontFile: string }): string {
  const style = clip.style ?? {}
  // 缺省字号按画幅短边取百分比，与字幕烧录同口径：竖屏 720×1280 从 64px 收到 36px；横屏短边即高度，取值不变。
  // 描边宽与上下边距仍按帧高（这两项在竖屏上不会把文字挤出画面）。
  const fs = style.fontSize ?? subtitleFontSize(opts.width, opts.height, 0.05)
  const color = toDrawtextColor(style.color ?? '#ffffff')
  const outlineColor = toDrawtextColor(style.outlineColor ?? '#000000')
  const ow = style.outlineWidth ?? Math.max(1, Math.round(opts.height * 0.0009))
  const marginV = Math.max(0, Math.round(opts.height * 0.06))
  // 自由位置按中心坐标换算成 drawtext 左上角；表达式里不写 max/min，避免逗号切断 filter 参数
  const xExpr =
    style.x !== undefined ? `w*${NUM(style.x)}-text_w/2` : '(w-text_w)/2'
  const yExpr =
    style.y !== undefined
      ? `h*${NUM(style.y)}-text_h/2`
      : style.align === 'top'
        ? `${marginV}`
        : style.align === 'center'
          ? '(h-text_h)/2'
          : `h-text_h-${marginV}`
  const end = clipEndSec(clip)
  return (
    `drawtext=fontfile='${escapeFilterPath(opts.fontFile)}':text='${escapeDrawtext(clip.text ?? '')}':` +
    `fontsize=${fs}:fontcolor=${color}:borderw=${ow}:bordercolor=${outlineColor}:` +
    `x=${xExpr}:y=${yExpr}:enable='between(t,${NUM(clip.startSec)},${NUM(end)})'`
  )
}

/**
 * 构建多轨渲染 ffmpeg 参数。
 * @throws MultiTrackBuildError 空时间轴 / 片段资产缺失 / 有文字轨但无字体 / 画幅参数非法
 */
export function buildMultiTrackArgs(
  doc: EditDoc,
  assetPaths: MultiTrackAssetMap,
  outPath: string,
  opts: MultiTrackBuildOptions,
): MultiTrackBuildResult {
  const { fps, width, height } = opts
  if (![fps, width, height].every((n) => Number.isFinite(n) && n > 0)) {
    throw new MultiTrackBuildError('bad_config', `渲染画幅参数非法: ${width}x${height}@${fps}`)
  }
  const totalSec = docTotalSec(doc)
  if (!(totalSec > 0)) throw new MultiTrackBuildError('empty_timeline', '时间轴为空（无任何片段），无法渲染')

  const videoTracks = tracksOfKind(doc, 'video')
  const overlayTracks = tracksOfKind(doc, 'overlay')
  const textTracks = tracksOfKind(doc, 'text')
  const audioTracks = tracksOfKind(doc, 'audio')
  const textClipCount = textTracks.reduce((n, t) => n + t.clips.length, 0)
  if (textClipCount > 0 && !opts.fontFile) {
    throw new MultiTrackBuildError('missing_font', '文字轨存在但未找到可用 CJK 字体，无法烧录文字')
  }
  const fades = planVideoFades(doc)

  const inputArgs: string[] = []
  let inputCount = 0
  const addInput = (clip: EditClip, asset: MultiTrackAssetRef): number => {
    const idx = inputCount
    inputCount += 1
    inputArgs.push(...buildInputRef(clip, asset))
    return idx
  }

  const filters: string[] = []
  filters.push(`color=c=black:s=${width}x${height}:r=${NUM(fps)}:d=${NUM(totalSec)},format=yuv420p[base0]`)
  let cur = 'base0'
  let labelSeq = 0

  const compositeClip = (clip: EditClip, trackKind: 'video' | 'overlay'): void => {
    const asset = resolveAsset(assetPaths, clip)
    const idx = addInput(clip, asset)
    const dur = clipDurationSec(clip)
    const start = clip.startSec
    const end = clipEndSec(clip)
    const chain: string[] = [`trim=duration=${NUM(dur)}`, 'setpts=PTS-STARTPTS', `fps=${NUM(fps)}`]
    let ox = 0
    let oy = 0
    if (trackKind === 'video') {
      chain.push(
        `scale=${width}:${height}:force_original_aspect_ratio=decrease`,
        `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`,
        'setsar=1',
        'format=yuv420p',
      )
      const fOut = fades.fadeOut.get(clip.id)
      if (fOut && fOut > 0) chain.push(`fade=t=out:st=${NUM(Math.max(0, dur - fOut))}:d=${NUM(fOut)}`)
      const fIn = fades.fadeIn.get(clip.id)
      if (fIn && fIn > 0) chain.push(`fade=t=in:st=0:d=${NUM(fIn)}`)
    } else {
      const tf = clip.transform
      const boxW = tf ? tf.w : width
      const boxH = tf ? tf.h : height
      const opacity = tf ? tf.opacity : 1
      if (tf) {
        ox = tf.x
        oy = tf.y
      }
      chain.push(
        `scale=${NUM(boxW)}:${NUM(boxH)}:force_original_aspect_ratio=decrease`,
        'format=rgba',
        `pad=${NUM(boxW)}:${NUM(boxH)}:(ow-iw)/2:(oh-ih)/2:color=black@0`,
      )
      if (opacity < 1) chain.push(`colorchannelmixer=aa=${NUM(opacity)}`)
    }
    chain.push(`setpts=PTS-STARTPTS+${NUM(start)}/TB`)
    const clipLabel = `clip${labelSeq++}`
    filters.push(`[${idx}:v]${chain.join(',')}[${clipLabel}]`)
    const next = `v${labelSeq}`
    filters.push(
      `[${cur}][${clipLabel}]overlay=x=${NUM(ox)}:y=${NUM(oy)}:eof_action=pass:enable='between(t,${NUM(start)},${NUM(end)})'[${next}]`,
    )
    cur = next
  }

  for (const track of videoTracks) for (const clip of sortedClips(track)) compositeClip(clip, 'video')
  for (const track of overlayTracks) for (const clip of sortedClips(track)) compositeClip(clip, 'overlay')

  if (textClipCount > 0) {
    const fontFile = opts.fontFile!
    for (const track of textTracks) {
      for (const clip of sortedClips(track)) {
        const next = `v${labelSeq++}`
        filters.push(`[${cur}]${buildTextFilter(clip, { width, height, fontFile })}[${next}]`)
        cur = next
      }
    }
  }

  const audioLabels: string[] = []
  for (const track of audioTracks) {
    for (const clip of sortedClips(track)) {
      const asset = resolveAsset(assetPaths, clip)
      const idx = addInput(clip, asset)
      const dur = clipDurationSec(clip)
      const chain: string[] = [`atrim=duration=${NUM(dur)}`, 'asetpts=PTS-STARTPTS', `volume=${NUM(clip.volume ?? 1)}`]
      const fadeIn = Math.min(clip.fadeInSec ?? 0, dur)
      const fadeOut = Math.min(clip.fadeOutSec ?? 0, Math.max(0, dur - fadeIn))
      if (fadeIn > 0) chain.push(`afade=t=in:st=0:d=${NUM(fadeIn)}`)
      if (fadeOut > 0) chain.push(`afade=t=out:st=${NUM(Math.max(0, dur - fadeOut))}:d=${NUM(fadeOut)}`)
      const delayMs = Math.round(clip.startSec * 1000)
      if (delayMs > 0) chain.push(`adelay=${delayMs}:all=1`)
      const label = `a${audioLabels.length}`
      filters.push(`[${idx}:a]${chain.join(',')}[${label}]`)
      audioLabels.push(label)
    }
  }
  const hasAudio = audioLabels.length > 0
  if (hasAudio) {
    const tail = `apad=whole_dur=${NUM(totalSec)},atrim=0:${NUM(totalSec)},asetpts=PTS-STARTPTS[aout]`
    if (audioLabels.length === 1) {
      filters.push(`[${audioLabels[0]}]${tail}`)
    } else {
      filters.push(
        `${audioLabels.map((l) => `[${l}]`).join('')}amix=inputs=${audioLabels.length}:duration=longest:dropout_transition=0:normalize=0,${tail}`,
      )
    }
  }

  const filterComplex = filters.join(';')
  const args = ['-y', '-hide_banner', '-loglevel', 'error', ...inputArgs, '-filter_complex', filterComplex, '-map', `[${cur}]`]
  if (hasAudio) args.push('-map', '[aout]')
  args.push('-c:v', opts.videoCodec ?? 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-r', NUM(fps))
  if (hasAudio) args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '48000')
  args.push('-t', NUM(totalSec), '-movflags', '+faststart', outPath)

  return { args, filterComplex, totalSec, width, height, fps, hasAudio, inputCount, textClipCount }
}
