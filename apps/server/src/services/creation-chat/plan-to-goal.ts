/**
 * 把模型仍以 kind:'plan' 交付的方案文本转成自主循环目标描述：
 * 目标内逐字带上方案正文与脚本/台词/分镜摘要，并明确要求按给定方案执行，不再重新规划。
 */
import type { CreationPlan } from './contract'

export function buildPlanExecutionGoal(message: string, plan: CreationPlan): string {
  const lines = plan.lines
    .map((l) => `${l.id}${l.speaker ? `[${l.speaker}]` : ''}：${l.text}`)
    .join('\n')
  const shots = plan.shots
    .map((s) => `${s.id}（${s.duration}s）：${s.image_prompt}`)
    .join('\n')
  return [
    '按以下给定方案直接调用工具完成制作并交付成片，不要重新规划或改写方案结构。',
    `方案标题：${plan.title}`,
    `方案说明：${message.trim()}`,
    `脚本：\n${plan.script}`,
    `台词：\n${lines}`,
    `分镜：\n${shots}`,
    '任务完成时不再调用工具，按直接执行模式输出 delivery（asset_ids 只能填本轮工具真实返回过的资产编号）。',
  ].join('\n\n')
}
