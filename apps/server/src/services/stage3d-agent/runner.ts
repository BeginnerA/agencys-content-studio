/**
 * 导演台 Agent 后台循环执行器：一轮用户消息 = 一条后台执行的 Agent 循环。
 * 循环状态快照（messages / rounds / steps）在每次模型响应与每个工具结果后写回
 * stage3d_agent_turns.loop_state；工具调用一律经 executeStage3dTool 走既有舞台服务落库。
 */
import { and, asc, eq, ne } from 'drizzle-orm'
import { db } from '../../db'
import { stage3dAgentTurns } from '../../db/schema'
import { createLogger } from '../../logger'
import { resolveEndpoint } from '../../adapters/provider'
import { BudgetBlockedError, assertBudgetAllows } from '../budget'
import { recordLlmUsage } from '../usage'
import { getStage } from '../stage3d'
import { chatWithToolsStream, type ToolChannelEndpoint, type ToolChannelResponse } from '../creation-chat/agent-tool-channel'
import { executeStage3dTool, type Stage3dToolContext, type Stage3dToolResult } from './actions'
import { STAGE3D_AGENT_MAX_STEPS, Stage3dAgentError, stage3dAgentStepLimitMessage } from './contract'
import { buildStage3dAgentMessages } from './context'
import { appendStage3dAgentEvent, emitStage3dAgentDelta } from './events'
import { finalizeTurnRow, saveLoopState, stage3dAgentWrite, turnRow } from './store'
import { STAGE3D_AGENT_TOOL_SCHEMAS, stage3dAgentToolBrief, stage3dAgentToolTitle } from './tools'

const log = createLogger('stage3d-agent')

export interface ResolvedChannel extends ToolChannelEndpoint {
  providerKey: string
  vision?: boolean
}

export interface Stage3dAgentDeps {
  /** 模型通道（探针可注入假实现）；缺省走流式真实通道 */
  chat?: typeof chatWithToolsStream
  /** 模型端点解析；缺省取 AI 配置默认 LLM 实例 */
  resolveEndpoint?: () => Promise<ResolvedChannel>
  /** 工具执行（探针可注入假实现避免真实调用） */
  executeTool?: (ctx: Stage3dToolContext, name: string, args: Record<string, unknown>, callId: string) => Promise<Stage3dToolResult>
}

export interface Stage3dAgentLoopState {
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

function parseLoopState(raw: string | null): Stage3dAgentLoopState | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Stage3dAgentLoopState | null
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
    throw new Stage3dAgentError('missing_llm', '请在 AI 配置中启用 LLM 实例，并填写模型、端点和密钥', 422)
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

async function completeTurn(turnId: number, stageId: number, summary: string): Promise<void> {
  const changed = await finalizeTurnRow(turnId, { status: 'completed', summary, error: null })
  if (changed) await appendStage3dAgentEvent(turnId, stageId, 'turn_finished', { status: 'completed' })
}

async function failTurn(turnId: number, stageId: number, message: string): Promise<void> {
  const changed = await finalizeTurnRow(turnId, { status: 'failed', error: message })
  if (changed) await appendStage3dAgentEvent(turnId, stageId, 'turn_finished', { status: 'failed', error: message })
}

/** 取消生效判定：内存标记或落库终态为 cancelled 都算（取消入口总会先把轮次收口为 cancelled） */
async function stopIfCancelled(turnId: number, stageId: number): Promise<boolean> {
  if (!cancelled.has(turnId)) {
    const row = await turnRow(turnId)
    if (row?.status !== 'cancelled') return false
  }
  cancelled.delete(turnId)
  const changed = await finalizeTurnRow(turnId, { status: 'cancelled', error: '已取消' })
  if (changed) await appendStage3dAgentEvent(turnId, stageId, 'turn_finished', { status: 'cancelled' })
  return true
}

export function launchStage3dAgentTurn(turnId: number, deps: Stage3dAgentDeps = {}): Promise<void> {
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

export async function runStage3dAgentTurn(turnId: number, deps: Stage3dAgentDeps = {}): Promise<void> {
  await launchStage3dAgentTurn(turnId, deps)
}

async function runLoop(turnId: number, deps: Stage3dAgentDeps): Promise<void> {
  let stageId = 0
  try {
    const turn = await turnRow(turnId)
    if (!turn) return
    stageId = turn.stageId
    if (cancelled.has(turnId)) {
      await stopIfCancelled(turnId, stageId)
      return
    }
    const now = Date.now()
    await stage3dAgentWrite(() =>
      db
        .update(stage3dAgentTurns)
        .set({ status: 'running', startedAt: turn.startedAt ?? now, updatedAt: now })
        .where(and(eq(stage3dAgentTurns.id, turnId), eq(stage3dAgentTurns.status, 'queued'))),
    )
    await appendStage3dAgentEvent(turnId, stageId, 'turn_started', {})
    const stage = await getStage(stageId)
    if (!stage) {
      await failTurn(turnId, stageId, '舞台不存在或已删除')
      return
    }
    const projectId = stage.projectId
    let channel: ResolvedChannel
    try {
      channel = deps.resolveEndpoint ? await deps.resolveEndpoint() : await resolveDefaultChannel()
    } catch (error) {
      await failTurn(turnId, stageId, error instanceof Stage3dAgentError ? error.message : `模型端点不可用：${errMsg(error)}`)
      return
    }
    const chat = deps.chat ?? chatWithToolsStream
    const fresh = (await turnRow(turnId)) ?? turn
    let state = parseLoopState(fresh.loopState)
    if (!state) {
      const history = await db
        .select()
        .from(stage3dAgentTurns)
        .where(and(eq(stage3dAgentTurns.stageId, stageId), ne(stage3dAgentTurns.id, turnId)))
        .orderBy(asc(stage3dAgentTurns.id))
      const messages = await buildStage3dAgentMessages({ stageId, historyTurns: history, content: turn.userContent })
      state = { messages, rounds: 0, steps: 0 }
      await saveLoopState(turnId, JSON.stringify(state))
    }
    for (;;) {
      if (await stopIfCancelled(turnId, stageId)) return
      if (state.steps >= STAGE3D_AGENT_MAX_STEPS) {
        await failTurn(turnId, stageId, stage3dAgentStepLimitMessage())
        return
      }
      const blockedBeforeModel = await budgetBlockMessage(projectId)
      if (blockedBeforeModel) {
        await failTurn(turnId, stageId, `预算阻断（模型请求前）：${blockedBeforeModel}`)
        return
      }
      const abort = new AbortController()
      aborts.set(turnId, abort)
      let response: ToolChannelResponse
      try {
        response = await chat(
          channel,
          state.messages,
          { tools: STAGE3D_AGENT_TOOL_SCHEMAS, toolChoice: 'auto', temperature: 0.4, maxTokens: 64000, timeoutMs: 600_000 },
          (delta) => emitStage3dAgentDelta(stageId, turnId, delta),
          abort.signal,
        )
      } catch (error) {
        if (await stopIfCancelled(turnId, stageId)) return
        await failTurn(turnId, stageId, `模型请求失败：${errMsg(error)}`)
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
          log.warn(`导演台 Agent 用量记账失败（不阻断循环）：${errMsg(error)}`)
        }
      }
      const text = (response.content ?? '').trim()
      if (text) await appendStage3dAgentEvent(turnId, stageId, 'narration', { text, round: state.rounds })
      if (response.toolCalls.length === 0) {
        if (!text) {
          await failTurn(turnId, stageId, '模型没有返回有效内容，请重新发送')
          return
        }
        await completeTurn(turnId, stageId, text)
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
        if (await stopIfCancelled(turnId, stageId)) return
        if (state.steps >= STAGE3D_AGENT_MAX_STEPS) {
          await failTurn(turnId, stageId, stage3dAgentStepLimitMessage())
          return
        }
        const args = parseToolArgs(tc.arguments)
        const title = stage3dAgentToolTitle(tc.name)
        const brief = stage3dAgentToolBrief(tc.name, args)
        await appendStage3dAgentEvent(turnId, stageId, 'tool_started', { callId: tc.id, name: tc.name, title, brief })
        let result: Stage3dToolResult
        try {
          const ctx: Stage3dToolContext = { stageId, projectId, isCancelled: () => cancelled.has(turnId) }
          result = deps.executeTool ? await deps.executeTool(ctx, tc.name, args, tc.id) : await executeStage3dTool(ctx, tc.name, tc.arguments)
        } catch (error) {
          if (error instanceof BudgetBlockedError) {
            await failTurn(turnId, stageId, `预算阻断（工具「${title}」执行前）：${error.message}`)
            return
          }
          result = { ok: false, error: { code: 'tool_failed', message: errMsg(error) } }
        }
        state.steps += 1
        state.messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(result) })
        if (result.ok) {
          await appendStage3dAgentEvent(turnId, stageId, 'tool_finished', {
            callId: tc.id,
            name: tc.name,
            title,
            ok: true,
            brief,
            ...(result.changed === true ? { changed: true } : {}),
          })
        } else {
          await appendStage3dAgentEvent(turnId, stageId, 'tool_finished', {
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
    if (stageId) {
      await failTurn(turnId, stageId, errMsg(error))
    } else {
      log.error(`导演台 Agent 轮次 ${turnId} 循环异常（舞台未知）`, error)
    }
  }
}
