/**
 * 时间线轮次的纯派生：把轮次事件还原成「工具调用行」与「对话过程块」。
 * 不依赖 Vue、不发请求；等待中的那一枚调用由调用方告知，本模块只做投影。
 */
import type { WorkspaceEvent } from '../../lib/types'

export interface TraceLine {
  callId: string
  title: string
  brief: string
  state: 'running' | 'ok' | 'fail' | 'waiting'
  error?: string
  assetIds?: number[]
}

export interface HistoryBlock {
  key: string
  kind: 'narration' | 'ask' | 'change' | 'gate' | 'note'
  text?: string
  question?: string
  answer?: string
  reason?: string
  title?: string
  note?: string
  targets?: Array<{ shot_id: string; field: string; from: string; to: string }>
  notes?: string[]
  approved?: boolean
  /** note 块的说法标签：区分「等卡片时补充的话」与「原地续跑时说的继续」 */
  tag?: string
}

const FIELD_LABELS: Record<string, string> = {
  image_prompt: '画面描述',
  motion_prompt: '动态描述',
  lines: '台词',
  duration: '时长（秒）',
}

export function fieldLabel(field: string): string {
  return FIELD_LABELS[field] ?? field
}

export function buildTrace(
  events: WorkspaceEvent[],
  pendingCallId: string,
  waiting: boolean,
): TraceLine[] {
  const map = new Map<string, TraceLine>()
  const order: string[] = []
  for (const ev of events) {
    if (ev.type === 'tool_started') {
      const callId = String(ev.payload.callId ?? '')
      if (!callId) continue
      if (!map.has(callId)) order.push(callId)
      map.set(callId, {
        callId,
        title: String(ev.payload.title ?? ''),
        brief: String(ev.payload.brief ?? ''),
        state: 'running',
      })
    } else if (ev.type === 'tool_finished') {
      const callId = String(ev.payload.callId ?? '')
      if (!callId) continue
      const prev = map.get(callId)
      if (!prev) order.push(callId)
      const ok = ev.payload.ok === true
      map.set(callId, {
        callId,
        title: prev?.title || String(ev.payload.title ?? ''),
        brief: prev?.brief || String(ev.payload.brief ?? ''),
        state: ok ? 'ok' : 'fail',
        error:
          typeof ev.payload.error === 'string' ? ev.payload.error : undefined,
        assetIds: Array.isArray(ev.payload.asset_ids)
          ? (ev.payload.asset_ids as number[])
          : undefined,
      })
    }
  }
  return order.map((id) => {
    const line = map.get(id)!
    if (waiting && pendingCallId && line.callId === pendingCallId)
      return { ...line, state: 'waiting' as const }
    return line
  })
}

/** 按事件顺序还原对话过程：叙述、已完成的提问与回答、已裁剪过的改动预览与模板审阅闸（含决定结果），以及卡片挂起期间补充的话 */
export function buildHistoryBlocks(
  events: WorkspaceEvent[],
  pendingCallId: string,
  waiting: boolean,
): HistoryBlock[] {
  const answers = new Map<
    string,
    { answer?: string; approved?: boolean; note?: string }
  >()
  for (const ev of events) {
    if (ev.type !== 'user_answer') continue
    const callId = String(ev.payload.callId ?? '')
    if (!callId) continue
    answers.set(callId, {
      answer:
        typeof ev.payload.answer === 'string' ? ev.payload.answer : undefined,
      approved:
        typeof ev.payload.approved === 'boolean'
          ? ev.payload.approved
          : undefined,
      note: typeof ev.payload.note === 'string' ? ev.payload.note : undefined,
    })
  }
  const blocks: HistoryBlock[] = []
  for (const ev of events) {
    if (ev.type === 'narration') {
      const text =
        typeof ev.payload.text === 'string' ? ev.payload.text.trim() : ''
      if (text) blocks.push({ key: `n${ev.seq}`, kind: 'narration', text })
      continue
    }
    if (ev.type === 'user_message') {
      // 开场那句已经在轮次气泡里显示过，这里只补「卡片挂着时补充的话」与「原地续跑时说的继续」两种后来才说的话
      const text =
        typeof ev.payload.content === 'string' ? ev.payload.content.trim() : ''
      if (!text) continue
      if (ev.payload.supplement === true) {
        blocks.push({
          key: `u${ev.seq}`,
          kind: 'note',
          text,
          tag: '等卡片时补充',
        })
      } else if (ev.payload.resumed === true) {
        blocks.push({ key: `u${ev.seq}`, kind: 'note', text, tag: '你说了' })
      }
      continue
    }
    if (ev.type === 'ask_user') {
      const callId = String(ev.payload.callId ?? '')
      if (!callId) continue
      if (waiting && pendingCallId === callId) continue
      blocks.push({
        key: `a${ev.seq}`,
        kind: 'ask',
        question:
          typeof ev.payload.question === 'string' ? ev.payload.question : '',
        answer: answers.get(callId)?.answer,
      })
      continue
    }
    if (ev.type === 'gate_waiting') {
      const callId = String(ev.payload.callId ?? '')
      if (!callId) continue
      if (waiting && pendingCallId === callId) continue
      blocks.push({
        key: `g${ev.seq}`,
        kind: 'gate',
        reason:
          typeof ev.payload.message === 'string' ? ev.payload.message : '',
        title: typeof ev.payload.title === 'string' ? ev.payload.title : '',
        approved: answers.get(callId)?.approved,
        note: answers.get(callId)?.note,
      })
      continue
    }
    if (ev.type === 'changes_proposed') {
      const callId = String(ev.payload.callId ?? '')
      if (!callId) continue
      if (waiting && pendingCallId === callId) continue
      const rawTargets = Array.isArray(ev.payload.targets)
        ? ev.payload.targets
        : []
      const targets = rawTargets
        .filter(
          (item): item is Record<string, unknown> =>
            !!item && typeof item === 'object',
        )
        .map((item) => ({
          shot_id: String(item.shot_id ?? ''),
          field: String(item.field ?? ''),
          from: String(item.from ?? ''),
          to: String(item.to ?? ''),
        }))
        .filter((item) => item.shot_id && item.field)
      blocks.push({
        key: `c${ev.seq}`,
        kind: 'change',
        reason: typeof ev.payload.reason === 'string' ? ev.payload.reason : '',
        targets,
        notes: Array.isArray(ev.payload.notes)
          ? ev.payload.notes.map(String)
          : [],
        approved: answers.get(callId)?.approved,
      })
    }
  }
  return blocks
}
