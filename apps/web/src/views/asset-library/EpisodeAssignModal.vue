<script setup lang="ts">
import { computed, ref } from 'vue'
import Modal from '../../components/common/Modal.vue'
import Icon from '../../components/common/Icon.vue'
import { episodeLinksApi } from '../../lib/api'
import type { AssetLibraryItem, ProjectEpisodeRow } from '../../lib/types'

const props = defineProps<{
  items: AssetLibraryItem[]
  episodes: ProjectEpisodeRow[]
  episodesErr?: string
}>()

const emit = defineEmits<{
  close: []
  done: [summary: string]
  'retry-episodes': []
}>()

type AssignMode = 'add' | 'remove'

interface PlanAction {
  episode: ProjectEpisodeRow
  item: AssetLibraryItem
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

const itemRows = ref<AssetLibraryItem[]>(
  props.items.map((it) => ({ ...it, episodes: [...it.episodes] })),
)
const episodeRows = ref<ProjectEpisodeRow[]>([...props.episodes])
const mode = ref<AssignMode>('add')
const chosen = ref<Set<number>>(new Set())
const running = ref(false)
const runErr = ref('')
const result = ref<{
  ok: number
  failed: Array<{ label: string; msg: string }>
} | null>(null)

const itemSummary = computed(() => {
  const names = itemRows.value.slice(0, 3).map((it) => it.name)
  const rest = itemRows.value.length - names.length
  return rest > 0
    ? `${names.join('、')} 等 ${itemRows.value.length} 项`
    : names.join('、')
})

const plan = computed(() => {
  const actions: PlanAction[] = []
  let skipped = 0
  for (const item of itemRows.value) {
    for (const episode of episodeRows.value) {
      if (!chosen.value.has(episode.id)) continue
      const linked = item.episodes.some((e) => e.episodeId === episode.id)
      const need = mode.value === 'add' ? !linked : linked
      if (need) actions.push({ episode, item })
      else skipped += 1
    }
  }
  return { actions, skipped }
})

function toggleEp(episodeId: number): void {
  const next = new Set(chosen.value)
  if (next.has(episodeId)) next.delete(episodeId)
  else next.add(episodeId)
  chosen.value = next
  runErr.value = ''
}

function toggleMode(next: AssignMode): void {
  mode.value = next
  runErr.value = ''
}

function applyLocalLink(a: PlanAction, currentMode: AssignMode): void {
  if (currentMode === 'add') {
    if (!a.item.episodes.some((e) => e.episodeId === a.episode.id)) {
      a.item.episodes.push({
        episodeId: a.episode.id,
        number: a.episode.number,
        title: a.episode.title,
      })
      a.item.episodes.sort(
        (x, y) => x.number - y.number || x.episodeId - y.episodeId,
      )
    }
  } else {
    a.item.episodes = a.item.episodes.filter(
      (e) => e.episodeId !== a.episode.id,
    )
  }
}

async function apply(): Promise<void> {
  if (running.value) return
  if (chosen.value.size === 0) {
    runErr.value = '请先选择至少一集'
    return
  }
  const acts = plan.value.actions
  if (acts.length === 0) {
    runErr.value =
      mode.value === 'add'
        ? '所选条目已全部属于所选集，无需新增'
        : '所选条目均不属于所选集，无需移出'
    return
  }
  running.value = true
  runErr.value = ''
  result.value = null
  const currentMode = mode.value
  let ok = 0
  const failed: Array<{ label: string; msg: string }> = []
  for (const a of acts) {
    try {
      if (currentMode === 'add')
        await episodeLinksApi.add(a.episode.id, a.item.kind, a.item.id)
      else await episodeLinksApi.remove(a.episode.id, a.item.kind, a.item.id)
      ok += 1
      applyLocalLink(a, currentMode)
    } catch (e) {
      failed.push({
        label: `${a.item.name} · 第 ${a.episode.number} 集`,
        msg: errMsg(e),
      })
    }
  }
  running.value = false
  result.value = { ok, failed }
  if (ok > 0) {
    emit(
      'done',
      `${currentMode === 'add' ? '加入' : '移出'}集关联：成功 ${ok} 条${failed.length ? `，失败 ${failed.length} 条` : ''}`,
    )
  }
}
</script>

<template>
  <Modal
    :title="`按集归类（已选 ${itemRows.length} 项）`"
    :width="580"
    @close="emit('close')"
  >
    <div class="assign-head">
      <div
        class="item-line muted"
        :title="itemRows.map((i) => i.name).join('、')"
      >
        条目：{{ itemSummary }}
      </div>
      <div class="mode-row" role="group" aria-label="归类方向">
        <button
          type="button"
          class="btn sm"
          :class="{ primary: mode === 'add' }"
          :aria-pressed="mode === 'add'"
          :disabled="running"
          @click="toggleMode('add')"
        >
          加入所选集
        </button>
        <button
          type="button"
          class="btn sm"
          :class="{ primary: mode === 'remove' }"
          :aria-pressed="mode === 'remove'"
          :disabled="running"
          @click="toggleMode('remove')"
        >
          移出所选集
        </button>
      </div>
    </div>

    <div v-if="episodesErr" class="err-text">
      集列表加载失败：{{ episodesErr }}
      <button
        type="button"
        class="btn sm"
        :disabled="running"
        @click="emit('retry-episodes')"
      >
        重试
      </button>
    </div>
    <div v-else-if="!episodeRows.length" class="empty assign-empty">
      项目尚未建立剧集：先到项目页建立剧集后再按集归类。
    </div>
    <div v-else class="ep-list">
      <label v-for="ep in episodeRows" :key="ep.id" class="ep-row">
        <input
          type="checkbox"
          :checked="chosen.has(ep.id)"
          :disabled="running"
          @change="toggleEp(ep.id)"
        />
        <span class="ep-name">第 {{ ep.number }} 集</span>
        <span v-if="ep.title" class="muted ep-title">{{ ep.title }}</span>
        <span class="muted ep-nodes">节点 {{ ep.nodeCount }}</span>
      </label>
    </div>

    <div class="plan-line" role="status">
      <template v-if="!episodeRows.length">请先建立项目剧集。</template>
      <template v-else-if="!chosen.size">
        请选择要{{ mode === 'add' ? '加入' : '移出' }}的集。
      </template>
      <template v-else-if="plan.actions.length === 0">
        {{
          mode === 'add'
            ? '所选条目已全部属于所选集，无需新增。'
            : '所选条目均不属于所选集，无需移出。'
        }}（跳过 {{ plan.skipped }} 组）
      </template>
      <template v-else>
        将{{ mode === 'add' ? '新增' : '移除' }}
        <strong>{{ plan.actions.length }}</strong> 条关联，跳过
        {{ plan.skipped }} 组（{{ mode === 'add' ? '已关联' : '未关联' }}）。
      </template>
    </div>

    <div v-if="runErr" class="err-text">{{ runErr }}</div>
    <div v-if="result" class="assign-result" role="status">
      <div class="res-head">
        <Icon name="check" :size="14" />
        上次执行结果：成功 {{ result.ok }} 条，失败
        {{ result.failed.length }} 条
      </div>
      <ul v-if="result.failed.length" class="fail-list">
        <li v-for="(f, idx) in result.failed.slice(0, 20)" :key="idx">
          {{ f.label }}：{{ f.msg }}
        </li>
      </ul>
      <div v-if="result.failed.length > 20" class="muted">
        …另有 {{ result.failed.length - 20 }} 条失败未列出
      </div>
    </div>

    <template #footer>
      <button
        type="button"
        class="btn"
        :disabled="running"
        @click="emit('close')"
      >
        {{ result && !running ? '关闭' : '取消' }}
      </button>
      <button
        type="button"
        class="btn primary"
        :disabled="running || !episodeRows.length || !chosen.size"
        @click="apply"
      >
        {{
          running
            ? '处理中…'
            : `${mode === 'add' ? '加入' : '移出'}关联（${plan.actions.length}）`
        }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.assign-head {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 10px;
}
.item-line {
  font-size: 12px;
  line-height: 1.5;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mode-row {
  display: flex;
  gap: 6px;
}
.assign-empty {
  padding: 18px 0;
}
.ep-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 220px;
  overflow-y: auto;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--panel-2);
}
.ep-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 2px;
  cursor: pointer;
}
.ep-name {
  font-size: 13px;
  color: var(--text);
}
.ep-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ep-nodes {
  flex: none;
  margin-left: auto;
}
.plan-line {
  margin-top: 10px;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text-2);
}
.plan-line strong {
  color: var(--text);
}
.assign-result {
  margin-top: 10px;
  padding: 9px 11px;
  border-radius: 9px;
  border: 1px solid rgb(34 197 94 / 32%);
  background: var(--ok-weak);
  color: var(--text);
  font-size: 12.5px;
}
.res-head {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--ok);
  font-weight: 500;
}
.fail-list {
  margin: 6px 0 0;
  padding-left: 18px;
  color: var(--bad);
  font-size: 12px;
  line-height: 1.5;
}
</style>
