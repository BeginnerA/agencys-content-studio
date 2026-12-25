# 自主 Agent 线评审（R16）：旧意见重锚 + 新增面

> 后续状态（2026-12-25）：本稿原位于 `docs/review/2026-12-14-autonomy-line.md`，按 records 目录约定迁入本目录并改名，`docs/review/` 已随之撤销（该目录只有本一份）。正文的行号与点位按 2026-12-14 盘上内容重锚，此后代码已多轮改动，属起草当时快照，不回改。

- 基线：`HEAD=44518f9`，被审对象为**未提交工作树**（8 个改动文件 + 10 个未跟踪新文件，`git diff 44518f9 --` 不输出后者，一律按盘上内容审）。
- 取证时间：2026-12-14 16:35–16:45。**树在被审期间仍在动**：16:39 有一轮格式化重排（`check-format-ratchet.ts`/`probe-lib.ts`/`probe-web-logic.ts`/`validate-templates.ts`/`web-dict-audit.ts`），16:40 `probe-run-input-keys.ts` 从 243 行被压成 142 行。因此**上轮（Phase 3）给出的全部旧行号一律作废**，本文所有点位按当前盘上内容重锚，且都指到本轮读过的具体行或跑过的命令输出。
- 红线遵守：未改 `apps/**`、未改探针与基线、无 git 写操作、未连 3001、未读写真实库。新增文件仅本 findings 与两份只读取证脚本及其日志（见下）。

## 取证方式（全部可复算）

| 取证 | 命令/文件 | 结果 |
| --- | --- | --- |
| 扫描器抗格式改造实测 | `.superpowers/tmp-audit/review-r16-scanner.ts` → `.log` | A–E 节数字，见 §2.1 |
| 注释对归属判定的影响实测 | `.superpowers/tmp-audit/review-r16-attribution.ts` → `.log` | 1611 条候选路径字面量，三类污染计数均为 0 |
| 内部键门禁实跑（静态，无库无网络） | `cd apps/server && npx tsx scripts/probe-run-input-keys.ts` → `.log` | `passed=17 failed=0`，rc=0 |
| 预算暴露门禁实跑（静态） | `npx tsx scripts/probe-budget-guard-coverage.ts` → `.log` | `passed=59 failed=0`，rc=0 |
| 端到端探针 | **未跑** | 理由见文末「未覆盖范围」 |

---

## 1. 任务一：上轮 17 条意见在当前树的重锚

统计：**已修 10 / 仍成立 7 / 无对应机制的纯点位消失 0**（17 条旧行号全部失效，逐条重锚如下）。

### 必改（3 条 → 全部已修）

**1｜留痕键污染连续性哈希 —— 已修**

- 真源单点：`apps/server/src/services/internal-run-keys.ts:20`
  `export const NON_EXECUTION_INPUT_KEYS = [CALLER_KEY, RESUME_LOG_KEY, AUTO_HEAL_LOG_KEY, PARAMS_LOG_KEY] as const`
- 哈希面消费：`apps/server/src/services/continuity/targets.ts:14` 引该表、`:85` `for (const key of NON_EXECUTION_INPUT_KEYS) delete input[key]`（旧版三条逐个 delete 已消失）。
- 归属链完整：`services/run-delete.ts:21` 从登记表 import、`:47` 原样再导出，`routes/projects.ts:122/213-214` 用的是常量而非裸字面量 —— 我实跑的 `内部键字面量只在登记表定义（其它定义处：无）` 即证这一点。
- 双保险：静态闸 `probe-run-input-keys.ts:84/96`（翻面后键提取逐项相同、写入面并集不越界）+ **运行时真值针** `autoheal-branches.ts:378-398`，其中 `:398 check(canonicalHash(clean) === canonicalHash(polluted), '内部审计键不改变连续性输入哈希（带戳与不带戳同值）')`。上轮该断言完全缺失（旧「建议 10」的核心内容）。

**2｜泛型重投绕过预算硬闸 —— 已修**

- `apps/server/src/services/run-autoheal.ts:305` `const budgetHit = await checkBudget({ projectId: run.projectId })`，位置在决策事务内、且在 easy/泛型两分支分叉之前（`:304` 注释写明「不能只在入口拦一次」）。
- 命中即写留痕并终止：`:306-321` 写 `decision:'skip'`、`reason: budgetHit.code`、`detail: truncate(budgetHit.message)`，`return null` 不再进入 `:384` 的 `claimRunForResume`。
- 事务内调用安全：`services/budget.ts` 的 `loadBudget`/`getSpent`/`checkBudget` 全是读路径（`budget.ts:117-139`），不写库、不会与外层 tx 争锁。
- 有针：`autoheal-core.ts:231 probeBudgetGate()`，`:253` 断言留痕里出现 `decision==='skip' && reason.startsWith('budget_')`；easy 分支另有一枚真实链反例 `autoheal-branches.ts:154 const c = await openRealRun('budget')`。
- 台账侧副产品：`probe-endpoints-contract.ts:51` 记录 `113 = 114 − PUT /settings/budgets`，即这一环把该端点从余量里销掉了。

**3｜easy 分支唯一覆盖是 DB 直插假夹具 —— 已修**

- `autoheal-branches.ts:52 openRealRun()` 经真实产品路径建会话：`:64 POST /api/v1/creation-sessions` → `:77 POST /creation-sessions/{id}/confirm`，会话行由服务端自己写出（含 `approvedPlan`/`planHash`），不再是 `preflight:'{}'` 的手工插入。
- 默认 deps 走真链：`run-autoheal.ts:207-214 defaultRetryEasy()` 直调 `retryCreation`，护栏（端点漂移/未估价/核验名单/预算/模板变更）逐条生效；反例改为**制造真实漂移**：`autoheal-branches.ts:116-117` 真实批准后删除语音实例，断 `configuration_changed` 拦住续跑。
- 崩溃窗口不再靠假实现模拟：`:194-195` 引 `reconcileAutoHealDispatches()` 收口（写盘位 `run-autoheal.ts:451-452/473-481/506-510`，启动接线 `index.ts:117`，紧随 `:112 refreshGlobalConcurrency()`）。

### 建议（8 条 → 7 修 / 1 仍成立）

| # | 旧意见 | 当前态 | 当前证据 |
| --- | --- | --- | --- |
| 4 | retry 分支对付费媒体恒不命中，且跳过文案对「明确拒绝」是假陈述 | **仍成立（定性收窄）** | 判据本体未变：`run-autoheal.ts:120-148` 仍靠 `isAmbiguousSubmitted` + 错误文本形态决定重投，媒体 action 在发请求前续增 attempts 的事实未改，故真实付费媒体失败大多落 `skip`。但文案侧已按诚实度拆开——`:126-139` 区分「明确拒绝」与「可能已受理」，并有针 `autoheal-core.ts:192-220`（`明确 4xx 拒绝不谎称可能已受理`）。本条从「判据+文案双错」降为「能力定位问题」：自愈环实际只在未登记 gen_task 的失败上生效，需产品侧认这个定位，不是代码缺陷。 |
| 5 | easy 预标跨事务、崩溃即留痕说谎且永久静默 | 已修 | 新 `dispatch` 态：`run-autoheal.ts:41-42` 枚举注释、`:355-368`/`:388-397` 提交前预标、`:451-452` 转接成功后改写 `retry`、`:473-481`/`:506-510` 收口为 `stop`；启动接线 `index.ts:117`；针 `autoheal-branches.ts:194-195` |
| 6 | 泛型分支未刷新全局并发缓存 | 已修 | `run-resume.ts:309 await refreshGlobalConcurrency()`（`startResumedRunInPlace` 首行） |
| 7 | `publications` 未同步宽容，同形两套判定 | 已修 | `services/run-create.ts:248-255` publications 分支与 files 同用 `coerceIdList(v).map(Number)`（`:250` 注释写明与 files 同口径）；端点侧新增 `autoheal-core.ts:275 probePublicationsSurface()`，含 junk 负例循环 `:295-303`（`['[a]','abc']` 仍须 HTTP 400） |
| 8 | 两张卡各自整段读-合并-写 settings，可互相覆盖 | 已修 | `views/project-detail/CreationPanel.vue:83-114` 单一出口 `persistSettings(mutate, errorRef, noticeRef, success)`，`:89-90` 共用一个 `busy` 闸门，`:114/:130` 两卡都走它；旧的独立 `autoHealBusy` 已不存在 |
| 9 | 面板文案与「失败时读取」不符 | 已修 | 同文件 `:230`「开关在运行失败时读取，对本项目所有运行生效（含开启前创建、尚未结束的运行）」 |
| 10 | 探针缺负例与缺面（continuity 零覆盖） | 已修 | 三处新增：哈希同值针 `autoheal-branches.ts:398`；publications junk 负例 `autoheal-core.ts:295-303`；文案诚实度针 `autoheal-core.ts:192`（注释）+ `:216-220`（`明确 4xx 拒绝不谎称可能已受理`），变异自证保留在 `:335` |
| 11 | 新卡沿用未主题化原生 radio | 已修 | 同文件 `:334-337`（注释 + `.pc-radio input[type='radio'] { accent-color: var(--accent); }`），`:242-257` 自愈 radiogroup 同批受益 |

### 可接受（6 条 → 全部仍成立，仅点位移动）

| # | 旧判定 | 当前证据（新点位） |
| --- | --- | --- |
| 12 | 「有界一次」机制成立 | `run-autoheal.ts:225` 决策整体在 `resumeClaimWrite(db.transaction(...))` 内；`:261` 计数把 `dispatch` 与 `retry` 同计（注释：登记过就算用掉了这一次）；`:262` `retries>=1` 短路；`:282` `last.failedAt===failedAt` 去重 |
| 13 | 并发与重启面 | `:258` 非 failed 直接返回；批/链前置跳过移到 `:113-116`；`index.ts:112-117` 重启顺序正确。残留同旧判：`writeInput`（`:156-160`）是无条件 UPDATE，`resumeClaimWrite` 只串单进程，跨进程仍可能留两条痕 —— 单进程部署下判定不变 |
| 14 | Q1 其余消费点未被新键改变语义 | 结论未变，且 §1 必改 1 闭合后「未知内部键进哈希」这条根因消失；小面（`search.ts:60` LIKE 命中审计文本、`export.ts:220` 导出内部键、`rework/ledger.ts:333`/`compose-config.ts:296` 与自愈整列覆盖写的 ms 级窗口）仍在，仍属可接受 |
| 15 | RunParamsPanel 留痕展示可用 | 展示骨架未变（`views/run-detail/RunParamsPanel.vue:320-330`），但新增 `dispatch` 态带来一个用户可见缺陷 → 单列为本轮新发现 **N1**，本条其余部分仍成立 |
| 16 | 除 easy 分节外探针有牙 | 旧行号随 16:14 的拆分重写**整批消失**（`probe-autoheal.ts` 拆为 `autoheal-harness.ts`/`autoheal-core.ts`/`autoheal-branches.ts`），机制仍在：13 个 section（`probe-autoheal.ts:54-68`：`disabled/retry-once/retry-exhausted/submission-ambiguous/timeout-no-retry/budget-gate/human-gate/chain-segment/batch-member/continuity/easy-branch/publications/asset-token`），负例断「零动作」，`autoheal-core.ts:335` 保留变异自证 |
| 17 | `_auto_heal` 未登记在项目设置白名单 | 仍是「未登记字段放行」：`grep '_auto_heal' apps/server/src/services/project-settings.ts` 零命中。证据强度已升：开启动作现经真实 PATCH，且跨包字面量对账实跑通过（`web 侧内部键表非空 [["AUTO_HEAL_SETTING_KEY","_auto_heal"],...]`、两侧取值相等） |

---

## 2. 任务二：新增面

### 2.1 扫描器抗格式改造（`probe-lib.ts:39 quotedSource` / `:48 flipStringQuotes`）

消费面盘点：`quotedSource` 被 8 个文件引用（`probe-lib.ts`、`probe-endpoints-contract.ts`、`probe-arch.ts`、`probe-run-input-keys.ts`、`probe-web-logic.ts`、`validate-templates.ts`、`web-dict-audit.ts`、`autoheal-branches.ts`）；`flipStringQuotes` 只有 3 个（`probe-lib.ts`、`probe-endpoints-contract.ts`、`probe-run-input-keys.ts`）——即「对抗针夹具」目前只护住了台账类的两处，其余 6 个消费点只是引了引号无关的正则片段，没有各自的翻面针。

实测覆盖面（`.superpowers/tmp-audit/review-r16-scanner.log`）：

- **登记表**：`to=" flipped=4 键定义数=4 翻面后仍被提取=4 键字面量真正换定界符=4 键集合相同=true`；反引号一路同值。即两路都是**真换定界符**，不是空翻。
- **路由声明面**：`characters.ts 声明 15 / dq flipped 195 / bq flipped 195 / 副本声明 15 / 丢失 0`，新定界符路径字面量 15（dq）/17（bq）。
- **全部 39 个路由文件**：`flipped >= 声明数` 无一例外（余量极宽，如 `creation.ts 声明 41 / dq 208`）；唯一 `dq != bq` 的是 `stats.ts 84/88`。
- **注释污染计量**（这是放宽引号后最容易长假阳性的地方）：内部键写入面正则总命中 6、落在注释内 0；前端事件面 16/16、服务端事件面 16 命中、注释内 0；`validate-templates` 的三类模板引用模式在注释内零假阳性。
- **归属判定**（`review-r16-attribution.log`）：1611 条候选路径字面量中，`注释内方法名可成为归属来源 0 条`、`注释内动词可成为归属来源 0 条`、`宽松/严格正则命中数不同 0 条`。
- **跨引号错配**（D 节）：`"it's fine"`、`` `tpl ${obj['k']} rest` ``、`/["']x["']/g` 在宽松正则下都不产生命中；`"['_autoHeal'] ="`（写在字符串里的伪写入）宽松与严格**都**命中——属既有语义（字符串里出现写入形状就算），不是本轮放宽引入。

结论：**引号放宽本身今天没有引入任何活的误判或漏判**，覆盖面判定成立。两个需要记账的点：

- **N3（次）翻面门禁只强制了双引号一路。** `probe-run-input-keys.ts:84` 的条件是 `flippedSq.flipped > 0 && sameList(...flippedSq...) && sameList(...flippedBq...)` —— 反引号一路只要求「提取结果不变」，**翻 0 条也恒真**（翻面计数只出现在 PASS 文案里，没进判定）；`probe-endpoints-contract.ts:309` 对声明面两路都闸（`own>=10 && dq.flipped>=own && bq.flipped>=own`），但 `:313-319` 的**探针请求面**副本只跑双引号一路（`:316` 只调 `flipStringQuotes(s.src, '"')`）。触发条件：一次把 `'…'` 排成 `` `…`` 的格式化——本仓 16:39 刚把格式闸改成真闸（`check-format-ratchet.ts`），引号策略后续可变。影响：请求面扫描静默少计，`covered` 掉下去只会让余量（GAP=113）假绿或假涨，不报错。最小修法：上述两处各补一路反引号判定，并把 `flipped>0` 纳入判定式（落在既有两枚闸内，不新开探针）。
- 结构注记（非缺陷，记账）：字面量 token 取自 `lexSource`（剥注释），而归属用的上下文切片取原始 `src`（含注释）——`probe-endpoints-contract.ts:148-152`。本轮实测 0 命中，但只要有人在注释里写 `app.post('/api/v1/x')` 示例，归属就会被注释改写。视图统一到 `lexSource().code` 才算收口。

### 2.2 clamp 非对称收口：取舍裁定

**裁定：保留非对称（too_short 可达即向上补齐、too_long 不压镜长改交 422），不补自动压缩。** 依据不是我偏好保守，而是单镜时长存在**来自台词的下界**：向下钳会破坏内容，是无声错误；向上补只是画面留白，是可恢复的审美损失。证据链：

- `contract.ts:117` `镜头时长总和必须等于成片时长`（superRefine）——想改总长必须整段重排镜头，不存在「就地缩短某镜」的合法局部操作。
- `clamp.ts:142-152` 对白分支只做上取档（`durations.find(d => d >= shot.duration)`），超界即整案拒绝并写明「**不能缩短或截断对白**」（`:147`）。
- `clamp.ts:154-161` 对白分支改完先 `creationPlanSchema.parse` + `assertDialogueCapacity` 再放行，失败可见——非对称的另一半（向上补也要被契约复检）已有先例。
- `clamp.ts:219-226` too_long 直接交 `rejectUnsatisfiablePlan`（`planning.ts:416-418` 抛 422 `plan_unsatisfiable`），拒绝文案含可行动项（`clamp.ts:62-66`）。

代价我算过，是可接受的：向下压缩在算术上确实可达（`minimax_video 4–15`、`volcengine 4–15`，16 镜 × 5.625≈90 的合法方案被上取到 6 后变 96>90 → 触发 too_long，而 16×5=80 本可行）。**但**这条压缩同样要改每镜台词的朗读预期，且 `strict-merge.ts:35` 的音画对齐只在事后校验——把它做成静默钳制，等于用一种破坏换另一种。判：**拒绝比静默压缩正确**，前提是把话说清（已清：`clamp.ts:62-66` 要求「减少镜头数量或缩短单镜时长后重新规划」）。

**非对称收口只做了一半 —— N2（次）**：向上补齐的 target 只受模型档位约束，不受契约单镜上界约束。

- 位置：`clamp.ts:214`（`sortedDurations = [...caps.durations]`）→ `:242-247`（`higher = sortedDurations.filter(d => d > shot.duration)`，取不到刚好补完缺口的档就升到模型最长档）→ `:251` 直接 `shot.duration = target`；`snapToCapsDuration`（`:110-116`）同样只按档位上取。而契约是 `contract.ts:86 duration: z.number().min(1).max(15)`。
- 今天**不可达**，证明如下：进入 clamp 的方案已被 schema 校验过（`planning.ts:301` 的 try 内解析；shots ≤15 且 `sum==duration≥30`）；真实档位表里唯一含 >15 的是 `@agencys/ai-provider-kit` `catalog/video-caps.ts:88` 的 `aliyun_bailian_video → secondsRange(2, 30)`（即 2…30 连续），连续档位对 ≤15 的目标值上取必然 ≤15，和不会掉到 30 以下 ⇒ `:227` 的补齐分支在该模型下根本不触发；其余表上界 ≤15（`:75/:77` 4–15、`:80` 4–15、`:93` localai 2–8；`:83` 百炼托管家族与 `:98` comfyui 返回 null → `:191` 跳过数值钳制）。
- 触发条件（任一即可，都不需要用户乱填）：真实表出现「稀疏且含 >15 档」（如 `[5,20]`），或 `planning.ts:253` 改为采信实例自声明档位（`preflight.ts:24` 允许到 `max(30)`）。
- 影响：`clamp.ts:251` 写出 >15 的单镜 → `planning.ts:354 reply.plan = creationPlanSchema.parse(...)` 抛 ZodError → `planningFailureMessage`（`:428-434`）回给用户「规划结果未通过方案契约校验…本次请求可能已计费；请按上述缺项调整描述或缩短方案要求」——**把钳制器自己造的违规报成模型乱答，并附带一句谎报计费**。这正是本批次在别处极力避免的那类不诚实文案。
- 现有针为什么没挡住：正例用的是 `wideCaps.durations = [5, 15]`（`probe-plan-clamp.ts:191`），断言 `:206-208 补齐后的单镜时长仍落在模型档位内`、`:210-212 补齐结果满足方案契约` —— 档位上界**恰好等于**契约上界，边界踩线成立、没把边界钉住。最小修法：clamp 取档位两处先按契约单镜上界过滤/收口（一个常数，落点单点），并把 `[5,20]` 这类档位加进同一枚针（复用现有 `wideCaps` 构造方式，`:177` 已是先例）。
- 前瞻记账：`shot_limit` 分支今天只有构造档位才能命中（真实表最小上界 localai=8 → `minShots=ceil(30/8)=4 ≤ 16`），针用 `{durations:[1]}`（`:177`）钉它——属对未来的守卫，不是死码，不用动。
- 文案不一致（可缓）：`clamp.ts:78`/`planning.ts:545` 会把 wan 的「单镜最长 30 秒」直接告诉用户，而契约禁 >15 ⇒ 建议以「模型档位与契约上界取小」入文案。

**余留缺口 ① 的现况（422 端点针）**：实质已闭。`probe-plan-clamp.ts:403-448` 走真实 `POST /api/v1/creation-sessions` + 离线 LLM 桩，断 `shortRun.status<400 && session.status==='draft' && !planHash`（`:413-418`）、断可行动原因含 `8 / 3 个镜头 / 30 / 增加镜头 / 模型`（`:420-427`）、断不落「规划未完成」兜底（`:428-431`），并有一枚正例 `4×8=32 → status==='ready'`（`:443-448`）。残余只是状态码语义：`rejectUnsatisfiablePlan` 的调用点在 `planning.ts:331`，位于 `sendCreationMessage` 的外层 try 内（try `:175` / catch `:401`），422 被 `planningFailureMessage:427`（CreationError 保原句）转成 `session.error` 后以 200 返回（`:409 return creationDetail(id)`）——即 CreationError 的 422 码在**本路径上无人可见**，真实契约是「draft + session.error」。前端确实按这个契约渲染（`apps/web/src/views/easy-create/ConversationPanel.vue:292/296` 以 `s.state.error || s.state.detail?.session.error` 作为气泡正文渲染）。判：**可缓**，属命名/文档语义，不产生错误行为。

### 2.3 新发现 N1（本轮唯一 P1）：`dispatch` 决策枚举跨包未同步，界面漏内部英文词

- 服务端扩了枚举并**持久化**：`run-autoheal.ts:41-42`（`export type AutoHealDecision = 'dispatch' | 'retry' | 'skip' | 'result' | 'stop'`，注释「dispatch = 已登记重投但尚未发出」），写盘在 `:362`（easy 转接前预标）与 `:393`（泛型重投前预标），入的是 `run.input._autoHeal` 留痕列。
- web 侧没跟：`apps/web/src/lib/auto-heal.ts:9` 仍是 `'retry' | 'skip' | 'result' | 'stop'`；`DECISION_LABEL`（`:41-46`）四项无 dispatch；`autoHealDecisionLabel` 回落 `return DECISION_LABEL[decision] ?? decision`（`:48-49`）→ **原词直出**；渲染点 `apps/web/src/views/run-detail/RunParamsPanel.vue:326 {{ autoHealDecisionLabel(it.decision) }}`。
- 触发（正常路径即可见，不需要故障）：自愈判定为重投、留痕已落库、重投尚未真正启动（`markRetryDispatched` 在启动后才把它改成 `retry`，见 `:451-452`）。窗口 = 转接排队时间；若进程在此之前退出且服务未重启，该行**永久停在 `dispatch`**（收口只在启动跑：`index.ts:117`）。用户读到的是英文内部词，且语义与相邻中文行不一致。
- 无门禁：全仓 `DECISION_LABEL`/`autoHealDecisionLabel` 零断言，`'dispatch'` 在探针里只作为夹具值出现一次（`autoheal-branches.ts:178`）；本轮新增的跨包对账只比**键名字面量**（`probe-run-input-keys.ts` 末尾三枚：`跨包内部键 AUTO_HEAL_LOG_KEY 两侧字面量相等` 等，实跑 17/0），枚举不在其判定域。而 web 那份文件的头注释正写着「键名必须与服务端 run-autoheal 保持一致」——同一条一致性要求对键名有闸、对枚举无闸。
- 最小修法：web 联合类型 + `DECISION_LABEL` 补 dispatch（一句中文，如「已登记待重投」），并把「两侧决策枚举逐项相等」并入**现有那枚跨包对账**（单点落点，别再散新探针）。

### 2.4 新发现 N4（可缓）：预算留痕文案直出「本次已知预计 0.00 元将超限」

- `run-autoheal.ts:316 detail: truncate(budgetHit.message)` 原样搬运 `budget.ts:133` 的句子；自愈调用不带 `estimatedCost` ⇒ `est=0`（`budget.ts:120`）⇒ 留痕显示「项目月度预算 50 元，已用 50.00 元，**本次已知预计 0.00 元将超限**」，`RunParamsPanel.vue:327` 直出。
- 影响：用户读成「闸自己算错了」，正是最容易被绕过的那类提示。
- 修法约束（重要）：`budget.ts:133` 的句子被 `probe-easy-bgm.ts:650/665` 用正则 `本次已知预计 ([\d.]+) 元` 取数当预算压力值用——那里 `est>0`。所以只能**在 `est<=0` 时省略该分句**，不能整句重写，否则拆了别处的针。

### 2.5 其余记账（不判缺陷，仅记录已核对）

- `runs.ts:662/665` 以裸字面量 `input['_params_log']` 读写热调台账，未 import `PARAMS_LOG_KEY`，与本轮「共享事实单一真源」的口径不符。已核不静默：登记表改名后 `missingWriters` 那枚会判红（实跑输出 `_params_log` 确实来自写入面）。属结构一致性欠账，不阻塞。
- 决策整体在 `resumeClaimWrite` 串行事务内（`run-autoheal.ts:225-226`），预算、开关、去重、预标同事务提交；`checkBudget` 为纯读路径。资金面在本轮无并发绕过口子。

---

## 3. 余留缺口定级（本树可证的 4 条，按 优 / 次 / 可缓）

| 级 | 缺口 | 为什么是这个级 |
| --- | --- | --- |
| **优** | **N1** dispatch 枚举跨包不同步 | 正常路径用户可见、无任一枚闸覆盖、修法 2 行 + 1 枚并入闸。交付前必须补 |
| **次** | **N2** clamp 补齐未受契约单镜上界约束 | 今天不可达（已证），但一旦可达就把钳制器缺陷报成「模型乱答 + 已计费」。属可预见的下一次表改动，且针只需改构造 |
| **次** | **N3** 翻面门禁只闸双引号一路（`probe-run-input-keys.ts:84`、`probe-endpoints-contract.ts:313-319`） | 格式闸刚改成真闸，引号策略后续可变；失守形态是台账静默少计，正是这套抗改造针要防的事 |
| **可缓** | **③ budgetGuard 无运行时形状针**；**① 422 状态码语义**；**N4 预算留痕措辞** | ①：`probe-budget-guard-coverage.ts` 59 枚全静态（其头注释自陈「静态，无数据库、无供应商请求」；`grep budgetGuard apps/server/scripts` 除该文件外零命中），无任一枚 GET 断言响应体真带 `budgetGuard`——现值 0 风险来自「暴露点已全静态钉死 + 前端只渲染后端下发值」，补一枚形状针即可，不必抢本轮。①/④ 见 §2.2 / §2.4 |

## 4. 未覆盖范围（明示）

- **未跑任何端到端探针**（`--section=` 子跑）。理由：树在 16:39–16:40 仍在被第三方席位改写（格式化重排波），交回期间仍有写入 = 静止条件不成立，任何终态计数都会被下游误读成本树绿证；且绿证齐备属实现席位的放行条件，不是评审交付物。要补的读数（静止树 + 隔离库前提下）：`cd apps/server && npx tsx scripts/probe-autoheal.ts --section=easy-branch`，以及 `--section=budget-gate`、`--section=continuity`、`--section=publications`。注意子跑开关是 **`--section=`**（`probe-lib.ts:335-336` 的解析），不是任务书里写的 `--only=`；打错会被判「未知 section」而非静默全跑。
- UI 层未做浏览器取证（3001 常驻旧进程仍在，N1 的可见性按代码路径判定，非截图判定）。
- 预算暴露 5 处读面（`routes/canvas.ts:40`、`routes/projects.ts:162`、`routes/runs.ts:197`、`services/creation/gen/preflight.ts:253`、`services/creation-chat/store.ts:149`）只核了静态登记，未逐条发请求验响应体。

## 5. 结论（一句话）

**可交付，但先把 N1 补掉**：三条必改全部闭合且有真链针与静态闸双证，抗格式改造经实测无活误判，clamp 的非对称收口方向正确、只欠一道契约上界；剩下的是一条用户可见的枚举漏同步（优）与两处门禁强度（次），都不涉及资金面或数据完整性。
