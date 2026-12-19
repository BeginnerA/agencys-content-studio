import { and, eq, inArray } from 'drizzle-orm'
import { db } from '../../db'
import { assets, genTasks, type CharacterRow, type GenTask } from '../../db/schema'
import { buildVideoRequest, getVideoAdapter } from '../../adapters/video'
import { resolveEndpoint, type EndpointPin } from '../../adapters/provider'
import type { GeneratedVideo, VideoAdapter, VideoGenRequest } from '../../adapters/types'
import type { VideoTaskQueryResult } from '@agencys/ai-provider-kit'
import { assetToDataUri } from '../../services/asset-ref'
import { loadEntityIndex } from '../../services/character'
import { probeMediaDuration } from '../../services/ffmpeg'
import { absPathOf } from '../../services/storage'
import { saveGeneratedMedia } from '../../services/net'
import { emitStudioEvent } from '../../services/events'
import { shotDurationSec } from '../../services/shot/helpers'
import { parseShotLines, planAudioDrivenShotDurations } from './ffmpeg-merge/align'
import { lineIdOfVoiceAsset } from './ffmpeg-merge/segments'
import { recordUsage } from '../../services/usage'
import { normalizePositiveIds } from '../refs'
import type { StepContext } from '../context'
import type { StepResult } from '../types'
import { RunCancelledError } from '../types'
import { runCancelled } from '../cancel'
import { mediaFailure, isRetryableProviderError, extractAcceptedTaskId } from '../../services/provider-error'
import {
  classifyEndpointFingerprint,
  ENDPOINT_FP_KEY,
  makeEndpointFingerprint,
  parseEndpointFingerprint,
  stripEndpointFingerprintJson,
  type EndpointFingerprint,
} from '../../services/endpoint-fingerprint'
import { applyTaskEndpointFingerprint, endpointPolicyErrorMessage } from '../../services/task-endpoint-fingerprint'
import { pinOf } from '../../services/endpoint-pin'
import { reconcileVideoTiers, tierAdjustmentNote } from '../../services/video-tier'
import type { VideoParamAdjustment } from '../../adapters/video-capabilities'
import type { AiVideoApprovedPolicy, AiVideoPolicy, NativeAudioOptions, VideoShotSpec as ShotSpec } from './ai-video/types'

export type { AiVideoApprovedPolicy, AiVideoPolicy, NativeAudioOptions, VideoShotSpec } from './ai-video/types'

const nowMs = (): number => Date.now()
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
/** 单镜头视频任务轮询上限 */
const POLL_INTERVAL_MS = 5_000
const POLL_TIMEOUT_MS = 10 * 60_000

/**
 * ai_video：批量镜头视频生成（启用）。
 * 输入 batch.field（默认 shots）→ 分镜 JSON 资产 → 每镜头一条 gen_task（kind=video）：
 * 适配器两形态——轮询型（提交拿 task_id → query 5s/次，超时 10min）与同步型（长请求直收
 * 字节，如 Pollinations）→ 均落盘为 video 资产（purpose=shot_video，params 溯源含 {taskId, provider}）。
 *
 * 提示词由 prompt_field 指定（缺省 shot.image_prompt；支持逗号回退链 'motion_prompt,image_prompt'）；
 * 首帧图（inputs.first_frame， ）：gen_frames 产物按 params.shotId 匹配→ 供应商能力支持时转
 * data URI 驱动 i2v；能力不支持/缺图 → 降级纯文生（params.firstFrameAssetId 记快照）。
 * 场景/道具参考图（shot.location / shot.props 命中实体库）：无首帧图的镜头按 reference_image 注入
 * （首帧优先决策：有首帧则跳过，兼规避 Wan 帧/参考互斥）；params.setRefAssetIds 记快照。
 * 分镜直通字段（画布/模板写入）：first_frame_asset_id 优先于 gen_frames 索引；
 * ref_asset_ids 与场景/道具收集合并（保序去重），仍受首帧优先与 refCap 决策约束。
 * [以音定画] 接 inputs.voices（tts 逐句配音产物）时：逐镜视频时长 = 该镜台词句实测音频总长（planAudioDrivenShotDurations），
 * 优先于分镜 LLM 估长/兜底固定时长，使动效成片逐镜音画对齐；无 voices / 探测全失败 → 维持原分镜估长/兜底行为逐字不变。
 * 幂等：本 step 已 succeeded 的 task 跳过（断点续跑复用成功视频）；
 * failed 且 attempts 未超上限的 task 在本步重跑时自动补跑；
 * 未成功任务的 prompt/生成参数执行时与当前分镜/项目设置同步（修正分镜或调
 * 设置后续跑即生效），failed 且内容有变化的任务归零重排队。
 */
export async function aiVideo(ctx: StepContext): Promise<StepResult> {
  return runAiVideo(ctx)
}

export async function runAiVideo(
  ctx: StepContext,
  policy: AiVideoPolicy = {},
): Promise<StepResult> {
  const approved = policy.approved
  const batch = ctx.def.batch ?? { field: 'shots', maxConcurrent: 2, retry: 1 }
  const field = batch.field ?? 'shots'
  const concurrency = Math.max(1, batch.maxConcurrent ?? 2)
  const maxRetry = Math.max(0, batch.retry ?? 1)

  const shotIds = ctx.assetIdsOf(field)
  if (shotIds.length === 0) throw new Error(`inputs.${field} 无分镜资产`)
  const raw = await ctx.readText(shotIds[0]!)
  let obj: unknown
  try {
    obj = JSON.parse(raw)
  } catch (err) {
    throw new Error(`分镜 JSON 解析失败: ${(err as Error).message}`)
  }
  const shots: ShotSpec[] = Array.isArray(obj)
    ? (obj as ShotSpec[])
    : ((obj as { shots?: ShotSpec[] }).shots ?? [])
  if (!Array.isArray(shots) || shots.length === 0) throw new Error('分镜内容缺 shots 数组')
  const promptField = (ctx.def.params?.prompt_field as string | undefined) ?? 'image_prompt'
  // prompt 回退链：'motion_prompt,image_prompt' 形态——老分镜无 motion_prompt 时回退 image_prompt
  const promptFields = promptField.split(',').map((s) => s.trim()).filter(Boolean)
  for (const s of shots) {
    if (!pickPromptText(s as unknown as Record<string, unknown>, promptFields)) {
      throw new Error(`shot ${String(s?.id ?? '?')} 缺 ${promptField}`)
    }
  }

  const vidCfg = (ctx.settings.video ?? {}) as Record<string, unknown>
  const provider = typeof vidCfg['provider'] === 'string' ? vidCfg['provider'] : undefined
  const model = typeof vidCfg['model'] === 'string' ? vidCfg['model'] : undefined
  const fallbackDuration = typeof vidCfg['duration'] === 'number' ? vidCfg['duration'] : undefined
  const resolution = typeof vidCfg['resolution'] === 'string' ? vidCfg['resolution'] : undefined
  const aspectRatio = typeof vidCfg['aspect_ratio'] === 'string' ? vidCfg['aspect_ratio'] : undefined
  const episode = ctx.run.input ? safeGet(ctx.run.input, 'episode_number') : undefined
  // 实发端点按需解析一次（有任务要建/要跑时才解析）：任务台账记真实 provider/model（不再落 null），
  // 并把实例钉固定给后续请求；全镜已有成功产物时不需要端点，不让无配置挡住幂等复入。
  let endpointResolved = false
  let effectiveProvider = provider
  let effectiveModel = model
  let resolvedPin: EndpointPin | undefined
  let effectiveFingerprint: EndpointFingerprint | null = null
  const ensureEndpoint = async (): Promise<void> => {
    if (endpointResolved) return
    const resolved = await resolveEndpoint('video', provider, pinOf(ctx.settings.video))
    effectiveProvider = provider ?? resolved.providerKey
    effectiveModel = model ?? resolved.model
    resolvedPin = { configId: resolved.configId, configHash: resolved.configHash }
    effectiveFingerprint = makeEndpointFingerprint(resolved, {
      adapterProvider: getVideoAdapter(resolved.providerKey).provider,
      model: model ?? resolved.model ?? null,
    })
    endpointResolved = true
  }

  ctx.log(
    `批量生成视频：${shots.length} 镜头 × ${provider ?? '默认供应商'}（并发 ${concurrency}，失败重试 ${maxRetry} 次，prompt 字段 ${promptField}）`,
  )

  // [以音定画] 逐镜视频时长跟随配音实测音频时长：动效模式合成按 clip 时长累计成片，令每镜 clip 长 = 该镜台词音频和即逐镜对齐。
  // 仅当本步接了 voices 输入（mengbao gen_motion）时启用；无 voices / 探测全失败 → audioDurByShot=null，维持原时长决策链。
  let audioDurByShot: Map<string, number> | null = null
  const voiceIds = ctx.assetIdsOf('voices')
  if (voiceIds.length > 0) {
    const voiceDur = new Map<string, number>()
    try {
      const vRows = await ctx.assetsOf(voiceIds)
      for (const a of vRows) {
        const lineId = lineIdOfVoiceAsset(a)
        if (!lineId || !a.relPath) continue
        const sec = probeMediaDuration(absPathOf(a.relPath))
        if (sec && sec > 0) voiceDur.set(lineId, sec)
      }
    } catch (err) {
      ctx.log(`配音时长探测失败（以音定画回退分镜估长）：${(err as Error).message}`)
    }
    if (voiceDur.size > 0) {
      const map = planAudioDrivenShotDurations(parseShotLines(raw).shots, voiceDur)
      if (map.size > 0) {
        audioDurByShot = map
        ctx.log(`以音定画：${map.size}/${shots.length} 镜视频时长改为跟随配音实测时长`)
      }
    }
  }

  // 首帧注入：gen_frames 产物按 params.shotId 建索引；能力判定入队前 resolve 一次
  const frameIds = ctx.assetIdsOf('first_frame')
  const frameIndex = await buildFirstFrameIndex(frameIds)
  const audioOptions = approved?.audioOptions(provider, model) ?? null
  approved?.assertInputs(shots, voiceIds)
  const frameCap = approved ? getVideoAdapter(provider!).firstFrame ?? 'none' : await videoFirstFrameCapability(provider)
  // 首帧参考覆盖：用户上传 first_frame ref 优先于 gen_frames 产物；本镜“有首帧”= 分镜直传/ref/gen_frames 任一
  const shotHasFirstFrame = (s: ShotSpec): boolean => shotFirstFrameOf(s) !== null || (approved?.firstFrameAssetId(s.id) ?? null) !== null || frameIndex.has(s.id)
  if (approved?.i2v && (frameCap === 'none' || shots.some((s) => !shotHasFirstFrame(s)))) {
    throw new Error('已批准图生视频方案首帧不可用，禁止降级文生视频')
  }
  const uriCache = new Map<number, string>()
  if (frameIds.length > 0) {
    if (frameCap === 'none') {
      ctx.log('当前视频供应商不支持首帧注入，已降级纯文生')
    } else {
      const missing = shots.filter((s) => !frameIndex.has(s.id)).length
      if (missing > 0) ctx.log(`${missing} 镜无首帧图（降级纯文生）`)
    }
  }

  // 场景/道具参考图：实体索引 + 能力判定（入队前 resolve 一次；首帧优先决策在执行期）
  const sceneIndex = await loadEntityIndex(ctx.run.projectId, 'scene')
  const propIndex = await loadEntityIndex(ctx.run.projectId, 'prop')
  const refCap = approved ? getVideoAdapter(provider!).referenceImages ?? 'none' : await videoReferenceCapability(provider)
  if (refCap === 'none' && shots.some((s) => collectSetRefAssetIds(s, sceneIndex, propIndex).length > 0)) {
    ctx.log('当前视频供应商不支持参考图注入（场景/道具参考图降级跳过）')
  }

  // 既有任务（幂等续跑）：shotId → task 行
  const existing = await db
    .select()
    .from(genTasks)
    .where(and(eq(genTasks.runId, ctx.run.id), eq(genTasks.stepId, ctx.step.id)))
  const taskByShotId = new Map<string, GenTask>()
  for (const t of existing) {
    try {
      const p = JSON.parse(t.params) as { shotId?: string }
      if (p.shotId) taskByShotId.set(p.shotId, t)
    } catch {
      // 参数损坏任务：跳过（不参与队列也不视为成功）
    }
  }
  // 只有存在待建/未成功任务时才需要当前端点（全镜已成功时不让无配置挡住幂等复入）
  const needsEndpoint = shots.some((s) => {
    const t = taskByShotId.get(s.id)
    return !t || (t.status !== 'succeeded' && t.status !== 'cancelled')
  })
  if (needsEndpoint) await ensureEndpoint()

  for (const shot of shots) {
    const promptFallback = pickPromptText(shot as unknown as Record<string, unknown>, promptFields)
    const compiled = approved?.promptForShot(shot.id, promptFallback) ?? null
    const promptText = compiled?.prompt ?? promptFallback
    const approvedFrame = approved?.firstFrameAssetId(shot.id) ?? null
    const durationFallback = audioDurByShot?.get(shot.id) ?? shotDurationSec(shot) ?? fallbackDuration ?? null
    const fpNow = effectiveFingerprint as EndpointFingerprint | null
    const paramsJson = JSON.stringify({
      shotId: shot.id,
      duration: approved ? approved.requestDuration(shot.id, durationFallback) : durationFallback,
      resolution: resolution ?? null,
      aspectRatio: aspectRatio ?? null,
      episode: episode ?? null,
      firstFrameAssetId: shotFirstFrameOf(shot) ?? approvedFrame ?? frameIndex.get(shot.id) ?? null,
      setRefAssetIds: audioOptions ? [] : normalizePositiveIds([...(shot.ref_asset_ids ?? []), ...collectSetRefAssetIds(shot, sceneIndex, propIndex)]),
      ...(compiled ? { dialogueHash: compiled.dialogueHash, audioOptions } : {}),
      ...(fpNow ? { [ENDPOINT_FP_KEY]: fpNow } : {}),
    })
    const existingTask = taskByShotId.get(shot.id)
    if (!existingTask) {
      const row = await ctx.createTask({ kind: 'video', provider: effectiveProvider, model: effectiveModel, prompt: promptText, params: paramsJson })
      taskByShotId.set(shot.id, row)
    } else if (existingTask.status !== 'succeeded' && existingTask.status !== 'cancelled') {
      // 未成功任务同步最新 prompt/参数：用户修正分镜（如内容审核改词）或调整
      // 项目 video 设置后，断点续跑/重跑即生效；failed 且有变化 → 归零重排队
      // （与 resume 迁移语义一致）；succeeded 保持产物溯源不动
      const oldHasFp = parseEndpointFingerprint(existingTask.params) !== null
      const contentChanged = oldHasFp
        ? existingTask.params !== paramsJson
        : stripEndpointFingerprintJson(existingTask.params) !== stripEndpointFingerprintJson(paramsJson)
      const endpointChanged =
        fpNow !== null &&
        classifyEndpointFingerprint(existingTask.params, { provider: existingTask.provider, model: existingTask.model }, fpNow) === 'mismatch'
      const changed = existingTask.prompt !== promptText || contentChanged || endpointChanged
      if (changed) {
        approved?.rejectParamDrift()
        const requeue = existingTask.status === 'failed'
        await db
          .update(genTasks)
          .set({
            prompt: promptText,
            params: paramsJson,
            // 内容变更或端点漂移 → 旧第三方受理失效：无条件清空 task_id，令续跑/重跑重新提交（而非轮询变更前旧结果）
            taskId: null,
            ...(fpNow ? { provider: fpNow.providerKey, model: fpNow.model } : {}),
            ...(requeue ? { status: 'pending', attempts: 0, errorMsg: null } : {}),
            updatedAt: nowMs(),
          })
          .where(eq(genTasks.id, existingTask.id))
        existingTask.prompt = promptText
        existingTask.params = paramsJson
        existingTask.taskId = null
        if (requeue) {
          existingTask.status = 'pending'
          existingTask.attempts = 0
          existingTask.errorMsg = null
        }
      }
    }
  }

  // 执行队列：非 succeeded 且有重试余量；cancelled 不参与
  const queue = shots
    .map((s) => taskByShotId.get(s.id)!)
    .filter((t) => {
      if (t.status === 'succeeded' || t.status === 'cancelled') return false
      if (t.status === 'failed' && t.attempts > maxRetry) return false
      return true
    })
  const doneCount = shots.length - queue.length
  if (doneCount > 0) ctx.log(`跳过已有成功产物的 ${doneCount} 个镜头`)
  if (queue.length === 0) ctx.log('全部镜头已有成功产物，无新生成')
  if (queue.length > 0) await ensureEndpoint()

  const failures: Array<{ shotId: string; error: string }> = []
  await runPool(queue, concurrency, async (task) => {
    const fail = await runOneTask(ctx, task, { provider: effectiveProvider, model: effectiveModel, pin: resolvedPin, maxRetry, frameCap, uriCache, refCap, approved })
    if (fail) failures.push(fail)
  })

  if (failures.length > 0) {
    const sample = failures
      .slice(0, 3)
      .map((f) => `shot ${f.shotId}: ${f.error}`)
      .join('；')
    throw new Error(`视频生成失败 ${failures.length} 个镜头（可修正后断点续跑/重试任务）：${sample}`)
  }

  // 产物按 shots 顺序聚合
  const assetIds = shots
    .map((s) => taskByShotId.get(s.id)!.resultAssetId)
    .filter((id): id is number => typeof id === 'number')
  if (assetIds.length !== shots.length) {
    throw new Error(`产物与镜头数不符（${assetIds.length}/${shots.length}），请重试`)
  }
  if (audioOptions && approved) {
    if (shots.some((s) => taskByShotId.get(s.id)?.status !== 'succeeded')) throw new Error('原声视频核验未通过，已有产物保留，请返修对应镜头')
    await approved.verifyAssets(await ctx.assetsOf(assetIds), shots.map((s) => s.id))
  }
  ctx.log(`视频生成完成：${assetIds.length} 段 → ${assetIds.join(', ')}`)
  return { assetIds }
}

/**
 * gen_frames 产物→ shotId 索引（首帧匹配， ，供探针直接断言）：
 * 逐行取 params.shotId 建 Map（同 shotId 重复 → 后到覆盖）；非图 / 参数损坏行跳过（不抛）。
 */
export async function buildFirstFrameIndex(assetIds: number[]): Promise<Map<string, number>> {
  const index = new Map<string, number>()
  if (assetIds.length === 0) return index
  const rows = await db.select().from(assets).where(inArray(assets.id, assetIds))
  for (const row of rows) {
    if (row.kind !== 'image') continue
    try {
      const p = JSON.parse(row.params ?? '') as { shotId?: unknown }
      if (typeof p.shotId === 'string' && p.shotId) index.set(p.shotId, row.id)
    } catch {
      // 参数损坏行：跳过（不参与匹配也不视为失败）
    }
  }
  return index
}

/** prompt 字段回退链：取首个非空字符串并 trim；全空 → ''（校验与入队共用，供探针直接断言） */
export function pickPromptText(shot: Record<string, unknown>, fields: string[]): string {
  for (const f of fields) {
    const v = shot[f]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return ''
}

type VideoTaskParams = {
  shotId?: string
  duration?: number | null
  resolution?: string | null
  aspectRatio?: string | null
  firstFrameAssetId?: number | null
  setRefAssetIds?: unknown
}

export type VideoSourcePayload =
  | { kind: 'url'; url: string }
  | { kind: 'base64'; data: string; mime: string }

interface VideoSourceResult {
  source: VideoSourcePayload
  provider: string
  model: string | null
  thirdPartyTaskId: string | null
  /** 实发档位（供应商实际收到的时长/分辨率）与归一台账：登记面按此记账，不按请求档 */
  sentDuration: number | undefined
  sentResolution: string | undefined
  tierAdjustments: VideoParamAdjustment[]
}

/**
 * 提交/轮询并取得可下载产物。
 * 一旦供应商返回 task_id，立即同步内存 task.taskId：后续重试只能查询该任务，不能再次提交计费。
 */
async function acquireVideoSource(
  ctx: StepContext,
  task: GenTask,
  parsed: VideoTaskParams,
  cfg: {
    provider?: string
    model?: string
    /** 本步起跑时解析出的实例钉（configId+configHash）：入队到执行之间配置变化时不漂移 */
    pin?: EndpointPin
    frameCap: 'none' | 'base64' | 'as-reference'
    refCap: 'none' | 'base64'
    uriCache: Map<number, string>
    approved?: AiVideoApprovedPolicy
  },
  shotId: string,
  native: NativeAudioOptions | null,
): Promise<VideoSourceResult> {
  // 首帧注入：能力支持且有图 → data URI（单图失败跳过 + 记日志，不使任务失败）
  let ffUri: string | undefined
  if (cfg.frameCap !== 'none' && typeof parsed.firstFrameAssetId === 'number') {
    try {
      ffUri = await assetToDataUri(parsed.firstFrameAssetId, ctx.run.projectId, cfg.uriCache)
      ctx.log(`shot ${shotId} 首帧注入完成`)
    } catch (err) {
      if (cfg.approved?.firstFrameReadFailureMessage) throw new Error(cfg.approved.firstFrameReadFailureMessage)
      ctx.log(`shot ${shotId} 首帧图跳过（${(err as Error).message}）`)
    }
  }
  // 场景/道具参考图注入：首帧优先决策（frame_first 分支规避 Wan 帧/参考互斥）；单图失败跳过
  const setRefIds = Array.isArray(parsed.setRefAssetIds)
    ? parsed.setRefAssetIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : []
  const decision = planVideoRefs({ hasFirstFrame: !!ffUri, setRefIds, refCap: cfg.refCap })
  if (decision.reason === 'frame_first') ctx.log(`shot ${shotId} 首帧优先，跳过场景/道具参考图（${setRefIds.length} 张）`)
  const setRefUris: string[] = []
  for (const id of decision.inject) {
    try {
      setRefUris.push(await assetToDataUri(id, ctx.run.projectId, cfg.uriCache))
    } catch (err) {
      ctx.log(`shot ${shotId} 参考图 #${id} 跳过（${(err as Error).message}）`)
    }
  }
  if (setRefUris.length > 0) ctx.log(`shot ${shotId} 场景/道具参考图注入 ${setRefUris.length} 张`)
  const { adapter, request, endpoint } = await buildVideoRequest({
    prompt: task.prompt ?? '',
    provider: cfg.provider,
    model: cfg.model,
    duration: parsed.duration ?? undefined,
    resolution: parsed.resolution ?? undefined,
    aspectRatio: parsed.aspectRatio ?? undefined,
    firstFrameUrl: ffUri,
    pin: cfg.pin ?? pinOf(ctx.settings.video),
    ...(native ? { extra: { ...native, referenceImageUrls: [], referenceVideoUrls: [], referenceAudioUrls: [] } }
      : setRefUris.length > 0 ? { extra: { referenceImageUrls: setRefUris } } : {}),
  })
  // 档位对账：适配器构造请求体时本就按背书档静默归一，这里先算同一份实发值再下发，
  // 使供应商收到的与账上登记（资产溯源 / 用量秒数）是同一个数，并把每次改写留成台账。
  const tier = reconcileVideoTiers(adapter.provider, request.model, {
    duration: request.duration,
    resolution: request.resolution,
  })
  for (const adj of tier.adjustments) ctx.log(`shot ${shotId} 档位归一：${tierAdjustmentNote(adj)}`)
  // 本地轨不夹取（产出全凭运行时裁定）：越界只响亮上报，不改用户要的值
  if (tier.diagnostic) ctx.log(`shot ${shotId} ${tier.diagnostic}`)
  request.duration = tier.duration
  request.resolution = tier.resolution
  const fp = makeEndpointFingerprint(endpoint, { adapterProvider: adapter.provider, model: request.model ?? null })
  await applyTaskEndpointFingerprint(task, fp, {
    label: `shot ${shotId} `,
    log: (msg) => ctx.log(msg),
    ...(cfg.approved ? { rejectParamDrift: () => cfg.approved!.rejectParamDrift() } : {}),
  })
  // 续跑复用已受理第三方任务：存在 task_id → 只查询不重复提交。
  const taskWasAccepted = task.taskId !== null
  const gen = task.taskId ? { kind: 'poll' as const, taskId: task.taskId } : await adapter.generate(request)
  let source: VideoSourcePayload | null = null
  let thirdPartyTaskId: string | null = null
  if (gen.kind === 'poll') {
    thirdPartyTaskId = gen.taskId
    // 先同步内存再落库：即使后续查询/下载失败，本轮重试也必须复用该受理结果。
    task.taskId = gen.taskId
    await db
      .update(genTasks)
      .set({ taskId: gen.taskId, updatedAt: nowMs() })
      .where(eq(genTasks.id, task.id))
    ctx.log(
      taskWasAccepted
        ? `shot ${shotId} 复用已受理任务（task_id=${gen.taskId}），只查询不重新提交`
        : `shot ${shotId} 已提交第三方（task_id=${gen.taskId}），开始轮询`,
    )
    source = await pollVideoTask(ctx, task, adapter, request, gen.taskId, cfg.approved !== undefined)
  } else if (gen.kind === 'url') {
    source = { kind: 'url', url: gen.url }
  } else {
    source = { kind: 'base64', data: gen.data, mime: gen.mime }
  }
  if (!source) throw new Error('第三方返回成功但缺少视频产物（url/base64）')
  return {
    source,
    provider: adapter.provider,
    model: request.model ?? null,
    thirdPartyTaskId,
    sentDuration: tier.duration,
    sentResolution: tier.resolution,
    tierAdjustments: tier.adjustments,
  }
}

/** 单任务执行：提交第三方 → 轮询 → 下载落盘；attempts 续增，达上限后不再重试 */
async function runOneTask(
  ctx: StepContext,
  task: GenTask,
  cfg: {
    provider?: string
    model?: string
    pin?: EndpointPin
    maxRetry: number
    frameCap: 'none' | 'base64' | 'as-reference'
    refCap: 'none' | 'base64'
    uriCache: Map<number, string>
    approved?: AiVideoApprovedPolicy
  },
): Promise<{ shotId: string; error: string } | null> {
  const parsed = JSON.parse(task.params) as VideoTaskParams
  const shotId = parsed.shotId ?? '?'
  const maxAttempts = cfg.approved?.maxAttempts ?? cfg.maxRetry + 1
  cfg.approved?.assertCanSubmit(task)
  const native = cfg.approved?.audioOptions(cfg.provider, cfg.model) ?? null
  // 本轮已成功取得、但尚未落盘的产物：下载/校验失败重试时复用，不重新提交供应商。
  let acquired: VideoSourceResult | null = null
  let attempts = task.attempts
  for (;;) {
    if (await runCancelled(ctx.run.id)) {
      await db
        .update(genTasks)
        .set({ status: 'cancelled', errorMsg: 'run cancelled', updatedAt: nowMs() })
        .where(eq(genTasks.id, task.id))
      throw new RunCancelledError()
    }
    attempts += 1
    await db
      .update(genTasks)
      .set({ status: 'processing', attempts, errorMsg: null, updatedAt: nowMs() })
      .where(eq(genTasks.id, task.id))
    emitStudioEvent({ type: 'task.updated', runId: ctx.run.id, taskId: task.id, status: 'processing' })
    let localValidationError: string | null = null
    try {
      // 取得产物（提交/轮询）后缓存；后续下载或核验失败重试时直接复用，不再次调用供应商。
      const result: VideoSourceResult = acquired ?? await acquireVideoSource(ctx, task, parsed, cfg, shotId, native)
      acquired = result
      const { source } = result
      const asset = await saveGeneratedMedia({
        projectId: ctx.run.projectId,
        stepId: ctx.step.id,
        taskId: task.id,
        runId: ctx.run.id,
        kind: 'video',
        purpose: 'shot_video',
        prompt: task.prompt ?? '',
        params: {
          shotId,
          provider: result.provider,
          model: result.model,
          taskId: result.thirdPartyTaskId,
          duration: result.sentDuration ?? null,
          resolution: result.sentResolution ?? null,
          ...(result.tierAdjustments.length ? { tierAdjustments: result.tierAdjustments } : {}),
          ...(native ? { dialogueHash: cfg.approved!.dialogueHashForShot(shotId), audioOptions: native } : {}),
        },
        source,
        duration: result.sentDuration ?? undefined,
      })
      await db.update(genTasks).set({ resultAssetId: asset.id, ...(native ? {} : { status: 'succeeded', completedAt: nowMs() }), updatedAt: nowMs() }).where(eq(genTasks.id, task.id))
      task.resultAssetId = asset.id
      if (!native) {
        task.status = 'succeeded'
        emitStudioEvent({ type: 'task.updated', runId: ctx.run.id, taskId: task.id, status: 'succeeded' })
      }
      // 用量记录：视频按实发时长（秒）计——供应商按下发档计费，请求档会被静默归一；duration 缺省不记录
      const secs = typeof result.sentDuration === 'number' && result.sentDuration > 0 ? result.sentDuration : null
      if (secs)
        await recordUsage({
          projectId: ctx.run.projectId,
          runId: ctx.run.id,
          stepId: ctx.step.id,
          taskId: task.id,
          assetId: asset.id,
          kind: 'video',
          unit: 'second',
          quantity: secs,
          provider: result.provider,
          model: result.model,
          ...(cfg.approved ? { unitPrice: cfg.approved.unitPrice } : {}),
        })
      // 原视频与费用先留存，原声缺失/损坏不能用成功状态掩盖。
      if (native) {
        try { cfg.approved!.inspectDialogue(absPathOf(asset.relPath!)) }
        catch (error) {
          localValidationError = error instanceof Error ? error.message : '原声音轨核验失败'
          throw error
        }
        await db.update(genTasks).set({ status: 'succeeded', completedAt: nowMs(), updatedAt: nowMs() }).where(eq(genTasks.id, task.id))
        task.status = 'succeeded'
        emitStudioEvent({ type: 'task.updated', runId: ctx.run.id, taskId: task.id, status: 'succeeded' })
      }
      ctx.log(`shot ${shotId} 视频生成完成 → asset#${asset.id}`)
      return null
    } catch (err) {
      if (cfg.approved?.firstFrameReadFailureMessage
        && err instanceof Error
        && err.message === cfg.approved.firstFrameReadFailureMessage) {
        localValidationError = cfg.approved.firstFrameReadFailureMessage
      }
      const msg = localValidationError ?? endpointPolicyErrorMessage(err) ?? mediaFailure(err, cfg.approved !== undefined)
      const acceptedId = extractAcceptedTaskId(err) ?? (task.taskId || undefined)
      let finalMsg = msg
      if (acceptedId) {
        task.taskId = acceptedId
        try {
          await db
            .update(genTasks)
            .set({ taskId: acceptedId, updatedAt: nowMs() })
            .where(eq(genTasks.id, task.id))
        } catch (persistErr) {
          finalMsg = `${finalMsg}（已产生受理号 ${acceptedId}，落库失败请人工补录）`
          ctx.log(`shot ${shotId} 受理号 ${acceptedId} 落库失败（请人工补录）：${(persistErr as Error).message}`)
        }
      }
      const retryable = localValidationError === null && isRetryableProviderError(err)
      if (attempts >= maxAttempts || !retryable) {
        await db
          .update(genTasks)
          .set({ status: 'failed', errorMsg: finalMsg, completedAt: nowMs(), updatedAt: nowMs() })
          .where(eq(genTasks.id, task.id))
        emitStudioEvent({ type: 'task.updated', runId: ctx.run.id, taskId: task.id, status: 'failed', error: finalMsg })
        ctx.log(
          `shot ${shotId} 视频生成失败（${retryable ? `已尝试 ${attempts}/${maxAttempts} 次` : '不可重试或结果未知，不自动重投'}）：${finalMsg}`,
        )
        return { shotId, error: finalMsg }
      }
      ctx.log(`shot ${shotId} 第 ${attempts}/${maxAttempts} 次失败，1.5s 后重试：${finalMsg}`)
      await sleep(1500)
    }
  }
}

/** 轮询第三方任务至完成；支持 fetchResult（鉴权下载通道），非可重试 ProviderHttpError 立即抛出 */
async function pollVideoTask(
  ctx: StepContext,
  task: GenTask,
  adapter: VideoAdapter,
  request: VideoGenRequest,
  taskId: string,
  pinned: boolean,
): Promise<VideoSourcePayload | null> {
  const deadline = Date.now() + POLL_TIMEOUT_MS
  const endpoint = { baseUrl: request.baseUrl, apiKey: request.apiKey }
  for (;;) {
    if (await runCancelled(ctx.run.id)) {
      await db
        .update(genTasks)
        .set({ status: 'cancelled', errorMsg: 'run cancelled', updatedAt: nowMs() })
        .where(eq(genTasks.id, task.id))
      throw new RunCancelledError()
    }
    if (adapter.fetchResult) {
      let fetched: GeneratedVideo | null = null
      try {
        fetched = await adapter.fetchResult(taskId, endpoint)
      } catch (err) {
        if (!isRetryableProviderError(err)) throw err
        ctx.log(`shot 轮询查询异常（继续等待）: ${mediaFailure(err, pinned)}`)
      }
      if (fetched) {
        if (fetched.kind === 'url') return { kind: 'url', url: fetched.url }
        if (fetched.kind === 'base64') return { kind: 'base64', data: fetched.data, mime: fetched.mime }
      }
    } else {
      let res: VideoTaskQueryResult | null = null
      try {
        res = await adapter.query(taskId, endpoint)
      } catch (err) {
        if (!isRetryableProviderError(err)) throw err
        ctx.log(`shot 轮询查询异常（继续等待）: ${mediaFailure(err, pinned)}`)
      }
      if (res) {
        if (res.status === 'completed') return res.url ? { kind: 'url', url: res.url } : null
        if (res.status === 'failed') {
          const detail = [
            res.errorKind ? `errorKind=${res.errorKind}` : '',
            res.providerCode ? `providerCode=${res.providerCode}` : '',
          ].filter(Boolean).join('，')
          throw new Error(`${res.error ?? '第三方任务失败'}${detail ? `（${detail}）` : ''}`)
        }
      }
    }
    if (Date.now() > deadline) throw new Error(`视频任务轮询超时（>10 分钟，task_id=${taskId}）`)
    await sleep(POLL_INTERVAL_MS)
  }
}

/** 首帧能力判定（入队前 resolve 一次）：端点/适配器不可用 → 'none'（不阻断主线） */
async function videoFirstFrameCapability(provider?: string): Promise<'none' | 'base64' | 'as-reference'> {
  try {
    const endpoint = await resolveEndpoint('video', provider)
    return getVideoAdapter(endpoint.providerKey).firstFrame ?? 'none'
  } catch {
    return 'none'
  }
}

/** 参考图能力判定（入队前 resolve 一次）：端点/适配器不可用 → 'none' */
async function videoReferenceCapability(provider?: string): Promise<'none' | 'base64'> {
  try {
    const endpoint = await resolveEndpoint('video', provider)
    return getVideoAdapter(endpoint.providerKey).referenceImages ?? 'none'
  } catch {
    return 'none'
  }
}

/** 分镜直通首帧资产读取（正整数校验；无效 → null，回退 gen_frames 索引） */
export function shotFirstFrameOf(shot: ShotSpec): number | null {
  const v = shot.first_frame_asset_id
  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null
}

/**
 * 本镜场景/道具参考图收集（纯函数，任务 params.setRefAssetIds 快照源）：
 * 场景（location 命中行 → refAssetIds[0]，≤1）→ 道具（props 顺序首个命中行 → refAssetIds[0]，≤1）；
 * 保序去重，总量 ≤2（镜像 ai_image 场景/道具段；角色参考图不参与——视频侧由首帧承载）。
 */
export function collectSetRefAssetIds(
  shot: ShotSpec,
  sceneIndex: Map<string, CharacterRow>,
  propIndex: Map<string, CharacterRow>,
): number[] {
  const ids: number[] = []
  const loc = typeof shot.location === 'string' ? shot.location.trim() : ''
  if (loc) {
    const row = lookupEntity(sceneIndex, loc)
    const id = row ? parseNumArr(row.refAssetIds)[0] : undefined
    if (id !== undefined) ids.push(id)
  }
  for (const raw of shot.props ?? []) {
    if (typeof raw !== 'string' || !raw.trim()) continue
    const row = lookupEntity(propIndex, raw.trim())
    const id = row ? parseNumArr(row.refAssetIds)[0] : undefined
    if (id !== undefined) {
      if (!ids.includes(id)) ids.push(id)
      break
    }
  }
  return ids
}

/**
 * 视频参考图注入决策（纯函数，供探针断言；首帧优先为产品决策——规避 Wan 帧/参考互斥）：
 * - refCap 非 base64 或 setRefIds 空 → 不注入；
 * - 有首帧图 → 不注入（frame_first：首帧已承载视觉一致性）；
 * - 无首帧图 → 注入全部（ok）。
 */
export function planVideoRefs(p: {
  hasFirstFrame: boolean
  setRefIds: number[]
  refCap: 'none' | 'base64'
}): { inject: number[]; reason: 'ok' | 'frame_first' | 'no_cap' | 'none' } {
  if (p.setRefIds.length === 0) return { inject: [], reason: 'none' }
  if (p.refCap !== 'base64') return { inject: [], reason: 'no_cap' }
  if (p.hasFirstFrame) return { inject: [], reason: 'frame_first' }
  return { inject: p.setRefIds, reason: 'ok' }
}

/** 名称/别名命中（原样精确 + 小写兜底；与 ai_image lookupCharacter 同口径） */
function lookupEntity(index: Map<string, CharacterRow>, name: string): CharacterRow | null {
  return index.get(name) ?? index.get(name.toLowerCase()) ?? null
}

function parseNumArr(s: string): number[] {
  try {
    const v = JSON.parse(s) as unknown
    return Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n) && n > 0) : []
  } catch {
    return []
  }
}

/** run.input JSON 快照安全取值（episode 溯源用） */
function safeGet(inputJson: string, key: string): string | number | undefined {
  try {
    const v = (JSON.parse(inputJson) as Record<string, unknown>)[key]
    return typeof v === 'string' || typeof v === 'number' ? v : undefined
  } catch {
    return undefined
  }
}

/** 简易并发池：all 结束后统一返回（任务内部已捕获失败） */
async function runPool<T>(items: T[], concurrency: number, fn: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++
      await fn(items[idx]!)
    }
  })
  await Promise.all(workers)
}
