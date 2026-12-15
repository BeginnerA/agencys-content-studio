/**
 * Studio 事件到 Socket.IO 房间的解析规则（组合根桥接与探针共用唯一一份）。
 *
 * 事件至少命中以下任一房间才会投递：
 *   - 带 runId（非 null）→ run:{id}
 *   - canvas.changed 且 canvasId 为正整数 → canvas:{id}；canvasId 缺失或非正整数时不产出 canvas 房间
 *   - 自带 projectId → project:{id}
 * 房间集合为空且未带 projectId 时返回 null（事件在投递前丢弃）；
 * run 事件缺 projectId 时由调用方按 runId 补查后再补 project 房间。
 */
export interface StudioRoomTarget {
  /** 事件自身可确定的房间（run / canvas） */
  rooms: string[]
  /** 事件自带的 projectId（0 表示未携带或为空） */
  projectId: number
  /** 需要按 runId 补查 projectId 的 run（无需补查时为 null） */
  lookupRunId: number | null
}

interface StudioRoomEvent {
  type: string
  runId?: number | null
  projectId?: number
  canvasId?: number
}

export function resolveStudioRooms(e: StudioRoomEvent): StudioRoomTarget | null {
  const runId = 'runId' in e && e.runId !== null && e.runId !== undefined ? e.runId : null
  const rooms: string[] = []
  if (runId !== null) rooms.push(`run:${runId}`)
  if (e.type === 'canvas.changed' && typeof e.canvasId === 'number' && Number.isInteger(e.canvasId) && e.canvasId > 0) {
    rooms.push(`canvas:${e.canvasId}`)
  }
  const projectId = 'projectId' in e && e.projectId ? e.projectId : 0
  if (!rooms.length && !projectId) return null
  return { rooms, projectId, lookupRunId: projectId ? null : runId }
}

/** 把补查到的 projectId 追加为 project 房间（0 不追加），返回最终投递房间列表 */
export function finalizeStudioRooms(target: StudioRoomTarget, projectId: number): string[] {
  if (projectId) target.rooms.push(`project:${projectId}`)
  return target.rooms
}
