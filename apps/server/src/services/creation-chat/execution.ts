import { createHash } from 'node:crypto'
import { z } from 'zod'
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { assets, creationMessages, creationSessions, genTasks, pipelineRuns, projects } from '../../db/schema'
import { resolveEndpoint } from '../../adapters/provider'
import { modelExecutability } from '../../adapters/model-executability'
import { resolveStrictAsrEndpoint, snapshotStrictAsr } from '../strict-asr'
import { mapResolution } from '../../adapters/video-capabilities'
import { engine } from '../../pipeline/engine'
import { loadTemplate, templateFlags } from '../../pipeline/loader'
import { createRunRow } from '../run-create'
import { writeTextAsset } from '../storage'
import { checkBudget } from '../budget'
import { resolveUnitPrice } from '../usage'
import { confirmationSchema, creationPlanSchema, CreationError } from './contract'
import { hashJson } from '../../hash'
import { assertRecipeSources, recipeOf, recipeSchema, remainingUnpriced, succeededTaskOf, type CreationRecipe, type EndpointSnapshot } from './recipe'
import { loadBgmAsset } from '../compose-config'
import { preflightPlan } from './preflight'
import { projectMetaFromRow, renderMetaNotes, sanitizeProjectMeta } from './project-meta'
import { activeProject, creationWrite, parseJson, sessionRow } from './store'
import { confirmRoute, routeDecisionOf } from './route-execution'
import { assertStartKeyAvailable, mapStartKeyConflict } from './start-key'
import { setWorkflowStatus } from '../workflow'
import { resolveAudioEndpoint, resolveTtsVoice } from '../tts'
import { assertNoDerivedSuccessor, assertResumeTasksEligible, claimRunForResume, resetRunForResume, startResumedRunInPlace } from '../run-resume'

// 确认产出的三个文本资产里只有已批准脚本归本 run 所有（按 runId 取批准稿的毕业链依赖它）；
// 台词/分镜 JSON 与方案引用的库内素材保持无归属，避免被按 runId 的版本清理、摘要或聚合范围误收。
export const RUN_OWNED_SOURCE_PURPOSES: ReadonlySet<string> = new Set(['script'])

/**
 * 确认即立项：点「开始制作」前项目一直为 draft 影子态，本函数在同一事务里
 * 把立项信息（名称/载体/模板/标签/简介）按「用户覆盖 > 草稿行现值 > 规则派生」写入并转 active。
 * 覆盖值不改 planHash（立项信息不是执行数据），因此改项目名称不会作废已确认的方案。
 */

/**
 * 确认入口分发：仅 route 会话（agentMode=1 且 decision 为 route 三形）走 confirmRoute（template/chain/synth，route-execution.ts）；
 * 历史 easy 会话（含 legacy 无 decision/历史 plan 行）批准链已下线，统一返回 410 easy_retired。
 */
export async function confirmCreation(id: number, raw: unknown): Promise<{ runId: number; workflowId?: number }> {
  try {
    const s = await sessionRow(id)
    if (routeDecisionOf(s)) return await confirmRoute(id, raw)
    throw new CreationError('easy_retired', '轻松创作批准链已下线，请改用自主循环，历史会话仅可查看产物', 410)
  } catch (err) {
    // 并发跨会话同键由唯一索引兜底：统一映射为 start_key_conflict，不落 503
    throw mapStartKeyConflict(err)
  }
}


export async function cancelCreation(id: number): Promise<void> {
  const s = await sessionRow(id)
  if (s.runId) await engine.cancelRun(s.runId)
  // 链式执行：取消关联编排链（阻断 advanceWorkflow 段间级联；已起 run 由上行 cancelRun 停止）
  if (s.workflowId) await setWorkflowStatus(s.workflowId, 'cancelled').catch(() => undefined)
}

export const retryCreationSchema = confirmationSchema
  .extend({
    runId: z.number().int().positive(),
    /** 用户已在供应商侧核实失败且愿意重新提交的任务；已知外部 ID 默认仅恢复查询。 */
    verifiedFailedTaskIds: z.array(z.number().int().positive()).max(100).default([]),
    /** 用户显式接受「已批准端点已漂移」：按当前配置重钉端点快照后就地续跑（可能改用不同模型/价格）。 */
    acceptConfigDrift: z.boolean().default(false),
  })
  .strict()
interface RetryLink {
  from: number
  to: number
  key: string
}

/** 配置漂移就地续跑：按 configId 重解析当前实例并刷新端点快照（新 configHash/model/unitPrice）。
 *  实例已删除/不可解析 → 不能凭空换到别的实例，仍抛 configuration_changed（须重新规划）。 */
async function rePinEndpoint(service: 'audio' | 'image' | 'video' | 'music', pin: EndpointSnapshot): Promise<EndpointSnapshot> {
  let ep
  try {
    ep = await resolveEndpoint(service, pin.provider, {
      configId: pin.configId,
    })
  } catch {
    throw new CreationError('configuration_changed', `已批准的${service}实例已被删除或不可解析，无法就地续跑，请重新规划`, 409)
  }
  // 生乐按秒计价，必须走在最前：否则会落进图像兜底，按「张」反查价格。
  const spec = service === 'music' ? ({ kind: 'music', unit: 'second' } as const) : service === 'audio' ? ({ kind: 'tts', unit: 'char' } as const) : service === 'video' ? ({ kind: 'video', unit: 'second' } as const) : ({ kind: 'image', unit: 'image' } as const)
  const price = await resolveUnitPrice({
    configId: ep.configId,
    provider: ep.providerKey,
    model: ep.model,
    ...spec,
  })
  return {
    configId: ep.configId,
    configHash: ep.configHash,
    provider: ep.providerKey,
    model: ep.model!,
    unitPrice: price !== null && price >= 0 ? price : null,
  }
}
export async function retryCreation(id: number, raw: unknown): Promise<{ runId: number; mode: 'same_run' }> {
  await sessionRow(id)
  throw new CreationError('easy_retired', '轻松创作批准链已下线，仅可查看历史产物', 410)
  const request = retryCreationSchema.parse(raw)
  const result = await creationWrite(async () => {
    const s = await sessionRow(id)
    const history = parseJson<RetryLink[]>(s.runHistory, [])
    const prior = history.find((r) => r.key === request.idempotencyKey)
    if (prior) {
      if (prior.from !== request.runId) throw new CreationError('idempotency_conflict', '恢复请求键冲突', 409)
      return {
        runId: prior.to,
        mode: 'same_run' as const,
        start: false,
        run: null,
      }
    }
    if (s.runId !== request.runId || s.planHash !== request.planHash || s.planRevision !== request.planRevision) {
      throw new CreationError('stale_run', '运行或方案已变化，请刷新', 409)
    }
    await activeProject(s.projectId)
    const [src] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, request.runId))
    if (!src || !['failed', 'cancelled'].includes(src.status) || engine.isRunning(src.id)) {
      throw new CreationError('busy', '请等待在途任务结束后恢复', 409)
    }
    const recipe = recipeOf(src)
    if (!recipe) throw new CreationError('not_resumable_in_session', '该运行不属于轻松创作会话链，请到运行详情处理', 409)
    await assertRecipeSources(src, recipe)
    const previousRecipeHash = recipeHashOf(src)
    const drift: Array<{ service: string; from: string; to: string | null }> = []
    let recipeRewritten = false
    const eps = recipe.endpoints as Record<string, EndpointSnapshot | undefined>
    for (const [service, pin] of Object.entries(recipe.endpoints)) {
      if (!pin) continue
      try {
        await resolveEndpoint(service as 'audio' | 'image' | 'video' | 'music', pin.provider, pin)
      } catch {
        if (!request.acceptConfigDrift) {
          throw new CreationError('configuration_changed', '已批准实例不可用或配置已变化；确认接受改用当前配置（模型/价格可能不同）后可就地续跑', 409)
        }
        const next = await rePinEndpoint(service as 'audio' | 'image' | 'video' | 'music', pin)
        if (next.model !== pin.model || next.unitPrice !== pin.unitPrice) {
          drift.push({
            service,
            from: pin.model ?? pin.provider,
            to: next.model ?? next.provider,
          })
        }
        eps[service] = next
        if (service === 'audio' && recipe.voice) {
          const ep = await resolveAudioEndpoint(pin.provider, {
            configId: pin.configId,
          })
          const resolved = resolveTtsVoice(ep.providerKey, ep.model, ep.voice || recipe.voice)
          if (resolved.issue) throw new CreationError('voice_incompatible', resolved.issue, 422)
          if (resolved.voice) recipe.voice = resolved.voice
        }
        recipeRewritten = true
      }
    }
    if (recipe.asr) {
      try {
        await resolveStrictAsrEndpoint(recipe.asr)
      } catch {
        if (!request.acceptConfigDrift) {
          throw new CreationError('configuration_changed', '严格 ASR 实例不可用或配置已变化；确认接受改用当前配置后可就地续跑', 409)
        }
        const next = await snapshotStrictAsr()
        if (next.model !== recipe.asr.model || next.unitPrice !== recipe.asr.unitPrice) {
          drift.push({ service: 'asr', from: recipe.asr.model, to: next.model })
        }
        recipe.asr = next
        recipeRewritten = true
      }
    }
    if (recipe.templateHash !== hashJson(loadTemplate(src.templateKey))) {
      throw new CreationError('template_changed', '模板已变化，请复制需求重新规划', 409)
    }
    // 已批准（或刚按接受漂移重钉）的实例型号必须当前可执行：脏模型在续跑当场拒绝，不重放失败
    for (const [service, pin] of Object.entries(eps)) {
      if (!pin) continue
      const ex = modelExecutability(service, pin.provider, pin.model)
      if (!ex.executable) {
        throw new CreationError(
          ex.code === 'model_retired' ? 'model_retired' : 'model_unsupported',
          `已批准实例型号不可执行：${ex.message}`,
          409,
        )
      }
    }
    const tasks = await db.select().from(genTasks).where(eq(genTasks.runId, src.id))
    // 既无外部任务号又无已捕获产物的请求才需人工核验；已有缓存产物的失败任务确定性复用，不重复付费。
    if (tasks.some((t) => t.status !== 'succeeded' && t.attempts > 0 && !t.taskId && !t.resultAssetId && !request.verifiedFailedTaskIds.includes(t.id))) {
      throw new CreationError('needs_verification', '存在受理状态不明的请求，请先在供应商侧核验，不能自动重复提交', 409)
    }
    // 本 run 尚未绑定乐曲 → 仍可能出乐，未计价与预算都要按「这笔钱可能还会花」计；已有绑定则复用不再计费。
    const musicPending = (await loadBgmAsset(src.id)) === null
    const unpriced = remainingUnpriced(recipe, tasks, musicPending)
    if (unpriced.length && !request.acceptUnpriced) {
      throw new CreationError('unpriced', `恢复仍有未计价项：${unpriced.join('、')}；请确认接受后重试`, 409)
    }
    const budget = await checkBudget({
      projectId: s.projectId,
      estimatedCost: remainingCost(recipe, tasks, musicPending),
    })
    if (budget) throw new CreationError(budget.code, budget.message, 409)
    const outcome = await db.transaction(async (tx) => {
      const [project] = await tx
        .select()
        .from(projects)
        .where(and(eq(projects.id, s.projectId), isNull(projects.deletedAt)))
      if (!project) throw new CreationError('project_deleted', '项目已删除', 409)
      const claim = await tx
        .update(creationSessions)
        .set({ status: 'starting' })
        .where(and(eq(creationSessions.id, id), eq(creationSessions.runId, src.id), eq(creationSessions.status, 'started')))
        .returning()
      if (!claim.length) throw new CreationError('conflict', '会话已被恢复，请刷新', 409)
      // 祖先 run 的任务可能已迁到派生后继：先认领后守卫的顺序保证命中后继时仍报 already_resumed，
      // 而不是先被任务资格校验误报成 bad_task。
      const run = await claimRunForResume(tx, src.id)
      await assertNoDerivedSuccessor(tx, src.id)
      await assertResumeTasksEligible(tx, src.id, request.verifiedFailedTaskIds)
      await resetRunForResume(tx, run, {
        verifiedFailedTaskIds: request.verifiedFailedTaskIds,
        continuity: { kind: 'off' },
        source: 'creation_retry',
        previousError: src.error,
        ...(recipeRewritten ? { configRepin: { recipe, previousRecipeHash, drift } } : {}),
      })
      history.push({ from: src.id, to: src.id, key: request.idempotencyKey })
      await tx
        .update(creationSessions)
        .set({
          status: 'started',
          runId: src.id,
          runHistory: JSON.stringify(history),
          updatedAt: Date.now(),
        })
        .where(eq(creationSessions.id, id))
      await tx.insert(creationMessages).values({
        sessionId: id,
        role: 'assistant',
        content: '已从断点恢复并在原运行内继续；成功任务与产物将复用。有外部任务编号的未完成视频仅恢复查询，除非你明确核实失败并授权重新提交。',
        payload: JSON.stringify({
          kind: 'retry',
          runId: src.id,
          inPlace: true,
          verifiedFailedTaskIds: request.verifiedFailedTaskIds,
          ...(recipeRewritten ? { configDrift: drift } : {}),
        }),
        createdAt: Date.now(),
      })
      return {
        run: (await tx.select().from(pipelineRuns).where(eq(pipelineRuns.id, src.id)))[0]!,
        start: true,
      }
    })
    return { runId: src.id, mode: 'same_run' as const, ...outcome }
  })
  const resumedRun = result.run
  if (result.start && resumedRun) await startResumedRunInPlace(resumedRun!)
  return { runId: result.runId, mode: 'same_run' }
}

/** 旧 recipe 的内容哈希（写审计用）：仅摘要，不复制整份快照。 */
function recipeHashOf(run: { input: string }): string {
  const raw = JSON.parse(run.input) as Record<string, unknown>
  const text = typeof raw['recipe'] === 'string' ? raw['recipe'] : JSON.stringify(raw['recipe'] ?? null)
  return createHash('sha256').update(text).digest('hex')
}

/** 续跑剩余估算：musicPending 与 remainingUnpriced 同参同源（缺省 true = 保守计入可能还会出乐的钱）。 */
function remainingCost(recipe: CreationRecipe, tasks: Array<{ kind: string; status: string; params: string | null }>, musicPending = true): number {
  const done = succeededTaskOf(tasks)
  let cost = recipe.plan.lines.filter((l) => !done('audio', 'lineId', l.id)).reduce((n, l) => n + l.text.length * (recipe.endpoints.audio?.unitPrice ?? 0), 0)
  for (const s of recipe.plan.shots) {
    if (!done('image', 'shotId', s.id)) cost += recipe.endpoints.image?.unitPrice ?? 0
    if (!done('video', 'shotId', s.id)) cost += (recipe.endpoints.video?.unitPrice ?? 0) * (recipe.requestDurations[s.id] ?? 0)
    if (recipe.asr && !done('asr', 'shotId', s.id)) cost += (recipe.asr.unitPrice ?? 0) * (recipe.requestDurations[s.id] ?? 0)
  }
  // 生乐用量 = 片长 × 已批准单价（与预检的计价口径一致）；无音乐快照的存量方案自然计 0。
  if (musicPending) cost += (recipe.endpoints.music?.unitPrice ?? 0) * recipe.plan.duration
  return cost
}
