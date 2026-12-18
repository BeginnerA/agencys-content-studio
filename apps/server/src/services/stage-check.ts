/**
 * Stage-check：多阶段质量核验的编排服务。
 *
 * 在流水线的五个阶段（outline → episode →
 * scene → dialogue → final）各执行一组确定性检查。每个阶段有一个或多个检查器，
 * 它们读取数据库状态并产出质量问题。问题写入 quality_issues 表；
 * quality_gates 里的闸门汇总取自 gate-eval.ts 的共享评估（豁免端点调用的正是同一份实现），
 * 因此阶段重跑不会漂移到第二套状态判定规则。
 *
 * 并非每个 run 都能走到所有阶段：选题清单永远没有场景，混剪永远没有大纲。
 * `applicableStagesOf` 报告本 run 有哪些阶段存在可校验对象，
 * 调用方据此裁剪阶段集合——没有对象的阶段既不出现在界面上，也不产出结论。
 *
 * 依赖外部服务的检查器（QC、delivery-cert、quality-scoring）
 * 通过 stage-check-adapters.ts 里的适配函数接入。
 */

import { and, count, eq, inArray, isNull, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import {
  assets,
  characters,
  contentContinuityRecords,
  execSnapshots,
  qualityIssues,
  reviewFindings,
} from '../db/schema.js'
import { reevaluateGate } from './gate-eval.js'
import { familiesWrittenBy, familyOwnsChecker } from './checker-family.js'
import { isReleasedForDeletion } from '../pipeline/run-release.js'

// ─── 共享类型定义 ────────────────────────────────────────────────────────────
// 这些类型被适配层与闸门评估服务导入，
// 两者一起把质量核验流水线补完整。

export type Stage = 'outline' | 'episode' | 'scene' | 'dialogue' | 'final'
export type Severity = 'blocking' | 'warning' | 'info'
export type CheckType = 'deterministic' | 'subjective'

/** 写入单条质量问题行时的入参形状。 */
export interface QualityIssueInput {
  runId: number
  episodeIdx: number
  stage: Stage
  checker: string
  dimension: string
  severity: Severity
  checkType: CheckType
  targetType?: string
  targetId?: string
  evidence: Record<string, unknown>
  suggestion?: string
}

/** 单个阶段闸门完成评估后的快照。 */
export interface GateStatus {
  runId: number
  episodeIdx: number
  stage: Stage
  status: 'pending' | 'pass' | 'fail' | 'exempt'
  blockingCount: number
  warningCount: number
  exemptCount: number
  checkedAt?: number
}

/** 每个阶段检查器都必须满足的内部契约。 */
interface StageChecker {
  stage: Stage
  name: string
  dimension: string
  severity: Severity
  checkType: CheckType
  check: (runId: number, episodeIdx: number) => Promise<QualityIssueInput[]>
  // 本检查器落库时实际使用的 checker 值前缀，缺省为注册名。委托外部报告的检查器落库值是报告里的
  // 检查键（`qc.<key>` / `delivery.<key>` / `quality.<dim>`），与注册名不同名；重跑清理按这些前缀
  // 圈定本轮替换掉哪些旧行——只按阶段名删会把同阶段里别的检查器的发现一起清掉。
  emits?: string[]
}

// ─── 确定性检查器 ────────────────────────────────────────────────────────────
// 这些检查器直接读数据库状态，不需要外部适配器。

/**
 * Outline → content.completeness
 *
 * 校验本 run 至少写入过一个非空正文资产。判据只看本 run：
 * 内容版本表主要由角色/场景实体的基线、参考图挂接与手工编辑写入，与某次运行是否产出正文
 * 无关，按项目累计版本数判定会让任何带实体的项目凭空通过；而 ai_text 的产物默认不落内容
 * 版本，按版本判定又会把真正产出过正文的模板判红。产物资产是这两类情况的公共事实。
 *
 * 记忆台账（memory / memory_log）记录的是召回与沉淀日志，不是正文，不计入。
 */
async function checkContentCompleteness(
  runId: number,
  episodeIdx: number,
): Promise<QualityIssueInput[]> {
  const rows = await db
    .select({ name: assets.name, fileSize: assets.fileSize })
    .from(assets)
    .where(
      and(
        eq(assets.runId, runId),
        eq(assets.kind, 'text'),
        isNull(assets.deletedAt),
        sql`(${assets.purpose} IS NULL OR ${assets.purpose} NOT IN ('memory', 'memory_log'))`,
      ),
    )

  const filled = rows.filter((row) => (row.fileSize ?? 0) > 0)
  if (filled.length > 0) return []

  return [{
    runId,
    episodeIdx,
    stage: 'outline',
    checker: 'content.completeness',
    dimension: 'content.completeness',
    severity: 'blocking',
    checkType: 'deterministic',
    evidence: {
      textAssetCount: rows.length,
      filledAssetCount: filled.length,
      names: rows.map((row) => row.name),
    },
    suggestion: '本运行还没有落地正文文件，请先完成内容生成步骤。',
  }]
}

/**
 * Episode → continuity.confirmed
 *
 * 查看本 run 与本集的条目类连续性记录。如果带 'confirmed' 状态的记录
 * 不足 80 %，就抛出一条阻断级问题，因为下游阶段
 * 依赖一个稳定的连续性基准。
 */
async function checkContinuityConfirmed(
  runId: number,
  episodeIdx: number,
): Promise<QualityIssueInput[]> {
  const baseWhere = and(
    eq(contentContinuityRecords.runId, runId),
    eq(contentContinuityRecords.rowType, 'entry'),
    eq(contentContinuityRecords.unitId, episodeIdx),
  )

  const [totalRow] = await db
    .select({ n: count() })
    .from(contentContinuityRecords)
    .where(baseWhere)

  const totalEntries = totalRow?.n ?? 0

  // 完全没有条目记录 → 没有需要确认的对象，静默跳过
  if (totalEntries === 0) return []

  const [confirmedRow] = await db
    .select({ n: count() })
    .from(contentContinuityRecords)
    .where(and(baseWhere, eq(contentContinuityRecords.status, 'confirmed')))

  const confirmedCount = confirmedRow?.n ?? 0
  const rate = confirmedCount / totalEntries

  if (rate < 0.8) {
    return [{
      runId,
      episodeIdx,
      stage: 'episode',
      checker: 'continuity.confirmed',
      dimension: 'continuity.confirmed',
      severity: 'blocking',
      checkType: 'deterministic',
      evidence: {
        totalEntries,
        confirmedCount,
        confirmationRate: Math.round(rate * 1000) / 10,
        threshold: 80,
      },
      suggestion: `请确认剩余剧情连续性条目（当前确认率 ${Math.round(rate * 100)}%，需达到 80% 以上）。`,
    }]
  }

  return []
}

/**
 * Scene → snapshot.coverage
 *
 * 保证本 run 至少存在一份执行快照。快照冻结每个生成步骤的
 * 确切输入，缺了它，下游的可复现性核验
 * 就没有可锚定的依据。
 */
async function checkSnapshotCoverage(
  runId: number,
  episodeIdx: number,
): Promise<QualityIssueInput[]> {
  const [row] = await db
    .select({ n: count() })
    .from(execSnapshots)
    .where(eq(execSnapshots.runId, runId))

  if ((row?.n ?? 0) === 0) {
    return [{
      runId,
      episodeIdx,
      stage: 'scene',
      checker: 'snapshot.coverage',
      dimension: 'snapshot.coverage',
      severity: 'warning',
      checkType: 'deterministic',
      evidence: { snapshotCount: 0 },
      suggestion: '尚未产生执行快照，请至少运行一次生成步骤。',
    }]
  }

  return []
}

// ─── 适配器支撑的检查器 ───────────────────────────────────────────────────────
// 下面这些检查器通过适配函数把请求委派给外部服务，
// 适配函数负责把各领域的专有报告翻译成统一的 QualityIssueInput 形状。

/**
 * Dialogue → qc.subtitle_alignment
 *
 * 委派 QC 适配器核验字幕时间轴对齐。
 * 只返回 QC 报告里与字幕相关的问题。
 */
async function checkQcSubtitleAlignment(
  runId: number,
  episodeIdx: number,
): Promise<QualityIssueInput[]> {
  const { runQcCheck } = await import('./qc/report.js')
  const result = await runQcCheck(runId)
  if (result.outcome !== 'ok') return []
  const { adaptQcToIssues } = await import('./stage-check-adapters.js')
  return adaptQcToIssues(runId, episodeIdx, result.report).filter(i => i.checker.startsWith('qc.subtitle'))
}

/**
 * Dialogue → review.findings
 *
 * 检查 review_findings 表里未解决的问题。状态既不是 'verified'
 * 也不是 'dismissed' 的发现视为未关闭，
 * 产出一条 warning 级问题。
 */
async function checkReviewFindings(
  runId: number,
  episodeIdx: number,
): Promise<QualityIssueInput[]> {
  const unresolved = await db
    .select({ id: reviewFindings.id, category: reviewFindings.category, severity: reviewFindings.severity })
    .from(reviewFindings)
    .where(
      and(
        eq(reviewFindings.runId, runId),
        sql`${reviewFindings.status} NOT IN ('verified', 'dismissed')`,
      ),
    )

  if (unresolved.length > 0) {
    return [{
      runId,
      episodeIdx,
      stage: 'dialogue',
      checker: 'review.findings',
      dimension: 'review.findings',
      severity: 'warning',
      checkType: 'deterministic',
      evidence: {
        unresolvedCount: unresolved.length,
        findings: unresolved.map((f) => ({
          id: f.id,
          category: f.category,
          severity: f.severity,
        })),
      },
      suggestion: '存在未处理的审片问题，请先处理或驳回后再继续。',
    }]
  }

  return []
}

/**
 * Final → qc.verdict
 *
 * 委派 QC 适配器给出整体质量控制结论。
 * 当 QC 无法运行（没有成片视频或找不到 run）时，产出一条
 * 说明结论为何不可用的阻断级问题。
 */
async function checkQcVerdict(
  runId: number,
  episodeIdx: number,
): Promise<QualityIssueInput[]> {
  const { runQcCheck } = await import('./qc/report.js')
  const result = await runQcCheck(runId)
  if (result.outcome !== 'ok') {
    return [{
      runId,
      episodeIdx,
      stage: 'final',
      checker: 'qc.verdict',
      dimension: 'technical',
      severity: 'blocking',
      checkType: 'deterministic',
      evidence: { reason: result.outcome === 'blocked' ? result.message : 'no_final_video' },
      suggestion: result.outcome === 'blocked' ? result.message : '无成片文件可核验',
    }]
  }
  const { adaptQcToIssues } = await import('./stage-check-adapters.js')
  return adaptQcToIssues(runId, episodeIdx, result.report)
}

/**
 * Final → delivery.cert
 *
 * 委派交付包认证适配器核验该集是否满足交付要求
 * （格式、码率、编码器等）。
 * 没有交付包时返回空数组（缺包本身
 * 不构成这一阶段的阻断级问题）。
 */
async function checkDeliveryCert(
  runId: number,
  episodeIdx: number,
): Promise<QualityIssueInput[]> {
  const { runDeliveryCert } = await import('./delivery-cert/certify.js')
  const result = await runDeliveryCert(runId)
  if (result.outcome !== 'ok') return []
  const { adaptCertToIssues } = await import('./stage-check-adapters.js')
  return adaptCertToIssues(runId, episodeIdx, result.cert)
}

/**
 * Final → quality.score
 *
 * 委派质量评分适配器检查质量得分的每个维度
 * 是否达到最低阈值（0.7）。
 */
async function checkQualityScore(
  runId: number,
  episodeIdx: number,
): Promise<QualityIssueInput[]> {
  const { adaptScoreToIssues } = await import('./stage-check-adapters.js')
  return adaptScoreToIssues(runId, episodeIdx)
}

/**
 * Final → character.consistency
 *
 * 读取已落库的逐角色一致性结果（由
 * consistency-eval 服务写入；本检查器从不调用模型）。缺少任何
 * 评估结果都会报告为一条 info 级问题——从未被
 * 测量过的结果不能被读作通过。
 *
 * 按实体映射（score 是 0–10 的均值，按 /10 归一）：
 *   null   → info  （无法评估；落库备注随证据一起透传）
 *   < 0.5  → blocking
 *   < 0.7  → warning
 *   ≥ 0.7  → 无问题
 */
async function checkCharacterConsistency(
  runId: number,
  episodeIdx: number,
): Promise<QualityIssueInput[]> {
  const conclusionRows = await db
    .select({ targetId: qualityIssues.targetId, evidence: qualityIssues.evidence })
    .from(qualityIssues)
    .where(and(
      eq(qualityIssues.runId, runId),
      eq(qualityIssues.lifecycle, 'conclusion'),
      eq(qualityIssues.checker, 'character.consistency'),
    ))
  const rows = conclusionRows
    .map((row) => {
      const evidence = JSON.parse(row.evidence) as {
        entityId?: number
        entityName?: string
        score?: number | null
        assetTotal?: number
        assetSampled?: number
        note?: string | null
      }
      return {
        entityId: Number(row.targetId ?? evidence.entityId),
        entityName: evidence.entityName ?? null,
        score: evidence.score ?? null,
        assetTotal: evidence.assetTotal ?? 0,
        assetSampled: evidence.assetSampled ?? 0,
        note: evidence.note ?? null,
      }
    })
    .sort((a, b) => a.entityId - b.entityId)

  if (rows.length === 0) {
    return [{
      runId,
      episodeIdx,
      stage: 'final',
      checker: 'character.consistency',
      dimension: 'consistency',
      severity: 'info',
      checkType: 'deterministic',
      evidence: { reason: 'not_evaluated' },
      suggestion: '角色一致性评价未运行，结果待人工确认；可在运行详情发起评价后复检。',
    }]
  }

  const issues: QualityIssueInput[] = []
  for (const r of rows) {
    const entityName = r.entityName ?? `实体${r.entityId}`
    const base = {
      runId,
      episodeIdx,
      stage: 'final' as const,
      checker: 'character.consistency',
      dimension: 'consistency',
      checkType: 'subjective' as const,
      targetType: 'entity',
      targetId: String(r.entityId),
    }
    if (r.score === null) {
      issues.push({
        ...base,
        severity: 'info',
        evidence: { entityId: r.entityId, entityName, note: r.note },
        suggestion: `角色「${entityName}」无法评价（${r.note ?? '原因未记录'}），补参考图或重试评价后复检。`,
      })
      continue
    }
    // 判定用未取整的 score/10 原值，展示（evidence.normalized）才用两位取整值。
    // 先取整再比阈值会把边界分升档：4.995/10 = 0.4995 本该 blocking，四舍五入成 0.5 后落进 warning 档，
    // 等于把「该拦住的」放过去；阈值口径（设计里的 score/10 直比）与展示精度是两件事，不能共用一个数。
    const ratio = r.score / 10
    const norm = Math.round(ratio * 100) / 100
    if (ratio < 0.5) {
      issues.push({
        ...base,
        severity: 'blocking',
        evidence: { entityId: r.entityId, entityName, score: r.score, normalized: norm, assetTotal: r.assetTotal, assetSampled: r.assetSampled },
        suggestion: `角色「${entityName}」跨镜一致性 ${r.score}/10（低于 5），建议核对分层参考绑定并重生成偏离镜头。`,
      })
    } else if (ratio < 0.7) {
      issues.push({
        ...base,
        severity: 'warning',
        evidence: { entityId: r.entityId, entityName, score: r.score, normalized: norm, assetTotal: r.assetTotal, assetSampled: r.assetSampled },
        suggestion: `角色「${entityName}」跨镜一致性 ${r.score}/10（低于 7），建议人工抽查离群镜头。`,
      })
    }
  }
  return issues
}

// ─── 检查器注册表 ────────────────────────────────────────────────────────────
// 按阶段推进顺序排列。多个检查器可以针对同一阶段；
// 评估该阶段时它们全部运行。

const CHECKERS: StageChecker[] = [
  {
    stage: 'outline',
    name: 'content.completeness',
    dimension: 'content.completeness',
    severity: 'blocking',
    checkType: 'deterministic',
    check: checkContentCompleteness,
  },
  {
    stage: 'episode',
    name: 'continuity.confirmed',
    dimension: 'continuity.confirmed',
    severity: 'blocking',
    checkType: 'deterministic',
    check: checkContinuityConfirmed,
  },
  {
    stage: 'scene',
    name: 'snapshot.coverage',
    dimension: 'snapshot.coverage',
    severity: 'warning',
    checkType: 'deterministic',
    check: checkSnapshotCoverage,
  },
  {
    stage: 'dialogue',
    name: 'qc.subtitle_alignment',
    dimension: 'qc.subtitle_alignment',
    severity: 'blocking',
    checkType: 'subjective',
    check: checkQcSubtitleAlignment,
    // 落库值是质检报告的检查键 qc.subtitle_alignment_present
    emits: ['qc.subtitle'],
  },
  {
    stage: 'dialogue',
    name: 'review.findings',
    dimension: 'review.findings',
    severity: 'warning',
    checkType: 'deterministic',
    check: checkReviewFindings,
  },
  {
    stage: 'final',
    name: 'qc.verdict',
    dimension: 'qc.verdict',
    severity: 'blocking',
    checkType: 'subjective',
    check: checkQcVerdict,
    // 质检报告的每个检查键各落一行，并按键分派到末段或对白阶段；无成片时的兜底行才用注册名
    emits: ['qc.'],
  },
  {
    stage: 'final',
    name: 'delivery.cert',
    dimension: 'delivery.cert',
    severity: 'blocking',
    checkType: 'subjective',
    check: checkDeliveryCert,
    emits: ['delivery.'],
  },
  {
    stage: 'final',
    name: 'quality.score',
    dimension: 'quality.score',
    severity: 'warning',
    checkType: 'subjective',
    check: checkQualityScore,
    // 四个评分维度各落一行（quality.citation / quality.consistency / …）
    emits: ['quality.'],
  },
  {
    // 注册的 severity 描述的是检查器家族；单条问题的 severity
    // 按每条落库得分动态推导（info / warning / blocking）。
    stage: 'final',
    name: 'character.consistency',
    dimension: 'consistency',
    severity: 'warning',
    checkType: 'subjective',
    check: checkCharacterConsistency,
  },
]

// ─── 编排函数 ────────────────────────────────────────────────────────────────

/** 顺序迭代时使用的阶段顺序（也是对外回显阶段集合的排序口径）。 */
export const STAGE_ORDER: Stage[] = ['outline', 'episode', 'scene', 'dialogue', 'final']

// ─── 阶段适用性 ──────────────────────────────────────────────────────────────
// 判定与 checker 读同一批数据：本 run 自有的产物资产、本集的连续性台账、本 run 的审片问题。
// 因此「显示哪些阶段」「执行哪些阶段」「查什么」始终是同一套口径，不会两处漂移；
// 没有可校验对象的阶段既不展示，也不产生门禁结论。

/** 本 run 是否写下了正文产物（记忆台账只是召回/沉淀日志，不算正文） */
async function hasTextOutput(runId: number): Promise<boolean> {
  const [row] = await db
    .select({ n: count() })
    .from(assets)
    .where(
      and(
        eq(assets.runId, runId),
        eq(assets.kind, 'text'),
        isNull(assets.deletedAt),
        sql`(${assets.purpose} IS NULL OR ${assets.purpose} NOT IN ('memory', 'memory_log'))`,
      ),
    )
  return (row?.n ?? 0) > 0
}

/** 本 run 是否有该集的内容连续性条目（台账为空就没有可确认的对象） */
async function hasContinuityEntries(runId: number, episodeIdx: number): Promise<boolean> {
  const [row] = await db
    .select({ n: count() })
    .from(contentContinuityRecords)
    .where(
      and(
        eq(contentContinuityRecords.runId, runId),
        eq(contentContinuityRecords.rowType, 'entry'),
        eq(contentContinuityRecords.unitId, episodeIdx),
      ),
    )
  return (row?.n ?? 0) > 0
}

/** 本 run 是否产出了画面（图像或视频）；快照覆盖检查以画面为对象，不以快照本身为对象 */
async function hasVisualOutput(runId: number): Promise<boolean> {
  const [row] = await db
    .select({ n: count() })
    .from(assets)
    .where(
      and(
        eq(assets.runId, runId),
        inArray(assets.kind, ['image', 'video']),
        isNull(assets.deletedAt),
      ),
    )
  return (row?.n ?? 0) > 0
}

/** 本 run 是否产出了声音或字幕，或存在待处理的审片问题 */
async function hasDialogueSubject(runId: number): Promise<boolean> {
  const [voice] = await db
    .select({ n: count() })
    .from(assets)
    .where(
      and(
        eq(assets.runId, runId),
        isNull(assets.deletedAt),
        inArray(assets.purpose, ['subtitle', 'voice']),
      ),
    )
  if ((voice?.n ?? 0) > 0) return true

  const [finding] = await db
    .select({ n: count() })
    .from(reviewFindings)
    .where(eq(reviewFindings.runId, runId))
  return (finding?.n ?? 0) > 0
}

/** 本 run 是否合成出成片（与 QC 定位成片的取值口径一致） */
async function hasFinalOutput(runId: number): Promise<boolean> {
  const [row] = await db
    .select({ n: count() })
    .from(assets)
    .where(
      and(
        eq(assets.runId, runId),
        eq(assets.kind, 'video'),
        eq(assets.purpose, 'final_video'),
        isNull(assets.deletedAt),
      ),
    )
  return (row?.n ?? 0) > 0
}

/** 阶段 → 适用性判定。新增阶段时必须在此登记，否则该阶段永不适用 */
const STAGE_APPLICABLE: Record<
  Stage,
  (runId: number, episodeIdx: number) => Promise<boolean>
> = {
  outline: (runId) => hasTextOutput(runId),
  episode: hasContinuityEntries,
  scene: (runId) => hasVisualOutput(runId),
  dialogue: (runId) => hasDialogueSubject(runId),
  final: (runId) => hasFinalOutput(runId),
}

/** 本 run 适用的门禁阶段（按流水线顺序）；空数组表示本运行没有可校验对象 */
export async function applicableStagesOf(
  runId: number,
  episodeIdx: number,
): Promise<Stage[]> {
  const stages: Stage[] = []
  for (const stage of STAGE_ORDER) {
    if (await STAGE_APPLICABLE[stage](runId, episodeIdx)) stages.push(stage)
  }
  return stages
}

/** 给定阶段集合本轮会写出的检查器族前缀（归属判定与阶段执行的清理共用同一份实现）。 */
export function checkerFamiliesOf(stages: readonly Stage[]): string[] {
  return familiesWrittenBy(CHECKERS, stages)
}

/**
 * 对一个 run 与一集按顺序执行给定阶段（默认执行全部五个）。
 * 知道哪些阶段存在可校验对象的调用方（见 applicableStagesOf）
 * 会传入更窄的阶段列表，让无关阶段既不被检查也不落库。
 */
export async function runAllStages(
  runId: number,
  episodeIdx: number,
  stages: readonly Stage[] = STAGE_ORDER,
): Promise<GateStatus[]> {
  const results: GateStatus[] = []
  for (const stage of stages) {
    const gate = await runStage(runId, episodeIdx, stage)
    results.push(gate)
  }
  return results
}

/**
 * 对单个阶段运行所有已注册的检查器，把产出的问题落库，
 * 并刷新这些问题触及的每个阶段的闸门汇总。
 * 采集 → 读回本轮将被替换的行及其人工裁定 → 按主键清理并落新行 → 接回裁定 → 逐阶段重算门禁。
 */
export async function runStage(
  runId: number,
  episodeIdx: number,
  stage: Stage,
): Promise<GateStatus> {
  const stageCheckers = CHECKERS.filter((c) => c.stage === stage)

  // 1. 从每个检查器收集问题
  const allIssues: QualityIssueInput[] = []
  for (const checker of stageCheckers) {
    const issues = await checker.check(runId, episodeIdx)
    allIssues.push(...issues)
  }

  const lifecycleScope = [
    eq(qualityIssues.runId, runId),
    eq(qualityIssues.episodeIdx, episodeIdx),
    eq(qualityIssues.lifecycle, 'measurement'),
  ]
  // 一次执行写出的行不一定都标着入参阶段：质检报告按时长/字幕类检查键分派到对白阶段。
  // 清理与门禁重算的范围必须跟着这些行走，否则旧行随重跑叠加、新行没有阶段门禁计它。
  const touchedStages = new Set<Stage>([stage, ...allIssues.map((i) => i.stage)])
  // 本轮只替换自己检查器族写过的行：同阶段里别族（其它阶段注册检查器的产出）一律保留。
  const families = familiesWrittenBy(CHECKERS, [stage])
  const ownedByThisRun = (checkerName: string): boolean => familyOwnsChecker(families, checkerName)

  // 2. 人工豁免是对「这条检查项在这个对象上」的裁定，不是某一行记录上的标记。重跑会给同一问题
  //    分配新行号，所以先按问题身份（检查器 + 维度 + 定位对象）把裁定取回、重建后再接回去，否则
  //    上次的豁免凭空消失，门禁从已豁免退回失败。测量行不复用结论行的跨重跑稳定键，以免撞唯一索引。
  const priorRows = await db
    .select({
      id: qualityIssues.id,
      stage: qualityIssues.stage,
      checker: qualityIssues.checker,
      dimension: qualityIssues.dimension,
      targetType: qualityIssues.targetType,
      targetId: qualityIssues.targetId,
      exempted: qualityIssues.exempted,
      exemptedBy: qualityIssues.exemptedBy,
      exemptedAt: qualityIssues.exemptedAt,
      exemptReason: qualityIssues.exemptReason,
    })
    .from(qualityIssues)
    .where(and(...lifecycleScope, inArray(qualityIssues.stage, [...touchedStages])))
  const replacing = priorRows.filter((row) => ownedByThisRun(row.checker))
  const preservedExemptions = replacing.filter((row) => row.exempted === 1)

  // 3. 清掉本 run 要替换的行（按主键删除，所以别的生产者
  //    即使写过同一阶段也不会被误伤），然后落库。
  if (replacing.length > 0) {
    await db.delete(qualityIssues).where(inArray(qualityIssues.id, replacing.map((row) => row.id)))
  }
  // 被清理行所在的阶段也要重算：本轮没再产出该阶段行，旧门禁计数才会跟着归零而不是留旧值。
  for (const row of replacing) touchedStages.add(row.stage as Stage)

  const now = Date.now()
  const released = isReleasedForDeletion(runId)
  for (const issue of released ? [] : allIssues) {
    await db.insert(qualityIssues).values({
      runId: issue.runId,
      episodeIdx: issue.episodeIdx,
      stage: issue.stage,
      checker: issue.checker,
      dimension: issue.dimension,
      severity: issue.severity,
      checkType: issue.checkType,
      targetType: issue.targetType ?? null,
      targetId: issue.targetId ?? null,
      evidence: JSON.stringify(issue.evidence),
      suggestion: issue.suggestion ?? null,
      createdAt: now,
    })
  }

  // 4. 问题本次仍复现才接回裁定；没复现就没有要豁免的对象，更新自然落空。
  //    豁免时间沿用首次裁定的取值，重跑不改写留痕。
  for (const saved of preservedExemptions) {
    await db
      .update(qualityIssues)
      .set({
        exempted: 1,
        exemptedBy: saved.exemptedBy,
        exemptedAt: saved.exemptedAt,
        exemptReason: saved.exemptReason,
      })
      .where(and(
        ...lifecycleScope,
        eq(qualityIssues.stage, saved.stage),
        eq(qualityIssues.checker, saved.checker),
        eq(qualityIssues.dimension, saved.dimension),
        saved.targetType === null ? isNull(qualityIssues.targetType) : eq(qualityIssues.targetType, saved.targetType),
        saved.targetId === null ? isNull(qualityIssues.targetId) : eq(qualityIssues.targetId, saved.targetId),
      ))
  }

  // 5. 门禁状态只有一处推导：与豁免 / 取消豁免端点共用 reevaluateGate，以刚落的测量行为依据；
  //    重跑路径另算一份会把已豁免的阶段写回失败，两套口径也会随豁免规则演进漂移。入参阶段最后算
  //    并作为返回值，其余被本轮写入或清理过的阶段顺带刷新，使每行问题只由所属阶段的门禁计一次。
  for (const touched of touchedStages) {
    if (touched === stage) continue
    await reevaluateGate(runId, episodeIdx, touched)
  }
  return reevaluateGate(runId, episodeIdx, stage)
}
