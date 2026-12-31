/**
 * 3D 导演台预设素材库探针（库状态 / 分页清单 / 素材文件流 / 舞台文档新字段 / 真实库盘面对账）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-stage3d-library.ts [--section=status|items|asset|doc|real]
 *
 * 隔离策略：isolatedEnv('slib', bridge templates) 一次性临时目录（独立 studio.db + workspace），
 * 并把 CSTUDIO_STAGE3D_LIBRARY 钉进临时夹具目录——必须先于任何 src 动态 import（env 单例首次加载固化）。
 * 契约面（status/items/asset）全部打真实 HTTP 路由；真实库对账（real）走服务层的目录入参，
 * 因为本进程的 HTTP 面已被夹具目录占用，而真实目录只差「同一份读逻辑 + 另一个 dir 值」。
 * 零网络、零计费：全程挂 fetch 记录桩并断言出网次数为 0。
 *
 * 断言面：
 *  - status：目录缺席 / 缺 catalog / 空文件 / 结构不合形 / 重复 id 五态各报对应 reason 且一律 200；
 *    就绪后回传 dir/preparedAt/itemCount/counts/groups；同一目录内容重写后缓存按 size+mtime 自动失效；
 *  - items：kind 缺失与非法拒 400 bad_kind；分组按 groupKey 或分组名命中；q 命中主名/英文名/说明/分组名
 *    （大小写不敏感）；排序按 catalog 的 order；limit 缺省 60、上限夹 500、非法回落缺省；
 *    offset 越界回空且 total 不变；未就绪时 200 空清单；回传不含任何绝对路径；
 *  - asset：field 非 model/cover 拒 400；id 形态非法（穿越形状 / 超长 / 空）拒 400 bad_id；
 *    不在册 404、缺字段 404 no_asset、文件缺失 404 asset_missing（补写后立即可取，负缓存不粘）；
 *    catalog 路径越界拒 500 bad_catalog_path；正档回传 mime/ETag/Accept-Ranges/Cache-Control/Content-Length
 *    且字节与盘上一致；If-None-Match 命中 304；闭区间、开区间与「末尾 N 字节」后缀 Range 各返回精确切片；
 *    非法与越界 Range 拒 416；
 *  - doc：旧版角色 JSON（无预设四字段）照收并补 null 默认；预设角色携带动作放行并原样回读；
 *    动作挂到非 character 预设拒 400 bad_doc；motionTime 越界拒 400；只带播放头不带动作放行；
 *    未知字段（strictObject）拒收；PATCH 换 doc 同样过校验；
 *  - real：真实工作区素材库（缺目录显式跳过）——就绪态、counts 与条目自洽、groups 计数与清单自洽、
 *    sourceDir 在册、正文与封面逐条对盘（存在 + 字节数与记账一致）、角色有身高与骨架、
 *    动作骨骼零未绑（bonesDriven + bonesUnbound = bones，clip 全轨道可落骨架）。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, REPO_ROOT, runSections, type Checker } from './probe-lib'
import { makeJreq } from './probes/voice-effective/lib'

const { tmp, cleanup: envCleanup } = isolatedEnv('slib', { bridge: ['templates'] })
// 素材库目录钉进临时夹具：契约面在受控盘面上跑，真实盘面单独在 real 节对账
const LIB = join(tmp, 'lib')
process.env.CSTUDIO_STAGE3D_LIBRARY = LIB

const SECTIONS = ['status', 'items', 'asset', 'doc', 'real'] as const

const PNG_1X1_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const PNG_BYTES = Buffer.from(PNG_1X1_BASE64, 'base64')
// 可预测字节序：Range 切片断言按 (i+seed)%251 直接算期望值，不靠肉眼比字节
function pat(n: number, seed: number): Buffer {
  const b = Buffer.alloc(n)
  for (let i = 0; i < n; i += 1) b[i] = (i + seed) % 251
  return b
}
const FBX_MAIN = pat(700, 7)
const FBX_M1 = pat(600, 3)
const FBX_GHOST = pat(128, 1)

type Catalog = { version: number; preparedAt: string; sourceDir: string; counts: Record<string, number>; groups: Record<string, unknown[]>; items: Record<string, unknown>[] }

/** 夹具清单：1 角色 + 1 几何体 + 1 简模 + 73 动作（默认页 60 装不下，分页才有牙） */
function validCatalog(): Catalog {
  const items: Record<string, unknown>[] = [
    { id: 'c1', kind: 'character', order: 1, name: '男性人偶', nameEn: 'Male Mannequin', desc: 'mixamo skeleton', group: '人偶体型', groupKey: 'body', model: 'models/c1.fbx', cover: 'covers/c1.png', bytes: 700, coverBytes: PNG_BYTES.byteLength, durationSec: null, heightM: 1.805, bones: 65, bonesDriven: null, bonesUnbound: null },
    { id: 'p1', kind: 'primitive', order: 1, name: '简化人体', nameEn: 'simple human', desc: '', group: '几何体', groupKey: 'primitive', model: null, cover: 'covers/p1.webp', bytes: null, coverBytes: 24, durationSec: null, heightM: null, bones: null, bonesDriven: null, bonesUnbound: null },
    { id: 'pr1', kind: 'prop', order: 1, name: '木箱', nameEn: 'Crate', desc: 'prop box', group: '道具', groupKey: 'prop', model: 'models/pr1.fbx', cover: null, bytes: 64, coverBytes: null, durationSec: null, heightM: null, bones: null, bonesDriven: null, bonesUnbound: null },
    { id: 'm2', kind: 'motion', order: 5, name: '闪避', nameEn: 'Dodge', desc: '', group: '战斗', groupKey: 'combat', model: 'models/m2.fbx', cover: 'covers/m2.png', bytes: 90, coverBytes: 30, durationSec: 1.2, heightM: null, bones: 52, bonesDriven: 52, bonesUnbound: 0 },
    { id: 'm3', kind: 'motion', order: 40, name: '奔跑', nameEn: 'Run', desc: 'locomotion cycle', group: '位移', groupKey: 'move', model: 'models/m3.fbx', cover: 'covers/m3.png', bytes: 95, coverBytes: 30, durationSec: 0.8, heightM: null, bones: 52, bonesDriven: 51, bonesUnbound: 1 },
    { id: 'm1', kind: 'motion', order: 71, name: '挥剑', nameEn: 'Sword Swing', desc: 'slash test', group: '位移', groupKey: 'move', model: 'models/m1.fbx', cover: 'covers/m1.png', bytes: 600, coverBytes: PNG_BYTES.byteLength, durationSec: 1.8, heightM: null, bones: 52, bonesDriven: 52, bonesUnbound: 0 },
  ]
  for (let i = 1; i <= 70; i += 1) {
    items.push({ id: `mf-${i}`, kind: 'motion', order: 100 + i, name: `杂项动作${i}`, nameEn: `Filler ${i}`, desc: '', group: '位移', groupKey: 'move', model: `models/mf-${i}.fbx`, cover: `covers/mf-${i}.png`, bytes: 10, coverBytes: 10, durationSec: 2, heightM: null, bones: 52, bonesDriven: 52, bonesUnbound: 0 })
  }
  return {
    version: 1,
    preparedAt: '2026-01-01T00:00:00.000Z',
    sourceDir: 'D:/fixture-source',
    counts: { character: 1, primitive: 1, prop: 1, motion: 73 },
    groups: {
      character: [{ key: 'body', label: '人偶体型', count: 1 }],
      motion: [
        { key: 'move', label: '位移', count: 72 },
        { key: 'combat', label: '战斗', count: 1 },
      ],
    },
    items,
  }
}

function writeCatalog(c: Catalog | Record<string, unknown> | ''): void {
  mkdirSync(LIB, { recursive: true })
  writeFileSync(join(LIB, 'catalog.json'), c === '' ? '' : JSON.stringify(c), 'utf8')
}
/** 每次改清单都追加唯一尾注：字节长度必变，「同字节同毫秒重写」不会让缓存键意外复用 */
let catalogRev = 0
function writeCatalogTagged(c: Catalog): Catalog {
  catalogRev += 1
  const copy = { ...c, preparedAt: `${c.preparedAt}#${catalogRev}` } as Catalog
  writeCatalog(copy)
  return copy
}
function writeFixtureFiles(): void {
  mkdirSync(join(LIB, 'models'), { recursive: true })
  mkdirSync(join(LIB, 'covers'), { recursive: true })
  writeFileSync(join(LIB, 'models', 'c1.fbx'), FBX_MAIN)
  writeFileSync(join(LIB, 'models', 'm1.fbx'), FBX_M1)
  writeFileSync(join(LIB, 'models', 'pr1.fbx'), pat(64, 0))
  writeFileSync(join(LIB, 'models', 'm2.fbx'), pat(90, 0))
  writeFileSync(join(LIB, 'models', 'm3.fbx'), pat(95, 0))
  writeFileSync(join(LIB, 'covers', 'c1.png'), PNG_BYTES)
  writeFileSync(join(LIB, 'covers', 'p1.webp'), pat(24, 0))
  writeFileSync(join(LIB, 'covers', 'm1.png'), PNG_BYTES)
  writeFileSync(join(LIB, 'covers', 'm2.png'), pat(30, 0))
  writeFileSync(join(LIB, 'covers', 'm3.png'), pat(30, 0))
}

async function main(): Promise<void> {
  const origFetch = globalThis.fetch
  let egress = 0
  globalThis.fetch = async () => {
    egress += 1
    return new Response(JSON.stringify({ error: 'probe-egress-blocked' }), { status: 599, headers: { 'content-type': 'application/json' } })
  }

  try {
    const { initDb } = await import('../src/db')
    const { createLogger } = await import('../src/logger')
    const { app } = await import('../src/app')
    const { readStage3dLibraryStatus, listStage3dItems } = await import('../src/services/stage3d/library')
    const log = createLogger('probe-stage3d-library')
    const checker: Checker = makeChecker(log)
    const check = checker.check
    await initDb()
    const jreq = makeJreq(app)
    const assetGet = (qs: string, headers?: Record<string, string>) => app.request(`/api/v1/stage3d-library/asset${qs}`, { headers })
    const errCode = async (res: Response): Promise<string> => {
      const j = (await res.json()) as { error?: { code?: string } } | null
      return j?.error?.code ?? ''
    }

    const S = {
      status: async (): Promise<void> => {
        rmSync(LIB, { recursive: true, force: true })
        const missing = await jreq('GET', '/api/v1/stage3d-library')
        check(missing.status === 200 && missing.body?.ok === true && missing.body?.ready === false && missing.body?.reason === 'dir_missing' && missing.body?.dir === LIB, `目录缺席报 dir_missing 且正常 200（实得 ${missing.status}/${missing.body?.reason}）`)

        mkdirSync(LIB, { recursive: true })
        const noCatalog = await jreq('GET', '/api/v1/stage3d-library')
        check(noCatalog.status === 200 && noCatalog.body?.reason === 'catalog_missing' && noCatalog.body?.itemCount === 0, `缺 catalog.json 报 catalog_missing（实得 ${noCatalog.body?.reason}）`)

        writeCatalog('')
        const emptyFile = await jreq('GET', '/api/v1/stage3d-library')
        check(emptyFile.body?.reason === 'catalog_unreadable', `空文件报 catalog_unreadable（实得 ${emptyFile.body?.reason}）`)

        writeCatalog({ version: 1, items: [{ id: 'bad id', kind: 'motion' }] })
        const badIdShape = await jreq('GET', '/api/v1/stage3d-library')
        check(badIdShape.status === 200 && badIdShape.body?.ready === false && badIdShape.body?.reason === 'catalog_shape', `条目 id 含空格报 catalog_shape（实得 ${badIdShape.body?.reason}）`)

        writeCatalog({
          version: 1,
          items: [
            { id: 'dup', kind: 'motion' },
            { id: 'dup', kind: 'motion' },
          ],
        })
        check((await jreq('GET', '/api/v1/stage3d-library')).body?.reason === 'catalog_shape', '重复条目 id 判 catalog_shape')
        writeCatalog({ version: 1, noItemsHere: true })
        check((await jreq('GET', '/api/v1/stage3d-library')).body?.reason === 'catalog_shape', 'items 不是数组判 catalog_shape')

        const v1 = writeCatalogTagged(validCatalog())
        writeFixtureFiles()
        const ready = await jreq('GET', '/api/v1/stage3d-library')
        check(ready.status === 200 && ready.body?.ready === true && ready.body?.reason === null, `有效清单报就绪（实得 ${JSON.stringify(ready.body?.reason)}）`)
        check(ready.body?.itemCount === 76 && ready.body?.counts?.motion === 73 && ready.body?.counts?.character === 1, `就绪回传条目数与分类计数（实得 ${ready.body?.itemCount}/${JSON.stringify(ready.body?.counts)}）`)
        check(ready.body?.preparedAt === v1.preparedAt && Array.isArray(ready.body?.groups?.motion) && ready.body.groups.motion.length === 2, '就绪回传 preparedAt 与分组表')
        check(egress === 0, 'status 节全程零出网')
      },

      items: async (): Promise<void> => {
        writeCatalogTagged(validCatalog())
        const noKind = await jreq('GET', '/api/v1/stage3d-library/items')
        check(noKind.status === 400 && noKind.body?.error?.code === 'bad_kind', `缺 kind 拒 400 bad_kind（实得 ${noKind.status}/${noKind.body?.error?.code}）`)
        const badKind = await jreq('GET', '/api/v1/stage3d-library/items?kind=Character')
        check(badKind.status === 400 && badKind.body?.error?.code === 'bad_kind', 'kind 大小写不匹配同样拒 400')

        const page1 = await jreq('GET', '/api/v1/stage3d-library/items?kind=motion')
        check(page1.status === 200 && page1.body?.ok === true && page1.body?.ready === true && page1.body?.total === 73 && page1.body?.limit === 60 && page1.body?.offset === 0 && page1.body?.items?.length === 60, `动作默认页 60 条、total 73（实得 ${page1.body?.items?.length}/${page1.body?.total}/${page1.body?.limit}）`)
        const ids = (page1.body.items as { id: string }[]).map((x) => x.id)
        check(ids[0] === 'm2' && ids[1] === 'm3' && ids[2] === 'm1' && ids[3] === 'mf-1', '排序按 catalog 的 order（源目录序号）而非条目书写顺序')

        const clamp = await jreq('GET', '/api/v1/stage3d-library/items?kind=motion&limit=9999')
        check(clamp.body?.limit === 500 && clamp.body?.items?.length === 73, `limit 超上限夹到 500（实得 ${clamp.body?.limit}）`)
        for (const bad of ['0', '-5', 'abc']) {
          const r = await jreq('GET', `/api/v1/stage3d-library/items?kind=motion&limit=${bad}`)
          check(r.body?.limit === 60, `limit=${bad} 回落缺省 60（实得 ${r.body?.limit}）`)
        }
        const tail = await jreq('GET', '/api/v1/stage3d-library/items?kind=motion&offset=60')
        check(tail.body?.total === 73 && tail.body?.items?.length === 13 && tail.body.items[0]?.id === 'mf-58', `offset=60 取回尾段 13 条且 total 不变（实得 ${tail.body?.items?.length}）`)
        const pastEnd = await jreq('GET', '/api/v1/stage3d-library/items?kind=motion&offset=500')
        check(pastEnd.body?.items?.length === 0 && pastEnd.body?.offset === 500 && pastEnd.body?.total === 73, `offset 越过总数回空页且原样回显（实得 ${JSON.stringify(pastEnd.body?.offset)}/${pastEnd.body?.items?.length}）`)
        const badOffset = await jreq('GET', '/api/v1/stage3d-library/items?kind=motion&offset=abc')
        check(badOffset.body?.offset === 0 && badOffset.body?.items?.length === 60, '非法 offset 回落 0 取首页')

        const byKey = await jreq('GET', '/api/v1/stage3d-library/items?kind=motion&group=move&limit=200')
        const byLabel = await jreq('GET', '/api/v1/stage3d-library/items?kind=motion&group=位移&limit=200')
        check(byKey.body?.total === 72 && byLabel.body?.total === 72, `分组键与分组名两种写法都命中（实得 ${byKey.body?.total}/${byLabel.body?.total}）`)
        const combat = await jreq('GET', '/api/v1/stage3d-library/items?kind=motion&group=combat')
        check(combat.body?.total === 1 && combat.body.items[0]?.id === 'm2', '分组过滤收窄到单条')

        const qName = await jreq('GET', '/api/v1/stage3d-library/items?kind=motion&q=挥剑')
        check(qName.body?.total === 1 && qName.body.items[0]?.id === 'm1', 'q 命中主名')
        const qEn = await jreq('GET', '/api/v1/stage3d-library/items?kind=motion&q=FILLER%2070')
        check(qEn.body?.total === 1 && qEn.body.items[0]?.id === 'mf-70', 'q 大小写不敏感命中英文名且不误配前缀同号条目')
        const qDesc = await jreq('GET', '/api/v1/stage3d-library/items?kind=motion&q=locomotion')
        check(qDesc.body?.total === 1 && qDesc.body.items[0]?.id === 'm3', 'q 命中说明文本')
        const qGroup = await jreq('GET', '/api/v1/stage3d-library/items?kind=motion&q=战斗&limit=200')
        check(qGroup.body?.total === 1 && qGroup.body.items[0]?.id === 'm2', 'q 命中分组名')

        const chars = await jreq('GET', '/api/v1/stage3d-library/items?kind=character')
        check(chars.body?.items?.[0]?.id === 'c1' && chars.body.items[0].heightM === 1.805, '角色条目回传身高元数据')
        const prims = await jreq('GET', '/api/v1/stage3d-library/items?kind=primitive')
        check(prims.body?.items?.[0]?.model === null, '几何体无正文模型回传 null 而不是空串')

        const leak = JSON.stringify(page1.body).includes(LIB) || JSON.stringify(chars.body).includes(LIB)
        check(!leak, '清单回传不含库目录绝对路径（catalog 只存相对路径）')

        writeCatalog({ version: 1, items: 'not-an-array' })
        const notReady = await jreq('GET', '/api/v1/stage3d-library/items?kind=motion')
        check(notReady.status === 200 && notReady.body?.ready === false && notReady.body?.reason === 'catalog_shape' && notReady.body?.items?.length === 0, `未就绪时清单 200 空页（实得 ${notReady.status}/${JSON.stringify(notReady.body?.items)}）`)
        const notReadyKind = await jreq('GET', '/api/v1/stage3d-library/items?kind=nope')
        check(notReadyKind.status === 400, '未就绪也不放松 kind 校验（判据先于盘面）')
        writeCatalogTagged(validCatalog())
        check(egress === 0, 'items 节全程零出网')
      },

      asset: async (): Promise<void> => {
        writeCatalogTagged(validCatalog())
        writeFixtureFiles() // 单节执行入口：正文与封面文件不依赖 status 节先跑过
        const badField = await jreq('GET', '/api/v1/stage3d-library/asset?id=c1&field=image')
        check(badField.status === 400 && badField.body?.error?.code === 'bad_field', `field 非 model/cover 拒 400 bad_field（实得 ${badField.status}/${badField.body?.error?.code}）`)
        for (const badId of ['', 'x'.repeat(65), '../etc/passwd', 'a%5Cb', 'c1.fbx']) {
          const r = await assetGet(`?id=${badId}&field=model`)
          check(r.status === 400, `id「${badId.slice(0, 20)}」形态非法拒 400（实得 ${r.status}）`)
        }
        const unknown = await assetGet('?id=nope&field=model')
        check(unknown.status === 404 && (await errCode(unknown)) === 'not_found', `不在册条目拒 404（实得 ${unknown.status}）`)
        const noCover = await assetGet('?id=pr1&field=cover')
        check(noCover.status === 404 && (await errCode(noCover)) === 'no_asset', '条目该字段为空拒 404 no_asset')
        const noModel = await assetGet('?id=p1&field=model')
        check(noModel.status === 404 && (await errCode(noModel)) === 'no_asset', '几何体取正文模型拒 404 no_asset')

        const full = await assetGet('?id=c1&field=model')
        const etag = full.headers.get('etag') ?? ''
        const buf = Buffer.from(await full.arrayBuffer())
        check(full.status === 200 && full.headers.get('accept-ranges') === 'bytes' && full.headers.get('cache-control') === 'private, max-age=86400' && full.headers.get('content-type') === 'application/octet-stream', `正文流回传 Range 能力头（实得 ${JSON.stringify([...full.headers])}）`)
        check(buf.equals(FBX_MAIN) && full.headers.get('content-length') === '700', '整份字节与盘上正文逐位一致')
        check(/^"[0-9a-f]+-[0-9a-f]+"$/.test(etag), `ETag 形如 size-mtime 十六进制（实得 ${etag}）`)
        const reval = await assetGet('?id=c1&field=model', { 'if-none-match': etag })
        check(reval.status === 304 && (await reval.arrayBuffer()).byteLength === 0, 'If-None-Match 命中回 304 空体')

        const mid = await assetGet('?id=c1&field=model', { range: 'bytes=100-103' })
        const midBuf = Buffer.from(await mid.arrayBuffer())
        check(mid.status === 206 && mid.headers.get('content-range') === 'bytes 100-103/700' && midBuf.equals(FBX_MAIN.subarray(100, 104)), `闭区间 Range 回 206 精确切片（实得 ${mid.status}/${mid.headers.get('content-range')}）`)
        const open = await assetGet('?id=c1&field=model', { range: 'bytes=690-' })
        check(open.status === 206 && Buffer.from(await open.arrayBuffer()).equals(FBX_MAIN.subarray(690)), '开区间 Range 取到文件尾')
        const suffix = await assetGet('?id=c1&field=model', { range: 'bytes=-5' })
        check(suffix.status === 206 && suffix.headers.get('content-range') === 'bytes 695-699/700' && Buffer.from(await suffix.arrayBuffer()).equals(FBX_MAIN.subarray(695)), `后缀 Range 取末尾 5 字节而不是开头（实得 ${suffix.headers.get('content-range')}）`)
        for (const bad of ['bytes=abc', 'bytes=', 'bytes=-0', 'bytes=699-690', 'bytes=700-']) {
          const r = await assetGet('?id=c1&field=model', { range: bad })
          check(r.status === 416 && r.headers.get('content-range') === null, `Range「${bad}」拒 416（实得 ${r.status}）`)
        }
        const cover = await assetGet('?id=c1&field=cover')
        check(cover.status === 200 && cover.headers.get('content-type') === 'image/png' && Buffer.from(await cover.arrayBuffer()).equals(PNG_BYTES), '封面按扩展名给 mime 且字节一致')
        const motionBody = await assetGet('?id=m1&field=model')
        check(motionBody.status === 200 && Buffer.from(await motionBody.arrayBuffer()).equals(FBX_M1), '动作正文流字节一致')

        const withGhost = { ...validCatalog() }
        withGhost.items.push({ id: 'ghost-1', kind: 'motion', order: 999, name: '幽灵条目', nameEn: 'Ghost', desc: '', group: '位移', groupKey: 'move', model: 'models/ghost.fbx', cover: null, bytes: 128, coverBytes: null, durationSec: 1, heightM: null, bones: 1, bonesDriven: 1, bonesUnbound: 0 })
        writeCatalog(withGhost)
        const gone = await assetGet('?id=ghost-1&field=model')
        check(gone.status === 404 && (await errCode(gone)) === 'asset_missing', '记账在册但盘上无件拒 404 asset_missing')
        writeFileSync(join(LIB, 'models', 'ghost.fbx'), FBX_GHOST)
        const revived = await assetGet('?id=ghost-1&field=model')
        check(revived.status === 200 && Buffer.from(await revived.arrayBuffer()).equals(FBX_GHOST), '盘上补件后立即可取（缺件判定不粘负缓存）')

        const withEscape = { ...validCatalog() }
        withEscape.items.push({ id: 'esc-1', kind: 'motion', order: 998, name: '越界上跳', nameEn: 'Escape', desc: '', group: '位移', groupKey: 'move', model: '../outside.fbx', cover: null, bytes: 1, coverBytes: null, durationSec: 1, heightM: null, bones: 1, bonesDriven: 1, bonesUnbound: 0 })
        withEscape.items.push({ id: 'esc-2', kind: 'motion', order: 997, name: '越界绝对', nameEn: 'Absolute', desc: '', group: '位移', groupKey: 'move', model: 'C:\\Windows\\system.ini', cover: null, bytes: 1, coverBytes: null, durationSec: 1, heightM: null, bones: 1, bonesDriven: 1, bonesUnbound: 0 })
        writeCatalog(withEscape)
        for (const esc of ['esc-1', 'esc-2']) {
          const r = await assetGet(`?id=${esc}&field=model`)
          check(r.status === 500 && (await errCode(r)) === 'bad_catalog_path', `catalog 记径上跳/绝对路径拒 500 bad_catalog_path（${esc} 实得 ${r.status}）`)
        }
        writeCatalogTagged(validCatalog())
        const after = await jreq('GET', '/api/v1/stage3d-library')
        check(after.body?.ready === true && after.body?.itemCount === 76, `夹具清单还原后就绪（实得 ${after.body?.ready}/${after.body?.itemCount}）`)
        check(egress === 0, 'asset 节全程零出网')
      },

      doc: async (): Promise<void> => {
        const proj = await jreq('POST', '/api/v1/projects', { name: '素材库文档契约', template_key: 'mengbao-episode' })
        if (proj.status !== 201 || !proj.body?.project?.id) throw new Error(`夹具项目创建失败：${JSON.stringify(proj.body)}`)
        const pid = Number(proj.body.project.id)
        const mkStage = async (name: string, doc: unknown): Promise<{ status: number; body: any }> => jreq('POST', `/api/v1/projects/${pid}/stage3d-scenes`, { name, doc })
        const base = { version: 1, environment: { background: '#101010', ground: { visible: true, color: '#202020', grid: true }, lighting: [] }, actors: [], cameras: [{ id: 'c1', name: '机位', position: [0, 1, 4], lookAt: [0, 1, 0], fov: 45 }], activeCameraId: 'c1' }
        const actor = (over: Record<string, unknown>): Record<string, unknown> => ({ id: 'a1', name: '角色', modelAssetId: null, entityId: null, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, pose: 'stand', color: '#ffffff', ...over })

        const legacy = await mkStage('旧版文档', { ...base, actors: [actor({})] })
        const la = legacy.body?.stage?.doc?.actors?.[0]
        check(legacy.status === 201 && la?.presetRef === null && la?.presetKind === null && la?.motionRef === null && la?.motionTime === null, `旧版角色 JSON（无预设四字段）照收并补 null（实得 ${legacy.status}）`)

        const defaultDoc = await jreq('POST', `/api/v1/projects/${pid}/stage3d-scenes`, { name: '默认文档' })
        check(defaultDoc.status === 201 && defaultDoc.body?.stage?.doc?.actors?.[0]?.motionRef === null, '默认文档自带四新键且为空')

        const bound = await mkStage('角色带动作', { ...base, actors: [actor({ presetRef: 'char-01', presetKind: 'character', motionRef: 'mo-001', motionTime: 1.25 })] })
        const ba = bound.body?.stage?.doc?.actors?.[0]
        check(bound.status === 201 && ba?.presetRef === 'char-01' && ba?.presetKind === 'character' && ba?.motionRef === 'mo-001' && ba?.motionTime === 1.25, `预设角色 + 动作放行并原样回读（实得 ${bound.status}）`)

        const onProp = await mkStage('动作挂简模', { ...base, actors: [actor({ presetRef: 'prim-x', presetKind: 'prop', motionRef: 'mo-1' })] })
        check(onProp.status === 400 && onProp.body?.error?.code === 'bad_doc', `动作挂物体类预设拒 400 bad_doc（实得 ${onProp.status}/${onProp.body?.error?.code}）`)
        const onBuiltin = await mkStage('动作挂内置人台', { ...base, actors: [actor({ motionRef: 'mo-1' })] })
        check(onBuiltin.status === 400 && onBuiltin.body?.error?.code === 'bad_doc', '动作挂内置人台（无预设）拒 400 bad_doc')
        const onGlb = await mkStage('动作挂上传模型', { ...base, actors: [actor({ modelAssetId: 3, motionRef: 'mo-1' })] })
        check(onGlb.status === 400 && onGlb.body?.error?.code === 'bad_doc', '动作挂上传 GLB 拒 400 bad_doc')

        const timeOnly = await mkStage('只有播放头', { ...base, actors: [actor({ motionTime: 2.5 })] })
        check(timeOnly.status === 201 && timeOnly.body?.stage?.doc?.actors?.[0]?.motionTime === 2.5, '只带播放头不带动作放行（无动作时播放头无害）')
        const over = await mkStage('播放头越上限', { ...base, actors: [actor({ presetRef: 'c', presetKind: 'character', motionRef: 'm', motionTime: 601 })] })
        check(over.status === 400 && over.body?.error?.code === 'bad_doc', `motionTime 超 600 拒 400（实得 ${over.status}）`)
        const neg = await mkStage('播放头负数', { ...base, actors: [actor({ presetRef: 'c', presetKind: 'character', motionRef: 'm', motionTime: -0.5 })] })
        check(neg.status === 400 && neg.body?.error?.code === 'bad_doc', 'motionTime 负数拒 400')

        const typo = await mkStage('字段名笔误', { ...base, actors: [actor({ motionref: 'mo-1' })] })
        check(typo.status === 400 && typo.body?.error?.code === 'bad_doc', '动作字段大小写笔误被 strictObject 拒收')

        const patched = await jreq('PATCH', `/api/v1/stage3d-scenes/${bound.body.stage.id}`, { doc: { ...base, actors: [actor({ presetRef: 'char-02', presetKind: 'character', motionRef: 'mo-002', motionTime: 0 })] } })
        check(patched.status === 200 && patched.body?.stage?.doc?.actors?.[0]?.motionRef === 'mo-002', 'PATCH 换带动作文档放行')
        const patchBad = await jreq('PATCH', `/api/v1/stage3d-scenes/${bound.body.stage.id}`, { doc: { ...base, actors: [actor({ presetKind: 'primitive', presetRef: 'p', motionRef: 'mo-x' })] } })
        check(patchBad.status === 400 && patchBad.body?.error?.code === 'bad_doc', 'PATCH 塞非法动作组合同样拒 400')
        check(egress === 0, 'doc 节全程零出网')
      },

      real: async (): Promise<void> => {
        const REAL = join(REPO_ROOT, 'workspace', 'stage3d-library')
        if (!existsSync(join(REAL, 'catalog.json'))) {
          checker.skip('本机未准备 workspace/stage3d-library 真实素材库，真实盘面五组对账显式跳过')
          return
        }
        const rd = readStage3dLibraryStatus(REAL)
        check(rd.ready === true && rd.reason === null, `真实库就绪（实得 ready=${rd.ready}/${rd.reason}）`)
        const kinds = ['character', 'motion', 'primitive', 'prop'] as const
        const all: ReturnType<typeof listStage3dItems>['items'] = []
        for (const kind of kinds) {
          let offset = 0
          let total = -1
          for (;;) {
            const page = listStage3dItems({ kind, limit: '500', offset: String(offset) }, REAL)
            all.push(...page.items)
            offset += page.items.length
            total = page.total
            if (page.items.length === 0 || offset >= page.total) break
          }
          check(total === offset, `${kind} 类分页取尽：累计 ${offset} 条 = total ${total}`)
        }
        check(all.length === rd.itemCount, `全类目分页合计 = itemCount（实得 ${all.length}/${rd.itemCount}）`)
        for (const kind of kinds) {
          const n = all.filter((it) => it.kind === kind).length
          check(rd.counts[kind] === n, `counts.${kind}=${rd.counts[kind]} 与清单实数一致`)
          const groups = rd.groups[kind] ?? []
          const sum = groups.reduce((acc, g) => acc + g.count, 0)
          check(groups.length === 0 || sum === n, `${kind} 分组计数合计 ${sum} = 条目数 ${n}`)
        }
        check(typeof rd.preparedAt === 'string' && rd.preparedAt.length > 0, '就绪回传 preparedAt')
        check(!JSON.stringify(all).includes('sourceDir'), '清单条目不泄漏归一源目录字段')

        let missModel = 0
        let sizeMismatch = 0
        let coverMiss = 0
        let coverMismatch = 0
        for (const it of all) {
          if (it.model) {
            const abs = join(REAL, ...it.model.split(/[/\\]/))
            if (!existsSync(abs) || !statSync(abs).isFile()) missModel += 1
            else if (it.bytes !== statSync(abs).size) sizeMismatch += 1
          }
          if (it.cover) {
            const abs = join(REAL, ...it.cover.split(/[/\\]/))
            if (!existsSync(abs)) coverMiss += 1
            else if (it.coverBytes !== statSync(abs).size) coverMismatch += 1
          }
        }
        const withModel = all.filter((it) => it.model).length
        const withCover = all.filter((it) => it.cover).length
        check(missModel === 0 && sizeMismatch === 0, `${withModel} 件正文全部在盘且字节与 catalog 记账一致（缺失 ${missModel}，不符 ${sizeMismatch}）`)
        check(coverMiss === 0 && coverMismatch === 0, `${withCover} 件封面全部在盘且字节与记账一致（缺失 ${coverMiss}，不符 ${coverMismatch}）`)

        const chars = all.filter((it) => it.kind === 'character')
        check(chars.length > 0 && chars.every((c) => (c.heightM ?? 0) > 0 && (c.bones ?? 0) >= 1 && (c.model ?? '').endsWith('.fbx')), `角色 ${chars.length} 具：身高在册、骨架非空、正文为 FBX`)
        const motions = all.filter((it) => it.kind === 'motion')
        const unbound = motions.filter((m) => (m.bonesUnbound ?? 0) !== 0).length
        check(motions.length > 0 && unbound === 0, `${motions.length} 段动作零未绑骨骼（clip 轨道全部落骨架；未绑计 ${unbound}）`)
        const drift = motions.filter((m) => m.bones != null && m.bonesDriven != null && m.bonesUnbound != null && m.bonesDriven + m.bonesUnbound !== m.bones).length
        check(drift === 0, `动作骨骼记账自洽 driven+unbound=bones（违例 ${drift}）`)
        const noDur = motions.filter((m) => (m.durationSec ?? 0) <= 0).length
        check(noDur === 0, `动作时长全部为正（违例 ${noDur}）`)
        check(egress === 0, 'real 节全程零出网')
      },
    }

    await runSections({ log, title: 'STAGE3D-LIB', checker, sections: SECTIONS, runners: S, cleanup: envCleanup })
  } finally {
    globalThis.fetch = origFetch
  }
}

void main()
