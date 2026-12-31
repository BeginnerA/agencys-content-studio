<script setup lang="ts">
/**
 * 3D 导演台视口叠加层：机位取景框、导演视角下的镜头预览小窗与角色名称浮标、
 * 视角工具（镜头预览开关 / 重置视角）以及最近渲染图入口。只负责展示与上抛意图，不碰渲染状态。
 */
import { computed } from 'vue'
import Icon from '../../components/common/Icon.vue'
import ShortcutGuide from '../../components/common/ShortcutGuide.vue'
import type { Stage3dCamera } from '../../lib/types'
import { STAGE3D_GUIDE } from './stage3d-guide'
import type { Stage3dAspectKey } from './stage3d-presets'
import type { Stage3dLabelPoint, Stage3dRect } from './use-stage3d-engine'

const props = defineProps<{
  cameraView: boolean
  pipOn: boolean
  activeCamera: Stage3dCamera | null
  aspect: Stage3dAspectKey
  frameBox: Stage3dRect
  pipBox: Stage3dRect
  labels: Stage3dLabelPoint[]
  lastRender: { id: number; name: string; url: string } | null
  /** 姿势页签打开且有骨架：提示可直接在画布上拖拽关节 */
  poseHint: boolean
}>()

const emit = defineEmits<{
  'enter-camera-view': []
  'close-pip': []
  'toggle-pip': []
  'reset-view': []
}>()

function rectStyle(r: Stage3dRect): Record<string, string> {
  return {
    left: `${r.x}px`,
    top: `${r.y}px`,
    width: `${r.w}px`,
    height: `${r.h}px`,
  }
}

const frameStyle = computed(() => rectStyle(props.frameBox))
const pipStyle = computed(() => rectStyle(props.pipBox))
const pipCloseStyle = computed(() => ({
  left: `${props.pipBox.x + props.pipBox.w - 24}px`,
  top: `${props.pipBox.y + 6}px`,
}))
</script>

<template>
  <template v-if="cameraView">
    <div class="frame-mask" aria-hidden="true">
      <div class="frame-box" :style="frameStyle" />
    </div>
    <div v-if="activeCamera" class="view-badge">
      机位视角 · {{ activeCamera.name }}（fov {{ activeCamera.fov }}° ·
      {{ aspect }}）
    </div>
  </template>

  <template v-else>
    <div
      v-for="p in labels"
      :key="p.id"
      class="actor-label"
      :style="{ left: `${p.x}px`, top: `${p.y}px` }"
    >
      {{ p.name }}
    </div>

    <template v-if="pipOn && activeCamera">
      <div
        class="pip-frame"
        :style="pipStyle"
        role="button"
        tabindex="0"
        :title="`镜头预览（${activeCamera.name}）：点击进入机位视角`"
        @click="emit('enter-camera-view')"
        @keydown.enter="emit('enter-camera-view')"
      >
        <span class="pip-title">镜头预览 · {{ activeCamera.name }}</span>
      </div>
      <button
        type="button"
        class="pip-close"
        :style="pipCloseStyle"
        title="收起小窗预览"
        aria-label="收起小窗预览"
        @click="emit('close-pip')"
      >
        <Icon name="x" :size="11" />
      </button>
    </template>
    <div v-if="poseHint" class="pose-hint" role="status">
      拖拽骨架关节点编辑姿势：左右＝转身 · 上下＝前后倾 · 按住 Shift＝侧倾
    </div>
  </template>

  <div class="vp-tools" role="group" aria-label="视口工具">
    <template v-if="!cameraView">
      <button
        type="button"
        class="vp-tool"
        :class="{ on: pipOn }"
        :title="pipOn ? '收起镜头预览小窗' : '显示镜头预览小窗'"
        @click="emit('toggle-pip')"
      >
        {{ pipOn ? '收起预览' : '镜头预览' }}
      </button>
      <button
        type="button"
        class="vp-tool"
        title="把导演视角复位到默认机位（F）"
        @click="emit('reset-view')"
      >
        重置视角
      </button>
    </template>
    <ShortcutGuide
      :groups="STAGE3D_GUIDE"
      title="3D 导演台操作"
      subtitle="鼠标 + 快捷键速查"
      drop="up"
      align="left"
    />
  </div>

  <a
    v-if="lastRender"
    class="last-render"
    :href="`/api/v1/assets/${lastRender.id}/file`"
    target="_blank"
    rel="noopener"
    title="打开最近渲染图"
  >
    <img :src="lastRender.url" alt="最近渲染图" />
    <span>最近渲染：{{ lastRender.name }}</span>
  </a>
</template>

<style scoped>
.frame-mask {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.frame-box {
  position: absolute;
  box-sizing: border-box;
  border: 1px solid rgb(255 255 255 / 40%);
  box-shadow: 0 0 0 9999px #0b1020;
}

.view-badge {
  position: absolute;
  top: 10px;
  left: 10px;
  padding: 4px 9px;
  border-radius: 7px;
  background: rgb(10 14 25 / 78%);
  border: 1px solid var(--border-strong);
  color: var(--warn);
  font-size: 12px;
  pointer-events: none;
}

.actor-label {
  position: absolute;
  transform: translate(-50%, -100%);
  padding: 2px 7px;
  border-radius: 6px;
  background: rgb(10 14 25 / 78%);
  border: 1px solid var(--border-strong);
  color: var(--text);
  font-size: 11.5px;
  white-space: nowrap;
  pointer-events: none;
}

.pip-frame {
  position: absolute;
  box-sizing: border-box;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  box-shadow: 0 6px 18px rgb(0 0 0 / 45%);
  background: transparent;
  cursor: pointer;
}

.pip-frame:hover,
.pip-frame:focus-visible {
  border-color: var(--warn);
  outline: none;
}

.pip-title {
  position: absolute;
  left: 6px;
  top: 6px;
  padding: 2px 6px;
  border-radius: 5px;
  background: rgb(10 14 25 / 78%);
  color: var(--warn);
  font-size: 11px;
  white-space: nowrap;
  pointer-events: none;
}

.pip-close {
  position: absolute;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border-radius: 5px;
  border: 1px solid var(--border-strong);
  background: rgb(10 14 25 / 82%);
  color: var(--text-2);
  cursor: pointer;
}

.pip-close:hover {
  color: var(--bad);
  border-color: var(--bad);
}

.pose-hint {
  position: absolute;
  left: 50%;
  /* 抬到左下角视口工具条之上，避免横长的提示盖住「重置视角 / ?」 */
  bottom: 48px;
  transform: translateX(-50%);
  padding: 4px 10px;
  border-radius: 7px;
  background: rgb(10 14 25 / 78%);
  border: 1px solid var(--border-strong);
  color: var(--text-2);
  font-size: 11.5px;
  white-space: nowrap;
  pointer-events: none;
}

.vp-tools {
  position: absolute;
  left: 10px;
  bottom: 10px;
  display: flex;
  gap: 4px;
  padding: 3px;
  border-radius: 8px;
  background: rgb(10 14 25 / 78%);
  border: 1px solid var(--border-strong);
}

.vp-tool {
  padding: 3px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-2);
  font-size: 11.5px;
  cursor: pointer;
}

.vp-tool:hover {
  color: var(--text);
  background: var(--hover);
}

.vp-tool.on {
  background: var(--accent-weak);
  color: var(--text);
}

.last-render {
  position: absolute;
  right: 10px;
  bottom: 10px;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 5px 8px;
  border-radius: 8px;
  background: rgb(10 14 25 / 82%);
  border: 1px solid var(--border-strong);
  color: var(--text);
  font-size: 11.5px;
  text-decoration: none;
}

.last-render img {
  width: 54px;
  height: 32px;
  object-fit: cover;
  border-radius: 4px;
  display: block;
}
</style>
