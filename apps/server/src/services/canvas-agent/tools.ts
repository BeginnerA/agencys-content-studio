/**
 * 画布创作 Agent 的工具声明与展示文案：只做声明、标题与动作摘要，执行体在 actions.ts。
 * 工具面全部落在画布域（节点 / 连线 / 布局 / 执行 / 资产台账），不涉及轻松创作模板与版本交付；
 * gen 节点的规格字段与 NodeSpec 同名（camelCase），读到的快照键可直接回填进 add_gen_node / update_node。
 */
import type { ToolSchema } from '../creation-chat/agent-tool-schemas'
import { EDGE_PORTS, GEN_KINDS } from '../creation/spec'
import { ARRANGE_MODES } from '../creation/ops'
import { CANVAS_AGENT_WAIT_DEFAULT_SECONDS, CANVAS_AGENT_WAIT_MAX_SECONDS } from './contract'

/** 可由工具写入的 gen 规格字段（不含 genKind：新建时必填，改建时不允许换类型） */
export const GEN_SPEC_FIELDS = [
  'prompt',
  'provider',
  'model',
  'size',
  'duration',
  'aspectRatio',
  'resolution',
  'fps',
  'transition',
  'transitionDuration',
  'bgmAssetId',
  'bgmVolume',
  'bgmFade',
  'align',
  'subtitle',
  'subtitleAssetId',
  'burnSubtitles',
  'fit',
  'voice',
  'speed',
  'emotion',
  'temperature',
  'maxTokens',
  'useStylePreset',
] as const

export type GenSpecField = (typeof GEN_SPEC_FIELDS)[number]

const genSpecProperties: Record<string, unknown> = {
  prompt: { type: 'string', description: '提示词 / 指令文本（image、video、audio、llm 节点使用；也可由 text 节点经 prompt 端口供入）' },
  provider: { type: 'string', description: '生成实例的 providerKey；缺省用 AI 配置里的默认实例，不要主动指定' },
  model: { type: 'string', description: '模型名；缺省用默认实例的模型' },
  size: { type: 'string', description: '图像尺寸（仅 image，如 1024x1024）' },
  duration: { type: 'number', description: '时长秒数（video / audio）' },
  aspectRatio: { type: 'string', description: '画幅比例（如 16:9、9:16、1:1）' },
  resolution: { type: 'string', description: '分辨率档位（video，如 480P）' },
  fps: { type: 'number', description: '输出帧率（仅 compose）' },
  transition: { type: 'string', description: '转场 token（仅 compose）' },
  transitionDuration: { type: 'number', description: '转场时长秒（仅 compose，0.1-2）' },
  bgmAssetId: { type: 'number', description: '背景音乐资产编号（仅 compose，须属本项目 audio 资产）' },
  bgmVolume: { type: 'number', description: '背景音乐音量 0-1（仅 compose）' },
  bgmFade: { type: 'boolean', description: '背景音乐首尾淡入淡出（仅 compose）' },
  align: { type: 'boolean', description: '音字对齐（仅 compose：video[i] 与 audio[i] 按边序配对）' },
  subtitle: { type: 'string', enum: ['none', 'auto', 'asset'], description: '字幕模式（仅 compose）：none 不出字幕 / auto 按音轨文本自动生成 / asset 使用已有 SRT 资产' },
  subtitleAssetId: { type: 'number', description: '已有 SRT 字幕资产编号（subtitle=asset 时使用）' },
  burnSubtitles: { type: 'boolean', description: '是否把字幕烧录进画面（仅 compose）' },
  fit: { type: 'string', enum: ['pad', 'crop'], description: '画面适配方式（仅 compose）：pad 补边 / crop 裁切' },
  voice: { type: 'string', description: '声线令牌（仅 audio，全 ASCII 供应商枚举）' },
  speed: { type: 'number', description: '语速 0.25-4（仅 audio）' },
  emotion: { type: 'string', description: '情绪提示（仅 audio）' },
  temperature: { type: 'number', description: 'LLM 温度 0-2（仅 llm）' },
  maxTokens: { type: 'number', description: 'LLM 输出 token 预算（仅 llm）' },
  useStylePreset: { type: 'boolean', description: '是否套用项目钉住的风格预设（仅 image，默认是）' },
}

const positionProperties = {
  x: { type: 'number', description: '画布坐标 x；省略时自动按网格落位（之后可用 arrange_nodes 整理）' },
  y: { type: 'number', description: '画布坐标 y；省略时自动按网格落位' },
}

export const CANVAS_AGENT_TOOL_SCHEMAS: ToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'get_canvas_state',
      description: '读取当前画布现状：项目信息与钉住设置、全部节点（类型、规格、就绪问题、最新任务状态与产物）、连线与分组。动手修改前先看这里。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_assets',
      description: '列出当前项目已有资产（用户上传素材、历史生成产物、文本资产），供 add_asset_node 引用或作为参考素材编号使用。',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['image', 'video', 'audio', 'text'], description: '按资产类型过滤；省略返回全部类型' },
          limit: { type: 'number', description: '最多返回条数（1-100，缺省 30）' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_text_node',
      description: '新建文本节点：承载提示词、脚本、台词或资料文本。把它的 prompt 端口连到 gen 节点的 prompt / text 端口即可作为输入。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '节点文本内容' },
          title: { type: 'string', description: '节点标题（可选）' },
          seq: { type: 'number', description: '故事板序号（正整数，可选）' },
          ...positionProperties,
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_gen_node',
      description: '新建生成节点：image 生图 / video 生视频（可连首帧、参考图）/ audio 配音 / llm 文本处理 / compose 合成成片（连 video、audio 等输入）。节点创建后还不是就绪态，需按回执 problems 补齐 prompt 与连线；执行用 run_nodes。',
      parameters: {
        type: 'object',
        properties: {
          genKind: { type: 'string', enum: [...GEN_KINDS], description: '生成类型：image / video / audio / llm / compose' },
          title: { type: 'string', description: '节点标题（可选）' },
          seq: { type: 'number', description: '故事板序号（正整数，可选）' },
          ...genSpecProperties,
          ...positionProperties,
        },
        required: ['genKind'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_asset_node',
      description: '把当前项目里已有的资产放到画布上作为素材节点（可被连线引用）。资产编号先用 list_assets 查询。',
      parameters: {
        type: 'object',
        properties: {
          assetId: { type: 'number', description: '项目资产编号' },
          title: { type: 'string', description: '节点标题（可选）' },
          ...positionProperties,
        },
        required: ['assetId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_node',
      description: '修改节点：标题、位置、故事板序号；文本节点改 text；生成节点按字段改 prompt 与生成参数（只改传入的字段，其余保留）。生成类型 genKind 不可修改，换类型请删掉重建。',
      parameters: {
        type: 'object',
        properties: {
          node_id: { type: 'number', description: '节点编号' },
          title: { type: 'string', description: '新标题（传空字符串清除）' },
          x: { type: 'number', description: '新坐标 x' },
          y: { type: 'number', description: '新坐标 y' },
          seq: { type: 'number', description: '故事板序号（正整数）' },
          text: { type: 'string', description: '文本节点的新文本（仅 text 节点）' },
          ...genSpecProperties,
        },
        required: ['node_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'connect_nodes',
      description: '在两个节点间新建连线。端口语义：reference 参考图（连到 image/video 生成节点）、first_frame / last_frame 首尾帧（连到 video）、prompt 文本提示词（text 节点连到 image/video/audio/llm 的 prompt 口）、source 源素材（image 编辑节点）、video / audio 合成输入（连到 compose）、text 文本素材（text 节点连到 llm 的 text 口）。连线必须无环且符合端口类型与容量上限。',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'number', description: '源节点编号' },
          to: { type: 'number', description: '目标节点编号' },
          port: { type: 'string', enum: [...EDGE_PORTS], description: '目标端口' },
        },
        required: ['from', 'to', 'port'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_nodes',
      description: '删除节点（连同它们的全部连线）。',
      parameters: {
        type: 'object',
        properties: {
          node_ids: { type: 'array', items: { type: 'number' }, description: '要删除的节点编号列表' },
        },
        required: ['node_ids'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'arrange_nodes',
      description: '自动整理节点布局并落库。layered 按依赖分层（推荐）；grid 网格；force 力导向；也可对齐 / 等距分布。',
      parameters: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: [...ARRANGE_MODES], description: '整理方式；缺省 layered' },
          node_ids: { type: 'array', items: { type: 'number' }, description: '只整理这些节点；省略 = 全画布' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_nodes',
      description: '执行生成节点（只入队就绪的 gen 节点，未就绪的进 skipped 并给出 problems——按问题补齐后重试）。调用后不会立即运行：本轮会暂停并弹出确认卡，用户确认后才真正入队；用户拒绝时回执 code=user_declined，不要重复调用，直接告诉用户画布已就绪即可。执行后用 wait_nodes 等任务落定。',
      parameters: {
        type: 'object',
        properties: {
          node_ids: { type: 'array', items: { type: 'number' }, description: '要执行的节点编号；省略 = 全画布全部 gen 节点（含已成功的，会重新生成并再次计费）' },
          variants: { type: 'number', description: '每个节点生成的变体数（1-4，缺省 1）' },
          only_failed: { type: 'boolean', description: '只重跑最新任务失败的节点（已成功节点复用产物、不重新生成）；与 node_ids 同给时取交集' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'wait_nodes',
      description: `等待画布上的生成任务落定（成功 / 失败 / 取消）或等待超时：阻塞到全部节点不再有进行中的任务后返回，每个节点给出最新任务状态、产物资产编号与错误。回执 settled=false（超时）时继续调用 wait_nodes 接着等；status=idle 表示该节点当前没有任务。`,
      parameters: {
        type: 'object',
        properties: {
          node_ids: { type: 'array', items: { type: 'number' }, description: '要等待的节点编号；省略 = 全部 gen 节点' },
          timeout_seconds: {
            type: 'number',
            description: `最多等待秒数：1 到 ${CANVAS_AGENT_WAIT_MAX_SECONDS} 的整数；缺省 ${CANVAS_AGENT_WAIT_DEFAULT_SECONDS}。到点只返回当前状态，接着再调即可`,
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'cancel_tasks',
      description: '取消当前画布上所有进行中的生成任务（用户要求停止或改方案时使用）。',
      parameters: { type: 'object', properties: {} },
    },
  },
]

export const CANVAS_AGENT_TOOL_NAMES: string[] = CANVAS_AGENT_TOOL_SCHEMAS.map((t) => t.function.name)

export const CANVAS_AGENT_TOOL_TITLES: Record<string, string> = {
  get_canvas_state: '查看画布现状',
  list_assets: '查看项目资产',
  add_text_node: '新建文本节点',
  add_gen_node: '新建生成节点',
  add_asset_node: '放置素材节点',
  update_node: '修改节点',
  connect_nodes: '连接节点',
  delete_nodes: '删除节点',
  arrange_nodes: '整理画布布局',
  run_nodes: '执行生成任务',
  wait_nodes: '等待任务完成',
  cancel_tasks: '取消进行中任务',
}

export function canvasAgentToolTitle(name: string): string {
  return CANVAS_AGENT_TOOL_TITLES[name] ?? name
}

function clip(text: string, max = 60): string {
  const trimmed = text.trim()
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed
}

/** 工具动作行的参数摘要（给用户看的一句短话，不泄漏完整提示词） */
export function canvasAgentToolBrief(name: string, args: Record<string, unknown>): string {
  const ids = Array.isArray(args['node_ids']) ? (args['node_ids'] as unknown[]).map(Number).filter((n) => Number.isInteger(n)) : []
  switch (name) {
    case 'list_assets':
      return typeof args['kind'] === 'string' ? `类型「${args['kind']}」` : '项目资产清单'
    case 'add_text_node':
      return typeof args['text'] === 'string' ? clip(args['text']) : '新建文本节点'
    case 'add_gen_node':
      return typeof args['genKind'] === 'string' ? `生成节点「${args['genKind']}」${typeof args['prompt'] === 'string' ? `：${clip(args['prompt'], 40)}` : ''}` : '新建生成节点'
    case 'add_asset_node':
      return typeof args['assetId'] === 'number' ? `资产 #${args['assetId']}` : '放置素材节点'
    case 'update_node':
      return typeof args['node_id'] === 'number' ? `节点 #${args['node_id']}` : '修改节点'
    case 'connect_nodes':
      return typeof args['from'] === 'number' && typeof args['to'] === 'number' ? `#${args['from']} → #${args['to']}（${String(args['port'] ?? '')}）` : '连线'
    case 'delete_nodes':
      return ids.length ? `删除 ${ids.length} 个节点` : '删除节点'
    case 'arrange_nodes':
      return typeof args['mode'] === 'string' ? `方式「${args['mode']}」` : '按依赖分层整理'
    case 'run_nodes':
      return ids.length ? `执行 ${ids.length} 个节点` : '执行全画布生成节点'
    case 'wait_nodes':
      return ids.length ? `等待 ${ids.length} 个节点` : '等待全部生成节点'
    case 'cancel_tasks':
      return '取消进行中的任务'
    default:
      return ''
  }
}
