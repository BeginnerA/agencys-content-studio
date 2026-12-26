<script setup lang="ts">
/**
 * 入轨素材选择弹窗：按目标轨道类型过滤项目资产（视频/叠加轨收图片与视频，音频轨收音频），
 * 点选即把该资产加入轨道（起点默认播放头，由编辑器计算空位）。
 */
import { computed, ref } from 'vue'
import Icon from '../../components/common/Icon.vue'
import Modal from '../../components/common/Modal.vue'
import type { Asset, EditTrackKind } from '../../lib/types'
import { assetAllowedOnTrack, fmtShortTime } from './timeline-ops'

const props = defineProps<{
  assets: Asset[]
  trackName: string
  trackKind: EditTrackKind
}>()

const emit = defineEmits<{
  close: []
  select: [asset: Asset]
}>()

const keyword = ref('')
const broken = ref<Record<number, boolean>>({})

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  return props.assets.filter((a) => {
    if (!assetAllowedOnTrack(props.trackKind, a.kind)) return false
    if (kw && !a.name.toLowerCase().includes(kw)) return false
    return true
  })
})

function thumbUrl(a: Asset): string | null {
  if (broken.value[a.id]) return null
  return a.urls.thumb ?? (a.kind === 'image' ? a.urls.file : null)
}

function markBroken(id: number): void {
  broken.value = { ...broken.value, [id]: true }
}

function pick(a: Asset): void {
  emit('select', a)
  emit('close')
}
</script>

<template>
  <Modal
    :title="`添加素材到「${trackName}」`"
    :width="680"
    @close="emit('close')"
  >
    <div class="picker">
      <div class="picker-search">
        <Icon name="search" :size="14" />
        <input
          v-model="keyword"
          type="search"
          placeholder="按素材名筛选…"
          autofocus
        />
      </div>
      <div v-if="filtered.length === 0" class="picker-empty">
        没有可用素材。{{
          trackKind === 'audio'
            ? '音频轨只接收音频资产。'
            : '视频/叠加轨接收视频与图片资产。'
        }}
      </div>
      <div v-else class="picker-grid">
        <button
          v-for="a in filtered"
          :key="a.id"
          type="button"
          class="picker-item"
          :title="`加入 ${a.name}`"
          @click="pick(a)"
        >
          <div class="picker-thumb">
            <img
              v-if="thumbUrl(a)"
              :src="thumbUrl(a)!"
              :alt="a.name"
              loading="lazy"
              @error="markBroken(a.id)"
            />
            <Icon
              v-else
              :name="
                a.kind === 'audio'
                  ? 'music'
                  : a.kind === 'video'
                    ? 'video'
                    : 'photo'
              "
              :size="22"
            />
            <span v-if="a.duration" class="picker-dur">{{
              fmtShortTime(a.duration)
            }}</span>
          </div>
          <span class="picker-name">{{ a.name }}</span>
          <span class="muted picker-meta"
            >{{ a.kind }} · {{ a.purpose || '素材' }}</span
          >
        </button>
      </div>
    </div>
  </Modal>
</template>

<style scoped>
.picker {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 200px;
}

.picker-search {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel-2);
  color: var(--text-2);
}

.picker-search input {
  flex: 1;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font-size: 13px;
}

.picker-empty {
  padding: 28px 12px;
  text-align: center;
  color: var(--text-2);
  font-size: 13px;
}

.picker-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
  gap: 10px;
  max-height: 52vh;
  overflow: auto;
}

.picker-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel-2);
  color: var(--text);
  text-align: left;
  cursor: pointer;
}

.picker-item:hover {
  border-color: var(--accent, #6366f1);
}

.picker-thumb {
  position: relative;
  aspect-ratio: 16 / 10;
  display: grid;
  place-items: center;
  overflow: hidden;
  border-radius: 7px;
  background: var(--bg-2, #111827);
  color: var(--text-2);
}

.picker-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.picker-dur {
  position: absolute;
  right: 4px;
  bottom: 4px;
  padding: 1px 4px;
  border-radius: 4px;
  background: rgb(0 0 0 / 65%);
  font-size: 10.5px;
}

.picker-name {
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.picker-meta {
  font-size: 11px;
}
</style>
