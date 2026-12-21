import { api, ApiError, LONG_TIMEOUT_MS, type Items } from './core'
import type {
  AgentLoopStartBody,
  AgentLoopStartResult,
  CreationAttachmentResult,
  CreationCandidateStep,
  CreationChainAdvanceBody,
  CreationConfirmBody,
  CreationRouteConfirmBody,
  CreationDeleteResult,
  CreationDetail,
  CreationGateBody,
  CreationGraduateBody,
  CreationGraduateResult,
  CreationRefBindBody,
  CreationRefRole,
  CreationMusic,
  CreationRetryBody,
  CreationReworkApplyBody,
  CreationReworkPlanResult,
  CreationSelectionBody,
  CreationSessionListItem,
  ShotBoardData,
  CreationReversePackSaved,
  CreationReversePackItem,
  CreationFromPackBody,
} from '../types'
import type { ApiErrorBody } from '../types'

// ===== 对话式「一句话成片」REST（统一挂 /api/v1/creation-sessions） =====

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

/** [batch5] 首轮预选的风格 / 角色预设 id（项目级软提示旁信道，不进幂等指纹） */
export interface CreationPresetSelection {
  stylePresetIds?: number[]
  characterPresetIds?: number[]
}
/** 仅在非空时携带对应键（缺省不下发 → 请求体与旧版逐字一致） */
function presetBody(
  presets?: CreationPresetSelection,
): Record<string, number[]> {
  return {
    ...(presets?.stylePresetIds?.length
      ? { stylePresetIds: presets.stylePresetIds }
      : {}),
    ...(presets?.characterPresetIds?.length
      ? { characterPresetIds: presets.characterPresetIds }
      : {}),
  }
}

export const creationChatApi = {
  /** 会话列表；params 透传 `?limit=&offset=`，total 为未删除项目下的会话总数（不随分页变化） */
  list: (params = '') =>
    api.get<Items<CreationSessionListItem> & { total: number }>(
      `${BASE}${params}`,
    ),
  /** 启动一条自主循环 run（goal 必填；maxSteps 缺省时不下发，由服务端默认步数上限兜底；接口同步等循环结束，使用长超时） */
  startAgentLoop: (body: AgentLoopStartBody) =>
    api.post<AgentLoopStartResult>(AGENT_LOOPS_PATH, body, LONG_TIMEOUT_MS),
  create: (
    content: string,
    requestKey: string,
    deferPlanning = false,
    presets?: CreationPresetSelection,
  ) =>
    api.post<CreationDetail>(BASE, {
      content,
      requestKey,
      ...(deferPlanning ? { deferPlanning: true } : {}),
      ...presetBody(presets),
    }),
  detail: (id: number) => api.get<CreationDetail>(`${BASE}/${id}`),
  send: (
    id: number,
    content: string,
    requestKey: string,
    attachments?: number[],
    presets?: CreationPresetSelection,
  ) =>
    api.post<CreationDetail>(`${BASE}/${id}/messages`, {
      content,
      requestKey,
      ...(attachments && attachments.length ? { attachments } : {}),
      ...presetBody(presets),
    }),
  preflight: (id: number) =>
    api.post<CreationDetail>(`${BASE}/${id}/preflight`),
  confirm: (id: number, body: CreationConfirmBody | CreationRouteConfirmBody) =>
    api.post<{ runId: number; workflowId?: number }>(
      `${BASE}/${id}/confirm`,
      body,
    ),
  cancel: (id: number) => api.post<CreationDetail>(`${BASE}/${id}/cancel`),
  /** chain 段间批准续跑（G1）：启动下一段（预算/输入/幂等与自动级联同源），回 202 + 最新快照 */
  advanceChain: (id: number, body: CreationChainAdvanceBody) =>
    api.post<CreationDetail>(`${BASE}/${id}/advance-chain`, body),
  /** 删除会话：未立项时一并回收影子项目；已立项只删记录（项目原样保留） */
  remove: (id: number) => api.del<CreationDeleteResult>(`${BASE}/${id}`),
  retry: (id: number, body: CreationRetryBody) =>
    api.post<{ runId: number }>(`${BASE}/${id}/retry`, body),
  /** 中途审阅决策（仅 approve/reject）：幂等由 idempotencyKey 保证，重复提交不重复决策 */
  gate: (id: number, body: CreationGateBody) =>
    api.post<CreationDetail>(`${BASE}/${id}/gate`, body),
  /** 候选看板（只读）：直返专业工作台同一份版本聚合，不另建投影 */
  board: (id: number, step: CreationCandidateStep) =>
    api.get<ShotBoardData>(`${BASE}/${id}/board?step=${step}`),
  /** 选定在用版本：只报改动镜头，服务端补全为全量；不触发执行、零计费 */
  selectShots: (id: number, body: CreationSelectionBody) =>
    api.post<CreationDetail>(`${BASE}/${id}/selection`, body),
  /** 本地重新合成：仅重置合成步（不调用付费模型），回 202 + 最新快照；可选 subtitleBurn 逐次改写字幕烧录 */
  recompose: (
    id: number,
    body: { idempotencyKey: string; subtitleBurn?: boolean },
  ) => api.post<CreationDetail>(`${BASE}/${id}/recompose`, body),
  /** 返修第一步 · 解析指令：只调用一次文本模型（小额费用），零媒体计费，不启动任何生成 */
  reworkPlan: (id: number, body: { instruction: string; requestKey: string }) =>
    api.post<CreationReworkPlanResult>(`${BASE}/${id}/rework/plan`, body),
  /** 返修第二步 · 确认执行：重置目标镜并续跑（会重新生成、可能计费），回 202 + 快照 */
  reworkApply: (id: number, body: CreationReworkApplyBody) =>
    api.post<CreationDetail>(`${BASE}/${id}/rework`, body),
  /** 毕业通道：把已确认方案升级到专业链——建 queued 专业 run（不自动 start、零计费），回 202 + runId */
  graduate: (id: number, body: CreationGraduateBody) =>
    api.post<CreationGraduateResult>(`${BASE}/${id}/graduate`, body),
  /** 上传参考素材（multipart file+role）：落会话项目、不计费、不触发规划 */
  uploadAttachment: async (
    id: number,
    file: File,
    role?: CreationRefRole,
  ): Promise<CreationAttachmentResult> => {
    const form = new FormData()
    form.append('file', file, file.name)
    if (role) form.append('role', role)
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
  /** 从素材选取：存量资产登记为参考（跨项目由服务端自动复制进会话项目）；与上传同规则、不计费 */
  attachAsset: (id: number, assetId: number, role?: CreationRefRole) =>
    api.post<CreationAttachmentResult>(`${BASE}/${id}/attachments/from-asset`, {
      assetId,
      ...(role ? { role } : {}),
    }),
  /** 参考绑定（用途 + 逐镜）：双写 payload + plan.refs，hash 变则需重新确认；零 LLM、零计费 */
  bindRef: (id: number, assetId: number, body: CreationRefBindBody) =>
    api.patch<CreationDetail>(`${BASE}/${id}/attachments/${assetId}/ref`, body),
  /** 配乐档位（确认卡三档）：重写 plan.music + 重跑预检，哈希变则需重新确认；零 LLM、零计费 */
  bindMusic: (id: number, music: CreationMusic) =>
    api.patch<CreationDetail>(`${BASE}/${id}/music`, { music }),
  /** 反推结果存为项目内参考包资产（同内容按 SHA 去重；零计费） */
  saveReversePack: (id: number) =>
    api.post<CreationReversePackSaved>(`${BASE}/${id}/reverse-pack`),
  /** 跨项目列出参考包（含草稿项目、排除已删除），首页「反推参考包」区取此列表；
   *  params 透传 `?limit=&offset=`，total 为过滤条件下总数 */
  listReversePacks: (params = '') =>
    api.get<Items<CreationReversePackItem> & { total: number }>(
      `${BASE}/reverse-packs${params}`,
    ),
  /** 从参考包开新创作：建 deferred 草稿会话并带入参考/反推结构；不自动规划、不计费 */
  createFromPack: (body: CreationFromPackBody) =>
    api.post<CreationDetail>(`${BASE}/from-pack`, body),
}
