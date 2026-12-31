/**
 * 画布创作 Agent 后台循环执行器：一轮用户消息 = 一条后台执行的 Agent 循环。
 * 循环状态快照（messages / rounds / steps）在每次模型响应与每个工具结果后写回
 * canvas_agent_turns.loop_state；工具调用一律经 executeCanvasTool 走既有画布服务。
 */
import { and, asc, eq, ne } from 'drizzle-orm'
import { db } from '../../db'
import { canvasAgentTurns } from '../../db/schema'
import { createLogger } from '../../logger'
import { resolveEndpoint } from '../../adapters/provider'
import { BudgetBlockedError, assertBudgetAllows } from '../budget'
import { recordLlmUsage } from '../usage'
import { findCanvas } from '../creation/canvas'
import {
  chatWithToolsStream,
  type ToolChannelEndpoint,
  type ToolChannelResponse,
} from '../creation-chat/agent-tool-channel'
import { executeCanvasTool, type CanvasToolContext, type CanvasToolResult } from './actions'
import { CANVAS_AGENT_MAX_STEPS, CanvasAgentError, canvasAgentStepLimitMessage } from './contract'
import { buildCanvasAgentMessages } from './context'
import { appendCanvasAgentEvent, emitCanvasAgentDelta } from './events'
import { canvasAgentWrite, finalizeTurnRow, saveLoopState, turnRow } from './store'
import { CANVAS_AGENT_TOOL_SCHEMAS, canvasAgentToolBrief, canvasAgentToolTitle } from './tools'

const log = createLogger('canvas-agent')

export interface ResolvedChannel extends ToolChannelEndpoint {
  providerKey: string
  vision?: boolean
}

export interface CanvasAgentDeps {
  /** 模型通道（探针可注入假实现）；缺省走流式真实通道 */
  chat?: typeof chatWithToolsStream
  /** 模型端点解析；缺省取 AI 配置默认 LLM 实例 */
  resolveEndpoint?: () => Promise<ResolvedChannel>
  /** 工具执行（探针可注入假实现避免真实付费与外部依赖） */
  executeTool?: (ctx: CanvasToolContext, name: string, args: Record<string, unknown>, callId: string) => Promise<CanvasToolResult>
}

export interface CanvasAgentLoopState {
  messages: Record<string, unknown>[]
  rounds: number
  steps: number
}

export const cancelled = new Set<number>()
export const aborts = new Map<number, AbortController>()
export const activeDone = new Map<number, Promise<void>>()

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function parseToolArgs(raw: string): Record<string, unknown> {
  if (!raw || !raw.trim()) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function parseLoopState(raw: string | null): CanvasAgentLoopState | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as CanvasAgentLoopState | null
    return parsed && Array.isArray(parsed.messages) ? parsed : null
  } catch {
    return null
  }
}

async function resolveDefaultChannel(): Promise<ResolvedChannel> {
  try {
    const ep = await resolveEndpoint('chat')
    if (!ep.model?.trim()) throw new Error('model')
    return {
      baseUrl: ep.baseUrl.replace(/\/+$/, ''),
      apiKey: ep.apiKey,
      model: ep.model,
      providerKey: ep.providerKey,
      vision: ep.extra?.vision === true,
    }
  } catch {
    throw new CanvasAgentError('missing_llm', '请在 AI 配置中启用 LLM 实例，并填写模型、端点和密钥', 422)
  }
}

async function budgetBlockMessage(projectId: number): Promise<string | null> {
  try {
    await assertBudgetAllows({ projectId })
    return null
  } catch (error) {
    if (error instanceof BudgetBlockedError) return error.message
    throw error
  }
}

async function completeTurn(turnId: number, canvasId: number, summary: string): Promise<void> {
  const changed = await finalizeTurnRow(turnId, { status: 'completed', summary, error: null })
  if (changed) await appendCanvasAgentEvent(turnId, canvasId, 'turn_finished', { status: 'completed' })
}

async function failTurn(turnId: number, canvasId: number, message: string): Promise<void> {
  const changed = await finalizeTurnRow(turnId, { status: 'failed', error: message })
  if (changed) await appendCanvasAgentEvent(turnId, canvasId, 'turn_finished', { status: 'failed', error: message })
}

/** 取消生效判定：内存标记或落库终态为 cancelled 都算（取消入口总会先把轮次收口为 cancelled） */
async function stopIfCancelled(turnId: number, canvasId: number): Promise<boolean> {
  if (!cancelled.has(turnId)) {
    const row = await turnRow(turnId)
    if (row?.status !== 'cancelled') return false
  }
  cancelled.delete(turnId)
  const changed = await finalizeTurnRow(turnId, { status: 'cancelled', error: '已取消' })
  if (changed) await appendCanvasAgentEvent(turnId, canvasId, 'turn_finished', { status: 'cancelled' })
  return true
}

export function launchCanvasAgentTurn(turnId: number, deps: CanvasAgentDeps = {}): Promise<void> {
  const existing = activeDone.get(turnId)
  if (existing) return existing
  const run = runLoop(turnId, deps)
  activeDone.set(turnId, run)
  void run
    .finally(() => {
      if (activeDone.get(turnId) === run) activeDone.delete(turnId)
    })
    .catch(() => {})
  return run
}

export async function runCanvasAgentTurn(turnId: number, deps: CanvasAgentDeps = {}): Promise<void> {
  await launchCanvasAgentTurn(turnId, deps)
}

async function runLoop(turnId: number, deps: CanvasAgentDeps): Promise<void> {
  let canvasId = 0
  try {
    const turn = await turnRow(turnId)
    if (!turn) return
    canvasId = turn.canvasId
    if (cancelled.has(turnId)) {
      await stopIfCancelled(turnId, canvasId)
      return
    }
    const now = Date.now()
    await canvasAgentWrite(() =>
      db
        .update(canvasAgentTurns)
        .set({ status: 'running', startedAt: turn.startedAt ?? now, updatedAt: now })
        .where(and(eq(canvasAgentTurns.id, turnId), eq(canvasAgentTurns.status, 'queued'))),
    )
    await appendCanvasAgentEvent(turnId, canvasId, 'turn_started', {})
    const canvas = await findCanvas(canvasId)
    if (!canvas) {
      await failTurn(turnId, canvasId, '画布不存在或已删除')
      return
    }
    const projectId = canvas.projectId
    let channel: ResolvedChannel
    try {
      channel = deps.resolveEndpoint ? await deps.resolveEndpoint() : await resolveDefaultChannel()
    } catch (error) {
      await failTurn(turnId, canvasId, error instanceof CanvasAgentError ? error.message : `模型端点不可用：${errMsg(error)}`)
      return
    }
    const chat = deps.chat ?? chatWithToolsStream
    const fresh = (await turnRow(turnId)) ?? turn
    let state = parseLoopState(fresh.loopState)
    if (!state) {
      const history = await db
        .select()
        .from(canvasAgentTurns)
        .where(and(eq(canvasAgentTurns.canvasId, canvasId), ne(canvasAgentTurns.id, turnId)))
        .orderBy(asc(canvasAgentTurns.id))
      const messages = await buildCanvasAgentMessages({ canvas, historyTurns: history, content: turn.userContent })
      state = { messages, rounds: 0, steps: 0 }
      await saveLoopState(turnId, JSON.stringify(state))
    }
    for (;;) {
      if (await stopIfCancelled(turnId, canvasId)) return
      if (state.steps >= CANVAS_AGENT_MAX_STEPS) {
        await failTurn(turnId, canvasId, canvasAgentStepLimitMessage())
        return
      }
      const blockedBeforeModel = await budgetBlockMessage(projectId)
      if (blockedBeforeModel) {
        await failTurn(turnId, canvasId, `预算阻断（模型请求前）：${blockedBeforeModel}`)
        return
      }
      const abort = new AbortController()
      aborts.set(turnId, abort)
      let response: ToolChannelResponse
      try {
        response = await chat(
          channel,
          state.messages,
          { tools: CANVAS_AGENT_TOOL_SCHEMAS, toolChoice: 'auto', temperature: 0.4, maxTokens: 64000, timeoutMs: 600_000 },
          (delta) => emitCanvasAgentDelta(canvasId, turnId, delta),
          abort.signal,
        )
      } catch (error) {
        if (await stopIfCancelled(turnId, canvasId)) return
        await failTurn(turnId, canvasId, `模型请求失败：${errMsg(error)}`)
        return
      } finally {
        aborts.delete(turnId)
      }
      state.rounds += 1
      if (response.usage) {
        try {
          await recordLlmUsage({
            projectId,
            runId: null,
            provider: channel.providerKey,
            model: channel.model,
            usage: response.usage,
          })
        } catch (error) {
          log.warn(`画布 Agent 用量记账失败（不阻断循环）：${errMsg(error)}`)
        }
      }
      const text = (response.content ?? '').trim()
      if (text) await appendCanvasAgentEvent(turnId, canvasId, 'narration', { text, round: state.rounds })
      if (response.toolCalls.length === 0) {
        if (!text) {
          await failTurn(turnId, canvasId, '模型没有返回有效内容，请重新发送')
          return
        }
        await completeTurn(turnId, canvasId, text)
        return
      }
      state.messages.push({
        role: 'assistant',
        content: response.content || null,
        // thinking 模式供应商要求下一轮把本轮推理内容原样带回，丢了会被 400 拒绝
        ...(typeof response.reasoningContent === 'string' ? { reasoning_content: response.reasoningContent } : {}),
        tool_calls: response.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: tc.arguments },
        })),
      })
      await saveLoopState(turnId, JSON.stringify(state))
      const toolCalls = response.toolCalls.map((tc) => ({ id: tc.id, name: tc.name, arguments: tc.arguments }))
      for (const tc of toolCalls) {
        if (await stopIfCancelled(turnId, canvasId)) return
        if (state.steps >= CANVAS_AGENT_MAX_STEPS) {
          await failTurn(turnId, canvasId, canvasAgentStepLimitMessage())
          return
        }
        const args = parseToolArgs(tc.arguments)
        const title = canvasAgentToolTitle(tc.name)
        const brief = canvasAgentToolBrief(tc.name, args)
        await appendCanvasAgentEvent(turnId, canvasId, 'tool_started', { callId: tc.id, name: tc.name, title, brief })
        let result: CanvasToolResult
        try {
          const ctx: CanvasToolContext = { canvas, projectId, isCancelled: () => cancelled.has(turnId) }
          result = deps.executeTool
            ? await deps.executeTool(ctx, tc.name, args, tc.id)
            : await executeCanvasTool(ctx, tc.name, tc.arguments)
        } catch (error) {
          if (error instanceof BudgetBlockedError) {
            await failTurn(turnId, canvasId, `预算阻断（工具「${title}」执行前）：${error.message}`)
            return
          }
          result = { ok: false, error: { code: 'tool_failed', message: errMsg(error) } }
        }
        state.steps += 1
        state.messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(result) })
        if (result.ok) {
          await appendCanvasAgentEvent(turnId, canvasId, 'tool_finished', { callId: tc.id, name: tc.name, title, ok: true, brief })
        } else {
          await appendCanvasAgentEvent(turnId, canvasId, 'tool_finished', {
            callId: tc.id,
            name: tc.name,
            title,
            ok: false,
            brief,
            error: result.error.message,
          })
        }
        await saveLoopState(turnId, JSON.stringify(state))
      }
    }
  } catch (error) {
    if (canvasId) {
      await failTurn(turnId, canvasId, errMsg(error))
    } else {
      log.error(`画布 Agent 轮次 ${turnId} 循环异常（画布未知）`, error)
    }
  }
}
