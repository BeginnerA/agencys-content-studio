import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  assetsLibraryApi,
  creationApi,
  projectApi,
  stylePresetApi,
} from '../../lib/api'
import type {
  AssetLibraryCategoryKey,
  AssetLibraryExportResult,
  AssetLibraryItem,
  AssetLibraryResult,
  CanvasDoc,
  CanvasListItem,
  ProjectDetail,
  ProjectEpisodeRow,
  StylePresetItem,
} from '../../lib/types'
import { isProjectAspect } from '../../lib/aspect'

const CATEGORY_KEYS: AssetLibraryCategoryKey[] = [
  'character',
  'scene',
  'prop',
  'text',
  'image',
  'video',
  'audio',
]

const KIND_LABELS: Array<[string, string]> = [
  ['asset', '资产'],
  ['gen', '生成'],
  ['text', '文本'],
  ['entity', '实体'],
  ['variant', '形象'],
  ['run', '运行'],
]

function posInt(raw: unknown): number | null {
  if (typeof raw !== 'string' || raw === '') return null
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 ? n : null
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** 与后端 stylePresetIdsOf 同构：数组优先、回退旧单值键，仅保留正整数并去重保序 */
export function presetIdsOfSettings(
  settings: Record<string, unknown>,
): number[] {
  const raw: unknown[] = Array.isArray(settings['style_preset_ids'])
    ? settings['style_preset_ids']
    : settings['style_preset_id'] !== undefined
      ? [settings['style_preset_id']]
      : []
  const out: number[] = []
  for (const x of raw) {
    const n = Number(x)
    if (Number.isInteger(n) && n > 0 && !out.includes(n)) out.push(n)
  }
  return out
}

export function keyOfItem(it: Pick<AssetLibraryItem, 'kind' | 'id'>): string {
  return `${it.kind}:${it.id}`
}

export function useAssetLibrary() {
  const route = useRoute()
  const router = useRouter()

  const projectId = computed(() => {
    const raw = route.params.id
    const n = Number(Array.isArray(raw) ? raw[0] : raw)
    return Number.isInteger(n) && n > 0 ? n : 0
  })

  const category = computed(() => {
    const raw = route.query['category']
    return typeof raw === 'string' && (CATEGORY_KEYS as string[]).includes(raw)
      ? (raw as AssetLibraryCategoryKey)
      : null
  })
  const episode = computed(() => posInt(route.query['episode']))
  const q = computed(() =>
    typeof route.query['q'] === 'string' ? route.query['q'] : '',
  )
  const page = computed(() => posInt(route.query['page']) ?? 1)
  const canvasParam = computed(() => posInt(route.query['canvas']))

  // 连续改筛选时 route.query 尚未随上一条 replace 更新，用挂起查询承接上一次写入
  let pendingQuery: Record<string, string> | null = null

  function setQuery(
    patch: Record<string, string | number | null | undefined>,
  ): void {
    const next: Record<string, string> = {}
    for (const [k, v] of Object.entries(pendingQuery ?? route.query)) {
      if (typeof v === 'string' && v !== '') next[k] = v
    }
    for (const [k, v] of Object.entries(patch)) {
      if (v == null || v === '') delete next[k]
      else next[k] = String(v)
    }
    pendingQuery = next
    void router.replace({ path: route.path, query: next }).finally(() => {
      if (pendingQuery === next) pendingQuery = null
    })
  }

  // ---- 资产库列表（URL 查询是筛选真源） ----
  const result = ref<AssetLibraryResult | null>(null)
  const loading = ref(false)
  const listErr = ref('')
  let libSeq = 0

  // ---- 项目钉住配置与元信息 ----
  const project = ref<ProjectDetail | null>(null)
  const projectErr = ref('')
  const presets = ref<StylePresetItem[]>([])
  const presetsErr = ref('')
  const projectEpisodes = ref<ProjectEpisodeRow[]>([])
  const episodesErr = ref('')
  const canvases = ref<CanvasListItem[]>([])
  const canvasDoc = ref<CanvasDoc | null>(null)
  const canvasLoading = ref(false)
  const canvasErr = ref('')

  const notice = ref('')
  const pinErr = ref('')
  const aspectSaving = ref(false)
  const aspectDraft = ref('')
  const presetSaving = ref(false)
  const presetErr = ref('')
  const showPresetModal = ref(false)
  const showAssign = ref(false)

  const exporting = ref(false)
  const exportErr = ref('')
  const exportResult = ref<AssetLibraryExportResult | null>(null)

  const brokenThumbs = ref<Set<string>>(new Set())

  function settingsOf(): Record<string, unknown> {
    const s = project.value?.settings
    return s && typeof s === 'object' && !Array.isArray(s) ? s : {}
  }

  const pinnedPresetIds = computed(() => presetIdsOfSettings(settingsOf()))

  const pinnedAspect = computed(() => {
    const video = settingsOf()['video']
    if (!video || typeof video !== 'object' || Array.isArray(video)) return ''
    const raw = (video as Record<string, unknown>)['aspect_ratio']
    return isProjectAspect(raw) ? raw : ''
  })

  watch(
    pinnedAspect,
    (v) => {
      aspectDraft.value = v
    },
    { immediate: true },
  )

  const pinnedPresetNames = computed(() =>
    pinnedPresetIds.value.map((id) => {
      const p = presets.value.find((s) => s.id === id)
      return p ? p.name : `预设#${id}`
    }),
  )

  async function refreshProject(): Promise<void> {
    const r = await projectApi.detail(projectId.value)
    project.value = r.project
  }

  async function loadProject(): Promise<void> {
    if (!projectId.value) return
    projectErr.value = ''
    try {
      await refreshProject()
    } catch (e) {
      projectErr.value = errMsg(e)
    }
  }

  async function loadPresets(): Promise<void> {
    if (!projectId.value) return
    presetsErr.value = ''
    try {
      presets.value = (await stylePresetApi.list()).items
    } catch (e) {
      presetsErr.value = errMsg(e)
    }
  }

  async function loadEpisodes(): Promise<void> {
    if (!projectId.value) return
    episodesErr.value = ''
    try {
      projectEpisodes.value = (
        await assetsLibraryApi.episodes(projectId.value)
      ).episodes
    } catch (e) {
      projectEpisodes.value = []
      episodesErr.value = errMsg(e)
    }
  }

  // ---- 画布列表与节点统计 ----
  const selectedCanvasId = computed(() => {
    if (
      canvasParam.value != null &&
      canvases.value.some((c) => c.id === canvasParam.value)
    )
      return canvasParam.value
    return canvases.value[0]?.id ?? null
  })

  const selectedCanvas = computed(
    () => canvases.value.find((c) => c.id === selectedCanvasId.value) ?? null,
  )

  let docSeq = 0

  async function loadCanvasDoc(): Promise<void> {
    const seq = ++docSeq
    const id = selectedCanvasId.value
    if (id == null) {
      canvasDoc.value = null
      canvasLoading.value = false
      return
    }
    canvasLoading.value = true
    canvasErr.value = ''
    try {
      const doc = await creationApi.doc(id)
      if (seq !== docSeq) return
      canvasDoc.value = doc
    } catch (e) {
      if (seq !== docSeq) return
      canvasDoc.value = null
      canvasErr.value = errMsg(e)
    } finally {
      if (seq === docSeq) canvasLoading.value = false
    }
  }

  watch(selectedCanvasId, () => {
    void loadCanvasDoc()
  })

  async function loadCanvases(): Promise<void> {
    if (!projectId.value) return
    canvasErr.value = ''
    canvasDoc.value = null
    try {
      canvases.value = (await creationApi.list(projectId.value)).items
    } catch (e) {
      canvases.value = []
      canvasErr.value = errMsg(e)
    }
  }

  const nodeTotal = computed(() => canvasDoc.value?.stats?.total ?? 0)
  const canvasKindStats = computed(() =>
    KIND_LABELS.map(([key, label]) => ({
      key,
      label,
      count: canvasDoc.value?.stats?.byKind?.[key] ?? 0,
    })).filter((x) => x.count > 0),
  )

  function setCanvas(id: number): void {
    setQuery({ canvas: id })
  }

  // ---- 列表加载与筛选 ----
  function markBrokenThumb(key: string): void {
    const next = new Set(brokenThumbs.value)
    next.add(key)
    brokenThumbs.value = next
  }

  const selectedKeys = ref<Set<string>>(new Set())

  function pruneSelection(): void {
    const visible = new Set((result.value?.items ?? []).map(keyOfItem))
    const next = new Set([...selectedKeys.value].filter((k) => visible.has(k)))
    selectedKeys.value = next
  }

  const selectedItems = computed(() =>
    (result.value?.items ?? []).filter((it) =>
      selectedKeys.value.has(keyOfItem(it)),
    ),
  )

  const allSelected = computed(
    () =>
      (result.value?.items.length ?? 0) > 0 &&
      (result.value?.items ?? []).every((it) =>
        selectedKeys.value.has(keyOfItem(it)),
      ),
  )

  function toggleItem(key: string): void {
    const next = new Set(selectedKeys.value)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    selectedKeys.value = next
  }

  function toggleAllPage(): void {
    const items = result.value?.items ?? []
    selectedKeys.value = allSelected.value
      ? new Set()
      : new Set(items.map(keyOfItem))
  }

  function clearSelection(): void {
    selectedKeys.value = new Set()
  }

  async function loadLibrary(): Promise<void> {
    if (!projectId.value) return
    const seq = ++libSeq
    loading.value = true
    listErr.value = ''
    try {
      const r = await assetsLibraryApi.get(projectId.value, {
        category: category.value,
        episode: episode.value,
        q: q.value || null,
        page: page.value,
      })
      if (seq !== libSeq) return
      result.value = r
      pruneSelection()
    } catch (e) {
      if (seq !== libSeq) return
      listErr.value = errMsg(e)
    } finally {
      if (seq === libSeq) loading.value = false
    }
  }

  const allCount = computed(() =>
    (result.value?.categories ?? []).reduce((sum, c) => sum + c.count, 0),
  )
  const totalPages = computed(() => {
    const r = result.value
    if (!r) return 1
    return Math.max(1, Math.ceil(r.total / Math.max(1, r.pageSize)))
  })

  function setCategory(key: AssetLibraryCategoryKey | ''): void {
    setQuery({ category: key || null, page: null })
  }

  function setEpisode(episodeId: number | null): void {
    setQuery({ episode: episodeId, page: null })
  }

  function setPage(p: number): void {
    setQuery({ page: p > 1 ? p : null })
  }

  // ---- 搜索输入（防抖提交到 URL 查询） ----
  const qInput = ref(q.value)
  let qTimer: ReturnType<typeof setTimeout> | null = null

  watch(q, (v) => {
    if (v !== qInput.value) qInput.value = v
  })

  function submitQ(): void {
    if (qTimer) {
      clearTimeout(qTimer)
      qTimer = null
    }
    const v = qInput.value.trim()
    if (v === q.value) return
    setQuery({ q: v || null, page: null })
  }

  function onQInput(): void {
    if (qTimer) clearTimeout(qTimer)
    qTimer = setTimeout(submitQ, 300)
  }

  function clearQ(): void {
    qInput.value = ''
    submitQ()
  }

  function resetFilters(): void {
    qInput.value = ''
    setQuery({ category: null, episode: null, q: null, page: null })
  }

  // ---- 风格预设钉住（整段替换 settings，video 对象展开保留其余键） ----
  function openPresetModal(): void {
    presetErr.value = ''
    showPresetModal.value = true
  }

  function closePresetModal(): void {
    if (presetSaving.value) return
    showPresetModal.value = false
  }

  function openAssignModal(): void {
    if (selectedItems.value.length === 0) return
    showAssign.value = true
  }

  function closeAssignModal(): void {
    showAssign.value = false
  }

  async function savePresets(ids: number[]): Promise<void> {
    if (presetSaving.value) return
    presetSaving.value = true
    presetErr.value = ''
    try {
      await projectApi.update(projectId.value, {
        settings: {
          ...settingsOf(),
          style_preset_ids: ids.length > 0 ? ids : null,
          style_preset_id: null,
        },
      })
      await refreshProject()
      showPresetModal.value = false
      notice.value = ids.length
        ? `已钉住 ${ids.length} 个风格预设`
        : '已清除风格预设钉住'
    } catch (e) {
      presetErr.value = errMsg(e)
    } finally {
      presetSaving.value = false
    }
  }

  async function saveAspect(next: string): Promise<void> {
    if (!project.value || aspectSaving.value) return
    aspectSaving.value = true
    pinErr.value = ''
    try {
      const settings = settingsOf()
      const prevVideo = settings['video']
      const video =
        prevVideo && typeof prevVideo === 'object' && !Array.isArray(prevVideo)
          ? { ...(prevVideo as Record<string, unknown>) }
          : {}
      video['aspect_ratio'] = next || null
      await projectApi.update(projectId.value, {
        settings: { ...settings, video },
      })
      await refreshProject()
      aspectDraft.value = pinnedAspect.value
      notice.value = next
        ? `全局比例已设为 ${next}`
        : '全局比例已清空（节点可各自指定画幅）'
    } catch (e) {
      pinErr.value = errMsg(e)
      aspectDraft.value = pinnedAspect.value
    } finally {
      aspectSaving.value = false
    }
  }

  function pickAspect(next: string): void {
    aspectDraft.value = next
    void saveAspect(next)
  }

  // ---- 批量导出与按集归类 ----
  async function runExport(): Promise<void> {
    if (exporting.value || selectedItems.value.length === 0) return
    exporting.value = true
    exportErr.value = ''
    try {
      const r = await assetsLibraryApi.export(
        projectId.value,
        selectedItems.value.map((it) => ({ kind: it.kind, id: it.id })),
      )
      exportResult.value = r
      notice.value = `批量导出完成：打包 ${r.stats.packed} 项，跳过 ${r.stats.skipped} 项`
    } catch (e) {
      exportErr.value = errMsg(e)
    } finally {
      exporting.value = false
    }
  }

  function onAssignDone(summary: string): void {
    notice.value = summary
    void loadLibrary()
    void loadEpisodes()
  }

  // 画布视图入口（同一读模型）：项目 + 当前画布 + 当前集筛选
  const canvasLink = computed(() => {
    const query: Record<string, string> = { project: String(projectId.value) }
    if (selectedCanvasId.value != null)
      query['canvas'] = String(selectedCanvasId.value)
    if (episode.value != null) query['episode'] = String(episode.value)
    return { path: '/creation', query }
  })

  watch(
    [projectId, category, episode, q, page],
    () => {
      selectedKeys.value = new Set()
      void loadLibrary()
    },
    { immediate: true },
  )

  watch(
    projectId,
    (pid) => {
      if (pid <= 0) return
      void loadProject()
      void loadPresets()
      void loadEpisodes()
      void loadCanvases()
    },
    { immediate: true },
  )

  return {
    projectId,
    category,
    episode,
    q,
    page,
    result,
    loading,
    listErr,
    allCount,
    totalPages,
    project,
    projectErr,
    presets,
    presetsErr,
    projectEpisodes,
    episodesErr,
    canvases,
    selectedCanvasId,
    selectedCanvas,
    canvasDoc,
    canvasLoading,
    canvasErr,
    nodeTotal,
    canvasKindStats,
    pinnedPresetIds,
    pinnedPresetNames,
    aspectDraft,
    aspectSaving,
    pinErr,
    presetSaving,
    presetErr,
    showPresetModal,
    showAssign,
    notice,
    exporting,
    exportErr,
    exportResult,
    brokenThumbs,
    selectedKeys,
    selectedItems,
    allSelected,
    qInput,
    canvasLink,
    setQuery,
    setCategory,
    setEpisode,
    setPage,
    setCanvas,
    loadLibrary,
    loadProject,
    loadPresets,
    loadEpisodes,
    loadCanvases,
    loadCanvasDoc,
    toggleItem,
    toggleAllPage,
    clearSelection,
    markBrokenThumb,
    submitQ,
    onQInput,
    clearQ,
    resetFilters,
    openPresetModal,
    closePresetModal,
    openAssignModal,
    closeAssignModal,
    savePresets,
    saveAspect,
    pickAspect,
    runExport,
    onAssignDone,
  }
}
