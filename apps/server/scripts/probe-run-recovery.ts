/**
 * 运行终态收敛探针——手动执行：
 *   cd apps/server && npx tsx scripts/probe-run-recovery.ts
 *
 * 症状回归：服务重启把 running run 置 failed(interrupted) 后，该 run 的步骤仍停在 running，
 * 运行画布节点因此永久显示「执行中」（即便该 run 早被新 run 续跑）。
 * 钉死不变式：run 处于终态（failed/cancelled）时其步骤不得停留 pending/running/waiting_input：
 *   1) 重启恢复：running run → failed，残留 running 步同步收敛
 *   2) 历史脏数据自愈：已 failed 的 run 残留 running 步在下次恢复对账时收敛
 *   3) 批次直置 cancelled：残留 pending 步同步收敛
 *   4) 合法态不被误改：waiting_input 闸门 / completed 全终态照旧
 *   5) 全库不变式查询：终态 run 无任何非终态步骤
 *
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。
 */
import { and, eq, inArray } from 'drizzle-orm'
import { readFileSync } from 'node:fs'
import type { PipelineStep } from '../src/db/schema'
import type { Template } from '../src/pipeline/types'
import { isolatedEnv, makeChecker } from './probe-lib'

const ENV = isolatedEnv('run-recovery')

async function main(): Promise<void> {
  const { initDb } = await import('../src/db')
  const { db, sqlite } = await import('../src/db')
  const { pipelineRuns, pipelineSteps, projects, genTasks } = await import('../src/db/schema')
  const { createLogger } = await import('../src/logger')
  const { recoverInterruptedState } = await import('../src/pipeline/engine')

  const log = createLogger('probe-run-recovery')
  const checker = makeChecker(log)
  const { check } = checker

  await initDb()

  const now = Date.now()
  const pid = (
    await db
      .insert(projects)
      .values({ name: 'run 终态收敛探针', genre: 'other', templateKey: 'probe-run-recovery', settings: '{}', tags: '[]', createdAt: now, updatedAt: now })
      .returning()
  )[0]!.id

  const mkRun = async (status: string, error: string | null = null): Promise<number> =>
    (
      await db
        .insert(pipelineRuns)
        .values({ chainKind: 'route', projectId: pid, templateKey: 'probe-run-recovery', status, error, input: '{}', createdAt: now, updatedAt: now })
        .returning()
    )[0]!.id

  const mkStep = async (runId: number, seq: number, status: string): Promise<number> =>
    (
      await db
        .insert(pipelineSteps)
        .values({ runId, seq, stepKey: `s${seq}`, actionKey: 'manual_ingest', title: `步 ${seq}`, status, attempts: 1, createdAt: now, updatedAt: now })
        .returning()
    )[0]!.id

  const runRow = async (id: number) =>
    (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, id)).limit(1))[0]!
  const stepRow = async (id: number) =>
    (await db.select().from(pipelineSteps).where(eq(pipelineSteps.id, id)).limit(1))[0]!

  // ---- 场景 1：重启打断（run running + 末步 running）----
  const rRestart = await mkRun('running')
  const sDone = await mkStep(rRestart, 0, 'succeeded')
  const sCut = await mkStep(rRestart, 1, 'running')

  // ---- 场景 2：历史脏数据（run 早已 failed，步仍 running —— 现场 Run #141 形态）----
  const rLegacy = await mkRun('failed', 'interrupted：服务重启。可在运行详情页「从断点续跑」（已完成步骤将跳过）')
  const sLegacy = await mkStep(rLegacy, 0, 'running')

  // ---- 场景 3：批次直置 cancelled（步未被 cancelRun 触碰，仍 pending）----
  const rBatchCancel = await mkRun('cancelled')
  const sBatchCancel = await mkStep(rBatchCancel, 0, 'pending')

  // ---- 场景 4：合法态（人工闸挂起 / 已完成全终态）----
  const rGate = await mkRun('waiting_input')
  const sGate = await mkStep(rGate, 0, 'waiting_input')
  const rDone = await mkRun('completed')
  const sDone2 = await mkStep(rDone, 0, 'succeeded')
  const sSkipped = await mkStep(rDone, 1, 'skipped')

  // ---- 场景 4b：启动恢复仅收口 run 链生成任务；画布/素材域任务留给各自恢复器 ----
  const { RESTART_INTERRUPTED_MSG } = await import('../src/pipeline/step-reconcile')
  await db.insert(genTasks).values([
    { projectId: pid, runId: rRestart, stepId: sCut, kind: 'audio', params: '{}', status: 'pending', attempts: 0, createdAt: now, updatedAt: now },
    { projectId: pid, runId: rRestart, stepId: sCut, kind: 'audio', params: '{}', status: 'processing', attempts: 1, createdAt: now, updatedAt: now },
    { projectId: pid, canvasNodeId: 7, kind: 'image', params: '{}', status: 'pending', attempts: 0, createdAt: now, updatedAt: now },
    { projectId: pid, runId: rLegacy, stepId: sLegacy, kind: 'audio', params: '{}', status: 'succeeded', attempts: 1, createdAt: now, updatedAt: now },
  ])

  const { requeued } = await recoverInterruptedState()

  const rRestartAfter = await runRow(rRestart)
  check(rRestartAfter.status === 'failed', `重启恢复：run 置 failed（${rRestartAfter.status}）`)
  check(
    (await stepRow(sCut)).status === 'failed',
    `重启恢复：被打断的步骤收敛为 failed（实际 ${(await stepRow(sCut)).status}；不得停留 running → 画布不显示「执行中」）`,
  )
  check((await stepRow(sDone)).status === 'succeeded', '重启恢复：已完成步骤保持 succeeded')
  check((await stepRow(sLegacy)).status === 'failed', `历史脏数据自愈：已 failed run 的残留 running 步收敛（实际 ${(await stepRow(sLegacy)).status}）`)
  check((await runRow(rLegacy)).status === 'failed', '历史脏数据自愈：run 状态保持 failed')
  check((await stepRow(sBatchCancel)).status === 'cancelled', `批次直置 cancelled：残留 pending 步收敛（实际 ${(await stepRow(sBatchCancel)).status}）`)
  check((await stepRow(sGate)).status === 'waiting_input', '合法态：人工闸 waiting_input 步不被误改')
  check((await runRow(rGate)).status === 'waiting_input', '合法态：waiting_input run 不被误改')
  check((await stepRow(sDone2)).status === 'succeeded' && (await stepRow(sSkipped)).status === 'skipped', '合法态：completed run 的终态步骤不被误改')
  check(!requeued.includes(rRestart), 'requeue 仅含 queued run（不含被收敛的 failed）')
  const taskStuck = ((await sqlite.execute(`SELECT COUNT(*) AS c FROM gen_tasks WHERE run_id IS NOT NULL AND status IN ('pending','processing')`)).rows[0]) as unknown as { c: number }
  check(Number(taskStuck.c) === 0, `启动恢复：pipeline run 无残留 pending/processing 生成任务（残留 ${taskStuck.c}）`)
  const canvasPending = await db
    .select()
    .from(genTasks)
    .where(and(eq(genTasks.projectId, pid), eq(genTasks.canvasNodeId, 7)))
  check(
    canvasPending.length === 1 && canvasPending[0]!.status === 'pending',
    `启动恢复：画布/素材域任务不被引擎收口（画布任务保持 ${canvasPending[0]?.status ?? '缺失'}）`,
  )
  const failedTasks = await db.select().from(genTasks).where(and(eq(genTasks.projectId, pid), eq(genTasks.status, 'failed')))
  const failedPending = failedTasks.find((t) => t.attempts === 0)
  const failedProcessing = failedTasks.find((t) => t.attempts === 1)
  check(
    failedTasks.length === 2 &&
      failedTasks.every((t) => String(t.errorMsg).includes('服务重启导致任务中断') && t.completedAt != null) &&
      failedPending?.errorMsg === RESTART_INTERRUPTED_MSG &&
      String(failedProcessing?.errorMsg).includes('提交在途无受理号，结果未知，待人工核对，未自动重投'),
    `启动恢复：attempts=0 只写通用中断文案，attempts>0 且无受理号才带「结果未知/待人工核对」后缀（${failedTasks.length} 枚）`,
  )
  const keptTask = await db.select().from(genTasks).where(and(eq(genTasks.projectId, pid), eq(genTasks.status, 'succeeded')))
  check(keptTask.length === 1 && keptTask[0]!.runId === rLegacy, '启动恢复：succeeded 生成任务不被误改')

  // ---- 场景 5：幂等 + 全库不变式 ----
  await recoverInterruptedState()
  check((await stepRow(sCut)).status === 'failed' && (await stepRow(sLegacy)).status === 'failed', '恢复对账幂等（二次执行状态不变）')
  const dangling = (
    await sqlite.execute(
      `SELECT COUNT(*) AS c FROM pipeline_steps s JOIN pipeline_runs r ON r.id = s.run_id
       WHERE r.status IN ('failed','cancelled') AND s.status IN ('pending','running','waiting_input')`,
    )
  ).rows[0] as unknown as { c: number }
  check(Number(dangling.c) === 0, `全库不变式：终态 run 无非终态步骤（残留 ${dangling.c}）`)

  // ---- 场景 6：该 run 的画布节点状态随步骤收敛（画布读取 step.status）----
  const legacyNodes = await db
    .select({ status: pipelineSteps.status })
    .from(pipelineSteps)
    .where(and(eq(pipelineSteps.runId, rLegacy), inArray(pipelineSteps.status, ['running', 'pending', 'waiting_input'])))
  check(legacyNodes.length === 0, '画布面：该 run 不再有「执行中/等待」节点')

  // ---- 场景 7：中断任务仍持受理号时不得进重投名单 ----
  // 现场形态：供应商侧已渲染完，本地被重启打断；勾上重投会清掉受理号，把一次免费取回变成一次重新付费。
  const { isRestartInterruptedTask, requeueStaleFailedSteps, staleFailedStepKeys } =
    await import('../src/pipeline/step-reconcile')
  const { isResubmittableTask } = await import('../src/services/run-resume')
  const rAccept = await mkRun('running')
  const sAccept = await mkStep(rAccept, 0, 'running')
  const acceptedTask = (
    await db
      .insert(genTasks)
      .values({
        projectId: pid,
        runId: rAccept,
        stepId: sAccept,
        kind: 'video',
        params: '{}',
        status: 'pending',
        attempts: 1,
        taskId: 'probe-accepted-475177928815224',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
  )[0]!

  await recoverInterruptedState()
  const acceptedAfter = (await db.select().from(genTasks).where(eq(genTasks.id, acceptedTask.id)).limit(1))[0]!
  check(acceptedAfter.taskId === 'probe-accepted-475177928815224', '重启恢复：中断任务的第三方受理号不被清除（只查询取回的前提）')
  check(
    isRestartInterruptedTask(acceptedAfter) && String(acceptedAfter.errorMsg).includes('服务重启导致任务中断'),
    `恢复写侧与判定读侧同源：中断标记可被识别（实际 errorMsg=${String(acceptedAfter.errorMsg).slice(0, 24)}）`,
  )
  check(
    acceptedAfter.errorMsg === RESTART_INTERRUPTED_MSG,
    `持受理号的中断任务保留既有中断文案（无「提交在途无受理号」后缀；实际 ${String(acceptedAfter.errorMsg).slice(0, 40)}）`,
  )
  check(!isResubmittableTask(acceptedAfter), '重投名单：重启中断且受理号仍在的任务不进名单')
  check(
    isResubmittableTask({ status: 'failed', attempts: 1, taskId: 't1', resultAssetId: null, errorMsg: 'insufficient balance (1008)' }),
    '重投名单：供应商确证失败且持受理号仍可重投（判据收窄不误伤）',
  )
  check(
    !isResubmittableTask({ status: 'failed', attempts: 1, taskId: 't1', resultAssetId: 9, errorMsg: RESTART_INTERRUPTED_MSG }),
    '重投名单：已有产物的任务一律不进名单',
  )
  check(
    !isResubmittableTask({ status: 'failed', attempts: 1, taskId: null, resultAssetId: null, errorMsg: 'HTTP 500' }),
    '重投名单：无受理号（未成功提交）不进名单',
  )
  const { assertResumeTasksEligible, isResubmissionEligible, InPlaceResumeError } = await import('../src/services/run-resume')
  check(!isResubmissionEligible(acceptedAfter), '核验闸门：旧界面把中断任务勾进名单时判不可重投')
  check(
    isResubmissionEligible({ status: 'failed', attempts: 1, taskId: 't1', resultAssetId: null, errorMsg: 'HTTP 500' }),
    '核验闸门不误伤：供应商确证失败且持受理号仍可重投',
  )
  check(
    isResubmissionEligible({ status: 'failed', attempts: 1, taskId: null, resultAssetId: null, errorMsg: RESTART_INTERRUPTED_MSG }),
    '核验闸门不误伤：中断但从未拿到受理号（无从取回）仍允许重投',
  )
  let gate: { code: string; status: number } | 'none' = 'none'
  try {
    await assertResumeTasksEligible(db, rAccept, [acceptedTask.id])
  } catch (err) {
    gate = err instanceof InPlaceResumeError ? { code: err.code, status: err.status } : 'none'
  }
  check(gate !== 'none' && gate.code === 'bad_task' && gate.status === 422, `核验闸门响亮拒绝：422 bad_task（实得 ${JSON.stringify(gate)}）`)

  // ---- 场景 8：上游重新入队后，下游过期失败行不再判死整链 ----
  const mkRows = (entries: Array<[string, string]>): Map<string, PipelineStep> =>
    new Map(entries.map(([stepKey, status]) => [stepKey, { stepKey, status } as PipelineStep]))
  const chainTpl = {
    key: 'probe-stale-gate',
    steps: [
      { key: 'a', action: 'manual_ingest' },
      { key: 'b', action: 'manual_ingest', after: ['a'] },
      { key: 'c', action: 'manual_ingest', after: ['b'] },
    ],
  } as unknown as Template
  const chainOrder = new Map([['a', 0], ['b', 1], ['c', 2]] as Array<[string, number]>)
  check(
    JSON.stringify(staleFailedStepKeys(chainTpl, chainOrder, mkRows([['a', 'pending'], ['b', 'failed'], ['c', 'failed']]))) === '["b","c"]',
    '过期失败行：上游重入队后整条下游失败链都被识别为过期',
  )
  check(
    staleFailedStepKeys(chainTpl, chainOrder, mkRows([['a', 'succeeded'], ['b', 'failed'], ['c', 'pending']])).length === 0,
    '真实失败不被解冻：祖先全终态时失败行保持 failed（失败收敛语义不变）',
  )
  check(
    JSON.stringify(staleFailedStepKeys(chainTpl, chainOrder, mkRows([['a', 'running'], ['b', 'failed'], ['c', 'succeeded']]))) === '["b"]',
    '过期判定含在途祖先（running），且 succeeded 行不受影响',
  )
  const diamondTpl = {
    key: 'probe-stale-gate-diamond',
    steps: [
      { key: 'a', action: 'manual_ingest' },
      { key: 'b', action: 'manual_ingest', after: ['a'] },
      { key: 'c', action: 'manual_ingest', after: ['a'] },
    ],
  } as unknown as Template
  check(
    staleFailedStepKeys(diamondTpl, new Map([['a', 0], ['b', 1], ['c', 2]] as Array<[string, number]>), mkRows([['a', 'pending'], ['b', 'failed'], ['c', 'failed']]))
      .join(',') === 'b,c',
    '并行兄弟步：两条分支各自的过期失败行都被识别',
  )

  const rStale = await mkRun('queued')
  await mkStep(rStale, 0, 'pending')
  const sB = await mkStep(rStale, 1, 'failed')
  await db.update(pipelineSteps).set({ error: '步骤 b 失败: 上游未就绪' }).where(eq(pipelineSteps.id, sB))
  const staleRows = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, rStale))
  const requeuedKeys = await requeueStaleFailedSteps(
    rStale,
    chainTpl,
    chainOrder,
    new Map(staleRows.map((r) => [r.stepKey, r] as [string, PipelineStep])),
  )
  check(requeuedKeys.length === 0, '写面对账：步骤键不属于模板时不动任何行（按 step_key 匹配，不按 seq 猜）')
  const sBAfter = await stepRow(sB)
  check(sBAfter.status === 'failed' && sBAfter.error !== null, '写面不误伤：未命中模板键的失败行不被改写')

  const rStale2 = await mkRun('queued')
  await db.insert(pipelineSteps).values([
    { runId: rStale2, seq: 0, stepKey: 'a', actionKey: 'manual_ingest', title: 'a', status: 'pending', attempts: 0, createdAt: now, updatedAt: now },
    { runId: rStale2, seq: 1, stepKey: 'b', actionKey: 'manual_ingest', title: 'b', status: 'failed', attempts: 2, error: '上一轮失败', completedAt: now, createdAt: now, updatedAt: now },
  ])
  const stale2Rows = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, rStale2))
  const requeued2 = await requeueStaleFailedSteps(rStale2, chainTpl, chainOrder, new Map(stale2Rows.map((r) => [r.stepKey, r] as [string, PipelineStep])))
  check(requeued2.join(',') === 'b', `写面：命中模板键的下游失败行被解冻（实际 ${requeued2.join(',')}）`)
  const bAfter2 = (await db.select().from(pipelineSteps).where(and(eq(pipelineSteps.runId, rStale2), eq(pipelineSteps.stepKey, 'b'))).limit(1))[0]!
  check(bAfter2.status === 'pending' && bAfter2.error === null && bAfter2.attempts === 0 && bAfter2.completedAt === null, '写面：解冻同时清掉 error/attempts/completedAt')
  check((await db.select().from(pipelineSteps).where(and(eq(pipelineSteps.runId, rStale2), eq(pipelineSteps.stepKey, 'a'))).limit(1))[0]!.status === 'pending', '写面：待执行的上游行不被改动')

  // 落点哨兵：解冻必须发生在失败收敛之前，否则过期失败行仍会先判死整链（本探针的场景 8 只覆盖函数本身）
  const engineSrc = readFileSync(new URL('../src/pipeline/engine.ts', import.meta.url), 'utf8')
  const callAt = engineSrc.indexOf('await requeueStaleFailedSteps(')
  const convergeAt = engineSrc.indexOf('② 失败收敛')
  check(callAt > 0 && convergeAt > 0 && callAt < convergeAt, `引擎落点：解冻调用在失败收敛之前（调用 ${callAt} / 收敛 ${convergeAt}）`)

  console.log(`\n==== run 终态收敛探针结果: ${checker.failed > 0 ? `${checker.failed} 项失败` : '全部通过'} ====`)
  process.exitCode = checker.failed > 0 ? 1 : 0
}

try {
  await main()
} catch (err) {
  console.error(`探针异常终止: ${(err as Error).stack ?? String(err)}`)
  process.exitCode = 1
} finally {
  ENV.cleanup()
}
