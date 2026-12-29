/**
 * 供应商错误归类台账探针 —— 手动执行：
 *   cd apps/server && npx tsx scripts/probe-provider-error-ledger.ts [--section=behavior|ledger]
 *
 * 验的东西：
 *   - behavior：mediaFailure 的四条真实分支——未钉配置恒等透出、钉配置保留状态码并剥掉 URL 查询串与
 *     密钥赋值、无 HTTP 前缀的任务态余额错误也走充值文案、既非 HTTP 又非方括号的文本走通用兜底文案。
 *     断言向量与 probe-arch 的 provider-error-ownership 节不重叠：那节测 402 路由与 Bearer 剥离，
 *     本探针补「未钉即恒等」这条决定补点收益的前提，以及限速/审核类不得误判成充值。
 *   - ledger：归类面台账——mediaFailure 的调用点数与消费文件数、原始错误文本直写 genTasks.errorMsg
 *     的未归类余量清单（逐字钉死）、同族第二套 HTTP 文案拼装点余量数。新增漏挂或再写一套脱敏即判红；
 *     确属旁族（既无供应商计费语义也无凭证脱敏面）的点位逐枚登记豁免理由，豁免项失配同样判红。
 *
 * 纯静态读源 + 纯函数调用：不建库、不起服务、不发网络，因此不走 isolatedEnv（无临时目录可清）。
 * 退出码：0 = 全绿；1 = 有失败断言。断言文案内不嵌三态词元。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeChecker, runSections, type Checker } from './probe-lib'
import { mediaFailure } from '../src/services/provider-error'

const SECTIONS = ['behavior', 'ledger'] as const

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC_DIR = resolve(HERE, '..', 'src')
const DEFINITION_FILE = 'services/provider-error.ts'

/** 已挂归类器的调用点基线（ai-image 1 / ai-video 3 / music-gen 1）；严格配音通道随批准链退场，其调用点一并消失 */
const CALL_SITE_BASELINE = 5
const CALL_FILE_BASELINE = 3
/** 同族第二套 HTTP 文案拼装点余量（net.ts / tts.ts / tts-clone.ts）——收敛后应下降 */
const SECOND_IMPL_BASELINE = 3
/**
 * 不计入本余量的点位：逐枚给理由，基线仍钉 3，供应商侧那三处的收敛要求不受影响。
 * updater.ts 拼的是 GitHub 公开发布接口与更新包下载的失败文案——没有供应商计费语义
 * （并进归类器会把「请充值」引到「软件更新失败」上，把人往错误的处置方向带），
 * 文案里也不含需要脱敏的端点查询串或令牌。
 */
const SECOND_IMPL_EXEMPT: Array<{ file: string; reason: string }> = [
  { file: 'services/updater.ts', reason: '软件自更新拉公开发布接口，非供应商媒体调用，无计费与凭证脱敏面' },
]
/** 原始错误文本直写用户可见错误字段的未归类清单（相对 src，正斜杠） */
const UNCLASSIFIED_BASELINE = [
  'pipeline/actions/ai-text.ts',
  'pipeline/actions/tts.ts',
  'pipeline/engine.ts',
  'services/creation/gen/queue.ts',
  'services/creation/ops.ts',
  'services/entity-refgen.ts',
].join(' ')

/** 原始错误文本直写链路：任意变量名承接 err.message / errorMsg 内联 / errorMsg: 该变量 */
const RAW_INLINE_RE = /errorMsg[^\n]*\(\s*err\s+as\s+Error\s*\)\.message/
const RAW_BIND_RE = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*\(\s*err\s+as\s+Error\s*\)\.message/
/** 自行拼 HTTP 状态码文案的同族实现点（定义模块除外） */
const HTTP_TEMPLATE_RE = /`[^`]*HTTP \$\{/

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.name.endsWith('.ts')) out.push(p)
  }
  return out
}

/** 逐行取命中行（跳过整行注释，注释里的同形串不算数据） */
function matchingLines(abs: string, re: RegExp): string[] {
  return readFileSync(abs, 'utf8')
    .split(/\r?\n/)
    .filter((l) => {
      const t = l.trim()
      return !t.startsWith('//') && !t.startsWith('*') && re.test(l)
    })
}

/** 标识符命名不敏感的原始错误直写判定 */
function rawErrorWriteHits(source: string): boolean {
  const lines = source.split(/\r?\n/).filter((l) => {
    const t = l.trim()
    return !t.startsWith('//') && !t.startsWith('*')
  })
  if (lines.some((l) => RAW_INLINE_RE.test(l))) return true
  const bound = new Set<string>()
  for (const line of lines) {
    const m = line.match(RAW_BIND_RE)
    if (m) bound.add(m[1]!)
  }
  for (const name of bound) {
    if (lines.some((l) => new RegExp(`errorMsg[^\\n]*\\b${name}\\b`).test(l))) return true
  }
  // 沿用既有口径：仅赋值行也计入（error 字段/后续转抛同样未挂归类器）
  return bound.size > 0
}

const main = async (): Promise<void> => {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-provider-error-ledger')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const runBehavior = async (): Promise<void> => {
    const rate = mediaFailure(new Error('HTTP 429: rate limited on https://x.test/v1/task?id=9&api_key=SECRETVALUE123'), true)
    check(rate.includes('（HTTP 429）'), `钉配置限速失败保留状态码（实得 ${rate.slice(0, 40)}）`)
    check(rate.includes('https://x.test/v1/task'), '钉配置文案保留无查询串的地址主机段')
    check(!rate.includes('SECRETVALUE123'), '钉配置文案不回显 api_key 赋值值')
    check(!rate.includes('id=9'), '钉配置文案剥掉 URL 查询参数')

    const billing = mediaFailure(new Error('任务失败 [1008] insufficient balance'), true)
    check(billing.includes('请充值') && billing.includes('[1008]'), `无 HTTP 前缀的任务态余额错误也走充值文案（实得 ${billing.slice(0, 44)}）`)
    check(!billing.includes('请核验供应商任务状态'), '充值类失败不再引导去核验任务状态（该分支无产物可恢复）')

    const plain = mediaFailure(new Error('socket hang up'), true)
    check(
      plain === '媒体请求未完成，请核验供应商任务状态后显式恢复；可能已计费',
      `既非 HTTP 又非方括号的文本落通用兜底文案（实得 ${plain}）`,
    )
    check(!plain.includes('HTTP'), '兜底文案不虚构状态码')

    check(!mediaFailure(new Error('HTTP 429: rate limit exceeded'), true).includes('请充值'), '限速不得误判成充值（处置方向不同）')
    check(!mediaFailure(new Error('HTTP 451: content_policy_violation'), true).includes('请充值'), '内容审核拒绝不得误判成充值')

    const unpinned = mediaFailure(new Error('HTTP 401: api_key=SECRETVALUE123'), false)
    check(unpinned === 'HTTP 401: api_key=SECRETVALUE123', '未钉配置时恒等透出（不脱敏、不改写）')
    check(
      mediaFailure(new Error('HTTP 402: insufficient balance'), false) === 'HTTP 402: insufficient balance',
      '未钉配置时余额错误也不路由到充值文案——给未钉通道补挂归类器是恒等变换',
    )
  }

  const runLedger = async (): Promise<void> => {
    const files = walk(SRC_DIR).map((abs) => ({ abs, rel: abs.slice(SRC_DIR.length + 1).replace(/\\/g, '/') }))
    const callSites = files.filter((f) => f.rel !== DEFINITION_FILE).flatMap((f) => matchingLines(f.abs, /mediaFailure\(/g).map((l) => `${f.rel}: ${l.trim().slice(0, 60)}`))
    const callFiles = new Set(callSites.map((s) => s.split(':')[0]))
    const defs = files.filter((f) => matchingLines(f.abs, /export function mediaFailure/).length > 0).map((f) => f.rel)

    check(callSites.length === CALL_SITE_BASELINE, `mediaFailure 调用点钉死基线（期望 ${CALL_SITE_BASELINE}，实得 ${callSites.length}：${callSites.map((s) => s.split(':')[0]).join(' ')}）`)
    check(callFiles.size === CALL_FILE_BASELINE, `调用点分布在 ${CALL_FILE_BASELINE} 个文件（实得 ${callFiles.size}）`)
    check(defs.length === 1 && defs[0] === DEFINITION_FILE, `归类器定义点唯一（实得 ${defs.join(' ') || '无'}）`)

    const pinForms = files
      .filter((f) => f.rel !== DEFINITION_FILE)
      .flatMap((f) => matchingLines(f.abs, /mediaFailure\([^)]*,\s*(?:true|false)\s*\)/g))
    const approvedForms = files
      .filter((f) => f.rel !== DEFINITION_FILE)
      .flatMap((f) => matchingLines(f.abs, /mediaFailure\([^)]*approved/g))
    check(pinForms.length === CALL_SITE_BASELINE && approvedForms.length === 0, `现存调用点一律显式传 pinned 字面量、无一处从批准快照派生（实得分流 ${pinForms.length} 处、批准态派生 ${approvedForms.length} 处）`)

    const unclassified = files
      .filter((f) => !/mediaFailure\(/.test(readFileSync(f.abs, 'utf8')))
      .filter((f) => rawErrorWriteHits(readFileSync(f.abs, 'utf8')))
      .map((f) => f.rel)
      .sort()
    check(
      unclassified.join(' ') === UNCLASSIFIED_BASELINE,
      `未归类余量清单逐字钉死（实得 ${unclassified.length} 处：${unclassified.join(' ') || '无'}）`,
    )
    const ttsSource = readFileSync(join(SRC_DIR, 'pipeline/actions/tts.ts'), 'utf8')
    check(rawErrorWriteHits(ttsSource), '真实 tts.ts（errMsg 命名）命中原始错误直写台账')
    check(rawErrorWriteHits(ttsSource.replace(/\berrMsg\b/g, 'msgX')), '行为判据：变量名改为 msgX 仍命中（谓词不脆于改名）')
    check(
      rawErrorWriteHits('const msgX = (err as Error).message\nawait db.update(t).set({ status: "failed", errorMsg: msgX })'),
      '行为判据：任意变量名 = (err as Error).message 与 errorMsg: 该变量 链路命中',
    )
    check(!rawErrorWriteHits('// errorMsg: (err as Error).message\nconst plain = "x"'), '行为判据：注释行同形串不误计')

    const secondImplAll = files
      .filter((f) => f.rel !== DEFINITION_FILE)
      .filter((f) => matchingLines(f.abs, HTTP_TEMPLATE_RE).length > 0)
      .map((f) => f.rel)
      .sort()
    // 豁免必须仍在命中面里：点位已收敛或改了形态就判红，免得留一条谁都能塞文件的空位
    const exemptMisses = SECOND_IMPL_EXEMPT.filter((x) => !secondImplAll.includes(x.file)).map((x) => x.file)
    check(exemptMisses.length === 0, `同族余量豁免项仍真实命中（未命中：${exemptMisses.join(' ') || '无'}）`)
    const secondImpl = secondImplAll.filter((rel) => !SECOND_IMPL_EXEMPT.some((x) => x.file === rel))
    check(
      secondImpl.length === SECOND_IMPL_BASELINE,
      `同族第二套 HTTP 文案拼装点余量钉死（期望 ${SECOND_IMPL_BASELINE}，实得 ${secondImpl.length}：${secondImpl.join(' ')}；豁免：${SECOND_IMPL_EXEMPT.map((x) => `${x.file}/${x.reason}`).join(' ') || '无'}）`,
    )

    log.info(`归类面：调用点 ${callSites.length} / 消费文件 ${callFiles.size} / 未归类余量 ${unclassified.length} / 同族第二实现 ${secondImpl.length}`)
    log.info(`未归类点位：${unclassified.join(' ')}`)
  }

  await runSections({
    log,
    title: 'Provider-Error-Ledger',
    checker,
    sections: SECTIONS,
    runners: { behavior: runBehavior, ledger: runLedger },
  })
}

void main()
