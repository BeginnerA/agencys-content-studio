/**
 * 轻松创作实时过程取数：把当前轮次的工具事件派生成过程步骤与过程产物，
 * 模板制作期间（存在未回执的 run_template / wait_run）按项目反查模板运行并轮询其步骤，
 * 让舞台与右侧过程面板能边执行边展示已产出的中间结果。
 */
import { computed, reactive, ref, watch, type ComputedRef } from 'vue'
import { assetApi, runApi } from '../../lib/api'
import type { Asset, Run, RunDetail, WorkspaceTurn } from '../../lib/types'
import {
  buildRunSteps,
  buildTurnSteps,
  collectProducedAssetIds,
  pendingTemplateCall,
  templateRunHint,
  type ProcessStep,
} from './live-turn'

/** 对话循环自身的 run 模板键：不是可观看步骤的模板运行 */
const AGENT_LOOP_KIND = 'agent-loop'
const TEMPLATE_POLL_MS = 1500

function isActiveTurn(turn: WorkspaceTurn | null): boolean {
  if (!turn) return false
  return (
    turn.status === 'queued' ||
    turn.status === 'running' ||
    turn.status === 'waiting_user'
  )
}

export function useWorkspaceLive(input: {
  activeTurn: ComputedRef<WorkspaceTurn | null>
  processTurn: ComputedRef<WorkspaceTurn | null>
  projectId: ComputedRef<number>
}) {
  const { activeTurn, processTurn, projectId } = input

  const runDetail = ref<RunDetail | null>(null)
  const runId = ref<number | null>(null)
  const assets = reactive(new Map<number, Asset>())
  const attempted = new Set<number>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let epoch = 0
  let disposed = false

  const pendingTemplate = computed(() => pendingTemplateCall(activeTurn.value))
  const runSteps = computed<ProcessStep[]>(() =>
    runDetail.value ? buildRunSteps(runDetail.value.steps) : [],
  )
  const usingRunSteps = computed(
    () => !!pendingTemplate.value && runSteps.value.length > 0,
  )
  const processSteps = computed<ProcessStep[]>(() =>
    usingRunSteps.value ? runSteps.value : buildTurnSteps(processTurn.value),
  )
  const liveIds = computed<number[]>(() => {
    const ids = collectProducedAssetIds(processTurn.value)
    if (usingRunSteps.value) {
      const seen = new Set(ids)
      for (const step of runSteps.value) {
        for (const id of step.assetIds) {
          if (seen.has(id)) continue
          seen.add(id)
          ids.push(id)
        }
      }
    }
    return ids
  })
  const liveAssets = computed<Asset[]>(() => {
    const out: Asset[] = []
    for (const id of liveIds.value) {
      const asset = assets.get(id)
      if (asset) out.push(asset)
    }
    return out
  })
  const templateRunId = computed(() =>
    usingRunSteps.value ? runId.value : null,
  )

  function fetchMissingAssets(): void {
    for (const id of liveIds.value) {
      if (assets.has(id) || attempted.has(id)) continue
      attempted.add(id)
      void assetApi
        .detail(id)
        .then((res) => {
          if (!disposed) assets.set(id, res.asset)
        })
        .catch(() => {
          /* 资产已删除或接口失败：不占位列，等后续帧或刷新再取 */
        })
    }
  }
  watch(liveIds, fetchMissingAssets, { immediate: true })

  function clearRun(): void {
    epoch += 1
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    runDetail.value = null
    runId.value = null
  }

  async function resolveRunId(
    turn: WorkspaceTurn,
    pending: { name: string; brief: string },
  ): Promise<number | null> {
    const hint = templateRunHint(pending.brief)
    if (hint) return hint
    if (runId.value) return runId.value
    const startedAt = turn.startedAt ?? turn.createdAt
    const res = await runApi.list(`?project_id=${projectId.value}`)
    const candidates = res.items.filter(
      (r: Run) =>
        r.projectId === projectId.value &&
        r.templateKey !== AGENT_LOOP_KIND &&
        r.createdAt >= startedAt - 1000,
    )
    if (!candidates.length) return null
    const live = candidates.find(
      (r) =>
        r.status === 'running' ||
        r.status === 'queued' ||
        r.status === 'waiting_input',
    )
    return (live ?? candidates[0]!).id
  }

  async function pollOnce(myEpoch: number): Promise<void> {
    if (disposed || myEpoch !== epoch) return
    const turn = activeTurn.value
    const pending = pendingTemplateCall(turn)
    if (!turn || !pending || !isActiveTurn(turn)) return
    try {
      const id = await resolveRunId(turn, pending)
      if (disposed || myEpoch !== epoch) return
      if (id) {
        const detail = await runApi.detail(id)
        if (disposed || myEpoch !== epoch) return
        const startedAt = turn.startedAt ?? turn.createdAt
        const valid =
          detail.run.projectId === projectId.value &&
          detail.run.templateKey !== AGENT_LOOP_KIND &&
          detail.run.createdAt >= startedAt - 1000
        if (valid) {
          runId.value = id
          runDetail.value = detail
        }
      }
    } catch {
      /* 轮询偶发失败不给用户报错：保留上一帧步骤，下一轮继续对账 */
    }
    if (!disposed && myEpoch === epoch) {
      timer = setTimeout(() => {
        void pollOnce(myEpoch)
      }, TEMPLATE_POLL_MS)
    }
  }

  const pendingKey = computed(() => {
    const turn = activeTurn.value
    const pending = pendingTemplate.value
    if (!turn || !pending || !isActiveTurn(turn)) return ''
    return `${turn.id}:${pending.callId}`
  })

  watch(
    pendingKey,
    (key) => {
      clearRun()
      if (!key) return
      void pollOnce(epoch)
    },
    { immediate: true },
  )

  function leave(): void {
    disposed = true
    epoch += 1
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  return {
    processSteps,
    liveAssets,
    templateRunId,
    usingRunSteps,
    leave,
  }
}
