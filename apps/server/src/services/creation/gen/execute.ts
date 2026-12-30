import { readFileSync, writeFileSync } from 'node:fs'
import { eq, inArray } from 'drizzle-orm'
import { db } from '../../../db'
import { assets, characters, genTasks } from '../../../db/schema'
import type { Canvas, CanvasNode, GenTask } from '../../../db/schema'
import { buildImageRequest, getImageAdapter, resolveImageRoute } from '../../../adapters/provider'
import { buildVideoRequest } from '../../../adapters/video'
import { resolveVoiceChain } from '../../../pipeline/actions/tts'
import { createLogger } from '../../../logger'
import { assetToDataUri } from '../../asset-ref'
import { capsResolutionFailure, resolveImageCaps } from '../../image-caps'
import type { InputPlan, NodeSpec } from '../spec'
import { assertNotTruncated, chatCompleteDetailed, resolveLlmEndpoint, type ChatContentPart } from '../../llm'
import { scheduleImageCheck } from '../../image-check'
import { saveGeneratedMedia } from '../../net'
import { generatedAssetName } from '../../asset-naming'
import { reconcileVideoTiers, tierAdjustmentNote, type VideoTierReconcile } from '../../video-tier'
import { absPathOf, ensureProjectDirs, registerAsset, relPathOf, sha256Hex, writeTextAsset } from '../../storage'
import { labelGeneratedFile } from '../../compliance-label'
import { combineStyleSnippets, resolveProjectStyleSnippets } from '../../style-preset'
import { loadProjectPinned } from '../pinned'
import { assetInput, entityInput, safeRecordExecSnapshot, type ExecInputSpec } from '../../provenance'
import { parseEmotionMapOverride, resolveAudioEndpoint, resolveEmotionPayload, synthSpeech } from '../../tts'
import { cloneEndpoint, loadCloneIndex } from '../../tts-clone'
import { recordLlmUsage, recordUsage } from '../../usage'
import { appendStyleSnippet, buildEditParams } from './params'
import { canvasAudioAxis, canvasEndpointChoice, canvasLlmOptions, loadCanvasSettingsLayers } from './canvas-settings'
import type { EndpointSelector } from '../../endpoint-pin'
import { emitCanvasChanged, nowMs, pollCanvasVideoTask, taskCancelled } from './video'
import { makeEndpointFingerprint } from '../../endpoint-fingerprint'
import { guardTaskEndpointFingerprintForResume } from '../../task-endpoint-fingerprint'
import { executeComposeOnce } from './compose-execute'

const log = createLogger('creation-gen')

/** 按实体 id 取名称（保序去空；产物显示名优先用引用实体名） */
async function entityNamesOf(ids: number[]): Promise<string[]> {
  if (ids.length === 0) return []
  const rows = await db
    .select({ id: characters.id, name: characters.name })
    .from(characters)
    .where(inArray(characters.id, ids))
  const byId = new Map(rows.map((r) => [r.id, r.name]))
  return ids.map((id) => byId.get(id) ?? '').filter(Boolean)
}

/**
 * 单次执行：按调用方解算好的输入（入队快照优先）分派（audio/compose/llm 独立径；编辑/图片/视频主径）
 * → 落盘 → succeeded + 用量。
 *
 * `plan` / `spec` 由 queue.resolveExecInput 提供：快照存在即为入队那一刻的输入（执行期不再读连线），
 * 自动重试因此与首发共用同一份真实计费输入。
 */
export async function executeOnce(taskId: number, task: GenTask, node: CanvasNode, canvas: Canvas, spec: NodeSpec, plan: InputPlan): Promise<void> {
  if (plan.problems.length > 0) throw new Error(`输入未就绪：${plan.problems.join('；')}`)
  const runId = task.runId ?? null
  // audio / compose 独立执行径（不展开风格与参考图 URI）
  if (spec.genKind === 'audio') return executeAudioOnce(taskId, canvas, node, spec, plan, runId)
  if (spec.genKind === 'compose') return executeComposeOnce(taskId, canvas, node, spec, plan, runId)
  if (spec.genKind === 'llm') return executeLlmOnce(taskId, canvas, node, spec, plan, runId)
  // 端点择优走同一份设置轴（图像/编辑走 image 组、视频走 video 组）：节点自己写的供应商/型号仍是最高一级，
  // 项目设置与集级热调选的实例就是本条径真正出网的实例，与启动前的链路预检同一份合并块
  const sel: EndpointSelector = canvasEndpointChoice(await loadCanvasSettingsLayers(canvas.projectId, runId), spec) ?? {}
  const uriCache = new Map<number, string>()
  // 执行真实输入快照：记录本次实际消费的资产/实体版本 + used/skipped（零行为变更，仅旁路采集）
  const execInputs: ExecInputSpec[] = []

  const styleSnippet = spec.genKind === 'image' && spec.useStylePreset !== false ? combineStyleSnippets((await resolveProjectStyleSnippets(canvas.projectId)).map((s) => s.snippet)) : null
  let finalPrompt = (plan.promptText ?? spec.prompt).trim()
  const rawPrompt = finalPrompt
  let providerKey = ''
  let usedModel: string | null = null
  let source: { kind: 'url'; url: string } | { kind: 'base64'; data: string; mime: string } | null = null
  let width: number | undefined
  let height: number | undefined
  let thirdPartyTaskId: string | null = null
  /** 视频节点的实发档位（图片/编辑节点恒 null → 登记回落声明值） */
  let tier: VideoTierReconcile | null = null

  if (spec.edit) {
    // 编辑通道：source → baseImage；mask（inpaint/erase）；adapter.edit（能力声明制）
    const sourceUri = plan.sourceAssetId != null ? await assetToDataUri(plan.sourceAssetId, canvas.projectId, uriCache) : null
    if (!sourceUri) throw new Error('编辑节点缺少源图产物')
    if (plan.sourceAssetId != null) execInputs.push(await assetInput('source', plan.sourceAssetId, { port: 'source' }))
    let maskUri: string | undefined
    if (spec.edit.mode === 'inpaint' || spec.edit.mode === 'erase') {
      maskUri = spec.edit.maskAssetId != null ? await assetToDataUri(spec.edit.maskAssetId, canvas.projectId, uriCache) : undefined
      if (!maskUri) throw new Error('缺少蒙版资产')
      if (spec.edit.maskAssetId != null) execInputs.push(await assetInput('mask', spec.edit.maskAssetId))
    }
    const endpoint = (await resolveImageRoute(sel.provider, sel.model, sel.pin)).endpoint
    const adapter = getImageAdapter(endpoint.providerKey)
    if (!adapter.edit) throw new Error(`供应商「${endpoint.providerKey}」未实现图像编辑能力`)
    const editParams = buildEditParams(spec, { baseImage: sourceUri, mask: maskUri })
    // prompt 端口覆盖（text 节点内容优先于 spec.prompt；与图片/视频径一致）
    if (plan.promptText != null) editParams.prompt = plan.promptText
    const prompt = styleSnippet ? appendStyleSnippet(editParams.prompt ?? '', styleSnippet) : editParams.prompt
    const editReq = {
      ...editParams,
      prompt,
      model: sel.model, // 缺省 → 适配器内置编辑模型（端点默认生成模型不适用于编辑）
      baseUrl: endpoint.baseUrl,
      apiKey: endpoint.apiKey,
      extra: endpoint.extra,
    }
    const editFp = makeEndpointFingerprint(endpoint, {
      adapterProvider: adapter.provider,
      model: editReq.model ?? endpoint.model ?? null,
    })
    await guardTaskEndpointFingerprintForResume(task, editFp)
    if (task.taskId) log.info(`canvas task ${taskId} 复用已受理图像编辑任务（task_id=${task.taskId}），只查询不重新提交`)
    const img = task.taskId
      ? await adapter.edit({ ...editReq, resumeTaskId: task.taskId })
      : await adapter.edit({
          ...editReq,
          onAccepted: async (id) => {
            task.taskId = id
            await db.update(genTasks).set({ taskId: id, updatedAt: nowMs() }).where(eq(genTasks.id, taskId))
          },
        })
    providerKey = adapter.provider
    usedModel = sel.model ?? null
    source = img.kind === 'url' ? { kind: 'url', url: img.url } : { kind: 'base64', data: img.data, mime: img.mime }
    width = img.width
    height = img.height
  } else if (spec.genKind === 'image') {
    finalPrompt = styleSnippet ? appendStyleSnippet(finalPrompt, styleSnippet) : finalPrompt
    // 参考图能力闸（画布路径原先无门）：能力 = 传输层上限 × 型号级目录事实。
    // 已证伪/无通道 → 提交前显式失败（参考图连线是用户显式输入，静默丢弃不可接受）；未核实（unknown）按通道尝试。
    const caps = await resolveImageCaps(sel.provider, sel.model, sel.pin)
    if (caps.routingError) throw new Error(caps.routingError)
    const refIds = plan.referenceAssetIds.slice(0, caps.maxRefs)
    if (plan.referenceAssetIds.length > 0 && !caps.supportsRefs) {
      // 配置缺失（端点/适配器解析失败）与「型号确实不收图」是两种成因，交给失败留痕原文区分
      const failure = capsResolutionFailure(caps)
      throw new Error(failure ?? `当前图像型号「${caps.model ?? sel.model ?? '未配置'}」不接收参考图：请改用支持参考图的型号，或移除参考图连线`)
    }
    const refUris: string[] = []
    let ordinal = 0
    for (const id of refIds) {
      try {
        refUris.push(await assetToDataUri(id, canvas.projectId, uriCache))
        execInputs.push(await assetInput('reference', id, { port: 'reference', ordinal: ordinal++ }))
      } catch (err) {
        log.warn(`参考图 asset#${id} 跳过（${(err as Error).message}）`)
        execInputs.push(await assetInput('reference', id, { used: false, skipReason: (err as Error).message, port: 'reference', ordinal: ordinal++ }))
      }
    }
    const { adapter, request, endpoint } = await buildImageRequest({
      prompt: finalPrompt,
      provider: sel.provider,
      model: sel.model,
      pin: sel.pin,
      size: spec.size,
      referenceImages: refUris.length > 0 ? refUris : undefined,
    })
    const fp = makeEndpointFingerprint(endpoint, { adapterProvider: adapter.provider, model: request.model ?? null })
    await guardTaskEndpointFingerprintForResume(task, fp)
    if (task.taskId) log.info(`canvas task ${taskId} 复用已受理图像任务（task_id=${task.taskId}），只查询不重新提交`)
    const img = task.taskId
      ? await adapter.generate({ ...request, resumeTaskId: task.taskId })
      : await adapter.generate({
          ...request,
          onAccepted: async (id) => {
            task.taskId = id
            await db.update(genTasks).set({ taskId: id, updatedAt: nowMs() }).where(eq(genTasks.id, taskId))
          },
        })
    providerKey = adapter.provider
    usedModel = request.model ?? null
    source = img.kind === 'url' ? { kind: 'url', url: img.url } : { kind: 'base64', data: img.data, mime: img.mime }
    width = img.width
    height = img.height
  } else {
    // 视频通道：首帧优先（规避帧/参考互斥，镜像 ai_video planVideoRefs 语义）
    const refUris: string[] = []
    let ordinal = 0
    for (const id of plan.referenceAssetIds) {
      try {
        refUris.push(await assetToDataUri(id, canvas.projectId, uriCache))
        execInputs.push(await assetInput('reference', id, { port: 'reference', ordinal: ordinal++ }))
      } catch (err) {
        log.warn(`参考图 asset#${id} 跳过（${(err as Error).message}）`)
        execInputs.push(await assetInput('reference', id, { used: false, skipReason: (err as Error).message, port: 'reference', ordinal: ordinal++ }))
      }
    }
    let firstFrameUri: string | undefined
    if (plan.firstFrameAssetId != null) {
      try {
        firstFrameUri = await assetToDataUri(plan.firstFrameAssetId, canvas.projectId, uriCache)
        execInputs.push(await assetInput('first_frame', plan.firstFrameAssetId, { port: 'first_frame' }))
      } catch (err) {
        log.warn(`首帧 asset#${plan.firstFrameAssetId} 跳过（${(err as Error).message}）`)
        execInputs.push(await assetInput('first_frame', plan.firstFrameAssetId, { used: false, skipReason: (err as Error).message, port: 'first_frame' }))
      }
    }
    let lastFrameUri: string | undefined
    if (plan.lastFrameAssetId != null) {
      try {
        lastFrameUri = await assetToDataUri(plan.lastFrameAssetId, canvas.projectId, uriCache)
        execInputs.push(await assetInput('last_frame', plan.lastFrameAssetId, { port: 'last_frame' }))
      } catch (err) {
        log.warn(`尾帧 asset#${plan.lastFrameAssetId} 跳过（${(err as Error).message}）`)
        execInputs.push(await assetInput('last_frame', plan.lastFrameAssetId, { used: false, skipReason: (err as Error).message, port: 'last_frame' }))
      }
    }
    const pinned = await loadProjectPinned(canvas.projectId)
    const { adapter, request, endpoint } = await buildVideoRequest({
      prompt: finalPrompt,
      provider: sel.provider,
      model: sel.model,
      duration: spec.duration,
      resolution: spec.resolution,
      aspectRatio: spec.aspectRatio ?? pinned.aspectRatio ?? undefined,
      firstFrameUrl: firstFrameUri,
      lastFrameUrl: lastFrameUri,
      pin: sel.pin,
      ...(!firstFrameUri && refUris.length > 0 ? { extra: { referenceImageUrls: refUris } } : {}),
    })
    // 档位对账（与流水线 ai_video 同源一套规则）：适配器构造请求体本就会按背书/族级档位静默归一，
    // 先算出实发值再下发，资产溯源与用量秒数记的就是供应商真正收到的那一档。
    tier = reconcileVideoTiers(adapter.provider, request.model, { duration: request.duration, resolution: request.resolution })
    for (const adj of tier.adjustments) log.info(`canvas task ${taskId} 视频档位归一：${tierAdjustmentNote(adj)}`)
    if (tier.diagnostic) log.warn(`canvas task ${taskId} ${tier.diagnostic}`)
    request.duration = tier.duration
    request.resolution = tier.resolution
    const fp = makeEndpointFingerprint(endpoint, { adapterProvider: adapter.provider, model: request.model ?? null })
    await guardTaskEndpointFingerprintForResume(task, fp)
    const gen = task.taskId ? { kind: 'poll' as const, taskId: task.taskId } : await adapter.generate(request)
    if (gen.kind === 'poll') {
      thirdPartyTaskId = gen.taskId
      if (task.taskId) {
        log.info(`canvas task ${taskId} 复用已受理视频任务（task_id=${gen.taskId}），只查询不重新提交`)
      } else {
        task.taskId = gen.taskId
        await db.update(genTasks).set({ taskId: gen.taskId, updatedAt: nowMs() }).where(eq(genTasks.id, taskId))
        log.info(`canvas task ${taskId} 已提交第三方（task_id=${gen.taskId}），开始轮询`)
      }
      source = await pollCanvasVideoTask(taskId, adapter, request, gen.taskId)
    } else if (gen.kind === 'url') {
      source = { kind: 'url', url: gen.url }
    } else {
      source = { kind: 'base64', data: gen.data, mime: gen.mime }
    }
    providerKey = adapter.provider
    usedModel = request.model ?? null
    if (!source) throw new Error('第三方返回成功但缺少视频产物（url/base64）')
  }

  // 取消竞态：图片生成不可中断——生成完成后若已取消 → 弃存（视频轮询已在过程中中止）
  if (await taskCancelled(taskId)) return
  if (!source) throw new Error('生成结果为空')

  // 实发时长：视频轨按下发档登记（供应商会静默归一），图片/编辑轨回落声明值
  const billedDuration = tier?.duration ?? spec.duration ?? null
  const kindLabel = spec.edit ? '编辑图' : spec.genKind === 'video' ? '视频' : '图片'
  const assetName = generatedAssetName({
    kindLabel,
    fallbackId: node.id,
    title: node.title,
    entityNames: await entityNamesOf(plan.entitySources),
    text: rawPrompt,
  })
  const asset = await saveGeneratedMedia({
    projectId: canvas.projectId,
    taskId,
    runId,
    kind: spec.genKind,
    purpose: spec.genKind === 'video' ? 'creation_video' : 'creation',
    name: assetName,
    prompt: finalPrompt || spec.prompt,
    params: {
      canvasId: canvas.id,
      nodeId: node.id,
      provider: providerKey,
      model: usedModel,
      taskId: thirdPartyTaskId,
      size: spec.size ?? null,
      duration: billedDuration,
      ...(tier && tier.adjustments.length ? { tierAdjustments: tier.adjustments } : {}),
      edit: spec.edit ? { mode: spec.edit.mode, maskAssetId: spec.edit.maskAssetId ?? null } : null,
    },
    source,
    width,
    height,
    duration: billedDuration ?? undefined,
  })
  scheduleImageCheck(asset)
  await db.update(genTasks).set({ status: 'succeeded', resultAssetId: asset.id, completedAt: nowMs(), updatedAt: nowMs() }).where(eq(genTasks.id, taskId))
  emitCanvasChanged(canvas, node.id)

  // 用量记录（画布任务无 run；taskId 关联）
  if (spec.genKind === 'image') {
    await recordUsage({
      projectId: canvas.projectId,
      runId,
      taskId,
      assetId: asset.id,
      kind: 'image',
      unit: 'image',
      quantity: 1,
      provider: providerKey,
      model: usedModel,
    })
  } else if (typeof billedDuration === 'number' && billedDuration > 0) {
    await recordUsage({
      projectId: canvas.projectId,
      runId,
      taskId,
      assetId: asset.id,
      kind: 'video',
      unit: 'second',
      quantity: billedDuration,
      provider: providerKey,
      model: usedModel,
    })
  }
  // 补齐 prompt/实体来源，冻结本次执行真实输入快照（旁路，失败不影响生成）
  if (plan.promptSource?.assetId != null) execInputs.push(await assetInput('text', plan.promptSource.assetId, { port: 'prompt' }))
  for (const eid of plan.entitySources) execInputs.push(await entityInput('reference', eid))
  await safeRecordExecSnapshot({
    projectId: canvas.projectId,
    execKind: 'canvas_task',
    runId,
    taskId,
    model: usedModel ?? sel.model ?? null,
    inputs: execInputs,
  })
  log.info(`canvas node #${node.id} 生成完成 → asset#${asset.id}`)
}

// ---------- audio / llm 执行径 ----------

/** 音频执行径：声线链（节点 spec → 集级热调 → 项目设置 → 实例 → 端点模型级目录默认）→ synthSpeech → 落盘 → succeeded + 用量(tts/char)
 * 任一级写 clone:{id} 且音色库命中 → 换 provider 端点 + 克隆绑定模型（无效引用降级同声线链口径） */
async function executeAudioOnce(taskId: number, canvas: Canvas, node: CanvasNode, spec: NodeSpec, plan: InputPlan, runId: number | null): Promise<void> {
  const text = (plan.promptText ?? spec.prompt).trim()
  if (!text) throw new Error('音频文本为空（请在 prompt 填写内容或连线提示词节点）')
  // 声线、语速、情绪映射与供应商择优读同一份层序（每条径各读一次，热调改完下一节点即生效）；
  // 节点自己写的声线/供应商仍是最高一级，不进轴
  const layers = await loadCanvasSettingsLayers(canvas.projectId, runId)
  // 配音只用轴上的供应商位：命中实例自带型号，而带实例钉直调会跳过配音能力择优（resolveAudioEndpoint 内部）
  const endpoint = await resolveAudioEndpoint(canvasEndpointChoice(layers, spec)?.provider)
  const axis = canvasAudioAxis(layers)
  const axisVoice = axis.voice
  const projectEmotionMap = parseEmotionMapOverride(axis.emotionMap)
  const speed = spec.speed ?? axis.speed
  const {
    voice,
    source: voiceSource,
    clone,
    cloneSkipped,
  } = resolveVoiceChain({
    paramVoice: spec.voice,
    // 命中层原样递进去：热调值标 run、项目设置值标 settings，混标会让资产回执里的来源说谎
    runVoice: axisVoice?.layer === 'run' ? axisVoice.value : undefined,
    settingsVoice: axisVoice?.layer === 'settings' ? axisVoice.value : undefined,
    instanceVoice: endpoint.voice,
    cloneIndex: await loadCloneIndex(),
    providerKey: endpoint.providerKey,
    model: endpoint.model,
  })
  if (cloneSkipped.length > 0) log.warn(`canvas node #${node.id} 克隆音色引用未命中（${cloneSkipped.join('、')}）→ 跳过该级继续降级`)
  const ep = clone ? await cloneEndpoint(clone) : endpoint
  log.info(`canvas node #${node.id} 音频合成：${ep.providerKey}/${ep.model} voice=${voice}（${clone ? `clone:${clone.id} ${clone.name}` : voiceSource}）${text.length} 字`)
  const emotionPayload = resolveEmotionPayload(spec.emotion ?? '', ep.emotion, projectEmotionMap)
  const data = await synthSpeech(text, ep, { voice, speed, emotion: emotionPayload ?? undefined })
  if (await taskCancelled(taskId)) return // 生成不可中断——完成后若已取消 → 弃存

  const fileName = `${Date.now()}-voice-node${node.id}.mp3`
  const relPath = relPathOf(canvas.projectId, 'creation_audio', fileName)
  ensureProjectDirs(canvas.projectId)
  writeFileSync(absPathOf(relPath), data)
  // AI 生成语音恒打标（不可关；失败旁路 warn + tags，不阻断登记）
  const abs = absPathOf(relPath)
  const label = await labelGeneratedFile(abs, 'mp3')
  const labeledBuf = readFileSync(abs)
  const aigc = label.ok && label.produceId ? { produceId: label.produceId, produceAt: Date.now() } : null
  const assetName = generatedAssetName({
    kindLabel: '配音',
    fallbackId: node.id,
    title: node.title,
    entityNames: await entityNamesOf(plan.entitySources),
    text,
  })
  const asset = await registerAsset(canvas.projectId, {
    taskId,
    runId,
    kind: 'audio',
    purpose: 'creation_audio',
    relPath,
    name: `${assetName}.mp3`,
    mime: 'audio/mpeg',
    ext: 'mp3',
    fileSize: labeledBuf.byteLength,
    prompt: text.slice(0, 4000),
    params: {
      canvasId: canvas.id,
      nodeId: node.id,
      provider: ep.providerKey,
      model: ep.model,
      voice,
      voiceSource: clone ? 'clone' : voiceSource,
      emotionHint: spec.emotion ?? null,
      emotionSent: emotionPayload?.value ?? null,
      clone_id: clone?.id ?? null,
      clone_name: clone?.name ?? null,
      speed: speed ?? null,
      chars: text.length,
      ...(aigc ? { aigc } : {}),
    },
    tags: ['voice', ...(aigc ? ['aigc'] : ['aigc', 'compliance_failed'])],
  })
  await db.update(genTasks).set({ status: 'succeeded', resultAssetId: asset.id, completedAt: nowMs(), updatedAt: nowMs() }).where(eq(genTasks.id, taskId))
  emitCanvasChanged(canvas, node.id)
  // audio 执行真实输入快照：prompt 端口来源文本资产（版本指针）
  if (plan.promptSource?.assetId != null) {
    await safeRecordExecSnapshot({
      projectId: canvas.projectId,
      execKind: 'canvas_task',
      runId,
      taskId,
      model: ep.model,
      inputs: [await assetInput('text', plan.promptSource.assetId, { port: 'prompt' })],
    })
  }
  await recordUsage({
    projectId: canvas.projectId,
    runId,
    taskId,
    assetId: asset.id,
    kind: 'tts',
    unit: 'char',
    quantity: text.length,
    provider: ep.providerKey,
    model: ep.model,
  })
  log.info(`canvas node #${node.id} 音频完成 → asset#${asset.id}`)
}

/**
 * LLM 文本执行径：指令（prompt 端口文本 > spec.prompt）+ 文本素材（text 端口 ≤4 段拼接）+
 * 参考图（≤4 多模态 ChatContentPart，镜像 style-preset 先例）→ chatCompleteDetailed →
 * writeTextAsset(purpose='creation_llm') → succeeded + recordLlmUsage（tokens_in/out）。
 */
async function executeLlmOnce(taskId: number, canvas: Canvas, node: CanvasNode, spec: NodeSpec, plan: InputPlan, runId: number | null): Promise<void> {
  const instruction = (plan.promptText ?? spec.prompt).trim()
  if (!instruction) throw new Error('LLM 指令为空（请在 prompt 填写指令或连线文本节点）')
  const uriCache = new Map<number, string>()
  const imageParts: ChatContentPart[] = []
  // llm 执行真实输入快照（参考图 used/skipped + 文本素材版本指针）
  const execInputs: ExecInputSpec[] = []
  for (const id of plan.referenceAssetIds) {
    try {
      imageParts.push({ type: 'image_url', image_url: { url: await assetToDataUri(id, canvas.projectId, uriCache) } })
      execInputs.push(await assetInput('reference', id, { port: 'reference' }))
    } catch (err) {
      log.warn(`LLM 参考图 asset#${id} 跳过（${(err as Error).message}）`)
      execInputs.push(await assetInput('reference', id, { used: false, skipReason: (err as Error).message, port: 'reference' }))
    }
  }
  for (const src of plan.textSources) {
    if (src.assetId != null) execInputs.push(await assetInput('text', src.assetId, { port: 'text' }))
  }
  let body = instruction
  if (plan.textInputs.length > 0) {
    const sections = plan.textInputs.map((t, i) => `--- 素材 ${i + 1} ---\n${t}`).join('\n\n')
    body = `${sections}\n\n---\n\n指令：${instruction}`
  }
  const endpoint = await resolveLlmEndpoint()
  // 温度/输出预算与流水线同一份层序：项目设置与集级热调都算数，节点自己写的值仍是最高一级
  const llm = canvasLlmOptions(await loadCanvasSettingsLayers(canvas.projectId, runId), spec)
  log.info(`canvas node #${node.id} LLM 开始：${endpoint.providerKey}/${endpoint.model}（素材 ${plan.textInputs.length} 段，参考图 ${imageParts.length} 张）`)
  const maxTokens = llm.maxTokens
  const res = await chatCompleteDetailed(
    [
      {
        role: 'system',
        content: '你是创作画布的文本处理引擎。按用户指令处理提供的资料（文本素材与图片）：结合资料内容完成任务；' + '只输出任务要求的结果本体，不输出任何解释性前言或后记。',
      },
      { role: 'user', content: imageParts.length > 0 ? [{ type: 'text', text: body }, ...imageParts] : body },
    ],
    endpoint,
    // 温度取层序生效值；输出预算在节点/项目/热调都没填时落到 LLM 出口的安全兜底档——
    // 推理模型 reasoning_content 独占 18-19K token，低档会正文为空
    { temperature: llm.temperature, maxTokens, timeoutMs: 600_000 },
  )
  if (await taskCancelled(taskId)) return // 生成不可中断——完成后若已取消 → 弃存
  assertNotTruncated(res, maxTokens, `画布 LLM 节点 #${node.id}`)
  const text = res.content.trim()
  if (!text) throw new Error('LLM 返回为空')
  const assetName = generatedAssetName({ kindLabel: '文本', fallbackId: node.id, title: node.title, text: instruction })
  const asset = await writeTextAsset(canvas.projectId, {
    name: `${assetName}.md`,
    content: text,
    purpose: 'creation_llm',
    taskId,
    runId,
    prompt: instruction.slice(0, 4000),
    params: {
      canvasId: canvas.id,
      nodeId: node.id,
      provider: res.provider,
      model: res.model,
      temperature: llm.temperature,
      maxTokens: llm.maxTokens,
      materials: plan.textInputs.length,
      images: imageParts.length,
      chars: text.length,
    },
    tags: ['llm'],
  })
  await db.update(genTasks).set({ status: 'succeeded', resultAssetId: asset.id, completedAt: nowMs(), updatedAt: nowMs() }).where(eq(genTasks.id, taskId))
  emitCanvasChanged(canvas, node.id)
  await recordLlmUsage({ projectId: canvas.projectId, runId, provider: res.provider, model: res.model, usage: res.usage })
  await safeRecordExecSnapshot({
    projectId: canvas.projectId,
    execKind: 'canvas_task',
    runId,
    taskId,
    model: res.model,
    inputs: execInputs,
  })
  log.info(`canvas node #${node.id} LLM 完成 → asset#${asset.id}（${text.length} 字符）`)
}
