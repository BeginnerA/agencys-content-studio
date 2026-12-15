/**
 * 画布页实时层（views/canvas/index.vue 拆分：纯重构，逻辑逐字搬移）
 * 350ms 防抖 + in-flight 合并对账 / runId 可切换手动 join-leave run 房间 / 抽屉日志节流拉取 / socket 订阅生命周期。
 * 依赖注入：tab、runId、drawerOpen、loadRun、loadOverview（数据层由页面提供）。
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Ref } from 'vue'
import { runApi } from '../../lib/api'
import { getSocket, studioOff, studioOn } from '../../lib/socket'
import type { StudioEventMap } from '../../lib/socket'

export function useCanvasRealtime(opts: {
  tab: Ref<'run' | 'template' | 'overview'>
  runId: Ref<number | null>
  projectId: Ref<number | null>
  drawerOpen: Ref<boolean>
  loadRun: (silent?: boolean) => Promise<void>
  loadOverview: (silent?: boolean) => Promise<void>
}) {
  const { tab, runId, projectId, drawerOpen, loadRun, loadOverview } = opts

  // ===== 实时（350ms 防抖 + in-flight 合并；数据全量替换，视图状态独立）=====
  let refreshTimer: number | null = null
  let refreshing = false
  let refreshDirty = false

  function scheduleRefresh(): void {
    if (refreshTimer != null) return
    refreshTimer = window.setTimeout(() => {
      refreshTimer = null
      if (refreshing) {
        refreshDirty = true
        return
      }
      refreshing = true
      const task = tab.value === 'overview' ? loadOverview(true) : loadRun(true)
      void task.finally(() => {
        refreshing = false
        if (refreshDirty) {
          refreshDirty = false
          scheduleRefresh()
        }
      })
    }, 350)
  }

  // ===== socket 房间（runId 可切换 → 手动 join/leave，不用 useStudio 单例）=====
  const socket = getSocket()
  let joinedRun: number | null = null

  function joinRunRoom(id: number): void {
    if (joinedRun === id) return
    if (joinedRun != null) socket.emit('leave', `run:${joinedRun}`)
    socket.emit('join', `run:${id}`)
    joinedRun = id
  }
  function leaveRunRoom(): void {
    if (joinedRun != null) {
      socket.emit('leave', `run:${joinedRun}`)
      joinedRun = null
    }
  }
  watch(runId, (id) => {
    if (id != null) joinRunRoom(id)
    else leaveRunRoom()
  })

  // 项目房间：编排链事件只投递到 project:{id}（桥接按房间路由，run 房间收不到）
  let joinedProject: number | null = null
  function joinProjectRoom(id: number): void {
    if (joinedProject === id) return
    if (joinedProject != null) socket.emit('leave', `project:${joinedProject}`)
    socket.emit('join', `project:${id}`)
    joinedProject = id
  }
  function leaveProjectRoom(): void {
    if (joinedProject != null) {
      socket.emit('leave', `project:${joinedProject}`)
      joinedProject = null
    }
  }
  watch(
    projectId,
    (id) => {
      if (id != null) joinProjectRoom(id)
      else leaveProjectRoom()
    },
    { immediate: true },
  )

  // 全景低频兜底：事件丢失或断线时仍能收敛；仅全景 tab 且页面可见时拉取，切回可见立即补一次
  const OVERVIEW_FALLBACK_POLL_MS = 15_000
  let overviewTimer: number | null = null
  function syncOverviewPoll(): void {
    const should = tab.value === 'overview' && projectId.value != null
    if (should && overviewTimer == null) {
      overviewTimer = window.setInterval(() => {
        if (document.hidden) return
        if (tab.value === 'overview' && projectId.value != null)
          scheduleRefresh()
      }, OVERVIEW_FALLBACK_POLL_MS)
    } else if (!should && overviewTimer != null) {
      window.clearInterval(overviewTimer)
      overviewTimer = null
    }
  }
  watch([tab, projectId], syncOverviewPoll, { immediate: true })
  function onVisibilityChange(): void {
    if (document.hidden) return
    syncOverviewPoll()
    if (tab.value === 'overview' && projectId.value != null) scheduleRefresh()
  }

  function onRunEvent(p: { runId: number }): void {
    if (runId.value != null && p.runId === runId.value) scheduleRefresh()
    else if (tab.value === 'overview') scheduleRefresh()
  }
  function onTaskEvent(p: StudioEventMap['task.updated']): void {
    if (runId.value != null && (p.runId == null || p.runId === runId.value))
      scheduleRefresh()
    else if (tab.value === 'overview') scheduleRefresh()
  }
  /** 批次头变更（计数/状态）→ 全景对账 */
  function onBatchEvent(): void {
    if (tab.value === 'overview') scheduleRefresh()
  }
  /** 编排链推进/受阻/完成——仅当前项目且处于全景视面时对账 */
  function onWorkflowEvent(p: { projectId: number }): void {
    if (tab.value !== 'overview') return
    if (projectId.value == null || p.projectId !== projectId.value) return
    scheduleRefresh()
  }
  function onLogEvent(p: StudioEventMap['step.log']): void {
    if (runId.value != null && p.runId === runId.value && drawerOpen.value)
      scheduleLogRefresh()
  }

  // ===== 日志（抽屉打开时按节流拉取；抽屉内再按 [stepKey] 过滤）=====
  const logText = ref('')
  let logTimer: number | null = null
  let logFetching = false

  async function loadLog(): Promise<void> {
    const id = runId.value
    if (id == null || logFetching) return
    logFetching = true
    try {
      const r = await runApi.log(id, 800)
      if (runId.value === id) logText.value = r.log
    } catch {
      // 宽容：日志不可读不阻塞抽屉
    } finally {
      logFetching = false
    }
  }
  function scheduleLogRefresh(): void {
    if (logTimer != null) return
    logTimer = window.setTimeout(() => {
      logTimer = null
      void loadLog()
    }, 1200)
  }

  onMounted(() => {
    studioOn('run.step', onRunEvent)
    studioOn('run.gate', onRunEvent)
    studioOn('run.completed', onRunEvent)
    studioOn('run.failed', onRunEvent)
    studioOn('task.updated', onTaskEvent)
    studioOn('step.log', onLogEvent)
    studioOn('batch.updated', onBatchEvent)
    studioOn('workflow.segment_done', onWorkflowEvent)
    studioOn('workflow.advanced', onWorkflowEvent)
    studioOn('workflow.blocked', onWorkflowEvent)
    studioOn('workflow.completed', onWorkflowEvent)
    document.addEventListener('visibilitychange', onVisibilityChange)
  })

  onBeforeUnmount(() => {
    studioOff('run.step', onRunEvent)
    studioOff('run.gate', onRunEvent)
    studioOff('run.completed', onRunEvent)
    studioOff('run.failed', onRunEvent)
    studioOff('task.updated', onTaskEvent)
    studioOff('step.log', onLogEvent)
    studioOff('batch.updated', onBatchEvent)
    studioOff('workflow.segment_done', onWorkflowEvent)
    studioOff('workflow.advanced', onWorkflowEvent)
    studioOff('workflow.blocked', onWorkflowEvent)
    studioOff('workflow.completed', onWorkflowEvent)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    leaveRunRoom()
    leaveProjectRoom()
    if (overviewTimer != null) {
      window.clearInterval(overviewTimer)
      overviewTimer = null
    }
    if (refreshTimer != null) window.clearTimeout(refreshTimer)
    if (logTimer != null) window.clearTimeout(logTimer)
  })

  return { logText, loadLog }
}
