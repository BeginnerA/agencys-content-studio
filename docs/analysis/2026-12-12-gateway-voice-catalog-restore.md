# 网关逐型号音色目录还原与默认闸行为判据

- 日期：2026-12-12
- 工作区快照：`HEAD 90bd0452bc30a3e7cffbb20addacd18253550eae`（`2026-12-12 12:38:06 +0800`）
- 任务性质：只读分析。未修改源码、探针、模板、依赖；未写 `data/studio.db`；未 commit。
- 结论口径：**kit 1.1.0 是本地可见的最后一份仍包含网关逐型号目录的源码快照**；kit 2.2.0 是当前依赖。1.1.0 取自 pnpm store 的解包源码，`package.json` 版本号为 `1.1.0`，不是 Git tag clone，但可直接读取、可直接执行验证。

## 0. 结论摘要

1. 断裂点不是键名归一，也不是启动迁移：`siliconflow_audio` / `pollinations_audio` 已被归一/迁移为 `openai_audio`，实例的 `model` 与 `extra.voice` 原样保留；kit 2.2.0 只是在 `openai_audio` 键下只剩 OpenAI 六音色，并且把网关键与逐型号 profile 一并删除了。
2. 1.1.0 确实包含被删的网关目录：`siliconflow_audio` 的 CosyVoice2 八字色、`pollinations_audio` 的 qwen 十二音色、以及 `elevenlabs/*` / `hexgrad/*` 文本型条目。0.6.0 与 1.1.0 的差异已逐项核对（见 §2.5）；0.6.0 注释里的“26/36”与源码数组实际数量不一致，不能拿注释当数据。
3. 当前生产库有 7 条 `service_type=audio` 行，其中 6 条配音、1 条转写。被 2.2.0 误伤最明确的是 id=3 的 `FunAudioLLM/CosyVoice2-0.5B:alex`（显式值被 `checkExplicitVoice` 拒绝）；id=7 的 `alloy` 则是相反方向的假放行，必须当作数据修正项，不能当成合法候选。
4. 默认闸的核心判据应钉成：**已知非 OpenAI 音色体系的模型，永远不得拿到 `alloy`；`ack_default` 是“同意使用该模型的有效默认声线”，不是“绕过音色体系兼容性”的万能通行证。** 当前 2.2.0 下，实例声线未对齐时 `ack_default=true` 会直接放行，这是需要改的行为。
5. `match-day-brief` 在当前快照的默认实例（id=32 百炼 qwen-audio）下，女主人设仍能注入女声 `longanhuan_v3.1`；只有实例偏好切到 `openai_audio`（即 id=3 网关 CosyVoice2）时，2.2.0 才会退化为“女主人设 + 实例男声 alex + 需确认”。Pollinations qwen 十二音色本身没有性别标注，即使目录恢复也不能自动推导女声。

## 1. 证据快照与文件别名

| 别名 | 路径 | 版本 | 用途 |
|---|---|---|---|
| `K0.6` | `dist-portable/百工工作室-便携版/apps/server/node_modules/@agencys/ai-provider-kit/src/catalog/extra-params.ts` | 0.6.0 | 便携版离线快照，仅作差异参照 |
| `K1.1` | `node_modules/.pnpm/@agencys+ai-provider-kit@gi_e199d3d3150c14f620b15c0e22351a1a/node_modules/@agencys/ai-provider-kit/src/catalog/extra-params.ts` | 1.1.0 | 删除前最后本地快照，本清单的主真源 |
| `K2.2` | `node_modules/.pnpm/@agencys+ai-provider-kit@gi_2be04b3c7fab1563303752862d224105/node_modules/@agencys/ai-provider-kit/src/catalog/extra-params.ts` | 2.2.0 | 当前依赖，用于确认删除了什么 |

宿主消费点：

| 宿主文件 | 作用 |
|---|---|
| `apps/server/src/adapters/provider.ts:30-44` | `LEGACY_PROVIDER_KEY_ALIASES`：`siliconflow_audio` / `pollinations_audio` → `openai_audio` |
| `apps/server/src/db/seed.ts:287-341` | 启动迁移：改 `provider_key`、补 `baseUrl`、搬密钥、改 `voice_clones.provider_key`；**不改 `model`、不改 `extra.voice`** |
| `apps/server/src/services/voice-effective.ts:157-174` | 候选目录：型号级 profile 优先、跨语音键查找、provider 级兜底 |
| `apps/server/src/services/voice-effective.ts:414-435` | `checkExplicitVoice`：显式声线对照候选核验 |
| `apps/server/src/services/voice-effective.ts:445-497` | `assertLaunchVoice`：启动闸 |
| `apps/server/src/services/tts.ts:57-76` | 配音端点解析；`extra.voice` 进入 `AudioEndpoint` |
| `apps/server/src/pipeline/actions/tts.ts:408-455` | 执行侧八级声线链；末级硬编码 `'alloy'` |
| `apps/server/src/routes/api-configs.ts:268-277` | 设置页扩展参数 schema 的单一出口，直接调用 kit `resolveExtraSchema` |

## 2. 目录还原清单（以 K1.1 为准）

### 2.1 网关 `siliconflow_audio`：`FunAudioLLM/CosyVoice2-0.5B`

- 匹配规则：`/^FunAudioLLM\/CosyVoice2-0.5B/i`（`K1.1:204-207`）。
- 存库形态：`{model}:` + 音色名；`composeVoice` 在解析时把 `{model}` 替换成实例实际模型（`K1.1:115-118`、`K1.1:208-212`）。
- 默认：`{model}:alex`（`K1.1:212`）。
- 性别来自 label 中的“男声/女声”；`parseVoiceGender` 同时看 label 与 value（`apps/server/src/services/voice-effective.ts:116-121`）。

| # | 存库令牌（模型 = FunAudioLLM/CosyVoice2-0.5B） | 标签 | 性别 | 默认 | 拼接规则 |
|---|---|---|---|---|---|
| 1 | `FunAudioLLM/CosyVoice2-0.5B:alex` | alex（沉稳男声） | male | 是 | `{model}:alex` |
| 2 | `FunAudioLLM/CosyVoice2-0.5B:benjamin` | benjamin（低沉男声） | male | 否 | `{model}:benjamin` |
| 3 | `FunAudioLLM/CosyVoice2-0.5B:charles` | charles（磁性男声） | male | 否 | `{model}:charles` |
| 4 | `FunAudioLLM/CosyVoice2-0.5B:david` | david（欢快男声） | male | 否 | `{model}:david` |
| 5 | `FunAudioLLM/CosyVoice2-0.5B:anna` | anna（沉稳女声） | female | 否 | `{model}:anna` |
| 6 | `FunAudioLLM/CosyVoice2-0.5B:bella` | bella（激情女声） | female | 否 | `{model}:bella` |
| 7 | `FunAudioLLM/CosyVoice2-0.5B:claire` | claire（温柔女声） | female | 否 | `{model}:claire` |
| 8 | `FunAudioLLM/CosyVoice2-0.5B:diana` | diana（欢快女声） | female | 否 | `{model}:diana` |

证据：token 与标签 `K1.1:208-211`；默认 `K1.1:212`；拼接 `K1.1:115-118`；provider 级文本条目（无默认）`K1.1:81-84`。

### 2.2 网关 `pollinations_audio`：`qwen/*`

- 匹配规则：`/^qwen\//i`（`K1.1:217-220`）。
- 存库形态：直接存音色令牌，**不加 `{model}:` 前缀**；`K1.1:227` 明确“SiliconFlow 风「模型:音色」会被拒（400 Invalid voice）”。
- 默认：`longanhuan_v3.6`（`K1.1:226`）。
- 性别：12 个候选的 label 与 value 都等于令牌本身，没有“男声/女声”标注；`parseVoiceGender` 返回 `null`。**不得从名字猜性别。**

| # | 令牌 | 性别 | 默认 |
|---|---|---|---|
| 1 | `loongeva_v3.6` | null | 否 |
| 2 | `loongjohn` | null | 否 |
| 3 | `loongmary` | null | 否 |
| 4 | `longanfengyue` | null | 否 |
| 5 | `longanyuanfei` | null | 否 |
| 6 | `longanlingxi` | null | 否 |
| 7 | `longanxiaoxin` | null | 否 |
| 8 | `longanhuan_v3.6` | null | 是 |
| 9 | `longjielidou_v3.6` | null | 否 |
| 10 | `longpaopao_v3.6` | null | 否 |
| 11 | `longhuohuo_v3.6` | null | 否 |
| 12 | `longchuanshu_v3.6` | null | 否 |

证据：`K1.1:219-227`。Provider 级枚举另有 OpenAI 六音色、默认 `alloy`（`K1.1:63`），但 qwen 型号命中 profile 后，profile 优先，不回落该六音色。

### 2.3 网关文本型条目

| 匹配 | 类型 | 默认 | 说明与证据 |
|---|---|---|---|
| `elevenlabs/*` | text | 无 | 独立 voice 体系，枚举未核实，须显式填写；`K1.1:229` |
| `hexgrad/*` | text | 无 | Kokoro 音色集未核实，须显式填写；`K1.1:230` |
| `siliconflow_audio` 未命中 CosyVoice2 型号 | text | 无 | provider 级文本条目，无通用默认；`K1.1:81-84` |

文本型条目在宿主侧的语义是：`resolveVoiceSchema` 只给文本框，不给候选；`checkExplicitVoice` 在 `candidates.length === 0` 时放行（`apps/server/src/services/voice-effective.ts:459-464`），但默认解析必须得到空值，不能拿 `alloy` 补位。

### 2.4 2.2.0 仍保留、无需本仓重建的目录

以下目录在 K2.2 中仍存在；本仓自建目录不应复制它们，避免双真源漂移：

| 供应商 / 型号 | 数量 | 默认 | 证据 |
|---|---|---|---|
| `aliyun_bailian_tts` / `qwen-audio-*` | 1（`longanhuan_v3.6`，女声） | `longanhuan_v3.6` | `K2.2:48-50`、`K2.2:142-147` |
| `aliyun_bailian_tts` / `qwen3-tts-instruct-flash*` | 24 | `Cherry` | `K2.2:129-156` |
| `aliyun_bailian_tts` / `qwen3-tts-flash*` | 47 | `Cherry` | `K2.2:111-123`、`K2.2:158-165` |
| `aliyun_bailian_tts` / `qwen3-tts`、`qwen3-tts-h4` | 47 | `Cherry` | `K2.2:166-173` |
| `openai_audio` / `gpt-4o*tts` | 11 | `alloy` | `K2.2:177-185` |
| `openai_audio` / `tts-1*` | 9 | `alloy` | `K2.2:186-192` |
| `volcengine_audio` | 4（2 女 2 男） | `zh_female_vv_uranus_bigtts` | `K2.2:65-75` |
| `minimax_audio` | text | `male-qn-qingse` | `K2.2:80-84` |
| `google_audio` | text | `Kore` | `K2.2:85-89` |

K2.2 的 `listAudioProviderKeys()` 实测只返回 `aliyun_bailian_tts,google_audio,minimax_audio,openai_audio,volcengine_audio`（`K2.2:200-202`；本次实跑输出一致）。K1.1 的同一函数返回 7 个键，包含 `pollinations_audio`、`siliconflow_audio`（`K1.1:239-241`；实跑一致）。

### 2.5 0.6.0 与 1.1.0 的差异（把“是否 1.1.0 也有”逐项钉死）

| 项 | K0.6 | K1.1 | 结论 |
|---|---|---|---|
| 网关键是否存在 | 有 `siliconflow_audio`、`pollinations_audio` | 有 | 1.1.0 确实仍有网关目录，不是“0.6 独有” |
| CosyVoice2 八字色 | 8，默认 `{model}:alex`（`K0.6:178-189`） | 8，默认 `{model}:alex`（`K1.1:204-215`） | 完全一致 |
| `pollinations_audio` provider 级枚举 | 7 项，含 `Cherry`，默认 `alloy`（`K0.6:58`） | 6 项，无 `Cherry`，默认 `alloy`（`K1.1:63`） | `Cherry` 是 0.6 独有；1.1 已删除 |
| `pollinations_audio` / `qwen/*` | 4 项：`alloy,Cherry,echo,nova`，默认 `alloy`（`K0.6:191-198`） | 12 项 CosyVoice 令牌，默认 `longanhuan_v3.6`（`K1.1:217-228`） | **实质不同**；0.6 的 qwen 形态是旧口径，不能拿来还原当前实例 |
| `qwen3-tts-instruct-flash` | 注释写 26，数组实际 24（`K0.6:126-138`） | 24（`K1.1:139-145`、`K1.1:159-167`） | 实际数据一致；0.6 注释数字不可用 |
| `qwen3-tts-flash` | 注释写 36，数组实际 47（`K0.6:140-157`） | 47（`K1.1:120-133`、`K1.1:168-175`） | 实际数据一致；0.6 注释数字不可用 |
| `qwen3-tts` / `qwen3-tts-h4` | 无该 profile | 有，47，默认 `Cherry`（`K1.1:176-183`） | 1.1 新增；与网关还原无关，但说明 0.6 不是 1.1 的等价替代 |
| `qwen-audio-*` | 1（`longanhuan_v3.6`） | 1（`longanhuan_v3.6`） | 一致 |
| `composeVoice` | 有（`K0.6:109-111`） | 有（`K1.1:115-118`） | 2.2 已删除 |

关于“0.6.0 有、1.1.0 不确定”的项：

- `pollinations_audio` provider 级 `Cherry`：已确认 1.1.0 **没有**。
- `pollinations_audio` qwen 四令牌（`alloy/Cherry/echo/nova`）：已确认 1.1.0 **改为** 十二 CosyVoice 令牌。
- `qwen3-tts-instruct-flash` 的“26”和 `qwen3-tts-flash` 的“36”：不是 0.6 的实际数组数量；两版实际分别为 24、47。此处以源码数组为准，注释不作为恢复依据。
- 中间版本 1.2–2.1 本地没有源码快照，**无法判定删除发生在哪一个中间版本**；只能确定“1.1.0 有、2.2.0 无”。这一点不影响本仓自建目录，但发布说明不应声称“2.2.0 刚刚删除”。

实测（tsx）对照：

- K2.2：`resolveExtraSchema('openai_audio','audio','FunAudioLLM/CosyVoice2-0.5B')` → 6 个 OpenAI 音色，默认 `alloy`；`resolveExtraSchema('openai_audio','audio','qwen/qwen3-tts-flash')` → 同样 6 个，默认 `alloy`；`resolveExtraSchema('siliconflow_audio',...)` / `resolveExtraSchema('pollinations_audio',...)` → 连 `voice` 字段都没有。
- K1.1：`resolveExtraSchema('siliconflow_audio','audio','FunAudioLLM/CosyVoice2-0.5B')` → 8 个带 `{model}:` 前缀的候选，默认 `FunAudioLLM/CosyVoice2-0.5B:alex`；`resolveExtraSchema('pollinations_audio','audio','qwen/qwen3-tts-flash')` → 12 个候选，默认 `longanhuan_v3.6`。
- K1.1 直接用 `openai_audio` 键查 CosyVoice2/qwen 仍只有 6 个 OpenAI 音色。**所以宿主不能只修 kit 键名；必须在 `openai_audio` 键下按 model 命中网关目录，或跨键查找时把宿主目录纳入。**

## 3. 当前生产实例需求（真实库只读）

查询方式：在 `apps/server` 目录下 `require('@libsql/client')`，连接 `file:../../data/studio.db`，只执行参数绑定 SELECT；未写库、未改库、未触碰其他副本。查询结果 `AUDIO_COUNT=7`。

| id | 名称 | provider_key | base_url | model | extra.voice | priority / default / active | 配音判定 | 需要的声线 |
|---|---|---|---|---|---|---|---|---|
| 3 | SiliconFlow | `openai_audio` | `https://api.siliconflow.cn/v1` | `FunAudioLLM/CosyVoice2-0.5B` | `FunAudioLLM/CosyVoice2-0.5B:alex` | 0 / 0 / 1 | 配音 | 必须接受 CosyVoice2 八令牌，至少 `:alex`；女性注入需要 4 个女声 |
| 7 | Pollinations | `openai_audio` | `https://gen.pollinations.ai/v1` | `qwen/qwen3-tts-flash` | `alloy` | 0 / 0 / 1 | 配音 | 需要 12 个 qwen 令牌；**`alloy` 不是 1.1.0 的 qwen 候选，属于错误存值，不能当合法候选** |
| 32 | 千问 | `aliyun_bailian_tts` | null | `qwen-audio-3.1-tts-flash` | `longanhuan_v3.1` | 5 / 1 / 1 | 配音（当前默认） | 需要 `longanhuan_v3.6` 目录 + 宿主同族对齐 v3.1；当前 `resolveEffectiveVoice` 已把 v3.1 以 female 并入候选 |
| 37 | MiniMax | `minimax_audio` | null | `speech-2.8-turbo` | `male-qn-qingse` | 0 / 0 / 1 | 配音 | 自由文本，无枚举；默认 `male-qn-qingse` |
| 39 | Pollinations | `openai_audio` | `https://gen.pollinations.ai/v1` | `whisper-1` | `alloy` | 0 / 0 / 1 | **转写，不是配音** | 无配音声线要求；`classifyAudioRow` 先命中 ASR 型号正则（`apps/server/src/adapters/audio-select.ts:63`、`:88-99`） |
| 43 | 豆包 | `volcengine_audio` | null | `seed-audio-1.0` | `zh_female_vv_uranus_bigtts` | 0 / 0 / 1 | 配音 | 火山 4 个常用音色，当前值在列 |
| 44 | 方舟 | `volcengine_audio` | null | `seed-audio-1.0` | `zh_female_vv_uranus_bigtts` | 0 / 0 / 1 | 配音 | 同 id 43 |

当前实例选择实测：

- `pickDubbingInstance()`（无 provider 偏好）→ `id=32` 百炼 qwen-audio，`voice=longanhuan_v3.1`。
- `pickDubbingInstance('openai_audio')` → `id=3` CosyVoice2，`voice=:alex`。
- `pickDubbingInstance('aliyun_bailian_tts')` → 仍 `id=32`。
- 排序规则：`is_default desc, priority asc, id asc`（`apps/server/src/adapters/audio-select.ts:102-128`）；id 39 被 ASR 型号过滤排除。

逐行 `checkExplicitVoice` 实测（把实例当前 `extra.voice` 当显式值、用当前 2.2.0 候选核验）：

| id | 当前候选数 | 当前结果 | 目标结果 |
|---|---|---|---|
| 3 | 6（OpenAI，无性别） | **拒绝** `:alex`，列出 alloy/echo/... | 恢复后 8 个候选，放行 `:alex`；女性注入从 4 个女声中取 |
| 7 | 6（OpenAI，无性别） | **放行** `alloy` | 恢复后 12 个 qwen 候选，拒绝 `alloy`；需把实例值改为 12 个之一（数据修正，需授权） |
| 32 | 1（`longanhuan_v3.6`，female） | 原始候选会拒绝 v3.1；实际 `resolveEffectiveVoice` 同族对齐后候选变为 `v3.6 + v3.1`，放行 | 保持同族对齐，不把 v3.1 误拒；不把 v3.6 硬换成实例值 |
| 37 | 0 | 放行（自由文本） | 保持放行；无枚举不判 |
| 39 | — | 不进入配音池 | 保持 ASR 排除 |
| 43/44 | 4（火山） | 放行 | 保持放行；当前值在列 |

### 3.1 “不得误拒”的最小集合与一个例外

不得误拒的现有显式值：

- id 3：CosyVoice2 八令牌全部，尤其 `FunAudioLLM/CosyVoice2-0.5B:alex`；恢复后 `checkExplicitVoice` 必须放行。
- id 32：`longanhuan_v3.1`；由宿主同族对齐放行（`apps/server/src/services/voice-effective.ts:343-354`），不是把它硬塞进 kit 目录。
- id 37：`male-qn-qingse`；候选为空，放行。
- id 43/44：`zh_female_vv_uranus_bigtts`；火山候选含该值，放行。

例外（不是“误拒”，而是必须纠正的假放行）：

- id 7 的 `alloy`。1.1.0 的 qwen profile 没有 `alloy`，且明确说明 `模型:音色` 会被 400；把 `alloy` 纳入 qwen 候选等于把“非 OpenAI 音色体系拿到 alloy”的事故固化。正确做法是：门禁拒绝，并按授权把实例值改为 `longanhuan_v3.6` 或其余 11 个之一；在数据修正前，不得为了让旧值通过而放宽目录。
- 若产品坚持“现有显式值永不拒绝”，则 id 7 必须作为显式数据迁移项处理，而不是作为目录成员处理。这两条不能同时成立。

## 4. 默认闸行为判据

### 4.1 先分清三个面

| 面 | 入口 | 当前错误码 | 职责 |
|---|---|---|---|
| 默认解析 | kit `defaultVoice` / `resolveTtsVoice`，宿主等价实现 | 无错误码；返回空或 `issue` | 给定 provider/model/已配置值，决定“有没有可用默认” |
| 启动闸 | `assertLaunchVoice`（直启/批量/评测共用） | `voice_required`（400，`routes/runs.ts:87-89`、`run-create.ts:126-128`、`batch.ts:69-72`） | 没有明确声线凭证时，不允许静默使用平台默认 |
| 轻松创作预检 | `preflight.ts:89-98` | `missing_voice` / `voice_incompatible`（422） | 立项/预检阶段就要求实例能给出有效声线 |

推荐语义拆分（待决 D1）：

- **`missing_voice`**：没有任何可用声线——无显式值、无性别注入、模型也没有自身目录默认。此时必须让用户去配置实例，不能拿 `alloy` 补位。
- **`voice_required`**：模型有有效默认，但当前是 instance/unset 档，用户尚未显式选择或确认。保留现有启动闸码，消息里说明“默认声线是 X，请确认或显式选择”。
- **`voice_incompatible`**：显式值或实例值与已知音色体系不兼容（如 qwen 收到 `alloy`）。轻松创作预检已有该码；启动闸目前统一成 `voice_required`，是否新增/复用该码需要契约决定。

### 4.2 默认解析判据

记 `D(provider, model, configured)` 为默认解析结果（`voice` 或 ∅）。已配置值非空时永远优先，不做替换；替换只发生在“没有已配置值”时。

| # | provider / model | configured | 期望 D | 依据 |
|---|---|---|---|---|
| D1 | `openai_audio` / `FunAudioLLM/CosyVoice2-0.5B` | 空 | `FunAudioLLM/CosyVoice2-0.5B:alex` | K1.1 默认；**不得是 `alloy`** |
| D2 | `openai_audio` / `qwen/qwen3-tts-flash` | 空 | `longanhuan_v3.6` | K1.1 qwen profile 默认；**不得是 `alloy`** |
| D3 | `pollinations_audio` / `qwen/*` | 空 | `longanhuan_v3.6` | 同 D2；宿主即使把键归一成 openai_audio，也必须按 model 命中 |
| D4 | `siliconflow_audio` / `FunAudioLLM/CosyVoice2-0.5B` | 空 | `FunAudioLLM/CosyVoice2-0.5B:alex` | K1.1 profile 默认 |
| D5 | `aliyun_bailian_tts` / `qwen-audio-*` | 空 | `longanhuan_v3.6` | K2.2 仍保留；female |
| D6 | `aliyun_bailian_tts` / `qwen3-tts-*` | 空 | `Cherry` | K2.2 仍保留 |
| D7 | `openai_audio` / `tts-1*` | 空 | `alloy` | OpenAI 体系，合法 |
| D8 | `openai_audio` / `gpt-4o*tts` | 空 | `alloy` | OpenAI 体系，合法 |
| D9 | `openai_audio` / 未知型号 | 空 | ∅（`missing_voice`） | 不能把未知用途当 OpenAI；不能补 `alloy` |
| D10 | `openai_audio` / `elevenlabs/*`、`hexgrad/*` | 空 | ∅（`missing_voice`） | 文本型、无默认（K1.1:229-230） |
| D11 | 任意 provider / 未知型号 + `audio_caps` 含 `tts` | 空 | ∅（`missing_voice`） | 能力声明只决定“它是配音实例”，不等于有音色目录 |
| D12 | `minimax_audio` / `speech-*` | 空 | `male-qn-qingse` | K2.2 文本默认 |
| D13 | `google_audio` | 空 | `Kore` | K2.2 文本默认 |
| D14 | `volcengine_audio` / `seed-audio-*` | 空 | `zh_female_vv_uranus_bigtts` | K2.2 枚举默认 |

当前 2.2.0 实测违例：

- `D1` 实际返回 `alloy`（`defaultVoice('openai_audio','FunAudioLLM/CosyVoice2-0.5B')`）。
- `D2` 实际返回 `alloy`（`defaultVoice('openai_audio','qwen/qwen3-tts-flash')`）。
- `D3` 在 provider 键被归一后，宿主 `voiceCandidatesInfo` 只能拿到 6 个 OpenAI 音色，`defaultVoice` 同样 `alloy`。
- `resolveTtsVoice('openai_audio', <两个网关模型>, undefined)` 实测均返回 `{voice:'alloy', issue:null}`。

### 4.3 显式声线核验判据

记 `C(value, candidates)` 为 `checkExplicitVoice` 结果（pass / reject）。

| # | 输入 | 期望 C | 依据 |
|---|---|---|---|
| C1 | 非 ASCII 值（如 `女声anna`） | reject，说明非 ASCII | 宿主 `voice-effective.ts:417-419` |
| C2 | `clone:` 引用不存在/未就绪/语法非法 | reject，指向音色库 | `voice-effective.ts:420-428` |
| C3 | 候选非空，值不在候选 | reject，列出候选 | `voice-effective.ts:429-433` |
| C4 | 候选为空（自由文本供应商） | pass | `voice-effective.ts:459-464` |
| C5 | 值在候选（如恢复后的 `:alex`） | pass | 同上 |
| C6 | `qwen/*` + `alloy` | reject | 恢复后 12 个 qwen 候选不含 `alloy`；不得假放行 |
| C7 | `FunAudioLLM/CosyVoice2-0.5B` + `:alex` | pass | 恢复后 8 个候选含 `:alex`；当前 2.2.0 会误拒 |
| C8 | 百炼 qwen-audio + `longanhuan_v3.1` | pass | 实际 `resolveEffectiveVoice` 同族对齐后候选含 v3.1；原始 `voiceCandidatesInfo` 只有 v3.6 |
| C9 | `minimax_audio` + 任意非空文本 | pass | 候选为空，无对照真源 |

### 4.4 启动闸与 `ack_default` 判据

记 `G(...)` 为 `assertLaunchVoice` 结果（inject / reject）。以下判据中，`ack` 只表示“同意使用当前模型的有效默认声线”，不表示“同意把任何令牌发给任何模型”。

| # | 输入 | 期望 G | 依据/说明 |
|---|---|---|---|
| G1 | 模板无 TTS 步骤 | pass | `voice-effective.ts:458` |
| G2 | 显式来源（step/run/project/template） | 走 C；C 通过则 pass，C 拒绝则 reject | `voice-effective.ts:459-461` |
| G3 | `_params` 非法形态 | 闸让位，交给建 run 的 `bad_params` | `voice-effective.ts:462-467` |
| G4 | 有效 `genderVoice` | inject 该值 | `voice-effective.ts:468` |
| G5 | 配音池空（全是 ASR/unknown） | reject，说明逐行成因 | `voice-effective.ts:469-471`、`audio-select.ts:128-146` |
| G6 | 实例声线是破克隆引用 | reject，即使 ack | `voice-effective.ts:472-484` |
| G7 | 无显式、无性别注入、无 ack，但实例有有效默认 | reject `voice_required`，消息给出默认值 | `voice-effective.ts:485-496`；当前行为 |
| G8 | 无显式、无性别注入、`ack=true`，实例声线是模型目录内的有效值 | pass；执行使用该实例值 | 当前 `voice-effective.ts:485-486`；这是“确认使用默认”的合法场景 |
| G9 | 无显式、无性别注入、`ack=true`，实例声线是模型目录外的值（如 qwen 的 `alloy`、Cosy 的 `alloy`） | **reject** | **当前 2.2.0 会 pass**；必须新增“ack 不放行未对齐值”的判据 |
| G10 | 实例声线为空、模型有目录默认、`ack=true` | inject 该模型默认；无默认则 `missing_voice` | 当前会落到执行链 `'alloy'`；必须改为模型默认或响亮失败 |
| G11 | 实例声线为空、模型无目录默认、`ack=true` | reject `missing_voice` | 不能拿 `alloy` 当“平台默认” |
| G12 | 未知型号 + `audio_caps` tts、实例声线为空 | reject `missing_voice` | 能力声明不等于音色目录 |
| G13 | 女主人设 + CosyVoice2 八候选 + 实例 `:alex` | inject `anna`（或首个女声） | 优先按性别注入，不沿用实例男声；`deriveGenderVoice` 见 `voice-effective.ts:216-229` |
| G14 | 女主人设 + qwen 十二候选（无性别标注） | 不注入；无 ack 时 `voice_required`，ack 时只能使用有效 qwen 默认或显式值 | `deriveGenderVoice` 无性别返回 null；不得猜 |
| G15 | 实例 `alloy`、模型 `tts-1`、`ack=true` | pass | `alloy` 是 OpenAI 体系合法值 |

**钉死反例（必须成为探针断言）**：

1. `D/openai_audio/CosyVoice2` 不得返回 `alloy`；必须是 `:alex`。
2. `D/openai_audio/qwen` 不得返回 `alloy`；必须是 `longanhuan_v3.6`。
3. `C(qwen, 'alloy')` 不得 pass；必须 reject。
4. `C(CosyVoice2, ':alex')` 不得 reject；必须 pass。
5. `G(实例 alloy + qwen + ack=true)` 不得 pass；必须 reject。
6. `G(实例空 + CosyVoice2 + ack=true)` 不得让执行链落到 `alloy`；必须注入 `:alex` 或以 `missing_voice` 拒绝。
7. 执行侧 `resolveVoiceChain` 末级 `'alloy'`（`pipeline/actions/tts.ts:454`）不得成为已知非 OpenAI 模型的最终下发值；`body.voice = opts.voice ?? 'alloy'`（`services/tts.ts:153-154`）同理。

### 4.5 当前 2.2.0 的实测反例

- 实例 `openai_audio/CosyVoice2`，女主人设，无 ack：`genderVoice=null`、`needsAck=true`、`genderBlocked='unaligned'`；`assertLaunchVoice` 返回 `voice_required`。
- 同一实例，`ack=true`：`assertLaunchVoice` 返回 `{inject:null,error:null}`；执行链会取 `instanceVoice=:alex`，即女主人设播出男声。这是“确认通道绕过未对齐值”的直接证据。
- 实例 `openai_audio/qwen` + `alloy`：候选 6 个 OpenAI 音色，`checkExplicitVoice` 返回 `null`（放行）；执行链会把 `alloy` 发给 qwen 端点。这是“非 OpenAI 模型拿到 alloy”的直接证据。
- 实例 `openai_audio/CosyVoice2` + 显式 `:alex`：候选 6 个 OpenAI 音色，`checkExplicitVoice` 返回“不在候选内”的拒绝；这是“合法网关声线被误拒”的直接证据。

## 5. `match-day-brief` 的“女主人设 → 女声”条件

### 5.1 四个条件必须同时成立

| 条件 | 内容 | 证据 |
|---|---|---|
| C1 人设性别 | 模板输入 `character_name` 默认 `主播`；按名命中角色实体，且 `meta.gender=female` | `workspace/templates/match-day-brief.yaml:40-44`；`character.ts:23-40`（全局行 + 项目行，项目覆盖）；`voice-effective.ts:256-270` 读 `meta.gender` |
| C2 候选含女声 | 选中实例的模型目录至少有一个 `gender=female` 的候选 | `deriveGenderVoice` 只筛带性别候选（`voice-effective.ts:216-229`）；CosyVoice2 4 女（K1.1:209-210）；qwen 12 无性别（K1.1:222-225）；百炼 qwen-audio v3.6 female（K2.2:49-50）；火山 2 女（K2.2:69-72） |
| C3 闸可注入 | `source` 为 `instance`/`unset`（`fallback=true`），且实例声线在候选内或与候选同族对齐（`injectUsable=true`），`genderVoice` 非空 | `voice-effective.ts:339-369`；同族对齐 `:343-354` |
| C4 执行侧接收 | `applyGateVoiceInjection` 把 `genderVoice` 写入 `_params.audio.voice`；执行链 run 级优先于 instance | `voice-effective.ts:504-508`；`pipeline/actions/tts.ts:218-227`、`:436-454` |

四个条件缺一不可。当前 DB 角色：项目 86 `赛事预测` 无项目角色；全局角色 id=113 `主播`，`meta={"gender":"female"}`。`loadEntityIndex` 全局先入、项目后入，项目同名覆盖；因此 `character_name=主播` 能命中 id=113。

### 5.2 当前快照实测

用真实模板 `match-day-brief` + 项目 86 + 输入 `{character_name:'主播'}`，只读调用 `resolveEffectiveVoice`：

- 默认实例（无 provider 偏好）：`id=32` 百炼 `qwen-audio-3.1-tts-flash`，候选 `longanhuan_v3.6:female` + 同族对齐 `longanhuan_v3.1:female`，`genderVoice=longanhuan_v3.1`，`needsAck=false`，`genderBlocked=null`。**当前默认路径能出女声。**
- `_params.audio.provider='openai_audio'`：`id=3` CosyVoice2，候选 6 个 OpenAI 音色（全无性别），`genderVoice=null`，`needsAck=true`，`genderBlocked='unaligned'`。**这是 2.2.0 的断裂形态。**
- 同一网关偏好 + `ack_default=true`：`assertLaunchVoice` 返回 pass（无注入）；执行链取实例 `:alex`，即男声。**这是“女主人设 + 男声”的直接路径。**
- 若 id=3 不可用、选中 id=7 qwen：当前候选 6 个 OpenAI 音色，`alloy`；恢复 1.1.0 后候选 12 个 qwen 音色，但**仍无性别标注**，`deriveGenderVoice` 返回 null，`genderBlocked='no_gendered'`。因此 qwen 不能承诺“自动女声”，只能显式指定 12 个之一或 ack 使用有效默认。

### 5.3 2.2.0 下哪些条件断裂

| 条件 | 默认百炼 id=32 | 网关 CosyVoice2 id=3 | 网关 qwen id=7 |
|---|---|---|---|
| C1 人设性别 | 成立（全局 113 female） | 成立 | 成立 |
| C2 候选含女声 | 成立（v3.6 female） | **断裂**：6 个 OpenAI 候选无性别 | **断裂**：6 个 OpenAI 候选无性别；即使恢复 12 个 qwen 也无性别 |
| C3 闸可注入 | 成立（v3.1 同族对齐） | **断裂**：`:alex` 不在 6 候选、无同族 → `unaligned` | 若实例 `alloy`：在 6 候选中，但无性别 → `no_gendered`；恢复后 `alloy` 不在 12 候选 → `unaligned` |
| C4 执行侧接收 | 成立（注入 v3.1） | 不成立（无注入；ack 后取 alex） | 不成立（无注入；ack 后取 alloy） |

补充：`match-day-brief` 模板本身没有音频默认、没有给 TTS 步骤钉声线（`workspace/templates/match-day-brief.yaml:87-95`、`:170-176`），台词提示词也只输出 `id/text/est_ms/pause_after_ms`，没有 `speaker` 或 `voice_hint`（`workspace/prompts/match-lines.md:13-24`）。因此模板层没有“逐句声线”救援通道；只能靠启动闸注入、项目设置或实例默认。

## 6. 本仓自建目录真源的硬性要求

以下不是实现方案，而是验收面；只要有一条不满足，2.2.0 的断裂就会以另一种形式复现。

1. **按 model 命中，不以 providerKey 为唯一入口。** DB 中网关行的 `provider_key` 已是 `openai_audio`；目录必须能在 `openai_audio` + `FunAudioLLM/CosyVoice2-0.5B` / `qwen/*` 上命中，不能要求键仍是 `siliconflow_audio` / `pollinations_audio`。
2. **覆盖三个消费面。** 候选展示（`voiceCandidatesInfo`，`voice-effective.ts:157-174`）、设置页 schema（`routes/api-configs.ts:268-277`）、默认解析/启动闸（`voice-effective.ts` 与 `preflight.ts:89-98`）。只修候选，设置页仍显示 6 个 OpenAI 音色；只修设置页，启动闸仍误拒。
3. **保留性别标注。** CosyVoice2 八令牌的 label 必须保留“男声/女声”，否则 `parseVoiceGender` 无法推导；qwen 十二令牌没有性别标注，必须保持 null，禁止按名字猜。
4. **保留 `{model}:` 拼接语义。** CosyVoice2 存模板 `{model}:<voice>`，解析时用实际 model 替换；不要预拼死一个固定前缀，也不要在 qwen 上加前缀（会被 400）。
5. **默认值必须是模型级。** CosyVoice2 → `:alex`；qwen → `longanhuan_v3.6`；不得回落到 `openai_audio` 的 provider 级 `alloy`。
6. **不复制 2.2.0 仍保留的目录。** 百炼、OpenAI、火山、MiniMax、Gemini 继续由 kit 提供；宿主目录只补被删的网关型号，避免双真源漂移。
7. **`ack_default` 不得绕过兼容性。** 这是 §4.4 G9/G10 的硬要求；否则“非 OpenAI 模型拿到 alloy”仍可经用户勾选确认复活。
8. **执行链末级兜底不得是全局 `alloy`。** 对已知非 OpenAI 模型，末级应使用模型目录默认，或以可读错误终止；`pipeline/actions/tts.ts:454` 与 `services/tts.ts:153-154` 是当前两个落点。

## 7. 待决事项与建议默认

| 编号 | 事项 | 建议默认 | 影响 |
|---|---|---|---|
| D1 | `missing_voice` 与 `voice_required` 的边界 | 默认解析层用 `missing_voice`；启动闸保留 `voice_required`，消息里说明默认值；若产品要求统一码，需同步改探针与客户端契约 | 不改变现有 API 码可降低回归；统一码更直观但会触碰 `probe:voice-effective` 等断言 |
| D2 | id=7 的 `alloy` 存值 | 视为数据修正项；授权后改为 `longanhuan_v3.6` 或 12 个之一；修正前门禁拒绝，不放宽目录 | 否则“现有值不误拒”与“禁止 alloy”冲突 |
| D3 | qwen 十二音色的性别 | 保持 null；不自动推导女声；需要自动女声时，必须另立“已核实性别映射”决策 | 决定 match-day-brief 在 Pollinations 上能否无人值守 |
| D4 | 设置页 schema 的宿主覆盖 | 在 `api-configs/extra-schema` 出口叠加宿主目录，而不是改 kit | 不改依赖即可让 UI 看到 8/12 |
| D5 | 中间版本删除点 | 不声称“2.2.0 刚删除”；只陈述“1.1.0 有、2.2.0 无”；中间版本本地不可判定 | 发布说明准确性 |

## 8. 验收清单（供后续实现/探针直接引用）

- [ ] `voiceCandidatesInfo('openai_audio','FunAudioLLM/CosyVoice2-0.5B')` → 8 个候选，`modelScoped=true`，其中 4 个 `female`。
- [ ] `voiceCandidatesInfo('openai_audio','qwen/qwen-audio-3.0-tts-flash')` → 12 个候选，`modelScoped=true`，全部 `gender=null`。（12 枚 voices 属 3.0 而非 `qwen/qwen3-tts-flash`，见 §10 勘误）
- [ ] CosyVoice2 默认解析 → `FunAudioLLM/CosyVoice2-0.5B:alex`，**不是** `alloy`。
- [ ] qwen-audio-3.0 默认解析 → `longanhuan_v3.6`，**不是** `alloy`。
- [ ] `checkExplicitVoice` 对 CosyVoice2 `:alex` 放行，对 qwen-audio-3.0 `alloy` 拒绝。
- [ ] 设置页 `GET /api-configs/extra-schema?provider_key=openai_audio&service_type=audio&model=...` 返回 8/12 候选，而不是 6 个 OpenAI 音色。
- [ ] `assertLaunchVoice` 在实例声线未对齐、`ack_default=true` 时拒绝（G9），不再放行。
- [ ] 实例声线为空、模型有目录默认、`ack_default=true` 时注入模型默认（G10），不落到 `alloy`。
- [ ] `match-day-brief` + 默认实例 id=32 + `character_name=主播` → `genderVoice=longanhuan_v3.1`，`needsAck=false`（当前已成立，作为回归）。
- [ ] `match-day-brief` + `audio.provider=openai_audio` + id=3 → 恢复后 `genderVoice` 为 4 个女声之一（如 anna），不再是 alex。
- [ ] `match-day-brief` + id=7 qwen（存库型号 `qwen/qwen3-tts-flash`，§4 表行）→ 恢复后仍 `genderBlocked='no_gendered'`；该 text 形态无枚举候选、无目录默认，声线须显式填写，禁止 `alloy` 补位（12 枚令牌属 `qwen/qwen-audio-3.0-tts-flash`，不属此形态，见 §10 勘误）。
- [ ] `tts-1*` / `gpt-4o*tts` 的 9/11 候选与 `alloy` 默认不变。
- [ ] id=39 `whisper-1` 仍被排除在配音池外。
- [ ] id=37 MiniMax 自由文本、id=43/44 火山四音色不回归。

## 9. 本次取证边界

- 未运行 `probe:ci`、未跑全量门禁；仅用 `tsx` 做了只读函数级验证和参数绑定 SQL 查询。
- 未联网 clone；1.1.0 证据来自本地 pnpm store 解包源码。
- 未修改 `data/studio.db`；未触碰 `_acs-db-salvage-20261212/`；未 commit。
- 取证期间工作区出现了其他进程/会话的未提交改动（`routes/batches.ts`、`routes/projects.ts`、`routes/runs.ts`、`services/run-create.ts`、`services/run-delete.ts` 及部分 web 文件）；本任务未编辑这些文件，只新增本分析文档。引用的 `run-create.ts` 行号已按当前工作区复核为 `126-128`。
- 未验证中间版本 1.2–2.1 的源码；删除点不可判定。
- 未真跑 TTS 出网；执行侧结论来自代码路径（`resolveVoiceChain` 与 `body.voice`）与函数级实测，不冒充音频产物证据。

## 10. 勘误（同日，评审复核后）

- 本档 §2.2 还原的是 kit 1.1.0 源码事实（`/^qwen\//i` 通配 + 12 令牌）。按 2026-12-12 对 Pollinations 在线 models 目录复核：
  声明这 12 个 voices 的是 `qwen/qwen-audio-3.0-tts-flash`；`qwen/qwen3-tts-flash` 的目录条目未声明 voices 字段。
  通配把 3.0 的目录错配给了命名空间内全部型号，宿主目录不得照抄——真源已拆为逐型号锚定登记
  （`src/adapters/gateway-voice-catalog.ts`；退场/停售事实不落进目录名单——目录在调用时按全域真源
  `src/adapters/model-retirement.ts` 精确命中派生，不存在第二份日期事实）。本档正文中的 `qwen/*` 口径仅作 kit 1.1.0 历史快照读。
