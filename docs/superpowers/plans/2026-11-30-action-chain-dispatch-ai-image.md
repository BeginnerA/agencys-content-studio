# 共享 action 按链分派（ai_image 切片）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 `ai_image` 的通用批量出图引擎留在基座，轻松创作的批准分镜、对白首帧、批准参考图、冻结计价与防重复提交策略由产品侧按 easy 链注入。

**Architecture:** 基座导出中立 `runAiImage(ctx, policy?)`，`aiImage(ctx)` 继续作为 default 包装；产品侧 `creationImage` 解析冻结 recipe 并构造批准策略，经 `ai_image/easy` 注册。通用锚定纯函数拆到中立子模块，`reviewNoteOf` 与 `shotDurationSec` 改为深导入，避免经 `services/shot` barrel 传递加载创作产品。action key、YAML、`loader.KNOWN_ACTIONS` 与存量模板快照不变。

**Tech Stack:** TypeScript、tsx、drizzle-orm/libsql、现有隔离数据库与离线图像适配器探针。

**Spec:** `docs/superpowers/plans/2026-11-20-pipeline-dependency-inversion.md`、`docs/records/架构整改-依赖方向-落地记.md`、`docs/superpowers/plans/2026-11-30-action-chain-dispatch-subtitle.md`。

## Global Constraints

- 本轮只完成 #8 的 `ai_image` 切片；不迁移 `ai_video`、`ffmpeg_merge`，不实施音效 A。
- 不新增依赖，不修改 action key、模板 YAML、`loader.KNOWN_ACTIONS` 或存量 `template_snapshot` 语义。
- 基座 `pipeline/**` 不得 import `services/creation-chat`；产品可以 import 基座。
- easy 非对白图像也必须走产品批准策略，不能委托 default；冻结价格、参数漂移、单次提交与 pinned 错误语义适用于所有 easy 图像任务。
- `paramsJson` 键顺序、prompt 拼接顺序、参考图快照形状、任务状态流转、队列的 `maxRetry` 过滤判据、产物镜头顺序与 `legacyRow` 兼容语义保持不变。
- 当前链分派改动尚未提交；本轮继续在工作区修改，不 commit、不 push、不 merge。
- 注释与探针文案自解释，禁止外部编号指针；`scripts`、`server/src`、`web/src` 单文件不超过 800 行。
- 临时审计产物只放 `.superpowers/tmp-audit/action-chain-ai-image/`，收尾删除；正式结论写入 `docs/records/架构整改-依赖方向-落地记.md`。

---

### Task 1: 真实分派 RED、批准策略迁移与 800 行拆分

**Files:**
- Modify: `apps/server/scripts/probe-action-dispatch.ts`
- Modify: `apps/server/scripts/probe-arch.ts`
- Modify: `apps/server/scripts/probes/m44/image.ts`
- Modify: `apps/server/src/pipeline/actions/ai-image.ts`
- Create: `apps/server/src/pipeline/actions/ai-image/types.ts`
- Create: `apps/server/src/pipeline/actions/ai-image/anchors.ts`
- Modify: `apps/server/src/services/shot/helpers.ts`
- Modify: `apps/server/src/services/shot/board.ts`
- Create: `apps/server/src/services/creation-chat/actions/creation-image.ts`
- Modify: `apps/server/src/services/creation-chat/actions/index.ts`

**Interfaces:**
- Consumes: `getAction(key, chain?)`、`actionChainOf(run)`、`registerChainAction`、`recipeOf(run)`、`recipeRefImageIds`、`compileDialogueShot`、`MAX_REFS_PER_SHOT`。
- Produces: `AiImageApprovedPolicy`、`AiImagePolicy`、`runAiImage(ctx, policy?)`、`creationImage(ctx)`。
- Produces: 组合根注册 `registerChainAction('ai_image', 'easy', creationImage)`。

- [x] **Step 1: 扩展真实 bootstrap 身份断言并观察 RED**

在 `probe-action-dispatch.ts` 的 `engineDispatch` 子进程中加入：

```ts
const { aiImage } = await import(${JSON.stringify(moduleUrl('../src/pipeline/actions/ai-image.ts'))})
let creationImage: unknown
try {
  creationImage = (await import(${JSON.stringify(moduleUrl('../src/services/creation-chat/actions/creation-image.ts'))})).creationImage
} catch { /* 产品实现尚未创建时保留其余身份断言，easy 身份单独失败 */ }
console.log(JSON.stringify({
  defaultTts: getAction('tts') === tts,
  easyTts: getAction('tts', 'easy') === strictTts,
  defaultSubtitle: getAction('subtitle') === subtitle,
  easySubtitle: getAction('subtitle', 'easy') === strictSubtitle,
  defaultAiImage: getAction('ai_image') === aiImage,
  easyAiImage: getAction('ai_image', 'easy') === creationImage,
}))
```

同步扩展 `bootstrapIdentities` 默认值与两条断言：

```ts
check(
  bootstrapCheck.status === 0 && bootstrapIdentities.defaultAiImage,
  '真实 bootstrapActions 注册 ai_image 默认实现',
)
check(
  bootstrapCheck.status === 0 && bootstrapIdentities.easyAiImage,
  '真实 bootstrapActions 注册 ai_image/easy 批准实现',
)
```

- [x] **Step 2: 扩展架构闸并观察 RED**

在 `probe-arch.ts` 的 `invertedFiles` 加入 `'pipeline/actions/ai-image.ts'`，并新增：

```ts
check(
  existsSync(join(SERVER_SRC, 'services/creation-chat/actions/creation-image.ts')),
  '轻松创作批准图像实现已迁到产品侧',
)
const aiImageSource = readFileSync(join(SERVER_SRC, 'pipeline/actions/ai-image.ts'), 'utf8')
const aiImageLex = lexSource(aiImageSource)
const shotBarrelImports = aiImageLex.strings.filter((token) =>
  token.content === '../../services/shot'
  && IMPORT_CONTEXT.test(aiImageLex.code.slice(0, token.start).replace(/\s+$/, '')),
)
check(
  shotBarrelImports.length === 0,
  `ai_image 不得经 services/shot barrel 传递依赖创作产品（当前 ${shotBarrelImports.length} 处）`,
)
```

Run:

```bash
cd apps/server && npx tsx scripts/probe-action-dispatch.ts --section=engine
cd apps/server && npx tsx scripts/probe-arch.ts --section=registry-inversion
```

Expected: 旧实现下 `ai_image/easy` 回退 default，easy 身份失败；`ai-image.ts` 仍 import 创作 recipe 且仍经 shot barrel 取工具，架构断言失败；产品实现尚不存在。

- [x] **Step 3: m44 首帧探针改走真实注册表分派**

在 `scripts/probes/m44/image.ts` 中移除直接调用 `aiImage`，改为：

```ts
const { bootstrapActions } = await import('../../../src/bootstrap-actions')
bootstrapActions()
const { getAction } = await import('../../../src/pipeline/action-registry')
const { actionChainOf } = await import('../../../src/pipeline/chain')
check(getAction('ai_image', 'easy') !== getAction('ai_image'), '首帧探针按 easy 链取得产品批准实现')
const dispatch = getAction('ai_image', actionChainOf(run!))
```

两次执行分别改为 `await dispatch(imageCtx)`。保留批准首帧 prompt、逐镜主体参考不串镜、完整角色提示快照、二次执行复用且供应商仍调用 4 次四条既有断言。

- [x] **Step 4: 在迁移前补批准策略负例**

在同一 m44 探针的成功执行与复用断言之后，按顺序增加以下断言；先在旧实现上运行，除新增身份断言外都应通过，作为迁移前行为基线：

1. 构造 `readText` 返回首镜 `image_prompt` 被改写的分镜，调用真实 easy dispatch，捕获错误并断言消息为 `对白首帧输入必须与批准分镜一致`，且 `genTasks` 行数不变。
2. 将首个任务改为 `status='failed'、attempts=0`，把步骤 `params.image_size` 从 `1024x1024` 改为 `832x1248`，调用 dispatch，断言错误为 `已批准图像任务参数发生变化，请重新规划`，且该任务 `prompt/params` 未被改写。
3. 恢复原步骤参数，将该失败任务 `attempts` 改为 1，把 `batch.retry` 改为 1 使其进入队列，调用 dispatch，断言错误为 `此前媒体提交状态需核验，不能自动重发`，且适配器调用次数仍为 4。
4. 将该任务恢复 `attempts=0`，把批准主体参考资产的 `relPath` 置空，调用 dispatch，断言错误为 `对白批准参考图读取失败，禁止静默跳过`，且适配器调用次数仍为 4。
5. 查询 `usageRecords` 中本 run 的图像用量，断言每行 `unitPrice` 都等于批准端点的 `0.1`，不以当前配置价格回退。
6. 同时把首镜与第二镜置为待执行失败，让首镜参考图读取失败、第二镜供应商调用失败，断言错误仍聚合 `shot s1` 与 `shot s2`，不得因单一策略消息掩盖同批其他失败。

Run:

```bash
cd apps/server && npx tsx scripts/probe-m44.ts --section=asr-tasks
```

Expected: 旧实现下 easy/default 身份断言与批准参考图精确消息断言失败；其余旧行为与新增负例通过。图像探针位于 `asr-tasks` 分节，`media` 分节不调用 `probeDialogueImage`。

- [x] **Step 5: 拆出中立类型与纯锚定模块**

创建 `pipeline/actions/ai-image/types.ts`，放入原 `ShotSpec` 与以下中立接口：

```ts
import type { GenTask } from '../../../db/schema'

export interface ShotSpec {
  id: string
  image_prompt: string
  duration?: number
  characters?: string[]
  location?: string
  props?: string[]
  category?: string
  scene?: number
  ref_asset_ids?: number[]
}

export interface AiImageApprovedPolicy {
  readonly dialogue: boolean
  readonly maxAttempts: number
  readonly unitPrice: number | null
  readonly refReadFailureMessage: string | null
  assertShots(shots: ShotSpec[]): void
  assertRefCapability(shots: ShotSpec[], refCap: 'none' | 'base64'): void
  approvedRefIds(shotId: string): number[]
  promptForShot(shotId: string, fallback: string): string
  rejectParamDrift(): void
  assertCanSubmit(task: Pick<GenTask, 'attempts' | 'status'>): void
}

export interface AiImagePolicy {
  approved?: AiImageApprovedPolicy
}
```

创建 `pipeline/actions/ai-image/anchors.ts`，迁入 `lookupCharacter`、`injectCharacterAnchors`、`injectStateAnchors`、`injectSetAnchors`、`matchedEntityIds`、`injectStyleAnchor`、`parseStrArr`，函数签名与字符串逐字不变；`matchedEntityIds` 改为导出供主体使用。

`ai-image.ts` 从新模块导入这些符号，并继续 re-export：

```ts
export {
  injectCharacterAnchors,
  injectStateAnchors,
  injectSetAnchors,
  injectStyleAnchor,
} from './ai-image/anchors'
```

既有 m3/m8/m13/m19/m74 的纯函数 import 路径保持不变。

- [x] **Step 6: 切断 shot barrel 传递依赖**

将 `shotDurationSec` 的定义从 `services/shot/board.ts` 移到 `services/shot/helpers.ts`，实现逐字不变。`board.ts` 从 `./helpers` import 并 re-export 该函数，`services/shot/edits.ts` 经 board 的既有 import 继续有效。

`ai-image.ts` 改为深导入：

```ts
import { reviewNoteOf, shotDurationSec } from '../../services/shot/helpers'
```

- [x] **Step 7: 基座改为 policy 注入**

将 `ai-image.ts` 入口改为：

```ts
export async function aiImage(ctx: StepContext): Promise<StepResult> {
  return runAiImage(ctx)
}

export async function runAiImage(
  ctx: StepContext,
  policy: AiImagePolicy = {},
): Promise<StepResult> {
  // 原 aiImage 执行体
}
```

执行体内按下表替换产品语义，其余代码逐字保留：

| 原产品语义 | 中立 policy 消费 |
| --- | --- |
| `!!recipe` | `policy.approved !== undefined` |
| `recipe?.plan.performance === 'dialogue'` | `policy.approved?.dialogue ?? false` |
| dialogue 分镜 JSON 全等检查 | `policy.approved?.assertShots(shots)` |
| `recipeRefImageIds(recipe, id, IMAGE_REF_ROLES)` | `policy.approved?.approvedRefIds(id) ?? []` |
| `compileDialogueShot(recipe.plan, id).imagePrompt` | `policy.approved?.promptForShot(id, shot.image_prompt.trim()) ?? shot.image_prompt.trim()` |
| dialogue 批准参考图上限/能力检查 | `policy.approved?.assertRefCapability(shots, refCap)` |
| 已批准参数漂移拒绝 | `policy.approved?.rejectParamDrift()` |
| 已提交未成功禁止重发 | `policy.approved?.assertCanSubmit(task)` |
| `maxAttempts = recipe ? 1 : cfg.maxRetry + 1` | `cfg.approved?.maxAttempts ?? cfg.maxRetry + 1` |
| dialogue 参考图读取失败拒绝 | `cfg.approved?.refReadFailureMessage` 非空时抛该消息 |
| `...(recipe ? { unitPrice: recipe.endpoints.image!.unitPrice } : {})` | `...(cfg.approved ? { unitPrice: cfg.approved.unitPrice } : {})` |
| `mediaFailure(err, !!recipe)` | `mediaFailure(err, cfg.approved !== undefined)` |

`runOneTask` 的配置对象新增 `approved?: AiImageApprovedPolicy`，由 `runAiImage` 原样传入。队列过滤继续使用原 `maxRetry`，不得改成 policy 的 `maxAttempts`；`legacyRow`、`paramsDrifted`、caps 比较与参考图快照逻辑不变。删除 `recipeOf`、`recipeRefImageIds`、`compileDialogueShot` 与 `IMAGE_REF_ROLES` 的基座 import/定义。

- [x] **Step 8: 产品侧构造批准策略并注册 easy 槽**

创建 `services/creation-chat/actions/creation-image.ts`：

```ts
import { runAiImage, type AiImageApprovedPolicy } from '../../../pipeline/actions/ai-image'
import type { ShotSpec } from '../../../pipeline/actions/ai-image/types'
import type { StepContext } from '../../../pipeline/context'
import type { StepResult } from '../../../pipeline/types'
import { MAX_REFS_PER_SHOT } from '../../../services/ref-selection'
import { compileDialogueShot } from '../dialogue'
import { recipeOf, recipeRefImageIds } from '../recipe'

const IMAGE_REF_ROLES = ['style', 'subject', 'first_frame'] as const

export async function creationImage(ctx: StepContext): Promise<StepResult> {
  const recipe = recipeOf(ctx.run)
  if (!recipe) throw new Error('轻松创作图像缺少批准方案')
  const dialogue = recipe.plan.performance === 'dialogue'
  const approved: AiImageApprovedPolicy = {
    dialogue,
    maxAttempts: 1,
    unitPrice: recipe.endpoints.image!.unitPrice,
    refReadFailureMessage: dialogue ? '对白批准参考图读取失败，禁止静默跳过' : null,
    assertShots(shots) {
      if (dialogue && JSON.stringify(shots) !== JSON.stringify(recipe.plan.shots)) {
        throw new Error('对白首帧输入必须与批准分镜一致')
      }
    },
    assertRefCapability(shots, refCap) {
      if (!dialogue) return
      if (shots.some((shot) => {
        const count = recipeRefImageIds(recipe, shot.id, IMAGE_REF_ROLES).length
        return count > MAX_REFS_PER_SHOT || (count > 0 && refCap !== 'base64')
      })) throw new Error('对白批准参考图无法完整传递，请调整参考数量或图像实例')
    },
    approvedRefIds(shotId) {
      return recipeRefImageIds(recipe, shotId, IMAGE_REF_ROLES)
    },
    promptForShot(shotId, fallback) {
      return dialogue ? compileDialogueShot(recipe.plan, shotId).imagePrompt : fallback
    },
    rejectParamDrift() {
      throw new Error('已批准图像任务参数发生变化，请重新规划')
    },
    assertCanSubmit(task) {
      if (task.attempts > 0 && task.status !== 'succeeded') {
        throw new Error('此前媒体提交状态需核验，不能自动重发')
      }
    },
  }
  return runAiImage(ctx, { approved })
}
```

在 `services/creation-chat/actions/index.ts` import `creationImage` 并注册：

```ts
registerChainAction('ai_image', 'easy', creationImage)
```

- [x] **Step 9: 跑定向 GREEN**

Run:

```bash
cd apps/server && npx tsx scripts/probe-action-dispatch.ts
cd apps/server && npx tsx scripts/probe-arch.ts
cd apps/server && npx tsx scripts/probe-m44.ts --section=asr-tasks
cd apps/server && npx tsx scripts/run-probes.ts --only=m3,m8,m13,m19,m74,m75 --jobs=2
cd apps/server && npx tsx scripts/probe-m75.ts
```

Expected: 全部退出 0；m44 的 4 条成功断言与 6 组批准负例通过；route 参考选择、caps、复用、闸门驳回与状态锚定回归保持绿色。

### Task 2: 变异证明、静态门禁、全量回归、独立复核与正式收口

**Files:**
- Modify: `apps/server/scripts/probe-arch.ts`（仅变异时临时修改，验证后恢复）
- Modify: `docs/records/架构整改-依赖方向-落地记.md`
- Create: `.superpowers/tmp-audit/action-chain-ai-image/` 下的临时审计产物

**Interfaces:**
- Consumes: Task 1 的 default/easy 双实现、真实分派探针与批准策略负例。
- Produces: 架构闸变异证据、定向/全量验证证据、独立 scoped review 结论、正式落地记录。

- [x] **Step 1: 证明三类架构变异都会被拦截**

依次临时修改并恢复，每次记录变异前后文件 SHA-256 与探针退出码：

1. 在 `pipeline/actions/index.ts` 临时加入 `registerChainAction('ai_image', 'easy', aiImage)`；运行 `probe-arch.ts --section=product-action-ownership`，Expected: 退出 1 并点名 `ai_image/easy` 基座注册。
2. 在 `ai-image.ts` 临时把深导入改回 `from '../../services/shot'`；运行 `probe-arch.ts --section=registry-inversion`，Expected: 退出 1 并命中 shot barrel 断言。
3. 在 `ai-image.ts` 临时加入 `import { recipeOf } from '../../services/creation-chat/recipe'`；运行同一 section，Expected: 退出 1 并命中 `invertedFiles` 断言。

每次恢复后重跑对应 section，Expected: 退出 0，且文件哈希与变异前一致。

- [x] **Step 2: 跑完整静态检查与模板校验**

Run:

```bash
pnpm check:comments
pnpm -r typecheck
pnpm --filter @acs/web format:check
pnpm --filter @acs/server validate:templates
```

Expected: 全部退出 0；`ai-image.ts` 与新拆分子模块均不超过 800 行。

- [x] **Step 3: 跑全量探针并记录精确增量**

Run:

```bash
pnpm --filter @acs/server probe:all
```

Expected: 退出 0。记录探针数、总断言数、墙钟时间，并与上一轮 `86 / 7133 / 525.4s` 对账；增量只能来自本轮新增身份、架构与批准策略断言，不允许既有断言消失。

- [x] **Step 4: 独立 scoped review**

审查范围限定为本轮 ai_image 文件、新类型/锚定模块、shot helper、产品组合根、m44 与两个架构探针；重点检查：

- default 是否完整保留通用出图、锚定、参考选择、caps、幂等续跑、重试与产物聚合能力；
- easy 非对白是否也经过批准策略，冻结 `unitPrice=null` 是否仍原样写入；
- dialogue 是否仍消费批准 plan/refs，参数漂移、参考读取失败与重复提交是否 fail-closed；
- `paramsJson` 键顺序、参考图快照、`legacyRow` 与队列 `maxRetry` 判据是否逐字保持；
- 探针是否真实经过 bootstrap 与链分派，是否意外改动 YAML、action key、模板快照或其他共享 action。

输出 Critical/Important/Minor findings；有 finding 则先写 `fixR1-snapshot`，再修复、定向复验并 scoped re-review。

- [x] **Step 5: 写正式落地记并清理临时件**

在 `docs/records/架构整改-依赖方向-落地记.md` 追加 ai_image 切片：边界、RED 证据、三类变异证据、定向/全量结果、独立复核结论、shot barrel 传递依赖处置与下一刀 `ai_video`。核对本计划所有 checkbox 已勾选后，删除 `.superpowers/tmp-audit/action-chain-ai-image/`；不提交 Git。
