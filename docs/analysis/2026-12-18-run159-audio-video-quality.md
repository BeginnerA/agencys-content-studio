# Run 159 取证报告：声音与视频质量的执行画像与四假设分档

- 日期：2026-12-18（数据快照时刻 13:41 / 13:52 +08，两次快照结论一致）
- 仓库：`D:/work/AI/Agent/agencys-content-studio`，HEAD=`c7ac383`；工作树混有邻席未提交改动（含 `apps/server/src/pipeline/actions/{ai-video.ts,tts.ts,ffmpeg-merge/index.ts}` 等，本文代码行号以当前工作树为准，涉及行为处均核对未受影响）
- 只读声明：未写库、未改代码、未 commit/push、未重启/终止 3001 进程、未发起任何付费模型调用。DB 查询走三件套同拷副本（`C:/Users/ooail/qoder-out/run159-forensics/db-copy/` 与 `db-copy-final/`），`@libsql/client` 参数绑定。
- 基线偏差记录：基线写「3001 常驻 PID 13148」；开工实测 13148 不存在，3001 由 node 进程 PID 31132 监听（启动于 13:40:55），收尾时已变为 PID 43652（该 dev 进程自行重启，非本取证操作）。其余基线（HEAD、仓库、`data/studio.db` 三件套、3001 占用）一致。
- 证据镜像：`C:/Users/ooail/qoder-out/run159-forensics/`（含 `README.md`、`q-*.json`、`ffprobe-videos.json`、`measure-*.json`、`audio-pauses.json`）。

---

## 0. 结论速览

- **159 是 `pipeline_runs.id=159`，`project_id=86`（项目名「赛事预测」），不是 project 159（projects 表无 id=159）。** 该 run 属于 route 链（`chain_kind='route'`，模板 `match-day-brief` v1 快照），项目 86 下只有这一条 run，且无 `creation_sessions` 行（不是轻松创作会话产物）。
- **该 run 已终态 `failed`，不在运行中**：`status=failed`、`current_step_key=motion`、`error='motion: 执行异常: 产物与镜头数不符（6/9），请重试'`，`updated_at=2026-12-18 12:25:16 (+08)`；compose 步 `attempts=0` 直接 failed（12:30:34），**未产出成片与封面**。现存产物是中间态：9 张首帧图、6/9 段分镜视频（S1–S6）、44 条逐句配音、分镜/台词/字幕/贴片/生产单文本。
- 6 段视频里 **S1/S2 是 MiniMax-H3-Max（9s/5s），S3–S6 是 MiniMax-H3-Lite（被夹取到 15s）**；S7–S9 在 12-18 11:11:35 因 MiniMax `HTTP 402 insufficient_balance_error (1008)` 失败且 attempts=2 超上限，最终导致 `6/9` 失败。
- 视频全部 **768x1152（2:3，继承 1024x1536 首帧）@24fps**，非模板声明的 9:16；H3-Lite 4 镜视频码率仅 0.32–0.43 Mbps，比 H3-Max 2 镜（5.33–5.60 Mbps）低约 12–18 倍。
- **6 段 mp4 全部带 AAC 32kHz 立体声音轨**（MiniMax H3 原生音画同步生成、`generate_audio` 默认 true，kit 未下发该开关）——即「音画同出」在这批视频文件里已经发生；但按代码，合成只取 TTS 配音轨、丢弃 clip 内音轨（无 `keep_clip_audio`/`montage`）。
- 44 条 TTS 为 `aliyun_bailian_tts / qwen-audio-3.1-tts-flash`，声线 `longanhuan_v3.1`，逐句合成 + 本地 `atempo=1.08`；**无任何情绪/表演指令**（`emotionHint=null`、`emotionSent=null`），台词模板还主动删除问号感叹号；全片无 BGM、无 SFX。
- **原生对白路线 159 没走**：route 链模板无该入口（`action_key=tts/ai_video/ffmpeg_merge` 走基座默认实现，`audioOptions` 只在 creation-chat 批准方案 policy 下才非空）；且当前配置的 MiniMax H3 型号也不在 `resolveNativeDialogueCaps` 背书表内。
- 四假设分档见第 6 节；最小成本证伪见第 7 节。

---

## 1. 盘面三探针对账（DB 行）

证据文件：`run159-forensics/q-run159-steps.json`、`q-run159-gentasks.json`、`q-run159-assets.json`、`q-run159-usage.json`、`q-project86-runs.json`。

| 项 | 实测值 |
|---|---|
| run 159 | `project_id=86, template_key=match-day-brief, chain_kind='route', status='failed', current_step_key='motion'` |
| error | `motion: 执行异常: 产物与镜头数不符（6/9），请重试` |
| 时间 | created `2026-12-14 14:43:45`，updated/completed `2026-12-18 12:25:16`（+08） |
| `_caller` | `qoder-web-ui`；项目 86 `creation_sessions` 为空（直接模板启动，非轻松创作） |
| 模板快照 | `match-day-brief` v1，`defaults.video={provider:'volcengine_video', duration:14, resolution:'720p', aspect_ratio:'9:16'}`、`defaults.image={provider:'openai_image', size:'1024x1536'}`（快照冻结值；磁盘模板在 commit `1c3c816` 已移除 provider 钉，run 仍按快照执行） |
| 项目 86 | `name='赛事预测', genre='talking_head', settings='{}', status='active'` |
| 是否在跑 | 否。`pipeline_steps` 无 running；`gen_tasks` 无 pending/processing；只有无关的 run 142 有一条 pending 步骤 |

步骤全表（`pipeline_steps`，run 159，共 12 行）：

| seq | step_key | action_key | status | attempts | 完成时间 (+08) | 产物/备注 |
|---|---|---|---|---|---|---|
| 0 | research | research | succeeded | 1 | 12-14 14:43:54 | assets 1944/1945（检索材料.md、来源.json，5 条 link） |
| 1 | brief | ai_text | succeeded | 1 | 12-14 17:26:34 | asset 1951 生产单.md；gate=approve |
| 2 | overlays | ai_text | succeeded | 1 | 12-14 17:26:34 | asset 1952 贴片.json |
| 3 | compliance | compliance_check | skipped | 1 | 12-14 17:26:34 | `action_skip`：品牌/参数层关闭了合规检查（与本报告主题无关） |
| 4 | cast_lines | ai_text | succeeded | 1 | 12-14 17:27:00 | asset 1953 台词.json（44 句） |
| 5 | voice | tts | succeeded | 1 | 12-14 17:27:46 | assets 1954–1997（44 条 mp3） |
| 6 | subtitle | subtitle | succeeded | 1 | 12-14 17:27:51 | asset 1998 subtitle.srt（52 cues / 44 句 / 110.88s） |
| 7 | shots | ai_text | succeeded | 1 | 12-14 17:28:15 | asset 1999 分镜.json（9 镜） |
| 8 | frames | ai_image | succeeded | 1 | 12-14 17:36:20 | assets 2000–2008（9 张图）；gate=approve |
| 9 | stills | ai_image | skipped | 0 | 12-14 17:28:15 | `when_condition`（`with_motion=true`，走 frames 不走 stills） |
| 10 | motion | ai_video | failed | 2 | 12-18 12:25:16 | `产物与镜头数不符（6/9），请重试` |
| 11 | compose | ffmpeg_merge | failed | 0 | 12-18 12:30:34 | 未执行，继承 motion 错误 |

---

## 2. 159 的执行画像

### 2.1 各步 provider / 实例 / model / 参数

| 步骤 | 动作 | provider / 实例 | model | 关键参数 | 费用 |
|---|---|---|---|---|---|
| research | research（auto） | deepseek_llm（api_configs#9 默认） | deepseek-flash | 5 条引用 | ¥0.0569 |
| brief | ai_text | deepseek_llm | deepseek-flash | temperature 0.7 / max_tokens 64000 | ¥0.2674 |
| overlays | ai_text | deepseek_llm | deepseek-flash | output_format=overlay-json | ¥0.0089 |
| cast_lines | ai_text | deepseek_llm | deepseek-flash | lines-json，440–500 字，单句 ≤16 字 | ¥0.0624 |
| shots | ai_text | deepseek_llm | deepseek-flash | storyboard-json，max_sec_per_segment=14 | ¥0.0641 |
| voice | tts | aliyun_bailian_tts（api_configs#32，is_default=1） | qwen-audio-3.1-tts-flash | `atempo=1.08`、`retry=1`；声线 `longanhuan_v3.1`（run `_params.audio.voice`，资产 `voiceSource='run'`）；每段末句 `pause_after_ms=150`；无 speed、无 emotion | ¥0.0526 |
| frames | ai_image | openai_image（api_configs#1 SiliconFlow，is_default=1） | Tongyi-MAI/Z-Image-Turbo | size 1024x1536；9 张全成功 | ¥0.90 |
| motion | ai_video | 见 2.2（实际产出 6 镜为 minimax_video；gen_tasks 行 provider 列为 `volcengine_video` 为 12-14 首建时的陈旧值） | MiniMax-H3-Max ×2、MiniMax-H3-Lite ×4 | `prompt_field=motion_prompt,image_prompt`；首帧注入 data URI；`resolution=720p`→归一 `768P`；时长音频驱动后被档位归一/夹取 | ¥22.6028 |
| compose | ffmpeg_merge | —（未执行） | — | 模板 params：`fps=25, resolution=1080x1920, duration_per_shot=14, fit_voice=true, transition=none, cover=true`；无 bgm_mode/sfx | — |

费用口径（`usage_records`，全量 69 行）：llm ¥0.4596 + tts ¥0.0526 + image ¥0.90 + video ¥22.6028 ≈ **¥24.02**，其中视频占 94%。

### 2.2 motion 时间线（为何 provider/model 与台账不一致）

- 2026-12-14 17:36:25：9 条 video `gen_tasks` 首建（#777–#785，`provider='volcengine_video'`，`model=null`——`ai_video` 当时按模板钉的 provider 建任务，`model` 未落库，属 12-17 设计文档已登记的台账失真）。提交即被 kit 适配器守卫拒绝：`仅支持 Seedance 2.x 系列模型（doubao-seedance-2-*；1.x 已下架），当前: doubao-seedance-1-5-pro-251215`（9 镜全败，见 `input._resumeLog` 第 1 条）。
- 12-14 17:42 / 17:45、12-16 17:46、12-17 11:14 四次「从断点续跑」重放同一配置失败。
- 12-17 13:08:36 用户把 `_params.video` 改为 `minimax_video / MiniMax-H3-Max`；13:08:39 续跑 → **S1、S2 成功**（资产 2046/2047，13:09:01，9s/5s，费用 ¥4.5018/¥2.501，usage 与资产 params 均记为 `minimax_video / MiniMax-H3-Max`）。其余镜头随后报 MiniMax `HTTP 402 insufficient_balance_error`（`_resumeLog` 12-17 14:05:34 条：7 镜失败，样例 S4/S3/S6）。
- 12-17 14:05:25 用户清空 `_params.video`（回落到模板快照钉的 `volcengine_video`）。
- 12-18 09:52:20 `api_configs#23`（volcengine_video）当前值为 `doubao-seedance-2-5-flash-261115`、`#36`（minimax_video，is_default=1）为 `MiniMax-H3-Lite`。11:03:32 续跑报上一轮错误：S4/S3/S5 调用 `doubao-seedance-2-5-flash-261115` 返回 HTTP 404 `ModelNotOpen`（账号未在方舟控制台开通该模型）。
- 12-18 11:03:21 用户设 `_params.video = minimax_video / MiniMax-H3-Lite`；11:03:32 续跑 → **S3、S4 成功**（11:04:34，资产 2070/2069，各 15s、¥3.9）；S5/S6 提交后服务重启中断（11:11:24）；**S7、S8、S9 于 11:11:35 以 HTTP 402 `insufficient_balance_error (1008)` 失败**（attempts=2）。
- 12-18 12:25:11 再续跑 → 轮询取得 **S5、S6** 产物（12:25:16，资产 2085/2086，各 15s、¥3.9）；随后因 3 镜无产物、且失败任务 attempts=2 > `batch.retry=1` 不再入队，抛出 `产物与镜头数不符（6/9），请重试`（`ai-video.ts:272`，失败队列过滤在 `ai-video.ts:239-247` 附近）。runs.error 里这句只是最终症状，**真因是 S7–S9 的 MiniMax 402 余额不足**。

各镜视频档位与实发参数（资产 `params` + usage + ffprobe）：

| 镜 | gen_task | 资产 | provider/model（资产+usage） | 请求时长 | 实发/实长 | 分辨率（请求→实发） | 单价记账 | 档位调整台账 |
|---|---|---|---|---|---|---|---|---|
| S1 | #777 | 2046 | minimax_video / MiniMax-H3-Max | 8.832s（台词音频和） | 9s / 9.417s | 720p→768P | 9s ×¥0.5002 = ¥4.5018 | 时长取整、分辨率映射 |
| S2 | #778 | 2047 | minimax_video / MiniMax-H3-Max | 4.632s | 5s / 5.167s | 720p→768P | 5s ×¥0.5002 = ¥2.501 | 同上 |
| S3 | #779 | 2070 | minimax_video / MiniMax-H3-Lite | 17.376s | 15s / 15.084s | 720p→768P | 15s ×¥0.26 = ¥3.9 | 超出背书时长档夹取到 15 |
| S4 | #780 | 2069 | minimax_video / MiniMax-H3-Lite | 17.952s | 15s / 15.084s | 720p→768P | ¥3.9 | 同上 |
| S5 | #781 | 2085 | minimax_video / MiniMax-H3-Lite | 18.528s | 15s / 15.084s | 720p→768P | ¥3.9 | 同上 |
| S6 | #782 | 2086 | minimax_video / MiniMax-H3-Lite | 16.776s | 15s / 15.084s | 720p→768P | ¥3.9 | 同上 |
| S7 | #783 | — | （attempts=2，failed） | 10.008s | 无产物 | — | — | HTTP 402 |
| S8 | #784 | — | （attempts=2，failed） | 8.640s | 无产物 | — | — | HTTP 402 |
| S9 | #785 | — | （attempts=2，failed） | 8.136s | 无产物 | — | — | HTTP 402 |

说明：
- 模型档位规则：`MiniMax-H3-Max` 时长 5–15s，`MiniMax-H3-Lite` 时长 4–15s，分辨率均含 768p（kit `catalog/video-caps.ts` 的 `MINIMAX_H3_MODELS`）；`reconcileVideoTiers`（`services/video-tier.ts:48`）在请求前重写为实发档位并记 `tierAdjustments`。
- 当前无任何视频/图片生成参数启用「运动幅度」类开关；`ai_video` 实发请求体只有 `model / content(text + first_frame) / duration / resolution`（kit `protocols/video/minimax-video.ts:129-136`），**没有 `generate_audio`、没有种子、没有运镜/运动强度参数**。
- 生成模式：i2v（首帧 data URI + 文本提示词），不是 t2v。
- 无 BGM/SFX：模板无 `bgm_mode`、run 资产无 `bgm`/`sfx` purpose（`assets` 按 purpose 聚合仅 11 类，无 bgm/sfx）；按代码 `resolveMergeBgm` 与 `loadSfxAssets` 均无输入（`ffmpeg-merge/index.ts:387-390,446`）。
- TTS 声线：`longanhuan_v3.1`（`api_configs#32` extra.voice 与 run `_params.audio.voice` 同值）。该实例声明了 `emotion_param: "instructions"`，但 44 句的 `emotionHint` 全为 null → `synthSpeech` 不下发任何 instructions；实例 `speed` 未设，只做本地 `atempo=1.08` 重编码（`tts.ts:195,342`，`voice-effects.ts:39-48`）。

---

## 3. 逐镜提示词实况

证据：`workspace/projects/86/texts/1797240495241-分镜.json`（9 镜全文）、`q-run159-gentasks.json`（ai_video 实发 prompt）、`q-run159-assets.json`（ai_image 实发 prompt）。渲染值即资产落盘的 prompt（未再拼变量）。

### 3.1 谁写的、怎么渲染

- 分镜由 `shots` 步（`ai_text`，`deepseek_llm/deepseek-flash`）按 `workspace/prompts/match-shots.md` 生成：**一段台词一镜，不得拆段也不得并段**（`match-shots.md:22`）；`image_prompt` 要求英文、固定场景锚定段逐字照抄（`:29` 起）；`motion_prompt` 用中文五要素（`:47-54`）。
- `ai_image` 实发 prompt = `image_prompt` 原文；9 张图共用同一长段场景/人物锚定（因未传 `portrait`，触发「无底图兜底外貌句」），只有末尾一句镜头差异句不同。首帧实测全部 `1024x1536`（2:3），而 image_prompt 文本写的是 `Vertical 9:16`，模板 `video.aspect_ratio=9:16`——**声明的 9:16 与实出 2:3 不一致**。
- `ai_video` 实发 prompt = `motion_prompt`（模板 `prompt_field: motion_prompt,image_prompt`，9 镜都有 motion_prompt，从不回退 image_prompt；`ai-video.ts:83-88,189`）。视频模型收到的是文本 prompt + 首帧图片，**不包含台词全文、不包含逐句时间**（仅 0–1 个引号内关键词，如「只讲一场冷门」）。

### 3.2 代表镜 prompt 原文（变量渲染后的最终值）

**S1 — image_prompt（与首帧资产 #2000 完全一致）**：

> Vertical 9:16 indoor talking-head shot, medium framing. An East Asian woman in her early 30s with black slightly wavy long hair and small gold hoop earrings. She wears a burgundy deep-V neckline bodycon knit dress, with a deep V-neck extending below the cleavage area while the clothing remains fully covered; the dress is soft, fine-knit, highly elastic and tightly fitted to the chest, waist and hips, creating a noticeably fuller bust, deep cleavage shadow and an elegant S-shaped body curve. She faces the camera with a warm smile while speaking, sitting on a beige fabric sofa in an exaggerated yet elegant slightly side-body posture, with one shoulder slightly forward, the torso and pelvis rotated into a subtle S-line, hands naturally crossed in front of her abdomen and legs gracefully together. A warm yellow floor lamp casts side-back light from the left, soft natural indoor light. Background: light beige curtains, a green plant in the upper-left corner, a framed football jersey on the right wall. Subject sits lower center of frame with about a quarter of headroom above, clean background across the chest and abdomen for subtitle overlay. Photorealistic, shallow depth of field, warm tones, mature and glamorous styling, no nudity or exposed body parts. No text, no watermark, no stickers. Her hands rest loosely overlapped in her lap, shoulders squared to camera with a subtle forward lean, chin slightly lowered and eyes locked on the lens with a confident half-smile. Keep the upper-center area above her shoulders clear and uncluttered for a large on-screen caption overlay.

**S1 — motion_prompt（与 gen_task #777 实发 prompt 一致）**：

> 固定机位中景，不推拉、不摇移、不换景。口型快速开合，边说边换气。正面看镜头，像跟观众较劲，眼神直接微下压，偶尔挑眉，身体轻微前倾，自然呼吸；右手在胸前做小幅强调手势，说到「只讲一场冷门」时手掌向外轻轻一摆。严格保持原图人物的长相、发型、服装、沙发、灯光、背景画框不变。

**S4 — motion_prompt（gen_task #780）**：

> 固定机位中景，不推拉、不摇移、不换景。口型快速开合，边说边换气。正面看镜头，像跟观众较劲，眼神直接微下压，偶尔挑眉，身体轻微前倾，自然呼吸；右手在胸前竖起食指强调伤停名单，报出「零比三」时手掌向下轻压一下。严格保持原图人物的长相、发型、服装、沙发、灯光、背景画框不变。

**S7 — motion_prompt（gen_task #783，未产出）**：

> 固定机位中景，不推拉、不摇移、不换景。口型快速开合，边说边换气。正面看镜头，像跟观众较劲，眼神直接微下压，偶尔挑眉，身体轻微前倾，自然呼吸；双手在腹前轻轻一摊再收拢，说到「不跟大众预期走」时右手小幅下切。严格保持原图人物的长相、发型、服装、沙发、灯光、背景画框不变。

**S1 image_prompt 与 S4/S7 差异**仅在末句：S4 为 `Right hand raised near chest with index finger lightly lifted, brows slightly drawn in a serious speaking expression. Keep the upper-center area above her shoulders clear...`；S7 为 `Both hands still in her lap, chin lifted, gaze steady and direct at the lens, composed and serious expression...`（全量 9 镜原文见分镜.json）。

### 3.3 画面动作是谁写的、motion 约束、时长怎么定

- 动作描述由 `shots` 步 LLM 按 `match-shots.md` 五要素拼装：① 机位固定句（9/9 镜逐字相同：`固定机位中景，不推拉、不摇移、不换景`）② 口型句（9/9 镜相同：`口型快速开合，边说边换气`）③ 1–2 个手势 ④ 三套轮换情绪模板之一（较劲型/笃定型/解释型）⑤ 保持人物/场景不变句。
- 因此**有 motion 约束，但约束方向是「固定机位、不运镜、不换景、仅小幅手势/表情」**——`match-shots.md:49` 明写机位必须写「固定机位中景，不推拉、不摇移、不换景」；9 镜共用同一沙发/灯光/背景锚点句。
- 镜头时长决策链：
  1. 分镜 LLM 先给 `duration`（按 `est_ms` 之和，≤14s）：S1..S9 = 8 / 3 / 14 / 14 / 14 / 14 / 9 / 7 / 7（合计 90s）。
  2. `ai_video` 接 `voices` 输入后以「以音定画」覆盖为 TTS 实测音频和（`align.ts:142-160` `planAudioDrivenShotDurations`；`ai-video.ts:132-141,193`）：S1..S9 = 8.832 / 4.632 / 17.376 / 17.952 / 18.528 / 16.776 / 10.008 / 8.640 / 8.136（合计 110.88s）。注意 S3–S6 的实测台词时长**超过输入上限 `max_sec_per_segment=14`**，也超过模型 15s 上限。
  3. `reconcileVideoTiers` 按型号档位取整/夹取后实发：9 / 5 / 15 / 15 / 15 / 15（S7–S9 未执行）。
  4. 实出 clip 时长（ffprobe）：9.417 / 5.167 / 15.084 / 15.084 / 15.084 / 15.084s。

---

## 4. 产物清单与实测读数

产物根目录：`workspace/projects/86/`（DB `assets.rel_path` 同源）。**成片与封面不存在**（compose 未执行）、无 BGM/SFX。

| 类别 | 数量 | 路径 | 备注 |
|---|---|---|---|
| 首帧图 | 9 | `images/*.png` | 1024x1536 PNG，1.66–1.75 MB |
| 分镜视频 | 6 | `video/*.mp4` | S1/S2/S3/S4/S5/S6，见下表；S7–S9 缺 |
| 逐句配音 | 44 | `audio/*.mp3` | 24kHz 单声道 160kbps，总长 110.880s |
| 字幕 | 1 | `texts/1797240471216-subtitle.srt` | 52 cues / 44 句 / 110.88s，首 cue 0–2.688s |
| 贴片 | 1 | `source/1797240394961-贴片.json` | 顶条 + 0:3 / 0:4 两个比分贴片 |
| 文本 | 5 | 生产单.md、分镜.json、台词.json、检索材料.md、来源.json | 完整存在，输入链无缺失 |

### 4.1 视频实测（全量 6/6，ffprobe 4.0.2 + ffmpeg 6.1.1，均为项目内置二进制）

测量命令（可复跑）：
- 规格：`ffprobe -v error -show_streams -show_format -of json <mp4>`
- 音量：`ffmpeg -hide_banner -nostats -i <mp4> -map 0:a:0 -af volumedetect -f null -`
- 静音：`ffmpeg -hide_banner -nostats -i <mp4> -map 0:a:0 -af silencedetect=noise=-35dB:d=0.3 -f null -`
- 冻结：`ffmpeg -hide_banner -nostats -i <mp4> -map 0:v:0 -vf freezedetect=n=0.003:d=0.5 -f null -`
- 运动量代理（相邻帧亮度差均值）：`ffmpeg -hide_banner -nostats -i <mp4> -map 0:v:0 -vf "tblend=all_mode=difference,signalstats,metadata=print" -an -f null -`，解析每帧 `lavfi.signalstats.YAVG`（0–255 标尺）
- 场景分：`ffmpeg -hide_banner -nostats -i <mp4> -map 0:v:0 -vf "select='gte(scene,0)',metadata=print" -an -f null -` 的 `lavfi.scene_score`

| 镜(资产) | 文件 | 模型 | 分辨率 | fps | 时长 | 视频码率 | 容器码率 | 负载码率 | 容器大小 |
|---|---|---|---|---|---|---|---|---|---|
| S1(2046) | `video/1797484141352-gen-mp4.mp4` | H3-Max | 768x1152 | 24/1 | 9.417s | 5.598 Mbps | 5.792 Mbps | 188 kbps | 6,818,467 B |
| S2(2047) | `video/1797484141452-gen-mp4.mp4` | H3-Max | 768x1152 | 24/1 | 5.167s | 5.326 Mbps | 5.525 Mbps | 191 kbps | 3,568,211 B |
| S3(2070) | `video/1797563079552-gen-mp4.mp4` | H3-Lite | 768x1152 | 24/1 | 15.084s | 0.366 Mbps | 0.568 Mbps | 195 kbps | 1,070,694 B |
| S4(2069) | `video/1797563074317-gen-mp4.mp4` | H3-Lite | 768x1152 | 24.066 | 15.084s | 0.326 Mbps | 0.511 Mbps | 178 kbps | 962,752 B |
| S5(2085) | `video/1797567916527-gen-mp4.mp4` | H3-Lite | 768x1152 | 24.066 | 15.084s | 0.432 Mbps | 0.617 Mbps | 178 kbps | 1,162,531 B |
| S6(2086) | `video/1797567916615-gen-mp4.mp4` | H3-Lite | 768x1152 | 24/1 | 15.084s | 0.315 Mbps | 0.511 Mbps | 188 kbps | 962,701 B |

运动与画面代理读数：

| 镜 | 帧差均值 YAVG | 帧差 p95 | 帧差最大 | 近零帧(<0.5)占比 | freezedetect 事件/总冻结 | scene_score 均值/最大 |
|---|---|---|---|---|---|---|
| S1 | 1.076 | 2.006 | 3.296 | 10.2% (23/225) | 0 / 0s | 0.004 / 0.021 |
| S2 | 1.195 | 2.584 | 3.567 | 22.8% (28/123) | 0 / 0s | 0.003 / 0.015 |
| S3 | 1.193 | 2.691 | 3.599 | 14.4% (52/361) | 0 / 0s | 0.003 / 0.015 |
| S4 | 0.596 | 1.651 | 3.896 | 59.8% (216/361) | 5 / 3.125s | 0.001 / 0.018 |
| S5 | 1.029 | 2.027 | 4.209 | 20.8% (75/361) | 1 / 0.5s | 0.002 / 0.017 |
| S6 | 0.841 | 1.761 | 3.151 | 25.2% (91/361) | 0 / 0s | 0.002 / 0.011 |

与「僵硬/AI 味」可测特征的对应：
- 相邻帧平均亮度差仅 0.6–1.2 / 255，p95 ≤2.7，scene_score 全片 ≤0.021（无切镜、无场景变化）→ **画面接近「静图微动/局部嘴动手动」**，视觉节奏与镜头语言为零；S4 有 59.8% 帧近零差且 3.125s 冻结。这与「固定机位中景，不推拉、不摇移、不换景」提示约束一致。
- H3-Lite 4 镜视频码率只有 0.32–0.43 Mbps（H3-Max 的 1/12–1/18），同为 768x1152；文件体积 0.96–1.16 MB/15s。低码率本身是可测的画质劣势代理（细节/纹理被压缩）。
- 分辨率 768x1152=2:3，不是 9:16；若 compose 执行，`args.ts:165-167` 的 `scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920` 会按高放大到 1280x1920 再裁掉左右各 100px（约 15.6% 宽度）——这是按代码推定的后果，**compose 未实际执行**。

### 4.2 视频内嵌音轨（关键发现）

6/6 段 mp4 都带 AAC LC 32kHz 立体声音轨（178–195 kbps），时长与视频一致。实测：

| 镜 | 音轨 mean/max (dB) | silencedetect(-35dB,d=0.3) 静音合计/时长 | astats RMS/Peak (dB) | noise_floor (dB) |
|---|---|---|---|---|
| S1 | -27.5 / -4.5 | 6.190s / 9.408s（含开头 3.117s） | -27.50 / -4.55 | -130.4 |
| S2 | -21.6 / 0.0 | 0.339s / 5.152s | -21.59 / +0.06 | -61.4 |
| S3 | -12.8 / 0.0 | 0.829s / 15.075s | -12.83 / -0.01 | -82.7 |
| S4 | -19.2 / 0.0 | 11.879s / 15.075s | -19.24 / +0.25 | -70.8 |
| S5 | -18.0 / -0.3 | 11.501s / 15.075s | -18.01 / -0.34 | -85.8 |
| S6 | -19.6 / -0.8 | 6.168s / 15.075s | -19.60 / -0.78 | -70.8 |

- 来源：kit MiniMax 适配器注释写明「H3 原生音画同步生成；官方另有 `generate_audio` 开关（默认 true 出声），kit 契约尚无承载位故不下发」（`ai-provider-kit/src/protocols/video/minimax-video.ts:17`），发请求体不含 `generate_audio`（`:129-136`）→ 默认出声。**这是模型原生生成的声音，不是这 44 条 TTS**（完全不同文件：mp4 内 AAC 32kHz 立体声 vs TTS mp3 24kHz 单声道）。
- 音轨内容未做 ASR（不调付费接口、不手工外发），**内容=未验证**；可测事实是：非静音、起止/停顿分布与 TTS 不同，S4/S5 绝大部分时间低于 -35dB（79%/76%）而 S3 几乎全程有声（-12.8dB 均值）。
- 合成侧行为（按代码）：run 159 compose params 无 `montage`/`keep_clip_audio`，`args.ts:127` 的 `clipAudio = montage && clip_audio && !nativeAudio` 为 false；语音分支只把 44 条 TTS 逐句 concat（`args.ts:183-210`）→ **clip 内原生音轨会被丢弃**（compose 未执行，这是代码推定）。

### 4.3 TTS 实测（全量 44/44 条）

命令：同 4.1 的 ffprobe / volumedetect / silencedetect（TTS 用 `noise=-35dB:d=0.05`）/ `astats=metadata=0:reset=0`。

- 编码：全部 `mp3 / 24000Hz / 单声道 / 160kbps`（LAME3.100，`atempo=1.08` 重编码后结果；assets 带 AIGC ID3 标签）。
- 总长 110.880s（与 subtitle `durationMs=110880`、SRT 末条一致）；单句 1.632–4.632s，均值 2.520s。
- 音量：mean_volume 均值 **-20.72 dB**（-22.84 ~ -18.64，极差 4.2dB），max_volume 均值 **-4.69 dB**（-6.70 ~ -2.57），Crest factor（Peak−RMS）均值 **16.04 dB**（13.37–18.18）。
- 停顿分布（句首/句尾/句内，-35dB, d=0.05）：
  - 句首静音：均值 117ms（78–128ms，中位 119ms）——44 句几乎同一固定起手静音。
  - 句尾静音：均值 229ms（139–368ms，中位 214ms）；每段末句 `pause_after_ms=150` 以 `apad` 补在 mp3 尾部（`voice-effects.ts:45`），使段末句尾静音更长。
  - 句内停顿：44 句共 48 处，50–458ms（中位 258ms）；12/44 句无句内停顿。
- 逐镜音频和：S1 8.832s / S2 4.632s / S3 17.376s / S4 17.952s / S5 18.528s / S6 16.776s / S7 10.008s / S8 8.640s / S9 8.136s。
- 与「朗读腔」可测特征对应：单句独立合成（每句尾部 139–368ms 静音 + 下一句头部 ~117ms 固定静音 → 句间停顿约 0.25–0.5s，加上 12 处段末 +150ms）、零情绪/表演指令（emotionHint=null）、统一语速 `atempo=1.08`、整体响度集中（mean_volume 极差仅 4.2dB）、Crest 16dB 偏低。这些是「逐句朗读拼接」的客观指纹；**是否听感上「朗读腔」属主观项，未做人工试听记录**。
- 时长与视频不匹配账（compose 未执行，以下为按 `align.ts` + `loop-fill.ts` 的推定）：
  - S1：配音 8.832s vs clip 9.417s（clip 长 0.585s → 尾部静音）。
  - S2：4.632s vs 5.167s（+0.535s 静音）。
  - S3–S6：配音 17.376/17.952/18.528/16.776s vs clip 15.084s（**short 2.292 / 2.868 / 3.444 / 1.692s**）→ `planLoopFill`（`loop-fill.ts:18-33`）把段长改成配音时长并标 `loopFill`，`args.ts:157,164` 以 `-stream_loop -1` 输入 + `trim=duration=...` 循环铺满 → 若合成，4 镜画面会循环回放以补齐台词。

---

## 5. 原生对白（音画同出）路线核查：159 为什么没走

用户猜测的「画面和声音同出」在本仓已有实现，逐点核实如下：

1. **实现位置与入口**：
   - `services/creation-chat/dialogue.ts:16-20` `dialogueAudioOptions()`：仅当 `resolveNativeDialogueCaps(provider, model)` 命中才返回 `{generateAudio:true}`，否则 422 `native_dialogue_unsupported`；`compileDialogueShot()`（`:24-46`）把角色表 + 逐字台词 + 情绪写进视频 prompt。
   - `services/creation-chat/planning.ts:297` 规划期探测 `hasNativeDialogue = !!resolveNativeDialogueCaps(videoEp.providerKey, videoEp.model)`，以此决定能否产出 `performance:'dialogue'` 方案。
   - `pipeline/actions/ai-video.ts:147,457` 的 `audioOptions` 只来自 `approved?.audioOptions(...)`（即 creation-chat 批准方案注入的 `AiVideoApprovedPolicy`，实现在 `creation-chat/actions/creation-video.ts`）。
   - `pipeline/actions/ffmpeg-merge/index.ts:218-228` 的 `native_dialogue` 分支只在 `dialogueClips && approved` 时进入（`approved` 来自 `strict_delivery` 的 policy，由 `creation-chat/actions/creation-merge.ts` 传入）。
2. **159 走的不是这条路**：
   - run 159 `chain_kind='route'` → `pipeline/chain.ts:3-12` `actionChainOf()` 映射到 `'pro'` 链；模板 `match-day-brief` 的步骤 action 是基座默认 `tts / subtitle / ai_image / ai_video / ffmpeg_merge`，引擎 `getAction(key, 'pro')` 回落到 default 槽（`action-registry.ts:36-45`）。默认 `ai_video` 的 `policy` 为 `{}` → `approved=undefined` → `audioOptions=null` → **never 下发 `generateAudio`，也不进入 `native_dialogue` 合成分支**。
   - 模板快照与磁盘模板都没有 `dialogue_subtitle`、`strict_delivery`、`performance` 类字段；`creation_sessions` 在项目 86 为 0 行（run 159 不是轻松创作会话产物）。
3. **是「配置没选中」「型号未命中」「入口没被用到」中的哪一种？**
   - **入口本身在当前版本没有接到 route 链上**：2026-12-17 的轻松创作退场设计（`docs/records/2026-12-17-easy-template-retirement.md`）已把 easy-* 模板与确认链下线（`creation-chat/route-execution.ts:3` 注释「与已下线的 easy 批准链分道」）；`creation-chat/actions/index.ts:7` 现在只注册 `dialogue_subtitle`；`creation-video.ts / creation-merge.ts / strict-tts.ts` 不在 `src` 内被任何注册点引用（仅探针引用，`probe-action-dispatch.ts` 还断言 easy 槽未注册）。即：原生对白路线的运行入口（easy 批准方案）**在仓库当前代码中被有意摘掉**，route 链模板没有替代入口。
   - **同时型号也未命中背书**：`resolveNativeDialogueCaps` 只背书 `volcengine_video` 的 `doubao-seedance-2-0-260128 / 2-0-fast-260128 / 2-0-mini-260615` 与 `aliyun_bailian_video` 的 `wan3.0-video / wan3.0-video-prime`（kit `catalog/video-caps.ts:111-120`）。159 实际产出用的 `minimax_video / MiniMax-H3-Max|H3-Lite` 都不在表内；当时配置的 `volcengine_video / doubao-seedance-2-5-flash-261115` 同样不在表内（且账号 ModelNotOpen）。
   - 因此事实是：**入口没被用到（route 链与模板无该分支，且 easy 批准链已退场）＋型号未命中背书（H3 与 2-5-flash 均不在背书表）**，不是用户在 159 里「有选项但没勾」。
4. **补充事实（矛盾点）**：MiniMax H3 协议注释说 H3 原生音画同步生成、`generate_audio` 默认 true（kit `minimax-video.ts:17`），6 段 mp4 实测确实带音轨（第 4.2 节）。即「音画同出」在这些 clip 上**已经默认发生**，只是：①它不在仓内原生对白背书表里（未经仓内核验流程）；②它不是本仓 TTS 声线；③当前合成链会丢弃它。这里只报事实，不外推「改用原生对白就好了」。

---

## 6. 四假设分档（核心交付）

| 假设 | 判定 | 优先级 | 核心证据 |
|---|---|---|---|
| H1 提示词质量 | **部分成立** | 3（次要但可低成本改善） | 提示词并非「只描述画面」：9/9 有口型、手势、情绪、保持句（`match-shots.md:47-54`；分镜.json）。但：①机位 9/9 锁死「固定机位中景，不推拉、不摇移、不换景」（同模板强制）→ 无运镜/景别变化，与实测 scene_score≤0.021、帧差 0.6–1.2/255 一致；②情绪只有 3 套固定模板轮换，无镜级节奏/表演方向；③ video prompt 不含台词全文/时长/停顿，只引 0–1 个关键词（S1 三句台词只引了「只讲一场冷门」）；④ image_prompt 写 9:16 但实出 1024x1536(2:3)；⑤ TTS 侧完全无表演文本：`match-lines.md` 不产出 emotion_hint，且规则 3 删除问号感叹号（防语气词），44 条资产 emotionHint/emotionSent 全 null。 |
| H2 执行流程（图→i2v→TTS→合成） | **部分成立** | 2（结构性根因之一） | 事实①「先视频后配音错位」已被处理：模板顺序是 TTS(步5)→首帧(8)→i2v(10)，`align.ts:142-160` `planAudioDrivenShotDurations` + `ai-video.ts:132-141` 用实测配音总长定每镜时长（标注“消除「先视频后配音」的时长错位”）；S1/S2 时长确实按配音取整到位（8.832→9、4.632→5）。事实②但**时长对齐 ≠ 口型对齐**：i2v 请求只带文本 prompt + 首帧图，从未把 TTS 音频/逐句时序/音素送进视频模型（`minimax-video.ts:107-135`），口型完全靠「口型快速开合，边说边换气」一句话自由发挥；合成仅把 TTS 音轨叠到画面上（`args.ts:183-210`），无任何口型对齐/校正环节 → 口型-语音脱节是该链的结构性必然。事实③「以音定画」在 15s 上限处失效：S3–S6 配音 17.4–18.5s 被夹到 15s，clip 15.084s 短 1.7–3.4s，按代码合成时会 `loopFill` 循环画面补齐（`loop-fill.ts:18-33`、`args.ts:157,164`），循环导致的画面跳变会进一步加重「僵硬」。事实④clip 内自带 MiniMax 原生音频（默认 generate_audio=true），但合成丢弃它（`args.ts:127`），若用户在 UI 播放单镜 clip 听到的是模型原生音而非 TTS。 |
| H3 模型选择 | **部分成立** | 3（与 H1 同档；局部事实确凿） | 确凿事实：①实际产物 6 镜中 4 镜是低档 `MiniMax-H3-Lite`（S3–S6），视频码率 0.32–0.43 Mbps，仅为 2 镜 `MiniMax-H3-Max`（5.33–5.60 Mbps）的 1/12–1/18；15s 上限还引发循环补齐；②`MiniMax-H3-Max` 也只跑了 9s/5s 两镜；③TTS 是 `qwen-audio-3.1-tts-flash` + 旧版声线 `longanhuan_v3.1`（kit 已核实目录款为 v3.6；实例配了 `emotion_param:instructions` 但 159 从未传参），逐句合成 + `atempo=1.08`；④本应兜底的火山配置 `doubao-seedance-2-5-flash-261115` 因账号未开通（ModelNotOpen）失败，且更早的 1.5-pro 被适配器直接拒（1.x 已下架）；⑤「当前视频型号只做动效、不支持原生人声」**不成立**——kit 注释明确 H3 原生音画同步、默认出声，且 6 段 mp4 实测都含音轨；只是 H3 家族（及配置里的 2-5-flash）都不在仓内 `resolveNativeDialogueCaps` 背书表（仅 Seedance 2.0 三款与 wan3.0 两款）。**与豆包/Seedance 系的代差属外部质量排名，本仓内无实测数据 → 未验证**；可核实的只是「H3-Lite 低码率 + flash 级 TTS + 无情绪指令」这些档位事实。 |
| H4 设计层（分镜图先行＋角色一致性把视频压成让静图动一下） | **成立（有意取舍，不是 bug）** | 1（结构根因） | 模板 description（`match-day-brief.yaml:4`）明写主线「分镜提示词 → 首帧出图（人工审阅）→ 图生视频 → 合成成片」，`with_motion` 说明写「false=静态底图逐镜出图，省额度但人物不动」（`:70-71`）；`match-shots.md:29` 要求 9 镜共用逐字相同的首帧锚定段，`:49` 强制「固定机位中景，不推拉、不摇移、不换景」；`frames` 步 gate 文案要求人工逐张核对「长相／服装／机位是否为同一人同一景」后才允许进入最贵的图生视频（`yaml:207`）。这是为「一期一批、单人出镜不换脸、首帧锁脸一致性」主动选择的代价：模型被限定为「首帧图 + 固定机位 + 小幅动作」的 i2v，镜头语言/运镜/表演空间被结构性压扁，与用户观感「视频僵硬 AI 味」直接对应；`with_motion=false` 的降级档写法也证明团队清楚「人物不动」是该路线的默认形态。 |

**H3/H4/H2/H1 优先级建议**：H4（设计约束，决定天花板）> H2（口型-语音结构性脱节 + 15s 夹取循环，决定「AI 味」最显眼的来源）> H3（H3-Lite 低码率、flash TTS 无情绪指令、Seedance 未开通，是可换可调的档位因素）> H1（模板化静态提示词与 TTS 文本无表演标记，可低成本改但受 H4 约束）。

---

## 7. 最小成本就能证伪用户猜测的一条

用户猜测：「视频和声音拆开造成质量差，改成画面和声音同出会好一点」。

**零成本证伪点（H2/H3 的证据，仅用已有 6 个 mp4，0 元、无需新生成）**：6 段分镜视频**本身就是「画面+声音同出」的产物**（MiniMax H3 原生音画同步且 `generate_audio` 默认 true，kit 未下发该开关；ffprobe 实测 6/6 含 AAC 32kHz 立体声音轨，volumedetect 均非静音）。但当前合成链（`args.ts:127`）会丢弃 clip 内音轨、只铺 44 条独立 TTS 音轨（`args.ts:183-210`）；同时「声音 low」的 TTS 产物是在与视频完全无关的通道里生成的（`qwen-audio-3.1-tts-flash` 逐句合成、emotionHint 全 null、标点被模板删掉问号感叹号、统一 `atempo=1.08`）。因此「同出」在本 run 产物层面**已经在发生却没有自动变好**——这直接证伪「拆开是质量差的充分原因」这一说法，且零费用可复核（`ffprobe` 6 个 mp4；或人工静音试听 mp4 内音轨 vs 44 条 mp3，均不产生调用费用）。反过来，若要检验「换成原生对白路线会不会更好」，仍需处理两个当前障碍：route 链没有该入口（easy 批准链已退场）且当前视频型号不在背书表——那已经不是「同一个开关切过去」的成本。

---

## 8. 证据缺口与未验证项

- **在飞/中间态标注**：run 159 已终态 failed（12-18 12:25:16），但产物是中间态——6/9 镜视频、无 compose 成片与封面；任何关于成片观感的推断都只是按代码（裁剪、循环补齐、丢弃 clip 音轨、烧字幕/贴片）的推定，标注为「未执行」。
- **未验证**：①6 段 mp4 内嵌音轨的实际内容（语音/噪声/语言）——未调付费 ASR、未人工试听；②「豆包/Seedance 系代差」——无仓内实测对比数据；③主观听感「朗读腔」——只有音量/停顿/响度统计，无人工试听记录；④ffmpeg 合成后的实际观感——compose 未跑（且本取证红线不写库不触发生成）。
- **输入链完整性**：run 159 的输入链（research 自动检索 5 来源 → 生产单 → 台词 → 配音 → 字幕 → 分镜 → 首帧）全部落盘且在库，未发现与 12-12 丢失残迹（run 145–158 赛事口播）相关的缺失；无需登记证据缺口。
- **基线偏差**：3001 端口常驻进程 PID 与基线记录不一致（13148 → 31132 → 43652，自行重启），未做任何重启/kill 操作。

---

## 9. 证据索引（关键指针）

**DB（只读副本 `run159-forensics/q-*.json`，库 `data/studio.db`）**
- `pipeline_runs#159`：project_id 86 / template_key match-day-brief / chain_kind route / failed / motion / `产物与镜头数不符（6/9）`
- `pipeline_steps#1130..1141`；`gen_tasks#724..785`（44 audio / 9 image / 9 video）；`assets#1944..2086` 及 `final_video` 缺失；`usage_records#1413..1625`
- `api_configs#32`（aliyun_bailian_tts / qwen-audio-3.1-tts-flash / longanhuan_v3.1 / emotion_param instructions / default）、`#36`（minimax_video / MiniMax-H3-Lite / default，updated 12-18 09:52:20）、`#23`（volcengine_video / doubao-seedance-2-5-flash-261115，updated 12-18 09:52:20）、`#1`（openai_image / SiliconFlow / Tongyi-MAI/Z-Image-Turbo）

**文件（仓库）**
- `workspace/templates/match-day-brief.yaml:4,70-71,85-88,162-164,197,207,221-235,236-255`
- `workspace/prompts/match-shots.md:22,26,29,47-54`；`workspace/prompts/match-lines.md:24,30`
- `workspace/projects/86/texts/1797240495241-分镜.json`、`1797240378823-生产单.md`、`1797240471216-subtitle.srt`；`source/1797240420696-台词.json`、`1797240394961-贴片.json`
- `workspace/projects/86/images/*.png`（9）、`video/*.mp4`（6）、`audio/*.mp3`（44）
- `apps/server/src/pipeline/actions/ai-video.ts:83-88,132-141,147,189-196,213,239-272,392,457,491-492`
- `apps/server/src/pipeline/actions/ffmpeg-merge/align.ts:142-160,165-212`；`loop-fill.ts:18-33`；`index.ts:218-228,256,387-390,446`；`args.ts:127,150-167,183-210`
- `apps/server/src/pipeline/actions/tts.ts:195,342`；`voice-effects.ts:39-48`；`services/video-tier.ts:48`
- `apps/server/src/services/creation-chat/dialogue.ts:16-46`、`planning.ts:297`、`actions/index.ts:7`、`route-execution.ts:3`、`actions/creation-video.ts:10-60`
- `apps/server/src/pipeline/action-registry.ts:36-45`、`pipeline/chain.ts:3-12`
- `apps/server/src/services/provider-error.ts:10`（MiniMax 1008 归因）
- kit：`apps/server/node_modules/@agencys/ai-provider-kit/src/catalog/video-caps.ts:111-120`；`src/protocols/video/minimax-video.ts:17,129-136`
- 设计文档：`docs/records/2026-12-17-chain-executability-design.md`（触发即 Run 159 motion 全败）；`docs/records/2026-12-17-easy-template-retirement.md`（easy 批准链/原生对白入口退场）；`docs/records/M68-数字人口播供应商通道-design.md`（另一条「图+音频驱动」数字人通道，不在本 run 链内）
  - 前两份原起草于 `docs/superpowers/specs/`，2026-12-25 按 records 目录约定迁入 `docs/records/`，本节路径已随迁更新。

**实测读数（仓库外 `C:/Users/ooail/qoder-out/run159-forensics/`）**
- `ffprobe-videos.json`、`measure-videos.json`、`measure-audio-tts.json`、`audio-pauses.json`、`measure-console.txt`、`README.md`（含复跑命令）
