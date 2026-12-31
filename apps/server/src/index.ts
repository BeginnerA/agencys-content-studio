import { serve } from '@hono/node-server'
import type { Server as HttpServer } from 'node:http'
import { eq } from 'drizzle-orm'
import { Server } from 'socket.io'
import { app } from './app'
import { db, initDb } from './db'
import { pipelineRuns } from './db/schema'
import { env } from './env'
import { createLogger } from './logger'
import { engine, onRunSettled, recoverInterruptedState, refreshGlobalConcurrency } from './pipeline/engine'
import { bootstrapActions } from './bootstrap-actions'
import { notifyRunSettled, reconcileBatches, pumpStalledBatches } from './services/batch'
import { advanceWorkflow } from './services/workflow'
import { registerAutoSummaryHook } from './services/memory-autosummary'
import { handleAutoHealSettled, reconcileAutoHealDispatches } from './services/run-autoheal'
import { startScheduler, stopScheduler } from './services/schedule'
import { purgeExpiredCanvases } from './services/trash-sweep'
import { recoverCanvasTasks } from './services/creation/gen'
import { recoverEntityRefTasks } from './services/entity-refgen'
import { recoverContinuityOperations } from './services/continuity/recovery'
import { onStudioEvent } from './services/events'
import { finalizeStudioRooms, resolveStudioRooms } from './services/studio-rooms'
import { notifyCreationSettled, reconcileCreationSessions } from './services/creation-chat/store'
import { recoverWorkspaceTurns } from './services/creation-workspace/turn-engine'
import { recoverCanvasAgentTurns } from './services/canvas-agent/turn-engine'
import { recoverStage3dAgentTurns } from './services/stage3d-agent/turn-engine'
import { backfillLegacyRunChains } from './services/creation-chat/chain-backfill'
import { refreshTemplateVectors } from './services/template-recommend'
import { recoverInterruptedEditRenders } from './services/edit-timeline/render'
import { registerUpdateExitHook, startUpdateAutoCheck } from './services/updater'

const log = createLogger('main')

/** runId → projectId 缓存：多数事件不带 projectId，投递 project room 前补查一次 */
const projectIdCache = new Map<number, number>()
async function projectIdOf(runId: number): Promise<number> {
  const hit = projectIdCache.get(runId)
  if (hit) return hit
  const rows = await db
    .select({ projectId: pipelineRuns.projectId })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, runId))
    .limit(1)
  const pid = rows[0]?.projectId ?? 0
  if (pid) projectIdCache.set(runId, pid)
  return pid
}

async function main(): Promise<void> {
  // 组合根装配：产品专属 action 先注册进基座注册表，引擎恢复/派发前必须就位
  bootstrapActions()
  await initDb()
  await backfillLegacyRunChains()
  try {
    const interrupted = await recoverInterruptedEditRenders()
    if (interrupted > 0) log.info(`edit render recover: ${interrupted} 个中断渲染置 failed`)
  } catch (err) { log.error('多轨剪辑渲染恢复失败（不阻塞启动）', err) }

  // 剧情连续性恢复：遗留 extracting/dispatching → unknown（零模型调用；失败仅告警，不阻塞启动）
  try {
    const continuity = await recoverContinuityOperations()
    if (continuity.entries || continuity.consumptions) {
      log.info(`continuity recover: entries=${continuity.entries} consumptions=${continuity.consumptions}`)
    }
  } catch (err) { log.error('continuity 恢复失败（不阻塞启动）', err) }

  await reconcileCreationSessions()
  try {
    const recovered = await recoverWorkspaceTurns()
    if (recovered) log.info(`workspace recover: turns=${recovered}`)
  } catch (err) { log.error('对话工作区轮次恢复失败（不阻塞启动）', err) }
  try {
    const recovered = await recoverCanvasAgentTurns()
    if (recovered) log.info(`canvas agent recover: turns=${recovered}`)
  } catch (err) { log.error('画布创作 Agent 轮次恢复失败（不阻塞启动）', err) }
  try {
    const recovered = await recoverStage3dAgentTurns()
    if (recovered) log.info(`stage3d agent recover: turns=${recovered}`)
  } catch (err) { log.error('导演台 Agent 轮次恢复失败（不阻塞启动）', err) }
  onRunSettled((runId) => { void notifyCreationSettled(runId).catch(() => log.warn('创作会话时间更新失败，可通过 HTTP 重拉状态')) })

  const httpServer = serve(
    { fetch: app.fetch, port: env.port, hostname: env.host },
    (info) => log.info(`server listening on http://${env.host}:${info.port}`),
  )

  const io = new Server(httpServer as HttpServer, { cors: { origin: true } })
  const studio = io.of('/studio')
  studio.on('connection', (socket) => {
    socket.on('join', (room: string) => {
      if (typeof room === 'string' && /^(run|project|canvas):\d+$/.test(room)) socket.join(room)
    })
    socket.on('leave', (room: string) => {
      if (typeof room === 'string' && /^(run|project|canvas):\d+$/.test(room)) socket.leave(room)
    })
    socket.on('disconnect', () => log.debug('socket disconnected', { id: socket.id }))
  })

  // 进程内事件 → /studio：投递 run:{id}（如有）+ canvas:{id}（ ）+ project:{id} room
  // （batch.updated / canvas.changed 等无 runId 事件经 projectId 投递；两者俱无 → 丢弃）
  onStudioEvent((e) => {
    const target = resolveStudioRooms(e)
    if (!target) return
    void (async () => {
      const projectId = target.projectId || (target.lookupRunId !== null ? await projectIdOf(target.lookupRunId) : 0)
      const rooms = finalizeStudioRooms(target, projectId)
      if (rooms.length) studio.to(rooms).emit('studio.event', e)
    })().catch((err) => log.error(`studio event bridge failed (${e.type})`, err))
  })

  // 先注册终态监听（批 pump 钩子），再 recover——避免恢复期通知落空
  onRunSettled((runId) => {
    void notifyRunSettled(runId).catch((err) => log.error(`settle→pump run ${runId} 失败`, err))
  })

  // 编排链推进钩子（与批 pump 并列、互不影响；settle 异常隔离，不波及引擎主流程）
  onRunSettled((runId) => {
    void advanceWorkflow(runId).catch((err) => log.error(`settle→advance run ${runId} 失败`, err))
  })

  // 失败自愈钩子（项目开关缺省关；内部门控，fire-and-forget 隔离）
  onRunSettled((runId) => {
    void handleAutoHealSettled(runId).catch((err) => log.error(`settle→autoheal run ${runId} 失败`, err))
  })

  // 自动摘要钩子（settings memory.auto_summary 缺省关；内部门控，fire-and-forget 隔离）
  registerAutoSummaryHook()

  // 全局并发上限载入（startRun 同步闸门读缓存；先于恢复启动）
  await refreshGlobalConcurrency()

  // 崩溃恢复：running → failed(interrupted)；queued 重新入队执行
  const { requeued } = await recoverInterruptedState()
  // 自愈对账：登记了重投但进程在发出前中断的 run，补写停止留痕，避免谎称已重投或永久静默
  await reconcileAutoHealDispatches()
  for (const runId of requeued) {
    log.info(`recover: requeue run ${runId}`)
    try { engine.startRun(runId) } catch (err) { log.error(`recover: run ${runId} startRun failed`, err) }
  }
  // 恢复后全局补位：首波被 defer（闸门满）的 run 交给泵拉起
  await engine.pumpGlobal()
  // 批内 queued run 统一经批调度（recover 已过滤 batchId；此处按槽位约束推进）
  await reconcileBatches()

  // 画布任务崩溃恢复：pending/持受理号续跑 → 重新入队续跑；无受理号在途 → failed 待人工核对
  const canvasRecovery = await recoverCanvasTasks()
  if (canvasRecovery.failed + canvasRecovery.resumed + canvasRecovery.requeued > 0) {
    log.info(
      `recover: canvas tasks resumed=${canvasRecovery.resumed} requeued=${canvasRecovery.requeued} failed=${canvasRecovery.failed}`,
    )
  }

  // 素材批量生成任务崩溃恢复：pending/持受理号续跑 → 重新入队；无受理号在途 → failed 待人工核对
  const refRecovery = await recoverEntityRefTasks()
  if (refRecovery.failed + refRecovery.resumed + refRecovery.requeued > 0) {
    log.info(
      `recover: entity ref-gen resumed=${refRecovery.resumed} requeued=${refRecovery.requeued} failed=${refRecovery.failed}`,
    )
  }

  // 启动排产调度器（60s 轮询 + 幂等触发）
  startScheduler()

  // 自然语言→模板推荐 embedding 预计算（首次加载 2–3 秒，fire-and-forget；失败已内部兑底为关键词回落）
  void refreshTemplateVectors().catch((err) => log.warn('template recommend embedding 预计算失败（回落 keyword）', err))

  // 回收站保留期自动清理：启动执行一次 + 6h 周期（unref 防挂起；autoPurge=false 由服务内跳过）
  void purgeExpiredCanvases().catch((err) => log.error('trash sweep failed', err))
  const trashSweepTimer = setInterval(
    () => void purgeExpiredCanvases().catch((err) => log.error('trash sweep failed', err)),
    6 * 60 * 60 * 1000,
  )
  trashSweepTimer.unref()

  // 全局并发 pump 定时兜底（30s）：异常态自愈（settle 丢失等）；
  // 批停滞扫描同样兜底（可救起「settle 链路未覆盖」等极端残留的 queued 批 run）
  const globalPumpTimer = setInterval(() => {
    void engine.pumpGlobal()
    void pumpStalledBatches().catch((err) => log.error('stalled batch scan failed', err))
  }, 30_000)

  const shutdown = async (signal: string): Promise<void> => {
    log.info(`received ${signal}, shutting down`)
    stopScheduler()
    clearInterval(globalPumpTimer)
    clearInterval(trashSweepTimer)
    await new Promise((resolve) => io.close(() => resolve(null)))
    process.exit(0)
  }
  registerUpdateExitHook(() => void shutdown('update'))
  startUpdateAutoCheck()
  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
}

main().catch((err) => {
  log.error('fatal startup error', err)
  process.exit(1)
})
