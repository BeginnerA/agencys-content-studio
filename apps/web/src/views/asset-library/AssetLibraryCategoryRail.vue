<script setup lang="ts">
/**
 * 资产库左侧分类栏：「全部」+ 按分类计数的一列 tab。
 * 分类清单来自当前筛选结果（服务端返回），计数口径由调用方给，本组件只做展示与派发。
 */
import type {
  AssetLibraryCategoryCount,
  AssetLibraryCategoryKey,
} from '../../lib/types'

defineProps<{
  categories: AssetLibraryCategoryCount[]
  total: number
  active: AssetLibraryCategoryKey | null
}>()

const emit = defineEmits<{ select: [key: AssetLibraryCategoryKey | ''] }>()
</script>

<template>
  <aside class="lib-side panel" aria-label="资产分类">
    <div class="side-head">
      <span class="side-title">资产库</span>
      <span class="muted side-total">共 {{ total }} 项</span>
    </div>
    <div class="cat-list" role="tablist" aria-label="按分类筛选">
      <button
        type="button"
        role="tab"
        class="cat-item"
        :class="{ on: active == null }"
        :aria-selected="active == null"
        @click="emit('select', '')"
      >
        <span class="cat-label">全部</span>
        <span class="cnt">{{ total }}</span>
      </button>
      <button
        v-for="c in categories"
        :key="c.key"
        type="button"
        role="tab"
        class="cat-item"
        :class="{ on: active === c.key }"
        :aria-selected="active === c.key"
        @click="emit('select', c.key)"
      >
        <span class="cat-label">{{ c.label }}</span>
        <span class="cnt">{{ c.count }}</span>
      </button>
    </div>
  </aside>
</template>

<style scoped>
.lib-side {
  flex: none;
  width: 196px;
  padding: 10px;
  position: sticky;
  top: 0;
  align-self: flex-start;
}
.side-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 6px 8px;
}
.side-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}
.side-total {
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}
.cat-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.cat-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 7px 9px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--text-2);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  transition:
    background 0.15s,
    color 0.15s;
}
.cat-item:hover {
  background: var(--hover);
  color: var(--text);
}
.cat-item.on {
  background: var(--accent-weak);
  color: #fff;
  border-color: rgb(99 102 241 / 38%);
}
.cat-item .cnt {
  flex: none;
  font-size: 11.5px;
  line-height: 18px;
  padding: 0 7px;
  border-radius: 999px;
  background: var(--chip-bg);
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}
.cat-item.on .cnt {
  background: rgb(99 102 241 / 28%);
  color: #fff;
}
@media (max-width: 900px) {
  .lib-side {
    width: auto;
    position: static;
    /* 单栏堆叠时交叉轴变成水平，沿用吸顶档的 flex-start 会把分类栏压成内容宽度 */
    align-self: auto;
  }
  .cat-list {
    flex-direction: row;
    flex-wrap: wrap;
  }
  .cat-item {
    width: auto;
  }
}
</style>
