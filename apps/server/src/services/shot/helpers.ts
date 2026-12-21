import { and, eq, inArray } from 'drizzle-orm'
import { db } from '../../db'
import { assets, pipelineRuns, pipelineSteps, type Asset, type PipelineRun, type PipelineStep } from '../../db/schema'
import { stepDisplayTitle } from '../creation-chat/agent-tool-schemas'

/** 工作台领域错误（路由层转 HTTP；status 默认 400，run/step 不存在用 404） */
export class WorkbenchError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number = 400,
    readonly keys?: string[],
  ) {
    super(message)
    this.name = 'WorkbenchError'
  }
}

/** 工作台类步骤（分镜编辑 / 单镜重生成 / 选片） */
export const WORKBENCH_ACTIONS = ['ai_image', 'ai_video']

/**
 * gen_task 归零重排队补丁（单一真源，取代各重生成入口的分叉写法）。
 * 引擎执行段以 `task.taskId ? 续轮询 : 重新提交` 决定第三方任务去向（见 ai-video.ts）：
 * - regen=true（强制重新生成：单镜重生成 / 单步全量重跑 / 级联重做 / 局部返修）→ 清空外部 task_id，
 *   令其真正重新提交。保留旧 task_id 会让「重生成」直接轮回变更前的旧第三方成片（假重生成：
 *   用户以为重出，实际拿回旧片），与 resetShotsForRework、ai-video「内容变更即清 task_id」同规则。
 * - regen=false（失败重试 / 断点续跑：复用已受理任务）→ 保留 task_id，续轮询避免二次提交扣费
 *   （与 tasks/:id/retry、runs/:id/resume、崩溃恢复的语义一致）。
 * 图片 / TTS 为同步适配器不用 task_id 轮询，清空无副作用；统一下发以保持单一真源。
 */
export function requeuePatch(
  regen: boolean,
  now: number,
): { status: 'pending'; attempts: 0; errorMsg: null; completedAt: null; updatedAt: number; taskId?: null } {
  return regen
    ? { status: 'pending', attempts: 0, errorMsg: null, completedAt: null, taskId: null, updatedAt: now }
    : { status: 'pending', attempts: 0, errorMsg: null, completedAt: null, updatedAt: now }
}

/** 分镜镜头（宽松形态：兼容裸数组与 {shots:[]}，与 ai-image 解析口径一致） */
export interface ShotSpec {
  id: string
  image_prompt?: string
  motion_prompt?: string
  duration?: number
  /** LLM 分镜实际口径（storyboard-ep 提示词 schema 用 duration_sec；编辑写入 duration 时同步） */
  duration_sec?: number
  /** 该镜配的台词句 id 数组（空数组 = 无台词镜；合成期音字对齐映射源，storyboard-ep v+1 产出） */
  lines?: string[]
  [k: string]: unknown
}

// ---------- 内部工具 ----------

export async function getRunOrThrow(runId: number): Promise<PipelineRun> {
  const rows = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId)).limit(1)
  const run = rows[0]
  if (!run) throw new WorkbenchError('not_found', `run ${runId} 不存在`, 404)
  return run
}

export async function getStepOrThrow(runId: number, stepKey: string): Promise<PipelineStep> {
  const rows = await db
    .select()
    .from(pipelineSteps)
    .where(and(eq(pipelineSteps.runId, runId), eq(pipelineSteps.stepKey, stepKey)))
    .limit(1)
  const step = rows[0]
  if (!step) throw new WorkbenchError('not_found', `步骤 ${stepDisplayTitle(null, stepKey)} 不存在`, 404, [stepKey])
  return step
}

/**
 * output 资产 → 镜头归属：资产自带 params.shotId 时直接归属；无镜头参数的复用产物（对象库图入步产物）
 * 按「output 与分镜保序对应」回填——出图动作逐镜按分镜序聚合产物，长度一致才说明是同一版分镜。
 * 显式归属先占位，保序回填只补剩余（避免把同镜的显式产物改挂到别的镜头）。
 */
export function outputShotAttribution(
  outIds: number[],
  byId: Map<number, Asset>,
  shots: Array<{ id: string }>,
): Map<number, string> {
  const attributed = new Map<number, string>()
  const taken = new Set<string>()
  for (const id of outIds) {
    const a = byId.get(id)
    const sid = a ? shotIdOfAsset(a) : null
    if (!sid) continue
    attributed.set(id, sid)
    taken.add(sid)
  }
  if (shots.length !== outIds.length) return attributed
  for (let i = 0; i < outIds.length; i++) {
    const id = outIds[i]!
    if (attributed.has(id)) continue
    const sid = shots[i]!.id
    if (taken.has(sid)) continue
    attributed.set(id, sid)
    taken.add(sid)
  }
  return attributed
}

/** output.asset_ids → 镜头选中映射（显式 shotId 优先、无参数复用产物按分镜序回填；同镜取首个命中） */
export async function selectedMapOf(
  step: PipelineStep,
  shots?: Array<{ id: string }>,
): Promise<{ outIds: number[]; selected: Map<string, number>; assetsById: Map<number, Asset> }> {
  const outIds = outputIdsOf(step)
  const selected = new Map<string, number>()
  const assetsById = new Map<number, Asset>()
  if (outIds.length > 0) {
    const rows = await db.select().from(assets).where(inArray(assets.id, outIds))
    for (const a of rows) assetsById.set(a.id, a)
    const entries: Array<[number, string]> = []
    if (shots) {
      entries.push(...outputShotAttribution(outIds, assetsById, shots))
    } else {
      for (const id of outIds) {
        const a = assetsById.get(id)
        const sid = a ? shotIdOfAsset(a) : null
        if (sid) entries.push([id, sid])
      }
    }
    for (const [assetId, sid] of entries) {
      if (!selected.has(sid)) selected.set(sid, assetId)
    }
  }
  return { outIds, selected, assetsById }
}

export function parseOutputJson(raw: string | null): Record<string, unknown> {
  if (!raw) return {}
  try {
    const p = JSON.parse(raw) as unknown
    if (p && typeof p === 'object' && !Array.isArray(p)) return p as Record<string, unknown>
  } catch {
    // 容错：按空对象处理
  }
  return {}
}

export function outputIdsOf(step: PipelineStep): number[] {
  return toIdArray(parseOutputJson(step.output)['asset_ids'])
}

/** output.reuse_by_shot 解析：镜头 → 对象库复用资产（非正整数 / 空镜头 id 丢弃） */
export function reuseByShotOf(step: PipelineStep): Map<string, number> {
  const raw = parseOutputJson(step.output)['reuse_by_shot']
  const out = new Map<string, number>()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [shotId, v] of Object.entries(raw as Record<string, unknown>)) {
    const id = Number(v)
    if (shotId.trim() && Number.isInteger(id) && id > 0) out.set(shotId, id)
  }
  return out
}

export function toIdArray(v: unknown): number[] {
  if (!Array.isArray(v)) return []
  return v.map(Number).filter((n) => Number.isInteger(n) && n > 0)
}

export function shotIdOfAsset(a: Asset): string | null {
  if (!a.params) return null
  try {
    const p = JSON.parse(a.params) as { shotId?: unknown }
    return typeof p.shotId === 'string' && p.shotId ? p.shotId : null
  } catch {
    return null
  }
}

export function sameIds(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** 闸门驳回意见：镜头级驳回只注入被点名的镜头，缺省镜头范围（整步驳回）注入本次全部重跑镜头；冻结计划（已批准提示词）不吸收驳回意见，保持重新规划语义。 */
export interface ReviewNote {
  note: string
  apply(prompt: string, shotId: string): string
}

export function reviewNoteOf(
  input: Record<string, unknown>,
  frozenPlan: boolean,
  log: (message: string) => void,
): ReviewNote {
  const review = input['_review'] as { decision?: string; note?: string; shots?: string[] } | undefined
  const note = !frozenPlan && review?.decision === 'reject' ? (review.note?.trim() ?? '') : ''
  const shots = new Set(Array.isArray(review?.shots) ? review.shots : [])
  if (note) log(shots.size > 0 ? `驳回意见仅注入点名镜头：${[...shots].join('、')}` : '驳回意见注入本次全部重跑镜头')
  return {
    note,
    apply: (prompt, shotId) =>
      note && (shots.size === 0 || shots.has(shotId)) ? `${prompt}\n审阅修改意见：${note}` : prompt,
  }
}

/** 分镜时长双口径读取：duration 优先，回退 duration_sec（LLM 原始分镜字段）；非法值 → null */
export function shotDurationSec(shot: object): number | null {
  const o = shot as { duration?: unknown; duration_sec?: unknown }
  for (const key of ['duration', 'duration_sec'] as const) {
    const v = o[key]
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v
  }
  return null
}
