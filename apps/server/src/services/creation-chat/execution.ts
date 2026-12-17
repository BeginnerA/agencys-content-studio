import { createHash } from 'node:crypto'
import { z } from 'zod'
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { assets, creationMessages, creationSessions, genTasks, pipelineRuns, projects } from '../../db/schema'
import { resolveEndpoint } from '../../adapters/provider'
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
 * 确认入口分发：按会话当前决策形态路由——
 *  - route 会话（agentMode=1 且 decision.mode≠easy）→ confirmRoute（template/chain/synth，route-execution.ts）；
 *  - easy 会话（含 agent 模式 plan 旁注、legacy 无 decision）→ confirmEasy（下列主体逐字原样，零回归）。
 */
export async function confirmCreation(id: number, raw: unknown): Promise<{ runId: number; workflowId?: number }> {
  try {
    const s = await sessionRow(id)
    if (routeDecisionOf(s)) return await confirmRoute(id, raw)
    return await confirmEasy(id, raw)
  } catch (err) {
    // 并发跨会话同键由唯一索引兜底：统一映射为 start_key_conflict，不落 503
    throw mapStartKeyConflict(err)
  }
}

async function confirmEasy(id: number, raw: unknown): Promise<{ runId: number }> {
  const request = confirmationSchema.parse(raw)
  const result = await creationWrite(async () => {
    const s = await sessionRow(id)
    if (request.planRevision !== s.planRevision || request.planHash !== s.planHash) throw new CreationError('stale_plan', '方案已更新，请刷新并确认最新版本', 409)
    if (s.runId) return { runId: s.runId, start: false }
    await assertStartKeyAvailable(id, request.idempotencyKey)
    await activeProject(s.projectId)
    if (!s.plan || !s.preflight) throw new CreationError('not_ready', '请先完成有效方案和预检', 409)
    const plan = creationPlanSchema.parse(JSON.parse(s.plan))
    const pf = await preflightPlan(s.projectId, plan)
    if (!pf.ready || !pf.execution) throw new CreationError(pf.issues[0]?.code ?? 'preflight_failed', pf.issues[0]?.message ?? '预检未通过', 409)
    if (s.status !== 'ready') throw new CreationError('not_ready', '请先完成有效方案和预检', 409)
    // 路 B 分流：预检已按策略判定免核验（estimatedDialogue）的对白放行启动；
    // strict 对白（逐字 ASR 路线）执行链仍冻结（需真实配置合格 whisper-1 后另立项解冻），不可达路径不假开放。
    if (plan.performance === 'dialogue' && !pf.execution.estimatedDialogue) throw new CreationError('dialogue_unavailable', '严格 ASR 对白执行链正在接线，尚未开放制作；如需立即创作请在设置中关闭「人物对白严格 ASR 核验」（需视频模型支持原生对白）', 422)
    if (hashJson({ plan, execution: pf.execution }) !== s.planHash) throw new CreationError('configuration_changed', '配置或价格已变化，请重新预检并确认最新方案', 409)
    if (pf.estimate.unpriced.length && !request.acceptUnpriced) throw new CreationError('unpriced', '存在未知价格，请显式接受未计价项后再确认', 409)
    // 画质选择：防篡改 hash 校验（默认档位）之后才覆写——选档不豁免配置漂移复查；
    // 入参已在契约层按等价写法归成 canonical 档形，此处只判是否落在预检透出的候选内。
    // 无候选有两种原因（端点不按档位消费画质 / 档位未获背书），都不静默回落，合用一条可行动拒绝。
    if (request.resolution) {
      const opts = pf.resolutionOptions
      const vp = pf.execution.endpoints.video
      if (!opts || !vp || !opts.choices.includes(request.resolution)) throw new CreationError('resolution_unsupported', '当前视频端点不提供该画质档选择（可能按像素尺寸输出或该档未获背书），请刷新后重选', 422)
      pf.execution.resolution = mapResolution(vp.provider, request.resolution, vp.model)
    }
    return db.transaction(async (tx) => {
      const [project] = await tx
        .select()
        .from(projects)
        .where(and(eq(projects.id, s.projectId), isNull(projects.deletedAt)))
      if (!project) throw new CreationError('project_deleted', '项目已删除，不能启动', 409)
      // 立项：智能填写（已含规划时写入的草稿行值）+ 用户覆盖，逐项过真源校验；非法值回落且可见
      const base = projectMetaFromRow(
        {
          name: project.name,
          genre: project.genre,
          templateKey: project.templateKey,
          tags: parseJson<string[]>(project.tags, []),
          brief: project.brief,
        },
        plan,
      )
      const { meta, notes } = sanitizeProjectMeta(request.project, plan, base)
      await tx
        .update(projects)
        .set({
          name: meta.name,
          genre: meta.genre,
          templateKey: meta.templateKey,
          tags: JSON.stringify(meta.tags),
          brief: meta.brief,
          status: 'active',
          updatedAt: Date.now(),
        })
        .where(eq(projects.id, project.id))
      const claimed = await tx
        .update(creationSessions)
        .set({ status: 'starting', startKey: request.idempotencyKey })
        .where(and(eq(creationSessions.id, id), eq(creationSessions.status, 'ready'), eq(creationSessions.planHash, request.planHash), eq(creationSessions.planRevision, request.planRevision), isNull(creationSessions.runId)))
        .returning()
      if (!claimed.length) throw new CreationError('conflict', '方案已被确认或修改，请刷新', 409)
      const contents = [plan.script, JSON.stringify(plan.lines), JSON.stringify(plan.shots)]
      const specs = [
        { name: '已批准脚本.md', purpose: 'script', format: 'markdown' },
        { name: '已批准台词.json', purpose: 'lines', format: 'lines-json' },
        {
          name: '已批准分镜.json',
          purpose: 'storyboard',
          format: 'storyboard-json',
        },
      ]
      const sources: { id: number; hash: string }[] = []
      for (let i = 0; i < specs.length; i++) {
        const a = await writeTextAsset(
          s.projectId,
          {
            ...specs[i]!,
            content: contents[i]!,
            params: { creationSessionId: id, revision: s.planRevision },
          },
          tx,
        )
        sources.push({ id: a.id, hash: hashJson(contents[i]) })
      }
      // 审阅闸：勾选即切到基模板自身声明的同构带闸变体（review_variant 元数据，单一真源在各 YAML，非硬编码 -review 后缀）；
      // 基模板未声明 review_variant（如对白 easy-dialogue 已内置首帧闸）时勾选自然无效。模板哈希随所选键重算，
      // planHash 不受该标志影响（启动方式不是执行数据，与立项覆盖同一先例）。
      const baseTemplate = plan.performance === 'dialogue' ? 'easy-dialogue' : 'easy-video'
      const reviewVariant = request.reviewGate ? templateFlags(baseTemplate).reviewVariant : undefined
      const templateKey = reviewVariant ?? baseTemplate
      const recipe = recipeSchema.parse({
        ...pf.execution,
        sessionId: id,
        sources,
        templateHash: hashJson(loadTemplate(templateKey)),
      })
      const run = await createRunRow(
        {
          projectId: s.projectId,
          templateKey,
          creationSessionId: id,
          chainKind: 'easy',
          input: {
            script: [sources[0]!.id],
            lines: [sources[1]!.id],
            shots: [sources[2]!.id],
            recipe: JSON.stringify(recipe),
            motion: plan.mode === 'dynamic',
            i2v: recipe.videoMode === 'i2v',
          },
        },
        tx,
      )
      // 启动方式开关落 _compose（brandApply / subtitleBurn）：仅逐次关闭时落对应 false 键（默认不写键 → run.input 与旧版逐字一致）；不入 recipe/planHash。
      // createRunRow→normalizeInput 只保留模板声明 inputs 与 _params（非声明的 _compose 会被静默丢弃），
      // 故与工作台 updateComposeConfig 同法在建好后直接落库该内部键；合成期 ffmpeg-merge 读取；
      // 续跑在原 run 内重写 input，未声明的 _compose 键原样保留 → 开关随续跑生效。
      const composeFlags: Record<string, boolean> = {}
      if (request.brandApply === false) composeFlags.brandApply = false
      if (request.subtitleBurn === false) composeFlags.subtitleBurn = false
      if (Object.keys(composeFlags).length) {
        const cur = JSON.parse(run.input) as Record<string, unknown>
        const prev = cur['_compose']
        const base = prev && typeof prev === 'object' && !Array.isArray(prev) ? (prev as Record<string, unknown>) : {}
        await tx
          .update(pipelineRuns)
          .set({
            input: JSON.stringify({
              ...cur,
              _compose: { ...base, ...composeFlags },
            }),
            updatedAt: Date.now(),
          })
          .where(eq(pipelineRuns.id, run.id))
      }
      const ownedSourceIds = specs.flatMap((spec, i) => (RUN_OWNED_SOURCE_PURPOSES.has(spec.purpose) ? [sources[i]!.id] : []))
      if (ownedSourceIds.length !== 1) throw new CreationError('source_ownership_invalid', '确认来源归属配置异常：已批准来源中归属本次运行的脚本应恰为一份，请检查脚本归属配置后重试；本次确认未生效', 409)
      const ownedSource = await tx
        .update(assets)
        .set({ runId: run.id })
        .where(and(eq(assets.id, ownedSourceIds[0]!), isNull(assets.runId)))
        .returning({ id: assets.id })
      if (ownedSource.length !== 1) throw new CreationError('conflict', '方案来源归属冲突，请刷新后重试', 409)
      await tx
        .update(creationSessions)
        .set({
          approvedPlan: JSON.stringify(recipe),
          status: 'started',
          runId: run.id,
          updatedAt: Date.now(),
          error: null,
        })
        .where(eq(creationSessions.id, id))
      await tx.insert(creationMessages).values({
        sessionId: id,
        role: 'assistant',
        content: '方案已确认，正在自动制作。取消只停止后续提交，在途请求仍可能计费。',
        payload: JSON.stringify({ kind: 'run', runId: run.id }),
        createdAt: Date.now(),
      })
      // 立项字段被真源修正过 → 补一条可见消息（不静默降级；无调整不打扰）
      if (notes.length)
        await tx.insert(creationMessages).values({
          sessionId: id,
          role: 'assistant',
          content: `已创建项目《${meta.name}》。${renderMetaNotes(notes).trim()}`,
          payload: JSON.stringify({
            kind: 'project',
            projectId: project.id,
            notes,
          }),
          createdAt: Date.now(),
        })
      else
        await tx.insert(creationMessages).values({
          sessionId: id,
          role: 'assistant',
          content: `已创建项目《${meta.name}》（载体：${meta.genre} · 模板：${meta.templateKey}），可在项目页随时调整。`,
          payload: JSON.stringify({
            kind: 'project',
            projectId: project.id,
            notes: [],
          }),
          createdAt: Date.now(),
        })
      return { runId: run.id, start: true }
    })
  })
  if (result.start) engine.startRun(result.runId)
  return { runId: result.runId }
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
  if (result.start && result.run) await startResumedRunInPlace(result.run)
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
