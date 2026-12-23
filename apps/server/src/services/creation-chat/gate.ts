import { and, eq } from 'drizzle-orm'
import { db } from '../../db'
import { creationMessages, pipelineRuns, pipelineSteps } from '../../db/schema'
import { engine } from '../../pipeline/engine'
import { isEasyChainRun } from '../../pipeline/chain'
import { CreationError, gateDecisionSchema } from './contract'
import { stepDisplayTitle } from './agent-tool-schemas'
import { creationWrite, sessionRow } from './store'
import { assertRecipeSources, recipeOf } from './recipe'
import { loadCreationProjection } from './projection'

/**
 * 审阅决策的批准链退场闸文案：与返修/重新合成写面同一下线事实，但本入口的动词是「审阅」，
 * 句式独立（会话侧统一以「轻松创作批准链已下线」起头，工作台侧以「所属运行来自已下线的轻松创作批准链」起头）。
 */
const GATE_RETIRED_MESSAGE = '轻松创作批准链已下线，历史会话不再受理审阅决策，仅可查看产物'

/**
 * 会话侧闸门决策代理（中途审阅暂停；专业模板自带 gate 与轻松创作审阅 run 共用，审阅变体模板由 YAML 声明）。
 * - 只接受本会话自己的 run（runId + 项目归属双校验）；不改引擎 gate 语义，仅前置校验 + 决策落库留痕
 * - 幂等：同 idempotencyKey 重复提交直接返回，不重复决策（决策消息记 requestKey）
 * - reject 缺省整阶段重做；携带 shotIds 时只重排被点名镜头的任务，其余镜头保留产物（计费风险由前端二次确认承担）
 * - 决策消息用 system 角色：进对话流展示（store 不过滤），但不混入后续规划的 LLM 消息上下文
 *   （planning 以 role != 'system' 选取 recent，与 initial_draft 同一先例）。
 * - 链身份退场闸：approve/reject 会驱动引擎续跑（再次调用图片/视频生成 = 真实付费写面），故对
 *   已下线批准链的 run 在一切写入之前 410。本入口与专业模板自带 gate 共用，闸只能按链身份真源
 *   pipeline/chain.ts 的 isEasyChainRun 收窄，不能整入口封死；禁止用模板名前缀等代理猜链型。
 */
export async function decideCreationGate(id: number, raw: unknown): Promise<void> {
  const request = gateDecisionSchema.parse(raw)
  const shotIds = request.shotIds ? [...new Set(request.shotIds)] : undefined
  const prepared = await creationWrite(async () => {
    const s = await sessionRow(id)
    if (!s.runId) throw new CreationError('no_run', '会话尚未开始制作，没有待审阅内容', 409)
    const [run] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, s.runId))
    if (!run || run.projectId !== s.projectId) throw new CreationError('bad_run', '制作记录归属异常，无法执行审阅决策', 409)
    if (isEasyChainRun(run)) throw new CreationError('easy_retired', GATE_RETIRED_MESSAGE, 410)
    const prior = await db.select().from(creationMessages)
      .where(and(eq(creationMessages.sessionId, id), eq(creationMessages.requestKey, request.idempotencyKey)))
    if (prior.length) return null
    const [step] = await db.select().from(pipelineSteps)
      .where(and(eq(pipelineSteps.runId, run.id), eq(pipelineSteps.stepKey, request.stepKey)))
    if (run.status !== 'waiting_input' || step?.status !== 'waiting_input') {
      throw new CreationError('not_waiting', `步骤「${stepDisplayTitle(null, request.stepKey)}」不在等待审阅状态（当前 ${run.status}），请刷新核对最新进度`, 409)
    }
    const recipe = recipeOf(run)
    const finalDialogue = recipe?.plan.performance === 'dialogue' && step.stepKey === 'compose'
    if (finalDialogue && request.decision === 'approve') {
      await assertRecipeSources(run, recipe)
      const projected = await loadCreationProjection(s, run, [step], [])
      if (!projected.progress.review?.videoId) throw new CreationError('delivery_missing', '本轮成片缺失或未通过对白技术检查，不能批准交付', 409)
    }
    return { runId: run.id, stepTitle: stepDisplayTitle(step.title, step.stepKey || request.stepKey), finalDialogue }
  })
  if (!prepared) return
  try {
    if (request.decision === 'approve') await engine.approveGate(prepared.runId, request.stepKey, { note: request.note })
    else await engine.rejectGate(prepared.runId, request.stepKey, { note: request.note, ...(shotIds ? { shotIds } : {}) })
  } catch (err) {
    throw new CreationError('gate_failed', `审阅决策未完成（${err instanceof Error ? err.message : '状态已变化'}），请刷新核对当前状态后再重试；本次操作不会自动重复`, 409)
  }
  const content = request.decision === 'approve'
    ? `已按你的审阅继续制作（「${prepared.stepTitle}」通过）。`
    : prepared.finalDialogue
      ? `未接受本轮人物对白：成片和原声已保留，未发起任何生成。可选择局部返修或本地重合成，之后仍需重新审阅。`
      : shotIds
        ? `已驳回「${prepared.stepTitle}」：只重做被点名的 ${shotIds.length} 个镜头（${shotIds.join('、')}），其余镜头保留现有产物；会再次调用图片/视频生成，可能产生费用。`
        : `已驳回「${prepared.stepTitle}」：该阶段将整体重做，会再次调用图片/视频生成，可能产生费用。`
  await creationWrite(() => db.insert(creationMessages).values({
    sessionId: id, role: 'system', content, requestKey: request.idempotencyKey,
    payload: JSON.stringify({ kind: 'gate', runId: prepared.runId, stepKey: request.stepKey, decision: request.decision, note: request.note ?? null }),
    createdAt: Date.now(),
  }))
}
