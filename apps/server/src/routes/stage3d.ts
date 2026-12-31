import { Hono } from 'hono'
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../db'
import { projects } from '../db/schema'
import {
  createStage,
  deleteStage,
  getStage,
  importStageCharacter,
  importStageModels,
  listModelAssets,
  listStages,
  registerStageRender,
  Stage3dError,
  updateStage,
} from '../services/stage3d'
import { toAssetView } from './assets'
import { HttpError, h, idParam, notFound } from './helpers'

/**
 * 3D 导演台路由：
 * - GET/POST /projects/:id/stage3d-scenes —— 舞台列表 / 新建舞台
 * - GET/PATCH/DELETE /stage3d-scenes/:sid —— 舞台文档读取 / 更新（doc 全量校验）/ 删除
 * - POST /stage3d-scenes/:sid/renders —— 登记机位渲染图 → 图片资产
 * - GET/POST /projects/:id/stage3d-models —— 模型资产列表 / GLB 上传（kind='model'）
 * - POST /projects/:id/stage3d-characters —— FBX 角色导入（kind='model'，purpose='stage3d_character'）
 */
export const stage3dRoutes = new Hono()

async function svc<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof Stage3dError) throw new HttpError(err.status, err.code, err.message)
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

stage3dRoutes.get(
  '/projects/:id/stage3d-scenes',
  h(async (c) => {
    const projectId = idParam(c)
    await requireLiveProject(projectId)
    const items = await svc(() => listStages(projectId))
    return c.json({ items })
  }),
)

stage3dRoutes.post(
  '/projects/:id/stage3d-scenes',
  h(async (c) => {
    const projectId = idParam(c)
    await requireLiveProject(projectId)
    const body = await readJsonBody(c)
    const stage = await svc(() => createStage(projectId, body['name'], body['doc']))
    return c.json({ stage }, 201)
  }),
)

stage3dRoutes.get(
  '/stage3d-scenes/:sid',
  h(async (c) => {
    const sid = idParam(c, 'sid')
    const stage = await getStage(sid)
    if (!stage) return notFound(c, `舞台 ${sid}`)
    return c.json({ stage })
  }),
)

stage3dRoutes.patch(
  '/stage3d-scenes/:sid',
  h(async (c) => {
    const sid = idParam(c, 'sid')
    const body = await readJsonBody(c)
    const stage = await svc(() => updateStage(sid, { name: body['name'], doc: body['doc'] }))
    if (!stage) return notFound(c, `舞台 ${sid}`)
    return c.json({ stage })
  }),
)

stage3dRoutes.delete(
  '/stage3d-scenes/:sid',
  h(async (c) => {
    const sid = idParam(c, 'sid')
    const removed = await deleteStage(sid)
    if (!removed) return notFound(c, `舞台 ${sid}`)
    return c.json({ ok: true })
  }),
)

stage3dRoutes.post(
  '/stage3d-scenes/:sid/renders',
  h(async (c) => {
    const sid = idParam(c, 'sid')
    const body = await readJsonBody(c)
    const result = await svc(() =>
      registerStageRender(sid, {
        cameraId: body['cameraId'],
        dataUrl: body['dataUrl'],
        name: body['name'],
        width: body['width'],
        height: body['height'],
      }),
    )
    return c.json({ asset: toAssetView(result.asset), stage: result.stage }, 201)
  }),
)

stage3dRoutes.get(
  '/projects/:id/stage3d-models',
  h(async (c) => {
    const projectId = idParam(c)
    await requireLiveProject(projectId)
    const rows = await listModelAssets(projectId)
    return c.json({ items: rows.map(toAssetView) })
  }),
)

stage3dRoutes.post(
  '/projects/:id/stage3d-models',
  h(async (c) => {
    const projectId = idParam(c)
    await requireLiveProject(projectId)
    const form = await c.req.formData().catch(() => {
      throw new HttpError(400, 'bad_form', '非 multipart/form-data 请求')
    })
    const files: Array<{ name: string; data: Uint8Array }> = []
    for (const [field, value] of form.entries()) {
      if (typeof value === 'string') continue
      const file = value as File
      if (file.name && field) {
        files.push({ name: file.name, data: new Uint8Array(await file.arrayBuffer()) })
      }
    }
    const created = await svc(() => importStageModels(projectId, files))
    return c.json({ items: created.map(toAssetView) }, 201)
  }),
)

/**
 * 导入 FBX 角色（multipart）：files 字段带一个 .fbx 正文，name/heightM/bones 为客户端量测回执。
 * 骨架是否可用由客户端的 FBX 加载器判定（服务端不解析 FBX 正文），这里只把住扩展名、文件头与量测取值域。
 */
stage3dRoutes.post(
  '/projects/:id/stage3d-characters',
  h(async (c) => {
    const projectId = idParam(c)
    await requireLiveProject(projectId)
    const form = await c.req.formData().catch(() => {
      throw new HttpError(400, 'bad_form', '非 multipart/form-data 请求')
    })
    const field = (key: string): string | undefined => {
      const value = form.get(key)
      return typeof value === 'string' ? value : undefined
    }
    let picked: File | null = null
    for (const value of form.values()) {
      if (typeof value === 'string') continue
      const file = value as File
      if (file.name) {
        picked = file
        break
      }
    }
    if (!picked) throw new HttpError(400, 'no_files', '未收到角色文件')
    const file = picked
    const data = new Uint8Array(await file.arrayBuffer())
    const asset = await svc(() =>
      importStageCharacter(projectId, {
        file: { name: file.name, data },
        name: field('name'),
        heightM: field('heightM'),
        detectedM: field('detectedM'),
        bones: field('bones'),
      }),
    )
    return c.json({ asset: toAssetView(asset) }, 201)
  }),
)
