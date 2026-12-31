import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join, normalize, sep } from 'node:path'
import { Hono } from 'hono'
import { logger as honoLogger } from 'hono/logger'
import { createLogger } from './logger'
import { WEB_DIST } from './env'
import { apiRoutes } from './routes/api-configs'
import { canvasRoutes } from './routes/canvas'
import { vendorRoutes } from './routes/vendor-credentials'
import { assetsRoutes } from './routes/assets'
import { assetsLibraryRoutes } from './routes/assets-library'
import { batchesRoutes } from './routes/batches'
import { charactersRoutes } from './routes/characters'
import { complianceRoutes } from './routes/compliance'
import { composeRoutes } from './routes/compose'
import { continuityRoutes } from './routes/continuity'
import { creationRoutes } from './routes/creation'
import { bgmLibraryRoutes } from './routes/bgm-library'
import { creationChatRoutes } from './routes/creation-chat'
import { workspaceRoutes } from './routes/creation-workspace'
import { canvasAgentRoutes } from './routes/canvas-agent'
import { stage3dAgentRoutes } from './routes/stage3d-agent'
import { exportsRoutes } from './routes/exports'
import { evalRoutes } from './routes/eval'
import { globalPoolRoutes } from './routes/global-pool'
import { memoriesRoutes } from './routes/memories'
import { novelRoutes } from './routes/novel'
import { projectsRoutes } from './routes/projects'
import { promptsRoutes } from './routes/prompts'
import { publicationsRoutes } from './routes/publications'
import { runsRoutes } from './routes/runs'
import { reworkRoutes } from './routes/rework'
import { qcRoutes } from './routes/qc'
import { reviewRoutes } from './routes/review'
import { seriesRoutes } from './routes/series'
import { episodeLinksRoutes } from './routes/episode-links'
import { stage3dRoutes } from './routes/stage3d'
import { stage3dLibraryRoutes } from './routes/stage3d-library'
import { editDocumentsRoutes } from './routes/edit-documents'
import { shotsRoutes } from './routes/shots'
import { statsRoutes } from './routes/stats'
import { stylePresetsRoutes } from './routes/style-presets'
import { systemRoutes } from './routes/system'
import { updateRoutes } from './routes/update'
import { tasksRoutes } from './routes/tasks'
import { templatesRoutes } from './routes/templates'
import { voiceCloneRoutes } from './routes/voice-clones'
import { schedulesRoutes } from './routes/schedules'
import { workflowsRoutes } from './routes/workflows'
import { searchRoutes } from './routes/search'
import { versionsRoutes } from './routes/versions'
import { rolesRoutes } from './routes/roles'
import { repairsRoutes } from './routes/repairs'
import { qualityGatesRoutes } from './routes/quality-gates'
import { entityReferencesRoutes } from './routes/entity-references'
import { jsonError } from './services/http-error'

const log = createLogger('app')

export const app = new Hono()

app.use('*', honoLogger((msg, ...rest) => log.info(msg.replace(/\n$/, ''), rest)))

const api = new Hono()
api.route('/', systemRoutes)
api.route('/', updateRoutes)
api.route('/', templatesRoutes)
api.route('/', promptsRoutes)
api.route('/', projectsRoutes)
api.route('/', assetsRoutes)
api.route('/', assetsLibraryRoutes)
api.route('/', globalPoolRoutes)
api.route('/', memoriesRoutes)
api.route('/', charactersRoutes)
api.route('/', runsRoutes)
api.route('/', reworkRoutes)
api.route('/', qcRoutes)
api.route('/', reviewRoutes)
api.route('/', seriesRoutes)
api.route('/', episodeLinksRoutes)
api.route('/', stage3dRoutes)
/** 3D 导演台预设素材库端点（外部抓取件归一产物，只读）：库状态 / 分页清单 / 素材文件流 */
api.route('/', stage3dLibraryRoutes)
api.route('/', editDocumentsRoutes)
api.route('/', shotsRoutes)
api.route('/', composeRoutes)
api.route('/', batchesRoutes)
api.route('/', statsRoutes)
api.route('/', stylePresetsRoutes)
api.route('/', exportsRoutes)
api.route('/', publicationsRoutes)
api.route('/', tasksRoutes)
api.route('/', novelRoutes)
api.route('/', voiceCloneRoutes)
api.route('/', schedulesRoutes)
api.route('/', workflowsRoutes)
api.route('/', apiRoutes)
api.route('/', vendorRoutes)
api.route('/', canvasRoutes)
api.route('/', creationRoutes)
api.route('/', creationChatRoutes)
api.route('/', workspaceRoutes)
api.route('/', canvasAgentRoutes)
api.route('/', stage3dAgentRoutes)
api.route('/', searchRoutes)
api.route('/', evalRoutes)
api.route('/', complianceRoutes)
api.route('/', versionsRoutes)
api.route('/', rolesRoutes)
/** 连续性端点：独立路由组，仍挂同一 /api/v1 前缀。 */
api.route('/', continuityRoutes)
/** 定向返修闭环端点：修复提案 → 批准 → 执行 → 采纳/拒绝 */
api.route('/', repairsRoutes)
/** 多阶段质量门禁端点 */
api.route('/', qualityGatesRoutes)
/** 实体参考图分层登记端点（登记管理 / 逐镜取用预览 / 模型参考图能力） */
api.route('/', entityReferencesRoutes)
/** 本地曲库维护端点（音乐库页）：目录真源 + 曲目清单/侧车/导入/删除/试听 */
api.route('/', bgmLibraryRoutes)

app.route('/api/v1', api)

/**
 * Web 静态托管（桌面端 / 单端口部署）：dist 存在才启用（env 无值 = 现行为零变化）。
 * - 非 /api GET：命中 WEB_DIST 内真实文件 → 按 MIME 返回；否则回退 index.html（SPA 路由）。
 * - 防护：路径安全归一化后必须仍在 WEB_DIST 内；/api/* 未命中保持 JSON 404。
 */
if (existsSync(join(WEB_DIST, 'index.html'))) {
  app.get('*', (c) => {
    const pathname = c.req.path
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      return jsonError(c, 404, 'not_found', `${pathname} 不存在`)
    }
    let decoded = pathname
    try {
      decoded = decodeURIComponent(pathname)
    } catch {
      /* 非法编码 → 原样进入安全归一化 */
    }
    const hit = resolveWebFile(WEB_DIST, decoded)
    if (hit) return c.body(readFileSync(hit), 200, { 'Content-Type': mimeOf(hit) })
    return c.html(readFileSync(join(WEB_DIST, 'index.html'), 'utf8'))
  })
}

/** 404 兜底（JSON） */
app.notFound((c) => jsonError(c, 404, 'not_found', `${c.req.path} 不存在`))

/** 统一错误兜底 */
app.onError((err, c) => {
  log.error('unhandled error', { path: c.req.path, message: (err as Error).message })
  return jsonError(c, 500, 'internal', (err as Error).message)
})

/** 静态文件解析：路径安全归一化（剥离 '..' 等段）→ 仅 WEB_DIST 内真实文件命中 */
function resolveWebFile(distDir: string, pathname: string): string | null {
  const rel = pathname
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .join('/')
  if (!rel) return null
  const base = normalize(distDir)
  const file = normalize(join(base, rel))
  if (file !== base && !file.startsWith(base + sep)) return null
  try {
    return statSync(file).isFile() ? file : null
  } catch {
    return null
  }
}

/** 扩展名 → Content-Type（未知 → octet-stream） */
const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
}
function mimeOf(file: string): string {
  return MIME_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream'
}
