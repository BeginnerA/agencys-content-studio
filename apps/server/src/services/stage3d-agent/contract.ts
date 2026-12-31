/**
 * 导演台 Agent 运行时契约：请求体 schema、步数上限、轮次状态枚举与领域错误。
 */
import { z } from 'zod'

/**
 * 单轮对话允许的最大工具调用步数：每次工具调用各计 1 步，到顶只收口本轮轮次，
 * 舞台上已落库的角色、机位与环境改动全部保留，用户回复「继续」即可在新的轮次接着做。
 */
export const STAGE3D_AGENT_MAX_STEPS = 60

export function stage3dAgentStepLimitMessage(): string {
  return `本轮工具调用步数已达上限（${STAGE3D_AGENT_MAX_STEPS} 步），已完成的舞台改动均已保存；回复「继续」可接着完成剩余部分`
}

const requestKeySchema = z.string().min(6).max(120).regex(/^[a-zA-Z0-9_-]+$/)

export const stage3dAgentTurnSchema = z.object({
  content: z.string().trim().min(1).max(6000),
  requestKey: requestKeySchema,
}).strict()

/** 活动态：同一舞台同时只允许一条（发起下一轮前被并发闸拦下） */
export const STAGE3D_AGENT_ACTIVE_STATUSES = ['queued', 'running'] as const

export function isActiveStage3dAgentTurnStatus(status: string): boolean {
  return (STAGE3D_AGENT_ACTIVE_STATUSES as readonly string[]).includes(status)
}

/** 领域错误：路由层按 code/status 输出统一 JSON 错误响应 */
export class Stage3dAgentError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
  ) {
    super(message)
    this.name = 'Stage3dAgentError'
  }
}
