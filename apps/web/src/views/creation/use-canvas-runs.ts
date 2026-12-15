/** 创作画布：CanvasRuns；依赖显式注入，原函数体保持不变。 */
import { computed, ref, watch } from 'vue'
import { runApi } from '../../lib/api'
import { getSocket, studioOff, studioOn } from '../../lib/socket'
import type { StudioEventMap } from '../../lib/socket'
import type { CanvasState } from './use-canvas-state'
import type { CanvasCommands } from './use-canvas-commands'
import type { CanvasDocument } from './use-canvas-doc'

type Dependencies = Pick<
  CanvasState,
  | 'nodes'
  | 'doc'
  | 'selNode'
  | 'toast'
  | 'activeProjectId'
  | 'canvasId'
  | 'boardRef'
> &
  Pick<CanvasCommands, 'addNodesCommand'> &
  Pick<CanvasDocument, 'loadDoc'>

export function useCanvasRuns(deps: Dependencies) {
  const {
    nodes,
    doc,
    selNode,
    toast,
    activeProjectId,
    canvasId,
    boardRef,
    addNodesCommand,
    loadDoc,
  } = deps

  // ===== run 节点实时对账：事件去抖触发 + 低频兜底轮询（存在非终态 run 时；终态自动停） =====
  // 事件只作增量提示（到达后经 REST 全量对账）；兜底周期放宽到 12s，用于事件丢失或断线时仍能收敛，
  // 且终态事件到达后节点转终态会立刻同步停表，不会为已结束的 run 保留定时器。
  const RUN_TEXT: Record<string, string> = {
    queued: '排队',
    running: '运行中',
    waiting_input: '待输入',
    completed: '完成',
    failed: '失败',
    cancelled: '已取消',
  }
  const RUN_TERMINAL = new Set(['completed', 'failed', 'cancelled'])
  const RUN_EVENT_DEBOUNCE_MS = 400
  const RUN_FALLBACK_POLL_MS = 12_000
  let runPollTimer: number | null = null
  let runEventTimer: number | null = null
  let runPollBusy = false
  let runPollDirty = false
  // 卸载后置位：在飞的 detail 请求落回 finally 时不得重建定时器或回写文档；重新挂载时复位
  let disposed = false

  /** 画布内存在该 run 的运行节点且尚未终态——无关项目/无关 run 的事件不触发对账 */
  function hasLiveRun(runId: number): boolean {
    return nodes.value.some(
      (n) =>
        n.kind === 'run' &&
        n.run?.id === runId &&
        !RUN_TERMINAL.has(n.run.status),
    )
  }

  function syncRunPoll(): void {
    if (disposed) return
    const live =
      nodes.value.some(
        (n) => n.kind === 'run' && n.run && !RUN_TERMINAL.has(n.run.status),
      ) || runEventTimer != null
    if (live && runPollTimer == null) {
      runPollTimer = window.setInterval(
        () => void pollRuns(),
        RUN_FALLBACK_POLL_MS,
      )
    } else if (!live && runPollTimer != null) {
      window.clearInterval(runPollTimer)
      runPollTimer = null
    }
  }

  /** 同一批高频事件合并为 400ms 后的一次对账请求 */
  function scheduleRunRefresh(): void {
    if (disposed) return
    if (runEventTimer != null) return
    runEventTimer = window.setTimeout(() => {
      runEventTimer = null
      void pollRuns()
      syncRunPoll()
    }, RUN_EVENT_DEBOUNCE_MS)
  }

  async function pollRuns(): Promise<void> {
    if (disposed || !doc.value) return
    if (runPollBusy) {
      runPollDirty = true
      return
    }
    const live = nodes.value.filter(
      (n) => n.kind === 'run' && n.run && !RUN_TERMINAL.has(n.run.status),
    )
    if (!live.length) {
      syncRunPoll()
      return
    }
    runPollBusy = true
    try {
      const details = await Promise.all(
        live.map((n) => runApi.detail(n.run!.id)),
      )
      if (!doc.value || disposed) return
      const byId = new Map(details.map((d) => [d.run.id, d]))
      doc.value = {
        ...doc.value,
        nodes: doc.value.nodes.map((n) => {
          if (n.kind !== 'run' || !n.run) return n
          const d = byId.get(n.run.id)
          if (!d) return n
          const succeeded = d.steps.filter(
            (s) => s.status === 'succeeded',
          ).length
          return {
            ...n,
            run: {
              ...n.run,
              status: d.run.status,
              startedAt: d.run.startedAt,
              completedAt: d.run.completedAt,
              steps: { succeeded, total: d.steps.length },
            },
          }
        }),
      }
    } catch {
      // 轮询失败静默（下轮重试；不打扰创作）
    } finally {
      runPollBusy = false
      const dirty = runPollDirty
      runPollDirty = false
      syncRunPoll()
      if (dirty) scheduleRunRefresh()
    }
  }
  // doc 变更（含轮询自身回写）→ 同步轮询开关
  watch(nodes, syncRunPoll)

  // ===== socket 房间：创作画布按项目房接收本项目的 run 事件，再按画布内节点过滤 =====
  const socket = getSocket()
  let joinedRunProject: number | null = null

  function joinRunProjectRoom(id: number): void {
    if (joinedRunProject === id) return
    if (joinedRunProject != null)
      socket.emit('leave', `project:${joinedRunProject}`)
    socket.emit('join', `project:${id}`)
    joinedRunProject = id
  }
  function leaveRunProjectRoom(): void {
    if (joinedRunProject != null) {
      socket.emit('leave', `project:${joinedRunProject}`)
      joinedRunProject = null
    }
  }
  watch(
    activeProjectId,
    (id) => {
      if (id) joinRunProjectRoom(id)
      else leaveRunProjectRoom()
    },
    { immediate: true },
  )

  function onRunEvent(p: { runId: number }): void {
    if (!hasLiveRun(p.runId)) return
    scheduleRunRefresh()
  }
  function onTaskEvent(p: StudioEventMap['task.updated']): void {
    if (p.runId == null || !hasLiveRun(p.runId)) return
    scheduleRunRefresh()
  }
  function mountRunEvents(): void {
    disposed = false
    studioOn('run.started', onRunEvent)
    studioOn('run.step', onRunEvent)
    studioOn('run.gate', onRunEvent)
    studioOn('run.completed', onRunEvent)
    studioOn('run.failed', onRunEvent)
    studioOn('task.updated', onTaskEvent)
  }

  // ===== 联动①：送去运行（产物 → 既有模板运行）=====
  const showRun = ref(false)
  const runAssetIds = computed<number[]>(() => {
    const sel = selNode.value
    if (
      sel &&
      sel.assetId != null &&
      (sel.kind === 'asset' || sel.status === 'succeeded')
    )
      return [sel.assetId]
    const ids: number[] = []
    for (const n of nodes.value) {
      if (n.assetId == null) continue
      if (n.kind !== 'asset' && n.status !== 'succeeded') continue
      if (n.asset && n.asset.kind !== 'image' && n.asset.kind !== 'text')
        continue
      ids.push(n.assetId)
    }
    return ids
  })
  const runPrefillInput = computed<Record<string, unknown>>(() => ({
    setting_docs: runAssetIds.value,
  }))

  function openSendRun(): void {
    if (!runAssetIds.value.length) {
      toast('画布暂无可送素材（需素材节点或已生成的产物）')
      return
    }
    if (activeProjectId.value == null) return
    showRun.value = true
  }
  function onRunStarted(id: number): void {
    showRun.value = false
    const cid = canvasId.value
    if (cid == null) {
      toast(`已启动运行 #${id}`)
      return
    }
    const at = boardRef.value?.centerWorld() ?? { x: 160, y: 120 }
    void (async () => {
      try {
        await addNodesCommand(
          cid,
          [{ kind: 'run', runId: id, x: at.x, y: at.y }],
          '新建运行节点',
        )
        await loadDoc(true)
        toast(`已启动运行 #${id}，已加入运行节点（进度自动刷新）`)
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e))
      }
    })()
  }

  function disposeRunPoll(): void {
    disposed = true
    studioOff('run.started', onRunEvent)
    studioOff('run.step', onRunEvent)
    studioOff('run.gate', onRunEvent)
    studioOff('run.completed', onRunEvent)
    studioOff('run.failed', onRunEvent)
    studioOff('task.updated', onTaskEvent)
    leaveRunProjectRoom()
    if (runPollTimer != null) {
      window.clearInterval(runPollTimer)
      runPollTimer = null
    }
    if (runEventTimer != null) {
      window.clearTimeout(runEventTimer)
      runEventTimer = null
    }
    runPollDirty = false
  }

  return {
    RUN_TEXT,
    RUN_TERMINAL,
    syncRunPoll,
    pollRuns,
    showRun,
    runAssetIds,
    runPrefillInput,
    openSendRun,
    onRunStarted,
    mountRunEvents,
    disposeRunPoll,
  }
}

export type CanvasRuns = ReturnType<typeof useCanvasRuns>
