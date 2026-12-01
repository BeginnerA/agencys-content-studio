# 共享 action 按链分派（ai_video 切片）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 `ai_video` 的通用批量视频引擎留在基座，轻松创作的批准分镜、首帧强制、原生对白、冻结计价、防重复提交与原声核验策略由产品侧按 easy 链注入。

**Architecture:** 基座导出中立 `runAiVideo(ctx, policy?)`，`aiVideo(ctx)` 继续作为 default 包装；产品侧 `creationVideo` 解析冻结 recipe 并构造批准策略，经 `ai_video/easy` 注册。`ai-video.ts` 只经深路径取 shot 工具，`ffmpeg-merge/align.ts` 与 `segments.ts` 同批切断 shot barrel 传递依赖。action key、YAML、`loader.KNOWN_ACTIONS` 与存量模板快照不变。

**Tech Stack:** TypeScript、tsx、drizzle-orm/libsql、离线视频适配器探针、现有 ffmpeg 媒体核验。

**Spec:** `docs/superpowers/plans/2026-11-20-pipeline-dependency-inversion.md`、`docs/records/架构整改-依赖方向-落地记.md`、`docs/superpowers/plans/2026-11-30-action-chain-dispatch-ai-image.md`。

## Global Constraints

- 本轮只完成 #8 的 `ai_video` 切片；不迁移 `ffmpeg_merge`，不实施音效 A。
- 不新增依赖，不修改 action key、模板 YAML、`loader.KNOWN_ACTIONS` 或存量 `template_snapshot` 语义。
- 基座 `pipeline/**` 不得 import `services/creation-chat`；产品可以 import 基座。
- easy 非对白视频也必须走产品批准策略；冻结价格、参数漂移、单次提交与 pinned 错误语义适用于所有 easy 视频任务。
- `params` 键顺序、任务状态流转、第三方 `task_id` 复用、队列的 `maxRetry` 过滤判据、产物镜头顺序与媒体核验顺序保持不变。
- 当前工作区在提交 `eef1603` 后干净；本轮继续在工作区修改，不 commit、不 push、不 merge。
- 注释与探针文案自解释，禁止外部编号指针；`scripts`、`server/src`、`web/src` 单文件不超过 800 行。
- 临时审计产物只放 `.superpowers/tmp-audit/action-chain-ai-video/`，收尾删除；正式结论写入 `docs/records/架构整改-依赖方向-落地记.md`。

---

### Task 1: 真实分派 RED、批准策略迁移与探针切换

**Files:**
- Modify: `apps/server/src/pipeline/actions/ai-video.ts`
- Create: `apps/server/src/pipeline/actions/ai-video/types.ts`
- Create: `apps/server/src/services/creation-chat/actions/creation-video.ts`
- Modify: `apps/server/src/services/creation-chat/actions/index.ts`
- Modify: `apps/server/src/pipeline/actions/ffmpeg-merge/align.ts`
- Modify: `apps/server/src/pipeline/actions/ffmpeg-merge/segments.ts`
- Modify: `apps/server/scripts/probe-action-dispatch.ts`
- Modify: `apps/server/scripts/probe-arch.ts`
- Modify: `apps/server/scripts/probes/m44/video.ts`
- Modify: `apps/server/scripts/probe-m47.ts`

**Interfaces:**
- Consumes: `getAction(key, chain?)`、`actionChainOf(run)`、`registerChainAction`、`recipeOf(run)`、`recipeFirstFrameId`、`compileDialogueShot`、`dialogueAudioOptions`、`dialogueSource`、`inspectDialogueMedia`。
- Produces: `AiVideoApprovedPolicy`、`AiVideoPolicy`、`runAiVideo(ctx, policy?)`、`creationVideo(ctx)`。
- Produces: 组合根注册 `registerChainAction('ai_video', 'easy', creationVideo)`。

- [x] **Step 1: 扩展真实 bootstrap 身份断言并观察 RED**

在 `probe-action-dispatch.ts` 的 `engineDispatch` 子进程中加入 `aiVideo` 与 `creationVideo`，输出：

```ts
defaultAiVideo: getAction('ai_video') === aiVideo,
easyAiVideo: getAction('ai_video', 'easy') === creationVideo,
```

扩展默认对象与两条断言：

```ts
check(
  bootstrapCheck.status === 0 && bootstrapIdentities.defaultAiVideo,
  '真实 bootstrapActions 注册 ai_video 默认实现',
)
check(
  bootstrapCheck.status === 0 && bootstrapIdentities.easyAiVideo,
  '真实 bootstrapActions 注册 ai_video/easy 批准实现',
)
```

旧实现下 `easyAiVideo` 回退 default，RED 成立。

- [x] **Step 2: 扩展架构闸并观察 RED**

在 `probe-arch.ts` 的 `invertedFiles` 加入 `'pipeline/actions/ai-video.ts'`、`'pipeline/actions/ffmpeg-merge/align.ts'`、`'pipeline/actions/ffmpeg-merge/segments.ts'`，并新增：

```ts
check(
  existsSync(join(SERVER_SRC, 'services/creation-chat/actions/creation-video.ts')),
  '轻松创作批准视频实现已迁到产品侧',
)
for (const file of [
  'pipeline/actions/ai-video.ts',
  'pipeline/actions/ffmpeg-merge/align.ts',
  'pipeline/actions/ffmpeg-merge/segments.ts',
]) {
  const lex = lexSource(readFileSync(join(SERVER_SRC, file), 'utf8'))
  const barrel = lex.strings.filter((token) =>
    (token.content === '../../services/shot' || token.content === '../../../services/shot')
    && IMPORT_CONTEXT.test(lex.code.slice(0, token.start).replace(/\s+$/, '')),
  )
  check(barrel.length === 0, `${file} 不得经 services/shot barrel 传递依赖创作产品（当前 ${barrel.length} 处）`)
}
```

Run:

```bash
cd apps/server && npx tsx scripts/probe-action-dispatch.ts --section=engine
cd apps/server && npx tsx scripts/probe-arch.ts --section=registry-inversion
```

Expected: easy 身份失败；`ai-video.ts` 仍 import 产品 recipe/dialogue 且 `ai-video.ts`、`align.ts`、`segments.ts` 仍经 shot barrel 取工具；产品实现尚不存在。

- [x] **Step 3: m44 与 m47 改走真实注册表分派**

`probes/m44/video.ts` 移除直接 `aiVideo` 调用，改为：

```ts
const { bootstrapActions } = await import('../../../src/bootstrap-actions')
bootstrapActions()
const { getAction } = await import('../../../src/pipeline/action-registry')
const { actionChainOf } = await import('../../../src/pipeline/chain')
check(getAction('ai_video', 'easy') !== getAction('ai_video'), '视频探针按 easy 链取得产品批准实现')
const dispatch = getAction('ai_video', actionChainOf(run!))
```

成功、复用与无声重入调用分别改为 `await dispatch(videoCtx)` 或对应 run 的 dispatch。

`probe-m47.ts` motion 节同样先 `bootstrapActions()`，按 `getAction('ai_video', actionChainOf(ctx.run))` 取 `est`、`estTamper`、`noAudio`、`strict` 四个分派函数；移除直接 `aiVideo` import。其余断言不改。

- [x] **Step 4: 在迁移前补批准策略负例**

在 m44 视频探针的成功与复用断言之后增加：

1. 改写首镜 `image_prompt` 后调用 dispatch，断言 `对白视频输入必须与批准分镜一致且不能混入 TTS`，且任务数不变。
2. 保持批准分镜，但给 ctx 增加 `voices` 资产，断言同一条错误。
3. 将首镜任务置为 `failed/attempts=0`，修改步骤 `resolution`，断言 `已批准视频任务参数发生变化，请重新规划`，且任务 `prompt/params/taskId` 未被改写。
4. 恢复参数，将任务置为 `failed/attempts=1/taskId=null`，把 `batch.retry` 改为 1，断言 `此前视频提交状态需核验，不能自动重发`，适配器调用次数不变。
5. 将首镜 `firstFrameAssetId` 指向不可读资产后执行，断言 `首帧读取失败，禁止降级文生视频`，适配器调用次数不变。
6. 查询本 run 视频用量，断言每行 `unitPrice === 0.1`，不按当前实例价格回退。

旧实现下除身份断言外，第 1、2、5、6 组应通过；第 3、4 组依赖产品策略，迁移后转绿。

- [x] **Step 5: 拆出中立类型与策略接口**

创建 `pipeline/actions/ai-video/types.ts`：

```ts
import type { Asset, GenTask } from '../../../db/schema'

export interface VideoShotSpec {
  id: string
  image_prompt: string
  duration?: number
  location?: string
  props?: string[]
  first_frame_asset_id?: number
  ref_asset_ids?: number[]
}

export interface NativeAudioOptions {
  generateAudio: true
  promptExtend?: false
}

export interface AiVideoApprovedPolicy {
  readonly dialogue: boolean
  readonly i2v: boolean
  readonly maxAttempts: number
  readonly unitPrice: number | null
  readonly firstFrameReadFailureMessage: string | null
  assertInputs(shots: VideoShotSpec[], voiceIds: number[]): void
  audioOptions(provider?: string, model?: string): NativeAudioOptions | null
  firstFrameAssetId(shotId: string): number | null
  requestDuration(shotId: string, fallback: number | null): number | null
  promptForShot(shotId: string, fallback: string): { prompt: string; dialogueHash: string } | null
  dialogueHashForShot(shotId: string): string
  rejectParamDrift(): void
  assertCanSubmit(task: Pick<GenTask, 'attempts' | 'taskId' | 'status'>): void
  inspectDialogue(absPath: string): void
  verifyAssets(outputs: Asset[], shotIds: string[]): Promise<void>
}

export interface AiVideoPolicy {
  approved?: AiVideoApprovedPolicy
}
```

`ai-video.ts` 改用 `VideoShotSpec` 并 re-export 类型；既有纯函数签名不变。

- [x] **Step 6: 基座改为 policy 注入**

入口改为：

```ts
export async function aiVideo(ctx: StepContext): Promise<StepResult> {
  return runAiVideo(ctx)
}

export async function runAiVideo(
  ctx: StepContext,
  policy: AiVideoPolicy = {},
): Promise<StepResult> {
  // 原 aiVideo 执行体
}
```

执行体按下表替换产品语义，其余代码逐字保留：

| 原产品语义 | 中立 policy 消费 |
| --- | --- |
| `recipeOf(ctx.run)` | `policy.approved` |
| dialogue 输入分镜/TTS 校验 | `policy.approved?.assertInputs(shots, voiceIds)` |
| `dialogueAudioOptions(...)` | `policy.approved?.audioOptions(provider, model) ?? null` |
| `recipe ? pinned adapter : resolve` | `policy.approved ? pinned adapter : resolve` |
| `recipeFirstFrameId(recipe, id)` | `policy.approved?.firstFrameAssetId(id) ?? null` |
| `recipe?.videoMode === 'i2v'` | `policy.approved?.i2v === true` |
| `recipe?.requestDurations[id] ?? …` | `policy.approved?.requestDuration(id, fallback) ?? fallback` |
| `compileDialogueShot(...).prompt` | `policy.approved?.promptForShot(id, fallback) ?? null` |
| 参数漂移拒绝 | `policy.approved?.rejectParamDrift()` |
| 首帧读取失败拒绝 | `policy.approved?.firstFrameReadFailureMessage` 非空时抛该消息 |
| `maxAttempts = recipe ? 1 : maxRetry + 1` | `cfg.approved?.maxAttempts ?? maxRetry + 1` |
| 提交前防重发 | `cfg.approved?.assertCanSubmit(task)` |
| 资产 `dialogueHash` | `cfg.approved.dialogueHashForShot(shotId)` |
| 原生原声核验 | `cfg.approved.inspectDialogue(absPath)` |
| 冻结单价 | `cfg.approved.unitPrice` |
| `mediaFailure(err, !!recipe)` | `mediaFailure(err, cfg.approved !== undefined)` |
| 轮询错误 pinned 判定 | 传入 `approved !== undefined` |
| 合成后原声身份与媒体核验 | `policy.approved.verifyAssets(outputs, shotIds)` |

删除 `recipeOf`、`recipeFirstFrameId`、`isCreationTemplate`、`compileDialogueShot`、`dialogueAudioOptions`、`dialogueSource`、`inspectDialogueMedia` 的基座 import。`shotDurationSec` 改为 `from '../../services/shot/helpers'`；`align.ts`、`segments.ts` 同改深路径。

- [x] **Step 7: 产品侧构造批准策略并注册 easy 槽**

创建 `services/creation-chat/actions/creation-video.ts`：

```ts
import { absPathOf } from '../../../services/storage'
import { runAiVideo, type AiVideoApprovedPolicy } from '../../../pipeline/actions/ai-video'
import type { StepContext } from '../../../pipeline/context'
import type { StepResult } from '../../../pipeline/types'
import { compileDialogueShot, dialogueAudioOptions } from '../dialogue'
import { dialogueSource } from '../dialogue-cache'
import { inspectDialogueMedia } from '../dialogue-media'
import { recipeOf, recipeFirstFrameId } from '../recipe'

export async function creationVideo(ctx: StepContext): Promise<StepResult> {
  const recipe = recipeOf(ctx.run)
  if (!recipe) throw new Error('轻松创作视频缺少批准方案')
  const dialogue = recipe.plan.performance === 'dialogue'
  const approved: AiVideoApprovedPolicy = {
    dialogue,
    i2v: recipe.videoMode === 'i2v',
    maxAttempts: 1,
    unitPrice: recipe.endpoints.video!.unitPrice,
    firstFrameReadFailureMessage: '首帧读取失败，禁止降级文生视频',
    assertInputs(shots, voiceIds) {
      if (dialogue && (voiceIds.length || JSON.stringify(shots) !== JSON.stringify(recipe.plan.shots))) {
        throw new Error('对白视频输入必须与批准分镜一致且不能混入 TTS')
      }
    },
    audioOptions(provider, model) {
      return dialogue ? dialogueAudioOptions(provider!, model!) : null
    },
    firstFrameAssetId(shotId) {
      return recipeFirstFrameId(recipe, shotId)
    },
    requestDuration(shotId, fallback) {
      return recipe.requestDurations[shotId] ?? fallback
    },
    promptForShot(shotId, fallback) {
      if (!dialogue) return null
      const compiled = compileDialogueShot(recipe.plan, shotId)
      return { prompt: compiled.prompt, dialogueHash: compiled.dialogueHash }
    },
    dialogueHashForShot(shotId) {
      return compileDialogueShot(recipe.plan, shotId).dialogueHash
    },
    rejectParamDrift() {
      throw new Error('已批准视频任务参数发生变化，请重新规划')
    },
    assertCanSubmit(task) {
      if (task.attempts > 0 && !task.taskId && task.status !== 'succeeded') {
        throw new Error('此前视频提交状态需核验，不能自动重发')
      }
    },
    inspectDialogue(absPath) {
      inspectDialogueMedia(absPath)
    },
    async verifyAssets(outputs, shotIds) {
      for (const [index, asset] of outputs.entries()) {
        if (!recipe.estimatedDialogue) dialogueSource(recipe, shotIds[index]!, asset, ctx.run.projectId)
        inspectDialogueMedia(absPathOf(asset.relPath!))
      }
    },
  }
  return runAiVideo(ctx, { approved })
}
```

组合根 import 并注册：

```ts
registerChainAction('ai_video', 'easy', creationVideo)
```

- [x] **Step 8: 跑定向 GREEN**

Run:

```bash
cd apps/server && npx tsx scripts/probe-action-dispatch.ts
cd apps/server && npx tsx scripts/probe-arch.ts
cd apps/server && npx tsx scripts/probe-m44.ts --section=asr-tasks
cd apps/server && npx tsx scripts/probe-m47.ts
cd apps/server && npx tsx scripts/probe-m65.ts
```

Expected: 全部退出 0；m44 新增批准负例通过；m47 的 estimated/strict 原声核验分流保持；m65 第三方 task_id 复用与下载重试语义不变。

### Task 2: 变异证明、静态门禁、全量回归、复核与正式收口

**Files:**
- Modify: `apps/server/scripts/probe-arch.ts`（仅变异时临时修改，验证后恢复）
- Modify: `docs/records/架构整改-依赖方向-落地记.md`
- Create: `.superpowers/tmp-audit/action-chain-ai-video/` 下的临时审计产物

**Interfaces:**
- Consumes: Task 1 的 default/easy 双实现、真实分派探针与批准策略负例。
- Produces: 架构闸变异证据、定向/全量验证证据、控制方复核结论、正式落地记录。

- [x] **Step 1: 证明三类架构变异都会被拦截**

依次临时修改并恢复，每次记录变异前后文件 SHA-256 与探针退出码：

1. 在基座 `pipeline/actions/index.ts` 临时加入 `registerChainAction('ai_video', 'easy', aiVideo)`；`probe-arch.ts --section=product-action-ownership` 应退出 1 并点名 `ai_video/easy`。
2. 在 `ai-video.ts` 临时把深导入改回 `from '../../services/shot'`；`probe-arch.ts --section=registry-inversion` 应退出 1 并命中 barrel 断言。
3. 在 `ai-video.ts` 临时加入 `import { recipeOf } from '../../services/creation-chat/recipe'`；同一节应退出 1 并命中反向依赖断言。

每次恢复后重跑对应节，退出 0 且 SHA-256 与变异前一致。

- [x] **Step 2: 跑完整静态检查与模板校验**

```bash
pnpm check:comments
pnpm -r typecheck
pnpm --filter @acs/web format:check
pnpm --filter @acs/server validate:templates
```

Expected: 全部退出 0；`ai-video.ts`、`types.ts`、`creation-video.ts` 与探针均不超过 800 行。

- [x] **Step 3: 跑全量探针并记录精确增量**

```bash
pnpm --filter @acs/server probe:all
```

Expected: 退出 0。与上一轮 `86 / 7149 / 610.9s` 对账；增量只能来自本轮身份、架构与视频批准负例断言，既有断言不得消失。

- [x] **Step 4: scoped review**

审查范围限定为本轮 ai_video 文件、新类型、`align.ts`/`segments.ts` 深导入、产品组合根、m44/m47 与两个架构探针。重点检查：

- default 是否完整保留批量视频、首帧/参考注入、第三方 task_id 复用、轮询、下载重试、产物聚合与 `maxRetry` 队列语义；
- easy 非对白是否也经过批准策略；冻结 `unitPrice=null` 是否原样写入；
- dialogue 是否仍消费批准 plan/refs，分镜/TTS 混入、参数漂移、首帧读取失败与重复提交是否 fail-closed；
- estimated/strict 原声核验分流是否保持：estimated 不调 `dialogueSource`，strict 仍校验身份，媒体实测守卫不放宽；
- 探针是否真实经过 bootstrap 与链分派，是否意外改动 YAML、action key、模板快照或其他共享 action。

有 finding 则先写 `fixR1-snapshot`，再最小修复、定向复验。若独立审查代理不可用，由控制方自审并在记录中如实标注未取得独立复核。

- [x] **Step 5: 写正式落地记并清理临时件**

在 `docs/records/架构整改-依赖方向-落地记.md` 追加 ai_video 切片：边界、RED 证据、三类变异证据、定向/全量结果、复核结论、shot barrel 传递依赖处置与下一刀 `ffmpeg_merge`。核对本计划所有 checkbox 已勾选后，删除 `.superpowers/tmp-audit/action-chain-ai-video/`；不提交 Git。