# 共享 action 按链分派（ffmpeg_merge 切片）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 `ffmpeg_merge` 的通用三流合成引擎留在基座，把轻松创作的严格分镜、原声双路线、严格字幕/音轨校验、批准 BGM 与品牌策略迁回产品侧。

**Architecture:** 基座导出中立 `runFfmpegMerge(ctx, policy?)`，`ffmpegMerge(ctx)` 继续作为 default 包装；产品侧 `creationMerge` 解析冻结 recipe 并构造批准策略，经 `ffmpeg_merge/easy` 注册。严格校验工具从基座 `ffmpeg-merge/strict.ts` 迁到产品 `creation-chat/strict-merge.ts`。action key、YAML、`KNOWN_ACTIONS` 与存量模板快照不变。

**Tech Stack:** TypeScript、tsx、drizzle-orm/libsql、ffmpeg/ffprobe 离线媒体探针。

**Spec:** `docs/superpowers/plans/2026-11-20-pipeline-dependency-inversion.md`、`docs/records/架构整改-依赖方向-落地记.md`、`docs/superpowers/plans/2026-12-01-action-chain-dispatch-ai-video.md`。

## Global Constraints

- 本轮只完成 #8 的 `ffmpeg_merge` 切片；不实施音效 A。
- 不新增依赖，不修改 action key、模板 YAML、`KNOWN_ACTIONS` 或存量 `template_snapshot` 语义。
- 基座 `pipeline/**` 不得 import `services/creation-chat`；产品可以 import 基座。
- 非严格 route/default 行为保持不变；`strict_delivery=true` 在无产品策略时 fail-closed。
- 镜头段、对齐、对白字幕、BGM、品牌、合规、快照、ffmpeg 参数与临时文件清理顺序不得改变。
- 当前工作区含 ai_video 未提交改动；本轮继续在工作区修改，不 commit、不 push、不 merge。
- 注释与探针文案自解释，禁止外部编号指针；单文件不超过 800 行。
- 临时审计产物只放 `.superpowers/tmp-audit/action-chain-ffmpeg-merge/`，收尾删除；正式结论写入 `docs/records/架构整改-依赖方向-落地记.md`。

---

### Task 1: 真实分派 RED、严格策略迁移与探针切换

**Files:**
- Modify: `apps/server/src/pipeline/actions/ffmpeg-merge/index.ts`
- Create: `apps/server/src/pipeline/actions/ffmpeg-merge/types.ts`
- Create: `apps/server/src/services/creation-chat/strict-merge.ts`
- Create: `apps/server/src/services/creation-chat/actions/creation-merge.ts`
- Delete: `apps/server/src/pipeline/actions/ffmpeg-merge/strict.ts`
- Modify: `apps/server/src/services/creation-chat/actions/strict-tts.ts`
- Modify: `apps/server/src/services/creation-chat/actions/strict-subtitle.ts`
- Modify: `apps/server/src/services/creation-chat/actions/index.ts`
- Modify: `apps/server/scripts/probe-action-dispatch.ts`
- Modify: `apps/server/scripts/probe-arch.ts`
- Modify: `apps/server/scripts/probes/m44/compose.ts`
- Modify: `apps/server/scripts/probe-m30.ts`
- Modify: `apps/server/scripts/probe-m31.ts`
- Modify: `apps/server/scripts/probe-m47.ts`

**Interfaces:**
- Consumes: `getAction(key, chain?)`、`actionChainOf(run)`、`registerChainAction`、`recipeOf(run)`、严格校验工具、对白双路线工具。
- Produces: `MergeApprovedPolicy`、`FfmpegMergePolicy`、`runFfmpegMerge(ctx, policy?)`、`creationMerge(ctx)`。
- Produces: 组合根注册 `registerChainAction('ffmpeg_merge', 'easy', creationMerge)`。

- [x] **Step 1: 扩展真实 bootstrap 身份断言并观察 RED**

在 `probe-action-dispatch.ts` 中加入 `ffmpegMerge` default 与 `creationMerge` easy 身份输出和两条断言。旧实现下 easy 回退 default，RED 成立。

- [x] **Step 2: 扩展架构闸并观察 RED**

`invertedFiles` 加入 `'pipeline/actions/ffmpeg-merge/index.ts'`；新增产品实现存在性断言与旧严格文件不存在断言：

```ts
check(existsSync(join(SERVER_SRC, 'services/creation-chat/actions/creation-merge.ts')), '轻松创作批准合成实现已迁到产品侧')
check(!existsSync(join(SERVER_SRC, 'pipeline/actions/ffmpeg-merge/strict.ts')), '严格合成校验已迁出基座')
```

- [x] **Step 3: 定义中立策略**

创建 `ffmpeg-merge/types.ts`：

```ts
import type { Asset } from '../../../db/schema'
import type { AlignPlan } from './align'
import type { Segment } from './segments'

export interface MergeDialogueTiming {
  videoDuration: number
  audioDuration: number
  videoStart: number
  audioStart: number
}

export interface MergeDialogueClip {
  timing: MergeDialogueTiming
  [key: string]: unknown
}

export interface MergeApprovedPolicy {
  readonly dialogue: boolean
  readonly estimatedDialogue: boolean
  readonly resolution: string
  readonly strictBgmAssetId: number | null
  readonly musicMode: string | null
  readonly musicPin: unknown
  readonly musicStyle: string
  segments(rows: Asset[]): Segment[]
  dialogueClips(rows: Asset[]): Promise<MergeDialogueClip[]>
  verifyDialogueSubtitle(args: {
    subtitle: Asset | undefined
    srtRelPath: string | null
    voiceCount: number
    subtitleCount: number
    clips: MergeDialogueClip[]
    projectId: number
  }): void
  voicePlan(voices: Asset[]): AlignPlan
  assertSrt(path: string, plan: AlignPlan, voices: Asset[]): void
  assertOutput(path: string): void
  inspectOutput(path: string): void
}

export interface FfmpegMergePolicy {
  approved?: MergeApprovedPolicy
}
```

- [x] **Step 4: 基座改为 policy 注入**

入口改为 `ffmpegMerge(ctx) => runFfmpegMerge(ctx)`，`runFfmpegMerge(ctx, policy = {})` 持有原执行体。替换：

| 原产品语义 | 中立 policy 消费 |
| --- | --- |
| `recipeOf(ctx.run)` | `policy.approved` |
| `strict && !recipe` | `strict && !approved` |
| `recipe?.plan.performance === 'dialogue'` | `approved?.dialogue === true` |
| 批准纵横比映射 resolution | `approved.resolution` |
| `strictSegments(recipe.plan, rows, ...)` | `approved.segments(rows)` |
| strict/estimated dialogue clips | `approved.dialogueClips(rows)` |
| 对白字幕 expected/validationHash 校验 | `approved.verifyDialogueSubtitle(...)` |
| `strictVoicePlan` / `assertStrictSrt` | `approved.voicePlan` / `approved.assertSrt` |
| 严格 BGM 资产与配乐快照 | `approved.strictBgmAssetId` / `musicMode` / `musicPin` / `musicStyle` |
| `isEasyChainRun` 品牌放行 | `approved` 存在且 `composeCfg.brandApply !== false` |
| `recipe.estimatedDialogue` 快照与时间源 | `approved.estimatedDialogue` |
| `assertStrictOutput` / 对白成片检查 | `approved.assertOutput` / `approved.inspectOutput` |

`buildComposeArgs({ nativeAudio: dialogueClips.map((clip) => clip.timing) })` 的发送口径保持不变。

- [x] **Step 5: 严格校验迁出基座**

将 `pipeline/actions/ffmpeg-merge/strict.ts` 原样移到 `services/creation-chat/strict-merge.ts`，只修相对 import。`strict-tts.ts`、`strict-subtitle.ts` 改为 `../strict-merge`。基座不再 import `CreationPlan` 或任何 creation-chat 模块。

- [x] **Step 6: 产品侧构造批准策略并注册 easy 槽**

创建 `creation-merge.ts`，从冻结 recipe 注入：

- aspectRatio 到 `720x1280/1280x720/720x720`。
- `segments` → `strictSegments(recipe.plan, rows, ctx.run.projectId)`。
- `dialogueClips` → 估算 `estimateDialogueClip` 或严格 `validatedDialogueClip`，按 `recipe.estimatedDialogue` 分流。
- `verifyDialogueSubtitle` → 拒绝 TTS 混入、缺/多字幕、归属或类型错误、validationHash 或 SRT 文本不一致；错误文案保持 `人物对白必须使用原声和配套字幕，禁止混入 TTS` 与 `对白字幕与当前原声不匹配，禁止使用陈旧字幕`。
- `voicePlan` / `assertSrt` / `assertOutput` / `inspectOutput` → 迁移严格工具与成片检查。
- BGM 字段来自 `recipe.refs`、`recipe.plan.music`、`recipe.endpoints.music`、`recipe.plan.style`。
- 组合根注册 `ffmpeg_merge/easy`。

- [x] **Step 7: 探针改走真实分派**

m44 compose、m30、m31、m47 中所有 easy run 的直接 `ffmpegMerge(ctx)` 改为：

```ts
bootstrapActions()
getAction('ffmpeg_merge', actionChainOf(run))(ctx)
```

route/default 探针可继续直接调用 default。保留既有断言与媒体结果。

- [x] **Step 8: 跑定向 GREEN**

```bash
cd apps/server && npx tsx scripts/probe-action-dispatch.ts
cd apps/server && npx tsx scripts/probe-arch.ts
cd apps/server && npx tsx scripts/probe-m44.ts --section=asr-tasks
cd apps/server && npx tsx scripts/probe-m30.ts
cd apps/server && npx tsx scripts/probe-m31.ts
cd apps/server && npx tsx scripts/probe-m47.ts
```

Expected: 全部退出 0；严格/估算对白合成、旁白合成、SRT 陈旧拒绝、品牌/BGM 与参数快照不变。

### Task 2: 变异证明、静态门禁、全量回归、复核与正式收口

- [x] **Step 1:** 三类变异：基座注册 `ffmpeg_merge/easy`、`ffmpeg-merge/index.ts` 临时 import `recipeOf`、恢复 `strict.ts` 于基座；每次验证 RED 后恢复并核对 SHA-256。
- [x] **Step 2:** `pnpm check:comments`、`pnpm -r typecheck`、web format、模板校验全部通过；基座 `pipeline/**` 对 `services/creation-chat` 的 import 为零。
- [x] **Step 3:** `pnpm --filter @acs/server probe:all` 全绿，与上一轮 `86 / 7176 / 549.9s` 对账。
- [x] **Step 4:** scoped review 默认引擎、严格/估算双路线、BGM/品牌、快照、探针分派与架构闸。独立代理不可用时由控制方自审并如实记录。
- [x] **Step 5:** 追加正式落地记，勾选计划，删除 `.superpowers/tmp-audit/action-chain-ffmpeg-merge/`；不提交 Git。