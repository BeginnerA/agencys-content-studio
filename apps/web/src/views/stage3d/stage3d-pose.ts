/**
 * 3D 导演台的姿势微调表：可调身体部位、对应骨骼名（归一后去掉 mixamorig 前缀）、
 * 视口骨架叠加层要画的关节名与几套预设姿势。
 */
import type {
  Stage3dPoseAdjust,
  Stage3dPoseGroupKey,
  Stage3dVec3,
} from '../../lib/types'

export interface Stage3dPoseAxisDef {
  label: string
  index: number
}

/** 三轴在面板里的中文名：前后倾 / 转身 / 侧倾（顺序与 Stage3dVec3 下标一致） */
export const STAGE3D_POSE_AXES: Stage3dPoseAxisDef[] = [
  { label: '前后倾', index: 0 },
  { label: '转身', index: 1 },
  { label: '侧倾', index: 2 },
]

export interface Stage3dPoseGroupDef {
  key: Stage3dPoseGroupKey
  label: string
  /** 默认展开：身体整体 / 胸腰 / 头部展开，四肢收起（与即梦面板一致） */
  defaultOpen: boolean
  /** 归一后的骨骼名候选：按顺序任取骨骼树上第一个存在的 */
  bones: string[]
}

export const STAGE3D_POSE_GROUPS: Stage3dPoseGroupDef[] = [
  { key: 'body', label: '身体整体', defaultOpen: true, bones: ['hips'] },
  {
    key: 'torso',
    label: '胸腰',
    defaultOpen: true,
    bones: ['spine2', 'spine1', 'spine'],
  },
  { key: 'head', label: '头部', defaultOpen: true, bones: ['head'] },
  { key: 'armL', label: '左臂', defaultOpen: false, bones: ['leftarm'] },
  { key: 'armR', label: '右臂', defaultOpen: false, bones: ['rightarm'] },
  { key: 'legL', label: '左腿', defaultOpen: false, bones: ['leftupleg'] },
  { key: 'legR', label: '右腿', defaultOpen: false, bones: ['rightupleg'] },
]

/** 视口骨架叠加层只画主要关节，不把几十根手指骨全堆上去 */
export const STAGE3D_SKELETON_BONE_NAMES: ReadonlySet<string> = new Set([
  'hips',
  'spine',
  'spine1',
  'spine2',
  'neck',
  'head',
  'leftshoulder',
  'leftarm',
  'leftforearm',
  'lefthand',
  'rightshoulder',
  'rightarm',
  'rightforearm',
  'righthand',
  'leftupleg',
  'leftleg',
  'leftfoot',
  'lefttoebase',
  'rightupleg',
  'rightleg',
  'rightfoot',
  'righttoebase',
])

/** 归一骨骼名 → 所属可调部位（只认部位定义里登记的主动骨骼；四肢末端要沿父链上溯后才命中） */
const POSE_GROUP_BY_BONE: Map<string, Stage3dPoseGroupKey> = new Map(
  STAGE3D_POSE_GROUPS.flatMap((g) =>
    g.bones.map((b) => [b, g.key] as [string, Stage3dPoseGroupKey]),
  ),
)

export function stage3dPoseGroupForBone(
  normalized: string,
): Stage3dPoseGroupKey | null {
  return POSE_GROUP_BY_BONE.get(normalized) ?? null
}

/** 混合骨架名归一：去掉 mixamorig 前缀与分隔符，只留小写字母数字（LeftArm / left_arm / mixamorig:LeftArm 同键） */
export function normalizeBoneName(name: string): string {
  return name
    .toLowerCase()
    .replace(/^mixamorig[:_\s-]*/, '')
    .replace(/[^a-z0-9]/g, '')
}

export function emptyPoseAdjust(): Stage3dPoseAdjust {
  return {
    body: [0, 0, 0],
    torso: [0, 0, 0],
    head: [0, 0, 0],
    armL: [0, 0, 0],
    armR: [0, 0, 0],
    legL: [0, 0, 0],
    legR: [0, 0, 0],
  }
}

export function clonePoseAdjust(adjust: Stage3dPoseAdjust): Stage3dPoseAdjust {
  return {
    body: [...adjust.body] as Stage3dVec3,
    torso: [...adjust.torso] as Stage3dVec3,
    head: [...adjust.head] as Stage3dVec3,
    armL: [...adjust.armL] as Stage3dVec3,
    armR: [...adjust.armR] as Stage3dVec3,
    legL: [...adjust.legL] as Stage3dVec3,
    legR: [...adjust.legR] as Stage3dVec3,
  }
}

/** 两组姿势是否一致（按 0.05° 容差比较，界面上保留一位小数的值不会因浮点漂移判成自定义） */
export function poseAdjustEqual(
  a: Stage3dPoseAdjust,
  b: Stage3dPoseAdjust,
  tolerance = 0.05,
): boolean {
  for (const g of STAGE3D_POSE_GROUPS) {
    for (let i = 0; i < 3; i += 1) {
      if (Math.abs((a[g.key][i] ?? 0) - (b[g.key][i] ?? 0)) > tolerance)
        return false
    }
  }
  return true
}

export function hasPoseAdjust(
  adjust: Stage3dPoseAdjust,
  tolerance = 0.05,
): boolean {
  return !poseAdjustEqual(adjust, emptyPoseAdjust(), tolerance)
}

export interface Stage3dPosePreset {
  key: string
  label: string
  adjust: Stage3dPoseAdjust
}

export const STAGE3D_POSE_PRESETS: Stage3dPosePreset[] = [
  { key: 'default', label: '默认姿势', adjust: emptyPoseAdjust() },
  {
    key: 'stand',
    label: '自然站立',
    adjust: { ...emptyPoseAdjust(), armL: [70, 0, 0], armR: [70, 0, 0] },
  },
  {
    key: 'wave',
    label: '挥手',
    adjust: {
      ...emptyPoseAdjust(),
      armL: [70, 0, 0],
      armR: [-45, 0, 0],
      head: [0, 15, 0],
    },
  },
  {
    key: 'turn',
    label: '回头',
    adjust: {
      ...emptyPoseAdjust(),
      body: [0, 20, 0],
      torso: [0, 15, 0],
      head: [0, 25, 0],
    },
  },
]
