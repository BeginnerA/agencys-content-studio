import type { Checker } from '../../probe-lib'
import { PROMPT_TEXT, db, assets, pipelineSteps, usageRecords, eq, writeTextAsset, resetStub, outerRequests, seedEndpoints, mkProject, tool, toolResults, lastResult, assetIdsOf, postLoop, resetBudgets, stub } from './harness'
import type { ChatMessage } from './harness'

export async function runFeedback(checker: Checker): Promise<void> {
  const check = checker.check
  await seedEndpoints()
  await resetBudgets()
  resetStub()
  const projectId = await mkProject('probe-agent-loop-feedback')
  const strayId = (await writeTextAsset(projectId, { name: 'stray.md', content: '项目内未被本 run 工具返回过的文本', purpose: 'text', params: {}, tags: [] })).id

  let outerCalls = 0
  stub.outerHandler = (messages) => {
    outerCalls += 1
    if (outerCalls === 1) {
      return {
        tool_calls: [tool('read_text_asset', { asset_id: 999999 }, 'f1'), tool('generate_text', { prompt: PROMPT_TEXT, idempotency_key: 'same-key' }, 'f2'), tool('generate_text', { prompt: PROMPT_TEXT, idempotency_key: 'same-key' }, 'f3')],
      }
    }
    if (outerCalls === 2) return { content: JSON.stringify({ delivery: { asset_ids: [strayId], summary: '误交项目内他人资产' } }) }
    if (outerCalls === 3) {
      const textId = assetIdsOf(lastResult(messages, 'generate_text'))[0]
      return { content: JSON.stringify({ delivery: { asset_ids: [textId], summary: '按工具真实返回重交' } }) }
    }
    throw new Error(`失败回灌脚本超出预期轮次：${outerCalls}`)
  }
  const res = await postLoop({ projectId, goal: '先失败再自愈，并验证幂等键不二次计费' })
  check(res.status === 201, '失败回灌场景 HTTP 201')
  const run = res.json.run as Record<string, unknown>
  const summary = res.json.summary as Record<string, unknown>
  const runId = Number(run.id)
  check(summary.termination === 'delivered' && run.status === 'completed', '交付校验反馈后按工具真实返回资产重新交付成功')
  const outer = outerRequests()
  check(outer.length === 3, `外层模型共 3 次请求（实际 ${outer.length}）`)
  const secondMessages = (outer[1]!.body.messages ?? []) as ChatMessage[]
  const secondResults = toolResults(secondMessages)
  const failedRead = secondResults.find((r) => r.name === 'read_text_asset')!
  check(failedRead?.result.ok === false && (failedRead.result.error as { code?: string })?.code === 'asset_not_found', '失败工具的 code 与中文原因回灌进下一轮 messages')
  check(String((failedRead.result.error as { message?: string })?.message).includes('不存在'), '失败回灌文案为中文原因')
  const genResults = secondResults.filter((r) => r.name === 'generate_text')
  check(genResults.length === 2 && genResults[0]!.result.ok === true && genResults[1]!.result.ok === true, '同响应内两次同幂等键调用均得到成功返回')
  const firstIds = assetIdsOf(genResults[0]!.result)
  const replayIds = assetIdsOf(genResults[1]!.result)
  check(genResults[1]!.result.idempotent_replay === true && JSON.stringify(firstIds) === JSON.stringify(replayIds), '重复幂等键复放同一 asset_ids 并标记 idempotent_replay')
  check(stub.innerChatCalls.length === 1, '重复幂等键未触发第二次内层模型调用')
  const thirdMessages = (outer[2]!.body.messages ?? []) as ChatMessage[]
  const feedbackTexts = thirdMessages.filter((m) => m.role === 'user').map((m) => String(m.content ?? ''))
  check(
    feedbackTexts.some((t) => t.includes('交付校验失败') && t.includes(String(strayId)) && t.includes('不是本轮工具真实返回过')),
    '未由工具返回的交付编号被拒并回灌中文校验原因',
  )
  const delivered = (summary.delivery as { asset_ids: number[] } | null)?.asset_ids ?? []
  check(JSON.stringify(delivered) === JSON.stringify(firstIds), '最终交付引用的是工具真实返回的文本资产编号')
  const stepRows = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, runId))
  check(stepRows.length === 1 && stepRows[0]!.attempts === 1 && stepRows[0]!.status === 'succeeded', '重复调用只保留一条动作步骤且仅尝试一次')
  const runAssets = await db.select().from(assets).where(eq(assets.runId, runId))
  check(runAssets.length === 1 && runAssets[0]!.id === firstIds[0], '重复调用只产出一份资产')
  const usageRows = await db.select().from(usageRecords).where(eq(usageRecords.runId, runId))
  const totalQty = usageRows.reduce((s, u) => s + u.quantity, 0)
  check(usageRows.length === 2 && totalQty === 150, '重复幂等键未二次计费（用量恰为单次 150 token）')
  check((summary.steps as number) === 4, '失败调用、两次动作与一次回灌校验各计一步（共 4 步）')
}
