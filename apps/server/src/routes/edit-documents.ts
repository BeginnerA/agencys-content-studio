import { Hono } from 'hono'
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../db'
import { projects } from '../db/schema'
import {
  createDocument,
  deleteDocument,
  getDocument,
  listDocuments,
  updateDocument,
} from '../services/edit-timeline'
import { EditTimelineError } from '../services/edit-timeline/errors'
import { getRenderStatus, startRender } from '../services/edit-timeline/render'
import { importEditDocFromRun } from '../services/edit-timeline/from-run'
import { buildEditDocExchange } from '../services/edit-exchange/multitrack'
import { EditExchangeError } from '../services/edit-exchange'
import { toAssetView } from './assets'
import { HttpError, h, idParam, notFound } from './helpers'

/**
 * 多轨剪辑器路由：
 * - GET/POST /projects/:id/edit-documents —— 剪辑文档列表（可按 episodeId 过滤）/ 新建（空文档或标准模板）
 * - POST /projects/:id/edit-documents/from-run —— 从运行的成片时间轴快照导入初始文档
 * - GET/PATCH/DELETE /edit-documents/:id —— 读取 / 保存（乐观并发 rev）/ 删除
 * - POST /edit-documents/:id/render —— 发起异步渲染（已在渲染中回传现有作业）
 * - GET /edit-documents/:id/render-status —— 渲染状态与产物资产 id
 * - POST /edit-documents/:id/edit-exchange —— 导出多轨剪辑工程交换包（fcpxml/edl/otio）
 */
export const editDocumentsRoutes = new Hono()

async function svc<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof EditTimelineError) throw new HttpError(err.status, err.code, err.message)
    if (err instanceof EditExchangeError) throw new HttpError(400, err.code, err.message)
    throw err
  }
}

async function readJsonBody(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  const body = await c.req.json().catch(() => {
    throw new HttpError(400, 'bad_json', '请求体非合法 JSON')
  })
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'bad_json', '请求体需为 JSON 对象')
  }
  return body as Record<string, unknown>
}

async function requireLiveProject(projectId: number): Promise<void> {
  const rows = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)))
    .limit(1)
  if (!rows[0]) throw new HttpError(404, 'not_found', `项目 ${projectId} 不存在`)
}

editDocumentsRoutes.get(
  '/projects/:id/edit-documents',
  h(async (c) => {
    const projectId = idParam(c)
    await requireLiveProject(projectId)
    const rawEpisode = c.req.query('episodeId')
    let episodeId: number | null = null
    if (rawEpisode !== undefined && rawEpisode !== '') {
      const n = Number(rawEpisode)
      if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'bad_id', `查询参数 episodeId 非法: ${rawEpisode}`)
      episodeId = n
    }
    const items = await listDocuments(projectId, episodeId)
    return c.json({ items })
  }),
)

editDocumentsRoutes.post(
  '/projects/:id/edit-documents',
  h(async (c) => {
    const projectId = idParam(c)
    await requireLiveProject(projectId)
    const body = await readJsonBody(c)
    const document = await svc(() =>
      createDocument(projectId, {
        name: body['name'],
        episodeId: body['episodeId'],
        runId: body['runId'],
        fps: body['fps'],
        width: body['width'],
        height: body['height'],
        doc: body['doc'],
        template: body['template'],
      }),
    )
    return c.json({ document }, 201)
  }),
)

editDocumentsRoutes.post(
  '/projects/:id/edit-documents/from-run',
  h(async (c) => {
    const projectId = idParam(c)
    await requireLiveProject(projectId)
    const body = await readJsonBody(c)
    const document = await svc(() =>
      importEditDocFromRun(projectId, { runId: body['runId'], name: body['name'], episodeId: body['episodeId'] }),
    )
    return c.json({ document }, 201)
  }),
)

editDocumentsRoutes.get(
  '/edit-documents/:id',
  h(async (c) => {
    const docId = idParam(c)
    const document = await getDocument(docId)
    if (!document) return notFound(c, `剪辑文档 ${docId}`)
    return c.json({ document })
  }),
)

editDocumentsRoutes.patch(
  '/edit-documents/:id',
  h(async (c) => {
    const docId = idParam(c)
    const body = await readJsonBody(c)
    const document = await svc(() =>
      updateDocument(docId, {
        doc: body['doc'],
        rev: body['rev'],
        name: body['name'],
        episodeId: body['episodeId'],
      }),
    )
    if (!document) return notFound(c, `剪辑文档 ${docId}`)
    return c.json({ document })
  }),
)

editDocumentsRoutes.delete(
  '/edit-documents/:id',
  h(async (c) => {
    const docId = idParam(c)
    const removed = await deleteDocument(docId)
    if (!removed) return notFound(c, `剪辑文档 ${docId}`)
    return c.json({ ok: true })
  }),
)

editDocumentsRoutes.post(
  '/edit-documents/:id/render',
  h(async (c) => {
    const docId = idParam(c)
    const document = await svc(() => startRender(docId))
    return c.json({ document }, 202)
  }),
)

editDocumentsRoutes.get(
  '/edit-documents/:id/render-status',
  h(async (c) => {
    const docId = idParam(c)
    const status = await getRenderStatus(docId)
    if (!status) return notFound(c, `剪辑文档 ${docId}`)
    return c.json(status)
  }),
)

editDocumentsRoutes.post(
  '/edit-documents/:id/edit-exchange',
  h(async (c) => {
    const docId = idParam(c)
    const document = await getDocument(docId)
    if (!document) return notFound(c, `剪辑文档 ${docId}`)
    const body = await readJsonBody(c)
    const result = await svc(() =>
      buildEditDocExchange({
        document,
        format: body['format'],
        includeMedia: body['include_media'] !== false,
      }),
    )
    return c.json(
      {
        asset: toAssetView(result.asset),
        format: result.format,
        documentId: result.documentId,
        docRev: result.docRev,
        totalSec: result.totalSec,
      },
      201,
    )
  }),
)
