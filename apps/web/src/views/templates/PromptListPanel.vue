<script setup lang="ts">
import Icon from '../../components/common/Icon.vue'
import { fmtSize, fmtTime } from '../../lib/format'
import type { PromptsApi, PromptOriginFilter } from './use-prompts'

const props = defineProps<{ p: PromptsApi }>()
const {
  prompts,
  pLoading,
  pListErr,
  pSelected,
  openPrompt,
  openNewPrompt,
  originFilter,
  total,
  setOriginFilter,
} = props.p

const ORIGIN_FILTERS: {
  value: PromptOriginFilter
  label: string
  title: string
}[] = [
  { value: 'all', label: '全部', title: '全部提示词' },
  { value: 'builtin', label: '内置', title: '系统出厂内置提示词（只读）' },
  { value: 'custom', label: '自定义', title: '用户新建的提示词' },
]
</script>

<template>
  <aside class="panel list" aria-label="提示词文件列表">
    <div class="lhead">
      <span
        >提示词（{{
          originFilter === 'all'
            ? prompts.length
            : `${prompts.length} / ${total}`
        }}）</span
      >
      <button class="btn sm" @click="openNewPrompt">
        <Icon name="plus" :size="12" :stroke-width="2.2" /> 新建
      </button>
    </div>
    <div class="seg" role="group" aria-label="按来源筛选提示词">
      <button
        v-for="f in ORIGIN_FILTERS"
        :key="f.value"
        class="segbtn"
        :class="{ on: originFilter === f.value }"
        :title="f.title"
        @click="setOriginFilter(f.value)"
      >
        {{ f.label }}
      </button>
    </div>
    <div v-if="pListErr" class="err-text">{{ pListErr }}</div>
    <div v-if="pLoading" class="empty">加载中…</div>
    <div v-else-if="!prompts.length" class="empty">
      <template v-if="originFilter !== 'all'">
        <div>该筛选下暂无文件</div>
        <button class="btn sm" @click="setOriginFilter('all')">查看全部</button>
      </template>
      <template v-else>workspace/prompts 下暂无文件</template>
    </div>
    <button
      v-for="p in prompts"
      :key="p.name"
      class="item"
      :class="{ active: pSelected === p.name }"
      @click="openPrompt(p.name)"
    >
      <div class="r1">
        <span class="k mono">{{ p.name }}</span>
        <span
          v-if="p.builtin"
          class="chip builtin"
          title="系统内置提示词·只读，不可修改/删除"
          >内置</span
        >
        <span v-else class="chip" title="自定义提示词·可修改/删除">自定义</span>
      </div>
      <div class="r3 muted">
        {{ fmtSize(p.size) }} · {{ fmtTime(p.updatedAt) }}
      </div>
    </button>
  </aside>
</template>

<style scoped>
.list {
  width: 264px;
  flex: none;
  padding: 10px;
  max-height: calc(100vh - 130px);
  overflow-y: auto;
}

.lhead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 4px 10px;
  color: var(--text-2);
  font-size: 12px;
  font-weight: 500;
  border-bottom: 1px solid var(--border);
  margin-bottom: 8px;
}

.seg {
  display: flex;
  gap: 3px;
  padding: 3px;
  margin-bottom: 8px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 8px;
}

.segbtn {
  flex: 1;
  border: none;
  background: transparent;
  color: var(--text-2);
  font-size: 11.5px;
  padding: 4px 2px;
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
  transition:
    background 0.15s,
    color 0.15s;
}

.segbtn:hover {
  color: var(--text);
  background: var(--hover);
}

.segbtn.on {
  background: rgb(99 102 241 / 18%);
  color: var(--text);
}

.empty .btn {
  margin-top: 8px;
}

.item {
  display: block;
  width: 100%;
  text-align: left;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text);
  border-radius: 10px;
  padding: 8px 10px;
  cursor: pointer;
  transition:
    background 0.15s,
    border-color 0.15s;
}

.item:hover {
  background: var(--hover);
}

.item.active {
  background: rgb(99 102 241 / 14%);
  border-color: rgb(99 102 241 / 32%);
}

.item .r1 {
  display: flex;
  align-items: center;
  gap: 7px;
  justify-content: space-between;
}

.item .k {
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item .r3 {
  margin-top: 5px;
  font-size: 11px;
}

.item .chip.builtin {
  flex: none;
  padding: 1px 6px;
  font-size: 10.5px;
  color: var(--text-3);
  border: 1px solid var(--border);
  border-radius: 999px;
}
</style>
