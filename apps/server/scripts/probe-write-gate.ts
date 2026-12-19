/**
 * 写事务串行闸单实现门禁——手动执行：
 *   cd apps/server && npx tsx scripts/probe-write-gate.ts [--section=structure|behavior|ledger]
 *
 * 背景：写事务串行闸曾被复制成三份（creation-chat/store.ts 的 creationWrite、run-resume.ts 的
 * resumeClaimWrite、creation/gen/queue.ts 的 serializedResumeWrite），各持 isBusyError 本地件与
 * 「tail 队列 + 有界重试」循环。本轮收成 db/write-gate.ts 的 createWriteGate 唯一实现，三个消费方
 * 各持独立队列实例（不并 tail，有实测反证）复用同一工厂。本探针钉住「收成一份」真正兑现的契约，
 * 而非各文件各自实现。
 *
 * 三枚针：
 *   structure：tail 队列串行习语（Promise.resolve() 种尾 + .then(x, x) 双回调）全仓只存在于 write-gate.ts；
 *               isBusyError 与 createWriteGate 各只定义一次且在 write-gate.ts；三个消费文件零本地复制件；
 *               附「拼接一份重复必被计成 2」的植入自证（证明计数是活的，不是写死常量）。
 *   behavior ：走真实导出 creationWrite——先抛 SQLITE_BUSY 再成功的桩必须重试收敛；
 *               对照 retry:false 实例同样桩必抛（去掉重试即翻红，证明正例归因于重试、针有牙）；
 *               非 BUSY 错误原样透传且只调一次（证明只重试锁冲突、不无差别吞错）；
 *               并发 5 笔经同一闸时最大并发度=1（证明 tail 串行真实生效）。全程内存桩，零 DB 读写。
 *   ledger  ：递归枚举 src 全部 db.transaction 调用点，按「是否落在 creationWrite/resumeClaimWrite 的
 *               括号跨度（闸回调体）内」分类，未过闸清单钉成只减不增登记基线；新增裸根事务当场翻红。
 *
 * 隔离：behavior 节 dynamic import 触发模块加载，isolatedEnv 已先把数据/工作区指到一次性临时目录，
 *   桩不发起任何 SQL，绝不触碰 data/studio.db 与 workspace/ 真实数据。
 * 退出码：0 = 全部通过；非 0 = 有 FAIL。断言文案内不嵌 PASS/FAIL/SKIP 词元。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'
import { lexSource } from './lex-source'

const { cleanup: envCleanup } = isolatedEnv('write-gate')

const SECTIONS = ['structure', 'behavior', 'ledger'] as const

const HERE = dirname(fileURLToPath(import.meta.url))
const SERVER_ROOT = resolve(HERE, '..')
const SRC_DIR = join(SERVER_ROOT, 'src')

const WRITE_GATE_REL = 'db/write-gate.ts'
const GATE_CONSUMERS = ['services/creation-chat/store.ts', 'services/run-resume.ts', 'services/creation/gen/queue.ts']

function walkTs(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkTs(abs))
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(abs)
  }
  return out
}

/** 从 open( 处做括号配平（代码视图里引号/注释已抹空）；返回匹配 ) 下标，失败 -1。 */
function matchParen(code: string, openIdx: number): number {
  let depth = 0
  for (let j = openIdx; j < code.length; j++) {
    const c = code[j]
    if (c === '(') depth++
    else if (c === ')') {
      depth--
      if (!depth) return j
    }
  }
  return -1
}

/** 取一个文本里所有「闸调用参数跨度」[argStart, argEnd)（从 gate( 的开括号到其匹配闭括号）。 */
function gateSpans(code: string, names: string[]): Array<{ name: string; start: number; end: number }> {
  const spans: Array<{ name: string; start: number; end: number }> = []
  for (const g of names) {
    const re = new RegExp(String.raw`(?<![.\w$])${g}\s*\(`, 'g')
    let m: RegExpExecArray | null
    while ((m = re.exec(code))) {
      const openIdx = m.index + m[0].length - 1
      const close = matchParen(code, openIdx)
      if (close < 0) continue
      spans.push({ name: g, start: openIdx, end: close })
    }
  }
  return spans
}

// —— 结构指纹谓词（纯文本 → 计数）：抽成函数才能被植入/ benign 两组样例喂到，证明判据是活的 ——
const tailSeedCount = (code: string): number => (code.match(/=\s*Promise\.resolve\(\)/g) ?? []).length
const doubleThenCount = (code: string): number => (code.match(/\.then\(\s*([A-Za-z_$][\w$]*)\s*,\s*\1\s*\)/g) ?? []).length
const isBusyDefCount = (code: string): number => (code.match(/(?<![.\w$])isBusyError\s*=\s*\(/g) ?? []).length
const createGateDefCount = (code: string): number => (code.match(/function\s+createWriteGate\b/g) ?? []).length
// 本地复制件指纹：闸消费文件里若残留这些，说明没真接回工厂、偷偷留了一份实现
const LOCAL_COPY_RE = /(?<![.\w$])isBusyError\s*=|(?<![.\w$])isBusy\s*=|SQLITE_BUSY|2\s*\*\*\s*attempt|serializedResumeWrite|\bresumeWriteTail\b|\bresumeTail\b/

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-write-gate')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const files = walkTs(SRC_DIR).map((abs) => {
    const raw = readFileSync(abs, 'utf8')
    return { abs, rel: relative(SRC_DIR, abs).replace(/\\/g, '/'), raw, code: lexSource(raw).code }
  })
  const byRel = new Map(files.map((f) => [f.rel, f]))

  // ---- structure ----
  const sectionStructure: () => Promise<void> = async () => {
    check(files.length > 0, `src 扫描非空（枚举到 ${files.length} 个 .ts 文件，结构判据落在递归全集而非样本清单）`)
    const gateFile = byRel.get(WRITE_GATE_REL)
    check(!!gateFile, `单一实现文件存在：${WRITE_GATE_REL}`)

    // tail 队列串行习语（种尾 + 双回调）全仓只在 write-gate.ts
    let tailSeeds = 0
    let doubleThen = 0
    const tailSeedFiles: string[] = []
    const doubleThenFiles: string[] = []
    for (const f of files) {
      const s = tailSeedCount(f.code)
      const d = doubleThenCount(f.code)
      tailSeeds += s
      doubleThen += d
      if (s) tailSeedFiles.push(f.rel)
      if (d) doubleThenFiles.push(f.rel)
    }
    check(tailSeeds === 1 && tailSeedFiles.length === 1 && tailSeedFiles[0] === WRITE_GATE_REL, `promise-tail 队列种尾全仓仅一处且在 write-gate.ts（实得 ${tailSeeds} 处：${tailSeedFiles.join('、') || '无'}）`)
    check(doubleThen === 1 && doubleThenFiles.length === 1 && doubleThenFiles[0] === WRITE_GATE_REL, `.then(x, x) 双回调串行习语全仓仅一处且在 write-gate.ts（实得 ${doubleThen} 处：${doubleThenFiles.join('、') || '无'}）`)

    // isBusyError / createWriteGate 各只定义一次且在 write-gate.ts
    const isBusyFiles: string[] = []
    let isBusyTotal = 0
    const gateDefFiles: string[] = []
    let gateDefTotal = 0
    for (const f of files) {
      const s = isBusyDefCount(f.code)
      const g = createGateDefCount(f.code)
      isBusyTotal += s
      gateDefTotal += g
      if (s) isBusyFiles.push(f.rel)
      if (g) gateDefFiles.push(f.rel)
    }
    check(isBusyTotal === 1 && isBusyFiles[0] === WRITE_GATE_REL, `isBusyError 只定义一次且在 write-gate.ts（实得 ${isBusyTotal} 处：${isBusyFiles.join('、') || '无'}）`)
    check(gateDefTotal === 1 && gateDefFiles[0] === WRITE_GATE_REL, `createWriteGate 工厂只定义一次（实得 ${gateDefTotal} 处：${gateDefFiles.join('、') || '无'}）`)

    // 三个消费文件零本地复制件，且确从单源取闸
    for (const rel of GATE_CONSUMERS) {
      const f = byRel.get(rel)
      check(!!f, `消费文件存在：${rel}`)
      if (!f) continue
      const hit = f.code.match(LOCAL_COPY_RE)
      check(!hit, `${rel} 无本地闸复制件（残留指纹：${hit?.[0] ?? '无'}）`)
    }
    const storeF = byRel.get('services/creation-chat/store.ts')
    const resumeF = byRel.get('services/run-resume.ts')
    const queueF = byRel.get('services/creation/gen/queue.ts')
    check(!!storeF?.code.includes('createWriteGate(') && !!storeF.code.includes("from '../../db/write-gate'"), 'store.ts 从 write-gate 引 createWriteGate 建实例')
    check(!!resumeF?.code.includes('createWriteGate(') && !!resumeF.code.includes("from '../db/write-gate'"), 'run-resume.ts 从 write-gate 引 createWriteGate 建实例')
    check(!!queueF?.code.includes('resumeClaimWrite(') && !!queueF.code.includes("from '../../run-resume'"), 'queue.ts 改引 run-resume 的 resumeClaimWrite（不再自建第三实例）')

    // 植入自证（针有牙）：把 write-gate 的习语复制一份拼进合成源，谓词必须计成 2——证明它按内容计数、不是写死 1
    const dup = gateFile!.code + '\n' + gateFile!.code
    check(tailSeedCount(dup) === 2 && doubleThenCount(dup) === 2 && isBusyDefCount(dup) === 2, `拼接一份重复后三个指纹计数翻为 2（tail ${tailSeedCount(dup)}／then ${doubleThenCount(dup)}／isBusy ${isBusyDefCount(dup)}）——重新引入复制件必判红`)
    // 反例对照：单份 write-gate 原文计数为 1，与全仓实测一致
    check(tailSeedCount(gateFile!.code) === 1 && doubleThenCount(gateFile!.code) === 1 && isBusyDefCount(gateFile!.code) === 1, '单份 write-gate 原文计数为 1（证明上一条翻 2 来自重复拼接而非谓词恒非 1）')
  }

  // ---- behavior ----
  const sectionBehavior: () => Promise<void> = async () => {
    const { creationWrite } = await import('../src/services/creation-chat/store')
    const { createWriteGate } = await import('../src/db/write-gate')
    const busyErr = (): Error => Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' })

    // 正例：真 creationWrite 对「先抛 N 次 SQLITE_BUSY 再成功」的桩必须重试收敛
    const failThenOk = (failures: number): { fn: () => Promise<string>; calls: () => number } => {
      let n = 0
      return {
        calls: () => n,
        fn: async () => {
          n++
          if (n <= failures) throw busyErr()
          return 'ok'
        },
      }
    }
    const stub = failThenOk(2)
    const outcome = await creationWrite(stub.fn).then(
      (v) => v as string,
      (e) => `throw:${(e as { code?: string }).code ?? (e as Error).message}`,
    )
    check(outcome === 'ok' && stub.calls() === 3, `真 creationWrite 对 BUSY 桩重试并收敛（结果 ${outcome}、调用 ${stub.calls()} 次，期望 3 次成功）`)

    // 对照（针有牙）：retry:false 实例吃同样的桩必须原样抛出、只调一次——证明上一条收敛来自重试
    const noRetry = createWriteGate({ name: 'probe-noretry', retry: false })
    const stub2 = failThenOk(1)
    const outcome2 = await noRetry.run(stub2.fn).then(
      (v) => v as string,
      (e) => `throw:${(e as { code?: string }).code ?? 'x'}`,
    )
    check(outcome2 === 'throw:SQLITE_BUSY' && stub2.calls() === 1, `无重试实例对同一 BUSY 桩直接抛出且只调一次（结果 ${outcome2}、调用 ${stub2.calls()} 次）——去掉重试即翻红`)

    // 判别对照：非 BUSY 错误经真 creationWrite 也只调一次、原样透传（只重试锁冲突，不无差别吞错）
    let plainCalls = 0
    const plainOutcome = await creationWrite(async () => {
      plainCalls++
      throw new Error('boom-not-busy')
    }).then(
      () => 'resolved',
      (e) => (e as Error).message,
    )
    check(plainOutcome === 'boom-not-busy' && plainCalls === 1, `非 BUSY 错误原样透传且只调一次（消息 ${plainOutcome}、调用 ${plainCalls} 次）——闸不无差别重试`)

    // tail 串行真实生效：并发 5 笔经同一闸，最大并发度必须为 1
    const gate = createWriteGate({ name: 'probe-serial', retry: true })
    let active = 0
    let maxActive = 0
    const track = async (): Promise<void> => {
      active++
      if (active > maxActive) maxActive = active
      await new Promise((r) => setTimeout(r, 8))
      active--
    }
    await Promise.all(Array.from({ length: 5 }, () => gate.run(track)))
    check(maxActive === 1, `同一闸实例并发 5 笔最大并发度=1（实测 ${maxActive}）——promise-tail 串行真实生效`)
  }

  // ---- ledger ----
  const sectionLedger: () => Promise<void> = async () => {
    const GATES = ['creationWrite', 'resumeClaimWrite']
    const ungatedBaseline = ['pipeline/gate-reject.ts#1', 'pipeline/gate-reject.ts#2', 'routes/characters.ts#1', 'routes/projects.ts#1', 'routes/runs.ts#1', 'services/batch.ts#1', 'services/continuity/sources.ts#1', 'services/continuity/store.ts#1', 'services/creation/gen/queue.ts#1', 'services/creation/snapshots.ts#1', 'services/creation/snapshots.ts#2', 'services/creation-chat/actions/dialogue-subtitle.ts#1', 'services/creation-chat/actions/dialogue-subtitle.ts#2', 'services/creation-chat/actions/dialogue-subtitle.ts#3', 'services/rework/apply.ts#1', 'services/rework/compose-input-apply.ts#1', 'services/run-delete.ts#1']
    const baseline = new Set(ungatedBaseline)

    let total = 0
    let gated = 0
    const ungatedKeys: string[] = []
    for (const f of files) {
      const spans = gateSpans(f.code, GATES)
      const re = /\bdb\s*\.\s*transaction\s*\(/g
      let m: RegExpExecArray | null
      let occ = 0
      while ((m = re.exec(f.code))) {
        occ++
        total++
        const off = m.index
        const inside = spans.some((s) => off > s.start && off < s.end)
        if (inside) gated++
        else ungatedKeys.push(`${f.rel}#${occ}`)
      }
    }

    // 防空转：分类器必须真的把某些事务判成「过闸」——否则「新增=0」可能只是跨度识别整体失效
    check(total > 0 && gated > 0, `事务枚举与闸跨度生效（共 ${total} 处、判为过闸 ${gated} 处，均 >0）`)
    const added = ungatedKeys.filter((k) => !baseline.has(k))
    check(added.length === 0, `未过闸根事务未新增（登记基线 ${baseline.size} 枚，新冒头：${added.join('、') || '无'}）`)
    // 只减不增：允许把某处收口进闸（ ungated 变少），但不许出现基线外的裸事务
    const remaining = ungatedKeys.filter((k) => baseline.has(k)).length
    check(remaining === ungatedKeys.length, `未过闸清单全部落在登记基线内（当前 ${ungatedKeys.length} 处，其中 ${remaining} 处已登记）`)

    // 植入自证（针有牙）：伪造一处未过闸裸事务必须翻红——把闸跨度识别喂一段不含闸的 transaction 源，应判为未过闸
    const planted = 'export async function nx(){ return db.transaction(async (tx)=>{ await tx.run(1) }) }'
    const plantedSpans = gateSpans(lexSource(planted).code, GATES)
    const plantedOff = lexSource(planted).code.indexOf('db.transaction')
    const plantedGated = plantedSpans.some((s) => plantedOff > s.start && plantedOff < s.end)
    check(plantedOff >= 0 && !plantedGated, `植入的裸 db.transaction 判为未过闸（跨度命中=${plantedGated}）——把新事务写在闸外会当场翻红`)
    // 反例：同一事务若包在闸里，必须判为过闸（证明跨度识别确能识别包裹）
    const wrapped = 'export async function nx(){ return creationWrite(() => db.transaction(async (tx)=>{ await tx.run(1) })) }'
    const wrappedCode = lexSource(wrapped).code
    const wrappedSpans = gateSpans(wrappedCode, GATES)
    const wrappedOff = wrappedCode.indexOf('db.transaction')
    const wrappedGated = wrappedSpans.some((s) => wrappedOff > s.start && wrappedOff < s.end)
    check(wrappedOff >= 0 && wrappedGated, `包进 creationWrite 的 db.transaction 判为过闸（跨度命中=${wrappedGated}）——证明判据随是否包裹翻面`)
  }

  await runSections({
    log,
    title: 'Write-gate',
    checker,
    sections: SECTIONS,
    runners: { structure: sectionStructure, behavior: sectionBehavior, ledger: sectionLedger },
    cleanup: () => {
      envCleanup()
    },
  })
}

void main()
