import { and, eq, inArray } from 'drizzle-orm'
import { db } from '../../../db'
import { assets, canvasEdges, canvasNodes, genTasks } from '../../../db/schema'
import type { Canvas, CanvasNode } from '../../../db/schema'
import { budgetGuard, checkBudget, type BudgetGuard } from '../../budget'
import { resolveLlmEndpoint } from '../../llm'
import { resolveAudioEndpoint } from '../../tts'
import { resolveUnitPrice, type UsageKind, type UsageUnit } from '../../usage'
import { bgmBindingRowMessage, isBgmBindingRow } from '../../compose-config'
import type { EndpointSelector } from '../../endpoint-pin'
import { loadInputPlan } from '../inputs'
import { canvasOfNode, findNode } from '../nodes'
import { safeParseSpec, specProblems, type InputPlan, type NodeSpec } from '../spec'
import { canvasEndpointChoice, loadCanvasSettingsLayers } from './canvas-settings'

// ---------- 启动执行 ----------

/** 入边（执行快照与输入计划的共同来源） */
export interface NodeEdge {
  from: number
  to: number
  port: string
}

/** 单节点已知成本（compose 零成本；未计价 = total null / unpriced true） */
export interface NodeEstimate {
  units: PreviewUnitLine[]
  total: number | null
  unpriced: boolean
}

/** 节点预检（spec/输入计划/成本预估/问题清单一次性解析）——startCanvasNodeRun 与 run-preview 共用 */
export interface NodePreflight {
  node: CanvasNode
  canvas: Canvas
  spec: NodeSpec
  plan: InputPlan
  /** 入边快照（与 plan 同一时刻读取；startCanvasNodeRun 冻结进 exec_snapshot） */
  edges: NodeEdge[]
  /**
   * 该节点生效的端点择优入参（`spec.provider/model` > 项目设置 > 无），与执行径同一份读法。
   * 计价、预算闸与 `gen_tasks.provider/model` 台账都取它：预检按节点写的值算钱、执行按设置轴
   * 选的实例出网，会让金额和账单落在不同实例上。合成/LLM 节点无择优轴 → null。
   */
  choice: EndpointSelector | null
  /** 已知成本预估（就绪节点才计价；与 run-preview 同源） */
  estimate: NodeEstimate
  problems: string[]
}

/**
 * 节点预检：结构 + 输入计划 + 蒙版/BGM 归属 + LLM 配置 + 端点择优 + 预算硬闸。
 *
 * 预算闸（`variants` 缺省 1）：与 run / 编排链 / 返修 / 重出同源 checkBudget——已计价节点按
 * 「单价 × 变体数 + 已花费」超阈即拦（计入 problems，故单节点 400 / 批量 skipped / 预览未就绪
 * 三处文案一致）。未计价部分（llm tokens）按 knownCost 口径放行，与创作会话零漂移。
 */
export async function preflightNode(nodeId: number, variants = 1): Promise<NodePreflight> {
  const node = await findNode(nodeId)
  if (!node) throw new Error(`画布节点 ${nodeId} 不存在`)
  if (node.kind !== 'gen') throw new Error('仅生成节点可执行')
  const canvas = await canvasOfNode(nodeId)
  if (!canvas) throw new Error('画布不存在')
  const parsed = safeParseSpec(node.spec)
  if (!parsed.spec) throw new Error(`节点不可执行：${parsed.error}`)
  const spec = parsed.spec
  const incoming = await db
    .select({ from: canvasEdges.from, to: canvasEdges.to, port: canvasEdges.port })
    .from(canvasEdges)
    .where(eq(canvasEdges.to, nodeId))
  const plan = await loadInputPlan(node, incoming, spec)
  const problems = [...specProblems(spec, plan.promptText != null), ...plan.problems]
  if (spec.edit?.maskAssetId) {
    const m = await db
      .select({ id: assets.id })
      .from(assets)
      .where(and(eq(assets.id, spec.edit.maskAssetId), eq(assets.projectId, canvas.projectId)))
      .limit(1)
    if (!m[0]) problems.push(`蒙版资产 #${spec.edit.maskAssetId} 不存在或不属于项目`)
  }
  if (spec.bgmAssetId != null) {
    const b = await db
      .select({ id: assets.id, kind: assets.kind, purpose: assets.purpose, params: assets.params, deletedAt: assets.deletedAt })
      .from(assets)
      .where(and(eq(assets.id, spec.bgmAssetId), eq(assets.projectId, canvas.projectId)))
      .limit(1)
    if (!b[0] || b[0].deletedAt != null || b[0].kind !== 'audio') problems.push(`BGM 资产 #${spec.bgmAssetId} 不存在或不是本项目音频`)
    else if (isBgmBindingRow(b[0])) problems.push(bgmBindingRowMessage(b[0]))
  }
  if (spec.genKind === 'llm') {
    // LLM 未配置 → readiness problem 引导 Settings（口径与 chatCompleteDetailed 抛错一致）
    const ep = await resolveLlmEndpoint()
    if (!ep.baseUrl || !ep.apiKey) {
      problems.push('LLM 未配置：请在 Settings → AI 配置检查 llm 实例（或 .env 设置 AGENT_LLM_BASE_URL/AGENT_LLM_API_KEY）')
    }
  }
  // 成本预估先于预算闸：被预算拦下的节点仍要显示金额（否则用户看不到超限原因里的数字）
  // 端点择优与执行径读同一份设置轴；预检发生在建 run 之前，集级热调档缺席，只剩项目档
  const choice = canvasEndpointChoice(await loadCanvasSettingsLayers(canvas.projectId, null), spec)
  const ready = problems.length === 0
  const estimate = ready ? await estimateNodeUnits(spec, plan, choice) : { units: [], total: null, unpriced: false }
  if (ready) {
    const hit = await checkBudget({
      projectId: canvas.projectId,
      estimatedCost: (estimate.total ?? 0) * Math.max(1, Math.trunc(variants)),
    })
    if (hit) problems.push(`预算拦截：${hit.message}`)
  }
  return { node, canvas, spec, plan, edges: incoming, choice, estimate, problems }
}

// ---------- 执行成本预估 ----------

/** 预估单行（unit 行；unitPrice/subtotal 为 null = 未计价） */
export interface PreviewUnitLine {
  unit: UsageUnit
  quantity: number
  unitPrice: number | null
  subtotal: number | null
}

/**
 * 单节点单位矩阵 → 已知成本（run-preview 与预算闸共用，口径零漂移）：
 * image → 1 张；video → spec.duration ?? 5 秒；audio → 指令文本字数（promptText ?? spec.prompt）；
 * compose → 本地零成本（total=0）；llm → unpriced（tokens 不可预知，前端显示「按量计费」）。
 * 单价链 resolveUnitPrice（实例级 → settings.pricing → null）与 recordUsage 快照同源。
 * `choice` 是节点生效的端点择优入参（项目设置/热调选的实例），计价按它选的实例而不是节点写的值——
 * 传错实例的单价等于给用户看了另一家的报价单。
 */
export async function estimateNodeUnits(
  spec: NodeSpec,
  plan: InputPlan,
  choice: EndpointSelector | null,
): Promise<NodeEstimate> {
  const units: PreviewUnitLine[] = []
  let unpriced = false
  const pushUnit = async (
    kind: UsageKind,
    unit: UsageUnit,
    quantity: number,
    provider: string | null,
    model: string | null,
  ): Promise<void> => {
    const unitPrice = await resolveUnitPrice({ kind, provider, model, unit })
    const subtotal = unitPrice === null ? null : Math.round(quantity * unitPrice * 1e6) / 1e6
    if (unitPrice === null) unpriced = true
    units.push({ unit, quantity, unitPrice, subtotal })
  }
  if (spec.genKind === 'image') {
    await pushUnit('image', 'image', 1, choice?.provider ?? null, choice?.model ?? null)
  } else if (spec.genKind === 'video') {
    const duration = typeof spec.duration === 'number' && spec.duration > 0 ? spec.duration : 5
    await pushUnit('video', 'second', duration, choice?.provider ?? null, choice?.model ?? null)
  } else if (spec.genKind === 'audio') {
    const text = (plan.promptText ?? spec.prompt).trim()
    let provider = choice?.provider ?? null
    let model = choice?.model ?? null
    try {
      const endpoint = await resolveAudioEndpoint(choice?.provider)
      provider = endpoint.providerKey
      model = endpoint.model
    } catch { /* 音频端点未配置 → 退回择优声明（未命中即 unpriced） */ }
    await pushUnit('tts', 'char', text.length, provider, model)
  } else if ((spec.genKind as string) === 'llm') {
    unpriced = true // tokens 不可预知（按量计费）
  }
  // compose：本地零成本（units 空 → total=0）
  let total: number | null = null
  if (units.length > 0) {
    total = units.every((u) => u.subtotal != null)
      ? Math.round(units.reduce((s, u) => s + (u.subtotal ?? 0), 0) * 1e6) / 1e6
      : null
  } else if (spec.genKind === 'compose') {
    total = 0
  }
  return { units, total, unpriced }
}

/** 预估节点条目（ready = 无 problems 且非 busy） */
export interface PreviewNodeItem {
  nodeId: number
  title: string
  genKind: string
  ready: boolean
  busy: boolean
  problems: string[]
  units: PreviewUnitLine[]
  total: number | null
  unpriced: boolean
}

/** 预估响应（total.amount 仅含有价节点；unpriced = 未计价节点数） */
export interface PreviewCanvasResult {
  nodes: PreviewNodeItem[]
  total: { amount: number; unpriced: number; ready: number; blocked: number; busy: number }
  /** 只读预算态：执行确认面据此提示是否受熔断保护（与 checkBudget 同源配置，不做判定） */
  budgetGuard: BudgetGuard
}

/**
 * 画布执行成本预估（零副作用：不建任务、不发外部请求）：
 * - 节点集合：nodeIds 缺省 = 全部 gen 节点；显式 → 去重正整数（画布域校验）；
 * - 单位矩阵与预算闸复用 preflightNode / estimateNodeUnits（与 startCanvasNodeRun 同源，口径零漂移）；
 * - 就绪节点才计价：不可执行节点 units 空 + total null；被预算拦下的节点仍带金额（超限原因可读）。
 */
export async function previewCanvasRun(canvas: Canvas, nodeIds?: unknown): Promise<PreviewCanvasResult> {
  let ids: number[]
  if (nodeIds === undefined || nodeIds === null) {
    const rows = await db
      .select({ id: canvasNodes.id })
      .from(canvasNodes)
      .where(and(eq(canvasNodes.canvasId, canvas.id), eq(canvasNodes.kind, 'gen')))
    ids = rows.map((r) => r.id)
  } else {
    if (!Array.isArray(nodeIds)) throw new Error('nodeIds 需为正整数数组')
    ids = [...new Set(nodeIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    if (ids.length === 0) throw new Error('nodeIds 需为正整数数组')
  }
  const busySet = new Set<number | null>(
    ids.length === 0
      ? []
      : (
          await db
            .select({ nodeId: genTasks.canvasNodeId })
            .from(genTasks)
            .where(and(inArray(genTasks.canvasNodeId, ids), inArray(genTasks.status, ['pending', 'processing'])))
        ).map((r) => r.nodeId),
  )

  const items: PreviewNodeItem[] = []
  for (const id of ids) {
    let pf: NodePreflight
    try {
      pf = await preflightNode(id)
      if (pf.canvas.id !== canvas.id) throw new Error(`节点 #${id} 不属于该画布`)
    } catch (err) {
      items.push({
        nodeId: id,
        title: `#${id}`,
        genKind: '',
        ready: false,
        busy: false,
        problems: [(err as Error).message],
        units: [],
        total: null,
        unpriced: false,
      })
      continue
    }
    const busy = busySet.has(id)
    items.push({
      nodeId: id,
      title: pf.node.title ?? `#${id}`,
      genKind: pf.spec.genKind,
      ready: pf.problems.length === 0 && !busy,
      busy,
      problems: pf.problems,
      units: pf.estimate.units,
      total: pf.estimate.total,
      unpriced: pf.estimate.unpriced,
    })
  }

  const total = {
    amount: Math.round(items.reduce((s, it) => s + (it.total ?? 0), 0) * 1e6) / 1e6,
    unpriced: items.filter((it) => it.unpriced).length,
    ready: items.filter((it) => it.ready).length,
    blocked: items.filter((it) => !it.ready && !it.busy).length,
    busy: items.filter((it) => it.busy).length,
  }
  return { nodes: items, total, budgetGuard: await budgetGuard(canvas.projectId) }
}
