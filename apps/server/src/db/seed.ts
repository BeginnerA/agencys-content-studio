import { and, eq, inArray, isNull } from 'drizzle-orm'
import { MINIMAX_H3_MODEL_IDS } from '@agencys/ai-provider-kit'
import { db } from './index'
import { apiConfigs, apiProviders, vendorCredentials, voiceClones, stylePresets } from './schema'
import { deleteSecret, resolveApiKey, writeSecret } from '../services/secrets'

interface ProviderSeed {
  key: string
  name: string
  serviceType: string
  vendor: string // 厂商分组标识
  description: string
  defaultUrl?: string
  presetModels?: string
  /** true = 该行 presetModels 由代码目录维护，存在时也覆盖（用于模型名纠错/官方目录更新）；默认仅在空时回填 */
  overwritePresetModels?: boolean
  /** true = defaultUrl 由代码目录维护，存在时也覆盖（用于端点形态纠错）；默认仅在空时回填 */
  overwriteDefaultUrl?: boolean
}

/** 厂商凭证预置目录（显示名 + 厂商标识） */
interface VendorSeed {
  vendor: string
  name: string
}

/** 优先展示厂商（AI 配置页供应商列表 / 厂商凭证靠前显示），按数组顺序排前 */
export const VENDOR_PRIORITY: string[] = ['volcengine', 'aliyun', 'minimax', 'kling', 'localai', 'comfyui']

/** 厂商展示优先级：名单内按序取 0/1/…，名单外统一取末尾值（配合稳定排序保持原有相对顺序） */
export function vendorPriorityRank(vendor: string | null | undefined): number {
  const i = VENDOR_PRIORITY.indexOf(vendor ?? '')
  return i === -1 ? VENDOR_PRIORITY.length : i
}

export const VENDOR_SEEDS: VendorSeed[] = [
  { vendor: 'aliyun', name: '阿里百炼' },
  { vendor: 'deepseek', name: 'DeepSeek' },
  { vendor: 'openai', name: 'OpenAI' },
  { vendor: 'anthropic', name: 'Anthropic' },
  { vendor: 'google', name: 'Google' },
  { vendor: 'volcengine', name: '火山方舟' },
  { vendor: 'minimax', name: 'MiniMax' },
  { vendor: 'kling', name: '可灵' },
  { vendor: 'ollama', name: 'Ollama（本地）' },
  { vendor: 'localai', name: 'LocalAI（本地）' },
  { vendor: 'comfyui', name: 'ComfyUI（本地）' },
]

/**
 * 已移出内置列表的网关厂商（用户决定 2026-09-29：网关不是供应商，不再作为内置凭证预种；
 * 存量库凭证行保留，UI 展示为「自建」）。仅供旧库迁移的前缀识别（extractVendor），不再参与补种。
 */
const LEGACY_VENDOR_KEYS = ['siliconflow', 'pollinations']

/**
 * 内置厂商标识集（密钥保管条目的 source=seed 判定）：用户在页面删除内置条目 = 软删
 * （isActive=0，seedVendorCredentials 视其为已存在不再补回）；非此集合的条目为用户自建，可物理删。
 */
export const SEED_VENDOR_KEYS = new Set(VENDOR_SEEDS.map((v) => v.vendor))

/**
 * 预置供应商目录（种子）。
 * 命名原则（统一）：一行 = 厂商 × 能力；协议实现（OpenAI 兼容 / 私有协议）
 * 只在 description 里说明，不进入行名。openai_* 行 = OpenAI 协议族统一入口，
 * 官方与任意 OpenAI 兼容网关（SiliconFlow / Pollinations / OpenRouter 等）一律经
 * openai_* 行接入（网关只是实例 baseUrl 取不同值，不是供应商）；因此网关只保留
 * OpenAI 兼容能力（LLM/图像/语音经 openai_* 行），其**私有协议能力（视频/音乐）不做单独适配、
 * 不设目录行**（用户决定 2026-09：非模型供应商的网关遇私有协议直接移除，真厂商视频/音乐一家一行不受影响）。
 * video 各家协议互不相通，天然一家一行。
 * 阿里 aliyun_* 行共享阿里百炼平台凭证（DashScope），不再按模型家族（千问/万相）拆行：
 * 一行 = 一类能力，家族差异下沉到模型选择（图像行适配器按 model 前缀派发两族协议）。
 * vendor 字段将多行归组到同一厂商凭证（用户只配一次 Key）。
 * 描述文案纪律：description 只写「走什么协议 / 能干什么 / 怎么配 / 不配时产品怎么降级」四件事。
 * 不写日期与停服·弃用公告、不点名第三方网关厂商、不写带版本号的型号名与厂商侧档位数字
 *（时长 / 分辨率 / 尺寸区间 / 音色名）——这四类事实分别由适配层请求前报错、能力背书表、
 * 内置默认型号承载，抄进描述等于立了第二个真源，外部一变就得回来改文案。
 * 日期与网关厂商名两类由 scripts/probe-provider-catalog.ts 负向断言钉住；型号名与档位数字
 * 无可靠通用判据（族名如 qwen-audio 会误伤），只靠本条约定。
 */
export const PROVIDER_SEEDS: ProviderSeed[] = [
  { key: 'deepseek_llm', name: 'DeepSeek（LLM）', serviceType: 'llm', vendor: 'deepseek', description: 'OpenAI 兼容（官方端点内置，模型可在线获取）', defaultUrl: 'https://api.deepseek.com/v1', presetModels: JSON.stringify(['deepseek-flash', 'deepseek-v4-pro']), overwritePresetModels: true },
  { key: 'openai_llm', name: 'OpenAI（LLM）', serviceType: 'llm', vendor: 'openai', description: 'OpenAI Chat Completions 协议族入口：官方端点内置，任意兼容网关把实例 Base URL 改成网关地址即可，模型在实例中配置', defaultUrl: 'https://api.openai.com/v1' },
  { key: 'anthropic_llm', name: 'Anthropic（LLM）', serviceType: 'llm', vendor: 'anthropic', description: 'Anthropic 原生 Messages 协议（/messages）：官方端点内置，支持服务端联网检索；模型在实例中配置', defaultUrl: 'https://api.anthropic.com/v1' },
  { key: 'google_llm', name: 'Google（LLM）', serviceType: 'llm', vendor: 'google', description: 'Gemini 文本模型（OpenAI 兼容协议），模型可在线获取', defaultUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', presetModels: JSON.stringify(['gemini-4-neon', 'gemini-4-carbon', 'gemini-3.8-flash', 'gemini-3.7-flash']), overwritePresetModels: true },
  { key: 'aliyun_bailian_llm', name: '阿里百炼（LLM）', serviceType: 'llm', vendor: 'aliyun', description: '阿里百炼文本模型（Qwen 等），支持在线拉取模型。建议改用业务空间专属域 Base URL（第三方托管模型只在专属域提供）', defaultUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', presetModels: JSON.stringify(['qwen4-max', 'qwen3.7-plus', 'qwen3.8-flash', 'qwen3.8-max']), overwritePresetModels: true },
  { key: 'volcengine_llm', name: '火山方舟（LLM）', serviceType: 'llm', vendor: 'volcengine', description: '豆包 Seed 系列文本模型。快速迭代型号 ID 不带版本后缀，快照型号带；均需先在方舟控制台开通', defaultUrl: 'https://ark.cn-beijing.volces.com/api/v3', presetModels: JSON.stringify(['doubao-seed-evolving', 'doubao-seed-2-1-pro-260915', 'doubao-seed-2-1-turbo-260628']), overwritePresetModels: true },
  { key: 'minimax_llm', name: 'MiniMax（LLM）', serviceType: 'llm', vendor: 'minimax', description: 'MiniMax M 系列文本模型（OpenAI 兼容），支持在线列模型', defaultUrl: 'https://api.minimax.cn/v1', presetModels: JSON.stringify(['MiniMax-M4', 'MiniMax-M3.1-Flash']), overwritePresetModels: true },
  { key: 'ollama_llm', name: 'Ollama（LLM）', serviceType: 'llm', vendor: 'ollama', description: '本地 Ollama 服务，支持在线拉取模型。无需 API Key（密钥留空或随便填即可）', defaultUrl: 'http://localhost:11434/v1', presetModels: JSON.stringify(['qwen4', 'qwen3.8', 'llama4', 'qwen2.5', 'llama3.1']), overwritePresetModels: true },
  { key: 'volcengine_image', name: '火山方舟图像', serviceType: 'image', vendor: 'volcengine', description: '豆包 Seedream 系列文生图', defaultUrl: 'https://ark.cn-beijing.volces.com/api/v3', presetModels: JSON.stringify(['doubao-seedream-5-5-261028', 'doubao-seedream-5-0-260128']), overwritePresetModels: true },
  { key: 'minimax_image', name: 'MiniMax 图像', serviceType: 'image', vendor: 'minimax', description: 'MiniMax 文生图 / 图生图。参考图需公网可访问 URL', defaultUrl: 'https://api.minimax.cn', presetModels: JSON.stringify(['MiniMax-H3-Image', 'MiniMax-H3-Image-Highspeed']), overwritePresetModels: true },
  { key: 'kling_image', name: '可灵图像', serviceType: 'image', vendor: 'kling', description: '可灵（快手）文生图 / 图生图。API Key 直接填控制台「新建 API Key」复制的密钥（也兼容旧的 AccessKey:SecretKey）', defaultUrl: 'https://api-beijing.klingai.com', presetModels: JSON.stringify(['kling-v3', 'kling-v2-1']), overwritePresetModels: true, overwriteDefaultUrl: true },
  { key: 'openai_image', name: 'OpenAI 图像', serviceType: 'image', vendor: 'openai', description: 'OpenAI Images 协议族：文生图 + 图生图/编辑（参考图与 mask 局部重绘，不支持扩图）。未填模型时用内置默认型号；兼容网关改实例 Base URL 即可', defaultUrl: 'https://api.openai.com/v1', presetModels: JSON.stringify(['gpt-image-2']), overwritePresetModels: true },
  // 官方已点名让位的 Gemini 图像型号不进候选：gemini-3.1-flash-image 被公告弃用（未设停服日），
  // gemini-2.5-flash-image 官方自称 legacy 且 pricing 页列过停服日（deprecations 页口径相反，故不入退场表）。
  // 两者都只按「目录不再推荐新建」摘名，存量配置行照常可用。
  { key: 'gemini_image', name: 'Google 图像', serviceType: 'image', vendor: 'google', description: 'Gemini 图像（Nano Banana）文生图 / 改图。未填模型时用内置默认型号；Base URL 填根域名，中转站按其原生镜像地址填', defaultUrl: 'https://generativelanguage.googleapis.com', presetModels: JSON.stringify(['gemini-nano-banana-2.1', 'gemini-3-pro-image-preview']), overwriteDefaultUrl: true, overwritePresetModels: true },
  { key: 'aliyun_bailian_image', name: '阿里百炼图像', serviceType: 'image', vendor: 'aliyun', description: '百炼文生图与图像编辑。涂抹重绘 / 扩图仅接受 wanx 的 imageedit 系型号（生成型 wan / qwen-image 会被拒绝）；可灵/Vidu 等第三方托管模型须用业务空间专属域 Base URL', defaultUrl: 'https://dashscope.aliyuncs.com/api/v1', presetModels: JSON.stringify(['qwen-image-3.0-pro', 'wan2.7-image', 'wan2.7-image-pro', 'wan2.2-t2i-flash', 'qwen-image-3.0', 'qwen-image-2.0-pro', 'wanx2.1-imageedit']), overwritePresetModels: true },
  { key: 'volcengine_video', name: '火山方舟视频', serviceType: 'video', vendor: 'volcengine', description: '豆包 Seedance 系列视频生成（模型需在方舟控制台开通）', defaultUrl: 'https://ark.cn-beijing.volces.com/api/v3', presetModels: JSON.stringify(['doubao-seedance-2-5-260628', 'doubao-seedance-2-5-flash-261115', 'doubao-seedance-2-0-mini-260615', 'doubao-seedance-2-0-260128', 'doubao-seedance-2-0-fast-260128']), overwritePresetModels: true },
  // 候选名单从依赖包的官方型号 enum 派生：型号与逐型号档位都在 kit 登记，这里再抄一份就会漂移
  { key: 'minimax_video', name: 'MiniMax 视频', serviceType: 'video', vendor: 'minimax', description: 'MiniMax 视频生成；时长 / 分辨率档位由能力背书表自动带出，无需手填', defaultUrl: 'https://api.minimax.cn', presetModels: JSON.stringify([...MINIMAX_H3_MODEL_IDS]), overwritePresetModels: true, overwriteDefaultUrl: true },
  { key: 'kling_video', name: '可灵视频', serviceType: 'video', vendor: 'kling', description: '可灵（快手）视频生成。API Key 直接填控制台「新建 API Key」复制的密钥（也兼容旧的 AccessKey:SecretKey）；区域端点差异在实例 Base URL 里改，不改本行；表外新型号不再自动套端点，需在「高级 · 其他透传参数」填 endpoint 或 endpointFallback=true', defaultUrl: 'https://api-beijing.klingai.com', presetModels: JSON.stringify(['kling-3.0-turbo', 'kling-3.0', 'kling-3.0-omni', 'kling-2.6', 'kling-2.5-turbo', 'kling-o1']), overwritePresetModels: true, overwriteDefaultUrl: true },
  { key: 'aliyun_bailian_video', name: '阿里百炼视频', serviceType: 'video', vendor: 'aliyun', description: '百炼视频生成（万相 / HappyWan / 可灵 / Vidu 等）。第三方托管模型与 HappyWan 须用业务空间专属域 Base URL；托管家族的时长 / 分辨率 / 比例按填写原值透传（档位未经厂商核实）', defaultUrl: 'https://dashscope.aliyuncs.com/api/v1', presetModels: JSON.stringify(['wan3.0-video-prime', 'wan3.0-video', 'happywan-prime', 'happywan', 'happywan-prime-us']), overwritePresetModels: true },
  { key: 'openai_video', name: 'OpenAI 视频', serviceType: 'video', vendor: 'openai', description: '⚠ Sora 视频生成通道已停用：请求在发出前即报错，不产生计费，建议停用该实例', defaultUrl: 'https://api.openai.com/v1', presetModels: JSON.stringify([]), overwritePresetModels: true },
  { key: 'google_video', name: 'Google 视频', serviceType: 'video', vendor: 'google', description: 'Gemini Omni 视频生成（文生视频 / 图生视频）；未填模型时用内置默认型号。填 veo-* 旧型号会在请求前报错并给出后继型号', defaultUrl: 'https://generativelanguage.googleapis.com', presetModels: JSON.stringify(['gemini-omni-1.2-flash', 'gemini-omni-1.1-flash']), overwritePresetModels: true },
  { key: 'openai_audio', name: 'OpenAI 语音', serviceType: 'audio', vendor: 'openai', description: 'OpenAI /audio/speech 协议族：官方端点内置，兼容网关改实例 Base URL 即可，模型在实例中配置', defaultUrl: 'https://api.openai.com/v1' },
  { key: 'aliyun_bailian_tts', name: '阿里百炼语音', serviceType: 'audio', vendor: 'aliyun', description: '百炼语音合成：qwen-audio 族走专用语音合成接口，qwen3-tts 族走多模态生成接口；两族音色与接口互不通用，选错族在提交前拦截。建议改用业务空间专属域 Base URL', defaultUrl: 'https://dashscope.aliyuncs.com/api/v1', presetModels: JSON.stringify(['qwen-audio-3.1-tts-flash', 'qwen-audio-3.1-tts-plus', 'qwen-audio-3.0-tts-flash']), overwritePresetModels: true },
  { key: 'volcengine_audio', name: '火山方舟语音', serviceType: 'audio', vendor: 'volcengine', description: '豆包语音合成。Key 要用豆包「语音控制台」的专用 Key（不是方舟模型 Key）。默认型号填文本即可出音；要精确音色选 seed-tts（需另开通）', defaultUrl: 'https://openspeech.bytedance.com', presetModels: JSON.stringify(['seed-audio-1.0', 'seed-tts']), overwritePresetModels: true, overwriteDefaultUrl: true },
  { key: 'minimax_audio', name: 'MiniMax 语音', serviceType: 'audio', vendor: 'minimax', description: 'MiniMax 语音合成 T2A。音色在实例扩展参数里选择', defaultUrl: 'https://api.minimax.cn', presetModels: JSON.stringify(['speech-2.8-hd', 'speech-2.8-turbo']), overwritePresetModels: true },
  // gemini-3.1-flash-tts-preview 官方设了停服日且已过期，已入退场表按停服拒绝；候选首位对齐
  // kit 语音适配器的内置默认型号（3.8 TTS 族）。2.5 预览族官方未设停服日，暂留。
  { key: 'google_audio', name: 'Google 语音', serviceType: 'audio', vendor: 'google', description: 'Gemini 原生语音合成（TTS）。音色在实例扩展参数里选择', defaultUrl: 'https://generativelanguage.googleapis.com', presetModels: JSON.stringify(['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts', 'gemini-2.5-flash-preview-tts', 'gemini-2.5-pro-preview-tts']), overwritePresetModels: true },
  // 两条都是退场表里的 scheduled 且无官方后继：下线机制期间已开通账号仍照常调用，摘空候选等于让
  // 存量配置行失去下拉，故保留（目录闸对「整行只剩 scheduled」的情形放行，有在服候选时不再允许）。
  { key: 'aliyun_bailian_music', name: '阿里百炼音乐', serviceType: 'music', vendor: 'aliyun', description: '百炼 Fun-Music 音乐生成（纯音乐 / 歌曲）。⚠️ 邀测模型需先在模型广场申请开通；复用百炼 API Key；未配置时降级库内选曲', defaultUrl: 'https://dashscope.aliyuncs.com/api/v1', presetModels: JSON.stringify(['fun-music-v1', 'fun-music-preview']), overwritePresetModels: true },
  { key: 'volcengine_music', name: '火山音乐', serviceType: 'music', vendor: 'volcengine', description: '火山引擎音乐生成（纯音乐，Action 式）。⚠️ 密钥填火山账号「AK/SK」拼接串（不是方舟 Key），需先开通该产品；预付费账号在「高级 · 其他透传参数」填 prepaid=true；未配置时降级库内选曲', defaultUrl: 'https://open.volcengineapi.com', presetModels: JSON.stringify(['v5.0']), overwritePresetModels: true },
  { key: 'mureka_music', name: 'Mureka 音乐', serviceType: 'music', vendor: 'mureka', description: 'Mureka 纯音乐生成（异步任务轮询）；未配置/失败时降级库内选曲', defaultUrl: 'https://platform.mureka.cn', presetModels: JSON.stringify(['mureka-9.5', 'auto', 'mureka-9', 'mureka-8']), overwritePresetModels: true },
  { key: 'yinchao_music', name: '音潮音乐', serviceType: 'music', vendor: 'yinchao', description: '音潮（涌现）纯音乐生成（异步任务轮询）。需企业资质开通 API；未配置/失败时降级库内选曲', defaultUrl: 'https://open.yinchaoyongxian.com', presetModels: JSON.stringify(['v4.5']), overwritePresetModels: true },
  // ── 本地运行时真厂商轨（与 ollama 同源先例，私有协议逐行逐适配器，不受网关私有协议移除红线约束）──
  //  LLM/TTS/ASR/文生图不新建行：经既有 openai_llm/openai_image/openai_audio 实例承载（baseUrl 指 :8080/v1，Key 留空）。
  { key: 'localai_image', name: 'LocalAI 图像（本地）', serviceType: 'image', vendor: 'localai', description: '本地 LocalAI 图像：文生图 OpenAI 兼容 + 参考图/图生图 ref_images（专属适配器，非 OpenAI /images/edits multipart）。无需 API Key（留空即可）；模型可在线拉取 /v1/models', defaultUrl: 'http://localhost:8080' },
  { key: 'localai_video', name: 'LocalAI 视频（本地）', serviceType: 'video', vendor: 'localai', description: '本地 LocalAI 视频：同步 POST /video 直返（专属适配器，非任务轮询协议）。支持首帧图生视频；本地模型极重、耗时依硬件。无需 API Key', defaultUrl: 'http://localhost:8080' },
  { key: 'localai_music', name: 'LocalAI 音乐（本地）', serviceType: 'music', vendor: 'localai', description: '本地 LocalAI 音乐/音效：/v1/sound-generation（ElevenLabs 兼容形态）二进制直返，同步无轮询（专属适配器）。无需 API Key', defaultUrl: 'http://localhost:8080', presetModels: JSON.stringify(['ace-step-turbo', 'audioldm2']) },
  { key: 'comfyui_image', name: 'ComfyUI 图像（本地）', serviceType: 'image', vendor: 'comfyui', description: '本地 ComfyUI 节点式工作流出图（POST /prompt + history 轮询，专属适配器）。需在实例扩展参数填 API 格式工作流 workflow_json；模型手填（无 /v1/models）。无需 API Key', defaultUrl: 'http://localhost:8188' },
  { key: 'comfyui_video', name: 'ComfyUI 视频（本地）', serviceType: 'video', vendor: 'comfyui', description: '本地 ComfyUI 节点式工作流出视频（POST /prompt + history 轮询，专属适配器）。需实例扩展参数填 workflow_json 与 {{frames}}/{{fps}} 占位；模型手填。无需 API Key', defaultUrl: 'http://localhost:8188' },
]

/**
 * 幂等补种（自本特性起为「缺失补插 + 目录信息回填」，老库增量生效）：
 * - key 不存在 → 插入；
 * - 存在但 defaultUrl/presetModels 为空且种子提供 → 回填（不动用户已填内容）；
 * - 种子标记 overwritePresetModels 的行（模型名纠错场景）→ presetModels 由代码目录直接覆盖；
 * - 种子标记 overwriteDefaultUrl 的行（端点形态纠错场景）→ defaultUrl 由代码目录直接覆盖；
 * - description / name / vendor 与种子不一致 → 更新（目录文案随代码演进；目录行无用户编辑入口）。
 */
export async function seedProviders(): Promise<void> {
  const now = Date.now()
  const rows = await db.select().from(apiProviders)
  const byKey = new Map(rows.map((r) => [r.key, r]))
  for (const p of PROVIDER_SEEDS) {
    const exist = byKey.get(p.key)
    if (!exist) {
      await db.insert(apiProviders).values({
        key: p.key,
        name: p.name,
        serviceType: p.serviceType,
        vendor: p.vendor,
        description: p.description,
        defaultUrl: p.defaultUrl,
        presetModels: p.presetModels,
        createdAt: now,
        updatedAt: now,
      })
      continue
    }
    const patch: Record<string, unknown> = {}
    // overwrite 分支按实际列值判等：值相同不入 patch，避免每次启动/探针 initDb 无条件 UPDATE 刷 updated_at；
    // presetModels 是 JSON 文本列，直接与种子同一序列化字符串比较，不另做 JSON 归一/比较器。
    if (p.defaultUrl && (p.overwriteDefaultUrl ? exist.defaultUrl !== p.defaultUrl : !exist.defaultUrl)) patch['defaultUrl'] = p.defaultUrl
    if (p.presetModels && (p.overwritePresetModels ? exist.presetModels !== p.presetModels : !exist.presetModels)) patch['presetModels'] = p.presetModels
    if (exist.description !== p.description) patch['description'] = p.description
    if (exist.name !== p.name) patch['name'] = p.name
    if (p.vendor && exist.vendor !== p.vendor) patch['vendor'] = p.vendor
    if (Object.keys(patch).length > 0) {
      await db.update(apiProviders).set({ ...patch, updatedAt: now }).where(eq(apiProviders.key, p.key))
    }
  }
}

/**
 * 幂等补种厂商凭证目录（仅插入缺失的 vendor 行，不覆盖用户已填内容）。
 * 用户配置 Key 后，apiKeyRef 从 'local' 变为 'local:vendor:{vendor}'。
 * 用户在页面删除过的内置条目（软删 isActive=0）仍在表中 → 视为已存在，不会重启复活。
 */
export async function seedVendorCredentials(): Promise<void> {
  const now = Date.now()
  const rows = await db.select().from(vendorCredentials)
  const existing = new Set(rows.map((r) => r.vendor))
  for (const v of VENDOR_SEEDS) {
    if (existing.has(v.vendor)) continue
    await db.insert(vendorCredentials).values({
      vendor: v.vendor,
      name: v.name,
      apiKeyRef: 'local',
      isActive: 1,
      createdAt: now,
      updatedAt: now,
    })
  }
}

/**
 * 幂等迁移：将存量 api_configs 的密钥自动归集到 vendor_credentials。
 * 逻辑：
 * 1. 找到所有 credentialId 为 null 的实例
 * 2. 按 providerKey 前缀提取 vendor（aliyun_* → aliyun）
 * 3. 对每个 vendor，取第一个有实际 Key 的实例的 apiKeyRef → 复制到 local:vendor:{vendor}
 * 4. 将同 vendor 下所有实例的 credentialId 指向对应凭证
 * 原 apiKeyRef 保留不删（兼容 fallback）。
 */
export async function migrateCredentialsFromConfigs(): Promise<void> {
  const orphanConfigs = await db.select().from(apiConfigs).where(isNull(apiConfigs.credentialId))
  if (orphanConfigs.length === 0) return

  const credRows = await db.select().from(vendorCredentials)
  // 已软删（用户在页面删除）的条目不参与归集，避免把孤立实例重新绑到隐藏凭证上
  const credByVendor = new Map(credRows.filter((r) => r.isActive === 1).map((r) => [r.vendor, r]))
  const now = Date.now()

  // 按 vendor 分组
  const byVendor = new Map<string, typeof orphanConfigs>()
  for (const cfg of orphanConfigs) {
    const vendor = extractVendor(cfg.providerKey)
    if (!vendor) continue
    const list = byVendor.get(vendor) ?? []
    list.push(cfg)
    byVendor.set(vendor, list)
  }

  for (const [vendor, cfgs] of byVendor) {
    const cred = credByVendor.get(vendor)
    if (!cred) continue

    // 如果凭证还没有 Key，从存量实例中找一个有 Key 的复制过来
    if (cred.apiKeyRef === 'local' || !resolveApiKey(cred.apiKeyRef)) {
      for (const cfg of cfgs) {
        const existingKey = resolveApiKey(cfg.apiKeyRef)
        if (existingKey) {
          const newRef = `local:vendor:${vendor}`
          writeSecret(newRef, existingKey)
          await db.update(vendorCredentials).set({ apiKeyRef: newRef, updatedAt: now }).where(eq(vendorCredentials.id, cred.id))
          break
        }
      }
    }

    // 将同 vendor 下所有孤立实例关联到凭证
    for (const cfg of cfgs) {
      // 例外：实例自带与厂商凭证不同的专用 Key（如火山语音 openspeech Key ≠ ark Key）→ 尊重其独立 Key，
      // 不并入共享厂商凭证（否则 credential 优先会静默覆盖实例 Key，导致 openspeech 收到 ark Key 报 401）。
      const credKey = resolveApiKey(cred.apiKeyRef)
      const ownKey = cfg.apiKeyRef && cfg.apiKeyRef !== cred.apiKeyRef ? resolveApiKey(cfg.apiKeyRef) : ''
      if (ownKey && credKey && ownKey !== credKey) continue
      await db.update(apiConfigs).set({ credentialId: cred.id, updatedAt: now }).where(eq(apiConfigs.id, cfg.id))
    }
  }
}

/** 旧阿里目录 key → 百炼统一 key（千问/万相家族行收敛；图像两行并一行） */
const ALIYUN_BAILIAN_KEY_MAP: Record<string, string> = {
  aliyun_qwen_llm: 'aliyun_bailian_llm',
  aliyun_wan_image: 'aliyun_bailian_image',
  aliyun_qwen_image: 'aliyun_bailian_image',
  aliyun_wan_video: 'aliyun_bailian_video',
  aliyun_qwen_tts: 'aliyun_bailian_tts',
}

/**
 * 幂等迁移：阿里千问/万相家族目录行收敛为阿里百炼统一行（需在 seedProviders 之前执行）。
 * 1) api_configs.provider_key 按映射改写；实例级密钥 ref（local:cfg:{service}:{providerKey}）
 *    随改名，secrets.json 键同步搬迁并删旧键；
 * 2) voice_clones.provider_key 同步改写；
 * 3) 删除 api_providers 旧行（新行由 seedProviders 补种）；
 * 4) 厂商凭证默认显示名「阿里千问」→「阿里百炼」（用户自改过的名字不动）。
 */
export async function migrateAliyunBailianRows(): Promise<void> {
  const now = Date.now()
  const configs = await db.select().from(apiConfigs)
  for (const cfg of configs) {
    const target = ALIYUN_BAILIAN_KEY_MAP[cfg.providerKey]
    if (!target) continue
    const patch: Record<string, unknown> = { providerKey: target, updatedAt: now }
    const oldRef = `local:cfg:${cfg.serviceType}:${cfg.providerKey}`
    if (cfg.apiKeyRef === oldRef) {
      const secret = resolveApiKey(oldRef)
      const newRef = `local:cfg:${cfg.serviceType}:${target}`
      if (secret) {
        writeSecret(newRef, secret)
        deleteSecret(oldRef)
        patch['apiKeyRef'] = newRef
      }
    }
    await db.update(apiConfigs).set(patch).where(eq(apiConfigs.id, cfg.id))
  }
  await db
    .update(voiceClones)
    .set({ providerKey: 'aliyun_bailian_tts', updatedAt: now })
    .where(eq(voiceClones.providerKey, 'aliyun_qwen_tts'))
  await db.delete(apiProviders).where(inArray(apiProviders.key, Object.keys(ALIYUN_BAILIAN_KEY_MAP)))
  await db
    .update(vendorCredentials)
    .set({ name: '阿里百炼', updatedAt: now })
    .where(and(eq(vendorCredentials.vendor, 'aliyun'), eq(vendorCredentials.name, '阿里千问')))
}

/**
 * 网关旧目录 key → OpenAI 协议统一 key（网关不是供应商：OpenAI 兼容能力一律经 openai_* 行接入；
 * 其视频/音乐私有协议行已整体移除，见 removeGatewayPrivateProtocolRows）。
 */
const GATEWAY_OPENAI_KEY_MAP: Record<string, string> = {
  siliconflow_llm: 'openai_llm',
  pollinations_llm: 'openai_llm',
  siliconflow_image: 'openai_image',
  pollinations_image: 'openai_image',
  siliconflow_audio: 'openai_audio',
  pollinations_audio: 'openai_audio',
}

/** 旧网关 key 的目录默认地址（迁移时实例 baseUrl 为空必须补上：openai_* 行默认地址是官方端点，不能承接） */
function gatewayOldDefaultUrl(providerKey: string): string {
  return providerKey.startsWith('siliconflow') ? 'https://api.siliconflow.cn/v1' : 'https://gen.pollinations.ai/v1'
}

/**
 * 幂等迁移：网关 OpenAI 兼容目录行收编进 openai_* 协议行（需在 seedProviders 之前执行）。
 * 1) api_configs.provider_key 按映射改写；实例级密钥 ref 随改名，secrets.json 键同步搬迁并删旧键；
 * 2) baseUrl 为空的实例补写网关地址（原目录行 defaultUrl 语义随迁）；
 * 3) 未接凭证的实例显式挂回原网关厂商凭证（防后续归集误入 openai 官方凭证；
 *    siliconflow/pollinations 凭证仍被收编后实例共享同一把网关 Key，语义正确）；
 * 4) voice_clones.provider_key 同步改写；旧目录行删除（openai_* 行由种子体系维护）。
 */
export async function migrateGatewayRowsToOpenAI(): Promise<void> {
  const now = Date.now()
  const configs = await db.select().from(apiConfigs)
  const credRows = await db.select().from(vendorCredentials)
  const credByVendor = new Map(credRows.map((r) => [r.vendor, r]))
  for (const cfg of configs) {
    const target = GATEWAY_OPENAI_KEY_MAP[cfg.providerKey]
    if (!target) continue
    const patch: Record<string, unknown> = { providerKey: target, updatedAt: now }
    if (!cfg.baseUrl?.trim()) patch['baseUrl'] = gatewayOldDefaultUrl(cfg.providerKey)
    const oldRef = `local:cfg:${cfg.serviceType}:${cfg.providerKey}`
    if (cfg.apiKeyRef === oldRef) {
      const secret = resolveApiKey(oldRef)
      const newRef = `local:cfg:${cfg.serviceType}:${target}`
      if (secret) {
        writeSecret(newRef, secret)
        deleteSecret(oldRef)
        patch['apiKeyRef'] = newRef
      }
    }
    if (cfg.credentialId == null) {
      const gwVendor = extractVendor(cfg.providerKey)
      const gwCred = gwVendor ? credByVendor.get(gwVendor) : undefined
      if (gwCred) patch['credentialId'] = gwCred.id
    }
    await db.update(apiConfigs).set(patch).where(eq(apiConfigs.id, cfg.id))
  }
  await db
    .update(voiceClones)
    .set({ providerKey: 'openai_audio', updatedAt: now })
    .where(inArray(voiceClones.providerKey, ['siliconflow_audio', 'pollinations_audio']))
  await db.delete(apiProviders).where(inArray(apiProviders.key, Object.keys(GATEWAY_OPENAI_KEY_MAP)))
}

/** 网关私有协议目录 key（不支持 OpenAI 协议，按用户决定不再单独适配，整体移除） */
const GATEWAY_PRIVATE_PROTOCOL_KEYS = ['siliconflow_video', 'pollinations_video', 'pollinations_music']

/**
 * 幂等迁移：移除网关私有协议能力（siliconflow_video / pollinations_video / pollinations_music）。
 * 用户决定 2026-09：非模型供应商的 AI 模型统一网关若不支持 OpenAI 协议则直接移除、不再单独适配。
 * 删存量实例（含实例级 local:cfg 密钥）与目录行；secrets 仅删实例自有 ref，不动网关凭证 Key
 * （收编后的 openai_* 实例仍挂同一凭证）。须在 seedProviders 前执行，防目录行被补种回插。
 */
export async function removeGatewayPrivateProtocolRows(): Promise<void> {
  const configs = await db.select().from(apiConfigs)
  for (const cfg of configs) {
    if (!GATEWAY_PRIVATE_PROTOCOL_KEYS.includes(cfg.providerKey)) continue
    if (cfg.apiKeyRef?.startsWith('local:cfg:')) deleteSecret(cfg.apiKeyRef)
    await db.delete(apiConfigs).where(eq(apiConfigs.id, cfg.id))
  }
  await db.delete(apiProviders).where(inArray(apiProviders.key, GATEWAY_PRIVATE_PROTOCOL_KEYS))
}

/** 已退役厂商标识（网关收编后不再作为凭证厂商存在；代码侧 VENDOR_SEEDS 已无对应行） */
const RETIRED_VENDORS: string[] = ['openrouter']

/** 已退役目录行 key（接入后回退的遗留：seedProviders 只插不删，旧库需启动期回收）。minimax_music：
 * MiniMax 付费音乐接口 2026-08-20 起不再面向新用户，新用户无从开通，目录行不再预种（用户决定 2026-09-29）；
 * kit 侧适配器保留，存量已配 Key 的老账号实例（有引用则回收守卫不删行）执行链不受影响 */
const RETIRED_PROVIDER_KEYS: string[] = ['openrouter_music', 'minimax_music']

/**
 * 幂等清理：删除退役网关的残留厂商凭证与残留目录行（种子只插不删，旧库残留需启动期回收）。
 * 仅当凭证无任何实例引用、目录行无同 key 实例时才删（在用 = 不破坏执行链）；secrets.json 的
 * local:vendor:{vendor} 键同步搬迁删除。密钥保管开放用户自增删后，本清理只收「从未配过 Key 的
 * 空残留行」；用户主动重新添加并配了 Key 的退役厂商行视为用户资产，不再自动删。
 */
export async function cleanupRetiredVendorCredentials(): Promise<void> {
  const credRows = await db.select().from(vendorCredentials)
  const retired = credRows.filter((r) => RETIRED_VENDORS.includes(r.vendor))
  for (const cred of retired) {
    if (resolveApiKey(cred.apiKeyRef)) continue
    const refs = await db
      .select({ id: apiConfigs.id })
      .from(apiConfigs)
      .where(eq(apiConfigs.credentialId, cred.id))
      .limit(1)
    if (refs.length > 0) continue
    await db.delete(vendorCredentials).where(eq(vendorCredentials.id, cred.id))
    if (cred.apiKeyRef === `local:vendor:${cred.vendor}`) deleteSecret(cred.apiKeyRef)
  }
  if (RETIRED_PROVIDER_KEYS.length > 0) {
    const cfgKeys = await db.select({ k: apiConfigs.providerKey }).from(apiConfigs)
    const referenced = new Set(cfgKeys.map((r) => r.k))
    const dead = RETIRED_PROVIDER_KEYS.filter((k) => !referenced.has(k))
    if (dead.length > 0) await db.delete(apiProviders).where(inArray(apiProviders.key, dead))
  }
}

/** 从 providerKey 提取 vendor 前缀（aliyun_bailian_llm → aliyun；含已移出内置的网关厂商，保旧库迁移） */
function extractVendor(providerKey: string): string | null {
  // 匹配已知 vendor 前缀（内置 + 存量网关）
  for (const v of [...VENDOR_SEEDS.map((s) => s.vendor), ...LEGACY_VENDOR_KEYS]) {
    if (providerKey.startsWith(v + '_') || providerKey === v) return v
  }
  // gemini_image 归属 google
  if (providerKey.startsWith('gemini_')) return 'google'
  return null
}

/**
 * 内置常用风格预设目录（风格库）。
 * snippet 直接写**纯英文风格词块**（逗号分隔 tag）——这才是图像/视频生成模型的强触发词；
 * 不套「（画风：…）」展示壳（那是视觉提取产物的格式，对内置预设属冗余噪音），也不夹中文
 *（中文语义已由 name 与 description 承载）。description = 面向用户的中文适用场景说明。
 */
interface StylePresetSeed {
  name: string
  snippet: string
  description: string
}

export const STYLE_PRESET_SEEDS: StylePresetSeed[] = [
  { name: '写实摄影', snippet: 'cinematic photorealistic, 8k, ultra detailed, natural lighting, shallow depth of field, film grain, realistic skin texture', description: '电影感写实风格，适合真人质感口播、产品展示、纪实短视频' },
  { name: '日系动漫', snippet: 'japanese anime style, cel shading, clean lineart, vibrant colors, detailed background, studio quality', description: '赛璐璐二次元画风，适合剧情动画、二次元 IP、轻小说改编' },
  { name: '3D 卡通', snippet: 'pixar-style 3d animation, soft studio lighting, subsurface scattering, rounded characters, high detail octane render', description: '皮克斯风 3D 渲染，适合萌系 IP、儿童向、品牌吉祥物' },
  { name: '国风墨韵', snippet: 'traditional chinese ink painting, guofeng style, delicate brush strokes, misty mountains, elegant negative space, watercolor and ink', description: '水墨国风，适合古风剧情、诗词文化、传统题材' },
  { name: '吉卜力治愈', snippet: 'studio ghibli style, hand-drawn animation, warm pastel colors, soft lighting, peaceful whimsical mood, detailed lush nature', description: '吉卜力手绘风，适合治愈系故事、生活记录、自然题材' },
  { name: '赛博霓虹', snippet: 'cyberpunk style, neon lights, futuristic cityscape, high contrast, rain reflections, cinematic blue and magenta color grading', description: '赛博朋克霓虹，适合科技、潮流、未来感短片' },
  { name: '黏土定格', snippet: 'claymation stop-motion style, plasticine characters, soft studio lighting, handmade textures, tilt-shift, adorable', description: '黏土定格动画，适合趣味科普、萌宝 IP、手作质感' },
  { name: '水彩绘本', snippet: "children's picture book watercolor illustration, soft washes, gentle pastel palette, hand-painted texture, warm cozy", description: '水彩绘本插画，适合童话、亲子' },
]

/**
 * 幂等补种内置风格预设（仅按 name 补缺失行，不覆盖用户已改名/编辑的既有项）。
 * sortOrder 依目录顺序递增，保证内置项在列表靠前且稳定。
 */
export async function seedStylePresets(): Promise<void> {
  const now = Date.now()
  const rows = await db.select({ name: stylePresets.name }).from(stylePresets)
  const existing = new Set(rows.map((r) => r.name))
  let order = 1
  for (const p of STYLE_PRESET_SEEDS) {
    if (existing.has(p.name)) {
      order += 1
      continue
    }
    await db.insert(stylePresets).values({
      name: p.name,
      snippet: p.snippet,
      description: p.description,
      sortOrder: order,
      isActive: 1,
      createdAt: now,
      updatedAt: now,
    })
    order += 1
  }
}
