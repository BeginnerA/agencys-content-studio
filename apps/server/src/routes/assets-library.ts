import { Hono } from 'hono'
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../db'
import { projects } from '../db/schema'
import {
  ASSET_LIBRARY_CATEGORIES,
  exportAssetLibrary,
  getAssetLibrary,
  isAssetLibraryCategory,
  type AssetLibraryCategory,
  type AssetLibraryExportItem,
} from '../services/assets-library'
import { HttpError, h, idParam, notFound } from './helpers'

/**
 * 资产库聚合读模型路由：
 * - GET  /projects/:id/assets-library —— 类别计数 / 出现集数 / 列表视图（分页）
 * - POST /projects/:id/assets-library/export —— 批量导出选中条目 → archive 资产
 */
export const assetsLibraryRoutes = new Hono()

assetsLibraryRoutes.get(
  '/projects/:id/assets-library',
  h(async (c) => {
    const projectId = idParam(c)
    if (!(await findLiveProject(projectId))) return notFound(c, `项目 ${projectId}`)

    const rawCategory = c.req.query('category')
    let category: AssetLibraryCategory | null = null
    if (rawCategory !== undefined && rawCategory !== '') {
      if (!isAssetLibraryCategory(rawCategory)) {
        const keys = ASSET_LIBRARY_CATEGORIES.map((x) => x.key).join('|')
        throw new HttpError(400, 'bad_category', `category 需为 ${keys} 之一: ${rawCategory}`)
      }
      category = rawCategory
    }

    const rawEpisode = c.req.query('episode')
    let episode: number | null = null
    if (rawEpisode !== undefined && rawEpisode !== '') {
      const n = Number(rawEpisode)
      if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'bad_episode', `episode 需为正整数: ${rawEpisode}`)
      episode = n
    }

    const rawPage = c.req.query('page')
    let page = 1
    if (rawPage !== undefined && rawPage !== '') {
      const n = Number(rawPage)
      if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'bad_page', `page 需为正整数: ${rawPage}`)
      page = n
    }

    const q = c.req.query('q') ?? null
    return c.json(await getAssetLibrary(projectId, { category, episode, q, page }))
  }),
)

assetsLibraryRoutes.post(
  '/projects/:id/assets-library/export',
  h(async (c) => {
    const projectId = idParam(c)
    if (!(await findLiveProject(projectId))) return notFound(c, `项目 ${projectId}`)
    const body = await c.req.json().catch(() => {
      throw new HttpError(400, 'bad_json', '请求体非合法 JSON')
    })
    const rawItems =
      body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>)['items'] : undefined
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      throw new HttpError(400, 'bad_items', 'items 需为非空数组 [{ kind, id }]')
    }
    const items: AssetLibraryExportItem[] = []
    for (const raw of rawItems) {
      const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
      const kind = obj?.['kind']
      const id = Number(obj?.['id'])
      if (kind !== 'entity' && kind !== 'asset') {
        throw new HttpError(400, 'bad_items', 'items[].kind 需为 entity | asset')
      }
      if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'bad_items', 'items[].id 需为正整数')
      items.push({ kind, id })
    }
    const result = await exportAssetLibrary(projectId, items)
    return c.json(
      { asset: { id: result.asset.id, name: result.asset.name, size: result.asset.fileSize }, stats: result.stats },
      201,
    )
  }),
)

async function findLiveProject(projectId: number) {
  const rows = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)))
    .limit(1)
  return rows[0] ?? null
}
