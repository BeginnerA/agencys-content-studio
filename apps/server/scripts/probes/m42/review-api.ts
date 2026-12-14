/** review-api 分册：会话侧闸门代理端点（决策 / 幂等 / 归属 / 文案 / 投影） */
import { type M42Ctx } from './lib'

export async function runReviewApi(ctx: M42Ctx): Promise<void> {
  const { check, makeReadySession, mkProject } = ctx
      const { db } = await import('../../../src/db')
      const { creationMessages, creationSessions, pipelineRuns, pipelineSteps } = await import('../../../src/db/schema')
      const { and, eq } = await import('drizzle-orm')
      const { app } = await import('../../../src/app')
      const { creationDetail } = await import('../../../src/services/creation-chat/store')
      const { confirmCreation } = await import('../../../src/services/creation-chat/execution')
      const { ensureProjectDirs, relPathOf, absPathOf, registerAsset } = await import('../../../src/services/storage')
      const { writeFileSync } = await import('node:fs')
      const engine = await import('../../../src/pipeline/engine')
      const origStart = engine.engine.startRun.bind(engine.engine)
      engine.engine.startRun = ((runId: number) => { void runId; return 'started' }) as typeof engine.engine.startRun

      // 真模板 run 的媒体步骤无法离线执行 → 按引擎落库口径直插「等待审阅」步骤行，再走真 engine 决策
      const waitingRun = async (mode: 'dynamic' | 'slideshow', stepKey: string, title: string) => {
        const ready = await makeReadySession(mode)
        const s = (await db.select().from(creationSessions).where(eq(creationSessions.id, ready.sessionId)))[0]!
        const { runId } = await confirmCreation(ready.sessionId, { planRevision: s.planRevision, planHash: s.planHash, idempotencyKey: `m42api${stepKey}${Date.now()}`, acceptUnpriced: false, reviewGate: true })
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

      try {
        check((await post(999999, { stepKey: 'images', decision: 'approve', idempotencyKey: 'm42gate-404-1' })).status === 404, '不存在的会话 → 404（不新建兜底行）')
        // —— approve 通路 ——
        const a = await waitingRun('slideshow', 'images', '生成图文画面')
        const pending = await creationDetail(a.sessionId)
        check(pending.progress?.status === 'waiting_input' && pending.progress?.review?.stepKey === 'images', '详情投影透出等待审阅态与挂起步')
        check(!!pending.progress?.review?.message?.includes('图文画面已生成'), '审阅文案取自 run 冻结模板快照（不是在线模板）')
        check(pending.progress?.stages.find((s) => s.key === 'images')?.status === 'waiting_input', '阶段状态透出待审阅（前端可标「待审阅」）')
        check((await creationDetail(a.sessionId)).progress?.steps.find((s) => s.key === 'compose')?.status === 'pending', '审阅期间下游步骤仍未启动')
        const ok = await post(a.sessionId, { stepKey: 'images', decision: 'approve', note: '构图可以', idempotencyKey: 'm42gate-a-1' })
        const body = await ok.json() as { progress?: { review?: unknown }; messages?: unknown[] }
        check(ok.status === 200 && !!body.progress, 'approve 决策返回最新详情快照')
        const approvedStep = await stepRow(a.runId, 'images')
        check(approvedStep.status === 'succeeded' && JSON.parse(String(approvedStep.output)).gate?.decision === 'approve', '会话侧决策走真引擎闸门（本步定稿）')
        check(body.progress?.review == null && (await creationDetail(a.sessionId)).progress?.review == null, '决策后审阅面板条件消失（不再重复出面板）')
        const msgs = await gateMessages(a.sessionId)
        check(msgs.length === 1 && msgs[0]!.role === 'system' && msgs[0]!.content.includes('继续制作'), '决策以可见消息进对话流（system 角色，不进后续规划上下文）')
        const replay = await post(a.sessionId, { stepKey: 'images', decision: 'approve', idempotencyKey: 'm42gate-a-1' })
        check(replay.status === 200 && (await gateMessages(a.sessionId)).length === 1, '同幂等键重放 → 不重复决策、不重复留言（网络重试安全）')
        // —— reject 通路（含计费警示） ——
        const b = await waitingRun('dynamic', 'frames', '生成动态镜头首帧')
        const rej = await post(b.sessionId, { stepKey: 'frames', decision: 'reject', note: '主体不对', idempotencyKey: 'm42gate-b-1' })
        const rejStep = await stepRow(b.runId, 'frames')
        check(rej.status === 200 && rejStep.status === 'pending' && JSON.parse(String(rejStep.output)).gate?.note === '主体不对', 'reject → 该阶段整步重做，意见留痕并注入重跑输入')
        const rejMsg = (await gateMessages(b.sessionId))[0]!
        check(rejMsg.content.includes('费用') && rejMsg.content.includes('整体重做'), '驳回消息明告将重新生成并可能计费（不静默扣费）')
        // —— 边界与归属守卫 ——
        const wrongStep = await post(a.sessionId, { stepKey: 'motion', decision: 'approve', idempotencyKey: 'm42gate-a-2' })
        check(wrongStep.status === 409 && String((await wrongStep.json() as { error?: { code?: string } }).error?.code) === 'not_waiting', '非等待步决策 → 409 not_waiting（不瞎改状态）')
        const badBody = await post(a.sessionId, { stepKey: 'images', decision: 'skip', idempotencyKey: 'm42gate-a-3' })
        check(badBody.status === 422, 'decision 非 approve|reject → 422（会话侧不放开 skip）')
        const extraKey = await post(a.sessionId, { stepKey: 'images', decision: 'approve', idempotencyKey: 'm42gate-a-4', hacker: 1 })
        check(extraKey.status === 422, '未知字段被 .strict() 拒绝')
        const missingKey = await post(a.sessionId, { stepKey: 'images', decision: 'approve' })
        check(missingKey.status === 422, '缺幂等键的决策被拒（拒绝不可重试的写操作）')
        const noRun = await makeReadySession('slideshow')
        check((await post(noRun.sessionId, { stepKey: 'images', decision: 'approve', idempotencyKey: 'm42gate-c-1' })).status === 409, '尚未开始制作的会话 → 409（没有待审阅内容）')
        const foreign = await mkProject('m42-foreign')
        const [foreignRun] = await db.insert(pipelineRuns).values({ projectId: foreign, templateKey: 'm42-gate-probe', status: 'waiting_input', input: '{}', createdAt: Date.now(), updatedAt: Date.now() }).returning()
        await db.update(creationSessions).set({ runId: foreignRun!.id }).where(eq(creationSessions.id, b.sessionId))
        check((await post(b.sessionId, { stepKey: 'frames', decision: 'approve', idempotencyKey: 'm42gate-b-2' })).status === 409, '会话指向他项目 run → 409 归属拦截（不越权决策）')
      } finally {
        engine.engine.startRun = origStart as typeof engine.engine.startRun
      }
}
