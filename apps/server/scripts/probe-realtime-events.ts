/**
 * 实时事件消费面探针——前端实时订阅与 StudioEvent 推送面逐事件对账
 *   cd apps/server && npx tsx scripts/probe-realtime-events.ts [--section=coverage|self-check|lifecycle-guard]
 *
 * coverage 节：
 *   1. 从 services/events.ts 解析全部 StudioEvent 变体名与顶层字段名；
 *   2. 词法扫描 apps/web/src 下 studioOn('…') 与 *.on('…') 订阅调用（剥注释、只认字符串字面量
 *      token，注释和文案里的假调用不计），排除传输通道名 studio.event（它只是 socket 单通道名，
 *      不能充当业务事件覆盖证据）；
 *   3. 每个服务端事件要么有前端订阅方，要么显式登记进 NOT_SUBSCRIBED 并写明理由；
 *      只在服务端进程内流通、由 SSE 端点重新投影下发的分支登记进 probes/event-surface.ts 的 BUS_ONLY_EVENTS；
 *   4. 反向对账：前端订阅到的事件名与 StudioEventMap 声明的事件名都必须在服务端 StudioEvent 中存在；
 *   5. 字段对账：每个变体的 payload 顶层字段名集合在服务端联合分支与前端 StudioEventMap 之间逐项一致
 *      （服务端分支的 type 判别字段不属于 payload，不参与比较；嵌套对象的内部字段不展开）。
 *   登记表自身也被反向校验：键必须存在于服务端事件、理由非空、已订阅的事件不得再占登记位。
 *
 * 判据上限：本探针只证「存在订阅调用 + 双端字段名自洽」，不证宿主机页面已加入桥接投递所需的房间；
 *   房间挂载链由对应视图的挂载/退订配对核查取证。
 *
 * self-check 节：对上面的纯函数喂合成输入，钉住覆盖判定、登记放行、陈旧登记判红、传输通道排除、
 *   反向未知事件判出与字段名漂移判出，避免扫描面退化后 coverage 节空集恒绿。
 * lifecycle-guard 节：静态钉住创作画布 run 对账的卸载守卫——dispose 置位、挂载复位，且兜底轮询
 *   与事件去抖的调度入口在 disposed 时早退，防止在飞请求落回后复活定时器。
 * delivery 节：校验组合根桥接所用房间解析规则（services/studio-rooms.ts）——典型事件解析逐位等价、
 *   需回查 projectId 的 run 事件用假回查证明追加的是真实项目房间而非把 runId 当 projectId、
 *   canvas.changed 缺 canvasId 或非正整数时不产出越界房间，
 *   服务端每个事件变体都能解析出至少一个白名单房间（run/project/canvas），且 index.ts 确实调用该共用函数。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeChecker, REPO_ROOT, runSections, type Checker } from './probe-lib'
import { lexSource } from './lex-source'
import { BUS_ONLY_EVENTS } from './probes/event-surface'

/** 明确不订阅的前端事件登记：键为服务端事件名，值为不订阅的理由 */
export const NOT_SUBSCRIBED: Record<string, string> = {}

/** Socket.IO 单通道名：出现在 .on('…') 调用里但不是业务事件，不计入订阅命中集 */
export const TRANSPORT_CHANNEL = 'studio.event'

/** 从服务端事件定义联合体提取变体名（`{ type: '…' }` 形态） */
export function collectServerEvents(src: string): string[] {
  return [...new Set([...src.matchAll(/\{\s*type:\s*'([\w.]+)'/g)].map((m) => m[1]!))]
}

/** 从一段脚本源码提取被订阅的事件名：只认 studioOn('x') 与 xxx.on('x') 两种调用形态 */
export function collectSubscribedEvents(src: string): string[] {
  const { code, strings } = lexSource(src)
  const out = new Set<string>()
  for (const token of strings) {
    const before = code.slice(0, token.start).replace(/\s+$/, '')
    if (/(?:\bstudioOn\s*\(|\.\s*on\s*\()$/.test(before) && token.content !== TRANSPORT_CHANNEL) out.add(token.content)
  }
  return [...out]
}

/** 找出既无前端订阅方、又未在登记表中的事件 */
/** 从事件名与顶层字段名构造可投递性检查用的事件样例（只填房间解析关心的标识字段） */
export function sampleServerEvent(type: string, fields: readonly string[]): Record<string, unknown> {
  const sample: Record<string, unknown> = { type }
  for (const f of fields) {
    if (f === 'runId' || f === 'projectId' || f === 'canvasId') sample[f] = 7
    else sample[f] = 'x'
  }
  return sample
}

export function findUncovered(events: readonly string[], subscribed: readonly string[], registry: Record<string, string>): string[] {
  const hasSub = new Set(subscribed)
  return events.filter((e) => !hasSub.has(e) && !Object.prototype.hasOwnProperty.call(registry, e))
}

/** 找出登记表里已不存在于服务端事件、或与订阅方重复的过期条目 */
export function findStaleRegistry(events: readonly string[], subscribed: readonly string[], registry: Record<string, string>): string[] {
  const known = new Set(events)
  const hasSub = new Set(subscribed)
  return Object.keys(registry).filter((k) => !known.has(k) || hasSub.has(k))
}

/** 找出前端订阅到或声明了、但服务端 StudioEvent 联合体里不存在的事件名 */
export function findUnknownEvents(events: readonly string[], names: readonly string[]): string[] {
  const known = new Set(events)
  return names.filter((n) => !known.has(n))
}

type FieldMap = Record<string, string[]>

/** 跳过字符串字面量：src[i] 是引号，返回闭引号后一位 */
function skipString(src: string, i: number): number {
  const quote = src[i]!
  i += 1
  while (i < src.length) {
    if (src[i] === '\\') i += 2
    else if (src[i] === quote || src[i] === '\n') return i + 1
    else i += 1
  }
  return i
}

/** 从开括号位置找到配对的闭括号位置（跳过字符串内部的花括号） */
function matchBrace(src: string, open: number): number {
  let depth = 0
  for (let i = open; i < src.length;) {
    const c = src[i]!
    if (c === "'" || c === '"' || c === '`') {
      i = skipString(src, i)
      continue
    }
    if (c === '{') depth += 1
    else if (c === '}') {
      depth -= 1
      if (depth === 0) return i
    }
    i += 1
  }
  return src.length
}

/** 解析对象类型体（不含外层花括号）的顶层字段名，按升序返回 */
function parseTopLevelFields(body: string): string[] {
  const fields: string[] = []
  let depth = 0
  let segStart = 0
  const flush = (seg: string): void => {
    const colon = seg.indexOf(':')
    if (colon < 0) return
    const raw = seg.slice(0, colon).trim()
    const name = raw.endsWith('?') ? raw.slice(0, -1).trim() : raw
    if (/^[A-Za-z_$][\w$]*$/.test(name)) fields.push(name)
  }
  for (let i = 0; i < body.length;) {
    const c = body[i]!
    if (c === "'" || c === '"' || c === '`') {
      i = skipString(body, i)
      continue
    }
    if (c === '{' || c === '[' || c === '(') {
      depth += 1
      i += 1
      continue
    }
    if (c === '}' || c === ']' || c === ')') {
      depth -= 1
      i += 1
      continue
    }
    if ((c === ';' || c === '\n') && depth === 0) {
      flush(body.slice(segStart, i))
      segStart = i + 1
    }
    i += 1
  }
  flush(body.slice(segStart))
  return fields.sort()
}

/** 服务端 StudioEvent 每个变体的 payload 顶层字段名（排除 type 判别字段） */
export function collectServerEventFields(src: string): FieldMap {
  const code = lexSource(src).code
  const out: FieldMap = {}
  for (const m of code.matchAll(/\{\s*type:\s*'([\w.]+)'/g)) {
    const open = code.indexOf('{', m.index!)
    if (open < 0) continue
    const close = matchBrace(code, open)
    const body = code.slice(open + 1, close)
    out[m[1]!] = parseTopLevelFields(body).filter((f) => f !== 'type')
  }
  return out
}

/** 前端 StudioEventMap 每个事件 payload 的顶层字段名 */
export function collectWebEventFields(src: string): FieldMap {
  const code = lexSource(src).code
  const ifaceAt = code.indexOf('interface StudioEventMap')
  const out: FieldMap = {}
  if (ifaceAt < 0) return out
  const open = code.indexOf('{', ifaceAt)
  if (open < 0) return out
  const close = matchBrace(code, open)
  let i = open + 1
  while (i < close) {
    const c = code[i]!
    if (c === "'" || c === '"') {
      const quote = c
      const end = code.indexOf(quote, i + 1)
      if (end < 0 || end > close) break
      const key = code.slice(i + 1, end)
      i = end + 1
      while (i < close && /\s/.test(code[i]!)) i += 1
      if (code[i] !== ':') continue
      i += 1
      while (i < close && /\s/.test(code[i]!)) i += 1
      if (code[i] === '{') {
        const objClose = matchBrace(code, i)
        out[key] = parseTopLevelFields(code.slice(i + 1, objClose))
        i = objClose + 1
      }
      continue
    }
    i += 1
  }
  return out
}

/** 从代码视图截取具名函数的花括号体（含外层花括号） */
function extractFunctionBody(code: string, name: string): string {
  const at = code.indexOf(`function ${name}(`)
  if (at < 0) return ''
  const open = code.indexOf('{', at)
  if (open < 0) return ''
  let depth = 0
  for (let i = open; i < code.length;) {
    const c = code[i]!
    if (c === "'" || c === '"' || c === '`') {
      i = skipString(code, i)
      continue
    }
    if (c === '{') depth += 1
    else if (c === '}') {
      depth -= 1
      if (depth === 0) return code.slice(open, i + 1)
    }
    i += 1
  }
  return code.slice(open)
}

/** 比较双端每个事件的字段名集合，返回不一致描述清单 */
export function findFieldMismatches(serverFields: FieldMap, webFields: FieldMap): string[] {
  const out: string[] = []
  for (const event of Object.keys(serverFields)) {
    if (!webFields[event]) continue
    const a = new Set(serverFields[event])
    const b = new Set(webFields[event])
    const onlyServer = [...a].filter((f) => !b.has(f))
    const onlyWeb = [...b].filter((f) => !a.has(f))
    if (onlyServer.length || onlyWeb.length) out.push(`${event}(仅服务端 ${onlyServer.join('、') || '无'} / 仅前端 ${onlyWeb.join('、') || '无'})`)
  }
  return out
}

function collectWebSubscriptions(): { subscribed: string[]; files: number } {
  const root = join(REPO_ROOT, 'apps', 'web', 'src')
  const subscribed = new Set<string>()
  let files = 0
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(abs)
        continue
      }
      if (!entry.isFile() || !/\.(ts|vue)$/.test(entry.name)) continue
      files += 1
      let src = readFileSync(abs, 'utf8')
      if (entry.name.endsWith('.vue')) {
        src = [...src.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1] ?? '').join('\n')
      }
      for (const event of collectSubscribedEvents(src)) subscribed.add(event)
    }
  }
  walk(root)
  return { subscribed: [...subscribed].sort(), files }
}

async function main(): Promise<void> {
  const log = (await import('../src/logger')).createLogger('probe-realtime-events')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const runners: Record<string, () => Promise<void>> = {
    coverage: async () => {
      const eventsSrc = readFileSync(join(REPO_ROOT, 'apps', 'server', 'src', 'services', 'events.ts'), 'utf8')
      const socketSrc = readFileSync(join(REPO_ROOT, 'apps', 'web', 'src', 'lib', 'socket.ts'), 'utf8')
      const events = collectServerEvents(eventsSrc)
      check(events.length >= 16, `服务端事件定义解析到足量变体（${events.length} 个）`)
      const { subscribed, files } = collectWebSubscriptions()
      check(files >= 20 && subscribed.length >= 8, `前端订阅扫描面非空（${files} 个源文件 / 命中 ${subscribed.length} 个事件名）`)
      const busOnly = Object.entries(BUS_ONLY_EVENTS).filter(([name, reason]) => !events.includes(name) || !reason.trim())
      check(busOnly.length === 0, `总线内投递登记表每条都指向真实服务端事件且理由非空（异常 ${busOnly.length}：${busOnly.map(([k]) => k).join('、') || '无'}）`)
      const missing = findUncovered(events, subscribed, { ...NOT_SUBSCRIBED, ...BUS_ONLY_EVENTS })
      check(missing.length === 0, `每个服务端事件都有前端订阅方、显式不订阅登记或总线内投递登记（缺 ${missing.length}：${missing.join('、') || '无'}）`)
      const stale = findStaleRegistry(events, subscribed, NOT_SUBSCRIBED)
      check(stale.length === 0, `不订阅登记表无未知事件或重复占位（问题条目 ${stale.length}：${stale.join('、') || '无'}）`)
      const doubleBooked = Object.keys(NOT_SUBSCRIBED).filter((k) => Object.prototype.hasOwnProperty.call(BUS_ONLY_EVENTS, k))
      check(doubleBooked.length === 0, `同一事件不得同时占不订阅登记与总线内投递两格（重叠 ${doubleBooked.length}：${doubleBooked.join('、') || '无'}）`)
      const blankReason = Object.entries(NOT_SUBSCRIBED)
        .filter(([, reason]) => !reason.trim())
        .map(([k]) => k)
      check(blankReason.length === 0, `不订阅登记表每条都写明理由（空理由 ${blankReason.length}：${blankReason.join('、') || '无'}）`)
      const webFields = collectWebEventFields(socketSrc)
      const unknownDeclared = findUnknownEvents(events, Object.keys(webFields))
      check(unknownDeclared.length === 0, `前端 StudioEventMap 不声明服务端不存在的事件（多 ${unknownDeclared.length}：${unknownDeclared.join('、') || '无'}）`)
      const unknownSubscribed = findUnknownEvents(events, subscribed)
      check(unknownSubscribed.length === 0, `前端订阅的事件名都在服务端 StudioEvent 中存在（多 ${unknownSubscribed.length}：${unknownSubscribed.join('、') || '无'}）`)
      const serverFields = collectServerEventFields(eventsSrc)
      const socketEvents = events.filter((e) => !Object.prototype.hasOwnProperty.call(BUS_ONLY_EVENTS, e))
      check(Object.keys(serverFields).length === events.length && Object.keys(webFields).length === socketEvents.length, `双端字段面解析覆盖全部投递变体（服务端 ${Object.keys(serverFields).length} / 前端 ${Object.keys(webFields).length} / 事件 ${events.length}，其中总线内 ${events.length - socketEvents.length} 条不进前端事件表）`)
      const mismatches = findFieldMismatches(serverFields, webFields)
      check(mismatches.length === 0, `双端每个事件的 payload 顶层字段名逐项一致（不一致 ${mismatches.length}：${mismatches.join('；') || '无'}）`)
    },
    'self-check': async () => {
      const synthetic = ["{ type: 'alpha.changed'; runId: number; nested: { a: string; b: number }; note?: string }", "{ type: 'beta.done'; runId: number }", "{ type: 'gamma.failed'; runId: number }"].join(' | ')
      const events = collectServerEvents(synthetic)
      check(events.join(',') === 'alpha.changed,beta.done,gamma.failed', `合成事件定义解析完整（${events.join('、')}）`)
      const subscribed = collectSubscribedEvents(["studioOn('alpha.changed', handler)", "studio.on(\n  'beta.done',\n  handler,\n)", "s.on('studio.event', wire)", "// studioOn('gamma.failed', handler)", 'const tip = "studioOn(\'gamma.failed\', handler)"'].join('\n'))
      check(subscribed.length === 2 && subscribed.includes('alpha.changed') && subscribed.includes('beta.done'), `订阅扫描只认真实调用，注释与文案假调用及传输通道名不计（命中 ${subscribed.join('、')}）`)
      const missing = findUncovered(events, subscribed, {})
      check(missing.length === 1 && missing[0] === 'gamma.failed', `缺订阅且未登记的事件被判出（${missing.join('、')}）`)
      const registered = findUncovered(events, subscribed, { 'gamma.failed': '当前无前端表面' })
      check(registered.length === 0, '显式登记后不再判缺')
      const stale = findStaleRegistry(events, subscribed, { 'alpha.changed': '重复占位', 'ghost.event': '已下线' })
      check(stale.length === 2 && stale.includes('alpha.changed') && stale.includes('ghost.event'), `过期或重复登记被判出（${stale.join('、')}）`)
      const unknown = findUnknownEvents(events, ['alpha.changed', 'ghost.event'])
      check(unknown.length === 1 && unknown[0] === 'ghost.event', `前端多出服务端不存在的事件被判出（${unknown.join('、')}）`)

      const webMap = `
        export interface StudioEventMap {
          'alpha.changed': { runId: number; nested: { z: boolean }; note?: string }
          'beta.done': { runId: number }
          'gamma.failed': { runId: number }
        }
      `
      const serverFields = collectServerEventFields(synthetic)
      const webFields = collectWebEventFields(webMap)
      check(serverFields['alpha.changed']?.join(',') === 'nested,note,runId' && webFields['alpha.changed']?.join(',') === 'nested,note,runId', '双端字段解析取顶层、剥离可选标记并忽略嵌套内部差异')
      check(findFieldMismatches(serverFields, webFields).length === 0, '字段名一致时无报出')
      const drift = `
        export interface StudioEventMap {
          'alpha.changed': { runId: number; nested: { z: boolean }; note?: string }
          'beta.done': { runId: number }
          'gamma.failed': { runID: number }
        }
      `
      const mismatch = findFieldMismatches(serverFields, collectWebEventFields(drift))
      check(mismatch.length === 1 && mismatch[0]!.startsWith('gamma.failed') && mismatch[0]!.includes('runId') && mismatch[0]!.includes('runID'), `字段名漂移（runId 改为 runID）被判出（${mismatch.join('；') || '无'}）`)
    },
    'lifecycle-guard': async () => {
      const runsSrc = readFileSync(join(REPO_ROOT, 'apps', 'web', 'src', 'views', 'creation', 'use-canvas-runs.ts'), 'utf8')
      const code = lexSource(runsSrc).code
      const disposeBody = extractFunctionBody(code, 'disposeRunPoll')
      const mountBody = extractFunctionBody(code, 'mountRunEvents')
      const syncBody = extractFunctionBody(code, 'syncRunPoll')
      const scheduleBody = extractFunctionBody(code, 'scheduleRunRefresh')
      const pollBody = extractFunctionBody(code, 'pollRuns')
      check(/^\{\s*disposed = true\b/.test(disposeBody), '卸载入口置于 disposed 置位（disposeRunPoll）')
      check(/^\{\s*disposed = false\b/.test(mountBody), '挂载入口复位 disposed（mountRunEvents，重复挂载不被锁死）')
      check(/^\{\s*if \(disposed\) return\b/.test(syncBody) && /^\{\s*if \(disposed\) return\b/.test(scheduleBody), '兜底轮询同步与事件去抖调度都先看 disposed 早退')
      check(/^\{\s*if \(disposed \|\| !doc\.value\) return\b/.test(pollBody) && /if \(!doc\.value \|\| disposed\) return\b/.test(pollBody), '对账请求入口与在飞响应回写前都检查 disposed（卸载后在飞返回不回写并停调度）')
    },
    delivery: async () => {
      const { resolveStudioRooms, finalizeStudioRooms } = await import('../src/services/studio-rooms')
      const indexSrc = readFileSync(join(REPO_ROOT, 'apps', 'server', 'src', 'index.ts'), 'utf8')
      const indexCode = lexSource(indexSrc).code
      check(/import\s*\{[^}]*finalizeStudioRooms[^}]*resolveStudioRooms[^}]*\}\s*from\s*'\.\/services\/studio-rooms'/.test(indexCode), 'index.ts 从 services/studio-rooms 导入房间解析函数')
      check(/const target = resolveStudioRooms\(e\)/.test(indexCode) && /const rooms = finalizeStudioRooms\(target, projectId\)/.test(indexCode), 'index.ts 桥接改为调用共用房间解析与收尾函数')

      const fakeLookupProjectId = (runId: number): number => (runId === 7 ? 42 : 1000 + runId)
      const projectIdFor = (target: { projectId: number; lookupRunId: number | null }): number => target.projectId || (target.lookupRunId !== null ? fakeLookupProjectId(target.lookupRunId) : 0)

      const runOnly = resolveStudioRooms({ type: 'run.completed', runId: 7 })
      const runOnlyRooms = runOnly ? finalizeStudioRooms(runOnly, projectIdFor(runOnly)) : []
      check(!!runOnly && runOnly.projectId === 0 && runOnly.lookupRunId === 7 && runOnlyRooms.join(',') === 'run:7,project:42' && !runOnlyRooms.includes('project:7'), `缺 projectId 的 run 事件标记回查 runId，回查后追加真实项目房间（${runOnlyRooms.join('、') || '空'}）`)

      const projectOnly = resolveStudioRooms({ type: 'workflow.completed', projectId: 5 })
      const projectOnlyTargetRooms = projectOnly ? [...projectOnly.rooms] : []
      const projectOnlyRooms = projectOnly ? finalizeStudioRooms(projectOnly, projectIdFor(projectOnly)) : []
      check(!!projectOnly && projectOnlyTargetRooms.length === 0 && projectOnly.projectId === 5 && projectOnly.lookupRunId === null && projectOnlyRooms.join(',') === 'project:5', '仅带 projectId 的事件不回查 runId，解析出 project 房间')

      const withBoth = resolveStudioRooms({ type: 'run.failed', runId: 12, projectId: 34 })
      const withBothRooms = withBoth ? finalizeStudioRooms(withBoth, projectIdFor(withBoth)) : []
      check(!!withBoth && withBoth.projectId === 34 && withBoth.lookupRunId === null && withBothRooms.join(',') === 'run:12,project:34', `自带 projectId 的 run 事件不回查 runId（${withBothRooms.join('、') || '空'}）`)

      const canvas = resolveStudioRooms({ type: 'canvas.changed', canvasId: 9, projectId: 4 })
      const canvasRooms = canvas ? finalizeStudioRooms(canvas, projectIdFor(canvas)) : []
      check(!!canvas && canvas.lookupRunId === null && canvasRooms.join(',') === 'canvas:9,project:4', `画布事件解析出 canvas 与 project 房间（${canvasRooms.join('、') || '空'}）`)

      check(resolveStudioRooms({ type: 'unknown.event' }) === null && resolveStudioRooms({ type: 'task.updated', runId: null }) === null, '无 runId / projectId / canvasId 的事件被判为不可投递（返回 null）')

      const canvasMissing = resolveStudioRooms({ type: 'canvas.changed' })
      const canvasMissingProject = resolveStudioRooms({ type: 'canvas.changed', projectId: 4 })
      const canvasMissingTargetRooms = canvasMissingProject ? [...canvasMissingProject.rooms] : []
      const canvasMissingProjectRooms = canvasMissingProject ? finalizeStudioRooms(canvasMissingProject, projectIdFor(canvasMissingProject)) : []
      const canvasZero = resolveStudioRooms({ type: 'canvas.changed', canvasId: 0, projectId: 4 })
      const canvasZeroRooms = canvasZero ? finalizeStudioRooms(canvasZero, projectIdFor(canvasZero)) : []
      const canvasFractional = resolveStudioRooms({ type: 'canvas.changed', canvasId: 1.5, projectId: 4 })
      const canvasFractionalRooms = canvasFractional ? finalizeStudioRooms(canvasFractional, projectIdFor(canvasFractional)) : []
      check(canvasMissing === null && !!canvasMissingProject && canvasMissingTargetRooms.length === 0 && canvasMissingProjectRooms.join(',') === 'project:4' && canvasZeroRooms.join(',') === 'project:4' && canvasFractionalRooms.join(',') === 'project:4' && ![...canvasMissingProjectRooms, ...canvasZeroRooms, ...canvasFractionalRooms].some((room) => room.startsWith('canvas:')), 'canvas.changed 缺 canvasId 或非正整数时不产出越界 canvas 房间（无其它标识则整条丢弃）')

      const eventsSrc = readFileSync(join(REPO_ROOT, 'apps', 'server', 'src', 'services', 'events.ts'), 'utf8')
      const serverFields = collectServerEventFields(eventsSrc)
      const undeliverable: string[] = []
      const busOnlyRoomless: string[] = []
      const badRoom: string[] = []
      const lookupRoomsMissing: string[] = []
      let lookupCount = 0
      for (const event of Object.keys(serverFields)) {
        const sample = sampleServerEvent(event, serverFields[event]!)
        const target = resolveStudioRooms(sample as unknown as { type: string; runId?: number | null; projectId?: number; canvasId?: number })
        if (!target) {
          if (Object.prototype.hasOwnProperty.call(BUS_ONLY_EVENTS, event)) busOnlyRoomless.push(event)
          else undeliverable.push(event)
          continue
        }
        const rooms = finalizeStudioRooms(target, projectIdFor(target))
        if (!rooms.length) undeliverable.push(event)
        if (target.lookupRunId !== null) {
          lookupCount += 1
          if (!rooms.includes('project:42') || rooms.includes('project:7')) lookupRoomsMissing.push(`${event}:${rooms.join(',')}`)
        }
        for (const room of rooms) if (!/^(run|project|canvas):\d+$/.test(room)) badRoom.push(`${event}:${room}`)
      }
      check(Object.keys(serverFields).length >= 16 && undeliverable.length === 0, `每个需 socket 投递的服务端事件变体都能解析出至少一个投递房间（不可投递 ${undeliverable.length}：${undeliverable.join('、') || '无'}）`)
      check(busOnlyRoomless.length === Object.keys(BUS_ONLY_EVENTS).length, `总线内投递登记的每条分支确实解析不出投递房间（登记 ${Object.keys(BUS_ONLY_EVENTS).length} / 实际无房间 ${busOnlyRoomless.length}）`)
      check(badRoom.length === 0, `解析出的房间都命中前端可加入的白名单形态（越界 ${badRoom.length}：${badRoom.join('、') || '无'}）`)
      check(lookupCount > 0 && lookupRoomsMissing.length === 0, `需回查 projectId 的事件实际追加回查所得 project:42 而非把 runId 当 projectId（回查 ${lookupCount} 枚 / 异常 ${lookupRoomsMissing.length}：${lookupRoomsMissing.join('、') || '无'}）`)
    },
  }

  await runSections({
    log,
    title: 'REALTIME-EVENTS',
    checker,
    sections: ['coverage', 'self-check', 'lifecycle-guard', 'delivery'],
    runners,
  })
}

void main()
