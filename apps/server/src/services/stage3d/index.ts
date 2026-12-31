/**
 * 3D 导演台服务：舞台文档 CRUD、机位渲染图登记（落盘 + assets(kind='image', purpose='stage3d_render')）、
 * GLB 模型上传入口（assets(kind='model', purpose='stage3d_model')）、
 * FBX 角色导入入口（assets(kind='model', purpose='stage3d_character')）。本服务不产生任何供应商调用与用量。
 */
import { writeFileSync } from 'node:fs'
import { and, desc, eq } from 'drizzle-orm'
import { db } from '../../db'
import { assets, stage3dScenes, type Asset, type Stage3dScene } from '../../db/schema'
import { parseJsonColumn } from '../json-column'
import { absPathOf, ensureProjectDirs, importFiles, registerAsset, relPathOf, sanitizeName } from '../storage'
import {
  defaultStage3dDoc,
  parseStage3dDoc,
  requireStage3dDoc,
  Stage3dDocError,
  type Stage3dDoc,
} from './doc'

export class Stage3dError extends Error {
  constructor(
    public readonly status: 400 | 404 | 413,
    public readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'Stage3dError'
  }
}

const MAX_RENDER_BYTES = 20 * 1024 * 1024
const MAX_MODEL_BYTES = 256 * 1024 * 1024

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

function emptyDoc(): Stage3dDoc {
  return {
    version: 1,
    environment: {
      background: '#1b1f2a',
      ground: { visible: true, color: '#2a2f3a', grid: true, opacity: 100 },
      lighting: [],
      exposure: 1,
    },
    actors: [],
    cameras: [],
    activeCameraId: null,
  }
}

function readDocRow(row: Stage3dScene): Stage3dDoc {
  const parsed = parseJsonColumn<unknown>(row.doc, null)
  const r = parseStage3dDoc(parsed)
  return r.doc ?? emptyDoc()
}

function toStageView(row: Stage3dScene): Stage3dStageView {
  const doc = readDocRow(row)
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    doc,
    coverAssetId: row.coverAssetId,
    actorCount: doc.actors.length,
    cameraCount: doc.cameras.length,
    activeCameraId: doc.activeCameraId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function cleanName(raw: unknown, fallback: string): string {
  const name = typeof raw === 'string' ? raw.trim() : ''
  if (!name) return fallback
  if (name.length > 100) throw new Stage3dError(400, 'bad_name', '名称不得超过 100 字符')
  return name
}

function mapDocError(err: unknown): never {
  if (err instanceof Stage3dDocError) throw new Stage3dError(400, 'bad_doc', err.message)
  throw err
}

/** 项目下舞台列表（按更新时间倒序） */
export async function listStages(projectId: number): Promise<Stage3dStageView[]> {
  const rows = await db
    .select()
    .from(stage3dScenes)
    .where(eq(stage3dScenes.projectId, projectId))
    .orderBy(desc(stage3dScenes.updatedAt), desc(stage3dScenes.id))
  return rows.map(toStageView)
}

export async function createStage(projectId: number, rawName: unknown, rawDoc?: unknown): Promise<Stage3dStageView> {
  const name = cleanName(rawName, '未命名舞台')
  let doc: Stage3dDoc
  if (rawDoc === undefined || rawDoc === null) {
    doc = defaultStage3dDoc()
  } else {
    try {
      doc = requireStage3dDoc(rawDoc)
    } catch (err) {
      mapDocError(err)
    }
  }
  const now = Date.now()
  const row = await db
    .insert(stage3dScenes)
    .values({ projectId, name, doc: JSON.stringify(doc), coverAssetId: null, createdAt: now, updatedAt: now })
    .returning()
  return toStageView(row[0]!)
}

export async function getStage(sid: number): Promise<Stage3dStageView | null> {
  const rows = await db.select().from(stage3dScenes).where(eq(stage3dScenes.id, sid)).limit(1)
  return rows[0] ? toStageView(rows[0]) : null
}

export interface StageUpdatePatch {
  name?: unknown
  doc?: unknown
}

export async function updateStage(sid: number, patch: StageUpdatePatch): Promise<Stage3dStageView | null> {
  const cur = (await db.select().from(stage3dScenes).where(eq(stage3dScenes.id, sid)).limit(1))[0]
  if (!cur) return null
  const hasName = patch.name !== undefined
  const hasDoc = patch.doc !== undefined
  if (!hasName && !hasDoc) throw new Stage3dError(400, 'empty_patch', '至少提供 name 或 doc 之一')
  const sets: Partial<typeof stage3dScenes.$inferInsert> = { updatedAt: Date.now() }
  if (hasName) sets.name = cleanName(patch.name, '未命名舞台')
  if (hasDoc) {
    let doc: Stage3dDoc
    try {
      doc = requireStage3dDoc(patch.doc)
    } catch (err) {
      mapDocError(err)
    }
    sets.doc = JSON.stringify(doc)
  }
  const row = await db.update(stage3dScenes).set(sets).where(eq(stage3dScenes.id, sid)).returning()
  return row[0] ? toStageView(row[0]) : null
}

export async function deleteStage(sid: number): Promise<boolean> {
  const rows = await db.delete(stage3dScenes).where(eq(stage3dScenes.id, sid)).returning({ id: stage3dScenes.id })
  return rows.length > 0
}

export interface DecodedRenderImage {
  bytes: Uint8Array
  mime: 'image/png' | 'image/jpeg' | 'image/webp'
  ext: 'png' | 'jpg' | 'webp'
}

function sniffImageMime(bytes: Uint8Array): DecodedRenderImage['mime'] | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  return null
}

function mimeExt(mime: DecodedRenderImage['mime']): DecodedRenderImage['ext'] {
  if (mime === 'image/png') return 'png'
  if (mime === 'image/jpeg') return 'jpg'
  return 'webp'
}

/** 解析 data URL（data:image/{png,jpeg,webp};base64,...）并校验体积与文件头 */
export function decodeRenderDataUrl(raw: unknown): DecodedRenderImage {
  if (typeof raw !== 'string') throw new Stage3dError(400, 'bad_image', 'dataUrl 需为字符串')
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([\s\S]+)$/.exec(raw)
  if (!m) throw new Stage3dError(400, 'bad_image', 'dataUrl 需为 data:image/{png,jpeg,webp};base64,...')
  const declared = m[1] === 'image/jpeg' ? 'image/jpeg' : m[1] === 'image/webp' ? 'image/webp' : 'image/png'
  const b64 = m[2]!.replace(/\s+/g, '')
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new Stage3dError(400, 'bad_image', 'dataUrl base64 段非法')
  const bytes = new Uint8Array(Buffer.from(b64, 'base64'))
  if (bytes.byteLength === 0) throw new Stage3dError(400, 'bad_image', '渲染图内容为空')
  if (bytes.byteLength > MAX_RENDER_BYTES) throw new Stage3dError(413, 'too_large', '渲染图超过 20MB 上限')
  const sniffed = sniffImageMime(bytes)
  if (!sniffed) throw new Stage3dError(400, 'bad_image', '渲染图内容不是 png/jpeg/webp')
  if (sniffed !== declared) throw new Stage3dError(400, 'bad_image', `dataUrl 声明 ${declared} 与实际文件头 ${sniffed} 不符`)
  return { bytes, mime: sniffed, ext: mimeExt(sniffed) }
}

export interface RegisterRenderInput {
  cameraId: unknown
  dataUrl?: unknown
  name?: unknown
  width?: unknown
  height?: unknown
}

function positiveDim(raw: unknown): number | null {
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 ? n : null
}

/**
 * 登记机位渲染图：校验机位属于该舞台 → 落盘项目 images 目录 → 登记资产并刷新舞台封面。
 * params 记 { stageId, cameraId, stageUpdatedAt } 供追溯（stageUpdatedAt 取渲染前舞台文档的更新时间）。
 */
export async function registerStageRender(sid: number, input: RegisterRenderInput): Promise<{
  asset: Asset
  stage: Stage3dStageView
}> {
  const cur = (await db.select().from(stage3dScenes).where(eq(stage3dScenes.id, sid)).limit(1))[0]
  if (!cur) throw new Stage3dError(404, 'not_found', `舞台 ${sid} 不存在`)
  const doc = readDocRow(cur)
  const cameraId = typeof input.cameraId === 'string' ? input.cameraId : ''
  if (!cameraId) throw new Stage3dError(400, 'bad_camera', 'cameraId 需为非空字符串')
  const camera = doc.cameras.find((c) => c.id === cameraId)
  if (!camera) throw new Stage3dError(400, 'bad_camera', `机位不属于该舞台: ${cameraId}`)
  const decoded = decodeRenderDataUrl(input.dataUrl)

  ensureProjectDirs(cur.projectId)
  const stamp = Date.now()
  const baseName = `${cur.name}-${camera.name}`.slice(0, 50)
  const fileName = `${stamp}-${sanitizeName(baseName)}.${decoded.ext}`
  const relPath = relPathOf(cur.projectId, 'stage3d_render', fileName)
  writeFileSync(absPathOf(relPath), decoded.bytes)

  const asset = await registerAsset(cur.projectId, {
    name: cleanName(input.name, `${baseName}.${decoded.ext}`),
    kind: 'image',
    purpose: 'stage3d_render',
    relPath,
    mime: decoded.mime,
    ext: decoded.ext,
    fileSize: decoded.bytes.byteLength,
    width: positiveDim(input.width) ?? undefined,
    height: positiveDim(input.height) ?? undefined,
    params: { stageId: cur.id, cameraId, stageUpdatedAt: cur.updatedAt },
    tags: ['stage3d_render'],
  })

  const updated = await db
    .update(stage3dScenes)
    .set({ coverAssetId: asset.id })
    .where(eq(stage3dScenes.id, sid))
    .returning()
  return { asset, stage: toStageView(updated[0] ?? { ...cur, coverAssetId: asset.id }) }
}

/** 检查 PNG/GLB 文件头：GLB 必须为 glTF 二进制（magic 'glTF'） */
function isGlbMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x67 &&
    bytes[1] === 0x6c &&
    bytes[2] === 0x54 &&
    bytes[3] === 0x46
  )
}

/**
 * FBX 文件头：客户端加载器按同样的两形放行——二进制正文以 Kaydara 签名字符串开头，
 * 文本正文以「; FBX 」开头。逐字节比对而非整串解码，避免把正文按文本读一遍。
 */
const FBX_BINARY_MAGIC = 'Kaydara FBX Binary  '
const FBX_ASCII_MAGIC = '; FBX '
function hasMagic(bytes: Uint8Array, magic: string): boolean {
  if (bytes.length < magic.length) return false
  for (let i = 0; i < magic.length; i += 1) {
    if (bytes[i] !== magic.charCodeAt(i)) return false
  }
  return true
}
function isFbxMagic(bytes: Uint8Array): boolean {
  return hasMagic(bytes, FBX_BINARY_MAGIC) || hasMagic(bytes, FBX_ASCII_MAGIC)
}

/**
 * 上传 GLB 模型：仅接受 .glb 且文件头为 glTF 二进制；登记为 assets(kind='model', purpose='stage3d_model')。
 * 复用 importFiles 的 sha256 去重与落盘（kind 由 kindByExt 对 .glb 判定为 model）。
 */
export async function importStageModels(
  projectId: number,
  files: Array<{ name: string; data: Uint8Array }>,
): Promise<Asset[]> {
  if (files.length === 0) throw new Stage3dError(400, 'no_files', '未收到模型文件')
  let total = 0
  for (const f of files) {
    total += f.data.byteLength
    if (total > MAX_MODEL_BYTES) throw new Stage3dError(413, 'too_large', '单次上传超过 256MB 上限')
    if (!/\.glb$/i.test(f.name)) throw new Stage3dError(400, 'bad_model', `仅支持 .glb 模型文件: ${f.name}`)
    if (!isGlbMagic(f.data)) throw new Stage3dError(400, 'bad_model', `文件内容不是合法 GLB: ${f.name}`)
  }
  const created = await importFiles(projectId, files, { purpose: 'stage3d_model' })
  return created
}

export interface Stage3dCharacterInput {
  file: { name: string; data: Uint8Array }
  name?: unknown
  /** 期望身高（米）：界面上「高度（米）」那一栏，放置时按它等比例缩放 */
  heightM?: unknown
  /** 正文按厘米换算出的原始身高（米）：与 heightM 的比值就是放置缩放系数 */
  detectedM?: unknown
  bones?: unknown
}

/** 量测值落 params 的取值域：身高 0.05~30 米、骨骼数 0~4096，越界一律拒收而不是静默丢弃 */
function readHeightM(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0.05 || n > 30) throw new Stage3dError(400, 'bad_height', '高度需为 0.05~30 之间的米数')
  return Math.round(n * 1000) / 1000
}

function readBones(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 0 || n > 4096) throw new Stage3dError(400, 'bad_bones', '骨骼数需为 0~4096 的整数')
  return n
}

/**
 * 导入 FBX 角色：仅接受 .fbx 且带 FBX 文件头（二进制或文本形），登记为 assets(kind='model', purpose='stage3d_character')。
 * 名称缺省取文件名去扩展；客户端量测到的期望身高 / 原始换算身高 / 骨骼数写进 params 供素材卡回显与
 * 放置换算（正文是否真为 Mixamo 骨架由客户端加载器判定，服务端不做 FBX 解析）。同字节重复导入复用既有
 * 资产行，params 不随之改写。
 */
export async function importStageCharacter(projectId: number, input: Stage3dCharacterInput): Promise<Asset> {
  const { file } = input
  if (!file || !(file.data instanceof Uint8Array)) throw new Stage3dError(400, 'no_files', '未收到角色文件')
  if (file.data.byteLength > MAX_MODEL_BYTES) throw new Stage3dError(413, 'too_large', '角色文件超过 256MB 上限')
  if (!/\.fbx$/i.test(file.name)) throw new Stage3dError(400, 'bad_character', `仅支持 .fbx 角色文件: ${file.name}`)
  if (!isFbxMagic(file.data)) throw new Stage3dError(400, 'bad_character', `文件内容不是合法 FBX: ${file.name}`)
  const fallback = file.name.replace(/\.fbx$/i, '') || '导入角色'
  const name = cleanName(input.name, fallback)
  const heightM = readHeightM(input.heightM)
  const detectedM = readHeightM(input.detectedM)
  const bones = readBones(input.bones)
  const created = await importFiles(projectId, [file], {
    purpose: 'stage3d_character',
    params: { modelKind: 'fbx', heightM, detectedM, bones },
  })
  const asset = created[0]!
  // 名称由表单决定而非文件名（同字节复用既有行也按最新意图命名）
  if (asset.name !== name) {
    const rows = await db.update(assets).set({ name, updatedAt: Date.now() }).where(eq(assets.id, asset.id)).returning()
    return rows[0] ?? asset
  }
  return asset
}

/** 按 id 批量取模型资产（供舞台列表/编辑器回显） */
export async function listModelAssets(projectId: number): Promise<Asset[]> {
  return db
    .select()
    .from(assets)
    .where(and(eq(assets.projectId, projectId), eq(assets.kind, 'model')))
    .orderBy(desc(assets.updatedAt), desc(assets.id))
}
