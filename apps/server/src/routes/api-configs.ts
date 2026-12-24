import { Hono } from 'hono'
import { and, asc, count, desc, eq, inArray, ne } from 'drizzle-orm'
import { db } from '../db'
import { apiConfigs, apiProviders, vendorCredentials } from '../db/schema'
import { deleteSecret, resolveApiKey, writeSecret } from '../services/secrets'
import { assertBudgetAllows, GLOBAL_ONLY_PROJECT_ID } from '../services/budget'
import { recordUsage } from '../services/usage'
import { vendorPriorityRank } from '../db/seed'
import { providerDefaultUrl } from '../services/llm'
import { CAPS_RESOLUTIONS, resolveVideoCaps, resolveVideoResolutionConsumption } from '../adapters/video-capabilities'
import { resolveModelPricing, type PricingServiceType } from '../adapters/pricing-capabilities'
// 连通测试用例 + 模型目录拉取直连 kit（协议实现与用例服务已抽包，adapters/ 下不再有对应实现文件）
import { extraHeaders, fetchModelList, listMusicAdapterKeys, resolveChatProtocol, resolveExtraSchema, testConnection } from '@agencys/ai-provider-kit'
import { defaultTtsModel, resolveTtsVoice, synthSpeech } from '../services/tts'
import { gatewayVoiceRetirementMessage, overlayGatewayVoiceSchema } from '../adapters/gateway-voice-catalog'
import { creationInputExtraIssues, markEmotionFieldsAsChannelFacts, markVoiceFieldAsFallback, pruneCreationInputFields } from '../adapters/instance-extra-policy'
import { withAudioCapsField } from '../adapters/audio-select'
import { modelRetirementNotice, modelRetirementStatus } from '../adapters/model-retirement'
import { modelExecutability } from '../adapters/model-executability'
import { videoCapsDeclarationIssues } from '../services/creation-chat/preflight'
import { HttpError, h, idParam, notFound } from './helpers'
import { parseJsonColumn } from '../services/json-column'

export const apiRoutes = new Hono()

const SERVICE_TYPES = ['llm', 'image', 'video', 'audio', 'music']

/**
 * JSON 对象入参校验（extra / pricing 共用）：只收「扁平 JSON 对象」，数组与标量一律 400。
 *
 * 为何不容错：这两个列的读侧恒按 `Record<string, unknown>` 取键（extra 的 voice / emotion_param /
 * caps，pricing 的服务类型分组）。塞进数组或字符串不会当场报错，只会在执行期静默丢参数——
 * 配置面错误必须在入口可见，而非生成时表现为「参数没生效」。
 *
 * 返回 null = 请求未带该键（PUT 的「不改」语义）；显式 null 视为清空（落 `'{}'`）。
 */
function jsonObjectField(body: Record<string, unknown>, key: string): string | null {
  const v = body[key]
  if (v === undefined) return null
  if (v === null) return '{}'
  if (Array.isArray(v) || typeof v !== 'object') throw new HttpError(400, `bad_${key}`, `${key} 需为 JSON 对象`)
  return JSON.stringify(v)
}

/**
 * 创作输入键（参考素材 / 原声 / 水印）不得落进实例 extra：视频请求体以实例 extra 为底座，
 * 漏进去就等于对该实例每条生成请求静默改内容，且已经计费。判据真源在 adapters/instance-extra-policy。
 *
 * `null` = 本次请求没提交 extra（PATCH 的「不改」语义）→ 跳过：历史存量不应把无关字段的编辑锁死，
 * 但一旦提交就整份判定，用户无法靠「先存一半」绕开。
 */
function assertCreationInputExtraOrThrow(extraJson: string | null): void {
  if (extraJson === null) return
  const issues = creationInputExtraIssues(parseJsonColumn<Record<string, unknown>>(extraJson, {}))
  if (issues.length > 0) throw new HttpError(400, 'bad_extra', issues.join('；'))
}

/**
 * 实例自定义请求头（extra.headers）的写侧校验：头名非法、值非字符串或含控制字符在保存时即 400，
 * 规则复用 kit 的 extraHeaders（与发请求前同一判据），坏配置不等到执行期才把步骤打挂。
 */
function assertExtraHeadersOrThrow(extraJson: string | null): void {
  if (extraJson === null) return
  try {
    extraHeaders(parseJsonColumn<Record<string, unknown>>(extraJson, {}))
  } catch (err) {
    throw new HttpError(400, 'bad_extra', err instanceof Error ? err.message : String(err))
  }
}

/** chat 协议族（extra.chat_protocol）写侧校验：非法值保存时即 400，合法值集合取 kit 注册表 */
function assertChatProtocolOrThrow(extraJson: string | null): void {
  if (extraJson === null) return
  const extra = parseJsonColumn<Record<string, unknown>>(extraJson, {})
  const raw = typeof extra['chat_protocol'] === 'string' ? extra['chat_protocol'].trim() : ''
  if (!raw) return
  try {
    resolveChatProtocol({ protocol: raw })
  } catch (err) {
    throw new HttpError(400, 'bad_extra', err instanceof Error ? err.message : String(err))
  }
}

/**
 * 实例能力声明的写侧接线：新建与更新两个入口共用，判定本身在能力解析出口里，这里只做取数与抛错。
 * 读侧一直按 `extra.creationCapabilities` 工作，写侧过去一律放行——越界时长、绑错型号要等起 run
 * 才在预检里炸（那时规划请求可能已经计费），而「声明 model 与实例不符」连炸都不炸（静默回落背书表）。
 * 非视频实例不带这份声明，跳过。
 */
function assertVideoCapsOrThrow(serviceType: string, providerKey: string, model: unknown, extraJson: string | null): void {
  if (serviceType !== 'video') return
  const issues = videoCapsDeclarationIssues(providerKey, typeof model === 'string' ? model : null, parseJsonColumn<Record<string, unknown>>(extraJson, {})['creationCapabilities'])
  if (issues.length > 0) throw new HttpError(400, 'bad_capabilities', issues.join('；'))
}

type ApiConfigRow = typeof apiConfigs.$inferSelect
type VendorCredentialRow = typeof vendorCredentials.$inferSelect

/**
 * 配置对外视图的单一真源：GET 列表、POST 新建、PUT 更新必须返回同一形状。
 *
 * 库里是存储形态（extra / pricing 为 JSON 字符串，is_default / is_active 为 0|1），对外是 API 形态
 * （对象、布尔、密钥脱敏）。写接口若直接回 DB 行，前端按 `ApiConfig` 声明的类型拿到的是字符串化
 * extra 与 0/1 —— 挂回列表不会报错，却会在下一次按 Record 取键时静默失效。
 */
/**
 * 型号退场标注（存量可读可解释的出口）：已停服 / 计划下线 / 命名空间未证实三态统一带日期文案，
 * 健康与无关型号为 null。判定真源在 adapters/model-retirement，此处只做呈现，不立判据。
 */
function retirementView(model: string | null) {
  const status = modelRetirementStatus(model)
  if (!status) return null
  return { status, notice: modelRetirementNotice(model) }
}

function configView(r: ApiConfigRow, cred: VendorCredentialRow | null = null) {
  return {
    id: r.id,
    providerKey: r.providerKey,
    serviceType: r.serviceType,
    credentialId: r.credentialId,
    credentialVendor: cred?.vendor ?? null,
    credentialName: cred?.name ?? null,
    name: r.name,
    baseUrl: r.baseUrl,
    apiKeyRef: r.apiKeyRef,
    apiKeyMasked: maskKey(cred ? resolveApiKey(cred.apiKeyRef) : resolveApiKey(r.apiKeyRef)),
    model: r.model,
    retirement: retirementView(r.model),
    executability: modelExecutability(r.serviceType, r.providerKey, r.model),
    extra: parseJsonColumn(r.extra, {}),
    pricing: parseJsonColumn(r.pricing, {}),
    priority: r.priority,
    isDefault: r.isDefault === 1,
    isActive: r.isActive === 1,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }
}

/** 单条视图：按 credentialId 补查凭证（写接口只影响一行，无需像列表那样批量查） */
async function configViewById(r: ApiConfigRow) {
  const credRows = r.credentialId != null
    ? await db.select().from(vendorCredentials).where(eq(vendorCredentials.id, r.credentialId)).limit(1)
    : []
  return configView(r, credRows[0] ?? null)
}

/**
 * 提供零计费连通探针的视频供应商（其余视频供应商如 minimax_video 仅能用真实 run 验证）。
 * /api-providers 的 testable 能力位与下方 /:id/test 视频分支的探针路由共用，需两处同步维护。
 */
const TESTABLE_VIDEO_PROVIDER_KEYS = new Set([
  'aliyun_bailian_video',
  'volcengine_video',
  // 本地轨视频：适配器已实现零成本 probe()（LocalAI GET /v1/models / ComfyUI GET /system_stats）
  'localai_video',
  'comfyui_video',
])

/** 实例是否支持「测试连接」：llm/image/audio/music 恒可（走真实最小生成/合成 ping，music 覆盖面 = kit 音乐注册表已接入供应商）；video 仅上表探针供应商。 */
const TESTABLE_MUSIC_PROVIDER_KEYS = new Set(listMusicAdapterKeys())
function isConfigTestable(serviceType: string, providerKey: string): boolean {
  if (serviceType === 'video') return TESTABLE_VIDEO_PROVIDER_KEYS.has(providerKey)
  if (serviceType === 'music') return TESTABLE_MUSIC_PROVIDER_KEYS.has(providerKey)
  return true
}

// GET /api-providers —— 供应商目录（预置 + 已建 config 关联态；火山方舟/阿里千问优先展示，其余保持原序）
apiRoutes.get('/api-providers', h(async (c) => {
  const providerRows = await db.select().from(apiProviders).orderBy(asc(apiProviders.serviceType), asc(apiProviders.key))
  const providers = providerRows.sort((a, b) => vendorPriorityRank(a.vendor) - vendorPriorityRank(b.vendor))
  const configs = await db.select().from(apiConfigs)
  const byProvider = new Map<string, typeof configs[number][]>()
  for (const cfg of configs) {
    const list = byProvider.get(cfg.providerKey) ?? []
    list.push(cfg)
    byProvider.set(cfg.providerKey, list)
  }
  return c.json({
    items: providers.map((p) => ({
      key: p.key,
      name: p.name,
      serviceType: p.serviceType,
      vendor: p.vendor,
      description: p.description,
      defaultUrl: p.defaultUrl,
      presetModels: parseJsonColumn(p.presetModels, []),
      isActive: p.isActive === 1,
      testable: isConfigTestable(p.serviceType, p.key),
      configs: (byProvider.get(p.key) ?? []).map((cfg) => ({
        id: cfg.id,
        name: cfg.name,
        serviceType: cfg.serviceType,
        model: cfg.model,
        credentialId: cfg.credentialId,
        isDefault: cfg.isDefault === 1,
        isActive: cfg.isActive === 1,
        executability: modelExecutability(cfg.serviceType, cfg.providerKey, cfg.model),
      })),
    })),
  })
}))

// GET /api-configs —— 配置列表（key 脱敏：仅尾 4 位）
apiRoutes.get('/api-configs', h(async (c) => {
  const rows = await db.select().from(apiConfigs).orderBy(asc(apiConfigs.serviceType), desc(apiConfigs.isDefault), asc(apiConfigs.priority))
  // 批量查询关联凭证信息
  const credIds = [...new Set(rows.map((r) => r.credentialId).filter((id): id is number => id != null))]
  const creds = credIds.length > 0
    ? await db.select().from(vendorCredentials).where(inArray(vendorCredentials.id, credIds))
    : []
  const credMap = new Map(creds.map((cr) => [cr.id, cr]))
  return c.json({
    items: rows.map((r) => configView(r, r.credentialId != null ? credMap.get(r.credentialId) ?? null : null)),
  })
}))

// POST /api-configs —— 新建配置 {provider_key, service_type, name, credential_id?, base_url?, api_key?, api_key_ref?, model?, extra?, pricing?, is_default?}
apiRoutes.post('/api-configs', h(async (c) => {
  const body = await c.req.json().catch(() => { throw new HttpError(400, 'bad_json', '请求体非合法 JSON') })
  const providerKey = body['provider_key']
  const serviceType = body['service_type']
  const name = body['name']
  if (typeof providerKey !== 'string' || !providerKey) throw new HttpError(400, 'bad_provider', 'provider_key 必填')
  if (!SERVICE_TYPES.includes(serviceType as string)) throw new HttpError(400, 'bad_type', `service_type 需为 ${SERVICE_TYPES.join('|')}`)
  if (typeof name !== 'string' || !name.trim()) throw new HttpError(400, 'bad_name', 'name 必填')
  const providerRows = await db.select().from(apiProviders).where(eq(apiProviders.key, providerKey)).limit(1)
  if (!providerRows[0]) throw new HttpError(400, 'bad_provider', `供应商 ${providerKey} 不存在`)
  // 新建拒绝闸：未退场但适配器不支持的型号族（如火山视频 1.x）与已下线型号一律在入口响亮拒绝；
  // 判定统一走 model-executability 单一真源（退场表 + 适配器支持面）。
  const modelEx = modelExecutability(serviceType as string, providerKey, typeof body['model'] === 'string' ? body['model'] : null)
  if (modelEx.code === 'model_retired') throw new HttpError(400, 'model_retired', `已下线型号拒绝新建：${modelEx.message}`)
  if (!modelEx.executable) throw new HttpError(400, 'model_unsupported', `型号不受该供应商适配器支持，拒绝新建：${modelEx.message}`)
  const extraJson = jsonObjectField(body, 'extra')
  assertCreationInputExtraOrThrow(extraJson)
  assertExtraHeadersOrThrow(extraJson)
  assertChatProtocolOrThrow(extraJson)
  assertVideoCapsOrThrow(serviceType as string, providerKey, body['model'], extraJson)

  // credential_id 优先；否则回退到 per-instance key 逻辑
  const credentialId = typeof body['credential_id'] === 'number' ? body['credential_id'] : null
  let apiKeyRef = 'local'
  let pendingApiKey: string | null = null
  if (!credentialId) {
    // 无凭证关联：api_key 明文留到插入后按「实例 id 专属槽」写入（见下），避免同供应商多实例互相覆盖
    if (body['api_key'] !== undefined) {
      if (typeof body['api_key'] !== 'string' || !body['api_key']) throw new HttpError(400, 'bad_key', 'api_key 非法')
      pendingApiKey = body['api_key']
    } else if (typeof body['api_key_ref'] === 'string' && body['api_key_ref']) {
      apiKeyRef = body['api_key_ref']
    }
  }
  const t = Date.now()
  const row = await db
    .insert(apiConfigs)
    .values({
      providerKey,
      serviceType,
      credentialId,
      name: name.trim(),
      baseUrl: typeof body['base_url'] === 'string' && body['base_url'] ? body['base_url'] : null,
      apiKeyRef,
      model: typeof body['model'] === 'string' ? body['model'] : null,
      extra: extraJson ?? '{}',
      pricing: jsonObjectField(body, 'pricing') ?? '{}',
      priority: typeof body['priority'] === 'number' ? body['priority'] : 0,
      isDefault: body['is_default'] === true ? 1 : 0,
      isActive: 1,
      createdAt: t,
      updatedAt: t,
    })
    .returning()
  // 实例级明文 Key：取得自增 id 后写入 id 专属密钥槽并回填 ref（同供应商多实例互不覆盖）
  const created = row[0]
  if (created && pendingApiKey) {
    const ref = `local:cfg:${serviceType}:${providerKey}:${created.id}`
    writeSecret(ref, pendingApiKey)
    await db.update(apiConfigs).set({ apiKeyRef: ref, updatedAt: Date.now() }).where(eq(apiConfigs.id, created.id))
    created.apiKeyRef = ref
  }
  if (created?.isDefault === 1) await clearOtherDefaults(created.id, serviceType as string)
  // 与 GET 列表同形状（extra/pricing 已解析、布尔位已转换、密钥已脱敏），避免调用方挂回列表后静默失效
  return c.json({ config: created ? await configViewById(created) : null }, 201)
}))

// POST /api-configs/fetch-models —— 在线拉取供应商可用模型目录（协议分派与预置回退由 kit services/fetch-models 承担）
// body: { provider_key, base_url?, api_key?, config_id?, credential_id? }
// 端点/密钥优先级：显式传参 > 编辑实例存量（config_id）> 凭证（credential_id）> 目录 defaultUrl。零写库。
apiRoutes.post('/api-configs/fetch-models', h(async (c) => {
  const body = await c.req.json().catch(() => { throw new HttpError(400, 'bad_json', '请求体非合法 JSON') })
  const providerKey = body['provider_key']
  if (typeof providerKey !== 'string' || !providerKey) throw new HttpError(400, 'bad_provider', 'provider_key 必填')
  const providerRows = await db.select().from(apiProviders).where(eq(apiProviders.key, providerKey)).limit(1)
  const provider = providerRows[0]
  if (!provider) throw new HttpError(400, 'bad_provider', `供应商 ${providerKey} 不存在`)
  const preset = (parseJsonColumn(provider.presetModels, []) as unknown[]).filter(
    (m): m is string => typeof m === 'string' && !!m,
  )

  // 端点/密钥优先级：显式传参 > 编辑实例存量（config_id）> 凭证（credential_id）> 目录 defaultUrl
  let baseUrl = typeof body['base_url'] === 'string' && body['base_url'].trim() ? body['base_url'].trim() : ''
  let apiKey = typeof body['api_key'] === 'string' && body['api_key'].trim() ? body['api_key'].trim() : ''
  // 实例扩展参数（自定义请求头 headers 等）：显式对象 > 编辑实例存量（kit 列模型按 extra.headers 合并请求头）
  let extra: Record<string, unknown> | undefined =
    body['extra'] && typeof body['extra'] === 'object' && !Array.isArray(body['extra'])
      ? (body['extra'] as Record<string, unknown>)
      : undefined
  const configId = typeof body['config_id'] === 'number' ? body['config_id'] : null
  if (configId !== null) {
    const cfgRows = await db.select().from(apiConfigs).where(eq(apiConfigs.id, configId)).limit(1)
    const cfg = cfgRows[0]
    if (cfg) {
      // 密钥/端点解析须凭证感知：共享凭证场景下实例 apiKeyRef 可能仍为 'local'（无 Key），
      // 真实密钥存于 vendor_credentials.apiKeyRef —— 与连通测试 resolveConfigApiKey 同源，
      // 否则在线拉取会漏掉 Authorization 头导致 401（如阿里千问 compatible-mode）。
      if (!apiKey) apiKey = await resolveConfigApiKey(cfg)
      if (!baseUrl) baseUrl = await resolveConfigBaseUrl(cfg)
      if (!extra) extra = parseJsonColumn<Record<string, unknown>>(cfg.extra, {})
    }
  }
  // 新建实例尚未落库（无 config_id）：Key 存于前端所选供应商凭证 → 直接按 credential_id 解析。
  const credentialId = typeof body['credential_id'] === 'number' ? body['credential_id'] : null
  if (credentialId !== null && (!apiKey || !baseUrl)) {
    const credRows = await db.select().from(vendorCredentials).where(eq(vendorCredentials.id, credentialId)).limit(1)
    const cred = credRows[0]
    if (cred) {
      if (!apiKey) apiKey = resolveApiKey(cred.apiKeyRef) || ''
      if (!baseUrl) baseUrl = cred.baseUrl?.trim() ?? ''
    }
  }
  if (!baseUrl) baseUrl = provider.defaultUrl?.trim() ?? ''

  // 协议分派（DashScope 原生 / OpenAI 兼容）+ 归一 + 预置回退 + 排序上限：交由 kit fetchModelList 服务
  const result = await fetchModelList({
    providerKey,
    serviceType: provider.serviceType,
    baseUrl,
    apiKey,
    presetModels: preset,
    ...(extra ? { extra } : {}),
  })
  return c.json(result)
}))

// GET /api-configs/video-caps?provider_key=&model= —— 视频模型能力单一真源表只读查询
// 命中：{ supported:true, caps }（前端据此自动背书、去「已核实」勾选）；未命中：{ supported:false }（回退手填声明）。
// 两分支都带 resolutionDomain / resolutionConsumption：前端档位下拉与占位文案据此派生，不再各抄一份档名数组
// （域是值域常量，与「该型号是否已背书」无关，未命中时同样要能渲染合法档）。
apiRoutes.get('/api-configs/video-caps', h(async (c) => {
  const providerKey = c.req.query('provider_key') ?? ''
  const model = c.req.query('model') ?? ''
  if (!providerKey) throw new HttpError(400, 'bad_provider', 'provider_key 必填')
  const domain = { resolutionDomain: [...CAPS_RESOLUTIONS], resolutionConsumption: resolveVideoResolutionConsumption(providerKey) }
  const caps = resolveVideoCaps(providerKey, model)
  if (!caps) return c.json({ supported: false, providerKey, model, ...domain })
  return c.json({ supported: true, providerKey, model, caps, ...domain })
}))

// GET /api-configs/extra-schema?provider_key=&service_type=&model= —— 扩展参数单一真源只读查询
// 返回该实例可结构化配置的扩展参数清单（前端据此动态渲染表单，替代裸 JSON 天书框）。零网络、零计费、零写库。
// 可选 model：命中逐模型 profile 时返回模型级候选/默认；不传或未命中回落 provider 级（旧调用行为不变）。
// audio 通道在出口叠加宿主网关声线目录（adapters/gateway-voice-catalog），kit 的 provider 级 alloy 假默认不得进网关型号表单；
// 同一出口给「音色」补写它在声线优先链里的位置——实例值是末级缺省，不写明就会被读成配音的决定点；
// 情绪两项在同一出口改写成通道事实措辞（协议字段名 / 网关默认映射），具体情绪由创作时的台词提示决定；
// 并补上音频能力声明 audio_caps（声明档写面，推断不出用途的型号靠它入选配音池）。
// 出口再按层级过滤：kit 目录登记的是「端点真实能力」，其中参考素材 / 原声 / 水印属创作输入，
// 摆进模型实例表单就是引导用户给每条生成请求埋一份静默改内容的参数（写侧同一判据硬拒）。
apiRoutes.get('/api-configs/extra-schema', h(async (c) => {
  const providerKey = c.req.query('provider_key') ?? ''
  const serviceType = c.req.query('service_type') ?? ''
  const model = c.req.query('model') ?? ''
  if (!providerKey || !serviceType) throw new HttpError(400, 'bad_provider', 'provider_key 与 service_type 必填')
  let fields = resolveExtraSchema(providerKey, serviceType, model || undefined)
  if (serviceType === 'audio') {
    fields = withAudioCapsField(markEmotionFieldsAsChannelFacts(markVoiceFieldAsFallback(overlayGatewayVoiceSchema(fields, model || undefined))))
  }
  fields = pruneCreationInputFields(fields)
  return c.json({ providerKey, serviceType, fields })
}))

// GET /api-configs/model-suggest?provider_key=&model=&service_type= —— 选中即生成：跨通道 Tier A 只读建议
// 命中任一即 supported:true：参考定价（全通道，resolveModelPricing）+ 视频能力档位（复用）+ 默认通道建议（该类型当前无实例）。
// 三者皆无 → { supported:false }（前端全手填）。只读、零网络、零计费、零写库；不改事后计价口径。
apiRoutes.get('/api-configs/model-suggest', h(async (c) => {
  const providerKey = c.req.query('provider_key') ?? ''
  const model = c.req.query('model') ?? ''
  const serviceType = c.req.query('service_type') ?? ''
  if (!providerKey) throw new HttpError(400, 'bad_provider', 'provider_key 必填')
  if (!SERVICE_TYPES.includes(serviceType)) throw new HttpError(400, 'bad_type', `service_type 需为 ${SERVICE_TYPES.join('|')}`)
  const pricing = resolveModelPricing(serviceType as PricingServiceType, providerKey, model)
  const caps = serviceType === 'video' ? resolveVideoCaps(providerKey, model) : null
  const cnt = await db.select({ n: count() }).from(apiConfigs).where(eq(apiConfigs.serviceType, serviceType))
  const suggestDefault = (cnt[0]?.n ?? 0) === 0
  const supported = !!pricing || !!caps || suggestDefault
  const res: Record<string, unknown> = { supported, serviceType, providerKey, model }
  if (pricing) res.pricing = pricing
  if (caps) res.caps = caps
  if (suggestDefault) res.suggestDefault = true
  return c.json(res)
}))

// PUT /api-configs/:id —— 更新（同字段；api_key 传明文则覆盖；credential_id / pricing 可更新）
apiRoutes.put('/api-configs/:id', h(async (c) => {
  const id = idParam(c)
  const rows = await db.select().from(apiConfigs).where(eq(apiConfigs.id, id)).limit(1)
  const cfg = rows[0]
  if (!cfg) return notFound(c, `配置 ${id}`)
  const body = await c.req.json().catch(() => { throw new HttpError(400, 'bad_json', '请求体非合法 JSON') })
  const patch: Record<string, unknown> = { updatedAt: Date.now() }
  if (body['name'] !== undefined) {
    if (typeof body['name'] !== 'string' || !body['name'].trim()) throw new HttpError(400, 'bad_name', 'name 非法')
    patch['name'] = body['name'].trim()
  }
  if (body['base_url'] !== undefined) patch['baseUrl'] = body['base_url'] ? String(body['base_url']) : null
  if (body['model'] !== undefined) {
    const newModel = body['model'] ? String(body['model']) : null
    // 改选拒绝闸：把型号改成已下线或适配器不支持族才拦；与原值相同的重写（保存其它字段顺带回传）
    // 不锁编辑——存量行必须保持可读可改，不可执行标注在返回视图里如实呈现。
    if (newModel && newModel !== cfg.model) {
      const ex = modelExecutability(cfg.serviceType, cfg.providerKey, newModel)
      if (ex.code === 'model_retired') throw new HttpError(400, 'model_retired', `改选已下线型号被拒绝：${ex.message}`)
      if (!ex.executable) throw new HttpError(400, 'model_unsupported', `改选型号不受该供应商适配器支持，已拒绝：${ex.message}`)
    }
    patch['model'] = newModel
  }
  const extraPatch = jsonObjectField(body, 'extra')
  assertCreationInputExtraOrThrow(extraPatch)
  assertExtraHeadersOrThrow(extraPatch)
  assertChatProtocolOrThrow(extraPatch)
  if (extraPatch !== null) patch['extra'] = extraPatch
  // 声明闸在 extra 与 model 都定下来之后跑：只改型号也可能让原声明失效（声明按 model 精确匹配才生效）
  if (extraPatch !== null || body['model'] !== undefined) {
    assertVideoCapsOrThrow(cfg.serviceType, cfg.providerKey, (patch['model'] as string | null | undefined) ?? cfg.model, extraPatch !== null ? extraPatch : cfg.extra)
  }
  const pricingPatch = jsonObjectField(body, 'pricing')
  if (pricingPatch !== null) patch['pricing'] = pricingPatch
  if (body['priority'] !== undefined) patch['priority'] = Number(body['priority']) || 0
  if (body['is_default'] !== undefined) patch['isDefault'] = body['is_default'] === true ? 1 : 0
  if (body['is_active'] !== undefined) patch['isActive'] = body['is_active'] === true ? 1 : 0
  if (body['credential_id'] !== undefined) patch['credentialId'] = typeof body['credential_id'] === 'number' ? body['credential_id'] : null
  if (body['api_key'] !== undefined) {
    if (typeof body['api_key'] !== 'string' || !body['api_key']) throw new HttpError(400, 'bad_key', 'api_key 非法')
    // 实例级独立 Key 按 id 专属槽存储，避免同供应商多实例互相覆盖
    const ref = `local:cfg:${cfg.serviceType}:${cfg.providerKey}:${id}`
    writeSecret(ref, body['api_key'])
    patch['apiKeyRef'] = ref
  }
  const updated = await db.update(apiConfigs).set(patch).where(eq(apiConfigs.id, id)).returning()
  if (updated[0]?.isDefault === 1) await clearOtherDefaults(id, cfg.serviceType)
  // 同 GET/POST 单一视图真源：PUT 的返回值也要能直接替换列表项
  return c.json({ config: updated[0] ? await configViewById(updated[0]) : null })
}))

// DELETE /api-configs/:id —— 删除
apiRoutes.delete('/api-configs/:id', h(async (c) => {
  const id = idParam(c)
  const rows = await db.select().from(apiConfigs).where(eq(apiConfigs.id, id)).limit(1)
  const cfg = rows[0]
  if (!cfg) return notFound(c, `配置 ${id}`)
  await db.delete(apiConfigs).where(eq(apiConfigs.id, id))
  // 仅回收「实例 id 专属」密钥槽；旧版共享槽可能被同供应商其它实例共用，勿删
  if (cfg.apiKeyRef === `local:cfg:${cfg.serviceType}:${cfg.providerKey}:${id}`) deleteSecret(cfg.apiKeyRef)
  return c.json({ ok: true })
}))

// POST /api-configs/:id/test —— 连通测试：chat/image/video 派发至 kit testConnection（Template Method 探针 + 最小生成）；
// audio 保留宿主 synthSpeech（覆盖 OpenAI 兼容 /audio/speech，kit 探针仅覆盖阿里/火山私有协议）
apiRoutes.post('/api-configs/:id/test', h(async (c) => {
  const id = idParam(c)
  const rows = await db.select().from(apiConfigs).where(eq(apiConfigs.id, id)).limit(1)
  const cfg = rows[0]
  if (!cfg) return notFound(c, `配置 ${id}`)
  const t0 = Date.now()
  // 密钥/端点解析：credential 优先 fallback 实例级 apiKeyRef；baseUrl 实例 > 凭证 > 目录 defaultUrl
  const testApiKey = await resolveConfigApiKey(cfg)
  const testBaseUrl = await resolveConfigBaseUrl(cfg)
  const extra = parseJsonColumn(cfg.extra, {}) as Record<string, unknown>
  // 不可执行型号（已退场或适配器不支持该型号族）：连通测试出网前先拒，不给必然被拒的型号发探测请求。
  const execTest = modelExecutability(cfg.serviceType, cfg.providerKey, cfg.model)
  if (execTest.code === 'model_retired') throw new HttpError(400, 'model_retired', `连通测试被拒绝：${execTest.message}`)
  if (!execTest.executable) throw new HttpError(400, 'model_unsupported', `连通测试被拒绝：${execTest.message}`)

  if (cfg.serviceType === 'audio') {
    const voice = typeof extra['voice'] === 'string' && extra['voice'] ? extra['voice'] : undefined
    const testModel = cfg.model ?? (await defaultTtsModel(cfg.providerKey))
    // 退场型号在本地先拒（网关目录单点判定）：不给已停服务的型号再发一次请求
    const retired = gatewayVoiceRetirementMessage(testModel)
    if (retired) throw new HttpError(400, 'voice_retired', retired)
    // 供应商实例隶属平台而非某个项目：没有项目归属时闸走全局档（全局月度/总额照样拦得住）
    await assertBudgetAllows()
    const buf = await synthSpeech('ping', {
      providerKey: cfg.providerKey,
      baseUrl: testBaseUrl,
      apiKey: testApiKey,
      model: testModel,
      voice,
      extra,
    }, { voice, timeoutMs: 30_000 })
    // 探测同样产生真实供应商花费：按配音链同口径的字符数进台账（保留槽），否则反复连通测试永不推高花费
    await recordUsage({ projectId: GLOBAL_ONLY_PROJECT_ID, kind: 'tts', unit: 'char', quantity: 'ping'.length, provider: cfg.providerKey, model: testModel })
    // 回显按请求体实际取值：显式配置值优先；未配置时为 synthSpeech 同一来源（宿主目录按型号）解析出的默认——
    // 此前无条件回显 alloy 会在网关型号上声称一个从未发送过的音色
    const echoVoice = voice ?? resolveTtsVoice(cfg.providerKey, testModel, undefined).voice ?? null
    return c.json({ ok: true, ms: Date.now() - t0, bytes: buf.byteLength, voice: echoVoice, note: '语音合成成功（1 句，注意计费）' })
  }

  // 视频非探针供应商（如 minimax_video）无零计费探针 → 501（与 isConfigTestable 同口径，需真实 run 验证）
  if (cfg.serviceType === 'video' && !TESTABLE_VIDEO_PROVIDER_KEYS.has(cfg.providerKey)) {
    throw new HttpError(501, 'no_test', '该视频供应商暂未提供连通探针（探针需实测验证后启用），请用真实 run 验证')
  }

  // chat / image / video / music 统一派发至 kit testConnection（宿主 DB service_type 'llm' → kit 'chat' 语义）
  let serviceType: 'chat' | 'image' | 'video' | 'music'
  if (cfg.serviceType === 'llm') serviceType = 'chat'
  else if (cfg.serviceType === 'image') serviceType = 'image'
  else if (cfg.serviceType === 'video') serviceType = 'video'
  else if (cfg.serviceType === 'music') serviceType = 'music'
  else throw new HttpError(501, 'no_test', `${cfg.serviceType} 类型暂不支持连通测试`)

  // chat 且实例未填模型 → 传目录预置首项供 kit 兑底（仍无则 kit testConnection 报错）
  let presetModels: string[] | undefined
  if (serviceType === 'chat' && !cfg.model) {
    const provRows = await db
      .select({ preset: apiProviders.presetModels })
      .from(apiProviders)
      .where(eq(apiProviders.key, cfg.providerKey))
      .limit(1)
    const presets = parseJsonColumn(provRows[0]?.preset ?? null, []) as unknown[]
    presetModels = presets.filter((m): m is string => typeof m === 'string' && !!m)
  }

  // 连通测试的「最小生成」同样计费：出网前过全局档闸（上面各 501/400 早退分支不出网，不受影响）
  // 台账豁免（有意裁定）：kit testConnection 不回传用量对象，宿主无可靠计价口径，不臆造金额入账；
  // 该站点花费不进熔断台账，靠出网点前的全局档闸与其余记账域越限联动兜底。kit 若未来透出 usage 再补记。
  await assertBudgetAllows()
  const res = await testConnection({
    serviceType,
    providerKey: cfg.providerKey,
    baseUrl: testBaseUrl,
    apiKey: testApiKey,
    model: cfg.model ?? undefined,
    extra,
    presetModels,
  })
  return c.json({ ok: res.ok, ms: res.ms ?? Date.now() - t0, note: res.note, ...res.detail })
}))

/** 密钥解析：credential 优先，fallback 到实例级 apiKeyRef */
async function resolveConfigApiKey(cfg: typeof apiConfigs.$inferSelect): Promise<string> {
  if (cfg.credentialId != null) {
    const credRows = await db.select().from(vendorCredentials).where(eq(vendorCredentials.id, cfg.credentialId)).limit(1)
    const cred = credRows[0]
    if (cred) {
      const key = resolveApiKey(cred.apiKeyRef)
      if (key) return key
    }
  }
  return resolveApiKey(cfg.apiKeyRef)
}

/** Base URL 解析：实例 > 凭证 > 目录 defaultUrl */
async function resolveConfigBaseUrl(cfg: typeof apiConfigs.$inferSelect): Promise<string> {
  if (cfg.baseUrl?.trim()) return cfg.baseUrl.trim().replace(/\/+$/, '')
  if (cfg.credentialId != null) {
    const credRows = await db.select().from(vendorCredentials).where(eq(vendorCredentials.id, cfg.credentialId)).limit(1)
    const cred = credRows[0]
    if (cred?.baseUrl?.trim()) return cred.baseUrl.trim().replace(/\/+$/, '')
  }
  return (await providerDefaultUrl(cfg.providerKey)).replace(/\/+$/, '')
}

/** is_default 唯一性：同 service_type 内其它配置清 default */
async function clearOtherDefaults(id: number, serviceType: string): Promise<void> {
  await db
    .update(apiConfigs)
    .set({ isDefault: 0, updatedAt: Date.now() })
    .where(and(eq(apiConfigs.serviceType, serviceType), ne(apiConfigs.id, id)))
}

function maskKey(key: string): string {
  if (!key) return ''
  if (key.length <= 4) return '****'
  return `****${key.slice(-4)}`
}

