<script setup lang="ts">
/**
 * 发布数据面板（B2 回采系统化 + B3 A/B 测试）
 * 三个子视图：列表 / 趋势 / A/B 对比
 */
import { computed, onMounted, ref } from 'vue'
import Icon from '../../components/common/Icon.vue'
import Select from '../../components/common/Select.vue'
import { projectApi, publicationApi } from '../../lib/api'
import type {
  AbGroupItem,
  Publication,
  Project,
  PublicationTrendItem,
} from '../../lib/types'
import { fmtQty } from '../../lib/format'
import { usePublicationImport } from './use-publication-import'

const SUB_TABS = [
  { key: 'list', label: '列表' },
  { key: 'trend', label: '趋势' },
  { key: 'ab', label: 'A/B 对比' },
] as const
type SubTab = (typeof SUB_TABS)[number]['key']
const subTab = ref<SubTab>('list')

const loading = ref(true)
const err = ref('')
const projects = ref<Project[]>([])
const projectId = ref<number | ''>('')
const publications = ref<Publication[]>([])
const trendItems = ref<PublicationTrendItem[]>([])
const abItems = ref<AbGroupItem[]>([])
const days = ref(30)

// 批量导入
const showBatch = ref(false)
const batchText = ref('')
const batchResult = ref('')
const importing = ref(false)

// —— 平台数据文件导入（状态与逻辑拆至 use-publication-import.ts，≤800 行红线）——
const {
  MAPPING_FIELDS,
  showImport,
  importStep,
  importFile,
  importPlatform,
  importMapping,
  importPreview,
  importResult,
  importErr,
  importBusy,
  importPresets,
  presetName,
  importColumns,
  mappedCount,
  openImport,
  onFilePick,
  backToEdit,
  applyPreset,
  runParse,
  runPreview,
  savePreset,
  confirmImport,
  sampleRowText,
} = usePublicationImport({ projectId, onImported: load })

const projectOptions = computed<Array<{ value: number | ''; label: string }>>(
  () => [
    { value: '', label: '全部项目' },
    ...projects.value.map((p) => ({ value: p.id, label: p.name })),
  ],
)
const DAY_OPTIONS = [
  { value: 7, label: '7 天' },
  { value: 30, label: '30 天' },
  { value: 90, label: '90 天' },
]
const IMPORT_PLATFORM_OPTIONS = [
  { value: 'douyin', label: '抖音' },
  { value: 'wechat_channels', label: '视频号' },
  { value: 'kuaishou', label: '快手' },
  { value: 'xiaohongshu', label: '小红书' },
  { value: 'bilibili', label: 'B站' },
  { value: 'other', label: '其他' },
]
const mappingOptions = computed<Array<{ value: number | ''; label: string }>>(
  () => [
    { value: '', label: '（不导入）' },
    ...importColumns.value.map((col) => ({
      value: col.index,
      label: col.name,
    })),
  ],
)
const presetOptions = computed(() => [
  { value: '', label: '套用预设…' },
  ...Object.keys(importPresets.value).map((name) => ({
    value: name,
    label: name,
  })),
])

async function load() {
  loading.value = true
  err.value = ''
  try {
    const [pl, pub] = await Promise.all([
      projectApi.list(),
      publicationApi.list(
        projectId.value ? `?project_id=${projectId.value}` : '',
      ),
    ])
    projects.value = pl.items
    publications.value = pub.items
    if (subTab.value === 'trend') await loadTrend()
    if (subTab.value === 'ab') await loadAb()
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}

async function loadTrend() {
  const r = await publicationApi.trend(
    `?days=${days.value}${projectId.value ? `&project_id=${projectId.value}` : ''}`,
  )
  trendItems.value = r.items
}

async function loadAb() {
  const r = await publicationApi.abGroups(
    projectId.value ? `?project_id=${projectId.value}` : '',
  )
  abItems.value = r.items
}

onMounted(() => void load())

// 切换子 Tab 时按需加载
async function switchTab(t: SubTab) {
  subTab.value = t
  if (t === 'trend') await loadTrend()
  if (t === 'ab') await loadAb()
}

// 批量导入解析（支持 JSON 数组 / CSV）
function parseBatchInput(text: string): Array<Record<string, unknown>> {
  const trimmed = text.trim()
  if (!trimmed) return []
  // JSON 数组
  if (trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed) as Array<Record<string, unknown>>
    } catch {
      return []
    }
  }
  // CSV（首行 header）
  const lines = trimmed
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  if (lines.length < 2) return []
  const headers = lines[0]!.split(',').map((h) => h.trim().toLowerCase())
  const items: Array<Record<string, unknown>> = []
  for (let i = 1; i < lines.length; i++) {
    const vals = lines[i]!.split(',').map((v) => v.trim())
    const obj: Record<string, unknown> = {}
    for (let j = 0; j < headers.length; j++) {
      const h = headers[j]!
      const v = vals[j] ?? ''
      if (
        h === 'project_id' ||
        h === 'run_id' ||
        h === 'asset_id' ||
        h === 'published_at'
      ) {
        obj[h] = v ? Number(v) : undefined
      } else if (
        h === 'views' ||
        h === 'likes' ||
        h === 'comments' ||
        h === 'favorites' ||
        h === 'shares'
      ) {
        if (!obj.metrics) obj.metrics = {}
        ;(obj.metrics as Record<string, number>)[h] = Number(v) || 0
      } else {
        obj[h] = v
      }
    }
    items.push(obj)
  }
  return items
}

async function doBatchImport() {
  const items = parseBatchInput(batchText.value)
  if (!items.length) {
    batchResult.value = '未解析到有效记录'
    return
  }
  importing.value = true
  batchResult.value = ''
  try {
    const r = await publicationApi.batch(items)
    batchResult.value = `成功导入 ${r.count} 条`
    batchText.value = ''
    await load()
  } catch (e) {
    batchResult.value = `导入失败：${e instanceof Error ? e.message : String(e)}`
  } finally {
    importing.value = false
  }
}

const PLATFORM_LABELS: Record<string, string> = {
  douyin: '抖音',
  wechat_channels: '视频号',
  kuaishou: '快手',
  xiaohongshu: '小红书',
  bilibili: 'B站',
  other: '其他',
}

const maxTrendViews = computed(() =>
  Math.max(1, ...trendItems.value.map((t) => t.views)),
)

function projName(id: number) {
  return projects.value.find((p) => p.id === id)?.name ?? `#${id}`
}
</script>

<template>
  <div class="pub-panel">
    <div v-if="err" class="err-text">{{ err }}</div>

    <!-- 工具栏 -->
    <div class="pub-toolbar">
      <div class="seg" role="tablist">
        <button
          v-for="t in SUB_TABS"
          :key="t.key"
          :class="{ on: subTab === t.key }"
          @click="switchTab(t.key)"
        >
          {{ t.label }}
        </button>
      </div>
      <Select
        v-model="projectId"
        :options="projectOptions"
        aria-label="按项目筛选"
        @change="load()"
      />
      <button
        v-if="subTab === 'list'"
        class="btn sm primary"
        @click="showBatch = !showBatch"
      >
        <Icon name="upload" :size="12" /> 批量导入
      </button>
      <button v-if="subTab === 'list'" class="btn sm" @click="openImport">
        <Icon name="upload" :size="12" /> 导入平台数据
      </button>
      <Select
        v-if="subTab === 'trend'"
        v-model="days"
        :options="DAY_OPTIONS"
        aria-label="时间窗口"
        @change="loadTrend()"
      />
    </div>

    <!-- 批量导入弹窗 -->
    <div v-if="showBatch && subTab === 'list'" class="batch-import panel">
      <h4>批量导入发布数据</h4>
      <p class="muted sm">
        粘贴 JSON 数组或 CSV（首行 header，必填：project_id,
        platform；可选：title, ab_group, views, likes, comments, published_at）
      </p>
      <textarea
        v-model="batchText"
        rows="6"
        placeholder='[{"project_id":1,"platform":"douyin","title":"测试","metrics":{"views":1000}}]'
      />
      <div class="batch-foot">
        <span v-if="batchResult" class="batch-result">{{ batchResult }}</span>
        <button class="btn sm" @click="showBatch = false">取消</button>
        <button
          class="btn sm primary"
          :disabled="importing"
          @click="doBatchImport"
        >
          {{ importing ? '导入中…' : '导入' }}
        </button>
      </div>
    </div>

    <!-- 平台数据文件导入 -->
    <div v-if="showImport && subTab === 'list'" class="batch-import panel">
      <h4>导入平台数据文件</h4>
      <p class="muted sm">
        支持创作者中心导出的 xlsx/csv（首行表头，≤2000 行）。导入按 URL
        精确匹配；无 URL 行仅在文件含发布时间列时按 标题+发布同日
        匹配更新（无日期列一律新建），未命中新建。
      </p>
      <p v-if="projectId === ''" class="muted sm">
        请先在顶部选择一个项目再导入。
      </p>
      <template v-else>
        <div v-if="importErr" class="batch-result">{{ importErr }}</div>
        <div class="import-row">
          <input type="file" accept=".xlsx,.csv,.xls" @change="onFilePick" />
          <Select
            v-model="importPlatform"
            :options="IMPORT_PLATFORM_OPTIONS"
            aria-label="平台"
          />
          <button
            class="btn sm"
            :disabled="!importFile || importBusy"
            @click="runParse"
          >
            {{ importBusy ? '解析中…' : '解析预览' }}
          </button>
        </div>
        <template v-if="importColumns.length">
          <h5>列映射（{{ importFile?.name }}）</h5>
          <div class="import-mapping">
            <label v-for="f in MAPPING_FIELDS" :key="f.key">
              {{ f.label }}
              <Select
                :model-value="importMapping[f.key] ?? ''"
                :options="mappingOptions"
                @change="importMapping[f.key] = $event"
              />
            </label>
          </div>
          <div class="import-row">
            <Select
              :model-value="''"
              :options="presetOptions"
              aria-label="套用预设"
              @change="applyPreset($event)"
            />
            <input v-model="presetName" placeholder="预设名（保存当前映射）" />
            <button
              class="btn sm"
              :disabled="!presetName.trim() || mappedCount === 0 || importBusy"
              @click="savePreset"
            >
              存为预设
            </button>
          </div>
          <button
            class="btn sm primary"
            :disabled="mappedCount === 0 || importBusy"
            @click="runPreview"
          >
            {{ importBusy ? '匹配中…' : '预览匹配' }}
          </button>
        </template>
        <template v-if="importPreview?.preview">
          <h5>预览确认</h5>
          <p>
            将更新 <b>{{ importPreview.preview.updateCount }}</b> 条、新建
            <b>{{ importPreview.preview.newCount }}</b> 条
            <template v-if="importPreview.preview.duplicates">
              （文件内重复 {{ importPreview.preview.duplicates }} 行取最后）
            </template>
          </p>
          <p v-for="w in importPreview.warnings" :key="w" class="muted sm">
            {{ w }}
          </p>
          <div v-if="importPreview.sampleRows.length" class="import-samples">
            <p class="muted sm">
              示例行（装配后前 {{ importPreview.sampleRows.length }} 行）：
            </p>
            <div
              v-for="(r, i) in importPreview.sampleRows"
              :key="i"
              class="import-sample"
            >
              {{ sampleRowText(r) }}
            </div>
          </div>
          <div class="batch-foot">
            <span v-if="importResult" class="batch-result import-result">{{
              importResult
            }}</span>
            <button class="btn sm" @click="backToEdit">返回调整</button>
            <button
              class="btn sm primary"
              :disabled="importBusy"
              @click="confirmImport"
            >
              {{ importBusy ? '导入中…' : '确认导入' }}
            </button>
          </div>
        </template>
        <div class="batch-foot">
          <button class="btn sm" @click="showImport = false">关闭</button>
        </div>
      </template>
    </div>

    <div v-if="loading && !publications.length" class="empty">加载中…</div>

    <!-- 列表视图 -->
    <template v-if="subTab === 'list' && !loading">
      <div v-if="publications.length" class="tbl-scroll">
        <table class="tbl">
          <thead>
            <tr>
              <th>标题</th>
              <th>平台</th>
              <th>A/B</th>
              <th>播放</th>
              <th>互动</th>
              <th>发布时间</th>
              <th>项目</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in publications" :key="p.id">
              <td>{{ p.title || '—' }}</td>
              <td>
                <span class="chip">{{
                  PLATFORM_LABELS[p.platform] ?? p.platform
                }}</span>
              </td>
              <td>
                <span v-if="p.abGroup" class="chip ab">{{ p.abGroup }}</span
                ><span v-else class="muted">—</span>
              </td>
              <td class="mono">{{ fmtQty(p.metrics?.views ?? 0) }}</td>
              <td class="mono">
                {{
                  fmtQty(
                    (p.metrics?.likes ?? 0) +
                      (p.metrics?.comments ?? 0) +
                      (p.metrics?.favorites ?? 0) +
                      (p.metrics?.shares ?? 0),
                  )
                }}
              </td>
              <td class="muted">
                {{
                  p.publishedAt
                    ? new Date(p.publishedAt).toLocaleDateString()
                    : '—'
                }}
              </td>
              <td class="muted">{{ projName(p.projectId) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="empty">暂无发布记录。点击「批量导入」添加数据。</div>
    </template>

    <!-- 趋势视图 -->
    <template v-if="subTab === 'trend'">
      <div v-if="trendItems.length" class="trend-view">
        <div class="panel block">
          <div class="bh">
            <span class="bt">播放量趋势</span>
            <span class="muted">近 {{ days }} 天</span>
          </div>
          <svg
            class="trend-bars"
            viewBox="0 0 100 60"
            preserveAspectRatio="none"
            role="img"
          >
            <rect
              v-for="(t, i) in trendItems"
              :key="i"
              :x="(i / trendItems.length) * 100"
              :y="60 - (t.views / maxTrendViews) * 56"
              :width="Math.max(0.5, 100 / trendItems.length - 0.3)"
              :height="(t.views / maxTrendViews) * 56"
              rx="0.3"
            >
              <title>
                {{ t.day }} · {{ fmtQty(t.views) }} 播放 · {{ t.count }} 条发布
              </title>
            </rect>
          </svg>
        </div>
        <table class="tbl">
          <thead>
            <tr>
              <th>日期</th>
              <th>发布数</th>
              <th>播放</th>
              <th>互动</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="t in trendItems.slice().reverse().slice(0, 14)"
              :key="t.day"
            >
              <td class="mono">{{ t.day }}</td>
              <td class="mono">{{ t.count }}</td>
              <td class="mono">{{ fmtQty(t.views) }}</td>
              <td class="mono">{{ fmtQty(t.interactions) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="empty">
        暂无趋势数据（需有已发布且含发布时间的记录）
      </div>
    </template>

    <!-- A/B 对比视图 -->
    <template v-if="subTab === 'ab'">
      <div v-if="abItems.length" class="ab-view">
        <div class="tbl-scroll">
          <table class="tbl">
            <thead>
              <tr>
                <th>分组</th>
                <th>发布数</th>
                <th>总播放</th>
                <th>总互动</th>
                <th>均播放</th>
                <th>均互动</th>
                <th>平台</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="g in abItems" :key="g.group">
                <td>
                  <span class="chip ab">{{ g.group }}</span>
                </td>
                <td class="mono">{{ g.count }}</td>
                <td class="mono">{{ fmtQty(g.views) }}</td>
                <td class="mono">{{ fmtQty(g.interactions) }}</td>
                <td class="mono">{{ fmtQty(g.avgViews) }}</td>
                <td class="mono">{{ fmtQty(g.avgInteractions) }}</td>
                <td class="muted">
                  {{
                    g.platforms.map((p) => PLATFORM_LABELS[p] ?? p).join(', ')
                  }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <div v-else class="empty">
        暂无 A/B 分组数据。发布时设置 ab_group 字段即可启用对比。
      </div>
    </template>
  </div>
</template>

<style scoped>
.pub-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
/* 发布记录只多不少：列表钳成一条窗口，切子视图的工具栏才不会跟着滚出首屏。
   这两张表直接铺在页面上、没有卡片右内边距可借，所以不做轨道外扩——外扩会把
   滚动条推到内容盒之外，被页面那条内滚窗的 overflow-x 裁掉。
   列表是本页主内容给到 56dvh／460px；A/B 分组行数量级小，收一档 */
.tbl-scroll {
  max-height: min(56dvh, 460px);
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
}
.ab-view .tbl-scroll {
  max-height: min(44dvh, 360px);
}
/* 表头钉在窗口顶边；border-collapse 下吸顶表头的下沿边框不跟随，改用内阴影描边 */
.tbl-scroll th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--panel);
  border-bottom-color: transparent;
  box-shadow: inset 0 -1px 0 var(--border);
}
.pub-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.pub-toolbar .u-select {
  width: 150px;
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
  transition: all 0.15s;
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
.batch-import {
  padding: 14px;
}
.batch-import h4 {
  margin: 0 0 6px;
  font-size: 14px;
}
.batch-import textarea {
  width: 100%;
  background: var(--code-bg);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 8px;
  color: var(--text);
  font-family: var(--mono, monospace);
  font-size: 12px;
  resize: vertical;
}
.batch-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 8px;
}
.batch-result {
  margin-right: auto;
  font-size: 12px;
}
.import-row {
  display: flex;
  gap: 8px;
  align-items: center;
  margin: 8px 0;
  flex-wrap: wrap;
}
.import-mapping {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 6px 12px;
  margin: 8px 0;
}
.import-samples {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 8px 0;
}
.import-samples p {
  margin: 0;
}
.import-sample {
  font-family: var(--mono, monospace);
  font-size: 11px;
  color: var(--text-2);
  background: var(--code-bg);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 3px 8px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.import-result {
  white-space: pre-line;
}
.chip {
  display: inline-block;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  background: var(--chip-bg);
  color: var(--text-2);
}
.chip.ab {
  background: var(--accent-weak);
  color: #a5b4fc;
}
.block {
  padding: 12px 16px 16px;
  margin-bottom: 16px;
}
.bh {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
.bt {
  font-weight: 600;
  font-size: 14px;
}
.trend-bars {
  width: 100%;
  height: 120px;
  display: block;
}
.trend-bars rect {
  fill: var(--accent);
  opacity: 0.85;
}
.trend-bars rect:hover {
  fill: var(--accent-h);
  opacity: 1;
}
.sm {
  font-size: 12px;
}
.muted {
  color: var(--text-3);
}
</style>
