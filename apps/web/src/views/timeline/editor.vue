<script setup lang="ts">
/**
 * 多轨剪辑器编辑器：顶栏（工程名 / 保存态 / 导出）、左侧工具栏与资源面板、预览监视器、
 * 属性检查器与底部时间轴面板。文档真源是后端 edit_documents 行，保存走乐观并发 rev。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import Icon from '../../components/common/Icon.vue'
import Select from '../../components/common/Select.vue'
import { confirmDialog } from '../../lib/confirm'
import type { Asset, EditTextStyle } from '../../lib/types'
import InspectorPanel from './InspectorPanel.vue'
import PreviewStage from './PreviewStage.vue'
import TimelineAssetsPanel from './TimelineAssetsPanel.vue'
import TimelineCanvas from './TimelineCanvas.vue'
import TimelineCaptionsPanel from './TimelineCaptionsPanel.vue'
import TimelineSettingsPanel from './TimelineSettingsPanel.vue'
import TimelineTextPanel from './TimelineTextPanel.vue'
import TimelineToolbar from './TimelineToolbar.vue'
import TimelineTransitionsPanel from './TimelineTransitionsPanel.vue'
import { useTimelineEditor } from './use-timeline-editor'
import type { EditorFitMode, TextPreset } from './timeline-presets'
import { fmtTimecode } from './timeline-ops'
import './editor.css'
import './editor-panels.css'

type RailTab =
  'media' | 'audio' | 'text' | 'transition' | 'captions' | 'settings'

const RAIL_TABS: Array<{ id: RailTab; label: string; icon: string }> = [
  { id: 'media', label: '媒体素材', icon: 'film' },
  { id: 'audio', label: '音频音乐', icon: 'music' },
  { id: 'text', label: '文字模板', icon: 'doc' },
  { id: 'transition', label: '转场效果', icon: 'wand' },
  { id: 'captions', label: '字幕列表', icon: 'list' },
  { id: 'settings', label: '画布与轨道', icon: 'cog' },
]

const FIT_OPTIONS: Array<{ value: EditorFitMode; label: string }> = [
  { value: 'fit', label: '适应' },
  { value: 'fill', label: '填充' },
]

const ed = useTimelineEditor()
const {
  projectId,
  docName,
  loading,
  err,
  notice,
  noticeBad,
  saving,
  saveErr,
  conflict,
  assets,
  assetMap,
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
  doc,
  fps,
  width,
  height,
  rev,
  dirty,
  totalSec,
  canUndo,
  canRedo,
  selection,
  selectedTrack,
  selectedClip,
  load,
  save,
  reloadAfterConflict,
  renameDoc,
  setNotice,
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
  select,
  clearSelection,
  addTrack,
  removeTrack,
  renameTrack,
  toggleTrackMuted,
  toggleTrackLocked,
  updateClipProps,
  quickAddAsset,
  quickAddText,
  loadAssets,
  pushHistorySnapshot,
  mutateSilent,
  validateSelection,
  undo,
  redo,
} = ed

const railTab = ref<RailTab>('media')
const fitMode = ref<EditorFitMode>('fit')
const exportOpen = ref(false)
const exportWrap = ref<HTMLElement | null>(null)
const timelineRef = ref<InstanceType<typeof TimelineCanvas> | null>(null)
const stagePanel = ref<HTMLElement | null>(null)
const fullscreen = ref(false)

const selectedAsset = computed<Asset | null>(() => {
  const id = selectedClip.value?.assetId
  return id !== null && id !== undefined ? (assetMap.value[id] ?? null) : null
})
const renderFileUrl = computed(() =>
  renderAssetId.value ? `/api/v1/assets/${renderAssetId.value}/file` : '',
)
const renderDownloadUrl = computed(() =>
  renderAssetId.value
    ? `/api/v1/assets/${renderAssetId.value}/file?download=1`
    : '',
)

function fitZoom(): void {
  timelineRef.value?.fitZoom()
}

// ---- 渲染状态（顶栏短词档 + 悬浮整句） ----
const statLabel = computed(() => {
  const s = renderStatus.value
  if (s === 'rendering') return '渲染中'
  if (s === 'ready') return renderStale.value ? '成片已过期' : '已渲染'
  if (s === 'failed') return '渲染失败'
  return '未渲染'
})

const statusText = computed(() => {
  if (renderStatus.value === 'rendering') return '渲染中…'
  if (renderStatus.value === 'ready') {
    if (renderStale.value) {
      return `成片已过期：成片对应 rev ${renderDocRev.value ?? '?'}，当前文档 rev ${rev.value}，可重新渲染`
    }
    return '已渲染：可查看或下载成片'
  }
  if (renderStatus.value === 'failed')
    return `渲染失败：${renderError.value ?? '未知原因'}`
  return '未渲染：打开导出面板发起渲染'
})
const renderButtonText = computed(() => {
  if (renderBusy.value || renderStatus.value === 'rendering') return '渲染中…'
  return renderStale.value ? '重新渲染' : '渲染成片'
})
const exportButtonText = computed(() => {
  if (renderStatus.value === 'rendering' || renderBusy.value) return '渲染中…'
  if (exporting.value) return '导出中…'
  return '导出'
})

function onNameChange(ev: Event): void {
  const v = (ev.target as HTMLInputElement).value
  void renameDoc(v)
}

// ---- 素材与预设一步入轨 ----
function onQuickAddAsset(asset: Asset): void {
  const ok = quickAddAsset(asset, playhead.value)
  setNotice(ok ? `已加入素材「${asset.name}」` : '该素材不能加入时间线', !ok)
}

async function onAssetsUploaded(): Promise<void> {
  await loadAssets()
  setNotice('素材已导入')
}

function onAddTextPreset(preset: TextPreset): void {
  const ok = quickAddText(preset, playhead.value)
  setNotice(ok ? `已添加文字「${preset.name}」` : '无法添加文字片段', !ok)
}

// ---- 转场应用（目标必须是视频片段） ----
function onApplyTransition(type: string): void {
  const sel = selection.value
  if (!sel || !selectedClip.value || selectedTrack.value?.kind !== 'video')
    return
  if (selectedTrack.value.locked) return
  updateClipProps(sel.trackId, sel.clipId, {
    transition: {
      type,
      durSec: selectedClip.value.transition?.durSec ?? 0.5,
    },
  })
  setNotice(`已应用转场：${type}`)
}

function onClearTransition(): void {
  const sel = selection.value
  if (!sel || selectedTrack.value?.locked) return
  updateClipProps(sel.trackId, sel.clipId, { transition: undefined })
  setNotice('已移除转场')
}

function onTransitionDuration(durSec: number): void {
  const sel = selection.value
  const clip = selectedClip.value
  if (!sel || !clip?.transition || selectedTrack.value?.locked) return
  updateClipProps(sel.trackId, sel.clipId, {
    transition: { ...clip.transition, durSec },
  })
}

// ---- 字幕面板 ----
function onCaptionSelect(
  trackId: string,
  clipId: string,
  startSec: number,
): void {
  select(trackId, clipId)
  seek(startSec)
}

function onCaptionText(trackId: string, clipId: string, text: string): void {
  updateClipProps(trackId, clipId, { text })
}

// ---- 检查器 ----
function onInspectorUpdate(patch: Parameters<typeof updateClipProps>[2]): void {
  const sel = selection.value
  if (!sel) return
  if (selectedTrack.value?.locked) return
  updateClipProps(sel.trackId, sel.clipId, patch)
}

// ---- 预览画面内文字摆位/缩放：起手压一次快照，拖动过程静默改写，松手再校验选区 ----
function onBeginTextEdit(): void {
  if (!selection.value || selectedTrack.value?.locked) return
  pushHistorySnapshot()
}

function onUpdateTextStyle(patch: Partial<EditTextStyle>): void {
  const sel = selection.value
  if (!sel || selectedTrack.value?.locked) return
  mutateSilent((d) => {
    const track = d.tracks.find((x) => x.id === sel.trackId)
    const clip = track?.clips.find((x) => x.id === sel.clipId)
    if (!clip) return
    clip.style = { ...(clip.style ?? {}), ...patch }
  })
}

function onEndTextEdit(): void {
  validateSelection()
}

async function onRemoveTrack(trackId: string): Promise<void> {
  const t = ed.findTrack(trackId)
  if (!t) return
  if (t.clips.length > 0) {
    setNotice('轨道仍有片段，先删除片段再移除轨道', true)
    return
  }
  const ok = await confirmDialog({
    title: '移除轨道',
    message: `确认移除空轨道「${t.name}」？`,
    confirmText: '移除',
    danger: true,
  })
  if (ok) removeTrack(trackId)
}

// ---- 预览适配与全屏 ----
function onFitChange(v: string | number | null): void {
  if (v === 'fit' || v === 'fill') fitMode.value = v
}

function onFullscreenChange(): void {
  fullscreen.value =
    !!stagePanel.value && document.fullscreenElement === stagePanel.value
}

function toggleFullscreen(): void {
  const el = stagePanel.value
  if (!el) return
  if (document.fullscreenElement) {
    void document.exitFullscreen()
  } else {
    void el.requestFullscreen?.().catch(() => undefined)
  }
}

// ---- 导出面板 ----
function onRenderFromMenu(): void {
  exportOpen.value = false
  void startRender()
}

function onDocPointerDown(ev: PointerEvent): void {
  if (!exportOpen.value) return
  const wrap = exportWrap.value
  if (wrap && ev.target instanceof Node && wrap.contains(ev.target)) return
  exportOpen.value = false
}

// ---- 键盘 ----
function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  const tag = el.tagName
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    el.isContentEditable
  )
}

function onKeyDown(e: KeyboardEvent): void {
  if (isTypingTarget(e.target)) return
  const mod = e.ctrlKey || e.metaKey
  const key = e.key.toLowerCase()
  if (mod && key === 's') {
    e.preventDefault()
    void save()
    return
  }
  if (mod && key === 'z') {
    e.preventDefault()
    if (e.shiftKey) redo()
    else undo()
    return
  }
  if (mod && key === 'y') {
    e.preventDefault()
    redo()
    return
  }
  if (mod && key === 'c') {
    e.preventDefault()
    copySelected()
    return
  }
  if (mod && key === 'v') {
    e.preventDefault()
    pasteAtPlayhead()
    return
  }
  if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault()
    deleteSelected()
    return
  }
  if (e.key === ' ') {
    e.preventDefault()
    togglePlay()
    return
  }
  if (e.key === 'Escape') {
    if (exportOpen.value) {
      exportOpen.value = false
      return
    }
    clearSelection()
    return
  }
  if (!mod && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    e.preventDefault()
    const step = e.shiftKey ? 1 : 1 / fps.value
    seek(playhead.value + (e.key === 'ArrowRight' ? step : -step))
    return
  }
  if (!mod && e.key === 'Home') {
    e.preventDefault()
    seek(0)
    return
  }
  if (!mod && e.key === 'End') {
    e.preventDefault()
    seek(totalSec.value)
    return
  }
  if (!mod && key === 's') {
    e.preventDefault()
    splitAtPlayhead()
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeyDown)
  document.addEventListener('pointerdown', onDocPointerDown, true)
  document.addEventListener('fullscreenchange', onFullscreenChange)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeyDown)
  document.removeEventListener('pointerdown', onDocPointerDown, true)
  document.removeEventListener('fullscreenchange', onFullscreenChange)
})
</script>

<template>
  <div class="tl-page">
    <header class="tl-topbar panel">
      <RouterLink
        :to="`/projects/${projectId}/timeline`"
        class="tl-back"
        title="返回多轨剪辑列表"
        aria-label="返回多轨剪辑列表"
      >
        <Icon name="arrow-left" :size="15" />
      </RouterLink>
      <input
        class="tl-doc-name"
        :value="docName"
        maxlength="100"
        aria-label="工程名称"
        placeholder="未命名剪辑"
        @change="onNameChange"
      />
      <span class="tl-saved-state" :class="{ dirty }" role="status">{{
        dirty ? '未保存' : '已保存'
      }}</span>
      <button
        v-if="dirty"
        type="button"
        class="btn sm"
        :disabled="saving"
        title="保存文档（Ctrl+S）"
        @click="save"
      >
        <Icon name="check" :size="12" /> {{ saving ? '保存中…' : '保存' }}
      </button>
      <div class="tl-topbar-right">
        <span
          class="pv-stat"
          :class="[renderStatus, { stale: renderStale }]"
          :title="statusText"
          >{{ statLabel }}</span
        >
        <div ref="exportWrap" class="tl-export-wrap">
          <button
            type="button"
            class="btn primary tl-export-btn"
            :aria-expanded="exportOpen"
            aria-haspopup="dialog"
            title="导出成片或剪辑工程"
            @click="exportOpen = !exportOpen"
          >
            <Icon name="upload" :size="14" /> {{ exportButtonText }}
          </button>
          <div
            v-if="exportOpen"
            class="tl-export-pop panel"
            role="dialog"
            aria-label="导出"
          >
            <div class="tl-export-head">
              <span
                class="pv-stat"
                :class="[renderStatus, { stale: renderStale }]"
                >{{ statLabel }}</span
              >
              <span class="tl-export-hint">{{ statusText }}</span>
            </div>
            <button
              type="button"
              class="btn primary tl-export-render"
              :disabled="renderBusy || renderStatus === 'rendering'"
              @click="onRenderFromMenu"
            >
              <Icon name="bolt" :size="14" /> {{ renderButtonText }}
            </button>
            <div
              v-if="renderStatus === 'ready' && renderAssetId"
              class="tl-export-links"
            >
              <a
                class="btn sm"
                :href="renderFileUrl"
                target="_blank"
                rel="noopener"
              >
                <Icon name="external" :size="12" /> 查看成片
              </a>
              <a
                class="btn sm"
                :href="renderDownloadUrl"
                :title="
                  renderStale ? '下载上一版成片（文档已修改）' : '下载成片'
                "
              >
                <Icon name="download" :size="12" /> 下载成片
              </a>
            </div>
            <div class="tl-export-sep" />
            <span class="pv-cap">剪辑工程交换</span>
            <label class="tl-inline-check">
              <input v-model="exportIncludeMedia" type="checkbox" />
              包含媒体文件
            </label>
            <div class="tl-export-links">
              <button
                type="button"
                class="btn sm"
                :disabled="!!exporting"
                @click="exportExchange('fcpxml')"
              >
                {{ exporting === 'fcpxml' ? '导出中…' : 'FCPXML' }}
              </button>
              <button
                type="button"
                class="btn sm"
                :disabled="!!exporting"
                @click="exportExchange('edl')"
              >
                {{ exporting === 'edl' ? '导出中…' : 'EDL' }}
              </button>
              <button
                type="button"
                class="btn sm"
                :disabled="!!exporting"
                @click="exportExchange('otio')"
              >
                {{ exporting === 'otio' ? '导出中…' : 'OTIO' }}
              </button>
              <a
                v-if="lastExport"
                class="btn sm"
                :href="lastExport.url"
                :title="lastExport.name"
              >
                <Icon name="download" :size="12" />
                {{ lastExport.format.toUpperCase() }}
              </a>
            </div>
          </div>
        </div>
      </div>
    </header>

    <div
      v-if="notice"
      class="banner"
      :class="noticeBad ? 'bad' : 'ok'"
      role="status"
    >
      <Icon :name="noticeBad ? 'alert' : 'check'" :size="14" />
      <span class="banner-text">{{ notice }}</span>
      <button type="button" class="btn sm" @click="notice = ''">
        <Icon name="x" :size="12" /> 关闭
      </button>
    </div>

    <div v-if="saveErr" class="banner bad" role="alert">
      <Icon name="alert" :size="14" />
      <span class="banner-text">保存失败：{{ saveErr }}</span>
      <button
        v-if="conflict"
        type="button"
        class="btn sm"
        @click="reloadAfterConflict"
      >
        重新加载文档
      </button>
      <button type="button" class="btn sm" @click="save">重试保存</button>
    </div>

    <div v-if="err" class="err-text">
      {{ err }}
      <button type="button" class="btn sm" @click="load">重试</button>
    </div>

    <div v-if="loading && !doc" class="empty">加载中…</div>

    <template v-else-if="doc">
      <div class="tl-body">
        <nav class="tl-rail" aria-label="剪辑工具">
          <button
            v-for="tab in RAIL_TABS"
            :key="tab.id"
            type="button"
            class="tl-rail-btn"
            :class="{ active: railTab === tab.id }"
            :aria-pressed="railTab === tab.id"
            :title="tab.label"
            :aria-label="tab.label"
            @click="railTab = tab.id"
          >
            <Icon :name="tab.icon" :size="17" />
          </button>
        </nav>

        <section class="tl-side panel">
          <TimelineAssetsPanel
            v-if="railTab === 'media'"
            :project-id="projectId"
            :assets="assets"
            @add="onQuickAddAsset"
            @uploaded="onAssetsUploaded"
          />
          <TimelineAssetsPanel
            v-else-if="railTab === 'audio'"
            :project-id="projectId"
            :assets="assets"
            mode="audio"
            @add="onQuickAddAsset"
            @uploaded="onAssetsUploaded"
          />
          <TimelineTextPanel
            v-else-if="railTab === 'text'"
            @add="onAddTextPreset"
          />
          <TimelineTransitionsPanel
            v-else-if="railTab === 'transition'"
            :clip="selectedClip"
            :track="selectedTrack"
            @apply="onApplyTransition"
            @clear="onClearTransition"
            @duration="onTransitionDuration"
          />
          <TimelineCaptionsPanel
            v-else-if="railTab === 'captions'"
            :doc="doc"
            :selection="selection"
            @select="onCaptionSelect"
            @update-text="onCaptionText"
          />
          <TimelineSettingsPanel
            v-else
            :doc="doc"
            :width="width"
            :height="height"
            :fps="fps"
            :rev="rev"
            :total-sec="totalSec"
            @add-track="addTrack"
            @remove-track="onRemoveTrack"
            @toggle-mute="toggleTrackMuted"
            @toggle-lock="toggleTrackLocked"
          />
        </section>

        <section ref="stagePanel" class="tl-stage-col panel">
          <PreviewStage
            :doc="doc"
            :width="width"
            :height="height"
            :playhead="playhead"
            :playing="playing"
            :assets="assetMap"
            :fit="fitMode"
            :selection="selection"
            :begin-text-edit="onBeginTextEdit"
            :update-text-style="onUpdateTextStyle"
            :end-text-edit="onEndTextEdit"
            @select-text="select"
            @clear-selection="clearSelection"
          />
          <div class="pv-controls">
            <div class="pv-time">
              <span class="pv-time-cur">{{ fmtTimecode(playhead, fps) }}</span>
              <span class="pv-time-sep">/</span>
              <span class="pv-time-total">{{
                fmtTimecode(totalSec, fps)
              }}</span>
            </div>
            <div class="pv-transport">
              <button
                type="button"
                class="pv-play"
                :title="playing ? '暂停（空格）' : '播放（空格）'"
                :aria-label="playing ? '暂停' : '播放'"
                @click="togglePlay"
              >
                <Icon :name="playing ? 'pause' : 'play'" :size="16" />
              </button>
            </div>
            <div class="pv-controls-right">
              <div class="pv-fit">
                <Select
                  :model-value="fitMode"
                  :options="FIT_OPTIONS"
                  aria-label="画面适配"
                  @change="onFitChange"
                />
              </div>
              <button
                type="button"
                class="pv-fs"
                :title="fullscreen ? '退出全屏' : '全屏预览'"
                :aria-label="fullscreen ? '退出全屏' : '全屏预览'"
                @click="toggleFullscreen"
              >
                <Icon :name="fullscreen ? 'collapse' : 'expand'" :size="16" />
              </button>
            </div>
          </div>
        </section>

        <InspectorPanel
          :track="selectedTrack"
          :clip="selectedClip"
          :asset="selectedAsset"
          :fps="fps"
          :canvas-width="width"
          :canvas-height="height"
          @update-props="onInspectorUpdate"
          @split="splitAtPlayhead"
          @delete-clip="deleteSelected"
          @copy="copySelected"
        />
      </div>

      <section class="tl-bottom panel">
        <TimelineToolbar
          :can-undo="canUndo"
          :can-redo="canRedo"
          :can-edit-selection="!!selection && !selectedTrack?.locked"
          :has-selection="!!selection"
          :snap-enabled="snapEnabled"
          :px-per-sec="pxPerSec"
          @undo="undo"
          @redo="redo"
          @split="splitAtPlayhead"
          @copy="copySelected"
          @paste="pasteAtPlayhead"
          @remove="deleteSelected"
          @scene-settings="railTab = 'settings'"
          @toggle-snap="snapEnabled = !snapEnabled"
          @fit-zoom="fitZoom"
          @zoom-by="zoomBy"
          @set-zoom="setZoom"
        />

        <TimelineCanvas
          ref="timelineRef"
          class="tl-canvas-inner"
          :doc="doc"
          :fps="fps"
          :assets="assetMap"
          :playhead="playhead"
          :playing="playing"
          :px-per-sec="pxPerSec"
          :selection="selection"
          :dragging="dragging"
          :begin-clip-drag="beginClipDrag"
          :drag-clip-by="dragClipBy"
          :end-clip-drag="endClipDrag"
          @select="select"
          @clear-selection="clearSelection"
          @seek="seek"
          @fit-zoom="setZoom"
          @add-track="addTrack"
          @remove-track="onRemoveTrack"
          @rename-track="renameTrack"
          @toggle-mute="toggleTrackMuted"
          @toggle-lock="toggleTrackLocked"
        />
      </section>
    </template>
  </div>
</template>
