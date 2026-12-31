/**
 * 画布创作 Agent 运行时契约：请求体 schema、步数与等待上限、轮次状态枚举与领域错误。
 */
import { z } from 'zod'

/**
 * 单轮对话允许的最大工具调用步数：不是画布节点上限——每次工具调用（建节点、连线、查状态、
 * 执行、等待等）各计 1 步，到顶只收口本轮轮次，画布上已落地的节点与连线全部保留，
 * 用户回复「继续」即可在新的轮次接着做。
 */
export const CANVAS_AGENT_MAX_STEPS = 60

export function canvasAgentStepLimitMessage(): string {
  return `本轮工具调用步数已达上限（${CANVAS_AGENT_MAX_STEPS} 步），已完成的画布改动均已保留；回复「继续」可接着完成剩余部分`
}

/** wait_nodes 单次等待的缺省秒数与上限：工具说明与执行期共用同一对数字 */
export const CANVAS_AGENT_WAIT_DEFAULT_SECONDS = 90
export const CANVAS_AGENT_WAIT_MAX_SECONDS = 600

/** wait_nodes 轮询间隔（毫秒）：任务状态由执行侧写库，短轮询足够且开销低 */
export const CANVAS_AGENT_WAIT_POLL_MS = 800

const requestKeySchema = z.string().min(6).max(120).regex(/^[a-zA-Z0-9_-]+$/)

export const canvasAgentTurnSchema = z.object({
  content: z.string().trim().min(1).max(6000),
  requestKey: requestKeySchema,
}).strict()

export const canvasAgentConfirmSchema = z.object({
  callId: z.string().min(1).max(120),
  approved: z.boolean(),
}).strict()

/** 活动态：同时只允许一条（发起下一轮前被并发闸拦下）；等待用户确认执行也算活动态 */
export const CANVAS_AGENT_ACTIVE_STATUSES = ['queued', 'running', 'awaiting_confirmation'] as const

export function isActiveCanvasAgentTurnStatus(status: string): boolean {
  return (CANVAS_AGENT_ACTIVE_STATUSES as readonly string[]).includes(status)
}

/** 领域错误：路由层按 code/status 输出统一 JSON 错误响应 */
export class CanvasAgentError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
  ) {
    super(message)
    this.name = 'CanvasAgentError'
  }
}
