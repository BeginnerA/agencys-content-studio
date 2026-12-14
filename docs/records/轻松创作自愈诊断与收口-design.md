# 轻松创作自愈诊断与收口设计

> 日期：2026-12-12
> 范围：`apps/server/src/services/creation-chat/*`、`apps/server/src/services/budget.ts`、`apps/server/src/services/run-create.ts`、`apps/server/src/services/continuity/run-binding.ts`、`apps/server/src/services/creation-chat/agent/*`、`workspace/prompts/agent-route.md`、`apps/web/src/views/easy-create/*`、`apps/web/src/views/stats/*`、`apps/server/src/db/schema.ts` + `apps/server/drizzle/0011*`、相应探针。
> 结论：失败与挂起只做「读派生诊断 + 可执行建议」，不新增后台任务、不写诊断表、不自动重跑、不绕过确认闸；`personaPrompt` 接进模型 system 消息；`team` 清零、`escalateTo` 接成「预填需求」；四个死函数全部删除并交接职责；`start_key` 加部分唯一索引（index-only）；预算未配置在创作确认面可见且不写用户配置。
> 本文只产出设计。本轮未修改任何业务源码、迁移、模板、前端；未启动/重启服务；未跑真实付费 run；未对真实 `data/studio.db` 做写操作，也未现场复核真实库数字。

## 1. 绑定决策与不变量

以下九条是任务书已定决策，本设计只在其内部做实现取舍，不推翻：

1. 自愈不是无人值守自动重跑。产品面只做「诊断 + 可执行的修复建议」；任何启动 run 的动作仍走既有确认闸（`ready→starting` 条件更新 + `planHash`/`decisionHash`/`planRevision` 乐观锁），不新增绕过路径，不自动计费。
2. easy 审批链 `recipe`/`planHash`/逐镜续跑语义零变更（`execution.ts confirmEasy`、`recipe.ts assertRecipeSources/frozenSettings/recipeOf/remainingUnpriced`）。easy 失败只给「按原 recipe 就地续跑」或「复制需求重新规划走正常确认」，不改写 plan。
3. route 交付契约补齐（返修/逐镜选择/逐镜续跑）不在本轮，只列未来依赖。
4. 不新增付费面；诊断本身零 LLM、零网络。若未来诊断需要 LLM，必须复用 `checkBudget` 带 `estimatedCost` 与现有价表，且预算未配置时如实放行。
5. 除 `start_key` 部分唯一索引外不改 schema；索引迁移必须 index-only（不重建表），带 parity 与回滚说明。
6. `personaPrompt` 必须真正进入模型 system 消息，不得「保留但不接线」。
7. `decision.team` 与 `decision.escalateTo` 不得「展示但不生效」：各给接线与删除/清空两案、推荐、成本、风险，由协调者拍板。
8. 四个死函数各自给接线或删除决定：`matchesSnapshot`、`snapshotCatalogEntry`（`template-catalog.ts:81/87`）、`bindTargetStep`（`continuity/run-binding.ts:120`）、`stripResumeSubtitleEdits`（`run-create.ts:213`）。删除须含导出、类型、注释、探针、文档，并写明谁接管等价职责。
9. 预算未配置必须可见（最小改动）：不写用户配置，只解决「无熔断在生效」不可见。

## 2. 现状取证（落点，不复述产品背景）

| 事实 | 落点 |
| --- | --- |
| 规划失败直接回收 `draft` 并写 `error`（「规划未完成…可能已计费」），没有诊断分级 | `planning.ts:399-405` |
| 会话进入 `started` 后发送消息只回「已记为下一版建议」，`run` 已存在时不重规划 | `planning.ts:157-159` |
| 主规划 LLM 调用前已有预算闸，按序列化 messages 体积估 prompt 成本 | `planning.ts:285`；调用在 `:291` |
| easy 预检预算闸带逐项已知成本 | `preflight.ts:211` |
| route 确认预算闸不带 `estimatedCost`（缺省 0），与链首段同口径 | `route-execution.ts:109`；`workflow.ts:352/533` |
| 投影已算出 `issue`、`uncertainTasks`、`recovery.{resumable,requiredTaskIds,unpriced,configDrift}`、`review`、`stages` | `projection.ts:83-230`；通用投影 `:276-289` |
| `waiting_input` 闸的等待步骤与模板 gate 文案已投影为 `review` | `projection.ts:210-217` |
| 引擎崩溃恢复把 running/pending 置 failed，`waiting_input` 保留，且**不**触发 `notifySettled` | `engine.ts:721-765`；`index.ts:109` |
| `personaPrompt` 仅被路由层与探针使用，模型 system 消息不含人设 | `roles.ts:98`；`agent-run.ts:30-38`；`planning.ts:277` |
| `buildAgentSystemMessages` 还有一个「一句话任务」调用点 | `one-liner.ts:429` |
| `team` 仅展示，后端写入后无执行消费 | `normalize.ts:111/135/153`；`AgentDecisionCard.vue:56-58/306-311` |
| `escalateTo` 仅展示告警文案，无动作 | `AgentDecisionCard.vue:313-318` |
| 决策 schema 为 `.strict()`：删字段会让存量 decision 解析失败 | `decision-schema.ts:86/106/114` |
| 四个死函数的引用面 | `template-catalog.ts:81/87`（零调用）；`run-binding.ts:120`（仅 `probes/m70/fixtures.ts:344/367`）；`run-create.ts:213`（仅 `precision-rework-sections.ts:346/348` + 两份历史文档） |
| `start_key` 为裸 text，迁移从未建索引；四个认领点写入 | `schema.ts:700`；`execution.ts:81`；`route-execution.ts:128/152/194` |
| 预算缺失即 `{}`（不限制）；`budgetOverview` 无「是否配置」信号 | `budget.ts:41-51`；`:203-246` |
| 四个认领点均以 `status='ready'` 条件更新兜并发，输家 409 | `execution.ts:82`；`route-execution.ts:129/153/195` |
| 客户端确认键为随机 24 字符 + 前缀，按 hash+revision 换代 | `lib/api/creation-chat.ts:33-41`；`use-creation-confirm.ts:31-42` |

## 3. Q1 触发与幂等：诊断是读派生，不是事件

**结论：诊断只在读取会话详情时按当前库内事实计算，零写入、零后台任务、零钩子。**

- 落位：`store.ts` 的 `runProjection(session, run)` 在 `loadCreationProjection` 返回后调用新纯函数 `diagnoseRun(...)`，把结果挂到 `progress.diagnosis`。每次 `GET /creation-sessions/:id`（含前端 3 秒轮询）都按同一份输入重算。
- 输入：`run`（status/error/chainKind/templateKey/updatedAt/templateSnapshot）、已加载的 `steps`、`tasks`、投影结果（`issue`/`recovery`/`review`/`uncertainTasks`）。不查新表、不额外读库。
- 幂等：同一库快照必得同一结论（只有 `at` 时间戳不同）。因此不需要 `requestKey`、去重表或锁；重试读取天然安全。
- 为什么不写消息/建表/挂 `onRunSettled`：settle 钩子覆盖不到崩溃恢复窗口（`recoverInterruptedState` 置 failed 时不 `notifySettled`），写下的诊断文本会在恢复后过期；读派生天然覆盖所有状态来源，且不会因重放产生重复消息。
- 「自愈」的边界：所有建议都映射到既有动作——easy 就地续跑走 `POST /creation-sessions/:id/retry`（任务核验、未计价、配置漂移、预算四闸原样）；route 续跑走运行详情的 `POST /runs/:id/resume`（同源 `resetRunForResume`）；重新规划=新建会话后正常发送；审阅=既有 gate 面板。诊断本身不调用任何启动函数。
- 开关：`CSTUDIO_DIAGNOSIS=0|off|false` 时 `diagnoseRun` 返回 `null`，用于回滚/排查；缺省开启。开关只影响展示，不影响任何执行闸。

## 4. Q2 诊断产物契约（不新增表）

新增 `apps/server/src/services/creation-chat/diagnosis.ts`，导出纯函数与类型：

```ts
export type DiagnosisState = 'waiting' | 'stalled' | 'failed' | 'cancelled' | 'done'
export type DiagnosisCause =
  | 'waiting_review' | 'stalled' | 'config_drift' | 'ambiguous_submission'
  | 'gate_rejected' | 'delivery_missing' | 'provider_failed' | 'cancelled' | 'unknown'

export interface DiagnosisSuggestion {
  id: 'open_review' | 'verify_then_resume' | 'accept_config_drift' | 'resume'
    | 'rework' | 'replan' | 'open_run' | 'settings'
  label: string
  detail?: string
  /** 前端只做导航/聚焦，不新增写动作 */
  action: 'focus_recovery' | 'open_review' | 'open_run' | 'prefill_replan' | 'open_settings'
}

export interface RunDiagnosis {
  at: number
  state: DiagnosisState
  cause: { code: DiagnosisCause; title: string; detail: string }
  facts: string[]
  suggestions: DiagnosisSuggestion[]
  hang: { kind: 'waiting_review' | 'stalled'; sinceMs: number; thresholdMs: number } | null
}
```

投影侧（`CreationProgress` 类型、前端类型）新增可选字段：

```ts
progress.diagnosis: RunDiagnosis | null
progress.recovery.resumeVia: 'creation_session' | 'run_detail'   // easy / 非 easy
```

`resumeVia` 解决一个现存误导：route 会话的失败卡也渲染「恢复制作」，但 `retryCreation` 只支持 easy（`recipeOf` 对非 easy 返回 null）。诊断与按钮都按 `resumeVia` 分流，不新增执行路径。

分类规则（按优先级取主因，`facts` 可并列多条）：

| 优先级 | 条件 | 主因 | 建议 |
| --- | --- | --- | --- |
| 1 | `run.status='waiting_input'` | `waiting_review`：等待人工审阅 | `open_review`（既有审阅面板） |
| 2 | `queued/running` 且 `now-lastActivity > 阈值` | `stalled`：长时间无进展（不自动置败） | `open_run`（看日志/任务） |
| 3 | easy：`run.status='completed'` 但投影 `status='failed'` | `delivery_missing`：完成但未过交付检查 | `open_run` / `rework` |
| 4 | `run.status='cancelled'` | `cancelled` | `resume`（easy）/ `open_run`（route） |
| 5 | 某步 `output.gate.decision='reject'` 且快照 `gate.reject='stop'` | `gate_rejected`：人工未接受，成果保留 | `rework` + `replan`（**不**突出续跑，避免整步重投） |
| 6 | `recovery.configDrift` 非空（含 `to=null`） | `config_drift`：批准实例不可用或已变 | `accept_config_drift`（聚焦既有勾选）+ `settings` |
| 7 | `uncertainTasks` 非空 | `ambiguous_submission`：受理/完成状态不明，可能已计费 | `verify_then_resume`（聚焦既有核验勾选） |
| 8 | 存在 failed 任务或失败步骤 | `provider_failed` | `resume` / `open_run` |
| 9 | 其余 failed | `unknown` | `open_run` |

- `facts` 示例：「2 个请求受理状态不明确，是否已计费尚不确定」「批准使用的人声实例已不可用」「已保存 3 项成果可查看」「等待人工审阅已 35 天」「剩余 1 项未计价」。
- `detail` 只放用户可读原因，不复述哈希/内部键；技术错误沿用既有 `issue.details` 折叠区。
- 无失败/挂起时 `diagnosis=null`，不改变现有卡片流。

## 5. Q3 重新规划边界

- `started` 会话不允许原地重新规划（`planning.ts:157` 起只写「下一版建议」消息）。本设计不改这条边界。
- 诊断中的 `replan` 一律 = **新建一次创作会话**：把「原需求 + 失败要点 + 建议」写入预填（见 Q6 的同一机制），跳到 `/create` 首页输入台；用户点发送后才走规划 LLM、预检、确认。原会话的 plan/recipe/消息/运行全部不动。
- 按原方案继续 = easy 的就地续跑（同 run），不派生新 run、不重算 plan。
- 因此不存在「诊断自动改写 plan」「诊断自动新开 run」的路径。

## 6. Q4 挂起检测

- 落位：只在详情投影计算（`runProjection`），列表页不计算诊断、不新增查询。列表已有 `updatedAt` 时间可显示「等待已 N 天」，够用。
- 入口：轻松创作详情页 `CreationProgress` 诊断卡；route 会话通过 `resumeVia='run_detail'` 引导到运行详情。
- 时钟：`lastActivity = max(run.updatedAt, 各 step.updatedAt, 各 task.updatedAt)`。说明：视频/图像任务在轮询等待期间不刷新 `gen_tasks.updatedAt`（`ai-video.ts:440` 起只在尝试开始/结束时写），所以阈值必须容纳长任务，不能按分钟判死。
- 阈值（可配置，读取时解析，非法/缺失回落默认）：

| 场景 | 默认 | 环境变量 |
| --- | --- | --- |
| `queued` 停滞 | 10 分钟 | `CSTUDIO_STALL_QUEUED_MINUTES` |
| `running` 停滞 | 120 分钟 | `CSTUDIO_STALL_RUNNING_MINUTES` |
| `waiting_input` 等待审阅提示 | 24 小时 | `CSTUDIO_HANG_WAITING_HOURS` |

- 行为：`waiting_input` 无论多久都**不**置败，只在超过阈值时标记 `hang` 并加事实「等待人工审阅已 N 天」；`queued/running` 超过阈值只报 `stalled` 并建议看运行详情，不调用取消/重跑。引擎自带的进程内停滞防线（`engine.ts:412` 附近）保持唯一处置者。
- 避免全表扫描：所有输入都来自详情已加载的单个 run 及其 steps/tasks；无全局扫描、无后台定时器。

## 7. Q5 personaPrompt 接线

**结论：四个角色人设全部注入 agent 规划的 system 消息，数据库覆盖优先、代码默认兜底。**

- 落位：`buildAgentSystemMessages` 改为 `async`，在「角色注册表」之后、「可用素材」之前追加一条 system 消息：

  ```
  【角色人设｜planner】策划
  <personaPrompt('planner') 内容>
  【角色人设｜screenwriter】编剧
  ...
  输出 roleKey 必须与上方某个角色对应；人设只影响语气与关注点，不扩张能力声明（能力仍以角色注册表与模板目录为准）。
  ```

- 来源与顺序：新增 `roles.ts` 的异步 `rolePersonaBundle()`。先读一次 `role_configs` 拿覆盖文件；有覆盖则 `loadPromptTemplate(覆盖文件)`，无覆盖或读取失败则回落 `personaPrompt(key)`（代码默认文件，读失败返回空串→该角色段省略）。这样数据库里的 `personaFile` 覆盖与模型提示词不再脱节。
- 截断：单角色上限 1200 字符（超长截断并保留前 1200 字），当前四个文件合计约 2KB（planner 580B、screenwriter 487B、storyboard 461B、operator 436B），远低于上限。
- 调用点：`planning.ts:277` 与 `one-liner.ts:429` 加 `await`，两处同源同格式。
- Token 成本：每次 agent 规划输入增加约 2KB 中文 system 文本，与 `agent-route.md` 同量级；且规划已有预算闸按序列化 messages 体积估算（`planning.ts:285`），这部分增量会自动进入既有预算判断，不需要另开计费口径。
- 探针断言：在 `probe-m63` 增加两条——(a) `buildAgentSystemMessages` 输出包含四个 `【角色人设｜<key>】` 标记；(b) 输出包含 `personaPrompt('planner')` 的前 40 个字符（证明真正读到了人设文件，而不是只写标题）。

## 8. Q6 team 与 escalateTo：两案对比

### 8.1 team（现状：展示「智能编队」，无执行消费）

| 方案 | 做法 | 成本 | 风险 | 结论 |
| --- | --- | --- | --- | --- |
| A 接线为可执行 | 让每个 `team.stage` 变成真实责任人与产物交接（需要工作流段级角色归属、交接产物契约、失败归责） | 大（schema/执行器/工作流/前端） | 高：目前没有执行器承接，接了也只是「阶段署名」，属于伪执行，比不显示更误导 | 不推荐 |
| B 清零 | 提示词不再要求输出 team；`normalize` 两个分支强制 `team: []`；UI 移除「智能编队」块；schema 保留可选字段仅用于读兼容 | 小 | 低：决策卡少一行装饰信息；多角色协作仍由 route 的 template/chain 结构表达 | **推荐** |

实施顺序（避免存量决策解析失败）：先发布「停止产出 + 清空归一化」（旧数据仍可展示）→ 再移除 UI 块。`decision-schema.ts` 的 `team` 字段**不删**，否则 `.strict()` 会让存量 decision 解析失败、route 无法确认。

### 8.2 escalateTo（现状：展示「建议改用专业链」但无动作）

| 方案 | 做法 | 成本 | 风险 | 结论 |
| --- | --- | --- | --- | --- |
| A 接线为「预填需求」 | 决策卡上的建议条增加按钮「按建议重新规划」：把「原需求 + 建议模板 + 理由」写入一次性预填（sessionStorage），跳到 `/create`，由用户点发送才触发规划（因此也经过规划预算闸与确认闸） | 小 | 低：不自动发送、不自动计费；不保证最终一定路由到该模板（规划仍可给出别的方案，属产品诚实） | **推荐** |
| B 删除/清空 | 提示词不再产出、UI 移除、schema 保留可选读兼容 | 小 | 低，但丢掉「能力边界提示」（用户不知道为什么不能直接做） | 次选 |

两案都保留 schema 字段读兼容，删除只发生在产出与展示层。协调者未另行拍板时，按推荐执行：team 清零、escalateTo 预填。

## 9. Q7 四个死函数的处置

| 函数 | 引用面 | 决定 | 清理 | 等价职责接管 |
| --- | --- | --- | --- | --- |
| `snapshotCatalogEntry` / `matchesSnapshot`（`template-catalog.ts:81/87`） | 生产、探针、文档均零调用 | **删除** | 删两个导出、`TemplateMeta` 导入、相关注释 | 目录命中 + 版本核验由 `agent-run.ts:68 entryFresh` 承担；决策冻结快照由 `normalize` 内联构造 |
| `bindTargetStep`（`run-binding.ts:120`） | 仅 `probes/m70/fixtures.ts:344/367` | **删除公开导出** | 删函数与模块头注释中的对应行；`bindStepRow` 保留为私有 | 生产路径 `loadTargetPack`→`bindStepRow` 本就承担 run 级 404、步骤级 CAS 与 stepKey fail-closed；探针夹具改为构造 `StepContext` 后调用 `loadTargetPack`（真实生产入口），再回读 stepId |
| `stripResumeSubtitleEdits`（`run-create.ts:213`） | 仅 `precision-rework-sections.ts:346/348` + 两份历史文档 | **删除** | 删函数、`SUBTITLE_EDITS_KEY` 导入、注释；删探针的两条断言；在 `docs/records/精确返修-合成输入-design.md` 末尾加一行「2026-12-12 起该函数已删除，续跑已改为同 run 就地继续」 | 同 run 续跑不产生新 run，所以不存在「跨 run 盲拷指针」；「内部键不得入新建 run 快照」由 `prepareRunInput→normalizeInput` 保证，探针同一节已直接断言（`precision-rework-sections.ts:342`），保留 |

删除后的门禁：`pnpm -r typecheck` 零错、全仓搜索零引用、`probe:ci` 全绿（尤其 `m70` 与 `precision-rework`）。

## 10. Q8 start_key 部分唯一索引

### 10.1 SQL 与迁移

- schema 声明（`schema.ts`，`creation_sessions` 索引数组）：

  ```ts
  uniqueIndex('idx_creation_sessions_start_key').on(t.startKey)
    .where(sql`${t.startKey} IS NOT NULL`)
  ```

  （`sql` 从 `drizzle-orm` 引入；当前 schema 已用 `drizzle-orm/sqlite-core` 的 `uniqueIndex`。）

- 用 `pnpm --filter @acs/server db:generate` 生成后重命名为 `apps/server/drizzle/0011_start_key_unique.sql`，并同步 `meta/_journal.json` 的 tag 与 `0011_snapshot.json`。生成器若不支持 `.where()` 的部分索引，则手写 SQL 并同步 journal/snapshot（`0003` 的部分唯一索引已有先例）。落地 SQL 必须等价于：

  ```sql
  CREATE UNIQUE INDEX `idx_creation_sessions_start_key`
    ON `creation_sessions` (`start_key`) WHERE `start_key` IS NOT NULL;
  ```

- index-only 判据：迁移文件只含 `CREATE UNIQUE INDEX`，不得出现 `CREATE TABLE`/`ALTER TABLE`/数据回填；探针读取迁移文件并断言这一点。
- parity 说明：现有 `check-schema-parity.ts` 只比对表/列，不比对索引，因此本索引不会被 parity 误报；也不能依赖 parity 证明索引存在——由第 10.4 节探针直接查 `sqlite_master` 补位。若以后把 parity 扩到索引，需先把 `0003` 的历史部分索引纳入声明或白名单，属未来工作。

### 10.2 冲突映射

- 新增 `apps/server/src/services/creation-chat/start-key.ts`：
  - `assertStartKeyAvailable(sessionId, key)`：按 `start_key` 查会话；命中其他会话 → `CreationError('start_key_conflict', …, 409)`。放在各确认入口的幂等早退之后（`route-execution.ts:100`、`execution.ts` 的 `s.runId` 早退之后）。
  - `isStartKeyUniqueViolation(err)`：匹配 `UNIQUE constraint failed: creation_sessions.start_key`（libSQL 报错文本），用于并发竞态兜底。
  - `mapStartKeyConflict(err)`：命中则返回 `CreationError('start_key_conflict', '该启动请求键已被其他会话占用；请刷新后重新确认', 409)`，否则原样返回。
- 接入点：`confirmCreation` 总入口包一层映射；`route-execution.ts` 的 `asCreationError` 增加该分支（避免 `startChain` 的先捕获把它当 503）。
- 语义：
  - 同会话同键重放：入口 `runId` 早退返回同一 run（现状不变）。
  - 同会话并发同键：`status='ready'` 条件更新只有一方成功（现状 409 `conflict`）。
  - 跨会话同键：预检 409 `start_key_conflict`；竞态由唯一索引兜底并映射为同一码；两种情况都零 run 创建。
  - `retry` 不写 `start_key`（它用 `run_history` 记幂等），不受索引影响。

### 10.3 回滚

- SQL 回滚：`DROP INDEX IF EXISTS idx_creation_sessions_start_key;`，无数据变化；行为回到「仅条件更新兜并发」。
- 代码回滚：删 `start-key.ts` 与四处接入；schema 声明可保留（回滚包不再生成迁移）或一并删除。
- 迁移已应用后的回滚不自动执行，需人工在目标库执行 DROP；迁移本身不承担 down 脚本（与仓库既有迁移一致）。

### 10.4 探针兼容与新增断言

- `probe-m65-chain-start` 使用固定 `startKey`，但每轮 `isolatedEnv` 是全新库、同一轮六个 key 互异，索引不会误伤；无需改动。
- 新增断言（放 `probe-m30` 确认节或新 `probe-creation-start-key.ts`，复用既有 ready 会话夹具）：
  1. 用会话 A 的确认键去确认会话 B → 409 `start_key_conflict`，B 仍 `ready`，`pipeline_runs` 计数不变；
  2. 同会话同键重放 → 同一 `runId` 且 run 计数不变；
  3. `sqlite_master` 中 `idx_creation_sessions_start_key` 的 SQL 同时包含 `UNIQUE` 与 `WHERE`；
  4. `0011` 迁移文件不含 `CREATE TABLE`/`ALTER TABLE`。
- 真实库上线前核对（只读副本上执行）：`SELECT start_key, COUNT(*) c FROM creation_sessions WHERE start_key IS NOT NULL GROUP BY start_key HAVING c > 1;` 必须为空。协调者给出的现状是 0 重复；本轮未现场复核（见第 14 节）。

## 11. Q9 预算未配置可见性

### 11.1 服务端只读信号

- `budget.ts` 新增：

  ```ts
  export interface BudgetGuard {
    configured: boolean
    scopes: Array<'project_monthly' | 'project_total' | 'global_monthly' | 'global_total'>
  }
  export async function budgetGuard(projectId: number): Promise<BudgetGuard>
  ```

  只读 `loadBudget()` 配置，判断该项目实际可命中的上限（项目月度/总计、全局月度/总计）；不查用量、不写配置、不改变 `checkBudget`。

- `creationDetail` 返回值新增 `budgetGuard: BudgetGuard`（对该会话项目计算）。列表不做，避免无谓读取。

### 11.2 前端可见

- `AgentDecisionCard.vue` footer 在 `budgetGuard.configured === false` 时显示：

  > 未配置预算上限：本次执行不受预算熔断保护。可在「统计 → 预算」设置。

  附链接 `/stats?tab=budget`（统计页已支持 `?tab=`）。不弹窗、不阻断、不要求勾选；确认请求体与现状逐字一致。
- 统计页现有空态与编辑入口保持不动；全局只配了 `total` 时 `hasAnyBudget` 已为真，不会误显示空态。

### 11.3 route 确认的 estimatedCost

- `route-execution.ts:109` 保持 `checkBudget({ projectId })`（`estimatedCost` 缺省 0），不加假估算：route 模板没有 easy 计划那样的逐项数量模型，链首段与段间同样如此（`workflow.ts:352/533`）。当前语义是「已用额度触顶即拦」，要变成「本次预计将超限」需要通用逐项成本模型，列入未来依赖。
- 只加一条代码注释说明该取舍（不引用外部编号），并在确认卡用 11.2 的未配置提示补偿可见性。
- easy 预检 `preflight.ts:211` 不变。

## 12. Q10 行为级验收清单

以下均可在隔离库/探针或浏览器中观察，不依赖真实付费供应商。

1. 失败 easy 会话（存在 `attempts>0、无 taskId、无 resultAssetId` 的任务）：详情 `progress.diagnosis.cause.code='ambiguous_submission'`，建议含 `verify_then_resume`，且 `recovery.requiredTaskIds` 原样可勾选。
2. 同一会话连续 GET 两次：诊断除 `at` 外深度相等；`creation_messages`/`gen_tasks`/`usage_records`/`settings` 行数不变（零写入）。
3. `waiting_input` 且 `run.updatedAt` 为 35 天前：`state='waiting'`、`hang.sinceMs` 约 35 天、事实含等待天数；run/session 状态不变。
4. `running` 且所有 `updatedAt` 为 3 小时前：`state='stalled'`，建议 `open_run`；状态不被改写。
5. 健康 `running`（刚刚更新）：`diagnosis=null`。
6. easy 失败且无 road 阻塞：建议 `resume` 且 `resumeVia='creation_session'`；route 失败：`resumeVia='run_detail'`，失败卡不再显示会 409 的「会话恢复」按钮。
7. 人工 reject 且模板 `gate.reject='stop'`：主因 `gate_rejected`，建议不含「恢复制作」主按钮，含 `rework`/`replan`。
8. `personaPrompt`：`buildAgentSystemMessages` 输出含四个角色标记与 planner 人设子串；规划消息数组（`planning.ts:277`）实际包含该条；一句话任务调用点同样包含。
9. team：模型回复带 team 时归一化为 `[]`；提示词不再要求 team；带 team 的存量 decision 仍能解析并确认（`routeDecisionOf` 非空、确认成功）。
10. escalateTo：点击「按建议重新规划」只写入预填并跳 `/create`，不发送消息、不调用 LLM（usage 不新增）、不建 run；用户手动发送后才进入规划与预算闸。
11. `start_key`：跨会话同键 409 `start_key_conflict` 且零新 run；同会话重放同 run；索引存在且为 `UNIQUE … WHERE`；迁移文件仅含索引语句。
12. 预算：无任何预算配置时 `budgetGuard.configured=false`，决策卡出现未配置提示，确认仍成功且 `settings` 不被写；配置任一月度/总额后提示消失；route 确认的 `checkBudget` 调用参数仍无 `estimatedCost`。
13. 死函数：全仓 `matchesSnapshot|snapshotCatalogEntry|bindTargetStep|stripResumeSubtitleEdits` 零引用（除新设计文档的历史说明），`pnpm -r typecheck` 零错。
14. 回归：`probe:ci` 全绿；重点 `m30`（确认并发/幂等）、`m63`（角色）、`m65`（链启动/对账）、`m70`（连续性）、`precision-rework`（合成输入与指针）、`probe-easy-bgm`（easy 预检/确认）。
15. easy 语义不变：同一 plan 的 `planHash`、`decisionHash`（未改 team 的存量）与确认后 run input 与改造前逐字节一致（用改造前夹具对比）。

## 13. 文件级变更清单（实施轮落点）

| 文件 | 改什么 | 为什么 |
| --- | --- | --- |
| `apps/server/src/services/creation-chat/diagnosis.ts`（新） | `diagnoseRun`、类型、阈值读取与 `CSTUDIO_DIAGNOSIS` 开关 | 诊断契约与纯函数真源 |
| `apps/server/src/services/creation-chat/store.ts` | `runProjection` 挂 `progress.diagnosis`；`creationDetail` 返回 `budgetGuard` | 读派生接入点，一次加载复用 |
| `apps/server/src/services/creation-chat/projection.ts` | 类型加 `diagnosis`、`recovery.resumeVia`；easy/route 分别填 `creation_session`/`run_detail` | 投影契约扩展；修正 route 恢复入口误导 |
| `apps/server/src/services/budget.ts` | 新增 `BudgetGuard` 与 `budgetGuard(projectId)`（只读） | 未配置可见性，不写配置 |
| `apps/server/src/services/creation-chat/agent/roles.ts` | 新增 `rolePersonaBundle()`（DB 覆盖优先、`personaPrompt` 兜底、单角色截断） | 人设真正进模型，覆盖配置生效 |
| `apps/server/src/services/creation-chat/agent-run.ts` | `buildAgentSystemMessages` 改 async，插入人设 system 段 | 统一注入咽喉 |
| `apps/server/src/services/creation-chat/planning.ts` | `await buildAgentSystemMessages` | 调用点适配；规划预算闸自动计入人设文本 |
| `apps/server/src/services/one-liner.ts` | 同上 | 同一契约第二调用点 |
| `apps/server/src/services/creation-chat/agent/normalize.ts` | 两分支停止产出 `team`（固定 `[]`） | team 清零 |
| `apps/server/src/services/creation-chat/agent/decision-schema.ts` | 保留 `team` 可选字段，注释标明仅读兼容 | `.strict()` 存量解析安全 |
| `workspace/prompts/agent-route.md` | 删除 team 示例与说明；补充 escalateTo 的「建议升级」定位 | 停止诱导产出 team |
| `apps/server/src/services/creation-chat/agent/template-catalog.ts` | 删除两个快照函数与多余导入 | 死代码 |
| `apps/server/src/services/continuity/run-binding.ts` | 删除 `bindTargetStep` 公开导出及注释行 | 死代码；`loadTargetPack` 接管 |
| `apps/server/scripts/probes/m70/fixtures.ts` | 改用 `loadTargetPack(ctx)` 绑定步骤 | 走真实生产入口 |
| `apps/server/src/services/run-create.ts` | 删除 `stripResumeSubtitleEdits` 与 `SUBTITLE_EDITS_KEY` 导入 | 死代码；同 run 续跑无派生拷贝 |
| `apps/server/scripts/precision-rework-sections.ts` | 删除仅针对该函数的两条断言（`342` 的 prepareRunInput 断言保留） | 探针同步 |
| `docs/records/精确返修-合成输入-design.md` | 末尾加一行删除说明 | 文档交接；历史正文不改 |
| `apps/server/src/db/schema.ts` | `creation_sessions` 增加部分唯一索引（需 `sql` 导入） | start_key 唯一 |
| `apps/server/drizzle/0011_start_key_unique.sql` + `meta/0011_snapshot.json` + `meta/_journal.json` | 生成/命名 index-only 迁移 | 收敛启动幂等键 |
| `apps/server/src/services/creation-chat/start-key.ts`（新） | 预检、唯一冲突识别与 409 映射 | 所有确认入口共用一份口径 |
| `apps/server/src/services/creation-chat/execution.ts` | `confirmEasy` 及 `confirmCreation` 接入 startKey 预检/映射 | easy 确认幂等 |
| `apps/server/src/services/creation-chat/route-execution.ts` | 三个认领点前预检；`asCreationError` 增冲突分支 | route 三形态确认幂等 |
| `apps/web/src/lib/types/creation-chat.ts` | 加 `RunDiagnosis`/`BudgetGuard`/`diagnosis`/`resumeVia`/`budgetGuard` | 前后端契约 |
| `apps/web/src/views/easy-create/CreationProgress.vue` | 诊断卡（原因/事实/建议）；按 `resumeVia` 显示恢复入口；route 不再显示会 409 的会话恢复 | 诊断可读、建议可执行 |
| `apps/web/src/views/easy-create/AgentDecisionCard.vue` | 移除编队块；escalateTo 加「按建议重新规划」；footer 加未配置预算提示 | team 清零、escalate 接线、预算可见 |
| `apps/web/src/views/easy-create/idea-prefill.ts`（新） | `setIdeaPrefill`/`takeIdeaPrefill`（sessionStorage 一次性） | 预填不自动发送 |
| `apps/web/src/views/easy-create/index.vue` | 挂载时取预填并扩高输入台 | 接受诊断/escalate 的预填 |
| `apps/server/scripts/probe-creation-diagnosis.ts`（新） | 诊断读路径、零写入、五类状态与 `resumeVia` | 门禁 |
| `apps/server/scripts/probe-m63.ts` | 增加人设注入两条断言 | 防「保留但不接线」 |
| `apps/server/scripts/probe-m30.ts` 或新 `probe-creation-start-key.ts` | 跨会话同键 409、同会话重放、索引与迁移形态 | 门禁 |

## 14. 未来依赖（不进本轮变更）

- route 交付契约：返修、逐镜选择、逐镜续跑、统一交付检查；本轮只在诊断文案上把 route 指向运行详情，不补能力。
- 通用逐项成本模型：用于 route/chain 的 `estimatedCost`，让确认闸从「已超限才拦」升级为「预计将超限就拦」；在此之前不伪造估算。
- 索引 parity：把 schema 索引（含 `0003` 历史部分索引）纳入 `check-schema-parity` 或单独索引门禁，再决定是否统一。
- 诊断若引入 LLM 归因：必须复用 `checkBudget`（带 `estimatedCost` 与价表），预算未配置时如实放行；本轮明确不做。

## 15. 未验证项与风险

1. 真实库 `start_key` 重复数：协调者口径为 0 重复；本轮受红线限制未现场复核。迁移在有重复时会以 UNIQUE 约束失败并阻止启动（响亮失败、无数据损坏），上线前须在只读副本跑第 10.4 节查询。
2. `drizzle-kit 0.31.10` 是否直接生成带 `WHERE` 的部分唯一索引：未在实施前实测；若生成器忽略 `.where()`，按第 10.1 节手写并同步 journal/snapshot。
3. persona 文本的精确 token 数未测量；按文件字节（约 2KB）估算，且规划预算闸会自动计入 messages 体积。若实际人设文件增长，单角色 1200 字符上限生效。
4. 诊断样例均依据代码结构与协调者提供的现场事实（run 142 等待 35 天、run 143 失败且可能已计费、synth 零真实使用）设计；本轮未连真实库、未跑服务，因此未在真实会话上渲染验证。
5. `escalateTo` 预填依赖 sessionStorage 一次性键；隐私模式下若不可用，退化为跳首页不预填（不阻断、不报错），需在实现时兜底。
6. 前端浏览器验收未执行；`resumeVia` 对 route 失败卡按钮的替换需在隔离浏览器确认无布局回归。
7. 删除 `bindTargetStep` 后 `m70` 夹具改用 `loadTargetPack`，夹具语义从「补 stepId」变为「走执行期装载」，若夹具构造的 `StepContext` 与执行期不完全一致，需在探针内对齐字段；这是实现期主要返工点。
8. 存量带 team 的 decision 在 UI 移除编队块后不再显示编队；这是「清零」的预期效果，不是数据丢失（字段仍在库中）。

## 16. 回滚策略

- 诊断/前端：`CSTUDIO_DIAGNOSIS=0` 立即隐藏；前端回退版本不影响后端。
- persona：回退 `buildAgentSystemMessages` 与调用点；人设文件不删。
- team/escalateTo：prompt 与 UI 回退；schema 从未删除字段，存量决策始终可读。
- 死函数：回滚即恢复提交；探针断言同步恢复。
- start_key：`DROP INDEX IF EXISTS idx_creation_sessions_start_key`；确认入口的条件更新仍能单独保证同会话幂等（跨会话同键的保护随之消失）。
- 预算可见性：回退 `budgetGuard` 与提示文案；不涉及数据。
