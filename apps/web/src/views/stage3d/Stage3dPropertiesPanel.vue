<script setup lang="ts">
/**
 * 3D 导演台右侧「属性」面板：按选中对象切换角色 / 机位 / 环境表单。
 * 表单读写都在各子件里直接落到舞台文档；增删、预设切换与画幅切换由这里转抛给编辑器。
 */
import { ref, watch } from 'vue'
import Icon from '../../components/common/Icon.vue'
import type {
  Stage3dActor,
  Stage3dCamera,
  Stage3dDoc,
  Stage3dLight,
  Stage3dModelAsset,
} from '../../lib/types'
import type { Stage3dAspectKey, Stage3dEnvPresetKey } from './stage3d-presets'
import Stage3dActorProps from './Stage3dActorProps.vue'
import Stage3dCameraProps from './Stage3dCameraProps.vue'
import Stage3dEnvProps from './Stage3dEnvProps.vue'

const props = defineProps<{
  doc: Stage3dDoc
  selectedActor: Stage3dActor | null
  selectedCamera: Stage3dCamera | null
  models: Stage3dModelAsset[]
  envPreset: Stage3dEnvPresetKey
  envPresetOptions: Array<{ value: Stage3dEnvPresetKey; label: string }>
  aspect: Stage3dAspectKey
  aspectOptions: Array<{
    value: Stage3dAspectKey
    label: string
    detail?: string
  }>
}>()

const emit = defineEmits<{
  'model-change': [actor: Stage3dActor, value: string]
  'duplicate-actor': [id: string]
  'remove-actor': [id: string]
  'set-active-camera': [id: string]
  'use-preview': []
  'remove-camera': [id: string]
  'aspect-change': [key: Stage3dAspectKey]
  'apply-env-preset': [key: Stage3dEnvPresetKey]
  'add-light': [type: Stage3dLight['type']]
  'remove-light': [index: number]
  'pose-mode': [on: boolean]
  'open-pose-presets': []
}>()

const collapsed = ref(false)

function onModelChange(actor: Stage3dActor, value: string): void {
  emit('model-change', actor, value)
}

function onDuplicateActor(id: string): void {
  emit('duplicate-actor', id)
}

function onRemoveActor(id: string): void {
  emit('remove-actor', id)
}

function onSetActiveCamera(): void {
  if (props.selectedCamera) emit('set-active-camera', props.selectedCamera.id)
}

function onRemoveCamera(): void {
  if (props.selectedCamera) emit('remove-camera', props.selectedCamera.id)
}

function onUsePreview(): void {
  emit('use-preview')
}

function onAspectChange(key: Stage3dAspectKey): void {
  emit('aspect-change', key)
}

function onApplyEnvPreset(key: Stage3dEnvPresetKey): void {
  emit('apply-env-preset', key)
}

function onAddLight(type: Stage3dLight['type']): void {
  emit('add-light', type)
}

function onRemoveLight(index: number): void {
  emit('remove-light', index)
}

function onPoseMode(on: boolean): void {
  emit('pose-mode', on)
}

function onOpenPosePresets(): void {
  emit('open-pose-presets')
}

const bodyEl = ref<HTMLElement | null>(null)

// 切换选中对象时表单内容整块换掉，滚动位置留在原处会把新表单的头几项推到视野外
watch(
  () => [props.selectedActor?.id ?? '', props.selectedCamera?.id ?? ''],
  () => {
    if (bodyEl.value) bodyEl.value.scrollTop = 0
  },
)
</script>

<template>
  <aside class="s3d-props panel" :class="{ collapsed }" aria-label="属性">
    <div class="props-head">
      <span class="props-title"><Icon name="sliders" :size="13" /> 属性</span>
      <button
        type="button"
        class="panel-toggle"
        :title="collapsed ? '展开属性面板' : '收起属性面板'"
        :aria-label="collapsed ? '展开属性面板' : '收起属性面板'"
        :aria-expanded="!collapsed"
        @click="collapsed = !collapsed"
      >
        <Icon :name="collapsed ? 'chevron-right' : 'chevron-down'" :size="12" />
      </button>
    </div>

    <div v-if="!collapsed" ref="bodyEl" class="props-body">
      <Stage3dActorProps
        v-if="selectedActor"
        :actor="selectedActor"
        :models="models"
        @model-change="onModelChange"
        @duplicate-actor="onDuplicateActor"
        @remove-actor="onRemoveActor"
        @pose-mode="onPoseMode"
        @open-pose-presets="onOpenPosePresets"
      />
      <Stage3dCameraProps
        v-else-if="selectedCamera"
        :camera="selectedCamera"
        :is-active="selectedCamera.id === doc.activeCameraId"
        :aspect="aspect"
        :aspect-options="aspectOptions"
        @set-active-camera="onSetActiveCamera"
        @use-preview="onUsePreview"
        @remove-camera="onRemoveCamera"
        @aspect-change="onAspectChange"
      />
      <Stage3dEnvProps
        v-else
        :env="doc.environment"
        :env-preset="envPreset"
        :env-preset-options="envPresetOptions"
        @apply-env-preset="onApplyEnvPreset"
        @add-light="onAddLight"
        @remove-light="onRemoveLight"
      />
    </div>
  </aside>
</template>

<style scoped>
.s3d-props {
  /* 基准取 0 而不是 auto：auto 会按内容算出比剩余空间高得多的一档，flex 收缩再按比例把
     对象面板从它的配比上挤掉，拖把手就成了「拖 90px 只挪 10px」。吃掉剩余空间即可。 */
  flex: 1 1 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: var(--radius);
  font-size: 12.5px;
}

.s3d-props.collapsed {
  flex: none;
  min-height: 0;
}

.props-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 8px 6px 6px 10px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-2);
}

.props-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.panel-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  transition:
    background 0.16s,
    color 0.16s;
}

.panel-toggle:hover {
  color: var(--text);
  background: var(--hover);
}

.props-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 10px 10px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

@media (max-width: 1080px) {
  .s3d-props {
    flex: none;
  }

  .props-body {
    overflow-y: visible;
  }
}
</style>
