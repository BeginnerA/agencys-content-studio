/**
 * 导演台 Agent 面板状态机：读模型加载、SSE 实时订阅与断线重连、发送 / 取消与流式叙述增量。
 * 以舞台为作用域（切换舞台即重建状态）；工具落库（tool_finished 带 changed）经 onChanged 通知编辑器重拉舞台文档。
 */
import { reactive, watch, type Ref } from 'vue'
import { ApiError } from '../../lib/api/core'
import { newRequestKey, stage3dAgentApi } from '../../lib/api'
import type {
  Stage3dAgentDetail,
  Stage3dAgentEvent,
  Stage3dAgentTurn,
} from '../../lib/types'

function errText(e: unknown): string {
  if (e instanceof ApiError) return e.message
  return e instanceof Error ? e.message : String(e)
}

function isActiveTurn(turn: Stage3dAgentTurn): boolean {
  return turn.status === 'queued' || turn.status === 'running'
}

function changedSeqOf(events: Stage3dAgentEvent[]): number {
  let max = 0
  for (const ev of events) {
    if (
      ev.type === 'tool_finished' &&
      ev.payload['changed'] === true &&
      ev.seq > max
    )
      max = ev.seq
  }
  return max
}

function maxChangedSeqIn(detail: Stage3dAgentDetail | null): number {
  let max = 0
  for (const t of detail?.turns ?? []) {
    const seq = changedSeqOf(t.events)
    if (seq > max) max = seq
  }
  return max
}

export interface Stage3dAgentHooks {
  /** 工具成功改写了舞台文档：通知编辑器重新拉取舞台（本地有未保存修改时由编辑器自行跳过） */
  onChanged?: () => void
  /** 发送前的准备动作（编辑器在本地有未保存修改时先保存）；返回 false 则本轮不发送 */
  beforeSend?: () => Promise<boolean>
}

export function useStage3dAgent(
  stageId: Ref<number | null>,
  hooks: Stage3dAgentHooks = {},
) {
  const state = reactive({
    detail: null as Stage3dAgentDetail | null,
    loading: false,
    error: '',
    sending: false,
    connected: false,
    liveText: {} as Record<number, string>,
  })
  let currentStage = 0
  let lastSeq = 0
  let seenChangedSeq = 0
  let baselineLoaded = false
  let source: EventSource | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let refreshTimer: ReturnType<typeof setTimeout> | null = null
  let epoch = 0
  let disposed = false

  function maxSeqOf(d: Stage3dAgentDetail | null): number {
    let max = d?.maxSeq ?? 0
    for (const t of d?.turns ?? []) {
      for (const ev of t.events) if (ev.seq > max) max = ev.seq
    }
    return max
  }

  function hasActiveTurn(d: Stage3dAgentDetail | null): boolean {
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
        if (!disposed && currentStage) void load(true)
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
    if (disposed || !currentStage || typeof EventSource === 'undefined') return
    closeStream()
    const es = new EventSource(stage3dAgentApi.eventsUrl(currentStage, lastSeq))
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
    if (source || disposed || !currentStage) return
    connectStream(epoch)
  }

  function scheduleRefresh(): void {
    if (refreshTimer) return
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      if (!disposed && currentStage) void load(true)
    }, 250)
  }

  function notifyChanged(seq: number): void {
    if (seq <= seenChangedSeq) return
    seenChangedSeq = seq
    hooks.onChanged?.()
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
    const event: Stage3dAgentEvent = {
      seq,
      type: String(item.type ?? ''),
      payload,
      createdAt: Date.now(),
    }
    if (!turn.events.some((e) => e.seq === seq)) turn.events.push(event)
    if (event.type === 'tool_finished' && payload['changed'] === true)
      notifyChanged(seq)
    if (event.type === 'turn_started') turn.status = 'running'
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
    const id = currentStage
    if (!id) return
    const token = epoch
    if (!silent) state.loading = true
    try {
      const d = await stage3dAgentApi.detail(id)
      if (token !== epoch || disposed) return
      state.detail = d
      state.error = ''
      const seq = maxSeqOf(d)
      if (seq > lastSeq) lastSeq = seq
      if (!baselineLoaded) {
        seenChangedSeq = maxChangedSeqIn(d)
        baselineLoaded = true
      } else {
        notifyChanged(maxChangedSeqIn(d))
      }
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
    seenChangedSeq = 0
    baselineLoaded = false
  }

  async function send(content: string): Promise<boolean> {
    const id = currentStage
    const text = content.trim()
    if (!id || !text || state.sending || hasActiveTurn(state.detail))
      return false
    state.sending = true
    state.error = ''
    try {
      if (hooks.beforeSend) {
        let allowed = false
        try {
          allowed = await hooks.beforeSend()
        } catch {
          allowed = false
        }
        if (!allowed) {
          state.error = '舞台保存失败，本轮未发送；请先处理保存提示后重试'
          return false
        }
      }
      await stage3dAgentApi.send(id, {
        content: text,
        requestKey: newRequestKey('turn'),
      })
      baselineLoaded = true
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
    const id = currentStage
    const turnId =
      state.detail?.activeTurnId ??
      state.detail?.turns.find(isActiveTurn)?.id ??
      null
    if (!id || !turnId) return
    state.error = ''
    try {
      await stage3dAgentApi.cancel(id, turnId)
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
    stageId,
    (id, prev) => {
      if (id === prev) return
      reset()
      currentStage = id ?? 0
      if (currentStage) void load()
    },
    { immediate: true },
  )

  return { state, load, send, cancel, dispose }
}
