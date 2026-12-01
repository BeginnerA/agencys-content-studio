/**
 * 创作链夹具：真实端点建会话/确认建链，执行失败态直建（执行历史无独立服务形态）。
 */
import assert from 'node:assert/strict'
import { call } from './helpers'

export interface ChainFixture {
  projectId: number
  sessionId: number
  workflowId: number
  firstRunId: number
  decisionHash: string
}

let seq = 0

export async function seedConfirmedChain(content: string): Promise<ChainFixture> {
  seq += 1
  const created = await call('POST', '/creation-sessions', {
    content,
    requestKey: `m75-${Date.now()}-${seq}`,
    deferPlanning: true,
  })
  assert.equal(created.status, 201, `建会话应 201，实得 ${created.status}：${created.body}`)
  const sessionId = Number(created.data.session.id)
  const projectId = Number(created.data.session.projectId)

  const { buildTemplateCatalog } = await import('../../../src/services/creation-chat/agent/template-catalog')
  const { normalizeAgentReply, decisionHashOf } = await import('../../../src/services/creation-chat/agent/normalize')
  const { db } = await import('../../../src/db')
  const { creationSessions } = await import('../../../src/db/schema')
  const { eq } = await import('drizzle-orm')

  const catalog = buildTemplateCatalog()
  const decision = normalizeAgentReply(
    {
      kind: 'route',
      mode: 'chain',
      message: '先做剧集设定，再出视频计划',
      rationale: '探针：两段编排链',
      roleKey: 'planner',
      chain: [
        { templateKey: 'series-setup', inputSpec: { genre: { kind: 'text', value: content } } },
        { templateKey: 'video-plan', inputSpec: { genre: { kind: 'text', value: content } } },
      ],
    } as never,
    catalog,
    { sessionId, allowedAssetIds: new Set<number>() },
  )
  assert.ok(decision, '链决策应归一成功')
  const decisionHash = decisionHashOf(decision!)
  await db
    .update(creationSessions)
    .set({ status: 'ready', agentMode: 1, decision: JSON.stringify(decision), decisionHash, planRevision: 1, updatedAt: Date.now() })
    .where(eq(creationSessions.id, sessionId))

  const confirmed = await call('POST', `/creation-sessions/${sessionId}/confirm`, {
    decisionRevision: 1,
    decisionHash,
    idempotencyKey: `m75confirm${Date.now()}${seq}`,
    acceptUnpriced: false,
  })
  assert.equal(confirmed.status, 202, `确认应 202，实得 ${confirmed.status}：${confirmed.body}`)
  const firstRunId = Number(confirmed.data.runId)
  const workflowId = Number(confirmed.data.workflowId)
  assert.ok(Number.isInteger(firstRunId) && firstRunId > 0, '确认应返回首段 run')
  assert.ok(Number.isInteger(workflowId) && workflowId > 0, '确认应返回编排链')
  return { projectId, sessionId, workflowId, firstRunId, decisionHash }
}

/** 把首段 run 置为失败并暂停链（复刻 advanceWorkflow 对失败 run 的落定状态）。 */
export async function failRunAndPauseWorkflow(runId: number, workflowId: number): Promise<void> {
  const { db } = await import('../../../src/db')
  const { pipelineRuns, workflows } = await import('../../../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const now = Date.now()
  await db.update(pipelineRuns).set({ status: 'failed', error: '探针模拟执行失败', completedAt: now, updatedAt: now }).where(eq(pipelineRuns.id, runId))
  await db.update(workflows).set({ status: 'paused', updatedAt: now }).where(eq(workflows.id, workflowId))
}

/** 直插一条执行历史步骤（gen_task 归属所需）。 */
export async function insertStep(runId: number): Promise<number> {
  const { db } = await import('../../../src/db')
  const { pipelineSteps } = await import('../../../src/db/schema')
  const now = Date.now()
  const [step] = await db
    .insert(pipelineSteps)
    .values({ runId, seq: 0, stepKey: 'gen_refs', actionKey: 'ai_image', status: 'waiting_input', createdAt: now, updatedAt: now })
    .returning()
  return step!.id
}

/** 直插「受理状态不明」任务：有尝试次数、无外部 taskId、无产物。 */
export async function insertAmbiguousTask(projectId: number, runId: number, stepId: number): Promise<number> {
  const { db } = await import('../../../src/db')
  const { genTasks } = await import('../../../src/db/schema')
  const now = Date.now()
  const [task] = await db
    .insert(genTasks)
    .values({ projectId, runId, stepId, kind: 'image', params: JSON.stringify({ shotId: '小小杨' }), status: 'pending', attempts: 1, createdAt: now, updatedAt: now })
    .returning()
  return task!.id
}

/** 直插一个未带链归属的派生 run（复刻旧版 generic resume 的孤儿形态）。 */
export async function insertOrphanDerivedRun(src: { id: number; projectId: number; templateKey: string }): Promise<number> {
  const { db } = await import('../../../src/db')
  const { pipelineRuns } = await import('../../../src/db/schema')
  const now = Date.now()
  const [run] = await db
    .insert(pipelineRuns)
    .values({ projectId: src.projectId, templateKey: src.templateKey, chainKind: 'route', status: 'waiting_input', input: '{}', resumedFromRunId: src.id, createdAt: now, updatedAt: now })
    .returning()
  return run!.id
}
