/**
 * 3D 导演台机位角度预设：数值是即梦导演台「机位」面板 14 条预设的实机读数
 * （2026-12-31 在运行中的导演台逐个点选后读右侧属性面板；单位 米 / 度，画幅 16:9）。
 * 其中 12 条是固定姿态（实测基线：场景内只有一台默认机位、无角色，主体站在原点附近，
 * 注视点 x=0、z≈0.022）：pose 按原值直接落成新机位姿态。
 * 「当前视角」不是固定姿态（把当前视口写成新机位），由机位页既有的「当前视角」卡承担，不列在本表。
 * 「过肩镜头」需先在场景里放一个角色、走「选择前景角色 → 选择相机目标 → 微调注视点」三步向导：
 * 机位位置是相对前景角色的偏移（实测 [0.066, 1.516, 1.072]，世界轴；是否随角色朝向旋转未验证）。
 * 它的注视点实测随点击像素变化、是交互值不是预设常量（两次复测分别读到 [-5.451, 0, -8.093]
 * 与 [-3.357, 0, -5.036]），本表不录；落位时取与机位同高的角色轴心平视，之后可在属性面板里再调。
 * 每条预设另带一张 320×180 的视角封面（源侧从渲染层内联 base64 抠出），落在 web 静态目录
 * `apps/web/public/stage3d/camera-presets/<预设 id>.webp`，取图走下面的 stage3dCameraPresetCoverUrl。
 * 文件名用下划线形态的预设 id（与 bundle 文案键同形）；即梦界面属性上的连字符形态（birds-eye）不是这里的键。
 * 条目顺序按即梦面板卡片的渲染顺序排（源侧逐条记了渲染序），卡片顺序即这里的数组顺序，不按名字排序。
 */
import type { Stage3dVec3 } from '../../lib/types'

export interface Stage3dCameraPresetPose {
  position: Stage3dVec3
  lookAt: Stage3dVec3
  fov: number
  /** 画面倾斜角（度，绕视线轴旋转） */
  roll: number
}

/** 角色锚定姿态（过肩镜头）：机位落在前景角色肩侧，需先选中角色才能落位 */
export interface Stage3dCameraPresetAnchorPose {
  /** 机位相对前景角色位置的偏移（世界轴，米） */
  offset: Stage3dVec3
  fov: number
  roll: number
}

export interface Stage3dCameraPreset {
  id: string
  name: string
  /** 相对世界原点的固定姿态（主体在原点站立）；与 anchorPose 二选一 */
  pose?: Stage3dCameraPresetPose
  /** 角色锚定姿态；与 pose 二选一 */
  anchorPose?: Stage3dCameraPresetAnchorPose
}

export const STAGE3D_CAMERA_PRESETS: Stage3dCameraPreset[] = [
  {
    id: 'front_medium',
    name: '正面中景',
    pose: {
      position: [0, 1.047, 5.436],
      lookAt: [0, 1.047, 0.022],
      fov: 35,
      roll: 0,
    },
  },
  {
    id: 'front_close_up',
    name: '正面特写',
    pose: {
      position: [0, 1.48, 2.097],
      lookAt: [0, 1.48, 0.022],
      fov: 28,
      roll: 0,
    },
  },
  {
    id: 'front_wide',
    name: '正面全景',
    pose: {
      position: [0, 0.902, 7.241],
      lookAt: [0, 0.902, 0.022],
      fov: 42,
      roll: 0,
    },
  },
  {
    id: 'side_follow',
    name: '侧面跟拍',
    pose: {
      position: [5.414, 1.047, 0.022],
      lookAt: [0, 1.047, 0.653],
      fov: 40,
      roll: 0,
    },
  },
  {
    id: 'side_close',
    name: '侧面近景',
    pose: {
      position: [2.256, 1.48, 0.022],
      lookAt: [0, 1.48, 0.292],
      fov: 32,
      roll: 0,
    },
  },
  {
    id: 'rear_medium',
    name: '背面中景',
    pose: {
      position: [0, 1.047, -5.393],
      lookAt: [0, 1.047, 0.022],
      fov: 36,
      roll: 0,
    },
  },
  {
    id: 'high_angle_wide',
    name: '俯拍全景',
    pose: {
      position: [0, 3.97, 5.797],
      lookAt: [0, 0.812, 0.022],
      fov: 44,
      roll: 0,
    },
  },
  {
    id: 'three_quarter_high_angle',
    name: '45°俯拍',
    pose: {
      position: [2.797, 4.999, 2.819],
      lookAt: [0, 1.047, 0.022],
      fov: 44,
      roll: 0,
    },
  },
  {
    id: 'low_angle_up',
    name: '低角度仰拍',
    pose: {
      position: [0, 0.144, 4.353],
      lookAt: [0, 1.227, 0.022],
      fov: 38,
      roll: 0,
    },
  },
  {
    id: 'low_angle_wide',
    name: '低角度广角',
    pose: {
      position: [0, 0.271, 2.458],
      lookAt: [0, 0.938, 0.022],
      fov: 62,
      roll: 0,
    },
  },
  {
    id: 'over_shoulder',
    name: '过肩镜头',
    anchorPose: { offset: [0.066, 1.516, 1.072], fov: 46, roll: 0 },
  },
  {
    id: 'birds_eye',
    name: '鸟瞰',
    pose: {
      position: [0, 8.121, 0.022],
      lookAt: [0, 0.902, 0.022],
      fov: 52,
      roll: 0,
    },
  },
  {
    id: 'dutch_angle',
    name: '荷兰角',
    pose: {
      position: [0, 1.047, 5.436],
      lookAt: [0, 1.047, 0.022],
      fov: 36,
      roll: 15,
    },
  },
]

/**
 * 预设视角封面的取图地址：静态资源随前端一起打包，不走素材库的文件流端点——
 * 素材库是脚本产物（未跑脚本时整库不可用），而这 13 张图只有几十 KB、与预设表同源同命。
 */
export function stage3dCameraPresetCoverUrl(id: string): string {
  return `/stage3d/camera-presets/${id}.webp`
}
