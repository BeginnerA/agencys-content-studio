# M81 — 画布重构：项目生产画布 × 四阶段（资产总览 / 分镜 / 剪辑）

> 归档戳：2026-12-24 · 设计冻结
> 状态：设计冻结，待实施。本稿是「创作画布」从生成节点 DAG 整体重构为项目生产画布的契约依据，覆盖坐标、领域模型、读模型、执行模型、接口、前端（含分镜编辑器与剪辑页重写）与推翻清单。

## 一、背景与目标

### 1.1 现状（勘察结论，2026-12-24）

- **节点模型**：`NODE_KINDS = asset | gen | text | entity | run`（`services/creation/spec.ts`），`EDGE_PORTS = reference | first_frame | last_frame | source | prompt | video | audio | text`。画布是「生成节点 + 端口依赖」的 DAG 编辑器。
- **执行**：`canvasNodes → genTasks → 直接执行`（`services/creation/gen/`）；不创建 `pipeline_run`，`services/creation/capabilities.ts` 显式声明 `frozenSubset: true` 与五项 omitted（run 聚合 / 就地续跑 / 管线门禁 / 阶段 QC / 编排链）；`probe-arch` 规则八 `canvas-chain-boundary` 断言画布执行器不得 import run 基座。
- **无集维度**：`series` / `episodes` 表已在，但 `assets`、`characters`、`canvas_nodes` 都没有任何集归属。
- **实体语义单薄**：`entity` 节点与 `characters` 一行 1:1；`entity_references` 的 `base / state / view` 分层（角色多形象的数据底子）没有暴露到画布。
- **视图割裂**：素材库在 `views/entities`（角色 / 场景 / 道具三分类），画布在 `views/creation`，两套页面、两套读模型。
- **钉住缺失**：`style_presets` + `settings.style_preset_ids` 有读写；`video.aspect_ratio` 不在写侧闸门内（`services/project-settings.ts` 的「未登记字段一律放行」）。

### 1.2 对标（即梦短剧示例画布，同日实机勘察）

- **281 节点**的项目资产与分镜总览板：34 个角色（含多形象：孙悟空 15、杨戬 10、菩提老祖 8、哪吒 6…）+ 52 个场景 + 7 个图片 + 14 个视频 + 1 个 3D 导演台。
- **9 类资产 tab** 并带计数（角色 / 场景 / 道具 / 3D 导演台 / 文本 / 图片 / 视频 / 音频 / 多轨剪辑器）；**「出现集数」筛选**（全集 / 第 N 集）。
- **列表 ⇄ 画布**是同一资产库的两种视图。
- **项目级钉住**：风格（皮影戏插画风）+ 全局比例 9:16。
- **四阶段壳**：剧本 → 制作资产库 → 分镜 → 剪辑；支持批量导出。

### 1.3 结论

差的不是功能数量，是**主语选错**：即梦画布是「资产库的画布视图」，现有画布是「生成 DAG 的编辑图」。补节点类型救不回来——必须换坐标。

### 1.4 目标

1. 画布 = **项目生产画布**：资产 / 实体（含多形象）/ 分镜 / 集 为主语，生成降为画布内的一种节点能力；
2. 资产库与画布共用一个读模型，列表 ⇄ 画布双视图可切换；
3. 角色多形象在画布上可见、可展开；
4. 项目级钉住风格与画幅，画布透出并可改，生成继承；
5. 节点执行收归 `pipelineRun`（推翻冻结子集），继承聚合 / 续跑 / 门禁 / 阶段 QC / 编排链；
6. 四阶段壳：剧本 → 制作资产库 → 分镜 → 剪辑；
7. **分镜编辑器与剪辑页在同一次重构内重写**：分镜从「run 详情内的模态弹窗」升为项目 / 集级阶段页；剪辑收拢为独立阶段页（按镜头序列的合成与导出；自由多轨另属 M83）。

## 二、推翻与保留

### 2.1 推翻清单

| # | 旧决策 | 出处 | 新裁定 |
|---|---|---|---|
| 1 | 画布 = 生成节点 DAG（`asset/gen/text/entity/run`） | M16 起源 | 画布 = 项目生产画布；「生成」只是其中一种节点 |
| 2 | 画布链显式冻结子集，不接 run 基座 | `canvas-chain-frozen-subset.md`、`creation/capabilities.ts`、`probe-arch` 规则八 | 收归 `pipelineRun`；重写能力矩阵与 `canvas-chain-boundary` |
| 3 | `entity` 节点 = `characters` 一行 | `creation/nodes.ts` | 角色卡 = 形象集合；新增 `variant` 节点承载单个形象 |
| 4 | 固定 220 宽、不做 resize | M16 §8 明确排除 | 资产卡两级尺寸（缩略卡 / 详情卡） |
| 5 | 列表（`views/entities`）与画布（`views/creation`）两套页面 | 前端 | 同一资产库的列表视图 / 画布视图，共用一个聚合读模型 |
| 6 | 无集维度 | schema | 新增 `episode_links`（实体 / 资产 ↔ 集，多对多） |
| 7 | 项目级钉住缺失（`video.aspect_ratio` 不在写侧闸门） | `services/project-settings.ts` | 风格 + 画幅项目级钉住：写侧闸门、画布透出、生成继承 |
| 8 | 分镜编辑器是 run 详情内的模态弹窗（`components/shot/storyboard-editor`） | M10 / M7 | 分镜升为项目 / 集级阶段页，成为主编辑面；既有 ops 协议与校验沿用 |
| 9 | 剪辑面散落多处（ComposeBar / run 详情步骤卡 / 合成输入返修 / 字幕返修 / 工程导出） | 前端 | 收拢为独立剪辑阶段页；只做按镜头序列的合成，不做自由时间轴（多轨编辑器见 M83） |

### 2.2 保留

- **存储底座**：`canvases / canvas_nodes / canvas_edges / canvas_groups / canvas_snapshots` 与快照、复制、导出能力；
- **节点级产物**：`gen_tasks`（采纳 / 画廊 / 1–4 变体 / 执行快照）；
- **既有真源**：`characters`、`entity_references`、`assets`、`style_presets`、`series`、`episodes`；
- **画布生成纯能力**：合成参数、抽帧、字幕、TTS 适配等纯函数保留在画布侧，执行改由 run 基座的 action 组合根调用。

## 三、领域模型

### 3.1 概念与真源

| 概念 | 说明 | 真源 |
|---|---|---|
| 项目 | 一部剧 | `projects` |
| 集 | 分集 | `series` / `episodes` |
| 资产 | 图片 / 视频 / 音频 / 文本 | `assets` |
| 实体 | 角色 / 场景 / 道具 | `characters`（kind） |
| 形象 | 实体的状态 / 视角参考图 | `entity_references`（role） |
| 出现集数 | 实体 / 资产 ↔ 集 | `episode_links`（新增） |
| 画布 | 项目生产画布 | `canvases` |
| 画布节点 / 边 / 分组 | 画布内容 | `canvas_nodes` / `canvas_edges` / `canvas_groups` |
| 生成任务 | 节点级产物任务 | `gen_tasks` |
| 运行 | 执行的聚合体 | `pipeline_runs`（本轮接入） |

关系：

```text
series ── episodes ── episode_links ─┬─ characters (kind: character|scene|prop) ── entity_references → assets
                                     └─ assets
canvases ─┬─ canvas_nodes ─┬─ asset   → assets
          │                ├─ entity  → characters ─ entity_references → assets
          │                ├─ variant → entity_references
          │                ├─ gen     → NodeSpec
          │                ├─ text    → TextSpec
          │                └─ run     → pipeline_runs
          ├─ canvas_edges
          ├─ canvas_groups
          └─ canvas_snapshots
```

### 3.2 新增 `episode_links`（出现集数唯一真源）

```text
episode_links
  id            integer primary key autoincrement
  project_id    integer not null
  episode_id    integer not null          → episodes.id
  target_kind   text not null             'entity' | 'asset'
  target_id     integer not null          → characters.id / assets.id
  created_at    integer not null
  unique(target_kind, target_id, episode_id)
  index(project_id, episode_id)
```

- 一条记录 = 该实体 / 资产出现在这一集；**「出现集数」筛选、集计数、画布集过滤全部由它派生**，不从 run / shot 反推。
- 写入：实体 / 资产编辑面显式维护；生成产物落库时不自动猜集归属。
- 画布节点的集归属 = 它引用的目标（asset / entity / variant 指向的资产）的 `episode_links` 并集；`gen` 节点取其显示产物资产的集归属；无任何集关联的节点只在「全集」视图出现。

### 3.3 `canvas_nodes.kind` 扩展：新增 `variant`

```text
NODE_KINDS = asset | gen | text | entity | variant | run
```

- `variant` 节点：`spec = { entityId, referenceId }`，`referenceId → entity_references.id`，渲染该形象对应的资产图。
- `entity` 节点 = 角色卡（聚合）：展示名字 + 形象计数；形象列表按 `entity_references.entity_id` 派生。
- 实体卡与形象卡**不落边**（从属关系由 `entity_references.entity_id` 派生）；既有 8 端口语义不变。

### 3.4 项目级钉住

`projects.settings`：

- `style_preset_ids: number[]`：已有；多选按绑定顺序叠加词块（`services/style-preset.ts`）；
- `video.aspect_ratio: string`：已有键，本轮**纳入写侧闸门**并按单一画幅枚举校验。

> 画幅枚举现有两条：`services/compose-config.ts` 的 `ASPECTS = ['9:16','1:1','4:5','16:9']` 与 `services/creation-chat/contract.ts` 的 `CREATION_ASPECTS = ['9:16','16:9','1:1','4:3','3:4','21:9']`。本轮合并为单一画幅真源（中立模块），两侧引用同一常量，写侧闸门按它校验。

生成节点缺省继承：`spec.aspectRatio ?? pinned.aspectRatio`；节点显式填写优先。

## 四、画布文档读模型

### 4.1 `CanvasDoc` 扩展

```text
CanvasDoc {
  canvas:   { id, projectId, name, viewport, pinned: { stylePresetIds, aspectRatio } }
  nodes:    CanvasDocNode[]
  edges:    CanvasDocEdgeView[]
  groups:   CanvasDocGroup[]
  episodes: [{ episodeId, number, title, nodeCount }]   // 出现在本画布的集，按出现节点数降序
  stats:    { total, byKind: Record<NodeKind, number> }
}

CanvasDocNode 增量字段：
  entity 节点 → entity.variants: [{ referenceId, assetId, role, stateKey, viewKey, enabled, asset: AssetLite }]
  variant 节点 → variant: { entityId, referenceId, role, stateKey, viewKey, asset: AssetLite }
```

- `readiness` / `canRun` / `canCancel` 语义保持；
- `stats.total` 即画布顶部的「节点 N」；`byKind` 支撑按类型统计。

### 4.2 资产库聚合读模型（列表 / 画布双视图）

`GET /api/v1/projects/:id/assets-library?category=&episode=&q=&page=`

```text
{
  categories: [{ key: 'character'|'scene'|'prop'|'text'|'image'|'video'|'audio', label, count }],
  episodes:   [{ episodeId, number, title, count }],
  items:      [...],
  total, page, pageSize
}
```

- 类别计数与「出现集数」同源：`episode_links`；空分类照样列出（计数 0）。
- 列表视图 = 实体 / 资产行 + 缩略图 + 形象数 / 集归属；
- 画布视图 = `CanvasDoc`（节点引用同一批 `assets` / `characters` / `entity_references`）；两侧共享类别、集计数与缩略，**不双份存储**。

### 4.3 批量导出

`POST /api/v1/projects/:id/assets-library/export`：入参 `{ items: [{ kind, id }] }` → 复用既有 zip 导出能力，产出 archive 资产。零新增执行面。

## 五、执行模型（接入 run 基座）

### 5.1 推翻冻结子集

- `services/creation/capabilities.ts`：`frozenSubset: true` 与 `omitted` 清单退场，改为画布执行能力矩阵 `{ engine: 'pipeline_run', supported: [...] }`；
- `probe-arch` 规则八 `canvas-chain-boundary` **反转**：从「画布执行器不得 import run 基座」改为「画布节点执行必须经 run 创建与引擎调度；执行器不得自行直连 provider 或独立落任务行」；
- 变异证据：执行器绕开 run 直写 → 闸红；恢复 → 绿。

### 5.2 执行映射

- **一次执行 = 一个 `pipeline_run`**：入参为「要跑的节点集合」（单节点 / 选区 / 整画布）；
- **模板**：内置动态模板 `canvas-exec`，`template_snapshot` 冻结当前 `{ nodes, edges, spec }` 子图，不落 YAML；
- **节点 = step**：`stepKey` 由画布节点 id 派生（`canvas_node_<id>`），`actionKey` 按 `genKind` 映射（image → `ai_image`，video → `ai_video`，audio → `tts`，llm → `ai_text`，compose → `ffmpeg_merge`）；
- **边 = 步骤依赖**：8 种端口在 run 输入解析侧转换为步骤输入；
- **变体 1–4**：一条 step 内多条 `gen_tasks` 承载；step 判定「任一成功即 succeeded，全失败即 failed」；采纳（`adoptedTaskId`）仍是画布节点选片语义；
- **复用**：续跑（`resumedFromRunId` / 就地续跑）、审阅门禁（`waiting_input` + approve / reject）、阶段 QC、编排链（`workflows`）全部走既有 run 基座，不另实现。

### 5.3 兼容与迁移

- 历史 `gen_tasks`（`runId` 为空）保留可读；新执行产生 `runId / stepId`（两列已在 `gen_tasks`）；
- `exec_snapshot` 沿用（执行快照）；节点状态继续由最新任务派生；
- 画布侧 `buildCanvasComposeArgs` 与其唯一命名闸退场：合成参数由 `pipeline/actions/ffmpeg-merge/args.ts` 的 `buildComposeArgs` 单点产出（画布与模板同一入口）。

## 六、接口面

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v1/projects/:id/assets-library` | 资产库聚合读模型（类别计数 / 出现集数 / 列表视图） |
| POST | `/api/v1/projects/:id/assets-library/export` | 批量导出选中资产 → archive 资产 |
| GET | `/api/v1/canvases/:id?episode=` | 画布文档（新增 pinned / episodes / stats / variant 字段，按集过滤） |
| POST | `/api/v1/canvases/:id/nodes` | `kind` 增 `variant` |
| POST | `/api/v1/canvases/:id/run` | 改为创建 `pipeline_run`，返回 `runId` |
| POST | `/api/v1/nodes/:id/run` | 单节点执行同样创建 run |
| POST / DELETE | `/api/v1/episode-links` | 实体 / 资产 ↔ 集关联维护 |
| GET | `/api/v1/projects/:id/episodes` | 集列表（扩展节点计数） |

既有画布 CRUD / 快照 / 分组 / 复制 / 导出端点保持兼容。

## 七、前端

### 7.1 四阶段壳

顶部阶段导航挂在项目域：**剧本 → 制作资产库 → 分镜 → 剪辑**。

- 剧本：`series.contentAssetId` / `episodes.contentAssetId` 内容文本；
- 制作资产库：项目生产画布（列表 ⇄ 画布双视图）；
- 分镜：重写为项目 / 集级阶段页（见 7.4）；
- 剪辑：重写为独立阶段页（见 7.5）。

本稿覆盖四个阶段的全部前端；3D 导演台与多轨剪辑器分别独立立项（M82 / M83），不在此列。

### 7.2 制作资产库

- 顶部工具栏：项目名、风格预设（项目钉住，可改）、全局比例（项目钉住，可改）、节点统计；
- 左：资产库入口（分类 tab + 计数）；
- 视图切换：列表 ⇄ 画布（同一读模型）；
- 集切换：底部集按钮（全剧 / 第 N 集），按 `episode_links` 过滤；
- 批量：多选、批量导出、按集归类。

### 7.3 画布交互重做

- 节点：资产卡（两级尺寸：缩略 / 详情）、角色卡（展开形象）、形象卡、生成卡（任务 / 采纳 / 画廊）、文本卡、运行卡；
- 画布辅助：小地图、缩放、适配、边显示方式、指针工具、快捷键说明；
- 保留既有：框选、多选、成组 / 折叠、撤销重做、快照、复制到、导出、力导向布局、AI 建议。

### 7.4 分镜阶段重写

**现状**：分镜编辑是 run 详情内的模态弹窗——`components/shot/board`（ShotBoard）内嵌 `components/shot/storyboard-editor`，数据来自该 run 的 step output 分镜 JSON 资产；编辑走 ops 协议 `POST /runs/:id/shots/mutate`（重排 / 增 / 删 / 改 → 写分镜新版本资产并替换 output 保位，不触发执行）。

**新形态**：项目 / 集级「分镜」阶段页。

- 选集后展示该集镜头卡列表：首帧 / 版本、时长、台词、角色、状态、选片；
- 定位 run：`episodes.latestRunId`（缺省回退该集最新可用 run）；读模型复用 `buildShotBoard`；
- 编辑沿用既有 ops 协议与校验（服务层 `services/shot/` 不变），入口从弹窗升为阶段页主编辑面；
- 镜头引用的角色 / 场景缩略取自资产库同一真源（`characters` / `entity_references`）；
- run 详情内的分镜入口保留为快捷入口，指向同一阶段页，不维护第二套编辑实现。

**不动**：ops 协议语义、分镜 JSON 存放位置、选片与版本清理逻辑。

### 7.5 剪辑阶段重写

**现状**：剪辑面散落多处——`ShotBoard` 的 ComposeBar、run 详情 compose 步骤卡、合成输入返修弹窗、字幕返修弹窗、剪辑工程交换导出按钮。

**新形态**：独立「剪辑」阶段页（项目 / 集 / 成片）。

- 镜头序列轨（来自分镜）＋ 转场、BGM / SFX、字幕、片头尾 / 水印（品牌）、画幅；
- 合成 / 重合成入口；成片预览；
- 导出：成片、字幕、剪辑工程交换（复用 `edit-exchange` 的 FCPXML / EDL / OTIO）；
- 复用既有契约：`compose-config` 读写、精确返修 preview / confirm、`edit-exchange` 探测与导出。

**边界**：只做「按镜头序列的合成台」，**不做自由时间轴多轨编辑**（多轨剪辑器独立立项 M83）。

### 7.6 与 AI 对话

画布内提供「与 AI 对话」侧面板，复用轻松创作工作区运行时（`/create/:id`）；本轮只做入口装配，不重建对话引擎。

## 八、分期

| 批 | 内容 | 依赖 | 验收 |
|---|---|---|---|
| M81-1 | 数据模型与钉住：`episode_links`、`variant` 节点类型、风格 / 画幅写侧闸门 | — | 迁移入库、schema parity、探针 |
| M81-2 | 执行接 run 基座：动态模板、节点 = step、能力矩阵与闸反转 | M81-1 | 画布执行 = `pipeline_run`；闸反转 + 变异证据 |
| M81-3 | 读模型扩展：`CanvasDoc` 新字段 + 资产库聚合读模型 | M81-1 | 探针读模型断言 |
| M81-4 | 前端双视图：分类 tab、出现集数、列表视图、批量导出 | M81-3 | 浏览器走查 |
| M81-5 | 画布交互重做：两类卡、形象卡展开、按集过滤 | M81-4 | 浏览器走查 |
| M81-6 | 四阶段壳：剧本 → 制作资产库 → 分镜 → 剪辑的导航装配 | 前五项 | 浏览器走查 |
| M81-7 | 分镜阶段重写：项目 / 集级分镜页，复用 ops 协议 | M81-6 | 浏览器走查 + 既有 shot 探针回归 |
| M81-8 | 剪辑阶段重写：剪辑页收拢合成、返修、导出 | M81-6 | 浏览器走查 + 既有 compose 探针回归 |
| M81-9 | 清理收口：旧语义退场、散落入口删除、旧探针更新 | M81-7、M81-8 | 全量探针回归 |

## 九、验证与门禁

- 新探针 `scripts/probe-m81.ts`（隔离库，零网络零计费）：`episode_links` 与集过滤、`variant` 节点与形象聚合、项目钉住与画幅继承、资产库计数、画布执行走 run；分镜阶段读模型（集 → run 定位）与剪辑阶段合成配置回归；
- `probe-arch` 规则八反转 + 变异证据；
- 既有 shot / compose / edit-exchange 探针回归（分镜协议与合成契约不变）；
- 每批必跑：双端 `tsc` / `vue-tsc`、`check:comments`、`format:check`、`validate:templates`、`check:schema`；
- 浏览器实弹走查：项目 → 生产资产库 → 分类 tab → 出现集数 → 列表 / 画布切换 → 多形象展开；剧本 → 分镜 → 剪辑 阶段页。

## 十、明确排除

- **3D 导演台**（GLB 角色台）——独立立项 **M82**；
- **多轨剪辑器**（时间轴合成器）——独立立项 **M83**；
- **协作 / 分享 / 多用户**——单机单用户；
- **即梦资产抓取**——不搬别人的生成产物与提示词。
