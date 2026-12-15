/**
 * 排产日历实时层：订阅 schedule.triggered / schedule.failed，按项目房间投递过滤；
 * 事件冲突后 400ms 合并一次静默对账，失败事件把域码与定位文案直接交给页面展示。
 * 低频兜底仅在本 tab 激活且页面可见时运行，事件丢失或断线时仍能收敛；切回可见立即补一次。
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Ref } from 'vue'
import { getSocket, studioOff, studioOn } from '../../lib/socket'
import type { StudioEventMap } from '../../lib/socket'
import type { Project } from '../../lib/types'

export interface ScheduleFailureNotice {
  scheduleId: number
  name: string
  code: string
  message: string
  at: number
}

export function useScheduleRealtime(opts: {
  active: () => boolean
  projectId: Ref<number | ''>
  projects: Ref<Project[]>
  load: (silent?: boolean) => Promise<void>
}) {
  const failedNotice = ref<ScheduleFailureNotice | null>(null)

  // ===== 项目房间集合：筛选单项目时只进该项目房；全部项目时进已加载的全部项目房 =====
  const socket = getSocket()
  const joined = new Set<number>()
  function syncRooms(): void {
    const desired = new Set<number>(
      opts.projectId.value === ''
        ? opts.projects.value.map((p) => p.id)
        : [Number(opts.projectId.value)],
    )
    for (const id of [...joined]) {
      if (!desired.has(id)) {
        socket.emit('leave', `project:${id}`)
        joined.delete(id)
      }
    }
    for (const id of desired) {
      if (!joined.has(id)) {
        socket.emit('join', `project:${id}`)
        joined.add(id)
      }
    }
  }
  function leaveRooms(): void {
    for (const id of [...joined]) socket.emit('leave', `project:${id}`)
    joined.clear()
  }
  watch([opts.projectId, opts.projects], syncRooms, { immediate: true })

  function matchesProject(projectId: number): boolean {
    const cur = opts.projectId.value
    if (cur !== '') return projectId === Number(cur)
    return (
      !opts.projects.value.length ||
      opts.projects.value.some((p) => p.id === projectId)
    )
  }
  function live(): boolean {
    return opts.active() && !document.hidden
  }

  // ===== 事件合并刷新 =====
  let refreshTimer: number | null = null
  function scheduleRefresh(): void {
    if (refreshTimer != null) return
    refreshTimer = window.setTimeout(() => {
      refreshTimer = null
      if (!live()) return
      void opts.load(true)
    }, 400)
  }

  function onTriggered(p: StudioEventMap['schedule.triggered']): void {
    if (!matchesProject(p.projectId)) return
    if (live()) scheduleRefresh()
  }
  function onFailed(p: StudioEventMap['schedule.failed']): void {
    if (!matchesProject(p.projectId)) return
    // 隐藏 tab 也接收失败事件：通知保留到用户切回排产页时仍可读
    failedNotice.value = {
      scheduleId: p.scheduleId,
      name: p.name,
      code: p.code,
      message: p.message,
      at: Date.now(),
    }
    if (live()) scheduleRefresh()
  }

  // ===== 低频兜底（30s；仅激活且可见时运行） =====
  const FALLBACK_POLL_MS = 30_000
  let fallbackTimer: number | null = null
  function syncFallbackPoll(): void {
    const should = live()
    if (should && fallbackTimer == null) {
      fallbackTimer = window.setInterval(() => {
        if (live()) scheduleRefresh()
      }, FALLBACK_POLL_MS)
    } else if (!should && fallbackTimer != null) {
      window.clearInterval(fallbackTimer)
      fallbackTimer = null
    }
  }
  function onVisibilityChange(): void {
    if (document.hidden) return
    syncFallbackPoll()
    if (live()) scheduleRefresh()
  }
  watch(opts.active, (active) => {
    syncFallbackPoll()
    if (active && !document.hidden) void opts.load(true)
  })

  onMounted(() => {
    studioOn('schedule.triggered', onTriggered)
    studioOn('schedule.failed', onFailed)
    document.addEventListener('visibilitychange', onVisibilityChange)
    syncFallbackPoll()
  })

  onBeforeUnmount(() => {
    studioOff('schedule.triggered', onTriggered)
    studioOff('schedule.failed', onFailed)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    leaveRooms()
    if (refreshTimer != null) {
      window.clearTimeout(refreshTimer)
      refreshTimer = null
    }
    if (fallbackTimer != null) {
      window.clearInterval(fallbackTimer)
      fallbackTimer = null
    }
  })

  return { failedNotice }
}
