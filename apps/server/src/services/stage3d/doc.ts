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
})

const groundSchema = z.strictObject({
  visible: z.boolean(),
  color: hexColor,
  grid: z.boolean(),
})

const environmentSchema = z.strictObject({
  background: hexColor,
  ground: groundSchema,
  lighting: z.array(lightSchema).max(12),
})

const transformSchema = z.strictObject({
  position: vec3,
  rotation: vec3,
  scale: vec3,
})

const actorSchema = z.strictObject({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(80),
  modelAssetId: positiveId.nullable(),
  entityId: positiveId.nullable(),
  transform: transformSchema,
  pose: z.enum(['stand', 'custom']),
  color: hexColor,
  /** 预设素材库条目 id（角色体型 / 几何体 / 简模道具）；null = 内置人台或用户上传模型 */
  presetRef: z.string().min(1).max(64).nullable().default(null),
  /** presetRef 属于哪一类，决定按骨架加载还是程序化建模 */
  presetKind: z.enum(['character', 'primitive', 'prop']).nullable().default(null),
  /** 施加到该角色的动作条目 id：动作 clip 只认预设角色的骨架，故必须与 character 型 presetRef 同现 */
  motionRef: z.string().min(1).max(64).nullable().default(null),
  /** 动作播放头位置（秒）：保存舞台时定格在哪一帧，null = 取首帧 */
  motionTime: z.number().finite().min(0).max(600).nullable().default(null),
})

const cameraSchema = z.strictObject({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(80),
  position: vec3,
  lookAt: vec3,
  fov: z.number().finite().min(10).max(120),
})

const docSchema = z
  .strictObject({
    version: z.literal(STAGE3D_DOC_VERSION),
    environment: environmentSchema,
    actors: z.array(actorSchema).max(64),
    cameras: z.array(cameraSchema).min(1).max(16),
    activeCameraId: z.string().min(1).max(64).nullable(),
  })
  .superRefine((doc, ctx) => {
    const actorIds = new Set<string>()
    doc.actors.forEach((a, i) => {
      if (actorIds.has(a.id)) ctx.addIssue({ code: 'custom', path: ['actors', i, 'id'], message: `角色 id 重复: ${a.id}` })
      actorIds.add(a.id)
      // 动作 clip 的轨道名对着预设角色的骨架，挂在内置人台 / 上传模型 / 物体上绑不出任何骨骼
      if (a.motionRef !== null && a.presetKind !== 'character') {
        ctx.addIssue({ code: 'custom', path: ['actors', i, 'motionRef'], message: `动作只能施加到预设角色（presetKind=character）：${a.id}` })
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

/** 新舞台的默认文档：一盏环境光 + 一盏方向光、一个内置人台、一个默认机位 */
export function defaultStage3dDoc(): Stage3dDoc {
  return {
    version: STAGE3D_DOC_VERSION,
    environment: {
      background: '#1b1f2a',
      ground: { visible: true, color: '#2a2f3a', grid: true },
      lighting: [
        { type: 'ambient', color: '#ffffff', intensity: 0.6 },
        { type: 'directional', color: '#ffffff', intensity: 1.8, position: [4, 6, 5] },
      ],
    },
    actors: [
      {
        id: 'actor-1',
        name: '角色 1',
        modelAssetId: null,
        entityId: null,
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
        pose: 'stand',
        color: '#8b5cf6',
        presetRef: null,
        presetKind: null,
        motionRef: null,
        motionTime: null,
      },
    ],
    cameras: [{ id: 'camera-1', name: '机位 1', position: [3, 1.8, 5], lookAt: [0, 1, 0], fov: 45 }],
    activeCameraId: 'camera-1',
  }
}
