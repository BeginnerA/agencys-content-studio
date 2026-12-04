/**
 * 闸门评估服务——管理质量问题的豁免，并
 * 重新评估各阶段闸门的状态。
 *
 * 一条闸门汇总的是：给定 (run, episode, stage) 组合的全部阻断级问题
 * 是否已解决或已豁免。操作员可以豁免单条阻断级
 * 问题（附原因）并撤销豁免；每次变更都会触发一次
 * 全量重评估，保证闸门行始终反映当前状态。
 */

import { and, eq } from 'drizzle-orm'
import { db } from '../db/index.js'
import { qualityGates, qualityIssues, type QualityIssue } from '../db/schema.js'
import type { GateStatus, Stage } from './stage-check.js'

// ─── 对外 API ─────────────────────────────────────────────────────────────────

/**
 * 豁免一条阻断级质量问题，使其不再卡住闸门。
 *
 * 校验该问题存在、严重级为 blocking、且尚未被豁免。
 * 更新问题行之后会重评估其所属闸门，
 * 并返回新的 GateStatus。
 */
export async function exemptIssue(
  issueId: number,
  operator: string,
  reason: string,
): Promise<GateStatus> {
  const issue = await lookupIssue(issueId)

  if (issue.severity !== 'blocking') {
    throw new Error(`Issue ${issueId} is not blocking (severity=${issue.severity}); only blocking issues can be exempted`)
  }

  if (issue.exempted === 1) {
    throw new Error(`Issue ${issueId} is already exempted`)
  }

  await db
    .update(qualityIssues)
    .set({
      exempted: 1,
      exemptedBy: operator,
      exemptedAt: Date.now(),
      exemptReason: reason,
    })
    .where(eq(qualityIssues.id, issueId))

  return reevaluateGate(issue.runId, issue.episodeIdx, issue.stage as Stage)
}

/**
 * 撤销此前授予的豁免，恢复该问题对闸门的阻断效力。
 * 校验该问题存在且当前处于豁免状态。
 */
export async function unexemptIssue(issueId: number): Promise<GateStatus> {
  const issue = await lookupIssue(issueId)

  if (issue.exempted !== 1) {
    throw new Error(`Issue ${issueId} is not currently exempted; nothing to revoke`)
  }

  await db
    .update(qualityIssues)
    .set({
      exempted: 0,
      exemptedBy: null,
      exemptedAt: null,
      exemptReason: null,
    })
    .where(eq(qualityIssues.id, issueId))

  return reevaluateGate(issue.runId, issue.episodeIdx, issue.stage as Stage)
}

/**
 * 为单个 (run, episode, stage) 组合重算闸门状态。
 *
 * 统计 blocking / warning / 已豁免的问题，推导聚合状态，
 * 并 upsert quality_gates 行，使其始终与底层
 * 问题保持同步。返回新的 GateStatus。
 */
export async function reevaluateGate(
  runId: number,
  episodeIdx: number,
  stage: Stage,
): Promise<GateStatus> {
  const rows = await db
    .select()
    .from(qualityIssues)
    .where(
      and(
        eq(qualityIssues.runId, runId),
        eq(qualityIssues.episodeIdx, episodeIdx),
        eq(qualityIssues.stage, stage),
      ),
    )

  const blockingIssues = rows.filter((r) => r.severity === 'blocking')
  const unexemptedBlocking = blockingIssues.filter((r) => r.exempted !== 1)
  const exemptedBlocking = blockingIssues.filter((r) => r.exempted === 1)
  const warnings = rows.filter((r) => r.severity === 'warning')

  const status: GateStatus['status'] =
    unexemptedBlocking.length > 0
      ? 'fail'
      : exemptedBlocking.length > 0
        ? 'exempt'
        : 'pass'

  const gateRow = {
    runId,
    episodeIdx,
    stage,
    status,
    blockingCount: blockingIssues.length,
    warningCount: warnings.length,
    exemptCount: exemptedBlocking.length,
    checkedAt: Date.now(),
  }

  await db
    .insert(qualityGates)
    .values(gateRow)
    .onConflictDoUpdate({
      target: [qualityGates.runId, qualityGates.episodeIdx, qualityGates.stage],
      set: {
        status: gateRow.status,
        blockingCount: gateRow.blockingCount,
        warningCount: gateRow.warningCount,
        exemptCount: gateRow.exemptCount,
        checkedAt: gateRow.checkedAt,
      },
    })

  return gateRow
}

// ─── 内部辅助 ─────────────────────────────────────────────────────────────────

/**
 * 按主键取单条质量问题，不存在时抛错。
 *
 * 豁免只对闸门真正统计的行有意义，而闸门
 * 汇总只由本轮测量行构成。持久
 * 结论行自带独立的驳回流程，所以针对结论行的豁免请求
 * 必须失败，而不是悄悄改掉一条没有闸门读的行。
 */
async function lookupIssue(issueId: number): Promise<QualityIssue> {
  const matches = await db
    .select()
    .from(qualityIssues)
    .where(
      and(
        eq(qualityIssues.id, issueId),
        eq(qualityIssues.lifecycle, 'measurement'),
      ),
    )
    .limit(1)

  const issue = matches[0]
  if (!issue) {
    throw new Error(`Quality issue ${issueId} not found as a current-round measurement issue; only gate measurements can be exempted`)
  }

  return issue
}
