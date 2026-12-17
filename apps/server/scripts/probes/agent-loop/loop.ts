import type { Checker } from '../../probe-lib'
import { db, assets, pipelineRuns, projects, settings, eq, handleAutoHealSettled, AUTO_HEAL_LOG_KEY, resetStub, outerRequests, seedEndpoints, mkProject, seedSourceAudio, tool, lastResult, parseText, postLoop, resetBudgets, stub } from './harness'
import type { ChatMessage } from './harness'

export async function runLoop(checker: Checker): Promise<void> {
  const check = checker.check
  await seedEndpoints()
  await resetBudgets()
  resetStub()
  // 步数上限：只在一步动作后继续顶层检查即终止
  const pidMax = await mkProject('probe-agent-loop-maxsteps')
  stub.outerHandler = () => ({ tool_calls: [tool('list_project_assets', {}, 'm1')] })
  const maxRes = await postLoop({ projectId: pidMax, goal: '一步就用完步数上限', maxSteps: 1 })
  const maxRun = maxRes.json.run as Record<string, unknown>
  const maxSummary = maxRes.json.summary as Record<string, unknown>
  check(maxSummary.termination === 'max_steps' && maxRun.status === 'failed', '达到步数上限触发 max_steps 硬终止')
  check(String(maxSummary.error).includes('步数上限 1') && maxSummary.steps === 1, '步数上限终止说明包含上限值与已执行步数')
  check(outerRequests().length === 1, '步数耗尽后不再调用模型')

  // 无效交付格式与未返回资产回灌：模型按中文反馈逐轮修正
  resetStub()
  const pidFmt = await mkProject('probe-agent-loop-delivery-feedback')
  const sourceFmt = await seedSourceAudio(pidFmt)
  let calls = 0
  stub.outerHandler = (messages) => {
    calls += 1
    if (calls === 1) return { tool_calls: [tool('list_project_assets', {}, 'd1')] }
    if (calls === 2) return { content: '好的，我已完成' }
    if (calls === 3) return { content: JSON.stringify({ delivery: { asset_ids: [999999], summary: '编造编号' } }) }
    const listed = lastResult(messages, 'list_project_assets') as { assets?: Array<{ id: number }> } | undefined
    const id = listed?.assets?.find((a) => a.id === sourceFmt)?.id ?? sourceFmt
    return { content: JSON.stringify({ delivery: { asset_ids: [id], summary: '按清单工具真实返回的编号交付' } }) }
  }
  const fmtRes = await postLoop({ projectId: pidFmt, goal: '先交无效格式再逐步修正' })
  const fmtSummary = fmtRes.json.summary as Record<string, unknown>
  check(fmtSummary.termination === 'delivered' && calls === 4, '格式无效与未知编号两类反馈各回灌一次后交付成功')
  const fmtOuter = outerRequests()
  const afterInvalidMsgs = (fmtOuter[2]!.body.messages ?? []) as ChatMessage[]
  check(
    afterInvalidMsgs.some((m) => m.role === 'user' && String(m.content).includes('交付格式无效')),
    '无效交付格式以中文反馈回灌模型',
  )
  const afterUnknownMsgs = (fmtOuter[3]!.body.messages ?? []) as ChatMessage[]
  check(
    afterUnknownMsgs.some((m) => m.role === 'user' && String(m.content).includes('交付校验失败') && String(m.content).includes('999999')),
    '编造/未知资产编号以中文校验失败回灌模型',
  )
  const fmtDelivered = (fmtSummary.delivery as { asset_ids: number[] } | null)?.asset_ids ?? []
  check(fmtDelivered.length === 1 && fmtDelivered[0] === sourceFmt, '修正后交付的是清单工具返回过的资产编号')

  // 固定规则表接管自主循环终态：命中步数上限只留可见中文跳过原因，不入环、不派生重跑
  const runId = Number(maxRun.id)
  await db
    .update(projects)
    .set({ settings: JSON.stringify({ audio: { voice: 'alloy' }, _auto_heal: true }), updatedAt: Date.now() })
    .where(eq(projects.id, pidMax))
  const before = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId)))[0]!
  const beforeRuns = await db.select({ id: pipelineRuns.id }).from(pipelineRuns).where(eq(pipelineRuns.projectId, pidMax))
  const outerBefore = outerRequests().length
  await handleAutoHealSettled(runId)
  const after = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId)))[0]!
  const afterRuns = await db.select({ id: pipelineRuns.id }).from(pipelineRuns).where(eq(pipelineRuns.projectId, pidMax))
  const afterInput = parseText(after.input)
  const entries = Array.isArray(afterInput[AUTO_HEAL_LOG_KEY]) ? (afterInput[AUTO_HEAL_LOG_KEY] as Array<Record<string, unknown>>) : []
  const lastEntry = entries[entries.length - 1]
  check(lastEntry?.decision === 'skip' && lastEntry?.reason === 'max_steps' && String(lastEntry?.detail ?? '').includes('步数上限') && String(lastEntry?.detail ?? '').includes('不自动重试'), `步数上限失败留可见中文跳过原因（${String(lastEntry?.decision ?? '无')}/${String(lastEntry?.reason ?? '无')}）`)
  check(afterRuns.length === beforeRuns.length && after.status === 'failed' && outerRequests().length === outerBefore, '步数上限失败不入自愈环、不派生重跑且零新增模型调用')
  check(entries.every((entry) => entry.decision !== 'retry' && entry.decision !== 'dispatch') && before.input !== after.input, '步数上限失败仅追加跳过留痕，不登记重投')

  // HTTP 入口参数校验
  const badProject = await postLoop({ projectId: 0, goal: 'x' })
  check(badProject.status === 400 && (badProject.json.error as { code?: string })?.code === 'bad_project', '非法 projectId → 400 bad_project')
  const badGoal = await postLoop({ projectId: pidMax, goal: '   ' })
  check(badGoal.status === 400 && (badGoal.json.error as { code?: string })?.code === 'bad_goal', '空目标描述 → 400 bad_goal')
  const badSteps = await postLoop({ projectId: pidMax, goal: 'x', maxSteps: 99 })
  check(badSteps.status === 400 && (badSteps.json.error as { code?: string })?.code === 'bad_max_steps', '越界 maxSteps → 400 bad_max_steps')
  const missingProject = await postLoop({ projectId: 999999, goal: 'x' })
  check(missingProject.status === 404 && (missingProject.json.error as { code?: string })?.code === 'bad_project', '不存在的项目 → 404 bad_project')
}
