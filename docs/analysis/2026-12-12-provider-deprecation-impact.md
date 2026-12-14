# 供应商模型退场 × 本仓真实使用面对账（事实清单）

- 取证日期：2026-12-12
- 目标：只回答「阿里云百炼这批模型退场，命中本仓哪些真实使用面」，不选型、不排序替代型号、不替用户做取舍。
- 官方事实源：`C:/Users/ooail/.qoder/tmp/D--work-AI-Agent-agencys-content-studio/tool-outputs/session-e585235c-835e-807b-8568-42c0ffb713c4/webfetch-f782cdb2-fb5d-47a1-8265-a832ac384622.md`（页面更新时间 2026-12-03；「计划下线模型」在 193 行，「已下线模型」在 226 行；机制在 108-134 行）。用户给的 `https://www.aliyun.com/notice/118917` 返回 404，未重试，也未改抓其他 URL。
- 数据库事实源：`data/studio.db` 只读查询（在 `apps/server` 下使用 `@libsql/client`，参数绑定/仅 SELECT，未落临时脚本文件）。
- 代码/模板事实源：只取已提交版本，即 `git show HEAD:<path>` / `git grep HEAD`。工作区存在另一席未提交改动，本清单不以工作区半态源码为判据。
- kit 事实源：`apps/server/node_modules/@agencys/ai-provider-kit`，版本 2.2.0。
- 未运行 `probe:ci` 或任何全量门禁；未发起真实 provider 调用；未修改源码/探针/模板/依赖；未写 `data/studio.db`；未触碰 `_acs-db-salvage-20261212/`；未 commit。

## 0. 判据与口径

### 0.1 退场档位

| 标记 | 判据 | 官方位置 |
|---|---|---|
| 已下线 | 型号字符串**精确**出现在 2026-10-10「已下线模型」表 | 官方清单 224-226 行 |
| 12-30 停止新购 / 2027-03-01 EoS | 型号字符串**精确**出现在 2027-03-01「计划下线模型」表；该批停止新购时间为 2026-12-30 | 官方清单 134、191-193 行 |
| 命名空间变体（未核实） | 型号带网关/供应商命名空间前缀，不能与官方裸型号做精确字符串相等；是否同一服务未核实 | 本文 1.2 节 id=7 |
| 未命中 | 上述两张表均无精确字符串；带日期快照、家族别名不自动覆盖无日期型号 | 本文逐行标注 |

补充：

- 官方页面只给**模型 ID**，没有给声线令牌退场表。`longanhuan_v3.1` 这类声线不能用该页面判定退场；只能用仓内/kit 的音色族事实。
- 官方 166-170 行明确：下线可能暂停、延期或中止，公告也可能调整替代模型。本文只记录 2026-12-03 页面快照。
- 官方 134 行明确：2027-03-01 EoS 的型号于 2026-12-30 停止新购；停止新购不等于停止现有实例服务。

### 0.2 「是否被引用」口径

`api_configs` 没有被任何表按 id 外键硬引用。本文的「可达面」指运行时可被以下路径选中：

1. `is_default=1` 的默认实例；
2. 模板 `defaults.<channel>.provider` 钉定的 provider；
3. 该 provider 下按 `is_default desc, priority asc, id asc` 的择优顺序；
4. 某能力通道下唯一活跃实例。

已检查的硬引用面：

| 表 | 行数 | 与本清单相关的结论 |
|---|---:|---|
| `api_providers` | 33 | 见 1.3 |
| `api_configs` | 24 | 见 1.2 |
| `voice_clones` | 0 | 无存量克隆行 |
| `schedules` | 0 | 无排产引用 |
| `batches` | 0 | 无批量引用 |
| `workflows` | 2 | 两条都使用 `mengbao-episode`；其 audio provider 为 `openai_audio`，未存 config id/voice |
| `projects` | 8 | `settings` 中含 audio/voice/provider 的项目为 0 |
| `pipeline_runs` | 7 | 逐 JSON 解析 `input._params.audio` 与模板快照 `defaults.audio` 均为 null；无存量 audio provider/voice 覆盖 |
| `settings` | 4（brand/concurrency/dialogue_asr/pricing） | 无 audio/voice/provider 项 |

> 说明：对 `pipeline_runs` 做宽泛 `LIKE '%audio%'` 会命中 3 行（id 139/143/144），原因是模板快照里含 `audio` 字样；逐 JSON 解析后没有 `_params.audio` 或 `defaults.audio` 值，因此不计为 audio 引用。

### 0.3 一句话结论（先把命中面钉死）

1. 24 条 `api_configs` 中：**已下线精确命中 0 条**；**12-30/2027-03-01 精确命中 1 条**（id=46 `fun-music-v1`）；**命名空间变体待核实 1 条**（id=7 `qwen/qwen3-tts-flash`）；其余 22 条精确未命中。
2. id=32 的 model 原值是 **`qwen-audio-3.1-tts-flash`**，不是 `qwen3-tts-flash`；两张官方表都没有这个精确字符串。它与声线 `longanhuan_v3.1` 一起构成当前默认女声链，但当前官方页面没有把该 model 列入退场。
3. 20 份已提交模板中，`model:` 字段 **0 个**，`voice:` 字段 **0 个**；模板没有钉任何退场型号或声线令牌。
4. `voice_clones` 表 0 行；但产品仍暴露克隆创建入口，创建链路使用的 `qwen-voice-enrollment` / `qwen3-tts-vc-2026-01-22` 已在 2026-10-10 停服。
5. BGM 线有 1 条精确命中（id=46 `fun-music-v1`）；视频线在 `api_configs` 和模板中**零精确命中**；图片线的命中在 `api_providers.preset_models`，不在现有 `api_configs` 型号。

---

## 1. 真实库只读盘点

### 1.1 id=32 钉死项（match-day-brief 默认配音实例）

| 字段 | 原值 |
|---|---|
| `api_configs.id` | `32` |
| `provider_key` | `aliyun_bailian_tts` |
| `service_type` | `audio` |
| `name` | `千问` |
| `base_url` | `NULL`（走 provider `default_url = https://dashscope.aliyuncs.com/api/v1`） |
| `model` | **`qwen-audio-3.1-tts-flash`** |
| `extra` | `{"voice":"longanhuan_v3.1","emotion_param":"instructions"}` |
| `extra.voice` 非空 | 是，值 `longanhuan_v3.1` |
| `priority` / `is_default` / `is_active` | `5` / `1` / `1` |
| 官方精确命中 | `0`：`qwen-audio-3.1-tts-flash` 不在 193 行，也不在 226 行 |
| 同 provider 预设 | `["qwen-audio-3.0-tts-flash","qwen3-tts-flash"]`；前者也不在两张表，后者精确命中 193 行 |
| kit 模型族判定 | kit `src/catalog/extra-params.ts:54` 的 `isQwenAudioModel` 以 `/^qwen-audio-/i` 判定；该 model 命中 qwen-audio 族，走专用语音合成接口 |
| kit 声线判定 | kit `src/catalog/extra-params.ts:253-256` 只拒绝「属于 qwen3-tts 目录」的音色；`longanhuan_v3.1` 不在 qwen3 音色集，因此不被跨族拒绝 |
| match-day-brief 关系 | `workspace/templates/match-day-brief.yaml:95` 明确「配音不钉端点、不下发音色……交给音频通道默认实例的 extra.voice 决定」；模板 `defaults` 只有 llm/image/video，没有 audio |

结论（只陈述事实）：

- 当前库的默认音频实例就是 id=32；`match-day-brief` 没有 audio provider 钉，因此其 TTS 默认落到 id=32，model 为 `qwen-audio-3.1-tts-flash`，声线为 `longanhuan_v3.1`。
- 该 model 与 `qwen3-tts-flash` 不是同一字符串；官方两张表都没有 `qwen-audio-3.1-tts-flash`。因此**不能**把 `qwen3-tts-flash` 的退场直接套到 id=32 上。
- 该 model 属 qwen-audio 族，音色属 CosyVoice 体系；kit 明确 qwen-audio 与 qwen3-tts 音色互不通用（`src/protocols/speech/aliyun.ts:12-15`）。`longanhuan_v3.1` 是 qwen-audio 族可接受的声线，qwen3 目录音色才会被本地拒绝。
- 当前默认音频顺序下，id=32 是 `is_default=1` 的唯一音频行；若它不可用，下一顺位是 id=3（`openai_audio`，SiliconFlow `FunAudioLLM/CosyVoice2-0.5B`，`extra.voice=FunAudioLLM/CosyVoice2-0.5B:alex`）。这是顺序事实，不是替代选型建议。

### 1.2 `api_configs` 全 24 行

`d/p/a` = `is_default / priority / is_active`。`voice` 列为 `extra.voice` 是否非空及原值。

| id | provider_key | service | model | baseUrl | extra.voice | d/p/a | 运行时可达面 | 退场命中 |
|---:|---|---|---|---|---|---|---|---|
| 1 | `openai_image` | image | `Tongyi-MAI/Z-Image-Turbo` | `https://api.siliconflow.cn/v1` | — | 1/0/1 | 默认图像；7 份模板钉 `openai_image` | 未命中 |
| 3 | `openai_audio` | audio | `FunAudioLLM/CosyVoice2-0.5B` | `https://api.siliconflow.cn/v1` | 是：`FunAudioLLM/CosyVoice2-0.5B:alex` | 0/0/1 | `openai_audio` 首个配音候选（id 3 < 7，配音择优有 id 终键）；3 份模板钉 `openai_audio`；ASR 兼容根候选（与 id=39 并列，ASR 解析无 id 终键） | 未命中 |
| 5 | `openai_llm` | llm | `openai/gpt-5.4-nano` | `https://gen.pollinations.ai/v1` | — | 0/0/1 | 非默认 LLM 备选 | 未命中 |
| 6 | `openai_image` | image | `black-forest-labs/flux.1-schnell` | `https://gen.pollinations.ai/v1` | — | 0/0/1 | 非默认图像备选 | 未命中 |
| 7 | `openai_audio` | audio | `qwen/qwen3-tts-flash` | `https://gen.pollinations.ai/v1` | 是：`alloy` | 0/0/1 | `openai_audio` 次选（被同 provider 的 id=3 先序遮住；id=3 停用/不可用时可达） | **命名空间变体待核实**：官方精确串是 `qwen3-tts-flash`，本行带 `qwen/` 前缀；仅凭字符串不能确认同一服务，未调用供应商验证 |
| 9 | `deepseek_llm` | llm | `deepseek-flash` | `NULL` | — | 1/0/1 | 默认 LLM | 未命中 |
| 12 | `aliyun_bailian_llm` | llm | `qwen3.8-flash` | `NULL` | — | 0/0/1 | 非默认 LLM 备选 | 未命中 |
| 15 | `volcengine_image` | image | `doubao-seedream-5-0-flash-260915` | `NULL` | — | 0/0/1 | 非默认图像备选 | 未命中 |
| 17 | `google_llm` | llm | `gemini-3.7-flash` | `NULL` | — | 0/0/**0** | 停用行，不参与运行时选择 | 未命中 |
| 23 | `volcengine_video` | video | `doubao-seedance-1-5-pro-251215` | `NULL` | — | 0/0/1 | 2 份模板钉 `volcengine_video`（match-day-brief / mengbao-episode） | 未命中 |
| 28 | `aliyun_bailian_image` | image | `qwen-image-3.0` | `NULL` | — | 0/0/1 | 非默认图像备选；无模板钉 `aliyun_bailian_image` | 未命中（官方无 `qwen-image-3.0` 精确串） |
| 32 | `aliyun_bailian_tts` | audio | **`qwen-audio-3.1-tts-flash`** | `NULL` | 是：`longanhuan_v3.1` | 1/5/1 | 默认音频；3 份 TTS 模板未钉 audio provider 时命中 | 未命中（两张官方表均无该精确串） |
| 34 | `kling_image` | image | `kling-v2-1` | `NULL` | — | 0/0/1 | 非默认图像备选 | 未命中 |
| 35 | `minimax_image` | image | `image-01-live` | `NULL` | — | 0/0/1 | 非默认图像备选 | 未命中 |
| 36 | `minimax_video` | video | `MiniMax-H3-Max` | `NULL` | — | 0/0/1 | 非默认视频备选 | 未命中 |
| 37 | `minimax_audio` | audio | `speech-2.8-turbo` | `NULL` | 是：`male-qn-qingse` | 0/0/1 | 手动选择 `minimax_audio` 时可达 | 未命中 |
| 38 | `kling_video` | video | `kling-3.0-omni` | `NULL` | — | 0/0/1 | 非默认视频备选 | 未命中 |
| 39 | `openai_audio` | audio | `whisper-1` | `https://gen.pollinations.ai/v1` | 是：`alloy`（另有 `asr_model=whisper-1`、`asr_protocol=openai_verbose_json`） | 0/0/1 | ASR 兼容根候选；与 id=3 同 default/priority，ASR 解析无 id 终键，二者顺序不由 id 决定；被判为转写，不入配音池 | 未命中 |
| 43 | `volcengine_audio` | audio | `seed-audio-1.0` | `NULL` | 是：`zh_female_vv_uranus_bigtts` | 0/0/1 | 手动选择 `volcengine_audio` 时可达 | 未命中 |
| 44 | `volcengine_audio` | audio | `seed-audio-1.0` | `NULL` | 是：`zh_female_vv_uranus_bigtts` | 0/0/1 | 手动选择 `volcengine_audio` 时可达 | 未命中 |
| 46 | `aliyun_bailian_music` | music | `fun-music-v1` | `NULL` | — | 0/0/1 | **唯一活跃 music 实例**；模板 `bgm_mode=music_gen` 或严格链生成档可达 | **12-30 停止新购 / 2027-03-01 EoS**（官方 193 行精确命中） |
| 49 | `aliyun_bailian_video` | video | `happywan` | `NULL` | — | 1/0/1 | 默认视频；无 video provider 钉的模板命中（有钉的模板走 id=23） | 未命中（官方无 `happywan` 精确串） |
| 50 | `openai_llm` | llm | `deepseek/deepseek-v4.1-flash-1017-free` | `NULL` | — | 0/0/1 | 非默认 LLM 备选 | 未命中 |
| 51 | `openai_llm` | llm | `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` | `NULL` | — | 0/0/1 | 非默认 LLM 备选 | 未命中 |

计数：

- 已下线精确命中：**0 行**。
- 12-30/2027-03-01 精确命中：**1 行**（id=46）。
- 命名空间变体待核实：**1 行**（id=7）。
- 精确未命中：**22 行**。
- id=32 精确未命中（这不是「零使用」：它是当前默认音频实例，且被 3 份 TTS 模板间接命中）。

### 1.3 `api_providers` 全 33 行

#### 1.3.1 有精确命中的 4 行

| id | key | service | preset_models（原值） | 现有 config 数 | 命中 |
|---:|---|---|---|---:|---|
| 27 | `aliyun_bailian_image` | image | `["wan2.7-image","wan2.7-image-pro","wan2.6-t2i","wan2.5-t2i-preview","wan2.2-t2i-flash","wan2.2-t2i-plus","qwen-image-3.0-pro","qwen-image-3.0","qwen-image-2.0-pro","qwen-image-max","qwen-image-plus","wanx2.1-imageedit"]` | 1（id=28 `qwen-image-3.0`） | **已下线**：`qwen-image-max`、`qwen-image-plus`（226 行）。**12-30/2027-03-01**：`wan2.6-t2i`、`wan2.5-t2i-preview`、`wan2.2-t2i-plus`（193 行）。`qwen-image-2.0-pro` 官方仅有带日期快照 `qwen-image-2.0-pro-2026-03-03`，无日期别名覆盖未核实，不计精确命中 |
| 29 | `aliyun_bailian_tts` | audio | `["qwen-audio-3.0-tts-flash","qwen3-tts-flash"]` | 1（id=32 `qwen-audio-3.1-tts-flash`） | **12-30/2027-03-01**：`qwen3-tts-flash`（193 行）。`qwen-audio-3.0-tts-flash` 无精确命中 |
| 30 | `minimax_llm` | llm | `["MiniMax-M3","MiniMax-M2.5"]` | 0 | **12-30/2027-03-01**：`MiniMax-M2.5`（193 行）。`MiniMax-M3` 未命中 |
| 39 | `aliyun_bailian_music` | music | `["fun-music-v1","fun-music-preview"]` | 1（id=46 `fun-music-v1`） | **12-30/2027-03-01**：`fun-music-v1`、`fun-music-preview`（193 行，两者均命中） |

#### 1.3.2 其余 29 行（无精确命中）

| id | key | service | preset_models（摘要） | 现有 config 数 |
|---:|---|---|---|---:|
| 1 | `deepseek_llm` | llm | `deepseek-flash`、`deepseek-v4-pro` | 1 |
| 2 | `openai_llm` | llm | `NULL` | 3 |
| 3 | `volcengine_image` | image | `doubao-seedream-5-0-260128` | 1 |
| 4 | `openai_image` | image | `gpt-image-2`、`gpt-image-1.5` | 2 |
| 5 | `gemini_image` | image | `gemini-nano-banana-2.1`、`gemini-3-pro-image-preview`、`gemini-3.1-flash-image`、`gemini-2.5-flash-image` | 0 |
| 6 | `volcengine_video` | video | `doubao-seedance-2-0-mini-260615`、`doubao-seedance-2-0-260128`、`doubao-seedance-2-0-fast-260128` | 1 |
| 7 | `minimax_video` | video | `MiniMax-H3`、`MiniMax-H3-Max` | 1 |
| 9 | `openai_audio` | audio | `NULL` | 3 |
| 18 | `google_llm` | llm | `gemini-3.8-flash`、`gemini-3.7-flash`、`gemini-3.6-flash` | 1 |
| 22 | `volcengine_llm` | llm | `doubao-seed-2-1-pro-260628`、`doubao-seed-2-1-turbo-260628` | 0 |
| 23 | `volcengine_audio` | audio | `seed-audio-1.0`、`seed-tts` | 2 |
| 25 | `ollama_llm` | llm | `qwen2.5`、`llama3.1` | 0 |
| 26 | `aliyun_bailian_llm` | llm | `qwen3.8-max`、`qwen3.7-plus`、`qwen3.8-flash` | 1 |
| 28 | `aliyun_bailian_video` | video | `wan3.0-video-prime`、`wan3.0-video` | 1 |
| 31 | `minimax_image` | image | `image-01`、`image-01-live` | 1 |
| 32 | `minimax_audio` | audio | `speech-2.8-hd`、`speech-2.8-turbo` | 1 |
| 33 | `openai_video` | video | `[]` | 0 |
| 34 | `google_video` | video | `gemini-omni-1.1-flash` | 0 |
| 35 | `google_audio` | audio | `gemini-2.5-flash-preview-tts`、`gemini-2.5-pro-preview-tts`、`gemini-3.1-flash-tts-preview` | 0 |
| 36 | `kling_image` | image | `kling-v3`、`kling-v2-1` | 1 |
| 37 | `kling_video` | video | `kling-3.0-turbo`、`kling-3.0`、`kling-3.0-omni`、`kling-2.6`、`kling-2.5-turbo`、`kling-o1` | 1 |
| 40 | `volcengine_music` | music | `v5.0` | 0 |
| 43 | `mureka_music` | music | `auto`、`mureka-7.6`、`mureka-8`、`mureka-9` | 0 |
| 44 | `yinchao_music` | music | `v4.0` | 0 |
| 45 | `localai_image` | image | `NULL` | 0 |
| 46 | `localai_video` | video | `NULL` | 0 |
| 47 | `localai_music` | music | `ace-step-turbo`、`audioldm2` | 0 |
| 48 | `comfyui_image` | image | `NULL` | 0 |
| 49 | `comfyui_video` | video | `NULL` | 0 |

计数：

- 33 个 provider 行中，18 个 key 有 config，15 个 key 零 config。
- 有精确退场命中的 provider 行：**4 行**（27/29/30/39）。
- 其中含「已下线」的：**1 行**（27，另有 3 个计划下线型号）。
- 其余 29 行对两张官方表均无精确命中。

### 1.4 数据面零命中项（直说）

- `qwen3-tts-flash`：`api_configs` 精确使用 **0 行**；只有 id=7 的 `qwen/qwen3-tts-flash` 命名空间变体，未核实同服务。
- `fun-music-preview`：`api_configs` 精确使用 **0 行**；只在 `api_providers.id=39.preset_models`。
- `wan2.6-t2i`、`wan2.5-t2i-preview`、`wan2.2-t2i-plus`：`api_configs` 精确使用 **0 行**；只在 id=27 预设。
- `MiniMax-M2.5`：`api_configs` 精确使用 **0 行**；只在 id=30 预设。
- `qwen-image-max`、`qwen-image-plus`：`api_configs` 精确使用 **0 行**；只在 id=27 预设。
- `qwen-audio-asr`：`api_configs` 与 `api_providers.preset_models` 均 **0 行**。
- `cosyvoice-v3-plus`：`api_configs` 与 `api_providers.preset_models` 均 **0 行**。
- `wan2.6-*` / `wan2.7-*` 视频型号：`api_configs` 与模板均 **0 行**；注意 `wan2.6-t2i` 是图片型号，且只出现在 id=27 预设，不是视频线。
- `qwen3.5-*` / `qwen3.5-flash`：`api_configs` 与预设均 **0 行**。
- `qwen-audio-3.1-tts-flash`：官方精确命中 **0**；它是 id=32 的实际 model，但不在官方两张表。
- `qwen-tts` / `qwen-tts-latest`：`api_configs` **0 行**；`qwen-tts-latest` 在已提交 `apps/server/src` 与模板中 **0 处**；`qwen-tts` 只出现在 kit 兜底/注释（见 3.6），没有当前 config 使用。
- `qwen-voice-design`：`api_configs` **0 行**；已提交 `apps/server/src` 与模板 **0 处**。
- `sensevoice-v1`、`cosyvoice-v3`：`api_configs` **0 行**；已提交 `apps/server/src` 与模板中均无精确字符串，只有 `audio-select.ts` 的通用正则 `sensevoice` / `cosyvoice` 会匹配到同类名（见 3.1）。

---

## 2. 模板面（20 份已提交模板）

### 2.1 总览

事实：

- 已提交模板总数：**20**。
- `model:` 字段：**0 个**（`git grep -nE '^[[:space:]]*model[[:space:]]*:' HEAD -- workspace/templates` 无输出）。
- `voice:` 字段：**0 个**（同法无输出）。
- 因而模板面没有钉任何退场型号，也没有钉任何声线令牌。
- 有 TTS step 的模板：**6 份**。
- 其中 **3 份**没有 audio provider 钉，运行时按默认音频实例解析到 id=32；**3 份**钉 `openai_audio`（运行时优先 id=3，id=7 次之）。
- 有 BGM 输入的模板：**2 份**，默认都是 `auto`（库内选曲），不是 `music_gen`。

### 2.2 模板逐份

| 模板 | TTS step | audio provider 钉 | image/video provider 钉 | BGM 输入 | model/voice 钉 | 退场命中 |
|---|---|---|---|---|---|---|
| `article-clip.yaml` | — | — | image `openai_image`（52 行） | — | 0 | 未命中 |
| `easy-dialogue.yaml` | — | — | — | — | 0 | 未命中 |
| `easy-video-review.yaml` | 18 行 | —（默认音频 id=32） | — | — | 0 | 未命中 |
| `easy-video.yaml` | 19 行 | —（默认音频 id=32） | — | — | 0 | 未命中 |
| `image-reverse.yaml` | — | — | — | — | 0 | 未命中 |
| `match-day-brief.yaml` | 171 行 | —（默认音频 id=32） | image `openai_image`（92 行）；video `volcengine_video`（94 行） | — | 0 | 未命中 |
| `mengbao-episode.yaml` | 332 行 | `openai_audio`（110 行） | image `openai_image`（105 行）；video `volcengine_video`（107 行） | `bgm_mode`（81 行，默认 `auto`；397 行映射） | 0 | 未命中 |
| `note-clip.yaml` | — | — | image `openai_image`（46 行） | — | 0 | 未命中 |
| `novel-adapt.yaml` | — | — | — | — | 0 | 未命中 |
| `novel-audit.yaml` | — | — | — | — | 0 | 未命中 |
| `photo-montage.yaml` | — | — | — | `bgm_mode`（33 行，默认 `auto`；98 行映射） | 0 | 未命中 |
| `platform-adapt.yaml` | — | — | — | — | 0 | 未命中 |
| `quick-video.yaml` | 86 行 | `openai_audio`（39 行） | image `openai_image`（37 行） | — | 0 | 未命中 |
| `review-restock.yaml` | — | — | — | — | 0 | 未命中 |
| `series-setup.yaml` | — | — | image `openai_image`（50 行） | — | 0 | 未命中 |
| `talking-clip.yaml` | 117 行 | `openai_audio`（59 行） | image `openai_image`（57 行） | — | 0 | 未命中 |
| `topic-radar.yaml` | — | — | — | — | 0 | 未命中 |
| `translate-export.yaml` | — | — | — | — | 0 | 未命中 |
| `video-plan.yaml` | — | — | — | — | 0 | 未命中 |
| `video-reverse.yaml` | — | — | `video: input.video`（21 行，输入映射，不是 provider 钉） | — | 0 | 未命中 |

### 2.3 模板面要钉清的两件事

1. **`match-day-brief` 的音频没有模板钉**。`defaults` 只有 llm/image/video；`match-day-brief.yaml:95` 明确音色交给默认音频实例的 `extra.voice`。因此它在当前库命中 id=32 的 `qwen-audio-3.1-tts-flash` + `longanhuan_v3.1`。
2. **`fit_voice` 不是声线令牌**。`match-day-brief:264` 与 `mengbao-episode:404` 的设置是合成期按实测音频适配时长，不是 `voice:` 字段，也不指向具体声线。

---

## 3. 代码面

### 3.1 `adapters/audio-select.ts` 的 ASR/TTS 族名枚举

已提交事实：

- `apps/server/src/adapters/audio-select.ts:63`：
  `ASR_MODEL_RE = /whisper|paraformer|sense[-_ ]?voice|senseaudio|fun-asr|(^|[\/._-])asr($|[\/._-])/i`
- `apps/server/src/adapters/audio-select.ts:70`：
  `TTS_MODEL_RE = /(^|[\/._-])tts($|[\/._-])|speech|cosyvoice/i`
- 使用点：`audio-select.ts:95-96` 在未声明 `audio_caps` 时按名称推断；`audio-select.ts:102-129` 择优；池空时 `audio-select.ts:132-147` 给出结构化原因。

含义（只陈述机制）：

- 这是**本地命名分类器**，不是供应商可用性检查，也不读取官方退场清单。它只回答「这个型号名看起来像转写还是配音」。
- `sensevoice` / `fun-asr` 出现在 ASR 正则里，意味着：即使供应商侧 `sensevoice-v1`、`fun-asr-*` 已停服，只要有人把同名型号填进音频实例，分类器仍会把它判为「转写」并允许其进入转写选择面；真正失败会发生在供应商请求时。当前库里没有这种精确型号行，所以不是当前运行断点。
- 同理，`TTS_MODEL_RE` 里的 `cosyvoice` 会匹配已停服的阿里 `cosyvoice-v3`，也会匹配仍在用的 SiliconFlow `CosyVoice2-0.5B`；分类器无法区分供应商生命周期。当前 id=3 是 SiliconFlow CosyVoice2，不是阿里 `cosyvoice-v3`，所以是零精确命中。
- 当前 ASR 默认值不是阿里 `sensevoice-v1`：`apps/server/src/services/asr.ts:19` 为 `DEFAULT_ASR_MODEL = 'FunAudioLLM/SenseVoiceSmall'`（SiliconFlow 型号名）；`asr.ts:73-80` 只接受 OpenAI 兼容根，id=3 与 id=39 符合，id=32/43/44 的 `base_url=NULL` 被跳过。故 ASR 当前不因阿里 `sensevoice-v1` 停服而断链。ASR 端点排序只有 `is_default desc, priority asc`，没有 id 终键；id=3 与 id=39 在该排序上并列，谁被选中不由 id 决定。
- 这条枚举的债务是「名称枚举不能当供应商可用性真源」；它不会自动发现退场，也不会对退场型号给出 UI 警示。属于代码/文档层的事实，不是本次必须改的运行断点。

### 3.2 `voice_clones` 与克隆链路

数据事实：

- `voice_clones` 表：**0 行**。当前没有存量克隆音色会因供应商停服而立刻失效。

产品入口事实（已提交）：

| 入口 | 证据 |
|---|---|
| Settings「音色库」tab | `apps/web/src/views/settings/use-settings.ts:59-62`；`apps/web/src/views/settings/index.vue:60-61` 挂载 `VoiceLibrary` |
| 音色库列表/新建/试听/删除 | `apps/web/src/components/config/VoiceLibrary.vue`；`apps/web/src/lib/api/config.ts:124-193` |
| REST 路由 | `apps/server/src/routes/voice-clones.ts:25-34`（GET/POST）、`:87`（DELETE）、`:97`（试听） |
| 角色实体声线选择 | `apps/web/src/views/entities/EntityFormModal.vue:121-140`；`apps/web/src/views/entities/use-entity-clone-voice.ts:14-45` |
| 执行链引用 `clone:{id}` | `apps/server/src/pipeline/actions/tts.ts:5,234,413`；`apps/server/src/services/creation/gen/execute.ts:29,388` |

创建链路事实：

- 唯一白名单供应商：`aliyun_bailian_tts`（`apps/server/src/services/tts-clone.ts:88-91`）。
- 默认协议：`dashscope-qwen-enrollment`（`:71`），enrollment 模型为 **`qwen-voice-enrollment`**。
- 默认目标模型：**`qwen3-tts-vc-2026-01-22`**（`:90`）。
- 创建时 POST `.../services/audio/tts/customization`（`:304`、`:409-413`）。
- 官方 2026-10-10 已下线表同时包含 `qwen-voice-enrollment` 与 `qwen3-tts-vc-2026-01-22`（官方清单 226 行）。

结论：

- 当前无存量克隆行，所以「已有克隆引用失效」的影响面是 **0 行**。
- 但产品仍暴露「新建音色」入口；按当前唯一白名单/默认协议/默认目标模型，新建请求会指向两个已停服模型。这是**已停服产品面**，不是「即将下线」。
- `cosyvoice-clone-v1` 在已提交代码中 **0 处引用**；它只出现在官方已下线表。代码里另有 `dashscope-enrollment` 协议，enrollModel 为 `voice-enrollment`（`tts-clone.ts:59-69`），但 `VOICE_CLONE_PROVIDERS` 没有把任何供应商的默认协议指向它。
- kit 2.2.0 中搜索 `qwen-voice-enrollment` / `cosyvoice-clone-v1` 均为 0 命中；仓内也未发现替代克隆协议。替代候选事实：**未发现**（不等于官方没有其他方案，只表示本仓+已安装 kit 没有）。

### 3.3 BGM 线

事实：

- `api_configs.id=46` 是当前唯一活跃 music 实例：`aliyun_bailian_music` / `fun-music-v1` / `is_default=0` / `is_active=1`。
- `apps/server/src/services/music-gen.ts:35` 走 `resolveEndpoint('music', ...)`；`:40` 注释「各适配器自带官方默认（minimax music-3.0 / 百炼 fun-music-v1 / 火山 v5.0）」。
- kit `src/protocols/music/aliyun.ts:7` 请求体模型为 `fun-music-v1|fun-music-preview`；`:19` `DEFAULT_MODEL = 'fun-music-v1'`。
- kit `src/services/fetch-models.ts:64-65` 帮助文案仍列 `fun-music-v1/preview`。
- 调用面：`smart-bgm.ts:188-198` 的 `music_gen` 分支；`:250-257` 非严格模板显式 `bgm_mode ∈ {auto, music_gen}` 时触发。`auto` 走库内选曲，不请求模型；`music_gen` 才请求生成。
- 模板：`photo-montage.yaml:33` 与 `mengbao-episode.yaml:81` 默认都是 `auto`；`music_gen` 需用户显式选择。失败时 `smart-bgm.ts:190-198` 降级库内 auto。

结论：

- BGM 线有 **1 条活跃精确命中**：id=46 `fun-music-v1`。它属于 2026-12-30 停止新购 / 2027-03-01 EoS 批。
- 因为它是唯一 music 实例，任何 `music_gen` 生成在当前库都会落到 `fun-music-v1`；但默认 `auto` 路径不请求该模型。
- 替代候选事实：kit 注册了 minimax / volcengine / mureka / yinchao / localai 音乐适配器；`api_providers` 也预置了对应 provider，但这些 provider 当前 **0 个 config**。仓内存在通道，未配置具体实例；官方页面没有给出替代型号映射。

### 3.4 视频线

事实：

- `apps/server/src/pipeline/actions/ai-video.ts:90-92` 从 `ctx.settings.video` 读 `provider/model`；`:562/:572` 通过 `resolveEndpoint('video', provider)` 解析。
- 模板中只有 `match-day-brief.yaml:94` 与 `mengbao-episode.yaml:107` 钉 `volcengine_video`；对应 `api_configs.id=23`，model 为 `doubao-seedance-1-5-pro-251215`。
- 没有 video provider 钉的模板会走默认视频实例 `api_configs.id=49`，model 为 `happywan`。
- `api_providers.id=28` 的预设是 `wan3.0-video-prime` / `wan3.0-video`。

结论：

- `api_configs` 与模板对官方 2027-03-01 批的 `wan2.6-t2v/i2v/r2v`、`wan2.7-t2v/r2v/videoedit` 等视频型号：**0 精确命中**。
- `api_configs.id=49 happywan` 与 `api_configs.id=23 doubao-seedance-1-5-pro-251215` 都不在两张官方表。
- 不要把 `wan2.6-t2i` 算进视频线：它是图片型号，只在 `api_providers.id=27` 的 image 预设中。
- 替代候选事实：视频 provider 预设里有 `wan3.0-video-prime` / `wan3.0-video`（id=28）和火山 Seedance 预设；没有官方替代映射，也没有当前 config 使用这些视频型号。

### 3.5 图片线（与 BGM/视频同批的边界）

事实：

- `api_configs` 图片行：id=1 `Tongyi-MAI/Z-Image-Turbo`、id=6 `flux.1-schnell`、id=15 `doubao-seedream-5-0-flash-260915`、id=28 `qwen-image-3.0`、id=34 `kling-v2-1`、id=35 `image-01-live`。
- 这些 model 对两张官方表均无精确命中（`qwen-image-3.0` 不在 193/226 行）。
- 图片线的精确命中在 `api_providers.id=27.preset_models`：已下线 `qwen-image-max`/`qwen-image-plus`；计划下线 `wan2.6-t2i`/`wan2.5-t2i-preview`/`wan2.2-t2i-plus`。
- 模板的 image 钉都是 provider 级 `openai_image`，不是具体型号；没有模板钉 `aliyun_bailian_image` 或上述 Wan/Qwen-Image 型号。

替代候选事实：

- id=27 预设里还有 `wan2.7-image`、`wan2.7-image-pro`、`wan2.2-t2i-flash`、`qwen-image-3.0-pro`、`qwen-image-3.0`、`qwen-image-2.0-pro`、`wanx2.1-imageedit` 等未精确命中项；id=28 已配置 `qwen-image-3.0`。
- 这些只是「同预设/同 provider 里存在别的型号」，官方页面没有给出「谁替代谁」的映射；本文不据此选型。

### 3.6 kit 2.2.0 的默认与帮助文案（代码面补充）

| 位置 | 事实 | 影响 |
|---|---|---|
| `apps/server/node_modules/@agencys/ai-provider-kit/src/protocols/speech/aliyun.ts:26` | `DEFAULT_MODEL = 'qwen-tts'` | `qwen-tts` 已在 2026-10-10 停服；宿主 `defaultTtsModel` 会优先取 provider 预设首项（id=29 首项是 `qwen-audio-3.0-tts-flash`），所以当前正常路径不落到 kit 的 `qwen-tts`；这是潜在兜底 |
| 同上 `:5-15` | 注释仍描述 `qwen-tts / qwen3-tts` 与 `qwen-audio` 两族 | 说明协议族仍支持退场型号；属于文档/能力边界说明 |
| 同上 `:159-164`（kit `catalog/extra-params.ts`） | 仍对 `/^qwen3-tts-flash/i` 提供 47 项音色目录 | 仍支持 `qwen3-tts-flash` 系列；不等于该型号不会停服 |
| kit `src/protocols/music/aliyun.ts:19` | `DEFAULT_MODEL = 'fun-music-v1'` | 模型为空时默认落到退场型号；当前 id=46 显式填了 `fun-music-v1`，不会更安全 |
| kit `src/services/fetch-models.ts:64-65` | 帮助文案列 `fun-music-v1/preview` | 用户可见文案仍是退场型号 |
| `apps/server/src/services/tts.ts:13` | 注释称「aliyun_bailian_tts → qwen-tts」 | 与 seed/DB 的 provider 预设首项 `qwen-audio-3.0-tts-flash` 不一致；是过期注释 |

---

## 4. 结论排序（命中面 + 替代候选事实，不做选型）

### 4.1 先钉一个时间事实

官方机制（108-134 行）是「T 日公告 → T+30 天停止新购 → T+3 个月停止服务」。因此：

- **2026-12-30 停止新购本身不会让现有实例停服**。现有 id=46 等实例在 2027-03-01 EoS 前仍可按官方机制服务（除非公告调整）。
- 所以严格按「运行时是否在 12-30 当天断链」判断：**本批没有一项是因为 12-30 而必须在当天前改代码才能继续运行**。
- 12-30 前必须处置的是**采购/开通窗口**：如果产品需要在 12-30 之后仍能新建、替换或重新开通这些型号，窗口在 12-30 关闭。以下「30 天内」项按这个口径列。

### 4.2 已停服（2026-10-10 已生效，不是「即将」）

| 项 | 证据 | 当前影响 | 替代候选事实 |
|---|---|---|---|
| 克隆创建链路 | `tts-clone.ts:71` `qwen-voice-enrollment`；`:90` `qwen3-tts-vc-2026-01-22`；`:304/:409-413` POST customization；入口 `routes/voice-clones.ts:37`、Settings 音色库 | `voice_clones` 0 行，已有克隆失效面 0；但新建入口仍会指向两个已停服模型 | 仓内+kit 未发现替代克隆协议 |
| `api_providers.id=27` 的 `qwen-image-max` / `qwen-image-plus` | `api_providers.id=27.preset_models`；seed `apps/server/src/db/seed.ts:92` | 现有 `api_configs` 使用这两个精确型号：**0 行**；UI 预设仍可选 | 同预设另有 `qwen-image-3.0` 等未命中项；无官方替代映射 |
| kit 兜底 `qwen-tts` | `kit/src/protocols/speech/aliyun.ts:26`；宿主 `tts.ts:13` 注释 | 当前 `api_configs` 没有 model 为空的阿里音频行（id=32 显式填了 qwen-audio）；是潜在兜底，不是当前断点 | 宿主会先取 provider 预设首项 `qwen-audio-3.0-tts-flash`；这是顺序事实，不是选型 |
| `sensevoice-v1` / `fun-asr-*` | `audio-select.ts:63` 仅名称分类；`asr.ts:19` 默认是 SiliconFlow `FunAudioLLM/SenseVoiceSmall` | 当前无阿里 ASR 精确配置；分类器不会阻止未来填退场型号，失败会发生在供应商 | 当前 ASR 走 OpenAI 兼容根（id=3/id=39），与阿里退场型号不同面 |

### 4.3 2026-12-30 停止新购 / 2027-03-01 EoS

| 项 | 证据 | 当前影响 | 30 天内必须做什么（事实口径） | 替代候选事实 |
|---|---|---|---|---|
| `api_configs.id=46` `fun-music-v1` | 1.2 表；`api_providers.id=39`；`music-gen.ts:35,40`；kit `music/aliyun.ts:19` | 唯一活跃 music 实例；`music_gen` 路径精确命中；默认 `auto` 不请求模型 | 现有实例可继续到 EoS；若要在 12-30 后新开/替换音乐实例，采购窗口在 12-30 关闭 | kit 有 minimax/volcengine/mureka/yinchao/localai 音乐适配器；这些 provider 当前 0 config；无官方映射 |
| `api_providers.id=29` `qwen3-tts-flash` | 1.3.1；官方 193 行 | `api_configs` 精确使用 **0 行**；UI 预设可选 | 若要新建该型号实例，12-30 前是最后窗口；现有实例不受停止新购立即影响 | 同预设 `qwen-audio-3.0-tts-flash` 未命中；id=32 是 `qwen-audio-3.1-tts-flash`；qwen-audio 与 qwen3 音色族不通用（kit `speech/aliyun.ts:12-15`）；无官方映射 |
| `api_providers.id=39` `fun-music-v1` / `fun-music-preview` | 1.3.1；官方 193 行 | `api_configs` 对 `fun-music-preview` **0 行**；`fun-music-v1` 仅 id=46 | 同上：新开/替换窗口在 12-30 关闭 | 同上 |
| `api_providers.id=27` `wan2.6-t2i` / `wan2.5-t2i-preview` / `wan2.2-t2i-plus` | 1.3.1；官方 193 行 | `api_configs` 精确使用 **0 行**；仅 UI 预设 | 若要新建这些图片型号实例，12-30 前是最后窗口 | 同预设另有 `wan2.7-image`、`wan2.2-t2i-flash`、`qwen-image-3.0` 等；无官方映射 |
| `api_providers.id=30` `MiniMax-M2.5` | 1.3.1；官方 193 行 | `api_configs` 精确使用 **0 行**；`minimax_llm` 也 0 config | 若要新建该型号实例，12-30 前是最后窗口 | 同预设 `MiniMax-M3` 未命中；无官方映射 |
| `api_configs.id=7` `qwen/qwen3-tts-flash` | 1.2 表；官方精确串是 `qwen3-tts-flash` | 命名空间变体；同 provider 下 id=3 先序，id=7 是次选 | **不能证明**阿里 12-30 新购截止适用于该 Pollinations 通道；未核实同服务，不能按阿里退场直接处置 | 未核实；未调用供应商 |

### 4.4 只需 UI 标注（不改变运行行为）

| 项 | 应标注的事实 | 不应写成 |
|---|---|---|
| `api_configs.id=46` | 「2026-12-30 停止新购；2027-03-01 停止服务（以官方公告调整为准）」；默认 `auto` 仍可用库内选曲 | 不要写成「12-30 起不能生乐」；停止新购不等于现有实例停服 |
| `api_providers.id=29` `qwen3-tts-flash` | 同上 | 不要把 id=32 的 `qwen-audio-3.1-tts-flash` 一起标成退场；它未精确命中 |
| `api_providers.id=39` `fun-music-v1`/`fun-music-preview` | 同上 | — |
| `api_providers.id=27` `wan2.6-t2i`/`wan2.5-t2i-preview`/`wan2.2-t2i-plus` | 「2026-12-30 停止新购；2027-03-01 停止服务」 | 不要把 `wan2.6-t2i` 写成视频型号；它是图片型号 |
| `api_providers.id=30` `MiniMax-M2.5` | 同上 | — |
| `api_providers.id=27` `qwen-image-max`/`qwen-image-plus` | 「已下线（2026-10-10）」 | **不能**写成「即将下线」；已生效 |
| `api_configs.id=7` | 「名称带网关前缀，是否同一服务未核实」 | 不要直接标成官方 `qwen3-tts-flash` 退场命中 |
| `api_configs.id=32` | 无官方退场命中；当前默认音频实例，model `qwen-audio-3.1-tts-flash`，voice `longanhuan_v3.1` | 不要标成 `qwen3-tts-flash` 退场 |
| `api_configs.id=49` / id=23 | 视频线零精确命中 | 不要按图片 Wan 退场给视频实例加标注 |

### 4.5 文档债（不涉及当前运行断链）

| 项 | 证据 | 债务形态 |
|---|---|---|
| ASR/TTS 族名枚举把退场名当分类名 | `audio-select.ts:63,70,95-96` | 名称分类不是供应商可用性；代码注释/维护者认知容易把「能识别」误当「供应商仍可用」 |
| 宿主 TTS 注释称 aliyun 默认 `qwen-tts` | `apps/server/src/services/tts.ts:13` | 与 seed `seed.ts:100` 首项 `qwen-audio-3.0-tts-flash` 不一致；过期注释 |
| kit 音乐帮助文案列 `fun-music-v1/preview` | `kit/src/services/fetch-models.ts:64-65` | 停服后用户可见帮助仍引导这两个型号 |
| kit 音乐默认 `fun-music-v1` | `kit/src/protocols/music/aliyun.ts:19` | 模型为空时默认落到退场型号；当前 id=46 显式填写，故不是空模型断点 |
| kit 语音默认 `qwen-tts` | `kit/src/protocols/speech/aliyun.ts:26` | 已停服型号作为 kit 兜底；宿主正常路径先取 provider 预设首项，故是潜在兜底 |
| 克隆协议注释仍描述两套 enrollment | `tts-clone.ts:16,59-80` | 文档仍把已停服 enrollment 模型描述为可用能力 |
| `music-gen.ts` 注释把 `fun-music-v1` 写成默认 | `music-gen.ts:40` | 型号退场后注释与帮助文案失效 |

### 4.6 替代候选是否存在（只列事实，不排序、不推荐）

| 命中项 | 仓内/kit 是否存在其他候选 | 官方是否给出替代映射 |
|---|---|---|
| `qwen3-tts-flash` | 有：kit 仍有该型号音色目录（`extra-params.ts:159-164`）；DB 有 qwen-audio 族 id=32；预设有 `qwen-audio-3.0-tts-flash`。但 qwen-audio 与 qwen3 音色族不通用（kit `speech/aliyun.ts:12-15`） | 本地页面未给出替代型号 |
| `fun-music-v1` / `fun-music-preview` | 有：kit 注册 minimax/volcengine/mureka/yinchao/localai 音乐适配器；这些 provider 当前 0 config | 本地页面未给出替代型号 |
| `qwen-image-max` / `qwen-image-plus` | 有：同预设 `qwen-image-3.0`、`qwen-image-3.0-pro`、`qwen-image-2.0-pro` 等；DB id=28 是 `qwen-image-3.0` | 本地页面未给出替代型号 |
| `wan2.6-t2i` / `wan2.5-t2i-preview` / `wan2.2-t2i-plus` | 有：同预设 `wan2.7-image`、`wan2.7-image-pro`、`wan2.2-t2i-flash` 等 | 本地页面未给出替代型号 |
| `MiniMax-M2.5` | 有：同预设 `MiniMax-M3`；`minimax_llm` 当前 0 config | 本地页面未给出替代型号 |
| `qwen-voice-enrollment` / `qwen3-tts-vc-2026-01-22` | 仓内+kit 未发现替代克隆协议 | 本地页面未给出替代型号 |

> 「有候选」只表示字面上存在别的型号/通道，不等于已验证可替换，也不等于同一音色、同一协议、同一计费。本文不替用户选择。

---

## 5. 复核清单

- [x] `api_providers` 33 行全部列出；有命中的 4 行给原 `preset_models`，其余 29 行给摘要与 config 数。
- [x] `api_configs` 24 行全部列出；每行含 provider_key / service_type / model / baseUrl / extra.voice / is_default / priority / is_active / 可达面 / 命中。
- [x] id=32 model 原值钉为 `qwen-audio-3.1-tts-flash`；voice 原值 `longanhuan_v3.1`；官方精确命中 0。
- [x] 模板 20 份全列；`model:`/`voice:` 均为 0；TTS 6 份、audio 钉 3 份、默认 id=32 的 3 份。
- [x] `audio-select.ts` ASR 族名枚举的机制与当前影响写明。
- [x] `voice_clones` 0 行；克隆入口、路由、创建链路、两个已停服 enrollment/target 模型写明。
- [x] BGM 线 id=46 精确命中；视频线零精确命中；图片线命中在 provider 预设。
- [x] 结论分为已停服、12-30/2027-03-01、UI 标注、文档债；每项指到行号或表名。
- [x] 零命中项直说；未做选型建议。
