<script setup lang="ts">
import type { Episode } from '../../lib/types'

withDefaults(
  defineProps<{
    episodes: Episode[]
    selectedId: number | null
    overviewLabel?: string
  }>(),
  { overviewLabel: '剧集总览' },
)
const emit = defineEmits<{ select: [id: number | null] }>()
</script>

<template>
  <div class="ep-bar panel" role="group" aria-label="选择剧集">
    <span class="ep-label">剧集</span>
    <div class="ep-buttons">
      <button
        type="button"
        class="ep-btn"
        :class="{ on: selectedId == null }"
        :aria-pressed="selectedId == null"
        @click="emit('select', null)"
      >
        {{ overviewLabel }}
      </button>
      <button
        v-for="ep in episodes"
        :key="ep.id"
        type="button"
        class="ep-btn"
        :class="{ on: selectedId === ep.id }"
        :title="
          ep.title ? `第 ${ep.number} 集 ${ep.title}` : `第 ${ep.number} 集`
        "
        :aria-pressed="selectedId === ep.id"
        @click="emit('select', ep.id)"
      >
        第 {{ ep.number }} 集
        <span v-if="ep.title" class="ep-t">{{ ep.title }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.ep-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 10px;
}

.ep-label {
  flex: none;
  font-size: 12px;
  color: var(--text-2);
}

.ep-buttons {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  padding-bottom: 2px;
}

.ep-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--panel-2);
  color: var(--text-2);
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background 0.15s,
    color 0.15s,
    border-color 0.15s;
}

.ep-btn:hover {
  color: var(--text);
  border-color: var(--border-strong);
}

.ep-btn.on {
  background: var(--accent-weak);
  border-color: rgb(99 102 241 / 48%);
  color: var(--text);
}

.ep-t {
  max-width: 112px;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--text-3);
  font-size: 11px;
}

.ep-btn.on .ep-t {
  color: var(--text-2);
}

@media (pointer: coarse), (max-width: 600px) {
  .ep-btn {
    min-height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ep-btn {
    transition: none;
  }
}
</style>
