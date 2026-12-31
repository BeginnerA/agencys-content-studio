/**
 * 3D 导演台预设素材库的 FBX 加载层：角色骨架、动作片段、克隆与缓存。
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
  // 厘米制正文默认 0.01；catalog 有身高记录时按包围盒反算，保证场景比例与封面口径一致
  const scale =
    measured.height > 0 && targetHeightM && targetHeightM > 0
      ? targetHeightM / measured.height
      : 0.01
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

/** 加载角色体型模板（按 id 缓存；targetHeightM 传 catalog 的 heightM，null 用 0.01 原始换算） */
export function loadStage3dCharacter(
  id: string,
  targetHeightM: number | null,
): Promise<Stage3dCharacterTemplate> {
  const hit = characterCache.get(id)
  if (hit) return hit
  const task = fbxLoader()
    .loadAsync(assetUrl(id))
    .then((fbx) => {
      const { root, heightM } = prepareCharacterRoot(fbx, targetHeightM)
      return { root, clips: fbx.animations ?? [], heightM }
    })
    .catch((err: unknown) => {
      // 失败不留在缓存里：重试要真的重发请求，而不是永远拿到同一个 rejection
      characterCache.delete(id)
      throw err
    })
  characterCache.set(id, task)
  return task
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
