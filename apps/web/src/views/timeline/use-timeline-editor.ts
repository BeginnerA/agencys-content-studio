/**
 * 多轨剪辑编辑器组合式控制：文档加载/自动保存前校验、资产表、播放头与播放、片段拖拽几何、
 * 渲染状态轮询与交换包导出。几何运算在 timeline-ops，文档命令在 use-timeline-doc。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ApiError, projectApi, timelineApi } from '../../lib/api'
import { confirmDialog } from '../../lib/confirm'
import type {
  Asset,
  EditClip,
  EditDocumentView,
  EditRenderStatus,
} from '../../lib/types'
import { useTimelineDoc } from './use-timeline-doc'
import {
  clipBoundaries,
  clipEnd,
  snapSec,
  snapWithMagnet,
  trimEndTarget,
  trimStartTarget,
} from './timeline-ops'

export type DragMode = 'move' | 'trim-start' | 'trim-end'

export interface LastExportInfo {
  format: string
  name: string
  url: string
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function useTimelineEditor() {
  const route = useRoute()
  const router = useRouter()
  const projectId = computed(() => Number(route.params.id))
  const docId = computed(() => Number(route.params.docId))

  const d = useTimelineDoc()
  const {
    doc,
    fps,
    rev,
    dirty,
    totalSec,
    selection,
    selectedTrack,
    selectedClip,
  } = d

  const projectName = ref('')
  const docName = ref('')
  const episodeId = ref<number | null>(null)
  const runId = ref<number | null>(null)
  const loading = ref(false)
  const err = ref('')
  const notice = ref('')
  const noticeBad = ref(false)
  const saving = ref(false)
  const saveErr = ref('')
  const conflict = ref(false)

  const assets = ref<Asset[]>([])
  const assetMap = computed<Record<number, Asset>>(() => {
    const map: Record<number, Asset> = {}
    for (const a of assets.value) map[a.id] = a
    return map
  })
  const mediaAssets = computed(() =>
    assets.value.filter(
      (a) => a.kind === 'video' || a.kind === 'image' || a.kind === 'audio',
    ),
  )

  const playhead = ref(0)
  const playing = ref(false)
  const pxPerSec = ref(60)
  const snapEnabled = ref(true)

  const renderStatus = ref<EditRenderStatus>('idle')
  const renderAssetId = ref<number | null>(null)
  const renderError = ref<string | null>(null)
  const renderDocRev = ref<number | null>(null)
  const renderStale = computed(
    () =>
      renderStatus.value === 'ready' &&
      renderDocRev.value !== null &&
      renderDocRev.value !== rev.value,
  )
  const renderBusy = ref(false)
  const exporting = ref<'' | 'fcpxml' | 'edl' | 'otio'>('')
  const exportIncludeMedia = ref(true)
  const lastExport = ref<LastExportInfo | null>(null)

  const dragging = ref<{
    trackId: string
    clipId: string
    mode: DragMode
  } | null>(null)
  let dragOrigin: EditClip | null = null
  let dragTrackId = ''
  let dragClipId = ''

  function setNotice(text: string, bad = false): void {
    notice.value = text
    noticeBad.value = bad
  }

  function applyRenderMeta(
    view: Pick<
      EditDocumentView,
      'renderStatus' | 'renderAssetId' | 'renderError' | 'renderDocRev'
    >,
  ): void {
    renderStatus.value = view.renderStatus
    renderAssetId.value = view.renderAssetId
    renderError.value = view.renderError
    renderDocRev.value = view.renderDocRev ?? null
  }

  async function loadAssets(): Promise<void> {
    try {
      const r = await projectApi.assets(projectId.value, '?limit=500')
      assets.value = r.items
    } catch {
      assets.value = []
    }
  }

  async function load(): Promise<void> {
    if (
      !Number.isInteger(projectId.value) ||
      projectId.value <= 0 ||
      !Number.isInteger(docId.value) ||
      docId.value <= 0
    ) {
      err.value = '项目或文档 id 非法'
      return
    }
    loading.value = true
    err.value = ''
    saveErr.value = ''
    conflict.value = false
    pause()
    try {
      const [pr, r] = await Promise.all([
        projectApi.detail(projectId.value).catch(() => null),
        timelineApi.get(docId.value),
      ])
      if (pr?.project) projectName.value = pr.project.name
      d.resetFromDocument(r.document)
      docName.value = r.document.name
      episodeId.value = r.document.episodeId
      runId.value = r.document.runId
      applyRenderMeta(r.document)
      playhead.value = 0
      lastExport.value = null
      await loadAssets()
      if (renderStatus.value === 'rendering') schedulePoll()
    } catch (e) {
      err.value = e instanceof Error ? e.message : String(e)
    } finally {
      loading.value = false
    }
  }

  async function save(): Promise<boolean> {
    if (!doc.value || saving.value) return false
    saving.value = true
    saveErr.value = ''
    try {
      const r = await timelineApi.save(docId.value, {
        doc: doc.value,
        rev: rev.value,
      })
      d.markSaved(r.document)
      docName.value = r.document.name
      applyRenderMeta(r.document)
      conflict.value = false
      setNotice('已保存')
      return true
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        conflict.value = true
        saveErr.value = e.message
      } else {
        saveErr.value = e instanceof Error ? e.message : String(e)
      }
      return false
    } finally {
      saving.value = false
    }
  }

  async function reloadAfterConflict(): Promise<void> {
    const ok = await confirmDialog({
      title: '重新加载文档',
      message:
        '文档已被其他地方更新，重新加载会丢弃本页未保存的修改。确认继续？',
      confirmText: '重新加载',
      danger: true,
    })
    if (ok) await load()
  }

  async function renameDoc(name: string): Promise<void> {
    const next = name.trim()
    if (!next || next === docName.value) return
    try {
      const r = await timelineApi.rename(docId.value, next)
      docName.value = r.document.name
      setNotice(`已重命名为「${r.document.name}」`)
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e), true)
    }
  }

  // ---- 播放 ----
  let raf = 0
  let lastTs = 0
  function tick(ts: number): void {
    if (!playing.value) return
    const dt = Math.min(0.25, Math.max(0, (ts - lastTs) / 1000))
    lastTs = ts
    const total = totalSec.value
    let next = playhead.value + dt
    if (next >= total) {
      playhead.value = total
      pause()
      return
    }
    if (next > total) next = total
    playhead.value = next
    raf = requestAnimationFrame(tick)
  }
  function play(): void {
    if (!doc.value) return
    if (totalSec.value <= 0) return
    if (playhead.value >= totalSec.value - 0.02) playhead.value = 0
    playing.value = true
    lastTs = performance.now()
    raf = requestAnimationFrame(tick)
  }
  function pause(): void {
    playing.value = false
    if (raf) cancelAnimationFrame(raf)
    raf = 0
  }
  function togglePlay(): void {
    if (playing.value) pause()
    else play()
  }
  function seek(sec: number): void {
    const max = Math.max(0, totalSec.value)
    playhead.value = Math.max(0, Math.min(max, snapSec(sec, fps.value)))
  }
  function zoomBy(factor: number): void {
    pxPerSec.value = Math.max(
      10,
      Math.min(400, Math.round(pxPerSec.value * factor)),
    )
  }
  function setZoom(v: number): void {
    pxPerSec.value = Math.max(10, Math.min(400, Math.round(v)))
  }

  // ---- 片段拖拽 ----
  function magnetThresholdSec(): number {
    return Math.max(1 / fps.value, 8 / pxPerSec.value)
  }

  function beginClipDrag(
    trackId: string,
    clipId: string,
    mode: DragMode,
  ): boolean {
    const track = d.findTrack(trackId)
    const clip = track?.clips.find((c) => c.id === clipId)
    if (!track || !clip || track.locked) return false
    if (track.muted && mode !== 'move') return false
    d.pushHistorySnapshot()
    dragOrigin = clone(clip)
    dragTrackId = trackId
    dragClipId = clipId
    dragging.value = { trackId, clipId, mode }
    return true
  }

  /** 拖动跨轨：只接受同类型、未锁定的目标轨；移动后选区与拖拽目标一并跟过去 */
  function switchDragTrack(targetTrackId: string): void {
    const origin = dragOrigin
    const docNow = doc.value
    if (!origin || !docNow || targetTrackId === dragTrackId) return
    const from = docNow.tracks.find((t) => t.id === dragTrackId)
    const to = docNow.tracks.find((t) => t.id === targetTrackId)
    if (!from || !to || to.locked || to.kind !== from.kind) return
    d.mutateSilent((dDoc) => {
      const srcTrack = dDoc.tracks.find((t) => t.id === dragTrackId)
      const dstTrack = dDoc.tracks.find((t) => t.id === targetTrackId)
      const clip = srcTrack?.clips.find((c) => c.id === dragClipId)
      if (!srcTrack || !dstTrack || !clip) return
      srcTrack.clips = srcTrack.clips.filter((c) => c.id !== dragClipId)
      dstTrack.clips.push(clip)
    })
    dragTrackId = targetTrackId
    if (dragging.value) {
      dragging.value = { ...dragging.value, trackId: targetTrackId }
    }
    selection.value = { trackId: targetTrackId, clipId: dragClipId }
  }

  function dragClipBy(deltaSec: number, targetTrackId?: string): void {
    const origin = dragOrigin
    if (!origin) return
    const mode = dragging.value?.mode ?? 'move'
    if (mode === 'move' && targetTrackId) switchDragTrack(targetTrackId)
    const fpsNow = fps.value
    const threshold = magnetThresholdSec()
    d.mutateSilent((docNow) => {
      const track = docNow.tracks.find((t) => t.id === dragTrackId)
      const clip = track?.clips.find((c) => c.id === dragClipId)
      if (!track || !clip) return
      Object.assign(clip, clone(origin))
      const candidates = [
        ...clipBoundaries(docNow, { trackId: dragTrackId, clipId: dragClipId }),
        playhead.value,
      ]
      if (mode === 'move') {
        // 水平自由落位：拖动中不受邻段夹紧，松手时再统一解开重叠
        const desired = Math.max(0, origin.startSec + deltaSec)
        const snapped = snapEnabled.value
          ? snapWithMagnet(desired, candidates, threshold)
          : desired
        clip.startSec = snapSec(Math.max(0, snapped), fpsNow)
      } else if (mode === 'trim-start') {
        const desired = Math.max(0, origin.startSec + deltaSec)
        const snapped = snapEnabled.value
          ? snapWithMagnet(desired, candidates, threshold)
          : desired
        const target = trimStartTarget(track, dragClipId, snapped, fpsNow)
        if (target) {
          clip.startSec = target.startSec
          clip.inSec = target.inSec
          clip.outSec = target.outSec
        }
      } else {
        const desired = clipEnd(origin) + deltaSec
        const snapped = snapEnabled.value
          ? snapWithMagnet(desired, candidates, threshold)
          : desired
        const target = trimEndTarget(track, dragClipId, snapped, fpsNow)
        if (target) {
          clip.startSec = target.startSec
          clip.inSec = target.inSec
          clip.outSec = target.outSec
        }
      }
    })
  }

  /**
   * 松手解开重叠：被拖片段留在落点，压到的其余片段右推到它结束点之后，
   * 再按起点前向扫一遍把连锁重叠依次右推（同轨不重叠不变量在落点收口）。
   */
  function resolveDropOverlap(): void {
    const trackId = dragTrackId
    const clipId = dragClipId
    if (!trackId || !clipId) return
    d.mutateSilent((docNow) => {
      const track = docNow.tracks.find((t) => t.id === trackId)
      if (!track) return
      const moved = track.clips.find((c) => c.id === clipId)
      if (!moved) return
      const eps = 1e-4
      const movedEnd = clipEnd(moved)
      const others = track.clips.filter((c) => c.id !== clipId)
      for (const c of others) {
        if (c.startSec < movedEnd - eps && clipEnd(c) > moved.startSec + eps) {
          c.startSec = snapSec(movedEnd, fps.value)
        }
      }
      const ordered = [...track.clips].sort(
        (a, b) => a.startSec - b.startSec || a.id.localeCompare(b.id),
      )
      for (let i = 1; i < ordered.length; i += 1) {
        const prev = ordered[i - 1]!
        const cur = ordered[i]!
        const prevEnd = clipEnd(prev)
        if (cur.startSec < prevEnd - eps) {
          cur.startSec = snapSec(prevEnd, fps.value)
        }
      }
    })
  }

  function endClipDrag(): void {
    if (dragging.value?.mode === 'move') resolveDropOverlap()
    dragging.value = null
    dragOrigin = null
    dragTrackId = ''
    dragClipId = ''
    d.validateSelection()
  }

  // ---- 键盘命令的文档侧入口 ----
  function deleteSelected(): boolean {
    const sel = selection.value
    const track = selectedTrack.value
    if (!sel || !track || track.locked) return false
    d.removeClip(sel.trackId, sel.clipId)
    setNotice('已删除片段')
    return true
  }

  function splitAtPlayhead(): boolean {
    const ok = d.splitSelected(playhead.value)
    setNotice(
      ok ? '已在播放头拆分片段' : '播放头需落在所选片段内部（两侧至少 1 帧）',
      !ok,
    )
    return ok
  }

  function copySelected(): boolean {
    const ok = d.copySelected()
    if (ok) setNotice('已复制片段')
    return ok
  }

  function pasteAtPlayhead(): boolean {
    const ok = d.pasteAt(playhead.value)
    setNotice(ok ? '已粘贴片段' : '没有可粘贴的片段或缺少同类型轨道', !ok)
    return ok
  }

  // ---- 渲染 ----
  let pollTimer: number | undefined
  function stopPolling(): void {
    if (pollTimer !== undefined) {
      window.clearTimeout(pollTimer)
      pollTimer = undefined
    }
  }
  function schedulePoll(): void {
    stopPolling()
    pollTimer = window.setTimeout(() => void pollRender(), 1200)
  }
  async function pollRender(): Promise<void> {
    pollTimer = undefined
    try {
      const st = await timelineApi.renderStatus(docId.value)
      renderStatus.value = st.renderStatus
      renderAssetId.value = st.renderAssetId
      renderError.value = st.renderError
      renderDocRev.value = st.renderDocRev ?? null
      if (st.renderStatus === 'rendering') schedulePoll()
      else if (st.renderStatus === 'ready') setNotice('渲染完成，可下载成片')
      else if (st.renderStatus === 'failed')
        setNotice(`渲染失败：${st.renderError ?? '未知原因'}`, true)
    } catch {
      if (renderStatus.value === 'rendering') schedulePoll()
    }
  }
  async function startRender(): Promise<void> {
    if (renderBusy.value) return
    if (dirty.value) {
      const ok = await save()
      if (!ok) return
    }
    renderBusy.value = true
    try {
      const r = await timelineApi.render(docId.value)
      applyRenderMeta(r.document)
      setNotice('已发起渲染…')
      if (r.document.renderStatus === 'rendering') schedulePoll()
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e), true)
    } finally {
      renderBusy.value = false
    }
  }

  // ---- 交换导出 ----
  async function exportExchange(
    format: 'fcpxml' | 'edl' | 'otio',
  ): Promise<void> {
    if (exporting.value) return
    if (dirty.value) {
      const ok = await save()
      if (!ok) return
    }
    exporting.value = format
    try {
      const r = await timelineApi.exchange(
        docId.value,
        format,
        exportIncludeMedia.value,
      )
      lastExport.value = {
        format,
        name: r.asset.name,
        url: `/api/v1/assets/${r.asset.id}/file?download=1`,
      }
      setNotice(`已生成 ${format.toUpperCase()} 交换包：${r.asset.name}`)
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e), true)
    } finally {
      exporting.value = ''
    }
  }

  // ---- 离开保护 ----
  function onBeforeUnload(e: BeforeUnloadEvent): void {
    if (!dirty.value) return
    e.preventDefault()
    e.returnValue = ''
  }

  onMounted(() => {
    window.addEventListener('beforeunload', onBeforeUnload)
    void load()
  })
  onBeforeUnmount(() => {
    window.removeEventListener('beforeunload', onBeforeUnload)
    pause()
    stopPolling()
  })
  watch(docId, () => {
    void load()
  })

  return {
    projectId,
    docId,
    router,
    projectName,
    docName,
    episodeId,
    runId,
    loading,
    err,
    notice,
    noticeBad,
    saving,
    saveErr,
    conflict,
    assets,
    assetMap,
    mediaAssets,
    playhead,
    playing,
    pxPerSec,
    snapEnabled,
    renderStatus,
    renderAssetId,
    renderError,
    renderDocRev,
    renderStale,
    renderBusy,
    exporting,
    exportIncludeMedia,
    lastExport,
    dragging,
    ...d,
    load,
    loadAssets,
    save,
    reloadAfterConflict,
    renameDoc,
    setNotice,
    play,
    pause,
    togglePlay,
    seek,
    zoomBy,
    setZoom,
    beginClipDrag,
    dragClipBy,
    endClipDrag,
    deleteSelected,
    splitAtPlayhead,
    copySelected,
    pasteAtPlayhead,
    startRender,
    exportExchange,
  }
}
