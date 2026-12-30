/**
 * 自主 Agent 循环的工具声明（JSON Schema），不含执行逻辑；
 * 执行体在 agent-tools.ts，一律调用既有动作与服务真源。
 *
 * 创作方案的载荷形状不在这里手写：它由宿主方案校验器派生（agent-plan-shape.ts），
 * 声明与判定同源，改校验器即改声明，漂移会被对账探针打红。
 */
import { PLAN_SHAPE_BRIEF, PLAN_SHAPE_SCHEMA, SHOT_ASSET_SHAPE_TEXT } from './agent-plan-shape'

export interface ToolSchema {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

/** 文本工具允许的输出格式封闭集合；字幕格式由工具层规范化为 SRT 落盘 */
export const TEXT_OUTPUT_FORMATS = [
  'markdown',
  'text',
  'lines-json',
  'storyboard-json',
  'overlay-json',
  'characters-json',
  'set-json',
  'event-json',
  'graph-json',
  'plan-json',
  'monetization-json',
  'subtitle-json',
  'srt',
] as const

const actionKeyField = {
  type: 'string',
  description: '幂等键：同一键重复调用只复放首次成功产物，不二次执行或计费；缺省使用本次工具调用编号',
}

const stringArrayProps = (description: string) => ({
  type: 'array',
  items: { type: 'number' },
  description,
})

export const AGENT_TOOL_SCHEMAS: ToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'list_project_assets',
      description: '列出当前项目的资产台账（含运行产物、用户素材与历史音频，标注 BGM 绑定行身份）。',
      parameters: {
        type: 'object',
        properties: { include_deleted: { type: 'boolean', description: '是否包含已删除（回收站）资产' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'cost_snapshot',
      description: '查询当前项目的成本快照、本 run 用量、预算护栏与剩余未计价项。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_capabilities',
      description: '列出已启用的模型实例、型号在册/退场状态与能力声明（视频能力矩阵、图像参考图能力、配音声线）。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_search',
      description:
        '联网检索公开信息（供应商原生 web search）：查赛程、对阵、球队近况、新闻等当前外部事实，返回带来源链接的摘要与引用列表。只返回有检索来源的结果，查不到来源会明确失败；不要用记忆代替它。会消耗少量模型额度（按 token 计）。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '检索问题或关键词；尽量写清日期与对象（例如「2026-12-30 足球 今日赛程 对阵」），相对日期先按系统消息的当前日期换算' },
          idempotency_key: actionKeyField,
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_text_asset',
      description: '读取本项目某个文本资产的全文。',
      parameters: {
        type: 'object',
        properties: { asset_id: { type: 'number', description: '文本资产编号' } },
        required: ['asset_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'preflight',
      description: `对一份创作方案执行预检，返回是否就绪、拒绝原因与估算。\n${PLAN_SHAPE_BRIEF}`,
      parameters: {
        type: 'object',
        properties: { plan: { ...PLAN_SHAPE_SCHEMA, description: '待预检的创作方案对象（形状与跨字段约束见工具说明）' } },
        required: ['plan'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'generate_text',
      description: '调用文本模型生成文本资产（可携带参考文本资产内容）。',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: '本次生成指令' },
          reference_asset_ids: stringArrayProps('要注入提示词的参考文本资产编号（仅文本资产；图片已随本轮消息附带，不要填图片编号）'),
          output_format: {
            type: 'string',
            enum: [...TEXT_OUTPUT_FORMATS],
            description: '输出格式，缺省 markdown。subtitle-json 为字幕结构化段（{lines:[{text,start_ms,end_ms}]} 或顶层数组），由工具层规范化为 SRT 落盘；srt 为规范 SRT 文本',
          },
          output_purpose: { type: 'string', description: '产物用途标签，缺省 text' },
          idempotency_key: actionKeyField,
        },
        required: ['prompt'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'generate_image',
      description: '调用图像模型按分镜列表生成镜头图片，返回产物资产编号。',
      parameters: {
        type: 'object',
        properties: {
          shots: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                image_prompt: { type: 'string' },
                duration: { type: 'number' },
                motion_prompt: { type: 'string' },
                lines: { type: 'array', items: { type: 'string' } },
              },
              required: ['id', 'image_prompt'],
            },
          },
          image_size: { type: 'string', description: '像素尺寸，如 832x1248' },
          output_purpose: { type: 'string', description: '产物用途标签，缺省 shot_image' },
          provider: { type: 'string', description: '指定图像供应商键；缺省沿用 AI 配置的默认实例（list_capabilities 中标 is_default=true 的实例），首次调用不要指定非默认实例' },
          model: { type: 'string', description: '指定图像型号；缺省沿用默认实例，仅默认实例失败后才按返回的可选键换道' },
          idempotency_key: actionKeyField,
        },
        required: ['shots'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'generate_audio',
      description: '调用配音模型把台词列表合成为语音资产，返回产物资产编号。',
      parameters: {
        type: 'object',
        properties: {
          lines: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                text: { type: 'string' },
                speaker: { type: 'string' },
                voice_hint: { type: 'string', description: '该句声线意图：可写「男声」「女声」等性别描述（会在全部在册配音实例里按目录性别选型并实际切换实例），或写供应商声线令牌' },
                emotion_hint: { type: 'string' },
              },
              required: ['text'],
            },
          },
          voice: { type: 'string', description: '整体声线意图（如「男声」「女声」，会在全部在册配音实例里按目录性别选型并实际切换实例）或供应商声线令牌，缺省沿用项目/实例配置' },
          idempotency_key: actionKeyField,
        },
        required: ['lines'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'generate_video',
      description: '调用视频模型按分镜列表生成镜头视频；未在册或已退场型号会被响亮拒绝并列可选键。',
      parameters: {
        type: 'object',
        properties: {
          shots: { type: 'array', items: { type: 'object' } },
          voices: stringArrayProps('可选：作为音轨参考的语音资产编号'),
          prompt_field: { type: 'string', description: '分镜对象中的提示词字段名，缺省 image_prompt' },
          duration: { type: 'number', description: '单镜时长（秒）' },
          aspect_ratio: { type: 'string', description: '画幅，如 9:16' },
          resolution: { type: 'string', description: '分辨率档位' },
          provider: { type: 'string', description: '指定视频供应商键；缺省沿用 AI 配置的默认实例（list_capabilities 中标 is_default=true 的实例），首次调用不要指定非默认实例' },
          model: { type: 'string', description: '指定视频型号；缺省沿用默认实例，仅默认实例失败后才按返回的可选键换道' },
          idempotency_key: actionKeyField,
        },
        required: ['shots'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'compose',
      description: '调用本地合成把镜头图片/视频、配音、字幕与已绑定 BGM 合成为成片，返回产物资产编号。',
      parameters: {
        type: 'object',
        properties: {
          images: stringArrayProps('镜头图片资产编号'),
          motion_clips: stringArrayProps('镜头视频资产编号'),
          shots: { type: 'array', items: { type: 'number' }, description: `分镜 JSON 文本资产编号。${SHOT_ASSET_SHAPE_TEXT}` },
          plan: { ...PLAN_SHAPE_SCHEMA, description: '可选：显式携带创作方案；省略即沿用本次预检通过的那份方案。被拒后重提交请整份重新生成，别只改一处（形状与跨字段约束见 preflight 说明）' },
          voices: stringArrayProps('配音资产编号'),
          subtitle: stringArrayProps('字幕资产编号'),
          resolution: { type: 'string' },
          fps: { type: 'number' },
          duration_per_shot: { type: 'number' },
          bgm_mode: { type: 'string' },
          transition: { type: 'string' },
          idempotency_key: actionKeyField,
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'bind_bgm',
      description: '把本项目的一条音频资产绑定为当前 run 的 BGM（写入回指凭据 params.source_asset_id）。',
      parameters: {
        type: 'object',
        properties: {
          source_asset_id: { type: 'number', description: '源音频资产编号' },
          idempotency_key: actionKeyField,
        },
        required: ['source_asset_id'],
      },
    },
  },
]

export const AGENT_TOOL_NAMES: string[] = AGENT_TOOL_SCHEMAS.map((t) => t.function.name)

/**
 * 工具对应的用户可读步骤标题（与工具声明同处单一真源；步骤行/审阅/运行详情只展示它，不外泄工具名或 actionKey）。
 * 动作类措辞沿用界面动作文案（AI 写文本 / AI 出图 / AI 生成视频 / 配音合成 / 合成成片），查询类用用户可读动作名。
 */
export const AGENT_TOOL_TITLES: Record<string, string> = {
  list_project_assets: '查看项目资产',
  cost_snapshot: '查看成本快照',
  list_capabilities: '查看可用能力',
  web_search: '联网搜索',
  read_text_asset: '读取文本资产',
  preflight: '方案预检',
  generate_text: 'AI 写文本',
  generate_image: 'AI 出图',
  generate_audio: '配音合成',
  generate_video: 'AI 生成视频',
  compose: '合成成片',
  bind_bgm: '绑定背景音乐',
}

export function agentToolTitle(name: string): string {
  return AGENT_TOOL_TITLES[name] ?? `未命名阶段（键：${name}）`
}

/** 展示层步骤标题统一兜底：已知内部键按 AGENT_TOOL_TITLES 翻译；缺映射显式标注，不编造人话名。 */
export function stepDisplayTitle(title: string | null | undefined, stepKey: string): string {
  const baseOf = (key: string): string => (key.includes(':') ? key.slice(0, key.indexOf(':')) : key)
  const stored = typeof title === 'string' ? title.trim() : ''
  if (stored) return AGENT_TOOL_TITLES[stored] ?? AGENT_TOOL_TITLES[baseOf(stored)] ?? stored
  return AGENT_TOOL_TITLES[stepKey] ?? AGENT_TOOL_TITLES[baseOf(stepKey)] ?? `未命名阶段（键：${stepKey}）`
}

