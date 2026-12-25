/**
 * SFC 组件绑定守卫（模板标签必须在同一文件内可解析）。
 *
 * 动机：一次「视图层与状态层拆分」把 composable 抽走后，同文件的 `import Icon` /
 * `import ProvenanceBadge` 被一并删掉，而模板仍在用这两个标签。本应用没有任何
 * `app.component()` 全局注册、也没有 unplugin 自动导入，所以未解析的标签被 Vue 渲染成
 * 一个**空的自定义元素**：图标整片消失、下拉框只剩一块定宽空白。vue-tsc 在
 * `strictTemplates` 关闭（本仓默认）时把未知标签当 `any` 放过，构建也不报错——
 * 这类缺陷只有跑到界面上才看得见，因此把判定前移到离线门禁。
 *
 * 判定契约（保守，只抓「标签在本文件既没 import 也没局部注册」这一类）：
 *   - 使用 = 顶层 `<template>` 块里出现的 PascalCase 标签（HTML 注释内的不算）。
 *   - 绑定 = 整条 import 语句的默认名与具名（可跨行、含 `import D, { type T } from`）、
 *     `components: { X }` 选项键、`const X = defineAsyncComponent/markRaw/defineComponent`、
 *     `resolveComponent('X')` 的字面量参数。
 *   - Vue 内置与路由内置（Transition / Teleport / RouterView 等）不算缺失。
 *   - `<component :is>` 走运行时解析，静态面不判定。
 *
 * 离线：只读源码，不起服务、不联网、不写盘。
 * 用法：npx tsx apps/web/scripts/probe-sfc-components.ts（从仓库根执行）
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const srcRoot = resolve(here, '../src')

/**
 * 被扫文件数下限：低于此值说明遍历坏掉了，守卫会静默空跑。
 * 现盘 184 份（角色设置从多弹窗改成并排卡片后一次性少了二十余份），下限留 14 份余量：
 * 遍历坏掉照样判红，再来一次批量退场也会先在这里响，而不是等绑定断言变空。
 */
const MIN_FILES = 170

/** Vue / vue-router 的内置 PascalCase 组件，无需 import。 */
const GLOBALS = new Set([
  'Transition',
  'TransitionGroup',
  'KeepAlive',
  'Teleport',
  'Suspense',
  'BaseTransition',
  'ClientOnly',
  'RouterView',
  'RouterLink',
])

let passed = 0
const results: string[] = []

function check(ok: boolean, message: string): void {
  if (ok) {
    passed++
    results.push(`PASS  ${message}`)
    return
  }
  results.push(`FAIL  ${message}`)
  console.error(`  FAIL  ${message}`)
  process.exitCode = 1
}

/** 取 SFC 顶层 template 块：从第一个 `<template` 到其后第一个 `<script` / `<style` 之前。 */
function templateOf(source: string): string {
  const start = source.indexOf('<template')
  if (start < 0) return ''
  let end = source.length
  for (const marker of [
    source.indexOf('<script', start),
    source.indexOf('<style', start),
  ]) {
    if (marker > start && marker < end) end = marker
  }
  return source.slice(start, end)
}

/** 收集本文件内已绑定的组件名。 */
function boundNames(source: string): Set<string> {
  const names = new Set<string>()
  for (const m of source.matchAll(/\bimport\s+([\s\S]*?)\s*from\s*['"][^'"]+['"]/g)) {
    const clause = m[1]!
      .replace(/\btype\b/g, ' ')
      .replace(/\bas\s+([A-Za-z0-9_$]+)/g, '$1')
    for (const piece of clause.split(/[,{\s]/)) {
      const t = piece.trim()
      if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(t)) names.add(t)
    }
  }
  for (
    let m = /(?:const|let)\s+([A-Z][A-Za-z0-9_]*)\s*=\s*(?:defineAsyncComponent|markRaw|defineComponent)\b/.exec(source);
    m;
    m = /(?:const|let)\s+([A-Z][A-Za-z0-9_]*)\s*=\s*(?:defineAsyncComponent|markRaw|defineComponent)\b/.exec(source.slice(m.index + 1))
  ) {
    names.add(m[1]!)
  }
  for (const m of source.matchAll(/components\s*:\s*\{([^}]*)\}/g)) {
    for (const part of m[1]!.split(',')) {
      const key = part.split(':')[0]!.trim().replace(/['"]/g, '')
      if (key) names.add(key)
    }
  }
  for (const m of source.matchAll(/resolveComponent\(\s*['"]([A-Z][A-Za-z0-9_]*)['"]/g))
    names.add(m[1]!)
  return names
}

type Miss = { file: string; line: number; tag: string }

/** 核心判定：返回该文件里未绑定的 PascalCase 标签（含行号）。 */
function missingTags(file: string, source: string): Miss[] {
  const tpl = templateOf(source)
  if (!tpl) return []
  const bound = boundNames(source)
  const stripped = tpl.replace(/<!--[\s\S]*?-->/g, '')
  const offset = source.indexOf('<template')
  const out: Miss[] = []
  const seen = new Set<string>()
  for (const m of stripped.matchAll(/<([A-Z][A-Za-z0-9_]*)[\s/>]/g)) {
    const tag = m[1]!
    if (GLOBALS.has(tag) || bound.has(tag) || seen.has(tag)) continue
    seen.add(tag)
    out.push({
      file,
      line: source.slice(0, offset + m.index).split('\n').length,
      tag,
    })
  }
  return out
}

function main(): void {
  // 1. 自检：四种形态必须分别命中/放过，否则判定是空跑或误报。
  check(
    missingTags('a.vue', '<template><Foo /></template>').length === 1,
    '守卫自检：未绑定的 PascalCase 标签被抓出（本探针要拦的形态）',
  )
  check(
    missingTags(
      'b.vue',
      '<script setup>import ActionMenu,\n  type ActionMenuItem,\n} from "./ActionMenu.vue"</script><template><ActionMenu /></template>',
    ).length === 0,
    '守卫自检：跨行的「默认名 + 具名」import 计入绑定（按行取会把好件误报成缺失）',
  )
  check(
    missingTags(
      'c.vue',
      '<script>export default { components: { Panel } }</script><template><Panel /></template>',
    ).length === 0,
    '守卫自检：options API 的 components 局部注册计入绑定',
  )
  check(
    missingTags(
      'd.vue',
      '<template><Transition /><Teleport to="body"><RouterView /></Teleport><!-- <Ghost /> --></template>',
    ).length === 0,
    '守卫自检：Vue/路由内置组件与注释里的标签不算缺失（防误报）',
  )

  // 2. 真实面：遍历 apps/web/src。
  const files = new Map<string, string>()
  ;(function walk(dir: string): void {
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name)
      if (statSync(abs).isDirectory()) walk(abs)
      else if (name.endsWith('.vue'))
        files.set(relative(srcRoot, abs), readFileSync(abs, 'utf8'))
    }
  })(srcRoot)

  check(
    files.size >= MIN_FILES,
    `遍历到 ${files.size} 个 .vue 单文件组件（下限 ${MIN_FILES}，防止守卫空跑）`,
  )

  const misses: Miss[] = []
  for (const [file, source] of files) misses.push(...missingTags(file, source))
  for (const m of misses)
    check(false, `${m.file}:${m.line} 模板用了 <${m.tag}> 但本文件未导入/未注册`);
  check(
    misses.length === 0,
    `全站 ${files.size} 个 SFC 的模板标签均可在本文件解析（未绑定 ${misses.length} 处）`,
  )

  console.log(`\n==== SFC 组件绑定守卫：${passed} 项通过 ====`)
  if (process.exitCode === 1) {
    for (const line of results)
      if (line.startsWith('FAIL')) console.log('  ' + line)
    process.exit(1)
  }
}

main()
