import type { Checker } from '../../probe-lib'
import { PROMPT_TEXT, db, assets, pipelineSteps, projects, eq, saveBudget, resetStub, outerRequests, nonChatRequests, seedEndpoints, mkProject, tool, postLoop, resetBudgets, bannerHasUsed, stub } from './harness'

export async function runBudget(checker: Checker): Promise<void> {
  const check = checker.check
  await seedEndpoints()
  await resetBudgets()
  resetStub()
  const projectId = await mkProject('probe-agent-loop-budget')
  await saveBudget({ projects: { [String(projectId)]: { total: 0.05 } } })
  stub.innerUsage = { prompt_tokens: 100000, completion_tokens: 10000, total_tokens: 110000 }
  stub.outerHandler = () => ({ tool_calls: [tool('generate_text', { prompt: PROMPT_TEXT, idempotency_key: 'b-text' }, 'b1'), tool('cost_snapshot', {}, 'b2')] })
  const res = await postLoop({ projectId, goal: '在做动作时越过项目总预算' })
  const run = res.json.run as Record<string, unknown>
  const summary = res.json.summary as Record<string, unknown>
  const runId = Number(run.id)
  check(res.status === 201 && summary.termination === 'budget_blocked' && run.status === 'failed', '预算越线触发 budget_blocked 硬终止')
  const block = summary.budget_block as { code: string; message: string; where: string } | null
  check(block?.code === 'budget_total_exceeded', '预算阻断复用 budgets 真源的越线码')
  check(block?.where === 'tool:cost_snapshot', '预算阻断定位到越线后的下一笔工具调用')
  check(String(summary.error).includes('预算阻断（工具「cost_snapshot」执行前）') && String(summary.error).includes('项目总预算 0.05 元'), '终止说明写明被阻断的工具与具体越线金额')
  check(String(summary.error).includes('已用 0.28 元'), '阻断文案携带实际已用金额（生文用量已入账 0.28 元）')
  check(outerRequests().length === 1 && stub.innerChatCalls.length === 1 && nonChatRequests().length === 0, '预算阻断后不再发起新的模型或媒体请求')
  const stepRows = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, runId))
  check(stepRows.length === 1 && stepRows[0]!.status === 'succeeded' && stepRows[0]!.stepKey === 'generate_text:b-text', '越线前已完成的动作保留成功步骤，越线后工具不落步骤')
  const runAssets = await db.select().from(assets).where(eq(assets.runId, runId))
  check(runAssets.length === 1 && runAssets[0]!.kind === 'text', '预算阻断不产生越线工具的任何资产')
  const events = summary.tool_events as Array<Record<string, unknown>>
  check(events.length === 1 && events[0]!.tool === 'generate_text', '工具事件只记录已执行的那一笔')

  // 模型请求前阻断：上一轮用量把余额耗尽后，下一轮不再请求模型
  resetStub()
  const pid2 = await mkProject('probe-agent-loop-budget-model')
  await saveBudget({ projects: { [String(projectId)]: { total: 0.05 }, [String(pid2)]: { total: 0.001 } } })
  let calls2 = 0
  stub.outerHandler = () => {
    calls2 += 1
    return { content: '未按交付格式回复', usage: { prompt_tokens: 100000, completion_tokens: 0, total_tokens: 100000 } }
  }
  const res2 = await postLoop({ projectId: pid2, goal: '模型用量越线后不得再次请求模型' })
  const summary2 = res2.json.summary as Record<string, unknown>
  const block2 = summary2.budget_block as { code: string; message: string; where: string } | null
  check(summary2.termination === 'budget_blocked' && block2?.where === 'model_request' && block2?.code === 'budget_total_exceeded', '模型请求前预算闸同样硬终止并写明越线码')
  check(String(summary2.error).includes('预算阻断（模型请求前）') && bannerHasUsed(summary2.error), '模型请求前阻断说明写入预算越线与已用金额')
  check(calls2 === 1 && outerRequests().length === 1, '模型请求前阻断后不再发起新请求')
  await resetBudgets()
}
