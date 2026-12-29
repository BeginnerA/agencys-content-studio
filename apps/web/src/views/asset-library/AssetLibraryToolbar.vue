<script setup lang="ts">
import { computed } from 'vue'
import Icon from '../../components/common/Icon.vue'
import Select from '../../components/common/Select.vue'
import { PROJECT_ASPECT_OPTIONS } from '../../lib/aspect'
import type { CanvasListItem, ProjectDetail } from '../../lib/types'

const props = defineProps<{
  project: ProjectDetail | null
  pinnedPresetNames: string[]
  aspectDraft: string
  aspectSaving: boolean
  canvases: CanvasListItem[]
  selectedCanvasId: number | null
  selectedCanvas: CanvasListItem | null
  canvasLoading: boolean
  canvasErr: string
  nodeTotal: number
  canvasKindStats: Array<{ key: string; label: string; count: number }>
}>()

const emit = defineEmits<{
  openPreset: []
  pickAspect: [value: string]
  setCanvas: [id: number]
  retryDoc: []
  retryCanvases: []
}>()

const aspectOptions = computed(() => [
  { value: '', label: '未设置（节点各自指定）' },
  ...PROJECT_ASPECT_OPTIONS.map((o) => ({ value: o.value, label: o.label })),
])
const canvasOptions = computed(() =>
  props.canvases.map((c) => ({ value: c.id, label: c.name })),
)

function onAspectChange(value: string): void {
  emit('pickAspect', value)
}

function onCanvasChange(value: number | null): void {
  const n = Number(value)
  if (Number.isInteger(n) && n > 0) emit('setCanvas', n)
}
</script>

<template>
  <section class="panel top-bar" aria-label="项目钉住设置与节点统计">
    <div class="tb-group">
      <span class="tb-label">风格预设</span>
      <span
        class="tb-val"
        :title="pinnedPresetNames.join('、') || '项目未钉住风格预设'"
      >
        {{ pinnedPresetNames.length ? pinnedPresetNames.join('、') : '未钉住' }}
      </span>
      <button
        type="button"
        class="btn sm"
        :disabled="!project"
        title="选择项目钉住的风格预设"
        @click="emit('openPreset')"
      >
        <Icon name="palette" :size="14" /> 修改
      </button>
    </div>

    <div class="tb-group">
      <label class="tb-label" for="lib-aspect-select">全局比例</label>
      <Select
        id="lib-aspect-select"
        class="tb-select"
        :model-value="aspectDraft"
        :options="aspectOptions"
        :disabled="!project || aspectSaving"
        @change="onAspectChange"
      />
      <span v-if="aspectSaving" class="muted tb-hint">保存中…</span>
    </div>

    <div class="tb-group tb-stats">
      <span class="tb-label">节点统计</span>
      <template v-if="canvases.length">
        <Select
          v-if="canvases.length > 1"
          class="tb-select tb-canvas-select"
          :model-value="selectedCanvasId"
          :options="canvasOptions"
          aria-label="选择画布查看节点统计"
          @change="onCanvasChange"
        />
        <span v-else class="tb-val" :title="selectedCanvas?.name ?? ''">
          {{ selectedCanvas?.name ?? '画布' }}
        </span>
        <span v-if="canvasLoading" class="muted tb-hint">加载中…</span>
        <span v-else-if="canvasErr" class="err-inline">
          统计读取失败
          <button type="button" class="btn sm" @click="emit('retryDoc')">
            重试
          </button>
        </span>
        <template v-else>
          <span class="tb-count">节点 {{ nodeTotal }}</span>
          <span
            v-for="k in canvasKindStats"
            :key="k.key"
            class="chip stat-chip"
          >
            {{ k.label }} {{ k.count }}
          </span>
        </template>
      </template>
      <span v-else-if="canvasErr" class="err-inline">
        画布目录加载失败：{{ canvasErr }}
        <button type="button" class="btn sm" @click="emit('retryCanvases')">
          重试
        </button>
      </span>
      <span v-else class="tb-val muted">节点 0（尚无画布）</span>
    </div>
  </section>
</template>

<style scoped>
.top-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 22px;
  padding: 11px 14px;
}
.tb-group {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.tb-label {
  flex: none;
  font-size: 12px;
  color: var(--text-2);
}
.tb-val {
  font-size: 13px;
  color: var(--text);
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tb-hint {
  font-size: 12px;
}
.tb-select {
  width: auto;
  min-width: 120px;
  max-width: 240px;
  font-size: 12.5px;
}
.tb-select :deep(.u-select-trigger) {
  padding: 5px 8px;
}
.tb-canvas-select {
  min-width: 130px;
}
.tb-stats {
  flex: 1;
}
.tb-count {
  font-size: 13px;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}
.stat-chip {
  font-size: 11px;
  padding: 1px 8px;
  font-variant-numeric: tabular-nums;
}
.err-inline {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--bad);
}
/* 矮屏档：工具条锁定在页面顶部不参与滚动，它的行高直接从列表窗里扣，
   所以内边距与组间距随视口一起收 */
@media (max-height: 720px) {
  .top-bar {
    padding: 7px 12px;
    gap: 8px 18px;
  }
}
</style>
