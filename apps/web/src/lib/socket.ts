import { io, type Socket } from 'socket.io-client'

/** /studio 命名空间单例（lazy 连接） */
let socket: Socket | null = null
export function getSocket(): Socket {
  if (!socket)
    socket = io('/studio', { autoConnect: true, transports: ['websocket'] })
  return socket
}

/** 与 server services/events.ts 的 StudioEvent 逐字段对齐（camelCase；server 单通道 'studio.event'） */
export interface StudioEventMap {
  'run.started': { runId: number; projectId: number; stepCount: number }
  'run.step': {
    runId: number
    step: { id: number; key: string; action: string; status: string }
  }
  'step.log': { runId: number; stepId: number; seq: number; chunk: string }
  'run.gate': { runId: number; stepKey: string; message: string }
  'run.completed': { runId: number }
  'run.failed': { runId: number; stepKey: string; error: string }
  'task.updated': {
    runId: number | null
    taskId: number
    status: string
    error?: string
  }
  'batch.updated': {
    runId: number | null
    batchId: number
    projectId: number
    status: string
    finished: number
    total: number
  }
  'canvas.changed': { canvasId: number; projectId: number; nodeId?: number }
  /** 素材参考图批量生成（无 run；投递 project:{id} room） */
  'entity.ref_gen': {
    projectId: number
    taskId: number
    entityId: number
    status: string
    error?: string
  }
  /** 编排链推进面（与 server services/events.ts 同名分支逐字段对齐；消费方：views/canvas/use-canvas-realtime.ts 全景概览订阅四枚并成对退订） */
  'workflow.segment_done': {
    workflowId: number
    projectId: number
    runId: number
    seq: number
  }
  'workflow.advanced': {
    workflowId: number
    projectId: number
    fromRunId: number
    toRunId: number
    seq: number
  }
  'workflow.blocked': {
    workflowId: number
    projectId: number
    runId: number | null
    reason: 'failed' | 'budget' | 'input'
  }
  'workflow.completed': { workflowId: number; projectId: number }
  /** 排产触发/失败（schedule.failed 携带域码与定位文案供排产页直读） */
  'schedule.triggered': {
    runId: number | null
    scheduleId: number
    projectId: number
    batchId: number
  }
  'schedule.failed': {
    runId: number | null
    scheduleId: number
    projectId: number
    name: string
    code: string
    message: string
  }
  /** 修复状态跃迁（状态机任一步）：按 runId 投递 run 房间；客户端以 REST 重拉修复记录对账 */
  'repair.updated': {
    runId: number
    repairId: string
    episodeIdx: number
    status: string
  }
  /** 自愈决策留痕（dispatch/retry/result/skip/stop）：事务提交后发；客户端重拉 run 详情对账 */
  'autoheal.updated': {
    runId: number
    projectId: number
    decision: string
    reason: string
  }
}

export type StudioEventName = keyof StudioEventMap
type Handler<K extends StudioEventName> = (payload: StudioEventMap[K]) => void

// ---- 按 type 分发表（修复断链：此前前端 s.on('run.step')，server 只发 'studio.event' 单通道）----
const byType = new Map<StudioEventName, Set<(payload: unknown) => void>>()

function subscribe<K extends StudioEventName>(
  event: K,
  handler: Handler<K>,
): void {
  if (!byType.has(event)) byType.set(event, new Set())
  byType.get(event)!.add(handler as (payload: unknown) => void)
}
function unsubscribe<K extends StudioEventName>(
  event: K,
  handler: Handler<K>,
): void {
  byType.get(event)?.delete(handler as (payload: unknown) => void)
}

let wired = false
function wire(): void {
  if (wired) return
  wired = true
  // 单次接线：整事件（含 type）直接分发给同 type 的订阅者（handler 内以 camelCase 字段取用）
  getSocket().on('studio.event', (e: { type?: string }) => {
    const set = e?.type ? byType.get(e.type as StudioEventName) : undefined
    if (!set) return
    for (const h of set) {
      try {
        h(e)
      } catch (err) {
        console.warn(`studio event handler 异常（${e.type}）`, err)
      }
    }
  })
}

/** 全局订阅/退订（无需 room 语义；TaskPanel 等「已由父级 join」场景用） */
export function studioOn<K extends StudioEventName>(
  event: K,
  handler: Handler<K>,
): void {
  wire()
  subscribe(event, handler)
}
export function studioOff<K extends StudioEventName>(
  event: K,
  handler: Handler<K>,
): void {
  unsubscribe(event, handler)
}

/**
 * 订阅某 run 的实时事件：join run:{id} 与 project:{pid} room。
 *
 * 退订不会自动发生（socket 是模块级单例，Vue 生命周期管不到它）——调用方卸载时必须调
 * `dispose()`：它成对注销本实例经 `on()` 注册的全部 handler 并 leave 房间，幂等可重复调用。
 * 漏调的后果是旧闭包留在 byType 分发表里：下次同类事件到达时重复发请求、并持续持有已卸载页面的状态。
 */
export function useStudio(runId: number, projectId?: number) {
  const s = getSocket()
  wire()

  /** 本实例注册的订阅（dispose 按登记顺序逐条注销，不依赖调用方记住闭包） */
  const bindings: Array<{
    event: StudioEventName
    handler: (payload: never) => void
  }> = []

  function join() {
    s.emit('join', `run:${runId}`)
    if (projectId) s.emit('join', `project:${projectId}`)
  }
  function leave() {
    s.emit('leave', `run:${runId}`)
    if (projectId) s.emit('leave', `project:${projectId}`)
  }

  function on<K extends StudioEventName>(event: K, handler: Handler<K>) {
    subscribe(event, handler)
    bindings.push({ event, handler: handler as (payload: never) => void })
  }
  function off<K extends StudioEventName>(event: K, handler: Handler<K>) {
    unsubscribe(event, handler)
    const i = bindings.findIndex(
      (b) => b.event === event && b.handler === (handler as never),
    )
    if (i >= 0) bindings.splice(i, 1)
  }

  /** 卸载 disposer：注销本实例全部订阅 + leave 房间（清副本，重复调用不重复注销） */
  function dispose() {
    const snapshot = bindings.splice(0, bindings.length)
    for (const b of snapshot)
      unsubscribe(b.event, b.handler as Handler<StudioEventName>)
    leave()
  }

  return { join, leave, on, off, dispose }
}
