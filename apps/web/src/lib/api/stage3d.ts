import { api, LONG_TIMEOUT_MS } from './core'
import { ApiError } from './core'
import type { ApiErrorBody } from '../types'
import type {
  Stage3dAssetKind,
  Stage3dDoc,
  Stage3dLibraryItems,
  Stage3dLibraryStatus,
  Stage3dModelAsset,
  Stage3dRenderResult,
  Stage3dStageView,
} from '../types'

/** 素材正文的唯一取文件路径：fbx 装载层与封面标签都拼这里，端点改形只动一处 */
export function stage3dLibraryAssetUrl(
  id: string,
  field: 'model' | 'cover',
): string {
  return `/api/v1/stage3d-library/asset?id=${encodeURIComponent(id)}&field=${field}`
}

export const stage3dLibraryApi = {
  status: () => api.get<Stage3dLibraryStatus>('/api/v1/stage3d-library'),
  items: (query: {
    kind: Stage3dAssetKind
    group?: string
    q?: string
    limit?: number
    offset?: number
  }) => {
    const params = new URLSearchParams({ kind: query.kind })
    if (query.group) params.set('group', query.group)
    if (query.q) params.set('q', query.q)
    if (query.limit != null) params.set('limit', String(query.limit))
    if (query.offset != null) params.set('offset', String(query.offset))
    return api.get<Stage3dLibraryItems>(
      `/api/v1/stage3d-library/items?${params.toString()}`,
    )
  },
}

export const stage3dApi = {
  list: (projectId: number) =>
    api.get<{ items: Stage3dStageView[] }>(
      `/api/v1/projects/${projectId}/stage3d-scenes`,
    ),
  create: (projectId: number, name: string, doc?: Stage3dDoc) =>
    api.post<{ stage: Stage3dStageView }>(
      `/api/v1/projects/${projectId}/stage3d-scenes`,
      doc ? { name, doc } : { name },
    ),
  get: (sid: number) =>
    api.get<{ stage: Stage3dStageView }>(`/api/v1/stage3d-scenes/${sid}`),
  update: (sid: number, patch: { name?: string; doc?: Stage3dDoc }) =>
    api.patch<{ stage: Stage3dStageView }>(
      `/api/v1/stage3d-scenes/${sid}`,
      patch,
    ),
  remove: (sid: number) =>
    api.del<{ ok: boolean }>(`/api/v1/stage3d-scenes/${sid}`),
  render: (
    sid: number,
    body: {
      cameraId: string
      dataUrl: string
      name?: string
      width?: number
      height?: number
    },
  ) =>
    api.post<Stage3dRenderResult>(
      `/api/v1/stage3d-scenes/${sid}/renders`,
      body,
      LONG_TIMEOUT_MS,
    ),
  models: (projectId: number) =>
    api.get<{ items: Stage3dModelAsset[] }>(
      `/api/v1/projects/${projectId}/stage3d-models`,
    ),
  uploadModels: async (
    projectId: number,
    files: File[],
  ): Promise<{ items: Stage3dModelAsset[] }> => {
    const form = new FormData()
    for (const f of files) form.append('files', f, f.name)
    const res = await fetch(`/api/v1/projects/${projectId}/stage3d-models`, {
      method: 'POST',
      body: form,
    })
    if (!res.ok) {
      let code = `http_${res.status}`
      let message = `HTTP ${res.status}`
      try {
        const data = (await res.json()) as ApiErrorBody
        if (data?.error?.message) {
          code = data.error.code
          message = data.error.message
        }
      } catch {
        /* 非 JSON */
      }
      throw new ApiError(res.status, code, message)
    }
    return (await res.json()) as { items: Stage3dModelAsset[] }
  },
}
