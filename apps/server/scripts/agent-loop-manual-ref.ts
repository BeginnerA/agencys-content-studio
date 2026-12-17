/**
 * 自主 Agent 循环探针的手工参照执行与结果投影：直接插入参照 run 与步骤行，动作一律走既有 pipeline 动作真源，
 * 供主探针把自主循环产物与手工路径的归属、任务登记与用量台账逐位对照。
 * 文件名不带 probe- 前缀：本模块是被主探针动态导入的夹具库，仓库扫描入口不会把它当独立探针执行。
 */
type Db = (typeof import('../src/db'))['db']
type Schema = typeof import('../src/db/schema')
type ComposeConfig = typeof import('../src/services/compose-config')
type ContextModule = typeof import('../src/pipeline/context')
type ActionsModule = typeof import('../src/pipeline/actions')
type Drizzle = typeof import('drizzle-orm')

export interface ManualRefDeps {
  db: Db
  schema: Schema
  eq: Drizzle['eq']
  asc: Drizzle['asc']
  isBgmBindingRow: ComposeConfig['isBgmBindingRow']
  createStepContext: ContextModule['createStepContext']
  getAction: ActionsModule['getAction']
}

export type OutcomeProjection = {
  assets: unknown[]
  tasks: unknown[]
  usage: unknown[]
  totalCost: number
  actionCost: number
}

const parseText = (text: string): Record<string, unknown> => {
  try {
    return JSON.parse(text || '{}') as Record<string, unknown>
  } catch {
    return { _bad_json: text }
  }
}

export function createManualRefKit(deps: ManualRefDeps) {
  const { db, schema, eq, asc } = deps
  const { pipelineRuns, pipelineSteps, assets, genTasks, usageRecords } = schema
  const manualTemplate = { key: 'manual-ref', version: 1, name: '手工参照', genre: 'other', inputs: [], steps: [] }

  /** 手工参照 run：直接插 run 行与步骤，动作全走既有 pipeline/actions 真源 */
  const makeManualRun = async (projectId: number, callerId: string): Promise<{ id: number; projectId: number }> => {
    const t = Date.now()
    const rows = await db
      .insert(pipelineRuns)
      .values({
        projectId,
        templateKey: 'manual-ref',
        status: 'running',
        currentStepKey: null,
        input: JSON.stringify({ goal: '手工参照', _caller: callerId }),
        templateSnapshot: JSON.stringify(manualTemplate),
        summary: null,
        error: null,
        startedAt: t,
        completedAt: null,
        createdAt: t,
        updatedAt: t,
        chainKind: 'route',
      })
      .returning()
    return { id: rows[0]!.id, projectId }
  }

  const manualStep = async (run: { id: number; projectId?: number }, _projectId: number, seq: number, actionKey: string, stepKey: string, inputs: Record<string, unknown>, params?: Record<string, unknown>): Promise<{ stepId: number; assetIds: number[] }> => {
    const t = Date.now()
    const [step] = await db
      .insert(pipelineSteps)
      .values({
        runId: run.id,
        seq,
        stepKey,
        actionKey,
        title: stepKey,
        status: 'running',
        input: JSON.stringify(inputs),
        attempts: 1,
        startedAt: t,
        createdAt: t,
        updatedAt: t,
      })
      .returning()
    const runRow = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, run.id)))[0]!
    const def = { key: stepKey, action: actionKey, title: stepKey, inputs, ...(params ? { params } : {}) }
    const ctx = await deps.createStepContext({
      run: runRow,
      step: step!,
      template: manualTemplate,
      def,
      input: inputs,
      projectSettings: { audio: { voice: 'alloy' } },
    })
    const result = await deps.getAction(actionKey)(ctx)
    const done = Date.now()
    await db
      .update(pipelineSteps)
      .set({ status: 'succeeded', output: JSON.stringify({ asset_ids: result.assetIds }), completedAt: done, updatedAt: done })
      .where(eq(pipelineSteps.id, step!.id))
    return { stepId: step!.id, assetIds: result.assetIds }
  }

  const OUTCOME_PURPOSES = new Set(['text', 'shot_image', 'voice', 'bgm', 'final_video'])
  const projectionOf = async (runId: number, projectId: number, sourceAssetId: number): Promise<OutcomeProjection> => {
    const assetRows = await db.select().from(assets).where(eq(assets.runId, runId)).orderBy(asc(assets.id))
    const assetsOut = assetRows
      .filter((row) => row.purpose !== null && OUTCOME_PURPOSES.has(row.purpose))
      .map((row) => {
        const params = parseText(row.params ?? '{}')
        return {
          kind: row.kind,
          purpose: row.purpose,
          project_ok: row.projectId === projectId,
          step_bound: row.stepId !== null,
          ...(row.purpose === 'bgm' ? { binding_row: deps.isBgmBindingRow(row), source_ok: Number(params.source_asset_id) === sourceAssetId } : {}),
        }
      })
      .sort((a, b) => `${a.kind}/${a.purpose}`.localeCompare(`${b.kind}/${b.purpose}`))
    const taskRows = await db.select().from(genTasks).where(eq(genTasks.runId, runId)).orderBy(asc(genTasks.id))
    const tasksOut = taskRows
      .map((t) => ({
        kind: t.kind,
        status: t.status,
        project_ok: t.projectId === projectId,
        step_bound: t.stepId !== null,
        provider: t.provider,
        model: t.model,
      }))
      .sort((a, b) => a.kind.localeCompare(b.kind))
    const usageRows = await db.select().from(usageRecords).where(eq(usageRecords.runId, runId)).orderBy(asc(usageRecords.id))
    const usageOut = usageRows
      .filter((u) => u.stepId !== null)
      .map((u) => ({
        kind: u.kind,
        unit: u.unit,
        quantity: u.quantity,
        cost: u.cost,
        provider: u.provider,
        model: u.model,
        project_ok: u.projectId === projectId,
      }))
      .sort((a, b) => `${a.kind}/${a.unit}/${a.quantity}`.localeCompare(`${b.kind}/${b.unit}/${b.quantity}`))
    const totalCost = usageRows.reduce((sum, u) => sum + (u.cost ?? 0), 0)
    const actionCost = usageRows.filter((u) => u.stepId !== null).reduce((sum, u) => sum + (u.cost ?? 0), 0)
    return { assets: assetsOut, tasks: tasksOut, usage: usageOut, totalCost, actionCost }
  }

  return { makeManualRun, manualStep, projectionOf }
}
