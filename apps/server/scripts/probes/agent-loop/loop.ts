import type { Checker } from '../../probe-lib'
import { db, assets, genTasks, apiConfigs, pipelineRuns, pipelineSteps, projects, settings, eq, handleAutoHealSettled, AUTO_HEAL_LOG_KEY, resetStub, outerRequests, seedEndpoints, mkProject, seedSourceAudio, tool, lastResult, assetIdsOf, parseText, postLoop, resetBudgets, stub, OFFLINE, VOICE_TEXT } from './harness'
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

  // 交付文案尝试计数按工具执行真值改写：模型自述 6 次 / 真值 1 次 → 1 次；无生成事件 → 无数字固定措辞
  resetStub()
  const pidTruth = await mkProject('probe-agent-loop-attempt-truth')
  const truthSource = await seedSourceAudio(pidTruth)
  let truthCalls = 0
  stub.outerHandler = (messages) => {
    truthCalls += 1
    if (truthCalls === 1) return { tool_calls: [tool('generate_image', { shots: [] }, 'tr1')] }
    if (truthCalls === 2) return { tool_calls: [tool('list_project_assets', {}, 'tr2')] }
    if (truthCalls === 3) {
      const listed = lastResult(messages, 'list_project_assets') as { assets?: Array<{ id: number }> } | undefined
      const id = listed?.assets?.find((a) => a.id === truthSource)?.id ?? truthSource
      return { content: JSON.stringify({ delivery: { asset_ids: [id], summary: '配图失败，共 6 次尝试均未成功' } }) }
    }
    throw new Error(`计数真值脚本超出预期轮次：${truthCalls}`)
  }
  const truthRes = await postLoop({ projectId: pidTruth, goal: '核对交付文案计数真值' })
  const truthSummary = truthRes.json.summary as Record<string, unknown>
  const truthDelivery = truthSummary.delivery as { asset_ids: number[]; summary: string } | null
  const truthEvents = truthSummary.tool_events as Array<Record<string, unknown>>
  check(truthSummary.termination === 'delivered' && truthEvents.some((e) => e.tool === 'generate_image' && e.ok === false) && String(truthDelivery?.summary).includes('1 次尝试') && !String(truthDelivery?.summary).includes('6 次尝试'), '交付文案自述 6 次尝试 / 同族生成工具失败真值 1 ⇒ 改写为 1 次尝试')
  resetStub()
  const pidNoGen = await mkProject('probe-agent-loop-attempt-unknown')
  const noGenSource = await seedSourceAudio(pidNoGen)
  let noGenCalls = 0
  stub.outerHandler = (messages) => {
    noGenCalls += 1
    if (noGenCalls === 1) return { tool_calls: [tool('list_project_assets', {}, 'ng1')] }
    const listed = lastResult(messages, 'list_project_assets') as { assets?: Array<{ id: number }> } | undefined
    const id = listed?.assets?.find((a) => a.id === noGenSource)?.id ?? noGenSource
    return { content: JSON.stringify({ delivery: { asset_ids: [id], summary: '重试 6 次后交付' } }) }
  }
  const noGenRes = await postLoop({ projectId: pidNoGen, goal: '核对无生成事件时的文案' })
  const noGenDelivery = (noGenRes.json.summary as Record<string, unknown>).delivery as { summary: string } | null
  check(String(noGenDelivery?.summary).includes('重试多次') && !String(noGenDelivery?.summary).includes('6 次'), '无生成事件时真值未知：交付文案改为无数字固定措辞')

  // 失败工具事件的可归因面：未建步 / 建步后失败（带步骤编号与声线拒绝摘要）/ 执行体抛异常（归属 unknown）
  resetStub()
  const pidAttr = await mkProject('probe-agent-loop-failure-attribution')
  const attrSource = await seedSourceAudio(pidAttr)
  let attrCalls = 0
  stub.outerHandler = (messages) => {
    attrCalls += 1
    if (attrCalls === 1) {
      return {
        tool_calls: [tool('generate_audio', { lines: [] }, 'fa-empty'), tool('generate_audio', { lines: [{ id: 'l1', text: VOICE_TEXT, voice_hint: '请用男声' }], idempotency_key: 'attr-voice' }, 'fa-voice'), tool('list_project_assets', {}, 'fa-list')],
      }
    }
    if (attrCalls === 2) {
      const listed = lastResult(messages, 'list_project_assets') as { assets?: Array<{ id: number }> } | undefined
      const id = listed?.assets?.find((a) => a.id === attrSource)?.id ?? attrSource
      return { content: JSON.stringify({ delivery: { asset_ids: [id], summary: '已核对失败归因' } }) }
    }
    throw new Error(`失败归因脚本超出预期轮次：${attrCalls}`)
  }
  const attrRes = await postLoop({ projectId: pidAttr, goal: '核对工具失败归因' })
  const attrSummary = attrRes.json.summary as Record<string, unknown>
  const attrRunId = Number((attrRes.json.run as Record<string, unknown>).id)
  const attrEvents = attrSummary.tool_events as Array<Record<string, unknown>>
  const noStepEvent = attrEvents.find((e) => e.call_id === 'fa-empty')
  check(noStepEvent?.ok === false && noStepEvent.step_id === null && noStepEvent.step_attribution === 'not_created', '未建步的参数拒绝：失败事件 step_id=null 且归属标 not_created')
  const voiceEvent = attrEvents.find((e) => e.call_id === 'fa-voice')
  const attrSteps = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, attrRunId))
  const voiceStep = attrSteps.find((s) => s.stepKey === 'generate_audio:attr-voice')
  check(!!voiceStep && voiceStep.status === 'failed' && String(voiceStep.error ?? '').includes('男声'), '声线意图拒绝真实落为失败步骤（错误原因含男声拒绝说明）')
  check(voiceEvent?.ok === false && voiceEvent.step_id === voiceStep?.id && voiceEvent.step_attribution === 'created', '失败事件 step_id 等于该 run 新建步骤编号（因果成立）')
  const vr = voiceEvent?.voice_resolution as { lines?: unknown[]; fallback?: boolean; resolved_lines?: number; total_lines?: number; failed_line?: { line_id?: string; requested?: string | null; rejection_code?: string } } | undefined
  check(Array.isArray(vr?.lines) && vr?.fallback === false && vr?.resolved_lines === 0 && vr?.total_lines === 1 && vr?.failed_line?.line_id === 'l1' && vr?.failed_line?.requested === '请用男声' && vr?.failed_line?.rejection_code === 'voice_intent_unresolved', '失败事件声线摘要投影：失败句请求、拒绝码与计数可核对')
  check(stub.speechCalls === 0, '声线意图拒绝发生在合成前，零语音合成调用')
  resetStub()
  let unknownCalls = 0
  stub.outerHandler = () => {
    unknownCalls += 1
    return { tool_calls: [tool('probe_throw', {}, 'fa-unknown')] }
  }
  const { runAgentToolLoop } = await import('../../../src/services/creation-chat/agent-loop')
  const unknownCore = await runAgentToolLoop({
    projectId: pidAttr,
    messages: [{ role: 'user', content: '注入异常' }],
    endpoint: { baseUrl: OFFLINE, apiKey: 'offline-key', model: 'probe-llm' },
    maxSteps: 1,
    channel: { tools: [] },
    guardBudget: async () => null,
    executeTool: async () => {
      throw new Error('注入异常')
    },
  })
  const unknownEvent = unknownCore.tool_events[0]
  check(unknownCalls === 1 && unknownEvent?.ok === false && unknownEvent.step_id === null && unknownEvent.step_attribution === 'unknown', '执行体抛异常且无步骤元数据：step_id=null 且归属标 unknown（与未建步可区分）')

  // 跨实例声线意图：默认实例无男声候选，另一在册实例带男声目录候选 → 跨实例选型、切换端点并保持三处执行真值一致
  resetStub()
  const crossInst = await db
    .insert(apiConfigs)
    .values({
      name: 'cross-voice-instance',
      providerKey: 'openai_audio',
      serviceType: 'audio',
      apiKeyRef: 'env:PROBE_AGENT_LOOP_KEY',
      baseUrl: OFFLINE,
      model: 'FunAudioLLM/CosyVoice2-0.5B',
      extra: JSON.stringify({ voice: 'FunAudioLLM/CosyVoice2-0.5B:anna' }),
      pricing: '{"char":0.1}',
      isActive: 1,
      isDefault: 0,
      priority: 10,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
    .returning()
  const crossInstanceId = crossInst[0]!.id
  const retiredModel = 'FunAudioLLM/CosyVoice2-0.5B'
  const { MODEL_RETIREMENTS } = await import('../../../src/adapters/model-retirement')
  try {
    const pidCross = await mkProject('probe-agent-loop-cross-instance-voice')
    const crossSource = await seedSourceAudio(pidCross)
    let crossCalls = 0
    stub.outerHandler = (messages) => {
      crossCalls += 1
      if (crossCalls === 1) {
        return {
          tool_calls: [tool('generate_audio', { lines: [{ id: 'l1', text: VOICE_TEXT, voice_hint: '请用男声' }], idempotency_key: 'cross-male' }, 'cv1'), tool('list_project_assets', {}, 'cv-list')],
        }
      }
      if (crossCalls === 2) {
        const listed = lastResult(messages, 'list_project_assets') as { assets?: Array<{ id: number }> } | undefined
        const id = listed?.assets?.find((a) => a.id === crossSource)?.id ?? crossSource
        return { content: JSON.stringify({ delivery: { asset_ids: [id], summary: '已按男声跨实例合成' } }) }
      }
      throw new Error(`跨实例声线脚本超出预期轮次：${crossCalls}`)
    }
    const crossRes = await postLoop({ projectId: pidCross, goal: '核对跨实例男声声线选择' })
    const crossSummary = crossRes.json.summary as Record<string, unknown>
    const crossRunId = Number((crossRes.json.run as Record<string, unknown>).id)
    const crossEvents = crossSummary.tool_events as Array<Record<string, unknown>>
    const crossEvent = crossEvents.find((e) => e.call_id === 'cv1')
    const speechReqs = stub.requests.filter((r) => r.url.endsWith('/audio/speech'))
    const { catalogVoiceGender, executedVoiceGenderOfRun } = await import('../../../src/services/voice-effective')
    const crossVoiceAsset = (await db.select().from(assets).where(eq(assets.runId, crossRunId))).find((a) => a.kind === 'audio' && a.purpose === 'voice')
    const assetParams = parseText(crossVoiceAsset?.params ?? '{}')
    const maleToken = String(assetParams['voice'] ?? '')
    check(crossSummary.termination === 'delivered' && crossEvent?.ok === true && speechReqs.length === 1 && speechReqs[0]?.body.voice === maleToken && speechReqs[0]?.body.model === 'FunAudioLLM/CosyVoice2-0.5B', `意图男声跨实例命中另一在册实例并实际下发该声线（请求体 voice=${String(speechReqs[0]?.body.voice ?? '无')}）`)
    check(!!crossVoiceAsset && assetParams['provider'] === 'openai_audio' && assetParams['model'] === 'FunAudioLLM/CosyVoice2-0.5B' && catalogVoiceGender('openai_audio', 'FunAudioLLM/CosyVoice2-0.5B', maleToken) === 'male', '音频资产记录的 provider/model/voice 为实际命中实例且目录性别为男声')
    const crossTasks = await db.select().from(genTasks).where(eq(genTasks.runId, crossRunId))
    const crossTask = crossTasks.find((t) => t.kind === 'audio')
    const crossTaskParams = parseText(crossTask?.params ?? '{}')
    check(!!crossTask && crossTask.status === 'succeeded' && crossTask.provider === 'openai_audio' && crossTask.model === 'FunAudioLLM/CosyVoice2-0.5B' && crossTaskParams['voice'] === maleToken, 'gen_tasks 行同样记录实际命中的实例型号与声线')
    check((await executedVoiceGenderOfRun(crossRunId)) === 'male', 'executedVoiceGenderOfRun 执行真值三处一致为男声')

    // 退场型号实例不得被跨实例解析选中：即使它带男声目录候选，也必须响亮拒绝且零合成调用
    resetStub()
    MODEL_RETIREMENTS[retiredModel] = { kind: 'retired', serviceEnd: '2026-01-01', newPurchaseUntil: null }
    const pidRetiredVoice = await mkProject('probe-agent-loop-retired-voice-instance')
    const retiredSource = await seedSourceAudio(pidRetiredVoice)
    let retiredCalls = 0
    stub.outerHandler = (messages) => {
      retiredCalls += 1
      if (retiredCalls === 1) {
        return {
          tool_calls: [tool('generate_audio', { lines: [{ id: 'l1', text: VOICE_TEXT, voice_hint: '请用男声' }], idempotency_key: 'retired-male' }, 'rv1'), tool('list_project_assets', {}, 'rv-list')],
        }
      }
      if (retiredCalls === 2) {
        const listed = lastResult(messages, 'list_project_assets') as { assets?: Array<{ id: number }> } | undefined
        const id = listed?.assets?.find((a) => a.id === retiredSource)?.id ?? retiredSource
        return { content: JSON.stringify({ delivery: { asset_ids: [id], summary: '退场型号已被拒绝' } }) }
      }
      throw new Error(`退场声线脚本超出预期轮次：${retiredCalls}`)
    }
    const retiredRes = await postLoop({ projectId: pidRetiredVoice, goal: '核对退场型号不被跨实例选中' })
    const retiredSummary = retiredRes.json.summary as Record<string, unknown>
    const retiredEvents = retiredSummary.tool_events as Array<Record<string, unknown>>
    const retiredEvent = retiredEvents.find((e) => e.call_id === 'rv1')
    const retiredVr = retiredEvent?.voice_resolution as { fallback?: boolean; resolved_lines?: number; failed_line?: { rejection_code?: string } } | undefined
    const retiredErr = (retiredEvent?.error ?? {}) as { code?: string; message?: string }
    check(retiredEvent?.ok === false && retiredErr.code === 'voice_intent_unresolved' && String(retiredErr.message ?? '').includes('停') && retiredEvent?.step_attribution === 'created', '退场型号实例被跳过：跨实例解析无可用男声并响亮拒绝（错误含停服务说明且归属已建步）')
    check(retiredVr?.resolved_lines === 0 && retiredVr?.failed_line?.rejection_code === 'voice_intent_unresolved' && stub.speechCalls === 0, '退场拒绝保留声线摘要且零语音合成调用（无静默女声回落）')
  } finally {
    delete MODEL_RETIREMENTS[retiredModel]
    await db.delete(apiConfigs).where(eq(apiConfigs.id, crossInstanceId))
  }

  // 工具中间文本资产按 (runId, purpose, sha256) 复用：同内容连调仍一行，改字才新增，跨 run 不串用
  resetStub()
  const pidReuse = await mkProject('probe-agent-loop-intermediate-reuse')
  const shotsSame = [{ id: 's1', image_prompt: '同一张图' }]
  let reuseCalls = 0
  stub.outerHandler = (messages) => {
    reuseCalls += 1
    if (reuseCalls === 1) return { tool_calls: [tool('generate_image', { shots: shotsSame, idempotency_key: 'reuse-1' }, 'ru1')] }
    if (reuseCalls === 2) return { tool_calls: [tool('generate_image', { shots: shotsSame, idempotency_key: 'reuse-2' }, 'ru2')] }
    if (reuseCalls === 3) return { tool_calls: [tool('generate_image', { shots: [{ id: 's1', image_prompt: '换一张图' }], idempotency_key: 'reuse-3' }, 'ru3')] }
    if (reuseCalls === 4) {
      const ids = assetIdsOf(lastResult(messages, 'generate_image'))
      return { content: JSON.stringify({ delivery: { asset_ids: ids, summary: '核对中间文本资产复用' } }) }
    }
    throw new Error(`复用脚本超出预期轮次：${reuseCalls}`)
  }
  const reuseRes = await postLoop({ projectId: pidReuse, goal: '核对中间文本资产复用' })
  const reuseRunId = Number((reuseRes.json.run as Record<string, unknown>).id)
  const reuseShots = (await db.select().from(assets).where(eq(assets.runId, reuseRunId))).filter((r) => r.purpose === 'agent_shots').sort((a, b) => a.id - b.id)
  check(reuseCalls === 4 && reuseShots.length === 2, `同内容连续两次调用复用一行、改字新增一行（期望 2 行，实得 ${reuseShots.length}）`)
  check(reuseShots.length === 2 && reuseShots[0]?.sha256 !== reuseShots[1]?.sha256, '复用后新增行对应内容变化（两条摘要指纹不同）')
  resetStub()
  let crossCalls = 0
  stub.outerHandler = (messages) => {
    crossCalls += 1
    if (crossCalls === 1) return { tool_calls: [tool('generate_image', { shots: shotsSame, idempotency_key: 'reuse-cross-1' }, 'ru4')] }
    if (crossCalls === 2) {
      const ids = assetIdsOf(lastResult(messages, 'generate_image'))
      return { content: JSON.stringify({ delivery: { asset_ids: ids, summary: '另一 run 同内容不复用' } }) }
    }
    throw new Error(`跨 run 复用脚本超出预期轮次：${crossCalls}`)
  }
  const crossRes = await postLoop({ projectId: pidReuse, goal: '核对跨 run 中间文本资产不串用' })
  const crossRunId = Number((crossRes.json.run as Record<string, unknown>).id)
  const crossShots = (await db.select().from(assets).where(eq(assets.runId, crossRunId))).filter((r) => r.purpose === 'agent_shots')
  check(crossRunId !== reuseRunId && crossShots.length === 1 && crossShots[0]?.id !== reuseShots[0]?.id && crossShots[0]?.sha256 === reuseShots[0]?.sha256, '跨 run 同内容重新建行不串用（同指纹但新行且归属本 run）')

  // 推理内容回传 + 成片已产出后模型请求失败的终态：已完成待交付（不是 failed）
  resetStub()
  const pidAwait = await mkProject('probe-agent-loop-awaiting-delivery')
  const { createAgentLoopRunRow, executeAgentLoopAssembly } = await import('../../../src/services/creation-chat/agent-loop')
  const seededRun = await createAgentLoopRunRow({ projectId: pidAwait, goal: '成片产出后模型请求失败' })
  const seededNow = Date.now()
  await db.insert(assets).values({ projectId: pidAwait, runId: seededRun.id, kind: 'video', purpose: 'final_video', name: '成片.mp4', mime: 'video/mp4', createdAt: seededNow, updatedAt: seededNow })
  let awaitCalls = 0
  stub.outerHandler = () => {
    awaitCalls += 1
    if (awaitCalls === 1) return { tool_calls: [tool('list_project_assets', {}, 'aw1')], reasoning_content: '先盘点项目素材' }
    throw new Error('脚本化外层模型已无可用回复')
  }
  const awaitRes = await executeAgentLoopAssembly({ projectId: pidAwait, goal: '成片产出后模型请求失败', maxSteps: 3, existingRun: seededRun, notifyOnSettle: false })
  const [awaitRunRow] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, seededRun.id))
  check(awaitRunRow?.status === 'completed_awaiting_delivery' && awaitRes.summary.termination === 'model_error', '成片已产出后模型请求失败：run 终态记已完成待交付而非 failed')
  const awaitOuter = outerRequests()
  const secondAwaitMsgs = (awaitOuter[1]?.body.messages ?? []) as ChatMessage[]
  check(
    secondAwaitMsgs.some((m) => m.role === 'assistant' && m.reasoning_content === '先盘点项目素材'),
    'thinking 模式推理内容随助手消息原样回传给下一轮请求',
  )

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
