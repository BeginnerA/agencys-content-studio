/** candidates 分册：多版本候选投影 / 选定补全提交 / 本地重合成（零模型调用） */
import { type M42Ctx , makePlan } from './lib'

export async function runCandidates(ctx: M42Ctx): Promise<void> {
  const { check, mkProject, tmp } = ctx
      const { db, initDb } = await import('../../../src/db')
      const { assets, creationMessages, creationSessions, genTasks, pipelineRuns, pipelineSteps } = await import('../../../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { app } = await import('../../../src/app')
      const { creationPlanSchema } = await import('../../../src/services/creation-chat/contract')
      const { creationDetail } = await import('../../../src/services/creation-chat/store')
      const { ensureProjectDirs, registerAsset, relPathOf, absPathOf, writeTextAsset } = await import('../../../src/services/storage')
      const { writeFileSync, rmSync } = await import('node:fs')
      const engine = await import('../../../src/pipeline/engine')
      const origStart = engine.engine.startRun.bind(engine.engine)
      let starts = 0
      engine.engine.startRun = ((runId: number) => { starts += 1; void runId; return 'started' }) as typeof engine.engine.startRun
      // 任何外部请求都必须被看见（计数后照旧阻断）：选片/重合成不得触发模型
      let netCalls = 0
      const blocker = globalThis.fetch
      globalThis.fetch = async (input) => { netCalls += 1; void input; throw new Error('探针禁止外部网络') }
      await initDb()

      try {
        const plan = creationPlanSchema.parse(makePlan('dynamic'))
        const projectId = await mkProject('m42-cand')
        ensureProjectDirs(projectId)
        const sb = await writeTextAsset(projectId, { name: '已批准分镜.json', purpose: 'storyboard', format: 'storyboard-json', content: JSON.stringify(plan.shots), params: {} })
        const [run] = await db.insert(pipelineRuns).values({ projectId, templateKey: 'easy-video', chainKind: 'easy', status: 'completed', input: JSON.stringify({ shots: [sb.id] }), createdAt: Date.now(), updatedAt: Date.now() }).returning()
        const runId = run!.id
        const defs: Array<[string, string]> = [['voice', 'tts'], ['captions', 'subtitle'], ['images', 'ai_image'], ['frames', 'ai_image'], ['motion', 'ai_video'], ['compose', 'ffmpeg_merge']]
        const stepRows = await db.insert(pipelineSteps).values(defs.map(([key, action], i) => ({
          runId, seq: i, stepKey: key, actionKey: action, title: key, status: 'succeeded',
          input: action === 'ai_image' || action === 'ai_video' ? JSON.stringify({ shots: [sb.id] }) : null,
          createdAt: Date.now(), updatedAt: Date.now(),
        }))).returning()
        const step = (key: string) => stepRows.find((s) => s.stepKey === key)!
        const [session] = await db.insert(creationSessions).values({
          projectId, requestKey: `m42cand${Date.now()}`, status: 'started', plan: JSON.stringify(plan), approvedPlan: JSON.stringify(plan),
          planRevision: 1, planHash: '0'.repeat(64), runHistory: '[]', runId, createdAt: Date.now(), updatedAt: Date.now(),
        }).returning()
        const sessionId = session!.id
        const img = async (name: string, shotId: string, taskId?: number, missing = false) => {
          const rel = relPathOf(projectId, 'images', `${name}.txt`)
          writeFileSync(absPathOf(rel), 'offline-fixture')
          const a = await registerAsset(projectId, { name, kind: 'image', relPath: rel, runId, stepId: step('frames').id, taskId, params: { shotId } })
          if (missing) rmSync(absPathOf(rel), { force: true })
          return a
        }
        const [task1] = await db.insert(genTasks).values({ projectId, runId, stepId: step('frames').id, kind: 'image', params: JSON.stringify({ shotId: 's1' }), status: 'succeeded', attempts: 2, createdAt: Date.now(), updatedAt: Date.now() }).returning()
        // 第 1 镜三个版本：在用 v1（重生成后用户又选回旧版）、任务最新 v2、文件已丢 v3
        const v1 = await img('f1a', 's1', task1!.id)
        const v2 = await img('f1b', 's1', task1!.id)
        const v3 = await img('f1c', 's1', task1!.id, true)
        const others = [await img('f2', 's2'), await img('f3', 's3')]
        await db.update(genTasks).set({ resultAssetId: v2.id }).where(eq(genTasks.id, task1!.id))
        const framesOut = [v1.id, others[0]!.id, others[1]!.id]
        await db.update(pipelineSteps).set({ output: JSON.stringify({ asset_ids: framesOut }) }).where(eq(pipelineSteps.id, step('frames').id))

        const detail0 = await creationDetail(sessionId)
        // 投影的 shots 对调用方是弱类型（视图随模板变化）：探针按候选看板契约收窄一次
        type ShotView = { image: { candidates: Array<{ assetId: number; available: boolean }>; selected: { assetId: number } | null } }
        const shotView = (i: number): ShotView => detail0.artifacts.shots[i] as unknown as ShotView
        const cand0 = shotView(0).image
        check(cand0.candidates.length === 3 && cand0.selected?.assetId === v1.id, '同镜多版本全部可见，在用者为 output 里的那一版')
        check(cand0.candidates.some((c) => c.assetId === v2.id && c.available) && cand0.candidates.find((c) => c.assetId === v3.id)?.available === false, '缺文件的候选以不可用占位保留（不静默消失）')
        check(shotView(1).image.candidates.length === 1 && shotView(2).image.candidates.length === 1, '无多版本的镜头只有一个候选（不虚构选择）')
        check(!JSON.stringify(detail0.artifacts).includes('relPath') && !JSON.stringify(detail0.artifacts).includes(tmp), '候选视图只含安全元信息，不外泄本地路径')

        const get = (q: string) => app.request(`/api/v1/creation-sessions/${sessionId}/board?${q}`)
        const boardRes = await get('step=frames')
        const board = await boardRes.json() as { shots?: Array<{ shotId: string; versions: unknown[]; selectedAssetId: number | null }>; repairable?: { ok: boolean } }
        check(boardRes.status === 200 && board.shots?.[0]?.versions.length === 3 && board.shots[0].selectedAssetId === v1.id && board.repairable?.ok === true, '候选看板直返工作台同一份聚合（版本×在用×可返修）')
        check((await get('step=compose')).status === 400 && (await get('step=motion')).status === 200, 'step 白名单只放开生成步（合成步无选片语义）')
        check((await app.request('/api/v1/creation-sessions/999999/board?step=frames')).status === 404, '不存在的会话 → 404')
        const [noRunSession] = await db.insert(creationSessions).values({ projectId, requestKey: `m42candnorun${Date.now()}`, status: 'draft', plan: JSON.stringify(plan), runHistory: '[]', createdAt: Date.now(), updatedAt: Date.now() }).returning()
        check((await app.request(`/api/v1/creation-sessions/${noRunSession!.id}/board?step=frames`)).status === 409, '尚未开始制作的会话 → 409（没有可候选版本）')

        const postSel = (data: unknown, sid = sessionId) => app.request(`/api/v1/creation-sessions/${sid}/selection`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
        // —— 只提一镜，其余镜头服务端补全为全量（子集替换语义不外露） ——
        const sel = await postSel({ stepKey: 'frames', picks: [{ shot_id: 's1', asset_id: v2.id }], idempotencyKey: 'm42sel-1' })
        const selBody = await sel.json() as { artifacts?: typeof detail0.artifacts }
        const out1 = JSON.parse(String((await db.select().from(pipelineSteps).where(eq(pipelineSteps.id, step('frames').id)))[0]!.output)).asset_ids as number[]
        check(sel.status === 200 && out1.length === 3 && out1[0] === v2.id && out1[1] === others[0]!.id && out1[2] === others[1]!.id, '漏提镜头不被剔除：服务端按在用值补全为全量')
        check((selBody.artifacts?.shots[0] as unknown as ShotView | undefined)?.image.selected?.assetId === v2.id, '选定返回的最新详情里在用版本已切换')
        // —— 归属与状态守卫 ——
        const foreignProject = await mkProject('m42-cand-foreign')
        ensureProjectDirs(foreignProject)
        const foreign = await img('foreign', 's1')
        await db.update(assets).set({ projectId: foreignProject }).where(eq(assets.id, foreign.id))
        const delAsset = await img('deleted', 's2')
        await db.update(assets).set({ deletedAt: Date.now() }).where(eq(assets.id, delAsset.id))
        const crossRun = await registerAsset(projectId, { name: 'crossrun', kind: 'image', relPath: relPathOf(projectId, 'images', 'crossrun.txt'), runId: 999999, stepId: 999999, params: { shotId: 's3' } })
        const bad = async (picks: Array<{ shot_id: string; asset_id: number }>) => await postSel({ stepKey: 'frames', picks, idempotencyKey: `m42sel-${picks[0]!.asset_id}` })
        check((await bad([{ shot_id: 's1', asset_id: foreign.id }])).status === 400, '他项目资产被拒（不越权选片）')
        check((await bad([{ shot_id: 's2', asset_id: delAsset.id }])).status === 400, '已删除资产不可选定')
        check((await bad([{ shot_id: 's3', asset_id: crossRun.id }])).status === 400, '跨 run 资产不可选定（不越权引用）')
        const afterBad = JSON.parse(String((await db.select().from(pipelineSteps).where(eq(pipelineSteps.id, step('frames').id)))[0]!.output)).asset_ids as number[]
        check(JSON.stringify(afterBad) === JSON.stringify(out1), '被拒的提交不产生部分改写（校验先于写入）')
        check((await postSel({ stepKey: 'frames', picks: [{ shot_id: 'ghost', asset_id: v1.id }], idempotencyKey: 'm42sel-ghost' })).status === 409, '分镜里不存在的镜头 → 409（不静默接受幽灵 id）')
        check((await postSel({ stepKey: 'frames', picks: [{ shot_id: 's1', asset_id: v1.id }], idempotencyKey: 'm42sel-x', hacker: 1 })).status === 422, '未知字段被 .strict() 拒绝')
        check((await postSel({ stepKey: 'frames', picks: [{ shot_id: 's1', asset_id: v1.id }] })).status === 422, '缺幂等键的写操作被拒')
        await db.update(pipelineRuns).set({ status: 'waiting_input' }).where(eq(pipelineRuns.id, runId))
        const activeRes = await bad([{ shot_id: 's1', asset_id: v1.id }])
        const activeCode = String((await activeRes.json() as { error?: { code?: string } }).error?.code)
        check(activeRes.status === 400 && activeCode === 'run_active', '等待审阅/在途期间不得改选版本（run_active 门禁原样透传，不塌成 503）')
        await db.update(pipelineRuns).set({ status: 'completed' }).where(eq(pipelineRuns.id, runId))

        // —— 本地重合成：只重置合成步，零模型调用 ——
        const postRec = (data: unknown) => app.request(`/api/v1/creation-sessions/${sessionId}/recompose`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
        const rec = await postRec({ idempotencyKey: 'm42rec-1' })
        const recBody = await rec.json() as { progress?: { status: string }; messages?: Array<{ payload: unknown; role: string }> }
        const composeRow = (await db.select().from(pipelineSteps).where(eq(pipelineSteps.id, step('compose').id)))[0]!
        const queuedRun = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId)))[0]!
        check(rec.status === 202 && composeRow.status === 'pending' && queuedRun.status === 'queued' && starts === 1, '重新合成 → 仅合成步回 pending、run 转排队并启动一次')
        check(netCalls === 0, '选片与重新合成全程零外部请求（本地合成，不调用付费模型）')
        const recMsgs = (await db.select().from(creationMessages).where(eq(creationMessages.sessionId, sessionId))).filter((m) => JSON.parse(String(m.payload)).kind === 'recompose')
        check(recMsgs.length === 1 && recMsgs[0]!.role === 'system' && recMsgs[0]!.content.includes('本地合成'), '重合成以可见 system 消息进对话流（不进 LLM 上下文）')
        check(recBody.progress?.status === 'queued' && !!recBody.messages?.some((m) => JSON.stringify(m.payload).includes('recompose')), '决策后返回最新快照（前端据此继续轮询回显新成片）')
        await db.update(pipelineRuns).set({ status: 'completed' }).where(eq(pipelineRuns.id, runId))
        await db.update(pipelineSteps).set({ status: 'succeeded' }).where(eq(pipelineSteps.id, step('compose').id))
        const replay = await postRec({ idempotencyKey: 'm42rec-1' })
        const replayCompose = (await db.select().from(pipelineSteps).where(eq(pipelineSteps.id, step('compose').id)))[0]!
        const replayMsgs = (await db.select().from(creationMessages).where(eq(creationMessages.sessionId, sessionId))).filter((m) => JSON.parse(String(m.payload)).kind === 'recompose')
        check(replay.status === 202 && starts === 1 && replayCompose.status === 'succeeded' && replayMsgs.length === 1, '同幂等键重放 → 不二次重置、不二次启动、不重复留言')
        const finalRel = relPathOf(projectId, 'exports', 'new-final.txt')
        writeFileSync(absPathOf(finalRel), 'offline-fixture')
        const newerFinal = await registerAsset(projectId, { name: 'new-final', kind: 'video', purpose: 'final_video', relPath: finalRel, runId, params: { delivery_checked: true } })
        const finalDetail = await creationDetail(sessionId)
        check(finalDetail.result?.videoId === newerFinal.id && (finalDetail.artifacts.shots[0] as unknown as ShotView | undefined)?.image.candidates.length === 3, '重合成后详情指向最新合格成片（不回退旧版），候选版本仍可见')
        check(netCalls === 0 && (await creationDetail(999999).catch(() => null)) === null, '详情读取不触发任何外部调用；不存在会话按错误处理')
      } finally {
        globalThis.fetch = blocker
        engine.engine.startRun = origStart as typeof engine.engine.startRun
      }
}
