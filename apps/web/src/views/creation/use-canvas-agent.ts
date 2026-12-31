/**
 * 画布创作 Agent 面板状态机：读模型加载、SSE 实时订阅与断线重连、发送 / 取消与流式叙述增量。
 * 以画布为作用域（切换画布即重建状态）；面板离开时 dispose() 关闭流与定时器。
 */
import { reactive, watch, type Ref } from 'vue'
import { ApiError } from '../../lib/api/core'
import { canvasAgentApi, newRequestKey } from '../../lib/api'
import type {
  CanvasAgentDetail,
  CanvasAgentEvent,
  CanvasAgentTurn,
} from '../../lib/types'

function errText(e: unknown): string {
  if (e instanceof ApiError) return e.message
  return e instanceof Error ? e.message : String(e)
}

function isActiveTurn(turn: CanvasAgentTurn): boolean {
  return (
    turn.status === 'queued' ||
    turn.status === 'running' ||
    turn.status === 'awaiting_confirmation'
  )
}

export function useCanvasAgent(canvasId: Ref<number | null>) {
  const state = reactive({
    detail: null as CanvasAgentDetail | null,
    loading: false,
    error: '',
    sending: false,
    connected: false,
    liveText: {} as Record<number, string>,
  })
  let currentCanvas = 0
  let lastSeq = 0
  let source: EventSource | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let refreshTimer: ReturnType<typeof setTimeout> | null = null
  let epoch = 0
  let disposed = false

  function maxSeqOf(d: CanvasAgentDetail | null): number {
    let max = d?.maxSeq ?? 0
    for (const t of d?.turns ?? []) {
      for (const ev of t.events) if (ev.seq > max) max = ev.seq
    }
    return max
  }

  function hasActiveTurn(d: CanvasAgentDetail | null): boolean {
    return !!d && d.turns.some(isActiveTurn)
  }

  function stopPolling(): void {
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
  }

  function schedulePolling(): void {
    stopPolling()
    if (hasActiveTurn(state.detail)) {
      pollTimer = setInterval(() => {
        if (!disposed && currentCanvas) void load(true)
      }, 4000)
    }
  }

  function closeStream(): void {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    if (source) {
      source.close()
      source = null
    }
    state.connected = false
  }

  function connectStream(token: number): void {
    if (disposed || !currentCanvas || typeof EventSource === 'undefined') return
    closeStream()
    const es = new EventSource(canvasAgentApi.eventsUrl(currentCanvas, lastSeq))
    source = es
    es.onopen = () => {
      if (token === epoch) state.connected = true
    }
    es.onmessage = (msg) => {
      if (token !== epoch) return
      try {
        applyLiveEvent(
          JSON.parse(msg.data as string) as Record<string, unknown>,
        )
      } catch {
        /* 忽略畸形帧 */
      }
    }
    es.onerror = () => {
      if (token !== epoch) return
      state.connected = false
      es.close()
      if (source === es) source = null
      if (disposed) return
      reconnectTimer = setTimeout(() => {
        if (!disposed && token === epoch) connectStream(token)
      }, 1500)
    }
  }

  function ensureStream(): void {
    if (source || disposed || !currentCanvas) return
    connectStream(epoch)
  }

  function scheduleRefresh(): void {
    if (refreshTimer) return
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      if (!disposed && currentCanvas) void load(true)
    }, 250)
  }

  function applyLiveEvent(item: Record<string, unknown>): void {
    const turnId = Number(item.turnId)
    if (item.transient === true && item.type === 'turn_delta') {
      const delta = typeof item.delta === 'string' ? item.delta : ''
      if (turnId > 0 && delta)
        state.liveText[turnId] = (state.liveText[turnId] ?? '') + delta
      return
    }
    const seq = Number(item.seq)
    if (!Number.isFinite(seq) || seq <= 0) return
    if (seq > lastSeq) lastSeq = seq
    const detail = state.detail
    if (!detail) {
      scheduleRefresh()
      return
    }
    const turn = detail.turns.find((t) => t.id === turnId)
    if (!turn) {
      scheduleRefresh()
      return
    }
    const payload =
      item.payload &&
      typeof item.payload === 'object' &&
      !Array.isArray(item.payload)
        ? (item.payload as Record<string, unknown>)
        : {}
    const event: CanvasAgentEvent = {
      seq,
      type: String(item.type ?? ''),
      payload,
      createdAt: Date.now(),
    }
    if (!turn.events.some((e) => e.seq === seq)) turn.events.push(event)
    if (event.type === 'turn_started') turn.status = 'running'
    if (event.type === 'confirmation_requested') {
      turn.status = 'awaiting_confirmation'
    }
    if (event.type === 'confirmation_resolved') turn.status = 'running'
    if (event.type === 'narration') delete state.liveText[turnId]
    if (event.type === 'turn_finished') {
      const next =
        typeof payload['status'] === 'string' ? payload['status'] : ''
      if (next) turn.status = next
      if (typeof payload['error'] === 'string') turn.error = payload['error']
      delete state.liveText[turnId]
      scheduleRefresh()
    }
  }

  async function load(silent = false): Promise<void> {
    const id = currentCanvas
    if (!id) return
    const token = epoch
    if (!silent) state.loading = true
    try {
      const d = await canvasAgentApi.detail(id)
      if (token !== epoch || disposed) return
      state.detail = d
      state.error = ''
      const seq = maxSeqOf(d)
      if (seq > lastSeq) lastSeq = seq
      ensureStream()
      schedulePolling()
    } catch (e) {
      if (!silent && token === epoch && !disposed) state.error = errText(e)
    } finally {
      if (!silent && token === epoch) state.loading = false
    }
  }

  function reset(): void {
    epoch += 1
    closeStream()
    stopPolling()
    if (refreshTimer) {
      clearTimeout(refreshTimer)
      refreshTimer = null
    }
    state.detail = null
    state.error = ''
    state.liveText = {}
    state.loading = false
    state.sending = false
    lastSeq = 0
  }

  async function send(content: string): Promise<boolean> {
    const id = currentCanvas
    const text = content.trim()
    if (!id || !text || state.sending || hasActiveTurn(state.detail))
      return false
    state.sending = true
    state.error = ''
    try {
      await canvasAgentApi.send(id, {
        content: text,
        requestKey: newRequestKey('turn'),
      })
      await load(true)
      return true
    } catch (e) {
      state.error = errText(e)
      return false
    } finally {
      state.sending = false
    }
  }

  async function cancel(): Promise<void> {
    const id = currentCanvas
    const turnId =
      state.detail?.activeTurnId ??
      state.detail?.turns.find(isActiveTurn)?.id ??
      null
    if (!id || !turnId) return
    state.error = ''
    try {
      await canvasAgentApi.cancel(id, turnId)
      await load(true)
    } catch (e) {
      state.error = errText(e)
    }
  }

  async function confirm(
    turnId: number,
    callId: string,
    approved: boolean,
  ): Promise<void> {
    const id = currentCanvas
    if (!id || !callId) return
    state.error = ''
    try {
      await canvasAgentApi.confirm(id, turnId, { callId, approved })
      await load(true)
    } catch (e) {
      state.error = errText(e)
    }
  }

  function dispose(): void {
    disposed = true
    reset()
  }

  watch(
    canvasId,
    (id, prev) => {
      if (id === prev) return
      reset()
      currentCanvas = id ?? 0
      if (currentCanvas) void load()
    },
    { immediate: true },
  )

  return { state, load, send, cancel, confirm, dispose }
}
