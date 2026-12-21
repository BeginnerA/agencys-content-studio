import { computed, reactive } from 'vue'
import { createFirstInput } from './use-first-input'
import { createRework } from './use-rework'
import { createChainAdvance } from './use-creation-chain'
import {
  createAttachments,
  type AttachmentItem,
} from './use-creation-attachments'
import { creationChatApi, newRequestKey } from '../../lib/api'
import { ApiError } from '../../lib/api/core'
import { createCreationConfirm } from './use-creation-confirm'
import { createPolling, RUNNING_STATUSES } from './use-creation-polling'
import { useRouteContinuity } from './use-creation-continuity'
import { confirmRoute as confirmRouteEntry } from '../../lib/continuity-entry'
import type {
  CreationCandidateStep,
  CreationDeleteResult,
  CreationDetail,
  CreationGateDecision,
  CreationGraduateResult,
  CreationSessionListItem,
  CreationMode,
} from '../../lib/types'

// 附件视图模型迁移至 use-creation-attachments；此处再导出保持 use-first-input 等既有 import 路径不变
export type { AttachmentItem } from './use-creation-attachments'
export { parseTagsText } from './use-creation-confirm'

// ===== 轻松创作状态机（模块级单例：列表页与详情页共享，切页不丢在途状态） =====

/** 首页列表每批条数：折叠阈值与展开步长同一个常量，两处不分叉 */
const SESSIONS_PAGE = 9

const state = reactive({
  currentId: 0,
  detail: null as CreationDetail | null,
  sessions: [] as CreationSessionListItem[],
  // 服务端总数（不是已加载条数）：界面据此说明「还有更早的没显示」
  sessionsTotal: 0,
  // 已展开的窗口大小（请求的服务端条数上界），与界面数组长度解耦
  sessionsWindow: SESSIONS_PAGE,
  // 单次响应体量闸把这一批截短了：窗口再怎么点也拿不到更多，界面不再许诺「还有 N 条」
  sessionsCapped: false,
  loadingList: false,
  loadingDetail: false,
  busySend: false,
  busyAction: false,
  error: '',
  notice: '',
  // 已改选版本但还未重新合成（选片零计费、不改成片，需提示用户再走一次本地合成）
  selectionDirty: false,
  // 参考附件托盘（仅当前会话；切会话/离开即清空，避免旧素材错挂新会话）
  attachments: [] as AttachmentItem[],
  // [batch5] 首轮预设选择（风格 ≤6 / 角色 ≤4）：项目级软提示旁信道，切会话 / 回首页即清
  stylePresetIds: [] as number[],
  characterPresetIds: [] as number[],
  // 乐观上屏队列：发送即显示用户气泡，服务端确认（同 requestKey 消息落列表）后消失；失败即撤回
  pendingMessages: [] as { id: string; content: string }[],
})

// 刷新调度 / 确认键 / 立项编辑态外抽（守住本文件 800 行红线；语义逐字不变）
const polling = createPolling({
  detailOf: () => state.detail,
  currentIdOf: () => state.currentId,
  refresh: fetchDetail,
})
const { ensurePolling, stopPolling, wireSocket } = polling
const confirmState = createCreationConfirm(() => state.detail)
const { confirmKey, decisionKey, projectDraft, projectEditable } = confirmState
const syncConfirmKey = confirmState.syncConfirmKey
const syncDecisionKey = confirmState.syncDecisionKey
const syncProjectDraft = confirmState.syncProjectDraft
const projectOverrides = confirmState.projectOverrides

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

// 附件域抽为 composable：与主状态机共享同一 reactive state；uploadItem 经此反向注入 first-input 的上传钩子（闭包惰性取 attachments，构造后恒可解析）
const first = createFirstInput(state, {
  commit,
  upload: (item) => attachments.uploadItem(item),
  polling: ensurePolling,
  optimistic: { add: addPending, drop: dropPending },
})
// 局部返修独立成 composable（不继续膨胀本文件）：解析预览 / 确认闸 / 幂等键全在其内，切会话与离开时 reset
const rework = createRework(state, { commit, polling: ensurePolling })
// chain 段间批准续跑独立成 composable（G1，同样为守住本文件工程红线而外抽）
const chain = createChainAdvance(state, { commit, polling: ensurePolling })
// route 确认的承接 target/approval 状态外抽；本文件仅薄委托（决策修订即作废旧批准）
const route = useRouteContinuity(computed(() => state.detail))
const routeContinuity = route.cx
const attachments = createAttachments(state, {
  viewEpoch: () => viewEpoch,
  commit,
  first,
  errText,
})
let viewEpoch = 0
let autoFirstId = 0
let retryTicket = { signature: '', key: '' }
let sendTicket = { signature: '', key: '' }
let gateTicket = { signature: '', key: '' }
let selectionTicket = { signature: '', key: '' }
let recomposeTicket = { signature: '', key: '' }

function errText(e: unknown): string {
  if (e instanceof ApiError) return e.message
  return e instanceof Error ? e.message : String(e)
}

/** 提交响应：仅当仍停留在同一会话时写入，防止旧请求覆盖新会话（异步竞态红线） */
function commit(id: number, detail: CreationDetail): void {
  if (id !== state.currentId) return
  state.detail = detail
  // run 一旦重新推进（含本地重合成），选定版本正在落到新成片上 → 摘掉「待重新合成」提示
  if (RUNNING_STATUSES.has(detail.progress?.status ?? ''))
    state.selectionDirty = false
  first.observe(detail)
  polling.syncRooms()
  syncConfirmKey()
  syncDecisionKey()
  syncProjectDraft()
}
async function fetchDetail(id: number): Promise<void> {
  const token = viewEpoch
  const prior = state.detail
  try {
    const detail = await creationChatApi.detail(id)
    if (token === viewEpoch && prior === state.detail && !first.busy.value)
      commit(id, detail)
  } catch (e) {
    if (token === viewEpoch && id === state.currentId) state.error = errText(e)
  }
}

// ===== 公开动作 =====

/**
 * 拉取创作记录列表：只重读「最近 sessionsWindow 条」这一段前缀（offset 恒为 0）。
 * 列表按 updatedAt 倒序，删除或更新都会让行在窗口里位移；按 offset 往后跳会漏掉被顶进
 * 已读区间的那条——它既不在界面上也不在游标里，「显示更多」就永远清不掉（按钮一直亮着）。
 * 前缀重读没有这个问题：每次都是服务端当前快照，条数与总数同批取回。
 */
// 序号闸而非布尔闸：展开请求在途时删掉一条，被吞掉的那次重读会把「共 N」留在删除前的值上，
// 与已显示条数的差值从此对不上；改成后发优先，旧快照只作废、不覆盖界面。
let sessionsSeq = 0
async function loadSessions(): Promise<void> {
  const seq = ++sessionsSeq
  state.loadingList = true
  state.error = ''
  try {
    const asked = state.sessionsWindow
    const res = await creationChatApi.list(`?limit=${asked}&offset=0`)
    if (seq !== sessionsSeq) return
    state.sessions = res.items
    state.sessionsTotal = res.total
    // 返回不足请求数、而总数又更大 = 被响应体量闸截短，不是到底了；此时停止许诺更多
    state.sessionsCapped =
      res.items.length < asked && res.total > res.items.length
  } catch (e) {
    if (seq === sessionsSeq) state.error = errText(e)
  } finally {
    if (seq === sessionsSeq) state.loadingList = false
  }
}

/** 展开下一批：窗口变大后重读前缀，已显示的只增不减 */
function moreSessions(): void {
  state.sessionsWindow += SESSIONS_PAGE
  void loadSessions()
}

async function open(id: number): Promise<void> {
  wireSocket()
  if (id !== state.currentId) {
    first.detach()
    rework.reset()
    // 续段 busy 属会话级在途状态：切会话必须释放（否则单例置灰继承到新会话，只能整页刷新）
    chain.reset()
    viewEpoch++
    autoFirstId = 0
    state.currentId = id
    state.detail = null
    state.attachments = []
    state.stylePresetIds = []
    state.characterPresetIds = []
    state.busySend = false
    state.busyAction = false
    state.error = ''
    state.notice = ''
    clearPending()
    confirmKey.hash = ''
    decisionKey.hash = ''
    retryTicket = { signature: '', key: '' }
    sendTicket = { signature: '', key: '' }
    gateTicket = { signature: '', key: '' }
    selectionTicket = { signature: '', key: '' }
    recomposeTicket = { signature: '', key: '' }
    state.selectionDirty = false
    projectDraft.dirty = false
  }
  const token = viewEpoch
  const auto = autoFirstId === id
  autoFirstId = 0
  state.loadingDetail = true
  try {
    const detail = await creationChatApi.detail(id)
    if (token !== viewEpoch || id !== state.currentId) return
    first.activate(detail)
    commit(id, detail)
    if (auto && first.active.value)
      void first.submit(first.state.ticket!.content)
  } catch (e) {
    if (token === viewEpoch && id === state.currentId) state.error = errText(e)
  } finally {
    if (token === viewEpoch && id === state.currentId)
      state.loadingDetail = false
    ensurePolling()
  }
}

/** 首页先取得零模型调用草稿；详情接收同一票据后才上传并提交规划。 */
async function startIdea(content: string): Promise<number | null> {
  const id = await first.start(content)
  if (id) autoFirstId = id
  return id
}

function enterHome(): void {
  leave()
  first.home()
  state.detail = null
  state.error = ''
  state.notice = ''
}

async function send(content: string, replan = false): Promise<boolean> {
  if (first.active.value) return first.submit(content, replan)
  const id = state.currentId
  const token = viewEpoch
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
    if (token !== viewEpoch || id !== state.currentId) return false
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
    if (id === state.currentId && (detail.session.plan || detail.session.runId))
      state.attachments = []
    sendTicket = { signature: '', key: '' }
    return true
  } catch (e) {
    dropPending(sendTicket.key)
    if (id === state.currentId) state.error = errText(e)
    return false
  } finally {
    clearInterval(inflight)
    if (token === viewEpoch) state.busySend = false
  }
}

/** 单发动作：同一时刻只允许一个；失败把错误落回发起它的会话（切走后不污染新会话）。 */
async function solo(
  run: (id: number) => Promise<CreationDetail>,
): Promise<void> {
  const id = state.currentId
  if (!id || state.busyAction) return
  state.busyAction = true
  state.error = ''
  try {
    commit(id, await run(id))
  } catch (e) {
    if (id === state.currentId) state.error = errText(e)
  } finally {
    state.busyAction = false
  }
}

const refreshPreflight = () => solo((id) => creationChatApi.preflight(id))

/** 改配乐档位：立即写服务端（重跑预检 + 重算哈希），因此确认按钮回到未确认态，须重新点「开始制作」。 */
const setMusic = (mode: 'library' | 'generated' | 'off') =>
  solo((id) => creationChatApi.bindMusic(id, mode))

async function confirm(
  acceptUnpriced: boolean,
  reviewGate = false,
  resolution?: string,
  brandApply = true,
  subtitleBurn = true,
): Promise<number | null> {
  const s = state.detail?.session
  const id = state.currentId
  if (!s || !id || s.status !== 'ready' || !s.planHash || state.busyAction)
    return null
  if (
    !confirmKey.key ||
    confirmKey.hash !== s.planHash ||
    confirmKey.revision !== s.planRevision
  )
    syncConfirmKey()
  state.busyAction = true
  state.error = ''
  try {
    const { runId } = await creationChatApi.confirm(id, {
      planRevision: s.planRevision,
      planHash: s.planHash,
      idempotencyKey: confirmKey.key,
      acceptUnpriced,
      // 确认才立项：携带用户覆盖过的立项字段（不入 planHash，非法值服务端回落真源并在对话中说明）
      ...(projectOverrides() ? { project: projectOverrides() } : {}),
      // 勾选审阅 → 服务端改用同构变体模板；不勾选不传该键（缺省 false，请求体与旧版逐字一致）
      ...(reviewGate ? { reviewGate: true } : {}),
      // 画质选择：不选不传键（服务端用模型默认档，请求体与旧版逐字一致）；不入 planHash，改档不触发重新规划
      ...(resolution ? { resolution } : {}),
      // 品牌叠加：默认继承（true）不传该键（请求体与旧版逐字一致）；仅逐次关闭时传 false。不入 planHash、零计费
      ...(brandApply === false ? { brandApply: false } : {}),
      // 字幕烧录：默认烧（true）不传该键；仅逐次关闭时传 false（成片不含硬字幕、字幕文件仍生成）。不入 planHash、零计费
      ...(subtitleBurn === false ? { subtitleBurn: false } : {}),
    })
    await fetchDetail(id)
    // 立项已随确认完成：编辑态交回服务端真值（转正后的项目信息只读展示）
    projectDraft.dirty = false
    syncProjectDraft()
    ensurePolling()
    return runId
  } catch (e) {
    if (id === state.currentId) state.error = errText(e)
    return null
  } finally {
    state.busyAction = false
  }
}

/** 当前会话是否为 route 执行形态（agent 且 decision.mode≠easy）：决定确认走 easy 原路还是 route 分派 */
const isRoute = computed(() => {
  const s = state.detail?.session
  return !!s?.agentMode && !!s.decision && s.decision.mode !== 'easy'
})

/**
 * route 确认（template/chain/synth）：携 decisionHash+decisionRevision 走服务端 confirmRoute 分派。
 * 与 easy confirm 彻底分道：不携 easy 专属字段（reviewGate/resolution/brandApply/subtitleBurn，服务端 strict 会拒），零回归。
 * withContinuity=true 时必须已有当前决策目标的批准（由 AgentDecisionCard 打开共享预览冻结），否则零请求。
 */
async function confirmRoute(
  acceptUnpriced = false,
  options: { withContinuity?: boolean } = {},
): Promise<number | null> {
  const s = state.detail?.session
  const id = state.currentId
  if (
    !s ||
    !id ||
    s.status !== 'ready' ||
    !s.decisionHash ||
    !isRoute.value ||
    state.busyAction
  )
    return null
  const withContinuity = options.withContinuity === true
  const approval = routeContinuity.approval.value
  if (withContinuity && !approval) {
    state.error = '请先打开承接预览并冻结批准，再确认执行计划（未批准不会提交）'
    return null
  }
  if (
    !decisionKey.key ||
    decisionKey.hash !== s.decisionHash ||
    decisionKey.revision !== s.planRevision
  )
    syncDecisionKey()
  state.busyAction = true
  state.error = ''
  try {
    const outcome = await confirmRouteEntry(
      { chat: { confirm: creationChatApi.confirm } },
      {
        sessionId: id,
        decisionRevision: s.planRevision,
        decisionHash: s.decisionHash,
        idempotencyKey: decisionKey.key,
        acceptUnpriced,
        ...(projectOverrides() ? { project: projectOverrides()! } : {}),
        withContinuity,
        approval,
      },
    )
    if (!outcome.sent) {
      state.error = outcome.message
      return null
    }
    const { runId } = outcome.result
    await fetchDetail(id)
    projectDraft.dirty = false
    syncProjectDraft()
    ensurePolling()
    return runId
  } catch (e) {
    if (id === state.currentId) state.error = errText(e)
    return null
  } finally {
    state.busyAction = false
  }
}

async function cancel(): Promise<void> {
  const id = state.currentId
  if (!id || state.busyAction) return
  state.busyAction = true
  state.error = ''
  try {
    commit(id, await creationChatApi.cancel(id))
    ensurePolling()
  } catch (e) {
    if (id === state.currentId) state.error = errText(e)
  } finally {
    state.busyAction = false
  }
}

async function retry(
  verifiedFailedTaskIds: number[],
  acceptUnpriced = false,
  acceptConfigDrift = false,
): Promise<number | null> {
  const s = state.detail?.session
  const p = state.detail?.progress
  const id = state.currentId
  if (
    !s ||
    !p ||
    !id ||
    !s.planHash ||
    state.busyAction ||
    !p.recovery.resumable
  )
    return null
  const token = viewEpoch
  const drift = p.recovery.configDrift ?? []
  if (drift.some((d) => d.to === null)) {
    state.error =
      '当前无可用配置，请检查实例是否启用、协议是否合格及凭据是否可用，再更新状态。'
    return null
  }
  if (
    p.recovery.requiredTaskIds.some(
      (taskId) => !verifiedFailedTaskIds.includes(taskId),
    ) ||
    (p.recovery.unpriced.length && !acceptUnpriced) ||
    (drift.length && !acceptConfigDrift)
  ) {
    state.error = '请完成任务核实、未计价及配置变化确认后恢复。'
    return null
  }
  const verified = [...new Set(verifiedFailedTaskIds)].sort((a, b) => a - b)
  const signature = JSON.stringify([
    id,
    p.runId,
    s.planRevision,
    s.planHash,
    p.status,
    p.uncertainTasks,
    verified,
    acceptUnpriced,
    drift,
    acceptConfigDrift,
  ])
  if (signature !== retryTicket.signature)
    retryTicket = { signature, key: newRequestKey('rt') }
  state.busyAction = true
  state.error = ''
  try {
    const { runId } = await creationChatApi.retry(id, {
      planRevision: s.planRevision,
      planHash: s.planHash,
      idempotencyKey: retryTicket.key,
      acceptUnpriced,
      runId: p.runId,
      verifiedFailedTaskIds: verified,
      ...(drift.length && acceptConfigDrift ? { acceptConfigDrift: true } : {}),
    })
    if (token !== viewEpoch || id !== state.currentId) return null
    await fetchDetail(id)
    if (token !== viewEpoch || id !== state.currentId) return null
    ensurePolling()
    return runId
  } catch (e) {
    if (token === viewEpoch && id === state.currentId) {
      state.error = errText(e)
      if (e instanceof ApiError && e.code === 'configuration_changed')
        await fetchDetail(id)
    }
    return null
  } finally {
    if (token === viewEpoch && id === state.currentId) state.busyAction = false
  }
}

/**
 * 审阅决策：approve 继续制作；reject 缺省整阶段重做，携带 shotIds 时只重做被点名镜头
 * （均会再次调用图片/视频生成，调用方必须已二次确认费用）。
 * 同签名（会话+run+步骤+决策+意见+驳回范围）复用幂等键：连点不重复决策；改意见/决策/范围即新键。
 */
async function decideGate(
  stepKey: string,
  decision: CreationGateDecision,
  note?: string,
  shotIds?: string[],
): Promise<boolean> {
  const p = state.detail?.progress
  const id = state.currentId
  if (!id || !p?.review || state.busyAction) return false
  const shotScope = shotIds?.length ? [...new Set(shotIds)].sort() : undefined
  const signature = JSON.stringify([
    id,
    p.runId,
    stepKey,
    decision,
    note?.trim() ?? '',
    shotScope ?? [],
  ])
  if (signature !== gateTicket.signature)
    gateTicket = { signature, key: newRequestKey('gate') }
  state.busyAction = true
  state.error = ''
  try {
    commit(
      id,
      await creationChatApi.gate(id, {
        stepKey,
        decision,
        ...(note?.trim() ? { note: note.trim() } : {}),
        ...(shotScope ? { shotIds: shotScope } : {}),
        idempotencyKey: gateTicket.key,
      }),
    )
    // 决策后 run 已转 queued/running（驳回重跑同理）：恢复轮询把新进度接回来
    ensurePolling()
    gateTicket = { signature: '', key: '' }
    return true
  } catch (e) {
    if (id === state.currentId) state.error = errText(e)
    return false
  } finally {
    state.busyAction = false
  }
}

/**
 * 选定某镜的在用版本（零计费、不触发执行）：只提交这一镜的改动，
 * 未提及镜头由服务端按在用值补全（子集替换语义不外露）；成功后需再走重新合成才落到成片。
 */
async function applySelection(
  stepKey: CreationCandidateStep,
  shotId: string,
  assetId: number,
): Promise<boolean> {
  const id = state.currentId
  const runId = state.detail?.progress?.runId
  if (!id || !runId || state.busyAction) return false
  const signature = JSON.stringify([id, runId, stepKey, shotId, assetId])
  if (signature !== selectionTicket.signature)
    selectionTicket = { signature, key: newRequestKey('sel') }
  state.busyAction = true
  state.error = ''
  try {
    commit(
      id,
      await creationChatApi.selectShots(id, {
        stepKey,
        picks: [{ shot_id: shotId, asset_id: assetId }],
        idempotencyKey: selectionTicket.key,
      }),
    )
    if (id === state.currentId) state.selectionDirty = true
    state.notice = '已选定该版本；重新合成后成片才会用上这一版。'
    selectionTicket = { signature: '', key: '' }
    return true
  } catch (e) {
    if (id === state.currentId) state.error = errText(e)
    return false
  } finally {
    state.busyAction = false
  }
}

/**
 * 本地重新合成：仅重置合成步（不调用任何付费生成模型），但会重跑一段本地处理。
 * 成功后作废幂等键：下一次主动重合成必须是真的再次执行（与审阅决策同一先例）。
 */
async function recompose(subtitleBurn?: boolean): Promise<boolean> {
  const id = state.currentId
  const runId = state.detail?.progress?.runId
  if (!id || !runId || state.busyAction) return false
  // 签名含 subtitleBurn：开关取值一变→换新幂等键（否则同键会被服务端去重→重合成不生效）
  const signature = JSON.stringify([
    id,
    runId,
    'recompose',
    subtitleBurn ?? null,
  ])
  if (signature !== recomposeTicket.signature)
    recomposeTicket = { signature, key: newRequestKey('rec') }
  state.busyAction = true
  state.error = ''
  try {
    commit(
      id,
      await creationChatApi.recompose(id, {
        idempotencyKey: recomposeTicket.key,
        ...(subtitleBurn === undefined ? {} : { subtitleBurn }),
      }),
    )
    if (id === state.currentId) state.selectionDirty = false
    ensurePolling()
    recomposeTicket = { signature: '', key: '' }
    return true
  } catch (e) {
    if (id === state.currentId) state.error = errText(e)
    return false
  } finally {
    state.busyAction = false
  }
}

/**
 * 毕业通道：把已确认并已开始制作的方案升级到专业链（同项目）。
 * episode=专业单集成片（mengbao-episode）；series=连载立项（series-setup）。
 * 服务端仅建 queued run、零计费不自动 start；成功后刷新会话（展示毕业消息）并回传 runId 供页面跳转专业工作台。
 */
async function graduate(
  mode: 'episode' | 'series',
): Promise<CreationGraduateResult | null> {
  const id = state.currentId
  if (!id || state.busyAction) return null
  state.busyAction = true
  state.error = ''
  try {
    const res = await creationChatApi.graduate(id, { mode })
    await fetchDetail(id)
    return res
  } catch (e) {
    if (id === state.currentId) state.error = errText(e)
    return null
  } finally {
    state.busyAction = false
  }
}

async function refreshStatus(): Promise<void> {
  const id = state.currentId
  if (!id || state.loadingDetail) return
  state.loadingDetail = true
  try {
    await fetchDetail(id)
    ensurePolling()
  } finally {
    if (id === state.currentId) state.loadingDetail = false
  }
}

function leave(): void {
  first.detach()
  rework.reset()
  chain.reset()
  viewEpoch++
  autoFirstId = 0
  state.busySend = false
  state.busyAction = false
  retryTicket = { signature: '', key: '' }
  sendTicket = { signature: '', key: '' }
  gateTicket = { signature: '', key: '' }
  selectionTicket = { signature: '', key: '' }
  recomposeTicket = { signature: '', key: '' }
  state.selectionDirty = false
  stopPolling()
  state.currentId = 0
  clearPending()
  state.attachments = []
  state.stylePresetIds = []
  state.characterPresetIds = []
}

/**
 * 删除会话（清理「聊了一半放弃」的记录）。
 * 服务端判定删除范围：未立项 → 连同影子项目一并回收（不留不可见行）；已立项 → 只删对话记录，项目保留。
 * 返回服务端结果供页面如实转告（失败时写 state.error，不假称已删）。
 */
async function removeSession(id: number): Promise<CreationDeleteResult | null> {
  state.error = ''
  try {
    const res = await creationChatApi.remove(id)
    first.clear(id)
    // 先就地摘掉这张卡（即时反馈），再重读前缀取服务端快照的条数与总数——界面不自己做减法，
    // 漏算一次「共 N」就永久对不上，而按钮的显隐正取决于这个差值
    const shown = state.sessions.some((x) => x.id === id)
    state.sessions = state.sessions.filter((x) => x.id !== id)
    // 摘掉的是当前窗口里的行就同批把总数减一：重读落地前（或重读失败时）这两个数不能互相矛盾，
    // 否则「还有 1 条」会在差额上永久亮着。行本来不在窗口里（从详情页删）就不减，交给重读对齐。
    if (shown) state.sessionsTotal = Math.max(0, state.sessionsTotal - 1)
    await loadSessions()
    if (state.currentId === id) {
      stopPolling()
      state.currentId = 0
      state.detail = null
      clearPending()
    }
    return res
  } catch (e) {
    state.error = errText(e)
    return null
  }
}

// 参考附件登记与逐镜绑定域已抽至 use-creation-attachments.ts（createAttachments）；本文件仅经 attachments.* 转发，行为逐字不变

const modeLabel = computed<CreationMode | null>(
  () => state.detail?.session.plan?.mode ?? null,
)

export function useEasyCreate() {
  return {
    state,
    first,
    rework,
    advanceChain: chain.advanceChain,
    advanceBusy: chain.advanceBusy,
    attachmentsLocked: attachments.attachmentsLocked,
    enterHome,
    replaceAttachmentFile: attachments.replaceAttachmentFile,
    confirmKey,
    decisionKey,
    isRoute,
    projectDraft,
    projectEditable,
    modeLabel,
    canConfirm: computed(
      () =>
        state.detail?.session.status === 'ready' &&
        !!state.detail?.session.preflight?.execution,
    ),
    hasUnpriced: computed(
      () =>
        (state.detail?.session.preflight?.estimate.unpriced.length ?? 0) > 0,
    ),
    loadSessions,
    moreSessions,
    open,
    startIdea,
    send,
    refreshPreflight,
    setMusic,
    refreshStatus,
    confirm,
    confirmRoute,
    openRouteContinuity: route.open,
    routeContinuity,
    cancel,
    retry,
    graduate,
    decideGate,
    applySelection,
    recompose,
    leave,
    removeSession,
    addAttachment: attachments.addAttachment,
    addAssetReference: attachments.addAssetReference,
    changeAttachmentRole: attachments.changeAttachmentRole,
    setAttachmentShot: attachments.setAttachmentShot,
    removeAttachment: attachments.removeAttachment,
    retryAttachment: attachments.retryAttachment,
    uploadingAttachments: attachments.uploadingAttachments,
    readyAttachmentCount: attachments.readyAttachmentCount,
    addPending,
    dropPending,
    clearPending,
    ensurePolling,
    stopPolling,
    errText,
  }
}
