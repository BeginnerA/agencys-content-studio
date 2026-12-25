/**
 * 对话工作区探针：真库隔离环境 + 注入假模型通道与假工具执行（零网络、零计费）。
 * 覆盖：准备会话幂等、发起轮次立即返回与后台收口、ask_user 挂起与回答续跑、
 * present_result 防伪与版本创建、propose_changes 挂起与批准/拒绝、并发轮次拒绝、取消、启动恢复与读模型回放。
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
  const { assets, creationSessions, creationTurnEvents, creationTurns, creationVersions, pipelineRuns, projects, usageRecords } = await import('../src/db/schema')
  const { writeTextAsset } = await import('../src/services/storage')
  const engine = await import('../src/services/creation-workspace/turn-engine')
  const reader = await import('../src/services/creation-workspace/read')

  await initDb()

  type ScriptStep = { content?: string; toolCalls?: Array<{ id: string; name: string; arguments: string }> }
  interface ChatCall {
    content: string
    toolCalls: Array<{ id: string; name: string; arguments: string }>
    usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null
    finishReason: string | null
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

  const sections: string[] = ['prepare', 'deliver', 'modify', 'reject-and-validate', 'cancel-and-read', 'multi-tool', 'run-finalize', 'recover', 'routes']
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
