/**
 * 自主循环前端入口的回归判据（由 probe-web-logic 的「自主循环」分节调用，本身不是探针）。
 *
 * 要拦的改坏：入口按钮被拆掉或按错门控键藏起来、提交路径写错或重复点击各建一条付费 run、
 * 空步数被前端硬编码成默认值导致服务端默认上限改动失效、领域错误码直漏给用户、
 * 无 YAML 模板的运行种类显示名在各页各写一份而出现多口径。
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { REPO_ROOT, type Checker } from './probe-lib'
import type { WebModuleLoader } from './web-dict-audit'
import { lexSource } from './lex-source'

interface AgentLoopBody {
  projectId: number
  goal: string
  maxSteps?: number
}

interface ChatApiModule {
  AGENT_LOOPS_PATH: string
  creationChatApi: {
    startAgentLoop: (body: AgentLoopBody) => Promise<unknown>
  }
}

interface LabelModule {
  RUN_KIND_LABELS: Readonly<Record<string, string>>
  templateDisplayName: (key: string, metas: ReadonlyArray<{ key: string; name: string }>) => string
}

interface LoopApiModule {
  AGENT_LOOP_STEP_MIN: number
  AGENT_LOOP_STEP_MAX: number
  AGENT_LOOP_ERROR_MESSAGES: Readonly<Record<string, string>>
  parseMaxSteps: (raw: string) => { value?: number; error: string }
  agentLoopErrorMessage: (error: unknown) => string
  useAgentLoop: (opts: { projectId: number }) => {
    goal: { value: string }
    maxStepsInput: { value: string }
    err: { value: string }
    submitting: { value: boolean }
    budget: { value: unknown }
    budgetLoading: { value: boolean }
    budgetErr: { value: string }
    budgetLoaded: { value: boolean }
    maxStepsError: { value: string }
    canSubmit: { value: boolean }
    budgetText: { value: string }
    budgetTone: { value: string }
    loadBudget: () => Promise<void>
    submit: () => Promise<number | null>
  }
}

class ProbeApiError extends Error {
  code: string
  status: number
  extra: Record<string, unknown>
  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
    this.extra = {}
  }
}

const webRequire = createRequire(join(REPO_ROOT, 'apps/web/package.json'))
const vueStub = webRequire('vue') as Record<string, unknown>

const readWeb = (rel: string): string => readFileSync(join(REPO_ROOT, 'apps', 'web', 'src', rel), 'utf8')
const readServer = (rel: string): string => readFileSync(join(REPO_ROOT, 'apps', 'server', 'src', rel), 'utf8')

export function makeAgentLoopSection(check: Checker['check'], load: WebModuleLoader): () => Promise<void> {
  return async () => {
    const fmt = load<{ fmtCost: (n: number | null | undefined) => string }>('lib/format.ts')

    /* ---------------- 接口方法：路径 / 方法 / 请求体 / 超时 / 201 消费 ---------------- */
    const coreCalls: Array<{
      path: string
      body: unknown
      timeoutMs: number | undefined
    }> = []
    const expectedResult = {
      run: { id: 777, templateKey: 'agent-loop' },
      summary: { termination: 'delivered', delivery: { asset_ids: [1] } },
    }
    const apiMod = load<ChatApiModule>('lib/api/creation-chat.ts', {
      stubs: {
        './core': {
          LONG_TIMEOUT_MS: 900000,
          ApiError: ProbeApiError,
          api: {
            post: (path: string, body: unknown, timeoutMs?: number): Promise<unknown> => {
              coreCalls.push({ path, body, timeoutMs })
              return Promise.resolve(expectedResult)
            },
          },
        },
      },
    })
    const routeCode = lexSource(readServer(join('routes', 'creation-chat.ts'))).code
    const appCode = lexSource(readServer('app.ts')).code
    const routePath = /creationChatRoutes\.post\('([^']+)'/.exec(routeCode)?.[1]
    const mounted = /api\.route\('\/', creationChatRoutes\)/.test(appCode) && /app\.route\('\/api\/v1', api\)/.test(appCode)
    const expectedPath = `/api/v1${routePath ?? ''}`
    check(routePath === '/agent-loops' && mounted && apiMod.AGENT_LOOPS_PATH === expectedPath, `前端自主循环路径与服务端实际挂载一致（web=${apiMod.AGENT_LOOPS_PATH} / server=${expectedPath}）`)

    const requestBody: AgentLoopBody = { projectId: 7, goal: '做一条新片' }
    const startResult = await apiMod.creationChatApi.startAgentLoop(requestBody)
    const firstCall = coreCalls[0]
    check(coreCalls.length === 1 && firstCall?.path === '/api/v1/agent-loops' && firstCall?.timeoutMs === 900000, `startAgentLoop 走 POST ${firstCall?.path ?? '未发出'} 且使用长超时（实际 ${firstCall?.timeoutMs ?? '无'}ms，同步循环可超过默认 2 分钟）`)
    check(JSON.stringify(firstCall?.body) === JSON.stringify(requestBody), 'startAgentLoop 原样转发请求体（不改写 projectId/goal/maxSteps）')
    check(startResult === expectedResult, 'startAgentLoop 原样返回 201 响应体供上层读取 run.id 与 summary')
    const chatApiCode = lexSource(readWeb('lib/api/creation-chat.ts')).code
    check(!chatApiCode.includes('X-Caller-Id') && !chatApiCode.includes('CALLER_HEADER'), '新增 API 方法不手写归属头（沿用 core 统一注入的调用方标识）')

    /* ---------------- 显示名单点：各页委托同一 helper，不各写一份 ---------------- */
    const labels = load<LabelModule>('lib/run-kind-labels.ts')
    check(labels.templateDisplayName('agent-loop', []) === '自主循环', 'agent-loop 无模板元数据时显示为「自主循环」而不是裸英文 key')
    check(labels.templateDisplayName('agent-loop', [{ key: 'agent-loop', name: '元数据模板名' }]) === '元数据模板名', '模板元数据有同名条目时仍以元数据名称为先（优先级链不变）')
    check(labels.templateDisplayName('unknown-key', []) === 'unknown-key', '既无元数据也无内置映射的 key 回退原 key')
    const labelConsumers: Array<[string, string]> = [
      ['views/project-detail/use-project-detail.ts', 'tplMetas.value'],
      ['views/run-detail/use-run-extras.ts', 'tplMetas.value'],
      ['views/projects/index.vue', 'templates.value'],
      ['views/batch-detail/index.vue', 'tplMetas.value'],
      ['views/stats/ScheduleCalendar.vue', 'templates.value'],
    ]
    for (const [rel, metaExpr] of labelConsumers) {
      const code = lexSource(readWeb(rel)).code
      const delegated = code.includes("from '../../lib/run-kind-labels'") && new RegExp(`function tplName\\(key: string\\)[^{]*\\{\\s*return templateDisplayName\\(key,\\s*${metaExpr.replace('.', '\\.')}\\)`).test(code)
      check(delegated && !code.includes("'agent-loop'") && !code.includes('自主循环'), `${rel} 的运行显示名委托单点 helper，不另写内联映射`)
    }

    /* ---------------- 独立组合逻辑：参数校验与错误码映射 ---------------- */
    const pushed: string[] = []
    let routerPushImpl: (target: string) => Promise<void> = async (target) => {
      pushed.push(target)
    }
    const startCalls: AgentLoopBody[] = []
    let startImpl: (body: AgentLoopBody) => Promise<unknown> = async () => ({
      run: { id: 777 },
      summary: {},
    })
    let budgetCalls = 0
    let budgetImpl: () => Promise<unknown> = async () => ({
      config: {},
      projects: [],
      global: { monthly: null },
    })
    const apiStub = {
      ApiError: ProbeApiError,
      creationChatApi: {
        startAgentLoop: (body: AgentLoopBody): Promise<unknown> => {
          startCalls.push(JSON.parse(JSON.stringify(body)) as AgentLoopBody)
          return startImpl(body)
        },
      },
      budgetApi: {
        overview: (): Promise<unknown> => {
          budgetCalls += 1
          return budgetImpl()
        },
      },
    }
    const routerStub = {
      useRouter: () => ({
        push: (target: string): Promise<void> => routerPushImpl(target),
      }),
    }
    const loopMod = load<LoopApiModule>('views/project-detail/use-agent-loop.ts', {
      stubs: {
        vue: vueStub,
        'vue-router': routerStub,
        '../../lib/api': apiStub,
        '../../lib/format': { fmtCost: fmt.fmtCost },
      },
    })

    const reset = (projectId = 42) => {
      pushed.length = 0
      startCalls.length = 0
      budgetCalls = 0
      startImpl = async () => ({ run: { id: 777 }, summary: {} })
      budgetImpl = async () => ({
        config: {},
        projects: [],
        global: { monthly: null },
      })
      routerPushImpl = async (target) => {
        pushed.push(target)
      }
      return loopMod.useAgentLoop({ projectId })
    }

    const blank = loopMod.parseMaxSteps('')
    check(blank.value === undefined && blank.error === '', '步数留空解析为 undefined 且无报错（默认上限留给服务端）')
    check(loopMod.parseMaxSteps('   ').value === undefined && loopMod.parseMaxSteps('   ').error === '', '纯空白步数同样视为留空')
    check(loopMod.parseMaxSteps('1').value === 1 && loopMod.parseMaxSteps('20').value === 20 && loopMod.parseMaxSteps('50').value === 50, '区间内整数步数解析为数值')
    for (const bad of ['0', '51', '-1', '1.5', 'abc', '1e2']) {
      const parsed = loopMod.parseMaxSteps(bad)
      check(parsed.value === undefined && parsed.error.includes('1–50'), `非法步数「${bad}」被前端校验拒绝并给出中文提示`)
    }
    const routeBounds = /req\.maxSteps\s*<\s*(\d+)\s*\|\|\s*req\.maxSteps\s*>\s*(\d+)/.exec(routeCode)
    check(!!routeBounds && loopMod.AGENT_LOOP_STEP_MIN === Number(routeBounds[1]) && loopMod.AGENT_LOOP_STEP_MAX === Number(routeBounds[2]), `前端步数上下限与服务端路由校验同值（${loopMod.AGENT_LOOP_STEP_MIN}..${loopMod.AGENT_LOOP_STEP_MAX}）`)

    const errorCases: Array<[string, number, string]> = [
      ['bad_project', 404, '项目不存在或参数无效，请刷新页面后重试'],
      ['bad_goal', 400, '目标描述不能为空'],
      ['bad_max_steps', 400, '步数上限需为 1–50 的整数'],
      ['too_large', 422, '目标描述过长，请精简后再试'],
      ['timeout', 0, '请求超时：服务端可能仍在处理，请稍后刷新查看结果'],
      ['network', 0, '无法连接服务（127.0.0.1:3001）'],
    ]
    for (const [code, status, expected] of errorCases) {
      const actual = loopMod.agentLoopErrorMessage(new ProbeApiError(status, code, 'RAW_ERROR_MESSAGE'))
      check(actual === expected && actual !== 'RAW_ERROR_MESSAGE' && /[\u4e00-\u9fff]/.test(actual), `错误码 ${code} 映射为固定中文说明「${expected}」`)
    }
    for (const dead of ['budget_project_monthly_exceeded', 'budget_project_total_exceeded', 'budget_global_monthly_exceeded', 'budget_global_total_exceeded']) {
      check(loopMod.agentLoopErrorMessage(new ProbeApiError(409, dead, 'RAW_ERROR_MESSAGE')) === '预算校验未通过，本次自主循环已被拦截', `无服务端产出点的 ${dead} 不单独映射，由 409 通用预算拦截说明承接`)
    }
    check(loopMod.agentLoopErrorMessage(new ProbeApiError(409, 'budget_exceeded', 'RAW_ERROR_MESSAGE')) === '预算校验未通过，本次自主循环已被拦截', '服务端真实预算错误码 budget_exceeded 由 409 通用预算拦截说明承接')
    check(loopMod.agentLoopErrorMessage(new ProbeApiError(409, 'unknown_budget_code', '原始英文')) === '预算校验未通过，本次自主循环已被拦截', '未知 409 也回落到预算拦截中文说明（不直漏服务端原文）')
    check(loopMod.agentLoopErrorMessage(new ProbeApiError(500, 'internal', '服务暂时不可用')) === '服务暂时不可用' && loopMod.agentLoopErrorMessage(new Error('普通错误')) === '普通错误' && loopMod.agentLoopErrorMessage(null) === '启动自主循环失败，请稍后重试', '非领域码保留中文原文，完全无信息时给统一中文兜底')

    /* ---------------- 提交行为：请求体 / 单飞锁 / 成功导航 / 失败不导航 ---------------- */
    let loop = reset(42)
    check(loop.canSubmit.value === false && loop.budgetText.value === '预算加载中…', '初始目标为空时不可提交，预算文案先呈加载态')
    loop.goal.value = '  做一条新片  '
    const firstId = await loop.submit()
    const blankBody = startCalls[0]
    check(firstId === 777 && startCalls.length === 1 && blankBody?.projectId === 42 && blankBody?.goal === '做一条新片', '首笔提交只发一次请求并携带 projectId 与去空白后的 goal')
    check(!!blankBody && !('maxSteps' in blankBody), '步数留空时请求体不含 maxSteps 键（默认上限由服务端常量决定，不在前端硬编码）')
    check(pushed.join(',') === '/runs/777' && loop.submitting.value === false && loop.err.value === '', '提交成功后导航到 /runs/:id 并释放提交锁')

    loop = reset(42)
    loop.goal.value = '做一条新片'
    loop.maxStepsInput.value = '12'
    const explicitId = await loop.submit()
    check(explicitId === 777 && startCalls.length === 1 && startCalls[0]?.maxSteps === 12, '填写合法步数时原样作为 number 进入请求体')

    loop = reset(42)
    loop.goal.value = '   '
    check(loop.canSubmit.value === false, '目标仅空白时按钮保持禁用')
    const emptyGoalId = await loop.submit()
    check(emptyGoalId === null && startCalls.length === 0 && loop.err.value.includes('目标描述'), '空目标提交被本地拦截且零请求')

    loop = reset(42)
    loop.goal.value = '做一条新片'
    loop.maxStepsInput.value = '51'
    check(loop.canSubmit.value === false && loop.maxStepsError.value.includes('1–50'), '非法步数使按钮禁用并展示字段错误')
    const badStepId = await loop.submit()
    check(badStepId === null && startCalls.length === 0 && loop.err.value.includes('1–50'), '非法步数提交被本地拦截且零请求')

    loop = reset(42)
    loop.goal.value = '做一条新片'
    let resolveStart: (value: unknown) => void = () => {}
    const pendingStart = new Promise<unknown>((resolve) => {
      resolveStart = resolve
    })
    startImpl = () => pendingStart
    const firstSubmit = loop.submit()
    check(loop.submitting.value === true && startCalls.length === 1, '提交发出后立即置为提交中且请求已发出')
    // 若锁被拆掉，第二次 submit 会共用同一未落定请求而永远挂起：用竞速标记把挂起判成失败而不是让进程空事件循环静默退出
    const STUCK = Symbol('stuck')
    const secondSubmit = await Promise.race([loop.submit(), new Promise<typeof STUCK>((resolve) => setTimeout(() => resolve(STUCK), 150))])
    check(secondSubmit === null && startCalls.length === 1 && pushed.length === 0, '提交锁未释放时再次提交被拦截，不产生第二条 run 请求')
    resolveStart({ run: { id: 778 }, summary: {} })
    const settledId = await firstSubmit
    check(settledId === 778 && startCalls.length === 1 && pushed.join(',') === '/runs/778' && loop.submitting.value === false, '首笔请求落定后仅导航一次并释放锁')

    loop = reset(42)
    loop.goal.value = '做一条新片'
    startImpl = async () => {
      throw new ProbeApiError(409, 'budget_exceeded', 'RAW_ERROR')
    }
    const blockedId = await loop.submit()
    check(blockedId === null && loop.err.value === '预算校验未通过，本次自主循环已被拦截' && pushed.length === 0 && loop.submitting.value === false, '预算 409 经通用回落在弹窗内呈现中文说明，不导航且释放锁')

    loop = reset(42)
    loop.goal.value = '做一条新片'
    startImpl = async () => ({ run: {}, summary: {} })
    const missingId = await loop.submit()
    check(missingId === null && loop.err.value.includes('运行编号') && pushed.length === 0 && loop.submitting.value === false, '响应缺 run.id 时明确报错且不导航')

    /* ---------------- 预算提示：读既有 overview 端点并按项目取数 ---------------- */
    loop = reset(42)
    budgetImpl = async () => ({
      config: {},
      projects: [
        {
          projectId: 42,
          monthly: { budget: 2, spent: 0.930652, ratio: 0.465326 },
          total: { budget: 2, spent: 0.930652, ratio: 0.465326 },
        },
      ],
      global: { monthly: null },
    })
    await loop.loadBudget()
    check(budgetCalls === 1 && loop.budgetText.value.includes('¥0.9307') && loop.budgetText.value.includes('¥2.00') && loop.budgetText.value.includes('47%'), '预算提示取该项目月度与总额额度及已用比例（金额格式化一致）')
    check(loop.budgetTone.value === 'ok', '未接近上限时预算提示为普通档')

    loop = reset(42)
    budgetImpl = async () => ({
      config: {},
      projects: [
        {
          projectId: 42,
          monthly: { budget: 2, spent: 1.7, ratio: 0.85 },
          total: { budget: 2, spent: 1.7, ratio: 0.85 },
        },
      ],
      global: { monthly: null },
    })
    await loop.loadBudget()
    check(loop.budgetTone.value === 'warn', '已用比例达到八成时预算提示升级为提醒档')

    loop = reset(42)
    budgetImpl = async () => ({
      config: {},
      projects: [
        {
          projectId: 42,
          monthly: { budget: 2, spent: 2.2, ratio: 1.1 },
          total: { budget: 2, spent: 2.2, ratio: 1.1 },
        },
      ],
      global: { monthly: null },
    })
    await loop.loadBudget()
    check(loop.budgetTone.value === 'bad', '已用比例超过上限时预算提示升级为超限档')

    loop = reset(42)
    budgetImpl = async () => ({
      config: {},
      projects: [],
      global: { monthly: null },
    })
    await loop.loadBudget()
    check(loop.budgetText.value.includes('尚未配置预算上限'), '项目未配置预算上限时如实说明')

    loop = reset(42)
    budgetImpl = async () => {
      throw new Error('预算服务不可达')
    }
    await loop.loadBudget()
    check(loop.budgetErr.value.includes('预算服务不可达') && loop.budgetText.value.includes('读取失败') && loop.budgetText.value.includes('不影响提交'), '预算读取失败不阻断提交但明示读取失败原因')

    /* ---------------- 入口可达与弹窗接线（模板原文静态钉住） ---------------- */
    const pdRaw = readWeb('views/project-detail/index.vue')
    const pdCode = lexSource(pdRaw).code
    // 页头两枚入口分属两个动作组（启动流水线在 .pd-actions、自主循环在 .tally-actions），按类名取块而非按内联样式串
    const startBlock = /<div class="pd-actions">([\s\S]*?)<\/div>/.exec(pdRaw)?.[1] ?? ''
    const actionBlock = /<div class="tally-actions">([\s\S]*?)<\/div>/.exec(pdRaw)?.[1] ?? ''
    const headOpen = pdRaw.indexOf('<template v-if="project">')
    check(headOpen >= 0 && headOpen < pdRaw.indexOf('<div class="pd-actions">') && headOpen < pdRaw.indexOf('<div class="tally-actions">'), '两枚入口都在项目数据加载完成的分支内（不是藏在页签切换或选中态之后）')
    check(startBlock.includes('showRunForm = true') && actionBlock.includes('showAgentLoop = true'), '页头同时挂启动流水线按钮与自主循环入口按钮')
    const clickAt = actionBlock.indexOf('showAgentLoop = true')
    const btnStart = actionBlock.lastIndexOf('<button', clickAt)
    const btnEnd = actionBlock.indexOf('</button>', clickAt)
    const agentBtn = clickAt >= 0 && btnStart >= 0 && btnEnd > btnStart ? actionBlock.slice(btnStart, btnEnd + '</button>'.length) : ''
    // 文案钉在图标之后的可见文本节点上：只写在 title 里等于按钮上看不见入口名
    check(!!agentBtn && /\/>\s*自主循环/.test(agentBtn), '自主循环按钮文案明确且绑定点击打开弹窗')
    check(!!agentBtn && !/v-if|v-show|:disabled|stepKey/.test(agentBtn), '入口按钮无条件可点（不按 stepKey 门控，避免入口消失或误触中止）')
    check(pdCode.includes("import AgentLoopDialog from './AgentLoopDialog.vue'") && /const showAgentLoop = ref\(false\)/.test(pdCode), '项目详情页真实引入自主循环弹窗并维护独立开关')
    const dialogMount = /<AgentLoopDialog[\s\S]*?\/>/.exec(pdRaw)?.[0] ?? ''
    check(dialogMount.includes('v-if="showAgentLoop"') && dialogMount.includes(':project-id="projectId"') && dialogMount.includes('@done="showAgentLoop = false"') && dialogMount.includes('@close="showAgentLoop = false"'), '弹窗按开关挂载并传入项目编号，完成/关闭都收起弹窗')
    check(!lexSource(readWeb('views/project-detail/use-project-detail.ts')).code.includes('startAgentLoop'), '自主循环逻辑独立于项目详情大 composable（不往其塞新状态）')

    const dlgRaw = readWeb('views/project-detail/AgentLoopDialog.vue')
    const dlgCode = lexSource(dlgRaw).code
    check(/import Modal from '\.\.\/\.\.\/components\/common\/Modal\.vue'/.test(dlgCode) && /import \{ useAgentLoop \} from '\.\/use-agent-loop'/.test(dlgCode), '弹窗复用公共 Modal 并接入独立组合逻辑')
    check(dlgRaw.includes('v-model="goal"') && /<textarea[\s\S]*?required/.test(dlgRaw) && dlgRaw.includes('aria-label="目标描述"'), '目标描述为必填文本域且带无障碍名称')
    check(dlgRaw.includes('v-model="maxStepsInput"') && dlgRaw.includes('type="number"') && dlgRaw.includes('min="1"') && dlgRaw.includes('max="50"') && dlgRaw.includes('aria-label="最大步数上限"'), '步数输入为 1–50 数字框且可留空')
    check(dlgRaw.includes('{{ budgetText }}') && /:class="budgetTone"/.test(dlgRaw) && dlgRaw.includes('role="status"'), '弹窗呈现项目预算与已用比例提示并按告警档位着色')
    check(dlgRaw.includes('role="alert"') && dlgRaw.includes('{{ err }}') && dlgRaw.includes(':disabled="!canSubmit"') && dlgRaw.includes('@click="onSubmit"') && dlgRaw.includes("{{ submitting ? '启动中…' : '启动自主循环' }}"), '错误区可读、提交按钮接禁用态与提交中状态文案')
    check(/onMounted\(\(\) => void loadBudget\(\)\)/.test(dlgCode) && /if \(submitting\.value\) return[\s\S]{0,80}emit\('close'\)/.test(dlgCode) && dlgRaw.includes(':disabled="submitting"'), '弹窗挂载即读预算，提交中禁止关闭/取消')
    check(/const runId = await submit\(\)[\s\S]{0,120}if \(runId !== null\) emit\('done', runId\)/.test(dlgCode), '提交成功才向上抛 done 事件')
    const loopCode = lexSource(readWeb('views/project-detail/use-agent-loop.ts')).code
    check(!dlgCode.includes('X-Caller-Id') && !loopCode.includes('X-Caller-Id') && !loopCode.includes('fetch('), '新弹窗与组合逻辑不手写归属头、不绕过统一 api 层')

    /* ---------------- run 详情对无 YAML 模板运行的容错 ---------------- */
    const rdCode = lexSource(readWeb('views/run-detail/use-run-detail.ts')).code
    check(/templateApi\.detail\(d\.run\.templateKey\)[\s\S]{0,160}\}\s*catch\s*\{\s*tpl\.value = null/.test(rdCode), 'run 详情在模板元数据缺失时置空容错而不是崩溃')
    const rdViewCode = lexSource(readWeb('views/run-detail/index.vue')).code
    const headDurationBlock = /const headDuration = computed\(\(\) => \{([\s\S]*?)\n\}\)/.exec(rdViewCode)?.[1] ?? ''
    check(headDurationBlock.includes('startedAt') && headDurationBlock.includes('completedAt') && !headDurationBlock.includes('summary.durationMs'), 'run 详情顶栏耗时按墙钟时间戳计算（自循环 summary 无 durationMs 也不会显示 0s）')
  }
}
