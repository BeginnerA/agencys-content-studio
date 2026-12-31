<script setup lang="ts">
/**
 * 属性面板的角色页：「对象」页签（基本 / 位置 / 旋转 / 缩放 / 颜色 / 不透明度）与「姿势」页签（姿势调整与预设弹窗入口）。
 * 变换、颜色、不透明度直接写回舞台文档的角色实例；换模型、复制、删除与打开预设动作姿势弹窗上抛给编辑器。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import Icon from '../../components/common/Icon.vue'
import Select from '../../components/common/Select.vue'
import type {
  Stage3dActor,
  Stage3dModelAsset,
  Stage3dPoseGroupKey,
} from '../../lib/types'
import { STAGE3D_ACTOR_COLORS } from './stage3d-presets'
import {
  STAGE3D_POSE_AXES,
  STAGE3D_POSE_GROUPS,
  STAGE3D_POSE_PRESETS,
  emptyPoseAdjust,
  hasPoseAdjust,
  poseAdjustEqual,
} from './stage3d-pose'
import Stage3dAxisVec from './Stage3dAxisVec.vue'
import Stage3dColorRow from './Stage3dColorRow.vue'
import Stage3dPropSection from './Stage3dPropSection.vue'
import Stage3dSliderRow from './Stage3dSliderRow.vue'

const props = defineProps<{
  actor: Stage3dActor
  models: Stage3dModelAsset[]
}>()

const emit = defineEmits<{
  'model-change': [actor: Stage3dActor, value: string]
  'duplicate-actor': [id: string]
  'remove-actor': [id: string]
  'pose-mode': [on: boolean]
  'open-pose-presets': []
}>()

type TabKey = 'object' | 'pose'

const TABS: Array<{ key: TabKey; label: string; icon: string }> = [
  { key: 'object', label: '对象', icon: 'cube' },
  { key: 'pose', label: '姿势', icon: 'user' },
]

const DEFAULT_COLOR = STAGE3D_ACTOR_COLORS[0]!

const tab = ref<TabKey>('object')

const modelOptions = computed(() => [
  { value: '', label: '内置人台' },
  ...props.models.map((m) => ({ value: String(m.id), label: m.name })),
])

function onModelChange(value: string): void {
  emit('model-change', props.actor, value)
}

function setAxis(
  field: 'position' | 'rotation' | 'scale',
  idx: number,
  value: number,
): void {
  props.actor.transform[field][idx] = value
}

function onPos(idx: number, value: number): void {
  setAxis('position', idx, value)
}

function onRot(idx: number, value: number): void {
  setAxis('rotation', idx, value)
}

function onScale(idx: number, value: number): void {
  setAxis('scale', idx, value)
}

function setColor(value: string): void {
  props.actor.color = value
}

function setOpacity(value: number): void {
  props.actor.opacity = value
}

/** 只有 Mixamo 骨架角色（预设角色 / 导入的 FBX 角色）才有可调骨骼 */
const canPose = computed(
  () =>
    props.actor.presetKind === 'character' || props.actor.modelKind === 'fbx',
)

watch(tab, (t) => {
  emit('pose-mode', t === 'pose')
})

onBeforeUnmount(() => {
  emit('pose-mode', false)
})

const poseStateLabel = computed(() => {
  const adjust = props.actor.poseAdjust
  const hit = STAGE3D_POSE_PRESETS.find((p) =>
    poseAdjustEqual(adjust, p.adjust),
  )
  return hit?.label ?? '自定义'
})

const poseCanReset = computed(() => hasPoseAdjust(props.actor.poseAdjust))

function resetPose(): void {
  props.actor.poseAdjust = emptyPoseAdjust()
}

function onPoseAngle(key: Stage3dPoseGroupKey, axis: number, ev: Event): void {
  const input = ev.target as HTMLInputElement
  const raw = Number(input.value)
  if (!Number.isFinite(raw)) {
    input.value = String(props.actor.poseAdjust[key][axis])
    return
  }
  const clamped = Math.max(-180, Math.min(180, Math.round(raw * 10) / 10))
  props.actor.poseAdjust[key][axis] = clamped
  input.value = String(clamped)
}
</script>

<template>
  <div class="actor-props">
    <div class="tabs-wrap">
      <div class="tabs" role="tablist" aria-label="角色属性页签">
        <button
          v-for="t in TABS"
          :key="t.key"
          type="button"
          role="tab"
          class="tab"
          :class="{ on: tab === t.key }"
          :aria-selected="tab === t.key"
          @click="tab = t.key"
        >
          <span class="tab-ic"><Icon :name="t.icon" :size="13" /></span>
          {{ t.label }}
        </button>
      </div>
    </div>

    <template v-if="tab === 'object'">
      <Stage3dPropSection title="基本">
        <label class="fld">
          <span>名称</span>
          <input v-model="actor.name" type="text" maxlength="80" />
        </label>
        <label class="fld">
          <span>模型</span>
          <Select
            :model-value="
              actor.modelAssetId == null ? '' : String(actor.modelAssetId)
            "
            :options="modelOptions"
            @change="onModelChange"
          />
        </label>
      </Stage3dPropSection>

      <Stage3dPropSection title="位置">
        <Stage3dAxisVec
          :values="actor.transform.position"
          label="位置"
          unit="m"
          :step="0.1"
          @change="onPos"
        />
      </Stage3dPropSection>

      <Stage3dPropSection title="旋转">
        <Stage3dAxisVec
          :values="actor.transform.rotation"
          label="旋转"
          unit="°"
          :step="5"
          @change="onRot"
        />
      </Stage3dPropSection>

      <Stage3dPropSection title="缩放">
        <Stage3dAxisVec
          :values="actor.transform.scale"
          label="缩放"
          :step="0.1"
          :min="0.05"
          @change="onScale"
        />
      </Stage3dPropSection>

      <Stage3dColorRow
        label="颜色"
        :model-value="actor.color"
        :reset-value="DEFAULT_COLOR"
        @update:model-value="setColor"
      />

      <Stage3dSliderRow
        label="不透明度"
        :model-value="actor.opacity"
        :min="0"
        :max="100"
        :step="1"
        unit="%"
        @update:model-value="setOpacity"
      />

      <div class="btn-row">
        <button
          type="button"
          class="btn sm"
          title="复制一个同款角色并偏移放置"
          @click="emit('duplicate-actor', actor.id)"
        >
          <Icon name="copy" :size="13" /> 复制角色
        </button>
        <button
          type="button"
          class="btn sm danger"
          @click="emit('remove-actor', actor.id)"
        >
          <Icon name="trash" :size="13" /> 删除角色
        </button>
      </div>
    </template>

    <template v-else>
      <div class="pose-card">
        <span class="pose-avatar"><Icon name="user" :size="18" /></span>
        <div class="pose-info">
          <span class="pose-name">{{ actor.name }}</span>
          <span class="pose-state">{{ poseStateLabel }}</span>
        </div>
        <button
          type="button"
          class="pose-preset-btn"
          :disabled="!canPose"
          @click="emit('open-pose-presets')"
        >
          预设姿势
        </button>
        <button
          type="button"
          class="pose-reset"
          title="重置姿势调整"
          aria-label="重置姿势调整"
          :disabled="!canPose || !poseCanReset"
          @click="resetPose"
        >
          <Icon name="undo" :size="13" />
        </button>
      </div>

      <template v-if="canPose">
        <div class="pose-adjust-title">调整姿势</div>
        <Stage3dPropSection
          v-for="g in STAGE3D_POSE_GROUPS"
          :key="g.key"
          :title="g.label"
          :default-open="g.defaultOpen"
        >
          <label
            v-for="ax in STAGE3D_POSE_AXES"
            :key="ax.index"
            class="pose-field"
          >
            <span class="pose-axis-label">{{ ax.label }}</span>
            <input
              type="number"
              step="0.1"
              :value="actor.poseAdjust[g.key][ax.index]"
              :aria-label="`${g.label} ${ax.label}`"
              @change="onPoseAngle(g.key, ax.index, $event)"
            />
          </label>
        </Stage3dPropSection>
      </template>
      <div v-else class="hint">
        当前角色没有骨架（内置人台 /
        上传模型），姿势调整仅对预设或导入的骨架角色生效。
      </div>
    </template>
  </div>
</template>

<style scoped src="./stage3d-props.css" />
<style scoped>
.actor-props {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

/* 属性区是滚动容器：页签吸顶，滚到姿势组深处也能一键切回对象 */
.tabs-wrap {
  position: sticky;
  top: 0;
  z-index: 3;
  margin: 0 -10px;
  padding: 8px 10px 2px;
  background: var(--panel);
}

.tabs {
  display: flex;
  gap: 3px;
  padding: 3px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel-2);
}

.tab {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 6px 0;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--text-3);
  font-size: 12px;
  cursor: pointer;
  transition:
    background 0.16s,
    color 0.16s,
    border-color 0.16s;
}

.tab:hover {
  color: var(--text-2);
  background: var(--hover);
}

.tab.on {
  background: var(--panel);
  border-color: var(--border-strong);
  color: var(--text);
  font-weight: 600;
  box-shadow: 0 1px 5px rgb(0 0 0 / 30%);
}

.tab-ic {
  display: inline-flex;
}

.tab.on .tab-ic {
  color: var(--accent);
}

.pose-card {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel-2);
}

.pose-avatar {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 8px;
  background: var(--accent-weak);
  color: var(--accent);
}

.pose-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.pose-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pose-state {
  font-size: 11px;
  color: var(--text-3);
}

.pose-preset-btn {
  flex: none;
  padding: 4px 9px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--panel);
  color: var(--text);
  font-size: 11.5px;
  white-space: nowrap;
  cursor: pointer;
}

.pose-preset-btn:hover:not(:disabled) {
  border-color: var(--border-strong);
  background: var(--hover);
}

.pose-preset-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.pose-reset {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--panel);
  color: var(--text-2);
  cursor: pointer;
}

.pose-reset:hover:not(:disabled) {
  color: var(--text);
  border-color: var(--border-strong);
}

.pose-reset:disabled {
  opacity: 0.4;
  cursor: default;
}

.pose-adjust-title {
  padding-top: 8px;
  border-top: 1px solid var(--border);
  font-size: 12px;
  font-weight: 600;
  color: var(--text-2);
}

.pose-field {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--panel-2);
  font-size: 11.5px;
  color: var(--text-2);
  cursor: text;
}

.pose-field input {
  flex: none;
  width: 72px;
  padding: 2px 4px;
  border: 0;
  outline: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text);
  font-family: var(--mono);
  font-size: 12px;
  text-align: right;
}

.pose-field input:focus {
  background: var(--code-bg);
}

.pose-field input::-webkit-outer-spin-button,
.pose-field input::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}

.pose-field input[type='number'] {
  -moz-appearance: textfield;
  appearance: textfield;
}
</style>
