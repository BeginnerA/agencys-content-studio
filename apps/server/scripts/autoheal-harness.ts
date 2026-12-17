/**
 * 自愈环探针的共享基建：隔离环境、离线 fetch 桩、HTTP 驱动 helper、夹具模板与注册函数。
 *
 * 全仓唯一的 isolatedEnv('autoheal') / initDb / bootstrapActions / onRunSettled 注册点在本文件顶层完成；
 * 分节模块（autoheal-core.ts / autoheal-branches.ts）只 import 本文件取用，不重复初始化。
 */
import { cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isolatedEnv, makeChecker, REPO_ROOT } from './probe-lib'

export const { cleanup } = isolatedEnv('autoheal')

// 会话链方案默认配乐档是「曲库自动选曲」：确认预检要求候选非空，放一条占位候选（只列目录、不解码）。
const bgmDir = join(process.env.CSTUDIO_WORKSPACE!, 'bgm-library')
mkdirSync(bgmDir, { recursive: true })
writeFileSync(join(bgmDir, 'probe-candidate.mp3'), Buffer.alloc(0))
process.env.MONTAGE_BGM_DIR = bgmDir

// 隔离工作区：真模板/提示词/合规词库/brand 与 embedding 模型复制入临时目录（只读源）
const wsDst = process.env.CSTUDIO_WORKSPACE!
const dataDst = process.env.CSTUDIO_DATA!
mkdirSync(wsDst, { recursive: true })
mkdirSync(dataDst, { recursive: true })
for (const sub of ['templates', 'prompts', 'compliance', 'brand']) {
  cpSync(join(REPO_ROOT, 'workspace', sub), join(wsDst, sub), {
    recursive: true,
  })
}
cpSync(join(REPO_ROOT, 'data', 'models'), join(dataDst, 'models'), {
  recursive: true,
})

// ---------- 离线 LLM 桩 ----------
export type StubMode = 'ok' | 'fail-once' | 'fail-always' | 'fail-timeout'
export interface AgentLoopStubReply {
  content?: string | null
  tool_calls?: Array<{ id?: string; name: string; args?: unknown }>
  status?: number
  errorMessage?: string
  throwMessage?: string
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number }
}
export interface AgentLoopStubCall {
  index: number
  messages: Array<{ role?: string; content?: unknown; tool_calls?: unknown; tool_call_id?: string }>
}
/** 桩与分节共享的可变状态。ESM 的 let 导出外部不可写，统一收进对象字段供分节读写。 */
export const state = {
  /** 桩模式：控制执行期调用成功/失败/超时 */
  mode: 'ok' as StubMode,
  /** 规划回复（会话链用例使用）；其余用例不触发规划 */
  planningReply: null as unknown,
  /** 首次执行期调用前的钩子：用于在 run 已创建、尚未失败收尾之间改预算等外部状态。 */
  onFirstExec: null as (() => Promise<void> | void) | null,
  /** 非规划（执行期）LLM 调用计数：断言"零/一次/两次"重投 */
  execCalls: 0,
  /** 自主循环（工具通道）外层模型调用计数与请求留档 */
  agentLoopCalls: 0,
  agentLoopRequests: [] as AgentLoopStubCall[],
  /** 自主循环脚本化回复源；未设置时返回 500 避免意外空转 */
  agentLoopHandler: null as ((call: AgentLoopStubCall) => AgentLoopStubReply | Promise<AgentLoopStubReply>) | null,
  /** 出网尝试计数：任何非离线前缀请求都先计数再抛错 */
  externalFetchAttempts: 0,
}

globalThis.fetch = (async (input: unknown, init?: { body?: unknown }) => {
  const url = typeof input === 'string' ? input : String(input)
  if (!url.startsWith('http://localhost:0/offline')) {
    state.externalFetchAttempts += 1
    throw new Error(`探针禁止外部网络：${url}`)
  }
  let body: { messages?: Array<{ content?: unknown }>; tools?: unknown } = {}
  try {
    body = init?.body ? JSON.parse(String(init.body)) : {}
  } catch {
    body = {}
  }
  const messages = Array.isArray(body.messages) ? body.messages : []
  const isExtraction = messages.some((m) => typeof m.content === 'string' && m.content.includes('剧情连续性结构提取'))
  if (isExtraction) {
    // 提取器只接受纯 JSON 结果；空变更文档让连续性夹具在不触碰真实模型的前提下走完整批准链。
    const content = JSON.stringify({
      subjects: [],
      topics: [],
      items: [],
      warnings: [],
      noChanges: true,
    })
    return new Response(
      JSON.stringify({
        choices: [{ message: { content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
      }),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      },
    )
  }
  const isPlanning = messages.some((m) => typeof m.content === 'string' && m.content.includes('【可调度模板目录】'))
  if (isPlanning) {
    const content = JSON.stringify(
      state.planningReply ?? {
        kind: 'clarify',
        message: '探针未设置规划回复',
        questions: ['说清楚一点'],
      },
    )
    return new Response(
      JSON.stringify({
        choices: [{ message: { content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 },
      }),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      },
    )
  }
  if (Array.isArray(body.tools)) {
    state.agentLoopCalls += 1
    const index = state.agentLoopCalls
    const call: AgentLoopStubCall = { index, messages: messages as AgentLoopStubCall['messages'] }
    state.agentLoopRequests.push(call)
    const handler = state.agentLoopHandler
    if (!handler) {
      return new Response(JSON.stringify({ error: { message: '探针未设置自主循环回复', type: 'server_error' } }), { status: 500, headers: { 'content-type': 'application/json' } })
    }
    const reply = await handler(call)
    if (reply.throwMessage) throw new Error(reply.throwMessage)
    if (reply.status && reply.status >= 400) {
      return new Response(
        JSON.stringify({
          error: { message: reply.errorMessage ?? 'probe injected provider failure', type: 'server_error' },
        }),
        { status: reply.status, headers: { 'content-type': 'application/json' } },
      )
    }
    const toolCalls = (reply.tool_calls ?? []).map((tc, i) => ({
      id: tc.id ?? `probe-call-${index}-${i}`,
      type: 'function',
      function: { name: tc.name, arguments: JSON.stringify(tc.args ?? {}) },
    }))
    const usage = reply.usage ?? { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 }
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: { content: reply.content ?? null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) },
            finish_reason: toolCalls.length ? 'tool_calls' : 'stop',
          },
        ],
        usage,
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }
  state.execCalls += 1
  if (state.execCalls === 1 && state.onFirstExec) {
    const hook = state.onFirstExec
    state.onFirstExec = null
    await hook()
  }
  if (state.mode === 'fail-timeout') throw new Error('请求超时（>600s），网络侧未返回（探针模拟连接中断）')
  const fail = state.mode === 'fail-always' || (state.mode === 'fail-once' && state.execCalls === 1)
  if (fail) {
    return new Response(
      JSON.stringify({
        error: {
          message: 'probe injected provider failure',
          type: 'server_error',
        },
      }),
      {
        status: 500,
        headers: { 'content-type': 'application/json' },
      },
    )
  }
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: '探针离线文本输出' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 },
    }),
    {
      status: 200,
      headers: { 'content-type': 'application/json' },
    },
  )
}) as typeof fetch

// ---------- src 动态导入 ----------
export const SRC = join(REPO_ROOT, 'apps', 'server', 'src')
export const imp = (p: string): Promise<any> => import(pathToFileURL(join(SRC, p)).href)

const { initDb } = await imp('db/index.ts')
await initDb()
const { bootstrapActions } = await imp('bootstrap-actions.ts')
bootstrapActions()
const { app } = await imp('app.ts')
const { createLogger } = await imp('logger.ts')
const { onRunSettled } = await imp('pipeline/engine.ts')
const { onStudioEvent } = await imp('services/events.ts')

/** 进程内事件总线全量采集：分节按 runId 切片断言 autoheal.updated 的发/不发/恰好一枚 */
export interface AutoHealUpdatedEvent {
  runId: number
  projectId: number
  decision: string
  reason: string
}
export const studioEvents: Array<{ type: string; runId?: number | null; projectId?: number; [key: string]: unknown }> = []
onStudioEvent((e: { type: string; runId?: number | null; projectId?: number }) => {
  studioEvents.push(e)
})

/** 取某个 run 的全部 autoheal.updated 广播 */
export function autohealEventsFor(runId: number): AutoHealUpdatedEvent[] {
  return studioEvents
    .filter((e) => e.type === 'autoheal.updated' && e.runId === runId)
    .map((e) => ({
      runId: e.runId as number,
      projectId: e.projectId as number,
      decision: e.decision as string,
      reason: e.reason as string,
    }))
}
// RED 容错：实现缺失时本探针仍逐针判定（依赖自愈行为的断言自然判红），不让整枚探针崩成一条异常
export const autoheal: {
  handleAutoHealSettled?: (runId: number, deps?: unknown) => Promise<unknown>
} | null = await imp('services/run-autoheal.ts').catch(() => null)
if (autoheal?.handleAutoHealSettled) {
  // 与产品组合根一致：终态监听在应用装配后注册（app.request 驱动不经过 index.ts）
  const settled = autoheal.handleAutoHealSettled
  onRunSettled((runId: number) => {
    void settled(runId).catch(() => undefined)
  })
} else {
  console.log('WARN services/run-autoheal 未实现：自愈行为分节应逐针判红（RED 先行阶段预期）')
}
export const { registerVideoAdapter } = await import('@agencys/ai-provider-kit')

export const log = createLogger('probe-autoheal')
export const checker = makeChecker(log)
export const check = checker.check

// ---------- HTTP 驱动 ----------
async function postJson(path: string, body: unknown): Promise<{ status: number; json: any }> {
  const res = await app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  let json: any = null
  try {
    json = await res.json()
  } catch {
    json = null
  }
  return { status: res.status, json }
}
async function patchJson(path: string, body: unknown): Promise<{ status: number; json: any }> {
  const res = await app.request(path, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  let json: any = null
  try {
    json = await res.json()
  } catch {
    json = null
  }
  return { status: res.status, json }
}
async function putJson(path: string, body: unknown): Promise<{ status: number; json: any }> {
  const res = await app.request(path, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  let json: any = null
  try {
    json = await res.json()
  } catch {
    json = null
  }
  return { status: res.status, json }
}
async function del(path: string): Promise<{ status: number; json: any }> {
  const res = await app.request(path, { method: 'DELETE' })
  let json: any = null
  try {
    json = await res.json()
  } catch {
    json = null
  }
  return { status: res.status, json }
}
async function getJson(path: string): Promise<{ status: number; json: any }> {
  const res = await app.request(path)
  let json: any = null
  try {
    json = await res.json()
  } catch {
    json = null
  }
  return { status: res.status, json }
}
async function postForm(path: string, form: FormData): Promise<{ status: number; json: any }> {
  const res = await app.request(path, { method: 'POST', body: form })
  let json: any = null
  try {
    json = await res.json()
  } catch {
    json = null
  }
  return { status: res.status, json }
}
export { postJson, patchJson, putJson, del, getJson, postForm }

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
export { sleep }

/** 轮询等待某一 run 出现满足条件的事件（异步收尾链路给足窗口，超时交给断言判红） */
async function waitAutohealEvent(runId: number, pred: (e: AutoHealUpdatedEvent) => boolean, timeoutMs = 5_000): Promise<AutoHealUpdatedEvent[]> {
  const t0 = Date.now()
  let got = autohealEventsFor(runId)
  while (Date.now() - t0 < timeoutMs) {
    if (got.some(pred)) return got
    await sleep(25)
    got = autohealEventsFor(runId)
  }
  return got
}

/** 把事件序列压成 decision/reason 文本便于逐项断言 */
function autohealSignatures(events: AutoHealUpdatedEvent[]): string {
  return events.map((e) => `${e.decision}/${e.reason}`).join(',') || '无'
}
export { waitAutohealEvent, autohealSignatures }

/** 轮询真实详情端点直到终态（或超时），返回最后一次快照 */
async function waitRun(runId: number, until: (run: any) => boolean, timeoutMs = 20_000): Promise<any> {
  const t0 = Date.now()
  let last: any = null
  while (Date.now() - t0 < timeoutMs) {
    const got = await getJson(`/api/v1/runs/${runId}`)
    last = got.json
    if (last?.run && until(last.run)) return last
    await sleep(200)
  }
  return last
}

const terminal = (r: any): boolean => ['completed', 'failed', 'cancelled'].includes(r?.status)

/** 读取 run.input 中的自愈审计条目 */
async function autoHealLog(runId: number): Promise<any[]> {
  const got = await getJson(`/api/v1/runs/${runId}`)
  const entries = got.json?.run?.input?._autoHeal
  return Array.isArray(entries) ? entries : []
}
export { waitRun, terminal, autoHealLog }

// ---------- 夹具模板（经真实模板端点注册） ----------
const TEXT_YAML = ['key: probe-autoheal-text', 'name: 探针自愈文本', 'steps:', '  - key: say', '    action: ai_text', '    title: 生成文本', '    inputs: {}', '    params:', '      prompt_inline: "写一段探针文本"'].join('\n')

const GATE_YAML = ['key: probe-autoheal-gate', 'name: 探针人工闸', 'steps:', '  - key: review', '    action: literal', '    title: 待审阅', '    inputs: {}', '    params:', '      payload: review-me', '    gate:', '      mode: required', '      message: 请审阅'].join('\n')

const VIDEO_YAML = ['key: probe-autoheal-video', 'name: 探针自愈视频', 'inputs:', '  - key: shots', '    label: 分镜', '    kind: files', '    required: true', 'steps:', '  - key: motion', '    action: ai_video', '    title: 生成视频', '    inputs:', '      shots: input.shots', '    batch: { field: shots, max_concurrent: 1, retry: 0 }', '    params: { prompt_field: image_prompt }'].join('\n')

/** 连续性夹具：声明剧本角色步骤，使该 run 的文本产出成为可确认来源。 */
const CONTINUITY_YAML = ['key: probe-autoheal-continuity', 'name: 探针连续性来源', 'inputs:', '  - { key: brief, label: 简报, kind: text, required: true }', '  - { key: episode_number, label: 集号, kind: int, required: true }', '  - { key: with_continuity, label: 连续性, kind: bool, default: false }', '  - { key: continuity_context, label: 承接包, kind: files, required: false }', 'steps:', '  - key: write_script', '    action: ai_text', '    title: 生成本集剧本', '    inputs: {}', '    params:', '      continuity_role: episode_script', '      prompt_inline: 仅在隔离环境生成探针剧本。', '      output_purpose: script'].join('\n')

/** 会话链最小合法方案（四段图文镜，32 秒）：镜头时长取常见视频模型档位上限，避免被能力钳制改变总和；
 *  音频/图像实例由 ensureMediaConfigs 真实端点登记。 */
function makeEasyPlan(): Record<string, unknown> {
  return {
    title: '咖啡冲煮三分钟',
    summary: '用四段讲清风味来源',
    genre: 'science',
    duration: 32,
    aspectRatio: '9:16',
    language: 'zh-CN',
    mode: 'slideshow',
    style: '轻松科普',
    script: '豆子决定风味。\n水温影响萃取。\n研磨匹配时间。\n比例决定浓淡。',
    lines: [
      { id: 'l1', text: '豆子决定风味' },
      { id: 'l2', text: '水温影响萃取' },
      { id: 'l3', text: '研磨匹配时间' },
      { id: 'l4', text: '比例决定浓淡' },
    ],
    shots: [
      {
        id: 's1',
        duration: 8,
        image_prompt: '咖啡豆特写',
        motion_prompt: '缓慢推近',
        lines: ['l1'],
      },
      {
        id: 's2',
        duration: 8,
        image_prompt: '手冲注水',
        motion_prompt: '水流环绕',
        lines: ['l2'],
      },
      {
        id: 's3',
        duration: 8,
        image_prompt: '研磨刻度',
        motion_prompt: '镜头下移',
        lines: ['l3'],
      },
      {
        id: 's4',
        duration: 8,
        image_prompt: '杯中成品',
        motion_prompt: '缓缓拉远',
        lines: ['l4'],
      },
    ],
  }
}
export { makeEasyPlan }

async function ensureFixtureTemplates(): Promise<void> {
  for (const [key, yaml] of [
    ['probe-autoheal-text', TEXT_YAML],
    ['probe-autoheal-gate', GATE_YAML],
    ['probe-autoheal-video', VIDEO_YAML],
    ['probe-autoheal-continuity', CONTINUITY_YAML],
  ] as const) {
    const res = await postJson('/api/v1/templates', { key, yaml })
    if (res.status >= 400) throw new Error(`夹具模板 ${key} 注册失败：HTTP ${res.status} ${JSON.stringify(res.json)}`)
  }
}

/** 注册默认 LLM 实例（离线端点；POST /api-configs 真实写入口） */
async function ensureLlmConfig(): Promise<void> {
  const res = await postJson('/api/v1/api-configs', {
    provider_key: 'deepseek_llm',
    service_type: 'llm',
    name: '探针离线 LLM',
    base_url: 'http://localhost:0/offline',
    api_key: 'probe-key',
    model: 'probe-llm',
    is_default: true,
  })
  if (res.status >= 400) throw new Error(`LLM 实例注册失败：HTTP ${res.status} ${JSON.stringify(res.json)}`)
}

/** 会话链预检必需的语音/图像实例（真实 POST /api-configs 写入口；离线端点、零付费）。 */
async function ensureMediaConfigs(): Promise<void> {
  const configs = [
    {
      provider_key: 'openai_audio',
      service_type: 'audio',
      name: '探针离线语音',
      model: 'probe-tts',
      extra: { voice: 'probe-voice' },
      pricing: { char: 0.1 },
    },
    {
      provider_key: 'openai_image',
      service_type: 'image',
      name: '探针离线图像',
      model: 'probe-img',
      pricing: { image: 0.1 },
    },
  ]
  for (const body of configs) {
    const res = await postJson('/api/v1/api-configs', {
      ...body,
      base_url: 'http://localhost:0/offline',
      api_key: 'probe-key',
      is_default: true,
    })
    if (res.status >= 400) throw new Error(`媒体实例 ${body.service_type} 注册失败：HTTP ${res.status} ${JSON.stringify(res.json)}`)
  }
}

async function mkProject(name: string, settings?: Record<string, unknown>): Promise<number> {
  const res = await postJson('/api/v1/projects', {
    name,
    template_key: 'probe-autoheal-text',
    ...(settings ? { settings } : {}),
  })
  if (res.status >= 400) throw new Error(`项目创建失败：HTTP ${res.status} ${JSON.stringify(res.json)}`)
  return res.json.project.id
}

async function startRun(projectId: number, templateKey: string, input: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): Promise<any> {
  const res = await postJson(`/api/v1/projects/${projectId}/runs`, {
    template_key: templateKey,
    input,
    ...extra,
  })
  if (res.status >= 400) throw new Error(`run 启动失败：HTTP ${res.status} ${JSON.stringify(res.json)}`)
  return res.json.run
}
export { ensureFixtureTemplates, ensureLlmConfig, ensureMediaConfigs, mkProject, startRun }
