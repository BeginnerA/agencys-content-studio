/**
 * 画布创作 Agent 探针：真库隔离环境 + 注入假模型通道（零网络、零计费）。
 * 覆盖：画布工具面（读状态 / 建文本·生成·素材节点 / 改节点 / 连线 / 删除 / 整理 / 未就绪跳过 / 等待 / 取消任务 / 未知工具与坏参数）、
 * 轮次循环与事件序列、多轮上下文（历史轮次与画布快照进系统消息、不引用轻松创作）、
 * 并发拒绝与请求键幂等、取消收口不重复记事件、读模型回放、HTTP 路由拒绝路径、启动恢复。
 * 手动执行：cd apps/server && npx tsx scripts/probe-canvas-agent.ts
 */
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('canvas-agent')

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-canvas-agent')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const { db, initDb } = await import('../src/db')
  const { eq } = await import('drizzle-orm')
  const { assets, canvasAgentEvents, canvasAgentTurns, canvasEdges, canvasNodes, genTasks, projects } = await import('../src/db/schema')
  const { createCanvas } = await import('../src/services/creation/canvas')
  const actions = await import('../src/services/canvas-agent/actions')
  const engine = await import('../src/services/canvas-agent/turn-engine')
  const reader = await import('../src/services/canvas-agent/read')
  const { CanvasAgentError } = await import('../src/services/canvas-agent/contract')

  await initDb()
  const now = Date.now()
  const [project] = await db.insert(projects).values({ name: '画布 Agent 探针项目', createdAt: now, updatedAt: now }).returning()
  const projectId = project!.id
  const canvas = await createCanvas(projectId, '探针画布')
  const ctxFor = { canvas, projectId }

  type ScriptStep = {
    content?: string
    toolCalls?: Array<{ id: string; name: string; arguments: string }>
  }
  interface ChatCall {
    content: string
    toolCalls: Array<{ id: string; name: string; arguments: string }>
    usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null
    finishReason: string | null
    reasoningContent: string | null
  }
  function scriptedChat(steps: ScriptStep[]) {
    const calls: Array<Array<Record<string, unknown>>> = []
    let index = 0
    const chat = async (_endpoint: unknown, messages: Record<string, unknown>[], _options: unknown, onDelta?: (delta: string) => void): Promise<ChatCall> => {
      calls.push(JSON.parse(JSON.stringify(messages)) as Array<Record<string, unknown>>)
      const step = steps[index]
      index += 1
      if (!step) throw new Error('假模型脚本已耗尽')
      if (step.content) onDelta?.(step.content)
      return {
        content: step.content ?? '',
        toolCalls: (step.toolCalls ?? []).map((tc) => ({ ...tc })),
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
        finishReason: step.toolCalls?.length ? 'tool_calls' : 'stop',
        reasoningContent: null,
      }
    }
    return { chat, calls }
  }
  const fakeEndpoint = async () => ({
    baseUrl: 'http://127.0.0.1:1',
    apiKey: 'probe-key',
    model: 'probe-model',
    providerKey: 'probe',
  })
  const toolCall = (id: string, name: string, args: Record<string, unknown>) => ({
    id,
    name,
    arguments: JSON.stringify(args),
  })

  let turn1Id = 0
  let textNodeId = 0
  let audioNodeId = 0

  const sections = ['tools', 'turn', 'history-and-busy', 'cancel', 'routes', 'recover']
  const runners: Record<string, () => Promise<void>> = {
    async tools() {
      const empty = await actions.executeCanvasTool(ctxFor, 'get_canvas_state', '{}')
      const emptyNodes = (empty as unknown as { nodes?: unknown[] }).nodes
      check(empty.ok === true && Array.isArray(emptyNodes) && emptyNodes.length === 0, '空画布 get_canvas_state 返回空节点表')

      const textRes = await actions.executeCanvasTool(ctxFor, 'add_text_node', JSON.stringify({ text: '清晨的咖啡馆，阳光洒在吧台', title: '脚本文本' }))
      const textId = Number((textRes as { node_id?: unknown }).node_id)
      check(textRes.ok === true && textId > 0, 'add_text_node 返回新建节点编号')
      const [textRow] = await db.select().from(canvasNodes).where(eq(canvasNodes.id, textId))
      check(textRow?.kind === 'text' && (JSON.parse(textRow.spec ?? '{}') as { text?: string }).text === '清晨的咖啡馆，阳光洒在吧台', '文本节点落库 kind 与正文正确')

      const genRes = await actions.executeCanvasTool(ctxFor, 'add_gen_node', JSON.stringify({ genKind: 'image', prompt: '一只咖啡杯特写', size: '1024x1024', title: '主画面' }))
      const genId = Number((genRes as { node_id?: unknown }).node_id)
      check(genRes.ok === true && genId > 0 && (genRes as { gen_kind?: string }).gen_kind === 'image', 'add_gen_node 返回生成节点编号与类型')
      const [genRow] = await db.select().from(canvasNodes).where(eq(canvasNodes.id, genId))
      const genSpec = JSON.parse(genRow?.spec ?? '{}') as { genKind?: string; prompt?: string; size?: string }
      check(genSpec.genKind === 'image' && genSpec.prompt === '一只咖啡杯特写' && genSpec.size === '1024x1024', '生成节点规格字段按 NodeSpec 落库')

      const badKind = await actions.executeCanvasTool(ctxFor, 'add_gen_node', JSON.stringify({ genKind: 'bogus' }))
      check(badKind.ok === false && badKind.error.code === 'bad_arguments', 'add_gen_node 非法 genKind 被参数校验拒绝')

      const badAsset = await actions.executeCanvasTool(ctxFor, 'add_asset_node', JSON.stringify({ assetId: 999999 }))
      check(badAsset.ok === false && /不存在|不属于/.test(badAsset.error.message), 'add_asset_node 引用不存在资产被拒')
      const [assetRow] = await db.insert(assets).values({ projectId, kind: 'image', name: '素材图.png', mime: 'image/png', createdAt: now, updatedAt: now }).returning()
      const assetRes = await actions.executeCanvasTool(ctxFor, 'add_asset_node', JSON.stringify({ assetId: assetRow!.id }))
      check(assetRes.ok === true && Number((assetRes as { node_id?: unknown }).node_id) > 0, 'add_asset_node 放置本项目资产成功')
      const listRes = await actions.executeCanvasTool(ctxFor, 'list_assets', JSON.stringify({ kind: 'image' }))
      const listed = (listRes as { assets?: Array<{ id: number }> }).assets ?? []
      check(listRes.ok === true && listed.some((a) => a.id === assetRow!.id), 'list_assets 按类型列出本项目资产')

      const edgeRes = await actions.executeCanvasTool(ctxFor, 'connect_nodes', JSON.stringify({ from: textId, to: genId, port: 'prompt' }))
      check(edgeRes.ok === true && Number((edgeRes as { edge_id?: unknown }).edge_id) > 0, 'connect_nodes 按 prompt 端口连成文本→生成')
      const dupEdge = await actions.executeCanvasTool(ctxFor, 'connect_nodes', JSON.stringify({ from: textId, to: genId, port: 'prompt' }))
      check(dupEdge.ok === false && dupEdge.error.code === 'action_failed', '重复连线被画布端口校验拒绝')
      const badPort = await actions.executeCanvasTool(ctxFor, 'connect_nodes', JSON.stringify({ from: textId, to: genId, port: 'bogus' }))
      check(badPort.ok === false && badPort.error.code === 'bad_arguments', '非法 port 被参数校验拒绝')

      const updText = await actions.executeCanvasTool(ctxFor, 'update_node', JSON.stringify({ node_id: textId, text: '新脚本：清晨咖啡馆的长镜头', title: '脚本' }))
      check(updText.ok === true, 'update_node 修改文本节点正文与标题')
      const [textAfter] = await db.select().from(canvasNodes).where(eq(canvasNodes.id, textId))
      check((JSON.parse(textAfter?.spec ?? '{}') as { text?: string }).text === '新脚本：清晨咖啡馆的长镜头' && textAfter?.title === '脚本', '文本节点更新已落库')
      const updGen = await actions.executeCanvasTool(ctxFor, 'update_node', JSON.stringify({ node_id: genId, prompt: '咖啡杯特写，暖色光', duration: 5 }))
      check(updGen.ok === true, 'update_node 修改生成节点 prompt 与参数')
      const [genAfter] = await db.select().from(canvasNodes).where(eq(canvasNodes.id, genId))
      const genSpec2 = JSON.parse(genAfter?.spec ?? '{}') as { prompt?: string; duration?: number; size?: string }
      check(genSpec2.prompt === '咖啡杯特写，暖色光' && genSpec2.duration === 5 && genSpec2.size === '1024x1024', '生成节点部分字段更新保留未改的 size')
      const badTextOnGen = await actions.executeCanvasTool(ctxFor, 'update_node', JSON.stringify({ node_id: genId, text: 'x' }))
      check(badTextOnGen.ok === false && badTextOnGen.error.code === 'bad_arguments', '生成节点传 text 被明确拒绝')
      const missingNode = await actions.executeCanvasTool(ctxFor, 'update_node', JSON.stringify({ node_id: 999999, prompt: 'x' }))
      check(missingNode.ok === false && missingNode.error.code === 'bad_arguments', 'update_node 不存在的节点被拒')

      const arrangeRes = await actions.executeCanvasTool(ctxFor, 'arrange_nodes', JSON.stringify({ mode: 'layered' }))
      check(arrangeRes.ok === true && Number((arrangeRes as { updated?: unknown }).updated) === 3, 'arrange_nodes 整理全画布 3 个节点')

      const notReadyRes = await actions.executeCanvasTool(ctxFor, 'add_gen_node', JSON.stringify({ genKind: 'image' }))
      const notReadyId = Number((notReadyRes as { node_id?: unknown }).node_id)
      check(notReadyRes.ok === true && notReadyId > 0 && ((notReadyRes as { problems?: string[] }).problems ?? []).length > 0, '新建空 prompt 生成节点成功并回执未就绪问题')
      const runSkipped = await actions.executeCanvasTool(ctxFor, 'run_nodes', JSON.stringify({ node_ids: [notReadyId] }))
      const skippedList = (runSkipped as { skipped?: unknown[] }).skipped ?? []
      check(runSkipped.ok === true && (runSkipped as { run_id?: unknown }).run_id === null && skippedList.length === 1, 'run_nodes 未就绪节点进 skipped 且不建 run（零执行）')

      // 只重跑失败节点：给未就绪节点落一条 failed 任务行后，only_failed 只选中它（就绪且从未运行的 genId 不入列），
      // 它因未就绪进 skipped、无就绪目标故不建 run（零计费）
      await db.insert(genTasks).values({
        projectId,
        canvasNodeId: notReadyId,
        kind: 'image',
        params: '{}',
        status: 'failed',
        errorMsg: 'probe 模拟失败',
        createdAt: now,
        updatedAt: now,
      })
      const runOnlyFailed = await actions.executeCanvasTool(ctxFor, 'run_nodes', JSON.stringify({ only_failed: true }))
      const onlyFailedSkipped = (runOnlyFailed as { skipped?: Array<{ nodeId: number; problems: string[] }> }).skipped ?? []
      check(runOnlyFailed.ok === true && (runOnlyFailed as { run_id?: unknown }).run_id === null && onlyFailedSkipped.length === 1 && onlyFailedSkipped[0]?.nodeId === notReadyId && (onlyFailedSkipped[0]?.problems ?? []).some((p) => p.includes('prompt 为空')), 'run_nodes only_failed=true 只选最新任务失败的节点（就绪且从未运行的节点不入队、不建 run）')

      const waitRes = await actions.executeCanvasTool(ctxFor, 'wait_nodes', JSON.stringify({ node_ids: [genId] }))
      const waitNodes = (waitRes as { nodes?: Array<{ status?: string }> }).nodes ?? []
      check(waitRes.ok === true && (waitRes as { settled?: boolean }).settled === true && waitNodes.length === 1 && waitNodes[0]?.status === 'idle', 'wait_nodes 无在途任务时立即 settled 且节点状态为 idle')
      const cancelRes = await actions.executeCanvasTool(ctxFor, 'cancel_tasks', '{}')
      check(cancelRes.ok === true && (cancelRes as { cancelled?: number }).cancelled === 0, 'cancel_tasks 无在途任务返回 0')

      const unknown = await actions.executeCanvasTool(ctxFor, 'no_such_tool', '{}')
      check(unknown.ok === false && unknown.error.code === 'unknown_tool', '未知工具返回 unknown_tool')
      const badJson = await actions.executeCanvasTool(ctxFor, 'get_canvas_state', '{not json')
      check(badJson.ok === false && badJson.error.code === 'bad_arguments', '非法 JSON 参数返回 bad_arguments')

      const delRes = await actions.executeCanvasTool(ctxFor, 'delete_nodes', JSON.stringify({ node_ids: [textId, notReadyId] }))
      check(delRes.ok === true && (delRes as { deleted?: number }).deleted === 2 && (delRes as { edges?: number }).edges === 1, 'delete_nodes 删节点并级联其连线')
      const edgesLeft = await db.select().from(canvasEdges).where(eq(canvasEdges.canvasId, canvas.id))
      check(edgesLeft.length === 0, '级联后画布无残留连线')
    },

    async turn() {
      const script = scriptedChat([
        {
          toolCalls: [toolCall('c1', 'add_text_node', { text: '写一段 10 秒口播脚本', title: '脚本' }), toolCall('c2', 'add_gen_node', { genKind: 'audio', prompt: '大家好，今天聊咖啡', duration: 8, title: '配音' })],
        },
        { content: '已帮你搭好文本节点和配音节点。' },
      ])
      const started = await engine.startCanvasAgentTurn({ canvasId: canvas.id, content: '帮我搭一条口播：文本加配音', requestKey: 'probe_ca_turn_1' }, { chat: script.chat as never, resolveEndpoint: fakeEndpoint })
      turn1Id = started.turnId
      await started.done
      const [row] = await db.select().from(canvasAgentTurns).where(eq(canvasAgentTurns.id, turn1Id))
      check(row?.status === 'completed' && row.summary === '已帮你搭好文本节点和配音节点。', '轮次完成并落 summary')
      check(script.calls.length === 2, '工具调用与终态回复共 2 次模型请求')
      const firstMessages = script.calls[0] ?? []
      check(firstMessages[0]?.role === 'system' && String(firstMessages[0]?.content ?? '').includes('画布创作助手'), '系统消息是画布创作 Agent 人设')
      const events = await db.select().from(canvasAgentEvents).where(eq(canvasAgentEvents.canvasId, canvas.id)).orderBy(canvasAgentEvents.seq)
      const types = events.map((e) => e.type)
      check(types.join(',') === 'user_message,turn_started,tool_started,tool_finished,tool_started,tool_finished,narration,turn_finished', `事件按固定次序落库（实得 ${types.join(',')}）`)
      check(
        events.every((e, i) => e.seq === i + 1),
        '事件序号按画布级从 1 连续递增',
      )
      const toolFinished = events.filter((e) => e.type === 'tool_finished')
      check(toolFinished.length === 2 && toolFinished.every((e) => (JSON.parse(e.payload) as { ok?: boolean }).ok === true), '两次工具调用均记成功回执')
      const nodes = await db.select().from(canvasNodes).where(eq(canvasNodes.canvasId, canvas.id))
      const textNode = nodes.find((n) => n.kind === 'text')
      const audioNode = nodes.find((n) => n.kind === 'gen' && (JSON.parse(n.spec ?? '{}') as { genKind?: string }).genKind === 'audio')
      textNodeId = textNode?.id ?? 0
      audioNodeId = audioNode?.id ?? 0
      check(textNodeId > 0 && audioNodeId > 0, '两枚工具调用真实落库了文本节点与配音节点')
    },

    async 'history-and-busy'() {
      const script = scriptedChat([
        {
          toolCalls: [toolCall('d1', 'connect_nodes', { from: textNodeId, to: audioNodeId, port: 'prompt' }), toolCall('d2', 'update_node', { node_id: audioNodeId, title: '配音轨' })],
        },
        { content: '已把文本接到配音节点并把标题改成配音轨。' },
      ])
      const started = await engine.startCanvasAgentTurn({ canvasId: canvas.id, content: '把文本接到配音节点，标题改成配音轨', requestKey: 'probe_ca_turn_2' }, { chat: script.chat as never, resolveEndpoint: fakeEndpoint })
      await started.done
      const [row] = await db.select().from(canvasAgentTurns).where(eq(canvasAgentTurns.id, started.turnId))
      check(row?.status === 'completed', '第二轮完成')
      const firstCall = script.calls[0] ?? []
      const system = String(firstCall[0]?.content ?? '')
      check(system.includes('当前画布快照') && system.includes('画布创作助手'), '系统消息带当前画布快照与人设')
      check(!system.includes('轻松创作'), '系统消息不引用轻松创作')
      const roles = firstCall.map((m) => String(m.role ?? ''))
      check(roles.join(',') === 'system,user,assistant,user', `历史轮次按 user/assistant 配对带进下一轮（实得 ${roles.join(',')}）`)
      const lastUser = String(firstCall[firstCall.length - 1]?.content ?? '')
      check(lastUser === '把文本接到配音节点，标题改成配音轨', '本轮用户消息位于消息链末尾')
      const edges = await db.select().from(canvasEdges).where(eq(canvasEdges.canvasId, canvas.id))
      check(edges.length === 1 && edges[0]?.from === textNodeId && edges[0]?.to === audioNodeId && edges[0]?.port === 'prompt', '第二轮连线真实落库')
      const [audioRow] = await db.select().from(canvasNodes).where(eq(canvasNodes.id, audioNodeId))
      check(audioRow?.title === '配音轨', '第二轮标题修改真实落库')

      const dup = await engine.startCanvasAgentTurn({ canvasId: canvas.id, content: '把文本接到配音节点，标题改成配音轨', requestKey: 'probe_ca_turn_2' }, { chat: scriptedChat([]).chat as never, resolveEndpoint: fakeEndpoint })
      check(dup.duplicate === true && dup.turnId === started.turnId, '同请求键重发返回同一轮次（幂等）')

      let notActive = ''
      try {
        await engine.cancelCanvasAgentTurn(canvas.id, turn1Id)
      } catch (error) {
        notActive = error instanceof CanvasAgentError ? error.code : String(error)
      }
      check(notActive === 'not_active', '取消已完成轮次返回 not_active')
    },

    async cancel() {
      const hanging = async (_endpoint: unknown, _messages: Record<string, unknown>[], _options: unknown, _onDelta?: (delta: string) => void, signal?: AbortSignal): Promise<never> =>
        await new Promise<never>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
      const started = await engine.startCanvasAgentTurn({ canvasId: canvas.id, content: '取消用例', requestKey: 'probe_ca_cancel' }, { chat: hanging as never, resolveEndpoint: fakeEndpoint })
      let running = false
      for (let i = 0; i < 50; i += 1) {
        const [row] = await db.select().from(canvasAgentTurns).where(eq(canvasAgentTurns.id, started.turnId))
        if (row?.status === 'running') {
          running = true
          break
        }
        await sleep(20)
      }
      check(running, '挂起的模型请求期间轮次进入 running')

      let busyCode = ''
      try {
        await engine.startCanvasAgentTurn({ canvasId: canvas.id, content: '并发一轮', requestKey: 'probe_ca_busy' }, { chat: hanging as never, resolveEndpoint: fakeEndpoint })
      } catch (error) {
        busyCode = error instanceof CanvasAgentError ? error.code : String(error)
      }
      check(busyCode === 'busy', '同一画布并发发起被拒 busy')

      const cancelled = await engine.cancelCanvasAgentTurn(canvas.id, started.turnId)
      check(cancelled.ok === true, '取消进行中的轮次返回 ok')
      await started.done
      const [row] = await db.select().from(canvasAgentTurns).where(eq(canvasAgentTurns.id, started.turnId))
      check(row?.status === 'cancelled' && row.error === '已取消', '取消后轮次终态为 cancelled')
      const events = await db.select().from(canvasAgentEvents).where(eq(canvasAgentEvents.turnId, started.turnId))
      const finished = events.filter((e) => e.type === 'turn_finished')
      check(finished.length === 1 && (JSON.parse(finished[0]!.payload) as { status?: string }).status === 'cancelled', '取消只记一次 turn_finished 事件（无重复）')
    },

    async routes() {
      const { app } = await import('../src/app')
      const withTimeout = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> => Promise.race([p, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))])

      const detailRes = await app.request(`/api/v1/canvases/${canvas.id}/agent`, { method: 'GET' })
      const detailBody = (await detailRes.json()) as { turn?: unknown; turns?: Array<{ events?: unknown[] }>; canvas?: { id?: number } }
      check(detailRes.status === 200 && detailBody.canvas?.id === canvas.id && Array.isArray(detailBody.turns) && detailBody.turns.length >= 2 && Array.isArray(detailBody.turns[0]?.events), 'HTTP 详情返回画布、轮次与事件回放')
      const missingDetail = await app.request('/api/v1/canvases/999999/agent', { method: 'GET' })
      check(missingDetail.status === 404, 'HTTP 详情不存在的画布返回 404')

      const badTurn = await app.request(`/api/v1/canvases/${canvas.id}/agent/turns`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      check(badTurn.status === 422, 'HTTP 发起轮次缺字段被契约拒绝（422）')
      const missingCanvasTurn = await app.request('/api/v1/canvases/999999/agent/turns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: '不存在的画布', requestKey: 'probe_ca_route_missing' }),
      })
      check(missingCanvasTurn.status === 404, 'HTTP 对不存在画布发起轮次返回 404（不落轮次）')

      const cancelMissing = await app.request(`/api/v1/canvases/${canvas.id}/agent/turns/999999/cancel`, { method: 'POST' })
      check(cancelMissing.status === 404, 'HTTP 取消不存在的轮次返回 404')

      const badOnlyFailed = await app.request(`/api/v1/canvases/${canvas.id}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ onlyFailed: 'yes' }),
      })
      check(badOnlyFailed.status === 400, 'HTTP canvases/run 非法 onlyFailed 返回 400')

      const eventsAbort = new AbortController()
      const eventsRes = await withTimeout(Promise.resolve(app.request(`/api/v1/canvases/${canvas.id}/agent/events?after=0`, { method: 'GET', signal: eventsAbort.signal })), 2500, null)
      eventsAbort.abort()
      check(!!eventsRes && eventsRes.status === 200 && (eventsRes.headers.get('content-type') ?? '').includes('text/event-stream'), 'HTTP 事件流端点返回 text/event-stream')

      const detail = await reader.canvasAgentDetail(canvas.id)
      check(Number(detail.maxSeq ?? 0) > 0 && Array.isArray(detail.turns) && (detail.turns as unknown[]).length === 3, '读模型返回全部轮次（两轮完成加一轮已取消）与最大事件序号')
    },

    async recover() {
      const t = Date.now()
      const [stale] = await db
        .insert(canvasAgentTurns)
        .values({
          canvasId: canvas.id,
          requestKey: 'probe_ca_recover',
          userContent: '中断前的一轮',
          status: 'running',
          createdAt: t,
          updatedAt: t,
        })
        .returning()
      const recovered = await engine.recoverCanvasAgentTurns()
      check(recovered >= 1, '启动恢复扫描到遗留的活动态轮次')
      const [row] = await db.select().from(canvasAgentTurns).where(eq(canvasAgentTurns.id, stale!.id))
      check(row?.status === 'failed' && (row.error ?? '').includes('服务重启'), '遗留轮次被标 failed 并说明服务重启中断')
      const events = await db.select().from(canvasAgentEvents).where(eq(canvasAgentEvents.turnId, stale!.id))
      check(
        events.some((e) => e.type === 'turn_finished' && (JSON.parse(e.payload) as { status?: string }).status === 'failed'),
        '恢复写入 turn_finished 事件',
      )
    },
  }

  await runSections({
    log,
    title: '画布创作 Agent',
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
