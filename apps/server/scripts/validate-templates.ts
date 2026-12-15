/**
 * 模板静态校验器——手动执行：
 *   cd apps/server && npx tsx scripts/validate-templates.ts
 *
 * 以 pipeline loader 全量加载 workspace/templates/*.yaml，逐份纯文本校验（不落盘、不执行、不触网）：
 *   - errors（致命）：YAML 语法 / 结构 / key 非法 / action 未注册（KNOWN_ACTIONS）/
 *     defaults 块的登记字段越域（画质档写成 WxH 等，判定与项目设置同源，由 loader 一并给出）/
 *     连续性声明（非法 role、多目标/batch 目标、目标输入缺声明、渲染上限只能下调）
 *   - warnings（非致命）：prompt_tpl 提示词文件缺失 / next 引用模板不存在（编辑期放行，运行时才致命）
 * 任一 errors → 退出码非零（CI 阻断）；warnings 仅打印不阻断。
 *
 * 逐份校验只回答「现存的模板合不合法」，整批模板被删时它反而是绿的（没有文件可校验，错误数为 0）。
 * 因此另设两道存在性闸，回答「该在的模板还在不在」，期望集合都不靠人工维护第二份清单：
 *   闸一 出厂对账：git 索引登记的 workspace/templates/*.yaml 必须在磁盘上（索引记录提交意图，
 *         文件被删但未 git rm 这一步就会被抓住）；无 git / 非 git 工作树 / 工作区被指向隔离目录时
 *         显式打印跳过，不静默计入通过。
 *   闸二 引用闭包：代码里被当作模板 key 使用的位置 + 模板之间的 next/review_variant 指针，
 *         其目标必须落盘；这条不依赖 git，出厂资产脱离版本库分发时仍然生效。
 *
 * 本文件同时被探针以模块方式导入（continuityTemplateErrors），
 * main() 仅在直接执行本脚本时运行（import.meta.url 主模块判定）。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ROOT, TEMPLATES_DIR } from '../src/env'
import { KNOWN_ACTIONS, templateFlags, validateTemplateText } from '../src/pipeline/loader'
import type { Template } from '../src/pipeline/types'
import { quotedSource } from './probe-lib'

const roleOf = (step: Template['steps'][number]): unknown => (step.params as Record<string, unknown> | undefined)?.['continuity_role']

/**
 * 连续性声明校验（纯函数，供 CI 与此前探针复用）：
 *   - continuity_role 只允许 episode_script；目标步不得配置 batch；目标步全模板仅允许一个；
 *   - 目标模板必须声明 brief(text) / episode_number(int) / with_continuity(bool) / continuity_context(files)；
 *   - defaults.continuity.max_render_chars 只能下调（正整数 ≤ 24000，超出即拒绝）。
 */
export function continuityTemplateErrors(template: Template): string[] {
  const errors: string[] = []
  const roleSteps = template.steps.filter((s) => roleOf(s) !== undefined)
  for (const step of roleSteps) {
    const role = roleOf(step)
    if (role !== 'episode_script') {
      errors.push(`步骤 ${step.key} 的 continuity_role「${String(role)}」非法（仅允许 episode_script）`)
    }
    if (step.batch) errors.push(`步骤 ${step.key} 是连续性目标步，不得配置 batch（承接包不支持按列表逐项）`)
  }
  const targets = template.steps.filter((s) => roleOf(s) === 'episode_script')
  if (targets.length > 1) errors.push(`模板声明了 ${targets.length} 个连续性目标步（仅允许一个）`)
  if (targets.length >= 1) {
    const brief = template.inputs.find((i) => i.key === 'brief')
    if (!brief || brief.kind !== 'text') errors.push('连续性目标模板需声明 text 输入 brief')
    const episode = template.inputs.find((i) => i.key === 'episode_number')
    if (!episode || episode.kind !== 'int') errors.push('连续性目标模板需声明 int 输入 episode_number')
    const sw = template.inputs.find((i) => i.key === 'with_continuity')
    if (!sw || sw.kind !== 'bool') errors.push('连续性目标模板需声明 bool 输入 with_continuity')
    const slot = template.inputs.find((i) => i.key === 'continuity_context')
    if (!slot || slot.kind !== 'files') errors.push('连续性目标模板需声明 files 输入 continuity_context')
  }
  const raw = template.defaults?.['continuity']
  const value = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>)['max_render_chars'] : undefined
  if (value !== undefined && !(typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 24000)) {
    errors.push('defaults.continuity.max_render_chars 只能下调且需为正整数（硬上限 24000）')
  }
  return errors
}

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const SERVER_ROOT = resolve(SCRIPT_DIR, '..')
const SERVER_SRC_DIR = join(SERVER_ROOT, 'src')

/** 模板 key 的合法形状（与 loader 校验 YAML 顶层 key 同一口径：字母开头，仅字母/数字/下划线/中划线） */
const KEY_SHAPE = /^[a-zA-Z][\w-]*$/

/** loader 按非致命放行的两类引用完整性提示；出厂模板改由本校验器按致命定级，用户草稿维持原口径 */
const REF_INTEGRITY_WARNINGS = ['next 引用的模板不存在', 'params.prompt_tpl 引用的提示词文件不存在']

/**
 * 出厂模板期望集合（版本库视角）：git 索引登记的 workspace/templates/*.yaml。
 * 索引记录提交意图而非磁盘快照，所以「模板被删但还没 git rm」这一步就会被抓住。
 * 返回 null = 无法对账（本机无 git / 该检出不是 git 工作树）；调用方必须显式打印跳过，不得当成通过。
 */
function factoryKeysFromGitIndex(): string[] | null {
  const r = spawnSync('git', ['-C', ROOT, 'ls-files', '-z', '--', 'workspace/templates'], { encoding: 'utf8' })
  if (r.error || r.status !== 0) return null
  return r.stdout
    .split('\0')
    .filter((p) => /^workspace\/templates\/[\w-]+\.ya?ml$/.test(p))
    .map((p) => basename(p).replace(/\.ya?ml$/, ''))
}

function listSourceFiles(dir: string, out: string[] = []): string[] {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      if (ent.name !== 'node_modules' && ent.name !== 'dist') listSourceFiles(join(dir, ent.name), out)
    } else if (ent.name.endsWith('.ts')) {
      out.push(join(dir, ent.name))
    }
  }
  return out
}

/**
 * 代码侧模板依赖集合：只认「该位置的字符串一定会被当作模板 key 使用」的写法，
 * 以免在出厂 YAML 的 builtin 标记之外再维护第二份清单（那份中心清单正是被拆掉的东西）。
 *   一 loadTemplate(...) 括号内处于取值位的字面量（含三元分支，条件位与 typeof 比较不算）
 *   二 templateKeys: [...] 的数组项（角色能力卡声明该角色能跑哪些模板）
 *   三 名字含 template/tpl 的常量：右值是单个字面量、是两支都写成字面量的三元、
 *      或整张对象/数组字面量表（载体默认模板映射就是最后这种）
 *   四 xxx.templateKey === 'y' 的比较右值
 * 判定只看取值位，是因为 `const tplFile = typeof params['prompt_tpl'] === 'string' ? … : 'adapt-audit.md'`
 * 这类写法里的引号是属性名/类型名/提示词文件名，不是模板 key。
 * 返回 key → 首个引用点（相对 apps/server 的路径:行号），报错时直接指到源码位置。
 * 某行确需豁免时在该行加 `tpl-ref-ok` 并写明理由。
 */
function collectCodeReferencedTemplateKeys(): Map<string, string> {
  const found = new Map<string, string>()
  const record = (key: string | undefined, site: string): void => {
    if (key && KEY_SHAPE.test(key) && !found.has(key)) found.set(key, site)
  }
  const KEY_LIT = '[a-zA-Z][\\w-]*'
  const tplConst = '(?:const|let)\\s+[A-Za-z0-9_]*(?:template|tpl)[A-Za-z0-9_]*'
  for (const abs of listSourceFiles(SERVER_SRC_DIR)) {
    const rel = relative(SERVER_ROOT, abs).replace(/\\/g, '/')
    const lines = readFileSync(abs, 'utf8').split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? ''
      if (line.includes('tpl-ref-ok')) continue
      const site = `${rel}:${i + 1}`
      for (const m of line.matchAll(/loadTemplate\(([^)]*)\)/g)) {
        for (const k of (m[1] ?? '').matchAll(new RegExp(String.raw`[(?:]\s*${quotedSource(KEY_LIT)}`, 'g'))) record(k[1], site)
      }
      for (const m of line.matchAll(/templateKeys:\s*\[([^\]]*)\]/g)) {
        for (const k of (m[1] ?? '').matchAll(new RegExp(quotedSource(KEY_LIT), 'g'))) record(k[1], site)
      }
      // typeof 守卫里的右值是 JS 类型名（typeof s.templateKey === 'string'），不是模板 key
      if (!/\btypeof\b/.test(line)) {
        for (const m of line.matchAll(new RegExp(String.raw`\.templateKey\s*===\s*${quotedSource(KEY_LIT)}`, 'g'))) record(m[1], site)
      }
      const direct = line.match(new RegExp(String.raw`${tplConst}\s*=\s*${quotedSource(KEY_LIT)}\s*;?\s*(?://.*)?$`, 'i'))
      if (direct) record(direct[1], site)
      const ternary = line.match(new RegExp(String.raw`${tplConst}\s*=.*\?\s*${quotedSource(KEY_LIT)}\s*:\s*${quotedSource(KEY_LIT)}`, 'i'))
      if (ternary) {
        record(ternary[1], site)
        record(ternary[2], site)
      }
      const opensTable = line.match(new RegExp(String.raw`${tplConst}\s*(?::[^=]*)?=\s*[{[]\s*$`, 'i'))
      if (opensTable) {
        let j = i + 1
        for (; j < lines.length; j++) {
          const row = lines[j] ?? ''
          if (/[}\]]/.test(row)) break
          if (row.includes('tpl-ref-ok')) continue
          for (const k of row.matchAll(new RegExp(String.raw`:\s*${quotedSource(KEY_LIT)}[,\s]*$`, 'g'))) record(k[1], `${rel}:${j + 1}`)
        }
        i = j // 表体已整段读入，续行的行内规则不再重复处理
      }
    }
  }
  return found
}

function main(): void {
  const gateErrors: string[] = []
  if (!existsSync(TEMPLATES_DIR)) {
    console.log(`❌ 模板目录不存在：${TEMPLATES_DIR}（出厂资产整批缺失）`)
    process.exitCode = 1
    return
  }
  const fileByKey = new Map(
    readdirSync(TEMPLATES_DIR)
      .filter((f) => /^[\w-]+\.ya?ml$/.test(f))
      .map((f) => [f.replace(/\.ya?ml$/, ''), f] as const),
  )
  const onDisk = new Set(fileByKey.keys())

  // ---------- 闸一 · 出厂对账 ----------
  console.log('—— 闸一 · 出厂对账（git 索引登记的模板必须落盘）——')
  const liveFactoryWorkspace = resolve(TEMPLATES_DIR) === resolve(join(ROOT, 'workspace', 'templates'))
  const tracked = liveFactoryWorkspace ? factoryKeysFromGitIndex() : null
  if (tracked === null) {
    const why = liveFactoryWorkspace ? '本机 git 不可用，或该检出不是 git 工作树' : `模板目录被指向 ${TEMPLATES_DIR}，不是出厂 workspace 副本`
    console.log(`⏭️  本闸跳过（${why}）；闸二不依赖 git，仍然生效`)
    // 机器可读判定行：人读的 ⏭️ 文案在管道里等于「没输出」，上游（统一 runner / 门禁脚本）需要
    // 一个稳定前缀来区分「闸生效且通过」与「闸被前置条件跳过」。退出码暂不变（跳过仍算绿），
    // 把 SKIPPED 计为红属于门禁链收紧，另行登记。
    console.log(`GATE1=SKIPPED(${why})`)
  } else {
    const trackedSet = new Set(tracked)
    const missing = tracked.filter((k) => !onDisk.has(k))
    for (const k of missing) {
      gateErrors.push(`出厂模板「${k}」在 git 索引里有登记，但 workspace/templates/${k}.yaml 不在磁盘上 → 恢复该文件；确认下架才 git rm`)
    }
    const localOnly = [...onDisk].filter((k) => !trackedSet.has(k))
    console.log(missing.length === 0 ? `✅ 索引登记 ${tracked.length} 份全部落盘${localOnly.length ? `（另有 ${localOnly.length} 份工作区自建模板不参与对账）` : ''}` : `❌ 索引登记 ${tracked.length} 份，缺失 ${missing.length} 份：${missing.join(', ')}`)
    console.log('GATE1=ACTIVE')
  }

  // ---------- 闸二 · 引用闭包（代码 → 模板、模板 → 模板）----------
  console.log('—— 闸二 · 引用闭包（被引用到的模板必须落盘）——')
  const codeRefs = collectCodeReferencedTemplateKeys()
  if (codeRefs.size === 0) {
    gateErrors.push('代码引用扫描一个模板 key 都没取到，扫描规则已失效（检查服务端源码目录与匹配位置）')
    console.log('❌ 代码引用扫描结果为空')
  } else {
    const dangling = [...codeRefs.keys()].filter((k) => !onDisk.has(k))
    for (const k of dangling) gateErrors.push(`代码把「${k}」当模板 key 使用（首见 ${codeRefs.get(k)}），但该模板不在磁盘上`)
    console.log(dangling.length === 0 ? `✅ 代码引用 ${codeRefs.size} 个模板 key：${[...codeRefs.keys()].sort().join(', ')}` : `❌ 代码引用 ${codeRefs.size} 个模板 key，悬空 ${dangling.length} 个：${dangling.join(', ')}`)
  }

  let tplCount = 0
  let errorCount = 0
  let warnCount = 0
  let stepCount = 0

  for (const key of [...onDisk].sort()) {
    const name = fileByKey.get(key) ?? `${key}.yaml`
    const text = readFileSync(join(TEMPLATES_DIR, name), 'utf8')
    const res = validateTemplateText(text, key)
    tplCount += 1
    const errs = [...res.errors]
    let warns = res.warnings
    // 独立复核 action ∈ KNOWN_ACTIONS（validate 已内含，此处再钉一枚 CI 断言）
    if (res.template) {
      stepCount += res.template.steps.length
      for (const s of res.template.steps) {
        if (!(KNOWN_ACTIONS as readonly string[]).includes(s.action)) errs.push(`步骤 ${s.key} 的 action「${s.action}」未注册`)
      }
      errs.push(...continuityTemplateErrors(res.template))
      const flags = templateFlags(key)
      // 出厂资产不留悬空引用：编辑期放行是给草稿的，给用户的包里指向缺失模板/缺失提示词就是坏件
      if (flags.builtin) {
        const promoted = warns.filter((w) => REF_INTEGRITY_WARNINGS.some((p) => w.startsWith(p)))
        if (promoted.length) {
          errs.push(...promoted.map((w) => `出厂模板引用断裂 → ${w}`))
          warns = warns.filter((w) => !promoted.includes(w))
        }
      }
      const rv = flags.reviewVariant
      if (rv && !onDisk.has(rv)) {
        errs.push(`模板 ${key} 声明 review_variant「${rv}」，但该模板不在磁盘上（勾选审阅后执行会直接找不到模板）`)
      }
    }
    if (errs.length) {
      errorCount += errs.length
      console.log(`❌ ${key}`)
      for (const e of errs) console.log(`     · ${e}`)
    } else if (warns.length) {
      warnCount += warns.length
      console.log(`⚠️  ${key}（${res.template?.steps.length ?? '?'} 步）`)
      for (const w of warns) console.log(`     · ${w}`)
    } else {
      console.log(`✅ ${key}（${res.template?.steps.length ?? '?'} 步）`)
    }
  }

  const allErrors = gateErrors.length + errorCount
  if (gateErrors.length) {
    console.log('\n存在性闸发现的错误：')
    for (const e of gateErrors) console.log(`  · ${e}`)
  }
  console.log(`\n==== 模板校验：${tplCount} 份 / ${stepCount} 步 · ${allErrors} 错误 · ${warnCount} 警告 ====`)
  process.exitCode = allErrors > 0 ? 1 : 0
}

// 仅直接执行本脚本时跑 main（探针以 import 方式复用 continuityTemplateErrors，不触发扫描）
if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) main()
