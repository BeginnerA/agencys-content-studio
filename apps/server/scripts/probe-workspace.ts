/**
 * 对话工作区探针：真库隔离环境 + 注入假模型通道与假工具执行（零网络、零计费）。
 * 覆盖：准备会话幂等、发起轮次立即返回与后台收口、ask_user 挂起与回答续跑、
 * present_result 防伪与版本创建、propose_changes 挂起与批准/拒绝、并发轮次拒绝、挂起期间补充的话记账并随消息链进模型、交付当轮再开卡时回答仍送回模型、取消、启动恢复与读模型回放、
 * 条目级删除（同主回收影子项目 / 异主归属闸零写入与旧入口降级口径 / 在途轮次与在途 run 拒绝 / 已立项只删对话 / 旧版会话挡下）。
 * 手动执行：cd apps/server && npx tsx scripts/probe-workspace.ts
 */
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('workspace')

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-workspace')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const { db, initDb } = await import('../src/db')
  const { and, asc, eq } = await import('drizzle-orm')
  const { assets, creationSessions, creationTurnEvents, creationTurns, creationVersions, pipelineRuns, pipelineSteps, projects, usageRecords } = await import('../src/db/schema')
  const { writeTextAsset } = await import('../src/services/storage')
  const engine = await import('../src/services/creation-workspace/turn-engine')
  const reader = await import('../src/services/creation-workspace/read')

  await initDb()

  type ScriptStep = { content?: string; toolCalls?: Array<{ id: string; name: string; arguments: string }>; reasoningContent?: string }
  interface ChatCall {
    content: string
    toolCalls: Array<{ id: string; name: string; arguments: string }>
    usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null
    finishReason: string | null
    reasoningContent?: string | null
  }
  function scriptedChat(steps: ScriptStep[]) {
    const calls: Array<Array<Record<string, unknown>>> = []
    const deltas: string[] = []
    let index = 0
    const chat = async (_endpoint: unknown, messages: Record<string, unknown>[], _options: unknown, onDelta?: (delta: string) => void): Promise<ChatCall> => {
      calls.push(JSON.parse(JSON.stringify(messages)) as Array<Record<string, unknown>>)
      const step = steps[index]
      index += 1
      if (!step) throw new Error('假模型脚本已耗尽')
      if (step.content) {
        onDelta?.(step.content)
        deltas.push(step.content)
      }
      return {
        content: step.content ?? '',
        toolCalls: (step.toolCalls ?? []).map((tc) => ({ ...tc })),
        usage: { promptTokens: 12, completionTokens: 6, totalTokens: 18 },
        finishReason: step.toolCalls?.length ? 'tool_calls' : 'stop',
        reasoningContent: step.reasoningContent ?? null,
      }
    }
    return { chat, calls, deltas }
  }
  const fakeEndpoint = async () => ({
    baseUrl: 'http://127.0.0.1:1',
    apiKey: 'probe-key',
    model: 'probe-model',
    providerKey: 'probe',
    vision: false,
  })
  const req_timeout_ms = 2500
  const toolCall = (id: string, name: string, args: Record<string, unknown>) => ({
    id,
    name,
    arguments: JSON.stringify(args),
  })

  const prepared = await engine.prepareWorkspace({
    content: '做一条 30 秒咖啡科普短视频，轻松一点',
    requestKey: 'probe_ws_prepare_main',
  })
  const sessionId = prepared.sessionId
  const projectId = prepared.projectId
  const [videoRow] = await db
    .insert(assets)
    .values({
      projectId,
      kind: 'video',
      purpose: 'final_video',
      name: '成片.mp4',
      mime: 'video/mp4',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
    .returning()
  const videoId = videoRow!.id
  const shotAsset = await writeTextAsset(projectId, {
    name: 'agent-plan-shots.json',
    content: JSON.stringify({
      shots: [
        { id: 's1', image_prompt: '旧画面：清晨咖啡馆', motion_prompt: '缓慢推镜', duration: 5, lines: ['你好'] },
        { id: 's2', image_prompt: '咖啡豆特写', motion_prompt: '微距轻推', duration: 5, lines: ['现磨'] },
      ],
    }),
    purpose: 'agent_plan_shots',
  })
  check(shotAsset.id > 0 && videoId > 0, '夹具资产已就绪（成片占位 + 镜头清单文本资产）')

  let answerCallId = ''
  let proposalCallId = ''
  let turn1Id = 0
  let turn2Id = 0

  const sections: string[] = ['prepare', 'deliver', 'modify', 'reject-and-validate', 'cancel-and-read', 'multi-tool', 'awaiting-delivery', 'run-finalize', 'routes', 'recover', 'continue-command', 'pending-note', 'present-then-card', 'stranded-note', 'resume', 'delete']
  const runners: Record<string, () => Promise<void>> = {
    async prepare() {
      const again = await engine.prepareWorkspace({
        content: '做一条 30 秒咖啡科普短视频，轻松一点',
        requestKey: 'probe_ws_prepare_main',
      })
      check(again.sessionId === sessionId && again.projectId === projectId, '准备会话按 requestKey 幂等（同键返回同一会话与项目）')
      const [session] = await db.select().from(creationSessions).where(eq(creationSessions.id, sessionId))
      const [project] = await db.select().from(projects).where(eq(projects.id, projectId))
      check(session?.runtimeVersion === 2 && session?.status === 'idle', '新会话 runtimeVersion=2 且初始状态 idle')
      check(project?.status === 'draft', '新会话的影子项目保持 draft（首次交付后才转正）')
      let rejectedAttachment = false
      try {
        await engine.startTurn({ sessionId, content: '带一个不存在的参考', requestKey: 'probe_ws_turn_bad_att', attachmentIds: [999999] }, { chat: scriptedChat([]).chat, resolveEndpoint: fakeEndpoint })
      } catch (error) {
        rejectedAttachment = (error as { code?: string }).code === 'bad_attachment'
      }
      check(rejectedAttachment, '不存在的参考资产被拒绝（bad_attachment）')
    },

    async deliver() {
      const script = scriptedChat([{ toolCalls: [toolCall('c1', 'ask_user', { question: '想要哪种风格？', options: ['轻松科普', '严肃讲解'] })] }, { toolCalls: [toolCall('c2', 'compose', {})] }, { toolCalls: [toolCall('c3', 'present_result', { summary: '做好了一版 30 秒咖啡短视频', asset_ids: [videoId] })] }])
      const fakeTool = async (_turn: unknown, name: string) => {
        if (name === 'compose') return { ok: true as const, asset_ids: [videoId], step_id: 1 }
        return { ok: false as const, error: { code: 'unexpected_tool', message: `探针未预期工具 ${name}` }, step_attribution: 'not_created' as const }
      }
      const started = await engine.startTurn({ sessionId, content: '做一条 30 秒咖啡科普短视频，轻松一点', requestKey: 'probe_ws_turn_1' }, { chat: script.chat as never, resolveEndpoint: fakeEndpoint, executeTool: fakeTool as never })
      turn1Id = started.turnId
      check(!started.duplicate && turn1Id > 0, '发起首轮返回 turnId（非重复）')
      await started.done
      const [turn] = await db.select().from(creationTurns).where(eq(creationTurns.id, turn1Id))
      const pending = JSON.parse(turn?.pendingPayload ?? 'null') as { callId?: string; question?: string; options?: string[] } | null
      check(turn?.status === 'waiting_user' && turn?.pendingKind === 'ask', 'ask_user 调用后本轮挂起为 waiting_user（ask）')
      check(pending?.question === '想要哪种风格？' && pending?.options?.length === 2, '挂起载荷携带问题与选项')
      answerCallId = pending?.callId ?? ''
      const [sessionMid] = await db.select().from(creationSessions).where(eq(creationSessions.id, sessionId))
      check(sessionMid?.status === 'waiting_user' && sessionMid?.activeTurnId === turn1Id, '会话随轮次进入 waiting_user 并指向活动轮次')
      const eventsMid = await db.select().from(creationTurnEvents).where(eq(creationTurnEvents.turnId, turn1Id)).orderBy(asc(creationTurnEvents.seq))
      const typesMid = eventsMid.map((e) => e.type)
      check(typesMid.includes('user_message') && typesMid.includes('turn_started') && typesMid.includes('tool_started') && typesMid.includes('ask_user'), '事件流含 user_message / turn_started / tool_started / ask_user')
      let busyRejected = false
      try {
        await engine.startTurn({ sessionId, content: '再来一条', requestKey: 'probe_ws_turn_busy' }, { chat: scriptedChat([]).chat as never, resolveEndpoint: fakeEndpoint })
      } catch (error) {
        busyRejected = (error as { code?: string }).code === 'awaiting_answer'
      }
      check(busyRejected, '挂起等待回答期间发新消息被拒（awaiting_answer）')
      const dup = await engine.startTurn({ sessionId, content: '做一条 30 秒咖啡科普短视频，轻松一点', requestKey: 'probe_ws_turn_1' }, { chat: scriptedChat([]).chat as never, resolveEndpoint: fakeEndpoint })
      check(dup.duplicate && dup.turnId === turn1Id, '同 requestKey 重发返回原轮次（幂等）')
      const resumed = await engine.answerTurn({ sessionId, turnId: turn1Id, callId: answerCallId, answer: '轻松科普' }, { chat: script.chat as never, resolveEndpoint: fakeEndpoint, executeTool: fakeTool as never })
      await resumed.done
      check(script.deltas.length === 0, '本脚本无叙述增量（纯工具轮）')
      const [turnDone] = await db.select().from(creationTurns).where(eq(creationTurns.id, turn1Id))
      check(turnDone?.status === 'completed' && turnDone?.summary === '做好了一版 30 秒咖啡短视频', '回答后续跑完成并落交付摘要')
      const usageRows = turnDone?.runId ? await db.select().from(usageRecords).where(eq(usageRecords.runId, turnDone.runId)) : []
      check(!!turnDone?.runId && usageRows.length >= 2 && usageRows.every((row) => row.runId === turnDone.runId), '首个工具调用之前的模型用量也归属到本轮 runId')
      const callsAfterResume = script.calls.length
      check(callsAfterResume === 3, '挂起续跑复用同一消息链（共三次模型调用）')
      const secondCallMessages = JSON.stringify(script.calls[1] ?? [])
      check(secondCallMessages.includes('轻松科普'), '续跑的模型消息里带有用户回答的 tool result')
      const detail = (await reader.workspaceDetail(sessionId)) as {
        versions: Array<{ id: number; versionNo: number; parentVersionId: number | null; assetIds: number[]; manifest: { primary_asset_id?: number; shots?: unknown[] } }>
        session: { currentVersionId: number | null; status: string; activeTurnId: number | null }
        project: { status: string } | null
      }
      const v1 = detail.versions[0]
      check(detail.versions.length === 1 && v1?.versionNo === 1 && v1?.parentVersionId === null, '首轮交付生成版本 v1（无父版本）')
      check(v1?.assetIds.includes(videoId) === true && v1?.manifest.primary_asset_id === videoId, '版本资产与主产物指向交付编号')
      check(v1?.manifest.shots?.length === 2, '版本 manifest 带入镜头清单（供后续改动 diff）')
      check(detail.session.currentVersionId === v1?.id && detail.session.status === 'idle' && detail.session.activeTurnId === null, '交付后会话指回当前版本并回到 idle')
      check(detail.project?.status === 'active', '首次交付后影子项目转正为 active')
    },

    async modify() {
      const script = scriptedChat([
        { toolCalls: [toolCall('m1', 'get_version', {})] },
        {
          toolCalls: [
            toolCall('m2', 'propose_changes', {
              reason: '把第一镜改成夜晚，第二镜拉长',
              changes: [
                { shot_id: 's1', field: 'image_prompt', to: '夜晚霓虹街景' },
                { shot_id: 's2', field: 'duration', to: '6' },
              ],
            }),
          ],
        },
        { toolCalls: [toolCall('m3', 'compose', {})] },
        {
          toolCalls: [
            toolCall('m4', 'present_result', {
              summary: '已把第一镜改成夜晚，第二镜拉长到 6 秒',
              change_note: '第一镜改夜景、第二镜拉长到 6 秒',
              asset_ids: [videoId],
            }),
          ],
        },
      ])
      const fakeTool = async (_turn: unknown, name: string) => {
        if (name === 'compose') return { ok: true as const, asset_ids: [videoId], step_id: 2 }
        return { ok: false as const, error: { code: 'unexpected_tool', message: `探针未预期工具 ${name}` }, step_attribution: 'not_created' as const }
      }
      const started = await engine.startTurn({ sessionId, content: '第一镜改成夜晚，第二镜拉长到 6 秒', requestKey: 'probe_ws_turn_2' }, { chat: script.chat as never, resolveEndpoint: fakeEndpoint, executeTool: fakeTool as never })
      turn2Id = started.turnId
      await started.done
      const [turn] = await db.select().from(creationTurns).where(eq(creationTurns.id, turn2Id))
      const pending = JSON.parse(turn?.pendingPayload ?? 'null') as {
        callId?: string
        targets?: Array<{ shot_id: string; field: string; from: string; to: string }>
      } | null
      check(turn?.status === 'waiting_user' && turn?.pendingKind === 'approval', 'propose_changes 后本轮挂起为 waiting_user（approval）')
      proposalCallId = pending?.callId ?? ''
      check(pending?.targets?.length === 2, '改动预览含两处目标')
      check(pending?.targets?.[0]?.from === '旧画面：清晨咖啡馆' && pending?.targets?.[0]?.to === '夜晚霓虹街景', '第一处 diff 取当前镜头原值')
      check(pending?.targets?.[1]?.from === '5' && pending?.targets?.[1]?.to === '6', '第二处 diff 将时长数字文本化')
      const getVersionMessages = JSON.stringify(script.calls[1] ?? [])
      check(getVersionMessages.includes('旧画面：清晨咖啡馆'), 'get_version 工具结果里带当前镜头清单')
      const resumed = await engine.answerTurn({ sessionId, turnId: turn2Id, callId: proposalCallId, approved: true }, { chat: script.chat as never, resolveEndpoint: fakeEndpoint, executeTool: fakeTool as never })
      await resumed.done
      const detail = (await reader.workspaceDetail(sessionId)) as {
        versions: Array<{ id: number; versionNo: number; parentVersionId: number | null; changeNote: string | null; summary: string | null; manifest?: { shots?: Array<Record<string, unknown>> } }>
        session: { currentVersionId: number | null }
      }
      const v2 = detail.versions[1]
      const v1 = detail.versions[0]
      check(detail.versions.length === 2 && v2?.versionNo === 2 && v2?.parentVersionId === v1?.id, '批准改动后生成版本 v2 且父版本指向 v1')
      check(v2?.changeNote === '第一镜改夜景、第二镜拉长到 6 秒', '版本记录变更说明')
      check(v2?.manifest?.shots?.[0]?.image_prompt === '夜晚霓虹街景', '批准后的画面改动落进 v2 manifest 镜头清单')
      check(v2?.manifest?.shots?.[1]?.duration === 6, '批准后的时长改动按数字写入 v2 manifest')
      check(detail.session.currentVersionId === v2?.id, '会话当前版本指针前移到 v2')
      const events = await db.select().from(creationTurnEvents).where(eq(creationTurnEvents.turnId, turn2Id)).orderBy(asc(creationTurnEvents.seq))
      check(events.some((e) => e.type === 'changes_proposed') && events.some((e) => e.type === 'user_answer'), '本轮事件含 changes_proposed 与 user_answer')
    },

    async 'reject-and-validate'() {
      // 拒绝改动：回到对话继续说明，不产生新版本
      const rejectScript = scriptedChat([
        {
          toolCalls: [
            toolCall('r1', 'propose_changes', {
              reason: '把第一镜推镜改快',
              changes: [{ shot_id: 's1', field: 'motion_prompt', to: '快速拉近' }],
            }),
          ],
        },
        { content: '好的，这次先不改，等你决定。' },
      ])
      const rejectStarted = await engine.startTurn({ sessionId, content: '第一镜镜头运动再快一点', requestKey: 'probe_ws_turn_3' }, { chat: rejectScript.chat as never, resolveEndpoint: fakeEndpoint })
      await rejectStarted.done
      const [rejectTurn] = await db.select().from(creationTurns).where(eq(creationTurns.id, rejectStarted.turnId))
      const rejectPending = JSON.parse(rejectTurn?.pendingPayload ?? 'null') as { callId?: string } | null
      const rejectResumed = await engine.answerTurn({ sessionId, turnId: rejectStarted.turnId, callId: rejectPending?.callId ?? '', approved: false }, { chat: rejectScript.chat as never, resolveEndpoint: fakeEndpoint })
      await rejectResumed.done
      const [rejectDone] = await db.select().from(creationTurns).where(eq(creationTurns.id, rejectStarted.turnId))
      check(rejectDone?.status === 'completed' && rejectDone?.summary === '好的，这次先不改，等你决定。', '拒绝改动后模型继续对话并正常收口')
      const rejectToolMsg = [...(rejectScript.calls[1] ?? [])].reverse().find((m) => m.role === 'tool') as { content?: string } | undefined
      check(String(rejectToolMsg?.content ?? '').includes('"approved":false'), '拒绝结果作为 tool result 回给模型')
      const detailAfterReject = (await reader.workspaceDetail(sessionId)) as { versions: unknown[] }
      check(detailAfterReject.versions.length === 2, '被拒绝的改动不产生新版本')

      // present_result 编造资产编号：工具报错后模型改口，不建版本
      const invalidScript = scriptedChat([{ toolCalls: [toolCall('b1', 'present_result', { summary: '编造产物', asset_ids: [999999] })] }, { content: '资产编号校验没过，没有生成新版本。' }])
      const invalidStarted = await engine.startTurn({ sessionId, content: '再交付一版', requestKey: 'probe_ws_turn_4' }, { chat: invalidScript.chat as never, resolveEndpoint: fakeEndpoint })
      await invalidStarted.done
      const invalidEvents = await db.select().from(creationTurnEvents).where(eq(creationTurnEvents.turnId, invalidStarted.turnId)).orderBy(asc(creationTurnEvents.seq))
      const failedTool = invalidEvents.find((e) => e.type === 'tool_finished' && JSON.parse(e.payload).ok === false)
      check(!!failedTool && String(JSON.parse(failedTool.payload).error).includes('999999'), 'present_result 引用编造编号被拒（tool_finished 记录失败原因）')
      const detailAfterInvalid = (await reader.workspaceDetail(sessionId)) as { versions: unknown[] }
      check(detailAfterInvalid.versions.length === 2, '交付被拒后不创建版本')
    },

    async 'cancel-and-read'() {
      const started = await engine.startTurn(
        { sessionId, content: '做一个很长的长视频', requestKey: 'probe_ws_turn_5' },
        {
          resolveEndpoint: fakeEndpoint,
          chat: ((_endpoint: unknown, _messages: Record<string, unknown>[], _options: unknown, _onDelta: unknown, signal?: AbortSignal) =>
            new Promise((_resolve, reject) => {
              if (signal?.aborted) return reject(new Error('aborted'))
              signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
            })) as never,
        },
      )
      await new Promise((r) => setTimeout(r, 30))
      await engine.cancelTurn(sessionId, started.turnId)
      await started.done
      const [turn] = await db.select().from(creationTurns).where(eq(creationTurns.id, started.turnId))
      check(turn?.status === 'cancelled', '取消进行中的轮次后状态为 cancelled')
      const [session] = await db.select().from(creationSessions).where(eq(creationSessions.id, sessionId))
      check(session?.status === 'idle' && session?.activeTurnId === null, '取消后会话回到 idle 并释放活动轮次')

      const detail = (await reader.workspaceDetail(sessionId)) as {
        runtimeVersion: number
        turns: Array<{ id: number; events: Array<{ seq: number; type: string }> }>
        versions: Array<{ id: number }>
        currentVersionId: number | null
      }
      check(detail.runtimeVersion === 2 && detail.turns.length === 5, '读模型返回 5 个轮次')
      const allSeq = detail.turns.flatMap((t) => t.events.map((e) => e.seq))
      const ordered = allSeq.every((seq, i) => i === 0 || seq > allSeq[i - 1]!)
      check(allSeq.length > 20 && ordered, '读模型回放的事件序号全程严格递增')
      check(detail.versions.length === 2 && detail.currentVersionId === detail.versions[1]?.id, '读模型当前版本与版本列表一致')
      const list = await reader.pageWorkspaces(10, 0)
      const item = list.items.find((it) => it.id === sessionId)
      check(!!item && item.versionCount === 2 && item.status === 'idle' && list.total >= 1, '工作区列表含该会话且版本计数正确')
    },

    async 'multi-tool'() {
      const script = scriptedChat([{ toolCalls: [toolCall('mt1', 'ask_user', { question: '确认继续吗？', options: ['继续', '停下'] }), toolCall('mt2', 'list_versions', {})] }, { content: '好，按你的选择继续。' }])
      const started = await engine.startTurn({ sessionId, content: '先确认再继续', requestKey: 'probe_ws_turn_multi' }, { chat: script.chat as never, resolveEndpoint: fakeEndpoint })
      await started.done
      const [turn] = await db.select().from(creationTurns).where(eq(creationTurns.id, started.turnId))
      const state = JSON.parse(turn?.loopState ?? '{}') as { messages?: Array<{ role?: string; tool_call_id?: string }> }
      const toolIds = (state.messages ?? []).filter((m) => m.role === 'tool').map((m) => m.tool_call_id)
      check(turn?.status === 'waiting_user' && toolIds.includes('mt1') && toolIds.includes('mt2'), '挂起时同批剩余工具调用也补了占位回执（消息链不缺 tool_call）')
      const pending = JSON.parse(turn?.pendingPayload ?? 'null') as { callId?: string } | null
      const resumed = await engine.answerTurn({ sessionId, turnId: started.turnId, callId: pending?.callId ?? '', answer: '继续' }, { chat: script.chat as never, resolveEndpoint: fakeEndpoint })
      await resumed.done
      const nextMsgs = JSON.stringify(script.calls[1] ?? [])
      check(nextMsgs.includes('继续') && nextMsgs.includes('"tool_call_id":"mt2"'), '续跑请求带回答结果与该批剩余调用的回执')
      const [done] = await db.select().from(creationTurns).where(eq(creationTurns.id, started.turnId))
      check(done?.status === 'completed' && done?.summary === '好，按你的选择继续。', '多工具同批挂起后能正常续跑收口')
    },

    async 'awaiting-delivery'() {
      // 独立会话隔离用例，避免新版本改写共享会话的当前版本资产集
      const isolated = await engine.prepareWorkspace({ content: '成片已产出后模型请求失败', requestKey: 'probe_ws_prepare_awaiting' })
      const awaitingSessionId = isolated.sessionId
      const awaitingProjectId = isolated.projectId
      // 成片已产出后模型请求失败：轮次与内置 run 记「已完成待交付」，保留失败原因且不自动建版本
      const deliverScript = scriptedChat([{ reasoningContent: '推断：照片可以直接拼成成片。', toolCalls: [toolCall('aw1', 'compose', {})] }])
      const awaitingAssetIds: number[] = []
      const fakeTool = async (turn: { id: number }, name: string) => {
        if (name === 'compose') {
          const [turnRow] = await db.select().from(creationTurns).where(eq(creationTurns.id, turn.id))
          const nowMs = Date.now()
          const [asset] = await db
            .insert(assets)
            .values({
              projectId: awaitingProjectId,
              runId: turnRow?.runId ?? null,
              kind: 'video',
              purpose: 'final_video',
              name: '待交付成片.mp4',
              mime: 'video/mp4',
              createdAt: nowMs,
              updatedAt: nowMs,
            })
            .returning()
          awaitingAssetIds.push(asset!.id)
          return { ok: true as const, asset_ids: [asset!.id], step_id: 3 }
        }
        return { ok: false as const, error: { code: 'unexpected_tool', message: `探针未预期工具 ${name}` }, step_attribution: 'not_created' as const }
      }
      const started = await engine.startTurn({ sessionId: awaitingSessionId, content: '合成成片后模型请求失败', requestKey: 'probe_ws_turn_awaiting' }, { chat: deliverScript.chat as never, resolveEndpoint: fakeEndpoint, executeTool: fakeTool as never })
      await started.done
      const [turn] = await db.select().from(creationTurns).where(eq(creationTurns.id, started.turnId))
      const [runRow] = await db
        .select()
        .from(pipelineRuns)
        .where(eq(pipelineRuns.id, turn?.runId ?? 0))
      check(turn?.status === 'completed_awaiting_delivery' && runRow?.status === 'completed_awaiting_delivery', '成片已产出后模型请求失败：轮次与内置 run 终态记已完成待交付而非 failed')
      check((turn?.error ?? '').includes('假模型脚本已耗尽'), '已完成待交付保留失败原因（交付收尾为何中断）')
      const secondCall = JSON.stringify(deliverScript.calls[1] ?? [])
      check(secondCall.includes('"reasoning_content":"推断：照片可以直接拼成成片。"'), 'thinking 模式推理内容随助手消息回传给下一轮请求')
      const detailAfterAwaiting = (await reader.workspaceDetail(awaitingSessionId)) as { versions: Array<{ id: number }> }
      check(detailAfterAwaiting.versions.length === 0, '已完成待交付不自动建版本（交付仍待续跑完成）')

      // 待交付轮次可恢复续跑：补一次交付收尾后同一轮次收口 completed 并建出新版本
      const runMod = await import('../src/services/creation-workspace/resume')
      const finishScript = scriptedChat([{ toolCalls: [toolCall('aw2', 'present_result', { summary: '成片交付收尾完成', asset_ids: awaitingAssetIds })] }])
      const resumed = await runMod.resumeTurn({ sessionId: awaitingSessionId, turnId: started.turnId }, { chat: finishScript.chat as never, resolveEndpoint: fakeEndpoint })
      check(resumed.duplicate === false && resumed.turnId === started.turnId, '待交付轮次可原轮恢复（不新建轮次）')
      await resumed.done
      const [doneTurn] = await db.select().from(creationTurns).where(eq(creationTurns.id, started.turnId))
      const [doneRun] = await db
        .select()
        .from(pipelineRuns)
        .where(eq(pipelineRuns.id, turn?.runId ?? 0))
      const detailAfterFinish = (await reader.workspaceDetail(awaitingSessionId)) as { versions: Array<{ id: number }> }
      check(doneTurn?.status === 'completed' && doneRun?.status === 'completed' && detailAfterFinish.versions.length === 1, '待交付轮次恢复续跑后正常收口 completed 并建出新版本')
      const finishCall = JSON.stringify(finishScript.calls[0] ?? [])
      check(finishCall.includes('"reasoning_content":"推断：照片可以直接拼成成片。"'), '恢复续跑沿用落库消息链，推理内容随链保留')

      // 模板运行分支：成片挂在 run_template 拉起的模板运行名下时同样判已完成待交付
      const tplNow = Date.now()
      const [agentRun] = await db
        .insert(pipelineRuns)
        .values({ projectId: awaitingProjectId, templateKey: 'agent-loop', chainKind: 'route', status: 'running', input: JSON.stringify({ goal: '模板成片后失败' }), createdAt: tplNow, updatedAt: tplNow })
        .returning()
      const [tplRun] = await db.insert(pipelineRuns).values({ projectId: awaitingProjectId, templateKey: 'photo-montage', chainKind: 'route', status: 'completed', input: '{}', createdAt: tplNow, updatedAt: tplNow }).returning()
      await db.insert(pipelineSteps).values({
        runId: agentRun!.id,
        seq: 1,
        stepKey: 'run_template:probe-tpl',
        actionKey: 'run_template',
        status: 'succeeded',
        input: '{}',
        output: JSON.stringify({ run_id: tplRun!.id, template_key: 'photo-montage' }),
        attempts: 1,
        createdAt: tplNow,
        updatedAt: tplNow,
      })
      await db.insert(assets).values({ projectId: awaitingProjectId, runId: tplRun!.id, kind: 'video', purpose: 'final_video', name: '模板成片.mp4', mime: 'video/mp4', createdAt: tplNow, updatedAt: tplNow })
      const [tplTurn] = await db.insert(creationTurns).values({ sessionId: awaitingSessionId, requestKey: 'probe_ws_turn_template_awaiting', userContent: '模板成片后失败', status: 'running', runId: agentRun!.id, createdAt: tplNow, updatedAt: tplNow }).returning()
      const { failTurn } = await import('../src/services/creation-workspace/turn-terminal')
      await failTurn(tplTurn!.id, awaitingSessionId, '模型请求失败：假模型脚本已耗尽')
      const [tplTurnDone] = await db.select().from(creationTurns).where(eq(creationTurns.id, tplTurn!.id))
      const [tplRunDone] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, agentRun!.id))
      check(tplTurnDone?.status === 'completed_awaiting_delivery' && tplRunDone?.status === 'completed_awaiting_delivery', 'run_template 拉起的模板运行已有成片时同样判已完成待交付')
    },

    async 'run-finalize'() {
      const runScript = scriptedChat([{ toolCalls: [toolCall('rt1', 'read_text_asset', { asset_id: shotAsset.id })] }, { toolCalls: [toolCall('rt2', 'present_result', { summary: '读取镜头清单后交付', asset_ids: [videoId] })] }])
      const started = await engine.startTurn({ sessionId, content: '读取镜头清单并交付', requestKey: 'probe_ws_turn_run_ok' }, { chat: runScript.chat as never, resolveEndpoint: fakeEndpoint })
      await started.done
      const [turn] = await db.select().from(creationTurns).where(eq(creationTurns.id, started.turnId))
      const [runRow] = await db
        .select()
        .from(pipelineRuns)
        .where(eq(pipelineRuns.id, turn?.runId ?? 0))
      check(!!turn?.runId && runRow?.status === 'completed' && runRow?.completedAt !== null, '工作区轮次收口同步把内置 run 置为 completed 并写完成时间')

      const failScript = scriptedChat([{ toolCalls: [toolCall('ft1', 'read_text_asset', { asset_id: shotAsset.id })] }])
      const failStarted = await engine.startTurn({ sessionId, content: '读取后故意失败', requestKey: 'probe_ws_turn_run_fail' }, { chat: failScript.chat as never, resolveEndpoint: fakeEndpoint })
      await failStarted.done
      const [failTurn] = await db.select().from(creationTurns).where(eq(creationTurns.id, failStarted.turnId))
      const [failRun] = await db
        .select()
        .from(pipelineRuns)
        .where(eq(pipelineRuns.id, failTurn?.runId ?? 0))
      check(failTurn?.status === 'failed' && failRun?.status === 'failed' && (failRun?.error ?? '').includes('假模型脚本已耗尽'), '工作区轮次失败收口时内置 run 同步置 failed 并带错误原因')

      const { purgeProjectOwnedRows } = await import('../src/services/project-purge-scope')
      const purged = await db.transaction(async (tx) => purgeProjectOwnedRows(tx, projectId))
      check((purged.creationTurns ?? 0) >= 2 && (purged.creationTurnEvents ?? 0) > 0 && (purged.creationVersions ?? 0) >= 1, '项目彻底删除清掉工作区轮次/事件/版本三类行')
      const leftTurns = await db.select().from(creationTurns).where(eq(creationTurns.sessionId, sessionId))
      const leftEvents = await db.select().from(creationTurnEvents).where(eq(creationTurnEvents.sessionId, sessionId))
      const leftVersions = await db.select().from(creationVersions).where(eq(creationVersions.sessionId, sessionId))
      check(leftTurns.length === 0 && leftEvents.length === 0 && leftVersions.length === 0, '工作区三张新表删除后无残留行')
    },

    async routes() {
      const { app } = await import('../src/app')
      const withTimeout = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> => Promise.race([p, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))])
      const listRes = await app.request('/api/v1/creation-workspaces', { method: 'GET' })
      check(listRes.status === 200, 'HTTP 列表端点可读（200）')
      const prepRes = await app.request('/api/v1/creation-workspaces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: '路由分节用例', requestKey: 'probe_ws_route_prepare' }),
      })
      const prep = (await prepRes.json()) as { sessionId?: number }
      check(prepRes.status === 201 && (prep.sessionId ?? 0) > 0, 'HTTP 准备会话返回 201 与会话编号')
      const sid = prep.sessionId!
      const detailRes = await app.request(`/api/v1/creation-workspaces/${sid}`, { method: 'GET' })
      const detailBody = (await detailRes.json()) as { runtimeVersion?: number; turns?: unknown[] }
      check(detailRes.status === 200 && detailBody.runtimeVersion === 2 && Array.isArray(detailBody.turns), 'HTTP 详情端点返回工作区结构与空轮次')
      const eventsAbort = new AbortController()
      const eventsRes = await withTimeout(Promise.resolve(app.request(`/api/v1/creation-workspaces/${sid}/events?after=0`, { method: 'GET', signal: eventsAbort.signal })), req_timeout_ms, null)
      check(!!eventsRes && eventsRes.status === 200 && (eventsRes.headers.get('content-type') ?? '').includes('text/event-stream'), 'HTTP 事件流端点返回 text/event-stream')
      eventsAbort.abort()
      const badTurnRes = await app.request(`/api/v1/creation-workspaces/${sid}/turns`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      check(badTurnRes.status === 422, 'HTTP 发起轮次缺字段被契约拒绝（422）')
      const legacyGuardRes = await app.request(`/api/v1/creation-sessions/${sid}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) })
      const legacyGuardBody = (await legacyGuardRes.json()) as { error?: { code?: string; message?: string } }
      check(legacyGuardRes.status === 410 && legacyGuardBody.error?.code === 'easy_retired' && String(legacyGuardBody.error?.message ?? '').includes('旧版会话写入口不再受理'), '旧创作写接口统一退场（410 easy_retired，旧版会话写入口不再受理）')
      const answerRes = await app.request(`/api/v1/creation-workspaces/${sid}/turns/999999/answer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ callId: 'c-none', answer: 'x' }),
      })
      check(answerRes.status === 404, 'HTTP 回答不存在的轮次返回 404')
      const cancelRes = await app.request(`/api/v1/creation-workspaces/${sid}/turns/999999/cancel`, { method: 'POST' })
      check(cancelRes.status === 404, 'HTTP 取消不存在的轮次返回 404')
      const resumeMissingRes = await app.request(`/api/v1/creation-workspaces/${sid}/turns/999999/resume`, { method: 'POST' })
      check(resumeMissingRes.status === 404, 'HTTP 恢复不存在的轮次返回 404')
    },

    async recover() {
      const other = await engine.prepareWorkspace({ content: '重启恢复用例', requestKey: 'probe_ws_prepare_recover' })
      const now = Date.now()
      const [stale] = await db.insert(creationTurns).values({ sessionId: other.sessionId, requestKey: 'probe_ws_recover_turn', userContent: '中断前的一轮', status: 'running', createdAt: now, updatedAt: now }).returning()
      await db.update(creationSessions).set({ status: 'working', activeTurnId: stale!.id, updatedAt: now }).where(eq(creationSessions.id, other.sessionId))
      const recovered = await engine.recoverWorkspaceTurns()
      check(recovered >= 1, '启动恢复扫描到遗留的 running 轮次')
      const [turn] = await db
        .select()
        .from(creationTurns)
        .where(and(eq(creationTurns.id, stale!.id)))
      check(turn?.status === 'failed' && (turn?.error ?? '').includes('服务重启'), '遗留轮次被标 failed 并说明服务重启中断')
      const [session] = await db.select().from(creationSessions).where(eq(creationSessions.id, other.sessionId))
      check(session?.status === 'idle' && session?.activeTurnId === null, '启动恢复释放会话活动轮次')
    },

    async 'continue-command'() {
      const { isContinueCommand } = await import('../src/services/creation-workspace/continue-command')
      const shouldResume = ['继续', '继续任务', '接着创作', '继续吧', '好的，继续任务', '接着刚才的', '请继续制作', '继续之前中断的任务', '接着往下做', '继续上次的进度', 'continue', 'resume', 'keep going']
      const shouldNot = ['继续把第二镜改成夜景', '换个风格', '重新做一版', '恢复默认设置', '接着把台词改短一点']
      const missed = shouldResume.filter((t) => !isContinueCommand(t))
      const falseHits = shouldNot.filter((t) => isContinueCommand(t))
      check(missed.length === 0, `「继续」类指令全部识别为恢复（漏判：${missed.join(' / ') || '无'}）`)
      check(falseHits.length === 0, `带新指令或其它含义的句子不误判为恢复（误判：${falseHits.join(' / ') || '无'}）`)
    },

    async 'pending-note'() {
      // 卡片挂着时用户又说了话：这句话不能整条丢弃，回答时要随消息链带给助手，时间线上也要看得见
      const prepared = await engine.prepareWorkspace({ content: '挂起期间补充用例', requestKey: 'probe_ws_prepare_pending_note' })
      const sid = prepared.sessionId
      const script = scriptedChat([{ toolCalls: [toolCall('pn1', 'ask_user', { question: '要几秒？', options: ['15', '30'] })] }, { content: '收到，片尾加字幕。' }])
      const started = await engine.startTurn({ sessionId: sid, content: '做一条咖啡短视频', requestKey: 'probe_ws_pending_note_turn' }, { chat: script.chat as never, resolveEndpoint: fakeEndpoint })
      await started.done
      const [waitRow] = await db.select().from(creationTurns).where(eq(creationTurns.id, started.turnId))
      const pending = JSON.parse(waitRow?.pendingPayload ?? 'null') as { callId?: string } | null
      check(waitRow?.status === 'waiting_user' && !!pending?.callId, '提问挂起后本轮停在 waiting_user（补充话用例的前置）')
      const noteTexts = ['片尾加上字幕', '字幕用白色描边']
      const noteErrors: string[] = []
      const noteFlagErrors: string[] = []
      for (const [i, text] of noteTexts.entries()) {
        try {
          await engine.startTurn({ sessionId: sid, content: text, requestKey: `probe_ws_pending_note_msg_${i}` }, { chat: scriptedChat([]).chat as never, resolveEndpoint: fakeEndpoint })
          noteErrors.push(`${text}：未拒绝`)
        } catch (error) {
          const err = error as { code?: string; message?: string; extra?: Record<string, unknown> }
          if (err.code !== 'awaiting_answer') noteErrors.push(`${text}：${err.code ?? '未知错误'}`)
          else if (!err.message?.includes('这句话已记在本轮上')) noteErrors.push(`${text}：拒绝文案未说明已记录（${err.message}）`)
          else if (err.extra?.noteRecorded !== true) noteFlagErrors.push(`${text}：实得 ${JSON.stringify(err.extra ?? null)}`)
        }
      }
      check(noteErrors.length === 0, `挂起期间每条补充话都被接住并说明「已记在本轮上」（问题：${noteErrors.join(' / ') || '无'}）`)
      check(noteFlagErrors.length === 0, `落账的拒绝带机器可读字段 noteRecorded，前端据此清空输入框（问题：${noteFlagErrors.join(' / ') || '无'}）`)
      const [afterNotes] = await db.select().from(creationTurns).where(eq(creationTurns.id, started.turnId))
      const stateAfterNotes = JSON.parse(afterNotes?.loopState ?? 'null') as { pendingNotes?: string[] } | null
      check(JSON.stringify(stateAfterNotes?.pendingNotes ?? []) === JSON.stringify(noteTexts), `补充话按发送顺序攒进本轮状态（实得 ${JSON.stringify(stateAfterNotes?.pendingNotes ?? [])}）`)
      const noteEvents = await db.select().from(creationTurnEvents).where(eq(creationTurnEvents.turnId, started.turnId)).orderBy(asc(creationTurnEvents.seq))
      const supplements = noteEvents.filter((e) => e.type === 'user_message' && (JSON.parse(e.payload ?? '{}') as { supplement?: boolean }).supplement === true).map((e) => String((JSON.parse(e.payload ?? '{}') as { content?: string }).content ?? ''))
      check(supplements.length === 2 && supplements[0] === noteTexts[0] && supplements[1] === noteTexts[1], '每条补充话都落了一枚 supplement 标记的 user_message 事件（时间线可见）')
      const turnCount = await db.select().from(creationTurns).where(eq(creationTurns.sessionId, sid))
      check(turnCount.length === 1, `补充话不另起轮次（该会话轮次数 ${turnCount.length}）`)
      // 带参考素材的补充没法只记账：附件必须新开一轮才能挂到轮次上，混记会让「说了什么」与「带了什么」对不上
      let attachError = '<未拒绝>'
      let attachExtra: Record<string, unknown> | undefined
      try {
        await engine.startTurn({ sessionId: sid, content: '参考这张图', requestKey: 'probe_ws_pending_note_attach', attachmentIds: [videoId] }, { chat: scriptedChat([]).chat as never, resolveEndpoint: fakeEndpoint })
        attachError = '<未拒绝>'
      } catch (error) {
        const err = error as { message?: string; extra?: Record<string, unknown> }
        attachError = err.message ?? '<未知错误>'
        attachExtra = err.extra
      }
      check(attachError.includes('带参考素材'), `挂起期间带素材的消息换成专用拒绝文案（实得「${attachError}」）`)
      check(attachExtra?.noteRecorded !== true, `带素材的这句没落账，拒绝体里就不带 noteRecorded（带了会让前端误清输入框、素材与文字一起丢；实得 ${JSON.stringify(attachExtra ?? null)}）`)
      const [stillWaiting] = await db.select().from(creationTurns).where(eq(creationTurns.id, started.turnId))
      const stateStill = JSON.parse(stillWaiting?.loopState ?? 'null') as { pendingNotes?: string[] } | null
      check(JSON.stringify(stateStill?.pendingNotes ?? []) === JSON.stringify(noteTexts), '带素材的消息没有误记进补充账上（仍是原来两句）')
      const answered = await engine.answerTurn({ sessionId: sid, turnId: started.turnId, callId: pending!.callId!, answer: '30 秒' }, { chat: script.chat as never, resolveEndpoint: fakeEndpoint })
      await answered.done
      const chain = (script.calls[1] ?? []) as Array<{ role?: string; tool_call_id?: string; content?: string }>
      const receiptIndex = chain.findIndex((m) => m.role === 'tool' && m.tool_call_id === 'pn1')
      const noteIndex = chain.findIndex((m) => m.role === 'user' && typeof m.content === 'string' && m.content.includes('等他处理卡片期间又说了这些'))
      check(receiptIndex >= 0 && noteIndex > receiptIndex, `补充话排在被回答那条工具回执之后进链（回执 #${receiptIndex}，补充 #${noteIndex}；插在中间会被通道判成非法消息序列）`)
      const noteMessage = noteIndex >= 0 ? String(chain[noteIndex]?.content ?? '') : ''
      check(
        noteTexts.every((t) => noteMessage.includes(t)),
        `两句补充话都带进模型消息（实得「${noteMessage.replace(/\n/g, ' / ')}」）`,
      )
      const [noteDone] = await db.select().from(creationTurns).where(eq(creationTurns.id, started.turnId))
      const stateDone = JSON.parse(noteDone?.loopState ?? 'null') as { pendingNotes?: string[] } | null
      check((stateDone?.pendingNotes ?? []).length === 0, `补充话进链后本轮状态已清空（残留 ${JSON.stringify(stateDone?.pendingNotes ?? [])}）`)
      check(noteDone?.status === 'completed', '补充话进链后本轮正常收口')
      // 负例：轮次已结束后再发消息属新轮次，不得复用补充账
      const next = await engine.startTurn({ sessionId: sid, content: '再来一条竖版的', requestKey: 'probe_ws_pending_note_next' }, { chat: scriptedChat([{ content: '新轮次已起。' }]).chat as never, resolveEndpoint: fakeEndpoint })
      await next.done
      check(next.turnId !== started.turnId && !next.duplicate, '轮次结束后的新消息起新轮次（补充账只在挂起期间生效）')
      // 字段名横跨三处：服务端吐（上面的行为针已证）、前端读它、输入框按它清空。后两处改个名不会让任何行为探针变红，只能在这里配对钉住
      const { lexSource } = await import('./lex-source')
      const { readFileSync } = await import('node:fs')
      const { join } = await import('node:path')
      const { REPO_ROOT } = await import('./probe-lib')
      const clientSrc = lexSource(readFileSync(join(REPO_ROOT, 'apps/web/src/views/workspace/use-workspace.ts'), 'utf8')).code
      const viewSrc = lexSource(readFileSync(join(REPO_ROOT, 'apps/web/src/views/workspace/detail.vue'), 'utf8')).code
      const clientReads = /extra\s*(?:\.\s*noteRecorded|\[\s*['"]noteRecorded['"]\s*\])/.test(clientSrc)
      const viewClears = /state\.noteRecorded[\s\S]{0,40}draft\.value\s*=\s*['"]['"]/.test(viewSrc)
      check(clientReads && viewClears, `前端读的服务端字段名与提交后清草稿的判据都在册（读字段 ${clientReads} / 清草稿 ${viewClears}）`)
    },

    async 'present-then-card'() {
      // 模型常在交付同一批里顺手问一句「要不要配乐」。旧语义把「已交付」当成整轮的收尾许可，
      // 于是回答卡片时不调模型、直接按交付摘要收口——卡片回答与挂起期的补充话都送不到模型，
      // 「回答卡片时会一起带给助手」这句承诺落空。这里钉住：开卡即撤销无模型收口的资格，交付本身不回退。
      const isolated = await engine.prepareWorkspace({ content: '交付当轮再开卡用例', requestKey: 'probe_ws_prepare_present_card' })
      const sid = isolated.sessionId
      const pid = isolated.projectId
      const nowMs = Date.now()
      const [cardAsset] = await db.insert(assets).values({ projectId: pid, kind: 'video', purpose: 'final_video', name: '交付当轮成片.mp4', mime: 'video/mp4', createdAt: nowMs, updatedAt: nowMs }).returning()
      const cardAssetId = cardAsset!.id
      const fakeTool = async (_turn: unknown, name: string) => {
        if (name === 'compose') return { ok: true as const, asset_ids: [cardAssetId], step_id: 1 }
        return { ok: false as const, error: { code: 'unexpected_tool', message: `探针未预期工具 ${name}` }, step_attribution: 'not_created' as const }
      }
      const answerText = '这次不要配乐'
      const noteText = '背景音乐要轻快的爵士'
      const script = scriptedChat([{ toolCalls: [toolCall('pc1', 'compose', {})] }, { toolCalls: [toolCall('pc2', 'present_result', { summary: '开业片第一版已出', asset_ids: [cardAssetId] }), toolCall('pc3', 'ask_user', { question: '要不要配背景音乐？', options: ['要', '不要'] })] }, { content: '收到，那就不配配乐。' }])
      const deps = { chat: script.chat as never, resolveEndpoint: fakeEndpoint, executeTool: fakeTool as never }
      const started = await engine.startTurn({ sessionId: sid, content: '做一条门店开业片', requestKey: 'probe_ws_present_card_turn' }, deps)
      await started.done
      const [waitRow] = await db.select().from(creationTurns).where(eq(creationTurns.id, started.turnId))
      const pending = JSON.parse(waitRow?.pendingPayload ?? 'null') as { callId?: string } | null
      check(waitRow?.status === 'waiting_user' && waitRow?.pendingKind === 'ask' && !!pending?.callId, '交付当轮再开卡仍停在待回答（卡片在册）')
      const detailDelivered = (await reader.workspaceDetail(sid)) as { versions: Array<{ id: number; summary: string | null }> }
      check(detailDelivered.versions.length === 1 && detailDelivered.versions[0]?.summary === '开业片第一版已出', '交付的版本已落库（回答卡片不该让它重做一次）')
      let noteRecorded = false
      try {
        await engine.startTurn({ sessionId: sid, content: noteText, requestKey: 'probe_ws_present_card_note' }, { chat: scriptedChat([]).chat as never, resolveEndpoint: fakeEndpoint })
      } catch (error) {
        noteRecorded = (error as { extra?: Record<string, unknown> }).extra?.noteRecorded === true
      }
      check(noteRecorded, '交付当轮的挂起卡也接住补充话（与未交付轮同一口径）')
      const callsBeforeAnswer = script.calls.length
      const answered = await engine.answerTurn({ sessionId: sid, turnId: started.turnId, callId: pending!.callId!, answer: answerText }, deps)
      await answered.done
      const newCalls = script.calls.length - callsBeforeAnswer
      check(newCalls >= 1, `回答已交付轮的卡片后仍会再问模型（新增 ${newCalls} 次调用；旧行为是 0 次，卡片回答与补充话都送不到模型）`)
      const chain = (script.calls[callsBeforeAnswer] ?? []) as Array<{ role?: string; tool_call_id?: string; content?: string }>
      const receipt = chain.find((m) => m.role === 'tool' && m.tool_call_id === 'pc3')
      const noteIndex = chain.findIndex((m) => m.role === 'user' && String(m.content ?? '').includes(noteText))
      const receiptIndex = chain.findIndex((m) => m === receipt)
      check(!!receipt && String(receipt.content).includes(answerText), `卡片回答按原 callId 回填成工具回执交给模型（实得 ${JSON.stringify(receipt?.content ?? null)}）`)
      check(noteIndex > receiptIndex, `挂起期补充话排在卡片回执之后一起进链（回执 #${receiptIndex}，补充 #${noteIndex}）`)
      const [doneRow] = await db.select().from(creationTurns).where(eq(creationTurns.id, started.turnId))
      check(doneRow?.status === 'completed' && doneRow?.summary === '收到，那就不配配乐。', `收口摘要取回答之后的模型话术（实得 ${JSON.stringify(doneRow?.summary ?? null)}）`)
      const detailAfter = (await reader.workspaceDetail(sid)) as { versions: Array<{ id: number }> }
      check(detailAfter.versions.length === 1, `回答卡片不重复建版本（实得 ${detailAfter.versions.length} 版）`)
    },

    async 'stranded-note'() {
      // 补充话只攒在挂起那一轮的状态上：若这轮在送出之前就被取消或失败收口，这句话就留在终态轮次的快照里。
      // 时间线照常显示它（用户看得见），历史装配却不带它（模型看不见）——用户问「我刚说的那句加上了吗」只能靠猜。
      const strandedText = '再加一句领导致谢'
      const isolated = await engine.prepareWorkspace({ content: '收口后遗留补充话用例', requestKey: 'probe_ws_prepare_stranded' })
      const sid = isolated.sessionId
      const cardScript = scriptedChat([{ toolCalls: [toolCall('sn1', 'ask_user', { question: '横版还是竖版？', options: ['横版', '竖版'] })] }])
      const started = await engine.startTurn({ sessionId: sid, content: '做一条年会回顾片', requestKey: 'probe_ws_stranded_turn' }, { chat: cardScript.chat as never, resolveEndpoint: fakeEndpoint })
      await started.done
      const [waitRow] = await db.select().from(creationTurns).where(eq(creationTurns.id, started.turnId))
      const pending = JSON.parse(waitRow?.pendingPayload ?? 'null') as { callId?: string } | null
      let strandedRecorded = false
      try {
        await engine.startTurn({ sessionId: sid, content: strandedText, requestKey: 'probe_ws_stranded_note' }, { chat: scriptedChat([]).chat as never, resolveEndpoint: fakeEndpoint })
      } catch (error) {
        strandedRecorded = (error as { extra?: Record<string, unknown> }).extra?.noteRecorded === true
      }
      check(strandedRecorded && !!pending?.callId, '取消前的补充话已落账（用例前置）')
      await engine.cancelTurn(sid, started.turnId)
      const [cancelledRow] = await db.select().from(creationTurns).where(eq(creationTurns.id, started.turnId))
      const cancelledState = JSON.parse(cancelledRow?.loopState ?? '{}') as { pendingNotes?: string[] }
      check(cancelledRow?.status === 'cancelled' && (cancelledState.pendingNotes ?? []).includes(strandedText), '取消后本轮收口为 cancelled，补充话仍留在该轮快照里（前置读数）')
      const nextScript = scriptedChat([{ content: '好的，那句致谢加进去。' }])
      const next = await engine.startTurn({ sessionId: sid, content: '继续，我刚说的那句加上了吗', requestKey: 'probe_ws_stranded_next' }, { chat: nextScript.chat as never, resolveEndpoint: fakeEndpoint })
      await next.done
      const chain = JSON.stringify(nextScript.calls[0] ?? [])
      const occurrences = chain.split(strandedText).length - 1
      check(occurrences === 1, `取消轮里没送出的补充话在下一轮补带给模型、且只带一次（实得 ${occurrences} 次）`)
      check(chain.includes('当时没送到助手'), '补带时说明这句话的来历，模型不会把它当成上一轮已经做过的要求')
      const shownEvents = await db.select().from(creationTurnEvents).where(eq(creationTurnEvents.turnId, started.turnId)).orderBy(asc(creationTurnEvents.seq))
      const shownInTimeline = shownEvents.some((e) => e.type === 'user_message' && String(e.payload ?? '').includes(strandedText))
      check(shownInTimeline, '时间线仍显示这句（与模型读到的口径一致，不再是界面看得见、助手看不见）')
      // 反例：补充话已在被回答的那一轮送出去了（状态已清空），下一轮不得再谎称「没送到」
      const deliveredText = '字幕用白色描边'
      const secondCard = scriptedChat([{ toolCalls: [toolCall('sn2', 'ask_user', { question: '字幕什么颜色？', options: ['白色', '黄色'] })] }, { content: '收到，按白色描边做。' }])
      const second = await engine.startTurn({ sessionId: sid, content: '字幕再处理一下', requestKey: 'probe_ws_stranded_second' }, { chat: secondCard.chat as never, resolveEndpoint: fakeEndpoint })
      await second.done
      const [secondWait] = await db.select().from(creationTurns).where(eq(creationTurns.id, second.turnId))
      const secondPending = JSON.parse(secondWait?.pendingPayload ?? 'null') as { callId?: string } | null
      try {
        await engine.startTurn({ sessionId: sid, content: deliveredText, requestKey: 'probe_ws_stranded_second_note' }, { chat: scriptedChat([]).chat as never, resolveEndpoint: fakeEndpoint })
      } catch {
        // 期望就是「已记在本轮上」的拒绝，无需读结论（下面的状态断言负责）
      }
      await (
        await engine.answerTurn({ sessionId: sid, turnId: second.turnId, callId: secondPending?.callId ?? '', answer: '白色' }, { chat: secondCard.chat as never, resolveEndpoint: fakeEndpoint })
      ).done
      const [secondDone] = await db.select().from(creationTurns).where(eq(creationTurns.id, second.turnId))
      const secondState = JSON.parse(secondDone?.loopState ?? '{}') as { pendingNotes?: string[] }
      check(secondDone?.status === 'completed' && (secondState.pendingNotes ?? []).length === 0, '回答卡片时补充话已送出并清空（用例前置）')
      const thirdScript = scriptedChat([{ content: '上一句描边已经生效。' }])
      const third = await engine.startTurn({ sessionId: sid, content: '描边的事确认一下', requestKey: 'probe_ws_stranded_third' }, { chat: thirdScript.chat as never, resolveEndpoint: fakeEndpoint })
      await third.done
      const thirdChain = JSON.stringify(thirdScript.calls[0] ?? [])
      check(!thirdChain.includes(deliveredText), '已送出过的补充话不在下一轮重复补带，也不被标注成「没送到」')
      // 补带面（历史装配）与写侧终态闸共用一份清单：新状态漏分类时会两边都不管，这句针把它钉成互斥全覆盖
      const { TURN_STATUSES, isActiveTurnStatus, SETTLED_TURN_STATUSES } = await import('../src/services/creation-workspace/contract')
      const unclassified = TURN_STATUSES.filter((s) => !isActiveTurnStatus(s) && !SETTLED_TURN_STATUSES.includes(s))
      const overlap = SETTLED_TURN_STATUSES.filter((s) => isActiveTurnStatus(s))
      check(unclassified.length === 0 && overlap.length === 0, `轮次状态非在途即收口，两份清单互斥且全覆盖（漏分类 ${unclassified.join('/') || '无'} / 重叠 ${overlap.join('/') || '无'}）`)
    },

    async resume() {
      const runMod = await import('../src/services/creation-workspace/resume')
      const prepared = await engine.prepareWorkspace({ content: '断点恢复用例', requestKey: 'probe_ws_prepare_resume' })
      const sid = prepared.sessionId
      // 一轮在工具完成后模型请求失败：消息链已落库，恢复沿用同一链且不新增轮次
      const failScript = scriptedChat([{ toolCalls: [toolCall('rs1', 'list_versions', {})] }])
      const started = await engine.startTurn({ sessionId: sid, content: '读版本后中断', requestKey: 'probe_ws_resume_turn_1' }, { chat: failScript.chat as never, resolveEndpoint: fakeEndpoint })
      await started.done
      const [failedTurn] = await db.select().from(creationTurns).where(eq(creationTurns.id, started.turnId))
      check(failedTurn?.status === 'failed' && (failedTurn?.loopState ?? '').includes('rs1'), '模型失败前已落消息链快照（含工具回执）')
      const [failedRun] = await db
        .select()
        .from(pipelineRuns)
        .where(eq(pipelineRuns.id, failedTurn?.runId ?? 0))
      check(failedRun?.status === 'failed', '失败轮次的内置 run 同步 failed')
      const resumeScript = scriptedChat([{ content: '接着上次的进度，检查完毕。' }])
      const resumed = await runMod.resumeTurn({ sessionId: sid, turnId: started.turnId }, { chat: resumeScript.chat as never, resolveEndpoint: fakeEndpoint })
      check(resumed.duplicate === false && resumed.turnId === started.turnId, '恢复返回原轮次编号（不新建轮次）')
      await resumed.done
      const [doneTurn] = await db.select().from(creationTurns).where(eq(creationTurns.id, started.turnId))
      const [doneRun] = await db
        .select()
        .from(pipelineRuns)
        .where(eq(pipelineRuns.id, failedTurn?.runId ?? 0))
      check(doneTurn?.status === 'completed' && doneTurn?.summary === '接着上次的进度，检查完毕。', '恢复后同一轮次继续并收口 completed')
      check(doneRun?.status === 'completed' && doneRun?.completedAt !== null, '恢复收口同步把内置 run 置 completed')
      const resumeCalls = resumeScript.calls as Array<Array<{ role?: string; tool_call_id?: string; content?: string }>>
      const resumedMsgs = resumeCalls[0] ?? []
      const replayReply = resumedMsgs.find((m) => m.role === 'tool' && m.tool_call_id === 'rs1')
      check(!!replayReply && resumedMsgs.some((m) => m.role === 'user' && m.content === '读版本后中断'), '恢复沿用已落库的消息链（带前一轮工具回执），不重放已完成的模型回合')
      check(resumeCalls.length === 1, '恢复只发一次新的模型请求')
      const sessionTurnsAfterResume = await db.select().from(creationTurns).where(eq(creationTurns.sessionId, sid))
      check(sessionTurnsAfterResume.length === 1, '恢复没有新增轮次行')

      // 崩在工具执行中途：消息链末尾 tool_call 缺回执，按原 callId 重放并补齐结果后再请求模型
      const now = Date.now()
      const baseState = { rounds: 1, steps: 1, knownAssetIds: [] as number[], runId: null as number | null, presented: false }
      const [dangling] = await db
        .insert(creationTurns)
        .values({
          sessionId: sid,
          requestKey: 'probe_ws_resume_turn_dangling',
          userContent: '工具执行中断',
          status: 'failed',
          error: '服务重启导致本轮中断，可点击「恢复」或发送「继续」从断点续跑',
          loopState: JSON.stringify({
            ...baseState,
            messages: [
              { role: 'system', content: 'sys' },
              { role: 'user', content: '工具执行中断' },
              { role: 'assistant', content: null, tool_calls: [{ id: 'dg1', type: 'function', function: { name: 'generate_text', arguments: JSON.stringify({ prompt: '续跑测试' }) } }] },
            ],
          }),
          createdAt: now,
          updatedAt: now,
        })
        .returning()
      const replayIds: string[] = []
      const replayScript = scriptedChat([{ content: '工具结果补齐，继续完成。' }])
      const replayTool = async (_turn: unknown, _name: string, _args: Record<string, unknown>, callId: string) => {
        replayIds.push(callId)
        return { ok: true as const, asset_ids: [videoId] }
      }
      const replayResumed = await runMod.resumeTurn({ sessionId: sid, turnId: dangling!.id }, { chat: replayScript.chat as never, resolveEndpoint: fakeEndpoint, executeTool: replayTool as never })
      await replayResumed.done
      check(replayIds.length === 1 && replayIds[0] === 'dg1', '缺失回执的工具调用按原 callId 重放（步骤幂等键不漂移）')
      const replayCalls = replayScript.calls as Array<Array<{ role?: string; tool_call_id?: string; content?: string }>>
      const replayToolReply = (replayCalls[0] ?? []).find((m) => m.role === 'tool' && m.tool_call_id === 'dg1')
      check(!!replayToolReply && String(replayToolReply.content ?? '').includes('"ok":true'), '重放结果补进消息链后再请求模型')
      const [replayTurn] = await db.select().from(creationTurns).where(eq(creationTurns.id, dangling!.id))
      check(replayTurn?.status === 'completed', '补齐回执后轮次正常收口 completed')

      // 崩在落状态前重放 present_result：同 run 已产出版本 → 幂等复放原版本，不重复建版本也不多要一次模型请求
      const deliverNow = now + 1
      const [deliverRun] = await db
        .insert(pipelineRuns)
        .values({ projectId: prepared.projectId, templateKey: 'agent-loop', chainKind: 'route', status: 'failed', error: 'interrupted', input: JSON.stringify({ goal: '交付重放' }), createdAt: deliverNow, updatedAt: deliverNow })
        .returning()
      await db.insert(creationVersions).values({
        sessionId: sid,
        projectId: prepared.projectId,
        versionNo: 1,
        runId: deliverRun!.id,
        summary: '既有交付版本',
        assetIds: JSON.stringify([videoId]),
        manifest: JSON.stringify({ primary_asset_id: videoId }),
        createdAt: deliverNow,
      })
      const [deliverReplayTurn] = await db
        .insert(creationTurns)
        .values({
          sessionId: sid,
          requestKey: 'probe_ws_resume_turn_deliver_replay',
          userContent: '交付后崩在落状态前',
          status: 'failed',
          error: '服务重启导致本轮中断',
          runId: deliverRun!.id,
          loopState: JSON.stringify({
            ...baseState,
            runId: deliverRun!.id,
            knownAssetIds: [videoId],
            messages: [
              { role: 'user', content: '交付后崩在落状态前' },
              {
                role: 'assistant',
                content: null,
                tool_calls: [{ id: 'pr1', type: 'function', function: { name: 'present_result', arguments: JSON.stringify({ summary: '重放交付', asset_ids: [videoId] }) } }],
              },
            ],
          }),
          createdAt: deliverNow,
          updatedAt: deliverNow,
        })
        .returning()
      let deliverChatCalls = 0
      const deliverChat = async (): Promise<never> => {
        deliverChatCalls += 1
        throw new Error('交付重放不应再请求模型')
      }
      const deliverResumed = await runMod.resumeTurn({ sessionId: sid, turnId: deliverReplayTurn!.id }, { chat: deliverChat as never, resolveEndpoint: fakeEndpoint })
      await deliverResumed.done
      const [deliverTurnDone] = await db.select().from(creationTurns).where(eq(creationTurns.id, deliverReplayTurn!.id))
      const deliverVersions = await db.select().from(creationVersions).where(eq(creationVersions.sessionId, sid))
      check(deliverChatCalls === 0 && deliverTurnDone?.status === 'completed' && deliverTurnDone?.summary === '既有交付版本', '交付重放幂等完成且不再请求模型')
      check(deliverVersions.length === 1 && deliverVersions[0]?.runId === deliverRun!.id, '同 run 重放 present_result 不重复创建版本')

      // 「继续」类消息恢复最近中断轮次；已完成轮次不劫持，照常另起新轮
      const [waitingContinue] = await db
        .insert(creationTurns)
        .values({
          sessionId: sid,
          requestKey: 'probe_ws_resume_turn_continue',
          userContent: '等待继续的断点',
          status: 'failed',
          error: '服务重启导致本轮中断',
          loopState: JSON.stringify({ ...baseState, rounds: 0, steps: 0, messages: [{ role: 'user', content: '等待继续的断点' }] }),
          createdAt: now + 1,
          updatedAt: now + 1,
        })
        .returning()
      const continueScript = scriptedChat([{ content: '好的，继续完成了。' }])
      const continued = await engine.startTurn({ sessionId: sid, content: '继续任务', requestKey: 'probe_ws_resume_turn_continue_cmd' }, { chat: continueScript.chat as never, resolveEndpoint: fakeEndpoint })
      check(continued.turnId === waitingContinue!.id && continued.duplicate === false, '发送「继续任务」恢复最近中断轮次而非另起新轮次')
      await continued.done
      const [continuedTurn] = await db.select().from(creationTurns).where(eq(creationTurns.id, waitingContinue!.id))
      check(continuedTurn?.status === 'completed' && continuedTurn?.summary === '好的，继续完成了。', '「继续」恢复后同轮完成')
      let completedRejected = false
      try {
        await runMod.resumeTurn({ sessionId: sid, turnId: continuedTurn!.id })
      } catch (error) {
        completedRejected = (error as { code?: string }).code === 'not_resumable'
      }
      check(completedRejected, '已完成的轮次拒绝恢复（not_resumable）')

      // 运行详情断点续跑同步：按 run 反查工作区轮次并恢复，轮次与内置 run 一起回到完成
      const syncNow = now + 2
      const [syncRun] = await db
        .insert(pipelineRuns)
        .values({ projectId: prepared.projectId, templateKey: 'agent-loop', chainKind: 'route', status: 'failed', error: 'interrupted', input: JSON.stringify({ goal: '同步恢复用例' }), createdAt: syncNow, updatedAt: syncNow })
        .returning()
      const [syncTurn] = await db
        .insert(creationTurns)
        .values({
          sessionId: sid,
          requestKey: 'probe_ws_resume_turn_sync',
          userContent: '运行详情同步恢复',
          status: 'failed',
          error: '服务重启导致本轮中断',
          runId: syncRun!.id,
          loopState: JSON.stringify({ ...baseState, rounds: 0, steps: 0, runId: syncRun!.id, messages: [{ role: 'user', content: '运行详情同步恢复' }] }),
          createdAt: syncNow,
          updatedAt: syncNow,
        })
        .returning()
      const syncScript = scriptedChat([{ content: '运行详情触发的恢复也完成了。' }])
      const synced = await runMod.resumeWorkspaceTurnByRun(syncRun!.id, { chat: syncScript.chat as never, resolveEndpoint: fakeEndpoint })
      check(!!synced && synced.turnId === syncTurn!.id, '按 run 能反查到工作区轮次并交给同一恢复实现')
      await synced!.done
      const [syncRunDone] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, syncRun!.id))
      const [syncTurnDone] = await db.select().from(creationTurns).where(eq(creationTurns.id, syncTurn!.id))
      check(syncRunDone?.status === 'completed' && syncTurnDone?.status === 'completed', '运行详情触发的恢复同步推进轮次与内置 run 到 completed')

      // 最近一轮已完成时再发「继续」不恢复旧轮，按普通新消息开新一轮
      const beforeTurns = (await db.select().from(creationTurns).where(eq(creationTurns.sessionId, sid))).length
      const newScript = scriptedChat([{ content: '收到，这是新的一轮。' }])
      const fresh = await engine.startTurn({ sessionId: sid, content: '继续', requestKey: 'probe_ws_resume_turn_fresh' }, { chat: newScript.chat as never, resolveEndpoint: fakeEndpoint })
      await fresh.done
      const afterTurns = await db.select().from(creationTurns).where(eq(creationTurns.sessionId, sid))
      const [freshTurn] = afterTurns.filter((t) => t.id === fresh.turnId)
      check(fresh.turnId !== synced!.turnId && afterTurns.length === beforeTurns + 1 && freshTurn?.userContent === '继续', '最近一轮已完成时「继续」按新消息另起轮次')

      // 运行详情断点续跑走 HTTP：工作区轮次不可恢复时把领域错误如实翻成 409，而不是落回通用引擎续跑
      const { app } = await import('../src/app')
      await db.update(pipelineRuns).set({ status: 'failed', error: 'interrupted', completedAt: null, updatedAt: Date.now() }).where(eq(pipelineRuns.id, syncRun!.id))
      const syncRouteRes = await app.request(`/api/v1/runs/${syncRun!.id}/resume`, { method: 'POST' })
      const syncRouteBody = (await syncRouteRes.json()) as { error?: { code?: string } }
      check(syncRouteRes.status === 409 && syncRouteBody.error?.code === 'not_resumable', '运行详情续跑遇到已完成的工作区轮次拒 409 not_resumable（不走通用引擎续跑）')
    },

    async delete() {
      const { app } = await import('../src/app')
      const { CALLER_HEADER, CONFIRM_FOREIGN_QUERY, parseCallerStamp } = await import('../src/services/run-delete')
      const owner = { [CALLER_HEADER]: 'probe-owner' }
      const stranger = { [CALLER_HEADER]: 'probe-stranger' }
      const prepareViaHttp = async (content: string, requestKey: string, headers: Record<string, string>) => {
        const res = await app.request('/api/v1/creation-workspaces', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({ content, requestKey }),
        })
        return (await res.json()) as { sessionId: number; projectId: number }
      }
      // 删除请求的路径一律写成整串模板字面量：端点台账靠静态还原认覆盖，`url + query` 这种拼接
      // 拼不出整串，新端点会既计进声明面又留在余量里，把基线推高判红。
      const workspaceRows = async (sid: number) => {
        const turns = await db.select().from(creationTurns).where(eq(creationTurns.sessionId, sid))
        const events = await db.select().from(creationTurnEvents).where(eq(creationTurnEvents.sessionId, sid))
        const versions = await db.select().from(creationVersions).where(eq(creationVersions.sessionId, sid))
        return { turns: turns.length, events: events.length, versions: versions.length }
      }

      // 同主 + 未立项：会话连同草稿影子项目一并回收（草稿项目在任何列表里都不出现，只删会话就是永久滞留）
      const own = await prepareViaHttp('删除用例·同主未立项', 'probe_ws_del_own', owner)
      const [stamped] = await db.select().from(projects).where(eq(projects.id, own.projectId))
      check(parseCallerStamp(stamped?.settings) === 'probe-owner', 'HTTP 准备会话把调用方标识盖进影子项目（建删同源，否则工作区删除永远过不了归属闸）')
      const ownRes = await app.request(`/api/v1/creation-workspaces/${own.sessionId}`, { method: 'DELETE', headers: owner })
      const ownBody = (await ownRes.json()) as { mode?: string; purged?: Record<string, number> }
      const [ownProject] = await db.select().from(projects).where(eq(projects.id, own.projectId))
      const [ownSession] = await db.select().from(creationSessions).where(eq(creationSessions.id, own.sessionId))
      check(ownRes.status === 200 && ownBody.mode === 'draft_purged' && !ownProject && !ownSession && ownBody.purged?.projects === 1, '同主未立项：删除回收草稿项目与会话行（draft_purged）')

      // 异主：闸门在写事务开启前拒绝，整条记录原样；带逐个确认才放行（只放行这一条）
      const alien = await prepareViaHttp('删除用例·异主未立项', 'probe_ws_del_alien', owner)
      const deny = await app.request(`/api/v1/creation-workspaces/${alien.sessionId}`, { method: 'DELETE', headers: stranger })
      const denyBody = (await deny.json()) as { error?: { code?: string; message?: string } }
      const [alienSession] = await db.select().from(creationSessions).where(eq(creationSessions.id, alien.sessionId))
      const [alienProject] = await db.select().from(projects).where(eq(projects.id, alien.projectId))
      check(deny.status === 409 && denyBody.error?.code === 'project_not_owned' && !!alienSession && !!alienProject, '异主删除被归属闸拦下（409 project_not_owned），拒绝路径零写入')
      check(String(denyBody.error?.message ?? '').includes(CONFIRM_FOREIGN_QUERY), '拒绝文案点明放行方式（逐个确认参数名）')
      const forced = await app.request(`/api/v1/creation-workspaces/${alien.sessionId}?confirm_foreign=1`, { method: 'DELETE', headers: stranger })
      const [alienProjectForced] = await db.select().from(projects).where(eq(projects.id, alien.projectId))
      check(forced.status === 200 && ((await forced.json()) as { mode?: string }).mode === 'draft_purged' && !alienProjectForced, '带逐个确认后异主删除放行，草稿项目一并回收')

      // 旧创作入口的归属口径（不带 ownership 选项）：归属不明时仍照常只删会话、把原因写进 reason，不抛 409
      const { deleteCreationSession } = await import('../src/services/creation-chat/session-delete')
      const degrade = await prepareViaHttp('删除用例·旧入口口径', 'probe_ws_del_degrade', owner)
      const degraded = await deleteCreationSession(degrade.sessionId, { callerHeader: 'probe-stranger' })
      const [degradeProject] = await db.select().from(projects).where(eq(projects.id, degrade.projectId))
      check(degraded.mode === 'session_only' && degraded.reason.includes('归属') && !!degradeProject, '旧入口归属口径未变：降级为 session_only 并回传原因，项目保留')
      await db.delete(projects).where(eq(projects.id, degrade.projectId))

      // 活动轮次未收口：删除被拒，三张工作区表一枚不少；收口后才删得掉
      const busy = await prepareViaHttp('删除用例·轮次在途', 'probe_ws_del_busy', owner)
      const now = Date.now()
      const [busyTurn] = await db.insert(creationTurns).values({ sessionId: busy.sessionId, requestKey: 'probe_ws_del_busy_turn', userContent: '正在做的一条', status: 'running', createdAt: now, updatedAt: now, startedAt: now }).returning()
      await db.insert(creationTurnEvents).values({ sessionId: busy.sessionId, turnId: busyTurn!.id, seq: 1, type: 'turn_started', payload: '{}', createdAt: now })
      await db.insert(creationVersions).values({ sessionId: busy.sessionId, projectId: busy.projectId, versionNo: 1, summary: '在途轮次的版本占位', createdAt: now })
      await db.update(creationSessions).set({ status: 'working', activeTurnId: busyTurn!.id, updatedAt: now }).where(eq(creationSessions.id, busy.sessionId))
      const rowsBefore = await workspaceRows(busy.sessionId)
      const busyRes = await app.request(`/api/v1/creation-workspaces/${busy.sessionId}`, { method: 'DELETE', headers: owner })
      const busyBody = (await busyRes.json()) as { error?: { code?: string } }
      const rowsAfter = await workspaceRows(busy.sessionId)
      check(busyRes.status === 409 && busyBody.error?.code === 'turn_active', '轮次在途时删除被拒（409 turn_active）')
      check(rowsBefore.turns === 1 && rowsBefore.events === 1 && rowsBefore.versions === 1 && JSON.stringify(rowsBefore) === JSON.stringify(rowsAfter), '在途拒绝前后轮次/事件/版本行数一致（没有半删）')
      await db.update(creationTurns).set({ status: 'completed', completedAt: Date.now(), updatedAt: Date.now() }).where(eq(creationTurns.id, busyTurn!.id))
      await db.update(creationSessions).set({ status: 'idle', activeTurnId: null, updatedAt: Date.now() }).where(eq(creationSessions.id, busy.sessionId))
      const busyPurged = await app.request(`/api/v1/creation-workspaces/${busy.sessionId}`, { method: 'DELETE', headers: owner })
      const busyPurgedBody = (await busyPurged.json()) as { mode?: string; purged?: Record<string, number> }
      const rowsPurged = await workspaceRows(busy.sessionId)
      check(busyPurged.status === 200 && busyPurgedBody.mode === 'draft_purged' && busyPurgedBody.purged?.creationTurns === 1 && busyPurgedBody.purged?.creationVersions === 1, '轮次收口后删除成功，回收计数覆盖工作区三张表')
      check(rowsPurged.turns === 0 && rowsPurged.events === 0 && rowsPurged.versions === 0, '回收后工作区三张表无残留行（不留指向已删会话的无主行）')

      // 轮次挂着的 run 仍在产出：run_active（旧链只看会话行 runId，工作区必须顺着轮次行查）
      const launched = await prepareViaHttp('删除用例·已立项', 'probe_ws_del_launched', owner)
      const [seedRun] = await db.insert(pipelineRuns).values({ projectId: launched.projectId, templateKey: 'mengbao-episode', chainKind: 'route', status: 'running', input: '{}', createdAt: now, updatedAt: now }).returning()
      const [lateTurn] = await db.insert(creationTurns).values({ sessionId: launched.sessionId, requestKey: 'probe_ws_del_launched_turn', userContent: '已交付的一轮', status: 'completed', runId: seedRun!.id, createdAt: now, updatedAt: now }).returning()
      await db.insert(creationTurnEvents).values({ sessionId: launched.sessionId, turnId: lateTurn!.id, seq: 1, type: 'user_message', payload: '{}', createdAt: now })
      await db.insert(creationVersions).values({ sessionId: launched.sessionId, projectId: launched.projectId, versionNo: 1, runId: seedRun!.id, summary: '已交付版本', createdAt: now })
      const runGuard = await app.request(`/api/v1/creation-workspaces/${launched.sessionId}`, { method: 'DELETE', headers: owner })
      const runGuardBody = (await runGuard.json()) as { error?: { code?: string } }
      check(runGuard.status === 409 && runGuardBody.error?.code === 'run_active', '轮次名下的 run 仍在产出时删除被拒（409 run_active，顺着轮次行查到 run）')
      await db.update(pipelineRuns).set({ status: 'completed', completedAt: Date.now(), updatedAt: Date.now() }).where(eq(pipelineRuns.id, seedRun!.id))
      const onlyRes = await app.request(`/api/v1/creation-workspaces/${launched.sessionId}`, { method: 'DELETE', headers: owner })
      const onlyBody = (await onlyRes.json()) as { mode?: string; projectId?: number; reason?: string; purged?: Record<string, number> }
      const [keptProject] = await db.select().from(projects).where(eq(projects.id, launched.projectId))
      const [keptRun] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, seedRun!.id))
      const rowsOnly = await workspaceRows(launched.sessionId)
      const [keptSession] = await db.select().from(creationSessions).where(eq(creationSessions.id, launched.sessionId))
      check(onlyRes.status === 200 && onlyBody.mode === 'session_only' && onlyBody.projectId === launched.projectId, '草稿项目名下已有 run 时只删对话（session_only），不牵连项目')
      check(!!keptProject && !!keptRun && !keptSession && String(onlyBody.reason ?? '').includes('制作记录'), '项目与运行记录保留、会话行消失，原因如实回传')
      check(rowsOnly.turns === 0 && rowsOnly.events === 0 && rowsOnly.versions === 0 && onlyBody.purged?.turns === 1 && onlyBody.purged?.versions === 1, 'session_only 也连带清掉轮次/事件/版本（计数键 sessions/turns/versions 同形回显）')

      // 旧版会话（runtime_version=1）不在本面管理；不存在的编号走 404
      const [legacyProject] = await db.insert(projects).values({ name: '旧版链路归属项目', status: 'active', createdAt: now, updatedAt: now }).returning()
      const [legacySession] = await db.insert(creationSessions).values({ projectId: legacyProject!.id, requestKey: 'probe_ws_del_legacy', status: 'idle', runtimeVersion: 1, createdAt: now, updatedAt: now }).returning()
      const legacyRes = await app.request(`/api/v1/creation-workspaces/${legacySession!.id}`, { method: 'DELETE', headers: owner })
      const legacyBody = (await legacyRes.json()) as { error?: { code?: string } }
      const [legacyStill] = await db.select().from(creationSessions).where(eq(creationSessions.id, legacySession!.id))
      check(legacyRes.status === 409 && legacyBody.error?.code === 'legacy_session' && !!legacyStill, '旧版会话被工作区删除入口挡下（409 legacy_session），行原样保留')
      const missingRes = await app.request('/api/v1/creation-workspaces/999999', { method: 'DELETE', headers: owner })
      check(missingRes.status === 404, '删除不存在的会话返回 404')
      await db.delete(creationSessions).where(eq(creationSessions.id, legacySession!.id))
      await db.delete(projects).where(eq(projects.id, legacyProject!.id))
    },
  }

  await runSections({
    log,
    title: '对话工作区',
    checker,
    sections,
    runners,
    cleanup: envCleanup,
  })
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
