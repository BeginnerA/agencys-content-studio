/**
 * 厂商账户余额接入探针 —— 手动执行：
 *   cd apps/server && npx tsx scripts/probe-balance.ts [--section=surface|query|guard|zero-write]
 *
 * 验的是宿主接线，不是厂商解析本身：
 *   - surface：能力矩阵折成的展示态覆盖五种取值（可查 / 需另发凭证 / 无接口 / 无余额概念 / 未登记目录），
 *     同一厂商共用一个余额端点的通道只出一个查询目标（可灵图像与视频各发一次只是把同一数字问两遍）；
 *   - query：把目录端点与凭证交给依赖包后，出线 URL 取账户域、鉴权头带本机 Key、读数按槽位归一，
 *     含多币种无法判定主槽、成功信封未含资源包列表、401 三条分支；
 *   - guard：端点非法或厂商不可查时必须零出网；厂商原始响应与明文密钥都不进响应体；
 *   - zero-write：整轮查询前后库面计数不变（余额是旁证，不该成为写入方）。
 *
 * 隔离策略：isolatedEnv('balance') 一次性临时目录（独立 studio.db + secrets.json），密钥只经产品写咽喉进本机；
 * fetch 全程打桩，不发任何真实请求、不产生计费。
 * 退出码：0 = 无 FAIL；1 = 有 FAIL。断言文案内不嵌三态词元。
 */
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('balance')

const SECTIONS = ['surface', 'query', 'guard', 'zero-write'] as const

const KEY_DEEPSEEK = 'sk-probe-deepseek-4a1f9c'
const KEY_KLING = 'sk-probe-kling-7d20be'

interface Calls {
  n: number
  urls: string[]
  auths: string[]
}

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-balance')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const { app } = await import('../src/app')
  type Resp = { status: number; text: string; data: any } // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const req = async (method: string, path: string, body?: unknown): Promise<Resp> => {
    const init: RequestInit = { method }
    if (body !== undefined) {
      init.headers = { 'content-type': 'application/json' }
      init.body = JSON.stringify(body)
    }
    const res = await app.request('/api/v1' + path, init)
    const text = await res.text()
    let data: any = null // eslint-disable-next-line @typescript-eslint/no-explicit-any
    try {
      data = JSON.parse(text)
    } catch {
      /* 非 JSON 响应保留原文 */
    }
    return { status: res.status, text, data }
  }

  /** 出桩：按 URL 关键字回包，并记下线口看到的 URL 与鉴权头 */
  const installStub = (route: (url: string) => { status: number; json: unknown }): Calls => {
    const calls: Calls = { n: 0, urls: [], auths: [] }
    const real = globalThis.fetch
    ;(globalThis as { fetch: typeof fetch }).fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input)
      calls.n += 1
      calls.urls.push(url)
      // 请求头统一经 Headers 归一化读取：kit 既可能传普通对象也可能传 Headers 实例
      calls.auths.push(new Headers(init?.headers).get('authorization') ?? '')
      const r = route(url)
      return new Response(JSON.stringify(r.json), { status: r.status, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
    ;(globalThis as { __probeRealFetch?: typeof fetch }).__probeRealFetch = real
    return calls
  }
  const restoreFetch = (): void => {
    const real = (globalThis as { __probeRealFetch?: typeof fetch }).__probeRealFetch
    if (real) globalThis.fetch = real
  }

  const ids: Record<string, number> = {}
  const credId = async (vendor: string): Promise<number> => {
    if (ids[vendor]) return ids[vendor]!
    const list = await req('GET', '/vendor-credentials')
    const row = (list.data?.items as Array<{ vendor: string; id: number }>).find((x) => x.vendor === vendor)
    ids[vendor] = row?.id ?? 0
    return ids[vendor]!
  }

  const registry = async (): Promise<void> => {
    const { initDb } = await import('../src/db')
    await initDb()
    // 目录行与内置密钥条目由种子建出；本机 Key 经产品写咽喉填入（隔离库内不留真密钥）
    for (const [vendor, key] of [
      ['deepseek', KEY_DEEPSEEK],
      ['kling', KEY_KLING],
    ] as const) {
      const r = await req('POST', '/vendor-credentials', { vendor, api_key: key })
      check(r.status === 200 || r.status === 201, `前置：${vendor} 经 POST /vendor-credentials 填入本机密钥（实得 ${r.status}）`)
    }
    const gw = await req('POST', '/vendor-credentials', { vendor: 'probe-gateway', name: '自建网关', api_key: 'sk-probe-gw-1' })
    check(gw.status === 201, `前置：新建未登记目录的自建网关条目（实得 ${gw.status}）`)
  }

  const runners: Record<string, () => Promise<void>> = {
    // ================= surface：展示态投影覆盖五种取值 =================
    surface: async () => {
      const calls = installStub(() => ({ status: 599, json: { should_not_be_called: true } }))
      try {
        const r = await req('GET', '/vendor-credentials/balance-capabilities')
        check(r.status === 200, `能力面读端点 200（实得 ${r.status}）`)
        check(calls.n === 0, `能力面纯本地读，一轮零出网（实发 ${calls.n} 次）`)
        const by = new Map((r.data?.items as Array<{ vendor: string; state: string; reason: string; channels: unknown[] }>).map((x) => [x.vendor, x]))

        const ds = by.get('deepseek')
        check(ds?.state === 'queryable' && (ds.channels as unknown[]).length === 1, `DeepSeek 判为可查且出一个查询目标（实得 ${ds?.state} / ${(ds?.channels ?? []).length} 目标）`)
        check((ds?.channels as Array<{ providerKey: string; kind: string }>)[0]?.providerKey === 'deepseek_llm' && (ds?.channels as Array<{ kind: string }>)[0]?.kind === 'cash', '可查目标带出通道身份与账户语义 cash（钱）')

        const kl = by.get('kling')
        check(kl?.state === 'queryable' && (kl.channels as unknown[]).length === 1, `可灵图像与视频共用账户端点 → 合并成一个查询目标（实得 ${(kl?.channels ?? []).length} 个）`)
        check((kl?.channels as Array<{ kind: string }>)[0]?.kind === 'resource_pack', '可灵账户语义是资源包次数而非现金')

        const mm = by.get('minimax')
        check(mm?.state === 'needs_other_key' && /管理类密钥/.test(mm.reason) && (mm.channels as unknown[]).length === 0, `MiniMax 需厂商另发管理类密钥 → 不给查询按钮（实得 ${mm?.state}｜${mm?.reason}）`)
        const al = by.get('aliyun')
        check(al?.state === 'needs_other_key' && /AK\/SK/.test(al.reason), '阿里百炼走云账号签名体系 → 说明点明不是同一把凭证')

        const op = by.get('openai')
        check(op?.state === 'no_api' && (op.channels as unknown[]).length === 0, `OpenAI 无可用 API 凭证形态的余额接口 → 判为无接口（实得 ${op?.state}）`)
        const ol = by.get('ollama')
        check(ol?.state === 'no_balance_concept', 'Ollama 属本地自托管运行时 → 判为无账户余额概念')
        const localai = by.get('localai')
        check(localai?.state === 'no_balance_concept', 'LocalAI 同形判定（本地运行时不在厂商侧存钱）')

        const gw = by.get('probe-gateway')
        check(gw?.state === 'unlisted' && /未在供应商目录登记/.test(gw.reason), `自建网关未登记目录 → 判为无从判断而非「查得到」${gw?.state ? `（实得 ${gw.state}）` : '（条目缺失）'}`)
      } finally {
        restoreFetch()
      }
    },

    // ================= query：出线形态与读数归一 =================
    query: async () => {
      try {
        const single = installStub((url) => (url.includes('/user/balance') ? { status: 200, json: { is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '12.34', granted_balance: '0.5', topped_up_balance: '11.84' }] } } : { status: 500, json: { unexpected: url } }))
        const dsId = await credId('deepseek')
        const r = await req('POST', `/vendor-credentials/${dsId}/balance`)
        const rd = (r.data?.readings as Array<Record<string, any>>)[0] // eslint-disable-line @typescript-eslint/no-explicit-any
        check(r.status === 200 && single.n === 1, `DeepSeek 查余额一轮只出网一次（实发 ${single.n} 次，HTTP ${r.status}）`)
        check(single.urls[0] === 'https://api.deepseek.com/user/balance', `余额请求发往账户域而非推理路径（实得 ${single.urls[0]}）`)
        check(/^Bearer sk-probe-deepseek/.test(single.auths[0] ?? ''), '出线带本机这把生成用密钥作为 Bearer')
        check(rd?.source === 'live' && rd?.primary?.slot === 'total' && rd?.primary?.value === 12.34 && rd?.primary?.unit === 'CNY', `读数取到可用余额主槽（实得 ${rd?.source} / ${rd?.primary?.slot} / ${rd?.primary?.value} ${rd?.primary?.unit}）`)
        check((rd?.amounts as Array<{ slot: string }>).map((a) => a.slot).join() === 'total,granted,topped_up', '赠送与充值分项按槽位并列，不合并成一个数')
        check(rd?.channelName === 'DeepSeek（LLM）' && rd?.serviceType === 'llm', '读数带出通道身份供界面标注')

        restoreFetch()
        const multi = installStub(() => ({
          status: 200,
          json: {
            is_available: true,
            balance_infos: [
              { currency: 'CNY', total_balance: '9.00', granted_balance: '1.00', topped_up_balance: '8.00' },
              { currency: 'USD', total_balance: '1.00' },
            ],
          },
        }))
        const rm = await req('POST', `/vendor-credentials/${dsId}/balance`)
        const rdm = (rm.data?.readings as Array<Record<string, any>>)[0] // eslint-disable-line @typescript-eslint/no-explicit-any
        check(rdm?.source === 'live' && rdm?.primary === null, `双币种账户不折算不合计、主槽判不出来即为空（实得 primary=${JSON.stringify(rdm?.primary)}）`)
        check((rdm?.amounts as Array<{ slot: string }>).map((a) => a.slot).join() === 'total:cny,granted:cny,topped_up:cny,total:usd', '多币种槽位带币种后缀，逐项仍可读')
        restoreFetch()

        const packStub = installStub(() => ({
          status: 200,
          json: {
            code: 0,
            data: {
              resourcePackSubscribeInfos: [
                { resourcePackId: 'p1', remaining: 7, status: 'effective', invalidTime: '2026-12-31T00:00:00Z' },
                { resourcePackId: 'p2', remaining: 3, status: 'runOut' },
              ],
            },
          },
        }))
        const klId = await credId('kling')
        const rk = await req('POST', `/vendor-credentials/${klId}/balance`)
        const rdk = (rk.data?.readings as Array<Record<string, any>>)[0] // eslint-disable-line @typescript-eslint/no-explicit-any
        check(packStub.n === 1 && /start_time=\d+&end_time=\d+/.test(packStub.urls[0] ?? ''), `可灵按官方口径带毫秒时间窗出网（实得 ${(packStub.urls[0] ?? '').split('?')[1] ?? '无查询串'}）`)
        check(rdk?.primary?.slot === 'pack_total' && rdk?.primary?.value === 10 && rdk?.primary?.unit === 'count', `资源包合计槽可读（实得 ${rdk?.primary?.value} ${rdk?.primary?.unit}）`)
        check(
          (rdk?.amounts as Array<{ label: string }>).some((a) => a.label.includes('已耗尽')),
          '耗尽状态随分项标签带出，不当成还有余量',
        )
        check(packStub.auths[0] === `Bearer ${KEY_KLING}`, '可灵用本机这把生成用密钥作 Bearer 出线（非 AK/SK 拼接串不现签 JWT）')
        restoreFetch()

        const noPack = installStub(() => ({ status: 200, json: { code: 0, data: { code: 0, msg: 'success' } } }))
        const rn = await req('POST', `/vendor-credentials/${klId}/balance`)
        const rdn = (rn.data?.readings as Array<Record<string, any>>)[0] // eslint-disable-next-line @typescript-eslint/no-explicit-any
        check(noPack.n === 1 && rdn?.source === 'live' && (rdn?.amounts as unknown[]).length === 0 && rdn?.primary === null, `成功信封未含资源包列表：不产出 0 余量（实得 primary=${JSON.stringify(rdn?.primary)}）`)
        check(/资源包列表/.test(String(rdn?.note)), '未含列表以可读原因说明，界面不会显示成余量为零')
        restoreFetch()
      } finally {
        restoreFetch()
      }
    },

    // ================= guard：不可查即零出网，密钥与原始响应不外传 =================
    guard: async () => {
      const dsId = await credId('deepseek')
      const klId = await credId('kling')
      try {
        const bad = installStub(() => ({ status: 200, json: { leaked: true } }))
        const setBad = await req('PUT', `/vendor-credentials/${dsId}`, { base_url: 'not-a-url' })
        check(setBad.status === 200, `前置：把 DeepSeek 条目端点改成非法地址（实得 ${setBad.status}）`)
        const r = await req('POST', `/vendor-credentials/${dsId}/balance`)
        const rd = (r.data?.readings as Array<Record<string, any>>)[0] // eslint-disable-line @typescript-eslint/no-explicit-any
        check(bad.n === 0, `端点非法时一次也不出网——不把密钥发往未配置的宿主（实发 ${bad.n} 次）`)
        check(rd?.source === 'failed' && /无法解析/.test(String(rd?.note)), `非法端点以可读原因返回而非静默成功（实得 ${rd?.source}｜${rd?.note}）`)
        await req('PUT', `/vendor-credentials/${dsId}`, { base_url: '' })

        const denied = installStub(() => ({ status: 401, json: { message: 'unauthorized' } }))
        const r401 = await req('POST', `/vendor-credentials/${klId}/balance`)
        const rd401 = (r401.data?.readings as Array<Record<string, any>>)[0] // eslint-disable-next-line @typescript-eslint/no-explicit-any
        check(r401.status === 200 && denied.n === 1, `密钥失效仍返回 200 并给出失败读数（HTTP ${r401.status}，出网 ${denied.n} 次）`)
        check(r401.data?.state === 'queryable' && r401.data?.reason === '', '查询态不因失败改口：能不能查与这次查成什么是两件事')
        check(Array.isArray(r401.data?.readings) && r401.data.readings.length === 1, `失败仍按通道出一条读数条目，不空手返回（实得 ${(r401.data?.readings ?? []).length} 条）`)
        check(rd401?.source === 'failed' && /鉴权失败（HTTP 401/.test(String(rd401?.note)), `401 归一为鉴权失败原因（实得 ${rd401?.note}）`)
        check(rd401?.primary === null && (rd401?.amounts as unknown[]).length === 0, '失败读数不带数值，界面不会显示成余额为零')
        restoreFetch()

        const odd = installStub(() => ({ status: 200, json: { weird: { nested: 1 } } }))
        const ro = await req('POST', `/vendor-credentials/${dsId}/balance`)
        const rdo = (ro.data?.readings as Array<Record<string, any>>)[0] // eslint-disable-line @typescript-eslint/no-explicit-any
        check(odd.n === 1 && rdo?.source === 'live' && (rdo?.amounts as unknown[]).length === 0 && rdo?.primary === null, `已连通但形态未识别：不猜数值（实得 ${rdo?.source} / ${(rdo?.amounts ?? []).length} 项）`)
        check(/未识别/.test(String(rdo?.note)), '未识别形态给出说明，界面不会显示成余额为零')
        restoreFetch()

        const quiet = installStub(() => ({ status: 599, json: { should_not_be_called: true } }))
        const gwRow = await req('GET', '/vendor-credentials')
        const gwId = (gwRow.data?.items as Array<{ vendor: string; id: number }>).find((x) => x.vendor === 'probe-gateway')!.id
        const rgw = await req('POST', `/vendor-credentials/${gwId}/balance`)
        check(rgw.status === 200 && rgw.data?.readings?.length === 0 && quiet.n === 0, `未登记目录的条目直接答「无从判断」且零出网（HTTP ${rgw.status}，出网 ${quiet.n} 次）`)
        const mmId = await credId('minimax')
        const rmm = await req('POST', `/vendor-credentials/${mmId}/balance`)
        check(rmm.status === 200 && rmm.data?.state === 'needs_other_key' && rmm.data?.readings?.length === 0 && quiet.n === 0, `需另发凭证的厂商零出网（实发 ${quiet.n} 次）`)
        const missing = await req('POST', '/vendor-credentials/999999/balance')
        check(missing.status === 404, `不存在的凭证 → 404（实得 ${missing.status}）`)
        restoreFetch()

        const leak = installStub(() => ({ status: 200, json: { is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '1.00' }], internal_customer_id: 'acct-99999' } }))
        const rl = await req('POST', `/vendor-credentials/${dsId}/balance`)
        check(!rl.text.includes(KEY_DEEPSEEK) && !rl.text.includes(KEY_KLING), `响应体不回显任何密钥（哨兵命中 ${[KEY_DEEPSEEK, KEY_KLING].filter((k) => rl.text.includes(k)).length} 处）`)
        check(!('raw' in (rl.data?.readings?.[0] ?? {})) && !rl.text.includes('internal_customer_id'), `厂商原始响应不入响应体（raw 字段 ${rl.text.includes('"raw"') ? '在' : '不在'}）`)
        check(leak.n === 1, '泄密核对同样只出网一次')
      } finally {
        restoreFetch()
      }
    },

    // ================= zero-write：余额查询不写库 =================
    'zero-write': async () => {
      const { db } = await import('../src/db')
      const { apiConfigs, vendorCredentials, projects } = await import('../src/db/schema')
      const count = async (t: typeof apiConfigs | typeof vendorCredentials | typeof projects): Promise<number> => (await db.select({ n: t.id }).from(t)).length
      const before = { creds: await count(vendorCredentials), cfgs: await count(apiConfigs), projects: await count(projects) }
      const stub = installStub(() => ({ status: 200, json: { is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '5.00' }] } }))
      try {
        await req('GET', '/vendor-credentials/balance-capabilities')
        await req('POST', `/vendor-credentials/${await credId('deepseek')}/balance`)
        await req('POST', `/vendor-credentials/${await credId('kling')}/balance`)
      } finally {
        restoreFetch()
      }
      const after = { creds: await count(vendorCredentials), cfgs: await count(apiConfigs), projects: await count(projects) }
      check(stub.n === 2, `三轮调用里出网两次（能力面读不发请求，实发 ${stub.n} 次）`)
      check(after.creds === before.creds && after.cfgs === before.cfgs && after.projects === before.projects, `读面与查询零落库（凭证 ${before.creds}→${after.creds}、实例 ${before.cfgs}→${after.cfgs}、项目 ${before.projects}→${after.projects}）`)
    },
  }

  await runSections({ log, title: 'BALANCE', checker, sections: SECTIONS, runners, registry, cleanup: envCleanup })
}

void main()
