/**
 * 预算面板状态（自 BudgetPanel.vue 拆出，行为零变更；≤800 行红线拆分）。
 * 展示预算配置 + 使用情况 + 告警历史；SFC 只留模板与样式。
 *
 * 新告警的感知面：挂载取首帧读数后起 60s 低频轮询，卸载时清定时器与页面可见性监听；
 * 轮询走静默刷新——不碰 loading（不闪加载态）、编辑态期间不回写（草稿不被读数盖掉）、页面隐藏时不空转、
 * 切回可见立即补一次，后台失败保留上一次读数（错误条只属于用户主动操作）。
 * 为何轮询而不是订阅事件：见下方 POLL_MS 处的说明；周期与这四条行为由
 * apps/server/scripts/probe-budget-alerts.ts 的 panel 节钉住。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { budgetApi, projectApi } from '../../lib/api'
import type {
  BudgetAlert,
  BudgetOverviewResult,
  BudgetUsage,
  Project,
} from '../../lib/types'
import {
  UNATTRIBUTED_USAGE_LABEL,
  isUnattributedUsage,
} from '../../lib/usage-scope'

export function useBudgetPanel() {
  const loading = ref(true)
  const err = ref('')
  const saving = ref(false)
  const overview = ref<BudgetOverviewResult | null>(null)
  const alerts = ref<BudgetAlert[]>([])
  const projects = ref<Project[]>([])
  const editing = ref(false)

  // 编辑表单
  const editGlobalMonthly = ref('')
  const editGlobalTotal = ref('')
  const editAlertRatio = ref('0.8')
  const editProjectBudgets = ref<
    Array<{ projectId: number; monthly: string; total: string }>
  >([])

  async function load() {
    loading.value = true
    err.value = ''
    try {
      const [ov, al, pl] = await Promise.all([
        budgetApi.overview(),
        budgetApi.alerts(),
        projectApi.list(),
      ])
      overview.value = ov
      alerts.value = al.items
      projects.value = pl.items
    } catch (e) {
      err.value = e instanceof Error ? e.message : String(e)
    } finally {
      loading.value = false
    }
  }

  /**
   * 新告警感知用低频轮询，不订阅 socket 事件通道，两个原因：
   * 服务端事件桥接按 run/project 房间投递，全局告警（无项目归属）在投递前就被丢弃；
   * 本面板是跨项目看板，挂载时不在任何房间里。告警本身是分钟级时效，60s 轮询够用。
   */
  const POLL_MS = 60_000
  let timer: ReturnType<typeof setInterval> | null = null

  /** 静默刷新：不碰 loading（避免整页闪回加载态），编辑草稿未被后端读数覆盖 */
  async function refreshSilently(): Promise<void> {
    if (editing.value || document.hidden) return
    try {
      const [ov, al] = await Promise.all([
        budgetApi.overview(),
        budgetApi.alerts(),
      ])
      overview.value = ov
      alerts.value = al.items
    } catch {
      /* 后台刷新失败保留上一次读数；错误面只属于用户主动操作 */
    }
  }
  function onPageVisible(): void {
    if (!document.hidden) void refreshSilently()
  }

  onMounted(() => {
    void load()
    timer = setInterval(() => void refreshSilently(), POLL_MS)
    document.addEventListener('visibilitychange', onPageVisible)
  })
  onBeforeUnmount(() => {
    if (timer) clearInterval(timer)
    document.removeEventListener('visibilitychange', onPageVisible)
  })

  function startEdit() {
    const ov = overview.value
    if (!ov) return
    editGlobalMonthly.value = ov.config.global?.monthly?.toString() ?? ''
    editGlobalTotal.value = ov.config.global?.total?.toString() ?? ''
    editAlertRatio.value = (ov.config.alertRatio ?? 0.8).toString()
    editProjectBudgets.value = projects.value.map((p) => {
      const pb = ov.config.projects?.[String(p.id)]
      return {
        projectId: p.id,
        monthly: pb?.monthly?.toString() ?? '',
        total: pb?.total?.toString() ?? '',
      }
    })
    editing.value = true
  }

  async function saveEdit() {
    if (!overview.value) return
    saving.value = true
    err.value = ''
    try {
      const cfg = { ...overview.value.config }
      // 全局
      const gm = parseFloat(editGlobalMonthly.value)
      const gt = parseFloat(editGlobalTotal.value)
      cfg.global = {
        ...(Number.isFinite(gm) && gm > 0 ? { monthly: gm } : {}),
        ...(Number.isFinite(gt) && gt > 0 ? { total: gt } : {}),
      }
      if (!Object.keys(cfg.global).length) delete cfg.global
      // 告警比例
      const ar = parseFloat(editAlertRatio.value)
      if (Number.isFinite(ar) && ar > 0 && ar <= 1) cfg.alertRatio = ar
      // 项目级
      const projBudgets: Record<string, { monthly?: number; total?: number }> =
        {}
      for (const pb of editProjectBudgets.value) {
        const m = parseFloat(pb.monthly)
        const t = parseFloat(pb.total)
        if ((Number.isFinite(m) && m > 0) || (Number.isFinite(t) && t > 0)) {
          projBudgets[String(pb.projectId)] = {
            ...(Number.isFinite(m) && m > 0 ? { monthly: m } : {}),
            ...(Number.isFinite(t) && t > 0 ? { total: t } : {}),
          }
        }
      }
      if (Object.keys(projBudgets).length) cfg.projects = projBudgets
      else delete cfg.projects

      await budgetApi.save(cfg)
      editing.value = false
      await load()
    } catch (e) {
      err.value = e instanceof Error ? e.message : String(e)
    } finally {
      saving.value = false
    }
  }

  function ratioColor(r: number): string {
    if (r >= 1) return 'var(--bad)'
    if (r >= 0.8) return 'var(--warn)'
    if (r >= 0.5) return 'var(--accent)'
    return 'var(--ok)'
  }

  function projName(id: number) {
    // 台账保留槽不是项目：与成本面板共用同一真源，不渲染成负数编号
    if (isUnattributedUsage(id)) return UNATTRIBUTED_USAGE_LABEL
    return projects.value.find((p) => p.id === id)?.name ?? `#${id}`
  }

  const hasAnyBudget = computed(() => {
    const ov = overview.value
    if (!ov) return false
    return !!(
      ov.config.global?.monthly ||
      ov.config.global?.total ||
      (ov.config.projects && Object.keys(ov.config.projects).length)
    )
  })

  // ── KPI 概览派生数据（仅读 overview / alerts，不触后端）──
  const alertRatio = computed(() => overview.value?.config.alertRatio ?? 0.8)
  const globalMonthly = computed<BudgetUsage | null>(
    () => overview.value?.global?.monthly ?? null,
  )
  const projectsWithBudget = computed(() =>
    (overview.value?.projects ?? []).filter(
      (p) => p.monthly.budget > 0 || p.total.budget > 0,
    ),
  )
  /** 所有配了预算的用量条目（全局月度 + 各项目月度 / 总计），用于统计预警与超支 */
  const allUsages = computed<Array<{ label: string; u: BudgetUsage }>>(() => {
    const out: Array<{ label: string; u: BudgetUsage }> = []
    const gm = overview.value?.global?.monthly
    if (gm && gm.budget > 0) out.push({ label: '全局 · 月度', u: gm })
    for (const p of overview.value?.projects ?? []) {
      if (p.monthly.budget > 0)
        out.push({ label: `${projName(p.projectId)} · 月度`, u: p.monthly })
      if (p.total.budget > 0)
        out.push({ label: `${projName(p.projectId)} · 总计`, u: p.total })
    }
    return out
  })
  const overCount = computed(
    () => allUsages.value.filter((x) => x.u.ratio >= 1).length,
  )
  const warnCount = computed(
    () =>
      allUsages.value.filter(
        (x) => x.u.ratio >= alertRatio.value && x.u.ratio < 1,
      ).length,
  )

  return {
    loading,
    err,
    saving,
    overview,
    alerts,
    editing,
    editGlobalMonthly,
    editGlobalTotal,
    editAlertRatio,
    editProjectBudgets,
    startEdit,
    saveEdit,
    ratioColor,
    projName,
    hasAnyBudget,
    alertRatio,
    globalMonthly,
    projectsWithBudget,
    overCount,
    warnCount,
  }
}
