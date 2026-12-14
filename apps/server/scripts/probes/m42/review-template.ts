/** review-template 分册：变体模板同构 / 确认选键 / 哈希收口 / 恢复路径零破坏 */
import { type M42Ctx } from './lib'

export async function runReviewTemplate(ctx: M42Ctx): Promise<void> {
  const { check, errOf, makeReadySession, seedEndpoints } = ctx
      const { db } = await import('../../../src/db')
      const { apiConfigs, creationSessions, pipelineRuns, pipelineSteps, genTasks, projects } = await import('../../../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { loadTemplate, listTemplates } = await import('../../../src/pipeline/loader')
      const { hashJson } = await import('../../../src/hash')
      const { isCreationTemplate, recipeOf, assertRecipeSources } = await import('../../../src/services/creation-chat/recipe')
      const { isEasyChainRun } = await import('../../../src/pipeline/chain')
      const { confirmCreation, retryCreation } = await import('../../../src/services/creation-chat/execution')
      const engine = await import('../../../src/pipeline/engine')
      const origStart = engine.engine.startRun.bind(engine.engine)
      let started = 0
      engine.engine.startRun = ((runId: number) => { void runId; started += 1; return 'started' }) as typeof engine.engine.startRun

      try {
        check(isCreationTemplate('easy-video') && isCreationTemplate('easy-video-review') && isCreationTemplate('easy-dialogue') && !isCreationTemplate('easy-dialogue-review') && listTemplates().filter((t) => isCreationTemplate(t.key)).length === 3 && !isCreationTemplate('quick-video') && !isCreationTemplate('talking-clip'), '创作内部模板判定由 visibility 元数据派生（单一真源）：含旁白原模板+审阅变体+对白单模板恰 3 份（-review 已合并），且不误伤其它模板')
        const dlg = loadTemplate('easy-dialogue')
        check(!!dlg.steps.find((s) => s.key === 'frames')?.gate && dlg.version === 2, '对白单模板已内置首帧审阅闸（version 2）')
        const base = loadTemplate('easy-video')
        const variant = loadTemplate('easy-video-review')
        check(JSON.stringify(variant.steps.map((s) => ({ ...s, gate: undefined }))) === JSON.stringify(base.steps), '变体除 gate 外步骤定义逐字同构（inputs/params/batch/when/after 零漂移）')
        check(base.steps.every((s) => !s.gate), '原 easy-video 模板不含任何 gate（现存会话恢复路径零破坏）')
        check(variant.steps.filter((s) => s.gate).map((s) => s.key).join() === 'images,frames', '审阅闸只挂图文画面与动态首帧两步')
        check(variant.steps.every((s) => !s.gate?.skip_label), '变体不声明 skip_label（免审＝不勾选审阅，不提供闸门跳过入口）')
        check(!!variant.steps.find((s) => s.key === 'frames')?.gate?.message?.includes('动态镜头'), '首帧闸文案明告「继续后才开始高费用生成」')
        check(variant.inputs.map((i) => i.key).join() === base.inputs.map((i) => i.key).join(), '变体启动输入契约与原模板一致（run.input 复用）')

        await seedEndpoints()
        // —— 勾选审阅 → 变体模板 + 哈希按变体重算 ——
        const a = await makeReadySession('slideshow')
        const sA = (await db.select().from(creationSessions).where(eq(creationSessions.id, a.sessionId)))[0]!
        const runA = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, (await confirmCreation(a.sessionId, { planRevision: sA.planRevision, planHash: sA.planHash, idempotencyKey: 'm42revA0001', acceptUnpriced: false, reviewGate: true })).runId)))[0]!
        const recipeA = recipeOf(runA)!
        check(runA.templateKey === 'easy-video-review' && started === 1, '勾选「首帧后审阅」→ run 以变体模板启动并只启动一次')
        check(recipeA.templateHash === hashJson(loadTemplate('easy-video-review')), 'recipe 模板哈希按所选变体键重算')
        check(JSON.parse(String(runA.templateSnapshot)).steps.some((s: { key: string; gate?: unknown }) => s.key === 'images' && !!s.gate), 'run 模板快照固化 gate（执行期不读在线模板）')
        check((await errOf(() => assertRecipeSources(runA, recipeA))) === null, '审阅变体 run 的执行期自校验通过（recipe/快照/源资产三重一致）')
        const [projA] = await db.select().from(projects).where(eq(projects.id, a.projectId))
        check(projA!.templateKey === 'talking-clip' && projA!.status === 'active', '项目专业默认模板（talking-clip）与 run 执行模板（easy-video-review）解耦；确认不会把 easy-* 写回项目默认字段')
        check(sA.planHash === hashJson({ plan: a.plan, execution: a.pf.execution }), '审阅勾选不入 planHash（确认沿用原方案哈希）')

        // —— 不勾选 → 原模板零改动（与此前行为一致） ——
        const b = await makeReadySession('dynamic')
        const sB = (await db.select().from(creationSessions).where(eq(creationSessions.id, b.sessionId)))[0]!
        const runB = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, (await confirmCreation(b.sessionId, { planRevision: sB.planRevision, planHash: sB.planHash, idempotencyKey: 'm42revB0001', acceptUnpriced: false })).runId)))[0]!
        check(runB.templateKey === 'easy-video' && recipeOf(runB)!.templateHash === hashJson(loadTemplate('easy-video')), '未勾选审阅 → 仍用原模板与原哈希（默认行为零回归）')
        // 运行链模式只认显式标记；存量 NULL 由启动回填冻结，未回填不得按实时模板猜链。
        check(isEasyChainRun({ templateKey: 'easy-video', chainKind: 'easy' }) === true, 'chainKind=easy → 判为批准链（标记优先）')
        check(isEasyChainRun({ templateKey: 'easy-video', chainKind: 'route' }) === false, 'chainKind=route → 即使模板名是 easy-* 也判为非批准链（标记压过模板名）')
        let nullEasy = false
        try { isEasyChainRun({ templateKey: 'easy-video', chainKind: null }) } catch { nullEasy = true }
        check(nullEasy, 'chainKind=NULL 的未回填 run 必须抛错，不得按实时可见性判为批准链')
        let nullPro = false
        try { isEasyChainRun({ templateKey: 'quick-video', chainKind: null }) } catch { nullPro = true }
        check(nullPro, 'chainKind=NULL 的专业模板 run 同样不得静默降级为通用链')
        check(recipeOf({ ...runB, chainKind: 'route' }) === null, 'route run 不解析 recipe（不越界接管专业 run）')
        let nullRecipe = false
        try { recipeOf({ ...runB, chainKind: null, templateKey: 'quick-video' }) } catch { nullRecipe = true }
        check(nullRecipe, '未回填 NULL run 连 recipe 投影也不得按实时模板猜链')
        check(recipeOf({ ...runB, chainKind: 'easy', templateKey: 'ghost' }) !== null, '批准链标记优先：chainKind=easy 即解析 recipe、即便模板名被改成非 easy-*（证明运行模式不再依赖模板名）')

        // —— 恢复路径：变体按自身键通过；哈希与原模板互换必须被拦 ——
        await db.update(pipelineRuns).set({ status: 'failed' }).where(eq(pipelineRuns.id, runA.id))
        const retriedA = await retryCreation(a.sessionId, { planRevision: sA.planRevision, planHash: sA.planHash, idempotencyKey: 'm42revA0002', acceptUnpriced: false, runId: runA.id })
        const runA2 = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, retriedA.runId)))[0]!
        check(runA2.id === runA.id && runA2.templateKey === 'easy-video-review' && started === 3, '审阅会话断点恢复 → 仍在原 run，模板不变（原实现会误拦）')
        await db.update(pipelineRuns).set({ status: 'failed' }).where(eq(pipelineRuns.id, runA2.id))
        const wrongHash = JSON.stringify({ ...JSON.parse(String(JSON.parse(runA2.input).recipe)), templateHash: hashJson(loadTemplate('easy-video')) })
        await db.update(pipelineRuns).set({ input: JSON.stringify({ ...JSON.parse(runA2.input), recipe: wrongHash }) }).where(eq(pipelineRuns.id, runA2.id))
        const orphanErr = await errOf(() => retryCreation(a.sessionId, { planRevision: sA.planRevision, planHash: sA.planHash, idempotencyKey: 'm42revA0003', acceptUnpriced: false, runId: runA2.id }))
        check(!!orphanErr && /方案/.test(orphanErr.message), '只改 run 内 recipe 与已批准方案不一致 → 恢复被拦（不越权执行）')
        await db.update(creationSessions).set({ approvedPlan: wrongHash }).where(eq(creationSessions.id, a.sessionId))
        const tamperErr = await errOf(() => retryCreation(a.sessionId, { planRevision: sA.planRevision, planHash: sA.planHash, idempotencyKey: 'm42revA0004', acceptUnpriced: false, runId: runA2.id }))
        check(!!tamperErr && /模板/.test(tamperErr.message), '审阅 run 的哈希被换成原模板值 → 执行期与恢复期双重拦截')
        await db.update(pipelineRuns).set({ status: 'failed' }).where(eq(pipelineRuns.id, runB.id))
        check((await retryCreation(b.sessionId, { planRevision: sB.planRevision, planHash: sB.planHash, idempotencyKey: 'm42revB0002', acceptUnpriced: false, runId: runB.id })).runId === runB.id, '原 easy-video 失败会话仍在原 run 恢复（模板未变，零破坏）')
        // 恢复产生的 queued run 在本节不会真启动；先落终态，避免下游导入 app 时的启动恢复发出媒体请求
        await db.update(pipelineRuns).set({ status: 'failed' }).where(eq(pipelineRuns.status, 'queued'))

        // —— [方案C] 专业端不得直接「启动」创作模板；但「续跑」改为委派会话恢复真源 retryCreation：
        //     干净失败 run 就地安全续跑，被篡改/有状态不明任务的 run 仍被 retryCreation 各守卫 409 拦截 ——
        const { app } = await import('../../../src/app')
        const direct = await app.request(`/api/v1/projects/${a.projectId}/runs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ template_key: 'easy-video-review', input: {} }) })
        check(direct.status === 400, '项目页直启审阅变体 run → 400（仍须从会话确认方案）')
        // 被篡改哈希的 runA2：专业 resume 委派 retryCreation → assertRecipeSources 抛停机型普通 Error（模板版本漂移），
        // 专业端无法处理 → 统一归为须回会话核验 409 creation_confirmation_required（不泄漏成 400、不落朴素 generic resume）
        const resume = await app.request(`/api/v1/runs/${runA2.id}/resume`, { method: 'POST' })
        const resumeBody = (await resume.json()) as { error?: { code?: string; message?: string } }
        check(resume.status === 409 && String(resumeBody.error?.code) === 'creation_confirmation_required', 'C：被篡改创作 run 走专业 resume → 委派 retryCreation 命中模板漂移守卫，映射为 409 引导回会话（防越权/重复计费）')
        // 全新干净失败 run（无 gen_tasks → 无状态不明任务、recipe 未篡改）：专业 resume 委派恢复成功、留在原 run
        const c3 = await makeReadySession('slideshow')
        const sC = (await db.select().from(creationSessions).where(eq(creationSessions.id, c3.sessionId)))[0]!
        const runC = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, (await confirmCreation(c3.sessionId, { planRevision: sC.planRevision, planHash: sC.planHash, idempotencyKey: 'm42pro-clean-1', acceptUnpriced: false })).runId)))[0]!
        await db.update(pipelineRuns).set({ status: 'failed' }).where(eq(pipelineRuns.id, runC.id))
        const resumeC = await app.request(`/api/v1/runs/${runC.id}/resume`, { method: 'POST' })
        const bodyC = (await resumeC.json()) as { run?: { id?: number } }
        check(resumeC.status === 202 && bodyC.run?.id === runC.id, 'C：干净失败创作 run 专业 resume 委派 retryCreation，在原 run 内继续（免跳会话）')
        // 会话 runId 未变化：原 run 已 queued，再 resume → 状态闸 busy 409
        const resumeC2 = await app.request(`/api/v1/runs/${runC.id}/resume`, { method: 'POST' })
        check(resumeC2.status === 409 && String((await resumeC2.json() as { error?: { code?: string } }).error?.code) === 'busy', 'C：同 run 已 queued 后再 resume → 409 busy（状态闸）')
        // [方案C 同源收口] 级联重跑也是重复计费入口：含「受理状态不明」任务的失败创作 run，
        // 级联会重置链内非成功任务（歧义任务无 task_id 可续轮询→引擎重新提交）→ assertChainRepairable 必须与 resume 同源 409
        const c4 = await makeReadySession('slideshow')
        const sC4 = (await db.select().from(creationSessions).where(eq(creationSessions.id, c4.sessionId)))[0]!
        const runC4 = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, (await confirmCreation(c4.sessionId, { planRevision: sC4.planRevision, planHash: sC4.planHash, idempotencyKey: 'm42-casc-amb-1', acceptUnpriced: false })).runId)))[0]!
        await db.update(pipelineRuns).set({ status: 'failed' }).where(eq(pipelineRuns.id, runC4.id))
        // 引擎 startRun 被 stub → createRunRow 不会懒建步骤行；此处手建一步供歧义任务 FK 挂载（assertChainRepairable 的
        // 创作+歧义守卫先于步骤解析，故级联预览必然 409）
        const tC4 = Date.now()
        const [firstStep] = await db.insert(pipelineSteps).values({ runId: runC4.id, seq: 1, stepKey: 'images', actionKey: 'ai_image', title: '生成画面', status: 'failed', createdAt: tC4, updatedAt: tC4 }).returning()
        await db.insert(genTasks).values({ projectId: c4.projectId, runId: runC4.id, stepId: firstStep!.id, kind: 'image', params: '{}', status: 'failed', attempts: 1, errorMsg: '已提交无回执', createdAt: tC4, updatedAt: tC4 })
        const cascadePrev = await app.request(`/api/v1/runs/${runC4.id}/steps/images/rerun-cascade`, { method: 'GET' })
        const cascadeBody = (await cascadePrev.json()) as { error?: { code?: string } }
        check(cascadePrev.status === 409 && String(cascadeBody.error?.code) === 'creation_confirmation_required', 'C：含受理状态不明任务的创作 run 级联重跑预览 → 409 同源拦截（防级联重新提交重复扣费）')
        // —— [配置漂移就地续跑] 改图像模型 → 默认 resume 409 configuration_changed；GET 透出 resumeConfigDrift；
        //     显式 accept_config_drift → 202 原 run 内继续且端点快照已按当前配置重钉 ——
        const c5 = await makeReadySession('slideshow')
        const sC5 = (await db.select().from(creationSessions).where(eq(creationSessions.id, c5.sessionId)))[0]!
        const runC5 = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, (await confirmCreation(c5.sessionId, { planRevision: sC5.planRevision, planHash: sC5.planHash, idempotencyKey: 'm42-drift-1', acceptUnpriced: false })).runId)))[0]!
        await db.update(pipelineRuns).set({ status: 'failed' }).where(eq(pipelineRuns.id, runC5.id))
        const imgPin = recipeOf(runC5)!.endpoints.image!
        await db.update(apiConfigs).set({ model: 'probe-img-drifted', updatedAt: Date.now() + 1 }).where(eq(apiConfigs.id, imgPin.configId))
        const resumeNoDrift = await app.request(`/api/v1/runs/${runC5.id}/resume`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
        const driftCode = String((await resumeNoDrift.json() as { error?: { code?: string } }).error?.code)
        check(resumeNoDrift.status === 409 && driftCode === 'configuration_changed', '配置漂移：已批准图像实例模型变更 → 默认 resume 409 configuration_changed（未确认不改配置）')
        const driftBody = (await (await app.request(`/api/v1/runs/${runC5.id}`)).json()) as { resumeConfigDrift?: { service: string; from: string; to: string | null }[] }
        check((driftBody.resumeConfigDrift ?? []).some((d) => d.service === 'image' && d.to === 'probe-img-drifted'), 'GET /runs/:id 透出 resumeConfigDrift（漂移服务与新旧模型），供前端确认弹窗')
        const resumeDrift = await app.request(`/api/v1/runs/${runC5.id}/resume`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accept_config_drift: true }) })
        const driftRun = (await resumeDrift.json()) as { run?: { id?: number } }
        check(resumeDrift.status === 202 && driftRun.run?.id === runC5.id, '配置漂移：显式 accept_config_drift 后在原运行内继续（202）')
        const [newRunRow] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runC5.id))
        const newImg = recipeOf(newRunRow!)!.endpoints.image!
        check(newImg.configHash !== imgPin.configHash && newImg.model === 'probe-img-drifted', '原 run 已按当前配置重钉端点快照（configHash 刷新、model=probe-img-drifted）')
        const driftAnchorErr = await errOf(() => assertRecipeSources(newRunRow!, recipeOf(newRunRow!)!))
        check(driftAnchorErr === null, '配置漂移续跑：原 run 通过执行期 assertRecipeSources 真源锚点校验（approvedPlan 已随重钉同步）')
        const driftLog = JSON.parse(newRunRow!.input)['_resumeLog'] as Array<{ configRepin?: { previousRecipeHash?: string } }>
        check(driftLog.length === 1 && typeof driftLog[0]!.configRepin?.previousRecipeHash === 'string', '配置漂移续跑：旧 recipe 哈希写入 _resumeLog')
      } finally {
        engine.engine.startRun = origStart as typeof engine.engine.startRun
      }
}
