/**
 * 导演台 Agent 的工具声明与展示文案：只做声明、标题与动作摘要，执行体在 actions.ts。
 * 工具面全部落在舞台文档域（角色 / 机位 / 环境与灯光 / 预设素材库与项目模型），
 * 不涉及拍照渲染（出图由浏览器端三维引擎完成）与动态预演。
 */
import type { ToolSchema } from '../creation-chat/agent-tool-schemas'
import { STAGE3D_ASSET_KINDS } from '../stage3d/library'

const vec3Description = '三维向量 [x, y, z]'

const poseGroupProperties: Record<string, unknown> = {
  body: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '整体身体三轴角度 [前后倾, 转身, 侧倾]（度，-180 到 180）' },
  torso: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '胸腰三轴角度（度）' },
  head: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '头部三轴角度（度）' },
  armL: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '左臂三轴角度（度）' },
  armR: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '右臂三轴角度（度）' },
  legL: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '左腿三轴角度（度）' },
  legR: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '右腿三轴角度（度）' },
}

const lightProperties: Record<string, unknown> = {
  type: { type: 'string', enum: ['ambient', 'directional', 'point'], description: '灯光类型：ambient 环境光（无方向）/ directional 方向光（position 指向原点定方向）/ point 点光（按 position 衰减）' },
  color: { type: 'string', description: '灯光颜色 #rrggbb' },
  intensity: { type: 'number', description: '光照强度（0 到 20；缺省：环境光 0.6 / 方向光 1.5 / 点光 10）' },
  position: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '灯光位置 [x, y, z]（米）；方向光按位置指向原点的方向照射，环境光不需要' },
  shadow: { type: 'boolean', description: '是否投射阴影（缺省开启）' },
}

export const STAGE3D_AGENT_TOOL_SCHEMAS: ToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'get_stage_state',
      description: '读取当前舞台现状：舞台名、环境（背景 / 地面 / 灯光 / 曝光）、全部角色（位置 / 旋转 / 缩放 / 预设或模型 / 动作 / 姿势微调 / 可见与锁定）、全部机位与当前机位，以及项目可用素材概览（预设素材库就绪状态、已上传模型与导入角色清单）。动手修改前先看这里。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_library_items',
      description: '检索 3D 导演台预设素材库：character 角色体型 / motion 动作片段 / primitive 几何体 / prop 简模道具。放置角色与物体用返回的 id 作为 add_actor 的 preset_id；动作片段用返回的 id 作为 update_actor 的 motion_ref（只能施加到预设 character 角色或 FBX 导入角色）。支持按分组与关键词过滤。',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: [...STAGE3D_ASSET_KINDS], description: '素材类型：character / motion / primitive / prop' },
          group: { type: 'string', description: '分组键或分组名（可选）；先用不带 group 的查询看有哪些分组' },
          q: { type: 'string', description: '关键词（匹配名称 / 英文名 / 说明 / 分组名，可选）' },
          limit: { type: 'number', description: '最多返回条数（1-100，缺省 30）' },
        },
        required: ['kind'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_project_models',
      description: '列出本项目已上传的 GLB 模型与导入的 FBX 角色（assets kind=model），可用其 id 作为 add_actor 的 model_asset_id 放到舞台上。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_actor',
      description: '往舞台添加一个角色 / 物体实例。来源三选一：preset_id（预设素材库条目，kind 为 character / primitive / prop，先 list_library_items 查 id）；model_asset_id（本项目模型资产，先 list_project_models 查 id）；都不给则是内置人台。坐标单位米、Y 轴向上、地面在 y=0；标准角色身高约 1.7 米。动作（motion_ref）只能施加到预设 character 或导入的 FBX 角色。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '角色显示名（可选）；缺省取素材名或「角色 N」' },
          preset_id: { type: 'string', description: '预设素材库条目 id（character / primitive / prop）；与 model_asset_id 二选一' },
          model_asset_id: { type: 'number', description: '本项目模型资产 id；与 preset_id 二选一' },
          position: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '世界坐标 [x, y, z]（米）；省略时按角色数排在 x 轴（0.9 米间隔）' },
          rotation: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '旋转欧拉角 [x, y, z]（度，缺省 [0,0,0]）' },
          scale: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '缩放 [x, y, z]（缺省按角色身高比例或 [1,1,1]）' },
          color: { type: 'string', description: '无贴图角色 / 人台的颜色 #rrggbb（可选）' },
          opacity: { type: 'number', description: '不透明度 0-100（缺省 100）' },
          visible: { type: 'boolean', description: '是否在视口与出图中可见（缺省 true）' },
          locked: { type: 'boolean', description: '是否锁定（锁定后不可在视口点选与拖拽，缺省 false）' },
          pose: { type: 'string', enum: ['stand', 'custom'], description: '姿势档位（缺省 stand）' },
          motion_ref: { type: 'string', description: '动作条目 id（可选；仅 Mixamo 骨架角色可用）' },
          motion_time: { type: 'number', description: '动作定格秒数（可选，缺省 0）' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_actor',
      description: '修改已有角色 / 物体：只改传入的字段，其余保留。可改名称、位置 / 旋转 / 缩放、颜色、不透明度、可见、锁定、姿势、动作片段与定格时间、七组身体姿势微调（按分组部分更新）。',
      parameters: {
        type: 'object',
        properties: {
          actor_id: { type: 'string', description: '角色 id（get_stage_state 的 actors[].id）' },
          name: { type: 'string', description: '新名称（1-80 字）' },
          position: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '新位置 [x, y, z]（米）' },
          rotation: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '新旋转欧拉角 [x, y, z]（度）' },
          scale: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '新缩放 [x, y, z]' },
          color: { type: 'string', description: '新颜色 #rrggbb' },
          opacity: { type: 'number', description: '新不透明度 0-100' },
          visible: { type: 'boolean', description: '是否可见' },
          locked: { type: 'boolean', description: '是否锁定' },
          pose: { type: 'string', enum: ['stand', 'custom'], description: '姿势档位' },
          motion_ref: { type: 'string', nullable: true, description: '动作条目 id；传 null 或空字符串清除动作（清除后定格时间一并归 null）' },
          motion_time: { type: 'number', description: '动作定格秒数（0-600；需角色已有动作）' },
          pose_adjust: { type: 'object', properties: poseGroupProperties, description: '姿势微调（度）：只传要改的分组，每组三轴 [前后倾, 转身, 侧倾]' },
          reset_pose_adjust: { type: 'boolean', description: '传 true 把七组姿势微调全部归零' },
        },
        required: ['actor_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'remove_actor',
      description: '从舞台移除一个角色 / 物体。',
      parameters: {
        type: 'object',
        properties: {
          actor_id: { type: 'string', description: '角色 id' },
        },
        required: ['actor_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_camera',
      description: '新增一个机位并默认设为当前机位。position 是机位世界坐标（米），look_at 是注视点坐标；fov 为视场角（度，15-110，缺省 45），roll 为画面倾斜角（度，-180 到 180，缺省 0）。机位上限 16。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '机位名称（可选）；缺省「机位 N」' },
          position: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '机位世界坐标 [x, y, z]（米）' },
          look_at: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '注视点坐标 [x, y, z]（米）' },
          fov: { type: 'number', description: '视场角（度，15-110，缺省 45）' },
          roll: { type: 'number', description: '画面倾斜角（度，-180 到 180，缺省 0）' },
          make_active: { type: 'boolean', description: '是否设为当前机位（缺省 true）' },
        },
        required: ['position', 'look_at'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_camera',
      description: '修改已有机位：只改传入的字段（名称 / 位置 / 注视点 / 视场角 / 倾斜角 / 锁定）。',
      parameters: {
        type: 'object',
        properties: {
          camera_id: { type: 'string', description: '机位 id（get_stage_state 的 cameras[].id）' },
          name: { type: 'string', description: '新名称（1-80 字）' },
          position: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '新位置 [x, y, z]（米）' },
          look_at: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '新注视点 [x, y, z]（米）' },
          fov: { type: 'number', description: '新视场角（度，15-110）' },
          roll: { type: 'number', description: '新画面倾斜角（度，-180 到 180）' },
          locked: { type: 'boolean', description: '是否锁定' },
        },
        required: ['camera_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'remove_camera',
      description: '删除一个机位；删掉的是当前机位时，当前机位自动切到剩下的第一个机位（没有机位则置空）。',
      parameters: {
        type: 'object',
        properties: {
          camera_id: { type: 'string', description: '机位 id' },
        },
        required: ['camera_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_active_camera',
      description: '把已有某个机位设为当前机位（拍照与取景框按当前机位渲染）。',
      parameters: {
        type: 'object',
        properties: {
          camera_id: { type: 'string', description: '机位 id' },
        },
        required: ['camera_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_environment',
      description: '调整舞台环境：背景色、地面（可见 / 颜色 / 网格 / 不透明度）、曝光，以及整体替换灯光数组。只改传入的字段；灯光想单盏增改删请用 add_light / update_light / remove_light。',
      parameters: {
        type: 'object',
        properties: {
          background: { type: 'string', description: '背景颜色 #rrggbb' },
          ground: {
            type: 'object',
            properties: {
              visible: { type: 'boolean', description: '地面是否显示' },
              color: { type: 'string', description: '地面颜色 #rrggbb' },
              grid: { type: 'boolean', description: '是否显示地面网格' },
              opacity: { type: 'number', description: '地面不透明度 0-100' },
            },
            description: '地面属性（只传要改的键）',
          },
          exposure: { type: 'number', description: '画面曝光倍率 0-3（1 为原始亮度）' },
          lighting: {
            type: 'array',
            items: { type: 'object', properties: lightProperties, required: ['type'] },
            description: '整体替换全部灯光（最多 12 盏）；每项至少给 type',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_light',
      description: '给环境追加一盏灯光（最多 12 盏）。',
      parameters: {
        type: 'object',
        properties: lightProperties,
        required: ['type'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_light',
      description: '修改指定序号的灯光（序号从 0 开始，按 get_stage_state 的 environment.lighting 顺序）。',
      parameters: {
        type: 'object',
        properties: {
          index: { type: 'number', description: '灯光序号（从 0 开始的整数）' },
          type: { type: 'string', enum: ['ambient', 'directional', 'point'], description: '新灯光类型' },
          color: { type: 'string', description: '新颜色 #rrggbb' },
          intensity: { type: 'number', description: '新强度（0-20）' },
          position: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '新位置 [x, y, z]（米）' },
          shadow: { type: 'boolean', description: '是否投射阴影' },
        },
        required: ['index'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'remove_light',
      description: '删除指定序号的灯光（序号从 0 开始）。',
      parameters: {
        type: 'object',
        properties: {
          index: { type: 'number', description: '灯光序号（从 0 开始的整数）' },
        },
        required: ['index'],
      },
    },
  },
]

export const STAGE3D_AGENT_TOOL_NAMES: string[] = STAGE3D_AGENT_TOOL_SCHEMAS.map((t) => t.function.name)

export const STAGE3D_AGENT_TOOL_TITLES: Record<string, string> = {
  get_stage_state: '查看舞台现状',
  list_library_items: '检索预设素材库',
  list_project_models: '查看项目模型',
  add_actor: '添加角色',
  update_actor: '修改角色',
  remove_actor: '移除角色',
  add_camera: '新建机位',
  update_camera: '修改机位',
  remove_camera: '移除机位',
  set_active_camera: '切换当前机位',
  set_environment: '调整环境与灯光',
  add_light: '添加灯光',
  update_light: '修改灯光',
  remove_light: '删除灯光',
}

export function stage3dAgentToolTitle(name: string): string {
  return STAGE3D_AGENT_TOOL_TITLES[name] ?? name
}

function clip(text: string, max = 60): string {
  const trimmed = text.trim()
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed
}

/** 工具动作行的参数摘要（给用户看的一句短话，不泄漏完整提示词） */
export function stage3dAgentToolBrief(name: string, args: Record<string, unknown>): string {
  switch (name) {
    case 'list_library_items': {
      const kind = typeof args['kind'] === 'string' ? args['kind'] : ''
      const q = typeof args['q'] === 'string' && args['q'].trim() ? `：${clip(args['q'], 30)}` : ''
      return `${kind || '素材'}${q}`
    }
    case 'list_project_models':
      return '项目模型与角色清单'
    case 'add_actor': {
      if (typeof args['preset_id'] === 'string') return `预设「${args['preset_id']}」${typeof args['name'] === 'string' ? `：${clip(args['name'], 30)}` : ''}`
      if (typeof args['model_asset_id'] === 'number') return `模型资产 #${args['model_asset_id']}`
      return typeof args['name'] === 'string' ? clip(args['name'], 40) : '内置人台'
    }
    case 'update_actor':
    case 'remove_actor':
      return typeof args['actor_id'] === 'string' ? `角色 ${args['actor_id']}` : '角色'
    case 'add_camera':
      return typeof args['name'] === 'string' ? clip(args['name'], 40) : '新建机位'
    case 'update_camera':
    case 'remove_camera':
    case 'set_active_camera':
      return typeof args['camera_id'] === 'string' ? `机位 ${args['camera_id']}` : '机位'
    case 'set_environment': {
      const keys: string[] = []
      for (const k of ['background', 'ground', 'exposure', 'lighting']) {
        if (args[k] !== undefined) keys.push(k)
      }
      return keys.length ? `字段：${keys.join('、')}` : '环境'
    }
    case 'add_light':
      return typeof args['type'] === 'string' ? `灯光「${args['type']}」` : '添加灯光'
    case 'update_light':
    case 'remove_light':
      return args['index'] !== undefined ? `灯光 #${String(args['index'])}` : '灯光'
    default:
      return ''
  }
}
