import { and, asc, eq, inArray, isNotNull, isNull, ne } from 'drizzle-orm'
import { db } from '../db'
import {
  assets,
  genTasks,
  pipelineRuns,
  pipelineSteps,
  projects,
  type GenTask,
  type PipelineRun,
  type PipelineStep,
} from '../db/schema'
import { createLogger } from '../logger'
import { emitStudioEvent } from '../services/events'
import { writeTextAsset } from '../services/storage'
import { currentGlobalMax, refreshGlobalConcurrency } from './concurrency'
import './actions' // 装载基座通用动作实现：import 本模块即完成注册，未走组合根的探针也依赖这条副作用边
import { resolveStepAction } from './chain-dispatch'
import { createStepContext } from './context'
import { isReleasedForDeletion, markReleasedForDeletion, noteChainEnd, noteChainStart } from './run-release'
import { stepDeps } from './dag'
import { RESTART_INTERRUPTED_MSG, requeueStaleFailedSteps } from './step-reconcile'
import { rejectGateStep, type StepOutputDoc } from './gate-reject'
import { templateForRun } from './loader'
import { evaluateWhen, interpolate, loadStepOutputs, resolveInputs, resolveParams } from './refs'
import { RunCancelledError, RunGoneError, StepError, type Template, type TemplateStepDef, type StepResult } from './types'
import { stepDisplayTitle } from '../services/creation-chat/agent-tool-schemas'

// 全局并发上限的解析 / 缓存 / 刷新已拆到 ./concurrency；再导出以保持既有对外可导入名不变。
export { currentGlobalMax, refreshGlobalConcurrency, resolveConcurrencyMax } from './concurrency'

const log = createLogger('engine')

/** run 终态监听（batch pump 挂钩点）；listener 异常隔离，不影响引擎主流程 */
type SettledListener = (runId: number) => void
const settledListeners = new Set<SettledListener>()

export function onRunSettled(cb: SettledListener): void {
  settledListeners.add(cb)
}

export function notifyRunSettled(runId: number): void {
  for (const cb of settledListeners) {
    try {
      cb(runId)
    } catch (err) {
      log.warn(`run ${runId} settled listener 异常`, { error: (err as Error).message })
    }
  }
}

const now = (): number => Date.now()

/**
 * 流水线引擎（DAG 调度语义）：
 *   run:  queued → running → { waiting_input | completed | failed | cancelled }
 *   step: pending → running → waiting_input | succeeded | skipped | failed | cancelled
 * 执行链为「单飞 + 就绪集并发（≤2）」：步骤默认依赖前一步（after 可改）；
 * 依赖全终态才就绪；依赖全 skipped → 自动 skipped（不占槽）；gate 挂起 = run 级暂停。
 * 模板来源优先 run 快照（templateForRun）。
 */
class PipelineEngine {
  private active = new Set<number>()
  private wakeRequested = new Set<number>() // 活跃执行链收到的续跑请求：不能在 gate 收敛出口静默丢失
  /** 全局补位泵防重入（同刻至多一轮） */
  private pumpingGlobal = false

  isRunning(runId: number): boolean {
    return this.active.has(runId)
  }

  /** 当前活跃执行数（全局闸门观察点） */
  activeCount(): number {
    return this.active.size
  }

  /**
   * 启动/续跑执行链（幂等）：
   * - 跳过 succeeded 步骤（断点续跑语义）
   * - 遇 waiting_input 步骤（他人工闸）→ 挂起等待
   * - 遇 pending/failed 步骤 → 从该处恢复执行
   * 三态返回：'running'=已在 active（幂等吸收）；'deferred'=全局闸门已满
   * （异步将该 run 归一到 queued，等 pumpGlobal 补位）；'started'=本次真正启动。
   */
  startRun(runId: number): 'started' | 'deferred' | 'running' {
    if (this.active.has(runId)) {
      // 活跃链可能正处于 gate 收敛出口；记下唤醒，由执行链消费或 finally 重新启动。
      this.wakeRequested.add(runId)
      return 'running'
    }
    if (this.active.size >= currentGlobalMax()) {
      void this.normalizeToQueued(runId)
      return 'deferred'
    }
    this.active.add(runId)
    void this.runChain(runId).catch((err) => {
      log.error(`run ${runId} 执行链异常`, { error: (err as Error).message })
    })
    return 'started'
  }

  /** defer 归一：仅 running/waiting_input/queued → queued（不触碰终态；与用户 cancel 并发安全） */
  private async normalizeToQueued(runId: number): Promise<void> {
    try {
      await db
        .update(pipelineRuns)
        .set({ status: 'queued', updatedAt: now() })
        .where(and(eq(pipelineRuns.id, runId), inArray(pipelineRuns.status, ['running', 'waiting_input', 'queued'])))
    } catch (err) {
      log.warn(`run ${runId} defer 归一 queued 失败`, { error: (err as Error).message })
    }
  }

  /**
   * 全局并发补位泵（防重入）：挑 `queued AND batch_id IS NULL` 的 run（createdAt ASC）
   * 补足 max − active 槽位；批内 queued run 不归本泵（保持 batchSeq 序由 batch.ts pump 管）。
   * 触发点：runChain 结束 / 启动恢复后 / 30s 定时兜底。
   */
  async pumpGlobal(): Promise<void> {
    if (this.pumpingGlobal) return
    this.pumpingGlobal = true
    try {
      const max = await refreshGlobalConcurrency()
      while (this.active.size < max) {
        const rows = await db
          .select({ id: pipelineRuns.id })
          .from(pipelineRuns)
          .where(and(eq(pipelineRuns.status, 'queued'), isNull(pipelineRuns.batchId)))
          .orderBy(asc(pipelineRuns.createdAt))
          .limit(max - this.active.size)
        if (!rows.length) return
        let started = 0
        for (const r of rows) {
          if (this.active.size >= max) break
          if (this.startRun(r.id) === 'started') started += 1
        }
        // 整轮零启动（全被幂等吸收 / 已在推进）→ 退出防死循环
        if (started === 0) return
      }
    } catch (err) {
      log.warn('全局并发 pump 异常', { error: (err as Error).message })
    } finally {
      this.pumpingGlobal = false
    }
  }

  /**
   * 闸门决策后的续跑：先把 run 从 waiting_input 原子切回 running，再启动/唤醒执行链。
   * 仅启动不切状态时，并行步仍在活跃链内会让 startRun 被吸收，链收敛后误以为仍应暂停。
   */
  private async resumeFromGate(runId: number): Promise<void> {
    await db
      .update(pipelineRuns)
      .set({ status: 'running', currentStepKey: null, updatedAt: now() })
      .where(and(eq(pipelineRuns.id, runId), eq(pipelineRuns.status, 'waiting_input')))
    this.startRun(runId)
  }

  /** 闸门批准：可选文本覆盖产物 → 本步 succeeded → 自动续跑 */
  async approveGate(
    runId: number,
    stepKey: string,
    opts: { note?: string; textOverride?: string } = {},
  ): Promise<void> {
    const run = await this.requireRun(runId)
    if (run.status !== 'waiting_input') {
      throw new Error(`run ${runId} 不在等待状态（当前 ${run.status}）`)
    }
    const step = await this.requireStep(runId, stepKey)
    if (step.status !== 'waiting_input') {
      throw new Error(`步骤 ${stepDisplayTitle(null, stepKey)} 不在等待状态（当前 ${step.status}）`)
    }
    const doc = this.parseOutput(step.output)
    let assetIds = doc.asset_ids
    if (opts.textOverride?.trim()) {
      const first = assetIds[0]
      if (first) {
        const rows = await db.select().from(assets).where(eq(assets.id, first)).limit(1)
        const origin = rows[0]
        if (origin) {
          const asset = await writeTextAsset(run.projectId, {
            name: `${origin.name.replace(/\.[^.]+$/, '')}-审阅定稿.md`,
            content: opts.textOverride,
            purpose: origin.purpose ?? 'script',
            stepId: step.id,
            tags: ['reviewed'],
          })
          assetIds = [asset.id]
        }
      }
    }
    const output: StepOutputDoc = {
      asset_ids: assetIds,
      gate: { decision: 'approve', note: opts.note, at: now() },
    }
    await db
      .update(pipelineSteps)
      .set({ status: 'succeeded', output: JSON.stringify(output), completedAt: now(), updatedAt: now() })
      .where(eq(pipelineSteps.id, step.id))
    await this.resumeFromGate(runId)
  }

  /** 闸门驳回：本步置回 pending 重跑；传入 shotIds 时只重排被点名镜头（未点名镜头保留产物与尝试数） */
  async rejectGate(runId: number, stepKey: string, opts: { note?: string; shotIds?: string[] } = {}): Promise<void> {
    const run = await this.requireRun(runId)
    if (run.status !== 'waiting_input') {
      throw new Error(`run ${runId} 不在等待状态（当前 ${run.status}）`)
    }
    const step = await this.requireStep(runId, stepKey)
    if (step.status !== 'waiting_input') {
      throw new Error(`步骤 ${stepDisplayTitle(null, stepKey)} 不在等待状态（当前 ${step.status}）`)
    }
    await rejectGateStep(
      run,
      step,
      this.parseOutput(step.output),
      opts,
      () => this.resumeFromGate(runId),
      () => notifyRunSettled(runId),
    )
  }

  /** 闸门跳过（免审放行，仅模板声明 skip_label 时可调用）：置 succeeded、产物保留、output 记 user_skip */
  async skipGate(runId: number, stepKey: string, opts: { note?: string } = {}): Promise<void> {
    const run = await this.requireRun(runId)
    if (run.status !== 'waiting_input') {
      throw new Error(`run ${runId} 不在等待状态（当前 ${run.status}）`)
    }
    const step = await this.requireStep(runId, stepKey)
    if (step.status !== 'waiting_input') {
      throw new Error(`步骤 ${stepDisplayTitle(null, stepKey)} 不在等待状态（当前 ${step.status}）`)
    }
    if (templateForRun(run).steps.find((s) => s.key === stepKey)?.gate?.reject === 'stop') throw new Error('本轮审阅必须人工接受，不能免审跳过')
    const doc = this.parseOutput(step.output)
    const output: StepOutputDoc = {
      asset_ids: doc.asset_ids,
      skipped: { reason: 'user_skip', note: opts.note, at: now() },
    }
    await db
      .update(pipelineSteps)
      .set({ status: 'succeeded', output: JSON.stringify(output), completedAt: now(), updatedAt: now() })
      .where(eq(pipelineSteps.id, step.id))
    await this.resumeFromGate(runId)
  }

  /** 取消（幂等）：run + 未完成 steps + pending/processing tasks 一并置 cancelled */
  async cancelRun(runId: number): Promise<void> {
    const run = await this.requireRun(runId)
    if (['completed', 'cancelled'].includes(run.status)) return
    const t = now()
    await db
      .update(pipelineRuns)
      .set({ status: 'cancelled', completedAt: t, updatedAt: t })
      .where(eq(pipelineRuns.id, runId))
    await db
      .update(pipelineSteps)
      .set({ status: 'cancelled', updatedAt: t })
      .where(and(eq(pipelineSteps.runId, runId), inArray(pipelineSteps.status, ['pending', 'running', 'waiting_input'])))
    await db
      .update(genTasks)
      .set({ status: 'cancelled', errorMsg: 'run cancelled', completedAt: t, updatedAt: t })
      .where(and(eq(genTasks.runId, runId), inArray(genTasks.status, ['pending', 'processing'])))
    // 取消即终态：内存执行态同步摘除（active + wakeRequested）——删除闸按 isRunning 判「正在执行」，
    // 只改库不等链收敛会让已取消 run 长期吃 409 run_active，且 wakeRequested 残留会让链在退出时重启自己；
    // 在途执行链由协作式中断在当前动作完成后最早处收口，不强杀在途动作（动作不可中断语义不变）。
    this.active.delete(runId)
    this.wakeRequested.delete(runId)
    // 取消即终态：直接通知（覆盖 queued 等无活跃执行链的 run；与 runChain finally 的重复通知幂等无害——pump 每轮重算）
    notifyRunSettled(runId)
  }

  /**
   * 物理删除前的调度摘除：删除入口 run DELETE / batches DELETE / 项目 purge 三个路由在调用 purgeRunRecords 前各自执行
   * （服务层不反向依赖引擎，见 services/run-delete.ts）。清 active / wakeRequested，并给确有在途链的 run 打删除标记
   * （集合与谓词见 run-release.ts；判据是「链在途」而非 active——cancelRun 会提前摘 active，但链还停在动作里，其后续日志追加同样要拦）。
   * 不中断在途动作：行删后残链第一步 requireRun 即抛 RunGoneError 收口，收口前动作日志不落盘（防删除提交后重建已清的日志文件）；删除方的终态判定以本方法 + isRunning 为准，正在产出且未取消的 run 依旧算活跃。
   */
  detachForDeletion(runIds: number[]): void {
    for (const runId of runIds) {
      markReleasedForDeletion(runId)
      this.active.delete(runId)
      this.wakeRequested.delete(runId)
    }
  }

  // ---------- 内部执行链 ----------

  /**
   * DAG 调度主循环：
   * 每轮：补齐步骤行 → 解冻上游已重入队的过期失败行 → 依赖跳过传播 → 失败收敛 → 就绪集（≤2 并发）→ 批收敛后重算。
   * gate 挂起 = run 级暂停：不启动新就绪步，已启动并行步自然收敛。
   */
  private async runChain(runId: number): Promise<void> {
    let gone = false // 记录已删标志：置位后链按终态收口——不 failed 回写、不重启唤醒（防删后循环刷屏）
    noteChainStart(runId)
    try {
      const run0 = await this.requireRun(runId)
      if (['completed', 'cancelled', 'failed'].includes(run0.status)) return
      // 模板来源优先 run 快照（模板在线修改不影响续跑语义；存量 run 回退文件加载）
      const template = templateForRun(run0)
      const orderByKey = new Map(template.steps.map((s, i) => [s.key, i] as const))
      const projectSettings = await this.loadProjectSettings(run0.projectId)
      const t0 = now()
      const wasQueued = run0.status === 'queued'
      await db
        .update(pipelineRuns)
        .set({ status: 'running', startedAt: wasQueued ? t0 : run0.startedAt, error: null, updatedAt: t0 })
        .where(eq(pipelineRuns.id, runId))
      if (wasQueued) {
        emitStudioEvent({ type: 'run.started', runId, projectId: run0.projectId, stepCount: template.steps.length })
      }
      const inflight = new Set<Promise<void>>()
      while (true) {
        const run = await this.requireRun(runId)
        if (['cancelled', 'failed', 'completed'].includes(run.status)) break
        // run 级暂停（gate 挂起）：并行步收敛后让出，等待人工闸门决策（放行后经 startRun 重进）。
        // 若等待期间收到唤醒（批准/驳回发生在其它并行步仍执行时），收敛后继续而非退出。
        if (run.status === 'waiting_input') {
          if (inflight.size > 0) {
            await Promise.allSettled([...inflight])
            inflight.clear()
          }
          if (this.wakeRequested.delete(runId)) continue
          return
        }
        const rows = await db
          .select()
          .from(pipelineSteps)
          .where(eq(pipelineSteps.runId, runId))
          .orderBy(asc(pipelineSteps.seq))
        const rowsByKey = new Map(rows.map((r) => [r.stepKey, r]))
        // 补齐模板步骤行（一次建全量 pending 行：就绪判定与 UI 展示依赖全量状态）
        for (const def of template.steps) {
          if (rowsByKey.has(def.key)) continue
          const inserted = (
            await db
              .insert(pipelineSteps)
              .values({
                runId,
                seq: orderByKey.get(def.key) ?? 0,
                stepKey: def.key,
                actionKey: def.action,
                title: def.title,
                status: 'pending',
                attempts: 0,
                createdAt: now(),
                updatedAt: now(),
              })
              .returning()
          )[0]!
          rowsByKey.set(def.key, inserted)
        }
        await requeueStaleFailedSteps(runId, template, orderByKey, rowsByKey)
        // ① 依赖跳过传播（确定性规则）：依赖全终态且无任何 succeeded（全部 skipped）→ 自动 skipped
        let propagated = true
        while (propagated) {
          propagated = false
          for (const def of template.steps) {
            const row = rowsByKey.get(def.key)
            if (!row || row.status !== 'pending') continue
            const depKeys = stepDeps(def, template, orderByKey)
            if (depKeys.length === 0) continue
            const depRows = depKeys.map((k) => rowsByKey.get(k))
            if (depRows.some((r) => !r || ['pending', 'running', 'waiting_input'].includes(r.status))) continue
            if (!depRows.every((r) => r?.status === 'skipped') || def.after_skipped === 'continue') continue
            await this.markStepSkipped(row, 'upstream_skipped')
            rowsByKey.set(def.key, { ...row, status: 'skipped' })
            propagated = true
          }
        }
        // ② 失败收敛：任一模板步骤 failed → run failed（并行兄弟步产物保留，resume 时跳过）
        const failedRow = [...rowsByKey.values()].find((r) => r.status === 'failed' && orderByKey.has(r.stepKey))
        if (failedRow) {
          const msg = `步骤 ${stepDisplayTitle(null, failedRow.stepKey)} 失败: ${failedRow.error ?? '未知错误'}`
          await db
            .update(pipelineRuns)
            .set({ status: 'failed', currentStepKey: failedRow.stepKey, error: msg, completedAt: now(), updatedAt: now() })
            .where(and(eq(pipelineRuns.id, runId), ne(pipelineRuns.status, 'cancelled')))
          emitStudioEvent({ type: 'run.failed', runId, stepKey: failedRow.stepKey, error: failedRow.error ?? '' })
          break
        }
        // ③ 就绪集：依赖全终态（含 succeeded 即就绪；全 skipped 已在①收敛）
        const ready: Array<{ def: TemplateStepDef; row: PipelineStep }> = []
        for (const def of template.steps) {
          const row = rowsByKey.get(def.key)
          if (!row || row.status !== 'pending') continue
          const depRows = stepDeps(def, template, orderByKey).map((k) => rowsByKey.get(k))
          if (depRows.some((r) => !r || !['succeeded', 'skipped'].includes(r.status))) continue
          ready.push({ def, row })
        }
        // ④ 无可推进步骤 → 收敛判定
        if (ready.length === 0) {
          if (inflight.size > 0) {
            await Promise.allSettled([...inflight])
            inflight.clear()
            continue
          }
          const waitingKey = template.steps.find((s) => rowsByKey.get(s.key)?.status === 'waiting_input')?.key
          if (waitingKey) {
            // 多 gate 收敛：run 维持 waiting_input，currentStepKey 指向模板序首个等待步
            const wdef = template.steps.find((s) => s.key === waitingKey)
            const runInput = JSON.parse(run.input) as Record<string, unknown>
            const message = wdef?.gate?.message ? interpolate(wdef.gate.message, runInput) : '请审阅'
            await db
              .update(pipelineRuns)
              .set({ status: 'waiting_input', currentStepKey: waitingKey, updatedAt: now() })
              .where(eq(pipelineRuns.id, runId))
            emitStudioEvent({ type: 'run.gate', runId, stepKey: waitingKey, message })
            return
          }
          const allDone = template.steps.every((s) => {
            const r = rowsByKey.get(s.key)
            return r && ['succeeded', 'skipped'].includes(r.status)
          })
          if (allDone) {
            await db
              .update(pipelineRuns)
              .set({
                status: 'completed',
                currentStepKey: null,
                summary: JSON.stringify({ stepCount: template.steps.length, durationMs: now() - t0 }),
                completedAt: now(),
                updatedAt: now(),
              })
              .where(eq(pipelineRuns.id, runId))
            emitStudioEvent({ type: 'run.completed', runId })
            log.info(`run ${runId} completed`)
            break
          }
          // 防御：遗留 pending 且无活动步/等待步 → 终止避免死循环
          log.warn(`run ${runId} 调度停滞（无就绪步也无活动步），终止以避免死循环`)
          await db
            .update(pipelineRuns)
            .set({ status: 'failed', currentStepKey: [...rowsByKey.values()].find((r) => ['running', 'pending'].includes(r.status))?.stepKey ?? null, error: '引擎调度停滞（内部错误）', completedAt: now(), updatedAt: now() })
            .where(and(eq(pipelineRuns.id, runId), ne(pipelineRuns.status, 'cancelled')))
          // 终止后残留的 pending/running 步必须一并收敛（否则画布节点停在「执行中/等待」）
          await settleDanglingSteps(runId).catch((err) =>
            log.warn(`run ${runId} 停滞收敛步骤失败`, { error: (err as Error).message }),
          )
          emitStudioEvent({ type: 'run.failed', runId, stepKey: [...rowsByKey.values()].find((r) => ['running', 'pending'].includes(r.status))?.stepKey ?? '', error: '引擎调度停滞（内部错误）' })
          break
        }
        // ⑤ 启动就绪集（并发硬上限 2；整批收敛后回到循环顶部重算就绪集）
        const batch = ready.slice(0, 2 - inflight.size)
        for (const { def, row } of batch) {
          const p = this.executeStep(run, row, def, template, projectSettings)
            .then(() => undefined)
            .catch(() => undefined)
            .finally(() => {
              inflight.delete(p)
            })
          inflight.add(p)
        }
        if (inflight.size === 0) {
          log.warn(`run ${runId} 就绪集启动失败`)
          break
        }
        await Promise.allSettled([...inflight])
        inflight.clear()
      }
    } catch (err) {
      if (err instanceof RunGoneError) {
        // run 行已被物理删除：定性终态，一次性 info——不回写 failed、不发事件、finally 不再唤醒重启
        gone = true
        log.info(`run ${runId} 执行链收口：记录已删除，链终止`)
        return
      }
      if (err instanceof RunCancelledError) return
      // 链级兜底：未在步骤内捕获的异常 → run failed
      const msg = (err as Error).message
      log.error(`run ${runId} failed: ${msg}`)
      await db
        .update(pipelineRuns)
        .set({ status: 'failed', error: msg, completedAt: now(), updatedAt: now() })
        .where(and(eq(pipelineRuns.id, runId), ne(pipelineRuns.status, 'cancelled')))
      // 链级异常退出时可能有步骤停在 running：run 已终态 → 同步收敛，防画布永久「执行中」
      await settleDanglingSteps(runId).catch((err) =>
        log.warn(`run ${runId} 链级兜底收敛步骤失败`, { error: (err as Error).message }),
      )
      emitStudioEvent({ type: 'run.failed', runId, stepKey: '', error: msg })
    } finally {
      this.active.delete(runId)
      noteChainEnd(runId)
      // 删后收口的链不得再被 wakeRequested 重启（重启即对已删记录再抛一轮错的刷屏源头）
      if (gone) this.wakeRequested.delete(runId)
      // 收敛出口与 gate 决策竞争：唤醒若未被循环消费，释放槽位后重新启动，不能静默丢失。
      else if (this.wakeRequested.delete(runId)) this.startRun(runId)
      // 终态通知（单点）：覆盖全部收敛出口——allDone 完成、失败收敛、链级兜底 catch、
      // executeStep 失败（置 run failed 后循环顶部 break）、调度停滞防御、RunCancelledError。
      // 查库判定而非按分支埋点：waiting_input（gate 挂起）不是终态，不通知。
      void this.settleIfTerminal(runId).catch((err) =>
        log.warn(`run ${runId} settle 通知失败`, { error: (err as Error).message }),
      )
      // 槽位释放 → 全局补位（下一批 queued run 自动启动）
      void this.pumpGlobal()
    }
  }

  /** 步骤置 skipped（落库 + 事件；output 记原因痕迹） */
  private async markStepSkipped(
    step: PipelineStep,
    reason: 'upstream_skipped' | 'when_condition' | 'action_skip',
    note?: string,
  ): Promise<void> {
    const t = now()
    const output: StepOutputDoc = { asset_ids: [], skipped: { reason, ...(note ? { note } : {}), at: t } }
    await db
      .update(pipelineSteps)
      .set({ status: 'skipped', output: JSON.stringify(output), completedAt: t, updatedAt: t })
      .where(eq(pipelineSteps.id, step.id))
    emitStudioEvent({
      type: 'run.step',
      runId: step.runId,
      step: { id: step.id, key: step.stepKey, action: step.actionKey, status: 'skipped' },
    })
  }

  /** 项目级 settings（JSON 解析失败兜底空对象） */
  private async loadProjectSettings(projectId: number): Promise<Record<string, unknown>> {
    const projectRow = await db.select().from(projects).where(eq(projects.id, projectId)).limit(1)
    if (projectRow[0]?.settings) {
      try {
        return JSON.parse(projectRow[0].settings) as Record<string, unknown>
      } catch {
        return {}
      }
    }
    return {}
  }

  /** 单步执行 → 'ok' | 'waiting' | 'failed' | 'skipped'（skipped = when 条件不满足） */
  private async executeStep(
    run: PipelineRun,
    step: PipelineStep,
    def: TemplateStepDef,
    template: Template,
    projectSettings: Record<string, unknown>,
  ): Promise<'ok' | 'waiting' | 'failed' | 'skipped'> {
    const t = now()
    const runInput = JSON.parse(run.input) as Record<string, unknown>
    try {
      if ((await this.requireRun(run.id)).status === 'cancelled') throw new RunCancelledError()
      // 依赖产物快照（when 求值与 input 引用解析共用；依赖已由调度器保证终态）
      const stepOutputs = await loadStepOutputs(run.id)
      // when/when_any 条件：不满足 → skipped（不占重试、不触发 gate）
      if (!evaluateWhen(def.when, def.when_any, { runInput, stepOutputs })) {
        await this.markStepSkipped(step, 'when_condition')
        log.info(`run ${run.id} step ${def.key} 条件不满足，已跳过`)
        return 'skipped'
      }
      await db
        .update(pipelineSteps)
        .set({ status: 'running', startedAt: t, attempts: step.attempts + 1, error: null, updatedAt: t })
        .where(eq(pipelineSteps.id, step.id))
      // 上次 reject 的修改意见（存于 output.gate）→ 注入本次输入
      const doc = this.parseOutput(step.output)
      const review = doc.gate?.decision === 'reject' ? doc.gate : undefined

      const refCtx = {
        projectId: run.projectId,
        runInput,
        stepOutputs,
      }
      const input = await resolveInputs(def.inputs, refCtx)
      // params 与 inputs 走同一套引用解析（无引用的参数逐项原样返回）：
      // 模板可在步骤参数里引用运行输入或上游产物（如 compose 的 duration_per_shot: input.max_sec_per_segment），
      // 引用缺失/上游未成功在 action 执行前响亮报错。
      const resolvedParams = def.params ? await resolveParams(def.params, refCtx) : undefined
      const resolvedDef = resolvedParams ? { ...def, params: resolvedParams } : def
      if (review?.note) {
        input['_review'] = {
          decision: 'reject',
          note: review.note,
          ...(review.shots?.length ? { shots: review.shots } : {}),
        }
      }
      await db
        .update(pipelineSteps)
        .set({ input: JSON.stringify(input), updatedAt: now() })
        .where(eq(pipelineSteps.id, step.id))
      emitStudioEvent({
        type: 'run.step',
        runId: run.id,
        step: { id: step.id, key: def.key, action: def.action, status: 'running' },
      })

      const ctx = await createStepContext({ run, step, template, def: resolvedDef, input, projectSettings, isReleasedForDeletion })
      const action = resolveStepAction(def.action, run)
      const result: StepResult = await action(ctx)

      // 动作执行期间可能收到取消（cancelRun 已置 run/steps 为 cancelled）：动作不可中断，
      // 但完成后不得盲写 succeeded/waiting_input 覆盖终态——否则 run 卡死非终态、批次不收敛
      if ((await this.requireRun(run.id)).status === 'cancelled') throw new RunCancelledError()

      // 动作内部判定跳过（如治理门槛被关闭）：不写 succeeded，按 skipped 落库并继续调度
      if (result.skipped) {
        await this.markStepSkipped(step, 'action_skip', result.skipped.reason)
        ctx.log(`步骤由动作判定跳过：${result.skipped.reason}`)
        return 'skipped'
      }

      ctx.log(`步骤完成，产物资产 ${result.assetIds.length} 个`)

      const output: StepOutputDoc = { asset_ids: result.assetIds }
      if (result.reuseByShot && Object.keys(result.reuseByShot).length > 0) output.reuse_by_shot = result.reuseByShot
      // gate 条件门：gate.when 不满足 → 免审直过。历史 reject 意见只注入输入，
      // 不豁免本轮审阅——驳回重做后的产物必须重新由人确认。
      const gateHang = !!def.gate && this.gateShouldHang(def, runInput, stepOutputs)

      if (gateHang) {
        await db
          .update(pipelineSteps)
          .set({ status: 'waiting_input', output: JSON.stringify(output), updatedAt: now() })
          .where(eq(pipelineSteps.id, step.id))
        await db
          .update(pipelineRuns)
          .set({ status: 'waiting_input', currentStepKey: def.key, updatedAt: now() })
          .where(eq(pipelineRuns.id, run.id))
        const message = def.gate?.message ? interpolate(def.gate.message, runInput) : '请审阅'
        emitStudioEvent({ type: 'run.gate', runId: run.id, stepKey: def.key, message })
        log.info(`run ${run.id} 于 ${def.key} 挂起等待人工闸门`)
        return 'waiting'
      }

      await db
        .update(pipelineSteps)
        .set({ status: 'succeeded', output: JSON.stringify(output), completedAt: now(), updatedAt: now() })
        .where(eq(pipelineSteps.id, step.id))
      emitStudioEvent({
        type: 'run.step',
        runId: run.id,
        step: { id: step.id, key: def.key, action: def.action, status: 'succeeded' },
      })
      return 'ok'
    } catch (err) {
      if (err instanceof RunGoneError) {
        // 记录已删：步骤/事件/failed 回写全部跳过，由主循环下一步 requireRun 抛同一错误收口（一次性日志）
        return 'failed'
      }
      if (err instanceof RunCancelledError) {
        await db
          .update(pipelineSteps)
          .set({ status: 'cancelled', updatedAt: now() })
          .where(and(eq(pipelineSteps.id, step.id), inArray(pipelineSteps.status, ['pending', 'running', 'waiting_input'])))
        throw err
      }
      const msg = err instanceof StepError ? err.message : `执行异常: ${(err as Error).message}`
      // run 先行收口：步写被锁竞争顶死时不得连带吞掉 run 的失败身份、病因文本与实时事件；未收口的非终态步行由 run 终态后的既有收敛（settleDanglingSteps，自带非终态守卫）补齐，不为其另起事务。
      await db
        .update(pipelineRuns)
        .set({ status: 'failed', currentStepKey: def.key, error: msg, completedAt: now(), updatedAt: now() })
        .where(and(eq(pipelineRuns.id, run.id), ne(pipelineRuns.status, 'cancelled')))
      emitStudioEvent({ type: 'run.failed', runId: run.id, stepKey: def.key, error: msg })
      log.error(`run ${run.id} step ${def.key} failed: ${msg}`)
      await db
        .update(pipelineSteps)
        .set({ status: 'failed', error: msg, completedAt: now(), updatedAt: now() })
        .where(and(eq(pipelineSteps.id, step.id), inArray(pipelineSteps.status, ['pending', 'running', 'waiting_input'])))
      return 'failed'
    }
  }

  /** run 已终态（completed/failed/cancelled）→ 通知监听者；其余状态静默 */
  private async settleIfTerminal(runId: number): Promise<void> {
    const rows = await db
      .select({ status: pipelineRuns.status })
      .from(pipelineRuns)
      .where(eq(pipelineRuns.id, runId))
      .limit(1)
    const status = rows[0]?.status
    if (status === 'completed' || status === 'failed' || status === 'cancelled') notifyRunSettled(runId)
  }

  private parseOutput(output: string | null): StepOutputDoc {
    if (!output) return { asset_ids: [] }
    try {
      const parsed = JSON.parse(output) as StepOutputDoc
      return {
        asset_ids: Array.isArray(parsed.asset_ids) ? parsed.asset_ids : [],
        reuse_by_shot: parsed.reuse_by_shot,
        gate: parsed.gate,
        skipped: parsed.skipped,
      }
    } catch {
      return { asset_ids: [] }
    }
  }

  /** gate 是否应挂起审阅：gate.when 未声明或满足 → 挂起；不满足 → 免审直过 */
  private gateShouldHang(
    def: TemplateStepDef,
    runInput: Record<string, unknown>,
    stepOutputs: Map<string, number[]>,
  ): boolean {
    return evaluateWhen(def.gate?.when, undefined, { runInput, stepOutputs })
  }

  private async requireRun(runId: number): Promise<PipelineRun> {
    const rows = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId)).limit(1)
    const run = rows[0]
    // 行缺失＝记录已被物理删除：抛 RunGoneError 供执行链定性终态（一次性收口），当普通错误处理会进重试刷屏
    if (!run) throw new RunGoneError(runId)
    return run
  }

  private async requireStep(runId: number, stepKey: string): Promise<PipelineStep> {
    const rows = await db
      .select()
      .from(pipelineSteps)
      .where(and(eq(pipelineSteps.runId, runId), eq(pipelineSteps.stepKey, stepKey)))
      .limit(1)
    const step = rows[0]
    if (!step) throw new Error(`run ${runId} 无步骤 ${stepDisplayTitle(null, stepKey)}`)
    return step
  }
}

/** 进程内单例（REST 与恢复流程共用） */
export const engine = new PipelineEngine()

/**
 * 终态 run 的步骤收敛（不变式：run 终态 ⇒ 步骤不得停留 pending/running/waiting_input）。
 * 画布节点状态直读步骤行：崩溃恢复只把 run 置 failed 而步骤留 running 时，节点会永久显示
 * 「执行中」且无法重跑/取消。failed run 的残留步 → failed（保留自有 error，缺失时用 run.error）；
 * cancelled run 的残留步 → cancelled。幂等：仅动非终态行，不清除已完成步骤。
 * @param runId 限定单个 run（引擎内收敛用）；缺省 = 全库对账（启动恢复 / 手动 recover）
 * @returns 收敛的步骤数
 */
export async function settleDanglingSteps(runId?: number): Promise<number> {
  const rows = await db
    .select({
      id: pipelineSteps.id,
      status: pipelineSteps.status,
      error: pipelineSteps.error,
      runStatus: pipelineRuns.status,
      runError: pipelineRuns.error,
    })
    .from(pipelineSteps)
    .innerJoin(pipelineRuns, eq(pipelineSteps.runId, pipelineRuns.id))
    .where(
      and(
        inArray(pipelineRuns.status, ['failed', 'cancelled']),
        inArray(pipelineSteps.status, ['pending', 'running', 'waiting_input']),
        runId === undefined ? undefined : eq(pipelineSteps.runId, runId),
      ),
    )
  if (!rows.length) return 0
  const t = now()
  for (const row of rows) {
    const settled = row.runStatus === 'cancelled' ? 'cancelled' : 'failed'
    await db
      .update(pipelineSteps)
      .set({
        status: settled,
        error: settled === 'failed' ? (row.error ?? row.runError ?? '运行已中断：步骤未完成') : row.error,
        completedAt: t,
        updatedAt: t,
      })
      // 条件写：仅当该步仍非终态（与在途步骤收尾并发时不覆盖 succeeded）
      .where(and(eq(pipelineSteps.id, row.id), inArray(pipelineSteps.status, ['pending', 'running', 'waiting_input'])))
  }
  return rows.length
}

/**
 * 崩溃恢复（启动时调用一次）：
 * - pending/processing 的 gen_tasks → failed（可手动 retry）
 * - running 的 run → failed(interrupted)，UI 以「从断点续跑」重建
 * - waiting_input 保留（人工闸是持久状态）；queued 的 run 返回待重新执行
 */
export async function recoverInterruptedState(): Promise<{ requeued: number[] }> {
  const t = now()
  const stuckTasks = await db
    .select()
    .from(genTasks)
    .where(and(isNotNull(genTasks.runId), inArray(genTasks.status, ['pending', 'processing'])))
  for (const task of stuckTasks) {
    const errorMsg = !task.taskId && task.attempts > 0 ? `${RESTART_INTERRUPTED_MSG}（提交在途无受理号，结果未知，待人工核对，未自动重投）` : RESTART_INTERRUPTED_MSG
    await db.update(genTasks).set({ status: 'failed', errorMsg, completedAt: t, updatedAt: t }).where(eq(genTasks.id, task.id))
  }
  const runningRuns = await db.select().from(pipelineRuns).where(eq(pipelineRuns.status, 'running'))
  for (const run of runningRuns) {
    await db
      .update(pipelineRuns)
      .set({
        status: 'failed',
        error: 'interrupted：服务重启。可在运行详情页「从断点续跑」（已完成步骤将跳过）',
        completedAt: t,
        updatedAt: t,
      })
      .where(eq(pipelineRuns.id, run.id))
  }
  // 批内 queued run 不在此 requeue——由 reconcileBatches 按槽位约束推进（防恢复瞬间绕过批内并发限制）
  const settledSteps = await settleDanglingSteps()
  const queued = await db
    .select({ id: pipelineRuns.id })
    .from(pipelineRuns)
    .where(and(eq(pipelineRuns.status, 'queued'), isNull(pipelineRuns.batchId)))
  if (stuckTasks.length || runningRuns.length || queued.length || settledSteps) {
    log.info(
      `崩溃恢复: tasks=${stuckTasks.length} 置 failed, runs=${runningRuns.length} 置 failed(interrupted), steps=${settledSteps} 置终态, queued=${queued.length}`,
    )
  }
  return { requeued: queued.map((r) => r.id) }
}
