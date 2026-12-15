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
 *   - format-baseline.json 是尚未收敛的存量文件显式清单，只许删行；豁免资格由 git 溯源决定：
 *     每条必须命中 `git ls-files`（已被版本库跟踪）。未跟踪的新文件进清单直接判红，必须当场
 *     格式化，不能靠同处可编辑的 max 把「新漂移」洗成「存量」；豁免面大小从已跟踪集合派生；
 *     且当前清单必须是 HEAD 已提交基线的子集，把新文件提交后再加行同样判红（HEAD 尚无基线文件
 *     的首次入库放行当前集合并响亮提示；git 仓储不可读或读取失败判红）；
 *   - 基线条目一旦通过检查即判红（提醒删行），陈旧条目（文件已删/改名）同样判红，
 *     不存在把已收敛文件继续留在基线的空间。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, relative } from 'node:path'
import { REPO_ROOT } from './probe-lib'

const SCRIPTS_DIR = join(REPO_ROOT, 'apps/server/scripts')
const CONFIG_FILE = join(REPO_ROOT, 'apps/web/.prettierrc')
const BASELINE_FILE = join(SCRIPTS_DIR, 'format-baseline.json')
const BASELINE_REL = 'apps/server/scripts/format-baseline.json'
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
  files?: unknown
}

/** 版本库已跟踪脚本集合（相对仓库根、正斜杠）；git 不可用时返回 null，由调用方判红而不是静默跳过 */
function trackedScripts(): Set<string> | null {
  const r = spawnSync('git', ['-C', REPO_ROOT, 'ls-files', '-z', '--', 'apps/server/scripts'], { encoding: 'utf8' })
  if (r.error || r.status !== 0) return null
  return new Set(
    r.stdout
      .split('\0')
      .filter(Boolean)
      .map((p) => p.replace(/\\/g, '/')),
  )
}

/**
 * HEAD 已提交的基线集合；null 表示 HEAD 尚无该文件（首次入库，由调用方放行并响亮提示）。
 * git 不可用、HEAD 不可读或已提交基线内容损坏返回 error，由调用方判红而不是静默放行。
 */
function headBaselineFiles(): { files: Set<string> | null } | { error: string } {
  const head = spawnSync('git', ['-C', REPO_ROOT, 'rev-parse', '--verify', 'HEAD'], { encoding: 'utf8' })
  if (head.error || head.status !== 0) return { error: '无法读取 git HEAD，不能校验基线相对 HEAD 只减不增' }
  const tree = spawnSync('git', ['-C', REPO_ROOT, 'ls-tree', '-z', 'HEAD', '--', BASELINE_REL], { encoding: 'utf8' })
  if (tree.error || tree.status !== 0) return { error: '无法用 git ls-tree 读取 HEAD 中的基线文件' }
  if (!tree.stdout.trim()) return { files: null }
  const show = spawnSync('git', ['-C', REPO_ROOT, 'show', `HEAD:${BASELINE_REL}`], { encoding: 'utf8' })
  if (show.error || show.status !== 0) return { error: '无法用 git show 读取 HEAD 已提交的基线文件' }
  try {
    const parsed = JSON.parse(show.stdout) as Baseline
    if (!Array.isArray(parsed.files) || parsed.files.some((f) => typeof f !== 'string')) {
      return { error: 'HEAD 已提交基线的 files 必须是字符串数组' }
    }
    return { files: new Set(parsed.files as string[]) }
  } catch {
    return { error: 'HEAD 已提交基线 JSON 解析失败' }
  }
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
  if (new Set(listed).size !== listed.length) return fail('基线存在重复条目')
  const tracked = trackedScripts()
  if (!tracked) {
    return fail('无法用 git ls-files 校验基线溯源（基线豁免要求每条都已被版本库跟踪）')
  }
  const untrackedListed = (listed as string[]).filter((f) => !tracked.has(f))
  for (const f of untrackedListed) {
    fail(`基线条目未被 git 跟踪，不能豁免：${f} → 新文件必须当场格式化（pnpm --filter @acs/server format），不得靠基线藏新漂移`)
  }
  // 豁免面 = 清单 ∩ git 已跟踪集合；清单里的未跟踪条目既判红也不获豁免
  const trackedBaseline = (listed as string[]).filter((f) => tracked.has(f))
  if (trackedBaseline.length !== listed.length) {
    fail(`基线豁免面由已跟踪集合派生：已跟踪 ${trackedBaseline.length} 条 / 清单 ${listed.length} 条`)
  }
  const baselineSet = new Set(trackedBaseline)
  const headBaseline = headBaselineFiles()
  if ('error' in headBaseline) return fail(headBaseline.error)
  if (headBaseline.files === null) {
    console.log('⚠️ HEAD 中尚无 format-baseline.json（首次入库）：放行当前基线集合，后续提交只许递减')
  } else {
    const added = (listed as string[]).filter((f) => !headBaseline.files!.has(f))
    for (const f of added) {
      fail(`基线相对 HEAD 只许删行，不得新增：${f} → 新文件必须当场格式化，不得进基线`)
    }
  }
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
    fail(`基线条目已收敛（现在能通过检查）：${f} → 从基线移除该行（只降不升）`)
  }

  console.log(`格式配置：${toRel(CONFIG_FILE)} + printWidth=${PRINT_WIDTH}（由本脚本传入，无需调用方记 --config）`)
  console.log(`服务端脚本：${files.length} 份 · 通过 ${passed} · 存量基线放行 ${skipped} · 基线 ${trackedBaseline.length} 条（已跟踪）/ ${listed.length} 条${rewritten ? ` · 已改写 ${rewritten}` : ''}`)
  if (process.exitCode) {
    console.log('❌ 服务端脚本格式棘轮判红')
  } else {
    console.log('✅ 服务端脚本格式棘轮通过（受检面 = 全部脚本 − 经 git 跟踪的显式存量基线）')
  }
}

main().catch((err: unknown) => {
  console.error(`❌ 格式棘轮执行失败：${err instanceof Error ? err.message : String(err)}`)
  process.exitCode = 1
})
