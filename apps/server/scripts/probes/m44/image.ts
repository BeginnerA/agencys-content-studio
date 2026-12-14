import { eq } from 'drizzle-orm'
import type { Checker } from '../../probe-lib'
import { makeCreateTask, type StepContext } from '../../../src/pipeline/context'

export async function probeDialogueImage({ check }: Checker, ctx: StepContext): Promise<void> {
  const { db } = await import('../../../src/db')
  const { apiConfigs, assets, genTasks, pipelineRuns, pipelineSteps, usageRecords } = await import('../../../src/db/schema')
  const { resolveEndpoint, getImageAdapter } = await import('../../../src/adapters/provider')
  const { bootstrapActions } = await import('../../../src/bootstrap-actions')
  bootstrapActions()
  const { getAction } = await import('../../../src/pipeline/action-registry')
  const { actionChainOf } = await import('../../../src/pipeline/chain')
  check(getAction('ai_image', 'easy') !== getAction('ai_image'), '首帧探针按 easy 链取得产品批准实现')
  const { recipeOf } = await import('../../../src/services/creation-chat/recipe')
  const { compileDialogueShot } = await import('../../../src/services/creation-chat/dialogue')
  const { saveGeneratedMedia } = await import('../../../src/services/net')
  const now = Date.now(), provider = 'gemini_image', model = 'gemini-2.5-flash-image'
  const [cfg] = await db.insert(apiConfigs).values({ name: '离线首帧', serviceType: 'image', providerKey: provider, model,
    baseUrl: 'http://localhost:0', apiKeyRef: 'env:PROBE_M44_KEY', pricing: JSON.stringify({ image: 0.2 }), isActive: 1, createdAt: now, updatedAt: now }).returning()
  const endpoint = await resolveEndpoint('image', provider, { configId: cfg!.id })
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6QAAAABJRU5ErkJggg=='
  const ref = await saveGeneratedMedia({ projectId: ctx.run.projectId, kind: 'image', purpose: 'reference', prompt: '离线参考', params: {}, source: { kind: 'base64', data: png, mime: 'image/png' } })
  const recipe = recipeOf(ctx.run)!
  recipe.videoMode = 'i2v'
  recipe.endpoints.image = { configId: endpoint.configId, configHash: endpoint.configHash, provider, model, unitPrice: 0.1 }
  recipe.refs = [{ assetId: ref.id, hash: ref.sha256!, kind: 'image', role: 'subject', shotId: 's1' }]
  recipe.plan.refs = recipe.refs
  const [run] = await db.insert(pipelineRuns).values({ projectId: ctx.run.projectId, templateKey: 'easy-dialogue', chainKind: 'easy', input: JSON.stringify({ recipe: JSON.stringify(recipe) }), createdAt: now, updatedAt: now }).returning()
  const [step] = await db.insert(pipelineSteps).values({ runId: run!.id, seq: 0, stepKey: 'frames', actionKey: 'ai_image', createdAt: now, updatedAt: now }).returning()
  const dispatch = getAction('ai_image', actionChainOf(run!))
  const imageCtx: StepContext = { ...ctx, run: run!, step: step!, def: { key: 'frames', action: 'ai_image', title: '首帧', inputs: {}, params: { use_character_refs: false, use_style_preset: false }, batch: { field: 'shots', maxConcurrent: 1, retry: 0 } },
    settings: { image: { ...recipe.endpoints.image, size: '1024x1024' } },
    createTask(spec) { return makeCreateTask(this.run, this.step)(spec) },
    assetIdsOf: (key) => key === 'shots' ? [1] : [], readText: async () => JSON.stringify(recipe.plan.shots) }
  const adapter = getImageAdapter(provider), generate = adapter.generate
  let calls = 0
  adapter.generate = async (request) => {
    const shot = recipe.plan.shots[calls++]!
    check(request.prompt === compileDialogueShot(recipe.plan, shot.id).imagePrompt, '首帧实际请求包含批准角色外貌与统一风格')
    check((request.referenceImages?.length ?? 0) === (shot.id === 's1' ? 1 : 0), '逐镜批准主体参考被首帧实际消费且不串镜')
    return { kind: 'base64', data: png, mime: 'image/png' }
  }
  try {
    const output = await dispatch(imageCtx)
    const tasks = await db.select().from(genTasks).where(eq(genTasks.stepId, step!.id))
    check(output.assetIds.length === 4 && tasks.every((t, i) => t.prompt === compileDialogueShot(recipe.plan, recipe.plan.shots[i]!.id).imagePrompt), '首帧任务保存完整角色提示快照')
    await dispatch(imageCtx)
    check(calls === 4, '首帧恢复复用原资产，零重复生成')

    const rejection = async (fn: () => Promise<unknown>): Promise<string> => {
      try { await fn(); return '' } catch (error) { return error instanceof Error ? error.message : String(error) }
    }
    const changedShots = recipe.plan.shots.map((shot, index) =>
      index === 0 ? { ...shot, image_prompt: `${shot.image_prompt}（未批准改写）` } : shot)
    const shotDriftError = await rejection(() => dispatch({
      ...imageCtx,
      readText: async () => JSON.stringify(changedShots),
    }))
    check(shotDriftError === '对白首帧输入必须与批准分镜一致', '批准分镜被改写时拒绝首帧执行')
    check((await db.select().from(genTasks).where(eq(genTasks.stepId, step!.id))).length === tasks.length, '分镜漂移拒绝不新增或改写图像任务')

    const firstTask = tasks.find((task) => (JSON.parse(task.params) as { shotId?: string }).shotId === 's1')!
    const approvedPrompt = firstTask.prompt
    const approvedParams = firstTask.params
    await db.update(genTasks).set({ status: 'failed', attempts: 0 }).where(eq(genTasks.id, firstTask.id))
    const paramDriftError = await rejection(() => dispatch({
      ...imageCtx,
      def: { ...imageCtx.def, params: { ...imageCtx.def.params, image_size: '832x1248' } },
    }))
    check(paramDriftError === '已批准图像任务参数发生变化，请重新规划', '批准图像任务参数漂移时拒绝执行')
    const driftedTask = (await db.select().from(genTasks).where(eq(genTasks.id, firstTask.id)))[0]!
    check(driftedTask.prompt === approvedPrompt && driftedTask.params === approvedParams, '参数漂移拒绝不改写原任务提示词与参数快照')

    await db.update(genTasks).set({ status: 'failed', attempts: 1 }).where(eq(genTasks.id, firstTask.id))
    const resubmitError = await rejection(() => dispatch({
      ...imageCtx,
      def: { ...imageCtx.def, batch: { ...imageCtx.def.batch!, retry: 1 } },
    }))
    check(resubmitError === '此前媒体提交状态需核验，不能自动重发', '已提交未成功任务进入队列时禁止自动重发')
    check(calls === 4, '重复提交保护拒绝时供应商调用次数不变')

    await db.update(genTasks).set({ status: 'failed', attempts: 0 }).where(eq(genTasks.id, firstTask.id))
    await db.update(assets).set({ relPath: null }).where(eq(assets.id, ref.id))
    const refReadError = await rejection(() => dispatch(imageCtx))
    check(refReadError === '对白批准参考图读取失败，禁止静默跳过', `批准参考图不可读时拒绝静默跳过（实际：${refReadError || '未拒绝'}）`)
    check(calls === 4, '参考图读取失败时供应商调用次数不变')

    const secondTask = tasks.find((task) => (JSON.parse(task.params) as { shotId?: string }).shotId === 's2')!
    await db.update(genTasks).set({ status: 'failed', attempts: 0 }).where(eq(genTasks.id, firstTask.id))
    await db.update(genTasks).set({ status: 'failed', attempts: 0 }).where(eq(genTasks.id, secondTask.id))
    adapter.generate = async () => {
      calls += 1
      throw new Error('离线供应商失败')
    }
    const mixedError = await rejection(() => dispatch(imageCtx))
    check(
      mixedError.startsWith('出图失败 2 个镜头') && mixedError.includes('shot s1:') && mixedError.includes('shot s2:'),
      `同批参考图与供应商失败仍聚合全部镜头（实际：${mixedError || '未拒绝'}）`,
    )
    check(calls === 5, '同批双失败时仅第二个镜头调用供应商')

    const imageUsage = await db.select().from(usageRecords).where(eq(usageRecords.runId, run!.id))
    check(imageUsage.length === 4 && imageUsage.every((row) => row.kind === 'image' && row.unitPrice === 0.1), '图像用量逐行冻结批准端点价格而不回退当前配置')
  } finally {
    adapter.generate = generate
    await db.update(apiConfigs).set({ isActive: 0 }).where(eq(apiConfigs.id, cfg!.id))
  }
}
