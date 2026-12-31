/**
 * 预算态暴露门禁（静态，无数据库、无供应商请求）：
 * 每个调用 checkBudget 的服务端入口，都必须在响应面暴露只读 budgetGuard，
 * 并在对应的前端确认面消费共享预算提示；新增调用点若不同步登记覆盖，本探针判红。
 *
 * 另钉住三条同源约束：
 * - 未配置预算的提示文案只有一份真源，各入口只消费共享组件；
 * - 上限范围只在预算服务内枚举，其它文件不得另起一套判定路径；
 * - 付费出网点必须在出网那一步之前复用预算服务里的单一断言出口，无闸残余按扫描面机械归零。
 *
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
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

/**
 * 取单个函数的代码体：从声明处起，到下一个函数声明前止。
 * 直接从声明处切到文件末尾会把后面函数里的同名字样算进来，判定就失去判别力。
 */
function fnBody(code: string, header: string): string {
  const start = code.indexOf(header)
  if (start < 0) return ''
  const rest = code.slice(start + header.length)
  const next = rest.search(/\n(?:export )?(?:async )?function /)
  return next < 0 ? rest : rest.slice(0, next)
}

interface CallsiteFile {
  file: string
  calls: number
}

/** 一处出网接线：闸原文 + 该闸之后必须出现的出网调用原文 */
interface EgressGate {
  anchor: string
  after: string
  /** 同文件同名接线多处时，本条钉第几处（1 起，缺省 1） */
  occurrence?: number
}

interface GatedPoint {
  file: string
  entry: string
  /** project：带真实项目归属（项目档 + 全局档）；global：平台级出网点（只判全局档） */
  scope: 'project' | 'global'
  gates: EgressGate[]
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
    entry: '创作会话（预检 / 会话列表）',
    files: [
      { file: 'services/creation-chat/preflight.ts', calls: 1 },
      { file: 'services/creation-chat/store.ts', calls: 1 },
    ],
    server: [
      { file: 'services/creation-chat/store.ts', anchor: CREATION_GUARD },
      {
        file: 'services/creation-workspace/read.ts',
        anchor: CREATION_GUARD,
      },
    ],
    // 旧版决策卡与返修面板随页面退场；工作台的批准卡（批准并重做＝付费）接管确认面
    web: [
      {
        file: 'views/workspace/TimelineTurn.vue',
        anchor: ':guard="props.budgetGuard"',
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
  // 预算服务自身那次调用就是「判定出口」的体内调用，不参与入口覆盖登记，单独计数单独钉
  let exitCalls = 0
  for (const abs of serverFiles) {
    const file = rel(SERVER_SRC, abs)
    const lines = serverCode(abs).split(/\r?\n/)
    let calls = 0
    for (const line of lines) {
      if (/^export\s+(async\s+)?function\s+checkBudget\s*\(/.test(line.trim())) continue
      const m = line.match(/\bcheckBudget\s*\(/g)
      if (m) calls += m.length
    }
    if (file === 'services/budget.ts') {
      exitCalls = calls
      continue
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
    { file: 'services/creation-chat/agent-tool-channel.ts', anchor: 'fetch(', note: '自主循环与规划轮共用的工具调用通道（调用前由各入口过预算闸）' },
    { file: 'services/tts.ts', anchor: 'synthVolcengineSpeech(', note: '语音合成' },
    { file: 'services/tts-clone.ts', anchor: 'fetch(', note: '声线克隆注册与试合成' },
    { file: 'services/asr.ts', anchor: 'fetch(', note: '音频转写' },
    { file: 'services/music-gen.ts', anchor: 'adapter.generate(', note: '配乐生成请求发出' },
    { file: 'adapters/provider.ts', anchor: 'provider.buildImageRequest(', note: '图像请求构造出口' },
  ]
  // 出网但不产生供应商计费的通道（下载已生成产物、抓取用户素材、目录与连通性）；
  // verdict 声明该通道「不设闸」是人工裁定而非遗漏——豁免名单必须可审计，不能成为后门。
  const FREE_EGRESS = [
    { file: 'services/net.ts', anchor: 'fetch(', verdict: '下载已计费产物，不产生新付费承诺——耗尽态放行是有意裁定' },
    { file: 'services/fetch-source.ts', anchor: 'fetch(', verdict: '抓取调用方指定地址，不经供应商计费——耗尽态放行是有意裁定' },
    { file: 'services/updater.ts', anchor: 'fetch(', verdict: '拉 GitHub 公开发布清单与更新包附件，不产生任何供应商调用——耗尽态放行是有意裁定' },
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
    // 工具执行层的联网检索自身不过闸：两条派发入口都在每次工具调用之前过断言出口
    // （自主循环逐条工具调用前、工作区轮次派发前），摘掉任一处闸即判红。
    { file: 'services/creation-chat/agent-tools-exec.ts', upstream: 'services/creation-chat/agent-loop.ts' },
    { file: 'services/creation-chat/agent-tools-exec.ts', upstream: 'services/creation-workspace/runner.ts' },
  ]
  // 动作体曾含付费原语、但对应符号已不注册进任何槽位（派发入口取不到实现，付费代码不可达）的遗留体。
  // 批准链退场时这些动作体已随链一起删除，清单归零；此处保留登记机制与下面的回潮针，
  // 新增「有付费体但无派发通道」的文件必须先登记，否则直接 fetch 出网登记与回潮针双双判红。
  const NO_DISPATCH_CHANNEL: Array<{ file: string; symbol: string; verdict: string }> = []
  // 付费调用前已接断言出口的出网点（逐字锚点 + 出网调用顺序证明）。
  // 口径：闸与付费调用同文件，且写在真正出网那一步之前（不是路由顶部）；
  // scope=project 表示接线带真实项目 id（项目档 + 全局档同判），scope=global 表示平台级出网点
  // （无项目归属，判定收窄为只判全局档——不是放行，见出口体内的兜底档位钉）。
  const GATED_AT_EGRESS: GatedPoint[] = [
    {
      file: 'services/entity-polish.ts',
      entry: 'routes/characters.ts',
      scope: 'project',
      gates: [{ anchor: 'await assertBudgetAllows({ projectId: row.projectId })', after: 'await chatCompleteDetailed(' }],
    },
    {
      file: 'services/entity-refgen.ts',
      entry: 'routes/characters.ts',
      scope: 'project',
      gates: [
        // 入队前：拒绝同步回发起方，且不留注定失败的队列垃圾
        { anchor: 'await assertBudgetAllows({ projectId })', after: 'await readImageConfig(projectId)' },
        // 执行前：兜住「入队后预算才被别处花光」的排队窗口
        { anchor: 'await assertBudgetAllows({ projectId: task.projectId })', after: 'await buildImageRequest({' },
      ],
    },
    {
      file: 'services/one-liner.ts',
      entry: 'routes/projects.ts',
      scope: 'project',
      gates: [{ anchor: 'await assertBudgetAllows({ projectId: opts.projectId })', after: 'await chatCompleteDetailed(' }],
    },
    {
      file: 'services/style-preset.ts',
      entry: 'routes/style-presets.ts',
      scope: 'project',
      gates: [{ anchor: 'await assertBudgetAllows({ projectId })', after: 'await chatCompleteDetailed(' }],
    },
    {
      file: 'services/eval-service.ts',
      entry: 'routes/eval.ts',
      scope: 'project',
      gates: [{ anchor: 'await assertBudgetAllows({ projectId })', after: 'await chatCompleteDetailed([' }],
    },
    {
      file: 'services/creation/advice.ts',
      entry: 'routes/creation.ts',
      scope: 'project',
      gates: [{ anchor: 'await assertBudgetAllows({ projectId: doc.canvas.projectId })', after: 'await chatCompleteDetailed(' }],
    },
    {
      file: 'services/creation/ops.ts',
      entry: 'routes/creation.ts',
      scope: 'project',
      gates: [{ anchor: 'await assertBudgetAllows({ projectId: canvas.projectId })', after: 'await chatCompleteDetailed(' }],
    },
    {
      file: 'services/memory-summary.ts',
      entry: 'services/memory-autosummary.ts',
      scope: 'project',
      gates: [{ anchor: 'await assertBudgetAllows({ projectId: p.projectId })', after: 'await chatCompleteDetailed(' }],
    },
    {
      file: 'routes/api-configs.ts',
      entry: 'routes/api-configs.ts',
      scope: 'global',
      gates: [
        { anchor: 'await assertBudgetAllows()', after: 'await synthSpeech(', occurrence: 1 },
        { anchor: 'await assertBudgetAllows()', after: 'await testConnection({', occurrence: 2 },
      ],
    },
    {
      file: 'services/creation-chat/agent-loop.ts',
      entry: 'routes/creation-chat.ts',
      scope: 'project',
      gates: [{ anchor: 'await assertBudgetAllows({ projectId })', after: 'await chatWithTools(' }],
    },
    {
      file: 'routes/voice-clones.ts',
      entry: 'routes/voice-clones.ts',
      scope: 'global',
      // 克隆注册入口被全域退场挡在出网之前（不产生计费），故本文件只有试听一处接线
      gates: [{ anchor: 'await assertBudgetAllows()', after: 'synthWithClone(row,' }],
    },
  ]
  // 现测无任何调用前预算闸的付费调用（递减基线：全部补闸后应为空集；新增漏闸点即判红）
  const UNGATED: { file: string; entry: string }[] = []
  // 同文件内先过闸再出网（闸与付费调用同处一个函数体所在文件）
  const SELF_GATED = ['services/rework/parse.ts']
  /** needle 的第 n 次出现位置（1 起）；不足 n 次返回 -1 */
  function nthIndexOf(hay: string, needle: string, n: number): number {
    let at = -1
    for (let i = 0; i < n; i += 1) {
      at = hay.indexOf(needle, at + 1)
      if (at < 0) return -1
    }
    return at
  }
  /** needle 在 hay 中出现的次数 */
  function countOf(hay: string, needle: string): number {
    return hay.split(needle).length - 1
  }
  /** 闸形判定式（纯源码文本 → 是否有调用前闸）：上游覆盖针与无闸残余共用，两处各写一套就会互相误读 */
  const gateCodeHas = (code: string): boolean =>
    // 依赖注入形态的闸以「把判定函数接进运行时」的接线出现，不带调用括号
    /\bcheckBudget\s*\(|\bactive\.budget\s*\(|\bassertBudgetAllows\s*\(|\bbudget:\s*checkBudget\b/.test(code)

  // 依赖注入形态：真实补全函数在运行时装配点接线，判定闸与模型调用同文件且必须写在调用之前
  const GATED_VIA_DI = [
    { file: 'services/continuity/extract.ts', wire: 'services/continuity/runtime.ts' },
    { file: 'services/continuity/invocation.ts', wire: 'services/continuity/runtime.ts' },
  ]
  // 出网点判定式：补全/合成/转写/请求构造/适配器发起，以及注入形态的 active.chat 与接线点 chat: chatComplete。
  // 只取适配器 getter（getVideoAdapter 等）会误伤纯能力元数据读取（editing / referenceImages / firstFrame），故不列。
  const PRIMITIVE_CALL = /\bchatComplete(Detailed|WithSearch)?\s*\(|\bchatWithTools\s*\(|\bsynth[A-Z]\w*\s*\(|\badapter\.(generate|edit|query)\s*\(|\brequestTimestampedTranscription\s*\(|\bbuild(Video|Image)Request\s*\(|\bchat:\s*chatComplete|\bactive\.chat\s*\(|(?<!function\s)\btestConnection\s*\(|(?<!function\s)\bcreateVoiceClone\s*\(/
  const driverFiles = serverFiles
    .filter((abs) =>
      serverCode(abs)
        .split(/\r?\n/)
        .some((line) => PRIMITIVE_CALL.test(line)),
    )
    .map((abs) => rel(SERVER_SRC, abs))
  const registeredDrivers = new Set(
    [...PAID_WRAPPERS, ...FREE_EGRESS, ...COVERED_UPSTREAM, ...NO_DISPATCH_CHANNEL, ...GATED_AT_EGRESS, ...UNGATED, ...GATED_VIA_DI]
      .map((x) => x.file)
      .concat(SELF_GATED)
      .concat(GATED_VIA_DI.map((x) => x.wire)),
  )
  check(driverFiles.length > 0, `付费原语调用面扫描非空（实得 ${driverFiles.length} 个文件，零命中说明判定式失效）`)
  for (const file of driverFiles) check(registeredDrivers.has(file), `付费调用文件已登记：${file}`)
  for (const file of [...serverFiles].map((abs) => rel(SERVER_SRC, abs)).filter((f) => serverCode(join(SERVER_SRC, f)).includes('fetch('))) {
    check(PAID_WRAPPERS.some((x) => x.file === file) || FREE_EGRESS.some((x) => x.file === file) || GATED_AT_EGRESS.some((x) => x.file === file) || UNGATED.some((x) => x.file === file) || COVERED_UPSTREAM.some((x) => x.file === file) || NO_DISPATCH_CHANNEL.some((x) => x.file === file), `直接 fetch 出网文件已登记：${file}`)
  }
  for (const w of PAID_WRAPPERS) {
    check(readFileSync(join(SERVER_SRC, w.file), 'utf8').includes(w.anchor), `${w.file} 出网锚点仍在（${w.note}）`)
  }
  for (const f of FREE_EGRESS) {
    check(readFileSync(join(SERVER_SRC, f.file), 'utf8').includes(f.anchor), `${f.file} 免费出网锚点仍在（${f.verdict}）`)
    // 人工豁免三件套：清单声明 + 源码同文裁定注释 + 门禁对账——注释被删即判红，豁免名单不能成后门
    check(f.verdict.includes('耗尽态放行是有意裁定'), `${f.file} 豁免登记带「耗尽态放行是有意裁定」声明`)
    check(readFileSync(join(SERVER_SRC, f.file), 'utf8').includes('耗尽态放行是有意裁定'), `${f.file} 源码内仍有同文裁定注释（删注释即判红，防豁免静默漂移）`)
  }
  for (const c of COVERED_UPSTREAM) {
    check(driverFiles.includes(c.file), `登记的上游覆盖调用层确实出网：${c.file}`)
    // 上游闸形与「无闸残余」用同一条判据：直接判定 checkBudget( 与复用断言出口 assertBudgetAllows(
    // 都算调用前闸（出口体内只有一次判定），两处各写一套谓词时上游针会把出口形态误读成无闸。
    const upstreamCode = serverCode(join(SERVER_SRC, c.upstream))
    check(gateCodeHas(upstreamCode), `${c.file} 的上游 ${c.upstream} 仍带调用前预算闸`)
  }
  // 无派发通道的遗留动作体：仍含付费原语，但注册表里没有任何槽位取得到它，派发入口到不了那段付费代码
  const registrationSource = walk(SERVER_SRC, '.ts')
    .map((abs) => serverCode(abs))
    .join('\n')
  for (const legacy of NO_DISPATCH_CHANNEL) {
    check(driverFiles.includes(legacy.file), `登记的遗留动作体确实含付费原语：${legacy.file}`)
    check(!new RegExp(`\\bregister(Chain)?Action\\s*\\([^)]*\\b${legacy.symbol}\\b`).test(registrationSource), `${legacy.symbol} 未注册进任何动作槽位（付费动作体不可从派发入口取得；重新接回注册即判红）`)
    // 与免费出网豁免同一套纪律：清单声明 + 源码同文裁定注释 + 门禁对账，删注释即判红
    check(legacy.verdict.includes('不可达登记是有意裁定'), `${legacy.file} 的不可达登记带「不可达登记是有意裁定」声明`)
    check(readFileSync(join(SERVER_SRC, legacy.file), 'utf8').includes('不可达登记是有意裁定'), `${legacy.file} 源码内仍有同文裁定注释（删注释即判红，防不可达豁免静默漂移）`)
  }
  // 产品侧动作目录只剩注册落点：多出一个文件就意味着付费动作体回潮，必须先登记它走哪条派发通道
  const strayActionBodies = walk(join(SERVER_SRC, 'services', 'creation-chat', 'actions'), '.ts')
    .map((abs) => rel(SERVER_SRC, abs))
    .filter((f) => !f.endsWith('/index.ts'))
  check(strayActionBodies.length === 0, `产品侧动作目录无未登记的遗留付费体（现见 ${strayActionBodies.length ? strayActionBodies.map((f) => f.split('/').pop()).join(' ') : '零个'}）`)
  // 已退场轻松创作链的止血点：付费动作只经引擎派发入口取实现，该入口对 easy 链一律抛错拒绝；
  // 同句拒绝文案由运行级闸门路由原样透出 410，两处共用一份真源（拆成两句或改成静默返回即判红）。
  const dispatchBody = fnBody(serverCode(join(SERVER_SRC, 'pipeline', 'chain-dispatch.ts')), 'export function resolveStepAction')
  const denyAt = dispatchBody.indexOf('EASY_CHAIN_EXECUTE_DENIED_MESSAGE')
  const dispatchAt = dispatchBody.indexOf('getAction(')
  check(denyAt >= 0 && dispatchAt >= 0 && denyAt < dispatchAt, `动作派发入口把 easy 链拒绝写在取实现之前（拒绝 @${denyAt}，派发 @${dispatchAt}）`)
  check(dispatchBody.includes('throw new Error(EASY_CHAIN_EXECUTE_DENIED_MESSAGE)'), '派发入口对 easy 链是抛错拒绝，不是静默返回空实现')
  check(/\bisEasyChainRun\s*\(\s*run\s*\)/.test(dispatchBody), '派发入口的链身份判定复用 isEasyChainRun 真源（另起一套谓词即判红）')
  const engineCode = serverCode(join(SERVER_SRC, 'pipeline', 'engine.ts'))
  check(!/\bgetAction\s*\(/.test(engineCode), '引擎内不存在绕过派发入口的第二处取实现点')
  check(/\bresolveStepAction\s*\(/.test(engineCode), '引擎步骤执行仍经唯一派发入口取动作实现')
  const chainRaw = readFileSync(join(SERVER_SRC, 'pipeline', 'chain.ts'), 'utf8')
  check(countOf(chainRaw, 'EASY_CHAIN_EXECUTE_DENIED_MESSAGE =') === 1, `退场拒绝文案只有一份真源（定义处 ${countOf(chainRaw, 'EASY_CHAIN_EXECUTE_DENIED_MESSAGE =')} 处）`)
  const runsRaw = readFileSync(join(SERVER_SRC, 'routes', 'runs.ts'), 'utf8')
  check(/new HttpError\(\s*410,\s*'easy_retired',\s*EASY_CHAIN_EXECUTE_DENIED_MESSAGE\s*\)/.test(runsRaw), '运行级闸门路由原样透出同一句 410 easy_retired 拒绝（自造文案或改状态码即判红）')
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
  // ---- 6.1 断言出口本体：判定只做一次，命中必抛，无项目也只剩全局档而不是放行 ----
  const budgetCode = serverCode(join(SERVER_SRC, 'services', 'budget.ts'))
  const exitStart = budgetCode.indexOf('export async function assertBudgetAllows')
  const exitEnd = exitStart >= 0 ? budgetCode.indexOf('\n}', exitStart) : -1
  const exitBody = exitStart >= 0 && exitEnd > exitStart ? budgetCode.slice(exitStart, exitEnd) : ''
  check(exitBody.length > 0, '找到断言出口 assertBudgetAllows 函数体（定位失败时判红）')
  check(exitBody.includes('checkBudget({'), `出口体内只有一次判定调用（出口外 checkBudget 调用数 ${exitCalls - countOf(exitBody, 'checkBudget(')}）`)
  check(exitBody.includes('throw new BudgetBlockedError('), '出口命中即抛 BudgetBlockedError（改成静默 return 即判红）')
  check(exitBody.includes('GLOBAL_ONLY_PROJECT_ID'), '出口对无项目归属的接线兜到全局档常量（「拿不到项目」不被写成放行）')
  check(countOf(budgetCode, 'export async function assertBudgetAllows') === 1, '断言出口在预算服务内只定义一处')
  const exitDecls = serverFiles
    .filter((abs) => serverCode(abs).includes('function assertBudgetAllows'))
    .map((abs) => rel(SERVER_SRC, abs))
    .filter((f) => f !== 'services/budget.ts')
  check(exitDecls.length === 0, `断言出口没有在别处另起实现（越界文件：${exitDecls.join('、') || '无'}）`)
  const exitConsumers = serverFiles.filter((abs) => serverCode(abs).includes('assertBudgetAllows(')).map((abs) => rel(SERVER_SRC, abs))
  check(exitConsumers.length > 0, `出口消费面非空（实得 ${exitConsumers.length} 个文件）`)

  // ---- 6.2 补闸出网点逐条钉：真实文件 / 确实出网 / 闸在出网之前 / 接线计数与登记一致 ----
  check(GATED_AT_EGRESS.length === 11, `已接断言出口的出网点按清单钉死（登记 ${GATED_AT_EGRESS.length} 枚）`)
  let pinnedGates = 0
  for (const g of GATED_AT_EGRESS) {
    const abs = join(SERVER_SRC, g.file)
    check(existsSync(abs), `登记对应真实文件：${g.file}（入口 ${g.entry}）`)
    check(driverFiles.includes(g.file), `登记的出网点确实出网：${g.file}`)
    const code = serverCode(abs)
    check(countOf(code, 'assertBudgetAllows(') === g.gates.length, `${g.file} 接线数与登记一致（登记 ${g.gates.length}，实得 ${countOf(code, 'assertBudgetAllows(')}）`)
    // 判定单点：接线处不得再自己读预算结论，只能复用出口
    check(!/\bcheckBudget\s*\(|\bactive\.budget\s*\(/.test(code), `${g.file} 未自写判定式（判定逻辑只在预算服务的出口内）`)
    for (const gate of g.gates) {
      const at = nthIndexOf(code, gate.anchor, gate.occurrence ?? 1)
      const spend = at >= 0 ? code.indexOf(gate.after, at) : -1
      check(at >= 0 && spend > at, `${g.file} 第 ${gate.occurrence ?? 1} 处闸「${gate.anchor}」写在出网调用「${gate.after}」之前（闸 @${at}，出网 @${spend}）`)
      pinnedGates += 1
    }
    if (g.scope === 'project') {
      check(
        g.gates.every((x) => /projectId\s*[:}]/.test(x.anchor) || x.anchor.includes('{ projectId }')),
        `${g.file} 项目档接线带上 projectId（缺项目归属即退化成只判全局）`,
      )
    } else {
      check(
        g.gates.every((x) => x.anchor === 'await assertBudgetAllows()'),
        `${g.file} 平台级接线按全局档判定（不虚构项目 id）`,
      )
    }
  }
  check(pinnedGates > GATED_AT_EGRESS.length, `接线针数多于出网点数（${pinnedGates} 枚针 / ${GATED_AT_EGRESS.length} 枚点：存在执行期兜底闸）`)

  // ---- 6.3 消费形态契约：同步入口的拒绝通道与后台钩子的「不阻断」留痕 ----
  // 出口抛出的 BudgetBlockedError 必须被路由层统一映射成 409 + 稳定错误码；映射被摘掉时
  // 耗尽态会落 500，行为探针的 409 断言判红，这里再静态钉一道，防错误通道在无人调用处悄悄断。
  const helpersCode = serverCode(join(SERVER_SRC, 'routes', 'helpers.ts'))
  check(helpersCode.includes('BudgetBlockedError') && /409/.test(helpersCode), '路由统一错误出口仍把预算阻断映射为 409（摘掉映射即同步入口失去拒绝通道）')
  // 记忆摘要自动钩子是后台形态：预算命中只留一条含「不阻断」的人读日志，绝不抛回 run settle 链。
  const autosummaryCode = serverCode(join(SERVER_SRC, 'services', 'memory-autosummary.ts'))
  check(autosummaryCode.includes('不阻断'), '自动摘要钩子仍把失败收成人读留痕且不阻断主流程（后台形态契约）')

  // ---- 6.4 台账失明收口：闸必须对本站点自身的花费也敏感（可记账的补记，不可计价的显式豁免） ----
  // 无项目归属的花费统一落预算服务的台账保留槽（与判定哨兵同一常量，共享事实单点声明）：
  // 全局求和走全表所以进得来；项目档查询的正整数前提单点在 projectTier，三面都经它取配置。
  const tierBody = fnBody(budgetCode, 'function projectTier')
  check(/Number\.isInteger\(projectId\) && projectId > 0/.test(tierBody), '项目档配置查询单点带正整数前提（哨兵与脏键 "-1"/"0" 都不得误命中项目档）')
  for (const fn of ['checkBudget', 'checkAlerts', 'budgetGuard']) {
    check(fnBody(budgetCode, `export async function ${fn}`).includes('projectTier(cfg,'), `${fn} 的项目档经同一查询取用（三面各自读配置时，同一份脏键会在不同面得出不同结论）`)
  }
  const rawTierLookups = (budgetCode.match(/cfg\.projects\?\.\[String\(/g) ?? []).length
  check(rawTierLookups === 1, `裸 projects 键查询全文件只剩 projectTier 一处（实得 ${rawTierLookups} 处）`)
  const charsCode = serverCode(join(SERVER_SRC, 'routes', 'characters.ts'))
  check(charsCode.includes('projectId: row.projectId ?? GLOBAL_ONLY_PROJECT_ID'), '全局实体润色花费落台账保留槽（跳过记账即判红：闸会对本站点花费失明）')
  const cloneCode = serverCode(join(SERVER_SRC, 'routes', 'voice-clones.ts'))
  check(cloneCode.includes('await recordUsage('), '音色试听成功后按字符口径记账（摘掉记账即判红）')
  const apiconfigCode = serverCode(join(SERVER_SRC, 'routes', 'api-configs.ts'))
  check(apiconfigCode.includes('await recordUsage('), 'audio 连通测试成功后按字符口径记账（摘掉记账即判红）')
  // 豁免登记在源码注释里（词法视图会抹掉注释），必须按原文比对——删注释即判红，防豁免静默漂移
  check(readFileSync(join(SERVER_SRC, 'routes', 'api-configs.ts'), 'utf8').includes('台账豁免（有意裁定）'), 'kit 连通探测的计价不可得已显式登记为台账豁免（不是静默漏记）')

  // ---- 6.5 无闸残余：不读清单字面值，从扫描面机械推得，任何漏闸出网点即判红 ----
  const gateExempt = new Set([...PAID_WRAPPERS, ...FREE_EGRESS, ...COVERED_UPSTREAM, ...NO_DISPATCH_CHANNEL].map((x) => x.file))
  const hasGate = (file: string): boolean => gateCodeHas(serverCode(join(SERVER_SRC, file)))
  const residual = driverFiles.filter((f) => !gateExempt.has(f) && !hasGate(f) && !UNGATED.some((u) => u.file === f))
  check(UNGATED.length === 0, `无调用前闸的付费调用基线已降到实际残余（残余 ${UNGATED.length} 枚）`)
  check(residual.length === 0, `扫描面内无闸出网点残余为 0（实得 ${residual.length}：${residual.join('、') || '无'}）`)
  // 常驻针：判定域与残余一起钉。空残余只有落在非空判定域上才算通过 —— 扫描面塌成空集时
  // 「残余 = 0」会自然成立，把这套门禁变成永真式；这条针让那种塌缩直接判红。
  const gateDomain = driverFiles.filter((f) => !gateExempt.has(f))
  check(gateDomain.length > 0 && residual.length === 0, `残余为 0 且判定域非空（判定域 ${gateDomain.length} 枚：${gateDomain.join('、') || '空'}）`)
  // 判定式自证（两组负例）：谓词必须对「带闸 / 不带闸」与「出网 / 不出网」两类源码各判各的，
  // 否则上面两条针只是恒真谓词的空转，摘掉任一接线都不会判红。
  check(gateCodeHas('await assertBudgetAllows({ projectId: row.projectId })\nawait chatCompleteDetailed(msgs)') && !gateCodeHas('const res = await chatCompleteDetailed(msgs)\nreturn res.text'), `闸形判定式对带闸与裸出网两类源码各判各的（带闸样例命中=${gateCodeHas('await assertBudgetAllows({ projectId: row.projectId })')}，裸出网样例命中=${gateCodeHas('const res = await chatCompleteDetailed(msgs)')}）`)
  check(PRIMITIVE_CALL.test('await chatCompleteDetailed(messages, opts)') && !PRIMITIVE_CALL.test('export function relPathOf(scope: string, name: string): string {\n  return `${scope}/${name}`\n}'), `出网原语判定式对出网与纯路径拼接两类源码各判各的（出网样例命中=${PRIMITIVE_CALL.test('await chatCompleteDetailed(messages, opts)')}，纯函数样例命中=${PRIMITIVE_CALL.test('export function relPathOf(scope: string, name: string): string')}）`)
  for (const f of UNGATED) {
    check(driverFiles.includes(f.file), `无闸清单里的文件确实出网：${f.file}（入口 ${f.entry}）`)
    check(!hasGate(f.file), `${f.file} 自身仍无调用前闸（补闸后请把它移入补闸登记）`)
  }

  console.log(`\n合计：passed=${passed} failed=${failed}`)
  process.exit(failed ? 1 : 0)
}

main()
