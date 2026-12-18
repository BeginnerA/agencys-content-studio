# 音画同出路线：能力与代价对标（Q1–Q4）

- 日期：2026-12-18（数据快照 14:00 +08，`jointav-options/db-copy/` 三件套同拷）
- 仓库：`D:/work/AI/Agent/agencys-content-studio`，HEAD=`c7ac383`；工作树混有邻席未提交改动，本文引用代码均附 sha256/mtime（见文末「代码指纹」与 `C:/Users/ooail/qoder-out/jointav-options/file-hashes.txt`）。
- 红线执行：只读 DB（libsql 参数绑定 + pragma 自省）、零付费（未调任何 LLM/TTS/图/视频/ASR）、未改代码/未提交/未启动服务/未碰 3001。
- 基线偏差记录：基线写「3001 进程 PID 13148」，13:57 实测 3001 由 PID 1932 监听（前一轮 13:41/13:52 为 31132/43652，dev 进程自行重启，非本取证操作）；HEAD、DB 位置一致。
- 前情：run 159 取证见 `docs/analysis/2026-12-18-run159-audio-video-quality.md`。本轮 leader 已复算确认的 6 条事实（159 走 route/pro 链、6/6 mp4 带非静音 AAC 音轨、pro 链默认丢原生轨、背书表范围、4/6 镜 H3-Lite、TTS 配置与无情绪）直接引用，未重验。
- 证据镜像：`C:/Users/ooail/qoder-out/jointav-options/`（`q-*.json`、`audio-proxy-analysis.json`、`official-doc-excerpts.md`、`file-hashes.txt`、分析脚本 `q.mjs` / `analyze-audio.mjs`）。

---

## 0. 结论速览

| 问题 | 结论 |
|---|---|
| **Q1 保留 H3 原生声轨今天能否不改代码走通** | **不能（对 run 159 差 4 处；对「新 run」差模板 YAML + 提示词文本两处人工改，且无 UI 开关）**。开关本体存在：`keep_clip_audio=true`（或 `montage=true`）触发 `montageOn` 与 `clipAudio`，但只能从**模板步骤 params / 模板 inputs 标量桥**进入；`_params`、`_compose`、受控 edits、合成返修全部白名单不含它。run 159 的 `template_snapshot` 冻结且仍把 `voices/subtitle/overlays` 接进 compose，`_params/_compose` 改不了；另缺 S7–S9 三镜（motion 失败）+ MinMax 402 余额。 |
| **Q1b 丢掉原生轨后口型是否解决** | **没有解决，反而丢掉唯一与画面同源的声轨**。现默认（pro 链）丢原生轨、叠 44 条独立 TTS；口型由视频模型按 `motion_prompt` 自发挥，从未收到 TTS 音频/台词。`clipAudio` 路径（且解绑 voices）能同时避开音字对齐与 loop-fill（montage 短路对齐闸、按 clip 自身时长归一不循环），但台词/字幕/贴片时间轴需另行处理。 |
| **Q2 H3 原生轨内容性质** | **代理判定（推断，非事实）：6/6 镜都是类人声语音信号（F0 中位 208–267Hz、低谱平坦度 0.004–0.015、语音频段占比 0.53–0.91、音节峰值率 1.7–2.2/s），但说话量远少于脚本**（有声占比 18.6%–76.6%，如 S4 仅 2.8s/15.1s，内部最长静音 4.86s；TTS 逐镜有声占比 60–72%）。官方文档只承诺 `generate_audio=true`「输出有声视频」，未逐字承诺对白/口型；**人工试听 3 段各 ~15s（0 元）即可定论**，或走付费 ASR（本轮禁止）。 |
| **Q3 为何 4/6 镜 H3-Lite / 开通面** | **不是择优、不是配额、不是自动降档**：是 run 159 两次用户热调 `_params.video.model` 的时间夹缝——S1/S2 在 12-17 13:09 以 `MiniMax-H3-Max` 完成（`_params_log` 13:08:36 设置），S3–S6 在 12-18 11:04/12:25 以 `MiniMax-H3-Lite` 完成（`_params_log` 11:03:21 设置）。`ai-video.ts:93-94,105-109` 只读 `settings.video.provider/model`，无自动选型/降档代码。`2-5-flash` 404 ModelNotOpen = 账号未在方舟控制台开通；1.5-pro 下架 = 适配器运行期硬拒非 `doubao-seedance-2` 前缀。切到背书表内 Seedance 2-0 需：控制台开通 + 配置改到精确背书型号 + （若走原生对白）补齐链路入口；**2-0 单价仓内/kit 无数据 = 未验证**。 |
| **Q4 三路线** | 路线 A（原生声轨不装 TTS）：改动最小（模板 YAML + 提示词文本，0 行服务端代码），但台词逐字不可控、字幕/贴片时间轴失配、159 现快照不可复用；路线 B（背书原生对白）：台词逐字最强（含 ASR 核验/估算两档）、需开通 + 恢复已退场的批准链入口（≥10 文件级改动）；路线 C（只升 TTS + 文本模板）：改动最小且无外部开通，但**当前 qwen-audio 协议根本不下发 `instructions`/`speed`**（切换模型族才能吃情绪指令，否则只能改文本/停顿/声线/atempo），不解决口型。 |

---

## Q1 『保留 H3 原生声轨』今天能不能不改代码就走通

### Q1.1 生效链与条件（代码事实）

- 事件链：`ffmpeg_merge` 读 `params`（模板步骤 params 优先；缺省键再从 `ctx.input` 同名标量桥取，桥键表含 `keep_clip_audio` 与 `ken_burns`：`ffmpeg-merge/index.ts:81-88`）。
- 触发 `montageOn`：`montageEnabled(params, {hasMixed, hasVideoSeg, strict})`（`montage.ts:28-35`）：
  - `strict===true` → 恒 false（`:29`）——这是批准链逐字节红线；
  - `params.montage===false` → false（`:30`）；`params.montage===true` → true（`:31`）；
  - `hasMixed`（images 与 motion_clips 并存）→ true（`:32`）；
  - `params.keep_clip_audio===true && hasVideoSeg` → true（`:33`）；
  - `ken_burns` 非 none → true（`:34-35`）。
  - 入口处 `montageOn = !strict && montageEnabled(...)`（`index.ts:160`），`strict = params.strict_delivery===true`（`:91`），`strict && !approved` 直接抛「严格合成缺少批准方案」（`:93`）。
- 音频取原生轨：`clipAudio = montage && input.clipAudio === true && !nativeAudio`（`args.ts:127`）；调用处传 `clipAudio: montageOn && params.keep_clip_audio===true`（`index.ts:597`），`nativeAudio` 仅来自 `dialogueClips`（dialogue 批准方案，`:141,575`）。
- 阶段一：`montageOn` 时 `runMontagePhase1` 把每段归一化为定长带音轨临时 mp4（`index.ts:553-566`；`montage.ts:301-352`、`:355-402`）；视频段有原声（`probeHasAudioStream` 非 false）走「保留原声」分支 `[0:a]…apad=whole_dur=${dur},atrim=duration=${dur}[a]`（`montage.ts:275-298`）；无音轨则补 `anullsrc` 静音兜底（`:278-289`）。
- 阶段二：`[i:a]` 按镜序 concat → `[clipa]`（`args.ts:214-219`）；`voicePaths` 为空时最终音频标签就是 `clipa`（`args.ts:399-401` `mainFinal`）。若有 BGM：`[clipa][bgm]amix`（`:236-240`）；有 SFX：纳入终混（`:293`）。

### Q1.2 谁能设：入口穷举

| 入口 | 能否设 `keep_clip_audio` / `montage` | 证据 | 对 run 159 / 新 run 的影响 |
|---|---|---|---|
| 模板步骤 `params`（YAML） | **能**（如 `params: { montage: true, keep_clip_audio: true }`） | `index.ts:81-88`；先例 `photo-montage.yaml:104`（`params: { montage: true, … }`） | 仅对新 run（或重跑时已存在的 snapshot）。run 159 snapshot 冻结：`engine.ts:300` `templateForRun(run0)`，`loader.ts:544-555` 优先 `template_snapshot` |
| 模板步骤 `inputs` 标量桥（给 UI 表单出字段） | **能**（需模板加 `keep_clip_audio: input.keep_clip_audio` 之类映射） | 桥键表 `index.ts:84`；先例 `photo-montage.yaml:36`（输入定义）、`:96`（映射 `keep_clip_audio: input.keep_clip_audio`） | 当前 `match-day-brief.yaml` 的 compose inputs 无该键（`:234-255`），UI 表单不会出现这个字段 |
| 模板页改 YAML（PUT `/templates/:key`） | **能改模板文件**（`match-day-brief.yaml` 无 `builtin: true`，`routes/templates.ts:137-150` 允许；受控 `edit-draft/edit-save` 不改 params/新增 inputs，`template-edit.ts:83-170`，必须走 YAML 原文保存/另存副本） | 模板文件实测 `grep builtin: workspace/templates/match-day-brief.yaml` 0 命中；`saveTemplate` `loader.ts:461-483` | 只影响**此后新建**的 run；run 159 的 `template_snapshot`（12-14 冻结）不变 |
| run 集级参数 `_params`（PATCH `/runs/:id/params`，热调） | **不能**（分组只有 image/video/audio/llm/compliance；未知分组/键 400） | `run-params.ts:28,61-105`；路由 `routes/runs.ts:640-682` | 159 `_params` 不是 compose 通道 |
| 合成配置 `_compose`（PUT `/runs/:id/compose/config`） | **不能**（白名单：transition/transition_duration/bgm_volume/bgm_fade/sfx_volume/multi_aspect/brand/subtitleBurn/brandApply/shot_durations；未知键 `bad_field 未知配置键`） | `compose-config.ts:196-274` | 159 可改的只有这些键 |
| 合成输入返修（ComposeInputRework） | **不能**（全仓 `keep_clip_audio` 只出现在 template/montage/args/index，无 rework/前端字段） | 全仓 grep（`apps/server/src` + `apps/web/src`） | — |
| 直接改 DB 的 `run.input` / `template_snapshot` | 非 API/UI 路径；本轮红线不做 | — | 不作为「不改代码走通」的答案 |

### Q1.3 互斥 / 报错 / 旁路分支（各自何时触发）

| 分支 | 触发条件 | 行为/文案 | 位置 |
|---|---|---|---|
| 严格交付闸 | `params.strict_delivery===true` 且无 `policy.approved` | 抛「严格合成缺少批准方案」 | `index.ts:91-93` |
| 混剪态禁用 | `strict===true` | `montageEnabled` 恒 false → 不进 montage/clipAudio | `montage.ts:29` |
| 双输入未声明 montage | `images` 与 `motion_clips` 同时非空且 `params.montage!==true` 且未显式 false | 抛「images 与 motion_clips 并存：混排需显式 params.montage=true（或 ken_burns/keep_clip_audio 触发）…」 | `index.ts:109-113` |
| 原生对白合成合法性 | `nativeAudio` 存在且（非 strictDelivery / 段数不等 / 非全 video / 有 voicePaths / 有 alignPlan / 有 xfade / 有片头尾 / timing 非法） | 抛「原生对白合成输入不合法，不能混入旁白、转场或片头尾」；且 `clipAudio` 与 `nativeAudio` 互斥（`!nativeAudio`） | `args.ts:117-121,127` |
| 音字对齐闸 | montageOn 且 voices 无 lineId/时长 → 走 `montage`（`index.ts:238-240`，日志「混剪态：音字对齐不启用…配音按连续轨混入」）；voices 为空 → `no_voices`（`:235-236`） | 都跳过 `planBestEffortTimeline` 与 `planLoopFill`（`planLoopFill` 只在 :254-257 的末端 else 分支） | `index.ts:218-258` |
| 转场 | `transitionUsable = (mode==='images' \|\| montageOn) && 段数>=2`；clips 非 montage 且 transition≠none → 仅日志「未生效（motion_clips 模式不支持）」，回落 none；montage 下允许 xfade | 不抛错 | `index.ts:373-381` |
| 字幕 / 贴片 | 无互斥报错；SRT/贴片按自身时间轴在拼接后烧录/叠加 | 若 SRT/贴片时间轴来自 TTS 而音频来自原生轨，会错位（无闸） | `index.ts:628` 附近合成日志；SRT 源见 159 资产 1998 |
| BGM / SFX | 与 clipAudio 无互斥：BGM `amix(clipa,bgm)`、SFX 终混纳入 `clipa` | 正常 | `args.ts:236-240,293` |
| voices 仍接入 | 不报错，但会：① `clipAudio=true` 时 `amix(clipa, outa)` 把 TTS 与原生轨叠在一起（`args.ts:217-219`）；② `clipAudio=false`（未开 keep_clip_audio）时只取 TTS 连续轨（`args.ts:204-210`），原生轨被丢 | 必须从 compose inputs 解绑 `voices`（`match-day-brief.yaml:243`） | `args.ts:204-210,217-219` |

### Q1.4 结论：差哪几处

**「现在就能走通，开关是 X」不成立；差 4 处（按 run 159 与通用新 run 分开列）：**

1. **run 159 的模板快照冻结**：`engine.ts:300` 用 `templateForRun` 优先 `template_snapshot`（`loader.ts:544-555`）；159 的快照 compose 仍是 `params:{fps,resolution,duration_per_shot,fit_voice,transition,cover}` + `inputs` 仍接 `voices/subtitle/overlays`（`match-day-brief.yaml:234-255` 同形）。任何 `_params`/`_compose`/返修接口都写不进 `keep_clip_audio`/`montage`（Q1.2 表），要改只能改库或新 run → **159 上无现有 UI/接口开关**。
2. **run 159 还缺 3 镜**：S7–S9（gen_tasks#783-785）12-18 11:11 以 MiniMax 402 `insufficient_balance_error (1008)` 失败、attempts=2；motion 步 failed → `loadStepOutputs` 只收 succeeded/skipped（`refs.ts:238-258`）→ compose 解 `steps.motion.assets` 会抛「上游步骤 motion 尚未成功（无产物）」（`refs.ts:63-66`），compose 本身跑不起来。续跑会重置未成功步骤任务（`run-resume.ts:212` `resetRunForResume` 任务循环 `:281-294`）→ 需先充值/换模型再跑 S7–S9。
3. **即使新 run，模板没有这个开关字段**：`match-day-brief.yaml` 的 compose 没有 `montage`/`keep_clip_audio`，inputs 也没有对应输入（`:234-255`）；不改代码只能通过「模板页 YAML 另存副本/直改」加两处（params 开 `keep_clip_audio: true` 或 `montage: true`；删 `voices`、建议同时删 `subtitle`/`overlays` 映射），并需 9/9 镜成功。注意 `match-day-brief.yaml` 无 `builtin: true`（可 PUT），但 `photo-montage.yaml` 这类带 `builtin: true` 的模板不可改（`routes/templates.ts:143`、`saveTemplate` `loader.ts:464`）。
4. **字幕/贴片时间轴**：SRT（资产 1998，52 cues / 110.88s，来自 TTS 实测时间轴）与贴片 JSON（0:3=32.7–35.8s、0:4=54.6–56.5s，来自生产单 TTS 时间轴）在路线 A 下没有重定时机制（`dialogue_subtitle` 的估算/实测字幕只服务原生对白批准链，pro 链不可达）；要保持字幕/贴片就得解绑它们，或接受错位，或另行做代码级重定时。

### Q1.5 丢掉原生轨后口型问题是否真的解决 / clipAudio 能否同时避开对齐与 loop-fill

- **丢原生轨不解决口型**：pro 链默认路径（`args.ts:127` 未命中、`:172-209` 只铺 TTS）里，画面嘴型来自视频模型按 `motion_prompt`（159 实发 S1 只有「口型快速开合，边说边换气」+ 1 个引号短语，不含台词全文/时序）自发生成；i2v 请求体只带 text+first_frame（kit `minimax-video.ts:107-136` 无音频输入位；官方文档亦无 i2v 音频输入）。丢掉的恰恰是与画面同源生成的原生音轨。
- **clipAudio 路径能不能同时避开 TTS 对齐与 loop-fill**：**能（在解绑 voices 前提下）**。
  - 对齐：`montageOn` 短路到 `alignReason='montage'`（`index.ts:238-240`）；无 voices 时更早走 `no_voices`（`:235-236`）；`planLoopFill` 只在非 montage 分支（`:254-257`）。
  - loop-fill：args montage 分支不使用 `-stream_loop`（`args.ts:145-149`：`-i seg.path` + `tpad`+`trim=duration=segLen`），phase1 按 clip 自身 `seg.durSec` 定长保留原声（`montage.ts:275-298`）→ 不会出现 159 原案里 S3–S6 配音比 clip 长 1.7–3.4s 被迫循环回放的形态（因为那份 TTS 不再进成片）。
  - 代价：成片时长 = Σ clip 时长（按资产 `duration` 整数：9/5/15…，`computeShotSegments` 走 `assets.duration`；clip 实测 9.417/5.167/15.084s 会被 phase1 trim 到 9/5/15s）；模型自说内容与脚本脱钩（Q2 推断：实际有声占比远少于台词）；字幕/贴片失配（Q1.4 第 4 条）；`montage` 会以 libx264 crf18/aac160k 重新编码每段（`montage.ts:207-208` 的 `encTail`）。

---

## Q2 H3 原生轨的内容性质（本地代理判定＝推断，不是事实）

### 2.1 方法（全量 6/6 镜 + 44/44 TTS 句）

- 不调任何付费 ASR。本地解码（ffmpeg-static 6.1.1）→ 16kHz 单声道 PCM → 自写分析（`jointav-options/analyze-audio.mjs`，可复跑）：
  - 25ms 帧 / 10ms 跳步 RMS；活动帧阈值 -35 dBFS；停顿 run ≥120ms；句首/句尾静音。
  - 基频 F0：活动帧 40ms 自相关（lag 40–228 采样 = 70–400Hz，相关 ≥0.55）；统计中位/p10/p90。
  - 频谱：512 点 Hann+FFT 累加活动帧功率 → 频段占比（0-100/100-300/300-1000/1000-2500/2500-4000/4000-8000Hz）、谱质心、100–6000Hz 谱平坦度。
  - 音节样能量峰率：±300ms 局部极大（阈 -30dBFS、最小间隔 80ms）/活动秒。
- 对比组：把每镜对应的 TTS mp3 依序拼接后做同一分析（9 镜），以及 44 句单条聚合。
- 说明：这些是**语音相似性代理指标**，不能证明语言、内容、说话人身份、是否逐字念出脚本，也不能替代听感。

### 2.2 读数摘要

**分镜视频原生音轨（全量 6/6）**

| 镜 | 总时长 | 有声秒/占比 | 句首/句尾静音 | 停顿次数 / 最长内部静音 | F0 中位（p10–p90）Hz | 浊音帧比 | 谱质心 Hz | 谱平坦度 | 300–4000Hz 占比 | 峰值率/s |
|---|---|---|---|---|---|---|---|---|---|---|
| S1 | 9.41s | 2.70s / 28.8% | 3.12s / 0.85s | 5 / 1.25s | 207.8（158–291） | 0.878 | 734 | 0.015 | 0.530 | 1.85 |
| S2 | 5.15s | 1.68s / 32.7% | 0.21s / 1.18s | 10 / 0.36s | 228.6（87–340） | 0.613 | 478 | 0.008 | 0.905 | 1.79 |
| S3 | 15.10s | 11.55s / 76.6% | 0.43s / 0.10s | 8 / 0.43s | 242.4（186–320） | 0.843 | 1109 | 0.004 | 0.814 | 2.16 |
| S4 | 15.10s | 2.80s / 18.6% | 3.11s / 2.89s | 5 / 4.86s | 266.7（205–400） | 0.889 | 1150 | 0.013 | 0.773 | 2.14 |
| S5 | 15.10s | 2.97s / 19.7% | 5.98s / 2.11s | 6 / 2.46s | 262.3（191–364） | 0.694 | 1664 | 0.014 | 0.596 | 1.68 |
| S6 | 15.10s | 7.37s / 48.9% | 0.97s / 1.33s | 10 / 1.27s | 231.9（178–320） | 0.858 | 1116 | 0.010 | 0.721 | 1.90 |

（S1/S2=H3-Max，S3–S6=H3-Lite；静音边界与上一轮 ffmpeg `silencedetect(-35dB,d=0.3)` 读数一致：如 S4 11.88s/15.08s 静音 ↔ 本次活动 2.80s。）

**同镜 TTS 拼接对照（全部 9 镜含 S7–S9；此处列 S1–S6）**

| 镜 | TTS 总长 | 有声秒/占比 | F0 中位（p10–p90） | 浊音帧比 | 谱质心 Hz | 谱平坦度 | 300–4000Hz 占比 | 峰值率/s |
|---|---|---|---|---|---|---|---|---|
| S1 | 8.67s | 5.72s / 66.1% | 238.8（157–340） | 0.795 | 1143 | 0.031 | 0.817 | 1.92 |
| S2 | 4.57s | 2.74s / 60.2% | 258.1（180–364） | 0.792 | 1130 | 0.028 | 0.800 | 1.82 |
| S3 | 17.02s | 11.66s / 68.6% | 262.3（170–372） | 0.703 | 1604 | 0.039 | 0.799 | 2.23 |
| S4 | 17.53s | 12.38s / 70.7% | 262.3（172–340） | 0.730 | 1359 | 0.034 | 0.772 | 2.50 |
| S5 | 18.13s | 12.97s / 71.6% | 266.7（167–364） | 0.712 | 1506 | 0.036 | 0.763 | 1.93 |
| S6 | 16.32s | 11.71s / 71.8% | 254.0（165–364） | 0.724 | 1374 | 0.035 | 0.733 | 2.13 |

TTS 44 句聚合：F0 中位 p10/p50/p90 = 216.2/258.1/296.3 Hz；谱质心 956/1333/1712 Hz；谱平坦度 0.023/0.033/0.047；语音频段 0.595/0.788/0.865；峰值率 1.47/1.97/2.92。

### 2.3 代理判定的推断与边界

**推断（非事实）**：
1. 6/6 原生音轨**像是类人声语音**而不是纯 BGM/噪声：F0 中位 208–267Hz 落在成年女性语音基频区（与 TTS 女声 216–296Hz 重叠）；谱平坦度 0.004–0.015 低（谐波/语音特征，白噪/宽带音高平坦度更高）；300–4000Hz 语音频段能量占比 0.53–0.91；音节样峰值率 1.7–2.2/s 与 TTS（1.8–2.5/s）同量级；浊音帧比 0.61–0.89。
2. **跨镜同声线一致性只能算「不矛盾」**：6 镜 F0 中位 208–267Hz、质心 478–1664Hz 存在离散（S2 质心 478、S5 1664），不像严格克隆同一音色，也可能是同角色不同场景/情绪/背景声影响；无法仅凭本地指标判定同一说话人。
3. **内容明显短于脚本**：有声占比 18.6%–76.6%（S1 2.7s、S2 1.7s、S4 2.8s、S5 3.0s 的有声段，对同镜 3–8 句、17–18s 的 TTS），S4 有 4.86s 连续静音、S5 有 5.98s 句首静音。结合 159 实发 prompt 只含一句动作描述 + 0–1 个引号短语（上一轮报告 3.2 节，如 S1 只引「只讲一场冷门」），**推断模型原生轨最多只念了短语/自发生成的短句，不可能逐字念完脚本**。这条推断与 S1 之外多数镜头「有画面但大量无声」的实测一致。
4. 因此路线 A 若直接采用原生轨，**台词逐字可控性与字幕对齐都不可靠**；这一点必须以人工试听确定（见 2.4）。

**不确定/未验证**：语言是否为中文、是否与画面口型逐帧同步（官方只写「输出有声视频」；kit 注释写「原生音画同步生成」为供应商侧描述，非本仓实测）、是否同一女声、是否含背景音/音效成分。

### 2.4 官方/kit 文档事实 & 人工试听选项

- kit 注释（`ai-provider-kit/src/protocols/video/minimax-video.ts:17`，sha `3429a1a5…`）：「H3 原生音画同步生成；官方另有 `generate_audio` 开关（默认 true 出声），kit 契约尚无承载位故不下发」；发请求体无该键（`:129-136`）。
- MiniMax 官方 V2 文档（2026-12-18 14:02 抓取，摘录存 `jointav-options/official-doc-excerpts.md`）：`generate_audio` 可选默认 `true`，true=输出有声视频、false=输出无声视频；型号档位与本地 `video-caps.ts` 一致；i2v（first_frame）宽高比由输入图决定（`adaptive`）；多模态参考（r2va）支持 `reference_audio`（WAV/MP3，≤3 条，单段 2–15s，总 ≤15s；官方示例 prompt「角色说话：…音色参考音频1」），但 **r2va 与 first_frame/last_frame 互斥**；官方该页未逐字承诺对白/口型同步。
- 第三方摘要（非官方，仅供旁证，不采纳为判据）：检索结果显示多家 2026 年评测/博客称 H3「generates audio together with the video」/「native audio」。
- **人工试听选项（推荐，0 元，无需任何 API）**：播放 3 段各 ~15s 即可定论——建议 `S1(9.4s H3-Max, 1797484141352-gen-mp4.mp4)`、`S4(15.1s H3-Lite, 1797563074317-gen-mp4.mp4)`、`S5(15.1s H3-Lite, 1797567916527-gen-mp4.mp4)`（覆盖有声音量最高 S3/S5、最静默 S4、最高码率 S1；若只想 3 段可换成 S3 代替 S1 看「连续说满」形态）。听审只需回答四问：①是否中文人声；②是否念出该镜台词/念了什么；③口型是否对得上该人声；④音色是否与 TTS 声线 `longanhuan_v3.1` 明显不同。

---

## Q3 档位与开通面

### 3.1 为什么 4/6 镜落到 H3-Lite（DB + 代码实际来源，非猜测）

- **代码事实：无自动选型/降档/配额逻辑**。`ai-video.ts:93-94` 从 `ctx.settings.video` 取 `provider`/`model`；`ensureEndpoint`（`:105-109`）只在 model 缺省时回落到 `resolveEndpoint('video', provider, pinOf(ctx.settings.video))` 的实例默认；`ctx.settings` 为“模板 defaults + 项目 settings + run `_params`”三层合并、`_params` 最优先（`context.ts:106-107`；`run-settings.ts:30-41`）。全仓 `apps/server/src` grep `MiniMax-H3-Lite`/`MiniMax-H3-Max` 除脚本外 0 命中（无硬编码降档）。
- **时间线（DB 行）**：
  - `pipeline_runs#159.input._params_log`（3 条，source 均 `user`）：
    - 12-17 13:08:36：`video.provider=minimax_video`、`video.model=MiniMax-H3-Max`
    - 12-17 14:05:25：清空两者（回落模板快照钉的 `volcengine_video`）
    - 12-18 11:03:21：`video.provider=minimax_video`、`video.model=MiniMax-H3-Lite`
  - `usage_records`：`#1548/#1549`（12-17 13:09:01，9s/5s，模型 `MiniMax-H3-Max`，单价 0.5002/s，¥4.5018/¥2.501）→ 对应 S1/S2（tasks #777/#778 完成时间 12-17 13:09:01）；`#1591/#1592`（12-18 11:04:34/39，15s×2，`MiniMax-H3-Lite`，0.26/s，¥3.9×2）→ S3/S4（#779/#780）；`#1624/#1625`（12-18 12:25:16，15s×2，`MiniMax-H3-Lite`，¥3.9×2）→ S5/S6（#781/#782）。
  - `api_configs#36`（minimax_video，is_default=1）当前 `model=MiniMax-H3-Lite`，`pricing={"second":0.26}`，`updated=2026-12-18 09:52:20`；`#23`（volcengine_video）当前 `model=doubao-seedance-2-5-flash-261115`、`pricing={"second":0.9}`、同批 09:52:20 更新。
  - 结论：**S1/S2 与 S3–S6 分别是在两次不同的 `_params.video.model` 设置下完成的**——12-17 13:08 那次 H3-Max 先跑通 S1/S2 后剩余 7 镜撞 MiniMax 402（`_resumeLog` 12-17 14:05:34 条），12-18 11:03 用户改成 H3-Lite 后续跑才跑通 S3/S4（S5/S6 提交后已完成、12:25 轮询取回）；S7–S9 在 11:11:35 再次 402（attempts=2）。无「配额降级」「自动择优」，是**中途改参 + 预算耗尽**的组合。
  - 另：全库 `usage_records` 按 provider/model 聚合（全量）：`minimax_video/MiniMax-H3-Lite` 4 条 60s ¥15.6（0.26/s）；`minimax_video/MiniMax-H3-Max` 10 条 54s ¥27.0108（0.5002/s，含 run 144 的 8 镜）；**`volcengine_video` 历史用量 0 条**。

### 3.2 `doubao-seedance-2-5-flash-261115` 404 ModelNotOpen 与 1.5-pro 下架 的含意

- **1.5-pro 下架（适配器硬拒）**：kit `volcengine-video.ts:14-16,61` 只接受 `doubao-seedance-2` 前缀，其他（含 `doubao-seedance-1-5-pro-251215`）在 `generate()` 入口就抛「仅支持 Seedance 2.x 系列模型…1.x 已下架」。159 首建（12-14 17:36）时模板快照钉 `volcengine_video`、实例 #23 配的 1.5-pro → 9 镜全败并在 5 次续跑中重放（`_resumeLog` 12-14 17:42 → 12-17 11:14）。含义：**这条供应商通道不是「填了 key 就能用」——必须先把实例 model 改成 2.x 有效型号，否则每次续跑都重复失败**（12-17 设计文档 `2026-12-17-chain-executability-design.md` 即因此而生）。
- **2-5-flash 404 ModelNotOpen**：`_resumeLog` 12-18 11:03:32 记录 S4/S3/S5 请求返回 `ModelNotOpen`（账号 `2107111713` 未在方舟控制台开通 `doubao-seedance-2-5-flash-261115`）。含义：**换供应商/换型号存在外部开通面**（方舟控制台逐模型开通，非本仓可改），且即使开通，`2-5-flash` 也**不在**原生对白背书表（`video-caps.ts:111-120` 仅 `doubao-seedance-2-0-260128 / 2-0-fast-260128 / 2-0-mini-260615`；wan 系仅 `wan3.0-video / wan3.0-video-prime`）。
- **切到背书表内 Seedance 2-0 需要什么**：
  1. 外部：在火山方舟控制台对目标 2-0 型号（精确 ID 见上）开通模型服务并保证账户余额/计费正常（ModelNotOpen 原文指引「Please activate the model service in the Ark Console」）。
  2. 仓内配置：`api_configs#23`（volcengine_video）的 `model` 改为任一背书 ID（或新建 active 实例并把 `is_default/priority` 调好；`resolveEndpoint` 取实例，`resolveNativeDialogueCaps` 按精确型号串判定）；`pricing.second` 填真实单价（当前 #23 的 0.9 是**配置值、非实测**，且当时绑定的是 2-5-flash）。
  3. 若要做「原生对白」还须走 Q4/Route B 的代码入口改造（route/pro 链无入口）——仅开通/改模型不会让 159 这类 route 模板自动带 `generateAudio`（`ai-video.ts:147,457` `audioOptions` 仍只来自 `approved` policy）。
- **单价对照（只报仓内/kit 在册数据）**：

| 型号/通道 | 仓内/kit 数据 | 口径 |
|---|---|---|
| `minimax_video / MiniMax-H3-Lite` | ¥0.26/秒（`api_configs#36.pricing`；usage 实测 0.26/s，159 四镜 60s=¥15.6） | 实测+配置一致 |
| `minimax_video / MiniMax-H3-Max` | ¥0.5002/秒（仅 usage 实测：159 两镜 9s+5s=¥7.0028；全库 10 条 54s=¥27.0108）；`api_configs#36.pricing` 只配了一档 0.26，**未分型号** | 实测 |
| `volcengine_video / doubao-seedance-2-5-flash-261115` | `api_configs#23.pricing` 配 0.9 元/秒；usage 0 条 → **未验证（无账单实测）** | 配置值 |
| `volcengine_video / doubao-seedance-2-0-*`（背书型号） | 仓内**无任何价格登记**（配置 pricing 未按型号、kit `catalog/pricing.ts` 无静态价表、usage 0 条）→ **未验证** | — |
| `aliyun_bailian_video / wan3.0-video` | `docs/acceptance.md:355`：北京标准价 **0.6 元/秒**、新加坡 0.74942 元/秒（按输入+输出秒计费的实测场景）；`:341` 既有 recipe 秒价 0.9 元；另同文档记录 2026-09-25 曾 HTTP 403 被拒（未定性） | 仓内历史记录 |
| `aliyun_bailian_video / wan3.0-video-prime` | `docs/acceptance.md:366`：官方契约 720P 输入/输出单价均为 **0.9 元/秒**（该文 S4 试修曾成功生成） | 仓内历史记录 |
| `kling_video / kling-3.0-omni` | `api_configs#38.pricing` 配 0.8 元/秒（未在背书表、无 usage） | 配置值 |
| TTS `aliyun_bailian_tts / qwen-audio-3.1-tts-flash` | 0.1 元/千字（`#32.pricing` `{"char":0.1}`；usage 实测 0.0001 元/字符；159 44 句 526 字 ¥0.0526） | 实测+配置一致 |

---

## Q4 两条可行动路线（+C 对照）的代价对比表

> 路线 A＝保留视频模型原生声轨（不装 TTS）；路线 B＝接入背书表内的原生对白链；路线 C＝不改架构只升 TTS 与文本模板（用户补充轴，一起列）。

| 轴 | 路线 A：原生声轨（不装 TTS） | 路线 B：背书原生对白链（Seedance 2-0 / wan3.0） | 路线 C：只升 TTS + 文本模板 |
|---|---|---|---|
| **音画同步表现力** | 画面与声轨同源生成（MiniMax 称「原生音画同步」；官方文档只承诺 `generate_audio` 默认出声）→ 口型-声轨**可能**天然更贴；但 159 实测有声占比 18.6–76.6%、S4 近 3/4 时长无声（推断非脚本逐字）。未人工试听 → 观感未验证。 | 设计目标即“模型原生出声 + 口型同步”：`dialogue.ts:24-37` 把角色表+逐字台词+情绪写进 prompt 并要求「生成原生同步人声与口型」；`dialogue-media.ts:17-45` 强校验非静音原声；背书仅 2-0/wan3.0 五款（`video-caps.ts:111-120`）。本仓无 2-0 真实产出证据（usage 0 条）；wan3.0-video-prime 在 `acceptance.md` 有 2026-09-25 试修成功记录但未做口型验收。**仓内实测=无/未验证**。 | **不解决口型**：仍 i2v 固定机位 + 独立 TTS 叠轨（`args.ts:172-209`），口型与声不同源；只能改善声音“AI 味”。 |
| **台词逐字可控性** | **低**：i2v 请求只收 prompt（`minimax-video.ts:107-136`）；159 prompt 无台词全文。可改 `match-shots.md`（非内置提示词，可编辑）把整段台词写进 motion_prompt，但没有忠实度校验（无 ASR）；本轮代理显示原生轨说话量远少于脚本 → 需试听验证。 | **高**：`compileDialogueShot` 逐字写入（`dialogue.ts:24-37`）；strict 路线 ASR 逐字核验（`dialogue-media.ts:47-66` `normalizeDialogueText(transcript.text)===compiled.text`），estimated 路线免 ASR 但强制人工审阅（`recipe.ts:22-58` 要求（`:53-57`） `asr` XOR `estimatedDialogue`；`milestones.md:658-663`）。 | **高**：TTS 逐句照读 `lines.json` 原文（`tts.ts:315`），无漏字风险；但表演风格弱（见下）。 |
| **时长/语速可控性** | **低**：时长只能选模型整数档 4–15s（Max 5–15，官方文档/`video-caps.ts`），语速/句间停顿由模型决定；159 的 S3–S6 台词 17.4–18.5s 会被 15s 夹断（原案）→ 路线 A 只能改短台词或拆镜适配 15s 上限。 | **高（有约束）**：总片长整数 10–90s（`contract.ts:82-83,93`）；台词容量预检「≤(镜长-0.5)×4 字」（`dialogue.ts:6-14`）；镜长必须 ≥ 批准镜长（`recipe.ts` superRefine「对白请求镜长不得小于批准镜长」；`dialogue-media.ts:47-51` 禁止循环/变速补齐）。语速仍由模型，不可逐句调。 | **高**：逐句合成 + 实测时长驱动视频时长（`align.ts:142-160`、`ai-video.ts:132-141`）+ `atempo` 0.5–2 / `speed`（但见“当前阻塞”）+ `pause_after_ms` 0–2000ms（`voice-effects.ts:39-48`）。短板是模型 15s 上限处会触发合成 loop-fill（`index.ts:254-257`）。 |
| **画幅与分辨率** | 不变：i2v 画幅由首帧决定（官方：ratio 恒 adaptive）→ 现首帧 1024x1536(2:3) 出 768x1152；H3-Lite/Max 仅 480P/768P（`video-caps.ts` MINIMAX_H3_MODELS）；成片 1080x1920 时裁切（`args.ts:165-167`）。 | Seedance 2.0：480p/720p、9:16 可选（`video-caps.ts` volcengine 分支）；wan3.0：2–30s、含 1080p（同文件）。 | 不变（同路线 A 画面侧）。 |
| **跨镜角色一致性控制** | 不变（首帧锚定 + 固定场景/人物锚定句，`match-shots.md:29`）。**原生声线跨镜一致性无保证**：H3 原生音频未带 `reference_audio`；官方 r2va 支持 `reference_audio`（≤3 条、2–15s、总 ≤15s，示例「音色参考音频1」），但 **r2va 与 first_frame 互斥**，改用它需改 ai-video 注入方式（`ai-video.ts:385-388` 现走 firstFrameUrl；kit `minimax-video.ts:103-105` 已守卫互斥）。 | 首帧 i2v + `compileDialogueShot` 角色表（appearance/voice 文本）；声线跨镜一致靠同一模型+同一文字声线描述，无音频参考注入（`dialogue.ts:33-35` 文本描述）。 | 不变（画面侧）；声音侧可换更贴人设的声线（`_params.audio.voice` 热调/实例 extra），但要避跨族音色（`extra-params.ts` qwenAudioVoiceIssue）。 |
| **单镜成本** | 与现状视频费相同：H3-Lite ¥0.26/s（15s=¥3.9）、H3-Max ¥0.5002/s（9s=¥4.50）；省掉 TTS ¥0.0526/片。9 镜全量按 15s Lite≈¥35.1（若全 Lite；按 159 实际 6 镜花费 ¥22.6 类推）。风险：余额不足会 402（159 S7–S9 实证）。 | Seedance 2-0 单价仓内无数据→**未验证**；wan3.0-video 0.6元/s、wan3.0-video-prime 0.9元/s（`acceptance.md:355,366`）；按 9 镜×15s=135s 粗算：wan3.0-video≈¥81、wan3.0-video-prime≈¥121.5（仅输出秒口径，实际计费规则以官方为准）。 | 视频成本不变；TTS 重合成全 44 句 ¥0.0526（usage 实测），若只改声线/文本不重跑视频，边际成本几乎为 0。 |
| **平台改动量（文件粒度）** | **0 行服务端/前端代码**，只改工作区文本：① `workspace/templates/match-day-brief.yaml`（compose `params` 加 `montage:true`/`keep_clip_audio:true`；`inputs` 删 `voices`，建议同时删 `subtitle`/`overlays`；可删 voice/subtitle 步省钱）；②（可选，让模型念台词）`workspace/prompts/match-shots.md`（非内置提示词，`routes/prompts.ts:112` 可写）。经模板页 YAML / 提示词页即可；但**无专属 UI 开关**，且需新建 run（159 快照不可改）。 | **大（≥10 文件，估算）**：入口已退场（`route-execution.ts:3`；`creation-chat/actions/index.ts:7` 只注册 `dialogue_subtitle`；`creation-video.ts`/`creation-merge.ts`/`strict-tts.ts`/`dialogue-subtitle.ts` 均依赖 `recipeOf(run)` 而 route 链无 recipe 写入点）；候选触及：`services/creation-chat/{recipe.ts,dialogue.ts,planning.ts,execution.ts,route-execution.ts,preflight.ts}`、`services/creation-chat/actions/{index.ts,creation-video.ts,creation-merge.ts,strict-tts.ts,strict-subtitle.ts,dialogue-subtitle.ts}`、`pipeline/{actions/ai-video.ts,actions/ffmpeg-merge/index.ts,actions/ffmpeg-merge/args.ts,chain.ts,action-registry.ts}`、`bootstrap-actions.ts`、新/改模板 YAML、`routes/creation-chat.ts`、前端规划/审阅组件（`apps/web` ≥1–2 文件）。外加控制台开通 + `api_configs#23` 改精确背书型号 +（strict 档）ASR 端点或（estimated 档）`dialogue_asr.strict=false`。 | **0 行服务端代码**（当前协议下）；只改 `workspace/prompts/match-lines.md`（增加 emotion_hint/语气标注、调整标点与停顿策略）与 `workspace/templates/match-day-brief.yaml`（voice 步 params：voice/speed/atempo；text 模板）；可选改 `api_configs#32` 声线（`longanhuan_v3.1` → 目录款 `longanhuan_v3.6`）。**若要情绪指令真正下发，需换模型族/供应商**（见阻塞）：如 `volcengine_audio`（`context_texts` 吃自然语言，kit `volcengine.ts:79-82,122`）或 `minimax_audio`（仅枚举情绪+`emotion_map`，kit `minimax.ts:14-16,41-43`）或 qwen3-tts-instruct 族（仅 model 名含 `instruct` 才下发 `input.instructions`，kit `aliyun.ts:40-44`）——均需配置+计价/可用性核验（未验证），后两者还需情绪枚举/voice 体系对齐。 |
| **当前阻塞项** | ① 159：S7–S9 缺镜（motion failed）+ MiniMax 402 余额；② 159 快照冻结不可改（要新 run）；③ 新 run 需人工改模板 YAML（无 UI 字段）；④ 字幕/贴片无重定时机制；⑤ 原生轨内容/口型未人工试听验证（Q2）。 | ① Ark 控制台未开通背书型号（ModelNotOpen 实证）；② route/pro 链无批准方案/recipe 入口、easy 批准链已退场；③ `ai-video` 的 `audioOptions` 与 `ffmpeg-merge` 的 `nativeAudio` 都只在 `approved` policy 下可达（`ai-video.ts:147,457`；`ffmpeg-merge/index.ts:91-93,141,575`；`args.ts:117-127`）；④ 2-0 单价未验证；⑤ estimated 档仍需人工审阅闸；strict 档 ASR 执行链此前冻结（`milestones.md:660`）。 | ① **当前模型 `qwen-audio-3.1-tts-flash` 走 `synthQwenAudioSpeech`，请求体只有 `{model,input:{text,voice,format}}`——`opts.emotion`（instructions）与 `opts.speed` 根本没下发**（kit `aliyun.ts:25-31,65-82`；即使实例 `extra.emotion_param="instructions"` 与 tts.ts 的 `resolveEmotionPayload` 算出值，也会在协议层被丢弃）；所以「只加 emotion_hint」在当前模型上无效；② 声线 `longanhuan_v3.1` 非 kit 目录已核实款（目录款 v3.6，`extra-params.ts:46-50`）；③ 画面侧仍是固定机位 i2v，不解决口型；④ 15s 上限与配音>15s 的 loop-fill 仍在。 |
| **口型问题是否解决** | 若原生轨确实是人声且与口型同步（待试听）：是（相对 TTS 叠轨）；若模型只出环境音/短句：部分。 | 设计目标是；仓内无 2-0 实测产物 → 未验证。 | **否**。 |

### Q4 结论（建议排序，不含猜测）

- 若目标是「先以最小成本验证/改善当前 159 这类片的观感」：**C（TTS 文本/停顿/声线/atempo）零开通、零视频重跑、¥0.05 级成本**，但注意当前模型吃不到 instructions——要真上情绪指令必须先确认并切换为吃 instructions/context_texts 的 TTS 模型族（配置层，需另核价格/可用性，未验证）；C 不动口型。
- 若目标是「验证同出是否更好」：**A 对「新 run」可行但只靠模板/提示词文本改（无 UI 开关、159 快照不可重开）**，且需先人工试听确认原生轨是人声+口型对（Q2）；同时必须解绑 voices 并接受字幕/贴片时间轴问题。
- 若目标是「台词逐字 + 原生对白的最终形态」：**B 能力最完整但改动与外部依赖最大**（开通 + 入口重建 ≥10 文件 + 单价未验证），当前不具备可执行前提。

---

## 未验证 / 证据缺口

- **未验证**：H3 原生轨的语言/文本内容/口型同步/是否同一说话人（需人工试听 3 段或付费 ASR；本轮仅做本地代理）；Seedance 2-0 与 2-5-flash 的真实单价（仓内无 usage、kit 无价表）；wan3.0-video/prime 在 native dialogue 下的实际输出质量（仅有历史试修成功记录，无口型验收）；路线 B 的前端改动文件数为工程估算（未实施）。
- **口径**：视频读数为 6/6 镜全量；TTS 统计 44/44 句全量；DB 聚合为全库全量（`usage_records` 按 provider/model 全量分组）；代码行号以 14:00 快照时的可读工作树为准，邻席可能继续改动（sha256/mtime 见下表与 `file-hashes.txt`）。
- **159 状态**：14:00 快照仍为 `failed`（updated 2026-12-18 12:25:16），无在飞任务；未做任何写操作。

---

## 证据索引

**DB（副本 `jointav-options/db-copy/studio.db`，14:00 13:41/13:52 同源）**：`q-run159.json`、`q-run159-video-tasks.json`、`q-usage-video-alltime.json`、`q-usage-video-detail-recent.json`、`q-usage-tts-alltime.json`、`q-api-configs-video-audio.json`。

**代码指纹（sha256 首 16 位｜mtime｜行号引用处）**

| 文件 | sha256 | mtime | 本文引用 |
|---|---|---|---|
| `apps/server/src/pipeline/actions/ffmpeg-merge/index.ts` | `cef3a6105468e8b4` | 2026-12-18 12:52:38 | `:81-88,91-93,109-115,141,160,218-258,373-381,446,553-575,597,620,697` |
| `apps/server/src/pipeline/actions/ffmpeg-merge/args.ts` | `c30a221a846302c9` | 2026-12-09 12:41:20 | `:117-127,145-149,165-172,204-219,236-240,293,310,399-401` |
| `apps/server/src/pipeline/actions/ffmpeg-merge/montage.ts` | `e649e546c747537f` | 2026-12-15 16:56:25 | `:28-35,275-301,355-402` |
| `apps/server/src/pipeline/actions/ai-video.ts` | `24b501762177569e` | 2026-12-18 12:31:08 | `:93-94,105-109,132-141,147,272,385-388,457` |
| `apps/server/src/pipeline/actions/tts.ts` | `47d0a9a14a6f2b50` | 2026-12-18 13:27:44 | `:195,304,315,342,558` |
| `apps/server/src/pipeline/context.ts` | `30092910160d388d` | 2026-12-18 11:19:12 | `:106-107` |
| `apps/server/src/pipeline/run-settings.ts` | `24bc6b429805a802` | 2026-12-17 13:31:36 | `:30-41` |
| `apps/server/src/pipeline/engine.ts` | —（见 file-hashes.txt） | — | `:300` |
| `apps/server/src/pipeline/refs.ts` | — | — | `:63-66,238-258` |
| `apps/server/src/pipeline/loader.ts` | `10cb7deb92658bd9` | 2026-12-17 12:09:51 | `:354-373,461-483,544-555` |
| `apps/server/src/services/run-params.ts` | `437b41dbb89c9336` | — | `:28,61-105` |
| `apps/server/src/services/compose-config.ts` | `ecb194ed9b25ad23` | 2026-12-16 14:02:59 | `:196-274` |
| `apps/server/src/routes/runs.ts` | `2e10bff0a5bdf453` | 2026-12-18 12:30:54 | `:529-562,640-682` |
| `apps/server/src/routes/templates.ts` | `c399aa81fb6c24e9` | — | `:137-150,202-226` |
| `apps/server/src/routes/prompts.ts` | `c7c14266b9bc236e` | — | `:97-118` |
| `apps/server/src/services/run-resume.ts` | — | — | `:212,281-294` |
| `apps/server/src/services/creation-chat/recipe.ts` | — | — | `:22-58,121`、`recipeOf` |
| `apps/server/src/services/creation-chat/dialogue.ts` | `b6fa421c13f7ff3c` | 2026-12-01 16:54:22 | `:6-14,16-46` |
| `apps/server/src/services/creation-chat/dialogue-media.ts` | — | — | `:17-45,47-66` |
| `apps/server/src/services/creation-chat/contract.ts` | — | — | `:82-83,93,118` |
| `apps/server/src/services/creation-chat/actions/index.ts` | `2cb4ed49f0b92786` | 2026-12-17 16:54:53 | `:7` |
| `apps/server/src/services/creation-chat/actions/{creation-video,creation-merge,strict-tts,dialogue-subtitle}.ts` | `74a0b01d…`/`3dde75a1…`/`88018a76…`/— | 12-01/12-16 | 仅探针引用，无注册点 |
| `apps/server/src/services/creation-chat/route-execution.ts` | `41b6f145a1ee4f68` | 2026-12-17 16:54:39 | `:3`（easy 批准链已下线） |
| `apps/server/src/pipeline/{chain.ts,action-registry.ts,builtin-assets.ts}` | — | — | chain 映射/注册槽/内置提示词清单（`match-*.md` 不在内置表） |
| `apps/server/src/pipeline/actions/ffmpeg-merge/{align.ts,loop-fill.ts}` | `c4fff718…`/`50edcf3f…` | 12-01/12-09 | `align.ts:142-160`、`loop-fill.ts:18-33` |
| `workspace/templates/match-day-brief.yaml` | `e516b4174a5e90c3` | 2026-12-17 12:42:51 | `:88,158-164,222-232,234-255`（无 `builtin: true`） |
| `workspace/templates/photo-montage.yaml` | `18fa05272892523f` | — | `:2,31,36,95-96,104` |
| `workspace/prompts/match-shots.md` | `4416d4ff3c74f8dd` | — | `:22,26,29,47-54` |
| `workspace/prompts/match-lines.md` | `6e271807f2f9fdff` | 2026-12-18 10:40:50 | `:24,30` |
| kit `catalog/video-caps.ts` | `01ca085d8cadd14a` | — | `:110-121`、`MINIMAX_H3_MODELS` |
| kit `protocols/video/minimax-video.ts` | `3429a1a511c3cc16` | — | `:17,107-136` |
| kit `protocols/video/volcengine-video.ts` | `f7152765054f4186` | — | `:14-16,61,102-112` |
| kit `protocols/speech/aliyun.ts` | `c801afc7781a5056` | — | `:25-44,65-82` |
| kit `protocols/speech/minimax.ts` | — | — | `:7-16,38-43` |
| kit `catalog/extra-params.ts` | — | — | `:46-56`（`isQwenAudioModel`、默认音色 v3.6） |
| `docs/acceptance.md` / `docs/milestones.md` | — | — | `acceptance.md:341,355,366`；`milestones.md:658-663` |

**外部官方文档**：MiniMax《创建视频生成任务》V2 文档（抓取 2026-12-18 14:02 +08，摘录 `jointav-options/official-doc-excerpts.md`）。

**实测读数**：`jointav-options/audio-proxy-analysis.json`（6 镜原生音轨 + 9 镜 TTS 拼接 + 44 句 TTS 单条，含 F0/频谱/停顿/峰值率）；测量脚本 `analyze-audio.mjs`（零付费、纯本地 ffmpeg 解码）。
