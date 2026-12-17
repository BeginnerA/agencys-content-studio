/**
 * 自愈环探针的自主循环分节：进环再入、四类终态与既有跳过判据、规划轮交付幂等、启动对账与反向静态哨兵。
 * 全部模型调用走离线 fetch 桩；判定结果经真实 HTTP 入口与终态监听链路产生。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { autoHealLog, autoheal, autohealEventsFor, autohealSignatures, check, imp, mkProject, patchJson, postJson, putJson, sleep, SRC, state, waitAutohealEvent, waitRun } from './autoheal-harness'
import type { AgentLoopStubCall, AgentLoopStubReply } from './autoheal-harness'

const { db } = await imp('db/index.ts')
const schema = await imp('db/schema.ts')
const { eq } = await import('drizzle-orm')

const tool = (name: string, args: Record<string, unknown> = {}, id = `probe-call-${name}`): NonNullable<AgentLoopStubReply['tool_calls']>[number] => ({ id, name, args })

function resetAgentLoopStub(): void {
  state.agentLoopCalls = 0
  state.agentLoopRequests = []
  state.agentLoopHandler = null
}

async function seedDeliverableAsset(pid: number): Promise<number> {
  const storage = await imp('services/storage.ts')
  try {
    const asset = await storage.writeTextAsset(pid, {
      name: '自主循环交付产物',
      content: '离线探针生成的文本产物',
      purpose: 'script',
    })
    return asset.id as number
  } catch (error) {
    const cause = (error as { cause?: unknown })?.cause
    throw new Error(`种子资产写入失败：${cause instanceof Error ? cause.message : String(cause ?? error)}`)
  }
}

async function enableAutoHeal(pid: number): Promise<void> {
  const res = await patchJson(`/api/v1/projects/${pid}`, { settings: { _auto_heal: true } })
  if (res.status >= 400) throw new Error(`开启自愈开关失败：HTTP ${res.status} ${JSON.stringify(res.json)}`)
}

async function readRunRow(runId: number): Promise<any> {
  const rows = await db.select().from(schema.pipelineRuns).where(eq(schema.pipelineRuns.id, runId))
  return rows[0] ?? null
}

async function readProjectRuns(pid: number): Promise<any[]> {
  return await db.select().from(schema.pipelineRuns).where(eq(schema.pipelineRuns.projectId, pid))
}

async function waitLog(runId: number, pred: (entries: any[]) => boolean, timeoutMs = 6_000): Promise<any[]> {
  const t0 = Date.now()
  let entries = await autoHealLog(runId)
  while (Date.now() - t0 < timeoutMs) {
    if (pred(entries)) return entries
    await sleep(30)
    entries = await autoHealLog(runId)
  }
  return entries
}

async function createRejectedAgentLoopRun(pid: number, goal: string, maxSteps = 3): Promise<number> {
  resetAgentLoopStub()
  state.agentLoopHandler = () => ({ status: 500, errorMessage: 'probe injected provider rejection' })
  const res = await postJson('/api/v1/agent-loops', { projectId: pid, goal, maxSteps })
  if (res.status !== 201) throw new Error(`自主循环建 run 失败：HTTP ${res.status} ${JSON.stringify(res.json)}`)
  // 终态广播会异步触发开关未开的空转自愈检查，等它退出事务后再做直接写库夹具
  await sleep(80)
  return Number(res.json.run.id)
}

function hasChinese(text: unknown): boolean {
  return typeof text === 'string' && /[\u4e00-\u9fff]/.test(text)
}

function messageText(call: AgentLoopStubCall | undefined): string {
  return (call?.messages ?? []).map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n')
}

/** 进环支路：供应商明确未受理后自动再入同 run，改道交付并完成记账与广播 */
export async function probeAgentLoopEnter(): Promise<void> {
  if (!autoheal?.handleAutoHealSettled) {
    check(false, '自愈模块缺失：无法验证自主循环进环')
    return
  }
  state.externalFetchAttempts = 0
  resetAgentLoopStub()
  const pid = await mkProject('探针自愈-自主循环进环', { _auto_heal: true })
  const assetId = await seedDeliverableAsset(pid)
  state.agentLoopHandler = ({ index, messages }) => {
    if (index === 1) return { status: 500, errorMessage: 'probe injected provider rejection' }
    const hasToolResult = messages.some((m) => m.role === 'tool')
    if (!hasToolResult) return { tool_calls: [tool('list_project_assets', {}, 'reentry-list')] }
    return { content: JSON.stringify({ delivery: { asset_ids: [assetId], summary: '自愈再入后按真实清单交付' } }) }
  }
  const created = await postJson('/api/v1/agent-loops', { projectId: pid, goal: '供应商拒绝后自动再入并完成交付', maxSteps: 5 })
  check(created.status === 201 && Number.isInteger(created.json?.run?.id), `自主循环建 run 成功（HTTP ${created.status}）`)
  const runId = Number(created.json?.run?.id)
  const initial = await readRunRow(runId)
  const initialSummary = JSON.parse(String(initial?.summary ?? '{}'))
  check(initial?.status === 'failed' && initialSummary.termination === 'model_error' && /HTTP\s*500/.test(String(initial?.error ?? '')), '首轮失败为供应商拒绝的模型错误')

  const fin = await waitRun(runId, (r) => r?.status === 'completed' && Array.isArray(r?.input?._autoHeal) && r.input._autoHeal.some((e: any) => e?.decision === 'result'), 8_000)
  const entries = await waitLog(runId, (es) => es.some((e) => e.decision === 'result'))
  const runRow = await readRunRow(runId)
  const summary = JSON.parse(String(runRow?.summary ?? '{}'))
  check(fin?.run?.status === 'completed' && runRow?.status === 'completed', `再入后同一 run 完成（实际 ${runRow?.status}）`)
  check(summary.termination === 'delivered' && Array.isArray(summary.delivery?.asset_ids) && summary.delivery.asset_ids[0] === assetId, '再入交付引用真实清单资产')
  check(state.agentLoopCalls === 3, `进环后仅一轮再入、不重复外层回合（模型调用 ${state.agentLoopCalls} 次）`)

  const runs = await readProjectRuns(pid)
  check(runs.length === 1 && runs[0]?.id === runId, '再入复用同一 runId，不新建第二条 run 行')

  const contextCall = state.agentLoopRequests[1]
  const contextText = messageText(contextCall)
  check(contextText.includes('上一轮自主循环未完成') && contextText.includes('终态：model_error') && contextText.includes('错误原文：') && contextText.includes('HTTP 500') && contextText.includes('已执行步数：0/5 步'), '再入上下文携带上一轮终态、错误原文与已跑步数')
  check(contextText.includes('供应商拒绝后自动再入并完成交付'), '再入消息保留原始目标描述')

  const retry = entries.find((e) => e.decision === 'retry')
  const result = entries.find((e) => e.decision === 'result')
  const retryKeys = retry ? Object.keys(retry).sort().join(',') : ''
  check(!!retry && retry.actor === 'auto_heal' && retry.reason === 'provider_rejected' && retry.attempt === 1 && typeof retry.at === 'number' && typeof retry.failedAt === 'number' && String(retry.previousError ?? '').includes('模型请求失败（HTTP 500）：') && !String(retry.previousError ?? '').includes('模型请求失败：模型请求失败') && String(retry.detail ?? '').startsWith('模型请求失败（HTTP 500）：') && hasChinese(retry.detail), '自愈留痕形状与通用支路同构')
  check(retryKeys === 'actor,at,attempt,decision,detail,failedAt,previousError,reason', `重投留痕字段集合与通用支路一致（${retryKeys || '无'}）`)
  check(!!result && result.reason === 'retry_succeeded' && result.actor === 'auto_heal', '留痕记录再入成功结果')
  check(entries.filter((e) => e.decision === 'dispatch' || e.decision === 'retry').length === 1, '同一 run 至多一次自愈派发')

  const events = await waitAutohealEvent(runId, (e) => e.decision === 'result')
  check(autohealSignatures(events) === 'dispatch/provider_rejected,retry/provider_rejected,result/retry_succeeded', `进环链路按 dispatch→retry→result 广播（实际 ${autohealSignatures(events)}）`)
  await sleep(40)

  const usageAll = await db.select().from(schema.usageRecords).where(eq(schema.usageRecords.projectId, pid))
  const attached = usageAll.filter((u: any) => u.runId === runId)
  const detached = usageAll.filter((u: any) => u.runId === null)
  const tokensIn = attached.filter((u: any) => u.unit === 'tokens_in').reduce((s: number, u: any) => s + Number(u.quantity), 0)
  const tokensOut = attached.filter((u: any) => u.unit === 'tokens_out').reduce((s: number, u: any) => s + Number(u.quantity), 0)
  check(attached.length === 4 && tokensIn === 40 && tokensOut === 20, `再入模型用量全部挂同 run_id（条数 ${attached.length}，入 ${tokensIn}/出 ${tokensOut}）`)
  check(detached.length === 0, `本项目无 run_id 为空的游离账（${detached.length} 条）`)
  check(summary.model_calls === 2, `外层模型回合数只计再入实际调用（${summary.model_calls}）`)

  // 预算单点：在自愈预检之后、再入内核调用模型之前设预算硬闸，再入必须被同一 guardBudget 拦住且零模型调用
  resetAgentLoopStub()
  const pidBudget = await mkProject('探针自愈-自主循环再入预算单点')
  const budgetRunId = await createRejectedAgentLoopRun(pidBudget, '再入必须经过同一预算单点')
  await enableAutoHeal(pidBudget)
  const executor = await imp('services/creation-chat/agent-loop-autoheal.ts')
  const callsBeforeBudget = state.agentLoopCalls
  let dispatchSnapshot: any = null
  try {
    await autoheal.handleAutoHealSettled(budgetRunId, {
      reentryAgentLoop: async (claimed: any) => {
        const claimedInput = JSON.parse(String(claimed.input ?? '{}'))
        const list = Array.isArray(claimedInput._autoHeal) ? claimedInput._autoHeal : []
        dispatchSnapshot = list[list.length - 1] ?? null
        const set = await putJson('/api/v1/settings/budgets', { projects: { [String(pidBudget)]: { total: -1 } } })
        if (set.status >= 400) throw new Error(`预算写入失败：HTTP ${set.status}`)
        return await executor.runAgentLoopAutoReentry(claimed)
      },
    })
    await waitLog(budgetRunId, (es) => es.some((e) => e.decision === 'stop'), 8_000)
  } finally {
    await putJson('/api/v1/settings/budgets', {})
  }
  const budgetRow = await readRunRow(budgetRunId)
  const budgetSummary = JSON.parse(String(budgetRow?.summary ?? '{}'))
  const budgetLog = await autoHealLog(budgetRunId)
  const dispatchKeys = dispatchSnapshot ? Object.keys(dispatchSnapshot).sort().join(',') : ''
  check(dispatchSnapshot?.decision === 'dispatch' && dispatchSnapshot?.actor === 'auto_heal' && dispatchSnapshot?.reason === 'provider_rejected' && dispatchKeys === 'actor,at,attempt,decision,detail,failedAt,previousError,reason', '派发登记先落 dispatch 且与重投留痕同构')
  check(state.agentLoopCalls === callsBeforeBudget, '再入命中预算闸后零新增模型调用')
  check(budgetSummary.termination === 'budget_blocked' && String(budgetSummary.error ?? '').includes('预算阻断'), '再入内核经过同一预算单点并返回预算终止')
  check(
    budgetLog.some((e) => e.decision === 'retry'),
    '预算拦截前已登记的派发按既有形状收口',
  )
  check(state.externalFetchAttempts === 0, '进环支路零外部网络请求')
}

/** 不进环支路：交付成功、步数上限、模型错误、预算闸与四类既有跳过判据各自只留中文跳过痕 */
export async function probeAgentLoopSkips(): Promise<void> {
  if (!autoheal?.handleAutoHealSettled) {
    check(false, '自愈模块缺失：无法验证自主循环不进环')
    return
  }
  state.externalFetchAttempts = 0
  const settle = autoheal.handleAutoHealSettled

  async function assertSkip(pid: number, runId: number, reason: string, keyword: string, callsBefore: number): Promise<void> {
    const before = await readProjectRuns(pid)
    await settle(runId)
    const entries = await autoHealLog(runId)
    const last = entries[entries.length - 1]
    check(last?.decision === 'skip' && last.reason === reason, `终态判定跳过 ${reason}（实际 ${String(last?.decision)}/${String(last?.reason)}）`)
    check(hasChinese(last?.detail) && String(last.detail).includes(keyword), `${reason} 跳过原因含可见中文说明（${String(last?.detail ?? '').slice(0, 50)}）`)
    check(
      entries.every((e) => e.decision !== 'dispatch' && e.decision !== 'retry'),
      `${reason} 不登记派发与重投`,
    )
    const after = await readProjectRuns(pid)
    check(after.length === before.length, `${reason} 不派生新 run`)
    check(state.agentLoopCalls === callsBefore, `${reason} 零新增模型调用`)
    const events = autohealEventsFor(runId)
    check(events.length === 1 && events[0]?.decision === 'skip' && events[0]?.reason === reason, `${reason} 仅广播一枚 skip 且原因一致`)
  }

  // 1) delivered 属成功，不入环
  resetAgentLoopStub()
  const pidDelivered = await mkProject('探针自愈-自主循环已交付')
  const assetId = await seedDeliverableAsset(pidDelivered)
  state.agentLoopHandler = () => ({ tool_calls: [tool('list_project_assets', {}, 'deliver-list')] })
  const deliveredHandler = ({ messages }: AgentLoopStubCall): AgentLoopStubReply => {
    if (!messages.some((m) => m.role === 'tool')) return { tool_calls: [tool('list_project_assets', {}, 'deliver-list')] }
    return { content: JSON.stringify({ delivery: { asset_ids: [assetId], summary: '正常交付完成' } }) }
  }
  state.agentLoopHandler = deliveredHandler
  const deliveredRes = await postJson('/api/v1/agent-loops', { projectId: pidDelivered, goal: '正常交付不进自愈环', maxSteps: 4 })
  const deliveredRunId = Number(deliveredRes.json?.run?.id)
  await enableAutoHeal(pidDelivered)
  const deliveredCallsBefore = state.agentLoopCalls
  await assertSkip(pidDelivered, deliveredRunId, 'delivered', '已成功交付', deliveredCallsBefore)

  // 2) max_steps
  resetAgentLoopStub()
  const pidMax = await mkProject('探针自愈-自主循环步数上限')
  state.agentLoopHandler = () => ({ tool_calls: [tool('list_project_assets', {}, 'max-list')] })
  const maxRes = await postJson('/api/v1/agent-loops', { projectId: pidMax, goal: '步数上限不进自愈环', maxSteps: 1 })
  const maxRunId = Number(maxRes.json?.run?.id)
  await enableAutoHeal(pidMax)
  await assertSkip(pidMax, maxRunId, 'max_steps', '步数上限', state.agentLoopCalls)

  // 3) model_error（非供应商明确拒绝）
  resetAgentLoopStub()
  const pidModel = await mkProject('探针自愈-自主循环模型错误')
  state.agentLoopHandler = () => ({ throwMessage: 'probe simulated network interruption' })
  const modelRes = await postJson('/api/v1/agent-loops', { projectId: pidModel, goal: '网络错误不进自愈环', maxSteps: 3 })
  const modelRunId = Number(modelRes.json?.run?.id)
  await enableAutoHeal(pidModel)
  await assertSkip(pidModel, modelRunId, 'model_error', '模型错误', state.agentLoopCalls)

  // 4) budget_blocked
  resetAgentLoopStub()
  const pidBudget = await mkProject('探针自愈-自主循环预算阻断')
  try {
    await putJson('/api/v1/settings/budgets', { projects: { [String(pidBudget)]: { total: -1 } } })
    const budgetRes = await postJson('/api/v1/agent-loops', { projectId: pidBudget, goal: '预算闸不进自愈环', maxSteps: 3 })
    const budgetRunId = Number(budgetRes.json?.run?.id)
    await putJson('/api/v1/settings/budgets', {})
    await enableAutoHeal(pidBudget)
    await assertSkip(pidBudget, budgetRunId, 'budget_blocked', '预算闸', state.agentLoopCalls)
  } finally {
    await putJson('/api/v1/settings/budgets', {})
  }

  // 四类既有跳过判据逐条保留：都以可触发重试的供应商拒绝为底，验证前置 skip 优先
  async function existingSkipFixture(name: string, mutate: (runId: number, input: Record<string, unknown>, pid: number) => Promise<void>): Promise<{ pid: number; runId: number; calls: number }> {
    resetAgentLoopStub()
    const pid = await mkProject(name)
    const runId = await createRejectedAgentLoopRun(pid, `${name} 的既有跳过判据`)
    const row = await readRunRow(runId)
    const input = JSON.parse(String(row?.input ?? '{}'))
    try {
      await mutate(runId, input, pid)
    } catch (error) {
      const cause = (error as { cause?: unknown })?.cause
      throw new Error(`夹具改写失败：${cause instanceof Error ? cause.message : String(cause ?? error)}`)
    }
    await enableAutoHeal(pid)
    return { pid, runId, calls: state.agentLoopCalls }
  }

  {
    const fx = await existingSkipFixture('探针自愈-自主循环链分段', async (runId) => {
      await db.update(schema.pipelineRuns).set({ workflowId: 910001, workflowSeq: 1 }).where(eq(schema.pipelineRuns.id, runId))
    })
    await assertSkip(fx.pid, fx.runId, 'chain_segment', '编排链分段', fx.calls)
  }
  {
    const fx = await existingSkipFixture('探针自愈-自主循环批次成员', async (runId) => {
      await db.update(schema.pipelineRuns).set({ batchId: 910002, batchSeq: 1 }).where(eq(schema.pipelineRuns.id, runId))
    })
    await assertSkip(fx.pid, fx.runId, 'batch_member', '批次', fx.calls)
  }
  {
    const fx = await existingSkipFixture('探针自愈-自主循环跨集连续性', async (runId, input) => {
      await db
        .update(schema.pipelineRuns)
        .set({ input: JSON.stringify({ ...input, with_continuity: true }) })
        .where(eq(schema.pipelineRuns.id, runId))
    })
    await assertSkip(fx.pid, fx.runId, 'continuity_requires_approval', '连续性', fx.calls)
  }
  {
    const fx = await existingSkipFixture('探针自愈-自主循环受理不明', async (runId, _input, pid) => {
      const now = Date.now()
      await db.insert(schema.genTasks).values({
        projectId: pid,
        runId,
        kind: 'text',
        params: '{}',
        taskId: 'probe-external-task-910003',
        status: 'processing',
        createdAt: now,
        updatedAt: now,
      })
    })
    await assertSkip(fx.pid, fx.runId, 'submission_ambiguous', '受理', fx.calls)
  }
  check(state.externalFetchAttempts === 0, '不进环支路零外部网络请求')
}

/** 规划轮来源再入交付落账：绑定一次、项目转 active 一次、消息只插一次，重复调用幂等 */
export async function probeAgentLoopDelivery(): Promise<void> {
  if (!autoheal?.handleAutoHealSettled) {
    check(false, '自愈模块缺失：无法验证再入交付落账')
    return
  }
  state.externalFetchAttempts = 0
  resetAgentLoopStub()
  const pid = await mkProject('探针自愈-自主循环规划交付')
  const assetId = await seedDeliverableAsset(pid)
  const now = Date.now()
  const [inserted] = await db
    .insert(schema.creationSessions)
    .values({
      projectId: pid,
      requestKey: `probe-agent-loop-delivery-${now}`,
      status: 'draft',
      planHash: null,
      planRevision: 0,
      runHistory: '[]',
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  const sessionId = Number(inserted.id)
  const assembly = await imp('services/creation-chat/agent-loop.ts')
  state.agentLoopHandler = () => ({ status: 500, errorMessage: 'probe injected provider rejection' })
  const failed = await assembly.executeAgentLoopAssembly({
    projectId: pid,
    goal: '规划轮来源失败后自愈再入完成交付',
    maxSteps: 4,
    inputExtra: { session_id: sessionId },
  })
  const runId = Number(failed.run.id)
  await sleep(80)
  await enableAutoHeal(pid)

  resetAgentLoopStub()
  state.agentLoopHandler = ({ messages }) => {
    if (!messages.some((m) => m.role === 'tool')) return { tool_calls: [tool('list_project_assets', {}, 'plan-delivery-list')] }
    return { content: JSON.stringify({ delivery: { asset_ids: [assetId], summary: '规划轮再入交付完成' } }) }
  }
  await autoheal.handleAutoHealSettled(runId)
  const fin = await waitRun(runId, (r) => r?.status === 'completed' && Array.isArray(r?.input?._autoHeal) && r.input._autoHeal.some((e: any) => e?.decision === 'result'), 8_000)
  check(fin?.run?.status === 'completed', `规划轮来源再入成功完成（实际 ${fin?.run?.status}）`)
  await sleep(60)

  const sessionRows = await db.select().from(schema.creationSessions).where(eq(schema.creationSessions.id, sessionId))
  const sessionRow = sessionRows[0]
  check(sessionRow?.status === 'started' && sessionRow?.runId === runId, '再入交付把会话绑定到同一 run 且状态为 started')
  const projectRows = await db.select().from(schema.projects).where(eq(schema.projects.id, pid))
  check(projectRows[0]?.status === 'active', `再入交付把项目由草稿转为 active（实际 ${projectRows[0]?.status}）`)
  const messages = await db.select().from(schema.creationMessages).where(eq(schema.creationMessages.sessionId, sessionId))
  const runMessages = messages.filter((m: any) => {
    try {
      const payload = JSON.parse(String(m.payload ?? '{}'))
      return payload.kind === 'run' && payload.runId === runId
    } catch {
      return false
    }
  })
  check(runMessages.length === 1 && runMessages[0]?.role === 'assistant' && hasChinese(runMessages[0]?.content), '再入交付仅插入一条 kind:run 中文消息')

  const delivery = await imp('services/creation-chat/planning-agent-delivery.ts')
  const rowBefore = await readRunRow(runId)
  const summaryBefore = JSON.parse(String(rowBefore?.summary ?? '{}'))
  const sessionUpdatedBefore = sessionRow?.updatedAt
  const projectUpdatedBefore = projectRows[0]?.updatedAt
  await delivery.persistAgentLoopReentryDelivery({
    sessionId,
    run: rowBefore,
    delivery: summaryBefore.delivery,
    runSummary: summaryBefore,
  })
  const sessionAfter = (await db.select().from(schema.creationSessions).where(eq(schema.creationSessions.id, sessionId)))[0]
  const projectAfter = (await db.select().from(schema.projects).where(eq(schema.projects.id, pid)))[0]
  const messagesAfter = await db.select().from(schema.creationMessages).where(eq(schema.creationMessages.sessionId, sessionId))
  const runMessagesAfter = messagesAfter.filter((m: any) => {
    try {
      const payload = JSON.parse(String(m.payload ?? '{}'))
      return payload.kind === 'run' && payload.runId === runId
    } catch {
      return false
    }
  })
  check(runMessagesAfter.length === 1, `重复落账不重复插入 kind:run 消息（${runMessagesAfter.length} 条）`)
  check(sessionAfter?.runId === runId && sessionAfter?.updatedAt === sessionUpdatedBefore, '重复落账不重复绑定会话')
  check(projectAfter?.status === 'active' && projectAfter?.updatedAt === projectUpdatedBefore, '重复落账不重复改写项目状态')
  check(state.externalFetchAttempts === 0, '规划轮交付支路零外部网络请求')
}

/** 启动对账：自主循环留痕停在 dispatch 且重启后 failedAt 变化，也能收口为 stop/dispatcher_interrupted */
export async function probeAgentLoopReconcile(): Promise<void> {
  state.externalFetchAttempts = 0
  const pid = await mkProject('探针自愈-自主循环启动对账')
  const runId = await createRejectedAgentLoopRun(pid, '模拟派发后进程中断')
  const row = await readRunRow(runId)
  const input = JSON.parse(String(row?.input ?? '{}'))
  const base = row?.completedAt ?? row?.updatedAt ?? Date.now()
  const changedNow = base + 5_000
  await db
    .update(schema.pipelineRuns)
    .set({
      input: JSON.stringify({
        ...input,
        _autoHeal: [
          {
            at: base,
            actor: 'auto_heal',
            decision: 'dispatch',
            reason: 'provider_rejected',
            detail: '供应商明确未受理，已登记同 run 再入',
            attempt: 1,
            failedAt: base,
            previousError: '模型请求失败（HTTP 500）：probe injected provider rejection',
          },
        ],
      }),
      completedAt: changedNow,
      updatedAt: changedNow,
    })
    .where(eq(schema.pipelineRuns.id, runId))
  const callsBefore = state.agentLoopCalls
  const mod = await imp('services/run-autoheal.ts')
  const fixed = await mod.reconcileAutoHealDispatches()
  const entries = await autoHealLog(runId)
  const last = entries[entries.length - 1]
  check(last?.decision === 'stop' && last?.reason === 'dispatcher_interrupted' && hasChinese(last?.detail), `重启对账把悬挂派发收口为 stop/dispatcher_interrupted（实际 ${String(last?.decision)}/${String(last?.reason)}）`)
  check(entries.filter((e) => e.decision === 'stop' && e.reason === 'dispatcher_interrupted').length === 1, '对账只追加一枚停止留痕')
  const events = autohealEventsFor(runId)
  check(
    events.some((e) => e.decision === 'stop' && e.reason === 'dispatcher_interrupted'),
    '对账广播 stop/dispatcher_interrupted',
  )
  const rowAfter = await readRunRow(runId)
  check(rowAfter?.status === 'failed' && state.agentLoopCalls === callsBefore, '对账不触发模型调用、保持失败终态')
  const fixedAgain = await mod.reconcileAutoHealDispatches()
  const entriesAgain = await autoHealLog(runId)
  check(entriesAgain.length === entries.length && fixedAgain <= fixed, '重复对账幂等不重复追加')
  check(state.externalFetchAttempts === 0, '对账支路零外部网络请求')
}

/** 反向静态哨兵：不得再存在对自主循环类型无条件早退的分支 */
export async function probeAgentLoopStatic(): Promise<void> {
  const source = readFileSync(join(SRC, 'services', 'run-autoheal.ts'), 'utf8')
  const earlyReturn = /if\s*\(\s*run\.templateKey\s*===\s*AGENT_LOOP_KIND\s*\)\s*return\s+null/.test(source)
  check(!earlyReturn, '不再存在对 AGENT_LOOP_KIND 的无条件早退')
  check(/function\s+classifyAgentLoopRun\s*\(/.test(source), '自主循环按终态分派的判据仍在位')
  check(source.includes('reentryAgentLoop'), '自愈执行器按 run 类型分派到自主循环再入')
}
