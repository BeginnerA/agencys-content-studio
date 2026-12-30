/**
 * 工具调用型模型通道：对外发送 OpenAI 兼容的 /chat/completions 请求并解析
 * content / tool_calls / usage / finish_reason。自主循环与对话工作区共用这一份实现，
 * 调用方负责在每次请求前过既有预算闸与记账。
 *
 * 两档入口：chatWithTools 为整段返回；chatWithToolsStream 走 SSE，叙述文本增量经回调吐出，
 * 供应商忽略 stream 参数返回普通 JSON 时自动回退整段解析。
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
  /** thinking 模式供应商返回的推理内容：多轮工具调用下一轮请求必须原样带回，缺省为 null/undefined */
  reasoningContent?: string | null
}

export interface ToolChannelOptions {
  tools?: unknown[]
  toolChoice?: string
  temperature?: number
  maxTokens?: number
  timeoutMs?: number
}

interface RawCompletion {
  choices?: Array<{
    message?: {
      content?: string | null
      reasoning_content?: string | null
      tool_calls?: Array<{ id?: string; content?: unknown; function?: { name?: string; arguments?: string } }>
    }
    delta?: {
      content?: string | null
      reasoning_content?: string | null
      tool_calls?: Array<{
        index?: number
        id?: string
        function?: { name?: string; arguments?: string }
      }>
    }
    finish_reason?: string | null
  }>
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
}

function usageOf(data: RawCompletion): ToolChannelUsage | null {
  const promptTokens = Number(data.usage?.prompt_tokens ?? 0)
  const completionTokens = Number(data.usage?.completion_tokens ?? 0)
  const totalTokens = Number(data.usage?.total_tokens ?? 0)
  return totalTokens > 0 ? { promptTokens, completionTokens, totalTokens } : null
}

function responseOfJson(data: RawCompletion): ToolChannelResponse {
  const choice = data.choices?.[0]
  const message = choice?.message ?? {}
  const toolCalls: ToolChannelToolCall[] = (message.tool_calls ?? []).map((raw, index) => ({
    id: raw.id || `call_${index + 1}`,
    name: raw.function?.name ?? '',
    arguments: raw.function?.arguments ?? '{}',
  }))
  return {
    content: typeof message.content === 'string' ? message.content : '',
    toolCalls,
    usage: usageOf(data),
    finishReason: typeof choice?.finish_reason === 'string' ? choice.finish_reason : null,
    reasoningContent: typeof message.reasoning_content === 'string' ? message.reasoning_content : null,
  }
}

function requestBody(
  endpoint: ToolChannelEndpoint,
  messages: Record<string, unknown>[],
  options: ToolChannelOptions,
  stream: boolean,
  includeUsage = true,
): Record<string, unknown> {
  return {
    model: endpoint.model,
    messages,
    ...(stream ? { stream: true, ...(includeUsage ? { stream_options: { include_usage: true } } : {}) } : {}),
    ...(options.tools !== undefined ? { tools: options.tools } : {}),
    ...(options.toolChoice !== undefined ? { tool_choice: options.toolChoice } : {}),
    temperature: options.temperature ?? 0,
    ...(options.maxTokens !== undefined ? { max_tokens: options.maxTokens } : {}),
  }
}

function abortContext(
  options: ToolChannelOptions,
  externalSignal?: AbortSignal,
): { controller: AbortController; cleanup: () => void } {
  const controller = new AbortController()
  const timer = options.timeoutMs !== undefined && options.timeoutMs > 0
    ? setTimeout(() => controller.abort(), options.timeoutMs)
    : null
  const onExternal = () => controller.abort()
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort()
    else externalSignal.addEventListener('abort', onExternal, { once: true })
  }
  return {
    controller,
    cleanup: () => {
      if (timer) clearTimeout(timer)
      if (externalSignal) externalSignal.removeEventListener('abort', onExternal)
    },
  }
}

export async function chatWithTools(
  endpoint: ToolChannelEndpoint,
  messages: Record<string, unknown>[],
  options: ToolChannelOptions = {},
): Promise<ToolChannelResponse> {
  const { controller, cleanup } = abortContext(options)
  try {
    const response = await fetch(`${endpoint.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${endpoint.apiKey}`,
      },
      body: JSON.stringify(requestBody(endpoint, messages, options, false)),
      signal: controller.signal,
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new Error(httpFailure('模型请求失败', response.status, detail))
    }
    const data = (await response.json()) as RawCompletion
    return responseOfJson(data)
  } finally {
    cleanup()
  }
}

/**
 * 流式工具调用：解析 OpenAI 兼容 SSE（delta.content / delta.tool_calls 增量累加 / usage / finish_reason）。
 * 叙述增量通过 onDelta 实时吐出；响应被供应商退化成普通 JSON 时回退整段解析并把解析出的 content 一次性吐出。
 */
export async function chatWithToolsStream(
  endpoint: ToolChannelEndpoint,
  messages: Record<string, unknown>[],
  options: ToolChannelOptions = {},
  onDelta?: (delta: string) => void,
  externalSignal?: AbortSignal,
): Promise<ToolChannelResponse> {
  const { controller, cleanup } = abortContext(options, externalSignal)
  try {
    const post = (includeUsage: boolean) =>
      fetch(`${endpoint.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          Authorization: `Bearer ${endpoint.apiKey}`,
        },
        body: JSON.stringify(requestBody(endpoint, messages, options, true, includeUsage)),
        signal: controller.signal,
      })
    let response = await post(true)
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      // 部分中转/旧版实现不认 stream_options：只在这条明确报错上退回不带用量汇总的流式请求
      if (response.status === 400 && /stream_options|include_usage/i.test(detail)) {
        response = await post(false)
        if (!response.ok) {
          const retryDetail = await response.text().catch(() => '')
          throw new Error(httpFailure('模型请求失败', response.status, retryDetail))
        }
      } else {
        throw new Error(httpFailure('模型请求失败', response.status, detail))
      }
    }
    const contentType = response.headers.get('content-type') ?? ''
    if (!contentType.includes('text/event-stream') || !response.body) {
      const text = await response.text()
      let data: RawCompletion
      try {
        data = JSON.parse(text) as RawCompletion
      } catch {
        throw new Error('模型请求失败：响应不是有效 JSON 或事件流')
      }
      const parsed = responseOfJson(data)
      if (parsed.content && onDelta) onDelta(parsed.content)
      return parsed
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let content = ''
    let reasoningContent: string | null = null
    const calls = new Map<number, { id: string; name: string; arguments: string }>()
    let usage: ToolChannelUsage | null = null
    let finishReason: string | null = null
    let done = false
    while (!done) {
      const chunk = await reader.read()
      if (chunk.done) break
      buffer += decoder.decode(chunk.value, { stream: true })
      let lineEnd = buffer.indexOf('\n')
      while (lineEnd >= 0) {
        const line = buffer.slice(0, lineEnd).trim()
        buffer = buffer.slice(lineEnd + 1)
        lineEnd = buffer.indexOf('\n')
        if (!line.startsWith('data:')) continue
        const dataText = line.slice(5).trim()
        if (!dataText) continue
        if (dataText === '[DONE]') {
          done = true
          break
        }
        let event: RawCompletion
        try {
          event = JSON.parse(dataText) as RawCompletion
        } catch {
          continue
        }
        const choice = event.choices?.[0]
        const delta = choice?.delta ?? {}
        if (typeof delta.content === 'string' && delta.content) {
          content += delta.content
          if (onDelta) onDelta(delta.content)
        }
        if (typeof delta.reasoning_content === 'string') {
          reasoningContent = (reasoningContent ?? '') + delta.reasoning_content
        }
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const index = Number.isInteger(tc.index) ? Number(tc.index) : 0
            const entry = calls.get(index) ?? { id: '', name: '', arguments: '' }
            if (typeof tc.id === 'string' && tc.id) entry.id = tc.id
            const fn = tc.function ?? {}
            if (typeof fn.name === 'string' && fn.name) entry.name += fn.name
            if (typeof fn.arguments === 'string') entry.arguments += fn.arguments
            calls.set(index, entry)
          }
        }
        if (typeof choice?.finish_reason === 'string' && choice.finish_reason) finishReason = choice.finish_reason
        const eventUsage = usageOf(event)
        if (eventUsage) usage = eventUsage
      }
      if (done) break
    }
    const toolCalls: ToolChannelToolCall[] = [...calls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([index, call]) => ({
        id: call.id || `call_${index + 1}`,
        name: call.name,
        arguments: call.arguments || '{}',
      }))
    return { content, toolCalls, usage, finishReason, reasoningContent }
  } finally {
    cleanup()
  }
}
