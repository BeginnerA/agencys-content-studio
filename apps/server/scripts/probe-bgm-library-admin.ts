/**
 * 音乐库维护面探针（曲库目录真源 + 维护路由 + 授权到期判定 + 跨文件字面量契约）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-bgm-library-admin.ts [--section=dir|tracks|expiry|contracts]
 *
 * 判据取向：断言一律走 app.request 的真实 HTTP 入口，不直调 service 函数——维护页点的就是这些路由，
 *   服务层自己绿不代表路由把 404/409 与稳定 code 带了出来（漏包 wb() 时错误会整体塌成 400 bad_request）。
 * 隔离：isolatedEnv 临时库 + 临时曲库目录；音频是探针自造的合法 WAV 与坏字节，零网络、零真实曲目。
 *   ffprobe 缺席时「时长探得出」这类前置缺失走显式跳过，不拿恒真断言冒充通过。
 *
 * 退出码：0 = 无失败断言；1 = 有失败断言。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { eq } from 'drizzle-orm'
import { isolatedEnv, makeChecker, REPO_ROOT, runSections, type Checker } from './probe-lib'

const { tmp, cleanup } = isolatedEnv('bgmlibadm')
const SECTIONS = ['dir', 'tracks', 'expiry', 'contracts'] as const
const srv = (...parts: string[]): string => join(REPO_ROOT, 'apps', 'server', 'src', ...parts)
const web = (...parts: string[]): string => join(REPO_ROOT, 'apps', 'web', 'src', ...parts)

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-bgm-library-admin')
const checker: Checker = makeChecker(log)
const check = checker.check

const { app } = await import('../src/app')
const { db } = await import('../src/db')
const { settings } = await import('../src/db/schema')
const admin = await import('../src/services/bgm-library-admin')
// 侧车落点复用后端同名实现（去音频扩展名再接 .bgm.json）：探针自己拼一次就等于放第二份定义
const { bgmSidecarPath } = await import('../src/services/bgm-library')
const API = '/api/v1'

type Resp = { status: number; body: Record<string, any> }
const errCode = (r: Resp): string => String(r.body?.error?.code ?? '')

/** JSON 请求（曲库端点一律走查询参数定位曲目，所以 path 里带 ?name=） */
async function call(method: string, path: string, json?: unknown): Promise<Resp> {
  const res = await app.request(`${API}${path}`, {
    method,
    ...(json === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(json) }),
  })
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> }
}

async function upload(path: string, form: FormData): Promise<Resp> {
  const res = await app.request(`${API}${path}`, { method: 'POST', body: form })
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> }
}

/** 单文件上传表单（字段名固定 file，与路由约定一致） */
function trackForm(name: string, data: Uint8Array<ArrayBuffer>, mime = 'audio/wav'): FormData {
  const form = new FormData()
  form.append('file', new File([data], name, { type: mime }))
  return form
}

/** 清掉目录设置项，让每节从「未配置」起步，不依赖上一节留下的状态 */
async function clearDirSetting(): Promise<void> {
  await db.delete(settings).where(eq(settings.key, admin.BGM_DIR_SETTING_KEY))
}

/** 合法 WAV（8kHz / 16bit / 单声道 / 0.5s）：ffprobe 在场时时长必须探得出 */
function wavBytes(): Uint8Array<ArrayBuffer> {
  const data = Buffer.alloc(4000 * 2)
  const head = Buffer.alloc(44)
  head.write('RIFF', 0)
  head.writeUInt32LE(36 + data.length, 4)
  head.write('WAVE', 8)
  head.write('fmt ', 12)
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20) // PCM
  head.writeUInt16LE(1, 22) // 单声道
  head.writeUInt32LE(8000, 24)
  head.writeUInt32LE(8000 * 2, 28)
  head.writeUInt16LE(2, 32)
  head.writeUInt16LE(16, 34)
  head.write('data', 36)
  head.writeUInt32LE(data.length, 40)
  return new Uint8Array(Buffer.concat([head, data]))
}
const WAV_BYTES = wavBytes()

/** 递归列出 .ts 源文件（契约节按文件面扫真源单点） */
function tsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) tsFiles(abs, out)
    else if (entry.name.endsWith('.ts')) out.push(abs)
  }
  return out
}

await runSections({
  log,
  title: 'BGM-LIBRARY-ADMIN',
  checker,
  cleanup,
  sections: SECTIONS,
  registry: async () => {
    const { initDb } = await import('../src/db')
    await initDb()
    check(true, '初始化隔离库完成（零真实执行）')
  },
  runners: {
    // ================= dir：目录真源（设置项优先于环境变量） =================
    dir: async () => {
      delete process.env.MONTAGE_BGM_DIR
      await clearDirSetting()

      const empty = await call('GET', '/bgm-library')
      check(empty.status === 200 && empty.body.ok === true, '未配置目录时清单端点照常 200（空曲库不是错误）')
      check(empty.body.dir === null && empty.body.dirSource === 'none' && empty.body.exists === false, '未配置 → dir=null / 来源=none / 目录不存在')
      check(Array.isArray(empty.body.tracks) && empty.body.tracks.length === 0 && empty.body.stats.total === 0, '未配置 → 空清单与零统计')
      check((empty.body.vocab?.moods as string[])?.includes('温情'), '词表随清单下发（维护页不另抄一份枚举）')

      const blocked = await call('DELETE', '/bgm-library/tracks?name=x.mp3')
      check(blocked.status === 409 && errCode(blocked) === 'dir_missing', '目录未配置时删曲 → 409 dir_missing（状态码没被塌成 400）')

      const rel = await call('PUT', '/bgm-library/dir', { dir: 'bgm\\relative' })
      check(rel.status === 400 && errCode(rel) === 'bad_dir', '相对路径 → 400 bad_dir')
      const fileAsDir = join(tmp, 'not-a-dir.txt')
      writeFileSync(fileAsDir, 'x', 'utf8')
      const notDir = await call('PUT', '/bgm-library/dir', { dir: fileAsDir })
      check(notDir.status === 400 && errCode(notDir) === 'bad_dir', '指向已存在的普通文件 → 400 bad_dir（不当目录收下）')

      const libDir = join(tmp, 'lib-a')
      const set = await call('PUT', '/bgm-library/dir', { dir: libDir })
      check(set.status === 200 && set.body.created === true && set.body.source === 'settings', '设定不存在的目录 → 当场创建并回报 created')
      check(existsSync(libDir) && statSync(libDir).isDirectory(), '设定的目录确已在盘上建出')
      const rows = await db.select().from(settings).where(eq(settings.key, admin.BGM_DIR_SETTING_KEY))
      check(rows.length === 1 && String(JSON.parse(rows[0]!.value).dir) === resolve(libDir), '目录按单一设置键落库（设置行就是真源）')
      const listed = await call('GET', '/bgm-library')
      check(listed.body.dirSource === 'settings' && listed.body.exists === true, '回读清单标明来源为设置（页面据此告诉用户去哪儿改）')

      // 优先级：设置项有值时环境变量不得反超；清掉设置项后环境变量接管
      const envDir = join(tmp, 'lib-env')
      mkdirSync(envDir, { recursive: true })
      process.env.MONTAGE_BGM_DIR = envDir
      check((await admin.resolveBgmLibraryDir()) === resolve(libDir), '设置与环境变量并存 → 设置优先（环境变量不反超）')
      await call('PUT', '/bgm-library/dir', { dir: '' })
      check((await admin.resolveBgmLibraryDir()) === envDir, '空值清掉设置项 → 退回环境变量（存量部署不被页面打断）')
      const cleared = await call('GET', '/bgm-library')
      check(cleared.body.dirSource === 'env' && cleared.body.dir === envDir, '清空后清单标明来源为环境变量')
      delete process.env.MONTAGE_BGM_DIR
      check((await admin.resolveBgmLibraryDir()) === null, '设置与环境变量都缺 → null（选曲按空曲库处理，不抛错）')

      // 设置行损坏：退回环境变量，而不是把维护页与选曲链一起带崩
      process.env.MONTAGE_BGM_DIR = envDir
      await clearDirSetting()
      await db.insert(settings).values({ key: admin.BGM_DIR_SETTING_KEY, value: '{坏 JSON', updatedAt: Date.now() })
      check((await admin.resolveBgmLibraryDir()) === envDir, '设置行损坏 → 退回环境变量（维护页不拖垮选曲链）')
      const brokenList = await call('GET', '/bgm-library')
      check(brokenList.status === 200 && brokenList.body.dirSource === 'env', '设置行损坏时清单端点仍返回可用结果')
      await clearDirSetting()
      delete process.env.MONTAGE_BGM_DIR
    },

    // ================= tracks：导入 / 侧车 / 试听 / 删除 =================
    tracks: async () => {
      delete process.env.MONTAGE_BGM_DIR
      await clearDirSetting()
      const libDir = resolve(join(tmp, 'lib-tracks'))
      await call('PUT', '/bgm-library/dir', { dir: libDir })
      const trackOf = async (name: string): Promise<Record<string, any> | undefined> => ((await call('GET', '/bgm-library')).body.tracks as Array<Record<string, any>>).find((t) => t.name === name)

      const first = '追逐[mood=紧张].wav'
      const imported = await upload('/bgm-library/tracks', trackForm(first, WAV_BYTES))
      check(imported.status === 201 && imported.body.name === first && imported.body.renamed === false, 'multipart 导入 → 201 与原名（中文名原样落盘）')
      check(existsSync(join(libDir, first)), '导入的曲目落在曲库目录内')

      const dup = await upload('/bgm-library/tracks', trackForm(first, WAV_BYTES))
      check(dup.status === 201 && dup.body.renamed === true && dup.body.name === '追逐[mood=紧张]-2.wav', '重名导入不覆盖：自动另存带序号')
      check(existsSync(join(libDir, first)), '重名导入没有顶掉原曲目文件')

      const wrongForm = await call('POST', '/bgm-library/tracks', { name: 'x.mp3' })
      check(wrongForm.status === 400 && errCode(wrongForm) === 'bad_form', '非 multipart 上传 → 400 bad_form')
      const rejected = await upload('/bgm-library/tracks', trackForm('说明.txt', WAV_BYTES, 'text/plain'))
      check(rejected.status === 400 && errCode(rejected) === 'bad_ext', '非曲目扩展名 → 400 bad_ext（不把文本收进曲库）')
      const zeroLen = await upload('/bgm-library/tracks', trackForm('empty.mp3', new Uint8Array(0), 'audio/mpeg'))
      check(zeroLen.status === 400 && errCode(zeroLen) === 'no_file', '零字节上传 → 400 no_file（不落空文件）')

      const list = await call('GET', '/bgm-library')
      const rows = list.body.tracks as Array<Record<string, any>>
      check(list.body.stats.total === 2 && rows.length === 2, '清单只数列内曲目（导入的两支都在）')
      check(rows.map((r) => r.name).join('|') === '追逐[mood=紧张]-2.wav|追逐[mood=紧张].wav', '清单按曲目名排序稳定（同前缀的 -2 在前）')
      const row = rows.find((r) => r.name === first)!
      check(row.hasSidecar === false && row.licensed === false, '无侧车 → 未标授权，缺口可见')
      check(String((row.mood as string[]).join(',')) === '紧张', '无侧车时文件名内联提示兜底出情绪')
      if (list.body.ffprobeAvailable === true) {
        check(typeof row.durationSec === 'number' && Math.abs(Number(row.durationSec) - 0.5) < 0.05, '合法 WAV 时长探得出（≈0.5s，页面时长列有真值）')
        check(list.body.stats.undecodable === 0, '两支都是合法 WAV → 损坏计数为 0')
      } else {
        check(row.durationSec === null && list.body.stats.undecodable === 0, '无 ffprobe → 时长留空且损坏计数不冒充')
        checker.skip('本机无 ffprobe：时长探测腿未跑')
      }

      // —— 侧车写入：只合并出现的字段 ——
      const firstSidecar = bgmSidecarPath(join(libDir, first))
      writeFileSync(firstSidecar, JSON.stringify({ mood: '紧张', custom_note: '手写批注别丢' }, null, 2), 'utf8')
      const saved = await call('PUT', `/bgm-library/tracks?name=${encodeURIComponent(first)}`, {
        mood: '紧张, 反转 , 紧张',
        style: ['电子'],
        stems: 'instrumental',
        bpm: 92.6,
        desc: '  追逐戏  ',
        license: { source: '曲多多', order_id: 'o-1', scope: 'commercial', expires: '2030-01-01' },
      })
      check(saved.status === 200 && saved.body.ok === true, '保存侧车 → 200（曲目按查询参数定位）')
      const sidecar = (): Record<string, any> => JSON.parse(readFileSync(firstSidecar, 'utf8'))
      check(JSON.stringify(sidecar().mood) === JSON.stringify(['紧张', '反转']), '标签按共享切词刀去重去空（读写同一把刀）')
      check(sidecar().custom_note === '手写批注别丢', '只合并出现的字段：人工手写的额外键原样保留')
      check(sidecar().bpm === 93 && sidecar().desc === '追逐戏', 'BPM 取整、备注去首尾空白后落盘')
      check(sidecar().license?.source === '曲多多' && sidecar().license?.scope === 'commercial', '授权溯源整块落盘')
      check((await trackOf(first))?.licenseOrderId === 'o-1', '清单读侧带出授权单号（写侧整块替换，页面拿不到就回传不了）')
      check(typeof saved.body.sidecarHash === 'string' && String(saved.body.sidecarHash).length >= 8, '回执带侧车哈希（首用复制入库的幂等刷新靠它）')

      const untouched = await call('PUT', `/bgm-library/tracks?name=${encodeURIComponent(first)}`, { bpm: 120 })
      check(untouched.status === 200 && sidecar().bpm === 120 && JSON.stringify(sidecar().mood) === JSON.stringify(['紧张', '反转']), '改单字段不牵连其余（未带的键维持原值）')

      const badVals = await call('PUT', `/bgm-library/tracks?name=${encodeURIComponent(first)}`, { stems: 'drums', bpm: 0 })
      check(badVals.status === 200 && sidecar().stems === null && sidecar().bpm === null, '非枚举分轨与零 BPM 归 null（不写脏值进侧车）')

      const nonEnum = await call('PUT', `/bgm-library/tracks?name=${encodeURIComponent(first)}`, { mood: ['抽象蓝'] })
      check(nonEnum.status === 200 && (await trackOf(first))?.mood.length === 0, '非枚举情绪写侧不吞、读侧按枚举筛空（页面据此提示只按时长选曲）')
      await call('PUT', `/bgm-library/tracks?name=${encodeURIComponent(first)}`, { mood: ['紧张', '反转'], style: null, license: { scope: 'personal' } })
      const partial = await trackOf(first)
      check((partial?.mood as string[])?.includes('紧张') && (partial?.style as string[])?.length === 0 && partial?.licenseSource === null, '清空分轨与只留档位的授权按请求落地（授权缺来源仍算未授权）')

      // —— 坏侧车 + 坏音频：显形而不是静默回退 ——
      const broken = join(libDir, '坏侧车.wav')
      writeFileSync(broken, Buffer.from('这不是音频内容'))
      const brokenSidecar = bgmSidecarPath(broken)
      writeFileSync(brokenSidecar, '{不是 JSON', 'utf8')
      const refuse = await call('PUT', '/bgm-library/tracks?name=%E5%9D%8F%E4%BE%A7%E8%BD%A6.wav', { mood: ['紧张'] })
      check(refuse.status === 409 && errCode(refuse) === 'sidecar_invalid', '侧车坏 JSON → 409 拒绝覆盖（不冲掉手写内容）')
      check(readFileSync(brokenSidecar, 'utf8') === '{不是 JSON', '被拒绝的保存没有改动盘上侧车')
      const brokenRow = await trackOf('坏侧车.wav')
      check(brokenRow?.sidecarInvalid === true, '坏侧车在清单里显形（选曲会静默回退文件名，页面把它摆上台面）')
      if ((await call('GET', '/bgm-library')).body.ffprobeAvailable === true) {
        check(brokenRow?.durationSec === null && (await call('GET', '/bgm-library')).body.stats.undecodable === 1, '坏字节曲目探不出时长 → 计入损坏数')
      } else {
        checker.skip('本机无 ffprobe：损坏曲目判定腿未跑')
      }

      // —— 寻址护栏 ——
      const traversal = await call('PUT', '/bgm-library/tracks?name=../outside.wav', { mood: ['紧张'] })
      check(traversal.status === 400 && errCode(traversal) === 'bad_name', '斜杠式曲名 → 400 bad_name（写面锁在目录内）')
      const backslash = await call('DELETE', '/bgm-library/tracks?name=..%5Coutside.wav')
      check(backslash.status === 400 && errCode(backslash) === 'bad_name', '反斜杠式曲名 → 400 bad_name')
      const absent = await call('GET', '/bgm-library/tracks/file?name=%E6%B2%A1%E6%9C%89%E8%BF%99%E6%94%AF.mp3')
      check(absent.status === 404 && errCode(absent) === 'not_found', '目录内不存在的曲目试听 → 404 not_found（不是 400）')
      const notTrack = await call('DELETE', '/bgm-library/tracks?name=outside.txt')
      check(notTrack.status === 400 && errCode(notTrack) === 'bad_name', '非曲目扩展名的删除请求 → 400 bad_name（删面锁在曲目内）')
      check(!existsSync(join(tmp, 'outside.wav')), '穿越式请求没有在曲库外落任何文件')

      // —— 试听流 ——
      const full = await app.request(`${API}/bgm-library/tracks/file?name=${encodeURIComponent(first)}`)
      check(full.status === 200 && full.headers.get('accept-ranges') === 'bytes', '试听 → 200 且声明 Accept-Ranges')
      check(String(full.headers.get('content-type')).startsWith('audio/'), '试听带真实 MIME（不再一律报 mpeg）')
      const ranged = await app.request(`${API}/bgm-library/tracks/file?name=${encodeURIComponent(first)}`, { headers: { range: 'bytes=0-3' } })
      check(ranged.status === 206 && ranged.headers.get('content-range') === `bytes 0-3/${WAV_BYTES.byteLength}`, 'Range → 206 与 Content-Range（拖进度条不整首重下）')
      check((await ranged.arrayBuffer()).byteLength === 4, 'Range 响应只送请求的 4 字节')
      const badRange = await app.request(`${API}/bgm-library/tracks/file?name=${encodeURIComponent(first)}`, { headers: { range: 'bytes=999999-' } })
      check(badRange.status === 416, '越界 Range → 416')

      // —— 删除 ——
      const removed = await call('DELETE', `/bgm-library/tracks?name=${encodeURIComponent(first)}`)
      check(removed.status === 200 && removed.body.sidecarDeleted === true, '删曲 → 200 且同名侧车一并移除')
      check(!existsSync(join(libDir, first)) && !existsSync(firstSidecar), '删曲后音频与侧车都不在盘上')
      const gone = await call('DELETE', `/bgm-library/tracks?name=${encodeURIComponent(first)}`)
      check(gone.status === 404 && errCode(gone) === 'not_found', '重复删除 → 404（不给静默成功）')
      check((await trackOf('追逐[mood=紧张]-2.wav')) !== undefined, '删一支不牵连其余曲目')
    },

    // ================= expiry：授权到期判定的档位、边界与文案 =================
    expiry: async () => {
      const { bgmExpiryOf, BGM_EXPIRY_WARN_DAYS } = await import('../../web/src/lib/bgm-expiry')
      // 固定时钟：本地 2026-12-29 23:59——按日历天算，跨零点不该差出一天
      const now = new Date(2026, 11, 29, 23, 59, 0).getTime()
      const of = (raw: string | null): Record<string, any> | null => bgmExpiryOf(raw, now)
      check(of(null) === null && of('  ') === null, '没填到期日 → 卡片不出这一行（空值不等于已过期）')
      const far = of('2027-06-30')
      check(far?.tone === 'plain' && far?.days === 183 && far?.text === '至 2027-06-30', '离到期还远的日子按弱色文本出「至 …」，不占徽标')
      const cross = of('2027-01-15')
      check(cross?.tone === 'warn' && cross?.days === 17, `跨年日历差算得出（${cross?.days} 天，非字符串比较）`)
      const edge = of('2027-01-28')
      const past = of('2027-01-29')
      check(edge?.days === BGM_EXPIRY_WARN_DAYS && edge?.tone === 'warn' && past?.tone === 'plain', `临期档收在 ${BGM_EXPIRY_WARN_DAYS} 天：多一天即降回弱色（阈值改一处两针同动）`)
      const zero = of('2026-12-29')
      check(zero?.tone === 'warn' && zero?.days === 0 && zero?.text.startsWith('今天到期'), '当天到期算临期不算过期')
      const late = of('2026-12-28')
      check(late?.tone === 'bad' && late?.days === -1 && late?.text === '已过期 · 2026-12-28', '过期一天即红档')
      const free = of('长期')
      check(free?.days === null && free?.tone === 'plain' && !!free?.hint, '自由文本（长期/买断）判不了：显形成「到期 长期」并带解释，既不红也不当没填')
      check(of('2027-02-31')?.days === null, '不存在的日期按判不了处理（Date.UTC 会顺延，回读对不上即拒）')
      const viewSrc = readFileSync(web('views', 'bgm-library', 'index.vue'), 'utf8')
      check(viewSrc.includes('bgmExpiryOf(') && viewSrc.includes("'badge ' + t.expiry.tone"), '卡片按档位挂徽标（判定不接进视图就是死函数）')
    },

    // ================= contracts：跨文件字面量与目录真源单点 =================
    contracts: async () => {
      const routeSrc = readFileSync(srv('routes', 'bgm-library.ts'), 'utf8')
      const apiSrc = readFileSync(web('lib', 'api', 'bgm-library.ts'), 'utf8')
      const webPaths = [...apiSrc.matchAll(/['`]\/api\/v1(\/bgm-library[^'`?]*)/g)].map((m) => m[1])
      check(webPaths.length >= 5, `前端曲库端点字面量被抽出（${webPaths.length} 条）`)
      const mounted = new Set([...routeSrc.matchAll(/bgmLibraryRoutes\.(?:get|put|post|delete)\('([^']+)'/g)].map((m) => m[1]))
      const unmounted = [...new Set(webPaths)].filter((p) => !mounted.has(p))
      check(unmounted.length === 0, `前端每条曲库路径都在路由表注册（缺：${unmounted.join(',') || '无'}）`)

      const navSrc = readFileSync(web('lib', 'nav.ts'), 'utf8')
      const routerSrc = readFileSync(web('router.ts'), 'utf8')
      const entrySrc = readFileSync(web('lib', 'audio-candidates.ts'), 'utf8')
      check(navSrc.includes("to: '/bgm-library'") && navSrc.includes("label: '音乐库'"), '主导航挂载音乐库（侧栏与命令面板同源）')
      check(routerSrc.includes("path: '/bgm-library'") && routerSrc.includes('bgm-library/index.vue'), '路由表把路径挂到音乐库页组件')
      check(/to:\s*'\/bgm-library'/.test(entrySrc), '合成侧入口链接与导航指向同一路径（不各写一套）')
      const composeSrc = readFileSync(web('components', 'run', 'ComposeSettingsModal.vue'), 'utf8')
      const reworkSrc = readFileSync(web('components', 'run', 'compose-input-rework', 'ComposeInputReworkModal.vue'), 'utf8')
      check(composeSrc.includes('BGM_LIBRARY_ENTRY') && reworkSrc.includes('BGM_LIBRARY_ENTRY'), '两处配乐面都挂曲库入口（撞见「没音乐」时看得见去路）')

      // 目录真源单点：除维护模块外，源码里不允许再出现第二处环境变量读取
      const readers = tsFiles(srv())
        .filter((f) => readFileSync(f, 'utf8').includes('MONTAGE_BGM_DIR'))
        .map((f) => f.split(/[\\/]/).pop())
      check(readers.length === 1 && readers[0] === 'bgm-library-admin.ts', `环境变量只在目录真源模块出现（实际：${readers.join(',') || '无'}）`)
      const smartSrc = readFileSync(srv('services', 'smart-bgm.ts'), 'utf8')
      check(smartSrc.includes('resolveBgmLibraryDir(') && smartSrc.includes("from './bgm-library-admin'"), '选曲链经目录真源函数取曲库（页面改目录即时生效）')
      const montageSrc = readFileSync(srv('pipeline', 'actions', 'ffmpeg-merge', 'montage.ts'), 'utf8')
      check(montageSrc.includes('isBgmTrackName('), '混音侧曲目判定复用同一把扩展名刀')
      const adminSrc = readFileSync(srv('services', 'bgm-library-admin.ts'), 'utf8')
      check(adminSrc.includes('tokenizeBgmTags(') && !/function\s+tokenize/.test(adminSrc), '写侧复用读侧切词函数（不出现第二份实现）')
      // 授权块整块替换：编辑弹窗少带一个键，保存一次就抹掉一次曲库里手写的单号
      check(adminSrc.includes('license?.order_id'), '读侧把 order_id 投影成清单字段（页面才有原值可回传）')
      const viewSrc = readFileSync(web('views', 'bgm-library', 'index.vue'), 'utf8')
      const licenseBlock = /const license = \{([\s\S]*?)\n  \}/.exec(viewSrc)?.[1] ?? ''
      const dropped = ['source:', 'order_id:', 'scope:', 'expires:'].filter((k) => !licenseBlock.includes(k))
      check(dropped.length === 0, `保存时回传完整授权块（缺：${dropped.join(' / ') || '无'}）`)
      check(readFileSync(srv('app.ts'), 'utf8').includes("api.route('/', bgmLibraryRoutes)"), '曲库路由挂进 api（漏挂整页 404）')
    },
  },
})
