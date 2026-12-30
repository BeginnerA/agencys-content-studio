/**
 * 对话工作区状态机：详情加载、SSE 实时事件与断线重连、轮询兜底、发送/回答/取消与附件上传。
 * 一个详情页实例持有一份实例状态；离开页面时 leave() 关闭流与定时器。
 */
import { reactive } from 'vue'
import { ApiError } from '../../lib/api/core'
import { workspaceApi } from '../../lib/api/workspace'
import { creationChatApi, newRequestKey } from '../../lib/api'
import type { WorkspaceDetail } from '../../lib/types'

export interface WorkspaceAttachmentItem {
  assetId?: number
  name: string
  kind?: string
  thumbUrl?: string | null
  uploading?: boolean
  error?: string
}

function errText(e: unknown): string {
  if (e instanceof ApiError) return e.message
  return e instanceof Error ? e.message : String(e)
}

export function useWorkspace() {
  const state = reactive({
    detail: null as WorkspaceDetail | null,
    loading: false,
    error: '',
    sending: false,
    /** 被拒绝的那句话其实已被服务端记进本轮补充账：输入框据此清空，避免用户重复发同一条补充 */
    noteRecorded: false,
    resumingTurnId: null as number | null,
    attachments: [] as WorkspaceAttachmentItem[],
    liveText: {} as Record<number, string>,
    connected: false,
    selectedVersionId: null as number | null,
  })
  let sessionId = 0
  let lastSeq = 0
  let source: EventSource | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let refreshTimer: ReturnType<typeof setTimeout> | null = null
  let epoch = 0
  let closed = false
  let lastCurrentVersionId: number | null = null

  function maxSeqOf(d: WorkspaceDetail | null): number {
    let max = 0
    for (const t of d?.turns ?? []) {
      for (const ev of t.events) if (ev.seq > max) max = ev.seq
    }
    return max
  }

  function hasRunningTurn(d: WorkspaceDetail | null): boolean {
    return (
      !!d &&
      d.turns.some((t) => t.status === 'queued' || t.status === 'running')
    )
  }

  function stopPolling(): void {
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
  }

  function schedulePolling(): void {
    stopPolling()
    if (state.detail?.runtimeVersion === 2 && hasRunningTurn(state.detail)) {
      pollTimer = setInterval(() => {
        void load(sessionId, true)
      }, 5000)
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
    if (closed || !sessionId || typeof EventSource === 'undefined') return
    closeStream()
    const es = new EventSource(workspaceApi.eventsUrl(sessionId, lastSeq))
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
      if (closed) return
      reconnectTimer = setTimeout(() => {
        if (!closed && token === epoch) connectStream(token)
      }, 1500)
    }
  }

  function ensureStream(): void {
    if (source || closed || !sessionId) return
    connectStream(epoch)
  }

  function scheduleRefresh(): void {
    if (refreshTimer) return
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      void load(sessionId, true)
    }, 250)
  }

  function applyLiveEvent(item: Record<string, unknown>): void {
    if (item.transient === true && item.type === 'turn_delta') {
      const turnId = Number(item.turnId)
      const delta = typeof item.delta === 'string' ? item.delta : ''
      if (turnId > 0 && delta)
        state.liveText[turnId] = (state.liveText[turnId] ?? '') + delta
      return
    }
    const seq = Number(item.seq ?? 0)
    const turnId = Number(item.turnId ?? 0)
    const type = typeof item.type === 'string' ? item.type : ''
    if (!seq || !type || seq <= lastSeq) return
    lastSeq = seq
    const turn = state.detail?.turns.find((t) => t.id === turnId)
    if (turn && !turn.events.some((ev) => ev.seq === seq)) {
      turn.events.push({
        seq,
        type,
        payload: (item.payload ?? {}) as Record<string, unknown>,
        createdAt: Date.now(),
      })
    }
    if (
      !turn ||
      type === 'turn_started' ||
      type === 'narration' ||
      type === 'ask_user' ||
      type === 'changes_proposed' ||
      type === 'gate_waiting' ||
      type === 'user_answer' ||
      type === 'version_created' ||
      type === 'error' ||
      type === 'turn_finished'
    ) {
      // 叙述全文已随事件落库，清掉本轮流式缓冲，避免时间线同时渲染缓冲与持久化全文
      if (type === 'narration' && turnId > 0) state.liveText[turnId] = ''
      scheduleRefresh()
    }
  }

  async function load(id: number, silent = false): Promise<void> {
    if (!id) return
    if (sessionId !== id) {
      sessionId = id
      lastSeq = 0
      closeStream()
      state.liveText = {}
      state.selectedVersionId = null
    }
    const token = epoch
    if (!silent) state.loading = true
    try {
      const d = await workspaceApi.detail(id)
      if (token !== epoch || closed) return
      state.detail = d
      state.error = ''
      // 非工作区运行时的会话，服务端只回身份桩（没有 versions / turns）：取数到此为止，
      // 后续版本选中与流订阅都按桩形走会读到 undefined。页面按 runtimeVersion 显示去向提示。
      if (d.runtimeVersion !== 2) return
      if (
        state.selectedVersionId === null ||
        !d.versions.some((v) => v.id === state.selectedVersionId) ||
        (lastCurrentVersionId !== null &&
          state.selectedVersionId === lastCurrentVersionId &&
          d.currentVersionId !== null &&
          d.currentVersionId !== lastCurrentVersionId)
      ) {
        state.selectedVersionId =
          d.currentVersionId ?? d.versions[d.versions.length - 1]?.id ?? null
      }
      lastCurrentVersionId = d.currentVersionId
      const seq = maxSeqOf(d)
      if (seq > lastSeq) lastSeq = seq
      for (const t of d.turns) {
        if (t.status !== 'queued' && t.status !== 'running')
          delete state.liveText[t.id]
      }
      if (d.runtimeVersion === 2) {
        ensureStream()
        schedulePolling()
      }
    } catch (e) {
      if (!silent) state.error = errText(e)
    } finally {
      if (!silent && token === epoch) state.loading = false
    }
  }

  async function send(content: string): Promise<boolean> {
    const text = content.trim()
    if (!sessionId || !text || state.sending || state.resumingTurnId !== null)
      return false
    if (state.attachments.some((a) => a.uploading)) {
      state.error = '参考素材还在上传，请稍候'
      return false
    }
    if (state.attachments.some((a) => a.error || !a.assetId)) {
      state.error = '有参考素材上传失败，请移除后再发送'
      return false
    }
    const ids = state.attachments
      .filter((a) => a.assetId && !a.error)
      .map((a) => a.assetId!)
    state.sending = true
    state.error = ''
    state.noteRecorded = false
    try {
      const res = await workspaceApi.startTurn(sessionId, {
        content: text,
        requestKey: newRequestKey('turn'),
        ...(ids.length ? { attachmentIds: ids } : {}),
      })
      state.attachments = []
      delete state.liveText[res.turnId]
      await load(sessionId, true)
      return true
    } catch (e) {
      state.error = errText(e)
      state.noteRecorded =
        e instanceof ApiError && e.extra['noteRecorded'] === true
      return false
    } finally {
      state.sending = false
    }
  }

  async function resume(turnId: number): Promise<boolean> {
    if (!sessionId || state.sending || state.resumingTurnId !== null || !turnId)
      return false
    state.error = ''
    state.resumingTurnId = turnId
    try {
      await workspaceApi.resume(sessionId, turnId)
      delete state.liveText[turnId]
      await load(sessionId, true)
      return true
    } catch (e) {
      state.error = errText(e)
      return false
    } finally {
      state.resumingTurnId = null
    }
  }

  async function answer(
    turnId: number,
    callId: string,
    payload: {
      answer?: string
      approved?: boolean
      note?: string
      textOverride?: string
    },
  ): Promise<boolean> {
    if (!sessionId) return false
    state.error = ''
    try {
      await workspaceApi.answer(sessionId, turnId, { callId, ...payload })
      await load(sessionId, true)
      return true
    } catch (e) {
      state.error = errText(e)
      return false
    }
  }

  async function cancel(turnId: number): Promise<void> {
    if (!sessionId) return
    try {
      await workspaceApi.cancel(sessionId, turnId)
      await load(sessionId, true)
    } catch (e) {
      state.error = errText(e)
    }
  }

  async function addFile(file: File): Promise<void> {
    if (!sessionId) return
    const item: WorkspaceAttachmentItem = {
      name: file.name,
      uploading: true,
      thumbUrl: null,
    }
    state.attachments.push(item)
    try {
      const res = await creationChatApi.uploadAttachment(sessionId, file)
      item.assetId = res.assetId
      item.kind = res.kind
      item.name = res.name ?? file.name
      item.thumbUrl = res.thumbUrl
      item.uploading = false
    } catch (e) {
      item.uploading = false
      item.error = errText(e)
    }
  }

  function removeAttachment(index: number): void {
    state.attachments.splice(index, 1)
  }

  function selectVersion(id: number): void {
    state.selectedVersionId = id
  }

  function leave(): void {
    closed = true
    epoch += 1
    closeStream()
    stopPolling()
    if (refreshTimer) {
      clearTimeout(refreshTimer)
      refreshTimer = null
    }
  }

  return {
    state,
    load,
    send,
    resume,
    answer,
    cancel,
    addFile,
    removeAttachment,
    selectVersion,
    leave,
  }
}
