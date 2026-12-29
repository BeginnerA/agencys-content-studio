<script setup lang="ts">
import { computed } from 'vue'
import Icon from '../../components/common/Icon.vue'
import { fmtTime } from '../../lib/format'
import type {
  AssetLibraryCategoryCount,
  AssetLibraryCategoryKey,
  AssetLibraryItem,
} from '../../lib/types'

const props = defineProps<{
  items: AssetLibraryItem[]
  categories: AssetLibraryCategoryCount[]
  selectedKeys: Set<string>
  brokenThumbs: Set<string>
}>()

const emit = defineEmits<{
  toggle: [key: string]
  'episode-click': [episodeId: number]
  'thumb-error': [key: string]
}>()

const labelByKey = computed(() => {
  const map: Record<string, string> = {}
  for (const c of props.categories) map[c.key] = c.label
  return map
})

function keyOf(it: AssetLibraryItem): string {
  return `${it.kind}:${it.id}`
}

function categoryLabel(key: AssetLibraryCategoryKey): string {
  return labelByKey.value[key] ?? key
}

function thumbSrc(it: AssetLibraryItem): string {
  const asset = it.asset
  if (!asset || props.brokenThumbs.has(keyOf(it))) return ''
  if (asset.urls.thumb) return asset.urls.thumb
  if (it.category === 'image') return asset.urls.file
  return ''
}

function iconOf(it: AssetLibraryItem): string {
  switch (it.category) {
    case 'character':
      return 'users'
    case 'scene':
      return 'map'
    case 'prop':
      return 'cube'
    case 'text':
      return 'doc'
    case 'image':
      return 'photo'
    case 'video':
      return 'film'
    case 'audio':
      return 'speaker-wave'
    default:
      return 'cube'
  }
}
</script>

<template>
  <div class="lib-rows">
    <article
      v-for="it in items"
      :key="keyOf(it)"
      class="lib-row"
      :class="{ on: selectedKeys.has(keyOf(it)) }"
    >
      <label class="row-check" :title="`选择 ${it.name}`">
        <input
          type="checkbox"
          :checked="selectedKeys.has(keyOf(it))"
          :aria-label="`选择 ${it.name}`"
          @change="emit('toggle', keyOf(it))"
        />
      </label>
      <div class="row-thumb" aria-hidden="true">
        <img
          v-if="thumbSrc(it)"
          :src="thumbSrc(it)"
          alt=""
          loading="lazy"
          @error="emit('thumb-error', keyOf(it))"
        />
        <Icon v-else :name="iconOf(it)" :size="22" />
      </div>
      <div class="row-main">
        <div class="row-title">
          <span class="cat-pill">{{ categoryLabel(it.category) }}</span>
          <strong class="nm">{{ it.name }}</strong>
          <span v-if="it.variantCount != null" class="chip">
            形象 {{ it.variantCount }}
          </span>
          <span class="muted row-kind">{{
            it.kind === 'entity' ? '实体' : '资产'
          }}</span>
        </div>
        <div v-if="it.summary" class="row-sum muted" :title="it.summary">
          {{ it.summary }}
        </div>
        <div v-if="it.aliases.length" class="row-aliases">
          <span
            v-for="a in it.aliases.slice(0, 4)"
            :key="a"
            class="chip alias-chip"
            >{{ a }}</span
          >
          <span v-if="it.aliases.length > 4" class="muted"
            >+{{ it.aliases.length - 4 }}</span
          >
        </div>
        <div class="row-meta">
          <div class="row-eps">
            <span class="muted meta-label">出现集</span>
            <template v-if="it.episodes.length">
              <button
                v-for="ep in it.episodes"
                :key="ep.episodeId"
                type="button"
                class="ep-chip"
                :title="
                  ep.title
                    ? `第 ${ep.number} 集 ${ep.title}（点击按此集筛选）`
                    : `第 ${ep.number} 集（点击按此集筛选）`
                "
                @click="emit('episode-click', ep.episodeId)"
              >
                第 {{ ep.number }} 集
              </button>
            </template>
            <span v-else class="muted">未归集</span>
          </div>
          <span
            class="muted row-time"
            :title="`更新于 ${fmtTime(it.updatedAt)}`"
          >
            {{ fmtTime(it.updatedAt) }}
          </span>
        </div>
      </div>
    </article>
  </div>
</template>

<style scoped>
/* 卡片列表是面板里唯一会拉长的区域：限高后它自己滚，搜索条/批量条/分页保持原位。
   页面未定高时（矮视口、窄屏堆叠）这里没有高度上限，退回整页滚动 */
.lib-rows {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  /* 只写 overflow-y 时 overflow-x 会被提升为 auto，卡片内的换行余量会凭空多出一条横向滚动条 */
  overflow-x: hidden;
  overscroll-behavior: contain;
  /* 滚动条槽宽由全局 ::-webkit-scrollbar 定为 10px 且真占位：滚动区外扩进面板内边距再补同宽右内边距，
     卡片宽度与不外扩时一致，轨道挪进内边距区、不再紧贴卡片右缘 */
  margin-right: -10px;
  padding-right: 10px;
}
.lib-row {
  display: flex;
  align-items: flex-start;
  gap: 11px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel-2);
  transition:
    border-color 0.15s,
    background 0.15s;
}
.lib-row:hover {
  border-color: rgb(99 102 241 / 45%);
  background: var(--raised);
}
.lib-row.on {
  border-color: rgb(99 102 241 / 70%);
  background: rgb(99 102 241 / 10%);
}
.row-check {
  display: inline-flex;
  align-items: center;
  padding-top: 16px;
  cursor: pointer;
}
.row-thumb {
  flex: none;
  width: 54px;
  height: 54px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: var(--img-ph);
  color: var(--text-3);
  display: grid;
  place-items: center;
  overflow: hidden;
}
.row-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.row-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 7px;
}
.cat-pill {
  flex: none;
  font-size: 11px;
  line-height: 18px;
  padding: 0 8px;
  border-radius: 999px;
  color: var(--accent-h);
  background: var(--accent-weak);
  border: 1px solid rgb(99 102 241 / 28%);
}
.nm {
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
  word-break: break-word;
}
.row-kind {
  margin-left: auto;
}
.row-sum {
  font-size: 12px;
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}
.row-aliases {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}
.alias-chip {
  font-size: 11px;
  padding: 1px 8px;
}
.row-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
  margin-top: 2px;
}
.row-eps {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}
.meta-label {
  font-size: 11.5px;
}
.ep-chip {
  font: inherit;
  font-size: 11.5px;
  line-height: 19px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: var(--panel);
  color: var(--text-2);
  cursor: pointer;
  transition:
    border-color 0.15s,
    color 0.15s,
    background 0.15s;
}
.ep-chip:hover {
  border-color: rgb(99 102 241 / 55%);
  color: #fff;
  background: var(--hover);
}
.row-time {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
</style>
