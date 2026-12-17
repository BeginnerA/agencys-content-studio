import type { Checker } from '../../probe-lib'
import { db, assets, usageRecords, asc, eq, preflightPlan, creationPlanSchema, resetStub, outerRequests, seedEndpoints, mkProject, seedSourceAudio, tool, toolResults, lastResult, postLoop, resetBudgets, stub } from './harness'
import type { ChatMessage } from './harness'

export async function runTooling(checker: Checker): Promise<void> {
  const check = checker.check
  await seedEndpoints()
  await resetBudgets()
  resetStub()
  const projectId = await mkProject('probe-agent-loop-tooling')
  const sourceId = await seedSourceAudio(projectId)
  const plan = {
    title: '工具面探针短片',
    summary: '三段讲清一件事',
    genre: 'science',
    duration: 30,
    aspectRatio: '9:16',
    language: 'zh-CN',
    mode: 'slideshow',
    style: '轻松科普',
    script: '第一段。\n第二段。\n第三段。',
    lines: [
      { id: 'l1', text: '第一段' },
      { id: 'l2', text: '第二段' },
      { id: 'l3', text: '第三段' },
    ],
    shots: [
      { id: 's1', duration: 10, image_prompt: '特写一', motion_prompt: '缓推', lines: ['l1'] },
      { id: 's2', duration: 10, image_prompt: '特写二', motion_prompt: '缓推', lines: ['l2'] },
      { id: 's3', duration: 10, image_prompt: '特写三', motion_prompt: '缓推', lines: ['l3'] },
    ],
  }
  let outerCalls = 0
  stub.outerHandler = (messages) => {
    outerCalls += 1
    if (outerCalls === 1) return { tool_calls: [tool('list_capabilities', {}, 't1'), tool('preflight', { plan }, 't2')] }
    if (outerCalls === 2) return { tool_calls: [tool('list_project_assets', {}, 't3')] }
    if (outerCalls === 3) {
      const listed = lastResult(messages, 'list_project_assets') as { assets?: Array<{ id: number }> } | undefined
      const listedSource = listed?.assets?.find((a) => a.id === sourceId)?.id ?? sourceId
      return { content: JSON.stringify({ delivery: { asset_ids: [listedSource], summary: '清单工具返回过的资产' } }) }
    }
    throw new Error(`工具面脚本超出预期轮次：${outerCalls}`)
  }
  const res = await postLoop({ projectId, goal: '核对能力、预检、资产与成本读面' })
  check(res.status === 201, '工具读面场景 HTTP 201')
  const run = res.json.run as Record<string, unknown>
  const runId = Number(run.id)
  const outer = outerRequests()
  const finalMessages = (outer[outer.length - 1]!.body.messages ?? []) as ChatMessage[]
  const results = toolResults(finalMessages)
  const caps = results.find((r) => r.name === 'list_capabilities')!.result
  const items = (caps.items ?? []) as Array<Record<string, unknown>>
  const retired = items.find((i) => i.model === 'qwen-image-max')
  check(retired?.retirement !== undefined && (retired.retirement as { status?: string }).status === 'retired' && String((retired.retirement as { notice?: string }).notice).includes('下线'), '能力矩阵透出退场型号状态与中文提示')
  const videoDeclared = items.find((i) => i.provider === 'siliconflow_video')!
  check((videoDeclared.capabilities as { kind?: string })?.kind === 'declared', '视频实例声明经能力真源判定为 declared')
  const videoGhost = items.find((i) => i.provider === 'generic_video')!
  const ghostCaps = videoGhost.capabilities as { kind?: string; message?: string }
  check(ghostCaps?.kind === 'unverified' && String(ghostCaps.message).includes('待核实'), '无能力声明视频实例判为 unverified 并给出中文说明')
  const audioItem = items.find((i) => i.service_type === 'audio')
  check(audioItem?.audio !== undefined, '音频实例透出声线解析结论')
  const imageItem = items.find((i) => i.model === 'probe-img')
  check(imageItem?.capabilities !== undefined && typeof (imageItem.capabilities as { supports_refs?: unknown }).supports_refs === 'boolean', '图像实例透出参考图能力')

  const preflightRes = results.find((r) => r.name === 'preflight')!.result
  const direct = await preflightPlan(projectId, creationPlanSchema.parse(plan))
  check(preflightRes.ok === true && JSON.stringify(preflightRes.preflight) === JSON.stringify(direct), 'preflight 工具结果与 preflightPlan 真源逐位一致')
  const listRes = results.find((r) => r.name === 'list_project_assets')!.result
  const listed = (listRes.assets ?? []) as Array<Record<string, unknown>>
  check(
    listed.some((a) => a.id === sourceId && a.is_bgm_binding_row === false),
    '资产清单标注原始音频为非绑定行',
  )

  // 外层模型 usage 记账：stepId 留空、runId 归属本 run，价格取自实例定价
  resetStub()
  const usagePid = await mkProject('probe-agent-loop-outer-usage')
  const usageSource = await seedSourceAudio(usagePid)
  let usageCalls = 0
  stub.outerHandler = (messages) => {
    usageCalls += 1
    if (usageCalls === 1) return { tool_calls: [tool('list_project_assets', {}, 'u1')], usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 } }
    const listedRes = lastResult(messages, 'list_project_assets') as { assets?: Array<{ id: number }> } | undefined
    const id = listedRes?.assets?.find((a) => a.id === usageSource)?.id ?? usageSource
    return { content: JSON.stringify({ delivery: { asset_ids: [id], summary: '外层用量已记账' } }) }
  }
  const ures = await postLoop({ projectId: usagePid, goal: '只做一次列清单并交付' })
  const urun = ures.json.run as Record<string, unknown>
  const usummary = ures.json.summary as Record<string, unknown>
  check(usummary.termination === 'delivered' && usummary.model_calls === 2, '外层用量场景两轮模型调用后交付')
  const uRows = await db
    .select()
    .from(usageRecords)
    .where(eq(usageRecords.runId, Number(urun.id)))
    .orderBy(asc(usageRecords.id))
  const tokensIn = uRows.find((r) => r.unit === 'tokens_in')
  const tokensOut = uRows.find((r) => r.unit === 'tokens_out')
  check(uRows.length === 2 && uRows.every((r) => r.kind === 'llm' && r.stepId === null && r.provider === 'deepseek_llm' && r.model === 'probe-llm'), '外层模型调用按 llm 用量记账且 stepId 为空')
  check(tokensIn?.quantity === 1000 && tokensOut?.quantity === 500 && Math.abs((tokensIn?.cost ?? 0) - 0.002) < 1e-9 && Math.abs((tokensOut?.cost ?? 0) - 0.004) < 1e-9, '外层模型用量数量与费用按实例定价精确入账')
  void runId
}
