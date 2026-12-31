<script setup lang="ts">
/**
 * 剪辑器左侧转场面板：给选中的视频片段套用基础转场（片段起点边界），
 * 可调时长与移除；未选中视频片段时只给指引，不伪造应用目标。
 */
import { computed } from 'vue'
import Icon from '../../components/common/Icon.vue'
import type { EditClip, EditTrack } from '../../lib/types'
import { TRANSITION_OPTIONS } from './timeline-presets'

const props = defineProps<{
  clip: EditClip | null
  track: EditTrack | null
}>()

const emit = defineEmits<{
  apply: [type: string]
  clear: []
  duration: [durSec: number]
}>()

const target = computed(() =>
  props.track?.kind === 'video' && props.clip ? props.clip : null,
)
const locked = computed(() => !!props.track?.locked)
const currentType = computed(() => target.value?.transition?.type ?? '')
const currentDur = computed(() => target.value?.transition?.durSec ?? 0.5)

function onDurationInput(ev: Event): void {
  const raw = (ev.target as HTMLInputElement).value
  if (raw === '') return
  const n = Number(raw)
  if (!Number.isFinite(n)) return
  emit('duration', Math.max(0.04, Math.min(10, Math.round(n * 100) / 100)))
}
</script>

<template>
  <div class="side-panel">
    <div class="side-head">
      <span class="side-title">转场</span>
      <span class="side-count">{{ TRANSITION_OPTIONS.length }}</span>
    </div>
    <p v-if="!target" class="side-tip">
      转场作用在视频片段的起点边界。先在时间轴上选中一个视频片段。
    </p>
    <p v-else-if="locked" class="side-tip">
      当前轨道已锁定，解锁后才能修改转场。
    </p>
    <p v-else class="side-tip">
      已选片段「{{ target.id }}」：点击类型立即应用到片段起点。
    </p>

    <div class="side-list tr-list">
      <button
        v-for="opt in TRANSITION_OPTIONS"
        :key="opt.type"
        type="button"
        class="tr-card"
        :class="{ active: currentType === opt.type }"
        :disabled="!target || locked"
        :title="target ? `应用转场：${opt.name}` : '先在时间线上选中视频片段'"
        @click="emit('apply', opt.type)"
      >
        <span class="tr-glyph" :class="`tr-${opt.type}`" aria-hidden="true">
          <span /><span />
        </span>
        <span class="tr-meta">
          <span class="tr-name">{{ opt.name }}</span>
          <span class="tr-desc">{{ opt.desc }}</span>
        </span>
        <Icon
          v-if="currentType === opt.type"
          name="check"
          :size="13"
          class="tr-check"
        />
      </button>
    </div>

    <div class="tr-controls">
      <label class="tr-field">
        <span>转场时长（秒）</span>
        <input
          type="number"
          min="0.04"
          max="10"
          step="0.1"
          :disabled="!target?.transition || locked"
          :value="currentDur"
          @change="onDurationInput"
        />
      </label>
      <button
        type="button"
        class="btn sm"
        :disabled="!target?.transition || locked"
        @click="emit('clear')"
      >
        <Icon name="x" :size="12" /> 移除转场
      </button>
    </div>
  </div>
</template>
