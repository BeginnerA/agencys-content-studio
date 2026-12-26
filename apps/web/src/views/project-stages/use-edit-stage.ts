/**
 * 剪辑阶段页数据装配：项目 / 集 → 定位带合成步骤的 run → 镜头序列、合成配置、成片与导出能力
 * —— run 定位优先 episodes.latestRunId；最新运行不含合成步骤（ffmpeg_merge）时回退本集其它可用 run
 * —— 镜头序列复用 shotApi.board 读模型；合成配置 / BGM / SFX 仅在 run 收敛（completed / failed）后可读
 * —— 异步加载全部带序号守卫；运行中每 4 秒轮询，收敛后补拉配置与成片产物
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { composeApi, exportApi, runApi, shotApi } from '../../lib/api'
import type {
  EditExchangeFormat,
  EditExchangeFormatsResult,
} from '../../lib/api'
import { confirmDialog } from '../../lib/confirm'
import {
  EDIT_EX_FORMATS,
  createEditExchangeDownload,
  probeEditExchangeFormats,
} from '../../lib/edit-exchange'
import { asTransition } from '../../components/shot/board/internals'
import type {
  Asset,
  ComposeConfig,
  ComposeSfxItem,
  ComposeTransition,
  RunAssetLite,
  RunDetail,
  RunStep,
  ShotBoardCompose,
  ShotBoardData,
} from '../../lib/types'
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

function hasComposeStep(steps: RunStep[]): boolean {
  return steps.some((s) => s.actionKey === 'ffmpeg_merge')
}

function isStoryboardShot(raw: Record<string, unknown>): boolean {
  return STORYBOARD_FIELDS.some((k) => k in raw)
}

function hasStoryboardShots(board: ShotBoardData): boolean {
  return board.shots.some((sh) => isStoryboardShot(sh.raw))
}

export function useEditStage(deps: {
  projectId: StageData['projectId']
  selectedEpisode: StageData['selectedEpisode']
}) {
  const runDetail = ref<RunDetail | null>(null)
  const runSource = ref<'latest' | 'fallback' | null>(null)
  const runLoading = ref(false)
  const runErr = ref('')

  const board = ref<ShotBoardData | null>(null)
  const boardLoading = ref(false)
  const boardErr = ref('')

  const config = ref<ComposeConfig | null>(null)
  const easyChain = ref(false)
  const bgm = ref<Asset | null>(null)
  const sfxItems = ref<ComposeSfxItem[]>([])
  const configLoading = ref(false)
  const configErr = ref('')

  const runAssets = ref<RunAssetLite[]>([])
  const assetsErr = ref('')
  const editExFormats = ref<EditExchangeFormatsResult | null>(null)
  const editExBusy = ref(false)

  const notice = ref('')
  const actionErr = ref('')
  const savingCfg = ref(false)
  const recomposing = ref(false)
  const sfxShotId = ref<string | null>(null)

  let loadSeq = 0
  let pollTimer: number | undefined

  const runId = computed(() => runDetail.value?.run.id ?? null)
  const active = computed(() => {
    const st = runDetail.value?.run.status
    return st === 'running' || st === 'queued'
  })
  const editable = computed(() => {
    const st = runDetail.value?.run.status
    return st === 'completed' || st === 'failed'
  })
  const composeStep = computed(
    () =>
      runDetail.value?.steps.find((s) => s.actionKey === 'ffmpeg_merge') ??
      null,
  )
  const finalVideos = computed(() => {
    const vids = runAssets.value.filter(
      (a) => a.purpose === 'final_video' || a.purpose === 'final_video_derived',
    )
    return [...vids].sort(
      (a, b) =>
        Number(b.purpose === 'final_video') -
          Number(a.purpose === 'final_video') || b.createdAt - a.createdAt,
    )
  })
  const subtitleAssets = computed(() =>
    runAssets.value.filter((a) => a.purpose === 'subtitle'),
  )
  const hasFinalVideo = computed(() => finalVideos.value.length > 0)
  const composeInfo = computed<ShotBoardCompose | null>(() => {
    if (board.value?.compose) return board.value.compose
    const step = composeStep.value
    if (!step) return null
    const primary = finalVideos.value[0] ?? null
    return {
      stepKey: step.stepKey,
      composedAt: primary?.createdAt ?? null,
      stale: null,
    }
  })
  const composeStepKey = computed(
    () => composeInfo.value?.stepKey ?? composeStep.value?.stepKey ?? null,
  )
  const canEditConfig = computed(() => editable.value && config.value !== null)
  const shots = computed(() => board.value?.shots ?? [])
  const sfxMap = computed<Record<string, Asset>>(() => {
    const m: Record<string, Asset> = {}
    for (const it of sfxItems.value) m[it.shotId] = it.asset
    return m
  })
  const transition = computed(() => asTransition(config.value?.transition))
  const transitionDuration = computed(() => {
    const d = config.value?.transition_duration
    return typeof d === 'number' ? d : 0.5
  })

  function stopPoll(): void {
    if (pollTimer !== undefined) {
      window.clearInterval(pollTimer)
      pollTimer = undefined
    }
  }

  function resetRunState(): void {
    stopPoll()
    runDetail.value = null
    runSource.value = null
    runErr.value = ''
    board.value = null
    boardErr.value = ''
    boardLoading.value = false
    config.value = null
    easyChain.value = false
    bgm.value = null
    sfxItems.value = []
    configErr.value = ''
    configLoading.value = false
    runAssets.value = []
    assetsErr.value = ''
    editExFormats.value = null
    editExBusy.value = false
    notice.value = ''
    actionErr.value = ''
    savingCfg.value = false
    recomposing.value = false
    sfxShotId.value = null
  }

  function signature(steps: RunStep[]): string {
    return steps.map((s) => `${s.stepKey}:${s.status}`).join('|')
  }

  async function tryRun(id: number): Promise<RunDetail | null> {
    try {
      const detail = await runApi.detail(id)
      return hasComposeStep(detail.steps) ? detail : null
    } catch {
      return null
    }
  }

  async function probeBoard(
    rid: number,
    steps: RunStep[],
    seq: number,
  ): Promise<ShotBoardData | null> {
    if (!steps.length) return null
    const results = await Promise.all(
      steps.map(async (s) => {
        try {
          return await shotApi.board(rid, s.stepKey)
        } catch (e) {
          if (seq === loadSeq) boardErr.value = errMsg(e)
          return null
        }
      }),
    )
    if (seq !== loadSeq) return null
    const like = results.filter(
      (b): b is ShotBoardData => !!b && hasStoryboardShots(b),
    )
    if (like.length) return like[like.length - 1]!
    for (let i = results.length - 1; i >= 0; i -= 1) {
      const b = results[i]
      if (b) return b
    }
    return null
  }

  async function loadExtras(detail: RunDetail, seq: number): Promise<void> {
    const rid = detail.run.id
    const canRead =
      detail.run.status === 'completed' || detail.run.status === 'failed'
    boardLoading.value = true
    configLoading.value = true
    boardErr.value = ''
    configErr.value = ''
    assetsErr.value = ''
    try {
      const wb = workbenchSteps(detail.steps)
      const boardP = probeBoard(rid, wb, seq)
      const assetsP = exportApi
        .runAssets(rid)
        .then((r) => r.items)
        .catch((e) => {
          if (seq === loadSeq) assetsErr.value = errMsg(e)
          return null
        })
      const exP = probeEditExchangeFormats(rid)
      const cfgP = canRead
        ? Promise.all([
            composeApi.getConfig(rid),
            composeApi.getBgm(rid),
            composeApi.listSfx(rid),
          ])
            .then(([c, b, s]) => ({ c, b, s }))
            .catch((e) => {
              if (seq === loadSeq) configErr.value = errMsg(e)
              return null
            })
        : Promise.resolve(null)
      const [b, assets, ex, cfg] = await Promise.all([
        boardP,
        assetsP,
        exP,
        cfgP,
      ])
      if (seq !== loadSeq) return
      board.value = b
      if (assets) runAssets.value = assets
      editExFormats.value = ex
      if (cfg) {
        config.value = cfg.c.config
        easyChain.value = cfg.c.easyChain === true
        bgm.value = cfg.b.bgm
        sfxItems.value = cfg.s.items
      } else if (!canRead) {
        config.value = null
        easyChain.value = false
        bgm.value = null
        sfxItems.value = []
      }
    } finally {
      if (seq === loadSeq) {
        boardLoading.value = false
        configLoading.value = false
      }
    }
  }

  async function loadForEpisode(): Promise<void> {
    const pid = deps.projectId.value
    const ep = deps.selectedEpisode.value
    const seq = ++loadSeq
    resetRunState()
    if (pid <= 0 || !ep) return
    runLoading.value = true
    try {
      let picked: { detail: RunDetail; source: 'latest' | 'fallback' } | null =
        null
      const tried = new Set<number>()
      if (ep.latestRunId != null) {
        tried.add(ep.latestRunId)
        const latest = await tryRun(ep.latestRunId)
        if (seq !== loadSeq) return
        if (latest) picked = { detail: latest, source: 'latest' }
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
            picked = { detail: hit, source: 'fallback' }
            break
          }
        }
      }
      if (seq !== loadSeq) return
      if (!picked) {
        runErr.value = '该集还没有可用的剪辑运行（需包含合成步骤）'
        return
      }
      runDetail.value = picked.detail
      runSource.value = picked.source
      await loadExtras(picked.detail, seq)
      if (seq !== loadSeq) return
      if (active.value) startPoll()
    } catch (e) {
      if (seq !== loadSeq) return
      runErr.value = errMsg(e)
    } finally {
      if (seq === loadSeq) runLoading.value = false
    }
  }

  async function pollActive(): Promise<void> {
    const detail = runDetail.value
    if (!detail) return
    const seq = loadSeq
    try {
      const next = await runApi.detail(detail.run.id)
      if (seq !== loadSeq) return
      if (
        next.run.status === detail.run.status &&
        signature(next.steps) === signature(detail.steps)
      ) {
        return
      }
      runDetail.value = next
      if (!active.value) stopPoll()
      await loadExtras(next, seq)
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

  async function refreshConfig(): Promise<void> {
    const detail = runDetail.value
    if (!detail || !editable.value) return
    const rid = detail.run.id
    const seq = loadSeq
    configLoading.value = true
    configErr.value = ''
    try {
      const [c, b, s] = await Promise.all([
        composeApi.getConfig(rid),
        composeApi.getBgm(rid),
        composeApi.listSfx(rid),
      ])
      if (seq !== loadSeq) return
      config.value = c.config
      easyChain.value = c.easyChain === true
      bgm.value = b.bgm
      sfxItems.value = s.items
    } catch (e) {
      if (seq !== loadSeq) return
      configErr.value = errMsg(e)
    } finally {
      if (seq === loadSeq) configLoading.value = false
    }
  }

  async function refreshAssets(): Promise<void> {
    const rid = runId.value
    if (rid == null) return
    const seq = loadSeq
    const [assets, ex] = await Promise.all([
      exportApi
        .runAssets(rid)
        .then((r) => r.items)
        .catch((e) => {
          if (seq === loadSeq) assetsErr.value = errMsg(e)
          return null
        }),
      probeEditExchangeFormats(rid),
    ])
    if (seq !== loadSeq) return
    if (assets) runAssets.value = assets
    editExFormats.value = ex
  }

  async function saveTransition(
    nextTransition: ComposeTransition,
    duration: number,
  ): Promise<void> {
    const rid = runId.value
    if (rid == null || savingCfg.value) return
    const t = asTransition(nextTransition)
    const dur = Math.min(2, Math.max(0.1, Number(duration) || 0.5))
    savingCfg.value = true
    actionErr.value = ''
    notice.value = ''
    try {
      const r = await composeApi.updateConfig(rid, {
        transition: t,
        transition_duration: dur,
      })
      config.value = r.config
      notice.value = '转场设置已保存（重新合成后生效）'
    } catch (e) {
      actionErr.value = errMsg(e)
    } finally {
      savingCfg.value = false
    }
  }

  async function recompose(): Promise<void> {
    const rid = runId.value
    const key = composeStepKey.value
    if (rid == null || !key || recomposing.value) return
    if (easyChain.value) {
      actionErr.value =
        '所属运行来自已下线的轻松创作批准链，不再提供重新合成；历史产物可下载导出'
      return
    }
    const ok = await confirmDialog({
      title: '重新合成',
      message:
        '将重新执行合成（镜头选择 / 分镜 / 时长的最新值生效）；已成功的镜头步骤全部跳过。',
      confirmText: '重新合成',
    })
    if (!ok) return
    recomposing.value = true
    actionErr.value = ''
    notice.value = ''
    try {
      await shotApi.recompose(rid, key)
      await loadForEpisode()
      notice.value = '已重新入队合成（进度将在下方刷新）'
    } catch (e) {
      actionErr.value = errMsg(e)
    } finally {
      recomposing.value = false
    }
  }

  async function exportExchange(format: EditExchangeFormat): Promise<void> {
    const rid = runId.value
    if (rid == null || editExBusy.value) return
    editExBusy.value = true
    actionErr.value = ''
    notice.value = ''
    const meta = EDIT_EX_FORMATS.find((f) => f.key === format)
    try {
      await createEditExchangeDownload(rid, format)
      notice.value = `剪辑工程包（${meta?.label ?? format}）已生成并开始下载`
      await refreshAssets()
    } catch (e) {
      actionErr.value = errMsg(e)
    } finally {
      editExBusy.value = false
    }
  }

  function openSfx(shotId: string): void {
    if (!editable.value) return
    if (easyChain.value) {
      actionErr.value = '轻松创作不做逐镜音效；需要逐镜音效请用专业链模板制作'
      return
    }
    sfxShotId.value = shotId
  }

  function closeSfx(): void {
    sfxShotId.value = null
  }

  async function onSfxChanged(): Promise<void> {
    const rid = runId.value
    if (rid == null) return
    const seq = loadSeq
    actionErr.value = ''
    try {
      const s = await composeApi.listSfx(rid)
      if (seq !== loadSeq) return
      sfxItems.value = s.items
      notice.value = '镜头音效已更新（重新合成后生效）'
    } catch (e) {
      actionErr.value = errMsg(e)
    }
  }

  async function onSettingsChanged(): Promise<void> {
    notice.value = '合成设置已更新（重新合成后生效）'
    await Promise.all([refreshConfig(), refreshAssets()])
  }

  async function onAssetsChanged(): Promise<void> {
    await refreshAssets()
  }

  async function onReworkApplied(): Promise<void> {
    notice.value = '返修已应用（重新合成后生效）'
    await Promise.all([refreshAssets(), refreshConfig()])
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
    stopPoll()
  })

  return {
    runDetail,
    runId,
    runSource,
    runLoading,
    runErr,
    board,
    boardLoading,
    boardErr,
    config,
    easyChain,
    bgm,
    sfxItems,
    sfxMap,
    configLoading,
    configErr,
    runAssets,
    assetsErr,
    finalVideos,
    subtitleAssets,
    hasFinalVideo,
    editExFormats,
    editExBusy,
    notice,
    actionErr,
    savingCfg,
    recomposing,
    sfxShotId,
    active,
    editable,
    canEditConfig,
    composeStep,
    composeStepKey,
    composeInfo,
    shots,
    transition,
    transitionDuration,
    saveTransition,
    recompose,
    exportExchange,
    openSfx,
    closeSfx,
    onSfxChanged,
    onSettingsChanged,
    onAssetsChanged,
    onReworkApplied,
    refreshAssets,
    reload,
  }
}
