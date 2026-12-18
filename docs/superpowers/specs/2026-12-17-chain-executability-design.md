# 链路可执行性：单一真源 + 能力选型 + 统一预检 设计

日期：2026-12-17
触发：Run 159 `motion` 步骤 9 镜全败（`api_configs#23` 型号 `doubao-seedance-1-5-pro-251215` 与 `volcengine_video` 适配器「仅支持 Seedance 2.x」冲突），连续 8 次断点续跑重放同一配置；AI 配置切换默认模型不生效；专业链起跑前无任何链路可达性校验。

## 现状根因（四症状一链）

1. **模板钉供应商**：`workspace/templates/*.yaml` 的 `defaults.<channel>.provider`（`match-day-brief` 等 20 份模板中的 image/video/audio 钉）。有 provider 时 `resolveEndpoint` 先按 provider 过滤候选再按 `is_default → priority → id` 取首行，模板钉死的 provider 盖过「AI 配置」的全局默认实例 —— 换默认对钉死模板零效果。
2. **四套可用性口径互不知情**：kit 适配器族守卫（`volcengine_video` 只收 `doubao-seedance-2*`）、`adapters/model-retirement` 官方下线表（无 seedance 条目）、`kit video-caps` 能力档位、实例 `extra.creationCapabilities` 声明。配置页只显示退场表结论，适配器级不支持在配置页不可见、保存不拦。
3. **专业链无起跑预检**：起 run 只校验输入 schema / 预算 / 声线 / 连续性；预检（`creation-chat/preflight`）只服务轻松创作且只到能力声明层；模板静态校验只校验字段格式；续跑/重跑/闸门放行/参数热调无复检。
4. **台账失真**：`ai_video` 用 settings 的 `provider/model` 建 `gen_tasks`（`model` 常为 null），实发型号只在报错文本里。

## 设计决策

### 一、单一真源：`apps/server/src/adapters/model-executability.ts`

输入 `(serviceType, providerKey, model)`，输出 `{ executable, code?, message?, notice? }`。组合事实：

- **适配器支持面**：video 用 `listVideoAdapterKeys()` 判提供是否存在，并对已知型号族守卫做宿主侧声明（`volcengine_video: doubao-seedance-2*`，与 kit 适配器守卫同措辞；kit 不改，由探针钉住）。image/music 用 kit 适配器 key 列表。
- **退场真源**：复用 `adapters/model-retirement`（retired → 阻断；scheduled/unconfirmed → notice 不阻断）。
- 保存路径（POST/PUT `api-configs`）与配置视图、链路预检共用此出口，不再各写一份判据。

### 二、模板不钉供应商（能力需求/默认实例驱动）

- 20 份出厂模板 `defaults` 中的 `image/video/audio.provider` 全部移除；模板只保留通道参数（`duration/resolution/aspect_ratio/size/...`）与步骤接线（首帧输入等即隐性能力需求）。
- `validateTemplateText` 增加规则：`defaults.<group>.provider` 报错（模板保存/发布/CI 一律拦），说明「供应商选择由 AI 配置默认实例决定；确需指定请在项目 settings / run 参数覆盖」。
- 项目 settings / run `_params` 的 `provider/model` 覆盖仍合法（用户显式意图）。
- 解析语义不变：无 provider → 全通道活跃实例按 `isDefault desc → priority asc → id asc` 取首行（即 AI 配置默认实例真正生效）；有 provider → 该 provider 内同序。

### 三、统一链路预检：`apps/server/src/services/chain-preflight.ts`

纯查询、零写库、零外发。输入 `{ template, input, projectId, chainKind, recipe?, onlyStepKeys? }`：

1. 合并设置：抽出 `pipeline/run-settings.ts` 的 `mergeRunSettings(template.defaults, project.settings, input._params)`，`context.ts` 与预检共用同一函数。
2. 求值步骤 `when/when_any`（依赖 `steps.*.count` 的保守视为可能执行）；`onlyStepKeys` 可限定本次要跑的步骤（续跑=未成功/未跳过步骤；单步重跑=目标步；级联/闸门=目标+未终态）。
3. 动作 → 通道：`ai_image→image`、`ai_video→video`、`ai_text/research→llm`、`tts→audio`（音频另有生效声线启动闸，预检补型号可执行性）、`ffmpeg_merge→ffmpeg`。
4. 每通道用与执行链同源函数解析端点：video `resolveEndpoint('video', settings.provider, pinOf(settings))`；image `resolveImageRoute`（含显式型号实例择优）；llm `resolveLlmEndpoint`；audio `resolveAudioEndpoint(provider, pin)`。
5. 判定：
   - 端点解析抛错 → issue（`channel_unconfigured` 等，附原可读消息）；
   - 实发型号过 `modelExecutability` → `model_unsupported` / `model_retired`；
   - 视频：`first_frame` 输入接线但适配器 `firstFrame==='none'` → `frame_unsupported`；
   - ffmpeg 步骤：`resolveFfmpeg()` 缺失 → `ffmpeg_missing`。
6. 输出 `{ issues, effective }`，`formatChainIssues` 汇总人话；任一 issue 阻断。

接线点（全部用户入口）：
- `services/run-create.ts`：`createRunRow`（runs 直启 / 批量 / 工作流 / 对话式 / 草稿全部共用此咽喉）在声线闸之后调用（`route` 链；`easy` 链用 recipe 冻结端点做可执行性校验）。
- `routes/runs.ts`：`POST /runs/:id/resume`（非 easy 分支，认领/重置前）、`steps/:stepKey/rerun`、`rerun-cascade`（目标步/级联步，重置前）、`POST /runs/:id/gate` approve（待执行步骤）、`PATCH /runs/:id/params`（合并后参数，落库前）。
- 所有入口错误携带结构化 issue 列表（code=`chain_preflight_failed`）。

### 四、AI 配置写侧与视图

- `POST/PUT /api-configs`：新建或改选 model 时调 `modelExecutability`；`unsupported` → 400 `model_unsupported`（保留既有 `model_retired` 码与文案）。`videoCapsDeclarationIssues` 声明闸保留。
- `configView` 增加 `executability` 字段（含阻断/提示），存量脏行（如 #23）在列表如实标注；执行该供应商的模型不再等到 run 才炸。

### 五、台账

- `ai_video` 在建任务前解析一次真实端点（与执行同一 `resolveEndpoint`），用实发 `providerKey/model` 写 `gen_tasks.provider/model` 并把 `pin={configId,configHash}` 固定给 `buildVideoRequest`，消除 `model=null`。

## 不做 / 边界

- 不改 kit 包（另仓 git 依赖）；kit 适配器守卫措辞在宿主声明处对齐并由探针锁定一致性（探针直读适配器源码断言前缀事实）。
- 不回溯改历史 run 的 `template_snapshot` / 旧任务；不自动改写存量脏配置（只在读取/预检/新建时响亮提示）。
- 不改 `gen_tasks` schema；不加新表。

## 验收

- 新增 `scripts/probe-chain-executability.ts`（隔离库、零外发）：
  1. `modelExecutability`：volcengine 1.5 unsupported、2.x ok、退场型号 retired 不被误放。
  2. 加载校验拒绝 `defaults.video.provider`；出厂模板零 provider 钉。
  3. 预检：默认视频实例为脏行 → issue；把默认切到合格实例 → 通过；默认切换后生效端点随之变化。
  4. `createRunRow` / HTTP 入口对不可执行链路 400 并带 issue；修复配置后通过。
  5. `POST/PUT /api-configs` 拒绝 volcengine 1.5（`model_unsupported`），保留 `model_retired` 契约。
  6. `ai_video` 台账 model 实发值落库（可借预检/任务夹具）。
- 门禁五环：`pnpm -r typecheck`、`check:schema`、`format:check`、`check:comments`、`validate:templates`；再跑全量探针。
