/** 分镜阶段读模型：集 → run 定位（集最新运行优先、缺分镜工作台步骤时回退本集最新可用运行、无运行集）、
 *  工作台步骤筛选与镜头板读模型（版本组 / 当前选中 / 失败任务 / 不可返修步骤）、角色与场景缩略真源，
 *  以及工作台结构编辑写回后读模型与产出步骤指向同步。 */
import type { M81ProbeCtx } from './ctx'

type AnyRecord = Record<string, any>

export async function runStoryboard(ctx: M81ProbeCtx): Promise<void> {
  const { check, jreq, db, pidOf, mkFileAsset, T0, getEgress } = ctx
  const { assets, episodes, genTasks, pipelineRuns, pipelineSteps } = await import('../../../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const { writeTextAsset } = await import('../../../src/services/storage')

  const pid = await pidOf('分镜阶段探针')
  const ser = await jreq('POST', `/api/v1/projects/${pid}/series`, { name: '分镜短剧', total_episodes: 3 })
  const eps = (ser.body?.episodes ?? []) as Array<{ id: number; number: number }>
  const ep1 = Number(eps.find((e) => e.number === 1)?.id)
  const ep2 = Number(eps.find((e) => e.number === 2)?.id)
  const ep3 = Number(eps.find((e) => e.number === 3)?.id)
  check(ser.status === 201 && eps.length === 3 && Number.isInteger(ep1) && Number.isInteger(ep2) && Number.isInteger(ep3), `分镜剧集夹具建立（实得 ${ser.status}/${eps.length}）`)

  // ---- 角色 / 场景实体与参考图画像（分镜卡缩略取自资产库同一真源） ----
  const charAsset = await mkFileAsset(pid, '林小满定妆')
  const charR = await jreq('POST', '/api/v1/entities', {
    kind: 'character',
    name: '林小满',
    aliases: ['小满'],
    summary: '女主角',
    project_id: pid,
  })
  const charId = Number(charR.body?.entity?.id)
  const charRefR = await jreq('POST', `/api/v1/entities/${charId}/references`, { assetId: charAsset.id, role: 'base' })
  const sceneAsset = await mkFileAsset(pid, '旧码头场景图')
  const sceneR = await jreq('POST', '/api/v1/entities', { kind: 'scene', name: '旧码头', project_id: pid })
  const sceneId = Number(sceneR.body?.entity?.id)
  const sceneRefR = await jreq('POST', `/api/v1/entities/${sceneId}/references`, { assetId: sceneAsset.id, role: 'base' })
  check(charR.status === 201 && charRefR.status === 201 && sceneR.status === 201 && sceneRefR.status === 201, `角色与场景实体夹具建立（实得 ${charR.status}/${charRefR.status}/${sceneR.status}/${sceneRefR.status}）`)

  const libCharR = await jreq('GET', `/api/v1/projects/${pid}/assets-library?category=character`)
  const libChar = ((libCharR.body?.items ?? []) as AnyRecord[]).find((it) => it.name === '林小满')
  check(libCharR.status === 200 && libChar?.kind === 'entity' && libChar?.category === 'character' && Array.isArray(libChar?.aliases) && libChar.aliases.includes('小满') && libChar?.asset?.id === charAsset.id && libChar?.asset?.urls?.thumb === `/api/v1/assets/${charAsset.id}/thumb?v=2`, `资产库角色条目回传别名与启用参考图缩略（实得 ${JSON.stringify(libChar?.asset ?? null)}）`)
  const libSceneR = await jreq('GET', `/api/v1/projects/${pid}/assets-library?category=scene`)
  const libScene = ((libSceneR.body?.items ?? []) as AnyRecord[]).find((it) => it.name === '旧码头')
  check(libSceneR.status === 200 && libScene?.asset?.id === sceneAsset.id && libScene?.asset?.urls?.thumb === `/api/v1/assets/${sceneAsset.id}/thumb?v=2`, `资产库场景条目回传参考图缩略（实得 ${JSON.stringify(libScene?.asset ?? null)}）`)

  // ---- 运行 / 步骤 / 任务 / 资产夹具 ----
  const mkRun = async (episodeNumber: number, createdAt: number): Promise<number> => {
    const row = (
      await db
        .insert(pipelineRuns)
        .values({
          projectId: pid,
          templateKey: 'probe-m81',
          chainKind: 'route',
          status: 'completed',
          input: JSON.stringify({ episode_number: episodeNumber }),
          startedAt: createdAt,
          completedAt: createdAt + 50_000,
          createdAt,
          updatedAt: createdAt + 50_000,
        })
        .returning({ id: pipelineRuns.id })
    )[0]!
    return Number(row.id)
  }
  const mkStep = async (runId: number, seq: number, stepKey: string, actionKey: string, title: string): Promise<number> => {
    const row = (
      await db
        .insert(pipelineSteps)
        .values({
          runId,
          seq,
          stepKey,
          actionKey,
          title,
          status: 'succeeded',
          attempts: 1,
          startedAt: T0 + 1000,
          completedAt: T0 + 2000,
          createdAt: T0 + 1000,
          updatedAt: T0 + 2000,
        })
        .returning({ id: pipelineSteps.id })
    )[0]!
    return Number(row.id)
  }
  const setStep = async (stepId: number, patch: { input?: unknown; output?: unknown }): Promise<void> => {
    const values: Record<string, string> = {}
    if (patch.input !== undefined) values['input'] = JSON.stringify(patch.input)
    if (patch.output !== undefined) values['output'] = JSON.stringify(patch.output)
    await db.update(pipelineSteps).set(values).where(eq(pipelineSteps.id, stepId))
  }
  const mkTask = async (opts: { runId: number; stepId: number; shotId: string; status: string; errorMsg?: string; createdAt: number }): Promise<number> => {
    const row = (
      await db
        .insert(genTasks)
        .values({
          projectId: pid,
          runId: opts.runId,
          stepId: opts.stepId,
          kind: 'image',
          provider: 'fixture',
          model: 'fixture-img',
          prompt: `分镜探针 ${opts.shotId}`,
          params: JSON.stringify({ shotId: opts.shotId }),
          status: opts.status,
          errorMsg: opts.errorMsg ?? null,
          attempts: 1,
          createdAt: opts.createdAt,
          updatedAt: opts.createdAt,
          completedAt: opts.status === 'succeeded' ? opts.createdAt + 500 : null,
        })
        .returning({ id: genTasks.id })
    )[0]!
    return Number(row.id)
  }
  const mkShotAsset = async (opts: { name: string; stepId: number; taskId: number; runId: number; shotId: string; createdAt: number }): Promise<number> => {
    const a = await mkFileAsset(pid, opts.name)
    await db
      .update(assets)
      .set({
        purpose: 'shot_image',
        stepId: opts.stepId,
        taskId: opts.taskId,
        runId: opts.runId,
        params: JSON.stringify({ shotId: opts.shotId }),
        width: 64,
        height: 96,
        createdAt: opts.createdAt,
        updatedAt: opts.createdAt,
      })
      .where(eq(assets.id, a.id))
    return a.id
  }

  // runA（第一集最新）：完整步骤链；分镜步三镜（S1 两版选中第二版、S2 一版、S3 失败）
  const runA = await mkRun(1, T0 + 10_000)
  const sCastA = await mkStep(runA, 0, 'cast_lines', 'ai_text', '生成台词表')
  const sSbA = await mkStep(runA, 1, 'make_storyboard', 'ai_text', '生成分镜')
  const sRefPromptA = await mkStep(runA, 2, 'ref_prompts', 'ai_text', '参考图提示词')
  const sGenRefs = await mkStep(runA, 3, 'gen_refs', 'ai_image', '生成参考图')
  const sGenFrames = await mkStep(runA, 4, 'gen_frames', 'ai_image', '生成首帧')
  const sGenImages = await mkStep(runA, 5, 'gen_images', 'ai_image', '生成镜头图')
  const sGenExtra = await mkStep(runA, 6, 'gen_extra', 'ai_image', '空镜头输入步骤')

  const linesAsset = await writeTextAsset(pid, {
    name: '第1集台词表.json',
    content: JSON.stringify({ lines: [{ id: 'L1', speaker: '林小满', text: '潮水退了。' }] }),
    purpose: 'script',
    format: 'lines-json',
    stepId: sCastA,
    runId: runA,
    tags: ['fixture'],
  })
  await setStep(sCastA, { output: { asset_ids: [linesAsset.id] } })

  const sbDoc = {
    shots: [
      {
        id: 'S1',
        image_prompt: '旧码头清晨，薄雾，林小满回望',
        motion_prompt: '镜头缓缓推进',
        duration_sec: 4,
        characters: ['林小满'],
        location: '旧码头',
        lines: ['L1'],
      },
      {
        id: 'S2',
        image_prompt: '陈阿水蹲在木箱前撬锁',
        motion_prompt: '手持轻晃',
        duration: 3.5,
        characters: ['小满', '陈阿水'],
        location: '旧码头',
        lines: [],
      },
      {
        id: 'S3',
        image_prompt: '远处货轮汽笛拉响',
        duration_sec: 2.5,
        characters: ['未登记角色'],
        location: '未登记场景',
        lines: ['nonexistent'],
      },
    ],
  }
  const sbAsset = await writeTextAsset(pid, {
    name: '第1集分镜.json',
    content: JSON.stringify(sbDoc, null, 2),
    purpose: 'storyboard',
    format: 'storyboard-json',
    stepId: sSbA,
    runId: runA,
    tags: ['fixture'],
  })
  await setStep(sSbA, { output: { asset_ids: [sbAsset.id] } })

  const refPromptsAsset = await writeTextAsset(pid, {
    name: '第1集参考图提示词.json',
    content: JSON.stringify({ prompts: [{ name: '林小满定妆', prompt: 'red dress' }] }),
    purpose: 'script',
    format: 'plan-json',
    stepId: sRefPromptA,
    runId: runA,
    tags: ['fixture'],
  })
  await setStep(sRefPromptA, { output: { asset_ids: [refPromptsAsset.id] } })

  await setStep(sGenRefs, { input: { shots: [refPromptsAsset.id] }, output: { asset_ids: [] } })
  await setStep(sGenExtra, { input: { shots: [] }, output: { asset_ids: [] } })

  await setStep(sGenFrames, { input: { shots: [sbAsset.id] } })
  const taskFrame = await mkTask({ runId: runA, stepId: sGenFrames, shotId: 'S1', status: 'succeeded', createdAt: T0 + 4000 })
  const frameS1 = await mkShotAsset({
    name: 'S1-首帧',
    stepId: sGenFrames,
    taskId: taskFrame,
    runId: runA,
    shotId: 'S1',
    createdAt: T0 + 4500,
  })
  await db.update(genTasks).set({ resultAssetId: frameS1 }).where(eq(genTasks.id, taskFrame))
  await setStep(sGenFrames, { output: { asset_ids: [frameS1] } })

  await setStep(sGenImages, { input: { shots: [sbAsset.id] } })
  const taskS1 = await mkTask({ runId: runA, stepId: sGenImages, shotId: 'S1', status: 'succeeded', createdAt: T0 + 5000 })
  const taskS2 = await mkTask({ runId: runA, stepId: sGenImages, shotId: 'S2', status: 'succeeded', createdAt: T0 + 5001 })
  const taskS3 = await mkTask({
    runId: runA,
    stepId: sGenImages,
    shotId: 'S3',
    status: 'failed',
    errorMsg: '供应商超时',
    createdAt: T0 + 5002,
  })
  const s1v1 = await mkShotAsset({ name: 'S1-第1版', stepId: sGenImages, taskId: taskS1, runId: runA, shotId: 'S1', createdAt: T0 + 5100 })
  const s1v2 = await mkShotAsset({ name: 'S1-第2版', stepId: sGenImages, taskId: taskS1, runId: runA, shotId: 'S1', createdAt: T0 + 5200 })
  const s2v1 = await mkShotAsset({ name: 'S2-第1版', stepId: sGenImages, taskId: taskS2, runId: runA, shotId: 'S2', createdAt: T0 + 5300 })
  await db.update(genTasks).set({ resultAssetId: s1v2 }).where(eq(genTasks.id, taskS1))
  await db.update(genTasks).set({ resultAssetId: s2v1 }).where(eq(genTasks.id, taskS2))
  await setStep(sGenImages, { output: { asset_ids: [s1v2, s2v1] } })
  check(taskS3 > 0 && s1v1 > 0, '第一集镜头任务与版本资产夹具建立')

  // runC（第二集最新，无分镜工作台步骤）+ runB（第二集较早，有可用分镜工作台步骤 → 回退目标）
  const runC = await mkRun(2, T0 + 30_000)
  const sCastC = await mkStep(runC, 0, 'cast_lines', 'ai_text', '生成台词表')
  await setStep(sCastC, { output: { asset_ids: [] } })

  const runB = await mkRun(2, T0 + 20_000)
  const sSbB = await mkStep(runB, 0, 'make_storyboard', 'ai_text', '生成分镜')
  const sGenB = await mkStep(runB, 1, 'gen_images', 'ai_image', '生成镜头图')
  const sbBAsset = await writeTextAsset(pid, {
    name: '第2集分镜.json',
    content: JSON.stringify({
      shots: [
        {
          id: 'B1',
          image_prompt: '第2集旧码头夜戏，陈阿水提灯巡视',
          motion_prompt: '缓慢横移',
          duration_sec: 3,
          characters: ['林小满'],
          location: '旧码头',
          lines: [],
        },
      ],
    }),
    purpose: 'storyboard',
    format: 'storyboard-json',
    stepId: sSbB,
    runId: runB,
    tags: ['fixture'],
  })
  await setStep(sSbB, { output: { asset_ids: [sbBAsset.id] } })
  await setStep(sGenB, { input: { shots: [sbBAsset.id] } })
  const taskB1 = await mkTask({ runId: runB, stepId: sGenB, shotId: 'B1', status: 'succeeded', createdAt: T0 + 2000 })
  const b1 = await mkShotAsset({ name: 'B1-第1版', stepId: sGenB, taskId: taskB1, runId: runB, shotId: 'B1', createdAt: T0 + 2100 })
  await db.update(genTasks).set({ resultAssetId: b1 }).where(eq(genTasks.id, taskB1))
  await setStep(sGenB, { output: { asset_ids: [b1] } })

  await db.update(episodes).set({ latestRunId: runA }).where(eq(episodes.id, ep1))
  await db.update(episodes).set({ latestRunId: runC }).where(eq(episodes.id, ep2))

  // ---- 集列表读模型：latestRunId 与 runStatus 由左关联运行派生 ----
  const serR = await jreq('GET', `/api/v1/projects/${pid}/series`)
  const serEps = (serR.body?.episodes ?? []) as AnyRecord[]
  const view1 = serEps.find((e) => e.id === ep1)
  const view2 = serEps.find((e) => e.id === ep2)
  const view3 = serEps.find((e) => e.id === ep3)
  check(serR.status === 200 && view1?.latestRunId === runA && view1?.runStatus === 'completed' && view1?.status === 'completed' && view2?.latestRunId === runC && view2?.runStatus === 'completed' && view3?.latestRunId === null && view3?.runStatus === null, `集列表回传 latestRunId 与 runStatus（实得 ${JSON.stringify(serEps.map((e) => ({ n: e.number, latestRunId: e.latestRunId, runStatus: e.runStatus })))}）`)

  // 运行列表按创建时间倒序：第二集两条运行中无工作台步骤的最新运行排在前（回退靠后一条命中）
  const listR = await jreq('GET', `/api/v1/runs?project_id=${pid}`)
  const listIds = ((listR.body?.items ?? []) as AnyRecord[]).map((r) => r.id)
  check(listR.status === 200 && JSON.stringify(listIds) === JSON.stringify([runC, runB, runA]), `运行列表按创建时间倒序（实得 ${JSON.stringify(listIds)}）`)

  // ---- 集 → run 定位：最新运行优先，缺分镜工作台步骤时回退本集最新可用运行 ----
  const workbenchOf = (steps: AnyRecord[]): AnyRecord[] =>
    steps.filter((s) => {
      if (s.actionKey !== 'ai_image' && s.actionKey !== 'ai_video') return false
      const shots = s.input?.['shots']
      return Array.isArray(shots) && shots.length > 0
    })
  const tryRun = async (id: number): Promise<{ detail: AnyRecord; steps: AnyRecord[] } | null> => {
    const d = await jreq('GET', `/api/v1/runs/${id}`)
    if (d.status !== 200) return null
    const steps = workbenchOf((d.body?.steps ?? []) as AnyRecord[])
    return steps.length ? { detail: d.body, steps } : null
  }
  const locate = async (ep: AnyRecord): Promise<{ runId: number | null; source: 'latest' | 'fallback' | null }> => {
    const tried = new Set<number>()
    if (ep.latestRunId != null) {
      tried.add(Number(ep.latestRunId))
      const hit = await tryRun(Number(ep.latestRunId))
      if (hit) return { runId: Number(hit.detail.run.id), source: 'latest' }
    }
    const list = await jreq('GET', `/api/v1/runs?project_id=${pid}`)
    for (const r of (list.body?.items ?? []) as AnyRecord[]) {
      if (tried.has(Number(r.id))) continue
      const num = Number(r.input?.['episode_number'])
      if (!Number.isInteger(num) || num !== Number(ep.number)) continue
      tried.add(Number(r.id))
      const hit = await tryRun(Number(r.id))
      if (hit) return { runId: Number(hit.detail.run.id), source: 'fallback' }
    }
    return { runId: null, source: null }
  }

  const loc1 = await locate(view1 ?? {})
  const loc2 = await locate(view2 ?? {})
  const loc3 = await locate(view3 ?? {})
  check(loc1.runId === runA && loc1.source === 'latest', `第一集按 latestRunId 命中最新运行（实得 ${JSON.stringify(loc1)}）`)
  check(loc2.runId === runB && loc2.source === 'fallback', `第二集最新运行无工作台步骤时回退到本集可用运行（实得 ${JSON.stringify(loc2)}）`)
  check(loc3.runId === null && loc3.source === null, `第三集无运行且无匹配运行（实得 ${JSON.stringify(loc3)}）`)

  // ---- 工作台步骤筛选：仅图像/视频动作且 input.shots 非空 ----
  const detailA = await jreq('GET', `/api/v1/runs/${runA}`)
  const stepsA = (detailA.body?.steps ?? []) as AnyRecord[]
  const candA = workbenchOf(stepsA).map((s) => s.stepKey)
  check(detailA.status === 200 && JSON.stringify(candA) === JSON.stringify(['gen_refs', 'gen_frames', 'gen_images']), `工作台步骤筛选命中三个候选并排除文本步与空镜头输入步（实得 ${JSON.stringify(candA)}）`)
  const detailC = await jreq('GET', `/api/v1/runs/${runC}`)
  check(detailC.status === 200 && workbenchOf((detailC.body?.steps ?? []) as AnyRecord[]).length === 0, '无分镜工作台步骤的运行候选为空')

  // ---- 镜头板读模型（镜头图步骤）：版本组 / 当前选中 / 失败任务 / 分镜原字段 ----
  const boardA = await jreq('GET', `/api/v1/runs/${runA}/shot-board?step_key=gen_images`)
  const bA = boardA.body as AnyRecord
  const shotsA = (bA?.shots ?? []) as AnyRecord[]
  const s1 = shotsA.find((s) => s.shotId === 'S1')
  const s2 = shotsA.find((s) => s.shotId === 'S2')
  const s3 = shotsA.find((s) => s.shotId === 'S3')
  check(boardA.status === 200 && bA?.step?.key === 'gen_images' && bA?.repairable?.ok === true && JSON.stringify(shotsA.map((s) => s.shotId)) === JSON.stringify(['S1', 'S2', 'S3']), `镜头板读取成功且三镜保持分镜顺序（实得 ${boardA.status}/${JSON.stringify(shotsA.map((s) => s.shotId))}）`)
  check(s1?.imagePrompt === '旧码头清晨，薄雾，林小满回望' && s1?.duration === 4 && s1?.task?.status === 'succeeded' && JSON.stringify((s1?.versions ?? []).map((v: AnyRecord) => v.id)) === JSON.stringify([s1v1, s1v2]) && s1?.selectedAssetId === s1v2 && s1?.raw?.duration_sec === 4 && Array.isArray(s1?.raw?.lines) && s1?.raw?.lines[0] === 'L1', `第一镜回传提示词、时长、两版升序与选中第二版（实得 ${JSON.stringify({ dur: s1?.duration, sel: s1?.selectedAssetId, v: (s1?.versions ?? []).map((v: AnyRecord) => v.id) })}）`)
  check(s2?.duration === 3.5 && (s2?.versions ?? []).length === 1 && s2?.selectedAssetId === s2v1 && s2?.raw?.duration_sec === undefined && Array.isArray(s2?.raw?.characters) && s2?.raw?.characters[0] === '小满', `第二镜按 duration 字段回传时长且版本与选中一致（实得 ${JSON.stringify({ dur: s2?.duration, sel: s2?.selectedAssetId })}）`)
  check(s3?.task?.status === 'failed' && s3?.task?.errorMsg === '供应商超时' && (s3?.versions ?? []).length === 0 && s3?.selectedAssetId === null && s3?.duration === 2.5, `失败镜回传任务错误与零版本零选中（实得 ${JSON.stringify({ task: s3?.task ?? null, v: s3?.versions?.length ?? null })}）`)
  const storyboardLike = shotsA.some((s) => ['duration_sec', 'duration', 'lines', 'location', 'scene', 'action', 'motion_prompt'].some((k) => k in ((s.raw ?? {}) as AnyRecord)))
  check(storyboardLike, '镜头板原始镜头字段可供阶段页判定为分镜步')

  // 首帧步骤：仅 S1 有版本且选中首帧图
  const boardFrames = await jreq('GET', `/api/v1/runs/${runA}/shot-board?step_key=gen_frames`)
  const frameShot = ((boardFrames.body?.shots ?? []) as AnyRecord[])[0]
  check(boardFrames.status === 200 && boardFrames.body?.repairable?.ok === true && frameShot?.shotId === 'S1' && frameShot?.selectedAssetId === frameS1 && (frameShot?.versions ?? []).length === 1, `首帧步骤镜头板只回传已出图版本（实得 ${JSON.stringify({ sel: frameShot?.selectedAssetId, v: frameShot?.versions?.length ?? null })}）`)

  // 参考图步骤：分镜源不可解析 → 空镜头且不可返修
  const boardRefs = await jreq('GET', `/api/v1/runs/${runA}/shot-board?step_key=gen_refs`)
  const refShots = (boardRefs.body?.shots ?? []) as AnyRecord[]
  check(boardRefs.status === 200 && refShots.length === 0 && boardRefs.body?.repairable?.ok === false && String(boardRefs.body?.repairable?.reason ?? '').includes('分镜解析失败'), `不可解析步骤回传空镜头与不可返修原因（实得 ${JSON.stringify(boardRefs.body?.repairable ?? null)}）`)

  // 回退运行（第二集可用运行）的镜头板
  const boardB = await jreq('GET', `/api/v1/runs/${runB}/shot-board?step_key=gen_images`)
  const shotsB = (boardB.body?.shots ?? []) as AnyRecord[]
  check(boardB.status === 200 && boardB.body?.repairable?.ok === true && shotsB.length === 1 && shotsB[0]?.shotId === 'B1' && shotsB[0]?.selectedAssetId === b1 && (shotsB[0]?.versions ?? []).length === 1, `回退运行的镜头板可用且命中唯一镜头（实得 ${JSON.stringify({ ok: boardB.body?.repairable?.ok, n: shotsB.length })}）`)

  // ---- 工作台结构编辑写回：写新分镜版本资产并替换产出步骤指向，镜头板读回新值 ----
  const mutateR = await jreq('POST', `/api/v1/runs/${runA}/shots/mutate`, {
    step_key: 'gen_images',
    ops: [{ op: 'patch', shot_id: 'S1', fields: { image_prompt: '走查改词：林小满在系船柱旁回望', duration: 5 } }],
  })
  const newAssetId = Number(mutateR.body?.asset_id)
  check(mutateR.status === 201 && mutateR.body?.ok === true && mutateR.body?.shots === 3 && Number.isInteger(newAssetId) && newAssetId > 0 && newAssetId !== sbAsset.id, `结构编辑写回 201 并产出新分镜资产（实得 ${mutateR.status}/asset=${mutateR.body?.asset_id ?? ''}）`)
  const newAssetRow = (await db.select().from(assets).where(eq(assets.id, newAssetId)))[0]
  const newParams = newAssetRow?.params ? (JSON.parse(newAssetRow.params) as AnyRecord) : {}
  check(newAssetRow?.name === '第1集分镜-工作台编辑.json' && newAssetRow?.purpose === 'storyboard' && newAssetRow?.stepId === sSbA && newAssetRow?.runId === runA && JSON.stringify(newParams['ops']) === JSON.stringify(['patch']) && newParams['source_asset_id'] === sbAsset.id, `新分镜资产登记为产出步骤产物并带编辑来源参数（实得 ${JSON.stringify({ name: newAssetRow?.name, step: newAssetRow?.stepId, params: newParams })}）`)

  const detailA2 = await jreq('GET', `/api/v1/runs/${runA}`)
  const stepsA2 = (detailA2.body?.steps ?? []) as AnyRecord[]
  const sbOut2 = (stepsA2.find((s) => s.stepKey === 'make_storyboard')?.output?.['asset_ids'] ?? []) as number[]
  const imgOut2 = (stepsA2.find((s) => s.stepKey === 'gen_images')?.output?.['asset_ids'] ?? []) as number[]
  check(JSON.stringify(sbOut2) === JSON.stringify([newAssetId]), `产出步骤输出已替换为新分镜资产（实得 ${JSON.stringify(sbOut2)}）`)
  check(JSON.stringify(imgOut2) === JSON.stringify([s1v2, s2v1]), `镜头图步骤既有选中产物指向不被结构编辑改动（实得 ${JSON.stringify(imgOut2)}）`)

  const boardA2 = await jreq('GET', `/api/v1/runs/${runA}/shot-board?step_key=gen_images`)
  const s1After = ((boardA2.body?.shots ?? []) as AnyRecord[]).find((s) => s.shotId === 'S1')
  check(s1After?.imagePrompt === '走查改词：林小满在系船柱旁回望' && s1After?.duration === 5 && JSON.stringify((s1After?.versions ?? []).map((v: AnyRecord) => v.id)) === JSON.stringify([s1v1, s1v2]) && s1After?.selectedAssetId === s1v2, `写回后镜头板读出新提示词与新时长且版本与选中不变（实得 ${JSON.stringify({ p: s1After?.imagePrompt, d: s1After?.duration, sel: s1After?.selectedAssetId })}）`)

  check(getEgress() === 0, 'storyboard 节全程零出网')
}
