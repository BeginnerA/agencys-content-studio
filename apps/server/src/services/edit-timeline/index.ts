/**
 * 多轨剪辑文档服务：列表 / 新建（空文档或标准四轨模板）/ 读取 / 保存（乐观并发）/ 删除。
 * 文档内容（tracks/clips）由 doc.ts 的 Zod 契约校验并按 fps 做帧对齐；本服务不产生任何供应商调用与用量。
 */
import { and, desc, eq, inArray } from 'drizzle-orm'
import { db } from '../../db'
import { assets, editDocuments, episodes, pipelineRuns, type EditDocumentRow } from '../../db/schema'
import { parseJsonColumn } from '../json-column'
import {
  defaultEditDoc,
  docClipCount,
  docCoverAssetId,
  docTotalSec,
  EditDocError,
  parseEditDoc,
  requireEditDoc,
  standardEditDoc,
  type EditDoc,
} from './doc'
import { EditTimelineError } from './errors'

export { EditTimelineError } from './errors'

export const EDIT_RENDER_STATUSES = ['idle', 'rendering', 'ready', 'failed'] as const
export type EditRenderStatus = (typeof EDIT_RENDER_STATUSES)[number]

export interface EditDocumentSummary {
  id: number
  projectId: number
  episodeId: number | null
  runId: number | null
  name: string
  fps: number
  width: number
  height: number
  docRev: number
  renderStatus: EditRenderStatus
  renderAssetId: number | null
  renderError: string | null
  /** 成片产物对应的文档版本（取自产物 params.docRev）；无成片或旧产物未记版本为 null */
  renderDocRev: number | null
  /** 成片是否已落后于当前文档版本（仅 ready 且版本可证不同才为 true） */
  renderStale: boolean
  /** 卡片封面资产 id：已渲染产物优先，否则取时间轴上最早的一帧画面素材；无画面可取为 null */
  coverAssetId: number | null
  trackCount: number
  clipCount: number
  totalSec: number
  createdAt: number
  updatedAt: number
}

export interface EditDocumentView extends EditDocumentSummary {
  doc: EditDoc
}

function normalizeRenderStatus(raw: string): EditRenderStatus {
  return (EDIT_RENDER_STATUSES as readonly string[]).includes(raw) ? (raw as EditRenderStatus) : 'idle'
}

function readRowDoc(row: EditDocumentRow): { doc: EditDoc; trackCount: number; clipCount: number; totalSec: number } {
  const parsed = parseJsonColumn<unknown>(row.doc, null)
  const r = parseEditDoc(parsed, { fps: row.fps })
  const doc = r.doc ?? defaultEditDoc()
  return { doc, trackCount: doc.tracks.length, clipCount: docClipCount(doc), totalSec: docTotalSec(doc) }
}

/** 从成片资产 params JSON 读取渲染时的文档版本号 */
export function renderDocRevFromParams(raw: string | null | undefined): number | null {
  if (!raw) return null
  const parsed = parseJsonColumn<unknown>(raw, null)
  const rev = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>)['docRev'] : null
  return typeof rev === 'number' && Number.isInteger(rev) && rev >= 0 ? rev : null
}

/** 批量取各文档成片对应的文档版本（按 renderAssetId 查产物 params） */
export async function loadRenderDocRevs(rows: EditDocumentRow[]): Promise<Map<number, number | null>> {
  const assetIds = [...new Set(rows.map((r) => r.renderAssetId).filter((x): x is number => typeof x === 'number' && x > 0))]
  const byAsset = new Map<number, number | null>()
  if (assetIds.length > 0) {
    const assetRows = await db
      .select({ id: assets.id, params: assets.params })
      .from(assets)
      .where(inArray(assets.id, assetIds))
    for (const a of assetRows) byAsset.set(a.id, renderDocRevFromParams(a.params))
  }
  const out = new Map<number, number | null>()
  for (const row of rows) out.set(row.id, row.renderAssetId !== null ? (byAsset.get(row.renderAssetId) ?? null) : null)
  return out
}

export function toDocumentSummary(row: EditDocumentRow, renderDocRev: number | null = null): EditDocumentSummary {
  const meta = readRowDoc(row)
  const status = normalizeRenderStatus(row.renderStatus)
  return {
    id: row.id,
    projectId: row.projectId,
    episodeId: row.episodeId,
    runId: row.runId,
    name: row.name,
    fps: row.fps,
    width: row.width,
    height: row.height,
    docRev: row.docRev,
    renderStatus: status,
    renderAssetId: row.renderAssetId,
    renderError: row.renderError,
    renderDocRev,
    renderStale: status === 'ready' && renderDocRev !== null && renderDocRev !== row.docRev,
    // 渲染完成时成片就是这一版文档的画面，直接用它；其余状态回落到源素材的首帧画面，
    // 免得未渲染的文档整排空占位（渲染失败/进行中的产物可能是上一版的，不作为封面）
    coverAssetId:
      status === 'ready' && row.renderAssetId !== null
        ? row.renderAssetId
        : docCoverAssetId(meta.doc),
    trackCount: meta.trackCount,
    clipCount: meta.clipCount,
    totalSec: meta.totalSec,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function toDocumentView(row: EditDocumentRow, renderDocRev: number | null = null): EditDocumentView {
  const meta = readRowDoc(row)
  return { ...toDocumentSummary(row, renderDocRev), doc: meta.doc }
}

export function cleanDocName(raw: unknown, fallback: string): string {
  const name = typeof raw === 'string' ? raw.trim() : ''
  if (!name) return fallback
  if (name.length > 100) throw new EditTimelineError(400, 'bad_name', '名称不得超过 100 字符')
  return name
}

export function parseDocFps(raw: unknown, fallback = 25): number {
  if (raw === undefined || raw === null) return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > 120) throw new EditTimelineError(400, 'bad_fps', 'fps 需为 1–120 的整数')
  return n
}

function parseEvenDimension(raw: unknown, label: string): number | undefined {
  if (raw === undefined || raw === null) return undefined
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 2 || n > 8192) throw new EditTimelineError(400, 'bad_size', `${label} 需为 2–8192 的整数`)
  if (n % 2 !== 0) throw new EditTimelineError(400, 'bad_size', `${label} 需为偶数（视频编码 yuv420p 约束）`)
  return n
}

export function parseOptionalPositiveId(raw: unknown, label: string, code: string): number | null {
  if (raw === undefined || raw === null) return null
  const n = Number(raw)
  if (!Number.isInteger(n) || n <= 0) throw new EditTimelineError(400, code, `${label} 需为正整数`)
  return n
}

export function parseDocInput(raw: unknown, fps: number): EditDoc {
  try {
    return requireEditDoc(raw, { fps })
  } catch (err) {
    if (err instanceof EditDocError) throw new EditTimelineError(400, 'bad_doc', err.message)
    throw err
  }
}

async function assertEpisodeInProject(projectId: number, episodeId: number): Promise<void> {
  const rows = await db
    .select({ id: episodes.id })
    .from(episodes)
    .where(and(eq(episodes.id, episodeId), eq(episodes.projectId, projectId)))
    .limit(1)
  if (!rows[0]) throw new EditTimelineError(400, 'bad_episode', `集 ${episodeId} 不属于项目 ${projectId}`)
}

async function assertRunInProject(projectId: number, runId: number): Promise<void> {
  const rows = await db
    .select({ id: pipelineRuns.id })
    .from(pipelineRuns)
    .where(and(eq(pipelineRuns.id, runId), eq(pipelineRuns.projectId, projectId)))
    .limit(1)
  if (!rows[0]) throw new EditTimelineError(400, 'bad_run', `运行 ${runId} 不属于项目 ${projectId}`)
}

/** 项目下剪辑文档列表（可按 episodeId 过滤；按更新时间倒序） */
export async function listDocuments(projectId: number, episodeId?: number | null): Promise<EditDocumentSummary[]> {
  const where = episodeId != null
    ? and(eq(editDocuments.projectId, projectId), eq(editDocuments.episodeId, episodeId))
    : eq(editDocuments.projectId, projectId)
  const rows = await db
    .select()
    .from(editDocuments)
    .where(where)
    .orderBy(desc(editDocuments.updatedAt), desc(editDocuments.id))
  const revs = await loadRenderDocRevs(rows)
  return rows.map((row) => toDocumentSummary(row, revs.get(row.id) ?? null))
}

export interface CreateDocumentInput {
  name?: unknown
  episodeId?: unknown
  runId?: unknown
  fps?: unknown
  width?: unknown
  height?: unknown
  doc?: unknown
  template?: unknown
}

/** 新建剪辑文档（空文档 / 标准四轨模板 / 自定义文档；width+height 需成对提供） */
export async function createDocument(projectId: number, input: CreateDocumentInput): Promise<EditDocumentView> {
  const name = cleanDocName(input.name, '未命名剪辑')
  const fps = parseDocFps(input.fps)
  const w = parseEvenDimension(input.width, 'width')
  const h = parseEvenDimension(input.height, 'height')
  if ((w === undefined) !== (h === undefined)) throw new EditTimelineError(400, 'bad_size', 'width 与 height 需成对提供')
  const width = w ?? 1080
  const height = h ?? 1920
  const episodeId = parseOptionalPositiveId(input.episodeId, 'episodeId', 'bad_episode')
  const runId = parseOptionalPositiveId(input.runId, 'runId', 'bad_run')
  if (episodeId !== null) await assertEpisodeInProject(projectId, episodeId)
  if (runId !== null) await assertRunInProject(projectId, runId)
  if (input.doc !== undefined && input.template !== undefined) {
    throw new EditTimelineError(400, 'bad_input', 'doc 与 template 只能二选一')
  }
  let doc: EditDoc
  if (input.doc !== undefined) {
    doc = parseDocInput(input.doc, fps)
  } else if (input.template !== undefined) {
    if (input.template !== 'standard') throw new EditTimelineError(400, 'bad_template', 'template 仅支持 standard')
    doc = parseDocInput(standardEditDoc(), fps)
  } else {
    doc = defaultEditDoc()
  }
  const now = Date.now()
  const rows = await db
    .insert(editDocuments)
    .values({
      projectId,
      episodeId,
      runId,
      name,
      fps,
      width,
      height,
      doc: JSON.stringify(doc),
      docRev: 0,
      renderStatus: 'idle',
      renderAssetId: null,
      renderError: null,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  return toDocumentView(rows[0]!)
}

export async function getDocument(docId: number): Promise<EditDocumentView | null> {
  const rows = await db.select().from(editDocuments).where(eq(editDocuments.id, docId)).limit(1)
  if (!rows[0]) return null
  const revs = await loadRenderDocRevs(rows)
  return toDocumentView(rows[0], revs.get(rows[0].id) ?? null)
}

export interface UpdateDocumentPatch {
  doc?: unknown
  rev?: unknown
  name?: unknown
  episodeId?: unknown
}

/**
 * 保存剪辑文档：带 doc 时必须携带整数 rev；与当前 docRev 不一致返回 409 rev_conflict（附当前版本提示）。
 * 成功保存使 docRev + 1；仅改名称/归属集不消耗版本。
 */
export async function updateDocument(docId: number, patch: UpdateDocumentPatch): Promise<EditDocumentView | null> {
  const hasDoc = patch.doc !== undefined
  const hasName = patch.name !== undefined
  const hasEpisode = patch.episodeId !== undefined
  if (!hasDoc && !hasName && !hasEpisode) throw new EditTimelineError(400, 'empty_patch', '至少提供 doc、name、episodeId 之一')
  const cur = (await db.select().from(editDocuments).where(eq(editDocuments.id, docId)).limit(1))[0]
  if (!cur) return null

  const sets: Partial<typeof editDocuments.$inferInsert> = { updatedAt: Date.now() }
  if (hasName) sets.name = cleanDocName(patch.name, '未命名剪辑')
  if (hasEpisode) {
    const episodeId = parseOptionalPositiveId(patch.episodeId, 'episodeId', 'bad_episode')
    if (episodeId !== null) await assertEpisodeInProject(cur.projectId, episodeId)
    sets.episodeId = episodeId
  }
  if (!hasDoc) {
    const rows = await db.update(editDocuments).set(sets).where(eq(editDocuments.id, docId)).returning()
    if (!rows[0]) return null
    const revs = await loadRenderDocRevs(rows)
    return toDocumentView(rows[0], revs.get(rows[0].id) ?? null)
  }

  const revRaw = patch.rev
  if (typeof revRaw !== 'number' || !Number.isInteger(revRaw) || revRaw < 0) {
    throw new EditTimelineError(400, 'bad_rev', '保存文档需携带非负整数 rev')
  }
  const doc = parseDocInput(patch.doc, cur.fps)
  sets.doc = JSON.stringify(doc)
  sets.docRev = revRaw + 1
  const rows = await db
    .update(editDocuments)
    .set(sets)
    .where(and(eq(editDocuments.id, docId), eq(editDocuments.docRev, revRaw)))
    .returning()
  if (rows[0]) {
    const revs = await loadRenderDocRevs(rows)
    return toDocumentView(rows[0], revs.get(rows[0].id) ?? null)
  }
  const latest = (await db.select().from(editDocuments).where(eq(editDocuments.id, docId)).limit(1))[0]
  if (!latest) return null
  throw new EditTimelineError(409, 'rev_conflict', `文档已被更新（当前 rev=${latest.docRev}，提交 rev=${revRaw}），请重新拉取后再保存`)
}

export async function deleteDocument(docId: number): Promise<boolean> {
  const rows = await db.delete(editDocuments).where(eq(editDocuments.id, docId)).returning({ id: editDocuments.id })
  return rows.length > 0
}
