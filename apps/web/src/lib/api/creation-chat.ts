import { api, ApiError, LONG_TIMEOUT_MS } from './core'
import type {
  AgentLoopStartBody,
  AgentLoopStartResult,
  CreationAttachmentResult,
} from '../types'
import type { ApiErrorBody } from '../types'

// ===== 对话式「一句话成片」REST（统一挂 /api/v1/creation-sessions） =====
// 旧版页面的会话建/发消息/确认/审阅/返修/选片调用面随页面退场删除；新版工作台走 workspace 路由组。

const BASE = '/api/v1/creation-sessions'
/** 自主循环端点：服务端把 creation-chat 路由组直接挂在 /api/v1 下，实际路径不带 creation-chat 段 */
export const AGENT_LOOPS_PATH = '/api/v1/agent-loops'

/** 生成 8–120 位 [a-zA-Z0-9_-] 请求/幂等键（服务端 requestKeySchema 约束）；浏览器 crypto 随机 */
export function newRequestKey(prefix = 'req'): string {
  const bytes = new Uint8Array(12)
  crypto.getRandomValues(bytes)
  const rand = Array.from(bytes, (b) =>
    b.toString(36).padStart(2, '0').slice(-2),
  ).join('')
  return `${prefix.replace(/[^a-zA-Z0-9_-]/g, '')}_${Date.now().toString(36)}${rand}`.slice(
    0,
    120,
  )
}

export const creationChatApi = {
  /** 启动一条自主循环 run（goal 必填；maxSteps 缺省时不下发，由服务端默认步数上限兜底；接口同步等循环结束，使用长超时） */
  startAgentLoop: (body: AgentLoopStartBody) =>
    api.post<AgentLoopStartResult>(AGENT_LOOPS_PATH, body, LONG_TIMEOUT_MS),
  /** 上传参考素材（multipart file）：落会话项目、不计费、不触发规划 */
  uploadAttachment: async (
    id: number,
    file: File,
  ): Promise<CreationAttachmentResult> => {
    const form = new FormData()
    form.append('file', file, file.name)
    let res: Response
    try {
      res = await fetch(`${BASE}/${id}/attachments`, {
        method: 'POST',
        body: form,
      })
    } catch {
      throw new ApiError(0, 'network', '无法连接服务（127.0.0.1:3001）')
    }
    if (!res.ok) {
      let code = 'http_' + res.status
      let message = `HTTP ${res.status}`
      try {
        const data = (await res.json()) as ApiErrorBody
        if (data?.error?.message) {
          code = data.error.code
          message = data.error.message
        }
      } catch {
        // 非 JSON 错误体，保留默认
      }
      throw new ApiError(res.status, code, message)
    }
    return (await res.json()) as CreationAttachmentResult
  },
}
