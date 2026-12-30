import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { db } from '../db'
import { assets, genTasks, type Asset, type GenTask, type PipelineRun, type PipelineStep } from '../db/schema'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { RUN_LOGS_DIR } from '../env'
import { emitStudioEvent } from '../services/events'
import { readRunParams } from '../services/run-params'
import { absPathOf, readTextAsset } from '../services/storage'
import { actionChainOf } from './chain'
import { mergeRunSettings, readRunInput, resolveRunSettings, type RunSettings } from './run-settings'
import type { Template, TemplateStepDef } from './types'

export interface StepContext {
  run: PipelineRun
  step: PipelineStep
  template: Template
  def: TemplateStepDef
  /** 引用解析后的实际输入 */
  input: Record<string, unknown>
  /** 合并后参数（template.defaults + project.settings + run 级 _params 三层叠加，后者优先） */
  settings: RunSettings
  /** 追加步骤日志（事件 + RUN_LOGS_DIR/{runId}.log 双写） */
  log(chunk: string): void
  /**
   * 登记本步骤生成任务（run 作用域 gen_tasks 唯一写面）：公共字段（project/run/step 归属、
   * pending/attempts=0 初态、同一毫秒时间戳）在此集中，入参只给差异字段（kind/provider/model/prompt/params）。
   * tx 传入时加入调用方事务（不改事务语义）；run 已列入物理删除且链未收口 → 抛错响亮拒绝，
   * 已删 run 的 pending 孤儿行会被照常执行并计入用量，登记成功等于伪造可消费任务。
   */
  createTask(spec: {
    kind: string
    provider?: string | null
    model?: string | null
    prompt?: string
    params: string
    canvasNodeId?: number | null
    execSnapshot?: string | null
    tx?: Pick<typeof db, 'insert'>
  }): Promise<GenTask>
  /** ctx.input[key] 规整为资产 id 数组（引用解析后应为 number[]） */
  assetIdsOf(key: string): number[]
  /** 文本类资产全文（无本地文件或非文本 → 抛错） */
  readText(assetId: number): Promise<string>
  /** 任意资产绝对路径（文件缺失 → 抛错） */
  pathOf(assetId: number): Promise<string>
  /** 批量取资产行（按 id，保持入参顺序） */
  assetsOf(ids: number[]): Promise<Asset[]>
  /** run 已列入物理删除且执行链未收口（引擎注入只读谓词；未注入=未释放） */
  isReleasedForDeletion?(runId: number): boolean
}

let seqCounter = 0

/**
 * run 作用域 gen_tasks 单点登记器（createStepContext 与探针假上下文共用的实现真源）：
 * 公共字段（project/run/step 归属、pending/attempts=0 初态、同一毫秒时间戳）在此集中，入参只给差异字段。
 * tx 传入时加入调用方事务（不改事务语义）。isReleased 命中（run 已列入物理删除且链未收口）
 * → 抛错响亮拒绝：已删 run 的 pending 孤儿行会被照常执行并计入用量，登记成功等于伪造可消费任务。
 * 边界前提：任务登记与执行链同步——只在步骤动作体内被直接调用，故闸以「链在途」为界；
 * 若将来出现链外异步登记路径，删除列入窗口不再覆盖它，须另立判据，勿以本闸为兜底。
 * 窗口形状：整批任务先登记完、再逐条执行的动作，删除标记落地时登记已全部完成，本闸不会命中——
 * 这种形状下无孤儿任务行靠删除路径按 run 批量清理任务行兜住，不靠本闸；本闸真正有机会命中的
 * 是登记与异步等待交替进行的动作（删列于两次登记之间时拒绝后一次）。
 */
export function makeCreateTask(
  run: { id: number; projectId: number },
  step: { id: number },
  isReleased?: (runId: number) => boolean,
): StepContext['createTask'] {
  return async (spec) => {
    if (isReleased?.(run.id)) {
      throw new Error(`任务登记被拒绝：Run ${run.id} 已列入物理删除且执行链尚未收口——此时登记的生成任务是归属记录已不存在的孤儿行，会被照常执行并计入用量，本步骤不再产出有效任务，请让执行链自然收口`)
    }
    const t = Date.now()
    const executor = spec.tx ?? db
    const [row] = await executor
      .insert(genTasks)
      .values({
        projectId: run.projectId,
        runId: run.id,
        stepId: step.id,
        canvasNodeId: spec.canvasNodeId ?? null,
        kind: spec.kind,
        provider: spec.provider ?? null,
        model: spec.model ?? null,
        prompt: spec.prompt,
        params: spec.params,
        execSnapshot: spec.execSnapshot ?? null,
        status: 'pending',
        attempts: 0,
        createdAt: t,
        updatedAt: t,
      })
      .returning()
    return row!
  }
}

/** 组装步骤执行上下文（engine 每步执行时调用一次） */
export async function createStepContext(opts: {
  run: PipelineRun
  step: PipelineStep
  template: Template
  def: TemplateStepDef
  input: Record<string, unknown>
  projectSettings?: Record<string, unknown>
  /**
   * 引擎注入的删除标记只读谓词：run 已列入物理删除且执行链未收口时，log 的文件追加静默丢弃——
   * 日志文件随 run 记录删除，此后残链再写只会造出无人可清的孤儿文件；事件面不受影响。
   * 缺省不注入（探针直调夹具）= 全部照常写文件。
   */
  isReleasedForDeletion?: (runId: number) => boolean
}): Promise<StepContext> {
  const { run, step, template, def, input } = opts
  // 集级参数覆盖（run.input._params，启动时快照）：无键时合并结果与旧行为逐字等价
  const runParams = readRunParams(run.input)
  // 输入快照同时供 defaults 轴的 `input.<key>` 引用取值（模板 default 已在建 run 时回填进快照）
  const defaults: RunSettings = mergeRunSettings(
    template.defaults as RunSettings | undefined,
    opts.projectSettings as RunSettings | undefined,
    runParams,
    readRunInput(run.input),
  )
  const settings = await resolveRunSettings(actionChainOf(run), run, def.action, defaults) ?? defaults

  const log = (chunk: string): void => {
    const seq = ++seqCounter
    emitStudioEvent({ type: 'step.log', runId: run.id, stepId: step.id, seq, chunk })
    // 删除列入中的残链：只停文件追加，不抛错——在途动作不该因记录删除拿到新异常（事件/DB 路经不变）
    if (!opts.isReleasedForDeletion?.(run.id)) {
      appendFileSync(join(RUN_LOGS_DIR, `${run.id}.log`), `[${new Date().toISOString()}] [${def.key}] ${chunk}\n`)
    }
  }
  const origin = (assetId: number): Promise<Asset> => assetById(run.projectId, assetId)

  return {
    run,
    step,
    template,
    def,
    input,
    settings,
    log,
    // 方法式取 this.run/this.step：复制上下文并覆盖 run/step 的派生对象（探针夹具常这么组装）任务归属随调用方，不留在创建期闭包
    createTask(this: StepContext, spec) {
      return makeCreateTask(this.run, this.step, opts.isReleasedForDeletion)(spec)
    },
    assetIdsOf(key: string): number[] {
      const v = input[key]
      if (v === undefined || v === null) return []
      if (Array.isArray(v)) {
        const ids = v.map(Number)
        return ids.filter((n) => Number.isInteger(n) && n > 0)
      }
      const n = Number(v)
      return Number.isInteger(n) && n > 0 ? [n] : []
    },
    async readText(assetId: number): Promise<string> {
      const a = await origin(assetId)
      return readTextAsset(a.id)
    },
    async pathOf(assetId: number): Promise<string> {
      const a = await origin(assetId)
      if (!a.relPath) throw new Error(`资产 ${assetId} 无本地文件`)
      return absPathOf(a.relPath)
    },
    async assetsOf(ids: number[]): Promise<Asset[]> {
      if (ids.length === 0) return []
      const rows = await db
        .select()
        .from(assets)
        .where(and(inArray(assets.id, ids), isNull(assets.deletedAt)))
      const byId = new Map(rows.map((r) => [r.id, r]))
      const out = ids.map((id) => byId.get(id)!).filter(Boolean)
      if (out.length < ids.length) {
        const missing = [...new Set(ids.filter((id) => !byId.has(id)))]
        log(`资产引用缺失或已删除（回收站），已跳过：${missing.join(', ')}`)
      }
      return out
    },
    isReleasedForDeletion(runId: number): boolean {
      return opts.isReleasedForDeletion?.(runId) ?? false
    },
  }
}

async function assetById(projectId: number, id: number): Promise<Asset> {
  const rows = await db.select().from(assets).where(eq(assets.id, id)).limit(1)
  const a = rows[0]
  if (!a || a.projectId !== projectId) throw new Error(`资产 ${id} 不存在或不属于本项目`)
  return a
}
