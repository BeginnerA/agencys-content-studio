/**
 * 对话工作区的模板执行通道探针：真库隔离环境 + 注入假模型通道（零网络、零计费）。
 * 覆盖：模板目录进系统消息、run_template 校验（目录外模板 / 缺必填 / 资产归属 / 合法启动）、
 * 阻塞到稳定态的回执（产物资产编号与步骤进展）、session.runId 挂回本会话、项目模板键回写、
 * present_result 交付版本（manifest 记 template_run_id）、同调用编号重放幂等、
 * 审阅闸挂起为审阅卡（载荷/事件/在途防重/答复校验）、审阅卡批准续跑到完成 / 驳回按停型闸终止两条腿。
 * 手动执行：cd apps/server && npx tsx scripts/probe-workspace-templates.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, REPO_ROOT, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('workspace-templates')

/**
 * 直通模板：一个字面文本步骤（零网络、零计费）。
 * 输入面故意留两种「填了没作用」的形态各一：photos 是只用来验资产归属的可选文件输入，
 * mood 声明了却没有任何步骤读它（说明书与消费面差集）——两者都是下面「无效旋钮披露」断言的承载夹具。
 */
const TPL_PLAIN = `key: probe-ws-template
version: 1
name: 工作区模板直通探针
genre: other
inputs:
  - key: brief
    label: 简报
    kind: text
    required: true
  - key: photos
    label: 照片
    kind: files
    required: false
  - key: mood
    label: 氛围
    kind: text
    required: false
steps:
  - key: write
    action: literal
    title: 写入简报
    inputs:
      text: input.brief
    params: { name_tpl: "probe-brief.txt", output_purpose: brief }
`

/** 带人工审阅闸的模板：挂在写入步骤之后，reject: stop 与混剪模板同形态（驳回即终止运行） */
const TPL_GATE = `key: probe-ws-template-gate
version: 1
name: 工作区模板闸门探针
genre: other
inputs:
  - key: brief
    label: 简报
    kind: text
    required: true
  - key: mood
    label: 氛围
    kind: text
    required: false
steps:
  - key: write
    action: literal
    title: 写入简报
    inputs:
      text: input.brief
    gate: { mode: required, message: "请审阅探针产物（{input.brief}）", reject: stop }
`

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-workspace-templates')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const { db, initDb } = await import('../src/db')
  const { and, asc, eq } = await import('drizzle-orm')
  const { assets, creationSessions, creationTurnEvents, creationTurns, creationVersions, pipelineRuns, pipelineSteps, projects } = await import('../src/db/schema')
  const engine = await import('../src/services/creation-workspace/turn-engine')
  const { loadTemplate } = await import('../src/pipeline/loader')
  const { resolveDefaultTemplateKey } = await import('../src/services/creation-chat/project-meta')
  const { runTemplateAction } = await import('../src/services/creation-workspace/template-runs')
  const { WORKSPACE_WAIT_MAX_SECONDS, WORKSPACE_WAIT_DEFAULT_SECONDS } = await import('../src/services/creation-workspace/contract')
  const { WORKSPACE_TOOL_NAMES, WORKSPACE_TOOL_SCHEMAS } = await import('../src/services/creation-workspace/workspace-tools')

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
    let index = 0
    const chat = async (_endpoint: unknown, messages: Record<string, unknown>[], _options: unknown): Promise<ChatCall> => {
      calls.push(JSON.parse(JSON.stringify(messages)) as Array<Record<string, unknown>>)
      const step = steps[index]
      index += 1
      if (!step) throw new Error('假模型脚本已耗尽')
      return {
        content: step.content ?? '',
        toolCalls: (step.toolCalls ?? []).map((tc) => ({ ...tc })),
        usage: { promptTokens: 12, completionTokens: 6, totalTokens: 18 },
        finishReason: step.toolCalls?.length ? 'tool_calls' : 'stop',
      }
    }
    return { chat, calls }
  }
  const fakeEndpoint = async () => ({
    baseUrl: 'http://127.0.0.1:1',
    apiKey: 'probe-key',
    model: 'probe-model',
    providerKey: 'probe',
    vision: false,
  })
  const call = (id: string, name: string, args: Record<string, unknown>) => ({ id, name, arguments: JSON.stringify(args) })

  async function templateRunsOf(projectId: number): Promise<Array<typeof pipelineRuns.$inferSelect>> {
    const rows = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, projectId)).orderBy(asc(pipelineRuns.id))
    return rows.filter((row) => row.templateKey !== 'agent-loop')
  }
  function toolResultsOf(turn: typeof creationTurns.$inferSelect): Array<Record<string, unknown>> {
    try {
      const state = JSON.parse(turn.loopState ?? '{}') as { messages?: Array<{ role?: string; content?: string }> }
      return (state.messages ?? []).filter((m) => m.role === 'tool').map((m) => JSON.parse(String(m.content ?? '{}')) as Record<string, unknown>)
    } catch {
      return []
    }
  }
  async function eventsOf(turnId: number): Promise<Array<{ type: string; payload: Record<string, unknown> }>> {
    const rows = await db.select().from(creationTurnEvents).where(eq(creationTurnEvents.turnId, turnId)).orderBy(asc(creationTurnEvents.seq))
    return rows.map((row) => ({ type: row.type, payload: JSON.parse(row.payload ?? '{}') as Record<string, unknown> }))
  }

  const deliverables = { sessionId: 0, projectId: 0, plainRunId: 0, plainAssetId: 0, turn1RunId: 0 }

  const sections = ['setup', 'run', 'deliver', 'gate', 'dead-input']
  const runners: Record<string, () => Promise<void>> = {
    async setup() {
      const tplDir = join(process.env.CSTUDIO_WORKSPACE!, 'templates')
      mkdirSync(tplDir, { recursive: true })
      writeFileSync(join(tplDir, 'probe-ws-template.yaml'), TPL_PLAIN, 'utf8')
      writeFileSync(join(tplDir, 'probe-ws-template-gate.yaml'), TPL_GATE, 'utf8')
      check(loadTemplate('probe-ws-template').steps.length === 1, '直通探针模板可加载（steps=1）')
      check(loadTemplate('probe-ws-template-gate').steps[0]?.gate?.reject === 'stop', '闸门探针模板加载出停型审阅闸（reject=stop）')
    },

    async run() {
      const prepared = await engine.prepareWorkspace({ content: '把这些照片做成一支纪念短片', requestKey: 'probe_wst_prepare' })
      const sessionId = prepared.sessionId
      const projectId = prepared.projectId
      deliverables.sessionId = sessionId
      deliverables.projectId = projectId
      const [beforeProject] = await db.select().from(projects).where(eq(projects.id, projectId))
      check(beforeProject?.templateKey === resolveDefaultTemplateKey('other'), '影子项目初建时模板键是默认占位值')

      // 一轮里连发四个 run_template：目录外模板 / 缺必填 / 资产越权 / 合法启动（合法那条阻塞到运行完成）
      const script = scriptedChat([
        {
          toolCalls: [call('rt-missing-key', 'run_template', { template_key: 'no-such-template' }), call('rt-missing-brief', 'run_template', { template_key: 'probe-ws-template', input: { episodes: 2 } }), call('rt-bad-asset', 'run_template', { template_key: 'probe-ws-template', input: { brief: '带一段不存在的素材', photos: [999999] } }), call('rt-ok', 'run_template', { template_key: 'probe-ws-template', input: { brief: '探针简报正文' } })],
        },
        { content: '已按模板完成制作。' },
      ])
      const started = await engine.startTurn({ sessionId, content: '把这些照片做成一支纪念短片', requestKey: 'probe_wst_turn_run' }, { chat: script.chat as never, resolveEndpoint: fakeEndpoint })
      await started.done

      const systemText = String((script.calls[0]?.[0] as { content?: unknown } | undefined)?.content ?? '')
      check(systemText.includes('【可调度模板目录】'), '系统消息注入可调度模板目录')
      check(systemText.includes('probe-ws-template') && systemText.includes('probe-ws-template-gate'), '模板目录列出探针模板（含输入声明）')
      check(systemText.includes('run_template') && systemText.includes('wait_run') && !systemText.includes('review_run'), '工作方式说明列出模板两枚工具（审阅决定不由模型作出）')
      check(WORKSPACE_TOOL_NAMES.includes('run_template') && WORKSPACE_TOOL_NAMES.includes('wait_run') && !WORKSPACE_TOOL_NAMES.includes('review_run'), '工作区工具清单保留模板两枚工具且不含审阅决定工具')

      const [turn] = await db.select().from(creationTurns).where(eq(creationTurns.id, started.turnId))
      check(turn?.status === 'completed', '模板启动轮次正常收口')
      const results = toolResultsOf(turn!)
      const failedCodes = results.filter((r) => r.ok === false).map((r) => (r.error as { code?: string } | undefined)?.code)
      check(failedCodes.includes('template_not_found'), '目录外模板被拒（template_not_found）')
      check(failedCodes.includes('bad_input'), '缺少必填输入被建 run 咽喉拒绝（bad_input）')
      check(failedCodes.includes('bad_asset'), '不存在的素材编号被拒（bad_asset）')
      const okResult = results.find((r) => r.ok === true) as { run_id?: number; status?: string; asset_ids?: number[]; steps?: Array<{ key?: string; status?: string }> } | undefined
      check(!!okResult && Number(okResult.run_id) > 0 && okResult.status === 'completed', 'run_template 阻塞到运行完成并返回 completed')
      check((okResult?.asset_ids ?? []).length === 1 && Number(okResult?.asset_ids?.[0]) > 0, '完成回执带产物资产编号')
      check(okResult?.steps?.[0]?.key === 'write' && okResult?.steps?.[0]?.status === 'succeeded', '完成回执带步骤进展（write/succeeded）')

      const runs = await templateRunsOf(projectId)
      check(runs.length === 1, `只有一条模板 run 落库（实得 ${runs.length}）`)
      const tplRun = runs[0]!
      deliverables.plainRunId = tplRun.id
      deliverables.plainAssetId = okResult?.asset_ids?.[0] ?? 0
      deliverables.turn1RunId = turn?.runId ?? 0
      check(tplRun.id === okResult?.run_id && tplRun.templateKey === 'probe-ws-template' && tplRun.chainKind === 'route', '模板 run 归属模板键与执行链（route）')
      check(tplRun.status === 'completed' && String(tplRun.templateSnapshot ?? '').includes('probe-ws-template'), '模板 run 走到 completed 且固化模板快照')
      const [sessionRow] = await db.select().from(creationSessions).where(eq(creationSessions.id, sessionId))
      check(sessionRow?.runId === tplRun.id, '会话当前制作运行挂回这条模板 run（session.runId）')
      const [afterProject] = await db.select().from(projects).where(eq(projects.id, projectId))
      check(afterProject?.templateKey === 'probe-ws-template', '模板跑过之后项目模板键回写为真实模板（template_key）')
      const stepRows = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, tplRun.id))
      check(stepRows.length === 1 && stepRows[0]?.status === 'succeeded', '模板步骤行独立落库（挂在模板 run 名下）')
      const evs = await eventsOf(started.turnId)
      const okEvent = evs.find((e) => e.type === 'tool_finished' && e.payload.callId === 'rt-ok')
      check(okEvent?.payload.run_id === tplRun.id && okEvent?.payload.name === 'run_template', 'tool_finished 事件带模板运行编号与工具名')
      check(okEvent?.payload.title === '按模板制作' && String(okEvent?.payload.brief ?? '').includes('probe-ws-template'), 'tool_finished 事件带可读标题与摘要')
    },

    async deliver() {
      const { sessionId, projectId, plainRunId, plainAssetId, turn1RunId } = deliverables
      // 越界与乱值的等待时长：四枚都要被响亮拒绝（静默钳制会把「模型以为等了 20 分钟」洗成「实际等了 5 分钟」）
      const runsBeforeReject = (await templateRunsOf(projectId)).length
      const overAsk = scriptedChat([
        {
          toolCalls: [call('wt-over', 'wait_run', { run_id: plainRunId, timeout_seconds: 999999 }), call('wt-zero', 'wait_run', { run_id: plainRunId, timeout_seconds: 0 }), call('wt-text', 'wait_run', { run_id: plainRunId, timeout_seconds: 'abc' }), call('wt-frac', 'wait_run', { run_id: plainRunId, timeout_seconds: 2.5 })],
        },
        { content: '收到，按可用时长继续。' },
      ])
      const overStarted = await engine.startTurn({ sessionId, content: '继续等这版', requestKey: 'probe_wst_turn_wait_over' }, { chat: overAsk.chat as never, resolveEndpoint: fakeEndpoint })
      await overStarted.done
      const [overTurn] = await db.select().from(creationTurns).where(eq(creationTurns.id, overStarted.turnId))
      const runsAfterReject = (await templateRunsOf(projectId)).length
      const overResults = toolResultsOf(overTurn!)
      const overRejects = overResults.filter((r) => r.ok === false) as Array<{ error?: { code?: string; message?: string } }>
      check(overRejects.length === 4, `四枚越界等待全被拒（实得 ${overRejects.length}）`)
      check(
        overRejects.every((r) => r.error?.code === 'bad_arguments'),
        '越界等待拒绝码为 bad_arguments（不再静默收敛取值）',
      )
      check(overRejects[0]?.error?.message?.includes(`上限 ${WORKSPACE_WAIT_MAX_SECONDS} 秒`) === true, `超上限的拒绝点名上限真源（实得：${overRejects[0]?.error?.message ?? '无'}）`)
      const askedWords = ['999999', '0', '"abc"', '2.5']
      check(
        askedWords.every((w) => overRejects.some((r) => String(r.error?.message).includes(w))),
        `每条拒绝都回显收到的原值（缺 ${askedWords.filter((w) => !overRejects.some((r) => String(r.error?.message).includes(w))).join('、') || '无'}）`,
      )
      check(
        overRejects.slice(1).every((r) => String(r.error?.message).includes(String(WORKSPACE_WAIT_DEFAULT_SECONDS))),
        '拒绝话给出缺省时长，模型知道省掉该键即可',
      )
      check(runsAfterReject === runsBeforeReject, `越界拒绝在启动运行之前就返回，零新建运行（前后 ${runsBeforeReject} → ${runsAfterReject}）`)

      const script = scriptedChat([{ toolCalls: [call('wait-bad', 'wait_run', { run_id: turn1RunId })] }, { toolCalls: [call('wait-ok', 'wait_run', { run_id: plainRunId })] }, { toolCalls: [call('present-1', 'present_result', { summary: '按模板把素材拼成了成片', asset_ids: [plainAssetId] })] }, { content: '已经交付一版。' }])
      const started = await engine.startTurn({ sessionId, content: '交付这版', requestKey: 'probe_wst_turn_deliver' }, { chat: script.chat as never, resolveEndpoint: fakeEndpoint })
      await started.done
      const [turn] = await db.select().from(creationTurns).where(eq(creationTurns.id, started.turnId))
      check(turn?.status === 'completed', '交付轮次正常收口')
      const results = toolResultsOf(turn!)
      const badRunResult = results.find((r) => r.ok === false && (r.error as { code?: string } | undefined)?.code === 'bad_run')
      check(!!badRunResult, 'wait_run 拒绝等待对话自身的内置 run（bad_run）')
      const waitResult = results.find((r) => r.status === 'completed') as { run_id?: number; asset_ids?: number[] } | undefined
      check(waitResult?.run_id === plainRunId && (waitResult?.asset_ids ?? []).includes(plainAssetId), 'wait_run 完成回执带运行编号与产物资产编号')
      const evs = await eventsOf(started.turnId)
      const waitEvent = evs.find((e) => e.type === 'tool_finished' && e.payload.callId === 'wait-ok')
      check(waitEvent?.payload.run_id === plainRunId && Array.isArray(waitEvent?.payload.asset_ids), 'wait_run 的 tool_finished 事件带运行编号与资产编号')
      const versions = await db.select().from(creationVersions).where(eq(creationVersions.sessionId, sessionId)).orderBy(asc(creationVersions.versionNo))
      const v1 = versions[0]
      const manifest = JSON.parse(v1?.manifest ?? '{}') as { template_run_id?: number; run_id?: number }
      check(versions.length === 1 && v1?.versionNo === 1, '模板产物交付生成版本 v1')
      check(manifest.template_run_id === plainRunId, '版本 manifest 记下产出资产的模板运行编号（template_run_id）')
      check(v1?.runId === turn?.runId, '版本 runId 仍指本轮内置 run（断点重放幂等判据不漂移）')
      const [assetRow] = await db.select().from(assets).where(eq(assets.id, plainAssetId))
      check(assetRow?.runId === plainRunId && assetRow?.projectId === projectId, '模板产物归属到这条模板 run 与项目')

      // 崩溃重放幂等：同一工具调用编号再调 run_template 复用原 run，不新建、不重复计费
      const [marker] = await db
        .select()
        .from(pipelineSteps)
        .where(and(eq(pipelineSteps.runId, turn1RunId), eq(pipelineSteps.stepKey, 'run_template:rt-ok')))
      check(marker?.status === 'succeeded' && JSON.parse(marker?.output ?? '{}').run_id === plainRunId, '内置 run 名下留 run_template 幂等标记（输出记 run_id）')
      const replay = await runTemplateAction({ session: { id: sessionId, projectId }, isCancelled: () => false, agentRunId: turn1RunId, callId: 'rt-ok' }, { template_key: 'probe-ws-template', input: { brief: '探针简报正文' } })
      const replayBody = replay as unknown as { ok?: boolean; run_id?: number; idempotent_replay?: boolean; status?: string }
      check(replayBody.ok === true && replayBody.run_id === plainRunId && replayBody.idempotent_replay === true && replayBody.status === 'completed', '同调用编号重放复用原模板 run 并返回当前状态')
      check((await templateRunsOf(projectId)).length === 1, '重放路径不新建模板 run')
    },

    async gate() {
      const { sessionId, projectId } = deliverables

      // 第一条闸门 run：run_template 等运行停在审阅闸时改挂审阅卡（本轮挂起等用户，不把闸门回执交给模型）
      const approveScript = scriptedChat([{ toolCalls: [call('gate-start', 'run_template', { template_key: 'probe-ws-template-gate', input: { brief: '闸门稿件甲' } })] }, { content: '已按你的批准交付。' }])
      const startTurn = await engine.startTurn({ sessionId, content: '做一版带审阅的', requestKey: 'probe_wst_turn_gate_start' }, { chat: approveScript.chat as never, resolveEndpoint: fakeEndpoint })
      await startTurn.done
      const runs = await templateRunsOf(projectId)
      const gateRun = runs[runs.length - 1]!
      check(gateRun.templateKey === 'probe-ws-template-gate' && gateRun.status === 'waiting_input', '带审阅闸的模板 run 停在 waiting_input')
      const [gateProject] = await db.select().from(projects).where(eq(projects.id, projectId))
      check(gateProject?.templateKey === 'probe-ws-template-gate', '再跑另一模板后项目模板键跟着回写为最新模板')
      const [gateStep] = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, gateRun.id))
      const previewIds = (JSON.parse(gateStep?.output ?? '{}').asset_ids ?? []) as number[]
      check(gateStep?.status === 'waiting_input' && gateStep?.stepKey === 'write' && previewIds.length === 1, '审阅闸挂起步骤带预览产物资产编号')
      const [startRow] = await db.select().from(creationTurns).where(eq(creationTurns.id, startTurn.turnId))
      check(startRow?.status === 'waiting_user' && startRow?.pendingKind === 'gate', '模板停在审阅闸时本轮挂起为等待审阅（gate）')
      const pending = JSON.parse(startRow?.pendingPayload ?? '{}') as {
        callId?: string
        runId?: number
        stepKey?: string
        title?: string
        message?: string
        previewAssetIds?: number[]
      }
      check(pending.callId === 'gate-start' && pending.runId === gateRun.id && pending.stepKey === 'write', '审阅卡载荷带工具调用、运行与挂起步骤')
      check(pending.title === '写入简报' && pending.message === '请审阅探针产物（闸门稿件甲）', '审阅卡提示语已按运行输入内插')
      check(JSON.stringify(pending.previewAssetIds) === JSON.stringify(previewIds), '审阅卡载荷带预览产物资产编号')
      const startEvents = await eventsOf(startTurn.turnId)
      check(
        startEvents.some((e) => e.type === 'gate_waiting' && e.payload.callId === 'gate-start' && e.payload.message === pending.message),
        'gate_waiting 事件带审阅卡内容',
      )
      check(!startEvents.some((e) => e.type === 'tool_finished' && e.payload.callId === 'gate-start'), '审阅期间工具收口事件留到放行后再发')
      check(
        startEvents.some((e) => e.type === 'tool_started' && e.payload.callId === 'gate-start'),
        '工具开始事件在审阅卡挂起前已发出',
      )

      // 挂起期间：新消息被拒；直接重复启动被在途防重拒绝；答复缺明确批准/驳回被拒且不改状态
      let busyRejected = false
      try {
        await engine.startTurn({ sessionId, content: '再来一条', requestKey: 'probe_wst_turn_gate_busy' }, { chat: scriptedChat([]).chat as never, resolveEndpoint: fakeEndpoint })
      } catch (error) {
        busyRejected = (error as { code?: string }).code === 'awaiting_answer'
      }
      check(busyRejected, '审阅卡挂起期间发新消息被拒（awaiting_answer）')
      const dupAttempt = await runTemplateAction({ session: { id: sessionId, projectId }, isCancelled: () => false }, { template_key: 'probe-ws-template-gate', input: { brief: '闸门稿件乙' } })
      check(!dupAttempt.ok && dupAttempt.error.code === 'run_in_flight', '在途模板运行期间再次启动被拒（run_in_flight）')
      check((await templateRunsOf(projectId)).length === runs.length, 'run_in_flight 拒绝路径零新建运行')
      let badAnswer: unknown = null
      try {
        await engine.answerTurn({ sessionId, turnId: startTurn.turnId, callId: pending.callId ?? '', answer: '直接批准' }, { chat: approveScript.chat as never, resolveEndpoint: fakeEndpoint })
      } catch (error) {
        badAnswer = error
      }
      check((badAnswer as { code?: string } | null)?.code === 'bad_answer', '审阅卡答复缺明确批准/驳回被拒（bad_answer）')
      const [stillRow] = await db.select().from(creationTurns).where(eq(creationTurns.id, startTurn.turnId))
      check(stillRow?.status === 'waiting_user' && stillRow?.pendingKind === 'gate', '被拒答复不改轮次挂起状态')

      // 用户在审阅卡上批准 → 引擎放行 → 运行续跑到完成 → 工具回执回填并交回模型
      const resumed = await engine.answerTurn({ sessionId, turnId: startTurn.turnId, callId: pending.callId ?? '', approved: true }, { chat: approveScript.chat as never, resolveEndpoint: fakeEndpoint })
      await resumed.done
      const [doneTurn] = await db.select().from(creationTurns).where(eq(creationTurns.id, startTurn.turnId))
      check(doneTurn?.status === 'completed', '审阅卡批准后本轮续跑到完成')
      const doneResults = toolResultsOf(doneTurn!)
      const approvedResult = doneResults.find((r) => r.status === 'completed') as { run_id?: number; asset_ids?: number[] } | undefined
      check(approvedResult?.run_id === gateRun.id && (approvedResult?.asset_ids ?? []).length === 1, '批准后工具回执回填为完成状态并带产物编号')
      const doneEvents = await eventsOf(startTurn.turnId)
      check(
        doneEvents.some((e) => e.type === 'user_answer' && e.payload.await === 'gate' && e.payload.approved === true),
        '审阅决定记入 user_answer 事件',
      )
      const gateFinish = doneEvents.find((e) => e.type === 'tool_finished' && e.payload.callId === 'gate-start')
      check(gateFinish?.payload.ok === true && gateFinish?.payload.run_id === gateRun.id && Array.isArray(gateFinish?.payload.asset_ids), '审阅放行后 tool_finished 事件带运行号与产物编号')
      check(gateFinish?.payload.name === 'run_template' && String(gateFinish?.payload.brief ?? '').includes('probe-ws-template-gate'), '审阅放行后 tool_finished 保留工具名与摘要')
      const [doneRun] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, gateRun.id))
      check(doneRun?.status === 'completed', '批准后模板 run 走到 completed')

      // 第二条闸门 run：用户在审阅卡上驳回（reject: stop）→ 运行按模板语义终止为 failed
      const rejectStartScript = scriptedChat([{ toolCalls: [call('gate2-start', 'run_template', { template_key: 'probe-ws-template-gate', input: { brief: '闸门稿件乙' } })] }, { content: '按你的意见驳回了这版。' }])
      const rejectStart = await engine.startTurn({ sessionId, content: '再来一版', requestKey: 'probe_wst_turn_gate2_start' }, { chat: rejectStartScript.chat as never, resolveEndpoint: fakeEndpoint })
      await rejectStart.done
      const runsAfterSecond = await templateRunsOf(projectId)
      const gateRun2 = runsAfterSecond[runsAfterSecond.length - 1]!
      check(gateRun2.id !== gateRun.id && gateRun2.status === 'waiting_input', '第二条模板 run 停在审阅闸')
      const [rejectStartRow] = await db.select().from(creationTurns).where(eq(creationTurns.id, rejectStart.turnId))
      check(rejectStartRow?.status === 'waiting_user' && rejectStartRow?.pendingKind === 'gate', '第二条运行同样挂起为审阅卡')
      const pending2 = JSON.parse(rejectStartRow?.pendingPayload ?? '{}') as { callId?: string; message?: string }
      check(pending2.message === '请审阅探针产物（闸门稿件乙）', '第二条运行审阅卡提示语内插对应输入')
      const rejectResume = await engine.answerTurn({ sessionId, turnId: rejectStart.turnId, callId: pending2.callId ?? '', approved: false, note: '探针驳回意见' }, { chat: rejectStartScript.chat as never, resolveEndpoint: fakeEndpoint })
      await rejectResume.done
      const [rejectRow] = await db.select().from(creationTurns).where(eq(creationTurns.id, rejectStart.turnId))
      check(rejectRow?.status === 'completed', '审阅卡驳回后本轮续跑收口')
      const rejectResults = toolResultsOf(rejectRow!)
      const failedResult = rejectResults.find((r) => r.status === 'failed') as { ok?: boolean; error?: { code?: string; message?: string } } | undefined
      check(failedResult?.ok === false && failedResult?.error?.code === 'run_failed' && String(failedResult?.error?.message ?? '').includes('人工审阅未接受'), '审阅卡驳回后停型闸把运行终止为 failed 并回填失败回执')
      const [failedRun] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, gateRun2.id))
      check(failedRun?.status === 'failed' && String(failedRun?.error ?? '').includes('人工审阅未接受'), '驳回终止在模板 run 行留痕（status=failed + 原因）')
      const [rejectedStep] = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, gateRun2.id))
      const gateDoc = JSON.parse(rejectedStep?.output ?? '{}').gate as { decision?: string; note?: string } | undefined
      check(gateDoc?.decision === 'reject' && gateDoc?.note === '探针驳回意见', '驳回决定与意见记入步骤产物（审阅留痕）')
      const rejectEvents = await eventsOf(rejectStart.turnId)
      check(
        rejectEvents.some((e) => e.type === 'user_answer' && e.payload.await === 'gate' && e.payload.approved === false && e.payload.note === '探针驳回意见'),
        '驳回决定与意见记入 user_answer 事件',
      )
      const rejectFinish = rejectEvents.find((e) => e.type === 'tool_finished' && e.payload.callId === 'gate2-start')
      check(rejectFinish?.payload.ok === false && String(rejectFinish?.payload.error ?? '').includes('人工审阅未接受'), '驳回后 tool_finished 标明失败原因')

      // 第三条闸门 run：批准时改写待审文本（textOverride）并把决定/附言交给模型（gate_decision）
      const overrideText = '审阅时改写后的口播稿正文'
      const overrideNote = '批注：语速放慢一点'
      const overrideScript = scriptedChat([{ toolCalls: [call('gate3-start', 'run_template', { template_key: 'probe-ws-template-gate', input: { brief: '闸门稿件丙', mood: '审阅时填的无效旋钮', probe_ghost_key: '模型自己造的输入键' } })] }, { content: '已按改写稿继续。' }])
      const overrideStart = await engine.startTurn({ sessionId, content: '再来一版改好的', requestKey: 'probe_wst_turn_gate3_start' }, { chat: overrideScript.chat as never, resolveEndpoint: fakeEndpoint })
      await overrideStart.done
      const runsAfterThird = await templateRunsOf(projectId)
      const gateRun3 = runsAfterThird[runsAfterThird.length - 1]!
      check(gateRun3.id !== gateRun2.id && gateRun3.status === 'waiting_input', '第三条模板 run 停在审阅闸')
      const [overrideRow] = await db.select().from(creationTurns).where(eq(creationTurns.id, overrideStart.turnId))
      const pending3 = JSON.parse(overrideRow?.pendingPayload ?? '{}') as { callId?: string }
      const overrideResume = await engine.answerTurn({ sessionId, turnId: overrideStart.turnId, callId: pending3.callId ?? '', approved: true, note: overrideNote, textOverride: overrideText }, { chat: overrideScript.chat as never, resolveEndpoint: fakeEndpoint })
      await overrideResume.done
      const [overrideDone] = await db.select().from(creationTurns).where(eq(creationTurns.id, overrideStart.turnId))
      check(overrideDone?.status === 'completed', '改写文本后批准本轮续跑收口')
      const [overrideRun] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, gateRun3.id))
      check(overrideRun?.status === 'completed', '改写文本后批准模板 run 走到 completed')
      const [overrideStep] = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, gateRun3.id))
      const overrideIds = (JSON.parse(overrideStep?.output ?? '{}').asset_ids ?? []) as number[]
      const { readTextAsset } = await import('../src/services/storage')
      const overrideBody = overrideIds[0] ? await readTextAsset(overrideIds[0]) : ''
      check(overrideIds.length === 1 && overrideBody === overrideText, `对话里改写待审文本后批准，运行内该资产正文等于改写值（实得正文前字：${overrideBody.slice(0, 24)}）`)
      const overrideReceipt = toolResultsOf(overrideDone!).find((r) => r.status === 'completed') as { gate_decision?: { approved?: boolean; note?: string }; ignored_keys?: unknown[]; ineffective_keys?: unknown[] } | undefined
      check(overrideReceipt?.gate_decision?.approved === true && overrideReceipt?.gate_decision?.note === overrideNote, '批准附言随 gate_decision 回到工具回执（进模型消息链）')
      check(Array.isArray(overrideReceipt?.ignored_keys) && overrideReceipt!.ignored_keys!.includes('probe_ghost_key'), `停在审阅闸的运行被丢弃的未声明输入键随回填回执交代给模型（实得 ${JSON.stringify(overrideReceipt?.ignored_keys ?? null)}）`)
      check(Array.isArray(overrideReceipt?.ineffective_keys) && overrideReceipt!.ineffective_keys!.includes('mood'), `停在审阅闸时挂起的当次回执不交给模型，无消费点键的披露必须随状态存住、回填时补回（实得 ${JSON.stringify(overrideReceipt?.ineffective_keys ?? null)}）`)
      check(JSON.stringify(overrideDone?.loopState ?? '').includes(overrideNote), '批准附言进了模型消息链（loopState）')
    },

    async 'dead-input'() {
      // 说明书里声明、却没有任何步骤消费的输入：目录要点名它，回执也要点名它——否则模型把「我填了」当成「我做到了」
      const { buildTemplateCatalog, renderCatalogForPrompt } = await import('../src/services/creation-chat/agent/template-catalog')
      const catalogText = renderCatalogForPrompt(buildTemplateCatalog())
      check(catalogText.includes('mood(text,可选)「氛围」〔模板无步骤读取，填了不生效〕'), '目录把无消费点的输入标成填了不生效（完整 token 逐字钉）')
      check(catalogText.includes('brief(text,必填)「简报」') && !catalogText.includes('brief(text,必填)「简报」〔'), '有消费点的输入不带无效标记，必填 token 原文不动')

      const prepared = await engine.prepareWorkspace({ content: '把这段简报做成一版', requestKey: 'probe_wst_dead_prepare' })
      const script = scriptedChat([
        {
          toolCalls: [call('rt-clean', 'run_template', { template_key: 'probe-ws-template', input: { brief: '只填有效输入的正文' } }), call('rt-dead', 'run_template', { template_key: 'probe-ws-template', input: { brief: '带无效旋钮的正文', mood: '轻快', probe_ghost_key: '目录外的键' } })],
        },
        { content: '已按模板完成两版。' },
      ])
      const started = await engine.startTurn({ sessionId: prepared.sessionId, content: '把这段简报做成一版', requestKey: 'probe_wst_dead_turn' }, { chat: script.chat as never, resolveEndpoint: fakeEndpoint })
      await started.done
      const systemText = String((script.calls[0]?.[0] as { content?: unknown } | undefined)?.content ?? '')
      check(systemText.includes('〔模板无步骤读取，填了不生效〕的键不要填'), '系统消息解释了无效标记的处置：不要填，也不能据此向用户交代')
      const [turn] = await db.select().from(creationTurns).where(eq(creationTurns.id, started.turnId))
      check(turn?.status === 'completed', '无效旋钮披露轮正常收口')
      const receipts = toolResultsOf(turn!).filter((r) => r.ok === true) as Array<{ run_id?: number; ineffective_keys?: unknown[]; ignored_keys?: unknown[]; asset_ids?: number[] }>
      check(receipts.length === 2, `两条模板运行都完成（实得 ${receipts.length}）`)
      const clean = receipts[0]
      const dead = receipts[1]
      check(clean?.ineffective_keys === undefined && clean?.ignored_keys === undefined, '只填有效输入时回执不带任何无效披露（不给模型制造噪声）')
      check(JSON.stringify(dead?.ineffective_keys) === JSON.stringify(['mood']), `声明了却无消费点的键随回执点名（实得 ${JSON.stringify(dead?.ineffective_keys ?? null)}）`)
      check(JSON.stringify(dead?.ignored_keys) === JSON.stringify(['probe_ghost_key']), '未声明键与无消费点键各自点名，不串台')
      const [deadRun] = await db
        .select()
        .from(pipelineRuns)
        .where(eq(pipelineRuns.id, Number(dead?.run_id)))
      check(JSON.parse(String(deadRun?.input ?? '{}')).mood === '轻快', '被点名的键取值照旧落进 run.input（披露针对被接受的值，不是被丢弃的值）')
      const deadAssetIds = dead?.asset_ids ?? []
      const { readTextAsset } = await import('../src/services/storage')
      const body = deadAssetIds[0] ? await readTextAsset(deadAssetIds[0]) : ''
      check(deadAssetIds.length === 1 && body === '带无效旋钮的正文', '填了无效旋钮后产物正文没变（不生效落在成品上，不止回执一句话）')
      check(prepared.projectId > 0, '无效旋钮披露轮的项目已立项')

      // 钳制机制退场核对：wait_run 里不再出现「取小 + 取整」这类静默收敛取值的写法
      const runsSrc = readFileSync(join(REPO_ROOT, 'apps/server', 'src', 'services', 'creation-workspace', 'template-runs.ts'), 'utf8')
      const waitBody = runsSrc.slice(runsSrc.indexOf('export async function waitRunAction'), runsSrc.indexOf('export async function cancelActiveTemplateRuns'))
      check(waitBody.length > 200 && !waitBody.includes('Math.min(') && !waitBody.includes('Math.floor('), `等待时长不做静默钳制（钳制调用点已撤：Math.min ${String(waitBody.includes('Math.min('))} / Math.floor ${String(waitBody.includes('Math.floor('))}）`)
      check(waitBody.includes('WORKSPACE_WAIT_MAX_SECONDS') && !/timeout_seconds[^\n]*\d{2,}/.test(waitBody.replace(/WORKSPACE_WAIT_MAX_SECONDS|WORKSPACE_WAIT_DEFAULT_SECONDS/g, '')), '上限只引契约常量，不在话术里写死数字')
      const waitParams = WORKSPACE_TOOL_SCHEMAS.find((tool) => tool.function.name === 'wait_run')?.function.parameters as { properties?: { timeout_seconds?: { description?: string } } } | undefined
      const schemaDesc = waitParams?.properties?.timeout_seconds?.description ?? ''
      check(schemaDesc.includes(`不大于 ${WORKSPACE_WAIT_MAX_SECONDS}`) && schemaDesc.includes(String(WORKSPACE_WAIT_DEFAULT_SECONDS)), `工具参数说明的时长口径与拒绝话术同源（实得：${schemaDesc.slice(0, 40) || '空'}）`)
    },
  }

  await runSections({
    log,
    title: '对话工作区模板执行通道',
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
