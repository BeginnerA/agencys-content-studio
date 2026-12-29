/**
 * 自动更新路由：状态查询 / 手动检查（便携版随后自动下载）/ 立即重启并更新。
 * 检查与下载的细节都在 services/updater.ts；这里只做请求入口与运行中流水线保护。
 */
import { Hono } from 'hono'
import { engine } from '../pipeline/engine'
import { checkForUpdate, getUpdateStatus, requestApplyUpdate, startUpdateDownload, UpdateError } from '../services/updater'
import { HttpError, h } from './helpers'

export const updateRoutes = new Hono()

/** GET /system/update —— 当前版本与更新状态 */
updateRoutes.get('/system/update', h(async (c) => c.json(getUpdateStatus())))

/** POST /system/update/check —— 手动检查；便携版发现新版本后在后台自动下载并暂存 */
updateRoutes.post(
  '/system/update/check',
  h(async (c) => {
    const status = await checkForUpdate()
    if (status.portable && status.phase === 'available') {
      // 后台下载：进度与失败原因都写进状态，前端轮询 GET /system/update 读取
      void startUpdateDownload().catch(() => {
        /* 失败状态已落更新状态，不在这里再抛 */
      })
    }
    return c.json(getUpdateStatus())
  }),
)

/** POST /system/update/apply —— 写入待应用标记并安排服务端退出，启动器换入新版本后重新拉起 */
updateRoutes.post(
  '/system/update/apply',
  h(async (c) => {
    const active = engine.activeCount()
    if (active > 0) {
      throw new HttpError(409, 'run_active', `还有 ${active} 个流水线正在运行，等它们结束或手动停止后再重启更新`)
    }
    try {
      const r = requestApplyUpdate()
      return c.json({ ok: true, ...r })
    } catch (err) {
      if (err instanceof UpdateError) throw new HttpError(err.status, err.code, err.message)
      throw err
    }
  }),
)
