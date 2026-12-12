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
