import type { Episode } from './batch'
import type { CanvasAssetLite } from './creation-canvas'

/** 资产库固定 7 类与顺序（与后端归一读模型同值） */
export type AssetLibraryCategoryKey =
  'character' | 'scene' | 'prop' | 'text' | 'image' | 'video' | 'audio'

export interface AssetLibraryCategoryCount {
  key: AssetLibraryCategoryKey
  label: string
  count: number
}

export interface AssetLibraryEpisodeRef {
  episodeId: number
  number: number
  title: string | null
}

export interface AssetLibraryEpisodeCount extends AssetLibraryEpisodeRef {
  count: number
}

export interface AssetLibraryItem {
  kind: 'entity' | 'asset'
  id: number
  category: AssetLibraryCategoryKey
  name: string
  summary: string | null
  aliases: string[]
  asset: CanvasAssetLite | null
  variantCount: number | null
  episodes: AssetLibraryEpisodeRef[]
  updatedAt: number
}

export interface AssetLibraryResult {
  categories: AssetLibraryCategoryCount[]
  episodes: AssetLibraryEpisodeCount[]
  items: AssetLibraryItem[]
  total: number
  page: number
  pageSize: number
}

export interface AssetLibraryExportResult {
  asset: {
    id: number
    name: string
    size: number | null
  }
  stats: {
    packed: number
    skipped: number
  }
}

/** 项目集列表行（在集基础字段上附带按节点引用推导的节点数） */
export interface ProjectEpisodeRow extends Episode {
  nodeCount: number
}
