/**
 * 轮次事件 SSE 流的唯一实现：对话工作区与画布创作 Agent 的 /events 端点共用。
 * 协议：先回放 seq > after 的持久化事件，再实时推送（含瞬态叙述增量）；
 * 先订阅总线再回放，中间到达的实时事件先进缓冲，回放完按 seq 去重补发，避免丢事件。
 */
import type { Context } from 'hono'
import { streamSSE } from 'hono/streaming'
import { onStudioEvent, type StudioEvent } from './events'

export interface TurnFeedEvent {
  streamId: number
  turnId: number
  seq: number
  eventType: string
  payload: Record<string, unknown>
}

export interface TurnEventFeed {
  /** 本条流的编号（会话或画布）：总线事件按它过滤 */
  streamId: number
  /** 回放起点：只回放 seq > after */
  after: number
  /** 从总线事件里认出属于本条流的事件；不属于返回 null */
  match: (e: StudioEvent) => TurnFeedEvent | null
  /** 回放：取 seq > after 的持久化事件（按 seq 升序，最多 limit 条） */
  replay: (after: number, limit: number) => Promise<TurnFeedEvent[]>
}

export function streamTurnEventFeed(c: Context, feed: TurnEventFeed): Response {
  type LiveItem = {
    seq: number
    turnId: number
    type: string
    payload?: Record<string, unknown>
    transient?: boolean
    delta?: string
  }
  return streamSSE(c, async (stream) => {
    let lastSeq = feed.after
    let replayDone = false
    let aborted = false
    // 先写一条注释帧把响应头刷给客户端，EventSource 立即进入 open 态（否则要等到首个事件或心跳）
    await stream.write(': connected\n\n').catch(() => {})
    let unsubscribe = (): void => {}
    let resolveDone: (() => void) | null = null
    const donePromise = new Promise<void>((resolve) => {
      resolveDone = resolve
    })
    const buffered: LiveItem[] = []
    const write = (item: LiveItem): void => {
      if (aborted) return
      void stream.writeSSE({ data: JSON.stringify(item) }).catch(() => {})
    }
    const finish = (): void => {
      if (aborted) return
      aborted = true
      unsubscribe()
      resolveDone?.()
    }
    unsubscribe = onStudioEvent((e) => {
      if (aborted) return
      const hit = feed.match(e)
      if (!hit) return
      if (hit.eventType === 'turn_delta') {
        const delta = typeof hit.payload.delta === 'string' ? hit.payload.delta : ''
        if (delta) write({ transient: true, seq: 0, turnId: hit.turnId, type: 'turn_delta', delta })
        return
      }
      const item: LiveItem = { seq: hit.seq, turnId: hit.turnId, type: hit.eventType, payload: hit.payload }
      if (!replayDone) {
        buffered.push(item)
        return
      }
      if (item.seq > lastSeq) {
        lastSeq = item.seq
        write(item)
      }
    })
    // 客户端断开有两条路：节点适配器取消响应流（触发 stream.onAbort）或请求信号中止；两条都收口
    stream.onAbort(finish)
    c.req.raw.signal.addEventListener('abort', finish, { once: true })
    if (c.req.raw.signal.aborted) finish()
    let replayCursor = feed.after
    while (!aborted) {
      const replay = await feed.replay(replayCursor, 1000)
      for (const ev of replay) {
        if (aborted) return
        lastSeq = Math.max(lastSeq, ev.seq)
        await stream.writeSSE({
          data: JSON.stringify({ seq: ev.seq, turnId: ev.turnId, type: ev.eventType, payload: ev.payload }),
        })
      }
      if (replay.length < 1000) break
      replayCursor = lastSeq
    }
    if (aborted) return
    replayDone = true
    for (const item of buffered.splice(0)) {
      if (aborted) return
      if (item.seq > lastSeq) {
        lastSeq = item.seq
        write(item)
      }
    }
    const heartbeat = setInterval(() => {
      if (!aborted) void stream.write(': ping\n\n').catch(() => {})
    }, 15000)
    await donePromise
    clearInterval(heartbeat)
  })
}
