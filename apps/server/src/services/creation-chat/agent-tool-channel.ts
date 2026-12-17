/**
 * 工具调用型模型通道：对外发送 OpenAI 兼容的 /chat/completions 请求并解析
 * content / tool_calls / usage / finish_reason。自主循环与轻松创作规划轮共用这一份实现，
 * 调用方负责在每次请求前过既有预算闸与记账。
 */
import { httpFailure } from '../provider-error'

export interface ToolChannelEndpoint {
  baseUrl: string
  apiKey: string
  model: string
}

export interface ToolChannelToolCall {
  id: string
  name: string
  arguments: string
}

export interface ToolChannelUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
}

export interface ToolChannelResponse {
  content: string
  toolCalls: ToolChannelToolCall[]
  usage: ToolChannelUsage | null
  finishReason: string | null
}

export interface ToolChannelOptions {
  tools?: unknown[]
  toolChoice?: string
  temperature?: number
  maxTokens?: number
  timeoutMs?: number
}

export async function chatWithTools(
  endpoint: ToolChannelEndpoint,
  messages: Record<string, unknown>[],
  options: ToolChannelOptions = {},
): Promise<ToolChannelResponse> {
  const body: Record<string, unknown> = {
    model: endpoint.model,
    messages,
    ...(options.tools !== undefined ? { tools: options.tools } : {}),
    ...(options.toolChoice !== undefined ? { tool_choice: options.toolChoice } : {}),
    temperature: options.temperature ?? 0,
    ...(options.maxTokens !== undefined ? { max_tokens: options.maxTokens } : {}),
  }
  const controller = options.timeoutMs !== undefined && options.timeoutMs > 0 ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), options.timeoutMs) : null
  try {
    const response = await fetch(`${endpoint.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${endpoint.apiKey}`,
      },
      body: JSON.stringify(body),
      ...(controller ? { signal: controller.signal } : {}),
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new Error(httpFailure('模型请求失败', response.status, detail))
    }
    const data = (await response.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null
          tool_calls?: Array<{ id?: string; content?: unknown; function?: { name?: string; arguments?: string } }>
        }
        finish_reason?: string | null
      }>
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
    }
    const choice = data.choices?.[0]
    const message = choice?.message ?? {}
    const toolCalls: ToolChannelToolCall[] = (message.tool_calls ?? []).map((raw, index) => ({
      id: raw.id || `call_${index + 1}`,
      name: raw.function?.name ?? '',
      arguments: raw.function?.arguments ?? '{}',
    }))
    const promptTokens = Number(data.usage?.prompt_tokens ?? 0)
    const completionTokens = Number(data.usage?.completion_tokens ?? 0)
    const totalTokens = Number(data.usage?.total_tokens ?? 0)
    const usage = totalTokens > 0 ? { promptTokens, completionTokens, totalTokens } : null
    return {
      content: typeof message.content === 'string' ? message.content : '',
      toolCalls,
      usage,
      finishReason: typeof choice?.finish_reason === 'string' ? choice.finish_reason : null,
    }
  } finally {
    if (timer) clearTimeout(timer)
  }
}
