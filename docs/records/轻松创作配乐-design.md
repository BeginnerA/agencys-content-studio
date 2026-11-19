# 轻松创作配乐（BGM）设计

> 日期：2026-11-09
> 范围：`creation-chat` 方案契约与预检、批准快照（recipe）、严格合成的 BGM 解析、续跑未计价判定、确认卡配乐区块、工作台 BGM/音效绑定面的诚实性。
> 结论：**轻松创作成片恒为「纯视频 + 旁白」不是模型能力问题，而是配乐从模板到执行链的三层接线缺口**。本设计把配乐模式作为「批准方案」的一部分冻结（三档：库内自动选曲 / AI 生成 / 不配乐），默认库内；曲库为空时在确认卡显式弹出选择，绝不静默按无 BGM 继续。音效本轮不做，但把「绑了也不生效」的假承诺改为可行动拒绝。

## 1. 背景与证据

现网症状：轻松创作（含视频反推二次创作）产出的成片从未出现背景音乐或音效。以「冰晶王座与白龙之环」（项目 80 / run 144）为例，成片只有画面 + 旁白 + 字幕。

三层接线缺口（均为读码与只读数据核对所得，未改动代码）：

1. **模板从未映射配乐参数，且严格交付排除智能补乐。**
   `workspace/templates/easy-video.yaml:69` 的 compose 步骤 params 只有 `{ fps, transition, cover, strict_delivery }`，不含 `bgm_mode`；`easy-dialogue.yaml` 同样。而 `apps/server/src/services/smart-bgm.ts:212` 的智能补乐块条件是 `!opts.strict && !asset && bgm_mode ∈ {auto, music_gen}`——轻松创作模板 `strict_delivery: true`，两条判据同时把它关在外面。对照专业链：`mengbao-episode.yaml:81,88` 显式映射 `bgm_mode`（默认 auto）与 `bgm_prompt`，合成期 `bgm_volume: 0.25`——**能力本来就在，只是没接到轻松创作**。
2. **严格交付只认「批准方案里的 bgm 参考」这一条窄口径。**
   `apps/server/src/pipeline/actions/ffmpeg-merge/index.ts:378` 的 `strictBgmAssetId` 只取 `recipe.refs` 中 `role === 'bgm'` 的素材；而该 ref 的唯一来源是对话附件登记（`creation-chat/attachments.ts:21` 音频默认 role 即 `bgm`）。规划期明确禁止 LLM 产出配乐（`creation-chat/planning.ts:65`「BGM：不进 LLM 上下文（仅在 refs 里登记，执行期消费）」）。即：除非用户在对话里手动挂一段音频，轻松创作的 BGM 恒为 null。
3. **音效在严格链被硬阻断。**
   `ffmpeg-merge/index.ts:429` `strict ? new Map() : await loadSfxAssets(...)`；`route-hint.ts:107` 与 `graduate.ts:108` 把「背景音乐」列为专业链能力——历史上是刻意设计，不是遗漏。

数据面佐证：全库音频资产中不存在任何一支真实 BGM（仅 2 条测试占位的静音文件）；`MONTAGE_BGM_DIR` 未配置、无同名 `*.bgm.json` 侧车；新项目天然没有任何音频资产。run 144 的合成溯源快照本身写着 `bgm: null, sfx: null`。

反推二次创作放大该缺口：`video-analyze.ts` 只为 ASR 把音轨抽到临时目录（`:216`），转写完成即在 `finally` 里 `rmSync` 整目录（`:297`），摘要口径本身也只有「场景时间轴 + 人声转写」（`:307`）；反推承接包同样只带画面分镜与人声（`reverse-pack.ts:165-168`）。原片的音乐、节奏、氛围在整条复用链路上被整体丢弃——**因此「原视频很好，二创只剩画面 + 旁白」是链路上必然，不是模型没做好**。

由此还有一个**独立的诚实性缺陷**（与配乐能力无关，属 bug）：`routes/compose.ts:50-70,88-112` 的 BGM/音效绑定端点对任何 run 都返回 201 与「BGM 已绑定（重新合成后生效）」，前端 `ComposeSettingsModal.vue`、`ShotSfxModal.vue` 对轻松创作 run 同样可达；但严格合成根本不读这些行（`index.ts:429`、`smart-bgm.ts:202` 只在非严格分支查 `loadBgmAsset`）。用户绑完看到成功提示，重合成后什么都没发生。

## 2. 目标、非目标与决策

### 2.1 硬约束

- **存量零漂移**：历史方案 JSON 不带配乐键，重算 `planHash` 必须逐字节不变，在途批准与已完成 run 行为不变。
- **不改模板**：`easy-video.yaml` / `easy-dialogue.yaml` 一律不动。模板哈希进入 `recipe.templateHash` 与 `assertRecipeSources` 校验，改模板会作废全部在途批准；配乐真源放在方案侧，模板侧不新增旋钮。
- **不静默**：曲库为空、AI 生乐实例未配、AI 生乐未计价，一律以可见闸门表达，绝不回落成「按无 BGM 继续」。
- **批准即执行真源**：配乐结果随 recipe 冻结，与 `planHash` / `assertRecipeSources` 同一套约束，不开第二条「不受批准约束的写入口」。
- **不重复付费**：AI 生乐是供应商计费调用，重合成 / 断点续跑必须复用已绑定乐曲，不重复生成。

### 2.2 决策表（用户裁定）

| 议题 | 决策 |
| --- | --- |
| 配乐真源放哪 | **进「批准方案」**：`plan.music`，随之进 `planHash`；改档 → 哈希变 → 旧确认作废须重新确认 |
| 默认档 | **库内自动选曲**（免费）；AI 生成为可选档 |
| 曲库为空时 | 确认卡**显式弹出三条出路**：挂音频参考 / 改 AI 生成（未计价须显式接受）/ 不配乐；不允许静默无 BGM |
| 音效 | 本轮只做 BGM；音效写面**改为诚实**（轻松创作 run 明确拒绝并指向专业链） |
| 不做 | 反推携带原片「声音设计」维度（下轮候选）；原片音频直接复用（版权另立项） |

### 2.3 交付切分

两块互不耦合，可独立验收与独立回滚：

- **诚实性收口（第 8 节）**：纯 bug 修，不依赖任何配乐能力接线，先行落地即可立刻止住「绑了没反应」的假承诺。
- **配乐能力（第 3–7、9 节）**：契约 → 预检 → 执行 → 成本恢复 → 确认卡，顺序即依赖顺序；其中第 7 节（漂移 / 未计价 / 预算）必须与第 6 节同一批次落地，否则会出现「确认时问过、续跑时静默重钉」的裂缝。

## 3. 契约层：`plan.music`

`apps/server/src/services/creation-chat/contract.ts` 的 `creationPlanSchema` 增加可选键（与 `refs` / `refsAnalysis` / `performance` 同一形态：服务端权威写、缺省不挂键）：

```ts
// 配乐模式（服务端权威写，LLM 同名键不采信）：library = 库内自动选曲（免费）/
// generated = AI 生乐（供应商计费）/ off = 明确不配乐。
// 缺省不挂键 = 存量方案逐字节零漂移，执行期按「无配乐」现状处理。
music: z.enum(['library', 'generated', 'off']).optional(),
```

同时导出 `musicBindSchema = z.object({ music: z.enum(['library', 'generated', 'off']) }).strict()` 供确认卡写入口使用。

因 `creationPlanSchema` 是 `.strict()`，一旦该键成为合法字段，LLM 自报的 `music` 就会被静默接受——因此规划期必须**先剥再写**，与 `planning.ts:340-343` 对 `shots.source` 的处理同一先例（见第 4 节）。

`music` 属于 `plan` → 天然进 `planHash = hashJson({ plan, execution })`（`planning.ts:368`）。改档即作废旧确认，符合「方案内冻结配乐模式」裁定；这与画质档位（`resolutionOptions` 顶层加法、不进哈希）是两种刻意的不同语义：**画质不改执行内容的性质，配乐改**。

## 4. 规划层：写默认档

`apps/server/src/services/creation-chat/planning.ts` 在「已采纳参考编译进方案」那一段（`:332-344`）追加：

1. 剥掉 LLM 自报键：`const { music: _llmMusic, ...rest } = reply.plan` → 服务端统一决定。
2. 按只读候选统计写档：`reply.plan.music = 'library'`（新方案一律显式写默认档，给用户一个「成片有配乐」的起点，而不是又一个需要自己发现的开关）。
3. 回复正文追加一行可见说明（与 `renderReverseFactsLine` 同一「数字与真源同源」写法）：曲库候选 N 段时「背景音乐：库内自动选曲（候选 N 段）」；N 为 0 时「背景音乐：当前无可用曲库候选，需在确认卡选择配乐方式」。

反推二次创作复用链（`reverse-pack.ts`）不改：包内不含配乐字段，新方案照常拿到 `library` 默认档，再走同一预检闸门——这正是「冰晶王座」案例的修复路径。

对白方案（`performance: 'dialogue'`，模板 `easy-dialogue`）同样写默认档，不特判：症状一致（对白成片也没有配乐），且混音侧已有更保守的音量上限（对白 0.12），不需要额外闸门。

## 5. 预检层：闸门、快照与透出

`apps/server/src/services/creation-chat/preflight.ts`：

### 5.1 只读候选统计

`smart-bgm.ts` 新增导出纯查询（不复制入库、不写盘、不计费）：

```ts
/** 曲库候选只读统计（预检用）：口径与 resolveAutoBgm 候选同源——
 *  项目内未删且文件在盘的音频资产（未绑 run 或绑本 run）+ MONTAGE_BGM_DIR 目录文件数。
 *  与选曲不同的是绝不落盘：预检是只读面，不能为了「统计」把曲库复制进项目。 */
export async function countBgmCandidates(projectId: number, runId?: number):
  Promise<{ total: number; unlicensed: number }>
```

`unlicensed` 统计 `has_license === false` 的候选数（`bgm-library.ts` 既有判据；目录侧车经 `readBgmMeta` 只读解析，不为统计而复制入库），用于确认卡的授权透明度提示；不阻断（入库授权本就不是系统能代用户保证的事）。

### 5.2 档位闸门（放进 `try`，与既有 `CreationError` 同法成为 issues → `ready = false`）

| 条件 | 结果 |
| --- | --- |
| `music === 'library'` 且 `countBgmCandidates().total === 0` | `bgm_library_empty` 422：「当前没有可用背景音乐：曲库为空。可在对话里挂一段音频作为参考、改用 AI 生成配乐，或选择不配乐」 |
| `music === 'generated'` 且 `resolveEndpoint('music')` 不可用 | `missing_music` 422：「请在 AI 配置启用音乐实例，或改用库内配乐 / 不配乐」 |
| `music === 'generated'` 且单价解析为 null | 不阻断，进 `estimate.unpriced`（既有 `acceptUnpriced` 显式接受闸） |
| `music === 'off'` | 无闸（明示无配乐） |
| `music` 缺省（存量方案） | 无闸、无透出——逐字节现状 |

### 5.3 快照与预估

- `music === 'generated'` 时钉端点：`execution.endpoints.music = await snapshot(musicEp, 'music', 'second')`。进 `planHash`，因此实例或价格变化 → `configuration_changed`（与 audio/image/video 同判据，不新造机制）。
- 预估并入 `:164` 的既有三元组循环，扩为含 `['music', plan.duration]`：未计价进 `unpriced`，有价则 `knownCost += plan.duration × unitPrice`（按片长秒数预估，实际用量按生成返回时长记录——预估口径与用量口径的差异在确认卡以「约」表达）。
- 预算闸 `checkBudget`（`:179`）因此自动覆盖生乐费用，无需单独接线。

### 5.4 确认卡透出（顶层加法，不进 execution → 不改 planHash）

`CreationPreflight` 增顶层字段，沿用 `resolutionOptions` / `brandSummary` / `dialogueMode` 的先例（`preflight.ts:35-43` 注释即该规则的出处）：

```ts
/** 配乐摘要（仅确认卡信息透出）：plan.music 缺省（存量方案）时为 null，不打扰。
 *  choices 恒为三档全集（改档是用户权利，不因当前档可用而藏掉另两档）。 */
musicPreview: {
  mode: 'library' | 'generated' | 'off'
  library: { count: number; unlicensed: number }
  generated: { available: boolean; provider: string | null; model: string | null; unitPrice: number | null } | null
  choices: Array<'library' | 'generated' | 'off'>
} | null
```

`musicPreview` 在 `try` 之外计算（仿 `brandSummary`），统计失败降级为 `null`，不左摇预检结论。

## 6. 执行层：严格合成的配乐 carve-out

### 6.1 recipe 契约

`recipe.ts` 的 `recipeSchema.endpoints` 增 `music: endpointSnapshotSchema.optional()`；`superRefine` 增互斥守卫（与既有对白/旁白互斥同段）：

- `plan.music === 'generated'` → 必须有 `endpoints.music`（否则「AI 生乐缺少已批准端点快照」）。
- `plan.music ∈ {library, off}` 或缺省 → 不得携带 `endpoints.music`。

`refs` 与 `music` 并存时以 ref 为准（见 6.2），`superRefine` 不禁止该组合：用户既挂了参考乐又选了 library 属正常输入，不需要为此再造一条拒绝。

### 6.2 `resolveMergeBgm` 的严格分支

`ffmpeg-merge/index.ts:375-379` 传入新参数 `musicMode: recipe?.plan.music ?? null`（`recipe` 变量在该文件 `:81` 已存在，`strict` 之外恒为 null，无需新解析）。`smart-bgm.ts:190-225` 只改严格分支，非严格分支逐字节不动（含 `params.bgm_mode` 驱动的智能补乐块）：

```
if (strict) {
  1. 批准 bgm 参考     strictBgmAssetId !== null → 该资产（现状窄口径，优先级最高，行为不变）
  2. 本 run 已绑定     loadBgmAsset(runId) 命中即复用（新增，复用非严格分支同一个查询，不是新机制）
  3. 按冻结档补乐      musicMode = library   → resolveAutoBgm(ctx, total, mood)
                      musicMode = generated → resolveSmartBgm(ctx, 'music_gen', total, prompt, mood)
                      musicMode = off        → null（明确无配乐）
  4. musicMode 为 null （存量方案）→ null，与今天逐字一致
} else {
  现状不变：loadBgmAsset → 未命中且 bgm_mode ∈ {auto, music_gen} → 智能补乐
}
```

第 2 步是「不重复付费 / 不重复选曲」的实现点：重合成与断点续跑都落在已有绑定上。`generated` 内部先 AI 生成、失败降级库内（沿用 `resolveSmartBgm` 既有降级，log 明写「已降级库内自动选曲」）。

`prompt` 取 `plan.style` + 片长 + 情绪聚合（`aggregateRunMood` 既有能力），与 `smart-bgm.ts:216` 的构造同式，不新写提示词模板。非严格 run 的 `recipe` 为 null，因此 `musicMode` 恒 null，第 3、4 步对混剪与专业短剧链零影响。

配乐音量 / 淡入淡出沿用现状（`index.ts:373-374`：对白 run 上限 0.12，旁白默认 0.25），本轮不新增旋钮——`_compose.bgm_volume` 对严格链本来就生效，工作台调音量不受第 8 节拒绝面影响。

### 6.3 溯源与产物

无需新增字段：合成快照已写 `bgm: { asset_id, volume, fade, auto_selected }`（`index.ts:688`）与 `recordMergeProvenance(bgmAssetId)`（`:586`）。验收即看这两处由 null 变为实际资产 id。

## 7. 成本与恢复面

配乐端点一旦进 recipe，就必须与既有「配置漂移 / 未计价 / 续跑」三判据同源，否则会出现「确认时问过了，续跑时静默重钉」的裂缝。

- **漂移检查**：`describeRunConfigDrift`（`recipe.ts:124-160`）在 audio/image/video 循环之后单独处理 `recipe.endpoints.music`（仿 `recipe.asr` 的先例）：不可解析 → 追加 `{ service: 'music', from, to }`。前端 `apps/web/src/lib/confirm.ts:59-70` 的 `configDriftText` 标签映射补 `music: 'AI 生乐'`，否则中文界面出现无标签的漂移行。
- **续跑未计价**：`remainingUnpriced(recipe, tasks, musicPending)` 增第三参（默认 `true`，保守：宁可多问一次，不可漏计费）。判据 = 本 run 尚无已绑定乐曲（`await loadBgmAsset(run.id) === null`）且 `recipe.endpoints.music` 存在；命中则列入「`provider / model`（AI 生乐 × 1）」。三处调用点（`execution.ts:239` 续跑、`routes/runs.ts:148` 运行详情恢复读面、`projection.ts:197` 会话投影）各补一次 `loadBgmAsset` 并传入。
- **就地重钉**：`retryCreation` 的 `Object.entries(recipe.endpoints)` 漂移重钉循环（`execution.ts:185`）天然覆盖新增的 music 键（同 `resolveEndpoint` 派发），但 `rePinEndpoint` 的 service 联合类型与 `spec` 映射需补 `music → { kind: 'music', unit: 'second' }`。
- **预算**：`remainingCost`（`execution.ts:301-310`）补 `musicPending ? (recipe.endpoints.music?.unitPrice ?? 0) * plan.duration : 0`。

## 8. 诚实性收口（独立于配乐能力的 bug 修）

轻松创作 run 批准后不得再被写入不受批准约束的执行输入——这是 `assertRecipeSources` 的既有立场，绑定端点却绕过了它。

- **服务端**：四个绑定写入口 `bindBgmFromUpload`（`compose-config.ts:299`）、`bindBgmFromAsset`（`:342`）、`bindSfxFromUpload`（`:432`）、`bindSfxFromAsset`（`:477`）在 `requireEditableRun`（`:116-130`，现仅校验 run 状态、不辨链种）之后增加链种守卫：`isEasyChainRun(run)` → `409 easy_chain_locked`。
  - BGM 文案：「轻松创作的背景音乐随批准方案冻结：请在对话里把音频挂为参考（批准后生效），或在确认卡改配乐方式；如需逐次调整请用专业链模板」。
  - 音效文案：「轻松创作不做逐镜音效；需要逐镜音效请用专业链模板制作」。
  - 守卫落在服务层而非路由层，避免另一个写入口（`compose/bgm` 的 multipart 与 JSON 两条分支、工作台外的重合成入口）绕过。
- **前端**：`ComposeSettingsModal.vue`（`:119-163` BGM 区）与 `ShotSfxModal.vue` 在轻松创作 run 上不渲染绑定 / 上传 / 移除操作，改为一条说明 + 指向对话参考托盘的入口；`components/shot/board/index.vue:288,296` 的音效按钮同步隐藏。移除「（重新合成后生效）」这句在严格链不可能兑现的话——非严格链保留原文案。
- **不改**：`_compose.bgm_volume` / `bgm_fade` 对白/旁白音量微调仍开放（严格合成确实读它，见 6.2 末段），拒绝面只针对「选哪支乐 / 加哪条音效」。
- **接线方向约束**：守卫需要的 `isEasyChainRun` 真源在 `creation-chat/recipe.ts`，故依赖方向为 `compose-config.ts → creation-chat/recipe.ts`（已核对 `recipe.ts` 不 import `compose-config`，无反向环）。判定不复制一份，避免两处「什么算轻松创作 run」漂移。

## 9. 确认卡界面

`apps/web/src/views/easy-create/` 新增 `CreationMusic.vue`，挂在 `CreationStartupOptions.vue` 的画质区块与品牌区块之间（`:61-70` 的既有条件渲染模式：无内容不打扰——`musicPreview === null` 即不渲染）。

- 数据源：`detail.preflight.musicPreview` + `detail.plan.music`。类型落 `apps/web/src/lib/types/creation-chat.ts`（与既有 `resolutionOptions` / `brandSummary` / `dialogueMode` 同段，`:207-217` 附近），两端形状单一真源。三档单选，每项带事实副标题：
  - 库内自动选曲：「候选 N 段（其中 M 段无授权标注）」，N=0 时该档禁用并原样显示服务端拒绝文案（判据在服务端，前端不另算一套）。
  - AI 生成：显示 `provider / model`；`unitPrice === null` 时并显「未计价」徽标，确认须勾「接受未计价项」（复用既有 `acceptUnpriced` 通道，不新增第二个费用确认控件）。
  - 不配乐：明示「成片只有旁白与画面音」。
- 改档调用新端点 `PATCH /creation-sessions/:id/music`（服务端新文件 `creation-chat/music-bind.ts`，照 `ref-bind.ts:16-88` 的形状：`creationWrite` 单写、状态门 planning/starting → 409 busy、已起 run → 409 已冻结、重写 plan → `preflightPlan` → `hashJson` → 哈希变则 `planRevision + 1` → 返回 `creationDetail`）。零 LLM、零计费。
- 返回后确认按钮回到「未确认」态（`planHash` 已变，旧 `planHash` 上送自然 `409 stale_plan`），用户重新点「开始制作」——这是「方案内冻结配乐模式」裁定的兑现点，界面文案须说明「改配乐需重新确认方案」。
- 曲库为空的第三条出路（挂音频参考）不是本组件的按钮，而是既有对话附件区；文案指向它，并如实说明「挂上后需重新规划才会进入方案 refs」（`addAttachment` 不触发规划，refs 在规划期编译——不把这条链说成即时生效）。

## 10. 验证

新增探针（沿用 `apps/server/test` 现有 `probe-*` 的位置与命名风格），逐节须先红后绿：

1. **零漂移红线**：不带 `music` 键的历史方案 JSON → `planHash` 与改动前逐字节一致；`musicPreview === null`；`resolveMergeBgm` 严格分支产物 `bgm: null`（现状不变）。
2. **默认档**：新规划方案带 `music: 'library'`（LLM 自报 `music: 'off'` 被剥掉，服务端写 library）。
3. **空曲库闸门**：`total === 0` → `ready = false`、issue code `bgm_library_empty`、`confirm` 返回 409 且 message 含三条出路；曲库放 1 支后同会话改档 → `ready = true`。
4. **库内选曲生效**：`library` 档 + ≥1 候选 → 严格合成日志与快照出现 `bgm.asset_id` 且 `auto_selected: true`；**重合成不重复选曲**（第二次复用 `loadBgmAsset` 命中同一 assetId）。
5. **AI 生乐档位**：无 music 实例 → 422 `missing_music`；有实例无价 → `estimate.unpriced` 含生乐项，`acceptUnpriced=false` 拒绝、`true` 放行；有价 → `knownCost` 含 `片长 × 单价`。
6. **改档作废确认**：`PATCH music` 后 `planRevision + 1` 且旧 `planHash` 确认 → 409 `stale_plan`。
7. **recipe 互斥守卫**：`generated` 无 music 快照 / `library` 带 music 快照 → `recipeSchema` 拒绝。
8. **续跑面**：`describeRunConfigDrift` 报告 music 漂移；`remainingUnpriced` 在未绑定乐曲时列出生乐项、已绑定后不列（复用不重复计费的判据可测）。
9. **诚实性**：轻松创作 run `POST compose/bgm`、`POST compose/sfx` → 409 `easy_chain_locked`（含可行动文案）；非严格 run 同请求仍 201（不回退既有能力）；`bgm_volume` 写入在轻松创作 run 仍生效。
10. **前端**：浏览器走查确认卡三档与空曲库禁用态、改档后须重新确认、轻松创作 run 工作台不再出现 BGM/音效绑定入口。

真链路验收（会实际调用音乐供应商出钱）不并入上述自动化，需单独授权后在隔离环境（`.env.verify` 先例）跑一次；未跑则在报告里保持「⏳ 未验收」，不折算成通过。

## 11. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 曲库为空是常态（本机既无 `MONTAGE_BGM_DIR` 也无音频资产），library 默认档会把确认卡变成阻塞 | 这正是「不许静默」的兑现：闸门文案给三条出路，其中「AI 生成」在已配音乐实例时可即时选；同时界面提示曲库落位方式（`docs/records/bgm-library-spec.md` 的入库规范） |
| 情绪选曲依赖本地 embedding，缺失时退化为纯时长 | 沿用既有降级（`resolveAutoBgm` 无向量仍出候选），确认卡不承诺情绪匹配，只承诺「库内自动选曲」 |
| 严格链新增混音可能改变成片时长/淡入淡出边界 | BGM 混音走既有 `args.ts:215-233`（`-stream_loop -1` + `amix duration=first`），不改段列与总长计算；探针 4 断言总长不变 |
| `plan.music` 进 planHash 后，每次规划都写默认档 → 与「缺省不补值」惯例相冲 | 惯例约束的是**存量 JSON 重算**（不补值即零漂移），新方案显式写档属新语义，两者不矛盾；探针 1 专测存量零漂移 |
| 已挂 bgm 参考 + library 档并存时选哪支 | 明确优先级：批准参考 > 已绑定 > 档内补乐（6.2 短路顺序），探针覆盖该组合 |

## 12. 明确不做

- 反推链路携带原片「声音设计」维度（音乐/音效/节奏摘要）：下一轮独立设计，涉及 `video-analyze` 音轨保留与摘要 schema 扩展。
- 原片音频直接复用作 BGM：版权面单独立项。
- 轻松创作逐镜音效：本轮只把写面改诚实，能力仍归专业链。
- 模板侧新增 `bgm_mode` 映射或改 `easy-*.yaml`：会作废全部在途批准，本设计不需要。
- 旁白链复用视频模型自带的原生音轨：`ffmpeg-merge/args.ts` 在旁白路线只从视频输入取 `[i:v]`，音频轨改由配音/BGM 提供（原生对白路线 `nativeAudio` 才 concat `[nativeN]`），模型逐帧对齐的环境音因此从未进入成片。本轮只接 BGM，该缺口独立立项（涉及音轨保留策略与混音优先级）。
