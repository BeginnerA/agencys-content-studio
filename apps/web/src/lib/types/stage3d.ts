// 3D 导演台领域类型（与后端 services/stage3d/doc.ts 的 Zod 契约对齐）

export type Stage3dVec3 = [number, number, number]

export type Stage3dPoseGroupKey =
  'body' | 'torso' | 'head' | 'armL' | 'armR' | 'legL' | 'legR'

/** 姿势微调（度）：每组三轴 [前后倾, 转身, 侧倾]，全部 0 = 不调整 */
export type Stage3dPoseAdjust = Record<Stage3dPoseGroupKey, Stage3dVec3>

export interface Stage3dLight {
  type: 'ambient' | 'directional' | 'point'
  color: string
  intensity: number
  position?: Stage3dVec3
  /** 方向光是否投射阴影：旧文档缺省按开启处理 */
  shadow: boolean
}

export interface Stage3dActor {
  id: string
  name: string
  modelAssetId: number | null
  /** modelAssetId 指向的正文格式：fbx = 导入的 Mixamo 骨架角色（可施加动作），glb = 上传模型 */
  modelKind: 'glb' | 'fbx'
  entityId: number | null
  transform: {
    position: Stage3dVec3
    rotation: Stage3dVec3
    scale: Stage3dVec3
  }
  pose: 'stand' | 'custom'
  color: string
  /** 角色不透明度（%）：100 = 完全不透明 */
  opacity: number
  /** 场景内是否可见：隐藏只影响视口与出图，保留文档数据 */
  visible: boolean
  /** 是否锁定：锁定对象不挂变换 gizmo，也不能在视口直接点选 */
  locked: boolean
  /** 预设素材库条目 id（角色体型 / 几何体 / 简模道具）；null = 内置人台或上传模型 */
  presetRef: string | null
  presetKind: Stage3dPresetKind | null
  /** 施加的动作条目 id，只跟随预设角色（服务端契约同款约束） */
  motionRef: string | null
  /** 动作播放头位置（秒）；null = 首帧 */
  motionTime: number | null
  /** 姿势微调（度）：七组身体部位各三轴，全部 0 = 不调整 */
  poseAdjust: Stage3dPoseAdjust
}

/** 预设素材库里能被放进舞台的三类（动作是施加项，不是独立实例） */
export type Stage3dPresetKind = 'character' | 'primitive' | 'prop'
export type Stage3dAssetKind = Stage3dPresetKind | 'motion'

export interface Stage3dLibraryGroup {
  key: string
  label: string
  count: number
}

export interface Stage3dLibraryItem {
  id: string
  kind: Stage3dAssetKind
  order: number
  name: string
  nameEn: string
  desc: string
  group: string
  groupKey: string
  /** 条目 id 拼进取文件端点；物体类无模型正文，只给封面 */
  model: string | null
  cover: string | null
  bytes: number | null
  coverBytes: number | null
  durationSec: number | null
  heightM: number | null
  bones: number | null
  bonesDriven: number | null
  bonesUnbound: number | null
}

export interface Stage3dLibraryStatus {
  dir: string
  ready: boolean
  reason: string | null
  preparedAt: string | null
  itemCount: number
  counts: Record<string, number>
  groups: Record<string, Stage3dLibraryGroup[]>
}

export interface Stage3dLibraryItems {
  ready: boolean
  reason: string | null
  total: number
  limit: number
  offset: number
  items: Stage3dLibraryItem[]
}

export interface Stage3dCamera {
  id: string
  name: string
  position: Stage3dVec3
  lookAt: Stage3dVec3
  fov: number
  /** 画面倾斜角（度，绕视线轴旋转）：0 = 水平 */
  roll: number
  /** 是否锁定：锁定机位不挂变换 gizmo，也不能在视口直接点选 */
  locked: boolean
}

export interface Stage3dDoc {
  version: 1
  environment: {
    background: string
    ground: { visible: boolean; color: string; grid: boolean; opacity: number }
    lighting: Stage3dLight[]
    /** 画面曝光倍率（线性色调映射）：1 = 原始亮度 */
    exposure: number
  }
  actors: Stage3dActor[]
  cameras: Stage3dCamera[]
  activeCameraId: string | null
}

export interface Stage3dStageView {
  id: number
  projectId: number
  name: string
  doc: Stage3dDoc
  coverAssetId: number | null
  actorCount: number
  cameraCount: number
  activeCameraId: string | null
  createdAt: number
  updatedAt: number
}

export interface Stage3dRenderResult {
  asset: {
    id: number
    projectId: number
    kind: string
    purpose: string | null
    name: string
    mime: string | null
    ext: string | null
    fileSize: number | null
    width: number | null
    height: number | null
    params: Record<string, unknown> | null
    urls: { file: string; thumb: string | null }
  }
  stage: Stage3dStageView
}

export interface Stage3dModelAsset {
  id: number
  projectId: number
  kind: string
  purpose: string | null
  name: string
  ext: string | null
  fileSize: number | null
  /** 导入角色时写入的量测回执：{ modelKind, heightM, detectedM, bones }；GLB 上传为 null */
  params: Record<string, unknown> | null
  urls: { file: string; thumb: string | null }
}
