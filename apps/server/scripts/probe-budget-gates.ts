/**
 * 宿主出网点「调用前预算熔断」行为探针（全离线）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-budget-gates.ts
 *
 * 判据写行为，且每枚出网点都跑满两态（点集合与预算覆盖门禁的补闸登记清单逐枚对应）：
 *   ① 耗尽态（全局总额 1 元 + 台账已记 100 元）：该点必须**响亮拒绝**——同步入口落 409 +
 *      budget_* 码 + 含「预算」的人读文案，后台形态落任务终态留痕，服务直调抛
 *      BudgetBlockedError；且拒绝即零成本：出网桩计数不涨、用量/任务/资产/记忆四表零新增、
 *      被润色字段原值不动。
 *   ② 未配置态（budgetGuard(projectId).configured === false）：**同一形状**的请求必须照常放行
 *      到出网（出网桩计数上涨）。这一态防的是把闸写成恒拒——只验 ① 等于没验。
 *   ③ 档位口径：只配项目档时，带项目归属的点按项目档拒，无项目归属的点（全局素材、供应商
 *      实例、平台音色）不吃别的项目档、照常出网——「取不到项目」被收窄成「只判全局档」，
 *      既不是恒拒也不是无条件放行。台账保留槽（-1）与脏键（0）写进项目档配置同样不参与判定；
 *      拦截条件是 spent+estimatedCost 严格大于 limit（省略 est 按 0 计、spent==limit 放行——与 run 入口同源）。
 *   ④ 闸位口径：同一入口里本就不出网的分支（空内容扩写、关掉模型层的一句话解析、命中已
 *      下线型号的连通测试、退场即拒的克隆提交）在耗尽态保持自身语义且零出网——证明闸贴在
 *      真正出网那一步之前，而不是接在入口路由开头把免费分支一并拒掉。
 * 取证到的出网点：
 *   素材批量润色（项目域 + 全局域两条接线）/ 参考图入队 + 执行期兜底 /
 *   一句话解析模型层 / 画风提取 / 一致性评分 / 画布建议 / 提示词扩写 /
 *   记忆摘要核心（无端点面，服务直调；钩子侧「不阻断」由覆盖门禁静态钉）/
 *   供应商连通测试（llm 与 audio 两条派发线）/ 音色试听。
 * 音色克隆提交入口另有退场闸在前（现网唯一克隆供应商链路已停服），预算分支以
 * 「退场即拒且零出网」取证，其闸序由覆盖门禁的行号锚钉住——豁免理由见报告。
 *
 * 隔离：CSTUDIO_* 指向一次性临时目录（独立 studio.db，模板/提示词目录桥接真实仓）；
 * 全局 fetch 替换为计数桩并在 finally 还原；供应商实例全部 base_url 指向不可连通端口，
 * 即便闸失灵也不会真出网。收尾把「所有出网目标都是探针假地址」也钉成读数。
 *
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { and, eq, isNull } from 'drizzle-orm'
import { isolatedEnv, makeChecker, REPO_ROOT } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('budget-gates', { bridge: ['templates', 'prompts'] })

const BUDGET_CODE = 'budget_global_total_exceeded'
/** 稳定码族：任何 budget_* 命中都算「被预算闸拒」，与入口用的具体码无关 */
const BUDGET_CODE_PREFIX = 'budget_'

async function main(): Promise<void> {
  const { db, initDb } = await import('../src/db')
  const { createLogger } = await import('../src/logger')
  const { apiConfigs, assets, budgetAlerts, characters, genTasks, memories, usageRecords, voiceClones } = await import('../src/db/schema')
  const { app } = await import('../src/app')
  const { env } = await import('../src/env')
  const { budgetGuard, assertBudgetAllows, GLOBAL_ONLY_PROJECT_ID } = await import('../src/services/budget')
  const { ensureProjectDirs, absPathOf } = await import('../src/services/storage')
  const { summarizeToMemory } = await import('../src/services/memory-summary')
  const { runEntityRefTask } = await import('../src/services/entity-refgen')

  const log = createLogger('probe-budget-gates')
  const checker = makeChecker(log)
  const check = checker.check

  await initDb()

  // ---- 出网观测桩：任何真实 fetch 都记次数并返回连通失败（绝不出网） ----
  const realFetch = globalThis.fetch
  let egress = 0
  const egressUrls: string[] = []
  globalThis.fetch = (async (input: unknown): Promise<Response> => {
    egress += 1
    egressUrls.push(String(typeof input === 'object' && input && 'url' in input ? (input as { url: string }).url : input))
    return new Response(JSON.stringify({ error: 'probe_egress_blocked' }), { status: 599 })
  }) as typeof fetch

  const jreq = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const init: RequestInit = { method }
    if (body !== undefined) {
      init.headers = { 'content-type': 'application/json' }
      init.body = JSON.stringify(body)
    }
    const res = await app.request(path, init)
    let json: any = null
    try {
      json = await res.json()
    } catch {
      /* 非 JSON（如音频流） */
    }
    return { status: res.status, body: json }
  }

  const rows = async (t: any): Promise<number> => (await db.select().from(t)).length
  const snapshot = async () => ({
    usage: await rows(usageRecords),
    tasks: await rows(genTasks),
    assets: await rows(assets),
    memories: await rows(memories),
    egress,
  })
  type Snap = Awaited<ReturnType<typeof snapshot>>
  /** 一次触发的观察结果：是否被预算闸拒掉（409 + budget_* 码，或抛出同族码）+ 给读者看的事实串 */
  type Hit = { budget: boolean; detail: string }
  const hitOf = (r: { status: number; body: any }): Hit => {
    const code = String(r.body?.error?.code ?? '')
    return { budget: r.status === 409 && code.startsWith(BUDGET_CODE_PREFIX), detail: `${r.status}/${code || '无码'}/${String(r.body?.error?.message ?? '').slice(0, 40) || '无文案'}` }
  }
  /** 服务直调形态（无端点面）：抛同族码即被拒，其余异常与正常返回都算放行到出网 */
  const throwHit = async (fn: () => Promise<unknown>): Promise<Hit> => {
    try {
      await fn()
      return { budget: false, detail: '未抛异常' }
    } catch (err) {
      const e = err as { code?: string; message?: string }
      const code = String(e.code ?? '')
      return { budget: code.startsWith(BUDGET_CODE_PREFIX), detail: `${code || '无码'}/${String(e.message ?? '').slice(0, 40)}` }
    }
  }
  /** 参考图是入队即派发：放行态要等后台任务跑到终态，出网桩计数才看得到上涨 */
  const waitRefGenIdle = async (maxMs = 60_000): Promise<void> => {
    const deadline = Date.now() + maxMs
    for (;;) {
      const live = await db.select({ id: genTasks.id }).from(genTasks).where(eq(genTasks.status, 'pending'))
      const busy = await db.select({ id: genTasks.id }).from(genTasks).where(eq(genTasks.status, 'processing'))
      if (live.length === 0 && busy.length === 0) return
      if (Date.now() > deadline) return
      await new Promise((r) => setTimeout(r, 200))
    }
  }
  /** 执行期兜底闸的夹具：直插一条待跑参考图任务，返回任务 id（耗尽态与放行态各插一条） */
  const seedRefTask = async (projectId: number, entityId: number): Promise<number> => {
    const t = Date.now()
    const [row] = await db
      .insert(genTasks)
      .values({
        projectId,
        runId: null,
        stepId: null,
        canvasNodeId: null,
        kind: 'image',
        provider: null,
        model: null,
        prompt: 'probe',
        params: JSON.stringify({ entity_id: entityId, variant_index: 0, source: 'entity_ref_gen', size: null, refs_planned: 0 }),
        status: 'pending',
        createdAt: t,
        updatedAt: t,
      })
      .returning()
    return row!.id
  }
  const pendingRefTask = async (): Promise<number> => {
    const rowsPending = await db.select({ id: genTasks.id }).from(genTasks).where(eq(genTasks.status, 'pending'))
    return rowsPending[rowsPending.length - 1]!.id
  }
  const appearanceOf = async (id: number): Promise<string> => (await db.select({ appearance: characters.appearance }).from(characters).where(eq(characters.id, id)))[0]?.appearance ?? ''
  /** 临时改一个环境变量跑一遍，跑完立刻还原（闸位取证要覆盖「同一入口的免费分支」） */
  const withEnv = async <T>(key: string, value: string, fn: () => Promise<T>): Promise<T> => {
    const prev = process.env[key]
    process.env[key] = value
    try {
      return await fn()
    } finally {
      if (prev === undefined) delete process.env[key]
      else process.env[key] = prev
    }
  }

  try {
    // ---- 夹具：项目、实体（项目域 + 全局域）、图片资产、离线供应商实例 ----
    const proj = await jreq('POST', '/api/v1/projects', { name: '预算闸针项目' })
    check(proj.status === 201 || proj.status === 200, `项目创建成功（实得 ${proj.status}）`)
    const PID: number = proj.body?.project?.id ?? proj.body?.id
    check(Number.isInteger(PID) && PID > 0, `项目 id 可用（实得 ${PID}）`)

    const e1 = await jreq('POST', '/api/v1/entities', { project_id: PID, kind: 'character', name: '项目猫', appearance: '白色短毛猫，蓝眼' })
    const E1: number = e1.body?.entity?.id
    const e2 = await jreq('POST', '/api/v1/entities', { kind: 'character', name: '全局猫', appearance: '黑色短毛猫，金眼' })
    const E2: number = e2.body?.entity?.id
    check(!!E1 && !!E2, `项目实体 #${E1} 与全局实体 #${E2} 建好`)

    ensureProjectDirs(PID)
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
    const relImg = join(String(PID), 'images', 'budget-probe.png')
    const absImg = absPathOf(relImg)
    mkdirSync(dirname(absImg), { recursive: true })
    writeFileSync(absImg, png)
    const now = Date.now()
    const IMG: number = (await db.insert(assets).values({ projectId: PID, kind: 'image', name: '闸针图', mime: 'image/png', width: 1, height: 1, relPath: relImg, tags: '[]', createdAt: now, updatedAt: now }).returning())[0]!.id

    const cfgLlm = await jreq('POST', '/api/v1/api-configs', { provider_key: 'openai_llm', service_type: 'llm', name: '闸针LLM', base_url: 'http://127.0.0.1:1/v1', api_key: 'probe-key', model: 'probe-chat-model', is_default: true })
    const CFG_LLM: number = cfgLlm.body?.config?.id
    const cfgAudio = await jreq('POST', '/api/v1/api-configs', { provider_key: 'aliyun_bailian_tts', service_type: 'audio', name: '闸针TTS', base_url: 'http://127.0.0.1:1/v1', api_key: 'probe-key', model: 'qwen-audio-3.1-tts-flash', extra: { voice: 'longanhuan_v3.1' } })
    const CFG_AUDIO: number = cfgAudio.body?.config?.id
    const cfgImage = await jreq('POST', '/api/v1/api-configs', { provider_key: 'openai_image', service_type: 'image', name: '闸针IMG', base_url: 'http://127.0.0.1:1/v1', api_key: 'probe-key', model: 'dall-e-probe' })
    check(!!CFG_LLM && !!CFG_AUDIO && cfgImage.status === 201, `离线实例三件套建好（llm #${CFG_LLM} ${cfgLlm.status} / audio #${CFG_AUDIO} / image ${cfgImage.status}）`)
    await jreq('PATCH', `/api/v1/projects/${PID}`, { settings: { image: { provider: 'openai_image', model: 'dall-e-probe' } } })
    env.llm.baseUrl = 'http://probe-llm.invalid/v1'
    env.llm.apiKey = 'probe-key'

    // 画布与节点（advice / prompt-expand 入口夹具）
    const cv = await jreq('POST', `/api/v1/projects/${PID}/canvases`, { name: '闸针画布' })
    const CV: number = cv.body?.canvas?.id
    const nd = await jreq('POST', `/api/v1/canvases/${CV}/nodes`, { kind: 'text', spec: { text: '窗边的猫' }, x: 0, y: 0 })
    const ND: number = nd.body?.node?.id
    check(!!CV && !!ND, `画布 #${CV} 与文本节点 #${ND} 建好`)
    // 空文本节点：同一路由里不出网的那条分支（闸位取证用）
    const ndEmpty = await jreq('POST', `/api/v1/canvases/${CV}/nodes`, { kind: 'text', spec: { text: '' }, x: 0, y: 120 })
    const ND_EMPTY: number = ndEmpty.body?.node?.id
    check(!!ND_EMPTY, `空文本节点 #${ND_EMPTY} 就绪（${ndEmpty.status}）`)

    // 已下线型号只能直插（新建端点自身先拒下线型号）：取证连通测试的目录判定先于预算闸
    const [retiredCfg] = await db.insert(apiConfigs).values({ providerKey: 'aliyun_bailian_tts', serviceType: 'audio', name: '闸针已下线型号', baseUrl: 'http://127.0.0.1:1/v1', apiKeyRef: 'local', model: 'qwen-tts', extra: '{}', pricing: '{}', createdAt: now, updatedAt: now }).returning()
    const CFG_RETIRED: number = retiredCfg!.id

    // 音色行（非退场型号；试听出网点在闸后）
    const [cloneRow] = await db
      .insert(voiceClones)
      .values({ name: '闸针音色', providerKey: 'aliyun_bailian_tts', model: 'probe-vc-model', voiceId: 'probe-voice', status: 'ready', meta: '{}', createdAt: now, updatedAt: now } as never)
      .returning()

    // ---- 耗尽态：全局总预算 1 元 + 既有花费 100 元（直插用量台账，夹具形态） ----
    await db.insert(usageRecords).values({ projectId: PID, kind: 'llm', quantity: 100, unit: 'tokens_in', cost: 100, provider: 'openai', model: 'probe-chat-model', createdAt: now })
    const putBudget = await jreq('PUT', '/api/v1/settings/budgets', { global: { total: 1 } })
    check(putBudget.status === 200, `预算写入成功（实得 ${putBudget.status}）`)

    const is409 = (r: { status: number; body: any }): boolean => r.status === 409 && r.body?.error?.code === BUDGET_CODE && String(r.body?.error?.message ?? '').includes('预算')
    const pin = async (label: string, fn: () => Promise<{ status: number; body: any }>, before: Snap, extra?: () => Promise<boolean>): Promise<void> => {
      const r = await fn()
      const after = await snapshot()
      check(is409(r), `${label}：耗尽态下 409 + ${BUDGET_CODE} + 人读文案（实得 ${r.status}/${r.body?.error?.code ?? ''}）`)
      check(after.usage === before.usage && after.tasks === before.tasks && after.assets === before.assets && after.memories === before.memories && after.egress === before.egress, `${label}：零出网且台账四表零新增（fetch ${before.egress}→${after.egress}，usage ${before.usage}→${after.usage}，tasks ${before.tasks}→${after.tasks}，assets ${before.assets}→${after.assets}，memories ${before.memories}→${after.memories}）`)
      if (extra) check(await extra(), `${label}：附加实体状态断言（原值/行态未变）`)
    }

    // ① 素材批量润色（项目域接线：闸带真实 projectId）
    {
      const before = await snapshot()
      await pin(
        '润色·项目实体',
        () => jreq('POST', '/api/v1/entities/polish', { ids: [E1] }),
        before,
        async () => {
          const r = await db.select({ appearance: characters.appearance }).from(characters).where(eq(characters.id, E1))
          return r[0]?.appearance === '白色短毛猫，蓝眼'
        },
      )
    }
    // ② 素材批量润色（全局域接线：无项目归属 → 只判全局档，不是放行）
    {
      const before = await snapshot()
      await pin('润色·全局实体（全局档兜底）', () => jreq('POST', '/api/v1/entities/polish', { ids: [E2] }), before)
    }
    // ③ 参考图批量生成：入队前闸（拒绝同步回发起方，且不留队列垃圾）
    {
      const before = await snapshot()
      await pin('参考图入队', () => jreq('POST', '/api/v1/entities/ref-gen', { project_id: PID, entity_ids: [E1], variants: 1 }), before)
    }
    // ④ 参考图执行期兜底闸：入队后、出图请求发出前预算被花光的窗口（任务行直插夹具 + 执行器真实路径）
    {
      const before = await snapshot()
      const gt = await seedRefTask(PID, E1)
      await runEntityRefTask(gt)
      const after = await snapshot()
      const trow = await db.select({ status: genTasks.status, errorMsg: genTasks.errorMsg }).from(genTasks).where(eq(genTasks.id, gt))
      check(trow[0]?.status === 'failed' && String(trow[0]?.errorMsg ?? '').includes('预算'), `参考图执行期兜底闸：任务落终态 failed 且留痕含预算文案（实得 ${trow[0]?.status}/${trow[0]?.errorMsg ?? ''}）`)
      check(after.usage === before.usage && after.assets === before.assets && after.egress === before.egress, `参考图执行期兜底闸：零出网、零产物、零用量（fetch ${before.egress}→${after.egress}，assets ${before.assets}→${after.assets}）`)
    }
    // ⑤ 一句话解析模型层（缺 episode_number 触发补全；闸在降级 try 之外，命中不被吞成备注）
    {
      const before = await snapshot()
      await pin('一句话解析·模型层', () => jreq('POST', `/api/v1/projects/${PID}/one-liner`, { text: '萌宝短剧成片' }), before)
    }
    // ⑥ 画风词提取（图片读取是本地活，闸挡在视觉补全之前）
    {
      const before = await snapshot()
      await pin('画风提取', () => jreq('POST', '/api/v1/style-presets/extract', { project_id: PID, asset_ids: [IMG] }), before)
    }
    // ⑦ 一致性评分（逐图评分调用计费；闸在消息装配完成后）
    {
      const before = await snapshot()
      await pin('一致性评分', () => jreq('POST', '/api/v1/eval/consistency/score', { project_id: PID, groups: [{ label: '组甲', asset_ids: [IMG] }] }), before)
    }
    // ⑧ 画布建议（摘要拼装零成本，闸挡在建议补全之前）
    {
      const before = await snapshot()
      await pin('画布建议', () => jreq('POST', `/api/v1/canvases/${CV}/advice`, {}), before)
    }
    // ⑨ 提示词扩写（读节点与拼文本免费，补全按 token 计费）
    {
      const before = await snapshot()
      await pin('提示词扩写', () => jreq('POST', `/api/v1/nodes/${ND}/prompt-expand`, {}), before)
    }
    // ⑩ 记忆摘要核心（显式动作与自动钩子共用的咽喉；无端点面 → 服务直调，钩子侧「不阻断」留痕由覆盖门禁静态钉）
    {
      const before = await snapshot()
      let code = ''
      try {
        await summarizeToMemory({ projectId: PID, level: 'project', sourceText: '闸针素材：一段剧情梗概文本。' })
      } catch (err) {
        code = String((err as { code?: string }).code ?? '')
      }
      const after = await snapshot()
      check(code === BUDGET_CODE, `记忆摘要核心：耗尽态抛 ${BUDGET_CODE}（实得 ${code || '未抛'}）`)
      check(after.egress === before.egress && after.memories === before.memories, `记忆摘要核心：零出网、零记忆写入（fetch ${before.egress}→${after.egress}，memories ${before.memories}→${after.memories}）`)
    }
    // ⑪ 供应商连通测试·llm 线（kit testConnection 的「最小生成」计费）
    {
      const before = await snapshot()
      await pin('连通测试·LLM', () => jreq('POST', `/api/v1/api-configs/${CFG_LLM}/test`), before)
    }
    // ⑫ 供应商连通测试·audio 线（synthSpeech('ping') 计费）
    {
      const before = await snapshot()
      await pin('连通测试·语音合成', () => jreq('POST', `/api/v1/api-configs/${CFG_AUDIO}/test`), before)
    }
    // ⑬ 音色试听（平台音色库无项目归属 → 全局档）
    {
      const before = await snapshot()
      await pin('音色试听', () => jreq('POST', `/api/v1/voice-clones/${cloneRow!.id}/test`, { text: '试听文本' }), before)
    }
    // ⑭ 音色克隆提交：现网唯一克隆供应商链路已停服 → 退场闸在前是产品裁定；
    //    本针取证「耗尽态同样零出网、且不会绕过退场闸把样本传出去」，预算分支闸序由覆盖门禁行号钉。
    {
      const before = await snapshot()
      const fd = new FormData()
      fd.append('name', '闸针克隆')
      fd.append('provider', 'aliyun_bailian_tts')
      fd.append('file', new Blob([new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0])], { type: 'audio/wav' }))
      const res = await app.request('/api/v1/voice-clones', { method: 'POST', body: fd })
      let json: any = null
      try {
        json = await res.json()
      } catch {
        /* ignore */
      }
      const after = await snapshot()
      check(res.status === 400 && json?.error?.code === 'clone_service_retired', `音色克隆提交：退场闸先于预算闸拒绝（既有产品裁定；实得 ${res.status}/${json?.error?.code ?? ''}）`)
      check(after.egress === before.egress, `音色克隆提交：样本零上传（fetch ${before.egress}→${after.egress}）`)
    }

    // ---- ④ 闸位取证：同一入口里本就不出网的分支，在耗尽态仍保持自身语义（闸不在路由开头） ----
    {
      const before = await snapshot()
      const r = await jreq('POST', `/api/v1/nodes/${ND_EMPTY}/prompt-expand`, {})
      const after = await snapshot()
      check(r.status === 400 && String(r.body?.error?.message ?? '').includes('内容为空'), `闸位·扩写空内容节点：耗尽态先给「内容为空」自身语义，不落预算 409（实得 ${r.status}/${r.body?.error?.code ?? ''}/${String(r.body?.error?.message ?? '').slice(0, 24)}）`)
      check(after.egress === before.egress, `闸位·扩写空内容节点：这条分支零出网（fetch ${before.egress}→${after.egress}）`)
    }
    {
      const before = await snapshot()
      const r = await withEnv('ONE_LINER_LLM', '0', () => jreq('POST', `/api/v1/projects/${PID}/one-liner`, { text: '萌宝短剧成片' }))
      const after = await snapshot()
      check(r.status === 200 && r.body?.llm?.used === false, `闸位·一句话解析（模型层关闭）：不调模型那条路径照常出结果（实得 ${r.status}/used=${r.body?.llm?.used}）`)
      check(after.egress === before.egress, `闸位·一句话解析（模型层关闭）：零出网（fetch ${before.egress}→${after.egress}）`)
    }
    {
      const before = await snapshot()
      const r = await jreq('POST', `/api/v1/api-configs/${CFG_RETIRED}/test`)
      const after = await snapshot()
      check(r.status === 400 && r.body?.error?.code === 'model_retired', `闸位·连通测试（已下线型号）：目录判定先拒并给出型号事实，不落预算 409（实得 ${r.status}/${r.body?.error?.code ?? ''}）`)
      check(after.egress === before.egress, `闸位·连通测试（已下线型号）：不给停服型号发探测请求（fetch ${before.egress}→${after.egress}）`)
    }

    // ---- ③ 档位口径：只配项目档 —— 带归属的按项目档拒，无归属的不吃别的项目档 ----
    const putProj = await jreq('PUT', '/api/v1/settings/budgets', { projects: { [String(PID)]: { total: 1 } } })
    const guardProj = await budgetGuard(PID)
    check(putProj.status === 200 && guardProj.configured === true && guardProj.scopes.join(',') === 'project_total', `只配项目档时该项目判定范围只剩项目档（写入 ${putProj.status}，范围 [${guardProj.scopes.join('、') || '无'}]）`)
    {
      const before = await snapshot()
      const r = await jreq('POST', '/api/v1/entities/polish', { ids: [E1] })
      const after = await snapshot()
      check(r.status === 409 && r.body?.error?.code === 'budget_total_exceeded' && String(r.body?.error?.message ?? '').includes('项目'), `带项目归属的接线按项目档拒（实得 ${r.status}/${r.body?.error?.code ?? ''}/${String(r.body?.error?.message ?? '').slice(0, 24)}）`)
      check(after.egress === before.egress, `项目档命中同样零出网（fetch ${before.egress}→${after.egress}）`)
    }
    const foreignScopePoints: Array<[string, () => Promise<Hit>]> = [
      ['全局素材润色', async () => hitOf(await jreq('POST', '/api/v1/entities/polish', { ids: [E2] }))],
      ['供应商连通测试', async () => hitOf(await jreq('POST', `/api/v1/api-configs/${CFG_LLM}/test`))],
      ['音色试听', async () => hitOf(await jreq('POST', `/api/v1/voice-clones/${cloneRow!.id}/test`, { text: '试听文本' }))],
    ]
    for (const [label, fire] of foreignScopePoints) {
      const before = await snapshot()
      const hit = await fire()
      const after = await snapshot()
      check(!hit.budget && after.egress > before.egress, `无项目归属的点只判全局档：别的项目档命中不牵连它，照常出网（${label}：${hit.detail}，fetch +${after.egress - before.egress}）`)
    }
    await waitRefGenIdle()

    // ---- 哨兵档口径：-1 是台账保留槽不是真实项目——手工写进配置的 "-1"/"0" 项目档不得参与无主判定 ----
    // 判别力：保留槽里先记一笔超档花费；若判定链把哨兵 id 当项目档，直调必被拒——不拒才证明正整数前提生效。
    await db.insert(usageRecords).values({ projectId: GLOBAL_ONLY_PROJECT_ID, kind: 'tts', quantity: 100, unit: 'char', cost: 100, provider: 'aliyun_bailian_tts', model: 'probe-vc-model', createdAt: now })
    const putSentinel = await jreq('PUT', '/api/v1/settings/budgets', { projects: { '-1': { total: 1 }, '0': { total: 1 } } })
    check(putSentinel.status === 200, `哨兵/脏键项目档写入（实得 ${putSentinel.status}）`)
    {
      const sentinel = await throwHit(() => assertBudgetAllows({ projectId: GLOBAL_ONLY_PROJECT_ID }))
      check(!sentinel.budget, `直调 projectId=-1：不被配置的 "-1" 项目档拦（保留槽花费只进全局合计；${sentinel.detail}）`)
      const zero = await throwHit(() => assertBudgetAllows({ projectId: 0 }))
      check(!zero.budget, `直调 projectId=0：脏键 "0" 项目档同样不参与（${zero.detail}）`)
      const before = await snapshot()
      const r = await jreq('POST', '/api/v1/entities/polish', { ids: [E2] })
      const after = await snapshot()
      const hit = hitOf(r)
      check(!hit.budget && after.egress > before.egress, `路由形态：全局实体润色不因 "-1"/"0" 脏档被牵连，放行到出网（${hit.detail}，fetch +${after.egress - before.egress}）`)
    }

    // ---- 放行边界口径（与 run 入口同源，钉住既有语义不改）：spent+est 严格大于 limit 才拦；省略 estimatedCost 按 0 计 ----
    // 此刻全局合计=200（项目 100 + 保留槽 100，全部放行态请求均未记账）。
    const putEq = await jreq('PUT', '/api/v1/settings/budgets', { global: { total: 200 } })
    {
      const before = await snapshot()
      const r = await jreq('POST', `/api/v1/nodes/${ND}/prompt-expand`, {})
      const after = await snapshot()
      const hit = hitOf(r)
      check(putEq.status === 200 && !hit.budget && after.egress > before.egress, `等于上限放行：spent==limit 且 est=0 不拦（判定不是 ≥；写入 ${putEq.status}，${hit.detail}，fetch +${after.egress - before.egress}）`)
    }
    const putOver = await jreq('PUT', '/api/v1/settings/budgets', { global: { total: 199 } })
    {
      const before = await snapshot()
      const r = await jreq('POST', `/api/v1/nodes/${ND}/prompt-expand`, {})
      const after = await snapshot()
      const hit = hitOf(r)
      check(putOver.status === 200 && hit.budget && after.egress === before.egress, `超出即拦：spent 比 limit 多 1 元落 409（判定是 >；写入 ${putOver.status}，${hit.detail}，fetch +${after.egress - before.egress}）`)
    }
    await waitRefGenIdle()

    // ---- ② 放行态（防恒拒）：每枚点两态都要有——未配置预算时同形请求必须走到真正出网那一步 ----
    const clear = await jreq('PUT', '/api/v1/settings/budgets', {})
    check(clear.status === 200, `预算清空（实得 ${clear.status}）`)
    const guardOff = await budgetGuard(PID)
    check(guardOff.configured === false && guardOff.scopes.length === 0, `清空后 budgetGuard(项目).configured 为假（实得 ${guardOff.configured}，范围 [${guardOff.scopes.join('、') || '无'}]）`)
    const points: Array<{ file: string; label: string; setup?: () => Promise<unknown>; fire: () => Promise<Hit>; settle?: () => Promise<void>; spend?: (b: Snap, a: Snap) => boolean }> = [
      { file: 'services/entity-polish.ts', label: '润色·项目实体', fire: async () => hitOf(await jreq('POST', '/api/v1/entities/polish', { ids: [E1] })) },
      { file: 'services/entity-polish.ts', label: '润色·全局实体', fire: async () => hitOf(await jreq('POST', '/api/v1/entities/polish', { ids: [E2] })) },
      {
        file: 'services/entity-refgen.ts',
        label: '参考图入队',
        fire: async () => hitOf(await jreq('POST', '/api/v1/entities/ref-gen', { project_id: PID, entity_ids: [E1], variants: 1 })),
        settle: () => waitRefGenIdle(),
        spend: (b, a) => a.tasks > b.tasks && a.egress > b.egress,
      },
      {
        file: 'services/entity-refgen.ts',
        label: '参考图执行期',
        setup: () => seedRefTask(PID, E1),
        fire: async () => {
          const id = await pendingRefTask()
          await runEntityRefTask(id)
          const row = (await db.select({ status: genTasks.status, errorMsg: genTasks.errorMsg }).from(genTasks).where(eq(genTasks.id, id)))[0]
          return { budget: row?.status === 'failed' && String(row?.errorMsg ?? '').includes('预算'), detail: `${row?.status}/${String(row?.errorMsg ?? '').slice(0, 32)}` }
        },
      },
      { file: 'services/one-liner.ts', label: '一句话解析·模型层', fire: async () => hitOf(await jreq('POST', `/api/v1/projects/${PID}/one-liner`, { text: '萌宝短剧成片' })) },
      { file: 'services/style-preset.ts', label: '画风提取', fire: async () => hitOf(await jreq('POST', '/api/v1/style-presets/extract', { project_id: PID, asset_ids: [IMG] })) },
      { file: 'services/eval-service.ts', label: '一致性评分', fire: async () => hitOf(await jreq('POST', '/api/v1/eval/consistency/score', { project_id: PID, groups: [{ label: '组甲', asset_ids: [IMG] }] })) },
      { file: 'services/creation/advice.ts', label: '画布建议', fire: async () => hitOf(await jreq('POST', `/api/v1/canvases/${CV}/advice`, {})) },
      { file: 'services/creation/ops.ts', label: '提示词扩写', fire: async () => hitOf(await jreq('POST', `/api/v1/nodes/${ND}/prompt-expand`, {})) },
      { file: 'services/memory-summary.ts', label: '记忆摘要核心', fire: () => throwHit(() => summarizeToMemory({ projectId: PID, level: 'project', sourceText: '闸针素材：一段剧情梗概文本。' })) },
      { file: 'routes/api-configs.ts', label: '连通测试·LLM', fire: async () => hitOf(await jreq('POST', `/api/v1/api-configs/${CFG_LLM}/test`)) },
      { file: 'routes/api-configs.ts', label: '连通测试·语音合成', fire: async () => hitOf(await jreq('POST', `/api/v1/api-configs/${CFG_AUDIO}/test`)) },
      { file: 'routes/voice-clones.ts', label: '音色试听', fire: async () => hitOf(await jreq('POST', `/api/v1/voice-clones/${cloneRow!.id}/test`, { text: '试听文本' })) },
    ]
    for (const p of points) {
      if (p.setup) await p.setup()
      const before = await snapshot()
      const hit = await p.fire()
      if (p.settle) await p.settle()
      const after = await snapshot()
      check(!hit.budget, `${p.file}｜${p.label}：未配置预算时不得拒绝（${hit.detail}）`)
      check(p.spend ? p.spend(before, after) : after.egress > before.egress, `${p.file}｜${p.label}：放行必须走到真正出网那一步（fetch +${after.egress - before.egress}，tasks +${after.tasks - before.tasks}）`)
    }

    check(
      egressUrls.length > 0 && egressUrls.every((u) => u.startsWith('http://127.0.0.1:1/') || u.startsWith('http://probe-llm.invalid/')),
      `全程出网目标只落在探针假地址（${egressUrls.length} 条；越界目标：${
        egressUrls
          .filter((u) => !u.startsWith('http://127.0.0.1:1/') && !u.startsWith('http://probe-llm.invalid/'))
          .slice(0, 2)
          .join('、') || '无'
      }）`,
    )
  } finally {
    globalThis.fetch = realFetch
    env.llm.baseUrl = ''
    env.llm.apiKey = ''
  }

  // ---- 9) 哨兵键不参与：判定 / 告警 / 护栏三面必须同源 ----
  {
    const { checkAlerts, checkBudget } = await import('../src/services/budget')
    const proj = await jreq('POST', '/api/v1/projects', { name: `哨兵键对账${Date.now()}` })
    const RP: number = proj.body?.project?.id ?? proj.body?.id
    check(typeof RP === 'number' && RP > 0, `三面同源的对照项目已建（id=${RP}）`)
    const putCfg = (cfg: unknown) => jreq('PUT', '/api/v1/budget', cfg)
    const usageRow = async (projectId: number, cost: number): Promise<void> => {
      await db.insert(usageRecords).values({ projectId, runId: null, stepId: null, taskId: null, assetId: null, kind: 'llm', provider: 'probe', model: 'probe-llm', quantity: 1, unit: 'tokens_in', unitPrice: cost, cost, currency: 'CNY', meta: '{}', createdAt: Date.now() })
    }
    const alertCount = async (scope: string, scopeId: number | null): Promise<number> =>
      (
        await db
          .select()
          .from(budgetAlerts)
          .where(and(eq(budgetAlerts.scope, scope), scopeId === null ? isNull(budgetAlerts.scopeId) : eq(budgetAlerts.scopeId, scopeId)))
      ).length

    // 脏键轮：保留槽与 0 这类键配了预算，三个面都不许把它当项目
    await putCfg({ projects: { [String(GLOBAL_ONLY_PROJECT_ID)]: { monthly: 1, total: 1 }, '0': { monthly: 1 } } })
    await usageRow(GLOBAL_ONLY_PROJECT_ID, 0.9)
    await checkAlerts({ projectId: GLOBAL_ONLY_PROJECT_ID })
    check((await alertCount('project', GLOBAL_ONLY_PROJECT_ID)) === 0, `告警面不把保留槽当项目（projects["-1"] 已配上限、槽内花费 0.9/1 也够触阈，实写项目告警 ${await alertCount('project', GLOBAL_ONLY_PROJECT_ID)} 条）`)
    const dirtyGuard = await budgetGuard(GLOBAL_ONLY_PROJECT_ID)
    check(dirtyGuard.configured === false && dirtyGuard.scopes.length === 0, `护栏清单不把哨兵键算成生效上限（scopes=${dirtyGuard.scopes.join('、') || '空'}）`)
    check((await checkBudget({ projectId: GLOBAL_ONLY_PROJECT_ID, estimatedCost: 0 })) === null, '判定面不把哨兵键当项目档（无主出网只剩全局档，全局未配即放行）')

    // 正例对照：同一份配置换成真实项目 id，三面必须照常命中——否则上面三条是恒真的
    await putCfg({ projects: { [String(RP)]: { total: 1 } } })
    await usageRow(RP, 0.9)
    const realGuard = await budgetGuard(RP)
    check(realGuard.configured === true && realGuard.scopes.includes('project_total'), `真实项目档照样进护栏清单（scopes=${realGuard.scopes.join('、') || '空'}）`)
    const realHit = await checkBudget({ projectId: RP, estimatedCost: 5 })
    check(realHit?.code === 'budget_total_exceeded', `真实项目档照样拦截（${realHit?.code ?? '未命中'}）`)
    await checkAlerts({ projectId: RP })
    check((await alertCount('project', RP)) === 1, `真实项目档照样告警（项目告警 ${await alertCount('project', RP)} 条）`)

    // 保留槽花费必须计入全局判定（记了账就不会因没有项目而隐身）
    await putCfg({ global: { total: 1 } })
    const globalHit = await checkBudget({ projectId: RP, estimatedCost: 0 })
    check(globalHit?.code === 'budget_global_total_exceeded', `保留槽花费计入全局总额判定（${globalHit?.code ?? '未命中'}）`)
    const orphanHit = await checkBudget({ projectId: GLOBAL_ONLY_PROJECT_ID, estimatedCost: 0 })
    check(orphanHit?.code === 'budget_global_total_exceeded', `无主出网同样被全局总额拦住（${orphanHit?.code ?? '未命中'}）`)

    // 反向：全局花费不许替某个项目买单——项目档只按自己的桶判定
    await putCfg({ projects: { [String(RP)]: { total: 100 } } })
    check((await checkBudget({ projectId: RP, estimatedCost: 0 })) === null, `项目档不被保留槽/其它桶花费误伤（项目已用 0.9 / 上限 100 → 放行）`)

    // ---- 10) 保留槽在只读面显形：不再是任何编号项目，但花费看得见 ----
    const cb = await jreq('GET', `/api/v1/stats/cost-breakdown?from=${Date.now() - 120_000}`)
    const byProj: Array<{ key: string; cost: number; unattributed?: boolean }> = cb.body?.byProject?.items ?? []
    const orphanItem = byProj.find((it) => it.key === String(GLOBAL_ONLY_PROJECT_ID))
    const realItem = byProj.find((it) => it.key === String(RP))
    check(cb.status === 200 && !!orphanItem && orphanItem.unattributed === true, `成本分解的项目维度把保留槽标为无项目归属（HTTP ${cb.status}，标记=${orphanItem?.unattributed}）`)
    check(!!realItem && realItem.unattributed === false, `真实项目桶不带无主标记（${realItem?.key ?? '缺行'} → ${realItem?.unattributed}）`)
    check(!!orphanItem && orphanItem.cost >= 0.9, `保留槽金额照常出现在只读面（${orphanItem?.cost ?? '缺行'} 元）`)

    const orphanCost = orphanItem?.cost ?? 0
    const totalsCost = Number(cb.body?.byProject?.totals?.cost ?? 0)
    check(totalsCost >= orphanCost && totalsCost >= Number(realItem?.cost ?? 0), `保留槽金额计入项目维度合计（合计 ${totalsCost} ≥ 无主 ${orphanCost} + 项目 ${realItem?.cost ?? 0}）`)

    // —— 成本行带名（真实 HTTP 出口）：draft 影子项目被清单接口隐藏，但成本行必须出真名 ——
    // 夹具直插终态（draft 是立项链的库内形状，清单闸按设计不放行 POST 造它）；被测动作（GET cost-breakdown）走真实端点。
    const { projects: projTable } = await import('../src/db/schema')
    const draftName = `成本带名影子${Date.now()}`
    const pidD = (await db.insert(projTable).values({ name: draftName, genre: 'other', templateKey: 'probe-budget-plain', settings: '{}', tags: '[]', status: 'draft', createdAt: Date.now(), updatedAt: Date.now() }).returning())[0]!.id
    await usageRow(pidD, 0.7)
    const cbNamed = await jreq('GET', `/api/v1/stats/cost-breakdown?from=${Date.now() - 120_000}`)
    const namedItem = (cbNamed.body?.byProject?.items ?? []).find((it: { key: string }) => String(it.key) === String(pidD))
    check(cbNamed.status === 200 && !!namedItem && namedItem.projectName === draftName && namedItem.unattributed === false, `cost-breakdown 按项目行自带项目名：draft 影子项目也出真名（HTTP ${cbNamed.status}，实得 projectName=${JSON.stringify(namedItem?.projectName ?? null)} / unattributed=${namedItem?.unattributed}）`)
    const visibleList = await jreq('GET', '/api/v1/projects')
    check(!(visibleList.body?.items ?? []).some((p: { id: number }) => p.id === pidD), '带名增强没有松动清单闸：draft 仍不出项目列表（active|archived 面查无此 id）')
    // 反证：行键在 projects 表查无此行时出口必须给 null（不是缺字段/空串），界面优先级链据此才允许走下一档
    await db.delete(projTable).where(eq(projTable.id, pidD))
    const cbGone = await jreq('GET', `/api/v1/stats/cost-breakdown?from=${Date.now() - 120_000}`)
    const goneItem = (cbGone.body?.byProject?.items ?? []).find((it: { key: string }) => String(it.key) === String(pidD))
    check(!!goneItem && goneItem.projectName === null, `查无此项目的行键 projectName 为 null 而非缺字段/空串（实得 ${JSON.stringify(goneItem?.projectName)}）`)

    await putCfg({ projects: { [String(GLOBAL_ONLY_PROJECT_ID)]: { total: 100 } } })
    const ov = await jreq('GET', '/api/v1/budget')
    const ovOrphan = (ov.body?.projects ?? []).find((p: { projectId: number }) => p.projectId === GLOBAL_ONLY_PROJECT_ID)
    check(ov.status === 200 && !!ovOrphan && ovOrphan.total.spent >= 0.9, `预算概览按哨兵键回报保留槽花费（HTTP ${ov.status}，spent=${ovOrphan?.total?.spent ?? '缺行'}）`)

    const webScope = readFileSync(join(REPO_ROOT, 'apps', 'web', 'src', 'lib', 'usage-scope.ts'), 'utf8')
    const webValue = /export const RESERVED_USAGE_PROJECT_ID = (-?\d+)/.exec(webScope)?.[1]
    check(webValue === String(GLOBAL_ONLY_PROJECT_ID), `界面侧哨兵键与服务端同值（web=${webValue ?? '未声明'} / server=${GLOBAL_ONLY_PROJECT_ID}）`)
    const costPanel = readFileSync(join(REPO_ROOT, 'apps', 'web', 'src', 'views', 'stats', 'CostPanel.vue'), 'utf8')
    const budgetLogic = readFileSync(join(REPO_ROOT, 'apps', 'web', 'src', 'views', 'stats', 'use-budget-panel.ts'), 'utf8')
    check(costPanel.includes("from '../../lib/usage-scope'") && budgetLogic.includes("from '../../lib/usage-scope'"), '两个面板都从同一模块取归属标签（不各写一份文案）')
    check(!costPanel.includes('项目 #{{') && !costPanel.includes('byProject.items.length'), '成本面板不再自行拼「项目 #<键>」或把无主桶计入项目数')
    check(budgetLogic.includes('isUnattributedUsage'), '预算面板的项目名解析走同一判定（哨兵键渲染成标签而非负编号）')
    check(/projectUsageLabel\([\s\S]{0,140}projectNames/.test(costPanel) && /projectApi/.test(costPanel), '成本面板的项目行把项目清单里的名称交给标签真源（名称不在面板里另拼一份，也不固定用编号显示真实项目）')
    check(/pickUsageProjectName\(\s*it\.projectName\s*,/.test(costPanel), '成本面板的名称链把服务端行的 projectName 放在第一优先位（draft 项目靠它出真名，不只靠清单映射）')
  }

  console.log(`\n合计（耗尽态每枚点拒绝取证 + 档位口径 + 闸位取证 + 放行态每枚点出网取证 + 哨兵键三面同源 + 保留槽只读面显形）：passed=${checker.passed} failed=${checker.failed}`)
  envCleanup()
  process.exit(checker.failed ? 1 : 0)
}

main().catch((err) => {
  console.error('探针自身异常：', err)
  process.exit(1)
})
