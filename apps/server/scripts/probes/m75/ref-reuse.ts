/**
 * 智能复用节：真实 aiImage 入队路径（适配器生成打桩、参考图读本地盘、零外发）。
 *
 * 锁定现场缺陷的预期语义：
 *   · 镜头 id/角色名是裸名「小小杨」，库内实体是「小小杨（6个月）」→ 基准镜头必须复用其已有定妆照，
 *     不建任务、不计费；
 *   · 状态变体「小小杨·梦境」不是基准身份镜头 → 必须出图，但实发参考必须带上同一实体的既有定妆照，
 *     且角色锚定写进提示词（身份不塌）；
 *   · 妈妈这类精确同名实体照旧复用。
 */
import assert from 'node:assert/strict'
import type { Checker } from '../../probe-lib'
import type { StepContext } from '../../../src/pipeline/context'
import { initDatabase, newImageAsset } from './bootstrap'
import { call, test } from './helpers'

export async function runRefReuse(checker: Checker): Promise<void> {
  await initDatabase()
  const t = (name: string, body: () => void | Promise<void>) => test(checker, name, body)

  const created = await call('POST', '/projects', { name: `定妆复用-${Date.now()}` })
  assert.equal(created.status, 201, `建项目应 201，实得 ${created.status}：${created.body}`)
  const projectId = Number(created.data.project.id)

  const refA = await newImageAsset(projectId, '小小杨六个月定妆')
  const refB = await newImageAsset(projectId, '妈妈定妆')

  const { upsertEntity } = await import('../../../src/services/character')
  const xiaoxiaoyang = await upsertEntity({
    projectId,
    kind: 'character',
    name: '小小杨（6个月）',
    appearance: '圆脸短发，眼睛圆亮',
    refAssetIds: [refA],
  })
  await upsertEntity({ projectId, kind: 'character', name: '妈妈', appearance: '长直发', refAssetIds: [refB] })

  const { db } = await import('../../../src/db')
  const { apiConfigs, assets, genTasks, pipelineRuns, pipelineSteps } = await import('../../../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const { resolveEndpoint, getImageAdapter } = await import('../../../src/adapters/provider')
  const { aiImage } = await import('../../../src/pipeline/actions/ai-image')
  const { absPathOf } = await import('../../../src/services/storage')

  const provider = 'gemini_image'
  const model = 'gemini-2.5-flash-image'
  process.env.PROBE_M75_CAPS_KEY = 'offline-caps'
  const now = Date.now()
  const [cfg] = await db
    .insert(apiConfigs)
    .values({ name: '离线出图能力', serviceType: 'image', providerKey: provider, model, baseUrl: 'http://localhost:0', apiKeyRef: 'env:PROBE_M75_CAPS_KEY', isActive: 1, createdAt: now, updatedAt: now })
    .returning()
  const endpoint = await resolveEndpoint('image', provider, { configId: cfg!.id })

  const [run] = await db.insert(pipelineRuns).values({ projectId, templateKey: 'series-setup', input: '{}', createdAt: now, updatedAt: now }).returning()
  const [step] = await db.insert(pipelineSteps).values({ runId: run!.id, seq: 0, stepKey: 'gen_refs', actionKey: 'ai_image', createdAt: now, updatedAt: now }).returning()
  // 上一轮「驳回重跑」留下的基准镜头待执行行：复用命中后本轮不会再提交它，必须被标记取消而不是长期停在待执行
  const [staleTask] = await db
    .insert(genTasks)
    .values({ projectId, runId: run!.id, stepId: step!.id, kind: 'image', prompt: '上一轮驳回后重置的基准定妆照任务', params: JSON.stringify({ shotId: '小小杨' }), status: 'pending', attempts: 0, createdAt: now, updatedAt: now })
    .returning()

  const shots = [
    { id: '小小杨', characters: ['小小杨'], image_prompt: '小小杨正面定妆照', motion_prompt: '固定机位' },
    { id: '小小杨·梦境', characters: ['小小杨'], image_prompt: '小小杨梦境状态下的定妆照', motion_prompt: '固定机位' },
    { id: '妈妈', characters: ['妈妈'], image_prompt: '妈妈正面定妆照', motion_prompt: '固定机位' },
  ]
  const { importFiles, readTextAsset } = await import('../../../src/services/storage')
  const [shotsAsset] = await importFiles(projectId, [{ name: `shots-${now}.json`, data: new TextEncoder().encode(JSON.stringify(shots)) }], { purpose: 'storyboard' })

  const ctx: StepContext = {
    run: run!,
    step: step!,
    template: { key: 'series-setup', version: 1, name: '探针', genre: 'story', inputs: [], steps: [] } as never,
    def: {
      key: 'gen_refs',
      action: 'ai_image',
      title: '定妆照',
      inputs: {},
      params: { use_character_refs: true, use_style_preset: false, reuse_existing_refs: true },
      batch: { field: 'shots', maxConcurrent: 1, retry: 0 },
    } as never,
    input: { ref_mode: 'auto' },
    settings: { image: { provider, model, size: '1536x864', configId: endpoint.configId, configHash: endpoint.configHash } } as never,
    log: () => {},
    assetIdsOf: (key) => (key === 'shots' ? [shotsAsset!.id] : []),
    readText: readTextAsset,
    pathOf: async (id) => absPathOf((await db.select().from(assets).where(eq(assets.id, id)).limit(1))[0]!.relPath!),
    assetsOf: async (ids) => (ids.length ? await db.select().from(assets).where((await import('drizzle-orm')).inArray(assets.id, ids)) : []),
  }

  const adapter = getImageAdapter(provider)
  const originalGenerate = adapter.generate
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6QAAAABJRU5ErkJggg=='
  let generateCalls = 0
  adapter.generate = async () => {
    generateCalls += 1
    return { kind: 'base64', data: png, mime: 'image/png' }
  }
  let taskRows: Array<typeof genTasks.$inferSelect> = []
  try {
    await aiImage(ctx)
    taskRows = await db.select().from(genTasks).where(eq(genTasks.stepId, step!.id))
  } finally {
    adapter.generate = originalGenerate
    await db.update(apiConfigs).set({ isActive: 0 }).where(eq(apiConfigs.id, cfg!.id))
  }

  const activeRows = taskRows.filter((row) => row.status !== 'cancelled')
  const byShot = new Map<string, Record<string, any>>(activeRows.map((row) => [String((JSON.parse(row.params) as { shotId?: string }).shotId ?? ''), JSON.parse(row.params) as Record<string, unknown>]))
  const promptByShot = new Map<string, string>(activeRows.map((row) => [String((JSON.parse(row.params) as { shotId?: string }).shotId ?? ''), row.prompt ?? '']))

  await t('基准镜头与精确同名角色直接复用既有定妆照：只给状态变体建任务', () => {
    assert.equal(activeRows.length, 1, `仅「小小杨·梦境」应出图，实得活动任务 ${activeRows.map((row) => JSON.parse(row.params).shotId).join('、') || '无'}`)
    assert.ok(byShot.has('小小杨·梦境'), '状态变体必须建任务')
    assert.ok(!byShot.has('小小杨'), '裸名基准镜头复用已有定妆照，不得重画')
    assert.ok(!byShot.has('妈妈'), '精确同名角色复用已有定妆照，不得重画')
    assert.equal(generateCalls, 1, `适配器只应被调用一次，实得 ${generateCalls}`)
  })

  await t('复用镜头残留的待执行任务被标记取消，不留在队列里等下一次提交', () => {
    const stale = taskRows.find((row) => row.id === staleTask!.id)
    assert.ok(stale, '预置的基准镜头任务行应仍在')
    assert.equal(stale!.status, 'cancelled', `复用命中的残留任务应取消，实得 ${stale!.status}`)
    assert.match(stale!.errorMsg ?? '', /复用/, `取消原因应写明复用跳过，实得：${stale!.errorMsg}`)
  })

  await t('状态变体以既有定妆照为参考（实发列表含参考图、逐实体选择归属同一实体）', () => {
    const p = byShot.get('小小杨·梦境')!
    const sent = p.refAssetIds as number[]
    assert.ok(sent.includes(refA), `变体实发参考应含既有定妆照 #${refA}，实得 ${JSON.stringify(sent)}`)
    assert.ok((p.entityIds as number[]).includes(xiaoxiaoyang.id), `命中实体应是「小小杨（6个月）」#${xiaoxiaoyang.id}，实得 ${JSON.stringify(p.entityIds)}`)
    const selection = (p.refSelection ?? []) as Array<{ entityId: number; name: string; refs: Array<{ assetId: number }> }>
    const hit = selection.find((ent) => ent.entityId === xiaoxiaoyang.id)
    assert.ok(hit, `逐实体选择快照应归属 #${xiaoxiaoyang.id}，实得 ${JSON.stringify(selection)}`)
    assert.ok(hit!.refs.some((r) => r.assetId === refA), '逐实体选择应记录既有定妆照')
  })

  await t('状态变体的提示词仍带角色锚定（身份不因名称限定而塌）', () => {
    const prompt = promptByShot.get('小小杨·梦境') ?? ''
    assert.ok(prompt.includes('角色锚定'), `提示词应含角色锚定，实得：${prompt}`)
    assert.ok(prompt.includes('圆脸短发'), '锚定内容应是实体外貌')
  })
}
