import type { Checker } from '../../probe-lib'
import { OFFLINE, OUTER_TEXT, PROMPT_TEXT, VOICE_TEXT, db, assets, pipelineRuns, pipelineSteps, asc, eq, writeTextAsset, isBgmBindingRow, bindBgmSlotFromAsset, usageSummary, resetStub, outerRequests, nonChatRequests, seedEndpoints, mkProject, seedSourceAudio, tool, toolResults, lastResult, assetIdsOf, parseText, postLoop, resetBudgets, makeManualRun, manualStep, projectionOf, stub } from './harness'
import type { ChatMessage } from './harness'

export async function runE2e(checker: Checker): Promise<void> {
  const check = checker.check
  await seedEndpoints()
  await resetBudgets()
  resetStub()
  const projectId = await mkProject('probe-agent-loop-e2e')
  const sourceId = await seedSourceAudio(projectId)
  const callerId = 'probe-caller-e2e'

  stub.outerHandler = (messages) => {
    const done = messages.filter((m) => m.role === 'tool').length
    if (done === 0) return { tool_calls: [tool('list_project_assets', {}, 'c1')] }
    if (done === 1) {
      const listed = lastResult(messages, 'list_project_assets') as { assets?: Array<Record<string, unknown>> } | undefined
      const source = listed?.assets?.find((a) => a.kind === 'audio' && a.purpose === 'source' && a.is_bgm_binding_row === false)
      if (!source) throw new Error('模型未从资产清单看到原始音频（非绑定行）')
      return { tool_calls: [tool('generate_text', { prompt: PROMPT_TEXT, output_format: 'markdown', idempotency_key: 'e2e-text' }, 'c2')] }
    }
    if (done === 2) {
      const textId = assetIdsOf(lastResult(messages, 'generate_text'))[0]
      return { tool_calls: [tool('read_text_asset', { asset_id: textId }, 'c3')] }
    }
    if (done === 3) return { tool_calls: [tool('generate_audio', { lines: [{ id: 'l1', text: VOICE_TEXT }], idempotency_key: 'e2e-audio' }, 'c4')] }
    if (done === 4) return { tool_calls: [tool('generate_image', { shots: [{ id: 's1', image_prompt: '窗边的一只猫' }], idempotency_key: 'e2e-image' }, 'c5')] }
    if (done === 5) {
      const listed = lastResult(messages, 'list_project_assets') as { assets?: Array<{ id: number }> } | undefined
      const audioId = listed?.assets?.find((a) => a.id === sourceId)?.id ?? sourceId
      return { tool_calls: [tool('bind_bgm', { source_asset_id: audioId, idempotency_key: 'e2e-bgm' }, 'c6')] }
    }
    if (done === 6) {
      const voiceId = assetIdsOf(lastResult(messages, 'generate_audio'))[0]
      const imageId = assetIdsOf(lastResult(messages, 'generate_image'))[0]
      return { tool_calls: [tool('compose', { images: [imageId], voices: [voiceId], resolution: '640x480', duration_per_shot: 2, idempotency_key: 'e2e-compose' }, 'c7')] }
    }
    if (done === 7) return { tool_calls: [tool('cost_snapshot', {}, 'c8')] }
    if (done === 8) {
      const videoId = assetIdsOf(lastResult(messages, 'compose'))[0]
      return { content: JSON.stringify({ delivery: { asset_ids: [videoId], summary: '已完成口播、配音与合成' } }) }
    }
    throw new Error(`端到端脚本超出预期工具步数：${done}`)
  }

  const res = await postLoop({ projectId, goal: '用项目里的原始音频配一段口播并合成成片' }, callerId)
  check(res.status === 201, 'HTTP 入口返回 201（一句目标描述，无模板）')
  const run = res.json.run as Record<string, unknown>
  const summary = res.json.summary as Record<string, unknown>
  const runId = Number(run.id)
  check(summary.termination === 'delivered' && run.status === 'completed' && run.error === null, '模型显式交付终态产物 → termination=delivered 且 run completed')
  const input = run.input as Record<string, unknown>
  check(input._caller === callerId, '入口 X-Caller-Id 落入 run.input._caller 归属戳')
  check(run.templateKey === 'agent-loop' && run.chainKind === 'route', '自主循环 run 使用独立模板键与 route 链种')

  const outer = outerRequests()
  check(outer.length === 9, `外层模型调用次数与脚本轮次一致（实际 ${outer.length}）`)
  const finalMessages = (outer[outer.length - 1]!.body.messages ?? []) as ChatMessage[]
  const results = toolResults(finalMessages)
  check(
    results.every((r) => r.result.ok === true),
    '端到端所有工具调用均返回 ok=true',
  )
  const listRes = results.find((r) => r.name === 'list_project_assets')!.result
  const listedAssets = (listRes.assets ?? []) as Array<Record<string, unknown>>
  const sourceRow = listedAssets.find((a) => a.id === sourceId)!
  check(sourceRow.purpose === 'source' && sourceRow.is_bgm_binding_row === false, '资产清单把原始音频标为非绑定行（is_bgm_binding_row=false）')
  const textRes = results.find((r) => r.name === 'generate_text')!.result
  const readRes = results.find((r) => r.name === 'read_text_asset')!.result
  check(readRes.ok === true && readRes.content === OUTER_TEXT, 'read_text_asset 读回刚生成的文本全文')
  const audioRes = results.find((r) => r.name === 'generate_audio')!.result
  const imageRes = results.find((r) => r.name === 'generate_image')!.result
  const bindRes = results.find((r) => r.name === 'bind_bgm')!.result
  const composeRes = results.find((r) => r.name === 'compose')!.result
  const costRes = results.find((r) => r.name === 'cost_snapshot')!.result
  const textId = assetIdsOf(textRes)[0] ?? 0
  const audioId = assetIdsOf(audioRes)[0] ?? 0
  const imageId = assetIdsOf(imageRes)[0] ?? 0
  const videoId = assetIdsOf(composeRes)[0] ?? 0
  check(textId > 0 && audioId > 0 && imageId > 0 && videoId > 0, '生文 → 配音 → 生图 → 合成 全链各自产出资产编号')
  const delivery = summary.delivery as { asset_ids: number[]; summary: string } | null
  check(delivery?.asset_ids?.[0] === videoId && String(delivery?.summary).includes('合成'), '交付引用的是合成产出的成片资产编号')
  check(stub.innerChatCalls.length === 1 && stub.imageCalls === 1 && stub.speechCalls === 1, '零付费桩：内层生文/生图/配音各恰好一次')
  check(
    nonChatRequests().every((r) => r.url.startsWith(OFFLINE)),
    '所有出网请求均在离线白名单前缀内',
  )

  const videoRow = (await db.select().from(assets).where(eq(assets.id, videoId)))[0]!
  check(videoRow.kind === 'video' && videoRow.purpose === 'final_video' && videoRow.runId === runId && videoRow.projectId === projectId, '成片资产归属本 run 与本项目')
  check(videoRow.stepId !== null, '成片资产绑定到对应合成步骤')
  const bindingRow = (
    await db
      .select()
      .from(assets)
      .where(eq(assets.id, assetIdsOf(bindRes)[0] ?? 0))
  )[0]!
  check(bindingRow.purpose === 'bgm' && bindingRow.runId === runId && isBgmBindingRow(bindingRow), 'BGM 绑定行写入 run 且身份按 source_asset_id 回指成立')
  const bindingParams = parseText(bindingRow.params ?? '{}')
  check(Number(bindingParams.source_asset_id) === sourceId, 'BGM 绑定行 params.source_asset_id 指回原始音频')

  const snapshotRunUsage = (costRes.run_usage as { totals?: { cost: number; quantity: number; unpriced: number } } | undefined)?.totals
  const snapshotProjectUsage = (costRes.project_usage as { totals?: { cost: number; quantity: number; unpriced: number } } | undefined)?.totals
  check(costRes.ok === true && Array.isArray(costRes.remaining_unpriced) && (costRes.remaining_unpriced as unknown[]).length === 0, '成本快照返回且非轻松创作链剩余未计价为空')
  check(String(costRes.remaining_unpriced_note ?? '').includes('非轻松创作'), '成本快照说明非轻松创作链无冻结配方')
  const summaryTotals = await usageSummary({ projectId, runId, groupBy: 'kind' })
  check(Math.abs((snapshotRunUsage?.cost ?? -1) - summaryTotals.totals.cost) < 1e-9, '成本快照 run_usage 与用量真源汇总一致')
  check(snapshotProjectUsage !== undefined && snapshotProjectUsage.cost >= summaryTotals.totals.cost, '成本快照 project_usage 包含本 run 用量')
  check(summaryTotals.totals.unpriced === 0 && snapshotRunUsage?.unpriced === 0, '全部计价项已计价（unpriced=0）')

  // 手工参照 run：同夹具同参数，动作全走既有动作真源
  const manualPid = await mkProject('probe-agent-loop-manual')
  const manualSourceId = await seedSourceAudio(manualPid)
  const manualRun = await makeManualRun(manualPid, callerId)
  const manualRunRow = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, manualRun.id)))[0]!
  const manualText = await manualStep(manualRunRow, manualPid, 1, 'ai_text', 'manual_text', {}, { prompt_inline: PROMPT_TEXT, output_format: 'markdown' })
  const manualShots = await writeTextAsset(manualPid, { name: 'manual-shots.json', content: JSON.stringify({ shots: [{ id: 's1', image_prompt: '窗边的一只猫' }] }), purpose: 'agent_shots', runId: manualRun.id, params: { source: 'agent-loop' }, tags: ['agent-loop'] })
  const manualImage = await manualStep(manualRunRow, manualPid, 2, 'ai_image', 'manual_image', { shots: [manualShots.id] }, {})
  const manualLines = await writeTextAsset(manualPid, { name: 'manual-lines.json', content: JSON.stringify({ lines: [{ id: 'l1', text: VOICE_TEXT }] }), purpose: 'agent_lines', runId: manualRun.id, params: { source: 'agent-loop' }, tags: ['agent-loop'] })
  const manualAudio = await manualStep(manualRunRow, manualPid, 3, 'tts', 'manual_audio', { lines: [manualLines.id] }, {})
  const manualSourceRow = (await db.select().from(assets).where(eq(assets.id, manualSourceId)))[0]!
  await bindBgmSlotFromAsset(manualRun, manualSourceRow, { params: { source: 'asset', source_asset_id: manualSourceId, original_name: manualSourceRow.name } })
  const manualCompose = await manualStep(manualRunRow, manualPid, 4, 'ffmpeg_merge', 'manual_compose', { images: [manualImage.assetIds[0]!], voices: [manualAudio.assetIds[0]!] }, { resolution: '640x480', duration_per_shot: 2 })
  check(manualText.assetIds.length === 1 && manualCompose.assetIds.length === 1, '手工参照路径四步动作全部跑通')

  const agentProj = await projectionOf(runId, projectId, sourceId)
  const manualProj = await projectionOf(manualRun.id, manualPid, manualSourceId)
  check(JSON.stringify(agentProj.assets) === JSON.stringify(manualProj.assets), '产物归属投影（kind/purpose/step 绑定/绑定行回指）与手工路径逐位一致')
  check(JSON.stringify(agentProj.tasks) === JSON.stringify(manualProj.tasks), 'gen_tasks 登记投影与手工路径逐位一致')
  check(JSON.stringify(agentProj.usage) === JSON.stringify(manualProj.usage), '用量台账投影（kind/unit/quantity/cost/provider/model）与手工路径逐位一致')
  check(Math.abs(agentProj.actionCost - manualProj.actionCost) < 1e-9 && agentProj.actionCost > 0, '动作级预算台账总成本与手工路径逐位一致且大于零')
  const manualInput = parseText(manualRunRow.input)
  check(input._caller === manualInput._caller, '运行归属戳 _caller 与手工路径一致')

  const stepRows = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, runId)).orderBy(asc(pipelineSteps.seq))
  check(stepRows.length === 5 && stepRows.every((s) => s.status === 'succeeded'), '自主循环动作各落一条 succeeded 步骤（生文/配音/生图/绑定/合成）')
  const events = summary.tool_events as Array<Record<string, unknown>>
  check(events.length === 8 && events.every((e) => e.ok === true), '工具事件与真实执行逐一记账')
}
