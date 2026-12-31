/**
 * 3D 导演台运镜预设：14 条预设的名称 / 说明 / 向导模式 / 默认时长（3 秒）/ 默认幅度（1.0×）/
 * 默认方向来自即梦导演台「运镜」面板实测（2026-12-31 逐个点选读向导默认值，缓动线性）。
 * 「静态导演台」没有时间轴，这里把运镜做成机位预览：从当前机位姿态出发按路径播放 3 秒，不改文档。
 *
 * 轨迹本身除「环绕」外都不是实测值（源数据注明「轨迹形状只由文案与步骤标题推定」），
 * 本文件按文案语义给出几何推算，下面这些幅度是本台面的推定默认，不是即梦实测常量：
 *   半弧 180°（向右）、环绕 360°（顺时针，按实测采样：半径与机位高度恒定、方位角 -4°/帧、90 帧走完）、
 *   倾斜镜头 roll +15°、摇镜水平 30° / 俯仰 20°、升降各 1.6 m（实测默认预览高度）、
 *   推近距离 ×0.5 / 拉远 ×2、滑动变焦推近到 ×0.5 同时按 距离×tan(fov/2) 恒定补 fov、
 *   螺旋上升 360° + 升 1.6 m + 半径收 40%、横移位移 = 当前水平半径（向右）。
 * 「顺时针」按实测口径（方位角 = atan2(px-tx, pz-tz) 递减）；「向右」取机位自身右侧（视图右方）。
 */
import type { Stage3dVec3 } from '../../lib/types'

export type Stage3dCameraMoveMode = 'fixed_target' | 'fixed_camera'

export interface Stage3dCameraMovePreset {
  id: string
  name: string
  desc: string
  mode: Stage3dCameraMoveMode
  /** 向导默认方向（实测，部分预设为 null） */
  direction: string | null
  /** 默认时长（实测 3 秒） */
  durationSec: number
}

export interface Stage3dCameraPose {
  position: Stage3dVec3
  lookAt: Stage3dVec3
  fov: number
  roll: number
}

export const STAGE3D_CAMERA_MOVE_DURATION = 3

export const STAGE3D_CAMERA_MOVES: Stage3dCameraMovePreset[] = [
  {
    id: 'arc',
    name: '半弧',
    desc: '围绕注视点移动半圈。',
    mode: 'fixed_target',
    direction: '向右',
    durationSec: 3,
  },
  {
    id: 'crane_down',
    name: '下降',
    desc: '降低机位，靠近主体高度。',
    mode: 'fixed_target',
    direction: null,
    durationSec: 3,
  },
  {
    id: 'crane_up',
    name: '上升',
    desc: '升高机位，逐渐俯视场景。',
    mode: 'fixed_target',
    direction: null,
    durationSec: 3,
  },
  {
    id: 'dolly_in',
    name: '推近',
    desc: '机位靠近主体，让主体逐渐放大。',
    mode: 'fixed_target',
    direction: null,
    durationSec: 3,
  },
  {
    id: 'dolly_out',
    name: '拉远',
    desc: '机位远离主体，展示更多环境。',
    mode: 'fixed_target',
    direction: null,
    durationSec: 3,
  },
  {
    id: 'dolly_zoom',
    name: '滑动变焦',
    desc: '同时调整距离和视野，保持主体大小并改变背景透视。',
    mode: 'fixed_target',
    direction: '向前',
    durationSec: 3,
  },
  {
    id: 'dutch_tilt',
    name: '倾斜镜头',
    desc: '倾斜画面，形成斜角构图。',
    mode: 'fixed_target',
    direction: '向右',
    durationSec: 3,
  },
  {
    id: 'orbit',
    name: '环绕',
    desc: '围绕注视点旋转一整圈。',
    mode: 'fixed_target',
    direction: '顺时针',
    durationSec: 3,
  },
  {
    id: 'pan_left',
    name: '镜头左摇',
    desc: '固定机位，向左转动拍摄方向。',
    mode: 'fixed_camera',
    direction: null,
    durationSec: 3,
  },
  {
    id: 'pan_right',
    name: '镜头右摇',
    desc: '固定机位，向右转动拍摄方向。',
    mode: 'fixed_camera',
    direction: null,
    durationSec: 3,
  },
  {
    id: 'spiral',
    name: '螺旋上升',
    desc: '环绕上升，同时逐渐靠近主体。',
    mode: 'fixed_target',
    direction: '顺时针',
    durationSec: 3,
  },
  {
    id: 'tilt_down',
    name: '镜头下摇',
    desc: '固定机位，向下转动拍摄方向。',
    mode: 'fixed_camera',
    direction: null,
    durationSec: 3,
  },
  {
    id: 'tilt_up',
    name: '镜头上摇',
    desc: '固定机位，向上转动拍摄方向。',
    mode: 'fixed_camera',
    direction: null,
    durationSec: 3,
  },
  {
    id: 'truck',
    name: '横移',
    desc: '横向移动机位，呈现前后景的相对变化。',
    mode: 'fixed_target',
    direction: '向右',
    durationSec: 3,
  },
]

const DEG = Math.PI / 180
const RISE_M = 1.6
const TILT_ROLL_DEG = 15
const PAN_SWING_DEG = 30
const TILT_SWING_DEG = 20

function sub(a: Stage3dVec3, b: Stage3dVec3): Stage3dVec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function normalize(v: Stage3dVec3): Stage3dVec3 | null {
  const len = Math.hypot(v[0], v[1], v[2])
  if (len < 1e-6) return null
  return [v[0] / len, v[1] / len, v[2] / len]
}

function cross(a: Stage3dVec3, b: Stage3dVec3): Stage3dVec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

/** 绕 Y 轴旋转（正角：从 +Y 俯视逆时针；对向 -Z 的视线为正角即向左转） */
function rotateY(v: Stage3dVec3, angle: number): Stage3dVec3 {
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c]
}

function rotateAxis(
  v: Stage3dVec3,
  k: Stage3dVec3,
  angle: number,
): Stage3dVec3 {
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  const dot = v[0] * k[0] + v[1] * k[1] + v[2] * k[2]
  const cv = cross(k, v)
  return [
    v[0] * c + cv[0] * s + k[0] * dot * (1 - c),
    v[1] * c + cv[1] * s + k[1] * dot * (1 - c),
    v[2] * c + cv[2] * s + k[2] * dot * (1 - c),
  ]
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

/**
 * 推算运镜进度 u（0–1，线性）时的机位姿态。
 * 未知 id 原样返回 base；u=0 一律等于 base（起播不跳帧）。
 */
export function cameraMovePose(
  id: string,
  base: Stage3dCameraPose,
  u: number,
): Stage3dCameraPose {
  const t = clamp(u, 0, 1)
  const p = base.position
  const l = base.lookAt
  const dir = sub(l, p)
  const d = Math.max(1e-3, Math.hypot(dir[0], dir[1], dir[2]))
  const rx = p[0] - l[0]
  const rz = p[2] - l[2]
  const radius = Math.max(1e-3, Math.hypot(rx, rz))
  const theta = Math.atan2(rx, rz)
  const height = p[1] - l[1]
  const forward = normalize(dir) ?? [0, 0, -1]
  const up: Stage3dVec3 = [0, 1, 0]
  const right = normalize(cross(forward, up)) ?? [1, 0, 0]

  const orbitAt = (angle: number, r: number, y: number): Stage3dVec3 => [
    l[0] + r * Math.sin(angle),
    y,
    l[2] + r * Math.cos(angle),
  ]

  switch (id) {
    case 'arc':
      return { ...base, position: orbitAt(theta + Math.PI * t, radius, p[1]) }
    case 'orbit':
      return {
        ...base,
        position: orbitAt(theta - Math.PI * 2 * t, radius, p[1]),
      }
    case 'crane_down': {
      const drop = Math.min(RISE_M, Math.max(0, height))
      return { ...base, position: [p[0], p[1] - drop * t, p[2]] }
    }
    case 'crane_up':
      return { ...base, position: [p[0], p[1] + RISE_M * t, p[2]] }
    case 'dolly_in':
    case 'dolly_out':
    case 'dolly_zoom': {
      // 推近 = 距离 ×0.5；拉远 = 距离 ×2；滑动变焦推近的同时把 tan(fov/2) 按 1/k 放大保持主体大小
      const k = id === 'dolly_out' ? 1 + t : 1 - 0.5 * t
      const position: Stage3dVec3 = [
        l[0] + (p[0] - l[0]) * k,
        l[1] + (p[1] - l[1]) * k,
        l[2] + (p[2] - l[2]) * k,
      ]
      if (id !== 'dolly_zoom') return { ...base, position }
      const fov = (2 * Math.atan(Math.tan((base.fov * DEG) / 2) / k)) / DEG
      return { ...base, position, fov: clamp(fov, 15, 110) }
    }
    case 'dutch_tilt':
      return { ...base, roll: clamp(base.roll + TILT_ROLL_DEG * t, -180, 180) }
    case 'spiral':
      return {
        ...base,
        position: orbitAt(
          theta - Math.PI * 2 * t,
          radius * (1 - 0.4 * t),
          p[1] + RISE_M * t,
        ),
      }
    case 'truck':
      return {
        ...base,
        position: [
          p[0] + right[0] * radius * t,
          p[1],
          p[2] + right[2] * radius * t,
        ],
      }
    case 'pan_left':
    case 'pan_right': {
      const sign = id === 'pan_left' ? 1 : -1
      const turned = rotateY(forward, sign * PAN_SWING_DEG * DEG * t)
      return {
        ...base,
        lookAt: [
          p[0] + turned[0] * d,
          p[1] + turned[1] * d,
          p[2] + turned[2] * d,
        ],
      }
    }
    case 'tilt_up':
    case 'tilt_down': {
      const sign = id === 'tilt_up' ? 1 : -1
      const tilted = rotateAxis(forward, right, sign * TILT_SWING_DEG * DEG * t)
      return {
        ...base,
        lookAt: [
          p[0] + tilted[0] * d,
          p[1] + tilted[1] * d,
          p[2] + tilted[2] * d,
        ],
      }
    }
    default:
      return base
  }
}
