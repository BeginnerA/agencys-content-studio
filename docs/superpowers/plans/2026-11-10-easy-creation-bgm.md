# 轻松创作配乐实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让轻松创作成片真正带上背景音乐：配乐模式（库内自动选曲 / AI 生乐 / 不配乐）随批准方案冻结并进 `planHash`，库内为默认档、曲库为空必须在确认卡显式给出三条出路；同时把轻松创作 run 上「绑了没反应」的工作台配乐/音效写入口改成诚实拒绝。

**Architecture:** 契约层加 `plan.music` 可选键（缺省不挂键 → 存量方案逐字节零漂移）；规划层先剥 LLM 同名键再写默认档；预检层做只读候选统计、档位闸门、生乐端点快照与费用预估，并在顶层透出 `musicPreview`（不进 execution → 不改哈希）；执行层只改 `resolveMergeBgm` 的严格分支（批准参考 > 已绑定复用 > 按冻结档补乐），非严格分支逐字节不动；成本恢复面与既有 audio/image/video 三判据同源；确认卡新增三档单选组件，改档走独立 PATCH 端点并作废确认。

**Tech Stack:** Node 22 + TypeScript（Hono、Drizzle ORM、libsql、zod v4）、Vue 3 + Vite、tsx 探针（`node --import tsx`）。

**Spec:** `docs/records/轻松创作配乐-design.md`

## Global Constraints

- 本轮只做 BGM；音效只做「写面诚实」，不新增轻松创作逐镜音效能力。
- 零漂移红线：`plan.music` 缺省即现状逐字节——不加默认值、不补键、不触发任何新闸门、不透出 `musicPreview`。
- 非严格链（混剪 `photo-montage` / 专业短剧 / 工作台手绑）行为逐字节不变，包含 `params.bgm_mode` 智能补乐块与其提示词文案。
- 不改数据库结构、不写迁移；配乐全部落在既有 `creation_sessions.plan/preflight` 与 `run.input.recipe` JSON 列。
- 不改任何 `easy-*.yaml` 模板、不新增 `bgm_mode` 映射（会作废全部在途批准）。
- 探针先红：每任务先写/改断言并运行到预期失败，再写实现；前置状态必须经真实产品写入口生成（`preflightPlan` / `confirmCreation` / 服务写函数），不得直插预置状态绕过守卫。
- 探针零网络零付费：`fetch` 只放行离线 llm 端点；`engine.startRun` 全程打桩；AI 生乐只经桩内构造，绝不打真实供应商。
- 真链路验收（实际调用音乐供应商出钱）需用户单独授权后在 `.env.verify` 隔离环境跑；未跑则在报告保持「⏳ 未验收」，不折算成通过。
- 不提交 Git（由用户在里程碑统一提交）；不运行 prettier；不安装任何依赖；临时文件只放 `.superpowers/tmp-audit/`。
- 注释、错误文案、测试名必须自解释；禁止 `M号`、`intg`、阶段码、裸 `§`、`line`、切片等外部编号指针。
- 单文件不超过 800 行；`music-bind.ts` ≤120 行，`CreationMusic.vue` ≤200 行。
- 命令统一在 `apps/server` / `apps/web` 内用 `node --import tsx` 或 `node_modules/.bin/*`，不调用 pnpm。
- 依赖方向：`compose-config.ts → creation-chat/recipe.ts`（`isEasyChainRun` 单一真源）；`creation-chat/recipe.ts` 不得 import `compose-config.ts`（否则成环）。

---

## File Structure

| 文件 | 动作 | 职责 |
| --- | --- | --- |
| `apps/server/scripts/probe-easy-bgm.ts` | 新建 | 本轮唯一新探针，分节 `honesty / contract / preflight / plan / bind / compose / resume`，逐任务累加 |
| `apps/server/src/services/compose-config.ts` | 修改 | 四个绑定写入口的轻松创作链守卫 + `getComposeConfig` 透出 `easyChain` |
| `apps/server/src/routes/compose.ts` | 修改 | `GET /runs/:id/compose/config` 响应加 `easyChain` |
| `apps/web/src/lib/api/runs.ts` | 修改 | `composeApi.getConfig` 返回类型加 `easyChain` |
| `apps/web/src/components/run/ComposeSettingsModal.vue` | 修改 | 轻松创作 run 隐藏 BGM 绑定/上传/移除与音效节，改为说明 + 对话参考入口 |
| `apps/web/src/components/shot/ShotSfxModal.vue` | 修改 | 同上（该弹层在轻松创作 run 不再可达，仍加自守） |
| `apps/web/src/components/shot/board/use-shot-board-ops.ts` / `board/index.vue` | 修改 | 存 `easyChain`，隐藏逐镜音效按钮 |
| `apps/server/src/services/creation-chat/contract.ts` | 修改 | `creationPlanSchema.music` + `musicBindSchema` |
| `apps/server/src/services/creation-chat/recipe.ts` | 修改 | `endpoints.music` + superRefine 互斥 + `remainingUnpriced(musicPending)` + 漂移检查 |
| `apps/server/src/services/smart-bgm.ts` | 修改 | `countBgmCandidates` 只读统计 + `resolveMergeBgm` 严格分支四步 |
| `apps/server/src/services/creation-chat/preflight.ts` | 修改 | 档位闸门、生乐快照、费用预估、`musicPreview` 透出 |
| `apps/server/src/services/creation-chat/planning.ts` | 修改 | 剥 LLM 键 → 写 `library` 默认档 → 追加可见说明行 |
| `apps/server/src/services/creation-chat/music-bind.ts` | 新建 | 改配乐档位的唯一写入口（零 LLM、零计费） |
| `apps/server/src/routes/creation-chat.ts` | 修改 | `PATCH /creation-sessions/:id/music` |
| `apps/server/src/services/music-gen.ts` | 修改 | `generateMusicAsset` 接受可选批准快照（钉实例 + 按批准单价记账） |
| `apps/server/src/pipeline/actions/ffmpeg-merge/index.ts` | 修改 | 向 `resolveMergeBgm` 传 `musicMode` / `musicPin` / `musicStyle` |
| `apps/server/src/services/creation-chat/execution.ts` | 修改 | `rePinEndpoint` 加 music + `remainingUnpriced` / `remainingCost` 接线 |
| `apps/server/src/routes/runs.ts` / `services/creation-chat/projection.ts` | 修改 | 两处 `remainingUnpriced` 调用点补 `loadBgmAsset` 查询 |
| `apps/web/src/lib/types/creation-chat.ts` | 修改 | `music` / `musicPreview` / `endpoints.music` 类型镜像 |
| `apps/web/src/lib/api/creation-chat.ts` | 修改 | `bindMusic` PATCH 客户端 |
| `apps/web/src/views/easy-create/use-creation-chat.ts` | 修改 | `setMusic` 动作 + 暴露 |
| `apps/web/src/views/easy-create/CreationMusic.vue` | 新建 | 确认卡三档单选（含空库禁用与未计价徽标） |
| `apps/web/src/views/easy-create/CreationStartupOptions.vue` / `CreationPlanCard.vue` | 修改 | 挂载配乐区块（画质与品牌之间）并接线 `setMusic` |
| `apps/web/src/lib/confirm.ts` | 修改 | `configDriftText` 标签补 `music: 'AI 生乐'` |
| `docs/records/轻松创作配乐-design.md` | 修改 | 补记本轮新增裁定：旁白链丢弃模型原生音轨列入「明确不做」 |
| `docs/acceptance.md` / `docs/milestones.md` | 修改 | 回写配乐能力与验收状态（真链路未跑保持 ⏳） |

---

## Task 1: 服务端诚实守卫与链种透出

**Files:**
- Modify: `apps/server/src/services/compose-config.ts:167-171`（`getComposeConfig`）、`:299`、`:342`、`:432`、`:477`（四个绑定写入口）
- Modify: `apps/server/src/routes/compose.ts:28-32`
- Test: `apps/server/scripts/probe-easy-bgm.ts`（新建，`honesty` 节）

**Interfaces:**
- Consumes: `isEasyChainRun(run)`（`creation-chat/recipe.ts:63`，同步纯函数）、`WorkbenchError(code, message, status=400)`（`services/shot/helpers.ts:6`）、`requireEditableRun(runId)` 已返回 `PipelineRun`。
- Produces: `getComposeConfig(runId): Promise<{ config: ComposeConfig; bgm: Asset | null; easyChain: boolean }>`；四个绑定函数在轻松创作 run 上抛 `WorkbenchError('easy_chain_locked', …, 409)`。

**范围裁定（执行前已知，不要自行扩大）：** 守卫只落在四个「选哪支乐 / 加哪条音效」的绑定写入口。`removeBgm` / `removeSfx` 与 `updateComposeConfig`（含 `bgm_volume` / `bgm_fade` / `subtitleBurn` / `brandApply`）保持开放——严格合成确实读取这些键，规格明确开放。若实现者认为移除也该拒，先记录再按本裁定执行，不擅自扩面。

- [ ] **Step 1: 新建探针骨架 + 写失败断言**

创建 `apps/server/scripts/probe-easy-bgm.ts`：

```ts
/**
 * 探针（轻松创作配乐：工作台写面诚实性 / 配乐契约 / 预检闸门 / 默认档 / 改档 / 严格合成选曲 / 成本恢复）——手动执行：
 *   cd apps/server && node --import tsx scripts/probe-easy-bgm.ts [--section=honesty|contract|preflight|plan|bind|compose|resume]
 *
 * 隔离策略：isolatedEnv('easy-bgm', { bridge: ['prompts'] }) 一次性临时目录（独立 studio.db + workspace），
 * 必须先于任何 src import；模板目录只读拷贝进隔离区。零网络零付费：fetch 只放行离线 llm 端点，
 * engine.startRun 全程打桩，绝不触发媒体或音乐供应商请求。
 *
 * 退出码：0 = 全部通过；1 = 有 FAIL。断言文案内不嵌 PASS/FAIL 词元。
 */
import { cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, REPO_ROOT, runSections, type Checker } from './probe-lib'

const { cleanup: envCleanup, tmp } = isolatedEnv('easy-bgm', { bridge: ['prompts'] })
cpSync(join(REPO_ROOT, 'workspace', 'templates'), join(tmp, 'workspace', 'templates'), { recursive: true })
process.env.PROBE_EASY_BGM_KEY = 'probe-offline-secret-key-bgm'

const SECTIONS = ['honesty', 'contract', 'preflight', 'plan', 'bind', 'compose', 'resume'] as const

/** 3 镜 × 10 秒 = 30 秒（与既有创作探针同夹具，最小化漂移） */
function makePlan(mode: 'dynamic' | 'slideshow') {
  return {
    title: '配乐探针短片', summary: '三段讲清一件事', genre: 'science' as const, duration: 30,
    aspectRatio: '9:16' as const, language: 'zh-CN' as const, mode, style: '轻松科普',
    script: '第一段。\n第二段。\n第三段。',
    lines: [{ id: 'l1', text: '第一段' }, { id: 'l2', text: '第二段' }, { id: 'l3', text: '第三段' }],
    shots: [
      { id: 's1', duration: 10, image_prompt: '特写一', motion_prompt: '缓推', lines: ['l1'] },
      { id: 's2', duration: 10, image_prompt: '特写二', motion_prompt: '缓推', lines: ['l2'] },
      { id: 's3', duration: 10, image_prompt: '特写三', motion_prompt: '缓推', lines: ['l3'] },
    ],
  }
}

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-easy-bgm')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  // fetch 桩：只放行离线 llm；媒体/生乐一律拒绝（本轮探针不真出音）
  const originalFetch = globalThis.fetch
  let llmContent = ''
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input)
    if (!url.startsWith('http://localhost:0/offline') || !url.includes('/chat/completions')) throw new Error('探针禁止外部网络 / 媒体生成')
    void init
    return new Response(JSON.stringify({ choices: [{ message: { content: llmContent }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch

  const { engine } = await import('../src/pipeline/engine')
  engine.startRun = ((runId: number) => { void runId; return 'started' }) as typeof engine.startRun
  engine.isRunning = (() => false) as typeof engine.isRunning

  const { initDb, db } = await import('../src/db')
  await initDb()
  const { apiConfigs, creationSessions, pipelineRuns, projects } = await import('../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const { hashJson } = await import('../src/services/creation-chat/contract')
  const { preflightPlan } = await import('../src/services/creation-chat/preflight')
  const { confirmCreation } = await import('../src/services/creation-chat/execution')
  const { createRunRow } = await import('../src/services/run-create')

  const mkProject = async (name: string): Promise<number> => {
    const t = Date.now()
    return (await db.insert(projects).values({ name, brief: 'b', genre: 'other', templateKey: 'easy-video', status: 'draft', settings: '{}', tags: '[]', createdAt: t, updatedAt: t }).returning())[0]!.id
  }

  type SeedOpts = { unpriced?: ('image' | 'video' | 'audio' | 'music')[]; withMusic?: boolean }
  const seedEndpoints = async (over: SeedOpts = {}): Promise<void> => {
    for (const kind of ['llm', 'audio', 'image', 'video', 'music'] as const) await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, kind))
    const t = Date.now()
    const price = (u: string): string => (over.unpriced ?? []).length ? '{}' : JSON.stringify({ [u]: 0.1 })
    const insert = (v: Record<string, unknown>): Promise<unknown> => db.insert(apiConfigs).values({ name: String(v.name), providerKey: v.providerKey, serviceType: v.serviceType, apiKeyRef: 'env:PROBE_EASY_BGM_KEY', baseUrl: 'http://localhost:0/offline', model: v.model, extra: JSON.stringify(v.extra ?? {}), pricing: String(v.pricing ?? '{}'), isActive: 1, isDefault: 1, priority: 0, createdAt: t, updatedAt: t } as never)
    await insert({ name: 'llm', providerKey: 'deepseek_llm', serviceType: 'llm', model: 'probe-llm', pricing: '{"tokens_in":2,"tokens_out":8}' })
    await insert({ name: 'audio', providerKey: 'openai_audio', serviceType: 'audio', model: 'probe-tts', extra: { voice: 'alloy' }, pricing: price('char') })
    await insert({ name: 'image', providerKey: 'openai_image', serviceType: 'image', model: 'probe-img', pricing: price('image') })
    await insert({ name: 'video', providerKey: 'siliconflow_video', serviceType: 'video', model: 'Wan2.2-I2V-A14B', extra: { creationCapabilities: { model: 'Wan2.2-I2V-A14B', verified: true, modes: ['i2v', 't2v'], durations: [10], aspectRatios: ['9:16', '16:9', '1:1'], resolution: '720p' } }, pricing: price('second') })
    if (over.withMusic) await insert({ name: 'music', providerKey: 'aliyun_bailian_music', serviceType: 'music', model: 'fun-music-v1', pricing: price('second') })
  }

  /** 直建「待确认」会话：绕过 LLM 规划，但预检与哈希走真源（与既有创作探针同口径） */
  const makeReadySession = async (mode: 'dynamic' | 'slideshow', planOver: Record<string, unknown> = {}) => {
    const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
    const projectId = await mkProject(`probe-easy-bgm-${mode}-${Date.now()}`)
    const plan = creationPlanSchema.parse({ ...makePlan(mode), ...planOver })
    const pf = await preflightPlan(projectId, plan)
    const t = Date.now()
    const [s] = await db.insert(creationSessions).values({
      projectId, requestKey: `easybgm${mode}${t}`, status: pf.ready ? 'ready' : 'draft', plan: JSON.stringify(plan),
      planRevision: 1, planHash: pf.execution ? hashJson({ plan, execution: pf.execution }) : null, preflight: JSON.stringify(pf), runHistory: '[]', createdAt: t, updatedAt: t,
    }).returning()
    return { projectId, sessionId: s!.id, plan, pf }
  }

  const errOf = async (fn: () => Promise<unknown>): Promise<{ code: string; message: string; status?: number }> => {
    try { await fn(); return { code: '', message: '未抛错' } }
    catch (e) {
      const err = e as { code?: string; message: string; status?: number }
      return { code: String(err.code ?? ''), message: err.message, ...(err.status !== undefined ? { status: err.status } : {}) }
    }
  }

  /** 真确认 → 真轻松创作 run（chainKind='easy'）；对照 run 走非创作模板 */
  const makeEasyRun = async (mode: 'dynamic' | 'slideshow' = 'slideshow', planOver: Record<string, unknown> = {}) => {
    const ready = await makeReadySession(mode, planOver)
    const s = (await db.select().from(creationSessions).where(eq(creationSessions.id, ready.sessionId)))[0]!
    const { runId } = await confirmCreation(ready.sessionId, { planRevision: s.planRevision, planHash: s.planHash, idempotencyKey: `easybgm${Date.now()}${Math.random().toString(36).slice(2, 8)}`, acceptUnpriced: true })
    const run = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId)))[0]!
    return { ...ready, run }
  }
  const makeProRun = async (projectId: number) => createRunRow({ projectId, templateKey: 'quick-video', input: { idea: '配乐对照组' } })

  /** 项目内音频资产（真实登记入口）：曲库候选夹具 */
  const seedAudioAsset = async (projectId: number, name = 'probe-track.mp3'): Promise<number> => {
    const { registerAsset, relPathOf, absPathOf } = await import('../src/services/storage')
    const rel = relPathOf(projectId, 'audio', name)
    mkdirSync(join(absPathOf(rel), '..'), { recursive: true })
    writeFileSync(absPathOf(rel), Buffer.from('ID3 probe audio placeholder'))
    const a = await registerAsset(projectId, { name, kind: 'audio', purpose: 'source', relPath: rel, ext: 'mp3', mime: 'audio/mpeg', fileSize: 27, duration: 30, tags: [], params: {} })
    return a.id
  }

  const runners: Record<string, () => Promise<void>> = {
    honesty: async () => {
      const { bindBgmFromAsset, bindBgmFromUpload, bindSfxFromAsset, bindSfxFromUpload, getComposeConfig, updateComposeConfig } = await import('../src/services/compose-config')
      await seedEndpoints()
      const easy = await makeEasyRun()
      const assetId = await seedAudioAsset(easy.projectId)

      const bgmAsset = await errOf(() => bindBgmFromAsset(easy.run.id, assetId))
      check(bgmAsset.code === 'easy_chain_locked' && bgmAsset.status === 409, '轻松创作 run 从素材绑定 BGM → 409 easy_chain_locked')
      check(bgmAsset.message.includes('随批准方案冻结') && bgmAsset.message.includes('确认卡') && bgmAsset.message.includes('专业链'), 'BGM 拒绝文案给出三条可行动出路')
      const bgmUpload = await errOf(() => bindBgmFromUpload(easy.run.id, { name: 'x.mp3', data: new Uint8Array([1, 2, 3]) }))
      check(bgmUpload.code === 'easy_chain_locked' && bgmUpload.status === 409, '轻松创作 run 上传绑定 BGM → 409（multipart 分支同一守卫）')
      const sfxAsset = await errOf(() => bindSfxFromAsset(easy.run.id, 's1', assetId))
      check(sfxAsset.code === 'easy_chain_locked' && sfxAsset.status === 409, '轻松创作 run 逐镜音效绑定 → 409')
      check(sfxAsset.message.includes('不做逐镜音效') && sfxAsset.message.includes('专业链'), '音效拒绝文案如实说明能力归属')
      const sfxUpload = await errOf(() => bindSfxFromUpload(easy.run.id, 's1', { name: 'x.mp3', data: new Uint8Array([1, 2, 3]) }))
      check(sfxUpload.code === 'easy_chain_locked' && sfxUpload.status === 409, '轻松创作 run 上传音效 → 409')

      const cfg = await getComposeConfig(easy.run.id)
      check(cfg.easyChain === true, '合成配置读面透出 easyChain=true（前端据此隐藏假承诺入口）')
      const vol = await updateComposeConfig(easy.run.id, { bgm_volume: 0.15 })
      check(vol.bgm_volume === 0.15, '轻松创作 run 音量微调仍开放（严格合成确实读取该键）')

      const pro = await makeProRun(easy.projectId)
      const proCfg = await getComposeConfig(pro.id)
      check(proCfg.easyChain === false, '非创作链 run 透出 easyChain=false')
      const proBgm = await bindBgmFromAsset(pro.id, assetId)
      check(proBgm.id > 0 && proBgm.purpose === 'bgm', '非严格 run 绑定 BGM 仍成功（既有能力不回退）')
      const proSfx = await bindSfxFromAsset(pro.id, 's1', assetId)
      check(proSfx.id > 0, '非严格 run 逐镜音效仍成功')
      const proUpload = await bindBgmFromUpload(pro.id, { name: 'probe-upload.mp3', data: new Uint8Array([1, 2, 3, 4]) })
      check(proUpload.id > 0, '非严格 run 上传 BGM 仍成功')
    },
    contract: async () => { check(false, '配乐契约节尚未实现（后续任务替换本占位断言）') },
    preflight: async () => { check(false, '预检节尚未实现（后续任务替换本占位断言）') },
    plan: async () => { check(false, '默认档节尚未实现（后续任务替换本占位断言）') },
    bind: async () => { check(false, '改档节尚未实现（后续任务替换本占位断言）') },
    compose: async () => { check(false, '严格合成节尚未实现（后续任务替换本占位断言）') },
    resume: async () => { check(false, '成本恢复节尚未实现（后续任务替换本占位断言）') },
  }

  await runSections({ log, title: '轻松创作配乐', checker, sections: SECTIONS, runners, cleanup: () => { globalThis.fetch = originalFetch; envCleanup() } })
}
void main()
```

后续任务把对应节的占位断言整段替换为真断言；`honesty` 节从此不再改动。

- [ ] **Step 2: 运行确认失败**

```bash
cd apps/server
node --import tsx scripts/probe-easy-bgm.ts --section=honesty
```

Expected: 绑定类断言 FAIL（当前无守卫，四个绑定全部成功）；`cfg.easyChain === true` FAIL（字段不存在 → `undefined`）。音量/非严格对照断言此时已 PASS 属预期。

- [ ] **Step 3: 实现守卫与透出**

`apps/server/src/services/compose-config.ts`：import 段加

```ts
import { isEasyChainRun } from './creation-chat/recipe'
```

在 `requireEditableRun` 之后、`loadBgmAsset` 之前插入：

```ts
/**
 * 轻松创作 run 的配乐/音效执行输入随批准方案冻结：工作台「选哪支乐 / 加哪条音效」的写入
 * 在合成期不被读取，必须显式拒绝，否则界面报「已绑定（重新合成后生效）」是假承诺。
 * 判定复用 isEasyChainRun 单一真源（不在此复制「什么算轻松创作 run」）；
 * 音量/淡入淡出等严格合成确实读取的键不在拒绝面内，仍走 updateComposeConfig。
 */
const EASY_CHAIN_BGM_MESSAGE = '轻松创作的背景音乐随批准方案冻结：请在对话里把音频挂为参考（批准后生效），或在确认卡改配乐方式；如需逐次调整请用专业链模板'
const EASY_CHAIN_SFX_MESSAGE = '轻松创作不做逐镜音效；需要逐镜音效请用专业链模板制作'
function assertEasyChainMusicWritable(run: PipelineRun, message: string): void {
  if (isEasyChainRun(run)) throw new WorkbenchError('easy_chain_locked', message, 409)
}
```

四个绑定函数内、`const run = await requireEditableRun(runId)` 的**下一行**各加一句（`bindBgmFromUpload:299` / `bindBgmFromAsset:342` / `bindSfxFromUpload:432` / `bindSfxFromAsset:477`；后两者在 `requireShotId(shotId)` 之前）：

```ts
  assertEasyChainMusicWritable(run, EASY_CHAIN_BGM_MESSAGE)   // 两个 BGM 入口
  assertEasyChainMusicWritable(run, EASY_CHAIN_SFX_MESSAGE)   // 两个 SFX 入口
```

`getComposeConfig` 改为：

```ts
export async function getComposeConfig(runId: number): Promise<{ config: ComposeConfig; bgm: Asset | null; easyChain: boolean }> {
  const run = await requireEditableRun(runId)
  const bgm = await loadBgmAsset(runId)
  return { config: readComposeConfig(run.input), bgm, easyChain: isEasyChainRun(run) }
}
```

`apps/server/src/routes/compose.ts:28-32`：

```ts
composeRoutes.get('/runs/:id/compose/config', h(async (c) => {
  const runId = idParam(c)
  const { config, easyChain } = await wb(() => getComposeConfig(runId))
  return c.json({ config, easyChain })
}))
```

- [ ] **Step 4: 运行确认通过**

```bash
cd apps/server
node --import tsx scripts/probe-easy-bgm.ts --section=honesty
```

Expected: `honesty` 全部 PASS。

- [ ] **Step 5: 类型检查 + 注释门禁 + 依赖方向核验**

```bash
cd apps/server
node_modules/.bin/tsc --noEmit
node --import tsx scripts/check-comment-pointers.ts
grep -n "compose-config" src/services/creation-chat/recipe.ts
```

Expected: 前两条零输出（通过）；第三条无匹配（`recipe.ts` 不反向 import，无环）。

- [ ] **Step 6: 既有相关探针回归**

```bash
cd apps/server
node --import tsx scripts/probe-bgm-library.ts
node --import tsx scripts/probe-bgm-mood.ts
node --import tsx scripts/probe-m42.ts --section=review-template
```

Expected: 全部 PASS（本轮不改选曲/情绪/确认语义）。若有 FAIL，先判定是否本轮引入，不放宽既有断言。

---

## Task 2: 前端隐藏轻松创作 run 上的假承诺入口

**Files:**
- Modify: `apps/web/src/lib/api/runs.ts:127-128`
- Modify: `apps/web/src/components/run/ComposeSettingsModal.vue:63-90`（读取链）、`:242-343`（BGM 节）、`:347-377`（SFX 节）
- Modify: `apps/web/src/components/shot/board/use-shot-board-ops.ts:288-298`、`apps/web/src/components/shot/board/use-shot-board.ts:70`、`apps/web/src/components/shot/board/index.vue:296`
- Modify: `apps/web/src/components/shot/ShotSfxModal.vue`

**Interfaces:**
- Consumes: Task 1 的 `GET /runs/:id/compose/config` → `{ config, easyChain }`。
- Produces: 前端 `easyChain` 只读标志；轻松创作 run 上不渲染 BGM 绑定/上传/移除与音效绑定/上传/移除控件。

- [ ] **Step 1: 客户端类型加字段**

`apps/web/src/lib/api/runs.ts`：

```ts
  /** 合成配置回显（config 空对象 = 未设置，前端用默认值展示）；easyChain=true 时配乐/音效随批准方案冻结，工作台不提供绑定入口 */
  getConfig: (runId: number) =>
    api.get<{ config: ComposeConfig; easyChain: boolean }>(`/api/v1/runs/${runId}/compose/config`),
```

- [ ] **Step 2: 合成设置弹窗改诚实**

`ComposeSettingsModal.vue`：`onMounted` 读取块内（`:67-68` 附近）在取 config 之后加

```ts
    easyChain.value = c.easyChain === true
```

并在 `const bgm = ref<Asset | null>(null)` 同段加

```ts
/** 轻松创作 run：配乐随批准方案冻结，工作台不渲染绑定/上传/移除（服务端同口径 409 拒绝） */
const easyChain = ref(false)
```

BGM 节（`:242` 起）的绑定/上传/移除控件包一层 `v-if="!easyChain"`，并在该节最前面加一条只在 `easyChain` 时出现的说明：

```html
      <p v-if="easyChain" class="ec-locked-note">
        轻松创作的背景音乐随批准方案冻结：请在对话里把音频挂为参考（批准后生效），或在确认卡改配乐方式；
        如需逐次调整请用专业链模板。下面的音量与淡入淡出仍可调（合成确实读取）。
      </p>
```

当前 BGM 只读展示（`:247` 的 `v-if="bgm"` 块）保留：它如实反映已绑定资产，不是写入口。删除该节内轻松创作分支上的「（重新合成后生效）」字样——把 `wrap(fn, okMsg)` 里 BGM 相关的三条成功文案改为按链种取值：

```ts
const bgmEffectNote = computed(() => easyChain.value ? '' : '（重新合成后生效）')
```

并把 `'BGM 已绑定（重新合成后生效）'` / `'BGM 已移除（重新合成后生效）'` / `'BGM 已上传并绑定（重新合成后生效）'` 改为模板串 `` `BGM 已绑定${bgmEffectNote.value}` `` 等同式（这三处在 `easyChain` 下已不可达，保留只为非严格链文案不变）。音量文案 `'音量已保存（重新合成后生效）'` **不改**：严格链重合成确实生效。

SFX 节（`:347-377`）整节加 `v-if="!easyChain"`，并在其后加：

```html
      <p v-if="easyChain" class="ec-locked-note">轻松创作不做逐镜音效；需要逐镜音效请用专业链模板制作。</p>
```

样式（`<style scoped>` 末尾追加，沿用系统令牌，不新造颜色）：

```css
/* 轻松创作冻结说明：与既有 .muted 同族，仅补间距 */
.ec-locked-note { margin: 0 0 12px; color: var(--text-muted); font-size: 13px; line-height: 1.6; }
```

- [ ] **Step 3: 镜头看板隐藏逐镜音效按钮**

`use-shot-board.ts:70` 同段加 `const easyChain = ref(false)`，并在 `:171` 的返回对象里加 `easyChain`。

`use-shot-board-ops.ts`：`loadComposeCfg`（`:288-298`）成功分支改为

```ts
      composeCfg.value = r.config
      easyChain.value = r.easyChain === true
```

失败/清空分支同步 `easyChain.value = false`；函数签名需接收 `easyChain: Ref<boolean>`（在该 ops 工厂的入参对象里加，与 `composeCfg` 同处声明），并在返回对象（`:425` 附近）暴露 `loadComposeCfg` 时不变。

`board/index.vue`：从组合式解构 `easyChain`，逐镜音效按钮（`:296` 附近触发 `sfxShotId` 的按钮）加 `v-if="!easyChain"`；`<ShotSfxModal v-if="sfxShotId && !easyChain" …>`。

- [ ] **Step 4: 音效弹层自守**

`ShotSfxModal.vue`：`onMounted` 内加一次 `const c = await composeApi.getConfig(props.runId)`，`easyChain` 为真时只渲染说明文字（同 Task 2 Step 2 的音效文案），不渲染绑定/上传/移除列表。该弹层在轻松创作 run 已不可达，此自守只为「另一个入口打开它」时不说假话。

- [ ] **Step 5: 类型检查与构建**

```bash
cd apps/web
node_modules/.bin/vue-tsc --noEmit
node_modules/.bin/vite build
```

Expected: 均零错误。

- [ ] **Step 6: 浏览器走查（可见画布档）**

启动本地 dev（server + web），在既有轻松创作 run 上打开合成设置与镜头看板：
- BGM 区无「绑定 / 上传 / 移除」按钮，只有冻结说明 + 只读当前曲 + 音量/淡入淡出；
- 音效区整节消失，替换为一行说明；看板逐镜音效按钮消失；
- 在一个非创作链 run（如 `quick-video`）上同样操作，全部控件与文案逐字如旧。

截图存 `.superpowers/tmp-audit/`，报告里按「可见画布已走查」如实标注；未走查则写 ⏳，不折算通过。

---

## Task 3: 配乐契约与 recipe 互斥守卫

**Files:**
- Modify: `apps/server/src/services/creation-chat/contract.ts:72-103`（`creationPlanSchema`）、`refBindSchema` 同段（新增 `musicBindSchema`）
- Modify: `apps/server/src/services/creation-chat/recipe.ts:23`（`endpoints`）、`:37-50`（superRefine）
- Test: `apps/server/scripts/probe-easy-bgm.ts`（`contract` 节替换占位）

**Interfaces:**
- Produces: `creationPlanSchema` 增 `music?: 'library' | 'generated' | 'off'`；`musicBindSchema = z.object({ music: z.enum([...]) }).strict()`；`recipeSchema.endpoints.music?: EndpointSnapshot`。
- Consumes: `endpointSnapshotSchema`（`recipe.ts:14`）。

**关键约束：** `creationPlanSchema` 是 `.strict()`，加键后 LLM 自报 `music` 会被静默接受——Task 5 必须先剥再写。本任务只加契约，不改规划；因此本任务的探针必须同时锁「非法档值被拒」与「缺省不补值」。

- [ ] **Step 1: 写失败断言（替换 `contract` 节）**

```ts
    contract: async () => {
      const { creationPlanSchema, musicBindSchema } = await import('../src/services/creation-chat/contract')
      const { recipeSchema } = await import('../src/services/creation-chat/recipe')
      const base = makePlan('slideshow')
      check(creationPlanSchema.parse(base).music === undefined, '存量方案不带配乐键 → 解析后仍无该键（不补默认值，零漂移）')
      check(JSON.stringify(creationPlanSchema.parse(base)) === JSON.stringify(creationPlanSchema.parse({ ...base, music: undefined })), '显式 undefined 与缺省序列化逐字一致')
      for (const mode of ['library', 'generated', 'off'] as const) {
        check(creationPlanSchema.parse({ ...base, music: mode }).music === mode, `配乐档 ${mode} 可解析`)
      }
      check(!creationPlanSchema.safeParse({ ...base, music: 'auto' }).success, '档外值被拒（不猜映射）')
      check(!musicBindSchema.safeParse({ music: 'library', extra: 1 }).success, '改档请求体 .strict() 拒未知键')
      check(musicBindSchema.parse({ music: 'off' }).music === 'off', '改档请求体解析三档')

      await seedEndpoints({ withMusic: true })
      const ready = await makeReadySession('slideshow', { music: 'generated' })
      const pf = ready.pf
      check(!!pf.execution, '生乐档方案预检可产出执行体（端点已配）')
      const pin = { configId: 1, configHash: 'a'.repeat(64), provider: 'aliyun_bailian_music', model: 'fun-music-v1', unitPrice: 0.1 }
      const recipeBase = { ...pf.execution!, sessionId: ready.sessionId, sources: [{ id: 1, hash: 'b'.repeat(64) }, { id: 2, hash: 'c'.repeat(64) }, { id: 3, hash: 'd'.repeat(64) }], templateHash: 'e'.repeat(64) }
      check(recipeSchema.safeParse({ ...recipeBase, endpoints: { ...recipeBase.endpoints, music: pin } }).success, '生乐档携带 music 快照 → 通过')
      check(!recipeSchema.safeParse(recipeBase).success, '生乐档缺 music 快照 → 拒（不许无批准端点出乐）')
      const libRecipe = { ...recipeBase, plan: { ...recipeBase.plan, music: 'library' as const }, endpoints: { ...recipeBase.endpoints, music: pin } }
      check(!recipeSchema.safeParse(libRecipe).success, '库内档携带 music 快照 → 拒（免费档不得挂计费端点）')
      const offRecipe = { ...recipeBase, plan: { ...recipeBase.plan, music: 'off' as const } }
      check(recipeSchema.safeParse(offRecipe).success, '不配乐档无快照 → 通过')
      const legacyRecipe = { ...recipeBase, plan: creationPlanSchema.parse(base) }
      check(recipeSchema.safeParse(legacyRecipe).success && !('music' in legacyRecipe.plan), '存量方案（无配乐键）recipe 逐字通过且不补键')
    },
```

注：`makeReadySession` 在 Task 4 之前对 `music: 'generated'` 不会钉端点，因此本节的 `pf.execution.endpoints.music` 断言在 Task 4 补齐；本节只断言 recipe 形状（`pin` 由探针自造，验的是 superRefine 互斥）。若 `pf.ready` 因其它原因不成立导致 `execution` 为 null，先修夹具（seed 完整四类端点）而不是放宽断言。

- [ ] **Step 2: 运行确认失败**

```bash
cd apps/server
node --import tsx scripts/probe-easy-bgm.ts --section=contract
```

Expected: `music` 相关断言 FAIL（`.strict()` 拒未知键 `music`）；`musicBindSchema` 不存在 → 探针异常终止并计一次 FAIL。

- [ ] **Step 3: 实现契约**

`contract.ts` 在 `performance` 键（`:101`）之后、`}).strict()` 之前加：

```ts
  // 配乐模式（服务端权威写，LLM 同名键在规划期先剥再写）：library = 库内自动选曲（免费）/
  // generated = AI 生乐（供应商计费）/ off = 明确不配乐。
  // 缺省不挂键 = 存量方案逐字节零漂移，执行期按「无配乐」现状处理。
  music: z.enum(['library', 'generated', 'off']).optional(),
```

在 `refBindSchema` 导出之后加：

```ts
/** 确认卡改配乐档位的写入口请求体：只此一鍵，.strict() 拒夹带 */
export const musicBindSchema = z.object({ music: z.enum(['library', 'generated', 'off']) }).strict()
export type MusicBind = z.infer<typeof musicBindSchema>
```

`recipe.ts:23`：

```ts
  endpoints: z.object({ image: endpointSnapshotSchema.optional(), video: endpointSnapshotSchema.optional(), audio: endpointSnapshotSchema.optional(), music: endpointSnapshotSchema.optional() }),
```

superRefine 内，在 `const issue = …` 之后、`if (recipe.plan.performance !== 'dialogue')` **之前**插入（该分支会提前 `return`，配乐守卫必须在它前面，否则旁白方案漏检）：

```ts
  // 配乐档与端点快照互斥：生乐必须有已批准快照，免费/不配乐档不得挂计费端点。
  // 批准 bgm 参考与配乐档并存不在此拒绝（执行期参考优先，属正常输入）。
  if (recipe.plan.music === 'generated' && !recipe.endpoints.music) issue('AI 生乐缺少已批准端点快照')
  if (recipe.plan.music !== 'generated' && recipe.endpoints.music) issue('非 AI 生乐档不得携带配乐端点快照')
```

- [ ] **Step 4: 运行确认通过**

```bash
cd apps/server
node --import tsx scripts/probe-easy-bgm.ts --section=contract
```

Expected: `contract` 全部 PASS。

- [ ] **Step 5: 类型检查 + 零漂移复核**

```bash
cd apps/server
node_modules/.bin/tsc --noEmit
node --import tsx scripts/probe-m40.ts
node --import tsx scripts/probe-m42.ts --section=review-template
```

Expected: 全 PASS。既有创作探针不带 `music` 键 → 哈希与行为不变；若 FAIL 说明误补了默认值，回到 Step 3 修正。

---

## Task 4: 只读候选统计、档位闸门、生乐快照与确认卡透出

**Files:**
- Modify: `apps/server/src/services/smart-bgm.ts`（新增 `countBgmCandidates`，置于 `resolveAutoBgm` 之前）
- Modify: `apps/server/src/services/creation-chat/preflight.ts:28-44`（`CreationPreflight`）、`:67-70`（初值）、`:160-181`（闸门与预估）、`:185-194`（try 外透出）
- Test: `apps/server/scripts/probe-easy-bgm.ts`（`preflight` 节替换占位）

**Interfaces:**
- Produces:
  - `countBgmCandidates(projectId: number, runId?: number): Promise<{ total: number; unlicensed: number }>`（只读，绝不复制入库/写盘/计费）
  - `CreationPreflight.musicPreview: { mode: 'library'|'generated'|'off'; library: { count: number; unlicensed: number }; generated: { available: boolean; provider: string|null; model: string|null; unitPrice: number|null } | null; choices: Array<'library'|'generated'|'off'> } | null`
  - issue code `bgm_library_empty` / `missing_music`（均 422）
- Consumes: `scanBgmLibrary(dir)`（`ffmpeg-merge/montage.ts:163`，返回 `{ abs, name }[]`）、`readBgmMeta(abs, name)` 与 `hasLicense(meta)`（`bgm-library.ts:168/176`）、`safeParseParams`（`smart-bgm.ts:116`）、Task 3 的 `plan.music`。

- [ ] **Step 1: 写失败断言（替换 `preflight` 节）**

```ts
    preflight: async () => {
      const { countBgmCandidates } = await import('../src/services/smart-bgm')
      const { creationPlanSchema } = await import('../src/services/creation-chat/contract')
      await seedEndpoints()
      const projectId = await mkProject(`probe-bgm-preflight-${Date.now()}`)
      const plan = creationPlanSchema.parse({ ...makePlan('slideshow'), music: 'library' })

      const empty = await preflightPlan(projectId, plan)
      check(empty.ready === false && empty.issues.some((i) => i.code === 'bgm_library_empty'), '曲库为空 + 库内档 → 预检不通过且给出 bgm_library_empty')
      const msg = empty.issues.find((i) => i.code === 'bgm_library_empty')?.message ?? ''
      check(msg.includes('参考') && msg.includes('AI 生成') && msg.includes('不配乐'), '空库拒绝文案给出三条出路')
      check(empty.musicPreview?.mode === 'library' && empty.musicPreview.library.count === 0, '空库仍透出 musicPreview（确认卡据此禁用库内档）')
      check(JSON.stringify(empty.musicPreview?.choices) === JSON.stringify(['library', 'generated', 'off']), 'choices 恒为三档全集（改档是用户权利）')
      check(empty.musicPreview?.generated?.available === false, '未配音乐实例 → generated.available=false（不假承诺）')

      const assetId = await seedAudioAsset(projectId)
      const counted = await countBgmCandidates(projectId)
      check(counted.total === 1, '项目内 1 支音频 → 候选统计 1（只读，不复制入库）')
      const rowsBefore = (await db.select().from((await import('../src/db/schema')).assets).where(eq((await import('../src/db/schema')).assets.projectId, projectId))).length
      await countBgmCandidates(projectId)
      const rowsAfter = (await db.select().from((await import('../src/db/schema')).assets).where(eq((await import('../src/db/schema')).assets.projectId, projectId))).length
      check(rowsAfter === rowsBefore, '重复统计不新增资产行（预检是只读面）')
      void assetId
      const filled = await preflightPlan(projectId, plan)
      check(filled.ready === true && filled.musicPreview?.library.count === 1, '曲库放 1 支后同方案预检通过')

      const legacy = creationPlanSchema.parse(makePlan('slideshow'))
      const legacyPf = await preflightPlan(projectId, legacy)
      check(legacyPf.musicPreview === null, '存量方案（无配乐键）→ musicPreview=null（不打扰）')
      const emptyProject = await mkProject(`probe-bgm-empty-${Date.now()}`)
      const legacyEmpty = await preflightPlan(emptyProject, legacy)
      check(legacyEmpty.ready === true && !legacyEmpty.issues.some((i) => i.code === 'bgm_library_empty'), '存量方案在空曲库项目仍照常通过（零漂移红线：闸门只对新档生效）')

      const off = await preflightPlan(emptyProject, creationPlanSchema.parse({ ...makePlan('slideshow'), music: 'off' }))
      check(off.ready === true && off.musicPreview?.mode === 'off', '不配乐档在空曲库项目无闸（明示无配乐）')

      const genNoEp = await preflightPlan(emptyProject, creationPlanSchema.parse({ ...makePlan('slideshow'), music: 'generated' }))
      check(genNoEp.ready === false && genNoEp.issues.some((i) => i.code === 'missing_music'), '生乐档无音乐实例 → missing_music')
      await seedEndpoints({ withMusic: true })
      const genPriced = await preflightPlan(emptyProject, creationPlanSchema.parse({ ...makePlan('slideshow'), music: 'generated' }))
      check(genPriced.ready === true && genPriced.execution?.endpoints.music?.model === 'fun-music-v1', '生乐档钉已批准端点快照')
      check(Math.abs(genPriced.estimate.knownCost - (3 + 3 + 30) * 0.1) < 1e-6, '费用预估含片长 × 生乐单价（30 秒 × 0.1）')
      check(genPriced.musicPreview?.generated?.unitPrice === 0.1, 'musicPreview 透出生乐单价')
      await seedEndpoints({ withMusic: true, unpriced: ['music'] })
      const genUnpriced = await preflightPlan(emptyProject, creationPlanSchema.parse({ ...makePlan('slideshow'), music: 'generated' }))
      check(genUnpriced.ready === true && genUnpriced.estimate.unpriced.some((s) => s.includes('fun-music-v1')), '生乐无价 → 进 unpriced（不阻断，由 acceptUnpriced 显式接受）')
      check(genUnpriced.musicPreview?.generated?.unitPrice === null, 'musicPreview 如实透出未计价')
    },
```

- [ ] **Step 2: 运行确认失败**

```bash
cd apps/server
node --import tsx scripts/probe-easy-bgm.ts --section=preflight
```

Expected: `countBgmCandidates` 不存在 → 异常终止计一次 FAIL；其余配乐断言全 FAIL（当前无闸门无透出）。

- [ ] **Step 3: 实现只读候选统计**

`smart-bgm.ts` 在 `resolveAutoBgm` 之前加：

```ts
/**
 * 曲库候选只读统计（预检用）：口径与 resolveAutoBgm 候选同源——项目内未删且文件在盘的音频资产
 * （未绑 run 或绑本 run）+ MONTAGE_BGM_DIR 目录文件数。与选曲不同的是绝不落盘、不复制入库、不计费：
 * 预检是只读面，不能为了「统计」把曲库搬进项目。unlicensed 按 has_license 判据统计，仅用于确认卡
 * 授权透明度提示，不阻断（入库授权本就不是系统能代用户保证的事）。
 */
export async function countBgmCandidates(projectId: number, runId?: number): Promise<{ total: number; unlicensed: number }> {
  const rows = await db
    .select()
    .from(assets)
    .where(and(eq(assets.projectId, projectId), eq(assets.kind, 'audio'), isNull(assets.deletedAt)))
  const usable = rows.filter((a) => (a.runId === null || a.runId === runId) && a.relPath && existsSync(absPathOf(a.relPath)))
  let unlicensed = usable.filter((a) => safeParseParams(a.params)['has_license'] === false).length
  const libFiles = scanBgmLibrary(process.env.MONTAGE_BGM_DIR)
  for (const f of libFiles) {
    const { meta } = readBgmMeta(f.abs, f.name)
    if (!hasLicense(meta)) unlicensed += 1
  }
  return { total: usable.length + libFiles.length, unlicensed }
}
```

（`scanBgmLibrary` 与 `readBgmMeta` / `hasLicense` 若未在 import 段，按既有 import 行补齐；`safeParseParams` 已在同文件 `:116`。）

- [ ] **Step 4: 实现闸门、快照、预估与透出**

`preflight.ts` import 段加：

```ts
import { countBgmCandidates } from '../smart-bgm'
```

`CreationPreflight` 在 `dialogueMode`（`:43`）之后加：

```ts
  /** 配乐摘要（仅确认卡信息透出，仿 resolutionOptions 顶层加法先例：不进 execution → 不改 planHash）。
   *  plan.music 缺省（存量方案）时为 null，不打扰；choices 恒为三档全集（改档是用户权利）。 */
  musicPreview: {
    mode: 'library' | 'generated' | 'off'
    library: { count: number; unlicensed: number }
    generated: { available: boolean; provider: string | null; model: string | null; unitPrice: number | null } | null
    choices: Array<'library' | 'generated' | 'off'>
  } | null
```

初值对象（`:68`）加 `musicPreview: null,`。

在图片参考闸门（`:161-163`）之后、预估循环（`:164`）之前插入：

```ts
    // 配乐档位闸门：库内档要求真有候选（空库必须显式给三条出路，绝不静默按无 BGM 继续）；
    // 生乐档要求已解析音乐实例并钉快照（进 planHash → 实例/价格变化即作废旧确认）。
    // plan.music 缺省（存量方案）不进任何分支：逐字节现状。
    if (plan.music === 'library') {
      const lib = await countBgmCandidates(projectId)
      if (lib.total === 0) throw new CreationError('bgm_library_empty', '当前没有可用背景音乐：曲库为空。可在对话里挂一段音频作为参考、改用 AI 生成配乐，或选择不配乐', 422)
    }
    if (plan.music === 'generated') {
      let musicEp
      try {
        musicEp = await resolveEndpoint('music')
        if (!musicEp.model?.trim()) throw new Error('model')
      } catch {
        throw new CreationError('missing_music', '请在 AI 配置启用音乐实例，或改用库内配乐 / 不配乐', 422)
      }
      execution.endpoints.music = await snapshot(musicEp, 'music', 'second')
    }
```

预估循环（`:164`）扩为四元组：

```ts
    for (const [key, qty] of [['audio', result.estimate.voiceChars], ['image', result.estimate.imageCount], ['video', result.estimate.videoSeconds], ['music', plan.duration]] as const) {
```

（`checkBudget`（`:179`）因此自动覆盖生乐费用，无需单独接线。）

在 `brandSummary` 的 try 块之后、`return result` 之前加：

```ts
  // 配乐摘要：try 之外计算（仿 brandSummary），统计/解析失败降级为 null，不左摇预检结论。
  if (plan.music) {
    try {
      const lib = await countBgmCandidates(projectId)
      let generated: NonNullable<CreationPreflight['musicPreview']>['generated'] = null
      if (plan.music === 'generated') {
        const pin = result.execution?.endpoints.music
        generated = pin
          ? { available: true, provider: pin.provider, model: pin.model, unitPrice: pin.unitPrice }
          : { available: false, provider: null, model: null, unitPrice: null }
      } else {
        try {
          const ep = await resolveEndpoint('music')
          const price = ep.model ? await resolveUnitPrice({ configId: ep.configId, provider: ep.providerKey, model: ep.model, kind: 'music', unit: 'second' }) : null
          generated = { available: !!ep.model?.trim(), provider: ep.providerKey, model: ep.model ?? null, unitPrice: price !== null && price >= 0 ? price : null }
        } catch {
          generated = { available: false, provider: null, model: null, unitPrice: null }
        }
      }
      result.musicPreview = { mode: plan.music, library: { count: lib.total, unlicensed: lib.unlicensed }, generated, choices: ['library', 'generated', 'off'] }
    } catch { /* 配乐摘要仅信息透出，失败不影响预检结论 */ }
  }
```

- [ ] **Step 5: 运行确认通过**

```bash
cd apps/server
node --import tsx scripts/probe-easy-bgm.ts --section=preflight
node --import tsx scripts/probe-easy-bgm.ts --section=contract
```

Expected: 两节全 PASS（`contract` 节的生乐快照断言此时才真正成立）。

- [ ] **Step 6: 类型检查 + 既有预检相关回归**

```bash
cd apps/server
node_modules/.bin/tsc --noEmit
node --import tsx scripts/probe-m40.ts
node --import tsx scripts/probe-m44.ts
node --import tsx scripts/probe-bgm-library.ts
```

Expected: 全 PASS。任何既有断言因空库闸门变红都属回归（存量方案不得触发新闸），必须修实现而非改断言。

---

## Task 5: 规划层写默认档并如实说明

**Files:**
- Modify: `apps/server/src/services/creation-chat/planning.ts:332-350`
- Test: `apps/server/scripts/probe-easy-bgm.ts`（`plan` 节替换占位，走真实 `createSession` + llm 桩）

**Interfaces:**
- Consumes: Task 3 契约、Task 4 `countBgmCandidates`。
- Produces: 新规划方案恒带 `music: 'library'`；LLM 自报 `music` 被剥掉；回复正文追加一行可见说明。

- [ ] **Step 1: 写失败断言（替换 `plan` 节）**

```ts
    plan: async () => {
      const { createSession } = await import('../src/services/creation-chat/planning')
      const { parsePlanningReply } = await import('../src/services/creation-chat/contract')
      const { creationDetail } = await import('../src/services/creation-chat/store')
      await seedEndpoints()
      const projectId = await mkProject(`probe-bgm-plan-${Date.now()}`)
      await seedAudioAsset(projectId)
      llmContent = JSON.stringify({ kind: 'plan', message: '方案已生成', plan: { ...makePlan('slideshow'), music: 'off' } })
      check(parsePlanningReply(llmContent).kind === 'plan', '规划桩回复符合 plan 契约（放行完整一轮）')
      const detail = await createSession({ content: '做一条带配乐的短片。', requestKey: `easybgmplan${Date.now()}`, projectId })
      const sid = detail.session.id
      const s = (await db.select().from(creationSessions).where(eq(creationSessions.id, sid)))[0]!
      const stored = JSON.parse(s.plan!) as { music?: string }
      check(stored.music === 'library', 'LLM 自报 off 被剥掉，服务端统一写库内默认档')
      const msgs = await db.select().from((await import('../src/db/schema')).creationMessages).where(eq((await import('../src/db/schema')).creationMessages.sessionId, sid))
      const text = msgs.map((m) => m.content).join('\n')
      check(text.includes('背景音乐：库内自动选曲') && text.includes('候选 1 段'), '回复正文如实说明默认档与候选数（数字与真源同源）')
      check(!!s.planHash && s.status === 'ready', '默认档方案预检通过并落哈希')
      void creationDetail

      const emptyProject = await mkProject(`probe-bgm-plan-empty-${Date.now()}`)
      const d2 = await createSession({ content: '做一条短片。', requestKey: `easybgmplan2${Date.now()}`, projectId: emptyProject })
      const s2 = (await db.select().from(creationSessions).where(eq(creationSessions.id, d2.session.id)))[0]!
      const msgs2 = await db.select().from((await import('../src/db/schema')).creationMessages).where(eq((await import('../src/db/schema')).creationMessages.sessionId, d2.session.id))
      check(msgs2.map((m) => m.content).join('\n').includes('当前无可用曲库候选，需在确认卡选择配乐方式'), '空曲库时正文如实说明需在确认卡选择（不假承诺已有配乐）')
      check(JSON.parse(s2.plan!).music === 'library', '空曲库仍写库内默认档（由确认卡闸门给三条出路，不在规划期擅自改档）')
      check(JSON.parse(s2.preflight!).ready === false, '空曲库默认档方案预检不通过（确认卡必须显式处理）')
    },
```

注：`createSession` 的入参形状以 `planning.ts` 实际签名为准（探针里若 `projectId` 不是合法入参，改用该函数支持的「指定项目」入参；不得为探针新增产品入参）。

- [ ] **Step 2: 运行确认失败**

```bash
cd apps/server
node --import tsx scripts/probe-easy-bgm.ts --section=plan
```

Expected: `stored.music === 'library'` FAIL（当前为 LLM 自报的 `off`）；两条文案断言 FAIL。

- [ ] **Step 3: 实现默认档与可见说明**

`planning.ts` 在「已采纳参考编译进方案」块（`:332-344`）末尾、`shots` 剥写之后加：

```ts
      // 配乐模式服务端权威写：先剥 LLM 自报同名键（creationPlanSchema 是 .strict()，加键后不剥就会被静默采信），
      // 再统一写库内默认档——给用户「成片有配乐」的起点，而不是又一个要自己发现的开关。
      const { music: _llmMusic, ...planRest } = reply.plan
      void _llmMusic
      reply.plan = { ...planRest, music: 'library' }
```

在 `renderReverseFactsLine` 追加行（`:349`）之后加：

```ts
    if (reply.kind === 'plan') {
      // 配乐说明与候选统计同源（只读，不复制入库）：曲库为空时如实说「需在确认卡选择」，不假承诺已有配乐。
      const lib = await countBgmCandidates(claimed.projectId)
      reply.message = `${reply.message}\n\n背景音乐：${lib.total > 0 ? `库内自动选曲（候选 ${lib.total} 段）` : '当前无可用曲库候选，需在确认卡选择配乐方式'}`
    }
```

import 段加 `countBgmCandidates`（与既有 `smart-bgm` import 合并；若该文件尚未 import，则新增一行 `import { countBgmCandidates } from '../smart-bgm'`）。

- [ ] **Step 4: 运行确认通过**

```bash
cd apps/server
node --import tsx scripts/probe-easy-bgm.ts --section=plan
```

Expected: `plan` 全 PASS。

- [ ] **Step 5: 类型检查 + 规划相关回归**

```bash
cd apps/server
node_modules/.bin/tsc --noEmit
node --import tsx scripts/probe-m46.ts
node --import tsx scripts/probe-m76.ts
```

Expected: 全 PASS。`probe-m46` 断言规划 messages 注入，不受正文追加影响；`probe-m76`（反推参考包复用）新方案照常拿 `library` 默认档——若其断言方案 JSON 逐字相等，需按新语义更新该断言并在报告写明「反推链复用不改，新方案带默认档」。

---

## Task 6: 改档写入口与客户端契约

**Files:**
- Create: `apps/server/src/services/creation-chat/music-bind.ts`
- Modify: `apps/server/src/routes/creation-chat.ts`（import 段 + `PATCH` 端点，紧跟 `ref` 绑定端点 `:71-76`）
- Modify: `apps/web/src/lib/types/creation-chat.ts:171-218`、`apps/web/src/lib/api/creation-chat.ts:169-171`
- Test: `apps/server/scripts/probe-easy-bgm.ts`（`bind` 节替换占位）

**Interfaces:**
- Produces: `bindCreationMusic(id: number, raw: unknown): Promise<CreationDetail>`；`PATCH /creation-sessions/:id/music`；`creationChatApi.bindMusic(id, mode)`。
- Consumes: `musicBindSchema`、`creationWrite` / `sessionRow` / `activeProject` / `creationDetail`（`store.ts`）、`preflightPlan`、`hashJson`。

- [ ] **Step 1: 写失败断言（替换 `bind` 节）**

```ts
    bind: async () => {
      const { bindCreationMusic } = await import('../src/services/creation-chat/music-bind')
      const { creationDetail } = await import('../src/services/creation-chat/store')
      await seedEndpoints({ withMusic: true })
      const projectId = await mkProject(`probe-bgm-bind-${Date.now()}`)
      await seedAudioAsset(projectId)
      const ready = await makeReadySession('slideshow', { music: 'library' })
      const before = (await db.select().from(creationSessions).where(eq(creationSessions.id, ready.sessionId)))[0]!

      const off = await bindCreationMusic(ready.sessionId, { music: 'off' })
      const afterOff = (await db.select().from(creationSessions).where(eq(creationSessions.id, ready.sessionId)))[0]!
      check(afterOff.planRevision === before.planRevision + 1, '改档使 planRevision +1（配乐进 planHash，旧确认作废）')
      check(afterOff.planHash !== before.planHash && JSON.parse(afterOff.plan!).music === 'off', '改档重写方案与哈希')
      check(off.session.preflight?.musicPreview?.mode === 'off', '返回最新确认卡快照')
      const stale = await errOf(() => confirmCreation(ready.sessionId, { planRevision: before.planRevision, planHash: before.planHash, idempotencyKey: `easybgmstale${Date.now()}`, acceptUnpriced: false }))
      check(stale.code === 'stale_plan' && stale.status === 409, '旧确认键改档后 → 409 stale_plan（须重新确认）')

      const gen = await bindCreationMusic(ready.sessionId, { music: 'generated' })
      check(gen.session.preflight?.execution?.endpoints.music?.model === 'fun-music-v1', '改到生乐档即钉端点快照')
      const same = await bindCreationMusic(ready.sessionId, { music: 'generated' })
      const rowSame = (await db.select().from(creationSessions).where(eq(creationSessions.id, ready.sessionId)))[0]!
      check(rowSame.planRevision === (await db.select().from(creationSessions).where(eq(creationSessions.id, ready.sessionId)))[0]!.planRevision && same.session.planRevision >= gen.session.planRevision, '重复改同档不再无谓递增修订号')
      const bad = await errOf(() => bindCreationMusic(ready.sessionId, { music: 'auto' }))
      check(bad.message.length > 0, '档外值被契约拒绝')

      const easy = await makeEasyRun('slideshow', { music: 'library' })
      const locked = await errOf(() => bindCreationMusic(easy.sessionId, { music: 'off' }))
      check(locked.status === 409 && locked.message.includes('冻结'), '已起 run 改档 → 409（配乐随批准方案冻结）')
      const noPlan = await db.insert(creationSessions).values({ projectId: easy.projectId, requestKey: `easybgmnoplan${Date.now()}`, status: 'draft', plan: null, planRevision: 0, planHash: null, preflight: null, runHistory: '[]', createdAt: Date.now(), updatedAt: Date.now() }).returning()
      const noPlanErr = await errOf(() => bindCreationMusic(noPlan[0]!.id, { music: 'off' }))
      check(noPlanErr.status === 409, '无方案时改档 → 409（先完成对话规划）')
      void creationDetail
    },
```

- [ ] **Step 2: 运行确认失败**

```bash
cd apps/server
node --import tsx scripts/probe-easy-bgm.ts --section=bind
```

Expected: `music-bind.ts` 不存在 → 异常终止计一次 FAIL。

- [ ] **Step 3: 实现写入口**

创建 `apps/server/src/services/creation-chat/music-bind.ts`（照 `ref-bind.ts:16-88` 形状）：

```ts
import { eq } from 'drizzle-orm'
import { db } from '../../db'
import { creationSessions } from '../../db/schema'
import { CreationError, creationPlanSchema, hashJson, musicBindSchema, type CreationPlan } from './contract'
import { preflightPlan } from './preflight'
import { activeProject, creationDetail, creationWrite, sessionRow } from './store'

/**
 * 配乐档位写入口（确认卡三档单选的唯一写面）：重写 plan.music → 重跑预检 → 重算 planHash，
 * 哈希变则 planRevision+1（复用 refreshPreflight 的 bump 语义），旧确认键自然 stale_plan。
 * 零 LLM、零计费；状态门与参考绑定同源（规划中 / 已起 run 一律 409）。
 */
export async function bindCreationMusic(id: number, raw: unknown) {
  const bind = musicBindSchema.parse(raw)
  return creationWrite(async () => {
    const s = await sessionRow(id)
    await activeProject(s.projectId)
    if (s.status === 'planning' || s.status === 'starting') throw new CreationError('busy', '上一条请求正在处理，请稍候', 409)
    if (s.runId) throw new CreationError('music_locked', '已开始制作，配乐方式随批准方案冻结；如需调整请重新创作', 409)
    if (!s.plan) throw new CreationError('no_plan', '方案生成后才能选择配乐方式，请先完成对话规划', 409)
    const plan: CreationPlan = creationPlanSchema.parse(JSON.parse(s.plan))
    if (plan.music === bind.music) return creationDetail(id)
    const newPlan: CreationPlan = { ...plan, music: bind.music }
    const pf = await preflightPlan(s.projectId, newPlan)
    const newHash = pf.execution ? hashJson({ plan: newPlan, execution: pf.execution }) : s.planHash
    await db.update(creationSessions).set({
      plan: JSON.stringify(newPlan), preflight: JSON.stringify(pf), planHash: newHash,
      planRevision: s.planRevision + (newHash !== s.planHash ? 1 : 0), updatedAt: Date.now(),
    }).where(eq(creationSessions.id, id))
    return creationDetail(id)
  })
}
```

`routes/creation-chat.ts`：import 段加 `import { bindCreationMusic } from '../services/creation-chat/music-bind'`；在 `ref` 绑定端点之后加：

```ts
// 配乐档位：确认卡三档单选的唯一写入口（重写 plan.music + 重跑预检，哈希变则需重新确认）；零 LLM、零计费。
creationChatRoutes.patch(`${path}/:id/music`, route(async (c) => c.json(await bindCreationMusic(id(c), await body(c)))))
```

- [ ] **Step 4: 客户端类型与 API**

`apps/web/src/lib/types/creation-chat.ts`：`CreationPreparedRecipe.endpoints`（`:171`）加 `music?: CreationEndpointSnapshot`（与该处既有快照类型同名，按文件实际类型名填）；`creationPlan` 类型加 `music?: 'library' | 'generated' | 'off'`；`CreationPreflight`（`:207-217` 同段）加：

```ts
  /** 配乐摘要（仅确认卡透出）：plan.music 缺省（存量方案）时为 null，不打扰 */
  musicPreview: {
    mode: 'library' | 'generated' | 'off'
    library: { count: number; unlicensed: number }
    generated: { available: boolean; provider: string | null; model: string | null; unitPrice: number | null } | null
    choices: Array<'library' | 'generated' | 'off'>
  } | null
```

`apps/web/src/lib/api/creation-chat.ts` 在 `bindRef` 之后加：

```ts
  /** 配乐档位（确认卡三档）：重写 plan.music + 重跑预检，哈希变则需重新确认；零 LLM、零计费 */
  bindMusic: (id: number, music: 'library' | 'generated' | 'off') =>
    api.patch<CreationDetail>(`${BASE}/${id}/music`, { music }),
```

- [ ] **Step 5: 运行确认通过 + 两端类型检查**

```bash
cd apps/server
node --import tsx scripts/probe-easy-bgm.ts --section=bind
node_modules/.bin/tsc --noEmit
cd ../web
node_modules/.bin/vue-tsc --noEmit
```

Expected: `bind` 全 PASS；两端类型零错误。

---

## Task 7: 执行层严格配乐解析与生乐钉实例

**Files:**
- Modify: `apps/server/src/services/smart-bgm.ts:170-225`（`resolveSmartBgm` 加可选 pin、`resolveMergeBgm` 严格分支）
- Modify: `apps/server/src/services/music-gen.ts:28-79`
- Modify: `apps/server/src/pipeline/actions/ffmpeg-merge/index.ts:375-379`
- Test: `apps/server/scripts/probe-easy-bgm.ts`（`compose` 节替换占位）

**Interfaces:**
- Consumes: `loadBgmAsset(runId)` / `loadAssetById`（`compose-config.ts:146/157`）、`resolveAutoBgm` / `resolveSmartBgm` / `bindAsRunBgm`、`aggregateRunMood`、`recipe.plan.music` / `recipe.endpoints.music`。
- Produces:
  - `resolveMergeBgm(opts & { musicMode: 'library'|'generated'|'off'|null; musicPin: EndpointSnapshot | null; musicStyle: string })`
  - `resolveSmartBgm(ctx, mode, totalSec, prompt, mood?, pin?: EndpointSnapshot | null)`
  - `generateMusicAsset(ctx, prompt, pin?: EndpointSnapshot | null)`

**裁定（写进代码注释的理由）：** 生乐必须用**已批准**的实例与单价（`pin`），否则「确认时问过的实例」与「实际出乐的实例」可以不同，续跑重钉就成了摆设。非严格链不传 pin → 逐字节走今天的 `resolveEndpoint('music')` 与自动定价。严格分支的提示词单独构造，不改非严格分支 `:216` 的原文案（混剪/短剧逐字节红线）。

- [ ] **Step 1: 写失败断言（替换 `compose` 节）**

```ts
    compose: async () => {
      const { resolveMergeBgm } = await import('../src/services/smart-bgm')
      const { recipeOf } = await import('../src/services/creation-chat/recipe')
      const { loadBgmAsset } = await import('../src/services/compose-config')
      const { registerAsset, relPathOf, absPathOf } = await import('../src/services/storage')
      await seedEndpoints({ withMusic: true })
      const easy = await makeEasyRun('slideshow', { music: 'library' })
      const assetId = await seedAudioAsset(easy.projectId, 'probe-lib-track.mp3')
      const recipe = recipeOf(easy.run)!
      check(recipe.plan.music === 'library', '确认后的 recipe 冻结库内档')
      check(!recipe.endpoints.music, '库内档 recipe 不挂计费端点')

      const ctx = { run: easy.run, step: { id: 1, key: 'merge' }, log: () => undefined, params: {} } as never
      const first = await resolveMergeBgm({ ctx, strict: true, params: {}, total: 30, strictBgmAssetId: null, musicMode: 'library', musicPin: null, musicStyle: '轻松科普' })
      check(!!first.asset && first.autoSelected === true && !!first.path, '库内档 + 有候选 → 严格合成真的选出乐曲（auto_selected）')
      const bound = await loadBgmAsset(easy.run.id)
      check(bound?.id === first.asset!.id, '选中即绑定到本 run（重合成/续跑复用同一支，不重复选曲）')
      const second = await resolveMergeBgm({ ctx, strict: true, params: {}, total: 30, strictBgmAssetId: null, musicMode: 'library', musicPin: null, musicStyle: '轻松科普' })
      check(second.asset!.id === first.asset!.id, '第二次解析复用已绑定乐曲（不重复选曲、不重复付费）')

      const off = await resolveMergeBgm({ ctx, strict: true, params: {}, total: 30, strictBgmAssetId: null, musicMode: 'off', musicPin: null, musicStyle: '' })
      check(off.asset === null && off.path === null, '不配乐档 → 明确无 BGM')
      const legacy = await resolveMergeBgm({ ctx, strict: true, params: {}, total: 30, strictBgmAssetId: null, musicMode: null, musicPin: null, musicStyle: '' })
      check(legacy.asset === null && legacy.autoSelected === false, '存量方案（musicMode=null）严格分支逐字现状：无 BGM、不智能补乐')

      const refRun = await makeEasyRun('slideshow', { music: 'off' })
      const refAssetId = await seedAudioAsset(refRun.projectId, 'probe-ref-track.mp3')
      const refCtx = { run: refRun.run, step: { id: 1, key: 'merge' }, log: () => undefined, params: {} } as never
      const refPick = await resolveMergeBgm({ ctx: refCtx, strict: true, params: {}, total: 30, strictBgmAssetId: refAssetId, musicMode: 'library', musicPin: null, musicStyle: '' })
      check(refPick.asset!.id === refAssetId && refPick.autoSelected === false, '批准 bgm 参考优先级最高（即使档内另有候选，也用参考且不算自动选曲）')

      // 非严格链：模板 bgm_mode 智能补乐块行为不变（无手绑 + auto → 选曲）
      const pro = await makeProRun(easy.projectId)
      const proCtx = { run: pro, step: { id: 1, key: 'merge' }, log: () => undefined, params: {} } as never
      const proPick = await resolveMergeBgm({ ctx: proCtx, strict: false, params: { bgm_mode: 'auto' }, total: 30, strictBgmAssetId: null, musicMode: null, musicPin: null, musicStyle: '' })
      check(!!proPick.asset && proPick.autoSelected === true, '非严格链 bgm_mode=auto 智能补乐仍生效（既有能力不回退）')
      void registerAsset; void relPathOf; void absPathOf
    },
```

注：`ctx` 以 `as never` 构造最小 StepContext（只用到 `run` / `step` / `log` / `params`）；若 `aggregateRunMood` 需要更多字段而抛错，补齐该函数实际读取的字段（读源码确定），不得为探针改产品代码。AI 生乐档的实际出音不在本节断言（需真供应商），由 Task 10 的真链路验收单独授权执行。

- [ ] **Step 2: 运行确认失败**

```bash
cd apps/server
node --import tsx scripts/probe-easy-bgm.ts --section=compose
```

Expected: 严格档断言 FAIL（当前严格分支只认批准参考，`musicMode` 参数不存在 → 类型/运行期均不成立）。

- [ ] **Step 3: 实现生乐钉实例**

`music-gen.ts`：import 段加 `import type { EndpointSnapshot } from './creation-chat/recipe'`；签名与端点解析改为：

```ts
export async function generateMusicAsset(ctx: StepContext, prompt: string, pin?: EndpointSnapshot | null): Promise<Asset | null> {
  let ep: Awaited<ReturnType<typeof resolveEndpoint>>
  try {
    // 严格链按已批准快照钉实例（确认时问过的就是出乐用的）；非严格链不传 pin → 沿用当前默认实例
    ep = pin ? await resolveEndpoint('music', pin.provider, pin) : await resolveEndpoint('music')
  } catch (err) {
    ctx.log(`AI 生乐端点不可用：${(err as Error).message}`)
    return null
  }
  // 模型缺省传空：各适配器自带官方默认（minimax music-3.0 / 百炼 fun-music-v1 / 火山 v5.0）
  const model = pin ? pin.model : (ep.model || (typeof ep.extra['model'] === 'string' ? ep.extra['model'] : ''))
```

`recordUsage` 调用（`:68-79`）在 `unit: 'second',` 之后加一行：

```ts
      ...(pin ? { unitPrice: pin.unitPrice } : {}),
```

（与 `ai-video.ts:497` / `ai-image.ts:492` 同一范式：批准单价优先，未计价则如实记 null。）

- [ ] **Step 4: 实现严格分支四步**

`smart-bgm.ts`：import 段加 `import type { EndpointSnapshot } from './creation-chat/recipe'`；`resolveSmartBgm` 签名加第六参并透传：

```ts
export async function resolveSmartBgm(ctx: StepContext, mode: 'auto' | 'music_gen', totalSec: number, prompt: string, mood?: RunMood | null, pin?: EndpointSnapshot | null): Promise<SmartBgmResult | null> {
```

其内部调用 `generateMusicAsset(ctx, prompt)` 改为 `generateMusicAsset(ctx, prompt, pin)`。

`resolveMergeBgm` 的 opts 类型加三键，并把严格分支替换为四步：

```ts
export async function resolveMergeBgm(opts: {
  ctx: StepContext
  strict: boolean
  params: Record<string, unknown>
  total: number
  strictBgmAssetId: number | null
  /** 冻结的配乐档（严格链来自 recipe.plan.music）；null = 存量方案，逐字现状 */
  musicMode: 'library' | 'generated' | 'off' | null
  /** 生乐已批准端点快照（严格链来自 recipe.endpoints.music）；免费档与存量方案为 null */
  musicPin: EndpointSnapshot | null
  /** 方案风格（生乐提示词用；免费档与存量方案为空串） */
  musicStyle: string
}): Promise<{ asset: Asset | null; path: string | null; autoSelected: boolean }> {
  const { ctx, params } = opts
  let asset: Asset | null
  let autoSelected = false
  if (opts.strict) {
    // 优先级：批准 bgm 参考 > 本 run 已绑定（重合成/续跑不重复选曲、不重复付费）> 按冻结档补乐。
    asset = opts.strictBgmAssetId !== null ? await loadAssetById(opts.strictBgmAssetId) : await loadBgmAsset(ctx.run.id)
    if (!asset && opts.musicMode && opts.musicMode !== 'off') {
      const runMood = await aggregateRunMood(ctx)
      if (opts.musicMode === 'library') {
        const smart = await resolveAutoBgm(ctx, opts.total, runMood)
        if (smart) { asset = smart.asset; autoSelected = true }
      } else {
        // 生乐失败沿用既有降级（resolveSmartBgm 内部 log「已降级库内自动选曲」），绝不断链
        const moodPart = runMood.text ? `适合「${runMood.text}」` : '温暖抒情'
        const promptText = `${opts.musicStyle ? `${opts.musicStyle}，` : ''}${moodPart}的器乐背景音乐，无人声为主，约 ${Math.round(opts.total)} 秒`
        const smart = await resolveSmartBgm(ctx, 'music_gen', opts.total, promptText, runMood, opts.musicPin)
        if (smart) { asset = smart.asset; autoSelected = true }
      }
    }
  } else {
    asset = await loadBgmAsset(ctx.run.id)
  }
  let path: string | null = null
  if (asset) {
    if (asset.relPath && existsSync(absPathOf(asset.relPath))) path = absPathOf(asset.relPath)
    else ctx.log(`BGM 资产 #${asset.id} 文件缺失，已跳过混音`)
  }
  // 智能 BGM：非严格、未手绑且模板显式映射 bgm_mode 时自动补乐（auto 库内选曲 / music_gen 先 AI 生成再降级）
  const bgmModeRaw = typeof params['bgm_mode'] === 'string' ? String(params['bgm_mode']).trim() : ''
  if (!opts.strict && !asset && (bgmModeRaw === 'auto' || bgmModeRaw === 'music_gen')) {
    // 情绪聚合一次性计算，既供 auto 档内选曲，也作为 music_gen 缺省描述来源（避免重复编码）
    const runMood = await aggregateRunMood(ctx)
    const rawPrompt = typeof params['bgm_prompt'] === 'string' ? params['bgm_prompt'].trim() : ''
    const promptText = rawPrompt || (runMood.text ? `适合「${runMood.text}」的器乐背景音乐，无人声为主` : '温暖抒情的背景音乐，器乐为主，适合相册视频')
    const smart = await resolveSmartBgm(ctx, bgmModeRaw as 'auto' | 'music_gen', opts.total, promptText, runMood)
    if (smart) {
      asset = smart.asset
      path = smart.asset.relPath ? absPathOf(smart.asset.relPath) : null
      autoSelected = true
    }
  }
  return { asset, path, autoSelected }
}
```

注意：`autoSelected` 声明位置上移到分支之前（原来在 `:210`），非严格块的赋值与文案逐字保留。`resolveAutoBgm` / `resolveSmartBgm` 内部已经 `bindAsRunBgm`，严格分支不需要再绑一次。

- [ ] **Step 5: 合成入口传参**

`ffmpeg-merge/index.ts:375-379` 的调用改为：

```ts
  const { asset: bgmAsset, path: bgmPath, autoSelected: bgmAutoSelected } = await resolveMergeBgm({
    ctx,
    strict,
    params,
    total,
    strictBgmAssetId: recipe?.refs.find((r) => r.role === 'bgm')?.assetId ?? null,
    musicMode: recipe?.plan.music ?? null,
    musicPin: recipe?.endpoints.music ?? null,
    musicStyle: recipe?.plan.style ?? '',
  })
```

（保留该调用原有的其它实参不变；`recipe` 变量在 `:81` 已存在，`strict` 之外恒为 null。）

- [ ] **Step 6: 运行确认通过 + 回归**

```bash
cd apps/server
node --import tsx scripts/probe-easy-bgm.ts --section=compose
node_modules/.bin/tsc --noEmit
node --import tsx scripts/probe-bgm-library.ts
node --import tsx scripts/probe-bgm-mood.ts
node --import tsx scripts/probe-music-multi.ts
```

Expected: 全 PASS。溯源无需新增字段：合成快照 `bgm: { asset_id, volume, fade, auto_selected }`（`index.ts:688`）与 `recordMergeProvenance(bgmAssetId)`（`:586`）由 null 变实际 id 即验收点。

---

## Task 8: 成本与恢复面同源接线

**Files:**
- Modify: `apps/server/src/services/creation-chat/recipe.ts:96-113`（`remainingUnpriced`）、`:124-160`（`describeRunConfigDrift`）
- Modify: `apps/server/src/services/creation-chat/execution.ts:143-157`（`rePinEndpoint`）、`:188/:193`（联合类型）、`:239`（续跑未计价）、`:243/:301-310`（预算）
- Modify: `apps/server/src/routes/runs.ts:148`、`apps/server/src/services/creation-chat/projection.ts:197`
- Modify: `apps/web/src/lib/confirm.ts:59-70`
- Test: `apps/server/scripts/probe-easy-bgm.ts`（`resume` 节替换占位）

**Interfaces:**
- Produces: `remainingUnpriced(recipe, tasks, musicPending?: boolean)`（默认 `true`，保守：宁可多问一次，不可漏计费）；`rePinEndpoint(service: 'audio'|'image'|'video'|'music', pin)`；`remainingCost(recipe, tasks, musicPending?: boolean)`。
- Consumes: `loadBgmAsset(runId)`（三处调用点各查一次；`recipe.ts` 不得 import `compose-config`，否则与 Task 1 守卫成环）。

- [ ] **Step 1: 写失败断言（替换 `resume` 节）**

```ts
    resume: async () => {
      const { remainingUnpriced, describeRunConfigDrift } = await import('../src/services/creation-chat/recipe')
      const { loadBgmAsset } = await import('../src/services/compose-config')
      const { registerAsset, relPathOf, absPathOf } = await import('../src/services/storage')
      await seedEndpoints({ withMusic: true, unpriced: ['music'] })
      const easy = await makeEasyRun('slideshow', { music: 'generated' })
      const recipe = (await import('../src/services/creation-chat/recipe')).recipeOf(easy.run)!
      check(!!recipe.endpoints.music && recipe.endpoints.music.unitPrice === null, '生乐未计价档随 recipe 冻结')
      const unbound = await loadBgmAsset(easy.run.id)
      check(unbound === null, '夹具起点：本 run 尚无已绑定乐曲')
      const pending = remainingUnpriced(recipe, [], true)
      check(pending.some((s) => s.includes('fun-music-v1') && s.includes('AI 生乐')), '未绑定乐曲 → 续跑未计价项列出生乐（中文标签）')
      check(remainingUnpriced(recipe, [], false).every((s) => !s.includes('AI 生乐')), '已有绑定乐曲 → 不再列生乐（复用不重复计费）')
      check(remainingUnpriced(recipe, []).some((s) => s.includes('AI 生乐')), '第三参缺省保守为 true（宁可多问一次）')

      const rel = relPathOf(easy.projectId, 'audio', 'probe-bound.mp3')
      mkdirSync(join(absPathOf(rel), '..'), { recursive: true })
      writeFileSync(absPathOf(rel), Buffer.from('ID3 bound'))
      const bound = await registerAsset(easy.projectId, { name: 'probe-bound.mp3', kind: 'audio', purpose: 'bgm', relPath: rel, ext: 'mp3', mime: 'audio/mpeg', fileSize: 9, duration: 30, tags: [], params: {}, runId: easy.run.id })
      check(remainingUnpriced(recipe, [], (await loadBgmAsset(easy.run.id)) === null).length === 0 || !remainingUnpriced(recipe, [], (await loadBgmAsset(easy.run.id)) === null).some((s) => s.includes('AI 生乐')), '真绑定后按同一判据不再列生乐')
      void bound

      // 漂移：删掉音乐实例 → describeRunConfigDrift 报告 music（run 需处于 failed/cancelled）
      await db.update(pipelineRuns).set({ status: 'failed', updatedAt: Date.now() }).where(eq(pipelineRuns.id, easy.run.id))
      const failedRun = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, easy.run.id)))[0]!
      check((await describeRunConfigDrift(failedRun)).length === 0, '实例仍在 → 无漂移')
      await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, 'music'))
      const drift = await describeRunConfigDrift(failedRun)
      check(drift.some((d) => d.service === 'music' && d.from === 'fun-music-v1'), '音乐实例不可解析 → 报告 music 漂移（与 audio/image/video 同判据）')
    },
```

注：`registerAsset` 是否接受 `runId` 入参以其实际签名为准；若不接受，改用产品既有绑定入口 `bindAsRunBgm`（`smart-bgm.ts:31`）生成前置状态，不得直插资产行绕过绑定口径。

- [ ] **Step 2: 运行确认失败**

```bash
cd apps/server
node --import tsx scripts/probe-easy-bgm.ts --section=resume
```

Expected: 生乐未计价与 music 漂移断言 FAIL（当前 `remainingUnpriced` 无第三参、漂移循环不含 music）。

- [ ] **Step 3: 实现 recipe 侧**

`remainingUnpriced` 签名与末尾：

```ts
export function remainingUnpriced(
  recipe: CreationRecipe,
  tasks: Array<{ kind: string; status: string; params: string | null }>,
  /** 本 run 是否仍可能出乐（调用点按 loadBgmAsset(runId)===null 传入）；缺省 true = 保守多问一次 */
  musicPending = true,
): string[] {
```

在 `push(recipe.endpoints.video, …)` 之后加：

```ts
  if (musicPending) push(recipe.endpoints.music, 'AI 生乐', 1)
```

`describeRunConfigDrift` 在 `if (recipe.asr) {…}` 块之后、`return drift` 之前加：

```ts
  if (recipe.endpoints.music) {
    const pin = recipe.endpoints.music
    try { await resolveEndpoint('music', pin.provider, pin) }
    catch {
      let to: string | null = null
      try { to = (await resolveEndpoint('music', pin.provider, { configId: pin.configId })).model ?? null } catch { /* 当前实例不可用 */ }
      drift.push({ service: 'music', from: pin.model, to })
    }
  }
```

- [ ] **Step 4: 实现执行侧与三处调用点**

`execution.ts` `rePinEndpoint`：

```ts
async function rePinEndpoint(service: 'audio' | 'image' | 'video' | 'music', pin: EndpointSnapshot): Promise<EndpointSnapshot> {
```

`spec` 三元链加 music 分支（放在最前，避免落进 image 兜底）：

```ts
  const spec = service === 'music'
    ? ({ kind: 'music', unit: 'second' } as const)
    : service === 'audio'
      ? ({ kind: 'tts', unit: 'char' } as const)
      : service === 'video'
        ? ({ kind: 'video', unit: 'second' } as const)
        : ({ kind: 'image', unit: 'image' } as const)
```

漂移重钉循环（`:188` / `:193`）的两处强制转换改为 `service as 'audio' | 'image' | 'video' | 'music'`（`Object.entries(recipe.endpoints)` 天然覆盖新增 music 键）。

续跑未计价（`:239`）与预算（`:243`）：

```ts
    const musicPending = (await loadBgmAsset(src.id)) === null
    const unpriced = remainingUnpriced(recipe, tasks, musicPending)
```
```ts
    const budget = await checkBudget({ projectId: s.projectId, estimatedCost: remainingCost(recipe, tasks, musicPending) })
```

import 段加 `loadBgmAsset`（来自 `../compose-config`；`execution.ts → compose-config` 方向不构成环，`compose-config` 只反向依赖 `creation-chat/recipe`）。

`remainingCost` 签名加第三参并在 `return cost` 前加：

```ts
function remainingCost(recipe: CreationRecipe, tasks: Array<{ kind: string; status: string; params: string | null }>, musicPending = true): number {
```
```ts
  if (musicPending) cost += (recipe.endpoints.music?.unitPrice ?? 0) * recipe.plan.duration
```

`routes/runs.ts:148` 与 `creation-chat/projection.ts:197` 两处调用点各改为：

```ts
remainingUnpriced(recipe, tasks, (await loadBgmAsset(run.id)) === null)
```

（两文件按既有 import 风格补 `loadBgmAsset`；`projection.ts` 已 import `readComposeConfig`，同一行来源追加即可。若该处变量名不是 `run`，用作用域内真实的 run 行变量。）

`apps/web/src/lib/confirm.ts:59-70` 标签映射加一行：

```ts
        music: 'AI 生乐',
```

- [ ] **Step 5: 运行确认通过 + 全量类型/回归**

```bash
cd apps/server
node --import tsx scripts/probe-easy-bgm.ts --section=resume
node_modules/.bin/tsc --noEmit
node --import tsx scripts/probe-m42.ts
node --import tsx scripts/probe-run-recovery.ts
cd ../web
node_modules/.bin/vue-tsc --noEmit
```

Expected: 全 PASS。既有 `remainingUnpriced(recipe, tasks)` 两参调用因默认 `true` 而语义不变（无 music 快照的存量 recipe 自然不新增项）。

---

## Task 9: 确认卡配乐三档组件

**Files:**
- Create: `apps/web/src/views/easy-create/CreationMusic.vue`
- Modify: `apps/web/src/views/easy-create/CreationStartupOptions.vue:6-7`（import）、`:15-24`（props）、`:50`（expose 不变）、`:60-70`（挂载点）
- Modify: `apps/web/src/views/easy-create/CreationPlanCard.vue:366`
- Modify: `apps/web/src/views/easy-create/use-creation-chat.ts`（`setMusic` + 暴露面）

**Interfaces:**
- Consumes: Task 6 的 `creationChatApi.bindMusic` 与 `musicPreview` 类型；`props.s`（`CreationPlanCard` 已持有整个 composable）。
- Produces: `setMusic(mode): Promise<void>`（走 `state.busyAction` + `commit`，与 `refreshPreflight` 同范式）；`CreationMusic.vue` props `{ preview, mode, busy }` + emit `pick`。

- [ ] **Step 1: composable 加动作**

`use-creation-chat.ts` 在 `refreshPreflight`（`:287-299`）之后加：

```ts
/** 改配乐档位：立即写服务端（重跑预检 + 重算哈希），因此确认按钮回到未确认态，须重新点「开始制作」。 */
async function setMusic(mode: 'library' | 'generated' | 'off'): Promise<void> {
  const id = state.currentId
  if (!id || state.busyAction) return
  state.busyAction = true
  state.error = ''
  try {
    commit(id, await creationChatApi.bindMusic(id, mode))
  } catch (e) {
    if (id === state.currentId) state.error = errText(e)
  } finally {
    state.busyAction = false
  }
}
```

并在 `useEasyCreate()` 返回对象（`:760` 附近 `refreshPreflight` 同段）加 `setMusic,`。

- [ ] **Step 2: 新建组件**

创建 `apps/web/src/views/easy-create/CreationMusic.vue`：

```vue
<script setup lang="ts">
/**
 * 确认卡配乐三档：库内自动选曲（免费）/ AI 生乐（供应商计费）/ 不配乐。
 * 判据全部来自服务端 musicPreview（前端不另算一套可用性）：曲库为空时库内档禁用并原样显示服务端拒绝文案；
 * 生乐未计价时并显徽标，费用接受复用既有「接受未计价项」勾选，不新增第二个费用确认控件。
 * 改档是立即写入口（服务端重跑预检 + 重算 planHash），因此改完须重新确认方案。
 */
import type { CreationPreflight } from '../../lib/types/creation-chat'

type MusicMode = 'library' | 'generated' | 'off'
const props = defineProps<{
  preview: NonNullable<CreationPreflight['musicPreview']>
  mode: MusicMode | undefined
  busy: boolean
}>()
const emit = defineEmits<{ (e: 'pick', mode: MusicMode): void }>()

const current = (): MusicMode => props.mode ?? props.preview.mode
const libraryBlocked = (): boolean => props.preview.library.count === 0
const generatedBlocked = (): boolean => props.preview.generated?.available === false
const unpriced = (): boolean => props.preview.generated?.unitPrice === null

function pick(mode: MusicMode): void {
  if (props.busy || mode === current()) return
  if (mode === 'library' && libraryBlocked()) return
  if (mode === 'generated' && generatedBlocked()) return
  emit('pick', mode)
}
</script>

<template>
  <section class="ec-music">
    <h4 class="ec-music-title">背景音乐</h4>
    <p class="ec-music-hint">改配乐方式需重新确认方案后才会开始制作。</p>

    <label class="ec-music-opt" :class="{ 'is-disabled': libraryBlocked() || busy }">
      <input type="radio" name="ec-music" value="library" :checked="current() === 'library'" :disabled="libraryBlocked() || busy" @change="pick('library')" />
      <span class="ec-music-body">
        <span class="ec-music-name">库内自动选曲<span class="ec-music-free">免费</span></span>
        <span class="ec-music-sub">
          候选 {{ preview.library.count }} 段<template v-if="preview.library.unlicensed > 0">（其中 {{ preview.library.unlicensed }} 段无授权标注）</template>
        </span>
        <span v-if="libraryBlocked()" class="ec-music-blocked">
          当前没有可用背景音乐：曲库为空。可在对话里挂一段音频作为参考、改用 AI 生成配乐，或选择不配乐。
        </span>
      </span>
    </label>

    <label class="ec-music-opt" :class="{ 'is-disabled': generatedBlocked() || busy }">
      <input type="radio" name="ec-music" value="generated" :checked="current() === 'generated'" :disabled="generatedBlocked() || busy" @change="pick('generated')" />
      <span class="ec-music-body">
        <span class="ec-music-name">
          AI 生成配乐
          <span v-if="unpriced()" class="ec-music-badge">未计价</span>
        </span>
        <span class="ec-music-sub">
          <template v-if="preview.generated?.available">{{ preview.generated.provider }} / {{ preview.generated.model }}<template v-if="preview.generated.unitPrice !== null">（约 ¥{{ preview.generated.unitPrice }}/秒，按成片时长预估）</template></template>
          <template v-else>请在 AI 配置启用音乐实例，或改用库内配乐 / 不配乐</template>
        </span>
        <span v-if="unpriced() && preview.generated?.available" class="ec-music-sub">价格未知：确认方案时需勾选「接受未计价项」。</span>
      </span>
    </label>

    <label class="ec-music-opt" :class="{ 'is-disabled': busy }">
      <input type="radio" name="ec-music" value="off" :checked="current() === 'off'" :disabled="busy" @change="pick('off')" />
      <span class="ec-music-body">
        <span class="ec-music-name">不配乐</span>
        <span class="ec-music-sub">成片只有旁白与画面音。</span>
      </span>
    </label>

    <p v-if="libraryBlocked()" class="ec-music-hint">
      也可以回到对话附件区挂一段音频作为参考；挂上后需重新规划才会进入方案参考，不是即时生效。
    </p>
  </section>
</template>

<style scoped>
/* 与 CreationResolution 的 .ec-res 同族版式：主控件与说明分行，触控区 ≥44px，颜色只用系统令牌 */
.ec-music { margin: 0 0 12px; }
.ec-music-title { margin: 0 0 4px; font-size: 14px; }
.ec-music-hint { margin: 0 0 8px; color: var(--text-muted); font-size: 12px; line-height: 1.6; }
.ec-music-opt {
  display: flex; gap: 8px; align-items: flex-start; min-height: 44px; padding: 8px 10px;
  border: 1px solid var(--border); border-radius: 8px; background: var(--panel-2); margin-bottom: 6px; cursor: pointer;
}
.ec-music-opt.is-disabled { opacity: 0.55; cursor: not-allowed; }
.ec-music-body { display: flex; flex-direction: column; gap: 2px; }
.ec-music-name { font-size: 13px; display: flex; align-items: center; gap: 6px; }
.ec-music-sub { color: var(--text-muted); font-size: 12px; line-height: 1.5; }
.ec-music-blocked { color: var(--danger); font-size: 12px; line-height: 1.5; }
.ec-music-free { color: var(--text-muted); font-size: 11px; }
.ec-music-badge { border: 1px solid var(--warning); color: var(--warning); border-radius: 4px; font-size: 11px; padding: 0 4px; }
</style>
```

样式令牌名以 `CreationResolution.vue` / `CreationBrand.vue` 实际使用者为准（`--panel-2` / `--border` / `--text-muted` 已在该族使用）；`--danger` / `--warning` 若项目未定义，改用该族既有的错误/警示令牌，不得新造颜色值。

- [ ] **Step 3: 挂载与接线**

`CreationStartupOptions.vue`：import 段加 `import CreationMusic from './CreationMusic.vue'`；props 加

```ts
  musicBusy?: boolean
```

并加 `const emit = defineEmits<{ (e: 'pickMusic', mode: 'library' | 'generated' | 'off'): void }>()`；在 `<CreationResolution …>` 与 `<CreationBrand …>` 之间插入：

```html
  <!-- 配乐：仅服务端透出 musicPreview 时展示（存量方案为 null → 不打扰） -->
  <CreationMusic
    v-if="pf?.musicPreview"
    :preview="pf.musicPreview"
    :mode="plan?.music"
    :busy="musicBusy ?? false"
    @pick="(m) => emit('pickMusic', m)"
  />
```

`CreationPlanCard.vue:366` 的挂载改为：

```html
        <CreationStartupOptions ref="optBox" :pf="pf" :plan="plan" :music-busy="s.state.busyAction" @pick-music="s.setMusic" />
```

（`s` 为该组件既有 props；`state.busyAction` 与 `setMusic` 的暴露名以 Task 9 Step 1 与本文件实际写法为准。）

- [ ] **Step 4: 类型检查与构建**

```bash
cd apps/web
node_modules/.bin/vue-tsc --noEmit
node_modules/.bin/vite build
```

Expected: 均零错误。

- [ ] **Step 5: 浏览器走查（可见画布档）**

在本地 dev 上覆盖四种确认卡状态并截图存 `.superpowers/tmp-audit/`：
1. 有曲库候选：三档可选，库内档默认选中，副标题显示候选数；
2. 空曲库：库内档禁用并显示服务端拒绝文案 + 三条出路 + 「挂参考需重新规划」提示；切到「不配乐」后预检通过、可确认；
3. 已配音乐实例且有价：AI 档显示 provider/model 与单价；改到 AI 档后确认按钮回到未确认态，重新点「开始制作」才启动；
4. 无音乐实例：AI 档禁用并显示可行动文案；未计价实例：显示「未计价」徽标，未勾「接受未计价项」时确认被拒。

同时验证存量会话（无 `musicPreview`）确认卡不出现配乐区块。未走查的项在报告写 ⏳，不折算通过。

---

## Task 10: 全量回归、文档回写与收官报告

**Files:**
- Modify: `docs/records/轻松创作配乐-design.md`（「明确不做」补一条）
- Modify: `docs/acceptance.md`、`docs/milestones.md`
- Create: `docs/records/轻松创作配乐-验收报告.md`
- Test: 全量探针 + 两端类型 + 构建 + 注释门禁

- [ ] **Step 1: 设计文档补记本轮裁定**

`docs/records/轻松创作配乐-design.md` 的「明确不做」列表追加：

```markdown
- 旁白链复用视频模型自带的原生音轨：`ffmpeg-merge/args.ts` 在旁白路线显式丢弃模型音轨，
  免费的逐帧对齐环境音因此从未进入成片。本轮只接 BGM，该缺口独立立项（涉及音轨保留策略与混音优先级）。
```

- [ ] **Step 2: 全量门禁**

```bash
cd apps/server
node --import tsx scripts/run-probes.ts --fail-fast
node_modules/.bin/tsc --noEmit
node --import tsx scripts/check-comment-pointers.ts
node --import tsx scripts/validate-templates.ts
cd ../web
node_modules/.bin/vue-tsc --noEmit
node_modules/.bin/vite build
node_modules/.bin/prettier --check src
```

Expected: 全绿。任何既有探针变红都按「本轮引入的回归」处理：修实现或按新语义更新断言并在报告逐条写明理由，绝不放宽判据凑绿。

- [ ] **Step 3: 本轮探针全节复核**

```bash
cd apps/server
node --import tsx scripts/probe-easy-bgm.ts
```

Expected: 七节全 PASS，无占位断言残留（`grep -n "尚未实现" scripts/probe-easy-bgm.ts` 应无匹配）。

- [ ] **Step 4: 文档回写**

`docs/acceptance.md` 与 `docs/milestones.md` 按仓库既有体例追加本轮条目：配乐三档、空库闸门、改档作废确认、工作台写面诚实拒绝、成本恢复同源；真链路（AI 生乐实际出音）标注「⏳ 未验收（需单独授权，会产生供应商费用）」。

创建 `docs/records/轻松创作配乐-验收报告.md`，逐项列出：探针节 → 断言数 → 结果；门禁命令 → 结果；浏览器走查四态 → 截图路径与结论；真链路 → ⏳；本轮裁定（生乐钉批准实例与单价、守卫不扩到移除入口、旁白原生音轨不在本轮）→ 理由与代价。

- [ ] **Step 5: 清理与交付**

```bash
cd /d/work/AI/Agent/agencys-content-studio
git status --short
```

确认无临时文件落在 `.superpowers/tmp-audit/` 之外；删除本轮自建的临时产物（保留走查截图至报告引用完成）。不提交 Git：向用户交付按任务分层的提交命令清单（每任务一条，含 `git add` 具体文件名），由用户在里程碑统一执行。

---

## Self-Review

**规格覆盖核对（spec → task）：**

| 规格节 | 落点 |
| --- | --- |
| §3 契约 `plan.music` + `musicBindSchema` | Task 3 |
| §4 规划剥键写默认档 + 可见说明 | Task 5 |
| §5.1 `countBgmCandidates` 只读统计 | Task 4 Step 3 |
| §5.2 档位闸门表（含缺省无闸） | Task 4 Step 1/4 |
| §5.3 生乐快照 + 预估 + 预算 | Task 4 Step 4 |
| §5.4 `musicPreview` 顶层透出 | Task 4 Step 4 |
| §6.1 recipe `endpoints.music` + 互斥 | Task 3 |
| §6.2 严格分支四步 + 非严格不动 | Task 7 |
| §6.3 溯源（无新增字段） | Task 7 Step 6 验收点 |
| §7 漂移 / 未计价 / 重钉 / 预算 + 前端标签 | Task 8 |
| §8 四个绑定守卫 + 前端隐藏 + 音量开放 | Task 1 / Task 2 |
| §9 `CreationMusic.vue` + PATCH + 重新确认 | Task 6 / Task 9 |
| §10 十项验证 | Task 1–9 探针节 + Task 10 全量；真链路 ⏳ |
| §11 风险对策（空库常态 / 情绪降级 / 时长不变 / 默认档与零漂移 / 参考优先） | Task 4 空库断言、Task 7 参考优先与复用断言、Task 3 零漂移断言 |
| §12 明确不做（含新增原生音轨缺口） | Task 10 Step 1 |

**类型一致性核对：** `countBgmCandidates(projectId, runId?)`、`musicPreview` 形状、`resolveMergeBgm` 三新键（`musicMode` / `musicPin` / `musicStyle`）、`resolveSmartBgm` 第六参 `pin`、`generateMusicAsset` 第三参 `pin`、`remainingUnpriced` / `remainingCost` 第三参 `musicPending`、`rePinEndpoint` 四值联合、`bindCreationMusic(id, raw)`、`creationChatApi.bindMusic(id, mode)`、`setMusic(mode)` —— 前后任务用名一致。

**已知执行期需现场核对项（不是占位符，是夹具适配点）：** `createSession` 的指定项目入参名（Task 5）、`registerAsset` 是否接受 `runId`（Task 8，否则改走 `bindAsRunBgm`）、`StepContext` 最小字段集（Task 7）、样式令牌名（Task 9）。每项都给了确定判据与替代路径，实现者读源码即可定值，不得为探针改产品代码。