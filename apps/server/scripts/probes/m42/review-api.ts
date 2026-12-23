/** review-api 分册：会话侧闸门代理端点（决策 / 幂等 / 归属 / 文案 / 投影） */
import { type M42Ctx } from './lib'

export async function runReviewApi(ctx: M42Ctx): Promise<void> {
  const { check, makeReadySession, makeEasyRun, mkProject } = ctx
      const { db } = await import('../../../src/db')
      const { assets, creationMessages, creationSessions, genTasks, pipelineRuns, pipelineSteps } = await import('../../../src/db/schema')
      const { and, eq } = await import('drizzle-orm')
      const { app } = await import('../../../src/app')
      const { creationDetail } = await import('../../../src/services/creation-chat/store')
      const { ensureProjectDirs, relPathOf, absPathOf, registerAsset } = await import('../../../src/services/storage')
      const { writeFileSync } = await import('node:fs')
      const engine = await import('../../../src/pipeline/engine')
      const origStart = engine.engine.startRun.bind(engine.engine)
      let starts = 0
      engine.engine.startRun = ((runId: number) => { void runId; starts += 1; return 'started' }) as typeof engine.engine.startRun

      // 真模板 run 的媒体步骤无法离线执行 → 按引擎落库口径直插「等待审阅」步骤行，再走真 engine 决策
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
      /** 会话侧退场句式钉（与工作台侧「所属运行来自已下线的…」分属两族，此处钉会话侧一族） */
      const retiredGate = (status: number, body: { error?: { code?: string; message?: string } }): boolean =>
        status === 410 &&
        body.error?.code === 'easy_retired' &&
        String(body.error?.message).startsWith('轻松创作批准链已下线') &&
        String(body.error?.message).endsWith('仅可查看产物')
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
        // —— 对照针：退场闸按链身份收窄，route 会话的自带 gate 仍走真引擎 ——
        const r = await makeReadySession('slideshow')
        const [routeRun] = await db.insert(pipelineRuns).values({ projectId: r.projectId, templateKey: 'm42-gate-probe', chainKind: 'route', status: 'waiting_input', currentStepKey: 'images', input: '{}', createdAt: Date.now(), updatedAt: Date.now() }).returning()
        await db.insert(pipelineSteps).values({ runId: routeRun!.id, seq: 0, stepKey: 'images', actionKey: 'ai_image', title: '生成图文画面', status: 'waiting_input', createdAt: Date.now(), updatedAt: Date.now() })
        await db.update(creationSessions).set({ runId: routeRun!.id }).where(eq(creationSessions.id, r.sessionId))
        const approveCalls: Array<[number, string]> = []
        const realApproveGate = engine.engine.approveGate
        engine.engine.approveGate = (async (runId: number, stepKey: string) => { approveCalls.push([runId, stepKey]) }) as typeof engine.engine.approveGate
        try {
          const routeRes = await post(r.sessionId, { stepKey: 'images', decision: 'approve', idempotencyKey: 'm42gate-route-1' })
          check(routeRes.status === 200 && approveCalls.length === 1 && approveCalls[0]![0] === routeRun!.id && approveCalls[0]![1] === 'images', '对照：chainKind=route 的审阅决策仍 200 并委派 engine.approveGate（闸按 isEasyChainRun 收窄，未误杀专业模板自带 gate）')
        } finally { engine.engine.approveGate = realApproveGate }
        // —— 边界与归属守卫 ——
        const wrongStep = await post(a.sessionId, { stepKey: 'motion', decision: 'approve', idempotencyKey: 'm42gate-a-2' })
        check(wrongStep.status === 410 && String((await errOfRes(wrongStep)).error?.code) === 'easy_retired', '非等待步决策对 easy run 同样先落 410（链闸先于步骤状态判定，不靠 not_waiting 兜）')
        const badBody = await post(a.sessionId, { stepKey: 'images', decision: 'skip', idempotencyKey: 'm42gate-a-3' })
        check(badBody.status === 422, 'decision 非 approve|reject → 422（会话侧不放开 skip）')
        const extraKey = await post(a.sessionId, { stepKey: 'images', decision: 'approve', idempotencyKey: 'm42gate-a-4', hacker: 1 })
        check(extraKey.status === 422, '未知字段被 .strict() 拒绝')
        const missingKey = await post(a.sessionId, { stepKey: 'images', decision: 'approve' })
        check(missingKey.status === 422, '缺幂等键的决策被拒（拒绝不可重试的写操作）')
        const noRun = await makeReadySession('slideshow')
        check((await post(noRun.sessionId, { stepKey: 'images', decision: 'approve', idempotencyKey: 'm42gate-c-1' })).status === 409, '尚未开始制作的会话 → 409（没有待审阅内容，链闸在 run 取回之后）')
        const foreign = await mkProject('m42-foreign')
        const [foreignRun] = await db.insert(pipelineRuns).values({ projectId: foreign, templateKey: 'm42-gate-probe', status: 'waiting_input', input: '{}', createdAt: Date.now(), updatedAt: Date.now() }).returning()
        await db.update(creationSessions).set({ runId: foreignRun!.id }).where(eq(creationSessions.id, b.sessionId))
        check((await post(b.sessionId, { stepKey: 'frames', decision: 'approve', idempotencyKey: 'm42gate-b-2' })).status === 409, '会话指向他项目 run → 409 归属拦截（归属校验先于链闸，未回填链身份的 run 不被误判为退场）')
        // 结构针：会话侧审阅的唯一生产调用方是路由，且链身份判定只认 pipeline/chain.ts 真源
        const { REPO_ROOT } = await import('../../probe-lib')
        const { join } = await import('node:path')
        const read = async (rel: string): Promise<string> => (await import('node:fs')).readFileSync(join(REPO_ROOT, 'apps/server', rel), 'utf8')
        const gateSrc = await read('src/services/creation-chat/gate.ts')
        const routeSrc = await read('src/routes/creation-chat.ts')
        check(
          (routeSrc.match(/decideCreationGate\(/g) ?? []).length === 1 && (gateSrc.match(/decideCreationGate\(/g) ?? []).length === 1 &&
          (gateSrc.match(/isEasyChainRun\(/g) ?? []).length === 1 && !/templateKey\.startsWith/.test(gateSrc),
          `审阅写面的咽喉计数 = 登记常量（路由侧 decideCreationGate 调用点 1 = 端点保留且无旁路调用者；gate.ts 内声明 1 处 + 链身份判定 isEasyChainRun 1 处；未出现按模板名前缀猜链型的代理判据）`,
        )
      } finally {
        engine.engine.startRun = origStart as typeof engine.engine.startRun
      }
}
