<script setup lang="ts">
import Icon from '../../components/common/Icon.vue'
import { fmtTime } from '../../lib/format'
import type { TemplatesApi, TemplateOriginFilter } from './use-templates'

const props = defineProps<{ t: TemplatesApi }>()
const {
  metas,
  metasLoading,
  listErr,
  selected,
  openTemplate,
  openNew,
  originFilter,
  total,
  setOriginFilter,
} = props.t

const ORIGIN_FILTERS: {
  value: TemplateOriginFilter
  label: string
  title: string
}[] = [
  { value: 'all', label: '全部', title: '全部模板' },
  { value: 'builtin', label: '内置', title: '系统出厂内置模板（只读）' },
  { value: 'custom', label: '自定义', title: '用户创建或另存副本的模板' },
  {
    value: 'conversation',
    label: 'Agent 生成',
    title:
      '对话中由 Agent 自动合成的临时流程：不进手动启动与排程的选择列表，随会话删除自动回收',
  },
]
</script>

<template>
  <aside class="panel list" aria-label="模板列表">
    <div class="lhead">
      <span
        >模板（{{
          originFilter === 'all' ? metas.length : `${metas.length} / ${total}`
        }}）</span
      >
      <button class="btn sm" @click="openNew">
        <Icon name="plus" :size="12" :stroke-width="2.2" /> 新建
      </button>
    </div>
    <div class="seg" role="group" aria-label="按来源筛选模板">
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
    <div class="items">
      <div v-if="listErr" class="err-text">{{ listErr }}</div>
      <div v-if="metasLoading" class="empty">加载中…</div>
      <div v-else-if="!metas.length" class="empty">
        <template v-if="originFilter !== 'all'">
          <div>该筛选下暂无模板</div>
          <button class="btn sm" @click="setOriginFilter('all')">
            查看全部
          </button>
        </template>
        <template v-else>暂无模板</template>
      </div>
      <button
        v-for="m in metas"
        :key="m.key"
        class="item"
        :class="{ active: selected === m.key }"
        @click="openTemplate(m.key)"
      >
        <div class="r1">
          <span class="k mono">{{ m.key }}</span>
          <span
            v-if="m.promptsDirty"
            class="badge skip"
            title="params.prompt_tpl 引用的提示词文件缺失"
            >引用缺失</span
          >
        </div>
        <div class="nm">{{ m.name }}</div>
        <div class="r2">
          <span
            v-if="m.origin === 'builtin'"
            class="chip builtin"
            title="系统内置模板·只读，可另存为副本自定义"
            >内置</span
          >
          <span
            v-else-if="m.origin === 'custom'"
            class="chip"
            title="自定义模板·可修改/删除"
            >自定义</span
          >
          <span
            v-else-if="m.origin === 'conversation'"
            class="chip builtin"
            title="对话中由 Agent 自动合成的临时流程·随会话删除自动回收"
            >Agent 生成</span
          >
          <span class="chip">{{ m.genre }}</span>
          <span class="chip">v{{ m.version }}</span>
          <span class="chip">{{ m.stepCount }} 步</span>
        </div>
        <div class="r3 muted">{{ fmtTime(m.updatedAt) }}</div>
      </button>
    </div>
  </aside>
</template>

<style scoped>
/* 外层把两栏收进一屏后由这里透传高度：筛选头不参与压缩，条目区承接滚动。
   面板高度不再按视口硬算，改由分栏骨架的拉伸给出，视口变化时两栏始终对齐 */
.list {
  width: 264px;
  flex: none;
  padding: 10px;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.lhead,
.seg {
  flex: none;
}

/* 只写 overflow-y 时 overflow-x 会被提升为 auto，凭空多出一条横向滚动条，故显式关掉。
   滚动条槽宽 10px 且真占位：滚动区外扩进面板内边距再补同宽右内边距，
   条目宽度与筛选头逐位一致，轨道挪进内边距区、不再紧贴条目右缘 */
.items {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  margin-right: -10px;
  padding-right: 10px;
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

.item .nm {
  font-size: 12px;
  color: var(--text-2);
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item .r2 {
  display: flex;
  gap: 5px;
  margin-top: 6px;
  flex-wrap: wrap;
}

.item .r3 {
  margin-top: 5px;
  font-size: 11px;
}

.item .chip.builtin {
  color: var(--text-3);
  border: 1px solid var(--border);
}
</style>
