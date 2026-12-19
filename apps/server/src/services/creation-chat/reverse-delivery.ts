/**
 * 只反推、不投产的确定性交付：
 * - 提示词/文案/分镜诉求在规划期直接复用已有反推解析产物（图片多模态反推 / 视频时间轴解析），不再进入工具循环或建 run；
 * - 渲染一份确定性提示词包文本资产（不调用模型、不排任何图片/视频/音频任务），并落一条 assistant 消息携带
 *   imageAnalysis / refsAnalysis 供前端反推成果卡渲染，会话回 draft 等用户决定是否据此再做同款成片。
 */
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { creationMessages, creationSessions, projects, type CreationSession } from '../../db/schema'
import { writeTextAsset } from '../storage'
import { CreationError, type ImageAnalysisEntry, type RefsAnalysisEntry } from './contract'
import { creationWrite } from './store'

export interface ReversePromptPackInput {
  imageAnalyses: ImageAnalysisEntry[]
  refsAnalyses: RefsAnalysisEntry[]
}

/** 确定性提示词包（纯函数）：只输出解析产物里真实存在的字段，不调用模型、不编造内容。 */
export function renderReversePromptPack(input: ReversePromptPackInput): string {
  const parts: string[] = [
    '# 反推提示词包',
    '',
    '> 本轮仅反推参考素材并交付提示词/文案，不生成视频，也不创建制作任务。',
    '',
  ]
  if (input.imageAnalyses.length) {
    parts.push('## 图片反推提示词', '')
    input.imageAnalyses.forEach((entry, i) => {
      parts.push(`### ${i + 1}. ${entry.name}`)
      if (entry.subject) parts.push(`- 主体：${entry.subject}`)
      if (entry.style) parts.push(`- 风格：${entry.style}`)
      if (entry.palette.length) parts.push(`- 主色板：${entry.palette.join(' / ')}`)
      parts.push(`- 正向提示词：${entry.imagePrompt}`)
      if (entry.negativePrompt) parts.push(`- 负向提示词：${entry.negativePrompt}`)
      parts.push('')
    })
  }
  if (input.refsAnalyses.length) {
    parts.push('## 参考视频反推', '')
    input.refsAnalyses.forEach((entry, i) => {
      parts.push(`### ${i + 1}. ${entry.name}（${entry.duration}s · ${entry.scenes.length} 段场景）`)
      for (const scene of entry.scenes) parts.push(`- [${scene.t.toFixed(1)}s] ${scene.desc}`)
      if (entry.transcript) parts.push(`- 可听内容：${entry.transcript}`)
      parts.push('')
    })
  }
  return parts.join('\n').trimEnd() + '\n'
}

export interface ReversePromptDeliveryInput {
  sessionId: number
  claimed: CreationSession
  imageAnalyses: ImageAnalysisEntry[]
  refsAnalyses: RefsAnalysisEntry[]
}

/** 交付只反推结果：提示词包落文本资产 + assistant 消息携反推产物；会话回 draft、不建 run、不排媒体任务。 */
export async function persistReversePromptDelivery(input: ReversePromptDeliveryInput): Promise<{ assetId: number }> {
  if (!input.imageAnalyses.length && !input.refsAnalyses.length) {
    throw new CreationError('reverse_analysis_unavailable', '参考反推未产出可交付提示词（当前模型不具备视觉理解或解析失败）；本轮未生成视频，也未创建制作任务，请检查视觉模型实例后重试', 422)
  }
  const pack = renderReversePromptPack({ imageAnalyses: input.imageAnalyses, refsAnalyses: input.refsAnalyses })
  const summary = `已从你上传的参考素材反推出可投产提示词包（见反推结果卡，可直接复制使用）。本轮未生成视频，也未创建制作任务。要我据此再规划一条成片，还是调整风格/主体后重新反推？`
  let assetId = 0
  await creationWrite(() => db.transaction(async (tx) => {
    const [project] = await tx.select().from(projects).where(and(eq(projects.id, input.claimed.projectId), isNull(projects.deletedAt)))
    if (!project) throw new CreationError('project_deleted', '项目已删除，规划结果未采纳', 409)
    const updated = await tx.update(creationSessions).set({
      status: 'draft', runId: null, plan: null, planHash: null, preflight: null, decision: null, decisionHash: null, error: null,
      planRevision: input.claimed.planRevision + 1, updatedAt: Date.now(),
    }).where(and(eq(creationSessions.id, input.sessionId), eq(creationSessions.status, 'planning'), eq(creationSessions.planRevision, input.claimed.planRevision))).returning()
    if (!updated.length) throw new CreationError('conflict', '会话版本已变化，旧回复未采纳', 409)
    const asset = await writeTextAsset(input.claimed.projectId, {
      name: '反推提示词包.md',
      content: pack,
      purpose: 'prompt_pack',
      runId: null,
      params: {
        source: 'reverse_prompt_only',
        sessionId: input.sessionId,
        imageCount: input.imageAnalyses.length,
        refsCount: input.refsAnalyses.length,
      },
      tags: ['反推提示词包'],
    }, tx)
    assetId = asset.id
    await tx.insert(creationMessages).values({
      sessionId: input.sessionId, role: 'assistant',
      content: summary,
      payload: JSON.stringify({
        kind: 'clarify',
        questions: ['据此反推提示词规划一条成片', '调整风格/主体后重新反推'],
        ...(input.imageAnalyses.length ? { imageAnalysis: input.imageAnalyses } : {}),
        ...(input.refsAnalyses.length ? { refsAnalysis: input.refsAnalyses } : {}),
        promptPackAssetId: asset.id,
      }),
      createdAt: Date.now(),
    })
  }))
  return { assetId }
}


/**
 * 纯文本/明确不出片诉求的确定性交付：本轮不动制作、零 run、零 gen_tasks、零媒体调用。
 * 只追加一条可见回复并回到原控制态；不触碰既有 plan/planHash/decision/decisionHash/preflight/planRevision，
 * 用户待确认方案与确认键保持有效（纯文本交付与方案确认是两件事）。
 */
export async function persistTextOnlyDelivery(
  id: number,
  claimed: CreationSession,
  kind: 'text_only' | 'declined_media',
): Promise<void> {
  const content =
    kind === 'text_only'
      ? '已识别为纯文本交付诉求（标题、简介、话题标签、文案、字幕稿等）：本轮只走文本交付，不调用图片/视频/配音生成，也不会创建制作任务。请补充要写的内容要点或参考素材后重试。'
      : '已识别到你明确不要生成视频/相册成片：本轮不会创建制作任务，也不会调用图片/视频/配音生成；如需改为纯文本交付（文案、字幕稿、标题简介等），直接说明即可。'
  const questions = kind === 'text_only' ? ['补充内容要点后再写', '上传参考素材后再写'] : ['改成只写文案', '补充素材后重做']
  await creationWrite(() =>
    db.transaction(async (tx) => {
      const [project] = await tx.select().from(projects).where(and(eq(projects.id, claimed.projectId), isNull(projects.deletedAt)))
      if (!project) throw new CreationError('project_deleted', '项目已删除，规划结果未采纳', 409)
      const updated = await tx
        .update(creationSessions)
        .set({
          status: claimed.status === 'ready' ? 'ready' : 'draft',
          runId: null,
          error: null,
          updatedAt: Date.now(),
        })
        .where(and(eq(creationSessions.id, id), eq(creationSessions.status, 'planning'), eq(creationSessions.planRevision, claimed.planRevision)))
        .returning()
      if (!updated.length) throw new CreationError('conflict', '会话版本已变化，旧回复未采纳', 409)
      await tx.insert(creationMessages).values({
        sessionId: id,
        role: 'assistant',
        content,
        payload: JSON.stringify({ kind: 'clarify', questions, textDelivery: kind }),
        createdAt: Date.now(),
      })
    }),
  )
}
