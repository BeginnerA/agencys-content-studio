<script setup lang="ts">
/**
 * 属性面板的环境页（未选中任何对象时）：环境预设、背景 / 地面颜色、地面显隐与不透明度、曝光、
 * 网格开关，以及按主光 / 补光 / 轮廓光分组的灯光表单（方向光用水平角度 / 仰角描述光向并带阴影开关）。
 */
import Icon from '../../components/common/Icon.vue'
import Select from '../../components/common/Select.vue'
import type { Stage3dDoc, Stage3dLight, Stage3dVec3 } from '../../lib/types'
import {
  LIGHT_DEFAULT_INTENSITY,
  stage3dLightAngles,
  stage3dLightPosition,
  stage3dLightRole,
  type Stage3dEnvPresetKey,
} from './stage3d-presets'
import Stage3dAxisVec from './Stage3dAxisVec.vue'
import Stage3dColorRow from './Stage3dColorRow.vue'
import Stage3dNumberRow from './Stage3dNumberRow.vue'
import Stage3dPropSection from './Stage3dPropSection.vue'
import Stage3dSliderRow from './Stage3dSliderRow.vue'

const props = defineProps<{
  env: Stage3dDoc['environment']
  envPreset: Stage3dEnvPresetKey
  envPresetOptions: Array<{ value: Stage3dEnvPresetKey; label: string }>
}>()

const emit = defineEmits<{
  'apply-env-preset': [key: Stage3dEnvPresetKey]
  'add-light': [type: Stage3dLight['type']]
  'remove-light': [index: number]
}>()

const LIGHT_TYPE_OPTIONS: Array<{
  value: Stage3dLight['type']
  label: string
}> = [
  { value: 'ambient', label: '环境光' },
  { value: 'directional', label: '方向光' },
  { value: 'point', label: '点光' },
]

function onPresetChange(value: Stage3dEnvPresetKey): void {
  emit('apply-env-preset', value)
}

function setBackground(value: string): void {
  props.env.background = value
}

function setGroundColor(value: string): void {
  props.env.ground.color = value
}

function setGroundOpacity(value: number): void {
  props.env.ground.opacity = value
}

function setExposure(value: number): void {
  props.env.exposure = value
}

function lightRole(index: number): string {
  return stage3dLightRole(props.env.lighting, index)
}

function lightRadius(light: Stage3dLight): number {
  const p = light.position
  if (!p) return 10
  const r = Math.hypot(p[0], p[1], p[2])
  return r > 0.001 ? r : 10
}

function lightAz(light: Stage3dLight): number {
  return stage3dLightAngles(light.position).azDeg
}

function lightElev(light: Stage3dLight): number {
  return stage3dLightAngles(light.position).elevDeg
}

function pointPos(light: Stage3dLight): Stage3dVec3 {
  return light.position ?? [2, 3, 2]
}

function setLightAz(light: Stage3dLight, value: number): void {
  const cur = stage3dLightAngles(light.position)
  light.position = stage3dLightPosition(value, cur.elevDeg, lightRadius(light))
}

function setLightElev(light: Stage3dLight, value: number): void {
  const cur = stage3dLightAngles(light.position)
  light.position = stage3dLightPosition(cur.azDeg, value, lightRadius(light))
}

function setLightPos(light: Stage3dLight, idx: number, value: number): void {
  const pos: Stage3dVec3 = pointPos(light)
  pos[idx] = value
  light.position = pos
}

function setLightColor(light: Stage3dLight, value: string): void {
  light.color = value
}

function setLightIntensity(light: Stage3dLight, value: number): void {
  light.intensity = value
}

function onLightType(light: Stage3dLight, value: Stage3dLight['type']): void {
  light.type = value
  light.intensity = LIGHT_DEFAULT_INTENSITY[value]
  if (light.type !== 'ambient' && !light.position) light.position = [3, 5, 4]
  if (light.type === 'ambient') delete light.position
}
</script>

<template>
  <div class="env-props">
    <label class="fld">
      <span>环境预设</span>
      <Select
        :model-value="envPreset"
        :options="envPresetOptions"
        aria-label="环境预设"
        @change="onPresetChange"
      />
    </label>

    <Stage3dColorRow
      label="背景颜色"
      :model-value="env.background"
      @update:model-value="setBackground"
    />

    <Stage3dColorRow
      label="地面颜色"
      :model-value="env.ground.color"
      @update:model-value="setGroundColor"
    />

    <label class="fld inline">
      <span>显示地面</span>
      <input v-model="env.ground.visible" type="checkbox" />
    </label>

    <Stage3dSliderRow
      label="地面不透明度"
      :model-value="env.ground.opacity"
      :min="0"
      :max="100"
      :step="1"
      unit="%"
      @update:model-value="setGroundOpacity"
    />

    <Stage3dSliderRow
      label="曝光"
      :model-value="env.exposure"
      :min="0.2"
      :max="2.5"
      :step="0.01"
      @update:model-value="setExposure"
    />

    <label class="fld inline">
      <span>显示网格</span>
      <input v-model="env.ground.grid" type="checkbox" />
    </label>

    <Stage3dPropSection
      v-for="(l, idx) in env.lighting"
      :key="idx"
      :title="lightRole(idx)"
    >
      <template #extra>
        <button
          type="button"
          class="light-del"
          title="删除灯光"
          aria-label="删除灯光"
          @click="emit('remove-light', idx)"
        >
          <Icon name="x" :size="12" />
        </button>
      </template>

      <label class="fld">
        <span>灯光类型</span>
        <Select
          :model-value="l.type"
          :options="LIGHT_TYPE_OPTIONS"
          aria-label="灯光类型"
          @change="(v: Stage3dLight['type']) => onLightType(l, v)"
        />
      </label>

      <Stage3dColorRow
        label="灯光颜色"
        :model-value="l.color"
        @update:model-value="(v: string) => setLightColor(l, v)"
      />

      <Stage3dNumberRow
        label="强度"
        :model-value="l.intensity"
        :min="0"
        :max="20"
        :step="0.1"
        @update:model-value="(v: number) => setLightIntensity(l, v)"
      />

      <template v-if="l.type === 'directional'">
        <Stage3dNumberRow
          label="水平角度"
          :model-value="lightAz(l)"
          :step="1"
          unit="°"
          @update:model-value="(v: number) => setLightAz(l, v)"
        />
        <Stage3dNumberRow
          label="仰角"
          :model-value="lightElev(l)"
          :min="-90"
          :max="90"
          :step="1"
          unit="°"
          @update:model-value="(v: number) => setLightElev(l, v)"
        />
        <label class="fld inline">
          <span>阴影</span>
          <input v-model="l.shadow" type="checkbox" />
        </label>
      </template>

      <Stage3dAxisVec
        v-else-if="l.type === 'point'"
        :values="pointPos(l)"
        label="灯光位置"
        unit="m"
        :step="0.5"
        @change="(i: number, v: number) => setLightPos(l, i, v)"
      />
    </Stage3dPropSection>

    <div class="btn-row">
      <button
        type="button"
        class="btn sm"
        @click="emit('add-light', 'ambient')"
      >
        + 环境光
      </button>
      <button
        type="button"
        class="btn sm"
        @click="emit('add-light', 'directional')"
      >
        + 方向光
      </button>
      <button type="button" class="btn sm" @click="emit('add-light', 'point')">
        + 点光
      </button>
    </div>

    <div class="hint">
      在「对象」面板选中角色或机位可编辑其属性；未选中时显示环境设置。
    </div>
  </div>
</template>

<style scoped src="./stage3d-props.css" />
<style scoped>
.env-props {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.light-del {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
}

.light-del:hover {
  color: var(--bad);
  background: var(--bad-weak);
}
</style>
