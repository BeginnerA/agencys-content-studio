import { api } from './core'
import type { CanvasAgentDetail } from '../types'

const BASE = '/api/v1/canvases'

/** 画布创作 Agent：对话读模型、发起 / 取消轮次与 SSE 事件流地址 */
export const canvasAgentApi = {
  detail: (canvasId: number) =>
    api.get<CanvasAgentDetail>(`${BASE}/${canvasId}/agent`),
  send: (canvasId: number, body: { content: string; requestKey: string }) =>
    api.post<{ turnId: number; duplicate: boolean }>(
      `${BASE}/${canvasId}/agent/turns`,
      body,
    ),
  cancel: (canvasId: number, turnId: number) =>
    api.post<{ ok: boolean }>(
      `${BASE}/${canvasId}/agent/turns/${turnId}/cancel`,
    ),
  confirm: (
    canvasId: number,
    turnId: number,
    body: { callId: string; approved: boolean },
  ) =>
    api.post<{ ok: boolean; approved: boolean }>(
      `${BASE}/${canvasId}/agent/turns/${turnId}/confirm`,
      body,
    ),
  eventsUrl: (canvasId: number, after: number) =>
    `${BASE}/${canvasId}/agent/events?after=${Math.max(0, Math.floor(after))}`,
}
