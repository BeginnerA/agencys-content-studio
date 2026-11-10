<script setup lang="ts">
/**
 * 产物墙：按 kind/purpose 分组浏览本 run 全部资产。
 * 缩略图走 /assets/:id/thumb（服务端 480px WebP 缓存），非图/视频类只出类型与文件名。
 * 点击交给宿主的内置查看器（全组可左右切换），不再新开标签；带修饰键点击才回落到原件。
 */
import { computed, ref, watch } from 'vue'
import Icon from '../../components/common/Icon.vue'
import { fmtSize, purposeText } from '../../lib/format'
import type { RunAssetLite } from '../../lib/types'

const props = defineProps<{ assets: RunAssetLite[] }>()
const emit = defineEmits<{ open: [ids: number[], firstId: number] }>()

/** 单次渲染上限：run 产物可达数百项，超出引导去项目资产页 */
const TILE_CAP = 48

interface Group {
  key: string
  label: string
  items: RunAssetLite[]
}

const groups = computed<Group[]>(() => {
  const defs: Array<{
    key: string
    label: string
    hit: (a: RunAssetLite) => boolean
  }> = [
    {
      key: 'final',
      label: '成片',
      hit: (a) =>
        a.purpose === 'final_video' || a.purpose === 'final_video_derived',
    },
    { key: 'image', label: '图片', hit: (a) => a.kind === 'image' },
    { key: 'video', label: '视频', hit: (a) => a.kind === 'video' },
    { key: 'audio', label: '音频', hit: (a) => a.kind === 'audio' },
    { key: 'text', label: '文本', hit: (a) => a.kind === 'text' },
    { key: 'other', label: '其他', hit: () => true },
  ]
  const buckets = new Map<string, RunAssetLite[]>()
  for (const a of props.assets) {
    const def = defs.find((d) => d.hit(a))!
    const list = buckets.get(def.key) ?? []
    list.push(a)
    buckets.set(def.key, list)
  }
  return defs
    .map((d) => ({
      key: d.key,
      label: d.label,
      items: buckets.get(d.key) ?? [],
    }))
    .filter((g) => g.items.length > 0)
})

const active = ref('')

// 分组变化（新产物落库 / run 切换）时保持选中项有效
watch(
  groups,
  (gs) => {
    if (!gs.some((g) => g.key === active.value)) active.value = gs[0]?.key ?? ''
  },
  { immediate: true },
)

const current = computed(
  () => groups.value.find((g) => g.key === active.value)?.items ?? [],
)
const shown = computed(() => current.value.slice(0, TILE_CAP))
const overflow = computed(() => Math.max(0, current.value.length - TILE_CAP))

function thumb(a: RunAssetLite): string | null {
  return a.kind === 'image' || a.kind === 'video'
    ? `/api/v1/assets/${a.id}/thumb?v=2`
    : null
}

function fileOf(a: RunAssetLite): string {
  return `/api/v1/assets/${a.id}/file`
}

/**
 * 本分类可见的产物交给查看器，点击项作为起始位：查看器内左右切换即在同一分类里翻页。
 * Ctrl / ⌘ / Shift 点击不拦截，保留浏览器「新标签打开原件」的习惯。
 */
function onTileClick(e: MouseEvent, a: RunAssetLite) {
  if (e.ctrlKey || e.metaKey || e.shiftKey) return
  e.preventDefault()
  emit(
    'open',
    shown.value.map((x) => x.id),
    a.id,
  )
}

function tag(a: RunAssetLite): string {
  if (a.purpose === 'final_video') return '成片'
  if (a.purpose === 'final_video_derived') return '派生'
  return purposeText(a.purpose ?? a.kind)
}

function tip(a: RunAssetLite): string {
  const bits = [a.name, tag(a)]
  if (a.width && a.height) bits.push(`${a.width}×${a.height}`)
  if (a.fileSize) bits.push(fmtSize(a.fileSize))
  return bits.join(' · ')
}
</script>

<template>
  <div class="wall">
    <div class="wtabs">
      <button
        v-for="g in groups"
        :key="g.key"
        type="button"
        class="wt"
        :class="{ on: g.key === active }"
        @click="active = g.key"
      >
        {{ g.label }} <em class="mono">{{ g.items.length }}</em>
      </button>
      <span v-if="!groups.length" class="wt-empty">本 run 暂无产物</span>
    </div>

    <div v-if="shown.length" class="grid">
      <a
        v-for="a in shown"
        :key="a.id"
        class="tile"
        :href="fileOf(a)"
        target="_blank"
        rel="noopener"
        :title="tip(a)"
        @click="onTileClick($event, a)"
      >
        <img v-if="thumb(a)" :src="thumb(a)!" :alt="a.name" loading="lazy" />
        <span v-else class="ph">
          <Icon
            :name="
              a.kind === 'audio' ? 'music' : a.kind === 'text' ? 'doc' : 'file'
            "
            :size="14"
          />
          <b>{{ (a.ext ?? a.kind).replace(/^\./, '').toUpperCase() }}</b>
        </span>
        <span class="pin">{{ tag(a) }}</span>
      </a>
    </div>
    <div v-else class="wnone">该分类暂无产物</div>

    <div v-if="overflow > 0" class="wnote">
      仅展示前 {{ TILE_CAP }} 项，另有 {{ overflow }} 项在项目资产页
    </div>
  </div>
</template>

<style scoped>
.wall {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel);
  overflow: hidden;
}

.wtabs {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 8px 10px 0;
  border-bottom: 1px solid var(--border);
  /* 只横向滚：overflow-x 非 visible 时 overflow-y 会被抬成 auto，
     子项哪怕只多出 1px 也会冒出一条竖向滚动条 */
  overflow-x: auto;
  overflow-y: hidden;
}

.wt {
  padding: 6px 11px;
  border-radius: 8px 8px 0 0;
  font-size: 12px;
  font-family: inherit;
  color: var(--text-2);
  background: transparent;
  border: 1px solid transparent;
  border-bottom: none;
  cursor: pointer;
  white-space: nowrap;
}

.wt em {
  font-style: normal;
  font-size: 10px;
  color: var(--text-3);
  margin-left: 5px;
}

.wt.on {
  background: var(--panel-2);
  color: var(--text);
  border-color: var(--border);
  font-weight: 600;
}

.wt-empty {
  font-size: 11.5px;
  color: var(--text-3);
  padding-bottom: 8px;
}

/* 固定 104px 轨道 + auto-fill：产物少时单张不会被 12 等分压成碎片，多时自动铺满 */
.grid {
  padding: 11px 12px 13px;
  display: grid;
  grid-template-columns: repeat(auto-fill, 104px);
  gap: 7px;
}

.tile {
  position: relative;
  display: grid;
  place-items: center;
  height: 96px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--img-ph);
  overflow: hidden;
}

.tile:hover {
  border-color: rgb(99 102 241 / 50%);
}

.tile img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.ph {
  display: grid;
  place-items: center;
  gap: 4px;
  color: var(--text-3);
  font-size: 9px;
  font-family: var(--mono);
}

.pin {
  position: absolute;
  top: 3px;
  left: 3px;
  font-size: 8px;
  color: #9fb0cc;
  background: rgb(0 0 0 / 45%);
  padding: 0 3px;
  border-radius: 3px;
  max-width: calc(100% - 6px);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wnone,
.wnote {
  padding: 12px;
  font-size: 11.5px;
  color: var(--text-3);
}

.wnote {
  border-top: 1px dashed var(--border);
}

@media (max-width: 1200px) {
  .grid {
    grid-template-columns: repeat(auto-fill, 92px);
  }

  .tile {
    height: 84px;
  }
}
</style>
