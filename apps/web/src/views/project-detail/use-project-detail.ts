import { onMounted, ref, computed, onBeforeUnmount, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import SeriesBoard from '../../components/project/SeriesBoard.vue'
import {
  batchApi,
  projectApi,
  publicationApi,
  statsApi,
  templateApi,
} from '../../lib/api'
import { confirmDialog } from '../../lib/confirm'
import { schedulePendingRefresh } from '../../lib/pending'
import { useProjectAssetOps } from './use-project-assets'
import { useResumeChains } from './use-resume-chains'
import { useRunBatchDeletion } from './use-run-batch-deletion'
import type {
  Asset,
  Batch,
  ProjectDetail,
  Publication,
  Run,
  TemplateMeta,
  UsageSummary,
} from '../../lib/types'
import { PLATFORM_TEXT, summarizeRunError } from '../../lib/format'
import { templateDisplayName } from '../../lib/run-kind-labels'
import { getSocket, studioOff, studioOn } from '../../lib/socket'

export function useProjectDetailPage() {
  const route = useRoute()
  const router = useRouter()
  const projectId = Number(route.params.id)

  // ===== 页内 Tab（?tab= 深链接，默认「运行」） =====
  const TABS = [
    { key: 'runs', label: '运行', icon: 'bolt' },
    { key: 'assets', label: '资产', icon: 'photo' },
    { key: 'pubs', label: '发布', icon: 'external' },
  ] as const
  type TabKey = (typeof TABS)[number]['key']

  function initTab(): TabKey {
    const q = route.query.tab
    return typeof q === 'string' && TABS.some((t) => t.key === q)
      ? (q as TabKey)
      : 'runs'
  }

  const activeTab = ref<TabKey>(initTab())

  function switchTab(t: TabKey) {
    activeTab.value = t
    void router.replace({ query: t === 'runs' ? {} : { tab: t } })
  }

  // 浏览器前进/后退同步 Tab
  watch(
    () => route.query.tab,
    () => {
      const t = initTab()
      if (t !== activeTab.value) activeTab.value = t
    },
  )

  // ===== 数据：核心（项目/运行/批次）、资产、发布 分组加载，错误互不拖累 =====
  const project = ref<ProjectDetail | null>(null)
  const runs = ref<Run[]>([])
  const batches = ref<Batch[]>([])
  const assets = ref<Asset[]>([])
  const pubs = ref<Publication[]>([])
  const pubSummary = ref({ views: 0, interactions: 0 })
  /** 单次运行成本（stats usage 按 run 聚合；缺失即视为未计价、界面不显示） */
  const runCosts = ref<Record<number, number>>({})
  /** 项目累计费用（stats usage 按 kind 聚合；总费用与分类型金额共用同一份读数） */
  const projectCost = ref<UsageSummary | null>(null)
  const projectCostErr = ref('')
  /** 最近成片（purpose=final_video 的最新视频；无则 null，不拿其他视频冒充成片） */
  const finalVideo = computed<Asset | null>(() => {
    const list = assets.value
      .filter((a) => a.purpose === 'final_video' && a.kind === 'video')
      .slice()
      .sort((a, b) => b.createdAt - a.createdAt)
    return list[0] ?? null
  })

  const coreLoading = ref(true)
  // 资产列表延迟到「资产」Tab 首次激活时加载（初始不进入加载态）
  const assetLoading = ref(false)
  const assetTotal = ref(0)
  const pubLoading = ref(true)
  const coreErr = ref('')
  const assetErr = ref('')
  const pubErr = ref('')

  async function loadCore(opts: { silent?: boolean } = {}) {
    if (!opts.silent) coreLoading.value = true
    coreErr.value = ''
    try {
      const [p, r, b] = await Promise.all([
        projectApi.detail(projectId),
        projectApi.runs(projectId),
        batchApi.list(`?project_id=${projectId}`),
      ])
      // 接口返回 { project } 包装（与 runApi.detail 同构）
      project.value = p.project
      runs.value = r.items
      batches.value = b.items
    } catch (e) {
      coreErr.value = e instanceof Error ? e.message : String(e)
    } finally {
      coreLoading.value = false
    }
  }

  let assetsLoaded = false

  async function loadAssets(opts: { silent?: boolean } = {}) {
    if (!opts.silent) assetLoading.value = true
    assetErr.value = ''
    try {
      const a = await projectApi.assets(projectId, `?limit=${ASSET_LIMIT}`)
      assets.value = a.items
      assetTotal.value = a.total
      assetsLoaded = true
    } catch (e) {
      assetErr.value = e instanceof Error ? e.message : String(e)
    } finally {
      assetLoading.value = false
    }
  }

  async function loadRunCosts() {
    try {
      const r = await statsApi.usage(`?project_id=${projectId}&group_by=run`)
      const next: Record<number, number> = {}
      for (const it of r.items) {
        const id = Number(it.key)
        if (Number.isFinite(id) && id > 0) next[id] = it.cost
      }
      runCosts.value = next
    } catch {
      // 静默：成本读数为增量信息，失败不影响运行/资产主流程
    }
  }

  /** 项目累计费用：读失败只记错因；已有读数时保留旧值，不让一次抖动把卡片清空 */
  async function loadProjectCost() {
    try {
      projectCost.value = await statsApi.usage(
        `?project_id=${projectId}&group_by=kind`,
      )
      projectCostErr.value = ''
    } catch (e) {
      if (!projectCost.value) {
        projectCostErr.value = e instanceof Error ? e.message : String(e)
      }
    }
  }

  async function loadPubs(opts: { silent?: boolean } = {}) {
    if (!opts.silent) pubLoading.value = true
    pubErr.value = ''
    try {
      const pub = await publicationApi.list(`?project_id=${projectId}`)
      pubs.value = pub.items
      pubSummary.value = pub.summary
    } catch (e) {
      pubErr.value = e instanceof Error ? e.message : String(e)
    } finally {
      pubLoading.value = false
    }
  }

  onMounted(() => {
    void loadCore()
    // 资产列表随页面挂载加载：最近成片取自已加载资产，资产页与深链接 ?tab=assets 共用这次结果
    void loadAssets()
    void loadPubs()
    void loadTplMetas()
    void loadRunCosts()
    void loadProjectCost()
    const s = getSocket()
    s.emit('join', `project:${projectId}`)
    // 事件定向刷新：step 事件只刷运行区（高频）；run 终态追加刷资产区（可能新增产物）；
    // run.gate（进入闸门）立即刷新——页内 banner 与侧栏待审阅角标同步
    const onStep = () => {
      void loadCore({ silent: true })
      schedulePendingRefresh()
    }
    const onSettled = () => {
      void loadCore({ silent: true })
      // 资产区与单次成本跟随 run 终态刷新（未打开过资产 Tab 也在总控台右栏展示）
      void loadAssets({ silent: true })
      void loadRunCosts()
      void loadProjectCost()
      // 集状态派生自最新 run → 终态后静默重载剧集地图
      seriesRef.value?.reload(true)
      schedulePendingRefresh()
    }
    const onGate = () => {
      void loadCore({ silent: true })
      // 进入闸门 → 集徽标切「待审阅」
      seriesRef.value?.reload(true)
      schedulePendingRefresh()
    }
    studioOn('run.step', onStep)
    studioOn('run.completed', onSettled)
    studioOn('run.failed', onSettled)
    studioOn('run.gate', onGate)
    onBeforeUnmount(() => {
      studioOff('run.step', onStep)
      studioOff('run.completed', onSettled)
      studioOff('run.failed', onSettled)
      studioOff('run.gate', onGate)
      s.emit('leave', `project:${projectId}`)
    })
  })

  // 「资产」Tab 首次激活时懒加载（此后常驻；刷新按钮与 run 终态事件兜底更新）
  watch(activeTab, (t) => {
    if (t === 'assets' && !assetsLoaded) void loadAssets()
  })

  // ===== 运行筛选 / 分页（前端分页；接口上限 100 在页脚明示） =====
  const RUN_FILTERS = [
    { v: 'all', t: '全部' },
    { v: 'waiting', t: '待审阅' },
    { v: 'active', t: '进行中' },
    { v: 'completed', t: '已完成' },
    { v: 'failed', t: '失败' },
    { v: 'cancelled', t: '已取消' },
  ] as const
  type RunFilter = (typeof RUN_FILTERS)[number]['v']

  const RUN_LIMIT = 100
  const BATCH_LIMIT = 100
  const PAGE_SIZE = 20
  // ?filter= 深链接（项目卡片待审阅角标直达；页内切换筛选不回写 URL）
  function initFilter(): RunFilter {
    const q = route.query.filter
    return typeof q === 'string' && RUN_FILTERS.some((f) => f.v === q)
      ? (q as RunFilter)
      : 'all'
  }
  const runFilter = ref<RunFilter>(initFilter())
  const rowPage = ref(1)

  /** 状态匹配（筛选作用于运行记录；批次行在其批内有匹配记录时入列） */
  function runMatch(r: Run, f: RunFilter): boolean {
    if (f === 'all') return true
    if (f === 'waiting') return r.status === 'waiting_input'
    if (f === 'active') return r.status === 'queued' || r.status === 'running'
    return r.status === f
  }

  // ===== KPI 指标条 =====
  const runningCount = computed(
    () => runs.value.filter((r) => r.status === 'running').length,
  )
  const waitingRuns = computed(() =>
    runs.value.filter((r) => r.status === 'waiting_input'),
  )
  const assetCount = computed(
    () => project.value?.assetCount ?? assets.value.length,
  )

  /** 指标卡入口：切到「运行」并套用筛选 */
  function gotoRuns(f: RunFilter) {
    runFilter.value = f
    switchTab('runs')
  }

  function cntOf(key: TabKey): number {
    if (key === 'runs') return runs.value.length
    if (key === 'assets') return assetCount.value
    return pubs.value.length
  }

  // ===== 批次与运行：合并为单一列表（批内运行并入批次行，按需展开） =====
  /** 批内子运行按批次分组（升序：批内序号）；仅含加载窗口内记录 */
  const childrenByBatch = computed(() => {
    const m = new Map<number, Run[]>()
    for (const r of runs.value) {
      if (r.batchId === null) continue
      const list = m.get(r.batchId)
      if (list) list.push(r)
      else m.set(r.batchId, [r])
    }
    for (const list of m.values())
      list.sort((a, b) => (a.batchSeq ?? a.id) - (b.batchSeq ?? b.id))
    return m
  })

  const batchIdSet = computed(() => new Set(batches.value.map((b) => b.id)))

  /** 独立运行（不属于已加载批次；批次在窗口外的孤儿运行也保留展示，避免记录消失） */
  const standaloneRuns = computed(() =>
    runs.value.filter(
      (r) => r.batchId === null || !batchIdSet.value.has(r.batchId),
    ),
  )

  // ===== 续跑链折叠：同一创作的断点续跑派生 run（resumedFromRunId 串链）折叠为最新一条，可展开看历史 =====
  // 仅在「全部」视图折叠；带状态筛选时保持平铺（否则过滤命不中 head 会连带藏起其失败的历史 run）。
  // 折叠计算另拆 use-resume-chains.ts，同名解构保持装配面不变。
  const {
    resumeChains,
    expandedChains,
    isChainHead,
    chainHistory,
    toggleChain,
  } = useResumeChains(standaloneRuns)

  interface TopRow {
    kind: 'batch' | 'run'
    ts: number
    batch: Batch | null
    run: Run | null
  }

  /** 顶层级行：批次 + 独立运行，按创建时间倒序混排 */
  const topRows = computed<TopRow[]>(() => {
    const f = runFilter.value
    const rows: TopRow[] = []
    for (const b of batches.value) {
      if (
        f === 'all' ||
        (childrenByBatch.value.get(b.id) ?? []).some((r) => runMatch(r, f))
      ) {
        rows.push({ kind: 'batch', ts: b.createdAt, batch: b, run: null })
      }
    }
    for (const r of standaloneRuns.value) {
      if (f === 'all' && resumeChains.value.memberIds.has(r.id)) continue // 被折叠的旧续跑 run，随 head 展开呈现
      if (runMatch(r, f))
        rows.push({ kind: 'run', ts: r.createdAt, batch: null, run: r })
    }
    return rows.sort((a, b) => b.ts - a.ts)
  })

  const rowPageCount = computed(() =>
    Math.max(1, Math.ceil(topRows.value.length / PAGE_SIZE)),
  )

  /** 展开态批次的子运行（筛选生效时仅展示匹配项） */
  function visibleChildren(b: Batch): Run[] {
    const list = childrenByBatch.value.get(b.id) ?? []
    const f = runFilter.value
    return f === 'all' ? list : list.filter((r) => runMatch(r, f))
  }

  const expanded = ref<Set<number>>(new Set())

  function toggleBatch(id: number) {
    if (expanded.value.has(id)) expanded.value.delete(id)
    else expanded.value.add(id)
  }

  type DisplayRow =
    | { key: string; kind: 'batch'; batch: Batch }
    | { key: string; kind: 'child'; run: Run }
    | { key: string; kind: 'resume-child'; run: Run }
    | { key: string; kind: 'run'; run: Run }
    | { key: string; kind: 'note'; text: string; batchId: number }

  /** 当前页显示行（展开的批内子运行与加载窗口提示行紧随批次行） */
  const pagedRows = computed<DisplayRow[]>(() => {
    const out: DisplayRow[] = []
    for (const t of topRows.value.slice(
      (rowPage.value - 1) * PAGE_SIZE,
      rowPage.value * PAGE_SIZE,
    )) {
      if (t.kind === 'batch' && t.batch) {
        const b = t.batch
        out.push({ key: `b-${b.id}`, kind: 'batch', batch: b })
        if (!expanded.value.has(b.id)) continue
        const kids = visibleChildren(b)
        for (const r of kids)
          out.push({ key: `c-${r.id}`, kind: 'child', run: r })
        if (!kids.length) {
          out.push({
            key: `n-${b.id}`,
            kind: 'note',
            text: '批内运行不在加载窗口内（仅加载最近 100 次运行）',
            batchId: b.id,
          })
        } else if (runFilter.value === 'all' && kids.length < b.total) {
          out.push({
            key: `n-${b.id}`,
            kind: 'note',
            text: `仅载入 ${kids.length}/${b.total} 项，更早记录见批次详情`,
            batchId: b.id,
          })
        }
      } else if (t.run) {
        out.push({ key: `r-${t.run.id}`, kind: 'run', run: t.run })
        if (runFilter.value === 'all' && expandedChains.value.has(t.run.id)) {
          for (const m of chainHistory(t.run.id))
            out.push({ key: `rc-${m.id}`, kind: 'resume-child', run: m })
        }
      }
    }
    return out
  })

  watch(runFilter, () => {
    rowPage.value = 1
  })

  watch(topRows, () => {
    if (rowPage.value > rowPageCount.value) rowPage.value = rowPageCount.value
  })

  // ===== 资产操作（收藏/清理/打标/上传/抓取）另拆 use-project-assets，同名解构保持装配面不变 =====
  const {
    favOnly,
    assetNotice,
    assetBusy,
    onFavorite,
    onAssetChanged,
    onAssetRemoved,
    doCleanupVersions,
    onAssetAppended,
    doEmptyTrash,
    showTrash,
    trashLoading,
    trashItems,
    trashActing,
    openTrash,
    loadTrash,
    restoreTrashed,
    purgeTrashed,
    allTags,
    tagSelectMode,
    checkedIds,
    bulkTagInput,
    bulkBusy,
    onToggleCheck,
    toggleTagSelect,
    applyBulkTag,
    showAddAsset,
    addAssetTab,
    uploadPurpose,
    uploadFilesSel,
    uploading,
    uploadErr,
    onUploadChange,
    doUpload,
    fetchUrl,
    fetching,
    fetchErr,
    doFetchSource,
  } = useProjectAssetOps({
    projectId,
    assets,
    assetTotal,
    assetErr,
    loadAssets,
    loadCore,
  })

  // ===== 资产筛选（接口上限 200 在网格下方明示） =====
  const ASSET_LIMIT = 200
  const purposeFilter = ref('all')
  /** 标签筛选（客户端聚合去重，'all' = 不过滤） */
  const tagFilter = ref('all')

  const purposes = computed(() => {
    const set = new Set(assets.value.map((a) => a.purpose))
    return ['all', ...set]
  })

  const filteredAssets = computed(() => {
    let list = assets.value
    if (purposeFilter.value !== 'all')
      list = list.filter((a) => a.purpose === purposeFilter.value)
    if (favOnly.value) list = list.filter((a) => a.isFavorite === 1)
    if (tagFilter.value !== 'all')
      list = list.filter((a) => (a.tags ?? []).includes(tagFilter.value))
    return list
  })

  // ===== 启动流水线 / 批量运行 =====
  const showRunForm = ref(false)
  const showBatch = ref(false)

  // 剧集地图「起作」：记录集号 → 弹窗预选项目模板 + 预填 episode_number
  const seriesRef = ref<InstanceType<typeof SeriesBoard> | null>(null)
  const startEpisodeNumber = ref<number | null>(null)
  /**
   * 「一句话任务」解析出的输入候选（与剧集「起作」共用同一条预填通道）：
   * 只带模板与输入值进既有表单，启动仍走既有闸——本面板/本 composable 都不建 run。
   */
  const oneLinerSeed = ref<{
    templateKey?: string
    input?: Record<string, unknown>
  } | null>(null)

  const runFormTplKey = computed(
    () =>
      oneLinerSeed.value?.templateKey ??
      (startEpisodeNumber.value !== null ? defaultTplKey.value : undefined),
  )
  const runFormPrefill = computed(
    () =>
      oneLinerSeed.value?.input ??
      (startEpisodeNumber.value !== null
        ? { episode_number: startEpisodeNumber.value }
        : undefined),
  )

  function onStartEpisode(n: number) {
    startEpisodeNumber.value = n
    showRunForm.value = true
  }

  /** 一句话解析产物 → 打开既有启动表单（人在表单里核对并确认后才建 run） */
  function onOneLinerSeed(seed: {
    templateKey?: string
    input?: Record<string, unknown>
  }) {
    startEpisodeNumber.value = null
    oneLinerSeed.value = seed
    showRunForm.value = true
  }

  function closeRunForm() {
    showRunForm.value = false
    startEpisodeNumber.value = null
    oneLinerSeed.value = null
  }

  // ?run=1&tpl=<模板键> 深链接（下一步建议条直达）：打开启动表单并预选模板。
  // 消费后清掉这两个 query（防刷新重复弹）；已在项目页时也生效——query 变化不会重挂载组件。
  watch(
    () => route.query.run,
    (v) => {
      if (v !== '1') return
      const tpl = route.query.tpl
      startEpisodeNumber.value = null
      oneLinerSeed.value =
        typeof tpl === 'string' && tpl ? { templateKey: tpl } : null
      showRunForm.value = true
      const rest = { ...route.query }
      delete rest.run
      delete rest.tpl
      void router.replace({ query: rest })
    },
    { immediate: true },
  )

  function onRunCreated(runId: number) {
    showRunForm.value = false
    startEpisodeNumber.value = null
    oneLinerSeed.value = null
    seriesRef.value?.reload(true)
    void loadCore({ silent: true })
    router.push(`/runs/${runId}`)
  }

  function onBatchCreated(batchId: number) {
    showBatch.value = false
    router.push(`/batches/${batchId}`)
  }

  // ===== 发布记录 =====
  const showPublish = ref(false)
  const editingPub = ref<Publication | null>(null)

  /** 发布记录的资产名（复用已加载 assets；找不到回退 #id） */
  function assetNameOf(id: number | null): string {
    if (id === null) return '—'
    return assets.value.find((a) => a.id === id)?.name ?? `#${id}`
  }

  function openPublish(pub: Publication | null) {
    editingPub.value = pub
    showPublish.value = true
  }

  async function removePub(pub: Publication) {
    const ok = await confirmDialog({
      title: '删除发布记录',
      message: `删除这条发布记录（${PLATFORM_TEXT[pub.platform] ?? pub.platform}）？`,
      confirmText: '删除',
      danger: true,
    })
    if (!ok) return
    try {
      await publicationApi.remove(pub.id)
      await loadPubs({ silent: true })
    } catch (e) {
      pubErr.value = e instanceof Error ? e.message : String(e)
    }
  }

  function onPubSaved() {
    showPublish.value = false
    void loadPubs({ silent: true })
  }

  // ===== [优化] 编辑项目 / 模板短名 =====
  const showEdit = ref(false)
  const tplMetas = ref<TemplateMeta[]>([])

  // ===== 危险操作（归档 / 彻底删除） =====
  const showDanger = ref(false)

  /** 模板元数据静默加载（短名展示；失败回退裸 key） */
  async function loadTplMetas() {
    try {
      const t = await templateApi.list()
      tplMetas.value = t.items
    } catch {
      // 静默
    }
  }

  /** 模板 key → 短名（未载/未知 key 回退原 key） */
  function tplName(key: string): string {
    return templateDisplayName(key, tplMetas.value)
  }

  /** 默认模板透传给运行入口（启动/批量弹窗预选与徽章） */
  const defaultTplKey = computed(() => project.value?.templateKey ?? undefined)

  function onEdited() {
    showEdit.value = false
    void loadCore({ silent: true })
  }

  /** 归档 / 彻底删除完成：返回项目列表 */
  function onDeleted() {
    showDanger.value = false
    void router.push('/')
  }

  /** runs 行内错误摘要：历史 `<stepKey>: <msg>` 前缀先经统一真源转写再截断——项目侧 runs 列表没有该 run
   *  的步骤标题，靠 runErrorText 内置标签链兜底；转写不到时原串整段返回，不吞信息、不产生空串。:title 留原始值 */
  function errOf(r: Run): string {
    if (r.status !== 'failed') return ''
    return summarizeRunError(r.error ?? '', 90)
  }

  // ===== 删除运行 / 批次：域逻辑拆至 use-run-batch-deletion，同名解构保持装配面不变 =====
  const { runDeletable, deleteRunRow, deleteBatchRow } = useRunBatchDeletion({
    seriesRef,
    coreErr,
    loadCore,
  })

  return {
    route,
    router,
    projectId,
    TABS,
    initTab,
    activeTab,
    switchTab,
    project,
    runs,
    batches,
    assets,
    pubs,
    pubSummary,
    coreLoading,
    assetLoading,
    assetTotal,
    pubLoading,
    coreErr,
    assetErr,
    pubErr,
    loadCore,
    loadAssets,
    loadPubs,
    loadRunCosts,
    runCosts,
    loadProjectCost,
    projectCost,
    projectCostErr,
    finalVideo,
    RUN_FILTERS,
    RUN_LIMIT,
    BATCH_LIMIT,
    PAGE_SIZE,
    initFilter,
    runFilter,
    rowPage,
    runMatch,
    runningCount,
    waitingRuns,
    assetCount,
    gotoRuns,
    cntOf,
    childrenByBatch,
    batchIdSet,
    standaloneRuns,
    topRows,
    rowPageCount,
    visibleChildren,
    expanded,
    toggleBatch,
    pagedRows,
    expandedChains,
    isChainHead,
    chainHistory,
    toggleChain,
    ASSET_LIMIT,
    purposeFilter,
    purposes,
    tagFilter,
    allTags,
    tagSelectMode,
    checkedIds,
    bulkTagInput,
    bulkBusy,
    onToggleCheck,
    toggleTagSelect,
    applyBulkTag,
    filteredAssets,
    favOnly,
    assetNotice,
    assetBusy,
    onFavorite,
    onAssetChanged,
    onAssetRemoved,
    doCleanupVersions,
    onAssetAppended,
    doEmptyTrash,
    showTrash,
    trashLoading,
    trashItems,
    trashActing,
    openTrash,
    loadTrash,
    restoreTrashed,
    purgeTrashed,
    showAddAsset,
    addAssetTab,
    uploadPurpose,
    uploadFilesSel,
    uploading,
    uploadErr,
    onUploadChange,
    doUpload,
    fetchUrl,
    fetching,
    fetchErr,
    doFetchSource,
    showRunForm,
    showBatch,
    seriesRef,
    startEpisodeNumber,
    runFormTplKey,
    runFormPrefill,
    onStartEpisode,
    onOneLinerSeed,
    closeRunForm,
    onRunCreated,
    onBatchCreated,
    showPublish,
    editingPub,
    assetNameOf,
    openPublish,
    removePub,
    onPubSaved,
    showEdit,
    tplMetas,
    showDanger,
    loadTplMetas,
    tplName,
    defaultTplKey,
    onEdited,
    onDeleted,
    errOf,
    runDeletable,
    deleteRunRow,
    deleteBatchRow,
  }
}

export type ProjectDetailApi = ReturnType<typeof useProjectDetailPage>
