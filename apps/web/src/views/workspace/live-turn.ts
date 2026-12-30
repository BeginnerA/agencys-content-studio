/**
 * 轻松创作过程的纯函数派生：把轮次事件 / 模板运行步骤统一成「过程步骤 + 过程产物」，
 * 供舞台、过程产物条与右侧过程面板共用；不依赖 Vue，也不发起请求。
 */
import type {
  Asset,
  RunStep,
  WorkspaceEvent,
  WorkspaceTurn,
} from '../../lib/types'

/** 会产出新资产、应计入本轮过程结果的工具；读取/查询类工具的 asset_ids 只是引用，不算本轮产物 */
export const PRODUCE_TOOLS: ReadonlySet<string> = new Set([
  'generate_text',
  'generate_image',
  'generate_audio',
  'generate_video',
  'compose',
  'run_template',
  'wait_run',
])

/** 等待模板运行的两枚工具：已开始但未收到回执时说明模板运行仍在推进，可拉取运行步骤 */
export const TEMPLATE_TOOLS: ReadonlySet<string> = new Set([
  'run_template',
  'wait_run',
])

export type ProcessStepState =
  'pending' | 'running' | 'ok' | 'fail' | 'waiting' | 'cancelled'

export interface ProcessStep {
  key: string
  title: string
  brief: string
  state: ProcessStepState
  error?: string
  assetIds: number[]
  startedAt: number | null
  finishedAt: number | null
}

export interface TurnStatusMeta {
  label: string
  tone: 'run' | 'wait' | 'ok' | 'bad' | 'dim'
}

function positiveIds(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  const out: number[] = []
  for (const raw of value) {
    const n = Number(raw)
    if (Number.isInteger(n) && n > 0) out.push(n)
  }
  return out
}

function producedIdsOf(ev: WorkspaceEvent): number[] {
  if (ev.type !== 'tool_finished' || ev.payload.ok !== true) return []
  const name = typeof ev.payload.name === 'string' ? ev.payload.name : ''
  if (!PRODUCE_TOOLS.has(name)) return []
  return positiveIds(ev.payload.asset_ids)
}

/** 本轮（或最近一轮）真正产出的资产编号：按产生顺序去重 */
export function collectProducedAssetIds(turn: WorkspaceTurn | null): number[] {
  const ids: number[] = []
  const seen = new Set<number>()
  if (!turn) return ids
  for (const ev of turn.events) {
    for (const id of producedIdsOf(ev)) {
      if (seen.has(id)) continue
      seen.add(id)
      ids.push(id)
    }
  }
  return ids
}

interface StepDraft extends ProcessStep {
  name: string
  hasFinish: boolean
}

/** 把轮次事件还原成带状态、耗时与产物的过程步骤（与对话轨迹同源，但保留产物编号） */
export function buildTurnSteps(turn: WorkspaceTurn | null): ProcessStep[] {
  if (!turn) return []
  const map = new Map<string, StepDraft>()
  const order: string[] = []
  for (const ev of turn.events) {
    if (ev.type === 'tool_started') {
      const callId = String(ev.payload.callId ?? '')
      if (!callId) continue
      if (!map.has(callId)) order.push(callId)
      const name = String(ev.payload.name ?? '')
      map.set(callId, {
        key: `ev-${callId}`,
        name,
        title: String(ev.payload.title ?? '') || name,
        brief: String(ev.payload.brief ?? ''),
        state: 'running',
        assetIds: [],
        startedAt: ev.createdAt || null,
        finishedAt: null,
        hasFinish: false,
      })
    } else if (ev.type === 'tool_finished') {
      const callId = String(ev.payload.callId ?? '')
      if (!callId) continue
      const prev = map.get(callId)
      if (!prev) order.push(callId)
      const name = prev?.name || String(ev.payload.name ?? '')
      const ok = ev.payload.ok === true
      const error =
        typeof ev.payload.error === 'string' && ev.payload.error
          ? ev.payload.error
          : undefined
      map.set(callId, {
        key: `ev-${callId}`,
        name,
        title: prev?.title || String(ev.payload.title ?? '') || name,
        brief: prev?.brief || String(ev.payload.brief ?? ''),
        state: ok ? 'ok' : 'fail',
        ...(error ? { error } : {}),
        assetIds:
          ok && PRODUCE_TOOLS.has(name)
            ? positiveIds(ev.payload.asset_ids)
            : [],
        startedAt: prev?.startedAt ?? null,
        finishedAt: ev.createdAt || null,
        hasFinish: true,
      })
    }
  }
  const pendingCallId =
    turn.status === 'waiting_user' ? (turn.pending?.callId ?? '') : ''
  const terminal =
    turn.status === 'completed' ||
    turn.status === 'failed' ||
    turn.status === 'cancelled'
  return order.map((callId) => {
    const line = map.get(callId)!
    if (!line.hasFinish) {
      if (pendingCallId && line.key === `ev-${pendingCallId}`) {
        line.state = 'waiting'
      } else if (terminal) {
        if (turn.status === 'cancelled') {
          line.state = 'cancelled'
        } else if (turn.status === 'failed') {
          line.state = 'fail'
          if (!line.error) line.error = turn.error || '本轮中断'
        } else {
          line.state = 'ok'
        }
      } else {
        line.state = 'running'
      }
    }
    return {
      key: line.key,
      title: line.title,
      brief: line.brief,
      state: line.state,
      ...(line.error ? { error: line.error } : {}),
      assetIds: line.assetIds,
      startedAt: line.startedAt,
      finishedAt: line.finishedAt,
    }
  })
}

const RUN_STEP_STATE: Record<string, ProcessStepState> = {
  pending: 'pending',
  running: 'running',
  waiting_input: 'waiting',
  succeeded: 'ok',
  skipped: 'ok',
  failed: 'fail',
  cancelled: 'cancelled',
}

/** 模板运行详情里的步骤 → 同一过程步骤形状（用于模板制作进行中的实时进度） */
export function buildRunSteps(steps: RunStep[]): ProcessStep[] {
  return steps.map((step) => {
    const output =
      step.output && typeof step.output === 'object'
        ? (step.output as Record<string, unknown>)
        : {}
    const assetIds = positiveIds(output.asset_ids)
    return {
      key: `run-${step.id}`,
      title: step.title || step.actionKey,
      brief: '',
      state: RUN_STEP_STATE[step.status] ?? 'pending',
      ...(step.error ? { error: step.error } : {}),
      assetIds,
      startedAt: step.startedAt,
      finishedAt: step.completedAt,
    }
  })
}

/** 尚未收到回执的模板工具调用（run_template / wait_run）：模板制作进行中的判定依据 */
export function pendingTemplateCall(
  turn: WorkspaceTurn | null,
): { callId: string; name: string; brief: string } | null {
  if (!turn) return null
  if (
    turn.status !== 'queued' &&
    turn.status !== 'running' &&
    turn.status !== 'waiting_user'
  )
    return null
  const finished = new Set<string>()
  for (const ev of turn.events) {
    if (ev.type === 'tool_finished')
      finished.add(String(ev.payload.callId ?? ''))
  }
  let pending: { callId: string; name: string; brief: string } | null = null
  for (const ev of turn.events) {
    if (ev.type !== 'tool_started') continue
    const callId = String(ev.payload.callId ?? '')
    const name = String(ev.payload.name ?? '')
    if (!callId || !TEMPLATE_TOOLS.has(name) || finished.has(callId)) continue
    pending = {
      callId,
      name,
      brief: String(ev.payload.brief ?? ''),
    }
  }
  return pending
}

/** wait_run 的摘要里写着「运行 #123」，可省去一次按项目反查运行编号 */
export function templateRunHint(brief: string): number | null {
  const m = /运行\s*#(\d+)/.exec(brief)
  const id = m ? Number(m[1]) : 0
  return Number.isInteger(id) && id > 0 ? id : null
}

export function stepDurationMs(step: ProcessStep, now: number): number | null {
  const started = step.startedAt
  if (!started) return null
  const end =
    step.finishedAt ??
    (step.state === 'running' || step.state === 'waiting' ? now : null)
  if (end === null) return null
  return Math.max(0, end - started)
}

export function fmtDuration(ms: number | null): string {
  if (ms === null) return '—'
  if (ms < 1000) return `${ms}ms`
  const sec = ms / 1000
  if (sec < 10) return `${sec.toFixed(1)}s`
  if (sec < 60) return `${Math.round(sec)}s`
  const m = Math.floor(sec / 60)
  const s = Math.round(sec % 60)
  return `${m}m${s}s`
}

/** 整轮耗时文本：优先区间，缺时间戳返回空串（调用方显示占位） */
export function fmtTurnElapsed(
  turn: WorkspaceTurn | null,
  now: number,
): string {
  if (!turn) return '—'
  const start = turn.startedAt ?? turn.createdAt
  const end = turn.completedAt ?? now
  const ms = Math.max(0, end - start)
  if (ms < 60000) {
    const sec = ms / 1000
    return sec < 10 ? `${sec.toFixed(1)}s` : `${Math.round(sec)}s`
  }
  if (ms < 3600000) {
    const m = Math.floor(ms / 60000)
    const s = Math.floor((ms % 60000) / 1000)
    return `${m}m${String(s).padStart(2, '0')}s`
  }
  const h = Math.floor(ms / 3600000)
  const m = Math.floor((ms % 3600000) / 60000)
  return `${h}h${String(m).padStart(2, '0')}m`
}

export function turnStatusMeta(status: string | undefined): TurnStatusMeta {
  if (status === 'queued') return { label: '排队中', tone: 'dim' }
  if (status === 'running') return { label: '进行中', tone: 'run' }
  if (status === 'waiting_user') return { label: '等你确认', tone: 'wait' }
  if (status === 'completed') return { label: '已完成', tone: 'ok' }
  if (status === 'completed_awaiting_delivery')
    return { label: '已完成待交付', tone: 'wait' }
  if (status === 'failed') return { label: '已中断', tone: 'bad' }
  if (status === 'cancelled') return { label: '已取消', tone: 'dim' }
  return { label: '待开始', tone: 'dim' }
}

function kindRank(kind: string): number {
  if (kind === 'video') return 0
  if (kind === 'image') return 1
  if (kind === 'audio') return 2
  if (kind === 'text') return 3
  return 4
}

/**
 * 舞台自动聚焦的过程产物：视频 > 图片 > 音频 > 文本；同类里取「最近产出该类产物的步骤」的首项。
 * 这样六句配音来自同一 TTS 步骤时默认显示第一句，而后续新图/新成片出现后会自然切到新结果。
 */
export function pickLiveFocusAssetId(
  steps: ProcessStep[],
  assets: Asset[],
): number | null {
  if (!assets.length) return null
  const byId = new Map(assets.map((a) => [a.id, a]))
  let bestRank = Number.POSITIVE_INFINITY
  for (const a of assets) bestRank = Math.min(bestRank, kindRank(a.kind))
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i]!
    for (const id of step.assetIds) {
      const asset = byId.get(id)
      if (asset && kindRank(asset.kind) === bestRank) return asset.id
    }
  }
  return assets.find((a) => kindRank(a.kind) === bestRank)?.id ?? null
}
