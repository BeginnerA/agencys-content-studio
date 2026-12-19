import { statSync } from 'node:fs'
import { and, eq, inArray, or } from 'drizzle-orm'
import { db } from '../../db'
import { assets, type CreationSession, type PipelineRun, type pipelineSteps, type genTasks } from '../../db/schema'
import { absPathOf } from '../storage'
import { readComposeConfig } from '../compose-config'
import { creationPlanSchema } from './contract'
import { isEasyChainRun } from '../../pipeline/chain'
import { describeRunConfigDrift, recipeSchema, remainingUnpriced, type ResumeConfigDrift } from './recipe'
import { outputAssetIdsOfSteps, summarizeStepHealth, usableRunArtifactsOf, type AgentStepHealth, type RunDiagnosis } from './diagnosis'
import { TERMINAL_RUN_STATUSES } from '../run-delete'

type Asset = typeof assets.$inferSelect
type Step = typeof pipelineSteps.$inferSelect
type Task = typeof genTasks.$inferSelect

/** 展示层宽容读取历史元数据；不用于执行校验，也不把损坏值当作有效方案。 */
export function jsonRecord(raw: string | null | undefined): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw ?? '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  } catch { return {} }
}
const positiveId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0
export function outputAssetIds(raw: string | null): number[] {
  const data = jsonRecord(raw)
  return [...new Set([...(Array.isArray(data.asset_ids) ? data.asset_ids : []), data.asset_id].filter(positiveId))]
}

function stepHealthFor(run: PipelineRun, steps: Step[], assets: Asset[]): AgentStepHealth | null {
  // 降级事实只在 run 终态参与徽标；在途态显式 null，前端不另打「在途不显示」补丁。
  if (!TERMINAL_RUN_STATUSES.includes(run.status)) return null
  const hasUsableArtifact = usableRunArtifactsOf(assets, run.id, [...outputAssetIdsOfSteps(steps)]).length > 0
  const stored = jsonRecord(run.summary).step_health
  if (
    stored &&
    typeof stored === 'object' &&
    !Array.isArray(stored) &&
    typeof (stored as { failed_step_count?: unknown }).failed_step_count === 'number' &&
    typeof (stored as { blocking_failed_step_count?: unknown }).blocking_failed_step_count === 'number' &&
    typeof (stored as { degraded?: unknown }).degraded === 'boolean'
  ) {
    const health = stored as unknown as AgentStepHealth
    // 快照与 live 回算共用同一可用产物口径，避免同一 run 两条路径给出相反的 degraded。
    return { ...health, has_usable_artifact: hasUsableArtifact, degraded: health.blocking_failed_step_count > 0 || !hasUsableArtifact }
  }
  return summarizeStepHealth(steps, hasUsableArtifact)
}

export interface CreationArtifact {
  assetId: number
  kind: string
  name: string
  label?: string
  available: boolean
  sourceRunId: number | null
  reused: boolean
}

/**
 * 每镜每模态的多版本视图：selected = 正在用的那一个（与旧单值口径完全一致），
 * candidates = 同镜头全部候选（含缺文件/已删除的不可选占位）。候选序确定性：
 * 在用优先 → 本步任务产物优先 → id 倒序（同优先级下最新版在前）。
 */
export interface CreationArtifactChoice {
  selected: CreationArtifact | null
  candidates: CreationArtifact[]
}

function readable(a: Asset): boolean {
  try { return !!a.relPath && statSync(absPathOf(a.relPath)).isFile() } catch { return false }
}

/** 中途审阅闸投影（easy 精细投影与通用降级投影共用同一形态，保证消费端 .videoId 等可选字段在联合类型上可访问）。
 *  通用 route/专业模板 run 只填 stepKey/title/message（+ 模板 reject:stop 时的 rejectStops），对白专属字段自然缺省。 */
export interface CreationGateReview {
  stepKey: string
  title: string
  message: string
  kind?: 'dialogue'
  videoId?: number | null
  subtitleId?: number | null
  rejectStops?: boolean
  subtitlesEstimated?: boolean
  /** 通用（route/专业模板）闸门就地展示的本步骤产出资产：对话页审阅面板据此渲染缩略图/预览，审完即批免往返运行详情；easy 精细投影走 shots/videoId，不填此字段 */
  artifacts?: CreationArtifact[]
}

/** 只加载当前运行及其显式引用的素材，恢复时无需改写旧素材所属 run。 */
export async function loadCreationProjection(session: CreationSession, run: PipelineRun, steps: Step[], tasks: Task[]) {
  // route 执行（template/synth/chain 命中专业模板）非批准链 → 走通用降级投影（逐 step 状态 + 文本/成片产物），
  // 不套 easy 六段语义（recipe/plan 不存在时旧投影会退化误报）；easy 批准链逐字走原精细投影（零回归）。
  if (!isEasyChainRun(run)) return projectGenericRun(session, run, steps, tasks)
  const recipe = jsonRecord(String(jsonRecord(run.input).recipe ?? ''))
  const sourceIds = Array.isArray(recipe.sources)
    ? recipe.sources.flatMap((s) => s && typeof s === 'object' && positiveId((s as { id?: unknown }).id) ? [(s as { id: number }).id] : []) : []
  const ids = [...new Set([...steps.flatMap((s) => outputAssetIds(s.output)), ...tasks.map((t) => t.resultAssetId).filter(positiveId), ...sourceIds])]
  const media = await db.select().from(assets).where(and(eq(assets.projectId, session.projectId), ids.length ? or(eq(assets.runId, run.id), inArray(assets.id, ids)) : eq(assets.runId, run.id)))
  const projection = projectCreation(session, run, steps, tasks, media, readable)
  projection.progress.recovery.configDrift = await describeRunConfigDrift(run)
  return projection
}

/** 纯投影：阶段状态与素材可用性分开，读取详情永不触发供应商或媒体处理。 */
export function projectCreation(session: CreationSession, run: PipelineRun, steps: Step[], tasks: Task[], media: Asset[], isReadable: (asset: Asset) => boolean = readable) {
  const recipe = jsonRecord(String(jsonRecord(run.input).recipe ?? ''))
  steps = steps.filter((s) => s.runId === run.id)
  tasks = tasks.filter((t) => t.projectId === session.projectId && t.runId === run.id)
  const parsed = creationPlanSchema.safeParse(recipe.plan ?? jsonRecord(session.approvedPlan))
  const plan = parsed.success ? parsed.data : null
  const dialogue = plan?.performance === 'dialogue'
  // 免核验对白路线标记（随 run 冻结的 recipe 透传，不重新解析策略）：字幕为估算非实测，展示层诚实区分
  const estimatedDialogue = dialogue && recipe.estimatedDialogue === true
  const videoMode = ['i2v', 't2v', 'none'].includes(String(recipe.videoMode)) ? recipe.videoMode : null
  const stepByKey = new Map(steps.map((s) => [s.stepKey, s]))
  const outputByKey = new Map(steps.map((s) => [s.stepKey, new Set(outputAssetIds(s.output))]))
  const sourceIds = Array.isArray(recipe.sources) ? recipe.sources.map((s) => s && typeof s === 'object' ? (s as { id?: unknown }).id : null).filter(positiveId) : []
  const linked = new Set([...steps.flatMap((s) => outputAssetIds(s.output)), ...tasks.map((t) => t.resultAssetId).filter(positiveId), ...sourceIds])
  const byId = new Map(media.filter((a) => a.projectId === session.projectId && (a.runId === run.id || linked.has(a.id))).map((a) => [a.id, a]))
  const availability = new Map<number, boolean>()
  const available = (a: Asset) => {
    if (!availability.has(a.id)) availability.set(a.id, a.deletedAt === null && isReadable(a))
    return availability.get(a.id)!
  }
  const view = (id: number, kind: string, label: string): CreationArtifact => {
    const a = byId.get(id)
    const valid = !!a && a.deletedAt === null && a.kind === kind
    return { assetId: id, kind, name: valid ? a.name : label, available: valid && available(a), sourceRunId: valid ? a.runId : null, reused: valid && a.runId !== null && a.runId !== run.id }
  }
  const eligibleTasks = tasks.filter((t) => t.projectId === session.projectId && t.runId === run.id)
  /** 候选集投影：候选来源与原 pick 同口径（同 shotId 的 succeeded 任务 resultAssetId ∪ output/本步资产） */
  const pickSet = (stageKey: string, kind: string, field: 'shotId' | 'lineId', key: string): CreationArtifactChoice => {
    const output = outputByKey.get(stageKey) ?? new Set<number>()
    const step = stepByKey.get(stageKey)
    const related = eligibleTasks.filter((t) => t.stepId === step?.id && t.kind === kind && t.status === 'succeeded' && jsonRecord(t.params)[field] === key)
    const taskIds = new Set(related.map((t) => t.resultAssetId).filter(positiveId))
    const candidates = [...byId.values()].filter((a) => {
      if (a.kind !== kind) return false
      const association = jsonRecord(a.params)[field]
      if (typeof association === 'string' && association !== key) return false
      return (association === key && (output.has(a.id) || a.runId === run.id && a.stepId === step?.id)) || taskIds.has(a.id)
    }).map((a) => a.id)
    // 任务已成功但文件/资产行丢失时仍给出不可用占位，不回退到无关历史版本。
    const ordered = [...new Set([...candidates, ...taskIds])].sort((a, b) => Number(output.has(b)) - Number(output.has(a)) || Number(taskIds.has(b)) - Number(taskIds.has(a)) || b - a)
    const of = (id: number): CreationArtifact => {
      const a = byId.get(id)
      const association = a ? jsonRecord(a.params)[field] : undefined
      const artifact = view(id, kind, '素材不可用')
      if (association !== undefined && association !== key) return { ...artifact, name: '素材关联不一致', available: false }
      return artifact
    }
    const list = ordered.map(of)
    return { selected: list[0] ?? null, candidates: list }
  }
  const pick = (stageKey: string, kind: string, field: 'shotId' | 'lineId', key: string): CreationArtifact | null => pickSet(stageKey, kind, field, key).selected
  const newest = (purpose: string, kind: string, strict = false) => [...byId.values()]
    .filter((a) => a.deletedAt === null && a.purpose === purpose && a.kind === kind && (!strict || jsonRecord(a.params).delivery_checked === true))
    .sort((a, b) => b.id - a.id)[0]
  const finalCandidate = dialogue
    ? [...(outputByKey.get('compose') ?? [])].map((id) => byId.get(id)).find((a) => a?.kind === 'video' && a.purpose === 'final_video' && jsonRecord(a.params).delivery_checked === true && jsonRecord(a.params).performance === 'dialogue' && jsonRecord(a.params).dialogue_review_required === true)
    : newest('final_video', 'video', true)
  const final = finalCandidate && available(finalCandidate) ? finalCandidate : undefined
  const coverCandidate = newest('thumbnail', 'image')
  const cover = coverCandidate && available(coverCandidate) ? coverCandidate : undefined
  const accepted = !dialogue || (stepByKey.get('compose')?.status === 'succeeded' && jsonRecord(JSON.stringify(jsonRecord(stepByKey.get('compose')?.output).gate)).decision === 'approve')
  const delivered = !!final && accepted
  const status = run.status === 'completed' && !delivered ? 'failed' : run.status
  const error = run.status === 'completed' && !delivered ? !final ? '缺少通过基础交付检查且可读取的成片' : '人物对白尚未通过本轮人工审阅' : run.error
  const definitions: Array<{ key: string; title: string; applicable: boolean | null; kind?: string; field?: 'shotId' | 'lineId' }> = [
    { key: 'voice', title: '配音', applicable: !dialogue, kind: 'audio', field: 'lineId' },
    { key: 'captions', title: dialogue ? (estimatedDialogue ? '原声字幕生成（估算）' : '原声音轨核验与实测字幕') : '字幕', applicable: true, ...(dialogue ? { kind: 'asr', field: 'shotId' as const } : {}) },
    { key: 'images', title: '图文画面', applicable: plan ? plan.mode === 'slideshow' : null, kind: 'image', field: 'shotId' },
    { key: 'frames', title: '动态首帧', applicable: plan?.mode === 'slideshow' ? false : videoMode ? videoMode === 'i2v' : null, kind: 'image', field: 'shotId' },
    { key: 'motion', title: dialogue ? '原生人物对白视频' : '动态镜头', applicable: plan ? plan.mode === 'dynamic' : null, kind: 'video', field: 'shotId' },
    { key: 'compose', title: dialogue ? '原声合成与人物对白审阅' : '合成与交付检查', applicable: true },
  ]
  const snapshot = jsonRecord(run.templateSnapshot)
  const templateKeys = Array.isArray(snapshot.steps) ? new Set(snapshot.steps.flatMap((s) => s && typeof s === 'object' && typeof s.key === 'string' ? [s.key] : [])) : null
  const stages = definitions.map((d) => {
    const step = stepByKey.get(d.key)
    const applicable = templateKeys && !templateKeys.has(d.key) ? false : !step && !templateKeys ? null : d.applicable
    const knownIds = d.field === 'lineId' ? plan?.lines.map((l) => l.id) : plan?.shots.map((s) => s.id)
    const children = step ? eligibleTasks.filter((t) => t.stepId === step.id && t.kind === d.kind) : []
    const done = new Set(children.filter((t) => t.status === 'succeeded')
      .map((t) => d.field ? jsonRecord(t.params)[d.field] : null).filter((id): id is string => typeof id === 'string' && !!knownIds?.includes(id)))
    const counted = applicable === true && children.length > 0 && !!knownIds
    const stageStatus = applicable === false ? 'not_applicable' : applicable === null ? 'unknown' : d.key === 'compose' && (run.status === 'completed' || step?.status === 'succeeded') && !final ? 'failed' : step?.status ?? 'pending'
    return { key: d.key, title: d.title, applicable, status: stageStatus, completed: counted ? done.size : null, total: counted ? knownIds.length : null }
  })
  // 已捕获 resultAssetId 的任务是落库的供应商响应，续跑会确定性复用，不再算「受理/完成状态待核实」。
  const uncertainTasks = eligibleTasks.filter((t) => t.attempts > 0 && t.status !== 'succeeded' && !t.resultAssetId).map((t) => {
    const params = jsonRecord(t.params)
    const shotIndex = plan?.shots.findIndex((s) => s.id === params.shotId) ?? -1
    const lineIndex = plan?.lines.findIndex((l) => l.id === params.lineId) ?? -1
    return { id: t.id, kind: t.kind, provider: t.provider, hasExternalId: !!t.taskId, label: shotIndex >= 0 ? `第 ${shotIndex + 1} 镜` : lineIndex >= 0 ? `第 ${lineIndex + 1} 句配音` : `任务 #${t.id}`, status: t.status }
  })
  const technical = new Map<string, string[]>()
  for (const [scope, message] of [['制作', error], ...steps.map((s) => [s.title ?? s.stepKey, s.error])] as Array<[string, string | null]>) {
    if (!message?.trim()) continue
    const text = message.trim()
    technical.set(text, [...new Set([...(technical.get(text) ?? []), scope])])
  }
  const documents: Array<CreationArtifact & { label: string }> = sourceIds.slice(0, 3).map((id, i) => ({ ...view(id, 'text', '批准文本不可用'), label: ['批准脚本', '批准台词', '批准分镜'][i]! }))
  const subtitleIds = [...(outputByKey.get('captions') ?? [])]
  const subtitle = subtitleIds[0] ?? newest('subtitle', 'text')?.id
  if (subtitle) documents.push({ ...view(subtitle, 'text', '字幕不可用'), label: estimatedDialogue ? '字幕（估算，非实测）' : '字幕' })
  const artifacts = {
    shots: (plan?.shots ?? []).map((s, i) => ({ shotId: s.id, index: i + 1, duration: s.duration, text: s.lines.map((id) => plan?.lines.find((l) => l.id === id)?.text ?? '').join(' '),
      image: pickSet(plan?.mode === 'slideshow' ? 'images' : 'frames', 'image', 'shotId', s.id), video: pickSet('motion', 'video', 'shotId', s.id),
      voices: s.lines.map((id) => pick('voice', 'audio', 'lineId', id)).filter((v): v is CreationArtifact => v !== null),
      ...(dialogue ? { speaker: plan?.cast?.find((c) => c.id === plan.lines.find((l) => l.id === s.lines[0])?.speaker) ?? null,
        verification: eligibleTasks.filter((t) => t.kind === 'asr' && jsonRecord(t.params).shotId === s.id).map((t) => ({ taskId: t.id, status: t.status, error: t.errorMsg, transcriptId: t.resultAssetId })) } : {}),
    })), documents,
  }
  const savedCount = [...new Set([...artifacts.shots.flatMap((s) => [s.image.selected, s.video.selected, ...s.voices]), ...documents].filter((a): a is CreationArtifact => !!a?.available).map((a) => a.assetId))].length
  const settledBad = ['failed', 'cancelled'].includes(status)
  const failedStage = stages.find((s) => s.status === 'failed')
  const stepHealth = stepHealthFor(run, steps, media)
  // 续跑未计价按「剩余工作」计算：已成功任务与规划期已消费项不再阻断，与续跑闸门同源。
  const frozen = recipeSchema.safeParse(recipe)
  // 本 run 是否仍可能出乐：与 loadBgmAsset 同一判据（run 级 bgm 且未软删），从已加载的 media 同步派生，
  // 不必把同步投影改成异步；同一张表、同一个谓词。
  const musicPending = !media.some((a) => a.runId === run.id && a.purpose === 'bgm' && a.deletedAt === null)
  const unpriced = frozen.success ? remainingUnpriced(frozen.data, eligibleTasks, musicPending) : []
  // 中途审阅：等待闸门时把挂起步与模板 gate 文案透出，前端据此渲染审阅面板（不改引擎语义，仅投影）
  const waitingStep = run.status === 'waiting_input' ? steps.find((s) => s.status === 'waiting_input') : undefined
  const gateMessage = (() => {
    if (!waitingStep || !Array.isArray(snapshot.steps)) return null
    const def = snapshot.steps.find((s) => s && typeof s === 'object' && (s as { key?: unknown }).key === waitingStep.stepKey) as { gate?: { message?: unknown } } | undefined
    const text = typeof def?.gate?.message === 'string' ? def.gate.message.trim() : ''
    return text || null
  })()
  const review: CreationGateReview | null = waitingStep ? { stepKey: waitingStep.stepKey, title: waitingStep.title ?? waitingStep.stepKey, message: gateMessage ?? '本阶段产物已生成，请审阅后继续。',
    ...(dialogue && waitingStep.stepKey === 'compose' ? { kind: 'dialogue' as const, videoId: final?.id ?? null, subtitleId: subtitle ?? null, rejectStops: true, ...(estimatedDialogue ? { subtitlesEstimated: true } : {}) } : {}),
  } : null
  return {
    progress: { runId: run.id, status, currentStep: run.currentStepKey, error, review,
      // 诊断只在详情读取时由 store 统一挂载；投影本身不判诊断，避免列表/纯投影路径产生额外开销。
      diagnosis: null as RunDiagnosis | null,
      // 字幕烧录当前态（从 run._compose.subtitleBurn 解析，缺省=true）：驱动「已有成果」面板字幕开关回显，与 ffmpeg-merge 同读一份真源。
      subtitleBurn: readComposeConfig(run.input).subtitleBurn !== false,
      needsVerification: settledBad && uncertainTasks.length > 0, uncertainTasks,
      completedShots: stages.find((s) => s.key === (plan?.mode === 'dynamic' ? 'motion' : 'images'))?.completed ?? 0,
      steps: steps.map((s) => ({ key: s.stepKey, title: s.title, status: s.status, error: s.error })), stages, stepHealth,
      recovery: { resumable: settledBad && ['failed', 'cancelled'].includes(run.status), resumeVia: 'creation_session' as const, requiredTaskIds: uncertainTasks.filter((t) => !t.hasExternalId).map((t) => t.id), queryTaskCount: uncertainTasks.filter((t) => t.hasExternalId).length,
        resubmitTasks: uncertainTasks
          .filter((t) => t.hasExternalId && ['failed', 'cancelled'].includes(t.status))
          .map((t) => ({ id: t.id, label: t.label })),
        unpriced, configDrift: [] as ResumeConfigDrift[] },
      issue: settledBad ? { summary: `${failedStage ? `${failedStage.title}未完成` : status === 'cancelled' ? '制作已取消' : '制作未完成'}；已有 ${savedCount} 项成果可查看。${uncertainTasks.length ? `有 ${uncertainTasks.length} 个请求的受理或完成状态需核实，是否已计费尚不确定。` : '请查看阶段状态后决定是否恢复。'}`, details: [...technical].map(([message, scopes]) => ({ message, scopes })) } : null,
    }, artifacts,
    result: run.status === 'completed' && delivered && final ? { videoId: final.id, coverId: cover?.id ?? null, duration: final.duration } : null,
  }
}

/**
 * 通用降级投影（任意专业模板 run：route 命中的 template/synth/chain 段）。
 * 不依赖 easy recipe/plan：逐 pipelineStep 出阶段状态 + genTasks 计数 + 文本/成片产物资产。
 * 形态与 easy 投影兼容（progress/artifacts/result 同键），供前端卡片流按 mode 分渲染；不做六段精细语义。
 */
async function projectGenericRun(session: CreationSession, run: PipelineRun, steps: Step[], tasks: Task[]) {
  steps = steps.filter((s) => s.runId === run.id)
  tasks = tasks.filter((t) => t.projectId === session.projectId && t.runId === run.id)
  const ids = [...new Set([...steps.flatMap((s) => outputAssetIds(s.output)), ...tasks.map((t) => t.resultAssetId).filter(positiveId)])]
  const media = await db.select().from(assets).where(and(eq(assets.projectId, session.projectId), ids.length ? or(eq(assets.runId, run.id), inArray(assets.id, ids)) : eq(assets.runId, run.id)))
  const byId = new Map(media.filter((a) => a.projectId === session.projectId).map((a) => [a.id, a]))
  const avail = (id: number, kind: string): CreationArtifact | null => {
    const a = byId.get(id)
    if (!a || a.deletedAt !== null || a.kind !== kind) return null
    // 定妆照（reference_character）出图任务以角色名作 shotId（下游按 id 归属定妆照）：审阅面板据此显示角色名而非文件名
    const shotId = a.purpose === 'reference_character' ? jsonRecord(a.params).shotId : undefined
    const label = typeof shotId === 'string' && shotId.trim() ? shotId.trim() : undefined
    return { assetId: a.id, kind, name: a.name, ...(label ? { label } : {}), available: readable(a), sourceRunId: a.runId, reused: a.runId !== null && a.runId !== run.id }
  }
  const settledBad = ['failed', 'cancelled'].includes(run.status)
  const doneTasks = tasks.filter((t) => t.status === 'succeeded').length
  const stepsDone = steps.filter((s) => s.status === 'succeeded' || s.status === 'skipped').length
  const stages = steps.map((s) => ({ key: s.stepKey, title: s.title ?? s.stepKey, applicable: true as const, status: s.status, completed: null, total: null }))
  // 产物：文类步骤输出 → documents；video 类 final → result
  const documents: Array<CreationArtifact & { label: string }> = []
  for (const s of steps) {
    for (const id of outputAssetIds(s.output)) {
      const art = avail(id, 'text') ?? avail(id, 'image') ?? avail(id, 'audio') ?? avail(id, 'video')
      if (art) documents.push({ ...art, label: s.title ?? s.stepKey })
    }
  }
  const finalVideo = steps.flatMap((s) => outputAssetIds(s.output)).map((id) => avail(id, 'video')).filter((a): a is CreationArtifact => !!a && a.available).at(-1) ?? null
  // 中途审阅闸：通用投影同样透出 review（route/命中专业模板的 run 挂在模板自带 gate 上时，
  // 对话页据此渲染审阅面板内联批准/驳回，消除 easy 与 route 的入口不对称）。只给 stepKey/标题/模板 gate 文案，
  // 不套对白六段语义；模板 gate 声明 reject:stop（如 photo-montage 合成成片闸）时标注 rejectStops，
  // 供前端把「驳回」如实呈现为「暂停交付·成果保留·不自动重做」，不误承诺整阶段重做计费。
  const snapshot = jsonRecord(run.templateSnapshot)
  const waitingStep = run.status === 'waiting_input' ? steps.find((s) => s.status === 'waiting_input') : undefined
  const gateDef = waitingStep && Array.isArray(snapshot.steps)
    ? snapshot.steps.find((s) => s && typeof s === 'object' && (s as { key?: unknown }).key === waitingStep.stepKey) as { gate?: { message?: unknown; reject?: unknown } } | undefined
    : undefined
  const gateText = typeof gateDef?.gate?.message === 'string' ? gateDef.gate.message.trim() : ''
  // 就地透出本步骤产出资产：对话页审阅面板据此渲染缩略图/预览，用户看着结果直接决定继续/驳回，不必再跑去运行详情查看后回来审批（消除往返）。
  const anyAvail = (id: number): CreationArtifact | null => avail(id, 'image') ?? avail(id, 'video') ?? avail(id, 'text') ?? avail(id, 'audio')
  const gateArtifacts = waitingStep ? outputAssetIds(waitingStep.output).map(anyAvail).filter((a): a is CreationArtifact => !!a) : []
  const review: CreationGateReview | null = waitingStep ? {
    stepKey: waitingStep.stepKey,
    title: waitingStep.title ?? waitingStep.stepKey,
    message: gateText || '本阶段产物已生成，请审阅后继续。',
    ...(gateDef?.gate?.reject === 'stop' ? { rejectStops: true } : {}),
    ...(gateArtifacts.length ? { artifacts: gateArtifacts } : {}),
  } : null
  return {
    progress: {
      runId: run.id, status: run.status, currentStep: run.currentStepKey, error: run.error, review, subtitleBurn: true,
      diagnosis: null as RunDiagnosis | null,
      needsVerification: false, uncertainTasks: [] as unknown[],
      completedShots: stepsDone, steps: steps.map((s) => ({ key: s.stepKey, title: s.title ?? s.stepKey, status: s.status, error: s.error })), stages, stepHealth: stepHealthFor(run, steps, media),
      // 通用投影只代表非 easy 执行（route 命中模板 / 专业模板）：续跑入口在运行详情，不在会话内就地重试。
      recovery: { resumable: settledBad, resumeVia: 'run_detail' as const, requiredTaskIds: [] as number[], queryTaskCount: doneTasks, unpriced: [] as string[], configDrift: [] as ResumeConfigDrift[] },
      issue: settledBad ? { summary: `任务未完成；已完成 ${stepsDone}/${steps.length} 步。`, details: [...new Set(steps.map((s) => s.error).filter((e): e is string => !!e?.trim()))].map((message) => ({ message, scopes: ['制作'] })) } : null,
    },
    artifacts: { shots: [] as unknown[], documents },
    result: run.status === 'completed' && finalVideo ? { videoId: finalVideo.assetId, coverId: null, duration: byId.get(finalVideo.assetId)?.duration ?? null } : null,
  }
}
