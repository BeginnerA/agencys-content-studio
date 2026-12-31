import { api } from './core'
import type { Stage3dAgentDetail } from '../types'

const BASE = '/api/v1/stage3d-scenes'

/** 导演台 Agent：对话读模型、发起 / 取消轮次与 SSE 事件流地址 */
export const stage3dAgentApi = {
  detail: (stageId: number) =>
    api.get<Stage3dAgentDetail>(`${BASE}/${stageId}/agent`),
  send: (stageId: number, body: { content: string; requestKey: string }) =>
    api.post<{ turnId: number; duplicate: boolean }>(
      `${BASE}/${stageId}/agent/turns`,
      body,
    ),
  cancel: (stageId: number, turnId: number) =>
    api.post<{ ok: boolean }>(
      `${BASE}/${stageId}/agent/turns/${turnId}/cancel`,
    ),
  eventsUrl: (stageId: number, after: number) =>
    `${BASE}/${stageId}/agent/events?after=${Math.max(0, Math.floor(after))}`,
}
