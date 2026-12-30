import { api, type Items } from './core'
import type { WorkspaceDetail, WorkspaceListItem } from '../types'

const BASE = '/api/v1/creation-workspaces'

/** 对话工作区：准备会话、发起/恢复/回答/取消轮次、删除记录、详情与列表、事件流地址 */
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
  /** 删除创作记录：未立项的连同其草稿项目一并回收，已立项的只删对话与版本台账；
   *  草稿项目归属标记与本页不符时服务端 409 project_not_owned，确认后带 confirmForeign 重试 */
  remove: (id: number, confirmForeign = false) =>
    api.del<{
      ok: true
      mode: 'draft_purged' | 'session_only'
      projectId: number | null
      reason: string
      purged: Record<string, number>
    }>(`${BASE}/${id}${confirmForeign ? '?confirm_foreign=1' : ''}`),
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
  /** 从断点恢复中断的轮次（failed/cancelled 原地续跑同一条消息链） */
  resume: (id: number, turnId: number) =>
    api.post<{ turnId: number; duplicate: boolean }>(
      `${BASE}/${id}/turns/${turnId}/resume`,
      {},
    ),
  answer: (
    id: number,
    turnId: number,
    body: {
      callId: string
      answer?: string
      approved?: boolean
      note?: string
      textOverride?: string
    },
  ) => api.post<{ ok: boolean }>(`${BASE}/${id}/turns/${turnId}/answer`, body),
  cancel: (id: number, turnId: number) =>
    api.post<{ ok: boolean }>(`${BASE}/${id}/turns/${turnId}/cancel`),
}
