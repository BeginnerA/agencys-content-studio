import type { Project, RecentRun } from '../../lib/types'

/** 项目卡封面地址（无封面返回 null，由视图回落令牌占位） */
export function projectCoverUrl(p: Project): string | null {
  const id = p.coverAssetId
  return id ? `/api/v1/assets/${id}/thumb?v=2` : null
}

export function latestRunOf(p: Project): RecentRun | null {
  return p.recentRuns?.[0] ?? null
}

/** 最新运行已完成步骤占比（无步骤总数时按 0 处理，不伪造进度） */
export function stepPercent(r: RecentRun): number {
  if (!r.stepTotal) return 0
  return Math.min(100, Math.round(((r.stepDone ?? 0) / r.stepTotal) * 100))
}

/** 卡片标签只露前两枚，多出的折成 +N，避免长标签把卡片行挤爆 */
export function tagSummaryOf(p: Project): { shown: string[]; more: number } {
  const tags = p.tags ?? []
  return { shown: tags.slice(0, 2), more: Math.max(0, tags.length - 2) }
}
