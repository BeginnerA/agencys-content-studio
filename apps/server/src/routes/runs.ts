import { Hono } from 'hono'
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '../db'
import { genTasks, pipelineRuns, pipelineSteps, projects, assets, creationSessions, qualityScores, type PipelineRun } from '../db/schema'
import { engine, notifyRunSettled, recoverInterruptedState, refreshGlobalConcurrency } from '../pipeline/engine'
import { EASY_CHAIN_EXECUTE_DENIED_MESSAGE, isEasyChainRun } from '../pipeline/chain'
import { AGENT_LOOP_KIND } from '../pipeline/agent-loop-kind'
import { templateForRun } from '../pipeline/loader'
import { createRunRow, InvalidRunInputError, loadTemplateOrThrow } from '../services/run-create'
import { assertLaunchVoice, applyGateVoiceInjection } from '../services/voice-effective'
import { ContinuityError, type Approval } from '../services/continuity/contract'
import { rawContinuityEnabled } from '../services/continuity/run-binding'
import { prepareContinuityResume, previewContinuityResume,
  type ResumeContinuityRequest, type ResumePreflight } from '../services/continuity/resume'
import { budgetGuard, checkBudget } from '../services/budget'
import { loadBgmAsset } from '../services/compose-config'
import { describeRunConfigDrift, isAmbiguousSubmitted, isCreationTemplate, recipeOf, remainingUnpriced } from '../services/creation-chat/recipe'
import { activatePausedWorkflow, adoptDerivedRun, findAdoptableOrphan, findCreationSessionForRun,
  isCreationChatRun, rebindCreationSession } from '../services/creation-chat/run-link'
import { retryCreation } from '../services/creation-chat/execution'
import { revertAgentLoopReentry, runAgentLoopAutoReentry } from '../services/creation-chat/agent-loop-autoheal'
import { resumeWorkspaceTurnByRun } from '../services/creation-workspace/resume'
import { CreationError } from '../services/creation-chat/contract'
import { PARAM_GROUPS, readRunParams, validateRunParams } from '../services/run-params'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { RUN_LOGS_DIR } from '../env'
import { HttpError, h, idParam, notFound, readTailLines, wb } from './helpers'
import { isRunDeletable, purgeRunRecords, removeRunLogFiles, CALLER_HEADER, CALLER_KEY, deletionOwnershipOk, foreignRunDeleteMessage, parseCallerStamp, readCallerId } from '../services/run-delete'
import { recountBatch } from '../services/batch'
import {
  InPlaceResumeError,
  assertNoDerivedSuccessor,
  assertResumeTasksEligible,
  claimRunForResume,
  isResubmittableTask,
  resetRunForResume,
  resumeClaimWrite,
  startResumedRunInPlace,
} from '../services/run-resume'
import { resetStepForRerun, describeChainRerun, resetChainForRerun, computeCascadeTargets } from '../services/shot'
import { isRestartInterruptedTask } from '../pipeline/step-reconcile'
import { linkEpisode, toRunView } from '../services/run-view'
import { scoreQuality } from '../services/eval-quality.js'
import { parseJsonColumnOrText } from '../services/json-column'
import { formatChainIssues, pendingStepKeysOf, preflightExistingRun } from '../services/chain-preflight'
import { withRunStepHealth } from '../services/creation-chat/diagnosis'
import { stepDisplayTitle } from '../services/creation-chat/agent-tool-schemas'
import { stepProgressByRun } from '../services/run-progress'
export const runsRoutes = new Hono()

// GET /runs —— 运行列表（?project_id=&status=）
runsRoutes.get('/runs', h(async (c) => {
  const conds = []
  const projectId = c.req.query('project_id')
  if (projectId) conds.push(eq(pipelineRuns.projectId, Number(projectId)))
  const status = c.req.query('status')
  if (status) conds.push(eq(pipelineRuns.status, status))
  const rows = await db
    .select()
    .from(pipelineRuns)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(pipelineRuns.createdAt))
    .limit(100)
  const views = rows.map(toRunView)
  const progress = await stepProgressByRun(rows.map((r) => r.id))
  return c.json({
    items: views.map((v) => ({
      ...v,
      stepProgress: progress.get(Number(v.id)) ?? null,
    })),
  })
}))

// POST /projects/:id/runs —— 启动 run（校验模板输入 → 快照 → engine 异步执行）
runsRoutes.post('/projects/:id/runs', h(async (c) => {
  const projectId = idParam(c)
  const projRows = await db.select().from(projects).where(and(eq(projects.id, projectId), isNull(projects.deletedAt))).limit(1)
  const project = projRows[0]
  if (!project) return notFound(c, `项目 ${projectId}`)
  const body = await c.req.json().catch(() => { throw new HttpError(400, 'bad_json', '请求体非合法 JSON') })
  const templateKey = typeof body['template_key'] === 'string' ? body['template_key'] : project.templateKey
  const input = body['input']
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'bad_input', 'input 需为对象（brief 文本 / setting_docs 资产 id 数组 / episode_number 整数）')
  }
  let run
  // 预算闸门：与 creation-chat / workflow advance 同源，超阈即拦截（避免普通运行入口绕过熔断）
  const budgetHit = await checkBudget({ projectId })
  if (budgetHit) throw new HttpError(409, budgetHit.code, budgetHit.message)
  // 声线闸门：含配音步骤的新 run 禁止静默使用平台默认声线（显式声线 / 人设性别推导注入 / 用户确认凭证，三选一）。
  // 与批量入口（services/batch createBatch）同源同闸；轻松创作批准链跳过预闸——其方案契约本就拒绝直启
  // （须从确认方案后启动，声线在方案预检时冻结），闸若先报错会把契约拒绝错位成声线缺失。
  // 启用跨集连续性的 input 同样跳过预闸：承接包认领按冻结时刻的输入规范化散列比对，
  // 预闸在 _params 上注入/补写会改变散列 → 误报 continuity_context_changed；
  // 判定交回公共咽喉（run-create）——其豁免链已含该形态，不误拦也不漏拦。
  try {
    if (!isCreationTemplate(templateKey ?? '') && !rawContinuityEnabled(input as Record<string, unknown>)) {
      const gateTemplate = loadTemplateOrThrow(templateKey ?? '')
      const verdict = await assertLaunchVoice(projectId, gateTemplate, input as Record<string, unknown>)
      if (verdict.injectVoice) applyGateVoiceInjection(input as Record<string, unknown>, verdict.injectVoice)
      if (verdict.error) throw new HttpError(400, 'voice_required', verdict.error)
    }
  } catch (err) {
    if (err instanceof HttpError) throw err
    // 模板名非法等解析噪音交回 createRunRow 统一口径报错，闸门不拦截
  }
  // 可选 continuity_approval（已冻结承接包批准句柄；启用 with_continuity 时必传）
  const approvalRaw = body['continuity_approval']
  // 归属戳：声明了 X-Caller-Id 的创建请求把标识写入 input 内部键 `_caller`（prepareRunInput 保留），
  // 删除护栏据此认定「本次调用方自建」免逐个确认；未声明 → 不打戳（数据按归属不明受护栏保护）
  const callerId = readCallerId(c.req.header(CALLER_HEADER))
  if (callerId) (input as Record<string, unknown>)[CALLER_KEY] = callerId
  try {
    run = await createRunRow({ projectId, templateKey, input: input as Record<string, unknown>,
      continuityApproval: approvalRaw === undefined || approvalRaw === null ? undefined : approvalRaw as Approval })
  } catch (err) {
    if (err instanceof InvalidRunInputError) throw new HttpError(400, err.code, err.message)
    if (err instanceof ContinuityError) throw new HttpError(err.status, err.code, err.message)
    throw err
  }
  // 幂等复用返回的可能是既有运行中 run：仅新 queued run 启动引擎（调用方提交后启动，创建函数绝不自启）
  if (run.status === 'queued') engine.startRun(run.id)
  // 剧集联动（后置回写 latest_run_id；宽容降级：无剧/无集/失败均不影响 run）
  await linkEpisode(projectId, run.input, run.id)
  return c.json({ run: toRunView(run) }, 202)
}))

// GET /runs/:id —— 运行详情（run + steps 全部字段 + 解析）
runsRoutes.get('/runs/:id', h(async (c) => {
  const run = await findRun(idParam(c))
  if (!run) return notFound(c, `run ${c.req.param('id')}`)
  const steps = await db
    .select()
    .from(pipelineSteps)
    .where(eq(pipelineSteps.runId, run.id))
    .orderBy(asc(pipelineSteps.seq))
  const runAssets = await db.select({ id: assets.id, runId: assets.runId, deletedAt: assets.deletedAt }).from(assets).where(and(eq(assets.projectId, run.projectId), eq(assets.runId, run.id)))
  // 反查归属轻松创作会话：先按会话持有的 run_id，未命中再按链归属兜底（派生 run 尚未回绑时两端仍可互认），
  // 专业端据此提供只读会话链接查看历史产物（轻松创作批准链已退场，不再提供恢复入口）
  const creationSessionId = (await findCreationSessionForRun(run))?.id ?? null
  // 与画布 runActions 同真源：该 run 的续跑能力是否已随轻松创作批准链退场
  const resumeRetired = isEasyChainRun(run)
  // 终态失败/取消的 run 才谈续跑：详情同时给出续跑会落在哪个 run、哪些任务会被重置，
  // 前端据此解释「留在原运行」与「认领旧派生运行」两种恢复路径，不必自行推断。
  const resumableStatus = ['failed', 'cancelled', 'completed_awaiting_delivery'].includes(run.status)
  const tRows = resumableStatus
    ? await db
        .select({
          id: genTasks.id,
          kind: genTasks.kind,
          status: genTasks.status,
          attempts: genTasks.attempts,
          taskId: genTasks.taskId,
          resultAssetId: genTasks.resultAssetId,
          errorMsg: genTasks.errorMsg,
          params: genTasks.params,
        })
        .from(genTasks)
        .where(eq(genTasks.runId, run.id))
    : []
  // 受理状态不明的任务任何来源的 run 都要先核验（可能已在供应商侧计费），口径与续跑端点同一判据。
  const ambiguousTaskIds = tRows.filter(isAmbiguousSubmitted).map((t) => t.id)
  const resumeNeedsVerification = ambiguousTaskIds.length > 0
  const resumeTasks = tRows
    .filter((t) => t.status !== 'succeeded')
    .map((t) => ({
      id: t.id,
      kind: t.kind,
      label: resumeTaskLabel(t),
      status: t.status,
      attempts: t.attempts,
      has_task_id: t.taskId !== null,
      has_result_asset: t.resultAssetId !== null,
      resubmittable: isResubmittableTask(t),
      poll_only: t.taskId !== null && t.resultAssetId === null && isRestartInterruptedTask(t),
      error: t.errorMsg,
    }))
  const resumeMode: 'same_run' | 'derived' | null = resumableStatus
    ? (await findAdoptableOrphan(run))
      ? 'derived'
      : 'same_run'
    : null
  // 配置漂移就地续跑：已批准端点相对当前配置漂移（改模型/改价/删实例）→ 续跑需 accept_config_drift 确认改用当前配置。
  const resumeConfigDrift = await describeRunConfigDrift(run)
  // 续跑剩余工作的未计价项：与续跑闸门同一判据，只算会被重跑的任务所绑定的端点快照。
  let resumeUnpriced: string[] = []
  if (resumableStatus) {
    try {
      const recipe = recipeOf(run)
      if (recipe) {
        // 本 run 是否仍可能出乐同样按 loadBgmAsset(runId) === null 判定，与执行侧同源。
        // 读不到绑定事实时按「仍可能出乐」保守处理：展示面宁可多提示一次，不可少报一笔可能的费用。
        let musicPending = true
        try { musicPending = (await loadBgmAsset(run.id)) === null } catch { /* 保持保守缺省 */ }
        resumeUnpriced = remainingUnpriced(recipe, tRows, musicPending)
      }
    } catch { /* 历史 recipe 无法解析时不臆造未计价项 */ }
  }
  // 续跑目标预检：与 POST /runs/:id/resume 同一决策函数（只读）；前端不再自行推断 off/inherit/rerun。
  let continuityResume: ResumePreflight | { kind: 'blocked'; code: string } | undefined
  if (['failed', 'cancelled', 'completed_awaiting_delivery'].includes(run.status)) {
    try {
      continuityResume = await previewContinuityResume(db, run)
    } catch (e) {
      // 快照缺失/不支持/来源非法：预检面显式给出阻断码，续跑本身仍由端点拒绝（不吞错误）。
      if (!(e instanceof ContinuityError)) throw e
      continuityResume = { kind: 'blocked', code: e.code }
    }
  }
  return c.json({
    run: withRunStepHealth(toRunView(run), run, steps, runAssets),
    // 只读预算态：续跑/重出/返修等本页付费入口据此提示是否受熔断保护
    budgetGuard: await budgetGuard(run.projectId),
    creationSessionId,
    resumeRetired, easyChain: resumeRetired, cascadeTargets: await computeCascadeTargets(run.id),
    resumeNeedsVerification,
    ambiguousTaskIds,
    resumeMode,
    resumeTasks,
    resumeConfigDrift,
    resumeUnpriced,
    continuityResume,
    steps: steps.map((s) => ({
      id: s.id,
      seq: s.seq,
      stepKey: s.stepKey,
      actionKey: s.actionKey,
      title: stepDisplayTitle(s.title, s.stepKey),
      status: s.status,
      attempts: s.attempts,
      input: parseJsonColumnOrText(s.input),
      output: parseJsonColumnOrText(s.output),
      error: s.error,
      startedAt: s.startedAt,
      completedAt: s.completedAt,
    })),
  })
}))

// GET /runs/:id/log —— 运行日志尾部（?tail= 行数，默认 300，clamp 1..2000；返回 {log}）
// 大文件仅读尾部 512KB，避免全量读盘
runsRoutes.get('/runs/:id/log', h(async (c) => {
  const run = await findRun(idParam(c))
  if (!run) return notFound(c, `run ${c.req.param('id')}`)
  const tailNum = Number(c.req.query('tail'))
  const tail = Number.isFinite(tailNum) && tailNum > 0 ? Math.min(Math.floor(tailNum), 2000) : 300
  const logFile = join(RUN_LOGS_DIR, `${run.id}.log`)
  if (!existsSync(logFile)) return c.json({ log: '' })
  const lines = readTailLines(logFile, tail)
  return c.json({ log: lines.join('\n') })
}))

// POST /runs/:id/gate —— 闸门决策 {step_key, decision: approve|reject|skip, note?, text_override?, shot_ids?}
// skip 仅当模板该步骤 gate 声明了 skip_label 时允许（免审放行，产物保留）
// reject 可带 shot_ids：只重跑被点名的镜头；缺省 = 整步全部重跑（兼容既有入口）
runsRoutes.post('/runs/:id/gate', h(async (c) => {
  const runId = idParam(c)
  const run = await findRun(runId)
  if (!run) return notFound(c, `run ${runId}`)
  // 历史 easy run 的审阅决策一律拒绝：批准会把已退场链重新派发动作并真实付费，
  // 拒绝/跳过同样不再有意义，只读查看走运行详情与素材库。
  if (isEasyChainRun(run)) throw new HttpError(410, 'easy_retired', EASY_CHAIN_EXECUTE_DENIED_MESSAGE)
  const body = await c.req.json().catch(() => { throw new HttpError(400, 'bad_json', '请求体非合法 JSON') })
  const stepKey = body['step_key']
  const decision = body['decision']
  if (typeof stepKey !== 'string' || !stepKey) throw new HttpError(400, 'bad_step_key', 'step_key 必填')
  const note = typeof body['note'] === 'string' ? body['note'] : undefined
  const textOverride = typeof body['text_override'] === 'string' ? body['text_override'] : undefined
  const rawShotIds = body['shot_ids']
  let shotIds: string[] | undefined
  if (rawShotIds !== undefined) {
    if (Array.isArray(rawShotIds) && rawShotIds.length > 0 && rawShotIds.every((v) => typeof v === 'string' && v.trim())) {
      shotIds = [...new Set((rawShotIds as string[]).map((v) => v.trim()))]
    } else {
      throw new HttpError(400, 'bad_shot_ids', 'shot_ids 需为非空镜头 id 数组')
    }
  }
  if (decision === 'approve') {
    await assertRunPreflight(run, { onlyStepKeys: await pendingStepKeysOf(runId) })
    await engine.approveGate(runId, stepKey, { note, textOverride })
  } else if (decision === 'reject') {
    await engine.rejectGate(runId, stepKey, { note, ...(shotIds ? { shotIds } : {}) })
  } else if (decision === 'skip') {
    // skip 需模板声明 skip_label（免审语义是模板作者显式授权的）
    const tpl = templateForRun(run)
    const def = tpl.steps.find((s) => s.key === stepKey)
    if (!def?.gate?.skip_label) {
      const label = def ? stepDisplayTitle(def.title, stepKey) : '该步骤'
      throw new HttpError(400, 'bad_skip', `步骤「${label}」的 gate 未声明 skip_label，不允许跳过`)
    }
    await engine.skipGate(runId, stepKey, { note })
  } else {
    throw new HttpError(400, 'bad_decision', 'decision 需为 approve|reject|skip')
  }
  const fresh = await findRun(runId)
  return c.json({ run: toRunView(fresh!) })
}))

// POST /runs/:id/cancel —— 取消（幂等）
runsRoutes.post('/runs/:id/cancel', h(async (c) => {
  const runId = idParam(c)
  const run = await findRun(runId)
  if (!run) return notFound(c, `run ${runId}`)
  await engine.cancelRun(runId)
  const fresh = await findRun(runId)
  return c.json({ run: toRunView(fresh!) })
}))

// DELETE /runs/:id —— 删除运行记录（仅终态；产物资产与用量流水保留，级联删步骤/子任务/run 行与日志）
runsRoutes.delete('/runs/:id', h(async (c) => {
  const runId = idParam(c)
  const run = await findRun(runId)
  if (!run) return notFound(c, `run ${runId}`)
  if (!isRunDeletable(run.status, engine.isRunning(runId))) {
    throw new HttpError(409, 'run_active', `未完成或仍在执行的 run（当前 ${run.status}）不可直接删除，请先取消后再删`)
  }
  // 归属护栏（终态判据之后的第二道闸，先于一切写入）：非自建 run 未逐个确认 → 409 拒绝，零级联写入
  const stamp = parseCallerStamp(run.input)
  if (!deletionOwnershipOk(c.req.header(CALLER_HEADER), stamp, c.req.query('confirm_foreign') === '1')) {
    throw new HttpError(409, 'run_not_owned', foreignRunDeleteMessage(runId, stamp, c.req.header(CALLER_HEADER)))
  }
  // 删行前摘除内存调度态：「取消→删除」窗口内链可能仍在收敛，同步摘净 active/wakeRequested 后链残躯抛
  // RunGoneError 一次性收口，不会再被唤醒重启或对已删记录补写。
  engine.detachForDeletion([runId])
  const purged = await purgeRunRecords([runId])
  // 批内删除 → 批次计数权威重算（防 total/finished 悬空不收敛）
  if (run.batchId !== null) await recountBatch(run.batchId)
  removeRunLogFiles([runId])
  return c.json({ ok: true, ...purged })
}))

// POST /runs/:id/resume —— 断点续跑：failed/cancelled 就地重置原 run（保留 succeeded 步骤/任务与产物，重跑其余部分）；
// 轻松创作批准链已退场：历史 easy run 进入下方分支由 retryCreation 显式只读拒绝（410 easy_retired）；历史孤儿派生只认领既有 run 不新建
runsRoutes.post('/runs/:id/resume', h(async (c) => {
  const runId = idParam(c)
  const src = await findRun(runId)
  if (!src) return notFound(c, `run ${runId}`)
  // 单次读取请求体：核验确认开关与连续性续跑字段共用同一份原文，
  // 避免 Hono body 二次读取的语义漂移
  const rawBody = await c.req.text()
  // 只有 confirm_ambiguous 在本路由有读者；前端另送的 accept_config_drift / accept_unpriced
  // 是续跑知情确认，服务端不再据此拒绝（原先唯一读者是已退场的批准链分支）。
  const { confirmAmbiguous } = parseResumeFlags(rawBody)
  // 按显式链标记判定；存量 NULL 必须先由启动回填冻结身份。轻松创作批准链已退场：
  // 历史 easy run 不在专业端走朴素 generic resume（避免把已拿到外部 taskId 的在途任务归零重投），
  // 仍进入下方分支，由 retryCreation 统一抛 410 easy_retired 显式只读拒绝（不触达任何续跑写入）。
  if (isEasyChainRun(src)) {
    const sess = await db
      .select()
      .from(creationSessions)
      .where(eq(creationSessions.runId, runId))
      .orderBy(desc(creationSessions.id))
      .limit(1)
    const s = sess[0]
    if (!s) {
      throw new HttpError(409, 'creation_confirmation_required', '该运行由轻松创作发起，请在轻松创作中核验并恢复，避免重复计费')
    }
    // retryCreation 恒抛 410 easy_retired（批准链写侧已整体退场），本分支到此为止：既不触达续跑写入，
    // 也不落入下方通用 resume——后者会把已拿到外部 taskId 的在途任务归零重投。
    // 请求体的 confirm_ambiguous / accept_config_drift / accept_unpriced 对历史 easy run 一律不生效。
    try {
      await retryCreation(s.id)
    } catch (err) {
      // CreationError 的 HTTP 翻译只在创作域路由自带边界，运行路由在此转成同一码面（不退化成兜底 503）
      if (err instanceof CreationError) throw new HttpError(err.status, err.code, err.message)
      throw err
    }
  }
  // 历史孤儿派生认领需要回绑创建会话：只有对话调度来源的 run 才可能持有会话。
  const creationSession = isCreationChatRun(src) ? await findCreationSessionForRun(src) : null
  if (!['failed', 'cancelled', 'completed_awaiting_delivery'].includes(src.status)) {
    throw new HttpError(400, 'bad_status', `仅 failed/cancelled/completed_awaiting_delivery 可续跑（当前 ${src.status}）；如需重跑请直接新建 run`)
  }
  // 自主循环 run：工作区轮次名下的 run 交回工作区同链恢复（轮次与 run 一起回运行态）；
  // 旧自主循环 run 用同一 run 就地再入循环。通用续跑只认模板快照里的静态步骤，
  // 对空模板的自主循环 run 会直接判完成而不真正继续。
  if (src.templateKey === AGENT_LOOP_KIND) {
    let resumed: { turnId: number; duplicate: boolean } | null = null
    try {
      resumed = await resumeWorkspaceTurnByRun(runId)
    } catch (err) {
      if (err instanceof CreationError) throw new HttpError(err.status, err.code, err.message)
      throw err
    }
    if (resumed) {
      const fresh = await findRun(runId)
      return c.json({ run: toRunView(fresh ?? src), mode: 'same_run' }, 202)
    }
    const claimed = await resumeClaimWrite(() => db.transaction((tx) => claimRunForResume(tx, runId)))
    void runAgentLoopAutoReentry(claimed)
      .then(() => notifyRunSettled(claimed.id))
      .catch(async (err) => {
        await revertAgentLoopReentry(claimed, err)
        const message = err instanceof Error ? err.message : String(err)
        await db
          .update(pipelineRuns)
          .set({ status: 'failed', error: `自主循环续跑失败：${message}`, completedAt: Date.now(), updatedAt: Date.now() })
          .where(and(eq(pipelineRuns.id, claimed.id), inArray(pipelineRuns.status, ['queued', 'running'])))
      })
    return c.json({ run: toRunView(claimed), mode: 'same_run' }, 202)
  }
  // 续跑前复检：只校验待执行（未成功/未跳过）的步骤——配置在失败期间被改坏（如实例型号不可执行）
  // 时当场拒绝并给行动指引，而不是重放同一失败 8 次。
  await assertRunPreflight(src, { onlyStepKeys: await pendingStepKeysOf(runId) })
  const verifiedFailedTaskIds = parseVerifiedFailedTaskIds(rawBody)
  // 受理状态不明的付费请求对任何 run 都必须先核验（不再只限对话调度来源）。
  const ambiguous = await findAmbiguousTaskIds(runId)
  if (ambiguous.length && !confirmAmbiguous) {
    throw new HttpError(409, 'needs_verification', `存在受理状态不明的付费请求（任务 #${ambiguous.join('、#')}），可能已在供应商侧计费；请先核验，确认后携带 confirm_ambiguous=true 再续跑`)
  }
  // 闸门复查刷新全局上限：startRun 同步读缓存，陈旧缓存会把本应 defer 的 run 拉起
  await refreshGlobalConcurrency()
  // 历史孤儿派生认领保持原逻辑：认领既有 run，零计费、不新建
  const orphan = await findAdoptableOrphan(src)
  if (orphan) {
    const adopted = await db.transaction(async (tx) => {
      const fresh = await adoptDerivedRun(tx, orphan, src)
      if (creationSession) await rebindCreationSession(tx, creationSession, src.id, fresh.id, 'resume-adopt')
      return fresh
    })
    await activatePausedWorkflow(adopted.workflowId)
    if (adopted.status === 'queued' && !engine.isRunning(adopted.id)) engine.startRun(adopted.id)
    await linkEpisode(adopted.projectId, adopted.input, adopted.id)
    return c.json({ run: toRunView(adopted), mode: 'derived' }, 202)
  }
  // 历史派生后继（终态或在途）都阻断：任务已迁走，在祖先上续跑会重复付费。
  // 该判断在事务外，领域错误在此就地翻译为 HTTP 状态，避免落入兜底 400 而丢掉 already_resumed 码。
  try {
    await assertNoDerivedSuccessor(db, runId)
  } catch (err) {
    if (err instanceof InPlaceResumeError) throw new HttpError(err.status, err.code, err.message)
    throw err
  }
  // 预算闸门：续跑重新提交失败步骤 = 新付费承诺
  const budgetHit = await checkBudget({ projectId: src.projectId })
  if (budgetHit) throw new HttpError(409, budgetHit.code, budgetHit.message)
  const request = parseResumeContinuityRequest(rawBody)
  let resumed: PipelineRun
  try {
    // 认领事务串行化：并发续跑的输家读到的已是 queued，稳定返回 409 already_resuming，
    // 不会把单连接上的 SQLITE_BUSY 泄漏成兜底 400
    resumed = await resumeClaimWrite(() => db.transaction(async (tx) => {
      const decision = await prepareContinuityResume(tx, src.id, request)
      const run = await claimRunForResume(tx, src.id)
      // 先认领再校验任务资格：并发输家应看到 already_resuming，而不是赢家重置后过期的任务状态。
      await assertResumeTasksEligible(tx, src.id, verifiedFailedTaskIds)
      await resetRunForResume(tx, run, {
        verifiedFailedTaskIds,
        continuity: decision,
        source: 'run_detail',
        previousError: src.error,
      })
      return run
    }))
  } catch (err) {
    if (err instanceof ContinuityError) throw new HttpError(err.status, err.code, err.message)
    if (err instanceof InPlaceResumeError) throw new HttpError(err.status, err.code, err.message)
    throw err
  }
  await startResumedRunInPlace(resumed)
  await linkEpisode(resumed.projectId, resumed.input, resumed.id)
  return c.json({ run: toRunView(resumed), mode: 'same_run' }, 202)
}))

/** 续跑的显式确认开关（空体/非法 JSON 视为未确认）。 */
function parseResumeFlags(raw: string): { confirmAmbiguous: boolean } {
  if (!raw.trim()) return { confirmAmbiguous: false }
  try {
    const body = JSON.parse(raw) as Record<string, unknown>
    return { confirmAmbiguous: body['confirm_ambiguous'] === true }
  } catch {
    return { confirmAmbiguous: false }
  }
}

/** 核验重投名单：正整数、最多 100 个、去重；类型非法 400，空体视为未携带。 */
function parseVerifiedFailedTaskIds(raw: string): number[] {
  if (!raw.trim()) return []
  let body: Record<string, unknown>
  try {
    body = JSON.parse(raw) as Record<string, unknown>
  } catch {
    return []
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return []
  const value = body['verified_failed_task_ids']
  if (value === undefined || value === null) return []
  if (
    !Array.isArray(value) ||
    value.length > 100 ||
    value.some((id) => typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)
  ) {
    throw new HttpError(400, 'bad_input', 'verified_failed_task_ids 需为不超过 100 个的正整数任务 id')
  }
  return [...new Set(value as number[])]
}

/** 「受理状态不明」任务 id 列表（与详情面/任务重试同一判据 isAmbiguousSubmitted）。 */
async function findAmbiguousTaskIds(runId: number): Promise<number[]> {
  const rows = await db
    .select({ id: genTasks.id, status: genTasks.status, attempts: genTasks.attempts, taskId: genTasks.taskId, resultAssetId: genTasks.resultAssetId })
    .from(genTasks)
    .where(eq(genTasks.runId, runId))
  return rows.filter(isAmbiguousSubmitted).map((t) => t.id)
}

/** 续跑任务标签：供应商任务号与镜头号不在详情面重算，按类型 + 主键自解释。 */
function resumeTaskLabel(t: { id: number; kind: string }): string {
  const kind =
    ({ video: '视频', image: '图像', audio: '音频', asr: '转写', text: '文本' } as Record<string, string>)[t.kind] ?? t.kind
  return `${kind}任务 #${t.id}`
}

/** 解析普通续跑的连续性请求字段。body 解析失败与 easy 分支同口径视为「未携带」
 * （fail-closed：需要批准的决策以 409 呈现，绝不静默降级）；字段类型非法则显式 400。
 * 批准句柄原样透传，归属/状态/哈希/文档全字段校验交由 readContext。 */
function parseResumeContinuityRequest(raw: string): ResumeContinuityRequest {
  if (!raw.trim()) return {}
  let body: Record<string, unknown>
  try {
    body = JSON.parse(raw) as Record<string, unknown>
  } catch {
    return {}
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return {}
  const request: ResumeContinuityRequest = {}
  if (body['continuity_approval'] !== undefined && body['continuity_approval'] !== null) {
    request.continuityApproval = body['continuity_approval'] as Approval
  }
  const unknownUseId = body['unknown_use_id']
  if (unknownUseId !== undefined && unknownUseId !== null) {
    if (typeof unknownUseId !== 'number' || !Number.isSafeInteger(unknownUseId) || unknownUseId <= 0) {
      throw new HttpError(400, 'bad_input', 'unknown_use_id 需为正整数（消费台账行 id）')
    }
    request.unknownUseId = unknownUseId
  }
  if (body['accept_possible_duplicate_cost'] !== undefined && body['accept_possible_duplicate_cost'] !== null) {
    if (body['accept_possible_duplicate_cost'] !== true) {
      throw new HttpError(400, 'bad_input', 'accept_possible_duplicate_cost 仅接受 true（显式接受可能的重复计费）')
    }
    request.acceptPossibleDuplicateCost = true
  }
  return request
}

// POST /runs/:id/steps/:stepKey/rerun —— 引擎级单步重跑（复用/重置该步子任务；succeeded 步骤全跳过）
runsRoutes.post('/runs/:id/steps/:stepKey/rerun', h(async (c) => {
  const runId = idParam(c)
  const stepKey = c.req.param('stepKey')
  if (!stepKey) throw new HttpError(400, 'bad_step_key', 'stepKey 路径参数缺失')
  let body: Record<string, unknown> = {}
  const raw = await c.req.text()
  if (raw.trim()) {
    try {
      body = JSON.parse(raw) as Record<string, unknown>
    } catch {
      throw new HttpError(400, 'bad_json', '请求体非合法 JSON')
    }
  }
  const resetTasks = body['reset_tasks'] === true
  const rerunRun = await findRun(runId)
  if (!rerunRun) return notFound(c, `run ${runId}`)
  await assertRunPreflight(rerunRun, { onlyStepKeys: [stepKey] })
  const result = await wb(() => resetStepForRerun(runId, stepKey, { resetTasks }))
  engine.startRun(runId)
  const note = !result.hasTasks
    ? `已重置「${stepDisplayTitle(null, result.stepKey)}」并重新入队（该步骤无子任务，将整体重新执行；下游产物不变，如需生效请重跑下游或重新合成）`
    : resetTasks
      ? `已重置「${stepDisplayTitle(null, result.stepKey)}」及全部 ${result.tasksTotal} 个子任务并重新入队（将全量重新执行）`
      : `已重置「${stepDisplayTitle(null, result.stepKey)}」并重新入队；成功子任务将复用（${result.tasksSucceeded} 个），预计执行 ${result.tasksReset} 个`
  return c.json({
    ok: true,
    run_id: runId,
    step_key: result.stepKey,
    has_tasks: result.hasTasks,
    tasks_total: result.tasksTotal,
    tasks_succeeded: result.tasksSucceeded,
    note,
  })
}))

// GET /runs/:id/steps/:stepKey/rerun-cascade —— 级联重跑预览（只读：级联步骤清单 + 预估计费子任务数；?reset_tasks=1 影响目标步复用/全量口径）
runsRoutes.get('/runs/:id/steps/:stepKey/rerun-cascade', h(async (c) => {
  const runId = idParam(c)
  const stepKey = c.req.param('stepKey')
  if (!stepKey) throw new HttpError(400, 'bad_step_key', 'stepKey 路径参数缺失')
  const resetTasks = c.req.query('reset_tasks') === '1' || c.req.query('reset_tasks') === 'true'
  const view = await wb(() => describeChainRerun(runId, stepKey, { resetTasks }))
  return c.json({ ...view, run_id: view.runId, step_key: view.stepKey })
}))

// POST /runs/:id/steps/:stepKey/rerun-cascade —— 级联重跑（从该步起重跑到末尾：目标步尊重 reset_tasks，下游一律全量重置后 startRun）
runsRoutes.post('/runs/:id/steps/:stepKey/rerun-cascade', h(async (c) => {
  const runId = idParam(c)
  const stepKey = c.req.param('stepKey')
  if (!stepKey) throw new HttpError(400, 'bad_step_key', 'stepKey 路径参数缺失')
  let body: Record<string, unknown> = {}
  const raw = await c.req.text()
  if (raw.trim()) {
    try {
      body = JSON.parse(raw) as Record<string, unknown>
    } catch {
      throw new HttpError(400, 'bad_json', '请求体非合法 JSON')
    }
  }
  const resetTasks = body['reset_tasks'] === true
  const cascadeRun = await findRun(runId)
  if (!cascadeRun) return notFound(c, `run ${runId}`)
  const cascadeView = await wb(() => describeChainRerun(runId, stepKey, { resetTasks }))
  await assertRunPreflight(cascadeRun, { onlyStepKeys: cascadeView.chain.map((c) => c.stepKey) })
  const result = await wb(() => resetChainForRerun(runId, stepKey, { resetTasks }))
  engine.startRun(runId)
  return c.json({
    ok: true,
    run_id: result.runId,
    step_key: result.stepKey,
    chain: result.chain,
    total_tasks_to_run: result.totalTasksToRun,
    charged_steps: result.chargedSteps,
    note: result.note,
  }, 202)
}))

// GET /runs/:id/steps/:stepKey/revisions —— 步骤文本产物版本链（倒序 + current 标记）
// 数据源：同 run 同 step 的 kind='text' 未删资产行（每次文本写入/reject 重跑/text_override 定稿各产生一版）
runsRoutes.get('/runs/:id/steps/:stepKey/revisions', h(async (c) => {
  const runId = idParam(c)
  const stepKey = c.req.param('stepKey')
  if (!stepKey) throw new HttpError(400, 'bad_step_key', 'stepKey 路径参数缺失')
  const run = await findRun(runId)
  if (!run) return notFound(c, `run ${runId}`)
  const stepRows = await db
    .select()
    .from(pipelineSteps)
    .where(and(eq(pipelineSteps.runId, runId), eq(pipelineSteps.stepKey, stepKey)))
    .limit(1)
  const step = stepRows[0]
  if (!step) return notFound(c, `步骤 ${stepDisplayTitle(null, stepKey)}`)
  const rows = await db
    .select()
    .from(assets)
    .where(and(eq(assets.runId, runId), eq(assets.stepId, step.id), eq(assets.kind, 'text'), isNull(assets.deletedAt)))
    .orderBy(desc(assets.createdAt), desc(assets.id))
  // current = 步骤当前产物（output.asset_ids[0]）；无文本产物 → 空列表（非 404）
  const output = parseJsonColumnOrText(step.output) as { asset_ids?: number[] } | null
  const currentId = output?.asset_ids?.[0]
  return c.json({
    items: rows.map((a) => ({ assetId: a.id, name: a.name, createdAt: a.createdAt, current: a.id === currentId })),
  })
}))

// PATCH /runs/:id/params —— 集级参数热调（受限 + 留痕）
// 状态门：queued|running|waiting_input|failed（失败 run 可先调参再重跑）；组内字段级深合并（改 image.model 不影响既有 image.size）
// 可空字段传 null = 清除该键覆盖（如 compliance.enabled 回落品牌设置）；其余键不可删
// 生效：未执行步骤经 createStepContext 每步重读 run.input（已开始步骤与 in-flight 任务不受影响）
// 留痕：run.input._params_log 追加 { at, changes:[{group,key,from,to}], source:'user' }
const HOT_TUNABLE_STATUSES = ['queued', 'running', 'waiting_input', 'failed'] as const
runsRoutes.patch('/runs/:id/params', h(async (c) => {
  const runId = idParam(c)
  const run = await findRun(runId)
  if (!run) return notFound(c, `run ${runId}`)
  if (isEasyChainRun(run)) throw new HttpError(410, 'easy_retired', EASY_CHAIN_EXECUTE_DENIED_MESSAGE)
  if (!(HOT_TUNABLE_STATUSES as readonly string[]).includes(run.status)) {
    throw new HttpError(409, 'run_settled', `run 已终态（${run.status}）：参数热调仅限排队/运行/等待审阅/失败待重跑的 run`)
  }
  const body = await c.req.json().catch(() => { throw new HttpError(400, 'bad_json', '请求体非合法 JSON') })
  const { params, errors } = validateRunParams(body['params'])
  if (errors.length > 0) throw new HttpError(400, 'bad_params', errors.join('；'))
  // 组内字段级深合并 + 变更清单（仅实际变化键入 changes；无变化 → 幂等返回，不写留痕）
  const root = parseJsonColumnOrText(run.input)
  const input = (root && typeof root === 'object' && !Array.isArray(root) ? { ...(root as Record<string, unknown>) } : {}) as Record<string, unknown>
  const oldParams = readRunParams(run.input)
  const merged: Record<string, Record<string, unknown>> = {}
  for (const g of PARAM_GROUPS) {
    const old = oldParams[g]
    if (old && Object.keys(old).length) merged[g] = { ...old }
  }
  const changes: Array<{ group: string; key: string; from: unknown; to: unknown }> = []
  for (const [g, fields] of Object.entries(params)) {
    const group = (merged[g] ??= {})
    for (const [k, v] of Object.entries(fields ?? {})) {
      if (v === null) {
        // 清除覆盖：键上有实际值才留痕；无覆盖（缺键或已是 null）时幂等跳过
        if (group[k] !== undefined && group[k] !== null) changes.push({ group: g, key: k, from: group[k], to: null })
        delete group[k]
        continue
      }
      if (group[k] === v) continue
      changes.push({ group: g, key: k, from: group[k] ?? null, to: v })
      group[k] = v
    }
    if (Object.keys(group).length === 0) delete merged[g]
  }
  if (changes.length === 0) return c.json({ run: toRunView(run), applied: [] })
  const plog = Array.isArray(input['_params_log']) ? [...(input['_params_log'] as unknown[])] : []
  plog.push({ at: Date.now(), changes, source: 'user' })
  input['_params'] = merged
  input['_params_log'] = plog
  // 热调预演预检：改 provider/model/档位等先看新设置是否还能落到可执行实例，不通过则不落库
  await assertRunPreflight(run, { onlyStepKeys: await pendingStepKeysOf(runId), inputOverride: input })
  // 条件写：仅当仍处可热调状态才落库（闭合前置检查与写入之间的终态竞态窗口）
  const upd = await db
    .update(pipelineRuns)
    .set({ input: JSON.stringify(input), updatedAt: Date.now() })
    .where(and(eq(pipelineRuns.id, runId), inArray(pipelineRuns.status, [...HOT_TUNABLE_STATUSES])))
  if (upd.rowsAffected === 0) throw new HttpError(409, 'run_settled', 'run 已终态：本次参数未写入（与终态并发）')
  const fresh = await findRun(runId)
  return c.json({ run: toRunView(fresh!), applied: changes })
}))
// POST /runs/:id/quality —— 触发四维评分（引文完整度/角色一致性/剧情连贯度/费用效率），结果写入 quality_scores
runsRoutes.post('/runs/:id/quality', h(async (c) => {
  const runId = idParam(c)
  const run = await findRun(runId)
  if (!run) return notFound(c, `run ${runId}`)
  const body = await c.req.json().catch(() => { throw new HttpError(400, 'bad_json', '请求体非合法 JSON') })
  const { episodeIdx, weights } = body
  if (typeof episodeIdx !== 'number' || !Number.isInteger(episodeIdx) || episodeIdx < 0) {
    throw new HttpError(400, 'bad_episode_idx', 'episodeIdx 必须是非负整数')
  }
  const result = await scoreQuality({ runId, episodeIdx, weights })
  return c.json({ score: result }, 202)
}))

// GET /runs/:id/quality/:episodeIdx —— 查询单集评分
runsRoutes.get('/runs/:id/quality/:episodeIdx', h(async (c) => {
  const runId = idParam(c)
  const rawEpisode = c.req.param('episodeIdx')
  if (!rawEpisode) throw new HttpError(400, 'bad_episode_idx', 'episodeIdx 路径参数缺失')
  const episodeIdx = parseInt(rawEpisode)
  if (!Number.isInteger(episodeIdx) || episodeIdx < 0) {
    throw new HttpError(400, 'bad_episode_idx', 'episodeIdx 必须是非负整数')
  }
  const rows = await db
    .select()
    .from(qualityScores)
    .where(and(eq(qualityScores.runId, runId), eq(qualityScores.episodeIdx, episodeIdx)))
    .limit(1)
  const score = rows[0]
  if (!score) return notFound(c, `run ${runId} 第 ${episodeIdx} 集评分`)
  return c.json({
    score: {
      citationScore: score.citationScore,
      consistencyScore: score.consistencyScore,
      coherenceScore: score.coherenceScore,
      costScore: score.costScore,
      overallScore: score.overallScore,
      metadata: JSON.parse(score.metadata),
      evaluability: JSON.parse(score.evaluability),
    },
    createdAt: new Date(score.createdAt).toISOString(),
  })
}))

// GET /runs/:id/quality —— 查询本 run 全部集评分
runsRoutes.get('/runs/:id/quality', h(async (c) => {
  const runId = idParam(c)
  const rows = await db
    .select()
    .from(qualityScores)
    .where(eq(qualityScores.runId, runId))
    .orderBy(qualityScores.episodeIdx)
  return c.json({
    scores: rows.map((s) => ({
      episodeIdx: s.episodeIdx,
      citationScore: s.citationScore,
      consistencyScore: s.consistencyScore,
      coherenceScore: s.coherenceScore,
      costScore: s.costScore,
      overallScore: s.overallScore,
      metadata: JSON.parse(s.metadata),
      evaluability: JSON.parse(s.evaluability),
    })),
    episodeCount: rows.length,
  })
}))

// POST /system/recover —— 手动触发崩溃恢复（幂等；诊断用）
runsRoutes.post('/system/recover', h(async (c) => {
  const { requeued } = await recoverInterruptedState()
  await Promise.allSettled(requeued.map((id) => engine.startRun(id)))
  return c.json({ ok: true, requeued })
}))

async function findRun(id: number) {
  const rows = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, id)).limit(1)
  return rows[0] ?? null
}

/** 既有 run 的链路预检闸：待执行步骤落不到可执行实例时 409 并给出结构化 issue 文案 */
async function assertRunPreflight(
  run: PipelineRun,
  opts?: { onlyStepKeys?: string[]; inputOverride?: Record<string, unknown> },
): Promise<void> {
  const issues = await preflightExistingRun(run, opts)
  if (issues.length > 0) throw new HttpError(409, 'chain_preflight_failed', formatChainIssues(issues))
}
