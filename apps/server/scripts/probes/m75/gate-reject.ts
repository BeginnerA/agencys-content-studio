/**
 * 审阅闸门镜头级驳回：驳回意见点名哪几张定妆照，就只重跑那几张。
 *
 * 现场缺陷：驳回意见写明「图图」，闸门却把整步所有成功定妆照任务归零重排 → 全量重新计费，
 * 且重跑提示词与上一轮完全相同（驳回意见不进图像提示词），等于白跑。
 *
 * 播种口径：项目 / 图片资产经真实服务落盘；run / step / 已成功任务属执行历史输入，按既有探针同款直建；
 * 闸门驳回走真实 `POST /runs/:id/gate`，续跑由 aiImage 以离线适配器真跑（零外发零计费）。
 */
import assert from 'node:assert/strict'
import type { Checker } from '../../probe-lib'
import { makeCreateTask, type StepContext } from '../../../src/pipeline/context'
import { initDatabase, newImageAsset } from './bootstrap'
import { call, test } from './helpers'

export async function runGateReject(checker: Checker): Promise<void> {
  await initDatabase()
  const t = (name: string, body: () => void | Promise<void>) => test(checker, name, body)

  const created = await call('POST', '/projects', { name: `闸门镜头级驳回-${Date.now()}` })
  assert.equal(created.status, 201, `建项目应 201，实得 ${created.status}：${created.body}`)
  const projectId = Number(created.data.project.id)

  const { importFiles, readTextAsset, absPathOf } = await import('../../../src/services/storage')
  const { db } = await import('../../../src/db')
  const { apiConfigs, assets, genTasks, pipelineRuns, pipelineSteps } = await import('../../../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const { resolveEndpoint, getImageAdapter } = await import('../../../src/adapters/provider')
  const { aiImage } = await import('../../../src/pipeline/actions/ai-image')
  const { engine } = await import('../../../src/pipeline/engine')
  const { startCalls, resetStartCalls } = await import('./bootstrap')

  const provider = 'gemini_image'
  const model = 'gemini-2.5-flash-image'
  process.env.PROBE_M75_GATE_CAPS_KEY = 'offline-caps'
  const now = Date.now()
  const [cfg] = await db
    .insert(apiConfigs)
    .values({ name: '离线驳回出图能力', serviceType: 'image', providerKey: provider, model, baseUrl: 'http://localhost:0', apiKeyRef: 'env:PROBE_M75_GATE_CAPS_KEY', isActive: 1, createdAt: now, updatedAt: now })
    .returning()
  const endpoint = await resolveEndpoint('image', provider, { configId: cfg!.id })

  const shots = [
    { id: '小小杨', image_prompt: '小小杨正面定妆照' },
    { id: '妈妈', image_prompt: '妈妈正面定妆照' },
    { id: '图图', image_prompt: '图图正面定妆照' },
  ]
  const [shotsAsset] = await importFiles(projectId, [{ name: `gate-shots-${now}.json`, data: new TextEncoder().encode(JSON.stringify(shots)) }], { purpose: 'storyboard' })

  const [run] = await db.insert(pipelineRuns).values({ projectId, templateKey: 'series-setup', chainKind: 'route', input: '{}', createdAt: now, updatedAt: now }).returning()
  const [step] = await db.insert(pipelineSteps).values({ runId: run!.id, seq: 0, stepKey: 'gen_refs', actionKey: 'ai_image', title: '定妆照生成', createdAt: now, updatedAt: now }).returning()

  // 上一轮已生成的三张定妆照（执行历史）：任务 succeeded + 产物归任务
  const doneIds: number[] = []
  for (const shot of shots) {
    const assetId = await newImageAsset(projectId, `${shot.id}定妆`)
    const [task] = await db
      .insert(genTasks)
      .values({
        projectId,
        runId: run!.id,
        stepId: step!.id,
        kind: 'image',
        provider,
        model,
        prompt: shot.image_prompt,
        params: JSON.stringify({ shotId: shot.id }),
        status: 'succeeded',
        attempts: 1,
        resultAssetId: assetId,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
    await db.update(assets).set({ taskId: task!.id, runId: run!.id, stepId: step!.id, params: JSON.stringify({ shotId: shot.id }) }).where(eq(assets.id, assetId))
    doneIds.push(assetId)
  }
  await db
    .update(pipelineSteps)
    .set({ input: JSON.stringify({ shots: [shotsAsset!.id], ref_mode: 'manual' }), output: JSON.stringify({ asset_ids: doneIds }), status: 'waiting_input', attempts: 1, updatedAt: now })
    .where(eq(pipelineSteps.id, step!.id))
  await db.update(pipelineRuns).set({ status: 'waiting_input', currentStepKey: 'gen_refs', updatedAt: now }).where(eq(pipelineRuns.id, run!.id))

  const taskRows = async () => db.select().from(genTasks).where(eq(genTasks.stepId, step!.id))
  const taskOf = (rows: Awaited<ReturnType<typeof taskRows>>, shotId: string) =>
    rows.find((row) => (JSON.parse(row.params) as { shotId?: string }).shotId === shotId)!
  const stepRow = async () => (await db.select().from(pipelineSteps).where(eq(pipelineSteps.id, step!.id)).limit(1))[0]!
  const runRow = async () => (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, run!.id)).limit(1))[0]!

  await t('驳回点名不存在的镜头：整单拒绝且零写库（不误伤任何既有产物）', async () => {
    const before = await taskRows()
    const res = await call('POST', `/runs/${run!.id}/gate`, {
      step_key: 'gen_refs',
      decision: 'reject',
      note: '图图的眉毛需要修正',
      shot_ids: ['不存在的角色'],
    })
    assert.equal(res.status, 400, `未命中镜头的驳回应 400，实得 ${res.status}：${res.body}`)
    assert.match(res.message, /没有可重跑的生成任务/, `拒因应说明该镜头没有可重跑任务，实得：${res.message}`)
    const after = await taskRows()
    assert.deepEqual(
      after.map((row) => `${row.id}:${row.status}:${row.attempts}`),
      before.map((row) => `${row.id}:${row.status}:${row.attempts}`),
      '校验失败不得部分重排既有任务',
    )
    assert.equal((await stepRow()).status, 'waiting_input', '校验失败时步骤仍停在待审')
    assert.equal((await runRow()).status, 'waiting_input', '校验失败时运行仍停在待审')
  })

  await t('空 shot_ids 视同非法：不把「只选了零个」静默降级成整步重跑', async () => {
    const res = await call('POST', `/runs/${run!.id}/gate`, {
      step_key: 'gen_refs',
      decision: 'reject',
      note: '图图的眉毛需要修正',
      shot_ids: [],
    })
    assert.equal(res.status, 400, `空 shot_ids 应 400，实得 ${res.status}：${res.body}`)
  })

  await t('驳回只重排被点名镜头的任务，其余成功定妆照保留产物与尝试数', async () => {
    resetStartCalls()
    const res = await call('POST', `/runs/${run!.id}/gate`, {
      step_key: 'gen_refs',
      decision: 'reject',
      note: '图图的眉毛需要修正',
      shot_ids: ['图图'],
    })
    assert.equal(res.status, 200, `镜头级驳回应 200，实得 ${res.status}：${res.body}`)
    const rows = await taskRows()
    const tutu = taskOf(rows, '图图')
    const mama = taskOf(rows, '妈妈')
    const baby = taskOf(rows, '小小杨')
    assert.equal(tutu.status, 'pending', `被点名镜头应重排队，实得 ${tutu.status}`)
    assert.equal(tutu.attempts, 0, '被点名镜头尝试数应归零')
    assert.equal(tutu.taskId, null, '被点名镜头应清空第三方受理号，避免续轮询旧成片')
    assert.equal(mama.status, 'succeeded', `未点名镜头应保留成功态，实得 ${mama.status}`)
    assert.equal(mama.attempts, 1, '未点名镜头尝试数不应被重置')
    assert.equal(mama.resultAssetId, doneIds[1], '未点名镜头产物指向不应变化')
    assert.equal(baby.status, 'succeeded', `未点名镜头应保留成功态，实得 ${baby.status}`)
    const gate = (JSON.parse((await stepRow()).output!) as { gate?: { decision?: string; shots?: string[] } }).gate
    assert.equal(gate?.decision, 'reject', '驳回决策仍落盘')
    assert.deepEqual(gate?.shots, ['图图'], `驳回范围应随决策留痕，实得 ${JSON.stringify(gate?.shots)}`)
    assert.deepEqual(startCalls, [run!.id], '驳回后应拉起本 run 续跑（仅一次）')
  })

  // 引擎在执行步骤时会依据 step.output.gate 注入 _review（含镜头范围）；此处按同一契约组装输入，
  // 验证 ai_image 在真实续跑输入下只为被点名镜头带上驳回意见。
  const gateDoc = (JSON.parse((await stepRow()).output!) as { gate?: { decision?: string; note?: string; shots?: string[] } }).gate
  const ctx: StepContext = {
    run: (await runRow())!,
    step: (await stepRow())!,
    template: { key: 'series-setup', version: 1, name: '探针', genre: 'story', inputs: [], steps: [] } as never,
    def: {
      key: 'gen_refs',
      action: 'ai_image',
      title: '定妆照生成',
      inputs: {},
      params: { use_character_refs: false, use_style_preset: false, reuse_existing_refs: false },
      batch: { field: 'shots', maxConcurrent: 1, retry: 0 },
    } as never,
    input: {
      shots: [shotsAsset!.id],
      ref_mode: 'manual',
      _review: { decision: 'reject', note: gateDoc?.note, ...(gateDoc?.shots ? { shots: gateDoc.shots } : {}) },
    },
    settings: { image: { provider, model, size: '1536x864', configId: endpoint.configId, configHash: endpoint.configHash } } as never,
    log: () => {},
    assetIdsOf: (key) => (key === 'shots' ? [shotsAsset!.id] : []),
    readText: readTextAsset,
    pathOf: async (id) => absPathOf((await db.select().from(assets).where(eq(assets.id, id)).limit(1))[0]!.relPath!),
    assetsOf: async (ids) => (ids.length ? await db.select().from(assets).where((await import('drizzle-orm')).inArray(assets.id, ids)) : []),
    createTask: makeCreateTask((await runRow())!, (await stepRow())!),
  }

  const adapter = getImageAdapter(provider)
  const originalGenerate = adapter.generate
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6QAAAABJRU5ErkJggg=='
  let generateCalls = 0
  const sentPrompts: string[] = []
  adapter.generate = async (request) => {
    generateCalls += 1
    sentPrompts.push(String((request as { prompt?: string }).prompt ?? ''))
    return { kind: 'base64', data: png, mime: 'image/png' }
  }
  let continuedAssetIds: number[] = []
  try {
    continuedAssetIds = (await aiImage(ctx)).assetIds
  } finally {
    adapter.generate = originalGenerate
  }

  await t('续跑只为被点名镜头出图：其余两张直接复用已有产物，不多计费', async () => {
    assert.equal(generateCalls, 1, `适配器只应被调用一次（图图），实得 ${generateCalls}`)
    const rows = await taskRows()
    const mama = taskOf(rows, '妈妈')
    const baby = taskOf(rows, '小小杨')
    assert.equal(mama.resultAssetId, doneIds[1], '妈妈保留上一轮产物')
    assert.equal(baby.resultAssetId, doneIds[0], '小小杨保留上一轮产物')
    assert.equal(continuedAssetIds[0], doneIds[0], '聚合产物首个仍为小小杨的既有图')
    assert.equal(continuedAssetIds[1], doneIds[1], '聚合产物第二个仍为妈妈的既有图')
    assert.notEqual(continuedAssetIds[2], doneIds[2], '图图应产出新版本')
    const tutu = taskOf(rows, '图图')
    assert.equal(tutu.status, 'succeeded', '图图重跑后成功')
    assert.equal(tutu.resultAssetId, continuedAssetIds[2], '图图任务指向新产物')
  })

  await t('驳回意见进入被点名镜头的重跑提示词，未点名镜头提示词不受影响', async () => {
    assert.equal(sentPrompts.length, 1, `只应发送一次生成请求，实得 ${sentPrompts.length}`)
    assert.ok(sentPrompts[0]!.includes('审阅修改意见：图图的眉毛需要修正'), `图图提示词应带驳回意见，实得：${sentPrompts[0]}`)
    const rows = await taskRows()
    assert.ok(!taskOf(rows, '妈妈').prompt!.includes('图图的眉毛需要修正'), '妈妈提示词不应混入图图的驳回意见')
    assert.ok(!taskOf(rows, '小小杨').prompt!.includes('图图的眉毛需要修正'), '小小杨提示词不应混入图图的驳回意见')
  })

  // ── 轻松创作会话闸门同样支持定向驳回：走真实 `/creation-sessions/:id/gate` 端点 ──
  const sessionCreated = await call('POST', '/creation-sessions', {
    content: `定妆照定向驳回-${Date.now()}`,
    requestKey: `m75-cgate-session-${Date.now()}`,
    deferPlanning: true,
  })
  assert.equal(sessionCreated.status, 201, `建创作会话应 201，实得 ${sessionCreated.status}：${sessionCreated.body}`)
  const sessionId = Number(sessionCreated.data.session.id)
  const sessionProjectId = Number(sessionCreated.data.session.projectId)

  const cShots = [
    { id: '鹿宝', image_prompt: '鹿宝正面定妆照' },
    { id: '夜啼怪', image_prompt: '夜啼怪正面定妆照' },
  ]
  const [cShotsAsset] = await importFiles(sessionProjectId, [{ name: `cgate-shots-${now}.json`, data: new TextEncoder().encode(JSON.stringify(cShots)) }], { purpose: 'storyboard' })
  const [cRun] = await db.insert(pipelineRuns).values({ projectId: sessionProjectId, templateKey: 'series-setup', chainKind: 'route', input: '{}', createdAt: now, updatedAt: now }).returning()
  const [cStep] = await db.insert(pipelineSteps).values({ runId: cRun!.id, seq: 0, stepKey: 'gen_refs', actionKey: 'ai_image', title: '定妆照生成', createdAt: now, updatedAt: now }).returning()
  const cDoneIds: number[] = []
  for (const shot of cShots) {
    const assetId = await newImageAsset(sessionProjectId, `${shot.id}定妆`)
    const [task] = await db
      .insert(genTasks)
      .values({
        projectId: sessionProjectId,
        runId: cRun!.id,
        stepId: cStep!.id,
        kind: 'image',
        provider,
        model,
        prompt: shot.image_prompt,
        params: JSON.stringify({ shotId: shot.id }),
        status: 'succeeded',
        attempts: 1,
        resultAssetId: assetId,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
    await db.update(assets).set({ taskId: task!.id, runId: cRun!.id, stepId: cStep!.id, params: JSON.stringify({ shotId: shot.id }) }).where(eq(assets.id, assetId))
    cDoneIds.push(assetId)
  }
  await db
    .update(pipelineSteps)
    .set({ input: JSON.stringify({ shots: [cShotsAsset!.id], ref_mode: 'manual' }), output: JSON.stringify({ asset_ids: cDoneIds }), status: 'waiting_input', attempts: 1, updatedAt: now })
    .where(eq(pipelineSteps.id, cStep!.id))
  await db.update(pipelineRuns).set({ status: 'waiting_input', currentStepKey: 'gen_refs', updatedAt: now }).where(eq(pipelineRuns.id, cRun!.id))
  const { creationSessions, creationMessages } = await import('../../../src/db/schema')
  await db.update(creationSessions).set({ runId: cRun!.id }).where(eq(creationSessions.id, sessionId))

  const cTaskRows = async () => db.select().from(genTasks).where(eq(genTasks.stepId, cStep!.id))
  const cTaskOf = (rows: Awaited<ReturnType<typeof cTaskRows>>, shotId: string) =>
    rows.find((row) => (JSON.parse(row.params) as { shotId?: string }).shotId === shotId)!
  const cStepRow = async () => (await db.select().from(pipelineSteps).where(eq(pipelineSteps.id, cStep!.id)).limit(1))[0]!
  const gateMessage = async (): Promise<string> => {
    const rows = await db.select().from(creationMessages).where(eq(creationMessages.sessionId, sessionId))
    return rows[rows.length - 1]?.content ?? ''
  }

  await t('创作会话点名不存在的镜头：409 且零写库（不误伤其余定妆照）', async () => {
    const before = await cTaskRows()
    const res = await call('POST', `/creation-sessions/${sessionId}/gate`, {
      stepKey: 'gen_refs',
      decision: 'reject',
      note: '夜啼怪表情重做',
      shotIds: ['不存在的角色'],
      idempotencyKey: `m75-cgate-bad-${now}`,
    })
    assert.equal(res.status, 409, `未命中镜头的创作会话驳回应 409，实得 ${res.status}：${res.body}`)
    assert.equal(res.code, 'gate_failed', `拒因码应为 gate_failed，实得 ${res.code}`)
    assert.match(res.message, /没有可重跑的生成任务/, `拒因应说明该镜头没有可重跑任务，实得：${res.message}`)
    const after = await cTaskRows()
    assert.deepEqual(
      after.map((row) => `${row.id}:${row.status}:${row.attempts}`),
      before.map((row) => `${row.id}:${row.status}:${row.attempts}`),
      '校验失败不得部分重排既有任务',
    )
    assert.equal((await cStepRow()).status, 'waiting_input', '校验失败时步骤仍停在待审')
  })

  await t('创作会话定向驳回只重排点名镜头，其余定妆照保留产物', async () => {
    resetStartCalls()
    const res = await call('POST', `/creation-sessions/${sessionId}/gate`, {
      stepKey: 'gen_refs',
      decision: 'reject',
      note: '夜啼怪表情重做',
      shotIds: ['夜啼怪'],
      idempotencyKey: `m75-cgate-ok-${now}`,
    })
    assert.equal(res.status, 200, `定向驳回应 200，实得 ${res.status}：${res.body}`)
    const rows = await cTaskRows()
    const redo = cTaskOf(rows, '夜啼怪')
    const kept = cTaskOf(rows, '鹿宝')
    assert.equal(redo.status, 'pending', `被点名镜头应重排队，实得 ${redo.status}`)
    assert.equal(redo.attempts, 0, '被点名镜头尝试数应归零')
    assert.equal(redo.taskId, null, '被点名镜头应清空第三方受理号')
    assert.equal(kept.status, 'succeeded', `未点名镜头应保留成功态，实得 ${kept.status}`)
    assert.equal(kept.attempts, 1, '未点名镜头尝试数不应被重置')
    assert.equal(kept.resultAssetId, cDoneIds[0], '未点名镜头产物指向不应变化')
    const gate = (JSON.parse((await cStepRow()).output!) as { gate?: { shots?: string[] } }).gate
    assert.deepEqual(gate?.shots, ['夜啼怪'], `驳回范围应随决策留痕，实得 ${JSON.stringify(gate?.shots)}`)
    assert.deepEqual(startCalls, [cRun!.id], '驳回后应拉起本 run 续跑（仅一次）')
    const content = await gateMessage()
    assert.ok(content.includes('只重做'), `会话消息应如实说明只重做点名镜头，实得：${content}`)
    assert.ok(content.includes('夜啼怪'), `会话消息应点名实际重做镜头，实得：${content}`)
    assert.ok(!content.includes('整体重做'), '定向驳回消息不应再声称整阶段重做')
  })

  await db.update(apiConfigs).set({ isActive: 0 }).where(eq(apiConfigs.id, cfg!.id))
}
