/**
 * 全量门禁触发后的清场规则（阶段行的保留与删除）。
 *
 * 门禁是「本轮测量」的快照，所以本次没执行的阶段要清场：模板改版前跑过的阶段行若留着，
 * 调用方会把与本运行无关的阶段当成当前结论。但删除范围不能裸按阶段名——成片质量核验按检查键
 * 把时长/字幕类发现派发到别的阶段，本轮末段执行刚写出的阻断行正好落在一个「本次不适用」的阶段上。
 * 整批删掉会让真实阻断在库里和门禁面板上同时消失（面板只渲染服务端下发的阶段集合），
 * 比留下一行过期红更坏。
 *
 * 因此清场判据是「阶段不适用 ∩ 这一行不是本轮写的」：本轮已执行检查器族**在本轮起点之后写下**的行
 * 保留，并按存活行重算所属阶段闸门（同阶段被清掉的遗留行不能继续留在计数里）；一个阶段既不适用、
 * 又没有存活测量行时，它的闸门行才随清场删除。检查器族集合取 stage-check 的注册表，
 * 此处不维护第二份清单。持久结论行属另一类生命周期，本模块一律不碰。
 *
 * 前缀命中不等于本轮产出：末段质检族声明为宽前缀，上一轮对白阶段检查器写下的行同样落在该前缀里。
 * 只看前缀会让那个不适用阶段的门禁行永远删不掉、永远显红（面板据此渲染阶段条，用户看到一条
 * 没有任何本轮来源的红）。归属看前缀，新旧看写入时刻——measurement 行每次执行都删后重插，
 * created_at 即该行的最后写入时刻，所以「前缀属于本轮族 且 created_at 不早于本轮起点」才是本轮产出。
 */
import { and, eq, inArray, notInArray } from 'drizzle-orm'
import { db } from '../db/index.js'
import { qualityGates, qualityIssues } from '../db/schema.js'
import { reevaluateGate } from './gate-eval.js'
import { familyOwnsChecker } from './checker-family.js'
import { applicableStagesOf, checkerFamiliesOf, STAGE_ORDER, type GateStatus, type Stage } from './stage-check.js'

/**
 * 清掉本次不适用阶段的遗留测量行与其闸门行，返回因保留行而存活、已按清理后行重算的阶段闸门。
 * 返回值要并进触发响应的闸门列表，否则保留下来的阻断没有对应的阶段条可渲染。
 * @param runStartedAt 本轮执行起点（必须在跑检查器之前取），用于分辨本轮产出与上一轮遗留。
 */
export async function pruneRetiredStageRows(
  runId: number,
  episodeIdx: number,
  stages: readonly Stage[],
  runStartedAt: number,
): Promise<GateStatus[]> {
  const stale = await db
    .select({
      id: qualityIssues.id,
      stage: qualityIssues.stage,
      checker: qualityIssues.checker,
      createdAt: qualityIssues.createdAt,
    })
    .from(qualityIssues)
    .where(
      and(
        eq(qualityIssues.runId, runId),
        eq(qualityIssues.episodeIdx, episodeIdx),
        eq(qualityIssues.lifecycle, 'measurement'),
        notInArray(qualityIssues.stage, [...stages]),
      ),
    )
  const families = checkerFamiliesOf(stages)
  const writtenThisRun = (row: { checker: string; createdAt: number }): boolean =>
    row.createdAt >= runStartedAt && familyOwnsChecker(families, row.checker)
  const dropped = stale.filter((row) => !writtenThisRun(row))
  if (dropped.length > 0) {
    await db.delete(qualityIssues).where(inArray(qualityIssues.id, dropped.map((row) => row.id)))
  }

  const keptStages = new Set<Stage>(stale.filter((row) => writtenThisRun(row)).map((row) => row.stage as Stage))
  const orphanGates = await db
    .select({ stage: qualityGates.stage })
    .from(qualityGates)
    .where(
      and(
        eq(qualityGates.runId, runId),
        eq(qualityGates.episodeIdx, episodeIdx),
        notInArray(qualityGates.stage, [...stages]),
      ),
    )
  const retired = orphanGates.map((row) => row.stage as Stage).filter((stage) => !keptStages.has(stage))
  if (retired.length > 0) {
    await db
      .delete(qualityGates)
      .where(
        and(
          eq(qualityGates.runId, runId),
          eq(qualityGates.episodeIdx, episodeIdx),
          inArray(qualityGates.stage, retired),
        ),
      )
  }

  // 保留行所在阶段的闸门按清理后的行重算：同阶段被清掉的遗留行不该再被计一次。
  return Promise.all(orderedStageUnion([...keptStages]).map((stage) => reevaluateGate(runId, episodeIdx, stage)))
}

/** 回显给调用方的阶段集合：本次适用阶段 ∪ 仍有测量行的阶段，顺序取流水线顺序。 */
export async function visibleStagesOf(runId: number, episodeIdx: number): Promise<Stage[]> {
  const applicable = await applicableStagesOf(runId, episodeIdx)
  const rows = await db
    .select({ stage: qualityIssues.stage })
    .from(qualityIssues)
    .where(
      and(
        eq(qualityIssues.runId, runId),
        eq(qualityIssues.episodeIdx, episodeIdx),
        eq(qualityIssues.lifecycle, 'measurement'),
      ),
    )
  return orderedStageUnion(applicable, [...new Set(rows.map((row) => row.stage as Stage))])
}

/**
 * 按流水线顺序回排任意带 stage 的响应条目（闸门列表与阶段集合同一口径）。
 * 阶段名不在流水线序内的历史行照原样排在末尾：排序不该顺手把数据删掉。
 */
export function orderByStage<T extends { stage: string }>(rows: readonly T[]): T[] {
  const seq = orderedStageUnion(rows.map((row) => row.stage as Stage))
  const known = seq.flatMap((stage) => rows.filter((row) => row.stage === stage))
  return [...known, ...rows.filter((row) => !seq.includes(row.stage as Stage))]
}

/** 阶段集合的唯一排序口径（流水线顺序），触发响应与只读端点共用，避免两处各排一次。 */
export function orderedStageUnion(...groups: ReadonlyArray<readonly Stage[]>): Stage[] {
  const seen = new Set<Stage>()
  for (const group of groups) for (const stage of group) seen.add(stage)
  return STAGE_ORDER.filter((stage) => seen.has(stage))
}
