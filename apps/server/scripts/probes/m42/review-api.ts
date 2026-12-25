/** review-api 分册：会话侧闸门代理端点退场后的拒绝形状（410 / 零写入 / 零委派 / 拒绝早于字段与归属校验） */
import { type M42Ctx } from './lib'

export async function runReviewApi(ctx: M42Ctx): Promise<void> {
  const { check, makeReadySession, makeEasyRun, mkProject } = ctx
      const { db } = await import('../../../src/db')
      const { assets, creationMessages, creationSessions, genTasks, pipelineRuns, pipelineSteps } = await import('../../../src/db/schema')
      const { and, eq } = await import('drizzle-orm')
      const { app } = await import('../../../src/app')
      const { creationDetail } = await import('../../../src/services/creation-chat/store')
      const { ensureProjectDirs, relPathOf, absPathOf, registerAsset } = await import('../../../src/services/storage')
      const { writeFileSync, existsSync } = await import('node:fs')
      const engine = await import('../../../src/pipeline/engine')
      const origStart = engine.engine.startRun.bind(engine.engine)
      let starts = 0
      engine.engine.startRun = ((runId: number) => { void runId; starts += 1; return 'started' }) as typeof engine.engine.startRun

      // 真模板 run 的媒体步骤无法离线执行 → 按引擎落库口径直插「等待审阅」步骤行，再走真端点取拒绝形状
      const waitingRun = async (mode: 'dynamic' | 'slideshow', stepKey: string, title: string) => {
        const ready = await makeReadySession(mode)
        // 确认链写侧已退场：按历史落库口径直建审阅变体 run（模板快照固化 gate）
        const { runId } = await makeEasyRun(ready, { templateKey: 'easy-video-review' })
        ensureProjectDirs(ready.projectId)
        const seq = ['voice', 'captions', 'images', 'frames', 'motion', 'compose']
        await db.insert(pipelineSteps).values(seq.map((key, i) => ({
          runId, seq: i, stepKey: key, actionKey: key === 'voice' ? 'tts' : key === 'compose' ? 'ffmpeg_merge' : 'ai_image', title: key,
          status: key === stepKey ? 'waiting_input' : i < seq.indexOf(stepKey) ? 'succeeded' : 'pending', createdAt: Date.now(), updatedAt: Date.now(),
        })))
        const rel = relPathOf(ready.projectId, 'shot_image', `${stepKey}-${Date.now()}.txt`)
        writeFileSync(absPathOf(rel), 'offline-fixture')
        const asset = await registerAsset(ready.projectId, { name: `${stepKey}-1`, kind: 'image', relPath: rel, runId, params: { shotId: 's1' } })
        await db.update(pipelineSteps).set({ output: JSON.stringify({ asset_ids: [asset.id] }) }).where(and(eq(pipelineSteps.runId, runId), eq(pipelineSteps.stepKey, stepKey)))
        await db.update(pipelineRuns).set({ status: 'waiting_input', currentStepKey: stepKey }).where(eq(pipelineRuns.id, runId))
        return { ...ready, runId }
      }
      const post = (id: number, data: unknown) => app.request(`/api/v1/creation-sessions/${id}/gate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
      const stepRow = async (runId: number, key: string) => (await db.select().from(pipelineSteps).where(and(eq(pipelineSteps.runId, runId), eq(pipelineSteps.stepKey, key))))[0]!
      const gateMessages = async (id: number) => (await db.select().from(creationMessages).where(eq(creationMessages.sessionId, id))).filter((m) => JSON.parse(String(m.payload)).kind === 'gate')

      /** 六表快照：退场拒绝必须做到 run/步骤/任务/会话/留言/资产逐字节不动（updatedAt 不计，与端点余量探针同口径） */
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
      /**
       * 会话侧写入口退场句式钉。旧版按链身份分流的审阅句式已随 gate.ts 一起删除，
       * 现在整族写入口共用 retired-entry 里的「写入口」那一句——与工作台侧「所属运行来自已下线的…」分属两族。
       */
      const retiredGate = (status: number, body: { error?: { code?: string; message?: string } }): boolean =>
        status === 410 &&
        body.error?.code === 'easy_retired' &&
        body.error?.message === '轻松创作批准链已下线，旧版会话写入口不再受理，请使用智能创作对话工作区；历史产物仍可查看'
      const errOfRes = async (res: Response): Promise<{ error?: { code?: string; message?: string } }> => await res.json() as { error?: { code?: string; message?: string } }

      try {
        check((await post(999999, { stepKey: 'images', decision: 'approve', idempotencyKey: 'm42gate-404-1' })).status === 404, '不存在的会话 → 404（不新建兜底行）')
        // —— 批准链 run：审阅决策已退场，钉 410 + 六表零写入 + 零启动 + 零留言 ——
        // 原钉「返回最新快照 / 走真引擎闸门 / 面板回落 / system 留言 / 幂等重放 / reject 整步重做 / 计费警示」七枚，
        // 均为已下线机器内部行为；easy 侧不再有能跑到它们的调用方，按拒绝钉改写，机器活调用方由结构针看守。
        const a = await waitingRun('slideshow', 'images', '生成图文画面')
        const pending = await creationDetail(a.sessionId)
        check(pending.progress?.status === 'waiting_input' && pending.progress?.review?.stepKey === 'images', '详情投影透出等待审阅态与挂起步')
        check(!!pending.progress?.review?.message?.includes('图文画面已生成'), '审阅文案取自 run 冻结模板快照（不是在线模板）')
        check(pending.progress?.stages.find((s) => s.key === 'images')?.status === 'waiting_input', '阶段状态透出待审阅（前端可标「待审阅」）')
        check((await creationDetail(a.sessionId)).progress?.steps.find((s) => s.key === 'compose')?.status === 'pending', '审阅期间下游步骤仍未启动')
        const startsA = starts
        const beforeA = await snapOf(a.runId, a.sessionId, a.projectId)
        const approve = await post(a.sessionId, { stepKey: 'images', decision: 'approve', note: '构图可以', idempotencyKey: 'm42gate-a-1' })
        const approveBody = await errOfRes(approve)
        const afterA = await snapOf(a.runId, a.sessionId, a.projectId)
        check(
          retiredGate(approve.status, approveBody) && beforeA === afterA && starts === startsA && (await gateMessages(a.sessionId)).length === 0,
          `easy run 审阅 approve → 410 easy_retired 且六表逐字节不变、零启动、零决策留言（status=${approve.status} code=${String(approveBody.error?.code)} 不变=${beforeA === afterA} starts=${starts}/${startsA}）`,
        )
        const replay = await post(a.sessionId, { stepKey: 'images', decision: 'approve', idempotencyKey: 'm42gate-a-1' })
        const replayBody = await errOfRes(replay)
        check(
          retiredGate(replay.status, replayBody) && (await snapOf(a.runId, a.sessionId, a.projectId)) === afterA && starts === startsA,
          `同幂等键重放退场入口 → 仍 410、仍零写入、仍零启动（旧幂等短路不再被当成已决策成功返回 200）`,
        )
        const b = await waitingRun('dynamic', 'frames', '生成动态镜头首帧')
        const beforeB = await snapOf(b.runId, b.sessionId, b.projectId)
        const rej = await post(b.sessionId, { stepKey: 'frames', decision: 'reject', note: '主体不对', idempotencyKey: 'm42gate-b-1' })
        const rejBody = await errOfRes(rej)
        const afterB = await snapOf(b.runId, b.sessionId, b.projectId)
        check(
          retiredGate(rej.status, rejBody) && beforeB === afterB && starts === startsA && (await gateMessages(b.sessionId)).length === 0,
          `easy run 审阅 reject → 410 easy_retired 且整步重做机器一次没跑（挂起步仍 waiting_input、意见未落库、零启动；实际 status=${rej.status} 不变=${beforeB === afterB}）`,
        )
        check((await stepRow(b.runId, 'frames')).status === 'waiting_input', '被拒的审阅决策不把该步改成 pending（拒绝即零副作用）')
        // —— 退场按「入口」而非「链身份」收窄：chainKind=route 的会话侧 gate 同样 410，且不委派引擎 ——
        // 专业模板自带 gate 的批准只走运行级入口 POST /api/v1/runs/:id/gate（该通道的推进与拒绝语义由 runs 侧探针看守），
        // 会话侧这条代理入口在前端已无调用方，整族关掉不会误杀活链。
        const r = await makeReadySession('slideshow')
        const [routeRun] = await db.insert(pipelineRuns).values({ projectId: r.projectId, templateKey: 'm42-gate-probe', chainKind: 'route', status: 'waiting_input', currentStepKey: 'images', input: '{}', createdAt: Date.now(), updatedAt: Date.now() }).returning()
        await db.insert(pipelineSteps).values({ runId: routeRun!.id, seq: 0, stepKey: 'images', actionKey: 'ai_image', title: '生成图文画面', status: 'waiting_input', createdAt: Date.now(), updatedAt: Date.now() })
        await db.update(creationSessions).set({ runId: routeRun!.id }).where(eq(creationSessions.id, r.sessionId))
        const approveCalls: Array<[number, string]> = []
        const realApproveGate = engine.engine.approveGate
        engine.engine.approveGate = (async (runId: number, stepKey: string) => { approveCalls.push([runId, stepKey]) }) as typeof engine.engine.approveGate
        const beforeR = await snapOf(routeRun!.id, r.sessionId, r.projectId)
        let routeRes: Response
        try {
          routeRes = await post(r.sessionId, { stepKey: 'images', decision: 'approve', idempotencyKey: 'm42gate-route-1' })
        } finally { engine.engine.approveGate = realApproveGate }
        const routeBody = await errOfRes(routeRes)
        check(
          retiredGate(routeRes.status, routeBody) && approveCalls.length === 0 && (await snapOf(routeRun!.id, r.sessionId, r.projectId)) === beforeR,
          `chainKind=route 的会话侧审阅同样 410 easy_retired 且 engine.approveGate 一次没被调用、run 与步骤行不变（退场按入口维度收窄，不再按链身份分流；实得 ${routeRes.status} 委派 ${approveCalls.length} 次）`,
        )
        // —— 拒绝早于字段契约与归属判定：构造不出任何能探进机器的请求 ——
        const skipRes = await post(a.sessionId, { stepKey: 'images', decision: 'skip', idempotencyKey: 'm42gate-a-3' })
        const missingRes = await post(a.sessionId, { stepKey: 'images', decision: 'approve' })
        const extraRes = await post(a.sessionId, { stepKey: 'motion', decision: 'approve', idempotencyKey: 'm42gate-a-4', hacker: 1 })
        const [skipBody, missingBody, extraBody] = [await errOfRes(skipRes), await errOfRes(missingRes), await errOfRes(extraRes)]
        check(
          retiredGate(skipRes.status, skipBody) && retiredGate(missingRes.status, missingBody) && retiredGate(extraRes.status, extraBody),
          `decision=skip / 缺幂等键 / 未知字段三种越界请求仍得同一枚 410（原 422 字段校验随写侧机器一起删除，不再存在靠非法请求探进写面的余地；实得 ${skipRes.status}/${missingRes.status}/${extraRes.status}）`,
        )
        const noRun = await makeReadySession('slideshow')
        const noRunRes = await post(noRun.sessionId, { stepKey: 'images', decision: 'approve', idempotencyKey: 'm42gate-c-1' })
        check(retiredGate(noRunRes.status, await errOfRes(noRunRes)), '尚未开始制作的会话也回 410 而非 409（拒绝早于 run 取回，「没有待审阅内容」这类状态判定已不在路径上）')
        const foreign = await mkProject('m42-foreign')
        const [foreignRun] = await db.insert(pipelineRuns).values({ projectId: foreign, templateKey: 'm42-gate-probe', status: 'waiting_input', input: '{}', createdAt: Date.now(), updatedAt: Date.now() }).returning()
        await db.update(creationSessions).set({ runId: foreignRun!.id }).where(eq(creationSessions.id, b.sessionId))
        const beforeForeign = await snapOf(foreignRun!.id, b.sessionId, foreign)
        const foreignRes = await post(b.sessionId, { stepKey: 'frames', decision: 'approve', idempotencyKey: 'm42gate-b-2' })
        const afterForeign = await snapOf(foreignRun!.id, b.sessionId, foreign)
        check(
          retiredGate(foreignRes.status, await errOfRes(foreignRes)) && beforeForeign === afterForeign,
          `会话指向他项目 run → 仍 410 且两个项目的行都不变（归属校验已不在该入口路径上，越权面随写入口整族关闭而消失；实得 ${foreignRes.status} 不变=${beforeForeign === afterForeign}）`,
        )
        // 结构针：审阅机器文件必须不在、路由不得再引用领域决策函数，只留退场拒绝一条接线
        const { REPO_ROOT } = await import('../../probe-lib')
        const { join } = await import('node:path')
        const routeSrc = await (async () => (await import('node:fs')).readFileSync(join(REPO_ROOT, 'apps/server/src/routes/creation-chat.ts'), 'utf8'))()
        const gateEntry = routeSrc.split('\n').find((l) => l.includes(':id/gate')) ?? ''
        check(
          !existsSync(join(REPO_ROOT, 'apps/server/src/services/creation-chat/gate.ts')) &&
          (routeSrc.match(/decideCreationGate/g) ?? []).length === 0 &&
          gateEntry.includes('retiredWrite(c, OLD_CREATION_WRITE_RETIRED_MESSAGE, true)'),
          `会话侧审阅机器已删除：gate.ts 不在盘上、路由零 decideCreationGate 引用、/gate 条目直连退场拒绝（该行为「${gateEntry.trim() || '缺失'}」）`,
        )
      } finally {
        engine.engine.startRun = origStart as typeof engine.engine.startRun
      }
}
