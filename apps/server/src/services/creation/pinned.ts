/**
 * 项目钉住读取：风格预设多选（settings.style_preset_ids / 旧单值）与全局画幅（settings.video.aspect_ratio）。
 * 写侧校验在 project-settings.ts；这里只读，坏 JSON 或非法值宽容降级为未设置。
 */
import { eq } from 'drizzle-orm'
import { db } from '../../db'
import { projects } from '../../db/schema'
import { isAspectRatio } from '../aspect-ratios'
import { parseJsonColumn } from '../json-column'
import { stylePresetIdsOf } from '../style-preset'
import type { CanvasPinned } from './spec'

/** settings JSON 解析项目钉住（缺省/畸形 → 空风格列表 + 无画幅） */
export function parseProjectPinned(settingsJson: string | null | undefined): CanvasPinned {
  const raw = parseJsonColumn<unknown>(settingsJson ?? '', null)
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
  const videoRaw = obj?.['video']
  const video = videoRaw && typeof videoRaw === 'object' && !Array.isArray(videoRaw) ? (videoRaw as Record<string, unknown>) : null
  const ratioRaw = video?.['aspect_ratio']
  const ratio = typeof ratioRaw === 'string' && isAspectRatio(ratioRaw.trim()) ? ratioRaw.trim() : null
  return { stylePresetIds: stylePresetIdsOf(settingsJson ?? ''), aspectRatio: ratio }
}

/** 按项目读取钉住（项目不存在 → 空钉住） */
export async function loadProjectPinned(projectId: number): Promise<CanvasPinned> {
  const rows = await db.select({ settings: projects.settings }).from(projects).where(eq(projects.id, projectId)).limit(1)
  const row = rows[0]
  if (!row) return { stylePresetIds: [], aspectRatio: null }
  return parseProjectPinned(row.settings)
}
