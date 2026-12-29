import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { projectApi } from '../../lib/api'
import type { ProjectDetail } from '../../lib/types'

export type LibraryView = 'list' | 'canvas'

function posInt(raw: unknown): number | null {
  if (typeof raw !== 'string' || raw === '') return null
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 ? n : null
}

/**
 * 制作资产库页壳（/projects/:id/library）的共享上下文：
 * 项目取路由参数、当前视图取 ?view=（缺省列表视图）、剧集取 ?episode=；
 * 列表与画布共享这一份 project 与 query——切换视图只改 view 键，其余筛选原样保留。
 */
export function useLibraryShell() {
  const route = useRoute()

  const projectId = computed(() => {
    const raw = route.params['id']
    const n = Number(Array.isArray(raw) ? raw[0] : raw)
    return Number.isInteger(n) && n > 0 ? n : 0
  })
  const episode = computed(() => posInt(route.query['episode']))
  const view = computed<LibraryView>(() =>
    route.query['view'] === 'canvas' ? 'canvas' : 'list',
  )

  const project = ref<ProjectDetail | null>(null)
  const projectErr = ref('')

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
      projectErr.value = e instanceof Error ? e.message : String(e)
    }
  }

  watch(
    projectId,
    (pid) => {
      if (pid > 0) void loadProject()
    },
    { immediate: true },
  )

  /** 切视图：只改 view 键，其余查询（分类 / 搜索 / 页码 / 当前画布 / 剧集）原样带过去 */
  function viewLink(target: LibraryView) {
    const query: Record<string, string> = {}
    for (const [k, v] of Object.entries(route.query)) {
      if (typeof v === 'string' && v !== '') query[k] = v
    }
    if (target === 'canvas') query['view'] = 'canvas'
    else delete query['view']
    return { path: route.path, query }
  }

  return {
    route,
    projectId,
    episode,
    view,
    project,
    projectErr,
    loadProject,
    refreshProject,
    viewLink,
  }
}

export type LibraryShell = ReturnType<typeof useLibraryShell>
