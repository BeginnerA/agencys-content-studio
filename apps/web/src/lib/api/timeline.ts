import { api, LONG_TIMEOUT_MS } from './core'
import type {
  EditDoc,
  EditDocumentSummary,
  EditDocumentView,
  EditExchangeResult,
  EditRenderStatusView,
} from '../types'

function queryOf(params: Record<string, string | number | undefined>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') sp.set(k, String(v))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

export const timelineApi = {
  list: (projectId: number, episodeId?: number) =>
    api.get<{ items: EditDocumentSummary[] }>(
      `/api/v1/projects/${projectId}/edit-documents${queryOf({ episodeId })}`,
    ),
  create: (
    projectId: number,
    body: {
      name?: string
      episodeId?: number | null
      runId?: number | null
      fps?: number
      width?: number
      height?: number
      doc?: EditDoc
      template?: 'standard'
    },
  ) =>
    api.post<{ document: EditDocumentView }>(
      `/api/v1/projects/${projectId}/edit-documents`,
      body,
    ),
  fromRun: (
    projectId: number,
    body: { runId: number; name?: string; episodeId?: number | null },
  ) =>
    api.post<{ document: EditDocumentView }>(
      `/api/v1/projects/${projectId}/edit-documents/from-run`,
      body,
    ),
  get: (docId: number) =>
    api.get<{ document: EditDocumentView }>(`/api/v1/edit-documents/${docId}`),
  save: (docId: number, body: { doc: EditDoc; rev: number; name?: string }) =>
    api.patch<{ document: EditDocumentView }>(
      `/api/v1/edit-documents/${docId}`,
      body,
    ),
  rename: (docId: number, name: string) =>
    api.patch<{ document: EditDocumentView }>(
      `/api/v1/edit-documents/${docId}`,
      { name },
    ),
  remove: (docId: number) =>
    api.del<{ ok: boolean }>(`/api/v1/edit-documents/${docId}`),
  render: (docId: number) =>
    api.post<{ document: EditDocumentView }>(
      `/api/v1/edit-documents/${docId}/render`,
    ),
  renderStatus: (docId: number) =>
    api.get<EditRenderStatusView>(
      `/api/v1/edit-documents/${docId}/render-status`,
    ),
  exchange: (
    docId: number,
    format: 'fcpxml' | 'edl' | 'otio',
    includeMedia = true,
  ) =>
    api.post<EditExchangeResult>(
      `/api/v1/edit-documents/${docId}/edit-exchange`,
      { format, include_media: includeMedia },
      LONG_TIMEOUT_MS,
    ),
}
