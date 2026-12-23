/**
 * scripts/probe-m11.ts 的 rerun / cascade 两节（≤800 行红线拆分，断言逐字保留）。
 * 运行期服务在本模块内动态 import（入口已建立隔离环境），与拆分前 main() 内 import 时序等价。
 */
import { and, eq } from 'drizzle-orm'
import type { M11Ctx } from '../ctx'

export async function sectionRerun(ctx: M11Ctx): Promise<void> {
  const { WorkbenchError, resetStepForRerun } = await import('../../../../src/services/shot')
  const { genTasks } = await import('../../../../src/db/schema')
  const { db, seedRun, check, errOf, getTask, getStep, getRun, setStepStatus, setRunStatus } = ctx

  // ---- 复用模式（默认）：succeeded 任务不动、tasksReset = 非 succeeded 数 ----
  const s1 = await seedRun()
  const r1 = await resetStepForRerun(s1.runId, 'gen_images', {})
  check(
    r1.hasTasks && r1.tasksTotal === 2 && r1.tasksSucceeded === 1 && r1.tasksReset === 1,
    `复用模式计数（total=${r1.tasksTotal} succ=${r1.tasksSucceeded} reset=${r1.tasksReset}）`,
  )
  const t1r = await getTask(s1.t1)
  check(t1r.status === 'succeeded' && t1r.attempts === 3, '复用模式：succeeded 任务未动（status/attempts）')
  const t2r = await getTask(s1.t2)
  check(t2r.status === 'failed' && t2r.attempts === 2 && t2r.errorMsg === '生成失败', '复用模式：failed 任务未动（执行期幂等段归零）')
  const st1 = await getStep(s1.imgStepId)
  const ru1 = await getRun(s1.runId)
  check(st1.status === 'pending' && st1.error === null && st1.completedAt === null, 'step → pending（清 error/completedAt）')
  check(
    ru1.status === 'queued' && ru1.error === null && ru1.completedAt === null && ru1.currentStepKey === null,
    'run → queued（清 error/completedAt/currentStepKey）',
  )

  // ---- reset_tasks=true：全量归零 + resultAssetId 保留 ----
  const s2 = await seedRun()
  // [审计·重生成收口] 预置旧第三方 task_id：全量重做=重生成，必须清空令其重新提交（否则 ai-video 续轮询旧成片）
  await db.update(genTasks).set({ taskId: 'EXT-RERUN' }).where(eq(genTasks.id, s2.t1))
  const r2 = await resetStepForRerun(s2.runId, 'gen_images', { resetTasks: true })
  check(r2.tasksTotal === 2 && r2.tasksSucceeded === 1 && r2.tasksReset === 2, `全量：tasksReset=total（${r2.tasksReset}）`)
  const t1r2 = await getTask(s2.t1)
  check(
    t1r2.status === 'pending' && t1r2.attempts === 0 && t1r2.completedAt === null && t1r2.errorMsg === null,
    '全量：succeeded 任务归零（pending/attempts/errorMsg/completedAt）',
  )
  check(t1r2.resultAssetId === s2.imgA, `全量：resultAssetId 保留（${t1r2.resultAssetId}）`)
  check(t1r2.taskId === null, '全量重做清空外部 task_id（regen 语义：强制重新提交）')
  const t2r2 = await getTask(s2.t2)
  check(t2r2.status === 'pending' && t2r2.attempts === 0, '全量：failed 任务归零')

  // ---- 无任务步骤（ffmpeg_merge）：hasTasks=false 选项忽略 ----
  const s3 = await seedRun()
  const r3 = await resetStepForRerun(s3.runId, 'compose_video', {})
  check(!r3.hasTasks && r3.tasksTotal === 0 && r3.tasksReset === 0, '无任务步骤：hasTasks=false / tasksReset=0')
  const s4 = await seedRun()
  const r4 = await resetStepForRerun(s4.runId, 'compose_video', { resetTasks: true })
  check(!r4.hasTasks && r4.tasksReset === 0 && (await getRun(s4.runId)).status === 'queued', '无任务 + reset_tasks=true：不报错（选项忽略）')

  // ---- 校验拒绝矩阵 ----
  const s5 = await seedRun()
  const eNf = await errOf(() => resetStepForRerun(s5.runId, 'nope', {}))
  check(eNf instanceof WorkbenchError && eNf.code === 'not_found', '未知步骤 → not_found')
  const eSkip = await errOf(() => resetStepForRerun(s5.runId, 'subtitle', {}))
  check(eSkip instanceof WorkbenchError && eSkip.code === 'bad_step_status', 'skipped 目标 → bad_step_status')
  await setStepStatus(s5.voiceStepId, 'failed')
  const eOther = await errOf(() => resetStepForRerun(s5.runId, 'gen_images', {}))
  check(eOther instanceof WorkbenchError && eOther.code === 'other_failed', '存在其他失败步骤 → other_failed')
  await setStepStatus(s5.voiceStepId, 'succeeded')
  await setRunStatus(s5.runId, 'running')
  const eAct = await errOf(() => resetStepForRerun(s5.runId, 'gen_images', {}))
  check(eAct instanceof WorkbenchError && eAct.code === 'run_active', 'run running → run_active')
  await setRunStatus(s5.runId, 'queued')
  const eAct2 = await errOf(() => resetStepForRerun(s5.runId, 'gen_images', {}))
  check(eAct2 instanceof WorkbenchError && eAct2.code === 'run_active', 'run queued → run_active')
  await setRunStatus(s5.runId, 'cancelled')
  const eCan = await errOf(() => resetStepForRerun(s5.runId, 'gen_images', {}))
  check(eCan instanceof WorkbenchError && eCan.code === 'run_cancelled', 'run cancelled → run_cancelled')
  await setRunStatus(s5.runId, 'weird')
  const eBad = await errOf(() => resetStepForRerun(s5.runId, 'gen_images', {}))
  check(eBad instanceof WorkbenchError && eBad.code === 'bad_status', '未知 run 状态 → bad_status')
}

export async function sectionCascade(ctx: M11Ctx): Promise<void> {
  const { WorkbenchError, resetStepForRerun, describeChainRerun, resetChainForRerun } = await import('../../../../src/services/shot')
  const { pipelineRuns, pipelineSteps, genTasks } = await import('../../../../src/db/schema')
  const { db, pid, T0, check, errOf, getStep, getRun, getTask, setStepStatus, setRunStatus, mkStep } = ctx

  // easy-* 批准链模板已随退场从出厂盘下架：isCreationTemplate 对退场键由名单短路命中，
  // 本节的 easy-video 守卫断言不再依赖隔离环境里存在该 YAML，原「拷入模板种子」一步随之删除。

  // 线性快照模板（无 after → 默认依赖前一步），与种子步骤键一一对应；templateForRun 采用快照
  const chainKeysList = ['make_storyboard', 'gen_images', 'voice', 'subtitle', 'compose_video']
  const actionOf = (k: string): string =>
    k === 'gen_images' ? 'ai_image' : k === 'voice' ? 'tts' : k === 'subtitle' ? 'subtitle' : k === 'compose_video' ? 'ffmpeg_merge' : 'ai_text'
  const snapOf = (key: string) => JSON.stringify({
    key,
    version: 1,
    name: 'cascade probe',
    genre: 'other',
    inputs: [],
    defaults: {},
    steps: chainKeysList.map((k) => ({ key: k, action: actionOf(k), title: k, inputs: {} })),
  })

  /**
   * 种子（用户真实卡点）：make_storyboard(succ) → gen_images(succ, t1 succ + t2 failed)
   * → voice(FAILED) → subtitle(pending) → compose_video(pending)；run=failed。
   * 单步重跑 gen_images 因 voice failed 被禁（other_failed）；级联则把 voice 及下游纳入重置集合→放行。
   */
  const seedChainRun = async (opts?: { templateKey?: string; status?: string }): Promise<{ runId: number; ms: number; gi: number; vo: number; sub: number; t1: number; t2: number; mst: number }> => {
    const templateKey = opts?.templateKey ?? 'probe-cascade'
    const status = opts?.status ?? 'failed'
    const runId = (
      await db
        .insert(pipelineRuns)
        .values({
          projectId: pid,
          templateKey,
          chainKind: templateKey === 'easy-video' ? 'easy' : 'route',
          templateSnapshot: snapOf(templateKey),
          status,
          input: JSON.stringify({ episode_number: 1 }),
          currentStepKey: 'voice',
          createdAt: T0,
          updatedAt: T0,
        })
        .returning()
    )[0]!.id
    const ms = await mkStep(runId, 1, 'make_storyboard', 'ai_text')
    const gi = await mkStep(runId, 2, 'gen_images', 'ai_image')
    const vo = await mkStep(runId, 3, 'voice', 'tts', 'failed')
    const sub = await mkStep(runId, 4, 'subtitle', 'subtitle', 'pending')
    await mkStep(runId, 5, 'compose_video', 'ffmpeg_merge', 'pending')
    const mkT = async (stepId: number, status: string, params: Record<string, unknown>): Promise<number> =>
      (
        await db
          .insert(genTasks)
          .values({ projectId: pid, runId, stepId, kind: 'image', provider: 'probe', params: JSON.stringify(params), status, attempts: 1, createdAt: T0, updatedAt: T0 })
          .returning()
      )[0]!.id
    const t1 = await mkT(gi, 'succeeded', { shotId: 's01' })
    const t2 = await mkT(gi, 'failed', { shotId: 's02' })
    const mst = await mkT(ms, 'succeeded', {})
    await mkT(vo, 'failed', {})
    // 预置旧产物（级联清 output 断言）
    await db.update(pipelineSteps).set({ output: JSON.stringify({ asset_ids: [999] }) }).where(eq(pipelineSteps.id, gi))
    await db.update(pipelineSteps).set({ output: JSON.stringify({ asset_ids: [998] }) }).where(eq(pipelineSteps.id, vo))
    return { runId, ms, gi, vo, sub, t1, t2, mst }
  }

  // ---- A. 对比：单步重跑被禁、级联放行 ----
  const a = await seedChainRun()
  const eSingle = await errOf(() => resetStepForRerun(a.runId, 'gen_images', {}))
  check(eSingle instanceof WorkbenchError && eSingle.code === 'other_failed', 'A 单步重跑 gen_images（下游 voice failed）→ other_failed（现状死角）')
  const dA = await describeChainRerun(a.runId, 'gen_images', { resetTasks: true })
  const chainA = dA.chain.map((c) => c.stepKey)
  check(
    JSON.stringify(chainA) === JSON.stringify(['gen_images', 'voice', 'subtitle', 'compose_video']),
    `A 级联集合=目标+传递下游（实际 ${chainA.join('/')}）`,
  )
  check(!chainA.includes('make_storyboard'), 'A 上游 make_storyboard 不入级联集合')
  check(dA.chargedSteps === 2 && dA.totalTasksToRun === 5, `A 预览计数（charged=${dA.chargedSteps} totalToRun=${dA.totalTasksToRun}，gen_images2+voice1+subtitle1整体+compose1整体）`)
  // [审计·重生成收口] 预置旧 task_id：级联目标步 reset_tasks=true 属全量重做 → 必清（重新提交）
  await db.update(genTasks).set({ taskId: 'EXT-CHAIN-REGEN' }).where(eq(genTasks.id, a.t1))
  const rA = await resetChainForRerun(a.runId, 'gen_images', { resetTasks: true })
  check(rA.chain.length === 4 && (await getRun(a.runId)).status === 'queued', 'A 执行：4 步入 pending、run → queued')
  const giA = await getStep(a.gi)
  const voA = await getStep(a.vo)
  check(giA.status === 'pending' && giA.output === null && voA.status === 'pending' && voA.output === null, 'A 级联步清 output 并置 pending')
  const t1A = await getTask(a.t1)
  const t2A = await getTask(a.t2)
  check(t1A.status === 'pending' && t2A.status === 'pending', 'A 目标步 reset_tasks=true：gen_images 全量任务归零')
  check((await getTask(a.t1)).taskId === null, 'A 级联全量重做清空外部 task_id（regen 语义：强制重新提交）')
  const msA = await getStep(a.ms)
  const mstA = await getTask(a.mst)
  check(msA.status === 'succeeded' && mstA.status === 'succeeded', 'A 防重复扣费：上游 make_storyboard 步骤/任务保持 succeeded 未动')

  // ---- B. 目标复用（resetTasks=false）：仅重置非 succeeded，下游仍全量 ----
  const b = await seedChainRun()
  // [审计·重生成收口] 目标复用下 failed 任务属“重试”（非重生成）→ 保留 task_id 令引擎续轮询已受理任务（避免重复计费）
  await db.update(genTasks).set({ taskId: 'EXT-CHAIN-REUSE' }).where(eq(genTasks.id, b.t2))
  const rB = await resetChainForRerun(b.runId, 'gen_images', { resetTasks: false })
  const giB = rB.chain.find((c) => c.isTarget)!
  const voB = rB.chain.find((c) => c.stepKey === 'voice')!
  check(giB.tasksToRun === 1 && giB.tasksTotal === 2, 'B 目标复用：gen_images tasksToRun=非succeeded数（1/2）')
  check(voB.tasksToRun === voB.tasksTotal && voB.tasksTotal === 1, 'B 下游 voice 一律全量重置（1/1）')
  const t1B = await getTask(b.t1)
  const t2B = await getTask(b.t2)
  check(t1B.status === 'succeeded' && t2B.status === 'pending', 'B 复用：succeeded 任务不动、failed 归零')
  check((await getTask(b.t2)).taskId === 'EXT-CHAIN-REUSE', 'B 目标复用：重试的 failed 任务保留 task_id（retry 语义：续轮询不重复提交）')

  // ---- C. 级联范围外 failed 拒绝：从 subtitle 起级联（voice failed 在上游、不在集合）----
  const cRun = await seedChainRun()
  await setStepStatus(cRun.sub, 'succeeded') // 使目标步合法（succeeded），专测范围外 failed 判定
  const eC = await errOf(() => describeChainRerun(cRun.runId, 'subtitle', { resetTasks: false }))
  check(eC instanceof WorkbenchError && eC.code === 'other_failed', 'C 级联范围外存在 failed（voice）→ other_failed')

  // ---- D. 上游未就绪拒绝：make_storyboard 非 failed 但 pending ----
  const dRun = await seedChainRun()
  await setStepStatus(dRun.ms, 'pending')
  await setStepStatus(dRun.vo, 'succeeded') // 消除 in-chain failed，使失败收敛不干扰，专测上游判定
  const eD = await errOf(() => describeChainRerun(dRun.runId, 'gen_images', { resetTasks: false }))
  check(eD instanceof WorkbenchError && eD.code === 'upstream_not_ready', 'D 上游 make_storyboard pending（非终态）→ upstream_not_ready')

  // ---- E. cancelled / running run 拒绝 + 批准链退场闸（easy run 一律 410，不再按状态/任务受理分档放行）----
  const eRun = await seedChainRun()
  await setRunStatus(eRun.runId, 'cancelled')
  const eE = await errOf(() => describeChainRerun(eRun.runId, 'gen_images', {}))
  check(eE instanceof WorkbenchError && eE.code === 'run_cancelled', 'E cancelled run → run_cancelled（引导续跑）')
  // 救援放行夹具：easy-video + failed 且失败任务在途（带外部 task_id）——旧口径「合法救援放行」随批准链退场作废，改钉 410 easy_retired
  const evRun = await seedChainRun({ templateKey: 'easy-video' })
  // 歧义判定要求「无 taskId 且无产物」；补外部 task_id 使夹具不恒真：若闸仍按任务受理状态分档，此 run 会被放行——410 证明拦截只看链身份
  await db.update(genTasks).set({ taskId: 'EXT-INV-FLIGHT' }).where(and(eq(genTasks.runId, evRun.runId), eq(genTasks.status, 'failed')))
  const eE2 = await errOf(() => describeChainRerun(evRun.runId, 'gen_images', { resetTasks: true }))
  check(
    eE2 instanceof WorkbenchError && eE2.code === 'easy_retired' && eE2.status === 410,
    `E2 easy-video+failed(在途任务带 task_id) → 410 easy_retired（级联救援对已下线批准链不再放行，实际 code=${eE2 instanceof WorkbenchError ? eE2.code : String(eE2)} status=${eE2 instanceof WorkbenchError ? eE2.status : 'n/a'}）`,
  )
  // E2b：easy-video + failed 且存在「受理状态不明」任务 → 同样先落链身份 410，旧的 creation_confirmation_required 409 通道不再触达
  const evAmbRun = await seedChainRun({ templateKey: 'easy-video' })
  const eE2b = await errOf(() => describeChainRerun(evAmbRun.runId, 'gen_images', { resetTasks: true }))
  check(
    eE2b instanceof WorkbenchError && eE2b.code === 'easy_retired' && eE2b.status === 410,
    `E2b easy-video+failed(含受理状态不明任务) → 410 easy_retired（链闸先于歧义闸，实际 ${String(eE2b instanceof WorkbenchError ? eE2b.code : eE2b)}）`,
  )
  // 完成态夹具：easy-video + completed → 同样是 410 easy_retired（旧 creation_confirmation_required 指向已下线的确认通道）
  const evcRun = await seedChainRun({ templateKey: 'easy-video', status: 'completed' })
  const eE3 = await errOf(() => describeChainRerun(evcRun.runId, 'gen_images', {}))
  check(
    eE3 instanceof WorkbenchError && eE3.code === 'easy_retired' && eE3.status === 410,
    `E3 easy-video+completed → 410 easy_retired（实际 ${String(eE3 instanceof WorkbenchError ? eE3.code : eE3)}）`,
  )

  // ================= 级联目标集下发（读写同真源）三组针 =================
  // 级联范围规则的三条前端拿不到的事实（图解析不出 / 范围外 failed / 上游未就绪）改由服务端下发，
  // 前端只消费 allowed + reason。此处的职责是钉住「读侧口径 ≡ 写侧口径」，而不是再数一遍规则。
  const { assertChainRepairable, checkChainRepairable, computeCascadeTargets } = await import('../../../../src/services/shot')
  const { buildRunCanvas } = await import('../../../../src/services/canvas')
  const { stepDisplayTitle } = await import('../../../../src/services/creation-chat/agent-tool-schemas')
  const { readFileSync } = await import('node:fs')

  /** 形状种子：可控 run 态 / 逐步状态 / 从快照里删掉某步（致模板图解析不出） */
  const seedShape = async (opts: {
    runStatus?: string
    statuses?: Record<string, string>
    templateKey?: string
    dropKey?: string
  }): Promise<number> => {
    const templateKey = opts.templateKey ?? 'probe-cascade'
    const defs = chainKeysList.map((k) => ({ key: k, action: actionOf(k), title: k, inputs: {} }))
    const snap = {
      key: templateKey,
      version: 1,
      name: 'cascade probe',
      genre: 'other',
      inputs: [],
      defaults: {},
      steps: opts.dropKey ? defs.filter((d) => d.key !== opts.dropKey) : defs,
    }
    const runId = (
      await db
        .insert(pipelineRuns)
        .values({
          projectId: pid,
          templateKey,
          chainKind: templateKey === 'easy-video' ? 'easy' : 'route',
          templateSnapshot: JSON.stringify(snap),
          status: opts.runStatus ?? 'failed',
          input: JSON.stringify({ episode_number: 1 }),
          currentStepKey: 'voice',
          createdAt: T0,
          updatedAt: T0,
        })
        .returning()
    )[0]!.id
    for (let i = 0; i < chainKeysList.length; i++) {
      const k = chainKeysList[i]!
      await mkStep(runId, i + 1, k, actionOf(k), opts.statuses?.[k] ?? 'succeeded')
    }
    return runId
  }

  /** 写闸实得码（不抛错形态） */
  const writeCodeOf = async (runId: number, stepKey: string): Promise<string> => {
    try {
      await assertChainRepairable(runId, stepKey)
      return 'ok'
    } catch (e) {
      return e instanceof WorkbenchError ? e.code : `foreign:${String(e)}`
    }
  }
  /** 写闸实得契约串：code|status|message 整句 */
  const writePinOf = async (runId: number, stepKey: string): Promise<string> => {
    try {
      await assertChainRepairable(runId, stepKey)
      return 'ok'
    } catch (e) {
      return e instanceof WorkbenchError ? `${e.code}|${e.status}|${e.message}` : `foreign:${String(e)}`
    }
  }

  const seenRead = new Set<string>()
  const seenWrite = new Set<string>()
  /** 逐 stepKey 对拍读模型与写闸：reason/allowed 与抛出 code 全等，且目标键覆盖步骤行 */
  const parity = async (runId: number, label: string): Promise<void> => {
    const view = await computeCascadeTargets(runId)
    const rowKeys: string[] = (await db.select({ stepKey: pipelineSteps.stepKey }).from(pipelineSteps).where(eq(pipelineSteps.runId, runId))).map(
      (r: { stepKey: string }) => r.stepKey,
    )
    const writeCodes: string[] = []
    const diffs: string[] = []
    const singleDiffs: string[] = []
    for (const k of rowKeys) {
      const w = await writeCodeOf(runId, k)
      writeCodes.push(w)
      seenWrite.add(w)
      const t = view.targets.find((x) => x.stepKey === k)
      const r = t ? (t.allowed ? 'ok' : t.reason) : 'MISSING'
      seenRead.add(r)
      if (r !== w) diffs.push(`${k}:读${r}≠写${w}`)
      const one = await checkChainRepairable(runId, k)
      if ((one.ok ? 'ok' : one.reason) !== w) singleDiffs.push(`${k}:单点${one.ok ? 'ok' : one.reason}≠写${w}`)
    }
    check(
      rowKeys.every((k) => view.targets.some((t) => t.stepKey === k)) && view.targets.length >= rowKeys.length,
      `${label}：targets 覆盖每个步骤键（读 ${view.targets.length} 枚 / 行 ${rowKeys.length} 枚）`,
    )
    check(
      diffs.length === 0,
      `${label}：逐目标 allowed/reason ≡ 写闸 code（${view.targets.map((t) => `${t.stepKey}=${t.allowed ? 'ok' : t.reason}:hd${t.hasDownstream ? 1 : 0}`).join(' ')}）${diffs.length ? ` 差集[${diffs.join(' ')}]` : ''}`,
    )
    check(singleDiffs.length === 0, `${label}：checkChainRepairable 与写闸同码（${writeCodes.join('/')}）${singleDiffs.length ? ` 差集[${singleDiffs.join(' ')}]` : ''}`)
  }

  // 形状一：正常运行（completed、全 succeeded、subtitle skipped）
  const sh1 = await seedShape({ runStatus: 'completed', statuses: { subtitle: 'skipped' } })
  await parity(sh1, '形状·正常completed')
  const v1 = await computeCascadeTargets(sh1)
  const last1 = v1.targets.find((t) => t.stepKey === 'compose_video')!
  const skip1 = v1.targets.find((t) => t.stepKey === 'subtitle')!
  check(
    last1.allowed === true && last1.hasDownstream === false,
    `末步 compose_video：写闸放行而 hasDownstream=false（实际 allowed=${last1.allowed} hd=${last1.hasDownstream}）——「末步有意更严」留在前端，服务端不塌成同形`,
  )
  check(
    v1.targets.filter((t) => t.hasDownstream).length === v1.targets.length - 1 && skip1.reason === 'bad_step_status',
    `非末步 hasDownstream=true 且 skipped 目标 → bad_step_status（实际 hd数=${v1.targets.filter((t) => t.hasDownstream).length}/${v1.targets.length} skipped原因=${skip1.reason}）`,
  )
  // 形状二：easy 退场链（链身份先于本步态：pending 步也报 easy_retired）
  const sh2 = await seedShape({ templateKey: 'easy-video', runStatus: 'completed', statuses: { subtitle: 'pending' } })
  await parity(sh2, '形状·easy退场链')
  const v2 = await computeCascadeTargets(sh2)
  check(
    v2.chainRetired === true && v2.targets.every((t) => t.reason === 'easy_retired') && v2.targets.length === chainKeysList.length,
    `chainRetired=true 时 targets 逐条 easy_retired 且仍全量下发（实际 ${v2.targets.map((t) => `${t.stepKey}=${t.reason}`).join(' ')}）`,
  )
  // 形状三～五：running / cancelled / 未知 run 态
  await parity(await seedShape({ runStatus: 'running' }), '形状·running')
  await parity(await seedShape({ runStatus: 'cancelled' }), '形状·cancelled')
  await parity(await seedShape({ runStatus: 'weird' }), '形状·未知run态')
  // 形状六：上游 pending（级联范围外无 failed）→ upstream_not_ready
  await parity(await seedShape({ statuses: { make_storyboard: 'pending', voice: 'succeeded' } }), '形状·上游pending')
  // 形状七：级联范围外 failed（目标 subtitle 的链不含 voice）→ other_failed
  await parity(await seedShape({ statuses: { voice: 'failed', subtitle: 'succeeded', compose_video: 'succeeded' } }), '形状·范围外failed')
  // 形状八：模板快照缺该步骤 → bad_chain（其余目标仍按图判定）
  await parity(await seedShape({ dropKey: 'gen_images' }), '形状·快照缺步骤')
  // 形状九：本步非终态（pending 目标）
  await parity(await seedShape({ statuses: { compose_video: 'pending' } }), '形状·本步非终态')

  const NINE = ['ok', 'run_active', 'run_cancelled', 'bad_status', 'easy_retired', 'bad_step_status', 'bad_chain', 'other_failed', 'upstream_not_ready']
  const missingRead = NINE.filter((c) => !seenRead.has(c))
  const missingWrite = NINE.filter((c) => !seenWrite.has(c))
  const readOnly = [...seenRead].filter((c) => !seenWrite.has(c))
  const writeOnly = [...seenWrite].filter((c) => !seenRead.has(c))
  check(
    missingRead.length === 0 && missingWrite.length === 0 && readOnly.length === 0 && writeOnly.length === 0,
    `九码穷举闭合·读写差集为空（读[${[...seenRead].sort().join('/')}] 写[${[...seenWrite].sort().join('/')}] 缺读[${missingRead.join('/') || '无'}] 缺写[${missingWrite.join('/') || '无'}] 单边[${readOnly.join('/') || '无'}|${writeOnly.join('/') || '无'}]）`,
  )

  // ---- 单次解析针：一次 computeCascadeTargets 调用内步骤表读取次数 = 1 ----
  const stepReadsOnce = async (runId: number): Promise<{ reads: number; targets: number; total: number }> => {
    const holder = db as unknown as { select: (...a: unknown[]) => unknown }
    const original = holder.select
    let reads = 0
    let total = 0
    holder.select = (...args: unknown[]) => {
      const q = original.apply(db, args) as object
      return new Proxy(q, {
        get(target, prop) {
          const value = Reflect.get(target, prop, target)
          if (prop === 'from' && typeof value === 'function') {
            return (t: unknown) => {
              total += 1
              if (t === pipelineSteps) reads += 1
              return (value as (this: unknown, x: unknown) => unknown).call(target, t)
            }
          }
          return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
        },
      })
    }
    try {
      const view = await computeCascadeTargets(runId)
      return { reads, targets: view.targets.length, total }
    } finally {
      holder.select = original
    }
  }
  const onceProbe = await stepReadsOnce(sh1)
  check(
    onceProbe.reads === 1 && onceProbe.targets === chainKeysList.length,
    `单次解析：一次调用内步骤表读取 ${onceProbe.reads} 次 / select ${onceProbe.total} 次 / 目标 ${onceProbe.targets} 枚（改回逐目标解析即红）`,
  )

  // ---- 文案不变针：八码 status + message 整句原文（从写闸源码现读抄录） ----
  const pins: Array<{ label: string; actual: string; expected: string }> = [
    { label: 'run_active', actual: await writePinOf(await seedShape({ runStatus: 'running' }), 'gen_images'), expected: 'run_active|400|run 正在执行/排队（running），请等待收敛后再操作' },
    { label: 'run_cancelled', actual: await writePinOf(await seedShape({ runStatus: 'cancelled' }), 'gen_images'), expected: 'run_cancelled|400|run 已取消，请走「断点续跑」创建续跑 run' },
    { label: 'bad_status', actual: await writePinOf(await seedShape({ runStatus: 'weird' }), 'gen_images'), expected: 'bad_status|400|run 状态 weird 不支持级联重跑' },
    { label: 'easy_retired', actual: await writePinOf(await seedShape({ templateKey: 'easy-video' }), 'gen_images'), expected: 'easy_retired|410|所属运行来自已下线的轻松创作批准链，不再提供级联重跑；历史产物可在运行详情与素材库查看' },
    { label: 'bad_step_status', actual: await writePinOf(await seedShape({ statuses: { subtitle: 'pending' } }), 'subtitle'), expected: `bad_step_status|400|步骤「${stepDisplayTitle('subtitle', 'subtitle')}」状态为 pending，仅 succeeded/failed 可级联重跑` },
    { label: 'bad_chain', actual: await writePinOf(await seedShape({ dropKey: 'gen_images' }), 'gen_images'), expected: 'bad_chain|400|无法解析模板依赖图（模板快照缺失或步骤不在模板内）' },
    { label: 'other_failed', actual: await writePinOf(await seedShape({ statuses: { voice: 'failed', subtitle: 'succeeded', compose_video: 'succeeded' } }), 'subtitle'), expected: `other_failed|400|存在级联范围外的失败步骤（${stepDisplayTitle('voice', 'voice')}），请改从该步骤起级联或先修复后再操作` },
    { label: 'upstream_not_ready', actual: await writePinOf(await seedShape({ statuses: { make_storyboard: 'pending', voice: 'succeeded' } }), 'gen_images'), expected: `upstream_not_ready|400|上游步骤（${stepDisplayTitle('make_storyboard', 'make_storyboard')}）未成功，请改从更早步骤起级联` },
  ]
  const pinDiffs = pins.filter((p) => p.actual !== p.expected).map((p) => `${p.label} 实得[${p.actual}]`)
  check(
    pinDiffs.length === 0,
    `抽函数对写闸契约零改动·八码 status+message 逐字不变（钉 ${pins.length} 枚，实得 ${pins.map((p) => p.actual.split('|')[1]).join('/')}）${pinDiffs.length ? ` 差异[${pinDiffs.join(' ;; ')}]` : ''}`,
  )

  // ---- 出口形状针：两个读模型都带 cascadeTargets（runs.ts 侧只准一行装配） ----
  // 断言取「画布下发值 ≡ 同一 run 的 service 读数」而非「全部放行」：形状一故意把 subtitle 置为 skipped
  // （上面一条针正钉它给出 bad_step_status），要求全放行会与它互相矛盾——画布只搬运，不另起一套口径。
  const shapeOf = (ts: { stepKey: string; allowed: boolean; reason: string; hasDownstream: boolean }[]): string =>
    ts.map((t) => `${t.stepKey}=${t.allowed ? 'ok' : t.reason}:hd${t.hasDownstream ? 1 : 0}`).join(' ')
  const canvas = await buildRunCanvas(sh1)
  const canvasTargets = canvas?.runActions.cascadeTargets
  check(
    !!canvasTargets && canvasTargets.chainRetired === false && shapeOf(canvasTargets.targets) === shapeOf(v1.targets),
    `画布 runActions.cascadeTargets 与 service 同码下发（画布[${canvasTargets ? shapeOf(canvasTargets.targets) : '缺失'}] service[${shapeOf(v1.targets)}]）`,
  )
  const runsSrc = readFileSync(`${ctx.REPO_ROOT}/apps/server/src/routes/runs.ts`, 'utf8')
  check(
    runsSrc.includes('cascadeTargets: await computeCascadeTargets(run.id)') && !/const\s+cascadeTargets\s*=/.test(runsSrc),
    `详情读模型装配点一行引用 service（未把级联逻辑落在路由层）`,
  )
}
