<script setup lang="ts">
/**
 * 模板配置速查弹层：把 YAML 模板字段/动作/输入类型翻译成通俗说明。
 * 供 TemplatesView「字段速查」按钮打开；内容数据来自 lib/template-dict.ts。
 * 条数多到需要检索，故顶部有「关键词 + 分组」两级筛选（判据在 template-dict 的纯函数里）；
 * 筛选是进弹层那一下的动作，不随列表吸顶。
 */
import { computed, ref } from 'vue'
import Modal from '../common/Modal.vue'
import Icon from '../common/Icon.vue'
import {
  HELP_GROUPS,
  filterHelp,
  splitHighlight,
  type HighlightSlice,
} from '../../lib/template-dict'

const emit = defineEmits<{ close: [] }>()

const query = ref('')
/** 空串 = 不限分组 */
const activeGroup = ref('')

/** 只按关键词筛（不带分组），用于给分组筹码标命中数 */
const searched = computed(() => filterHelp(HELP_GROUPS, query.value))
/** 弹层实际渲染的分组 */
const shown = computed(() =>
  filterHelp(HELP_GROUPS, query.value, activeGroup.value || undefined),
)
const filtered = computed(
  () => query.value.trim() !== '' || activeGroup.value !== '',
)
const chips = computed(() =>
  HELP_GROUPS.map((g) => ({
    title: g.title,
    label: chipLabel(g.title),
    count:
      searched.value.groups.find((m) => m.group.title === g.title)?.items
        .length ?? 0,
  })),
)

/** 筹码空间有限，标题只取括号前的主干（「流水线步骤 steps（按顺序做哪些事）」→「流水线步骤 steps」） */
function chipLabel(title: string): string {
  return title.split('（')[0]?.trim() ?? title
}

interface HelpRow {
  name: HighlightSlice[]
  desc: HighlightSlice[]
  example?: string
  req?: boolean
}

/** 渲染模型：把命中标的文本预先切成片段，模板里只负责上色 */
const blocks = computed(() =>
  shown.value.groups.map((m) => ({
    title: m.group.title,
    note: m.group.note,
    items: m.items.map<HelpRow>((it) => ({
      name: splitHighlight(it.name, query.value),
      desc: splitHighlight(it.desc, query.value),
      example: it.example,
      req: it.req,
    })),
  })),
)

function reset(): void {
  query.value = ''
  activeGroup.value = ''
}
</script>

<template>
  <Modal title="模板配置速查（字段说明）" :width="720" @close="emit('close')">
    <div class="bar">
      <label class="search">
        <Icon name="search" :size="13" />
        <input
          v-model="query"
          type="search"
          placeholder="搜索字段名 / 说明里的词，如 gate、并发"
          aria-label="搜索模板字段说明"
        />
      </label>
      <span class="cnt" aria-live="polite">
        {{
          filtered
            ? `命中 ${shown.hits} / 共 ${shown.total} 条`
            : `共 ${shown.total} 条说明`
        }}
      </span>
      <button v-if="filtered" class="clr" type="button" @click="reset">
        <Icon name="x" :size="12" :stroke-width="2" /> 清空筛选
      </button>
      <div class="chips">
        <button
          class="chip"
          :class="{ on: activeGroup === '' }"
          type="button"
          :aria-pressed="activeGroup === ''"
          @click="activeGroup = ''"
        >
          全部 {{ searched.hits }}
        </button>
        <button
          v-for="c in chips"
          :key="c.title"
          class="chip"
          :class="{
            on: activeGroup === c.title,
            dim: filtered && c.count === 0,
          }"
          type="button"
          :aria-pressed="activeGroup === c.title"
          :title="c.title"
          @click="activeGroup = activeGroup === c.title ? '' : c.title"
        >
          {{ c.label }} {{ c.count }}
        </button>
      </div>
    </div>

    <p v-if="!filtered" class="lead muted">
      模板是一份 YAML
      说明书：启动时问使用者什么、流水线按什么步骤做什么。下面每个字段都可以组合使用——不需要全部用到。
    </p>

    <div v-if="!shown.hits" class="empty">
      没有匹配的字段说明。换个词试试——搜的是字段名、说明正文和示例，比如
      <code>gate</code
      >、<code>batch</code>、<code>并发</code>、<code>字幕</code>。
    </div>

    <section
      v-for="b in blocks"
      :key="b.title"
      class="grp"
      :aria-label="b.title"
    >
      <h3 class="grp-t">{{ b.title }}</h3>
      <p v-if="b.note" class="grp-note">{{ b.note }}</p>
      <ul class="items">
        <li v-for="(it, i) in b.items" :key="`${b.title}-${i}`" class="it">
          <div class="it-h">
            <code class="it-n"
              ><span
                v-for="(s, j) in it.name"
                :key="j"
                :class="{ hit: s.hit }"
                >{{ s.text }}</span
              ></code
            >
            <code v-if="it.example" class="it-ex">{{ it.example }}</code>
            <span v-if="it.req" class="it-req">必填</span>
          </div>
          <div class="it-d">
            <span v-for="(s, j) in it.desc" :key="j" :class="{ hit: s.hit }">{{
              s.text
            }}</span>
          </div>
        </li>
      </ul>
    </section>
  </Modal>
</template>

<style scoped>
.bar {
  margin: -16px -16px 12px;
  padding: 12px 16px 10px;
  background: var(--panel);
  border-bottom: 1px solid var(--border);
}

.search {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 9px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--panel-2);
  color: var(--text-3);
  transition: border-color 0.16s;
}

.search:focus-within {
  border-color: rgb(99 102 241 / 55%);
}

.search input {
  border: none;
  background: none;
  outline: none;
  color: var(--text);
  font-size: 12.5px;
  width: 260px;
  padding: 0;
}

.cnt {
  margin-left: 10px;
  font-size: 11.5px;
  color: var(--text-3);
}

.clr {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: 8px;
  padding: 3px 8px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: none;
  color: var(--text-3);
  font-size: 11.5px;
  cursor: pointer;
}

.clr:hover {
  color: var(--text);
  background: var(--hover);
}

.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 9px;
}

.chip {
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--panel-2);
  color: var(--text-2);
  font-size: 11.5px;
  cursor: pointer;
  transition: all 0.15s;
}

.chip:hover {
  color: var(--text);
}

.chip.on {
  color: #a5b4fc;
  border-color: var(--accent);
  background: var(--accent-weak);
}

.chip.dim {
  opacity: 0.45;
}

.lead {
  font-size: 12.5px;
  line-height: 1.7;
  margin: 0 0 14px;
}

.empty {
  font-size: 12.5px;
  color: var(--text-3);
  line-height: 1.7;
  padding: 18px 2px;
}

.empty code {
  font-family: var(--mono);
  font-size: 11.5px;
  color: var(--text-2);
  background: var(--code-bg);
  border-radius: 4px;
  padding: 0 4px;
}

.grp {
  margin-bottom: 18px;
}

.grp:last-child {
  margin-bottom: 0;
}

.grp-t {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  margin: 0;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border);
}

.grp-note {
  font-size: 11.5px;
  color: var(--text-3);
  line-height: 1.6;
  margin: 6px 0 2px;
}

.items {
  list-style: none;
  margin: 0;
  padding: 0;
}

.it {
  padding: 7px 2px 8px;
  border-bottom: 1px dashed rgb(148 163 184 / 14%);
}

.it:last-child {
  border-bottom: none;
}

.it-h {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.it-n {
  font-family: var(--mono);
  font-size: 12.5px;
  font-weight: 600;
  color: #a5b4fc;
}

.it-req {
  font-size: 10.5px;
  color: var(--warn);
  border: 1px solid currentColor;
  border-radius: 5px;
  padding: 0 5px;
  line-height: 1.6;
}

.it-ex {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-3);
  background: var(--code-bg);
  border: 1px solid var(--border);
  border-radius: 5px;
  padding: 0 6px;
  line-height: 1.7;
  word-break: break-all;
}

.it-d {
  font-size: 12px;
  color: var(--text-2);
  line-height: 1.65;
  margin-top: 3px;
}

.hit {
  color: var(--text);
  background: rgb(250 204 21 / 22%);
  border-radius: 3px;
  padding: 0 1px;
}

@media (prefers-reduced-motion: reduce) {
  .chip {
    transition: none;
  }
}
</style>
