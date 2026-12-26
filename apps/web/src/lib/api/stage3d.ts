import { api, LONG_TIMEOUT_MS } from './core'
import { ApiError } from './core'
import type { ApiErrorBody } from '../types'
import type {
  Stage3dDoc,
  Stage3dModelAsset,
  Stage3dRenderResult,
  Stage3dStageView,
} from '../types'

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
