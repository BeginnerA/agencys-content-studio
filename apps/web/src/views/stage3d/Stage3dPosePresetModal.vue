<script setup lang="ts">
/**
 * 「预设动作姿势」弹窗：两个页签——「预设姿势」用小人心形图卡片一键套用静态姿势，
 * 「动作库」沿用 Stage3dMotionsTab 的清单（搜索 / 分组 / 播放头控制条）。
 * 两侧同时挂载、用页签切换显隐，动作清单的拉取状态在切页后不丢。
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
import { STAGE3D_POSE_PRESETS, poseAdjustEqual } from './stage3d-pose'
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

type TabKey = 'pose' | 'motion'

const tab = ref<TabKey>('pose')
const keyword = ref('')
const status = ref<Stage3dLibraryStatus | null>(null)
const loadError = ref('')

const query = computed(() => keyword.value.trim().toLowerCase())

/** 每套预设的小人示意（48×64 视图）：头圆心 + 折线笔划，纯装饰，不追求与骨骼数值逐度一致 */
const POSE_GLYPHS: Record<string, { head: [number, number]; lines: string[] }> =
  {
    default: {
      head: [24, 9],
      lines: [
        'M24 14v22',
        'M24 19 17 32',
        'M24 19 31 32',
        'M24 36 19 55',
        'M24 36 29 55',
      ],
    },
    stand: {
      head: [24, 9],
      lines: [
        'M24 14v22',
        'M24 19 13 30',
        'M24 19 35 30',
        'M24 36 19 55',
        'M24 36 29 55',
      ],
    },
    wave: {
      head: [26, 9],
      lines: [
        'M24 14v22',
        'M24 19 17 32',
        'M24 19 33 7',
        'M24 36 19 55',
        'M24 36 29 55',
      ],
    },
    turn: {
      head: [28, 10],
      lines: [
        'M24 14v22',
        'M17 21 31 18',
        'M17 21 15 33',
        'M31 18 35 27',
        'M24 36 19 55',
        'M24 36 29 55',
      ],
    },
  }

const poseCards = computed(() =>
  STAGE3D_POSE_PRESETS.map((p) => ({
    key: p.key,
    label: p.label,
    adjust: p.adjust,
    glyph: POSE_GLYPHS[p.key] ?? null,
    active: poseAdjustEqual(props.actor.poseAdjust, p.adjust),
  })),
)

onMounted(async () => {
  try {
    status.value = await stage3dLibraryApi.status()
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e)
  }
})
</script>

<template>
  <Modal title="预设动作姿势" :width="820" @close="emit('close')">
    <div class="pp-tabs" role="tablist" aria-label="预设内容页签">
      <button
        type="button"
        role="tab"
        class="pp-tab"
        :class="{ on: tab === 'pose' }"
        :aria-selected="tab === 'pose'"
        @click="tab = 'pose'"
      >
        <Icon name="user" :size="13" /> 预设姿势
      </button>
      <button
        type="button"
        role="tab"
        class="pp-tab"
        :class="{ on: tab === 'motion' }"
        :aria-selected="tab === 'motion'"
        @click="tab = 'motion'"
      >
        <Icon name="film" :size="13" /> 动作库
      </button>
    </div>

    <div v-show="tab === 'pose'" class="pp-body">
      <div class="pp-grid">
        <button
          v-for="c in poseCards"
          :key="c.key"
          type="button"
          class="pp-card"
          :class="{ on: c.active }"
          :title="`把「${c.label}」套用到当前角色`"
          @click="emit('apply-pose', c.adjust)"
        >
          <span v-if="c.active" class="pp-check"
            ><Icon name="check" :size="11"
          /></span>
          <svg
            v-if="c.glyph"
            class="pp-glyph"
            viewBox="0 0 48 64"
            aria-hidden="true"
          >
            <circle :cx="c.glyph.head[0]" :cy="c.glyph.head[1]" r="4.5" />
            <path v-for="(d, i) in c.glyph.lines" :key="i" :d="d" />
          </svg>
          <span class="pp-card-label">{{ c.label }}</span>
        </button>
      </div>
      <div class="pp-hint">
        点击即套用到当前角色「{{
          props.actor.name
        }}」；关闭后在「调整姿势」里可继续微调，也可以直接在画布上拖拽骨架关节。
      </div>
    </div>

    <div v-show="tab === 'motion'" class="pp-body">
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
    </div>

    <template #footer>
      <button type="button" class="btn primary" @click="emit('close')">
        完成
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.pp-tabs {
  display: flex;
  gap: 3px;
  margin-bottom: 14px;
  padding: 3px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel-2);
}

.pp-tab {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 0;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--text-3);
  font-size: 12.5px;
  cursor: pointer;
  transition:
    background 0.16s,
    color 0.16s,
    border-color 0.16s;
}

.pp-tab:hover {
  color: var(--text-2);
  background: var(--hover);
}

.pp-tab.on {
  background: var(--panel);
  border-color: var(--border-strong);
  color: var(--text);
  font-weight: 600;
  box-shadow: 0 1px 5px rgb(0 0 0 / 30%);
}

.pp-tab.on svg {
  color: var(--accent);
}

.pp-body {
  min-height: 280px;
}

.pp-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
}

.pp-card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 14px 8px 11px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--panel-2);
  color: var(--text-3);
  cursor: pointer;
  transition:
    border-color 0.16s,
    background 0.16s,
    color 0.16s;
}

.pp-card:hover {
  border-color: var(--border-strong);
  background: var(--hover);
  color: var(--text-2);
}

.pp-card.on {
  border-color: var(--accent);
  background: var(--accent-weak);
  color: var(--accent);
}

.pp-check {
  position: absolute;
  top: 6px;
  right: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--accent);
  color: var(--panel);
}

.pp-glyph {
  width: 52px;
  height: 68px;
}

.pp-glyph circle {
  fill: currentColor;
}

.pp-glyph path {
  fill: none;
  stroke: currentColor;
  stroke-width: 3;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.pp-card-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
}

.pp-hint {
  margin-top: 12px;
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
