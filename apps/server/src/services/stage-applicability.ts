/**
 * 质量门禁的适用阶段：按本 run 实际产出的产物类型推导。
 *
 * 五阶段原样全跑时，只合成成片的模板（素材混剪）也会去查项目内容版本，查不到就判
 * blocking「尚未生成大纲」——可该模板根本不产大纲，属于假红。判定口径与右栏卡片规划一致：
 *   - 有文本产物 → 大纲 / 分集（内容版本、分集连续性台账）
 *   - 有图像或视频产物 → 分场（执行快照覆盖）
 *   - 有字幕或配音产物 → 台词（字幕对齐）
 *   - 有合成成片 → 成片（成片核验、交付认证、评分、一致性）
 *
 * 动作来源优先取本 run 已产出的步骤，其次取 run 快照里模板声明的动作（步骤还没跑起来时），
 * 两者都取不到才全量放开——宁可多查，也不要把用户需要的阶段藏掉。
 */
import { and, eq, inArray } from 'drizzle-orm'
import { db } from '../db/index.js'
import { pipelineRuns, pipelineSteps } from '../db/schema.js'
import type { Stage } from './stage-check.js'

const STAGE_ORDER: Stage[] = ['outline', 'episode', 'scene', 'dialogue', 'final']

type Capability = 'text' | 'visual' | 'voice' | 'final'

/**
 * 动作键 → 产物能力。新增动作时必须补进对应分组，否则引用它的模板会被判成
 * 「不产该类产物」，对应的门禁阶段就被裁掉了。
 */
const ACTION_CAPS: Record<string, readonly Capability[]> = {
  ai_text: ['text'],
  text_split: ['text'],
  adapt_audit: ['text'],
  manual_ingest: ['text'],
  publication_ingest: ['text'],
  ai_image: ['visual'],
  image_analyze: ['visual'],
  ai_video: ['visual'],
  video_analyze: ['visual'],
  subtitle: ['voice'],
  dialogue_subtitle: ['voice'],
  tts: ['voice'],
  ffmpeg_merge: ['final'],
}

/** 已执行到产出的步骤状态；等人工闸的步骤资产已落库，同样算产出 */
const PRODUCED_STATUSES = ['succeeded', 'waiting_input']

function capsOf(actions: readonly string[]): Set<Capability> {
  const caps = new Set<Capability>()
  for (const action of actions) {
    for (const cap of ACTION_CAPS[action] ?? []) caps.add(cap)
  }
  return caps
}

function stagesOf(caps: Set<Capability>): Stage[] {
  const stages: Stage[] = []
  if (caps.has('text')) stages.push('outline', 'episode')
  if (caps.has('visual')) stages.push('scene')
  if (caps.has('voice')) stages.push('dialogue')
  if (caps.has('final')) stages.push('final')
  return stages
}

/** run 快照里模板声明的步骤动作（快照缺失或损坏 → 空数组） */
async function declaredActions(runId: number): Promise<string[]> {
  const [run] = await db
    .select({ snapshot: pipelineRuns.templateSnapshot })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, runId))
    .limit(1)

  if (!run?.snapshot) return []
  try {
    const parsed = JSON.parse(run.snapshot) as { steps?: unknown }
    if (!Array.isArray(parsed.steps)) return []
    return parsed.steps.map((step) => {
      const action = (step as { action?: unknown } | null)?.action
      return typeof action === 'string' ? action : ''
    })
  } catch {
    return []
  }
}

/** 本 run 适用的门禁阶段（按流水线顺序） */
export async function applicableStagesOf(runId: number): Promise<Stage[]> {
  const produced = await db
    .select({ action: pipelineSteps.actionKey })
    .from(pipelineSteps)
    .where(and(eq(pipelineSteps.runId, runId), inArray(pipelineSteps.status, PRODUCED_STATUSES)))

  const fromProduced = stagesOf(capsOf(produced.map((row) => row.action)))
  if (fromProduced.length > 0) return fromProduced

  const fromDeclared = stagesOf(capsOf(await declaredActions(runId)))
  return fromDeclared.length > 0 ? fromDeclared : STAGE_ORDER
}
