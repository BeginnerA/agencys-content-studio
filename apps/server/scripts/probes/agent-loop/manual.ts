import type { Checker } from '../../probe-lib'
import { PROMPT_TEXT, VOICE_TEXT, db, assets, pipelineRuns, eq, writeTextAsset, bindBgmSlotFromAsset, resetStub, seedEndpoints, mkProject, seedSourceAudio, tool, lastResult, assetIdsOf, postLoop, resetBudgets, makeManualRun, manualStep, projectionOf, stub } from './harness'

export async function runManual(checker: Checker): Promise<void> {
  const check = checker.check
  await seedEndpoints()
  await resetBudgets()
  resetStub()
  const manualPid = await mkProject('probe-agent-loop-manual-ref')
  const manualSourceId = await seedSourceAudio(manualPid)
  const manualRun = await makeManualRun(manualPid, 'probe-caller-manual')
  const manualRunRow = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, manualRun.id)))[0]!
  const mText = await manualStep(manualRunRow, manualPid, 1, 'ai_text', 'manual_text', {}, { prompt_inline: PROMPT_TEXT, output_format: 'markdown' })
  const mShots = await writeTextAsset(manualPid, { name: 'manual-shots.json', content: JSON.stringify({ shots: [{ id: 's1', image_prompt: '窗边的一只猫' }] }), purpose: 'agent_shots', runId: manualRun.id, params: { source: 'agent-loop' }, tags: ['agent-loop'] })
  const mImage = await manualStep(manualRunRow, manualPid, 2, 'ai_image', 'manual_image', { shots: [mShots.id] }, {})
  const mLines = await writeTextAsset(manualPid, { name: 'manual-lines.json', content: JSON.stringify({ lines: [{ id: 'l1', text: VOICE_TEXT }] }), purpose: 'agent_lines', runId: manualRun.id, params: { source: 'agent-loop' }, tags: ['agent-loop'] })
  const mAudio = await manualStep(manualRunRow, manualPid, 3, 'tts', 'manual_audio', { lines: [mLines.id] }, {})
  const mSourceRow = (await db.select().from(assets).where(eq(assets.id, manualSourceId)))[0]!
  await bindBgmSlotFromAsset(manualRun, mSourceRow, { params: { source: 'asset', source_asset_id: manualSourceId, original_name: mSourceRow.name } })
  const mCompose = await manualStep(manualRunRow, manualPid, 4, 'ffmpeg_merge', 'manual_compose', { images: [mImage.assetIds[0]!], voices: [mAudio.assetIds[0]!] }, { resolution: '640x480', duration_per_shot: 2 })
  const manualProj = await projectionOf(manualRun.id, manualPid, manualSourceId)
  check(mText.assetIds.length === 1 && mCompose.assetIds.length === 1, '手工参照路径直接调既有动作真源跑通')
  check(manualProj.assets.length === 5 && manualProj.tasks.length === 2 && manualProj.usage.length === 4, '手工参照投影包含文本/镜头图/配音/成片/绑定行五类资产与两任务四用量行')

  // 脚本化外层按目标跑完整链路，再与手工参照逐位对照
  resetStub()
  const project2 = await mkProject('probe-agent-loop-manual-e2e')
  const source2 = await seedSourceAudio(project2)
  stub.outerHandler = (messages) => {
    const done = messages.filter((m) => m.role === 'tool').length
    if (done === 0) return { tool_calls: [tool('list_project_assets', {}, 'mc1')] }
    if (done === 1) return { tool_calls: [tool('generate_text', { prompt: PROMPT_TEXT, output_format: 'markdown', idempotency_key: 'mc-text' }, 'mc2')] }
    if (done === 2) return { tool_calls: [tool('generate_audio', { lines: [{ id: 'l1', text: VOICE_TEXT }], idempotency_key: 'mc-audio' }, 'mc3')] }
    if (done === 3) return { tool_calls: [tool('generate_image', { shots: [{ id: 's1', image_prompt: '窗边的一只猫' }], idempotency_key: 'mc-image' }, 'mc4')] }
    if (done === 4) return { tool_calls: [tool('bind_bgm', { source_asset_id: source2, idempotency_key: 'mc-bgm' }, 'mc5')] }
    if (done === 5) {
      const voiceId = assetIdsOf(lastResult(messages, 'generate_audio'))[0]
      const imageId = assetIdsOf(lastResult(messages, 'generate_image'))[0]
      return { tool_calls: [tool('compose', { images: [imageId], voices: [voiceId], resolution: '640x480', duration_per_shot: 2, idempotency_key: 'mc-compose' }, 'mc6')] }
    }
    const videoId = assetIdsOf(lastResult(messages, 'compose'))[0]
    return { content: JSON.stringify({ delivery: { asset_ids: [videoId], summary: '对照完成' } }) }
  }
  const res2 = await postLoop({ projectId: project2, goal: '同夹自动对照' }, 'probe-caller-manual')
  const summary2 = res2.json.summary as Record<string, unknown>
  check(summary2.termination === 'delivered', '对照自主 run 交付成功')
  const agentProj = await projectionOf(Number((res2.json.run as Record<string, unknown>).id), project2, source2)
  check(JSON.stringify(agentProj.assets) === JSON.stringify(manualProj.assets), '手动对照：产物归属投影逐位一致')
  check(JSON.stringify(agentProj.tasks) === JSON.stringify(manualProj.tasks), '手动对照：任务登记投影逐位一致')
  check(JSON.stringify(agentProj.usage) === JSON.stringify(manualProj.usage), '手动对照：用量台账投影逐位一致')
  check(Math.abs(agentProj.actionCost - manualProj.actionCost) < 1e-9 && agentProj.actionCost > 0, '手动对照：预算台账总成本逐位一致')
}
