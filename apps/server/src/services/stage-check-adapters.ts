/**
 * Stage-check 适配器：把 QC 报告、交付包认证报告和
 * 质量评分转换成 stage-check 编排流水线消费的
 * 统一 QualityIssueInput 格式。
 *
 * 每个适配器都是纯映射函数（不写数据库），负责把
 * 各领域的检查结果翻译成共享的问题形状。
 */

import type { QcReport, QcCheck, QcCheckKey } from './qc/types.js'
import type { DeliveryCert, CertCheck } from './delivery-cert/types.js'
import { scoreQuality } from './eval-quality.js'
import type { QualityIssueInput, Stage } from './stage-check.js'

// ─── QC 检查键 → 阶段映射 ─────────────────────────────────────────────────────
// 对话阶段的检查都与时间轴 / 时长 / 字幕相关；
// 其余一律归入 final 阶段。

/**
 * 时间轴/时长/字幕类检查键归对白阶段，其余归末段。清单类型钉在 QC 的检查键目录上：
 * 改名或增删键时这里编译期就断，不会出现「质检改了键名、阶段分派静默落到末段」的漂移。
 */
const DIALOGUE_QC_KEYS: ReadonlySet<QcCheckKey> = new Set<QcCheckKey>([
  'duration_vs_timeline',
  'timeline_source',
  'shot_duration_applied',
  'subtitle_alignment_present',
  'rework_receipt_consistency',
])

function qcKeyToStage(key: QcCheckKey): Stage {
  return DIALOGUE_QC_KEYS.has(key) ? 'dialogue' : 'final'
}

// ─── 会产出问题的 QC 状态 ─────────────────────────────────────────────────────

const QC_ISSUE_STATUSES: ReadonlySet<string> = new Set(['failed', 'stale', 'not_tested'])

// ─── adaptQcToIssues ─────────────────────────────────────────────────────────

/**
 * 把 QcReport 转换成 QualityIssueInput 记录。
 * 只有状态不通过（failed / stale / not_tested）的检查会
 * 被产出；passed 与 not_applicable 的检查静默跳过。
 */
export function adaptQcToIssues(
  runId: number,
  episodeIdx: number,
  report: QcReport,
): QualityIssueInput[] {
  const issues: QualityIssueInput[] = []

  for (const check of report.checks) {
    if (!QC_ISSUE_STATUSES.has(check.status)) continue

    issues.push({
      runId,
      episodeIdx,
      stage: qcKeyToStage(check.key),
      checker: `qc.${check.key}`,
      dimension: 'technical',
      severity: check.status === 'failed' ? 'blocking' : 'warning',
      checkType: check.evidenceType === 'manual_review' ? 'subjective' : 'deterministic',
      targetType: 'asset',
      targetId: String(report.finalAssetId),
      evidence: {
        key: check.key,
        status: check.status,
        value: check.value ?? null,
        reason: check.reason ?? null,
      },
      suggestion: check.reason,
    })
  }

  return issues
}

// ─── 会产出问题的认证状态 ─────────────────────────────────────────────────────

const CERT_ISSUE_STATUSES: ReadonlySet<string> = new Set(['failed', 'stale'])

// ─── adaptCertToIssues ───────────────────────────────────────────────────────

/**
 * 把 DeliveryCert 转换成 QualityIssueInput 记录。
 * 只产出状态为 failed 或 stale 的检查。
 */
export function adaptCertToIssues(
  runId: number,
  episodeIdx: number,
  cert: DeliveryCert,
): QualityIssueInput[] {
  const issues: QualityIssueInput[] = []

  for (const check of cert.checks) {
    if (!CERT_ISSUE_STATUSES.has(check.status)) continue

    issues.push({
      runId,
      episodeIdx,
      stage: 'final',
      checker: `delivery.${check.key}`,
      dimension: 'delivery',
      severity: 'blocking',
      checkType: check.evidenceType === 'manual_review' ? 'subjective' : 'deterministic',
      targetType: 'asset',
      targetId: cert.packageAssetId ? String(cert.packageAssetId) : undefined,
      evidence: {
        key: check.key,
        status: check.status,
        value: check.value ?? null,
        reason: check.reason ?? null,
      },
      suggestion: check.reason,
    })
  }

  return issues
}

// ─── 评分阈值 ────────────────────────────────────────────────────────────────

const SCORE_THRESHOLD = 0.7

// ─── adaptScoreToIssues ──────────────────────────────────────────────────────

/**
 * 调用 scoreQuality，把低于阈值的每个维度
 * 转换成一条 QualityIssueInput 记录。
 */
export async function adaptScoreToIssues(
  runId: number,
  episodeIdx: number,
): Promise<QualityIssueInput[]> {
  const result = await scoreQuality({ runId, episodeIdx })
  const issues: QualityIssueInput[] = []

  if (result.citationScore !== null && result.citationScore < SCORE_THRESHOLD) {
    issues.push({
      runId,
      episodeIdx,
      stage: 'final',
      checker: 'quality.citation',
      dimension: 'citation',
      severity: 'warning',
      checkType: 'subjective',
      evidence: { score: result.citationScore, threshold: SCORE_THRESHOLD },
      suggestion: '引文完整度不足：部分执行输入缺少版本指针',
    })
  }

  if (result.consistencyScore !== null && result.consistencyScore < SCORE_THRESHOLD) {
    issues.push({
      runId,
      episodeIdx,
      stage: 'final',
      checker: 'quality.consistency',
      dimension: 'consistency',
      severity: 'warning',
      checkType: 'subjective',
      evidence: { score: result.consistencyScore, threshold: SCORE_THRESHOLD },
      suggestion: '角色一致性不足：引用的实体版本存在不稳定状态',
    })
  }

  if (result.coherenceScore !== null && result.coherenceScore < SCORE_THRESHOLD) {
    issues.push({
      runId,
      episodeIdx,
      stage: 'final',
      checker: 'quality.coherence',
      dimension: 'coherence',
      severity: 'warning',
      checkType: 'subjective',
      evidence: { score: result.coherenceScore, threshold: SCORE_THRESHOLD },
      suggestion: '剧情连贯度不足：连续性台账中上下文记录未充分确认',
    })
  }

  if (result.costScore !== null && result.costScore < SCORE_THRESHOLD) {
    issues.push({
      runId,
      episodeIdx,
      stage: 'final',
      checker: 'quality.cost',
      dimension: 'cost',
      severity: 'info',
      checkType: 'deterministic',
      evidence: { score: result.costScore, threshold: SCORE_THRESHOLD },
      suggestion: '费用效率不足：部分用量记录缺少计价信息',
    })
  }

  return issues
}
