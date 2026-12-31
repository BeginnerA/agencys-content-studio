/**
 * 3D 导演台的 FBX 加载层：角色骨架、动作片段、克隆与缓存，另含导入前的本地体检。
 * 正文有两个来源——预设素材库条目（/stage3d-library/asset）与用户导入的项目资产（/assets/:id/file），
 * 两者共用同一套装载、缩放与缓存逻辑，只是缓存键前缀不同。
 *
 * 素材正文走 /api/v1/stage3d-library/asset?id=&field=model 只读端点，id 由 catalog 归一为 ASCII，
 * 加载侧不需要再做路径拼接。FBX 单位是厘米，统一按包围盒反算到 catalog 记录的米制身高再落地。
 *
 * 骨架动画按节点名绑定（Mixamo 的 mixamorig* 命名在角色与动作两侧一致），
 * 所以动作 clip 直接交给角色的 AnimationMixer 即可驱动，无需逐骨骼改写轨道名。
 * SkeletonUtils.clone 出的实例与模板共享几何与材质，释放时靠 userData.shared 跳过（见引擎 disposeObject）。
 */
import * as THREE from 'three'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js'
import { stage3dLibraryAssetUrl } from '../../lib/api/stage3d'

export interface Stage3dCharacterTemplate {
  /** 永不入场景的模板根；实例一律经 cloneStage3dCharacter 派生 */
  root: THREE.Group
  /** 角色 FBX 自带的片段（多为待机），文档 motionRef 缺省时按第一段落姿势 */
  clips: THREE.AnimationClip[]
  /** 反算到 catalog 身高后的实际米数（含缩放，不含落地偏移） */
  heightM: number
}

function assetUrl(id: string): string {
  return stage3dLibraryAssetUrl(id, 'model')
}

/** 导入到项目资产里的角色正文走通用资产文件端点 */
function characterAssetUrl(assetId: number): string {
  return `/api/v1/assets/${assetId}/file`
}

/** FBX 正文单位是厘米：装载兜底与身高量测共用同一个换算常数 */
const FBX_CM_TO_M = 0.01

let loader: FBXLoader | null = null
function fbxLoader(): FBXLoader {
  if (!loader) loader = new FBXLoader()
  return loader
}

/** 模板资源被多个克隆共享：打上 shared 标记，逐实例释放时跳过（引擎 disposeObject 认这个键） */
function markShared(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh
    if (mesh.geometry) mesh.geometry.userData['shared'] = true
    const mat = (
      mesh as unknown as { material?: THREE.Material | THREE.Material[] }
    ).material
    if (Array.isArray(mat)) for (const m of mat) m.userData['shared'] = true
    else if (mat) mat.userData['shared'] = true
  })
}

function measureHeight(root: THREE.Object3D): { height: number; minY: number } {
  const box = new THREE.Box3().setFromObject(root)
  if (box.isEmpty()) return { height: 0, minY: 0 }
  return { height: box.max.y - box.min.y, minY: box.min.y }
}

function prepareCharacterRoot(
  raw: THREE.Group,
  targetHeightM: number | null,
): { root: THREE.Group; heightM: number } {
  const measured = measureHeight(raw)
  // 厘米制正文默认按 cm→m 换算；给了目标身高就按包围盒反算，保证场景比例与封面口径一致
  const scale =
    measured.height > 0 && targetHeightM && targetHeightM > 0
      ? targetHeightM / measured.height
      : FBX_CM_TO_M
  raw.scale.setScalar(scale)
  raw.position.y = -measured.minY * scale
  raw.updateMatrixWorld(true)
  markShared(raw)
  raw.traverse((obj) => {
    const mesh = obj as THREE.Mesh
    if (!mesh.isMesh) return
    mesh.castShadow = true
    mesh.receiveShadow = true
    // 蒙皮网格的包围盒不随骨骼更新，剔除会造成转头就消失
    mesh.frustumCulled = false
  })
  const after = measureHeight(raw)
  return { root: raw, heightM: after.height }
}

const characterCache = new Map<string, Promise<Stage3dCharacterTemplate>>()

/** 目标身高会烘进模板缩放，所以它属于缓存键：换身高要真的重新装载 */
function templateCacheKey(
  source: string,
  targetHeightM: number | null,
): string {
  return `${source}@${targetHeightM ?? 'raw'}`
}

function loadCharacterTemplate(
  cacheKey: string,
  url: string,
  targetHeightM: number | null,
): Promise<Stage3dCharacterTemplate> {
  const hit = characterCache.get(cacheKey)
  if (hit) return hit
  const task = fbxLoader()
    .loadAsync(url)
    .then((fbx) => {
      const { root, heightM } = prepareCharacterRoot(fbx, targetHeightM)
      return { root, clips: fbx.animations ?? [], heightM }
    })
    .catch((err: unknown) => {
      // 失败不留在缓存里：重试要真的重发请求，而不是永远拿到同一个 rejection
      characterCache.delete(cacheKey)
      throw err
    })
  characterCache.set(cacheKey, task)
  return task
}

/** 加载预设库角色体型模板（按条目 id 缓存；targetHeightM 传 catalog 的 heightM，null 按厘米换算） */
export function loadStage3dCharacter(
  id: string,
  targetHeightM: number | null,
): Promise<Stage3dCharacterTemplate> {
  return loadCharacterTemplate(
    templateCacheKey(`lib:${id}`, targetHeightM),
    assetUrl(id),
    targetHeightM,
  )
}

/** 加载导入到项目资产里的 FBX 角色（正文在通用资产端点上，与预设库各占一份缓存） */
export function loadStage3dCharacterAsset(
  assetId: number,
  targetHeightM: number | null,
): Promise<Stage3dCharacterTemplate> {
  return loadCharacterTemplate(
    templateCacheKey(`asset:${assetId}`, targetHeightM),
    characterAssetUrl(assetId),
    targetHeightM,
  )
}

export interface Stage3dCharacterInspection {
  /** 能解析、有骨架、骨架按 Mixamo 命名、带网格体——四条齐备才允许保存为素材 */
  ok: boolean
  /** 不通过时给用户看的那句话；通过时为空 */
  reason: string
  /** 正文按厘米换算的原始身高（米），null = 量不出来 */
  heightM: number | null
  bones: number
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Mixamo 的骨骼名形如 mixamorig:Hips（冒号是分隔符），按前缀忽略大小写判定，不拼死整名 */
function isMixamoBoneName(name: string): boolean {
  return name.toLowerCase().startsWith('mixamorig')
}

/**
 * 导入前在本地验一个 FBX：用与入场同一个加载器解析正文（能解析才谈得上「检查通过」），
 * 再数骨骼、认 Mixamo 命名、点网格体、量身高。身高取包围盒 Y 向跨度乘厘米换算，与装载端的兜底口径一致。
 */
export async function inspectStage3dCharacterFile(
  file: File,
): Promise<Stage3dCharacterInspection> {
  const buffer = await file.arrayBuffer()
  let root: THREE.Group
  try {
    root = fbxLoader().parse(buffer, '')
  } catch (err) {
    return {
      ok: false,
      reason: `无法解析为 FBX：${errMsg(err)}`,
      heightM: null,
      bones: 0,
    }
  }
  let bones = 0
  let mixamo = 0
  let meshes = 0
  root.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) meshes += 1
    if (!(obj as THREE.Bone).isBone) return
    bones += 1
    if (isMixamoBoneName(obj.name)) mixamo += 1
  })
  if (bones === 0) {
    return {
      ok: false,
      reason: '文件里没有骨架，无法作为角色使用',
      heightM: null,
      bones,
    }
  }
  if (mixamo === 0) {
    return {
      ok: false,
      reason: '骨架不是 Mixamo 命名（mixamorig:*），预设动作无法驱动',
      heightM: null,
      bones,
    }
  }
  // 只有骨架没有网格的是动作文件：放进来会得到一个看不见、也无法按身高缩放的空角色
  if (meshes === 0) {
    return {
      ok: false,
      reason: '文件里只有骨架没有网格体，像是动作文件而不是角色',
      heightM: null,
      bones,
    }
  }
  const measured = measureHeight(root)
  return {
    ok: true,
    reason: '',
    heightM:
      measured.height > 0
        ? Math.round(measured.height * FBX_CM_TO_M * 1000) / 1000
        : null,
    bones,
  }
}

/** 从模板派生一个可入场的实例（独立骨架，动作互不串扰；几何与材质仍与模板共享） */
export function cloneStage3dCharacter(
  tpl: Stage3dCharacterTemplate,
): THREE.Group {
  return cloneSkeleton(tpl.root) as THREE.Group
}

/**
 * 把动作片段绑到角色实例上并直接驱动。
 * 语义按源库口径「定格播放头」：外部用 play = mixer.setTime/步进 控制；
 * 这里只做一次性绑定，返回 mixer 与动作供引擎按 tick 决定是否推进。
 */
export function bindStage3dMotion(
  characterRoot: THREE.Group,
  clip: THREE.AnimationClip,
): { mixer: THREE.AnimationMixer; action: THREE.AnimationAction } {
  const mixer = new THREE.AnimationMixer(characterRoot)
  const action = mixer.clipAction(clip)
  action.enabled = true
  action.setLoop(THREE.LoopRepeat, Infinity)
  action.clampWhenFinished = false
  return { mixer, action }
}

const MOTION_CACHE_LIMIT = 16
const motionCache = new Map<string, Promise<THREE.AnimationClip[]>>()

/** 动作片段缓存（LRU）：只留 AnimationClip 数值，解析出的网格与骨架当场丢弃 */
export async function loadStage3dMotionClips(
  id: string,
): Promise<THREE.AnimationClip[]> {
  const hit = motionCache.get(id)
  if (hit) {
    // 命中即最近使用：删掉再插回，让 Map 的迭代序充当 LRU 序
    motionCache.delete(id)
    motionCache.set(id, hit)
    return hit
  }
  const task = fbxLoader()
    .loadAsync(assetUrl(id))
    .then((fbx) => fbx.animations ?? [])
    .catch((err: unknown) => {
      motionCache.delete(id)
      throw err
    })
  motionCache.set(id, task)
  while (motionCache.size > MOTION_CACHE_LIMIT) {
    const oldest = motionCache.keys().next()
    if (oldest.done) break
    motionCache.delete(oldest.value)
  }
  return task
}

/** 页面级缓存清空（探针与热替换素材库后用；已入场的实例不受影响） */
export function clearStage3dFbxCache(): void {
  characterCache.clear()
  motionCache.clear()
}
