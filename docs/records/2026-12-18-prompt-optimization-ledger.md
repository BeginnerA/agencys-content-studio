# 提示词第一批（prompt-core）优化台账

> 后续状态（2026-12-25）：本稿原位于 `docs/analysis/`，按 records 目录约定迁入本目录，文件名未改。正文里的旧路径属起草当时原文，按「历史路径读法」不回改。

- 日期：2026-12-18
- 依据：`docs/analysis/2026-12-18-prompt-quality-audit.md` §5.2（25 份核心创作类）
- 范围：仅修改 `workspace/prompts/` 下 20 份核心创作提示词；未增删改名任何文件；未触碰 `workspace/templates/`、`apps/server/`、`apps/web/`、内置清单、`agent-route.md`、`roles/*.md` 及其余非本批提示词；未 commit/push
- 结果：20 份按方案落盘；5 份审计标「不改」保持原样；字面量/文件数机械核对通过；模板校验与 11 枚定向探针全绿

## 一、逐文件改动记录

| 文件 | 改了什么 | 为何改 / 收益 |
|---|---|---|
| `script-ep.md` | ① 输入说明删去内部里程碑号 `M60`；② 规则标题去掉「来自方法论沉淀」；③ 合并原规则 2/3 的反转密度重复表述（每 2-3 场景与每 15-20 秒两口径合为一条）；④ R15 自检补 A/B/C/D 四类禁用样句与替换正例（含替换句示例）；⑤ 自检注释补 1-10 强度锚点（8-10 / 7 / <7 三档可观察判据），HTML 注释字段名不变 | 关键质量判据可操作、自评不放水；去重复规则与内部术语噪声；保留 `R19`、`商业结构设计.json`、`paywall_candidate` |
| `adapt-script.md` | ① 同样为 R15 补禁用样句与替换正例；② 把原规则 3（节奏）与原规则 5（反转密度 R16②）合并去重并顺延编号；③ `self_check` HTML 注释新增 `全覆盖={是|否} key_moments={是|否}` 两字段并补强度锚点与判定说明（已 grep 确认全仓无 `self_check`/`shots_estimate` 解析器，HTML 注释向后兼容） | 硬约束（规则 1 全覆盖/key_moments）进入可自检面；消除重复稀释；保留既有 Markdown 骨架与注释格式 |
| `storyboard-ep.md` | ① `location` 权威源统一为输入 `sets` 档案 `name` 逐字一致（其来源即设定包场景视觉卡），档案无对应项才自由描述，输入说明/schema/规则 3 三处同步；② 未给画风基准时兜底由「短剧通用基调」改为确定性串 `3d 皮克斯风格, 高细节, 电影感布光, 8k`（与 `ref-prompts.md` 预设兜底同串，schema 示例同值）；③ 规则 1 明确场次 1-3 镜上限优先于按说话人逐句切分，超 3 镜时合并同一说话人连续句或非对白过渡 | 消除场景名/风格源自相矛盾；消除说话人切镜与每场 1-3 镜、12-20 镜的规则冲突；保留 `商业结构落镜`、`opening_hook` 与 schema 字段 |
| `storyboard-narrative.md` | ① 输入说明补分镜包 `shots[].lines` 字段及用法：按对应 shot 的 `lines` 回剧本定位、同一句只转写一次、与剧本冲突以剧本逐字为准并在核对表披露；② 规则 2 将景别覆盖明确为质量检查项（同场 ≥3 镜时尽量 3 种，不足时披露不判不合格，不改镜头）；③ 情绪基调词补「与台词环节情绪基调词尽量同源」 | 消除「硬规则无法满足」的自相矛盾；降低台词错配/重复；不改镜头序列与输出结构 |
| `creation-plan.md` | ① 方案 `message` 由「提醒确认后才制作」改为「告知系统将按方案直接开始制作」（与 `agent-route.md` 现行直执行口径一致）；② `:3-5` 高密度单段拆为「范围与形态 / 信息不足与修改 / 输出 JSON」三小标题（内容未删减）；③ 文末补 1 行输出前自查（ID 唯一、每句台词归属一镜、lines 顺序一致、总时长求和） | 修复对外契约与直执行现状漂移；长段落关键限制更清晰；保留 `开场纪律`、`前 3 秒`、`30–90 秒`、`最多 16 个`、`1–48 项`、`每镜 1–15 秒` 且无 `30–60` |
| `inline-note.md` | ① 风格由「与封面同系」改为固定风格串「清新明亮的社交媒体插画质感」（与 `cover-note.md:29` 同串），说明逐字写入 style_tail 并并入 image_prompt；② 补要点/章节少于 `image_count` 的 fallback：同一要点拆前后景/子画面补足、禁止重复要点、仍不足则少出并在首个 action 写「实际 N 张：要点不足」；③ schema `style_tail` 示例与规则 1 同步 | 消除要求与封面同系但模板只传 draft+image_count 的不可达约束；避免张数不足时的死循环/重复图；字段名、action 约定不变 |
| `publish-note.md` | ① 铁律 6 改为逐条对照 `draft` 正文数据/案例，输入含原始素材或 adapted 时同步对照，未收到原始素材注明「基于定稿正文整理，未对照原始素材」；② 封面文案缺失时提炼上限由 ≤12 改为 ≤14（与 `cover-note.md` 对齐），骨架括注与规则 4 同步 | 消除对模板不传的 `material` 输入的幻觉引用；统一封面文案口径；输出骨架不变 |
| `char-profile.md` | ① 输入说明补「series-setup 模板 `script` 槽位放入的是系列设定包，此时以其为唯一权威」（对齐 `set-profile.md:7` 措辞），并同步首段与规则 2 的「输入含系列设定包时（无论 setting 还是 script 槽位）」；② 规则 5 `voice_desc` 改为输入已明确声线时以其为准，未明确时按口径推导，去掉「与台词环节 voice_hint 同口径」的不可兑现声明 | 修复 series-setup 初建档权威源识别错位；消除与台词步骤先后关系导致的失实一致性承诺；`characters-json` 字段不变 |
| `match-brief.md` | ① 「自我抵押」补一句业务定义与示例（主播以自己信誉为判断作保、公开认领结论与对错，例：「这场我自我抵押，只讲一场冷门，讲完就认，错了不躲」）；② 四步名保留原词，补释义：「主队虽却」＝先摆主队纸面强项再用数据转折点出隐忧，「客队虽但」＝先摆客队可取之处再转折说明为何仍难占优，并给示例段名与示例句 | 关键必含结构与四步正文可稳定执行；语义取自仓库成品样例 `workspace/projects/86/texts/1797240378823-生产单.md`（段 1「这场我自我抵押…讲完就认」、段 3/4「主队虽却」、段 5/6「客队虽但」）；输出六段骨架与段头格式未动 |
| `plan-video.md` | ① 修正错字「断新危机征兆」→「埋新危机征兆」；② §7 单集节奏规划补一致性约束：「每集一句话须与 §4 分集钩子表同集一致，以 §4 为准」 | 去错字；消除两份逐集表（§4/§7）漂移；13 题材表、弧光机械核对、事实溯源与骨架编号未动 |
| `series-setup.md` | ① 规则 7 改为「每核心角色要素齐全（动机／说话方式与口头禅／弧光／情感锚点／与主角关系），反派角色另标档位」；② 规则 1 补「分集地图每集钩子须与整季设计书对应集一致」；③ 文末输出前补 4 条「输出前自检」（全集覆盖、连续 2 集基因不同与悬念成链、§二/§七一致、人物引擎与设定卡说话方式逐字一致），不改文档骨架 | 修复规则与 §三 对非反派只有五项的冲突；长输出增加可自查面；保留 `商业结构设计`、`ending_cliffhanger` 与 `<!-- series: … -->` |
| `monetize-structure.md` | ① 输入说明改为「`episodes`：计划集数（与输出 `episodes.length` 严格一致）」；② 定序：先定 `free_episode_range`（按集数规模取行业经验档，如 12 集取前 4 集），窗口内一律 false，窗口外按剧情强度标 `paywall_candidate`，删除「到首个强悬念收口前」的循环表述；③ 规则 4/5 次序对调并重编号；④ 自检补「先定窗口再选卡点、窗口外有可标集时至少 1 个 true」一条 | 消除输入语义错位与免费窗口/卡点互定义的循环；保留全部 probe 字面量与 `monetization-json` 字段 |
| `article-draft.md` | 事实溯源补第 4 条：篇幅不足时通过方法展开、步骤细化、场景化举例补足；禁止同义重复凑字；仍达不到字数下限时如实交付不注水 | 降低 ≥1500 字硬下限 + 禁编造数据叠加诱发的注水与 AI 味；骨架与 Word 计数规则不变 |
| `cover-talking.md` | schema 与规则 5 统一为 `cover_text ≤14 字`（抖音/快手/视频号 ≤12 字，B 站 10–14 字），删除原「≤12 字」与 B 站 14 字并存的双上限 | 消除同一字段两个上限；字段名 `id/cover_text/duration_sec` 不变 |
| `topic-radar.md` | 仅在 14 类 genre 枚举后追加一句映射说明（与 `plan-video` 13 题材表就近对照：逆袭→励志逆袭、悬疑→悬疑探案、古装→古装宫廷、科幻→软科幻；策划表另有霸道总裁/末日重生/喜剧 时选题侧按就近类目标注，差异以策划案为准）；**未改枚举本身** | 有仓库证据的最小一致性澄清；两表是否为同一字典属产品口径决策，已列待确认（见下） |
| `quick-script.md` | 门禁自评维度「标题 20」改名「开头钩子 20（无标题字段，按首句评估）」 | 消除自评维度与输出无标题字段的语义误导；输出契约不变 |
| `draft-talking.md` | ① 门禁自评维度同 `quick-script` 改名；② 痛点共鸣补「profile 缺失时按平台通用受众，不虚构账号人设」 | 小歧义与缺省输入处理；输出仅正文，无契约风险 |
| `image-copy.md` | 规则 4 由纯禁止改为禁绝对化用语/虚假承诺，并给正面替代动作（具体画面看点、适用人群与体验描述，示例「拍出了 X 的 Y 感」替代「最好/第一」） | 负向禁例有可执行替代；schema 字段与上限不变 |
| `video-copy.md` | ① 规则 2 补 `hook` 必须是 `voiceover` 首段原句或与其一致的精炼句，不得另起矛盾说法；② 规则 5 同 `image-copy` 补正面替换方向 | 消除 hook 与口播首段不一致；schema 不变 |
| `ref-prompts.md` | 智能复用说明改为「仍须为全部角色输出（每个角色恰 1 条），系统按角色库复用已有定妆照并跳过重画，无需在提示词内删减角色」，与规则 1 一致；预设词块表未动 | 消除「只需缺图角色」与规则 1「输出=档案角色数」的张力；`shots[].id` 契约不变 |

## 二、未改项及原因

### 审计标「不改」的 5 份（均未触碰）
- `draft-note.md`、`cover-note.md`、`set-profile.md`、`set-ref-prompts.md`、`title-card-bg.md`：按审计 §5.2 判定质量已达标或探针字面量契约脆弱（`title-card-bg.md` 被 probe-m61 锁定 `"shots"`、`card_bg`、`绝不能出现任何文字`），保持原样。
- `title-style.md`：不在本批范围，未动。

### 本批范围外（未触碰）
- 分析提取类、转换适配类、路由/角色类（含 `agent-route.md`、`roles/*.md`）及辅助/结构化类共 36 份，留给第二批 `prompt-support`。
- 仓库既有无关 dirty 文件（`apps/server/`、`apps/web/` 等）未改动、未还原。

## 三、契约守护核对结果

机械检查（inline node 脚本逐文件 `includes` 自查，未落临时文件）：
- 文件数：`workspace/prompts/*.md` = 57，`roles/*.md` = 4，合计 61；`git ls-files workspace/prompts` = 61；内置清单 `.md` 引用计数 = 56；未增删改名。
- 字面量存在性全部通过：`script-ep`（`R19`/`商业结构设计.json`/`paywall_candidate`）；`storyboard-ep`（`商业结构落镜`/`opening_hook`）；`creation-plan`（`开场纪律`/`前 3 秒`/`30–90 秒`/`最多 16 个`/`1–48 项`/`每镜 1–15 秒`，且不含 `30–60`）；`series-setup`（`商业结构设计`/`ending_cliffhanger`）；`monetize-structure`（`monetization-json`/`ending_cliffhanger`/`发布平台决定`/`paywall_candidate`/`free_episode_range`）；另复核 `title-card-bg`、`title-style`、`video-storyboard`、`adapt-text`、`style-extract`、`entity-polish` 未受影响。
- 输入 key 未新增模板不传的输入：`prev_script`、`chapter_events`、`setting`、`script`、`sets`、`draft`、`image_count` 等与模板 `inputs` 一致；`publish-note`、`inline-note`、`char-profile` 已去掉依赖缺失输入的写法。
- 各提示词 JSON schema 字段名/类型/枚举/输出骨架与 HTML 注释格式均未变更（`adapt-script` 仅在既有 `self_check` 注释内追加字段）。

## 四、命令与真实输出摘要

1. `pnpm --filter @acs/server validate:templates`
   - 结果：`模板校验：17 份 / 127 步 · 0 错误 · 0 警告`，`GATE1=ACTIVE`，`RC=0`
2. `cd apps/server && npx tsx scripts/run-probes.ts --only=m60,m61,m59,m58,m24,m13,compliance-coverage,m9,asset-origin,m8,m23`
   - 结果：`TOTAL 927 断言全绿 / 11 探针 / 跳过 12`，`RC=0`（m8 140、m9 122、m13 151、m23 92、m24 124 跳 12、m58 53、m59 25、m60 31、m61 130、asset-origin 31、compliance-coverage 28）
3. `pnpm check:comments`
   - 结果：`注释门禁通过：1082 个文件无外部编号指针`，`RC=0`
4. 字面量与文件数机械核对：全部通过（见第三节）；未在 `.superpowers/tmp-audit/` 生成临时文件，无清理项。

## 五、待确认项

1. **`match-brief.md` 业务术语**（**已由用户全部授权/产品定案，2026-12-18**）：产品确认按现行释义保留（以仓库成品样例 `workspace/projects/86/texts/1797240378823-生产单.md` 推定：自我抵押＝以信誉作保公开认领判断与对错；主队虽却/客队虽但＝先立强项再转折的论据结构），`match-brief.md` 不改。
2. **`topic-radar.md` 与 `plan-video.md` 题材字典**（**已由用户全部授权/产品定案，2026-12-18**）：以 `plan-video.md` 现有 13 题材表为唯一字典（都市情感/霸道总裁/甜宠/重生穿越/战神归来/古装宫廷/励志逆袭/家庭伦理/萌宝/悬疑探案/软科幻/末日重生/喜剧），`topic-radar.md` 视频形态 genre 枚举改为同一 13 类并删除旧 14 类与就近映射说明，补「同一字典，奇幻/职场归入最接近题材、不另立类目」；`plan-video.md` 13 题材表不动。
3. **付费窗口默认比例（`monetize-structure.md`）**（**已由用户全部授权/产品定案，2026-12-18**）：默认建议窗口为总集数约前 1/3（向上取整，至少 1 集），12 集取 `[1,4]`、24 集取 `[1,8]`，可被项目输入覆盖；已写入规则 4。

---

# 第二批 prompt-support 优化台账（2026-12-18）

- 依据：`docs/analysis/2026-12-18-prompt-quality-audit.md` §5.3（第二批 36 份）
- 范围：仅修改 `workspace/prompts/` 下 14 份有证据缺陷的提示词；第一批 20 份与其余 22 份「不改」文件、`roles/*.md`、`agent-route.md` 等均未触碰；未增删/改名任何提示词文件；未改模板/代码；未 commit/push
- 结果：14 份按方案落盘（其中 `split-regex` 只补反引号/围栏禁令，不加无下游支持的 fallback）；契约与探针全部通过

## 一、逐文件改动记录（第二批）

| 文件 | 改了什么 / 依据 | 收益 |
|---|---|---|
| `script-audit.md` | ① §四强度制补 1-10 可观察锚点（8+＝首场可指认具体画面/台词或反转有当众落差；7＝可指认具体场次台词但冲击一般；<7＝依赖概括或环境铺垫）；② §五补 N/A 规则：输入未含季设计书或单集剧时三项写「N/A（未提供季设计/单集不适用）」，不判 ✗、不虚构、不计入总评；③ 审查规则 2 同步「不计标 N/A 的项」 | 强度可复现、单集不虚构季设计也不被误判需修订；章节标题与报告骨架未变 |
| `match-shots.md` | 将原单段英文拆为「场景/机位/布光/构图留白锚定段（始终逐字照抄）」与「兜底人物外貌与服装句（仅未传底图时追加）」；无底图时按原文语序（首句→兜底句→其余句）拼接，有底图只用锚定段、不再写外貌句；两段英文内容逐字保留原句（含安全表述、沙发/灯光/背景锚点、No text/no watermark/no stickers） | 消除「固定段必须整段照抄」与「有底图不要另写发型衣服」的直接冲突；`shots[]` 契约、`id/lines/duration/characters` 规则未动 |
| `title-style.md` | ① 依据 `subtitle.ts`/`subtitle-wrap.ts`/`subtitle-style.ts` 实际口径重写可读性自查：`font_px ≈ max(16, round(画布高 × size_pct))`、单行可容纳字数 = `floor(画布宽 × 0.9 / font_px)`（实为每侧 5% 边距、CJK 字宽系数 1.0），按允许行数（标题双行/正文单或双行）校验，并给 1080×1920、18 字标题、size_pct 0.045 vs 0.06 的算例；② 硬性约束更正为「越界数值被夹到边界（size_pct 夹到 0.008–0.06），非法类型/颜色丢弃回退基线」（对应 `sanitizeSubtitleStyle` clamp 与 `buildSubtitleStyle` 的 `Math.max(16, round(H×pct))`）；③ 保留 `"styles"`、`"assign"`、`0.008` 与 schema/规则 1-5 | 修复公式维度缺失（字号未乘画布高）与忽略双行的判断错误；模型不再把字号压到过小或写越界值；字段/枚举/上限未动 |
| `edit-audit.md` | ① 验收表「时长与节奏」行补：输入未提供目标时长时只核对合计时长与分镜节奏自洽，判定写「未提供目标时长」，不据此判 ✗；② 核查规则 4 同步该规则，并保留无 `duration_sec` 按规则 4 估算披露 | 消除对模板不传的目标时长的幻觉判定；七项清单与报告骨架不变 |
| `event-graph.md` | 归并规则 2 补短篇 fallback：原著章数/事件量不足以支撑 8 条时按实际主线产出（可少于 8 条），不得拆分无关 `sub_events` 凑数，并在 `overview` 末尾注明实际条数原因 | 短篇不再被迫凑数或违反归并规则；`graph-json` 校验字段与 schema 未动 |
| `eval-consistency.md` | 评分维度后补 4 档评分锚（9–10 高度一致无明显缺陷 / 7–8 轻微偏差 / 5–6 明显偏差仍可辨认 / ≤4 严重偏离或明显畸变），并说明无参考图时 consistency 按组内多图与文字设定一致程度套用同锚 | 减少评分漂移、提升跨批次可比性；`scores[{asset_id,consistency,style,quality,note}]` 与字段规则未动 |
| `review-data.md` | ① 数据解析与指标口径明确：收藏与转发同时存在时相加，仅一列时取该列；互动率公式写为（点赞+评论+收藏数+转发数）÷ 曝光；② 说明主指标（涨粉/互动率）与账号内分位排名的区别：排名固定按互动率、用于「单篇盘点」头尾分段展示；保持每条数字可回溯 | 消除「收藏或转发」口径歧义和主指标/排名基准混淆；报告骨架、置信门禁与公式结构未变 |
| `canvas-advice.md` | 规则 3 补：画布过小或可提出的真实建议不足 3 条时允许 1-2 条，宁少不凑，不得编造 `targetNodeId` 或方法论空话 | 小画布不再被迫凑假建议；JSON 数组 schema 与 `kind` 枚举未动 |
| `adapt-video.md` | 「风险自检」括注补处置：发现夸大/诱导/站外导流时逐项给出改写后的合规表述并保留原信息量、列明修改点；无法不丢信息改写时给出替代句供用户裁决 | 风险发现后从「只标记」变为可执行处置；五节输出骨架与平台规则未动 |
| `lines-cast-ep.md` | ① 标注规则 3 基调词改为「只取 24 词表内词，不按近义口语另造新词；表外先归扇区×档位再取对应行」；② 规则 2 `voice_hint` 补「输入/设定已明确角色声线时以其为准，否则按年龄/性别/气质推导并逐字复用」 | 消除「可按近义口语替换」与「基调词不脱离本表」的矛盾；24 词表、`lines-json` schema 与六维表未动 |
| `lines-cast.md` | ① 标注规则 3 基调词同 `lines-cast-ep` 统一；② 规则 2 补输入/设定明确声线时以其为准；③ 切句规则 2 改为可判定口径：「口头连接词只保留承载转折或信息量的（如『但』『其实』），删除纯填充（如无信息的『接下来』『那么』）」 | 情绪词口径统一、连接词删留有判据；六维映射表、场景模板与 schema 未动 |
| `adapt-audit.md` | 首段补实际输入分段标题：`--- 章节原文 / 文件名 ---` 与 `--- 改编产物 / 文件名 ---`（对应 `actions/adapt-audit.ts` 注入格式） | 输入对照更明确；`{faithful,divergences}` schema 与枚举未动 |
| `match-lines.md` | 输入说明 `max_sec_per_segment` 补「仅作上下文：生产单已按该上限分段；本步只做切分/转写与 est_ms 计算，不重新截断或改句」 | 消除未使用输入引发的困惑；`lines-json` 与 id 编码规则未动 |
| `split-regex.md` | 输出要求 1 补「不得用反引号包裹或放在代码围栏里（反引号会被当成正则字符）」。先读 `pipeline/actions/text-split.ts`：`extractRegexCandidate` 会剥围栏并取首个非空行，行内反引号会被保留为正则字面字符，编译本身不报错但匹配不到章节标题（并非编译失败）；无章标记时整文单章并由 `min_chapters` 抛错指引，故**不加** fallback 规则 | 降低反引号导致正则匹配不到章头；不发明下游不支持的表达式约定 |

## 二、第二批未改项及原因

- 审计/任务标「不改」的其余文件（含 `agent-route.md`、`roles/*.md`、`compliance-review.md`、`continuity-extract.md`、`adapt-text.md`、`video-storyboard.md`、`style-extract.md`、`entity-polish.md`、`image-analyze.md`、`video-analyze.md`、`chapter-events.md`、`plan-episodes.md`、`restock-topics.md`、`match-research.md`、`match-overlays.md`、`memory-summary.md`、`lines-timing.md`、`translate-lines.md`、`translate-text.md`、`title-card-bg.md` 等）：按审计保持原样。
- 第一批已改 20 份：未改动、未回退（`git diff` 显示两批合计 34 份改动 = 20 + 14）。
- `split-regex.md` 的「无章标记 fallback」：已有 `min_chapters` 拦截与可读报错，不另加猜测性规则。

## 三、第二批契约守护核对结果

- 文件数：`workspace/prompts/*.md` = 57，`roles/*.md` = 4，合计 61；`git ls-files workspace/prompts` = 61；内置清单 56 不变；本批改动文件数 = 14。
- 字面量与契约：`title-style.md` 保留 `"styles"`、`"assign"`、`0.008`；第一批全部探针字面量复核通过（`script-ep`、`storyboard-ep`、`creation-plan` 无 `30–60`、`series-setup`、`monetize-structure`、`title-card-bg`、`video-storyboard`、`adapt-text`、`style-extract`、`entity-polish`）；`match-shots.md` 保留 `shots`/`image_prompt`/`motion_prompt`/`duration`/`characters` 及原英文锚点句与安全表述。
- 各文件既有输出骨架、JSON schema 字段名/类型/枚举/上限、Markdown 章节标题未变；`title-style.md` 公式已按 `subtitle.ts`/`subtitle-wrap.ts`/`subtitle-style.ts` 源码口径校对。

## 四、第二批命令与真实输出摘要

1. `pnpm --filter @acs/server validate:templates`
   - `模板校验：17 份 / 127 步 · 0 错误 · 0 警告`，`RC=0`
2. `cd apps/server && npx tsx scripts/run-probes.ts --only=m60,m61,m59,m58,m24,m13,compliance-coverage,m9,asset-origin,m8,m23,m19,m25`
   - `TOTAL 1493 断言全绿 / 13 探针 / 跳过 19`，`RC=0`（在第一批 11 枚基础上加跑与本批相关的 `m19` 408 断言、`m25` 158 断言跳 7）
3. `pnpm check:comments`
   - `注释门禁通过：1083 个文件无外部编号指针`，`RC=0`
4. 机械核对（inline node 脚本 `includes` 自查）：文件数 57+4=61、内置 56、探针字面量全部存在、`title-style` 三字面量在文；未在 `.superpowers/tmp-audit/` 留临时文件。

## 五、第二批待确认项

1. `title-style.md` 算例中「正文按单行/双行」的允许行数，服务端 `wrapSingleLine` 会在超出 `maxChars` 时按标点硬换行（不设硬性行数上限）；当前提示词以「标题可双行、正文单/双行」作为设计约束属产品观感口径（**已由用户全部授权，2026-12-18**：维持现行设计，如需更严格限制另立需求）。
2. `split-regex.md` 无章标记场景目前依赖 `min_chapters` 抛错并给出调整指引；若后续希望 AI 输出「未识别到章标记」信号或自动降级单章，需要改代码/模板，不在本提示词批次范围内（**已由用户全部授权，2026-12-18**：维持现状，文件不改）。

---

## 六、审校修订（第二轮）

按独立评审发现修订 5 个提示词与台账 1 处表述，仅改以下内容，未触碰其它文件与第一批其它改动：

1. `publish-note.md`：输出骨架「## 溯源检查」括注与铁律 6 统一为可同时成立的单一口径——始终注明「基于定稿正文整理，未对照原始素材」，若正文确无外部数据/事实引用（纯经验/观点）再补注「通用知识创作，无外部事实引用」；去掉「输入含原始素材或 adapted 时同步对照」与骨架中并列二选一的旧措辞。骨架结构不变。
2. `script-audit.md`：在「## 四、内容吸引力验收」标题与表头之间、§五 N/A 说明行与表头之间各补一个空行（仅补空行，不改文字），确保 Markdown 表格严格解析成立。
3. `match-shots.md`：首段补「无底图时按下方说明在锚定段中插入兜底句，随后用英文追加本镜的差异内容（手势位置、表情、贴片留白区）」，消除首段「只在该段之后追加」与下方「插入 `medium framing.` 之后」的顺序张力；英文固定段与兜底句内容未改。
4. `inline-note.md`：要点不足 fallback 的 action 写法统一为「仍以『第 1 张：…』开头，在其后追加『（实际共 N 张：要点不足）』」，输入说明、规则 1、规则 5 三处措辞同步；JSON schema 字段与 style 串未改。
5. `topic-radar.md`：正文内部模板名「（plan-video）」改为面向用户的「后续进入视频策划时按就近对照策划环节的 13 题材表」；14 类枚举与映射语义未改。
6. 台账更正：第二批 `split-regex.md` 条目由「导致 compileChapterRegex 编译失败」改为事实口径——行内反引号会被保留为正则字面字符，编译不报错但匹配不到章节标题（并非编译失败）。

复跑结果（2026-12-18）：
- `pnpm --filter @acs/server validate:templates` → `模板校验：17 份 / 127 步 · 0 错误 · 0 警告`，RC=0。
- 机械核对：文件数 57+4=61、tracked=61、内置清单 `.md` 引用 56；全部探针字面量在文（含 `creation-plan` 无 `30–60`、`title-style` 三字面量、`publish-note` 新口径两短语、`topic-radar` 无 `plan-video`）；`script-audit.md` 第 46/57 行为空行（人工确认表格前空行在位；该文件无探针内容断言）。
- `cd apps/server && npx tsx scripts/run-probes.ts --only=m60,m61,m59,m58,m24,m13,compliance-coverage,m9,asset-origin,m8,m23` → `TOTAL 927 断言全绿 / 11 探针 / 跳过 12`，RC=0。

---

## 七、定案落地（2026-12-18，用户全部授权）

1. **题材字典统一**：`topic-radar.md` 视频形态 genre 枚举改为与 `plan-video.md` 13 题材表一致的 13 类（都市情感/霸道总裁/甜宠/重生穿越/战神归来/古装宫廷/励志逆袭/家庭伦理/萌宝/悬疑探案/软科幻/末日重生/喜剧），删除原 14 类枚举与就近映射说明，补「与视频策划的题材表为同一字典；奇幻、职场类选题归入最接近的题材（如奇幻→软科幻或古装宫廷、职场→都市情感或励志逆袭），不另立类目」；`plan-video.md` 13 题材表未动（无错字）。
2. **免费窗口默认档**：`monetize-structure.md` 规则 4 明确默认建议窗口为总集数约前 1/3（向上取整，至少 1 集），12 集取 `[1,4]`、24 集取 `[1,8]`，可被项目输入覆盖；JSON schema、字段与自检结构未动。
3. **`match-brief.md` 术语**：产品确认按现行释义保留，文件未改。
4. **`storyboard-narrative.md` 景别覆盖**：产品确认维持「质量检查项 + 披露、不改镜头、不判不合格」，文件未改。
5. **行尾归一**：将 `workspace/prompts/match-brief.md`、`match-lines.md`、`match-shots.md` 工作树文件转为 CRLF（仅换行符，字节内容除行尾外逐字一致）；`git ls-files --eol` 三份均为 `w/crlf`。
6. 复跑结果：`validate:templates` 17 份 / 127 步 · 0 错误 · 0 警告，RC=0；10+1 枚探针（m60,m61,m59,m58,m24,m13,compliance-coverage,m9,asset-origin,m8,m23）`TOTAL 927 断言全绿 / 11 探针 / 跳过 12`，RC=0；机械核对 57+4=61、tracked=61、内置 56、全部探针字面量在文且 `monetize-structure` 保留全部五字面量；`git diff --name-only -- workspace/prompts` 仍为 34 份，未多改其它文件。

---

## 八、真实模型抽样回归与补修（2026-12-18）

真实模型抽样回归覆盖 `title-style`、`monetize-structure`、`inline-note`、`cover-talking`、`char-profile`、`storyboard-ep` 6 项，结果均通过；`storyboard-ep.md` 暴露两处提示词缺陷并做最小补修（只改该文件，探针字面量 `商业结构落镜`、`opening_hook` 与 JSON schema 字段/结构不变）：

1. **现场问题 B（短剧本镜数冲突）**：原规则 1「一场戏 1-3 镜」与规则 5「每集 12-20 镜」在 3 场短剧本下不可兼得，模型按上限优先只出 9 镜。补修：规则 1 改为「默认一场戏 1-3 镜；场次少时以规则 5 每集 12-20 镜为先——可把同场拆成更多单动作镜，不硬压到 1-3 镜」，保留情绪爆发点单独成镜、对白密集按说话人切换切镜，合并同说话人连续句/过渡仅在不影响 12-20 镜目标时适用；规则 5 改为「每集 12-20 镜为集级目标（优先于每场 1-3 镜默认上限：场次少于 4 场时单场可超 3 镜，用单动作镜补足到 12 镜以上）；单镜时长 2-5 秒」。
2. **现场问题 C（静态禁词对英文无判别力）**：原规则 8 四类禁词仅列中文词面，但 image_prompt 要求英文为主。补修：四类各补英文对照（①运镜词 push in / pull out / pan / tilt / dolly / tracking / orbit / zoom；②时序词 then / next / gradually / slowly；③进行态 is doing / about to → 定格态；④含「或」/ or 的二分描述），并注明中英文同样受禁；schema 的 `image_prompt` 说明澄清「镜头语言仅限静态景别/构图（如 close-up / medium shot / low angle），运镜与动作过程写到 motion_prompt」。
3. 本轮未改其他规则编号/语义，未新增字段。

复跑结果：`validate:templates` → 17 份 / 127 步 · 0 错误 · 0 警告，RC=0；11 枚探针（m60,m61,m59,m58,m24,m13,compliance-coverage,m9,asset-origin,m8,m23）→ `TOTAL 927 断言全绿 / 11 探针 / 跳过 12`，RC=0；机械核对 57+4=61、tracked=61、`storyboard-ep` 含 `商业结构落镜`/`opening_hook`、`creation-plan` 无 `30–60`、`title-style` 三字面量在文。前两批 34 份提示词已在提交 `4994e85` 入库，当前工作树相对 HEAD 仅 `workspace/prompts/storyboard-ep.md` 1 份改动；合计改动文件集仍为 34 份，未多改其他文件。
