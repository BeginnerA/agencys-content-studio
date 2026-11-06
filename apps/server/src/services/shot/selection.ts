import { and, eq, inArray } from 'drizzle-orm'
import { db } from '../../db'
import { assets, genTasks, pipelineRuns, pipelineSteps, type GenTask, type PipelineRun } from '../../db/schema'
import { WORKBENCH_ACTIONS, WorkbenchError, outputIdsOf, outputShotAttribution, parseOutputJson, reuseByShotOf, selectedMapOf, shotIdOfAsset, requeuePatch } from './helpers'
import { isCreationTemplate, recipeOf } from '../creation-chat/recipe'
import { checkBudget } from '../budget'
import { resolveUnitPrice } from '../usage'
import { assertRepairable, resolveStoryboardSource } from './inspect'
import { applyStoryboardEdits } from './edits'
import type { ShotEditItem } from './edits'
import { derivedReuseByShot } from './reuse-candidates'

export interface ShotPick {
  shot_id: string
  asset_id: number
}

// ---------- 单镜重生成 ----------

/**
 * 单镜重生成：校验 + 重置（task 保留 resultAssetId 作历史 / step pending / run queued）。
 * 路由层随后 engine.startRun——action 幂等段「succeeded 任务跳过」只重跑目标镜。
 *
 * 审阅闸门暂停（gatePause）：run 与本步同时停在 waiting_input 时——
 * ① 同提示词重出：不改分镜、不越批准链，所有模板放行；
 * ② 改词重生成（edits，仅 image_prompt/motion_prompt）：分镜是提示词唯一事实源，仅非轻松创作
 *   （drama 等）模板放行——轻松创作对白 prompt 由批准方案 compileDialogueShot 编译，工作台改词
 *   既进不了 prompt 也绕过费用批准链，硬拒并引导回会话重批；
 * duration 闸门期禁改（配音/字幕已按原时长生成，需回工作台整链返修）。
 * 两种重出均补一次服务端预算门禁（与断点续跑/会话返修同源 checkBudget）。
 */
export async function resetShotForRegenerate(
  runId: number,
  stepKey: string,
  shotId: string,
  edits?: Pick<ShotEditItem, 'image_prompt' | 'motion_prompt'>,
): Promise<{ runId: number; taskId: number }> {
  if (typeof shotId !== 'string' || !shotId) throw new WorkbenchError('bad_shot', 'shot_id 非法')
  const { run, step, gatePause } = await assertRepairable(runId, stepKey, WORKBENCH_ACTIONS, { allowGatePause: true })
  const hasEdits = !!(edits && (edits.image_prompt !== undefined || edits.motion_prompt !== undefined))
  // 轻松创作批准链：常规（已完成/失败）额外生成仍须回会话费用确认通道；
  // 但审阅闸门暂停下的「同提示词单镜重出」不改分镜、不越批准链（ai_image 参数变化守卫不触发），
  // 属审阅环节内正当操作，放行。
  if (isCreationTemplate(run.templateKey) && !gatePause) {
    throw new WorkbenchError('creation_confirmation_required', '额外镜头生成需复制需求并确认新方案；失败恢复请回轻松创作', 409)
  }
  // 闸门期改词重生成：轻松创作硬拒（批准链冻结 prompt，改词只允许回会话重新批准方案）
  if (gatePause && hasEdits && isCreationTemplate(run.templateKey)) {
    throw new WorkbenchError(
      'creation_prompt_locked',
      '轻松创作批准的提示词由批准方案编译生成，工作台不可修改；请在闸门点「驳回」后回轻松创作会话改需求并重新批准',
      409,
    )
  }

  const tasks = await db
    .select()
    .from(genTasks)
    .where(and(eq(genTasks.runId, runId), eq(genTasks.stepId, step.id)))
  let target: GenTask | null = null
  for (const t of tasks) {
    try {
      const p = JSON.parse(t.params) as { shotId?: string }
      if (p.shotId === shotId) {
        target = t
        break
      }
    } catch {
      // 参数损坏行跳过
    }
  }
  if (!target) throw new WorkbenchError('no_task', `镜头 ${shotId} 无对应生成任务`)

  // 闸门重出前服务端预算门禁：按单张图计费，超限即拦（未知价 → 不拦，客户端确认已提示重新计费）
  if (gatePause) {
    const cost = await estimateGateRerollCost(run, target)
    if (cost !== null) {
      const budget = await checkBudget({ projectId: run.projectId, estimatedCost: cost })
      if (budget) throw new WorkbenchError(budget.code, budget.message, 409)
    }
  }

  // 闸门期改词重生成：先写分镜新版本（校验失败则整体不动作），重跑时 ai_image 幂等段
  // 对未成功任务同步新 prompt（requeuePatch 已归零 attempts → 必进队列重新提交）
  if (gatePause && hasEdits) {
    await applyStoryboardEdits(runId, stepKey, [{ shot_id: shotId, ...edits }], { allowGatePause: true })
  }

  const now = Date.now()
  // 单镜重生成（用户点“重出该镜”）→ regen=true 清外部 task_id，令引擎重新提交而非续轮询旧成片（requeuePatch 单一真源，
  // 与 resetStepForRerun / resetChainForRerun / 同规则）；失败重试/续跑保留 task_id 的语义在本入口不适用。
  await db
    .update(genTasks)
    .set(requeuePatch(true, now))
    .where(eq(genTasks.id, target.id))
  await db
    .update(pipelineSteps)
    .set({ status: 'pending', error: null, completedAt: null, updatedAt: now })
    .where(eq(pipelineSteps.id, step.id))
  await db
    .update(pipelineRuns)
    .set({ status: 'queued', error: null, completedAt: null, currentStepKey: null, updatedAt: now })
    .where(eq(pipelineRuns.id, run.id))
  return { runId: run.id, taskId: target.id }
}

/**
 * 审阅闸门单镜重出的费用估算（一张图）：轻松创作取批准实例单价，否则按任务供应商/型号解析当前单价；
 * 未知（无快照价且解析不出）→ null，调用方据此跳过预算拦截（不臆造成费用）。
 */
async function estimateGateRerollCost(run: PipelineRun, task: GenTask): Promise<number | null> {
  try {
    const recipe = recipeOf(run)
    if (recipe) return recipe.endpoints.image?.unitPrice ?? null
    return await resolveUnitPrice({ kind: 'image', unit: 'image', provider: task.provider, model: task.model })
  } catch {
    return null
  }
}

// ---------- 多版本选片 / 选镜 ----------

/**
 * 选片/选镜：picks 校验 + 改写 output.asset_ids（分镜序保序；子集语义 = 未列入的镜头剔除）。
 * reset=true → 恢复全量最新（分镜序 × 每镜采用产物）。不触发执行。
 *
 * 审阅闸门暂停下同样可用（allowGatePause）：选片只改写 output 指向、不建任务不计费，
 * 用户需要在批准前逐镜比对改用哪张既有产物；生成类操作仍在闸门下锁死。
 */
export async function applyShotSelection(
  runId: number,
  stepKey: string,
  opts: { picks?: ShotPick[]; reset?: boolean },
): Promise<{ assetIds: number[] }> {
  const { run, step } = await assertRepairable(runId, stepKey, WORKBENCH_ACTIONS, { allowGatePause: true })
  const src = await resolveStoryboardSource(run, step)

  const tasks = await db
    .select()
    .from(genTasks)
    .where(and(eq(genTasks.runId, runId), eq(genTasks.stepId, step.id)))
  const taskIds = new Set(tasks.map((t) => t.id))
  // 续跑继承产物：succeeded 任务的 resultAssetId 可指向旧 run 资产（其行 task_id 仍属旧任务）。
  // board 版本组已按引用并入这类资产（展示可选）→ 校验同口径放行，否则合并全量 picks 时
  // 未被动过的复用镜会把整单改选拦死在「不属于该步骤生成任务」（仅限本步任务的当前产物，不放宽到任意跨 run 资产）。
  const carriedResultIds = new Set(
    tasks.filter((t) => t.status === 'succeeded' && t.resultAssetId != null).map((t) => t.resultAssetId as number),
  )
  const shotOrder = new Map(src.shots.map((s, i) => [s.id, i]))
  const kindNeed = step.actionKey === 'ai_video' ? 'video' : 'image'

  // 当前 output 的资产归属：无镜头参数的复用产物（对象库图）按分镜序回填，
  // 与工作台读侧同一口径——「换回当前在用的那张」不需要任务/项目溯源也成立。
  const outIds = outputIdsOf(step)
  const outRows = outIds.length ? await db.select().from(assets).where(inArray(assets.id, outIds)) : []
  const outById = new Map(outRows.map((a) => [a.id, a]))
  const outputShotById = outputShotAttribution(outIds, outById, src.shots)
  // 库内定妆照候选（与生成同源）：老 run 无复用记录时，切回库里那张仍须放行
  const derivedReuse = await derivedReuseByShot(run, step, src.shots)

  let nextIds: number[]
  if (opts.reset) {
    // 恢复全量最新：分镜序 × 每镜任务产物；无任务的复用镜沿用当前 output 归属，避免把库内资产剔除
    const taskByShotId = new Map<string, GenTask>()
    for (const t of tasks) {
      try {
        const p = JSON.parse(t.params) as { shotId?: string }
        if (p.shotId && !taskByShotId.has(p.shotId)) taskByShotId.set(p.shotId, t)
      } catch {
        // 跳过
      }
    }
    const { selected: currentByShotId } = await selectedMapOf(step, src.shots)
    nextIds = []
    for (const s of src.shots) {
      const t = taskByShotId.get(s.id)
      const id = t?.resultAssetId ?? currentByShotId.get(s.id)
      if (id != null) nextIds.push(id)
    }
  } else {
    const picks = opts.picks
    if (!Array.isArray(picks) || picks.length === 0) {
      throw new WorkbenchError('bad_picks', 'picks 需为非空数组（或 reset=true）')
    }
    const seen = new Set<string>()
    const rows: Array<{ shotId: string; assetId: number }> = []
    for (const p of picks) {
      if (!p || typeof p.shot_id !== 'string' || !p.shot_id) throw new WorkbenchError('bad_picks', 'shot_id 非法')
      if (!Number.isInteger(p.asset_id) || p.asset_id <= 0) throw new WorkbenchError('bad_picks', `镜头 ${p.shot_id} asset_id 非法`)
      if (seen.has(p.shot_id)) throw new WorkbenchError('bad_picks', `镜头 ${p.shot_id} 重复提交`)
      seen.add(p.shot_id)
      if (!shotOrder.has(p.shot_id)) throw new WorkbenchError('unknown_shot', `镜头 ${p.shot_id} 不在分镜中`)
      rows.push({ shotId: p.shot_id, assetId: p.asset_id })
    }
    // 资产级校验矩阵（一次查询）
    const assetRows = await db.select().from(assets).where(inArray(assets.id, rows.map((r) => r.assetId)))
    const byId = new Map(assetRows.map((a) => [a.id, a]))
    for (const r of rows) {
      const a = byId.get(r.assetId)
      if (!a) throw new WorkbenchError('bad_asset', `资产 #${r.assetId} 不存在`)
      if (a.deletedAt) throw new WorkbenchError('bad_asset', `资产 #${r.assetId} 已删除`)
      if (a.kind !== kindNeed) throw new WorkbenchError('bad_asset', `资产 #${r.assetId} 类型不符（需 ${kindNeed}）`)
      // 当前 output 在册资产：按输出归属校验镜头后放行（含跨项目对象库复用图——它们没有本步任务/项目溯源）
      const outputShotId = outputShotById.get(r.assetId)
      if (outputShotId !== undefined) {
        if (outputShotId !== r.shotId) throw new WorkbenchError('bad_asset', `资产 #${r.assetId} 与镜头 ${r.shotId} 不匹配`)
        continue
      }
      // 复用候选记录（output.reuse_by_shot）：引擎/上一次改选登记过的对象库资产——即使当前未指向
      // 也允许切回（库内图无项目/任务溯源，不登记就永远过不了下面的校验）
      if (reuseByShotOf(step).get(r.shotId) === r.assetId) continue
      if (derivedReuse.get(r.shotId) === r.assetId) continue
      if (a.projectId !== run.projectId) throw new WorkbenchError('bad_asset', `资产 #${r.assetId} 不属于本项目`)
      if (shotIdOfAsset(a) !== r.shotId) throw new WorkbenchError('bad_asset', `资产 #${r.assetId} 与镜头 ${r.shotId} 不匹配`)
      if (a.taskId != null) {
        if (!taskIds.has(a.taskId) && !carriedResultIds.has(r.assetId)) throw new WorkbenchError('bad_asset', `资产 #${r.assetId} 不属于该步骤生成任务`)
      } else if (a.stepId !== step.id || a.runId !== run.id) {
        // 上传资产（taskId=null）：须为本步骤本 run 的入库行
        throw new WorkbenchError('bad_asset', `资产 #${r.assetId} 不属于该步骤上传资产`)
      }
    }
    // 分镜序保序（picks 提交序忽略）
    rows.sort((x, y) => shotOrder.get(x.shotId)! - shotOrder.get(y.shotId)!)
    nextIds = rows.map((r) => r.assetId)
  }

  // 复用候选记录（output.reuse_by_shot）只增不减：先把改选前 output 里的对象库资产登记下来，
  // 再登记本次选中的对象库资产。否则从复用版切到任务版后，复用版失去任务/上传溯源与指向，
  // 版本画廊就再也切不回来了（引擎落库与工作台改选必须同口径）。
  const reuse = reuseByShotOf(step)
  for (const [assetId, shotId] of outputShotById) {
    const a = outById.get(assetId)
    if (a && a.taskId == null && a.stepId !== step.id) reuse.set(shotId, assetId)
  }
  const nextRows = nextIds.length ? await db.select().from(assets).where(inArray(assets.id, nextIds)) : []
  const nextById = new Map(nextRows.map((a) => [a.id, a] as const))
  for (const [assetId, shotId] of outputShotAttribution(nextIds, nextById, src.shots)) {
    const a = nextById.get(assetId)
    if (a && a.taskId == null && a.stepId !== step.id) reuse.set(shotId, assetId)
  }

  const out = parseOutputJson(step.output)
  await db
    .update(pipelineSteps)
    .set({
      output: JSON.stringify({ ...out, asset_ids: nextIds, ...(reuse.size > 0 ? { reuse_by_shot: Object.fromEntries(reuse) } : {}) }),
      updatedAt: Date.now(),
    })
    .where(eq(pipelineSteps.id, step.id))
  return { assetIds: nextIds }
}
