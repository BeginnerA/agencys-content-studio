<script setup lang="ts">
/**
 * 合规面板视图层：词库行级增删改 + 补充建议采纳两块面板的模板与样式。
 * 状态与写面在 use-compliance-panel.ts（≤800 行红线拆分，行为零变更）。
 */
import { computed } from 'vue'
import Icon from '../../components/common/Icon.vue'
import ProvenanceBadge from '../../components/common/ProvenanceBadge.vue'
import SearchSelect from '../../components/common/SearchSelect.vue'
import Select from '../../components/common/Select.vue'
import { useCompliancePanel } from './use-compliance-panel'

const {
  loading,
  err,
  msg,
  busy,
  projects,
  projectId,
  list,
  items,
  suggestions,
  selected,
  loadingSuggest,
  adopting,
  filters,
  adding,
  draft,
  editingLine,
  editDraft,
  catCustom,
  catList,
  catOptions,
  catChoices,
  filtering,
  emptyLibrary,
  LEVELS,
  LEVEL_FILTERS,
  NEW_CATEGORY,
  onQuery,
  toggleCategory,
  clearFilters,
  setLevel,
  startAdd,
  saveAdd,
  startEdit,
  cancelEdit,
  onCatPick,
  saveEdit,
  removeRow,
  resetBuiltin,
  loadSuggest,
  keyOf,
  toggle,
  toggleAll,
  adopt,
} = useCompliancePanel()

const catSelectOptions = computed(() => [
  ...catChoices.value.map((c) => ({ value: c, label: c })),
  { value: NEW_CATEGORY, label: '＋ 新类别…' },
])
const projectOptions = computed<Array<{ value: number | ''; label: string }>>(
  () => [
    { value: '', label: '全域项目' },
    ...projects.value.map((p) => ({ value: p.id, label: p.name })),
  ],
)
</script>
<template>
  <div class="compliance-panel">
    <div v-if="err" class="err-text">{{ err }}</div>
    <!-- 写操作回执：一次动作一句结论，跟着错误位走，避免用户不确定「保存」到底成没成 -->
    <div v-if="msg" class="cp-msg ok">{{ msg }}</div>
    <div v-if="loading" class="empty">加载中…</div>

    <template v-if="!loading">
      <!-- 词库维护 -->
      <div class="panel cp-view">
        <div class="cp-header">
          <h3><Icon name="check" :size="15" /> 合规词库</h3>
          <div class="cp-tools">
            <!-- 统一徽标：仅兜底时提示（用户自有词库非「自动值」，不加噪） -->
            <ProvenanceBadge
              v-if="list?.source === 'builtin'"
              kind="builtin"
              text="基准词库兜底"
              title="词库文件缺失，当前生效的是代码内置出厂词库（按《广告法》与内容禁令、标识义务法规族整理；新增或恢复出厂后自动切回用户词库）"
            />
            <button
              class="btn primary sm"
              :disabled="busy || adding"
              @click="startAdd"
            >
              新增规则
            </button>
          </div>
        </div>
        <div class="cp-total">
          共 <strong>{{ list?.total ?? 0 }}</strong> 条规则
          <span v-if="filtering" class="muted">
            · 当前筛选命中 {{ list?.matched ?? 0 }} 条</span
          >
        </div>
        <div class="cp-tools cp-filter">
          <input
            v-model="filters.q"
            type="search"
            class="cp-q"
            placeholder="搜索词 / 类别…"
            @input="onQuery"
          />
          <div class="seg" role="group" aria-label="级别筛选">
            <button
              v-for="o in LEVEL_FILTERS"
              :key="o.value"
              type="button"
              :class="[o.tint, { on: filters.level === o.value }]"
              @click="setLevel(o.value)"
            >
              {{ o.label }}
            </button>
          </div>
          <button v-if="filtering" class="btn sm" @click="clearFilters">
            清除筛选
          </button>
        </div>
        <div v-if="catList.length" class="cp-cats">
          <button
            v-for="[c, n] in catList"
            :key="c"
            class="cat"
            :class="{ on: filters.category === c }"
            @click="toggleCategory(c)"
          >
            {{ c }} <b>{{ n }}</b>
          </button>
        </div>
        <div v-if="emptyLibrary" class="cp-warn">
          <Icon name="alert" :size="13" />
          <span>词库为空，合规扫描不生效（任何文案都会判为通过）。</span>
          <button class="btn danger sm" :disabled="busy" @click="resetBuiltin">
            恢复出厂基准词
          </button>
        </div>

        <form v-if="adding" class="cp-add" @submit.prevent="saveAdd">
          <SearchSelect
            v-model="draft.category"
            :options="catOptions"
            class="cp-add-cat"
            placeholder="类别（可选已有或新写）"
            aria-label="类别"
          />
          <input
            v-model="draft.word"
            class="cp-add-word"
            placeholder="词或短语"
            aria-label="词"
          />
          <div class="seg" role="group" aria-label="级别">
            <button
              v-for="l in LEVELS"
              :key="l"
              type="button"
              :class="['lv-' + l, { on: draft.level === l }]"
              @click="draft.level = l"
            >
              {{ l }}
            </button>
          </div>
          <input
            v-model.number="draft.maxCount"
            class="cp-quota"
            type="number"
            min="0"
            step="1"
            aria-label="允许次数"
            title="放行配额：出现 ≤ 该次数不算违规；0 = 出现一次即命中"
          />
          <button
            type="submit"
            class="btn primary sm"
            :disabled="busy || !draft.word.trim()"
          >
            保存
          </button>
          <button type="button" class="btn sm" @click="adding = false">
            取消
          </button>
        </form>
        <div v-if="items.length" class="cp-rules-scroll">
          <table class="tbl cp-rules">
            <thead>
              <tr>
                <th>类别</th>
                <th>词</th>
                <th>级别</th>
                <th class="cp-quota">允许次数</th>
                <th class="cp-op">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in items" :key="row.lineNo">
                <template v-if="editingLine === row.lineNo">
                  <td>
                    <Select
                      v-if="!catCustom"
                      v-model="editDraft.category"
                      class="cp-cat"
                      :options="catSelectOptions"
                      aria-label="类别"
                      @change="onCatPick"
                    />
                    <input
                      v-else
                      v-model="editDraft.category"
                      class="cp-cat"
                      placeholder="新类别名"
                      aria-label="新类别"
                    />
                  </td>
                  <td>
                    <input v-model="editDraft.word" aria-label="词" />
                  </td>
                  <td>
                    <div class="seg" role="group" aria-label="级别">
                      <button
                        v-for="l in LEVELS"
                        :key="l"
                        type="button"
                        :class="['lv-' + l, { on: editDraft.level === l }]"
                        @click="editDraft.level = l"
                      >
                        {{ l }}
                      </button>
                    </div>
                  </td>
                  <td>
                    <input
                      v-model.number="editDraft.maxCount"
                      class="cp-quota"
                      type="number"
                      min="0"
                      step="1"
                      aria-label="允许次数"
                    />
                  </td>
                  <td class="cp-op">
                    <button
                      class="btn primary sm"
                      :disabled="busy || !editDraft.word.trim()"
                      @click="saveEdit(row)"
                    >
                      保存
                    </button>
                    <button class="btn sm" @click="cancelEdit">取消</button>
                  </td>
                </template>
                <template v-else>
                  <td class="muted">{{ row.category }}</td>
                  <td>
                    <strong>{{ row.word }}</strong>
                  </td>
                  <td>
                    <span class="lv" :class="row.level">{{ row.level }}</span>
                  </td>
                  <td class="mono cp-quota">{{ row.maxCount }}</td>
                  <td class="cp-op">
                    <template v-if="row.editable">
                      <button
                        class="btn sm"
                        :disabled="busy || adding"
                        @click="startEdit(row)"
                      >
                        编辑
                      </button>
                      <button
                        class="btn sm danger"
                        :disabled="busy"
                        @click="removeRow(row)"
                      >
                        删除
                      </button>
                    </template>
                    <span
                      v-else
                      class="muted sm"
                      title="词库文件缺失，当前生效的是代码内置基准地板"
                    >
                      内置地板 · 不可按行改删
                    </span>
                  </td>
                </template>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-else-if="filtering" class="empty sm">没有匹配的规则。</div>
      </div>

      <!-- 补充建议 -->
      <div class="panel cp-suggest">
        <div class="cp-header">
          <h3>
            <Icon name="sparkles" :size="15" /> 词库补充建议
            <ProvenanceBadge
              kind="suggest"
              text="复审结论聚合"
              title="候选词来自已付费的合规复审产物（零新计费）；仅提示未执行，需人工勾选采纳"
            />
          </h3>
          <div class="cp-tools">
            <Select
              v-model="projectId"
              :options="projectOptions"
              aria-label="选择项目"
            />
            <button
              class="btn primary sm"
              :disabled="loadingSuggest"
              @click="loadSuggest"
            >
              <Icon name="sparkles" :size="12" />
              {{ loadingSuggest ? '聚合中…' : '生成建议' }}
            </button>
          </div>
        </div>
        <p class="muted sm">
          从既有合规复审结论中聚合高频风险词（零新计费）。建议一律 warn
          起步，是否升级为 block
          属法务人工判断——采纳后可在上方词库表里改级别与放行配额。
        </p>

        <div v-if="suggestions.length" class="cp-sg-actions">
          <button class="btn sm" @click="toggleAll">
            {{ selected.size === suggestions.length ? '取消全选' : '全选' }}
          </button>
          <button
            class="btn sm primary"
            :disabled="adopting || busy || !selected.size"
            @click="adopt"
          >
            {{ adopting ? '追加中…' : `采纳选中 ${selected.size} 条` }}
          </button>
        </div>
        <div v-if="suggestions.length" class="cp-sg-scroll">
          <table class="tbl cp-sg">
            <thead>
              <tr>
                <th style="width: 34px"></th>
                <th>类别</th>
                <th>候选词</th>
                <th>级别</th>
                <th>次数</th>
                <th>依据</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in suggestions" :key="keyOf(r)">
                <td>
                  <input
                    type="checkbox"
                    :checked="selected.has(keyOf(r))"
                    @change="toggle(r)"
                  />
                </td>
                <td>{{ r.category }}</td>
                <td>
                  <strong>{{ r.word }}</strong>
                </td>
                <td class="muted">{{ r.level }}</td>
                <td class="mono">{{ r.times }}</td>
                <td class="sm muted">{{ r.evidence }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div
          v-else-if="!loadingSuggest"
          class="empty sm"
          style="padding: 12px 0"
        >
          暂无可聚合的新词建议（需先有合规复审产物）。点击「生成建议」聚合。
        </div>
      </div>
    </template>
  </div>
</template>
<style scoped>
.compliance-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
/* 全局 .panel 只给底色与描边、不给内边距，两张卡片需自带，否则标题与表格会贴住外框 */
.cp-view,
.cp-suggest {
  padding: 14px 16px 16px;
}
/* 候选词由多个 run 的复审结论聚合而来，条数没有上限：钳成卡内窗口，
   卡头与「全选／采纳」按钮行留在窗口之外，滚动只发生在候选表体 */
.cp-sg-scroll {
  max-height: min(36dvh, 300px);
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  /* 滚动条槽宽 10px 且真占位：外扩进卡片右内边距再补同宽右内边距，列宽逐位不变 */
  margin-right: -10px;
  padding-right: 10px;
}
/* 表头钉在窗口顶边；border-collapse 下吸顶表头的下沿边框不跟随，改用内阴影描边 */
.cp-sg-scroll th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--panel);
  border-bottom-color: transparent;
  box-shadow: inset 0 -1px 0 var(--border);
}
.cp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
  gap: 12px;
}
.cp-header h3 {
  margin: 0;
  font-size: 15px;
  display: flex;
  align-items: center;
  gap: 6px;
}
.sm {
  font-size: 12px;
}
.muted {
  color: var(--text-3);
}
.mono {
  font-family: var(--mono, monospace);
}
.cp-total {
  font-size: 13px;
  margin-bottom: 8px;
}
.cp-cats {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.cat {
  font-size: 12px;
  padding: 3px 10px;
  border-radius: 6px;
  background: var(--code-bg);
  border: 1px solid var(--border);
  color: var(--text-2);
  cursor: pointer;
}
.cat b {
  color: var(--text);
}
/* 类别 chip 即筛选器：选中态与清除筛选入口同色，一眼看出当前过滤条件 */
.cat.on {
  border-color: var(--accent);
  background: var(--accent-weak);
  color: var(--text);
}
.cp-tools {
  display: flex;
  gap: 8px;
  align-items: center;
}
.cp-tools .u-select {
  font-size: 12px;
  color: var(--text);
}
.cp-tools :deep(.u-select-trigger) {
  background: var(--code-bg);
  border: 1px solid var(--border);
  border-radius: 7px;
  padding: 2px 10px;
  line-height: 1.4;
  font-size: 12px;
}
.cp-filter {
  margin-bottom: 8px;
}
/* 全局 input 是 width:100%，在工具条里会跟着弹性铺满整行，这里定宽与分段按钮组等高 */
.cp-q {
  flex: 0 0 260px;
  width: 260px;
  font-size: 12px;
}
/* 级别枚举用分段按钮（统计看板各面板同形），选中态走语义色与表内徽标呼应 */
.seg {
  display: inline-flex;
  gap: 3px;
  background: var(--panel-2);
  border: 1px solid var(--border);
  border-radius: 9px;
  padding: 3px;
}
.seg button {
  border: none;
  background: none;
  color: var(--text-2);
  font-size: 12px;
  padding: 4px 12px;
  border-radius: 7px;
  cursor: pointer;
  transition:
    background 0.15s,
    color 0.15s,
    box-shadow 0.15s;
}
.seg button:hover {
  color: var(--text);
  background: var(--hover);
}
.seg button.on {
  background: var(--accent-weak);
  color: #a5b4fc;
  box-shadow: inset 0 0 0 1px rgb(99 102 241 / 45%);
}
.seg button.on.lv-block {
  background: var(--bad-weak);
  color: var(--bad);
  box-shadow: inset 0 0 0 1px var(--bad);
}
.seg button.on.lv-warn {
  background: var(--warn-weak);
  color: var(--warn);
  box-shadow: inset 0 0 0 1px var(--warn);
}
/* 面板内录入控件同高：原生 select 与数字框的自然高度即 34，字号收窄的输入框和分段按钮组补齐 */
.cp-q,
.seg,
.cp-rules td input {
  height: 34px;
}
.cp-warn {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 8px 0;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--bad);
  background: var(--bad-weak);
  color: var(--bad);
  font-size: 12px;
}
.cp-add {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  margin: 8px 0 10px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px dashed var(--border);
  background: var(--code-bg);
}
.cp-add-cat {
  width: 168px;
}
.cp-add-word {
  flex: 1 1 150px;
  min-width: 130px;
}
.cp-quota {
  width: 74px;
}
.lv {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 5px;
  border: 1px solid var(--border);
}
.lv.block {
  color: var(--bad);
  background: var(--bad-weak);
}
.lv.warn {
  color: var(--warn);
  background: var(--warn-weak);
}
/* 末列按内容收窄：自动布局会把富余宽度摊给每一列，操作列被拉宽后按钮就悬在行中间、右侧空出一片 */
.cp-op {
  white-space: nowrap;
  width: 1%;
}
/* 操作列保持表格单元语义：改成 flex 会让 td 退出表格布局，按钮就不再随行居中了 */
td.cp-op .btn + .btn {
  margin-left: 6px;
}
.cp-rules td {
  font-size: 12px;
  /* 行内控件高度不一（下拉 / 数字框 / 按钮），顶端对齐会让按钮看着偏上 */
  vertical-align: middle;
}
/* 词库可达数百条：卡片内滚动而不是把整页拉长（页面滚动真源仍是布局的 .main） */
.cp-rules-scroll {
  max-height: 360px;
  overflow-y: auto;
  overflow-x: hidden;
  /* 滚动条槽宽由全局 ::-webkit-scrollbar 定为 10px：把滚动区外扩进卡片内边距再补同宽右内边距，
     列宽与位置都不变，滚动条不再贴着末列、也不再压在吸顶表头旁 */
  margin-right: -10px;
  padding-right: 10px;
}
/* 表头吸顶：滚动时列名与「操作」列保持可见；border-collapse 下吸顶边框会消失，改用内阴影补分隔线 */
.cp-rules-scroll th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--panel);
  box-shadow: inset 0 -1px 0 var(--border);
}
/* 编辑行的控件铺满单元格：只留一个 40px 小框会让人以为该行不可编辑 */
.cp-rules td input:not([type='number']),
.cp-cat {
  width: 100%;
  max-width: 190px;
  font-size: 12px;
}
.cp-sg-actions {
  display: flex;
  gap: 8px;
  margin-bottom: 10px;
}
.cp-msg.ok {
  font-size: 12px;
  color: var(--ok, #16a34a);
}
.err-text {
  color: var(--bad);
  font-size: 12px;
}
/* 建议行的「依据」会折成多行，顶端对齐才不挤散前面的短列 */
.cp-sg td {
  vertical-align: top;
}
</style>
