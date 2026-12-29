/**
 * 创作画布：CanvasTarget（目标态与 URL 同步）
 * 画布是制作资产库页（/projects/:id/library）的画布视图：项目取路由参数，
 * 画布 / 剧集取查询；写 URL 时保持 view=canvas 并保留其余查询（列表视图的筛选原样带过去）。
 */
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { creationApi, entityApi, projectApi } from '../../lib/api'
import { confirmDialog } from '../../lib/confirm'
import type {
  Asset,
  CanvasListItem,
  EntityItem,
  Project,
} from '../../lib/types'
import type { CanvasState } from './use-canvas-state'

type Dependencies = Pick<
  CanvasState,
  | 'projectId'
  | 'canvasId'
  | 'episode'
  | 'toast'
  | 'selectedIds'
  | 'selectedEdgeId'
  | 'doc'
  | 'history'
> & { loadDoc: (silent?: boolean) => Promise<void> }

export function useCanvasTarget(deps: Dependencies) {
  const {
    projectId,
    canvasId,
    episode,
    toast,
    selectedIds,
    selectedEdgeId,
    doc,
    history,
    loadDoc,
  } = deps

  const route = useRoute()
  const router = useRouter()

  // ===== 目录（项目 / 画布 / 素材面板）=====
  const projects = ref<Project[]>([])
  const canvases = ref<CanvasListItem[]>([])
  const listErr = ref('')
  const palette = ref<Asset[]>([])
  const paletteLoading = ref(false)
  const paletteErr = ref('')
  /** 素材面板 Tab（图片/视频/音频/实体；前三个沿用资产列表查询，实体走 /entities 合并三 kind） */
  const palKind = ref<'image' | 'video' | 'audio' | 'entity'>('image')
  /** 实体 Tab 数据（character+scene+prop 合并） */
  const palEntities = ref<EntityItem[]>([])
  const fileInput = ref<HTMLInputElement | null>(null)

  async function loadLists(): Promise<void> {
    try {
      const p = await projectApi.list()
      projects.value = p.items
      listErr.value = ''
    } catch (e) {
      listErr.value = e instanceof Error ? e.message : String(e)
    }
  }

  async function loadCanvases(): Promise<void> {
    const pid = projectId.value
    if (pid == null) {
      canvases.value = []
      return
    }
    try {
      const r = await creationApi.list(pid)
      if (projectId.value !== pid) return
      canvases.value = r.items
      const first = r.items[0]
      if (canvasId.value == null && first) goCanvas(first.id)
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e))
    }
  }

  async function loadPalette(): Promise<void> {
    const pid = projectId.value
    if (pid == null) {
      palette.value = []
      palEntities.value = []
      return
    }
    paletteLoading.value = true
    paletteErr.value = ''
    try {
      if (palKind.value === 'entity') {
        // 实体 Tab：项目域 + 全局（服务端 ?project_id= 视角），三 kind 合并展示
        const params = `&project_id=${pid}`
        const [c, s, p] = await Promise.all([
          entityApi.list('character', params),
          entityApi.list('scene', params),
          entityApi.list('prop', params),
        ])
        if (projectId.value !== pid) return
        palEntities.value = [...c.items, ...s.items, ...p.items]
        return
      }
      const r = await projectApi.assets(pid, `?limit=120&kind=${palKind.value}`)
      if (projectId.value !== pid) return
      palette.value = r.items
    } catch (e) {
      paletteErr.value = e instanceof Error ? e.message : String(e)
    } finally {
      paletteLoading.value = false
    }
  }
  watch(palKind, () => void loadPalette())

  // 连续写 URL 时 route.query 尚未随上一条 replace 更新，用挂起查询承接上一次写入
  let pendingQuery: Record<string, string> | null = null

  function patchQuery(
    patch: Record<string, string | number | null | undefined>,
  ): void {
    const pid = projectId.value
    if (pid == null) return
    const next: Record<string, string> = {}
    for (const [k, v] of Object.entries(pendingQuery ?? route.query)) {
      if (typeof v === 'string' && v !== '') next[k] = v
    }
    for (const [k, v] of Object.entries(patch)) {
      if (v == null || v === '') delete next[k]
      else next[k] = String(v)
    }
    next['view'] = 'canvas'
    pendingQuery = next
    void router
      .replace({ path: `/projects/${pid}/library`, query: next })
      .finally(() => {
        if (pendingQuery === next) pendingQuery = null
      })
  }

  function goProject(pid: number): void {
    void router.replace({
      path: `/projects/${pid}/library`,
      query: { view: 'canvas' },
    })
  }
  function goCanvas(cid: number | null, preserveEpisode = true): void {
    const patch: Record<string, string | number | null> = { canvas: cid }
    if (!preserveEpisode) patch['episode'] = null
    patchQuery(patch)
  }
  function setEpisode(ep: number | null): void {
    patchQuery({ episode: ep })
  }

  const projSel = computed({
    get: () => (projectId.value == null ? '' : String(projectId.value)),
    set: (v: string) => {
      const id = Number(v)
      if (Number.isFinite(id) && id > 0) goProject(id)
    },
  })
  const canvasSel = computed({
    get: () => (canvasId.value == null ? '' : String(canvasId.value)),
    set: (v: string) => {
      const id = Number(v)
      if (Number.isFinite(id) && id > 0) goCanvas(id)
    },
  })

  // ===== URL 同步 =====
  function syncFromQuery(): void {
    const rawId = route.params['id']
    const pidNum = Number(Array.isArray(rawId) ? rawId[0] : rawId)
    const p = Number.isInteger(pidNum) && pidNum > 0 ? pidNum : null
    const q = route.query
    const c =
      typeof q.canvas === 'string' && /^\d+$/.test(q.canvas)
        ? Number(q.canvas)
        : null
    const ep =
      typeof q.episode === 'string' &&
      /^\d+$/.test(q.episode) &&
      Number(q.episode) > 0
        ? Number(q.episode)
        : null
    const projChanged = p !== projectId.value
    const canvasChanged = c !== canvasId.value
    const episodeChanged = ep !== episode.value
    projectId.value = p
    canvasId.value = c
    episode.value = ep
    if (projChanged) {
      void loadCanvases()
      void loadPalette()
    }
    if (canvasChanged) {
      selectedIds.value = []
      selectedEdgeId.value = null
      doc.value = null
      history.clear() // 换画布：命令栈失效
      if (c != null) void loadDoc()
    } else if (episodeChanged && c != null) {
      void loadDoc()
    }
  }
  // ===== 画布管理（改名 / 新建 / 复制 / 删除）=====
  const renamingCanvas = ref(false)
  const canvasNameDraft = ref('')
  const canvasNameInput = ref<HTMLInputElement | null>(null)

  function startRenameCanvas(): void {
    if (!doc.value) return
    canvasNameDraft.value = doc.value.canvas.name
    renamingCanvas.value = true
    void nextTick(() => canvasNameInput.value?.select())
  }
  async function saveCanvasName(): Promise<void> {
    if (!renamingCanvas.value) return
    renamingCanvas.value = false
    const cid = canvasId.value
    const name = canvasNameDraft.value.trim()
    if (cid == null || !doc.value || !name || name === doc.value.canvas.name)
      return
    try {
      await creationApi.update(cid, { name })
      toast('画布已改名')
      void loadDoc(true)
      void loadCanvases()
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e))
    }
  }

  async function createCanvas(): Promise<void> {
    const pid = projectId.value
    if (pid == null) return
    try {
      const r = await creationApi.create(pid)
      await loadCanvases()
      goCanvas(r.canvas.id, false)
      toast('已新建画布')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e))
    }
  }

  async function duplicateCanvas(): Promise<void> {
    const cid = canvasId.value
    if (cid == null) return
    try {
      const r = await creationApi.duplicate(cid)
      await loadCanvases()
      goCanvas(r.canvas.id, false)
      toast('画布已复制')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e))
    }
  }

  async function removeCanvas(): Promise<void> {
    const cid = canvasId.value
    if (cid == null || !doc.value) return
    const ok = await confirmDialog({
      title: '移入回收站',
      message: `将画布「${doc.value.canvas.name}」移入回收站？在途任务将被取消；可稍后在「回收站」中恢复或彻底删除。`,
      confirmText: '移入回收站',
      danger: true,
    })
    if (!ok) return
    try {
      await creationApi.remove(cid)
      doc.value = null
      await loadCanvases()
      const next = canvases.value[0]
      goCanvas(next ? next.id : null, false)
      toast('画布已移入回收站')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e))
    }
  }

  return {
    route,
    router,
    projects,
    canvases,
    listErr,
    palette,
    paletteLoading,
    paletteErr,
    palKind,
    palEntities,
    fileInput,
    loadLists,
    loadCanvases,
    loadPalette,
    goProject,
    goCanvas,
    setEpisode,
    projSel,
    canvasSel,
    syncFromQuery,
    renamingCanvas,
    canvasNameDraft,
    canvasNameInput,
    startRenameCanvas,
    saveCanvasName,
    createCanvas,
    duplicateCanvas,
    removeCanvas,
  }
}

export type CanvasTarget = ReturnType<typeof useCanvasTarget>
