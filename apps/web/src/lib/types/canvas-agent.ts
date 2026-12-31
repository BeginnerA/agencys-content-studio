// 画布创作 Agent API 响应契约，与后端 /api/v1/canvases/:id/agent 路由对齐
export interface CanvasAgentEvent {
  seq: number
  type: string
  payload: Record<string, unknown>
  createdAt: number
}

export interface CanvasAgentTurn {
  id: number
  requestKey: string
  userContent: string
  status: string
  summary: string | null
  error: string | null
  createdAt: number
  startedAt: number | null
  completedAt: number | null
  events: CanvasAgentEvent[]
}

export interface CanvasAgentDetail {
  canvas: { id: number; projectId: number; name: string }
  activeTurnId: number | null
  maxSeq: number
  turns: CanvasAgentTurn[]
}
