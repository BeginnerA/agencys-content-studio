import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { loadCharacterIndex } from '../../services/character'
import { absPathOf, ensureProjectDirs, registerAsset, relPathOf, sha256Hex } from '../../services/storage'
import { generatedAssetName } from '../../services/asset-naming'
import { labelGeneratedFile } from '../../services/compliance-label'
import { cloneEndpoint, loadCloneIndex, parseCloneRef, validCloneRef } from '../../services/tts-clone'
import { and, eq, inArray, like } from 'drizzle-orm'
import { db } from '../../db'
import { genTasks, qualityIssues, type GenTask, type VoiceClone } from '../../db/schema'
import { reevaluateGate } from '../../services/gate-eval'
import { sanitizeErrorNote } from '../../services/error-note'
import type { AudioEndpoint } from '../../services/tts'
import { resolveAudioEndpoint, resolveEmotionPayload, resolveTtsVoice, synthSpeech, parseEmotionMapOverride } from '../../services/tts'
import { catalogVoiceGender, resolveVoiceIntent, resolveVoiceIntentAcrossInstances, VoiceIntentError, type VoiceGender } from '../../services/voice-effective'
import { listDubbingInstances, type DubbingInstance } from '../../adapters/audio-select'
import { AGENT_LOOP_KIND } from '../agent-loop-kind'
import { readRunParams } from '../../services/run-params'
import { resolveFfmpeg } from '../../services/ffmpeg'
import { planVoiceEffects, runVoiceFilter, type VoiceEffects } from './voice-effects'
import { recordUsage } from '../../services/usage'
import { isRetryableProviderError } from '../../services/provider-error'
import { runCancelled } from '../cancel'
import type { StepContext } from '../context'
import type { StepResult } from '../types'
import { RunCancelledError } from '../types'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const nowMs = (): number => Date.now()

/** 台词内容指纹（续跑幂等判定用）：文本/说话人/音色·情绪提示/语速/lang 与后处理参数任一变化 → 旧音频失效重合成 */
function lineFingerprint(line: LineItem, speed?: number, lang?: string, fx?: VoiceEffects): string {
  return JSON.stringify({
    t: line.text,
    s: line.speaker ?? null,
    v: line.voiceHint ?? null,
    e: line.emotionHint ?? null,
    sp: speed ?? null,
    l: lang ?? '',
    // 后处理仅在启用时入指纹：未用该能力的 run 指纹与旧实现逐字节一致，续跑复用不被无谓失效
    ...(fx?.atempo != null ? { at: fx.atempo } : {}),
    ...(fx && fx.pauseMs > 0 ? { p: fx.pauseMs } : {}),
  })
}

function fingerprintOf(task: GenTask): string | null {
  try {
    return (JSON.parse(task.params) as { fingerprint?: string }).fingerprint ?? null
  } catch {
    return null
  }
}

interface LineItem {
  id: string
  text: string
  speaker?: string
  voiceHint?: string
  emotionHint?: string
  estMs?: number
  /** 段末句留白：该句音频尾部补静音，下游字幕与合成时间轴随之包含这段间隔 */
  pauseAfterMs?: number
}

interface VoiceResolutionRecord {
  line_id: string
  requested: string | null
  voice: string
  source: string
  catalog_gender: VoiceGender | null
  fallback: boolean
  intent_resolved: string | null
  clone_skipped: string[]
}

/**
 * tts：对白/口播配音（OpenAI 兼容 /audio/speech）。
 * 输入 lines 两种形态：
 *  - 单个 JSON 资产：{ lines: [{id?, speaker?, voice_hint?, emotion_hint?, text}], ... } 或纯数组；
 *  - 多个资产：每资产全文 = 一句台词。
 * 产物：每句 1 个 audio 资产（purpose=voice，mime audio/mpeg，可复用/可替换/可溯源），
 * 按台词顺序聚合为 asset_ids；多轨拼接对齐由下游 ffmpeg_merge 统一 concat/adelay。
 * 抗抖重试（params.retry，默认 1 → 共 2 次尝试）：短剧长链（数十句）单句瞬时网络抖动不应拖垮整步，
 * 单句失败 1.5s 退避后再试（与 ai_image 同模式）；末次仍失败即抛（measured 字幕要求句数严格一致，快速失败便于修正后 resume）。
 * 声线八级链（+ voice_map）：line.voice_hint → 角色库 voice → voice_map[lang] → params.voice → _params.audio.voice → settings.audio.voice → 实例 extra.voice → 端点型号目录默认（无核实默认即拒绝合成，不回落 alloy；见 resolveVoiceChain 注释）；
 * 情绪：emotion_hint → 按端点的情绪声明透传（实例 extra 显式声明优先，未声明按该型号协议固定字段兜底；基调词命中映射 → 枚举值；settings.audio.emotion_map 同名基调词覆盖实例 emotion_map；否则透传完整 emotion_hint 含六维细节）。
 * 任一级写 `clone:{id}` → 命中平台音色库：换 provider 端点 + 克隆绑定模型合成（溯源 voiceSource='clone'）。
 * 后处理：params.atempo 本地变速（保音高，钳 0.5–2，取 1 视为关闭）；lines[].pause_after_ms 句尾补静音（钳 0–2000ms）。
 * 二者都缺省时不跑 ffmpeg，产物与参数逐字节同旧实现；启用时写入资产 params 并计入续跑指纹。
 */
/** 步骤级收口：把本步已登记但未执行的 pending/processing 任务统一置终态并带原因，不碰 succeeded 与其他步骤/run。 */
async function settleUnfinishedStepTasks(runId: number, stepId: number, status: 'failed' | 'cancelled', reason: string): Promise<void> {
  const ts = nowMs()
  await db
    .update(genTasks)
    .set({ status, errorMsg: reason, completedAt: ts, updatedAt: ts })
    .where(and(eq(genTasks.runId, runId), eq(genTasks.stepId, stepId), inArray(genTasks.status, ['pending', 'processing'])))
}

/**
 * tts 外层收口：任何早退（意图拒绝、取消、已列入删除、其它异常）都由这一处补收本步尚未执行的逐句任务，
 * 不让建行循环的剩余 pending 变成永久孤儿；逐句循环内已落终态的行不受影响。
 */
export async function tts(ctx: StepContext): Promise<StepResult & { extra?: Record<string, unknown> }> {
  try {
    return await ttsCore(ctx)
  } catch (err) {
    const cancelled = err instanceof RunCancelledError
    const reason = cancelled ? 'run cancelled' : (err as Error).message || 'step aborted'
    try {
      await settleUnfinishedStepTasks(ctx.run.id, ctx.step.id, cancelled ? 'cancelled' : 'failed', reason)
    } catch (settleErr) {
      ctx.log(`未执行配音任务收口失败：${sanitizeErrorNote((settleErr as Error).message)}`)
    }
    throw err
  }
}

async function ttsCore(ctx: StepContext): Promise<StepResult & { extra?: Record<string, unknown> }> {
  const params = (ctx.def.params ?? {}) as Record<string, unknown>
  const audCfg = (ctx.settings.audio ?? {}) as Record<string, unknown>
  const provider = typeof audCfg['provider'] === 'string' ? audCfg['provider'] : undefined
  const speedRaw = typeof params['speed'] === 'number' ? params['speed'] : audCfg['speed']
  const speed = typeof speedRaw === 'number' ? speedRaw : undefined
  const paramVoice = typeof params['voice'] === 'string' && params['voice'] ? params['voice'] : undefined
  // 集级覆盖声线（run.input._params.audio.voice）：值本已并入三层合并后的 settings，
  // 单独前置一级仅为把来源标成 run，避免与「项目设置/模板默认」混标为 settings（生效优先级不变）
  const runVoiceRaw = readRunParams(ctx.run.input).audio?.voice
  const runVoice = typeof runVoiceRaw === 'string' && runVoiceRaw ? runVoiceRaw : undefined
  const settingsVoice = typeof audCfg['voice'] === 'string' && audCfg['voice'] ? audCfg['voice'] : undefined
  // 情绪映射的项目/集级覆盖（settings.audio.emotion_map，含模板 defaults 与 _params.audio 叠加结果）
  const projectEmotionMap = parseEmotionMapOverride(audCfg['emotion_map'])
  // voice_map：语言→音色映射（params.voice_map { "en": "voice-x" }，当前语言 = run input.lang，契约）；
  // lang 缺失/map 未配 → langVoice undefined → 该级整级跳过，原行为逐字不变。
  // lang 取数：ctx.input 是步骤 inputs 映射解析结果（模板显式接线 input.lang 时即有值），
  // 未接线时回落 run.input.lang（契约本源，实弹发现两处不一致后修正）
  const voiceMap = (params['voice_map'] && typeof params['voice_map'] === 'object' && !Array.isArray(params['voice_map']))
    ? (params['voice_map'] as Record<string, unknown>)
    : null
  let langRaw = ctx.input['lang']
  if (typeof langRaw !== 'string' || !langRaw.trim()) {
    try {
      const runInput = JSON.parse(ctx.run.input ?? '{}') as Record<string, unknown>
      if (typeof runInput['lang'] === 'string') langRaw = runInput['lang']
    } catch {
      /* run.input 非法 JSON → 视为无 lang，不影响主链 */
    }
  }
  const lang = typeof langRaw === 'string' && langRaw.trim() ? langRaw.trim().toLowerCase() : ''
  const langVoiceRaw = voiceMap && lang ? voiceMap[lang] : undefined
  const langVoice = typeof langVoiceRaw === 'string' && langVoiceRaw.trim() ? langVoiceRaw.trim() : undefined

  const ep = await resolveAudioEndpoint(provider)
  // 音色库整步载入一次（无克隆行 → 空索引，声线链行为逐字不变）；命中后按 provider 换端点（同 provider 复用缓存）
  const cloneIndex = await loadCloneIndex()
  const cloneEpCache = new Map<string, AudioEndpoint>()

  const lineIds = ctx.assetIdsOf('lines')
  if (lineIds.length === 0) throw new Error('inputs.lines 无台词资产')
  const lines = await collectLines(ctx, lineIds)
  if (lines.length === 0) throw new Error('台词内容为空（lines 数组/资产全文均无文本）')
  const charIndex = await loadCharacterIndex(ctx.run.projectId)
  // 自主 Agent 音频链启用严格声线意图：非 ASCII 描述经 voice-effective 真源解析到目录令牌或响亮拒绝，
  // 不允许静默跳过降级；每句决议与回落写日志并经工具返回透传。
  const strictVoice = ctx.run.templateKey === AGENT_LOOP_KIND
  // 严格声线意图模式：收集全部在册可配音实例，供逐句按性别意图跨实例选型（命中实例端点按缓存解析）
  const intentInstances = strictVoice ? (await listDubbingInstances()).instances : undefined
  const intentEpCache = new Map<number, AudioEndpoint>()
  const voiceResolutions: VoiceResolutionRecord[] = []
  ctx.log(
    `配音 ${lines.length} 句（逐句声线链 + 情绪解析${speed ? `, speed=${speed}` : ''}，模型取 audio 实例配置${
      cloneIndex.size > 0 ? `；音色库 ${cloneIndex.size} 个克隆音色可引用 clone:{id}` : ''
    }）`,
  )

  // 逐句纳入 gen_tasks 生命周期（与 ai_text / ai_image / ai_video 同源，修复 tts 唯一未接入的缺口）：
  //  - 取消协作：每句合成前 + 每次重试前查 runCancelled → 抛 RunCancelledError，引擎据此停后续句计费
  //  - 续跑幂等：已 succeeded 句复用既有音频资产（resultAssetId）不再二次合成；内容指纹变更 → 归零重排队
  const cloneSkipped = new Set<string>()
  const retryRaw = typeof params['retry'] === 'number' ? params['retry'] : 1
  const maxAttempts = Math.max(0, Math.floor(retryRaw)) + 1

  const existing = await db
    .select()
    .from(genTasks)
    .where(and(eq(genTasks.runId, ctx.run.id), eq(genTasks.stepId, ctx.step.id)))
  const taskByLine = new Map<string, GenTask>()
  for (const t of existing) {
    try {
      const p = JSON.parse(t.params) as { lineId?: string }
      if (p.lineId) taskByLine.set(p.lineId, t)
    } catch {
      // 参数损坏任务：跳过（不参与复用也不视为成功）
    }
  }

  // 逐句后处理决策：atempo 本地变速 / 段末留白；未启用 → filter null，合成路径与既有行为一致
  const fxByLine = new Map(lines.map((l) => [l.id, planVoiceEffects({ atempoParam: params['atempo'], pauseAfterMs: l.pauseAfterMs })]))
  // 逐句建行 / 内容变更失效（入队前统一，令复用判定与执行基于同一快照）
  const lineTasks: GenTask[] = []
  for (const line of lines) {
    const fp = lineFingerprint(line, speed, lang, fxByLine.get(line.id))
    const task = taskByLine.get(line.id)
    if (!task) {
      const row = await ctx.createTask({ kind: 'audio', provider: ep.providerKey, model: ep.model, prompt: line.text, params: JSON.stringify({ lineId: line.id, fingerprint: fp }) })
      taskByLine.set(line.id, row)
      lineTasks.push(row)
      continue
    }
    if (task.status !== 'succeeded' && task.status !== 'cancelled' && fingerprintOf(task) !== fp) {
      await db
        .update(genTasks)
        .set({
          prompt: line.text,
          params: JSON.stringify({ lineId: line.id, fingerprint: fp }),
          status: 'pending',
          attempts: 0,
          errorMsg: null,
          resultAssetId: null,
          taskId: null,
          updatedAt: nowMs(),
        })
        .where(eq(genTasks.id, task.id))
      task.status = 'pending'
      task.attempts = 0
      task.errorMsg = null
      task.resultAssetId = null
      task.taskId = null
    }
    lineTasks.push(task)
  }

  const assetIds: number[] = []
  let reused = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const task = lineTasks[i]!
    // 续跑复用：已成功句直接取回音频资产，不重复计费
    if (task.status === 'succeeded' && task.resultAssetId) {
      assetIds.push(task.resultAssetId)
      reused += 1
      continue
    }
    // 提交前取消检查
    if (await runCancelled(ctx.run.id)) {
      await db
        .update(genTasks)
        .set({ status: 'cancelled', errorMsg: 'run cancelled', completedAt: nowMs(), updatedAt: nowMs() })
        .where(eq(genTasks.id, task.id))
      throw new RunCancelledError()
    }
    const idx = String(i + 1).padStart(2, '0')
    try {
      const charVoice = line.speaker ? charIndex.get(line.speaker)?.voice ?? undefined : undefined
      const hit = resolveVoiceChain({
        lineVoice: line.voiceHint,
        charVoice,
        langVoice,
        paramVoice,
        runVoice,
        settingsVoice,
        instanceVoice: ep.voice,
        cloneIndex,
        providerKey: ep.providerKey,
        model: ep.model,
        strictVoiceIntent: strictVoice,
        intentInstances,
      })
      for (const s of hit.cloneSkipped) {
        if (cloneSkipped.has(s)) continue
        cloneSkipped.add(s)
        ctx.log(`克隆音色引用未命中（${s}）→ 跳过该级继续降级`)
      }
      // 命中克隆：换端点（provider 可不同于默认 audio 实例）+ 模型联动（克隆与合成必须同模型）+ voice 取供应商音色标识；
      // 跨实例声线意图命中：换到提供该声线的在册实例端点（按 configId 钉行解析并缓存）
      let lineEp = hit.clone ? await cloneEndpoint(hit.clone, cloneEpCache) : ep
      if (hit.intentInstance) {
        let cached = intentEpCache.get(hit.intentInstance.id)
        if (!cached) {
          cached = await resolveAudioEndpoint(hit.intentInstance.providerKey, { configId: hit.intentInstance.id })
          intentEpCache.set(hit.intentInstance.id, cached)
        }
        lineEp = cached
      }
      const voice = hit.voice
      const catalogGender = hit.clone ? null : hit.catalogGender ?? catalogVoiceGender(lineEp.providerKey, lineEp.model, voice)
      const fallback = (hit.fallback ?? (hit.source === 'instance' || hit.source === 'default')) || (strictVoice && hit.cloneSkipped.length > 0)
      if (strictVoice) {
        voiceResolutions.push({
          line_id: line.id,
          requested: line.voiceHint ?? null,
          voice,
          source: hit.source,
          catalog_gender: catalogGender,
          fallback,
          intent_resolved: hit.requestedIntent ?? null,
          clone_skipped: [...hit.cloneSkipped],
        })
        ctx.log(
          `声线决议 句 ${line.id}：请求=${line.voiceHint ?? '未指定'} → 执行令牌=${voice}（来源=${hit.source}，目录性别=${catalogGender ?? '未知'}，回落=${fallback ? '是' : '否'}${
            hit.requestedIntent ? `，意图解析「${hit.requestedIntent}」` : ''
          }${hit.cloneSkipped.length ? `，跳过克隆=${hit.cloneSkipped.join('、')}` : ''}）`,
        )
      }
      const emotionKey = parseEmotionKey(line.emotionHint ?? '')
      // 下发透传完整 emotion_hint（六维细节不再截断）；emotionKey 仅保留作审计基调词
      const emotionPayload = resolveEmotionPayload(line.emotionHint ?? '', lineEp.emotion, projectEmotionMap)
      const truthParams = JSON.stringify({ lineId: line.id, fingerprint: lineFingerprint(line, speed, lang, fxByLine.get(line.id)), voice })
      await db
        .update(genTasks)
        .set({ status: 'processing', attempts: task.attempts + 1, errorMsg: null, provider: lineEp.providerKey, model: lineEp.model, params: truthParams, updatedAt: nowMs() })
        .where(eq(genTasks.id, task.id))
      task.attempts += 1
      // 抗抖重试：瞬时网络错误（fetch failed 等）退避重试，末次失败原样抛出；每次重试前复查取消
      let data: Uint8Array
      for (let attempt = 1; ; attempt++) {
        try {
          data = await synthSpeech(line.text, lineEp, { voice, speed, emotion: emotionPayload ?? undefined })
          break
        } catch (err) {
          if (attempt >= maxAttempts || !isRetryableProviderError(err)) throw err
          if (await runCancelled(ctx.run.id)) {
            await db
              .update(genTasks)
              .set({ status: 'cancelled', errorMsg: 'run cancelled', updatedAt: nowMs() })
              .where(eq(genTasks.id, task.id))
            throw new RunCancelledError()
          }
          ctx.log(`句 ${line.id} 第 ${attempt}/${maxAttempts} 次失败，1.5s 后重试：${(err as Error).message}`)
          await sleep(1500)
        }
      }
      const fileName = `${Date.now()}-voice-${idx}-${sanitizeName(line.id)}.mp3`
      const relPath = relPathOf(ctx.run.projectId, 'voice', fileName)
      ensureProjectDirs(ctx.run.projectId)
      const abs = absPathOf(relPath)
      const fx = fxByLine.get(line.id)
      if (fx?.filter) {
        // 后处理：先落原始音频，再按滤镜重编码到目标路径（变速保音高 / 句尾补静音）
        const ffmpeg = resolveFfmpeg()
        if (!ffmpeg) throw new Error('配音后处理需要 ffmpeg：内置二进制与 PATH 均不可用')
        const rawAbs = `${abs}.raw.mp3`
        writeFileSync(rawAbs, data)
        try {
          const r = runVoiceFilter(ffmpeg, rawAbs, abs, fx.filter)
          if (!r.ok) throw new Error(`配音后处理失败（${fx.filter}）：${r.error ?? 'ffmpeg 非零退出'}`)
        } finally {
          rmSync(rawAbs, { force: true })
        }
        ctx.log(`句 ${line.id} 后处理：${fx.filter}`)
      } else {
        writeFileSync(abs, data)
      }
      // AI 生成语音恒打标（不可关；失败旁路 warn + tags，不阻断登记）
      const label = await labelGeneratedFile(abs, 'mp3')
      const labeledBuf = readFileSync(abs)
      const aigc = label.ok && label.produceId ? { produceId: label.produceId, produceAt: Date.now() } : null
      const asset = await registerAsset(ctx.run.projectId, {
        stepId: ctx.step.id,
        taskId: task.id,
        runId: ctx.run.id,
        kind: 'audio',
        purpose: 'voice',
        relPath,
        name: `${generatedAssetName({ kindLabel: '配音', fallbackId: line.id, text: line.text })}.mp3`,
        mime: 'audio/mpeg',
        ext: 'mp3',
        fileSize: labeledBuf.byteLength,
        prompt: line.text.slice(0, 4000),
        params: {
          lineId: line.id,
          speaker: line.speaker ?? null,
          voice,
          voiceSource: hit.clone ? 'clone' : hit.source,
          // 克隆溯源：命中时记音色库行 id/名称与实际命中级（voiceSource 统一 'clone'）
          clone_id: hit.clone?.id ?? null,
          clone_name: hit.clone?.name ?? null,
          clone_level: hit.clone ? hit.source : null,
          voiceHint: line.voiceHint ?? null,
          emotionHint: line.emotionHint ?? null,
          emotionKey: emotionKey || null,
          emotionSent: emotionPayload?.value ?? null,
          speed: speed ?? null,
          ...(fx?.atempo != null ? { atempo: fx.atempo } : {}),
          ...(fx && fx.pauseMs > 0 ? { pauseMs: fx.pauseMs } : {}),
          model: lineEp.model,
          provider: lineEp.providerKey,
          chars: line.text.length,
          ...(aigc ? { aigc } : {}),
        },
        tags: ['voice', ...(aigc ? ['aigc'] : ['aigc', 'compliance_failed'])],
      })
      await db
        .update(genTasks)
        .set({ status: 'succeeded', resultAssetId: asset.id, provider: lineEp.providerKey, model: lineEp.model, params: truthParams, completedAt: nowMs(), updatedAt: nowMs() })
        .where(eq(genTasks.id, task.id))
      task.status = 'succeeded'
      task.resultAssetId = asset.id
      // 用量记录：逐句按字符数计（元/千字符）
      await recordUsage({
        projectId: ctx.run.projectId,
        runId: ctx.run.id,
        stepId: ctx.step.id,
        taskId: task.id,
        assetId: asset.id,
        kind: 'tts',
        unit: 'char',
        quantity: line.text.length,
        provider: lineEp.providerKey,
        model: lineEp.model,
      })
      assetIds.push(asset.id)
      // 日志与 DB fileSize 同源（打标后字节数），避免台账与库内口径不一致
      ctx.log(`句 ${idx} (${line.id}) 配音完成 → asset#${asset.id}（${labeledBuf.byteLength} 字节）`)
    } catch (err) {
      if (err instanceof RunCancelledError) throw err
      const errMsg = (err as Error).message
      await db
        .update(genTasks)
        .set({ status: 'failed', errorMsg: errMsg, completedAt: nowMs(), updatedAt: nowMs() })
        .where(eq(genTasks.id, task.id))
      if (err instanceof VoiceIntentError) {
        ctx.log(`句 ${line.id} 声线意图拒绝（${err.code}）：${errMsg}`)
        if (strictVoice) {
          ;(err as VoiceIntentError & { voiceResolution?: Record<string, unknown> }).voiceResolution = {
            lines: voiceResolutions.map((r) => ({
              line_id: r.line_id,
              requested: r.requested,
              voice: r.voice,
              source: r.source,
              fallback: r.fallback,
            })),
            fallback: voiceResolutions.some((r) => r.fallback),
            resolved_lines: voiceResolutions.length,
            total_lines: lines.length,
            failed_line: { line_id: line.id, requested: line.voiceHint ?? null, rejection_code: err.code },
          }
        }
        throw err
      }
      // run 已列入物理删除且执行链未收口：不写质量留痕、不重算门禁，原错误向上交回（与任务登记闸同形）
      if (ctx.isReleasedForDeletion?.(ctx.run.id)) {
        ctx.log(`句 ${line.id} 配音失败：Run ${ctx.run.id} 已列入物理删除且执行链尚未收口，跳过质量告警写入`)
        throw err
      }
      const ts = nowMs()
      const issueKey = `runtime.voice_retry_exhausted:${ctx.step.id}:${line.id}`
      const evidence = JSON.stringify({
        lineId: line.id,
        stepId: ctx.step.id,
        attempts: maxAttempts,
        error: sanitizeErrorNote(errMsg),
      })
      await db
        .insert(qualityIssues)
        .values({
          runId: ctx.run.id,
          episodeIdx: 0,
          stage: 'final',
          checker: 'runtime.voice_retry_exhausted',
          dimension: 'voice',
          severity: 'warning',
          checkType: 'deterministic',
          targetType: 'line',
          targetId: line.id,
          evidence,
          suggestion: '检查配音通道、密钥或配额后重跑该步',
          // 本轮重试耗尽的测量项：runtime.* 不属于任何阶段检查器族，成功分支按本步前缀显式清掉，不作为跨重跑持久结论
          lifecycle: 'measurement',
          issueKey,
          createdAt: ts,
        })
        .onConflictDoUpdate({
          target: [qualityIssues.runId, qualityIssues.issueKey],
          set: { evidence, createdAt: ts },
        })
      try {
        await reevaluateGate(ctx.run.id, 0, 'final')
      } catch (gateErr) {
        ctx.log(`质量门禁重算失败：${sanitizeErrorNote((gateErr as Error).message)}`)
      }
      const retryNote = isRetryableProviderError(err) ? `已尝试 ${maxAttempts} 次` : '不可重试或结果未知，不自动重投'
      ctx.log(`句 ${line.id} 配音失败（${retryNote}）：${errMsg}`)
      throw err
    }
  }
  // 本步成功：清掉本步上一轮遗留的重试耗尽告警（按 run+checker+step 前缀精确删除，不碰别的 run/checker/步骤）
  const cleared = await db
    .delete(qualityIssues)
    .where(and(
      eq(qualityIssues.runId, ctx.run.id),
      eq(qualityIssues.checker, 'runtime.voice_retry_exhausted'),
      like(qualityIssues.issueKey, `runtime.voice_retry_exhausted:${ctx.step.id}:%`),
    ))
    .returning({ id: qualityIssues.id })
  if (cleared.length > 0) {
    try {
      await reevaluateGate(ctx.run.id, 0, 'final')
    } catch (gateErr) {
      ctx.log(`质量门禁重算失败：${sanitizeErrorNote((gateErr as Error).message)}`)
    }
  }
  if (reused > 0) ctx.log(`续跑复用已配音 ${reused} 句（不重复计费）`)
  ctx.log(`配音完成：${assetIds.length} 句 → ${assetIds.join(', ')}`)
  return {
    assetIds,
    ...(strictVoice
      ? {
          extra: {
            voice_resolution: {
              lines: voiceResolutions,
              fallback: voiceResolutions.some((r) => r.fallback),
            },
          },
        }
      : {}),
  }
}

/** 解析台词：单 JSON 资产（lines 数组形态）或逐资产一句文本 */
async function collectLines(ctx: StepContext, ids: number[]): Promise<LineItem[]> {
  if (ids.length === 1) {
    const raw = await ctx.readText(ids[0]!)
    let obj: unknown
    try {
      obj = JSON.parse(raw)
    } catch {
      obj = null
    }
    if (Array.isArray(obj)) return toLines(obj)
    const obj2 = obj as { lines?: unknown } | null
    if (obj2 && Array.isArray(obj2.lines)) return toLines(obj2.lines)
    // 单资产非法 JSON：按整段一句话处理
    return raw.trim() ? [{ id: 'full', text: raw.trim() }] : []
  }
  const items: LineItem[] = []
  const assets = await ctx.assetsOf(ids)
  for (const a of assets) {
    const text = await ctx.readText(a.id).catch(() => '')
    const trimmed = text.trim()
    if (trimmed) items.push({ id: sanitizeName(a.name.replace(/\.(md|txt|json)$/i, '')), text: trimmed })
  }
  return items
}

function toLines(list: unknown[]): LineItem[] {
  const out: LineItem[] = []
  for (let i = 0; i < list.length; i++) {
    const item = list[i]
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const text = typeof rec['text'] === 'string' ? rec['text'].trim() : typeof rec['content'] === 'string' ? rec['content'].trim() : ''
    if (!text) continue
    const id = typeof rec['id'] === 'string' && rec['id'] ? rec['id'] : String(i + 1)
    // v2 可选字段（存在且类型合法时取值；缺省 undefined → 旧 lines.json 向后兼容）
    const str = (k: string): string | undefined => {
      const v = rec[k]
      return typeof v === 'string' && v.trim() ? v.trim() : undefined
    }
    const estMs = typeof rec['est_ms'] === 'number' && rec['est_ms'] > 0 ? rec['est_ms'] : undefined
    const pauseAfterMs = typeof rec['pause_after_ms'] === 'number' && Number.isFinite(rec['pause_after_ms']) && rec['pause_after_ms'] > 0 ? rec['pause_after_ms'] : undefined
    out.push({ id, text, speaker: str('speaker'), voiceHint: str('voice_hint'), emotionHint: str('emotion_hint'), estMs, pauseAfterMs })
  }
  return out
}

/**
 * 声线八级链（+ voice_map 级）：line.voice_hint → 角色库 → voice_map[lang] → params.voice → _params.audio.voice → settings.audio.voice → 实例 extra.voice → 端点模型级目录默认。
 * 各级仅接受「供应商 voice 令牌」（全 ASCII，如 Cherry / FunAudioLLM/CosyVoice2-0.5B:alex）；
 * 末级兜底按端点型号解析（adapters/gateway-voice-catalog 真源）：OpenAI 官方型号族 → alloy；
 * 网关型号 → 模型级目录默认；无核实默认 → 抛可读错误拒绝合成——alloy 静默补位是「女主人设播出
 * 男声 / 非 OpenAI 音色体系收到必然 400 的令牌」事故的直接成因，不允许在末级复活。
 * [B③] 自然语言声线描述（如「成年女声、清爽亲和」）自角色库拆出后落 characters.voice_desc，不再进本链；
 * 本链「character」级只读 voice=机器音色令牌。旧行/误将 NL 写入 voice 时，isProviderVoice 作防御性合法性守卫跳过并继续降级（与拆列前逐字节一致，零音频变更）；
 * 语义短语不再靠本启发式做语义消歧（描述已分流至 voice_desc），仅留作机器字段的合法性守卫。其 NL 原文仍逐句记录于 asset.params.voiceHint 供审计。
 * cloneIndex：写 `clone:{id}` 且索引命中 → 返回供应商真实 voiceId + clone 行（调用方据此换端点/模型）；
 * 旧调用签名兼容（不传 cloneIndex 时行为逐字不变），此时 clone 令牌无法解析 → 记入 cloneSkipped 并跳过该级继续降级。
 * providerKey/model 为末级兜底的端点上下文；均不传（旧单测签名）时末级维持历史 alloy，仅供纯函数回归，生产链路必须传入。
 */
export type VoiceChainSource = 'line' | 'character' | 'voice_map' | 'params' | 'run' | 'settings' | 'instance' | 'default'

export function resolveVoiceChain(p: {
  lineVoice?: string
  charVoice?: string
  /** voice_map[当前 lang] 命中值（调用方解析；undefined → 该级跳过，旧调用逐字不变） */
  langVoice?: string
  paramVoice?: string
  /** 集级覆盖（_params.audio.voice）；缺省时该级跳过，旧调用逐字不变 */
  runVoice?: string
  settingsVoice?: string
  instanceVoice?: string
  cloneIndex?: Map<number, VoiceClone>
  /** 末级兜底的端点上下文（生产链路传实例行；缺省=旧签名，末级维持历史 alloy） */
  providerKey?: string
  model?: string
  /** 严格声线意图模式：非 ASCII 描述经 voice-effective 解析到目录令牌或响亮拒绝，不静默跳过 */
  strictVoiceIntent?: boolean
  /** 严格模式下的全部在册配音实例：有值时按性别意图跨实例选声线并返回承载实例 */
  intentInstances?: DubbingInstance[]
}): {
  voice: string
  source: VoiceChainSource
  clone: VoiceClone | null
  cloneSkipped: string[]
  requestedIntent?: string | null
  catalogGender?: VoiceGender | null
  fallback?: boolean
  intentInstance?: DubbingInstance
} {
  const cloneSkipped: string[] = []
  const levels: Array<[VoiceChainSource, string | undefined]> = [
    ['line', p.lineVoice],
    ['character', p.charVoice],
    ['voice_map', p.langVoice],
    ['params', p.paramVoice],
    ['run', p.runVoice],
    ['settings', p.settingsVoice],
    ['instance', p.instanceVoice],
  ]
  for (const [source, raw] of levels) {
    const clone = validCloneRef(raw, p.cloneIndex)
    if (clone) return { voice: clone.voiceId, source, clone, cloneSkipped, fallback: source === 'instance' }
    if (parseCloneRef(raw) !== null) {
      cloneSkipped.push(`${source}=${String(raw).trim()}`)
      continue
    }
    if (isProviderVoice(raw)) return { voice: raw!, source, clone: null, cloneSkipped, fallback: source === 'instance' }
    if (p.strictVoiceIntent && typeof raw === 'string' && raw.trim()) {
      let resolved: { voice: string; gender: VoiceGender }
      let intentInstance: DubbingInstance | undefined
      if (p.intentInstances) {
        const cross = resolveVoiceIntentAcrossInstances(raw, p.intentInstances)
        resolved = cross
        intentInstance = cross.instance
      } else {
        resolved = resolveVoiceIntent(raw, p.providerKey ?? 'openai_audio', p.model, p.instanceVoice ?? null)
      }
      return {
        voice: resolved.voice,
        source,
        clone: null,
        cloneSkipped,
        requestedIntent: raw.trim(),
        catalogGender: resolved.gender,
        fallback: source === 'instance',
        ...(intentInstance ? { intentInstance } : {}),
      }
    }
  }
  if (p.providerKey === undefined && p.model === undefined) {
    return { voice: 'alloy', source: 'default', clone: null, cloneSkipped, fallback: true }
  }
  const fb = resolveTtsVoice(p.providerKey ?? 'openai_audio', p.model, undefined)
  if (fb.voice) return { voice: fb.voice, source: 'default', clone: null, cloneSkipped, fallback: true }
  throw new Error(
    `配音被拒绝：${p.providerKey ?? 'openai_audio'}/${p.model ?? '未知型号'} 不是 OpenAI 音色体系且无已核实的目录默认音色，` +
      `拒绝静默按 alloy 下发。请为实例配置该型号的核实音色，或在台词/角色/启动参数/项目设置任一级显式指定声线。`,
  )
}

/** [B③] 机器 voice 字段合法性守卫：全 ASCII 可打印字符（voice 枚举 /「模型:音色」格式均满足；中文语义短语不满足→跳过降级，防 400）；现仅作合法性校验，不再充当语义消歧器 */
export function isProviderVoice(v?: string): boolean {
  return !!v && /^[\x20-\x7e]+$/.test(v)
}

/** 情绪基调词：emotion_hint 首个「——」前段；无分隔符取前 6 字符；空 → '' */
export function parseEmotionKey(hint: string): string {
  const idx = hint.indexOf('——')
  if (idx >= 0) return hint.slice(0, idx).trim()
  return [...hint.trim()].slice(0, 6).join('')
}

function sanitizeName(s: string): string {
  const cleaned = s.replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned || 'line'
}
