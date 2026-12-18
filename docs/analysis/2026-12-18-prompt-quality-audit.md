# 现有 61 份提示词质量审计与优化方案

- 日期：2026-12-18
- 范围：`workspace/prompts/*.md`（57 份）+ `workspace/prompts/roles/*.md`（4 份），合计 **61 份**
- 本阶段产出：只做调研与方案；**未修改 `workspace/prompts/` 下任何文件**，未 commit/push
- 状态：无阻塞。审计结论与工作树状态已按当前 HEAD `deb8938` 核对

## 0. 结论摘要

1. **61 份文件按用途五类**：核心创作 25、分析提取 17、转换适配 11、路由/角色 5（含 4 份角色人设）、辅助/结构化 3；分类与调用方见 §1。
2. **不可破坏契约集中在 8 个探针/校验面**：`probe-m61`（56 份内置清单、文件存在、`title-style`/`title-card-bg` 字面量）、`probe-m60`（5 份提示词的多组字面量）、`probe-m59`（`creation-plan` 区间字面量，且禁 `30–60`）、`probe-m58`（`video-storyboard` 含 `storyboard|分镜`）、`probe-m24`（`adapt-text` 含 `target_lang`）、`probe-m13`（`style-extract` 含「画风」、`entity-polish` 含「润色」）、`probe-compliance-coverage`（`compliance-review` 首个 `category` 枚举与 `workspace/compliance/words.txt` 的 28 个类别双向相等）、`probe-m9`（5 份小说链提示词存在性）。另有一组代码解析契约（`ai-text` 的 `===== 输入资料 =====` / `--- key ---` 分段与 `validateTextOutput` 的 9 种 `output_format`）见 §2。
3. **最高价值的真实质量缺陷**（均有行号证据，详见 §4）：
   - `creation-plan.md:9` 仍写「提醒确认后才制作」，与 `agent-route.md` 已切换的「plan 直执行、不再人工确认」相冲突；
   - `storyboard-ep.md:9/43` 场景名权威源自相矛盾（sets 档案 vs 设定包场景卡）；`:41/45/51` 说话人切换切镜与每场 1–3 镜、12–20 镜存在张力；
   - `storyboard-narrative.md:53/55` 「硬规则违反即不合格」与「景别不足只披露、不改镜头」互斥；
   - `title-style.md:9` 可读性自查公式漏乘画布高、忽略双行预算，且 `size_pct` 定义在 `:17`；
   - `match-shots.md:31/34/37` 要求整段照抄含发型与服装的固定英文块，又要求有底图时不要另写发型或衣服；
   - `script-audit.md:52` 强度 7/8 档无锚点标准、`:54-59` 季演进验收未给「单集/无季设计」的 N/A 规则；
   - `publish-note.md:47` 要求对照 `material`，但 `article-clip.yaml:135-140` / `note-clip.yaml:127-132` 的 publish 步不传 `material`；
   - `char-profile.md:7-8` 把系列设定包说成在 `setting`，而 `series-setup.yaml:103-105` 实际把 `write_series` 产出放在 `script` 槽位（`set-profile.md:7` 已明说双语义，属于兄弟提示词不同步）；
   - `inline-note.md:29` 要求与封面 `style_tail` 同系，但模板只传 `draft + image_count`（`article-clip.yaml:101-103`），拿不到封面提示词；
   - `monetize-structure.md:19-20/55` 免费窗口与 `paywall_candidate` 互为前提形成循环；`:13` 写「与 `episodes.length` 严格一致」，输入 `episodes` 并非数组；
   - `script-ep.md:37` / `adapt-script.md:17` 的 R15 只列四类名称不给禁用示例或替换正例，模型无法操作化自检；
   - `lines-cast.md:30/47` 与 `lines-cast-ep.md:37/55` 「可按近义口语替换」与「基调词不脱离本表」矛盾；
   - `cover-talking.md:18/29` 「≤12 字」与 B 站「10–14 字」冲突；
   - `match-brief.md:31/34` 关键必含项「自我抵押」无定义，四步名「主队虽却／客队虽但」语义残缺；
   - `plan-video.md:35` 错字「断新危机征兆」，`:58/89` 两份逐集表无一致性约束；
   - `series-setup.md:72` 「六要素全给」与 §三 对非反派只有五项冲突，§二/§七 无一致性约束且缺输出前自检；
   - `review-data.md:20` 「收藏或转发」在两者并存时的口径不明，`:21-22` 主指标与分位排名基准不同未说明。
4. **外部借鉴**：实际联网检索到 3 个权威来源（OpenAI Help 直抓成功、Anthropic 直抓成功、Google Gemini 官方页经搜索索引命中；详见 §3），提炼 5 条可迁移原则并映射到具体文件；不照搬与现有 JSON 契约/探针冲突的模板。
5. **分两批**：第一批 `prompt-core` 覆盖 25 份核心创作类，建议 7 份高优先级、8 份中优先级、5 份低优先级、5 份不改；第二批 `prompt-support` 覆盖 36 份，建议 3 份高优先级、8 份中优先级、3 份低优先级、22 份不改。逐文件改法、风险与不可动契约见 §5。
6. **不改清单**：`cover-note`、`set-profile`、`set-ref-prompts`、`title-card-bg`、`draft-note`、`compliance-review`、`continuity-extract`、`adapt-text`、`video-storyboard`、`lines-timing`、`translate-lines`、`translate-text`、`style-extract`、`entity-polish`、`image-analyze`、`video-analyze`、`chapter-events`、`plan-episodes`、`restock-topics`、`match-research`、`match-overlays`、`memory-summary`、`agent-route` 及 4 份角色人设等，理由分列「质量已达标」「改动收益不抵风险」「探针/契约脆弱」。

## 1. 清点与分类（61 = 57 + 4）

### 1.1 数量核对

- `workspace/prompts/*.md`：57 份（`find workspace/prompts -maxdepth 1 -name '*.md' | wc -l` = 57）
- `workspace/prompts/roles/*.md`：4 份（`operator.md`、`planner.md`、`screenwriter.md`、`storyboard.md`）
- 合计 **57 + 4 = 61**。
- 内置清单 `BUILTIN_PROMPT_NAMES` 为 56 份：61 − 56 = 5，正是 `match-brief.md`、`match-lines.md`、`match-overlays.md`、`match-research.md`、`match-shots.md`（`match-*.md` 5 份不在内置清单，属现状，不改；`probe-m61.ts:249` 断言 `size === 56`）。
- 61 份全部被 git 跟踪（`git ls-files workspace/prompts | wc -l` = 61），因此 `probes/m70-m74` 的 `git ls-files` 复制逻辑会覆盖它们。

### 1.2 分类与调用方（每份均列出）

调用方说明：`模板 X` 表示 YAML 模板的 `prompt_tpl` 引用；`代码` 表示 `loadPromptTemplate` 或服务直读；`探针/校验` 表示仅脚本级引用。

#### A. 核心创作类（25 份）

| 文件 | 主要调用方（模板 / 代码 / 探针） |
|---|---|
| `script-ep.md` | 模板 `mengbao-episode::write_script`；探针 m60（内容断言）、m61（内置存在） |
| `adapt-script.md` | 模板 `novel-adapt::adapt_script`；探针 m9（存在性） |
| `storyboard-ep.md` | 模板 `mengbao-episode::make_storyboard`；探针 m60（内容断言） |
| `storyboard-narrative.md` | 模板 `mengbao-episode::storyboard_narrative` |
| `plan-video.md` | 模板 `video-plan::plan` |
| `series-setup.md` | 模板 `series-setup::write_series`；探针 m60（内容断言） |
| `creation-plan.md` | 仅 `builtin-assets.ts` 与探针 m59/m60 引用；未发现 `loadPromptTemplate('creation-plan.md')` 运行期调用点（方案契约由 `contract.ts` 独立实现） |
| `quick-script.md` | 模板 `quick-video::draft` |
| `draft-note.md` | 模板 `note-clip::draft` |
| `draft-talking.md` | 模板 `talking-clip::draft` |
| `article-draft.md` | 模板 `article-clip::draft` |
| `match-brief.md` | 模板 `match-day-brief::brief`（非内置） |
| `cover-note.md` | 模板 `article-clip::cover_prompt`、`note-clip::cover_prompt` |
| `cover-talking.md` | 模板 `quick-video::cover_prompt`、`talking-clip::cover_prompt`；探针 probe-asset-origin（内置不可改删夹具） |
| `inline-note.md` | 模板 `article-clip::inline_prompts`、`note-clip::inline_prompts` |
| `publish-note.md` | 模板 `article-clip::publish`、`note-clip::publish` |
| `image-copy.md` | 模板 `image-reverse::copy` |
| `video-copy.md` | 模板 `video-reverse::copy` |
| `topic-radar.md` | 模板 `topic-radar::generate` |
| `monetize-structure.md` | 模板 `series-setup::monetize`；探针 m60（内容断言）、m8（模板参数断言） |
| `char-profile.md` | 模板 `mengbao-episode::char_profile`、`series-setup::char_profile` |
| `set-profile.md` | 模板 `mengbao-episode::set_profile`、`series-setup::set_profile` |
| `ref-prompts.md` | 模板 `mengbao-episode::ref_prompts`、`series-setup::ref_prompts` |
| `set-ref-prompts.md` | 模板 `mengbao-episode::set_ref_prompts`、`series-setup::set_ref_prompts` |
| `title-card-bg.md` | 模板 `photo-montage::card_bg`；探针 m61（内容断言） |

#### B. 分析提取类（17 份）

| 文件 | 主要调用方 |
|---|---|
| `script-audit.md` | 模板 `mengbao-episode::script_review` |
| `edit-audit.md` | 模板 `mengbao-episode::edit_audit` |
| `adapt-audit.md` | 模板 `novel-audit::audit`；代码 `pipeline/actions/adapt-audit.ts`（默认 `prompt_tpl`） |
| `chapter-events.md` | 模板 `novel-adapt::extract_events`；探针 m9（存在性） |
| `event-graph.md` | 模板 `novel-adapt::merge_events`；探针 m9（存在性） |
| `plan-episodes.md` | 模板 `novel-adapt::plan_episodes`；探针 m9（存在性） |
| `style-extract.md` | 代码 `services/style-preset.ts`；探针 m13（含「画风」+复制读取） |
| `eval-consistency.md` | 代码 `services/eval-service.ts`（`eval.ts` 契约注释） |
| `compliance-review.md` | 代码 `pipeline/actions/compliance-check.ts`（默认 `prompt_tpl`）；探针 probe-compliance-coverage（枚举双向对账） |
| `continuity-extract.md` | 代码 `services/continuity/extract.ts`；探针 m61（内置清单）、m70 fixtures（复制） |
| `image-analyze.md` | 代码 `pipeline/actions/image-analyze.ts` |
| `video-analyze.md` | 代码 `pipeline/actions/video-analyze.ts` |
| `video-storyboard.md` | 模板 `video-reverse::storyboard`；代码 `services/creation-chat/planning.ts`（反推初稿复用）、`refs-analysis.ts`（契约解析）；探针 m58（含 `storyboard|分镜`） |
| `review-data.md` | 模板 `review-restock::review` |
| `restock-topics.md` | 模板 `review-restock::restock` |
| `memory-summary.md` | 代码 `services/memory-summary.ts`、`pipeline/actions/memory-summary.ts` |
| `match-research.md` | 模板 `match-day-brief::research`；代码 `pipeline/actions/research.ts`（默认 `prompt_tpl`，自动联网） |

#### C. 转换适配类（11 份）

| 文件 | 主要调用方 |
|---|---|
| `adapt-text.md` | 模板 `article-clip::adapt`、`note-clip::adapt`、`platform-adapt::adapt`；探针 m24（含 `target_lang`）、m23（夹具模板引用） |
| `adapt-video.md` | 模板 `talking-clip::platform_copy` |
| `entity-polish.md` | 代码 `services/entity-polish.ts`；探针 m13（含「润色」+复制读取） |
| `lines-cast-ep.md` | 模板 `mengbao-episode::cast_lines` |
| `lines-cast.md` | 模板 `quick-video::cast_lines`、`talking-clip::cast_lines` |
| `lines-timing.md` | 模板 `match-day-brief::subtitle`、`mengbao-episode::subtitle`、`quick-video::subtitle`、`talking-clip::subtitle`；代码 `pipeline/actions/subtitle.ts`（默认 `prompt_tpl`） |
| `translate-lines.md` | 代码 `pipeline/actions/subtitle.ts:282` |
| `translate-text.md` | 模板 `translate-export::translate` |
| `match-lines.md` | 模板 `match-day-brief::cast_lines`（非内置） |
| `match-overlays.md` | 模板 `match-day-brief::overlays`（非内置） |
| `match-shots.md` | 模板 `match-day-brief::shots`（非内置） |

#### D. 路由/角色类（5 份）

| 文件 | 主要调用方 |
|---|---|
| `agent-route.md` | 代码 `services/creation-chat/agent-run.ts:34`（system 注入）；探针 m61（内置存在） |
| `roles/planner.md` | 代码 `services/creation-chat/agent/roles.ts`（`ROLE_CARDS`）；探针 m61（内置） |
| `roles/screenwriter.md` | 同上 |
| `roles/storyboard.md` | 同上；探针 m58（人设/路由注入口径相关） |
| `roles/operator.md` | 同上 |

#### E. 辅助/结构化工具类（3 份）

| 文件 | 主要调用方 |
|---|---|
| `canvas-advice.md` | 代码 `services/creation/advice.ts`（`routes/creation.ts` 接口入口） |
| `split-regex.md` | 模板 `novel-adapt::make_split_regex`；探针 m9（存在性） |
| `title-style.md` | 代码 `pipeline/actions/subtitle.ts:608`；探针 m61（内容断言） |

> 说明：`prompt_tpl` 步骤参数校验由 `loader.ts:missingPromptsOf` 负责（缺文件产生 warning），`validate:templates` 会重新体检；各模板的输入槽位（`inputs`）以 `workspace/templates/*.yaml` 为准，§4 中引用输入缺口时均以当前 YAML 行号作证。

## 2. 硬契约与探针耦合（不可破坏清单）

### 2.1 文件级红线

1. **不得新增 / 删除 / 重命名提示词文件**。`probe-m61.ts:249` 断言 `BUILTIN_PROMPT_NAMES.size === 56`；同探针 `:252-253` 断言清单内每份文件真实落盘；`probe-m9.ts:528-532` 断言 5 份小说链提示词存在；`loader.ts` / `validate:templates` 会检查 `prompt_tpl` 引用文件存在。
2. **`match-*.md` 5 份不在内置清单**（`BUILTIN_PROMPT_NAMES` 只含 56 份）；不要把它们补进清单（会破坏 `size === 56`），也不要删/改名。
3. **`workspace/prompts/agent-route.md` 必须保留当前「plan 直执行」内容**（首段「不再经过人工批准确认」、`一、plan`「系统拿到方案后直接进自主循环逐镜制作」、输出示例 `message`「告知系统将按方案直接开始制作」）。审计开始时该文件在工作树有未提交改动；审计过程中 HEAD 进到 `deb8938`，当前文件内容与 HEAD 一致且仍为直执行版本。**不得还原为「人工批准确认 / 提醒确认后才制作」旧文案**；其它无关 dirty 文件不动，不 commit/push。
4. **提示词是运行时直读资源**：`loadPromptTemplate` 每次 `readFileSync(join(PROMPTS_DIR, path))`，无编译产物；修改即生效，但也意味着格式约束（JSON 无围栏、首行正则、首个 `"category"` 枚举等）直接面向模型输出。
5. `check:comments` 只扫描 `apps/server/src`、`apps/server/scripts`、`apps/web/src` 的 `.ts/.vue/.js/.mjs/.cjs`，不扫 Markdown 提示词；但修改提示词文案仍应遵守「不写无法自解释的里程碑/任务号指针」的仓库规则（尤其 `script-ep.md:10` 的 `M60` 建议一并去掉；探针不依赖它）。

### 2.2 探针断言字面量清单（修改时逐条守护）

| 探针 / 校验脚本 | 被断言文件 | 必须保留的字面量 / 结构 | 备注 |
|---|---|---|---|
| `probe-m61.ts:249` | 内置清单 | `BUILTIN_PROMPT_NAMES.size === 56`；`isBuiltinPrompt('title-style.md')`、`isBuiltinPrompt('title-card-bg.md')` | 不能增删内置项 |
| `probe-m61.ts:250` | 内置清单 / 文件 | `agent-route.md`、`roles/planner.md`、`roles/screenwriter.md`、`roles/storyboard.md`、`roles/operator.md`、`continuity-extract.md` 均在清单内；清单内每份 `existsSync` 为真 | 不能改名/删除 |
| `probe-m61.ts:255-256` | `title-style.md` | 含 `"styles"`、`"assign"`、`0.008` | 保留 JSON 示例与取值范围 |
| `probe-m61.ts:257-258` | `title-card-bg.md` | 含 `"shots"`、`card_bg`、`绝不能出现任何文字` | 单镜契约与禁文字铁律 |
| `probe-m60.ts:104-107` | `monetize-structure.md` | 含 `monetization-json`、`ending_cliffhanger`、`发布平台决定`、`paywall_candidate`、`free_episode_range` | 定位纪律与契约字段 |
| `probe-m60.ts:108-110` | `script-ep.md` | 含 `R19`、`商业结构设计.json`、`paywall_candidate` | R19 承接规则 |
| `probe-m60.ts:111-112` | `storyboard-ep.md` | 含 `商业结构落镜`、`opening_hook` | 规则 12 |
| `probe-m60.ts:113-114` | `creation-plan.md` | 含 `开场纪律`、`前 3 秒` | 开场钩子纪律 |
| `probe-m60.ts:115-116` | `series-setup.md` | 含 `商业结构设计`、`ending_cliffhanger` | 下游衔接行 |
| `probe-m60.ts:117` | `builtin-assets.ts` | `BUILTIN_PROMPT_NAMES.has('monetize-structure.md')` | 已登记 |
| `probe-m59.ts:273-282` | `creation-plan.md` | 含 `30–90 秒`、`最多 16 个`、`1–48 项`、`每镜 1–15 秒`；**不得含 `30–60`** | 四写死点与旧区间禁令 |
| `probe-m58.ts:152-154` | `video-storyboard.md` | 含 `storyboard` **或** `分镜`（二者任一） | 建议两句都保留 |
| `probe-m24.ts:337-338` | `adapt-text.md` | 含 `target_lang` | 目标语言语义段 |
| `probe-m13.ts:272` | `style-extract.md` | system 文本含 `画风` | 输出格式与规则保留 |
| `probe-m13.ts:437` | `entity-polish.md` | system 文本含 `润色` | 规则标题保留 |
| `probe-compliance-coverage.ts:29,131-149` | `compliance-review.md` | 文件存在；**首个**匹配 `/"category":\s*"([^"]+)"/` 的 JSON schema 行内，用 `\|` 分隔的类别集合必须与 `workspace/compliance/words.txt` 的 28 个类别**双向相等且数量一致** | 类别顺序可不动更好；不得新增/改名/删类别；不得在该 schema 行之前出现另一个 `"category": "…"` 匹配；`words.txt` 类别为：广告极限词、价格促销、引证资质、广告可识别性、医疗健康、食品保健、化妆品、金融投资、教育培训、房产广告、烟酒、涉政、民族宗教、历史英烈、迷信邪教、暴恐、违禁交易、赌博、色情、低俗、未成年人、歧视偏见、辱骂攻击、隐私信息、引流导流、刷单炒信、商业诋毁、AIGC标识 |
| `probe-m9.ts:528-532` | `split-regex.md`、`chapter-events.md`、`event-graph.md`、`plan-episodes.md`、`adapt-script.md` | 5 份文件存在 | m9 还会把整个 prompts 目录复制到隔离区校验模板引用 |
| `probe-m8.ts:543` / `probe-m23.ts:91` | `monetize-structure.md` / `adapt-text.md` | 模板参数 `prompt_tpl` 指向正确（本表提醒不要改文件名） | 内容无断言 |
| `probe-asset-origin.ts:192-226` | `cover-talking.md` | 作为内置提示词夹具：`isBuiltinPrompt('cover-talking.md') === true`，API 读写删被 409 拒绝 | 文件必须存在且属内置 |
| `probe-m70/71/72/73/74` bootstrap | 全部 61 份 | 通过 `git ls-files -- workspace/prompts` 按工作树内容复制；`m70/fixtures.ts` 额外显式补拷 `continuity-extract.md` | 不要新增未跟踪文件替代既有文件；不要移动路径 |
| 大量探针 `isolatedEnv(..., { bridge: ['prompts'] })` | 全部提示词 | 目录整体拷贝；模板引用文件缺失会在运行期报错 | 保持文件名与模板 `prompt_tpl` 一致 |

### 2.3 代码层输出 / 输入契约（不靠探针显式断言但运行期硬校验）

| 契约面 | 位置 | 约束（提示词不得制造冲突） |
|---|---|---|
| `ai_text` 提示词拼装 | `pipeline/actions/ai-text.ts:76-115,202-230,330-380,615` | 模板文本在前，随后追加 `\n\n===== 输入资料 =====\n`，每个输入段以 `--- {key} / {asset.name} ---` 或 `--- {key} ---` 标出；驳回意见追加 `===== 人工修改意见（必须逐条落实） =====`；连续性路径额外追加 `===== 剧情连续性台账（已批准承接包） =====`。提示词中提到输入名时必须与模板 `inputs` 的 key 一致（如 `prev_script`、`chapter_events`、`script`、`setting`）。system 固定为「你是内容创作流水线的执行引擎…只输出任务要求的内容本体」——提示词自带的「只输出…」与之同向，不能写「输出解释/前言」。 |
| `output_format=storyboard-json` | `pipeline/actions/text-output.ts:10-24` | `JSON.parse(extractJson(content))` 后必须有非空 `shots` 数组，且每项 `image_prompt` 为非空字符串。适用：`storyboard-ep.md`、`cover-note.md`、`cover-talking.md`、`inline-note.md`、`title-card-bg.md`、`ref-prompts.md`、`set-ref-prompts.md`、`video-storyboard.md`、`match-shots.md`。额外 `parseStoryboardDraft`（`refs-analysis.ts:75-103`）要求 `shots[].visual` 非空（缺失该镜被丢弃），`video-storyboard.md` 的 `visual` 是必保字段。 |
| `output_format=lines-json` | `text-output.ts:26-48` | 非空 `lines` 数组；每项 `text` 非空；`est_ms` 若存在必须为正数；可选 `speaker`/`voice_hint`/`emotion_hint` 若存在必须为非空字符串。适用 `lines-cast.md`、`lines-cast-ep.md`、`match-lines.md`。 |
| `output_format=overlay-json` | `text-output.ts:49-65` | 非空数组 `overlays`；每项 `text` 非空；`start`/`end` 为有限数字（秒）。适用 `match-overlays.md`。 |
| `output_format=characters-json` | `text-output.ts:66-92` | 非空 `characters`；每项 `name`、`appearance` 非空字符串；`aliases` 若存在为非空字符串数组；`summary`/`negative`/`voice`/`voice_desc` 若存在为字符串；`ref_prompt` 若存在为字符串或字符串数组。适用 `char-profile.md`。 |
| `output_format=set-json` | `text-output.ts:93-122` | `scenes`/`props` 至少一非空；每项 `name`、`appearance` 非空；`aliases` 非空字符串数组或省略；`summary`/`negative` 若存在为字符串。适用 `set-profile.md`。 |
| `output_format=event-json` | `text-output.ts:123-136` | `chapter_index` 整数；`core_event` 非空字符串。适用 `chapter-events.md`。 |
| `output_format=graph-json` | `text-output.ts:137-163` | 非空 `key_events`；每项 `name` 非空、`chapters` 非空整数数组；`characters` 若存在每项 `name` 非空。适用 `event-graph.md`。 |
| `output_format=plan-json` | `text-output.ts:164-195` | 非空 `episodes`；每项 `ep` 整数、`chapters` 非空数组、`synopsis` 非空；`chapter_events` 若存在每项 `chapter_index` 整数、`core_event` 非空。适用 `plan-episodes.md`。 |
| `output_format=monetization-json` | `text-output.ts:196-238` | 非空 `episodes`；`episode_count` 若为数字需等于 `episodes.length`；`ep` 为正整数且唯一并连续覆盖 1..N；`ending_cliffhanger` 非空；`opening_hook`/`paywall_note` 若提供非空；`paywall_candidate` 若提供为布尔。适用 `monetize-structure.md`。 |
| `subtitle` 解析 | `pipeline/actions/subtitle.ts:312-427,568-595` | `lines-timing.md`：解析 `lines[].id/text/start_ms/end_ms`，要求 `end>start`，相邻句 `start` 不早于上句 `end − 500ms`（提示词写「重叠不超过 300ms」为更保守口径，可保留）。`translate-lines.md`：解析 `[{id,text,dst}]` 或 `{lines:[…]}`，`id` 非空、`dst` 非空；按 `id` 回填，缺失/同原文回退原句。`title-style.md`：解析 `styles` 非空数组（最多取前 8 组）、`assign` 数组；`assign[i]` 非整数或越界时按角色回退；`styles` 为 `sanitizeSubtitleStyle` 逐字段清洗（越界值丢弃回退基线），无 `styles` 即整次降级规则层。 |
| 其他服务解析 | 见 §4 对应条目 | `eval-consistency` → `scores[{asset_id,consistency,style,quality,note}]`（`services/eval.ts:46-68`）；`compliance-review` → `{verdict, items[{category, quote, reason}]}`（`services/compliance.ts:106-135`）；`image-analyze` → `{images:[{...image_prompt...}]}`（`actions/image-analyze.ts:60-120`）；`video-analyze` → `{duration,scenes:[{t0,t1,visual,shot_type,speech}],transcript}`（`actions/video-analyze.ts:60-100`）；`adapt-audit` → `{faithful, divergences:[{kind,severity,desc,ref}]}`（`actions/adapt-audit.ts:15-67`）；`research` 自动模式不给 citations 即抛错（`actions/research.ts:159-168`）；`memory-summary` 输出非空且 `len <= maxChars×1.5`，否则抛错（`services/memory-summary.ts:64-70`），用户消息固定含「目标长度不超过 N 字」；`canvas-advice` → JSON 数组 `[{kind,targetNodeId?,title,detail}]`（`services/creation/advice.ts:124-199`）；`style-extract` / `entity-polish` 输出纯文本单行/单段（`services/style-preset.ts`、`services/entity-polish.ts`）；`continuity-extract` 全字段契约由 `services/continuity/extract.ts` 与探针族守护。 |
| 模板输入 key 对照 | 各 YAML 的 `inputs` | 提示词里写「输入说明」的 key 名必须与 YAML 键一致，或明确「可能缺失」；本审计发现的缺口：`publish-note.md` 引用 `material`（模板不传）、`char-profile.md` 假设系列设定包在 `setting`（`series-setup.yaml` 放在 `script`）、`inline-note.md` 要求与封面同系（模板不传封面提示词）、`edit-audit.md` 要求目标时长（模板不传目标时长）、`script-audit.md` 要求季设计（模板只传 script+setting）。 |

### 2.4 `creation-plan.md` 的特殊状态

全仓 `loadPromptTemplate` 调用点穷举无 `creation-plan.md`；仅 `builtin-assets.ts:31` 与 `probe-m59.ts:273`、`probe-m60.ts:113` 引用。运行期方案契约真源在 `services/creation-chat/contract.ts`、`agent-plan-shape.ts`、`planning-agent-delivery.ts` 与 `agent-route.md`。因此本文件目前是**对外可见的方案契约提示词与探针字面量载体**，修改文案风险低，但它与 `agent-route.md` 的「直接开始制作」现状已经漂移，属于本轮应修的一致性问题。

## 3. 外部优秀实践借鉴（实际联网检索）

> 检索日期：2026-12-18。以下 URL 均来自本次实际检索/抓取，未凭记忆编造。直连抓取状态如实标注。

### 3.1 来源

1. **OpenAI Help Center —《Best practices for prompt engineering with the OpenAI API》**（直连抓取成功；页面显示 Updated: 11 days ago）
   - URL：https://help.openai.com/en/articles/6654000-best-practices-for-prompt-engineering-with-the-openai-api
   - 原文要点（逐条摘自页面标题）：`2. Put instructions at the beginning of the prompt and use ### or """ to separate the instruction and context`；`3. Be specific, descriptive and as detailed as possible about the desired context, outcome, length, format, style, etc`；`4. Articulate the desired output format through examples`；`5. Start with zero-shot, then few-shot…`；`6. Reduce "fluffy" and imprecise descriptions`；`7. Instead of just saying what not to do, say what to do instead`。
2. **Anthropic —《Effective context engineering for AI agents》**（直连抓取成功；Published Sep 29, 2025）
   - URL：https://www.anthropic.com/research/effective-context-engineering-for-ai-agents
   - 原文要点：system prompts「extremely clear and use simple, direct language … at the right altitude」；recommend organizing prompts into distinct sections（XML tagging or Markdown headers）；「striving for the minimal set of information that fully outlines your expected behavior」；few-shot「curate a set of diverse, canonical examples」而不是把边角规则堆成 laundry list；上下文是有限注意力预算（context rot），低信号重复指令会稀释重点。
3. **Google — Gemini API《Prompt design strategies》**（官方页；本机 WebFetch 直连失败，经 WebSearch 索引命中并取搜索摘要；官方文档列表亦给出同一链接）
   - URL：https://ai.google.dev/gemini-api/docs/prompting-strategies
   - 搜索索引摘要：`Prompt design best practices include the following: Give clear and specific instructions · Include few-shot examples · Add contextual information · Use system…`；另一条官方索引摘要：`Few-shot prompts are often used to regulate the formatting, phrasing, scoping, or general patterning of model responses. Use specific and varied examples…`；`Be specific in your instructions: Craft clear and concise instructions that leave minimal room for misinterpretation. · Add a few examples to your prompt · Break…`（另一官方页 https://ai.google.dev/gemini-api/docs/files 的索引摘要）。

### 3.2 可迁移原则与本仓适用面

| 原则 | 来源依据 | 适用于本仓哪些提示词 | 本轮如何落实 |
|---|---|---|---|
| **P1 直接给出成功标准与输出约束，避免空泛形容词** | OpenAI #3/#6；Google「Be specific…leave minimal room for misinterpretation」 | 所有含主观判据的提示词：`script-ep`、`script-audit`、`adapt-script`、`eval-consistency`、`topic-radar`、`review-data` | 把「有冲击力」「强度 7/8」「评分 8 分」补成可观察口径（例：钩子 8+ 须能在首场指出具体画面/台词并可逐字引用；评分 9–10/7–8/5–6/≤4 各给一条判据），不新增空话 |
| **P2 说「该做什么 / 给正例」替代只列禁止项** | OpenAI #7「Instead of just saying what not to do, say what to do instead」；#4 用示例呈现输出格式 | `script-ep`、`adapt-script`（R15 只列 A/B/C/D 名称）；`image-copy`、`video-copy`（只禁绝对化/虚假承诺）；`quick-script`、`draft-note`、`draft-talking`、`article-draft` 已有禁用例可作模板 | 给 R15 四类各补 2–3 个禁用样句 + 1 行替换方向；违规话术改为「用具体体验/参数/适用人群替代绝对化或承诺句」并给正例 |
| **P3 结构化分节 + 最小高信号 token，避免重复稀释** | Anthropic 分节、right altitude、minimal set、context rot；OpenAI #2 指令前置 | 长提示词：`plan-video`（160 行）、`series-setup`（107 行）、`adapt-text`（103 行）、`lines-cast`（98 行）、`topic-radar`（86 行）、`script-audit`（87 行）、`storyboard-ep`（62 行） | 只合并重复/矛盾条款（如 `plan-video` §4/§7 逐集信息、`script-ep` 反转密度的规则 2 与 3），不新增段落长度；不搬 XML 标签以免破坏现有 Markdown/JSON 契约 |
| **P4 给少量 canonical 样例替代规则清单堆叠，并配可执行自检** | Anthropic「curated canonical examples」；OpenAI #4/#5；Google few-shot 摘要 | 质量自检/评分：`script-ep` 末尾 HTML 自检、`script-audit` 强度表、`quick-script`/`draft-*` 门禁自评、`eval-consistency`；缺自检的长输出：`series-setup` | 保留现有 JSON/Markdown 结构，只在既有自检区补「判定锚点」；`series-setup` 文末补 4 行勾选式自检（不改变输出骨架，探针子串不受影响） |
| **P5 明确输入缺失/不确定时的行为，不默认共享上下文** | Anthropic「falsely assume shared context」与 minimal high-signal；OpenAI 拆分任务/清晰上下文 | 存在输入缺口或边界条件的提示词：`script-audit`（无季设计）、`edit-audit`（无目标时长）、`publish-note`（无 material）、`inline-note`（章节少于 image_count / 无封面提示词）、`cover-talking`（字数冲突）、`char-profile`（series-setup 槽位）、`monetize-structure`（输入语义/循环）、`event-graph`（短篇）、`canvas-advice`（空画布） | 每处补一条可执行 fallback（写「不适用/N/A」「少产不凑数」「只基于现有输入并注明」等），不要求修改模板接线即可消除幻觉触发条件 |

**不照搬的内容**：外部网页里的 XML 标签范式、通用 few-shot 模板、角色扮演模板与本仓既有 JSON schema、`output_format` 校验、探针字面量、中文网文/短剧业务规则冲突，不引入；也不引入与本仓「不虚构事实」相冲突的开放式示例（如要求模型自创数据/案例）。

## 4. 逐文件质量审计（61/61）

判定说明：**高** = 真实质量缺陷且建议第一批处理；**中** = 真实缺陷、收益明确但可第二批或谨慎处理；**低** = 小歧义/小补充，可选；**不改** = 质量已达标、或改动收益不抵风险、或探针/契约脆弱。所有行号以 2026-12-18 工作树文件为准。

### 4.1 核心创作类（25 份）

| 文件 | 判定 | 现存问题（证据）或达标理由 |
|---|---|---|
| `script-ep.md` | 高 | ① `:37` 要求「按 R15 AI 味黑名单自检」但只列 A/B/C/D 四类名称，无禁用句样例与替换正例，关键质量判据不可操作（对比 `quick-script.md:23-27` 有具体句例）。② `:35`（反转密度：每 15-20 秒…≥2 个反转）与 `:36`（单人集 8-12 场景、每 2-3 场景一个小反转）重复描述同一阈值，且输入未提供单集秒数，时间口径无从换算。③ `:80` 自检要求「任一强度<7 先回改」但 1-10 分无锚点定义（7 与 8 的差别不可判别），容易自评放水。④ `:10` 出现内部里程碑号 `M60`，`:33`「来自方法论沉淀」对模型无信息、属于内部流程词。⑤ `:34-51` 的 R16/R18/R19 规则编号未在文内解释（R19 与 `paywall_candidate` 等必须保留给 probe-m60）。 |
| `adapt-script.md` | 中 | ① `:17` 与 `script-ep.md:37` 同病：引用 R15 四类名称但无禁用句样例/替换正例，不可操作。② `:14-16` 节奏/反转密度/对白配额重复且无量纲，`:43-46` 输出自检只有钩子/反转/悬念三项，未覆盖「全覆盖」「每章 key_moments」这类真正的硬约束（规则 1 是「违反即不合格」）。③ 总体格式完整、合规红线有正反收口，无需重写。 |
| `storyboard-ep.md` | 高 | ① `:9` 说 location/props 须与场景/道具档案 JSON 的 `name` 逐字一致，`:43` 又说 location 优先取「设定包场景视觉卡」逐字一致、无对应卡时自由描述——新场景已入 `sets` 档案但不在系列场景卡时两条互斥；`sets` 才是本步输入真源（模板 `mengbao-episode.yaml:259-263` 传 `sets`）。② `:12` 未给画风基准时用「短剧通用基调」，但「短剧通用基调」无定义；`:32` schema 示例却写死「3d 皮克斯风格, 高细节, 电影感布光, 8k」，容易被当作默认（与 `ref-prompts.md:39` 的兜底及 10 套预设库无衔接）。③ `:41`「对白密集段按说话人切换分镜」、`:45`「每集 12-20 镜/单镜 2-5 秒」与 `:43`「一场戏 1-3 镜」在 3+ 说话人场次会冲突（按说话人切必然超过 3 镜），未给优先级。④ probe-m60 要求的 `商业结构落镜`、`opening_hook` 在位，`:52` 规则 12 清晰。 |
| `storyboard-narrative.md` | 高 | ① `:53`「硬规则（违反即不合格）」+`:55`「同场至少出现 3 种景别——不足时在衔接核对表披露（不改镜头，只标注）」自相矛盾：输入分镜由 `storyboard-ep` 决定，本步按 `:4` 又不增删镜头，2 镜场次或景别不足时永远无法满足「硬规则」。② `:7` 输入说明漏列分镜包中的 `lines` 字段（`storyboard-ep.md:27` 产出、`mengbao-episode.yaml:281-283` 经 storyboard 资产传入），`:24-25` 只要求「台词逐字转录自剧本」，未规定台词落到哪一拍、同一句是否只能出现一次（多说话人密集场景容易错配/重复）。③ `:56` Plutchik 情绪体系与 `lines-cast-ep` 的 24 词表口径不同（本步未引用表），虽仅作标注但跨步情绪词可能不一致。 |
| `plan-video.md` | 中 | ① `:35` 错字「断新危机征兆」（应为「埋新危机征兆」一类的「埋/设」语义，需按原意修正）。② `:58` 分集钩子表（每集一行：开场钩子/结尾悬念/反转/钩子类型/悬念线推进）与 `:89`「单集节奏规划：每集一句话剧情（E01–E{episodes}）」是两份逐集描述，无一致性规则，容易出现两处钩子不一致；`:51` 只约束集号反查，没有约束两表文本一致。③ 160 行较长，但 `:101-108` 弧光机械核对与 `:117-120` 事实溯源是高信号可判定规则，不应删；`:62` 爽点密度/强度口径清晰。 |
| `series-setup.md` | 中 | ① `:72` 规则 7「每核心角色六要素全给」，但 §三 `:32` 六项中的「反派档位」只适用于反派角色，非反派只有五项，规则与模板结构不一致。② §二整季设计书（`:27-29`）与 §七分集地图（`:57-58`）都逐集写钩子/悬念，无「两处必须一致」约束，容易漂移。③ 107 行长输出无任何输出前自检（对比 `plan-episodes.md:49-53`、`monetize-structure.md:52-56`），N 集完整覆盖、基因不连续重复、人物引擎与设定卡逐字一致等硬约束缺少自查步骤。④ `:63` 下游衔接行含 probe-m60 要求的 `商业结构设计`、`ending_cliffhanger`，必须保留。 |
| `creation-plan.md` | 高 | ① `:9` 仍写「message：简短说明，提醒确认后才制作」，与 `agent-route.md:1/5/24` 已切换的「直接进入自主循环制作、不再人工批准确认」「message 告知系统将按方案直接开始制作」冲突；方案卡直执行是当前有效状态，必须同步该句。② 本文件无运行期 `loadPromptTemplate` 调用点（见 §2.4），实际仅作方案契约展示/探针真源；改动风险低但仍需保持与 `contract.ts` 真源一致。③ `:3-5` 是三大段高密度单段（范围/信息足够/输出形态），`probe-m59`/`m60` 依赖的子串 `30–90 秒`、`最多 16 个`、`1–48 项`、`每镜 1–15 秒`、`开场纪律`、`前 3 秒` 且禁 `30–60`，只能在不破坏这些字面量的前提下补分节与失败情形。④ 无输出前自检（ID 唯一、lines 与 shots 顺序、时长求和可由服务端校验，优先级低）。 |
| `quick-script.md` | 低 | `:30` 门禁自评维度「标题 20（首句冲突感与结果感）」但输出 `:32-33` 没有标题字段，维度名易误导；其余钩子/时长/黑名单/事实纪律完整且具体，质量总体达标。 |
| `draft-note.md` | 不改 | `:12-18` 输出结构硬规范明确（标题≤20 字、正文 300-800、标签构成、反空点质量基线）；`:28-31` 事实溯源与 `:33-34` 自评 + `:36-45` AI 味黑名单齐全，`material/profile/recalled` 缺失均有 `如有`/无素材兜底。未发现真实质量缺陷，不为换措辞而改。 |
| `draft-talking.md` | 低 | `:42` 自评同样出现「标题 20」但输出 `:44-45` 无标题字段（与 `quick-script` 同源小歧义）；`:21`「受众画像取自 profile」在 profile 缺失时无显式回退（`:8` 标了「如有」）。其余结构、时长对齐、点间钩子、黑名单与事实依据完整。 |
| `article-draft.md` | 中 | `:15` 正文硬性≥1500 字，而 `:31` 规定无素材时用经验型表述、不得编造数据/案例；两者叠加在素材稀薄时诱发同义反复凑字数（`:33` 虽禁止同一数据重复，但未给出「篇幅不足时怎么办」）。应补一条失败模式：用方法步骤/场景案例展开，不为字数注水；其余质量基线（特异性、邻近性、信息密度）很好。 |
| `match-brief.md` | 高 | ① `:31` 必须包含「自我抵押」并明确说出场次数，但全文没有任何定义或示例（`match-lines`/`match-overlays` 也未解释），模型只能盲猜；需补一句业务定义 + 1 个示例句。② `:34` 四步走「点题／主队虽却／客队虽但／唯一结论」中的「主队虽却／客队虽但」中文语义残缺（疑为省写/错字），关键结构不可理解；需业务确认后写全。③ 其余如事实零编造 `:21`、禁用词 `:22`、分段硬约束 `:26`、自检 `:55` 很扎实。 |
| `cover-note.md` | 不改 | `:8` 按主稿形态判 16:9/3:4 且 `:27` 构图规则对应；`:28-29` 画面禁文字与 style_tail 真源说明清楚；`:31` cover_text≤14 与 schema `:19` 一致；`:32` characters 固定空数组；输入 platform 标注「如有」，`note-clip.yaml:74-75` 不传时安全。质量达标。 |
| `cover-talking.md` | 中 | ① `:18` schema 与 `:29` 前半均写 cover_text「≤12 字」，`:29` 末尾 B 站却允许「10-14 字」，同一字段两个上限。② 需在保 schema 字段（下游 storyboard-json 消费）不变的前提下统一口径（建议 schema/通用规则为「≤14 字，抖音/快手/视频号≤12、B站 10–14」或全改 ≤12 并删 B 站 14）。③ 其余构图/风格/隐喻规则清晰。 |
| `inline-note.md` | 高 | ① `:29` 要求 style_tail 与封面同系（「style_tail 一致档位」），但 `article-clip.yaml:101-103` / `note-clip.yaml:93-95` 的 `inline_prompts` 只传 `draft` + `image_count`，拿不到封面提示词/风格串；两提示词并行生成，无法知道对方 style_tail，结果可能同系失败。应把封面固定风格串（`cover-note.md:29` 的「清新明亮的社交媒体插画质感」）或「与封面相同的默认风格串」写进本提示词作确定性基准。② `:8-9` 与 `:26` 只规定「要点/章节多于张数时取舍」，若 `##` 章节数或分点数少于 image_count，则 `:8-9`「1:1 映射」「输出恰好 image_count 个镜头」不可能同时满足且无 fallback（应允许少出并注明，或按要点细分，不重复同章节）。③ `:17` action 文案「第 N 张…」与发布稿 `:31` 配图顺序引用对应，需保留。 |
| `publish-note.md` | 中 | ① `:47` 铁律 6 要求「溯源检查必须逐条对照 material 事实」，但输入说明 `:7-11` 没有 material，模板 `article-clip.yaml:135-140`、`note-clip.yaml:127-132` 的 publish 步也不传 material；只能改为以 `draft` 正文内事实/`adapted` 为对照，或明确「未收到原始素材时按定稿正文溯源并写明未对照原始素材」。② `:24` 封面文案缺失时「≤12 字」，而 `cover-note.md:31` cover_text 上限是 ≤14 字，同一产品两处口径不一。③ `:15-19` 骨架清楚、`:41-47` 铁律可执行，其余保留。 |
| `image-copy.md` | 低 | `:24` 只写「不输出任何平台违规话术（绝对化用语、虚假承诺）」——纯禁止项，无正例/替换动作；可补「用具体效果/适用人群替代绝对化，承诺改用体验描述」。`:20-23` 标题差异化/配文对应/标签维度清晰。 |
| `video-copy.md` | 低 | ① `:13` 输出同时要求 `hook` 与 `voiceover`，未规定两者关系（hook 是否 voiceover 首段原句），容易重复或矛盾。② `:26` 纯禁止项同 `image-copy.md:24`。③ `:24` 有 transcript 时以转写为事实基础润色，事实约束到位。 |
| `topic-radar.md` | 中 | `:23` 视频形态 genre 为「14 类：都市情感/甜宠/重生穿越/战神归来/萌宝/逆袭/悬疑/奇幻/古装/科幻/职场/家庭伦理/励志/其他」，与 `plan-video.md:20-36` 的 13 题材表（含霸道总裁、古装宫廷、软科幻、末日重生、喜剧，无奇幻/职场/其他）不一致；下游把选题交给策划/立项时会出现题材不可对齐。需明确两表是同一字典还是映射关系（改哪一侧都要保持 `topic-radar` 现有枚举/探针无断言，但属产品口径决策）。其余评分权重、回灌、时效、去重、自检非常完整。 |
| `monetize-structure.md` | 中 | ① `:13` 输入说明「`episodes`：计划集数（与 `episodes.length` 严格一致）」表述错位：输入 `episodes` 是数字/文本，不是数组，输出才有 `episodes` 数组；应改为「与输出 `episodes.length` 严格一致」。② `:19` `paywall_candidate` 判定含「阶段交界集/最强悬念/大反转前夜」且「建议免费窗口内的集一律 false」，`:20` 免费窗口定义为「到首个强悬念收口前」——窗口由首个卡点定义、卡点又不得在窗口内，形成循环，需给出先定窗口再标卡点的顺序。③ `:55` 自检已约束「`free_episode_range` 为 `[1,n]` 且 n 内无 true」，方向正确。④ 必须保留 probe-m60 字面量 `monetization-json`、`ending_cliffhanger`、`发布平台决定`、`paywall_candidate`、`free_episode_range`。 |
| `char-profile.md` | 高 | ① `:7-8` 说 `script` 是单集剧本、`setting` 是设定资料，并假设系列设定包出现在 `setting`；但 `series-setup.yaml:103-105` 把 `steps.write_series.asset`（即系列设定包）放在 `script`，`setting` 反是 `ingest.assets`（可能不含设定包）。兄弟文件 `set-profile.md:7` 已注明「series-setup 中为设定包（世界/场景视觉卡）」，`char-profile.md` 漏了这句，导致 series-setup 初次建档时权威源识别失败/错位。② `:33` 说 voice_desc 与台词环节 voice_hint 同口径，但 `cast_lines` 步骤先于 `char_profile`（`mengbao-episode.yaml:146-165`），本提示词输入不含台词 JSON，无法逐字对齐；应降级为「同口径推导，若剧本已明确声线则以剧本/设定为准」，避免声称做不到的逐字一致。③ `:37` states 与分镜 `shots[].scene` 同数值的口径清楚，保留。 |
| `set-profile.md` | 不改 | `:7` 已正确声明 series-setup 中 `script` 为设定包；`:10-33` schema 与 `:36-44` 档案规则（本集有戏份、设定包逐字对齐、上限、合规淡化、aliases 可选）齐全，`set-json` 校验兼容（scenes/props 至少一非空）。质量达标，无需改。 |
| `ref-prompts.md` | 低 | `:11` 说「只需为库里还缺图的角色提供 image_prompt；即便输出覆盖全部角色…」与 `:36` 规则 1「输出镜头数 = 档案角色数，每个角色恰 1 条」表述张力大，易让模型省略已有角色导致下游按 id 归属缺项；建议统一为「必须全量输出，系统按角色库复用跳过已有」。② `:42-70` 10 套预设词块表与 `set-ref-prompts.md:33-48` 重复（当前逐字一致），改任一份需同步另一份（维护风险，不改内容）。 |
| `set-ref-prompts.md` | 不改 | `:9/:30` 风格真源与同库判定清楚；`:26-31` 场景空镜/道具单品/ID 逐字/无文字/negative 消费说明齐全；与 `ref-prompts` 共用预设表须保持同步（列入维护注意，不改动）。 |
| `title-card-bg.md` | 不改 | probe-m61 字面量 `"shots"`、`card_bg`、`绝不能出现任何文字` 均在位且为必要契约；`:28-32` 纯氛围/意境/暗化/禁文字规则完整，输出仅单镜 JSON。改动风险高且无真实质量缺陷。 |

### 4.2 分析提取类（17 份）

| 文件 | 判定 | 现存问题（证据）或达标理由 |
|---|---|---|
| `script-audit.md` | 高 | ① `:54-59`「季演进验收（R17①②，仅连载剧集）」与 `:7-8` 输入仅「剧本 + 设定底稿（选填）」：单集剧本或未提供季设计时，没有 N/A 规则，模型可能虚构季设计或把 R17 判 ✗ 导致总评强制「需修订」。② `:52` 强度制只写 `<7/7/8+` 三档语义，无证据锚点（何为 7、何为 8 不可复现），与它自己 `:80` 反对无锚点措辞的原则不一致。③ `:63` 四类 AI 味有示例，但 `:30-35` 合规与 `script-ep.md:68-75` 重复维护，漂移风险（可接受，不必重写）。 |
| `edit-audit.md` | 中 | `:18` 验收项「镜头合计时长与目标时长匹配」需要目标时长，但 `:7-8` 输入仅分镜+剧本，`mengbao-episode.yaml:291-295` 的 edit_audit 也未传目标时长；`:48` 只处理 `duration_sec` 缺失，不处理「目标时长未知」。需补：目标时长未提供时，仅核对分镜内部时长与节奏、该项标「未提供目标时长，不做匹配判定」，不得凭猜判 ✗。其余七项判定口径与输出骨架清晰。 |
| `adapt-audit.md` | 低 | `:3` 输入行文只写「章节原文」与「改编产物」，而 `actions/adapt-audit.ts:86-98` 注入的分段标题实际是 `--- 章节原文 / 文件名 ---` 与 `--- 改编产物 / 文件名 ---`（语义可对得上，低风险）；`:13` schema 枚举写法若被照抄成带占位符的字符串会解析失败，但 `:20-24` 规则已解释枚举，属可接受。规则完整（faithful 由 major 推出、30 条截断留痕），无高优缺陷。 |
| `chapter-events.md` | 不改 | `:7-9` 输入边界（原文唯一来源、item 元数据、brief 只作重要性判断）清楚；`:11-19` 字段口径与 `event-json` 校验对齐；`:35-36` 输出硬约束明确。质量达标。 |
| `event-graph.md` | 中 | `:12` 硬性「`key_events` 8-20 条」无短篇/中篇例外：3–5 章的短篇不可能在不拆碎的情况下产出 8 条主线事件，会诱导凑数或违反「sub_events 不单独成为 key_event」（`:18`）。应补「不足 8 条按实际产出并在 overview 说明，不凑数」。其余归并/角色/overview 规则清晰。 |
| `plan-episodes.md` | 不改 | `:12-13` episode_count 规则与 chapters 连续全覆盖硬校验对应 `plan-json` 校验器；`:19` chapter_events 物料包对齐 `adapt-script.md:7,12`；`:49-53` 自检 4 条完整；无质量缺陷。 |
| `style-extract.md` | 不改 | `:10-18` 输出格式（含括号与「画风」）、共同风格、忽略内容、无法描述兜底「无法描述」完整；probe-m13 依赖「画风」，且它是服务端预填表单的短文本，规则紧凑高信号。 |
| `eval-consistency.md` | 中 | `:17-22` 三维度只有名称与解释，没有 0-10 分的校准锚（何种缺陷扣到 7、何种到 4），`:26` 只要求「有区分度」，跨批次/跨模型容易全体打分漂移（这是评测提示词的核心质量风险）。应补 4 档锚点（如 9–10 与参考几乎一致；7–8 轻微偏差；5–6 明显偏差；≤4 严重偏离/畸变），不改 schema 字段。 |
| `compliance-review.md` | 不改 | 内容规则 `:20-28`（verdict 语义、quote 原文、类别逐字、边界归 risk、不联想举报）完整可操作；**:13 的 category 枚举行被 probe-compliance-coverage 按正则解析并与 words.txt 的 28 类双向相等，改一个字都会挂探针**。质量达标且契约脆弱，不改。 |
| `continuity-extract.md` | 不改 | `:3-28` 字段级契约密集但每一条都可判定（key/evidence 严格 slice、previous 精确引用、channel 互斥、knowledge 的 epistemic 约束、noChanges、200 项上限）；`:3` 已含防注入声明；probe 仅检查内置存在，但下游 `continuity/extract.ts` 与 m70 族强依赖其结构，改动风险高且未发现缺陷。 |
| `image-analyze.md` | 不改 | `:10-29` schema 与代码解析字段对齐；`:33-38` 一一对应、不编造、palette 3-6 可省略、text_in_image 只转写不翻译、多图共同风格，失败/缺失兜底完整。 |
| `video-analyze.md` | 不改 | `:11-18` schema；`:23-28` 时间覆盖、t1>t0、shot_type 可省略、无转写时空数组、只写可确认内容、时间戳一位小数，均与解析匹配。 |
| `video-storyboard.md` | 不改 | `:9-24` schema；`:28-32` 拆合/英文字段/台词逐字/默认景别运镜/不新增剧情；`visual` 是 `parseStoryboardDraft` 保留条件；probe-m58 依赖 `storyboard|分镜`。同时服务模板 `video-reverse` 与轻松创作反推初稿，复用面大、质量达标，不改。 |
| `review-data.md` | 中 | ① `:20` 互动率公式「（点赞 + 评论 + 收藏或转发）÷ 曝光」：同时存在收藏与转发列时到底是二选一还是相加未说明，导致跨文件口径不一致。② `:21` 主指标可切为「涨粉」，但 `:22` 账号内分位排名固定按互动率降序，两者关系未点明（不是错误但容易误读为同一指标排名）。其余置信门禁、情感机械判定、标题 8 类、样本警告完整且严格。 |
| `restock-topics.md` | 不改 | `:11-16` 四类来源、`:18-22` 三档依据前缀机械判定、`:27-29` 条目要素、`:33-35` 条数/查重/禁承诺完整；`[主题推断]` 已提供证据不足时的合法降级，无需改。 |
| `memory-summary.md` | 不改 | `:9-10` 段头与 `services/memory-summary.ts:57-62` 的 `【既有摘要】/【新素材】` 完全一致（首次无既有时仅传素材原文，`:9` 已说明「可能缺席」）；`:14-18` 冲突覆写、必保项、剔除项、长度、语言、旧要点压缩规则完整，且服务端有超长护栏。 |
| `match-research.md` | 不改 | `:13-19` 先检索后写、5–6 条带 `[来源](URL)`、查不到写「未能核实」、不猜赔率/预测、不输出任何事实时一行兜底，错误路径明确；`:21-25` 输出示例具体。质量达标。 |

### 4.3 转换适配类（11 份）

| 文件 | 判定 | 现存问题（证据）或达标理由 |
|---|---|---|
| `adapt-text.md` | 不改 | 103 行平台规则（文字 4 平台+视频 4 平台）、`:8-11` 输入边界（不支持平台/跨形态/`protect_facts`/`target_lang` 全有处理）、`:60-67` 通用规则（AI 味替换、题文一致、删减留痕、L1-L3 风险等级、依据可指认）、`:69-101` 输出骨架完整。probe-m24 依赖 `target_lang`。属于本仓质量标杆提示词之一，不改。 |
| `adapt-video.md` | 中 | ① `:46-47` 风险自检只要求「写出是否存在夸大/诱导/站外导流；无则写未发现」，没有「发现风险后怎么改」的处置规则（对比 `adapt-text.md:65` 有等级+替换建议+行内标记）。② `:10-25` 平台规则与 `adapt-text.md:42-56` 重复但内容一致，改任一处须同步（维护注意）。其余题文一致、钩子提炼不另起炉灶、时段标注清楚。 |
| `entity-polish.md` | 不改 | `:12-19` 事实不变/补视觉指纹/短语化/去主观词/类型口径/长度/空值直出完整，`:14` 还给了「很好看→具体特征」的转换示例；probe-m13 依赖「润色」。质量达标，不改。 |
| `lines-cast-ep.md` | 中 | ① `:37` 说基调词「表内直接取词，可按近义口语替换」，`:55` 又说「基调词不脱离本表…不发明体系外档位」——「可替换」与「不脱离表」矛盾；应统一为「优先表内词；表外情绪按最近扇区×档位取表内词，不另造新词」。② `:35` voice_hint 要求「首现后逐句逐字复用」但输入只有剧本、无角色档案，若角色年龄/气质未写则推导出的声线可能跨集漂移（模板无跨集声线输入）；至少应加「设定资料含角色声线/voice_desc 时以其为准」。其余抽取/切句/24 词表清晰。 |
| `lines-cast.md` | 中 | ① `:30`「可按近义口语替换」与 `:47`「基调词不脱离本表」矛盾（同 `lines-cast-ep.md`）。② `:92`「小标题（除非内容性）、『接下来/那么』等口头连接词可保留或删减」没有决策规则（保留或删减都行，结果不可复现）；应给「保留信息性转折，删纯填充词」一类可判定口径。③ `:48-78` 六维映射库是高质量参考表但很长，使 `:35-47` 的情绪表重复出现；不删表（它给可执行短语），仅修补上面两条。 |
| `lines-timing.md` | 不改 | `:8-11` 输入格式与 `subtitle.ts` 渲染的 `id（参考 Nms）: 台词文本` 一致；`:22-26` 定时规则与解析器（含 `end>start`、单调性容差）兼容；「不得调换顺序/不得拆分合并/全文完整」明确。质量达标。 |
| `translate-lines.md` | 不改 | `:9-10` 输入/目标语言说明、`:14-18` JSON 数组 schema、`:22-25` 原文逐字回传/单行可读/不合句不并句/术语一致/纯符号原样复制，与 `parseLineTranslations` 兼容且失败可回退。质量达标。 |
| `translate-text.md` | 不改 | `:9-10` target_lang 与源稿可能形态；`:14-18` 结构逐字保留、语气对齐、专名首现「译文（原文）」、术语统一、话题标签翻译/账号不译、zh→zh 润色兜底；无质量缺陷。 |
| `match-lines.md` | 低 | `:11` 列出输入 `max_sec_per_segment`，但正文规则从未使用它（段时长已由 `match-brief.md:26` 保证），易让模型疑惑是否要重算/截断；可加一句「该输入仅供理解上下文，切分与 est_ms 计算规则不变」。其余 `id`/数字转写/标点清理/「素材不足，待补」保留规则清晰。 |
| `match-overlays.md` | 不改 | `:21-27` 字段与 `overlay-json` 校验一致；`:31-36` 顶部条覆盖全片、比分窗口对齐、字幕不写进贴片、不跨场重叠、≤12 条、查不到时间点不猜，规则完整且含失败兜底。 |
| `match-shots.md` | 高 | ① `:31` 要求所有 image_prompt 以 `:33-35` 的英文固定段开头「原文照抄不改写」，而该固定段 `:34` 明确包含人物发型与服装描述（`black slightly wavy long hair…burgundy deep-V neckline bodycon knit dress…`）；`:37` 又说「上游传了定妆照时……文字里不要再另写一套发型或衣服（文字与底图冲突时模型各取一半，会出现同一人换装）」。两条直接冲突，模型无法判断有底图时是否删掉固定段里的外貌句。应按「场景/机位/灯光/构图留白锚定（始终照抄）」与「兜底外貌句（仅无底图时使用）」拆开说明。② `:27` 单角色名与多别名歧义、`:26` duration 取整、`:22-25` id 对齐都不错。 |

### 4.4 路由/角色类（5 份）

| 文件 | 判定 | 现存问题（证据）或达标理由 |
|---|---|---|
| `agent-route.md` | 不改 | 当前内容已是 `plan` 直执行版本（`:1` 不再人工批准确认；`:5` 直接进自主循环；`:24` message 告知直接开始制作）。`template/chain/synth` 三种 route 形态与 `:13-18` 规则、物化输入约束、`questions≤20 字` 的 clarify 写法（`:18`）、confidence<0.5 回落 clarify、输出 JSON 三形态（`:22-26`）都清楚。用户要求保留该现状，不还原为旧审批版本。仅存在一个低价值表述瑕疵：`:3` 说「四类判定」而 `:22` 说「三种形态之一」（实为四类判定落入三种 JSON 形态），不值得为此触碰已定稿的工作状态，记录不改。 |
| `roles/planner.md` | 不改 | 5 行即说明角色、语气、需求含糊最多两问、单条 30–90 秒方案、临时流程需说明；与 `roles.ts` `planner` 能力（全模板+唯一 synth）一致，且 probe-m61/m63 回归依赖四角色可读。达标。 |
| `roles/screenwriter.md` | 不改 | 定位文字/叙事、语气先抓「凭什么看完」、职责边界把画面执行/发布运营交回对应角色；与 `roles.ts` templateKeys 对齐。达标。 |
| `roles/storyboard.md` | 不改 | 定位画面/视觉链、强调景别/运镜/首帧钩子与「只依据真实可见内容」、边界清楚；与 `roles.ts` templateKeys 对齐。达标。 |
| `roles/operator.md` | 不改 | 定位发布/复盘、语气结果导向且成本敏感、边界把成片交回策划/编剧/分镜；与 `roles.ts` 对齐。达标。 |

### 4.5 辅助/结构化工具类（3 份）

| 文件 | 判定 | 现存问题（证据）或达标理由 |
|---|---|---|
| `canvas-advice.md` | 中 | `:34` 硬性「建议条数 3-8 条」与 `:33` 要求 `targetNodeId` 必须是摘要中真实存在的节点存在边界冲突：画布只有 0–2 个节点或极简画布时，凑不出 3 条有真实目标的建议，会诱导编造目标/空话（与 `:35` 禁止空话冲突）；需补「节点不足以支撑 3 条时允许少于 3 条，宁少不凑」。`:22-27` kind 语义、`:36` 问题覆盖与去重规则清晰。 |
| `split-regex.md` | 低 | `:4/:11` 说只输出一行正则、不输出围栏，示例 `:22-23` 却用反引号包候选，未明确「输出不得带反引号」；另外未规定采样无任何章标记时如何输出（模型可能硬造正则），可补一句「确无章标记时输出 `(?!)`/`^$` 一类不匹配表达式或由下游拒绝」需先核对 `text_split` 行为。总体 26 行紧凑清晰，中低优先级。 |
| `title-style.md` | 高 | ① `:9` 可读性自查公式「该行字符数 × 字号 ≤ 画布宽 × 0.9（中文字宽≈字号）」维度错误：字号 = 画布**高** × `size_pct`（`:17`），公式漏乘画布高；且 `:9` 允许「单行/双行容纳」却按单行宽度 × 0.9 计算，导致 9:16 画布下正常 18 字正文被误判溢出，模型会为凑公式把字号压到下限。应改为以「字符数 × (画布高×size_pct) ≤ 画布宽 × 0.9 × 允许行数」自查。② `:13` 标题/正文 `outline_pct`、`:12` 亮暗底策略与 `:40-44` 规则清晰；probe-m61 依赖 `"styles"`、`"assign"`、`0.008`，必须保留。 |

### 4.6 数量复核

- 4.1 核心创作 25 行；4.2 分析提取 17 行；4.3 转换适配 11 行；4.4 路由/角色 5 行；4.5 辅助/结构化 3 行。
- 合计 25 + 17 + 11 + 5 + 3 = **61**；与 §1.1 的 57 + 4 = 61 一致。

## 5. 两批优化计划

### 5.1 批次约定与落地门禁

- **第一批 `prompt-core`**：§1.2-A 全部 25 份核心创作类。目标：修矛盾/不可操作判据/输入边界/跨步一致性，提升成稿与下游可靠性。
- **第二批 `prompt-support`**：其余 36 份（分析提取 17 + 转换适配 11 + 路由/角色 5 + 辅助/结构化 3）。保守处理，只修有证据的缺陷，契约脆弱或已达标者不动。
- 两批均**只改既有文件内容**，不增删改名；不动 `workspace/templates/`、`apps/server/`、`apps/web/`；不 commit/push。
- 每个文件改完后的机械门禁（编码实现负责运行）：
  - `pnpm --filter @acs/server validate:templates`
  - `cd apps/server && npx tsx scripts/probe-m61.ts`、`probe-m60.ts`、`probe-m59.ts`、`probe-m24.ts`、`probe-m13.ts`、`probe-compliance-coverage.ts`、`probe-m58.ts`、`probe-m9.ts`、`probe-asset-origin.ts`（至少全部带提示词内容断言的探针）
  - `pnpm check:comments`（本次只改 Markdown，理论不受影响，仍作为 ci 面回归）
  - 另跑 `probe-m8.ts`、`probe-m23.ts`（模板参数/夹具引用）；如仓库脚本约定有 `run-probes` 定向入口，按其 `--only=` 用法执行。
- 改后自查脚本建议：对 §2.2 表中所有字面量做一次 `includes` 机械核对（可临时放 `.superpowers/tmp-audit/`，用完删除）。

### 5.2 第一批 prompt-core（25 份）

| 文件 | 优先级 | 具体改法（改哪段 / 改成什么方向） | 预期质量收益 | 风险与不可动契约 |
|---|---|---|---|---|
| `script-ep.md` | 高 | ① `:37` R15 补四类各 2–3 个具体禁用样句 + 一句替换方向（与 `quick-script.md:23-27` 对齐），保留「R15 AI 味黑名单」字样；② 合并 `:35`/`:36` 的反转密度重复表述，以「场景数/每 2-3 场景」为主口径并保留每 15-20 秒作为等价说明；③ `:80` 自检前补 1-10 强度锚点（如 7=钩子可指认到场次+台词但冲击一般、8+=首场有可拍具体冲突对象且前 3 秒能落画面），不改变 HTML 注释字段名；④ `:10` 删 `M60` 字样（改为「立项产出的《商业结构设计.json》」）；⑤ `:33` 改为「违反即不合格」，去「来自方法论沉淀」。 | 关键质量判据可执行、自评不放水；减少规则互相稀释；去掉内部术语噪声 | 必须保留 probe-m60 的 `R19`、`商业结构设计.json`、`paywall_candidate`；不改输出骨架与 HTML 注释格式；不加长超过必要范围 |
| `storyboard-ep.md` | 高 | ① `:9` 与 `:43` 统一权威源：以 `sets` 档案 JSON 的 `name` 为第一优先（其来源即设定包场景视觉卡），档案无对应项才自由描述；② `:12` 把「短剧通用基调」换成确定性兜底（建议与 `ref-prompts.md:39` 末句同一串「3d 皮克斯风格, 高细节, 电影感布光, 8k」或「写实电影感, 电影感布光, 高细节」并在 `:32` 示例中不写死误导性默认，示例与规则一致）；③ `:41/:43/:45` 明确优先级：说话人切换是优先切点，但同场保持 1–3 镜为先、必要时可合并同一说话人连续句；给出「超 3 镜时如何取舍」一句；④ 保留 `:50` 可剪辑性自检与 `:52` 商业结构落镜。 | 消除场景名/风格源不一致造成的下游锚定失败；减少镜数与切分规则冲突导致的返工 | **必须保留 probe-m60 字面量 `商业结构落镜`、`opening_hook`**；JSON schema 字段名/类型不变（`storyboard-json` 校验 + `characters/location/props` 被素材库锚定消费）；不新增字段 |
| `storyboard-narrative.md` | 高 | ① `:53/:55` 改为「硬规则：一镜一拍、台词逐字、忠于剧本；景别覆盖是质量检查项——同场镜头≥3 时尽量覆盖，不足时在衔接核对表披露并说明，不判不合格」；或把 `:55` 移出「硬规则」小节作披露项；② `:7-8` 输入说明补上分镜包 `lines` 字段与 `shots[].lines` 的用法：每拍对白以对应 shot 的 `lines`（来自台词表）在剧本中定位；同一句只转写一次；若分镜 `lines` 与剧本冲突，以剧本逐字文本为准并在核对表披露；③ `:56` 保留 Plutchik 词表说明，补「与 `lines-cast-ep` 情绪基调词尽量同源」一句可选。 | 消除「硬规则无法满足」导致的乱改分镜/自我否定；台词错配、重复风险下降 | 不增删镜头、不改输出模板与「非投喂正文」标注；无探针内容断言，但 `storyboard`/`script` 输入 key 不改 |
| `creation-plan.md` | 高 | ① `:9` 改「message：简短说明，告知系统将按方案直接开始制作」（与 `agent-route.md:1/24` 现状一致）；② 在不破坏字面量的前提下把 `:3-5` 拆成「范围与形态」「信息不足处理」「输出 JSON」三小段（可用 Markdown 小标题）；③ 保留全部契约字段与限制，补 1 行「输出前自查：ID 唯一、lines 顺序一致、每句台词恰好归属一镜、总时长=sum(shots.duration)」；④ 不改 `30–90 秒`、`最多 16 个`、`1–48 项`、`每镜 1–15 秒`，**不出现 `30–60`**。 | 修复对外契约与直执行现状矛盾；长段落关键限制更清晰 | **probe-m59/m60 字面量红线**（含 `开场纪律`、`前 3 秒`）；属运行时非加载文件，仍须避免引入与 `contract.ts` 冲突表述 |
| `inline-note.md` | 高 | ① `:29` 替换「与封面同系」为确定性固定风格串（与 `cover-note.md:29` 的「清新明亮的社交媒体插画质感」一致，或「同系列默认风格串」逐字写死），并说明「style_tail 仅锚点，逐字并入 image_prompt」；② `:8-9/:26` 补少于 `image_count` 的 fallback：章节/分点不足时按同一要点的子画面/前后景拆分补足，仍不足则少出并在 `action` 写「实际 N 张：章节不足」，禁止重复同一要点；③ 保留 `action`「第 N 张…」与 schema。 | 解决封面/内页风格无法互通导致的同质失败；避免图像数不足时的死循环或重复图 | `storyboard-json` 只要求 `shots[].image_prompt` 非空，但 `action`/`style_tail` 被发布稿与生图消费，字段名不改；模板输入不变（不新增 `cover_prompt`） |
| `publish-note.md` | 中 | ① `:47` 改为「溯源检查逐条对照 draft 正文内数据/案例；输入含原始素材或 adapted 时同步对照；未收到原始素材时写『基于定稿正文整理，未对照原始素材』」，与模板实际输入对齐；② `:24` 缺失时提炼上限改为 ≤14 字（与 `cover-note.md:31` 对齐）或明确按笔记/长文分档同 cover-note；③ 其余骨架不动。 | 消除对不存在输入的幻觉引用；封面文案口径一致 | 输出骨架逐字节要求不变；不改模板输入（本轮不碰 YAML） |
| `char-profile.md` | 高 | ① `:7-8` 补与 `set-profile.md:7` 对齐的一句：「series-setup 模板中 `script` 槽位放入的是系列设定包，此时同样以其角色设定卡/人物引擎为唯一权威」；② `:33` 将「与台词环节 voice_hint 同口径」改为「按『年龄性别 + 音色质感』推导；输入（剧本/设定/系列设定包）已明确声线时以其为准，未明确时同口径推导，不宣称与台词环节逐字一致」；③ 保留 schema/fields 与 states 规则。 | 修复 series-setup 初建档权威源识别错误；消除无法兑现的一致性承诺 | `characters-json` 校验字段不可动；`states` 格式与 m8 等消费方相关，不改；不改模板 inputs |
| `match-brief.md` | 高 | ① `:31` 为「自我抵押」补一行定义与 1 个示例短句（需与业务/产品确认行业含义后再落笔，不臆造）；② `:34` 把「主队虽却／客队虽但」按业务原意写全（若为行业固定话术则保留原词并加括号释义/示例），消除语义残缺；③ 不改数字/字数/段落自检规则。 | 关键必含结构与四步正文可被模型稳定执行，减少整稿作废 | 属 `match-*` 非内置但被模板 `match-day-brief.yaml:117-121` 引用；输出 Markdown 六段结构、`[段N|秒-秒]` 格式与 `match-lines.md:21` 解析约定不可动；无探针内容断言但涉及下游正则，改动只限说明句 |
| `adapt-script.md` | 中 | ① `:17` R15 同 `script-ep` 补禁用样句 + 替换方向；② `:43-46` 自检注补「全覆盖：chapter_events 每章 core_event 均已落场景；key_moments 每章至少用 1 个」（可扩 self_check HTML 注释字段或正文说明，建议只加字段不加格式破坏——先核对下游是否解析；若无解析则加在注释内保持向后兼容）；③ `:14-16` 与 `:15-16` 反转密度合并去重。 | 关键硬约束可自检；减少重复稀释 | 无探针内容断言，但 `self_check` HTML 注释可能被下游文本检查；JSON输出无 schema（markdown），仍保持标题/场景格式 |
| `plan-video.md` | 中 | ① `:35` 修正「断新危机征兆」错字（按上下文改「埋新危机征兆」）；② `:58` 分集钩子表与 `:89` 单集节奏规划加一句一致性约束（「§7 每集一句话须与 §4 分集钩子表同集一致，以 §4 为准/同源」），可在 §8 自检加一条；③ 不改 13 题材表、弧光机械核对与事实溯源。 | 消除错字与两表漂移 | `plan-video` 输出为 Markdown，无探针内容断言；`genre/platform/episodes/materials/recalled` 输入 key 不改；避免改动 §6/§7 骨架编号以免已有输出习惯变化 |
| `series-setup.md` | 中 | ① `:72` 改「每核心角色要素齐全；反派另标档位」；② 在 §二/§七 任一处加「§七分集地图钩子须与 §二整季设计书对应集一致」；③ 文末输出后（不改变 `# 系列设定包` 起的文档骨架的前提下）加「输出前自检：覆盖第 1..N 集、连续 2 集爽点基因不同、§二/§七一致、人物引擎与设定卡说话方式一致」四条；④ 保留 `:63` 下游衔接行。 | 长输出硬约束可自检、减少漏集与前后漂移 | **probe-m60 依赖 `商业结构设计`、`ending_cliffhanger`**；输出骨架 `## 一..七` 与文末 `<!-- series: … -->` 注释保留；不加 `<` 新解析依赖 |
| `monetize-structure.md` | 中 | ① `:13` 改「与输出 `episodes.length` 严格一致」；② `:19-20` 定序：先按集数规模确定 `free_episode_range`（建议免费窗口的结束集），窗口内 `paywall_candidate=false`，窗口外选卡点集；删除「首个强悬念收口前」与卡点互定义的循环表述；③ `:52-56` 自检扩展一条「窗口外至少一个卡点/窗口界定序成立」（不新增 JSON 字段）；④ 保留所有 probe 字面量。 | 消除自相矛盾导致的卡点标记失效或全 false | **probe-m60 字面量** `monetization-json`、`ending_cliffhanger`、`发布平台决定`、`paywall_candidate`、`free_episode_range`；`monetization-json` 校验字段不可动；`:20` 的行业经验档描述保留为纯建议 |
| `article-draft.md` | 中 | `:15/:31-33` 补「篇幅不足时通过方法展开、步骤细化、场景化举例补足；禁止同义重复凑字；仍达不到字数下限时如实交付不注水」一条；其余结构/基线/自评改法不动。 | 降低长文字数压力诱发的注水与 AI 味 | 输出骨架、Word 计数规则不变；`material/profile/platform/recalled/topic` 输入 key 不改 |
| `cover-talking.md` | 中 | 统一 `:18` schema 与 `:29` 文案字数：建议改为「cover_text ≤14 字；抖音/快手/视频号 ≤12 字，B 站 10–14 字」，删除 `:18` 单独 ≤12 或同步为 ≤14；其余不动。 | 消除自相矛盾的字数上限 | `storyboard-json` 只解析 `shots[].image_prompt`；`id/cover_text/duration_sec` 被下游消费，保留字段名 |
| `topic-radar.md` | 中 | `:23` 的 14 类题材与 `plan-video.md:20-36` 的 13 题材表需做产品口径统一（推荐：两个表共用一份 14/13 类字典或明确映射；若 `topic-radar` 只作选题标注，再补一句「与策划案题材表映射：…」），改动前把两处枚举对齐并找产品确认，不单方面改一侧。 | 消除选题→策划的题材对齐断点 | 输出骨架、评分权重（合计 1.0）、回灌 ±1 规则不动；无探针内容断言，但 `topic-radar.yaml` 后续链路可能按其 `genre` 做路由/展示，需一并检查消费者 |
| `quick-script.md` | 低 | `:30` 把自评维度「标题 20」改名「开头钩子 20」或注明「无标题字段，按首句评估」；不改其他。 | 维度语义清晰 | 无输出契约变化 |
| `draft-talking.md` | 低 | ① `:42` 同 `quick-script` 改自评维度名；② `:21` 补「profile 缺失时按平台通用受众，不虚构账号人设」。 | 小歧义与缺省输入处理 | 输出仅正文，无 schema 风险 |
| `image-copy.md` | 低 | `:24` 改为「不输出绝对化用语/虚假承诺；改用具体画面看点、适用人群与体验描述（如『拍出了 X 的 Y 感』替代『最好/第一』）」；保留 schema。 | 负向禁例有正面替代动作 | schema 字段名与上限不变 |
| `video-copy.md` | 低 | ① `:13/:14` 补一句「`hook` 必须是 `voiceover` 首段原句或从其提炼且与首段一致」；② `:26` 同 `image-copy` 补正面替换方向；保留 `:24` 转写优先规则。 | 消除 hook 与口播首段不一致 | schema 不变 |
| `ref-prompts.md` | 低 | `:11` 改为「仍按全部角色输出（每个角色恰 1 条）；系统按角色库复用已有定妆照并跳过重画，无需在提示词内删减角色」，与 `:36` 规则一致；预设词块表保持与 `set-ref-prompts.md` 逐字同步，不在本轮重构。 | 消除全量/缺图输出歧义 | `characters-json` 不适用（本步 storyboard-json）；`shots[].id` 必须为角色名的契约不变；`:39` style 真源句保留 |
| `draft-note.md` | 不改 | 质量达标：结构/基线/事实溯源/自评/黑名单齐全且输入缺省有兜底；标签构成数字为示意，不构成误导性硬校验。 | — | — |
| `cover-note.md` | 不改 | 质量达标：形态判定、构图、禁文字、style_tail 真源、cover_text ≤14 一致、characters 固定空数组，`platform` 缺失安全。 | — | — |
| `set-profile.md` | 不改 | 质量达标：已含 series-setup 双槽位说明（`:7`）；schema 与 `set-json` 校验对齐；规则完整。 | — | — |
| `set-ref-prompts.md` | 不改 | 质量达标：视觉基调权威、空镜/单品、ID 逐字、无文字、negative 消费齐全；与 `ref-prompts` 预设表同步仅作维护提示。 | — | — |
| `title-card-bg.md` | 不改 | 质量达标且探针字面量契约脆弱（probe-m61 的 `"shots"`、`card_bg`、`绝不能出现任何文字`）；单镜无文字背景规则完整。 | — | — |

### 5.3 第二批 prompt-support（36 份）

| 文件 | 优先级 | 具体改法（改哪段 / 改成什么方向） | 预期质量收益 | 风险与不可动契约 |
|---|---|---|---|---|
| `script-audit.md` | 高 | ① `:54-59` 季演进验收补输入缺失处理：「输入未含季设计书/单集剧 → 本节逐项写 `N/A（未提供季设计/单集不适用）`，不得据此判 ✗，不得虚构季设计」；② `:52` 强度制补 1-10 锚点（结合 `:80` 证据要求：如钩子 8+=首场可逐字指认具体画面/台词；7=有钩子但证据依赖概括；<7=无具体画面或需环境铺垫），不改表格列；③ `:63` 黑名单保留示例。 | 消除单集误判与编造季设定；审查强度可复现 | 输出 Markdown 骨架（`# 深度审查报告` 等）被下游（人读/流程步骤）引用，不改章节标题；无探针内容断言 |
| `match-shots.md` | 高 | `:31-37` 重构固定段说明：把 `:34` 英文段拆成「场景/机位/布光/构图留白固定锚定（始终逐字照抄）」与「兜底人物外貌与服装句（仅当上游未提供底图/定妆照时追加）」两段；明确有底图时只用锚定段 + 英文差异句，不再写外貌句；同步修正 `:31`「整段原文照抄」为「按两段规则分别处理」；`motion_prompt`、`duration`、`characters` 规则不动。 | 消除「固定段含外貌」与「有底图不写外貌」的直接冲突，避免模型一半照抄一半省略导致换脸换装 | 同 §5.2 `match-brief`：输出喂 `match-day-brief::frames`（`match-day-brief.yaml:194-196` 之后消费 storyboard-json），`shots[].id/lines/duration/characters` 字段与 `lines` id 对齐规则不可动；英文固定段属生图输入，改写必须保持系列构图锚点（沙发/机位/灯光/背景陈设）与原有安全表述，非必要不删减场景元素 |
| `title-style.md` | 高 | ① `:9` 修正自查公式：明确 `font_px = 画布高 × size_pct`，`单行字宽预算 ≈ 画布宽 × 0.9 / 字符数`，按允许行数（标题可双行则 ×2）判断；给 1 个 1080×1920、18 字正文的算例，避免模型把字号压到下限；② 保留 `:17` `size_pct 0.008–0.06`、schema 的 `"styles"`/`"assign"`/`0.008`；③ `:40-44` 规则不动。 | 修复公式维度错误引发的字号整体偏小/可读性下降 | **probe-m61 字面量** `"styles"`、`"assign"`、`0.008`；`parseStylePlan` 要求 `styles` 非空数组、`assign` 下标整数且越界回退；字段名/枚举不变 |
| `edit-audit.md` | 中 | `:18`/`:48` 补目标时长缺失规则：「输入未提供目标时长时，本项只核对合计时长与分镜节奏自洽，判定写『未提供目标时长』不作为 ✗ 依据；无 `duration_sec` 按规则 4 估算并披露」；保留七项验收表与报告骨架。 | 避免无依据判不通过/虚构目标时长 | 输出 Markdown 章节被流程/人读消费；无探针内容断言 |
| `event-graph.md` | 中 | `:12` 增加短篇 fallback：「原著章数/事件量不足以支撑 8 条时，按实际主线产出（可少于 8 条），不得拆分无关 sub_events 凑数；在 overview 末尾注明实际条数原因」；保留 `kind` 至少 2 条转折/高潮（短篇不足时同样允许按实际并在 overview 说明？建议只放宽条数下限，保留质量下限）。 | 短篇小说不再被迫凑数/违反归并规则 | `graph-json` 校验只要求 `key_events` 非空、name/chapters 合法；无探针内容断言；输出仍为 JSON 对象 |
| `eval-consistency.md` | 中 | `:17-22` 后补 4 档评分锚（9–10 与参考高度一致/无明显缺陷；7–8 轻微偏差；5–6 明显偏差但仍可辨认；≤4 严重偏离或明显畸变），并给「无参考图」时按组内一致/描述的锚定说明；不改 schema、字段名与 `asset_id` 覆盖规则。 | 减少评分漂移，提升跨批次可比性 | `services/eval.ts:46-68` 解析 `scores[{asset_id,consistency,style,quality,note}]`，不出现额外 root 结构；note≤50 字与一位小数要求保留 |
| `review-data.md` | 中 | ① `:20` 明确「收藏与转发同时存在时相加；仅一列时取该列」，并说明列缺失按 `:15` 跳过文件；② `:21-22` 点明主指标（涨粉/互动率）与账号内分位排名固定按互动率的区别，排名用途写明「用于头尾分段展示」，不改变公式。 | 指标口径唯一、避免不同人/模型算出不同结果 | 输出 Markdown 报告骨架、置信门禁（≥5 篇等）不可动；无探针内容断言 |
| `canvas-advice.md` | 中 | `:34` 3-8 条改为「正常画布 3-8 条；画布过小（可提出的真实建议不足 3 条）允许 1-2 条，宁少不凑」，并在 `:36` 重申不得编造 `targetNodeId`/空话；其余不动。 | 消除小画布下被迫编造目标节点的伪建议 | `parseAdviceOutput`（`services/creation/advice.ts:124-199`）按 JSON 数组解析 `kind/targetNodeId/title/detail`；字段与枚举不变 |
| `adapt-video.md` | 中 | `:46-47` 风险自检补处置：「若发现夸大/诱导/站外导流表述，改为具体可兑现表达并保留原信息量，列明修改点；无法保留则给出替代句供用户裁决」；平台规则段与 `adapt-text` 保持同步（本轮不改规则内容，只加一条「与 adapt-text 平台规则同源」维护注释）。 | 风险发现后有明确动作，而非只标记 | 输出五节骨架（`# 发布文案 · {platform}`）与风险自检节不变；`draft/platform` 输入 key 不改 |
| `lines-cast-ep.md` | 中 | `:37` 删除「可按近义口语替换」，改为「基调词取表内词；表外情绪先按扇区×档位映射回表内词，不另造新词」；`:35` 补「输入/设定明确角色声线时以其为准，否则按年龄性别气质推导并逐句复用」；`lines-json` 字段与 est_ms 规则不动。 | 消除情绪词表自相矛盾；声线更稳定 | `lines-json` 校验：`lines[].text` 非空、`est_ms>0`、可选字段非空；`:43-53` 24 词表与 `:17-31` schema 不可动 |
| `lines-cast.md` | 中 | 同 `lines-cast-ep` 修 `:30` vs `:47` 矛盾；`:92` 改为「小标题/口头连接词：保留承载信息的转折，删除纯填充（如『接下来/那么』无信息时）」，消掉「可保留或删减」二选一；六维表与场景模板保留。 | 情绪标注口径统一；删改决策可复现 | 同 `lines-cast-ep`；`:48-78` 六维表与 `:80-88` 场景模板是 TTS 情绪消费输入，不删不改 |
| `adapt-audit.md` | 低 | `:3` 输入说明补「实际输入分段标题为 `--- 章节原文 / 文件名 ---` 与 `--- 改编产物 / 文件名 ---`」，与 `actions/adapt-audit.ts:86-98` 对齐；不变 schema/枚举。 | 输入对照更明确 | `parseAuditVerdict` 枚举 `kind`/`severity`、`{faithful,divergences}` 必须保留 |
| `match-lines.md` | 低 | 在 `:11` 后加一句「`max_sec_per_segment` 仅作上下文（生产单已按该上限分段），本步只做切分/转写与 est_ms 计算，不重新截断或改句」；规则 1-5 不动。 | 消除未使用输入引发的困惑 | `lines-json` 校验 + `id` `S3-L2` 编码规则与 `match-shots` 引用关系不可动 |
| `split-regex.md` | 低 | `:4/:11` 补「不得使用反引号或代码围栏包裹；只输出正则本体」；需先确认 `text_split` 处理无章标记/不匹配表达式的行为后，再决定是否补无章标记 fallback（若下游本来有报错提示，则不新增猜测性规则）。 | 降低模型模仿示例反引号导致正则解析失败 | 输出为单行正则，被 `novel-adapt::text_split` 消费；`loadTemplate`/probe-m9 只检查存在性；改动前先读 `text_split` 校验逻辑 |
| `adapt-text.md` | 不改 | 质量标杆：平台规则完整、输入缺失/不支持平台/跨形态/target_lang/protect_facts 全处理、删减留痕与风险分级 L1-L3 可执行。probe-m24 断言 `target_lang`。只维护注意：视频平台规则与 `adapt-video.md:10-25` 同源，改一处必须同步另一处。 | — | — |
| `chapter-events.md` | 不改 | 字段与 `event-json` 校验对齐，唯一素材边界与字符数明确，无缺陷。 | — | — |
| `plan-episodes.md` | 不改 | 覆盖校验、自检、物料包定义完整，与 `plan-json` 校验兼容。 | — | — |
| `style-extract.md` | 不改 | 输出格式/失败兜底完整；probe-m13 依赖「画风」；文本短、高信号，无改动收益。 | — | — |
| `entity-polish.md` | 不改 | 规则完整、有「很好看→具体特征」示例；probe-m13 依赖「润色」。 | — | — |
| `compliance-review.md` | 不改 | 规则完整；category 枚举被 probe-compliance-coverage 与 words.txt 双向锁定，任何类别改动必挂校验；质量与风险权衡不改。 | — | — |
| `continuity-extract.md` | 不改 | 字段契约密集且准确，防注入声明在位；下游 continuity 状态机与 m70 族强依赖，改动收益低风险高。 | — | — |
| `image-analyze.md` | 不改 | schema/不编造/文字转写/多图风格规则完整，与解析器一致。 | — | — |
| `video-analyze.md` | 不改 | 时间轴/shot_type 可选/无转写兜底/一位小数规则完整，与解析器一致。 | — | — |
| `video-storyboard.md` | 不改 | 反推分镜规则、字段 `visual` 为 `parseStoryboardDraft` 必要输入，probe-m58 断言 `storyboard|分镜`；模板与规划期复用两处，质量达标。 | — | — |
| `memory-summary.md` | 不改 | 段头与 `buildMergeInput` 一致，压缩/保留/剔除规则完整，服务端有非空与 1.5 倍超限护栏。 | — | — |
| `restock-topics.md` | 不改 | 依据分级、形态/钩子枚举、条数/查重/禁承诺完整，`[主题推断]` 兜底充分。 | — | — |
| `match-research.md` | 不改 | 检索事实底线、来源链接、未核实兜底与禁预测规则明确，输出样例具体。 | — | — |
| `match-overlays.md` | 不改 | 贴片字段、位置枚举、重叠约束、条数上限与缺数据不猜规则完整。 | — | — |
| `lines-timing.md` | 不改 | 与 subtitle 解析器兼容、时间单调与重叠阈值安全，规则清晰。 | — | — |
| `translate-lines.md` | 不改 | id/text 回传、单行精炼不合句、纯符号原样复制，解析宽容且可回退。 | — | — |
| `translate-text.md` | 不改 | 结构保留、专名格式、术语统一、zh→zh 润色规则完整。 | — | — |
| `agent-route.md` | 不改 | 当前「plan 直执行」版本为有效状态（用户要求保留）；四类判定/三形态、物化输入、clarify 规则完整；`四类判定`/`三种形态` 的表述小瑕疵不值得触碰已定稿文件。 | — | — |
| `roles/planner.md` | 不改 | 人设/语气/边界与 `roles.ts` 注册能力一致，probe-m61/m63 回归依赖四角色可读。 | — | — |
| `roles/screenwriter.md` | 不改 | 同上，职责边界与模板子集一致。 | — | — |
| `roles/storyboard.md` | 不改 | 同上，视觉链与「只依据真实可见内容」口径准确。 | — | — |
| `roles/operator.md` | 不改 | 同上，发布复盘职责与成本语气清楚。 | — | — |

### 5.4 不改清单与理由（按类别汇总，仍全部计入 61）

- **质量已达标、无明显缺陷**：`draft-note.md`、`cover-note.md`、`set-profile.md`、`set-ref-prompts.md`、`title-card-bg.md`、`adapt-text.md`、`chapter-events.md`、`plan-episodes.md`、`style-extract.md`、`entity-polish.md`、`image-analyze.md`、`video-analyze.md`、`video-storyboard.md`、`memory-summary.md`、`restock-topics.md`、`match-research.md`、`match-overlays.md`、`lines-timing.md`、`translate-lines.md`、`translate-text.md`、`roles/planner.md`、`roles/screenwriter.md`、`roles/storyboard.md`、`roles/operator.md`（24 份）。
- **探针/契约脆弱、改动风险高于收益**：`compliance-review.md`（枚举被 probe 与 words.txt 锁死）、`continuity-extract.md`（下游状态机字段契约）、`title-card-bg.md`（probe-m61 三字面量）、`video-storyboard.md`（probe-m58 + 规划期复用）、`style-extract.md` / `entity-polish.md`（probe-m13 关键子串）。其中部分同时属于质量达标。
- **用户指定/当前有效状态**：`agent-route.md`（保留 plan 直执行与去掉人工批准确的现状，不还原）。

### 5.5 建议实施顺序与验收

1. **P0（先修矛盾/契约漂移，低风险）**：`creation-plan.md`、`script-ep.md`、`storyboard-ep.md`、`storyboard-narrative.md`、`inline-note.md`、`char-profile.md`、`match-brief.md`、`match-shots.md`、`title-style.md`、`script-audit.md`。这一组同时涉及跨步一致性与下游硬约束，优先落地能直接减少「模型拿到互相冲突指令」的返工。
2. **P1（补可执行判据与缺失输入 fallback）**：`publish-note.md`、`monetize-structure.md`、`series-setup.md`、`plan-video.md`、`adapt-script.md`、`article-draft.md`、`cover-talking.md`、`topic-radar.md`、`edit-audit.md`、`event-graph.md`、`eval-consistency.md`、`review-data.md`、`canvas-advice.md`、`adapt-video.md`、`lines-cast-ep.md`、`lines-cast.md`。
3. **P2（低优先级清理与小歧义）**：`quick-script.md`、`draft-talking.md`、`image-copy.md`、`video-copy.md`、`ref-prompts.md`、`adapt-audit.md`、`match-lines.md`、`split-regex.md`（后者先核对 `text_split` 行为再决定是否加 fallback）。
4. **验收口径**：
   - 61 份文件仍为 57+4，未增删改名；`BUILTIN_PROMPT_NAMES.size === 56` 不变；`match-*.md` 5 份未动内置身份。
   - §2.2 全部字面量存在性核对通过；`probe-m61/m60/m59/m58/m24/m13/probe-compliance-coverage/probe-m9/probe-asset-origin` 全绿；`validate:templates` 通过。
   - `workspace/prompts/agent-route.md` 内容仍为 plan 直执行版本（未被还原）。
   - 本轮不要求真实付费 LLM 端到端；若后续要做质量回归，建议按文件抽样：`script-ep`（R15/自检）、`storyboard-ep`（location/sets）、`storyboard-narrative`（景别）、`title-style`（排版 parse）、`match-shots`（固定段）、`monetize-structure`（JSON 校验）各跑一次离线契约 + 至少一次桩/离线验证；真实模型验证另按仓库付费审批流程执行。
   - 收尾清理 `.superpowers/tmp-audit/` 临时输出，不留临时文件；不 commit/push（除非用户另行授权）。

## 6. 附：本次审计方法与核对记录

- 文件计数命令：`find workspace/prompts -maxdepth 1 -name '*.md' | wc -l` → `57`；`find workspace/prompts/roles -maxdepth 1 -name '*.md' | wc -l` → `4`；合计 61。
- 提示词引用反查：对 `apps/server/src`、`apps/server/scripts`（含 `probes/`）、`workspace/templates` 全量检索 61 个文件名；`loadPromptTemplate` 调用点穷举见 §2.3/§2.4；模板 `prompt_tpl` 映射见 §1.2。
- 探针字面量：逐文件读取 `probe-m61.ts`、`probe-m60.ts`、`probe-m59.ts`、`probe-m58.ts`、`probe-m24.ts`、`probe-m13.ts`、`probe-compliance-coverage.ts`、`probe-m9.ts`、`probe-m8.ts`、`probe-m23.ts`、`probe-asset-origin.ts`，并核对 `probes/m70-m74` 的 prompts 复制逻辑。
- 外部来源抓取状态：OpenAI Help 页面直抓成功（2026-12-18）；Anthropic context engineering 文章直抓成功（2026-12-18）；Google Gemini 官方文档直抓被网络拒绝，改用 WebSearch 官方索引摘要（URL 见 §3.1）。
- 未修改 `workspace/prompts/` 下任何文件；仅在 `docs/analysis/` 生成本交付文件，临时目录 `.superpowers/tmp-audit/` 已删除。
