/**
 * 注释门禁：禁止注释里出现无法自解释的外部编号指针。
 *
 * 背景：里程碑号、节号、阶段码、任务号这类指针只在特定文档里有意义，
 * 代码读者无法查证，时间久了就是噪声。注释应该直接说清「做什么 / 为什么」。
 *
 * 用法：tsx scripts/check-comment-pointers.ts
 * 非空哨兵：任一扫描目录命中 0 个文件、或命中总数低于阈值即判红并打印各目录命中数（阈值默认 500，
 * 可用 ACS_COMMENTS_MIN 调高——低于默认值时按默认值判定，不提供关闭旁路）。
 * 逃生口：确有需要时在该行注释末尾写 pointer-ok，并在同行说明理由。
 */
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_SCAN_FLOOR, scanFloorViolations } from './scan-floor'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const SCAN = ['apps/server/src', 'apps/server/scripts', 'apps/web/src']
const EXT = new Set(['.ts', '.vue', '.js', '.mjs', '.cjs'])
const SKIP = /^(node_modules|dist|\.git|\.superpowers)$/

// 每族一类指针；命中即失败，提示里带族名，便于按类批量修
const FAMILIES: Array<[string, RegExp]> = [
  ['节号', /§/],
  ['里程碑', /(?<![A-Za-z0-9_])M\d{1,2}(?:\.\d+)?(?![A-Za-z0-9_])/],
  ['阶段码', /\[P\d|(?<![A-Za-z0-9_])P\d{1,2}(?![A-Za-z0-9_])/],
  ['单元码', /(?<![A-Za-z0-9_])[EIF]\d{1,2}(?:-[A-Za-z]+)?(?![A-Za-z0-9_])/],
  // 需求追踪号：docs/records 提升清单里以 R 开头的两位数字条目号。判据限定两位数，
  // 是为了把它和探针夹具里单数字的 run 标签分开——后者是测试数据内的标识，属领域值而非外部索引。
  ['需求追踪号', /(?<![A-Za-z0-9_])R\d{2}(?![A-Za-z0-9_])/],
  ['集成单元', /intg[A-Z]?/],
  ['任务号', /Task\s?\d|brief\s?\d{1,2}|line\s?\d{2,}/],
  ['切片号', /Slice\s?[A-Z]|切片\s?\d|切片\s?[A-Z一二三四五六七八九]/],
  ['期号', /第[一二三四五六七八九十]+期/],
]

function commentStart(line: string): number {
  const t = line.trim()
  if (/^(\*|\/\*|<!--)/.test(t)) return line.indexOf(t.slice(0, 2))
  let q: string | null = null
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (q) {
      if (ch === '\\') i++
      else if (ch === q) q = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      q = ch
      continue
    }
    if (ch === '/' && line[i + 1] === '/') return i
  }
  return -1
}

const files: string[] = []
function walk(dir: string) {
  if (!fs.existsSync(dir)) return
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.test(e.name)) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p)
    else if (EXT.has(path.extname(e.name)) && !p.endsWith('.d.ts')) files.push(p)
  }
}
for (const d of SCAN) walk(path.join(ROOT, d))

/**
 * 扫描面下限判定：任一目录命中 0 个文件、或总命中数低于阈值，即打印各目录命中数并非零退出。
 * walk 对不存在的目录直接返回，所以「扫描根被改名/移动」与「一行注释都没有」在输出上长得一样——
 * 没有这道闸，门禁会静默退化成恒绿，把「没扫到」报成「没违规」。判据本身住在 scan-floor.ts，
 * 与本文件共用同一份实现（钉住门禁行为的探针同样调它）。
 */
const perDirCounts: Record<string, number> = {}
for (const d of SCAN) {
  perDirCounts[d] = files.filter((f) => f.startsWith(path.join(ROOT, d) + path.sep)).length
}

/**
 * 阈值只允许调高：环境变量低于默认值时按默认值判定。
 * 这是一道「扫描面断了没有」的警报，不是可调严重度的检查——调低到 0 等于关掉门禁，
 * 因此不提供关闭旁路；格式非法（非非负整数）直接判红退出，避免把配置写错吞成「阈值没生效」。
 */
function minScannedFiles(): number {
  const raw = process.env.ACS_COMMENTS_MIN
  if (raw === undefined || raw.trim() === '') return DEFAULT_SCAN_FLOOR
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < 0) {
    console.error(`ACS_COMMENTS_MIN 需为非负整数，实得：${raw}`)
    process.exit(1)
  }
  return Math.max(parsed, DEFAULT_SCAN_FLOOR)
}

const minFiles = minScannedFiles()
const floorViolations = scanFloorViolations(perDirCounts, minFiles)
const perDir = Object.entries(perDirCounts)
if (floorViolations.length > 0) {
  const detail = perDir.map(([d, n]) => `${d}=${n}`).join('  ')
  console.error(`\n注释门禁扫描面异常：${floorViolations.join('；')}（各目录命中 ${detail}）`)
  console.error('扫描目录被改名或移动会让本门禁静默零命中（等于没跑）。请修正扫描目录；确需收紧判定用 ACS_COMMENTS_MIN 调高阈值（不支持调低或关闭）。')
  process.exit(1)
}

const scanSummary = perDir.map(([d, n]) => `${d} ${n}`).join(' / ')

const hits: Array<{ rel: string; line: number; family: string; text: string }> = []
for (const f of files) {
  const rel = path.relative(ROOT, f).replace(/\\/g, '/')
  fs.readFileSync(f, 'utf8')
    .split(/\r?\n/)
    .forEach((line, i) => {
      const cs = commentStart(line)
      if (cs < 0) return
      const body = line.slice(cs)
      if (body.includes('pointer-ok')) return
      for (const [family, re] of FAMILIES) {
        if (re.test(body)) hits.push({ rel, line: i + 1, family, text: body.trim() })
      }
    })
}

if (!hits.length) {
  console.log(`注释门禁通过：${files.length} 个文件无外部编号指针（扫描面 ${scanSummary}，阈值 ${minFiles}）`)
  process.exit(0)
}

for (const h of hits.slice(0, 60)) console.log(`${h.rel}:${h.line}  [${h.family}]  ${h.text}`)
if (hits.length > 60) console.log(`… 共 ${hits.length} 处，仅显示前 60 处`)
console.error(
  `\n注释门禁未通过：${hits.length} 处不可自解释指针。改为直述「做什么 / 为什么」；确有需要时在该行加 pointer-ok 并写明原因。`,
)
process.exit(1)
