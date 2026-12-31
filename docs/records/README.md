# 里程碑设计留档索引（records）

本目录是 **agencys-content-studio 全部设计/规划文档的唯一落点**（活文档在 `docs/` 上层，随功能演进更新；本目录落笔即冻结、不回改）。

## 一句话用法

想知道「某期到底做了什么、有没有设计依据、代码交付了没」→ 直接查下面的**覆盖总表**：
- **设计稿/评审** 列 = 本目录有没有对应详细文档；
- **探针** 列 = 该期是否在代码里交付并有自动化验证（`probe-mNN`）；
- 标 ❌ 的行 = **没有独立设计稿**（多为"补录"项或走了并行编号专题），以 [milestones.md](../milestones.md) 能力速览 + 探针为准。

## 覆盖总表（M01–M83）

| 里程碑 | 主题 | 设计稿 | 评审 | 探针 | 备注 |
|---|---|---|---|---|---|
| M01 | 工程骨架 | [design](M01-工程骨架-design.md) | [review](M01-工程骨架-review.md) | — | |
| M02 | 流程引擎化 | [design](M02-流程引擎化-design.md) | [review](M02-流程引擎化-review.md) | — | |
| M03 | 多类型与记忆 | [design](M03-多类型与记忆-design.md) | [review](M03-多类型与记忆-review.md) | ✅ m3 | 开工计划表随交付清理，结论以 design/review + `probe-m3` 为准 |
| M04 | 打磨分发 | [design](M04-打磨分发-design.md) | [review](M04-打磨分发-review.md) | ✅ m4 | 开工计划表随交付清理，结论以 design/review + `probe-m4` 为准 |
| M05 | 方法论内化 | [design](M05-方法论内化-design.md) | — | — | 纯模板/提示词，零新 action |
| M06 | 参考图驱动生成 | [design](M06-参考图驱动生成-design.md) | — | ✅ m6 | 开工计划表随交付清理，结论以 design + `probe-m6` 为准 |
| M07 | 镜头轻工作台 | [design](M07-镜头轻工作台-design.md) | — | ✅ m7 | |
| M08 | 场景道具资产库与风格预设 | [design](M08-场景道具资产库与风格预设-design.md) | — | ✅ m8 | |
| M09 | 小说改编链 | [design](M09-小说改编链-design.md) | — | ✅ m9 | |
| M10 | 分镜编辑器 | [design](M10-分镜编辑器-design.md) | — | ✅ m10 | |
| M11 | 合成与声音增强 | [design](M11-合成与声音增强-design.md) | — | ✅ m11 | |
| M12 | 旧版本清理与图像检测 | [design](M12-旧版本清理与图像检测-design.md) | [review](M12-旧版本清理与图像检测-review.md) | ✅ m12 | |
| M13 | 素材链补全 | [design](M13-素材链补全-design.md) | [review](M13-素材链补全-review.md) | ✅ m13 | |
| M14 | 集级参数与剧集地图 | [design](M14-集级参数与剧集地图-design.md) | [review](M14-集级参数与剧集地图-review.md) | ✅ m14 | |
| M15 | 流水线画布工作台 | [design](M15-流水线画布工作台-design.md) | [review](M15-流水线画布工作台-review.md) | ✅ m15 | |
| M16 | 创作画布 | [design](M16-创作画布-design.md) | [review](M16-创作画布-review.md) | ✅ m16 | |
| M17 | 创作工作台 | [design](M17-创作工作台-design.md) | [review](M17-创作工作台-review.md) | ✅ m17 | |
| M18 | 画布四批能力补齐 | [design](M18-画布四批能力补齐-design.md) | [review](M18-画布四批能力补齐-review.md) | ✅ m18 | |
| M19 | 成片品质与品牌化 | [design](M19-成片品质与品牌化-design.md) | [review](M19-成片品质与品牌化-review.md) | ✅ m19 | M19–M27 见 [纲领](纲领-M19-M27-charter.md) |
| M20 | 运营自动化与复盘闭环 | [design](M20-运营自动化与复盘闭环-design.md) | — | — | ⚠️ milestones.md 无此速览条目（疑并入/调整） |
| M21 | 工作台体验 | [design](M21-工作台体验-design.md) | [review](M21-工作台体验-review.md) | ✅ m21 | |
| M22 | 创作画布深化 | [design](M22-创作画布深化-design.md) | [review](M22-创作画布深化-review.md) | ✅ m22 | |
| M23 | 画布规模化与智能编排 | [design](M23-画布规模化与智能编排-design.md) | [review](M23-画布规模化与智能编排-review.md) | ✅ m23 | |
| M24 | 内容质量与国际化 | [design](M24-内容质量与国际化-design.md) | [review](M24-内容质量与国际化-review.md) | ✅ m24 | |
| M25 | 输入源扩展 | [design](M25-输入源扩展-design.md) | [review](M25-输入源扩展-review.md) | ✅ m25 | |
| M26 | 工程基建与平台化 | [design](M26-工程基建与平台化-design.md) | [review](M26-工程基建与平台化-review.md) | ✅ m26 | |
| M27 | 自动编排 orchestrator | [design](M27-自动编排orchestrator-design.md) | [review](M27-自动编排orchestrator-review.md) | ✅ m27 | M27 后备选 [清单](备选清单-post-M27-backlog.md) |
| M28 | 架构重组 | [design](M28-架构重组-design.md) | [review](M28-架构重组-review.md) | — | 巨型文件拆分（split-audit 门禁） |
| M29 | 版本与追溯 | [design](M29-版本与追溯-design.md) | [review](M29-版本与追溯-review.md) | ✅ m29 | |
| M30 | 对话式一句话成片 | [design](M30-对话式一句话成片-design.md) | — | ✅ m30 | |
| M31 | 对话式参考输入 | [design](M31-对话式参考输入-design.md) | — | ✅ m31 | |
| M32 | 智能默认引擎基建 | [design](M32-智能默认引擎基建-design.md) | — | ✅ m32 | M32–M39 见 [纲领](纲领-M32-M39平台智能化-charter.md) |
| M33 | AI 配置智能化 | [design](M33-AI配置智能化-design.md) | — | ✅ m33 | 含 M33.1 极简零重构（速览内） |
| M34 | 模板与运行入参自动化 | [design](M34-模板与运行入参自动化-design.md) | — | ✅ m34 | |
| M35 | 创作流程自动化 | [design](M35-创作流程自动化-design.md) | — | ✅ m35 | |
| M36 | 运营配置自动化 | [design](M36-运营配置自动化-design.md) | — | ✅ m36 | |
| M37 | 收尾与回归 | [design](M37-收尾与回归-design.md) | — | ✅ m37 | 路线图收官 |
| M38 | 扩展参数结构化与默认自动化 | ❌ 无独立稿 | — | ✅ m38 | 承接 M32–M37 裸 JSON 债，见纲领 |
| M39 | 扩展参数逐模型能力下沉 | ❌ 无独立稿 | — | ✅ m39 | 承接 M38，见速览 |
| M40 | 轻松创作确认才立项 | [design](M40-轻松创作确认才立项-design.md) | — | ✅ m40 | |
| M41 | 轻松创作第一批（进度投影/预览/带素材） | ❌ 无独立稿 | — | ✅ m41 | 补录项，见速览 |
| M42 | 轻松创作第二批（审阅暂停/候选/局部返修） | ❌ 无独立稿 | — | ✅ m42 | 补录项 |
| M43 | 轻松创作第三批（画质/逐镜参考/跨轮合并） | ❌ 无独立稿 | — | ✅ m43 | 补录项 |
| M44 | 对白模式（多角色/原生引擎/严格 ASR） | ❌ 无独立稿 | — | ✅ m44 | 补录项；恢复层见 probes/m44 |
| M45 | 轻松创作第四批（品牌贯通/水印片头尾） | ❌ 无独立稿 | — | ✅ m45 | 补录项 |
| M46 | 轻松创作第五批（角色/风格软提示注入） | ❌ 无独立稿 | — | 🔻 m46 已退场 | 补录项；软提示与两条绑定写侧都无生产者，符号消失由 m45 负向针看守 |
| M47 | 免 ASR 核验对白执行链（路 B） | 🔶 见专题 [精确返修-字幕](精确返修-字幕-design.md) | — | ✅ m47 | 精确返修首切片 |
| M48 | 统一取消/续跑/预算执行保障 | ❌ 无独立稿 | — | ✅ m48 | 审计 F02/F03/F06 |
| M49 | 计费与幂等深化 | ❌ 无独立稿 | — | ✅ m49 | 审计修复 G1–G4 |
| M50 | 剪辑工程交换导出（FCPXML/EDL/OTIO） | 🔶 见专题 [交付包认证](第五期-交付包认证-design.md) | — | ✅ m50 | 认证/返修专题 |
| M51 | 批次与运行删除（记录级清理） | 🔶 见专题 [统一QC面板](第四期-统一QC面板-design.md) | — | ✅ m51 | |
| M52 | 全局素材池 | ❌ 无独立稿 | — | ✅ m52 | |
| M53 | 素材混剪成片 | [photo-montage-spec.md](photo-montage-spec.md) | — | ✅ m53 | |
| M54 | 智能混剪增强 | [montage-ai-spec.md](montage-ai-spec.md) | — | ✅ m54 | |
| M55 | 本地全类型模型接入 | [local-model-integration-spec.md](local-model-integration-spec.md) | — | ✅ m55 | 用户向指南 [../local-zero-code-wiring.md](../local-zero-code-wiring.md) |
| M56 | 轻松创作「毕业通道」（升级专业成片/连载立项） | [M56-轻松创作毕业通道-design.md](M56-轻松创作毕业通道-design.md) | — | ✅ m56 | 立项误编 M48 已修正（与已交付冲突）；另有 M59/M60 立项队列（M59/M60 均已实施） |
| M57 | 轻松创作智能载体路由（方向建议） | — | — | — | **已退场**：`route-hint.ts` 服务端派生建议与其探针 `probe-m57.ts`、前端建议条 `CreationRouteHint.vue` 一并随旧版轻松创作批准链删除（原 LLM 注入方案早被改为确定性派生），故设计稿与结论稿同步清理、不再留可达入口。该语义由新决策契约承接：`apps/server/src/services/creation-chat/agent/decision-schema.ts` 的「能力边界外的升级建议」字段（非阻断提示，目标模板 + 理由）。见 [../testing.md](../testing.md)「真机冒烟入口的去处」 |
| M58 | 轻松创作参考反推交付 | [M58-轻松创作参考反推交付-design.md](M58-轻松创作参考反推交付-design.md) | — | ✅ m58 | 已实施（2b 解析产物进 plan+planHash 可检视；2a 反推分镜初稿作规划蓝本，机制修正见 spec §零）；图片反推补口已实施（对话内参考图多模态反推；产物随消息 payload 在对话流直接渲染，plan/clarify 皆可见，见 §零.5–零.6） |
| M59 | 轻松创作时长上限放宽 | [M59-轻松创作时长上限放宽-design.md](M59-轻松创作时长上限放宽-design.md) | — | ✅ m59 | 已实施（有节制放宽 60→90s/12→16 镜/36→48 句，五处写死点收敛真源常数，单镜 1–15s 不动，机制修正见 spec §零） |
| M60 | 短剧商业化结构设计 | [M60-短剧商业化结构设计-design.md](M60-短剧商业化结构设计-design.md) | — | ✅ m60 | 已实施（series-setup v4 新增 monetize 步产 monetization-json + 四提示词注入；卡点=剧情设计思路，真实付费由发布平台决定，见 spec 定位澄清） |
| M61 | 混剪开场标题智能编排与标题字卡（三期一体） | [M61-混剪标题智能编排-design.md](M61-混剪标题智能编排-design.md) | [M61-计划](plans/M61-计划.md) | ✅ m61 | 已实施（三期全量 2026-09-30：期1 规则排版+本地字卡零计费 / 期2 LLM 排版+AI 背景卡付费开关 / 期3 多 ASS Style 分层；probe-m61 六节 114 断言 + probe:ci 5488 断言全绿；实测推翻 force_style 仅作用 Default 假设；承接 M53/M54 混剪线） |
| M62 | 轻松创作路由信号扩展（小说改编→`novel-adapt` / 素材拼片→`photo-montage`） | — | — | — | **已退场**：本项只是上一条载体路由器的信号表增量，宿主模块 `route-hint.ts` 与其探针 `probe-m62.ts` 均已随旧版轻松创作批准链删除，设计稿与开工计划表一并清理（两个专业模板真源本身仍在位，出口改由对话工作区的决策契约给）。原验收快照保留在 [../acceptance.md](../acceptance.md) 的 M62 节，该节已注记退场 |
| M63 | 轻松创作 Agent 化（智能调度 + 多角色编队 + 动态面板） | [M63-轻松创作Agent化-design.md](M63-轻松创作Agent化-design.md) | — | ✅ m63 | 已实施（采纳「注册制角色 + 智能编队」混合模型）：四模式决策契约（easy 逐字零回归 + template/chain/synth 新执行形态）/ 3 形回复联合（reply-schema 打断 ESM TDZ）/ 4 角色注册表 + 归一可见不静默 / 服务端权威模板目录 + 漂移作废 / synth 临时模板全量过校验器（仿制 key·conversation·随会话回收）/ sideCards 服务端决策驱动动态卡片 + 前端注册表渲染 / 文案改名智能创作。creation_sessions +4 列·creation_messages +agentRole（ensureColumn 0 迁移）；probe-m63 五节 52 断言全绿（首跑捕获并修复归一后置留痕丢痕缺陷）|
| M64 | 智能创作 Agent 收口遗留专项（M63 交付后代码实态审计） | [M64-智能创作Agent收口遗留-design.md](M64-智能创作Agent收口遗留-design.md) | — | ✅ m64 | 已实施收口（2026-10-19，切片 a192b37/ec4272f/a7a71be）：G2+G3 confirmRoute 三形态/synth 生命周期 GC 运行探针（probe-m64 confirm+synth-gc 24 断言首跑即过，证执行链端到端可用无缺陷）/ G1 chain 段间对话内批准闭环（抽验修正 autoAdvance=0→paused 假设实为保持 active；advanceToNextSegment 逐字迁出+requestNextSegment 单段推进·settle 钩子回写 chain-await 留痕·chainAwaiting 纯读投影卡·advance-chain 端点·ChainAwaitingCard/use-creation-chain；probe-m64 chain-await 7 断言）/ G4 三个 >800 行为零变更拆分（seed-learning→4 模块 DAG / CanvasBoard+board 抽 scoped CSS 外置）→ **m26 split-audit 首次归零 + 全仓 pnpm ci:check 首次端到端 65 探针 5656 断言全绿**。红线守住：不触碰 easy、复用 M27 不重写、纯加法、0 新付费面 |
| M65 | 智能创作图片反推决策契约收口（用户实弹目检暴露的 M63 缺口） | [M65-智能创作图片反推决策契约收口-design.md](M65-智能创作图片反推决策契约收口-design.md) | — | ✅ m64（reverse-fallback 节） | 已实施收口（2026-10-19）：用户实弹「风格参考图+反推图片提示词」返「规划结果不符合结构契约」红字，击穿 M63/M64「验证到探针层、未做实弹目检」边界。根因（代码级坐实）：Agent 强制一次产 clarify/plan/route 三形，反推诉求模型直答散文非 JSON → parseAgentReply catch{} 吞因判死，而 compileReferenceContext 已产 imageAnalyses 在解析下游被连带丢弃。收口：parseAgentReply catch 捕获真实原因落服务端日志（可见不静默=对开发者可见）/ 纯图片反推 fallback（反推措辞+有 imageAnalyses+invalid_plan 三条件同时成立时不判死、透出已反推交付物，前端 payload.imageAnalysis 既有渲染零改动；判定/落库抽 shouldDeliverReverseFallback/persistReverseFallback 可测单元）。probe-m64 新增 reverse-fallback 12 断言（首跑即捕获真因 JSON 非纯）/ 全仓 ci:check 65 探针 5668 断言全绿。红线：不触 easy、纯加法、0 新付费面；未改 clarify.questions.min(1) 老约束（M63 前即存） |

| M66 | AIGC 合规标识（GB 45438-2025：隐式元数据恒写 + 显式角标 + 发布包声明） | [design](M66-AIGC合规标识-design.md) | — | ✅ m66（另有 m66-canvas-snap） | 已实施（2026-10-27）。遗留按设计稿自述：创作画布 compose 未接线、历史存量工作区原件不回溯打标、多画幅 A 路径重编码会丢容器级隐式元数据 |
| M67 | 平台数据导入回灌（xlsx/CSV 列映射 → 发布记录） | [design](M67-平台数据导入回灌-design.md) | — | ✅ m67（另有 m67-api-contract） | 已实施（2026-10-27）。限制按设计稿自述：合并单元格不展开、多 sheet 只读首张、BIFF 老 xls 明确报错、URL 仅精确相等匹配、不做列自动推断 |
| M68 | 数字人口播供应商通道（图 + 音频驱动） | [design](M68-数字人口播供应商通道-design.md) | — | — | **设计定稿后持续暂缓**（2026-10-27 定稿，无实施、无探针）；审片问题单与跨集连续性两稿都登记「M68 继续暂缓」。设计稿抬头声明的执行计划 `plans/M68-计划.md` **从未落盘**，需要开工时按新立项补 |
| M69 | 审片问题单与返修复检（findings 状态机 + 复检证据快照） | [design](M69-审片问题单与返修复检-design.md) | — | ✅ m69 | 已实施（2026-10-28），计划表 [plans/M69-计划.md](plans/M69-计划.md)。遗留按设计稿自述：时间窗在新成片位移时不重映射、主观画质听感仍需人看片 |
| M70 | 跨集剧情连续性台账 | [design](M70-跨集剧情连续性-design.md) | — | ✅ m70 | 归档戳 2026-10-29 写「待用户书面审阅、尚未开始实施」，属起草当时快照；后续 [plans/M70-计划.md](plans/M70-计划.md) 与该期探针都在册，交付口径以活文档为准 |
| M71 | 质量基线（quality_scores）与 M70 缺口收尾 | [design](M71-质量基线与缺口收尾-design.md) | — | ✅ m71 | **口径冲突如实记**：设计稿抬头写「待审核」（2026-11-02），而 [路线图](路线图-roadmap.md) 的 M71 节已按「交付」登记、探针与 [plans/M71-计划.md](plans/M71-计划.md) 均在位 |
| M72 | 定向返修闭环（问题报告 → 批准 → 定向重跑 → 复检） | [design](M72-定向返修闭环-design.md) | — | ✅ m72 | 同上一条口径冲突：设计稿抬头「待审核」，路线图册与 [plans/M72-计划.md](plans/M72-计划.md)、`probe-m72.ts` 在册 |
| M73 | 多阶段质量检查（分阶段 checker 与门禁） | [design](M73-多阶段质量检查-design.md) | — | ✅ m73 | 同上一条口径冲突：设计稿抬头「待审核」，路线图册与 [plans/M73-计划.md](plans/M73-计划.md)、`probe-m73.ts` 在册 |
| M74 | 角色一致性工程化（逐角色一致性评价） | [design](M74-角色一致性工程化-design.md) | — | ✅ m74 | 已交付（2026-11-04，见设计稿抬头与路线图册），计划表 [plans/M74-计划.md](plans/M74-计划.md)。已登记的未合并口径：运行级 0–1 与逐角色 0–10 两套量表并存 |
| M75 | 轻松创作对话工作区（一次性出片器重写为持续对话工作区） | [design](M75-轻松创作对话工作区-design.md) | — | ✅ workspace | 归档戳 2026-12-24 · **实现真源存档，勿删勿移**。注意探针编号与本稿不同题：该稿回链的是 `probe-workspace.ts`；`probe-m75.ts` 锁的是「实体名归一 + 链重跑丢参数」两枚真实缺陷 |
| M76 | 反推结果复用（反推参考包 `purpose=reverse_pack`） | ❌ 无独立稿 | — | — | 从未写设计稿；探针 `probe-m76.ts` 已随旧版轻松创作批准链退场批次删除（功能面 `routes/creation-chat.ts` 与前端 `lib/format.ts` 仍在册）。见 [../testing.md](../testing.md) |
| M77 | 「一句话任务」解析成结构化 run 入参（只解析不执行） | ❌ 无独立稿 | — | ✅ m77 | 补录项，判据以 `probe-m77.ts` 头注为准 |
| M78 | 配音实例择优与性别注入链路 | ❌ 无独立稿 | — | ✅ m78 | 补录项，判据以 `probe-m78.ts` 头注为准 |
| M79 | 删除归属护栏（run / 项目 purge / 批次） | ❌ 无独立稿 | — | ✅ m79 | 补录项，判据以 `probe-m79.ts` 头注为准 |
| M80 | 型号退场显式化 | ❌ 无独立稿 | — | ✅ m80 | 补录项，判据以 `probe-m80.ts` 头注为准 |
| M81 | 画布重构（项目生产画布 × 四阶段） | [design](M81-画布重构-design.md) | — | — | 归档戳 2026-12-24 · 设计冻结，**待实施** |
| M82 | 3D 导演台（3D 预演与机位） | [design](M82-3D导演台-design.md) | — | ✅ m82 | 归档戳 2026-12-24 · 已实施：舞台文档 CRUD / 渲染图登记 / `kind='model'` GLB 上传（`probe-m82`）；Web 端舞台列表 + Three.js 编辑器（摆位 / 布光与阴影 / 多机位 / 画幅切换与机位取景框 / 拍照出图 / 撤销重做与快捷键）；独立入口挂项目详情页，渲染图进资产库「图片」分类 |
| M83 | 多轨剪辑器（自由时间轴与多轨渲染） | [design](M83-多轨剪辑器-design.md) | — | ✅ m83 | 归档戳 2026-12-24 · 已实施：`edit_documents` 表 + 版本化文档契约（帧对齐 / 同轨不重叠）、乐观并发保存、运行时间轴导入、多轨 ffmpeg 渲染（叠加 / 转场 / 字幕 / 混音）与 FCPXML/EDL/OTIO 导出（`probe-m83`）；Web 端剪辑文档列表 + 时间轴编辑器（标尺 / 播放头 / 缩放、拖拽 / 裁剪 / 吸附、拆分 / 删除 / 复制粘贴、撤销重做、多轨预览、渲染与导出）；独立入口挂项目详情页 |

> 编号空洞与读法说明：M68/M76/M81 无探针属**设计冻结或持续暂缓**，不是缺失验证；M77–M80 无设计稿，属补录项，判据在各自探针头注。上层活文档的衔接面各有边界——`docs/milestones.md` 的能力速览写到 M65 为止，[路线图](路线图-roadmap.md) 的立项叙述写到 M74 为止，M75 与 M81–M83 的现状只在本目录对应设计稿的抬头（归档戳 2026-12-24）。

> 图例：✅ 有 / ❌ 无独立文档 / 🔶 走并行编号专题（见下）/ — 无此项。探针列 `mNN` 指 `apps/server/scripts/probe-mNN.ts`。

## 并行编号：分期返修与质量审计专题

这几份**不是 M 号**，而是一套「第一期~第五期 + 精确返修切片」的审计/返修专题（曾与 M 主线并行推进，是"对不上"感的来源之一）。当前对应关系以各文档抬头为准：

| 文档 | 主题 | 配套计划 | 关联里程碑（速览） |
|---|---|---|---|
| [第一期-生产基线-design.md](第一期-生产基线-design.md) | 真实生产基线与证据口径 | — | 质量审计基线 |
| [精确返修-字幕-design.md](精确返修-字幕-design.md) | 字幕修订闭环 | — | M47 |
| [精确返修-合成输入-design.md](精确返修-合成输入-design.md) | 合成配置本地返修 | [计划](plans/精确返修-合成输入-计划.md) | M48 |
| [精确返修-镜头时长-design.md](精确返修-镜头时长-design.md) | 镜头时长本地返修（轻档） | [计划](plans/精确返修-镜头时长-计划.md) | M48 |
| [第四期-统一QC面板-design.md](第四期-统一QC面板-design.md) | 成片质量只读核验面板 | [计划](plans/第四期-统一QC面板-计划.md) | M50 邻近 |
| [第五期-交付包认证-design.md](第五期-交付包认证-design.md) | 交付包结构/兼容认证 | [计划](plans/第五期-交付包认证-计划.md) | M50 |

## 专题设计与落地记（无 M 号）

这些稿子按主题而非里程碑编号立项，探针回链多落在 `probe-workspace.ts` / 门禁脚本上，不在上表内：

| 文档 | 类型 | 主题与状态口径 |
|---|---|---|
| [断点续跑就地继续-design.md](断点续跑就地继续-design.md) | 设计（2026-11-09） | 续跑改为**在原 run 内继续**（成功步与产物保留、失败步重置）；配套 [plans/断点续跑就地继续-计划.md](plans/断点续跑就地继续-计划.md)。现行语义以 [../acceptance.md](../acceptance.md) 抬头的「当前续跑语义」为准 |
| [轻松创作配乐-design.md](轻松创作配乐-design.md) | 设计（已批准 2026-11-09） | BGM 三档 + 工作台绑定面诚实性；计划 [plans/轻松创作配乐-计划.md](plans/轻松创作配乐-计划.md)；验收 [轻松创作配乐-验收报告.md](轻松创作配乐-验收报告.md) |
| [轻松创作自愈诊断与收口-design.md](轻松创作自愈诊断与收口-design.md) | 设计（2026-12-12） | 自愈环的诊断可见性与收口面（含预算、连续性 run 绑定、agent 路由提示词） |
| [架构整改-依赖方向-落地记.md](架构整改-依赖方向-落地记.md) | 落地记（2026-11-20） | 管线依赖方向倒置整改；含 action 派发五切片（图像/字幕/TTS/视频/合成）的逐片结论——五份开工计划表随交付清理（结论已逐片收录本记），本枚的开工计划表迁至 [plans/架构整改-依赖方向-计划.md](plans/架构整改-依赖方向-计划.md) |
| [canvas-chain-frozen-subset.md](canvas-chain-frozen-subset.md) | 落地记（2026-12-01） | 画布链冻结子集的决策与执行 |
| [schema-single-source-closeout.md](schema-single-source-closeout.md) | 落地记（2026-12-01） | schema 单一真源增量收口；被 [db-migration-rebaseline-spec.md](db-migration-rebaseline-spec.md) 的「后续状态」抬头回链 |
| [issue-lifecycle-layering-closeout.md](issue-lifecycle-layering-closeout.md) | 落地记（2026-12-01） | 问题生命周期分层 |
| [界面文案不说内部键-落地记.md](界面文案不说内部键-落地记.md) | 落地记（2026-12-19 起多枚追加） | UI 文案不再暴露内部键；每枚单独成枚，取证镜像在用户目录 worklog，不在仓库内 |
| [3D导演台-二轮增强-落地记.md](3D导演台-二轮增强-落地记.md) | 落地记（2026-12-30） | 对标即梦导演台的静态台面补强：镜头预览小窗、角色名称浮标、左侧图标竖栏四页签（角色 / 物体 / 图片 / 机位；角色「我的」只列导入角色资源，机位页为封面预设卡网格，已添加角色 / 机位只在对象面板；动作库移入「预设动作姿势」弹窗）、右侧「对象 + 属性」双面板（对象树含注视点、显隐与锁定按钮；属性表单含对象 / 姿势页签、三轴带单位输入、颜色十六进制与重置、不透明度、姿势七部位角度调整与视口骨架叠加层、灯光角度 / 仰角 / 阴影、曝光与地面不透明度）、角色预设 / 模型素材库、环境预设、重置视角、舞台复制；舞台文档 doc 契约仅增量带默认值字段（不透明度 / 显隐 / 锁定 / 姿势角度 / 曝光 / 阴影），无表结构与路由变更 |

## 验收 / 评审 / 台账快照（2026-12-25 迁入留档）

按目录约定从 `docs/` 上层与 `docs/superpowers/` 迁来的一次性记录，正文一律不回改（旧路径读法见下方约定）：

| 文档 | 原位置 | 内容与现行落点 |
|---|---|---|
| [配音声线具式化-验收报告.md](配音声线具式化-验收报告.md) | `docs/test-report.md` | 历轮验收报告（只追加）；正文里的 `docs/test-report.md` 自指即本文件 |
| [自主Agent线-R16评审.md](自主Agent线-R16评审.md) | `docs/review/2026-12-14-autonomy-line.md` | 自主 Agent 线 R16 评审；`docs/review/` 目录已随之撤销 |
| [2026-12-11-v0.4.0-freeze-checklist.md](2026-12-11-v0.4.0-freeze-checklist.md) | `docs/analysis/` | v0.4.0 冻结基线清单与版本可见性验收 |
| [2026-12-18-prompt-optimization-ledger.md](2026-12-18-prompt-optimization-ledger.md) | `docs/analysis/` | 提示词第一批优化台账 |
| [2026-12-17-chain-executability-design.md](2026-12-17-chain-executability-design.md) | `docs/superpowers/specs/` | 链路可执行性（单一真源 + 能力选型 + 统一预检），触发点是 Run 159 的 motion 全败 |
| [2026-12-17-easy-template-retirement.md](2026-12-17-easy-template-retirement.md) | `docs/superpowers/specs/` | 旧版轻松创作 easy-* 模板与确认链退场设计定稿 |

> 迁移动因与收口结果：`docs/superpowers/` 是历史上不合规的起草落点，本目录已把它**整目录收干净**。`specs/` 两份迁来（见上表）；`plans/` 十五份全部处置——五份 action 派发切片计划（图像/字幕/TTS/视频/合成）的结论已逐片收录 [架构整改-依赖方向-落地记.md](架构整改-依赖方向-落地记.md) 后随交付清理，三份（画布链冻结子集 / 问题生命周期分层 / schema 单一真源收口）与本目录同名落地记内容重叠、外部回链实际指向 records 那份故清掉副本，其余七份迁入：M71–M74 四份与断点续跑一份改名为 `plans/` 内的专题计划，零回链的 `2026-11-20-pipeline-dependency-inversion.md` 迁为 [plans/架构整改-依赖方向-计划.md](plans/架构整改-依赖方向-计划.md)，配乐计划迁为 [plans/轻松创作配乐-计划.md](plans/轻松创作配乐-计划.md) 并同步改掉验收/速览/验收报告三处回链。仓库内不再有指向 `docs/superpowers/…` 的活引用；上表各件正文里的旧路径仍按「历史路径读法」保留为起草当时原文。

## 纲领 / 路线图 / 备选清单（跨期战略文档）

| 文档 | 覆盖 | 内容 |
|---|---|---|
| [路线图-roadmap.md](路线图-roadmap.md) | L0 北极星 | 产品路线图（收入排序） |
| [纲领-M19-M27-charter.md](纲领-M19-M27-charter.md) | M19–M27 | 全量立项纲领（M18 后缺口清零） |
| [纲领-M32-M39平台智能化-charter.md](纲领-M32-M39平台智能化-charter.md) | M32–M39 | 平台智能化改造（决策权移交）立项纲领 |
| [备选清单-post-M27-backlog.md](备选清单-post-M27-backlog.md) | M27 后 | Toonflow 对比沉淀的提升清单 |

## 其他设计留档

| 文档 | 主题 |
|---|---|
| [db-migration-rebaseline-spec.md](db-migration-rebaseline-spec.md) | M1 审计整改：DB 迁移体系 re-baseline 取证与裁定（已执行） |
| [bgm-library-spec.md](bgm-library-spec.md) | 正版曲库入库标签规范 |

## 目录约定

- **归档戳**：2026-09-30 起，本目录每份稿标题下方有一行「归档戳」标注身份（实现真源存档 / 战略活条目 / 已交付决策留痕），用于区分历史快照与待办；戳是元数据标记，正文仍落笔冻结不回改。**被探针/验收文档引用的稿（戳为「实现真源存档」者）勿删勿移**，删除会断 `probe-mNN` 与 `acceptance.md` 的回链。
- **新增入口**：新里程碑设计/评审稿直接写本目录，命名 `M{编号}-{中文主题}-{design|review}.md`；实施计划入 `plans/`（`M{编号}-计划.md`）。**禁止**放 `docs/` 上层或到仓库外起草。
- **落笔即冻结**：本目录是历史决策快照，不回改正文；现状以活文档 + [milestones.md](../milestones.md) 为准。
- **历史路径读法**：早期迁入稿正文里残留的 `docs/superpowers/specs/…`、`docs/test-report.md`、`docs/review/…`、`file:///d:/work/AI/…` 是**起草当时的原文**，属快照不回改（迁入件的现位置写在它自己的「后续状态」抬头里）；文件实际都已在本目录（仓库外那份 `d:\work\AI\docs` 已由用户删除，仓库为唯一家）。
- **活文档禁止外指**：`milestones.md`/`acceptance.md`/代码注释一律指向 `docs/records/…` 仓库内可达路径，不得出现仓库外/superpowers 路径（对 Gitee 读者不可达）。
