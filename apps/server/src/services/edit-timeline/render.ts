/**
 * 多轨剪辑渲染作业：单文档渲染状态机（idle → rendering → ready / failed）。
 * - 发起渲染时用条件更新抢占 rendering 态，渲染中重复请求直接回传当前作业，不重复起 ffmpeg；
 * - 异步执行 ffmpeg（不阻塞 HTTP），成功后把产物登记为 assets(kind='video', purpose='edit_render')；
 * - 服务重启时遗留的 rendering 行统一置 failed（原因「服务重启中断」），可重新发起；
 * - 本服务不产生任何供应商调用与用量。
 */
import { spawn } from 'node:child_process'
import { existsSync, statSync, unlinkSync } from 'node:fs'
import { and, eq, inArray, isNull, ne } from 'drizzle-orm'
import { db } from '../../db'
import { assets, editDocuments, type EditDocumentRow } from '../../db/schema'
import { createLogger } from '../../logger'
import { resolveFfmpeg } from '../ffmpeg'
import { resolveCjkFont } from '../../pipeline/actions/ffmpeg-merge/title-card'
import { absPathOf, ensureProjectDirs, registerAsset, relPathOf, sha256File } from '../storage'
import { buildMultiTrackArgs, type MultiTrackAssetKind, type MultiTrackAssetMap } from './args'
import { docClipCount, docTotalSec, parseEditDoc, type EditDoc } from './doc'
import { EditTimelineError } from './errors'
import { toDocumentView, renderDocRevFromParams, type EditDocumentView, type EditRenderStatus } from './index'

const log = createLogger('edit-timeline')

export interface EditRenderStatusView {
  id: number
  renderStatus: EditRenderStatus
  renderAssetId: number | null
  renderError: string | null
  docRev: number
  /** 成片对应的文档版本（产物 params.docRev）；无成片或旧产物未记版本为 null */
  renderDocRev: number | null
  /** 成片是否落后于当前文档版本 */
  renderStale: boolean
}

function normalizeRenderStatus(raw: string): EditRenderStatus {
  return raw === 'rendering' || raw === 'ready' || raw === 'failed' ? raw : 'idle'
}

/** 文档引用的资产 → ffmpeg 输入表；资产缺失/类型不匹配/文件缺失时不放入映射（构建期报 missing_asset） */
async function resolveAssetMap(projectId: number, doc: EditDoc): Promise<MultiTrackAssetMap> {
  const ids = new Set<number>()
  for (const track of doc.tracks) {
    if (track.kind === 'text') continue
    for (const clip of track.clips) if (clip.assetId !== null) ids.add(clip.assetId)
  }
  const map: MultiTrackAssetMap = {}
  if (ids.size === 0) return map
  const rows = await db
    .select()
    .from(assets)
    .where(and(eq(assets.projectId, projectId), inArray(assets.id, [...ids]), isNull(assets.deletedAt)))
  const visualIds = new Set<number>()
  const audioIds = new Set<number>()
  for (const track of doc.tracks) {
    if (track.kind === 'text') continue
    for (const clip of track.clips) {
      if (clip.assetId === null) continue
      if (track.kind === 'audio') audioIds.add(clip.assetId)
      else visualIds.add(clip.assetId)
    }
  }
  for (const row of rows) {
    if (!row.relPath) continue
    const kind: MultiTrackAssetKind | null = row.kind === 'image' ? 'image' : row.kind === 'video' ? 'video' : row.kind === 'audio' ? 'audio' : null
    if (!kind) continue
    const allowed = (visualIds.has(row.id) && (kind === 'video' || kind === 'image'))
      || (audioIds.has(row.id) && (kind === 'audio' || kind === 'video'))
    if (!allowed) continue
    const abs = absPathOf(row.relPath)
    if (!existsSync(abs)) continue
    map[row.id] = { path: abs, kind }
  }
  return map
}

function runFfmpegProcess(ffmpeg: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, { windowsHide: true })
    let tail = ''
    child.stderr?.on('data', (buf: Buffer) => {
      tail = (tail + buf.toString('utf8')).slice(-1200)
    })
    child.on('error', (err) => reject(new Error(`ffmpeg 启动失败: ${err.message}`)))
    child.on('close', (code) => {
      if (code === 0) {
        resolve()
        return
      }
      const lines = tail
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
      reject(new Error(`ffmpeg 退出码 ${code}：${lines.slice(-3).join(' | ') || '无输出'}`))
    })
  })
}

async function failRow(docId: number, message: string): Promise<void> {
  await db
    .update(editDocuments)
    .set({ renderStatus: 'failed', renderAssetId: null, renderError: message.slice(0, 500), updatedAt: Date.now() })
    .where(eq(editDocuments.id, docId))
    .catch(() => undefined)
}

async function executeRender(row: EditDocumentRow, doc: EditDoc, ffmpeg: string): Promise<void> {
  const outName = `doc${row.id}-rev${row.docRev}-${Date.now()}.mp4`
  const outRel = relPathOf(row.projectId, 'edit_render', outName)
  const outAbs = absPathOf(outRel)
  try {
    ensureProjectDirs(row.projectId)
    const assetPaths = await resolveAssetMap(row.projectId, doc)
    const hasText = doc.tracks.some((t) => t.kind === 'text' && !t.muted && t.clips.length > 0)
    const fontFile = hasText ? resolveCjkFont(process.env) : null
    if (hasText && !fontFile) {
      throw new EditTimelineError(400, 'missing_font', '文字轨存在但未找到可用 CJK 字体，无法渲染')
    }
    const built = buildMultiTrackArgs(doc, assetPaths, outAbs, {
      fps: row.fps,
      width: row.width,
      height: row.height,
      fontFile,
    })
    await runFfmpegProcess(ffmpeg, built.args)
    if (!existsSync(outAbs)) throw new Error('ffmpeg 未产出输出文件')
    const size = statSync(outAbs).size
    const still = (
      await db.select({ id: editDocuments.id }).from(editDocuments).where(eq(editDocuments.id, row.id)).limit(1)
    )[0]
    if (!still) {
      try {
        unlinkSync(outAbs)
      } catch {
        /* 文档已删，产物清理失败不阻断 */
      }
      return
    }
    const sha256 = await sha256File(outAbs)
    const asset = await registerAsset(row.projectId, {
      name: `${row.name}-渲染-${row.docRev}.mp4`,
      kind: 'video',
      purpose: 'edit_render',
      relPath: outRel,
      mime: 'video/mp4',
      ext: 'mp4',
      fileSize: size,
      width: row.width,
      height: row.height,
      duration: Math.round(built.totalSec),
      sha256,
      params: {
        documentId: row.id,
        docRev: row.docRev,
        totalSec: built.totalSec,
        fps: row.fps,
        tracks: doc.tracks.length,
        clips: docClipCount(doc),
        hasAudio: built.hasAudio,
        textClips: built.textClipCount,
      },
      tags: ['edit_render'],
    })
    await db
      .update(editDocuments)
      .set({ renderStatus: 'ready', renderAssetId: asset.id, renderError: null, updatedAt: Date.now() })
      .where(eq(editDocuments.id, row.id))
    log.info(`剪辑文档 #${row.id} 渲染完成 → asset#${asset.id}（${built.totalSec}s）`)
  } catch (err) {
    try {
      if (existsSync(outAbs)) unlinkSync(outAbs)
    } catch {
      /* 失败产物清理失败不掩盖原错误 */
    }
    const msg = err instanceof Error ? err.message : String(err)
    log.error(`剪辑文档 #${row.id} 渲染失败: ${msg}`)
    await failRow(row.id, msg)
  }
}

/**
 * 发起渲染（异步）：文档状态条件更新抢占 rendering 态；已在渲染中则原样回传当前文档，不重复起作业。
 * 同步拒绝：文档不存在（404）、doc 损坏（400）、空时间轴（400）、ffmpeg 不可用（503）。
 */
export async function startRender(docId: number): Promise<EditDocumentView> {
  const row = (await db.select().from(editDocuments).where(eq(editDocuments.id, docId)).limit(1))[0]
  if (!row) throw new EditTimelineError(404, 'not_found', `剪辑文档 ${docId} 不存在`)
  if (normalizeRenderStatus(row.renderStatus) === 'rendering') return toDocumentView(row)
  const parsed = parseEditDoc((() => {
    try {
      return JSON.parse(row.doc) as unknown
    } catch {
      return null
    }
  })(), { fps: row.fps })
  if (!parsed.doc) throw new EditTimelineError(400, 'bad_doc', `剪辑文档 ${docId} 内容非法`)
  if (!(docTotalSec(parsed.doc) > 0)) throw new EditTimelineError(400, 'empty_timeline', '时间轴为空（无任何片段），无法渲染')
  const ffmpeg = resolveFfmpeg()
  if (!ffmpeg) {
    throw new EditTimelineError(503, 'ffmpeg_missing', '未找到可用 ffmpeg：内置二进制与系统 PATH 均不可用，请在仓库根重新 pnpm install 或配置 CSTUDIO_FFMPEG_PATH')
  }
  const claimed = await db
    .update(editDocuments)
    .set({ renderStatus: 'rendering', renderError: null, renderAssetId: null, updatedAt: Date.now() })
    .where(and(eq(editDocuments.id, docId), ne(editDocuments.renderStatus, 'rendering')))
    .returning()
  if (!claimed[0]) {
    const cur = (await db.select().from(editDocuments).where(eq(editDocuments.id, docId)).limit(1))[0]
    if (!cur) throw new EditTimelineError(404, 'not_found', `剪辑文档 ${docId} 不存在`)
    return toDocumentView(cur)
  }
  const claimedRow = claimed[0]
  const view = toDocumentView(claimedRow)
  void executeRender(claimedRow, parsed.doc, ffmpeg).catch((err) => log.error(`渲染作业未捕获异常: ${(err as Error).message}`))
  return view
}

/** 读取渲染状态（不存在返回 null） */
export async function getRenderStatus(docId: number): Promise<EditRenderStatusView | null> {
  const row = (await db.select().from(editDocuments).where(eq(editDocuments.id, docId)).limit(1))[0]
  if (!row) return null
  const status = normalizeRenderStatus(row.renderStatus)
  let renderDocRev: number | null = null
  if (row.renderAssetId !== null) {
    const assetRow = (
      await db.select({ params: assets.params }).from(assets).where(eq(assets.id, row.renderAssetId)).limit(1)
    )[0]
    renderDocRev = renderDocRevFromParams(assetRow?.params)
  }
  return {
    id: row.id,
    renderStatus: status,
    renderAssetId: row.renderAssetId,
    renderError: row.renderError,
    docRev: row.docRev,
    renderDocRev,
    renderStale: status === 'ready' && renderDocRev !== null && renderDocRev !== row.docRev,
  }
}

/** 启动恢复：遗留的 rendering 行置 failed（服务重启中断），返回回收行数 */
export async function recoverInterruptedEditRenders(): Promise<number> {
  const rows = await db
    .update(editDocuments)
    .set({ renderStatus: 'failed', renderError: '服务重启中断渲染，可重新发起', updatedAt: Date.now() })
    .where(eq(editDocuments.renderStatus, 'rendering'))
    .returning({ id: editDocuments.id })
  return rows.length
}
