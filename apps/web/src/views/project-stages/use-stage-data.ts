import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { projectApi, seriesApi } from '../../lib/api'
import type {
  Episode,
  ProjectDetail,
  RunStatus,
  SeriesInfo,
} from '../../lib/types'
import { runStatus } from '../../lib/format'

function posInt(raw: unknown): number | null {
  if (typeof raw !== 'string' || raw === '') return null
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 ? n : null
}

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export function episodeStatus(e: Episode): { text: string; cls: string } {
  if (e.runStatus) return runStatus(e.runStatus as RunStatus)
  if (e.status === 'planning') return { text: '规划中', cls: 'running' }
  if (e.status === 'done') return { text: '已完成', cls: 'succeeded' }
  return { text: '未起作', cls: '' }
}

/** 项目域阶段页共用数据：项目基础信息、剧集列表与 URL 选集真源 */
export function useStageData() {
  const route = useRoute()
  const router = useRouter()

  const projectId = computed(() => {
    const raw = route.params.id
    const n = Number(Array.isArray(raw) ? raw[0] : raw)
    return Number.isInteger(n) && n > 0 ? n : 0
  })

  const project = ref<ProjectDetail | null>(null)
  const series = ref<SeriesInfo | null>(null)
  const episodes = ref<Episode[]>([])
  const loading = ref(false)
  const loaded = ref(false)
  const err = ref('')
  let loadSeq = 0

  async function load(silent = false): Promise<void> {
    const pid = projectId.value
    const seq = ++loadSeq
    if (!silent) loading.value = true
    err.value = ''
    if (pid <= 0) {
      project.value = null
      series.value = null
      episodes.value = []
      loading.value = false
      loaded.value = true
      return
    }
    try {
      const [p, s] = await Promise.all([
        projectApi.detail(pid),
        seriesApi.get(pid),
      ])
      if (seq !== loadSeq || projectId.value !== pid) return
      project.value = p.project
      series.value = s.series
      episodes.value = s.episodes
    } catch (e) {
      if (seq !== loadSeq || projectId.value !== pid) return
      err.value = errMsg(e)
    } finally {
      if (seq === loadSeq) {
        loading.value = false
        loaded.value = true
      }
    }
  }

  watch(
    projectId,
    () => {
      project.value = null
      series.value = null
      episodes.value = []
      loaded.value = false
      void load()
    },
    { immediate: true },
  )

  const episodeId = computed(() => posInt(route.query['episode']))
  const selectedEpisode = computed<Episode | null>(() => {
    const id = episodeId.value
    return id == null ? null : (episodes.value.find((e) => e.id === id) ?? null)
  })
  const missingEpisode = computed(
    () =>
      episodeId.value != null &&
      loaded.value &&
      !loading.value &&
      selectedEpisode.value == null,
  )

  function selectEpisode(id: number | null): void {
    const next: Record<string, string> = {}
    for (const [k, v] of Object.entries(route.query)) {
      if (typeof v === 'string' && v !== '') next[k] = v
    }
    if (id == null) delete next['episode']
    else next['episode'] = String(id)
    if (next['episode'] === route.query['episode']) return
    void router.replace({ path: route.path, query: next })
  }

  return {
    projectId,
    project,
    series,
    episodes,
    loading,
    loaded,
    err,
    load,
    episodeId,
    selectedEpisode,
    missingEpisode,
    selectEpisode,
  }
}

export type StageData = ReturnType<typeof useStageData>
