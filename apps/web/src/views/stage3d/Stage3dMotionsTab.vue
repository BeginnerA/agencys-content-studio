<script setup lang="ts">
/**
 * 3D 导演台「动作」页签：预设素材库动作清单（服务端搜索 + 分组筛选 + 分页加载）
 * 与选中预设角色的播放头控制条（播放 / 拖动定格 / 清除）。
 * 素材正文按 id 走只读取文件端点，清单不足一页时用「继续加载」补齐，不做无限滚动。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import Icon from '../../components/common/Icon.vue'
import RangeField from '../../components/common/RangeField.vue'
import { stage3dLibraryApi, stage3dLibraryAssetUrl } from '../../lib/api'
import type {
  Stage3dActor,
  Stage3dLibraryItem,
  Stage3dLibraryStatus,
} from '../../lib/types'
import type { Stage3dMotionInfo } from './use-stage3d-engine'

const props = defineProps<{
  status: Stage3dLibraryStatus | null
  loadError: string
  query: string
  actor: Stage3dActor | null
  motionName: string | null
  info: Stage3dMotionInfo | null
}>()

const emit = defineEmits<{
  apply: [item: Stage3dLibraryItem]
  play: [playing: boolean]
  seek: [t: number]
  clear: []
}>()

const PAGE_SIZE = 60
/** 时长低于该值的片段本质是定帧姿势，滑杆没有可拖的区间，位置读数换成「定姿」徽标 */
const STATIC_POSE_SEC = 0.1
/** 分组按条数降序，前若干组常显；剩下的长尾（个位数到十几条）折进「更多」，不占整行 */
const HEAD_GROUPS = 5

const items = ref<Stage3dLibraryItem[]>([])
const total = ref(0)
const group = ref('')
const expanded = ref(false)
const loading = ref(false)
const fetchErr = ref('')
const brokenCover = ref<Record<string, boolean>>({})
let fetchSeq = 0
let debounceTimer: ReturnType<typeof setTimeout> | null = null

const groups = computed(() => props.status?.groups?.motion ?? [])
const tailGroups = computed(() => groups.value.slice(HEAD_GROUPS))
// 搜索态下不折叠：分组按全库条数排序，命中当前关键词的那组很可能正落在长尾里
const searching = computed(() => props.query.trim().length > 0)
const showAllGroups = computed(() => expanded.value || searching.value)
const visibleGroups = computed(() => {
  if (showAllGroups.value) return groups.value
  const head = groups.value.slice(0, HEAD_GROUPS)
  // 折叠时长尾里被选中的那组仍留在视野里，否则选中态会跟着「收起」一起消失
  const pinned = tailGroups.value.filter((g) => g.key === group.value)
  return [...head, ...pinned]
})
const chips = computed(() => [
  {
    key: '',
    label: '全部',
    count: props.status?.counts?.motion ?? 0,
  },
  ...visibleGroups.value,
])

const hasMore = computed(() => items.value.length < total.value)
const boundRef = computed(() => props.actor?.motionRef ?? '')
const staticPose = computed(
  () => !!props.info && props.info.duration < STATIC_POSE_SEC,
)
const headText = computed(() => {
  const ref = props.actor?.motionRef
  if (!ref) return '未选动作'
  return props.motionName ?? ref.replace(/^motion-?/, '').replace(/[-_]/g, ' ')
})

function coverSrc(item: Stage3dLibraryItem): string | null {
  if (!item.cover || brokenCover.value[item.id]) return null
  return stage3dLibraryAssetUrl(item.id, 'cover')
}

function markBroken(id: string): void {
  brokenCover.value = { ...brokenCover.value, [id]: true }
}

function fmtSec(t: number): string {
  return `${t.toFixed(2)}s`
}

function durLabel(item: Stage3dLibraryItem): string {
  const d = item.durationSec
  if (d == null) return '动作'
  return d < STATIC_POSE_SEC ? '定姿' : fmtSec(d)
}

async function fetchPage(offset: number): Promise<void> {
  const seq = ++fetchSeq
  loading.value = true
  fetchErr.value = ''
  try {
    const r = await stage3dLibraryApi.items({
      kind: 'motion',
      group: group.value || undefined,
      q: props.query || undefined,
      limit: PAGE_SIZE,
      offset,
    })
    if (seq !== fetchSeq) return
    total.value = r.total
    items.value = offset === 0 ? r.items : [...items.value, ...r.items]
  } catch (e) {
    if (seq !== fetchSeq) return
    fetchErr.value = e instanceof Error ? e.message : String(e)
  } finally {
    if (seq === fetchSeq) loading.value = false
  }
}

watch(
  [() => props.status?.ready, group, () => props.query],
  ([ready]) => {
    if (!ready) return
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => void fetchPage(0), 250)
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  if (debounceTimer) clearTimeout(debounceTimer)
  fetchSeq += 1
})
</script>

<template>
  <div class="mt-wrap">
    <div v-if="actor" class="mt-bar">
      <div class="mt-bar-top">
        <span class="mt-name" :title="`当前动作：${headText}`">{{
          headText
        }}</span>
        <button
          v-if="actor.motionRef"
          type="button"
          class="mt-clear"
          title="清除该角色的动作"
          aria-label="清除动作"
          @click="emit('clear')"
        >
          <Icon name="x" :size="12" />
        </button>
      </div>
      <div v-if="actor.motionRef && info?.ready" class="mt-row">
        <button
          type="button"
          class="mt-play"
          :title="info.playing ? '暂停' : '播放'"
          :aria-label="info.playing ? '暂停' : '播放'"
          @click="emit('play', !info.playing)"
        >
          <Icon :name="info.playing ? 'pause' : 'play'" :size="13" />
        </button>
        <RangeField
          class="mt-slider"
          :model-value="info.time"
          :min="0"
          :max="Math.max(info.duration, 0.01)"
          :step="0.01"
          aria-label="动作播放头"
          @update:model-value="emit('seek', $event)"
        />
        <span v-if="staticPose" class="mt-badge">定姿</span>
        <span v-else class="mt-pos">{{ fmtSec(info.time) }}</span>
      </div>
      <div v-else-if="actor.motionRef" class="mt-hint">
        动作正文加载中…（FBX 解析按体量需要一点时间）
      </div>
      <div v-else class="mt-hint">
        点下方卡片即可给「{{ actor.name }}」施加动作；再点一次换一段。
      </div>
    </div>
    <div v-else class="mt-hint">
      先在舞台上选中一个预设角色，再回来挑动作。上传模型与内置人台不支持动作骨架。
    </div>

    <div class="s3d-chips" role="group" aria-label="动作分组">
      <button
        v-for="g in chips"
        :key="g.key || 'all'"
        type="button"
        class="s3d-chip"
        :class="{ on: group === g.key }"
        :aria-pressed="group === g.key"
        @click="group = g.key"
      >
        <span class="s3d-chip-label">{{ g.label }}</span>
        <!-- 条数是全库口径，搜索态下与当前清单不同源，宁可不显示也不给错值 -->
        <span v-if="!searching" class="s3d-chip-count">{{ g.count }}</span>
      </button>
      <button
        v-if="tailGroups.length > 0 && !searching"
        type="button"
        class="s3d-chip-more"
        :aria-expanded="expanded"
        @click="expanded = !expanded"
      >
        {{ expanded ? '收起分组' : `更多分组 ${tailGroups.length} 类` }}
      </button>
    </div>

    <div v-if="fetchErr" class="mt-hint">动作清单拉取失败：{{ fetchErr }}</div>
    <div v-else-if="status && !status.ready" class="mt-hint">
      {{ status.reason ?? '预设素材库未就绪，暂时列不出动作。' }}
    </div>
    <div v-else-if="!status && loadError" class="mt-hint">
      素材库状态获取失败：{{ loadError }}
    </div>

    <div v-if="items.length > 0" class="mt-grid">
      <button
        v-for="m in items"
        :key="m.id"
        type="button"
        class="mt-card"
        :class="{ on: m.id === boundRef }"
        :title="`把「${m.name}」施加到选中角色`"
        @click="emit('apply', m)"
      >
        <span class="mt-thumb">
          <img
            v-if="coverSrc(m)"
            :src="coverSrc(m)!"
            alt=""
            loading="lazy"
            @error="markBroken(m.id)"
          />
          <Icon v-else name="film" :size="22" />
        </span>
        <span class="mt-title">{{ m.name }}</span>
        <span class="mt-dur">{{ durLabel(m) }}</span>
      </button>
    </div>
    <div v-else-if="!fetchErr && (!status || status.ready)" class="mt-hint">
      {{ loading ? '加载动作清单…' : '没有匹配的动作' }}
    </div>

    <button
      v-if="hasMore"
      type="button"
      class="mt-more"
      :disabled="loading"
      @click="fetchPage(items.length)"
    >
      {{ loading ? '加载中…' : `继续加载（还有 ${total - items.length} 条）` }}
    </button>
  </div>
</template>

<style scoped src="./stage3d-motions-tab.css" />
<style scoped src="./stage3d-chips.css" />
