/** 隔离数据库与素材目录；所有网络默认阻断，不运行收费生成。 */
import { isolatedEnv, makeChecker, runSections } from './probe-lib'

const env = isolatedEnv('m41', { bridge: ['templates', 'prompts'] })
const originalFetch = globalThis.fetch
globalThis.fetch = async () => { throw new Error('探针禁止外部网络') }

async function main() {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-m41')
  const checker = makeChecker(log)
  const check = checker.check
  await runSections({ log, title: 'M41', checker, sections: ['projection', 'api-error-extra'], cleanup: () => { globalThis.fetch = originalFetch; env.cleanup() }, runners: {
    projection: async () => {
      const { db, initDb } = await import('../src/db')
      const { projects, creationSessions, pipelineRuns, pipelineSteps, genTasks, assets } = await import('../src/db/schema')
      const { projectCreation } = await import('../src/services/creation-chat/projection')
      const { creationDetail, pageCreationSessions } = await import('../src/services/creation-chat/store')
      const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
      const { registerAsset, ensureProjectDirs, relPathOf, absPathOf } = await import('../src/services/storage')
      const { writeFileSync } = await import('node:fs')
      const { eq } = await import('drizzle-orm')
      await initDb()
      const now = Date.now()
      const plan = creationPlanSchema.parse({ title: '七镜测试', summary: '阶段及恢复展示', genre: 'science', duration: 35, mode: 'dynamic', style: '清晰', script: '七句台词',
        lines: Array.from({ length: 7 }, (_, i) => ({ id: `l${i}`, text: `台词${i}` })),
        shots: Array.from({ length: 7 }, (_, i) => ({ id: `s${i}`, duration: 5, image_prompt: '画面', motion_prompt: '动态', lines: [`l${i}`] })),
      })
      const [project] = await db.insert(projects).values({ name: 'M41', genre: 'other', status: 'draft', createdAt: now, updatedAt: now }).returning()
      const projectId = project!.id
      const [run] = await db.insert(pipelineRuns).values({ projectId, templateKey: 'easy-video', chainKind: 'easy', status: 'failed', error: '相同错误', input: JSON.stringify({ recipe: JSON.stringify({ plan, videoMode: 'i2v' }) }), createdAt: now, updatedAt: now }).returning()
      const [session] = await db.insert(creationSessions).values({ projectId, requestKey: 'projection-m41', status: 'started', plan: JSON.stringify(plan), approvedPlan: JSON.stringify(plan), runId: run!.id, createdAt: now, updatedAt: now }).returning()
      const steps = await db.insert(pipelineSteps).values(['voice', 'captions', 'images', 'frames', 'motion', 'compose'].map((key, i) => ({ runId: run!.id, seq: i, stepKey: key, actionKey: key, title: key, status: ['voice', 'captions', 'frames'].includes(key) ? 'succeeded' : key === 'images' ? 'skipped' : key === 'motion' ? 'failed' : 'pending', error: key === 'motion' ? '相同错误' : null, createdAt: now, updatedAt: now }))).returning()
      ensureProjectDirs(projectId)
      const media: typeof assets.$inferSelect[] = []
      for (const key of ['voice', 'frames']) {
        const step = steps.find((s) => s.stepKey === key)!
        const output: number[] = []
        for (let i = 0; i < 7; i++) {
          const relPath = relPathOf(projectId, 'source', `${key}-${i}.txt`)
          writeFileSync(absPathOf(relPath), 'offline-fixture')
          const a = await registerAsset(projectId, { name: `${key}-${i}`, kind: key === 'voice' ? 'audio' : 'image', relPath, runId: run!.id, stepId: step.id, params: key === 'voice' ? { lineId: `l${i}` } : { shotId: `s${i}` } })
          media.push(a); output.push(a.id)
          await db.insert(genTasks).values({ projectId, runId: run!.id, stepId: step.id, kind: a.kind, params: a.params!, status: 'succeeded', resultAssetId: a.id, createdAt: now, updatedAt: now })
        }
        step.output = JSON.stringify({ asset_ids: output })
        await db.update(pipelineSteps).set({ output: step.output }).where(eq(pipelineSteps.id, step.id))
      }
      let tasks = await db.select().from(genTasks)
      tasks.push({ ...tasks[0]!, id: 999 })
      let p = projectCreation(session!, run!, steps, tasks, media)
      const stage = (key: string) => p.progress.stages.find((s) => s.key === key)!
      check(stage('voice').completed === 7 && stage('frames').completed === 7, '七句配音/七张首帧成功，重复任务不放大计数')
      check(stage('motion').completed === null && stage('motion').status === 'failed', '无子任务时显示真实步骤失败，不编造比例')
      check(p.progress.stages.filter((s) => s.applicable === true && s.status === 'succeeded').length === 3, '视频未成功仍有三个阶段完成')
      check(p.artifacts.shots.length === 7 && p.artifacts.shots.every((s) => s.image.selected?.available && s.voices[0]?.available), '七镜已有图像和配音均可见')
      check(p.progress.issue?.details.length === 1 && p.progress.issue.details[0]?.scopes.length === 2, '相同原始错误去重并保留作用阶段')
      for (const mode of ['i2v', 't2v', 'none']) {
        p = projectCreation(session!, { ...run!, input: JSON.stringify({ recipe: JSON.stringify({ plan: { ...plan, mode: mode === 'none' ? 'slideshow' : 'dynamic' }, videoMode: mode }) }) }, steps, tasks, media)
        check(stage('frames').applicable === (mode === 'i2v') && stage('images').applicable === (mode === 'none') && stage('motion').applicable === (mode !== 'none'), `${mode} 分支适用性来自冻结输入`)
      }
      p = projectCreation({ ...session!, approvedPlan: null }, { ...run!, input: '{bad' }, steps, tasks, media)
      check(p.artifacts.shots.length === 0 && stage('images').applicable === null, '损坏冻结元数据不借用可变会话方案编造成果')
      const recoveredRun = { ...run!, id: run!.id + 100 }
      const recoveredSteps = steps.map((s) => ({ ...s, runId: recoveredRun.id, id: s.id + 100 }))
      tasks = tasks.map((t) => ({ ...t, runId: recoveredRun.id, stepId: t.stepId! + 100 }))
      p = projectCreation(session!, recoveredRun, recoveredSteps, tasks, media)
      check(p.artifacts.shots[0]?.image.selected?.reused === true && p.artifacts.shots[0].image.selected.available, '新 run 显式复用旧素材仍可预览')
      const firstImage = media.find((a) => a.kind === 'image')!
      p = projectCreation(session!, recoveredRun, recoveredSteps, tasks, media.map((a) => a.id === firstImage.id ? { ...a, projectId: projectId + 1 } : a))
      check(p.artifacts.shots[0]?.image.selected?.available === false && p.artifacts.shots[0].image.selected.name === '素材不可用', '跨项目引用不泄露资产元信息')
      p = projectCreation(session!, recoveredRun, recoveredSteps, tasks, media.map((a) => a.id === firstImage.id ? { ...a, params: JSON.stringify({ shotId: 's6' }) } : a))
      check(!p.artifacts.shots[0]?.image.selected?.available, '任务结果与资产镜头关联冲突时不可预览')
      p = projectCreation(session!, recoveredRun, recoveredSteps, tasks, media.map((a) => a.id === firstImage.id ? { ...a, deletedAt: now } : a))
      check(p.artifacts.shots[0]?.image.selected?.available === false, '已删除素材以不可用占位显示')
      p = projectCreation(session!, recoveredRun, recoveredSteps, tasks, media, (a) => a.id !== firstImage.id)
      check(p.artifacts.shots[0]?.image.selected?.available === false, '文件丢失不使详情崩溃')
      p = projectCreation(session!, recoveredRun, recoveredSteps, tasks, [...media, { ...firstImage, id: 9000, runId: 9000 }])
      check(p.artifacts.shots[0]?.image.selected?.assetId === firstImage.id && p.artifacts.shots[0].image.candidates.every((c) => c.assetId === firstImage.id), '不扫描无关项目历史新版本')
      const localTasks = tasks.map((t) => ({ ...t, runId: run!.id, stepId: t.stepId! - 100 }))
      const uncertain = { ...localTasks[0]!, id: 1000, status: 'failed', kind: 'video', attempts: 1, taskId: null, resultAssetId: null, params: '{bad' }
      p = projectCreation(session!, run!, steps, [...localTasks, uncertain, { ...uncertain, id: 1001, taskId: 'external-id' }], media)
      check(p.progress.recovery.requiredTaskIds.join() === '1000' && p.progress.recovery.queryTaskCount === 1 && p.progress.uncertainTasks[0]?.label === '任务 #1000', '无编号核实项与有编号恢复查询分离，未知关联不虚构镜头')
      const finalRel = relPathOf(projectId, 'final_video', 'offline.mp4')
      writeFileSync(absPathOf(finalRel), 'offline-fixture')
      const final = await registerAsset(projectId, { kind: 'video', purpose: 'final_video', name: 'final', runId: run!.id, relPath: finalRel, params: { delivery_checked: true } })
      const later = await registerAsset(projectId, { kind: 'video', purpose: 'final_video', name: 'later', runId: run!.id, relPath: finalRel, params: { delivery_checked: true } })
      await db.update(pipelineRuns).set({ status: 'completed' }).where(eq(pipelineRuns.id, run!.id))
      check((await creationDetail(session!.id)).result?.videoId === later.id, '详情选择最新合格成片')
      p = projectCreation(session!, { ...run!, status: 'completed' }, steps, localTasks, [...media, final, { ...later, relPath: 'missing-file.mp4' }])
      check(p.result === null && p.progress.status === 'failed', '最新合格版本丢失时不悄悄回退旧版')
      await db.update(assets).set({ params: '{}' }).where(eq(assets.id, final.id))
      await db.update(assets).set({ params: '{}' }).where(eq(assets.id, later.id))
      const detail = await creationDetail(session!.id)
      check(detail.result === null && detail.progress?.status === 'failed', '完成 run 无合格成片，详情不得误报成功')
      check((await pageCreationSessions()).items.find((s) => s.id === session!.id)?.runStatus === 'failed', '列表沿用严格交付状态投影')
      check(!JSON.stringify(p).includes('relPath') && !JSON.stringify(p).includes('external-id'), '展示 DTO 不暴露本地路径/完整任务参数/外部编号')
    },
    // 首轮输入客户端 use-first-input 随旧版页面退场删除；此处只留前端 HTTP 出口的契约针。
    'api-error-extra': async () => {
      // === 错误体附带字段必须原样到达调用方（前端唯一 HTTP 出口的契约）===
      // 服务端在错误体里放机器可读字段：可回读的会话 id、被拦删除的冲突项目清单、异步操作的 operationId。
      // 出口若只取 code/message，界面就只能显示一句话，要按字段动作（跳到那条草稿、列出冲突项）就得从中文文案里反解编号——契约写在文案里，改文案即断。
      {
        const { api: clientApi, ApiError } = await import('../../web/src/lib/api/core')
        const prevFetch = globalThis.fetch
        const json = (payload: unknown, status: number) =>
          async () =>
            new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
        globalThis.fetch = json(
          {
            error: { code: 'plan_unsatisfiable', message: '镜头档位下方案不可满足', sessionId: 4242, projects: ['赛事口播'] },
          },
          422,
        )
        let shape = ''
        let carried: Record<string, unknown> | null = null
        try {
          await clientApi.get('/api/v1/creation-chat/sessions')
        } catch (e) {
          if (e instanceof ApiError) {
            shape = `${e.code}|${e.status}|${e.message}`
            carried = e.extra
          }
        } finally {
          globalThis.fetch = prevFetch
        }
        check(shape === 'plan_unsatisfiable|422|镜头档位下方案不可满足' && (carried as Record<string, unknown> | null)?.sessionId === 4242 && JSON.stringify((carried as Record<string, unknown> | null)?.projects) === JSON.stringify(['赛事口播']), '422 错误体里 code/message 之外的字段逐键交给调用方（会话 id 按字段取用，不从拒绝文案反解）')
        globalThis.fetch = json({ detail: 'upstream gateway blew up' }, 502)
        let bare: InstanceType<typeof ApiError> | null = null
        try {
          await clientApi.get('/api/v1/creation-chat/sessions')
        } catch (e) {
          if (e instanceof ApiError) bare = e
        } finally {
          globalThis.fetch = prevFetch
        }
        check(bare?.code === 'http_502' && bare?.status === 502 && Object.keys(bare?.extra ?? {}).length === 0, '负例：错误体没有 error 结构时按状态码兜底，不凭空造附带字段（界面不会拿到假会话 id）')
      }
    },
  } })
}
void main()
