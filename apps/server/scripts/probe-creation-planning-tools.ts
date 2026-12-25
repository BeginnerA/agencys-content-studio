/**
 * 轻松创作规划层直接执行交付探针（离线，零付费）：
 * 走真实 HTTP 入口（/api/v1/creation-sessions + /:id/messages）与严格离线 fetch 桩，覆盖：
 * 1) agent 会话下发全部工具，执行类工具真跑，模型以 delivery 收尾后跳过确认直接落账（会话 started、项目 active、成片投影可读）；
 * 2) 执行类工具真实产出资产与 run 归属，不再出现规划期固定拒绝；
 * 3) 预算阻断与步数上限等非交付终止回落 draft + 可见原因 + 失败说明，不静默成功；
 * 4) 无工具调用的 AgentReply（plan/clarify/route）保持兼容回退，且不留下孤儿 run；已产生工具调用后不退回方案确认；
 * 5) legacy 会话（agentMode != 1）请求体不带工具且不注入直接执行指令，行为保持旧版；
 * 6) 交付防伪拒绝引用本轮工具未返回的资产，并回灌失败原因继续有界循环。
 *
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, REPO_ROOT } from './probe-lib'

const { cleanup } = isolatedEnv('creation-planning-tools', {
  bridge: ['templates', 'prompts'],
})

const OFFLINE = 'http://localhost:0/offline'
process.env.PROBE_PLANNING_TOOLS_KEY = 'probe-offline-secret-key-planning-tools'
const bgmDir = join(process.env.CSTUDIO_WORKSPACE!, 'bgm-library')
mkdirSync(bgmDir, { recursive: true })
writeFileSync(join(bgmDir, 'probe-candidate.mp3'), Buffer.from('ID3 probe bgm placeholder'))
process.env.MONTAGE_BGM_DIR = bgmDir

let passed = 0
let failed = 0
function check(cond: boolean, msg: string): void {
  if (cond) {
    passed += 1
    console.log(`PASS  ${msg}`)
  } else {
    failed += 1
    console.log(`FAIL  ${msg}`)
  }
}

const SRC = join(REPO_ROOT, 'apps', 'server', 'src')
const readSrc = (rel: string): string => readFileSync(join(SRC, rel), 'utf8')

const OUTER_PROMPT = '写一句口播稿'
const OUTER_TEXT = '这是直接执行模式生成的口播稿。'
const VOICE_TEXT = '这是直接执行模式生成的口播。'

const GOOD_PLAN = {
  title: '规划工具探针短片',
  summary: '两段说明兼容回退',
  genre: 'science',
  duration: 30,
  aspectRatio: '9:16',
  language: 'zh-CN',
  mode: 'slideshow',
  style: '轻松科普',
  script: '第一段。\n第二段。',
  lines: [
    { id: 'l1', text: '第一段' },
    { id: 'l2', text: '第二段' },
  ],
  shots: [
    { id: 's1', duration: 15, image_prompt: '特写一', motion_prompt: '缓推', lines: ['l1'] },
    { id: 's2', duration: 15, image_prompt: '特写二', motion_prompt: '缓推', lines: ['l2'] },
  ],
}

type StubToolCall = { id?: string; name: string; arguments?: unknown }
type StubUsage = { prompt_tokens: number; completion_tokens: number; total_tokens: number }
type StubReply = {
  content?: string | null
  tool_calls?: StubToolCall[]
  usage?: StubUsage | null
  finish_reason?: string
}
type ChatMessage = {
  role: string
  content?: unknown
  tool_calls?: Array<{ id: string; function: { name: string } }>
  tool_call_id?: string
}
type ScriptEntry = StubReply | ((messages: ChatMessage[]) => StubReply)

interface RecordedRequest {
  url: string
  body: Record<string, any>
}

let script: ScriptEntry[] = []
let requests: RecordedRequest[] = []
let innerText = OUTER_TEXT
let innerChatCalls = 0
let imageCalls = 0
let speechCalls = 0
let mp3Bytes: Buffer = Buffer.alloc(0)
let pngB64 = ''
let counter = 0
const nextKey = (prefix: string): string => `${prefix}${Date.now()}${counter++}`

const toolResults = (messages: ChatMessage[]): Array<{ name: string; result: Record<string, any> }> => {
  const names = new Map<string, string>()
  for (const m of messages) {
    for (const tc of m.tool_calls ?? []) names.set(tc.id, tc.function.name)
  }
  const out: Array<{ name: string; result: Record<string, any> }> = []
  for (const m of messages) {
    if (m.role !== 'tool') continue
    const id = m.tool_call_id ?? ''
    try {
      out.push({ name: names.get(id) ?? '', result: JSON.parse(String(m.content ?? '{}')) as Record<string, any> })
    } catch {
      out.push({ name: names.get(id) ?? '', result: { parse_error: true } })
    }
  }
  return out
}
const lastResult = (messages: ChatMessage[], name: string): Record<string, any> | undefined =>
  toolResults(messages)
    .filter((r) => r.name === name)
    .pop()?.result
const assetIdsOf = (result: Record<string, any> | undefined): number[] => ((result?.asset_ids ?? []) as unknown[]).map(Number).filter((n) => Number.isInteger(n) && n > 0)

function makeReply(reply: StubReply): Response {
  const toolCalls = (reply.tool_calls ?? []).map((tc, idx) => ({
    id: tc.id ?? `call_${idx + 1}`,
    type: 'function',
    function: {
      name: tc.name,
      arguments: typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments ?? {}),
    },
  }))
  const message: Record<string, unknown> = { role: 'assistant', content: reply.content ?? null }
  if (toolCalls.length) message.tool_calls = toolCalls
  const payload: Record<string, unknown> = {
    choices: [{ message, finish_reason: reply.finish_reason ?? (toolCalls.length ? 'tool_calls' : 'stop') }],
  }
  if (reply.usage !== null) payload.usage = reply.usage ?? { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 }
  return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })
}

async function main(): Promise<void> {
  const { initDb } = await import('../src/db')
  await initDb()
  const { bootstrapActions } = await import('../src/bootstrap-actions')
  bootstrapActions()
  const { app } = await import('../src/app')
  const { db } = await import('../src/db')
  const { apiConfigs, assets, creationSessions, pipelineRuns, projects, usageRecords } = await import('../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const { AGENT_TOOL_SCHEMAS, AGENT_TOOL_NAMES } = await import('../src/services/creation-chat/agent-tool-schemas')
  const { saveBudget } = await import('../src/services/budget')
  const { attachPlanningTurnUsageToRun, PLANNING_TURN_META_KEY, recordUsage, usageSummary } = await import('../src/services/usage')
  const { resolveFfmpeg } = await import('../src/services/ffmpeg')
  const { registerAsset, relPathOf, absPathOf, writeTextAsset } = await import('../src/services/storage')

  const ffmpeg = resolveFfmpeg()
  if (!ffmpeg) throw new Error('探针需要可用的 ffmpeg 以生成离线音视频夹具')
  const fixtureDir = join(process.env.CSTUDIO_WORKSPACE!, 'probe-fixtures')
  mkdirSync(fixtureDir, { recursive: true })
  const mp3Path = join(fixtureDir, 'fixture.mp3')
  const mp3Gen = spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'libmp3lame', '-b:a', '64k', mp3Path], { timeout: 120_000, windowsHide: true })
  if (mp3Gen.status !== 0) throw new Error(`探针生成 mp3 夹具失败：${(mp3Gen.stderr ?? '').slice(-200)}`)
  mp3Bytes = readFileSync(mp3Path)
  const pngPath = join(fixtureDir, 'fixture.png')
  const pngGen = spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=320x240', '-frames:v', '1', '-update', '1', pngPath], { timeout: 120_000, windowsHide: true })
  if (pngGen.status !== 0) throw new Error(`探针生成 png 夹具失败：${(pngGen.stderr ?? '').slice(-200)}`)
  pngB64 = readFileSync(pngPath).toString('base64')

  const origFetch = globalThis.fetch
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : String((input as { url?: string })?.url ?? input)
    if (!rawUrl.startsWith(OFFLINE)) throw new Error(`探针禁止外部网络：${rawUrl}`)
    const rawBody = typeof init?.body === 'string' ? init.body : String(init?.body ?? '')
    let body: Record<string, any> = {}
    try {
      body = JSON.parse(rawBody) as Record<string, any>
    } catch {
      body = {}
    }
    requests.push({ url: rawUrl, body })
    const takeReply = (messages: ChatMessage[]): StubReply => {
      const entry = script[0]
      if (!entry) throw new Error('离线桩没有更多脚本回复')
      if (!(typeof entry === 'function' && script.length === 1)) script.shift()
      return typeof entry === 'function' ? entry(messages) : entry
    }
    if (rawUrl.endsWith('/chat/completions')) {
      if (Array.isArray(body.tools)) {
        return makeReply(takeReply((body.messages ?? []) as ChatMessage[]))
      }
      const serialized = JSON.stringify(body.messages ?? [])
      if (serialized.includes(OUTER_PROMPT)) {
        innerChatCalls += 1
        return Response.json({
          choices: [{ message: { content: innerText }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
        })
      }
      return makeReply(takeReply((body.messages ?? []) as ChatMessage[]))
    }
    if (rawUrl.endsWith('/images/generations')) {
      imageCalls += 1
      return Response.json({ data: [{ b64_json: pngB64 }] })
    }
    if (rawUrl.endsWith('/audio/speech')) {
      speechCalls += 1
      return new Response(mp3Bytes, { status: 200, headers: { 'content-type': 'audio/mpeg' } })
    }
    throw new Error(`未预期离线端点：${rawUrl}`)
  }) as typeof fetch

  try {
    const staticFace = (): void => {
      console.log('== 静态面：共享循环核心、单一工具面与跳过确认落账 ==')
      const channel = readSrc(join('services', 'creation-chat', 'agent-tool-channel.ts'))
      const loop = readSrc(join('services', 'creation-chat', 'agent-loop.ts'))
      const planningSrc = readSrc(join('services', 'creation-chat', 'planning.ts'))
      const schemas = readSrc(join('services', 'creation-chat', 'agent-tool-schemas.ts'))
      const tools = readSrc(join('services', 'creation-chat', 'agent-tools.ts'))
      const delivery = readSrc(join('services', 'creation-chat', 'planning-agent-delivery.ts'))
      const usageSrc = readSrc(join('services', 'usage.ts'))
      check(usageSrc.includes('export const PLANNING_TURN_META_KEY') && usageSrc.includes('export async function attachPlanningTurnUsageToRun'), '用量服务单点导出回合标记常量与按回合回填 run 的入口')
      // 通道两档入口（整段 / SSE 流式）各自持一处出站 fetch，计数钉死为 2：新增第三处即意味着
      // 有人绕开共享通道自建请求，必须先在此登记理由，否则请求头、超时与错误塌码规则会各写一套。
      const channelOutlets = channel.match(/fetch\(/g)?.length ?? 0
      check(channel.includes('export async function chatWithTools') && channel.includes('export async function chatWithToolsStream') && channelOutlets === 2, `共享工具通道单点实现，出站 fetch 只住在两档入口里（实得 ${channelOutlets} 处）`)
      check(channel.includes('options.tools !== undefined') && channel.includes('options.toolChoice !== undefined') && !channel.includes('AGENT_TOOL_SCHEMAS'), '工具面只按调用方显式声明下发，通道不再内置第二份工具清单')
      check(loop.includes('export async function runAgentToolLoop') && loop.includes('export async function createAgentLoopRun') && loop.includes('const core = await runAgentToolLoop({'), '自主循环入口复用共享循环核心')
      check(loop.includes("from './agent-tool-channel'") && !loop.includes('fetch('), 'agent-loop 经共享通道发模型请求，不另发 fetch')
      check(planningSrc.includes("from './agent-loop'") && planningSrc.includes('runAgentToolLoop<'), '规划轮与自主循环共用同一套循环核心')
      check(planningSrc.includes('tools: AGENT_TOOL_SCHEMAS') && planningSrc.includes("toolChoice: 'auto'") && !planningSrc.includes('PLANNING_TOOL_SCHEMAS'), '规划轮显式下发全量 AGENT_TOOL_SCHEMAS，旧规划白名单已移除')
      check(!planningSrc.includes('not_available_in_planning') && !tools.includes('not_available_in_planning') && !tools.includes('isPlanningContext'), '不再保留规划期执行类工具拒绝分支')
      check(planningSrc.includes("from './planning-agent-delivery'") && planningSrc.includes('persistAgentDelivery(') && planningSrc.includes('persistAgentLoopFailure('), '规划轮交付与失败经独立落账模块处理')
      check(delivery.includes("status: 'started'") && delivery.includes("status: 'active'") && delivery.includes("kind: 'run'") && !delivery.includes('confirmRoute(') && !delivery.includes('confirmEasy('), '交付落账直接置 started/active 并写入 kind:run 消息，不调用确认端点')
      check(!planningSrc.includes('fetch(') && !planningSrc.includes('chatWithTools('), '规划轮经共享循环核心发模型请求，不保留第二套通道调用')
      check(planningSrc.includes('attachPlanningTurnUsageToRun(') && planningSrc.includes('PLANNING_TURN_META_KEY') && !planningSrc.includes("'planningTurn'"), '规划轮经导出的回合标记常量与回填入口挂 run，未散落字面量')
      const draftUsageLine = planningSrc.split('\n').find((line) => line.includes("purpose: 'storyboard_draft'")) ?? ''
      check(draftUsageLine.includes('PLANNING_TURN_META_KEY'), '反推分镜初稿的用量行同样携带本回合 planningTurn 标记')
      check(usageSrc.includes('isNull(usageRecords.runId)') && usageSrc.includes('json_extract(${usageRecords.meta}'), '回填只作用于 run_id 为空的同回合用量行并按键绑定匹配 meta')
      check(!schemas.includes('PLANNING_TOOL_') && schemas.includes('AGENT_TOOL_SCHEMAS') && AGENT_TOOL_SCHEMAS.length === 11, '工具声明单点只保留 11 枚 AGENT_TOOL_SCHEMAS')
    }

    staticFace()

    const now = Date.now()
    const insertConfig = async (v: { name: string; providerKey: string; serviceType: string; model: string; extra?: Record<string, unknown>; pricing?: string }): Promise<void> => {
      await db.insert(apiConfigs).values({
        name: v.name,
        providerKey: v.providerKey,
        serviceType: v.serviceType,
        apiKeyRef: 'env:PROBE_PLANNING_TOOLS_KEY',
        baseUrl: OFFLINE,
        model: v.model,
        extra: JSON.stringify(v.extra ?? {}),
        pricing: v.pricing ?? '{}',
        isActive: 1,
        isDefault: 1,
        priority: 0,
        createdAt: now,
        updatedAt: now,
      } as never)
    }
    await insertConfig({ name: 'llm', providerKey: 'deepseek_llm', serviceType: 'llm', model: 'probe-llm', pricing: '{"tokens_in":2,"tokens_out":8}' })
    await insertConfig({ name: 'audio', providerKey: 'openai_audio', serviceType: 'audio', model: 'probe-tts', extra: { voice: 'alloy' }, pricing: '{"char":0.1}' })
    await insertConfig({ name: 'image', providerKey: 'openai_image', serviceType: 'image', model: 'probe-img', pricing: '{"image":0.1}' })

    const post = async (path: string, body: unknown): Promise<{ status: number; json: any }> => {
      const res = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      let json: any = null
      try {
        json = await res.json()
      } catch {
        json = null
      }
      return { status: res.status, json }
    }
    // 旧版会话创建/消息 HTTP 写入口已退场；规划轮行为回归按同一服务实现直调。
    const { createSession, sendCreationMessage } = await import('../src/services/creation-chat/planning')
    const createDraftSession = async (content = '做一个 30 秒科普短片。'): Promise<{ sid: number; pid: number }> => {
      const detail = await createSession({ content, requestKey: nextKey('pt-create'), deferPlanning: true })
      const sid = Number(detail.session?.id)
      const pid = Number(detail.session?.projectId)
      if (!Number.isInteger(sid) || !Number.isInteger(pid)) throw new Error(`会话创建失败：${JSON.stringify(detail?.session)}`)
      return { sid, pid }
    }
    const send = async (sid: number, content: string): Promise<{ status: number; json: any; requestKey: string }> => {
      const requestKey = nextKey('pt-msg')
      const detail = await sendCreationMessage(sid, { content, requestKey })
      return { status: 200, json: detail, requestKey }
    }
    const outerRequests = (): RecordedRequest[] => requests.filter((r) => Array.isArray(r.body.tools))
    const seedSourceAudio = async (projectId: number, name = 'source-track.mp3'): Promise<number> => {
      const rel = relPathOf(projectId, 'audio', name)
      mkdirSync(join(absPathOf(rel), '..'), { recursive: true })
      writeFileSync(absPathOf(rel), mp3Bytes)
      const asset = await registerAsset(projectId, {
        name,
        kind: 'audio',
        purpose: 'source',
        relPath: rel,
        ext: 'mp3',
        mime: 'audio/mpeg',
        fileSize: mp3Bytes.byteLength,
        duration: 1,
        tags: [],
        params: {},
      })
      return asset.id
    }
    const assertAgentRequest = (body: Record<string, any>, label: string): void => {
      const tools = Array.isArray(body.tools) ? body.tools : []
      const names = tools.map((t: any) => t?.function?.name)
      check(tools.length === AGENT_TOOL_NAMES.length && names.join(',') === AGENT_TOOL_NAMES.join(','), `${label}：请求体下发全部 ${AGENT_TOOL_NAMES.length} 枚工具声明`)
      check(body.tool_choice === 'auto', `${label}：tool_choice=auto`)
      check(body.max_tokens === 64000 && body.temperature === 0.5, `${label}：保留既有 max_tokens=64000 / temperature=0.5`)
      const sys: string[] = ((body.messages ?? []) as Array<{ role?: string; content?: unknown }>).filter((m) => m.role === 'system').map((m) => String(m.content ?? ''))
      check(
        sys.some((c) => c.includes('【直接执行模式】')),
        `${label}：注入直接执行模式系统指令`,
      )
      check(sys.length >= 5 && sys.every((c) => c.length > 0), `${label}：保留既有系统提示消息（${sys.length} 条）`)
    }
    const budgetReset = async (): Promise<void> => {
      await saveBudget({})
    }
    await budgetReset()

    // ---------- 1. agent 直接执行交付：全工具面 + 执行链 + 跳过确认 ----------
    console.log('== 1. agent 规划轮直接执行交付（跳过确认） ==')
    {
      const { sid, pid } = await createDraftSession()
      const sourceId = await seedSourceAudio(pid)
      requests = []
      innerChatCalls = 0
      imageCalls = 0
      speechCalls = 0
      script = [
        (messages) => {
          const done = messages.filter((m) => m.role === 'tool').length
          if (done === 0) return { tool_calls: [{ id: 'c_list', name: 'list_project_assets', arguments: {} }] }
          if (done === 1) return { tool_calls: [{ id: 'c_text', name: 'generate_text', arguments: { prompt: OUTER_PROMPT, output_format: 'markdown', idempotency_key: 'probe15-text' } }] }
          if (done === 2) {
            const textId = assetIdsOf(lastResult(messages, 'generate_text'))[0]
            return { tool_calls: [{ id: 'c_read', name: 'read_text_asset', arguments: { asset_id: textId } }] }
          }
          if (done === 3) return { tool_calls: [{ id: 'c_audio', name: 'generate_audio', arguments: { lines: [{ id: 'l1', text: VOICE_TEXT }], idempotency_key: 'probe15-audio' } }] }
          if (done === 4) return { tool_calls: [{ id: 'c_image', name: 'generate_image', arguments: { shots: [{ id: 's1', image_prompt: '窗边的一只猫' }], idempotency_key: 'probe15-image' } }] }
          if (done === 5) return { tool_calls: [{ id: 'c_bgm', name: 'bind_bgm', arguments: { source_asset_id: sourceId, idempotency_key: 'probe15-bgm' } }] }
          if (done === 6) {
            const voiceId = assetIdsOf(lastResult(messages, 'generate_audio'))[0]
            const imageId = assetIdsOf(lastResult(messages, 'generate_image'))[0]
            return { tool_calls: [{ id: 'c_compose', name: 'compose', arguments: { images: [imageId], voices: [voiceId], resolution: '640x480', duration_per_shot: 2, idempotency_key: 'probe15-compose' } }] }
          }
          if (done === 7) return { tool_calls: [{ id: 'c_cost', name: 'cost_snapshot', arguments: {} }] }
          if (done === 8) {
            const videoId = assetIdsOf(lastResult(messages, 'compose'))[0]
            return { content: JSON.stringify({ delivery: { asset_ids: [videoId], summary: '已完成口播、配音与合成' } }) }
          }
          throw new Error(`直接执行脚本超出预期工具步数：${done}`)
        },
      ]
      const sent = await send(sid, '直接制作并交付一条科普短片。')
      const outer = outerRequests()
      check(sent.status === 200, `agent 规划轮走真实 HTTP 入口成功（HTTP ${sent.status}）`)
      check(outer.length === 9, `外层模型调用次数与执行链一致（实得 ${outer.length}）`)
      if (outer.length === 9) {
        assertAgentRequest(outer[0]!.body, '第 1 轮')
        assertAgentRequest(outer[8]!.body, '交付轮')
        const firstMsgs = outer[0]!.body.messages ?? []
        check(!firstMsgs.some((m: any) => m.role === 'tool'), '首轮消息序列不含 role:tool')
        const lastMsgs = (outer[8]!.body.messages ?? []) as ChatMessage[]
        const results = toolResults(lastMsgs)
        check(results.length === 8 && results.every((r) => r.result.ok === true), `8 枚工具回灌均为 ok=true 的真实结果（实得 ${results.length}）`)
        const byName = new Map(results.map((r) => [r.name, r.result]))
        const read = byName.get('read_text_asset')
        check(read?.ok === true && read.content === OUTER_TEXT, 'read_text_asset 读回真实生成文本')
        check(
          byName.get('list_project_assets')?.assets?.some((a: any) => a.id === sourceId && a.is_bgm_binding_row === false),
          'list_project_assets 返回项目原始音频（非绑定行）',
        )
        check(byName.get('bind_bgm')?.ok === true && assetIdsOf(byName.get('bind_bgm')).length === 1, 'bind_bgm 真实产出绑定行资产')
        const videoId = assetIdsOf(byName.get('compose'))[0] ?? 0
        check(videoId > 0 && assetIdsOf(byName.get('generate_text'))[0]! > 0 && assetIdsOf(byName.get('generate_audio'))[0]! > 0 && assetIdsOf(byName.get('generate_image'))[0]! > 0, '生文/配音/生图/合成均产出真实资产编号')
        check(byName.get('cost_snapshot')?.ok === true, 'cost_snapshot 在规划轮真实执行成功')
        check(innerChatCalls === 1 && imageCalls === 1 && speechCalls === 1, `零付费桩：内层生文/生图/配音各一次（实得 ${innerChatCalls}/${imageCalls}/${speechCalls}）`)
        const session = sent.json?.session
        const runId = Number(session?.runId)
        check(session?.status === 'started' && session?.error === null && session?.plan === null && Number.isInteger(runId) && runId > 0, `交付后跳过确认直接 started 且挂 run（status=${session?.status} runId=${session?.runId}）`)
        check(sent.json?.session?.confirmable === false, '交付落账不走 ready/confirm 确认链')
        const [projectRow] = await db.select().from(projects).where(eq(projects.id, pid))
        check(projectRow?.status === 'active', `项目由 draft 转 active（status=${projectRow?.status}）`)
        const [runRow] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId))
        const runInput = JSON.parse(runRow?.input ?? '{}') as Record<string, any>
        const runSnapshot = JSON.parse(runRow?.templateSnapshot ?? '{}') as Record<string, any>
        const runSummary = JSON.parse(runRow?.summary ?? '{}') as Record<string, any>
        check(runRow?.status === 'completed' && runRow?.error === null && runRow?.templateKey === 'agent-loop' && runRow?.chainKind === 'route', '交付 run 使用 agent-loop 模板键与 route 链种且 completed')
        check(runInput.session_id === sid && runSnapshot.key === 'agent-loop' && String(runRow?.templateSnapshot ?? '').includes('agent-loop'), '规划轮 run 快照与来源会话可追溯')
        check(runSummary.termination === 'delivered' && runSummary.model_calls === 9 && runSummary.delivery?.asset_ids?.[0] === videoId, 'run.summary 记录 delivered 与真实成片交付编号')
        const [videoRow] = await db.select().from(assets).where(eq(assets.id, videoId))
        check(videoRow?.kind === 'video' && videoRow?.purpose === 'final_video' && videoRow?.runId === runId && videoRow?.projectId === pid, '成片资产归属本 run 与本项目')
        const detailRes = await app.request(`/api/v1/creation-sessions/${sid}`)
        const detail = (await detailRes.json()) as any
        check(detail.session?.status === 'started' && detail.session?.runId === runId && detail.result?.videoId === videoId && detail.progress?.runId === runId && detail.progress?.status === 'completed', 'creationDetail 按通用投影读到交付 run 与成片 result')
        const runMsgs = (detail.messages ?? []).filter((m: any) => m.payload?.kind === 'run')
        const runMsg = runMsgs[runMsgs.length - 1]
        check(runMsgs.length === 1 && runMsg?.payload?.runId === runId && runMsg?.payload?.termination === 'delivered', '对话流写入唯一 kind:run 交付消息')
        const groundedText = `已完成口播、配音与合成。运行 #${runId} 本轮产出可用产物 1 个（引用既有资产 0 个；提交资产 #${videoId}）；步骤失败 0 步（阻塞 0 步、设计内重试补产 0 步），未降级。`
        check(runMsg?.payload?.delivery?.asset_ids?.[0] === videoId && runMsg?.payload?.delivery?.summary === groundedText && runMsg?.content === groundedText, 'assistant 交付消息正文与 payload 保留有据模型文案并在末尾追加可核验事实（run/可用产物数/step_health）')
        check(!(detail.messages ?? []).some((m: any) => m.payload?.kind === 'plan' || m.payload?.kind === 'clarify' || m.payload?.kind === 'failure'), '交付成功不写 plan/clarify/failure 消息')
        const usageRows = await db.select().from(usageRecords).where(eq(usageRecords.projectId, pid))
        const planningRows = usageRows.filter((r) => {
          try {
            return (JSON.parse(r.meta ?? '{}') as Record<string, any>).sessionId === sid
          } catch {
            return false
          }
        })
        const inRows = planningRows.filter((r) => r.unit === 'tokens_in')
        const outRows = planningRows.filter((r) => r.unit === 'tokens_out')
        check(planningRows.length === 18 && inRows.length === 9 && outRows.length === 9, `9 轮模型请求各只记一次 tokens_in/tokens_out（实得 ${planningRows.length} 行）`)
        check(
          planningRows.every((r) => {
            const m = JSON.parse(r.meta ?? '{}') as Record<string, any>
            return m.requestKey === sent.requestKey
          }),
          '规划轮用量 meta 保留 sessionId/requestKey',
        )
        check(inRows.every((r) => r.quantity === 100) && outRows.every((r) => r.quantity === 40), '各轮模型用量数量与桩返回一致（in=100 out=40）')
        const toolUsageRows = usageRows.filter((r) => {
          if (r.runId !== runId) return false
          try {
            return (JSON.parse(r.meta ?? '{}') as Record<string, any>).sessionId === undefined
          } catch {
            return true
          }
        })
        check(
          toolUsageRows.length > 0 &&
            toolUsageRows.every((r) => {
              try {
                return (JSON.parse(r.meta ?? '{}') as Record<string, any>).sessionId === undefined
              } catch {
                return true
              }
            }),
          '工具动作用量记入 run 账且未重复写规划轮 LLM 账',
        )
        const planningTurnTags = new Set(
          planningRows
            .map((r) => {
              try {
                return String((JSON.parse(r.meta ?? '{}') as Record<string, any>)[PLANNING_TURN_META_KEY] ?? '')
              } catch {
                return ''
              }
            })
            .filter((v) => v.length > 0),
        )
        const planningTurnTag = [...planningTurnTags][0] ?? ''
        check(planningTurnTags.size === 1 && planningTurnTag.startsWith(`p${sid}-`), `本回合全部规划 LLM 用量行共享唯一 planningTurn 标记（${planningTurnTag}）`)
        check(planningRows.every((r) => r.runId === runId) && planningRows.filter((r) => r.runId === null).length === 0, '规划轮全部 LLM 用量行 run_id 归属本轮 run 且 NULL 行数为 0')
        const llmRows = usageRows.filter((r) => r.kind === 'llm')
        check(llmRows.length >= planningRows.length && llmRows.every((r) => r.runId === runId) && llmRows.filter((r) => r.runId === null).length === 0, '本回合全部 llm 用量行（规划轮+内层工具）run_id 均为本轮 run 且无 NULL 行')
        const runAgg = await usageSummary({ projectId: pid, runId, groupBy: 'run' })
        const projectAgg = await usageSummary({ projectId: pid, groupBy: 'project' })
        const round6 = (n: number): number => Math.round(n * 1e6) / 1e6
        const planningCost = planningRows.reduce((s, r) => s + Number(r.cost ?? 0), 0)
        const toolCost = toolUsageRows.reduce((s, r) => s + Number(r.cost ?? 0), 0)
        check(round6(runAgg.totals.cost) === round6(planningCost + toolCost) && planningCost > 0 && toolCost > 0, `按 run_id 聚合成本等于本回合 llm+内层工具成本合计（run=${round6(runAgg.totals.cost)} / 合计=${round6(planningCost + toolCost)}）`)
        const runCount = runAgg.items.reduce((s, it) => s + it.count, 0)
        const projectCount = projectAgg.items.reduce((s, it) => s + it.count, 0)
        check(round6(runAgg.totals.cost) === round6(projectAgg.totals.cost) && runCount === projectCount && projectCount === usageRows.length, `按 run 看成本与按 project 看一致（run=${round6(runAgg.totals.cost)} / project=${round6(projectAgg.totals.cost)}）`)
        const snapshotRows = async () => {
          const rows = await db.select().from(usageRecords).where(eq(usageRecords.projectId, pid))
          return rows.map((r) => ({ id: r.id, runId: r.runId, cost: r.cost, unitPrice: r.unitPrice, meta: r.meta })).sort((a, b) => a.id - b.id)
        }
        const idemTag = `${planningTurnTag}-idem`
        await recordUsage({
          projectId: pid,
          kind: 'llm',
          provider: 'deepseek_llm',
          model: 'probe-llm',
          quantity: 10,
          unit: 'tokens_in',
          unitPrice: 2,
          meta: { sessionId: sid, requestKey: sent.requestKey, [PLANNING_TURN_META_KEY]: idemTag },
        })
        const beforeAttach = await snapshotRows()
        const firstAttach = await attachPlanningTurnUsageToRun({ projectId: pid, runId, planningTurn: idemTag })
        const afterFirst = await snapshotRows()
        const secondAttach = await attachPlanningTurnUsageToRun({ projectId: pid, runId, planningTurn: idemTag })
        const afterSecond = await snapshotRows()
        const attachedRow = afterFirst.find((r) => r.meta.includes(idemTag))
        const beforeRow = beforeAttach.find((r) => r.meta.includes(idemTag))
        check(firstAttach === 1 && secondAttach === 0, `同一 planningTurn 连续回填：首次更新 1 行、第二次更新 0 行（实得 ${firstAttach}/${secondAttach}）`)
        check(!!attachedRow && attachedRow.runId === runId && attachedRow.cost === beforeRow?.cost && attachedRow.unitPrice === beforeRow?.unitPrice && attachedRow.meta === beforeRow?.meta && JSON.stringify(afterSecond) === JSON.stringify(afterFirst), '回填只补 run_id，不改 cost/unitPrice/meta，已挂行再次回填不被改动')
        check((detail.planningUsage?.cost ?? 0) > 0 && detail.planningUsage?.unpriced === 0, 'creationDetail.planningUsage 统计到本次全部规划用量')
        check(
          requests.every((r) => r.url.startsWith(OFFLINE)),
          '全部出网请求均在离线白名单前缀内',
        )
      }
    }

    // ---------- 2. 执行类工具真跑 ----------
    console.log('== 2. 执行类工具真跑（generate_text） ==')
    {
      const { sid, pid } = await createDraftSession()
      requests = []
      innerChatCalls = 0
      script = [
        (messages) => {
          const done = messages.filter((m) => m.role === 'tool').length
          if (done === 0) return { tool_calls: [{ id: 'c_text', name: 'generate_text', arguments: { prompt: OUTER_PROMPT, output_format: 'text', idempotency_key: 'probe15-gen-only' } }] }
          const textId = assetIdsOf(lastResult(messages, 'generate_text'))[0]
          return { content: JSON.stringify({ delivery: { asset_ids: [textId], summary: '文本已生成' } }) }
        },
      ]
      const sent = await send(sid, '只生成一段文本并交付。')
      const outer = outerRequests()
      check(sent.status === 200 && outer.length === 2, `执行类工具真跑两轮外层请求（HTTP ${sent.status} / ${outer.length} 轮）`)
      if (outer.length === 2) {
        const lastMsgs = (outer[1]!.body.messages ?? []) as ChatMessage[]
        const gen = toolResults(lastMsgs).find((r) => r.name === 'generate_text')?.result
        const textId = assetIdsOf(gen)[0] ?? 0
        check(gen?.ok === true && textId > 0, 'generate_text 工具回灌 ok=true 并带真实资产编号')
        check(!JSON.stringify(requests).includes('not_available_in_planning'), '执行类工具不再返回规划期固定拒绝码')
        check(innerChatCalls === 1, `内层文本动作经离线桩执行一次（实得 ${innerChatCalls}）`)
        const [assetRow] = await db.select().from(assets).where(eq(assets.id, textId))
        const runId = Number(sent.json?.session?.runId)
        check(assetRow?.kind === 'text' && assetRow?.runId === runId && assetRow?.projectId === pid, '执行类工具产物归属本轮 run 与本项目')
        const [runRow] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId))
        const runSummary = JSON.parse(runRow?.summary ?? '{}') as Record<string, any>
        check(sent.json?.session?.status === 'started' && runSummary.termination === 'delivered' && runSummary.steps === 1 && runSummary.model_calls === 2, '执行类工具轮次摘要与 delivered 终态一致')
      }
    }

    // ---------- 3. 非交付终止：预算阻断与步数上限 ----------
    console.log('== 3. 非交付终止回落 draft + 可见原因 ==')
    {
      const { sid, pid } = await createDraftSession()
      await saveBudget({ projects: { [String(pid)]: { total: 10 } }, alertRatio: 999 })
      requests = []
      script = [{ tool_calls: [{ id: 'c_caps', name: 'list_capabilities', arguments: {} }], usage: { prompt_tokens: 10_000_000, completion_tokens: 1_000_000, total_tokens: 11_000_000 } }]
      const cut = await send(sid, '预算触顶后不应继续执行工具。')
      check(outerRequests().length === 1, `预算触顶后工具执行前被拦，只发出首轮模型请求（实得 ${outerRequests().length}）`)
      check(cut.status === 200 && cut.json?.session?.status === 'draft' && cut.json?.session?.plan === null && cut.json?.session?.runId === null && String(cut.json?.session?.error ?? '').includes('预算'), '预算阻断后会话回 draft 且 error 可见（含「预算」）')
      const detailRes = await app.request(`/api/v1/creation-sessions/${sid}`)
      const detail = (await detailRes.json()) as any
      const last = [...(detail.messages ?? [])].reverse().find((m: any) => m.role === 'assistant')
      check(last?.payload?.kind === 'failure' && last?.payload?.termination === 'budget_blocked' && String(last?.payload?.error ?? '').includes('预算') && String(last?.content ?? '').startsWith('制作未完成：'), '预算阻断写入可见失败消息并记录 termination=budget_blocked')
      const runs = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, pid))
      check(runs.length === 0, '未执行工具时不产生孤儿 run 行')
      await budgetReset()
    }
    {
      const { sid, pid } = await createDraftSession()
      requests = []
      innerChatCalls = 0
      script = [{ tool_calls: [{ id: 'c_text', name: 'generate_text', arguments: { prompt: OUTER_PROMPT, output_format: 'text', idempotency_key: 'probe15-maxsteps' } }] }, ...Array.from({ length: 19 }, () => ({ content: '这不是合法交付也不是方案回复' }))]
      const sent = await send(sid, '一直不交付直到步数上限。')
      check(outerRequests().length === 20, `步数上限前逐轮有界循环（外层请求实得 ${outerRequests().length}）`)
      const session = sent.json?.session
      check(sent.status === 200 && session?.status === 'draft' && session?.plan === null && session?.runId === null && String(session?.error ?? '').includes('步数上限 20'), '步数上限终止后会话回 draft 且 error 含步数上限')
      const detailRes = await app.request(`/api/v1/creation-sessions/${sid}`)
      const detail = (await detailRes.json()) as any
      const last = [...(detail.messages ?? [])].reverse().find((m: any) => m.role === 'assistant')
      const failedRunId = Number(last?.payload?.runId)
      check(last?.payload?.kind === 'failure' && last?.payload?.termination === 'max_steps' && String(last?.payload?.error ?? '').includes('步数上限 20') && Number.isInteger(failedRunId) && failedRunId > 0, '失败消息记录 termination=max_steps 并保留可追溯 runId')
      const [failedRun] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, failedRunId))
      const failSummary = JSON.parse(failedRun?.summary ?? '{}') as Record<string, any>
      check(failedRun?.status === 'failed' && failedRun?.projectId === pid && String(failedRun?.error ?? '').includes('步数上限 20') && failSummary.termination === 'max_steps' && failSummary.steps === 20, '非交付终止的 run 落 failed 与完整摘要')
    }

    // ---------- 4. plan 形改道：无工具调用 AgentReply 不再落方案，转入自主循环直执行 ----------
    // 轻松创作批准链已于批次②下线：模型仍输出 kind:'plan' 时按方案文本进入 executeAgentLoopAssembly，
    // 不落 plan/planHash/preflight、不产生可确认方案卡；这里用真实 HTTP 入口验证改道后的交付落账。
    console.log('== 4. plan 形改道进入自主循环（不再落方案卡） ==')
    {
      const { sid, pid } = await createDraftSession()
      requests = []
      innerChatCalls = 0
      script = [
        { content: JSON.stringify({ kind: 'plan', message: '已生成可确认方案。', plan: GOOD_PLAN }), usage: { prompt_tokens: 70, completion_tokens: 20, total_tokens: 90 } },
        (messages) => {
          const done = messages.filter((m) => m.role === 'tool').length
          if (done === 0) return { tool_calls: [{ id: 'c_plan_text', name: 'generate_text', arguments: { prompt: OUTER_PROMPT, output_format: 'text', idempotency_key: 'probe15-plan-route' } }] }
          const textId = assetIdsOf(lastResult(messages, 'generate_text'))[0]
          return { content: JSON.stringify({ delivery: { asset_ids: [textId], summary: '按方案直接执行并交付' } }) }
        },
      ]
      const sent = await send(sid, '做一个 30 秒科普短片。')
      const outer = outerRequests()
      check(sent.status === 200 && outer.length === 3, `plan 形改道：外层请求为首轮规划 + 自主循环两轮（实得 ${outer.length}）`)
      if (outer.length >= 1) assertAgentRequest(outer[0]!.body, '改道首轮')
      const session = sent.json?.session
      const runId = Number(session?.runId)
      check(session?.status === 'started' && session?.plan === null && session?.planHash == null && session?.preflight == null && session?.error === null && runId > 0, 'plan 形改道后以自主循环交付：会话 started、无 plan/planHash/preflight、绑定 run')
      const detailRes = await app.request(`/api/v1/creation-sessions/${sid}`)
      const detail = (await detailRes.json()) as any
      const runMsg = (detail.messages ?? []).find((m: any) => m.payload?.kind === 'run')
      check(detail.session?.confirmable === false && runMsg?.payload?.termination === 'delivered' && !(detail.messages ?? []).some((m: any) => m.payload?.kind === 'plan'), '改道交付写 run 消息、不写 plan 助手消息、会话不可确认')
      const [projectRow] = await db.select().from(projects).where(eq(projects.id, pid))
      const [runRow] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId))
      const runSummary = JSON.parse(runRow?.summary ?? '{}') as Record<string, any>
      check(projectRow?.status === 'active' && runRow?.status === 'completed' && runSummary.termination === 'delivered', '改道交付落 run completed 且草稿项目转 active')
      const compatUsage = await db.select().from(usageRecords).where(eq(usageRecords.projectId, pid))
      const compatTurns = compatUsage.map((r) => {
        try {
          return String((JSON.parse(r.meta ?? '{}') as Record<string, any>)[PLANNING_TURN_META_KEY] ?? '')
        } catch {
          return ''
        }
      })
      check(compatUsage.length > 0 && compatUsage.some((r) => r.runId === null && compatTurns.some((v) => v.startsWith(`p${sid}-`))), '改道路径用量行正常记账且首轮规划用量仍带本回合标记')
    }
    {
      const { sid, pid } = await createDraftSession()
      requests = []
      innerChatCalls = 0
      script = [
        { tool_calls: [{ id: 'c_text', name: 'generate_text', arguments: { prompt: OUTER_PROMPT, output_format: 'markdown', idempotency_key: 'probe15-after-run' } }] },
        { content: JSON.stringify({ kind: 'plan', message: '不应退回方案。', plan: GOOD_PLAN }) },
        (messages) => {
          const textId = assetIdsOf(lastResult(messages, 'generate_text'))[0]
          return { content: JSON.stringify({ delivery: { asset_ids: [textId], summary: '文本交付' } }) }
        },
      ]
      const sent = await send(sid, '生成文本后不要退回方案确认。')
      const outer = outerRequests()
      check(outer.length === 3, `已调用工具后 AgentReply 被回灌继续循环（外层请求实得 ${outer.length}）`)
      if (outer.length === 3) {
        const feedback = (outer[2]!.body.messages ?? []).filter((m: any) => m.role === 'user' && String(m.content ?? '').includes('不能退回方案或确认流程'))
        check(feedback.length === 1, '已产生工具调用后的 AgentReply 回灌「不能退回方案或确认流程」')
      }
      const session = sent.json?.session
      check(sent.status === 200 && session?.status === 'started' && session?.plan === null && Number(session?.runId) > 0 && session?.error === null, '已调用工具后以 delivery 收尾直接 started，未落到 plan 确认')
      const detailRes = await app.request(`/api/v1/creation-sessions/${sid}`)
      const detail = (await detailRes.json()) as any
      const runMsg = (detail.messages ?? []).find((m: any) => m.payload?.kind === 'run')
      check(runMsg?.payload?.termination === 'delivered' && !(detail.messages ?? []).some((m: any) => m.payload?.kind === 'plan' || m.payload?.kind === 'failure'), '交付消息落库且未写入方案确认或失败消息')
    }

    // ---------- 5. legacy 会话（agentMode != 1）零回归 ----------
    console.log('== 5. legacy 会话不带工具且不注入直接执行指令 ==')
    {
      const projectId = Number((await db.insert(projects).values({ name: 'legacy planning probe', brief: 'legacy', genre: 'other', templateKey: 'mengbao-episode', status: 'draft', tags: '[]', createdAt: Date.now(), updatedAt: Date.now() }).returning())[0]!.id)
      const [sessionRow] = await db
        .insert(creationSessions)
        .values({ projectId, requestKey: nextKey('pt-legacy'), agentMode: null, createdAt: Date.now(), updatedAt: Date.now() })
        .returning()
      const sid = sessionRow!.id
      script = [{ content: JSON.stringify({ kind: 'clarify', message: '需要确认发布平台。', questions: ['成片用在哪个平台？'] }), usage: { prompt_tokens: 70, completion_tokens: 20, total_tokens: 90 } }]
      requests = []
      const sent = await send(sid, '做一条宣传短片。')
      check(sent.status === 200 && sent.json?.session?.error === null, `legacy 会话走旧单发路径成功（HTTP ${sent.status}）`)
      check(requests.length === 1, `legacy 会话只发一次模型请求（实得 ${requests.length}）`)
      if (requests.length === 1) {
        const body = requests[0]!.body
        check(!Object.prototype.hasOwnProperty.call(body, 'tools') && !Object.prototype.hasOwnProperty.call(body, 'tool_choice'), 'legacy 请求体不含 tools / tool_choice 键')
        check(body.max_tokens === 64000 && body.temperature === 0.5, 'legacy 请求参数保持既有 max_tokens=64000 / temperature=0.5')
        check(!(body.messages ?? []).some((m: any) => m.role === 'tool'), 'legacy 消息序列不含 role:tool')
        check(!JSON.stringify(body.messages ?? []).includes('【直接执行模式】'), 'legacy 提示词不注入直接执行系统指令')
        check(
          (body.messages ?? []).some((m: any) => m.role === 'system' && String(m.content ?? '').length > 0),
          'legacy 保留既有系统提示消息',
        )
      }
      const detailRes = await app.request(`/api/v1/creation-sessions/${sid}`)
      const detail = (await detailRes.json()) as any
      const lastAssistant = [...(detail.messages ?? [])].reverse().find((m: any) => m.role === 'assistant')
      check(detail.session?.plan === null && lastAssistant?.payload?.kind === 'clarify' && detail.session?.planRevision === 1, 'legacy clarify 结果按旧契约落库')
      const runs = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, projectId))
      check(runs.length === 0, 'legacy 会话不产生 run 行')
    }

    // ---------- 6. 交付防伪：拒绝引用本轮未返回的资产 ----------
    console.log('== 6. 交付防伪拒绝未返回资产 ==')
    {
      const { sid, pid } = await createDraftSession()
      const unreturned = await writeTextAsset(pid, { name: 'not-returned.md', content: '未经过工具返回的文本', purpose: 'source', tags: ['probe'] })
      requests = []
      script = [{ content: JSON.stringify({ delivery: { asset_ids: [unreturned.id], summary: '伪造交付' } }) }, { content: JSON.stringify({ kind: 'clarify', message: '交付校验未通过，请重新制作。', questions: ['要如何继续？'] }) }]
      const sent = await send(sid, '直接交付未经过工具返回的资产。')
      const outer = outerRequests()
      check(outer.length === 2, `交付防伪失败后回灌并继续有界循环（外层请求实得 ${outer.length}）`)
      if (outer.length === 2) {
        const feedback = (outer[1]!.body.messages ?? []).filter((m: any) => m.role === 'user' && String(m.content ?? '').includes('交付校验失败'))
        const text = String(feedback[0]?.content ?? '')
        check(feedback.length === 1 && text.includes(`资产编号 ${unreturned.id} 不是本轮工具真实返回过的编号`) && !text.includes('不属于本项目'), '交付校验失败回灌指出资产不是本轮工具真实返回编号')
      }
      const session = sent.json?.session
      check(sent.status === 200 && session?.status === 'draft' && session?.plan === null && session?.runId === null && session?.error === null, '防伪失败不给 delivered/started，会话回落 draft')
      const detailRes = await app.request(`/api/v1/creation-sessions/${sid}`)
      const detail = (await detailRes.json()) as any
      check(!(detail.messages ?? []).some((m: any) => m.payload?.kind === 'run') && (detail.messages ?? []).some((m: any) => m.payload?.kind === 'clarify'), '防伪失败不写交付消息，后续兼容回退 clarify 照旧落库')
      const runs = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, pid))
      check(runs.length === 0, '防伪失败且无工具调用时不产生孤儿 run 行')
    }

    console.log(`\n合计：passed=${passed} failed=${failed}`)
  } finally {
    globalThis.fetch = origFetch
    cleanup()
  }
  process.exit(failed ? 1 : 0)
}

main().catch((error) => {
  console.error('探针异常终止：', error)
  process.exit(1)
})
