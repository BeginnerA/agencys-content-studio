/** rework 分册：一句话定位镜头 → 解析预览 → 显式确认 → 批准链同事务改写 + 只重置目标镜 */
import { type M42Ctx, type SeedOpts } from './lib'

export async function runRework(ctx: M42Ctx): Promise<void> {
  const { check, codeOf, errOf, makeReadySession, seedEndpoints } = ctx
      const { db, initDb } = await import('../../../src/db')
      const { assets, creationMessages, creationSessions, genTasks, pipelineRuns, pipelineSteps } = await import('../../../src/db/schema')
      const { and, eq } = await import('drizzle-orm')
      const { app } = await import('../../../src/app')
      const { ensureProjectDirs, readTextAsset } = await import('../../../src/services/storage')
      const { hashJson } = await import('../../../src/hash')
      const { confirmCreation } = await import('../../../src/services/creation-chat/execution')
      const { assertRecipeSources, recipeOf } = await import('../../../src/services/creation-chat/recipe')
      const { resetShotsForRework } = await import('../../../src/services/shot/reset')
      const { creationDetail } = await import('../../../src/services/creation-chat/store')
      const engine = await import('../../../src/pipeline/engine')
      const origStart = engine.engine.startRun.bind(engine.engine)
      let starts = 0
      engine.engine.startRun = ((runId: number) => { starts += 1; void runId; return 'started' }) as typeof engine.engine.startRun
      type Preview = Awaited<ReturnType<typeof import('../../../src/services/creation-chat/rework').planRework>>
      type PlanBody = { reworkPreview?: Preview }
      type ApplyBody = { progress?: { status: string }; artifacts?: { documents: Array<{ assetId: number; label: string }> } }
      // 只允许文本模型端点：任何媒体域名直接抛错（解析与确认全程零媒体计费）
      let llmCalls = 0
      let mediaCalls = 0
      let llmReply = '{}'
      const blocker = globalThis.fetch
      globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        if (!url.startsWith('http://localhost:0/offline')) throw new Error('探针禁止外部网络')
        if (!url.includes('/chat/completions')) {
          mediaCalls += 1
          throw new Error('返修本身不得直接调媒体生成')
        }
        llmCalls += 1
        void init
        return Response.json({ choices: [{ message: { content: llmReply }, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 30, total_tokens: 50 } })
      }
      await initDb()

      /** 已完成制作的批准链会话：走真 confirmCreation（recipe/源资产/模板快照全真实），只把执行痕迹手工补齐 */
      const fixture = async (mode: 'dynamic' | 'slideshow', over: SeedOpts = {}) => {
        await seedEndpoints(over)
        const ready = await makeReadySession(mode)
        const s = (await db.select().from(creationSessions).where(eq(creationSessions.id, ready.sessionId)))[0]!
        const { runId } = await confirmCreation(ready.sessionId, { planRevision: s.planRevision, planHash: s.planHash, idempotencyKey: `m42rwf${Date.now()}${mode}`, acceptUnpriced: true })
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
        const taskRow = async (k: string, shotId: string) => (await db.select().from(genTasks).where(and(eq(genTasks.runId, runId), eq(genTasks.stepId, stepId(k))))).find((x) => JSON.parse(String(x.params)).shotId === shotId)!
        const stepRow = async (k: string) => (await db.select().from(pipelineSteps).where(and(eq(pipelineSteps.runId, runId), eq(pipelineSteps.stepKey, k))))[0]!
        const runRow = async () => (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId)))[0]!
        const sessRow = async () => (await db.select().from(creationSessions).where(eq(creationSessions.id, ready.sessionId)))[0]!
        const msgs = async (kind: string) => (await db.select().from(creationMessages).where(eq(creationMessages.sessionId, ready.sessionId))).filter((m) => JSON.parse(String(m.payload)).kind === kind)
        return { ...ready, runId, taskRow, stepRow, runRow, sessRow, msgs }
      }
      const post = (sid: number, tail: string, data: unknown) => app.request(`/api/v1/creation-sessions/${sid}/${tail}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
      const errCode = async (res: Response): Promise<string> => String((await res.json() as { error?: { code?: string } }).error?.code)

      try {
        // —— slideshow：改画面提示词（解析 → 确认 → 只重置该镜任务 + 本地合成步） ——
        const a = await fixture('slideshow')
        check((await errOf(async () => assertRecipeSources(await a.runRow(), recipeOf(await a.runRow())!))) === null, '对照基线：未返修的批准链执行期自校验通过')
        const NEW = '夜晚街景，霓虹反光，湿地面倒映招牌'
        llmReply = JSON.stringify({ targets: [{ shot_index: 2, image_prompt: NEW }], unclear: null })
        const parseRes = await post(a.sessionId, 'rework/plan', { instruction: '第 2 镜改成夜晚街景', requestKey: 'm42rwp-1' })
        const pv = (await parseRes.json() as PlanBody).reworkPreview!
        check(parseRes.status === 200 && pv.unclear === null && pv.targets.length === 1 && pv.targets[0]!.index === 2 && pv.targets[0]!.imageFrom === '手冲注水' && pv.targets[0]!.imageCost === 0.1, '解析预览逐镜给出「原提示词 → 新提示词 + 单价」（确认前可审）')
        check(pv.estimate.knownCost === 0.1 && pv.estimate.unpriced.length === 0 && llmCalls === 1, '费用预估按批准单价给出（图像按张）；解析只调一次文本模型')
        const before = await a.taskRow('images', 's2')
        check(before.status === 'succeeded' && before.prompt === '手冲注水' && (await a.runRow()).status === 'completed', '解析阶段零写入：任务与 run 状态原样不动（不预付费用）')
        check((await a.msgs('rework_plan')).length === 1 && (await a.msgs('rework_plan'))[0]!.role === 'system', '解析结果以 system 消息落库（可回放、不重复计费）')

        const startsBefore = starts
        const applyRes = await post(a.sessionId, 'rework', { planRevision: pv.planRevision, planHash: pv.planHash, idempotencyKey: 'm42rwa-1', acceptUnpriced: false, ops: [{ shot_id: 's2', image_prompt: NEW }] })
        const applyBody = (await applyRes.json()) as ApplyBody
        check(applyRes.status === 202 && applyBody.progress?.status === 'queued' && starts === startsBefore + 1, '确认返修 → run 转排队并启动一次（返回最新快照供前端继续轮询）')
        const runA = await a.runRow()
        const recipe = recipeOf(runA)!
        check(recipe.plan.shots[1]!.image_prompt === NEW && recipe.plan.shots[0]!.image_prompt === '咖啡豆特写', '批准方案已改写（服务端按 ops 重算，不信前端数字）')
        check((await errOf(() => assertRecipeSources(runA, recipe))) === null, '返修后执行期自校验全链仍自洽（源资产哈希/模板/归属/输入引用）——最大风险点')
        const sessA = await a.sessRow()
        check(sessA.planRevision === 2 && hashJson(JSON.parse(String(sessA.approvedPlan))) === hashJson(recipe), 'approvedPlan = 新 recipe 且会话哈希与 run 内快照逐字一致')
        const pfExecution = (JSON.parse(String(sessA.preflight)) as { execution: Record<string, unknown> }).execution
        check(sessA.planHash === hashJson({ plan: recipe.plan, execution: { ...pfExecution, plan: recipe.plan } }), 'planHash 随新版本方案重算（后续确认不会拿旧哈希放行）')
        const input = JSON.parse(String(runA.input)) as { shots: number[]; recipe: string; script: number[]; lines: number[] }
        check(JSON.stringify(input.shots) === JSON.stringify([recipe.sources[2]!.id]) && input.recipe === JSON.stringify(recipe), 'run.input 的分镜引用与批准快照一并改写（执行期唯一解析源）')
        check(JSON.parse(await readTextAsset(recipe.sources[2]!.id)).map((s: { id: string }) => s.id).join() === 's1,s2,s3', '新分镜文本资产落盘可读（版本链真源）')
        check((await db.select().from(assets).where(eq(assets.projectId, a.projectId))).filter((x) => x.purpose === 'storyboard').length === 2, '旧版分镜资产保留（返修可回溯，不覆盖历史）')
        const t2 = await a.taskRow('images', 's2')
        check(t2.status === 'pending' && t2.prompt === NEW && t2.attempts === 0, '目标镜任务重置且提示词同步为已批准值（不触发“已批准任务参数变化”守卫），旧产物留作候选版本')
        check((await a.taskRow('images', 's1')).status === 'succeeded' && (await a.taskRow('images', 's3')).status === 'succeeded' && (await a.taskRow('motion', 's2')).status === 'succeeded', '其他镜头与其他步骤任务零重置（只重做定位到的那一镜）')
        check((await a.stepRow('images')).status === 'pending' && (await a.stepRow('compose')).status === 'pending', '目标步与本地合成步一并回 pending（完成后自动出新成片，无需手动重合成）')
        check((await a.stepRow('voice')).status === 'succeeded' && (await a.stepRow('captions')).status === 'succeeded' && (await a.stepRow('frames')).status === 'succeeded', '配音/字幕/首帧等已成功步骤零重置（不重复计费）')
        const rwMsg = (await a.msgs('rework'))[0]!
        check((await a.msgs('rework')).length === 1 && rwMsg.role === 'system' && rwMsg.content.includes('第 2 镜') && rwMsg.content.includes('¥0.10') && rwMsg.content.includes('本地合成不再计费'), '返修以 system 消息进对话流（写明镜头、预估费用与自动合成）')
        check(applyBody.artifacts?.documents.find((d) => d.label === '批准分镜')?.assetId === recipe.sources[2]!.id, '成果面板的「批准分镜」自动指向新版本资产')

        // —— 幂等与过期防护 ——
        await db.update(pipelineRuns).set({ status: 'completed' }).where(eq(pipelineRuns.id, a.runId))
        await db.update(pipelineSteps).set({ status: 'succeeded' }).where(and(eq(pipelineSteps.runId, a.runId), eq(pipelineSteps.stepKey, 'compose')))
        const replayPayload = { planRevision: pv.planRevision, planHash: pv.planHash, idempotencyKey: 'm42rwa-1', acceptUnpriced: false, ops: [{ shot_id: 's2', image_prompt: NEW }] }
        const replay = await post(a.sessionId, 'rework', replayPayload)
        check(replay.status === 202 && starts === startsBefore + 1 && (await a.stepRow('compose')).status === 'succeeded' && (await a.msgs('rework')).length === 1, '同幂等键重放 → 不二次重置、不二次启动、不重复留言（网络重试安全）')
        const stale = await post(a.sessionId, 'rework', { planRevision: 1, planHash: pv.planHash, idempotencyKey: 'm42rwa-2', acceptUnpriced: false, ops: [{ shot_id: 's1', image_prompt: '随便改改' }] })
        check(stale.status === 409 && (await errCode(stale)) === 'stale_plan', '方案版本已推进 → 旧解析确认被拒（不拿过期预估执行）')
        const strict = await post(a.sessionId, 'rework', { ...replayPayload, hacker: 1 })
        check(strict.status === 422, '未知字段被 .strict() 拒')
        const noKey = await post(a.sessionId, 'rework', { planRevision: 2, planHash: pv.planHash, acceptUnpriced: false, ops: [{ shot_id: 's1', image_prompt: 'x' }] })
        check(noKey.status === 422, '缺幂等键的返修被拒（拒绝不可重试的计费写操作）')

        // —— dynamic：只能改动态提示词（画面改动不猜、不半做） ——
        const b = await fixture('dynamic')
        llmReply = JSON.stringify({ targets: [{ shot_index: 1, image_prompt: '更亮的白天街景' }], unclear: '动态片画面需重做首帧，请整版重新规划' })
        const bPv = (await (await post(b.sessionId, 'rework/plan', { instruction: '第 1 镜画面太暗', requestKey: 'm42rwp-b' })).json() as PlanBody).reworkPreview!
        check(bPv.targets.length === 0 && !!bPv.unclear && bPv.notes.length === 1, '动态模式的画面改动诉求不猜、不半做：明确回话并引导整版重规划（避免付费后必然被守卫拒绝）')
        llmReply = JSON.stringify({ targets: [{ shot_index: 3, motion_prompt: '镜头缓慢右移，光斑流动' }], unclear: null })
        const bPv2 = (await (await post(b.sessionId, 'rework/plan', { instruction: '第 3 镜动起来更慢', requestKey: 'm42rwp-b2' })).json() as PlanBody).reworkPreview!
        check(bPv2.targets[0]!.motionCost === 1 && bPv2.estimate.knownCost === 1, '动态返修按批准秒数计费（10 秒 × 0.1）')
        const bStarts = starts
        const bApply = await post(b.sessionId, 'rework', { planRevision: bPv2.planRevision, planHash: bPv2.planHash, idempotencyKey: 'm42rwa-b', acceptUnpriced: false, ops: [{ shot_id: 's3', motion_prompt: '镜头缓慢右移，光斑流动' }] })
        check(bApply.status === 202 && starts === bStarts + 1 && (await b.taskRow('motion', 's3')).status === 'pending' && (await b.stepRow('frames')).status === 'succeeded', '动态返修只重置该镜视频任务；首帧保持已成功（不级联重做）')
        check(recipeOf(await b.runRow())!.plan.shots[2]!.motion_prompt === '镜头缓慢右移，光斑流动', '动态提示词改写进批准方案（新首帧不会被静默重做）')

        // —— 歧义/越界与未计价项 ——
        const d = await fixture('slideshow')
        llmReply = JSON.stringify({ targets: [{ shot_index: 9, image_prompt: '不存在的镜头' }], unclear: null })
        const ghostPv = (await (await post(d.sessionId, 'rework/plan', { instruction: '最后那一段改一下', requestKey: 'm42rwp-d0' })).json() as PlanBody).reworkPreview!
        check(ghostPv.targets.length === 0 && !!ghostPv.unclear, '镜头序号越界 → 不猜，直接 unclear')
        llmReply = JSON.stringify({ targets: [{ shot_index: 3, image_prompt: '微距特写，咖啡豆纹理' }], unclear: null })
        const dParse = await post(d.sessionId, 'rework/plan', { instruction: '第 3 镜改成微距特写', requestKey: 'm42rwp-d' })
        const dPv = (await dParse.json() as PlanBody).reworkPreview!
        const calls = llmCalls
        const dPv2 = (await (await post(d.sessionId, 'rework/plan', { instruction: '第 3 镜改成微距特写', requestKey: 'm42rwp-d' })).json() as PlanBody).reworkPreview!
        check(llmCalls === calls && JSON.stringify(dPv2) === JSON.stringify(dPv), '同解析键同指令 → 回放上次结果，不再花一次模型费用')
        const conflict = await post(d.sessionId, 'rework/plan', { instruction: '第 1 镜改成微距特写', requestKey: 'm42rwp-d' })
        check(conflict.status === 409, '同解析键换指令 → 409 键冲突（幂等锚点不被复用）')
        const ghostOp = await post(d.sessionId, 'rework', { planRevision: dPv.planRevision, planHash: dPv.planHash, idempotencyKey: 'm42rwa-d0', acceptUnpriced: false, ops: [{ shot_id: 'ghost', image_prompt: '越界镜头' }] })
        check(ghostOp.status === 409 && (await errCode(ghostOp)) === 'unknown_shot', '分镜外镜头的确认提交 → 409（不静默接受幽灵 id）')
        const noChange = await post(d.sessionId, 'rework', { planRevision: dPv.planRevision, planHash: dPv.planHash, idempotencyKey: 'm42rwa-d1', acceptUnpriced: false, ops: [{ shot_id: 's3', image_prompt: '研磨刻度' }] })
        check(noChange.status === 409 && (await errCode(noChange)) === 'no_change', '与当前方案一致的改写 → 409 no_change（不花无意义的钱）')
        check((await d.taskRow('images', 's3')).status === 'succeeded' && (await d.sessRow()).planRevision === 1, '被拒的确认零重置、零版本链写入')

        const c = await fixture('slideshow', { unpriced: ['image'] })
        llmReply = JSON.stringify({ targets: [{ shot_index: 1, image_prompt: '清晨逆光，雾气未散' }], unclear: null })
        const cPv = (await (await post(c.sessionId, 'rework/plan', { instruction: '第 1 镜改清晨逆光', requestKey: 'm42rwp-c' })).json() as PlanBody).reworkPreview!
        check(cPv.estimate.unpriced.length === 1 && cPv.estimate.knownCost === 0, '单价未知的返修如实标为未计价（不按零元误导用户）')
        const cNoAccept = await post(c.sessionId, 'rework', { planRevision: cPv.planRevision, planHash: cPv.planHash, idempotencyKey: 'm42rwa-c1', acceptUnpriced: false, ops: [{ shot_id: 's1', image_prompt: '清晨逆光，雾气未散' }] })
        check(cNoAccept.status === 409 && (await c.taskRow('images', 's1')).status === 'succeeded', '未接受未计价项 → 409 且零重置')
        const cOk = await post(c.sessionId, 'rework', { planRevision: cPv.planRevision, planHash: cPv.planHash, idempotencyKey: 'm42rwa-c2', acceptUnpriced: true, ops: [{ shot_id: 's1', image_prompt: '清晨逆光，雾气未散' }] })
        check(cOk.status === 202 && (await c.taskRow('images', 's1')).status === 'pending', '显式接受未计价项后才执行')

        // —— 状态与归属门禁 ——
        await db.update(pipelineRuns).set({ status: 'running' }).where(eq(pipelineRuns.id, c.runId))
        const busy = await post(c.sessionId, 'rework/plan', { instruction: '第 2 镜改暗一些', requestKey: 'm42rwp-c2' })
        check(busy.status === 409 && (await c.msgs('rework_plan')).length === 1, '在途 run 不得解析返修（未收敛前镜头表不是最终产物）')
        await db.update(pipelineRuns).set({ status: 'waiting_input' }).where(eq(pipelineRuns.id, c.runId))
        const waiting = await post(c.sessionId, 'rework', { planRevision: cPv.planRevision, planHash: cPv.planHash, idempotencyKey: 'm42rwa-c3', acceptUnpriced: true, ops: [{ shot_id: 's2', image_prompt: '雪天窗外' }] })
        const waitingMsg = String((await waiting.json() as { error?: { message?: string } }).error?.message)
        check(waiting.status === 409 && waitingMsg.includes('审阅'), '等待审阅期间不得叠加返修（先完成审阅决策，避免两个闸口互踩）')
        await db.update(pipelineRuns).set({ status: 'completed' }).where(eq(pipelineRuns.id, c.runId))
        // 上一次返修已把目标步回 pending；先恢复成「已收敛」，才能隔离出「他步失败」这一个变量
        await db.update(pipelineSteps).set({ status: 'succeeded' }).where(eq(pipelineSteps.runId, c.runId))
        await db.update(pipelineSteps).set({ status: 'failed' }).where(and(eq(pipelineSteps.runId, c.runId), eq(pipelineSteps.stepKey, 'voice')))
        const revBefore = (await c.sessRow()).planRevision
        const csess = await c.sessRow()
        const ofRes = await post(c.sessionId, 'rework', { planRevision: csess.planRevision!, planHash: String(csess.planHash), idempotencyKey: 'm42rwa-c4', acceptUnpriced: true, ops: [{ shot_id: 's2', image_prompt: '雪天窗外' }] })
        check(ofRes.status === 400 && (await errCode(ofRes)) === 'other_failed', '存在返修范围外失败步骤 → 400 other_failed 原样透传（不塌成 503 掩盖真实原因）')
        check((await c.sessRow()).planRevision === revBefore && (await db.select().from(assets).where(eq(assets.projectId, c.projectId))).filter((x) => x.purpose === 'storyboard').length === 2, '被拒的返修不产生半途改写（方案版本与分镜链零变化）')
        await db.update(pipelineSteps).set({ status: 'succeeded' }).where(and(eq(pipelineSteps.runId, c.runId), eq(pipelineSteps.stepKey, 'voice')))

        // —— 专业工作台仍不放开（返修只开会话内通道） ——
        const regen = await app.request(`/api/v1/runs/${d.runId}/shots/regenerate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ step_key: 'images', shot_id: 's2' }) })
        check(regen.status === 409, '通用工作台单镜重生成对创作 run 仍 409（预算/确认闸不因返修而绕过）')
        check(await codeOf(() => resetShotsForRework(d.runId, [{ stepKey: 'images', shots: [{ shotId: 's1', prompt: 'x' }] }], { allowCreation: false })) === 'creation_confirmation_required', '内部允许通道需显式 allowCreation（默认拒绝）')
        check(await codeOf(() => resetShotsForRework(d.runId, [{ stepKey: 'images', shots: [{ shotId: 'ghost', prompt: 'x' }] }], { allowCreation: true })) === 'no_task', '镜头无对应任务 → no_task（校验先于写入）')
        check((await d.taskRow('images', 's1')).status === 'succeeded' && (await d.stepRow('compose')).status === 'succeeded', '半途失败的批量重置不留下部分写入')
        const noRun = await makeReadySession('slideshow')
        check((await post(noRun.sessionId, 'rework/plan', { instruction: '第 1 镜改夜景', requestKey: 'm42rwp-nr' })).status === 409, '尚未开始制作的会话 → 409（没有可返修的镜头）')
        check((await post(999999, 'rework/plan', { instruction: '第 1 镜改夜景', requestKey: 'm42rwp-404' })).status === 404, '不存在的会话 → 404')
        check(llmCalls > 0 && mediaCalls === 0, '全程只命中文本模型端点：解析与确认都不直接调媒体生成（生成由续跑后的引擎与预算门禁负责）')
        check((await creationDetail(a.sessionId)).messages.some((m) => m.role === 'system' && JSON.stringify(m.payload).includes('"kind":"rework"')), '返修决策在详情对话流可见（刷新不丢历史）')
      } finally {
        globalThis.fetch = blocker
        engine.engine.startRun = origStart as typeof engine.engine.startRun
      }
}
