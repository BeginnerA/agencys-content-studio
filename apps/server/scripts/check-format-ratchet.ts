/**
 * 服务端脚本格式棘轮（根门禁一环）：`pnpm --filter @acs/server format:check`。
 *
 * 为什么需要它：根 format:check 只覆盖 apps/web/src，服务端脚本不在任何格式门禁内。
 * 源码形态扫描器（端点台账、运行键、模板引用等）靠代码形状识别，一次 prettier 默认配置
 * 的格式化就能把单引号字面量改成双引号，让台账读数静默失真且不报错。
 *
 * 机制而非约定：
 *   - 配置固定为 apps/web/.prettierrc，由本脚本自己传入，调用方不需要、也无法忘记 `--config`；
 *     printWidth 覆盖为 999（只做引号/分号/缩进等规范化，不重排长行）：服务端扫描器受
 *     m26 的 ≤800 行红线约束，按 web 的 80 列重排会把 4 个扫描器推过红线；行宽不是本闸
 *     要防的风险（事故是单引号被格式化成双引号），因此不引入行重排。
 *   - 不在基线里的脚本必须通过格式检查：本轮改过的 9 枚脚本已收敛、永久受检，
 *     之后新增或改动的脚本同样落在受检面内；
 *   - format-baseline.json 是尚未收敛的存量文件显式清单，只许删行（收敛后移除，并同步下调
 *     max），不许新增行；清单长度超过 max 即判红，所以悄悄新增只能靠同一处调大 max，审阅可见；
 *   - 基线条目一旦通过检查即判红（提醒删行），陈旧条目（文件已删/改名）同样判红，
 *     不存在把已收敛文件继续留在基线的空间。
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, relative } from 'node:path'
import { REPO_ROOT } from './probe-lib'

const SCRIPTS_DIR = join(REPO_ROOT, 'apps/server/scripts')
const CONFIG_FILE = join(REPO_ROOT, 'apps/web/.prettierrc')
const BASELINE_FILE = join(SCRIPTS_DIR, 'format-baseline.json')
/** 不重排行宽的取值：见文件头「printWidth 覆盖」说明 */
const PRINT_WIDTH = 999
/** `--write`：只改写不在基线里的文件（基线里的存量不碰，避免顺手全仓重排） */
const WRITE = process.argv.includes('--write')

interface PrettierLike {
  resolveConfig(file: string, options?: { config?: string }): Promise<Record<string, unknown> | null>
  check(source: string, options: Record<string, unknown>): Promise<boolean>
  format(source: string, options: Record<string, unknown>): Promise<string>
}

interface Baseline {
  note?: string
  max?: unknown
  files?: unknown
}

function listScripts(dir: string, out: string[] = []): string[] {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      if (ent.name !== 'node_modules' && ent.name !== 'dist') {
        listScripts(join(dir, ent.name), out)
      }
    } else if (ent.name.endsWith('.ts')) {
      out.push(join(dir, ent.name))
    }
  }
  return out
}

const toRel = (abs: string): string => relative(REPO_ROOT, abs).replace(/\\/g, '/')

async function main(): Promise<void> {
  const fail = (msg: string): void => {
    console.error(`❌ ${msg}`)
    process.exitCode = 1
  }
  if (!existsSync(CONFIG_FILE)) return fail(`格式配置缺失：${CONFIG_FILE}`)
  if (!existsSync(BASELINE_FILE)) return fail(`基线清单缺失：${BASELINE_FILE}`)

  // prettier 由 @acs/web 持有；从该包解析，避免服务端另装一份版本漂移的格式化器
  let prettier: PrettierLike
  try {
    const requireWeb = createRequire(new URL('../../web/package.json', import.meta.url))
    prettier = requireWeb('prettier') as PrettierLike
  } catch {
    return fail('无法从 apps/web 解析 prettier（格式配置与格式化器的唯一持有方）')
  }
  const resolved = await prettier.resolveConfig(CONFIG_FILE, {
    config: CONFIG_FILE,
  })
  if (!resolved) return fail(`无法读取格式配置：${CONFIG_FILE}`)
  const options = { ...resolved, printWidth: PRINT_WIDTH }

  const files = listScripts(SCRIPTS_DIR).sort()
  if (files.length === 0) return fail('脚本扫描结果为空（目录或后缀规则失效）')

  const baseline = JSON.parse(readFileSync(BASELINE_FILE, 'utf8')) as Baseline
  const listed = baseline.files
  if (!Array.isArray(listed) || listed.some((f) => typeof f !== 'string')) {
    return fail('format-baseline.json 的 files 必须是字符串数组')
  }
  if (typeof baseline.max !== 'number' || !Number.isInteger(baseline.max) || baseline.max < 0) {
    return fail('format-baseline.json 缺少整数 max（基线长度的上限）')
  }
  if (listed.length > baseline.max) {
    return fail(`基线只许递减：现有 ${listed.length} 条，超过记录上限 ${baseline.max}；新增行会把新漂移藏进基线`)
  }
  if (new Set(listed).size !== listed.length) return fail('基线存在重复条目')

  const baselineSet = new Set(listed as string[])
  const onDisk = new Set(files.map(toRel))
  for (const f of listed as string[]) {
    if (!onDisk.has(f)) fail(`基线条目已不存在（删除或改名）：${f} → 请从基线移除该行`)
  }

  let passed = 0
  let skipped = 0
  let rewritten = 0
  const unformatted: string[] = []
  const converged: string[] = []
  for (const abs of files) {
    const rel = toRel(abs)
    const source = readFileSync(abs, 'utf8')
    const ok = await prettier.check(source, { ...options, filepath: abs })
    if (ok) {
      passed += 1
      if (baselineSet.has(rel)) converged.push(rel)
    } else if (baselineSet.has(rel)) {
      skipped += 1
    } else if (WRITE) {
      writeFileSync(abs, await prettier.format(source, { ...options, filepath: abs }))
      rewritten += 1
    } else {
      unformatted.push(rel)
    }
  }
  for (const f of unformatted) {
    fail(`未通过格式检查且不在基线：${f} → 用 pnpm --filter @acs/server format 修正`)
  }
  for (const f of converged) {
    fail(`基线条目已收敛（现在能通过检查）：${f} → 从基线移除该行并下调 max，只降不升`)
  }

  console.log(`格式配置：${toRel(CONFIG_FILE)} + printWidth=${PRINT_WIDTH}（由本脚本传入，无需调用方记 --config）`)
  console.log(`服务端脚本：${files.length} 份 · 通过 ${passed} · 存量基线放行 ${skipped} · 基线 ${listed.length}/${baseline.max}${rewritten ? ` · 已改写 ${rewritten}` : ''}`)
  if (process.exitCode) {
    console.log('❌ 服务端脚本格式棘轮判红')
  } else {
    console.log('✅ 服务端脚本格式棘轮通过（受检面 = 全部脚本 − 显式存量基线）')
  }
}

main().catch((err: unknown) => {
  console.error(`❌ 格式棘轮执行失败：${err instanceof Error ? err.message : String(err)}`)
  process.exitCode = 1
})
