/**
 * 导演台 Agent 工具执行体：一律读取最新舞台文档、在副本上修改、经既有舞台服务（updateStage）落库校验，
 * 不绕开文档契约；每次写操作回执 changed=true，由前端据工具事件重新拉取舞台文档同步视口。
 * 工具失败返回 { ok:false, error:{ code, message } } 交给模型自行改道。
 */
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { assets } from '../../db/schema'
import { parseJsonColumn } from '../json-column'
import { getStage, updateStage } from '../stage3d'
import { parseStage3dDoc, type Stage3dActor, type Stage3dCamera, type Stage3dDoc, type Stage3dLight } from '../stage3d/doc'
import { findStage3dLibraryItem, listStage3dItems, STAGE3D_ASSET_KINDS, type Stage3dLibraryItem } from '../stage3d/library'
import { buildStage3dAgentSnapshot, clipText, listStage3dProjectModels } from './snapshot'
import { STAGE3D_AGENT_TOOL_NAMES } from './tools'

export interface Stage3dToolContext {
  stageId: number
  projectId: number
  isCancelled?: () => boolean
}

export interface Stage3dToolFailure {
  ok: false
  error: { code: string; message: string }
}

export interface Stage3dToolSuccess {
  ok: true
  changed?: boolean
  [key: string]: unknown
}

export type Stage3dToolResult = Stage3dToolSuccess | Stage3dToolFailure

function failTool(code: string, message: string): Stage3dToolFailure {
  return { ok: false, error: { code, message } }
}

/** 工具参数不合法：dispatcher 统一转成 bad_arguments 回执 */
class ToolArgError extends Error {}

const MAX_ACTORS = 64
const MAX_CAMERAS = 16
const MAX_LIGHTS = 12

/** 新建内置角色 / 物件的默认取色轮盘（与编辑器新建角色同序） */
const ACTOR_COLORS = ['#8b5cf6', '#22c55e', '#f59e0b', '#38bdf8', '#f472b6', '#f97316']

const POSE_GROUPS = ['body', 'torso', 'head', 'armL', 'armR', 'legL', 'legR'] as const

const LIGHT_TYPES = ['ambient', 'directional', 'point'] as const
type LightType = (typeof LIGHT_TYPES)[number]
const LIGHT_DEFAULT_INTENSITY: Record<LightType, number> = { ambient: 0.6, directional: 1.5, point: 10 }

function emptyPoseAdjust(): Stage3dActor['poseAdjust'] {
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

function cloneDoc(doc: Stage3dDoc): Stage3dDoc {
  return JSON.parse(JSON.stringify(doc)) as Stage3dDoc
}

function requireString(value: unknown, label: string, max = 80): string {
  if (typeof value !== 'string' || !value.trim()) throw new ToolArgError(`${label} 需为非空字符串`)
  const s = value.trim()
  if (s.length > max) throw new ToolArgError(`${label} 不得超过 ${max} 字符`)
  return s
}

function requireVec3(value: unknown, label: string): [number, number, number] {
  if (!Array.isArray(value) || value.length !== 3) throw new ToolArgError(`${label} 需为 [x, y, z] 三个数字`)
  const arr = value.map(Number)
  if (arr.some((n) => !Number.isFinite(n))) throw new ToolArgError(`${label} 的三个分量都需为有限数字`)
  return [arr[0]!, arr[1]!, arr[2]!]
}

function requireColor(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value)) throw new ToolArgError(`${label} 需为 #rrggbb 颜色`)
  return value
}

function requireNumberIn(value: unknown, label: string, min: number, max: number): number {
  const n = Number(value)
  if (!Number.isFinite(n) || n < min || n > max) throw new ToolArgError(`${label} 需为 ${min} 到 ${max} 之间的数字`)
  return n
}

function requireBool(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new ToolArgError(`${label} 需为布尔值`)
  return value
}

function requireInt(value: unknown, label: string): number {
  const n = Number(value)
  if (!Number.isInteger(n)) throw new ToolArgError(`${label} 需为整数`)
  return n
}

function parsePose(value: unknown): Stage3dActor['pose'] {
  if (value !== 'stand' && value !== 'custom') throw new ToolArgError('pose 需为 stand 或 custom')
  return value
}

function parseLightType(value: unknown, label: string): LightType {
  if (typeof value !== 'string' || !(LIGHT_TYPES as readonly string[]).includes(value)) {
    throw new ToolArgError(`${label} 需为 ${LIGHT_TYPES.join(' / ')} 之一`)
  }
  return value as LightType
}

function buildLight(type: LightType, fields: { color?: unknown; intensity?: unknown; position?: unknown; shadow?: unknown }, label: string): Stage3dLight {
  const color = fields.color === undefined ? '#ffffff' : requireColor(fields.color, `${label}.color`)
  const intensity = fields.intensity === undefined ? LIGHT_DEFAULT_INTENSITY[type] : requireNumberIn(fields.intensity, `${label}.intensity`, 0, 20)
  const shadow = fields.shadow === undefined ? true : requireBool(fields.shadow, `${label}.shadow`)
  let position: [number, number, number] | undefined
  if (fields.position !== undefined) position = requireVec3(fields.position, `${label}.position`)
  else if (type !== 'ambient') position = [3, 5, 4]
  return position ? { type, color, intensity, shadow, position } : { type, color, intensity, shadow }
}

function uniqueActorId(doc: Stage3dDoc): string {
  const taken = new Set(doc.actors.map((a) => a.id))
  for (let n = 1; ; n += 1) {
    const id = `actor-${Date.now().toString(36)}-${n}`
    if (!taken.has(id)) return id
  }
}

function uniqueCameraId(doc: Stage3dDoc): string {
  const taken = new Set(doc.cameras.map((c) => c.id))
  for (let n = 1; ; n += 1) {
    const id = `camera-${Date.now().toString(36)}-${n}`
    if (!taken.has(id)) return id
  }
}

function uniqueName(taken: Set<string>, base: string): string {
  if (!taken.has(base)) return base
  for (let n = 2; ; n += 1) {
    const name = `${base} ${n}`.slice(0, 80)
    if (!taken.has(name)) return name
  }
}

async function commitDoc(ctx: Stage3dToolContext, doc: Stage3dDoc): Promise<Stage3dToolFailure | null> {
  const parsed = parseStage3dDoc(doc)
  if (!parsed.ok || !parsed.doc) return failTool('invalid_doc', `舞台文档校验失败：${parsed.issues.join('；')}`)
  const updated = await updateStage(ctx.stageId, { doc: parsed.doc })
  if (!updated) return failTool('not_found', '舞台不存在或已删除')
  return null
}

async function findProjectModelAsset(projectId: number, assetId: number): Promise<{ id: number; name: string; purpose: string | null; params: string | null } | null> {
  const [row] = await db
    .select({ id: assets.id, name: assets.name, purpose: assets.purpose, params: assets.params })
    .from(assets)
    .where(and(eq(assets.id, assetId), eq(assets.projectId, projectId), eq(assets.kind, 'model'), isNull(assets.deletedAt)))
    .limit(1)
  return row ?? null
}

/** 导入角色放置比例：期望身高 ÷ 正文原始身高；量测缺失或不成数按 1 放 */
function characterScaleOf(params: Record<string, unknown>): number {
  const height = Number(params['heightM'])
  const detected = Number(params['detectedM'])
  if (!Number.isFinite(height) || !Number.isFinite(detected) || height <= 0 || detected <= 0) return 1
  return Math.round((height / detected) * 1000) / 1000
}

// ---------- 只读工具 ----------

async function getStageStateAction(ctx: Stage3dToolContext): Promise<Stage3dToolResult> {
  const snapshot = await buildStage3dAgentSnapshot(ctx.stageId)
  if (!snapshot) return failTool('not_found', '舞台不存在或已删除')
  return { ok: true, ...snapshot }
}

async function listLibraryItemsAction(args: Record<string, unknown>): Promise<Stage3dToolResult> {
  const kind = args['kind']
  if (typeof kind !== 'string' || !(STAGE3D_ASSET_KINDS as readonly string[]).includes(kind)) {
    throw new ToolArgError(`kind 需为 ${STAGE3D_ASSET_KINDS.join(' / ')} 之一`)
  }
  const group = typeof args['group'] === 'string' && args['group'].trim() ? args['group'].trim() : undefined
  const q = typeof args['q'] === 'string' && args['q'].trim() ? args['q'].trim() : undefined
  const rawLimit = args['limit'] === undefined || args['limit'] === null ? 30 : Number(args['limit'])
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100) throw new ToolArgError('limit 需为 1-100 的整数')
  const list = listStage3dItems({ kind, ...(group ? { group } : {}), ...(q ? { q } : {}), limit: String(rawLimit) })
  return {
    ok: true,
    ready: list.readiness.ready,
    reason: list.readiness.reason,
    total: list.total,
    groups: list.readiness.groups[kind] ?? [],
    items: list.items.map((it) => ({
      id: it.id,
      kind: it.kind,
      name: it.name,
      nameEn: it.nameEn,
      desc: clipText(it.desc, 200),
      group: it.group,
      groupKey: it.groupKey,
      heightM: it.heightM,
      durationSec: it.durationSec,
    })),
    ...(list.readiness.ready ? {} : { hint: '预设素材库未就绪，无法按 preset_id 放置；可改用项目模型（list_project_models）或内置人台' }),
  }
}

async function listProjectModelsAction(ctx: Stage3dToolContext): Promise<Stage3dToolResult> {
  const models = await listStage3dProjectModels(ctx.projectId)
  return { ok: true, models }
}

// ---------- 角色工具 ----------

async function addActorAction(ctx: Stage3dToolContext, args: Record<string, unknown>): Promise<Stage3dToolResult> {
  const presetRaw = args['preset_id']
  if (presetRaw !== undefined && presetRaw !== null && typeof presetRaw !== 'string') throw new ToolArgError('preset_id 需为字符串')
  const presetId = typeof presetRaw === 'string' && presetRaw.trim() ? presetRaw.trim() : null
  let modelAssetId: number | null = null
  if (args['model_asset_id'] !== undefined && args['model_asset_id'] !== null) {
    const n = Number(args['model_asset_id'])
    if (!Number.isInteger(n) || n <= 0) throw new ToolArgError('model_asset_id 需为正整数')
    modelAssetId = n
  }
  if (presetId && modelAssetId) throw new ToolArgError('preset_id 与 model_asset_id 只能二选一，都不给则是内置人台')

  let presetItem: Stage3dLibraryItem | null = null
  if (presetId) {
    presetItem = findStage3dLibraryItem(presetId)
    if (!presetItem) throw new ToolArgError(`预设素材库里没有条目「${presetId}」，请先用 list_library_items 查询`)
    if (presetItem.kind === 'motion') throw new ToolArgError('动作条目不能作为角色放置：请把动作 id 填进 motion_ref 施加到角色')
  }
  let modelRow: { id: number; name: string; purpose: string | null; params: string | null } | null = null
  if (modelAssetId) {
    modelRow = await findProjectModelAsset(ctx.projectId, modelAssetId)
    if (!modelRow) throw new ToolArgError(`模型资产 #${modelAssetId} 不存在或不属于本项目（先用 list_project_models 查）`)
  }

  const stage = await getStage(ctx.stageId)
  if (!stage) return failTool('not_found', '舞台不存在或已删除')
  const doc = cloneDoc(stage.doc)
  if (doc.actors.length >= MAX_ACTORS) return failTool('limit', `角色数量已达上限（${MAX_ACTORS}）`)

  const modelParams = modelRow ? parseJsonColumn<Record<string, unknown>>(modelRow.params, {}) : {}
  const isFbx = !!modelRow && (modelRow.purpose === 'stage3d_character' || modelParams['modelKind'] === 'fbx')
  const modelKind: Stage3dActor['modelKind'] = isFbx ? 'fbx' : 'glb'

  const position = args['position'] !== undefined ? requireVec3(args['position'], 'position') : ([doc.actors.length * 0.9, 0, 0] as [number, number, number])
  const rotation = args['rotation'] !== undefined ? requireVec3(args['rotation'], 'rotation') : ([0, 0, 0] as [number, number, number])
  let scale: [number, number, number]
  if (args['scale'] !== undefined) {
    scale = requireVec3(args['scale'], 'scale')
  } else if (modelRow) {
    const k = isFbx ? characterScaleOf(modelParams) : 1
    scale = [k, k, k]
  } else {
    scale = [1, 1, 1]
  }

  const rawName = typeof args['name'] === 'string' && args['name'].trim() ? args['name'].trim() : ''
  const fallbackName = presetItem ? presetItem.name : modelRow ? modelRow.name.replace(/\.(glb|fbx)$/i, '') : `角色 ${doc.actors.length + 1}`
  const name = (rawName || fallbackName || '角色').slice(0, 80)

  const color = args['color'] !== undefined ? requireColor(args['color'], 'color') : ACTOR_COLORS[doc.actors.length % ACTOR_COLORS.length]!
  const opacity = args['opacity'] !== undefined ? requireNumberIn(args['opacity'], 'opacity', 0, 100) : 100
  const visible = args['visible'] !== undefined ? requireBool(args['visible'], 'visible') : true
  const locked = args['locked'] !== undefined ? requireBool(args['locked'], 'locked') : false
  const pose = args['pose'] !== undefined ? parsePose(args['pose']) : 'stand'

  let motionRef: string | null = null
  if (args['motion_ref'] !== undefined && args['motion_ref'] !== null && args['motion_ref'] !== '') {
    if (typeof args['motion_ref'] !== 'string') throw new ToolArgError('motion_ref 需为字符串')
    motionRef = args['motion_ref'].trim() || null
  }
  const rigOk = presetItem?.kind === 'character' || modelKind === 'fbx'
  if (motionRef && !rigOk) throw new ToolArgError('动作只能施加到 Mixamo 骨架角色（预设 character 角色或导入的 FBX 角色）')
  if (args['motion_time'] !== undefined && !motionRef) throw new ToolArgError('未指定 motion_ref 时不能设置 motion_time')
  const motionTime = motionRef ? (args['motion_time'] !== undefined ? requireNumberIn(args['motion_time'], 'motion_time', 0, 600) : 0) : null

  const actor: Stage3dActor = {
    id: uniqueActorId(doc),
    name,
    modelAssetId: modelRow?.id ?? null,
    modelKind,
    entityId: null,
    transform: { position, rotation, scale },
    pose,
    color,
    opacity,
    visible,
    locked,
    presetRef: presetItem?.id ?? null,
    presetKind: presetItem && presetItem.kind !== 'motion' ? presetItem.kind : null,
    motionRef,
    motionTime,
    poseAdjust: emptyPoseAdjust(),
  }
  doc.actors.push(actor)
  const err = await commitDoc(ctx, doc)
  if (err) return err
  return {
    ok: true,
    changed: true,
    actor_id: actor.id,
    name: actor.name,
    source: presetItem ? 'preset' : modelRow ? 'model' : 'mannequin',
    actors: doc.actors.length,
  }
}

async function updateActorAction(ctx: Stage3dToolContext, args: Record<string, unknown>): Promise<Stage3dToolResult> {
  const actorId = requireString(args['actor_id'], 'actor_id', 64)
  const stage = await getStage(ctx.stageId)
  if (!stage) return failTool('not_found', '舞台不存在或已删除')
  const doc = cloneDoc(stage.doc)
  const actor = doc.actors.find((a) => a.id === actorId)
  if (!actor) throw new ToolArgError(`角色「${actorId}」不存在`)
  const updated: string[] = []

  if (args['name'] !== undefined) {
    actor.name = requireString(args['name'], 'name', 80)
    updated.push('name')
  }
  if (args['position'] !== undefined) {
    actor.transform.position = requireVec3(args['position'], 'position')
    updated.push('position')
  }
  if (args['rotation'] !== undefined) {
    actor.transform.rotation = requireVec3(args['rotation'], 'rotation')
    updated.push('rotation')
  }
  if (args['scale'] !== undefined) {
    actor.transform.scale = requireVec3(args['scale'], 'scale')
    updated.push('scale')
  }
  if (args['color'] !== undefined) {
    actor.color = requireColor(args['color'], 'color')
    updated.push('color')
  }
  if (args['opacity'] !== undefined) {
    actor.opacity = requireNumberIn(args['opacity'], 'opacity', 0, 100)
    updated.push('opacity')
  }
  if (args['visible'] !== undefined) {
    actor.visible = requireBool(args['visible'], 'visible')
    updated.push('visible')
  }
  if (args['locked'] !== undefined) {
    actor.locked = requireBool(args['locked'], 'locked')
    updated.push('locked')
  }
  if (args['pose'] !== undefined) {
    actor.pose = parsePose(args['pose'])
    updated.push('pose')
  }

  let motionTouched = false
  if ('motion_ref' in args && args['motion_ref'] !== undefined) {
    const raw = args['motion_ref']
    motionTouched = true
    if (raw === null || raw === '') {
      actor.motionRef = null
      actor.motionTime = null
    } else {
      if (typeof raw !== 'string') throw new ToolArgError('motion_ref 需为字符串或 null')
      const rigOk = actor.presetKind === 'character' || actor.modelKind === 'fbx'
      if (!rigOk) throw new ToolArgError('动作只能施加到 Mixamo 骨架角色（预设 character 角色或导入的 FBX 角色）')
      actor.motionRef = raw.trim()
      if (!actor.motionRef) throw new ToolArgError('motion_ref 不能为空白字符串（清除动作请传 null）')
      actor.motionTime = args['motion_time'] !== undefined ? requireNumberIn(args['motion_time'], 'motion_time', 0, 600) : 0
    }
    updated.push('motion_ref')
  }
  if (args['motion_time'] !== undefined && !motionTouched) {
    if (!actor.motionRef) throw new ToolArgError('角色当前没有动作，不能设置 motion_time（先设 motion_ref）')
    actor.motionTime = requireNumberIn(args['motion_time'], 'motion_time', 0, 600)
    updated.push('motion_time')
  }

  if (args['reset_pose_adjust'] !== undefined) {
    if (requireBool(args['reset_pose_adjust'], 'reset_pose_adjust')) {
      actor.poseAdjust = emptyPoseAdjust()
      updated.push('pose_adjust')
    }
  }
  if (args['pose_adjust'] !== undefined) {
    const raw = args['pose_adjust']
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ToolArgError('pose_adjust 需为对象')
    const obj = raw as Record<string, unknown>
    const keys = Object.keys(obj)
    if (keys.length === 0) throw new ToolArgError('pose_adjust 至少给一个身体部位分组')
    for (const key of keys) {
      if (!(POSE_GROUPS as readonly string[]).includes(key)) {
        throw new ToolArgError(`pose_adjust 未知分组「${key}」，可选 ${POSE_GROUPS.join(' / ')}`)
      }
    }
    for (const key of POSE_GROUPS) {
      if (obj[key] === undefined) continue
      const rawVec = obj[key]
      if (!Array.isArray(rawVec) || rawVec.length !== 3) throw new ToolArgError(`pose_adjust.${key} 需为三个角度 [前后倾, 转身, 侧倾]`)
      const vals = rawVec.map(Number)
      if (vals.some((n) => !Number.isFinite(n) || n < -180 || n > 180)) throw new ToolArgError(`pose_adjust.${key} 的三个角度都需在 -180 到 180 之间`)
      const vec: [number, number, number] = [vals[0]!, vals[1]!, vals[2]!]
      actor.poseAdjust[key] = vec
    }
    updated.push('pose_adjust')
  }

  if (updated.length === 0) throw new ToolArgError('没有可修改的字段')
  const err = await commitDoc(ctx, doc)
  if (err) return err
  return { ok: true, changed: true, actor_id: actorId, updated }
}

async function removeActorAction(ctx: Stage3dToolContext, args: Record<string, unknown>): Promise<Stage3dToolResult> {
  const actorId = requireString(args['actor_id'], 'actor_id', 64)
  const stage = await getStage(ctx.stageId)
  if (!stage) return failTool('not_found', '舞台不存在或已删除')
  const doc = cloneDoc(stage.doc)
  const index = doc.actors.findIndex((a) => a.id === actorId)
  if (index < 0) throw new ToolArgError(`角色「${actorId}」不存在`)
  doc.actors.splice(index, 1)
  const err = await commitDoc(ctx, doc)
  if (err) return err
  return { ok: true, changed: true, actor_id: actorId, actors: doc.actors.length }
}

// ---------- 机位工具 ----------

async function addCameraAction(ctx: Stage3dToolContext, args: Record<string, unknown>): Promise<Stage3dToolResult> {
  const position = requireVec3(args['position'], 'position')
  const lookAt = requireVec3(args['look_at'], 'look_at')
  const fov = args['fov'] !== undefined ? requireNumberIn(args['fov'], 'fov', 15, 110) : 45
  const roll = args['roll'] !== undefined ? requireNumberIn(args['roll'], 'roll', -180, 180) : 0
  const makeActive = args['make_active'] === undefined ? true : requireBool(args['make_active'], 'make_active')
  const stage = await getStage(ctx.stageId)
  if (!stage) return failTool('not_found', '舞台不存在或已删除')
  const doc = cloneDoc(stage.doc)
  if (doc.cameras.length >= MAX_CAMERAS) return failTool('limit', `机位数量已达上限（${MAX_CAMERAS}）`)
  const taken = new Set(doc.cameras.map((c) => c.name))
  const rawName = typeof args['name'] === 'string' && args['name'].trim() ? args['name'].trim().slice(0, 80) : `机位 ${doc.cameras.length + 1}`
  const cam: Stage3dCamera = {
    id: uniqueCameraId(doc),
    name: uniqueName(taken, rawName),
    position,
    lookAt,
    fov,
    roll,
    locked: false,
  }
  doc.cameras.push(cam)
  if (makeActive || doc.activeCameraId === null) doc.activeCameraId = cam.id
  const err = await commitDoc(ctx, doc)
  if (err) return err
  return { ok: true, changed: true, camera_id: cam.id, name: cam.name, active: doc.activeCameraId === cam.id, cameras: doc.cameras.length }
}

async function updateCameraAction(ctx: Stage3dToolContext, args: Record<string, unknown>): Promise<Stage3dToolResult> {
  const cameraId = requireString(args['camera_id'], 'camera_id', 64)
  const stage = await getStage(ctx.stageId)
  if (!stage) return failTool('not_found', '舞台不存在或已删除')
  const doc = cloneDoc(stage.doc)
  const cam = doc.cameras.find((c) => c.id === cameraId)
  if (!cam) throw new ToolArgError(`机位「${cameraId}」不存在`)
  const updated: string[] = []
  if (args['name'] !== undefined) {
    cam.name = requireString(args['name'], 'name', 80)
    updated.push('name')
  }
  if (args['position'] !== undefined) {
    cam.position = requireVec3(args['position'], 'position')
    updated.push('position')
  }
  if (args['look_at'] !== undefined) {
    cam.lookAt = requireVec3(args['look_at'], 'look_at')
    updated.push('look_at')
  }
  if (args['fov'] !== undefined) {
    cam.fov = requireNumberIn(args['fov'], 'fov', 15, 110)
    updated.push('fov')
  }
  if (args['roll'] !== undefined) {
    cam.roll = requireNumberIn(args['roll'], 'roll', -180, 180)
    updated.push('roll')
  }
  if (args['locked'] !== undefined) {
    cam.locked = requireBool(args['locked'], 'locked')
    updated.push('locked')
  }
  if (updated.length === 0) throw new ToolArgError('没有可修改的字段')
  const err = await commitDoc(ctx, doc)
  if (err) return err
  return { ok: true, changed: true, camera_id: cameraId, updated }
}

async function removeCameraAction(ctx: Stage3dToolContext, args: Record<string, unknown>): Promise<Stage3dToolResult> {
  const cameraId = requireString(args['camera_id'], 'camera_id', 64)
  const stage = await getStage(ctx.stageId)
  if (!stage) return failTool('not_found', '舞台不存在或已删除')
  const doc = cloneDoc(stage.doc)
  const index = doc.cameras.findIndex((c) => c.id === cameraId)
  if (index < 0) throw new ToolArgError(`机位「${cameraId}」不存在`)
  doc.cameras.splice(index, 1)
  if (doc.activeCameraId === cameraId) doc.activeCameraId = doc.cameras[0]?.id ?? null
  const err = await commitDoc(ctx, doc)
  if (err) return err
  return { ok: true, changed: true, camera_id: cameraId, active_camera_id: doc.activeCameraId, cameras: doc.cameras.length }
}

async function setActiveCameraAction(ctx: Stage3dToolContext, args: Record<string, unknown>): Promise<Stage3dToolResult> {
  const cameraId = requireString(args['camera_id'], 'camera_id', 64)
  const stage = await getStage(ctx.stageId)
  if (!stage) return failTool('not_found', '舞台不存在或已删除')
  const doc = cloneDoc(stage.doc)
  if (!doc.cameras.some((c) => c.id === cameraId)) throw new ToolArgError(`机位「${cameraId}」不存在`)
  doc.activeCameraId = cameraId
  const err = await commitDoc(ctx, doc)
  if (err) return err
  return { ok: true, changed: true, active_camera_id: cameraId }
}

// ---------- 环境与灯光工具 ----------

async function setEnvironmentAction(ctx: Stage3dToolContext, args: Record<string, unknown>): Promise<Stage3dToolResult> {
  const stage = await getStage(ctx.stageId)
  if (!stage) return failTool('not_found', '舞台不存在或已删除')
  const doc = cloneDoc(stage.doc)
  const updated: string[] = []
  if (args['background'] !== undefined) {
    doc.environment.background = requireColor(args['background'], 'background')
    updated.push('background')
  }
  if (args['ground'] !== undefined) {
    const raw = args['ground']
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ToolArgError('ground 需为对象')
    const g = raw as Record<string, unknown>
    const allowed = ['visible', 'color', 'grid', 'opacity']
    for (const key of Object.keys(g)) {
      if (!allowed.includes(key)) throw new ToolArgError(`ground 不支持字段「${key}」，可选 ${allowed.join(' / ')}`)
    }
    if (g['visible'] !== undefined) doc.environment.ground.visible = requireBool(g['visible'], 'ground.visible')
    if (g['color'] !== undefined) doc.environment.ground.color = requireColor(g['color'], 'ground.color')
    if (g['grid'] !== undefined) doc.environment.ground.grid = requireBool(g['grid'], 'ground.grid')
    if (g['opacity'] !== undefined) doc.environment.ground.opacity = requireNumberIn(g['opacity'], 'ground.opacity', 0, 100)
    updated.push('ground')
  }
  if (args['exposure'] !== undefined) {
    doc.environment.exposure = requireNumberIn(args['exposure'], 'exposure', 0, 3)
    updated.push('exposure')
  }
  if (args['lighting'] !== undefined) {
    const raw = args['lighting']
    if (!Array.isArray(raw)) throw new ToolArgError('lighting 需为灯光数组')
    if (raw.length > MAX_LIGHTS) throw new ToolArgError(`灯光最多 ${MAX_LIGHTS} 盏`)
    doc.environment.lighting = raw.map((item, i) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new ToolArgError(`lighting[${i}] 需为对象`)
      const obj = item as Record<string, unknown>
      return buildLight(parseLightType(obj['type'], `lighting[${i}].type`), { color: obj['color'], intensity: obj['intensity'], position: obj['position'], shadow: obj['shadow'] }, `lighting[${i}]`)
    })
    updated.push('lighting')
  }
  if (updated.length === 0) throw new ToolArgError('没有可修改的字段')
  const err = await commitDoc(ctx, doc)
  if (err) return err
  return { ok: true, changed: true, updated }
}

async function addLightAction(ctx: Stage3dToolContext, args: Record<string, unknown>): Promise<Stage3dToolResult> {
  const type = parseLightType(args['type'], 'type')
  const stage = await getStage(ctx.stageId)
  if (!stage) return failTool('not_found', '舞台不存在或已删除')
  const doc = cloneDoc(stage.doc)
  if (doc.environment.lighting.length >= MAX_LIGHTS) return failTool('limit', `灯光数量已达上限（${MAX_LIGHTS}）`)
  const light = buildLight(type, { color: args['color'], intensity: args['intensity'], position: args['position'], shadow: args['shadow'] }, 'light')
  doc.environment.lighting.push(light)
  const err = await commitDoc(ctx, doc)
  if (err) return err
  return { ok: true, changed: true, index: doc.environment.lighting.length - 1, light }
}

async function updateLightAction(ctx: Stage3dToolContext, args: Record<string, unknown>): Promise<Stage3dToolResult> {
  const index = requireInt(args['index'], 'index')
  const stage = await getStage(ctx.stageId)
  if (!stage) return failTool('not_found', '舞台不存在或已删除')
  const doc = cloneDoc(stage.doc)
  const light = doc.environment.lighting[index]
  if (!light) {
    const total = doc.environment.lighting.length
    throw new ToolArgError(`灯光序号 ${index} 越界（当前共 ${total} 盏${total > 0 ? `，序号 0 到 ${total - 1}` : ''}）`)
  }
  const updated: string[] = []
  if (args['type'] !== undefined) {
    light.type = parseLightType(args['type'], 'type')
    updated.push('type')
  }
  if (args['color'] !== undefined) {
    light.color = requireColor(args['color'], 'color')
    updated.push('color')
  }
  if (args['intensity'] !== undefined) {
    light.intensity = requireNumberIn(args['intensity'], 'intensity', 0, 20)
    updated.push('intensity')
  }
  if (args['position'] !== undefined) {
    light.position = requireVec3(args['position'], 'position')
    updated.push('position')
  }
  if (args['shadow'] !== undefined) {
    light.shadow = requireBool(args['shadow'], 'shadow')
    updated.push('shadow')
  }
  if (updated.length === 0) throw new ToolArgError('没有可修改的字段')
  const err = await commitDoc(ctx, doc)
  if (err) return err
  return { ok: true, changed: true, index, updated }
}

async function removeLightAction(ctx: Stage3dToolContext, args: Record<string, unknown>): Promise<Stage3dToolResult> {
  const index = requireInt(args['index'], 'index')
  const stage = await getStage(ctx.stageId)
  if (!stage) return failTool('not_found', '舞台不存在或已删除')
  const doc = cloneDoc(stage.doc)
  if (index < 0 || index >= doc.environment.lighting.length) {
    throw new ToolArgError(`灯光序号 ${index} 越界（当前共 ${doc.environment.lighting.length} 盏）`)
  }
  doc.environment.lighting.splice(index, 1)
  const err = await commitDoc(ctx, doc)
  if (err) return err
  return { ok: true, changed: true, removed: index, lights: doc.environment.lighting.length }
}

export async function executeStage3dTool(ctx: Stage3dToolContext, name: string, rawArguments: unknown): Promise<Stage3dToolResult> {
  let args: Record<string, unknown> = {}
  if (typeof rawArguments === 'string' && rawArguments.trim()) {
    try {
      const parsed = JSON.parse(rawArguments) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return failTool('bad_arguments', '工具参数必须是 JSON 对象')
      }
      args = parsed as Record<string, unknown>
    } catch {
      return failTool('bad_arguments', `工具参数不是有效 JSON 对象：${rawArguments.slice(0, 200)}`)
    }
  } else if (rawArguments && typeof rawArguments === 'object' && !Array.isArray(rawArguments)) {
    args = rawArguments as Record<string, unknown>
  }
  if (!STAGE3D_AGENT_TOOL_NAMES.includes(name)) {
    return failTool('unknown_tool', `未知工具「${name}」；可用工具：${STAGE3D_AGENT_TOOL_NAMES.join(' / ')}`)
  }
  try {
    switch (name) {
      case 'get_stage_state':
        return await getStageStateAction(ctx)
      case 'list_library_items':
        return await listLibraryItemsAction(args)
      case 'list_project_models':
        return await listProjectModelsAction(ctx)
      case 'add_actor':
        return await addActorAction(ctx, args)
      case 'update_actor':
        return await updateActorAction(ctx, args)
      case 'remove_actor':
        return await removeActorAction(ctx, args)
      case 'add_camera':
        return await addCameraAction(ctx, args)
      case 'update_camera':
        return await updateCameraAction(ctx, args)
      case 'remove_camera':
        return await removeCameraAction(ctx, args)
      case 'set_active_camera':
        return await setActiveCameraAction(ctx, args)
      case 'set_environment':
        return await setEnvironmentAction(ctx, args)
      case 'add_light':
        return await addLightAction(ctx, args)
      case 'update_light':
        return await updateLightAction(ctx, args)
      case 'remove_light':
        return await removeLightAction(ctx, args)
      default:
        return failTool('unknown_tool', `未知工具「${name}」`)
    }
  } catch (error) {
    if (error instanceof ToolArgError) return failTool('bad_arguments', error.message)
    return failTool('action_failed', error instanceof Error ? error.message : String(error))
  }
}
