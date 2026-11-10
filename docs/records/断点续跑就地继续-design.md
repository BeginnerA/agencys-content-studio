# 断点续跑就地继续设计

> 日期：2026-11-09
> 范围：`POST /runs/:id/resume`、轻松创作会话恢复（`POST /creation-sessions/:id/retry`）、运行详情/画布/创作进度前端、相关探针与文档。
> 结论：**凡是能在原 run 内完成的恢复，一律在原 run 内继续**；配置重钉、连续性 `rerun` 也不再派生新 run。只有无法在同一 run 内安全恢复的情况才阻断（模板已变化、实例不可解析、批次已取消、已有派生后继），历史遗留的孤儿派生 run 仍按原逻辑认领。

## 1. 背景与问题

现网 run #144 因供应商账户欠费在视频生成步骤失败。用户充值后点击「断点续跑」，系统新建了派生 run，而不是继续执行 #144。用户要求不止于此：**只要能在同一个任务中续跑，就不要新起任务**——欠费只是其中一个场景，配置变化后恢复、连续性重冻结恢复同样应留在原 run。

现有两条恢复路径都会新建 run：

1. 轻松创作批准链（`isCreationTemplate`）：`POST /runs/:id/resume` 委派 `retryCreation`，复制 run、步骤与任务，写 `resumedFromRunId`，追加重绑会话，然后启动新 run。配置漂移被接受时也走这条派生路径。
2. 专业/工作流链：`insertResumedRunAndSteps` 复制 run 与步骤，迁移 `gen_tasks`，`bindContinuityResume` 绑定连续性，启动新 run。连续性 `rerun` 也走这条派生路径。

派生带来四个实际问题：

- **任务身份断裂**：同一件事被拆成 #143 → #144 → #145，剧集 `latestRunId`、会话当前 run、运行列表持续漂移；用户看到的是「又新建了一个任务」。
- **历史与审计语义变差**：派生 run 与源 run 各持一半任务与用量，批次统计只反映原始提交；失败原因需要跨 run 拼接。
- **重复迁移付费任务**：每次派生都要移动 `gen_tasks` 并判断哪些可复用，任何遗漏都意味着重复提交。
- **与引擎既有能力重复**：`engine.startRun` 本来就跳过 `succeeded` 步骤，`resetStepForRerun` 已经证明「重置步骤 + run 回 queued」可以安全地就地续跑；派生不是技术必需，只是历史实现。

## 2. 目标与决策

### 2.1 硬约束

- 同一 run 就地续跑时，**run.id 不变**，已成功步骤及其产物、已成功任务及其供应商任务号、用量记录全部保留。
- 任何「可能重复计费」的重新提交都必须有用户显式确认，且确认对象可追溯到具体任务。
- 就地改写配置或连续性输入时，**执行输入、批准锚点与审计账必须在同一事务内一起更新**，不允许出现「输入已换、批准仍是旧「或「批准已换、输入仍旧」的半状态。
- 崩溃、并发、批次、工作流、质量评估、会话与剧集联动都必须收敛，不能留下半状态。

### 2.2 决策表

| 场景 | 续跑模式 |
| --- | --- |
| 轻松创作链，端点/音色/ASR 与批准快照一致，模板哈希一致 | **同 run** |
| 轻松创作链，配置漂移且用户 `accept_config_drift=true`、当前实例可解析 | **同 run**：按当前配置重钉端点/音色/ASR，同步刷新 `run.input.recipe` 与 `approvedPlan`，旧快照写入 `_resumeLog` |
| 轻松创作链，配置漂移但未接受 | 409 `configuration_changed`（行为不变） |
| 轻松创作链，已批准实例被删除或不可解析、音色跨族不兼容 | 409 `configuration_changed` / `voice_incompatible`（无法在同一 run 内安全恢复） |
| 轻松创作链，模板哈希已变化 | 409 `template_changed`，引导复制需求重新规划（模板结构/计划需要重新批准，不属于「续跑」） |
| 专业链，连续性决策 `off` | **同 run** |
| 专业链，连续性决策 `inherit` | **同 run**（用持久消费证据把目标步权威回写为 succeeded，零模型调用） |
| 专业链，连续性决策 `rerun` 且携冻结批准 | **同 run**：用冻结包改写 `run.input.continuity_context`，`claimContext` 直接绑定到本 run，目标步重新执行 |
| 连续性缺口/未知费用/批准冲突 | 409（沿用现有错误码，行为不变） |
| 所属批次已 `cancelled` | 409 `batch_cancelled`（批次取消是用户显式终态） |
| 存在派生后继 run（无论终态还是在途，历史遗留） | 409 `already_resumed`，并在文案指向该后继 run：续跑应该发生在链上最新的 run |
| 存在可认领的孤儿派生 run（历史遗留、仍在途、丢失链归属） | 认领既有 run（行为不变，零计费，`mode='derived'`） |
| 并发续跑 / 引擎仍在执行 | 409 `already_resuming`（轻松创作链也接受 `busy`） |

> 说明：用户要求「只要能在同一个任务中续跑的就不要新起任务」。配置重钉与连续性重冻结都**能**在同一 run 内安全完成，因此从派生改为就地。模板变化不是续跑——计划结构与批准方案都需要重建，因此保持阻断并引导重新规划，而不是派生一个携带旧批准的新 run。

### 2.3 为什么现在可以就地改写批准输入

旧设计认为「批准输入一经冻结就不可改写」，因此配置重钉和连续性重冻结必须派生。这个约束可以换成更精确的版本：

- **冻结的是批准内容，不是存储位置**。端点快照、批准方案、承接包都是内容寻址（`configHash` / `approvedPlan` / 包资产与 `approvalHash`）；就地更新时旧内容要么作为资产保留（承接包），要么把旧值摘要写入 `_resumeLog`，审计链仍然可追溯。
- **连续性输入哈希不受槽位改写影响**：`effectiveInput` 在计算 `inputHash` 前就删除 `continuity_context`，因此把新包挂回同一 run 的输入槽位不会让已冻结批准失效，重复续跑也仍能通过同一套校验。
- **执行期读的是 run 当前输入与批准锚点**：`assertRecipeSources` 要求 `run.input.recipe` 与 `session.approvedPlan` 一致；在同一事务内同时更新两者即可通过，不会出现只改一半的窗口。
- **连续性认领本就以 run 为单位**：`claimContext` 把 frozen 包 CAS 绑定到传入的 run；传入源 run 与传入派生 run 的机制完全相同，执行期 `loadTargetPack` 按 `runId` 找到绑定行。

派生因此只保留一个用途：认领历史遗留的孤儿派生 run（不新建、不计费）。

## 3. 同 run 续跑的状态规则

### 3.1 run

`failed` / `cancelled` → `queued`：

- `status='queued'`、`error=NULL`、`completedAt=NULL`、`currentStepKey=NULL`、`updatedAt=now`。
- `resumedFromRunId`、`templateSnapshot`、`workflowId`、`workflowSeq`、`chainKind`、`batchId`、`input`（除本次要改写的槽位与 `_resumeLog` 外）均保持不变。
- 用条件更新做认领：`WHERE id=? AND status IN ('failed','cancelled')`；0 行即说明已被并发续跑/已完成，返回 409 `already_resuming`。
- 派生后继检查先于认领：存在 `resumedFromRunId=本 run` 的后继行（任意状态）→ 409 `already_resumed`，文案给出后继 run id，引导在该 run 上续跑。

### 3.2 步骤

| 原状态 | 续跑后 |
| --- | --- |
| `succeeded` | 原样保留（status/input/output/attempts/completedAt） |
| `skipped` | 原样保留 |
| `failed` / `cancelled` / `pending` / `running` / `waiting_input` | `pending`；`input=NULL`、`output=NULL`、`error=NULL`、`completedAt=NULL`、`attempts=0` |

清空 `output` 与派生复制的既有口径一致，避免残留被否决的 gate 标记或半成品指针。`failed` 步骤的错误文本属于诊断信息，run 的 `_resumeLog` 会保留一次失败摘要；步骤级 `error` 不再展示。

连续性 `inherit` 的例外：目标步先按上表重置为 `pending`，随后 `bindContinuityResume` 在同事务内用持久证据把它权威回写为 `succeeded`（含产物与 `continuity_inherit` 元数据），零模型调用。

### 3.3 任务

对非保留步骤下的 `gen_tasks`：

- `succeeded`：保持原样（不迁移 run/step；产物、`resultAssetId`、`taskId` 全保留）。
- 其余状态：`status='pending'`、`attempts=0`、`errorMsg=NULL`、`completedAt=NULL`。
- `taskId` 默认保留 → 引擎优先续轮询，不重新提交。
- `resultAssetId` 默认保留：它是「供应商原始响应已落库」的缓存证据（如严格 ASR 转写已捕获但校验未过），
  动作层据此确定性复用、零联网零重发；保留它不影响「重投」判定，后者只认 `verified_failed_task_ids`。
- 若该任务 id 出现在 `verified_failed_task_ids` 中：额外 `taskId=NULL`、`resultAssetId=NULL` → 引擎重新提交。

### 3.4 两个确认闸

1. **受理状态不明**（既有 `isAmbiguousSubmitted`：`status!=='succeeded' && attempts>0 && !taskId && !resultAssetId`）
   - 任一命中且未 `confirm_ambiguous=true` → 409 `needs_verification`。
   - 该闸从「仅对话调度来源的 run」扩展到**所有可续跑 run**；非对话链此前会静默重投，属于重复计费隐患，本次一并收紧。
2. **已终态失败但保留供应商任务号**（`status IN ('failed','cancelled') && taskId != null && resultAssetId == null`）
   - 默认只恢复查询；查询得到供应商失败后任务再次失败，不会自动重投。
   - 用户在供应商侧核验后，可把这些任务 id 放入 `verified_failed_task_ids` → 清 `taskId` 与 `resultAssetId` 重投。
   - 校验（`bad_task` 422）：id 必须属于本 run，且满足其一——
     - `status IN ('failed','cancelled')`（任何 `taskId` 状态）；
     - `attempts > 0 && !taskId && !resultAssetId`（受理状态不明；清空为无操作，仅用于把 `confirm_ambiguous` 的确认落到具体任务）。
   - `succeeded` 任务、在途（`pending`/`processing`）且已有 `taskId` 的任务一律拒绝：重投它们即重复计费。
   - `resumeTasks[].resubmittable` 与该校验共用同一判定，前端不再自行推断哪些任务可勾选。

### 3.5 输入与批准锚点的就地更新

- **轻松创作配置重钉**（`accept_config_drift=true` 且预检已改写 `recipe`）：
  - `run.input.recipe = JSON.stringify(recipe)`（新 `configHash`/`model`/`unitPrice`/音色/ASR 快照）。
  - `creationSessions.approvedPlan = JSON.stringify(recipe)`（与 `assertRecipeSources` 的比对口径同源）。
  - `planHash`、`planRevision` 不变：计划结构、素材、参考素材、批准文本都没有变化。
  - 旧端点/音色/ASR 快照与旧 `recipe` 哈希写入本条 `_resumeLog`，作为「批准内容曾变更」的审计凭据。
- **连续性 `rerun`**：
  - `run.input` 用 `continuityRerunInput(raw, approval)` 改写：删除旧 `continuity_context`，挂上新冻结包资产。
  - `claimContext` 在同一事务内把包 CAS 绑定到**本 run**；目标步步骤级绑定仍由执行期 `loadTargetPack` 完成。
  - 旧 `continuity_context` 资产 id 与包 `contextId` 写入 `_resumeLog`；旧包资产只读保留。
  - `effectiveInput` 已剔除 `continuity_context`，批准包的 `inputHash` 校验不受槽位改写影响。
- **连续性 `off` / `inherit`**：`run.input` 不变。
- **字幕修订指针**：同 run 保留 `_subtitleEdits`（仍指向本 run 的成片）；仅历史派生复制才剥离。

### 3.6 `_resumeLog`

同 run 续跑没有「新 run 行」承载审计，因此在 `run.input` 追加内部账：

```json
{
  "_resumeLog": [
    {
      "at": 1762700000000,
      "source": "run_detail | creation_retry",
      "mode": "same_run",
      "continuity": {
        "kind": "off | inherit | rerun",
        "contextAssetId": 918,
        "previousContextAssetId": 905,
        "contextId": 77
      },
      "configRepin": {
        "previousRecipeHash": "…",
        "services": [
          { "service": "video", "from": { "model": "MiniMax-Hailuo-2.3", "configHash": "…", "unitPrice": 0.5 },
            "to": { "model": "MiniMax-Hailuo-2.3", "configHash": "…", "unitPrice": 0.7 } }
        ],
        "voice": { "from": "male-qn-qingse", "to": "male-qn-qingse" },
        "asr": { "from": { "model": "whisper-1", "configHash": "…" }, "to": { "model": "whisper-1", "configHash": "…" } }
      },
      "verified_failed_task_ids": [607, 608],
      "previous_error": "motion: 执行异常: 视频生成失败 2 个镜头（失败镜头：S7、S8）"
    }
  ]
}
```

- 最多保留最近 10 条，避免输入无限增长。
- `effectiveInput`（连续性输入哈希）**显式剔除 `_resumeLog` 与 `continuity_context`**，因此续跑账不会改变已冻结的 `inputHash`，也不会影响建 run 的幂等复用判定。
- 历史孤儿派生认领仍复制源 run 的 `_resumeLog`（历史随行），不追加新条。

## 4. 副作用收敛

同 run 续跑必须把「这次 run 已经结束过」留下的派生状态收回来。

### 4.1 批次

- `run.batchId != null` 且批次 `cancelled` → 409 `batch_cancelled`（取消是用户显式终态，不因单 run 续跑复活）。
- 其余终态批次（`failed`/`partial_failed`/`completed`）→ 在事务内改回 `running`，并按当前 run 状态重算 `total/finished/succeeded/failed`。
- 提交后调用 `notifyRunSettled(run.id)` 让批内调度泵感知；`engine.startRun` 与批次泵都幂等，重复驱动会被吸收。
- 行为变化：续跑不再是「批次外独立 run」，批次的成功/失败计数会在续跑后继续收敛。

### 4.2 工作流

- 提交后 `activatePausedWorkflow(run.workflowId)`：段失败会把链置 `paused`，续跑的就是该段，链必须回到 `active`。
- 段完成后仍由 `advanceWorkflowCore` 推进后续段，语义不变。

### 4.3 质量与一致性评估

在续跑事务内清理本 run 的**派生评估结果**：

- 删除 `quality_gates`、`quality_issues`、`quality_scores` 中 `runId=本 run` 的行。
- 删除 `character_consistency_results` 中 `runId=本 run` 的行。
- `repair_runs` 中状态为 `proposed`/`approved`/`running` 的行置 `cancelled`，`stopReason='source_run_resumed'`；`completed`/`failed`/`cancelled` 保留为历史。

理由：这些行是对「已失败/半成品 run」的评估，步骤重跑后继续展示会与新结果矛盾；它们都是可重算派生数据。代价：人工豁免过的 `quality_issues` 会丢失，续跑后需重新评估与豁免。

**不清理** `review_findings`：问题单绑定 `baseFinalAssetId`（具体成片基准），是用户创作资产而非派生评分；重合成后用既有复检机制（`needsRecheck` / `recheckState`）呈现变化，不删除用户问题单。

### 4.4 轻松创作会话

- 会话 `runId`、`planHash`、`planRevision` 不变（同 run）。
- 配置重钉时就地刷新 `approvedPlan`（§3.5）；无漂移时不动。
- `runHistory` 追加 `{from: runId, to: runId, key: idempotencyKey}`：`from`/`to` 相同没有跳转信息，但它是
  `retryCreation` 的幂等台账——不追加会让同键重试落到「run 已 queued/running」的 `busy` 409，而不是幂等返回。
- 恢复动作写一条 `creation_messages`：
  `已从断点恢复并在原运行内继续；成功任务与产物将复用。`
  `payload={kind:'retry', runId, inPlace:true, verifiedFailedTaskIds, configDrift?: [...], continuityKind?: 'off'|'inherit'|'rerun'}`。

### 4.5 剧集、用量与并发

- `linkEpisode` 照常调用：run id 未变，`episodes.latestRunId` 不变。
- `usage_records` 全部保留（既有实际花费不因续跑消失）；新花费按既有 `recordUsage` 追加。
- 续跑前 `refreshGlobalConcurrency()`，保证 `startRun` 读到最新上限。
- 提交后启动：`activatePausedWorkflow` → `engine.startRun(run.id)` → 批次 `notifyRunSettled` → `linkEpisode`。
- 崩溃窗口：事务提交后、`startRun` 前进程退出，run 停在 `queued`；启动恢复会把非批次 `queued` run 重新拉起，批次 `queued` 由 `reconcileBatches` 拉起，与现有语义一致。

## 5. 服务与路由改造

### 5.1 新增 `apps/server/src/services/run-resume.ts`

导出同 run 续跑原语，事务由调用方持有：

```ts
export interface InPlaceResumeOptions {
  verifiedFailedTaskIds: number[]
  continuity: ResumeDecision            // off | inherit | rerun
  source: 'run_detail' | 'creation_retry'
  previousError: string | null
  /** 轻松创作配置重钉时的新 recipe 与旧快照摘要；其余链路为 undefined。 */
  configRepin?: { recipe: CreationRecipe; previous: Record<string, unknown> }
}

export function assertResumeTasksEligible(runId, verifiedIds): Promise<void>   // 422 bad_task
export function assertNoDerivedSuccessor(ex, runId): Promise<void>             // 409 already_resumed
export function claimRunForResume(ex, runId): Promise<PipelineRun>             // 条件更新 CAS
export async function resetRunForResume(ex, run, opts): Promise<void>         // 输入槽位/步骤/任务/质量/批次/_resumeLog
export async function startResumedRunInPlace(run): Promise<void>              // 提交后：激活链、启动引擎、批次泵、剧集联动
```

- `claimRunForResume` 在批次 `cancelled` 时抛 `InPlaceResumeError('batch_cancelled', 409)`；认领失败抛 `already_resuming` 409。
- `resetRunForResume` 内调用 `bindContinuityResume(ex, run, decision)`：`rerun` 认领承接包到本 run，`inherit` 证据回写目标步；
  `configRepin` 存在时同事务更新 `run.input.recipe` 与 `session.approvedPlan`。全部动作同一事务，任一失败整体回滚。
- 不把 `engine.startRun` 放进事务：沿用现有「提交后启动」模式。

### 5.2 `apps/server/src/routes/runs.ts`

- 轻松创作分支：继续调用 `retryCreation`；后者始终就地续跑（§5.3）。响应统一 `{ run, mode }`。
- 通用分支：
  1. 状态校验、`refreshGlobalConcurrency`、孤儿认领保持现有顺序；
  2. `assertNoDerivedSuccessor`（终态/在途派生后继都阻断，指向后继 run）；
  3. 预算闸保持；
  4. `prepareContinuityResume` 决策（off/inherit/rerun 均进入就地路径）；
  5. 新事务：`claimRunForResume` → `resetRunForResume` → 提交；
  6. 提交后 `startResumedRunInPlace`，返回 `{ run, mode:'same_run' }`。
- 删除 `insertResumedRunAndSteps` 与 rerun 派生事务；`rebindCreationSession` 仅保留给孤儿认领。
- 新增请求字段解析：`verified_failed_task_ids`（正整数数组，≤100）；未携带视为空数组；类型非法 400。
- `confirm_ambiguous=true` 时服务端仍按 `isAmbiguousSubmitted` 计算并加入可重投集合，与前端勾选合并去重。
- 顶层注释与响应注释同步改为「默认同 run；无法就地恢复才阻断/认领」。

### 5.3 `apps/server/src/services/creation-chat/execution.ts`

- 把端点解析/漂移判定/模板哈希/来源断言/未计价/预算/任务核验抽成预检函数。
- 未计价闸按「剩余工作」计算：`remainingUnpriced(recipe, tasks)` 只统计会被重跑的任务所绑定的端点快照（`unitPrice === null`）；规划期已消费的参考解析与已成功任务不计入，旧预检 `estimate.unpriced` 不再作为续跑闸门。剩余未计价非空且未携带 `accept_unpriced` → 409 `unpriced`，文案逐项点名端点与阶段。
- 预检结果含 `recipeRewritten` 与改写后的 `recipe`：`false` → 输入不变；`true` → 同事务刷新 `run.input.recipe` 与 `approvedPlan`。
- 任务核验校验收紧为 §3.4 的 `bad_task` 口径；现有 `uncertain`（`attempts>0 && status!=='succeeded'`）判据不得再直接当作
  「可核验重投」白名单，否则会把已有 `taskId` 的在途任务放行成重复提交。
- `confirm_ambiguous` 由路由换算出的任务 id 与请求携带的 `verified_failed_task_ids` 合并去重后再进预检。
- `retryCreation` 返回 `{ runId, mode: 'same_run' }`；幂等台账 `runHistory` 按 §4.4 追加。
- 就地执行事务内完成：认领 run、重置步骤/任务、输入改写、`_resumeLog`、质量清理、批次重开、会话消息；提交后启动。
- 派生后继守卫：目标 run 已有派生后继 → 409 `already_resumed`，不再复制。
- 会话并发：继续使用 `creationWrite` 串行化；run 状态 CAS 是第二道闸。会话状态仍走现有 `started → starting → started`，不新增状态。

### 5.4 连续性 `rerun` 的就地顺序

1. `prepareContinuityResume`（事务内只读）校验冻结包、输入哈希、未知费用同意；
2. `claimRunForResume` 把 run 从 `failed`/`cancelled` CAS 到 `queued`；
3. 重置步骤与任务（目标步回 `pending`）；
4. 用 `continuityRerunInput` 改写 `run.input.continuity_context`；
5. `bindContinuityResume` → `claimContext`（frozen → bound，`runId` 即本 run）；
6. 写 `_resumeLog` 与副作用；
7. 提交后激活工作流并 `engine.startRun(run.id)`。

执行期 `loadTargetPack` 按 `runId` 找到 bound 行并做步骤级 CAS，与派生路径共用同一套校验；没有新增执行期分支。

## 6. API 契约

### 6.1 `POST /runs/:id/resume`

请求体（全部可选）：

```jsonc
{
  "confirm_ambiguous": true,               // 既有：确认重投受理状态不明任务
  "accept_config_drift": true,             // 既有：接受按当前配置重钉（同 run 就地刷新批准锚点）
  "accept_unpriced": true,                 // 新增：接受剩余工作里的未计价项（价格依供应商）
  "verified_failed_task_ids": [607, 608],  // 新增：已核验供应商终态失败、允许重投的任务
  "continuity_approval": { /* ... */ },    // 既有：连续性 rerun 批准（同 run 就地挂包）
  "unknown_use_id": 123,
  "accept_possible_duplicate_cost": true
}
```

响应 202：

```jsonc
{
  "run": { /* toRunView；正常续跑时 id 与请求一致 */ },
  "mode": "same_run"   // "same_run" | "derived"（derived 仅历史孤儿认领）
}
```

- 前端不依赖 `mode` 决定跳转：是否跳转只看 `run.id` 是否变化。
- 错误面新增：`batch_cancelled`(409)、`bad_task`(422)、`already_resuming`(409)；`already_resumed` 扩展为「存在任意派生后继」。

### 6.2 `GET /runs/:id`

新增字段（仅 `failed`/`cancelled` 时计算，其余为 `null`/空数组）：

```jsonc
{
  "resumeMode": "same_run",              // 正常续跑恒为 same_run；仅存在可认领孤儿时为 "derived"
  "resumeTasks": [
    {
      "id": 607,
      "kind": "video",
      "label": "第 7 镜",
      "status": "failed",
      "attempts": 1,
      "has_task_id": true,
      "has_result_asset": false,
      "resubmittable": true,             // failed/cancelled 且有供应商 task_id、无已捕获产物 → 核验后可重投
      "error": "媒体请求未完成…"
    }
  ],
  "resumeUnpriced": [                    // 剩余工作里的未计价项（端点 unitPrice 为空）；非空时续跑需 accept_unpriced
    "openai_audio / whisper-1（原声转写 × 4）"
  ]
}
```

`resumeUnpriced` 与续跑闸门同一判据（`remainingUnpriced`）：只算会被重跑的任务，已成功任务与规划期已消费的参考解析不计入。`resumeMode` 与 POST 决策共用同一判定函数，前端不再自行推断。既有字段 `resumeNeedsVerification`、`ambiguousTaskIds`、`resumeConfigDrift`、`continuityResume`、`creationSessionId` 保持不变；不再新增 `resumeDerivedReason`（配置漂移、连续性重冻结不再派生）。

### 6.3 `POST /creation-sessions/:id/retry`

请求/响应新增 `mode`；`runId` 恒等于请求中的 `runId`。其余校验不变。

## 7. 前端改造

### 7.1 运行详情 / 画布（`apps/web/src/lib/confirm.ts`）

- 文案统一按「原 run 内继续」表述：
  - 基础：`将在运行 #id 内从失败步骤继续，已完成步骤与产物保留；后续制作可能产生费用。`
  - 配置漂移：追加`将按当前配置重新钉住已批准端点（模型/价格可能变化），仍在运行 #id 内继续。`
  - 连续性重冻结：追加`将用本次批准的承接包更新连续性输入，仍在运行 #id 内继续。`
- 从 `resumeTasks` 取出 `resubmittable` 任务，逐条列在确认文案中（镜头/任务号/错误摘要），确认后作为 `verified_failed_task_ids` 发送；这些是「已失败且有供应商任务号」的任务，用户必须明确同意重新提交。
- 保留 `confirm_ambiguous` 与 `accept_config_drift` 逻辑。
- `resumeUnpriced` 非空时在确认文案中逐项列出，用户确认后携带 `accept_unpriced`；为空时不发送该字段。
- 续跑成功后刷新当前详情；仅当返回的 `run.id` 与当前不同（历史孤儿认领）才跳转。

### 7.2 轻松创作进度（`apps/web/src/views/easy-create/CreationProgress.vue`、`use-creation-chat.ts`）

- `uncertainTasks` 投影补充 `status`。渲染两组：
  - 无外部编号任务：必须逐项勾选（现有行为）。
  - 有外部编号且 `status IN ('failed','cancelled')`：新增可选勾选「已核实供应商侧失败，授权重新提交」。
  - 有外部编号且仍在途（`pending`/`processing`）：保持「默认恢复查询」，不可勾选重投。
- `recovery.queryTaskCount` 文案改为「N 个有编号的未完成任务默认恢复查询；其中 M 个已失败，可在上方勾选后重新提交」。
- `retry()` 发送勾选集合；恢复成功后提示「已在原运行内继续」，进度卡继续轮询同一个 run。
- 配置漂移接受后仍停留同一会话与 run，不再出现「新 run 已创建」。

### 7.3 运行详情入口

- 轻松创作 run 仍显示「回到创作会话」入口（会话是确认与核验真源）；专业 run 直接显示「断点续跑」。
- 同 run 续跑后详情页保持当前 URL，不出现「新 run」跳转。

## 8. 探针与测试计划（先红后绿）

### 8.1 新增/改写断言（先写失败用例）

1. **同 run 主路径**：failed run（1 步 succeeded、1 步 failed、下游 failed）→ resume → 响应 `run.id === 源 id`、`mode='same_run'`、run `queued`、succeeded 步骤与产物不变、failed 步骤 `pending` 且 output 清空、成功任务不变、失败任务 `pending/attempts=0` 且保留 `taskId`、`_resumeLog` 追加；不产生 `resumedFromRunId` 新行。
2. **任务确认闸**：存在 `attempts>0 && !taskId && !resultAssetId` 的任务时，不带 `confirm_ambiguous` → 409 `needs_verification`；带 → 进入 pending 并保持无 taskId。
3. **核验重投**：`verified_failed_task_ids` 命中 failed/cancelled 任务 → 该任务 `taskId=NULL`、`resultAssetId=NULL`；指向 succeeded 任务、他 run 任务、或在途且有 taskId 的任务 → 422 `bad_task`。
4. **连续性 off/inherit 同 run**：inherit 场景 → 仍是同一 run，目标步被证据回写为 `succeeded`，台账绑定到本 run，零模型调用；`off` 场景 → 同 run 重置。
5. **连续性 rerun 同 run**：携冻结批准 → run id 不变、`run.input.continuity_context` 换成新包资产、`claimContext` 绑定本 run、目标步重新执行、`_resumeLog.continuity.previousContextAssetId` 记录旧包；重复续跑仍能通过 `inputHash` 校验。
6. **配置重钉同 run / 未接受 409**：轻松创作链漂移，无 `accept_config_drift` → 409 `configuration_changed`；有 → 同 run，`run.input.recipe` 与 `approvedPlan` 同步刷新且哈希一致、旧快照写入 `_resumeLog`；实例被删除 → 409 `configuration_changed`；无漂移 → 同 run、`runHistory` 追加 `from=to` 幂等跳、同键重放返回同一 runId 且不再启动引擎。
7. **模板变化 409**：模板哈希变化 → 409 `template_changed`，零写入。
8. **派生后继守卫**：源 run 已有终态或在途派生后继 → 409 `already_resumed` 且文案指向后继 id；后继为可认领孤儿时先认领（`mode='derived'`、零计费）。
9. **批次重开**：批内 failed run 续跑 → 批次 `running` 且计数按当前状态重算，提交后收到 pump；批次 `cancelled` → 409 `batch_cancelled` 且零写入。
10. **工作流激活**：段失败暂停链 → 续跑后链 `active`，run 完成后继续推进。
11. **质量与修复清理**：预置 gates/issues/scores/consistency 与 running repair → 续跑后全部消失/取消；`review_findings` 保留。
12. **`_resumeLog` 与哈希稳定**：`effectiveInput` 剔除 `_resumeLog` 与 `continuity_context`；同一 run 连续两次续跑后，续跑包的 `inputHash` 判定不因日志或槽位变化而 409。
13. **并发与崩溃**：两个 resume 并发 → 仅一个 202；通用链另一个 409 `already_resuming`，轻松创作链另一个 409 `busy` 或 `already_resuming`（会话串行 + run CAS 双闸）；提交后未启动的 `queued` run 在启动恢复时被拉起。
14. **API 契约**：`GET /runs/:id` 的 `resumeMode`/`resumeTasks` 与 POST 实际行为一致；`resumeTasks` 不含 succeeded，in-flight 任务 `resubmittable=false`。
15. **续跑未计价按剩余工作**：旧预检残留规划期参考解析、且剩余工作端点均有价 → 无 `accept_unpriced` 也能同 run 续跑；剩余工作端点无价 → 409 `unpriced` 并点名端点与阶段，携带 `accept_unpriced` 后同 run 续跑且零供应商请求；`GET` 的 `resumeUnpriced` 与会话投影同源，不展示已消费/已成功项。

### 8.2 需要改写的既有探针

| 文件 | 改动 |
| --- | --- |
| `apps/server/scripts/probes/m44/recovery.ts` | 场景 B 断言从「新 run 复制」改为「同 run 继续」：`res.runId === f.run.id`，成功视频任务仍属本 run，ASR 任务 pending 且 resultAssetId 保留；配置重钉接受场景改为同 run 并校验 `approvedPlan` 刷新 |
| `apps/server/scripts/probes/m70/resume.ts` | 9.1① inherit 与 9.1③ rerun 均改同 run；跨代继承改为「同一 run 多次 inherit 不重复记账」；9.2 故障注入移除「派生不残留」断言，改为「事务回滚后源 run 仍 failed、无新 run」 |
| `apps/server/scripts/probes/m70/lifecycle.ts` | L24 rerun 与 L25 off 均改同 run：无新 run、步骤重置、`_resumeLog` 落账；L26 源缺失 404 保持 |
| `apps/server/scripts/probes/m75/chain-resume.ts` | 主场景改为同 run：run id 不变、会话 `run_id` 不变、链归属不变、链被激活、`runHistory` 无跨 run 跳；孤儿认领场景保持；`confirm_ambiguous` 场景改同 run |
| `apps/server/scripts/probe-m49.ts` | G2+G4「派生新 run / resumedFromRunId / gen_tasks 迁移」改为同 run 断言 |
| `apps/server/scripts/probe-m42.ts` | 配置漂移接受场景由「新 run」改同 run（`run.id === runC5.id`，端点快照已重钉） |
| `apps/server/scripts/probe-m45.ts`、`probe-m64.ts`、`probe-m65-chain-start.ts`、`probe-m67-api-contract.ts`、`probe-m30/31/40/43/47/51/56`、`probe-m70.ts` | 检索 `resume`/`resumedFromRunId`/`runHistory`/「新 run」断言，按同 run 改为断言 id 不变或补 `mode`；无断言的仅做回归 |
| `apps/server/scripts/probes/m70/workflow.ts`、`m70/http.ts`、`m70/sources.ts`、`m70/context.ts`、`m70/contract.ts`、`m70/fixtures.ts` | 只改依赖「resume 必派生」的桩/断言；决策函数、台账与输入哈希断言保持不变 |

前端断言：`confirmRunResume` 文案与 `verified_failed_task_ids` 组装、连续性冻结后同 run 刷新、创作进度勾选集合（可在现有浏览器走查脚本中覆盖）。

### 8.3 真链路验收

在 run #144 所属项目验证：充值/恢复供应商账户后，从轻松创作进度勾选 S7、S8 两个已失败视频任务 → 恢复 → **仍是 run #144**，voice/captions/frames 成功产物复用，motion 与 compose 继续执行并收敛。该步骤会产生供应商费用，执行前单独向用户确认。

## 9. 风险与缓解

| 风险 | 缓解 |
| --- | --- |
| 就地改写批准锚点丢失历史 | 旧端点/音色/ASR 快照与旧 recipe 哈希写入 `_resumeLog`；旧承接包资产只读保留；会话消息记录本次变更 |
| 连续性槽位改写破坏已冻结批准 | `effectiveInput` 本就剔除 `continuity_context`；新增探针锁死槽位改写前后 `inputHash` 不变 |
| 并发续跑导致重复提交 | run 状态条件更新 CAS；`creationWrite` 串行；`engine.isRunning` 前置检查 |
| 已受理但无 taskId 的任务被静默重投 | 无条件 `needs_verification` 闸扩展到所有 run；必须 `confirm_ambiguous` |
| 有 taskId 的死任务默认轮询仍失败 | 预检返回 `resumeTasks`，前端列出并允许显式核验重投；失败文案指向「核实后重新提交」 |
| 配置重钉后单价变化，预算判断失真 | 预检按新 `recipe` 重算剩余成本并过预算闸；确认文案明确列出模型/单价变化 |
| 质量人工豁免丢失 | 设计明示代价；续跑后重新评估；不做静默保留（避免用旧豁免掩盖新问题） |
| 批次被取消后单 run 复活破坏批次终态 | `batch_cancelled` 409，零写入 |
| `_resumeLog` 污染连续性哈希 | `effectiveInput` 显式剔除该键，探针锁死 |
| 续跑派生链的祖先 run（其任务早已迁到子 run） | 新增派生后继守卫：存在任意后继即 409 并指向最新 run，不再允许在祖先上重新付费 |
| 历史设计文档仍写「新 run 复制」 | 历史 `docs/records/M**` 保留为当时记录；更新 `docs/getting-started.md`、`docs/acceptance.md`、`docs/milestones.md` 中描述当前行为的段落，并在本设计标注取代关系 |

## 10. 验收标准

1. 无配置漂移、无连续性重冻结的 failed/cancelled run，`POST /runs/:id/resume` 返回同一个 run id 与 `mode='same_run'`；已成功步骤/任务/产物/用量不变。
2. 配置漂移被接受时仍为同一 run，`run.input.recipe` 与 `approvedPlan` 同事务刷新且一致，旧快照可追溯；未接受或实例不可解析时 409。
3. 连续性 `rerun` 仍为同一 run，承接包绑定到本 run，目标步重新执行；`off`/`inherit` 同样不新建 run。
4. 重投类任务必须经过显式确认：无 taskId 的任务走 `confirm_ambiguous`，有 taskId 的终态失败任务走 `verified_failed_task_ids`；后者指向成功/在途任务时 422。
5. 模板变化 409；存在派生后继 409 并指向最新 run；仅历史孤儿认领会返回不同 run id 且零计费。
6. 批次、工作流、剧集、会话、质量评估、修复闭环、一致性结果、审片问题单在续跑后均无悬空或矛盾状态。
7. `_resumeLog` 可追溯最近 10 次续跑，且不改变连续性输入哈希与建 run 幂等判定。
8. 探针先红后绿：新增/改写断言失败 → 实现通过；受影响的 m44/m49/m70/m75 等探针全部更新并通过；服务端/前端类型检查、注释门禁、全量探针套件通过。
9. 真链路（用户确认费用后）：run #144 在原 id 内完成续跑，未新建 run；S7/S8 按显式核验重投。

## 11. 不在本次范围

- 模板变化时的自动重新规划或自动换模板续跑（仍要求复制需求重新规划）。
- 批次级「失败 run 一键重跑」（仍为 Backlog）。
- 历史派生 run 的回溯合并（不把 #143 → #144 压平为一条记录）。
- 自动把祖先 run 的续跑请求重定向到最新后继 run（本次只阻断并给出 id，由用户确认）。
- run 级审计表 / 独立续跑事件表（本次用 `_resumeLog`，不新增表结构）。

## 12. 兼容与发布

- API 只新增字段与 `mode`，既有调用方读取 `run.id` 不受影响；同 run 模式下 id 与源一致，前端不再依赖「id 必变」。
- 无数据库迁移；`_resumeLog` 为 `run.input` 内部键，旧数据缺省为空。
- 需回写当前行为文档：`docs/getting-started.md`、`docs/acceptance.md`、`docs/milestones.md`；历史 `M**` 记录不改写。
- 发布前完成探针全绿、类型检查与注释门禁；真链路验收另行取得用户费用确认。
