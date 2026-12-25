/**
 * precision-rework 探针 · 历史 easy 链写面退场分节：
 * 历史 easy run 的返修/镜头/参数/合成配置/会话选片写入口一律 410 easy_retired，且拒绝先于任何写入、
 * 模型/网络调用与引擎启动；专业 route 运行的同名入口保持既有成功或原业务码。
 * 真实 HTTP（app.request）+ 隔离库，零付费零真实库。文件不带 probe- 前缀：是被主探针 import 的库。
 */
import { createHash } from 'node:crypto'
import type { Checker } from './probe-lib'
import { createFixtureTools } from './precision-rework-sections'

export async function runEasyRetiredWriteSection(checker: Checker): Promise<void> {
  const { check } = checker
  const { db, pipelineRuns, pipelineSteps, genTasks, assets, now, mkRun, mkFixture } = await createFixtureTools(97)
  const { eq } = await import('drizzle-orm')
  const { app } = await import('../src/app')
  const { engine } = await import('../src/pipeline/engine')
  const schema = await import('../src/db/schema')
  const { EASY_CHAIN_EXECUTE_DENIED_MESSAGE } = await import('../src/pipeline/chain')
  const { EASY_CHAIN_REWORK_DENIED_MESSAGE } = await import('../src/services/easy-chain-retire')
  const { OLD_CREATION_WRITE_RETIRED_MESSAGE } = await import('../src/services/creation-chat/retired-entry')
  const CASCADE_DENIED_MESSAGE = '所属运行来自已下线的轻松创作批准链，不再提供级联重跑；历史产物可在运行详情与素材库查看'

  const easyRunId = await mkRun('completed')
  await mkFixture(easyRunId)
  await db.update(pipelineRuns).set({ chainKind: 'easy' }).where(eq(pipelineRuns.id, easyRunId))
  const [easySession] = await db
    .insert(schema.creationSessions)
    .values({
      projectId: 97,
      requestKey: `easy-retired-write-session-${now}`,
      status: 'started',
      plan: '{}',
      approvedPlan: '{}',
      planRevision: 1,
      planHash: '0'.repeat(64),
      runHistory: '[]',
      runId: easyRunId,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  const easySessionId = easySession!.id
  await db.insert(schema.reworkRequests).values([
    { id: 'easy-ret-sub-1', projectId: 97, runId: easyRunId, stepKey: 'compose', requestKey: 'easy-ret-sub-1', requestHash: 'h-sub', state: 'ready', baseFingerprint: 'fp', changesJson: '[]', previewJson: '{"previewHash":"x"}', resultJson: '{}', createdAt: now, updatedAt: now },
    { id: 'easy-ret-ci-1', projectId: 97, runId: easyRunId, stepKey: 'compose', requestKey: 'easy-ret-ci-1', requestHash: 'h-ci', state: 'ready', baseFingerprint: 'fp', changesJson: '[]', previewJson: '{"previewHash":"x"}', resultJson: '{}', createdAt: now, updatedAt: now },
  ])

  const routeTools = await createFixtureTools(98)
  const routeRunId = await routeTools.mkRun('completed')
  await routeTools.mkFixture(routeRunId)
  const routeCfgRunId = await routeTools.mkRun('completed')
  await routeTools.mkFixture(routeCfgRunId)
  const routeRecomposeRunId = await routeTools.mkRun('completed')
  await routeTools.mkFixture(routeRecomposeRunId)

  const origStart = engine.startRun
  let engineStarts = 0
  engine.startRun = ((runId: number) => {
    engineStarts += 1
    void runId
    return 'started'
  }) as typeof engine.startRun
  const fetchBefore = globalThis.fetch
  let netCalls = 0
  globalThis.fetch = (async (input: unknown) => {
    netCalls += 1
    void input
    throw new Error('探针禁止外部网络')
  }) as typeof fetch

  const tableRows = async (table: unknown): Promise<unknown[]> => {
    const rows = (await db.select().from(table as never)) as Array<Record<string, unknown>>
    return [...rows].sort((a, b) => String(a.id).localeCompare(String(b.id)))
  }
  const snapTables = async (): Promise<string> => {
    const parts = await Promise.all(
      [
        ['pipelineRuns', pipelineRuns],
        ['pipelineSteps', pipelineSteps],
        ['genTasks', genTasks],
        ['assets', assets],
        ['usageRecords', schema.usageRecords],
        ['reworkRequests', schema.reworkRequests],
        ['creationSessions', schema.creationSessions],
      ].map(async ([name, table]) => [name, await tableRows(table)] as const),
    )
    return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
  }
  const readBody = async (res: Response): Promise<Record<string, unknown>> => {
    const text = await res.text()
    try {
      return JSON.parse(text) as Record<string, unknown>
    } catch {
      return { raw: text }
    }
  }
  const codeOf = (body: Record<string, unknown>): string => {
    const err = body['error']
    return err && typeof err === 'object' ? String((err as Record<string, unknown>)['code'] ?? '') : String(body['code'] ?? '')
  }
  const msgOf = (body: Record<string, unknown>): string => {
    const err = body['error']
    return err && typeof err === 'object' ? String((err as Record<string, unknown>)['message'] ?? '') : String(body['message'] ?? '')
  }
  const post = async (path: string, payload: unknown, method = 'POST'): Promise<Response> => await app.request(`/api/v1${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
  const easyCall = async (label: string, fn: () => Promise<Response>, expected = EASY_CHAIN_EXECUTE_DENIED_MESSAGE): Promise<void> => {
    const before = await snapTables()
    const net0 = netCalls
    const starts0 = engineStarts
    const res = await fn()
    const body = await readBody(res)
    const after = await snapTables()
    check(res.status === 410 && codeOf(body) === 'easy_retired' && msgOf(body) === expected && before === after && netCalls === net0 && engineStarts === starts0, `${label} → 410 easy_retired + 退场原句 + 七表 sha 不变 + 零出网 + 零启动（status=${res.status} code=${codeOf(body)} msgMatch=${msgOf(body) === expected} 七表不变=${before === after} net=${netCalls - net0} starts=${engineStarts - starts0}）`)
  }

  try {
    await easyCall('历史 easy run 字幕返修预览', () => post(`/runs/${easyRunId}/rework/preview`, { request_key: 'easy-ret-sub-pv', changes: [] }))
    await easyCall('历史 easy run 字幕解析', () => post(`/runs/${easyRunId}/rework/parse`, { request_key: 'easy-ret-parse', instruction: '把第一句改一下' }))
    await easyCall('历史 easy run 字幕确认应用', () => post(`/runs/${easyRunId}/rework/easy-ret-sub-1/apply`, { preview_hash: 'x' }))
    await easyCall('历史 easy run 合成输入能力', async () => await app.request(`/api/v1/runs/${easyRunId}/rework/compose-input/capability`))
    await easyCall('历史 easy run 合成输入预览', () => post(`/runs/${easyRunId}/rework/compose-input/preview`, { request_key: 'easy-ret-cip', changes: [] }))
    await easyCall('历史 easy run 合成输入确认应用', () => post(`/runs/${easyRunId}/rework/compose-input/easy-ret-ci-1/apply`, { preview_hash: 'x' }))
    await easyCall('历史 easy run 镜头编辑', () => post(`/runs/${easyRunId}/shots/edit`, { step_key: 'images', shots: [{ shot_id: 's1', image_prompt: 'x' }] }), EASY_CHAIN_REWORK_DENIED_MESSAGE)
    await easyCall('历史 easy run 镜头结构编辑', () => post(`/runs/${easyRunId}/shots/mutate`, { step_key: 'images', ops: [{ op: 'reorder', order: ['s1'] }] }), EASY_CHAIN_REWORK_DENIED_MESSAGE)
    await easyCall('历史 easy run 镜头选片', () => post(`/runs/${easyRunId}/shots/select`, { step_key: 'images', picks: [{ shot_id: 's1', asset_id: 1 }] }), EASY_CHAIN_REWORK_DENIED_MESSAGE)
    await easyCall(
      '历史 easy run 镜头上传',
      async () => {
        const form = new FormData()
        form.set('step_key', 'images')
        form.set('shot_id', 's1')
        form.set('file', new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }), 'upload.png')
        return await app.request(`/api/v1/runs/${easyRunId}/shots/upload`, { method: 'POST', body: form })
      },
      EASY_CHAIN_REWORK_DENIED_MESSAGE,
    )
    await easyCall('历史 easy run 镜头版本清理', () => post(`/runs/${easyRunId}/shots/cleanup`, { step_key: 'images' }), EASY_CHAIN_REWORK_DENIED_MESSAGE)
    await easyCall('历史 easy run 单镜重生成', () => post(`/runs/${easyRunId}/shots/regenerate`, { step_key: 'images', shot_id: 's1' }), EASY_CHAIN_REWORK_DENIED_MESSAGE)
    await easyCall('历史 easy run 重新合成', () => post(`/runs/${easyRunId}/recompose`, { step_key: 'compose' }), EASY_CHAIN_REWORK_DENIED_MESSAGE)
    await easyCall('历史 easy run 单步重跑', () => post(`/runs/${easyRunId}/steps/compose/rerun`, {}), EASY_CHAIN_REWORK_DENIED_MESSAGE)
    await easyCall('历史 easy run 级联重跑', () => post(`/runs/${easyRunId}/steps/compose/rerun-cascade`, {}), CASCADE_DENIED_MESSAGE)
    await easyCall('历史 easy run 会话选片', () => post(`/creation-sessions/${easySessionId}/selection`, { stepKey: 'frames', picks: [{ shot_id: 's1', asset_id: 1 }], idempotencyKey: 'easy-ret-sel' }), OLD_CREATION_WRITE_RETIRED_MESSAGE)
    await easyCall('历史 easy run 合成配置写入', () => post(`/runs/${easyRunId}/compose/config`, { transition: 'fade' }, 'PUT'), EASY_CHAIN_REWORK_DENIED_MESSAGE)
    await easyCall('历史 easy run 参数热调', () => post(`/runs/${easyRunId}/params`, {}, 'PATCH'))
    check(netCalls === 0 && engineStarts === 0, `历史 easy run 全写面拒绝全程零出网零启动（net=${netCalls} starts=${engineStarts}）`)

    /* ── 反向对照：专业 route 运行同名入口保持既有成功或原业务码（退场闸不得扩到活链） ── */
    const baselineMod = await import('../src/services/rework/baseline')
    const assessed = await baselineMod.assessSubtitleCapability(routeRunId, 'compose')
    const cueId = assessed.baseline?.cues[0]?.id ?? ''
    const routePreview = await post(`/runs/${routeRunId}/rework/preview`, { request_key: 'route-ret-pv', changes: [{ kind: 'subtitle-text', cueId, text: '专业链新第一句' }] })
    const routePreviewBody = (await readBody(routePreview)) as { outcome?: string; request_id?: string; preview?: { previewHash?: string } }
    check(routePreview.status === 200 && routePreviewBody.outcome === 'ready' && !!routePreviewBody.request_id && !!routePreviewBody.preview?.previewHash, `专业 route run 字幕返修预览仍成功（status=${routePreview.status} outcome=${String(routePreviewBody.outcome)}）`)
    const routeApplyStarts0 = engineStarts
    const routeApply = await post(`/runs/${routeRunId}/rework/${String(routePreviewBody.request_id)}/apply`, { preview_hash: String(routePreviewBody.preview?.previewHash) })
    const routeApplyBody = (await readBody(routeApply)) as { outcome?: string; result?: { enqueued?: boolean } }
    check(routeApply.status === 200 && routeApplyBody.outcome === 'applied' && routeApplyBody.result?.enqueued === true && engineStarts === routeApplyStarts0 + 1, `专业 route run 字幕确认应用仍成功并启动引擎一次（status=${routeApply.status} outcome=${String(routeApplyBody.outcome)} starts=${engineStarts - routeApplyStarts0}）`)
    const routeCfg = await post(`/runs/${routeCfgRunId}/compose/config`, { transition: 'fade' }, 'PUT')
    const routeCfgBody = (await readBody(routeCfg)) as { ok?: boolean; config?: { transition?: string } }
    check(routeCfg.status === 200 && routeCfgBody.ok === true && routeCfgBody.config?.transition === 'fade', `专业 route run 合成配置写入仍成功（status=${routeCfg.status}）`)
    const routeParams = await post(`/runs/${routeCfgRunId}/params`, {}, 'PATCH')
    const routeParamsBody = await readBody(routeParams)
    check(routeParams.status === 409 && codeOf(routeParamsBody) === 'run_settled', `专业 route run 参数热调保持原业务码（终态 409 run_settled，不被退场闸改成 410；status=${routeParams.status} code=${codeOf(routeParamsBody)}）`)
    const routeRecomposeStarts0 = engineStarts
    const routeRecompose = await post(`/runs/${routeRecomposeRunId}/recompose`, { step_key: 'compose' })
    const routeRecomposeBody = (await readBody(routeRecompose)) as { ok?: boolean }
    check(routeRecompose.status === 200 && routeRecomposeBody.ok === true && engineStarts === routeRecomposeStarts0 + 1, `专业 route run 重新合成仍成功并启动引擎一次（status=${routeRecompose.status} starts=${engineStarts - routeRecomposeStarts0}）`)
    check(netCalls === 0, `专业 route 对照全程零外部请求（net=${netCalls}）`)
  } finally {
    globalThis.fetch = fetchBefore
    engine.startRun = origStart
  }
}
