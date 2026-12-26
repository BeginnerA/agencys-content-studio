/**
 * 多轨剪辑文档的剪辑工程交换包（zip 资产）：文档轨 → FCPXML / EDL / OTIO + manifest + README + 可选媒体。
 * 与单轨成片快照导出共用 zip 写入与资产登记原语；导出产物登记为 archive/edit_exchange，
 * params 带 documentId/docRev/format 供溯源。本服务不产生供应商调用与用量。
 */
import { createHash } from 'node:crypto'
import { existsSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { assets, projects, type Asset } from '../../db/schema'
import { absPathOf, ensureProjectDirs, registerAsset, sanitizeName } from '../storage'
import { docClipCount, docTotalSec, type EditDoc } from '../edit-timeline/doc'
import type { EditDocumentView } from '../edit-timeline/index'
import { EditExchangeError, isEditExchangeFormat, writeZip, type EditExchangeFormat } from './index'
import { makeCtx } from './render-context'
import { buildEdlMultiTrack, buildFcpxmlMultiTrack, buildOtioMultiTrack, type EditDocFormatMeta, type EditDocMediaInfo } from './multitrack-formats'

const EXT: Record<EditExchangeFormat, string> = { fcpxml: 'fcpxml', edl: 'edl', otio: 'otio' }

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

interface MediaEntry {
  assetId: number
  relPath: string
  name: string
  kind: string
  role: string
}

async function loadDocMedia(document: EditDocumentView): Promise<{ byId: Map<number, EditDocMediaInfo>; entries: MediaEntry[]; missingCount: number }> {
  const byId = new Map<number, EditDocMediaInfo>()
  const ids = new Set<number>()
  for (const track of document.doc.tracks) {
    for (const clip of track.clips) if (clip.assetId !== null) ids.add(clip.assetId)
  }
  if (ids.size === 0) return { byId, entries: [], missingCount: 0 }
  const rows = await db
    .select()
    .from(assets)
    .where(and(eq(assets.projectId, document.projectId), inArray(assets.id, [...ids]), isNull(assets.deletedAt)))
  for (const row of rows) {
    if (!row.relPath) continue
    byId.set(row.id, { assetId: row.id, relPath: row.relPath, name: row.name, kind: row.kind })
  }
  const seenRel = new Set<string>()
  const entries: MediaEntry[] = []
  const roleOf = (kind: string): string => (kind === 'audio' ? 'audio' : kind === 'overlay' ? 'overlay' : kind === 'text' ? 'text' : 'video')
  for (const track of document.doc.tracks) {
    for (const clip of track.clips) {
      if (clip.assetId === null) continue
      const info = byId.get(clip.assetId)
      if (!info || seenRel.has(info.relPath)) continue
      seenRel.add(info.relPath)
      entries.push({ assetId: info.assetId, relPath: info.relPath, name: info.name, kind: info.kind, role: roleOf(track.kind) })
    }
  }
  return { byId, entries, missingCount: [...ids].filter((id) => !byId.has(id)).length }
}

function planNaming(entries: MediaEntry[]): {
  nameOf: (relPath: string) => string
  manifest: Array<{ assetId: number; mediaFile: string; relPath: string; role: string; present: boolean }>
} {
  const used = new Set<string>()
  const byRel = new Map<string, string>()
  const manifest: Array<{ assetId: number; mediaFile: string; relPath: string; role: string; present: boolean }> = []
  for (const m of entries) {
    const base = m.relPath.split(/[\\/]/).pop() ?? 'file'
    let name = `media/${base}`
    let i = 1
    while (used.has(name)) name = `media/${i++}-${base}`
    used.add(name)
    byRel.set(m.relPath, name)
    manifest.push({ assetId: m.assetId, mediaFile: name, relPath: m.relPath, role: m.role, present: existsSync(absPathOf(m.relPath)) })
  }
  return { nameOf: (rel) => byRel.get(rel) ?? `media/${rel.split(/[\\/]/).pop()}`, manifest }
}

function formatNotes(format: EditExchangeFormat, doc: EditDoc, missingCount: number): string[] {
  const notes: string[] = []
  if (format === 'edl') {
    notes.push('EDL(CMX3600) 仅承载视频/叠加轨（压平为 V）与音频轨（AA）；文字轨不导出（EDL 语义上限），需要文字轨请用 FCPXML/OTIO。')
    notes.push('EDL 不表达片段音量/淡入淡出/叠加变换，完整参数见 manifest.json。')
  }
  if (format === 'fcpxml') {
    notes.push('FCPXML 1.10：每个文档轨一条 spine（音频轨 role="audio"，文字轨 role="titles"），文字片段导出为 title 元素。')
    notes.push('叠加轨以独立 spine 表达（非 connected clip lane）；转场在片段边界导出为 transition 元素。')
  }
  if (format === 'otio') {
    notes.push('OTIO JSON：每个文档轨一条 Track（video/overlay → Video，audio → Audio，text → Markdown）；片段 source_range 记素材裁切 inSec/outSec，metadata.timeline_start 记轨道内起点。')
  }
  const muted = doc.tracks.filter((t) => t.muted).length
  const locked = doc.tracks.filter((t) => t.locked).length
  if (muted > 0 || locked > 0) notes.push(`静音轨 ${muted} 条 / 锁定轨 ${locked} 条的编辑态记入 manifest.tracks，不裁减导出片段。`)
  if (missingCount > 0) notes.push(`${missingCount} 个片段引用的资产不存在或已删除，工程中以缺失媒体占位。`)
  return notes
}

function buildReadme(format: EditExchangeFormat, document: EditDocumentView, totalSec: number, notes: string[]): string {
  const doc = document.doc
  const lines = ['多轨剪辑工程交换包', `格式: ${format}   文档: #${document.id} ${document.name}（rev ${document.docRev}）`, `画幅: ${document.width}x${document.height} @ ${document.fps}fps   总时长: ${totalSec}s`, `轨道: ${doc.tracks.length} 条 / 片段: ${docClipCount(doc)} 个`, ...doc.tracks.map((t) => `  - ${t.name} [${t.kind}] ${t.clips.length} 片段${t.muted ? '（静音）' : ''}${t.locked ? '（锁定）' : ''}`), '', '说明:', ...notes.map((n) => `  - ${n}`), '', '媒体引用: 工程文件内媒体路径为包内相对路径 media/...；include_media=false 时仅出工程 + manifest，媒体需自行按 manifest 的 relPath 归位。']
  return lines.join('\n') + '\n'
}

export interface EditDocExchangeResult {
  asset: Asset
  format: EditExchangeFormat
  documentId: number
  docRev: number
  totalSec: number
}

/** 生成多轨剪辑文档的剪辑工程交换包；format 非法抛 EditExchangeError('bad_format') */
export async function buildEditDocExchange(p: { document: EditDocumentView; format: unknown; includeMedia?: boolean }): Promise<EditDocExchangeResult> {
  if (!isEditExchangeFormat(p.format)) throw new EditExchangeError('bad_format', 'format 需为 fcpxml/edl/otio 之一')
  const format = p.format
  const includeMedia = p.includeMedia !== false
  const document = p.document
  const doc = document.doc
  const totalSec = docTotalSec(doc)
  const project = (await db.select({ name: projects.name }).from(projects).where(eq(projects.id, document.projectId)).limit(1))[0]
  const projectName = project?.name ?? `project${document.projectId}`
  const { byId, entries, missingCount } = await loadDocMedia(document)
  const { nameOf, manifest: mediaManifest } = planNaming(entries)
  const ctx = makeCtx(`${projectName}_editdoc${document.id}`, nameOf)
  const meta: EditDocFormatMeta = {
    documentId: document.id,
    docRev: document.docRev,
    fps: document.fps,
    width: document.width,
    height: document.height,
    totalSec,
  }
  const projectText = format === 'fcpxml' ? buildFcpxmlMultiTrack(doc, byId, ctx, meta) : format === 'edl' ? buildEdlMultiTrack(doc, byId, ctx, meta) : buildOtioMultiTrack(doc, byId, ctx, meta)
  const notes = formatNotes(format, doc, missingCount)
  const pkgName = sanitizeName(`${projectName}_editdoc${document.id}_${format}`)
  const projectFileName = `${pkgName}.${EXT[format]}`
  const manifest = {
    version: 1,
    kind: 'edit_exchange',
    source: 'edit_document',
    generatedAt: Date.now(),
    document: { id: document.id, projectId: document.projectId, name: document.name, docRev: document.docRev },
    project: { name: projectName },
    format,
    includeMedia,
    video: { fps: document.fps, width: document.width, height: document.height, totalSec },
    tracks: doc.tracks.map((t) => ({ id: t.id, kind: t.kind, name: t.name, muted: t.muted, locked: t.locked, clips: t.clips.length })),
    clipCount: docClipCount(doc),
    projectFile: projectFileName,
    media: mediaManifest,
    notes,
  }
  const readme = buildReadme(format, document, totalSec, notes)

  ensureProjectDirs(document.projectId)
  const dirRel = join(String(document.projectId), 'exports')
  const stamp = Date.now()
  let relPath = join(dirRel, `${pkgName}__doc${document.id}__${stamp}.zip`)
  for (let n = 1; existsSync(absPathOf(relPath)); n += 1) relPath = join(dirRel, `${pkgName}__doc${document.id}__${stamp}-${n}.zip`)
  const absFinal = absPathOf(relPath)
  const absTmp = `${absFinal}.tmp-${stamp}-${process.pid}`
  const encoder = new TextEncoder()
  const textEntries: Array<{ path: string; data: Uint8Array }> = [
    { path: 'manifest.json', data: encoder.encode(JSON.stringify(manifest, null, 2)) },
    { path: projectFileName, data: encoder.encode(projectText) },
    { path: 'README.txt', data: encoder.encode(readme) },
  ]
  const fileEntries = includeMedia ? entries.filter((m) => existsSync(absPathOf(m.relPath))).map((m) => ({ path: nameOf(m.relPath), abs: absPathOf(m.relPath) })) : []
  await writeZip(absTmp, textEntries, fileEntries)
  renameSync(absTmp, absFinal)
  const fileSize = statSync(absFinal).size
  const asset = await registerAsset(document.projectId, {
    name: `${pkgName}.zip`,
    kind: 'archive',
    purpose: 'edit_exchange',
    relPath,
    mime: 'application/zip',
    ext: 'zip',
    fileSize,
    params: {
      source: 'edit_document',
      documentId: document.id,
      docRev: document.docRev,
      format,
      includeMedia,
      mediaCount: fileEntries.length,
      totalSec,
      fps: document.fps,
    },
    tags: ['edit_exchange'],
  })
  return { asset, format, documentId: document.id, docRev: document.docRev, totalSec }
}
