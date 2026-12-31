<script setup lang="ts">
/**
 * 属性面板的机位页：机位位置 / 注视角 / 镜头（视野、画面倾斜）/ 画幅比例，以及当前机位与删除动作。
 * 位置、注视角、镜头参数直接写回机位；设为当前机位、用当前视角更新、删除与画幅切换上抛给编辑器。
 */
import Icon from '../../components/common/Icon.vue'
import Select from '../../components/common/Select.vue'
import type { Stage3dCamera } from '../../lib/types'
import type { Stage3dAspectKey } from './stage3d-presets'
import Stage3dAxisVec from './Stage3dAxisVec.vue'
import Stage3dNumberRow from './Stage3dNumberRow.vue'
import Stage3dPropSection from './Stage3dPropSection.vue'

const props = defineProps<{
  camera: Stage3dCamera
  isActive: boolean
  aspect: Stage3dAspectKey
  aspectOptions: Array<{
    value: Stage3dAspectKey
    label: string
    detail?: string
  }>
}>()

const emit = defineEmits<{
  'set-active-camera': []
  'use-preview': []
  'remove-camera': []
  'aspect-change': [key: Stage3dAspectKey]
}>()

function onPos(idx: number, value: number): void {
  props.camera.position[idx] = value
}

function onLook(idx: number, value: number): void {
  props.camera.lookAt[idx] = value
}

function setFov(value: number): void {
  props.camera.fov = value
}

function setRoll(value: number): void {
  props.camera.roll = value
}

function onAspectChange(value: Stage3dAspectKey): void {
  emit('aspect-change', value)
}
</script>

<template>
  <div class="camera-props">
    <div class="cam-title"><Icon name="video" :size="13" /> 机位</div>

    <label class="fld">
      <span>名称</span>
      <input v-model="camera.name" type="text" maxlength="80" />
    </label>

    <Stage3dPropSection title="机位位置">
      <Stage3dAxisVec
        :values="camera.position"
        label="机位位置"
        unit="m"
        :step="0.1"
        @change="onPos"
      />
    </Stage3dPropSection>

    <Stage3dPropSection title="注视角">
      <Stage3dAxisVec
        :values="camera.lookAt"
        label="注视角"
        unit="m"
        :step="0.1"
        @change="onLook"
      />
    </Stage3dPropSection>

    <Stage3dPropSection title="镜头">
      <Stage3dNumberRow
        label="视野"
        :model-value="camera.fov"
        :min="15"
        :max="110"
        :step="1"
        unit="°"
        @update:model-value="setFov"
      />
      <Stage3dNumberRow
        label="画面倾斜"
        :model-value="camera.roll"
        :min="-180"
        :max="180"
        :step="1"
        unit="°"
        @update:model-value="setRoll"
      />
    </Stage3dPropSection>

    <Stage3dPropSection title="画幅比例">
      <Select
        :model-value="aspect"
        :options="aspectOptions"
        aria-label="画幅比例"
        @change="onAspectChange"
      />
    </Stage3dPropSection>

    <div class="btn-row">
      <button
        type="button"
        class="btn sm"
        :disabled="isActive"
        @click="emit('set-active-camera')"
      >
        <Icon name="flag" :size="13" /> 设为当前机位
      </button>
      <button
        type="button"
        class="btn sm"
        title="把当前编辑视角的相机位置与目标写入此机位"
        @click="emit('use-preview')"
      >
        <Icon name="eye" :size="13" /> 用当前视角更新
      </button>
    </div>

    <button type="button" class="btn sm danger" @click="emit('remove-camera')">
      <Icon name="trash" :size="13" /> 删除机位
    </button>
  </div>
</template>

<style scoped src="./stage3d-props.css" />
<style scoped>
.camera-props {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.cam-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-2);
}
</style>
