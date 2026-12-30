/**
 * 项目钉住读取：风格预设多选（settings.style_preset_ids / 旧单值）与全局画幅（settings.video.aspect_ratio）。
 * 写侧校验在 project-settings.ts；这里只读，缺行 / 坏 JSON / 非法值宽容降级为未设置。
 */
import { isAspectRatio } from '../aspect-ratios'
import { projectSettingsBlock, readProjectSettings } from '../project-settings'
import { stylePresetIdsFrom } from '../style-preset'
import type { CanvasPinned } from './spec'

/** 已解析的项目设置 → 钉住（缺组 / 非对象 / 非法画幅 → 空风格列表 + 无画幅） */
export function projectPinnedOf(settings: Record<string, unknown>): CanvasPinned {
  const ratioRaw = projectSettingsBlock(settings, 'video')['aspect_ratio']
  const ratio = typeof ratioRaw === 'string' && isAspectRatio(ratioRaw.trim()) ? ratioRaw.trim() : null
  return { stylePresetIds: stylePresetIdsFrom(settings), aspectRatio: ratio }
}

/** 按项目读取钉住（项目不存在或设置列损坏 → 空钉住） */
export async function loadProjectPinned(projectId: number): Promise<CanvasPinned> {
  return projectPinnedOf(await readProjectSettings(projectId))
}
