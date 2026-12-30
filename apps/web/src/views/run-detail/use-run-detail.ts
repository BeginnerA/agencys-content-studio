/** 运行详情核心：数据流 / 闸门 / 日志 / 防抖刷新 / socket 实时；loadBadges 等附加数据经 deps 延迟注入。 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  assetApi,
  runApi,
  seriesApi,
  shotApi,
  templateApi,
} from '../../lib/api'
import { confirmDialog, confirmRunResume } from '../../lib/confirm'
import {
  RUN_FOREIGN_MESSAGE,
  deleteWithOwnershipRetry,
} from '../../lib/delete-ownership'
import { useStudio } from '../../lib/socket'
import type { StudioEventMap } from '../../lib/socket'
import {
  cascadeRepairGate,
  stepRerunAllowed,
  type CascadeGateDecision,
  type RepairGateFacts,
} from '../../lib/step-repair-gates'
import type { Asset, RunDetail, RunStep, TemplateDetail } from '../../lib/types'

export function useRunDetail(deps: {
  loadBadges: () => Promise<void>
  loadExtras: (projectId: number) => Promise<void>
  refreshExtras: () => void
  loadTplMetas: () => Promise<void>
}) {
  const { loadBadges, loadExtras, refreshExtras, loadTplMetas } = deps

  const route = useRoute()
  const router = useRouter()
  const runId = Number(route.params.id)
  let resumeEpoch = 0
  watch(
    () => route.fullPath,
    () => {
      resumeEpoch++
    },
    { flush: 'sync' },
  )

  const detail = ref<RunDetail | null>(null)
  const tpl = ref<TemplateDetail | null>(null)
  const err = ref('')
  const busy = ref(false)
  // 该 run 对应的剧集 id（分镜快捷入口带 ?episode= 定位到分镜阶段页）
  const episodeId = ref<number | null>(null)
  let episodeKey = ''
  let episodeSeq = 0

  async function resolveEpisodeId(
    projectId: number,
    rawNumber: unknown,
  ): Promise<void> {
    const num = Number(rawNumber)
    const key = `${projectId}:${Number.isInteger(num) && num > 0 ? num : 0}`
    if (key === episodeKey) return
    episodeKey = key
    const my = ++episodeSeq
    if (!Number.isInteger(num) || num <= 0) {
      episodeId.value = null
      return
    }
    try {
      const res = await seriesApi.get(projectId)
      if (my !== episodeSeq) return
      const ep = res.episodes.find((e) => e.number === num)
      episodeId.value = ep ? ep.id : null
    } catch {
      if (my !== episodeSeq) return
      episodeKey = ''
      episodeId.value = null
    }
  }

  // 闸门状态
  const gateStep = ref<RunStep | null>(null)
  const gateMessage = ref('')
  const gateText = ref('')
  const gateTextName = ref('')
  /** 闸门镜头清单（仅出图步）：只列有可重跑任务的镜头，与服务端驳回校验同口径 */
  const gateShots = ref<{ id: string; thumb: string | null }[]>([])

  // 日志
  const showLog = ref(false)
  const logText = ref('')
  const autoScroll = ref(true)
  const logEl = ref<HTMLElement | null>(null)

  const run = computed(() => detail.value?.run ?? null)
  const steps = computed(() => detail.value?.steps ?? [])
  const canCancel = computed(() => {
    const s = run.value?.status
    return s === 'queued' || s === 'running' || s === 'waiting_input'
  })
  // 链身份只吃服务端事实：详情按链身份返回 resumeRetired（与画布 runActions 同真源），前端不复写链型判定。
  // 「有无创作会话」不能当链型——route 运行也可能挂着会话，退场链的历史运行也可能查不到会话。
  const creationSessionId = computed(
    () => detail.value?.creationSessionId ?? null,
  )
  const resumeRetired = computed(() => detail.value?.resumeRetired === true)
  const resumeLinkTitle = computed(() =>
    resumeRetired.value
      ? '批准链已下线，仅可查看历史产物'
      : '查看发起该运行的创作会话与历史产物',
  )
  const canResume = computed(() => {
    const s = run.value?.status
    return (
      (s === 'failed' ||
        s === 'cancelled' ||
        s === 'completed_awaiting_delivery') &&
      !resumeRetired.value
    )
  })
  // 删除仅限终态（与服务端守卫同口径）；queued/running/waiting_input 先取消
  const canDelete = computed(() => {
    const s = run.value?.status
    return (
      s === 'completed' ||
      s === 'completed_awaiting_delivery' ||
      s === 'failed' ||
      s === 'cancelled'
    )
  })
  // 轻松创作 run 且存在受理状态不明任务 → 节点级重试/级联入口收敛，引导回会话只读查看
  const resumeNeedsVerification = computed(
    () => detail.value?.resumeNeedsVerification === true,
  )
  const hasTasks = computed(() =>
    steps.value.some((s) => s.actionKey === 'ai_image'),
  )
  const active = computed(
    () => run.value?.status === 'running' || run.value?.status === 'queued',
  )

  // 当前闸门的免审按钮文案（模板 gate.skip_label）；模板不可达时隐藏
  const gateSkipLabel = computed(() => {
    const step = gateStep.value
    if (!step) return undefined
    const def = tpl.value?.steps.find((d) => d.key === step.stepKey)
    return def?.gate?.skip_label
  })

  // 并行执行提示：同一时刻 ≥2 步骤处于执行/待审状态（引擎就绪集并发 ≤2）
  const parallelHint = computed(() => {
    const actives = steps.value.filter(
      (s) => s.status === 'running' || s.status === 'waiting_input',
    )
    return actives.length >= 2 ? `并行执行中：${actives.length} 步并发推进` : ''
  })

  // 快照差异：run 启动时的模板版本 vs 当前文件（版本号 + stepKey 集比对；无差异不显示）
  const snapshot = computed(() => {
    const r = run.value
    if (!r || r.templateVersion === undefined) return null
    const cur = tpl.value
    const runKeys = steps.value.map((s) => s.stepKey)
    let added: string[] = []
    let removed: string[] = []
    if (cur) {
      const runSet = new Set(runKeys)
      const fileKeys = cur.steps.map((s) => s.key)
      const fileSet = new Set(fileKeys)
      added = fileKeys.filter((k) => !runSet.has(k))
      removed = runKeys.filter((k) => !fileSet.has(k))
    }
    const versionDiff = cur ? r.templateVersion !== cur.version : false
    if (!versionDiff && added.length === 0 && removed.length === 0) return null
    return { rv: r.templateVersion, curV: cur?.version, added, removed }
  })

  function snapshotTip(s: NonNullable<typeof snapshot.value>): string {
    const parts = [`运行使用启动时快照 v${s.rv}，运行中不受模板编辑影响`]
    if (s.curV !== undefined && s.curV !== s.rv)
      parts.push(`当前文件版本 v${s.curV}`)
    if (s.added.length) parts.push(`文件新增步骤：${s.added.join('、')}`)
    if (s.removed.length) parts.push(`快照含步骤：${s.removed.join('、')}`)
    return parts.join('；')
  }

  /** 模板 gate message 的 {input.x} 插值（离线回填场景） */
  function interpolate(msg: string, input: Record<string, unknown>): string {
    return msg.replace(/\{input\.([\w-]+)\}/g, (_, k: string) =>
      String(input[k] ?? ''),
    )
  }

  async function loadGate() {
    gateStep.value = null
    gateText.value = ''
    gateShots.value = []
    const step = steps.value.find((s) => s.status === 'waiting_input')
    if (!step || !run.value) return
    // 消息优先取模板定义（服务端事件已解析；此处静态插值）
    const stepDef = tpl.value?.steps.find((d) => d.key === step.stepKey)
    gateMessage.value = interpolate(
      stepDef?.gate?.message ?? `请审阅「${step.title}」的产物`,
      run.value.input,
    )
    const assetId = (step.output?.asset_ids as number[] | undefined)?.[0]
    if (!assetId) return
    gateStep.value = step
    if (step.actionKey === 'ai_image') void loadGateShots(step.stepKey)
    try {
      const { asset: a } = await assetApi.detail(assetId)
      if (
        a.kind === 'text' ||
        a.purpose === 'script' ||
        a.purpose === 'storyboard'
      ) {
        gateTextName.value = a.name
        const res = await fetch(a.urls.file)
        if (res.ok) gateText.value = await res.text()
      }
    } catch {
      // 产物不可读则只显示操作按钮
    }
  }

  /** 审阅闸门的镜头清单（出图步）：驳回时用户勾选的范围就是实际重跑范围 */
  async function loadGateShots(stepKey: string): Promise<void> {
    const id = run.value?.id
    if (!id) return
    try {
      const board = await shotApi.board(id, stepKey)
      if (gateStep.value?.stepKey !== stepKey) return
      gateShots.value = board.shots
        .filter(
          (s) => s.task?.status === 'succeeded' || s.task?.status === 'failed',
        )
        .map((s) => ({
          id: s.shotId,
          thumb:
            (
              s.versions.find((v) => v.id === s.selectedAssetId) ??
              s.versions[0]
            )?.urls.thumb ?? null,
        }))
    } catch {
      gateShots.value = []
    }
  }

  async function loadDetail() {
    err.value = ''
    try {
      const d = await runApi.detail(runId)
      detail.value = d
      void resolveEpisodeId(d.run.projectId, d.run.input?.['episode_number'])
      // 模板详情仅按需拉取（含 gate 消息定义）
      if (!tpl.value || tpl.value.key !== d.run.templateKey) {
        try {
          const t = await templateApi.detail(d.run.templateKey)
          tpl.value = t.template
        } catch {
          tpl.value = null
        }
      }
      void loadGate()
      void loadBadges()
      // 附加数据仅初载一次（后续由显式刷新点驱动，避免 step 事件高频重复拉取）
      if (!extrasLoaded) {
        extrasLoaded = true
        void loadExtras(d.run.projectId)
      }
    } catch (e) {
      err.value = e instanceof Error ? e.message : String(e)
    }
  }

  // 事件风暴防抖：run.step 高频触发（每任务 ≥2 事件）时合并为单次刷新
  // 350ms 尾沿触发 + in-flight 合并（刷新期间到来的事件等本轮结束后再补一次）
  let detailRefreshTimer: number | undefined
  let detailRefreshing = false
  let detailDirty = false

  function scheduleDetailRefresh(delay = 350) {
    if (detailRefreshTimer) window.clearTimeout(detailRefreshTimer)
    detailRefreshTimer = window.setTimeout(() => {
      detailRefreshTimer = undefined
      void runDetailRefresh()
    }, delay)
  }

  async function runDetailRefresh() {
    if (detailRefreshing) {
      detailDirty = true
      return
    }
    detailRefreshing = true
    try {
      await loadDetail()
    } finally {
      detailRefreshing = false
      if (detailDirty) {
        detailDirty = false
        void runDetailRefresh()
      }
    }
  }

  let logTimer: number | undefined
  let logThrottle: number | undefined
  async function loadLog() {
    try {
      const res = await runApi.log(runId, 400)
      logText.value = res.log
      if (autoScroll.value && logEl.value)
        logEl.value.scrollTop = logEl.value.scrollHeight
    } catch {
      // 日志缺失不打扰
    }
  }

  /** step.log 事件高频（ffmpeg 逐行输出）→ 节流合并刷新（800ms 窗口） */
  function scheduleLogRefresh() {
    if (logThrottle) return
    logThrottle = window.setTimeout(() => {
      logThrottle = undefined
      if (showLog.value) void loadLog()
    }, 800)
  }

  function toggleLog() {
    showLog.value = !showLog.value
    if (showLog.value) void loadLog()
  }

  async function decide(
    action: 'approve' | 'reject' | 'skip' | 'abort',
    payload: { note?: string; textOverride?: string; shotIds?: string[] },
  ) {
    if (!gateStep.value) return
    busy.value = true
    err.value = ''
    try {
      // 中止：走取消端点（run 置 cancelled），非闸门决策——GateDialog 已二次确认，此处不再重复弹窗
      if (action === 'abort') {
        await runApi.cancel(runId)
        await loadDetail()
        return
      }
      const body: Record<string, unknown> = {
        step_key: gateStep.value.stepKey,
        decision: action,
      }
      if (payload.note) body.note = payload.note
      if (payload.textOverride) body.text_override = payload.textOverride
      if (payload.shotIds?.length) body.shot_ids = payload.shotIds
      await runApi.gate(runId, body)
      // gate 只回 `{run}`（无 steps/会话反查/漂移信息）：直接赋值会抹掉步骤列表与会话查看入口，
      // 故与取消分支一致重载全量视图（loadDetail 内部已触发 loadGate/loadBadges）
      await loadDetail()
    } catch (e) {
      err.value = e instanceof Error ? e.message : String(e)
    } finally {
      busy.value = false
    }
  }

  async function cancelRun() {
    const ok = await confirmDialog({
      title: '取消运行',
      message: `确认取消 run #${runId}？当前步骤产物会保留。`,
      confirmText: '取消运行',
      danger: true,
    })
    if (!ok) return
    busy.value = true
    try {
      await runApi.cancel(runId)
      await loadDetail()
    } catch (e) {
      err.value = e instanceof Error ? e.message : String(e)
    } finally {
      busy.value = false
    }
  }

  async function deleteRun() {
    const ok = await confirmDialog({
      title: '删除运行',
      message: `删除 Run #${runId} 的运行记录？步骤与子任务一并删除，不可恢复；产物素材与成本记录保留。若该记录并非本页面创建，会再弹一道确认由你定夺。`,
      confirmText: '删除运行',
      danger: true,
    })
    if (!ok) return
    busy.value = true
    try {
      await deleteWithOwnershipRetry(
        (confirmed) => runApi.remove(runId, confirmed),
        RUN_FOREIGN_MESSAGE,
      )
      await router.push(`/projects/${run.value?.projectId ?? ''}`)
    } catch (e) {
      err.value = e instanceof Error ? e.message : String(e)
      busy.value = false
    }
  }

  async function resumeRun() {
    if (busy.value) return
    const token = resumeEpoch
    const isCurrent = () =>
      token === resumeEpoch && Number(route.params.id) === runId
    busy.value = true
    err.value = ''
    try {
      const res = await confirmRunResume(runId, isCurrent)
      if (res && isCurrent()) {
        if (res.run.id !== runId) void router.push(`/runs/${res.run.id}`)
        else void loadDetail()
      }
    } catch (e) {
      if (isCurrent()) err.value = e instanceof Error ? e.message : String(e)
    } finally {
      busy.value = false
    }
  }

  // ===== socket 实时 =====
  const studio = useStudio(runId)
  function onStep(p: StudioEventMap['run.step']) {
    if (p.runId !== runId) return
    const local = steps.value.find((s) => s.id === p.step.id)
    if (local && p.step.status) {
      local.status = p.step.status as RunStep['status']
      // server run.step 不含 attempts（删除旧 p.step.attempts 行）；详细状态由 loadDetail 兜底
      if (
        p.step.status === 'waiting_input' ||
        p.step.status === 'succeeded' ||
        p.step.status === 'skipped'
      ) {
        scheduleDetailRefresh()
      }
    }
  }
  function onTerminal(p: StudioEventMap['run.completed' | 'run.failed']) {
    if (p.runId === runId) {
      void runDetailRefresh()
      refreshExtras()
    }
  }
  function onGate(p: StudioEventMap['run.gate']) {
    if (p.runId === runId) scheduleDetailRefresh()
  }
  function onLog(p: StudioEventMap['step.log']) {
    if (showLog.value) scheduleLogRefresh()
  }
  function onAutoHeal(p: StudioEventMap['autoheal.updated']) {
    if (p.runId === runId) scheduleDetailRefresh()
  }

  onMounted(() => {
    void runDetailRefresh()
    void loadTplMetas()
    studio.join()
    studio.on('run.step', onStep)
    studio.on('run.completed', onTerminal)
    studio.on('run.failed', onTerminal)
    studio.on('run.gate', onGate)
    studio.on('step.log', onLog)
    studio.on('autoheal.updated', onAutoHeal)
    logTimer = window.setInterval(() => {
      if (showLog.value && active.value) void loadLog()
    }, 2500)
  })

  onBeforeUnmount(() => {
    resumeEpoch++
    // dispose = 注销本实例全部 studio.on 订阅 + leave 房间；只 leave 会把旧闭包留在分发表，
    // 下次进详情（或别处收到同型事件）时旧页面 handler 仍被调用并重复发请求
    studio.dispose()
    if (logTimer) window.clearInterval(logTimer)
    if (logThrottle) window.clearTimeout(logThrottle)
    if (detailRefreshTimer) window.clearTimeout(detailRefreshTimer)
  })

  // ===== 产物预览（统一 AssetPreviewer：批量拉详情后内联查看，不再新开标签） =====
  const previewAssets = ref<Asset[]>([])
  const previewOpen = ref(false)
  const previewStart = ref(0)
  const previewBusy = ref<number | null>(null) // 正在拉取详情的资产 id

  async function openAssetPreview(ids: number[], firstId: number) {
    if (previewBusy.value !== null || !ids.length) return
    previewBusy.value = firstId
    err.value = ''
    try {
      const list = await Promise.all(
        ids.map((id) => assetApi.detail(id).then((r) => r.asset)),
      )
      previewAssets.value = list
      previewStart.value = Math.max(0, ids.indexOf(firstId))
      previewOpen.value = true
    } catch (e) {
      err.value = e instanceof Error ? e.message : String(e)
    } finally {
      previewBusy.value = null
    }
  }
  let extrasLoaded = false

  // ===== 分镜/剪辑步骤判定（步骤卡上的阶段页快捷入口按动作归类） =====
  const WB_ACTIONS = new Set(['ai_image', 'ai_video'])

  // ===== 引擎级单步重跑 / 级联返修（显隐判据在 lib/step-repair-gates.ts，逐门对齐服务端拒绝条件） =====
  const rerunStep = ref<RunStep | null>(null)
  const notice = ref('')
  // 弹窗内级联/单步两个入口的可用性（openRerun 时快照，避免模板对可空 rerunStep 的窄化问题）
  const rerunAllowSingle = ref(false)
  const rerunAllowCascade = ref(false)

  /** 喂给单步重跑门的事实：链型与受理不明都取服务端标记，页面只补行本身的状态 */
  function repairFacts(s: RunStep): RepairGateFacts {
    return {
      runStatus: run.value?.status ?? null,
      stepStatus: s.status,
      hasOtherFailedStep: steps.value.some(
        (x) => x.id !== s.id && x.status === 'failed',
      ),
      chainRetired: resumeRetired.value,
      hasAmbiguousTask: resumeNeedsVerification.value,
    }
  }

  /** 可单步重跑：run 收敛 + 目标步 succeeded/failed + 除目标外无 failed；已下线批准链的运行服务端一律拒 */
  function canRerunStep(s: RunStep): boolean {
    return stepRerunAllowed(repairFacts(s))
  }

  /**
   * 级联门判定（可见性 + 一句原因）：范围规则不在前端重算，只吃服务端详情下发的 cascadeTargets 里
   * 本步骤键的那条目标；下发缺失时判不可级联并给出可见说明（读模型装配腐化在这里唯一暴露）。
   */
  function cascadeGate(s: RunStep): CascadeGateDecision {
    return cascadeRepairGate(detail.value?.cascadeTargets, s.stepKey)
  }

  /** 可级联重跑（入口可见性）：服务端允许且该步真有下游；链退场时整体关闭（预览与执行同闸） */
  function canCascadeStep(s: RunStep): boolean {
    return cascadeGate(s).allowed
  }

  /** 不可级联时给用户看的原因（可级联 → 空串）；文案单点住在判据模块，页面不抄第二份 */
  function cascadeStepNotice(s: RunStep): string {
    return cascadeGate(s).notice
  }

  function openRerun(s: RunStep) {
    notice.value = ''
    rerunStep.value = s
    rerunAllowSingle.value = canRerunStep(s)
    rerunAllowCascade.value = canCascadeStep(s)
  }

  /** 弹窗提交成功：关闭 + 展示服务端 note + 刷新（run 已重新入队） */
  function onRerunDone(result: { note: string }) {
    rerunStep.value = null
    notice.value = result.note
    void loadDetail()
  }

  return {
    route,
    router,
    runId,
    detail,
    tpl,
    err,
    busy,
    gateStep,
    gateMessage,
    gateText,
    gateTextName,
    gateShots,
    showLog,
    logText,
    autoScroll,
    logEl,
    run,
    steps,
    canCancel,
    canResume,
    canDelete,
    creationSessionId,
    resumeRetired,
    resumeLinkTitle,
    resumeNeedsVerification,
    hasTasks,
    active,
    episodeId,
    gateSkipLabel,
    parallelHint,
    snapshot,
    snapshotTip,
    interpolate,
    loadGate,
    loadDetail,
    scheduleDetailRefresh,
    runDetailRefresh,
    loadLog,
    scheduleLogRefresh,
    toggleLog,
    decide,
    cancelRun,
    resumeRun,
    deleteRun,
    studio,
    onStep,
    onTerminal,
    onGate,
    onLog,
    previewAssets,
    previewOpen,
    previewStart,
    previewBusy,
    openAssetPreview,
    WB_ACTIONS,
    rerunStep,
    rerunAllowSingle,
    rerunAllowCascade,
    notice,
    canRerunStep,
    canCascadeStep,
    cascadeStepNotice,
    openRerun,
    onRerunDone,
  }
}
export type RunDetailApi = ReturnType<typeof useRunDetail>
