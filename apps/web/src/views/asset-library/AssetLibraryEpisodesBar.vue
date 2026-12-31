<script setup lang="ts">
/**
 * 资产库页脚的「按集筛选」条：集数按钮 + 三种回执（剧集清单拉取失败 / 项目无剧集 /
 * 集计数口径说明）。集计数是否随当前分类与搜索变化由调用方决定，这里只负责呈现与派发。
 */
defineProps<{
  episodes: Array<{
    episodeId: number
    number: number
    title: string | null
    count: number | null
  }>
  active: number | null
  err: string
}>()

const emit = defineEmits<{
  select: [episodeId: number | null]
  retry: []
}>()
</script>

<template>
  <footer class="lib-episodes panel" aria-label="按集筛选">
    <span class="ep-label">剧集</span>
    <div class="ep-buttons" role="group" aria-label="选择要查看的集">
      <button
        type="button"
        class="ep-btn"
        :class="{ on: active == null }"
        :aria-pressed="active == null"
        @click="emit('select', null)"
      >
        全剧
      </button>
      <button
        v-for="ep in episodes"
        :key="ep.episodeId"
        type="button"
        class="ep-btn"
        :class="{ on: active === ep.episodeId }"
        :title="
          ep.title ? `第 ${ep.number} 集 ${ep.title}` : `第 ${ep.number} 集`
        "
        :aria-pressed="active === ep.episodeId"
        @click="emit('select', ep.episodeId)"
      >
        第 {{ ep.number }} 集
        <span v-if="ep.count != null" class="ep-cnt">{{ ep.count }}</span>
      </button>
    </div>
    <span v-if="err" class="err-inline ep-hint">
      剧集加载失败：{{ err }}
      <button type="button" class="btn sm" @click="emit('retry')">重试</button>
    </span>
    <span v-else-if="!episodes.length" class="muted ep-hint">
      项目尚未建立剧集，全部条目标记为未归集。
    </span>
    <span v-else class="muted ep-hint ep-note">
      集计数随当前分类与搜索变化
    </span>
  </footer>
</template>

<style scoped>
.err-inline {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--bad);
}
.lib-episodes {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  padding: 10px 14px;
}
.ep-label {
  flex: none;
  font-size: 12px;
  color: var(--text-2);
}
.ep-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.ep-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 11px;
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  background: var(--panel-2);
  color: var(--text-2);
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
  transition:
    border-color 0.15s,
    background 0.15s,
    color 0.15s;
}
.ep-btn:hover {
  border-color: rgb(99 102 241 / 55%);
  color: var(--text);
  background: var(--hover);
}
.ep-btn.on {
  border-color: rgb(99 102 241 / 70%);
  background: var(--accent-weak);
  color: #fff;
}
.ep-cnt {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  padding: 0 6px;
  line-height: 17px;
  border-radius: 999px;
  background: var(--chip-bg);
  color: var(--text-2);
}
.ep-btn.on .ep-cnt {
  background: rgb(99 102 241 / 28%);
  color: #fff;
}
.ep-hint {
  margin-left: auto;
  font-size: 12px;
}
/* 矮屏档：剧集栏改单行横向滚动——集数一多，换行会把整条栏撑到两三行高，列表窗跟着被吃掉 */
@media (max-height: 720px) {
  .lib-episodes {
    padding: 6px 10px;
    gap: 8px;
    flex-wrap: nowrap;
  }
  .ep-buttons {
    flex-wrap: nowrap;
    overflow-x: auto;
  }
  .ep-note {
    display: none;
  }
}
@media (max-width: 900px) {
  .ep-hint {
    margin-left: 0;
    flex-basis: 100%;
  }
  /* 单栏堆叠时剧集栏回到换行：窄屏上没有横向余量可滚，撑成一排会把标签和按钮挤出可视区 */
  .lib-episodes {
    flex-wrap: wrap;
  }
  .ep-buttons {
    flex-wrap: wrap;
    overflow-x: visible;
  }
}
</style>
