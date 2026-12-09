/**
 * 基座去产品依赖节——由 probe-arch.ts 的规则十一整节住在这里（入口按 --section 动态导入）。
 *
 * 钉住三件事：
 * 一 services/provenance.ts 是通用基座（内容指纹与溯源登记），它不得 import 创作画布产品目录
 *    services/creation/。判定分两层：直接 import 面（词法扫描，注释与字符串里的路径文本不算依赖）
 *    与静态 import 图的传递闭包（只认相对 import，含动态 import 与 export…from 再导出），
 *    后者拦得住「先拐个弯再进产品目录」的绕行形态。
 * 二 节点规格契约（parseNodeSpec / safeParseSpec 及枚举与类型）的定义点必须住在中立模块
 *    services/canvas-spec.ts。判定不只看文本位置：运行时要求薄壳再导出的符号与中立模块是同一实现引用，
 *    复制一份实现会立刻判红，因为两份解析规则一旦分叉，画布写入校验与溯源登记对同一份 spec 给出不同结论。
 * 三 全仓 import 图的循环依赖棘轮：实测强连通分量集合必须落在冻结基线之内，新增环即红。
 *    基线数据在 probes/arch/dependency-cycles.ts，随代码评审同步收紧（消解环后下调基线条目，
 *    基线里残留的旧条目不会判红，但环检测器本身喂合成输入自证判定成立）。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { REPO_ROOT, type Checker } from '../../probe-lib'
import { lexSource } from '../../lex-source'
import {
  CYCLE_BASELINE,
  CYCLE_BASELINE_GROUPS,
  CYCLE_BASELINE_MEMBERS,
  CYCLE_BASELINE_SRC_FILES,
} from './dependency-cycles'

const SERVER_SRC = join(REPO_ROOT, 'apps', 'server', 'src')
/** specifier 之前的代码以 from / import / import( 收尾，才认定这是一条 import 依赖（同 probe-arch 规则一的形态） */
const IMPORT_CONTEXT = /(?:\bfrom|\bimport\s*\(|\bimport)$/
/**
 * 创作画布产品目录：基座不得经任何路径抵达。
 * 口径只覆盖 services/creation/ 这一个目录；services/creation-chat/ 是另一条链，
 * 它对基座的反向依赖不在本条判定内（那是已知未收口项），别指望这条闸替它把关。
 */
const CREATION_DIR = /(^|\/)services\/creation\//

export interface ImportGraph {
  /** 相对路径（相对 src）→ 解析到的相对路径集合 */
  edges: Map<string, string[]>
  /** src 下参与建图的源文件相对路径 */
  files: string[]
  /** 相对 import 里解析不到磁盘文件的目标（扫描器覆盖度自证用） */
  unresolved: string[]
  /** 读取或词法解析失败而跳过的文件数 */
  skipped: number
}

function walkTs(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walkTs(p, out)
    else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

const relOf = (abs: string): string => relative(SERVER_SRC, abs).replace(/\\/g, '/')

/** 取一个源文件里的全部相对 import specifier（含动态 import 与再导出），注释与字符串内容不参与匹配 */
export function collectRelativeSpecifiers(src: string): string[] {
  const { code, strings } = lexSource(src)
  const out: string[] = []
  for (const token of strings) {
    if (!token.content.startsWith('.')) continue
    const before = code.slice(0, token.start).replace(/\s+$/, '')
    if (!IMPORT_CONTEXT.test(before)) continue
    out.push(token.content)
  }
  return out
}

/** 相对 specifier → src 内的目标相对路径；解析不到返回 null（非 ts 资源或扫描器盲区） */
export function resolveRelativeSpecifier(fromRel: string, spec: string): string | null {
  const baseAbs = resolve(SERVER_SRC, dirname(fromRel), spec.replace(/\.js$/, ''))
  const candidates = [`${baseAbs}.ts`, `${baseAbs}.tsx`, join(baseAbs, 'index.ts'), join(baseAbs, 'index.tsx')]
  for (const cand of candidates) {
    if (existsSync(cand)) return relOf(cand)
  }
  return null
}

/** 对 src 全量建 import 图：只认相对 import，绝对/包名 import 不构成目录方向依赖 */
export function buildImportGraph(): ImportGraph {
  const edges = new Map<string, string[]>()
  const unresolved: string[] = []
  let skipped = 0
  const files: string[] = []
  for (const abs of walkTs(SERVER_SRC)) {
    let src: string
    try {
      src = readFileSync(abs, 'utf8')
      lexSource(src)
    } catch {
      skipped += 1
      continue
    }
    const rel = relOf(abs)
    files.push(rel)
    const targets: string[] = []
    for (const spec of collectRelativeSpecifiers(src)) {
      const target = resolveRelativeSpecifier(rel, spec)
      if (!target) unresolved.push(`${rel} → ${spec}`)
      else targets.push(target)
    }
    edges.set(rel, [...new Set(targets)])
  }
  return { edges, files: files.sort(), unresolved, skipped }
}

/** 从入口出发的传递闭包（含入口自身） */
export function transitiveClosure(graph: ImportGraph, start: string): string[] {
  const seen = new Set<string>([start])
  const stack = [start]
  while (stack.length) {
    const cur = stack.pop()!
    for (const next of graph.edges.get(cur) ?? []) {
      if (!seen.has(next)) {
        seen.add(next)
        stack.push(next)
      }
    }
  }
  return [...seen].sort()
}

/** 强连通分量（Tarjan），返回成员数 >1 的环组与自环文件两份清单，组内成员按路径排序 */
export function findCycles(graph: ImportGraph): { groups: string[][]; selfLoops: string[] } {
  let counter = 0
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const stack: string[] = []
  const onStack = new Set<string>()
  const groups: string[][] = []
  const selfLoops: string[] = []
  const strongConnect = (v: string): void => {
    index.set(v, counter)
    low.set(v, counter)
    counter += 1
    stack.push(v)
    onStack.add(v)
    for (const w of graph.edges.get(v) ?? []) {
      if (!index.has(w)) {
        strongConnect(w)
        low.set(v, Math.min(low.get(v)!, low.get(w)!))
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v)!, index.get(w)!))
      }
    }
    if (low.get(v) === index.get(v)) {
      const comp: string[] = []
      let w: string
      do {
        w = stack.pop()!
        onStack.delete(w)
        comp.push(w)
      } while (w !== v)
      if (comp.length > 1) groups.push(comp.sort())
      else if ((graph.edges.get(v) ?? []).includes(v)) selfLoops.push(v)
    }
  }
  for (const v of graph.files) {
    if (!index.has(v)) strongConnect(v)
  }
  return { groups: groups.sort((a, b) => a.join(',').localeCompare(b.join(','))), selfLoops: selfLoops.sort() }
}

const cycleKey = (members: readonly string[]): string => members.join(' , ')

export async function runBaseDependency(checker: Checker): Promise<void> {
  const { check } = checker
  const graph = buildImportGraph()
  const provenanceRel = 'services/provenance.ts'

  // 一 直接 import 面：基座服务不得出现产品目录段
  const provenanceSrc = readFileSync(join(SERVER_SRC, provenanceRel), 'utf8')
  const directSpecs = collectRelativeSpecifiers(provenanceSrc)
  const directHits = directSpecs.filter((spec) => CREATION_DIR.test(spec) || /^\.\.?\/creation\//.test(spec))
  // 非空转哨兵：specifier 抽取必须真能看见 provenance 的相对 import，抽取器失效会让命中数恒为 0。
  check(
    directSpecs.length >= 6 && directSpecs.includes('./storage') && directSpecs.includes('../db'),
    `直接 import 抽取器非空转：provenance 的相对依赖可枚举（实测 ${directSpecs.length} 条，含 ./storage 与 ../db）`,
  )
  check(
    directHits.length === 0,
    `provenance 不得直接 import 创作画布产品目录（实测 ${directSpecs.length} 条相对依赖中命中 ${directHits.length} 条：${directHits.join('、') || '无'}）`,
  )

  // 二 传递闭包：绕经任何中间文件抵达产品目录同样判红
  const closure = transitiveClosure(graph, provenanceRel)
  const closureCreation = closure.filter((rel) => CREATION_DIR.test(rel))
  check(
    closure.length >= 20 && closure.includes('services/storage.ts') && closure.includes('services/provenance.ts'),
    `传递闭包扫描面非空：provenance 可达 ${closure.length} 个源文件且含已知依赖`,
  )
  check(
    closureCreation.length === 0,
    `provenance 的传递闭包不得含 services/creation 目录（闭包 ${closure.length} 文件，命中 ${closureCreation.length} 个：${closureCreation.join('、') || '无'}）`,
  )

  // 三 建图覆盖度自证：解析盲区会把「有依赖」伪装成「无依赖」
  check(graph.skipped === 0, `建图读取失败跳过的文件数为 0（实测 ${graph.skipped} 个）`)
  check(
    graph.files.length >= 300 && graph.unresolved.length === 0,
    `src 全量建图覆盖度自证：${graph.files.length} 个源文件、${graph.unresolved.length} 条未解析相对依赖、${[...graph.edges.values()].reduce((n, x) => n + x.length, 0)} 条已解析依赖边`,
  )

  // 四 环检测器喂合成输入自证：只跑真图时「0 组」既可能是无环也可能是检测器没工作
  const fixture: ImportGraph = {
    files: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'solo.ts'],
    edges: new Map([
      ['a.ts', ['b.ts']], ['b.ts', ['c.ts']], ['c.ts', ['a.ts', 'd.ts']],
      ['d.ts', ['e.ts']], ['e.ts', []], ['solo.ts', ['solo.ts']],
    ]),
    unresolved: [],
    skipped: 0,
  }
  const fixtureCycles = findCycles(fixture)
  check(
    fixtureCycles.groups.length === 1 && fixtureCycles.groups[0]?.join(',') === 'a.ts,b.ts,c.ts'
    && fixtureCycles.selfLoops.join(',') === 'solo.ts',
    `环检测器合成自证：三元环与自环各检出 1 处，无环的 d/e 不误报（实得 ${JSON.stringify(fixtureCycles)}）`,
  )

  // 五 棘轮：当前环集合必须落在冻结基线之内
  const cycles = findCycles(graph)
  const baselineKeys = new Set(CYCLE_BASELINE.map(cycleKey))
  const novelGroups = cycles.groups.filter((g) => !baselineKeys.has(cycleKey(g)))
  const novelSelfLoops = cycles.selfLoops.filter((f) => !baselineKeys.has(f))
  check(
    novelGroups.length === 0 && novelSelfLoops.length === 0,
    `循环依赖只允许基线内的 ${CYCLE_BASELINE.length} 组（新增 ${novelGroups.length + novelSelfLoops.length} 处：${novelGroups.map((g) => `${g.length} 成员环 ${g.join(' ↔ ')}`).concat(novelSelfLoops).join(' ;; ') || '无'}）`,
  )
  check(
    CYCLE_BASELINE.length === CYCLE_BASELINE_GROUPS
    && CYCLE_BASELINE.reduce((n, g) => n + g.length, 0) === CYCLE_BASELINE_MEMBERS
    && CYCLE_BASELINE.every((g) => g.length > 1 && g.every((m) => graph.files.includes(m))),
    `基线自证：组数 ${CYCLE_BASELINE.length}/${CYCLE_BASELINE_GROUPS}、成员 ${CYCLE_BASELINE.reduce((n, g) => n + g.length, 0)}/${CYCLE_BASELINE_MEMBERS}，且基线里每个成员文件在 src 里仍存在（建图 ${graph.files.length} 个源文件，冻结基线时 ${CYCLE_BASELINE_SRC_FILES} 个）`,
  )
  check(
    new Set(CYCLE_BASELINE.map(cycleKey)).size === CYCLE_BASELINE.length && CYCLE_BASELINE.every((g) => g.every((m) => m.includes('/'))),
    `基线条目无重复且每项都写出目录内完整相对路径（${CYCLE_BASELINE.length} 条）`,
  )

  // 六 定义点归位 + 单一实现引用：薄壳再导出必须与中立模块同源
  const canvasSpecRel = 'services/canvas-spec.ts'
  const shellRel = 'services/creation/spec.ts'
  const canvasExists = graph.files.includes(canvasSpecRel)
  const canvasSrc = canvasExists ? readFileSync(join(SERVER_SRC, canvasSpecRel), 'utf8') : ''
  const shellSrc = readFileSync(join(SERVER_SRC, shellRel), 'utf8')
  const canvasCode = canvasExists ? lexSource(canvasSrc).code : ''
  const shellCode = lexSource(shellSrc).code
  check(
    /export function parseNodeSpec\s*\(/.test(canvasCode) && /export function safeParseSpec\s*\(/.test(canvasCode),
    `节点规格解析的定义点在中立模块 ${canvasSpecRel}（实测 parse ${canvasCode.includes('export function parseNodeSpec') ? '在位' : '缺失'} / safe ${canvasCode.includes('export function safeParseSpec') ? '在位' : '缺失'}）`,
  )
  check(
    !/export function parseNodeSpec\s*\(/.test(shellCode) && !/export function safeParseSpec\s*\(/.test(shellCode),
    `${shellRel} 不再各自持有节点规格解析实现（防第二份解析规则）`,
  )
  const canvasMod: typeof import('../../../src/services/canvas-spec') | null = canvasExists
    ? await import('../../../src/services/canvas-spec')
    : null
  const shellMod = await import('../../../src/services/creation/spec')
  const movedValues = ['parseNodeSpec', 'safeParseSpec', 'GEN_KINDS', 'EDIT_MODES', 'SUBTITLE_MODES', 'COMPOSE_FITS'] as const
  const identity = movedValues.map((name) => (canvasMod as Record<string, unknown> | null)?.[name] === (shellMod as Record<string, unknown>)[name])
  check(
    canvasMod !== null && identity.every(Boolean),
    `薄壳再导出与中立模块是同一实现引用（${identity.filter(Boolean).length}/${movedValues.length} 个符号同源：${movedValues.filter((_, i) => !identity[i]).join('、') || '无差异'}）`,
  )
  // 运行时行为锚：解耦后画布节点规格仍能正常解析、坏输入仍退回问题清单而不是抛错
  if (canvasMod) {
    const parsed = canvasMod.parseNodeSpec({ genKind: 'image', prompt: 'x' })
    check(parsed.genKind === 'image' && parsed.prompt === 'x', `gen 节点规格解析可用（实测 genKind=${parsed.genKind} / prompt=${parsed.prompt}）`)
    const broken = canvasMod.safeParseSpec('{"genKind":"image"')
    check(broken.spec === null && typeof broken.error === 'string' && broken.error.length > 0, `坏 JSON 退回错误串而不是抛错（实测 error=${broken.error ?? '空'}）`)
    const illegal = canvasMod.safeParseSpec('{"genKind":"oops"}')
    check(illegal.spec === null && (illegal.error ?? '').includes('genKind'), `非法生成类型按枚举拒绝（实测 error=${illegal.error ?? '空'}）`)
  }
}
