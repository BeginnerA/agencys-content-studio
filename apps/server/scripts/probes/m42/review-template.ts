/** review-template 分册：变体模板同构 / 确认选键 / 哈希收口 / 恢复路径零破坏 */
import { type M42Ctx } from './lib'
import { easyFixtureTemplate } from '../easy-fixture'

export async function runReviewTemplate(ctx: M42Ctx): Promise<void> {
  const { check, errOf, codeOf, makeReadySession, makeEasyRun, seedEndpoints } = ctx
      const { db } = await import('../../../src/db')
      const { apiConfigs, creationSessions, pipelineRuns, pipelineSteps, genTasks, projects } = await import('../../../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const { listTemplates } = await import('../../../src/pipeline/loader')
      const { hashJson } = await import('../../../src/hash')
      const { isCreationTemplate, recipeOf, assertRecipeSources } = await import('../../../src/services/creation-chat/recipe')
      const { isEasyChainRun } = await import('../../../src/pipeline/chain')
      const { confirmCreation, retryCreation } = await import('../../../src/services/creation-chat/execution')
      const engine = await import('../../../src/pipeline/engine')
      const origStart = engine.engine.startRun.bind(engine.engine)
      let started = 0
      engine.engine.startRun = ((runId: number) => { void runId; started += 1; return 'started' }) as typeof engine.engine.startRun

      try {
        // 三退场键的模板对象已改由冻结夹具供给：盘上不再出厂，判定口径改走退场名单
        check(isCreationTemplate('easy-video') && isCreationTemplate('easy-video-review') && isCreationTemplate('easy-dialogue') && !isCreationTemplate('easy-dialogue-review') && listTemplates().filter((t) => isCreationTemplate(t.key)).length === 0 && !isCreationTemplate('quick-video') && !isCreationTemplate('talking-clip'), '创作内部模板判定由退场名单短路（单一真源）：三份退场模板离盘后盘上恰 0 份、按键仍判内部（-review 已合并），且不误伤其它模板')
        const dlg = await easyFixtureTemplate('easy-dialogue')
        check(!!dlg.steps.find((s) => s.key === 'frames')?.gate && dlg.version === 2, '对白单模板已内置首帧审阅闸（version 2）')
        const base = await easyFixtureTemplate('easy-video')
        const variant = await easyFixtureTemplate('easy-video-review')
        check(JSON.stringify(variant.steps.map((s) => ({ ...s, gate: undefined }))) === JSON.stringify(base.steps), '变体除 gate 外步骤定义逐字同构（inputs/params/batch/when/after 零漂移）')
        check(base.steps.every((s) => !s.gate), '原 easy-video 模板不含任何 gate（现存会话恢复路径零破坏）')
        check(variant.steps.filter((s) => s.gate).map((s) => s.key).join() === 'images,frames', '审阅闸只挂图文画面与动态首帧两步')
        check(variant.steps.every((s) => !s.gate?.skip_label), '变体不声明 skip_label（免审＝不勾选审阅，不提供闸门跳过入口）')
        check(!!variant.steps.find((s) => s.key === 'frames')?.gate?.message?.includes('动态镜头'), '首帧闸文案明告「继续后才开始高费用生成」')
        check(variant.inputs.map((i) => i.key).join() === base.inputs.map((i) => i.key).join(), '变体启动输入契约与原模板一致（run.input 复用）')

        await seedEndpoints()
        // —— 确认入口已退场（批次②写侧切断）：历史 ready 会话调确认 → 410 easy_retired、零副作用 ——
        const r0 = await makeReadySession('slideshow')
        const s0 = (await db.select().from(creationSessions).where(eq(creationSessions.id, r0.sessionId)))[0]!
        const runs0 = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, r0.projectId))
        const confirmErr = await errOf(() => confirmCreation(r0.sessionId, { planRevision: s0.planRevision, planHash: s0.planHash, idempotencyKey: 'm42rev-retired-1', acceptUnpriced: false, reviewGate: true }))
        const confirmE = confirmErr as (Error & { code?: unknown; status?: unknown }) | null
        check(confirmE?.code === 'easy_retired' && confirmE?.status === 410 && confirmE.message.includes('轻松创作批准链已下线'), '历史 easy 会话确认入口 → 410 easy_retired 中文提示（批准链已下线）')
        const [p0] = await db.select().from(projects).where(eq(projects.id, r0.projectId))
        const [s0After] = await db.select().from(creationSessions).where(eq(creationSessions.id, r0.sessionId))
        check(
          started === 0 &&
            (await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, r0.projectId))).length === runs0.length &&
            p0!.status === 'draft' && p0!.templateKey === 'talking-clip' && s0After!.status === 'ready' && s0After!.runId == null,
          '退场确认拒绝：零新建 run、项目保持草稿与专业模板键、会话仍为待确认态',
        )
        const retryErr = await errOf(() => retryCreation(r0.sessionId, { planRevision: s0.planRevision, planHash: s0.planHash, idempotencyKey: 'm42rev-retired-2', acceptUnpriced: false, runId: 1 }))
        const retryE = retryErr as (Error & { code?: unknown; status?: unknown }) | null
        check(retryE?.code === 'easy_retired' && retryE?.status === 410 && retryE.message.includes('轻松创作批准链已下线'), '历史 easy 会话恢复入口 → 410 easy_retired（不再触达任何执行）')

        // —— 历史审阅变体 run 夹具（按已下线确认链落库口径直建）：读侧投影与执行期自校验仍在位 ——
        const a = await makeReadySession('slideshow')
        const fxA = await makeEasyRun(a, { templateKey: 'easy-video-review' })
        const runA = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, fxA.runId)))[0]!
        const recipeA = recipeOf(runA)!
        check(runA.templateKey === 'easy-video-review' && recipeA.templateHash === hashJson(await easyFixtureTemplate('easy-video-review')), '历史审阅变体 run：recipe 模板哈希与冻结夹具的变体一致')
        check(JSON.parse(String(runA.templateSnapshot)).steps.some((s: { key: string; gate?: unknown }) => s.key === 'images' && !!s.gate), 'run 模板快照固化 gate（执行期不读在线模板）')
        check((await errOf(() => assertRecipeSources(runA, recipeA))) === null, '审阅变体 run 的执行期自校验通过（recipe/快照/源资产三重一致）')
        const [projA] = await db.select().from(projects).where(eq(projects.id, a.projectId))
        check(projA!.templateKey === 'talking-clip' && projA!.status === 'active', '项目专业默认模板（talking-clip）与 run 执行模板（easy-video-review）解耦；不会把 easy-* 写回项目默认字段')
        check(a.pf.execution !== undefined && hashJson({ plan: a.plan, execution: a.pf.execution }) === (await db.select().from(creationSessions).where(eq(creationSessions.id, a.sessionId)))[0]!.planHash, '审阅变体选择不入 planHash（方案哈希仅由 plan + execution 决定）')

        // —— 原模板运行配置零回归 + 批准链标记优先语义 ——
        const b = await makeReadySession('dynamic')
        const fxB = await makeEasyRun(b, { templateKey: 'easy-video' })
        const runB = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, fxB.runId)))[0]!
        check(runB.templateKey === 'easy-video' && recipeOf(runB)!.templateHash === hashJson(await easyFixtureTemplate('easy-video')), '非审阅模板 run 仍用原模板形状与原哈希（冻结夹具口径）')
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

        // —— 恢复入口已退场（410）且执行期篡改守卫仍独立生效 ——
        await db.update(pipelineRuns).set({ status: 'failed' }).where(eq(pipelineRuns.id, runA.id))
        const retryRunA = await errOf(() => retryCreation(a.sessionId, { planRevision: 1, planHash: String(s0!.planHash), idempotencyKey: 'm42revA0002', acceptUnpriced: false, runId: runA.id }))
        const retryRunAE = retryRunA as (Error & { code?: unknown; status?: unknown }) | null
        check(retryRunAE?.code === 'easy_retired' && retryRunAE?.status === 410, '历史失败审阅 run 调会话恢复入口 → 410 easy_retired')
        check((await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runA.id)))[0]!.status === 'failed', '退场恢复拒绝不改写 run 状态（不重排队、不起引擎）')
        const rowA = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runA.id)))[0]!
        const wrongHash = JSON.stringify({ ...recipeA, templateHash: hashJson(await easyFixtureTemplate('easy-video')) })
        await db.update(pipelineRuns).set({ input: JSON.stringify({ ...JSON.parse(rowA.input), recipe: wrongHash }) }).where(eq(pipelineRuns.id, runA.id))
        const orphanErr = await errOf(async () => {
          const r = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runA.id)))[0]!
          await assertRecipeSources(r, recipeOf(r)!)
        })
        check(!!orphanErr && /方案/.test(orphanErr.message), '只改 run 内 recipe 与已批准方案不一致 → 执行期自校验仍拦截（不越权执行）')
        await db.update(creationSessions).set({ approvedPlan: wrongHash }).where(eq(creationSessions.id, a.sessionId))
        const tamperErr = await errOf(async () => {
          const r = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runA.id)))[0]!
          await assertRecipeSources(r, recipeOf(r)!)
        })
        check(!!tamperErr && /模板/.test(tamperErr.message), '审阅 run 的模板哈希被换成原模板值 → 执行期自校验继续拦截')
        await db.update(pipelineRuns).set({ status: 'failed' }).where(eq(pipelineRuns.id, runB.id))
        const retryRunB = await errOf(() => retryCreation(b.sessionId, { planRevision: 1, planHash: String(s0!.planHash), idempotencyKey: 'm42revB0002', acceptUnpriced: false, runId: runB.id }))
        check((retryRunB as (Error & { code?: unknown }) | null)?.code === 'easy_retired', '原 easy-video 失败会话恢复入口同样 410 easy_retired')
        await db.update(pipelineRuns).set({ status: 'failed' }).where(eq(pipelineRuns.status, 'queued'))

        // —— 专业端：不得直接启动创作模板；resume 委派会话恢复入口，随退场统一 410 ——
        const { app } = await import('../../../src/app')
        const direct = await app.request(`/api/v1/projects/${a.projectId}/runs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ template_key: 'easy-video-review', input: {} }) })
        check(direct.status === 400, '项目页直启审阅变体 run → 400（仍须从会话确认方案）')
        const resume = await app.request(`/api/v1/runs/${runB.id}/resume`, { method: 'POST' })
        const resumeBody = (await resume.json()) as { error?: { code?: string; message?: string } }
        check(resume.status === 410 && String(resumeBody.error?.code) === 'easy_retired', 'C：历史创作 run 走专业 resume → 委派 retryCreation 命中退场 410 easy_retired（不落朴素 resume）')
        // 级联重跑同源收口改由链身份闸承接：批准链 run 预览一律 410 easy_retired（旧的按任务受理状态分档 409 通道不再触达）
        const c4 = await makeReadySession('slideshow')
        const fxC4 = await makeEasyRun(c4, { templateKey: 'easy-video' })
        await db.update(pipelineRuns).set({ status: 'failed' }).where(eq(pipelineRuns.id, fxC4.runId))
        const tC4 = Date.now()
        const [firstStep] = await db.insert(pipelineSteps).values({ runId: fxC4.runId, seq: 1, stepKey: 'images', actionKey: 'ai_image', title: '生成画面', status: 'failed', createdAt: tC4, updatedAt: tC4 }).returning()
        // 夹具带真实外部 taskId 使「受理状态不明」判据为假：若闸仍看任务状态，此 run 不会落 409/410 分档差异——钉 410 证明拦截只看链身份
        await db.insert(genTasks).values({ projectId: c4.projectId, runId: fxC4.runId, stepId: firstStep!.id, kind: 'image', params: '{}', status: 'failed', attempts: 1, taskId: 'm42rev-c4-submitted', errorMsg: '已提交有回执', createdAt: tC4, updatedAt: tC4 })
        const cascadePrev = await app.request(`/api/v1/runs/${fxC4.runId}/steps/images/rerun-cascade`, { method: 'GET' })
        const cascadeBody = (await cascadePrev.json()) as { error?: { code?: string } }
        check(cascadePrev.status === 410 && String(cascadeBody.error?.code) === 'easy_retired', `C：创作 run 级联重跑预览 → 410 easy_retired（链身份闸先于受理状态分档，实际 status=${cascadePrev.status} code=${String(cascadeBody.error?.code)}）`)

        // —— 配置漂移读侧透出保留；续跑写侧已退场（410）且不重钉配置 ——
        const c5 = await makeReadySession('slideshow')
        const fxC5 = await makeEasyRun(c5, { templateKey: 'easy-video' })
        await db.update(pipelineRuns).set({ status: 'failed' }).where(eq(pipelineRuns.id, fxC5.runId))
        const imgPin = recipeOf((await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, fxC5.runId)))[0]!)!.endpoints.image!
        await db.update(apiConfigs).set({ model: 'probe-img-drifted', updatedAt: Date.now() + 1 }).where(eq(apiConfigs.id, imgPin.configId))
        const driftBody = (await (await app.request(`/api/v1/runs/${fxC5.runId}`)).json()) as { resumeConfigDrift?: Array<{ service: string; from: string; to: string | null }> }
        check((driftBody.resumeConfigDrift ?? []).some((d) => d.service === 'image' && d.to === 'probe-img-drifted'), 'GET /runs/:id 仍透出 resumeConfigDrift（漂移服务与新旧模型），供前端确认弹窗')
        const resumeNoDrift = await app.request(`/api/v1/runs/${fxC5.runId}/resume`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
        const driftCode = String((await resumeNoDrift.json() as { error?: { code?: string } }).error?.code)
        check(resumeNoDrift.status === 410 && driftCode === 'easy_retired', '配置漂移：历史 easy run 续跑入口已退场 410 easy_retired（未确认不改配置）')
        const resumeDrift = await app.request(`/api/v1/runs/${fxC5.runId}/resume`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accept_config_drift: true }) })
        const driftCode2 = String((await resumeDrift.json() as { error?: { code?: string } }).error?.code)
        check(resumeDrift.status === 410 && driftCode2 === 'easy_retired', '配置漂移：携带 accept_config_drift 同样 410 easy_retired（不再重钉端点快照）')
        const afterC5 = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, fxC5.runId)))[0]!
        const afterPin = recipeOf(afterC5)!.endpoints.image!
        check(afterC5.status === 'failed' && afterPin.configHash === imgPin.configHash && afterPin.model === imgPin.model, '退场续跑拒绝：run 保持 failed，端点快照未被重钉（不静默换模型/改价）')
        const driftAnchorErr = await errOf(() => assertRecipeSources(afterC5, recipeOf(afterC5)!))
        check(driftAnchorErr === null, '配置漂移下历史 run 仍通过执行期 assertRecipeSources 真源锚点校验（读侧完整）')

        // —— 逐段批准续跑入口：easy 历史会话仍走机器自身的 not_chain（行为逐字未变），退场闸按源码顺序钉在编排器写库之前 ——
        const { advanceChainSegment } = await import('../../../src/services/creation-chat/chain-advance')
        const advReady = await makeReadySession('slideshow')
        await makeEasyRun(advReady, { templateKey: 'easy-video' })
        await db.update(creationSessions).set({ status: 'started' }).where(eq(creationSessions.id, advReady.sessionId))
        const segBefore = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, advReady.projectId))).length
        const startedBefore = started
        const advErr = (await errOf(() => advanceChainSegment(advReady.sessionId, { idempotencyKey: 'm42rev-adv-1' }))) as (Error & { code?: unknown; status?: unknown }) | null
        check(
          String(advErr?.code) === 'not_chain' && String(advErr?.status) === '409' &&
            (await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, advReady.projectId))).length === segBefore && started === startedBefore,
          '对照：easy 历史会话（decision 列为 NULL）调 advance-chain 仍落机器自身的 not_chain 409，非链会话行为逐字未变、零派生 run、零启动（实测 code=' + String(advErr?.code) + ' status=' + String(advErr?.status) + '）',
        )
        const advHttp = await app.request('/api/v1/creation-sessions/' + advReady.sessionId + '/advance-chain', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idempotencyKey: 'm42rev-adv-2' }) })
        const advHttpBody = (await advHttp.json()) as { error?: { code?: string } }
        check(advHttp.status === 409 && String(advHttpBody.error?.code) === 'not_chain', 'POST /creation-sessions/:id/advance-chain 端点保留且状态语义未改（实测 ' + advHttp.status + '，契约面未删端点）')
        const { REPO_ROOT } = await import('../../probe-lib')
        const { join: joinPath } = await import('node:path')
        const advSrc = (await import('node:fs')).readFileSync(joinPath(REPO_ROOT, 'apps/server/src/services/creation-chat/chain-advance.ts'), 'utf8')
        const gateAt = advSrc.indexOf('isEasyChainRun(bound)')
        const callAt = advSrc.indexOf('await requestNextSegment(')
        check(
          gateAt > 0 && callAt > 0 && gateAt < callAt && (advSrc.match(/isEasyChainRun\(/g) ?? []).length === 1 && (advSrc.match(/routeDecisionOf\(s0\)/g) ?? []).length === 1,
          '续跑入口的退场闸按源码顺序钉死：链身份判定 1 处（index ' + gateAt + '）排在编排器 requestNextSegment（index ' + callAt + '）之前，routeDecisionOf 链式判定未被动过（闸只兜底写入面，不接管链型判定）',
        )
      } finally {
        engine.engine.startRun = origStart as typeof engine.engine.startRun
      }
}
