import { Hono } from 'hono'
import { asc, eq } from 'drizzle-orm'
import { db } from '../db'
import { apiConfigs, apiProviders, vendorCredentials } from '../db/schema'
import { resolveApiKey, writeSecret, deleteSecret } from '../services/secrets'
import { vendorPriorityRank, SEED_VENDOR_KEYS } from '../db/seed'
import { HttpError, h, idParam, notFound } from './helpers'
import { parseJsonColumn } from '../services/json-column'
import { balanceCapabilities, fetchBalance, type BalanceAmount, type BalanceCapability, type BalanceKind, type BalanceReading } from '../adapters/balance'

export const vendorRoutes = new Hono()

// GET /vendor-credentials —— 列出在用密钥保管条目（Key 脱敏 + 关联实例数 + source 内置/自建）；
// 火山方舟/阿里千问优先展示，其余按名称原序；用户在页面删除过的内置条目（软删 isActive=0）不展示
vendorRoutes.get('/vendor-credentials', h(async (c) => {
  const credRows = (await db.select().from(vendorCredentials).orderBy(asc(vendorCredentials.name)))
    .filter((r) => r.isActive === 1)
  const rows = credRows.sort((a, b) => vendorPriorityRank(a.vendor) - vendorPriorityRank(b.vendor))
  const configs = await db.select({ id: apiConfigs.id, credentialId: apiConfigs.credentialId }).from(apiConfigs)
  const countByCredential = new Map<number, number>()
  for (const cfg of configs) {
    if (cfg.credentialId != null) {
      countByCredential.set(cfg.credentialId, (countByCredential.get(cfg.credentialId) ?? 0) + 1)
    }
  }
  return c.json({
    items: rows.map((r) => ({
      id: r.id,
      vendor: r.vendor,
      name: r.name,
      baseUrl: r.baseUrl,
      apiKeyMasked: maskKey(resolveApiKey(r.apiKeyRef)),
      hasKey: !!resolveApiKey(r.apiKeyRef),
      extra: parseJsonColumn(r.extra, {}),
      isActive: r.isActive === 1,
      source: SEED_VENDOR_KEYS.has(r.vendor) ? 'seed' : 'user',
      configCount: countByCredential.get(r.id) ?? 0,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    })),
  })
}))

// POST /vendor-credentials —— 新建/更新密钥保管条目 {vendor, name?, api_key?, base_url?, extra?}
// vendor 已存在时视为更新（幂等 upsert 语义；命中软删行则复活）
vendorRoutes.post('/vendor-credentials', h(async (c) => {
  const body = await c.req.json().catch(() => { throw new HttpError(400, 'bad_json', '请求体非合法 JSON') })
  const vendor = body['vendor']
  if (typeof vendor !== 'string' || !vendor.trim()) throw new HttpError(400, 'bad_vendor', 'vendor 必填')
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/i.test(vendor.trim())) {
    throw new HttpError(400, 'bad_vendor', 'vendor 仅允许字母/数字/下划线/连字符，1–32 位')
  }
  const name = typeof body['name'] === 'string' && body['name'].trim() ? body['name'].trim() : vendor

  // 检查是否已存在
  const existing = await db.select().from(vendorCredentials).where(eq(vendorCredentials.vendor, vendor)).limit(1)
  if (existing[0]) {
    // 已存在 → 走更新逻辑（若曾被页面删除则复活）
    return await updateCredential(c, existing[0]!.id, body, true)
  }

  // 新建
  let apiKeyRef = 'local'
  if (body['api_key'] !== undefined) {
    if (typeof body['api_key'] !== 'string' || !body['api_key']) throw new HttpError(400, 'bad_key', 'api_key 非法')
    const ref = `local:vendor:${vendor}`
    writeSecret(ref, body['api_key'])
    apiKeyRef = ref
  }
  const t = Date.now()
  const row = await db.insert(vendorCredentials).values({
    vendor,
    name,
    apiKeyRef,
    baseUrl: typeof body['base_url'] === 'string' && body['base_url'] ? body['base_url'] : null,
    extra: body['extra'] && typeof body['extra'] === 'object' ? JSON.stringify(body['extra']) : '{}',
    isActive: 1,
    createdAt: t,
    updatedAt: t,
  }).returning()
  return c.json({ credential: formatCredential(row[0]!) }, 201)
}))

// PUT /vendor-credentials/:id —— 更新凭证
vendorRoutes.put('/vendor-credentials/:id', h(async (c) => {
  const id = idParam(c)
  const rows = await db.select().from(vendorCredentials).where(eq(vendorCredentials.id, id)).limit(1)
  if (!rows[0]) return notFound(c, `凭证 ${id}`)
  const body = await c.req.json().catch(() => { throw new HttpError(400, 'bad_json', '请求体非合法 JSON') })
  return await updateCredential(c, id, body)
}))

// DELETE /vendor-credentials/:id —— 删除（需检查无关联实例）。内置厂商 = 软删（isActive=0，
// 重启不被 seed 补回，同名重新添加可复活）；用户自建条目 = 物理删。两者均同步删本地密钥。
vendorRoutes.delete('/vendor-credentials/:id', h(async (c) => {
  const id = idParam(c)
  const rows = await db.select().from(vendorCredentials).where(eq(vendorCredentials.id, id)).limit(1)
  const cred = rows[0]
  if (!cred) return notFound(c, `凭证 ${id}`)
  // 检查关联实例
  const linked = await db.select({ id: apiConfigs.id }).from(apiConfigs).where(eq(apiConfigs.credentialId, id)).limit(1)
  if (linked[0]) {
    throw new HttpError(400, 'has_configs', `该凭证下还有关联实例，请先解除关联或删除实例`)
  }
  // 清理密钥
  if (cred.apiKeyRef.startsWith('local:vendor:')) {
    deleteSecret(cred.apiKeyRef)
  }
  if (SEED_VENDOR_KEYS.has(cred.vendor)) {
    await db.update(vendorCredentials)
      .set({ isActive: 0, apiKeyRef: 'local', updatedAt: Date.now() })
      .where(eq(vendorCredentials.id, id))
  } else {
    await db.delete(vendorCredentials).where(eq(vendorCredentials.id, id))
  }
  return c.json({ ok: true })
}))

// ===== 账户余额（厂商侧只读旁证；余额接口本身不计费，但出网只在显式点「查余额」时发生）=====

/**
 * 界面取舍投影：把能力矩阵的三字段（supported / implemented / authKind）折成展示态。
 * 厂商事实全部取自依赖包，宿主只决定「放按钮 / 只给说明 / 不作声」，不另立第二份名单。
 */
type BalanceSurfaceState = 'queryable' | 'needs_other_key' | 'no_api' | 'no_balance_concept' | 'unlisted'

/** authKind → 中文措辞（措辞属界面域；凭证形态这一事实由依赖包判定） */
const NEEDS_OTHER_KEY_PHRASE: Record<string, string> = {
  separate_admin_key: '官方余额接口只认厂商另发的管理类密钥，本机这把生成用密钥查不到',
  cloud_ak_sk_signed: '官方余额接口走云账号 AK/SK 签名体系，与生成用的 API 密钥不是同一把凭证',
  gateway_access_token: '网关余额接口要的是控制台系统访问令牌，不是中继用的模型 API 密钥',
  same_key: '接口口径已登记但本版依赖包尚未启用，需先在真实账号上钉住响应字段',
}

interface BalanceChannel {
  providerKey: string
  serviceType: string
  channelName: string
  /** 账户主语义：cash 是钱，resource_pack 是次数 */
  kind: BalanceKind | null
}

/** 一次出网后的对外读数（厂商原始响应不入此视图） */
interface BalanceReadingView extends BalanceChannel {
  primary: BalanceAmount | null
  amounts: BalanceAmount[]
  asOf: string
  fetchedAt: string
  source: BalanceReading['source']
  note: string
}

interface BalancePlan {
  state: BalanceSurfaceState
  reason: string
  /** 需要出网的通道；同一厂商的多个通道指向同一余额端点时已合并，state 非 queryable 则为空 */
  targets: BalanceChannel[]
}

function balanceSurfaceState(caps: BalanceCapability[]): Pick<BalancePlan, 'state' | 'reason'> {
  if (caps.some((r) => r.implemented)) return { state: 'queryable', reason: '' }
  const gated = caps.find((r) => r.supported)
  if (gated) {
    return { state: 'needs_other_key', reason: NEEDS_OTHER_KEY_PHRASE[gated.authKind] ?? '需要厂商侧另行开通的凭证' }
  }
  if (caps.length === 0) return { state: 'unlisted', reason: '该厂商标识未在供应商目录登记，无从判断有没有余额接口' }
  if (caps.every((r) => r.authKind === 'none')) {
    return { state: 'no_balance_concept', reason: '该厂商没有账户余额概念：本地自托管运行时，或读数只在厂商控制台可见' }
  }
  return { state: 'no_api', reason: '厂商未提供任何可用 API 凭证形态的余额查询接口' }
}

/**
 * 目录行按 vendor 归组：厂商→通道映射取库里的供应商目录，余额再按目录键查依赖包矩阵。
 * 去重口径用 endpointHint（矩阵里同端点的通道逐字段同文），因为可灵图像/视频共用一个账户端点，
 * 按通道各发一次只是把同一个数字问两遍。
 */
async function loadVendorChannels(): Promise<Map<string, Array<{ provider: { key: string; name: string; serviceType: string; defaultUrl: string }; cap: BalanceCapability }>>> {
  const rows = await db
    .select({ key: apiProviders.key, name: apiProviders.name, serviceType: apiProviders.serviceType, vendor: apiProviders.vendor, defaultUrl: apiProviders.defaultUrl })
    .from(apiProviders)
  const out = new Map<string, Array<{ provider: { key: string; name: string; serviceType: string; defaultUrl: string }; cap: BalanceCapability }>>()
  for (const r of rows) {
    if (!r.vendor) continue
    const list = out.get(r.vendor) ?? []
    list.push({ provider: { key: r.key, name: r.name, serviceType: r.serviceType, defaultUrl: r.defaultUrl ?? '' }, cap: balanceCapabilities(r.key) })
    out.set(r.vendor, list)
  }
  return out
}

function balancePlanFor(rows: Array<{ provider: { key: string; name: string; serviceType: string; defaultUrl: string }; cap: BalanceCapability }>): BalancePlan {
  const surface = balanceSurfaceState(rows.map((r) => r.cap))
  const targets: BalanceChannel[] = []
  const seenEndpoint = new Set<string>()
  for (const { provider, cap } of rows) {
    if (!cap.implemented) continue
    if (seenEndpoint.has(cap.endpointHint)) continue
    seenEndpoint.add(cap.endpointHint)
    targets.push({ providerKey: provider.key, serviceType: provider.serviceType, channelName: provider.name, kind: cap.kind })
  }
  return { ...surface, targets }
}

// GET /vendor-credentials/balance-capabilities —— 逐条密钥说明「能不能查余额、查得到什么语义」；纯本地读，零出网
vendorRoutes.get('/vendor-credentials/balance-capabilities', h(async (c) => {
  const channels = await loadVendorChannels()
  const creds = (await db.select().from(vendorCredentials).orderBy(asc(vendorCredentials.name))).filter((r) => r.isActive === 1)
  return c.json({
    items: creds.map((cred) => {
      const plan = balancePlanFor(channels.get(cred.vendor) ?? [])
      return {
        credentialId: cred.id,
        vendor: cred.vendor,
        name: cred.name,
        hasKey: !!resolveApiKey(cred.apiKeyRef),
        state: plan.state,
        reason: plan.reason,
        channels: plan.state === 'queryable' ? plan.targets : [],
      }
    }),
  })
}))

// POST /vendor-credentials/:id/balance —— 用该条密钥现查厂商账户余额（一次点击一轮出网，零落库、零缓存）。
// 不受预算闸拦截：预算耗尽时用户恰恰需要知道账户还剩多少，而这些端点按厂商口径不产生调用费。
vendorRoutes.post('/vendor-credentials/:id/balance', h(async (c) => {
  const id = idParam(c)
  const rows = await db.select().from(vendorCredentials).where(eq(vendorCredentials.id, id)).limit(1)
  const cred = rows[0]
  if (!cred) return notFound(c, `凭证 ${id}`)
  const byVendor = await loadVendorChannels()
  const providerByKey = new Map((byVendor.get(cred.vendor) ?? []).map((r) => [r.provider.key, r.provider]))
  const plan = balancePlanFor(byVendor.get(cred.vendor) ?? [])
  if (plan.state !== 'queryable') return c.json({ credentialId: cred.id, vendor: cred.vendor, state: plan.state, reason: plan.reason, readings: [] })

  const apiKey = resolveApiKey(cred.apiKeyRef)
  // 凭证级扩展参数同样随余额查询下传（kit 消费通用键 headers = 自定义请求头，全通道一致）
  const credExtra = parseJsonColumn<Record<string, unknown>>(cred.extra, {})
  const readings: BalanceReadingView[] = []
  for (const target of plan.targets) {
    const endpoint = await fetchBalance({
      providerKey: target.providerKey,
      baseUrl: cred.baseUrl?.trim() || providerByKey.get(target.providerKey)?.defaultUrl || '',
      apiKey,
      extra: credExtra,
    })
    readings.push({
      providerKey: endpoint.providerKey,
      serviceType: target.serviceType,
      channelName: target.channelName,
      kind: endpoint.kind ?? target.kind,
      primary: endpoint.primary,
      amounts: endpoint.amounts,
      asOf: endpoint.asOf,
      fetchedAt: endpoint.fetchedAt,
      source: endpoint.source,
      // 厂商原始响应不外传：只保留归一后的读数，避免把厂商内部字段带进界面与日志
      note: endpoint.note ?? '',
    })
  }
  return c.json({ credentialId: cred.id, vendor: cred.vendor, state: plan.state, reason: '', readings })
}))

/** 内部：更新凭证字段（revive=true 时顺带复活软删行，供 POST upsert 新建同名条目使用） */
async function updateCredential(c: any, id: number, body: Record<string, unknown>, revive = false): Promise<Response> {
  const rows = await db.select().from(vendorCredentials).where(eq(vendorCredentials.id, id)).limit(1)
  const cred = rows[0]
  if (!cred) return notFound(c, `凭证 ${id}`)
  const patch: Record<string, unknown> = { updatedAt: Date.now() }
  if (revive && cred.isActive === 0) patch['isActive'] = 1
  if (body['name'] !== undefined) {
    if (typeof body['name'] !== 'string' || !body['name'].trim()) throw new HttpError(400, 'bad_name', 'name 非法')
    patch['name'] = body['name'].trim()
  }
  if (body['base_url'] !== undefined) patch['baseUrl'] = body['base_url'] ? String(body['base_url']) : null
  if (body['extra'] !== undefined && typeof body['extra'] === 'object') patch['extra'] = JSON.stringify(body['extra'])
  if (body['is_active'] !== undefined) patch['isActive'] = body['is_active'] === true ? 1 : 0
  if (body['api_key'] !== undefined) {
    if (typeof body['api_key'] !== 'string' || !body['api_key']) throw new HttpError(400, 'bad_key', 'api_key 非法')
    const ref = `local:vendor:${cred.vendor}`
    writeSecret(ref, body['api_key'])
    patch['apiKeyRef'] = ref
  }
  const updated = await db.update(vendorCredentials).set(patch).where(eq(vendorCredentials.id, id)).returning()
  return c.json({ credential: formatCredential(updated[0]!) })
}

function formatCredential(r: typeof vendorCredentials.$inferSelect) {
  return {
    id: r.id,
    vendor: r.vendor,
    name: r.name,
    baseUrl: r.baseUrl,
    apiKeyMasked: maskKey(resolveApiKey(r.apiKeyRef)),
    hasKey: !!resolveApiKey(r.apiKeyRef),
    extra: parseJsonColumn(r.extra, {}),
    isActive: r.isActive === 1,
    source: SEED_VENDOR_KEYS.has(r.vendor) ? 'seed' : 'user',
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }
}

function maskKey(key: string): string {
  if (!key) return ''
  if (key.length <= 4) return '****'
  return `****${key.slice(-4)}`
}

