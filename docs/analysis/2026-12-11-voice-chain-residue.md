# 声线链残渣清单（v0.4.0 冻结基线附带项）

- 日期：2026-12-12（文件名按指派保留 12-11 批次归档）
- 仓库：`D:\work\AI\Agent\agencys-content-studio`
- 代码版本：`f17a0a8` + 工作区 70 个未提交改动（取证期间未提交，也未 `git checkout` / `restore`）
- 范围：配音声线选择链（实例择优 → 展示/闸 → 执行链）在 v0.4.0 冻结基线上仍然遗留的缺口
- 性质：只读取证 + 临时副本库实测。未向真实库 `data/studio.db` 写任何一行（取证前后 md5 均为 `2fa0b989d0619ca4c4b63e8a9c08a8be`）；未调用任何 TTS / 图像供应商（`globalThis.fetch` 换为记录式桩，两次脚本出网计数均为 0）
- 实测通道：`CSTUDIO_DATA` / `CSTUDIO_WORKSPACE` 指向 `.superpowers/tmp-audit/vfy-r9/` 下的一致性副本（由 `sqlite3.Connection.backup()` 从只读真库导出，含 WAL 已提交内容）；夹具一律经真实写咽喉 `POST /api/v1/api-configs` 建、脚本收尾删行并复原默认位

---

## 0. 结论先行

1. **第八轮两个 P1 的主体已闭合**：能力过滤确实先于排序（`is_default=1` 的转写行也不会被选中），池空转为响亮失败且展示侧 / 执行侧 / 启动闸三处文案同源；无 pin + 女声人设已能真正注入女声，prefill 也确实吃到表单草稿。
2. **但「能力过滤」是按型号名正则排除，不是按能力判定**：一枚真实转写实例只要型号名不含 `whisper|paraformer|sense-voice|fun-asr|asr` 词元，就会被当作配音实例选中——实测 `gpt-4o-transcribe` 被选为配音实例（R1）。
3. **同族对齐（`voiceFamilyKey` 词干相等）没有供应商侧核实通道**，且 `deriveGenderVoice` 自身不设防、完全依赖调用方的 `injectUsable` 闸（R2、R3）。
4. **角色库到配音的继承链在真实数据上是空转的**：21 个角色的 `characters.voice` 全为 `NULL`，八级链的 `character` 级在生产库上永不命中（R4）。
5. **`showAudio` 门控仍无任何自动化覆盖**（R5）；另有两处小口子：`is_default` 只认真布尔 `true`（R6）、折叠态侧栏看不到版本徽标（R7）。

---

## 1. 判据与实测口径

| 判据 | 实测方式 | 结果 |
|---|---|---|
| 能力过滤先于排序 | 副本库造两行同 `is_default=0/priority=0`，转写行 id 更小 | 命中配音行（转写行 id 更小也不被选）✅ |
| 默认位不越过能力过滤 | 把转写行 `is_default` 抬为 1 | 仍命中配音行 ✅ |
| 池空响亮失败 | 域内只留转写行 | `inst=null` + `blocked` 列明被排除行；执行侧 `resolveAudioEndpoint` 抛错且文案 === `audioBlockedText(blocked)`；展示侧 `audioBlocked` 非空 ✅ |
| 域内无行的原语义 | 置空整个域 | `inst=null` 且 `blocked=null`（不误报「被转写占满」）✅ |
| 真实数据择优（未加夹具） | `openai_audio` 三行 id 3/7/39 同 `is_default=0/priority=0` | 命中 id=3 `FunAudioLLM/CosyVoice2-0.5B`，不再命中 id=39 `whisper-1` ✅ |
| 无 pin + 女声人设注入 | 真实默认实例 `aliyun_bailian_tts/qwen-audio-3.1-tts-flash`（`extra.voice=longanhuan_v3.1`）+ 角色 113「主播」`meta.gender=female` | `gender=female`、`genderVoice=longanhuan_v3.1`、`needsAck=false`、`genderBlocked=null` ✅ |
| prefill 真吃草稿 | 同项目分别传 `draft={character_name:'主播'}` / `{character_name:'鹿宝'}` | 主播→female 并注入女声；鹿宝→无性别档案不注入 ✅ |
| 族外令牌不被放宽 | 新建 `extra.voice=charlie_v9` 的默认实例（同型号，候选目录全为 `longanhuan*`） | `genderBlocked=unaligned`、`genderVoice=null`、`needsAck=true`；启动闸 `error` 非空且给可读解释 ✅ |
| 目录外显式令牌 | `_params.audio.voice='totally_bogus_voice'` | `checkExplicitVoice` 与 `assertLaunchVoice` 均拒绝启动 ✅ |
| 按设计豁免 | 同上族外令牌场景勾选 `ack_default=true` | 放行（`error=null`）——属既有裁定，见第 4 节 |

---

## 2. 指派文档四条的现场核对

指派任务书给出的四条位置在当前树上有三条不成立（应属更早快照的描述，或已被本轮修复吸收）。逐条按现状重述：

- **原第 1 条「`with_continuity` 跳过角色卡配音档案继承（`pipeline/actions/tts.ts:144-147`）」**
  现状：`tts.ts` 全文无 `with_continuity` 命中；`with_continuity` 只出现在 `pipeline/actions/ai-text.ts:49,54`、`routes/runs.ts:95`、`services/continuity/resume.ts:98,104`、`services/continuity/route-bridge.ts:84`，均在剧本文本与承接包层，不参与声线取值。角色卡声线继承的唯一取点在 `apps/server/src/pipeline/actions/tts.ts:217`。
  → 原缺陷不成立；真实残留问题改列为 R4（继承链空转）。

- **原第 2 条「`services/run-params.ts:33-59` 的 `deriveCharacterVoice` / `resolveInstanceVoice` 生产零调用方＝死脚手架」**
  现状：两个标识符在 `apps/server/src` 与 `apps/server/scripts` 全域零命中；该文件现有导出为 `RunParamsError:12`、`PARAM_GROUPS:20`、`RunParams:23`、`RULES:41`、`validateRunParams:90`、`normalizeRunParamsOrThrow:155`、`readRunParams:166`。
  → 已清理，无需处置。

- **原第 3 条「`normalizeRunParamsCore` 不查 `audio.voice` 且 null 同形导致热调删不成」**
  现状：`apps/server/src/services/run-params.ts:63-79` 的 `audio.voice` 规则为 `nullable: true` + `noCoerce: true` + ASCII `test`，注释明确「热调传 null = 清除集级覆盖回落项目设置/模板默认」，非 ASCII 与数字笔误在写入侧即拒。
  → 已闭合。本轮补测另证：非法令牌在执行前也被 `checkExplicitVoice`（`services/voice-effective.ts:413`）与 `assertLaunchVoice`（同文件 `:444`）双道拒绝，见第 1 节表末两行。

- **原第 4 条「`RunFormModal.vue:537` `showAudio` 门控无测试」**
  现状：成立，位置修正为 `apps/web/src/components/run/RunFormModal.vue:139`（computed 定义）、`:322`（提交前 `_params` 组装条件）、`:534`（`v-if` 渲染门控）；`apps/server/scripts` 全域无 `showAudio` / `RunFormModal` 命中。
  → 保留为 R5。

---

## 3. 本轮新增残渣

### R1 转写排除依据是型号名正则，不是能力

- **现状**：`apps/server/src/adapters/audio-select.ts:48` 的 `ASR_MODEL_RE = /whisper|paraformer|sense[-_ ]?voice|senseaudio|fun-asr|(^|[\/._-])asr($|[\/._-])/i`，`:50-51` 的 `isTranscriptionModel` 仅做该正则测试，`:73-74` 据此把行移入 `excluded`。逐名判定实测：`whisper-1=true`、`qwen3-asr-flash=true`、`gpt-4o-transcribe=false`、`nova-2=false`、`FunAudioLLM/CosyVoice2-0.5B=false`。副本库中 `priority=-100` 排最前的 `gpt-4o-transcribe` 被选为配音实例。
- **影响**：登记为转写用途、型号名不含上述词元的实例（OpenAI `gpt-4o-transcribe` / `gpt-4o-mini-transcribe`、Deepgram `nova-2`/`whisper` 之外的自定名、Google `speech` 系）仍会被配音链选中，静默把配音请求发到转写端点——与第八轮 P1-A 同类，只是触发面从「本库那一行」缩到「族外命名的行」。
- **建议处置**：把判据从名字正则换成登记形态的能力位。可选其一并在 `apps/server/src/db/schema.ts` 的实例 `extra` 约定或 `apiProviders` 目录侧落一个显式字段（如 `capabilities: ['tts'|'asr']`），`pickDubbingInstance` 改为「无能力位声明时按 `service_type` + 型号名正则兜底，声明过就只认声明」；无论选哪种，都要把「名字兜底」写进同一处文案，让 `blocked` 与 `excluded` 的解释能说明「按什么依据判定」。
- **涉及文件行号**：`apps/server/src/adapters/audio-select.ts:48,50-51,69,73-74`

### R2 同族对齐无供应商核实通道

- **现状**：`apps/server/src/services/voice-effective.ts:345` 先按候选全等判 `injectUsable`，`:347-351` 再在不等时用 `voiceFamilyKey`（`:210`，去掉 `_v\d+` 版本后缀取词干）找同词干候选，命中即把实例令牌**追加进候选集**并认可可用。实例配 `longanhuan_v3.1`、目录只有 `longanhuan_v3.6` 时即判可用。
- **影响**：「同族 = 该端点真实可服务」目前是代码注释里的假设，未经任何目录或供应商核验。若某端点只服务目录新版令牌，注入后仍会在供应商侧吃 400，且面板已显示为可用声线（对用户是「界面说可用、跑了才失败」）。
- **建议处置**：二选一并写进注释真源——(a) 认可范围收紧为「仅候选集内全等」，同族只用于**展示标签/性别推断**，不用于放宽可用位；(b) 保留放宽，但在 `voiceCandidatesInfo` 侧接入 kit 的型号声线目录做存在性核验，核验不可用时降级为 R2 现状并在 `VoiceInfo` 上带一个「未核实」位供面板标注。
- **涉及文件行号**：`apps/server/src/services/voice-effective.ts:210,345,347-351`

### R3 `deriveGenderVoice` 自身不设防，安全性全在调用方

- **现状**：`apps/server/src/services/voice-effective.ts:215-227`，纯函数层传入异族实例令牌 `charlie_v9` + 女声需求时直接返回 `hits[0]`（实测得到 `longanhuan_v3.6`）；真实路径之所以没出问题，只因为 `:359-360` 的调用点用 `fallback && injectUsable` 兜住。
- **影响**：任何新增调用点漏判 `injectUsable`，就会把「实例声线」换成目录里另一个性别人声而不报错——正是本轮被拦下的那类静默换声。
- **建议处置**：把闸下沉进函数本身（增传入 `usable: boolean` 或让函数自行核对候选全等/同族），调用点只判一次；或在该函数上方补一条最小行为用例钉住「候选集外的实例令牌必须返回 null」。
- **涉及文件行号**：`apps/server/src/services/voice-effective.ts:215-227,359-360`

### R4 角色卡 → 配音的继承链在真实数据上空转

- **现状**：副本库（=真库一致性快照）21 行 `characters` 的 `voice` 列全部为 `NULL`，`meta.gender` 非空仅 1 行（id=113 主播 female），`voice_desc` 非空 10 行但不进链（`apps/server/src/pipeline/actions/tts.ts:410-411` 注明该字段已拆出、不下发 TTS）。取点在 `apps/server/src/pipeline/actions/tts.ts:217`。
- **影响**：八级声线链的 `character` 级在生产数据上永不命中，多角色对白片子的音色差异只能靠 `line.voice_hint` 或整集统一声线；「角色库配好声线就自动按角色配音」这条承诺实际没有数据支撑。
- **建议处置**：分两刀——先在角色编辑面板把 `voice` 做成「按当前默认配音实例候选挑选」的必填/强提示位（避免自由文本落到不支持的令牌）；再补一条按角色分声线的最小可跑用例（两角色两句台词，断言产出两个不同 `voiceSource='character'` 的音频资产）。若裁定 v0.4.x 不做，就把该承诺从文案里撤下，避免与 R1 同类的「界面承诺、运行不符」。
- **涉及文件行号**：`apps/server/src/pipeline/actions/tts.ts:217,410-411`；`apps/server/src/services/voice-effective.ts:295`（展示侧只反映实例档，不反映角色档）

### R5 `showAudio` 门控零自动化覆盖

- **现状**：`apps/web/src/components/run/RunFormModal.vue:139`（`activeGroups` 决定是否含音频组）、`:322`（提交组装 `_params` 的条件）、`:534`（`v-if` 渲染条件）；`apps/server/scripts` 全域无覆盖。
- **影响**：三处共用一个 computed，任一处改动（例如把渲染条件换成按步骤判定）都会让「配音参数面板不出现」或「未渲染却提交 `audio` 组」，而这类错位不会有任何测试报警——历史上正是同形缺陷（门控字段用错键）导致入口不渲染且误触中止。
- **建议处置**：补一枚隐藏画布级用例：给定含配音步骤与不含配音步骤的模板各一，挂载表单组件断言 `showAudio` 与 `.rc-*`/音频区块存在性、以及提交体是否含 `_params.audio` 的一致性；口径与 `docs/records/配音声线具式化-验收报告.md` 既有的「隐藏画布 ≠ 可见表面」标注一致。
- **涉及文件行号**：`apps/web/src/components/run/RunFormModal.vue:139,322,534`

### R6 `POST /api-configs` 的 `is_default` 只认真布尔

- **现状**：`apps/server/src/routes/api-configs.ts:186` 为 `isDefault: body['is_default'] === true ? 1 : 0`（PUT 侧 `:319` 同形）。本轮首次建夹具传 `is_default: 1`，落库为 0，导致该实例未成为默认实例（脚本的前提断言当场判红才发现）。
- **影响**：任何以 `1`/`'1'` 提交默认位的调用方（脚本、外部集成、前端若走数字）会「勾了默认但没生效」，且响应 201 无任何提示。与 `services/continuity/resume.ts:98` 那种兼容 `1 / '1' / 'true'` 的宽松读法形成口径不一致。
- **建议处置**：与前端提交形态对齐后二选一——统一收 `true`（并在 `hint`/文档写明拒收数字），或按既有宽松读法接受 `1/'1'/'true'`。若选前者，非法形态应显式报错而非静默落 0。
- **涉及文件行号**：`apps/server/src/routes/api-configs.ts:186,319,434-438`

### R7 折叠态侧栏看不到版本徽标

- **现状**：版本徽标落在 `apps/web/src/App.vue` 侧栏页脚 `.foot .ver`（新增），而 `apps/web/src/style.css:653` 的 `.side.collapsed .foot { display: none }` 使折叠态整个页脚不显示。实测：折叠态元素 rect 为 0×0，展开态 48×23（文字 `v0.4.0`）。
- **影响**：把侧栏折叠使用的用户仍然「在界面里看不到版本」，只能进 设置 → 关于 查看。
- **建议处置**：若裁定折叠态也要可见，需要改 `apps/web/src/style.css`（本轮改动白名单之外，未动）——最小做法是折叠态保留 `.foot .ver` 并只隐藏其余页脚文字；否则维持现状并在关于面板作为唯一常驻入口。
- **涉及文件行号**：`apps/web/src/App.vue:188-194,209-221`；`apps/web/src/style.css:653`

---

## 4. 按设计豁免（会表现成「仍然静默」，但不是缺陷）

- **勾选「确认使用平台默认声线」后仍会播出实例声线**：`services/voice-effective.ts:484-497` 的确认通道放行，实测族外令牌场景 `ack_default=true` → `error=null`。这是既有裁定（知情沿用），不属 R 项。
- **目录无枚举的自由文本音色供应商不判显式令牌**：`checkExplicitVoice`（`:413`）在无候选时直接放行——无对照真源，放行是正确语义。
- **`_params` 形态非法时闸让位**：`:466` 判 `validateRunParams.errors` 非空即不拦，交给建 run 链路的 `bad_params` 精确报错。
- **声线闸解析失败时降级放行**：`:452-456` 有意为之（噪音不误杀启动），但会留 `log.warn` 痕迹。

---

## 5. 建议处置顺序

1. R1（能力位替代名字正则）——唯一还会造成「把配音发到转写端点」的实质缺口。
2. R5（`showAudio` 用例）——最便宜，且是历史缺陷的同形复发面。
3. R3 + R2（闸下沉 + 同族认可收紧/核实）——同一次改动内收口，避免两处判据漂移。
4. R4（角色声线位 + 多角色用例）——需产品裁定「做承诺」还是「撤文案」。
5. R6（默认位契约对齐）——与外部供应商凭据 UI 工作流合并处理，别在两条线上各改一半。
6. R7（折叠态可见性）——需 `style.css` 改动授权。

---

## 6. 关键证据索引

- 实例择优与池空：`apps/server/src/adapters/audio-select.ts:48-94`（末行号 94；门禁 `lineCount` 口径为 95 行）；`apps/server/src/services/tts.ts:59-60`（执行侧同源抛错）
- 展示侧与闸：`apps/server/src/services/voice-effective.ts:295-385`（`resolveEffectiveVoice`）、`:413-435`（`checkExplicitVoice`）、`:444-497`（`assertLaunchVoice`）
- 面板呈现：`apps/web/src/lib/voice-echo.ts:43,58-66`；`apps/web/src/components/run/RunVoicePanel.vue:74,77,218,235`
- 实测脚本（临时，本轮收尾自删）：`.superpowers/tmp-audit/vfy-r9/r9-p1-verify.mts`（断言 17 通过 / 2 判红，判红项即 R1 与脚本自身的 prefill 判据设计问题）、`.superpowers/tmp-audit/vfy-r9/r9-p1-extra.mts`（断言 11 通过 / 0 失败）
- 全量门禁：`pnpm probe:ci` 于副本库副本 workspace 跑出 `TOTAL 8539`、109 探针、`跳过 19`、`RC=0`（日志 `.superpowers/tmp-audit/vfy-r9/ci.log`；「跳过 19」的逐枚归属未复核，列为未验证项）
