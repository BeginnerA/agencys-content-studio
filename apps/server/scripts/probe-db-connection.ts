/**
 * 连接面单点探针（libsql 多连接池的等锁真源 + 钱闸读失败不再静默放行）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-db-connection.ts [--section=structure|escape|behavior|e2e]
 *
 * 背景：默认 libsql 客户端是多连接池，PRAGMA busy_timeout 按连接生效——启动期单条 execute 只命中借到的那一条，
 *   池里其余连接的忙等仍是驱动默认的 0，写锁在手时会瞬间抛 SQLITE_BUSY 而非等待；若这类读失败又被吞成「没配预算」，
 *   钱闸就在读不到的那一刻静默放行。曾评估把池收成单连接可物理消除跨连接提交冲突，但那会架空同修订并发写的 409
 *   冲突判定、且事务外的裸读也会因唯一连接被占而响亮抛错，故改为只消除这两个触发条件：忙等真源迁到构造参数 timeout
 *   （对池里每条连接生效）＋钱闸读失败不再被吞。本探针钉的正是这两处修复真正兑现的契约，而非把池收窄。
 *
 * 验的东西：
 *   structure ：DB 客户端只在唯一一处构造，构造参数带 timeout（等锁随构造对每条连接生效）、且不再收成单连接；
 *               连接级等锁 PRAGMA 语句不再出现（真源已迁到构造参数）；journal_mode=WAL、foreign_keys=ON 仍下发。
 *   escape  ：真哨兵。枚举 src 下每一处事务回调体，检查体内是否直接引用了模块级连接对象（应当走传入的
 *               tx/executor，而不是再拿第二条连接）。多连接池下这种写法会静默读到事务前的旧值——所以源码里必须
 *               一处都不留。附带「植入一处违例必被扫到」与「默认形参绑定不计违例」两条自证，防止扫描器退化成恒绿。
 *   behavior：机理针（确定性、不靠时序运气）。其一，构造参数 timeout 落到池里每条连接的 busy_timeout：真模块连接
 *               读到的值≥下限，另建 timeout 为 0 的客户端读到的值为 0——同形状只差 timeout 必翻面，证明真源在构造
 *               参数、判据非恒绿。其二，钱闸读预算失败时响亮抛出、不再被吞成放行；同时读得通但预算为空仍正常放行，
 *               作判别对照，证明抛出专来自读失败。再加零撕裂写：并发独立事务失败即整笔回滚，落库行数恒等于成功提交笔数。
 *   e2e     ：原始报障的真锚。单条 POST 建会话正常受理；并发 POST 建会话 ×8 断言零服务端错误（不再出现 SQLITE_BUSY 引发的 503）。
 *
 * 隔离：isolatedEnv 一次性临时库（独立 studio.db + workspace），e2e 走内存 HTTP（app.request），零真实网络、
 *   零计费（建会话用 deferPlanning 只落事务写、不进规划 LLM）。绝不触碰 data/studio.db 与 workspace/ 真实数据。
 *
 * 退出码：0 = 全部断言通过；非 0 = 有失败。断言文案内不嵌三态词元。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'
import { lexSource } from './lex-source'

const { cleanup: envCleanup } = isolatedEnv('db-connection')

const SECTIONS = ['structure', 'escape', 'behavior', 'e2e'] as const

const HERE = dirname(fileURLToPath(import.meta.url))
const SERVER_ROOT = resolve(HERE, '..')
const SRC_DIR = join(SERVER_ROOT, 'src')
const DB_INDEX = join(SRC_DIR, 'db', 'index.ts')

/** 递归枚举 src 下全部 .ts（与探针其余节共用一次扫描，避免各节各读一遍全仓）。 */
function walkTs(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkTs(abs))
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(abs)
  }
  return out
}

/**
 * 从「代码视图」（注释/字符串/正则已抹成空格、换行与长度不变）里，抽出每一处 `.transaction(` 回调体
 * 的字符区间。定位策略：transaction 左括号后，锚定第一个「形参列表右括号 → 可选 => → 首个 {」，
 * 再花括号配平到闭合 }。这样跨多行的体、模板 ${} 插值里的花括号（lexSource 已按深度保留配对）都能正确闭合，
 * 不靠单行花括号计数那种会漏的启发式。
 */
function transactionBodies(code: string): Array<{ bodyStart: number; bodyEnd: number }> {
  const res: Array<{ bodyStart: number; bodyEnd: number }> = []
  const re = /\.transaction\s*\(/g
  let m: RegExpExecArray | null
  while ((m = re.exec(code))) {
    const from = m.index + m[0].length
    const brace = code.indexOf('{', from)
    if (brace === -1) continue
    // 内联回调的头（transaction( 与函数体 { 之间）形如 `async (tx) => ` / `function (tx) `；
    // 若跳过很远或不含箭头/function，多半是把回调按引用传入（.transaction(fn)），此时第一个 { 属别的语句，跳过。
    const head = code.slice(from, brace)
    if (head.length > 80 || !/=>|function/.test(head)) continue
    let depth = 0
    let j = brace
    for (; j < code.length; j++) {
      const ch = code[j]
      if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) break
      }
    }
    if (depth !== 0) continue // 未闭合：宁可漏报不误吞整文件
    res.push({ bodyStart: brace, bodyEnd: j })
  }
  return res
}

/**
 * 在一个事务体区间内找「直接引用模块级连接对象」的位置：匹配标识符 db（前面不是 . 或词字符，后面不是词字符）。
 * 合法例外（不计违例，均在代码视图里判定，与注释无关）：
 *   - `typeof db`：类型位置，不产生运行期取连接；
 *   - `= db` / `: db`：默认形参或类型标注里的绑定，该 token 本身不发起查询（真正取连接的是后续 db.xxx，
 *     那属另一处调用点，若出现在事务体内仍会被本判据命中）。
 */
function dbRefsInBody(code: string, bodyStart: number, bodyEnd: number): number[] {
  const hits: number[] = []
  const re = /(?<![.\w$])db(?![\w$])/g
  const region = code.slice(bodyStart, bodyEnd + 1)
  let m: RegExpExecArray | null
  while ((m = re.exec(region))) {
    const before = region.slice(Math.max(0, m.index - 8), m.index)
    if (/\btypeof\s+$/.test(before)) continue // 类型引用
    if (/[=:]\s*$/.test(before)) continue // 默认形参 / 类型标注绑定
    hits.push(bodyStart + m.index)
  }
  return hits
}

/** 偏移 → 1 基行号。 */
function lineAt(src: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset && i < src.length; i++) if (src[i] === '\n') line++
  return line
}

/** 取错误链原文（含 cause/code）：drizzle 会把 libsql 的连接占用错误包一层「Failed query」，真身在 cause。 */
function errText(e: unknown): string {
  const parts: string[] = []
  let cur = e as { code?: string; message?: string; cause?: unknown } | undefined
  let guard = 0
  while (cur && guard++ < 4) {
    if (cur.code) parts.push(String(cur.code))
    if (cur.message) parts.push(String(cur.message))
    cur = cur.cause as typeof cur
  }
  return parts.join(' ')
}

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-db-connection')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  // 全量 src 扫描：原始文本 + 代码视图各留一份（结构节读原文，逃逸节读代码视图）。
  const files = walkTs(SRC_DIR).map((abs) => {
    const raw = readFileSync(abs, 'utf8')
    return { abs, rel: relative(SRC_DIR, abs).replace(/\\/g, '/'), raw, code: lexSource(raw).code }
  })
  const dbIndexRaw = files.find((f) => f.rel === 'db/index.ts')?.raw ?? ''

  // ---- structure ----
  const sectionStructure: () => Promise<void> = async () => {
    check(files.length > 0, `src 扫描非空（枚举到 ${files.length} 个 .ts 文件）`)
    const totalCreateClient = files.reduce((n, f) => n + (f.code.match(/createClient\s*\(/g)?.length ?? 0), 0)
    check(totalCreateClient === 1, `模块级客户端构造在全仓 src 只出现一次（实测 ${totalCreateClient} 处）`)
    const ctor = dbIndexRaw.match(/createClient\s*\(\s*\{[\s\S]*?\}\s*\)/)?.[0] ?? ''
    const timeoutMatch = ctor.match(/timeout\s*:\s*(\d+)/)
    const timeoutValue = timeoutMatch ? Number(timeoutMatch[1]) : 0
    check(timeoutValue >= 1000, `构造参数带 timeout 且数值不低于下限（实测 ${timeoutValue}，等锁随构造对每条连接生效）`)
    check(!/concurrency\s*:\s*1\b/.test(ctor), '构造参数未收成单连接（保留默认多连接池，同修订并发写的 409 冲突判定不被架空）')
    check(!/['"`][^'"`\n]*busy_timeout/i.test(dbIndexRaw), 'db/index.ts 不再以执行语句下发连接级 busy_timeout（真源已迁到构造参数；散文说明不计）')
    check(/journal_mode\s*=\s*WAL/.test(dbIndexRaw), 'journal_mode=WAL 仍在启动期下发（文件级特性，保留）')
    check(/foreign_keys\s*=\s*ON/.test(dbIndexRaw), 'foreign_keys=ON 仍在启动期下发（连接级特性，走唯一启动路径）')
  }

  // ---- escape ----
  const sectionEscape: () => Promise<void> = async () => {
    let bodyCount = 0
    const escapes: string[] = []
    for (const f of files) {
      for (const b of transactionBodies(f.code)) {
        bodyCount += 1
        const hits = dbRefsInBody(f.code, b.bodyStart, b.bodyEnd)
        for (const off of hits) escapes.push(`${f.rel}:${lineAt(f.raw, off)}`)
      }
    }
    // 非空哨兵：扫描确实命中了事务体，且 db 标识符在别处大量存在——否则「逃逸=0」可能只是恒绿的假通过。
    const dbIdentTotal = files.reduce((n, f) => n + (f.code.match(/(?<![.\w$])db(?![\w$])/g)?.length ?? 0), 0)
    check(bodyCount > 0, `事务体枚举非空（扫到 ${bodyCount} 个 .transaction 回调体）`)
    check(dbIdentTotal >= 200, `模块连接标识符在 src 大量存在（${dbIdentTotal} 处引用），证明扫描面真实`)
    check(escapes.length === 0, `事务体内零处直接引用模块连接（违例：${escapes.slice(0, 8).join(', ') || '无'}）`)

    // 自证 1：植入一处跨多行的违例（深层块内 db.select），必须被扫到——防止扫描器退化。
    const planted = ['export async function probeFixture(tx: unknown) {', '  return db.transaction(async (t: any) => {', '    await t.run(1)', '    if (true) {', '      for (const _ of [1]) {', '        const rows = await db.select().from(t)', '        void rows', '      }', '    }', '  })', '}'].join('\n')
    const plantedCode = lexSource(planted).code
    const plantedHits = transactionBodies(plantedCode)
      .flatMap((b) => dbRefsInBody(plantedCode, b.bodyStart, b.bodyEnd))
      .map((off) => lineAt(planted, off))
    check(plantedHits.length >= 1 && plantedHits.includes(6), `植入的多行违例被扫到（命中行 ${plantedHits.join(', ') || '无'}，期望含第 6 行）`)

    // 自证 2：默认形参绑定 `ex = db` 与类型引用 `typeof db` 不得计为违例（否则全仓大量合法签名会被误报）。
    const benign = ['export async function helper(ex: typeof db = db, t: any = tx) {', '  return db.transaction(async (tx: any) => {', '    const q: typeof db = ex', '    await tx.run(q)', '    void t', '  })', '}'].join('\n')
    const benignCode = lexSource(benign).code
    const benignHits = transactionBodies(benignCode).flatMap((b) => dbRefsInBody(benignCode, b.bodyStart, b.bodyEnd))
    check(benignHits.length === 0, `类型引用 typeof db 不计违例（命中 ${benignHits.length} 处，期望 0）`)
  }

  // ---- behavior ----
  const sectionBehavior: () => Promise<void> = async () => {
    const { sqlite, initDb } = await import('../src/db')
    const { DATA_DIR } = await import('../src/env')
    const { checkBudget } = await import('../src/services/budget')
    const { createClient } = await import('@libsql/client')
    const { sql } = await import('drizzle-orm')
    await initDb()

    // 机理针·其一（确定性）：构造参数 timeout 是否落到池里每条连接的 busy_timeout——真源在构造参数、非启动期单条 PRAGMA。
    const readBusyTimeout = async (client: { execute: (s: string) => Promise<{ rows: unknown[] }> }): Promise<number> => {
      const res = await client.execute('PRAGMA busy_timeout')
      const row = res.rows[0] as Record<string, unknown> | undefined
      if (!row) return -1
      const direct = (row as { timeout?: unknown }).timeout
      if (typeof direct === 'number') return direct
      const first = Object.values(row)[0]
      return typeof first === 'number' ? first : Number(first)
    }
    const realBusy = await readBusyTimeout(sqlite)
    check(realBusy >= 1000, `真模块连接的 busy_timeout 由构造参数带出且不低于下限（实测 ${realBusy}ms，写锁在手会等待而非瞬失）`)
    // 负例自证：同形状只把 timeout 改成 0，busy_timeout 必回落到 0——证明上一条锁的是构造参数、判据非恒绿。
    const zeroBusy = await readBusyTimeout(createClient({ url: `file:${join(DATA_DIR, '_dbc_zero.db')}`, timeout: 0 }))
    check(zeroBusy === 0, `对照客户端把 timeout 设 0 时 busy_timeout 回落为 0（实测 ${zeroBusy}ms）——判据随构造参数翻面`)

    // 机理针·其二（确定性）：钱闸读预算失败必须响亮抛出，不再被吞成「没配预算」而静默放行（旧写法把 select 包进 try 会假装没配）。
    const brokenExec = {
      select: () => {
        throw new Error('probe-readonly-fail')
      },
    } as never
    let loud = 'commit'
    let loudMsg = ''
    try {
      await checkBudget({ projectId: 1 }, brokenExec)
    } catch (e) {
      loud = 'throw'
      loudMsg = errText(e)
    }
    check(loud === 'throw' && /probe-readonly-fail/.test(loudMsg), `读预算失败被响亮抛出（截断: ${loudMsg.slice(0, 60)}）——不再当成放行`)
    // 判别对照：读得通但预算为空时 checkBudget 仍正常返回 null（不限制），证明上一条抛出专来自读失败、并非逢调必抛。
    let quiet: unknown = 'unset'
    let quietThrew = false
    try {
      quiet = await checkBudget({ projectId: 1 })
    } catch {
      quietThrew = true
    }
    check(!quietThrew && quiet === null, `空预算配置下 checkBudget 正常放行（命中 ${String(quiet)}、抛错 ${quietThrew}）——作为读失败针的判别对照`)

    // 零撕裂写：并发独立事务失败即整笔回滚，落库行数恒等于成功提交笔数。刻意跑在隔离客户端（独立临时库/独立连接池）上——
    // 多连接池下并发写事务彼此争用、失败笔会留下被污染的连接（这正是原始 503 与读侧旧快照 404 的共同根因面），若用产品路径的
    // 模块连接跑这段，会把它自己的池污染后串到后续节，使探针变成自我污染的坏仪器。隔离客户端既钉住「回滚不留半行」，又不外溢。
    const { drizzle } = await import('drizzle-orm/libsql')
    const torn = drizzle(createClient({ url: `file:${join(DATA_DIR, '_dbc_torn.db')}`, timeout: 5000 }))
    await torn.run(sql`create table _dbc_t(k integer primary key, v integer)`)
    const txResults = await Promise.race([
      Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          torn
            .transaction(async (tx) => {
              await tx.run(sql`insert into _dbc_t(k, v) values (${i}, ${i * 2})`)
            })
            .then(
              () => 'commit' as const,
              () => 'reject' as const,
            ),
        ),
      ),
      new Promise<'HANG'>((r) => setTimeout(() => r('HANG'), 12000).unref?.()),
    ])
    check(txResults !== 'HANG', '并发独立事务在时限内全部收口、未挂起')
    if (txResults !== 'HANG') {
      const committed = txResults.filter((r) => r === 'commit').length
      const rows = await torn.all<{ c: number }>(sql`select count(*) as c from _dbc_t`)
      check(Number(rows[0]?.c ?? -1) === committed, `落库行数等于成功提交笔数（落库 ${rows[0]?.c} / 提交 ${committed}）——失败事务整笔回滚、无撕裂写`)
    }
  }

  // ---- e2e ----
  const sectionE2e: () => Promise<void> = async () => {
    const { initDb } = await import('../src/db')
    const { app } = await import('../src/app')
    await initDb()

    // 1) 真实产品入口的健全路径：单条 POST 建会话（deferPlanning=true 不进规划 LLM、零付费）。
    const stamp = Date.now()
    const one = await app.request('/api/v1/creation-sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: `连接面单点健全路径 ${stamp}`, requestKey: `dbc-ok-${stamp}`, deferPlanning: true }),
    })
    check(one.status >= 200 && one.status < 300, `单条 POST 建会话正常受理（状态 ${one.status}）`)

    // 2) 原始报障的真锚：并发发起 8 笔 POST 建会话，逼迫多连接池下的写入争用与事务内预算读取同时发生。
    //    原故障签名是「POST /creation-sessions → 503 SQLITE_BUSY: cannot commit transaction - SQL statements in progress」。
    //    修复兑现的契约是：并发建会话不再以服务端错误（5xx）收口——忙等真源在构造参数、钱闸读失败不再被静默吞掉。
    const postStatus = async (i: number): Promise<number> => {
      try {
        const r = await app.request('/api/v1/creation-sessions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: `并发建会话 ${i} ${stamp}`, requestKey: `dbc-c-${stamp}-${i}`, deferPlanning: true }),
        })
        return r.status
      } catch {
        return -1
      }
    }
    const posts = await Promise.all(Array.from({ length: 8 }, (_, i) => postStatus(i)))
    const serverErr = posts.filter((s) => s >= 500).length
    check(serverErr === 0, `并发 POST 建会话 ×8 零服务端错误（状态分布 ${posts.join(', ')}）——原始 503 签名不再复现`)
  }

  await runSections({
    log,
    title: 'DB-connection',
    checker,
    sections: SECTIONS,
    runners: { structure: sectionStructure, escape: sectionEscape, behavior: sectionBehavior, e2e: sectionE2e },
    cleanup: () => {
      envCleanup()
    },
  })
}

void main()
