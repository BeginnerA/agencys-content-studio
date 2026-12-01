# 共享 action 按链分派（tts 首切片）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让引擎按 run 的链身份选择 action 与设置解析器，并用 `tts` 证明同一 action key 可以同时拥有通用实现和轻松创作严格实现。

**Architecture:** 在 `pipeline` 内新增中立链判定、链级注册表和设置解析器注册表；产品组合根注册轻松创作的 `tts` 变体与冻结设置解析器。action key 与模板快照保持不变；新 run 显式冻结链身份，存量 `NULL` 在启动时按持久创作证据回填，未分类或非法身份一律拒绝执行。后续共享 action 沿用同一机制迁移。

**Tech Stack:** TypeScript、tsx、Hono、drizzle-orm/libsql、现有探针体系。

**Spec:** `docs/superpowers/plans/2026-11-20-pipeline-dependency-inversion.md`、`docs/records/架构整改-依赖方向-落地记.md`。

## Global Constraints

- 本轮只实施 #8 的第一切片，不迁移 `subtitle`、`ai_image`、`ai_video`、`ffmpeg_merge`，不实施音效 A。
- 不新增依赖；允许为运行链身份增加 `pipeline_runs.chain_kind` 及对应启动 DDL/注释同步，不改变其他业务表结构；不提交或推送 Git。
- action key 不变；`loader.KNOWN_ACTIONS` 继续保持独立静态声明，不得从注册表派生。
- `chainKind=easy` 走轻松创作变体；`chainKind=route` 走通用实现；新 run 必须显式冻结两者之一。存量 `NULL` 在启动时逐行使用完整 `recipeSchema` 校验批准证据：会话存在时核对项目、run、session 归属与 `approvedPlan` 内容一致；会话已删除时核对冻结模板摘要。无证据或任何校验失败者冻结为 route；回填前或非法身份一律 fail-closed，不按实时 YAML 猜链。
- 基座不得 import `services/creation-chat`；产品可以 import 基座。
- 注释与探针文案自解释，不写外部编号指针；单文件不超过 800 行。
- 临时审计产物只放 `.superpowers/tmp-audit/`，收尾删除。

---

### Task 1: 写链分派探针并确认 RED

**Files:**
- Create: `apps/server/scripts/probe-action-dispatch.ts`

**Interfaces:**
- Consumes: 现有 `isolatedEnv`、`makeChecker`、`runSections`。
- Produces: 独立探针 `action-dispatch`，覆盖注册表、链身份、设置解析和真实 engine 分派。

- [x] **Step 1: 写失败探针**

创建 `probe-action-dispatch.ts`，先调用 `isolatedEnv('action-dispatch', { bridge: ['templates'] })`，再动态 import 源码。探针分四节：

```ts
const { cleanup } = isolatedEnv('action-dispatch', { bridge: ['templates'] })

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const checker = makeChecker(createLogger('probe-action-dispatch'))
  const { check } = checker

  const registry = async (): Promise<void> => {
    const { registerAction, registerChainAction, getAction, listActionKeys } =
      await import('../src/pipeline/action-registry')
    const fn = async () => ({ assetIds: [] })
    const key = 'probe_chain_registry'
    registerAction(key, fn)
    registerChainAction(key, 'easy', async () => ({ assetIds: [1] }))
    registerChainAction(key, 'pro', async () => ({ assetIds: [2] }))
    check(getAction(key) === fn, '省略 chain 时取得默认实现')
    check(getAction(key, 'easy') !== fn, '指定 easy 时取得链级实现')
    check(getAction(key, 'pro') !== getAction(key, 'easy'), '同一 key 的 easy/pro 实现相互独立')
    check(listActionKeys().filter((k) => k === key).length === 1, '多链变体在 key 清单中去重')
    let duplicate = false
    try { registerChainAction(key, 'easy', fn) } catch { duplicate = true }
    check(duplicate, '同一 key 同一链槽重复注册必须抛错')
    let missing = false
    try { getAction('probe_missing_action', 'easy') } catch { missing = true }
    check(missing, '未知 key 在指定链时仍抛错')
  }

  const chain = async (): Promise<void> => {
    const { actionChainOf } = await import('../src/pipeline/chain')
    check(actionChainOf({ templateKey: 'easy-video', chainKind: 'easy' }) === 'easy', '显式 easy 标记优先')
    check(actionChainOf({ templateKey: 'easy-video', chainKind: 'route' }) === 'pro', '显式 route 标记压过模板可见性')
    let nullEasy = false
    try { actionChainOf({ templateKey: 'easy-video', chainKind: null }) } catch { nullEasy = true }
    check(nullEasy, '未回填的 NULL 链身份必须抛错，禁止按实时模板猜链')
    let nullPro = false
    try { actionChainOf({ templateKey: 'quick-video', chainKind: null }) } catch { nullPro = true }
    check(nullPro, '未回填的专业模板 NULL 同样不得静默降级为通用链')
  }

  const settings = async (): Promise<void> => {
    const { registerRunSettingsResolver, resolveRunSettings } =
      await import('../src/pipeline/run-settings')
    registerRunSettingsResolver('easy', async (_run, action, defaults) =>
      action === 'tts' ? { ...defaults, audio: { frozen: true } } : null)
    const run = { id: 1, projectId: 1, templateKey: 'easy-video', chainKind: 'easy' } as never
    const resolved = await resolveRunSettings('easy', run, 'tts', { audio: { frozen: false } })
    check(resolved?.audio?.frozen === true, 'easy 设置解析器接收 action 与默认设置')
    check(await resolveRunSettings('pro', run, 'tts', { audio: { frozen: false } }) === null,
      '未注册的 pro 解析器回退默认设置')
    let duplicate = false
    try { registerRunSettingsResolver('easy', async () => null) } catch { duplicate = true }
    check(duplicate, '同一链设置解析器重复注册必须抛错')
  }

  const engineDispatch = async (): Promise<void> => {
    const { db, initDb } = await import('../src/db')
    const { projects, pipelineRuns } = await import('../src/db/schema')
    const { loadTemplate } = await import('../src/pipeline/loader')
    const { registerChainAction } = await import('../src/pipeline/action-registry')
    const { backfillLegacyRunChains } = await import('../src/services/creation-chat/chain-backfill')
    const { engine } = await import('../src/pipeline/engine')
    await initDb()
    const now = Date.now()
    const [project] = await db.insert(projects).values({ name: '链分派探针', createdAt: now, updatedAt: now }).returning()
    const calls: string[] = []
    registerChainAction('literal', 'easy', async () => { calls.push('easy'); return { assetIds: [] } })
    registerChainAction('literal', 'pro', async () => { calls.push('pro'); return { assetIds: [] } })
    const template = structuredClone(loadTemplate('easy-video'))
    template.key = 'probe-action-chain-engine'
    template.steps = [{ key: 'only', action: 'literal', inputs: {}, params: { payload: 'ok' } }]
    const settle = async (id: number): Promise<void> => {
      for (let i = 0; i < 200 && engine.isRunning(id); i++) await new Promise((r) => setTimeout(r, 25))
    }
    for (const chainKind of ['easy', 'route', null] as const) {
      const [run] = await db.insert(pipelineRuns).values({
        projectId: project!.id, templateKey: template.key, templateSnapshot: JSON.stringify(template),
        input: '{}', chainKind, status: 'queued', createdAt: now, updatedAt: now,
      }).returning()
      if (chainKind === null) await backfillLegacyRunChains()
      engine.startRun(run!.id)
      await settle(run!.id)
    }
    check(JSON.stringify(calls) === JSON.stringify(['easy', 'pro', 'pro']),
      'engine 对 easy、route 与回填后的存量 NULL 分别选择实现')
  }

  await runSections({
    log: createLogger('probe-action-dispatch'), title: 'action chain dispatch', checker,
    sections: ['registry', 'chain', 'settings', 'engine'], cleanup,
    runners: { registry, chain, settings, engine: engineDispatch },
  })
}

void main()
```

- [x] **Step 2: 运行探针确认 RED**

Run: `cd apps/server && npx tsx scripts/probe-action-dispatch.ts`

Expected: 因 `pipeline/chain`、`pipeline/run-settings` 或 `registerChainAction` 尚不存在而失败；保留输出到 `.superpowers/tmp-audit/action-dispatch-red.log`。

### Task 2: 实现中立链判定、链级注册表和设置解析反转

**Files:**
- Create: `apps/server/src/pipeline/chain.ts`
- Create: `apps/server/src/pipeline/run-settings.ts`
- Create: `apps/server/src/services/creation-chat/chain-backfill.ts`
- Modify: `apps/server/src/pipeline/action-registry.ts`
- Modify: `apps/server/src/pipeline/context.ts`
- Modify: `apps/server/src/pipeline/engine.ts`
- Modify: `apps/server/src/services/run-create.ts`
- Modify: `apps/server/src/index.ts`
- Modify: `apps/server/src/db/schema.ts`
- Modify: `apps/server/src/db/index.ts`
- Modify: `apps/server/src/services/creation-chat/recipe.ts`
- Modify: `apps/server/src/services/creation-chat/projection.ts`
- Modify: `apps/server/src/services/compose-config.ts`
- Modify: `apps/server/src/services/rework/compose-input-preview.ts`
- Modify: `apps/server/src/pipeline/actions/ffmpeg-merge/index.ts`
- Modify: `apps/server/scripts/probe-m42.ts`

**Interfaces:**
- Produces: `ActionChain = 'easy' | 'pro'`、`actionChainOf(run)`、`isEasyChainRun(run)`。
- Produces: `registerAction(key, fn)`、`registerChainAction(key, chain, fn)`、`getAction(key, chain?)`。
- Produces: `RunSettings`、`RunSettingsResolver`、`registerRunSettingsResolver`、`resolveRunSettings`。

- [x] **Step 1: 新增中立链判定**

```ts
import type { PipelineRun } from '../db/schema'

export type ActionChain = 'easy' | 'pro'

export function actionChainOf(run: Pick<PipelineRun, 'templateKey' | 'chainKind'>): ActionChain {
  if (run.chainKind === 'easy') return 'easy'
  if (run.chainKind === 'route') return 'pro'
  throw new Error(`run「${run.templateKey}」缺少有效运行链身份（chain_kind=${String(run.chainKind)}），请先完成存量链回填后再执行`)
}

export const isEasyChainRun = (run: Pick<PipelineRun, 'templateKey' | 'chainKind'>): boolean =>
  actionChainOf(run) === 'easy'
```

`createRunRow` 为新 run 显式写入 `easy` 或 `route`；`chain-backfill.ts` 在启动时逐行使用完整 `recipeSchema` 校验批准 recipe。`input.recipe` 指向的会话存在时，必须同项目、同 run，且会话 `approvedPlan` 与 input recipe 的完整批准内容一致；指向的会话已删除时，仅在该 run 没有任何关联会话且冻结模板摘要匹配时接受。input 缺失或无效时，可用同项目、同 run 会话的完整 `approvedPlan` 作为证据。普通 template/synth/chain 路由关联不算批准证据；其余 `NULL` 冻结为 `route`。回填失败阻止启动，执行层不读取实时模板可见性。

将 `recipe.ts` 的内部调用与所有消费者的 import 改为 `pipeline/chain`；`probe-m42.ts` 从新模块取 `isEasyChainRun`，`isCreationTemplate` 仍从产品模块取得。

- [x] **Step 2: 注册表改为 key → chain slot**

```ts
import type { ActionChain } from './chain'

type Slot = ActionChain | 'default'
const registry = new Map<string, Map<Slot, ActionFn>>()

export function registerAction(key: string, fn: ActionFn): void {
  registerSlot(key, 'default', fn)
}

export function registerChainAction(key: string, chain: ActionChain, fn: ActionFn): void {
  registerSlot(key, chain, fn)
}

export function getAction(key: string, chain?: ActionChain): ActionFn {
  const slots = registry.get(key)
  const fn = chain ? slots?.get(chain) ?? slots?.get('default') : slots?.get('default')
  if (!fn) throw new Error(`action「${key}」未注册`)
  return fn
}

export function listActionKeys(): string[] {
  return [...registry.keys()]
}
```

`registerSlot` 对同 key 同槽重复注册抛错，错误文案带 key 与槽名；跨链注册允许。

- [x] **Step 3: 新增设置解析器注册表**

将 `RunSettings` 接口从 `context.ts` 移到 `run-settings.ts`，并提供：

```ts
export type RunSettingsResolver = (
  run: PipelineRun,
  action: string,
  defaults: RunSettings,
) => Promise<RunSettings | null>

const resolvers = new Map<ActionChain, RunSettingsResolver>()

export function registerRunSettingsResolver(chain: ActionChain, resolver: RunSettingsResolver): void
export function resolveRunSettings(
  chain: ActionChain,
  run: PipelineRun,
  action: string,
  defaults: RunSettings,
): Promise<RunSettings | null>
```

重复链注册抛错；未注册链返回 `null`。`context.ts` 先计算原有默认设置，再调用 `resolveRunSettings(actionChainOf(run), run, def.action, defaults)`，非空结果覆盖默认值。

- [x] **Step 4: engine 使用链身份分派**

在唯一 action 解析点改为：

```ts
const action = getAction(def.action, actionChainOf(run))
```

- [x] **Step 5: 运行探针验证 GREEN**

Run: `cd apps/server && npx tsx scripts/probe-action-dispatch.ts`

Expected: 四节全部通过；engine 调用序列严格为 `easy → pro → pro`。

### Task 3: 迁移 tts 严格实现并收口创建/恢复入口

**Files:**
- Move: `apps/server/src/pipeline/actions/strict-tts.ts` → `apps/server/src/services/creation-chat/actions/strict-tts.ts`
- Modify: `apps/server/src/pipeline/actions/tts.ts`
- Modify: `apps/server/src/services/creation-chat/actions/index.ts`
- Modify: `apps/server/src/services/creation-chat/recipe.ts`
- Modify: `apps/server/src/routes/runs.ts`
- Modify: `apps/server/src/services/workflow.ts`

**Interfaces:**
- Consumes: Task 2 的链级注册表与设置解析器。
- Produces: 组合根同时注册 `tts/easy` 与 `easy` settings resolver；默认 `tts` 仅保留通用配音。

- [x] **Step 1: 移动严格实现并修正 import**

移动文件后仅调整路径：`recipeOf` 改为 `../recipe`，`StepContext` 与 `StepResult` 改为 `../../../pipeline/...`，`strictVoicePlan` 改为 `../../../pipeline/actions/ffmpeg-merge/strict`。实现逻辑不变。

- [x] **Step 2: 基座 tts 移除严格分支**

删除 `strictTts` import 与以下分支，通用 `tts` 不再读取产品方案：

```ts
if (ctx.def.params?.strict_delivery === true) return strictTts(ctx)
```

- [x] **Step 3: 产品组合根注册同 key 变体与设置解析器**

```ts
import { registerAction, registerChainAction } from '../../../pipeline/action-registry'
import { registerRunSettingsResolver } from '../../../pipeline/run-settings'
import { frozenSettings } from '../recipe'
import { strictTts } from './strict-tts'

export function registerCreationChatActions(): void {
  registerAction('dialogue_subtitle', dialogueSubtitle)
  registerChainAction('tts', 'easy', strictTts)
  registerRunSettingsResolver('easy', frozenSettings)
}
```

- [x] **Step 4: resume 按 run 链判定**

`runs.ts` 删除 `isCreationTemplate` import，新增 `isEasyChainRun` import，将分支条件改为 `isEasyChainRun(src)`；注释同步描述“只接受显式链身份，未回填 NULL 拒绝执行”。

- [x] **Step 5: workflow 后续段继承链标记**

在 `advanceToNextSegment` 的 `createRunRow` 参数中增加：

```ts
chainKind: run.chainKind,
```

首段创建显式冻结链身份；后续段原值继承 `run.chainKind`，不回退实时模板。

- [x] **Step 6: 定向回归**

Run:

```bash
cd apps/server
npx tsx scripts/probe-action-dispatch.ts
npx tsx scripts/probe-tts-protocol.ts
npx tsx scripts/probe-m42.ts
npx tsx scripts/probe-m44.ts --section=engine
```

Expected: 全部退出码为 0。

### Task 4: 扩展架构闸并完成第一切片验收

**Files:**
- Modify: `apps/server/scripts/probe-arch.ts`
- Modify: `apps/server/scripts/probe-action-dispatch.ts`
- Modify: `apps/server/src/services/creation-chat/chain-backfill.ts`
- Modify: `docs/records/架构整改-依赖方向-落地记.md`

**Interfaces:**
- Produces: 架构闸识别 `registerChainAction`，并钉住已迁移文件不再反向 import 产品目录。
- Produces: 落地记新增第一切片范围、验证证据与仍未迁移的 action 清单。

- [x] **Step 1: 注册点扫描兼容链级 API**

将 `product-action-ownership` 的注册点扫描提取为 `collectRegistrationSites`：识别 `registerAction('key', …)` 的 default 槽，以及 `registerChainAction('key', chain, …)` 的 easy/pro/unknown 槽。产品专属 key 的任何槽、共享 key 的 easy/unknown 槽落在基座均 FAIL；default/pro 可留基座。增加 fixture 断言验证槽识别与注释/字符串伪调用剔除，并保留模板桥接、消费者映射、注册点三处非空转哨兵。

- [x] **Step 2: 钉住第一切片迁移边界**

在 `registry-inversion` 增加断言：`pipeline/context.ts`、`pipeline/actions/tts.ts`、`pipeline/action-registry.ts`、`pipeline/chain.ts`、`pipeline/run-settings.ts` 均不含 `services/creation-chat`；旧 `pipeline/actions/strict-tts.ts` 不再存在。全量扩展到 `services/creation-chat` 的依赖方向闸留到其余 action 迁移完成后收口，不能在仍有反向 import 时伪装全绿。

- [x] **Step 3: 验证架构闸与变异**

Run: `cd apps/server && npx tsx scripts/probe-arch.ts`

Expected: 全绿。临时在基座加入共享 key 的 `registerChainAction('tts', 'easy', …)`，确认规则二退出 1 并点名 `tts/easy`；恢复后再跑一次。

- [x] **Step 4: 全量验证**

Run:

```bash
pnpm check:comments
pnpm -r typecheck
pnpm probe:all
```

Expected: comments/typecheck 通过；探针总数由 85 增至 86，新增探针全绿，既有断言不得减少或失败。若探针执行超时，放后台并等待完成通知，不轮询。

- [x] **Step 5: 更新落地记并清理**

在落地记追加：中立链判定、链级 registry、settings resolver、`tts` easy 变体、resume/workflow 收口、86 探针对账结果；明确 #8 尚未完成，后续仍是 `subtitle → ai_image → ai_video → ffmpeg_merge`。删除 `.superpowers/tmp-audit/pre-*.log` 与本轮临时日志。

## Self-Review

- action key 与 `KNOWN_ACTIONS` 未改，存量模板快照可继续解析。
- 显式 `route` 不会被模板可见性误判为 easy；未回填 `NULL` 与非法链身份一律拒绝执行。
- 存量回填只接受完整 `recipeSchema`；会话归属、批准内容与冻结模板摘要任一不匹配都冻结为 route。
- 基座 `tts` 与 `context.ts` 不再依赖轻松创作产品；严格实现归组合根注册。
- 第一切片不冒充 #8 完成，其余共享 action 的产品分支仍待迁移。
