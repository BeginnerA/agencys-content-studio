// 导演台 Agent API 响应契约，与后端 /api/v1/stage3d-scenes/:sid/agent 路由对齐
export interface Stage3dAgentEvent {
  seq: number
  type: string
  payload: Record<string, unknown>
  createdAt: number
}

export interface Stage3dAgentTurn {
  id: number
  requestKey: string
  userContent: string
  status: string
  summary: string | null
  error: string | null
  createdAt: number
  startedAt: number | null
  completedAt: number | null
  events: Stage3dAgentEvent[]
}

export interface Stage3dAgentDetail {
  stage: { id: number; projectId: number; name: string }
  activeTurnId: number | null
  maxSeq: number
  turns: Stage3dAgentTurn[]
}
