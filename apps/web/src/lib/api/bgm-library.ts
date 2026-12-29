/**
 * 本地曲库（音乐库页）API。
 * 曲目一律按文件名寻址，走查询参数：曲库文件名带中文、空格与多个点，拼进路径段要两头编解码。
 * 试听不给 URL 加 token/签名——本地单用户服务，与资产文件流同一信任面。
 */
import { api, ApiError, LONG_TIMEOUT_MS } from './core'
import type { ApiErrorBody } from '../types'
import type {
  BgmLibraryList,
  BgmSidecarBody,
  BgmSidecarResult,
} from '../types/bgm-library'

/** multipart 导入用原生 fetch：core 的 request() 固定发 JSON content-type，会把 boundary 顶掉 */
async function uploadTrack(
  file: File,
): Promise<{ ok: boolean; name: string; renamed: boolean; note: string }> {
  const form = new FormData()
  form.append('file', file, file.name)
  let res: Response
  try {
    res = await fetch('/api/v1/bgm-library/tracks', {
      method: 'POST',
      body: form,
    })
  } catch {
    throw new ApiError(0, 'network', '无法连接服务（127.0.0.1:3001）')
  }
  if (!res.ok) {
    let code = 'http_' + res.status
    let message = `HTTP ${res.status}`
    try {
      const data = (await res.json()) as ApiErrorBody
      if (data?.error?.message) {
        code = data.error.code
        message = data.error.message
      }
    } catch {
      // 非 JSON 错误体，保留默认
    }
    throw new ApiError(res.status, code, message)
  }
  return (await res.json()) as {
    ok: boolean
    name: string
    renamed: boolean
    note: string
  }
}

const trackQuery = (name: string) => `name=${encodeURIComponent(name)}`

export const bgmLibraryApi = {
  /** 目录真源 + 曲目清单 + 缺口统计（服务端逐支跑 ffprobe，整库首轮偏慢，给长超时） */
  list: () => api.get<BgmLibraryList>('/api/v1/bgm-library', LONG_TIMEOUT_MS),
  /** 设定曲库目录；空串 = 清掉设置项、退回环境变量 */
  setDir: (dir: string) =>
    api.put<{
      ok: boolean
      dir: string | null
      source: string
      created: boolean
      note: string
    }>('/api/v1/bgm-library/dir', { dir }, LONG_TIMEOUT_MS),
  importTrack: uploadTrack,
  saveSidecar: (name: string, body: BgmSidecarBody) =>
    api.put<BgmSidecarResult>(
      `/api/v1/bgm-library/tracks?${trackQuery(name)}`,
      body,
    ),
  remove: (name: string) =>
    api.del<{
      ok: boolean
      name: string
      sidecarDeleted: boolean
      note: string
    }>(`/api/v1/bgm-library/tracks?${trackQuery(name)}`),
  /** 试听地址（服务端支持 Range，拖动进度条不整首重下）；ts 用于改文件后绕开浏览器缓存 */
  fileUrl: (name: string, ts?: number) =>
    `/api/v1/bgm-library/tracks/file?${trackQuery(name)}${ts ? `&t=${ts}` : ''}`,
}
