/** 剪辑阶段合成能力：集 → 带合成步骤的 run 定位、合成配置读写与校验（转场 / 音量 / 字幕烧录 / 原声 / 多画幅 / 品牌 / 清除）、
 *  镜头板新鲜度与结构编辑、剪辑工程交换探测与导出、重新合成安全门（被拒请求不落写）。 */
import type { M81ProbeCtx } from './ctx'

type AnyRecord = Record<string, any>

export async function runEdit(ctx: M81ProbeCtx): Promise<void> {
  const { check, jreq, db, pidOf, mkFileAsset, T0, getEgress } = ctx
  const { assets, episodes, genTasks, pipelineRuns, pipelineSteps } = await import('../../../src/db/schema')
  const { and, eq } = await import('drizzle-orm')
  const { writeTextAsset } = await import('../../../src/services/storage')

  const pid = await pidOf('剪辑阶段探针')
  const ser = await jreq('POST', `/api/v1/projects/${pid}/series`, { name: '剪辑短剧', total_episodes: 3 })
  const eps = (ser.body?.episodes ?? []) as Array<{ id: number; number: number }>
  const ep1 = Number(eps.find((e) => e.number === 1)?.id)
  const ep2 = Number(eps.find((e) => e.number === 2)?.id)
  const ep3 = Number(eps.find((e) => e.number === 3)?.id)
  check(ser.status === 201 && eps.length === 3 && Number.isInteger(ep1) && Number.isInteger(ep2) && Number.isInteger(ep3), `剪辑剧集夹具建立（实得 ${ser.status}/${eps.length}）`)

  const mkRun = async (opts: { episodeNumber: number; createdAt: number; status?: string; chainKind?: 'easy' | 'route' }): Promise<number> => {
    const status = opts.status ?? 'completed'
    const rowValues = {
      projectId: pid,
      templateKey: 'probe-m81',
      status,
      input: JSON.stringify({ episode_number: opts.episodeNumber }),
      startedAt: opts.createdAt,
      completedAt: status === 'completed' ? opts.createdAt + 50_000 : null,
      createdAt: opts.createdAt,
      updatedAt: opts.createdAt + 50_000,
    }
    const row =
      opts.chainKind === 'easy'
        ? (
            await db
              .insert(pipelineRuns)
              .values({ ...rowValues, chainKind: 'easy' })
              .returning({ id: pipelineRuns.id })
          )[0]!
        : (
            await db
              .insert(pipelineRuns)
              .values({ ...rowValues, chainKind: 'route' })
              .returning({ id: pipelineRuns.id })
          )[0]!
    return Number(row.id)
  }
  const mkStep = async (runId: number, seq: number, stepKey: string, actionKey: string, title: string, status = 'succeeded'): Promise<number> => {
    const row = (
      await db
        .insert(pipelineSteps)
        .values({
          runId,
          seq,
          stepKey,
          actionKey,
          title,
          status,
          attempts: 1,
          startedAt: T0 + 1000,
          completedAt: status === 'succeeded' || status === 'failed' ? T0 + 2000 : null,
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
  const mkTask = async (opts: { runId: number; stepId: number; shotId: string; status: string; createdAt: number }): Promise<number> => {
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
          prompt: `剪辑探针 ${opts.shotId}`,
          params: JSON.stringify({ shotId: opts.shotId }),
          status: opts.status,
          errorMsg: null,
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
  const mkStoryboardAsset = async (opts: { name: string; content: string; stepId: number; runId: number; createdAt: number }): Promise<number> => {
    const a = await writeTextAsset(pid, {
      name: opts.name,
      content: opts.content,
      purpose: 'storyboard',
      format: 'storyboard-json',
      stepId: opts.stepId,
      runId: opts.runId,
      tags: ['fixture'],
    })
    await db.update(assets).set({ createdAt: opts.createdAt, updatedAt: opts.createdAt }).where(eq(assets.id, a.id))
    return a.id
  }
  const mkFinalVideo = async (opts: { name: string; runId: number; stepId: number; params: string; duration: number; createdAt: number }): Promise<number> => {
    const row = (
      await db
        .insert(assets)
        .values({
          projectId: pid,
          runId: opts.runId,
          stepId: opts.stepId,
          kind: 'video',
          purpose: 'final_video',
          name: opts.name,
          mime: 'video/mp4',
          ext: 'mp4',
          duration: opts.duration,
          width: 1080,
          height: 1920,
          params: opts.params,
          tags: JSON.stringify(['fixture']),
          createdAt: opts.createdAt,
          updatedAt: opts.createdAt,
        })
        .returning({ id: assets.id })
    )[0]!
    return Number(row.id)
  }
  const mkSubtitle = async (opts: { name: string; runId: number; stepId: number; createdAt: number }): Promise<number> => {
    const row = (
      await db
        .insert(assets)
        .values({
          projectId: pid,
          runId: opts.runId,
          stepId: opts.stepId,
          kind: 'text',
          purpose: 'subtitle',
          name: opts.name,
          mime: 'application/x-subrip',
          ext: 'srt',
          tags: JSON.stringify(['fixture']),
          createdAt: opts.createdAt,
          updatedAt: opts.createdAt,
        })
        .returning({ id: assets.id })
    )[0]!
    return Number(row.id)
  }
  const relOf = async (id: number): Promise<string> => {
    const row = (await db.select({ relPath: assets.relPath }).from(assets).where(eq(assets.id, id)))[0]
    return row?.relPath ?? ''
  }

  // ---- 第一集最新运行（完整步骤链：分镜 / 镜头图 / 合成成片含字幕与时间轴快照） ----
  const runA = await mkRun({ episodeNumber: 1, createdAt: T0 + 10_000 })
  const sCastA = await mkStep(runA, 0, 'cast_lines', 'ai_text', '生成台词表')
  const sSbA = await mkStep(runA, 1, 'make_storyboard', 'ai_text', '生成分镜')
  const sGenA = await mkStep(runA, 2, 'gen_images', 'ai_image', '生成镜头图')
  const sComposeA = await mkStep(runA, 3, 'compose_video', 'ffmpeg_merge', '合成成片')
  await setStep(sCastA, { output: { asset_ids: [] } })

  const sbA = await mkStoryboardAsset({
    name: '第1集分镜.json',
    content: JSON.stringify({
      shots: [
        { id: 'S1', image_prompt: '旧码头清晨，薄雾', motion_prompt: '镜头缓缓推进', duration_sec: 4, lines: [{ text: '潮水退了。' }] },
        { id: 'S2', image_prompt: '木箱前撬锁', motion_prompt: '手持轻晃', duration: 3.5, lines: [{ text: '锁锈住了。' }] },
      ],
    }),
    stepId: sSbA,
    runId: runA,
    createdAt: T0 + 1000,
  })
  await setStep(sSbA, { output: { asset_ids: [sbA] } })

  await setStep(sGenA, { input: { shots: [sbA] } })
  const taskS1 = await mkTask({ runId: runA, stepId: sGenA, shotId: 'S1', status: 'succeeded', createdAt: T0 + 2500 })
  const taskS2 = await mkTask({ runId: runA, stepId: sGenA, shotId: 'S2', status: 'succeeded', createdAt: T0 + 2501 })
  const s1 = await mkShotAsset({ name: 'S1-第1版', stepId: sGenA, taskId: taskS1, runId: runA, shotId: 'S1', createdAt: T0 + 3000 })
  const s2 = await mkShotAsset({ name: 'S2-第1版', stepId: sGenA, taskId: taskS2, runId: runA, shotId: 'S2', createdAt: T0 + 3100 })
  await db.update(genTasks).set({ resultAssetId: s1 }).where(eq(genTasks.id, taskS1))
  await db.update(genTasks).set({ resultAssetId: s2 }).where(eq(genTasks.id, taskS2))
  await setStep(sGenA, { output: { asset_ids: [s1, s2] } })

  const relS1 = await relOf(s1)
  const relS2 = await relOf(s2)
  const finalA = await mkFinalVideo({
    name: '第1集成片.mp4',
    runId: runA,
    stepId: sComposeA,
    duration: 8,
    createdAt: T0 + 9000,
    params: JSON.stringify({
      inputs: { images: [s1, s2], shots_source: sbA },
      timeline: {
        v: 1,
        fps: 25,
        width: 1080,
        height: 1920,
        totalSec: 7.5,
        introSec: 0,
        outroSec: 0,
        segments: [
          { shotId: 'S1', assetId: s1, relPath: relS1, kind: 'image', durSec: 4, startSec: 0, lineIds: [], silenceSec: 0 },
          { shotId: 'S2', assetId: s2, relPath: relS2, kind: 'image', durSec: 3.5, startSec: 4, lineIds: [], silenceSec: 0 },
        ],
        lines: [],
        sfx: [],
        bgm: null,
        transition: null,
        subtitle: null,
        watermark: false,
      },
    }),
  })
  const subA = await mkSubtitle({ name: '第1集字幕.srt', runId: runA, stepId: sComposeA, createdAt: T0 + 9001 })
  await setStep(sComposeA, { output: { asset_ids: [finalA, subA] } })

  // ---- 第二集：最新运行无合成步骤；较早运行含合成步骤但无成片（回退目标） ----
  const runEmpty = await mkRun({ episodeNumber: 2, createdAt: T0 + 30_000 })
  const sCastEmpty = await mkStep(runEmpty, 0, 'cast_lines', 'ai_text', '生成台词表')
  await setStep(sCastEmpty, { output: { asset_ids: [] } })

  const runB = await mkRun({ episodeNumber: 2, createdAt: T0 + 20_000 })
  const sSbB = await mkStep(runB, 0, 'make_storyboard', 'ai_text', '生成分镜')
  const sComposeB = await mkStep(runB, 1, 'compose_video_b', 'ffmpeg_merge', '合成成片')
  await setStep(sSbB, { output: { asset_ids: [] } })
  await setStep(sComposeB, { output: { asset_ids: [] } })

  // ---- 其余运行：轻松创作链 / 运行中 / 已取消 / 存在其它失败步骤 / 有片无时间轴溯源 ----
  const runEasy = await mkRun({ episodeNumber: 9, createdAt: T0 + 40_000, chainKind: 'easy' })
  const sComposeE = await mkStep(runEasy, 0, 'compose_video_e', 'ffmpeg_merge', '合成成片')
  await setStep(sComposeE, { output: { asset_ids: [] } })

  const runActive = await mkRun({ episodeNumber: 8, createdAt: T0 + 50_000, status: 'running' })
  const sComposeAct = await mkStep(runActive, 0, 'compose_video_a', 'ffmpeg_merge', '合成成片')
  await setStep(sComposeAct, { output: { asset_ids: [] } })

  const runCancelled = await mkRun({ episodeNumber: 7, createdAt: T0 + 60_000, status: 'cancelled' })
  const sComposeCan = await mkStep(runCancelled, 0, 'compose_video_c', 'ffmpeg_merge', '合成成片')
  await setStep(sComposeCan, { output: { asset_ids: [] } })

  const runOtherFailed = await mkRun({ episodeNumber: 6, createdAt: T0 + 70_000 })
  const sGenFail = await mkStep(runOtherFailed, 0, 'gen_images', 'ai_image', '生成镜头图', 'failed')
  const sComposeOF = await mkStep(runOtherFailed, 1, 'compose_video', 'ffmpeg_merge', '合成成片')
  await setStep(sGenFail, { output: { asset_ids: [] } })
  await setStep(sComposeOF, { output: { asset_ids: [] } })

  const runNoTimeline = await mkRun({ episodeNumber: 5, createdAt: T0 + 80_000 })
  const sSbNT = await mkStep(runNoTimeline, 0, 'make_storyboard', 'ai_text', '生成分镜')
  const sGenNT = await mkStep(runNoTimeline, 1, 'gen_images', 'ai_image', '生成镜头图')
  const sComposeNT = await mkStep(runNoTimeline, 2, 'compose_video', 'ffmpeg_merge', '合成成片')
  const sbNT = await mkStoryboardAsset({
    name: '第5集分镜.json',
    content: JSON.stringify({ shots: [{ id: 'N1', image_prompt: '无溯源镜头', duration_sec: 3, lines: [] }] }),
    stepId: sSbNT,
    runId: runNoTimeline,
    createdAt: T0 + 1000,
  })
  await setStep(sSbNT, { output: { asset_ids: [sbNT] } })
  await setStep(sGenNT, { input: { shots: [sbNT] } })
  const taskNT = await mkTask({ runId: runNoTimeline, stepId: sGenNT, shotId: 'N1', status: 'succeeded', createdAt: T0 + 2500 })
  const shotNT = await mkShotAsset({ name: 'N1-第1版', stepId: sGenNT, taskId: taskNT, runId: runNoTimeline, shotId: 'N1', createdAt: T0 + 3000 })
  await db.update(genTasks).set({ resultAssetId: shotNT }).where(eq(genTasks.id, taskNT))
  await setStep(sGenNT, { output: { asset_ids: [shotNT] } })
  const finalNT = await mkFinalVideo({ name: '第5集成片.mp4', runId: runNoTimeline, stepId: sComposeNT, params: '{}', duration: 3, createdAt: T0 + 8000 })
  await setStep(sComposeNT, { output: { asset_ids: [finalNT] } })

  await db.update(episodes).set({ latestRunId: runA }).where(eq(episodes.id, ep1))
  await db.update(episodes).set({ latestRunId: runEmpty }).where(eq(episodes.id, ep2))

  // ---- 集列表与运行列表：最新运行编号回传、运行按创建时间倒序 ----
  const serR = await jreq('GET', `/api/v1/projects/${pid}/series`)
  const serEps = (serR.body?.episodes ?? []) as AnyRecord[]
  const view1 = serEps.find((e) => e.id === ep1)
  const view2 = serEps.find((e) => e.id === ep2)
  const view3 = serEps.find((e) => e.id === ep3)
  check(serR.status === 200 && view1?.latestRunId === runA && view2?.latestRunId === runEmpty && view3?.latestRunId === null, `集列表回传各集最新运行编号（实得 ${JSON.stringify(serEps.map((e) => ({ n: e.number, latestRunId: e.latestRunId })))}）`)

  const listR = await jreq('GET', `/api/v1/runs?project_id=${pid}`)
  const listIds = ((listR.body?.items ?? []) as AnyRecord[]).map((r) => r.id)
  check(listR.status === 200 && JSON.stringify(listIds) === JSON.stringify([runNoTimeline, runOtherFailed, runCancelled, runActive, runEasy, runEmpty, runB, runA]), `运行列表按创建时间倒序（实得 ${JSON.stringify(listIds)}）`)

  // ---- 集 → run 定位：latestRunId 含合成步骤优先，否则回退本集其它含合成步骤的运行 ----
  const tryRun = async (id: number): Promise<AnyRecord | null> => {
    const d = await jreq('GET', `/api/v1/runs/${id}`)
    if (d.status !== 200) return null
    const steps = (d.body?.steps ?? []) as AnyRecord[]
    return steps.some((s) => s.actionKey === 'ffmpeg_merge') ? (d.body as AnyRecord) : null
  }
  const locateEdit = async (ep: AnyRecord): Promise<{ runId: number | null; source: 'latest' | 'fallback' | null }> => {
    const tried = new Set<number>()
    if (ep.latestRunId != null) {
      tried.add(Number(ep.latestRunId))
      const hit = await tryRun(Number(ep.latestRunId))
      if (hit) return { runId: Number((hit.run as AnyRecord).id), source: 'latest' }
    }
    const list = await jreq('GET', `/api/v1/runs?project_id=${pid}`)
    for (const r of (list.body?.items ?? []) as AnyRecord[]) {
      if (tried.has(Number(r.id))) continue
      const num = Number(r.input?.['episode_number'])
      if (!Number.isInteger(num) || num !== Number(ep.number)) continue
      tried.add(Number(r.id))
      const hit = await tryRun(Number(r.id))
      if (hit) return { runId: Number((hit.run as AnyRecord).id), source: 'fallback' }
    }
    return { runId: null, source: null }
  }
  const loc1 = await locateEdit(view1 ?? {})
  const loc2 = await locateEdit(view2 ?? {})
  const loc3 = await locateEdit(view3 ?? {})
  check(loc1.runId === runA && loc1.source === 'latest', `第一集按最新运行命中合成运行（实得 ${JSON.stringify(loc1)}）`)
  check(loc2.runId === runB && loc2.source === 'fallback', `第二集最新运行无合成步骤时回退到本集可用运行（实得 ${JSON.stringify(loc2)}）`)
  check(loc3.runId === null && loc3.source === null, `第三集无运行且无匹配运行（实得 ${JSON.stringify(loc3)}）`)

  // ---- 合成配置读写与校验 ----
  const cfgGet = await jreq('GET', `/api/v1/runs/${runA}/compose/config`)
  check(cfgGet.status === 200 && JSON.stringify(cfgGet.body?.config) === '{}' && cfgGet.body?.easyChain === false, `初始合成配置为空且非轻松创作链（实得 ${JSON.stringify(cfgGet.body ?? null)}）`)
  const bgmGet = await jreq('GET', `/api/v1/runs/${runA}/compose/bgm`)
  const sfxGet = await jreq('GET', `/api/v1/runs/${runA}/compose/sfx`)
  check(bgmGet.status === 200 && bgmGet.body?.bgm === null && sfxGet.status === 200 && Array.isArray(sfxGet.body?.items) && sfxGet.body.items.length === 0, `未绑定配乐与镜头音效时回传空值（实得 ${JSON.stringify({ bgm: bgmGet.body?.bgm ?? null, sfx: sfxGet.body?.items ?? null })}）`)

  const putT = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { transition: 'fade', transition_duration: 0.5 })
  const cfgRead1 = await jreq('GET', `/api/v1/runs/${runA}/compose/config`)
  check(putT.status === 200 && putT.body?.ok === true && putT.body?.note === '配置已保存（重新合成后生效）' && putT.body?.config?.transition === 'fade' && putT.body?.config?.transition_duration === 0.5 && cfgRead1.body?.config?.transition === 'fade', `转场设置保存成功且回读一致（实得 ${putT.status}/${JSON.stringify(putT.body?.config ?? null)}）`)

  const putDurMax = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { transition_duration: 9 })
  const putDurMin = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { transition_duration: 0.01 })
  check(putDurMax.status === 200 && putDurMax.body?.config?.transition_duration === 2 && putDurMin.status === 200 && putDurMin.body?.config?.transition_duration === 0.1, `转场时长越界被夹到边界（实得 ${putDurMax.body?.config?.transition_duration ?? ''}/${putDurMin.body?.config?.transition_duration ?? ''}）`)

  const putBadT = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { transition: 'bad' })
  const cfgAfterBadT = await jreq('GET', `/api/v1/runs/${runA}/compose/config`)
  check(putBadT.status === 400 && putBadT.body?.error?.code === 'bad_field' && cfgAfterBadT.body?.config?.transition === 'fade', `非法转场被拒且旧值保留（实得 ${putBadT.status}/${putBadT.body?.error?.code ?? ''}）`)

  const putBurn = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { subtitleBurn: false })
  const putBurnBad = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { subtitleBurn: 'no' })
  check(putBurn.status === 200 && putBurn.body?.config?.subtitleBurn === false && putBurnBad.status === 400 && putBurnBad.body?.error?.code === 'bad_field', `字幕烧录开关按布尔校验（实得 ${putBurn.status}/${putBurnBad.status}）`)

  const putBgVol = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { bgm_volume: 2 })
  const putSfxVol = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { sfx_volume: 5 })
  const putFade = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { bgm_fade: -1 })
  check(putBgVol.status === 200 && putBgVol.body?.config?.bgm_volume === 1 && putSfxVol.status === 200 && putSfxVol.body?.config?.sfx_volume === 2 && putFade.status === 200 && putFade.body?.config?.bgm_fade === 0, `音量与淡入淡出越界被夹到边界（实得 ${putBgVol.body?.config?.bgm_volume ?? ''}/${putSfxVol.body?.config?.sfx_volume ?? ''}/${putFade.body?.config?.bgm_fade ?? ''}）`)
  const putVolBad = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { bgm_volume: 'loud' })
  check(putVolBad.status === 400 && putVolBad.body?.error?.code === 'bad_field' && String(putVolBad.body?.error?.message ?? '').includes('需为数字'), `非数字音量被拒（实得 ${putVolBad.status}/${putVolBad.body?.error?.message ?? ''}）`)

  const putLive = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { live_audio: 'mix' })
  const putLiveBad = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { live_audio: 'bad' })
  check(putLive.status === 200 && putLive.body?.config?.live_audio === 'mix' && putLiveBad.status === 400 && putLiveBad.body?.error?.code === 'bad_field' && String(putLiveBad.body?.error?.message ?? '').includes('off|mix'), `镜头原声档位按枚举校验（实得 ${putLive.body?.config?.live_audio ?? ''}/${putLiveBad.status}）`)

  const putMa = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { multi_aspect: { enabled: true, aspects: ['9:16', '16:9', '9:16'], strategy: 'pad' } })
  const ma = putMa.body?.config?.multi_aspect
  check(putMa.status === 200 && ma?.enabled === true && JSON.stringify(ma?.aspects) === JSON.stringify(['9:16', '16:9']) && ma?.strategy === 'pad', `多画幅去重保序且策略生效（实得 ${JSON.stringify(ma ?? null)}）`)
  const runRowA = (await db.select({ input: pipelineRuns.input }).from(pipelineRuns).where(eq(pipelineRuns.id, runA)))[0]
  const storedInput = JSON.parse(runRowA?.input ?? '{}') as AnyRecord
  const storedMa = storedInput?._compose?.multi_aspect
  check(storedInput?.episode_number === 1 && storedMa?.enabled === true && JSON.stringify(storedMa?.aspects) === JSON.stringify(['9:16', '16:9']) && storedMa?.strategy === 'pad', `多画幅配置落库且保留原输入键（实得 ${JSON.stringify({ ep: storedInput?.episode_number, ma: storedMa ?? null })}）`)

  const putMaBadAspect = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { multi_aspect: { enabled: true, aspects: ['2:1'] } })
  const putMaEmpty = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { multi_aspect: { enabled: true, aspects: [] } })
  check(putMaBadAspect.status === 400 && putMaBadAspect.body?.error?.code === 'bad_field' && String(putMaBadAspect.body?.error?.message ?? '').includes('非法画幅'), `非法多画幅枚举被拒（实得 ${putMaBadAspect.status}/${putMaBadAspect.body?.error?.message ?? ''}）`)
  check(putMaEmpty.status === 400 && putMaEmpty.body?.error?.code === 'bad_field' && String(putMaEmpty.body?.error?.message ?? '').includes('至少 1 项'), `启用多画幅但零画幅被拒（实得 ${putMaEmpty.status}/${putMaEmpty.body?.error?.message ?? ''}）`)
  const putMaDefault = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { multi_aspect: { enabled: true, aspects: ['9:16'] } })
  check(putMaDefault.status === 200 && putMaDefault.body?.config?.multi_aspect?.strategy === 'crop' && JSON.stringify(putMaDefault.body?.config?.multi_aspect?.aspects) === JSON.stringify(['9:16']), `多画幅策略缺省为裁切（实得 ${JSON.stringify(putMaDefault.body?.config?.multi_aspect ?? null)}）`)

  const putBrand = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { brand: { watermark: { position: 'tr', opacity: 0.8 } } })
  const brand = putBrand.body?.config?.brand
  check(putBrand.status === 200 && brand?.watermark?.position === 'tr' && brand?.watermark?.opacity === 0.8, `品牌水印覆盖保存成功（实得 ${JSON.stringify(brand ?? null)}）`)
  const putBrandBad = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { brand: { watermark: {} } })
  check(putBrandBad.status === 400 && putBrandBad.body?.error?.code === 'bad_field' && String(putBrandBad.body?.error?.message ?? '').includes('brand.watermark 无合法字段'), `空品牌槽补丁被拒（实得 ${putBrandBad.status}/${putBrandBad.body?.error?.message ?? ''}）`)
  const putBrandNull = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { brand: null })
  const cfgNoBrand = await jreq('GET', `/api/v1/runs/${runA}/compose/config`)
  check(putBrandNull.status === 200 && !('brand' in (putBrandNull.body?.config ?? {})) && !('brand' in (cfgNoBrand.body?.config ?? {})), `品牌覆盖显式空值可清除（实得 ${JSON.stringify(putBrandNull.body?.config ?? null)}）`)

  const putUnknown = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { unknown_key: 1 })
  const putDurDraft = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { shot_durations: { S1: 3 } })
  check(putUnknown.status === 400 && putUnknown.body?.error?.code === 'bad_field' && String(putUnknown.body?.error?.message ?? '').includes('未知配置键'), `未知配置键被拒（实得 ${putUnknown.status}/${putUnknown.body?.error?.message ?? ''}）`)
  check(putDurDraft.status === 400 && putDurDraft.body?.error?.code === 'bad_field' && String(putDurDraft.body?.error?.message ?? '').includes('合成返修闸'), `镜头时长不经返修闸直写被拒（实得 ${putDurDraft.status}/${putDurDraft.body?.error?.message ?? ''}）`)

  const putTNull = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { transition: null })
  check(putTNull.status === 200 && !('transition' in (putTNull.body?.config ?? {})), `转场显式空值可清除（实得 ${JSON.stringify(putTNull.body?.config ?? null)}）`)
  const putClear = await jreq('PUT', `/api/v1/runs/${runA}/compose/config`, { transition_duration: null, bgm_volume: null, bgm_fade: null, sfx_volume: null, live_audio: null, multi_aspect: null, subtitleBurn: null, brand: null })
  const cfgCleared = await jreq('GET', `/api/v1/runs/${runA}/compose/config`)
  check(putClear.status === 200 && JSON.stringify(putClear.body?.config) === '{}' && JSON.stringify(cfgCleared.body?.config) === '{}', `显式空值清除全部配置键并可回读为空（实得 ${JSON.stringify(cfgCleared.body?.config ?? null)}）`)

  const cfgEasy = await jreq('GET', `/api/v1/runs/${runEasy}/compose/config`)
  const putEasy = await jreq('PUT', `/api/v1/runs/${runEasy}/compose/config`, { transition: 'fade' })
  check(cfgEasy.status === 200 && cfgEasy.body?.easyChain === true && putEasy.status === 410 && putEasy.body?.error?.code === 'easy_retired', `轻松创作链可读配置但写被拒（实得 ${cfgEasy.status}/${putEasy.status}/${putEasy.body?.error?.code ?? ''}）`)
  const cfg404 = await jreq('GET', '/api/v1/runs/999999/compose/config')
  const put404 = await jreq('PUT', '/api/v1/runs/999999/compose/config', { transition: 'fade' })
  check(cfg404.status === 404 && cfg404.body?.error?.code === 'not_found' && put404.status === 404 && put404.body?.error?.code === 'not_found', `不存在的运行读写配置均被拒（实得 ${cfg404.status}/${put404.status}）`)

  // ---- 镜头板：镜头序列与合成新鲜度、缺参拒绝 ----
  const boardA = await jreq('GET', `/api/v1/runs/${runA}/shot-board?step_key=gen_images`)
  const bA = boardA.body as AnyRecord
  const shotsA = (bA?.shots ?? []) as AnyRecord[]
  const bs1 = shotsA.find((s) => s.shotId === 'S1')
  const bs2 = shotsA.find((s) => s.shotId === 'S2')
  check(boardA.status === 200 && bA?.step?.key === 'gen_images' && bA?.repairable?.ok === true && JSON.stringify(shotsA.map((s) => s.shotId)) === JSON.stringify(['S1', 'S2']), `镜头板读取成功且两镜保持分镜顺序（实得 ${boardA.status}/${JSON.stringify(shotsA.map((s) => s.shotId))}）`)
  check(bs1?.imagePrompt === '旧码头清晨，薄雾' && bs1?.duration === 4 && bs1?.selectedAssetId === s1 && JSON.stringify((bs1?.versions ?? []).map((v: AnyRecord) => v.id)) === JSON.stringify([s1]) && bs1?.raw?.lines?.[0]?.text === '潮水退了。', `第一镜回传画面词、时长、台词与当前版本（实得 ${JSON.stringify({ p: bs1?.imagePrompt, d: bs1?.duration, sel: bs1?.selectedAssetId })}）`)
  check(bs2?.imagePrompt === '木箱前撬锁' && bs2?.duration === 3.5 && bs2?.selectedAssetId === s2 && (bs2?.versions ?? []).length === 1, `第二镜回传画面词、时长与当前版本（实得 ${JSON.stringify({ p: bs2?.imagePrompt, d: bs2?.duration, sel: bs2?.selectedAssetId })}）`)
  check(bA?.compose?.stepKey === 'compose_video' && bA?.compose?.composedAt === T0 + 9000 && bA?.compose?.stale === false, `成片时间戳与上游一致时新鲜度判定为最新（实得 ${JSON.stringify(bA?.compose ?? null)}）`)

  const boardB = await jreq('GET', `/api/v1/runs/${runB}/shot-board?step_key=compose_video_b`)
  check(boardB.status === 200 && boardB.body?.compose?.stepKey === 'compose_video_b' && boardB.body?.compose?.composedAt === null && boardB.body?.compose?.stale === null, `无成片产物的合成步骤新鲜度为空（实得 ${JSON.stringify(boardB.body?.compose ?? null)}）`)

  const boardNT = await jreq('GET', `/api/v1/runs/${runNoTimeline}/shot-board?step_key=gen_images`)
  const bNT = boardNT.body as AnyRecord
  const shotsNT = (bNT?.shots ?? []) as AnyRecord[]
  check(boardNT.status === 200 && shotsNT.length === 1 && shotsNT[0]?.shotId === 'N1' && shotsNT[0]?.selectedAssetId === shotNT && bNT?.compose?.stepKey === 'compose_video' && bNT?.compose?.composedAt === T0 + 8000 && bNT?.compose?.stale === null, `无输入快照的成片新鲜度回传空判定（实得 ${JSON.stringify({ n: shotsNT.length, c: bNT?.compose ?? null })}）`)

  const boardNoKey = await jreq('GET', `/api/v1/runs/${runA}/shot-board`)
  check(boardNoKey.status === 400 && boardNoKey.body?.error?.code === 'bad_step_key', `镜头板缺步骤键参数被拒（实得 ${boardNoKey.status}/${boardNoKey.body?.error?.code ?? ''}）`)

  // ---- 剪辑工程交换探测与导出 ----
  const exA = await jreq('GET', `/api/v1/runs/${runA}/edit-exchange/formats`)
  const exABody = exA.body as AnyRecord
  const exAFormats = (exABody?.formats ?? []) as AnyRecord[]
  check(exA.status === 200 && exABody?.final_video === true && exABody?.timeline_source === 'stored' && exABody?.available === true && JSON.stringify(exAFormats.map((f) => f.format)) === JSON.stringify(['fcpxml', 'edl', 'otio']) && exAFormats.every((f) => f.enabled === true) && !('reason' in exABody), `含成片与时间轴快照的运行开放三种剪辑工程格式（实得 ${JSON.stringify(exABody ?? null)}）`)

  const exB = await jreq('GET', `/api/v1/runs/${runB}/edit-exchange/formats`)
  const exBFormats = (exB.body?.formats ?? []) as AnyRecord[]
  check(exB.status === 200 && exB.body?.final_video === false && exB.body?.timeline_source === null && exB.body?.available === false && exB.body?.reason === 'no_final_video' && exBFormats.length === 3 && exBFormats.every((f) => f.enabled === false), `无成片运行剪辑工程格式全部置灰并标注原因（实得 ${JSON.stringify(exB.body ?? null)}）`)

  const exNT = await jreq('GET', `/api/v1/runs/${runNoTimeline}/edit-exchange/formats`)
  check(exNT.status === 200 && exNT.body?.final_video === true && exNT.body?.timeline_source === null && exNT.body?.available === false && exNT.body?.reason === 'no_timeline' && ((exNT.body?.formats ?? []) as AnyRecord[]).every((f) => f.enabled === false), `有片无时间轴溯源的运行标注不可重算（实得 ${JSON.stringify(exNT.body ?? null)}）`)

  const postBadFmt = await jreq('POST', `/api/v1/runs/${runA}/edit-exchange`, { format: 'xml', include_media: false })
  check(postBadFmt.status === 400 && postBadFmt.body?.error?.code === 'bad_format', `非法剪辑工程格式被拒（实得 ${postBadFmt.status}/${postBadFmt.body?.error?.code ?? ''}）`)
  const postBadFinal = await jreq('POST', `/api/v1/runs/${runA}/edit-exchange`, { format: 'fcpxml', include_media: false, final_asset_id: 0 })
  check(postBadFinal.status === 400 && postBadFinal.body?.error?.code === 'bad_input', `非法成片资产编号被拒（实得 ${postBadFinal.status}/${postBadFinal.body?.error?.code ?? ''}）`)
  const postNT = await jreq('POST', `/api/v1/runs/${runNoTimeline}/edit-exchange`, { format: 'fcpxml', include_media: false })
  check(postNT.status === 400 && postNT.body?.error?.code === 'no_timeline', `无时间轴溯源不可导出剪辑工程（实得 ${postNT.status}/${postNT.body?.error?.code ?? ''}）`)
  const postB = await jreq('POST', `/api/v1/runs/${runB}/edit-exchange`, { format: 'fcpxml', include_media: false })
  check(postB.status === 400 && postB.body?.error?.code === 'no_final_video', `无成片不可导出剪辑工程（实得 ${postB.status}/${postB.body?.error?.code ?? ''}）`)

  const exPkg = await jreq('POST', `/api/v1/runs/${runA}/edit-exchange`, { format: 'fcpxml', include_media: false })
  check(exPkg.status === 201 && exPkg.body?.asset?.purpose === 'edit_exchange' && exPkg.body?.asset?.kind === 'archive' && exPkg.body?.asset?.runId === runA && exPkg.body?.asset?.ext === 'zip' && exPkg.body?.timeline_source === 'stored' && exPkg.body?.format === 'fcpxml' && exPkg.body?.final_asset_id === finalA, `剪辑工程包导出成功并绑定成片（实得 ${exPkg.status}/${JSON.stringify(exPkg.body ?? null)}）`)
  const exOtio = await jreq('POST', `/api/v1/runs/${runA}/edit-exchange`, { format: 'otio', include_media: false })
  check(exOtio.status === 201 && exOtio.body?.format === 'otio' && exOtio.body?.timeline_source === 'stored' && exOtio.body?.final_asset_id === finalA && typeof exOtio.body?.asset?.id === 'number', `另一种剪辑工程格式同样导出成功（实得 ${exOtio.status}/${exOtio.body?.format ?? ''}）`)

  // ---- 运行产物列表：仅步骤产出并集，含成片与字幕，回传步骤与摘要列 ----
  const assetsR = await jreq('GET', `/api/v1/runs/${runA}/assets`)
  const assetItems = (assetsR.body?.items ?? []) as AnyRecord[]
  const finalItem = assetItems.find((a) => a.id === finalA)
  const subItem = assetItems.find((a) => a.id === subA)
  check(assetsR.status === 200 && assetItems.length === 5 && JSON.stringify(assetItems.map((a) => a.id)) === JSON.stringify([sbA, s1, s2, finalA, subA]), `运行产物列表为步骤产出并集不含导出包（实得 ${assetsR.status}/${JSON.stringify(assetItems.map((a) => a.id))}）`)
  check(finalItem?.purpose === 'final_video' && finalItem?.stepId === sComposeA && subItem?.purpose === 'subtitle' && subItem?.stepId === sComposeA && assetItems.every((a) => 'sha256' in a && 'stepId' in a), `成片与字幕条目回传所属步骤与摘要列（实得 ${JSON.stringify({ f: finalItem ?? null, s: subItem ?? null })}）`)
  const assets404 = await jreq('GET', '/api/v1/runs/999999/assets')
  check(assets404.status === 404 && assets404.body?.error?.code === 'not_found', `不存在的运行产物列表被拒（实得 ${assets404.status}）`)

  // ---- 重新合成安全门：各类被拒请求均不落写（绝不触发合法合成） ----
  const snapRunStep = async (rid: number, key: string): Promise<string> => {
    const r = (await db.select({ status: pipelineRuns.status, updatedAt: pipelineRuns.updatedAt }).from(pipelineRuns).where(eq(pipelineRuns.id, rid)))[0]
    const s = key
      ? (
          await db
            .select({ status: pipelineSteps.status, updatedAt: pipelineSteps.updatedAt })
            .from(pipelineSteps)
            .where(and(eq(pipelineSteps.runId, rid), eq(pipelineSteps.stepKey, key)))
        )[0]
      : undefined
    return JSON.stringify({ run: r ?? null, step: s ?? null })
  }
  const rejectedRecompose = async (opts: { runId: number; stepKeyForSnap?: string; body: Record<string, unknown>; status: number; code: string; msgPart?: string; msgPart2?: string; label: string }): Promise<void> => {
    const before = await snapRunStep(opts.runId, opts.stepKeyForSnap ?? '')
    const r = await jreq('POST', `/api/v1/runs/${opts.runId}/recompose`, opts.body)
    const after = await snapRunStep(opts.runId, opts.stepKeyForSnap ?? '')
    const msg = String(r.body?.error?.message ?? '')
    const ok = r.status === opts.status && r.body?.error?.code === opts.code && (!opts.msgPart || msg.includes(opts.msgPart)) && (!opts.msgPart2 || msg.includes(opts.msgPart2)) && before === after
    check(ok, `${opts.label}（实得 ${r.status}/${r.body?.error?.code ?? ''}：${msg}；状态未变=${before === after}）`)
  }
  await rejectedRecompose({ runId: runA, stepKeyForSnap: 'gen_images', body: { step_key: 'gen_images' }, status: 400, code: 'bad_action', msgPart: '不支持此操作', label: '非合成步骤不可重新合成且不受写入影响' })
  await rejectedRecompose({ runId: runA, stepKeyForSnap: 'compose_video', body: {}, status: 400, code: 'bad_step_key', label: '缺步骤键的重新合成请求被拒' })
  await rejectedRecompose({ runId: runA, stepKeyForSnap: 'compose_video', body: { step_key: 'nope' }, status: 404, code: 'not_found', label: '不存在的步骤重新合成被拒' })
  await rejectedRecompose({ runId: runOtherFailed, stepKeyForSnap: 'compose_video', body: { step_key: 'compose_video' }, status: 400, code: 'other_failed', msgPart: '存在其他失败步骤', msgPart2: '生成镜头图', label: '存在其他失败步骤时拒绝重新合成' })
  await rejectedRecompose({ runId: runActive, stepKeyForSnap: 'compose_video_a', body: { step_key: 'compose_video_a' }, status: 400, code: 'run_active', label: '运行中拒绝重新合成' })
  await rejectedRecompose({ runId: runCancelled, stepKeyForSnap: 'compose_video_c', body: { step_key: 'compose_video_c' }, status: 400, code: 'run_cancelled', label: '已取消运行拒绝重新合成' })
  await rejectedRecompose({ runId: runEasy, stepKeyForSnap: 'compose_video_e', body: { step_key: 'compose_video_e' }, status: 410, code: 'easy_retired', label: '轻松创作链拒绝重新合成' })
  await rejectedRecompose({ runId: 999999, stepKeyForSnap: '', body: { step_key: 'compose_video' }, status: 404, code: 'not_found', label: '不存在的运行重新合成被拒' })

  // ---- 分镜结构编辑后成片标记待重新合成 ----
  const mutR = await jreq('POST', `/api/v1/runs/${runA}/shots/mutate`, {
    step_key: 'gen_images',
    ops: [{ op: 'patch', shot_id: 'S1', fields: { image_prompt: '走查改词：码头撬锁后的 S1', duration: 5 } }],
  })
  check(mutR.status === 201 && mutR.body?.ok === true && Number(mutR.body?.asset_id) > 0 && mutR.body?.asset_id !== sbA, `分镜结构编辑写回新版本资产（实得 ${mutR.status}/${mutR.body?.asset_id ?? ''}）`)
  const boardA2 = await jreq('GET', `/api/v1/runs/${runA}/shot-board?step_key=gen_images`)
  const bA2 = boardA2.body as AnyRecord
  const s1After = ((bA2?.shots ?? []) as AnyRecord[]).find((s) => s.shotId === 'S1')
  check(boardA2.status === 200 && bA2?.compose?.composedAt === T0 + 9000 && bA2?.compose?.stale === true, `分镜被编辑后成片标记待重新合成（实得 ${JSON.stringify(bA2?.compose ?? null)}）`)
  check(s1After?.imagePrompt === '走查改词：码头撬锁后的 S1' && s1After?.duration === 5 && s1After?.selectedAssetId === s1 && JSON.stringify((s1After?.versions ?? []).map((v: AnyRecord) => v.id)) === JSON.stringify([s1]), `编辑后镜头读出新词与新时长且版本与选中不变（实得 ${JSON.stringify({ p: s1After?.imagePrompt, d: s1After?.duration, sel: s1After?.selectedAssetId })}）`)

  check(getEgress() === 0, 'edit 节全程零出网')
}
