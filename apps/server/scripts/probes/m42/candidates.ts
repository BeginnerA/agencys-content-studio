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
      const { writeFileSync, rmSync, readFileSync } = await import('node:fs')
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
        check(boardRes.status === 200 && board.shots?.[0]?.versions.length === 3 && board.shots[0].selectedAssetId === v1.id && board.repairable?.ok === false, '候选看板直返工作台同一份聚合（历史 easy run 读面仍返回版本×在用，返修判定按链身份退场为不可返修）')
        check((await get('step=compose')).status === 400 && (await get('step=motion')).status === 200, 'step 白名单只放开生成步（合成步无选片语义）')
        check((await app.request('/api/v1/creation-sessions/999999/board?step=frames')).status === 404, '不存在的会话 → 404')
        const [noRunSession] = await db.insert(creationSessions).values({ projectId, requestKey: `m42candnorun${Date.now()}`, status: 'draft', plan: JSON.stringify(plan), runHistory: '[]', createdAt: Date.now(), updatedAt: Date.now() }).returning()
        check((await app.request(`/api/v1/creation-sessions/${noRunSession!.id}/board?step=frames`)).status === 409, '尚未开始制作的会话 → 409（没有可候选版本）')

        const postSel = (data: unknown, sid = sessionId) => app.request(`/api/v1/creation-sessions/${sid}/selection`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
        /** 旧版会话写入口的退场句式钉：选片 / 重新合成 / 返修共用 retired-entry 导出的那一句写入口文案 */
        const retiredWrite = (status: number, body: { error?: { code?: string; message?: string } }): boolean =>
          status === 410 &&
          body.error?.code === 'easy_retired' &&
          body.error?.message === '轻松创作批准链已下线，旧版会话写入口不再受理，请使用智能创作对话工作区；历史产物仍可查看'
        // —— 历史 easy run 选片：写入口整族退场，先于看板读取与任何写入 ——
        const framesBeforeEasySel = String((await db.select().from(pipelineSteps).where(eq(pipelineSteps.id, step('frames').id)))[0]!.output)
        const easySel = await postSel({ stepKey: 'frames', picks: [{ shot_id: 's1', asset_id: v1.id }], idempotencyKey: 'm42sel-easy' })
        const easySelBody = await easySel.json() as { error?: { code?: string; message?: string } }
        const framesAfterEasySel = String((await db.select().from(pipelineSteps).where(eq(pipelineSteps.id, step('frames').id)))[0]!.output)
        check(
          easySel.status === 410 && easySelBody.error?.code === 'easy_retired' && framesAfterEasySel === framesBeforeEasySel,
          `历史 easy run 选片 → 410 easy_retired 且步骤产物未被改写（status=${easySel.status} code=${String(easySelBody.error?.code)} 不变=${framesAfterEasySel === framesBeforeEasySel}）`,
        )
        // 入口级鉴别针：临时移除合法生成步 images 的步骤行——写入口整族退场时步骤行缺失仍落同一枚 410，
        // 说明拒绝发生在读取看板之前；若把入口接回旧机器，这里会先撞 404 not_found 而判红。
        const imagesStep = step('images')
        await db.delete(pipelineSteps).where(eq(pipelineSteps.id, imagesStep.id))
        const earlySel = await postSel({ stepKey: 'images', picks: [{ shot_id: 's1', asset_id: v1.id }], idempotencyKey: 'm42sel-easy-early' })
        const earlyBody = await earlySel.json() as { error?: { code?: string; message?: string } }
        const { id: restoredStepId, ...restoredStep } = imagesStep
        await db.insert(pipelineSteps).values({ id: restoredStepId, ...restoredStep })
        check(
          retiredWrite(earlySel.status, earlyBody),
          `历史 easy run 选片入口先于看板步骤读取：步骤行缺失仍先落 410 easy_retired + 写入口退场整句（status=${earlySel.status} code=${String(earlyBody.error?.code)}）`,
        )
        // —— 退场按「入口」而非「链身份」收窄：chainKind=route 的会话侧选片/重合成同样 410 ——
        // 专业工作台的镜头写入口是运行级路由 `/api/v1/runs/:id/shots/**`（选片语义由 shot 层探针看守），
        // 会话侧这条代理入口在前端已无调用方，整族关掉不会误杀活链。
        await db.update(pipelineRuns).set({ chainKind: 'route' }).where(eq(pipelineRuns.id, runId))
        const routeSel = await postSel({ stepKey: 'frames', picks: [{ shot_id: 's1', asset_id: v2.id }], idempotencyKey: 'm42sel-route' })
        const routeSelBody = await routeSel.json() as { error?: { code?: string; message?: string } }
        const framesAfterRouteSel = String((await db.select().from(pipelineSteps).where(eq(pipelineSteps.id, step('frames').id)))[0]!.output)
        check(
          retiredWrite(routeSel.status, routeSelBody) && framesAfterRouteSel === framesBeforeEasySel,
          `chainKind=route 的会话侧选片也回同一枚 410 且步骤产物一字不动（代理入口不按链身份分流；实得 ${routeSel.status} 不变=${framesAfterRouteSel === framesBeforeEasySel}）`,
        )
        const routeRec = await app.request(`/api/v1/creation-sessions/${sessionId}/recompose`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idempotencyKey: 'm42rec-route' }) })
        const routeRecBody = await routeRec.json() as { error?: { code?: string; message?: string } }
        check(retiredWrite(routeRec.status, routeRecBody) && starts === 0, `chainKind=route 的会话侧重新合成同样 410、零引擎启动（旧「route 会话仍可从代理入口重合成」通道已收口到运行级路由）`)
        // 越界请求形状不再有意义：字段校验随写侧机器一起删除，任何 body 都撞到同一枚入口退场拒绝
        const badBodies = await Promise.all([
          postSel({ stepKey: 'frames', picks: [{ shot_id: 'ghost', asset_id: v1.id }], idempotencyKey: 'm42sel-ghost' }),
          postSel({ stepKey: 'frames', picks: [{ shot_id: 's1', asset_id: v1.id }], idempotencyKey: 'm42sel-x', hacker: 1 }),
          postSel({ stepKey: 'frames', picks: [{ shot_id: 's1', asset_id: v1.id }] }),
        ])
        const badShapes = await Promise.all(badBodies.map(async (r) => retiredWrite(r.status, await r.json() as { error?: { code?: string; message?: string } })))
        check(badShapes.every(Boolean), `幽灵镜头 / 未知字段 / 缺幂等键三种请求都只得到入口退场拒绝（原 409/422 分支随写面删除，构造不出探进机器的请求）`)
        await db.update(pipelineRuns).set({ chainKind: 'easy', status: 'completed' }).where(eq(pipelineRuns.id, runId))
        const afterSelDetail = await creationDetail(sessionId)
        check((afterSelDetail.artifacts.shots[0] as unknown as ShotView | undefined)?.image.selected?.assetId === v1.id, '被拒的选片不把详情投影里的在用版本切走（读面仍指向原选中版本）')

        // —— 本地重合成已随批准链退场：easy run 的入口必须 410，且六表逐字节不动、零启动 ——
        // 原钉「重置合成步 / 可见 system 留言 / 返回最新快照 / 同幂等键重放」四枚机器内部行为，
        // 退场后 easy 侧不再有能跑到这些机器的调用方，按拒绝钉改写；机器本身的活调用方由下方结构针看守。
        const postRec = (data: unknown) => app.request(`/api/v1/creation-sessions/${sessionId}/recompose`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
        const rowsOf = async (table: any, where: any): Promise<string> => {
          const list: Array<Record<string, unknown>> = await db.select().from(table).where(where)
          return JSON.stringify(list.map(({ updatedAt: _u, ...rest }) => rest))
        }
        const snap = async (): Promise<string> => JSON.stringify({
          run: await rowsOf(pipelineRuns, eq(pipelineRuns.id, runId)),
          steps: await rowsOf(pipelineSteps, eq(pipelineSteps.runId, runId)),
          tasks: await rowsOf(genTasks, eq(genTasks.runId, runId)),
          session: await rowsOf(creationSessions, eq(creationSessions.id, sessionId)),
          messages: await rowsOf(creationMessages, eq(creationMessages.sessionId, sessionId)),
          assets: await rowsOf(assets, eq(assets.projectId, projectId)),
        })
        /** 退场拒绝的正文钉（不含状态码）：code easy_retired + 写入口退场整句 */
        const retiredBody = (body: { error?: { code?: string; message?: string } }): boolean =>
          body.error?.code === 'easy_retired' &&
          String(body.error?.message) === '轻松创作批准链已下线，旧版会话写入口不再受理，请使用智能创作对话工作区；历史产物仍可查看'
        const recMsgCount = async (): Promise<number> =>
          (await db.select().from(creationMessages).where(eq(creationMessages.sessionId, sessionId))).filter((m) => JSON.parse(String(m.payload)).kind === 'recompose').length

        const startsBeforeRec = starts
        const beforeRec = await snap()
        const rec = await postRec({ idempotencyKey: 'm42rec-1' })
        const recBody = await rec.json() as { error?: { code?: string; message?: string } }
        const afterRec = await snap()
        check(
          retiredBody(recBody) && beforeRec === afterRec && starts === startsBeforeRec && (await recMsgCount()) === 0 && netCalls === 0,
          `easy run 重新合成 → 只拒不写：拒绝正文为 easy_retired 退场句式，且 run/步骤/任务/会话/留言/资产六表逐字节不变、零启动、零留言、零外部请求（status=${rec.status} code=${String(recBody.error?.code)} 不变=${beforeRec === afterRec} starts=${starts}/${startsBeforeRec}）`,
        )
        check(
          rec.status === 410,
          `退场拒绝的状态码保真：重新合成入口须以 410 回绝（实测 ${rec.status} —— 会话侧 candidates 的 WorkbenchError→CreationError 状态映射只放行 404/409，把闸抛出的 410 塌成 400；410 属设计内显式拒绝，降级即掩盖）`,
        )
        await db.update(pipelineRuns).set({ status: 'completed' }).where(eq(pipelineRuns.id, runId))
        const replay = await postRec({ idempotencyKey: 'm42rec-1' })
        const replayBody = await replay.json() as { error?: { code?: string; message?: string } }
        check(
          retiredBody(replayBody) && replay.status === rec.status && (await snap()) === afterRec && starts === startsBeforeRec && (await recMsgCount()) === 0,
          '同幂等键重放退场入口 → 同一拒绝、仍零写入、仍零启动、仍零留言（网络重试不会把拒绝变成执行，幂等锚点改由拒绝本身承担）',
        )
        // —— 带 subtitleBurn 的重新合成：链闸必须先于 _compose 落库（历史写序违规是先改写 run.input 再 410）——
        const burnBefore = await snap()
        const burnStarted = starts
        const burn = await postRec({ idempotencyKey: 'm42rec-burn-1', subtitleBurn: true })
        const burnBody = await burn.json() as { error?: { code?: string; message?: string } }
        const burnAfter = await snap()
        check(
          retiredBody(burnBody) && burn.status === 410 && burnBefore === burnAfter && starts === burnStarted && (await recMsgCount()) === 0,
          `easy run 带 subtitleBurn 重新合成 → 链闸先于字幕烧录开关落库：410 easy_retired 且六表逐字节不变（run.input 的 _compose 未被抢写）、零启动、零留言（status=${burn.status} code=${String(burnBody.error?.code)} 不变=${burnBefore === burnAfter} starts=${starts}/${burnStarted}）`,
        )
        check(netCalls === 0, '选片与重新合成全程零外部请求（本地合成，不调用付费模型）')
        // 结构针：已下线批准链的返修写面按「消费文件清单」逐面数链身份咽喉，站点增减即红（漏一个入口=一条未退场的付费写面）。
        // 扫描域不能只放原语定义所在的那一个文件：拒绝原语定义在 services/shot/reset.ts，历史会话侧入口曾在自己的文件里
        // import 并调用它，只扫定义文件就会把跨包消费方的咽喉数成缺位——计数对、判据错，红的是针而不是闸。
        // 会话侧候选文件登记为 0：那里的选片/重合成机器已删除，出现任何一次调用都说明旧写面回潮。
        const { REPO_ROOT } = await import('../../probe-lib')
        const { join } = await import('node:path')
        const CHOKES: Array<{ rel: string; calls: number }> = [
          { rel: 'apps/server/src/services/shot/reset.ts', calls: 2 },
          { rel: 'apps/server/src/services/creation-chat/candidates.ts', calls: 0 },
        ]
        const chokeSites = CHOKES.map((c) => {
          const src = readFileSync(join(REPO_ROOT, c.rel), 'utf8')
          return { ...c, got: (src.match(/\bassertNotEasyRework\(run\)/g) ?? []).length, src }
        })
        const totalCalls = chokeSites.reduce((n, c) => n + c.got, 0)
        // 镜头返修走的是同文件里的内联闸（不经原语），按函数体切片判，避免同文件的其它 isEasyChainRun 顶替它过关
        const resetBody = (() => {
          const src = chokeSites[0]!.src
          const from = src.indexOf('export async function resetShotsForRework(')
          const next = src.indexOf('\nexport ', from + 1)
          return from < 0 ? '' : src.slice(from, next < 0 ? src.length : next)
        })()
        const shotGate = /if \(isEasyChainRun\(run\)\)/.test(resetBody)
        check(
          totalCalls === 2 && chokeSites.every((c) => c.got === c.calls) && shotGate,
          `运行级通用重合成/单步重跑两处 + 镜头返修内联闸的链身份咽喉计数 = 登记清单（${chokeSites.map((c) => `${c.rel.replace('apps/server/src/services/', '')} 调用 ${c.got}/${c.calls}`).join('；')}，合计 ${totalCalls}/2；扫描域 ${chokeSites.length} 个消费文件；resetShotsForRework 体内 isEasyChainRun 内联闸 ${shotGate}）`,
        )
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
