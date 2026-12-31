/**
 * 3D 导演台预设素材库路由（只读）：库状态、分页清单、素材文件流。
 *
 * 一律用查询参数 ?id= 定位条目（不用路径段）：清单与文件都靠 id 反查 catalog，
 * 路径段里塞任何字符串都不会改变落点，但查询参数让「同一份取文件逻辑」也能被探针直接打到。
 *
 * 素材文件支持 Range 与 ETag：一具 FBX 骨架约 0.5～2MB、一段动作模型更大，
 * 编辑器反复打开同一舞台时不该整份重传；文件被归一脚本重写后 size/mtime 变化即自动失效。
 */
import { createReadStream, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import { Hono } from 'hono'
import { listStage3dItems, readStage3dLibraryStatus, resolveStage3dAssetFile, Stage3dLibraryError, type Stage3dAssetField } from '../services/stage3d/library'
import { HttpError, h } from './helpers'

export const stage3dLibraryRoutes = new Hono()

async function svc<T>(fn: () => T): Promise<T> {
  try {
    return fn()
  } catch (err) {
    if (err instanceof Stage3dLibraryError) throw new HttpError(err.status, err.code, err.message)
    throw err
  }
}

// GET /stage3d-library —— 库目录、就绪状态、条目数与分组计数（只读）
stage3dLibraryRoutes.get(
  '/stage3d-library',
  h(async (c) => c.json({ ok: true, ...(await svc(() => readStage3dLibraryStatus())) })),
)

// GET /stage3d-library/items?kind=&group=&q=&limit=&offset= —— 分页清单（不含任何绝对路径）
stage3dLibraryRoutes.get(
  '/stage3d-library/items',
  h(async (c) => {
    const list = await svc(() =>
      listStage3dItems({
        kind: c.req.query('kind'),
        group: c.req.query('group'),
        q: c.req.query('q'),
        limit: c.req.query('limit'),
        offset: c.req.query('offset'),
      }),
    )
    return c.json({
      ok: true,
      ready: list.readiness.ready,
      reason: list.readiness.reason,
      total: list.total,
      limit: list.limit,
      offset: list.offset,
      items: list.items,
    })
  }),
)

// GET /stage3d-library/asset?id=&field=model|cover —— 素材文件流（支持 Range / ETag）
stage3dLibraryRoutes.get(
  '/stage3d-library/asset',
  h(async (c) => {
    const field = (c.req.query('field') ?? 'model') as Stage3dAssetField
    if (field !== 'model' && field !== 'cover') throw new HttpError(400, 'bad_field', 'field 需是 model 或 cover')
    const file = await svc(() => resolveStage3dAssetFile(c.req.query('id') ?? '', field))
    const st = statSync(file.abs)
    const etag = `"${st.size.toString(16)}-${Math.round(st.mtimeMs).toString(16)}"`
    const headers: Record<string, string> = {
      'Content-Type': file.mime,
      'Accept-Ranges': 'bytes',
      ETag: etag,
      // 素材库是脚本产物，同一条目的正文只在重跑归一时改变，ETag 已覆盖该场景
      'Cache-Control': 'private, max-age=86400',
    }
    if (c.req.header('if-none-match') === etag) return new Response(null, { status: 304, headers })
    const size = st.size
    let start = 0
    let end = size - 1
    let status = 200
    const range = c.req.header('range')
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range)
      // bytes=-N 是「末尾 N 字节」的后缀形态，不是前 N 字节；两头皆空（bytes=）无意义
      if (!m || (!m[1] && !m[2])) throw new HttpError(416, 'bad_range', `不支持的 Range: ${range}`)
      if (!m[1]) {
        const suffix = Number(m[2])
        if (suffix <= 0) throw new HttpError(416, 'bad_range', `Range 越界: ${range}`)
        start = Math.max(0, size - suffix)
      } else {
        start = Number(m[1])
        if (m[2]) end = Math.min(Number(m[2]), size - 1)
      }
      if (start > end || start >= size) throw new HttpError(416, 'bad_range', `Range 越界: ${range}`)
      status = 206
      headers['Content-Range'] = `bytes ${start}-${end}/${size}`
    }
    headers['Content-Length'] = String(end - start + 1)
    return new Response(Readable.toWeb(createReadStream(file.abs, { start, end })) as ReadableStream, { status, headers })
  }),
)
