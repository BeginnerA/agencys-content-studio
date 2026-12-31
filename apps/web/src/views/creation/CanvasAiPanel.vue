<script setup lang="ts">
import { ref, watch } from 'vue'
import Icon from '../../components/common/Icon.vue'
import { workspaceApi } from '../../lib/api'
import { fmtTime } from '../../lib/format'
import type { WorkspaceListItem } from '../../lib/types'

const props = defineProps<{ projectId: number }>()
const emit = defineEmits<{ close: [] }>()

type Tone = 'run' | 'warn' | 'ok' | 'dim'

const items = ref<WorkspaceListItem[]>([])
const loading = ref(false)
const loaded = ref(false)
const err = ref('')
let seq = 0

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function statusOf(item: WorkspaceListItem): { label: string; tone: Tone } {
  if (item.status === 'working') return { label: '制作中', tone: 'run' }
  if (item.status === 'waiting_user') return { label: '待确认', tone: 'warn' }
  if (item.versionCount > 0) return { label: '已完成', tone: 'ok' }
  return { label: '草稿', tone: 'dim' }
}

async function load(): Promise<void> {
  const pid = props.projectId
  const my = ++seq
  loading.value = true
  err.value = ''
  try {
    const acc: WorkspaceListItem[] = []
    let total = 0
    do {
      const res = await workspaceApi.list(`?limit=50&offset=${acc.length}`)
      if (my !== seq || props.projectId !== pid) return
      total = res.total
      if (!res.items.length) break
      acc.push(...res.items)
    } while (acc.length < total)
    if (my !== seq || props.projectId !== pid) return
    items.value = acc.filter((x) => x.projectId === pid)
    loaded.value = true
  } catch (e) {
    if (my !== seq || props.projectId !== pid) return
    err.value = errText(e)
  } finally {
    if (my === seq) loading.value = false
  }
}

watch(
  () => props.projectId,
  () => {
    items.value = []
    loaded.value = false
    void load()
  },
  { immediate: true },
)
</script>

<template>
  <aside class="ai-drawer panel" aria-label="与 AI 对话">
    <div class="ai-h">
      <Icon name="chat" :size="15" />
      <span>与 AI 对话</span>
      <span v-if="loaded && !loading" class="muted mini">
        {{ items.length }} 条
      </span>
      <button type="button" class="iconbtn" title="收起" @click="emit('close')">
        <Icon name="x" :size="12" />
      </button>
    </div>

    <p class="ai-lead muted mini">
      复用轻松创作工作区：打开本项目的对话会话继续与 AI
      协作，或发起新的创作对话。
    </p>

    <div v-if="loading && !loaded" class="ai-state">
      <Icon name="clock" :size="15" /> 正在加载对话…
    </div>

    <div v-else-if="err" class="ai-state bad" role="alert">
      <span class="err-text">{{ err }}</span>
      <button type="button" class="btn sm quiet" @click="load">重试</button>
    </div>

    <div v-else-if="!items.length" class="ai-empty">
      <Icon name="chat" :size="22" />
      <strong>该项目还没有对话记录</strong>
      <p class="muted mini">
        在轻松创作工作台发起对话并关联本项目后，会话会出现在这里。
      </p>
    </div>

    <div v-else class="ai-list">
      <RouterLink
        v-for="item in items"
        :key="item.id"
        class="ai-item"
        :to="`/create/${item.id}`"
        :title="`打开对话：${item.title}`"
      >
        <div class="ai-item-top">
          <span class="ai-item-title">{{ item.title }}</span>
          <span class="ai-status" :class="statusOf(item).tone">
            {{ statusOf(item).label }}
          </span>
        </div>
        <p v-if="item.brief" class="ai-item-brief">{{ item.brief }}</p>
        <div class="ai-item-meta muted mini">
          <span v-if="item.versionCount">v{{ item.versionCount }}</span>
          <span>{{ fmtTime(item.updatedAt) }}</span>
        </div>
      </RouterLink>
    </div>

    <div class="ai-foot">
      <RouterLink class="btn sm" to="/create" @click="emit('close')">
        <Icon name="plus" :size="13" /> 新建对话
      </RouterLink>
      <button
        type="button"
        class="btn sm quiet"
        :disabled="loading"
        @click="load"
      >
        <Icon name="refresh" :size="13" /> {{ loading ? '刷新中…' : '刷新' }}
      </button>
    </div>
  </aside>
</template>

<style scoped>
.mini {
  font-size: 11px;
}

.iconbtn {
  display: flex;
  padding: 3px;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--text-3);
  cursor: pointer;
}

.iconbtn:hover {
  background: var(--hover);
  color: var(--text);
}

.ai-drawer {
  position: absolute;
  top: 72px;
  right: 16px;
  bottom: 16px;
  z-index: 12;
  display: flex;
  flex-direction: column;
  gap: 9px;
  width: min(340px, calc(100% - 32px));
  padding: 12px 12px 14px;
  border: 1px solid var(--border);
  border-radius: 16px;
  background: var(--panel);
  box-shadow: var(--shadow-lg);
  overflow-y: auto;
}

.ai-h {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 13.5px;
  font-weight: 700;
}

.ai-h .iconbtn {
  margin-left: auto;
}

.ai-lead {
  margin: 0;
  line-height: 1.6;
}

.ai-state {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 12px;
  border-radius: 9px;
  background: var(--panel-2);
  color: var(--text-2);
  font-size: 12px;
}

.ai-state.bad {
  border: 1px solid rgb(239 68 68 / 38%);
  background: var(--bad-weak);
}

.ai-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 22px 12px;
  border: 1px dashed var(--border-strong);
  border-radius: 10px;
  text-align: center;
  color: var(--text-2);
}

.ai-empty strong {
  font-size: 13px;
  color: var(--text);
}

.ai-empty p {
  margin: 0;
  line-height: 1.55;
}

.ai-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ai-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 9px 10px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--panel-2);
  color: var(--text);
  text-decoration: none;
  transition:
    background 0.15s,
    border-color 0.15s;
}

.ai-item:hover {
  background: var(--hover);
  border-color: var(--border-strong);
  text-decoration: none;
}

.ai-item-top {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.ai-item-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  font-weight: 600;
}

.ai-status {
  flex: none;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  line-height: 17px;
}

.ai-status.run {
  background: var(--run-weak);
  color: var(--run);
}

.ai-status.warn {
  background: var(--warn-weak);
  color: var(--warn);
}

.ai-status.ok {
  background: var(--ok-weak);
  color: var(--ok);
}

.ai-status.dim {
  background: var(--chip-bg);
  color: var(--text-3);
}

.ai-item-brief {
  margin: 0;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  color: var(--text-2);
  font-size: 11.5px;
  line-height: 1.55;
}

.ai-item-meta {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ai-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: auto;
  padding-top: 8px;
  border-top: 1px solid var(--border);
}

.ai-foot .btn {
  text-decoration: none;
}

@media (pointer: coarse), (max-width: 600px) {
  .ai-item,
  .ai-foot .btn {
    min-height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ai-item {
    transition: none;
  }
}
</style>
