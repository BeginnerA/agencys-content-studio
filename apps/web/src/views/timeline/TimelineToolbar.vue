<script setup lang="ts">
/**
 * 时间轴面板顶部工具条：撤销/重做、片段编辑（拆分/复制/粘贴/删除）、主场景入口
 * 与右侧磁吸/缩放控件。所有动作通过事件上抛，由编辑器统一走文档历史与确认弹窗。
 */
import Icon from '../../components/common/Icon.vue'
import RangeField from '../../components/common/RangeField.vue'

defineProps<{
  canUndo: boolean
  canRedo: boolean
  canEditSelection: boolean
  hasSelection: boolean
  snapEnabled: boolean
  pxPerSec: number
}>()

const emit = defineEmits<{
  undo: []
  redo: []
  split: []
  copy: []
  paste: []
  remove: []
  sceneSettings: []
  toggleSnap: []
  fitZoom: []
  zoomBy: [factor: number]
  setZoom: [px: number]
}>()
</script>

<template>
  <div class="tl-tbar">
    <div class="tl-tbar-left">
      <button
        type="button"
        class="tl-tbar-btn"
        :disabled="!canUndo"
        title="撤销（Ctrl+Z）"
        aria-label="撤销"
        @click="emit('undo')"
      >
        <Icon name="undo" :size="15" />
      </button>
      <button
        type="button"
        class="tl-tbar-btn"
        :disabled="!canRedo"
        title="重做（Ctrl+Shift+Z）"
        aria-label="重做"
        @click="emit('redo')"
      >
        <Icon name="redo" :size="15" />
      </button>
      <span class="tl-tbar-sep" />
      <button
        type="button"
        class="tl-tbar-btn"
        :disabled="!canEditSelection"
        title="在播放头拆分所选片段（S）"
        aria-label="拆分所选片段"
        @click="emit('split')"
      >
        <Icon name="crop" :size="15" />
      </button>
      <button
        type="button"
        class="tl-tbar-btn"
        :disabled="!hasSelection"
        title="复制所选片段（Ctrl+C）"
        aria-label="复制所选片段"
        @click="emit('copy')"
      >
        <Icon name="copy" :size="15" />
      </button>
      <button
        type="button"
        class="tl-tbar-btn"
        title="粘贴到播放头（Ctrl+V）"
        aria-label="粘贴片段"
        @click="emit('paste')"
      >
        <Icon name="clipboard" :size="15" />
      </button>
      <button
        type="button"
        class="tl-tbar-btn tl-tbar-del"
        :disabled="!canEditSelection"
        title="删除所选片段（Delete）"
        aria-label="删除所选片段"
        @click="emit('remove')"
      >
        <Icon name="trash" :size="15" />
      </button>
    </div>

    <button
      type="button"
      class="tl-scene"
      title="打开画布与轨道设置"
      @click="emit('sceneSettings')"
    >
      <span>主场景</span>
      <span class="tl-scene-sep" />
      <Icon name="layers" :size="14" />
    </button>

    <div class="tl-tbar-right">
      <button
        type="button"
        class="tl-tbar-btn"
        :class="{ active: snapEnabled }"
        :aria-pressed="snapEnabled"
        title="磁吸对齐（拖拽片段吸附到相邻边界）"
        aria-label="磁吸对齐"
        @click="emit('toggleSnap')"
      >
        <Icon name="magnet" :size="15" />
      </button>
      <button
        type="button"
        class="tl-tbar-btn"
        title="缩放以适应整个时间轴"
        aria-label="适应全部时间轴"
        @click="emit('fitZoom')"
      >
        <Icon name="arrange" :size="15" />
      </button>
      <span class="tl-tbar-sep" />
      <button
        type="button"
        class="tl-tbar-btn"
        title="缩小时间轴"
        aria-label="缩小时间轴"
        @click="emit('zoomBy', 0.8)"
      >
        <Icon name="zoom-out" :size="15" />
      </button>
      <div class="tl-zoom">
        <RangeField
          :model-value="pxPerSec"
          :min="10"
          :max="300"
          :step="5"
          aria-label="时间轴缩放"
          @update:model-value="emit('setZoom', $event)"
        />
      </div>
      <button
        type="button"
        class="tl-tbar-btn"
        title="放大时间轴"
        aria-label="放大时间轴"
        @click="emit('zoomBy', 1.25)"
      >
        <Icon name="zoom-in" :size="15" />
      </button>
    </div>
  </div>
</template>
