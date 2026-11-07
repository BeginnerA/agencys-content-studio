/** 运行详情共享纯逻辑：步骤节点样式 / 跳过提示 / 产物 id / 快照格式化 / 动作图标 / 成本字典。 */
import { skipReasonText } from '../../lib/format'
import type { RunStep } from '../../lib/types'

/** 详情页 Tab（视图层分组，不改变任何面板内部实现） */
export type RunTabKey = 'steps' | 'qc' | 'ship' | 'cost' | 'params'

/** 步骤耗时：已完成取实耗，执行中取到 now，未开始/未结束为 null */
export function stepDurationMs(s: RunStep, now = Date.now()): number | null {
  if (!s.startedAt) return null
  const end = s.completedAt ?? (s.status === 'running' ? now : null)
  if (end === null) return null
  return Math.max(0, end - s.startedAt)
}

/** 长耗时展示：1h08m / 6m55s / 12s（fmtMs 只适合秒级以下） */
export function fmtSpan(ms: number | null): string {
  if (ms === null) return '—'
  const total = Math.round(ms / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const sec = total % 60
  if (h) return `${h}h${String(m).padStart(2, '0')}m`
  if (m) return `${m}m${String(sec).padStart(2, '0')}s`
  return `${sec}s`
}

/** HH:MM（时间轴端点标签，避免 fmtTime 的全日期噪声） */
export function fmtHm(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

// ===== 步骤块渲染辅助 =====
export function nodeClass(s: RunStep): string {
  if (s.status === 'running') return 'running'
  if (s.status === 'waiting_input') return 'gate'
  if (s.status === 'failed') return 'failed'
  if (s.status === 'succeeded') return 'ok'
  if (s.status === 'skipped') return 'skip'
  if (s.status === 'cancelled') return 'cancel'
  return 'idle'
}

/** 跳过原因（output.skipped.reason）；succeeded 且带 skipped 记录 = 免审放行 */
export function skipInfo(
  s: RunStep,
): { text: string; userSkip: boolean } | null {
  const reason = (s.output as { skipped?: { reason?: string } } | null)?.skipped
    ?.reason
  if (s.status === 'skipped')
    return { text: skipReasonText(reason ?? 'skipped'), userSkip: false }
  if (s.status === 'succeeded' && reason === 'user_skip')
    return { text: '免审放行', userSkip: true }
  return null
}

export function assetIds(s: RunStep): number[] {
  const out = s.output?.asset_ids
  return Array.isArray(out) ? (out as number[]) : []
}

export function inputPretty(s: RunStep): string {
  if (!s.input) return '—'
  return JSON.stringify(s.input, null, 1)
}

export function outputPretty(s: RunStep): string {
  if (!s.output) return '—'
  return JSON.stringify(s.output, null, 1)
}

export const ACTION_ICON: Record<string, string> = {
  manual_ingest: 'inbox',
  ai_text: 'pencil',
  ai_image: 'photo',
  ffmpeg_merge: 'film',
  ai_video: 'video',
  memory_write: 'sparkles',
  memory_recall: 'search',
  character_sync: 'users',
}

export function iconOf(key: string): string {
  return ACTION_ICON[key] ?? 'doc'
}

export const COST_KIND_TEXT: Record<string, string> = {
  llm: 'LLM',
  image: '图像',
  video: '视频',
  tts: '配音',
}
