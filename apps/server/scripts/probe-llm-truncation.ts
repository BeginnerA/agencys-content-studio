/**
 * LLM 输出截断闸探针——手动执行：
 *   cd apps/server && npx tsx scripts/probe-llm-truncation.ts [--section=gate|unit|family]
 *
 * 判据：
 *   ① 正文被 max_tokens 切断时，文本生成步不得把残片当成功产物落库：步骤置 failed、该步零资产、
 *      步骤错误文案点明预算与实得字符数。同一节里先跑一次正向对照（完整正文 + finish_reason=stop）
 *      并断言它照常落库——用来证明「零资产」是闸拦下的，不是链路根本没跑。
 *   ② 截断判据是单一决策点：正文没有 schema 可校验的落库通道（流水线文本步、逐项重跑文本步、
 *      实体档案润色、画布 LLM 节点）共用同一个断言与同一份文案，判据不允许各写一份。
 *   ③ 未显式配 max_tokens 时，文本步的生效预算不得低于 LLM 出口的安全兜底档——推理模型的思维链会先
 *      占满小额度，正文直接为空；非法配置（非整数、非正数）同样回退该档而不是原样送出去。
 *   ④ 已有专属截断语义的通道行为不变：结构化 JSON 输出由「解析失败后补一句截断诊断」改为「解析前就拦」，
 *      仍是一条截断错误且不叠两层；合规复审仍按「未复审」降级放行，闸不得把这条有意的单向降级改成阻断。
 *
 * 不外发证明：桩替掉协议层 fetch，端点指向环回丢弃端口（九号端口按协议不转发任何服务），
 * allowlist 之外的地址数恒为 0。
 * 退出码：0 = 全部断言通过；1 = 有失败。
 */
import { easyFixtureTemplate } from './probes/easy-fixture'
import { isolatedEnv, makeChecker, runSections, type Checker } from './probe-lib'

const { cleanup } = isolatedEnv('llmtrunc', { bridge: ['templates', 'prompts'] })

/** 桩服务地址：环回 + 丢弃端口，即使桩失效也打不到任何供应商。 */
const STUB_BASE_URL = 'http://127.0.0.1:9/acs-llm-truncation'
const STUB_KEY = 'sk-probe-truncation-not-a-real-key'

// 端点走 env 兜底通道（仓库根 .env 不覆盖既有进程变量），必须在任何 src 模块加载前落定
process.env.AGENT_LLM_BASE_URL = STUB_BASE_URL
process.env.AGENT_LLM_API_KEY = STUB_KEY

interface StubReply {
  content: string
  finishReason: string
  reasoning?: string
}

let reply: StubReply = { content: '', finishReason: 'stop' }
/** 按调用次序回放（逐步生成通道一次调用一项内容，单值桩无法同时喂多条）；非空时优先于 reply。 */
let replyQueue: StubReply[] | null = null
const sentUrls: string[] = []
let originalFetch: typeof fetch | undefined

/** 装桩：按当前 reply 形态回放 OpenAI 兼容 chat 响应。 */
function installStubFetch(): void {
  if (!originalFetch) originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === 'string' ? input : String(input)
    sentUrls.push(url)
    const active = replyQueue && replyQueue.length > 0 ? replyQueue.shift()! : reply
    const message: Record<string, unknown> = { content: active.content, role: 'assistant' }
    if (active.reasoning !== undefined) message['reasoning_content'] = active.reasoning
    return new Response(
      JSON.stringify({
        choices: [{ message, finish_reason: active.finishReason }],
        usage: { prompt_tokens: 120, completion_tokens: 24000, total_tokens: 24120 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }) as typeof fetch
}

/** 外发白名单之外的地址（恒应为空；非空即证明桩漏了）。 */
function outboundViolations(): string[] {
  return sentUrls.filter((u) => !u.startsWith(STUB_BASE_URL))
}

/** 现场形态：思维链吃满输出预算后，正文只挤出开头几个字（未闭合的加粗标记正是被切断的痕迹）。 */
const RESIDUE = '一、**总控'
const FULL_TEXT = '一、总控表\n镜1 开场 3s\n二、逐字稿\n本场对阵双方近况如下'

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-llm-truncation')
  const checker: Checker = makeChecker(log)
  const { check, skip } = checker

  installStubFetch()

  const { db, initDb } = await import('../src/db')
  const { projects, pipelineRuns, pipelineSteps, assets, apiConfigs, characters, genTasks } =
    await import('../src/db/schema')
  const { and, eq } = await import('drizzle-orm')
  const { engine } = await import('../src/pipeline/engine')
  const { bootstrapActions } = await import('../src/bootstrap-actions')
  const { resolveLlmEndpoint, LLM_SAFE_MAX_TOKENS } = await import('../src/services/llm')

  await initDb()
  bootstrapActions()

  // 端点必须落在桩上：删掉种子可能带来的 active llm 实例，让解析回落到 env 兜底
  await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, 'llm'))
  const ep = await resolveLlmEndpoint()
  const endpointReady = ep.baseUrl === STUB_BASE_URL && ep.apiKey === STUB_KEY
  if (!endpointReady) log.error(`LLM 端点未落在桩上：baseUrl=${ep.baseUrl || '空'}，key=${ep.apiKey ? '有值' : '空'}`)

  const now = Date.now()
  const projectRow = (
    await db.insert(projects).values({ name: '截断闸探针', createdAt: now, updatedAt: now }).returning()
  )[0]
  if (!projectRow) throw new Error('探针项目插入失败')

  /** 单步文本生成模板：默认正文无 schema（markdown），正是残片会被静默接受的那条通道。 */
  const buildTemplate = async (
    stepParams: Record<string, unknown>,
  ): Promise<{ key: string; snapshot: string }> => {
    // 以退场 easy 模板的冻结快照作结构底座（键/步骤随后整体覆盖，出厂盘已无该文件）
    const template = structuredClone(await easyFixtureTemplate('easy-video'))
    template.key = `probe-trunc-${String(stepParams['output_format'] ?? 'markdown')}`
    template.inputs = []
    template.defaults = {
      ...(template.defaults ?? {}),
      llm: { temperature: 0.2, max_tokens: LLM_SAFE_MAX_TOKENS },
    }
    template.steps = [
      {
        key: 'brief',
        action: 'ai_text',
        title: '生产单',
        inputs: { topic: '欧联第六轮对阵前瞻' },
        params: { prompt_inline: '按输入产出生产单六张表', output_purpose: 'script', name_tpl: '生产单.md', ...stepParams },
        // 配人工闸门：未收口时残片会一路挂起到审阅界面等批准，正是现场看到的形态
        gate: { mode: 'required', message: '请核对生产单各表完整性' },
      },
    ]
    return { key: template.key, snapshot: JSON.stringify(template) }
  }

  const runOne = async (
    stepParams: Record<string, unknown>,
  ): Promise<{ stepStatus: string | undefined; stepError: string; assetCount: number; runStatus: string | undefined }> => {
    const { key, snapshot } = await buildTemplate(stepParams)
    const run = (
      await db
        .insert(pipelineRuns)
        .values({
          projectId: projectRow.id,
          templateKey: key,
          templateSnapshot: snapshot,
          input: '{}',
          // 与真实赛事口播 run 同档链身份：文本步走默认实现（链级无 ai_text 变体时回退）
          chainKind: 'route',
          status: 'queued',
          createdAt: now,
          updatedAt: now,
        })
        .returning()
    )[0]
    if (!run) throw new Error('探针 run 插入失败')
    engine.startRun(run.id)
    const deadline = Date.now() + 30000
    while (engine.isRunning(run.id)) {
      if (Date.now() > deadline) throw new Error(`run ${run.id} 等待引擎收敛超时`)
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    const step = (await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, run.id)).limit(1))[0]
    const assetRows = await db.select({ id: assets.id }).from(assets).where(eq(assets.runId, run.id))
    const runRow = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, run.id)).limit(1))[0]
    return {
      stepStatus: step?.status,
      stepError: String(step?.error ?? ''),
      assetCount: assetRows.length,
      runStatus: runRow?.status,
    }
  }

  const gate = async (): Promise<void> => {
    if (!endpointReady) {
      skip('LLM 端点未落在环回桩上，整节跳过（不真调供应商）')
      return
    }

    // 正向对照：完整正文 + finish_reason=stop → 照常落库
    reply = { content: FULL_TEXT, finishReason: 'stop', reasoning: 'r'.repeat(64) }
    const ok = await runOne({})
    check(ok.stepStatus === 'waiting_input', `正向对照：完整正文的步骤挂起等待人工审阅（实际 ${String(ok.stepStatus)}）`)
    check(ok.assetCount === 1, `正向对照：完整正文落库 1 枚资产（实际 ${ok.assetCount}）`)

    // 负例：正文被切断 → 残片不得当成功产物
    reply = { content: RESIDUE, finishReason: 'length', reasoning: 'r'.repeat(64) }
    const bad = await runOne({})
    check(bad.stepStatus === 'failed', `截断的步骤置 failed（实际 ${String(bad.stepStatus)}）`)
    check(bad.assetCount === 0, `截断正文不得落库为资产（实际 ${bad.assetCount} 枚）`)
    check(
      bad.stepError.includes(`max_tokens=${LLM_SAFE_MAX_TOKENS}`),
      `步骤错误文案点明生效预算 ${LLM_SAFE_MAX_TOKENS}（实际：${bad.stepError.slice(0, 140) || '空'}）`,
    )
    check(
      bad.stepError.includes(`实得 ${RESIDUE.length}`),
      `步骤错误文案带实得字符数 ${RESIDUE.length}（实际：${bad.stepError.slice(0, 140) || '空'}）`,
    )
    check(bad.runStatus !== 'waiting_input', `截断的 run 不得挂起等待人工审阅空壳产物（实际 ${String(bad.runStatus)}）`)

    check(sentUrls.length >= 2, `两次运行都真实打到 LLM 出口（桩被调用 ${sentUrls.length} 次）`)
    check(outboundViolations().length === 0, `全程零外发（allowlist 之外地址数 ${outboundViolations().length}）`)
  }

  const unit = async (): Promise<void> => {
    const llm = await import('../src/services/llm')
    const assertNotTruncated = llm.assertNotTruncated
    const { resolveTextMaxTokens } = await import('../src/pipeline/actions/ai-text')

    const mk = (
      finishReason: string | undefined,
      content: string,
    ): { content: string; usage: null; provider: string; model: string; finishReason?: string } => ({
      content,
      usage: null,
      provider: 'probe',
      model: 'probe-model',
      finishReason,
    })

    let lengthMsg = ''
    let lengthThrew = false
    try {
      assertNotTruncated(mk('length', RESIDUE), LLM_SAFE_MAX_TOKENS, '生产单')
    } catch (err) {
      lengthThrew = true
      lengthMsg = (err as Error).message
    }
    check(lengthThrew, 'finish_reason=length 必须抛错')
    check(lengthMsg.includes(String(LLM_SAFE_MAX_TOKENS)), `文案带上生效预算（实际：${lengthMsg.slice(0, 140) || '未抛'}）`)
    check(lengthMsg.includes('生产单'), `文案带上是哪一路输出（实际：${lengthMsg.slice(0, 140) || '未抛'}）`)
    check(lengthMsg.includes(`实得 ${RESIDUE.length} 字符`), `文案带上实得字符数（实际：${lengthMsg.slice(0, 140) || '未抛'}）`)

    let stopThrew = false
    try {
      assertNotTruncated(mk('stop', FULL_TEXT), LLM_SAFE_MAX_TOKENS, '生产单')
    } catch {
      stopThrew = true
    }
    check(!stopThrew, 'finish_reason=stop 不得误拦')

    let absentThrew = false
    try {
      assertNotTruncated(mk(undefined, FULL_TEXT), LLM_SAFE_MAX_TOKENS, '生产单')
    } catch {
      absentThrew = true
    }
    check(!absentThrew, '供应商未回 finish_reason 时不得误拦（缺字段不等于截断）')

    check(
      resolveTextMaxTokens('markdown', {}) === LLM_SAFE_MAX_TOKENS,
      `未配 max_tokens 的正文档 = 出口兜底 ${LLM_SAFE_MAX_TOKENS}（实际 ${resolveTextMaxTokens('markdown', {})}）`,
    )
    check(resolveTextMaxTokens('markdown', { max_tokens: 40000 }) === 40000, '显式配置优先于兜底')
    check(resolveTextMaxTokens('storyboard-json', {}) === 64000, '分镜 JSON 保持长输出档 64000')
    check(resolveTextMaxTokens('storyboard-json', { max_tokens: 40000 }) === 64000, '分镜档不被 max_tokens 压低')
    for (const bad of ['abc', 0, -5, null, undefined, 12.5]) {
      const got = resolveTextMaxTokens('markdown', { max_tokens: bad })
      check(
        got === LLM_SAFE_MAX_TOKENS,
        `非法 max_tokens=${JSON.stringify(bad)} 回退兜底档（实际 ${got}）`,
      )
    }
  }

  const batch = async (): Promise<void> => {
    if (!endpointReady) {
      skip('LLM 端点未落在环回桩上，整节跳过（不真调供应商）')
      return
    }

    /** 两步模板：先产出条目清单，再按清单逐项生成（逐项路径每次调用只写一份产物，正是逐任务重跑那条通道）。 */
    const snapshot = await (async () => {
      // 结构底座同 buildTemplate：退场 easy 模板的冻结快照，键与步骤随后整体覆盖
      const template = structuredClone(await easyFixtureTemplate('easy-video'))
      template.key = 'probe-trunc-batch'
      template.inputs = []
      template.defaults = { ...(template.defaults ?? {}), llm: { temperature: 0.2, max_tokens: LLM_SAFE_MAX_TOKENS } }
      template.steps = [
        {
          key: 'list',
          action: 'ai_text',
          title: '台词表',
          inputs: { topic: '欧联第六轮对阵前瞻' },
          params: { prompt_inline: '产出两行台词', output_format: 'lines-json', output_purpose: 'script' },
        },
        {
          key: 'per',
          action: 'ai_text',
          title: '逐条口播',
          after: ['list'],
          inputs: { lines: 'steps.list.asset' },
          batch: { field: 'lines', maxConcurrent: 1, retry: 0 },
          params: { prompt_inline: '按条目产出口播文本', output_purpose: 'text' },
          gate: { mode: 'required', message: '请核对逐条口播' },
        },
      ]
      return JSON.stringify(template)
    })()

    const runBatch = async (): Promise<{
      perStatus: string | undefined
      perError: string
      perAssets: number
      taskStatuses: string[]
      taskErrors: string[]
    }> => {
      const run = (
        await db
          .insert(pipelineRuns)
          .values({
            projectId: projectRow.id,
            templateKey: 'probe-trunc-batch',
            templateSnapshot: snapshot,
            input: '{}',
            chainKind: 'route',
            status: 'queued',
            createdAt: now,
            updatedAt: now,
          })
          .returning()
      )[0]
      if (!run) throw new Error('探针 batch run 插入失败')
      engine.startRun(run.id)
      const deadline = Date.now() + 30000
      while (engine.isRunning(run.id)) {
        if (Date.now() > deadline) throw new Error(`run ${run.id} 等待引擎收敛超时`)
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      const steps = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, run.id))
      const per = steps.find((s) => s.stepKey === 'per')
      const perAssets = per
        ? (await db.select({ id: assets.id }).from(assets).where(eq(assets.stepId, per.id))).length
        : -1
      const tasks = await db
        .select({ status: genTasks.status, errorMsg: genTasks.errorMsg })
        .from(genTasks)
        .where(and(eq(genTasks.runId, run.id), eq(genTasks.stepId, per?.id ?? -1)))
      return {
        perStatus: per?.status,
        perError: String(per?.error ?? ''),
        perAssets,
        taskStatuses: tasks.map((t) => t.status),
        taskErrors: tasks.map((t) => String(t.errorMsg ?? '')),
      }
    }

    const LINES_JSON = '{"lines":[{"id":"L1","text":"开场问候","start":0,"end":3},{"id":"L2","text":"收尾预告","start":3,"end":6}]}'

    // 正向对照：两条正文都完整 → 逐项各落一枚资产
    replyQueue = [
      { content: LINES_JSON, finishReason: 'stop' },
      { content: '口播甲：完整正文。', finishReason: 'stop' },
      { content: '口播乙：完整正文。', finishReason: 'stop' },
    ]
    const ok = await runBatch()
    check(
      ok.perStatus === 'waiting_input' && ok.perAssets === 2,
      `逐项通道正向对照：两条完整正文各落一枚资产（步骤 ${String(ok.perStatus)}、资产 ${ok.perAssets} 枚）`,
    )

    // 负例：逐项正文被切断 → 残片不得落库
    replyQueue = [
      { content: LINES_JSON, finishReason: 'stop' },
      { content: '口播甲被切断的半', finishReason: 'length' },
      { content: '口播乙也被切断', finishReason: 'length' },
    ]
    const bad = await runBatch()
    replyQueue = null
    check(bad.perStatus === 'failed', `逐项截断的步骤置 failed（实际 ${String(bad.perStatus)}）`)
    check(bad.perAssets === 0, `逐项截断不得落库残片（实际 ${bad.perAssets} 枚）`)
    check(
      bad.taskStatuses.length === 2 && bad.taskStatuses.every((s) => s === 'failed'),
      `逐项任务行置 failed（实际 ${bad.taskStatuses.join('/') || '无任务行'}）`,
    )
    check(
      bad.taskErrors.filter((e) => e.includes('截断')).length === 2,
      `逐项任务错误点明截断（实际 ${bad.taskErrors.filter((e) => e.includes('截断')).length}/2 条，样本：${(bad.taskErrors[0] || '空').slice(0, 90)}）`,
    )
    check(
      bad.perError.includes('截断') || bad.perError.includes('产物与列表数不符'),
      `步骤错误可定位到截断（实际：${bad.perError.slice(0, 140) || '空'}）`,
    )
  }

  const family = async (): Promise<void> => {
    if (!endpointReady) {
      skip('LLM 端点未落在环回桩上，整节跳过（不真调供应商）')
      return
    }

    // 结构化 JSON 通道：解析前就拦，仍是一条截断错误、不叠两层
    reply = { content: '{"lines":[{"id":"L1","text":"这句被切断', finishReason: 'length' }
    const json = await runOne({ output_format: 'lines-json' })
    check(json.stepStatus === 'failed', `JSON 通道截断同样置 failed（实际 ${String(json.stepStatus)}）`)
    check(json.assetCount === 0, `JSON 通道截断不落库（实际 ${json.assetCount} 枚）`)
    check(json.stepError.includes('max_tokens'), `JSON 通道文案点明预算（实际：${json.stepError.slice(0, 140) || '空'}）`)
    check(
      !/截断[^]*解析失败|截断[^]*不合法/.test(json.stepError),
      `JSON 通道不叠两层报错（实际：${json.stepError.slice(0, 140) || '空'}）`,
    )

    // 台词 JSON 正向对照：闸不能把合法输出也拦掉
    reply = { content: '{"lines":[{"id":"L1","text":"完整一句","start":0,"end":3}]}', finishReason: 'stop' }
    const jsonOk = await runOne({ output_format: 'lines-json' })
    check(
      jsonOk.stepStatus === 'waiting_input' && jsonOk.assetCount === 1,
      `JSON 通道正向对照照常落库并挂起审阅（步骤 ${String(jsonOk.stepStatus)}、资产 ${jsonOk.assetCount} 枚）`,
    )

    // 实体档案润色：无 schema 的落库通道，判据必须同源
    const { polishAppearance } = await import('../src/services/entity-polish')
    const charRow = (
      await db
        .insert(characters)
        .values({
          projectId: projectRow.id,
          name: '测试角色',
          aliases: '[]',
          appearance: '原始外观描述',
          summary: '',
          negative: '',
          voice: '',
          refAssetIds: '[]',
          meta: '{}',
          kind: 'character',
          states: '[]',
          createdAt: now,
          updatedAt: now,
        })
        .returning()
    )[0]
    if (!charRow) throw new Error('探针角色行插入失败')

    reply = { content: '深蓝色球衣，左胸队徽为', finishReason: 'length' }
    let polishMsg = ''
    let polishThrew = false
    try {
      await polishAppearance(charRow)
    } catch (err) {
      polishThrew = true
      polishMsg = (err as Error).message
    }
    check(
      polishThrew && polishMsg.includes('截断'),
      `实体润色按截断语义拒绝残片（实际：${polishMsg.slice(0, 140) || '未抛错'}）`,
    )
    check(
      polishMsg.includes(`max_tokens=${LLM_SAFE_MAX_TOKENS}`),
      `实体润色文案同源带生效预算（实际：${polishMsg.slice(0, 140) || '未抛'}）`,
    )

    reply = { content: '深蓝色球衣，左胸队徽为白色星形', finishReason: 'stop' }
    const polished = await polishAppearance(charRow)
    check(polished.appearance.includes('星形'), '实体润色完整正文照常返回（闸不误伤正向）')

    // 画布 LLM 节点：第三条正文无 schema 的落库通道，判据必须同源
    const { executeOnce } = await import('../src/services/creation/gen/execute')
    const { ensureProjectDirs } = await import('../src/services/storage')
    ensureProjectDirs(projectRow.id)
    const canvasId = 991001
    const nodeId = 991002
    const canvasTaskId = 991003
    const canvasArg = { id: canvasId, projectId: projectRow.id } as never
    const nodeArg = { id: nodeId, canvasId } as never
    const taskArg = { id: canvasTaskId, attempts: 0 } as never
    const specArg = { genKind: 'llm', prompt: '把资料改写成口播稿' } as never
    const planArg = { problems: [], textInputs: [], textSources: [], referenceAssetIds: [], promptText: null } as never
    const llmAssets = async (): Promise<number> =>
      (
        await db
          .select({ id: assets.id })
          .from(assets)
          .where(and(eq(assets.projectId, projectRow.id), eq(assets.purpose, 'creation_llm')))
      ).length

    reply = { content: '口播稿开头被切断的半句', finishReason: 'length' }
    let canvasMsg = ''
    let canvasThrew = false
    try {
      await executeOnce(canvasTaskId, taskArg, nodeArg, canvasArg, specArg, planArg)
    } catch (err) {
      canvasThrew = true
      canvasMsg = (err as Error).message
    }
    check(
      canvasThrew && canvasMsg.includes('截断'),
      `画布 LLM 节点按截断语义拒绝残片（实际：${canvasMsg.slice(0, 140) || '未抛错'}）`,
    )
    check(
      canvasMsg.includes(`max_tokens=${LLM_SAFE_MAX_TOKENS}`),
      `画布 LLM 节点未配节点预算时按兜底档报错（实际：${canvasMsg.slice(0, 140) || '未抛'}）`,
    )
    check(canvasThrew && (await llmAssets()) === 0, `截断的画布 LLM 节点不落库（实际 ${await llmAssets()} 枚）`)

    reply = { content: '口播稿完整正文，六张表都在。', finishReason: 'stop' }
    await executeOnce(canvasTaskId, taskArg, nodeArg, canvasArg, specArg, planArg)
    check(
      (await llmAssets()) === 1,
      `画布 LLM 节点正向对照落库 1 枚（证明上一条零资产来自闸，实际 ${await llmAssets()} 枚）`,
    )

    // 合规复审是有意的单向降级：截断只按「未复审」降级，不得被改成阻断
    const fs = await import('node:fs')
    const complianceSrc = fs.readFileSync(new URL('../src/pipeline/actions/compliance-check.ts', import.meta.url), 'utf8')
    check(
      !complianceSrc.includes('assertNotTruncated'),
      '合规复审不挂截断闸（保持「按未复审降级」的既有放行语义）',
    )
  }

  await runSections({
    log,
    title: 'LLM-TRUNCATION',
    checker,
    cleanup,
    sections: ['gate', 'unit', 'batch', 'family'],
    runners: { gate, unit, batch, family },
  })

  if (originalFetch) globalThis.fetch = originalFetch
}

void main()
