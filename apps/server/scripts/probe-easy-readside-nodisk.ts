/**
 * 历史轻松创作模板退场后的读侧去盘化探针（零付费、离线、隔离工作区，真实 HTTP 端点）。
 *
 * 覆盖行为：
 *   - 隔离工作区不含已退场模板的 YAML 时，两条历史 easy run 的运行详情、会话投影与诊断、合成配置、
 *     字幕读模型、返修能力与预览等读端点均正常返回，不因模板文件缺失而炸栈；
 *   - 历史 easy run 的审阅批准一律 410 easy_retired（批准链写侧已随链身份退场），且这枚拒绝发生在
 *     读模板文件、核验批准快照与触达引擎之前——磁盘上有无模板文件、内容与快照一致还是被改写或损坏，
 *     都不改变响应，也不把退场拒绝吞成 5xx；
 *   - 批准快照核验闸与损坏模板的解析异常仍按原业务语义上抛（直接调用断言钉住，不因批准退场而被拆除）；
 *   - 运行级闸门路由与引擎动作派发入口对 easy 链一律用同一句退场文案拒绝；route 链的运行级批准不受该闸影响；
 *   - 出厂盘（workspace/templates）已无退场三键的 YAML，读侧任何环节不得依赖其存在。
 *
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { EASY_FIXTURE_TEXT, easyFixtureTemplate, stageEasyFixtures } from './probes/easy-fixture'
import { isolatedEnv, makeChecker, REPO_ROOT, runSections } from './probe-lib'
import type { CreationPlan } from '../src/services/creation-chat/contract'
import type { Template } from '../src/pipeline/types'

const RETIRED_KEYS = ['easy-video', 'easy-dialogue', 'easy-video-review'] as const
// 退场拒绝文案按句式分侧锚定（会话侧审阅句式 / 工作台与执行侧所属运行句式）：整句命中才算绿，
// 任一侧自造或改写文案都判红——两侧句式本就不同，用同一句反而说明接线接错了入口。
const SESSION_GATE_NOTICE = '轻松创作批准链已下线，历史会话不再受理审阅决策，仅可查看产物'
const CHAIN_EXECUTE_NOTICE = '所属运行来自已下线的轻松创作批准链，不再执行任何步骤；历史产物可在运行详情与素材库查看'
const { tmp, cleanup: envCleanup } = isolatedEnv('easy-readside-nodisk')
const TMP_TEMPLATES = join(tmp, 'workspace', 'templates')
const REAL_TEMPLATES = join(REPO_ROOT, 'workspace', 'templates')
mkdirSync(TMP_TEMPLATES, { recursive: true })

// 只读拷贝非退场模板进隔离工作区：被检进程真实看不到退场三键的 YAML，不 mock 模板加载函数。
for (const name of readdirSync(REAL_TEMPLATES)) {
  if (!/\.ya?ml$/i.test(name)) continue
  if (RETIRED_KEYS.some((key) => name === `${key}.yaml` || name === `${key}.yml`)) continue
  copyFileSync(join(REAL_TEMPLATES, name), join(TMP_TEMPLATES, name))
}

function planOf(performance: 'narration' | 'dialogue'): CreationPlan {
  if (performance === 'dialogue') {
    return {
      title: '历史轻松创作对白',
      summary: '两段对话推进一件事',
      genre: 'story',
      duration: 30,
      aspectRatio: '9:16',
      language: 'zh-CN',
      mode: 'dynamic',
      style: '轻剧情',
      script: '你好。\n你好呀。\n开始吧。',
      performance: 'dialogue',
      cast: [
        { id: 'c1', name: '甲', appearance: '短发青年', voice: 'alloy' },
        { id: 'c2', name: '乙', appearance: '长发少女', voice: 'nova' },
      ],
      lines: [
        { id: 'l1', text: '你好。', speaker: 'c1' },
        { id: 'l2', text: '你好呀。', speaker: 'c2' },
        { id: 'l3', text: '开始吧。', speaker: 'c1' },
      ],
      shots: [
        { id: 's1', duration: 10, image_prompt: '两人同框', motion_prompt: '缓推', lines: ['l1'], characters: ['c1', 'c2'] },
        { id: 's2', duration: 10, image_prompt: '少女特写', motion_prompt: '缓摇', lines: ['l2'], characters: ['c1', 'c2'] },
        { id: 's3', duration: 10, image_prompt: '青年特写', motion_prompt: '缓推', lines: ['l3'], characters: ['c1', 'c2'] },
      ],
      refs: [],
    }
  }
  return {
    title: '历史轻松创作旁白',
    summary: '三段讲清一件事',
    genre: 'science',
    duration: 30,
    aspectRatio: '9:16',
    language: 'zh-CN',
    mode: 'slideshow',
    style: '轻松科普',
    script: '第一段。\n第二段。\n第三段。',
    performance: 'narration',
    lines: [
      { id: 'l1', text: '第一段' },
      { id: 'l2', text: '第二段' },
      { id: 'l3', text: '第三段' },
    ],
    shots: [
      { id: 's1', duration: 10, image_prompt: '特写一', motion_prompt: '缓推', lines: ['l1'] },
      { id: 's2', duration: 10, image_prompt: '特写二', motion_prompt: '缓推', lines: ['l2'] },
      { id: 's3', duration: 10, image_prompt: '特写三', motion_prompt: '缓推', lines: ['l3'] },
    ],
    refs: [],
  }
}

interface SeedResult {
  projectId: number
  sessionId: number
  runId: number
}

async function seedHistoryRun(opts: { tag: string; templateKey: 'easy-video' | 'easy-dialogue'; template: Template; plan: CreationPlan; runStatus: 'completed' | 'failed' | 'waiting_input'; stepStatus: 'succeeded' | 'failed' | 'waiting_input'; tamperSnapshot?: boolean; chainKind?: 'easy' | 'route' }): Promise<SeedResult> {
  const { db } = await import('../src/db')
  const schema = await import('../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const { hashJson } = await import('../src/hash')
  const { recipeSchema } = await import('../src/services/creation-chat/recipe')
  const { ensureProjectDirs, writeTextAsset } = await import('../src/services/storage')
  const now = Date.now()
  const [project] = await db
    .insert(schema.projects)
    .values({
      name: `历史轻松创作-${opts.tag}`,
      brief: '离线历史读面夹具',
      genre: 'other',
      templateKey: opts.templateKey,
      status: 'active',
      settings: '{}',
      tags: '[]',
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  ensureProjectDirs(project!.id)
  const sources: Array<{ id: number; hash: string }> = []
  const contents = [opts.plan.script, JSON.stringify(opts.plan.lines), JSON.stringify(opts.plan.shots)]
  for (const [i, content] of contents.entries()) {
    const asset = await writeTextAsset(project!.id, {
      content,
      name: ['批准脚本.md', '批准台词.json', '批准分镜.json'][i]!,
      purpose: ['script', 'lines', 'storyboard'][i]!,
    })
    sources.push({ id: asset.id, hash: hashJson(content) })
  }
  const [session] = await db
    .insert(schema.creationSessions)
    .values({
      projectId: project!.id,
      requestKey: `probe-b3a-${opts.tag}-${now}`,
      status: 'started',
      plan: JSON.stringify(opts.plan),
      planRevision: 1,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  const dialogue = opts.plan.performance === 'dialogue'
  const templateHash = hashJson(opts.template)
  const requestDurations = Object.fromEntries(opts.plan.shots.map((s) => [s.id, s.duration]))
  const recipeRaw = dialogue
    ? {
        sessionId: session!.id,
        plan: opts.plan,
        endpoints: { video: { configId: 1, configHash: 'b'.repeat(64), provider: 'volcengine_video', model: 'doubao-seedance-2-0-260128', unitPrice: 0.1 } },
        videoMode: 't2v',
        requestDurations,
        imageSize: '1024x1024',
        resolution: '720p',
        templateHash,
        sources,
        refs: [],
        estimatedDialogue: true,
      }
    : {
        sessionId: session!.id,
        plan: opts.plan,
        endpoints: { audio: { configId: 1, configHash: 'a'.repeat(64), provider: 'openai_audio', model: 'tts-1', unitPrice: 0.01 } },
        videoMode: 'none',
        requestDurations,
        voice: 'alloy',
        imageSize: '1024x1024',
        resolution: '720p',
        templateHash,
        sources,
        refs: [],
      }
  const recipe = recipeSchema.parse(recipeRaw)
  const snapshot = opts.tamperSnapshot ? JSON.stringify({ ...opts.template, name: `${opts.template.name}（快照已改写）` }) : JSON.stringify(opts.template)
  const [run] = await db
    .insert(schema.pipelineRuns)
    .values({
      projectId: project!.id,
      templateKey: opts.templateKey,
      chainKind: opts.chainKind ?? 'easy',
      templateSnapshot: snapshot,
      status: opts.runStatus,
      currentStepKey: 'compose',
      input: JSON.stringify({
        recipe: JSON.stringify(recipe),
        script: [sources[0]!.id],
        lines: [sources[1]!.id],
        shots: [sources[2]!.id],
        motion: opts.plan.mode === 'dynamic',
        i2v: false,
      }),
      startedAt: now,
      completedAt: opts.runStatus === 'waiting_input' ? null : now,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  await db.insert(schema.pipelineSteps).values({
    runId: run!.id,
    seq: 0,
    stepKey: 'compose',
    actionKey: 'ffmpeg_merge',
    title: dialogue ? '原声合成与人物对白审阅' : '合成与交付检查',
    status: opts.stepStatus,
    input: '{}',
    output: '{}',
    error: opts.stepStatus === 'failed' ? '历史失败步骤' : null,
    attempts: opts.stepStatus === 'failed' ? 1 : 0,
    createdAt: now,
    updatedAt: now,
  })
  await db
    .update(schema.creationSessions)
    .set({ approvedPlan: JSON.stringify(recipe), runId: run!.id, planHash: hashJson(recipe), updatedAt: now })
    .where(eq(schema.creationSessions.id, session!.id))
  return { projectId: project!.id, sessionId: session!.id, runId: run!.id }
}

async function rejectionOf(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn()
    return ''
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-easy-readside-nodisk')
  const checker = makeChecker(log)
  const { check } = checker

  const originalFetch = globalThis.fetch
  let externalFetches = 0
  globalThis.fetch = (async (input: string | URL | Request) => {
    externalFetches += 1
    void input
    throw new Error('探针禁止任何外部网络请求')
  }) as typeof fetch

  const { engine } = await import('../src/pipeline/engine')
  let engineStarts = 0
  let engineApproves = 0
  engine.startRun = ((runId: number) => {
    void runId
    engineStarts += 1
    return 'started'
  }) as typeof engine.startRun
  engine.isRunning = (() => false) as typeof engine.isRunning
  engine.approveGate = (async (runId: number, stepKey: string) => {
    void runId
    void stepKey
    engineApproves += 1
  }) as typeof engine.approveGate
  engine.rejectGate = (async (runId: number, stepKey: string) => {
    void runId
    void stepKey
  }) as typeof engine.rejectGate

  const { initDb, db } = await import('../src/db')
  await initDb()
  const schema = await import('../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const { app } = await import('../src/app')
  const { hashJson } = await import('../src/hash')
  const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
  const { recipeOf, assertRecipeSources } = await import('../src/services/creation-chat/recipe')
  const { invalidateTemplate, listTemplates, loadTemplate, templateFileOf, validateTemplateText } = await import('../src/pipeline/loader')

  const getJson = async (path: string): Promise<{ status: number; body: Record<string, unknown> }> => {
    const res = await app.request(`/api/v1${path}`)
    const text = await res.text()
    let body: Record<string, unknown> = {}
    try {
      body = JSON.parse(text) as Record<string, unknown>
    } catch {
      body = { raw: text }
    }
    return { status: res.status, body }
  }
  const postJson = async (path: string, payload: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> => {
    const res = await app.request(`/api/v1${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    const text = await res.text()
    let body: Record<string, unknown> = {}
    try {
      body = JSON.parse(text) as Record<string, unknown>
    } catch {
      body = { raw: text }
    }
    return { status: res.status, body }
  }
  const errorCode = (body: Record<string, unknown>): string => {
    const error = body['error']
    return error && typeof error === 'object' ? String((error as Record<string, unknown>)['code'] ?? '') : ''
  }
  const errorMessage = (body: Record<string, unknown>): string => {
    const error = body['error']
    return error && typeof error === 'object' ? String((error as Record<string, unknown>)['message'] ?? '') : ''
  }
  /** 会话流里的审阅决策留痕条数：退场拒绝必须一条都不写（拒绝前预写会把历史会话改成「批过但没执行」） */
  const decisionMessages = async (sessionId: number): Promise<number> => (await db.select().from(schema.creationMessages)).filter((m) => m.sessionId === sessionId).length
  const approveGate = (sessionId: number, key: string) =>
    postJson(`/creation-sessions/${sessionId}/gate`, {
      stepKey: 'compose',
      decision: 'approve',
      idempotencyKey: key,
    })

  const run = async (): Promise<void> => {
    // 历史模板夹具取自退场冻结文本（与当年出厂 YAML 逐字一致），不再要求出厂盘仍留有该文件
    const narrationTemplate = validateTemplateText(EASY_FIXTURE_TEXT['easy-video'], 'easy-video')
    const dialogueTemplate = validateTemplateText(EASY_FIXTURE_TEXT['easy-dialogue'], 'easy-dialogue')
    check(narrationTemplate.ok && !!narrationTemplate.template, '历史旁白模板夹具校验通过并可取得模板对象')
    check(dialogueTemplate.ok && !!dialogueTemplate.template, '历史对白模板夹具校验通过并可取得模板对象')
    const narrationTpl = narrationTemplate.template!
    const dialogueTpl = dialogueTemplate.template!
    check(/^[0-9a-f]{64}$/.test(hashJson(narrationTpl)) && /^[0-9a-f]{64}$/.test(hashJson(dialogueTpl)), '两份历史模板摘要均为 64 位十六进制')

    // 退场落地事实：出厂盘已删掉这三份 YAML，任何读侧环节都不得依赖它们仍在出厂目录里
    for (const key of RETIRED_KEYS) {
      check(!existsSync(join(REAL_TEMPLATES, `${key}.yaml`)) && !existsSync(join(REAL_TEMPLATES, `${key}.yml`)), `出厂盘已无退场模板文件：${key}`)
    }

    const listedKeys = new Set(listTemplates().map((m) => m.key))
    for (const key of RETIRED_KEYS) {
      check(!existsSync(join(TMP_TEMPLATES, `${key}.yaml`)) && !existsSync(join(TMP_TEMPLATES, `${key}.yml`)) && templateFileOf(key) === null && !listedKeys.has(key), `隔离工作区真实看不见退场模板文件：${key}`)
    }

    const narrationPlan = creationPlanSchema.parse(planOf('narration'))
    const dialoguePlan = creationPlanSchema.parse(planOf('dialogue'))
    const runCompleted = await seedHistoryRun({ tag: 'narration-completed', templateKey: 'easy-video', template: narrationTpl, plan: narrationPlan, runStatus: 'completed', stepStatus: 'succeeded' })
    const runFailed = await seedHistoryRun({ tag: 'narration-failed', templateKey: 'easy-video', template: narrationTpl, plan: narrationPlan, runStatus: 'failed', stepStatus: 'failed' })
    const runDialogue = await seedHistoryRun({ tag: 'dialogue-waiting', templateKey: 'easy-dialogue', template: dialogueTpl, plan: dialoguePlan, runStatus: 'waiting_input', stepStatus: 'waiting_input' })
    const runTampered = await seedHistoryRun({ tag: 'dialogue-tampered', templateKey: 'easy-dialogue', template: dialogueTpl, plan: dialoguePlan, runStatus: 'waiting_input', stepStatus: 'waiting_input', tamperSnapshot: true })
    // 对照夹具：同一份历史快照但链身份判为 route（存量回填按「批准方案与冻结模板是否对得上」分链，
    // 判不成 easy 的存量行落 route）。运行级闸门入口与专业模板自带 gate 共用，退场闸只能按链身份收窄，
    // 这条对照就是「没顺手杀掉还在用的那条链」的证据。
    const runRoute = await seedHistoryRun({ tag: 'route-contrast', templateKey: 'easy-dialogue', template: dialogueTpl, plan: dialoguePlan, runStatus: 'waiting_input', stepStatus: 'waiting_input', chainKind: 'route' })

    for (const [label, fixture] of [
      ['已完成旁白', runCompleted],
      ['失败旁白', runFailed],
    ] as const) {
      const detail = await getJson(`/runs/${fixture.runId}`)
      check(detail.status === 200 && detail.body['creationSessionId'] === fixture.sessionId && !!detail.body['run'], `${label}历史 run 详情在无模板文件时正常返回并回连会话`)
      const session = await getJson(`/creation-sessions/${fixture.sessionId}`)
      check(session.status === 200 && !!session.body['progress'] && typeof session.body['progress'] === 'object', `${label}历史会话投影与诊断在无模板文件时正常返回`)
      const compose = await getJson(`/runs/${fixture.runId}/compose/config`)
      check(compose.status === 200 && compose.body['easyChain'] === true, `${label}历史 run 合成配置读面在无模板文件时正常返回`)
      const subtitles = await getJson(`/runs/${fixture.runId}/subtitles?stepKey=compose`)
      check(subtitles.status === 200 && !!subtitles.body['capability'] && !!subtitles.body['review'], `${label}历史 run 字幕读模型在无模板文件时正常返回`)
      const capability = await getJson(`/runs/${fixture.runId}/rework/compose-input/capability`)
      check(capability.status === 200 && !!capability.body['capability'], `${label}历史 run 合成输入返修能力读面在无模板文件时正常返回`)
      const subtitlePreview = await postJson(`/runs/${fixture.runId}/rework/preview`, { request_key: `probe-b3a-sub-${fixture.runId}` })
      check(subtitlePreview.status === 409, `${label}历史 run 字幕返修预览在无模板文件时落到业务阻断（409）而非 5xx`)
      const composePreview = await postJson(`/runs/${fixture.runId}/rework/compose-input/preview`, { request_key: `probe-b3a-compose-${fixture.runId}` })
      check(composePreview.status === 409, `${label}历史 run 合成输入返修预览在无模板文件时落到业务阻断（409）而非 5xx`)
    }

    const templates = await getJson('/templates')
    const templateItems = Array.isArray(templates.body['items']) ? (templates.body['items'] as Array<Record<string, unknown>>) : []
    check(templates.status === 200 && templateItems.every((item) => !RETIRED_KEYS.includes(item['key'] as (typeof RETIRED_KEYS)[number])), '无退场模板文件时模板清单正常返回且不含退场三键')
    const missingTemplate = await getJson('/templates/easy-video')
    check(missingTemplate.status === 410 && errorCode(missingTemplate.body) === 'easy_retired', '退场模板按 key 读取统一返回 410 easy_retired 业务错而非 5xx')
    const missingPrefill = await getJson(`/templates/easy-video/prefill?project_id=${runCompleted.projectId}`)
    check(missingPrefill.status === 404, '无退场模板文件时模板预填读面返回 404 业务错而非 5xx')

    // 会话侧审阅批准：链身份退场闸落在幂等查询、读盘与快照核验之前，磁盘四态都得到同一枚 410
    const gateNodisk = await approveGate(runDialogue.sessionId, 'probe-b3a-gate-nodisk-ok')
    check(gateNodisk.status === 410 && errorCode(gateNodisk.body) === 'easy_retired' && errorMessage(gateNodisk.body) === SESSION_GATE_NOTICE, '无模板文件时历史对白最终审阅批准按链身份退场（410 easy_retired + 会话侧退场文案整句），不再推进到成片缺失检查')
    check(engineStarts === 0 && engineApproves === 0, '无模板文件的对白批准未触达引擎执行或闸门批准')

    const gateTampered = await approveGate(runTampered.sessionId, 'probe-b3a-gate-tampered')
    check(gateTampered.status === 410 && errorCode(gateTampered.body) === 'easy_retired' && errorMessage(gateTampered.body) === SESSION_GATE_NOTICE, '快照哈希与批准方案不一致时最终审阅批准得到同一枚 410 退场拒绝（链身份闸先于快照核验，篡改与否不再决定响应形状）')
    const [tamperedRow] = await db.select().from(schema.pipelineRuns).where(eq(schema.pipelineRuns.id, runTampered.runId)).limit(1)
    const tamperedError = await rejectionOf(() => assertRecipeSources(tamperedRow!, recipeOf(tamperedRow!)!))
    check(tamperedError === '已批准模板版本发生变化，请重新规划', '快照篡改被原业务错误原文拒绝，模板闸未被拆除')
    check(engineStarts === 0 && engineApproves === 0, '快照篡改的批准拒绝未触达引擎')

    // 「模板文件回到磁盘」阶段：把冻结夹具写进本探针隔离工作区（出厂盘已无这三份，退场语义由上方出厂断言钉死）
    stageEasyFixtures(TMP_TEMPLATES)
    invalidateTemplate()
    check(
      RETIRED_KEYS.every((key) => templateFileOf(key) !== null),
      '夹具写回隔离工作区后退场三键按磁盘寻址全部可见（仅隔离目录，非出厂盘）',
    )
    check(hashJson(loadTemplate('easy-video')) === hashJson(await easyFixtureTemplate('easy-video')), '隔离盘旁白模板按键加载结果与冻结快照夹具同源同哈希')
    check(hashJson(loadTemplate('easy-dialogue')) === hashJson(await easyFixtureTemplate('easy-dialogue')), '隔离盘对白模板按键加载结果与冻结快照夹具同源同哈希')
    const gateDiskSame = await approveGate(runDialogue.sessionId, 'probe-b3a-gate-disk-same')
    check(gateDiskSame.status === 410 && errorCode(gateDiskSame.body) === 'easy_retired' && errorMessage(gateDiskSame.body) === SESSION_GATE_NOTICE, '模板文件在磁盘且与快照一致时历史对白批准仍是同一枚 410 退场拒绝（磁盘在场不再提供推进路径）')
    check(engineStarts === 0 && engineApproves === 0, '模板文件在场且一致的批准未触达引擎')

    const dialogueFile = join(TMP_TEMPLATES, 'easy-dialogue.yaml')
    const diskText = readFileSync(dialogueFile, 'utf8')
    const driftedText = diskText.replace(/^name: .*$/m, 'name: 轻松创作 · 原生人物对白（磁盘已改）')
    writeFileSync(dialogueFile, driftedText)
    invalidateTemplate()
    check(driftedText !== diskText && hashJson(loadTemplate('easy-dialogue')) !== hashJson(await easyFixtureTemplate('easy-dialogue')), '隔离盘改写后按键加载摘要与冻结快照夹具不一致（磁盘改写确被读到）')
    const gateDiskDrift = await approveGate(runDialogue.sessionId, 'probe-b3a-gate-disk-drift')
    check(gateDiskDrift.status === 410 && errorCode(gateDiskDrift.body) === 'easy_retired' && errorMessage(gateDiskDrift.body) === SESSION_GATE_NOTICE, '磁盘模板仍可读且哈希不一致时历史对白批准仍是 410 退场拒绝，而不是先抛模板变化错（拒绝先于核验的闸顺序事实）')
    const [dialogueRow] = await db.select().from(schema.pipelineRuns).where(eq(schema.pipelineRuns.id, runDialogue.runId)).limit(1)
    const driftError = await rejectionOf(() => assertRecipeSources(dialogueRow!, recipeOf(dialogueRow!)!))
    check(driftError === '已批准模板版本发生变化，请重新规划', '磁盘模板哈希不一致仍抛原业务错误原文')

    writeFileSync(dialogueFile, 'key: easy-dialogue\nsteps: [\n')
    invalidateTemplate()
    const gateBroken = await approveGate(runDialogue.sessionId, 'probe-b3a-gate-disk-broken')
    check(gateBroken.status === 410 && errorCode(gateBroken.body) === 'easy_retired' && errorMessage(gateBroken.body) === SESSION_GATE_NOTICE, '磁盘模板损坏时历史对白批准仍是 410 退场拒绝而非 5xx（损坏文件不再把退场拒绝吞成服务错误）')
    const brokenError = await rejectionOf(() => assertRecipeSources(dialogueRow!, recipeOf(dialogueRow!)!))
    check(brokenError.includes('YAML 解析失败') && !brokenError.includes('已批准模板版本发生变化'), '磁盘模板损坏的解析异常原样上抛，不被当作模板退场吞掉')

    const gateShapes = [...new Set([gateNodisk, gateTampered, gateDiskSame, gateDiskDrift, gateBroken].map((r) => `${r.status}/${errorCode(r.body)}/${errorMessage(r.body)}`))]
    check(gateShapes.length === 1, `磁盘有无、内容一致、内容漂移、文件损坏四种磁盘态下的历史 easy 批准拒绝形状完全一致（实得 ${gateShapes.length} 种：${gateShapes.join(' | ')}）`)
    check((await decisionMessages(runDialogue.sessionId)) === 0 && (await decisionMessages(runTampered.sessionId)) === 0, '被拒的历史批准不在会话流留下任何决策留痕（拒绝前预写会把历史会话改成「批过但没执行」）')

    // 运行级闸门路由：批准会驱动引擎续跑（图片/视频生成即真实付费写面），历史 easy run 一律拒绝且零状态写入
    const runGate = await postJson(`/runs/${runDialogue.runId}/gate`, { step_key: 'compose', decision: 'approve' })
    check(runGate.status === 410 && errorCode(runGate.body) === 'easy_retired' && errorMessage(runGate.body) === CHAIN_EXECUTE_NOTICE, '运行级闸门批准对历史 easy run 返回 410 easy_retired，并透出与执行侧同一句退场文案（自造文案即判红）')
    const [easyRunRow] = await db.select().from(schema.pipelineRuns).where(eq(schema.pipelineRuns.id, runDialogue.runId)).limit(1)
    const [easyStepRow] = await db.select().from(schema.pipelineSteps).where(eq(schema.pipelineSteps.runId, runDialogue.runId)).limit(1)
    check(easyRunRow!.status === 'waiting_input' && easyStepRow!.status === 'waiting_input' && easyStepRow!.attempts === 0, '运行级闸门拒绝不改任何执行状态（run 与步骤仍 waiting_input、attempts 未增）')

    // 引擎动作派发入口：付费外呼发生在动作体内，取不到实现即不可能产生未经闸的计费请求
    const { resolveStepAction } = await import('../src/pipeline/chain-dispatch')
    check((await rejectionOf(async () => resolveStepAction('ffmpeg_merge', easyRunRow!))) === CHAIN_EXECUTE_NOTICE, '动作派发入口对历史 easy run 抛同一句退场拒绝（链身份闸是执行侧唯一收口点）')
    const [routeRunRow] = await db.select().from(schema.pipelineRuns).where(eq(schema.pipelineRuns.id, runRoute.runId)).limit(1)
    check(typeof resolveStepAction('ffmpeg_merge', routeRunRow!) === 'function', '动作派发入口对 route 链仍返回可执行实现（退场闸不扩到活链）')

    const approvesBeforeRoute = engineApproves
    const routeGate = await postJson(`/runs/${runRoute.runId}/gate`, { step_key: 'compose', decision: 'approve' })
    check(!(routeGate.status === 410 && errorCode(routeGate.body) === 'easy_retired'), `route 链的运行级闸门批准不被退场闸误杀（实得 ${routeGate.status}/${errorCode(routeGate.body) || '-'}）`)
    check(engineApproves === approvesBeforeRoute + (routeGate.status === 200 ? 1 : 0), 'route 链批准只在通过前置校验时推进引擎续跑，退场闸不改变该入口既有语义')
    check(engineStarts === 0 && externalFetches === 0, '历史 easy run 的读面与全部拒绝路径未触达引擎启动，且无任何外部网络请求')
  }

  await runSections({
    log,
    title: 'EASY-READSIDE-NODISK',
    checker,
    cleanup: () => {
      globalThis.fetch = originalFetch
      envCleanup()
    },
    sections: ['readside'],
    runners: { readside: run },
  })
}

void main()
