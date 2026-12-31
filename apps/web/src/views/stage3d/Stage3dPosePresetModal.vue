<script setup lang="ts">
/**
 * 「预设动作姿势」弹窗：上半是可直接套用的静态预设姿势，下半是动作库（素材库动作卡片与播放头控制条）。
 * 动作清单的拉取、分组与分页沿用 Stage3dMotionsTab，本弹窗只补素材库状态读取与搜索入口。
 */
import { computed, onMounted, ref } from 'vue'
import Icon from '../../components/common/Icon.vue'
import Modal from '../../components/common/Modal.vue'
import { stage3dLibraryApi } from '../../lib/api'
import type {
  Stage3dActor,
  Stage3dLibraryItem,
  Stage3dLibraryStatus,
  Stage3dPoseAdjust,
} from '../../lib/types'
import type { Stage3dMotionInfo } from './use-stage3d-engine'
import { STAGE3D_POSE_PRESETS } from './stage3d-pose'
import Stage3dMotionsTab from './Stage3dMotionsTab.vue'

const props = defineProps<{
  actor: Stage3dActor
  motionName: string | null
  motionInfo: Stage3dMotionInfo | null
}>()

const emit = defineEmits<{
  close: []
  apply: [item: Stage3dLibraryItem]
  play: [playing: boolean]
  seek: [t: number]
  clear: []
  'apply-pose': [adjust: Stage3dPoseAdjust]
}>()

const keyword = ref('')
const status = ref<Stage3dLibraryStatus | null>(null)
const loadError = ref('')

const query = computed(() => keyword.value.trim().toLowerCase())

onMounted(async () => {
  try {
    status.value = await stage3dLibraryApi.status()
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e)
  }
})
</script>

<template>
  <Modal title="预设动作姿势" :width="760" @close="emit('close')">
    <div class="pose-picker">
      <section class="pp-section">
        <div class="pp-title">预设姿势</div>
        <div class="pp-pose-row">
          <button
            v-for="p in STAGE3D_POSE_PRESETS"
            :key="p.key"
            type="button"
            class="pp-pose"
            @click="emit('apply-pose', p.adjust)"
          >
            {{ p.label }}
          </button>
        </div>
        <div class="pp-hint">
          套用到当前角色「{{
            props.actor.name
          }}」；关闭后在「调整姿势」里可继续微调。
        </div>
      </section>

      <section class="pp-section">
        <div class="pp-title">动作库</div>
        <div class="pp-search">
          <Icon name="search" :size="14" />
          <input
            v-model="keyword"
            type="search"
            aria-label="搜索动作"
            placeholder="搜索动作"
          />
        </div>
        <Stage3dMotionsTab
          :status="status"
          :load-error="loadError"
          :query="query"
          :actor="actor"
          :motion-name="motionName"
          :info="motionInfo"
          @apply="(item: Stage3dLibraryItem) => emit('apply', item)"
          @play="(p: boolean) => emit('play', p)"
          @seek="(t: number) => emit('seek', t)"
          @clear="emit('clear')"
        />
      </section>
    </div>

    <template #footer>
      <button type="button" class="btn primary" @click="emit('close')">
        完成
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.pose-picker {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.pp-title {
  margin-bottom: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-2);
}

.pp-pose-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.pp-pose {
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel-2);
  color: var(--text);
  font-size: 12.5px;
  cursor: pointer;
}

.pp-pose:hover {
  border-color: var(--border-strong);
  background: var(--hover);
}

.pp-hint {
  margin-top: 6px;
  font-size: 11.5px;
  color: var(--text-3);
}

.pp-search {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  margin-bottom: 10px;
  padding: 0 11px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--code-bg);
  color: var(--text-3);
}

.pp-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--text);
  font-size: 12.5px;
}

.pp-search input::placeholder {
  color: var(--text-3);
}
</style>
