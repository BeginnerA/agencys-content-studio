/**
 * 创作链夹具：旧版会话按落库口径直插，已确认链的「起链 + 首段拉起」经存活的专业链入口产生。
 */
import assert from 'node:assert/strict'

export interface ChainFixture {
  projectId: number
  sessionId: number
  workflowId: number
  firstRunId: number
  decisionHash: string
}

let seq = 0

/**
 * 旧版（一次性创作链路）会话的落库口径——建会话服务已随批准链退场，探针按退场前同形状直插：
 * draft 影子项目（可携调用方归属戳）+ runtimeVersion=1 会话行 + 一条 initial_draft 系统留痕。
 * 留痕载荷当场过立项草稿契约，避免前置态退化成无人校验的字段堆。
 */
export async function seedLegacySession(content: string, requestKey: string, caller?: string | null):
  Promise<{ sessionId: number; projectId: number }> {
  const { db } = await import('../../../src/db')
  const { creationMessages, creationSessions, projects } = await import('../../../src/db/schema')
  const { initialDraftSchema } = await import('../../../src/services/creation-chat/contract')
  const { hashJson } = await import('../../../src/hash')
  const { resolveDefaultTemplateKey } = await import('../../../src/services/creation-chat/project-meta')
  const { CALLER_KEY } = await import('../../../src/services/run-delete')
  const now = Date.now()
  // 指纹算法与旧版写入口一致（内容去空白 + 附件去重集合）：夹具只需造出当年那串哈希形状的留痕
  const snapshot = { kind: 'initial_draft' as const, content, requestKey, deferPlanning: true, fingerprint: hashJson({ content: content.trim(), attachments: [] }) }
  assert.ok(initialDraftSchema.safeParse(snapshot).success, '影子项目留痕须符合立项草稿契约')
  const [project] = await db.insert(projects).values({
    name: content.slice(0, 40), brief: content, genre: 'other', templateKey: resolveDefaultTemplateKey('other'),
    status: 'draft', tags: JSON.stringify(['轻松创作']),
    ...(caller ? { settings: JSON.stringify({ [CALLER_KEY]: caller }) } : {}), createdAt: now, updatedAt: now,
  }).returning()
  // Agent 化旁注：退场前的默认口径即 agentMode=1（整体回退开关随旧版会话创建入口一并删除，不再产生 null 形态的新会话）
  const [session] = await db.insert(creationSessions).values({
    projectId: project!.id, requestKey, agentMode: 1, runtimeVersion: 1, createdAt: now, updatedAt: now,
  }).returning()
  await db.insert(creationMessages).values({ sessionId: session!.id, role: 'system', content: '', payload: JSON.stringify(snapshot), createdAt: now })
  return { sessionId: session!.id, projectId: project!.id }
}

/**
 * 种一条已确认的链：落库旧版会话 → 归一 chain 决策并冻结 ready 态 → 按退场前确认环节的落库形状
 * （项目转正 + 会话 started + chain-start 助手留痕）推进，其中「建链 + 首段 run + 引擎拉起」走存活的
 * 专业链入口 `createWorkflow` / `startWorkflow`，使首段确实经运行时启动（startCalls 断言不自问自答）。
 */
export async function seedConfirmedChain(content: string): Promise<ChainFixture> {
  seq += 1
  const { sessionId, projectId } = await seedLegacySession(content, `m75-${Date.now()}-${seq}`)

  const { buildTemplateCatalog } = await import('../../../src/services/creation-chat/agent/template-catalog')
  const { normalizeAgentReply, decisionHashOf, toWorkflowToken } = await import('../../../src/services/creation-chat/agent/normalize')
  const { db } = await import('../../../src/db')
  const { creationMessages, creationSessions, projects } = await import('../../../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const { hashJson } = await import('../../../src/hash')
  const { createWorkflow, startWorkflow } = await import('../../../src/services/workflow')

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
  const now = Date.now()
  await db
    .update(creationSessions)
    .set({ status: 'ready', agentMode: 1, decision: JSON.stringify(decision), decisionHash, planRevision: 1, updatedAt: now })
    .where(eq(creationSessions.id, sessionId))

  // 项目转正（原确认环节按草稿行现值 + 首段模板键立项，前端覆盖项探针不传，故值即影子行现值）。
  const [shadow] = await db.select().from(projects).where(eq(projects.id, projectId))
  assert.ok(shadow, '影子项目行须已落库')
  await db
    .update(projects)
    .set({ templateKey: decision!.chain![0]!.templateKey, status: 'active', updatedAt: now })
    .where(eq(projects.id, projectId))
  // 启动幂等键：认领即写 startKey（与退场前 ready→starting 认领口径一致，唯一索引同样生效）。
  await db
    .update(creationSessions)
    .set({ status: 'starting', startKey: `m75confirm${now}${seq}`, updatedAt: now })
    .where(eq(creationSessions.id, sessionId))

  const segments = decision!.chain!.map((seg) => {
    const spec: Record<string, string> = {}
    for (const [k, v] of Object.entries(seg.inputSpec)) { const t = toWorkflowToken(v); if (t !== undefined) spec[k] = t }
    return { templateKey: seg.templateKey, inputSpec: Object.keys(spec).length ? spec : undefined }
  })
  const wf = await createWorkflow({ projectId, name: shadow!.name, segments, autoAdvance: 0, note: decision!.rationale })
  const { runId: firstRunId } = await startWorkflow(wf.id)
  assert.ok(Number.isInteger(firstRunId) && firstRunId > 0, '链首段应产出 run')

  await db
    .update(creationSessions)
    .set({ status: 'started', workflowId: wf.id, runId: firstRunId, decisionHash: hashJson(decision), error: null, updatedAt: Date.now() })
    .where(eq(creationSessions.id, sessionId))
  await db.insert(creationMessages).values({
    sessionId,
    role: 'assistant',
    agentRole: decision!.roleKey,
    content: `已创建 ${segments.length} 段编排链并把首段排入执行队列。段间将暂停回对话请求你的批准（安全默认，不自动级联计费）。`,
    payload: JSON.stringify({ kind: 'chain-start', workflowId: wf.id, runId: firstRunId, mode: 'chain', segments: decision!.chain!.map((x) => x.templateKey) }),
    createdAt: Date.now(),
  })
  return { projectId, sessionId, workflowId: wf.id, firstRunId, decisionHash }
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
