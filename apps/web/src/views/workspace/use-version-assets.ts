/**
 * 当前版本产物的完整资产视图：manifest 里只存了编号/类型/名称，
 * 统一查看器与内嵌舞台都需要完整资产字段（urls/ext/fileSize 等），按编号向资产详情接口取齐并缓存。
 * 未取回前先用 manifest 字段拼最小资产占位，保证切换版本时舞台与列表不空窗。
 */
import { computed, reactive, watch, type ComputedRef } from 'vue'
import { assetApi } from '../../lib/api'
import type {
  Asset,
  WorkspaceAssetRef,
  WorkspaceVersion,
} from '../../lib/types'

function fallbackAsset(ref: WorkspaceAssetRef, projectId: number): Asset {
  const kind = ref.kind || 'file'
  return {
    id: ref.id,
    projectId,
    stepId: null,
    taskId: null,
    kind,
    purpose: ref.purpose ?? '',
    name: ref.name || `资产 #${ref.id}`,
    mime: '',
    ext: '',
    fileSize: 0,
    width: null,
    height: null,
    duration: null,
    prompt: null,
    params: null,
    tags: [],
    isFavorite: 0,
    createdAt: 0,
    updatedAt: 0,
    urls: {
      file: `/api/v1/assets/${ref.id}/file`,
      thumb:
        kind === 'image' || kind === 'video'
          ? `/api/v1/assets/${ref.id}/thumb?v=2`
          : null,
    },
  }
}

export function useVersionAssets(
  version: ComputedRef<WorkspaceVersion | null>,
  projectId: ComputedRef<number>,
): { assets: ComputedRef<Asset[]> } {
  const cache = reactive(new Map<number, Asset>())
  const inflight = new Set<number>()

  const refs = computed<WorkspaceAssetRef[]>(() => {
    const v = version.value
    if (!v) return []
    const listed = v.manifest?.assets ?? []
    if (listed.length) return listed
    return v.assetIds.map((id) => ({ id, kind: 'file', name: `资产 #${id}` }))
  })

  function fetchMissing(): void {
    for (const ref of refs.value) {
      if (cache.has(ref.id) || inflight.has(ref.id)) continue
      inflight.add(ref.id)
      void assetApi
        .detail(ref.id)
        .then((res) => {
          cache.set(ref.id, res.asset)
        })
        .catch(() => {
          /* 资产已删除或接口失败：保留 manifest 占位，舞台与查看器仍能定位到文件端点 */
        })
        .finally(() => {
          inflight.delete(ref.id)
        })
    }
  }

  watch(() => refs.value.map((r) => r.id).join(','), fetchMissing, {
    immediate: true,
  })

  const assets = computed<Asset[]>(() =>
    refs.value.map(
      (ref) => cache.get(ref.id) ?? fallbackAsset(ref, projectId.value),
    ),
  )

  return { assets }
}
