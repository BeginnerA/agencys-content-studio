/**
 * rework 分册：会话侧局部返修两个入口的退场拒绝钉。
 *
 * 本册原先钉的是返修机器的内部行为（解析预览单价、同幂等键重放、方案改写、旧分镜资产保留、
 * 400 other_failed 透传、未计价确认、动态只重置该镜视频、对话流留痕…）。这些机器今天对任何 run 都不可达：
 * 两个入口原先的唯一放行条件是 reworkContext 里 recipeOf(run) 非空，而 recipeOf 首行即
 * `if (!isEasyChainRun(run)) return null`（services/creation-chat/recipe.ts）——route/专业 run 恒拿 null；
 * 已下线批准链 run 则由入口自己的 410 在任何写入之前挡下。专业侧镜头返修另有真入口
 * services/shot/reset.ts 的 resetShotsForRework，本册下方对照针钉它对 chainKind=route 仍放行。
 * 机器体本轮按约定保留不删（只把调用点收口到入口闸），并由结构针把「保留机器零调用点」钉死：重新接线即红。
 */
import { type M42Ctx, type SeedOpts } from './lib'

export async function runRework(ctx: M42Ctx): Promise<void> {
  const { check, errOf, codeOf, makeReadySession, makeEasyRun, seedEndpoints } = ctx
      const { db, initDb } = await import('../../../src/db')
      const { assets, creationMessages, creationSessions, genTasks, pipelineRuns, pipelineSteps } = await import('../../../src/db/schema')
      const { and, eq } = await import('drizzle-orm')
      const { app } = await import('../../../src/app')
      const { recipeOf } = await import('../../../src/services/creation-chat/recipe')
      const { resetShotsForRework } = await import('../../../src/services/shot/reset')
      const { ensureProjectDirs } = await import('../../../src/services/storage')
      const engine = await import('../../../src/pipeline/engine')
      const origStart = engine.engine.startRun.bind(engine.engine)
      let starts = 0
      engine.engine.startRun = ((runId: number) => { starts += 1; void runId; return 'started' }) as typeof engine.engine.startRun
      // 退场后两个入口都不该再命中任何端点：旧针里「解析只调一次文本模型」是正常，今天命中即真缺陷
      let llmCalls = 0
      let mediaCalls = 0
      const blocker = globalThis.fetch
      globalThis.fetch = async (input: string | URL | Request) => {
        const url = String(input)
        if (!url.startsWith('http://localhost:0/offline')) throw new Error('探针禁止外部网络')
        if (!url.includes('/chat/completions')) {
          mediaCalls += 1
          throw new Error('返修入口不得直接调媒体生成')
        }
        llmCalls += 1
        return Response.json({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 30, total_tokens: 50 } })
      }
      await initDb()

      /** 已收敛的批准链会话：按历史落库口径直建 recipe/源资产/模板快照（makeEasyRun），执行痕迹手工补齐 */
      const fixture = async (mode: 'dynamic' | 'slideshow', over: SeedOpts = {}) => {
        await seedEndpoints(over)
        const ready = await makeReadySession(mode)
        const { runId } = await makeEasyRun(ready, { templateKey: 'easy-video' })
        ensureProjectDirs(ready.projectId)
        const t = Date.now()
        const defs: Array<[string, string]> = [['voice', 'tts'], ['captions', 'subtitle'], ['images', 'ai_image'], ['frames', 'ai_image'], ['motion', 'ai_video'], ['compose', 'ffmpeg_merge']]
        const stepRows = await db.insert(pipelineSteps).values(defs.map(([key, action], i) => ({ runId, seq: i, stepKey: key, actionKey: action, title: key, status: 'succeeded', createdAt: t, updatedAt: t }))).returning()
        const stepId = (k: string) => stepRows.find((r) => r.stepKey === k)!.id
        for (const [k, kind, field] of [['images', 'image', 'image_prompt'], ['motion', 'video', 'motion_prompt']] as const) {
          await db.insert(genTasks).values(ready.plan.shots.map((sh) => ({
            projectId: ready.projectId, runId, stepId: stepId(k), kind, prompt: String(sh[field]),
            params: JSON.stringify({ shotId: sh.id }), status: 'succeeded', attempts: 1, createdAt: t, updatedAt: t,
          })))
        }
        await db.update(pipelineRuns).set({ status: 'completed' }).where(eq(pipelineRuns.id, runId))
        const stepRow = async (k: string) => (await db.select().from(pipelineSteps).where(and(eq(pipelineSteps.runId, runId), eq(pipelineSteps.stepKey, k))))[0]!
        const runRow = async () => (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId)))[0]!
        const sessRow = async () => (await db.select().from(creationSessions).where(eq(creationSessions.id, ready.sessionId)))[0]!
        const msgs = async (kind: string) => (await db.select().from(creationMessages).where(eq(creationMessages.sessionId, ready.sessionId))).filter((m) => JSON.parse(String(m.payload)).kind === kind)
        return { ...ready, runId, stepRow, runRow, sessRow, msgs }
      }
      const post = (sid: number, tail: string, data: unknown) => app.request(`/api/v1/creation-sessions/${sid}/${tail}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
      const errOfRes = async (res: Response): Promise<{ error?: { code?: string; message?: string } }> => await res.json() as { error?: { code?: string; message?: string } }
      /** 六表快照：退场拒绝必须 run/步骤/任务/会话/留言/资产逐字节不动（updatedAt 不计，与端点余量探针同口径） */
      const snapOf = async (runId: number, sessionId: number, projectId: number): Promise<string> => {
        const rowsOf = async (table: any, where: any): Promise<string> => {
          const list: Array<Record<string, unknown>> = await db.select().from(table).where(where)
          return JSON.stringify(list.map(({ updatedAt: _u, ...rest }) => rest))
        }
        return JSON.stringify({
          run: await rowsOf(pipelineRuns, eq(pipelineRuns.id, runId)),
          steps: await rowsOf(pipelineSteps, eq(pipelineSteps.runId, runId)),
          tasks: await rowsOf(genTasks, eq(genTasks.runId, runId)),
          session: await rowsOf(creationSessions, eq(creationSessions.id, sessionId)),
          messages: await rowsOf(creationMessages, eq(creationMessages.sessionId, sessionId)),
          assets: await rowsOf(assets, eq(assets.projectId, projectId)),
        })
      }
      /** 退场拒绝的形状钉：410 + easy_retired + retired-entry 导出的写入口整句（会话侧返修机器已随批准链删除） */
      const retired = (status: number, body: { error?: { code?: string; message?: string } }): boolean =>
        status === 410 &&
        body.error?.code === 'easy_retired' &&
        body.error?.message === '轻松创作批准链已下线，旧版会话写入口不再受理，请使用智能创作对话工作区；历史产物仍可查看'

      try {
        // —— slideshow 夹具：解析与确认各自 410、六表不变、零启动、零模型、零留痕 ——
        const a = await fixture('slideshow')
        const startsA = starts
        const baseA = await snapOf(a.runId, a.sessionId, a.projectId)
        const planRes = await post(a.sessionId, 'rework/plan', { instruction: '第 2 镜改成夜晚街景，霓虹反光', requestKey: 'm42rwp-1' })
        const planBody = await errOfRes(planRes)
        check(
          retired(planRes.status, planBody) && (await snapOf(a.runId, a.sessionId, a.projectId)) === baseA && llmCalls === 0 && (await a.msgs('rework_plan')).length === 0,
          `easy run 返修解析 → 410 easy_retired 且六表逐字节不变、零模型调用、零解析留痕（status=${planRes.status} code=${String(planBody.error?.code)} llmCalls=${llmCalls} starts=${starts}/${startsA}）`,
        )
        const applyPayload = { planRevision: 1, planHash: String((await a.sessRow()).planHash), idempotencyKey: 'm42rwa-1', acceptUnpriced: false, ops: [{ shot_id: 's2', image_prompt: '夜晚街景，霓虹反光' }] }
        const applyRes = await post(a.sessionId, 'rework', applyPayload)
        const applyBody = await errOfRes(applyRes)
        check(
          retired(applyRes.status, applyBody) && (await snapOf(a.runId, a.sessionId, a.projectId)) === baseA && starts === startsA && (await a.msgs('rework')).length === 0,
          `easy run 确认返修 → 410 easy_retired 且六表逐字节不变、零启动、零返修留言（status=${applyRes.status} code=${String(applyBody.error?.code)} 不变=${(await snapOf(a.runId, a.sessionId, a.projectId)) === baseA} starts=${starts}/${startsA}）`,
        )
        const replayRes = await post(a.sessionId, 'rework', applyPayload)
        const replayBody = await errOfRes(replayRes)
        check(
          retired(replayRes.status, replayBody) && (await snapOf(a.runId, a.sessionId, a.projectId)) === baseA && starts === startsA,
          `同幂等键重放退场入口 → 仍 410、仍零写入、仍零启动（旧幂等锚点已不存在，重试安全由拒绝本身保证）`,
        )
        // —— 与被拒机器无关的旁证针（原册同项保留，退场后仍成立） ——
        // 原「执行期来源核验全链通过」这条对照针随核验本体删除；改用读侧自证：run 的 recipe 投影与会话批准锚点仍自洽
        const ctrlRecipe = recipeOf(await a.runRow())
        const ctrlApproved = (await a.sessRow()).approvedPlan
          ? (JSON.parse(String((await a.sessRow()).approvedPlan)) as { plan?: { title?: string } })
          : null
        check(!!ctrlRecipe && !!ctrlApproved && ctrlApproved.plan?.title === ctrlRecipe.plan.title, '对照基线：拒绝未篡改批准方案——run 的 recipe 投影与会话批准锚点仍自洽（退场钉不是因为夹具坏）')
        const regen = await app.request(`/api/v1/runs/${a.runId}/shots/regenerate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ step_key: 'images', shot_id: 's2' }) })
        const regenBody = await errOfRes(regen)
        check(regen.status === 410 && regenBody.error?.code === 'easy_retired' && regenBody.error?.message === '所属运行来自已下线的轻松创作批准链，不再提供单步重跑、镜头返修或重新合成；历史产物可在运行详情与素材库查看', '通用工作台单镜重生成对历史 easy run → 410 easy_retired 且透出执行侧同一句退场文案（退场闸先于创作模板分档）')
        const gateOrder = await codeOf(() => resetShotsForRework(a.runId, [{ stepKey: 'images', shots: [{ shotId: 's1', prompt: 'x' }] }], { allowCreation: false }))
        check(gateOrder === 'easy_retired', `共享返修原语对 easy run 先落链身份闸，不再走「未显式 allowCreation → creation_confirmation_required」分档（实际 code=${gateOrder}）`)
        check((await a.stepRow('compose')).status === 'succeeded' && (await a.stepRow('images')).status === 'succeeded', '拒绝不把任何步骤打回 pending（原「目标步与合成步一并回 pending」机器一次没跑）')

        // —— dynamic 夹具：原钉「只重置该镜视频、首帧保持成功、动态提示词改写进方案」 ——
        const b = await fixture('dynamic')
        const baseB = await snapOf(b.runId, b.sessionId, b.projectId)
        const bPlan = await post(b.sessionId, 'rework/plan', { instruction: '第 3 镜动起来更慢', requestKey: 'm42rwp-b' })
        const bApply = await post(b.sessionId, 'rework', { planRevision: 1, planHash: String((await b.sessRow()).planHash), idempotencyKey: 'm42rwa-b', acceptUnpriced: false, ops: [{ shot_id: 's3', motion_prompt: '镜头缓慢右移，光斑流动' }] })
        check(
          retired(bPlan.status, await errOfRes(bPlan)) && retired(bApply.status, await errOfRes(bApply)) && (await snapOf(b.runId, b.sessionId, b.projectId)) === baseB && llmCalls === 0 && starts === startsA,
          '动态成片模式的两个返修入口同样只拒不写（首帧/视频任务与批准方案零变化，不存在级联重做可言）',
        )

        // —— 未计价夹具：原钉「显式接受未计价项后才执行」「未接受 → 409 unpriced」 ——
        const c = await fixture('slideshow', { unpriced: ['image'] })
        const baseC = await snapOf(c.runId, c.sessionId, c.projectId)
        const cNoAccept = await post(c.sessionId, 'rework', { planRevision: 1, planHash: String((await c.sessRow()).planHash), idempotencyKey: 'm42rwa-c1', acceptUnpriced: false, ops: [{ shot_id: 's1', image_prompt: '清晨逆光，雾气未散' }] })
        const cAccept = await post(c.sessionId, 'rework', { planRevision: 1, planHash: String((await c.sessRow()).planHash), idempotencyKey: 'm42rwa-c2', acceptUnpriced: true, ops: [{ shot_id: 's1', image_prompt: '清晨逆光，雾气未散' }] })
        const cNoBody = await errOfRes(cNoAccept)
        const cYesBody = await errOfRes(cAccept)
        check(
          retired(cNoAccept.status, cNoBody) && retired(cAccept.status, cYesBody) && (await snapOf(c.runId, c.sessionId, c.projectId)) === baseC && starts === startsA,
          `存在未计价项时退场闸先落 410，不再走 409 unpriced / 接受后执行（实际 code=${String(cNoBody.error?.code)}/${String(cYesBody.error?.code)}）`,
        )

        // —— 退场早于字段契约：形状校验随写侧机器一起删除，任何 body 都只撞同一枚入口拒绝 ——
        const strict = await post(a.sessionId, 'rework', { ...applyPayload, hacker: 1 })
        check(retired(strict.status, await errOfRes(strict)), '未知字段同样只落 410（原 422 .strict() 校验随返修机器删除，不再存在字段分支）')
        const noKey = await post(a.sessionId, 'rework', { planRevision: 1, planHash: 'x', acceptUnpriced: false, ops: [{ shot_id: 's1', image_prompt: 'x' }] })
        check(retired(noKey.status, await errOfRes(noKey)), '缺幂等键的返修同样只落 410（幂等锚点已不存在，重试安全由拒绝本身承担）')
        check((await post(999999, 'rework/plan', { instruction: '第 1 镜改夜景', requestKey: 'm42rwp-404' })).status === 404, '不存在的会话 → 404（sessionRow 排在退场闸之前）')
        const noRun = await makeReadySession('slideshow')
        check((await post(noRun.sessionId, 'rework/plan', { instruction: '第 1 镜改夜景', requestKey: 'm42rwp-nr' })).status === 410, '尚未开始制作的会话由原 409 no_run 改落 410（入口不再按 run 状态分档，如实登记）')

        // —— 对照针：退场只收口会话侧入口，共享返修原语对 route run 仍放行 ——
        const rp = await makeReadySession('slideshow')
        const [routeRun] = await db.insert(pipelineRuns).values({ projectId: rp.projectId, templateKey: 'm42-gate-probe', chainKind: 'route', status: 'completed', input: '{}', createdAt: Date.now(), updatedAt: Date.now() }).returning()
        const [rStep] = await db.insert(pipelineSteps).values({ runId: routeRun!.id, seq: 0, stepKey: 'images', actionKey: 'ai_image', title: '生成画面', status: 'succeeded', createdAt: Date.now(), updatedAt: Date.now() }).returning()
        const [rTask] = await db.insert(genTasks).values({ projectId: rp.projectId, runId: routeRun!.id, stepId: rStep!.id, kind: 'image', prompt: '旧提示词', params: JSON.stringify({ shotId: 's1' }), status: 'succeeded', attempts: 1, createdAt: Date.now(), updatedAt: Date.now() }).returning()
        const rErr = await resetShotsForRework(routeRun!.id, [{ stepKey: 'images', shots: [{ shotId: 's1', prompt: '新提示词' }] }], { allowCreation: false }).then(() => null, (e: unknown) => e as { code?: string })
        const rRow = (await db.select().from(genTasks).where(eq(genTasks.id, rTask!.id)))[0]!
        check(
          recipeOf(routeRun!) === null && String(rErr?.code) !== 'easy_retired' && rRow.status === 'pending' && rRow.prompt === '新提示词',
          `对照：chainKind=route 的 run 走共享返修原语仍真实放行（code=${String(rErr?.code ?? 'ok')}、任务态=${rRow.status}、提示词=${String(rRow.prompt)}），专业侧未被会话侧退场误杀`,
        )
        // 旧幂等锚点与状态门禁不再被触达：批准链 run 的失败步骤也不再落 400 other_failed，而是 410
        await db.update(pipelineSteps).set({ status: 'failed' }).where(and(eq(pipelineSteps.runId, a.runId), eq(pipelineSteps.stepKey, 'voice')))
        const ofRes = await post(a.sessionId, 'rework', { ...applyPayload, idempotencyKey: 'm42rwa-of' })
        const ofBody = await errOfRes(ofRes)
        check(ofRes.status === 410 && String(ofBody.error?.code) === 'easy_retired', `范围外失败步骤 + easy run → 410 easy_retired 覆盖原 400 other_failed 通道（实际 status=${ofRes.status} code=${String(ofBody.error?.code)}）`)

        // —— 结构针（负向）：会话侧返修机器必须不在盘上，路由不得再引用任何返修领域函数 ——
        const { REPO_ROOT } = await import('../../probe-lib')
        const { join } = await import('node:path')
        const read = async (rel: string): Promise<string> => (await import('node:fs')).readFileSync(join(REPO_ROOT, 'apps/server', rel), 'utf8')
        const { existsSync } = await import('node:fs')
        const reworkFileGone = !existsSync(join(REPO_ROOT, 'apps/server/src/services/creation-chat/rework.ts'))
        const routeSrc = await read('src/routes/creation-chat.ts')
        const reworkEntries = routeSrc.split('\n').filter((l) => l.includes(':id/rework'))
        check(
          reworkFileGone && (routeSrc.match(/\bplanRework\b|\bapplyRework\b/g) ?? []).length === 0 &&
          reworkEntries.length === 2 && reworkEntries.every((l) => l.includes('retiredWrite(')),
          `会话侧返修机器已删除：rework.ts 不在盘上=${reworkFileGone}、路由零领域函数引用、两个返修条目都直连退场拒绝（实得 ${reworkEntries.length} 条）`,
        )
        check(llmCalls === 0 && mediaCalls === 0 && starts === startsA, '全册退场拒绝零模型调用、零媒体调用、零引擎启动（返修不再产生任何计费面）')
      } finally {
        globalThis.fetch = blocker
        engine.engine.startRun = origStart as typeof engine.engine.startRun
      }
}
