/**
 * 探针（轻松创作第四批：成品品牌贯通——水印/片头尾/字幕样式）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m45.ts [--section=gate|preflight|confirm]
 *
 * 隔离策略：isolatedEnv('m45') 一次性临时目录（独立 studio.db + workspace），必须在任何 src import 前调用。
 * 模板目录只读拷贝进隔离区（批准链退场后出厂盘已无 easy-*，本探针的模板判定全部走内存真源，不依赖 easy 文件落盘），prompts 走 junction 桥接。
 * 零网络、零付费：fetch 全阻断，只放行 seedEndpoints 的假 LLM 端点（/chat/completions）；
 * 媒体调用计数断言 =0（品牌叠加是合成期 ffmpeg 处理，开关任何取值都不得起生成）。engine.startRun / isRunning 全程 stub。
 *
 * 品牌夹具：字幕样式配置（sanitizeSubtitleStyle 纯配置即产出非空 brand，无需文件系统/资产），
 * 是驱动 brandSummary / resolveBrandConfig 的最低耦合夹具；水印槽缺位 → 摘要 watermark=false（不夸大）。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { cpSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, REPO_ROOT, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup, tmp } = isolatedEnv('m45', { bridge: ['prompts'] })
cpSync(join(REPO_ROOT, 'workspace', 'templates'), join(tmp, 'workspace', 'templates'), { recursive: true })
process.env.PROBE_M45_KEY = 'probe-offline-secret-key-45a1'

const SECTIONS = ['gate', 'preflight', 'confirm'] as const

// 符号名一律按拼接书写：改名保留同样判红，且字面量不会在按名扫描里被当成在册导出。
// 其中一组是旧版批准链写侧的请求体契约——路由整批 410 退场后，历史留痕按落库 JSON 直读，
// 不经请求体 schema 校验，因此契约本体也不留（连同候选步白名单对外导出的口子一起收掉）。
// 「规划期决策落库」整件也已删除：新对话工作区每轮直接起 run，结构闸与落库助手、以及那条整体回退开关
// 的 env 键都没有触发者了（历史决策行的两态回显由预检探针按落库口径继续钉住）。
// 交付/失败落账写口与它的盖戳钩子同批删除：交付落账只剩自愈再入一条写面，
// 首帧交付写口、失败留痕写口、规划轮盖戳钩子都无触发者（前端同名 onRunCreated 是另一个符号，不进本针）。
// 另有三只旧读侧/工具件：数组契约的列表包装（界面改吃分页入口）、参考内容摘要（附件登记已带同一份摘要）、
// 角色附加调度闸谓词（读取者随路由提示词渲染退场，探针侧改为自带副本）。
// 立项信息整块（载体字典与长度上限、严格形与容错形、派生/归一/提示注入/备注渲染）连同老的两形回复契约
// 与它的解析器也一并删除：新对话工作区的项目行按内容自建，那条建议既无写侧也无读侧；
// 回复结构契约由 Agent 三形那一份独担。末尾三只是没有任何消费者的导出类型别名（对应 schema 值本身仍在用）。
// 规划进度的内存旁信道整模块也删了：写侧（阶段登记与收尾）随同步规划调用退场后，读侧只剩一条恒为 null 的取值，
// 界面也从没渲染过这个字段——留着空转的读臂只会让人以为进度还在。
// 「项目未删除才允许新增制作」那道校验同批删除：它的调用者是规划写侧与执行决策落库，两者都已退场。
// 末尾两只是旧版轻松创作的风格预设绑定写侧（模块导出与它的绑定上限常量）：入参里那条承载字段随批准链
// 一起退场后，全仓再没有生产者，界面改走项目表单直接写设置键，出图侧的读臂不受影响。
const ORPHAN_SYMBOLS = ['rePin' + 'Endpoint', 'recipe' + 'HashOf', 'remaining' + 'Cost', 'Retry' + 'Link', 'retryCreation' + 'Schema',
  'confirmation' + 'Schema', 'recompose' + 'Schema', 'createSession' + 'Schema', 'message' + 'Schema', 'message' + 'Fingerprint',
  'ref' + 'BindSchema', 'music' + 'BindSchema', 'Ref' + 'Bind', 'CREATION_' + 'CANDIDATE_STEPS',
  'preflight' + 'Decision', 'persistRoute' + 'Decision', 'readyStatus' + 'FromPreflight', 'agentMode' + 'Enabled',
  'Decision' + 'Preflight', 'entry' + 'Fresh', 'insertHandoff' + 'IfChanged', 'Creation' + 'Tx', 'CREATION_' + 'AGENT_MODE',
  'persist' + 'AgentDelivery', 'bindPlanning' + 'SessionRun', 'persistAgentLoop' + 'Failure',
  'AgentPlanning' + 'DeliveryInput', 'AgentPlanning' + 'FailureInput', 'DIRECT_EXECUTION_' + 'SYSTEM_MESSAGE',
  'list' + 'CreationSessions', 'ref' + 'ContentHash', 'has' + 'ExtraGate',
  'planning' + 'ReplySchema', 'parsePlanning' + 'Reply', 'Planning' + 'Reply',
  'projectMeta' + 'Schema', 'projectMeta' + 'InputSchema', 'Project' + 'MetaInput', 'Project' + 'Meta',
  'sanitizeProject' + 'Meta', 'deriveProject' + 'Meta', 'projectMeta' + 'Prompt', 'renderMeta' + 'Notes',
  'projectGenre' + 'Label', 'Project' + 'Genre', 'PROJECT_GENRE_' + 'VALUES',
  'PROJECT_' + 'NAME_MAX', 'PROJECT_' + 'BRIEF_MAX', 'PROJECT_' + 'TAG_MAX', 'PROJECT_TAG_' + 'COUNT_MAX',
  'RefsAnalysis' + 'Entry', 'ImageAnalysis' + 'Entry', 'Creation' + 'Aspect',
  'planning' + 'Progress', 'beginPlanning' + 'Progress', 'endPlanning' + 'Progress',
  'setPlanning' + 'Phase', 'Planning' + 'Phase', 'active' + 'Project',
  'applyCreation' + 'Presets', 'MAX_STYLE_' + 'PRESET_BIND']

function appSourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name === 'coverage') continue
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...appSourceFiles(p))
    else if (e.isFile() && /\.(ts|tsx|vue|js|mjs|cjs|json)$/.test(e.name)) out.push(p)
  }
  return out
}

/** 3 镜 × 10 秒 = 30 秒（与此前同夹具，最小化漂移） */
function makePlan(mode: 'dynamic' | 'slideshow') {
  return {
    title: '咖啡冲煮三分钟', summary: '用三段讲清风味来源', genre: 'science' as const, duration: 30,
    aspectRatio: '9:16' as const, language: 'zh-CN' as const, mode, style: '轻松科普',
    script: '豆子决定风味。\n水温影响萃取。\n研磨匹配时间。',
    lines: [
      { id: 'l1', text: '豆子决定风味' },
      { id: 'l2', text: '水温影响萃取' },
      { id: 'l3', text: '研磨匹配时间' },
    ],
    shots: [
      { id: 's1', duration: 10, image_prompt: '咖啡豆特写', motion_prompt: '缓慢推近', lines: ['l1'] },
      { id: 's2', duration: 10, image_prompt: '手冲注水', motion_prompt: '水流环绕', lines: ['l2'] },
      { id: 's3', duration: 10, image_prompt: '研磨刻度', motion_prompt: '镜头下移', lines: ['l3'] },
    ],
  }
}

const ALIYUN = { providerKey: 'aliyun_bailian_video', model: 'Wan3.0-I2V' }

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-m45')
  const checker: Checker = makeChecker(log)
  const check = checker.check
  const originalFetch = globalThis.fetch

  let mediaCalls = 0
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (!url.startsWith('http://localhost:0/offline')) { mediaCalls += 1; throw new Error('探针禁止外部网络') }
    if (!url.includes('/chat/completions')) { mediaCalls += 1; throw new Error('M45 写路径不得直接调媒体生成') }
    void init
    return Response.json({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 30, total_tokens: 50 } })
  }
  // engine.startRun 全程 stub；isRunning → false（confirm 落 queued run，retry 需 !isRunning）
  const { engine } = await import('../src/pipeline/engine')
  engine.startRun = ((runId: number) => { void runId; return 'started' }) as typeof engine.startRun
  engine.isRunning = (() => false) as typeof engine.isRunning

  const mkProject = async (name: string, settingsJson = '{}'): Promise<number> => {
    const { initDb, db } = await import('../src/db')
    const { projects } = await import('../src/db/schema')
    await initDb()
    const t = Date.now()
    return (await db.insert(projects).values({ name, genre: 'talking_head', templateKey: 'easy-video', status: 'draft', settings: settingsJson, tags: '[]', createdAt: t, updatedAt: t }).returning())[0]!.id
  }

  type VideoSeed = { providerKey: string; model: string; extra?: Record<string, unknown> }
  const seedEndpoints = async (video: VideoSeed = ALIYUN): Promise<void> => {
    const { initDb, db } = await import('../src/db')
    await initDb()
    const { apiConfigs } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    for (const kind of ['llm', 'audio', 'image', 'video'] as const) await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, kind))
    const t = Date.now()
    const insert = (v: Record<string, unknown>): Promise<unknown> => db.insert(apiConfigs).values({ name: String(v.name), providerKey: v.providerKey, serviceType: v.serviceType, apiKeyRef: 'env:PROBE_M45_KEY', baseUrl: 'http://localhost:0/offline', model: v.model, extra: JSON.stringify(v.extra ?? {}), pricing: String(v.pricing ?? '{}'), isActive: 1, isDefault: 1, priority: 0, createdAt: t, updatedAt: t } as never)
    await insert({ name: 'llm', providerKey: 'deepseek_llm', serviceType: 'llm', model: 'probe-llm', pricing: '{"tokens_in":2,"tokens_out":8}' })
    await insert({ name: 'audio', providerKey: 'openai_audio', serviceType: 'audio', model: 'probe-tts', extra: { voice: 'alloy' }, pricing: '{"char":0.1}' })
    await insert({ name: 'image', providerKey: 'openai_image', serviceType: 'image', model: 'probe-img', pricing: '{"image":0.1}' })
    await insert({ name: 'video', serviceType: 'video', pricing: '{"second":0.1}', ...video })
  }

  const BRAND_SUBTITLE = JSON.stringify({ brand: { subtitle: { font: 'ProbeSerif', color: '#00FF00' } } })

  /** 旁路 LLM 直建「待确认」会话（与此前同口径）；branded 时项目 settings 挂字幕样式品牌 */
  const makeReadySession = async (mode: 'dynamic' | 'slideshow', opts?: { branded?: boolean }) => {
    const { db } = await import('../src/db')
    const { creationSessions } = await import('../src/db/schema')
    const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
    const { hashJson } = await import('../src/hash')
    const { preflightPlan } = await import('../src/services/creation-chat/preflight')
    const projectId = await mkProject(`probe-m45-${mode}-${Date.now()}`, opts?.branded ? BRAND_SUBTITLE : '{}')
    const plan = creationPlanSchema.parse(makePlan(mode))
    const pf = await preflightPlan(projectId, plan)
    const t = Date.now()
    const [s] = await db.insert(creationSessions).values({
      projectId, requestKey: `m45ready${mode}${t}`, status: pf.ready ? 'ready' : 'draft', plan: JSON.stringify(plan),
      planRevision: 1, planHash: pf.execution ? hashJson({ plan, execution: pf.execution }) : null, preflight: JSON.stringify(pf), runHistory: '[]', createdAt: t, updatedAt: t,
    }).returning()
    return { projectId, sessionId: s!.id, plan, pf }
  }

  const sessRow = async (id: number) => {
    const { db } = await import('../src/db')
    const { creationSessions } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    return (await db.select().from(creationSessions).where(eq(creationSessions.id, id)))[0]!
  }

  const runners: Record<string, () => Promise<void>> = {
    // ============ gate：模板集合 / _compose 解析 / 门真值表 / resolveBrandConfig 真值 ============
    gate: async () => {
      const { isCreationTemplate } = await import('../src/services/creation-chat/recipe')
      const { readComposeConfig } = await import('../src/services/compose-config')
      const { resolveBrandConfig } = await import('../src/services/brand-config')
      await seedEndpoints()
      check(isCreationTemplate('easy-video') && isCreationTemplate('easy-video-review') && isCreationTemplate('easy-dialogue'), '轻松创作模板集合命中（对话内部模板判定的真源）')
      check(!isCreationTemplate('talking-head') && !isCreationTemplate('short-video'), '非创建模板键不在集合内')

      // 字幕烧录开关解析（缺省=烧录，不误判为关）
      check(readComposeConfig(null).subtitleBurn === undefined, '空 input → subtitleBurn=undefined（缺省烧录，不误判为关）')
      check(readComposeConfig('{"_compose":{"subtitleBurn":false}}').subtitleBurn === false, '解析 _compose.subtitleBurn=false（关字幕烧录）')
      check(readComposeConfig('{"_compose":{"subtitleBurn":true}}').subtitleBurn === true, '解析 _compose.subtitleBurn=true')
      const bothSub = readComposeConfig('{"_compose":{"brand":{"subtitle":{"color":"#FFFFFF"}},"subtitleBurn":false}}')
      check(bothSub.subtitleBurn === false && bothSub.brand?.subtitle?.color === '#FFFFFF', 'brand（对象覆盖）与 subtitleBurn（有无硬字幕）同级不同键，无碰撞')
      check(readComposeConfig(null).brand === undefined, '空 input → brand 缺位（不误判成已覆盖）')
      check(readComposeConfig('{"_compose":{"brand":{"subtitle":{"color":"#FFFFFF"}}}}').brand?.subtitle?.color === '#FFFFFF', '解析 _compose.brand 对象覆盖')

      // 烧录门真值表：burn = srtExists && subtitleBurn !== false（ffmpeg-merge index.ts L423 同口径）
      const burn = (srtExists: boolean, subtitleBurn: boolean | undefined): boolean => srtExists && subtitleBurn !== false
      check(burn(true, undefined) === true, '缺省 subtitleBurn → 烧录（现状逐字节不变）')
      check(burn(true, false) === false, 'subtitleBurn=false → 不烧（srtAbs 置空，无 subtitles 滤镜）')
      check(burn(false, undefined) === false, '无 SRT 资产 → 无从烧录（与开关无关）')

      const brandless = await mkProject('m45-gate-brandless')
      const rb0 = await resolveBrandConfig(brandless, null)
      check(Object.keys(rb0).length === 1 && rb0.compliance?.enabled === true && !rb0.subtitle && !rb0.watermark, '项目+平台均未配 → 仅 compliance 槽默认开（M66 隐式合规；字幕/水印槽缺省不变）')
      const branded = await mkProject('m45-gate-branded', BRAND_SUBTITLE)
      const rb = await resolveBrandConfig(branded, null)
      check(!!rb.subtitle && rb.subtitle?.font === 'ProbeSerif' && !rb.watermark, '字幕样式配置（纯配置无文件）→ 非空 brand；未配水印槽缺位')
      check(mediaCalls === 0, 'gate 节零媒体调用')
    },

    // ============ preflight：brandSummary 槽位透出 / 仅顶层不改 planHash ============
    preflight: async () => {
      const { preflightPlan } = await import('../src/services/creation-chat/preflight')
      const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
      const { hashJson } = await import('../src/hash')
      await seedEndpoints()
      const plan = creationPlanSchema.parse(makePlan('dynamic'))
      const pA = await mkProject('m45-pf-brandless')
      const pB = await mkProject('m45-pf-branded', BRAND_SUBTITLE)
      const pfA = await preflightPlan(pA, plan)
      const pfB = await preflightPlan(pB, plan)
      check(pfA.ready && pfB.ready && !!pfA.execution && !!pfB.execution, '两项目预检均就绪（brandSummary 独立于 ready，异常不左摇预检）')
      check(pfA.brandSummary?.available === false, '未配品牌 → available=false（确认卡不渲染开关，逐字节不变）')
      check(pfB.brandSummary?.available === true && pfB.brandSummary?.subtitle === true && pfB.brandSummary?.watermark === false, '配字幕 → available=true 且槽位如实（水印缺位 false，不夸大）')
      check(hashJson({ plan, execution: pfA.execution }) === hashJson({ plan, execution: pfB.execution }), 'brandSummary 仅顶层透出 → execution 与 planHash 逐字节不变')
      check(mediaCalls === 0, 'preflight 节零媒体调用')
    },

    // ============ confirm：easy 批准链写侧已切断，历史会话确认/续跑统一 410；写侧请求体契约不保留 ============
    confirm: async () => {
      const { app } = await import('../src/app')
      await seedEndpoints()

      const d = await makeReadySession('dynamic', { branded: true })
      const s = await sessRow(d.sessionId)
      // 服务层确认/续跑腿已随批准链删除（无可调实现），退场承诺只在下面的真实 HTTP 腿上断。
      const httpConfirm = await app.request(`/api/v1/creation-sessions/${d.sessionId}/confirm`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ planRevision: s.planRevision, planHash: s.planHash, idempotencyKey: 'm45-http', acceptUnpriced: false, brandApply: false }) })
      const httpConfirmBody = (await httpConfirm.json()) as { error?: { code?: string; message?: string } }
      check(httpConfirm.status === 410 && httpConfirmBody.error?.code === 'easy_retired' && (httpConfirmBody.error?.message ?? '').includes('轻松创作批准链已下线'), '确认路由透出 410 easy_retired（不落 503/500）')

      // 历史 easy run 断点续跑：专业端路由按链标记委派会话 retryCreation，批准链退场后应统一 410，既不落 409 核验引导也不真续引擎
      const resumeProject = await mkProject(`m45-resume-${Date.now()}`)
      const { db } = await import('../src/db')
      const { pipelineRuns, creationSessions } = await import('../src/db/schema')
      const resumeNow = Date.now()
      const [histRun] = await db.insert(pipelineRuns).values({ projectId: resumeProject, templateKey: 'easy-video', chainKind: 'easy', status: 'failed', input: '{}', startedAt: resumeNow, createdAt: resumeNow, updatedAt: resumeNow }).returning()
      await db.insert(creationSessions).values({ projectId: resumeProject, requestKey: `m45-resume-${resumeNow}`, status: 'started', runId: histRun!.id, createdAt: resumeNow, updatedAt: resumeNow }).returning()
      const httpResume = await app.request(`/api/v1/runs/${histRun!.id}/resume`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      const httpResumeBody = (await httpResume.json()) as { error?: { code?: string; message?: string } }
      check(httpResume.status === 410 && httpResumeBody.error?.code === 'easy_retired' && (httpResumeBody.error?.message ?? '').includes('仅可查看历史产物'), '历史 easy run 续跑路由统一退场：410 easy_retired（不落 409 核验引导、不触发任何续跑生成）')

      // 确认卡与重合成的请求体契约（缺省 brandApply/subtitleBurn=true、.strict() 拒未知键那批断言）随写侧一起删除：
      // 能把它们喂进去的入口只有上面这两条已 410 的路由，历史 run 的品牌/字幕取值直读落库的 _compose，不经请求体校验。
      // 导出面消失由本节的孤儿符号全仓零命中针看守，不在此另立断言。
      check(mediaCalls === 0, 'confirm 节零媒体调用（退场拒绝不触发任何生成）')

      // 退场收口静态针：retryCreation 在 410 抛错后无任何可达语句，孤儿件与相关符号全仓 apps/ 零命中
      const executionSrc = readFileSync(join(REPO_ROOT, 'apps', 'server', 'src', 'services', 'creation-chat', 'execution.ts'), 'utf8')
      const fnStart = executionSrc.indexOf('export async function retryCreation(')
      const throwText = "throw new CreationError('easy_retired', '轻松创作批准链已下线，仅可查看历史产物', 410)"
      const throwIdx = fnStart >= 0 ? executionSrc.indexOf(throwText, fnStart) : -1
      const nextNonEmpty = throwIdx >= 0
        ? executionSrc.slice(throwIdx + throwText.length).split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() ?? ''
        : ''
      check(fnStart >= 0 && throwIdx > fnStart && nextNonEmpty === '}', 'retryCreation 在 410 退场抛错之后无可达语句（不可达实现已纯删除）')
      const orphanHits: string[] = []
      for (const file of appSourceFiles(join(REPO_ROOT, 'apps'))) {
        const text = readFileSync(file, 'utf8')
        for (const token of ORPHAN_SYMBOLS) {
          if (new RegExp(`\\b${token}\\b`).test(text)) orphanHits.push(`${file.replace(/\\/g, '/').slice(REPO_ROOT.length + 1)}@${token}`)
        }
      }
      check(orphanHits.length === 0, `${ORPHAN_SYMBOLS.length} 个孤儿件在全仓 apps/ 零命中（命中：${orphanHits.join('、') || '无'}）`)
      // 路由侧收口：easy 分支只委派退场入口、零成功回执。若将来给 retryCreation 加回可达实现，
      // 本分支仍不得落到通用 resume——那会把已拿到外部 taskId 的在途任务归零重投。
      const runsSrc = readFileSync(join(REPO_ROOT, 'apps', 'server', 'src', 'routes', 'runs.ts'), 'utf8')
      const easyAt = runsSrc.indexOf('if (isEasyChainRun(src)) {')
      const easyEnd = easyAt < 0 ? -1 : easyAt + runsSrc.slice(easyAt).search(/\r?\n {2}\}/)
      const easyBranch = easyEnd > easyAt ? runsSrc.slice(easyAt, easyEnd) : ''
      check(easyBranch.includes('await retryCreation(s.id)'), '历史 easy run 分支委派会话退场入口（拒绝句子不在路由里另写一套）')
      check(!!easyBranch && !easyBranch.includes('c.json') && !easyBranch.includes('claimRunForResume'), 'easy 分支零成功回执、不触达续跑写入（不会落入通用 resume）')
      const executionLines = executionSrc.split(/\r?\n/).length - 1
      check(executionLines < 20, `execution.ts 只剩退场桩、须保持桩形态（行数上限 20，实得 ${executionLines}）`)
    },
  }

  await runSections({ log, title: 'M45', checker, sections: SECTIONS, runners, cleanup: () => { globalThis.fetch = originalFetch; envCleanup() } })
}
void main()
