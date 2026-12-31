/**
 * 3D 导演台的静态预设表：出图画幅、灯光默认强度、环境（背景/地面/三光）四套实测档。
 * 这些是纯数据与换算，不依赖编辑器状态，单独成文件让状态组合层只留行为。
 */
import type { Stage3dLight, Stage3dVec3 } from '../../lib/types'

/** 出图画幅预设：机位取景框按选定画幅显示，拍照按对应像素尺寸渲染（六档对齐即梦实测枚举） */
export const STAGE3D_ASPECTS = [
  {
    key: '16:9',
    label: '16:9 横屏',
    ratio: 16 / 9,
    width: 1280,
    height: 720,
  },
  {
    key: '9:16',
    label: '9:16 竖屏',
    ratio: 9 / 16,
    width: 720,
    height: 1280,
  },
  {
    key: '1:1',
    label: '1:1 方图',
    ratio: 1,
    width: 1024,
    height: 1024,
  },
  {
    key: '4:3',
    label: '4:3 横屏',
    ratio: 4 / 3,
    width: 1024,
    height: 768,
  },
  {
    key: '3:4',
    label: '3:4 竖屏',
    ratio: 3 / 4,
    width: 768,
    height: 1024,
  },
  {
    key: '2.39:1',
    label: '2.39:1 宽银幕',
    ratio: 2.39,
    width: 1280,
    height: 536,
  },
] as const

export type Stage3dAspectKey = (typeof STAGE3D_ASPECTS)[number]['key']

/** 灯光强度默认值按类型区分：点光按平方衰减，需要比方向光高一档才可见 */
export const LIGHT_DEFAULT_INTENSITY: Record<Stage3dLight['type'], number> = {
  ambient: 0.6,
  directional: 1.5,
  point: 10,
}

/** 新建内置角色的取色轮盘：按序号循环取色，角色颜色重置回第一档 */
export const STAGE3D_ACTOR_COLORS = [
  '#8b5cf6',
  '#22c55e',
  '#f59e0b',
  '#38bdf8',
  '#f472b6',
  '#f97316',
]

/**
 * 方向光位置（默认半径 10 米，方位 0° 朝 +Z、90° 朝 +X）：即梦用 水平角度 / 仰角（度）描述光向，
 * 这里换算成本台面的位置向量（方向光按「位置 → 原点」定方向，半径只影响落点距离）。
 */
export function stage3dLightPosition(
  azDeg: number,
  elevDeg: number,
  radius = 10,
): Stage3dVec3 {
  const az = azDeg * (Math.PI / 180)
  const el = elevDeg * (Math.PI / 180)
  const h = radius * Math.cos(el)
  return [
    Math.round(h * Math.sin(az) * 1000) / 1000,
    Math.round(radius * Math.sin(el) * 1000) / 1000,
    Math.round(h * Math.cos(az) * 1000) / 1000,
  ]
}

/** 位置向量 → 水平角度 / 仰角（度，取整）：与 stage3dLightPosition 互为逆运算 */
export function stage3dLightAngles(position?: Stage3dVec3): {
  azDeg: number
  elevDeg: number
} {
  const [x, y, z] = position ?? [4, 6, 5]
  const r = Math.hypot(x, y, z)
  if (r <= 1e-6) return { azDeg: 0, elevDeg: 0 }
  const elevDeg = Math.round(
    (Math.asin(Math.max(-1, Math.min(1, y / r))) * 180) / Math.PI,
  )
  let azDeg = Math.round((Math.atan2(x, z) * 180) / Math.PI)
  if (azDeg > 180) azDeg -= 360
  if (azDeg <= -180) azDeg += 360
  return { azDeg, elevDeg }
}

/** 灯光在属性面板里的中文角色名：首盏方向光 = 主光，首盏环境光 = 补光，第二盏方向光 = 轮廓光，其余带序号 */
export function stage3dLightRole(
  lights: Stage3dLight[],
  index: number,
): string {
  const light = lights[index]
  if (!light) return `灯光 ${index + 1}`
  const sameKindBefore = lights
    .slice(0, index)
    .filter((l) => l.type === light.type).length
  if (light.type === 'directional') {
    if (sameKindBefore === 0) return '主光'
    if (sameKindBefore === 1) return '轮廓光'
    return `方向光 ${sameKindBefore + 1}`
  }
  if (light.type === 'ambient') {
    return sameKindBefore === 0 ? '补光' : `环境光 ${sameKindBefore + 1}`
  }
  return sameKindBefore === 0 ? '点光' : `点光 ${sameKindBefore + 1}`
}

/**
 * 环境预设：即梦导演台「环境预设」四套内置档的实机实测值（背景色 / 地面色 / 主光·补光·轮廓光的颜色与强度，
 * 2026-12-31 读数；「影棚」与新建场景的默认环境一致）。与即梦字段的映射：
 *   主光 → 方向光，position 按实测 水平角度 / 仰角 换算；
 *   补光 → 环境光（实测只有颜色与强度，没有方向）；
 *   轮廓光 → 方向光，置主光对侧（水平角度 +180°）、仰角 30°（实测无方向参数，这个方向是推定）；
 *   地面不透明度 50% / 曝光 1.05 取自即梦「影棚」面板读数，其余三档沿用同一基线待实测。
 * 下拉里「自定义」不可直选：手动改过任一环境/灯光字段后自动回落为自定义。
 */
export interface Stage3dEnvPreset {
  key: 'studio' | 'daylight' | 'sunset' | 'night'
  label: string
  background: string
  ground: string
  groundOpacity: number
  exposure: number
  lighting: Stage3dLight[]
}

export const STAGE3D_ENV_PRESETS: Stage3dEnvPreset[] = [
  {
    key: 'studio',
    label: '影棚',
    background: '#171717',
    ground: '#242424',
    groundOpacity: 50,
    exposure: 1.05,
    lighting: [
      {
        type: 'directional',
        color: '#ffffff',
        intensity: 3.4,
        position: stage3dLightPosition(-34, 51),
        shadow: true,
      },
      { type: 'ambient', color: '#ffffff', intensity: 2.1, shadow: true },
      {
        type: 'directional',
        color: '#ffffff',
        intensity: 1.1,
        position: stage3dLightPosition(146, 30),
        shadow: true,
      },
    ],
  },
  {
    key: 'daylight',
    label: '柔和日光',
    background: '#b8c9cc',
    ground: '#798788',
    groundOpacity: 50,
    exposure: 1.05,
    lighting: [
      {
        type: 'directional',
        color: '#fff3df',
        intensity: 3.0,
        position: stage3dLightPosition(-35, 58),
        shadow: true,
      },
      { type: 'ambient', color: '#d6ecff', intensity: 2.4, shadow: true },
      {
        type: 'directional',
        color: '#ffffff',
        intensity: 0.8,
        position: stage3dLightPosition(145, 30),
        shadow: true,
      },
    ],
  },
  {
    key: 'sunset',
    label: '暖色夕阳',
    background: '#3a2426',
    ground: '#261c1a',
    groundOpacity: 50,
    exposure: 1.05,
    lighting: [
      {
        type: 'directional',
        color: '#ffb36b',
        intensity: 4.0,
        position: stage3dLightPosition(-65, 20),
        shadow: true,
      },
      { type: 'ambient', color: '#7f8fc5', intensity: 1.2, shadow: true },
      {
        type: 'directional',
        color: '#ff6f59',
        intensity: 1.8,
        position: stage3dLightPosition(115, 30),
        shadow: true,
      },
    ],
  },
  {
    key: 'night',
    label: '蓝调夜景',
    background: '#0b1320',
    ground: '#101820',
    groundOpacity: 50,
    exposure: 1.05,
    lighting: [
      {
        type: 'directional',
        color: '#88aaff',
        intensity: 1.8,
        position: stage3dLightPosition(-40, 45),
        shadow: true,
      },
      { type: 'ambient', color: '#567ea6', intensity: 0.8, shadow: true },
      {
        type: 'directional',
        color: '#63d9ff',
        intensity: 2.2,
        position: stage3dLightPosition(140, 30),
        shadow: true,
      },
    ],
  },
]

export type Stage3dEnvPresetKey =
  (typeof STAGE3D_ENV_PRESETS)[number]['key'] | 'custom'

export const STAGE3D_ENV_PRESET_OPTIONS: Array<{
  value: Stage3dEnvPresetKey
  label: string
}> = [
  { value: 'custom', label: '自定义' },
  ...STAGE3D_ENV_PRESETS.map((p) => ({ value: p.key, label: p.label })),
]
