# 验收报告：配音声线显式化（「女主播男声」缺陷链）

本文件含两轮独立验收记录：

- **【第二轮】修复轮复验（2026-12-11）**——当前有效判定，见第一节。
- **【第一轮】验收第一刀（2026-12-11）**——修复前的基线与发现（F1–F8），保留作对照。

---

# 【第二轮】修复轮复验（只验证，不改代码）

- 验收对象：`master` `f17a0a8` + 修复轮未提交工作树（`git status --porcelain` 16 项：新增 `apps/server/src/services/voice-effective.ts`、`apps/server/scripts/probe-voice-effective.ts`；修改 `tts.ts、routes/runs.ts、services/run-params.ts、services/batch.ts、services/run-prefill.ts、routes/characters.ts、scripts/probe-endpoints-contract.ts`、前端 `RunFormModal.vue、api.ts、EntityFormModal.vue、use-entities.ts` 等）
- 判据来源：本轮任务书 12 条逐条判定 + 第一轮 F1–F8 的收口情况
- 验收人：测试验收（数字全部自跑自数；未复述实现方结论）
- 日期：2026-12-11
- **总判定：部分通过**——第一轮定为必修的 F1（批量入口静默回落）、F2（目录按 provider 遮蔽性别）、F3（注入未核实令牌）、F4/F5/F6/F7 **全部实测收口**；直启与批量两条主入口已闭合到执行链层。**仍存在 P0 残留：编排链（`POST /workflows/:id/start`）与轻松创作/画布入口依旧未装闸**（本轮在执行层实测确证，见 N1）；第 8 项 UI 因浏览器输入通道不可用，像素级与响应式交互**未验证**。

## 口径与手段（本轮）

| 手段 | 口径 |
| --- | --- |
| 自写独立复验探针 | `.superpowers/tmp-audit/verify-voice-fix.mts`（收口后按红线自删）。4 节 **142 条断言 → 140 通过 / 2 失败 / 0 跳过**；分节：chain **50/0**、batch **28/2**、gate **36/0**、null **26/0**。2 条 FAIL 是刻意写的「编排链缺闸」执行层断言（见 N1），非夹具失误 |
| 执行链证据（第一轮盲区已补） | 不只查 HTTP 状态与落库 `input`：克隆真实 run 行 + 经产品写咽喉 `writeTextAsset` 建台词资产 + `createStepContext` 后 `await tts(ctx)`，全程替换 `globalThis.fetch` 记录**实际下发给供应商的请求体 `voice`/`speaker`** 与资产 `params.voiceSource`。仅放行 `verify-(openai|volc|ali).invalid` 三台夹具主机，其余一律 500 |
| 隔离与零计费 | `isolatedEnv('voice-fix', {bridge:['templates']})` → 一次性临时目录 + 独立 `studio.db`；项目/实例/角色/run **全部经真实 HTTP 端点建立**（无直插 DB）；真实库 `data/studio.db` 只读其**副本**（`node:sqlite` `readOnly`，避开与在跑服务的 WAL 争用），未产生任何计费写入，未调用任何 TTS/图像供应商 |
| 实现方探针复跑（我本机计数） | `probe-voice-effective` **80/0**（与自报一致）、`probe-endpoints-contract` **98/0**、`probe-m3` **105/0**、`probe-m19` **408/0**——全绿 0 失败 0 跳过 |
| 五环门禁复跑 | `pnpm -r typecheck` → `apps/web typecheck: Done / exit 0`；`check:schema` → `schema parity ok`；`format:check` → `All matched files use Prettier code style!`；`check:comments` → 957 文件通过（扫描面 server/src 353、server/scripts 264、web/src 340，阈值 500）；`validate:templates` → 20 份 / 143 步 · 0 错误 0 警告 |
| 真实库生产事实（只读副本实测，非假设） | 默认音频实例 `#32 aliyun_bailian_tts / qwen-audio-3.1-tts-flash / longanhuan_v3.1`；`#3 openai_audio / FunAudioLLM/CosyVoice2-0.5B / extra.voice=:alex` 为 active 非默认；**无 `siliconflow_audio` 实例行**；15 个角色中 **0 个带 `meta.gender`**；抽查项目 `settings.audio` 全为 `null`；`schedules` 表 **0 行**；无项目绑定 tts 模板 |
| 浏览器 | 内置浏览器真实页面（API 127.0.0.1:3001、Web 127.0.0.1:5273）：`activate()` 后取得真实排版视口 2560×1392，DOM 可读、网络面板可用；**指针输入事件本轮不落地**（详见「未验证」），无任何写操作提交 |

## 逐条检查项

| # | 检查项 | 判定 | 证据 |
| --- | --- | --- | --- |
| 1 | **M1 已修**：工厂模板钉 `audio.provider` 后，展示生效声线 / 端点 / 执行链是否一致；钉死 provider 无实例时 tts 是否仍抛错（要执行链实测） | **通过** | chain 节 5 场景全部拿到**请求体级**证据。A（钉 `openai_audio`、默认实例是 `aliyun_bailian_tts`）：prefill 返回 `providerKey=openai_audio` + 8 枚带性别候选 + `needsAck=true`；显式选 `…:anna` → 执行链实际下发 `voice=FunAudioLLM/CosyVoice2-0.5B:anna` 且落在 openai 夹具主机，资产 `voiceSource=run`——展示/端点/出音三者同源。C（钉 `openai_audio` 但删光该 provider 实例）：prefill `source=unset`、launch `400`、ack 后 `202`，但执行链抛 `未配置 openai_audio 类型 api_configs（Settings → AI 配置）` 且**零供应商请求**（不静默改用其他 provider）。D 另证：`settings.audio.provider` 为旧别名时执行链取到的是归一后 `openai_audio` 的实例值 |
| 2 | **批量闸已装**：复现上轮场景；批量是否不再静默用全局默认；拦截形态是否符合批量 API 契约；批量语义是否完好 | **通过** | batch 节 28/2。同模板同输入：直启 `400 / voice_required`，`POST /projects/:id/batches` 也由 `201 建 2 run` 变为 **`400 / voice_required` 且文案指明「第 1 组输入」**，**零残留 batch 行、零残留 run 行**（闸在建形之前）。契约面保持：`bad_schedule`、`bad_input`（等长校验 / 空 inputs / 非对象组）、`bad_template` 错误码逐一不变；3 组批次 `total=3` + `schedule.max_concurrent` + `batchSeq=1,2,3` 正常；混合批次在第 2 组拦截；双人设批次逐 run 注入 `…:anna`；角色名不做起名匹配（`小雨的同事` 不误命中）；无 tts 步的 `topic-radar` 批次照常创建且**不写 `_params`**（闸不误伤） |
| 3 | **provider 别名归一**：`settings.audio.provider` 存旧别名时展示与执行是否一致 | **通过** | chain-D：库中**不存在** `siliconflow_audio` 实例行的真实形态下，prefill 展示 `providerKey=openai_audio / source=settings`，执行链下发 `voice=…:diana` 且 `voiceSource=settings`，且不额外写 `_params`（不产生隐式覆盖）。旁证：`voice-effective` 与 kit `resolveEndpoint` 同用 `normalizeProviderKey`，gate 节 F 用 `aliyun_qwen_tts → aliyun_bailian_tts` 再验一次归一 |
| 4 | **降级有日志**：voice-effective 与 run-prefill 两处 catch 是否加日志且仍「降级不拦启动」 | **通过** | gate 节：向模板注入抛错声线配置 → `assertLaunchVoice` 返回 `{injectVoice:null, error:null}`（不拦启动），日志出现 `warn · scope=voice-effective · 声线闸解析失败，本次启动降级放行`。run-prefill 走源码级核对：catch 内先 `log.warn('预填声线块解析失败，本表单静默缺省声线块', …)` 再 `voice = null`，无 rethrow（不阻断表单） |
| 5 | **目录枚举按模型优先**：CosyVoice 案例下性别标注不再被 provider key 遮蔽 | **通过** | gate 节目录计数：`openai_audio + FunAudioLLM/CosyVoice2-0.5B` → **8 枚候选、女声 4 枚、`modelScoped=true`**（`:alex` 在目录中确为男声、`:anna/:bella/:claire/:diana` 为女声）；不给模型时退回 provider 级 **6 枚、性别全为 null**；`volcengine_audio + seed-tts-2.0` → 4 枚 / 女 2。第一轮 F2 的「同模型在 `siliconflow_audio` 下有性别标注、在 `openai_audio` 下没有」已消除 |
| 6 | **性别注入可用性闸**：注入前是否确认该令牌在目标端点可用；上轮 `v3.1→v3.6` 换值风险是否消除 | **通过** | chain-F（真实缺陷现场形态）：实例现配 `longanhuan_v3.1`，该模型目录只有 `longanhuan_v3.6` → 现配值 ∉ 候选 ⇒ `genderVoice=null`、`needsAck=true`、launch `400`；勾选确认后执行链**原样下发 `longanhuan_v3.1`，未被替换成未核实的 v3.6**。gate-G1 独立复现同分支；G3 证同性别沿用不漂移（volcengine 实例级男声 + 男声人设 → `genderVoice=zh_male_m191_uranus_bigtts`，`needsAck=false`）；G4 证异性别才换（实例男声 + 女声人设 → 注入 `zh_female_vv_uranus_bigtts` 并 `202` 落库） |
| 7 | **角色性别入口**：`EntityFormModal` 的「性别」能否真写 `characters.meta.gender` 并被推导链读到；无新增列/迁移；路由是否只收受限值 | **通过** | gate 节写面实测（全经产品端点）：POST 便捷字段 `gender` → 落到 `meta.gender`；PUT 改 `male` 生效；PUT `null` 删除该键；PUT `不详` → **`400 / bad_gender`**；`kind='scene'` 忽略 gender；`meta` 里写中文「女」被归一（且仍按闸要求确认）。结构核对：`PRAGMA table_info(characters)` **无 gender 列**（无迁移，与红线一致）。推导连通：chain-B 女声人设 + 输入命中角色名 → 自动注入 `…:anna` 并落 `_params` |
| 8 | **启动页 UI**：声线块是否首屏可见；手填声线后来源标签是否即时更新并清掉残留报错 | **部分通过 / 交互层未验证** | **源码结构（已前移）**：`RunFormModal.vue:593` 的 `<div v-if="showAudio" class="voice">` 现在**先于** `:679` 的 `<TemplateInputFields>`，前面只剩标题行/模板描述/可选能力警示 → 第一轮 F4 的「内容位置 1270px vs 弹窗可视 1115px」的成因（15 项输入把声线块挤到下沿）已从顺序上消除。**响应式逻辑（已实现）**：`voiceSourceLabel` computed（:116-119）在手输非空时立即返回「本集覆盖」；`watch([adv.voice, voiceAck])`（:249-251）在 `err === VOICE_GATE_MSG` 且补齐任一条件时清空残留报错。**未验证部分**：真实弹窗内的像素级位置量测、以及手输后标签/报错的实际联动——本轮浏览器页签指针事件不落地（见「未验证」），且上轮报错残留与不联动现象无法在本轮复现或排除，故不给通过 |
| 9 | **null 清空语义**：`audio.voice` 声明 nullable 后能否用 null 清掉集级声线；是否有回归 | **通过** | chain-E 热调：`PATCH /runs/:id/params {audio:{voice:null}}` → `200`、`_params.audio` 中 key 被真删、`applied` 记 `{group:'audio',key:'voice',from:'…:anna',to:null}`、`_params_log` 追加留痕；随后执行链回落到项目设置 `…:diana`（清空确有下游效果），不是上轮的 `200 / applied=0 / 值不变`。回归向：null 不改其他 key；热调改声线仍写 from/to 留痕；勾选确认不会误删既有 `voice` |
| 10 | **回归探针被动过**：逐行比对 `probe-endpoints-contract.ts`，确认无既有断言被弱化/删除/放宽 | **通过** | 逐行 diff 只见一处实质变化：`GAP_BASELINE 124 → 122`（**收紧**，缺口基线下降）；无断言删除、无 `expect` 放宽、无 SKIP 引入。我本机复跑计数 **98 通过 / 0 失败 / 0 跳过**（与第一轮同值，说明覆盖面未缩水） |
| 11 | **上一轮已通过项的回归**：无 tts 模板零声线块且不出现 `voice_required`；存量 run 续跑/热调/`_params_log` 不变；`ack_default` 不参与声线解析且不能用字符串绕过；上次 run 覆盖不污染下次生效值 | **通过** | null 节 26/0：`topic-radar` prefill `overrides.voice=null`、launch `202` 且从不返回 `voice_required`、批量亦不写 `_params`；`POST /runs/:id/resume` → `202` 不被闸拦（存量 run 语义不变）；旧形 talking-clip run（无覆盖）执行链仍出实例声 `…:alex` + `voiceSource=instance`（缺陷现场同形未破）；`ack_default` 传 `'true'` / `1` / `false` / 未登记键 → 全部 `400 / voice_required`（字符串不能绕过）；prefill 显示 `lastRunVoice=…:diana` 而生效值仍 `…:alex / instance`（提示位不放行），裸重启仍 `400` 且零写入 |
| 12 | **文档回写**：报告 §7.3 的 `voiceSource='params'` 是否改为 `run` | **通过** | `docs/analysis/2026-12-11-agent-intelligence-gaps.md` §7.3 已写 `voiceSource='run'`，与实现（新增 `run` 档位）一致；第一轮 F7 收口 |

## 关键发现（本轮新增/残留）

- **N1（P0，本刀未收口，执行层确证）**：闸只装在 `routes/runs.ts:81-82` 与 `services/batch.ts:64-65` 两处，**编排链 `POST /workflows/:id/start`（`services/workflow.ts:373` 直接 `createRunRow({...first.inputs})`）与轻松创作/画布的建 run 点仍无闸**。batch 节两条刻意 FAIL 即此证据：女声人设走编排链首段 run → `_params=null`，执行链实际下发 `voice=FunAudioLLM/CosyVoice2-0.5B:alex`、`voiceSource=instance`——与缺陷现场同一后果。第一轮建议的「把闸下沉到 `createRunRow` 前的公共咽喉」未采纳，仍是**按入口点装**，全仓可枚举到 6 处 `createRunRow` 调用点。
- **N2（P1，闸外溢的副作用）**：`services/schedule.ts:111-141` 与 `services/eval-service.ts:56` 现在经由**有闸**的 `createBatch`。后果：无人值守的排程/评测若跑 tts 模板且未显式带声线或 ack，将由「静默用全局默认出音」变成**整批抛错 → `status:'failed'`**（`log.error('schedule … createBatch failed')`）。这是正确的方向但属未声明的行为变化。**今日无真实受害者**（实测 `schedules` 0 行、无项目绑定 tts 模板），需在排程真正启用前决定：给排程模板级默认声线，还是在排程入口明确拒绝未确认的 tts 模板。
- **N3（P2）**：显式声线**不做候选校验**。null 节实测：ASCII 自由文本 `verify-not-a-real-voice` 被接受并**原样下发供应商**；`voice:123` 经 `run-params` 的 string 规则被强转成 `'123'` 接受。用户手输错拼时会在真金白银的调用上失败，且表单不给提示。
- **N4（P2）**：非 ASCII 显式声线被 `isProviderVoice`（仅允许 `^[\x20-\x7e]+$`）**静默丢弃** → 执行链回落到实例声 `…:alex` 并把资产标成 `voiceSource=instance`。用户填了值却拿到别人的声音，且溯源标签看起来像「本来就用实例」——与本轮已修的「静默回落」同类，只是触发条件极窄（中文声线名）。
- **N5**：UI 层（第 8 项）缺一次可见表面的实测收口；不是产品缺陷，是本验收通道的证据缺口。

## 未验证 / 阻塞

- **像素级首屏量测 + 手输联动交互**：**未验证**。内置浏览器页签 `document.visibilityState === 'hidden'`；`activate()` 能拿到真实排版视口（2560×1392）但**指针事件不落地**——对 `启动流水线`（`.btn.primary`，元素 `getBoundingClientRect` 命中测试返回自身、`disabled=false`）与侧栏导航链接，分别用 `automation.click`、`ax.click`、`automation.invoke('click',{includeSnapshot})` 共 5 次尝试，DOM 均无变化、`document.activeElement` 仍是 `BODY`、控制台零错误。按红线不用脚本合成点击绕过、不切设备、不换通道。因此第 8 项只给到源码结构级证据。
- **截图证据**：**未取到**（同上，`screenshot` 需真实可见表面）。故本轮未创建 `docs/test-evidence/`。
- **勾选确认后的真实启动（真实库 + 真供应商）**：**未做**。会在真实库建 run 并触发联网检索/配音计费，越红线；同路径已在隔离环境用替换 fetch 走到执行链并断言请求体，服务端侧证据完整。
- **候选较多时 `datalist` 的下拉交互**：**未验证**。需要一个带 8 枚候选枚举的默认实例，改真实实例配置属越界写；候选数据本身与 `#voice-candidates` 绑定已在第一轮实测，本轮在服务端补齐 8/6/4 枚计数。

## 必修清单（下一刀）

1. **把闸下沉到公共咽喉**（修 N1）：在 `createRunRow` 之前统一判定（或让 `workflow.ts:373`、轻松创作 `creation/*`、画布入口全部经由同一闸），并补一条覆盖编排链/轻松创建的执行链断言，杜绝「再加一个入口就漏装」。
2. **决定排程/评测的未确认批次语义**（修 N2）：显式选择「排程模板必须带声线，否则保存即拒绝」或「排程继承项目默认」，避免哪天启用 `schedules` 后整批静默 `failed`。
3. **显式声线加候选校验或失败前置提示**（修 N3）：至少在 `run-params` 拒绝非白名单值或给表单一个「不在该模型候选内」的软警示；`number` 不应被静默转成字符串令牌。
4. **非 ASCII 声线显式报错**（修 N4）：目前被 `isProviderVoice` 静默丢弃并伪装成 `voiceSource=instance`；应改成可见的校验失败。
5. **一次可见表面的 UI 实测**（修第 8 项证据缺口）：需在 Browser 面板打开（页面可见）时量 `.voice` 相对 `.dlg .body` 的 `getBoundingClientRect().bottom` 与 `.body.clientHeight`，并手输一次声线看标签/报错联动。

## 交付结论

**本刀可交付，但不能按「缺陷链已全链闭合」对外收口。**

- 已闭合（实测到请求体层）：直启入口 `POST /projects/:id/runs`、批量入口 `POST /projects/:id/batches`；别名归一、目录按模型优先、注入可用性闸、性别写入口、null 清空、降级留痕、文档回写；且第一轮 5 项通过结论无回归，五环门禁与四支实现方探针我本机复跑全绿。
- 未闭合（必修）：编排链 `POST /workflows/:id/start` 与轻松创作/画布入口——**用户如果走编排或轻松创作，「女主播男声」原样复现**。这是第一轮 F1 的同一半段，本轮只装了批量。
- 证据缺口（非缺陷）：UI 首屏与响应式联动的渲染层实测、像素截图。

---

# 【第一轮】验收第一刀（基线，修复前）

- 验收对象：`master` `f17a0a8` + 未提交工作树（`apps/server/src/services/voice-effective.ts`、`apps/server/scripts/probe-voice-effective.ts` 为新增；`pipeline/actions/tts.ts`、`routes/runs.ts`、`services/run-params.ts`、`services/run-prefill.ts`、`apps/web/src/components/run/RunFormModal.vue`、`apps/web/src/lib/types/api.ts` 为修改）
- 判据来源：`docs/analysis/2026-12-11-agent-intelligence-gaps.md` §7.3（逐条 7 项）
- 验收人：测试验收（独立重跑/重算，未复述实现方结论）
- 日期：2026-12-11
- 总判定：**部分通过**——直启链路（`POST /projects/:id/runs`）的缺陷链已被真实堵住、无兼容回归；但批量与编排入口仍静默回落全局默认声线（实测复现），端到端「女主播自动配女声」在现行生产实例形态下不成立。本刀不可按 §7.3 全量收口。

## 口径与手段

| 手段 | 口径 |
| --- | --- |
| 自写独立探针 | `.superpowers/tmp-audit/verify-voice-accept.mts`（报告收口后按红线自删），4 节 66 条断言：launch 26 / exec 9 / gaps 20 / compat 11。运行时 **65 通过 / 1 失败 / 0 跳过**，唯一 FAIL 是刻意写的端到端缺口断言（见 F2） |
| 隔离方式 | `isolatedEnv('voice-accept', {bridge:['templates']})` → 一次性临时目录 + 独立 `studio.db`；项目/实例/角色全部经真实 POST 端点建立，未直插 DB |
| 零计费 | 进程内 `globalThis.fetch` 全程替换：非配音请求一律 500，配音请求返回合成字节；断言只查 HTTP 状态、落库 `input`、资产 `params` 与实际下发的请求体 `speaker` |
| 实现方探针复跑 | `probe-voice-effective` 46（pure 26 + http 20）、`probe-m3` 105、`probe-m19` 408、`probe-endpoints-contract` 98——与我重跑后的运行时计数逐一对齐，全绿 0 失败 0 跳过 |
| 五道门禁（我本机重跑） | `pnpm -r typecheck` Done/exit 0；`check:schema` schema parity ok；`format:check` All matched files use Prettier；`check:comments` 957 文件通过（扫描面 353/264/340）；`validate:templates` 20 份 / 143 步 · 0 错误 0 警告 |
| 前端 | 在已运行的 dev 面（API 127.0.0.1:3001、Web 127.0.0.1:5273，服务当前工作树代码）用内置浏览器操作真实渲染 DOM；未提交任何写操作（该会话 21 次 fetch/xhr 全为 GET，POST 计数 0） |

## 逐条检查项

| # | 检查项 | 判定 | 证据 |
| --- | --- | --- | --- |
| 1 | 启动页含 `tts` 步模板的「配音声线」字段在默认展开区可见；生效值 provider/model/voice + 来源标注；来源为全局实例时有明确警示 | **通过（截图未取到，见下）** | 真实项目 85（赛事预测）+ 真实默认实例。DOM 层级 `span.voice-t → div.voice-h → div.voice → div.body`，`div.voice` 不在 `<details>` 内（`voiceInsideDetails=false`，折叠区 `open=false` 且仅含 出图尺寸/视频清晰度/单镜时长/LLM 温度，旧「配音音色」项已移除）。区块文本：`配音声线 · 全局实例 · 本集生效：longanhuan_v3.1（实例 aliyun_bailian_tts/qwen-audio-3.1-tts-flash） · 当前声音来自平台默认实例（…），可能与出镜人设不符；需显式选声线或确认后才可启动 · 确认使用平台默认声线`。候选真源到位：`#voice-candidates` 内 1 项 `longanhuan_v3.6 / 龙安欢（… · 女声）`，input 已绑定 |
| 1b | 提交前拦截（前端不再静默放行） | **通过** | 补齐必填（发布日期经主题日期控件选 2026-12-12、材料来源=自动、赛事=意甲 佛罗伦萨 vs 卡利亚里）后点「启动」→ 内联报错 `本模板的配音将使用平台默认声线，且无法按人设性别推导：请显式选择配音声线，或勾选「确认使用平台默认声线」后再启动`，网络面板无 `POST /runs`（未建 run、未触供应商） |
| 2 | `run.input._params.audio.voice` 写入 + `assets.params.voiceSource='run'`；项目级为 `settings`；`params→run` 改名自洽 | **通过** | 探针 exec：run 级覆盖资产 1/1 句，`voiceSource='run'`、`voice=zh_female_cancan_uranus_bigtts`，且供应商请求体 `speaker` 等于该令牌；项目级 → `voiceSource='settings'` 且 `speaker=zh_female_vv_uranus_bigtts`；launch 节确认项目级不写 `_params`（不产生多余覆盖）。改名自洽性：新档位是**增补**而非重命名（`VoiceChainSource` 同时保留 `params` 与 `run`）；全仓按 source 字面量分支的消费点只有 `tts.ts`（写库）、`creation/gen/execute.ts`（不传 `runVoice`，画布/轻松创作仍是旧标签）、m19 探针（断 `clone`/`instance`）；`VOICE_SOURCE_LABEL` 只服务 prefill 的 `VoiceSourceId`（不含 `params`），无 `undefined` 展示风险 |
| 3 | 无静默回落：三分支（性别推导注入 / `ack_default` 确认 / 明确报错带可执行指引）全部实测 | **通过** | ① 报错：`400 / voice_required`，指引含「选声线 / 勾选确认 / 项目设置 settings.audio.voice」三条；② 确认：`_params.audio.ack_default=true` → `202`，且服务端未擅自写入 `voice` 值；③ 性别注入：带 `meta.gender` 的角色 + 输入值命中角色名 → `202` 且自动写入 `zh_female_vv_uranus_bigtts`；未命中角色名 → 回到确认闸 |
| 4 | 防污染：上次 run 的覆盖不自动改变下次生效值 | **通过** | 上次用 `zh_female_cancan_uranus_bigtts` 后，新 prefill `lastRunVoice` 出现在提示位，而生效值仍 `voice=zh_male_m191_uranus_bigtts / source=instance`；裸重启仍 `400 / voice_required`（提示位不构成隐式放行） |
| 5 | 兼容面：无 `tts` 步模板零影响；存量 run 快照/续跑语义不变；热调只影响未执行步骤且留 `_params_log` | **通过** | `topic-radar` → `overrides.voice=null` 且从不返回 `voice_required`（其 `400` 是自身必填校验）；无 `_params` 的旧形输入执行 `tts` 仍降级 `instance`（缺陷现场同形：`voiceHint/speaker` 均空）；`POST /runs/:id/resume` → `202` 不被闸拦；热调改声线 → `_params.audio.voice` 更新且 `_params_log` 追加 `{group:'audio',key:'voice',from,to,source:'user'}`；`ack_default` 可热调且不误删既有 `voice`；非白名单键/非法值仍 `400` |
| 6 | 已知遗留：闸只装在直启入口，批量与轻松创作/编排链未装闸——实测是否仍静默用全局默认声线 | **未通过（实测确证）** | 同模板同输入：直启 `400 / voice_required`，而 `POST /projects/:id/batches` → `201` 建 2 条 run，两条 `input` **完全没有 `_params`**（`#12:params=false #13:params=false`）→ 执行链按实例出音；`POST /projects/:id/workflows` + `POST /workflows/:id/start` → `200`，首段 run 同样无声线无确认凭证。UI 侧「批量运行」按钮即 `batchApi.create → POST /api/v1/projects/:id/batches`（`lib/api/projects.ts:165`），而赛事口播模板定位就是「一场一批」 |
| 7 | 性别推导端到端到底走了多远 | **未通过（仅到确认闸）** | 机制本身成立：`match-day-brief` + 角色 `meta.gender=female` + 输入命中角色名 → `202` 并注入 `zh_female_vv_uranus_bigtts`（探针 gaps）。但真实边界把它压回确认分支：真实库 15 个角色中 **0 个带 `meta.gender`**，无「主播」角色行，项目 `settings.audio` 全为 `null`；界面无处编辑 `meta.gender`（素材页无该字段入口）→ 用户当前的赛事口播项目仍只会看到「需确认」，不会自动变女声 |

## 关键发现

- **F1（P0，本刀必修）**：启动闸只覆盖 `POST /projects/:id/runs`。批量（`/batches`）与编排链（`/workflows` + `start`）经 `createRunRow` 内部建 run 的路径**实测未装闸**，仍静默使用全局默认声线。用户实际用法（赛事口播「一场一批」）正落在未装闸面 → 与缺陷现场同一后果。
- **F2（P1）**：端到端「女主播自动女声」在**缺陷现场实例形态**下不成立。供应商目录枚举按 **provider key** 分档而非按模型：真实库 #3 `provider=openai_audio / model=FunAudioLLM/CosyVoice2-0.5B / extra.voice=:alex` 拿到的是 openai 的 6 枚**零性别标注**候选（实测推导结果 `null`），而同一模型在 `siliconflow_audio` 下有 8 枚候选（男 `alex/benjamin/charles/david` + 女 `anna/bella/claire/diana`）。目录里明明写着 `:alex` 是男声，却被 provider 分档遮蔽。探针唯一 FAIL 即此断言。
- **F3（P1）**：现行默认实例形态下推导会**改令牌**。真实默认实例 `aliyun_bailian_tts/qwen-audio-3.1-tts-flash` 配的是 `longanhuan_v3.1`，目录该模型只有 1 枚候选 `longanhuan_v3.6`（女声）→ 命中女主播时注入的是 `v3.6`，与现配值不同，而 kit 侧注释明确该令牌直连可用性未核实；男主播则 0 候选必走确认。注入值未经可用性验证，存在「为修声线反而把配音跑挂」的风险。
- **F4（P2）**：区块渲染在 `.body` 内容位置 1270px 处，而弹窗可视高 1115px（`scrollHeight=1551`）→ 在 2560×1392 视口下仍需向下滚动才看得到；「默认可见」目前只成立到「不需展开折叠区」，不成立到「首屏可见」。字段越多的模板（赛事口播 15 项输入）越明显。
- **F5（P2）**：手输声线后，来源标签仍显示 `全局实例`、「本集生效」行仍是 `longanhuan_v3.1`——不随用户输入实时改判；且此前报错文案残留不刷新（`err` 只在提交时赋值）。不危害放行正确性（提交时以 `adv.voice` 为准），但会让人怀疑自己有没有选上。
- **F6（P2）**：集级声线**不可清除**。`audio.voice` 未声明 `nullable`，`PATCH /runs/:id/params` 传 `null` 被白名单跳过（实测 `200 / applied=0 / 值不变 / 不写留痕`）；想回落到项目/实例只能改成别的令牌。既有语义、非本批引入，但本批把「声线」变成一等公民后，这条限制落到了用户头上。
- **F7（P2，文档一致性）**：`§7.3` 写的是 `assets.params.voiceSource='params'`，实现是新增 `run` 档位并记 `'run'`（`params` 档已被模板步骤参数占用）。实现自洽且更准确，需回写验收文档；另注：存量 run 若原本带 `_params.audio.voice`，重跑后 `voiceSource` 由 `settings` 变 `run`（纯标签变化，生效值不变）。
- **F8（观察）**：`seed-audio*` 模型在 kit 的火山协议里走 `synthVolcAudioCreate`，该路径**不消费 `voice`**。实现方探针的 HTTP 夹具正是 `model='seed-audio-1.0'`，因此其用例无法证明声线真的到达出音请求。我的 exec 节改用 `seed-tts-2.0` 并断言请求体 `speaker`，才把这一环补上。

## 未验证 / 阻塞

- **截图证据**：未取到。内置浏览器页签处于 `visibilityState=hidden / attached=false`（Browser 面板未打开），`screenshot` 需真实可见表面；按红线不切设备、不换通道绕过。上表 1/1b 的判定基于真实渲染 DOM 的量测与文本读取，属「真实表面 + 结构级」证据，非像素级证据。
- **UI 勾选确认后真实启动**：未做。勾选 `ack_default` 后点「启动」会在真实库建 run 并触发联网检索/配音（计费），越过本刀红线；服务端侧同路径已由探针 `202` 实测。
- **候选下拉在枚举较多 provider 下的交互**（4/8 枚候选的可见与选用）：未做 UI 实测。原因是需要一个带枚举的默认实例，改真实实例配置属越界写；服务端候选数据与 `datalist` 绑定已实测（当前真实实例恰好只有 1 枚候选）。

## 建议的最小修复清单（按优先级）

1. 把 `assertLaunchVoice` 装到**所有**新建 run 的产品入口：`POST /projects/:id/batches`（逐条 input 判定，或在批次层给一次统一确认并如实落到每条 run）、`POST /projects/:id/workflows` + `POST /workflows/:id/start`，以及轻松创作/画布的 `createRunRow` 调用点。闸的判定入口建议下沉到 `createRunRow` 前的公共咽喉，避免再加入口时漏装。
2. 目录枚举与性别标注改为**按模型优先、provider 兜底**取值（至少让 `openai_audio + CosyVoice2` 命中带性别标注的 8 枚），使缺陷现场形态也能推导（修 F2）。
3. 注入性别声线前加可用性闸门：仅当候选令牌与实例当前模型确属可用集合（或同性别沿用现配令牌）才注入，否则回确认分支，避免把 `v3.6` 这类未核实令牌塞进真实调用（修 F3）。
4. 给人设性别一个编辑入口（素材/角色面板补 `meta.gender`），否则第 7 项对用户不可达；同时把 `§7.3` 的 `params` 口径回写为 `run`（修 F7）。
5. 低成本 UI 修正：把声线块提到必填输入之前或做吸顶/自动滚动（F4）；输入声线后即时把标签改为「本集覆盖」并清理残留报错（F5）；如需支持清除集级声线，给 `audio.voice` 声明 `nullable`（F6）。

## 证据位置

- 两轮探针运行日志与门禁日志曾置于 `.superpowers/tmp-audit/`（第一轮 `accept-full.log`、`gate1-5*.log`；第二轮 `verify-voice-fix.mts` + `vv-chain/batch/gate/null.log`、`p-*.log`），按「临时物用完自删」红线在交付后删除；关键断言原文已内联在本报告与最终答复中。
- 独立探针脚本（`verify-voice-accept.mts`、`verify-voice-fix.mts`）同步删除；节结构与判据已完整记录在本文，可据此重写。
- 无截图产物，故未创建 `docs/test-evidence/`。

---

# 【第三轮】未交付判定 —— 本席改派实施，交接说明

第三轮任务书改派为「实施『一句话任务』」（验收结论与实施记录见 `docs/acceptance.md` 同名一节），因此 **P1-1（执行链与闸不同构）/ P1-2（仍存在静默男声通道）/ P1-3（排程暂停原因不可见）的复验本轮不出判定**，上一轮结论继续生效：**可交付，但不得宣称已完成**。

明确未收口的检查项（不留悬念）：

- `regress` 节自写探针重跑：上一轮后台任务运行 1500s 被系统终止，输出仅剩 `Killed`，**无可用计数** → 该项维持未验证。
- `verify3b-ack.mts --section=nocat`：未执行 → 维持「未验证」。
- 任务书所称落档 `docs/analysis/2026-12-11-voice-gate-feedback-triage.md` **在本仓不存在**（`P1-1` / `voice-gate-feedback` 全仓 grep 无命中），`web/references/capability-map.yaml` 同样不存在 → P1-* 的原文判据未落档，后续复验只能按任务书正文口径执行。

实施轮顺带复跑的既有闸回归（本轮实测，只能作「P1-* 修复未回退」的旁证，不等于第三轮判据）：`probe-voice-effective` **126/0/0**（上一轮同一探针为 80/0，断言净增 46 条，未见删改或放宽）、`probe-m3` **105/0/0**、`probe-m14` 全部通过、`probe-m19` **408/0/0**、`probe-endpoints-contract` **98/0/0**（`GAP_BASELINE` 维持 119 未上调）。

---

# 【第八轮】启动页可见表面实测（用户已授权，只验收不修）

**被验对象**：工作区未提交版本 = `HEAD f17a0a8`（master）+ 修复席今日未提交改动。`git diff --stat HEAD` 对三个关键文件的结果：`RunVoicePanel.vue` **0 行差异**（mtime 12-12 10:09 仅时间戳，内容与 HEAD 一致）、`RunFormModal.vue` **+65/-9（未提交）**、`voice-effective.ts` 属未提交改动集。→ 本轮结论只对当前工作区成立，`RunFormModal.vue` 的声线整合若被回退则结论失效。

**验证入口**：`http://127.0.0.1:5273/projects/75`（vite dev，活源码）。**排除的假目标**：`http://127.0.0.1:3001/` 由服务端托管 `apps/web/dist`，`dist/index.html` mtime 12-11 15:36 早于 `RunVoicePanel.vue`，且 grep dist 资源无「无效引用」字样 → 旧包，不作验收目标。5273 侧经 `/src/components/run/RunVoicePanel.vue` 取回内容含「无效引用」×2、`instanceGhost`×5 → 确认是当前源码。

## 一、视口现状（任务项 1，先取证不猜）

三次独立测量（含 `activate()` 成功后、含 `select_page(bringToFront:true)` 成功后），原文一致：

```
NATIVE_BROWSER_VIEWPORT_UNAVAILABLE: In-app Browser did not provide a visible surface with
a positive viewport within 1005ms (operation=screenshot, viewport=2560x1392, visible=false,
attached=false, cdpAttached=true, visibilityState=hidden). Open the in-app Browser before
retrying this visual action. take_snapshot remains available for structural inspection.
```

| 取证 | 实测值 |
|---|---|
| `await tab.activate()` | 无异常返回（成功） |
| `await tab.automation.invoke('select_page',{bringToFront:true})` | `{"pageId":10,"selected":true,"url":"http://127.0.0.1:5273/","title":"百工工作室"}` |
| `tab.screenshot()`（激活后） | 上述原文错误，`visible=false, attached=false, cdpAttached=true, visibilityState=hidden` |
| 页面自报 | `{"vis":"hidden","hidden":true,"w":2560,"h":1392,"dpr":1}` |
| `agent.browsers.list()` | `["in-app"]` —— 本会话无 controller / Sites canvas 可选 |
| `automation.click(uid)` | 返回 `{}`，无 DOM 变化、无网络请求（CDP 指针点击在隐藏面上静默空转） |

**结论**：本会话**不存在可见表面**。截图不可得；按红线未使用脚本合成点击冒充可见交互（页面内 `element.click()` 仅用于驱动 DOM 层状态迁移，全部结果在本文标注为「隐藏画布」）。

**需要的具体用户动作**（任一即可解锁，非替代方案）：
1. 在本对话右侧/底部打开 **Browser 面板**（in-app Browser），并**保持其为可见渲染状态**（面板被折叠、被切到别的工具标签页、或窗口最小化都会让 `visibilityState` 回到 `hidden`）；
2. 打开后无需手工操作页面，回复「面板已打开」即可 —— 预期 `visibilityState=visible`、`attached=true`，`screenshot()` 随即放行；
3. 若面板已可见仍报同一错误，则需要用户把该页签切到前台（点击页签本身），因为 `bringToFront` 被 SDK 明确限定为「不改变前台呈现」。

## 二、隐藏画布层实测（**层级声明：隐藏画布 DOM 断言 ≠ 可见表面，不得据此判定界面已验证**）

真实产品路径证据：网络记录共 23 条 fetch/xhr，全部命中 `127.0.0.1:5273`，`nonLocalHosts=[]`；含 `GET /api/v1/templates/match-day-brief/prefill?project_id=75`（→200）与 `GET /api/v1/templates`。

| 检查项 | 实测（逐字） | 判定 |
|---|---|---|
| 声线面板默认可见（无需展开高级选项） | `.voice` 位于 `.body` 内第一个字段族，先于「期号 / 发布日期」节点（DOM 顺序断言 `order=true`）；`getBoundingClientRect` → `top=281, height=185, offsetParent!==null` | 通过（DOM 层） |
| 「本集生效」行 | match-day-brief：`本集生效：longanhuan_v3.1 （实例 aliyun_bailian_tts/qwen-audio-3.1-tts-flash）`；元素 `<p class="muted voice-eff">` | 通过（文案可读） |
| 来源 chip 与实际生效通道一致 | match-day-brief：`<span class="voice-src">全局实例</span>` 与实际默认实例 id=32 一致；**mengbao-episode / quick-video：chip 同为「全局实例」，但生效通道是 api_config id=39「Pollinations Whisper（对白转写 ASR）」model=whisper-1 voice=alloy** | **不通过**（见发现 A/C） |
| 候选 datalist | match-day-brief：`voice-candidates` 共 1 项 → `longanhuan_v3.6 \| label=龙安欢（longanhuan_v3.6 · 女声）`（带性别标注）；mengbao-episode：6 项，`label` 均无性别（供应商目录未登记 gender，实测「带性别0个」） | 记录（数据面缺口，非前端缺陷） |
| needsAck 警示行 | `当前声音来自平台默认实例（aliyun_bailian_tts/qwen-audio-3.1-tts-flash（longanhuan_v3.1）），可能与出镜人设不符；需显式选声线或确认后才可启动。` | 通过 |
| ack 复选框 | `<label class="voice-ack"><input type="checkbox"> 确认使用平台默认声线 </label>`，`checked=false` | 通过 |
| 性别推荐行「→ 性别自动选用」 | **未呈现**。人设 `主播`(id=113, female) 已被服务端识别（`gender=female, genderCharacter=主播`），但 `genderVoice=null` → 行不渲染，界面既不推荐也不解释 | **不通过**（见发现 B） |
| 选候选声线后的状态迁移 | 输入框置 `longanhuan_v3.6` → chip `全局实例`→`本集覆盖`；警示行与 `.voice-ack` **同时消失**（`hasAck=false`）；出现按钮 `设为项目默认[dis=false]`；行文案改 `本集生效：longanhuan_v3.6 （实例 aliyun_bailian_tts/qwen-audio-3.1-tts-flash）` | 通过（与 `RunVoicePanel.vue:175` 注释口径一致） |
| 「设为项目默认」按钮 | 仅在本集覆盖态出现，`disabled=false`；**刻意未点**（点击会写 `settings` 项，越出本轮「不得修改设置项」约束） | 未执行（授权受限） |
| 幽灵克隆态（ghost clone） | `GET /api/v1/voice-clones` → `items: []`，默认实例存的是普通令牌 → `instanceGhost` 在当前真实数据下**无法自然出现**；构造它须改 API 实例 `extra.voice`，触碰「不得修改设置项」红线 | **未验证** |
| 打印未被实际使用令牌的另一处 | 手输任意非法令牌（污染现场实测 `"1"`）→ 面板显示 `本集生效：1 （实例 …）`，无候选校验、无「无效」提示、`<!--v-if-->` 推荐位不渲染；`RunFormModal.vue:323-325` 原样透传 `audio.voice = voice`，ghost 预检（`:408-411`）只覆盖 `source==='instance' && cloneIssue!=='ok'` | 观察项（手输是 `:133` 承诺能力，但缺「不在供应商目录」轻提示，失败点后移到 tts 步骤） |
| 控制台 | `total=2`：`debug:[vite] connecting...`、`debug:[vite] connected.` → **0 error / 0 warn** | 通过 |
| 真点「启动」是否产出预期请求 | DOM 层点击 `启动` → 表单先报 `请填写必填项「发布日期」`（el-date-picker 忽略程序赋值），**未到声线闸预检、未到 `/runs`**；网络记录 `POST=0` | **未验证**（见第四节） |
| 零写入复核 | `GET /api/v1/runs?project_id=75` → 共 2 条，最近 1 小时新建 0；全库取样 7 条，最近 1 小时新建 0 | 本轮未建 run（可见性所限，非未做建 run 验收的理由） |

## 三、发现（含 file:line 归属，本席不修）

**发现 A｜P1｜出厂模板 `defaults.audio.provider=openai_audio` 使配音落到 ASR 配置，展示侧与执行侧同错**
- 实测（只读服务调用，出网计数 0）：
  `mengbao-episode  defaults.audio.provider=openai_audio | 执行侧端点=openai_audio/whisper-1 voice=alloy | 展示侧=openai_audio/whisper-1 instanceVoice=alloy source=instance | 候选6个 带性别0个 | needsAck=true`
  `quick-video 同上`；对照 `match-day-brief defaults.audio.provider=null → 执行侧=aliyun_bailian_tts/qwen-audio-3.1-tts-flash voice=longanhuan_v3.1（展示侧同）`。
- 根因链：`voice-effective.ts:313` 的 `providerPref` 取到模板 `defaults.audio.provider` → `:317 defaultAudioInstance(providerPref)`（`:216` 起）过滤 `serviceType='audio' AND is_active=1 AND provider_key='openai_audio'`，`order by is_default desc, priority asc limit 1`；真实库中三条 `openai_audio` 行 `is_default=0, priority=0` 全等 → **排序无决胜键，选中哪条不确定**，本次命中 id=39 的转写（whisper-1/alloy）配置。`tts.ts:50-58` 的 `resolveAudioEndpoint` 走同一 `resolveEndpoint('audio', …)`，故两侧一致 —— 这不是显示/执行分叉，而是**真跑配音会真的送 `model=whisper-1, voice=alloy`**。
- 用户可见后果（即本轮判据「chip 与实际生效通道一致」失败）：chip 显示「全局实例」，而用户认知中的默认配音实例（id=32 aliyun_bailian_tts）永不出现。
- 修复方向归属修复席裁量（本席只报告）：`audio` 与 `transcription` 的 `serviceType` 归类，或给 `openai_audio` 行确定 `is_default/priority`，或让 `defaultAudioInstance` 具备稳定决胜。

**发现 B｜P1（承诺功能空转）｜人设性别女声推荐在真实数据下恒不落地，且无界面解释**
- `match-day-brief` 带 `input={character_name:'主播'}` 直调 `resolveEffectiveVoice`：`gender=female / genderCharacter=主播 / genderVoice=null / needsAck=true`；`候选=[longanhuan_v3.6:female] | 实例声线=longanhuan_v3.1 | 实例声线在候选内=false`。
- 负例对照：`input={character_name:'不存在的角色'}` → `gender=null` → 证明 `female` 确实来自新增的 id=113 行，断言非恒真。
- 根因：`voice-effective.ts:346 injectUsable = instVoice ? candidates.some(c => c.value === instVoice) : candInfo.modelScoped` → 实例登记 `longanhuan_v3.1` 而声线目录登记 `longanhuan_v3.6`，`:347 genderVoice` 被闸为 `null`。**闸的行为符合设计**（禁止把不在本实例候选内的令牌注入），但结果是本轮判据「人设含性别应显示「→ 性别自动选用」」不成立，且界面只给「可能与出镜人设不符」的泛化警示，不解释「已识别到性别但无法选用」。
- 叠加结构缺口：`prefill` 每次选模板只取一次且不携带表单输入 —— 路由 `apps/server/src/routes/templates.ts:78` 只校验 `project_id`，`run-prefill.ts:241` 用的是 `draftInput`（模板默认 + last_run）；实测在「出镜人物名」输入「主播」后 `prefillCount 1→1`。→ **即便目录对上，手输人设也无法触发性别推荐**。

**发现 C｜P2｜`needsAck` 时「启动」按钮仍 `disabled=false`**（实测 `[dis=false]`），拦截发生在 `submit()` 预检（`RunFormModal.vue:402-421`）与服务端权威判定。这是设计选择（提示带修正指引优于静默置灰），不判缺陷；但因此该预检文案必须靠一次真实提交才能取证，本轮未取到（见第四节）。

## 四、未做 / 未验证（附精确所需授权）

1. **可见表面截图：0 张**。原因见第一节；所需动作：用户打开并保持本会话 in-app Browser 面板可见。
2. **选「主播」后真点启动、观察建 run 与闸行为：未做**。三重原因：(a) el-date-picker 必填项无法程序赋值，前端校验先拦；(b) 即使放行，`routes/runs.ts:106` 建 run 即 `engine.startRun`（无 dry-run 参数），`manual-ingest.ts:33` 返回而非 park，下一步 `ai_text` 会打供应商 —— 与「零出网 / 不要真的跑配音任务」冲突；(c) 修复席正在跑全量 CI，此时向真库写 run 行会污染其基线。所需授权：「在无并发 CI 的窗口，允许建 1 条 run 并立即中止（或允许我先填好发布日期所需的手工点击）」，届时才能取到 `VOICE_GATE_MSG` 的界面实证。
3. **「设为项目默认」点击后效：未做**（写 settings 项越红线）。所需授权：点名允许改写该项目该项，并约定复原作者状态。
4. **幽灵克隆态（无效引用文案、ack 行隐藏、ghost 预检）：未验证**。当前真库无克隆记录、默认实例非克隆令牌；所需授权：点名允许把某测试 API 实例的 `extra.voice` 临时置为 `clone:<不存在id>`，验后由本席或修复席还原。
5. **执行侧真跑行为：仅只读服务推断**（`resolveAudioEndpoint` 返回值），未发真实 TTS 请求 —— 出网计数 `出网次数=0`、`最终出网次数=0`（fetch 记录式桩）。

## 五、交付结论

- **启动页可见表面这一项现在是：隐藏画布验证**（可见表面**仍未验证**，`visible=false, attached=false, cdpAttached=true, visibilityState=hidden`）。
- 本轮范围内已判定的通过项（均限隐藏画布层）：面板首屏可见、警示行与 ack 复选框文案与状态、候选选后闸解除迁移、`本集生效`文案、控制台 0 错误、零出网、零写入。
- **判不通过的验收项 2 条**：来源 chip 与实际生效通道不一致（发现 A）；人设性别推荐不出现且无解释（发现 B）。
- 临时产物 `.superpowers/tmp-audit/vfy-r8/`（`probe-instance.mts`）已按红线自删；未触碰其它席位目录；`docs/test-report.md` 未删除未移动，仅在文末追加本节。

---

# 【第九轮】v0.4.0 冻结基线终验 + P1 独立复现（真实库冻结）

- 日期：2026-12-12 · 基线树：`f17a0a8` + 工作区 54 改 / 16 未跟踪 · 本席未提交任何改动
- 目标（中途按追加背景调整）：从「验收实现」改为「建立并验收一个可信的 v0.4.0 冻结基线」
- 取证目录：`.superpowers/tmp-audit/vfy-r9/`（副本库 + 副本 workspace + 两个 mts 脚本 + 门禁日志），本轮收尾自删
- 铁约束执行结果：真实库 `data/studio.db` 取证前后 md5 恒为 `2fa0b989d0619ca4c4b63e8a9c08a8be`（本席零写入）；两次脚本 `globalThis.fetch` 记录式桩出网计数均为 **0**；未执行 `git checkout` / `restore` / `reset` / `commit`；未动 `apps/web/src/components/config/` 5 文件；本节仅追加，未删改前八轮内容

## 一、全量终验与门禁

| 项 | 结果 |
|---|---|
| `pnpm probe:ci`（副本库 + 副本 workspace，11:02:44→11:13:53） | **RC=0** · `TOTAL 8539 / 669.6s / 109 探针 / 跳过 19` · 无 FAIL 行 · `--strict-skip` 未判红 |
| 断言数口径 | 探针自报的累计断言行数，非用例条数；「跳过 19」逐枚归属未复核（需 verbose 重跑约 11 分钟）→ 列为未验证 |
| 五环静态门禁（终态树，含本轮改动） | `pnpm -r typecheck` / `pnpm check:schema` / `pnpm check:comments` / `pnpm --filter @acs/web format:check` / `pnpm --filter @acs/server validate:templates` **全部 rc=0**；comment 门禁扫描 969 文件（server/src 356 · server/scripts 268 · web/src 345） |
| 单文件行数红线 800 | 门禁 `lineCount` 口径（`probe-m26.ts:34-38` 的 `split(/\r?\n/).length`，对以换行结尾的文件比 `wc -l` 多 1）：`system-settings/index.vue` **793**（改前 750）、`App.vue` **222**、`audio-select.ts` **95**、`voice-effective.ts` **508**（本节原记 791/221/94 为 `wc -l` 口径，11:32 按门禁口径更正并重扫） |
| ⚠️ 覆盖缺口 | probe:ci 全绿对应 **11:13:53 的树**；11:16–11:21 另有 6 个 server 侧文件被改（`apps/server/package.json`、`pnpm-lock.yaml`、`adapters/video-capabilities.ts`、`db/seed.ts`、`scripts/probe-m32.ts`、`scripts/probe-music-multi.ts`），**未被全量终验覆盖** → 冻结前建议复跑 |

## 二、P1-A（能力过滤）独立复现——副本库 + 真实写咽喉

夹具经 `POST /api/v1/api-configs` 建（4 行），脚本收尾删行并复原 `is_active`；复查 `%夹具%` 零残留。

- 空池：`inst=null` 且 `blocked=null`（域内无行保持「未配置」原语义，不误报被转写占满）✅
- 域内只剩转写行：`inst=null` + `blocked.instances` 列明被排除行；执行侧 `resolveAudioEndpoint` 抛错，且错误文案 === `audioBlockedText(blocked)`；展示侧 `audioBlocked` 非空 → 三处同源 ✅
- 同形复现第八轮缺陷（两行同 `is_default=0/priority=0`，转写行 id 更小）：命中配音行 ✅ → **能力过滤确实先于排序**
- `is_default=1` 的转写行：仍不被选中 ✅ → 默认位不越过能力过滤
- 真实数据（不加夹具，`openai_audio` id=3/7/39 同 `is_default=0/priority=0`）：命中 **id=3 `FunAudioLLM/CosyVoice2-0.5B`**，不再命中 id=39 `whisper-1`；`mengbao-episode` 展示侧同样指向 CosyVoice2 ✅ → 第八轮 P1-A 现场形状已修
- **鉴别力检验判红（R1）**：新建 `model=gpt-4o-transcribe, priority=-100` 排最前的真实转写行 → **被选为配音实例**。`isTranscriptionModel` 逐名读数：`whisper-1=true`、`qwen3-asr-flash=true`、`gpt-4o-transcribe=false`、`nova-2=false`、`FunAudioLLM/CosyVoice2-0.5B=false` → 过滤依据是 `ASR_MODEL_RE` 型号名正则，**不是能力元数据**
- 扩展键不是能力信号：带 `extra.asr_model='whisper-1'` 的配音实例仍被认可 ✅（与该文件注释口径一致）

## 三、P1-B（声线-性别脱节）独立复现

- 无 pin + 人设「主播」（`characters.id=113`，`meta.gender=female`）+ 真实默认实例 `aliyun_bailian_tts/qwen-audio-3.1-tts-flash`（`extra.voice=longanhuan_v3.1`）：`gender=female/主播`、**`genderVoice=longanhuan_v3.1`**、`needsAck=false`、`genderBlocked=null` ✅ → 第八轮「推荐女声恒不落地」已修
- 同族对齐负例（**闸未放宽**）：新建同型号但 `extra.voice=charlie_v9` 的默认实例 → `genderBlocked=unaligned`、`genderVoice=null`、`needsAck=true`；`assertLaunchVoice` 不注入且返回可读 error（「不允许静默使用平台默认声音…」）✅；勾选 `ack_default=true` 后按既有裁定放行（属豁免，见残渣清单第 4 节）
- prefill 真吃草稿：同项目 `draft={character_name:'主播'}` → female 并注入；`draft={character_name:'鹿宝'}`（无性别档案）→ 不注入 ✅（首轮脚本用「不带 draft」作对照判红，属判据设计失误：模板默认 input 已含主播，非产品缺陷）
- 目录外显式令牌：`_params.audio.voice='totally_bogus_voice'` → `checkExplicitVoice` 与 `assertLaunchVoice` 双道拒绝，错误文案列出候选 ✅
- 数据面决定性事实（写入残渣清单 R4）：真库 21 行 `characters.voice` **全为 NULL**，`meta.gender` 非空仅 1 行 → 八级链的 `character` 级在生产数据上永不命中
- 断言计数（自跑自数）：`r9-p1-verify.mts` 17 通过 / 2 判红（R1 与上述 prefill 判据失误）；`r9-p1-extra.mts` 11 通过 / 0 失败（其中 4 条首轮判红系本席把 `is_default` 传成数字 `1` 未生效，改传真布尔后通过 → 该契约问题记为 R6）

## 四、禁触面与真仓现场

- `apps/web/src/components/config/` 5 文件仍为外部工作流持有，mtime 依次为 10:08 / 10:09 / 10:16 / 11:05 / **11:27**（`ApiConfigForm.vue` 在本席接手后被改）。按第十轮指示：**不判失败，只标事实**——该文件确在你接手后被外部工作流改动，请 Leader 确认冻结提交时是否仍按排除处理。
- 真仓 `workspace/templates` 仍 20 份、11:10 后无新文件；`validate:templates` 报 20 份 / 143 步 / 0 错误 / 0 警告。
- **冻结未完全生效的反证**：`data/studio.db-wal` mtime 由 11:01 变为 **11:10:40**（收尾再读到 **11:25:35**），说明「已冻结」的真实库仍在被外部写入。本席未写它。（进程归属见第十轮收尾节的更正：监听 3001 的是 **12-11 14:20:31** 启动的 `tsx src/index.ts`（PID 36688），本节原记「12-12 09:43 启动」有误——09:43:40 那个 `--watch` 实例 PID 33260 当前无监听端口、无子进程。）
- 库面事实（交评审席定性，本席不判）：一致性副本中 `pipeline_runs` 仅 128/137/139/141/142/143/144（**run#147 不存在**），max rowid=144；`projects` 仅 40/64/69/70/75/79/80/86，max rowid=86（低于用户所述 97）。首次只拷主文件读出 10 runs / 13 projects，与真库 mode=ro 的 7/8 矛盾 → purge 仍只在 WAL 未 checkpoint，已改用 `sqlite3.Connection.backup()` 取一致性快照。

## 五、结论

- **两个 P1 的主体：修好的成立**——能力过滤先于排序、池空响亮失败且三处文案同源、女声注入真正落地、prefill 吃草稿、闸未被放宽、目录外令牌被拦。
- **不成立的「彻底修好」**：转写排除仍是型号名白名单式正则（R1），族外命名的真实 ASR 实例仍可被当配音用；角色声线继承在真实数据上空转（R4）。逐条见 `docs/analysis/2026-12-11-voice-chain-residue.md`。
- **能否当 v0.4.0 冻结基线**：五环门禁在终态树全绿、真库未被本席污染、排除集可按证据显式划出（7 个文件，非 5 个）→ **可按冻结基线处理**，但须先补两件事：probe:ci 复跑覆盖 11:16 后的改动；`git add` 逐文件排除外部批次。详见 `docs/analysis/2026-12-11-v0.4.0-freeze-checklist.md`。

---

# 【第十轮】版本可见性实施 + 文档核对 + 残渣清单落档（验收席改派实施）

- 改动面严格限定指派书给的 5 个文件，实际动 3 个：`apps/web/src/App.vue`、`apps/web/src/views/system-settings/index.vue`、`docs/analysis/2026-12-11-voice-chain-residue.md`（新建）；另落 `docs/analysis/2026-12-11-v0.4.0-freeze-checklist.md`（指派书允许的冻结清单，判断单列更可追溯）
- 未动 `docs/getting-started.md` 与 `docs/portable-packaging.md`——**核对结论是两者都无需改**，证据见下

## 一、应用内版本显示（真缺口，本轮补齐）

版本真源唯一：两处均 `import { version as appVersion } from '<根>/package.json'`；核验 `grep -rn "0\.4\.0" apps/web/src` 零命中（界面无第二处写死）。Vite 构建期内联 JSON，便携包运行期不再依赖该文件存在。

`apps/web/src/App.vue` 渲染片段（`<script setup>` 内的导入 + 侧栏页脚）：

```vue
<script setup lang="ts">
// 版本真源：仓库根 package.json 的 version（与发布 tag 同步递增），界面各处只读该值，不再各自写死
import { version as appVersion } from '../../../package.json'
</script>

<div class="foot">
  agencys · 本地单机<br />
  模板 · 资产 · 闸门
  <span class="ver" title="当前安装版本，与发布版本号同源">v{{ appVersion }}</span>
</div>
```

「关于」面板位置：`设置页内 Tab 末位「关于」`（`apps/web/src/views/system-settings/index.vue`，新增 `TABS` 项 `about` + `sys-about` 卡片，复用既有 `panel` / `rc-card` / `rc-head` / `rc-row` / `rc-note` 原语，**未新增一级导航**，图标用既有 `info`，配色全走主题变量），支持 `?tab=about` 直达。

实测（隐藏画布的布局层，非可见表面）：

| 断言 | 读数 |
|---|---|
| 侧栏徽标文本 | `v0.4.0`；`title="当前安装版本，与发布版本号同源"` |
| 侧栏徽标布局 | 展开态 rect `48×23`、`font-size 11px`、`color rgb(154,168,192)`、`background rgb(15,23,42)`、`border-radius 999px`；折叠态 rect `0×0`（`style.css:653` 的 `.side.collapsed .foot{display:none}` → 记为 R7） |
| 关于 Tab | `tabLabels` 末位「关于」、`tabsOn=["关于"]`、卡片行 `版本 v0.4.0` / `名称 百工工作室 · agencys-content-studio` / `运行形态 本地单机，数据与产物存于本机工作目录` |
| 截图 | **未取得**，可见表面不可用，verbatim：`NATIVE_BROWSER_VIEWPORT_UNAVAILABLE: … (operation=screenshot, viewport=2560x1392, visible=false, attached=false, cdpAttached=true, visibilityState=hidden)`；`tab.activate()` 成功后重试仍同错 |
| 第四处（更新检查 / 版本通道） | **未实现，本轮不造假入口**：全仓无「检查更新」/ `releases/latest` 调用；已在「关于」卡片写明「程序不联网检查更新，升级方式为替换本机程序目录（便携版解压覆盖）」 |

## 二、文档版本号核对（与指派书描述不符，按现场为准）

- `docs/getting-started.md`：全文 **50 行**，`v0.x.y` 形态 **零命中** → 指派书所称「`:112` 下载链接指 v0.3.0」在本仓不成立，无需改动。
- `docs/portable-packaging.md:100`：已是 v0.4.0 且校验值成套更新——`SHA256 A46FDD2668CAE4FC1DD6FB20E2079BD79961622EA404BB45DCE15543B813AD3D`、asset 名 `Baigong-Studio-portable-v0.4.0-win-x64.zip`、`185838281` 字节、解压态 432.9 MB、Release 链接指 `releases/tag/v0.4.0`。该行的 `v0.3.0` 是「上一版」历史链接、`:96` 的 `v0.1.0` 是发版文案模板样例，**均属合法保留，不得删改**。
- 全仓旧版本号扫描（排除 `node_modules` / `.superpowers` / `.qoder/repowiki`）：`0.3.0` 命中仅 4 处——`docs/milestones.md:755,765` 与 `docs/records/local-model-integration-spec.md:11` 说的是 **`@agencys/ai-provider-kit` 的版本**（非本产品版本），加 `portable-packaging.md:100` 的历史链接；`v0.[0-2].[0-9]` 形态仅 `portable-packaging.md` 的模板样例。**没有需要改的旧版本号残留**。
- 已同步到 v0.4.0 的其它面（未改，仅核对）：`README.md:75` 下载链接、`site/index.html` 第 906 / 925 / 1249 / 1255 / 1326 行共 5 处。⚠️ 站点是**硬编码**，发新版须手改 → 已写进冻结清单第 6 节建议。

## 三、残渣清单落档

- 路径：`docs/analysis/2026-12-11-voice-chain-residue.md`
- 条目数：**7 条残渣（R1–R7）+ 4 条按设计豁免 + 指派书原 4 条的现场核对**，每条含现状 / 影响 / 建议处置 / 涉及文件行号
- 指派书 4 条经当前树重测：**第 2、3 条已不存在或已闭合**（`deriveCharacterVoice` / `resolveInstanceVoice` / `normalizeRunParamsCore` 全域零命中；`audio.voice` 白名单已在 `run-params.ts:63-79` 且 `nullable` 语义正确）；**第 1 条位置不成立**（`tts.ts` 无 `with_continuity`，角色声线取点在 `:217`）；**第 4 条成立但行号修正**为 `RunFormModal.vue:139/322/534`
- 本轮新增：R1 转写排除按名不按能力、R2 同族对齐无核实通道、R3 `deriveGenderVoice` 自身不设防、R4 角色 `voice` 全空致继承空转、R5 `showAudio` 零覆盖、R6 `is_default` 只认真布尔、R7 折叠态看不到版本

## 四、门禁与结论

- 五环门禁全 rc=0（明细与扫描文件数见第九轮第一节表，覆盖含本轮改动的终态树）；`format:check` 在本席 2 个 `.vue` 上先 `prettier --write` 再 `--check` 通过
- 补测 `pnpm web:build` **rc=0**（`✓ built in 2.19s`），且版本号在产物内已内联（`apps/web/dist/assets/index-*.js` 命中 `0.4.0`）→ 便携包运行期不再依赖根 `package.json` 存在；`dist/` 被 `.gitignore:3` 忽略，未污染工作区
- 未跑全量 `probe:ci`（依指派书「不需要再判修复对错、不用重跑全量探针」）。但 `probe:ci` 内含的 `split-audit`（≤800 红线）在 11:13:53 跑的是我改动前的树，故按门禁同源判据在**终态树**单独复算：扫 `apps/server/scripts` + `apps/server/src` + `apps/web/src` 共 **970** 个 `.ts/.vue` 文件，`>800` 者 **0 个** ✅；本席两文件 793 / 222。**WATCH**：`apps/web/src/views/easy-create/use-creation-chat.ts` 恰为 800 行——门禁判据是 `> 800`，现绿但零余量，任何后续改动加一行即撞线（非本轮缺陷，交 Leader 排期）。
- 真实库仍未被本席写（收尾复核主文件 md5 仍为 `2fa0b989d0619ca4c4b63e8a9c08a8be`）；但 `data/studio.db-wal` mtime 在本席取证期间二次推进（11:01 → 11:10:40 → **11:25:35**）——WAL 写入不改主文件 md5，故 md5 不变只证「本席没写」，**不证库内容静止**，常驻 3001 server 仍有写通道
- **判定：v0.4.0 版本可见性在界面两处已落地（侧栏 + 关于），文档面无旧版本号残留，残渣清单与冻结清单已落档；「更新检查」通道按事实标注为未实现，未造假入口。可见表面截图仍是唯一未取得的证据层级。**
- 收尾：`.superpowers/tmp-audit/vfy-r9/`（副本库 / 副本 workspace / 两个 mts 脚本 / 门禁与构建日志）本席自删；`docs/test-report.md` 与两份 `docs/analysis/2026-12-11-*` 留档
- 现场进程清单（11:36 实测，本席一律**未停**，均属外部常驻）：`127.0.0.1:3001` ← PID 36688（12-11 14:20:31，`tsx src/index.ts`，父 36468）＝真实库 WAL 的最可能写入者；PID 33260（12-12 09:43:40，`node --use-env-proxy --watch --env-file-if-exists=../../.env --import tsx src/index.ts`）无监听端口、无 node 子进程；`127.0.0.1:5273` ← PID 2000（12-12 09:43:40，vite，本席 DOM 断言所用，端口来自 `apps/web/vite.config.ts:13,20` 的默认值而非本席指定）；`127.0.0.1:5199` ← PID 25580（12-11 14:20:31，`vite --port 5199 --strictPort`）。本席创建的内置浏览器页签（id=11）已关闭，SDK 页签清单复查为空。
- 口径更正：本节及第九轮的行数原按 `wc -l` 记录，现统一为门禁 `lineCount`（`split(/\r?\n/).length`）口径；`docs/test-report.md` 前八轮内容未做任何删改。

---

# 【第三轮】r15 删除归属护栏 + r16 网关声线目录勘误（2026-12-12，只验不改）

- 验收对象：`master` `90bd045` + 未提交工作树（`git status --porcelain` 91 项）。树在本轮期间被实现席两次改动：`adapters/gateway-voice-catalog.ts` @15:24:56（f38c6161→77f108aa）、`services/tts.ts` @15:34:09（68fdb23f→64c958f9）。
- 验收席手段：真实库只读副本（`dbcopy/`）＋探针隔离库（`probe-lib.isolatedEnv`）＋仓库外自建隔离服务（127.0.0.1:3911，`CSTUDIO_DATA` 指向 `uidata/` 副本）＋仓库外只读脚本（`_acs-verify-20261212/scripts/`）。全部数字自跑自数。
- 证据根目录：`_acs-verify-20261212/logs/`（下文文件名均相对该目录）。
- **总判定：有条件通过**——两批实现意图经实测成立；申报数字不可采信；判据 6 的可见画布截图缺证；另暴露一项既有 P0 删除缺陷。

## 1 五闸终态（`final/gate-*.log`）

| 闸 | 命令 | 结果 | 证据 |
| --- | --- | --- | --- |
| typecheck | `pnpm -r typecheck` | 全绿（4 包） | `gate-typecheck.log` |
| schema parity | `pnpm check:schema` | 绿（含环外新增唯一索引 `idx_creation_sessions_start_key`，快照与库一致） | `gate-schema.log` |
| comments 门禁 | `pnpm check:comments` | 绿（外部编号指针命中 0） | `gate-comments.log` |
| templates 双闸 | `pnpm validate:templates` | 出厂 workspace 下 RC=0：闸一 ACTIVE、20 份全落盘、闸二 18 key 闭包、0 错 0 警 | `recheck2/gate-templates.log` |
| format | `pnpm format:check` | 绿 | `gate-format.log` |

templates 闸前两次 RC=1 均为本席环境变量夹具缺陷（`CSTUDIO_DATA` 被当目录拼成 `db/studio.db/studio.db`；`CSTUDIO_WORKSPACE` 指向空目录），非产品问题。

## 2 全量 probe:ci 与申报数字对账（`final/probe-ci-full.log`）

| 项 | 申报 | 本轮实测 | 结论 |
| --- | --- | --- | --- |
| 探针枚数 | 110 | 112（运行 112 枚 / 并发=4） | 差额＝环外新增 `probe-m80`、`probe-creation-diagnosis` |
| TOTAL 断言 | 8567 | 8692（+125） | 环外两枚 44+32=76 可部分解释，余 49 无每探针明细，不可逐项归因 |
| 失败 | 10 | 9（见 §3） | 不可对账 |
| 跳过 | 19 | 19（m25×7、m24×12，逐枚原文见 `final/skip-and-red-inventory.txt` A 节） | 一致 |
| 退出码 | 0 | **1**（有红前提下不可能为 0） | 申报口径自相矛盾 |
| 耗时 | 651s | 938.4s | 见 §6 |

**申报数字不可采信**：失败枚数、总断言、退出码三项对不上；仅 SKIP=19 一致。

### 2.1 逐枚 SKIP 点名（19 枚，全部为既有「待补」申报，非本批引入）

- `probe-m25`（7 枚）：epubToText 端到端、parseDocBuffer 端到端（docx 样本→分章产物）、原子覆写落库往返、adapt_audit action 接线、ffprobe 接线、ASR 接线、多模态接线。
- `probe-m24`（12 枚）：summary upsert 幂等保 id、summary recall types 过滤、summary 钩子开关跨进程生效面、eval 变体展开、target_lang 默认 zh 回归、译名命名规范纯函数、params.lang 透传、buildBilingualSrt 矩阵、翻译契约解析、resolveVoiceChain 七级全链、合规结论写回、合规视图。

原文与逐行位置：`final/skip-and-red-inventory.txt`。

## 3 CI 的 9 枚红＝混版假红（关键结论）

红枚分布（`final/skip-and-red-inventory.txt` B 节）：m19×2、m48×4、m47×1、m78×1、tts-protocol×1。CI 开跑后树在 15:24:56 被改动（`final/tree-fingerprint-stdout.txt` vs `final/tree-fingerprint-close-stdout.txt` 唯一内容差异即该文件）→ 部分探针跑在半旧半新树上。

静止树复跑（`recheck3/`，开闭指纹一致：91 项 / `90bd045` / 集合 sha `7f81f6edea8bf8e9`，@15:39:47→15:40:39）：

| 探针 | CI 时 | 当前树复跑 |
| --- | --- | --- |
| tts-protocol | 38/1 红 | **39 全绿** |
| m78 | 50/1 红 | **52 全绿** |
| m47 | 59/1 红 | **60 全绿** |
| m48 | 1/4 红 | **13 全绿** |
| m19 | 406/2 红 | **408 全绿** |
| voice-effective | — | 218 全绿 |
| m79 | — | 23 全绿 |

→ 9 枚红在最终树上全部转绿（7 枚合计 813 断言，0 失败）；`recheck2` 另证 m38(28)/m39(40)/endpoints-contract(98) 全绿。
→ 结论：本轮无产品红；但**申报的「终态全绿」其证据链不成立**（其 rc=0/失败 10 互相矛盾），真实的全绿证据要由静止树上的复跑给出，本轮已代为补齐这 7＋3 枚。

## 4 逐判据 期望→实测→证据

| # | 判据（期望） | 实测 | 证据 |
| --- | --- | --- | --- |
| 1 | `X-Caller-Id` 归一：ASCII 1–64 接受，非法形态按未声明 | 通过：`readCallerId` 正则 `/^[\x20-\x7e]{1,64}$/`；S6.1/S6.2 绿 | `final/v1-iso-run.log` |
| 2 | H 节：`run.input._caller` 盖戳且不进连续性散列 | **通过**：S6.33 实得 `vfy-run-owner`；S6.29 `effectiveInput` 两侧抹掉 `_caller`＝true；S6.30 散列不受影响＝true；S6.31 负例自证绿 | `final/v1-iso-run.log` |
| 3 | `projects.settings._caller` 创建腿盖戳 | **通过**：POST 带头 → 201，GET 详情 `settings={'_caller':'qoder-web-ui'}`。POST 响应体本就不回显 settings（keys 仅 brief/genre/id/name/templateKey）→ v1 的 S6.18/S6.19 是本席取错面的假红，已在详情面证真 | `ui/http-entry-evidence.log` U2.1/U2.2 |
| 4 | 盖戳不吞用户 settings | 通过：POST 传 `settings.audio.voice=Serena` → 详情 `{'audio':{'voice':'Serena'},'_caller':'qoder-web-ui'}`；PATCH 腿 S6.21/S6.22 绿 | 同上 U2.3c |
| 5 | 未声明标识不写戳 | 通过：无头创建 → 详情 `settings={}`；S6.20 绿 | 同上 U2.4c |
| 6 | 异标识/缺标识删除默认 409 `*_not_owned` | 通过：隔离服务三入口首删均 409，三条文案齐全（`run_not_owned`/`batch_not_owned`/`project_not_owned`） | `ui/run-del-1.json`、`ui/batch-del-1.json`、`ui/proj-del-1.json` |
| 7 | `?confirm_foreign=1` 逐个确认放行 | **通过**：归属闸放行（不再 409）；零 run 无戳批次删除 → 200 `{"ok":true,"batchId":10,"runs":0}`。有 run 的三条 → 400，但失败已不来自护栏，而是 §5 的既有 FK 缺陷 | `ui/run-del-2.json`、`ui/batch2-*.json` |
| 8 | 被拒 purge 只做可恢复归档 | 通过：S6.25 `status=archived`、`deleted_at=null`；S6.26 行仍在 | `final/v1-iso-run.log` |
| 9 | 前端二段确认（取消不重试／同意带参） | 通过：调用序列 `[false,true]`（S6.14）；取消抛 `ApiError(409,'delete_cancelled','已取消：该记录未被删除。')` 且不重试（S6.15）；非归属类 409 不触发弹窗（S6.16）；title=删除二次确认、confirmText=仍然删除、danger=true；文案无内部术语（S6.13） | `final/v1-iso-run.log`、`apps/web/src/lib/delete-ownership.ts` |
| 10 | 四段删除入口均接 `deleteWithOwnershipRetry` | 通过：`RunsPanel.vue:145`（批次）、`:192/:237/:314`（run）、`batch-detail/index.vue:226`、`ProjectDangerModal.vue:56`（purge）；`api/{runs,projects}.ts` 均带 `confirmForeign` 形参 | `final/v1-iso-run.log` S6.10 |
| 11 | 退役型号：retired 硬拒 / scheduled 仅提示 | **通过（含 B.19 重做）**：改用 PUT（v2 的 404 属本席路由误用，路由只有 `put('/api-configs/:id')`）→ PUT 退役型号 400 `model_retired`；带 `2026-10-10` 确认日期按契约处置；行未被改写；非型号改动 200 | `final/v3-run.log` R.2–R.5 |
| 12 | 网关声线目录（裸名/带前缀/跨族音色） | 通过：裸名 `qwen-audio-3.0-tts-flash`+Cherry，宿主与 kit(v2.2.0) 同返回 `voice=Cherry` 且 issue 非空（不静默替换）；带前缀宿主给出目录核实文案、kit 返回空串；`gatewayVoiceProfile(裸名)=null` 属既有形态差异 | `logs/red-attribution.log` R1–R1.7 |
| 13 | ack 误拒修复（知情确认可沿用现值） | 通过：`ack_default=true` 与 `ack+显式沿用 Cherry` 两档 `error=""`、`injectVoice=null`；m78 在静止树全绿 | `logs/red-attribution.log` R2.1–R2.3、`recheck3/single-m78.log` |
| 14 | V 节：`resolveVoiceChain` 的 alloy 可达面 | **低危防御性缺口＋一项 blocked**：字面量在 `model` 未传／`null`／双 undefined 三种入参下仍可从末级兑出（v3b 1.4/1.6 FAIL＝可达性证明）；但两条生产通道（`pipeline/actions/tts.ts:104/218`、`services/creation/gen/execute.ts:379`）都先过 `resolveAudioEndpoint` 池闸，无型号实例被拒（实得「音频实例池内没有可用配音实例…（未填型号）」）→ 生产不可达。空串入参 → REFUSED（安全）。 | `recheck2/v3b.log`、`logs/v5b-null-model-channel.log`（v5 首版脚本在池闸抛出前未落盘，其观测由 v5b 的 A 通道承接） |
| 15 | 零真实 provider 调用 / 零真库写入 | 通过：所有只验脚本 stub `globalThis.fetch`，出网计数=0；真库主文件开闭指纹一致（`data/studio.db` sha16 `30135b555024b56e`、size 8507392、mtime 15:00:09）；`-wal` 内容 `2ec6dfb0`→`220d6a9d`（size 恒 4124152）归属未停的常驻 3001 进程，本席会话全部指向 `uidata/`、`dbcopy/`、临时隔离库 | `final/db-fingerprint-final-{open,close}.txt` |

## 5 新发现（既有缺陷，非本批引入，被护栏放行腿暴露）

**F-NEW（P0 候选）：run 物理删除对有质量数据的 run 一律 400**

- 现象：护栏放行后 `DELETE` 落到 `purgeRunRecords` 的 drizzle 语句 → 400 `bad_request`，message 为原始 `Failed query: delete from "pipeline_runs" where "pipeline_runs"."id" in (?) returning "id"`。
- 根因（实测定位）：`quality_scores` / `quality_gates` / `quality_issues` / `repair_runs` 对 `pipeline_runs` 是 `ON DELETE NO ACTION`，未进 `run-delete.ts` 的 purge 清单；libsql 默认 `foreign_keys=ON` → `SQLITE_CONSTRAINT: FOREIGN KEY constraint failed`（python `sqlite3` 默认 OFF 会假成功，须用 libsql 复现）。清空四表子行后同请求立即 200：`{"ok":true,"runs":1,"steps":10,"tasks":0,"findings":0}`。
- 存量面：真实库副本 7 条 run 中 6 条被挡（终态 5 条）。
- 归属：`git show HEAD:apps/server/src/services/run-delete.ts` 同段清单一致 → 既有；本批未修，但本批的 `confirm_foreign` 腿让用户第一次能走到这一步。
- 附带（次要）：错误响应把原始 SQL 与参数回显到前端，属信息泄露。
- 证据：`ui/run-del-2.json`、`logs/libsql-del-probe.out`、`logs/fk-blast-radius.txt`。

## 6 环外工作流族（只报影响，不判对错、不改不删）

- 对象：`services/diagnosis.ts`、`services/start-key.ts`、`scripts/probe-m80.ts`、`scripts/probe-creation-diagnosis.ts`、`precision-rework-sections`、`schema.ts` 新增唯一索引 `idx_creation_sessions_start_key`。
- **对 `check:schema` parity 的影响：无破坏**。parity 闸绿；真实库副本 `dbcopy/studio.db` 中该索引已存在（迁移 0011 已应用）→ 快照与库一致。
- **红绿计数（单列标「环外」）**：`probe-m80` 44 断言全绿（5.0s）、`probe-creation-diagnosis` 32 断言全绿（4.1s）、`precision-rework` 相关枚在静止树全绿（6.7s）。三枚合计 ≈15s、76 断言、0 红 0 跳。
- **对 651s 口径的影响：不足以解释**。938.4s − 651s = 287s，环外仅 ~15s；差额主要来自 CI 期间树变动（含 m66 复跑）与负载。申报的 651s 无法由本轮证据复现。
- **「==800 行」与 `wc -l` 799 的口径差异**：门禁按 `split('\n').length` 计（文件末尾换行会产生一个空末元素），`wc -l` 只数换行符个数 → 同一文件恒差 1。**该文件贴线由环外改动造成**：`start-key`/`diagnosis` 族正是往这两个文件加代码的一方，r15/r16 未触碰（`git status` 分属不同提交集）。风险：任何后续单行新增即触发红——是否拆分交 Leader，本席不代判。

## 7 不 reproduce / 缺证项

1. **判据 6 的可见画布二段确认截图——缺证（宿主表面阻塞）**：内置 Browser 指针动作全部无效（`ax.click`/`automation.click` 不改变 `aria-expanded`、不切 tab、不弹窗），截图报 `NATIVE_BROWSER_VIEWPORT_UNAVAILABLE`（`visible=false, attached=false, visibilityState=hidden`）。本项记**未验证**，`docs/test-evidence/` 无本轮新增图片；以三层替代证据交代：源码层（`delete-ownership.ts` 的 `confirmDialog` 契约）、行为层（v1-iso S6.11–S6.16 桩驱动，序列 `[false,true]`）、HTTP 层（3911 上以 UI 同款请求形态复现首删 409 → confirm 放行）。
2. **`extra.audio_caps` / `extra.voice` 形态的无型号实例能否穿过池闸——blocked**：隔离库无可解析真实 Key，实例池以「API Key 未解析」先行拒绝，未触达型号判定（v5b/v5c 均 PASS=0 FAIL=0，无有效观测）。→ §4-14 的「生产不可达」对这两形态**未闭环**。
3. **申报的 8567 / 10 失败 / rc 0 / 651s 不复现**：见 §2。
4. **v1-iso 的 6 枚 FAIL 全为本席夹具或断言面缺陷，不计入产品红**：S6.9（withBody 计数期望写死）、S6.18/S6.19（POST 不回显 settings）、S6.38（cancelled run 的 409 属既有非终态轮询语义、body 非 `*_not_owned`）、S6.6（见下条）、v4 §6 的 `@libsql/client` 裸名解析失败（同型证据已由 `libsql-del-probe.cjs` 补齐）。
5. **S6.6 语义分歧待裁定（交 Leader）**：实现按「任一缺失即 409」，故存量无戳数据首次删除一律触发二次确认。真实库 7 条 run 中 6 条无戳 → 用户每次删历史 run 都会遇到「删除二次确认」。属有意取舍还是过度拦截，需产品裁定；本轮只报现状。


---

# 【第十一轮】轻松创作失败自愈与空转整改（stageId=accept 独立复测）

- 验收对象：`master` `90bd045` + 未提交工作树。本批文件面（按代码归属现场定性）：`services/creation-chat/diagnosis.ts`、`start-key.ts`、`store.ts`、`projection.ts`、`execution.ts`、`agent/roles.ts`、`agent/normalize.ts`、`agent/decision-schema.ts`、`agent/template-catalog.ts`、`agent-run.ts`、`planning.ts`、`route-execution.ts`（start-key 闸＋预算闸口径注释）、`services/budget.ts`、`services/one-liner.ts`、`services/run-create.ts`、`continuity/run-binding.ts`、`db/schema.ts`、`drizzle/0011_start_key_unique.sql`、`drizzle/meta/0011_snapshot.json`、`drizzle/meta/_journal.json`、前端 `lib/types/creation-chat.ts`、`lib/types/creation-diagnosis.ts`（新）、`lib/types/index.ts`、`views/easy-create/CreationProgress.vue`、`AgentDecisionCard.vue`、`index.vue`、`idea-prefill.ts`（新）、`workspace/prompts/agent-route.md`、`docs/records/精确返修-合成输入-design.md`（交接行）、探针 `probe-creation-diagnosis.ts`（新）、`probe-m63.ts`、`probes/m70/fixtures.ts`、`probes/m44/recovery.ts`、`precision-rework-sections.ts`、`scripts/probe-m26/m30/m65/m44/easy-bgm/arch`（未改，仅回归对象）
- 判据真源：`docs/records/轻松创作自愈诊断与收口-design.md` §12（行为清单 1–15）、§10（start_key 索引）、§16（回滚）
- 日期：2026-12-12；验收人：测试验收。数字全部自跑自数，未复述实现席结论；全程只读 + 隔离临时库，未修码、未 stage/commit
- 手段＝三条独立取证轨：① 官方门禁逐项单跑（不用 `&&` 串联，逐项记退出码）；② 本批 10 枚探针逐枚单进程复跑；③ 本席自写两份不依赖被测探针的验收脚本（隔离迁移 `mig-test.ts`、行为复现 `beh-test.ts`，夹具自造）
- **并存说明（防误读）**：本节上方（第 364 行起）另有并发验收席写入的一节，标题自署「【第三轮】r15 删除归属护栏 + r16 网关声线目录勘误」，它把 `services/diagnosis.ts`、`services/start-key.ts`、`probe-creation-diagnosis.ts` 标为「环外」对象，与本节判定的正是同一批文件——两节是**不同批次口径下的两次独立测量**（其 CI 计时 938.4s 对 本席 839.6s、其脏项 91 对 本席 94），结论不可互相代用，也不合并成单一裁定。本席的「通过」只覆盖任务书分配的轻松创作自愈＋start_key 范围。

## 一、总裁定

**通过（0 失败项；2 项按要求标注为未验证）**。五项门禁 + 前端构建 + 全量 `ci:check` 在终态树实测全绿；本批 10 枚探针逐枚 0 失败 0 跳过；隔离库迁移 16 项与本席 55 枚独立行为断言全 PASS。实现席自报的 `ci:check` EXIT=1 在终态树**不再复现**，且其归因已由独立指纹证据确认属并发任务、并已消解。**唯一遗留的树级红点在本批之外**：本席收尾复跑（15:5x）发现 `pnpm format:check` 现为 EXIT=1，肇因 `apps/web/src/lib/format.ts` 在 15:41:13（本席末次指纹之后）被并发任务改成未格式化形态，与本批 37 枚文件无关（第五节）。**未验证面集中在浏览器可见层**（诊断卡与未配置预算提示的像素呈现、按钮点击后果）：任务书红线明令「不碰 3001 / 不启停服务」，而本机唯一在听的前端通道 API 代理指向 3001 真实库——不用编译通过冒充界面验收。

## 二、命令与退出码汇总

| # | 命令 | EXIT | 关键输出 |
|---|---|---|---|
| 1 | `pnpm -r typecheck` | 0 | `apps/web`＋`apps/server` 均 Done，0 错 |
| 2 | `pnpm check:schema` | 0 | drizzle parity 通过（`schema.ts` 部分唯一索引 ↔ 0011 快照一致） |
| 3 | `pnpm check:comments` | 0 | 993 个文件无外部编号指针 |
| 4 | `pnpm format:check` | 0 | Prettier 无待改写文件 |
| 5 | `pnpm validate:templates` | 0 | 20 份 / 143 步 · 0 错误 · 0 警告 |
| 6 | `pnpm --filter @acs/web build` | 0 | 817 modules transformed |
| 7 | `pnpm ci:check`（全量） | **0** | 15:40:06 收尾：**8705 断言全绿 / 112 探针 / 跳过 19 / 839.6s** |
| 8 | `node --import tsx scripts/probe-creation-diagnosis.ts` | 0 | 32 通过 / 0 失败 / 0 跳过 |
| 9 | 同上 `probe-m30` | 0 | 51 / 0 / 0 |
| 10 | 同上 `probe-m63` | 0 | 63 / 0 / 0 |
| 11 | 同上 `probe-m65-chain-start` | 0 | 29 / 0 / 0 |
| 12 | 同上 `probe-m70` | 0 | 250 / 0 / 0 |
| 13 | 同上 `probe-m44` | 0 | 342 / 0 / 0 |
| 14 | 同上 `probe-easy-bgm` | 0 | 119 / 0 / 0 |
| 15 | 同上 `probe-precision-rework` | 0 | 400 / 0 / 0（较历史 402 少 2，恰为随死函数删除的两条断言） |
| 16 | 同上 `probe-m26` | 0 | 47 / 0 / 0 |
| 17 | 同上 `probe-arch` | 0 | 143 / 0 / 0 |
| 18 | `node --import tsx …/qa-r16/mig-test.ts`（本席自写，隔离临时库全量迁移） | 0 | 16 PASS / 0 FAIL |
| 19 | `node --import tsx …/qa-r16/beh-test.ts`（本席自写，自有夹具） | 0 | 55 PASS / 0 FAIL |

本批探针合计 1476 断言，逐枚计数与全量 `ci:check` 汇总表**完全一致**（双轨互校）。`ci:check` 的 19 项跳过全部来自 `m24`(12)＋`m25`(7)，均不属本批；本批 10 枚逐枚 0 跳过——不存在以 SKIP 掩盖判据。

## 三、设计 §12 行为清单逐条判定

| §12 | 判定 | 证据（本席实测位置） |
|---|---|---|
| 1 失败 easy 会话 → `ambiguous_submission`＋`verify_then_resume`＋`requiredTaskIds` 原样可勾 | **通过** | `beh-test.ts` B1 四断言（经 `creationDetail` 真实读路径）＋ probe-creation-diagnosis |
| 2 连续两次读取诊断除 `at` 外深度相等且四表零写入 | **通过** | B2 三断言：两次 `at` 确实不同（排除缓存复用）、诊断深度相等、`creation_messages`/`gen_tasks`/`usage_records`/`settings`＋run/step 行数前后全等 |
| 3 `waiting_input` 35 天不置败 | **通过** | B3 四断言：`state=waiting`＋`waiting_review`、`hang.sinceMs=3024000009`（≈35 天）、事实透出「35 天」、run/session 状态原样 |
| 4 running 停滞只报不改状态 | **通过** | B4 四断言：3 小时 → `stalled`＋建议 `open_run`、不含任何恢复/续跑动作、run 仍 `running` |
| 5 健康 running → `diagnosis=null` | **通过** | B5 |
| 6 `resumeVia` 分流修正 route 失败卡 | 服务端**通过**／按钮可见渲染**未验证** | B6 五断言：easy=`creation_session`、route=`run_detail`、route 失败不给会话内恢复建议、前端 `sessionResumable` 判据成立；渲染面见第八节 |
| 7 人工驳回＋模板 `gate.reject='stop'` → `gate_rejected`，无「恢复制作」主按钮 | **通过** | B13 五断言：主因 `gate_rejected`、建议含 `rework`/`replan`、无 `resume`/`verify_then_resume`、文案无「恢复制作」；并跑负例（模板未声明 stop 时不套该主因）；生产写入方 `src/pipeline/gate-reject.ts:82` 确证该形态真实产生，判定不是死分支 |
| 8 `personaPrompt` 四角色进 system，一句话任务同源 | **通过** | B10 六断言：四个 `【角色人设｜…】` 标记命中、注入正文＝planner 人设文件前 40 字、`rolePersonaBundle()` 四段非空且 ≤1200（202/167/159/150）、`planning.ts` 与 `one-liner.ts` 两处 `await` 同一函数、角色注册表提示不再要求 team；`probe-m63.ts` 本轮新增的同形断言（+5 行）独立复绿 |
| 9 team 清零而存量带 team 决策仍解析＋确认 | **通过** | B9 六断言：plan/route 两形归一 `[]`、无 team 旧形仍成功、存量带 team 决策过 `.strict()`、`routeDecisionOf` 非空且 team 原样读出、确认推进到 `stale_plan`（证明进入确认链而非解析失败）、该尝试零新建 run |
| 10 escalateTo 只写预填，不发送／不调 LLM／不建 run | 代码级**通过**／点击可见后果**未验证** | `AgentDecisionCard.vue:69-80` 与 `CreationProgress.vue:124-136` 只做 `setIdeaPrefill()`＋`router.push('/create')`，函数体零 API 调用；`easy-create/index.vue:254` 仅赋 `idea.value`，该文件无任何针对 `idea` 的自动提交 watch |
| 11 `start_key` 跨会话 409／同会话重放／索引形态／迁移 index-only | **通过** | B8 四断言：跨会话同键 `code=start_key_conflict`＋HTTP 409＋零新 run＋被拒会话仍 `draft`；同会话同键重放命中同一 run 且零新建。`mig-test.ts` M2a-c/M3/M4/M5a-e/M7a-c：索引 SQL 实测为 `CREATE UNIQUE INDEX idx_creation_sessions_start_key ON creation_sessions (start_key) WHERE start_key IS NOT NULL`；重复非空键报 `UNIQUE constraint failed: creation_sessions.start_key`；多个 NULL 共存；0011 仅 1 条语句且无 CREATE/ALTER TABLE、无回填；journal 末条 `0011_start_key_unique`；快照表数 40 与 0010 相同 |
| 12 预算未配置可见性＋确认不被拦 | 服务端**通过**／提示渲染**未验证** | B7 五断言：无配置时 `budgetGuard.configured=false`＋`scopes=[]`、`checkBudget` 放行（`null`）、详情读取＋预算闸不写 `settings`（前后逐字节等长）、配全局月度/项目月度后 `configured=true` 且对应 scope 透出；B12：`route-execution.ts` 的 `checkBudget({ projectId })` 仍不带 `estimatedCost` |
| 13 四个死函数全仓零引用 | **通过** | 全仓 grep `matchesSnapshot\|snapshotCatalogEntry\|bindTargetStep\|stripResumeSubtitleEdits`：`apps/`＋`packages/`＋`workspace/`＋`scripts/` **零命中**，仅 4 份文档留有叙述性提及（本设计文档、`精确返修-合成输入-design.md`、`plans/M70-计划.md`、`superpowers/plans/2026-11-09-resume-in-place.md`）；§13 要求的文档交接行实测在 `精确返修-合成输入-design.md` 末尾；`pnpm -r typecheck` EXIT=0 |
| 14 回归 `probe:ci` 全绿 | **通过** | 全量 `ci:check` EXIT=0（112 探针 / 8705 断言），重点六枚逐枚 EXIT=0 且计数一致 |
| 15 easy 语义逐字节不变（planHash／decisionHash／run input） | **通过（结构性＋行为性证明；旧树同夹具实跑未做，见第八节 4）** | B14 四断言：同一 plan 回复带 team 与不带 team，归一后 `plan` 字段逐字节等、`decisionHashOf` 相等、`hashJson({plan,execution})` 不受 team 影响；生产 `planning.ts:385/529` 的 planHash 取 `reply.plan`（非 decision），`reply-schema.ts:7` 已声明 team 不入哈希；run input 逐字节判定由 `precision-rework` 400 断言（含 `prepareRunInput` 节）保留并复绿 |

## 四、静止树与并发归因（五段指纹 t0–t4）

t0 15:30（门禁前）／t1 15:35（逐枚探针后）／t2 15:35（全量 ci 前）／t3 15:40:27（全量 ci 后）／t4 ≈15:55（报告落盘后收尾复跑）。

- **本批文件段全窗稳定**：脚本记录的 37 枚本批文件 md5 在 t0 与 t3 **逐行相同**，收尾复跑的 t4 仍与 t0 逐行相同；start-key 接线所在的 `execution.ts` 四段均为 `7fbe205b4f36936df0938e879c44a975`。终态数字落在未变动的那一段上，无需重跑。
- **全 83 项脏文件对比 t0→t3 仅 5 项变化**，且全部属并发任务：`scripts/probe-m4.ts`、`probe-m47.ts`、`probe-m48.ts`、`probe-m78.ts` 新增/改写，`src/services/tts.ts`（`ad9a323051c2d06a15d8cb459081ec4d` → `befa3a1ea0546b838ce2037c57e5ee76`）。其中 `probe-m78.ts` 的变化发生在 ci 运行窗口内，该探针最终仍 52 断言 PASS。延伸到 t4（≈15:55，脏项增至 90），新变化仍全在本批之外：再多 `apps/web/src/lib/format.ts`、`apps/web/src/components/project/ProjectDangerModal.vue`（哈希二次变动）、`scripts/probe-web-logic.ts` 被并发任务改动，本批 37 枚文件依旧逐行全等。
- 现场定性补判（不在任务书两份清单内）：`services/continuity/targets.ts`（`_caller`/`CALLER_KEY` 删除护栏）与 `services/creation-chat/preflight.ts`（退场型号的 `missing_voice` 先判）→ **属并发任务**，未纳入本批结论；`probes/m70/lifecycle.ts`、`probes/m70/run-binding.ts` 的 `X-Caller-Id` 改动同属并发任务。

## 五、外部阻塞项复核（实现席自报的 ci 红）

实现席自报 `ci:check` EXIT=1，归因并发任务在改的 `m19`/`m47`/`m48`/`m78`/`tts-protocol`。**本轮全量实测五枚全 PASS**：`m19` 408／`m47` 60／`m48` 13／`m78` 52／`tts-protocol` 39，整体 EXIT=0。归因成立且已消解：这些探针依赖的 `tts.ts` 与探针本体在验收窗口内被并发任务改动（第四节哈希为证），修复来自该任务而非本批——本批文件全程未变，「红」与「绿」都与本批无关。

**但窗口后又出现一枚新的树级红（同样属并发任务，非本批）**：本席收尾复跑 `pnpm format:check` → **EXIT=1**，唯一告警文件 `apps/web/src/lib/format.ts`（`Code style issues found`）。归因证据链：① 该文件在 t0/t1/t2/t3（15:30–15:40:27）四次指纹的脏文件清单中**均不存在**（当时相对 HEAD 干净），到 t4 才以 `40e58375af50f1808745afe60cd8f437` 出现；② 其 mtime 为 **15:41:13**，晚于末次指纹与 ci 收尾；③ Prettier 差异面是一处未换行的 `.filter(([k, v]) => !k.startsWith('_') && …)`——`_` 前缀内部键过滤属删除归属护栏/`_caller` 一族，正是并发任务的语义；④ 本批 37 枚文件在 t4 仍与 t0 逐行全等，且本席对仓库只写了 `docs/test-report.md`。**最小复现**：`cd apps/web && npx prettier --check src/lib/format.ts`（同形复现：`pnpm format:check`）。**处置建议**：交该并发任务席位跑一次 `npx prettier --write src/lib/format.ts` 后复验本闸；本席按红线不改码，故未代修。结论不变：**本批无外部阻塞项遗留，但全仓 `format:check` 在 15:5x 现测为红，须在合入前由并发批次的作者收口。**

## 六、失败项与最小复现

**无失败项。** 两条非阻断观察：

- **O1（口径事实，非缺陷）**：部分唯一索引按 `IS NOT NULL` 生效，**空串 `''` 的 `start_key` 同样判重**（mig-test 的 `M6` INFO 行）。应用侧 `requestKeySchema = z.string().min(8)` 使空串形态不可达；但若日后放宽最小长度或允许显式空值，这里会变成隐性拒绝。复现：`cd apps/server && node --import tsx .superpowers/tmp-audit/qa-r16/mig-test.ts`，看 `M6`。
- **O2（证据缺口，归第八节）**：`scripts/probes/m44/recovery.ts:368` 的 SFC 桩只补了 `vue-router` 与 `/idea-prefill` 依赖桩，**未对诊断卡与恢复按钮的渲染结果作断言**，故 §12.6 后半、§12.12 的界面提示缺自动化证据，只有代码读作。

## 七、与文档的小偏差（不判失败）

`design §13` 落点表未列 `apps/server/src/services/creation-chat/execution.ts`，但 start_key 的 `assertStartKeyAvailable` 调用与 `mapStartKeyConflict` 包裹实际落在该文件（`confirmCreation` / `confirmEasy`）。实测行为正确且已由 B8 覆盖，属落点表欠一行；`preflight.ts`／`targets.ts` 的脏改动经定性属并发任务，不计入本批。

## 八、未验证项与原因

1. **诊断卡与自愈建议在浏览器中的可见呈现**（§12.6「失败卡不再显示会 409 的会话恢复按钮」、§12.12「决策卡未配置提示出现/消失」的像素面）：**未验证**。`netstat` 实测本机仅 `127.0.0.1:3001`（PID 36688 常驻 server，压真实 `data/studio.db`）与 vite `5273`(当时 PID 31672；16:00 后由并发 `pnpm dev` 的 PID 32528 持有)/`5199`(PID 25580) 在听；这些前端的 API 一律指向 3001，任务书红线明令「不碰 3001／不对真实 `studio.db` 读写／不启停任何服务」，故本席未驱动页面，也未新建隔离前端实例。已用「隐藏画布（m44 SFC 桩 342 断言）＋代码读作」替代，但不等同可见表面。**同日晚经用户授权补做一次只读取证，仍未拿到可见表面，且发现更本质的阻塞（现网 3001 跑的是改造前代码）——见下方《第十一轮 · 补充》，本条判定维持「未验证」。**
   > 再后续（同日 17:22，用户授权隔离实例对）：已在自建 API 3010 + vite 5310 + 隔离库夹具上取到**第二档「隐藏画布 DOM 通过」**（诊断卡、原因/事实/建议、去重、恢复块授权闸齐现）；**可见像素面本条仍属未验证**（截图三连 `NATIVE_BROWSER_VIEWPORT_UNAVAILABLE`）。见《第十一轮 · 补充二》补二-3 表 A／A′／B 行。
2. **escalateTo／「按建议重新规划」点击后的 usage 不新增、不建 run 的运行时观测**（§12.10）：**未验证**，同第 1 条原因；代码级证据充分。若 Leader 授权一次「只读 UI 通道」（允许对 3001 发 GET 并核验零写入），本席可当场补齐该层并留截图到 `docs/test-evidence/`。**授权已下达并已执行，结果见《第十一轮 · 补充》：视口三连失败、无截图；且现网 5 会话 `decision.escalateTo` 全为 null、`sideCards` 无 `decisionCard`，该入口按设计不会出现——本条维持「未验证」。**
   > 再后续（同日 17:22，隔离实例对）：`escalateTo` 与「按建议重新规划」入口已在 `/create/13`（`sideCards=["decisionCard"]`、`budgetGuard.configured=false`）渲染出来，判为**第二档「隐藏画布 DOM 通过」**；**点击后的运行时观测（不新增 usage、不建 run）本轮仍未做**——只读红线禁止点击，属未验证。见《第十一轮 · 补充二》补二-3 表 C／D 行与补二-6 第 2 条。
3. **真实库中既有 `start_key` 重复行的现场核对**：**未执行**。红线禁止对真实库读写；本席仅在隔离副本验证索引可建且判重生效（M3/M4）。设计 §15.1 亦自陈未现场复核——若真实库已有重复非空键，`0011` 在生产启动时会使迁移失败。属**上线前必修的独立动作**，建议 Leader 排期（可在库副本上按 §10 同款判据跑一次）。
4. **§15 的「改造前树同夹具逐字节实跑对比」**：**未做**。需在共享 `.git` 上另建 worktree 检出旧提交，与「不修码／不与并发任务争抢仓库元数据」冲突。替代口径＝结构性证明（planHash 入参不含 team；`decisionHashOf` 定义未改；`normalize.ts` 的 diff 仅 team 两分支＋注释，已由 `git diff` 全文核对）＋行为性证明（B14 哈希等值）。如需逐字节旧树对跑，请单独授权 worktree。

## 九、红线自证与临时产物

- 未 stage／commit／push；未改任何实现或探针代码；未加 skip、未放宽断言。本席对仓库的唯一写入是本节 `docs/test-report.md` 追加（未提交）。
- 未跑真实付费 run；未启停/重启任何服务（3001 常驻进程 PID 36688 原样保留）；第十一轮主报告落盘时本席未向 3001 发过任何请求。**后续修订（同日晚，用户追加授权一次「只读可见界面」取证）**：本席对 3001 只发了 `GET`（会话列表／详情／runs），并对真实库做了只读差值核验，未做写操作；该层结论与「未验证」维持见下方《第十一轮 · 补充》。真实 `data/studio.db` 未被本席读写——所有 DB 写读操作都在 `mkdtemp` 临时目录与 `migdb-*` 隔离库内。
- 报告落盘后复跑两项与文档最相关的闸，证明本席的写入没有把门禁带红：`pnpm check:comments` **EXIT=0**（993 文件，扫描面仅 `apps/server/src`＋`apps/server/scripts`＋`apps/web/src`，不含 `docs/`）；`pnpm format:check` **EXIT=1**，唯一告警 `apps/web/src/lib/format.ts` —— 属并发任务 15:41:13 的改动，与本批及本席文档写入无关（第五节含归因与复现）。日志：`…/qa-r16/post-doc-comments.log`、`…/qa-r16/post-doc-format.log`。
- 临时产物（绝对路径，供回查，勿当已删处理）：`D:\work\AI\Agent\agencys-content-studio\.superpowers\tmp-audit\qa-r16\` 下的 `gates.sh`、`probes.sh`、`fingerprint.sh`、`mig-test.ts`、`beh-test.ts`、`round11.md`；日志 `gates.log`、`probes.log`、`ci-full.log`、`mig-final.log`、`beh-final.log`、`probe-*.out`；指纹 `fp-t0..t4.txt` 与分段 `task-*/other-*/dirty-*.txt`。其中隔离库目录 `migdb-*` 与 `%TEMP%\qa-accept-beh-*` 已实测清理干净（0 残留）；脚本与日志暂留作本表数字的回查处，Leader 确认可删后本席即删。

---

# 【第十一轮 · 补充】浏览器可见层只读取证（授权后补做）

- 授权范围：用户已放行一次「只读可见界面」取证——允许导航／展开／滚动／截图，禁止任何写按钮点击、禁止输入发送、禁止 POST/PUT/DELETE；只用已在监听的 vite（5273／5199）与 3001 读接口；不启停服务；截图存 `D:\work\AI\Agent\agencys-content-studio\.superpowers\tmp-audit\ui-final\`；视口不可用最多试三次。
- 日期 2026-12-12 16:33–16:45；通道＝Qoder 内置浏览器 SDK（`@qoder-space/in-app-browser`，`browsers.get('in-app')`），本席自建 1 个 tab，取证后关闭。
- **结论：四项全部「未验证（阻塞）」，0 张截图产出。阻塞有两层且彼此独立：① 可见表面未获得（三连失败）；② 更关键——现网唯一可达的 API 进程运行的是本批改造之前的代码，新契约在数据面根本不存在，因此即使拿到截图也证不了这四条。**

## 补1、视口三连失败（按红线停手）

| 尝试 | 动作 | 结果 |
|---|---|---|
| 1 | `tab.activate()` → `automation.invoke('take_screenshot',{filePath})` | activate=ok；截图 **ERR NATIVE_BROWSER_VIEWPORT_UNAVAILABLE**：`viewport=2560x1392, visible=false, attached=false, cdpAttached=true, visibilityState=hidden` |
| 2 | `automation.invoke('select_page',{bringToFront:true})` → `take_screenshot` | select_page 成功（pageId=1）；截图同一错误（visible=false／attached=false／hidden） |
| 3 | `tab.screenshot({format:'png'})` | 同一错误 |

- 页面本身可读：`automation.snapshot()` 拿到 125 节点、`evaluateScript` 拿到 `window.innerWidth=2560 / innerHeight=1392 / devicePixelRatio=1`，但 `document.visibilityState='hidden'`——即**逻辑视口存在、物理表面未挂载**。按红线与「隐藏画布不得冒充界面验收」，本席不用 AX／DOM 读作冒充像素面。
- 截图文件：0 份。本席在补做前建过 `D:\work\AI\Agent\agencys-content-studio\.superpowers\tmp-audit\ui-final\`（`ls -d` 当时返回存在），补做结束时该目录已不存在（`tmp-audit` mtime 16:41，归属未取证）；因本席未在其中留下任何文件，不构成证据丢失。

## 补2、数据面归因（决定性证据）

现网可达的只有改造前的服务端代码：

| 事实 | 实测 |
|---|---|
| 3001 由谁在听 | `netstat -ano` → `TCP 127.0.0.1:3001 … LISTENING 36688` |
| 36688 的启动时间与命令行 | PowerShell `Get-Process -Id 36688` → **2026-12-11 14:20:31**；父链 15252(`npx tsx src/index.ts`) → 36468(`tsx cli.mjs src/index.ts`) → 36688(`node …tsx/dist/preflight.cjs`)，**无 `--watch`** |
| 本批服务端文件改动时间 | `stat` → `diagnosis.ts` 2026-12-12 15:55:38、`execution.ts` 15:55:39、`store.ts` 15:01:22、`projection.ts` 15:00:55、`budget.ts` 14:58:55——**全部晚于进程启动 ≈21 小时**，tsx 非 watch 模式不会热替换 |
| 今天确实起过新 server，但没接管端口 | PID 31660（15:58:24，`node --use-env-proxy --watch --env-file-if-exists=../../.env --import tsx src/index.ts`）在 `netstat` 里**持有 0 个监听端口**（`grep " 31660$"` 空输出），进程仍存活 → 撞 3001 未绑定成功 |
| 前端代理落点 | `apps/web/vite.config.ts:9-11` `apiPort = env.CSTUDIO_PORT \|\| process.env.CSTUDIO_PORT \|\| '3001'`；仓库根 `.env` 里 `CSTUDIO_PORT` 为注释态（`grep -nE "^(CSTUDIO_API\|CSTUDIO_WEB)" .env` 只命中 `CSTUDIO_WEB_PORT=5273`）→ 5273（PID 32528）与 5199（PID 25580）的 `/api` 都指向 3001 旧进程 |

对五个真实会话逐个 `GET /api/v1/creation-sessions/:id` 实测新契约字段（本席脚本，只读）：

| 会话 | `progress` 是否有 `diagnosis` 键 | 顶层是否有 `budgetGuard` | `recovery.resumeVia` | `decision.escalateTo` | `sideCards` |
|---|---|---|---|---|---|
| 35 / 27（ready） | progress=null | **无** | — | null | `planCard` |
| 36（easy，run 144 completed） | **无该键** | **无** | **无** | null | `result,progress,artifacts` |
| 31（chain，run 142 waiting_input） | **无该键** | **无** | **无** | null | `review,chainProgress,progress,artifacts` |
| 26（template，run 139 completed） | **无该键** | **无** | **无** | null | `result,progress,artifacts` |

对照当前源码，这几处在新代码里是**无条件**产出的：`projection.ts:217` 与 `:289` 恒初始化 `diagnosis: null`、`store.ts:45` 赋值、`store.ts:149` 恒发 `budgetGuard`、`projection.ts:223`／`:293` 恒带 `resumeVia`。字段整体缺席 ⇒ 数据来自改造前的进程，不是「本批逻辑判成 null」。

复现（只读）：

```bash
cd /d/work/AI/Agent/agencys-content-studio/apps/server
node -e '(async()=>{for(const id of [35,27,36,31,26]){const j=await (await fetch("http://127.0.0.1:3001/api/v1/creation-sessions/"+id)).json();const d=j.data??j;console.log(id,"hasDiag=",d.progress?("diagnosis" in d.progress):"no-progress","hasBudgetGuard=",("budgetGuard" in d))}})()'
# 实测输出：35/27 hasDiag=no-progress；36/31/26 hasDiag=false；五者 hasBudgetGuard=false
stat -c '%y %n' src/services/creation-chat/diagnosis.ts src/services/budget.ts
powershell -NoProfile -Command '(Get-Process -Id 36688).StartTime.ToString("yyyy-MM-dd HH:mm:ss")'   # → 2026-12-11 14:20:31
```

## 补3、逐项判定（含每条的第二层缺失）

| 授权验收项 | 判定 | 除「视口」外还差什么 |
|---|---|---|
| 1 easy 会话页失败／挂起运行上的诊断卡（原因·事实·建议） | **未验证（阻塞）** | 数据面没有 `diagnosis` 键（补2 表）→ 诊断卡无输入。现网也没有「失败的 easy 会话」：36／26 是 completed，31 是 chain 的 waiting_input（最接近挂起形态，但旧进程不算诊断）。造夹具需写库，超授权 |
| 1b route 失败卡只留『查看制作详情』、不再出现『恢复制作』 | **未验证（阻塞）** | 双重不可证：① 无 `resumeVia`；② 更本质——`CreationProgress.vue:39-43` 的门是 `!!recovery.resumable && (recovery.resumeVia ?? 'creation_session') === 'creation_session'`，旧数据面缺字段时**回落成改造前行为**，所以拿现网截图无论有无该按钮都不能区分修复前后。另：现网 5 会话 `decision.mode` 为 easy×3／chain／template 且均非失败态，无 route 失败会话可看。本席在 `/create/31` 现场读到的是「继续制作」「查看制作详情」「更新状态」，无『恢复制作』——这是 `resumable=false` 所致，**不能当成本项通过** |
| 2 确认决策卡：预算未配置提示可见 | **未验证（阻塞）** | ① 顶层无 `budgetGuard`；② `AgentDecisionCard.vue:61` 的判据是 `detail?.budgetGuard?.configured === false`（严格等于 false），字段缺失即不渲染；③ 该卡本身在现网根本不挂载——`side-cards.ts:60` 只在 `decisionMode && decisionMode !== 'easy'` 且待确认时下发 `decisionCard`，5 个会话的 `sideCards` 实测为 `planCard`／`result`／`progress`／`artifacts`／`review`／`chainProgress`，无 `decisionCard` |
| 2b escalateTo『按建议重新规划』入口存在（只看不点） | **未验证（阻塞）** | 入口由 `AgentDecisionCard.vue:328-343` 的 `v-if="decision.escalateTo"` 控制，而 5 个会话 `decision.escalateTo` 逐个实测全为 null；同上一条，`decisionCard` 侧卡也没下发。属**现网无此数据形态**，非本批缺陷 |

## 补4、只读自证与取证手段的诚实标注

- 未点击任何按钮、未输入任何文本、未提交任何表单；只做了导航（`/create/35`、`/create/36`、`/create/31`）与只读求值／快照，另对 3001 发过 `GET`（`/api/v1/creation-sessions`、`/api/v1/creation-sessions/:id`、`/api/v1/runs?limit=5`）。
- **真实库零写入（页面打开后的实测差值）**：会话仍 5 条、`max(id)=36`、最大 `updatedAt=2026-11-10T07:10:53.980Z`（无一条今天被改动）；runs 最大 id=144。→ 打开页面没有自动建会话或自动推进。
- 取证手段受限处（不作推断，只登记）：① `automation.listNetworkRequests` 对已加载页面返回 `total=0`（连明显的取数请求都没记录），故「页面零写请求」不用网络层证明，改用上一条数据面差值；② `navigate_page` 的 `initScript` 里挂钩 `fetch`／`XMLHttpRequest.open` 后，`evaluateScript` 读回 `window.__qaNet` 为 `null`，钩子未生效——本席据此放弃「方法级白名单」这条证据，不改用别的绕法。
- 未启停／重启任何服务；未触碰 3001 进程；未读写真实 `data/studio.db`（本补充阶段只发 GET，未开库）；未 stage／commit／push；未改任何实现或探针代码。本席自建 tab 已关闭。

## 补5、解锁这三项需要什么（请 Leader 定夺，均超本席授权）

1. **可见表面**：需要用户在 Qoder 里打开内置浏览器（Browser 面板）——三次尝试都停在 `attached=false / visibilityState=hidden`，SDK 无合规绕路（按规不许用脚本点击或换设备绕过表面检查）。
2. **新契约可达**：需要二选一——重启 3001（本席不被允许启停服务），或授权「隔离实例对」：用 `CSTUDIO_PORT` 起一个跑当前工作树的新 server + 用 `CSTUDIO_WEB_PORT` 起一个代理到它的 vite（注意 `.env` 会覆盖进程环境变量，须按既有隔离验收做法配 `.env.verify` 并在收尾删除）。
3. **数据夹具**：需要一条 route 形态且失败／挂起的会话、一条带 `escalateTo` 的待确认决策会话、一条预算未配置场景。这三类只能落在**隔离库**上（真实库不许写），所以第 2 条必须先到位。

第 1／2／3 条任一未满足，第十一轮第八节的第 1、2 项就维持「未验证」，本席不以编译通过或隐藏画布读作冒充界面验收。

> 后续更新（2026-12-12 17:22）：本节的第 2、3 条解锁条件已由用户授权并在隔离实例对（API 3010 / vite 5310 + 隔离库夹具）上落实，四项界面项改判为**「隐藏画布通过（第二档）」**；第 1 条（可见表面）仍未满足，故**可见截图维持未验证**。详见下方《第十一轮 · 补充二》。本节 0 张截图与补3 的「未验证（阻塞）」是当时授权面的如实登记，不作追溯修改。

---

# 【第十一轮 · 补充二】隔离实例对界面层取证（授权后补做）

- 授权：用户放行「隔离实例对 + 界面层只读取证」，要求不动 3001、不碰真实 `data/` 与 `workspace/`，让本批新代码在隔离端口可达，四项界面项按三档如实登记（可见截图 / 隐藏画布 DOM / 未验证）。
- 日期 2026-12-12 16:50–17:22。**总判定：四项全部「隐藏画布通过（第二档）」，0 张可见截图；可见像素面与「点击后」行为仍属未验证。**
- 原始工件（`.superpowers/` 已被 gitignore，不入库）：`.superpowers/tmp-audit/vfy-ui/` 下 `dom-evidence.md`（DOM 求值原样 JSON + 截图报错原文）、`fixtures.json`（夹具脚本自报字段）、`api-probe.txt`（3010 GET 字段原值）、`zero-check.txt`（两库只读数行）、`server-3010.log`、`web-5310.log`、`data/`、`workspace/`。

## 补二-1、实例对就绪与「跑的是新代码」证据

| 事实 | 实测 |
|---|---|
| 隔离 API 在听 | `netstat -ano` → `TCP 127.0.0.1:3010 … LISTENING 35048`；`server-3010.log` 有 `"msg":"server listening on http://127.0.0.1:3010"` |
| 隔离前端在听 | `TCP 127.0.0.1:5310 … LISTENING 16736`（`npx vite --mode verify --strictPort`） |
| vite 代理确实落到 3010 而非 3001 | `curl http://127.0.0.1:5310/api/v1/creation-sessions` → 返回夹具会话 10/11/12/13；3001 同端点返回 5 条真实会话（id 26/27/31/35/36）——两条清单不同 ⇒ 根 `.env` 的 3001 被 `.env.verify` 的 `CSTUDIO_PORT=3010` 压过（`vite.config.ts:9-11` 用 `loadEnv(mode, repoRoot, '')`，mode 文件优先） |
| 3001 未被扰动 | 取证前后均 `LISTENING 36688`，`Get-Process -Id 36688` StartTime 恒为 **2026-12-11 14:20:31** |
| 真实库未被写 | `zero-check.txt` → `creation_sessions count=5, maxId=36, maxUpdatedAt=1794294653980`、`pipeline_runs maxId=144`，与补充节基线逐项相等 |

**端口偏离任务书（3101→3010、5373→5310）的原因**：`netsh int ipv4 show excludedportrange protocol=tcp` 显示 **3096–3195 整段被系统排除**，起 3101 直接 `EACCES: permission denied 127.0.0.1:3101`；改用 3010/5310 后同一套环境变量生效。隔离性与判据不受影响（仍是独立端口 + 独立 `CSTUDIO_DATA`/`CSTUDIO_WORKSPACE`）。

## 补二-2、四条显示夹具（隔离库直插终态，零引擎、零模型调用）

夹具脚本按 `probe-creation-diagnosis.ts` 形状写入 `CSTUDIO_DATA=.superpowers/tmp-audit/vfy-ui/data`，插完即由 3010 读接口回取字段原值（`api-probe.txt`，全部 HTTP 200）：

| 夹具 | 会话 id | 数据形态 | 3010 GET 原值（关键字段） |
|---|---|---|---|
| F1 easy 失败 | 10 | run 7 failed + step `images` failed + 1 个 succeeded 带编号任务 | `diagnosis.cause.code=provider_failed`、`title=制作未完成`、`facts=["1 个步骤失败"]`、`suggestions=["resume\|按原方案恢复制作\|focus_recovery","open_run\|查看制作详情\|open_run"]`、`recovery.resumeVia=creation_session`、`requiredTaskIds=[]`、`queryTaskCount=0` |
| F1b easy 失败（待核实） | 11 | run 8 failed + step running + 1 个带编号 failed 任务 + 1 个无编号 failed 任务 | `cause.code=ambiguous_submission`、`title=提交结果待核实`、`suggestions=["verify_then_resume\|核实后恢复\|focus_recovery"]`、`queryTaskCount=1`、`requiredTaskIds=[6]`、`resubmitTasks=["5\|任务 #5"]` |
| F2 route 失败 | 12 | run 9 `chainKind=route` failed + step `compose` failed | `cause.code=provider_failed`、`suggestions` **仅一条** `open_run\|查看制作详情\|open_run`、`recovery.resumable=true` 而 **`resumeVia=run_detail`** |
| F3 待确认 route 决策 | 13 | session `status=ready`、`runId=null`、`preflight.ready=true`、decision `mode=template` + `escalateTo` | `sideCards=["decisionCard"]`、`budgetGuard={configured:false,scopes:[]}`、`decision.escalateTo={templateKey:"video-reverse",reason:"你还要独立的反推交付包…"}` |

- 夹具首轮设计有偏差并已当场改正（留档在 `fixtures.err` 与补二-5）：F1 最初给的失败任务满足 `attempts>0 && status!=='succeeded' && !resultAssetId`（`projection.ts:170`）而落进 `uncertainTasks`，命中优先级更高的 branch7 得 `ambiguous_submission`；改法是把 F1 的任务置 `succeeded`（只靠 failed step 触发 branch8），另立 F1b 专演 `ambiguous_submission`。这是夹具问题，不是被测代码缺陷。
- 列名先 `pragma table_info` 自省后插入；未跑引擎、未启动任何 run、未调模型接口。

## 补二-3、四项逐项判定（第二档：隐藏画布 DOM + 接口字段）

| 授权验收项 | 判定 | 现场证据 |
|---|---|---|
| **A** easy 失败页诊断卡渲染（原因·事实·建议），且 easy 同时有「按原方案恢复制作」、建议区「查看制作详情」不重复 | **隐藏画布通过** | `/create/10`：`hasDiagCard=true`、`diagClass="diag diag-failed"`、`causeTitle="制作未完成"`、`causeDetail` 全文、`facts=["1 个步骤失败"]`；`suggestionButtons` 恰 2 条且 id 互异（`resume`+`open_run`）→ 同 id 去重成立；footer 另有的「查看制作详情」是 `RouterLink href="/runs/7"` 常驻入口，不计入建议重复 |
| **A′** easy 待核实形态的必勾清单（补强：证明建议与恢复块按 cause 分派） | **隐藏画布通过** | `/create/11`：`causeTitle="提交结果待核实"`、建议单条「核实后恢复」、`.verify` 出「以下无编号请求必须先在供应商侧逐项核实失败，全部勾选后才可恢复。」+ 2 个未勾选 checkbox（任务 #5 已核实失败 / 任务 #6 无编号）；**未勾选时「恢复制作」`disabled=true`** → 授权闸有效 |
| **B** route 失败卡不得出现「恢复制作」，只留『查看制作详情』 | **隐藏画布通过** | `/create/12`：`footerControls` 仅「更新状态」+ `a[href="/runs/9"]`「查看制作详情」；`buttonsAll` 中无 trim 全等于「恢复制作」的项；`.verify` 恢复块不挂载（`hasRecoveryVerifyBlock=false`）。同页 GET 原值 `resumeVia=run_detail`、`resumable=true` ⇒ 严格判据生效。**判别力说明**：`CreationProgress.vue:39-43` 是 `resumeVia === 'creation_session'` 的严格比较（本补充二环境字段恒在），旧数据面缺字段时按 `??` 回落，故本条必须在隔离实例对上取，现网 3001 截图无法区分修复前后（见补充节补3） |
| **C** 确认决策卡上「预算未配置」提示可见 | **隐藏画布通过** | `/create/13`：`decisionCard=true`（根 `div[aria-label="执行计划"]`，header「命中专业模板」）、`budgetNote=["未配置预算上限：本次执行不受预算熔断保护。可在 「统计 → 预算」 设置。"]`；对应 `AgentDecisionCard.vue:61` 的 `budgetGuard?.configured === false` 与 `:350-357` 的 `role="status"` 提示；GET 原值 `budgetGuard={configured:false,scopes:[]}` |
| **D** `escalateTo` 非 null 时出现『按建议重新规划』入口 | **隐藏画布通过** | `/create/13`：`escalateNote=["建议改用「video-reverse」：你还要独立的反推交付包（分镜 JSON + 文案包 + 审阅闸门），轻松创作不含该项 按建议重新规划"]`、`buttonsAll` 含「按建议重新规划」（`AgentDecisionCard.vue:328-343`）。**只看不点**——点击会 `router.push('/create')` 并写一次性预填，属写面，超出授权。反向对照：F1/F1b/F2 的 `escalateTo` 原值均为 null，页面也确实无该入口 |
| 可见像素面（任一项的截图形态） | **未验证（阻塞）** | activate/take_screenshot、select_page(bringToFront)、tab.screenshot 三条路径同报 `NATIVE_BROWSER_VIEWPORT_UNAVAILABLE … visible=false, attached=false, cdpAttached=true, visibilityState=hidden`；同页 `innerWidth=2560/innerHeight=1392` 可读 → 逻辑视口存在、物理表面未挂载。按红线三连失败即停，不以 DOM 冒充截图 |

## 补二-4、只读自证与取证手段

- 浏览器侧只做了 `goto` + `automation.evaluateScript`，**零 click／零 fill／零键盘**；`listNetworkRequests(includePreservedRequests:true)` 共 10 条 fetch/xhr，**非 GET 为空**（6× `GET /api/v1/runs?status=waiting_input`、4× 各会话/项目 GET），`listConsoleMessages(error,warn)=0`。上一轮失效的两条取证手段本轮恢复可用（当时对已加载页返回 total=0），故本补充二的网络层白名单是实测而非推断。
- 页面打开无自动写入：隔离库逐表数行与夹具插入集逐项相等（`creation_messages count=0`、`creation_sessions count=4 maxId=13`、`pipeline_runs count=3`、`pipeline_steps count=5`、`gen_tasks count=3`）。
- 除隔离端口外未发任何写请求；未调用任何模型接口（`AGENT_LLM_API_KEY=""` 显式置空启动）。

## 补二-5、收尾动作与残留

| 动作 | 结果 |
|---|---|
| 停本席启的进程 | `taskkill /T /F /PID 35048`、`/PID 16736`（先按 `Win32_Process.CommandLine` 认明是「`node --import tsx src/index.ts`」与「`vite.js --mode verify --strictPort`」才动手）。之后 `netstat` 中 3010/5310 无监听，3001 仍 `LISTENING 36688` |
| 删 `.env.verify` | 已删（`ls` 报 No such file） |
| 删一次性脚本 | `fix.ts`、`api-probe.mjs`、`verify-zero-write.ts` 与 `zero-check-*.db*` 副本已删；`fixtures.json`/`api-probe.txt`/`zero-check.txt`/`dom-evidence.md`/日志/`data`/`workspace` 按授权保留为证据 |
| 真实库与 3001 | 逐项未变（补二-1 表） |
| 自建浏览器 tab | 已 `tab.close()`，`tabs.list()` 回 `[]` |
| git | 未 stage／未 commit／未 push；`.superpowers/` 命中 `.gitignore:23`，工件不污染工作树；仓库写入仅本 `docs/test-report.md` |
| 后台任务通知 | 两条后台 shell 报 `failed exit code 1` = 本席 `taskkill` 强制终止所致，非服务自身崩溃 |

## 补二-6、还差什么才算「可见通过」（不在本席授权内）

1. **可见表面**：需用户在 Qoder 打开该 chat 的内置 Browser 面板并重跑一次截图；DOM 判据已备好，同一脚本可直接产出 4 张 PNG 到 `.superpowers/tmp-audit/vfy-ui/`。
2. **点击后行为**：「恢复制作 → 真续跑」「按建议重新规划 → 预填上屏」「确认执行计划 → 起 run」三条写面本轮一律未验，需另行授权（且须仍在隔离实例对上做）。
3. **端到端真实失败链路**：本轮夹具是直插终态，只证渲染与判据，不证引擎在真实失败下的 cause 分派——该面由 `probe-creation-diagnosis.ts` 等离线探针覆盖（见第十一轮主节），不在此重复主张。

---

# 第十三轮补：r22b 窄幅独立复验（2026-12-12，测试验收席）

完整取证与逐判据「命令＋实测」在仓库外：`D:/work/AI/Agent/_acs-verify-20261212/r22b/report-r22b.md`（该目录按授权保留，只读）。被测构建 = HEAD `90bd045` 下、四枚文件 mtime ≤17:24:20 的工作树（暂称 r22b′），本席测试窗 17:42:37–17:51:02 内四枚 sha16 复测无漂移。

## 十三-1、总判定

| 判据 | 判定 |
|---|---|
| 1 质量四表级联（本批 P0） | ✅ 通过 |
| 2 取消即立即可删 | ✅ 通过（cancel→delete 405ms 内一次 200，无轮询窗口） |
| 3 在途保护不回退 | ✅ 通过（未取消 running 直接 DELETE → 409 `run_active`，记录未被写坏） |
| 4 归属闸 | ⚠️ 闸本身通过（异 caller → 409 `run_not_owned`、`confirm_foreign=1` → 200）；**子预设「被拒 purge 已置 archived」不成立** |
| 5 孤儿日志不重建 | ✅ 通过（含决定性正向对照，可证伪） |
| 6 m79 37 vs 36 归因 | ❌ 席位申报的「console-spy 吞 1 行」**归因不成立**，真因见十三-3 |
| 冻结树指纹 | ❌ **不符**（停止条件，见十三-2） |

## 十三-2、指纹不符（停止条件，未由本席判定是否作废）

| 文件 | 声明 | 实测 `wc -l` | 实测 sha16 | mtime |
|---|---|---|---|---|
| `src/pipeline/engine.ts` | 800 / `6d65e87d76f90342` | 799 | `210128dc3ca96b19` | 17:24:20 |
| `src/pipeline/run-release.ts` | 19 / `f51b128404ea098e` | 18 | `5fa0c0c39dc90be5` | 17:19:41 |
| `src/pipeline/context.ts` | 118 / `2dd99b567313e897` | 117 | `5955d3cedc25ed50` | 17:11:56 |
| `scripts/probe-m79.ts` | 338 / `80272f8511d896e4` | 337 | `b695a11c6b27d776` | 17:12:48 |

四枚均以 `\n` 结尾，且对 raw／去尾换行／LF 归一／CRLF 归一／LF 去尾／CRLF 去尾共 6 种变体算 sha1 前 16 位——**无一命中声明值**；行数齐刷刷 −1。故不是「==800 行 vs `wc -l` 799」那一类口径差，而是内容不同。修复面在当前树上完整（`engine.ts:20/277/578`、`context.ts:67`、`run-release.ts` 全文两集四函数）。

附带：`_acs-runs-20261212/r22b-final-probe-ci.log` mtime 17:30:04、`698.1s` → 电池窗 ≈17:18:26–17:30:04，**覆盖 `run-release.ts` 17:19:41 与 `engine.ts` 17:24:20 两次写树** → `8734 断言 / 112 探针 / 跳过 19 / rc0` 属非静止树读数，入账前需静止树复跑（本席按任务书未重跑全量电池）。

## 十三-3、m79 断言数口径：差额真因

- 电池行 36；本席直跑 `probe-m79.ts`（rc=0）落盘 `"  PASS"` 行 **36**、文件内 `PASS` 子串 **36**、FAIL/SKIP 0，而 checker 自计数行写 **37 通过**。
- 再穿一层：进程内包 console 计数（预加载仓库外脚本，未改源码）→ `含 '  PASS' 调用次数=36 / PASS词元总数=36`。
  → 探针自身只发了 36 行，**runner 的 `parseProbeOutput`（`probe-lib.ts:329` 逐行 `\bPASS\b`）计数正确**，「runner 侧 console-spy 吞行」不成立。
- 分节实跑定位：run 12/12、project 8/8、batch 5/5、quality 5/5、**scheduling 落盘 10 / 自计数 11**。
- 源码钉死：`probe-m79.ts:312-313` 为量「删除后引擎噪声行」临时把 `console.log/warn/error` 替换成收集函数，而 `:317` 的 `check(真实取消 → 立即 DELETE → 200)` 正落在这扇劫持窗内——`passed += 1` 生效，但那行 `  PASS` 被推进探针自己的 `lines[]`，未达 stdout。
- 结论：37 = checker 真值，36 = 行计数读数；差额恒定 1（每枚 m79 必少 1，非环境抖动）。属**展示口径失真、非漏测**；`TOTAL 8734` 比 checker 口径少 1。修法是把那枚 check 挪出劫持窗（或窗内补发一行到还原后的 sink），本席不改探针代码，交实现席。

## 十三-4、判据4 与预设相反处

runs 路径的归属拒绝**完全只读**：run 9 由 callerA 建并 cancel（库里 `input._caller=callerA`、`status=cancelled`），callerB 带 `?purge=1` 删 → 409 `run_not_owned`；副本三件套前后对账为 `拒绝前 status=cancelled → 拒绝后 status=cancelled`、步骤仍 10 行、run 日志文件仍在、盖戳未改。源码同证：`routes/runs.ts` ownership 判定先于 `detachForDeletion`/`purgeRunRecords`/`removeRunLogFiles`；`routes/runs.ts` 与 `services/run-delete.ts` grep 不到 `archived`，`pipeline_runs` 无 `deleted_at` 列（实测报 `no such column: deleted_at`）。`archived` 属 **projects** 删除路径语义。→ 建议改判据文本而非改产品（实测行为更安全）。

## 十三-5、判据5 的可证伪做法（复现要点）

第一版（挡板 reject 后释放）不可证伪：`logs/phaseC.log` 里对照 run 的日志同样不增长（265 → 265），「删后 absent」无法区分「抑制生效」与「本来就不写」。改用**合成 200 响应**释放（`fetch-stub.mjs` 的 `R22B_FAKE_OK=1`，零真实出网）后：三枚 run 只差 cancel/delete，`A(cancel+delete) 12.log` 在 t=+1s…+12s 全程 absent，而 `B(仅取消)` 266→416、`C(不动)` 266→651，新增行正是释放点后 2ms 的 `[draft] LLM 返回 169 字符`。归因钉死靠文件时间戳：被删 run 12 的项目仍写出 `projects/15/texts/1797069049711-draft.md`（49.711 > 释放 49.708 > DELETE），证明链在删除后照常执行并越过 `ctx.log` 调用点——该行被 `isReleasedForDeletion` 丢弃，而非未执行。

## 十三-6、观察（不在判据内）

1. run 物删后残链仍产出资产文件（孤儿日志有护栏、相对已删 run 的孤儿资产无判据覆盖）。
2. runs 与 projects 的「拒绝后状态」语义分叉，判据/文档应按路径分写。
3. 劫持窗内那枚 check 的标题若改成含 `run ${runId}`，会自增 `noisy` 并使 `noisy<=1` 自咬——结构风险，当前未触发。

## 十三-7、红线与收尾实测

隔离实例 3911（`health workspace=…\r22b\ws\workspace`）、进程内出网挡板双路自证（`R22B_STUB_LOADED` + 挡板自写 `stub-trail.log` pid=39416）、LLM Key 为占位串；查库一律副本三件套同拷 + 参数绑定（cwd=`apps/server`）；未改 schema；未写真实 `data/studio.db`；未碰 `_acs-db-salvage-20261212/`。
收尾：杀 PID 39416 后 3911 无监听、3001 仍 `LISTENING 36688`；临时物清零（清理前 `data=51584KB ws=538KB snapA=1252KB snapB=4648KB snapC=4648KB` → 全部「无」，含复制进来的 46M 模型副本）、`%TEMP%\acs-probe-m79-*` 7 → 0；证据保留 `logs/`(43) `scripts/`(10) `bodies/`(16) `fetch-stub.mjs` `env.sh`。仓库写入面仅本文件本节；未 stage／commit／push／tag，未动 `package.json`/lock/`node_modules`，未 install。
