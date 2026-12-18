# 音画质量「AI 味」AB 实验方案与执行清单

- 日期：2026-12-18
- 仓库与基线：`D:/work/AI/Agent/agencys-content-studio`，HEAD=`c7ac383`（工作树混有邻席未提交改动；本文引用的代码行号以 2026-12-18 当前可读工作树为准）
- 前序文档（先读；本文只做设计与清单，不重复取证）：
  - `docs/analysis/2026-12-18-run159-audio-video-quality.md`
  - `docs/analysis/2026-12-18-joint-audio-video-options.md`
- 本文性质：**只设计实验与执行清单，不执行实验**。本轮零付费：未提交任何模型任务（LLM/TTS/图片/视频/ASR 均未调用）、未改代码、未启动/重启任何服务、未碰 3001 端口、未写 `data/studio.db`、未删改 `workspace/projects/86/` 下任何产物；只读复核仅包括：列出 6 个 mp4 / 44 个 mp3 并核对分镜→台词→文件映射、从 `台词.json` 复算 44 句 526 字、阅读模板/提示词/服务端与 kit 源码确认改动面与行号。
- 口径约定：159 的实测数字（时长、码率、音量、停顿、有声占比、帧差、费用）均引自前两份分析报告及其仓库外证据 `C:/Users/ooail/qoder-out/run159-forensics/`、`C:/Users/ooail/qoder-out/jointav-options/`，**本轮未重测**；文中每条数字均标注其口径（全量/代理/实测/配置值/在册价/未验证）。拿不到的数据一律写「未验证」。

---

## 0. 结论速览

- 用户猜测「视频和声音拆开造成质量差」在 159 上**没有被证实为充分原因**：159 的 6 段分镜 mp4 本身就是 H3 原生「音画同出」的产物（6/6 含非静音 AAC 32kHz 轨），只是合成链把它丢了（`ffmpeg-merge/args.ts:127`）。所以第一件事不是花钱重生成，而是**先听现有原生轨到底能不能听**。
- **用户最先该做的一个零成本动作**：做「组 0」的 6 对盲听 AB（现有 6 个 mp4 的**原生轨** vs **同镜 44 条 TTS 拼接轨**，同画面换音轨、随机标成 X/Y、封存对照表）。重点先听 **S1（H3-Max，9.4s）** 与 **S4（H3-Lite，原生轨约 11.9s 静音 / 4.86s 连续静音）**、**S5** 三对；6 对全跑约 15–20 分钟、¥0、不调任何付费接口。这一对耳朵的结论直接决定「要不要进组 2（原生轨路线）」。
- 成本梯度与一票否决链（详见第 2 节）：

| 档位 | 组 | 做什么 | 预计花费 | 结论怎么否决/解锁下一档 |
|---|---|---|---|---|
| T0 | 组 0 | 现状复现锚 + 6 对盲听 AB + 本地代理读数 | **¥0** | 原生轨盲选胜出且口型更贴 → 解锁组 2；原生轨被否决 → 组 2 一票否决、转组 1；两者都差 → 先组 1（最便宜） |
| T1 | 组 1 | 只改 TTS：声线 v3.6 / atempo / pause / 标点（不动画面） | **≤ ¥1.5**（每臂约 ¥0.45） | 最优臂自然度仍 ≤1 分或口型仍 0 分 → 停止继续加 TTS 臂；TTS 达标但口型 0 → 组 2/组 3 决定是否解决口型 |
| T2 | 组 2 | 保 H3 原生轨：只改模板（新 run），三污染项清零 | **≈ ¥28–35** | 原生轨台词大面积缺失/不可懂或口型仍 ≤1 → 否决原生轨为最终音频；仅当音频配方已锁定且画面分低才进组 3 |
| T3 | 组 3 | 统一 H3-Max + 允许运镜 + 真 9:16 首帧，音频固定为胜出配方 | **≈ ¥52–65** | 画面分提升且口型 ≥1.5 → 到此为止；口型仍 ≤1 且用户愿为原生对白另授权 → 才谈组 4 |
| T4 | 组 4 | 原生对白：先零费桩 → 可选 1 镜付费探针（¥4.8–12）→ 全链（需重开入口+查价） | 零费桩 **¥0**；探针 **≤¥12**；全链 **≈¥55–138**（单价口径未全验证） | 零费桩任一环失败（端点/鉴权/型号/入口）→ 冻结，不花钱 |

- 三条不可越过的铁律：
  1. **画面侧实验先清三污染项**：单镜台词实测 TTS ≤14.0s（不再触发 15s 夹取/loop-fill）、同一组只用一个视频档位（禁止 Lite/Max 混档）、首帧/成片必须真 9:16（不是 2:3）。每组固定值见第 3 节表。
  2. **当前 TTS 模型不吃情绪指令**：`qwen-audio-3.1-tts-flash` 走 kit 的 `synthQwenAudioSpeech`，请求体只有 `{model,input:{text,voice,format}}`；`emotion` 与 `speed` 在协议层被丢弃。**不得把「加情绪指令」列为组 1 可行变量**，除非先换成吃 `instructions`/`context_texts` 的模型族（`qwen3-tts-instruct` / `volcengine_audio` / `minimax_audio`），那属于另开组 1x（需查价/配置，未验证）。
  3. **任何付费动作前先过账本口径**：Seedance 2-0 系无在册价（先查价再跑，不入预算合计）；`doubao-seedance-2-5-flash-261115` 方舟未开通（404 ModelNotOpen）；MiniMax 余额 402 实证（159 S7–S9）。不要用「先跑一镜看看」代替查余额/查价。

---

## 1. 事实基线（引用，不重验）

> 本表全部为前两轮已确认事实的引用，附出处；本轮未重新测量。凡标「代理」者为本地音频/视频统计推断，不是人工听感；凡标「未验证」者不得外推。

| # | 事实 | 口径与出处 |
|---|---|---|
| 1 | 159 = `pipeline_runs.id=159`，`project_id=86`（项目名「赛事预测」），`chain_kind='route'` → pro 链，模板 `match-day-brief` v1 快照；终态 failed（motion 失败 6/9，真因 S7–S9 MiniMax 402 余额不足）；compose 未执行，无成片/封面 | 前报告一 §0/§1/§2；DB 只读副本；全量 |
| 2 | 6/6 分镜 mp4 自带 AAC 32kHz 立体声原生音轨，均非静音（mean −12.8 ~ −27.5 dB，max ≤0 dB） | 前报告一 §4.2；`run159-forensics/measure-videos.json`；6/6 全量 |
| 3 | 当前合成链丢弃 clip 内音轨：`args.ts:127` `clipAudio = montage && input.clipAudio===true && !nativeAudio`，未开 `montage|keep_clip_audio` 时只取 TTS 轨；模板 compose 无这两个开关（`match-day-brief.yaml:234-255`） | 前报告一 §4.1/§5；联合报告 Q1；代码只读 |
| 4 | H3 原生轨内容为**代理推断**：6/6 像类人声语音（F0 中位 208–267Hz、低谱平坦度、语音频段占比 0.53–0.91），但说话量远少于脚本：有声占比 18.6%–76.6%（S4 仅 2.80s/15.10s，最长内部静音 4.86s；S5 2.97s/15.10s）→ 模型最多念短语/自由发挥；**未试听 = 内容与口型未验证** | 联合报告 Q2；`jointav-options/audio-proxy-analysis.json`；6/6 全量，代理指标 |
| 5 | 当前 TTS = `aliyun_bailian_tts / qwen-audio-3.1-tts-flash`，声线 `longanhuan_v3.1`（实例 `#32` 配 `emotion_param:"instructions"` 但 159 的 44 句 `emotionHint` 全 null），逐句合成 + 本地 `atempo=1.08`；`match-lines.md:30` 删掉问号感叹号 | 前报告一 §2.1/§4.3；44/44 全量 |
| 6 | TTS 可达变量只剩：声线（目录已核实在册款 `longanhuan_v3.6`，kit `extra-params.ts:46-50`）、本地 `atempo`（`voice-effects.ts:27-36`，钳 0.5–2，1 视为关闭）、`pause_after_ms`（0–2000ms，`tts.ts:557-558` + `voice-effects.ts:32`）、台词文本与标点（`match-lines.md:24,30`）。`speed` 虽然 `tts.ts:120-121,315` 会传给 `synthSpeech`，但 qwen-audio 协议层丢弃（kit `speech/aliyun.ts:65-82` 只发 text/voice/format）→ **当前模型下 `speed` 与 `emotion` 都不可用** | 前报告一 §2.1；联合报告 Q4；kit 源码只读 |
| 7 | 4/6 镜落 `MiniMax-H3-Lite` 是 159 两次用户热调 `_params.video.model` 的时间夹缝（`_params_log` source 均 user），非自动降档；H3-Lite 码率 0.315–0.432 Mbps，H3-Max 5.326–5.598 Mbps（同 768x1152）；H3 全系仅 480P/768P；i2v 画幅由首帧决定，159 首帧 1024x1536(2:3)→输出 768x1152(2:3)，与模板声明 9:16 不一致 | 联合报告 Q3；前报告一 §4.1；6/6 全量 |
| 8 | 159 9 镜 `motion_prompt` 9/9 强制「固定机位中景，不推拉、不摇移、不换景」（`match-shots.md:49`）；实测帧差均值 0.596–1.195/255、scene_score 均值 ≤0.004、S4 冻结 3.125s | 前报告一 §3.3/§4.1；6/6 全量 |
| 9 | 夹断污染：S3–S6 实测 TTS 和 17.376/17.952/18.528/16.776s 超模型 15s 上限被夹到 15s，合成会 `loop-fill` 循环回放补齐（`loop-fill.ts:18-33`、`args.ts:157,164`）；这是独立于模型选择的已知破绽 | 前报告一 §3.3/§4.3；事实引用 |
| 10 | 余额/开通：MiniMax 402 实证（S7–S9 failed）；`volcengine_video / doubao-seedance-2-5-flash-261115` 404 ModelNotOpen（方舟未开通）；背书型 Seedance 2-0 三款未开通且仓内无价；`wan3.0-video` 0.6 元/s、`wan3.0-video-prime` 0.9 元/s（`docs/acceptance.md:355,366` 在册价，未实测本轮） | 前报告一 §2.2；联合报告 Q3.2；DB/在册记录 |
| 11 | 原生对白入口：route/pro 链模板无该分支；`ai-video.ts:147,457` 的 `audioOptions` 只在 creation-chat 批准方案 policy 下非空；easy 批准链已退场（`creation-chat/route-execution.ts:3`、`actions/index.ts:7`）；背书表为 `volcengine_video` 的 Seedance 2-0 三款 + `aliyun_bailian_video` 的 `wan3.0-video / wan3.0-video-prime`（kit `catalog/video-caps.ts:111-120`） | 前报告一 §5；联合报告 Q1/Q4；代码只读 |
| 12 | 当前 AI 配置里 `aliyun_bailian_video` 实例 `#49` 存在但 `model="happywan"`、`pricing={"second":1.2}`（配置值，未实测；且与 `docs/acceptance.md` 的 0.6/0.9 不一致）；`happywan` 不命中 kit 百炼视频档案 → 适配器会本地报「未登记百炼协议档案」。kit 自带**零计费视频探针** `probeVideoEndpoint`（空 `{}` 提交，缺 model 被服务端 400 拒，不创建任务；kit `dashscope/transport.ts:392-430`；服务端路由 `routes/api-configs.ts:453-475` 支持 `aliyun_bailian_video` 的「测试连接」） | 联合报告 Q3；`q-api-configs-video-audio.json`；本轮只读核对 |
| 13 | 159 TTS 费用实测：44 句 526 字 = ¥0.0526（0.0001 元/字，`api_configs#32.pricing={"char":0.1}` 与 usage 一致）；159 首帧图 9 张 ¥0.90（≈0.10 元/张）；159 LLM 文本链合计 ¥0.4596；159 视频 H3-Max ¥0.5002/s、H3-Lite ¥0.26/s（usage 实测） | 前报告一 §2.1；联合报告 Q3.1；usage_records 全量 |
| 14 | 159 台词 44 句共 526 字（本轮从 `台词.json` 复算）；分镜 9 镜；S1–S9 每镜 TTS 时长 8.832/4.632/17.376/17.952/18.528/16.776/10.008/8.640/8.136s（合计 110.880s） | `workspace/projects/86/source/1797240420696-台词.json`、`texts/1797240495241-分镜.json`、`run159-forensics/measure-audio-tts.json`；本轮只读复核 |

**未验证清单（本轮不代答）**：H3 原生轨实际语言/内容/口型（需听审）；TTS v3.6 与 atempo/pause/标点改动的听感；Z-Image-Turbo 网关是否接受 9:16 像素串；wan3.0 当前账号可用性/实际单价/计费口径（9-25 记录 `wan3.0-video` 曾 HTTP 403 原因未定性，`prime` 成功）；Seedance 2-0 单价；原生对白入口恢复改动量（≥10 文件为估算）；H3 原生轨在 H3-Max 下的表现（159 只有 S1/S2 两镜 Max）。

---

## 2. 一票否决链（成本梯度门禁）

### 2.1 链总览

```
T0 组0 (¥0) ──► T1 组1 (≤¥1.5) ──► T2 组2 (≈¥28–35) ──► T3 组3 (≈¥52–65) ──► T4 组4 (零费桩¥0 → 探针≤¥12 → 全链≈¥55–138)
    │                │                   │                    │                        │
    └─ 原生轨盲听 ───┴─ TTS 最优臂 ──────┴─ 原生轨可用性 ─────┴─ 画面+口型终判 ──────┴─ 原生对白价值 & 入口/价格
```

每一档都只回答一个问题；**上一档没通过，下一档不得花钱**。全局止损与预算帽见 2.3。

### 2.2 各档门禁与「本档结论 → 下一档」

#### 闸 0（T0，组 0，¥0）

- 必做：现状复现锚（S1–S6 的「原视频+TTS 轨」复现件）+ 6 对盲听 AB（原生 vs TTS）+ 记录已有代理读数（可直接引用 159 读数）。
- **放行 T1（组 1）**：TTS 在盲听中「自然度」或「声线贴人设度」均分 ≤1.0（0–2 标尺），或 6 镜中 ≥4 镜在 Q8「更像成品」选了原生轨 → 说明 TTS 确有低成本改善空间，做组 1。
- **放行 T2（组 2）**：必须同时满足（用三问：Q1/Q5/Q8，0–2 分标尺，详见第 5 节）：
  1. ≥4/6 镜在 Q8（更像成品）选原生轨；
  2. 口型同步均分：原生 ≥1.2 且比 TTS 高 ≥0.5（TTS 为同画面叠 TTS 轨，天然口型不同步）；
  3. 人声可用：≥4/6 镜能辨认是中文人声，且能对上该镜台词主题（Q6/Q7：不是大段听不懂/纯噪声）。
- **一票否决 T2（组 2）**：≥4/6 镜 Q8 选 TTS，或 ≥3 镜出现「不像人声/听不懂/口型完全不对」→ 关闭「保 H3 原生轨」路线，**不给组 2 花一分钱**；组 4 同时冻结（更贵的同一假设）。
- **混合（两条都不满足）**：先做 T1（最便宜、只花约 ¥0.45–1.5）；组 2 暂缓，按组 1 后是否仍受口型拖累再复评。
- 无论结果如何：若 TTS 与原生轨在 6 镜中 Q8 都 ≤2/6 选「都不要」，直接跳过 T2 的音频理由；仅当用户仍愿为画面问题投入时按组 3 视觉轴评估（且必须先锁定音频配方）。

#### 闸 1（T1，组 1，≤¥1.5）

- 必做：最多 3 个 TTS 臂（G1-A 声线 v3.6；G1-B 声线 v3.6 + atempo 1.0 + pause 策略；G1-C 可选标点臂），每个臂都是新 run 且停在 subtitle 闸门（不产生图/视频费）。
- **通过（音频配方可用）**：最优臂相对 159 TTS，盲听自然度 ≥1.5/2 或盲选胜出 ≥4/6 镜，且声线贴人设度 ≥1.5/2。
- **一票否决**：最优臂自然度仍 ≤1.0 或盲听仍多数选 159 TTS → **停止继续加 TTS 臂**（不再花钱调 TTS）；把「TTS 只能到这里」写进结论。
- **解锁 T2/T3 的附加条件**：TTS 即使达标，口型同步在 i2v+TTS 叠轨下恒为 0（结构性）；若用户把口型列为必解项且闸 0 未否决原生轨 → 解锁 T2；若口型不是必解项而画面分 ≤1 → 解锁 T3（音频配方固定为 G1 胜出者）。
- 组 1 结论**永远不能**解锁 T4（组 4）。

#### 闸 2（T2，组 2，≈¥28–35）

- 必做：三污染项清零（见第 3 节）下，用模板开关 `keep_clip_audio` 让成片吃 H3 原生轨；新 run 全 9–12 镜统一 H3-Lite。
- **通过**：口型同步均分 ≥1.2；自然度与声线均分均 ≥1.5；且台词内容可接受（≥80% 镜主要意思可辨、无 ≥2 镜大面积漏念/不可懂）。→ 锁定原生轨配方，解锁 T3（画面升级）。
- **一票否决**：口型 ≤1.0，或 ≥2 镜台词大面积缺失/不可懂 → **否决原生轨为最终音频配方**，组 4 同时冻结（更贵的原生对白不成立）；若组 1 已有 TTS 胜出配方且画面分 ≤1，仍可解锁 T3（但音频固定为 TTS 配方，且不烧字幕/贴片）。
- 单点可选：若组 2「只败在台词未念全」，可另开 G2-p 臂（在 `match-shots.md` 的 `motion_prompt` 写入该镜逐字台词）单独计费、单独判定；不得与组 2 混判。

#### 闸 3（T3，组 3，≈¥52–65）

- 必做：全 9–12 镜统一 H3-Max；`match-shots.md:49` 允许运镜；首帧真 9:16；音频固定为 T1/T2 胜出配方（不得同时换两个轴）。
- **通过**：画面分（镜头运动+锐度/跨镜一致）较组 2/基线提升 ≥2 分，且口型同步 ≥1.5 → 到此为止，不再进组 4；以 G3 成品为当前最优。
- **解锁 T4（组 4）**：仅在「Max + 运镜 + 真 9:16」后口型同步仍 ≤1.0，且用户把口型列为必解项且愿另授权组 4 预算 → 才允许做组 4 的**零费桩**。
- **一票否决**：若画面提升 <2 分或跨镜一致性 0 分（换脸/换景）→ 停止升档，回到提示词/首帧策略重议，不向组 4 花钱。

#### 闸 4（T4，组 4）：零费桩 → 付费

零费桩（全部必须通过才谈花钱，详 8.5）：
1. **配置/背书静态核验**：`api_configs#49` 存在；`resolveNativeDialogueCaps('aliyun_bailian_video','wan3.0-video')` 非空且 `dialogueAudioOptions` 返回 `{generateAudio:true,promptExtend:false}`；当前 `model="happywan"` 不命中任何百炼协议档案，必须由授权人改成精确背书型号；
2. **真端点零计费连通探针**：对 `aliyun_bailian_video` 实例点「测试连接」（或 `POST /api/v1/api-configs/49/test`）——kit 发空 `{}` 到视频生成端点，预期 400 BadRequest/InvalidParameter（端点+鉴权连通、不创建任务）；401/403 即鉴权/地域失败，立即冻结；
3. **本地请求体干跑**：用本地 fetch 桩拦 `AliyunBailianVideoAdapter.generate`，确认 wan3.0 i2v+diaglogue 请求体可拼出：`model=wan3.0-video`、`input.media` 首帧、`parameters.audio===true`、`prompt_extend===false`、`ratio=9:16`、时长合法；0 网络；
4. **入口核验（硬闸）**：当前 route/pro 链没有原生对白入口（`ai-video.ts:147,457` 只在批准 policy 下传 audioOptions；easy 批准链已退场）→ 即使端点通过，**产品链上跑不了原生对白**；不恢复入口就不许花钱（恢复入口 ≥10 文件的工程估算，见前报告 Q4，须 Leader/用户另批）；
5. **价格/账号核验**：`#49` 配置价 1.2 元/秒 vs `docs/acceptance.md` 的 0.6/0.9 不一致，先向官方/账单确认单价与地域，且 9-25 记录过 `wan3.0-video` 403；未确认前不跑全链。
6. 若 1–5 全绿：可先做 **G4a 单镜付费探针**（1 镜 8–10s，预算上限 ¥12），质量过关再议 G4b 全链（需入口恢复 + 单独授权）。

### 2.3 全局止损

- **预算止损**：默认路线（G0–G3）累计硬上限 **¥102**（组1≤1.5 + 组2≤35 + 组3≤65，各档帽已含 15–20% 冗余）；含 G4a 探针 ≤¥114；G4b 单独授权。任一阶段实际账单超过该档上限 1.2 倍即停、保留证据复盘。
- **质量止损**：任一档最佳配方「AI 味总分」（六维 0–12 分，第 6 节）≤5/12，或声称解决口型的档位里口型同步仍 0 分 → 停止向下一档加码。
- **技术止损**：同一步连续 2 次生成失败（402/403/404/其他）即停，不做自动重试；把失败原文与 task 状态记录到证据目录，路由给 Leader。
- **数据止损**：不得改动 `workspace/projects/86/` 与 159 的 DB 行；所有实验用**新建实验项目**与仓库外工作目录；DB 只读查询走三件套副本＋参数绑定。

---

## 3. 变量隔离：三污染项与固定基线

### 3.1 三个污染项（任何画面侧实验必须清零）

| 污染项 | 159 现状 | 清零判据（硬闸） | 怎么设 |
|---|---|---|---|
| ① 台词超 15s 被夹断 + loop-fill | S3–S6 实测 17.376/17.952/18.528/16.776s → 夹到 15s（短 1.69–3.44s），合成会循环画面补齐 | 逐镜 TTS 实测和 **≤14.0s**（留 1s 余量）；`max_sec_per_segment` 输入设 10s（预估≤10s → 实测约 10.8s），subtitle 闸门逐镜核验，超 14.0s 立刻停、不进 shots/frames/motion | 模板 input `max_sec_per_segment: 10`（`match-day-brief.yaml:50-54` 默认改或建 run 时手填 10）；subtitle 闸门只读核验 |
| ② Lite/Max 混档 | S1/S2=H3-Max（5.3–5.6 Mbps），S3–S6=H3-Lite（0.32–0.43 Mbps）；`_params_log` 两次用户热调 | 一组内所有镜 `model` 完全一致；motion 前锁定，中途不得 PATCH video.model；完成后核对全部 shot_video 资产 `params.model` 同值 | `_params.video.provider=minimax_video`，`model=MiniMax-H3-Lite`（组2）或 `MiniMax-H3-Max`（组3）；在 brief 闸门等待时用参数热调面板/`PATCH /runs/:id/params` 一次设定 |
| ③ 首帧 2:3 vs 9:16 | 首帧 1024x1536（2:3）→ 视频 768x1152（2:3）；i2v 宽高比由首帧决定（kit `minimax-video.ts:14,136-137`），模板写 9:16 无效 | 首帧与成片宽高比 = 0.5625 ± 0.005（9:16）；非 9:16 的镜直接判画面维度不合格 | `_params.image.size` 或模板 `defaults.image.size` 设为 9:16 像素串（推荐 `864x1536`，备选 `1080x1920`）；**网关是否接受未验证** → 先只花 frames 步（¥0.90–1.20，gate 在 motion 前），逐张 ffprobe 核验，不合格不入 motion |

### 3.2 每组固定值矩阵（写死，不得变）

| 固定项 | 组 0（基线锚） | 组 1（TTS-only） | 组 2（原生轨） | 组 3（画面升级） | 组 4（原生对白） |
|---|---|---|---|---|---|
| 台词单镜时长上限 | 原样（S3–S6 17.4–18.5s 被夹到 15s） | 沿用 159 的 44 句（不重生成、不评时长夹断）；新 run 仅停在 subtitle 闸之前 | 实测 TTS 和 ≤14.0s（估 ≤10s） | 同组 2（≤14.0s） | 镜长 8–12s，逐镜台词字数 ≤(镜长−0.5)×4（dialogue.ts:6-14 容量规则） |
| 视频模型档位 | Max×2 / Lite×4 原样 | 不生成视频 | 全镜统一 `MiniMax-H3-Lite` | 全镜统一 `MiniMax-H3-Max` | 全镜统一 `wan3.0-video`（或 prime，二选一，不混） |
| 分辨率档 | 720p→768P | — | 720p→768P | 720p→768P | 720P（万相档；1080P 另议） |
| 首帧/成片画幅 | 1024x1536→768x1152（2:3 原样，保留污染做锚） | 不涉及 | 首帧 9:16；成片 9:16（0.5625±0.005） | 同组 2 | 9:16（首帧 9:16 或 wan ratio 9:16） |
| 画面提示机位 | 固定机位（`match-shots.md:49` 原样） | — | 固定机位（与 159 同，不改 prompt） | 允许运镜（改 `match-shots.md:49`） | `compileDialogueShot` 对白 prompt（逐字台词+情绪；入口未恢复） |
| 音频配方 | TTS 44 句（v3.1 / atempo 1.08），丢弃原生轨 | TTS 候选臂（见 4.2） | H3 原生轨（`keep_clip_audio`，解绑 voices） | 固定为组 1 或组 2 胜出配方 | 模型原生对白（`generateAudio:true`） |
| 字幕/贴片 | 未执行（compose 未跑） | 不烧 | **不烧**（解绑 subtitle/overlays，否则时间轴是 TTS 的，错位） | 不烧（比较画面纯净；字幕返工另开） | 不烧（原生对白字幕另做） |
| BGM/SFX | 无 | 无 | 无 | 无 | 无 |
| 脚本/生产单 | 159 原稿 | 新 run 在 brief 闸门用 `text_override` 粘贴 159 生产单原文（保持同一逐字稿） | 同组 1 | 同组 1 | 同组 1（或对白规划稿） |

### 3.3 其它必须固定/记录的项

- **剧本一致化**：新 run 的 `brief` 闸门支持 `text_override`（`engine.ts:175-190`，路由 `routes/runs.ts:239-263` 透传）；把 `workspace/projects/86/texts/1797240378823-生产单.md` 全文粘进去再批准。`cast_lines` 仍由 LLM 生成（温度 0.7），完成后把新 `台词.json` 与 159 的逐句比对（id + text）；如有差异，作为协变量记录，不得悄悄忽略。
- **TTS 作为计时尺**：组 2/组 3 保留 `voice` 步（motion 需要它算每镜时长，`ai-video.ts:132-141`），但 `atempo` 固定 1.08、声线固定 `longanhuan_v3.1`（与 159 同），只用其时长得出的分镜时长，成片不装它的音轨（组 2）或按胜出配方装（组 3）。
- **帧/图/字幕时间轴代价**：组 2 的 `montage` phase-1 会按资产 `duration` 整数（9/5/15…）定长并重编码、把原声 `apad/atrim` 对齐（`montage.ts:275-298`）；成片时长 = Σ clip 资产时长，不是 TTS 时长；字幕/贴片时间轴错位是已知代价（不在本轮验收）。
- **`_params` 改动留痕**：每次 `PATCH /runs/:id/params` 都会写 `_params_log`（source:user）。实验完成后逐 run 核对 `_params_log` 只有一次 video.model 设置、且所有 shot_video 资产 `params.model` 同值。

---

## 4. 实验矩阵

### 4.1 总表

| 组 | 假设/问题 | 改动面（文件:行/字段；入口） | 三污染项固定值 | 核心判据 | 预计花费 | 解锁/否决 |
|---|---|---|---|---|---|---|
| 组 0 | 现状锚：现有原生轨到底能不能听/口型是否更好 | 不改产品；只在仓库外复制 6 个 mp4 与 44 个 mp3 做 A/B（第 5 节） | 保留 159 原样（作锚，不用于单变量判定） | 盲听 Q1/Q2/Q5/Q8 + 六维分 + 已有代理读数 | **¥0** | 闸 0 规则（见 2.2） |
| 组 1 | TTS 还能救多少（声线 v3.6 / atempo / pause / 标点） | ① `_params.audio.voice=longanhuan_v3.6`（RunFormModal 高级/热调面板，有 UI）；② 模板副本 `voice.params.atempo`（`match-day-brief.yaml:164`，**无 UI 字段，改 YAML 原文**）；③ `workspace/prompts/match-lines.md:24,30`（提示词页可编辑，有 UI）；④ 新 run 输入 `max_sec_per_segment` 等（RunFormModal 有 UI）；⑤ brief 闸门 `text_override`（闸门弹窗有 UI） | 不生成画面；沿用 159 44 句；新 run 用 `with_subtitle_review=true` 停在 subtitle 闸门（不进入 shots/frames/motion） | 盲听（音频）：自然度/声线贴人设/停顿分布/时长；不与口型混判 | **≤¥1.5**（每新 run 约 ¥0.45；最多 3 臂） | 闸 1；不能解锁组 4 |
| 组 2 | 保 H3 原生轨（不改 prompt、只改模板）在清零污染后是否可用 | ① 模板副本 `match-day-brief-ab-g2`（`key` 第 1 行；`inputs.max_sec_per_segment.default` 第 54 行 14→10；`defaults.image.size` 第 87 行改 9:16；compose 第 234–255 行删 `voices/subtitle/overlays`、params 加 `montage:true`+`keep_clip_audio:true`，**模板无专用表单开关，改 YAML 原文**）；② `_params.video` 统一 Lite（热调面板/API）；③ 不改 `match-shots.md`；④ frames 步 `image_size` 可走 `_params.image.size`（热调面板 UI） | 单镜 TTS ≤14s（估≤10s）；全镜 H3-Lite；首帧/成片 9:16；720p→768P；无字幕/贴片/BGM | 音频与口型六维 + 台词覆盖 + 代理读数（帧差/冻结/码率/停顿） | **≈¥28–35** | 闸 2；通过才锁原生配方 |
| 组 3 | 画面升级：统一 H3-Max + 允许运镜 + 真 9:16 首帧 | ① 模板副本 `match-day-brief-ab-g3`（同组 2 固定项）；② `_params.video.model=MiniMax-H3-Max`（热调/API）；③ `workspace/prompts/match-shots.md:49` 机位规则改为允许单一平滑运镜（提示词页可编辑，有 UI）；④ 音频按组 1/组 2 胜出者固定（组 2 胜→沿用 keep_clip_audio；组 1 胜→恢复 voices 绑定、去掉 montage/keep_clip_audio） | 单镜 TTS ≤14s；全镜 H3-Max；首帧/成片 9:16；720p→768P；无字幕/贴片/BGM | 画面四维+口型；对比组 2/基线帧差均值、冻结、码率、跨镜一致 | **≈¥52–65** | 闸 3；口型仍 ≤1 才谈组 4 |
| 组 4 | 音画同出原生对白（wan3.0）是否值得换模型+重开入口 | 先零费桩（0 改动）；若要跑通产品链：`api_configs#49.model` 改背书型号（AI 配置 UI）、改 price 字段前先核实（配置 vs 文档冲突）、恢复 route 链原生对白入口（代码改动，另批）；`workspace/templates` 无现成入口 | 镜长 8–12s；全镜同一 wan 型号；9:16；无 TTS 叠轨 | 零费桩全绿 → 单镜探针质量/口型 → 再议全链 | 零费桩 **¥0**；G4a 探针 **≤¥12**；G4b **≈¥55–138** | 闸 4；任一环失败冻结 |

### 4.2 组 1（TTS 可行变量）细节

**可行变量（仅这四个，别加别的）**

| 变量 | 当前值（159） | 组 1 候选 | 生效路径 / 入口 | 备注 |
|---|---|---|---|---|
| 声线 | `longanhuan_v3.1` | `longanhuan_v3.6`（kit 目录在册款） | `_params.audio.voice`（RunFormModal 高级/热调面板，有 UI；ASCII 校验通过） | `api_configs#32` 实例默认声线不改，避免影响别的项目 |
| atempo | 1.08（`match-day-brief.yaml:164`） | 1.0（关闭本地变速）；可选 1.04 | 模板 `voice.params.atempo`（**无 UI 字段，改模板 YAML 或复制模板**；`_params.audio` 白名单无 atempo） | `planVoiceEffects` 钳 0.5–2、1 视为关闭；改变 atempo 会改变每镜时长 |
| 停顿 | 仅每段末句 `pause_after_ms:150`（`match-lines.md:24` 字段要求）；句首静音 78–128ms 几乎固定、句尾 139–368ms | 段内句末 120ms、段末 300ms（或问号/感叹号句末 200ms） | `match-lines.md:24` 字段要求（提示词页可编辑，有 UI）→ 重生成台词 JSON；`tts.ts:557-558` 逐句读取，`voice-effects.ts:32` 钳 0–2000ms | 是句尾补静音（`apad`），不生成气口；看听感是否只是“停顿有层次”仍显机械 |
| 标点 | `match-lines.md:30` 强制只留逗号句号；159 生产单正文实测 0 个问号/0 个感叹号（本轮复核） | 保留 ？！：需**同时**改 `match-lines.md:30` 与 brief 文本（闸门 `text_override` 把 8–10 个句末「。」改「？」「！」并记录）；否则正文没有 ？！，改规则无效果 | `match-lines.md`（提示词页）+ brief 闸门 `text_override`（闸门弹窗） | 有风险：供应商可能把 ？/！ 念成语气词或改变韵律 → 只在组 1-B 通过后作为可选臂 |

**明确不可行的变量**（不要列进组 1）：`emotion_hint` / 情绪指令（qwen-audio 协议丢弃 `emotion`）、`speed`（qwen-audio 协议丢弃）、换 TTS 模型族（要配置+查价，另立组 1x，未验证）。声音侧的嗓音/口音克隆等也不在本轮。

**组 1 臂设计（最多 3 臂；每臂一个新 run，`with_subtitle_review=true`）**

- **G1-A（声线单变量）**：`template_key=match-day-brief`（原模板），`_params.audio.voice=longanhuan_v3.6`，其他全同 159（atempo 1.08、pause 150 段末、标点规则不动）。新 run 用 159 生产单 `text_override`，停在 subtitle 闸门。
- **G1-B（声线 + 节奏组合）**：模板副本 `match-day-brief-ab-g1`：`voice.params.atempo: 1.0`；提示词 `match-lines.md:24` 改 pause 规则；`_params.audio.voice=longanhuan_v3.6`；同 159 生产单。若 B 胜出，再按需做 G1-B1（只 atempo）或 G1-B2（只 pause）归因（可选，各约 ¥0.45；如预算紧可跳过，只看组合是否达标）。
- **G1-C（可选标点臂）**：在 G1-B 配置上叠加标点改动（`match-lines.md:30` 保留 ？！ + brief 文本 8–10 处句末加 ？！）。仅当 G1-B 自然度提升但仍有「语气平/朗读腔」才做。

**操作要点**

- 新 run 输入 `with_subtitle_review: true`：subtitle 步后有 `gate: required`（`match-day-brief.yaml:175-179`），run 会停在 `waiting_input`，**不要点 skip（skip_label 是「免审直接出图」，会继续花 frames 的 ¥0.90）**；听审完直接 `POST /runs/:id/cancel`。
- 新 run 建在**新建实验项目**（不要用项目 86），避免动 159 产物与项目数据。
- 组 1 只评声音（自然度、声线、停顿、时长、可懂度）；不要拿组 1 的 TTS 去评口型（画面口型是 159 视频模型自发挥的，与 TTS 无关）。
- 可选零费预试：在仓库外把 159 的 44 条 mp3 复制后套 `atempo=0.96/1.04` 听方向（注意这是对已 1.08 重编码的二次处理，只供方向参考，不等于重合成）。

### 4.3 组 2（保 H3 原生轨，只改模板，新 run）细节

**改动清单（文件:行 → 改什么）**

1. 复制模板：`workspace/templates/match-day-brief.yaml` → 新模板 `match-day-brief-ab-g2`（模板页「另存/新建」或 `POST /api/v1/templates`；YAML 内 `key:` 第 1 行改成 `match-day-brief-ab-g2`）。`match-day-brief` 无 `builtin: true`，但建议用副本避免影响日后其它 run。
2. 第 54 行 `max_sec_per_segment` 默认 `14` → `10`（或建 run 时输入 `max_sec_per_segment: 10`，模板不改也可）；目的：预估段长 ≤10s → TTS 实测约 10.8s/镜，全部 ≤14s。
3. 第 87 行 `defaults.image.size: "1024x1536"` → `"864x1536"`（9:16；备选 `"1080x1920"`）。**网关是否接受 9:16 未验证**；也可不改模板，在建 run 表单「出图尺寸」/热调 `_params.image.size` 填入（有 UI）。
4. 第 234–255 行 compose 步骤：
   - 输入里**删除** `voices: steps.voice.assets`（第 243 行）、`subtitle: steps.subtitle.assets`（第 244 行）、`overlays: steps.overlays.asset`（第 245 行）；
   - `params` 下**新增** `montage: true` 与 `keep_clip_audio: true`。
   - 原因：`montageEnabled` 由 `keep_clip_audio===true && hasVideoSeg` 触发（`montage.ts:28-35`），`clipAudio = montageOn && params.keep_clip_audio===true`（`index.ts:597` → `args.ts:127`），phase-1 按段保留原声（`montage.ts:275-298`），phase-2 `[i:a]` 拼成连续轨；若 `voices` 还在，`args.ts:217-219` 会把 TTS 与原生轨 `amix` 叠在一起；`subtitle/overlays` 时间轴基于 TTS，必错位。
   - `motion` 步第 222–233 行保持 `voices` 输入不动（只用来算每镜时长）；`voice` 步第 164 行保持 `atempo: 1.08`（时间尺口径与 159 一致）。
5. `_params.video`：建 run 时或停在 brief 闸门时通过热调面板/API 设 `provider: minimax_video`、`model: MiniMax-H3-Lite`、`resolution: 720p`；一次性设好，**motion 步执行中途禁止再改 model**。
6. 不动 `match-shots.md`（固定机位、五要素原样）：组 2 只测音频通道改变，不混入 prompt 变量。
7. 前置检查：先看 MiniMax 余额（159 S7–S9 402 实证）；余额未知/不足则不启动 motion，避免续跑失败。新 run 用 159 生产单 `text_override`（保持同一逐字稿）。

**固定值**：单镜 TTS 实测和 ≤14.0s；全镜 H3-Lite；首帧/成片 9:16；720p→768P；无字幕/贴片/BGM；固定机位。

**检查点（花钱前；建 run 时同样设 `with_subtitle_review: true`，用闸门卡两处检查点）**：

- brief 闸门：`text_override` 粘 159 生产单 → 批准（若已设 `_params`，确保在批准前设完）。
- subtitle 闸门（voice 已完成、shots/frames/motion 尚未运行，run 停在 `waiting_input`）：
  - 逐镜 TTS 实测和是否 ≤14.0s？超了立刻停，不批准（可 rerun cast_lines 改短）；合格才批准进入 shots → frames。
  - 用只读副本/资产时长核对每镜 TTS 时长；同时记录每镜字数与 est_ms。
- frames 步完成后的 frames 闸门（gate 停在 motion 前，`match-day-brief.yaml:205-208`）：
  - 9–12 张图是否全部 9:16（ffprobe `width/height`）？失败即不批准 motion，调整 size 或停。
  - 这一步最多花 9–12 张图约 ¥0.90–1.20；不许跳过闸门直接进 motion。
- motion 步完成后：
  - shot_video 数量 = 分镜数；全部资产 `params.model === 'MiniMax-H3-Lite'`、`width/height≈9:16`；每条 clip 有音轨且非静音。
  - 然后批准/等待 compose 完成（若 gate 需人工），对成片按第 6 节打分与测量。

**已知代价**：原生轨内容按 159 代理推断远少于脚本（S4 仅 2.8s 有声）；所以组 2 很可能在「台词覆盖」上失败。这正是它要回答的问题：先别花钱去 G4，用最便宜的新 run 验证。

### 4.4 组 3（画面质量档统一 H3-Max + 允许运镜 + 真 9:16 首帧）细节

**改动清单**

1. 复制模板 `match-day-brief.yaml` → `match-day-brief-ab-g3`；第 54/87/234–255 行与组 2 相同固定（单镜 TTS ≤14s、9:16 首帧、compose 按音频胜出分支）。
2. `_params.video`：`provider: minimax_video`、`model: MiniMax-H3-Max`、`resolution: 720p`；全镜统一，不得中途改。
3. `workspace/prompts/match-shots.md:49`：把固定机位句改为允许单一平滑运镜（提示词页有 UI）：
   - 原文：`1. 机位：「固定机位中景，不推拉、不摇移、不换景」。`
   - 改为：`1. 机位与运动：每镜写 1 个平滑克制的运镜或景别设计（如「中景缓推至近景」「固定机位中景」「极轻的横向跟移」），同一镜内只做一个方向、速度平稳、不换景不跳切；相邻镜头运镜方向错开，避免全片同一机位。`
   - 其余四要素（口型/手势/情绪/保持）与 image_prompt 锚定段一字不动 → 只隔离「机位运动」一个变量。
4. 音频配方分支（必须在建 run 前写死到实验记录表）：
   - 若组 2 通过（原生轨可用）：沿用组 2 的 compose 配置（`montage:true` + `keep_clip_audio:true`，解绑 voices/subtitle/overlays）。
   - 若组 2 否决、组 1 胜出：compose 不加 `montage/keep_clip_audio`，绑定 `voices` 为新 TTS 胜出配方（模板副本 `voice.params` 声线/atempo 按胜出臂；`match-lines.md` 用胜出规则/台词）；仍解绑 subtitle/overlays（本轮不比字幕）。
5. 9:16 首帧 + 9:16 成片同组 2；`compose.params.resolution` 保持 `1080x1920`（成片 9:16），素材 9:16 时 `scale/crop` 不再切成 2:3 放大再裁（159 2:3 会被裁掉约 16% 宽度，`args.ts:165-167`）。

**判据**：画面四维（口型、镜头运动、跨镜一致、锐度/码率）对比组 2/基线；要求镜头运动 0→≥1、锐度 ≥1（H3-Max 码率 5.3–5.6 Mbps 实测达 2 分档）、跨镜一致 ≥1；口型仍 ≤1 才允许申请组 4。

### 4.5 组 4（音画同出原生对白，先零费桩，再谈花钱）细节

**为什么必须先桩**：route 链没有原生对白入口（`ai-video.ts:147,457` 仅 `approved.audioOptions(...)`；`creation-chat/route-execution.ts:3` easy 批准链退场）；当前 `api_configs#49.model="happywan"` 不在背书表且不命中任何百炼档案；`wan3.0-video` 价格在配置里 1.2 元/s、文档 0.6/0.9 元/s 冲突。直接花钱可能连请求都发不出/发错型号。

**零费桩（详见 8.5 的执行命令与判据）**

1. 纯函数：`resolveNativeDialogueCaps('aliyun_bailian_video','wan3.0-video')` / `'wan3.0-video-prime'` 应返回 `{generateAudio:true,promptExtend:false}`；`dialogueAudioOptions(...)` 返回 `{generateAudio:true,promptExtend:false}`（kit 源码只读，零网络）。
2. 真端点零计费探针：`POST /api/v1/api-configs/49/test` 或设置页 AI 配置「测试连接」——`AliyunBailianVideoAdapter.probe` → `probeVideoEndpoint`：发空 `{}` 到 `/api/v1/services/aigc/video-generation/video-synthesis`，预期 400 `BadRequest/InvalidParameter`（缺失 model），证明端点可达+鉴权有效，不创建生成任务；401/403 立即失败；2xx 视作异常停手并查账单。
3. 本地请求体干跑：用全局 fetch 桩调用 `AliyunBailianVideoAdapter.generate`（model=`wan3.0-video`，first frame data URI，prompt 含逐字台词，`extra:{generateAudio:true,promptExtend:false}`，resolution=720P，duration=8，aspectRatio=9:16），断言发出 JSON：`model`、`input.media[0].type==='first_frame'`、`parameters.audio===true`、`parameters.prompt_extend===false`、`parameters.ratio==='9:16'`、`parameters.duration===8`；不发出任何真实网络请求。
4. 配置/入口检查：`#49` 型号非 `wan3.0-video*` 时在 AI 配置里改成精确背书型号（授权人操作）；价格字段先别乱改，按核实后的官方价更新；route 链入口缺失 → 没有批准恢复入口就不能在模板链上跑（需要代码改动，本方案不执行）。
5. 全过后才谈钱：G4a 单镜探针（可选，预算 ≤¥12）；全链 G4b 需入口恢复 + 单独预算授权。

**若最终跑 G4 的固定值**：全镜同一 wan 型号；镜长 8–12s；逐镜台词字数 ≤(镜长−0.5)×4（`dialogue.ts:6-14`）；9:16；无 TTS 叠轨；不混 Max/Lite；不烧字幕/贴片；prompt 用 `compileDialogueShot` 的逐字台词+角色声线描述格式（`dialogue.ts:24-46`）。

---

## 5. 组 0 零成本操作规程：现状复现 + 人工盲听 AB

> 本节是「用户最先该做的事」的完整操作规程。全程 ¥0、不调任何 ASR/LLM/TTS/图/视频 API；只读 `workspace/projects/86/video/*.mp4` 与 `audio/*.mp3`，所有输出写到仓库外 `C:/Users/ooail/qoder-out/ab-plan/g0/`；不写 159 的 DB 与文件。

### 5.1 六镜文件对（全部存在性已本轮只读核对）

路径前缀：`workspace/projects/86/`。A = 视频自带原生轨；B = 同镜对应台词句（来自 159 的 44 条 TTS mp3，S1–S6 共 32 条）按顺序拼接（即现状流水线会铺在画面上的那条轨；S3–S6 因 TTS 比 clip 长，B 会循环画面补齐——与 `loop-fill.ts` 同形态）。

| 镜 | 视频文件（A 原生轨） | 原生模型 / 视频码率 | 原生轨读数（前轮代理/实测） | TTS 句数/字数/时长（本轮复算+前轮实测） | 同镜 TTS 文件（顺序） |
|---|---|---|---|---|---|
| S1 | `video/1797484141352-gen-mp4.mp4` | H3-Max / 5.598 Mbps | 有声 2.70s（28.8%），最长内部静音 1.25s，mean −27.5dB | 3 句 / 48 字 / 8.832s（clip 9.417s） | `audio/1797240421911-voice-01-S1-L1.mp3`、`audio/1797240422879-voice-02-S1-L2.mp3`、`audio/1797240424357-voice-03-S1-L3.mp3` |
| S2 | `video/1797484141452-gen-mp4.mp4` | H3-Max / 5.326 Mbps | 有声 1.68s（32.7%），最长内部静音 0.36s，mean −21.6dB | 1 句 / 19 字 / 4.632s（clip 5.167s） | `audio/1797240425913-voice-04-S2-L1.mp3` |
| S3 | `video/1797563079552-gen-mp4.mp4` | H3-Lite / 0.366 Mbps | 有声 11.55s（76.6%），最长内部静音 0.43s，mean −12.8dB | 6 句 / 82 字 / 17.376s（clip 15.084s → B 需循环补齐 2.292s） | `audio/1797240427285-voice-05-S3-L1.mp3`<br>`audio/1797240428342-voice-06-S3-L2.mp3`<br>`audio/1797240429576-voice-07-S3-L3.mp3`<br>`audio/1797240431080-voice-08-S3-L4.mp3`<br>`audio/1797240432216-voice-09-S3-L5.mp3`<br>`audio/1797240433413-voice-10-S3-L6.mp3` |
| S4 | `video/1797563074317-gen-mp4.mp4` | H3-Lite / 0.326 Mbps | 有声 2.80s（18.6%），最长内部静音 4.86s，mean −19.2dB | 7 句 / 79 字 / 17.952s（clip 15.084s → B 需循环补齐 2.868s） | `audio/1797240434137-voice-11-S4-L1.mp3`<br>`audio/1797240434883-voice-12-S4-L2.mp3`<br>`audio/1797240435785-voice-13-S4-L3.mp3`<br>`audio/1797240437367-voice-14-S4-L4.mp3`<br>`audio/1797240438608-voice-15-S4-L5.mp3`<br>`audio/1797240439531-voice-16-S4-L6.mp3`<br>`audio/1797240440332-voice-17-S4-L7.mp3` |
| S5 | `video/1797567916527-gen-mp4.mp4` | H3-Lite / 0.432 Mbps | 有声 2.97s（19.7%），最长内部静音 2.46s，mean −18.0dB | 7 句 / 81 字 / 18.528s（clip 15.084s → B 需循环补齐 3.444s） | `audio/1797240441700-voice-18-S5-L1.mp3`<br>`audio/1797240442987-voice-19-S5-L2.mp3`<br>`audio/1797240443840-voice-20-S5-L3.mp3`<br>`audio/1797240445027-voice-21-S5-L4.mp3`<br>`audio/1797240445899-voice-22-S5-L5.mp3`<br>`audio/1797240446825-voice-23-S5-L6.mp3`<br>`audio/1797240448007-voice-24-S5-L7.mp3` |
| S6 | `video/1797567916615-gen-mp4.mp4` | H3-Lite / 0.315 Mbps | 有声 7.37s（48.9%），最长内部静音 1.27s，mean −19.6dB | 8 句 / 80 字 / 16.776s（clip 15.084s → B 需循环补齐 1.692s） | `audio/1797240448970-voice-25-S6-L1.mp3`<br>`audio/1797240449833-voice-26-S6-L2.mp3`<br>`audio/1797240450585-voice-27-S6-L3.mp3`<br>`audio/1797240451418-voice-28-S6-L4.mp3`<br>`audio/1797240452180-voice-29-S6-L5.mp3`<br>`audio/1797240453308-voice-30-S6-L6.mp3`<br>`audio/1797240454351-voice-31-S6-L7.mp3`<br>`audio/1797240455063-voice-32-S6-L8.mp3` |

> 说明：S7–S9 没有视频（402 失败），其 12 条 mp3（`voice-33`…`voice-44`）不在本轮 AB 范围。
>
> 口径提示：原生轨的「有声秒/最长静音/F0」来自 10ms RMS 分析代理（`jointav-options/audio-proxy-analysis.json`），与 ffmpeg `silencedetect(-35dB,d=0.3)` 的读数并不等价（短于 0.3s 的间隙不计入后者）；mean dB 来自 `volumedetect` 实测 6/6。两者都只作辅助，主判据是人工盲听。

### 5.2 生成盲听包（可直接拷，Git Bash，仓库根执行）

```bash
set -euo pipefail
FF="apps/server/node_modules/ffmpeg-static/ffmpeg.exe"
FP="node_modules/.pnpm/ffprobe-static@3.1.0/node_modules/ffprobe-static/bin/win32/x64/ffprobe.exe"
P86="workspace/projects/86"
OUT="C:/Users/ooail/qoder-out/ab-plan/g0"
W="$OUT/work"; P="$OUT/pairs"
mkdir -p "$W" "$P"
: > "$OUT/key.tsv"
dur() { "$FP" -v error -show_entries format=duration -of csv=p=0 "$1"; }

mkpair() {
  local shot="$1" vid="$2"; shift 2
  local auds=("$@") n=$# margs=() f="" i
  for a in "${auds[@]}"; do margs+=(-i "$a"); done
  for i in $(seq 0 $((n-1))); do f+="[$i:a]"; done
  f+="concat=n=${n}:v=0:a=1[a]"
  # 同镜 TTS 轨（按台词顺序拼）
  "$FF" -y -hide_banner -loglevel error "${margs[@]}" -filter_complex "$f" -map "[a]" -c:a pcm_s16le "$W/${shot}_tts.wav"
  # 同镜原生轨
  "$FF" -y -hide_banner -loglevel error -i "$vid" -vn -map 0:a:0 -c:a pcm_s16le "$W/${shot}_native.wav"
  local vd td D
  vd=$(dur "$vid"); td=$(dur "$W/${shot}_tts.wav")
  D=$(awk -v a="$vd" -v b="$td" 'BEGIN{printf "%.3f", (a>b?a:b)}')
  # B = 现状复现：原视频画面 + TTS 轨；TTS 比 clip 长→循环画面补齐（同 159 S3–S6 的 loop-fill），短→补静音
  "$FF" -y -hide_banner -loglevel error -stream_loop -1 -i "$vid" -i "$W/${shot}_tts.wav" \
    -filter_complex "[1:a]apad=whole_dur=${D}[a]" -map 0:v:0 -map "[a]" -t "$D" \
    -c:v libx264 -preset veryfast -crf 18 -pix_fmt yuv420p -c:a aac -b:a 192k "$W/${shot}_B.mp4"
  cp "$vid" "$W/${shot}_A.mp4"
  # 每镜独立随机顺序，身份只写 key.tsv（评审者不得打开 work/ 与 key.tsv）
  local r=$((RANDOM % 2))
  if [ "$r" -eq 0 ]; then
    cp "$W/${shot}_A.mp4" "$P/${shot}_X.mp4"; cp "$W/${shot}_B.mp4" "$P/${shot}_Y.mp4"
    cp "$W/${shot}_native.wav" "$P/${shot}_X.wav"; cp "$W/${shot}_tts.wav" "$P/${shot}_Y.wav"
    printf '%s\tX=A(native)\tY=B(TTS)\n' "$shot" >> "$OUT/key.tsv"
  else
    cp "$W/${shot}_B.mp4" "$P/${shot}_X.mp4"; cp "$W/${shot}_A.mp4" "$P/${shot}_Y.mp4"
    cp "$W/${shot}_tts.wav" "$P/${shot}_X.wav"; cp "$W/${shot}_native.wav" "$P/${shot}_Y.wav"
    printf '%s\tX=B(TTS)\tY=A(native)\n' "$shot" >> "$OUT/key.tsv"
  fi
  printf '%s done: clip=%ss tts=%ss dur=%ss\n' "$shot" "$vd" "$td" "$D"
}

mkpair S1 "$P86/video/1797484141352-gen-mp4.mp4" \
  "$P86/audio/1797240421911-voice-01-S1-L1.mp3" "$P86/audio/1797240422879-voice-02-S1-L2.mp3" "$P86/audio/1797240424357-voice-03-S1-L3.mp3"
mkpair S2 "$P86/video/1797484141452-gen-mp4.mp4" \
  "$P86/audio/1797240425913-voice-04-S2-L1.mp3"
mkpair S3 "$P86/video/1797563079552-gen-mp4.mp4" \
  "$P86/audio/1797240427285-voice-05-S3-L1.mp3" "$P86/audio/1797240428342-voice-06-S3-L2.mp3" \
  "$P86/audio/1797240429576-voice-07-S3-L3.mp3" "$P86/audio/1797240431080-voice-08-S3-L4.mp3" \
  "$P86/audio/1797240432216-voice-09-S3-L5.mp3" "$P86/audio/1797240433413-voice-10-S3-L6.mp3"
mkpair S4 "$P86/video/1797563074317-gen-mp4.mp4" \
  "$P86/audio/1797240434137-voice-11-S4-L1.mp3" "$P86/audio/1797240434883-voice-12-S4-L2.mp3" \
  "$P86/audio/1797240435785-voice-13-S4-L3.mp3" "$P86/audio/1797240437367-voice-14-S4-L4.mp3" \
  "$P86/audio/1797240438608-voice-15-S4-L5.mp3" "$P86/audio/1797240439531-voice-16-S4-L6.mp3" \
  "$P86/audio/1797240440332-voice-17-S4-L7.mp3"
mkpair S5 "$P86/video/1797567916527-gen-mp4.mp4" \
  "$P86/audio/1797240441700-voice-18-S5-L1.mp3" "$P86/audio/1797240442987-voice-19-S5-L2.mp3" \
  "$P86/audio/1797240443840-voice-20-S5-L3.mp3" "$P86/audio/1797240445027-voice-21-S5-L4.mp3" \
  "$P86/audio/1797240445899-voice-22-S5-L5.mp3" "$P86/audio/1797240446825-voice-23-S5-L6.mp3" \
  "$P86/audio/1797240448007-voice-24-S5-L7.mp3"
mkpair S6 "$P86/video/1797567916615-gen-mp4.mp4" \
  "$P86/audio/1797240448970-voice-25-S6-L1.mp3" "$P86/audio/1797240449833-voice-26-S6-L2.mp3" \
  "$P86/audio/1797240450585-voice-27-S6-L3.mp3" "$P86/audio/1797240451418-voice-28-S6-L4.mp3" \
  "$P86/audio/1797240452180-voice-29-S6-L5.mp3" "$P86/audio/1797240453308-voice-30-S6-L6.mp3" \
  "$P86/audio/1797240454351-voice-31-S6-L7.mp3" "$P86/audio/1797240455063-voice-32-S6-L8.mp3"
ls -lh "$P"
```

（可选）生成 S1–S6 的「现状复现拼接成片」（仅作基线锚；缺字幕/贴片/封面/S7–S9）：

```bash
{ for s in S1 S2 S3 S4 S5 S6; do echo "file 'C:/Users/ooail/qoder-out/ab-plan/g0/work/${s}_B.mp4'"; done; } > "C:/Users/ooail/qoder-out/ab-plan/g0/concat-B.txt"
"$FF" -y -f concat -safe 0 -i "C:/Users/ooail/qoder-out/ab-plan/g0/concat-B.txt" -c copy "C:/Users/ooail/qoder-out/ab-plan/g0/baseline-S1-S6-tts.mp4"
```

（可选）响度公平对照：用 `-af loudnorm=I=-18:TP=-1.5` 对每对 `.wav` 再做一套 `P_norm/`，防止「原生轨更轻/更响」影响评分；若原样版与归一版结论相反，以归一版判自然度、把原版响度差作为成片问题记录。

### 5.3 盲法与播放顺序

1. **生成者与评审者分离**：生成者保留 `key.tsv` 与 `work/`，评审者只拿到 `pairs/` 下的 `S?_X.mp4 / S?_Y.mp4`（以及可选 `S?_X.wav / S?_Y.wav`）。
2. **顺序**：先只看 WAV 听 6 对（纯声音：Q1–Q4），再看 MP4 看 6 对（口型/整体：Q5–Q8）。每对可重复播放；同一对先 X 后 Y 与先 Y 后 X 各一次（避免次序偏差）。
3. **音量**：系统播放音量全程一致，不做软件音量补偿（原样版用于判断成片响度；可选 loudnorm 版仅辅助）。
4. **时长差异**：S3–S6 的 B（TTS）比 A 长（17–18.5s vs 15.1s），这是现状事实；不要因此扣 A 的分，但记入 Q7 备注。
5. **全部 6 对评完后**才可打开 `key.tsv` 解码并汇总。

### 5.4 提问词与判定项（逐字照读给评审者）

```
【盲听 AB 记录单（评审者用）】
日期：______  评审者编号：______  设备：耳机 / 音箱
第一轮只听 WAV（S1–S6 各一对 X/Y），第二轮只看 MP4（S1–S6 各一对 X/Y）。
不要查看 key.tsv、work/ 目录或文件属性/创建时间。

【每对都要回答】
1. 哪条更像真人说话？（X / Y / 差不多）
2. 哪条更像「赛事预测女主持」的人设声线？（X / Y / 差不多）
3. 自然度打分（0–2）：X = __；Y = __
   0 = 明显机器朗读，一听就是合成；1 = 有起伏但生硬/局部怪；2 = 像真人讲述
4. 「朗读腔 / AI 味」打分（0–2）：X = __；Y = __
   0 = 很重；1 = 有一点；2 = 几乎没有
5. 仅看 MP4 对：哪条口型更对得上声音？（X / Y / 差不多）
   口型同步分（0–2）：X = __；Y = __
   0 = 明显错位/嘴动和声音无关；1 = 起止大致对上但音节不对；2 = 基本同步
6. 你听到的是什么语言？能听清哪些词/句子？（原样记下；听不清就写「听不清」）
7. 有没有漏念/念错/杂音/异常长静音/循环跳帧？（无 / 有：写出时间点与现象）
8. 哪条更像你会看完的成品？（X / Y / 差不多）
9. 备注（是否怀疑某条是 AI/TTS、口型/声音哪条更贴、整体感受）：
```

### 5.5 记录表模板（可直接建 CSV / Markdown）

| 评审者 | 镜 | X 真实身份（录完再填） | Y 真实身份（录完再填） | Q1 | Q2 | Q3 X | Q3 Y | Q4 X | Q4 Y | Q5（MP4 轮） | 口型 X | 口型 Y | Q6 听清内容 | Q7 问题时间点 | Q8 | 备注 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| P1 | S1 |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| P1 | S2 |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| … | … |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |

汇总表（解码后填）：每镜统计「原生胜出」的题号集合；再按 2.2 闸 0 判据计算：
- `nativeQ8Wins` = 6 镜中 Q8 选原生轨的镜数（阈值 ≥4 解锁 T2）
- `nativeLipAvg` / `ttsLipAvg` = 6 镜口型均分（阈值：原生 ≥1.2 且 −TTS ≥0.5）
- `intelligibleCount` = 6 镜中 Q6 能辨认中文人声且主题对得上的镜数（阈值 ≥4）
- `vetoCount` = 6 镜中判「不像人声/听不懂/口型完全不对」的镜数（阈值 ≥3 一票否决 T2）
- `ttsNaturalAvg` / `ttsPersonaAvg`（阈值 ≤1.0 解锁 T1）

**输出落点**：`C:/Users/ooail/qoder-out/ab-plan/g0/`（`pairs/`、`work/`、`key.tsv`、`scores/score-sheet.md`、`summary.md`）。

---

## 6. 「AI 味」打分表与客观代理读数

### 6.1 六维 0–2 锚定表

总分 0–12；每维取整数 0/1/2；评审者只看成品、不知道配方。硬闸项不合格该成品直接判不合格。

| 维度 | 0 分锚定 | 1 分锚定 | 2 分锚定 | 可测代理读数与命令 | 建议阈值 / 硬闸 |
|---|---|---|---|---|---|
| D1 口型-语音同步 | 明显脱节：嘴部开合与声音起止/音节不对应（如 TTS 叠轨下视频嘴型自发挥、或长时间无声嘴还在动） | 部分对齐：起止大致对上，音节细部错拍或偶有穿帮 | 基本同步：每句起止差 ≤0.2s，音节开合与声音能量峰一致 | 人工看片为主；可选本地代理：裁嘴部区域（如 `crop=iw/3:ih/5:iw/3:ih*2/5`）逐帧帧差 `tblend=all_mode=difference,signalstats` 的 YAVG 曲线 vs 音频 10ms RMS 包络做互相关，报最佳 lag(ms) | 人工均分；硬闸：若本组声称解决口型而均分 ≤1.0 → 该档不通过；代理仅供解释（|lag|≤200ms→偏 2，200–500ms→偏 1，>500/无相关→偏 0） |
| D2 语速停顿自然度 | 朗读腔明显：句间停顿机械齐一或异常长静音（159 TTS 句首静音 78–128ms 几乎恒定、句尾 139–368ms、统一 atempo 1.08；原生 S4 连续静音 4.86s） | 有起伏但局部生硬（个别句断句突兀、气口不自然） | 像真人讲述：停顿随语义/标点变化、有呼吸感、轻重缓急自然 | `silencedetect=noise=-35dB:d=0.05`（分镜）/`d=0.3`；统计句首/句尾/句内停顿中位、极差、变异系数；有声占比（10ms RMS -35dBFS）；`volumedetect` mean/max；`astats` Crest | 代理指纹：句首静音极差 <50ms 或全片停顿只有一档 → 判偏机械（≤1）；出现 >1.5s 非意图静音（镜间留白除外）或大段漏念 → 硬闸不通过 |
| D3 镜头运动幅度 | 静图微动：帧差均值 <1.2/255，或 freezedetect 命中 ≥1 次，scene_score ≤0.02 | 有可见运动但没有镜头语言，或幅度偏小/轻微抖动（1.2–3.0，无长冻结） | 有设计过的运镜/景别变化且平滑自然：帧差均值 ≥3.0，无 ≥0.5s 冻结，无明显抖动 | `tblend=all_mode=difference,signalstats,metadata=print` 取每帧 `lavfi.signalstats.YAVG` 的均值/p95/近零帧(<0.5)占比；`freezedetect=n=0.003:d=0.5`；`select='gte(scene,0)',metadata=print` 的 scene_score | 159 基线：均值 0.596–1.195、p95 ≤2.69、S4 冻结 3.125s → 全为 0 分事实；2 分需人工确认运镜意图且无抖动 |
| D4 跨镜一致性 | 一眼换人/换装/换景（脸型发型服装/背景陈设明显漂移） | 大体一致但细节漂移，需细看才发现 | 同一人同一景，肉眼无漂移 | 人工逐镜并排对照；可选：各镜首帧全帧 SSIM vs S1 首帧（参考，不设硬数）；声线一致辅助：同角色跨镜 F0 中位极差（前轮代理：159 原生 208–267Hz 极差 59Hz；TTS 238–266Hz 极差 28Hz） | 0 分直接否决该配方；F0 极差 ≤40Hz 视为声线稳定、≥60Hz 提示漂移（仅辅助） |
| D5 画面锐度/码率观感 | 明显糊/涂抹/压缩块（视频码率 <1 Mbps，或 768 档下人脸纹理糊） | 可接受但细节一般（1–3 Mbps） | 清晰自然（≥3 Mbps 或肉眼无压缩感，发丝/衣料纹理可见） | `ffprobe -show_streams` 读取 `bit_rate/width/height/r_frame_rate`；`ffmpeg ... -vf "select=..."` 看关键帧 | 硬闸：width/height 必须 0.5625±0.005（9:16），2:3 直接不合格；码率分档按上式（159：Lite 0.315–0.432→0；Max 5.326–5.598→2） |
| D6 声线贴人设度 | 不像口播主播（性别/年龄/气质出戏） | 中性可接受但不够「赛事预测女主持」质感 | 贴人设：成熟、有说服力、清晰，与节目调性一致 | 人工盲听；辅助 F0 中位（女性语音参考 200–270Hz；159 TTS 216–296Hz、原生 208–267Hz）、谱平坦度/语音频段占比只作一致性辅证 | 均分 ≤1.0 时该音频配方不达标；硬闸：台词可懂、无念错/漏念（无付费 ASR，只能人工核对脚本） |

### 6.2 测量命令（全部本地零付费；路径按需替换）

```bash
FF="apps/server/node_modules/ffmpeg-static/ffmpeg.exe"
FP="node_modules/.pnpm/ffprobe-static@3.1.0/node_modules/ffprobe-static/bin/win32/x64/ffprobe.exe"
F="<待测 mp4 或 wav/mp3>"

# 规格 + 码率 + 宽高（硬闸：9:16）
"$FP" -v error -show_streams -show_format -of json "$F"

# 音量 / 峰值 / crest
"$FF" -hide_banner -nostats -i "$F" -map 0:a:0 -af volumedetect -f null -
"$FF" -hide_banner -nostats -i "$F" -map 0:a:0 -af astats=metadata=0:reset=0 -f null -

# 静音/停顿分布（成片/原生轨用 d=0.3；逐句 TTS 用 d=0.05）
"$FF" -hide_banner -nostats -i "$F" -map 0:a:0 -af silencedetect=noise=-35dB:d=0.3 -f null -

# 冻结
"$FF" -hide_banner -nostats -i "$F" -map 0:v:0 -vf freezedetect=n=0.003:d=0.5 -f null -

# 帧差运动代理（解析每帧 lavfi.signalstats.YAVG，0–255）
"$FF" -hide_banner -nostats -i "$F" -map 0:v:0 -vf "tblend=all_mode=difference,signalstats,metadata=print" -an -f null -

# 场景分（解析每帧 lavfi.scene_score）
"$FF" -hide_banner -nostats -i "$F" -map 0:v:0 -vf "select='gte(scene,0)',metadata=print" -an -f null -
```

### 6.3 判定阈值与停止条件

- **单组通过线**：目标维度均分 ≥1.5（0–2）；AI 味总分 ≥8/12；硬闸（画幅 9:16、台词可懂/无大面积漏念、无异常长静音）全部通过。
- **单组淘汰线**：总分 ≤5/12，或任一硬闸不过，或「应解决的核心维度仍为 0」（例：组 2 口型 ≤1.0；组 3 镜头运动仍 0）→ 停止该方向加码，写结论给 Leader。
- **多评审者**：1 名主评审 + 1 名复核即可起步；两人均分差 ≥1 的维度以第三人复判或回退看原始证据。**不要求付费 ASR**；台词是否念全靠人工听写核对。
- **停止条件**：见 2.3（预算、质量、技术、数据止损）。达到任一即停并把剩余步骤标「未验证」，不得用「应该会更好」推进。

---

## 7. 预算上限表

### 7.1 在册单价与口径

| 项 | 在册单价 | 来源与口径 | 状态 |
|---|---|---|---|
| `aliyun_bailian_tts / qwen-audio-3.1-tts-flash` | 0.1 元/千字（0.0001 元/字） | `api_configs#32.pricing={"char":0.1}`；159 usage 实测 526 字=¥0.0526 | 实测+配置一致 |
| `minimax_video / MiniMax-H3-Lite` | 0.26 元/秒 | `api_configs#36.pricing`；159 实测 60s=¥15.6 | 实测 |
| `minimax_video / MiniMax-H3-Max` | 0.5002 元/秒 | 159 usage 实测 14s=¥7.0028；全库 10 条 54s=¥27.0108 | 实测（配置未分型号） |
| 图像 `openai_image / Tongyi-MAI/Z-Image-Turbo` | ≈0.10 元/张 | 159 实测 9 张=¥0.90 均摊 | 实测均摊（大小不同可能不同价，未验证） |
| 文本链（research+brief+overlays+cast_lines+shots，deepseek-flash） | 159 实测合计 ≈¥0.4596（其中 brief 0.2674 最大） | `usage_records` 69 行全量 | 实测（新 run 同链估算） |
| `aliyun_bailian_video / wan3.0-video` | 0.6 元/秒（北京标准价）；文档旧记录另有 0.9 元/秒 recipe 口径 | `docs/acceptance.md:355` | 在册记录，本轮未实测账单 |
| `aliyun_bailian_video / wan3.0-video-prime` | 0.9 元/秒（720P 输入/输出单价均 0.9） | `docs/acceptance.md:366` | 在册记录（2026-09-25 有成功生成记录） |
| `api_configs#49`（aliyun_bailian_video 当前配置） | `{"second":1.2}` | 配置值；与 0.6/0.9 文档冲突 | **未验证**；作为保守上限用 |

### 7.2 分组预算（含计算式；单位：元）

| 组/项 | 计算式（口径） | 预计范围 | 上限帽 |
|---|---|---|---|
| 组 0 | 本地 ffmpeg，仅复制/解码/编码；不调付费 ASR/LLM | **¥0** | ¥0 |
| 组 1（最多 3 新 run 臂） | 每臂：LLM 文本链（research 0.0569+brief 0.2674+overlays 0.0089+cast_lines 0.0624 ≈ 0.3956）+ TTS 44 句 0.0526 ≈ **¥0.448**；停在 subtitle 闸门，无图/视频；3 臂 ≈ ¥1.35 | **¥0.45–1.35** | **¥1.5** |
| 组 2（新 run，9–12 镜 H3-Lite） | 视频秒数按 159 44 句/526 字 TTS 实测 110.88s 及每镜取整估 100–115s ×0.26 = **¥26–30**；+ 图 9–12 张 ×0.10 = 0.9–1.2；+ LLM 0.46–0.55；+ TTS 0.05；+ 9:16 首帧探针/重试 0.10–0.30 ≈ **¥27.5–32.1** | **≈¥27.5–32** | **¥35** |
| 组 3（新 run，9–12 镜 H3-Max） | 视频 100–115s ×0.5002 = **¥50–57.5**；+ 图/LLM/TTS/探针 ≈1.5 ≈ **¥51.5–59** | **≈¥52–59** | **¥65** |
| 组 4 零费桩 | 本地 fetch 桩 + 空请求探针（`{}` 缺 model 不创建任务）+ 纯函数检查：0 元 | **¥0** | ¥0 |
| 组 4a 单镜付费探针（可选） | 1 镜 8–10s ×0.6（wan3.0-video）= 4.8–6.0；×0.9（prime）= 7.2–9.0；按配置保守 1.2 = 9.6–12.0 | **¥4.8–12** | **¥12** |
| 组 4b 全链（9–12 镜） | 90–115s ×0.6 = 54–69；或 ×0.9 = 81–103.5；或按配置 1.2 = 108–138；+ 图 0.9–1.2 + 其他 ≈1 左右 | **¥55–138**（取决于型号与真实单价） | 需单独授权，不并入默认总帽 |
| **默认路线合计（G0–G3）** | 0 + 1.5 + 35 + 65 | **≤ ¥102** | 默认总帽 **¥102** |
| **含 G4a 探针** | + ¥12 | **≤ ¥114** | 总帽 **¥114** |

> 计费口径提醒：wan 的 i2v 计费按「输出视频秒数」推定；`docs/acceptance.md:355` 的「输入+输出秒」是参考视频编辑场景的实测口径（7+7=14s×0.6=¥8.40），不要直接套到 i2v；真实账单未核验，跑前向官方确认。

### 7.3 单价未验证 / 不得入预算合计（只能标「先查价再跑」）

| 项 | 为什么不能入合计 | 处置 |
|---|---|---|
| `volcengine_video / doubao-seedance-2-0-260128 / 2-0-fast-260128 / 2-0-mini-260615`（原生对白背书表内） | 仓内无任何价格登记（配置/kit/usage 均无）；方舟控制台未开通（2-5-flash 已实证 404 ModelNotOpen） | **先查价再跑**：控制台开通 + 确认单价 + 改精确型号后，另填预算表，不参与本表合计 |
| `volcengine_video / doubao-seedance-2-5-flash-261115` | `#23.pricing` 0.9 元/s 只是配置值，usage 0 条未验证，且当前 ModelNotOpen | **先查价/开通再跑**；不在合计内 |
| `kling_video / kling-3.0-omni` | `#38.pricing` 0.8 元/s 配置值，无 usage、不在背书表 | **先查价再跑**；不在合计内 |
| TTS 情绪模型族（`volcengine_audio`、`minimax_audio`、`qwen3-tts-instruct`） | `#43/#44` pricing 为空；`#37` pricing 0.2 元/字配置值无实测；qwen3 instruct 无价 | **先查价再跑**；且必须先换模型族，不属于组 1 |
| 9:16 图像尺寸是否被 SiliconFlow/Z-Image-Turbo 接受 | 仓内无登记；可能 400 → 白花 frames 步 ¥0.90–1.20（已计入组 2/3 上限） | 用 frames 闸门先验证；失败则停，不把 2:3 当替代 |

---

## 8. 执行清单（可直接拷）

### 8.1 目录与隔离约定

- **仓库外工作根**：`C:/Users/ooail/qoder-out/ab-plan/`（子目录 `g0/ g1/ g2/ g3/ g4-stub/ scores/`）。
- **仓库内不新增文件**（除本方案文档）：不改 `workspace/projects/86/`；不写 `data/studio.db`；不把临时脚本放 `apps/` 或仓库根（若必须放，放 `.superpowers/tmp-audit/` 且用完删除，按仓库约定）。
- 新建一个**实验项目**（例如 `AB实验-1218`，genre `talking_head`，template 指向实验模板副本），不要用项目 86；项目 86 的 159 只读。
- 需要修改模板/提示词时：先用 `cp` 备份原文件到 `C:/Users/ooail/qoder-out/ab-plan/backup/`，结束时恢复/删除实验副本（不 commit）。模板页与提示词页有原文编辑 UI（`views/templates/TemplateEditPanel.vue`、`PromptEditorPanel.vue`；`match-*.md` 不在 56 份内置清单，可改）。
- DB 只读核查（若需要）：只读副本三件套（`studio.db`+`-wal`+`-shm`）拷到仓库外，`@libsql/client` 参数绑定，不连 `data/studio.db`。

### 8.2 建实验项目 / 新 run 的通用姿势（以 G1-A 为例；API 基址按本机 `http://localhost:3001/api/v1`，头 `Content-Type: application/json`，建议带 `X-Caller-Id: ab-plan` 供归属识别）

```bash
BASE="http://localhost:3001/api/v1"
OUT="C:/Users/ooail/qoder-out/ab-plan"

# 1) 从模板启动新 run 示例（项目 id 用新建的实验项目，不是 86）
#   - with_subtitle_review=true：subtitle 步后挂人工闸，run 停在 waiting_input；
#     组1：在此查完即可 cancel；组2/3：在此核验逐镜 TTS ≤14s 后批准，再在 frames 闸门核验 9:16
#   - _params.audio.voice 显式给声线，过启动声线闸（voice 字段在 RunFormModal 高级也行）
#   - max_sec_per_segment：组1 用 14（与 159 同，保持同一台词切分）；组2/3 改 10
curl -s -X POST "$BASE/projects/<实验项目ID>/runs" \
  -H 'Content-Type: application/json' -H 'X-Caller-Id: ab-plan' \
  -d '{
    "template_key": "match-day-brief",
    "input": {
      "publish_date": "2026-12-18",
      "data_mode": "auto",
      "match": "意甲 亚特兰大 vs 热那亚",
      "target_seconds": 90,
      "cps": 5.1,
      "max_sec_per_segment": 14,
      "with_motion": true,
      "with_compliance": false,
      "with_subtitle_review": true,
      "_params": { "audio": { "voice": "longanhuan_v3.6" } }
    }
  }'
# 记下返回的 run.id → RUN_ID；模板快照在建 run 时冻结：改 atempo/模板后必须新建 run 才生效

# 2) brief 闸门：用 159 生产单原文定稿（保持同一逐字稿）
node -e "const fs=require('fs');process.stdout.write(JSON.stringify({step_key:'brief',decision:'approve',text_override:fs.readFileSync('workspace/projects/86/texts/1797240378823-生产单.md','utf8')}))" > "$OUT/gate-brief.json"
curl -s -X POST "$BASE/runs/$RUN_ID/gate" -H 'Content-Type: application/json' --data-binary @"$OUT/gate-brief.json"

# 3) （组2/3）在 brief 闸门等待时、批准 brief 之前，一次性设集级参数（热调面板同源；仅未执行步骤读到）
curl -s -X PATCH "$BASE/runs/$RUN_ID/params" -H 'Content-Type: application/json' \
  -d '{"params":{"image":{"size":"864x1536"},"video":{"provider":"minimax_video","model":"MiniMax-H3-Lite","resolution":"720p"},"audio":{"voice":"longanhuan_v3.1"}}}'

# 4) 到 subtitle/frames 等闸门后确认不点 skip；组1 取证完直接取消，避免继续花钱
curl -s -X POST "$BASE/runs/$RUN_ID/cancel" -H 'Content-Type: application/json'
```

> UI 替代路径：项目页「新建运行」选模板（RunFormModal 有高级覆盖 `_params`：出图尺寸/声线/时长等；注意表单**没有**视频 provider/model 字段 → 在 run 详情「参数热调」面板（有 UI，`RunParamsPanel`）或上面 PATCH 里设）；brief/subtitle 闸门弹窗可直接粘贴生产单文本。模板/提示词编辑分别在模板页 YAML 原文编辑与提示词页。

**组 1 三臂速查**

| 臂 | 模板 | `_params.audio.voice` | 模板改动 | 提示词改动 | brief 文本 | 预算 |
|---|---|---|---|---|---|---|
| G1-A | `match-day-brief` | `longanhuan_v3.6` | 无（atempo 1.08） | 无 | 159 生产单原文 | ≈¥0.45 |
| G1-B | `match-day-brief-ab-g1` | `longanhuan_v3.6` | 第 164 行 `voice.params.atempo: 1.0` | `match-lines.md:24` pause 规则 | 159 生产单原文 | ≈¥0.45 |
| G1-C（可选） | `match-day-brief-ab-g1` | `longanhuan_v3.6` | 同 G1-B | `match-lines.md:30` 保留 ？！ + `match-lines.md:24` | 159 生产单但 8–10 处句末改 ？！ | ≈¥0.45 |

**模板副本 G1 改法（新建 `workspace/templates/match-day-brief-ab-g1.yaml`，复制自 `match-day-brief.yaml`）**

```yaml
key: match-day-brief-ab-g1
# …其余同 match-day-brief.yaml…
  - key: voice
    action: tts
    title: 逐句配音
    after: [cast_lines]
    inputs:
      lines: steps.cast_lines.asset
    params: { atempo: 1.0, retry: 1 }   # 原第 164 行为 atempo: 1.08
```

**`match-lines.md` 改动（提示词页或备份后改原文；测完恢复）**

- 停顿规则（第 24 行）：原 `只加在每段最后一句上，值写 150…段内其他句子和全片最后一句都不写`
  → 改为 `按语义停顿加在句末：段内句末写 120，段末句写 300，问号/感叹号句末写 200；全片最后一句不写。`（`tts.ts:557` 逐句读数值；`voice-effects.ts:32` 钳 0–2000ms；`match-lines.md:30` 的标点清理规则本条臂不动）
- 标点规则（仅 G1-C，第 30 行）：原 `标点只留逗号与句号（问号感叹号会被念出语气词，删掉），不保留引号、括号、破折号、省略号。`
  → 改为 `标点保留逐字稿中的逗号、句号、问号与感叹号，不保留引号、括号、破折号、省略号；不增删原句文字。`

**模板副本 G2 改法（关键片段；同样复制为新 key）**

```yaml
key: match-day-brief-ab-g2
# …其余同 match-day-brief.yaml…
inputs:
  - key: max_sec_per_segment
    label: 单段台词秒数上限（须 ≤ 图生视频供应商单条时长上限，默认火山 Seedance 15 秒）
    kind: int
    required: false
    default: 10                              # 原 14（第 54 行）
# …
defaults:
  llm: { temperature: 0.7, max_tokens: 64000 }
  image: { size: "864x1536" }                # 原 "1024x1536"（第 87 行）；9:16 网关接受性未验证
  video: { duration: 14, resolution: "720p", aspect_ratio: "9:16" }
# …
  - key: compose
    action: ffmpeg_merge
    title: 合成成片与封面
    after_skipped: continue
    after: [subtitle, shots, frames, motion, stills, overlays]
    inputs:
      shots: steps.shots.asset
      images: steps.stills.assets
      motion_clips: steps.motion.assets
      # voices: steps.voice.assets          # 删除（第 243 行）：否则与原生轨 amix 叠轨
      # subtitle: steps.subtitle.assets     # 删除（第 244 行）：时间轴来自 TTS，会错位
      # overlays: steps.overlays.asset      # 删除（第 245 行）：贴片时间轴基于 TTS
      cover_at: input.cover_at
    params:
      fps: 25
      resolution: "1080x1920"
      duration_per_shot: 14
      fit_voice: true
      transition: none
      cover: true
      montage: true                         # 新增：触发混剪归一化
      keep_clip_audio: true                 # 新增：clipAudio = montageOn && keep_clip_audio（args.ts:127, index.ts:597）
    output:
      purpose: final_video
```

**模板副本 G3 改法**

- 同 G2 的 key / max_sec_per_segment=10 / image.size 9:16；`_params.video` 用 `MiniMax-H3-Max`。
- `workspace/prompts/match-shots.md:49` 替换（前文 4.4 已给原文与改文，逐字照改）；
- compose 的 `montage/keep_clip_audio` 与 `voices` 绑定按音频胜出分支二选一（4.4 第 4 条），不要两套都留。

### 8.3 组 2/3 开跑前检查清单（逐项打勾）

- [ ] 实验项目是新建的，不是 project 86；159 产物哈希未被触碰。
- [ ] MiniMax 余额覆盖本批预估（组 2 ≈¥30 / 组 3 ≈¥60）；不足或未知 → 不启动。
- [ ] 模板副本已保存通过校验（`POST /api/v1/templates/validate` 或 UI 保存）；`key` 与文件名一致。
- [ ] 模板副本 compose 输入已删 `voices/subtitle/overlays`，params 有 `montage: true` + `keep_clip_audio: true`（组 2；组 3 按音频分支）。
- [ ] `max_sec_per_segment=10`（或模板默认 10）且输入 `target_seconds=90`、`cps=5.1`。
- [ ] `_params.video` 在 motion 前一次性设好：`provider=minimax_video`，`model=MiniMax-H3-Lite`（组2）或 `MiniMax-H3-Max`（组3），`resolution=720p`。
- [ ] `_params.image.size` 或模板 `defaults.image.size` = 9:16 像素串（推荐 864x1536）。
- [ ] brief 闸门已用 159 生产单 `text_override` 批准（记录新 `台词.json` 与 159 的差异）。
- [ ] subtitle 闸门（`with_subtitle_review=true`）：逐镜 TTS 实测和 ≤14.0s 后才批准；超则停并改短，不进 shots/frames/motion。
- [ ] frames 步后（motion 闸门前）：全部首帧 `width/height≈0.5625`；不满足 → 不批 motion。
- [ ] motion 完后：shot_video 数 = 分镜数；所有 `params.model` 同值；分辨率 9:16；每条有非静音音轨。
- [ ] compose 完后：成片有非静音音轨、时长=Σ clip 资产时长、无 voices 叠加（组2/3 原生分支）；记录成片路径。
- [ ] 9–12 张图 + 成片的 `ffprobe/volumedetect/silencedetect/freezedetect/帧差` 读数写入 `scores/measurements.json`。

### 8.4 组 4 零费桩执行（¥0，先别付费）

```bash
# 1) 真端点零计费探针（kit 内置：空 {} 提交→预期 400 BadRequest，不创建任务）
#    UI：设置 → AI 配置 → 百炼（aliyun_bailian_video，id=49）→「测试连接」
#    API（等价）：
curl -s -X POST "http://localhost:3001/api/v1/api-configs/49/test" -H 'Content-Type: application/json'
# 期望：HTTP 200 且 note 含「端点与鉴权连通（空请求探针零计费，未创建生成任务）」
# 401/403/InvalidApiKey → 鉴权/地域失败，立即停；2xx 异常响应 → 停手并查控制台账单

# 2) 纯函数 + 本地请求体干跑（不联网；在 apps/server 下用 npx tsx 运行仓库外脚本，
#    写法参照 scripts/probe-tts-protocol.ts 的 globalThis.fetch 桩模式；把载荷打印到 $OUT/g4-stub/request.json）
```

干跑脚本要点（伪代码，脚本文件放 `C:/Users/ooail/qoder-out/ab-plan/g4-stub/`，不落仓库）：

```ts
// import { resolveNativeDialogueCaps, dialogueAudioOptions, AliyunBailianVideoAdapter }
// from '@agencys/ai-provider-kit'  （在 apps/server 目录、node_modules 可解析）
const caps = resolveNativeDialogueCaps('aliyun_bailian_video', 'wan3.0-video')
// 断言 caps 非空（generateAudio:true, promptExtend:false）
const audioOpts = dialogueAudioOptions('aliyun_bailian_video', 'wan3.0-video')
// 断言 audioOpts.generateAudio === true && audioOpts.promptExtend === false
let captured: any = null
globalThis.fetch = async (url: any, init: any) => {
  captured = { url: String(url), headers: init?.headers, body: JSON.parse(String(init?.body || '{}')) }
  return new Response(JSON.stringify({ output: { task_id: 'stub-task-not-real' } }), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  })
}
const adapter = new AliyunBailianVideoAdapter()
await adapter.generate({
  model: 'wan3.0-video', baseUrl: 'http://127.0.0.1:9', apiKey: 'sk-stub',
  prompt: '角色表与逐字台词（示例：S1-L1：这场我自我抵押，只讲一场冷门）生成原生同步人声与口型',
  firstFrameUrl: 'data:image/png;base64,AAAA',   // 干跑占位；真实首帧另取
  duration: 8, resolution: '720P', aspectRatio: '9:16',
  extra: { generateAudio: true, promptExtend: false },
})
// 断言 captured.url 命中 /services/aigc/video-generation/video-synthesis
// 断言 captured.body.model === 'wan3.0-video'
// 断言 captured.body.input.media[0].type === 'first_frame'
// 断言 captured.body.parameters.audio === true && captured.body.parameters.prompt_extend === false
// 断言 captured.body.parameters.ratio === '9:16' && captured.body.parameters.duration === 8
```

配置/入口核验（只读或授权后改）：

- [ ] `api_configs#49` 当前 `model=happywan` 不在背书表、也不命中百炼档案（跑 `resolveProfile('happywan','video')` 为 null）→ 需在 AI 配置 UI 改成 `wan3.0-video` 或 `wan3.0-video-prime`（授权人操作）。
- [ ] `#49` 价格配置 1.2 元/s 与文档 0.6/0.9 冲突 → 查官方/账单确认后再改；在此之前预算按 1.2 保守上限。
- [ ] route/pro 链原生对白入口不存在（`ai-video.ts:147,457`、`easy` 批准链退场）→ **未恢复入口前，组 4 在模板链上跑不了**；不为此花一分钱。
- [ ] 若未来授权 G4a 单镜探针：独立脚本直调 kit（1 镜 8–10s），先设硬上限 ¥12、只提交一次、不自动重试；产出放 `C:/Users/ooail/qoder-out/ab-plan/g4-stub/`。

### 8.5 产出落点

| 类别 | 路径 |
|---|---|
| 仓库内唯一新文件 | `docs/analysis/2026-12-18-ab-experiment-plan.md`（本文） |
| 组 0 盲听包/底稿/记录 | `C:/Users/ooail/qoder-out/ab-plan/g0/{pairs,work,scores,key.tsv,baseline-S1-S6-tts.mp4}` |
| 组 1/2/3 新 run 产出 | 产品自动落盘在 `workspace/projects/<实验项目ID>/{audio,images,video,texts,source}/`；每次 run 记录 `run_id/template_key/asset 列表/参数` 到 `C:/Users/ooail/qoder-out/ab-plan/g{1,2,3}/run-meta.md` |
| 分数与测量 | `C:/Users/ooail/qoder-out/ab-plan/scores/score-sheet.md`、`measurements.json`、`verdict.md` |
| 镜像 | 本文件与证据摘要镜像到 `C:/Users/ooail/qoder-out/ab-plan/` |

### 8.6 打分记录表模板（CSV 友好 Markdown，可直接拷）

| 组/臂 | 镜 | 评审者 | D1 口型 | D2 停顿 | D3 运动 | D4 一致 | D5 锐度 | D6 声线 | 总分/12 | Q8 更像成品 | 硬闸（9:16/可懂/无长静音） | 备注 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| G0-A/B（解码后填真实身份） | S1 | P1 |  |  |  |  |  |  |  |  |  |  |
| G2 | S1 | P1 |  |  |  |  |  |  |  |  |  |  |

（每组另存一份 `measurements.json`：字段 `shot, file, width, height, fps, duration, video_bitrate_bps, audio_channels, mean_volume_db, max_volume_db, crest_db, freeze_events, freeze_sec, frame_diff_mean_YAVG, frame_diff_p95, near_zero_frame_ratio, scene_score_max, silence_pauses_ms[]`。）

---

## 9. 未验证项与证据缺口（交付时保留，不得抹掉）

- H3 原生轨的语言/内容/口型/是否同一说话人：只有本地代理，未人工试听 → 组 0 盲听就是补齐这项。
- 组 1 的三个 TTS 改动（v3.6/atempo 1.0/pause/标点）均未实跑，听感与时长变化未验证。
- Z-Image-Turbo 网关是否接受 9:16 像素串（864x1536 / 1080x1920）未验证；若拒绝，frames 闸门会拦住（损失 ≤¥1.2）。
- wan3.0-video / prime：当前账号余额、地域、实际单价、账单口径未验证；`#49` 配置价 1.2 与文档 0.6/0.9 冲突；`wan3.0-video` 2026-09-25 曾 403（原因未定性）。
- 原生对白入口恢复的代码改动量与风险为前轮工程估算（≥10 文件），未实施。
- Seedance 2-0 三款与 2-5-flash 的单价未验证且控制台未开通（404 ModelNotOpen），不在本预算合计内。
- 新 run 的 `cast_lines` 虽用同一生产单文本，但 LLM 温度 0.7 可能生成略有差异的台词 JSON → 必须逐句 diff 记录为协变量。
- 组 2 的解绑 `subtitle/overlays` 导致成片无字幕/贴片；字幕时间轴返工不在本轮方案内（另开）。
- 本轮没有对 3001 进程、数据库、159 文件做任何操作；未重测前轮数字。

---

## 10. 引用索引

**前序文档**
- `docs/analysis/2026-12-18-run159-audio-video-quality.md`（159 执行画像与四假设）
- `docs/analysis/2026-12-18-joint-audio-video-options.md`（Q1–Q4 能力与代价对标）

**仓库代码/模板/提示词（本轮只读核对）**
- `workspace/templates/match-day-brief.yaml:1,50-54,87-88,158-164,222-255`（无 `builtin: true`，可新建副本）
- `workspace/prompts/match-lines.md:24,30`（非内置；`match-*.md` 不在 `builtin-assets.ts` 的 56 份内置清单）
- `workspace/prompts/match-shots.md:29-46,47-56`（:49 固定机位句）
- `apps/server/src/pipeline/actions/ffmpeg-merge/{index.ts,args.ts,montage.ts,loop-fill.ts,align.ts}`：`index.ts:84,160,235-240,570,597`、`args.ts:127,172,212-219,399`、`montage.ts:28-35,275-298`
- `apps/server/src/pipeline/actions/tts.ts:120-121,195,315,557-558`；`apps/server/src/pipeline/actions/voice-effects.ts:27-37`
- `apps/server/src/pipeline/actions/ai-video.ts:132-141,147,457`
- `apps/server/src/pipeline/actions/ai-image.ts:129-133,319`
- `apps/server/src/pipeline/{engine.ts:160-195,300；loader.ts:421-483；builtin-assets.ts:1-107}`
- `apps/server/src/services/{run-params.ts:48-105；run-create.ts:47-64；compose-config.ts:196-274}`
- `apps/server/src/routes/{runs.ts:239-263,314-378,529-562,634-690；templates.ts:136-154,200-230；prompts.ts:97-118；api-configs.ts:122-130,453-475}`
- `apps/server/src/services/creation-chat/{dialogue.ts:6-46；route-execution.ts:3}`
- `apps/server/src/adapters/model-executability.ts`（视频型号族守卫；happywan 不被拦截但适配器无档案）
- kit：`@agencys/ai-provider-kit/src/catalog/video-caps.ts:111-120,153-158`；`catalog/extra-params.ts:46-50`；`protocols/speech/aliyun.ts:25-82`；`protocols/video/minimax-video.ts:14,129-140`；`protocols/video/aliyun-bailian-video.ts:131-210`；`protocols/dashscope/transport.ts:392-430`；`services/test-connection.ts:100-124`
- 前端入口：`apps/web/src/components/run/RunFormModal.vue:86-135,278-325`（高级 `_params`：出图尺寸/声线等）；`apps/web/src/views/run-detail/RunParamsPanel.vue`（热调面板：image/video/audio/llm 字段，含 video provider/model、image.size、audio.voice）；`apps/web/src/views/templates/TemplateEditPanel.vue`（模板 YAML 原文编辑）；`apps/web/src/views/templates/PromptEditorPanel.vue`（提示词编辑）

**159 产物与证据（只读引用）**
- `workspace/projects/86/{video/*.mp4（6）,audio/*.mp3（44）,images/*.png（9）,texts/1797240495241-分镜.json,texts/1797240378823-生产单.md,source/1797240420696-台词.json}`
- `C:/Users/ooail/qoder-out/run159-forensics/{README.md,measure-videos.json,measure-audio-tts.json,audio-pauses.json,ffprobe-videos.json,q-*.json}`
- `C:/Users/ooail/qoder-out/jointav-options/{audio-proxy-analysis.json,official-doc-excerpts.md,q-api-configs-video-audio.json,file-hashes.txt}`
- 在册价：`docs/acceptance.md:341,355,366`

**本轮交付镜像**：`C:/Users/ooail/qoder-out/ab-plan/2026-12-18-ab-experiment-plan.md`（与仓库文件同 sha256）。
