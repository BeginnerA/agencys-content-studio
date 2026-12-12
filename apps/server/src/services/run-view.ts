/**
 * Run 视图投影与剧集联动回写（REST 层共用；自 routes/runs.ts 迁入以守住路由文件行数红线）。
 * 与 toBatchView 同一约定：视图形状属服务层单一真源，路由只做装配。
 */
import { pipelineRuns } from '../db/schema'
import { mapRunToEpisode } from './series'
import { parseJsonColumnOrText } from './json-column'

/** run 行 → REST 视图（templateVersion 从模板快照解出；JSON 列归一为对象/文本） */
export function toRunView(r: typeof pipelineRuns.$inferSelect): Record<string, unknown> {
  let templateVersion: number | undefined
  if (r.templateSnapshot) {
    try {
      templateVersion = (JSON.parse(r.templateSnapshot) as { version?: number }).version
    } catch {
      templateVersion = undefined
    }
  }
  return {
    id: r.id,
    projectId: r.projectId,
    templateKey: r.templateKey,
    templateVersion,
    batchId: r.batchId,
    batchSeq: r.batchSeq,
    resumedFromRunId: r.resumedFromRunId,
    // 链归属：专业端据此判断该 run 属于哪条编排链、哪一段，并在续跑后随会话互认
    workflowId: r.workflowId ?? null,
    workflowSeq: r.workflowSeq ?? null,
    chainKind: r.chainKind ?? null,
    status: r.status,
    currentStepKey: r.currentStepKey,
    input: parseJsonColumnOrText(r.input),
    summary: parseJsonColumnOrText(r.summary),
    error: r.error,
    startedAt: r.startedAt,
    completedAt: r.completedAt,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }
}

/** 剧集联动（后置回写；宽容降级：任何异常不阻断 run 启动） */
export async function linkEpisode(projectId: number, inputJson: string | null, runId: number): Promise<void> {
  try {
    const epNum = (JSON.parse(inputJson ?? '{}') as { episode_number?: unknown }).episode_number
    await mapRunToEpisode(projectId, epNum, runId)
  } catch {
    /* 宽容跳过 */
  }
}
