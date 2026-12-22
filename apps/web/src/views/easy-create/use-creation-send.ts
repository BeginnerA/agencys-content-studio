/**
 * 消息发送与乐观上屏域（自 use-creation-chat.ts 外抽：该文件有 ≤800 行工程红线，行为逐字不变）。
 * 发送（首条/追加/重规划）、乐观气泡队列（addPending/dropPending/clearPending）与 msg 幂等键票据
 * 同属「对话写入」一个职责段，整段外抽；state 与主状态机共享同一 reactive 引用，
 * viewEpoch 经 getter 每次取最新值（晚到响应保护），first 由主文件构造后经 deps 反向注入。
 */
import { creationChatApi, newRequestKey } from '../../lib/api'
import type { CreationDetail } from '../../lib/types'

interface SendHost {
  currentId: number
  detail: CreationDetail | null
  error: string
  busySend: boolean
  attachments: { uploading?: boolean; error?: string; assetId?: number }[]
  stylePresetIds: number[]
  characterPresetIds: number[]
  pendingMessages: { id: string; content: string }[]
}

/**
 * 发送域工厂：幂等键票据对主文件不可见，只暴露 resetSendTicket 供切会话/离开时作废
 * （与主文件原 sendTicket = { signature: '', key: '' } 逐字同效）。
 */
export function createMessageSend(
  state: SendHost,
  deps: {
    first: {
      active: { value: boolean }
      submit: (content: string, replan?: boolean) => Promise<boolean>
    }
    commit: (id: number, detail: CreationDetail) => void
    fetchDetail: (id: number) => Promise<void>
    ensurePolling: () => void
    errText: (e: unknown) => string
    viewEpoch: () => number
  },
) {
  const { first, commit, fetchDetail, ensurePolling, errText, viewEpoch } = deps

  // ===== 乐观上屏（行业 AI 对话标准：发送即上屏，不等模型回复）=====
  // 幂等键即唯一 id：同一次提交（含重试复用同键）只占一个气泡；服务端确认后经 dropPending 摘除
  function addPending(id: string, content: string): void {
    if (!state.pendingMessages.some((p) => p.id === id))
      state.pendingMessages.push({ id, content })
  }
  function dropPending(id: string): void {
    state.pendingMessages = state.pendingMessages.filter((p) => p.id !== id)
  }
  function clearPending(): void {
    state.pendingMessages = []
  }

  let sendTicket = { signature: '', key: '' }
  function resetSendTicket(): void {
    sendTicket = { signature: '', key: '' }
  }

  async function send(content: string, replan = false): Promise<boolean> {
    if (first.active.value) return first.submit(content, replan)
    const id = state.currentId
    const token = viewEpoch()
    if (!id || state.busySend) return false
    if (
      !state.detail?.session.runId &&
      state.attachments.some((a) => a.uploading || a.error || !a.assetId)
    ) {
      state.error = '请先重试失败的参考项，或明确移除后再发送。'
      return false
    }
    state.busySend = true
    state.error = ''
    // 本条消息采纳已上传成功的参考附件（上传中/失败的项保留，不静默丢参考）
    const sentAssetIds = state.detail?.session.runId
      ? []
      : [
          ...new Set(
            state.attachments
              .filter((a) => a.assetId && !a.error)
              .map((a) => a.assetId!),
          ),
        ]
    const signature = JSON.stringify([id, content.trim(), sentAssetIds])
    if (signature !== sendTicket.signature)
      sendTicket = { signature, key: newRequestKey('msg') }
    // 发送即上屏；规划在途（错误提示「请更新状态」）时保留气泡——消息确已被服务端接收，轮询确认后自然摘除
    addPending(sendTicket.key, content.trim())
    // 规划在途回读轮询：同步 send 动辄数十秒，期间定期 fetchDetail → ①阶段进度实时推进（不再卡「接收请求中」）；
    // ②服务端首事务落库用户消息后由轮询确认（同 requestKey 真消息进列表 → 占位气泡自然摘除，不再误显「发送中」）。
    // fetchDetail 的 commit 有 token/prior/first.busy 三重守卫，POST 返回的终态 detail 不会被在途旧值覆盖。
    const inflight = setInterval(() => {
      void fetchDetail(id)
    }, 3000)
    try {
      const detail = await creationChatApi.send(
        id,
        content,
        sendTicket.key,
        sentAssetIds,
        {
          stylePresetIds: state.stylePresetIds,
          characterPresetIds: state.characterPresetIds,
        },
      )
      if (token !== viewEpoch() || id !== state.currentId) return false
      commit(id, detail)
      ensurePolling()
      if (detail.session.error || detail.session.status === 'planning') {
        if (detail.session.error && id === state.currentId)
          dropPending(sendTicket.key)
        if (id === state.currentId)
          state.error =
            detail.session.error ||
            '请求已接收，正在规划；请更新状态，不要重复发送。'
        return false
      }
      if (
        id === state.currentId &&
        (detail.session.plan || detail.session.runId)
      )
        state.attachments = []
      sendTicket = { signature: '', key: '' }
      return true
    } catch (e) {
      dropPending(sendTicket.key)
      if (id === state.currentId) state.error = errText(e)
      return false
    } finally {
      clearInterval(inflight)
      if (token === viewEpoch()) state.busySend = false
    }
  }

  return { send, addPending, dropPending, clearPending, resetSendTicket }
}
