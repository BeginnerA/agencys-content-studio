import { and, asc, eq, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { assets, pipelineRuns, pipelineSteps, type Asset, type PipelineRun, type PipelineStep } from '../../db/schema'
import { stepDeps } from '../../pipeline/dag'
import { templateForRun } from '../../pipeline/loader'
import type { Template } from '../../pipeline/types'
import { readTextAsset } from '../storage'
import { isEasyChainRun } from '../../pipeline/chain'
import { EASY_CHAIN_REWORK_DENIED_MESSAGE } from '../easy-chain-retire'
import { stepDisplayTitle } from '../creation-chat/agent-tool-schemas'
import { WorkbenchError, WORKBENCH_ACTIONS, getRunOrThrow, getStepOrThrow, outputIdsOf, type ShotSpec } from './helpers'

export interface StoryboardSource {
  asset: Asset
  shots: ShotSpec[]
  /** 原始 JSON（保形态回写：裸数组 / {shots:[]}） */
  parsed: unknown
}

// ---------- 公共校验 ----------

/**
 * 返修通用校验（决策表）：
 * run ∈ {completed, failed}（活跃 400 / cancelled 提示续跑）；目标步骤 ∈ {succeeded, failed}；
 * 该 run 内除目标步骤外无 failed（失败收敛先于执行，否则重跑必失败）。
 *
 * opts.allowGatePause：审阅闸门暂停放行。当 run 与「目标步」同时停在 waiting_input（人工暂停、
 * 引擎空闲）时，本步正处于审阅闸——放行对挂闸步的单镜重出与选片（两者都不越批准链：
 * 重出只重跑目标镜并单独计费，选片只改写 output 指向）。改词/重合成/级联等价仍走默认门禁
 * （闸门下保持锁定），避免破坏轻松创作批准链与误触下游付费步。
 */
export async function assertRepairable(
  runId: number,
  stepKey: string,
  allowActions?: string[],
  opts?: { allowGatePause?: boolean },
): Promise<{ run: PipelineRun; step: PipelineStep; gatePause: boolean }> {
  const run = await getRunOrThrow(runId)
  if (isEasyChainRun(run)) throw new WorkbenchError('easy_retired', EASY_CHAIN_REWORK_DENIED_MESSAGE, 410)
  if (run.status === 'cancelled') {
    throw new WorkbenchError('run_cancelled', 'run 已取消，请走「断点续跑」创建续跑 run')
  }
  if (run.status === 'running' || run.status === 'queued') {
    throw new WorkbenchError('run_active', `run 正在执行/排队（${run.status}），请等待收敛后再操作`)
  }
  // 未申请闸门放行的入口：waiting_input 一律视为活跃（与历史语义逐字一致，不额外读步骤行）
  if (run.status === 'waiting_input' && opts?.allowGatePause !== true) {
    throw new WorkbenchError('run_active', `run 正在执行/排队（${run.status}），请等待收敛后再操作`)
  }
  const step = await getStepOrThrow(runId, stepKey)
  // 闸门暂停态：run 与本步同时 waiting_input = 本步持有审阅闸；否则（如闸门在别的步）仍视为活跃
  const gatePause = run.status === 'waiting_input' && step.status === 'waiting_input'
  if (run.status === 'waiting_input' && !gatePause) {
    throw new WorkbenchError('run_active', `run 正在执行/排队（${run.status}），请等待收敛后再操作`)
  }
  if (!gatePause && run.status !== 'completed' && run.status !== 'failed') {
    throw new WorkbenchError('bad_status', `run 状态 ${run.status} 不支持返修`)
  }
  if (!gatePause && step.status !== 'succeeded' && step.status !== 'failed') {
    throw new WorkbenchError('bad_step_status', `步骤「${stepDisplayTitle(step.title, stepKey)}」状态为 ${step.status}，仅 succeeded/failed 可返修`)
  }
  if (allowActions && !allowActions.includes(step.actionKey)) {
    throw new WorkbenchError('bad_action', `步骤「${stepDisplayTitle(step.title, stepKey)}」不支持此操作`, 400, [step.actionKey])
  }
  const rows = await db
    .select({ id: pipelineSteps.id, status: pipelineSteps.status, stepKey: pipelineSteps.stepKey, title: pipelineSteps.title })
    .from(pipelineSteps)
    .where(eq(pipelineSteps.runId, runId))
  const others = rows.filter((r) => r.status === 'failed' && r.id !== step.id)
  if (others.length > 0) {
    throw new WorkbenchError(
      'other_failed',
      `存在其他失败步骤（${others.map((r) => stepDisplayTitle(r.title, r.stepKey)).join('、')}），请先修复后再操作`,
      400,
      others.map((r) => r.stepKey),
    )
  }
  return { run, step, gatePause }
}

/** 模板步骤图（run 快照优先，缺失/损坏 → null；与引擎执行图同源，避免快照漂移） */
function chainTemplate(run: PipelineRun): { template: Template; orderByKey: Map<string, number> } | null {
  try {
    const template = templateForRun(run)
    return { template, orderByKey: new Map(template.steps.map((s, i) => [s.key, i] as const)) }
  } catch {
    return null
  }
}

/** 级联评估用到的最小步骤行形态：写闸与读模型共用同一份行集合，避免逐目标二次读表 */
export interface CascadeStepRow {
  id: number
  status: string
  stepKey: string
  title: string | null
}

/**
 * 模板依赖图（快照优先，与引擎执行图同源）：一次解析同时建正向 children（依赖 → 下游）与
 * 反向 depsOf（步骤 → 依赖），下游闭包与上游闭包复用同一份，杜绝逐目标重复解析快照。
 */
interface ChainGraph {
  template: Template
  orderByKey: Map<string, number>
  children: Map<string, string[]>
  depsOf: Map<string, string[]>
}

function resolveChainGraph(run: PipelineRun): ChainGraph | null {
  const g = chainTemplate(run)
  if (!g) return null
  const { template, orderByKey } = g
  const children = new Map<string, string[]>()
  const depsOf = new Map<string, string[]>()
  for (const def of template.steps) {
    const deps = stepDeps(def, template, orderByKey)
    depsOf.set(def.key, deps)
    for (const dep of deps) {
      const arr = children.get(dep) ?? []
      arr.push(def.key)
      children.set(dep, arr)
    }
  }
  return { template, orderByKey, children, depsOf }
}

/** 下游闭包：target ∪ 传递下游（遍历顺序与历史实现一致，避免级联清单漂移） */
function chainKeysOf(g: ChainGraph, targetKey: string): string[] | null {
  if (!g.orderByKey.has(targetKey)) return null
  const chain = new Set<string>([targetKey])
  const stack = [targetKey]
  while (stack.length) {
    const k = stack.pop()!
    for (const c of g.children.get(k) ?? []) if (!chain.has(c)) (chain.add(c), stack.push(c))
  }
  return [...chain]
}

/** 上游闭包：target 的传递依赖（不含自身） */
function upstreamKeysOf(g: ChainGraph, targetKey: string): string[] | null {
  if (!g.orderByKey.has(targetKey)) return null
  const up = new Set<string>()
  const stack = [targetKey]
  while (stack.length) {
    const k = stack.pop()!
    for (const dep of g.depsOf.get(k) ?? []) if (!up.has(dep)) (up.add(dep), stack.push(dep))
  }
  up.delete(targetKey)
  return [...up]
}

/**
 * 级联集合：目标步 ∪ 传递下游（对 stepDeps 建反向图后自 target 的可达闭包）。
 * 与 assertRepairable 单步重跑的关键差异：这里主动把下游 failed 步纳入待重置集合，
 * 从而消解引擎「失败收敛先于执行」约束（重置后 run 内不再有 failed，startRun 从 target 依次重做）。
 * target 不在模板内 / 快照损坏 → null。
 */
export function computeChainKeys(run: PipelineRun, targetKey: string): string[] | null {
  const g = resolveChainGraph(run)
  return g ? chainKeysOf(g, targetKey) : null
}

/** 目标的传递上游闭包（不含 target 自身）：级联重跑要求这些步全部终态非 failed，否则 target 不会就绪 */
export function computeUpstreamKeys(run: PipelineRun, targetKey: string): string[] | null {
  const g = resolveChainGraph(run)
  return g ? upstreamKeysOf(g, targetKey) : null
}

/**
 * 级联返修的纯评估体（读写同真源）：入参是已加载的事实——run 行、目标步行、该 run 全部步骤行、
 * 已解析的级联闭包与上游闭包；出参只是判定，不读库、不抛错。
 * 判定顺序与写闸逐位一致：run 态 → 链身份 → 本步态 → 图解析 → 级联范围外 failed → 上游就绪。
 * reason 取值集合 = 写闸码集合：ok / run_active / run_cancelled / bad_status / easy_retired /
 * bad_step_status / bad_chain / other_failed / upstream_not_ready。
 */
export interface CascadeVerdict {
  ok: boolean
  reason: string
  /** other_failed / upstream_not_ready 时给出涉事步骤键（写闸据此拼拒绝 detail 与 keys） */
  detailKeys?: string[]
}

/** 级联判定的 run 级段（与目标步无关，同一 run 的每个目标同判） */
export function evaluateCascadeRunGate(run: PipelineRun): CascadeVerdict {
  if (run.status === 'running' || run.status === 'queued' || run.status === 'waiting_input') {
    return { ok: false, reason: 'run_active' }
  }
  if (run.status === 'cancelled') {
    return { ok: false, reason: 'run_cancelled' }
  }
  if (run.status !== 'completed' && run.status !== 'failed') {
    return { ok: false, reason: 'bad_status' }
  }
  // 轻松创作批准链已退场：历史 easy run 的级联重跑（预览与执行同走本闸）会在恢复 queued 后重新提交
  // 供应商任务，属真实花费；旧口径「failed 表示批准链未跑完、级联救援只是完成既定方案故放行」随会话
  // 通道下线而失效，不再按 run 状态或任务受理状态分档放行。链身份真源见 pipeline/chain.ts 的 isEasyChainRun。
  if (isEasyChainRun(run)) {
    return { ok: false, reason: 'easy_retired' }
  }
  return { ok: true, reason: 'ok' }
}

/** 级联判定的目标级段：本步态 → 图解析 → 级联范围外 failed → 上游就绪 */
export function evaluateCascadeTarget(
  step: CascadeStepRow,
  rows: CascadeStepRow[],
  chainKeys: string[] | null,
  upstreamKeys: string[],
): CascadeVerdict {
  if (step.status !== 'succeeded' && step.status !== 'failed') {
    return { ok: false, reason: 'bad_step_status' }
  }
  if (!chainKeys) {
    return { ok: false, reason: 'bad_chain' }
  }
  const chain = new Set(chainKeys)
  const outsideFailed = rows.filter((r) => r.status === 'failed' && !chain.has(r.stepKey))
  if (outsideFailed.length > 0) {
    return { ok: false, reason: 'other_failed', detailKeys: outsideFailed.map((r) => r.stepKey) }
  }
  const statusByKey = new Map(rows.map((r) => [r.stepKey, r.status] as const))
  const badUpstream = upstreamKeys.filter((k) => {
    const st = statusByKey.get(k)
    return st !== 'succeeded' && st !== 'skipped'
  })
  if (badUpstream.length > 0) {
    return { ok: false, reason: 'upstream_not_ready', detailKeys: badUpstream }
  }
  return { ok: true, reason: 'ok' }
}

/** 全段合成判定（单目标只读变体用）：run 级段先于目标级段，与写闸顺序一致 */
export function evaluateCascadeRepairable(
  run: PipelineRun,
  step: CascadeStepRow,
  rows: CascadeStepRow[],
  chainKeys: string[] | null,
  upstreamKeys: string[],
): CascadeVerdict {
  const runGate = evaluateCascadeRunGate(run)
  return runGate.ok ? evaluateCascadeTarget(step, rows, chainKeys, upstreamKeys) : runGate
}

/**
 * 级联拒绝的 HTTP 事实（码 → status + 中文文案）：文案与 status 沿用写闸原句，已被探针当硬契约钉住，
 * 改字即红；读模型只下发 reason，不复述文案，避免两侧各写一份措辞。
 * rows 提供涉事步骤的标题（与历史实现同源：按步骤行 title 内插显示名）。
 */
function cascadeError(run: PipelineRun, step: CascadeStepRow | null, rows: CascadeStepRow[], verdict: CascadeVerdict): WorkbenchError {
  const keys = verdict.detailKeys ?? []
  const titleOf = (k: string): string => stepDisplayTitle(rows.find((r) => r.stepKey === k)?.title, k)
  switch (verdict.reason) {
    case 'run_active':
      return new WorkbenchError('run_active', `run 正在执行/排队（${run.status}），请等待收敛后再操作`)
    case 'run_cancelled':
      return new WorkbenchError('run_cancelled', 'run 已取消，请走「断点续跑」创建续跑 run')
    case 'bad_status':
      return new WorkbenchError('bad_status', `run 状态 ${run.status} 不支持级联重跑`)
    case 'easy_retired':
      return new WorkbenchError('easy_retired', '所属运行来自已下线的轻松创作批准链，不再提供级联重跑；历史产物可在运行详情与素材库查看', 410)
    case 'bad_step_status': {
      const target = step!
      return new WorkbenchError(
        'bad_step_status',
        `步骤「${stepDisplayTitle(target.title, target.stepKey)}」状态为 ${target.status}，仅 succeeded/failed 可级联重跑`,
      )
    }
    case 'other_failed':
      return new WorkbenchError(
        'other_failed',
        `存在级联范围外的失败步骤（${keys.map(titleOf).join('、')}），请改从该步骤起级联或先修复后再操作`,
        400,
        keys,
      )
    case 'upstream_not_ready':
      return new WorkbenchError('upstream_not_ready', `上游步骤（${keys.map(titleOf).join('、')}）未成功，请改从更早步骤起级联`, 400, keys)
    case 'bad_chain':
    default:
      return new WorkbenchError('bad_chain', '无法解析模板依赖图（模板快照缺失或步骤不在模板内）')
  }
}

/**
 * 级联重跑写门禁（新语义，不改 assertRepairable）：
 * 轻松创作批准链 run 一律先 410 easy_retired 拒绝；其余 run ∈ {completed, failed}；
 * 目标步 ∈ {succeeded, failed}；级联集合外无 failed；目标全部传递上游 ∈ {succeeded, skipped}。
 * 判定本体在 evaluateCascade* 纯函数里（与只读变体、目标集聚合同源），本函数只负责按 reason 抛错。
 * 返回级联 stepKey 集合（含目标），供 reset 层逐重置。
 */
export async function assertChainRepairable(
  runId: number,
  stepKey: string,
): Promise<{ run: PipelineRun; step: PipelineStep; chainKeys: string[] }> {
  const run = await getRunOrThrow(runId)
  const runGate = evaluateCascadeRunGate(run)
  if (!runGate.ok) throw cascadeError(run, null, [], runGate)
  const step = await getStepOrThrow(runId, stepKey)
  const rows = await db
    .select({ id: pipelineSteps.id, status: pipelineSteps.status, stepKey: pipelineSteps.stepKey, title: pipelineSteps.title })
    .from(pipelineSteps)
    .where(eq(pipelineSteps.runId, runId))
  const graph = resolveChainGraph(run)
  const chainKeys = graph ? chainKeysOf(graph, stepKey) : null
  const upstreamKeys = graph ? (upstreamKeysOf(graph, stepKey) ?? []) : []
  const verdict = evaluateCascadeTarget(step, rows, chainKeys, upstreamKeys)
  if (!verdict.ok) throw cascadeError(run, step, rows, verdict)
  return { run, step, chainKeys: chainKeys! }
}

/** 单个目标的级联返修目标视图（读模型下发前端：入口显隐与拒绝原因都以此为准，前端不再自算范围规则） */
export interface CascadeTarget {
  stepKey: string
  allowed: boolean
  /** 拒绝码集合见 evaluateCascadeRepairable；allowed=true 时恒为 'ok' */
  reason: string
  /** 该目标的级联闭包（含自身）；模板图解析不出 → 空数组 */
  chainKeys: string[]
  /** 该目标在模板图里是否真有下游（末步 false：级联语义是连带下游重做，前端对末步有意更严） */
  hasDownstream: boolean
  title: string
}

export interface CascadeTargetsView {
  /** 批准链退场标记：true 时 targets 逐条 reason 必为 easy_retired，前端整体隐藏级联入口即可 */
  chainRetired: boolean
  /** 覆盖该 run 的每个步骤键（含模板里有但行未落的步、含非终态步），不按状态预筛 */
  targets: CascadeTarget[]
}

/**
 * 级联可返修目标集（只读聚合）：run 行读一次、步骤行读一次、模板图解析一次，
 * 全部目标复用同一份事实评估——与 assertChainRepairable 的判定逐位同序，故读写两侧口径不可能分叉。
 * run 不存在 → chainRetired=false 且 targets 为空（读模型宽容降级，不抛）。
 */
export async function computeCascadeTargets(runId: number): Promise<CascadeTargetsView> {
  const runRows = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId)).limit(1)
  const run = runRows[0]
  if (!run) return { chainRetired: false, targets: [] }
  const rows = await db
    .select({ id: pipelineSteps.id, status: pipelineSteps.status, stepKey: pipelineSteps.stepKey, title: pipelineSteps.title })
    .from(pipelineSteps)
    .where(eq(pipelineSteps.runId, runId))
    .orderBy(asc(pipelineSteps.seq))
  const graph = resolveChainGraph(run)
  const runGate = evaluateCascadeRunGate(run)
  // 模板声明但行未落的步骤也入清单：按 pending 参与判定（与画布节点的状态兜底同口径）
  const known = new Set(rows.map((r) => r.stepKey))
  const facts: CascadeStepRow[] = [...rows]
  if (graph) {
    for (const def of graph.template.steps) {
      if (!known.has(def.key)) facts.push({ id: 0, status: 'pending', stepKey: def.key, title: def.title })
    }
  }
  const targets: CascadeTarget[] = []
  for (const row of facts) {
    const chainKeys = graph ? chainKeysOf(graph, row.stepKey) : null
    const upstreamKeys = graph ? (upstreamKeysOf(graph, row.stepKey) ?? []) : []
    const verdict = runGate.ok ? evaluateCascadeTarget(row, facts, chainKeys, upstreamKeys) : runGate
    targets.push({
      stepKey: row.stepKey,
      allowed: verdict.ok,
      reason: verdict.reason,
      chainKeys: chainKeys ?? [],
      hasDownstream: (chainKeys?.length ?? 0) > 1,
      title: stepDisplayTitle(row.title, row.stepKey),
    })
  }
  return { chainRetired: isEasyChainRun(run), targets }
}

/**
 * 级联返修只读判定版（单目标，形状对齐 checkRepairable）：不抛错 → { ok, reason, chainKeys }。
 * reason 是拒绝码而非文案（文案归写闸与前端词表）；run 或该步不存在 → reason 'not_found'。
 * 直接复用 computeCascadeTargets，保证与目标集聚合、写闸三者同一份判定。
 */
export async function checkChainRepairable(
  runId: number,
  stepKey: string,
): Promise<{ ok: boolean; reason: string; chainKeys: string[] }> {
  const { targets } = await computeCascadeTargets(runId)
  const hit = targets.find((t) => t.stepKey === stepKey)
  return hit ? { ok: hit.allowed, reason: hit.reason, chainKeys: hit.chainKeys } : { ok: false, reason: 'not_found', chainKeys: [] }
}

/** 只读判定版（shot-board 用）：不抛错 → { ok, reason } */
export async function checkRepairable(
  runId: number,
  stepKey: string,
  allowActions?: string[],
): Promise<{ ok: boolean; reason: string | null; keys?: string[] }> {
  try {
    await assertRepairable(runId, stepKey, allowActions)
    return { ok: true, reason: null }
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : '校验失败',
      ...(err instanceof WorkbenchError && err.keys?.length ? { keys: err.keys } : {}),
    }
  }
}

/**
 * 审阅闸门暂停判定（单一真源，与 assertRepairable 的 gatePause 同口径）：
 * run 与本步同时停在 waiting_input 且本步为工作台类步（ai_image/ai_video）→ 本步正持有审阅闸，
 * 允许逐镜重出与版本选用（不放开改词/重合成等其余操作）。shot-board 据此下发 gate_regenerate 标志。
 */
export function isGateReviewStep(run: PipelineRun, step: PipelineStep): boolean {
  return run.status === 'waiting_input' && step.status === 'waiting_input' && WORKBENCH_ACTIONS.includes(step.actionKey)
}

/** 分镜源定位：目标步骤 input.shots[0] → 分镜资产（产出侧最新优先）→ JSON 解析（裸数组 / {shots:[]}） */
export async function resolveStoryboardSource(run: PipelineRun, step: PipelineStep): Promise<StoryboardSource> {
  let input: Record<string, unknown> | null = null
  if (step.input) {
    try {
      input = JSON.parse(step.input) as Record<string, unknown>
    } catch {
      input = null
    }
  }
  const shotsRef = input?.['shots']
  const sbAssetId = Array.isArray(shotsRef) ? Number(shotsRef[0]) : NaN
  if (!Number.isInteger(sbAssetId) || sbAssetId <= 0) {
    throw new WorkbenchError('no_storyboard', '当前步骤无分镜输入（input.shots），无法定位分镜源')
  }
  const rows = await db
    .select()
    .from(assets)
    .where(and(eq(assets.id, sbAssetId), isNull(assets.deletedAt)))
    .limit(1)
  const asset = rows[0]
  if (!asset) throw new WorkbenchError('no_storyboard', `分镜资产 #${sbAssetId} 不存在或已删除`)
  // 编辑后生效来源：产出步骤当前输出中的最新分镜（input.shots 快照滞后于工作台编辑）
  const srcAsset = await latestStoryboardOf(asset, run)
  let raw: string
  try {
    raw = await readTextAsset(srcAsset.id)
  } catch (err) {
    throw new WorkbenchError('bad_storyboard', `分镜资产读取失败：${(err as Error).message}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    throw new WorkbenchError('bad_storyboard', `分镜 JSON 解析失败：${(err as Error).message}`)
  }
  const arr = Array.isArray(parsed) ? parsed : (parsed as { shots?: unknown }).shots
  if (!Array.isArray(arr)) throw new WorkbenchError('bad_storyboard', '分镜内容缺 shots 数组')
  const shots: ShotSpec[] = []
  for (const s of arr) {
    if (!s || typeof s !== 'object') continue
    const o = s as Record<string, unknown>
    if (typeof o['id'] !== 'string' || !o['id']) continue
    shots.push(o as ShotSpec)
  }
  if (shots.length === 0) throw new WorkbenchError('bad_storyboard', '分镜内容无有效镜头（缺 id）')
  return { asset: srcAsset, shots, parsed }
}

/** 产出步骤溯源：分镜资产 stepId → 步骤行（runId 一致性校验） */
export async function findProducerStep(asset: Asset, run: PipelineRun): Promise<PipelineStep | null> {
  if (asset.stepId == null) return null
  const rows = await db.select().from(pipelineSteps).where(eq(pipelineSteps.id, asset.stepId)).limit(1)
  const step = rows[0]
  if (!step || step.runId !== run.id) return null
  return step
}

/**
 * 最新分镜定位：产出步骤当前输出中的 storyboard 资产优先（工作台编辑保位替换后为最新）；
 * 无溯源（续跑复用）或输出中无可辨识分镜时回退输入引用资产。
 */
async function latestStoryboardOf(asset: Asset, run: PipelineRun): Promise<Asset> {
  const producer = await findProducerStep(asset, run)
  if (!producer) return asset
  for (const id of outputIdsOf(producer)) {
    if (id === asset.id) continue
    const rows = await db
      .select()
      .from(assets)
      .where(and(eq(assets.id, id), isNull(assets.deletedAt)))
      .limit(1)
    const cand = rows[0]
    if (cand && cand.kind === 'text' && cand.purpose === 'storyboard') return cand
  }
  return asset
}
