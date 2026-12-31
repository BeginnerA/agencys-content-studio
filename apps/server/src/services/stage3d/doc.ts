/**
 * 3D 导演台舞台文档（doc）的版本化契约与默认值。
 * 舞台是一份项目内的三维场景：环境（背景 / 地面 / 灯光）、角色实例（预设素材库条目 / 上传模型 / 内置人台）、机位；
 * 全量在本文件做 Zod 校验，服务端拒收任何非法结构（字段缺失、取值越界、id 重复、悬空机位引用）。
 */
import { z } from 'zod'

export const STAGE3D_DOC_VERSION = 1 as const

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

const hexColor = z.string().regex(HEX_COLOR, '颜色需为 #rrggbb')
const vec3 = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()])
const positiveId = z.number().int().positive()

const lightSchema = z.strictObject({
  type: z.enum(['ambient', 'directional', 'point']),
  color: hexColor,
  intensity: z.number().finite().min(0).max(20),
  position: vec3.optional(),
  /** 方向光是否投射阴影：旧文档缺省按开启处理 */
  shadow: z.boolean().default(true),
})

const groundSchema = z.strictObject({
  visible: z.boolean(),
  color: hexColor,
  grid: z.boolean(),
  /** 地面不透明度（%）：100 = 不透明，低于 100 透出背景色 */
  opacity: z.number().finite().min(0).max(100).default(100),
})

const environmentSchema = z.strictObject({
  background: hexColor,
  ground: groundSchema,
  lighting: z.array(lightSchema).max(12),
  /** 画面曝光倍率（线性色调映射）：1 = 原始亮度 */
  exposure: z.number().finite().min(0).max(3).default(1),
})

const transformSchema = z.strictObject({
  position: vec3,
  rotation: vec3,
  scale: vec3,
})

const poseAngle = z
  .number()
  .finite()
  .min(-180)
  .max(180)
const poseTriple = z.tuple([poseAngle, poseAngle, poseAngle]).default([0, 0, 0])
const poseAdjustSchema = z.strictObject({
  body: poseTriple,
  torso: poseTriple,
  head: poseTriple,
  armL: poseTriple,
  armR: poseTriple,
  legL: poseTriple,
  legR: poseTriple,
})
const defaultPoseAdjust = (): z.infer<typeof poseAdjustSchema> => ({
  body: [0, 0, 0],
  torso: [0, 0, 0],
  head: [0, 0, 0],
  armL: [0, 0, 0],
  armR: [0, 0, 0],
  legL: [0, 0, 0],
  legR: [0, 0, 0],
})

const actorSchema = z.strictObject({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(80),
  modelAssetId: positiveId.nullable(),
  /** modelAssetId 指向的正文格式：fbx = 导入的 Mixamo 骨架角色（按骨架装载、可施加动作），glb = 上传模型 */
  modelKind: z.enum(['glb', 'fbx']).default('glb'),
  entityId: positiveId.nullable(),
  transform: transformSchema,
  pose: z.enum(['stand', 'custom']),
  color: hexColor,
  /** 角色不透明度（%）：100 = 完全不透明 */
  opacity: z.number().finite().min(0).max(100).default(100),
  /** 场景内是否可见：隐藏只影响视口与出图，保留文档数据 */
  visible: z.boolean().default(true),
  /** 是否锁定：锁定对象不挂变换 gizmo，也不能在视口直接点选 */
  locked: z.boolean().default(false),
  /** 预设素材库条目 id（角色体型 / 几何体 / 简模道具）；null = 内置人台或用户上传模型 */
  presetRef: z.string().min(1).max(64).nullable().default(null),
  /** presetRef 属于哪一类，决定按骨架加载还是程序化建模 */
  presetKind: z.enum(['character', 'primitive', 'prop']).nullable().default(null),
  /** 施加到该角色的动作条目 id：动作 clip 只认预设角色的骨架，故必须与 character 型 presetRef 同现 */
  motionRef: z.string().min(1).max(64).nullable().default(null),
  /** 动作播放头位置（秒）：保存舞台时定格在哪一帧，null = 取首帧 */
  motionTime: z.number().finite().min(0).max(600).nullable().default(null),
  /** 姿势微调（度）：七组身体部位各三轴 [前后倾, 转身, 侧倾]，全部 0 = 不调整 */
  poseAdjust: poseAdjustSchema.default(() => defaultPoseAdjust()),
})

const cameraSchema = z.strictObject({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(80),
  position: vec3,
  lookAt: vec3,
  fov: z.number().finite().min(15).max(110),
  /** 画面倾斜角（度，绕视线方向旋转）：0 = 水平，荷兰角预设为 15；旧文档缺省即 0 */
  roll: z.number().finite().min(-180).max(180).default(0),
  /** 是否锁定：锁定机位不挂变换 gizmo，也不能在视口直接点选 */
  locked: z.boolean().default(false),
})

const docSchema = z
  .strictObject({
    version: z.literal(STAGE3D_DOC_VERSION),
    environment: environmentSchema,
    actors: z.array(actorSchema).max(64),
    // 机位可以为空：新建舞台是一张空场景，机位由用户自己加（拍照与运镜在编辑器侧按需拒绝）
    cameras: z.array(cameraSchema).max(16),
    activeCameraId: z.string().min(1).max(64).nullable(),
  })
  .superRefine((doc, ctx) => {
    const actorIds = new Set<string>()
    doc.actors.forEach((a, i) => {
      if (actorIds.has(a.id)) ctx.addIssue({ code: 'custom', path: ['actors', i, 'id'], message: `角色 id 重复: ${a.id}` })
      actorIds.add(a.id)
      // 动作 clip 的轨道名对着 Mixamo 骨架（预设角色 / 导入的 FBX 角色），挂在内置人台 / GLB / 物体上绑不出任何骨骼
      const mixamoRig = a.presetKind === 'character' || a.modelKind === 'fbx'
      if (a.motionRef !== null && !mixamoRig) {
        ctx.addIssue({ code: 'custom', path: ['actors', i, 'motionRef'], message: `动作只能施加到 Mixamo 骨架角色（预设角色或导入的 FBX）：${a.id}` })
      }
      // fbx 是「正文在 modelAssetId 上」的装载声明，没有资产可指就没有骨架可绑
      if (a.modelKind === 'fbx' && a.modelAssetId === null) {
        ctx.addIssue({ code: 'custom', path: ['actors', i, 'modelKind'], message: `modelKind=fbx 需要同时给出 modelAssetId：${a.id}` })
      }
    })
    const cameraIds = new Set<string>()
    doc.cameras.forEach((c, i) => {
      if (cameraIds.has(c.id)) ctx.addIssue({ code: 'custom', path: ['cameras', i, 'id'], message: `机位 id 重复: ${c.id}` })
      cameraIds.add(c.id)
    })
    if (doc.activeCameraId !== null && !cameraIds.has(doc.activeCameraId)) {
      ctx.addIssue({ code: 'custom', path: ['activeCameraId'], message: `activeCameraId 指向不存在的机位: ${doc.activeCameraId}` })
    }
  })

export type Stage3dLight = z.infer<typeof lightSchema>
export type Stage3dActor = z.infer<typeof actorSchema>
export type Stage3dCamera = z.infer<typeof cameraSchema>
export type Stage3dDoc = z.infer<typeof docSchema>

export class Stage3dDocError extends Error {
  constructor(public readonly issues: string[]) {
    super(`舞台文档非法: ${issues.join('；')}`)
    this.name = 'Stage3dDocError'
  }
}

export interface Stage3dDocParseResult {
  ok: boolean
  doc: Stage3dDoc | null
  issues: string[]
}

/** 校验任意输入是否为合法舞台文档；不抛错，供路由与探针直接读判据 */
export function parseStage3dDoc(raw: unknown): Stage3dDocParseResult {
  const r = docSchema.safeParse(raw)
  if (r.success) return { ok: true, doc: r.data, issues: [] }
  const issues = r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
  return { ok: false, doc: null, issues }
}

/** 解析并要求合法，非法抛 Stage3dDocError（服务层唯一入口） */
export function requireStage3dDoc(raw: unknown): Stage3dDoc {
  const r = parseStage3dDoc(raw)
  if (!r.doc) throw new Stage3dDocError(r.issues)
  return r.doc
}

/**
 * 新舞台的默认文档：只给环境——即梦「影棚」预设（背景/地面色 + 主光·补光·轮廓光，
 * 灯光位置由实测水平角度/仰角换算）。角色、物体、机位一律不预置，场景内容由用户自行添加。
 */
export function defaultStage3dDoc(): Stage3dDoc {
  return {
    version: STAGE3D_DOC_VERSION,
    environment: {
      background: '#171717',
      ground: { visible: true, color: '#242424', grid: true, opacity: 50 },
      lighting: [
        { type: 'directional', color: '#ffffff', intensity: 3.4, position: [-3.519, 7.771, 5.217], shadow: true },
        { type: 'ambient', color: '#ffffff', intensity: 2.1, shadow: true },
        { type: 'directional', color: '#ffffff', intensity: 1.1, position: [4.843, 5, -7.18], shadow: true },
      ],
      exposure: 1.05,
    },
    actors: [],
    cameras: [],
    activeCameraId: null,
  }
}
