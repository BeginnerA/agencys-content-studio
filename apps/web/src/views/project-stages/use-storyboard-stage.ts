/**
 * 分镜阶段页数据装配：集 → 定位 run → 探测可编辑的分镜工作台步骤 → 读模型快照与编辑面板开关
 * —— run 定位优先 episodes.latestRunId；最新运行没有分镜工作台步骤时回退本集最新可用 run
 * —— 步骤探测复用 shotApi.board（与工作台同一读模型），以镜头字段形态区分分镜步与参考图步
 * —— 异步加载全部带序号守卫，切集/切项目清空旧状态；运行中每 4 秒轮询刷新进度
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { runApi, shotApi } from '../../lib/api'
import type { RunDetail, RunStep, ShotBoardData } from '../../lib/types'
import type { StageData } from './use-stage-data'
import { errMsg } from './use-stage-data'

const WORKBENCH_ACTIONS = new Set(['ai_image', 'ai_video'])
const STORYBOARD_FIELDS = [
  'duration_sec',
  'duration',
  'lines',
  'location',
  'scene',
  'action',
  'motion_prompt',
]

function workbenchSteps(steps: RunStep[]): RunStep[] {
  return steps.filter((s) => {
    if (!WORKBENCH_ACTIONS.has(s.actionKey)) return false
    const shots = s.input?.['shots']
    return Array.isArray(shots) && shots.length > 0
  })
}

function isStoryboardShot(raw: Record<string, unknown>): boolean {
  return STORYBOARD_FIELDS.some((k) => k in raw)
}

function hasStoryboardShots(board: ShotBoardData): boolean {
  return board.shots.some((sh) => isStoryboardShot(sh.raw))
}

export function useStoryboardStage(deps: {
  projectId: StageData['projectId']
  selectedEpisode: StageData['selectedEpisode']
}) {
  const runDetail = ref<RunDetail | null>(null)
  const runSource = ref<'latest' | 'fallback' | null>(null)
  const runLoading = ref(false)
  const runErr = ref('')
  const probes = ref<Record<string, ShotBoardData>>({})
  const stepErr = ref<Record<string, string>>({})
  const selectedStepKey = ref<string | null>(null)
  const notice = ref('')
  const editorOpen = ref(false)
  const editorKey = ref(0)
  const boardEpoch = ref(0)
  const boardLoading = ref(false)

  let loadSeq = 0
  let boardSeq = 0
  let pollTimer: number | undefined

  const candidateSteps = computed<RunStep[]>(() =>
    workbenchSteps(runDetail.value?.steps ?? []),
  )
  const selectedStep = computed<RunStep | null>(
    () =>
      candidateSteps.value.find((s) => s.stepKey === selectedStepKey.value) ??
      null,
  )
  const stepBoard = computed<ShotBoardData | null>(() => {
    const key = selectedStepKey.value
    return key ? (probes.value[key] ?? null) : null
  })
  const active = computed(() => {
    const st = runDetail.value?.run.status
    return st === 'running' || st === 'queued'
  })
  const canEditStoryboard = computed(
    () =>
      !!stepBoard.value &&
      stepBoard.value.repairable.ok &&
      !active.value &&
      !boardLoading.value,
  )
  const runId = computed(() => runDetail.value?.run.id ?? null)

  function stopPoll(): void {
    if (pollTimer !== undefined) {
      window.clearInterval(pollTimer)
      pollTimer = undefined
    }
  }

  function stepIsStoryboard(key: string): boolean {
    const b = probes.value[key]
    return !!b && hasStoryboardShots(b)
  }

  function resetState(): void {
    stopPoll()
    runDetail.value = null
    runSource.value = null
    runErr.value = ''
    probes.value = {}
    stepErr.value = {}
    selectedStepKey.value = null
    notice.value = ''
    editorOpen.value = false
    boardLoading.value = false
  }

  async function tryRun(
    id: number,
  ): Promise<{ detail: RunDetail; steps: RunStep[] } | null> {
    try {
      const detail = await runApi.detail(id)
      const steps = workbenchSteps(detail.steps)
      return steps.length ? { detail, steps } : null
    } catch {
      return null
    }
  }

  async function probeStep(
    runIdValue: number,
    key: string,
    seq: number,
  ): Promise<ShotBoardData | null> {
    try {
      const data = await shotApi.board(runIdValue, key)
      if (seq !== loadSeq) return null
      probes.value = { ...probes.value, [key]: data }
      return data
    } catch (e) {
      if (seq !== loadSeq) return null
      stepErr.value = { ...stepErr.value, [key]: errMsg(e) }
      return null
    }
  }

  async function probeRun(
    runIdValue: number,
    steps: RunStep[],
    seq: number,
    preferKey?: string | null,
  ): Promise<void> {
    probes.value = {}
    stepErr.value = {}
    boardLoading.value = true
    try {
      const results = await Promise.all(
        steps.map((s) => probeStep(runIdValue, s.stepKey, seq)),
      )
      if (seq !== loadSeq) return
      const preferred = preferKey
        ? steps.find((s) => s.stepKey === preferKey)
        : undefined
      const like = steps.filter((_, i) => {
        const b = results[i]
        return !!b && hasStoryboardShots(b)
      })
      const pick =
        preferred ?? like[like.length - 1] ?? steps[steps.length - 1] ?? null
      selectedStepKey.value = pick ? pick.stepKey : null
    } finally {
      if (seq === loadSeq) boardLoading.value = false
    }
  }

  async function loadForEpisode(): Promise<void> {
    const pid = deps.projectId.value
    const ep = deps.selectedEpisode.value
    const seq = ++loadSeq
    resetState()
    if (pid <= 0 || !ep) return
    runLoading.value = true
    try {
      let picked: {
        detail: RunDetail
        steps: RunStep[]
        source: 'latest' | 'fallback'
      } | null = null
      const tried = new Set<number>()
      if (ep.latestRunId != null) {
        tried.add(ep.latestRunId)
        const latest = await tryRun(ep.latestRunId)
        if (seq !== loadSeq) return
        if (latest) {
          picked = {
            detail: latest.detail,
            steps: latest.steps,
            source: 'latest',
          }
        }
      }
      if (!picked) {
        const list = await runApi.list(`?project_id=${pid}`)
        if (seq !== loadSeq) return
        for (const r of list.items) {
          if (tried.has(r.id)) continue
          const num = Number(r.input?.['episode_number'])
          if (!Number.isInteger(num) || num !== ep.number) continue
          tried.add(r.id)
          const hit = await tryRun(r.id)
          if (seq !== loadSeq) return
          if (hit) {
            picked = {
              detail: hit.detail,
              steps: hit.steps,
              source: 'fallback',
            }
            break
          }
        }
      }
      if (seq !== loadSeq) return
      if (!picked) {
        runErr.value = '该集还没有可用的分镜工作台运行'
        return
      }
      runDetail.value = picked.detail
      runSource.value = picked.source
      await probeRun(picked.detail.run.id, picked.steps, seq)
      if (seq !== loadSeq) return
      if (active.value) startPoll()
    } catch (e) {
      if (seq !== loadSeq) return
      runErr.value = errMsg(e)
    } finally {
      if (seq === loadSeq) runLoading.value = false
    }
  }

  async function refreshCurrentBoard(): Promise<void> {
    const detail = runDetail.value
    const key = selectedStepKey.value
    if (!detail || !key) return
    const seq = loadSeq
    const my = ++boardSeq
    boardLoading.value = true
    try {
      const data = await shotApi.board(detail.run.id, key)
      if (seq !== loadSeq || my !== boardSeq) return
      probes.value = { ...probes.value, [key]: data }
    } catch (e) {
      if (seq !== loadSeq || my !== boardSeq) return
      stepErr.value = { ...stepErr.value, [key]: errMsg(e) }
    } finally {
      if (my === boardSeq) boardLoading.value = false
    }
  }

  async function pollActive(): Promise<void> {
    const detail = runDetail.value
    if (!detail) return
    const seq = loadSeq
    try {
      const next = await runApi.detail(detail.run.id)
      if (seq !== loadSeq) return
      const sameShape =
        next.run.status === detail.run.status &&
        next.steps.map((s) => `${s.stepKey}:${s.status}`).join('|') ===
          detail.steps.map((s) => `${s.stepKey}:${s.status}`).join('|')
      if (sameShape) {
        await refreshCurrentBoard()
        return
      }
      const keep = selectedStepKey.value
      runDetail.value = next
      const steps = workbenchSteps(next.steps)
      if (!steps.length) {
        stopPoll()
        probes.value = {}
        selectedStepKey.value = null
        return
      }
      await probeRun(next.run.id, steps, seq, keep)
      if (seq !== loadSeq) return
      if (!active.value) stopPoll()
    } catch {
      // 轮询失败忽略，下个周期重试
    }
  }

  function startPoll(): void {
    stopPoll()
    if (!active.value) return
    pollTimer = window.setInterval(() => {
      void pollActive()
    }, 4000)
  }

  function selectStep(key: string): void {
    if (editorOpen.value) return
    if (!candidateSteps.value.some((s) => s.stepKey === key)) return
    if (selectedStepKey.value === key) return
    selectedStepKey.value = key
    notice.value = ''
    void refreshCurrentBoard()
  }

  function openEditor(): void {
    if (!canEditStoryboard.value) return
    const shots = stepBoard.value?.shots ?? []
    if (!shots.length) return
    editorKey.value += 1
    editorOpen.value = true
  }

  function closeEditor(): void {
    editorOpen.value = false
  }

  function onEditorSaved(): void {
    editorOpen.value = false
    notice.value = '分镜已保存（重新合成后生效）'
    boardEpoch.value += 1
    void refreshCurrentBoard()
  }

  function onBoardChanged(): void {
    void refreshCurrentBoard()
  }

  async function reload(): Promise<void> {
    await loadForEpisode()
  }

  watch(
    () =>
      [
        deps.projectId.value,
        deps.selectedEpisode.value?.id ?? null,
        deps.selectedEpisode.value?.latestRunId ?? null,
      ] as const,
    () => {
      void loadForEpisode()
    },
    { immediate: true },
  )

  onBeforeUnmount(() => {
    loadSeq += 1
    boardSeq += 1
    stopPoll()
  })

  return {
    runDetail,
    runId,
    runSource,
    runLoading,
    runErr,
    probes,
    stepErr,
    candidateSteps,
    selectedStep,
    selectedStepKey,
    stepBoard,
    active,
    canEditStoryboard,
    notice,
    editorOpen,
    editorKey,
    boardEpoch,
    boardLoading,
    stepIsStoryboard,
    selectStep,
    openEditor,
    closeEditor,
    onEditorSaved,
    onBoardChanged,
    refreshCurrentBoard,
    reload,
  }
}
