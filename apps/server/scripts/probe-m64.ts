/**
 * 会话清理与审阅透出探针（仿制临时模板随会话回收 + 中途审阅只读透出）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m64.ts [--section=synth-gc|generic-gate]
 *
 * 与 probe-m63（纯函数契约）互补：本探针用 isolatedEnv('m64') 起真库（独立 studio.db），直插 project 与
 * 会话行，断言两段仍在运行时可达的路径——会话删除流程真实执行的清理面，以及通用投影对挂起审阅闸的透出。
 *
 * 已随旧批准链退场、因而不再看守的内容（整节删除，不留恒真断言或跳过项冒充看守）：
 *   确认分派的三种形态运行链（模板直调起 run / 仿制件落盘起 run / 建链起首段）、以及确认闸的
 *   not_ready·stale_plan·template_drift·synth 起 run 失败无残留拒绝路径——旧确认写入口现在一律 410，
 *   运行时已无任何触发点；纯图片反推与决策解析失败的兜底话术构造同样随规划模块删除。
 *   仿制临时件的落盘生产者（旧确认链里的 saveTemplate 调用）也已退场，故 synth-gc 由夹具直接落一件
 *   同格式仿制件：写文件用的是仍存活的 saveTemplate，被断言的回收代码是会话删除里真正跑的那一段。
 *
 * ⚠ 模板目录用「拷贝」而非 junction 桥接：saveTemplate 会向 TEMPLATES_DIR 写文件，
 *   junction 会污染真仓 workspace/templates；拷贝进临时 workspace 后写删皆隔离。prompts 只读桥接即可。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元（保 parseProbeOutput 精确）。
 */
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, runSections, REPO_ROOT, type Checker } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('m64', { bridge: ['prompts'] })
// 拷贝真实模板目录进临时 workspace（catalog 非空 + 仿制件写删皆隔离）
const WS_TPL = join(process.env.CSTUDIO_WORKSPACE as string, 'templates')
cpSync(join(REPO_ROOT, 'workspace', 'templates'), WS_TPL, { recursive: true })

const SECTIONS = ['synth-gc', 'generic-gate'] as const

/** synth 正例 YAML：单 literal 步（无 prompt_tpl、无外部依赖 → validateTemplateText ok）。key 由归一层强制重写为 agent-s{会话id}-flow */
const SYNTH_OK_YAML = 'name: 智能临时流程\nsteps:\n  - key: say\n    action: literal\n    inputs:\n      text: hello\n'

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-m64')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const { db, initDb } = await import('../src/db')
  const { assets, creationSessions, pipelineRuns, pipelineSteps, projects } = await import('../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const { TEMPLATES_DIR } = await import('../src/env')
  const { app } = await import('../src/app')
  const { buildTemplateCatalog } = await import('../src/services/creation-chat/agent/template-catalog')
  const { normalizeAgentReply, decisionHashOf } = await import('../src/services/creation-chat/agent/normalize')
  const { creationDetail } = await import('../src/services/creation-chat/store')
  const { saveTemplate, loadTemplate } = await import('../src/pipeline/loader')
  const { loadCreationProjection } = await import('../src/services/creation-chat/projection')

  await initDb()
  await (await import('./probes/channel-seed')).ensureProbeChannelConfigs({ image: true })
  const catalog = buildTemplateCatalog()
  const byKey = (k: string) => catalog.find((t) => t.key === k)
  const QUICK = 'quick-video' // 影子项目落库用的模板键
  const MONTAGE = 'photo-montage' // 审阅透出分节按出厂 YAML 起一条挂闸的 run
  check(catalog.length > 0 && !!byKey(QUICK) && !!byKey(MONTAGE) && !catalog.some((t) => t.key.startsWith('easy-')), `专业目录拷贝到位（${catalog.length} 项，含 ${QUICK}/${MONTAGE}、排除 easy-*）`)

  /** 直插 draft 影子项目（会话必须挂在一个项目下；两节都不起媒体执行，无需声线凭证） */
  const seedProject = async (name: string): Promise<number> => {
    const t = Date.now()
    const [p] = await db.insert(projects).values({ name, genre: 'other', templateKey: QUICK, status: 'draft', brief: name, tags: JSON.stringify(['智能创作']), createdAt: t, updatedAt: t }).returning()
    return p!.id
  }
  /** 直插 agent 待确认会话：先建 draft 拿 id（仿制 key 命名依赖 sessionId），再归一决策、回填 ready 态 */
  const seedRouteSession = async (projectId: number, reply: Record<string, unknown>): Promise<{ sessionId: number; decision: string }> => {
    const t = Date.now()
    const key = `m64s${t}${Math.random().toString(36).slice(2, 7)}`
    await db.insert(creationSessions).values({ projectId, requestKey: key, status: 'draft', planRevision: 0, runHistory: '[]', createdAt: t, updatedAt: t })
    const [s] = await db.select().from(creationSessions).where(eq(creationSessions.requestKey, key))
    const sid = s!.id
    const decision = normalizeAgentReply(reply as never, catalog, { sessionId: sid, allowedAssetIds: new Set<number>() })!
    const hash = decisionHashOf(decision)
    await db.update(creationSessions).set({ status: 'ready', agentMode: 1, decision: JSON.stringify(decision), decisionHash: hash, planRevision: 1, updatedAt: Date.now() }).where(eq(creationSessions.id, sid))
    return { sessionId: sid, decision: JSON.stringify(decision) }
  }
  const synthFileOf = (key: string) => join(TEMPLATES_DIR, `${key}.yaml`)

  const runners: Record<string, () => Promise<void>> = {
    // ================= synth-gc：会话删除回收仿制临时件（逐 key 删，不误伤他处模板） =================
    'synth-gc': async () => {
      const proj = await seedProject('待删除的 synth 会话')
      const { sessionId, decision } = await seedRouteSession(proj, { kind: 'route', mode: 'synth', message: '临时', rationale: 'r', roleKey: 'planner', synth: { yaml: SYNTH_OK_YAML } })
      const synth = (JSON.parse(decision) as { synth: { templateKey: string; yaml: string } }).synth
      // 归一层是仿制件的署名处：key 带本会话 id 前缀（回收天然会话隔离），并把 conversation 可见性与非内置标记写进 YAML
      check(synth.templateKey === `agent-s${sessionId}-flow`, `仿制 key 由归一层重写为 agent-s{会话id}- 前缀（实得：${synth.templateKey}）`)
      check(!buildTemplateCatalog().some((t) => t.key === synth.templateKey), '仿制 key 不进专业可调度目录（conversation 可见性被排除）')
      // 落盘生产者随旧确认链退场，这里用仍存活的模板保存入口落一件同格式仿制件，只为给回收造在位前提
      saveTemplate(synth.templateKey, synth.yaml)
      const raw = readFileSync(synthFileOf(synth.templateKey), 'utf8')
      check(existsSync(synthFileOf(synth.templateKey)) && /visibility:\s*conversation/.test(raw) && /builtin:\s*false/.test(raw), '仿制件已落盘且保留 conversation + builtin:false（隔离目录写判据可靠）')
      // 对照件：另一枚不属于本会话仿制 key 的模板，删除本会话不得把它一并抹掉
      saveTemplate('agent-s-manual-probe', SYNTH_OK_YAML)
      const del = await app.request(`/api/v1/creation-sessions/${sessionId}`, { method: 'DELETE' })
      check(del.status === 200, 'legacy 会话删除 → 200（未立项会话可直接清理）')
      check(!existsSync(synthFileOf(synth.templateKey)), '会话删除按决策里的仿制 key 回收临时件（agent-s* 不污染模板目录）')
      check(existsSync(synthFileOf('agent-s-manual-probe')), '回收只删本会话那枚仿制件，他处同名前缀模板不受牵连')
      rmSync(synthFileOf('agent-s-manual-probe'), { force: true })
      check(!existsSync(synthFileOf('agent-s-manual-probe')), '对照件清理后可见消失（存在性判据本身可靠）')
    },

    // ================= generic-gate：route/专业模板 run 的中途审阅「只读透出」收口 =================
    // 用户实弹「把这些图片做成一个视频」命中 photo-montage，run 挂在模板自带 gate（reject:stop）上，
    // 但通用投影曾把 review 写死 null → 对话页无审阅面板。此段锁死新契约：通用投影透出 review + 卡进 sideCards。
    // 批准动作不在会话侧：只走运行级入口 POST /api/v1/runs/:id/gate，会话侧代理入口已整族退场为 410。
    'generic-gate': async () => {
      const proj = await seedProject('素材混剪待审阅')
      const t = Date.now()
      const key = `m64g${t}${Math.random().toString(36).slice(2, 7)}`
      await db.insert(creationSessions).values({ projectId: proj, requestKey: key, status: 'started', planRevision: 0, runHistory: '[]', agentMode: 1, createdAt: t, updatedAt: t })
      const [sess] = await db.select().from(creationSessions).where(eq(creationSessions.requestKey, key))
      const snapshot = loadTemplate('photo-montage')
      const [run] = await db.insert(pipelineRuns).values({ projectId: proj, templateKey: 'photo-montage', chainKind: 'route', templateSnapshot: JSON.stringify(snapshot), status: 'waiting_input', currentStepKey: 'compose', input: '{}', createdAt: t, updatedAt: t }).returning()
      // 种一张本步骤产出图（假 relPath，readable=false 仅影响 available 标记，不影响资产解析）：验证 review.artifacts 就地透出挂起步的输出资产
      const [gateAsset] = await db.insert(assets).values({ projectId: proj, runId: run!.id, kind: 'image', purpose: 'shot_image', name: '定妆照·小小杨', relPath: `probe/m64-gate-${t}.png`, createdAt: t, updatedAt: t }).returning()
      await db.insert(pipelineSteps).values({ runId: run!.id, seq: 0, stepKey: 'compose', actionKey: 'ffmpeg_merge', title: '素材混剪合成成片', status: 'waiting_input', output: JSON.stringify({ asset_ids: [gateAsset!.id] }), createdAt: t, updatedAt: t })
      await db.update(creationSessions).set({ runId: run!.id }).where(eq(creationSessions.id, sess!.id))
      const [runRow] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, run!.id))
      const stepRows = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, run!.id))
      const projected = await loadCreationProjection(sess!, runRow!, stepRows, [])
      const rv = projected.progress.review as { stepKey?: string; message?: string; rejectStops?: boolean; artifacts?: Array<{ assetId: number; kind: string }> } | null
      check(!!rv && rv.stepKey === 'compose' && (rv.message || '').includes('审阅成片') && rv.rejectStops === true, '通用投影在 waiting_input 透出 review（compose 闸·模板 gate 文案·reject:stop 标注）')
      // 新契约：通用投影把挂起步骤的输出资产就地透出到 review.artifacts（对话页审阅面板据此渲染缩略图，用户看着结果直接审批，免往返运行详情）
      check(!!rv && Array.isArray(rv.artifacts) && rv.artifacts.some((a) => a.assetId === gateAsset!.id && a.kind === 'image'), '通用投影 review.artifacts 就地透出本步骤产出资产（审阅面板内联展示）')
      // 端到端：creationDetail sideCards 出现 review 卡（对话页据此渲染审阅面板，消除 route 无法审批）
      const detail = await creationDetail(sess!.id)
      check((detail.sideCards as { key: string }[]).some((c) => c.key === 'review'), 'route run 审阅卡进 sideCards（对话页权威区可见）')
      // 原第三腿「端点通用安全：approve 委派 engine.approveGate」随会话侧审阅机器退场删除：
      // POST /:id/gate 现在无条件 410 easy_retired，不再有任何委派路径可钉（拒绝形状由既有退场探针看守）。
    },

  }

  try {
    await runSections({ log, title: 'M64', checker, sections: SECTIONS, runners })
  } finally {
    envCleanup()
  }
}

void main()
