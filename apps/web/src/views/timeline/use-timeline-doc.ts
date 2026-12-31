/**
 * 时间轴文档状态与编辑命令：文档/版本/选区/撤销重做队列 + 增删轨与片段操作。
 * 所有写操作都走 mutate（先快照进撤销栈再改文档）；拖拽过程走 mutateSilent 由调用方在起拖时压一次快照。
 */
import { computed, ref } from 'vue'
import type {
  Asset,
  EditClip,
  EditDoc,
  EditDocumentView,
  EditTrack,
  EditTrackKind,
} from '../../lib/types'
import type { TextPreset } from './timeline-presets'
import {
  assetAllowedOnTrack,
  clipDur,
  defaultClipDuration,
  defaultTrackName,
  docTotalSec,
  findFreeStart,
  snapSec,
  splitClipAt,
} from './timeline-ops'

export interface ClipSelection {
  trackId: string
  clipId: string
}

export interface ClipboardClip {
  kind: EditTrackKind
  clip: EditClip
}

let uidSeq = 0
function nextId(prefix: string): string {
  uidSeq += 1
  return `${prefix}-${Date.now().toString(36)}-${uidSeq.toString(36)}`
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function useTimelineDoc() {
  const doc = ref<EditDoc | null>(null)
  const fps = ref(25)
  const width = ref(1080)
  const height = ref(1920)
  const rev = ref(0)
  const savedJson = ref('')
  const undoStack = ref<string[]>([])
  const redoStack = ref<string[]>([])
  const selection = ref<ClipSelection | null>(null)
  const clipboard = ref<ClipboardClip | null>(null)

  const dirty = computed(
    () => !!doc.value && JSON.stringify(doc.value) !== savedJson.value,
  )
  const totalSec = computed(() => (doc.value ? docTotalSec(doc.value) : 0))
  const trackCount = computed(() => doc.value?.tracks.length ?? 0)
  const clipCount = computed(() =>
    doc.value ? doc.value.tracks.reduce((n, t) => n + t.clips.length, 0) : 0,
  )
  const canUndo = computed(() => undoStack.value.length > 0)
  const canRedo = computed(() => redoStack.value.length > 0)

  const selectedTrack = computed<EditTrack | null>(() => {
    const sel = selection.value
    if (!sel || !doc.value) return null
    return doc.value.tracks.find((t) => t.id === sel.trackId) ?? null
  })

  const selectedClip = computed<EditClip | null>(() => {
    const sel = selection.value
    const track = selectedTrack.value
    if (!sel || !track) return null
    return track.clips.find((c) => c.id === sel.clipId) ?? null
  })

  function resetFromDocument(view: EditDocumentView): void {
    doc.value = clone(view.doc)
    fps.value = view.fps
    width.value = view.width
    height.value = view.height
    rev.value = view.docRev
    savedJson.value = JSON.stringify(doc.value)
    undoStack.value = []
    redoStack.value = []
    selection.value = null
    clipboard.value = null
  }

  function markSaved(view: EditDocumentView): void {
    doc.value = clone(view.doc)
    rev.value = view.docRev
    savedJson.value = JSON.stringify(doc.value)
    validateSelection()
  }

  function validateSelection(): void {
    const sel = selection.value
    if (!sel || !doc.value) return
    const track = doc.value.tracks.find((t) => t.id === sel.trackId)
    if (!track || !track.clips.some((c) => c.id === sel.clipId))
      selection.value = null
  }

  function pushHistorySnapshot(): void {
    if (!doc.value) return
    undoStack.value.push(JSON.stringify(doc.value))
    if (undoStack.value.length > 100) undoStack.value.shift()
    redoStack.value = []
  }

  function mutate(fn: (d: EditDoc) => void): void {
    if (!doc.value) return
    pushHistorySnapshot()
    fn(doc.value)
    validateSelection()
  }

  function mutateSilent(fn: (d: EditDoc) => void): void {
    if (!doc.value) return
    fn(doc.value)
  }

  function undo(): void {
    if (!doc.value || undoStack.value.length === 0) return
    const snap = undoStack.value.pop()!
    redoStack.value.push(JSON.stringify(doc.value))
    doc.value = JSON.parse(snap) as EditDoc
    validateSelection()
  }

  function redo(): void {
    if (!doc.value || redoStack.value.length === 0) return
    const snap = redoStack.value.pop()!
    undoStack.value.push(JSON.stringify(doc.value))
    doc.value = JSON.parse(snap) as EditDoc
    validateSelection()
  }

  function findTrack(trackId: string): EditTrack | null {
    return doc.value?.tracks.find((t) => t.id === trackId) ?? null
  }

  function select(trackId: string, clipId: string): void {
    selection.value = { trackId, clipId }
  }

  function clearSelection(): void {
    selection.value = null
  }

  function addTrack(kind: EditTrackKind): string {
    const id = nextId('track')
    mutate((d) => {
      const same = d.tracks.filter((t) => t.kind === kind).length
      const base = defaultTrackName(kind)
      d.tracks.push({
        id,
        kind,
        name: same > 0 ? `${base} ${same + 1}` : base,
        muted: false,
        locked: false,
        clips: [],
      })
    })
    return id
  }

  function removeTrack(trackId: string): void {
    mutate((d) => {
      d.tracks = d.tracks.filter((t) => t.id !== trackId)
    })
  }

  function renameTrack(trackId: string, name: string): void {
    const next = name.trim()
    if (!next) return
    mutate((d) => {
      const t = d.tracks.find((x) => x.id === trackId)
      if (t) t.name = next.slice(0, 80)
    })
  }

  function toggleTrackMuted(trackId: string): void {
    mutate((d) => {
      const t = d.tracks.find((x) => x.id === trackId)
      if (t) t.muted = !t.muted
    })
  }

  function toggleTrackLocked(trackId: string): void {
    mutate((d) => {
      const t = d.tracks.find((x) => x.id === trackId)
      if (t) t.locked = !t.locked
    })
  }

  function addAssetClip(trackId: string, asset: Asset, atSec: number): boolean {
    const track = findTrack(trackId)
    if (!track || !doc.value) return false
    if (!assetAllowedOnTrack(track.kind, asset.kind)) return false
    const dur = Math.max(
      1 / fps.value,
      snapSec(defaultClipDuration(asset.kind, asset.duration), fps.value),
    )
    const id = nextId('clip')
    let added = false
    mutate((d) => {
      const t = d.tracks.find((x) => x.id === trackId)
      if (!t) return
      const start = findFreeStart(t, atSec, dur, fps.value)
      t.clips.push({
        id,
        assetId: asset.id,
        startSec: start,
        inSec: 0,
        outSec: dur,
      })
      added = true
    })
    if (added) selection.value = { trackId, clipId: id }
    return added
  }

  function addTextClip(trackId: string, atSec: number): boolean {
    const track = findTrack(trackId)
    if (!track || track.kind !== 'text') return false
    const dur = Math.max(1 / fps.value, snapSec(2, fps.value))
    const id = nextId('clip')
    let added = false
    mutate((d) => {
      const t = d.tracks.find((x) => x.id === trackId)
      if (!t) return
      const start = findFreeStart(t, atSec, dur, fps.value)
      t.clips.push({
        id,
        assetId: null,
        startSec: start,
        inSec: 0,
        outSec: dur,
        text: '新字幕',
      })
      added = true
    })
    if (added) selection.value = { trackId, clipId: id }
    return added
  }

  /** 找第一条未锁定的同类型轨；没找到就按轨道类型新建一条（同一笔历史里完成） */
  function trackForKind(d: EditDoc, kind: EditTrackKind): EditTrack {
    const found = d.tracks.find((t) => t.kind === kind && !t.locked)
    if (found) return found
    const same = d.tracks.filter((t) => t.kind === kind).length
    const base = defaultTrackName(kind)
    const created: EditTrack = {
      id: nextId('track'),
      kind,
      name: same > 0 ? `${base} ${same + 1}` : base,
      muted: false,
      locked: false,
      clips: [],
    }
    d.tracks.push(created)
    return created
  }

  /** 素材面板的一步入轨：图片/视频默认进视频轨（可指定叠加轨），音频进音频轨；缺轨自动补轨 */
  function quickAddAsset(
    asset: Asset,
    atSec: number,
    prefer?: EditTrackKind,
  ): boolean {
    if (!doc.value) return false
    const kind: EditTrackKind =
      prefer ?? (asset.kind === 'audio' ? 'audio' : 'video')
    if (!assetAllowedOnTrack(kind, asset.kind)) return false
    const dur = Math.max(
      1 / fps.value,
      snapSec(defaultClipDuration(asset.kind, asset.duration), fps.value),
    )
    const clipId = nextId('clip')
    let trackId = ''
    mutate((d) => {
      const track = trackForKind(d, kind)
      const start = findFreeStart(track, atSec, dur, fps.value)
      track.clips.push({
        id: clipId,
        assetId: asset.id,
        startSec: start,
        inSec: 0,
        outSec: dur,
      })
      trackId = track.id
    })
    if (!trackId) return false
    selection.value = { trackId, clipId }
    return true
  }

  /** 文本模板的一步入轨：在播放头处落一条带预设样式的字幕片段，缺字幕轨自动补轨 */
  function quickAddText(preset: TextPreset, atSec: number): boolean {
    if (!doc.value) return false
    const dur = Math.max(1 / fps.value, snapSec(preset.durationSec, fps.value))
    const clipId = nextId('clip')
    let trackId = ''
    mutate((d) => {
      const track = trackForKind(d, 'text')
      const start = findFreeStart(track, atSec, dur, fps.value)
      track.clips.push({
        id: clipId,
        assetId: null,
        startSec: start,
        inSec: 0,
        outSec: dur,
        text: preset.text,
        style: { ...preset.style },
      })
      trackId = track.id
    })
    if (!trackId) return false
    selection.value = { trackId, clipId }
    return true
  }

  function removeClip(trackId: string, clipId: string): void {
    mutate((d) => {
      const t = d.tracks.find((x) => x.id === trackId)
      if (!t) return
      t.clips = t.clips.filter((c) => c.id !== clipId)
    })
  }

  function updateClipProps(
    trackId: string,
    clipId: string,
    patch: Partial<EditClip>,
  ): void {
    mutate((d) => {
      const t = d.tracks.find((x) => x.id === trackId)
      const c = t?.clips.find((x) => x.id === clipId)
      if (!c) return
      Object.assign(c, patch)
    })
  }

  function splitSelected(atSec: number): boolean {
    const sel = selection.value
    if (!sel || !doc.value) return false
    const track = findTrack(sel.trackId)
    const clip = track?.clips.find((c) => c.id === sel.clipId)
    if (!track || !clip) return false
    const newId = nextId('clip')
    const parts = splitClipAt(clip, atSec, fps.value, newId)
    if (!parts) return false
    mutate((d) => {
      const t = d.tracks.find((x) => x.id === sel.trackId)
      if (!t) return
      const idx = t.clips.findIndex((c) => c.id === clip.id)
      if (idx < 0) return
      t.clips.splice(idx, 1, parts.left, parts.right)
    })
    selection.value = { trackId: sel.trackId, clipId: newId }
    return true
  }

  function copySelected(): boolean {
    const track = selectedTrack.value
    const clip = selectedClip.value
    if (!track || !clip) return false
    clipboard.value = { kind: track.kind, clip: clone(clip) }
    return true
  }

  function pasteAt(atSec: number): boolean {
    const board = clipboard.value
    if (!board || !doc.value) return false
    const preferred =
      selectedTrack.value && selectedTrack.value.kind === board.kind
        ? selectedTrack.value
        : null
    const target =
      preferred ?? doc.value.tracks.find((t) => t.kind === board.kind) ?? null
    if (!target) return false
    const dur = Math.max(1 / fps.value, clipDur(board.clip))
    const id = nextId('clip')
    let added = false
    mutate((d) => {
      const t = d.tracks.find((x) => x.id === target.id)
      if (!t) return
      if (t.locked) return
      const start = findFreeStart(t, atSec, dur, fps.value)
      t.clips.push({ ...clone(board.clip), id, startSec: start })
      added = true
    })
    if (added) selection.value = { trackId: target.id, clipId: id }
    return added
  }

  return {
    doc,
    fps,
    width,
    height,
    rev,
    savedJson,
    dirty,
    totalSec,
    trackCount,
    clipCount,
    canUndo,
    canRedo,
    selection,
    selectedTrack,
    selectedClip,
    clipboard,
    resetFromDocument,
    markSaved,
    validateSelection,
    pushHistorySnapshot,
    mutate,
    mutateSilent,
    undo,
    redo,
    findTrack,
    select,
    clearSelection,
    addTrack,
    removeTrack,
    renameTrack,
    toggleTrackMuted,
    toggleTrackLocked,
    addAssetClip,
    addTextClip,
    quickAddAsset,
    quickAddText,
    removeClip,
    updateClipProps,
    splitSelected,
    copySelected,
    pasteAt,
  }
}
