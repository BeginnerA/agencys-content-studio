import type { Asset, WorkspaceDetail, WorkspaceVersion } from '../../lib/types'

/** 当前查看的版本：显式选中 → 当前版本 → 最新版本；没有版本返回 null */
export function pickSelectedVersion(
  detail: WorkspaceDetail | null,
  selectedVersionId: number | null,
): WorkspaceVersion | null {
  const list = detail?.versions ?? []
  if (!list.length) return null
  return (
    list.find((v) => v.id === selectedVersionId) ??
    list.find((v) => v.id === detail?.currentVersionId) ??
    list[list.length - 1]!
  )
}

/**
 * 版本的主产物资产编号：manifest 显式指定优先，其次按登记顺序取首个。
 * fallbackAssetId 只给舞台这类已取齐资产详情的调用方兜底（manifest 漏记编号时仍能定位文件）。
 */
export function pickPrimaryAssetId(
  version: WorkspaceVersion | null,
  fallbackAssetId?: number,
): number | null {
  const manifest = version?.manifest
  return (
    manifest?.primary_asset_id ??
    version?.assetIds[0] ??
    manifest?.assets?.[0]?.id ??
    fallbackAssetId ??
    null
  )
}

/**
 * 主产物形态（text / image / video / audio …），供徽章文案与输入引导共用。
 * 取不到资产形态时按分镜序列判定为图片：早期版本的 manifest 只落了分镜，没落资产编号。
 */
export function pickPrimaryKind(
  version: WorkspaceVersion | null,
  assets: Asset[],
): string {
  const id = pickPrimaryAssetId(version, assets[0]?.id)
  const kind = assets.find((a) => a.id === id)?.kind
  if (kind) return kind
  return (version?.manifest?.shots?.length ?? 0) > 0 ? 'image' : ''
}
