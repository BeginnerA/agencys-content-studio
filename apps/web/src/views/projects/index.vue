<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '../../components/common/Icon.vue'
import ViewModeToggle from '../../components/common/ViewModeToggle.vue'
import ProjectDangerModal from '../../components/project/ProjectDangerModal.vue'
import ProjectFormModal from '../../components/project/ProjectFormModal.vue'
import ProjectGridCard from '../../components/project/ProjectGridCard.vue'
import ProjectListRow from '../../components/project/ProjectListRow.vue'
import { projectApi, templateApi } from '../../lib/api'
import { pendingOf } from '../../lib/pending'
import type { Project, ProjectListSummary, TemplateMeta } from '../../lib/types'
import {
  projectGenreText,
  normalizeGenre,
  PROJECT_GENRES,
} from '../../lib/scene'
import { templateDisplayName } from '../../lib/run-kind-labels'
import { useViewMode } from '../../lib/view-mode'

const activeProjects = ref<Project[]>([])
const archivedProjects = ref<Project[]>([])
const templates = ref<TemplateMeta[]>([])
const summary = ref<ProjectListSummary | null>(null)
const loading = ref(true)
const err = ref('')
const route = useRoute()
const router = useRouter()

const showNew = ref(false)

// ?new=1 深链接（命令面板「新建项目」直达）；消费后清 query（防刷新重复弹）
watch(
  () => route.query.new,
  (v) => {
    if (v !== '1') return
    showNew.value = true
    const rest = { ...route.query }
    delete rest.new
    void router.replace({ query: rest })
  },
  { immediate: true },
)

// 列表状态筛选（进行中 / 已归档）
const statusTab = ref<'active' | 'archived'>('active')

// 显示方式（卡片 / 列表），偏好按页面持久化
const viewMode = useViewMode('agencys.view.projects', 'card')

// 危险操作弹窗（归档 / 彻底删除）
const dangerProject = ref<Project | null>(null)

// 恢复中的项目 id（按卡片禁用）
const restoringId = ref(0)

// ===== 搜索与载体筛选（客户端） =====
const search = ref('')
const genreFilter = ref('all')

const projects = computed(() =>
  statusTab.value === 'active' ? activeProjects.value : archivedProjects.value,
)

const activeCount = computed(
  () => summary.value?.active ?? activeProjects.value.length,
)
const archivedCount = computed(
  () => summary.value?.archived ?? archivedProjects.value.length,
)
const waitingCount = computed(() => {
  if (summary.value) return summary.value.waiting
  return activeProjects.value.reduce((n, p) => n + pendingOf(p.id), 0)
})

/** 当前列表里出现过的载体：字典序在前，存量未知值按拼音附尾、原值展示（不静默吞掉历史数据） */
const genreOptions = computed(() => {
  const present = new Set<string>()
  for (const p of projects.value) {
    const g = normalizeGenre(p.genre ?? '')
    if (g) present.add(g)
  }
  const known = PROJECT_GENRES.map((x) => x.value).filter((v) => present.has(v))
  const unknown = [...present]
    .filter((g) => !known.includes(g))
    .sort((a, b) => a.localeCompare(b, 'zh'))
  return [...known, ...unknown].map((value) => ({
    value,
    label: projectGenreText(value),
  }))
})

watch(genreOptions, (opts) => {
  if (
    genreFilter.value !== 'all' &&
    !opts.some((o) => o.value === genreFilter.value)
  )
    genreFilter.value = 'all'
})

const filteredProjects = computed(() => {
  const q = search.value.trim().toLowerCase()
  return projects.value.filter((p) => {
    if (
      genreFilter.value !== 'all' &&
      normalizeGenre(p.genre ?? '') !== genreFilter.value
    )
      return false
    if (!q) return true
    const haystack = [
      p.name,
      p.brief,
      ...(p.tags ?? []),
      p.templateKey ? tplName(p.templateKey) : '',
    ]
    return haystack.some((x) => (x ?? '').toLowerCase().includes(q))
  })
})

/** 模板 key → 短名（列表未载/未知 key 回退原 key） */
function tplName(key: string): string {
  return templateDisplayName(key, templates.value)
}

function templateLabel(p: Project): string {
  return p.templateKey ? tplName(p.templateKey) : '未绑定模板'
}

async function load() {
  loading.value = true
  err.value = ''
  // 两侧状态并行拉取（状态 Tab 要同时显示两枚计数，切 Tab 不重复发包）；
  // 模板列表独立静默加载（仅用于短名展示，失败不阻塞）。
  const [a, b, tpls] = await Promise.allSettled([
    projectApi.list('?status=active'),
    projectApi.list('?status=archived'),
    templateApi.list(),
  ])
  if (a.status === 'fulfilled') {
    activeProjects.value = a.value.items
    if (a.value.summary) summary.value = a.value.summary
  } else {
    err.value = a.reason instanceof Error ? a.reason.message : String(a.reason)
  }
  if (b.status === 'fulfilled') archivedProjects.value = b.value.items
  if (tpls.status === 'fulfilled') templates.value = tpls.value.items
  loading.value = false
}
onMounted(() => void load())

function onCreated() {
  showNew.value = false
  void load()
}

function clearFilters() {
  search.value = ''
  genreFilter.value = 'all'
}

/** 归档 / 彻底删除完成：关弹窗并刷新列表 */
function onDangerDone() {
  dangerProject.value = null
  void load()
}

/** 恢复归档项目为进行中 */
async function restore(p: Project) {
  restoringId.value = p.id
  try {
    await projectApi.restore(p.id)
    await load()
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e)
  } finally {
    restoringId.value = 0
  }
}
</script>

<template>
  <div class="projects-page">
    <div class="pl-head">
      <div class="pl-head-l">
        <div class="pl-title-line">
          <h1>项目</h1>
          <span class="pl-info" title="一个项目聚合模板运行、资产与发布记录">
            <Icon name="info" :size="13" />
          </span>
        </div>
        <div class="pl-tabs" role="tablist" aria-label="项目状态筛选">
          <button
            class="pl-tab"
            role="tab"
            :aria-selected="statusTab === 'active'"
            :class="{ on: statusTab === 'active' }"
            @click="statusTab = 'active'"
          >
            进行中 <span class="cnt">{{ activeCount }}</span>
          </button>
          <button
            class="pl-tab"
            role="tab"
            :aria-selected="statusTab === 'archived'"
            :class="{ on: statusTab === 'archived' }"
            @click="statusTab = 'archived'"
          >
            已归档 <span class="cnt">{{ archivedCount }}</span>
          </button>
        </div>
      </div>

      <div class="pl-tools">
        <label class="pl-search">
          <Icon name="search" :size="14" />
          <input
            v-model="search"
            type="search"
            placeholder="搜索项目…"
            aria-label="搜索项目"
          />
        </label>
        <div
          v-if="genreOptions.length"
          class="genre-pills"
          role="group"
          aria-label="按载体筛选"
        >
          <button
            type="button"
            class="pill"
            :class="{ on: genreFilter === 'all' }"
            :aria-pressed="genreFilter === 'all'"
            @click="genreFilter = 'all'"
          >
            全部
          </button>
          <button
            v-for="g in genreOptions"
            :key="g.value"
            type="button"
            class="pill"
            :class="{ on: genreFilter === g.value }"
            :aria-pressed="genreFilter === g.value"
            @click="genreFilter = g.value"
          >
            {{ g.label }}
          </button>
        </div>
        <ViewModeToggle v-model="viewMode" compact />
        <button class="btn primary new-btn" @click="showNew = true">
          <Icon name="plus" :size="14" :stroke-width="2.2" /> 新建项目
        </button>
      </div>
    </div>

    <div class="pl-summary">
      <span
        >进行中 <b>{{ activeCount }}</b></span
      >
      <span class="dotsep" aria-hidden="true">·</span>
      <span
        >待审阅
        <b :class="{ warn: waitingCount > 0 }">{{ waitingCount }}</b></span
      >
      <span class="dotsep" aria-hidden="true">·</span>
      <span
        >本月运行 <b>{{ summary?.runsThisMonth ?? 0 }}</b></span
      >
      <span class="dotsep" aria-hidden="true">·</span>
      <span
        >成片 <b>{{ summary?.films ?? 0 }}</b></span
      >
    </div>

    <div v-if="err" class="err-text">{{ err }}</div>
    <div v-if="loading" class="empty">加载中…</div>
    <div v-else-if="!projects.length" class="empty">
      <template v-if="statusTab === 'active'">
        还没有项目。<br /><br />
        <button class="btn primary" @click="showNew = true">
          创建第一个项目
        </button>
      </template>
      <template v-else>没有已归档的项目。</template>
    </div>

    <div v-else-if="!filteredProjects.length" class="empty">
      <div>没有匹配的项目</div>
      <button class="btn sm clear-btn" @click="clearFilters">清空筛选</button>
    </div>

    <div v-else-if="viewMode === 'list'" class="plist">
      <ProjectListRow
        v-for="p in filteredProjects"
        :key="p.id"
        :project="p"
        :archived="statusTab === 'archived'"
        :restoring="restoringId === p.id"
        :template-label="templateLabel(p)"
        @restore="restore"
        @danger="dangerProject = $event"
      />
    </div>

    <div v-else class="grid">
      <ProjectGridCard
        v-for="p in filteredProjects"
        :key="p.id"
        :project="p"
        :archived="statusTab === 'archived'"
        :restoring="restoringId === p.id"
        :template-label="templateLabel(p)"
        @restore="restore"
        @danger="dangerProject = $event"
      />
    </div>

    <ProjectFormModal
      v-if="showNew"
      @done="onCreated"
      @close="showNew = false"
    />

    <!-- 危险操作：归档 / 彻底删除 -->
    <ProjectDangerModal
      v-if="dangerProject"
      :project="dangerProject"
      @archived="onDangerDone"
      @purged="onDangerDone"
      @close="dangerProject = null"
    />
  </div>
</template>

<style scoped>
/* 整页收进一屏：滚动落在下面的列表区，页头与概览计数不动。
   定高 + 下限（与制作资产库同一形状，不用视口硬闸门）：
   44 = 布局层 .main 的上下内边距；下限 320 ≈ 页头与概览 117 + 列表两行 196，
   再矮才把这段差值让给整页滚动，避免列表窗被压到一两行高。
   页面滚动真源仍是 .main */
.projects-page {
  display: flex;
  flex-direction: column;
  height: calc(100dvh - 44px);
  min-height: 320px;
}

/* 常驻区块不参与压缩，余量整块给列表 */
.pl-head,
.pl-summary,
.err-text {
  flex: none;
}

/* ---------- 页头 ---------- */
.pl-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px 20px;
}

.pl-head-l {
  min-width: 0;
}

.pl-title-line {
  display: flex;
  align-items: center;
  gap: 8px;
}

.pl-title-line h1 {
  margin: 0;
  font-size: 26px;
  font-weight: 700;
  line-height: 1.25;
  letter-spacing: 0.2px;
}

.pl-info {
  display: inline-flex;
  color: var(--text-3);
}

.pl-tabs {
  display: flex;
  gap: 18px;
  margin-top: 6px;
  border-bottom: 1px solid var(--border);
}

.pl-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 0 9px;
  border: none;
  background: none;
  color: var(--text-3);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  transition: color 0.15s;
}

.pl-tab:hover {
  color: var(--text-2);
}

.pl-tab.on {
  color: var(--text);
  font-weight: 600;
}

.pl-tab.on::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 2px;
  border-radius: 2px;
  background: var(--grad-brand);
}

.pl-tab .cnt {
  font-size: 11.5px;
  font-weight: 400;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.pl-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.pl-search {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: 210px;
  height: 34px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel);
  color: var(--text-3);
  transition: border-color 0.15s;
}

.pl-search:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgb(99 102 241 / 22%);
}

.pl-search input {
  flex: 1;
  min-width: 0;
  width: auto;
  border: none;
  padding: 0;
  background: transparent;
  font-size: 12.5px;
  box-shadow: none;
}

.pl-search input:focus {
  box-shadow: none;
}

.genre-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.pill {
  padding: 4px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--panel);
  color: var(--text-2);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  transition:
    border-color 0.15s,
    color 0.15s,
    background 0.15s;
}

.pill:hover {
  color: var(--text);
  border-color: var(--border-strong);
}

.pill.on {
  color: #fff;
  border-color: rgb(99 102 241 / 65%);
  background: var(--accent-weak);
  box-shadow: inset 0 0 0 1px rgb(99 102 241 / 30%);
}

.new-btn {
  padding: 8px 16px;
  border-radius: 10px;
  font-weight: 600;
}

.pl-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin: 12px 0 14px;
  color: var(--text-3);
  font-size: 12px;
}

.pl-summary b {
  margin-left: 2px;
  color: var(--text-2);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.pl-summary b.warn {
  color: var(--warn);
}

.dotsep {
  color: var(--text-3);
  opacity: 0.7;
}

.clear-btn {
  margin-top: 10px;
}

/* ---------- 列表容器 ---------- */
/* 轨道下限取 min(340px, 100%)：窄容器下不硬撑出 340px 的列，
   否则纵向收进一屏后卡片右缘会被滚动区的 overflow-x 裁掉。
   grid-auto-rows: max-content：容器一旦被定高，自定行轨会先平分撑满余量再做对齐
   （align-content 接手时已没有余量），卡片便凭空被拉长；按内容取行高才保住原形状 */
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(340px, 100%), 1fr));
  grid-auto-rows: max-content;
  gap: 16px;
}

.plist {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* 页面定高后由列表区承接滚动；卡片网格在两种显示方式下共享同一条滚动契约。
   只写 overflow-y 时 overflow-x 会被提升为 auto，凭多出的横向余量凭空长出一条滚动条，故显式关掉。
   滚动条槽宽 10px 且真占位：滚动区外扩进 .main 的内边距再补同宽右内边距，
   卡片宽度与不外扩时逐位一致，轨道挪进内边距区、不再紧贴卡片右缘 */
.grid,
.plist {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  margin-right: -10px;
  padding-right: 10px;
}

@media (max-width: 900px) {
  .pl-tools {
    width: 100%;
    margin-left: 0;
  }

  .pl-search {
    flex: 1;
    min-width: 180px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .pill,
  .pl-tab,
  .pl-search {
    transition: none;
  }
}
</style>
