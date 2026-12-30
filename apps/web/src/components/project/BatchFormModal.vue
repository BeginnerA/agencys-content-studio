<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import Modal from '../common/Modal.vue'
import Icon from '../common/Icon.vue'
import Select from '../common/Select.vue'
import BudgetGuardNote from '../common/BudgetGuardNote.vue'
import TemplateInputFields from '../template/TemplateInputFields.vue'
import type {
  Asset,
  BudgetGuard,
  TemplateDetail,
  TemplateInputDef,
  TemplateMeta,
} from '../../lib/types'
import { batchApi, projectApi, templateApi } from '../../lib/api'
import { inputVisible } from '../../lib/template-visible'
import {
  filterSelectable,
  genreText,
  groupTemplates,
  isContentInput,
  splitInputLabel,
} from '../../lib/scene'

const props = defineProps<{ projectId: number; defaultTemplateKey?: string }>()
const emit = defineEmits<{ done: [batchId: number]; close: [] }>()

const loading = ref(true)
const templates = ref<TemplateMeta[]>([])
/** 模板下拉按场景分组（optgroup） */
const tplGroups = computed(() => groupTemplates(templates.value))
const tplGroupOptions = computed(() =>
  tplGroups.value.map((g) => ({
    key: g.key,
    label: g.label,
    items: g.items.map((t) => ({
      value: t.key,
      label: `${t.name}（${genreText(t.genre)} · ${t.stepCount} 步）`,
    })),
  })),
)
const tplKey = ref('')
const tpl = ref<TemplateDetail | null>(null)
const assets = ref<Asset[]>([])
const err = ref('')
const notice = ref('')

/** 表单内上传新素材：并入 assets 选择源（按 id 去重，新的置前） */
function onAssetsAppended(added: Asset[]): void {
  const existing = new Set(assets.value.map((a) => a.id))
  const fresh = added.filter((a) => !existing.has(a.id))
  if (fresh.length) assets.value = [...fresh, ...assets.value]
}

/**
 * 一组输入 = 一条运行。`id` 是本地稳定的卡片标识（自增，不入库）：
 * 增删中间一组时，折叠状态必须跟着那一组走，用数组下标当 key 会让参数跑到别的组上。
 */
interface Group {
  id: number
  values: Record<string, unknown>
}
let groupSeq = 0
const groups = ref<Group[]>([])
const name = ref('')
const maxc = ref(1)
const busy = ref(false)
/** 只读预算态：批次创建 = 一组新付费承诺，确认面据 project detail 的 budgetGuard 提示 */
const budgetGuard = ref<BudgetGuard | null>(null)
/** 展开「更多参数」的组 */
const openIds = ref(new Set<number>())

// 批量粘贴 JSON
const showPaste = ref(false)
const pasteText = ref('')

function defaultsOf(): Record<string, unknown> {
  return (tpl.value?.defaults ?? {}) as Record<string, unknown>
}

/** 模板默认值（input 自带优先，其次模板级 defaults）——与 RunFormModal 同口径 */
function defaultOf(inp: TemplateInputDef): unknown {
  return inp.default !== undefined ? inp.default : defaultsOf()[inp.key]
}

/** 按模板 inputs 构造一组默认值 */
function makeValues(): Record<string, unknown> {
  const row: Record<string, unknown> = {}
  const t = tpl.value
  if (!t) return row
  for (const inp of t.inputs) {
    const d = defaultOf(inp)
    if (inp.kind === 'int') row[inp.key] = d ?? ''
    else if (inp.kind === 'bool') row[inp.key] = d === true
    else if (inp.kind === 'files') row[inp.key] = []
    else if (inp.kind === 'multi_select')
      row[inp.key] = Array.isArray(d) ? [...d] : []
    else row[inp.key] = d ?? ''
  }
  return row
}

function cloneValues(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(row))
    out[k] = Array.isArray(v) ? [...v] : v
  return out
}

function newGroup(values: Record<string, unknown>): Group {
  return { id: ++groupSeq, values }
}

/** 末组复制 + 集号类 int 字段自增（key 含 'episode' 约定） */
function addRow() {
  const last = groups.value[groups.value.length - 1]
  const values = cloneValues(last ? last.values : makeValues())
  for (const inp of tpl.value?.inputs ?? []) {
    if (
      inp.kind === 'int' &&
      inp.key.toLowerCase().includes('episode') &&
      typeof values[inp.key] === 'number'
    ) {
      values[inp.key] = (values[inp.key] as number) + 1
    }
  }
  groups.value.push(newGroup(values))
}

function copyGroup(i: number) {
  const g = groups.value[i]
  if (g) groups.value.splice(i + 1, 0, newGroup(cloneValues(g.values)))
}

function removeGroup(i: number) {
  const g = groups.value[i]
  if (groups.value.length <= 1 || !g) return
  groups.value.splice(i, 1)
  const next = new Set(openIds.value)
  next.delete(g.id)
  openIds.value = next
}

/** 组与组通常只差集号和简报：把这一组的参数铺到其它组，省去逐项重填 */
function applyToAll(i: number) {
  const src = groups.value[i]
  if (!src) return
  for (const g of groups.value) {
    if (g.id !== src.id) g.values = cloneValues(src.values)
  }
  notice.value = `第 ${i + 1} 组的参数已铺到其它 ${groups.value.length - 1} 组`
}

function toggleFold(id: number) {
  const next = new Set(openIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  openIds.value = next
}

function applyPaste() {
  try {
    const arr = JSON.parse(pasteText.value) as unknown
    if (!Array.isArray(arr) || !arr.length) throw new Error('需为非空数组')
    groups.value = arr.map((o) =>
      newGroup({ ...makeValues(), ...(o as Record<string, unknown>) }),
    )
    openIds.value = new Set()
    err.value = ''
    showPaste.value = false
    pasteText.value = ''
  } catch (e) {
    err.value = `JSON 解析失败：${e instanceof Error ? e.message : String(e)}`
  }
}

/** 收进「更多参数」的字段：非内容项且当前值下可见（visible_when 命中的隐藏项两处都不出现） */
function foldedOf(values: Record<string, unknown>): TemplateInputDef[] {
  return (tpl.value?.inputs ?? []).filter(
    (d) => inputVisible(d, values) && !isContentInput(d),
  )
}

/** 归一后比较，避免「字符串 1 vs 数字 1」「空数组 vs 未填」被算成改过 */
function normOf(inp: TemplateInputDef, v: unknown): string {
  if (inp.kind === 'bool') return v === true ? '1' : '0'
  if (Array.isArray(v)) return v.join(',')
  if (v === undefined || v === null) return ''
  return String(v)
}

/** 折叠面里偏离默认值的项数：收起状态下也要给改动留可见回执，否则参数改了屏上无痕 */
function changedOf(values: Record<string, unknown>): number {
  return foldedOf(values).filter(
    (d) => normOf(d, values[d.key]) !== normOf(d, defaultOf(d)),
  ).length
}

function clip(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + '…' : s
}

/** 组头摘要：只念这组**偏离模板默认值**的输入（默认值每组相同，写进摘要只是噪声）；
 *  select 取候选项显示名，屏上是「集号 5 · 背景音乐 AI 生成」而不是 `bgm_mode=music_gen` */
function digestOf(values: Record<string, unknown>): string {
  const parts: string[] = []
  for (const inp of tpl.value?.inputs ?? []) {
    if (!inputVisible(inp, values)) continue
    const v = values[inp.key]
    if (normOf(inp, v) === normOf(inp, defaultOf(inp))) continue
    const lbl = clip(splitInputLabel(inp.label).name, 12)
    if (inp.kind === 'bool') {
      parts.push(lbl)
    } else if (inp.kind === 'files' || inp.kind === 'publications') {
      parts.push(`${lbl} ${(v as unknown[]).length} 个`)
    } else if (inp.kind === 'multi_select') {
      parts.push(`${lbl} ${(v as unknown[]).length} 项`)
    } else if (inp.kind === 'select') {
      const s = String(v)
      const oi = inp.options?.indexOf(s) ?? -1
      parts.push(`${lbl} ${clip(inp.option_labels?.[oi] ?? s, 12)}`)
    } else if (inp.kind === 'text') {
      // 文本是这一组的内容本身，直接念正文；再冠字段名会把摘要挤满
      parts.push(clip(String(v).trim(), 24))
    } else {
      parts.push(`${lbl} ${clip(String(v).trim(), 12)}`)
    }
    if (parts.length >= 3) break
  }
  return parts.join(' · ')
}

// 模板切换：重载 schema + 重置为 1 组
watch(tplKey, async (key) => {
  err.value = ''
  notice.value = ''
  openIds.value = new Set()
  if (!key) {
    tpl.value = null
    groups.value = []
    return
  }
  try {
    const res = await templateApi.detail(key)
    tpl.value = res.template
    groups.value = [newGroup(makeValues())]
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e)
  }
})

async function init() {
  loading.value = true
  try {
    const [tRes, aRes, guard] = await Promise.all([
      templateApi.list(),
      projectApi.assets(props.projectId, '?limit=200'),
      // 预算态读不到时不阻断表单，只按未知态不提示
      projectApi
        .detail(props.projectId)
        .then((d) => d.budgetGuard ?? null)
        .catch(() => null),
    ])
    // 批量运行不呈现轻松创作批准链模板（选它们无 recipe 无法启动）
    const selectable = filterSelectable(tRes.items)
    templates.value = selectable
    assets.value = aRes.items
    budgetGuard.value = guard
    // 预选项目默认模板（命中且在列）；否则回退列表第一个
    const initKey = props.defaultTemplateKey
    tplKey.value =
      initKey && selectable.some((t) => t.key === initKey)
        ? initKey
        : (selectable[0]?.key ?? '')
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}
init()

const count = computed(() => groups.value.length)

/**
 * 两段说明写成脚本里的整串：模板里的字面文本换行时，Vue 会把换行压成一个空格，
 * 落在中文句中就是看得见的白缝（"不会再开新的， 等审阅通过"）。
 */
const CONCURRENCY_TIP =
  '串行＝一条跑完再开下一条。等着人工审阅的运行也算占着一个位置，这时批次不会再开新的，等审阅通过才继续排。'
const PASTE_TIP = computed(
  () =>
    `粘一个 JSON 数组，数组里每个对象是一组参数，键用模板入参的字段名（如 episode_number）。解析成功会替换现有 ${count.value} 组。`,
)

async function submit() {
  if (!tpl.value || !groups.value.length) return
  // 逐组归一化（与 RunFormModal 同口径：空串→未填、int→Number、files→数组）
  const inputs: Record<string, unknown>[] = []
  for (let i = 0; i < groups.value.length; i++) {
    const row = groups.value[i]?.values ?? {}
    const input: Record<string, unknown> = {}
    for (const inp of tpl.value.inputs) {
      const v = row[inp.key]
      if (
        inp.required &&
        (v === '' || v === undefined || (Array.isArray(v) && v.length === 0))
      ) {
        err.value = `第 ${i + 1} 组「${splitInputLabel(inp.label).name}」未填`
        return
      }
      // 留空的数值字段按「未填」处理（不发 Number('')=0）：让服务端模板默认值/自动取值接手，
      // 也避免空值变成 0 后被值域校验当成越界值拒掉
      if (inp.kind === 'int' || inp.kind === 'float') {
        if (v !== '' && v !== undefined && v !== null)
          input[inp.key] = Number(v)
      } else if (inp.kind === 'bool') input[inp.key] = v === true
      else if (inp.kind === 'files') input[inp.key] = (v as number[]) ?? []
      else if (inp.kind === 'multi_select')
        input[inp.key] = (v as string[]) ?? []
      else input[inp.key] = v ?? ''
    }
    inputs.push(input)
  }
  busy.value = true
  err.value = ''
  try {
    const res = await batchApi.create(props.projectId, {
      template_key: tpl.value.key,
      name: name.value.trim() || undefined,
      schedule: { max_concurrent: maxc.value },
      inputs,
    })
    emit('done', res.batch.id)
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Modal title="批量运行" :width="900" @close="emit('close')">
    <div v-if="loading" class="empty">加载中…</div>
    <template v-else>
      <div class="top">
        <label class="fld">
          模板 <span class="req">*</span>
          <Select v-model="tplKey" :groups="tplGroupOptions" />
        </label>
        <label class="fld">
          批次名（留空自动生成）
          <input
            v-model="name"
            type="text"
            :placeholder="tpl ? `${tpl.name} × ${count}` : ''"
          />
        </label>
      </div>

      <div class="tempo">
        <span class="tempo-cap">并发节奏</span>
        <div class="seg" role="group" aria-label="并发节奏">
          <button
            v-for="c in [1, 2, 3]"
            :key="c"
            type="button"
            :class="{ on: maxc === c }"
            @click="maxc = c"
          >
            {{ c === 1 ? '串行（推荐）' : `同时 ${c} 条` }}
          </button>
        </div>
      </div>
      <p class="tip">{{ CONCURRENCY_TIP }}</p>

      <template v-if="tpl">
        <div class="gh">
          <span class="gh-title">输入组</span>
          <span class="chip">{{ count }} 组 · 每组一条运行</span>
          <span class="gh-spacer" />
          <button
            type="button"
            class="btn sm"
            :aria-expanded="showPaste"
            @click="showPaste = !showPaste"
          >
            粘贴清单
          </button>
          <button type="button" class="btn sm primary" @click="addRow">
            <Icon name="plus" :size="12" :stroke-width="2.2" /> 添加一组
          </button>
        </div>

        <div v-if="showPaste" class="paj">
          <p class="tip">{{ PASTE_TIP }}</p>
          <textarea
            v-model="pasteText"
            rows="4"
            placeholder='[{"episode_number": 5, "motion": true}, {"episode_number": 6}]'
          />
          <div class="paj-acts">
            <button type="button" class="btn sm primary" @click="applyPaste">
              解析并替换
            </button>
            <button type="button" class="btn sm" @click="showPaste = false">
              收起
            </button>
          </div>
        </div>

        <div class="groups">
          <section v-for="(g, i) in groups" :key="g.id" class="grp">
            <header class="grp-h">
              <span class="grp-no mono">{{ i + 1 }}</span>
              <span
                class="grp-digest"
                :class="{ blank: !digestOf(g.values) }"
                :title="digestOf(g.values)"
                >{{ digestOf(g.values) || '还没填内容' }}</span
              >
              <div class="grp-acts">
                <button
                  v-if="count > 1"
                  type="button"
                  class="btn sm"
                  :title="`用本组参数覆盖其它 ${count - 1} 组`"
                  @click="applyToAll(i)"
                >
                  覆盖其它组
                </button>
                <button
                  type="button"
                  class="btn sm"
                  title="在本组后面插入一组相同参数"
                  @click="copyGroup(i)"
                >
                  复制
                </button>
                <button
                  type="button"
                  class="btn sm danger"
                  title="删除本组"
                  :disabled="count <= 1"
                  @click="removeGroup(i)"
                >
                  删除
                </button>
              </div>
            </header>

            <TemplateInputFields
              :tpl="tpl"
              :assets="assets"
              :values="g.values"
              :project-id="projectId"
              section="shown"
              dense
              @change="(k, v) => (g.values[k] = v)"
              @assets-appended="onAssetsAppended"
              @notice="notice = $event"
            />

            <div v-if="foldedOf(g.values).length" class="fold">
              <button
                type="button"
                class="fold-btn"
                :aria-expanded="openIds.has(g.id)"
                @click="toggleFold(g.id)"
              >
                <Icon
                  class="fold-ic"
                  :class="{ open: openIds.has(g.id) }"
                  name="chevron-right"
                  :size="12"
                />
                更多参数（{{ foldedOf(g.values).length }} 项<span
                  v-if="changedOf(g.values)"
                  class="fold-dirty"
                >
                  · 已改 {{ changedOf(g.values) }} 项</span
                >）
              </button>
              <TemplateInputFields
                v-if="openIds.has(g.id)"
                :tpl="tpl"
                :assets="assets"
                :values="g.values"
                :project-id="projectId"
                section="folded"
                dense
                @change="(k, v) => (g.values[k] = v)"
                @assets-appended="onAssetsAppended"
                @notice="notice = $event"
              />
            </div>
          </section>
        </div>
      </template>

      <p v-if="notice" class="notice">{{ notice }}</p>
      <BudgetGuardNote :guard="budgetGuard" />
      <div v-if="err" class="err-text">{{ err }}</div>
    </template>

    <template #footer>
      <button class="btn" @click="emit('close')">取消</button>
      <button class="btn primary" :disabled="busy || !tpl" @click="submit">
        {{ busy ? '创建中…' : `创建批次（${count} 组）` }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.top {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0 18px;
}

.tempo {
  display: flex;
  align-items: center;
  gap: 12px;
}

.tempo-cap {
  font-size: 12px;
  color: var(--text-2);
}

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
    background 0.16s,
    color 0.16s;
}

.seg button.on {
  background: var(--accent-weak);
  color: #a5b4fc;
}

.tip {
  margin: 6px 0 14px;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--text-3);
}

.gh {
  display: flex;
  align-items: center;
  gap: 10px;
  padding-top: 4px;
  border-top: 1px solid var(--border);
}

.gh-title {
  font-weight: 600;
  font-size: 13.5px;
}

.gh-spacer {
  flex: 1;
}

.paj {
  border: 1px dashed var(--border-strong);
  border-radius: 10px;
  padding: 10px 12px;
  margin: 10px 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.paj .tip {
  margin: 0;
}

.paj-acts {
  display: flex;
  gap: 6px;
}

/* 组卡随弹窗主体滚动：再套一层定高滚动区会形成双滚动，滚轮在手卡在手各滚一半 */
.groups {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 12px;
}

.grp {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px 14px 4px;
  background: var(--panel-2);
}

.grp-h {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}

.grp-no {
  flex: none;
  display: grid;
  place-items: center;
  min-width: 22px;
  height: 22px;
  border-radius: 6px;
  background: var(--chip-bg);
  color: var(--text-2);
  font-size: 11.5px;
  font-weight: 700;
}

.grp-digest {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--text-2);
}

.grp-digest.blank {
  color: var(--text-3);
}

.grp-acts {
  flex: none;
  display: flex;
  gap: 5px;
}

.fold {
  border-top: 1px solid var(--border);
  margin-top: 2px;
  padding-top: 6px;
}

.fold-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: none;
  background: none;
  padding: 3px 4px;
  margin: 0 0 4px -4px;
  border-radius: 6px;
  color: var(--text-2);
  font-size: 12px;
  cursor: pointer;
  transition:
    background 0.16s,
    color 0.16s;
}

.fold-btn:hover {
  background: var(--hover);
  color: var(--text);
}

.fold-ic {
  flex: none;
  color: var(--text-3);
  transition: transform 0.16s;
}

.fold-ic.open {
  transform: rotate(90deg);
}

.fold-dirty {
  color: var(--warn);
}

.notice {
  margin: 8px 0;
  font-size: 12px;
  color: var(--text-3);
}

@media (prefers-reduced-motion: reduce) {
  .seg button,
  .fold-btn,
  .fold-ic {
    transition: none;
  }
}
</style>
