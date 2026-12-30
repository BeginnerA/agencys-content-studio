<script setup lang="ts">
/**
 * 多轨剪辑器编辑器：顶部工具栏（撤销/保存/渲染/导出）、预览与属性面板、下方时间轴画布。
 * 文档真源是后端 edit_documents 行；保存走乐观并发 rev，冲突时提示重新加载。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import Icon from '../../components/common/Icon.vue'
import RangeField from '../../components/common/RangeField.vue'
import { confirmDialog } from '../../lib/confirm'
import type { Asset } from '../../lib/types'
import AssetPickerModal from './AssetPickerModal.vue'
import InspectorPanel from './InspectorPanel.vue'
import PreviewStage from './PreviewStage.vue'
import TimelineCanvas from './TimelineCanvas.vue'
import { useTimelineEditor } from './use-timeline-editor'
import { fmtShortTime } from './timeline-ops'
import './editor.css'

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
  mediaAssets,
  playhead,
  playing,
  pxPerSec,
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
  addAssetClip,
  addTextClip,
  updateClipProps,
  findTrack,
  undo,
  redo,
} = ed

const pickerTrackId = ref<string | null>(null)
const pickerTrack = computed(() =>
  pickerTrackId.value ? findTrack(pickerTrackId.value) : null,
)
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
const timelineRef = ref<InstanceType<typeof TimelineCanvas> | null>(null)

function fitZoom(): void {
  timelineRef.value?.fitZoom()
}

const statusText = computed(() => {
  if (renderStatus.value === 'rendering') return '渲染中…'
  if (renderStatus.value === 'ready') {
    if (renderStale.value) {
      return `成片已过期：成片对应 rev ${renderDocRev.value ?? '?'}，当前文档 rev ${rev.value}，可重新渲染`
    }
    return '渲染完成'
  }
  if (renderStatus.value === 'failed')
    return `渲染失败：${renderError.value ?? '未知原因'}`
  return '尚未渲染'
})
const renderButtonText = computed(() => {
  if (renderBusy.value || renderStatus.value === 'rendering') return '渲染中…'
  return renderStale.value ? '重新渲染' : '渲染成片'
})

function onNameChange(ev: Event): void {
  const v = (ev.target as HTMLInputElement).value
  void renameDoc(v)
}

function openPicker(trackId: string): void {
  pickerTrackId.value = trackId
}

function onPickAsset(asset: Asset): void {
  const trackId = pickerTrackId.value
  if (!trackId) return
  const ok = addAssetClip(trackId, asset, playhead.value)
  setNotice(
    ok ? `已加入素材「${asset.name}」` : '该素材类型不能放入此轨道',
    !ok,
  )
}

function onAddText(trackId: string): void {
  const ok = addTextClip(trackId, playhead.value)
  if (!ok) setNotice('该轨不是字幕轨', true)
}

async function onRemoveTrack(trackId: string): Promise<void> {
  const t = findTrack(trackId)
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

function onInspectorUpdate(patch: Parameters<typeof updateClipProps>[2]): void {
  const sel = selection.value
  if (!sel) return
  if (selectedTrack.value?.locked) return
  updateClipProps(sel.trackId, sel.clipId, patch)
}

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

onMounted(() => window.addEventListener('keydown', onKeyDown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeyDown))
</script>

<template>
  <div class="tl-page">
    <div class="tl-topbar panel">
      <RouterLink :to="`/projects/${projectId}/timeline`" class="back tl-back">
        <Icon name="arrow-left" :size="14" /> 多轨剪辑
      </RouterLink>
      <input
        class="tl-doc-name"
        :value="docName"
        maxlength="100"
        aria-label="文档名称"
        placeholder="未命名剪辑"
        @change="onNameChange"
      />
      <div class="tl-tools">
        <button
          type="button"
          class="btn sm tl-tool"
          :disabled="!canUndo"
          title="撤销（Ctrl+Z）"
          aria-label="撤销"
          @click="undo"
        >
          <Icon name="undo" :size="14" />
        </button>
        <button
          type="button"
          class="btn sm tl-tool"
          :disabled="!canRedo"
          title="重做（Ctrl+Shift+Z）"
          aria-label="重做"
          @click="redo"
        >
          <Icon name="redo" :size="14" />
        </button>
        <button
          type="button"
          class="btn sm"
          :disabled="!selection || selectedTrack?.locked"
          title="在播放头拆分所选片段（S）"
          @click="splitAtPlayhead"
        >
          <Icon name="crop" :size="14" /> 拆分
        </button>
        <button
          type="button"
          class="btn sm tl-tool tl-del"
          :disabled="!selection || selectedTrack?.locked"
          title="删除所选片段（Delete）"
          aria-label="删除所选片段"
          @click="deleteSelected"
        >
          <Icon name="trash" :size="14" />
        </button>
        <span class="tl-sep" />
        <!-- 响亮位跟着「下一步该做什么」走：有未保存改动时是保存，否则是渲染成片 -->
        <button
          v-if="dirty"
          type="button"
          class="btn primary sm"
          :disabled="saving"
          title="保存文档（Ctrl+S）"
          @click="save"
        >
          <Icon name="check" :size="14" />
          {{ saving ? '保存中…' : '保存' }}
        </button>
        <span v-else class="tl-saved" role="status">
          <Icon name="check" :size="12" /> 已保存
        </span>
        <button
          type="button"
          :class="dirty ? 'btn sm' : 'btn primary sm'"
          :disabled="renderBusy || renderStatus === 'rendering'"
          title="按当前文档渲染多轨成片"
          @click="startRender"
        >
          <Icon name="bolt" :size="14" />
          {{ renderButtonText }}
        </button>
        <a
          v-if="renderStatus === 'ready' && renderAssetId"
          class="btn sm"
          :href="renderDownloadUrl"
          :title="renderStale ? '下载上一版成片（文档已修改）' : '下载成片'"
        >
          <Icon name="download" :size="13" /> 下载
        </a>
      </div>
    </div>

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
      <div class="tl-main">
        <div class="tl-preview-col panel">
          <PreviewStage
            :doc="doc"
            :width="width"
            :height="height"
            :playhead="playhead"
            :playing="playing"
            :assets="assetMap"
          />
          <div class="tl-transport">
            <button
              type="button"
              class="btn sm"
              :title="playing ? '暂停（空格）' : '播放（空格）'"
              @click="togglePlay"
            >
              <Icon :name="playing ? 'stop' : 'play'" :size="13" />
              {{ playing ? '暂停' : '播放' }}
            </button>
            <span class="tl-time"
              >{{ fmtShortTime(playhead) }} / {{ fmtShortTime(totalSec) }}</span
            >
            <div class="tl-zoom">
              <button
                type="button"
                class="btn sm"
                aria-label="缩小时间轴"
                @click="zoomBy(0.8)"
              >
                <Icon name="zoom-out" :size="13" />
              </button>
              <RangeField
                :model-value="pxPerSec"
                :min="10"
                :max="300"
                :step="5"
                aria-label="时间轴缩放"
                @update:model-value="setZoom"
              />
              <button
                type="button"
                class="btn sm"
                aria-label="放大时间轴"
                @click="zoomBy(1.25)"
              >
                <Icon name="zoom-in" :size="13" />
              </button>
              <button
                type="button"
                class="btn sm"
                title="缩放以适应整个时间轴"
                aria-label="适应全部时间轴"
                @click="fitZoom"
              >
                <Icon name="arrange" :size="13" />
              </button>
            </div>
          </div>
          <div class="tl-render-line" :class="{ stale: renderStale }">
            <span class="muted">{{ statusText }}</span>
            <a
              v-if="renderStatus === 'ready' && renderAssetId"
              :href="renderFileUrl"
              target="_blank"
              rel="noopener"
              class="btn sm"
            >
              <Icon name="external" :size="12" /> 查看成片
            </a>
          </div>
          <div class="tl-export">
            <span class="muted">剪辑工程导出：</span>
            <label class="tl-inline-check">
              <input v-model="exportIncludeMedia" type="checkbox" /> 含媒体
            </label>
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

      <TimelineCanvas
        ref="timelineRef"
        class="tl-canvas-panel panel"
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
        @pick-asset="openPicker"
        @add-text="onAddText"
        @add-track="addTrack"
        @remove-track="onRemoveTrack"
        @rename-track="renameTrack"
        @toggle-mute="toggleTrackMuted"
        @toggle-lock="toggleTrackLocked"
      />
    </template>

    <AssetPickerModal
      v-if="pickerTrack && pickerTrackId"
      :assets="mediaAssets"
      :track-name="pickerTrack.name"
      :track-kind="pickerTrack.kind"
      @close="pickerTrackId = null"
      @select="onPickAsset"
    />
  </div>
</template>
