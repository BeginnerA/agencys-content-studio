/**
 * 自主 Agent 循环探针的共用现场：隔离库与夹具、离线 fetch 桩、跨区段复用的种子与读取辅助。
 *
 * 载入顺序约定：本模块首条静态导入是 `./bootstrap`（临时根目录与模板拷贝在那一步完成），
 * 其后的 src 导入与建库都发生在隔离之后；区段模块只在 runner 里动态载入，不会抢在前面。
 * 零付费：fetch 只放行离线前缀，其余出网直接抛错；外层模型回复由脚本按消息历史驱动。
 */
import './bootstrap'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { OFFLINE, tmp } from './bootstrap'
import { db, initDb } from '../../../src/db'
import * as schema from '../../../src/db/schema'
import { asc, eq } from 'drizzle-orm'
import { resolveFfmpeg } from '../../../src/services/ffmpeg'
import { absPathOf, readTextAsset, registerAsset, relPathOf, writeTextAsset } from '../../../src/services/storage'
import { bindBgmSlotFromAsset, isBgmBindingRow } from '../../../src/services/compose-config'
import { saveBudget } from '../../../src/services/budget'
import { usageSummary } from '../../../src/services/usage'
import { preflightPlan } from '../../../src/services/creation-chat/preflight'
import { creationPlanSchema } from '../../../src/services/creation-chat/contract'
import { createStepContext } from '../../../src/pipeline/context'
import { getAction } from '../../../src/pipeline/actions'
import { AUTO_HEAL_LOG_KEY, handleAutoHealSettled } from '../../../src/services/run-autoheal'
import { app } from '../../../src/app'
import { createManualRefKit } from '../../agent-loop-manual-ref'

/** 区段共用的现场出口：夹具与桩状态在此单点，区段不再各自建一套现场 */
export { app, asc, AUTO_HEAL_LOG_KEY, bindBgmSlotFromAsset, absPathOf, creationPlanSchema, createStepContext, db, eq, getAction, handleAutoHealSettled, initDb, isBgmBindingRow, OFFLINE, preflightPlan, readTextAsset, registerAsset, relPathOf, resolveFfmpeg, saveBudget, schema, tmp, usageSummary, writeTextAsset }

export type ToolCallArg = { id: string; name: string; args?: unknown }
export type Reply = {
  content?: string | null
  tool_calls?: ToolCallArg[]
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number }
  /** thinking 模式下的推理内容：随响应返回，下轮请求必须原样带回 */
  reasoning_content?: string
}
export type ChatMessage = { role: string; content?: unknown; reasoning_content?: string; tool_calls?: Array<{ id: string; function: { name: string } }> }

export const OUTER_TEXT = '这是自主循环生成的口播稿。'
export const PROMPT_TEXT = '写一句口播稿'
export const VOICE_TEXT = '这是自主循环生成的口播。'

const { apiConfigs, assets, genTasks, pipelineRuns, pipelineSteps, projects, settings, usageRecords } = schema
export { apiConfigs, assets, genTasks, pipelineRuns, pipelineSteps, projects, settings, usageRecords }

await initDb()

const ffmpeg = resolveFfmpeg()
if (!ffmpeg) throw new Error('探针需要可用的 ffmpeg 以生成离线音频夹具')
const mp3Path = join(tmp, 'fixture.mp3')
const gen = spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'libmp3lame', '-b:a', '64k', mp3Path], { timeout: 120_000, windowsHide: true })
if (gen.status !== 0) throw new Error(`探针生成 mp3 夹具失败：${(gen.stderr ?? '').slice(-200)}`)
export const mp3Bytes = readFileSync(mp3Path)
const pngPath = join(tmp, 'fixture.png')
const png = spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=320x240', '-frames:v', '1', '-update', '1', pngPath], { timeout: 120_000, windowsHide: true })
if (png.status !== 0) throw new Error(`探针生成 png 夹具失败：${(png.stderr ?? '').slice(-200)}`)
export const pngB64 = readFileSync(pngPath).toString('base64')

/* ---------------- 离线 fetch 桩：按 tools 字段区分外层模型与内层动作请求 ---------------- */
// 桩内可变状态挂在对象上：跨模块导入的是绑定，区段只能改对象字段，不能给导出绑定重新赋值。
export const stub: {
  outerHandler: (messages: ChatMessage[]) => Reply
  innerText: string
  innerUsage: { prompt_tokens: number; completion_tokens: number; total_tokens: number }
  requests: Array<{ url: string; body: Record<string, unknown> }>
  innerChatCalls: Array<Record<string, unknown>>
  imageCalls: number
  speechCalls: number
  /** 置真时图像端点一律返回 HTTP 500：用于构造「默认实例失败后换道」的现场 */
  imageFailAll: boolean
} = {
  outerHandler: () => {
    throw new Error('未设置脚本化外层模型回复')
  },
  innerText: OUTER_TEXT,
  innerUsage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
  requests: [],
  innerChatCalls: [],
  imageCalls: 0,
  speechCalls: 0,
  imageFailAll: false,
}

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (!url.startsWith(OFFLINE)) throw new Error(`探针禁止外部网络：${url}`)
  const raw = typeof init?.body === 'string' ? init.body : ''
  const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
  stub.requests.push({ url, body })
  if (url.endsWith('/chat/completions')) {
    if (Array.isArray(body.tools)) {
      const reply = stub.outerHandler((body.messages ?? []) as ChatMessage[])
      if (!reply) throw new Error('脚本化外层模型已无可用回复')
      const toolCalls = (reply.tool_calls ?? []).map((tc) => ({
        id: tc.id,
        type: 'function',
        function: { name: tc.name, arguments: JSON.stringify(tc.args ?? {}) },
      }))
      return Response.json({
        choices: [
          {
            message: {
              content: reply.content ?? null,
              ...(reply.reasoning_content !== undefined ? { reasoning_content: reply.reasoning_content } : {}),
              ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
            },
            finish_reason: toolCalls.length ? 'tool_calls' : 'stop',
          },
        ],
        ...(reply.usage ? { usage: reply.usage } : {}),
      })
    }
    stub.innerChatCalls.push(body)
    return Response.json({ choices: [{ message: { content: stub.innerText }, finish_reason: 'stop' }], usage: stub.innerUsage })
  }
  if (url.endsWith('/images/generations')) {
    if (stub.imageFailAll) return new Response(JSON.stringify({ error: { message: 'probe 注入的图像失败' } }), { status: 500 })
    stub.imageCalls += 1
    return Response.json({ data: [{ b64_json: pngB64 }] })
  }
  if (url.endsWith('/audio/speech')) {
    stub.speechCalls += 1
    return new Response(mp3Bytes, { status: 200, headers: { 'content-type': 'audio/mpeg' } })
  }
  throw new Error(`未预期离线端点：${url}`)
}) as typeof fetch

export const resetStub = (): void => {
  stub.requests = []
  stub.innerChatCalls = []
  stub.imageCalls = 0
  stub.speechCalls = 0
  stub.imageFailAll = false
  stub.innerText = OUTER_TEXT
  stub.innerUsage = { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 }
}
export const outerRequests = () => stub.requests.filter((r) => Array.isArray(r.body.tools))
export const nonChatRequests = () => stub.requests.filter((r) => !r.url.endsWith('/chat/completions'))

/* ---------------- 夹具与公共辅助 ---------------- */
export const seedEndpoints = async (): Promise<void> => {
  await db.delete(apiConfigs)
  const t = Date.now()
  const insert = async (v: { name: string; providerKey: string; serviceType: string; model: string; extra?: unknown; pricing?: string; isDefault?: number; priority?: number }): Promise<void> => {
    await db.insert(apiConfigs).values({
      name: v.name,
      providerKey: v.providerKey,
      serviceType: v.serviceType,
      apiKeyRef: 'env:PROBE_AGENT_LOOP_KEY',
      baseUrl: OFFLINE,
      model: v.model,
      extra: JSON.stringify(v.extra ?? {}),
      pricing: v.pricing ?? '{}',
      isActive: 1,
      isDefault: v.isDefault ?? 0,
      priority: v.priority ?? 0,
      createdAt: t,
      updatedAt: t,
    })
  }
  await insert({ name: 'llm', providerKey: 'deepseek_llm', serviceType: 'llm', model: 'probe-llm', pricing: '{"tokens_in":2,"tokens_out":8}', isDefault: 1 })
  await insert({ name: 'audio', providerKey: 'openai_audio', serviceType: 'audio', model: 'probe-tts', extra: { voice: 'alloy' }, pricing: '{"char":0.1}', isDefault: 1 })
  await insert({ name: 'image', providerKey: 'openai_image', serviceType: 'image', model: 'probe-img', pricing: '{"image":0.1}', isDefault: 1 })
  await insert({ name: 'retired-image', providerKey: 'qwen_image', serviceType: 'image', model: 'qwen-image-max', priority: 99 })
  await insert({
    name: 'video',
    providerKey: 'siliconflow_video',
    serviceType: 'video',
    model: 'Wan2.2-I2V-A14B',
    extra: { creationCapabilities: { model: 'Wan2.2-I2V-A14B', verified: true, modes: ['i2v', 't2v'], durations: [10], aspectRatios: ['9:16', '16:9', '1:1'], resolution: '720p' } },
    pricing: '{"second":0.1}',
    isDefault: 1,
  })
  await insert({ name: 'video-unverified', providerKey: 'generic_video', serviceType: 'video', model: 'ghost-video', priority: 50 })
}

export const mkProject = async (name: string, settingsObj: Record<string, unknown> = { audio: { voice: 'alloy' } }): Promise<number> => {
  const t = Date.now()
  const rows = await db
    .insert(projects)
    .values({
      name,
      brief: 'b',
      genre: 'other',
      templateKey: 'easy-video',
      status: 'draft',
      settings: JSON.stringify(settingsObj),
      tags: '[]',
      createdAt: t,
      updatedAt: t,
    })
    .returning()
  return rows[0]!.id
}

export const seedSourceAudio = async (projectId: number, name = 'source-track.mp3'): Promise<number> => {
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

export const tool = (name: string, args?: unknown, id?: string): ToolCallArg => ({ id: id ?? `call_${name}_${Math.random().toString(36).slice(2, 8)}`, name, args })

export const toolResults = (messages: ChatMessage[]): Array<{ name: string; result: Record<string, unknown> }> => {
  const names = new Map<string, string>()
  for (const m of messages) {
    for (const tc of m.tool_calls ?? []) names.set(tc.id, tc.function.name)
  }
  const out: Array<{ name: string; result: Record<string, unknown> }> = []
  for (const m of messages) {
    if (m.role !== 'tool') continue
    const id = (m as unknown as { tool_call_id?: string }).tool_call_id ?? ''
    try {
      out.push({ name: names.get(id) ?? '', result: JSON.parse(String(m.content)) as Record<string, unknown> })
    } catch {
      out.push({ name: names.get(id) ?? '', result: { parse_error: true } })
    }
  }
  return out
}
export const lastResult = (messages: ChatMessage[], name: string): Record<string, unknown> | undefined =>
  toolResults(messages)
    .filter((r) => r.name === name)
    .pop()?.result
export const assetIdsOf = (result: Record<string, unknown> | undefined): number[] => ((result?.asset_ids ?? []) as unknown[]).map(Number).filter((n) => Number.isInteger(n) && n > 0)

export const parseText = (text: string): Record<string, unknown> => {
  try {
    const parsed = JSON.parse(text || '{}') as Record<string, unknown>
    return parsed
  } catch {
    return { _bad_json: text }
  }
}

export const postLoop = async (body: Record<string, unknown>, callerId?: string): Promise<{ status: number; json: Record<string, unknown> }> => {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (callerId) headers['X-Caller-Id'] = callerId
  const res = await app.request('/api/v1/agent-loops', { method: 'POST', headers, body: JSON.stringify(body) })
  return { status: res.status, json: (await res.json()) as Record<string, unknown> }
}

export const resetBudgets = async (): Promise<void> => {
  const rows = await db.select().from(settings).where(eq(settings.key, 'budgets')).limit(1)
  if (rows[0]) await db.delete(settings).where(eq(settings.key, 'budgets'))
}

const { makeManualRun, manualStep, projectionOf } = createManualRefKit({ db, schema, eq, asc, isBgmBindingRow, createStepContext, getAction })
export { makeManualRun, manualStep, projectionOf }

export function bannerHasUsed(error: unknown): boolean {
  return typeof error === 'string' && /已用 \d+\.\d{2} 元/.test(error)
}
