/**
 * 预算态暴露门禁（静态，无数据库、无供应商请求）：
 * 每个调用 checkBudget 的服务端入口，都必须在响应面暴露只读 budgetGuard，
 * 并在对应的前端确认面消费共享预算提示；新增调用点若不同步登记覆盖，本探针判红。
 *
 * 另钉住两条同源约束：
 * - 未配置预算的提示文案只有一份真源，各入口只消费共享组件；
 * - 上限范围只在预算服务内枚举，其它文件不得另起一套判定路径。
 *
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { REPO_ROOT } from './probe-lib'
import { lexSource } from './lex-source'

const SERVER_SRC = join(REPO_ROOT, 'apps', 'server', 'src')
const WEB_SRC = join(REPO_ROOT, 'apps', 'web', 'src')

let failed = 0
let passed = 0
function check(cond: boolean, msg: string): void {
  if (cond) {
    passed += 1
    console.log(`PASS  ${msg}`)
  } else {
    failed += 1
    console.log(`FAIL  ${msg}`)
  }
}

function walk(dir: string, suffix: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full, suffix))
    else if (entry.isFile() && entry.name.endsWith(suffix)) out.push(full)
  }
  return out
}

const rel = (base: string, file: string): string => relative(base, file).replace(/\\/g, '/')

/** 服务端代码视图：注释与字符串不参与调用点匹配，行号保持原样 */
function serverCode(file: string): string {
  return lexSource(readFileSync(file, 'utf8')).code
}

interface CallsiteFile {
  file: string
  calls: number
}

interface CoverageGroup {
  /** 用户可见入口（报告用） */
  entry: string
  /** 该入口下的 checkBudget 调用文件与各自调用次数 */
  files: CallsiteFile[]
  /**
   * 校验端点：响应体本身就是预算判定结果，没有独立的「提交/启动」确认面。
   * 它仍需钉住响应锚点，证明未被改写成静默放行。
   */
  query?: boolean
  /** 响应面证据：服务端只读 budgetGuard 暴露（或校验结果响应） */
  server: Array<{ file: string; anchor: string }>
  /** 前端消费链证据：共享预算提示出现在对应确认面 */
  web?: Array<{ file: string; anchor: string }>
}

const RUNTIME_GUARD = 'budgetGuard: await budgetGuard(run.projectId)'
const PROJECT_GUARD = 'budgetGuard: await budgetGuard(id)'
const CREATION_GUARD = 'budgetGuard: await budgetGuard(session.projectId)'
const CANVAS_PREVIEW_GUARD = 'budgetGuard: await budgetGuard(canvas.projectId)'
const OVERVIEW_GUARD = 'budgetGuard: await budgetGuard(projectId)'
const RUN_NOTE = ':guard="detail?.budgetGuard"'
const SHARED_NOTE = ':guard="budgetGuard"'

const COVERAGE: CoverageGroup[] = [
  {
    entry: '启动运行 / 断点续跑',
    files: [
      { file: 'routes/runs.ts', calls: 2 },
      { file: 'services/rework/parse.ts', calls: 1 },
      { file: 'services/shot/selection.ts', calls: 1 },
    ],
    server: [
      { file: 'routes/runs.ts', anchor: RUNTIME_GUARD },
      { file: 'routes/projects.ts', anchor: PROJECT_GUARD },
    ],
    web: [
      { file: 'components/run/RunFormModal.vue', anchor: SHARED_NOTE },
      { file: 'views/run-detail/index.vue', anchor: RUN_NOTE },
    ],
  },
  {
    entry: '批次创建',
    files: [{ file: 'services/batch.ts', calls: 1 }],
    server: [{ file: 'routes/projects.ts', anchor: PROJECT_GUARD }],
    web: [{ file: 'components/project/BatchFormModal.vue', anchor: SHARED_NOTE }],
  },
  {
    entry: '创作画布节点执行',
    files: [{ file: 'services/creation/gen/preflight.ts', calls: 1 }],
    server: [
      {
        file: 'services/creation/gen/preflight.ts',
        anchor: CANVAS_PREVIEW_GUARD,
      },
    ],
    web: [
      {
        file: 'views/creation/CanvasEstimateModal.vue',
        anchor: ':guard="cv.estimateResult.budgetGuard"',
      },
    ],
  },
  {
    entry: '轻松创作会话（规划 / 执行 / 返修）',
    files: [
      { file: 'services/creation-chat/execution.ts', calls: 1 },
      { file: 'services/creation-chat/planning.ts', calls: 1 },
      { file: 'services/creation-chat/preflight.ts', calls: 1 },
      { file: 'services/creation-chat/rework.ts', calls: 2 },
      { file: 'services/creation-chat/route-execution.ts', calls: 1 },
      { file: 'services/creation-chat/store.ts', calls: 1 },
    ],
    server: [{ file: 'services/creation-chat/store.ts', anchor: CREATION_GUARD }],
    web: [
      {
        file: 'views/easy-create/AgentDecisionCard.vue',
        anchor: ':guard="props.s.state.detail?.budgetGuard"',
      },
      {
        file: 'views/easy-create/CreationRework.vue',
        anchor: ':guard="props.s.state.detail?.budgetGuard"',
      },
    ],
  },
  {
    entry: '无人值守失败自愈重投',
    // 无用户提交面：判定发生在失败收尾事务内，预算命中写成运行留痕而不是返回 budgetGuard；
    // 服务端锚点钉住留痕原因来自预算判定，前端锚点钉住运行详情参数面板原样展示该留痕。
    files: [{ file: 'services/run-autoheal.ts', calls: 1 }],
    server: [{ file: 'services/run-autoheal.ts', anchor: 'reason: budgetHit.code' }],
    web: [
      {
        file: 'views/run-detail/RunParamsPanel.vue',
        anchor: 'readAutoHealLog(props.run.input)',
      },
    ],
  },
  {
    entry: '编排链首段 / 自动级联',
    files: [{ file: 'services/workflow.ts', calls: 2 }],
    server: [{ file: 'routes/canvas.ts', anchor: OVERVIEW_GUARD }],
    web: [
      {
        file: 'components/pipeline-canvas/overview/workflows-section.vue',
        anchor: SHARED_NOTE,
      },
      {
        file: 'components/pipeline-canvas/overview/chain-builder.vue',
        anchor: SHARED_NOTE,
      },
    ],
  },
  {
    entry: '预算校验查询端点',
    query: true,
    files: [{ file: 'routes/schedules.ts', calls: 1 }],
    server: [
      {
        file: 'routes/schedules.ts',
        anchor: 'allowed: result === null, reason: result',
      },
    ],
  },
]

function main(): void {
  const serverFiles = walk(SERVER_SRC, '.ts')
  // 文案真源在 .ts，消费面在 .vue；两者都要扫，否则真源永远不在命中集合里
  const webFiles = [...walk(WEB_SRC, '.vue'), ...walk(WEB_SRC, '.ts')]

  // ---- 1. 全量调用点盘点 ----
  const callsByFile = new Map<string, number>()
  for (const abs of serverFiles) {
    const file = rel(SERVER_SRC, abs)
    const lines = serverCode(abs).split(/\r?\n/)
    let calls = 0
    for (const line of lines) {
      if (/^export\s+(async\s+)?function\s+checkBudget\s*\(/.test(line.trim())) continue
      const m = line.match(/\bcheckBudget\s*\(/g)
      if (m) calls += m.length
    }
    if (calls > 0) callsByFile.set(file, calls)
  }
  const totalCalls = [...callsByFile.values()].reduce((a, b) => a + b, 0)
  console.log(`== 服务端 checkBudget 调用点：${totalCalls} 处 / ${callsByFile.size} 个文件 ==`)
  for (const [file, n] of [...callsByFile].sort((a, b) => a[0].localeCompare(b[0]))) {
    console.log(`  ${file} × ${n}`)
  }
  check(totalCalls > 0, '扫描面非空（未找到任何调用点时判红，避免空集假绿）')

  // ---- 2. 每个调用文件都已登记，且调用次数与登记一致 ----
  const registered = new Map<string, CallsiteFile>()
  for (const group of COVERAGE) {
    for (const item of group.files) {
      const prev = registered.get(item.file)
      if (prev) check(false, `登记重复：${item.file}`)
      registered.set(item.file, item)
    }
  }
  for (const file of callsByFile.keys()) {
    check(registered.has(file), `调用文件已登记覆盖：${file}`)
  }
  for (const [file, item] of registered) {
    const actual = callsByFile.get(file) ?? 0
    check(actual === item.calls, `${file} 调用点计数与登记一致（登记 ${item.calls}，实际 ${actual}）`)
  }

  // ---- 3. 每个入口的响应面与前端消费链证据 ----
  for (const group of COVERAGE) {
    for (const ev of group.server) {
      const abs = join(SERVER_SRC, ev.file)
      const found = readFileSync(abs, 'utf8').includes(ev.anchor)
      check(found, `${group.entry}：服务端暴露命中 ${ev.file}「${ev.anchor}」`)
    }
    for (const ev of group.web ?? []) {
      const abs = join(WEB_SRC, ev.file)
      const found = readFileSync(abs, 'utf8').includes(ev.anchor)
      check(found, `${group.entry}：前端确认面命中 ${ev.file}「${ev.anchor}」`)
    }
    if (group.query) {
      check((group.web?.length ?? 0) === 0, `${group.entry}：校验端点不要求前端确认面（响应本身即判定结果）`)
    } else {
      check((group.web?.length ?? 0) > 0, `${group.entry}：登记了前端消费链证据`)
    }
  }

  // ---- 4. 文案单一真源与上限枚举单一出处 ----
  // 头部整句（含后接介词）作为唯一真源的指纹，避免短前缀与其它文案撞车
  const sentence = '未配置预算上限：本次执行不受预算熔断保护。可在'
  const holders = webFiles.filter((abs) => readFileSync(abs, 'utf8').includes(sentence))
  check(holders.length === 1 && rel(WEB_SRC, holders[0]!) === 'lib/budget-state.ts', `未配置文案只在 lib/budget-state.ts 出现（实际命中：${holders.map((f) => rel(WEB_SRC, f)).join('、') || '无'}）`)
  const sharedNote = join(WEB_SRC, 'components', 'common', 'BudgetGuardNote.vue')
  check(readFileSync(sharedNote, 'utf8').includes("from '../../lib/budget-state'"), '共享预算提示组件从单一真源导入文案')

  const scopeLiterals = ['project_monthly', 'project_total', 'global_monthly', 'global_total']
  const scopeFiles = serverFiles.filter((abs) => {
    const file = rel(SERVER_SRC, abs)
    if (file === 'services/budget.ts') return false
    const code = serverCode(abs)
    return scopeLiterals.some((s) => code.includes(s))
  })
  check(scopeFiles.length === 0, `上限范围枚举只在预算服务内（越界文件：${scopeFiles.map((f) => rel(SERVER_SRC, f)).join('、') || '无'}）`)

  // ---- 5. 下发的是服务端实际判定的预算态，未配置可辨 ----
  // 确认面能否区分「没有熔断在生效」，取决于 budgetGuard.configured 由命中范围派生、
  // 路由把它原样放进响应、前端按 false 分支给出未配置提示；任一处退化成常量都会判红。
  const budgetService = readFileSync(join(SERVER_SRC, 'services', 'budget.ts'), 'utf8')
  const guardStart = budgetService.indexOf('export async function budgetGuard')
  const guardBody = guardStart >= 0 ? budgetService.slice(guardStart, budgetService.indexOf('\n}', guardStart)) : ''
  check(guardBody.length > 0, '找到 budgetGuard 函数体（定位失败时判红）')
  check(guardBody.includes('configured: scopes.length > 0') && guardBody.includes("if (project?.monthly !== undefined) scopes.push('project_monthly')"), 'budgetGuard 的 configured 与范围清单均从实际配置逐项派生（未配置时为 false）')
  check(readFileSync(join(WEB_SRC, 'components', 'common', 'BudgetGuardNote.vue'), 'utf8').includes('v-if="!props.guard.configured"'), '确认面按 configured=false 分支渲染未配置提示（后端下发值可辨）')

  // ---- 6. 宿主付费出网点登记（调用前熔断的可核实面）----
  // 付费调用真正发生在供应商 SDK 内部，宿主拦不到那一步；能拦的是「谁出网、出网前谁过闸」。
  // 这里把两张清单常驻钉住：出网点清单（漏登记即判红）与无闸清单（递减基线：补上一处闸就必须调低数字）。
  const PAID_WRAPPERS = [
    { file: 'services/llm.ts', anchor: 'kitChatCompleteDetailed(', note: '对话补全与联网搜索的唯一宿主引入口' },
    { file: 'services/tts.ts', anchor: 'synthVolcengineSpeech(', note: '语音合成' },
    { file: 'services/tts-clone.ts', anchor: 'fetch(', note: '声线克隆注册与试合成' },
    { file: 'services/asr.ts', anchor: 'fetch(', note: '音频转写' },
    { file: 'services/music-gen.ts', anchor: 'adapter.generate(', note: '配乐生成请求发出' },
    { file: 'adapters/provider.ts', anchor: 'provider.buildImageRequest(', note: '图像请求构造出口' },
  ]
  // 出网但不产生供应商计费的通道（下载已生成产物、抓取用户素材、目录与连通性）
  const FREE_EGRESS = [
    { file: 'services/net.ts', anchor: 'fetch(', note: '下载生成完成的产物' },
    { file: 'services/fetch-source.ts', anchor: 'fetch(', note: '抓取调用方指定的素材地址' },
  ]
  // 自身不调 checkBudget，但只在已过闸入口的下游执行（upstream 必须真的含调用前闸）
  const COVERED_UPSTREAM = [
    { file: 'pipeline/actions/adapt-audit.ts', upstream: 'routes/runs.ts' },
    { file: 'pipeline/actions/ai-image.ts', upstream: 'routes/runs.ts' },
    { file: 'pipeline/actions/ai-text.ts', upstream: 'routes/runs.ts' },
    { file: 'pipeline/actions/ai-video.ts', upstream: 'routes/runs.ts' },
    { file: 'pipeline/actions/compliance-check.ts', upstream: 'routes/runs.ts' },
    { file: 'pipeline/actions/image-analyze.ts', upstream: 'routes/runs.ts' },
    { file: 'pipeline/actions/research.ts', upstream: 'routes/runs.ts' },
    { file: 'pipeline/actions/subtitle.ts', upstream: 'routes/runs.ts' },
    { file: 'pipeline/actions/tts.ts', upstream: 'routes/runs.ts' },
    { file: 'pipeline/actions/video-analyze.ts', upstream: 'routes/runs.ts' },
    { file: 'services/creation/gen/execute.ts', upstream: 'services/creation/gen/preflight.ts' },
    { file: 'services/creation/gen/video.ts', upstream: 'services/creation/gen/preflight.ts' },
    { file: 'services/creation-chat/actions/dialogue-subtitle.ts', upstream: 'services/creation-chat/execution.ts' },
    { file: 'services/creation-chat/actions/strict-tts.ts', upstream: 'services/creation-chat/execution.ts' },
  ]
  // 现测无任何调用前预算闸的付费调用（每条都是待补闸清单，而不是放行理由）
  const UNGATED = [
    { file: 'services/entity-polish.ts', entry: 'routes/characters.ts' },
    { file: 'services/entity-refgen.ts', entry: 'routes/characters.ts' },
    { file: 'services/one-liner.ts', entry: 'routes/projects.ts' },
    { file: 'services/style-preset.ts', entry: 'routes/style-presets.ts' },
    { file: 'services/eval-service.ts', entry: 'routes/eval.ts' },
    { file: 'services/creation/advice.ts', entry: 'routes/creation.ts' },
    { file: 'services/creation/ops.ts', entry: 'routes/creation.ts' },
    { file: 'services/memory-summary.ts', entry: 'services/memory-autosummary.ts' },
    { file: 'routes/api-configs.ts', entry: 'routes/api-configs.ts' },
    { file: 'routes/voice-clones.ts', entry: 'routes/voice-clones.ts' },
  ]
  // 同文件内先过闸再出网（闸与付费调用同处一个函数体所在文件）
  const SELF_GATED = ['services/creation-chat/planning.ts', 'services/creation-chat/rework.ts', 'services/rework/parse.ts']
  // 依赖注入形态：真实补全函数在运行时装配点接线，判定闸与模型调用同文件且必须写在调用之前
  const GATED_VIA_DI = [
    { file: 'services/continuity/extract.ts', wire: 'services/continuity/runtime.ts' },
    { file: 'services/continuity/invocation.ts', wire: 'services/continuity/runtime.ts' },
  ]
  // 出网点判定式：补全/合成/转写/请求构造/适配器发起，以及注入形态的 active.chat 与接线点 chat: chatComplete。
  // 只取适配器 getter（getVideoAdapter 等）会误伤纯能力元数据读取（editing / referenceImages / firstFrame），故不列。
  const PRIMITIVE_CALL = /\bchatComplete(Detailed|WithSearch)?\s*\(|\bsynth[A-Z]\w*\s*\(|\badapter\.(generate|edit|query)\s*\(|\brequestTimestampedTranscription\s*\(|\bbuild(Video|Image)Request\s*\(|\bchat:\s*chatComplete|\bactive\.chat\s*\(/
  const driverFiles = serverFiles
    .filter((abs) =>
      serverCode(abs)
        .split(/\r?\n/)
        .some((line) => PRIMITIVE_CALL.test(line)),
    )
    .map((abs) => rel(SERVER_SRC, abs))
  const registeredDrivers = new Set(
    [...PAID_WRAPPERS, ...FREE_EGRESS, ...COVERED_UPSTREAM, ...UNGATED, ...GATED_VIA_DI]
      .map((x) => x.file)
      .concat(SELF_GATED)
      .concat(GATED_VIA_DI.map((x) => x.wire)),
  )
  check(driverFiles.length > 0, `付费原语调用面扫描非空（实得 ${driverFiles.length} 个文件，零命中说明判定式失效）`)
  for (const file of driverFiles) check(registeredDrivers.has(file), `付费调用文件已登记：${file}`)
  for (const file of [...serverFiles].map((abs) => rel(SERVER_SRC, abs)).filter((f) => serverCode(join(SERVER_SRC, f)).includes('fetch('))) {
    check(PAID_WRAPPERS.some((x) => x.file === file) || FREE_EGRESS.some((x) => x.file === file) || UNGATED.some((x) => x.file === file) || COVERED_UPSTREAM.some((x) => x.file === file), `直接 fetch 出网文件已登记：${file}`)
  }
  for (const w of PAID_WRAPPERS) {
    check(readFileSync(join(SERVER_SRC, w.file), 'utf8').includes(w.anchor), `${w.file} 出网锚点仍在（${w.note}）`)
  }
  for (const f of FREE_EGRESS) {
    check(readFileSync(join(SERVER_SRC, f.file), 'utf8').includes(f.anchor), `${f.file} 免费出网锚点仍在（${f.note}）`)
  }
  for (const c of COVERED_UPSTREAM) {
    check(driverFiles.includes(c.file), `登记的上游覆盖调用层确实出网：${c.file}`)
    check(/\bcheckBudget\s*\(/.test(serverCode(join(SERVER_SRC, c.upstream))), `${c.file} 的上游 ${c.upstream} 仍带调用前预算闸`)
  }
  for (const f of SELF_GATED) {
    check(driverFiles.includes(f), `登记的同文件自闸调用层确实出网：${f}`)
    check(/\bcheckBudget\s*\(/.test(serverCode(join(SERVER_SRC, f))), `${f} 同文件内带调用前预算闸（摘掉闸即判红）`)
  }
  for (const d of GATED_VIA_DI) {
    check(driverFiles.includes(d.file), `依赖注入登记里的调用层确实出网：${d.file}`)
    const caller = serverCode(join(SERVER_SRC, d.file))
    const fuse = caller.indexOf('active.budget(')
    const spend = caller.indexOf('active.chat(')
    check(fuse >= 0 && spend >= 0 && fuse < spend, `${d.file} 的调用前闸写在模型调用之前（闸 @${fuse}，出网 @${spend}）`)
    check(readFileSync(join(SERVER_SRC, d.wire), 'utf8').includes('budget: checkBudget'), `${d.wire} 仍把预算判定接进运行时（摘掉接线即判红）`)
  }
  check(UNGATED.length === 10, `无调用前闸的付费调用按递减基线钉死（基线 10，实得 ${UNGATED.length}；补上闸后同步调低本行基线）`)
  for (const u of UNGATED) {
    check(driverFiles.includes(u.file), `无闸清单里的文件确实出网：${u.file}（入口 ${u.entry}）`)
    check(!/\bcheckBudget\s*\(|\bactive\.budget\s*\(/.test(serverCode(join(SERVER_SRC, u.file))), `${u.file} 自身仍无调用前闸（补闸后请把它移入覆盖登记）`)
  }

  console.log(`\n合计：passed=${passed} failed=${failed}`)
  process.exit(failed ? 1 : 0)
}

main()
