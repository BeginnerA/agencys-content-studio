/**
 * Stage-check: multi-stage quality check orchestration service.
 *
 * Runs deterministic quality checks at five pipeline stages (outline → episode →
 * scene → dialogue → final). Each stage has one or more checkers that inspect
 * database state and produce quality issues. Issues are persisted to the
 * quality_issues table, and a gate summary is upserted into quality_gates.
 *
 * Not every run reaches every stage: a topic list never has a scene, a montage
 * never has an outline. `applicableStagesOf` 报告本 run 有哪些阶段存在可校验对象，
 * 调用方据此裁剪阶段集合——没有对象的阶段既不出现在界面上，也不产出结论。
 *
 * Checkers that depend on external services (QC, delivery-cert, quality-scoring)
 * are connected through adapter functions in stage-check-adapters.ts.
 */

import { and, count, eq, inArray, isNull, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import {
  assets,
  characters,
  contentContinuityRecords,
  execSnapshots,
  qualityGates,
  qualityIssues,
  reviewFindings,
} from '../db/schema.js'

// ─── Shared type definitions ────────────────────────────────────────────────
// These types are imported by the adapter layer and the gate
// evaluation service that together complete the quality-check pipeline.

export type Stage = 'outline' | 'episode' | 'scene' | 'dialogue' | 'final'
export type Severity = 'blocking' | 'warning' | 'info'
export type CheckType = 'deterministic' | 'subjective'

/** Input shape for writing a single quality issue row. */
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

/** Snapshot of a single stage gate after evaluation. */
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

/** Internal contract that every stage checker must satisfy. */
interface StageChecker {
  stage: Stage
  name: string
  dimension: string
  severity: Severity
  checkType: CheckType
  check: (runId: number, episodeIdx: number) => Promise<QualityIssueInput[]>
}

// ─── Deterministic checkers ─────────────────────────────────────────────────
// These read database state directly and need no external adapter.

/**
 * Outline → content.completeness
 *
 * Verifies that this run wrote at least one non-empty text asset. 判据只看本 run：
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
 * Looks at entry-type continuity records for this run and episode. If fewer
 * than 80 % of them carry the 'confirmed' status, a blocking issue is raised
 * because downstream stages depend on a stable continuity baseline.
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

  // No entry records at all → nothing to confirm; skip silently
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
 * Ensures at least one execution snapshot exists for this run. Snapshots
 * freeze the exact inputs of every generation step, so their absence means
 * downstream reproducibility checks have nothing to anchor on.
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

// ─── Adapter-backed checkers ─────────────────────────────────────────────────
// The following checkers delegate to external services through adapter functions
// that translate domain-specific reports into the unified QualityIssueInput shape.

/**
 * Dialogue → qc.subtitle_alignment
 *
 * Delegates to the QC adapter to verify subtitle timing alignment.
 * Only subtitle-related issues from the QC report are returned.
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
 * Checks the review_findings table for unresolved issues. Findings whose
 * status is neither 'verified' nor 'dismissed' are considered open and
 * produce a warning-level issue.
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
 * Delegates to the QC adapter for the overall quality-control verdict.
 * When QC cannot run (no final video or run not found), emits a single
 * blocking issue explaining why the verdict is unavailable.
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
 * Delegates to the delivery-certification adapter to verify that the
 * episode meets delivery requirements (format, bitrate, codecs, etc.).
 * When no delivery package exists, returns an empty array (the absence
 * of a package is not itself a blocking issue at this stage).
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
 * Delegates to the quality-scoring adapter to check that each dimension
 * of the quality score meets the minimum threshold (0.7).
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
 * Reads persisted per-character consistency results (written by the
 * consistency-eval service; this checker never calls a model). Absence of
 * any evaluation is reported as an info issue — a result that was never
 * measured must not read as a pass.
 *
 * Per-entity mapping (score is a 0–10 mean, normalized by /10):
 *   null   → info  (unevaluable; persisted note carried into evidence)
 *   < 0.5  → blocking
 *   < 0.7  → warning
 *   ≥ 0.7  → no issue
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

// ─── Checker registry ───────────────────────────────────────────────────────
// Ordered by stage progression. Multiple checkers can target the same stage;
// they all run when that stage is evaluated.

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
  },
  {
    stage: 'final',
    name: 'delivery.cert',
    dimension: 'delivery.cert',
    severity: 'blocking',
    checkType: 'subjective',
    check: checkDeliveryCert,
  },
  {
    stage: 'final',
    name: 'quality.score',
    dimension: 'quality.score',
    severity: 'warning',
    checkType: 'subjective',
    check: checkQualityScore,
  },
  {
    // Registered severity describes the checker family; per-issue severity is
    // derived dynamically from each persisted score (info / warning / blocking).
    stage: 'final',
    name: 'character.consistency',
    dimension: 'consistency',
    severity: 'warning',
    checkType: 'subjective',
    check: checkCharacterConsistency,
  },
]

// ─── Orchestration functions ────────────────────────────────────────────────

/** Stage order used for sequential iteration. */
const STAGE_ORDER: Stage[] = ['outline', 'episode', 'scene', 'dialogue', 'final']

// ─── Stage applicability ─────────────────────────────────────────────────────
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

/**
 * Run the given stages sequentially for a run and episode (defaults to all five).
 * Callers that know which stages have a checkable object (see applicableStagesOf)
 * pass a narrower list so unrelated stages are neither checked nor persisted.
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
 * Run every checker registered for a single stage, persist the resulting
 * issues, and upsert the gate summary.
 *
 * Steps:
 *  1. Execute each checker's `check` function and collect issues.
 *  2. Delete any previously recorded issues for this (run, episode, stage).
 *  3. Insert the freshly produced issues into quality_issues.
 *  4. Count blocking / warning issues and derive the gate status.
 *  5. Upsert the gate row into quality_gates (unique on run + episode + stage).
 */
export async function runStage(
  runId: number,
  episodeIdx: number,
  stage: Stage,
): Promise<GateStatus> {
  const stageCheckers = CHECKERS.filter((c) => c.stage === stage)

  // 1. Collect issues from every checker
  const allIssues: QualityIssueInput[] = []
  for (const checker of stageCheckers) {
    const issues = await checker.check(runId, episodeIdx)
    allIssues.push(...issues)
  }

  // 2. Clear previous issues for this stage so we don't accumulate duplicates
  await db
    .delete(qualityIssues)
    .where(
      and(
        eq(qualityIssues.runId, runId),
        eq(qualityIssues.episodeIdx, episodeIdx),
        eq(qualityIssues.stage, stage),
        eq(qualityIssues.lifecycle, 'measurement'),
      ),
    )

  // 3. Persist new issues
  const now = Date.now()
  for (const issue of allIssues) {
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

  // 4. Evaluate gate status from the persisted issues
  const blockingCount = allIssues.filter((i) => i.severity === 'blocking').length
  const warningCount = allIssues.filter((i) => i.severity === 'warning').length
  // Exempt counting is handled by the gate-eval service when人工豁免 is applied;
  // at check time no issues are exempt yet.
  const exemptCount = 0

  const gateStatus: GateStatus['status'] = blockingCount > 0 ? 'fail' : 'pass'

  // 5. Upsert gate row — one row per (runId, episodeIdx, stage)
  await db.insert(qualityGates).values({
    runId,
    episodeIdx,
    stage,
    status: gateStatus,
    blockingCount,
    warningCount,
    exemptCount,
    checkedAt: now,
  }).onConflictDoUpdate({
    target: [qualityGates.runId, qualityGates.episodeIdx, qualityGates.stage],
    set: {
      status: gateStatus,
      blockingCount,
      warningCount,
      exemptCount,
      checkedAt: now,
    },
  })

  return {
    runId,
    episodeIdx,
    stage,
    status: gateStatus,
    blockingCount,
    warningCount,
    exemptCount,
    checkedAt: now,
  }
}
