# AI 配置与记忆模型

「AI 配置」页（`/settings`）四个能力通道的配置指引，以及本地向量记忆与 embedding 模型说明。

## AI 配置指引（四通道）

「AI 配置」页（`/settings`）按能力分四个 tab；每个 tab 可建多个供应商实例，同类型内 `is_default` 为默认通道（未设默认按 priority）。

| tab | service_type | 说明 |
|---|---|---|
| 文本生成 | `llm` | OpenAI 兼容 Chat Completions；未建实例时回退 `.env` 的 AGENT_LLM_* 网关 |
| 图片生成 | `image` | OpenAI 兼容图片接口（支持在线拉取模型列表） |
| 视频生成 | `video` | 轮询型视频供应商（提交任务 + 轮询回查）；duration / resolution / aspect_ratio 由项目设置与模板 `defaults.video` 级联 |
| 语音合成 | `audio` | OpenAI 兼容 `POST /audio/speech`（mp3 落盘） |

- 密钥只存 `data/secrets.json`（0600，不入库不进 git）；编辑实例时 api_key 留空 = 不改密钥
- 实例可「测试」连通（文本 1 次最小对话 / 图片 1 张真实出图）
- 对应通道未配置时 action 报错带指引（如 `gen_motion` → 视频生成 tab）
- 模板 `defaults` 指定的 `provider`（如 `openai_image`）需存在同 providerKey 实例；不符时按报错指引补建实例，或在项目设置中覆盖 provider
- 显式型号按声明选实例（图片通道）：模板 / 项目设置显式指定 `model` 时不再固定取默认实例——先找实例自身配置该型号的，其次按 kit 型号目录（按 baseUrl 网关主机登记）找声明该型号的实例；型号只在网关目录登记、而没有任何活跃实例声明它时，出图动作在入队前直接报错并点名「哪个网关的实例缺失」（不发供应商、不产生失败任务）；目录未登记的型号（中转站自定）保持默认档、不拦截
- 提示：视频通道改配置（型号/参数）**立即影响后续任务**（含运行中 run 的待执行任务）——改前请确认型号与项目 `settings.video` 参数兼容
- 「一句话成片」视频档位（M32·Tier A）：视频模型的时长 / 分辨率 / 生成模式档位以服务端「单一真源表」（`apps/server/src/adapters/video-capabilities.ts`）为准——命中背书（MiniMax / 火山 Seedance / 万相 / Pollinations）时预检自动按表推导，**AI 配置实例表单里没有、也不该有这项配置**（档位是型号事实，不是某个功能的开关）。未背书（如 SiliconFlow、kling、中转站自定型号）时预检按 `capabilities_unverified` 拒绝执行，指引在该实例「高级 · 其他透传参数」JSON 里写 `creationCapabilities`（须 `model` 与实例所选型号一字不差，保存时由写侧闸 `videoCapsDeclarationIssues` 逐字段校验）。真源表的只读查询出口是 `GET /api/v1/api-configs/video-caps?provider_key=&model=`（供端点与探针核对档位值域，表单不再调用）
- AI 配置「选中即生成」（M33·Tier A）：新建 / 编辑实例选供应商 + 模型后，系统按服务端「定价真源表」（`apps/server/src/adapters/pricing-capabilities.ts`）**自动带出参考定价**（命中→预填、可改、标注来源锚点；未命中→回落手填并提示核实），与 M32 视频能力档位背书 + 「该通道首个实例自动建议设为默认」共同实现「选模型即生成完整实例草稿」。跨通道建议端点：`GET /api/v1/api-configs/model-suggest?provider_key=&service_type=&model=`。纪律：参考定价**仅用于建实例预填**，不注入事后计价（计价仍是 实例 pricing → 全局 `settings.pricing` → 未计价）；表内只登记经供应商公开定价页核实的条目（首批 DeepSeek / 通义 / 万相图像），未核实一律回落手填、绝不塞通用默认价
- 语音通道可声明情绪透传：实例 extra 设 `emotion_param`（如 `emotion`）+ `emotion_map`（基调词 → 供应商值）后，tts 按台词 `emotion_hint` 自动透传该参数；未声明则仅记录 `asset.params.emotion_key` 不透传；项目设置（或模板 defaults / 集级 `_params` 的 audio 块）可写 `emotion_map` 覆盖同名基调词、其余键沿用实例映射（`emotion_param` 仍只由实例声明）
- 阿里百炼语音按模型族选协议（kit `synthAliyunQwenSpeech` 内部分流）：qwen-audio 系列走专用 SpeechSynthesizer 接口 + CosyVoice 音色（默认 `longanhuan_v3.6`），qwen3-tts / qwen-tts 走多模态生成接口（默认 `Cherry`）；跨族音色在提交前拦截并给出改正路径，不再让供应商回 400
- 扩展参数已结构化（M38·Tier A）：实例表单不再只有一个「鬼才知道配啥」的裸 JSON 框——系统按服务端「扩展参数单一真源表」（`@agencys/ai-provider-kit` 目录，宿主经 `resolveExtraSchema` 直取）为每个供应商**动态渲染已知字段**（音色下拉 / 出图尺寸 / 随机种子 / 视觉理解勾选 / 火山 `appid`（标必填）等），带中文标签、默认预填、用途说明；前端经 `GET /api/v1/api-configs/extra-schema?provider_key=&service_type=` 拉取字段清单。**扩展参数只承载通道与型号事实**：换掉「这次内容是什么」的键（参考图 / 参考视频 / 参考音频 URL 列表、模型原声开关、水印）由 `apps/server/src/adapters/instance-extra-policy.ts` 从字段清单里剔除、保存时逐键拒绝（真源在 `GET` 出口与写侧同一处，界面不再引导填写也存不进去）——视频请求体按 `{ ...实例 extra, ...本次参数 }` 组装，实例级键是底座，留在实例上就会在每条没被显式覆盖的真实请求里原样发给供应商（且已计费）。这些决定的归属入口：参考素材按镜头选（分镜的「场景/道具参考图」与画布参考素材，引用素材库资产）、带不带模型原声由创作音轨决定（对白链强制带声，其余走配音/BGM 合成链）、产出水印在品牌设置的水印槽（平台 / 项目 / run 三级）。留在实例侧的都是通道与型号事实：鉴权路由（`appid` / `resource_id`）、透传协议映射（`emotion_param` + `emotion_map`，取值来自台词 `emotion_hint`）、已核实能力声明（`asr_model` + `asr_protocol`，两键同时命中该实例才参与人物对白转写）、双能力用途声明（`audio_caps` = `tts` / `asr`，逗号分隔、可同时声明；留空按型号名推断，推断不出用途的型号被排除出配音池、由该声明入选——表单已结构化呈现）、型号档位（`size` / `voice`——实例声线排在声线优先链末级兜底，逐角色 / 逐台词配置覆盖它）、自建工作流的部署设定（`workflow_json` 与其 `{{negative}}` 占位符填充 `negative_prompt`——逐镜负向词另走「必须剔除：」提示词锚点，两条通道并存不互相覆盖）。裸 JSON 降级进「高级 · 其他透传参数」，用于真源表未覆盖的自定义网关参数与未背书视频型号的能力声明（裸 JSON 同样过这道层级闸——那几枚创作输入键从任何入口提交都被逐键拒绝，`creationCapabilities` 则另由能力声明闸校验），普通用户无需触碰。轻松创作音色：未配置时按供应商真源默认兜底（阿里→`Cherry`（qwen-audio 族为 `longanhuan_v3.6`）、OpenAI/Pollinations→`alloy`、火山→`BV700_streaming`），**不再强制手填**；SiliconFlow「模型:音色」无通用默认，仍需在「音色」字段显式填写（不猜测、不注入占位音色）
- 音色/尺寸已逐模型化（M39·承接 M38）：扩展参数表单按实例**所选模型**给出专属候选与默认（对齐 Toonflow voices[] 声明范式）——如 qwen3-tts-flash 系 36 音色（含方言/美语）、gpt-4o-mini-tts 11 音色 vs tts-1 系 9、CosyVoice2 官方 8 预置（选后自动拼「模型:音色」存库，未配 voice 时预检直接取模型级默认 alex）；尺寸命中官方档位模型（wan2.7 系 1K/2K/4K、qwen-image-max/plus 仅固定 5 档）呈现下拉，**切换模型后自动联动重拉**（用户手改过的值不被冲掉）。枚举未核实的模型（如 Pollinations elevenlabs/kokoro 实例）仍为文本框且无默认，预检继续显式要求配置（不猜）；事实均逐条来源于供应商文档/实测核实，未注册模型回落 provider 级（行为同 M38）

- 账户余额现查（只读旁证）：「密钥保管」每张卡片有「查余额」，按这条密钥向厂商账户接口发一次只读请求（设置 → AI 配置 → 密钥保管）。能不能查由依赖包 `@agencys/ai-provider-kit` 的余额能力矩阵判定，宿主不另立第二份厂商名单，只把矩阵折成界面取舍：
  | 展示态 | 判定 | 例 |
  |---|---|---|
  | 可查 | 矩阵 `implemented` | DeepSeek（现金：可用 / 赠送 / 充值三槽分开）；可灵（资源包剩余次数，逐包一槽 + 合计槽） |
  | 需另发凭证 | `supported` 但本机这把 Key 形态不对 | MiniMax（管理类密钥）；阿里百炼 / 火山方舟（云账号 AK/SK 签名）——按钮不放，卡片悬停说明原因 |
  | 无接口 | 厂商没有可用 API 凭证形态的余额口 | OpenAI |
  | 无余额概念 | 本地自托管运行时 | Ollama / LocalAI / ComfyUI |
  | 无从判断 | 该标识未在供应商目录登记 | 自建网关条目（SiliconFlow / OpenRouter 等） |

  纪律：只在点击时出网，零落库、零缓存、不做自动刷新；**不受预算闸拦截**（预算耗尽时用户恰恰需要知道账户还剩多少，而余额接口按厂商口径不产生调用费）；厂商原始响应与明文密钥都不进响应体；多币种账户不折算不合计（判不出主槽就退回逐项展示）；欠费负值原样显示、不夹到 0；同一厂商的多个通道指向同一个账户端点时合并成一次请求（可灵图像与视频共用一个余额口）。读数带「厂商口径」时点——厂商侧余额数据本身可能滞后小时级。端点：`GET /api/v1/vendor-credentials/balance-capabilities`（纯本地读，逐条说明能不能查）与 `POST /api/v1/vendor-credentials/:id/balance`（现查）；回归判据 `apps/server/scripts/probe-balance.ts`（fetch 全程打桩，零真实出网）。

## 记忆与模型

- 记忆 = 本地向量库（`memories` 通用表 + `bge-small-zh-v1.5` ONNX 推理，512 维）；`memory_recall / memory_write` 为模板可用的两个 action（查询 = 项目域 + 全局合并按相似度排序）
- 模型就绪：`pnpm --filter @acs/server model:prepare`（只检查并打印指引；`-- --download` 经 hf-mirror 优先逐文件下载；`-- --from-toonflow` 兜底复制本地 all-MiniLM，384 维）
- 模型目录：`data/models/bge-small-zh-v1.5/`（`tokenizer.json / config.json / onnx/*.onnx`）；`GET /api/v1/memories/status` 报告模型 / 维度 / 条数 / 待补向量数
- 无模型降级：`memory_*` action 报错并附 `model:prepare` 指引；其余流水线不受影响
