import { and, eq } from 'drizzle-orm'
import { db } from '../../db'
import { genTasks, type CharacterRow, type GenTask } from '../../db/schema'
import { buildImageRequest, getImageAdapter, resolveImageRoute } from '../../adapters/provider'
import {
  classifyEndpointFingerprint,
  ENDPOINT_FP_KEY,
  makeEndpointFingerprint,
  type EndpointFingerprint,
} from '../../services/endpoint-fingerprint'
import { applyTaskEndpointFingerprint, endpointPolicyErrorMessage } from '../../services/task-endpoint-fingerprint'
import { assetToDataUri } from '../../services/asset-ref'
import { loadEntityIndex } from '../../services/character'
import { combineStyleSnippets, resolveProjectStyleSnippets } from '../../services/style-preset'
import { saveGeneratedMedia } from '../../services/net'
import { scheduleImageCheck } from '../../services/image-check'
import { emitStudioEvent } from '../../services/events'
import { shotDurationSec, reviewNoteOf } from '../../services/shot/helpers'
import { recordUsage } from '../../services/usage'
import { assetInput, entityInput, safeRecordExecSnapshot, type ExecInputSpec } from '../../services/provenance'
import type { StepContext } from '../context'
import { RunCancelledError, StepError, type StepResult } from '../types'
import { runCancelled } from '../cancel'
import { mediaFailure, isRetryableProviderError, extractAcceptedTaskId } from '../../services/provider-error'
import { pinOf } from '../../services/endpoint-pin'
import { buildIdentityRefMap, pickExistingRefs } from './reference-reuse'
import { collectRefAssetIds, collectRefSelection, mergeRefIds, MAX_REFS_PER_SHOT, type SelectedRef } from '../../services/ref-selection'
import { loadRefIndex } from '../../services/entity-references'
import { resolveImageCaps, capsResolutionFailure, promptLanguageIssue } from '../../services/image-caps'
import {
  injectCharacterAnchors,
  injectSetAnchors,
  injectStateAnchors,
  injectStyleAnchor,
  matchedEntityIds,
} from './ai-image/anchors'
import type { AiImageApprovedPolicy, AiImagePolicy, ShotSpec } from './ai-image/types'

export {
  injectCharacterAnchors,
  injectStateAnchors,
  injectSetAnchors,
  injectStyleAnchor,
} from './ai-image/anchors'
export type { AiImageApprovedPolicy, AiImagePolicy, ShotSpec } from './ai-image/types'

const nowMs = (): number => Date.now()
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 身份参考图前置约束（英文）：放在提示词最前，让模型优先锁定参考图里的五官与发型。
 * 必须用英文——该约束会拼进英文首帧提示词，若混入中文，只认英文的型号（如 FLUX）会连同整段提示词一起跑偏。
 */
const IDENTITY_LOCK_PREFIX =
  'Strictly keep the face, hairstyle, face shape and all recognizable features of the person in the reference image identical; only change the viewpoint and pose. '

/**
 * ai_image：批量镜头出图。
 * 输入 batch.field（默认 shots）→ 分镜 JSON 资产 → 每镜头一条 gen_task；
 * 逐镜锚定注入（注入全文进 prompt 快照）：角色（shot.characters）→ 状态（ 角色 states 命中）→ 场景/道具（shot.location/props）→ 风格（项目绑定预设）；
 * 参考图（角色定妆照 + 场景/道具参考图）在供应商能力支持时转 data URI 注入（params.refUsed 记计划注入数）；
 * 并发上限 batch.max_concurrent（默认 2），失败按 batch.retry 重试。
 * 幂等：本 step 已 succeeded 的 task 跳过（断点续跑复用成功图）；
 * failed 且 attempts 未超上限的 task 在本步重跑时自动补跑；
 * 未成功任务的 prompt/参数执行时与当前分镜同步（修正分镜后续跑即生效），
 * failed 且有变化的任务归零重排队。
 */
export async function aiImage(ctx: StepContext): Promise<StepResult> {
  return runAiImage(ctx)
}

export async function runAiImage(
  ctx: StepContext,
  policy: AiImagePolicy = {},
): Promise<StepResult> {
  const batch = ctx.def.batch ?? { field: 'shots', maxConcurrent: 2, retry: 1 }
  const field = batch.field ?? 'shots'
  const concurrency = Math.max(1, batch.maxConcurrent ?? 2)
  const maxRetry = Math.max(0, batch.retry ?? 1)

  const sbIds = ctx.assetIdsOf(field)
  if (sbIds.length === 0) throw new Error(`inputs.${field} 无分镜资产`)
  const raw = await ctx.readText(sbIds[0]!)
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
  for (const s of shots) {
    if (typeof s?.image_prompt !== 'string' || !s.image_prompt.trim()) {
      throw new Error(`shot ${String(s?.id ?? '?')} 缺 image_prompt`)
    }
  }
  // 锚定注入（快照即一致性硬证据）：角色→ 场景/道具→ 风格，逐段叠加
  const review = reviewNoteOf(ctx.input, policy.approved !== undefined, ctx.log)
  const dialogue = policy.approved?.dialogue ?? false
  policy.approved?.assertShots(shots)
  // 对白只消费批准角色与参考，不从同名项目实体补入未批准外貌。
  const charIndex = dialogue ? new Map<string, CharacterRow>() : await loadEntityIndex(ctx.run.projectId, 'character')
  const sceneIndex = dialogue ? new Map<string, CharacterRow>() : await loadEntityIndex(ctx.run.projectId, 'scene')
  const propIndex = dialogue ? new Map<string, CharacterRow>() : await loadEntityIndex(ctx.run.projectId, 'prop')
  const indexes = { characters: charIndex, scenes: sceneIndex, props: propIndex }
  // 分层参考登记索引：三索引命中实体并集一次性载入其 enabled 分层行（dialogue 分支三索引为空 → 自然得空索引，选择策略自动回落隐式基准）
  const refEntityIds = [...new Set([...charIndex.values(), ...sceneIndex.values(), ...propIndex.values()].map((r) => r.id))]
  const refIndex = await loadRefIndex(refEntityIds)
  const { shots: charShots, injected, missing } = injectCharacterAnchors(shots, charIndex)
  ctx.log(`角色锚定注入 ${injected} 镜${missing.length > 0 ? `（未命中角色：${missing.join('、')}）` : ''}`)
  // 角色状态锚定：逐镜命中角色 states（场次/集/文本三级）→ 追加状态短语；无 states / 无命中 → 零注入
  const episode = ctx.run.input ? inputEpisode(ctx.run.input) : undefined
  const stateRes = injectStateAnchors(charShots, charIndex, episode)
  if (stateRes.injected > 0) {
    const brief = stateRes.details.length > 6 ? ` / …共 ${stateRes.details.length} 条` : ''
    ctx.log(`状态锚定注入 ${stateRes.injected} 镜：${stateRes.details.slice(0, 6).join(' / ')}${brief}`)
  }
  // 状态命中的判据语料与状态锚定同源：选择层消费「状态锚定自己读过的那份文本」（角色锚定之后、状态锚定之前），
  // 而不是注入完的成品提示词。否则同一状态有两套判据（锚定按注入前文本命中、选择按注入后文本命中），
  // 且锚定写进去的状态短语会自我触发第二次命中——快照里的状态语义与提示词里的状态锚定就会错位。
  const preStatePrompt = new Map(charShots.map((s) => [s.id, s.image_prompt]))
  const selectionView = (shot: ShotSpec): ShotSpec => {
    const raw = preStatePrompt.get(shot.id)
    return raw === undefined || raw === shot.image_prompt ? shot : { ...shot, image_prompt: raw }
  }

  const { shots: setShots, sceneInjected, propInjected, missing: setMissing } = injectSetAnchors(stateRes.shots, sceneIndex, propIndex)
  ctx.log(`场景锚定 ${sceneInjected} 镜 / 道具锚定 ${propInjected} 镜${setMissing.length > 0 ? `（未命中：${setMissing.join('、')}）` : ''}`)

  const imgCfg = (ctx.settings.image ?? {}) as Record<string, unknown>
  const provider = typeof imgCfg['provider'] === 'string' ? imgCfg['provider'] : undefined
  const model = typeof imgCfg['model'] === 'string' ? imgCfg['model'] : undefined
  const stepParams = (ctx.def.params ?? {}) as Record<string, unknown>
  // 步级画幅覆盖（定妆照等多视角设定图需横画幅，独立于项目竖幅默认）：无 params.image_size 时与旧行为逐字等价
  const size = typeof stepParams['image_size'] === 'string' && stepParams['image_size']
    ? stepParams['image_size']
    : (typeof imgCfg['size'] === 'string' ? imgCfg['size'] : '832x1248')
  const useRefs = dialogue || stepParams['use_character_refs'] !== false // 语义：参考图注入总开关（角色 + 场景/道具；参数名保持兼容）
  const outputPurpose =
    typeof stepParams['output_purpose'] === 'string' && stepParams['output_purpose'] ? stepParams['output_purpose'] : 'shot_image'
  // 风格锚定注入（支持多预设叠加）：项目绑定预设（可多个）→ 运行时解析→ 逐块拼接尾追「视觉风格：…」；未绑定/停用→ 零注入 + 日志
  const useStylePreset = !dialogue && stepParams['use_style_preset'] !== false
  const styleResolved = useStylePreset ? await resolveProjectStyleSnippets(ctx.run.projectId) : []
  if (useStylePreset && styleResolved.length === 0) ctx.log('项目未绑定风格预设 / 预设已停用，跳过风格注入')
  const finalShots = injectStyleAnchor(setShots, combineStyleSnippets(styleResolved.map((s) => s.snippet)))
  if (styleResolved.length > 0) {
    ctx.log(`风格注入：${styleResolved.map((s) => s.name).join(' + ')}（预设 ${styleResolved.map((s) => `#${s.id}`).join(',')}）`)
  }
  // 风格负向锚定注入：随风格预设透传的 negative（免漂移负向词）逐镜尾追「必须剔除：」段（无 negative → refReadyShots 即 finalShots，零 diff）
  const styleNegatives = styleResolved.map((s) => s.negative).filter((x): x is string => !!x && x.trim().length > 0)
  const refReadyShots = styleNegatives.length > 0
    ? finalShots.map((s) => ({ ...s, image_prompt: `${s.image_prompt.trim()}\n必须剔除：${styleNegatives.join('；')}` }))
    : finalShots
  if (styleNegatives.length > 0) ctx.log(`风格负向锚定注入 ${styleNegatives.length} 条`)
  // 参考图能力判定：入队前 resolve 一次（失败视为 none，不阻断主线）；data URI 缓存 step 级（同图多镜只算一次）
  // 批准的参考图片（风格/主体/首帧）并入本镜参考图通道（确定性、可幂等：recipe 固定 → params 稳定）
  // 能力 = 传输层上限 × 型号级目录事实（pin 与出图请求同源）；unknown（未核实）按通道尝试，仅已证伪才降级纯文本
  const caps = await resolveImageCaps(provider, model, pinOf(imgCfg))
  const refCap: 'none' | 'base64' = caps.supportsRefs ? 'base64' : 'none'
  policy.approved?.assertRefCapability(shots, refCap)
  // 能力解析失败的留痕：端点未配置/适配器未注册 与 该模型确实不支持参考图 都会落到 supportsRefs:false，
  // 但只有前者会在 caps.notes 里带出失败原因——单独记一行日志，运行日志与参数快照才能区分两种成因
  const capsFailure = capsResolutionFailure(caps)
  if (capsFailure) ctx.log(`图像模型参考图能力未能判定（属宿主配置问题，非供应商声明不支持）：${capsFailure}`)
  // 路由一致性闸：目录型号找不到声明它的实例时直接失败——继续执行只会把型号发给不认它的网关，
  // 到供应商侧才 400，白跑一轮任务入队
  if (caps.routingError) throw new StepError(caps.routingError)
  const effectiveRefLimit = Math.min(MAX_REFS_PER_SHOT, caps.maxRefs)
  if (caps.supportsRefs && caps.maxRefs < MAX_REFS_PER_SHOT) {
    ctx.log(`模型参考图上限 ${caps.maxRefs}（宿主总量 ${MAX_REFS_PER_SHOT} 内收紧），超出部分按分层优先级裁剪`)
  }
  const uriCache = new Map<number, string>()
  ctx.log(`批量出图：${refReadyShots.length} 镜头 × ${provider ?? '默认供应商'}（并发 ${concurrency}，失败重试 ${maxRetry} 次）`)
  // 降级警告（一次/step）：能力不支持但确有参考图可用（用户主动关闭时静默）
  if (useRefs && refCap !== 'base64' && refReadyShots.some((s) => collectRefAssetIds(selectionView(s), indexes, refIndex, { episode }, effectiveRefLimit).length > 0 || (policy.approved?.approvedRefIds(s.id) ?? []).length > 0)) {
    ctx.log('当前图片供应商不支持参考图，已降级纯文本锚定（锚定注入仍生效）')
  }
  // 定妆照身份锚定（identity-lock）：步级 inputs.ref_images 指向用户按「文件名=角色名」上传的参考图资产，
  // 命中的镜头以该图作身份锚定（复刻「严格参考图片1的五官/发型/脸型」的参考图发送生成），未命中镜头零影响。
  const refImageIds = ctx.assetIdsOf('ref_images')
  const refAssets = refImageIds.length > 0 ? await ctx.assetsOf(refImageIds) : []
  const identityRefByShot = new Map<string, number>()
  if (useRefs && refImageIds.length > 0) {
    for (const [shotId, assetId] of buildIdentityRefMap(refAssets, refReadyShots)) identityRefByShot.set(shotId, assetId)
    ctx.log(
      `定妆照身份参考图 ${refAssets.length} 张入料（按角色名/镜头号匹配文件名，单人物期次只有一张底图时直接绑定全部镜头），` +
        `命中 ${identityRefByShot.size}/${refReadyShots.length} 镜头`,
    )
  }
  // 能力缺口必须显式：命中定妆照但供应商不收参考图时，定妆照不会被发送。
  // 前面的降级日志只在参考库实体命中时触发，身份参考图单独入料时不会触发——不补这条，用户会以为身份已锁定。
  if (useRefs && refCap !== 'base64' && refImageIds.length > 0) {
    if (identityRefByShot.size > 0) {
      ctx.log(
        `定妆照命中 ${identityRefByShot.size} 镜，但当前图片供应商不支持参考图：定妆照不会发送，人物长相仅由提示词文字约束` +
        `（如需严格同一张脸，请改用支持参考图的图像实例）`,
      )
    } else {
      ctx.log(
        `定妆照文件名与角色名/镜头号均不匹配（${refAssets.map((a) => a.name).join('、')}），且当前图片供应商不支持参考图：` +
        `定妆照不会生效（如需身份锁定，请把对应底图重命名为角色名后上传，并改用支持参考图的图像实例）`,
      )
    }
  }
  // 智能复用（auto）：定妆照 / 场景 / 道具参考图步在 params.reuse_existing_refs=true 且步级输入 ref_mode=auto 时，
  // 逐镜查角色/场景/道具库内已有参考图→命中即复用（不建任务、不计费），仅缺图的新对象才出图（与出图能力 refCap 解耦）。
  const refMode = typeof ctx.input['ref_mode'] === 'string' ? ctx.input['ref_mode'].trim() : ''
  const reuseByShot = stepParams['reuse_existing_refs'] === true && refMode === 'auto'
    ? pickExistingRefs(refReadyShots, indexes)
    : new Map<string, number>()
  if (reuseByShot.size > 0) ctx.log(`智能复用：${reuseByShot.size}/${refReadyShots.length} 个对象库内已有参考图，直接复用不重画`)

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

  // 当前生效端点指纹：用于入队期识别端点/实例配置漂移并清空旧受理号（解析失败不阻断入队，执行期再判）
  let currentFp: EndpointFingerprint | null = null
  try {
    const route = await resolveImageRoute(provider, model, pinOf(ctx.settings.image))
    currentFp = makeEndpointFingerprint(route.endpoint, {
      adapterProvider: getImageAdapter(route.endpoint.providerKey).provider,
      model: model ?? route.endpoint.model ?? null,
    })
  } catch {
    currentFp = null
  }

  // 入队前两道拦截都只针对本轮真正会提交出图的镜头：已成功 / 库内复用的镜头沿用既有产物，不因新拦截作废一次已付费用的运行。
  const pendingShots = refReadyShots.filter((s) => {
    if (reuseByShot.has(s.id)) return false
    const t = taskByShotId.get(s.id)
    return !t || (t.status !== 'succeeded' && t.status !== 'cancelled')
  })
  // 身份锚定全未命中：用户传了定妆照却没有任何镜头挂得上，等于白传且成片人物完全不受控（换脸 / 画风跑偏）。
  // 走到这里说明底图与角色对不上是「多对多」的歧义（多张底图对多个角色名，单张底图单人物的情形已在映射内兜底绑定），
  // 拦下并点名文件名与期望角色名，避免再花一轮出图费用、到审片才发现。
  if (useRefs && refCap === 'base64' && refImageIds.length > 0 && identityRefByShot.size === 0 && pendingShots.length > 0) {
    const expected = [...new Set(pendingShots.flatMap((s) => (Array.isArray(s.characters) && s.characters.length > 0 ? s.characters : [s.id])))].slice(0, 6)
    const first = pendingShots[0]!
    const nameHint = first.characters?.[0] ?? first.id
    throw new StepError(
      `定妆照身份锚定未命中任何镜头：上传的 ${refAssets.length} 张参考图「${refAssets.map((a) => a.name).join('、')}」` +
      `没有一张的文件名（去扩展名）匹配到分镜的角色名或镜头号（本镜期望：${expected.join('、')}）。` +
      `请把每张底图重命名为它对应的角色名（如「${nameHint}」）后重跑，只留一张底图时会被视为本期唯一出镜人；` +
      `否则人物长相完全不受控`,
    )
  }
  // 提示词语言闸：只认英文的型号收到「中文为主」的作者提示词不会报错，只会静默产出与描述无关的画面（已实证）。
  // 按作者写的 image_prompt 判定——锚定注入追加的中文外貌/负向词实测不影响出图，按最终整段判定会误杀正常链路。
  // 入队前拦下并给出可执行错误，避免到审片才发现整批图跑偏、白付一次出图费用。
  if (caps.promptLanguage === 'en-only' && pendingShots.length > 0) {
    const authored = new Map(shots.map((s) => [s.id, s.image_prompt]))
    const issues = pendingShots
      .map((s) => ({ id: String(s.id), issue: promptLanguageIssue(authored.get(s.id) ?? s.image_prompt, caps) }))
      .filter((v): v is { id: string; issue: string } => v.issue !== null)
    if (issues.length > 0) {
      throw new StepError(`${issues[0]!.issue}（受影响镜头：${issues.map((v) => v.id).join('、')}）`)
    }
  }

  let staleCancelled = 0
  for (const shot of refReadyShots) {
    if (reuseByShot.has(shot.id)) {
      // 复用命中后本镜不会入队；上一轮「驳回重跑」重置出的待执行行若留在库里，任务列表会一直显示待执行，
      // 也可能在后续复用条件变化时被误当作待办提交——按本轮真实语义就地取消（已成功的历史行保留溯源）。
      const stale = taskByShotId.get(shot.id)
      if (stale && stale.status !== 'succeeded' && stale.status !== 'cancelled') {
        const errorMsg = '库内已有参考图，按智能复用跳过本轮生成'
        await db.update(genTasks).set({ status: 'cancelled', errorMsg, updatedAt: nowMs() }).where(eq(genTasks.id, stale.id))
        stale.status = 'cancelled'
        stale.errorMsg = errorMsg
        staleCancelled += 1
      }
      continue // 库内已有参考图（auto 复用）：不建任务、不计费
    }
    const existingTask = taskByShotId.get(shot.id)
    // 存量兼容：旧行（未写模型能力快照）续跑时按未收紧的总量上限取参考、且不补写快照字段，
    // 保持本能力上线前已批准 run 的发送口径不变（详见参数漂移守卫）
    const legacyRow =
      existingTask != null && existingTask.status !== 'succeeded' && existingTask.status !== 'cancelled' && !paramsHasCaps(existingTask.params)
    const shotRefLimit = legacyRow ? MAX_REFS_PER_SHOT : effectiveRefLimit
    const identityId = identityRefByShot.get(shot.id)
    let promptText = policy.approved?.promptForShot(shot.id, shot.image_prompt.trim()) ?? shot.image_prompt.trim()
    if (identityId !== undefined) promptText = `${IDENTITY_LOCK_PREFIX}${promptText}`
    promptText = review.apply(promptText, shot.id)
    // 分层参考选择：以登记索引 + 集上下文逐实体取用，产出入列 id 与逐镜语义快照。
    // shotRefLimit 必须进选择层（而不是只在合并处切片）：模型能力比宿主总量紧时，被能力砍掉的候选
    // 既不进实发列表也不进裁剪记录，params 快照会按「六张口径」谎报本镜取用了哪些参考。
    const sel = collectRefSelection(selectionView(shot), indexes, refIndex, { episode }, shotRefLimit)
    const approvedRefs = policy.approved?.approvedRefIds(shot.id) ?? []
    const refAssetIds = mergeRefIds(
      identityId !== undefined ? [identityId] : [],
      mergeRefIds(approvedRefs, sel.ids, shotRefLimit),
      shotRefLimit,
    )
    // 上报口径收口：params.refSelection 只描述「本镜实发」的参考。选择层按自身名额选中、但在与画布直通/
    // 批准参考合并后被挤出实发列表的项，从逐实体选择结果移入 refDropped 并写明合并口径的原因——
    // 不收口的话快照会说「这张已入选」而实发列表里根本没有它，既不在实发也不在裁剪，追溯失真。
    const sentIds = new Set(refAssetIds)
    const refDropped: SelectedRef[] = [...sel.dropped]
    const refSelection = sel.perEntity.map((ent) => {
      const kept: SelectedRef[] = []
      for (const r of ent.refs) {
        if (sentIds.has(r.assetId)) kept.push(r)
        else refDropped.push({ assetId: r.assetId, role: r.role, reason: `与画布/批准参考合并后超出上限(${shotRefLimit})` })
      }
      return { entityId: ent.entityId, name: ent.name, refs: kept }
    })
    // 实发列表里不由分层选择解释的差额（定妆照身份锚定 / 画布直通 / 批准的参考图）逐条注明来处：
    // refSelection ∪ refMerged 覆盖全部实发参考，运行数据里不该出现「来路不明的参考图」
    const explained = new Set(refSelection.flatMap((ent) => ent.refs.map((r) => r.assetId)))
    const directIds = new Set((shot.ref_asset_ids ?? []).filter((n) => Number.isInteger(n) && n > 0))
    const mergedReason = (id: number): string => {
      if (identityId !== undefined && id === identityId) return '定妆照身份参考图（按角色文件名命中，前插）'
      if (approvedRefs.includes(id)) return '批准的参考图（风格/主体/首帧，随批准计划固定）'
      if (directIds.has(id)) return '画布直通参考图（镜头 ref_asset_ids 前插）'
      return '与画布/批准参考合并入列'
    }
    const refMerged = refAssetIds.filter((id) => !explained.has(id)).map((id) => ({ assetId: id, reason: mergedReason(id) }))
    // refUsed 口径：计划注入数（0=降级）；实际注入量以执行日志为准
    const refUsed = refCap === 'base64' && useRefs ? Math.min(refAssetIds.length, shotRefLimit) : 0
    const purpose = purposeOf(shot, stepParams, outputPurpose)
    const paramsJson = JSON.stringify({
      size,
      shotId: shot.id,
      duration: shotDurationSec(shot) ?? null,
      refAssetIds,
      refUsed,
      // 模型能力 + 逐镜分层选择快照：新建任务一律登记，存量旧行不补写（保持旧 schema 形态）
      ...(legacyRow
        ? {}
        : {
            caps: { supportsRefs: caps.supportsRefs, refStatus: caps.refStatus, maxRefs: caps.maxRefs, supportsNegativePrompt: caps.supportsNegativePrompt, notes: caps.notes },
            refSelection, // 逐实体 { entityId, name, refs:[{assetId, role, reason}] }——每镜参考分层语义可追溯
            ...(refDropped.length > 0 ? { refDropped } : {}),
            // 回退留痕（如「状态「第3场：受伤」无分层参考，回退基准」）只写 refDropped 时查不到
            // 「这一镜为什么用基准图而不是状态图」——回退在运行数据里同样是静默的，故一并入快照
            ...(sel.fallbacks.length > 0 ? { refFallbacks: sel.fallbacks } : {}),
            ...(refMerged.length > 0 ? { refMerged } : {}),
          }),
      output_purpose: purpose,
      stylePresetId: styleResolved[0]?.id ?? null,
      stylePresetIds: styleResolved.map((s) => s.id),
      // 本镜命中实体 id（快照记录用；succeeded 任务不回写，不影响既有溯源）
      entityIds: matchedEntityIds(shot, indexes),
      ...(currentFp ? { [ENDPOINT_FP_KEY]: currentFp } : {}),
    })
    if (!existingTask) {
      const row = await ctx.createTask({ kind: 'image', provider, model, prompt: promptText, params: paramsJson })
      taskByShotId.set(shot.id, row)
    } else if (existingTask.status !== 'succeeded' && existingTask.status !== 'cancelled') {
      // 未成功任务同步最新 prompt/参数（修正分镜或调设置后续跑即生效）；
      // failed 且有变化 → 归零重排队；succeeded 保持产物溯源不动
      // 参数漂移判定按「旧行已有的键」逐项比对：仅新增可选快照字段不算漂移（详见参数漂移守卫）；
      // 端点指纹单独比对（持久指纹精确比对；旧行无指纹时退回行 provider/model 列）
      const endpointMatch =
        currentFp !== null
          ? classifyEndpointFingerprint(existingTask.params, { provider: existingTask.provider, model: existingTask.model }, currentFp)
          : null
      const endpointChanged = endpointMatch === 'mismatch'
      const changed = existingTask.prompt !== promptText || paramsDrifted(existingTask.params, paramsJson) || endpointChanged
      if (changed) {
        if (policy.approved) policy.approved.rejectParamDrift()
        const requeue = existingTask.status === 'failed'
        await db
          .update(genTasks)
          .set({
            prompt: promptText,
            params: paramsJson,
            taskId: null,
            ...(currentFp ? { provider: currentFp.providerKey, model: currentFp.model } : {}),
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

  if (staleCancelled > 0) ctx.log(`智能复用：${staleCancelled} 个残留待执行任务已取消（不提交、不计费）`)

  // 执行队列：非复用镜头中，非 succeeded 且有重试余量；cancelled 不参与
  const genShots = refReadyShots.filter((s) => !reuseByShot.has(s.id))
  const queue = genShots
    .map((s) => taskByShotId.get(s.id)!)
    .filter((t) => {
      if (t.status === 'succeeded' || t.status === 'cancelled') return false
      if (t.status === 'failed' && t.attempts > maxRetry) return false
      return true
    })
  const doneCount = genShots.length - queue.length
  if (doneCount > 0) ctx.log(`跳过已有成功产物的 ${doneCount} 个镜头`)
  if (queue.length === 0) ctx.log(reuseByShot.size > 0 ? '无待生成镜头（库内已有 / 已成功覆盖全部）' : '全部镜头已有成功产物，无新生成')

  const failures: Array<{ shotId: string; error: string; refReadFailure?: string }> = []
  await runPool(queue, concurrency, async (task) => {
    const fail = await runOneTask(ctx, task, { provider, model, maxRetry, refCap, useRefs, uriCache, sbAssetId: sbIds[0]!, approved: policy.approved })
    if (fail) failures.push(fail)
  })

  if (failures.length > 0) {
    const refReadFailure = failures.find((failure) => failure.refReadFailure)?.refReadFailure
    if (failures.length === 1 && refReadFailure) throw new Error(refReadFailure)
    const sample = failures
      .slice(0, 3)
      .map((f) => `shot ${f.shotId}: ${f.error}`)
      .join('；')
    throw new Error(`出图失败 ${failures.length} 个镜头（可修正后断点续跑/重试任务）：${sample}`)
  }

  // 产物按 shots 顺序聚合：复用镜头取库内已有 asset id，其余取本步任务产物（保序、总量不变）
  const assetIds = refReadyShots
    .map((s) => reuseByShot.get(s.id) ?? taskByShotId.get(s.id)?.resultAssetId)
    .filter((id): id is number => typeof id === 'number')
  if (assetIds.length !== refReadyShots.length) {
    throw new Error(`产物与镜头数不符（${assetIds.length}/${refReadyShots.length}），请重试`)
  }
  ctx.log(`出图完成：${assetIds.length} 张 → ${assetIds.join(', ')}`)
  return { assetIds, reuseByShot: reuseByShot.size > 0 ? Object.fromEntries(reuseByShot) : undefined }
}

/** 单任务执行：attempts 续增，达上限后不再重试 */
async function runOneTask(
  ctx: StepContext,
  task: GenTask,
  cfg: {
    provider?: string
    model?: string
    maxRetry: number
    refCap: 'none' | 'base64'
    useRefs: boolean
    uriCache: Map<number, string>
    /** 分镜 JSON 文本资产 id（本步所有镜共用的文本来料，携版本指针） */
    sbAssetId?: number
    approved?: AiImageApprovedPolicy
  },
): Promise<{ shotId: string; error: string; refReadFailure?: string } | null> {
  const parsed = JSON.parse(task.params) as {
    size?: string
    shotId?: string
    refAssetIds?: number[]
    output_purpose?: string
    entityIds?: number[]
    caps?: { maxRefs?: number }
    refSelection?: { entityId: number; name: string; refs: { assetId: number; role: string; reason: string }[] }[]
  }
  const shotId = parsed.shotId ?? '?'
  // 发送切片口径与入队一致：登记了能力快照的按 min(总量, 快照上限) 收紧；
  // 未写能力快照的存量旧行按总量上限发送，保持本能力上线前的发送口径不变
  const taskRefLimit = Math.min(MAX_REFS_PER_SHOT, parsed.caps?.maxRefs ?? MAX_REFS_PER_SHOT)
  const maxAttempts = cfg.approved?.maxAttempts ?? cfg.maxRetry + 1
  cfg.approved?.assertCanSubmit(task)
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
    try {
      // 参考图注入：能力支持且未关闭 → 逐 id 转 data URI（单图失败跳过该图 + 记日志，不使任务失败）
      let refs: string[] | undefined
      // 本镜实际参考图 used/skipped（以 assetToDataUri 构建后最终集合为准）
      const refInputs: ExecInputSpec[] = []
      if (cfg.useRefs && cfg.refCap === 'base64' && parsed.refAssetIds?.length) {
        const uris: string[] = []
        let ordinal = 0
        for (const id of parsed.refAssetIds.slice(0, taskRefLimit)) {
          try {
            uris.push(await assetToDataUri(id, ctx.run.projectId, cfg.uriCache))
            refInputs.push(await assetInput('reference', id, { shotId, port: 'reference', ordinal: ordinal++ }))
          } catch (err) {
            if (cfg.approved?.refReadFailureMessage) throw new Error(cfg.approved.refReadFailureMessage)
            ctx.log(`参考图 asset#${id} 跳过（${(err as Error).message}）`)
            refInputs.push(await assetInput('reference', id, { used: false, skipReason: (err as Error).message, shotId, port: 'reference', ordinal: ordinal++ }))
          }
        }
        if (uris.length > 0) {
          refs = uris
          ctx.log(`shot ${shotId} 注入参考图 ${uris.length} 张`)
        }
      } else if (parsed.refAssetIds?.length) {
        // 能力不支持/已关闭参考注入：计划参考图未实际消费 → 记 skipped（区分「计划」与「实际」）
        let ordinal = 0
        for (const id of parsed.refAssetIds.slice(0, taskRefLimit)) {
          refInputs.push(await assetInput('reference', id, { used: false, skipReason: cfg.useRefs ? '供应商不支持参考图' : '参考注入已关闭', shotId, port: 'reference', ordinal: ordinal++ }))
        }
      }
      const { adapter, request, endpoint } = await buildImageRequest({
        prompt: task.prompt ?? '',
        provider: cfg.provider,
        model: cfg.model,
        size: parsed.size,
        referenceImages: refs,
        pin: pinOf(ctx.settings.image),
      })
      const fp = makeEndpointFingerprint(endpoint, { adapterProvider: adapter.provider, model: request.model ?? null })
      await applyTaskEndpointFingerprint(task, fp, {
        label: `shot ${shotId} `,
        log: (msg) => ctx.log(msg),
        ...(cfg.approved ? { rejectParamDrift: () => cfg.approved!.rejectParamDrift() } : {}),
      })
      if (task.taskId) {
        ctx.log(`shot ${shotId} 复用已受理图像任务（task_id=${task.taskId}），只查询不重新提交`)
      }
      const img = task.taskId
        ? await adapter.generate({ ...request, resumeTaskId: task.taskId })
        : await adapter.generate({
            ...request,
            onAccepted: async (id) => {
              task.taskId = id
              await db.update(genTasks).set({ taskId: id, updatedAt: nowMs() }).where(eq(genTasks.id, task.id))
            },
          })
      const asset = await saveGeneratedMedia({
        projectId: ctx.run.projectId,
        stepId: ctx.step.id,
        taskId: task.id,
        runId: ctx.run.id,
        kind: 'image',
        purpose: parsed.output_purpose ?? 'shot_image',
        prompt: task.prompt ?? '',
        params: { shotId, size: parsed.size, provider: adapter.provider },
        source: img.kind === 'url' ? { kind: 'url', url: img.url } : { kind: 'base64', data: img.data, mime: img.mime },
        width: img.width,
        height: img.height,
      })
      // 写时图像有效性检测（黑/纯色/损坏 → params.quality；fire-and-forget 不阻断）
      scheduleImageCheck(asset)
      await db
        .update(genTasks)
        .set({ status: 'succeeded', resultAssetId: asset.id, completedAt: nowMs(), updatedAt: nowMs() })
        .where(eq(genTasks.id, task.id))
      task.status = 'succeeded'
      task.resultAssetId = asset.id
      emitStudioEvent({ type: 'task.updated', runId: ctx.run.id, taskId: task.id, status: 'succeeded' })
      // 用量记录：每成功图 1 行（元/张）
      await recordUsage({
        projectId: ctx.run.projectId,
        runId: ctx.run.id,
        stepId: ctx.step.id,
        taskId: task.id,
        assetId: asset.id,
        kind: 'image',
        unit: 'image',
        quantity: 1,
        provider: adapter.provider,
        model: request.model ?? cfg.model ?? null,
        ...(cfg.approved ? { unitPrice: cfg.approved.unitPrice } : {}),
      })
      ctx.log(`shot ${shotId} 出图完成 → asset#${asset.id}`)
      // 冻结本镜真实输入：分镜文本资产 + 参考图 used/skipped + 命中实体（版本指针），按 shotId 定位
      {
        const execInputs: ExecInputSpec[] = [...refInputs]
        if (cfg.sbAssetId != null) execInputs.push(await assetInput('text', cfg.sbAssetId, { shotId }))
        for (const eid of parsed.entityIds ?? []) execInputs.push(await entityInput('reference', eid, { shotId }))
        await safeRecordExecSnapshot({
          projectId: ctx.run.projectId,
          execKind: 'pipeline_step',
          runId: ctx.run.id,
          stepId: ctx.step.id,
          taskId: task.id,
          templateKey: ctx.run.templateKey,
          model: request.model ?? cfg.model ?? null,
          inputs: execInputs,
        })
      }
      return null
    } catch (err) {
      let msg = endpointPolicyErrorMessage(err) ?? mediaFailure(err, cfg.approved !== undefined)
      const acceptedId = extractAcceptedTaskId(err) ?? (task.taskId || undefined)
      if (acceptedId) {
        task.taskId = acceptedId
        try {
          await db
            .update(genTasks)
            .set({ taskId: acceptedId, updatedAt: nowMs() })
            .where(eq(genTasks.id, task.id))
        } catch (persistErr) {
          msg = `${msg}（已产生受理号 ${acceptedId}，落库失败请人工补录）`
          ctx.log(`shot ${shotId} 受理号 ${acceptedId} 落库失败（请人工补录）：${(persistErr as Error).message}`)
        }
      }
      const retryable = isRetryableProviderError(err)
      if (attempts >= maxAttempts || !retryable) {
        await db
          .update(genTasks)
          .set({ status: 'failed', errorMsg: msg, completedAt: nowMs(), updatedAt: nowMs() })
          .where(eq(genTasks.id, task.id))
        emitStudioEvent({ type: 'task.updated', runId: ctx.run.id, taskId: task.id, status: 'failed', error: msg })
        ctx.log(
          `shot ${shotId} 出图失败（${retryable ? `已尝试 ${attempts}/${maxAttempts} 次` : '不可重试或结果未知，不自动重投'}）：${msg}`,
        )
        // 任务行保留 pinned 错误快照；批准参考图读取失败另向分派调用方原样暴露策略消息。
        const refReadFailure = cfg.approved?.refReadFailureMessage
          && err instanceof Error
          && err.message === cfg.approved.refReadFailureMessage
          ? cfg.approved.refReadFailureMessage
          : undefined
        return { shotId, error: msg, ...(refReadFailure ? { refReadFailure } : {}) }
      }
      ctx.log(`shot ${shotId} 第 ${attempts}/${maxAttempts} 次失败，1.5s 后重试：${msg}`)
      await sleep(1500)
    }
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

/** 出图 purpose 分派：output_purpose_by_category[shot.category] → 步骤 output_purpose（默认 shot_image） */
function purposeOf(shot: ShotSpec, params: Record<string, unknown>, fallback: string): string {
  const map = params['output_purpose_by_category']
  if (map && typeof map === 'object' && !Array.isArray(map) && typeof shot.category === 'string' && shot.category.trim()) {
    const v = (map as Record<string, unknown>)[shot.category.trim()]
    if (typeof v === 'string' && v) return v
  }
  return fallback
}

/** run.input 的 episode_number（整数且 ≥1 才算；缺失/非法 → undefined：「第N集」档降级不命中） */
function inputEpisode(inputJson: string): number | undefined {
  try {
    const v = (JSON.parse(inputJson) as Record<string, unknown>)['episode_number']
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
    return Number.isInteger(n) && n >= 1 ? n : undefined
  } catch {
    return undefined
  }
}

/** 任务参数是否登记了模型能力快照（用于识别「新入队即写快照」的任务 vs 更早形态的存量任务行） */
function paramsHasCaps(paramsJson: string): boolean {
  try {
    const obj = JSON.parse(paramsJson) as unknown
    return !!obj && typeof obj === 'object' && 'caps' in obj
  } catch {
    return false
  }
}

/**
 * 参数漂移守卫：断点续跑时，对已存在且未成功的任务重算出新的 params 快照，需判断「参数是否真的变了」。
 * 判定只按旧行本就存在的键逐项比对——旧行没有的键（后续能力新增的可选快照字段，如模型能力快照、逐镜分层选择快照、
 * 被裁剪参考记录等）一律忽略，不计入漂移、也不触发重排队。
 * 这保护的是「存量已批准运行在新能力上线后继续断点续跑」的场景：若直接整串比较，仅因新增可选快照键就会被误判为
 * 「已批准图像任务参数发生变化」而强制重新规划；同时保留既有语义——旧行已有的任一键值发生变化（或被删除）仍判为漂移，
 * 走原有的同步 / 重排队 / 已批准链报错分支。
 * 任一参数无法解析为对象时按最严处理（判为漂移），沿用既有防护路径。
 */
function paramsDrifted(oldParams: string, newParams: string): boolean {
  if (oldParams === newParams) return false
  let oldObj: unknown
  let newObj: unknown
  try {
    oldObj = JSON.parse(oldParams)
    newObj = JSON.parse(newParams)
  } catch {
    return true
  }
  if (!oldObj || typeof oldObj !== 'object' || Array.isArray(oldObj)) return true
  if (!newObj || typeof newObj !== 'object' || Array.isArray(newObj)) return true
  const oldRecord = oldObj as Record<string, unknown>
  const newRecord = newObj as Record<string, unknown>
  for (const key of Object.keys(oldRecord)) {
    // 端点指纹单独由 classifyEndpointFingerprint 判定（支持旧行行列回落），这里不参与内容漂移比较
    if (key === ENDPOINT_FP_KEY) continue
    // 能力快照只按发送口径字段比对（说明文字不算漂移，见 capsSendFields）；其余键保持逐项严格比对
    const oldValue = key === 'caps' ? capsSendFields(oldRecord[key]) : oldRecord[key]
    const newValue = key === 'caps' ? capsSendFields(newRecord[key]) : newRecord[key]
    if (JSON.stringify(oldValue) !== JSON.stringify(newValue)) return true
  }
  return false
}

/**
 * 能力快照里参与漂移判定的字段：只有真正改变发送口径的两项——能否带参考图、参考图上限。
 * supportsNegativePrompt 与 notes 都是说明文字：notes 会随宿主配置重算（未登记模型的标注、端点解析失败留痕），
 * 让说明文字的抖动把用户已批准的运行判成「参数已变化请重新规划」，等于凭空作废一次批准；
 * 变了要重规划的是「这一镜会发出去什么」，只是解释性文字换了措辞则不需要。
 */
function capsSendFields(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const c = value as Record<string, unknown>
  return { supportsRefs: c['supportsRefs'], maxRefs: c['maxRefs'] }
}
