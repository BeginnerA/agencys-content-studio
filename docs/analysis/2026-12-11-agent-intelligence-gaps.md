# 模板锁定与智能缺口取证报告

- 日期：2026-12-11
- 仓库：`D:\work\AI\Agent\agencys-content-studio`
- 代码版本：`f17a0a8`（取证时工作区干净）
- 范围：`match-day-brief` 赛事口播模板的启动参数面、配音声线链、角色/性别关联、提示词与参考图入口
- 性质：只读取证。未修改业务代码、配置、模板数据；未 commit / push / 建分支；未对真实库做写操作
- 数据库取证：仅在 `apps/server` 目录下用 `require('@libsql/client')` 执行参数绑定 SELECT

---

## 0. 结论先行

1. **模板确实把“可填面”锁在 `inputs`，把“生成策略”锁在 `defaults`、`steps.params` 与 `prompt_tpl` 所指的提示词文件里。** 运行期真正可改的只有 `_params` 白名单：`image/video/audio/llm` 的少数字段与 `compliance.enabled`。直接启动入口没有自由提示词，也没有“新增模板未声明输入”的通道。
2. **“女主播配男声”不是单一模板字段缺失，而是声线链与角色信息完全脱钩。** 该模板没有声明 `audio` 默认值，也没有把 `voice` 接到配音步；台词提示词不输出 `speaker` / `voice_hint`；角色库没有 `gender`；最终声线落到“全局默认音频实例的 `extra.voice`”。项目 85 的配音资产实测记录为 `voiceSource=instance`、`speaker=null`、`voiceHint=null`、`voice=FunAudioLLM/CosyVoice2-0.5B:alex`。
3. **“女性”只存在于分镜提示词的固定英文外貌块里，不是数据字段，也不参与配音决策。** `match-shots.md` 第 34 行写死 “An East Asian woman in her early 30s…”，而 TTS 侧没有任何性别输入。
4. **参考图入口真实存在且已经接到生成链。** `portrait` → `ref_images` → `buildIdentityRefMap` → 身份锁前缀 → 图片请求；单张底图在单人物期次会自动绑定全部镜头。它只影响“长相”，不影响场景、服装、声线。
5. **提示词驱动只在“轻松创作”Agent 路径存在，且只能填模板声明过的 `inputs`。** 直接启动模板的路径没有意图解析/自动选型；Agent 路径也不能下发 `_params`、不能改 `prompt_tpl`、不能新增输入。
6. **推荐第一刀：把“生效声线”变成启动页可见、可改、可解释的一等事实，并禁止无声地回退到全局默认。** 复用现有 `_params.audio.voice` / `settings.audio.voice` 链，不动 DB；性别→声线的默认映射作为同批需求，但映射来源需先确认。

---

## 1. 取证方法与边界

### 1.1 已完成的取证

- 逐文件阅读模板、Pipeline action、参数合并与校验、启动表单、运行期热调、轻松创作 Agent、角色库、参考图映射相关代码。
- 对 `match-day-brief` 的输入面、默认值、步骤依赖、提示词文件做了逐项核对。
- 对 TTS 声线链做了从模板到 `synthSpeech` 的完整调用链核对。
- 只读查询 `data/studio.db`：
  - `pipeline_runs`：`count=7`，`max(id)=144`；项目 85 无 run 行。
  - 项目 85 的 `assets` 中 `purpose=voice` 的资产（id 1935–1939）记录了实际声线来源。
  - `api_configs` 中 `service_type='audio'` 的实例与 `extra.voice`。
- 仓库当前 HEAD 与工作区状态已记录，便于复核。

### 1.2 未取证 / 需授权或会花钱的项

- **未跑真实生成任务**，因此没有验证“参考图与固定外貌块同时存在时模型实际偏向哪一方”。这需要一次带参考图的出图，会产生模型费用。
- **未验证所有供应商的声线令牌与性别标注**。`extra.voice` 是供应商字符串，代码不解析其性别；需要逐个供应商核对声线枚举。
- **未完整审计批量/排产入口**是否都在创建 run 时逐条读取模板；本次只确认了单 run 创建路径与 Agent 单模板路径。
- **run 行与资产行不一致**：当前库中项目 85 的 `pipeline_runs` 为空，但配音资产仍在。记忆中的 `run#147` 在当前库中查不到，因此本报告不把 run 快照当作唯一真源；以代码链与资产 `params` 为主，并在第 2 节标注这一点。

---

## 2. Q1：模板如何决定运行期参数，覆盖入口真实存在吗

### 2.1 模板把哪些东西预先定死

`workspace/templates/match-day-brief.yaml` 的 `inputs` 是用户启动时唯一可填的字段面（第 8–86 行）：

| 输入 | 声明 | 必填/默认 | 运行期可改？ | 说明 |
|---|---|---|---|---|
| `publish_date` | `date` | 必填 | 否（启动时填） | 第 14–17 行 |
| `episode_no` | `int` | 非必填，`auto: date_compact` | 否 | 第 9–13 行；未填时按发布日期生成 |
| `data_mode` | `select` | 默认 `manual` | 否 | 第 18–24 行 |
| `match` | `text` | 必填，`visible_when: data_mode == auto` | 否 | 第 25–29 行；仅自动模式显示 |
| `materials` | `files` | 必填，`visible_when: data_mode == manual` | 否 | 第 30–35 行；仅手动模式显示 |
| `prev_result` | `text` | 非必填 | 否 | 第 36–39 行；留空则省略背书 |
| `character_name` | `text` | 默认“主播” | 否 | 第 40–44 行 |
| `portrait` | `files` | 非必填 | 否 | 第 47–51 行；参考图/定妆照 |
| `max_sec_per_segment` | `int` | 默认 14 | 否 | 第 52–56 行 |
| `target_seconds` | `int` | 默认 90 | 否 | 第 57–61 行 |
| `cps` | `float` | 默认 5.1 | 否 | 第 62–66 行 |
| `cover_at` | `int` | 默认 2 | 否 | 第 67–71 行 |
| `with_motion` | `bool` | 默认 true | 否 | 第 72–76 行 |
| `with_compliance` | `bool` | 默认 true | 否 | 第 77–81 行 |
| `with_subtitle_review` | `bool` | 默认 false | 否 | 第 82–86 行 |

**形式上的必填很少**：只有 `publish_date`，以及按 `data_mode` 二选一的 `match` / `materials`。其余都有默认值或自动值。

但**语义上的“必须预设”远多于必填项**，因为正确产出依赖未暴露在 `inputs` 里的硬编码：

| 产出维度 | 真源 | 是否用户可改 | 证据 |
|---|---|---|---|
| 出镜人物外貌、服装、机位、沙发/窗帘/绿植/画框 | `workspace/prompts/match-shots.md` 固定英文块 | 只能改模板文件；运行期不能改 | `match-shots.md:31-37`，第 34 行写死女性外貌与室内场景 |
| 口播情绪与动作轮换 | `match-shots.md:39-48` | 只能改提示词文件 | 三套情绪按期号轮换，相邻两镜不重复 |
| 分镜段数、每段秒数、字数预算 | `max_sec_per_segment` / `target_seconds` / `cps` 输入 + `match-lines` 提示词 | 启动时可填，运行中不可改 | `match-day-brief.yaml:52-66`、`match-lines.md:19-24` |
| 图像模型/尺寸 | `defaults.image`（协议行 + 1024x1536） | 启动 `_params.image.size` 可改尺寸；模型可由项目/实例覆盖 | `match-day-brief.yaml:91-93` |
| 视频模型/时长/分辨率 | `defaults.video` | 启动 `_params.video` 可改分辨率/时长；模型可由项目/实例覆盖 | `match-day-brief.yaml:94`、`run-params.ts:51-61` |
| LLM 温度/上限 | `defaults.llm` | 启动 `_params.llm` 可改 | `match-day-brief.yaml:87-90` |
| **配音声线** | **没有模板默认，也没有 `voice` 输入** | 只有折叠的 `_params.audio.voice` 自由文本 | `match-day-brief.yaml:87-95`（无 `audio`）、`:170-176`（voice 步只传 `lines`） |
| 提示词文件本身 | `steps[].params.prompt_tpl` | 运行期不可改；只能改模板 YAML 或提示词文件 | `match-day-brief.yaml:97-268` 各步 `prompt_tpl` |

> 关键点：模板固化的是“生产方法”，不是“本期内容”。用户能改的是内容槽位；方法（人物、场景、镜头语言、情绪、提示词）仍在模板/提示词文件里。

### 2.2 运行期覆盖入口：真实存在，但边界很窄

**存在两条真实入口：**

1. **启动时**：`RunFormModal.vue` 的“本集参数覆盖”折叠区（第 538–604 行）写 `run.input._params`（第 283–309 行）。
   - 字段：图像尺寸、视频分辨率/单镜时长、配音音色、LLM 温度（第 550–603 行）。
   - 配音音色是自由文本输入（第 585–591 行），placeholder 为“如 Cherry（默认用项目设置）”。
2. **运行期**：`RunParamsPanel.vue` 的“参数热调”（第 30–67 行白名单，第 195–225 行提交），调用 `PATCH /runs/:id/params`。
   - 服务端 `run-params.ts:40-74` 白名单，`runs.ts:587-602` 校验与留痕。
   - 只影响“尚未执行的步骤”；已执行/在途任务不回溯（`runs.ts:588-591`）。

**可覆盖的完整白名单**（`run-params.ts:40-74`）：

- `image`: `provider` / `model` / `size`
- `video`: `provider` / `model` / `resolution` / `duration`
- `audio`: `provider` / `voice`
- `llm`: `temperature` / `max_tokens`
- `compliance`: `enabled`（`null` = 清除覆盖，回落品牌设置）

**不存在的入口：**

- **没有自由提示词入口。** 直接启动只能填模板声明过的 `inputs`；服务端 `normalizeInput` 只保留模板声明键（`run-create.ts:201-...`），`validateRunInput` 会拒绝未声明键（`refs.ts:329-333`）。
- **不能运行期改 `prompt_tpl`、场景、服装、人物、分镜结构、情绪轮换。** 这些不在 `_params` 白名单，也不是 `inputs`。
- **不能运行期新增输入。** 模板 `inputs` 是启动前就固定的 schema；新增字段必须改模板 YAML，影响后续所有新 run。
- **不能通过 `input` 传 `_params` 之外的对象。** `prepareRunInput` 只接受模板声明键 + `_params`（`run-create.ts:44-59`）。

### 2.3 缺口落在哪一层

| 缺口 | 前端入口 | server 契约 | run 记录 | 模板 schema |
|---|---|---|---|---|
| 自由提示词 / 一句话任务 | 直接启动页没有输入框；只有声明过的 `inputs` | 未声明键被拒（`refs.ts:329-333`） | `input` 只存声明键 + `_params`（`run-create.ts:44-59`） | `inputs` 无“自由提示词”类型 |
| 声线选择 | 只有折叠区自由文本，无候选、无生效值（`RunFormModal.vue:585-591`） | `_params.audio.voice` 可用（`run-params.ts:62-65`） | 可写入 `_params`，但不会自动预填下一次 | 无 `audio` 默认、无 `voice` 输入（`match-day-brief.yaml:87-95`） |
| 场景/服装/人物 | 无 | 无 | 无 | 只在提示词文件里硬编码 |
| 参考图 | 有上传/选择（`TemplateInputFields.vue:127-163, 379-448`） | `files` → 资产 id | `input.portrait` 固化 | 已声明 `portrait`（`:47-51`） |

**结论：**
- “参考图”不是缺口，已完整接线。
- “参数”有入口，但只覆盖生成参数，不覆盖内容/方法。
- “提示词”是模板 schema 层的缺口：模板没有“自由意图”字段，服务端也不接受未声明输入。
- “音色”是模板 schema + 前端体验 + 声线链三者共同缺口：模板不声明、前端不展示生效值、TTS 不读 run 输入（只读 `params.voice` / `settings.audio.voice` / 实例）。

---

## 3. Q2：音色真源链与“女主播男声”根因

### 3.1 完整调用链

```
match-day-brief.yaml
  defaults: 只有 llm/image/video，没有 audio / voice        (87-95)
  step voice:
    action: tts
    inputs: 只有 lines                                     (170-176)
    params: { atempo: 1.08, retry: 1 }                     (176)
        │
        ▼
Pipeline 执行 tts(ctx)
  params.voice = ctx.def.params.voice                       (tts.ts:71-77)
  settings.audio.voice = ctx.settings.audio.voice            (tts.ts:71-78)
  voice_map[lang] = params.voice_map[lang]                  (tts.ts:83-97)
  line.voiceHint = 台词 JSON 的 voice_hint                  (tts.ts:212-220)
  charVoice = line.speaker ? charIndex.get(speaker).voice   (tts.ts:212)
  instanceVoice = ep.voice（音频实例 extra.voice）           (tts.ts:219; services/tts.ts:50-60)
        │
        ▼
resolveVoiceChain 级序：
  line → character → voice_map → params → settings → instance → 'alloy'
                                                        (tts.ts:402-446)
        │
        ▼
synthSpeech(line.text, lineEp, { voice, speed, emotion })   (tts.ts:242)
  OpenAI 兼容路径 body.voice = opts.voice ?? 'alloy'        (services/tts.ts:133-140)
        │
        ▼
assets.params 记录 voice / voiceSource / speaker / voiceHint
                                                        (tts.ts:294-314)
```

### 3.2 本模板为什么落到“实例默认”

逐级看 `match-day-brief`：

| 链级 | 本模板取值 | 证据 |
|---|---|---|
| `line.voice_hint` | **不存在**。`match-lines.md` 输出只有 `id/text/est_ms`（可选 `pause_after_ms`），没有 `speaker` / `voice_hint` | `match-lines.md:15-24` |
| `character` | **不生效**。`tts` 只在 `line.speaker` 存在时查角色库；台词无 `speaker`，`charVoice` 恒为 `undefined` | `tts.ts:212-220` |
| `voice_map[lang]` | **不存在**。模板没有 `lang` 输入，`params` 也没有 `voice_map` | `match-day-brief.yaml:151-176` |
| `params.voice` | **不存在**。voice 步 `params` 只有 `atempo` / `retry` | `match-day-brief.yaml:176` |
| `settings.audio.voice` | **不存在**。项目 85 的 `projects.settings` 为 `{}`（只读查询） | DB 只读查询 |
| `instance` | **命中**。音频实例的 `extra.voice` 被当作默认声线 | `tts.ts:219`；`services/tts.ts:50-60` |
| `'alloy'` | 仅在实例也没有 `extra.voice` 时兜底 | `tts.ts:445`；`services/tts.ts:138` |

### 3.3 实际资产证据

项目 85 的 `assets` 中 `purpose=voice` 的资产（只读查询，id 1935–1939）`params` 原文关键字段：

```json
{
  "lineId": "S9-L3",
  "speaker": null,
  "voice": "FunAudioLLM/CosyVoice2-0.5B:alex",
  "voiceSource": "instance",
  "voiceHint": null,
  "emotionHint": null,
  "atempo": 1.08,
  "model": "FunAudioLLM/CosyVoice2-0.5B",
  "provider": "openai_audio"
}
```

这直接证明：

- 没有角色声线（`speaker=null`）；
- 没有台词声线提示（`voiceHint=null`）；
- 最终声线来自实例（`voiceSource=instance`）；
- 使用的实例是 `openai_audio` 的 CosyVoice2，其配置 `extra.voice` 为 `FunAudioLLM/CosyVoice2-0.5B:alex`。

### 3.4 默认实例是可变全局状态

只读查询 `api_configs`（`service_type='audio'`）显示：

- 当前 `is_default=1` 的是阿里千问语音：`model=qwen-audio-3.1-tts-flash`，`extra.voice=longanhuan_v3.1`。
- SiliconFlow CosyVoice2：`model=FunAudioLLM/CosyVoice2-0.5B`，`extra.voice=FunAudioLLM/CosyVoice2-0.5B:alex`，当前 `is_default=0`，但仍 `is_active=1`。
- MiniMax：`extra.voice=male-qn-qingse`（令牌字面即男声），当前非默认。

这说明：

1. 具体用哪条音频实例由 `api_configs` 的 `is_default desc, priority asc` 决定（`adapters/provider.ts:72-77`）。
2. 默认实例是**平台级可变配置**，不是模板、项目或角色的一部分。
3. 历史资产记录的是 CosyVoice2，而当前默认已变成阿里千问；默认值会随时间漂移。用户无法从模板或启动页看出“这一期到底会用谁的声音”。

### 3.5 直接原因与深层原因

**直接原因：**

- 女性外貌来自 `match-shots.md` 的固定英文块；
- 声线来自音频实例默认；
- 两者之间没有任何“同一人物”的关联；
- 用户没有在模板/项目/角色里设置声线，于是落到了实例默认（用户实测为男声）。

**深层原因：**

- 模板没有把“出镜人设”作为结构化输入；
- 台词提示词不输出 `speaker` / `voice_hint`；
- 角色库没有 `gender` 字段，且本模板不创建角色实体；
- TTS 的 `character` 级只按 `speaker` 命中，而本模板没有 `speaker`；
- 启动页不显示“生效声线”和来源，用户无法在花钱前发现。

> 结论：这不是“用户在模板中少填了一个字段”，而是**系统没有把“人物是谁”与“用什么声音”连起来**。

---

## 4. Q3：角色性别与声线有没有关联

### 4.1 代码事实

- **角色表没有 `gender` 列。** `apps/server/src/db/schema.ts:233-251` 的 `characters` 表字段为 `id/projectId/kind/name/aliases/summary/appearance/negative/voice/voiceDesc/states/refAssetIds/meta`，没有性别。
- **`voiceDesc` 不进声线链。** 代码注释明确写“自然语言声线描述（仅展示/审计，不进声链）”（`characters` schema 第 245 行；`services/character.ts:60-61`）。
- **`voice` 是机器令牌。** `characters.voice` 只接受供应商 voice 令牌或 `clone:{id}`（schema 第 244 行），不是“女声/男声”语义。
- **TTS 只按 `line.speaker` 查角色。** `tts.ts:212`：`const charVoice = line.speaker ? charIndex.get(line.speaker)?.voice ?? undefined : undefined`。
- **本模板的台词没有 `speaker`。** `match-lines.md:15-24` 输出字段只有 `id/text/est_ms`（可选 `pause_after_ms`），不输出 `speaker` / `voice_hint` / `emotion_hint`。
- **本模板的 voice 步没有接 `character_name`。** `match-day-brief.yaml:170-176` 的 `inputs` 只有 `lines`，没有 `character_name`。
- **出图侧只注入 `appearance` / `negative`，没有性别。** `ai-image/anchors.ts:17-43` 按 `shot.characters` 命中角色库，追加 `appearance` 与 `negative`，没有 gender 处理。
- **分镜提示词把“女性”写死在文本里。** `match-shots.md:34` 固定英文块以 “An East Asian woman in her early 30s…” 开头；`characters` 只放 `character_name`（`match-shots.md:17, 27`）。
- **全仓 `gender|性别` 的代码命中只有音乐探针。** `apps/server/scripts/probe-music-multi.ts:67-69` 的 `gender: 'MALE'` 与本次口播无关；其余命中都在提示词文本（`lines-cast.md` / `lines-cast-ep.md` / `char-profile.md`），不在运行时数据模型。

### 4.2 角色信息从哪来

- 来源是 `characters` 表（角色/场景/道具三库），字段包含 `appearance`、`negative`、`voice`、`voiceDesc`、`states`、`refAssetIds`（schema 第 233–251 行）。
- 本模板**不创建角色实体**：`character_name` 只是文本输入，`match-shots` 把它放进 `characters` 数组；出图时 `injectCharacterAnchors` 会尝试按名字命中角色库，未命中则 `missing`，不阻断（`anchors.ts:29-40`）。
- 因此本模板即使填了“主播”，也不会自动生成/读取一条含性别与声线的角色档案。

### 4.3 结论

**没有任何“性别 → 声线”的关联逻辑。** “女性”只是分镜提示词里的视觉常量；“声线”是全局实例配置。角色库即使有 `voice`，也必须先有 `speaker` 才会被 TTS 使用，而本模板的台词根本没有 `speaker`。

---

## 5. Q4：开始任务时用户实际能输入什么

### 5.1 直接模板启动（`RunFormModal`）

| 能力 | 是否存在 | 证据 | 限制 |
|---|---|---|---|
| 填模板声明输入 | 是 | `RunFormModal.vue:175-235` 回填；`:258-311` 提交 | 只能填 `template.inputs` 声明过的键 |
| 自由提示词 | 否 | `buildInput` 只遍历 `tpl.value.inputs`（`:263-282`） | 没有“自由提示词”字段；服务端拒绝未知键（`refs.ts:329-333`） |
| 上传参考图 | 是（若模板声明 `files`） | `TemplateInputFields.vue:127-163` 上传；`:379-448` files 字段 | `match-day-brief` 已声明 `portrait`（`:47-51`） |
| 集级参数覆盖 | 是 | `RunFormModal.vue:538-604`；`buildInput` `:283-309` | 仅 `_params` 白名单；音色是自由文本 |
| 意图解析/自动选型 | 否 | 直接启动没有 AgentDecision / catalog 参与 | 模板由用户先选；输入只是值 |
| 参考图能力提示 | 是 | `RunFormModal.vue:133-148` 查询 `imageCaps` | 只提示“是否支持参考图”，不提示“当前生效声线” |

**直接启动的真实体验：**
- 用户选模板 → 填 `publish_date` / `materials` / `match` 等 → 需要时展开“本集参数覆盖”填音色 → 启动。
- “填什么”由模板决定；“怎么生成”由模板/提示词决定；“用什么声音”藏在折叠区自由文本里，默认不显示。

### 5.2 轻松创作 Agent 路径（另一条入口）

这条路径确实能把自然语言解析成结构化输入，但不是直接模板启动：

- 模板目录包含所有非 `conversationOnly` 模板，包括 `match-day-brief`（`template-catalog.ts:34-63`），目录暴露 `inputs` 的 `kind/required/options/default`（`:49-56`）。
- LLM 产出 `AgentDecision`，支持 `mode: easy/template/chain/synth`（`decision-schema.ts:80-100`）。
- `template` 模式用 `inputSpec` 描述每个模板输入从哪来：`text/number/boolean/asset/assets/default/prev`（`decision-schema.ts:31-40`）。
- 确认时 `materializeRouteInputs` 把 `inputSpec` 物化成具体值（`route-inputs.ts:10-24`），再 `createRunRow`（`route-execution.ts:119-137`）。
- 附件上传支持图片/视频/音频，图片角色可为 `style/first_frame/subject`（`attachments.ts:15-27`），上传后落为资产（`:55-79`）；前端“添加参考”入口在 `easy-create/index.vue:477-492`。

**Agent 路径的限制：**

- `inputSpec` 只能填模板声明过的 `inputs`；`sanitizeInputSpec` 只校验形状与 `allowedAssetIds`，不校验键名，但下游 `prepareRunInput` 仍会按模板 `inputs` 归一/拒绝（`normalize.ts:37-60`；`run-create.ts:44-59`）。
- `inputSpec` **没有 `_params`**，也没有 `voice` 字段；因此 Agent 不能直接指定声线/温度/尺寸等 run 级参数。
- `synth` 模式可以生成临时模板（`route-execution.ts:141-...`），但这是“新建一个模板”，不是“在当前模板上自由发挥”；且要过 YAML 校验与确认闸。
- 它仍然受“模板已声明什么”约束：如果 `match-day-brief` 没有 `voice` 输入，Agent 也填不出声线。

### 5.3 参考图上传播到什么程度

`match-day-brief` 的 `portrait` 已接线：

```
TemplateInputFields 上传/选择
  → input.portrait = 资产 id 数组
  → frames/stills 步 inputs.ref_images = input.portrait   (match-day-brief.yaml:212-214, 227-229)
  → ai_image 读取 ctx.assetIdsOf('ref_images')            (ai-image.ts:173-184)
  → buildIdentityRefMap 按文件名/角色名/镜头号匹配         (reference-reuse.ts:55-82)
  → 单张底图 + 单人物期次：自动绑定全部镜头                (reference-reuse.ts:75-81)
  → IDENTITY_LOCK_PREFIX 拼到提示词最前                   (ai-image.ts:47-48, 277-279)
  → referenceImages 发给支持参考图的模型                   (ai-image.ts:507-514)
```

**它影响什么：**

- 影响人物五官/发型/脸型的一致性；
- 不影响场景（固定室内沙发）、服装（固定 burgundy 针织裙）、机位、声线。

**限制：**

- 只在图片模型 `supportsRefs` 且 `refCap='base64'` 时真正发送；否则降级纯文本锚定并写日志（`ai-image.ts:169-199`）。
- 多张底图对多个角色名时不做兜底；全未命中会直接拦下（`ai-image.ts:232-242`）。
- 固定英文块仍写着女性外貌与服装；`match-shots.md:37` 又说“人物外貌与服装以底图为准”，存在文本冲突。实际模型偏向哪一方未跑真实出图验证（会花钱）。

---

## 6. Q5：智能缺口分簇

> 分簇标准：**“不预先在模板/平台里设置，就会产出错误结果”** 的环节。每簇给现状证据、用户感知、最小刀口、影响面、风险与不可逆点。

### 簇 A：声线与出镜人设（P0）

**现状证据：**

- 模板 `defaults` 没有 `audio`，voice 步只接 `lines`（`match-day-brief.yaml:87-95, 170-176`）。
- TTS 声线链七级，但本模板 line/character/voice_map/params/settings 五级全空，落到 instance（`tts.ts:402-446`）。
- 启动页音色是折叠区自由文本，无候选、无生效值（`RunFormModal.vue:585-591`）。
- 资产实测 `voiceSource=instance`（项目 85，id 1935–1939）。
- 角色库无 gender，`voiceDesc` 不进链（`schema.ts:233-251`；`character.ts:60-61`）。

**用户感知：**

- “我明明要女主播，配出来是男声。”
- “我不知道去哪里设；模板里也没有。”
- “每次都要自己想供应商音色令牌。”

**最小刀口：**

1. 启动页在模板含 `tts` 时，把“配音声线”从折叠区提升为可见字段；
2. 显示**生效值 + 来源**（provider / model / voice / `voiceSource`）；
3. 未显式设置时，按“出镜人设性别”选择一个已配置的默认声线；无法映射时**要求确认/拦截**，禁止静默使用全局默认；
4. 复用现有 `_params.audio.voice` 作为 run 级覆盖载体；项目级默认走 `settings.audio.voice`（服务端已支持，`project-settings.ts:86-90`）。

**影响面：**

- 前端：`RunFormModal`（主表单 + 折叠区）、`RunParamsPanel`（已有）；
- server：只读解析“生效声线”的接口/预填响应；`_params` 校验已有（`run-params.ts:62-65`）；
- 模板：可新增 `host_gender` / `voice` 输入，或仅用 `_params` + 项目设置，不改模板 schema；
- DB：无迁移（gender 可先放 `characters.meta` 或仅模板输入）；
- 既有 run：模板快照保证 YAML 不变；但 TTS 代码若改默认回退会影响存量，需把新逻辑限定在“新 run 且显式人设存在”。

**风险 / 不可逆点：**

- 供应商音色令牌不可移植；不能把某家的女声令牌硬编码给所有实例。
- 修改全局默认声线会静默影响所有项目；默认值变更必须可见、可回滚。
- 修改 TTS 回退顺序会影响续跑/存量 run 的音色；必须保留 `instance` 级作为旧行为兜底，或按 run 创建时间分界。
- 自动把 run 选择写回项目设置会造成“这一期改了，后面全变”；应做成显式“设为项目默认”动作。

### 簇 B：角色外观与场景一致性（P1）

**现状证据：**

- 固定英文块写死女性、室内沙发、窗帘、绿植、画框、酒红针织裙（`match-shots.md:34`）。
- `characters` 只放 `character_name`（`match-shots.md:17, 27`）。
- 角色库无 gender；`appearance`/`negative` 可注入，但本模板不创建角色（`anchors.ts:17-43`）。
- `portrait` 只影响长相，不改变固定场景/服装（`match-day-brief.yaml:47-51`；`match-shots.md:37`）。

**用户感知：**

- “我说要外景，出来的还是室内沙发。”
- “我说要女主播，但换不了衣服/场景/风格。”
- “上传了参考图，场景还是模板里的。”

**最小刀口：**

- 把固定块拆成“人物 + 场景 + 服装 + 机位 + 灯光”可变量；
- 新增 `scene` / `style` / `wardrobe` 输入，或绑定风格预设/角色档案；
- 有 `portrait` 时，人物外貌块改为“以底图为准”，不再另写一套发型/衣服；
- 角色档案增加 gender（先用 `meta.gender`，避免 DB 迁移），同时供出图与配音使用。

**影响面：**

- 提示词文件（核心）、模板 `inputs`、`ai-image` 锚定；
- 若要角色库参与：`characters` UI + `meta` 解析；DB 可不动（meta JSON）；
- 既有 run：提示词文件是运行时读取（`services/llm.ts:193-195`），改文件会影响续跑/重跑；需要版本化或冻结内容。

**风险 / 不可逆点：**

- 视觉回归：固定块是当前质量基线，参数化后可能变差。
- 参考图与文字冲突：需要明确“底图优先”并删除冲突描述，否则模型各取一半。
- 提示词文件不在模板快照内；改文件会影响在途/存量 run 的后续步骤。这是本簇最大的不可逆风险。

### 簇 C：提示词驱动启动 / 一句话任务（P1）

**现状证据：**

- 直接启动没有意图解析；只能填模板 `inputs`（`RunFormModal.vue:258-311`）。
- Agent 路径已有 `AgentDecision` + `inputSpec` + 附件（`decision-schema.ts:31-40, 80-100`；`attachments.ts`）。
- Agent 目录包含 `match-day-brief`（`template-catalog.ts:34-63`）。
- 但 `inputSpec` 不含 `_params`/voice；且 Agent 只能填模板声明输入（`route-inputs.ts:10-24`；`normalize.ts:37-60`）。

**用户感知：**

- “我不想理解模板字段；我就想说‘今天做一期意甲，女主播，外景’。”
- “参考图拖进去就应该懂，而不是让我选文件类型/角色。”

**最小刀口：**

- 在直接启动页增加“用一句话描述本期”入口，复用轻松创作的目录/决策/预填能力；
- 解析结果落到模板声明输入 + 附件资产，弹确认卡；
- 对无法映射的字段（声线/场景）明确提示，不假装已理解。

**影响面：**

- 前端启动页 + 复用 Agent 服务；
- server 需要把 Agent 决策/预填暴露给直接启动链路；
- 可能需要创建 creation session；已有表，无新迁移；
- 成本：每次解析一次 LLM 调用；需要预算与确认闸。

**风险 / 不可逆点：**

- LLM 幻觉/误选模板；必须有确认卡与可回退。
- 解析成本与延迟；不能每次打开表单都调用。
- 与“模板快照”契约交互：确认后模板版本漂移要作废（Agent 已有 catalogSnapshot 机制）。

**落地状态（2026-12-11 实施轮）：** 最小刀口的前两条已落地，第三条按“不假装已理解”收口——直接启动页新增「一句话任务」面板（`POST /api/v1/projects/:id/one-liner` → `OneLinerPanel.vue`），复用既有目录 / 推荐 / 预填 / 校验链路，多匹配与缺必填各只问一次；解析产物经既有预填通道进 `RunFormModal`，启动仍走 `POST /projects/:id/runs` 既有咽喉与既有闸（实证：无确认直发 → 400 `voice_required`，人补确认后 202）。**未做**：附件资产自动绑定（`files` / `publications` 只提示回表单手选）、素材类字段的解析、模板选型的模型参与、界面像素与真实联网命中质量。计数与门禁见 `docs/acceptance.md`「一句话任务」一节。

### 簇 D：参考图绑定与能力提示（P2）

**现状证据：**

- 参考图已接线，单图自动绑定全部镜头（`reference-reuse.ts:55-82`）。
- 仅在支持参考图时发送；否则降级并写日志（`ai-image.ts:169-199`）。
- 启动页有图像能力提示（`RunFormModal.vue:133-148`），但没有“本次参考图是否会生效”的明确结论。

**用户感知：**

- “我传了图，为什么人物还是不像？”
- “不知道当前模型支不支持参考图。”

**最小刀口：**

- 启动页显示“本次将发送 N 张参考图 / 当前模型不支持参考图，人物只由文字约束”；
- 对单图多角色、文件名不匹配给出明确提示；
- 提供“改用支持参考图的实例”快捷入口。

**影响面：**

- 前端提示 + 能力 API；
- 无 DB、无模板 schema；
- 风险低。

### 簇 E：全局默认与生效值透明（P0，可与 A 合并）

**现状证据：**

- 默认音频实例由 `is_default desc, priority asc` 决定（`adapters/provider.ts:72-77`）。
- 历史 run 用 CosyVoice2，当前默认是阿里千问；默认值会漂移（只读查询）。
- 启动页不显示生效 provider/model/voice（`RunFormModal.vue:538-604` 只有自由文本）。
- `run-prefill.ts:12` 明确“`_params` 三层叠加语义零触碰”，即上一次的声线覆盖不会自动带到下一次。

**用户感知：**

- “这次为什么和上次声音不一样？”
- “我明明设过，怎么又变了？”

**最小刀口：**

- 启动页展示生效值 + 来源；
- 若来源是 `instance` 且模板有人设，显示警告；
- 提供“设为项目默认”，让下一次自动继承；
- 预填最近一次 run 的 voice（作为候选，不自动覆盖）。

**影响面：**

- 前端 + 只读解析（可复用 `resolveAudioEndpoint`）；
- 项目设置 API 已有 `audio.voice`（`project-settings.ts:86-90`）；
- 无 DB 迁移。

### 簇 F：模板硬编码内容（P1/P2）

**现状证据：**

- 固定场景/服装/外貌/情绪轮换都在 `match-shots.md`；
- `prompt_tpl` 是模板 `params` 固定值，运行期不可覆盖；
- 提示词文件在运行时读取（`llm.ts:193-195`），不在 `templateSnapshot` 内。

**用户感知：**

- “模板只能做这一种风格，我想换场景/风格就要改模板。”

**最小刀口：**

- 先做“风格/场景预设”输入，映射到固定块变量；
- 不要一步做“任意自由提示词”，否则质量不可控。

**风险：**

- 提示词质量回归；
- 文件改动影响存量 run（快照不覆盖提示词文件）。

---

## 7. Q6：第一刀排序与推荐

### 7.1 候选排序

| 排名 | 刀口 | 用户感知收益 | 改动面 | 风险 | 结论 |
|---|---|---|---|---|---|
| 1 | **声线显式化 + 生效值 + 禁止静默回退**（簇 A + E） | 直接修复“女主播男声”；用户第一次能看见“这期用什么声音” | 前端启动页/热调 + 只读解析 + 模板可选输入；复用 `_params.audio.voice` / `settings.audio.voice` | 低-中；供应商令牌可移植性、默认值漂移需处理 | **推荐第一刀** |
| 2 | **角色档案贯通外观/性别/声线**（簇 B） | 换人、换场景、换风格；人物一致性 | 提示词 + 模板 + 角色库 + 出图锚定；可能动 `characters.meta` 或加列 | 中-高；视觉回归、参考图冲突、提示词文件不在快照 | 第二刀 |
| 3 | **直接启动页一句话任务**（簇 C） | 最接近“Agent 项目”的体验；用户不用理解字段 | 前端 + 复用 Agent 决策/预填 + 确认闸；LLM 成本 | 中-高；幻觉、成本、模板漂移 | 第三刀 |
| 4 | **参考图能力/绑定提示**（簇 D） | 减少“传了图没生效”的困惑 | 前端 + 能力 API | 低 | 可并入第一刀/第二刀的体验优化 |

### 7.2 推荐第一刀

**推荐：把“配音声线”提升为 run 级显式、可见、可解释的输入，并让默认值按出镜人设推导；推导不出来就要求确认，禁止静默使用全局默认。**

为什么适合第一刀：

1. **直接命中用户已报告的缺陷**：项目 85 资产已证明 `voiceSource=instance`、`speaker=null`、`voiceHint=null`；不是猜测。
2. **复用现有链路**：`_params.audio.voice` 已被服务端白名单接受（`run-params.ts:62-65`），`settings.audio.voice` 已被项目设置接受（`project-settings.ts:86-90`），`resolveVoiceChain` 已支持 `params` / `settings` 级（`tts.ts:428-435`）。
3. **不需要 DB 迁移**：不改 `characters` 表也能先做；性别可先放模板输入或 `characters.meta`。
4. **既有 run 兼容**：模板 YAML 快照不动；新增逻辑只在“新 run 且有人设/显式声线”时生效，保留 `instance` 级作为旧行为兜底。
5. **为第二刀铺路**：先把“人设/声线”变成结构化事实，后续才能让角色档案同时驱动出图与配音。

### 7.3 第一刀的可观测验收标准

**启动页**

- 模板含 `tts` 动作时，“配音声线”字段在默认展开区域可见，不再只藏在“本集参数覆盖”折叠区。
- 字段旁显示生效值：`provider / model / voice` 与来源（`run 覆盖 / 项目设置 / 模板默认 / 全局实例 / 未设置`）。
- 未显式设置且来源为“全局实例”时，显示明确警告：当前声音来自平台默认实例，可能与出镜人设不符。

**默认与覆盖**

- 设置 run 级声线后，`run.input._params.audio.voice` 被写入；`assets.params.voiceSource` 为 `run`（第一刀新增级；`params` 级仍存在，指模板步内 `params.voice`，两者不是改名关系）。
- 设置项目级声线后，新 run 的 `settings.audio.voice` 生效；`assets.params.voiceSource` 为 `settings`。
- 未设置且模板/项目/角色都没有声线时，系统不得静默使用实例默认；必须满足以下之一：
  - 按人设性别找到已配置的默认声线；
  - 在启动前要求用户确认“使用全局默认”；
  - 明确报错并给出可操作指引。
- 上一次 run 的声线覆盖不会自动改变下一次的全局默认；只作为候选/提示。

**兼容与回归**

- 存量 run 的模板快照、输入、续跑语义不变。
- 新增逻辑不影响没有 `tts` 步的模板。
- 热调仍只影响未执行步骤，并在 `_params_log` 留痕（`runs.ts:603-624`）。

**验证方式（不跑真实生成）**

- 单元测试 `resolveVoiceChain` 级序与新增 run/项目声线来源；
- 只读探针/接口测试 `_params` 校验、`_params_log` 留痕、预填响应；
- 前端组件测试：字段可见、警告文案、来源标识；
- 不调用 TTS/图像供应商，避免额度消耗。

### 7.4 待确认的开放决策（按影响排序）

1. **性别→声线的默认映射来源**
   - 推荐：按音频实例的 `provider_key` 维护一张“性别→默认 voice 令牌”表；映射不到时要求确认。
   - 影响：没有映射就不能保证“女主播自动女声”；只能做到“可见 + 不静默”。
2. **声线候选列表**
   - 推荐：优先使用实例 `extra-schema` 暴露的 voice 枚举；没有枚举时保留自由文本 + 生效值提示。
   - 影响：决定启动页是下拉还是输入框。
3. **项目级默认是否自动写入**
   - 推荐：不自动写；提供“设为项目默认”按钮，只有用户点击才写 `settings.audio.voice`。
   - 影响：避免一次 run 的临时选择污染后续所有项目。
4. **是否在模板中新增 `host_gender` / `voice` 输入**
   - 推荐：先不加模板 schema 字段，使用 `_params` + 项目设置；如果产品要求“每期启动表单都出现”，再加模板 inputs。
   - 影响：新增模板 inputs 会改变模板 schema 和启动表单；需要模板版本管理。
5. **存量 run 的声线回退**
   - 推荐：新逻辑只对新建 run 生效；存量 run 继续按旧链降级，避免续跑声音突变。
   - 影响：需要在 run 创建时间/输入标记上做分界，或只在存在新输入键时启用。

---

## 8. 建议的后续阶段（最小可用首版 + 后续）

### Phase 1（第一刀，建议先做）

- **范围**：声线可见、可覆盖、可解释；默认按人设性别推导；禁止静默全局回退。
- **依赖**：音频实例 voice 枚举/性别标注（至少覆盖当前默认实例）。
- **验收**：见 7.3。
- **不做**：角色档案、场景参数化、一句话任务。

### Phase 2（角色档案贯通）

- **范围**：角色档案增加性别/外观/声线，出图与配音共用同一角色事实；`match-shots` 固定块参数化。
- **依赖**：Phase 1 的声线载体；角色档案 UI；提示词版本化。
- **验收**：同一角色在不同镜头/不同期保持同一张脸与同一声音；换场景/服装不换人。
- **未决**：`characters` 加列还是 `meta.gender`；提示词文件是否纳入模板快照。

### Phase 3（一句话任务 + 参考图体验）

- **范围**：直接启动页支持自然语言 + 参考图，复用 Agent 目录/决策/确认；参考图生效提示。
- **依赖**：Phase 1/2 的结构化输入；Agent 预填接口；预算闸。
- **验收**：用户说“女主播、外景、意甲”能得到正确的模板输入与确认卡；不产生未确认费用。
- **未决**：LLM 解析成本、失败回退、模板漂移作废。

---

## 9. 关键证据索引（文件:行）

### 模板与输入

- `workspace/templates/match-day-brief.yaml:8-86`：全部 inputs。
- `workspace/templates/match-day-brief.yaml:87-95`：defaults，只有 llm/image/video，无 audio。
- `workspace/templates/match-day-brief.yaml:97-111`：research 步。
- `workspace/templates/match-day-brief.yaml:112-130`：brief 步（人工闸）。
- `workspace/templates/match-day-brief.yaml:143-150`：compliance 步。
- `workspace/templates/match-day-brief.yaml:151-169`：cast_lines 步（lines-json，字数预算）。
- `workspace/templates/match-day-brief.yaml:170-176`：voice 步，只接 `lines`，params 只有 atempo/retry。
- `workspace/templates/match-day-brief.yaml:177-192`：subtitle 步。
- `workspace/templates/match-day-brief.yaml:193-206`：shots 步。
- `workspace/templates/match-day-brief.yaml:207-221`：frames 步（`ref_images: input.portrait`）。
- `workspace/templates/match-day-brief.yaml:222-234`：stills 步（同为 `ref_images`）。
- `workspace/templates/match-day-brief.yaml:235-246`：motion 步。
- `workspace/templates/match-day-brief.yaml:247-268`：compose 步。

### 声线链

- `apps/server/src/pipeline/actions/tts.ts:65-69`：七级链注释。
- `apps/server/src/pipeline/actions/tts.ts:71-97`：读取 params.voice / settings.audio.voice / voice_map / lang。
- `apps/server/src/pipeline/actions/tts.ts:104-113`：加载 lines 与角色索引。
- `apps/server/src/pipeline/actions/tts.ts:212-220`：charVoice 仅在有 speaker 时命中；组装链。
- `apps/server/src/pipeline/actions/tts.ts:242`：调用 synthSpeech。
- `apps/server/src/pipeline/actions/tts.ts:402-446`：链级序与 `alloy` 兜底。
- `apps/server/src/pipeline/actions/tts.ts:448-451`：voice 令牌 ASCII 守卫。
- `apps/server/src/services/tts.ts:50-60`：音频端点解析，`voice = endpoint.extra.voice`。
- `apps/server/src/services/tts.ts:116-140`：`body.voice = opts.voice ?? 'alloy'`（第 138 行）。
- `apps/server/src/pipeline/context.ts:47-54`：`template.defaults + projectSettings + runParams` 三层合并。
- `apps/server/src/services/run-params.ts:40-74`：`_params` 白名单。
- `apps/server/src/services/run-params.ts:141-157`：严格校验 / 读取。
- `apps/server/src/services/run-create.ts:44-59`：`_params` 先校验后附回，`normalizeInput` 只保留模板声明键。
- `apps/server/src/services/run-create.ts:156-166`：run 写入 input + templateSnapshot。
- `apps/server/src/services/project-settings.ts:86-90`：项目 settings 允许 `audio.provider/voice/speed`。
- `apps/server/src/adapters/provider.ts:72-77`：音频实例按 `isDefault desc, priority asc` 排序。

### 角色/性别

- `apps/server/src/db/schema.ts:233-251`：characters 表；无 gender；voice/voiceDesc 注释。
- `apps/server/src/services/character.ts:51-130`：实体 upsert 字段；`voiceDesc` 不进声链。
- `apps/server/src/pipeline/actions/ai-image/anchors.ts:17-43`：只注入 appearance/negative。
- `apps/server/src/pipeline/actions/tts.ts:212`：只按 `line.speaker` 查角色。
- `workspace/prompts/match-lines.md:15-24`：台词 JSON 无 speaker/voice_hint。
- `workspace/prompts/match-shots.md:17, 27`：characters 只放 character_name。
- `workspace/prompts/match-shots.md:31-37`：固定英文人物/场景块；第 34 行写死女性外貌。
- `workspace/prompts/match-shots.md:39-48`：动作提示词五要素与情绪轮换。

### 参考图

- `apps/server/src/pipeline/actions/reference-reuse.ts:55-82`：定妆照映射与单图兜底。
- `apps/server/src/pipeline/actions/ai-image.ts:47-48`：身份锁英文前缀。
- `apps/server/src/pipeline/actions/ai-image.ts:173-199`：读取 ref_images、能力降级日志。
- `apps/server/src/pipeline/actions/ai-image.ts:232-242`：多对多歧义拦截。
- `apps/server/src/pipeline/actions/ai-image.ts:277-279`：身份锁拼入提示词。
- `apps/server/src/pipeline/actions/ai-image.ts:507-514`：referenceImages 发送。
- `apps/web/src/components/template/TemplateInputFields.vue:127-163`：上传流程。
- `apps/web/src/components/template/TemplateInputFields.vue:379-448`：files 字段 UI。

### 启动/参数/Agent

- `apps/web/src/components/run/RunFormModal.vue:101-131`：`adv` 字段与 action→group。
- `apps/web/src/components/run/RunFormModal.vue:175-235`：模板回填。
- `apps/web/src/components/run/RunFormModal.vue:258-311`：`buildInput` 只遍历模板 inputs；`_params` 组装。
- `apps/web/src/components/run/RunFormModal.vue:538-604`：折叠“本集参数覆盖”；音色自由文本在 585-591。
- `apps/web/src/views/run-detail/RunParamsPanel.vue:30-67`：热调白名单。
- `apps/web/src/views/run-detail/RunParamsPanel.vue:195-225`：提交与提示。
- `apps/server/src/routes/runs.ts:61-92`：启动 run 接口。
- `apps/server/src/routes/runs.ts:587-602`：热调接口与状态门。
- `apps/server/src/pipeline/refs.ts:295-334`：启动输入校验；329-333 拒绝未知键。
- `apps/server/src/services/creation-chat/agent/template-catalog.ts:34-63`：全量目录；49-56 暴露 inputs。
- `apps/server/src/services/creation-chat/agent/decision-schema.ts:31-40`：inputSpec 类型；80-100 AgentDecision。
- `apps/server/src/services/creation-chat/agent/normalize.ts:37-60`：inputSpec 形状/资产校验。
- `apps/server/src/services/creation-chat/route-inputs.ts:10-24`：inputSpec 物化。
- `apps/server/src/services/creation-chat/route-execution.ts:119-137`：template 模式启动。
- `apps/server/src/services/creation-chat/attachments.ts:15-27`：附件角色；55-79 上传。
- `apps/web/src/views/easy-create/index.vue:477-492`：“添加参考”入口。
- `apps/server/src/services/llm.ts:193-195`：提示词文件运行时读取（不在快照内）。
- `apps/server/src/services/run-prefill.ts:12`：`_params` 预填零触碰。

### 数据库只读取证（2026-12-11）

- `pipeline_runs`：`count=7`，`max(id)=144`；`project_id=85` 无 run 行。
- `assets`（project 85，purpose=voice，id 1935–1939）：
  - `voiceSource=instance`
  - `speaker=null`
  - `voiceHint=null`
  - `voice=FunAudioLLM/CosyVoice2-0.5B:alex`
  - `provider=openai_audio`
- `api_configs`（service_type=audio）：
  - 当前默认：`aliyun_bailian_tts` / `qwen-audio-3.1-tts-flash` / `extra.voice=longanhuan_v3.1`
  - SiliconFlow CosyVoice2：`extra.voice=FunAudioLLM/CosyVoice2-0.5B:alex`，当前非默认但 active
  - MiniMax：`extra.voice=male-qn-qingse`

> 说明：run 行与资产行不一致（项目 85 的 run 行缺失，资产仍在），疑似本机开发进程/WAL 状态导致读时快照不完整。本报告不依赖 run#147 存在这一事实；声线结论以资产 `params` 与代码链为准。

---

## 10. 明确标注的假设

- **A1**：`match-day-brief` 是本轮改造的目标模板；声线问题以它为代表，不假设其他模板同构。
- **A2**：`settings.audio.voice` 作为项目级默认是可接受的（服务端已支持；前端是否有项目设置入口未完整审计）。
- **A3**：供应商 voice 令牌在实例生命周期内稳定；跨供应商不可移植。
- **A4**：本次不引入“自由提示词覆盖 prompt_tpl”的能力；那是 Phase 3 的范围。
- **A5**：现有 run 的续跑语义必须保持；任何声线默认变更只应影响新建 run，除非用户显式确认。

---

## 11. 一句话给团队

**先把“这一期用谁的声音”变成启动页上看得见、改得动、说得清来源的一等事实；不要把“女主播”继续交给分镜提示词，把“男声”继续交给全局默认实例。**
