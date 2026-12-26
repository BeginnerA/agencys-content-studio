/**
 * 剪辑工程交换导出：Web 端共享逻辑单一真源。
 * 剪辑阶段页（EditExportPanel 经 use-edit-stage 探测）在此取格式能力表 + 纯函数判定 + 探测/生成下载序列。
 */
import { editExchangeApi } from './api'
import { triggerDownload } from './download'
import type { EditExchangeFormat, EditExchangeFormatsResult } from './api'

export interface EditExchangeFormatMeta {
  key: EditExchangeFormat
  label: string
  hint: string
}

/** 三格式能力表（按目标软件兼容矩阵标注；EDL 为语义降级面：仅视频 + 旁白轨） */
export const EDIT_EX_FORMATS: EditExchangeFormatMeta[] = [
  {
    key: 'fcpxml',
    label: 'FCPXML',
    hint: '剪映 / Final Cut / DaVinci Resolve',
  },
  {
    key: 'edl',
    label: 'EDL',
    hint: 'Premiere / Avid（仅视频 + 旁白轨，降级面）',
  },
  { key: 'otio', label: 'OTIO', hint: 'Resolve / 程序化管线' },
]

/** 某格式是否可导出（能力探测可用 + 该格式 enabled；未探测到一律 false） */
export function editExEnabled(
  r: EditExchangeFormatsResult | null,
  key: EditExchangeFormat,
): boolean {
  if (!r?.available) return false
  return r.formats.find((f) => f.format === key)?.enabled ?? true
}

const UNAVAILABLE_REASON_TEXT: Record<string, string> = {
  no_final_video: '该运行尚无成片，无法导出剪辑工程',
  no_timeline: '成片缺少时间轴记录，且无法从分镜重算时间轴',
}

/** 不可导出时的中文说明（服务端 reason 是契约码，不直接展示给用户） */
export function editExUnavailableText(
  r: EditExchangeFormatsResult | null,
): string {
  if (!r || r.available) return ''
  return (
    (r.reason ? UNAVAILABLE_REASON_TEXT[r.reason] : undefined) ??
    '当前无法导出剪辑工程'
  )
}

/** 按钮 title 提示：不可用时给原因说明，可用时标注目标软件 + 时间轴来源 */
export function editExTitle(
  r: EditExchangeFormatsResult | null,
  key: EditExchangeFormat,
  busy: boolean,
): string {
  if (!r) return ''
  if (busy) return '正在生成剪辑工程包…'
  if (!r.available) return editExUnavailableText(r)
  const meta = EDIT_EX_FORMATS.find((x) => x.key === key)
  return `导出多轨工程 → ${meta?.hint ?? ''}${
    r.timeline_source === 'recomputed' ? '（时间轴按分镜重算）' : ''
  }`
}

/** 能力探测（失败静默置 null，不阻断主视图） */
export async function probeEditExchangeFormats(
  runId: number,
): Promise<EditExchangeFormatsResult | null> {
  try {
    return await editExchangeApi.formats(runId)
  } catch {
    return null
  }
}

/** 生成剪辑工程包并触发浏览器下载（错误向上抛，由调用方落提示） */
export async function createEditExchangeDownload(
  runId: number,
  format: EditExchangeFormat,
) {
  const res = await editExchangeApi.create(runId, format)
  triggerDownload(editExchangeApi.fileUrl(res.asset.id, true), res.asset.name)
  return res
}
