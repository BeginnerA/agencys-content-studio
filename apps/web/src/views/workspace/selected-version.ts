import type { WorkspaceDetail, WorkspaceVersion } from '../../lib/types'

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
