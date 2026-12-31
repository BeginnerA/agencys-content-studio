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

/**
 * multipart 上传通道：api.post 会把请求体按 JSON 序列化，模型正文要原样送到服务端，
 * 所以这里自带一份 fetch + 错误解析（错误体形状与 core.request 一致，仍抛 ApiError）。
 */
async function postForm<T>(path: string, form: FormData): Promise<T> {
  const res = await fetch(path, { method: 'POST', body: form })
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
  return (await res.json()) as T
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
  uploadModels: (projectId: number, files: File[]) => {
    const form = new FormData()
    for (const f of files) form.append('files', f, f.name)
    return postForm<{ items: Stage3dModelAsset[] }>(
      `/api/v1/projects/${projectId}/stage3d-models`,
      form,
    )
  },
  /**
   * 导入一个 Mixamo 骨架 FBX 角色（服务端只验扩展名与文件头，骨架由前端加载器判定）。
   * heightM 是用户选定身高，detectedM 是正文按厘米换算的原始身高，bones 是骨架骨骼数；
   * 三者落进资产 params，放置时按 heightM/detectedM 等比例缩放。
   */
  importCharacter: (
    projectId: number,
    input: {
      file: File
      name: string
      heightM: number | null
      detectedM: number | null
      bones: number | null
    },
  ) => {
    const form = new FormData()
    form.append('file', input.file, input.file.name)
    form.append('name', input.name)
    if (input.heightM !== null) form.append('heightM', String(input.heightM))
    if (input.detectedM !== null)
      form.append('detectedM', String(input.detectedM))
    if (input.bones !== null) form.append('bones', String(input.bones))
    return postForm<{ asset: Stage3dModelAsset }>(
      `/api/v1/projects/${projectId}/stage3d-characters`,
      form,
    )
  },
}
