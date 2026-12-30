/**
 * 对话工作区联网检索（web_search）与条件必填目录探针（离线、零付费：厂商检索响应由假 fetch 提供）。
 *
 * 判据：
 * - catalog：可调度模板目录把模板输入的 visible_when 如实带给模型——match / materials 这对互斥必填
 *   分别标注「仅当 input.data_mode == …」，不再同时读成必填；
 * - tool：真实 executeAgentTool 调 web_search——默认 LLM 实例不支持联网检索时自动换到在册的
 *   可检索实例；请求体带该方言的检索字段；回执带答案与来源 URL；用量按步骤落 usage_records；
 *   同 callId 重放只复放结果、不二次请求；无来源引用明确失败；空 query 在发请求前被拒；
 * - turn：真实工作区轮次（假模型通道）——system 消息带日期锚点、先查证再作答指引与带「仅当」的
 *   模板目录，模型工具清单含 web_search；工具回执落进 loop_state；步骤行标题为中文人话。
 *
 * 手动执行：cd apps/server && npx tsx scripts/probe-workspace-search.ts
 */
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('workspace-search', { bridge: ['templates', 'prompts'] })

const TURN_CONTENT = '生成一条今天45秒的足球比赛预测口播'
const QUERY = '2026-12-30 足球 今日赛程 对阵'

const ZHIPU_RESPONSE = {
  choices: [{ message: { content: '今日意甲：佛罗伦萨 vs 卡利亚里（北京时间 22:00）。' }, finish_reason: 'stop' }],
  web_search: [{ link: 'https://example.com/schedule', title: '赛程站', content: '今日对阵清单' }],
  usage: { prompt_tokens: 120, completion_tokens: 45, total_tokens: 165 },
}

const NO_CITATION_RESPONSE = {
  choices: [{ message: { content: '我猜今天有一场比赛。' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
}

interface FetchCall {
  url: string
  body: Record<string, unknown>
}
interface FetchCtl {
  calls: FetchCall[]
  setResponse: (r: unknown) => void
}

async function withSearchFetch<T>(fn: (ctl: FetchCtl) => Promise<T>): Promise<T> {
  const calls: FetchCall[] = []
  let response: unknown = ZHIPU_RESPONSE
  const orig = globalThis.fetch
  globalThis.fetch = (async (input: unknown, init?: { body?: string }) => {
    const url = typeof input === 'string' ? input : String(input)
    calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> })
    return new Response(JSON.stringify(response), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  try {
    return await fn({
      calls,
      setResponse: (r: unknown) => {
        response = r
      },
    })
  } finally {
    globalThis.fetch = orig
  }
}

/** 已启用的 LLM 实例：默认实例是本地 Ollama（矩阵判不支持联网检索），检索专用是智谱 */
async function seedSearchInstances(): Promise<void> {
  const { db, initDb } = await import('../src/db')
  await initDb()
  const { apiConfigs } = await import('../src/db/schema')
  const { writeSecret } = await import('../src/services/secrets')
  writeSecret('probe-llm-key', 'probe-key')
  const T0 = 1_800_000_000_000
  await db.insert(apiConfigs).values([
    {
      providerKey: 'ollama_llm',
      name: '默认本地',
      serviceType: 'llm',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen2.5',
      apiKeyRef: 'probe-llm-key',
      extra: '{}',
      pricing: '{}',
      priority: 0,
      isDefault: 1,
      isActive: 1,
      createdAt: T0,
      updatedAt: T0,
    },
    {
      providerKey: 'zhipu',
      name: '检索专用',
      serviceType: 'llm',
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      model: 'glm-4.6',
      apiKeyRef: 'probe-llm-key',
      extra: '{}',
      pricing: '{}',
      priority: 0,
      isDefault: 0,
      isActive: 1,
      createdAt: T0,
      updatedAt: T0,
    },
  ])
}

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-workspace-search')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const sections = ['catalog', 'tool', 'turn']
  const runners: Record<string, () => Promise<void>> = {
    async catalog() {
      const { buildTemplateCatalog, renderCatalogForPrompt } = await import('../src/services/creation-chat/agent/template-catalog')
      const { loadTemplate } = await import('../src/pipeline/loader')
      const catalog = buildTemplateCatalog()
      const entry = catalog.find((t) => t.key === 'match-day-brief')
      check(!!entry, '可调度模板目录含赛事口播模板 match-day-brief')
      const tplMatch = loadTemplate('match-day-brief').inputs.find((i) => i.key === 'match')
      const tplMaterials = loadTemplate('match-day-brief').inputs.find((i) => i.key === 'materials')
      const matchInput = entry?.inputs.find((i) => i.key === 'match')
      const materialsInput = entry?.inputs.find((i) => i.key === 'materials')
      check(!!tplMatch?.visible_when && matchInput?.visibleWhen === tplMatch.visible_when, `目录的 match 条件显隐与模板声明逐字一致（${matchInput?.visibleWhen ?? '缺'}）`)
      check(!!tplMaterials?.visible_when && materialsInput?.visibleWhen === tplMaterials.visible_when, `目录的 materials 条件显隐与模板声明逐字一致（${materialsInput?.visibleWhen ?? '缺'}）`)
      const rendered = renderCatalogForPrompt(catalog)
      const lines = rendered.split('\n')
      const startIdx = lines.findIndex((l) => l.startsWith('- match-day-brief v'))
      let block = ''
      if (startIdx >= 0) {
        const parts: string[] = []
        for (let i = startIdx; i < lines.length; i += 1) {
          if (i > startIdx && /^- /.test(lines[i]!)) break
          parts.push(lines[i]!)
        }
        block = parts.join('\n')
      }
      check(block.includes('match(text,必填，仅当 input.data_mode == auto)'), '渲染目录把 match 的条件必填带到提示词里')
      check(block.includes('materials(files,必填，仅当 input.data_mode == manual)'), '渲染目录把 materials 的条件必填带到提示词里')
      check(block.includes('publish_date(date,必填)') && !block.includes('publish_date(date,必填，仅当'), '无条件必填（publish_date）不误挂「仅当」')
      const other = catalog.find((t) => t.key !== 'match-day-brief' && t.inputs.every((i) => !i.visibleWhen))
      if (other) {
        const plain = renderCatalogForPrompt([other])
        check(plain.includes('输入: ') && !plain.includes('仅当 '), `无条件输入的模板（${other.key}）不出现「仅当」字样`)
      }
    },

    async tool() {
      await seedSearchInstances()
      const { db } = await import('../src/db')
      const { pipelineRuns, pipelineSteps, projects, usageRecords } = await import('../src/db/schema')
      const { executeAgentTool, agentLoopSpec } = await import('../src/services/creation-chat/agent-tools')
      const { eq, and } = await import('drizzle-orm')
      const T0 = 1_800_000_000_100
      const [proj] = await db.insert(projects).values({ name: 'probe-workspace-search', genre: 'other', templateKey: 'x', settings: '{}', tags: '[]', createdAt: T0, updatedAt: T0 }).returning()
      const [run] = await db.insert(pipelineRuns).values({ chainKind: 'route', projectId: proj!.id, templateKey: 'x', status: 'running', input: '{}', createdAt: T0, updatedAt: T0 }).returning()

      type ToolOut = { ok?: boolean; [k: string]: unknown }
      const callTool = (callId: string, args: Record<string, unknown>): Promise<ToolOut> => executeAgentTool({ run: run!, template: agentLoopSpec, toolCallId: callId }, 'web_search', JSON.stringify(args)) as unknown as Promise<ToolOut>

      await withSearchFetch(async (ctl) => {
        const first = await callTool('ws-happy', { query: QUERY })
        check(first.ok === true, 'web_search 首次调用成功返回')
        check(String(first.answer ?? '').includes('佛罗伦萨 vs 卡利亚里'), '回执带检索答案正文')
        const citations = Array.isArray(first.citations) ? (first.citations as Array<{ url?: string; title?: string }>) : []
        check(citations.length === 1 && citations[0]?.url === 'https://example.com/schedule' && citations[0]?.title === '赛程站', '回执带来源引用（URL 与标题）')
        check(first.provider === 'zhipu' && first.model === 'glm-4.6' && first.vendor === 'zhipu', `默认实例不支持检索时自动换到可检索实例（${String(first.provider)}/${String(first.model)}/${String(first.vendor)}）`)
        check(ctl.calls.length === 1, `恰好发出一次检索请求（实得 ${ctl.calls.length}）`)
        const call = ctl.calls[0] ?? { url: '', body: {} }
        check(call.url.startsWith('https://open.bigmodel.cn/api/paas/v4/'), `请求发往可检索实例端点（${call.url}）`)
        check(call.body['model'] === 'glm-4.6', `检索模型取自该实例配置（${String(call.body['model'])}）`)
        const tools = call.body['tools'] as Array<{ type?: string }> | undefined
        check(Array.isArray(tools) && tools[0]?.type === 'web_search', '请求体带智谱方言的 web_search 工具字段')
        const messages = call.body['messages'] as Array<{ role?: string; content?: string }> | undefined
        const userMsg = String(messages?.find((m) => m.role === 'user')?.content ?? '')
        const { todayStamp } = await import('../src/services/date-stamp')
        check(userMsg.includes(`【当前日期】今天是 ${todayStamp()}`), '检索提示词带上当前日期锚点（相对日期可换算）')
        check(userMsg.includes(QUERY), '检索提示词带上 query 原文')

        const rows = await db
          .select()
          .from(pipelineSteps)
          .where(and(eq(pipelineSteps.runId, run!.id), eq(pipelineSteps.stepKey, 'web_search:ws-happy')))
        const step = rows[0]
        check(step?.actionKey === 'web_search' && step?.status === 'succeeded' && step?.title === '联网搜索', '工具步骤落库（actionKey=web_search，状态成功，标题为中文人话）')
        const usageRows = step ? await db.select().from(usageRecords).where(eq(usageRecords.stepId, step.id)) : []
        check(usageRows.length === 2 && usageRows.every((r) => r.provider === 'zhipu' && r.model === 'glm-4.6' && r.kind === 'llm') && usageRows.some((r) => r.unit === 'tokens_in' && r.quantity === 120) && usageRows.some((r) => r.unit === 'tokens_out' && r.quantity === 45), `用量按步骤记入 usage_records（tokens_in/out 与响应一致，实得 ${usageRows.length} 行）`)

        const replay = await callTool('ws-happy', { query: QUERY })
        check(replay.ok === true && replay.idempotent_replay === true && Array.isArray(replay.citations) && ctl.calls.length === 1, '同 callId 重放只复放回执（零二次请求、不二次计费）')

        ctl.setResponse(NO_CITATION_RESPONSE)
        const noCite = await callTool('ws-nocite', { query: '不存在的查询' })
        const noCiteErr = (noCite.error ?? {}) as { message?: string }
        const noCiteMsg = String(noCiteErr.message ?? '')
        check(noCite.ok === false, '无来源引用时工具失败而不是把无出处内容当检索结果')
        check(noCite.ok === false && /来源/.test(noCiteMsg) && ctl.calls.length === 2, `无来源失败文案点明来源（${noCiteMsg.slice(0, 60)}…）`)

        const before = ctl.calls.length
        const empty = await callTool('ws-empty', { query: '   ' })
        const emptyErr = (empty.error ?? {}) as { code?: string }
        check(empty.ok === false && emptyErr.code === 'bad_arguments' && ctl.calls.length === before, '空 query 在发请求前被拒（零计费）')

        const caps = (await executeAgentTool({ run: run!, template: agentLoopSpec, toolCallId: 'ws-caps' }, 'list_capabilities', '{}')) as unknown as {
          items?: Array<{ provider?: string; web_search?: { available?: boolean } }>
        }
        const items = Array.isArray(caps.items) ? caps.items : []
        const ollamaCap = items.find((i) => i.provider === 'ollama_llm')?.web_search
        const zhipuCap = items.find((i) => i.provider === 'zhipu')?.web_search
        check(ollamaCap?.available === false && zhipuCap?.available === true, 'list_capabilities 逐实例声明联网检索可用性（本地 Ollama 否 / 智谱 是）')
      })
    },

    async turn() {
      const { initDb } = await import('../src/db')
      await initDb()
      const { bootstrapActions } = await import('../src/bootstrap-actions')
      bootstrapActions()
      const { db } = await import('../src/db')
      const { creationTurns, pipelineSteps } = await import('../src/db/schema')
      const { eq } = await import('drizzle-orm')
      const engine = await import('../src/services/creation-workspace/turn-engine')
      const { todayStamp } = await import('../src/services/date-stamp')

      type ScriptStep = { content?: string; toolCalls?: Array<{ id: string; name: string; arguments: string }> }
      const steps: ScriptStep[] = [{ toolCalls: [{ id: 'ws-turn-call', name: 'web_search', arguments: JSON.stringify({ query: QUERY }) }] }, { content: '今天有佛罗伦萨对卡利亚里，我按这场开始准备。' }]
      const calls: Array<{ messages: Record<string, unknown>[]; tools: string[] }> = []
      let index = 0
      const chat = async (_endpoint: unknown, messages: Record<string, unknown>[], options?: { tools?: Array<{ function?: { name?: string } }> }): Promise<any> => {
        calls.push({
          messages: JSON.parse(JSON.stringify(messages)) as Record<string, unknown>[],
          tools: (options?.tools ?? []).map((t) => String(t?.function?.name ?? '')),
        })
        const step = steps[index] ?? { content: '好的。' }
        index += 1
        const toolCalls = (step.toolCalls ?? []).map((tc) => ({ ...tc }))
        return {
          content: step.content ?? '',
          toolCalls,
          usage: { promptTokens: 12, completionTokens: 6, totalTokens: 18 },
          finishReason: toolCalls.length ? 'tool_calls' : 'stop',
        }
      }
      const fakeEndpoint = async () => ({
        baseUrl: 'http://127.0.0.1:1',
        apiKey: 'probe-key',
        model: 'probe-model',
        providerKey: 'probe',
        vision: false,
      })

      await withSearchFetch(async (ctl) => {
        const prepared = await engine.prepareWorkspace({ content: TURN_CONTENT, requestKey: 'probe_wss_prepare' })
        const started = await engine.startTurn({ sessionId: prepared.sessionId, content: TURN_CONTENT, requestKey: 'probe_wss_turn' }, { chat: chat as never, resolveEndpoint: fakeEndpoint as never })
        await started.done

        check(calls.length === 2, `一轮里收口为两次模型请求（实得 ${calls.length}）`)
        check((calls[0]?.tools ?? []).includes('web_search'), '模型工具清单含 web_search')
        const systemText = String((calls[0]?.messages[0] as { content?: unknown } | undefined)?.content ?? '')
        check(systemText.includes('web_search') && systemText.includes('查证'), 'system 消息带「先 web_search 查证再作答／填模板；没点名具体对象时自己查清楚」指引')
        check(systemText.includes(`【当前日期】今天是 ${todayStamp()}`), 'system 消息带当前日期锚点')
        check(systemText.includes('match(text,必填，仅当 input.data_mode == auto)') && systemText.includes('materials(files,必填，仅当 input.data_mode == manual)'), 'system 消息的模板目录带条件必填声明')

        const secondMessages = calls[1]?.messages ?? []
        const toolMsg = secondMessages.find((m) => m.role === 'tool' && String(m.tool_call_id ?? '') === 'ws-turn-call')
        const parsed = JSON.parse(String((toolMsg as { content?: unknown } | undefined)?.content ?? '{}')) as {
          ok?: boolean
          citations?: Array<{ url?: string }>
        }
        check(parsed.ok === true && parsed.citations?.[0]?.url === 'https://example.com/schedule', '检索回执（含来源 URL）进入下一轮模型请求的消息链')
        check(ctl.calls.length === 1, `轮次内检索通道恰好请求一次（实得 ${ctl.calls.length}）`)

        const [turn] = await db.select().from(creationTurns).where(eq(creationTurns.id, started.turnId))
        check(turn?.status === 'completed', '带联网检索的一轮正常收口为 completed')
        const stepRows = await db.select().from(pipelineSteps).where(eq(pipelineSteps.stepKey, 'web_search:ws-turn-call'))
        const row = stepRows.find((r) => r.runId === turn?.runId)
        check(row?.actionKey === 'web_search' && row?.title === '联网搜索' && row?.status === 'succeeded', '轮次内检索步骤落库（回合 run 内，标题为中文人话）')
      })
    },
  }

  await runSections({
    log,
    title: '对话工作区联网检索',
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
