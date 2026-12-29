<script setup lang="ts">
/**
 * 多轨剪辑器列表页：项目内剪辑文档入口，可新建（空文档/标准四轨模板）或从运行成片时间轴导入。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '../../components/common/Icon.vue'
import Modal from '../../components/common/Modal.vue'
import Select from '../../components/common/Select.vue'
import { projectApi, runApi, seriesApi, timelineApi } from '../../lib/api'
import { confirmDialog } from '../../lib/confirm'
import { fmtTime } from '../../lib/format'
import type {
  EditDocumentSummary,
  EditRenderStatus,
  Episode,
  Run,
} from '../../lib/types'

const route = useRoute()
const router = useRouter()
const projectId = computed(() => Number(route.params.id))

const projectName = ref('')
const docs = ref<EditDocumentSummary[]>([])
const episodes = ref<Episode[]>([])
const runs = ref<Run[]>([])
const loading = ref(false)
const err = ref('')
const notice = ref('')
const episodeFilter = ref<number | ''>('')

const showCreate = ref(false)
const creating = ref(false)
const createErr = ref('')
const form = ref({
  name: '',
  fps: 25,
  sizePreset: '1080x1920',
  customWidth: 1080,
  customHeight: 1920,
  template: true,
  episodeId: '' as number | '',
})

const showImport = ref(false)
const importing = ref(false)
const importErr = ref('')
const importForm = ref({
  runId: '' as number | '',
  name: '',
  episodeId: '' as number | '',
})

const showRename = ref(false)
const renameTarget = ref<EditDocumentSummary | null>(null)
const renameName = ref('')
const renaming = ref(false)
const renameErr = ref('')

const SIZE_PRESETS = [
  '1080x1920',
  '1920x1080',
  '1080x1080',
  '720x1280',
] as const
const FPS_OPTIONS = [
  { value: 24, label: '24 fps' },
  { value: 25, label: '25 fps' },
  { value: 30, label: '30 fps' },
]
const SIZE_OPTIONS = computed(() => [
  ...SIZE_PRESETS.map((s) => ({ value: s, label: s.replace('x', ' × ') })),
  { value: 'custom', label: '自定义宽高' },
])
const episodeOptions = computed<Array<{ value: number | ''; label: string }>>(
  () => [
    { value: '', label: '全部集' },
    ...episodes.value.map((ep) => ({
      value: ep.id,
      label: `第 ${ep.number} 集${ep.title ? ` · ${ep.title}` : ''}`,
    })),
  ],
)
const episodePickOptions = computed<
  Array<{ value: number | ''; label: string }>
>(() => [
  { value: '', label: '不归属集' },
  ...episodes.value.map((ep) => ({
    value: ep.id,
    label: `第 ${ep.number} 集${ep.title ? ` · ${ep.title}` : ''}`,
  })),
])
const runOptions = computed<Array<{ value: number | ''; label: string }>>(() =>
  runs.value.length
    ? runs.value.map((r) => ({ value: r.id, label: runLabel(r) }))
    : [{ value: '' as number | '', label: '该项目暂无可导入的运行' }],
)

function statusLabel(s: EditRenderStatus): string {
  if (s === 'rendering') return '渲染中'
  if (s === 'ready') return '已渲染'
  if (s === 'failed') return '渲染失败'
  return '未渲染'
}

function episodeLabel(d: EditDocumentSummary): string {
  if (d.episodeId == null) return ''
  const ep = episodes.value.find((e) => e.id === d.episodeId)
  return ep
    ? `第 ${ep.number} 集${ep.title ? ` · ${ep.title}` : ''}`
    : `集 #${d.episodeId}`
}

function runLabel(r: Run): string {
  const epNum = (r.input as Record<string, unknown>)['episode_number']
  const ep =
    typeof epNum === 'number' || typeof epNum === 'string'
      ? `第 ${epNum} 集 · `
      : ''
  return `${ep}运行 #${r.id} · ${r.templateKey} · ${r.status} · ${fmtTime(r.createdAt)}`
}

async function load(): Promise<void> {
  if (!Number.isInteger(projectId.value) || projectId.value <= 0) {
    err.value = '项目 id 非法'
    return
  }
  loading.value = true
  err.value = ''
  try {
    const epFilter =
      episodeFilter.value === '' ? undefined : Number(episodeFilter.value)
    const [pr, sr, list] = await Promise.all([
      projectApi.detail(projectId.value).catch(() => null),
      seriesApi
        .get(projectId.value)
        .catch(() => ({ series: null, episodes: [] as Episode[] })),
      timelineApi.list(projectId.value, epFilter),
    ])
    if (pr?.project) projectName.value = pr.project.name
    episodes.value = sr?.episodes ?? []
    docs.value = list.items
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}

function openCreate(): void {
  createErr.value = ''
  form.value = {
    name: '',
    fps: 25,
    sizePreset: '1080x1920',
    customWidth: 1080,
    customHeight: 1920,
    template: true,
    episodeId: '',
  }
  showCreate.value = true
}

function createSize(): { width: number; height: number } {
  if (form.value.sizePreset === 'custom')
    return {
      width: Number(form.value.customWidth),
      height: Number(form.value.customHeight),
    }
  const [w, h] = form.value.sizePreset.split('x').map(Number)
  return { width: w ?? 1080, height: h ?? 1920 }
}

async function submitCreate(): Promise<void> {
  if (creating.value) return
  creating.value = true
  createErr.value = ''
  try {
    const { width, height } = createSize()
    const name = form.value.name.trim() || `剪辑文档 ${docs.value.length + 1}`
    const r = await timelineApi.create(projectId.value, {
      name,
      fps: Number(form.value.fps),
      width,
      height,
      template: form.value.template ? 'standard' : undefined,
      episodeId:
        form.value.episodeId === '' ? null : Number(form.value.episodeId),
    })
    showCreate.value = false
    void router.push(`/projects/${projectId.value}/timeline/${r.document.id}`)
  } catch (e) {
    createErr.value = e instanceof Error ? e.message : String(e)
  } finally {
    creating.value = false
  }
}

async function openImport(): Promise<void> {
  importErr.value = ''
  importForm.value = { runId: '', name: '', episodeId: '' }
  showImport.value = true
  if (runs.value.length === 0) {
    try {
      const r = await runApi.list(`?project_id=${projectId.value}`)
      runs.value = (r.items ?? []).filter(
        (x) =>
          x.status === 'completed' ||
          x.status === 'failed' ||
          x.status === 'cancelled' ||
          x.status === 'running',
      )
    } catch (e) {
      importErr.value = e instanceof Error ? e.message : String(e)
    }
  }
  if (importForm.value.runId === '' && runs.value.length > 0)
    importForm.value.runId = runs.value[0]!.id
}

async function submitImport(): Promise<void> {
  if (importing.value) return
  if (importForm.value.runId === '') {
    importErr.value = '请选择来源运行'
    return
  }
  importing.value = true
  importErr.value = ''
  try {
    const r = await timelineApi.fromRun(projectId.value, {
      runId: Number(importForm.value.runId),
      name: importForm.value.name.trim() || undefined,
      episodeId:
        importForm.value.episodeId === ''
          ? null
          : Number(importForm.value.episodeId),
    })
    showImport.value = false
    notice.value = `已从运行 #${importForm.value.runId} 导入剪辑文档`
    void router.push(`/projects/${projectId.value}/timeline/${r.document.id}`)
  } catch (e) {
    importErr.value = e instanceof Error ? e.message : String(e)
  } finally {
    importing.value = false
  }
}

function openRename(d: EditDocumentSummary): void {
  renameTarget.value = d
  renameName.value = d.name
  renameErr.value = ''
  showRename.value = true
}

async function submitRename(): Promise<void> {
  const target = renameTarget.value
  if (!target || renaming.value) return
  const name = renameName.value.trim()
  if (!name) {
    renameErr.value = '名称不能为空'
    return
  }
  renaming.value = true
  renameErr.value = ''
  try {
    const r = await timelineApi.rename(target.id, name)
    const i = docs.value.findIndex((x) => x.id === target.id)
    if (i >= 0)
      docs.value[i] = {
        ...docs.value[i]!,
        name: r.document.name,
        updatedAt: r.document.updatedAt,
      }
    showRename.value = false
    notice.value = `已重命名为「${r.document.name}」`
  } catch (e) {
    renameErr.value = e instanceof Error ? e.message : String(e)
  } finally {
    renaming.value = false
  }
}

async function removeDoc(d: EditDocumentSummary): Promise<void> {
  const ok = await confirmDialog({
    title: '删除剪辑文档',
    message: `确认删除剪辑文档「${d.name}」？文档时间轴将被移除，已渲染成片与导出包保留在资产库。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  try {
    await timelineApi.remove(d.id)
    docs.value = docs.value.filter((x) => x.id !== d.id)
    notice.value = `已删除剪辑文档「${d.name}」`
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e)
  }
}

onMounted(() => void load())
watch(projectId, () => void load())
watch(episodeFilter, () => void load())
</script>

<template>
  <div class="page tl-list-page">
    <div class="page-h">
      <RouterLink :to="`/projects/${projectId}`" class="back">
        <Icon name="arrow-left" :size="14" /> 项目
      </RouterLink>
      <h1>多轨剪辑</h1>
      <span class="sub"
        >{{ projectName || `项目 #${projectId}` }} ·
        自由时间轴（视频/叠加/字幕/多轨音频）</span
      >
      <div class="head-actions">
        <Select
          v-if="episodes.length > 0"
          v-model="episodeFilter"
          class="ep-filter"
          :options="episodeOptions"
          aria-label="按集筛选"
        />
        <button type="button" class="btn sm" :disabled="loading" @click="load">
          <Icon name="refresh" :size="14" /> 刷新
        </button>
        <button
          type="button"
          class="btn"
          title="从运行成片时间轴快照导入初始文档"
          @click="openImport"
        >
          <Icon name="download" :size="14" /> 从成片导入
        </button>
        <button type="button" class="btn primary" @click="openCreate">
          <Icon name="plus" :size="14" /> 新建剪辑文档
        </button>
      </div>
    </div>

    <div v-if="notice" class="banner ok" role="status">
      <Icon name="check" :size="14" />
      <span class="banner-text">{{ notice }}</span>
      <button type="button" class="btn sm" @click="notice = ''">
        <Icon name="x" :size="12" /> 关闭
      </button>
    </div>
    <div v-if="err" class="err-text">
      {{ err }}
      <button type="button" class="btn sm" @click="load">重试</button>
    </div>

    <div v-if="loading && docs.length === 0" class="empty">加载中…</div>
    <div
      v-else-if="!loading && !err && docs.length === 0"
      class="empty tl-empty"
    >
      <p>
        还没有剪辑文档。新建一个时间轴文档，把项目和成片里的镜头、配音、音效、字幕摆到多条轨道上自由裁剪与叠加，再一键渲染成片。
      </p>
      <div class="empty-actions">
        <button type="button" class="btn primary" @click="openCreate">
          <Icon name="plus" :size="14" /> 新建剪辑文档
        </button>
        <button type="button" class="btn" @click="openImport">
          <Icon name="download" :size="14" /> 从成片导入
        </button>
      </div>
    </div>

    <div v-else class="doc-grid">
      <article v-for="d in docs" :key="d.id" class="doc-card panel">
        <div class="doc-head">
          <RouterLink
            class="doc-name"
            :to="`/projects/${projectId}/timeline/${d.id}`"
            >{{ d.name }}</RouterLink
          >
          <span class="doc-status" :class="d.renderStatus">{{
            statusLabel(d.renderStatus)
          }}</span>
        </div>
        <div class="muted doc-meta">
          {{ d.width }}×{{ d.height }} @{{ d.fps }}fps · {{ d.trackCount }} 轨 /
          {{ d.clipCount }} 片段 · {{ d.totalSec }}s
        </div>
        <div class="doc-tags">
          <span v-if="episodeLabel(d)" class="doc-tag">{{
            episodeLabel(d)
          }}</span>
          <span v-if="d.runId" class="doc-tag">来源 run #{{ d.runId }}</span>
          <span class="muted">更新于 {{ fmtTime(d.updatedAt) }}</span>
        </div>
        <div
          v-if="d.renderStatus === 'failed' && d.renderError"
          class="doc-err"
        >
          {{ d.renderError }}
        </div>
        <div class="doc-actions">
          <RouterLink
            class="btn sm primary"
            :to="`/projects/${projectId}/timeline/${d.id}`"
          >
            <Icon name="edit" :size="13" /> 打开
          </RouterLink>
          <button type="button" class="btn sm" @click="openRename(d)">
            <Icon name="pencil" :size="13" /> 重命名
          </button>
          <button type="button" class="btn sm danger" @click="removeDoc(d)">
            <Icon name="trash" :size="13" /> 删除
          </button>
        </div>
      </article>
    </div>

    <Modal
      v-if="showCreate"
      title="新建剪辑文档"
      :width="460"
      @close="showCreate = false"
    >
      <form class="form" @submit.prevent="submitCreate">
        <label for="tl-new-name">文档名称</label>
        <input
          id="tl-new-name"
          v-model="form.name"
          type="text"
          maxlength="100"
          placeholder="例如：第 1 集剪辑"
          autofocus
        />
        <div class="form-row">
          <div class="form-col">
            <label for="tl-new-fps">帧率</label>
            <Select id="tl-new-fps" v-model="form.fps" :options="FPS_OPTIONS" />
          </div>
          <div class="form-col">
            <label for="tl-new-size">画幅</label>
            <Select
              id="tl-new-size"
              v-model="form.sizePreset"
              :options="SIZE_OPTIONS"
            />
          </div>
        </div>
        <div v-if="form.sizePreset === 'custom'" class="form-row">
          <div class="form-col">
            <label for="tl-new-w">宽（偶数）</label>
            <input
              id="tl-new-w"
              v-model.number="form.customWidth"
              type="number"
              min="2"
              max="8192"
              step="2"
            />
          </div>
          <div class="form-col">
            <label for="tl-new-h">高（偶数）</label>
            <input
              id="tl-new-h"
              v-model.number="form.customHeight"
              type="number"
              min="2"
              max="8192"
              step="2"
            />
          </div>
        </div>
        <div class="form-row">
          <div class="form-col">
            <label for="tl-new-ep">归属集（可选）</label>
            <Select
              id="tl-new-ep"
              v-model="form.episodeId"
              :options="episodePickOptions"
            />
          </div>
        </div>
        <label class="check-row">
          <input v-model="form.template" type="checkbox" />
          <span>使用标准四轨模板（视频 / 叠加 / 字幕 / 音频）</span>
        </label>
        <div v-if="createErr" class="err-text" role="alert">
          {{ createErr }}
        </div>
        <div class="form-foot">
          <button type="button" class="btn" @click="showCreate = false">
            取消
          </button>
          <button type="submit" class="btn primary" :disabled="creating">
            {{ creating ? '创建中…' : '创建并打开' }}
          </button>
        </div>
      </form>
    </Modal>

    <Modal
      v-if="showImport"
      title="从运行成片导入"
      :width="520"
      @close="showImport = false"
    >
      <form class="form" @submit.prevent="submitImport">
        <p class="muted form-hint">
          导入运行成片的时间轴快照（镜头段、逐句配音、音效、BGM、字幕）为可编辑的多轨文档；导入后与原运行解耦。
        </p>
        <label for="tl-imp-run">来源运行</label>
        <Select
          id="tl-imp-run"
          v-model="importForm.runId"
          :options="runOptions"
          :disabled="runs.length === 0"
        />
        <label for="tl-imp-name">文档名称（可选）</label>
        <input
          id="tl-imp-name"
          v-model="importForm.name"
          type="text"
          maxlength="100"
          placeholder="留空则按运行编号命名"
        />
        <label for="tl-imp-ep">归属集（可选）</label>
        <Select
          id="tl-imp-ep"
          v-model="importForm.episodeId"
          :options="episodePickOptions"
        />
        <div v-if="importErr" class="err-text" role="alert">
          {{ importErr }}
        </div>
        <div class="form-foot">
          <button type="button" class="btn" @click="showImport = false">
            取消
          </button>
          <button
            type="submit"
            class="btn primary"
            :disabled="importing || runs.length === 0"
          >
            {{ importing ? '导入中…' : '导入并打开' }}
          </button>
        </div>
      </form>
    </Modal>

    <Modal
      v-if="showRename && renameTarget"
      title="重命名剪辑文档"
      :width="420"
      @close="showRename = false"
    >
      <form class="form" @submit.prevent="submitRename">
        <label for="tl-ren-name">文档名称</label>
        <input
          id="tl-ren-name"
          v-model="renameName"
          type="text"
          maxlength="100"
        />
        <div v-if="renameErr" class="err-text" role="alert">
          {{ renameErr }}
        </div>
        <div class="form-foot">
          <button type="button" class="btn" @click="showRename = false">
            取消
          </button>
          <button type="submit" class="btn primary" :disabled="renaming">
            {{ renaming ? '保存中…' : '保存' }}
          </button>
        </div>
      </form>
    </Modal>
  </div>
</template>

<style scoped>
.head-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ep-filter {
  font-size: 12.5px;
  color: var(--text);
}

.ep-filter :deep(.u-select-trigger) {
  padding: 5px 8px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel-2);
  font-size: 12.5px;
}

.banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  margin-bottom: 12px;
  border-radius: 10px;
  border: 1px solid var(--ok, #16a34a);
  background: var(--panel);
  font-size: 13px;
}

.banner-text {
  flex: 1;
}

.tl-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 48px 16px;
  text-align: center;
}

.empty-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: center;
}

.doc-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 14px;
}

.doc-card {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 12px 14px;
  border-radius: 12px;
}

.doc-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.doc-name {
  flex: 1;
  min-width: 0;
  font-size: 14.5px;
  font-weight: 650;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-decoration: none;
}

.doc-name:hover {
  text-decoration: none;
}

.doc-status {
  flex: none;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid var(--border);
  font-size: 11px;
  color: var(--text-2);
}

.doc-status.rendering {
  border-color: var(--accent, #6366f1);
  color: var(--text);
}

.doc-status.ready {
  border-color: var(--ok, #16a34a);
  color: var(--ok, #16a34a);
}

.doc-status.failed {
  border-color: var(--danger, #ef4444);
  color: var(--danger, #ef4444);
}

.doc-meta {
  font-size: 12px;
}

.doc-tags {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 11.5px;
}

.doc-tag {
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--panel-2);
  border: 1px solid var(--border);
  color: var(--text-2);
}

.doc-err {
  font-size: 11.5px;
  color: var(--danger, #ef4444);
  overflow-wrap: anywhere;
}

.doc-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 4px;
}

.form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 13px;
}

.form input,
.form :deep(.u-select-trigger) {
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg-2, #111827);
  color: var(--text);
  font-size: 13px;
}

.form .u-select {
  font-size: 13px;
  color: var(--text);
}

.form-row {
  display: flex;
  gap: 10px;
}

.form-col {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.form-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
}

.check-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--text-2);
}

.form-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 8px;
}
</style>
