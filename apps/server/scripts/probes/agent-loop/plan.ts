import type { Checker } from '../../probe-lib'
import { PROMPT_TEXT, db, assets, pipelineSteps, projects, eq, readTextAsset, saveBudget, creationPlanSchema, resetStub, outerRequests, seedEndpoints, mkProject, seedSourceAudio, tool, toolResults, lastResult, assetIdsOf, postLoop, resetBudgets, stub } from './harness'
import type { ChatMessage } from './harness'

export async function runPlan(checker: Checker): Promise<void> {
  const check = checker.check
  await seedEndpoints()
  await resetBudgets()
  resetStub()
  const { AGENT_TOOL_SCHEMAS } = await import('../../../src/services/creation-chat/agent-tool-schemas')
  const { jsonSchemaKeySets, minimalPlanSkeleton } = await import('../../../src/services/creation-chat/agent-plan-shape')
  const { creationPlanShapeSchema, PLAN_SHOT_DURATION_MAX } = await import('../../../src/services/creation-chat/contract')
  const { AGENT_LOOP_DEFAULT_MAX_STEPS } = await import('../../../src/services/creation-chat/agent-loop')
  const { z } = await import('zod')
  const projectId = await mkProject('probe-agent-loop-plan')
  await seedSourceAudio(projectId)

  /* ---- 形状声明对账：工具面看到的 plan 形状必须与方案校验器逐层同键集（任一侧改动即红） ---- */
  const validatorRoot = z.toJSONSchema(creationPlanShapeSchema, { io: 'input' }) as Record<string, unknown>
  const validatorSets = jsonSchemaKeySets(validatorRoot)
  const preflightDecl = AGENT_TOOL_SCHEMAS.find((t) => t.function.name === 'preflight')!
  const planDecl = ((preflightDecl.function.parameters.properties ?? {}) as Record<string, Record<string, unknown>>).plan ?? {}
  const declaredSets = jsonSchemaKeySets(planDecl)
  const drift: string[] = []
  for (const path of new Set([...Object.keys(validatorSets), ...Object.keys(declaredSets)])) {
    const v = validatorSets[path] ?? []
    const d = declaredSets[path] ?? []
    const missing = v.filter((k) => !d.includes(k))
    const extra = d.filter((k) => !v.includes(k))
    if (missing.length || extra.length) drift.push(`${path || '根'}：声明缺 ${missing.join('/') || '无'}／声明多 ${extra.join('/') || '无'}`)
  }
  check(Object.keys(declaredSets).length >= 6 && drift.length === 0, `工具面 plan 的逐层键集与方案校验器差集为空（漂移：${drift.join('；') || '无'}）`)
  const declaredRequired = new Set((planDecl.required ?? []) as string[])
  const validatorRequired = new Set((validatorRoot.required ?? []) as string[])
  check(declaredRequired.size >= 4 && [...validatorRequired].every((k) => declaredRequired.has(k)) && [...declaredRequired].every((k) => validatorRequired.has(k)), `plan 必填键两侧一致（声明 ${declaredRequired.size} 枚／校验器 ${validatorRequired.size} 枚）`)
  const desc = String(preflightDecl.function.description)
  check(desc.includes('lines') && desc.includes('shots') && desc.includes('speaker') && desc.includes('不接受未声明的键') && desc.includes('跨字段不变量'), 'preflight 说明把方案载荷的嵌套键、说话人正则、严格键集与跨字段不变量讲成人话')
  const composeProps = (AGENT_TOOL_SCHEMAS.find((t) => t.function.name === 'compose')!.function.parameters.properties ?? {}) as Record<string, { description?: string }>
  const shotsDesc = String(composeProps.shots?.description ?? '')
  const markerAt = shotsDesc.indexOf('分镜条目形状JSON=')
  let declaredShotKeys: string[] = []
  try {
    const embedded = JSON.parse(shotsDesc.slice(markerAt + '分镜条目形状JSON='.length)) as { shots?: Array<{ properties?: Record<string, unknown> }> }
    declaredShotKeys = Object.keys(embedded.shots?.[0]?.properties ?? {})
  } catch {
    declaredShotKeys = []
  }
  check(markerAt >= 0 && declaredShotKeys.length > 0 && JSON.stringify(declaredShotKeys) === JSON.stringify(validatorSets['shots[]'] ?? []), 'compose 的 shots 说明带出与方案分镜条目同形的机器可读形状')

  /* ---- 最小合法骨架：整份能通过真校验器，且逐枚剔除必填都会被拒 ---- */
  const skeleton = minimalPlanSkeleton()
  check(creationPlanSchema.safeParse(skeleton).success === true, '拒绝回执里的最小合法骨架整份通过方案契约')
  const dropped = [...validatorRequired].filter((key) => !creationPlanSchema.safeParse({ ...skeleton, [key]: undefined } as Record<string, unknown>).success)
  check(validatorRequired.size >= 4 && dropped.length === validatorRequired.size, `声明的每枚必填键缺掉时校验器都拒（${dropped.length}/${validatorRequired.size}）`)
  check(!creationPlanSchema.safeParse({ ...skeleton, aspect_ratio: '9:16', stages: ['script'] }).success, '严格契约：未声明键不会被忽略或兼容')

  /* ---- 真实入口的一次全量拒绝取证：同一份 plan 四类违规一次列全，附已符合项与可抄骨架 ---- */
  const legal = {
    title: '猫窗边的三分钟',
    summary: '用一段口播讲清猫为什么爱窗边',
    genre: 'science' as const,
    duration: 30,
    aspectRatio: '9:16' as const,
    language: 'zh-CN' as const,
    mode: 'slideshow' as const,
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
  // 越界镜长取「平台上界 + 5」：无论真源常数怎么调，形状违规都必须仍在 schema 层触发而非恰好落回合法区间
  const overShotDuration = PLAN_SHOT_DURATION_MAX + 5
  const badShape = {
    summary: '用一段口播讲清猫为什么爱窗边',
    genre: 'science',
    duration: overShotDuration + 10,
    style: '轻松科普',
    script: '第一段。',
    lines: [
      { id: 'l1', text: '第一段', speaker: '老张' },
      { id: 'l2', text: '第二段' },
    ],
    shots: [
      { id: 's1', duration: overShotDuration, image_prompt: '特写一', motion_prompt: '缓推', lines: ['l1'] },
      { id: 's2', duration: 10, image_prompt: '特写二', motion_prompt: '缓推', lines: ['l2'] },
    ],
    aspect_ratio: '9:16',
    stages: ['script', 'image'],
  }
  const badInvariants = {
    ...legal,
    lines: [
      { id: 'l1', text: '第一段' },
      { id: 'l1', text: '第二段' },
      { id: 'l9', text: '游离段' },
    ],
  }
  stub.outerHandler = (messages) => {
    const done = messages.filter((m) => m.role === 'tool').length
    if (done === 0) return { tool_calls: [tool('list_project_assets', {}, 'pl1')] }
    if (done === 1) return { tool_calls: [tool('preflight', { plan: badShape }, 'pl2')] }
    if (done === 2) return { tool_calls: [tool('preflight', { plan: badInvariants }, 'pl3')] }
    if (done === 3) return { tool_calls: [tool('preflight', { plan: legal }, 'pl4')] }
    if (done === 4) return { tool_calls: [tool('generate_text', { prompt: PROMPT_TEXT, output_format: 'markdown', idempotency_key: 'pl-text' }, 'pl5')] }
    if (done === 5) return { tool_calls: [tool('generate_audio', { lines: legal.lines, idempotency_key: 'pl-audio' }, 'pl6')] }
    if (done === 6) return { tool_calls: [tool('generate_image', { shots: legal.shots, idempotency_key: 'pl-image' }, 'pl7')] }
    if (done === 7) {
      const imageIds = assetIdsOf(lastResult(messages, 'generate_image'))
      const voiceIds = assetIdsOf(lastResult(messages, 'generate_audio'))
      const shotAssetId = Number((lastResult(messages, 'preflight') ?? {}).shot_text_asset_id)
      return { tool_calls: [tool('compose', { images: imageIds, voices: voiceIds, shots: [shotAssetId], resolution: '640x480', duration_per_shot: 2, idempotency_key: 'pl-compose' }, 'pl8')] }
    }
    const videoId = assetIdsOf(lastResult(messages, 'compose'))[0]
    return { content: JSON.stringify({ delivery: { asset_ids: [videoId], summary: '按可抄契约一次改全后交付成片' } }) }
  }
  const res = await postLoop({ projectId, goal: '讲清猫为什么爱窗边并合成成片' }, 'probe-caller-plan')
  check(res.status === 201, '方案形状场景 HTTP 入口 201（只给一句目标描述）')
  const run = res.json.run as Record<string, unknown>
  const summary = res.json.summary as Record<string, unknown>
  const runId = Number(run.id)
  const steps = Number(summary.steps)
  check(summary.termination === 'delivered' && run.status === 'completed', `真实入口下模型自走到 delivered（步数 ${steps}）`)
  check(Number(summary.max_steps) === AGENT_LOOP_DEFAULT_MAX_STEPS, `未显式传 maxSteps 时默认上限取行为反推值 ${AGENT_LOOP_DEFAULT_MAX_STEPS}`)
  check(steps < AGENT_LOOP_DEFAULT_MAX_STEPS && AGENT_LOOP_DEFAULT_MAX_STEPS - steps >= 8, `默认上限在同一条全链之外还留得下一轮拒绝重交（本次 ${steps} 步）`)
  const finalMessages = (outerRequests().slice(-1)[0]?.body.messages ?? []) as ChatMessage[]
  const results = toolResults(finalMessages)
  const rejects = results.filter((r) => r.name === 'preflight' && r.result.ok === false).map((r) => String((r.result.error as { message?: string }).message))
  check(rejects.length === 2, `同一 run 里两轮预检各拒一次（实际 ${rejects.length} 次）`)
  const first = rejects[0] ?? ''
  const families = ['title：应为文本', '必须匹配 ^[a-zA-Z][a-zA-Z0-9_-]{0,39}$', `shots.0.duration：不得大于 ${PLAN_SHOT_DURATION_MAX}`, '「aspect_ratio」']
  check(
    families.every((f) => first.includes(f)),
    `四类违规同一次回执列全（命中 ${families.filter((f) => first.includes(f)).length}/4）`,
  )
  check(/（4 项一次列全/.test(first), '首拒回执写明本次一次性列出全部违规项')
  check(first.includes('【本次已符合的形状约束') && first.includes('summary 已符合'), '首拒回执附「本次已符合的关键约束」分节')
  check(first.includes('【方案契约里没有这些键】') && first.includes('「stages」'), '首拒回执点名严格契约里不存在的键')
  const skeletonInBody = first.slice(first.indexOf('【最小合法骨架'))
  const braceStart = skeletonInBody.indexOf('{')
  let bodySkeleton: Record<string, unknown> = {}
  try {
    bodySkeleton = JSON.parse(skeletonInBody.slice(braceStart)) as Record<string, unknown>
  } catch {
    bodySkeleton = {}
  }
  check(creationPlanSchema.safeParse(bodySkeleton).success === true, '首拒回执附带的骨架 JSON 整份能通过方案契约（可直接抄改）')
  const second = rejects[1] ?? ''
  const invFamilies = ['台词 ID 互不重复', '每句台词恰好挂在一名镜头下', '台词顺序与镜头播放顺序一致']
  check(second.includes('【仍不符合项 · 跨字段不变量】') && invFamilies.every((f) => second.includes(f)), `形状全对后跨字段不变量一次列全（命中 ${invFamilies.filter((f) => second.includes(f)).length}/3）`)
  check(second.includes('【已成立的跨字段不变量】') && second.includes('镜头时长总和等于成片时长'), '仍不符合项与已成立项在回执里分节，不回灌成第二轮')
  check(!/第一步|步骤图|先调用.+再调用/.test(desc), '工具面只给形状不给「第几步该做什么」的步骤图，决策仍归模型')
  check(!/见文档|参见|§|详见外部/.test(first + second), '两段回执都自洽，不指向外部文档或编号')

  const okPlan = results.filter((r) => r.name === 'preflight' && r.result.ok === true).slice(-1)[0]?.result ?? {}
  const invariants = (okPlan.invariants ?? []) as string[]
  const shotAssetId = Number(okPlan.shot_text_asset_id)
  check(invariants.length >= 3 && okPlan.preflight !== undefined, `预检通过回执列出已成立的跨字段不变量（${invariants.length} 条）`)
  const shotContent = shotAssetId ? await readTextAsset(shotAssetId) : null
  check(shotContent !== null && JSON.stringify(JSON.parse(String(shotContent))) === JSON.stringify({ shots: legal.shots }), '预检通过即产出与方案分镜逐字同形的分镜文本资产')
  const composeResult = results.find((r) => r.name === 'compose')?.result ?? {}
  check(composeResult.ok === true && composeResult.plan_source === 'inherited' && String(composeResult.plan_source_hint).includes('沿用'), 'compose 省略 plan 时回执写明沿用预检通过那份')
  const videoId = Number((composeResult.asset_ids as number[] | undefined)?.[0])
  const videoRow = (await db.select().from(assets).where(eq(assets.id, videoId)))[0]
  check(videoRow?.kind === 'video' && videoRow.purpose === 'final_video' && videoRow.runId === runId, '默认上限内产出成片资产并归属本 run')
  const draftRows = await db.select().from(assets).where(eq(assets.runId, runId))
  const draftAssets = draftRows.filter((a) => a.name === 'agent-plan-draft.json')
  check(draftAssets.length === 1 && draftAssets[0]!.purpose === 'agent_plan_draft', '形状已过的那半份方案落成草稿影子资产且不重复堆叠')

  /* ---- compose 显式携带 / 被拒 plan 不落库不触发动作 ---- */
  resetStub()
  const pid2 = await mkProject('probe-agent-loop-plan-compose')
  stub.outerHandler = (messages) => {
    const done = messages.filter((m) => m.role === 'tool').length
    if (done === 0) return { tool_calls: [tool('preflight', { plan: legal }, 'pc1')] }
    if (done === 1) return { tool_calls: [tool('generate_image', { shots: legal.shots, idempotency_key: 'pc-image' }, 'pc2')] }
    if (done === 2) {
      const imageIds = assetIdsOf(lastResult(messages, 'generate_image'))
      const shotAssetId2 = Number((lastResult(messages, 'preflight') ?? {}).shot_text_asset_id)
      return { tool_calls: [tool('compose', { images: imageIds, shots: [shotAssetId2], plan: legal, resolution: '640x480', duration_per_shot: 2, idempotency_key: 'pc-compose' }, 'pc3')] }
    }
    if (done === 3) return { tool_calls: [tool('compose', { images: assetIdsOf(lastResult(messages, 'generate_image')), plan: badShape, idempotency_key: 'pc-compose-bad' }, 'pc4')] }
    // 交付只引用真正成功那次的 compose：被拒的那次没有产物编号可交（模型自行分辨成败回执）
    const okComposeResult = toolResults(messages)
      .filter((r) => r.name === 'compose' && r.result.ok === true)
      .pop()
    const videoId2 = assetIdsOf(okComposeResult?.result)[0]
    return { content: JSON.stringify({ delivery: { asset_ids: [videoId2], summary: '显式方案合成完成' } }) }
  }
  const res2 = await postLoop({ projectId: pid2, goal: '按显式方案合成一版科普成片' }, 'probe-caller-plan-2')
  const summary2 = res2.json.summary as Record<string, unknown>
  const results2 = toolResults((outerRequests().slice(-1)[0]?.body.messages ?? []) as ChatMessage[])
  const badCompose = results2.filter((r) => r.name === 'compose' && r.result.ok === false).slice(-1)[0]?.result
  check(summary2.termination === 'delivered', 'compose 显式携带方案的分支同样走到交付')
  const okCompose = results2.filter((r) => r.name === 'compose' && r.result.ok === true).slice(-1)[0]?.result ?? {}
  check(okCompose.plan_source === 'explicit', 'compose 显式携带 plan 时回执标 explicit')
  check((badCompose?.error as { code?: string } | undefined)?.code === 'invalid_plan', 'compose 上被拒的 plan 走同一枚方案契约拒绝口径')
  const badMessage = String((badCompose?.error as { message?: string } | undefined)?.message ?? '')
  check(badMessage.includes('【最小合法骨架') && badMessage.includes('「stages」'), 'compose 的拒绝回执同样给出可抄骨架与未声明键点名')
  const run2Id = Number((res2.json.run as Record<string, unknown>).id)
  const stepRows2 = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, run2Id))
  check(stepRows2.filter((r) => r.stepKey === 'compose:pc-compose-bad').length === 0, '被拒的 compose 不落步骤行（不触发动作与计费）')

  /* ---- 预算闸：抬到默认上限后仍在任何一步先于超限断掉（复用 assertBudgetAllows 单点） ---- */
  resetStub()
  const pid3 = await mkProject('probe-agent-loop-plan-budget')
  await saveBudget({ projects: { [String(pid3)]: { total: 0.05 } } })
  stub.innerUsage = { prompt_tokens: 100000, completion_tokens: 10000, total_tokens: 110000 }
  stub.outerHandler = (messages) => {
    const done = messages.filter((m) => m.role === 'tool').length
    if (done === 0) return { tool_calls: [tool('preflight', { plan: legal }, 'bg1')] }
    // 同一轮里先计费动作再排下一笔：越线发生在轮内，才能钉住「工具位点」这道闸（模型请求前的闸另有场景）
    if (done === 1) return { tool_calls: [tool('generate_text', { prompt: PROMPT_TEXT, idempotency_key: 'bg-text' }, 'bg2'), tool('generate_audio', { lines: legal.lines, idempotency_key: 'bg-audio' }, 'bg3')] }
    return { tool_calls: [tool('cost_snapshot', {}, 'bg4')] }
  }
  const res3 = await postLoop({ projectId: pid3, goal: '在默认上限内越过预算应先行断掉' }, 'probe-caller-plan-3')
  const summary3 = res3.json.summary as Record<string, unknown>
  check(summary3.termination === 'budget_blocked' && Number(summary3.steps) < AGENT_LOOP_DEFAULT_MAX_STEPS, `预算越线在任何一步先断（终止于 ${Number(summary3.steps)} 步，上限 ${AGENT_LOOP_DEFAULT_MAX_STEPS}）`)
  const block3 = summary3.budget_block as { code?: string; where?: string } | null
  check(block3?.code === 'budget_total_exceeded' && String(block3?.where).startsWith('tool:'), '预算阻断沿用 budgets 真源越线码与工具位点')
  const run3Id = Number((res3.json.run as Record<string, unknown>).id)
  const stepRows3 = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, run3Id))
  check(!stepRows3.some((r) => r.stepKey === 'generate_audio:bg-audio'), '预算闸后的工具不执行，未新建第二枚闸也能在任何一步收口')
  await resetBudgets()
}
