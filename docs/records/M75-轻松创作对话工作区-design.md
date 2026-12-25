# M75 — 轻松创作对话工作区（Agent 运行时与前端整体重写）

> 归档戳：2026-12-24 · 实现真源存档
> 状态：设计冻结并实施。本稿是「轻松创作」从一次性出片器重写为持续对话创作工作区的契约依据，覆盖数据模型、事件协议、turn 引擎、工具面、API、前端与推翻清单。

## 一、背景与目标

原「轻松创作」的真实体验：一句话 → 同步长请求跑完整条工具循环 → 落一条审计风格的交付消息 → 会话锁死（后续消息只记「已记为下一版建议」，返修/续片入口全部退场为 410）。对话里看不到过程、不能追问、不能修改、不能继续，用户感知不到「Agent」。

本次重写把会话做成**持续的创作工作区**：

- 一个会话长期存在，每一轮（turn）都进同一个 Agent 循环，交付后仍可继续对话修改；
- 过程进入对话流：流式叙述、逐条工具动作、产物卡、成本与版本；
- Agent 能问（`ask_user`）、能提议改动（`propose_changes`）、能交付版本（`present_result`）；
- 每轮交付或修改产出一个**版本**，对话内可回看与切换；
- 面向付费与防编造的硬约束（预算闸、幂等键、资产归属防伪、幂等记账）全部保留。

## 二、领域模型

| 实体 | 说明 | 表 |
|---|---|---|
| Session（会话/工作区） | 绑定一个项目的长期创作空间；`status` ∈ `idle / working / waiting_user`；`runtime_version=2` 标识新运行时 | `creation_sessions`（加列 `runtime_version`、`active_turn_id`、`current_version_id`） |
| Turn（轮） | 一条用户消息触发的一次 Agent 运行；状态 `queued → running → waiting_user → running → completed / failed / cancelled` | `creation_turns` |
| TurnEvent（事件） | 会话级单调序号事件流，实时推送与刷新回放的唯一真源 | `creation_turn_events` |
| Version（版本） | 一次交付/修改产出的快照：run、资产集、主产物、镜头清单（manifest）、变更说明、父版本 | `creation_versions` |

### 表结构

```text
creation_turns
  id, session_id, request_key, user_content, attachments(json), status,
  pending_kind(ask|approval|null), pending_payload(json|null),
  loop_state(json|null), run_id, summary, error,
  created_at, updated_at, started_at, completed_at
  unique(session_id, request_key), index(session_id)

creation_turn_events
  id, session_id, turn_id, seq, type, payload(json), created_at
  unique(session_id, seq), index(turn_id)

creation_versions
  id, session_id, project_id, version_no, run_id, parent_version_id,
  title, summary, change_note, manifest(json), asset_ids(json), created_at
  unique(session_id, version_no), index(session_id)
```

版本 manifest 形状：`{ primary_asset_id, assets: [{id, kind, name, purpose}], shots: [...], run_id, summary, change_note }`。`shots` 取自该 run 预检通过后落盘的 `agent-plan-shots.json` 文本资产，是下一轮 `propose_changes` 做镜头级 diff 的基准。

## 三、事件协议

事件类型（持久化，带会话级 `seq`）：

| type | payload | 含义 |
|---|---|---|
| `user_message` | `{ content, attachments }` | 本轮用户输入落库 |
| `turn_started` | `{}` | turn 进入执行 |
| `narration` | `{ text, round }` | 模型某一轮的叙述全文（工具调用前/后的说明） |
| `tool_started` | `{ callId, name, title, brief }` | 动作开始（`title` 用用户可读动作名） |
| `tool_finished` | `{ callId, name, title, ok, brief, asset_ids?, error? }` | 动作结束 |
| `ask_user` | `{ callId, question, options, allow_free_text }` | Agent 向用户提问，本轮挂起 |
| `changes_proposed` | `{ callId, reason, targets: [{shot_id, field, from, to}], notes, estimate? }` | 改动预览，本轮挂起等待批准 |
| `user_answer` | `{ callId, await: 'ask'|'approval', answer?, approved? }` | 用户回答/批准 |
| `version_created` | `{ version }` | 交付生成新版本 |
| `error` | `{ message }` | 失败原因 |
| `turn_finished` | `{ status, summary?, error? }` | turn 终态 |

纯瞬态（不落库、仅实时推送）：`turn_delta` `{ turnId, delta }`，模型叙述的流式增量；刷新后由持久化的 `narration` 事件补齐全文。

## 四、Turn 引擎（`services/creation-workspace/`）

### 4.1 执行模型

- `POST /api/v1/creation-workspaces`：只准备（建 draft 影子项目 + 会话，按 `requestKey` 幂等），供前端先上传附件。
- `POST /api/v1/creation-workspaces/:id/turns`：落 turn（`queued`）+ 会话 `working` + `active_turn_id`，**立即返回 202**，后台执行。
- 同一会话同时只允许一个活动 turn（queued/running/waiting_user）；冲突回 409。
- 循环沿用既有工具执行器 `executeAgentTool`（11 枚生成/查询工具）与预算单点 `assertBudgetAllows`；每次模型请求记用量 `recordLlmUsage`。
- 模型通道新增流式版本 `chatWithToolsStream`（OpenAI 兼容 SSE，解析 `delta.content` / `delta.tool_calls` / `usage` / `finish_reason`；非 SSE 响应回退普通 JSON 解析），叙述增量经进程内事件总线推送。
- 工具调用前逐枚过预算闸；超过步数上限（30）或预算阻断按失败收口并在对话里说明原因。
- 挂起与恢复：每轮循环状态 `{ messages, rounds, steps, knownAssetIds, runId, presented }` 持久化在 `creation_turns.loop_state`；`ask_user` / `propose_changes` 命中即挂起为 `waiting_user`，用户回答经 `POST .../turns/:turnId/answer` 追加 tool result 后原轮续跑（保留消息数组与步数计数）。
- 取消：`POST .../turns/:turnId/cancel` 中止流式请求并把 turn 收口为 `cancelled`。
- 进程重启恢复：启动期把遗留在 `queued/running` 的 turn 标 `failed`（说明服务重启中断，可重新发送）；`waiting_user` 保留，可继续回答。

### 4.2 工作区专用工具

| 工具 | 参数 | 行为 |
|---|---|---|
| `ask_user` | `{ question, options[2..6], allow_free_text? }` | 挂起本轮，事件 `ask_user`；回答作为 tool result `{ answer }` |
| `propose_changes` | `{ reason, changes: [{ shot_id, field: image_prompt|motion_prompt|lines|duration, to }] }` | 对照当前版本 manifest 的 shots 生成 diff（`from` 取当前值），挂起为批准；批准回 `{ approved: true }`，拒绝回 `{ approved: false }` |
| `present_result` | `{ summary, change_note?, asset_ids[] }` | 校验资产（本轮工具真实返回 ∪ 当前版本资产，且属本项目未删除）后创建新版本并置会话 `current_version_id`；turn 在本轮工具批处理后收口完成 |
| `list_versions` | `{}` | 列出本会话版本号、摘要、时间 |
| `get_version` | `{ version_no? }` | 读取指定（缺省当前）版本的 manifest 摘要 |

### 4.3 上下文装配

每轮首次进入循环时由 `buildTurnMessages` 装配：

1. 系统层：Agent 人设（智能创作助手）+ 工作方式（直接动手、必要时 `ask_user`、修改先 `propose_changes`、完成调 `present_result`、防编造与成本纪律）；
2. 工作区事实层：项目信息、当前版本（版本号/摘要/变更说明/manifest 精简）、项目记忆（复用 `buildProjectMemoryContext`）；
3. 对话历史：最近若干已完成 turn 的「用户原文 + 助手交付摘要」；
4. 本轮用户消息 + 附件清单（图片附件在模型声明 vision 时附 `image_url`）。

## 五、REST 与实时接口

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/v1/creation-workspaces` | 准备会话（`{ content, requestKey }` → `{ sessionId, projectId }`），幂等 |
| GET | `/api/v1/creation-workspaces` | 列表（`?limit=&offset=` → `{ items, total }`） |
| GET | `/api/v1/creation-workspaces/:id` | 详情：`runtimeVersion / session / turns(含 events) / versions / currentVersionId` |
| GET | `/api/v1/creation-workspaces/:id/events?after=seq` | SSE：先回放 `seq > after` 的持久化事件，再实时推送（含瞬态 `turn_delta`） |
| POST | `/api/v1/creation-workspaces/:id/turns` | 发起一轮（`{ content, requestKey, attachmentIds? }` → 202 `{ turnId }`） |
| POST | `/api/v1/creation-workspaces/:id/turns/:turnId/answer` | 回答/批准挂起项（`{ callId, answer?, approved? }` → 202） |
| POST | `/api/v1/creation-workspaces/:id/turns/:turnId/cancel` | 取消进行中的轮次 |

附件上传复用既有 `POST /api/v1/creation-sessions/:id/attachments`（文件入会话项目资产并返回 `assetId`），随下一轮 `attachmentIds` 提交。

## 六、前端重写

- 路由 `/create` → `views/workspace/home.vue`：一句话输入 + 文件选择 + 最近工作区列表；提交时 准备会话 → 逐个上传附件 → 发起首轮 → 跳转详情。
- 路由 `/create/:id` → `views/workspace/detail.vue`：
  - 左侧时间线：每轮渲染用户消息、流式叙述与工具动作轨迹（折叠）、`ask_user` 交互卡（选项 chips + 自由输入）、改动预览卡（逐镜头 旧→新，批准/拒绝）、版本卡、交付摘要；
  - 右侧工作台：当前版本成片预览（视频/图片）、版本时间线（可切换查看）、镜头清单、导出/项目入口；
  - 底部输入框在交付后仍可用；有进行中轮次时显示「正在制作」与取消按钮；
  - 实时经 SSE（`EventSource`）接收事件，断线按最后 `seq` 重连；同时保留周期轮询兜底。
- 旧会话（`runtime_version=1`）仍由原 `easy-create/detail.vue` 只读渲染，新详情页据 `runtimeVersion` 分流。（2026-12-24 更新：`views/easy-create/` 已整体删除，旧会话不再有任何前端渲染入口，服务端只保留读接口供历史产物按 id 取回。）

## 七、推翻与保留

- 保留（资产/基础设施）：pipeline 引擎与动作、`pipeline_runs/steps`、assets/storage、budget/usage、provider kit、projects/continuity/memory/brand/compliance、专业 run 详情页、模板体系、旧 11 枚工具执行实现。
- 新运行时与旧 `creation-chat` 写路径并存：旧路径保留给历史会话只读，不再被新前端调用；后续清理批次再删除旧同步链路与对应旧探针。（2026-12-24 收口：旧同步链路的写入口已 410、前端调用面与 `views/easy-create/` 已清零，依赖旧页面读数的探针腿一并删除；服务端读入口、`RETIRED_EASY_TEMPLATE_KEYS` 归属名单与 410 契约保留。）

## 八、验证与门禁

- 新探针 `scripts/probe-workspace.ts`（真库隔离环境 + 注入假模型通道，零网络零计费）：覆盖 `prepare` 幂等、`startTurn` 立即返回与后台收口、`ask_user` 挂起与回答续跑、`propose_changes` 挂起与批准、`present_result` 防伪校验与版本创建、事件序号单调与读模型回放、并发 turn 409、取消；
- 双端 `tsc` / `vue-tsc` 过；前端格式与注释指针门禁过。
