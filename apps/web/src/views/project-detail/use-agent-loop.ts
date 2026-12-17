import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ApiError, budgetApi, creationChatApi } from '../../lib/api'
import { fmtCost } from '../../lib/format'
import type { AgentLoopStartBody, BudgetProjectOverview } from '../../lib/types'

/** 与服务端 /agent-loops 参数校验同口径的步数上下限 */
export const AGENT_LOOP_STEP_MIN = 1
export const AGENT_LOOP_STEP_MAX = 50

/** 留空表示沿用服务端默认步数上限；填了就必须是区间内整数 */
export function parseMaxSteps(raw: string): {
  value?: number
  error: string
} {
  const text = raw.trim()
  if (!text) return { error: '' }
  if (!/^\d+$/.test(text)) return { error: '步数上限需为 1–50 的整数' }
  const n = Number(text)
  if (n < AGENT_LOOP_STEP_MIN || n > AGENT_LOOP_STEP_MAX) {
    return { error: '步数上限需为 1–50 的整数' }
  }
  return { value: n, error: '' }
}

/** 服务端领域错误码到界面中文说明的单点映射（不把机器码直接漏给用户） */
export const AGENT_LOOP_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  bad_project: '项目不存在或参数无效，请刷新页面后重试',
  bad_goal: '目标描述不能为空',
  bad_max_steps: '步数上限需为 1–50 的整数',
  too_large: '目标描述过长，请精简后再试',
  timeout: '请求超时：服务端可能仍在处理，请稍后刷新查看结果',
  network: '无法连接服务（127.0.0.1:3001）',
}

function apiErrorFields(
  error: unknown,
): { code: string; status: number; message: string } | null {
  if (error instanceof ApiError) {
    return { code: error.code, status: error.status, message: error.message }
  }
  if (error && typeof error === 'object') {
    const e = error as { code?: unknown; status?: unknown; message?: unknown }
    if (typeof e.code === 'string') {
      return {
        code: e.code,
        status: typeof e.status === 'number' ? e.status : 0,
        message: typeof e.message === 'string' ? e.message : '',
      }
    }
  }
  return null
}

export function agentLoopErrorMessage(error: unknown): string {
  const fields = apiErrorFields(error)
  if (fields) {
    const mapped = AGENT_LOOP_ERROR_MESSAGES[fields.code]
    if (mapped) return mapped
    if (fields.status === 409) return '预算校验未通过，本次自主循环已被拦截'
    if (fields.message.trim()) return fields.message
  } else if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message.trim()) return message
  }
  return '启动自主循环失败，请稍后重试'
}

/** 项目预算条的文案与告警档位：读取既有 /api/v1/budget，不重复请求项目详情 */
function usageText(item: BudgetProjectOverview | null): {
  text: string
  tone: '' | 'ok' | 'warn' | 'bad'
} {
  if (!item) return { text: '该项目尚未配置预算上限', tone: '' }
  const pct = (ratio: number): string =>
    `${Math.round(Math.max(0, ratio) * 100)}%`
  const maxRatio = Math.max(item.monthly.ratio, item.total.ratio)
  const tone = maxRatio >= 1 ? 'bad' : maxRatio >= 0.8 ? 'warn' : 'ok'
  return {
    text: `月度预算 ${fmtCost(item.monthly.spent)} / ${fmtCost(item.monthly.budget)}（${pct(item.monthly.ratio)}）；总额 ${fmtCost(item.total.spent)} / ${fmtCost(item.total.budget)}（${pct(item.total.ratio)}）`,
    tone,
  }
}

export function useAgentLoop(opts: { projectId: number }) {
  const router = useRouter()
  const goal = ref('')
  const maxStepsInput = ref('')
  const err = ref('')
  const submitting = ref(false)
  const budget = ref<BudgetProjectOverview | null>(null)
  const budgetLoading = ref(false)
  const budgetErr = ref('')
  const budgetLoaded = ref(false)

  const parsedMaxSteps = computed(() => parseMaxSteps(maxStepsInput.value))
  const maxStepsError = computed(() => parsedMaxSteps.value.error)
  const canSubmit = computed(
    () =>
      !submitting.value && goal.value.trim().length > 0 && !maxStepsError.value,
  )
  const budgetSummary = computed(() => usageText(budget.value))
  const budgetText = computed(() => {
    if (budgetErr.value)
      return `预算信息读取失败：${budgetErr.value}（不影响提交，服务端仍会校验）`
    if (!budgetLoaded.value) return '预算加载中…'
    return budgetSummary.value.text
  })
  const budgetTone = computed(() => budgetSummary.value.tone)

  async function loadBudget(): Promise<void> {
    if (budgetLoading.value) return
    budgetLoading.value = true
    budgetErr.value = ''
    try {
      const res = await budgetApi.overview()
      budget.value =
        res.projects.find((p) => p.projectId === opts.projectId) ?? null
    } catch (e) {
      budget.value = null
      budgetErr.value = e instanceof Error ? e.message : String(e)
    } finally {
      budgetLoading.value = false
      budgetLoaded.value = true
    }
  }

  async function submit(): Promise<number | null> {
    if (submitting.value) return null
    const goalText = goal.value.trim()
    if (!goalText) {
      err.value = '请填写目标描述'
      return null
    }
    const parsed = parseMaxSteps(maxStepsInput.value)
    if (parsed.error) {
      err.value = parsed.error
      return null
    }
    err.value = ''
    submitting.value = true
    try {
      const body: AgentLoopStartBody = {
        projectId: opts.projectId,
        goal: goalText,
      }
      if (parsed.value !== undefined) body.maxSteps = parsed.value
      const res = await creationChatApi.startAgentLoop(body)
      const runId = res?.run?.id
      if (typeof runId !== 'number' || !Number.isFinite(runId)) {
        throw new Error('服务端未返回运行编号')
      }
      await router.push(`/runs/${runId}`)
      return runId
    } catch (e) {
      err.value = agentLoopErrorMessage(e)
      return null
    } finally {
      submitting.value = false
    }
  }

  return {
    goal,
    maxStepsInput,
    err,
    submitting,
    budget,
    budgetLoading,
    budgetErr,
    budgetLoaded,
    maxStepsError,
    canSubmit,
    budgetText,
    budgetTone,
    loadBudget,
    submit,
  }
}
