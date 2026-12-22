/**
 * 自愈环探针的自主循环分节：进环再入、四类终态与既有跳过判据、规划轮交付幂等、启动对账、留痕窗口与重投计数、回滚写点的裁剪一致性、反向静态哨兵。
 * 全部模型调用走离线 fetch 桩；判定结果经真实 HTTP 入口与终态监听链路产生。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { autoHealLog, autoheal, autohealEventsFor, autohealSignatures, check, imp, mkProject, patchJson, postJson, putJson, sleep, SRC, state, waitAutohealEvent, waitRun } from './autoheal-harness'
import type { AgentLoopStubCall, AgentLoopStubReply } from './autoheal-harness'

const { db } = await imp('db/index.ts')
const schema = await imp('db/schema.ts')
const { eq } = await import('drizzle-orm')
// 额度／尾部判定谓词一律取自键真源：探针自带一份同形比较就会跟着产品语义的收窄一起静默失真，
// 而「至多一次付费再入」这类断言要问的正是额度侧那道闸，抄一份就再也测不到闸的移动。
const keyTruth = await imp('services/internal-run-keys.ts')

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
  check(entries.filter(keyTruth.usesAutoHealReentryQuota).length === 1, `同一 run 至多一次自愈派发（额度类留痕 ${entries.filter(keyTruth.usesAutoHealReentryQuota).length} 条）`)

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

/**
 * 留痕滑窗不丢重投证据：「同一 run 至多自动再入一次」的计数依据是占用再入额度的留痕条目
 * （派发、重投，以及再入执行器抛错后的回滚停止痕），窗口预算只该裁掉其余展示类留痕。
 * 这里先真实派发一次取得证据，再经产品写入口累积跳过留痕把窗口推到溢出，最后换一个带 HTTP 拒绝码的新失败面复判：
 * 判定必须仍读到历史证据而不再投。
 * 末尾再对账回滚写点：再入执行器异常时把尾部派发换成停止留痕，同样只许裁展示类尾巴。
 */
export async function probeLedgerWindow(): Promise<void> {
  if (!autoheal?.handleAutoHealSettled) {
    check(false, '自愈模块缺失：无法验证留痕窗口不丢重投证据')
    return
  }
  state.externalFetchAttempts = 0
  resetAgentLoopStub()
  const pid = await mkProject('探针自愈-留痕窗口不丢证据')
  const runId = await createRejectedAgentLoopRun(pid, '留痕滑窗后不再二次再入')
  await enableAutoHeal(pid)

  const isQuotaEntry = (entry: any): boolean => keyTruth.usesAutoHealReentryQuota(entry)
  // 再入通道换成计数桩：零付费也能分辨「有没有真的又投了一次」
  let reentries = 0
  const deps = {
    reentryAgentLoop: async () => {
      reentries += 1
    },
  }
  await autoheal.handleAutoHealSettled(runId, deps)
  await sleep(120)
  const afterDispatch = await autoHealLog(runId)
  check(reentries === 1 && afterDispatch.filter(isQuotaEntry).length === 1, `首轮真实派发恰好留下一条占用再入额度的留痕（再入 ${reentries} 次，额度类留痕 ${afterDispatch.filter(isQuotaEntry).length} 条）`)

  // 逐轮把窗口推到溢出：每轮改一次完成时刻，令同一 run 经收尾判定再追加一条展示类留痕
  const base = Date.now()
  for (let i = 0; i < 22; i += 1) {
    const at = base + (i + 1) * 1000
    await db.update(schema.pipelineRuns).set({ status: 'completed', completedAt: at, updatedAt: at }).where(eq(schema.pipelineRuns.id, runId))
    await autoheal.handleAutoHealSettled(runId, deps)
  }
  await sleep(150)
  const filled = await autoHealLog(runId)
  check(filled.filter(isQuotaEntry).length === 1 && filled[0]?.decision === 'retry', `累积 ${filled.length} 条留痕把窗口推到溢出后，最早那条重投证据仍在（额度类留痕 ${filled.filter(isQuotaEntry).length} 条，首条为 ${String(filled[0]?.decision)}）`)
  check(filled.length <= 20, `额度类留痕之外的展示类留痕仍受窗口约束（${filled.length} 条）`)
  check(filled[filled.length - 1]?.decision === 'skip' && filled[filled.length - 1]?.reason === 'delivered', `窗口保留的是最近的跳过尾巴（末条 ${String(filled[filled.length - 1]?.decision)}/${String(filled[filled.length - 1]?.reason)}）`)

  // 换一个带 HTTP 拒绝码的新失败面复判：先确认失败面本身仍可判定为重投，再断言不再投
  const failedAt = base + 60_000
  await db
    .update(schema.pipelineRuns)
    .set({
      status: 'failed',
      error: '模型请求失败（HTTP 500）：probe injected provider rejection',
      completedAt: failedAt,
      updatedAt: failedAt,
    })
    .where(eq(schema.pipelineRuns.id, runId))
  const mod = await imp('services/run-autoheal.ts')
  const row = await readRunRow(runId)
  const verdict = mod.classifyAutoHeal({ run: row, input: JSON.parse(String(row?.input ?? '{}')), tasks: [] })
  check(verdict.decision === 'retry' && verdict.reason === 'provider_rejected', `复判用的失败面本身仍可判为供应商拒绝（实际 ${verdict.decision}/${verdict.reason}）`)
  const reentriesBefore = reentries
  const callsBefore = state.agentLoopCalls
  await autoheal.handleAutoHealSettled(runId, deps)
  await sleep(150)
  const afterLog = await autoHealLog(runId)
  const rowAfter = await readRunRow(runId)
  check(reentries === reentriesBefore, `窗口滑过后不再发起第二次付费再入（新增再入 ${reentries - reentriesBefore} 次）`)
  check(afterLog.length === filled.length && afterLog.filter(isQuotaEntry).length === 1, `复判不再登记派发或重投（留痕 ${filled.length} → ${afterLog.length} 条，额度类留痕 ${afterLog.filter(isQuotaEntry).length} 条）`)
  const evidenceAts = (list: any[]): string =>
    list
      .filter(isQuotaEntry)
      .map((e) => String(e?.at))
      .join(',')
  check(evidenceAts(afterLog) === evidenceAts(filled) && !afterLog.some((e) => e.decision === 'dispatch'), `复判读到的仍是窗口外那条历史证据，没有被新的派发登记顶替（复判前 ${evidenceAts(filled) || '无'}，复判后 ${evidenceAts(afterLog) || '无'}）`)
  check(rowAfter?.status === 'failed' && state.agentLoopCalls === callsBefore, `复判保持失败终态且零模型调用（实际 ${String(rowAfter?.status)}）`)

  // 回滚写点（再入执行器异常时把尾部 dispatch 换成停止留痕）此前零运行时覆盖，这里经真实函数走一遍：
  // 派发登记用产品自己的追加函数造，断言替换只吃掉展示类尾巴、窗口规则与自愈环一致。
  // 说明：该形状下留痕总长仍不超过窗口预算，所以旧实现（自带 `.slice(-20)`）在此是空操作；
  // 自带窗口真正咬人的条件是证据把留痕撑过预算，那一支的可证伪性由下方契约针与写点静态门禁承担。
  const dispatchAt = failedAt + 1_000
  const seededRow = await readRunRow(runId)
  const seeded = mod.withAutoHealEntry(JSON.parse(String(seededRow?.input ?? '{}')), {
    at: dispatchAt,
    actor: 'auto_heal',
    decision: 'dispatch',
    reason: 'provider_rejected',
    detail: '探针注入：模拟一次已登记但未送达的派发',
    attempt: 1,
    failedAt,
    previousError: seededRow?.error ?? null,
  })
  await db
    .update(schema.pipelineRuns)
    .set({ input: JSON.stringify(seeded), updatedAt: dispatchAt })
    .where(eq(schema.pipelineRuns.id, runId))
  const claimed = await readRunRow(runId)
  const beforeRevert = await autoHealLog(runId)
  const reverter = await imp('services/creation-chat/agent-loop-autoheal.ts')
  await reverter.revertAgentLoopReentry(claimed, new Error('探针注入：自主循环再入执行器启动失败'))
  await sleep(120)
  const afterRevert = await autoHealLog(runId)
  const rowReverted = await readRunRow(runId)
  const revertTail = afterRevert[afterRevert.length - 1]
  check(revertTail?.decision === 'stop' && revertTail?.reason === 'retry_blocked', `回滚把尾部派发登记换成停止留痕（回滚前 ${beforeRevert.length} 条含尾部派发，末条 ${String(revertTail?.decision)}/${String(revertTail?.reason)}）`)
  // 替换是「一换一」而不是抹掉：派发登记换成停止痕后，占用再入额度的条目数不得缩水，
  // 否则回滚过的 run 在下一轮判定里会被当成从未再入，付费再入闸门从这条路重新打开。
  const quotaBeforeRevert = beforeRevert.filter(isQuotaEntry).length
  const quotaAfterRevert = afterRevert.filter(isQuotaEntry).length
  const keptAts = evidenceAts(filled)
    .split(',')
    .filter((at) => at && evidenceAts(afterRevert).includes(at)).length
  check(quotaAfterRevert === quotaBeforeRevert && quotaAfterRevert >= 2, `回滚后停止痕自身仍占用一次再入额度（回滚前额度类留痕 ${quotaBeforeRevert} 条 → 回滚后 ${quotaAfterRevert} 条）`)
  check(keptAts === evidenceAts(filled).split(',').filter(Boolean).length, `回滚写没有把更早的重投证据一起裁掉（复判前 ${evidenceAts(filled) || '无'}，回滚后 ${evidenceAts(afterRevert) || '无'}）`)
  check(afterRevert.length <= 20 && afterRevert[0]?.decision === 'retry', `回滚后展示类留痕仍受窗口约束且额度类留痕排在最前（总 ${afterRevert.length} 条，首条 ${String(afterRevert[0]?.decision)}）`)
  check(rowReverted?.status === 'failed' && state.agentLoopCalls === callsBefore, `回滚保持失败终态且零模型调用（实际 ${String(rowReverted?.status)}）`)

  // 裁剪规则的边界契约：占用额度的留痕不参与裁剪，所以这类条目足够多时留痕总长可以超过窗口预算。
  // 此时任何写点自带的 `.slice(-20)` 会从头部吃掉证据条目，所以「只有一处裁剪」不是风格问题而是判定前提。
  const heavy = Array.from({ length: 22 }, (_, i) => ({
    at: base + 10_000 + i,
    actor: 'auto_heal',
    decision: i % 2 ? 'retry' : 'skip',
    reason: 'probe_window_contract',
    detail: '',
    attempt: 0,
  }))
  const trimmedHeavy = keyTruth.trimAutoHealLog(heavy)
  const staleWindow = heavy.slice(-keyTruth.AUTO_HEAL_LOG_WINDOW)
  check(trimmedHeavy.filter(isQuotaEntry).length === heavy.filter(isQuotaEntry).length && trimmedHeavy.length < heavy.length, `证据撑破窗口时裁剪仍全量保留重投证据（${heavy.length} 条 → ${trimmedHeavy.length} 条，额度类留痕 ${trimmedHeavy.filter(isQuotaEntry).length}/${heavy.filter(isQuotaEntry).length} 条）`)
  check(staleWindow.filter(isQuotaEntry).length < trimmedHeavy.filter(isQuotaEntry).length, `负例：同一留痕若经自带的 ${keyTruth.AUTO_HEAL_LOG_WINDOW} 条窗口裁剪会丢掉 ${trimmedHeavy.filter(isQuotaEntry).length - staleWindow.filter(isQuotaEntry).length} 条重投证据（自带窗口剩 ${staleWindow.filter(isQuotaEntry).length} 条）`)

  // 额度侧与尾部侧的分工契约：只有回滚那枚停止痕计入额度并免于裁剪，其余停止痕仍是可裁剪的展示类条目；
  // 尾部侧一律不计停止痕，否则运行转完成时会把回滚痕读成「重投成功」。
  const heavyBlocked = [{ at: base + 30_000, actor: 'auto_heal', decision: 'stop', reason: 'retry_blocked', detail: '', attempt: 0 }, ...Array.from({ length: 22 }, (_, i) => ({ at: base + 30_001 + i, actor: 'auto_heal', decision: 'skip', reason: 'probe_window_contract', detail: '', attempt: 0 }))]
  const trimmedBlocked = keyTruth.trimAutoHealLog(heavyBlocked)
  check(trimmedBlocked.some((entry: any) => entry.reason === 'retry_blocked') && trimmedBlocked.length <= 20, `回滚停止痕计入额度且不被窗口裁掉（${heavyBlocked.length} 条 → ${trimmedBlocked.length} 条，停止痕保留 ${trimmedBlocked.filter((entry: any) => entry.reason === 'retry_blocked').length} 枚）`)
  const stopRoles = [
    { at: 1, actor: 'auto_heal', decision: 'retry', reason: 'provider_rejected', detail: '', attempt: 1 },
    { at: 2, actor: 'auto_heal', decision: 'stop', reason: 'retry_blocked', detail: '', attempt: 0 },
    { at: 3, actor: 'auto_heal', decision: 'stop', reason: 'retry_exhausted', detail: '', attempt: 1 },
    { at: 4, actor: 'auto_heal', decision: 'stop', reason: 'dispatcher_interrupted', detail: '', attempt: 0 },
  ]
  check(
    stopRoles
      .filter(keyTruth.usesAutoHealReentryQuota)
      .map((entry) => entry.reason)
      .join(',') === 'provider_rejected,retry_blocked',
    `额度侧只把回滚停止痕计入、其余停止痕仍属展示类（计入 ${
      stopRoles
        .filter(keyTruth.usesAutoHealReentryQuota)
        .map((entry) => entry.reason)
        .join(',') || '无'
    }）`,
  )
  check(stopRoles.filter(keyTruth.isAutoHealReentryPending).length === 1 && keyTruth.isAutoHealReentryPending(stopRoles[1]) === false, `尾部侧不把任何停止痕读成未收口（尾部侧命中 ${stopRoles.filter(keyTruth.isAutoHealReentryPending).length} 条，回滚痕判 ${String(keyTruth.isAutoHealReentryPending(stopRoles[1]))}）`)
  // 额度痕不再被窗口裁掉之后，未钳制的错误原文就成了这个键的体积上界（引擎与自主循环执行器写 run.error
  // 时都不截断，供应商返回的错误体可达数 KB，而每轮收尾都要多留一条）。钳制跟着条数窗口一起落在唯一落点，
  // 所以这里既验裁剪函数本身，也验真实写入口落库后的读数。
  const longError = 'E'.repeat(keyTruth.AUTO_HEAL_TEXT_LIMIT + 400)
  const clampedOnce = keyTruth.trimAutoHealLog([{ at: base + 40_000, actor: 'auto_heal', decision: 'retry', reason: 'provider_rejected', detail: '', attempt: 1, previousError: longError }])[0]
  const shortEntry = { at: base + 40_001, actor: 'auto_heal', decision: 'skip', reason: 'probe_clamp_contract', detail: '', attempt: 0, previousError: '短错误原文' }
  const untouched = keyTruth.trimAutoHealLog([shortEntry])
  check(typeof clampedOnce?.previousError === 'string' && clampedOnce.previousError.length === keyTruth.AUTO_HEAL_TEXT_LIMIT + 1 && clampedOnce.previousError.endsWith('…') && untouched[0] === shortEntry && untouched[0]?.previousError === '短错误原文', `超长错误原文钳到预算内并留省略号、未超长的条目原对象透传不改写（${longError.length} → ${String(clampedOnce?.previousError?.length)} 字符，预算 ${keyTruth.AUTO_HEAL_TEXT_LIMIT}）`)
  const seededForClamp = await readRunRow(runId)
  const clampInput = mod.withAutoHealEntry(JSON.parse(String(seededForClamp?.input ?? '{}')), {
    at: base + 50_000,
    actor: 'auto_heal',
    decision: 'stop',
    reason: 'retry_exhausted',
    detail: '探针注入：超长错误原文的体积钳制',
    attempt: 1,
    previousError: longError,
  })
  await db
    .update(schema.pipelineRuns)
    .set({ input: JSON.stringify(clampInput), updatedAt: base + 50_000 })
    .where(eq(schema.pipelineRuns.id, runId))
  const clampLog = await autoHealLog(runId)
  const clampTail = clampLog[clampLog.length - 1]
  const longestStored = Math.max(0, ...clampLog.map((entry: any) => (typeof entry?.previousError === 'string' ? entry.previousError.length : 0)))
  check(clampTail?.decision === 'stop' && typeof clampTail?.previousError === 'string' && clampTail.previousError.length === keyTruth.AUTO_HEAL_TEXT_LIMIT + 1 && longestStored === keyTruth.AUTO_HEAL_TEXT_LIMIT + 1, `真实写入口落库后超长错误原文同样被钳制（写后末条 ${String(clampTail?.previousError?.length)} 字符、留痕内最长 ${longestStored} 字符、上限为预算＋省略号 ${keyTruth.AUTO_HEAL_TEXT_LIMIT + 1}）`)
  check(clampLog.filter(isQuotaEntry).length === afterRevert.filter(isQuotaEntry).length, `体积钳制不改变额度类留痕计数（写入前后同为 ${clampLog.filter(isQuotaEntry).length} 条，与回滚后账本一致）`)
  // 变异对照（内存、不落盘）：把同一枚条目不经唯一落点直接放回账本，再跑上面那条判据的谓词，读数必须越界——
  // 证明该针钉的是钳制本身，而不是「留痕里有一条长字符串」这种恒真/恒红的形状。
  const unclampedLedger = [...clampLog.slice(0, -1), { ...clampTail, previousError: longError }]
  const unclampedLongest = Math.max(0, ...unclampedLedger.map((entry: any) => (typeof entry?.previousError === 'string' ? entry.previousError.length : 0)))
  check(unclampedLongest > keyTruth.AUTO_HEAL_TEXT_LIMIT + 1 && longestStored <= keyTruth.AUTO_HEAL_TEXT_LIMIT + 1, `负例：同一账本不经唯一落点即越界（未钳制最长 ${unclampedLongest} 字符 > 上限 ${keyTruth.AUTO_HEAL_TEXT_LIMIT + 1}，落库实测最长 ${longestStored} 字符）`)
  // 交回用的量具读数（非断言，不进 passed/failed 计数）：窗口不变量由硬变软后，实际分布要能被读出来。
  // 只吃本分节自带的夹具与真实写入口留下的账本，无供应商请求、无真实库数据。
  const ledgerReads: [string, any[]][] = [
    [
      '新序列：一次重投后收口',
      [
        { at: base + 60_000, actor: 'auto_heal', decision: 'retry', reason: 'provider_rejected', detail: '', attempt: 1 },
        { at: base + 60_001, actor: 'auto_heal', decision: 'stop', reason: 'retry_exhausted', detail: '', attempt: 1 },
      ],
    ],
    [
      '新序列：派发被回滚',
      [
        { at: base + 60_010, actor: 'auto_heal', decision: 'retry', reason: 'provider_rejected', detail: '', attempt: 1 },
        { at: base + 60_011, actor: 'auto_heal', decision: 'stop', reason: 'retry_blocked', detail: '', attempt: 1 },
      ],
    ],
    ['证据撑破窗口', heavy],
    ['回滚痕加展示类尾巴', heavyBlocked],
  ]
  for (const [name, list] of ledgerReads) {
    const kept = keyTruth.trimAutoHealLog(list)
    const quota = kept.filter((entry: any) => keyTruth.usesAutoHealReentryQuota(entry)).length
    console.log(`LEDGER  ${name}: 写入 ${list.length} 条 → 留痕 ${kept.length} 条（额度类 ${quota} 条，窗口预算 ${keyTruth.AUTO_HEAL_LOG_WINDOW}）`)
  }
  const storedQuota = clampLog.filter((entry: any) => keyTruth.usesAutoHealReentryQuota(entry)).length
  console.log(`LEDGER  真实写入口累计: 留痕 ${clampLog.length} 条（额度类 ${storedQuota} 条），最长错误原文 ${longestStored} 字符`)
  check(state.externalFetchAttempts === 0, '留痕窗口支路零外部网络请求')
}

/**
 * 回滚痕占用再入额度（真实入口）：再入执行器抛错时，产品自己的 catch 会调用回滚，把尾部那枚
 * dispatch 换成 stop/retry_blocked——派发登记被抹掉，本次再入唯一的痕迹只剩停止痕。
 * 额度侧必须仍认这枚停止痕，否则同一 run 再次落败时会被当成从未再入而重新放行一次付费再入
 * （自主循环按步付费）；尾部侧则必须不认它，否则运行转完成时会把回滚痕收口成「重投成功」。
 * 再入通道换成抛错的计数桩：既复现真实回滚路径，又保证零付费调用。
 */
export async function probeLedgerRevertQuota(): Promise<void> {
  if (!autoheal?.handleAutoHealSettled) {
    check(false, '自愈模块缺失：无法验证回滚痕占用再入额度')
    return
  }
  state.externalFetchAttempts = 0
  resetAgentLoopStub()
  const pid = await mkProject('探针自愈-回滚痕占用再入额度')
  const runId = await createRejectedAgentLoopRun(pid, '再入执行器抛错后不得再放行付费再入')
  await enableAutoHeal(pid)
  const quotaCount = (list: any[]): number => list.filter((entry) => keyTruth.usesAutoHealReentryQuota(entry)).length

  const firstRoundCalls = state.agentLoopCalls
  check(firstRoundCalls === 1, `首轮经真实入口产生一次外层模型调用（${firstRoundCalls} 次）`)

  // 再入执行器抛错 → 走产品自己的回滚
  let reentryAttempts = 0
  const throwingDeps = {
    reentryAgentLoop: async () => {
      reentryAttempts += 1
      throw new Error('探针注入：自主循环再入执行器启动失败')
    },
  }
  await autoheal.handleAutoHealSettled(runId, throwingDeps)
  await sleep(150)
  const afterRevert = await autoHealLog(runId)
  const revertTail = afterRevert[afterRevert.length - 1]
  const rowAfterRevert = await readRunRow(runId)
  check(reentryAttempts === 1 && revertTail?.decision === 'stop' && revertTail?.reason === 'retry_blocked', `再入执行器抛错后由产品回滚写下停止留痕（再入尝试 ${reentryAttempts} 次，末条 ${String(revertTail?.decision)}/${String(revertTail?.reason)}）`)
  check(rowAfterRevert?.status === 'failed' && /自愈再入失败/.test(String(rowAfterRevert?.error ?? '')), `回滚把运行放回失败终态并写明原因（状态 ${String(rowAfterRevert?.status)}／错误 ${String(rowAfterRevert?.error ?? '').slice(0, 24)}）`)
  check(quotaCount(afterRevert) >= 1 && afterRevert.filter((entry) => entry?.decision === 'dispatch').length === 0, `派发登记被抹掉后额度侧仍计已用一次（额度类留痕 ${quotaCount(afterRevert)} 条，悬空派发痕 ${afterRevert.filter((entry) => entry?.decision === 'dispatch').length} 枚）`)
  const revertEvents = await waitAutohealEvent(runId, (e) => e.decision === 'stop')
  check(autohealSignatures(revertEvents) === 'dispatch/provider_rejected,stop/retry_blocked', `回滚链路广播派发后紧接收口停止、不出现 retry（实际 ${autohealSignatures(revertEvents) || '无'}）`)

  // 同一 run 换一个带 HTTP 拒绝码的新失败面复判：不得再放行付费再入
  const failedAt2 = Date.now() + 90_000
  await db
    .update(schema.pipelineRuns)
    .set({
      status: 'failed',
      error: '模型请求失败（HTTP 500）：probe injected rejection after rollback',
      completedAt: failedAt2,
      updatedAt: failedAt2,
    })
    .where(eq(schema.pipelineRuns.id, runId))
  let secondRoundReentries = 0
  const countingDeps = {
    reentryAgentLoop: async () => {
      secondRoundReentries += 1
    },
  }
  const callsBeforeSecond = state.agentLoopCalls
  await autoheal.handleAutoHealSettled(runId, countingDeps)
  await sleep(150)
  const afterSecond = await autoHealLog(runId)
  const rowAfterSecond = await readRunRow(runId)
  check(secondRoundReentries === 0 && reentryAttempts === 1, `回滚过的 run 再次落败不再发起第二次付费再入（本轮再入 ${secondRoundReentries} 次，累计再入尝试 ${reentryAttempts} 次）`)
  check(state.agentLoopCalls === callsBeforeSecond && quotaCount(afterSecond) === quotaCount(afterRevert), `复判零新增模型调用且不追加额度类留痕（模型调用 ${callsBeforeSecond} → ${state.agentLoopCalls} 次，额度类留痕 ${quotaCount(afterRevert)} → ${quotaCount(afterSecond)} 条）`)
  check(rowAfterSecond?.status === 'failed', `复判后仍保持失败终态（实际 ${String(rowAfterSecond?.status)}）`)

  // 回滚痕不得被读成「重投成功」：运行转完成后只按正常交付留痕，不得出现 result/retry_succeeded
  const doneAt = failedAt2 + 60_000
  await db.update(schema.pipelineRuns).set({ status: 'completed', error: null, completedAt: doneAt, updatedAt: doneAt }).where(eq(schema.pipelineRuns.id, runId))
  await autoheal.handleAutoHealSettled(runId, countingDeps)
  await sleep(150)
  const afterDone = await autoHealLog(runId)
  const doneTail = afterDone[afterDone.length - 1]
  check(afterDone.filter((entry) => entry?.decision === 'result' || entry?.reason === 'retry_succeeded').length === 0, `回滚后的运行转完成不得写下重投成功收口痕（result 痕 ${afterDone.filter((entry) => entry?.decision === 'result').length} 枚／retry_succeeded ${afterDone.filter((entry) => entry?.reason === 'retry_succeeded').length} 枚）`)
  check(doneTail?.decision === 'skip' && doneTail?.reason === 'delivered', `运行转完成按正常交付留痕（末条 ${String(doneTail?.decision)}/${String(doneTail?.reason)}）`)
  check(quotaCount(afterDone) === quotaCount(afterSecond), `完成态收口不改写额度类留痕（${quotaCount(afterSecond)} → ${quotaCount(afterDone)} 条）`)
  check(state.externalFetchAttempts === 0, '回滚额度支路零外部网络请求')
}

/** 反向静态哨兵：不得再存在对自主循环类型无条件早退的分支 */
export async function probeAgentLoopStatic(): Promise<void> {
  const source = readFileSync(join(SRC, 'services', 'run-autoheal.ts'), 'utf8')
  const earlyReturn = /if\s*\(\s*run\.templateKey\s*===\s*AGENT_LOOP_KIND\s*\)\s*return\s+null/.test(source)
  check(!earlyReturn, '不再存在对 AGENT_LOOP_KIND 的无条件早退')
  check(/function\s+classifyAgentLoopRun\s*\(/.test(source), '自主循环按终态分派的判据仍在位')
  check(source.includes('reentryAgentLoop'), '自愈执行器按 run 类型分派到自主循环再入')
}
