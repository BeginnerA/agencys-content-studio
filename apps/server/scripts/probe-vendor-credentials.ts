/**
 * 厂商密钥保管契约探针（vendor_credentials 的写入 / 脱敏读取 / 幂等更新 / 删除归宿）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-vendor-credentials.ts [--section=write-read|update|delete]
 *
 * 覆盖面（全部经真实应用路由，不直插写面）：
 *   - POST 明文写入 → GET 列表只回脱敏值（`****` + 尾四位），响应全文不出现密钥原文，hasKey/configCount 形状正确；
 *   - 未填密钥的条目 hasKey 为假（不把「没有 key」显示成「有 key」）；
 *   - 入参闸：vendor 形状非法 / api_key 空串 → 400，未知 id 的 PUT 与 DELETE → 404；
 *   - 同 vendor 再 POST = 幂等更新（同一行、不新增记录），PUT /:id 改别名与端点并轮换密钥（脱敏尾号随新值变化）；
 *   - 库里只存密钥引用不落明文（写面契约，响应不暴露该列，回读数据库核对）；
 *   - 删除的两种归宿：自建条目物理删（行消失、密钥槽回收），内置厂商软删（行留着标停用、列表不再展示，
 *     同名重新添加即复活）；凭证下还挂着实例时删除判 400（configCount 不是摆设）。
 *
 * 隔离策略：isolatedEnv('vendor-credentials') 一次性临时目录（独立 studio.db 与 secrets.json），
 * 必须先于任何 src 动态 import。密钥一律是探针自造夹具值，全程不落任何真实密钥、不联网、不计费。
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言与跳过文案内不嵌三态词元。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('vendor-credentials')

const SECTIONS = ['write-read', 'update', 'delete'] as const

/** 探针自造夹具密钥（尾四位会出现在脱敏值里，其余片段必须全程不出现在任何响应中） */
const FIX_KEY = 'probe-fixture-secret-DO-NOT-USE-7c4be1a9'
/** 轮换后的第二个夹具值，用来证明脱敏尾号跟着真实写入的值走而不是写死的 */
const ROTATED_KEY = 'probe-rotated-secret-DO-NOT-USE-ee25f603'
const TAIL = FIX_KEY.slice(-4)
const ROTATED_TAIL = ROTATED_KEY.slice(-4)
/** 明文片段探针：任何响应体里出现这些片段（脱敏尾号除外）即说明密钥被回显 */
const SECRET_MARKS = ['probe-fixture-secret', 'DO-NOT-USE', 'probe-rotated-secret']

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-vendor-credentials')
  const checker: Checker = makeChecker(log)
  const check = checker.check
  const { app } = await import('../src/app')
  const { initDb } = await import('../src/db')
  await initDb()

  interface Res {
    status: number
    text: string
    data: any // eslint-disable-line @typescript-eslint/no-explicit-any
  }
  /** 真实挂载路径 /api/v1 下的内存请求：返回状态码 + 原文 + 解析结果，原文用于明文外泄断言 */
  const req = async (method: string, path: string, body?: unknown): Promise<Res> => {
    const init = body === undefined
      ? { method }
      : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
    const res = await app.request('/api/v1' + path, init as RequestInit)
    const text = await res.text()
    let data: any = null // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      data = JSON.parse(text)
    } catch {
      /* 非 JSON 响应保留原文 */
    }
    return { status: res.status, text, data }
  }

  /** 列表里按 vendor 取条目（内置厂商行也在列表里，必须按 vendor 定位而不是按下标） */
  const listItem = async (vendor: string): Promise<{ status: number; text: string; item: any; items: any[] }> => {
    const res = await req('GET', '/vendor-credentials')
    const items: any[] = res.data?.items ?? []
    return { status: res.status, text: res.text, item: items.find((r) => r.vendor === vendor), items }
  }

  interface CredRow {
    apiKeyRef: string
    isActive: number
    name: string
  }
  /**
   * 落库事实回读（只读断言，不用来造数）：库里是否藏着明文、「删除到底是删行还是标停用」这两件事
   * 响应面看不出来，只能回读列值。无行即 undefined。
   */
  const dbRow = async (vendor: string): Promise<CredRow | undefined> => {
    const { sqlite } = await import('../src/db')
    const r = await sqlite.execute({
      sql: 'SELECT api_key_ref AS apiKeyRef, is_active AS isActive, name FROM vendor_credentials WHERE vendor = ?',
      args: [vendor],
    })
    return (r.rows as unknown as CredRow[])[0]
  }

  /**
   * 本地密钥文件原文（只读）：库里只存引用，「引用指向哪条明文、明文还在不在」只能回读这个文件确认。
   * 断言文案一律不打印其中的值，避免探针输出本身成为明文出口。
   */
  const secretsStore = async (): Promise<Record<string, string>> => {
    const { DATA_DIR } = await import('../src/env')
    const file = join(DATA_DIR, 'secrets.json')
    if (!existsSync(file)) return {}
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>
  }

  /** 槽位清单：条目删除后槽位必须一起回收，否则库里行没了、明文仍躺在文件里永久留存。 */
  const secretsSlots = async (): Promise<string[]> => Object.keys(await secretsStore())

  /** 密钥明文外泄闸：脱敏尾号之外的任何夹具片段出现在响应全文里即失败 */
  const noPlaintext = (name: string, text: string): void => {
    check(
      !text.includes(FIX_KEY) && !text.includes(ROTATED_KEY) && SECRET_MARKS.every((m) => !text.includes(m)),
      `${name}：响应全文不回显密钥明文（实得长度 ${text.length}）`,
    )
  }

  const runners: Record<(typeof SECTIONS)[number], () => Promise<void>> = {
    // ── 一、写入与脱敏读取 ────────────────────────────────────────────────
    'write-read': async () => {
      const created = await req('POST', '/vendor-credentials', {
        vendor: 'probe-vend-a',
        name: '探针厂商 A',
        api_key: FIX_KEY,
        base_url: 'https://probe.invalid/v1',
        extra: { note: 'fixture' },
      })
      check(created.status === 201, `POST 新建密钥保管条目判 201（实得 ${created.status} ${created.text.slice(0, 80)}）`)
      check(typeof created.data?.credential?.id === 'number', `新建回显带自增 id（实得 ${JSON.stringify(created.data?.credential?.id)}）`)
      check(
        created.data?.credential?.apiKeyMasked === `****${TAIL}`,
        `新建响应的脱敏值是「****+尾四位」（实得 ${JSON.stringify(created.data?.credential?.apiKeyMasked)}）`,
      )
      noPlaintext('POST 新建响应', created.text)

      const list = await listItem('probe-vend-a')
      check(list.status === 200, `GET 列表判 200（实得 ${list.status}）`)
      check(!!list.item, `列表里能按 vendor 找到该条目（实得 vendor 列 ${list.items.map((r) => r.vendor).join(',') || '空'}）`)
      check(list.item?.hasKey === true, `未填过其它值时 hasKey 为真（实得 ${JSON.stringify(list.item?.hasKey)}）`)
      check(
        list.item?.apiKeyMasked === `****${TAIL}`,
        `列表脱敏值只留尾四位（实得 ${JSON.stringify(list.item?.apiKeyMasked)}）`,
      )
      check(list.item?.configCount === 0, `新条目未挂实例时 configCount 为零（实得 ${JSON.stringify(list.item?.configCount)}）`)
      check(list.item?.source === 'user', `自建条目 source 标自建（实得 ${JSON.stringify(list.item?.source)}）`)
      check(list.item?.name === '探针厂商 A', `别名按入参落库并回显（实得 ${JSON.stringify(list.item?.name)}）`)
      check(list.item?.baseUrl === 'https://probe.invalid/v1', `端点按入参落库并回显（实得 ${JSON.stringify(list.item?.baseUrl)}）`)
      noPlaintext('GET 列表', list.text)

      const stored = await dbRow('probe-vend-a')
      check(
        typeof stored?.apiKeyRef === 'string' && stored.apiKeyRef.startsWith('local:vendor:'),
        `库里只存密钥引用槽位（实得 ${JSON.stringify(stored?.apiKeyRef)}）`,
      )
      check(
        !!stored && !SECRET_MARKS.some((m) => stored.apiKeyRef.includes(m)),
        `密钥明文不落数据库行（实得槽位形状 ${JSON.stringify(stored?.apiKeyRef.slice(0, 20))}）`,
      )

      const bare = await req('POST', '/vendor-credentials', { vendor: 'probe-vend-b', name: '探针厂商 B' })
      check(bare.status === 201, `不带密钥也能建条目（实得 ${bare.status} ${bare.text.slice(0, 80)}）`)
      const bareList = await listItem('probe-vend-b')
      check(bareList.item?.hasKey === false, `未填密钥的条目 hasKey 为假（实得 ${JSON.stringify(bareList.item?.hasKey)}）`)
      check(bareList.item?.apiKeyMasked === '', `未填密钥的条目脱敏值为空串（实得 ${JSON.stringify(bareList.item?.apiKeyMasked)}）`)
      noPlaintext('无密钥条目响应', bare.text)

      const badName = await req('POST', '/vendor-credentials', { vendor: 'bad vendor!', api_key: FIX_KEY })
      check(
        badName.status === 400 && badName.data?.error?.code === 'bad_vendor',
        `vendor 形状非法判入参错（实得 ${badName.status}/${JSON.stringify(badName.data?.error?.code)}）`,
      )
      noPlaintext('vendor 形状非法响应', badName.text)
      const emptyKey = await req('POST', '/vendor-credentials', { vendor: 'probe-vend-c', api_key: '' })
      check(
        emptyKey.status === 400 && emptyKey.data?.error?.code === 'bad_key',
        `空串 api_key 判入参错而不是静默建条目（实得 ${emptyKey.status}/${JSON.stringify(emptyKey.data?.error?.code)}）`,
      )
      const missingVendor = await req('POST', '/vendor-credentials', { api_key: FIX_KEY })
      check(missingVendor.status === 400, `缺 vendor 判 400（实得 ${missingVendor.status}）`)
      noPlaintext('缺 vendor 响应', missingVendor.text)
      noPlaintext('入参闸响应', emptyKey.text)

      // 短密钥的脱敏口径钉成设计现状：不足五位整体折叠成 '****'（连尾号都不留），恰满五位起才留后四位。
      // 阈值一旦被改动，这里先判红，而不是让面板静默多显几位原文。
      const four = await req('POST', '/vendor-credentials', { vendor: 'probe-vend-four', api_key: 'ab12' })
      check(
        four.data?.credential?.apiKeyMasked === '****',
        `四位密钥脱敏后不留任何原文片段（实得 ${JSON.stringify(four.data?.credential?.apiKeyMasked)}）`,
      )
      check(!four.text.includes('ab12'), '四位密钥的响应全文不含该密钥原文')
      const five = await req('POST', '/vendor-credentials', { vendor: 'probe-vend-five', api_key: 'ab123' })
      check(
        five.data?.credential?.apiKeyMasked === '****b123',
        `五位密钥起按后四位脱敏（实得 ${JSON.stringify(five.data?.credential?.apiKeyMasked)}）`,
      )
      check(five.data?.credential?.hasKey === true, `刚过阈值的密钥仍计为已保管（实得 ${JSON.stringify(five.data?.credential?.hasKey)}）`)
      const shortList = await listItem('probe-vend-four')
      const shortListFive = await listItem('probe-vend-five')
      check(shortList.item?.apiKeyMasked === '****', `列表读取同样把短密钥折叠成四颗星（实得 ${JSON.stringify(shortList.item?.apiKeyMasked)}）`)
      check(shortListFive.item?.apiKeyMasked === '****b123', `列表读取对恰满五位的密钥留后四位（实得 ${JSON.stringify(shortListFive.item?.apiKeyMasked)}）`)
    },

    // ── 二、幂等更新与 PUT ────────────────────────────────────────────────
    update: async () => {
      const first = await req('POST', '/vendor-credentials', { vendor: 'probe-vend-u', name: '首轮别名', api_key: FIX_KEY })
      check(first.status === 201, `首轮新建判 201（实得 ${first.status}）`)
      const firstId = first.data?.credential?.id as number
      const before = await listItem('probe-vend-u')

      const again = await req('POST', '/vendor-credentials', {
        vendor: 'probe-vend-u',
        name: '次轮别名',
        api_key: FIX_KEY,
        base_url: 'https://probe.invalid/v2',
      })
      check(again.status === 200, `同 vendor 再 POST 走更新而非新建（实得 ${again.status} ${again.text.slice(0, 80)}）`)
      check(again.data?.credential?.id === firstId, `幂等更新命中同一行（首轮 ${firstId} / 次轮 ${JSON.stringify(again.data?.credential?.id)}）`)
      const after = await listItem('probe-vend-u')
      check(
        after.items.filter((r) => r.vendor === 'probe-vend-u').length === 1,
        `列表里该 vendor 仍只有一行（实得 ${after.items.filter((r) => r.vendor === 'probe-vend-u').length}）`,
      )
      check(after.item?.name === '次轮别名', `别名随幂等更新生效（实得 ${JSON.stringify(after.item?.name)}）`)
      check(after.item?.baseUrl === 'https://probe.invalid/v2', `端点随幂等更新生效（实得 ${JSON.stringify(after.item?.baseUrl)}）`)
      check(before.item?.hasKey === true && after.item?.hasKey === true, `重复提交不丢密钥位（实得 ${before.item?.hasKey}/${after.item?.hasKey}）`)
      noPlaintext('幂等更新响应', again.text)

      const patched = await req('PUT', `/vendor-credentials/${firstId}`, {
        name: '探针别名改',
        base_url: 'https://probe.invalid/v3',
        extra: { tier: 'fixture' },
      })
      check(patched.status === 200, `PUT 更新判 200（实得 ${patched.status} ${patched.text.slice(0, 80)}）`)
      check(patched.data?.credential?.name === '探针别名改', `PUT 改别名生效（实得 ${JSON.stringify(patched.data?.credential?.name)}）`)
      check(patched.data?.credential?.baseUrl === 'https://probe.invalid/v3', `PUT 改端点生效（实得 ${JSON.stringify(patched.data?.credential?.baseUrl)}）`)
      check(
        JSON.stringify(patched.data?.credential?.extra) === JSON.stringify({ tier: 'fixture' }),
        `PUT 改 extra 结构化回显（实得 ${JSON.stringify(patched.data?.credential?.extra)}）`,
      )
      check(
        patched.data?.credential?.apiKeyMasked === `****${TAIL}`,
        `PUT 不带密钥时保留原密钥并按同尾四位脱敏（实得 ${JSON.stringify(patched.data?.credential?.apiKeyMasked)}）`,
      )
      noPlaintext('PUT 响应', patched.text)

      const rotated = await req('PUT', `/vendor-credentials/${firstId}`, { api_key: ROTATED_KEY })
      check(
        rotated.data?.credential?.apiKeyMasked === `****${ROTATED_TAIL}`,
        `轮换密钥后脱敏尾号随新值变化（实得 ${JSON.stringify(rotated.data?.credential?.apiKeyMasked)}）`,
      )
      noPlaintext('密钥轮换响应', rotated.text)
      const listed = await listItem('probe-vend-u')
      check(
        listed.item?.apiKeyMasked === `****${ROTATED_TAIL}`,
        `列表读取与单条回显同口径脱敏（实得 ${JSON.stringify(listed.item?.apiKeyMasked)}）`,
      )
      noPlaintext('轮换后列表', listed.text)

      const badKey = await req('PUT', `/vendor-credentials/${firstId}`, { api_key: '' })
      check(
        badKey.status === 400 && badKey.data?.error?.code === 'bad_key',
        `PUT 空串密钥判入参错而非抹掉密钥位（实得 ${badKey.status}/${JSON.stringify(badKey.data?.error?.code)}）`,
      )
      noPlaintext('PUT 空串密钥响应', badKey.text)
      const afterBad = await listItem('probe-vend-u')
      check(afterBad.item?.hasKey === true, `空串拒绝后原密钥仍在（实得 hasKey ${JSON.stringify(afterBad.item?.hasKey)}）`)
      // 轮换写回的是同一个按厂商命名的槽位：旧值被覆盖，且不因轮换多出一个同厂商槽位。
      const storeAfterRotate = await secretsStore()
      const refU = (await dbRow('probe-vend-u'))?.apiKeyRef ?? ''
      check(refU === 'local:vendor:probe-vend-u', `槽位名由厂商决定（实得 ${JSON.stringify(refU)}）`)
      check(storeAfterRotate[refU] === ROTATED_KEY, `轮换覆盖同一槽位的旧明文（槽位 ${JSON.stringify(refU)}）`)
      check(
        Object.keys(storeAfterRotate).filter((k) => k.includes('probe-vend-u')).length === 1,
        `轮换不额外产生同厂商槽位（实得 ${Object.keys(storeAfterRotate).filter((k) => k.includes('probe-vend-u')).length} 个）`,
      )

      // 停用位只能由 POST 同名复活或显式 is_active 改变：PUT 改别名不得顺手复活一条停用行。
      // 自建条目删除即物理删行，能观察「停用态下的 PUT」的只有内置厂商；本段末尾用显式入参把它恢复，
      // 后面的删除段仍按「列表可见」起步。
      const seedItem = await listItem('ollama')
      const seedRowId = seedItem.item?.id as number
      check(typeof seedRowId === 'number', `前置：内置厂商条目在列表里（实得 ${JSON.stringify(seedItem.item?.id)}）`)
      const disabled = await req('DELETE', `/vendor-credentials/${seedRowId}`)
      check(disabled.status === 200, `前置：内置厂商已停用（实得 ${disabled.status}）`)
      noPlaintext('内置厂商停用响应', disabled.text)
      const putDisabled = await req('PUT', `/vendor-credentials/${seedRowId}`, { name: '停用期改名' })
      check(putDisabled.status === 200, `停用行仍可 PUT 更新（实得 ${putDisabled.status} ${putDisabled.text.slice(0, 60)}）`)
      check((await dbRow('ollama'))?.isActive === 0, 'PUT 只改别名不复活停用行（启用位仍为停用）')
      const hidden = await listItem('ollama')
      check(!hidden.item, `停用行 PUT 后仍不出现在列表（实得 ${JSON.stringify(hidden.item?.id)}）`)
      const explicitOn = await req('PUT', `/vendor-credentials/${seedRowId}`, { is_active: true })
      const restoredRow = await dbRow('ollama')
      check(
        explicitOn.status === 200 && restoredRow?.isActive === 1,
        `显式 is_active 才恢复启用位（实得 ${JSON.stringify(restoredRow?.isActive)}）`,
      )

      const ghost = await req('PUT', '/vendor-credentials/99999999', { name: '不存在的条目' })
      check(ghost.status === 404, `未知 id 的 PUT 判 404（实得 ${ghost.status}）`)
      noPlaintext('未知 id 的 PUT 响应', ghost.text)
    },

    // ── 三、删除归宿与关联实例守卫 ────────────────────────────────────────
    delete: async () => {
      const created = await req('POST', '/vendor-credentials', { vendor: 'probe-vend-d', name: '待删条目', api_key: FIX_KEY })
      const id = created.data?.credential?.id as number
      check(created.status === 201, `前置：自建条目已建（实得 ${created.status}）`)

      const cfg = await req('POST', '/api-configs', {
        provider_key: 'deepseek_llm',
        service_type: 'llm',
        name: '探针实例',
        credential_id: id,
        base_url: 'https://probe.invalid/v1',
      })
      check(cfg.status === 201, `前置：实例经真实端点挂到该凭证（实得 ${cfg.status} ${cfg.text.slice(0, 120)}）`)
      const linked = await listItem('probe-vend-d')
      check(linked.item?.configCount === 1, `挂着实例后 configCount 计入（实得 ${JSON.stringify(linked.item?.configCount)}）`)
      noPlaintext('建实例响应', cfg.text)

      const blocked = await req('DELETE', `/vendor-credentials/${id}`)
      check(
        blocked.status === 400 && blocked.data?.error?.code === 'has_configs',
        `凭证下仍有实例时删除判 400（实得 ${blocked.status}/${JSON.stringify(blocked.data?.error?.code)}）`,
      )
      noPlaintext('删除被拒响应', blocked.text)
      const still = await listItem('probe-vend-d')
      check(!!still.item, `删除被拒后条目仍可见（实得 ${JSON.stringify(still.item?.id)}）`)

      const cfgId = cfg.data?.config?.id as number
      const unlinked = await req('DELETE', `/api-configs/${cfgId}`)
      check(unlinked.status === 200, `前置：解除实例关联（实得 ${unlinked.status} ${unlinked.text.slice(0, 80)}）`)
      noPlaintext('实例解除响应', unlinked.text)
      const afterUnlink = await listItem('probe-vend-d')
      check(afterUnlink.item?.configCount === 0, `实例删除后计数回落（实得 ${JSON.stringify(afterUnlink.item?.configCount)}）`)

      const refBefore = (await dbRow('probe-vend-d'))?.apiKeyRef
      const removed = await req('DELETE', `/vendor-credentials/${id}`)
      check(removed.status === 200, `无关联实例后删除判 200（实得 ${removed.status} ${removed.text.slice(0, 80)}）`)
      noPlaintext('物理删响应', removed.text)
      const gone = await listItem('probe-vend-d')
      check(!gone.item, `删除后列表不再包含该条目（实得 ${JSON.stringify(gone.items.map((r) => r.vendor))}）`)
      const row = await dbRow('probe-vend-d')
      check(row === undefined, `自建条目删除即物理清行（实得 ${JSON.stringify(row)}）`)
      const slots = await secretsSlots()
      check(
        !!refBefore && !slots.includes(refBefore),
        `物理删行后密钥槽位一起回收（前置 ${JSON.stringify(refBefore)} / 现存 ${slots.length} 个槽位）`,
      )
      const again = await req('DELETE', `/vendor-credentials/${id}`)
      check(again.status === 404, `重复删除判 404 而非静默成功（实得 ${again.status}）`)

      noPlaintext('重复删除响应', again.text)
      // 轮换过的条目删除后，文件里既不该留下那条槽位，也不该在任何槽位里继续留着轮换后的明文。
      const uId = (await listItem('probe-vend-u')).item?.id as number
      const dropped = await req('DELETE', `/vendor-credentials/${uId}`)
      check(dropped.status === 200, `前置：轮换过的条目可删除（实得 ${dropped.status}）`)
      noPlaintext('轮换条目删除响应', dropped.text)
      const storeAfterDelete = await secretsStore()
      check(
        !(await secretsSlots()).includes('local:vendor:probe-vend-u'),
        '删除后该厂商的密钥槽位从文件里回收',
      )
      check(
        !Object.values(storeAfterDelete).includes(ROTATED_KEY),
        '删除后任何槽位都不再留着轮换后的明文',
      )

      const seedVendor = 'ollama'
      const seed = await listItem(seedVendor)
      const seedId = seed.item?.id as number
      check(typeof seedId === 'number', `前置：内置厂商条目在列表里（实得 ${JSON.stringify(seed.item?.id)}）`)
      check(seed.item?.source === 'seed', `内置厂商 source 标内置（实得 ${JSON.stringify(seed.item?.source)}）`)

      const softDeleted = await req('DELETE', `/vendor-credentials/${seedId}`)
      check(softDeleted.status === 200, `内置厂商删除判 200（实得 ${softDeleted.status} ${softDeleted.text.slice(0, 80)}）`)
      noPlaintext('内置厂商软删响应', softDeleted.text)
      const afterSoft = await listItem(seedVendor)
      check(!afterSoft.item, `内置厂商软删后不再出现在列表（实得 ${JSON.stringify(afterSoft.items.map((r) => r.vendor))}）`)
      const softRow = await dbRow(seedVendor)
      check(softRow?.isActive === 0, `内置厂商行保留并标停用（软删语义，实得 ${JSON.stringify(softRow?.isActive)}）`)

      const firstSoftSlots = await secretsSlots()
      const softRef = softRow?.apiKeyRef
      check(typeof softRef === 'string', `软删后该行仍可读回引用位（恒真排除：引用位缺失即判红，实得 ${JSON.stringify(softRef)}）`)
      check(!!softRef && !firstSoftSlots.includes(softRef), `软删条目不留密钥槽位（引用位 ${JSON.stringify(softRef)} 是否仍占位）`)

      const revived = await req('POST', '/vendor-credentials', { vendor: seedVendor, name: '复活别名', api_key: FIX_KEY })
      check(revived.status === 200, `同名重新添加走复活而非新建（实得 ${revived.status} ${revived.text.slice(0, 80)}）`)
      check(revived.data?.credential?.id === seedId, `复活命中原行（原 ${seedId} / 现 ${JSON.stringify(revived.data?.credential?.id)}）`)
      const afterRevive = await listItem(seedVendor)
      check(afterRevive.item?.isActive === true, `复活后停用位归零并重新可见（实得 ${JSON.stringify(afterRevive.item?.isActive)}）`)
      check(
        afterRevive.item?.apiKeyMasked === `****${TAIL}`,
        `复活时写入的密钥按同口径脱敏（实得 ${JSON.stringify(afterRevive.item?.apiKeyMasked)}）`,
      )
      noPlaintext('复活响应', revived.text)

      const revivedRef = (await dbRow(seedVendor))?.apiKeyRef
      const deletedAgain = await req('DELETE', `/vendor-credentials/${seedId}`)
      check(deletedAgain.status === 200, `复活后可再次停用（实得 ${deletedAgain.status}）`)
      noPlaintext('复活后再停用响应', deletedAgain.text)
      const resetRow = await dbRow(seedVendor)
      check(
        resetRow?.isActive === 0 && resetRow?.apiKeyRef === 'local',
        `软删把引用位复位且不指向任何槽位（前置 ${JSON.stringify(revivedRef)} / 实得 ${JSON.stringify(resetRow)}）`,
      )
      const slotsAfterSoft = await secretsSlots()
      check(
        !!revivedRef && !slotsAfterSoft.includes(revivedRef),
        `软删同样回收密钥槽位（实得槽位数 ${slotsAfterSoft.length}）`,
      )

      const ghost = await req('DELETE', '/vendor-credentials/99999999')
      check(ghost.status === 404, `未知 id 的 DELETE 判 404（实得 ${ghost.status}）`)
      noPlaintext('未知 id 的 DELETE 响应', ghost.text)
    },
  }

  await runSections({ log, title: 'Vendor-Credentials', checker, sections: SECTIONS, runners, cleanup: envCleanup })
}

void main()
