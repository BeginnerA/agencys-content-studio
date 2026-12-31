<script setup lang="ts">
/**
 * 画布左侧悬浮快捷轨道：高频动作一键直达（节点直接建在视口中心附近）。
 * 完整「新建节点」目录不在这里——由双击画布空白处弹出（CanvasNodeMenu），避免同一批入口摆两处。
 * 3D 导演台先选舞台（或新建舞台）再落成画布节点。
 */
import { computed } from 'vue'
import Icon from '../../components/common/Icon.vue'
import type { NodePreset } from './use-canvas-commands'

const props = defineProps<{
  canAdd: boolean
}>()

const emit = defineEmits<{
  add: [preset: NodePreset]
  picker: [kind: 'image' | 'video' | 'audio' | 'entity']
  stage3d: []
  upload: []
}>()

const addReason = computed(() => (props.canAdd ? '' : '请先新建或选择画布'))
function add(preset: NodePreset): void {
  if (!props.canAdd) return
  emit('add', preset)
}
function picker(kind: 'image' | 'video' | 'audio' | 'entity'): void {
  if (!props.canAdd) return
  emit('picker', kind)
}
</script>

<template>
  <div class="cb-rail-wrap">
    <nav class="cb-rail" aria-label="快速新建节点与素材">
      <button
        type="button"
        class="cb-rail-btn"
        :disabled="!canAdd"
        :title="canAdd ? '文本节点' : addReason"
        aria-label="新建文本节点"
        @click="add('text')"
      >
        <Icon name="type" :size="18" />
      </button>
      <button
        type="button"
        class="cb-rail-btn"
        :disabled="!canAdd"
        :title="canAdd ? '图片生成' : addReason"
        aria-label="新建图片生成节点"
        @click="add('image')"
      >
        <Icon name="photo" :size="18" />
      </button>
      <button
        type="button"
        class="cb-rail-btn"
        :disabled="!canAdd"
        :title="canAdd ? '视频生成' : addReason"
        aria-label="新建视频生成节点"
        @click="add('video')"
      >
        <Icon name="video" :size="18" />
      </button>
      <button
        type="button"
        class="cb-rail-btn"
        :disabled="!canAdd"
        :title="canAdd ? '音频配音' : addReason"
        aria-label="新建音频生成节点"
        @click="add('audio')"
      >
        <Icon name="speaker-wave" :size="18" />
      </button>
      <button
        type="button"
        class="cb-rail-btn"
        :disabled="!canAdd"
        :title="canAdd ? '音视频合成' : addReason"
        aria-label="新建音视频合成节点"
        @click="add('compose')"
      >
        <Icon name="film" :size="18" />
      </button>
      <button
        type="button"
        class="cb-rail-btn"
        :disabled="!canAdd"
        :title="canAdd ? '从主体库选择并加入画布' : addReason"
        aria-label="从主体库选择"
        @click="picker('entity')"
      >
        <Icon name="users" :size="18" />
      </button>

      <span class="cb-rail-div" aria-hidden="true" />

      <button
        type="button"
        class="cb-rail-btn"
        :disabled="!canAdd"
        :title="canAdd ? '3D 导演台' : addReason"
        aria-label="3D 导演台"
        @click="emit('stage3d')"
      >
        <Icon name="cube" :size="18" />
      </button>

      <span class="cb-rail-div" aria-hidden="true" />

      <button
        type="button"
        class="cb-rail-btn"
        :disabled="!canAdd"
        :title="canAdd ? '从资产库选择' : addReason"
        aria-label="从资产库选择"
        @click="picker('image')"
      >
        <Icon name="folder" :size="18" />
      </button>
      <button
        type="button"
        class="cb-rail-btn"
        :disabled="!canAdd"
        :title="canAdd ? '本地上传文件' : addReason"
        aria-label="本地上传文件"
        @click="emit('upload')"
      >
        <Icon name="upload" :size="18" />
      </button>
    </nav>
  </div>
</template>

<style scoped>
.cb-rail-wrap {
  position: absolute;
  left: 16px;
  top: 50%;
  z-index: 15;
  transform: translateY(-50%);
}

.cb-rail {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  width: 52px;
  padding: 6px;
  background: color-mix(in srgb, var(--panel) 94%, transparent);
  border: 1px solid var(--border);
  border-radius: 26px;
  box-shadow: var(--shadow-lg);
  backdrop-filter: blur(14px);
}

.cb-rail-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  padding: 0;
  border: none;
  border-radius: 12px;
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  text-decoration: none;
  transition:
    background 0.15s ease,
    color 0.15s ease;
}

.cb-rail-btn:hover:not(:disabled),
.cb-rail-btn:focus-visible {
  background: var(--raised);
  color: var(--text);
  text-decoration: none;
}

.cb-rail-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.cb-rail-div {
  width: 22px;
  height: 1px;
  margin: 4px 0;
  background: var(--border);
}

@media (max-height: 640px) {
  .cb-rail-wrap {
    top: 72px;
    transform: none;
  }
}

@media (pointer: coarse) {
  .cb-rail-btn {
    width: 44px;
    height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .cb-rail-btn {
    transition: none;
  }
}
</style>
