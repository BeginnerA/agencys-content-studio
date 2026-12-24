/**
 * 宿主侧自定义请求头 / Chat 协议族接线探针——手动执行：
 *   cd apps/server && npx tsx scripts/probe-extra-headers.ts [--section=gate|image|chat|models]
 *
 * 主题：新版 kit 的两项能力必须经宿主真实入口发得出去，而不是只存在于依赖包内——
 *   - gate：实例 extra.headers 在新建/更新写侧即校验（头名非法、值非字符串、含控制字符 400；合法值可保存）；
 *   - image：openai_image 实例的 extra.headers 随宿主 buildImageRequest → 适配器请求头发送（去水印头即此路径）；
 *   - chat：宿主 resolveLlmEndpoint 解析协议族（anthropic_llm → /messages；extra.chat_protocol 显式覆盖；
 *     写侧即拦非法协议值，绕过写入口的存量行在解析阶段本地报错零外发），并把实例 extra（含 headers）带进请求；
 *   - models：在线列模型经宿主 fetch-models 路由同样携带 extra.headers。
 *
 * 隔离策略：isolatedEnv('extra-headers') 一次性临时目录（独立 studio.db + workspace），
 * 必须先于任何 src 动态 import。零网络、零计费：全局 fetch 桩拦截请求并记录 URL/方法/请求头。
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('extra-headers')

const SECTIONS = ['gate', 'image', 'chat', 'models'] as const

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-extra-headers')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const { initDb } = await import('../src/db')
  await initDb()
  const { app } = await import('../src/app')

  const jreq = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: Record<string, any> | null }> => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, any> | null }
  }

  /** 经真实写入口新建实例，返回配置 id（写侧闸顺带被走到） */
  const createConfig = async (payload: Record<string, unknown>): Promise<{ status: number; body: Record<string, any> | null; id: number }> => {
    const r = await jreq('POST', '/api/v1/api-configs', payload)
    return { status: r.status, body: r.body, id: Number(r.body?.['config']?.['id'] ?? -1) }
  }

  type Sent = { url: string; method: string; headers: Headers; body: string }
  const realFetch = globalThis.fetch

  /** 打桩全局 fetch 跑一段：记录每次外发的 URL / 方法 / 请求头 / 文本体，结束后还原 */
  const withStub = async <T>(handler: (req: Sent) => Response, fn: (sent: Sent[]) => Promise<T>): Promise<T> => {
    const sent: Sent[] = []
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const req: Sent = {
        url: String(input),
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        body: typeof init?.body === 'string' ? init.body : '',
      }
      sent.push(req)
      return handler(req)
    }) as typeof fetch
    try {
      return await fn(sent)
    } finally {
      globalThis.fetch = realFetch
    }
  }

  const jsonRes = (payload: unknown): Response => new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } })

  // ================= gate：实例 extra.headers 写侧校验 =================
  const gate = async (): Promise<void> => {
    const badValue = await createConfig({
      provider_key: 'openai_image',
      service_type: 'image',
      name: '坏头值',
      base_url: 'https://probe.invalid/v1',
      api_key: 'probe-key',
      extra: { headers: { 'X-Enable-Watermark': 0 } },
    })
    check(badValue.status === 400 && badValue.body?.['error']?.['code'] === 'bad_extra' && String(badValue.body?.['error']?.['message']).includes('字符串'), `extra.headers 值非字符串在新建时 400（${badValue.status} / ${String(badValue.body?.['error']?.['message'] ?? '').slice(0, 36)}）`)

    const badName = await createConfig({
      provider_key: 'openai_image',
      service_type: 'image',
      name: '坏头名',
      base_url: 'https://probe.invalid/v1',
      api_key: 'probe-key',
      extra: { headers: { 'Bad Name': '0' } },
    })
    check(badName.status === 400 && badName.body?.['error']?.['code'] === 'bad_extra' && String(badName.body?.['error']?.['message']).includes('键名非法'), `extra.headers 头名非法在新建时 400（${badName.status} / ${String(badName.body?.['error']?.['message'] ?? '').slice(0, 36)}）`)

    const ok = await createConfig({
      provider_key: 'openai_image',
      service_type: 'image',
      name: '合法请求头',
      base_url: 'https://probe.invalid/v1',
      api_key: 'probe-key',
      extra: { headers: { 'X-Enable-Watermark': '0' } },
    })
    check(ok.status === 201 && ok.id > 0, `合法 extra.headers 可保存（${ok.status}）`)

    const putBad = await jreq('PUT', `/api/v1/api-configs/${ok.id}`, {
      extra: { headers: { 'X-Enable-Watermark': '0\r\nInjected: 1' } },
    })
    check(putBad.status === 400 && putBad.body?.['error']?.['code'] === 'bad_extra' && String(putBad.body?.['error']?.['message']).includes('控制字符'), `更新时含控制字符的头值被 400 拒绝（${putBad.status}）`)

    const putRename = await jreq('PUT', `/api/v1/api-configs/${ok.id}`, { name: '合法请求头-改名' })
    check(putRename.status === 200, `不带 extra 的更新不被存量头配置牵连（${putRename.status}）`)
  }

  // ================= image：图像请求携带实例 extra.headers =================
  const image = async (): Promise<void> => {
    const cfg = await createConfig({
      provider_key: 'openai_image',
      service_type: 'image',
      name: '图像去水印头',
      base_url: 'https://probe.silicon.invalid/v1',
      api_key: 'probe-image-key',
      model: 'probe-image-model',
      extra: { headers: { 'X-Enable-Watermark': '0' } },
    })
    check(cfg.status === 201 && cfg.id > 0, `图像实例新建成功（${cfg.status}）`)

    const { buildImageRequest } = await import('../src/adapters/provider')
    const { adapter, request } = await buildImageRequest({
      prompt: 'a cat',
      provider: 'openai_image',
      model: 'probe-image-model',
      pin: { configId: cfg.id },
    })
    const result = await withStub(
      () => jsonRes({ data: [{ url: 'https://probe.invalid/out.png' }] }),
      async (sent) => {
        const out = await adapter.generate(request)
        return { out, sent }
      },
    )
    const first = result.sent[0]
    check(!!first && first.url === 'https://probe.silicon.invalid/v1/images/generations', `图像请求发往实例端点 /images/generations（${first?.url ?? '未外发'}）`)
    check(first?.headers.get('x-enable-watermark') === '0', `实例 extra.headers 进入图像请求头 X-Enable-Watermark: 0（实得 ${first?.headers.get('x-enable-watermark') ?? '无'}）`)
    check(first?.headers.get('authorization') === 'Bearer probe-image-key' && first?.headers.get('content-type') === 'application/json', '协议自带领 Authorization / Content-Type 头保留')
    check(result.out.kind === 'url', '图像生成结果正常返回')

    // 清空 headers 后再发：自定义头消失（排除「全局 header 泄漏」假象）
    await jreq('PUT', `/api/v1/api-configs/${cfg.id}`, { extra: {} })
    const { request: request2 } = await buildImageRequest({
      prompt: 'a cat',
      provider: 'openai_image',
      model: 'probe-image-model',
      pin: { configId: cfg.id },
    })
    await withStub(
      () => jsonRes({ data: [{ url: 'https://probe.invalid/out.png' }] }),
      async (sent) => {
        await adapter.generate(request2)
        check(sent[0]?.headers.get('x-enable-watermark') === null, '移除 extra.headers 后请求不再带自定义头')
      },
    )
  }

  // ================= chat：协议族派发 + 实例 extra 下传 =================
  const chat = async (): Promise<void> => {
    const { resolveLlmEndpoint, chatCompleteDetailed } = await import('../src/services/llm')
    const anthropicRes = (): Response => jsonRes({ content: [{ type: 'text', text: 'pong' }], usage: { input_tokens: 3, output_tokens: 2 }, stop_reason: 'end_turn' })
    const openaiRes = (): Response =>
      jsonRes({
        choices: [{ message: { content: 'pong' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      })

    // 1) anthropic_llm 默认协议族 → /messages（x-api-key 鉴权）且带实例自定义头
    const anth = await createConfig({
      provider_key: 'anthropic_llm',
      service_type: 'llm',
      name: 'Anthropic 默认协议',
      base_url: 'https://probe.anthropic.invalid/v1',
      api_key: 'probe-anth-key',
      model: 'probe-claude',
      extra: { headers: { 'X-Tenant-Trace': 'trace-anth' } },
    })
    check(anth.status === 201 && anth.id > 0, `anthropic_llm 实例新建成功（${anth.status}）`)
    const epAnth = await resolveLlmEndpoint({ providerKey: 'anthropic_llm' })
    check(epAnth.protocol === 'anthropic_compatible', `anthropic_llm 端点解析为 anthropic_compatible（实得 ${epAnth.protocol}）`)
    await withStub(anthropicRes, async (sent) => {
      const r = await chatCompleteDetailed([{ role: 'user', content: 'ping' }], epAnth)
      const req = sent[0]
      check(r.content === 'pong', 'Anthropic 协议补全返回正文')
      check(req?.url === 'https://probe.anthropic.invalid/v1/messages', `请求打到 /messages（${req?.url ?? '未外发'}）`)
      check(req?.headers.get('x-api-key') === 'probe-anth-key' && req?.headers.get('anthropic-version') === '2023-06-01', 'Anthropic 协议自带 x-api-key / anthropic-version 头')
      check(req?.headers.get('x-tenant-trace') === 'trace-anth', '对话请求携带实例 extra.headers')
    })

    // 2) openai_llm 实例用 extra.chat_protocol 显式切到 Anthropic 兼容协议
    const gw = await createConfig({
      provider_key: 'openai_llm',
      service_type: 'llm',
      name: '网关显式切协议',
      base_url: 'https://probe.gateway.invalid/v1',
      api_key: 'probe-gw-key',
      model: 'probe-gw-model',
      extra: { chat_protocol: 'anthropic_compatible', headers: { 'X-Tenant-Trace': 'trace-gw' } },
    })
    check(gw.status === 201 && gw.id > 0, `openai_llm 实例新建成功（${gw.status}）`)
    const epGw = await resolveLlmEndpoint({ providerKey: 'openai_llm' })
    check(epGw.protocol === 'anthropic_compatible', 'extra.chat_protocol 覆盖默认协议族')
    await withStub(anthropicRes, async (sent) => {
      await chatCompleteDetailed([{ role: 'user', content: 'ping' }], epGw)
      check(sent[0]?.url === 'https://probe.gateway.invalid/v1/messages' && sent[0]?.headers.get('x-tenant-trace') === 'trace-gw', `显式协议族生效并携带自定义头（${sent[0]?.url ?? '未外发'}）`)
    })

    // 3) 未声明协议的普通供应商实例 → 仍走 openai_compatible /chat/completions（既有行为不变）
    const ds = await createConfig({
      provider_key: 'deepseek_llm',
      service_type: 'llm',
      name: '默认 OpenAI 兼容',
      base_url: 'https://probe.deepseek.invalid/v1',
      api_key: 'probe-ds-key',
      model: 'probe-ds-model',
      extra: { headers: { 'X-Tenant-Trace': 'trace-ds' } },
    })
    check(ds.status === 201 && ds.id > 0, `deepseek_llm 实例新建成功（${ds.status}）`)
    const epDs = await resolveLlmEndpoint({ providerKey: 'deepseek_llm' })
    check(epDs.protocol === 'openai_compatible', `未声明协议时解析为 openai_compatible（实得 ${epDs.protocol}）`)
    await withStub(openaiRes, async (sent) => {
      await chatCompleteDetailed([{ role: 'user', content: 'ping' }], epDs)
      check(sent[0]?.url === 'https://probe.deepseek.invalid/v1/chat/completions' && sent[0]?.headers.get('authorization') === 'Bearer probe-ds-key' && sent[0]?.headers.get('x-tenant-trace') === 'trace-ds', `默认协议族保持 /chat/completions 且带自定义头（${sent[0]?.url ?? '未外发'}）`)
    })

    // 4) 非法 chat_protocol：写侧保存即 400；绕过写入口直插的存量行在端点解析时本地报错、零外发
    const badWrite = await createConfig({
      provider_key: 'minimax_llm',
      service_type: 'llm',
      name: '非法协议值',
      base_url: 'https://probe.minimax.invalid/v1',
      api_key: 'probe-mm-key',
      model: 'probe-mm-model',
      extra: { chat_protocol: 'no_such_protocol' },
    })
    check(badWrite.status === 400 && badWrite.body?.['error']?.['code'] === 'bad_extra' && String(badWrite.body?.['error']?.['message']).includes('no_such_protocol'), `非法 chat_protocol 写侧 400（${badWrite.status} / ${String(badWrite.body?.['error']?.['message'] ?? '').slice(0, 36)}）`)
    const { db } = await import('../src/db')
    const { apiConfigs } = await import('../src/db/schema')
    const now = Date.now()
    await db.insert(apiConfigs).values({
      name: '存量非法协议行',
      providerKey: 'minimax_llm',
      serviceType: 'llm',
      apiKeyRef: 'env:PROBE_EXTRA_HEADERS_KEY',
      baseUrl: 'https://probe.minimax.invalid/v1',
      model: 'probe-mm-model',
      extra: JSON.stringify({ chat_protocol: 'no_such_protocol' }),
      pricing: '{}',
      isActive: 1,
      isDefault: 0,
      priority: 0,
      createdAt: now,
      updatedAt: now,
    } as never)
    let errMsg = ''
    await withStub(jsonRes, async (sent) => {
      try {
        await resolveLlmEndpoint({ providerKey: 'minimax_llm' })
      } catch (err) {
        errMsg = err instanceof Error ? err.message : String(err)
      }
      check(sent.length === 0, '非法协议值在解析阶段零外发')
    })
    check(errMsg.includes('协议') && errMsg.includes('no_such_protocol'), `存量非法 chat_protocol 在发请求前本地报错：${errMsg.slice(0, 60)}`)
  }

  // ================= models：在线列模型携带 extra.headers =================
  const models = async (): Promise<void> => {
    const cfg = await createConfig({
      provider_key: 'openai_image',
      service_type: 'image',
      name: '列模型自定义头',
      base_url: 'https://probe.models.invalid/v1',
      api_key: 'probe-models-key',
      extra: { headers: { 'X-Tenant-Trace': 'trace-models' } },
    })
    check(cfg.status === 201 && cfg.id > 0, `列模型用实例新建成功（${cfg.status}）`)

    const r = await withStub(
      (req) => (req.url.endsWith('/models') ? jsonRes({ data: [{ id: 'probe-model-a' }] }) : jsonRes({})),
      async (sent) => {
        const res = await jreq('POST', '/api/v1/api-configs/fetch-models', { provider_key: 'openai_image', config_id: cfg.id })
        return { res, sent }
      },
    )
    const modelIds = (r.res.body?.['models'] ?? []).map((m: { id?: string }) => m.id)
    check(r.res.status === 200 && modelIds.includes('probe-model-a'), `在线模型目录拉取成功（${modelIds.join(' / ') || '空'}）`)
    check(r.sent[0]?.url === 'https://probe.models.invalid/v1/models' && r.sent[0]?.headers.get('x-tenant-trace') === 'trace-models' && r.sent[0]?.headers.get('authorization') === 'Bearer probe-models-key', `列模型请求携带实例 extra.headers（${r.sent[0]?.url ?? '未外发'}）`)
  }

  const runners = { gate, image, chat, models }
  await runSections({
    log,
    title: 'extra.headers / chat 协议族接线',
    checker,
    sections: [...SECTIONS],
    runners,
    cleanup: envCleanup,
  })
}

void main()
