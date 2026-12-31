/**
 * 画布合成执行径：输入路径解析（+时长元数据）→ ffmpeg（resolution 优先；多段缺省探测第一段；
 * 转场/BGM/对齐/字幕）→ 落盘 → succeeded（无外部用量）。
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { eq, inArray } from 'drizzle-orm'
import { db } from '../../../db'
import { assets, genTasks } from '../../../db/schema'
import type { Canvas, CanvasNode } from '../../../db/schema'
import { parsePixelSize } from '../../../adapters/video-capabilities'
import { createLogger } from '../../../logger'
import { probeMediaDuration, resolveFfmpeg, resolveFfprobe } from '../../ffmpeg'
import { absPathOf, ensureProjectDirs, registerAsset, relPathOf, writeTextAsset } from '../../storage'
import { generatedAssetName } from '../../asset-naming'
import { assetInput, safeRecordExecSnapshot, type ExecInputSpec } from '../../provenance'
import { planAlignedSegments } from './compose-args'
import { buildComposeArgs } from '../../../pipeline/actions/ffmpeg-merge/args'
import { buildTransitionPlan } from '../../../pipeline/actions/ffmpeg-merge/transition'
import { buildSubtitleStyle } from '../../../pipeline/actions/ffmpeg-merge/subtitle-style'
import { buildAssBurnPaths } from '../../../pipeline/actions/ffmpeg-merge/subtitle-ass'
import type { AlignPlan } from '../../../pipeline/actions/ffmpeg-merge/align'
import type { Segment } from '../../../pipeline/actions/ffmpeg-merge/segments'
import { buildSegmentSrt, parseSrtCues, retimeSrtCues } from '../../subtitle/srt'
import { parseResolution, type ComposeSize } from './params'
import type { InputPlan, NodeSpec } from '../spec'
import { emitCanvasChanged, nowMs, taskCancelled } from './video'

const log = createLogger('creation-gen')

const COMPOSE_TIMEOUT_MS = 10 * 60 * 1000 // 合成子进程上限（对齐视频轮询）

/** compose 输入资产 → 本地路径 + 时长元数据（软删/无文件/缺文件即抛错，避免 ffmpeg 半途失败） */
interface ComposeInput {
  path: string
  duration: number | null
  /** 资产 prompt（tts 语音文本——字幕 'auto' 模式文本源） */
  prompt: string | null
}

async function composeInputsOf(assetIds: number[], label: string): Promise<ComposeInput[]> {
  if (assetIds.length === 0) return []
  const rows = await db.select().from(assets).where(inArray(assets.id, assetIds))
  const byId = new Map(rows.map((a) => [a.id, a]))
  const out: ComposeInput[] = []
  for (const id of assetIds) {
    const a = byId.get(id)
    if (!a || a.deletedAt != null) throw new Error(`${label}输入 asset#${id} 已删除`)
    if (!a.relPath) throw new Error(`${label}输入 asset#${id} 无本地文件`)
    const abs = absPathOf(a.relPath)
    if (!existsSync(abs)) throw new Error(`${label}输入 asset#${id} 文件缺失（${a.relPath}）`)
    out.push({ path: abs, duration: typeof a.duration === 'number' && a.duration > 0 ? a.duration : null, prompt: a.prompt })
  }
  return out
}

/** ffprobe 探测视频宽高（失败 → null；宽高向下取偶） */
function probeVideoSize(file: string): ComposeSize | null {
  const ffprobe = resolveFfprobe()
  if (!ffprobe) return null
  try {
    const r = spawnSync(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=s=x:p=0', file], { encoding: 'utf8', timeout: 10_000, windowsHide: true })
    if (r.error || r.status !== 0) return null
    const wh = parsePixelSize(String(r.stdout ?? '').trim())
    if (!wh) return null
    // 探测到奇数不判错：编码尺寸按向下取偶收敛（yuv420p 只吃偶数）
    return { width: wh.width - (wh.width % 2), height: wh.height - (wh.height % 2) }
  } catch {
    return null
  }
}

/** ffmpeg 执行（异步 spawn；超时 10min；stderr 尾部保留并在失败时附上） */
function runComposeFfmpeg(ffmpeg: string, args: string[], cwd?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, { windowsHide: true, ...(cwd ? { cwd } : {}) })
    let tail = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill('SIGKILL')
      reject(new Error(`ffmpeg 合成超时（>${COMPOSE_TIMEOUT_MS / 60_000} 分钟）`))
    }, COMPOSE_TIMEOUT_MS)
    child.stderr?.on('data', (buf: Buffer) => {
      tail = (tail + buf.toString('utf8')).slice(-2000)
    })
    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(err)
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code === 0) resolve()
      else reject(new Error(`ffmpeg 合成失败（exit=${code}）：${tail.split(/\r?\n/).filter(Boolean).slice(-3).join(' | ') || '(无输出)'}`))
    })
  })
}

/** 合成执行径：输入路径解析（+时长元数据）→ ffmpeg（resolution 优先；多段缺省探测第一段； 转场/BGM）→ 落盘 → succeeded（无外部用量） */
export async function executeComposeOnce(taskId: number, canvas: Canvas, node: CanvasNode, spec: NodeSpec, plan: InputPlan, runId: number | null): Promise<void> {
  const ffmpeg = resolveFfmpeg()
  if (!ffmpeg) {
    throw new Error('未找到可用 ffmpeg：内置二进制与系统 PATH 均不可用；请先在仓库根 pnpm install（重新下载内置二进制），或在 .env 设 CSTUDIO_FFMPEG_PATH 指向 ffmpeg.exe')
  }
  const videoIns = await composeInputsOf(plan.videoAssetIds, '视频')
  const audioIns = await composeInputsOf(plan.audioAssetIds, '音频')
  const videoPaths = videoIns.map((v) => v.path)
  const audioPaths = audioIns.map((a) => a.path)
  // 段时长：资产元数据优先，缺失 ffprobe 兜底；任一未知 → durations=null → 转场/BGM 宽容降级
  const resolvedDurs = videoIns.map((v) => v.duration ?? probeMediaDuration(v.path))
  const durations = resolvedDurs.every((d): d is number => typeof d === 'number' && d > 0) ? resolvedDurs : null
  // 音字对齐：段级配对计划（video[i]↔audio[i]，段时长 max）；段数不匹配/任一段时长未知 → 宽容降级为现状
  const resolvedADurs = audioIns.map((a) => a.duration ?? probeMediaDuration(a.path))
  const alignPlan = spec.align ? planAlignedSegments(resolvedDurs, resolvedADurs) : null
  if (spec.align && !alignPlan) log.warn(`canvas node #${node.id} 音字对齐已降级（视频/音频段数不匹配或时长未知）`)
  if (alignPlan && spec.transition && spec.transition !== 'none') log.warn(`canvas node #${node.id} 对齐模式与转场互斥，已禁用转场`)
  // 字幕链：'auto'=音频段 prompt 文本生成 / 'asset'=已有 SRT 按段重钉 → 先落库（烧录引用文件绝对路径，不删留档）
  let subtitleAssetId: number | null = null
  let burnSubPath: string | null = null
  if (alignPlan && spec.subtitle && spec.subtitle !== 'none') {
    const segStarts: Array<{ startSec: number; segDur: number }> = []
    let segCursor = 0
    for (const d of alignPlan.segDurs) {
      segStarts.push({ startSec: segCursor, segDur: d })
      segCursor = Math.round((segCursor + d) * 1000) / 1000
    }
    let srtText: string | null = null
    if (spec.subtitle === 'asset') {
      if (spec.subtitleAssetId != null) {
        try {
          const [subInput] = await composeInputsOf([spec.subtitleAssetId], '字幕')
          if (!subInput) throw new Error('字幕资产缺失')
          srtText = retimeSrtCues(parseSrtCues(readFileSync(subInput.path, 'utf8')), segStarts)
          if (!srtText) log.warn(`canvas node #${node.id} 已有字幕 cue 数与段数不符，降级不生成字幕`)
        } catch (err) {
          log.warn(`canvas node #${node.id} 已有字幕读取失败，降级不生成字幕：${(err as Error).message}`)
        }
      } else {
        log.warn(`canvas node #${node.id} 字幕模式 asset 但未指定 subtitleAssetId，跳过`)
      }
    } else if (spec.subtitle === 'auto') {
      srtText = buildSegmentSrt(
        audioIns.map((a, i) => ({
          startSec: segStarts[i]!.startSec,
          voiceDur: resolvedADurs[i] ?? 0,
          segDur: alignPlan.segDurs[i]!,
          text: a.prompt ?? '',
        })),
      )
      if (!srtText) log.warn(`canvas node #${node.id} 音频段无文本，字幕未生成`)
    }
    if (srtText) {
      const subAsset = await writeTextAsset(canvas.projectId, {
        name: `${generatedAssetName({
          kindLabel: '合成字幕',
          fallbackId: node.id,
          title: node.title,
          canvasName: canvas.name.trim() && canvas.name.trim() !== '未命名画布' ? canvas.name : null,
        })}.srt`,
        content: srtText,
        purpose: 'creation_subtitle',
        format: 'srt',
        taskId,
        runId,
        params: { canvasId: canvas.id, nodeId: node.id, subtitle: spec.subtitle ?? null, segs: alignPlan.segDurs.length },
        tags: ['subtitle'],
      })
      subtitleAssetId = subAsset.id
      if (spec.burnSubtitles && subAsset.relPath) burnSubPath = absPathOf(subAsset.relPath)
      log.info(`canvas node #${node.id} 字幕生成 → asset#${subAsset.id}（${alignPlan.segDurs.length} 段${burnSubPath ? '，烧录' : ''}）`)
    }
  }
  let bgmPath: string | null = null
  if (spec.bgmAssetId != null) {
    const [b] = await composeInputsOf([spec.bgmAssetId], '背景音乐')
    bgmPath = b?.path ?? null
    if (bgmPath && !durations) log.warn(`画布节点 #${node.id} 已设置 BGM/转场但视频段时长未知（宽容降级跳过）`)
  }
  if (videoPaths.length === 0) throw new Error('合成缺少视频输入')
  let size: ComposeSize | null = null
  if (spec.resolution) {
    size = parseResolution(spec.resolution)
  } else {
    size = probeVideoSize(videoPaths[0]!)
  }
  if (!size) throw new Error('合成尺寸未知：请设置 resolution（WxH 如 1080x1920），或确保 ffprobe 可用（自动探测第一段视频尺寸）')
  const fps = typeof spec.fps === 'number' && Number.isFinite(spec.fps) && spec.fps > 0 ? spec.fps : 25
  const useAlign = alignPlan != null && audioPaths.length > 0 && audioPaths.length === videoPaths.length
  const segDurList = useAlign ? alignPlan!.segDurs : resolvedDurs.map((d) => (typeof d === 'number' && d > 0 ? d : 0))
  let alignForArgs: AlignPlan | null = null
  if (useAlign) {
    const lines: AlignPlan['lines'] = []
    let speechCursor = 0
    let timelineCursor = 0
    const segs = alignPlan!.segDurs.map((segDur, i) => {
      const lineId = `voice_${i}`
      const audioDur = resolvedADurs[i] ?? 0
      lines.push({
        lineId,
        speechStart: Math.round(speechCursor * 1000) / 1000,
        timelineStart: Math.round(timelineCursor * 1000) / 1000,
      })
      speechCursor += audioDur
      timelineCursor += segDur
      return {
        shotId: `segment_${i}`,
        durSec: segDur,
        lineIds: [lineId],
        silenceSec: Math.max(0, Math.round((segDur - audioDur) * 1000) / 1000),
      }
    })
    alignForArgs = { aligned: true, segments: segs, lines, totalDur: Math.round(timelineCursor * 1000) / 1000 }
  }
  const transitionInput = useAlign ? segDurList : (durations ?? segDurList)
  const xfadePlan = buildTransitionPlan(transitionInput, useAlign ? 'none' : (spec.transition ?? 'none'), spec.transitionDuration ?? 0.5)
  const segments: Segment[] = videoPaths.map((p, i) => {
    const baseDur = useAlign ? segDurList[i]! : (resolvedDurs[i] ?? segDurList[i] ?? 0)
    let freezeSec = 0
    if (useAlign) {
      const vd = resolvedDurs[i]
      if (typeof vd === 'number' && vd > 0) freezeSec = Math.max(0, Math.round((segDurList[i]! - vd) * 1000) / 1000)
    } else if (xfadePlan.enabled && i < videoPaths.length - 1) {
      freezeSec = xfadePlan.durSec
    }
    return { id: i, path: p, kind: 'video', durSec: baseDur, ...(freezeSec > 0 ? { freezeSec } : {}) }
  })
  const total = useAlign ? Math.round(segDurList.reduce((s, d) => s + d, 0) * 1000) / 1000 : xfadePlan.enabled ? xfadePlan.totalDur : durations ? Math.round(durations.reduce((s, d) => s + d, 0) * 1000) / 1000 : 0
  const useBgm = bgmPath && (useAlign || durations != null) ? bgmPath : null
  const bgmVolume = Math.min(1, Math.max(0, spec.bgmVolume ?? 0.5))
  const fileName = `${Date.now()}-compose-node${node.id}.mp4`
  const relPath = relPathOf(canvas.projectId, 'creation_compose', fileName)
  const outAbs = absPathOf(relPath)
  ensureProjectDirs(canvas.projectId)
  // 烧录喂「显式 PlayRes = 输出尺寸」的 ASS，不喂原始 SRT：SRT 不带 PlayRes，libass 按默认小 PlayResY
  // 解释 force_style 的 FontSize 再整体放大到输出高 → 有效字号 ∝ 高度²，长句横向冲出画面。
  // 与模板合成链同源（ffmpeg-merge 侧同用 buildAssBurnPaths）；转换失败回落 SRT 原样烧录，不阻断出片。
  const style = buildSubtitleStyle(size.width, size.height)
  const assTemps: string[] = []
  let subtitlePaths: string[] | undefined
  if (burnSubPath) {
    try {
      subtitlePaths = buildAssBurnPaths({
        srtAbs: burnSubPath, style, width: size.width, height: size.height,
        runId: runId ?? node.id, derived: [], brandSubtitle: null, temps: assTemps,
      })
    } catch (err) {
      log.warn(`canvas node #${node.id} 字幕 ASS 转换失败，回落 SRT 原样烧录：${(err as Error).message}`)
    }
  }
  const built = buildComposeArgs({
    segments,
    width: size.width,
    height: size.height,
    fps,
    xfadePlan,
    voicePaths: audioPaths,
    lineIds: useAlign ? audioPaths.map((_, i) => `voice_${i}`) : [],
    alignPlan: alignForArgs,
    total,
    srtAbs: burnSubPath,
    subtitlePaths,
    style,
    bgmPath: useBgm,
    bgmVolume,
    bgmFade: spec.bgmFade === false ? 0 : 1.5,
    watermark: null,
    intro: null,
    outro: null,
    fit: spec.fit === 'crop' ? 'crop' : 'pad',
    voiceMix: 'amix',
    outAbs,
  })
  const args = built.args
  const dropAssTemps = (): void => {
    for (const tmp of assTemps) {
      try {
        rmSync(tmp, { force: true })
      } catch {
        // 临时 ASS 清理失败不影响成片
      }
    }
  }
  if (await taskCancelled(taskId)) {
    dropAssTemps()
    return
  }
  const transDesc = spec.transition && spec.transition !== 'none' && durations && !alignPlan ? `转场=${spec.transition}` : ''
  const bgmDesc = bgmPath && (useAlign || durations) ? 'BGM=有' : ''
  const alignDesc = alignPlan ? `对齐=${alignPlan.segDurs.length}段` : ''
  const subDesc = subtitleAssetId == null ? '' : `字幕#${subtitleAssetId}${burnSubPath ? `（烧录喂${subtitlePaths ? `ASS ${size.width}×${size.height}` : '原始 SRT'}）` : ''}`
  const fitDesc = spec.fit === 'crop' ? '裁切=满幅' : ''
  log.info(`canvas node #${node.id} 合成开始：${videoPaths.length} 视频 + ${audioPaths.length} 音频 → ${size.width}x${size.height}${spec.fps ? ` @${spec.fps}fps` : ''}${transDesc ? ` ${transDesc}` : ''}${bgmDesc ? ` ${bgmDesc}` : ''}${alignDesc ? ` ${alignDesc}` : ''}${subDesc ? ` ${subDesc}` : ''}${fitDesc ? ` ${fitDesc}` : ''}`)
  try {
    await runComposeFfmpeg(ffmpeg, args, built.cwd)
  } finally {
    dropAssTemps()
  }
  if (await taskCancelled(taskId)) {
    rmSync(outAbs, { force: true }) // 本地进程不可中断——完成后若已取消 → 弃存
    return
  }
  const stat = statSync(outAbs, { throwIfNoEntry: false })
  if (!stat) throw new Error('合成完成但未生成输出文件')
  const duration = probeMediaDuration(outAbs)
  const asset = await registerAsset(canvas.projectId, {
    taskId,
    runId,
    kind: 'video',
    purpose: 'creation_compose',
    relPath,
    name: `${generatedAssetName({
      kindLabel: '成片',
      fallbackId: node.id,
      title: node.title,
      canvasName: canvas.name.trim() && canvas.name.trim() !== '未命名画布' ? canvas.name : null,
    })}.mp4`,
    mime: 'video/mp4',
    ext: 'mp4',
    fileSize: stat.size,
    width: size?.width,
    height: size?.height,
    duration: duration ?? undefined,
    params: {
      canvasId: canvas.id,
      nodeId: node.id,
      resolution: spec.resolution ?? (size ? `${size.width}x${size.height}` : null),
      fps: spec.fps ?? null,
      videos: plan.videoAssetIds,
      audios: plan.audioAssetIds,
      duration: duration ?? null,
      transition: spec.transition ?? null,
      transitionDuration: spec.transitionDuration ?? null,
      bgmAssetId: spec.bgmAssetId ?? null,
      // 对齐/字幕快照
      align: alignPlan != null,
      segDurs: alignPlan?.segDurs ?? null,
      subtitle: spec.subtitle ?? null,
      subtitleAssetId,
      burnSubtitles: !!spec.burnSubtitles,
    },
    tags: ['compose'],
  })
  await db.update(genTasks).set({ status: 'succeeded', resultAssetId: asset.id, completedAt: nowMs(), updatedAt: nowMs() }).where(eq(genTasks.id, taskId))
  emitCanvasChanged(canvas, node.id)
  // compose 执行真实输入快照：镜头视频/配音/字幕/BGM 均入边（媒体资产 versionId=null，身份即资产 id）
  {
    const execInputs: ExecInputSpec[] = []
    for (let i = 0; i < plan.videoAssetIds.length; i++) execInputs.push(await assetInput('source', plan.videoAssetIds[i]!, { port: 'video', ordinal: i }))
    for (let i = 0; i < plan.audioAssetIds.length; i++) execInputs.push(await assetInput('voice', plan.audioAssetIds[i]!, { port: 'audio', ordinal: i }))
    if (spec.bgmAssetId != null) execInputs.push(await assetInput('bgm', spec.bgmAssetId))
    if (subtitleAssetId != null) execInputs.push(await assetInput('subtitle', subtitleAssetId))
    else if (spec.subtitle === 'asset' && spec.subtitleAssetId != null) execInputs.push(await assetInput('subtitle', spec.subtitleAssetId))
    await safeRecordExecSnapshot({ projectId: canvas.projectId, execKind: 'canvas_task', runId, taskId, inputs: execInputs })
  }
  log.info(`canvas node #${node.id} 合成完成 → asset#${asset.id}（${Math.round(stat.size / 1024)} KB${duration ? `, ${Math.round(duration * 10) / 10}s` : ''}）`)
}
