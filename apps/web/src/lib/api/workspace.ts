import { api, type Items } from './core'
import type { WorkspaceDetail, WorkspaceListItem } from '../types'

const BASE = '/api/v1/creation-workspaces'

/** 对话工作区：准备会话、发起/回答/取消轮次、详情与列表、事件流地址 */
export const workspaceApi = {
  /** 准备会话（建项目与会话，按 requestKey 幂等），不发起轮次 */
  prepare: (content: string, requestKey: string) =>
    api.post<{ sessionId: number; projectId: number }>(BASE, {
      content,
      requestKey,
    }),
  list: (query = '') =>
    api.get<Items<WorkspaceListItem> & { total: number }>(`${BASE}${query}`),
  detail: (id: number) => api.get<WorkspaceDetail>(`${BASE}/${id}`),
  eventsUrl: (id: number, after: number) =>
    `${BASE}/${id}/events?after=${Math.max(0, Math.floor(after))}`,
  startTurn: (
    id: number,
    body: { content: string; requestKey: string; attachmentIds?: number[] },
  ) =>
    api.post<{ turnId: number; duplicate: boolean }>(
      `${BASE}/${id}/turns`,
      body,
    ),
  answer: (
    id: number,
    turnId: number,
    body: { callId: string; answer?: string; approved?: boolean },
  ) => api.post<{ ok: boolean }>(`${BASE}/${id}/turns/${turnId}/answer`, body),
  cancel: (id: number, turnId: number) =>
    api.post<{ ok: boolean }>(`${BASE}/${id}/turns/${turnId}/cancel`),
}
