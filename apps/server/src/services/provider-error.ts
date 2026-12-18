/**
 * 供应商媒体错误 → 用户可读文案（通用能力，与具体产品链无关）：
 * 钉配置（冻结端点快照）的失败保留 HTTP 状态码与脱敏后的 code/message，
 * 余额类硬失败直接指向充值；未钉配置的失败原样透出。
 * 脱敏剥离 URL 查询串、Bearer 令牌与 key/token 赋值，避免凭证经失败文案落库或回显。
 */
import { ProviderHttpError } from '@agencys/ai-provider-kit'

/** 仅当协议层结构化错误明确标记可重试（原样重发同一调用安全）才允许自动重投 */
export function isRetryableProviderError(err: unknown): boolean {
  return err instanceof ProviderHttpError && err.retryable === true
}

export function isProviderHttpError(err: unknown): err is ProviderHttpError {
  return err instanceof ProviderHttpError
}

/** 从已受理后失败的结构化错误中取回受理号（宿主用于补落库/续跑，不静默丢弃） */
export function extractAcceptedTaskId(err: unknown): string | undefined {
  return isProviderHttpError(err) && typeof err.taskId === 'string' && err.taskId ? err.taskId : undefined
}

/**
 * 账户余额类硬失败：钱不到位时重试与「核验供应商任务状态」都没有意义，必须先充值。
 * 只认现场确证过的形态（MiniMax 任务错误 [1008] insufficient balance、HTTP 402、
 * 通用 insufficient balance/quota 与欠费字样）——限速、参数非法、内容审核不在其列，
 * 归到「请充值」会把用户引向错误的处置方向。
 */
const BILLING_FAILURE = /insufficient[_\s-]?(?:balance|quota)|exceeded your current quota|arrearage|余额不足|欠费|\[1008\]/i

/** 固定错误文本不回显供应商响应体，避免网关回显凭证进入日志/对话；仅保留可读的 code/message。 */
export function mediaFailure(error: unknown, pinned: boolean): string {
  const raw = error instanceof Error ? error.message : String(error)
  if (!pinned) return raw
  const match = /HTTP\s+(\d{3})(?::\s*([\s\S]{1,300}))?/.exec(raw)
  const status = match?.[1]
  // 异步任务轮询失败由供应商状态回传错误（无 HTTP 前缀），同样保留方括号 code 与 message
  const task = /\[[A-Za-z0-9._-]{1,40}\][^\n]{0,240}/.exec(raw)
  const detail = providerErrorDetail(match?.[2] ?? task?.[0] ?? '')
  // 余额不足先行分支：该类失败既无产物可恢复也无状态可核验，走通用文案只会把用户引向错误的处置方向。
  if (status === '402' || BILLING_FAILURE.test(raw)) return billingFailure(status, detail)
  return `媒体请求未完成${status ? `（HTTP ${status}）` : ''}${detail ? `：${detail}` : ''}，请核验供应商任务状态后显式恢复；可能已计费`
}

/** 余额不足的可行动文案：直接指向充值；本次未落产物、未计入用量，不必再到供应商侧核验任务状态。 */
function billingFailure(status: string | undefined, detail: string): string {
  return `供应商账户余额不足${status ? `（HTTP ${status}）` : ''}${detail ? `：${detail}` : ''}，本次未产出结果，请充值后重新提交`
}

/**
 * 「哪类请求 + 状态码 + 响应体」的可读失败文案出口：调用方只给意图标签与现场文本，
 * 状态码写法、细节脱敏与截断都收敛在这条单点，消费方不再各自拼一套 HTTP 文案。
 */
export function httpFailure(label: string, status: number, detailRaw: string): string {
  const detail = providerErrorDetail(detailRaw)
  return `${label}（HTTP ${status}）${detail ? `：${detail}` : ''}`
}

/**
 * 供应商错误细节脱敏：保留 code/message 便于判断（如音色不兼容、参数非法），
 * 但剥离 URL 查询串、Bearer 令牌与 key/token 赋值，避免凭证经失败文案落库或回显。
 */
function providerErrorDetail(raw: string): string {
  let detail = raw.replace(/\s+/g, ' ').trim()
  if (!detail) return ''
  detail = detail
    .replace(/https?:\/\/[^\s?]+\?[^\s]*/gi, (url) => url.split('?')[0]!)
    .replace(/bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'bearer ***')
    .replace(/\b(?:sk|pk)-[A-Za-z0-9_-]{6,}/g, '***')
    .replace(/((?:api[_-]?key|apikey|token|secret|authorization)\s*[=:]\s*)[A-Za-z0-9._~+/=-]+/gi, '$1***')
  return detail.slice(0, 200)
}
