import { api, LONG_TIMEOUT_MS } from './core'
import type {
  AssetLibraryExportResult,
  AssetLibraryResult,
  ProjectEpisodeRow,
} from '../types'

export interface AssetLibraryQueryInput {
  category?: string | null
  episode?: number | null
  q?: string | null
  page?: number | null
}

function libraryQueryString(query: AssetLibraryQueryInput): string {
  const params = new URLSearchParams()
  if (query.category) params.set('category', query.category)
  if (query.episode != null && query.episode > 0)
    params.set('episode', String(query.episode))
  const q = (query.q ?? '').trim()
  if (q) params.set('q', q)
  if (query.page != null && query.page > 1)
    params.set('page', String(query.page))
  const s = params.toString()
  return s ? `?${s}` : ''
}

export const assetsLibraryApi = {
  /** 聚合读模型：类别计数 / 出现集数 / 分页条目（筛选与计数同源 episode_links） */
  get: (projectId: number, query: AssetLibraryQueryInput = {}) =>
    api.get<AssetLibraryResult>(
      `/api/v1/projects/${projectId}/assets-library${libraryQueryString(query)}`,
    ),
  /** 批量导出选中条目为 archive 资产（复用服务端 zip 写出，长任务超时） */
  export: (
    projectId: number,
    items: Array<{ kind: 'entity' | 'asset'; id: number }>,
  ) =>
    api.post<AssetLibraryExportResult>(
      `/api/v1/projects/${projectId}/assets-library/export`,
      { items },
      LONG_TIMEOUT_MS,
    ),
  /** 项目全部集（含节点计数），用于按集归类选择器 */
  episodes: (projectId: number) =>
    api.get<{ episodes: ProjectEpisodeRow[] }>(
      `/api/v1/projects/${projectId}/episodes`,
    ),
}

export const episodeLinksApi = {
  /** 建立 集 ↔ 实体/资产 关联（重复幂等） */
  add: (episodeId: number, targetKind: 'entity' | 'asset', targetId: number) =>
    api.post<{ link: { id: number } }>('/api/v1/episode-links', {
      episode_id: episodeId,
      target_kind: targetKind,
      target_id: targetId,
    }),
  /** 精确解除三元组关联（不存在视作已解除） */
  remove: (
    episodeId: number,
    targetKind: 'entity' | 'asset',
    targetId: number,
  ) => {
    const params = new URLSearchParams({
      episode_id: String(episodeId),
      target_kind: targetKind,
      target_id: String(targetId),
    })
    return api.del<{ ok: boolean; removed: number }>(
      `/api/v1/episode-links?${params.toString()}`,
    )
  },
}
