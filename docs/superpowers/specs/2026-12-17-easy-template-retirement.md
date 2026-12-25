# 轻松创作 easy-* 模板与确认链退场设计定稿

日期：2026-12-17。适用范围：`apps/server`。文中行号均以 2026-12-17 当前工作树实测为准（会漂移，实现前先按符号名复核）。
统计口径：`grep -rln "easy" apps/server/src --include=*.ts` 实测 **37 个文件**、`grep -rni "easy"` 命中 **116 行**（任务书所称 146 处为不同口径）。按字面 `easy` 扫描会漏掉只读 `visibility: conversation`/`conversationOnly` 而不提 `easy` 的判定面，补扫后服务端引用面为 **38 个文件**（第 38 个 `pipeline/builtin-assets.ts` 见第二节口径局限与第三节第 38 行）。

## 一、六项设计结论速览

| 设计点 | 结论 |
|---|---|
| 1. 逐锚点定性 | 38 文件（37 字面 `easy` + 1 标记旁路）：**删除 3、改道 25、仅保留读侧 10**（见第三节逐文件表） |
| 2. 历史兼容 | `run#143`/`run#144` 只保**读侧**（详情/投影/诊断/合成配置 GET）；所有 easy 写侧入口（确认/生成新 run/续跑/自愈转投/闸门审批）统一显式拒绝（409/410 文案），不承诺续跑；`chain_kind='easy'`、recipe 快照、`templateSnapshot` 一律不迁移不删除 |
| 3. `isCreationTemplate` 替代 | 新增代码单点 `retired-easy-templates.ts` 存退场三键名单作为历史识别的永久真源；`visibility: conversation` 的 YAML 治理线原样保留给未来内部模板；`isCreationTemplate` 先查退场名单（不读盘）、未命中再走 `templateFlags(key).conversationOnly` |
| 4. plan 形出路 | **改为直接进入自主循环**（不走降级拒绝）：agent 会话规划轮在工具循环未调用工具而吐出合法 `kind:'plan'` 时，转交 `executeAgentLoopAssembly` 走同一装配点执行，交付经 `persistAgentDelivery` 落账；legacy 会话（`agentMode != 1`）遇 plan 形给一句中文拒绝（已切换直接执行模式，请新开会话） |
| 5. 分批顺序 | 4 批：①治理真源落位（零行为变化）→ ②写侧切断与 plan 改道 → ③读侧硬化与历史只读收口 → ④删 YAML 本体与提示词/校验/前端收尾。每批可单独回滚 |
| 6. YAML 与校验关系 | `validate:templates` 闸二按代码引用闭包核对磁盘模板（`loadTemplate` 字面量、`templateKeys`、模板常量、`.templateKey ===` 比较、`review_variant` 指针）。只有当前序批次把 `loadTemplate('easy-*')` 等引用全部清干净，删 YAML 后门禁才为绿——所以 YAML 必须最后删 |

## 二、退场对象与边界

- 模板本体：`workspace/templates/easy-video.yaml`（含 `review_variant: easy-video-review`）、`easy-dialogue.yaml`、`easy-video-review.yaml`（每份顶层 `visibility: conversation`）。
- 配套提示词：`workspace/prompts/agent-route.md` 第 5、9 行仍把 easy 方案称为“主路径”；`creation-plan.md` 仅服务 easy 方案契约。
- 服务端引用面：38 文件（第三节；37 个含字面 `easy` + 1 个只读 `conversationOnly` 标记的 `pipeline/builtin-assets.ts`）。
- 扫描口径局限：按字面 `easy` 扫描会漏掉只读 `visibility: conversation`/`conversationOnly` 而不提 `easy` 的判定面（`pipeline/builtin-assets.ts` 的 `templateOrigin` 即第 38 个文件）。补充扫描命令与命中面（2026-12-17 实测）：`grep -rn "conversationOnly" apps/server/src --include=*.ts` 命中 **10 行 / 7 个文件**：`pipeline/loader.ts:341,358,363`（字段定义与 YAML 标记派生）、`pipeline/types.ts:117`（字段注释）、`routes/templates.ts:32,45`（标记与注释）、`services/creation-chat/agent/normalize.ts:28`（目录约束注释）、`services/creation-chat/project-meta.ts:39`（默认模板约束注释）、`services/creation-chat/retired-easy-templates.ts:14`（单点判定实现）、`services/template-recommend.ts:29`（推荐过滤注释）；`pipeline/builtin-assets.ts` 改走 `isCreationTemplate` 后不再出现 `conversationOnly` 标识符（改前直接读 `templateFlags(key).conversationOnly` 位于 `:92`）。
- 范围外（本设计不改、但需另批跟进）：`apps/web/src` 27 个含 easy 引用的文件、`apps/server/scripts` 48 个探针/脚本文件（`git grep -l easy -- apps/server/scripts` 实测 48，含 `format-baseline.json`；工作树 `*.ts` 区分大小写 47 / 忽略大小写 49，差额来自并发改动与大小写口径；探针判据变化在第五节逐批列出）。

## 三、38 文件逐锚点定性表（37 字面 `easy` + 1 标记旁路）

定性口径：**删除** = 整段能力/注册项/入口移除；**改道** = 入口或结构保留但转向新路径，或仅注释/文案/契约收窄；**仅保留读侧** = 历史 easy run 的解释与只读能力必须继续可用，代码不得删。

| # | 文件 | 锚点（当前行号） | 定性 | 处理与理由 | 批次 |
|---|---|---|---|---|---|
| 1 | `db/schema.ts` | `:58` chainKind 注释 | 仅保留读侧 | 列与 `'easy'` 历史值永久保留；只改注释说明 easy 为历史链身份（当前确认入口仍可产生，写侧切断属批次②）。注：`pipeline/loader.ts:544-555` 的 `templateForRun` 优先解析 `templateSnapshot`，要求 `tpl.key === run.templateKey && Array.isArray(tpl.steps)`，否则 `log.warn` 回退 `loadTemplate(run.templateKey)`（会抛）；删 YAML 后若历史 easy 行快照损坏将 ENOENT，属批次③判据 | ① |
| 2 | `pipeline/chain.ts` | `:3-12` `ActionChain='easy'\|'pro'`、`actionChainOf`、`isEasyChainRun` | 仅保留读侧 | 历史 run 仍靠它判定链身份；读侧/迁移/拒绝分支全部依赖。easy 为历史链身份，写侧切断属批次② | ③ |
| 3 | `pipeline/types.ts` | `:114` TemplateFlags 注释（轻松创作批准链专用） | 改道 | `reviewVariant` 字段保留（通用模板审阅变体）；仅改述注释 | ① |
| 4 | `routes/compose.ts` | `:30-31` 返回 `{config, easyChain}` | 仅保留读侧 | 历史 easy run 工作台仍要拿到 `easyChain:true` 显示只读锁定；GET 不读 YAML | ③ |
| 5 | `routes/runs.ts` | `:6,318,321,327,441,494`（327 easy 续跑委派分支） | 仅保留读侧 | 该文件在第三拨未提交改动中。历史 easy run 续跑改为显式只读拒绝；优先在 `retryCreation` 内拒绝以避免改本文件，必须改时等第三拨合入后 | ③ |
| 6 | `routes/templates.ts` | `:32` 全量返回含 easy-*，按 `isCreationTemplate` 打 `conversationOnly` | 改道 | 列表不再暴露已退场 easy-*；按 key 反查/编辑对退场键返回 404/410 文案 | ② |
| 7 | `services/batch.ts` | `:65` 注释（批量跳过 easy 模板） | 改道 | 只改注释；批量入口对 easy-* 键按“模板不存在/已下线”由建 run 契约拒绝 | ① |
| 8 | `services/chain-preflight.ts` | `:29,54,102,137,262` `easyRecipeIssues`、`chainKind='easy'` | 仅保留读侧 | **未跟踪第三拨文件**。`preflightExistingRun` 对历史 easy run 仍给读侧校验；`preflightChain` 写侧在批次②后不再有 easy 输入。实现前等第三拨落盘再决定是否补注释 | ③ |
| 9 | `services/compose-config.ts` | `:20,136,141-144,181-185,319,419,535,577` easy 锁与文案 | 仅保留读侧 | 历史 easy run 合成配置写端点继续以 `easy_chain_locked` 409 锁定；文案可改去“批准链”字眼但不得放开写 | ③ |
| 10 | `services/continuity/route-bridge.ts` | `:46,55,81` `mode==='easy'` 判不支持承接 | 仅保留读侧 | 历史会话 decision 仍是 easy 形态，必须继续稳定返回 400 unsupported，不放开 | ③ |
| 11 | `services/creation-chat/actions/index.ts` | `:15-20` 五个 `registerChainAction('*','easy',…)` + `registerRunSettingsResolver('easy', frozenSettings)` | 删除 | easy 链执行本体退场；同步在批次③把 easy run 的 resume/rerun 改为只读拒绝，避免执行期找不到 action | ② |
| 12 | `services/creation-chat/agent-run.ts` | `:3,35,45,118,125` prompt 与注释含 easy 主路径 | 改道 | 改 prompt 文案（去《方案契约》/easy 主路径说明）；`persistRouteDecision`/`preflightDecision` 保留服务 route 三形 | ② |
| 13 | `agent/decision-schema.ts` | `:3,13,90,102` `agentModeSchema` 含 `'easy'`、easy 旁注决策 | 改道 | 新决策枚举收窄为 `template\|chain\|synth`；另留读侧宽容 schema 解析库内历史 `mode:'easy'` 行（不写不产生） | ② |
| 14 | `agent/normalize.ts` | `:104-130` plan 形派生 easy 决策 | 改道 | 删除 plan→easy 派生分支（plan 出路见第四节）；route 分支“不得承载 easy”校验保留并改基于新枚举 | ② |
| 15 | `agent/roles.ts` | `:39,47,55` 角色 modes 含 `'easy'` | 改道 | 角色能力表去掉 `'easy'`；留 `resolveRole/getRole` 兼容历史 roleKey | ② |
| 16 | `agent/template-catalog.ts` | `:3-7` 注释（easy-* 不进目录）；`:37` `conversationOnly` 跳过 | 改道 | 切到 `isCreationTemplate` 新实现（先退场名单后 YAML 标记）；退场后文件列表本就不含三键 | ① |
| 17 | `services/creation-chat/candidates.ts` | `:41` 注释（旧 easy-video run 无 recipe 快照兜底） | 改道 | 兜底逻辑保留为历史读侧兼容；仅改述注释 | ① |
| 18 | `services/creation-chat/chain-advance.ts` | `:4` 注释（不触碰 easy 批准链） | 改道 | 仅改述注释 | ① |
| 19 | `services/creation-chat/chain-backfill.ts` | `:28-35` `frozenTemplateMatches`、`:65` `set({chainKind:'easy'})` 启动回填 | 仅保留读侧 | **复算更正：不读盘、无需改道**。全文只 `import { recipeSchema } from './recipe'`，判定走 `frozenTemplateMatches` 比较 `hashJson(run.templateSnapshot)` 与 `recipe.templateHash`；`:65` 仅写 `chainKind:'easy'`，不 import/调用 `isCreationTemplate`/`templateFlags`/`loadTemplate`，删 YAML 后启动回填仍正常 | ①（复算后不改该文件） |
| 20 | `services/creation-chat/contract.ts` | `:81,280` 注释（`review_variant` 用 easy-video-review 变体） | 改道 | 注释去 easy 键名；`creationPlanSchema`/`confirmationSchema` 保留为历史 `approvedPlan`/`recipe` 读侧解析（写侧入口已在②拒绝） | ③ |
| 21 | `services/creation-chat/diagnosis.ts` | `:108,113,148-149,198-199` `easy=isEasyChainRun` 与恢复建议 | 改道 | 读侧保留 easy 识别（delivery_missing 等诊断仍成立）；`resumeSuggestion` 对 easy 历史 run 改为“查看制作详情（该链路已下线）”，不再给 `focus_recovery` 可点恢复 | ③ |
| 22 | `services/creation-chat/execution.ts` | `:41-55` `confirmEasy`、`:141-169` easy 模板键与 `createRunRow chainKind:'easy'`、`:298-458` `retryCreation` | 删除 | 整段 easy 确认链与 easy 续跑主体删除；`confirmCreation` 对非 route 决策返回 410 `easy_retired` 文案；`retryCreation` 改为直接抛“轻松创作批准链已下线，仅可查看历史产物”；`cancelCreation` 若仍需要则迁到会话服务。**该文件在第三拨未提交改动中**（新增 modelExecutability 校验） | ② |
| 23 | `services/creation-chat/gate.ts` | `:11` 注释（配合 easy-video-review） | 改道 | 审阅闸端点保留（route 模板自带 gate 与历史 run 通用闸投影都要用）；仅改述注释 | ① |
| 24 | `services/creation-chat/graduate.ts` | `:12` 注释（easy-* 纯执行器本质不动） | 改道 | 毕业动作改为对历史 easy 会话返回只读提示（或移除入口），注释改述 | ② |
| 25 | `services/creation-chat/planning.ts` | `:505,513,571-581,687,703` plan 分支、easyDecision 旁注、preflightPlan 调用、`runPrompt('creation-plan.md')` | 改道 | agent 模式仅保留 route/clarify 落库与工具直执行；`kind:'plan'` 走第四节自主循环改道；legacy 会话 plan 直接中文拒绝；去掉 `easyDecision` 旁注与 `preflightPlan` 依赖；`creation-plan.md` 不再加载 | ② |
| 26 | `services/creation-chat/preflight.ts` | `:211` `loadTemplate('easy-dialogue'\|'easy-video')`、`preflightPlan` 主体 | 删除 | 仅服务 easy 方案契约（引用方 planning/execution/agent-run）；整文件下线。`templateHash` 不再需要（easy recipe 不再新写） | ② |
| 27 | `services/creation-chat/project-meta.ts` | `:28,172` 注释（执行模板恒为 easy-video） | 改道 | 只改注释；执行模板建议改由 route 决策目标反推导（route 已写 `tplKey`），不编造 easy 键 | ② |
| 28 | `services/creation-chat/projection.ts` | `:8,53,64,71-72,236-292` `isEasyChainRun` 分派到 `projectCreation` / `projectGenericRun` | 仅保留读侧 | 历史 easy run 继续走精细投影（只读 `run.input.recipe` 与 `session.approvedPlan`，不调 `loadTemplate`）；新 route run 继续走通用投影。两套都留 | ③ |
| 29 | `services/creation-chat/recipe.ts` | `:63-65 isCreationTemplate`、`:121-125 recipeOf`、`:130-176 describeRunConfigDrift`、`:206-230 assertRecipeSources`（`:211 loadTemplate(run.templateKey)`）、`:232-257 frozenSettings` | 仅保留读侧 | `recipeSchema/recipeOf/describeRunConfigDrift/remainingUnpriced/succeededTaskOf` 全部保留（投影、诊断、candidates 消费）。**`assertRecipeSources:211` 改为只比对 `run.templateSnapshot`（或 `templateForRun(run)`）不再读磁盘**；`isCreationTemplate` 改为查新退场名单模块；`frozenSettings` 随 easy action 注册退场但函数可留读侧/删除 | ①③ |
| 30 | `services/creation-chat/route-execution.ts` | `:3,44,48,176` `mode !== 'easy'` 判定、`confirmRoute` | 改道 | `confirmRoute` 保留；`routeDecisionOf` 对历史 easy 决策返回 null（不再误入 easy 确认）；`confirmCreation` 对历史 easy 会话返回 410 | ② |
| 31 | `services/creation-chat/side-cards.ts` | `:5,21,23,25,61` easy `planCard` 分支与 `decisionMode!=='easy'` | 改道 | 删除 planCard 分派；历史会话只读摘要；`decisionMode` 恒取 route 三形 | ② |
| 32 | `services/creation-chat/store.ts` | `:75-91` `decisionMode`/`hasExecutable` 含 easy 判定、`:174,262` 列表 `hasExecutable` | 改道 | `hasExecutable`/`confirmable` 去掉 `!!session.plan` 的 easy 语义（历史 plan 行不再可确认）；`decision` 读取继续宽容解析历史行但不作为可执行态 | ② |
| 33 | `services/rework/compose-input-preview.ts` | `:17,19,142,144` `easy_chain_locked` | 仅保留读侧 | 历史 easy run 的合成返修继续被 409 锁定，不放开 | ③ |
| 34 | `services/run-autoheal.ts` | `:247-284` `AutoHealEasyHandoff`/`defaultRetryEasy`、`:449-477` easy 转接、`:580,582,588` 调用、`:654` `revertEasyHandoff` | 改道 | 删除 easy 转接分支与入口调用；历史 easy failed run 命中时写 stop/skip 留痕（reason `easy_retired`），不自动重投、不抛错 | ③ |
| 35 | `services/run-create.ts` | `:81-82,124,125,206` `chainKind` 含 easy、`isCreationTemplate` 推导、声线闸 `chainKind!=='easy'` | 改道 | `chainKind` 只接受 `route`/缺省；去掉 `isCreationTemplate(templateKey) ? 'easy'`；easy 模板键启动直接按模板不存在/已下线拒绝。**该文件在第三拨未提交改动中**（新增 chain-preflight 调用） | ②（等第三拨合入） |
| 36 | `services/template-recommend.ts` | `:5,28` 可推荐模板剔除 `isCreationTemplate` | 改道 | 目录删除后天然不含 easy-*；容错过滤切到退场名单（不读已删 YAML） | ① |
| 37 | `services/workflow.ts` | `:589` 注释（DB 列原值透传 easy/route/NULL） | 改道 | 仅改述注释：easy 为历史链身份，此处仅原值透传（当前确认入口仍可产生 easy，写侧切断属批次②） | ① |
| 38 | `pipeline/builtin-assets.ts` | `:85-95` `templateOrigin`（改前直接读 `templateFlags(key).conversationOnly`） | 改道 | 对话分支改走单点 `isCreationTemplate`（先历史名单后 YAML 标记），否则删 YAML 后三键 `origin` 从 `conversation` 漂成 `custom`、`GET /templates?origin=conversation` 变 0 条；`builtin`/`custom` 分支不动。全文不含字面 `easy`，属按 `easy` 扫描的口径盲区 | ①（补位） |

## 四、六项设计点的展开

### 4.1 历史兼容（对应设计点 2）

真库 `run#143`（`easy-video` / failed）与 `run#144`（`easy-video` / completed）不可删，`chain_kind='easy'`、`input.recipe`、`template_snapshot` 长期存在。删 YAML 后必须满足：

| 读侧入口 | 依赖 | 结论 |
|---|---|---|
| 运行详情 `/runs/:id` | `templateForRun(run)`（`pipeline/loader.ts:544-555`）优先 `templateSnapshot`，要求 `tpl.key === run.templateKey && Array.isArray(tpl.steps)`，否则 `log.warn` 回退磁盘 `loadTemplate` | 真库副本已核验 run#143/#144 快照非空，零影响；快照损坏时回退读盘会在删 YAML 后 ENOENT，属批次③判据 |
| 会话详情 `/creation/sessions/:id` | `projection.ts` 先 `isEasyChainRun`→`projectCreation`，只读 `run.input.recipe` 与 `session.approvedPlan` | 不读 YAML，零影响（`recipeSchema.parse` 不依赖模板文件） |
| 诊断 `diagnoseRun` | 只读 `isEasyChainRun` 与 `progress` | 保留 easy 辨别；恢复建议改“仅查看”文案，不再给可点恢复 |
| 合成配置 GET `/runs/:id/compose` | `getComposeConfig` 读 run/recipe | 零影响；写端点继续 `easy_chain_locked` 409 |
| 运行列表/模板名 | `templateSnapshot` 或 DB 行 | 零影响 |
| 崩溃恢复启动链路 | `chain-backfill.ts` 仅比对 `run.templateSnapshot` 与 `session.approvedPlan`（`frozenTemplateMatches`/`hashJson`），不 import/调用 `isCreationTemplate`/`templateFlags`/`loadTemplate`，不读盘 | **零影响、无需改道**（前稿误判为读盘，已复算更正） |
| 任何 easy 写侧（确认、续跑、重跑、自愈转投） | `confirmEasy`、`retryCreation`、`run-autoheal` easy 转接、`recipe.assertRecipeSources`（`:211 loadTemplate`） | 一律显式拒绝/停投：`confirmCreation` 410 `easy_retired`；`retryCreation` 410 文案；自愈写 `skip/easy_retired`；`assertRecipeSources` 只比对 `templateSnapshot`，彻底切断对已删 YAML 的读盘 |

不迁移、不删库、不改历史行；`run#143` 的失败事实与留痕原样保留。

### 4.2 `isCreationTemplate` 的替代与“只改一处”（对应设计点 3）

- 新增单点模块 `apps/server/src/services/creation-chat/retired-easy-templates.ts`：
  - `export const RETIRED_EASY_TEMPLATE_KEYS = ['easy-video','easy-dialogue','easy-video-review'] as const`（只减不增；标注“历史轻松创作模板名单：只减不增；判定不依赖模板文件是否仍在磁盘”）；
  - `export function isRetiredEasyTemplate(key: string): boolean`；
  - `isCreationTemplate(key)` 迁到这里并改为：`isRetiredEasyTemplate(key) || templateFlags(key).conversationOnly`（短路顺序必须名单在前，避免对已删 YAML 读盘抛错）。
- `pipeline/builtin-assets.ts` 的 `templateOrigin` 对话分支也调用 `isCreationTemplate`（不再直接读 `templateFlags(key).conversationOnly`），保证删 YAML 后三键仍归 `conversation`；`builtin`/`custom` 仍按 YAML 顶层 `builtin` 标记二分。
- `visibility: conversation` 的 YAML 治理线原样保留在 `loader.templateFlags`：未来若再建“对话内部模板”，仍然只在模板 YAML 顶层写 `visibility: conversation` 一处即可被目录/选择器/默认模板/路由白名单全部过滤，保住“新增/下架内部模板只改一处”的原意。
- “下架 easy 三键”的永久识别因文件已不存在，只能改上面的名单一处；`recipe.ts` 原导出改名/转发以保持调用方零改动。
- 真正仍读盘的写侧锚点只有 `recipe.ts:211`（`assertRecipeSources`）、`preflight.ts:211`、`execution.ts:144-145`，均属批次②③处理；未跟踪的 `services/chain-preflight.ts:236-249` 在快照缺失时的 `loadTemplate` 回退包在 try/catch 内，缺文件返回 `[]`、静默退化不崩。

### 4.3 plan 形（`AgentReply.kind==='plan'`）的出路（对应设计点 4）

**推荐：改为直接进入自主循环（不做降级拒绝）。**

- 触发面现状：agent 模式规划轮**已经**先走工具直执行循环（`planning.ts:344-460`，含全部工具 schema 与 `DIRECT_EXECUTION_SYSTEM_MESSAGE`）；只有在模型**未调用任何工具**且输出合法 `kind:'plan'` 时才通过 `onNoToolText` 回落成 compat 方案。另有两处显式引导：`buildVideoReversePlanNudge`（`:341`）要求反推参考视频输出 `plan` 形；`buildMontageRouteNudge` 禁止走 easy 方案。
- 改道单点：`planning.ts` agent 分支拿到 `compat.reply.kind==='plan'` 后：
  1. 不再进入 clamp / `preflightPlan` / `planHash` / `easyDecision` 落库（该段整体删除）；
  2. 由 plan 文本生成 goal（`reply.message` + 脚本/台词/分镜摘要），调用 `executeAgentLoopAssembly({ projectId, goal, maxSteps: AGENT_LOOP_DEFAULT_MAX_STEPS, inputExtra: { session_id: id } })`——与新建/自愈共用同一装配点、同一预算与工具通道；
  3. 交付成功走既有的 `persistAgentDelivery`（会话仍处 planning，形状与规划轮直交付一致）；非 delivered 走既有 `persistAgentLoopFailure` 回落 draft 并透出错误，不再生成“方案卡”。
  4. 同时把 `buildVideoReversePlanNudge` 的措辞改成“直接调用工具制作，不再输出 plan”；上面的改道作为模型仍吐 plan 的安全网。
- 理由：降级为中文拒绝会直接打死“反推参考视频”这条仍被提示词强制的路径（用户上传参考视频要求反推成片时只剩一句拒绝），且把模型产出的完整可执行方案白白丢弃。
- 代价：多一次自主循环调用（一次规划轮文本调用已付费，另加最多 20 步工具循环，近期真跑观测约 ¥0.93/次级别，取决于模型与工具轮数）；多产生一个 run 行（goal 与规划轮用量按既有 `session_id` 归属/回填链关联）；plan 文本转 goal 存在“模型重复规划”的额外轮次，需在 goal 里显式约束“按此方案执行，不重新规划”。
- legacy 会话（`agentMode != 1`）：无工具通道与直交付上下文，遇到 `kind:'plan'` 不再写 plan/planHash，直接落一条中文提示“轻松创作已改为直接执行模式，请新开会话重新描述需求”（同时 `CREATION_AGENT_MODE` 回退开关在新会话创建处语义改为不再创建 legacy 会话）。

### 4.4 分批改动顺序与探针判据（对应设计点 5）

每批一个主题、可独立回滚；批间提交需等静态闸（typecheck / validate:templates / 相关 probe）全绿。探针文件均在 `apps/server/scripts`。

| 批次 | 主题与范围 | 关键动作 | 探针判据变化（会红的与改法） |
|---|---|---|---|
| ① 治理真源落位（零行为变化） | 新退场名单模块；`recipe.isCreationTemplate` 转发；`template-catalog`、`template-recommend` 切换；`pipeline/builtin-assets.ts` 的 `templateOrigin` 切到同一真源；注释类文件（types、batch、candidates、chain-advance、gate、schema、workflow） | 全部判定结果与改前逐字一致（三键仍命中）；新增钉子探针：无 YAML 时 `isCreationTemplate('easy-video')===true` 且 `templateOrigin` 三键仍为 `conversation`；真实模板集全量逐键 `isCreationTemplate(key)===templateFlags(key).conversationOnly`；`chain-backfill.ts` 复算不读盘、不改 | 预期 0 红；`validate:templates` 仍绿（YAML 尚在） |
| ② 写侧切断 + plan 改道 | `planning.ts`、`execution.ts`、`preflight.ts`、`actions/index.ts`、`agent-run.ts`、`agent/decision-schema.ts`、`agent/normalize.ts`、`agent/roles.ts`、`routes/templates.ts`、`side-cards.ts`、`store.ts`、`route-execution.ts`、`project-meta.ts`、`graduate.ts`、`run-create.ts`（等第三拨合入） | plan 形走 `executeAgentLoopAssembly` + `persistAgentDelivery`；删除 easy 确认/动作注册/预检/旁注；确认入口 410 | 会红：`probe-action-dispatch.ts`（改断言：五个 easy 注册项不存在、route 注册仍在）；`probes/m44/*` 9 个（整组为 easy 对白链与 recipe 夹具：确认/预检/图像/视频/引擎/恢复断言改写为“确认入口已下线 410 + 历史读侧投影”，或随该批下线）；`probes/m42/review-template.ts`、`probes/m42/candidates.ts`（改断言退场键不可调度/读侧 candidates 兜底）；`probe-easy-bgm.ts`（改为历史 run 合成锁只读断言）；`probe-preflight-status.ts`（plan 不再 ready/confirmable）；`probe-llm-truncation.ts`（plan 解析路径改为改道/拒绝断言）；`probe-agent-loop-cli.ts` 与 `probes/agent-loop/harness.ts`（若夹具依赖 easy 键，改 route 模板键）；`probes/voice-effective/chain.ts`（声线闸夹具换 route 模板）；`probe-m26.ts` 及 `probe-m30`–`m47`、`probe-m56/m57/m62/m7`、`probes/m11/modules/cascade.ts`、`probe-attribution-run-sources.ts`、`probe-resolution-domain.ts` 中把 easy-* 当普通模板名使用的夹具：机械替换为专业模板键，不改被测语义；若某案例断言 easy 链行为则随该批下线并在探针注释写明原因。另：`apps/server/scripts/autoheal-branches.ts` 的 `probeEasyBranch` 受牵连——其夹具现走真实 `POST /api/v1/creation-sessions/:id/confirm`（202）产出 easy run，切断写侧后必然变红；届时终态夹具改直插，被测动作仍走服务入口 |
| ③ 读侧硬化与历史只读收口 | `recipe.assertRecipeSources` 改快照比对；`diagnosis.ts` 建议改只读；`run-autoheal.ts` 删 easy 转接→`skip/easy_retired`；`routes/runs.ts`（等第三拨）、`routes/compose.ts`、`compose-config.ts`、`compose-input-preview.ts`、`route-bridge.ts`、`chain-preflight.ts`、`projection.ts`、`contract.ts` 注释收窄 | 任何读侧路径不得再因缺 YAML 抛错；easy 写侧清一色 409/410 | 会红：`probe-autoheal.ts`、`autoheal-branches.ts`（easy 转接断言改为 skip 留痕 `easy_retired`、无 retryCreation 调用）；`probe-creation-diagnosis.ts`（easy 恢复建议改只读断言）；`probes/m44/recovery.ts`（历史 run 读侧不抛错 + 续跑 410）；新增钉子探针覆盖 run#143/#144 形状夹具的详情/投影/诊断/合成 GET 与启动回填 |
| ④ YAML 本体与提示词/校验/前端收尾 | 删除三份 `easy-*.yaml`；`workspace/prompts/agent-route.md` 去 easy 文案；`creation-plan.md` 退场（若 legacy 拒绝已落）；`validate:templates` 复跑；`apps/web` 27 文件另立批（本设计仅标注） | 删后跑 `validate:templates`：闸一索引删除、闸二无悬空、`review_variant` 指针消失 | 预期 0 红的前提是②③已清干净；若闸二报 dangling 说明前批漏删引用，回补前批而非豁免。新增/保留 `validate:templates` 绿灯作为本批准入门 |

### 4.5 YAML 删除与 `validate:templates` 的关系（对应设计点 6）

- 校验脚本 `apps/server/scripts/validate-templates.ts`：
  - 闸一：`git ls-files -z -- workspace/templates` 登记的 YAML 必须全部落盘（删除文件要随提交从索引移除，否则闸一报缺文件）；
  - 闸二：`collectCodeReferencedTemplateKeys()` 扫描 `apps/server/src` 下四类模板 key 引用位置（`loadTemplate(...)` 括号字面量及三元分支、`templateKeys: [...]`、名字含 template/tpl 的常量字面量/表、`.templateKey === '字面量'` 比较），对磁盘缺失的 key 报错并给首个引用点；
  - 附加：`review_variant` 指针目标必须在磁盘上（`easy-video.yaml` 指向 `easy-video-review` 也受此约束）。
- 当前代码里会被闸二命中的 easy 模板键字面量：
  - `services/creation-chat/preflight.ts:211`（`loadTemplate(dialogue ? 'easy-dialogue' : 'easy-video')`）；
  - `services/creation-chat/execution.ts:144`（`plan.performance === 'dialogue' ? 'easy-dialogue' : 'easy-video'`）及 `:145` 的 `templateFlags(baseTemplate).reviewVariant` 链；
  - 其余出现为注释（`candidates.ts:41`、`contract.ts:280`、`gate.ts:11`、`project-meta.ts:28`）不触发扫描但按表清理。
- 因此：先删 YAML 而不清这些引用，`validate:templates` 闸二立即红，且运行期任何走到这些路径的代码都会 `loadTemplate` 抛模板不存在（确认链、预检）。反过来，前序批次把写侧入口与读盘锚点全清干净后，再删 YAML 才使闸一/闸二同时保持绿——所以 YAML 本体必须放在最后一批，并以其作为该批的准入证据。`chain-backfill.ts` 已复算不读盘，不在此列。

### 4.6 第三拨未提交改动中的锚点与协调（硬约束）

当前工作树被并发任务改动/未跟踪的文件（不得作为可用前提）：

| 文件 | 状态 | 其中的 easy 锚点 | 建议 |
|---|---|---|---|
| `services/creation-chat/execution.ts` | 已修改（retryCreation 增 `modelExecutability` 校验） | 整个 easy 确认/续跑主体都在此文件（表 #22） | 批次②必须改它，但**等第三拨提交后再动**；或先只在新分支落地设计，不基于其未提交差异写补丁。回滚粒度按整文件 |
| `services/run-create.ts` | 已修改（新增 `preflightChain` 调用，位置紧邻 `chainKind` 判定与声线闸） | `:124` `chainKind` 推导、`:125` 声线闸条件、`:81-82` 类型 | 批次②的改动紧贴第三拨新增行（同一 `createRunRow` 函数），冲突概率最高，必须等第三拨合入后 rebase 再改 |
| `routes/runs.ts` | 已修改（在 resume/rerun/gate/params 增 `assertRunPreflight`） | `:327` easy 续跑委派分支 | 优先把 easy 续跑的拒绝逻辑放进 `execution.retryCreation`（归服务层），**不改 routes/runs.ts**；若必须改该分支，等第三拨合入 |
| `services/chain-preflight.ts` | 未跟踪（新文件） | `easyRecipeIssues`、`chainKind:'easy'` | 不改它；批次③只需确认其 `preflightExistingRun` 对历史 easy run 继续走快照不读盘（现状：`:236-249` 解析快照，失败时 `loadTemplate` 回退包在 try/catch 内，缺文件返回 `[]` 静默退化不崩） |
| `adapters/model-executability.ts` | 未跟踪（新文件） | 无（被 execution.ts 引用） | 不在本设计范围；它使 `execution.ts` 的改动成为第三拨前置，强化“等合入”的理由 |
| `pipeline/loader.ts` | 已修改（新增 defaults provider 禁止校验） | `templateForRun` 在 `:546`（本轮未改行） | 不改它；批次③只改 `recipe.ts` 的调用方式为快照比对/`templateForRun` |
| `pipeline/run-settings.ts` | 已修改（新增 `mergeRunSettings`） | `registerRunSettingsResolver` 机制本身不含 easy 键 | 不改它；批次②只删 `actions/index.ts` 的 `'easy'` 注册行，不触碰 run-settings.ts |
| `routes/api-configs.ts` | 已修改 | 无 easy 锚点 | 无需触碰 |

另：`validate-templates.ts`、`agent-loop.ts`、`planning-agent-delivery.ts`、`agent-loop-autoheal.ts` 当前未被并发改动，可直接作为批次②改道基座（`executeAgentLoopAssembly` 与 `persistAgentDelivery`/`persistAgentLoopReentryDelivery` 的签名与落账形状已核）。

## 五、风险最高的四处

1. **写侧仍读盘的历史路径（`recipe.assertRecipeSources:211` 直接 `loadTemplate(run.templateKey)`、`chain-preflight.ts:244` 回退加载但包在 try/catch 内缺文件静默退化、`preflight.ts:211`/`execution.ts:144-145` 属批次②③待切）**：`chain-backfill.ts` 复算已证不读盘（只比对 `templateSnapshot` 摘要），无需改道。删 YAML 后上述写侧锚点若未清干净仍会抛错，且这些锚点紧邻第三拨未提交文件（`run-create.ts`、`routes/runs.ts`、`chain-preflight.ts`），时序处理不好既炸写侧又撞并发改动。
2. **`validate:templates` 引用闭包与删除顺序**：`preflight.ts:211`、`execution.ts:144` 的模板键字面量与 `easy-video → easy-video-review` 的 `review_variant` 指针都在闸二扫描面内；YAML 提前删或删后漏清引用会直接让 CI 门禁红，反之清完前就删也会红，必须严格按批次④最后执行并以闸二绿灯为准入。
3. **plan 形改道的费用面与状态机扩散**：把 plan 接入 `executeAgentLoopAssembly` 会为一次规划轮额外增加一整轮自主循环（最多 20 步、真实付费观测约 ¥1/次量级）和一个 run 行；“不重复规划”的 goal 构造质量决定实际花费；同时它波及 `store/side-cards/route-execution/projection` 的状态判定与 27 个前端文件的方案卡分派，且 `run-autoheal` 的 easy 转接分支若漏删会与改道后的交付/自愈链打架（静默不投或误投）。
4. **“不读名单只读标记”的旁路判定**：`pipeline/builtin-assets.ts` 的 `templateOrigin` 此前直接读 `templateFlags(key).conversationOnly`、绕过 `isCreationTemplate`，且全文不含字面 `easy`，是按 `easy` 扫描最容易漏的一类；后续批次每改一处判定面都要用同样口径回扫（`grep -rn "conversationOnly" apps/server/src --include=*.ts` 与 `grep -rn "visibility.*conversation" apps/server/src --include=*.ts`），确认没有第二处绕过单点真源。

## 六、已核实项与待证实项

- 已核实（真库只读副本，证据 `.superpowers/tmp-audit/easy-anchor-design-recheck/ctl-assumptions.log`）：easy run 仅 `run#143`（failed）/`run#144`（completed）两条且均属 project 80，`template_snapshot` 均非空、长度 2110（首块含 `"key":"easy-video"`）；`templateForRun` 快照损坏时会 `log.warn` 回退 `loadTemplate`，删 YAML 后 ENOENT 属批次③判据。
- 已核实（同副本）：现存 `creation_sessions` 仅 3 条，均不绑 easy run（easy 会话层历史已归零，读侧只剩 run 详情/合成/诊断三条）。
- 已核实（同副本）：账本三恒等式为 194 / ¥26.548806 / 616437，NULL 桶 11 / ¥0.391292 / 45760。
- 仍待证实：`routes/runs.ts` 的 easy 续跑分支只委派 `retryCreation` 且不自行读模板；把拒绝放进 `retryCreation` 后该路由会以 CreationError 的 code 呈现 410/409 文案，需在实现批次以探针确认路由层确实透出该错误而非 500。
- 已实测（删 YAML 模拟，副本工作区剔三键）：`validate:templates` 报 **2 处悬空**，首见 `src/services/creation-chat/execution.ts:144`，**17 份 / 127 步 / 2 错误、RC=1**；钉死批次④不得先于②③。
- 已实测（静态扫描）：`apps/web/src/lib/template-dict.ts:174` 把 `easy-video-review` 当字段示例，批次④删 YAML 后该示例悬空；属未授权界面批，服务端批次④不得顺手改。
- `apps/web` 27 个文件、`apps/server/scripts` 48 个文件不在 38 文件表内（按字面 easy 的 37 文件表之外已补入 `pipeline/builtin-assets.ts` 第 38 行）；前端界面清理需另行授权，探针改名/下线随对应批次在实现刀完成。

## 七、落地台账与本轮留口

- 批准链写侧退场与 plan 形改道已提交为单枚（47 路径）：确认/重试/毕业/建 run 与 easy 动作槽注册统一 410 `easy_retired`，`kind:'plan'` 回复改按方案文本构造目标进自主循环，legacy 会话回写中文退场提示；历史 easy run 的探针夹具由「真确认落库」改为「按原口径直插终态」，被测动作仍走真实端点。
- 本轮实测（控制方复算，非实现席自报）：窄面 9 枚 574 断言全绿、全面 138 枚探针 10594 断言全绿、六道静态门禁 RC=0；`endpoints-contract` 等式基线在提交面复算仍为 声明 337 / 已覆盖 235 / 余量 102（读 28、写 74），53 通过 0 失败。
- 断言净减按枚归因，不做「总数掉了就算正常」处理：批准链写侧案例随槽位一同退役，替换为 410 形状与零副作用断言；净减集中在动作槽枚（−118）与确认/预检枚（各 −10~−18），另有热调面板线 +12 与自主循环线 +1 属邻席。
- 留口一（明确不本轮改，条件是邻席先入册）：批准链重试函数在统一拒绝之后仍保留原实现为不可达段。原因是该段内另有并行工作线的未提交改动，删除即抹除对方在飞内容；待对方该枚进入 HEAD 后，本段以纯删除单枚收口。
- 留口二（本轮待补判据）：运行详情侧「继续制作」对历史 easy run 的委派路径，其 410 形状目前只有服务层拒绝有证据，HTTP 路由层透出（状态码与结构化 code 到达界面）仍无断言钉住——与本文第六节最后一条同源，需在批次④之后以一枚探针补上。
- 留口三：仓库知识库文档仍在册引用三个退场模板 key，属生成物，需随知识库重跑刷新，不由代码批次顺手改。
- 留口四（旧版会话运维修复入口的处置，2026-12-25 收口为「契约面保留、判据按新落点重钉」）：
  - 端点不删。`POST /creation-sessions/:id/preflight`、`/:id/graduate`、`/:id/rework/plan`、`/:id/rework`、`/:id/advance-chain` 五条一律保留处理器并收敛到路由层的统一退场写入口：先做编号校验与会话存在性查询（无此会话仍回 404），再抛 410 `easy_retired`。删掉处理器会把「已下线」降级成 404，读者分不清「这条入口不再受理」与「路由不存在」。
  - 逐段批准续跑不再是活契约面。服务体 `services/creation-chat/chain-advance.ts` 已删除，链式历史会话的续跑入口与其余四条同口径一律 410。会话审阅复盘那组分节改用真实 HTTP 请求钉住「410 ＋ 零派生 run ＋ 零引擎启动」，并把原先拼成字符串常量的路径改写成模板字面量——台账扫描器只认整串，这条此前一直空挂在余量里。台账随之 覆盖 261→262 / 余量 85→84，声明面总数 346 不变；另四条（预检刷新 / 毕业升级 / 返修解析 / 返修确认）的服务面已不再被路由触达，按新落点的真实请求覆盖本轮未补，仍在余量里，不虚记。
  - 退场文案回到单点真源。`services/creation-chat/rework.ts` 里自己抄的一份与 `services/easy-chain-retire.ts` 同文本的常量随该文件删除而消失；旧会话入口统一用 `services/creation-chat/retired-entry.ts` 导出的创建句与写入口句，工作台写面、会话选片、镜头重置、合成配置四处继续共用 `EASY_CHAIN_REWORK_DENIED_MESSAGE`。
  - 前端级联退场说明原先零锚（服务端同档那句被整句针钉住，前端表里同档句子无人对账），现由 `web-repair-gates-audit` 钉前端整句并跨文件回读服务端定稿句做逐字对照；两侧有意保留的差别只有动作名（界面按钮写作「级联返修」，服务端 410 原文属契约面不改）与句末标点，除此之外任一侧单边改写即判红。变异自证：把前端句子里的动作名单边改掉，整句针与逐字对照针同判红（494→493）。
  - 契约面文案变更登记：审阅入口 `POST /creation-sessions/:id/gate` 的 410 原文由「轻松创作批准链已下线，历史会话不再受理审阅决策，仅可查看产物」换成旧会话写入口通用句「轻松创作批准链已下线，旧版会话写入口不再受理，请使用智能创作对话工作区；历史产物仍可查看」。提示原文属对外契约面，此变更即登记在此；`probe-easy-readside-nodisk` 的五枚整句针已随新句对齐（该枚读数 57 通过 / 0 失败）。
  - 存量格式基线随删除收口：`format-baseline.json` 里指向已删除的 `probes/m44/asr-tasks.ts`、`review.ts`、`rework.ts` 三行移除，服务端脚本格式棘轮判红消除（复测 359 份 / 通过 120 / 基线放行 239 / 基线 239 条）。
  - 探针断链随同日并行改造一并收口：原先仍以动态 import 触达已删除的严格合并 / 参考绑定 / 动作槽 / 毕业升级 / 配乐绑定 / 续跑与审阅服务的分节改按新落点重写，双端类型检查复测 RC=0；端点台账余量由 84 收到 83（覆盖 263 + 余量 83 = 声明 346）。

## 八、批次④ 落地台账（出厂模板下架，探针改用冻结快照夹具）

- 提交为单枚 `deb8938`（24 路径，+162/−272），已快进推送区间 `50e00ca..deb8938` 到 Gitee 与 GitHub 两侧，推后与两远端零差异。本枚未取任何并行工作线的内容：kit 依赖声明与锁定文件从 v2.3.1 改指 v2.5.0 的升级、minimax 分辨率归一改动、模板格式解析的服务端改动均留在工作区未入库。
- 下架的三个出厂模板按内容哈希留档（控制方重算实测，非实现席自报），作为「删盘后仍能复现历史落库」的对账依据：
  - `easy-video` sha256=1559d12399a593984b1258970ac1fb40f13ad6322452c6a0438bf322438e0003
  - `easy-dialogue` sha256=a20f1829ab4defebcd4ea63414e20a6c161cf37cc417355a1a7ddc8f699d953b
  - `easy-video-review` sha256=fb649450037d11404a0ca2562f9533482c9ae64a5cf39ea8a2738766174ef8c0
- 语义等价证明分三段，逐段机械可复核：① 删盘前，冻结夹具文本与出厂盘经同一校验函数得到的模板对象哈希逐位相同（`easy-video=7936c66d12f6`／`easy-dialogue=e19c8921b619`／`easy-video-review=abb7b940d622`）；② 删盘后，仅由夹具文本重算仍命中同一批历史前缀，说明夹具不是「新写的另一份模板」；③ 夹具只写进探针自己的隔离临时工作区，绝不写出厂盘，且断言显式钉住「出厂盘不再有这三个键」。
- 实测（控制方复算，非席报）：窄面 9 枚 **577** 断言全绿、退场受影响的五枚隔离探针合跑 **572** 全绿、预填档位探针 **195** 全绿、循环规划工具 101 全绿；格式棘轮对本批全部文件 RC=0、注释指针门禁 1073 文件无指针、模板校验 **17 份 / 127 步 / 0 错误 / 0 警告**（「已入库模板必须仍在盘」这道闸由红转绿，靠的是把删除登记进索引，而不是绕过闸）；单文件 800 行红线对本批文件未撞。
- 邻席符号在提交面是定点剔除的：动作文案题探针原本同时含本批的题面替换与对方一行未提交的通道播种调用，整块入库会把对方的在飞调用送进 HEAD，故提交面只取剔除该行的那份文件，对方那行仍完整留在工作区。
- 席位失败记录（不粉饰）：首派实现席撞 150 轮上限，交回里报「889 断言／六道门禁全绿／本席未动邻席」，三项均被复算证伪——它在全仓格式化时整文件重写了三个不属于它的探针，抹掉了并行工作线未提交的三行；其中一行的内容可从先前留存的提交面还原，另两行由对方自证活跃性后按其选择保持现状。第二席同样撞轮次上限未完成收尾，但其改动逐行经核验且守住了「只准定点替换」的红线。教训已入长期约束：并发树上写死「改已有文件只准定点替换、禁止整份重写」，并以「HEAD 命中数／工作树命中数／diff 命中数」三元组自证。
- 并行工作线的 kit 升版窗口内出现一枚 minimax 分辨率归一判红（断言的是线上字面量由下发归一负责），与本批 24 个路径零交集，归属该线，未由本批代改。
- 归档面验收的方法论修正：把 HEAD 用 `git archive` 摊成目录再跑探针，对「依赖 `git ls-files` 视图播种出厂模板与提示词」的隔离自检件结构无效——归档目录不是仓库，路径前缀一落空，隔离工作区就是空的，报出来的红是量具问题不是代码问题；同理归档树不携带依赖安装，编译器与供应商包解析失败会直接把编译与版本类断言拖红。今后这批探针的验收只跑静止工作树，归档面只用于模板校验与窄面这类不依赖 git 视图的量。
- 留口二已闭合：历史轻松创建 run 的「继续制作」在 HTTP 路由层的透出形状（状态码 410 ＋结构化退场码 ＋仅可查看历史产物的中文提示）由动作文案题探针新增用例钉住，且断言拒绝落库副作用。
- 余留：`retryCreation` 的不可达段仍按留口一等邻席那枚入库；仓库知识库文档仍列退场模板 key（留口三）；真付费「对话 → 成片、规划为无模板」终验在本次推送之后单跑。

