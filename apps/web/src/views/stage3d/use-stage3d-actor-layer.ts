/**
 * 3D 导演台角色实例装载层：把文档里的 actor（上传 GLB / 导入的 FBX 角色 / 预设角色 / 预设物体 / 内置人台）
 * 变成场景中的可视内容，并维护 Mixamo 骨架上的动作绑定与播放头。
 *
 * 语义约定（与舞台文档契约一致）：
 * - 动作只跟随 Mixamo 骨架实例（预设角色 presetKind=character 或 modelKind=fbx 的导入角色，
 *   服务端 superRefine 已挡住其余组合）；
 * - 打开舞台默认「定格」在 motionTime 那一帧，播放只由编辑器点播放决定；
 * - 暂停 = tick 里不推进 mixer，绝不用 action.paused（其回执语义与逐帧定格互相打架）。
 *
 * 异步装载一律带 token：同一实例快速换装（改预设/换模型）时，迟到的旧结果直接丢弃，
 * 不会把上一份正文盖到最新内容上。
 */
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import type { Stage3dActor, Stage3dVec3 } from '../../lib/types'
import {
  buildMannequin,
  disposeObject,
  enableMeshShadows,
} from './stage3d-builders'
import {
  buildStage3dFallback,
  buildStage3dObject,
  hasStage3dObjectRecipe,
  tintStage3dObject,
} from './stage3d-objects'
import {
  bindStage3dMotion,
  cloneStage3dCharacter,
  loadStage3dCharacter,
  loadStage3dCharacterAsset,
  loadStage3dMotionClips,
  type Stage3dCharacterTemplate,
} from './stage3d-fbx'
import { STAGE3D_POSE_GROUPS, normalizeBoneName } from './stage3d-pose'

export interface Stage3dMotionInfo {
  duration: number
  time: number
  playing: boolean
  /** clip 已绑定并定格成功；未就绪时滑杆先记账、就绪后补落 */
  ready: boolean
}

interface MotionState {
  /** 内容装载轮次：字符换装 / 重建都会推进，旧轮次的异步回执作废 */
  token: number
  /** 最近一次 sync 的文档快照（异步链回来时要按最新意图绑定） */
  actor: Stage3dActor | null
  /** 当前在场景里的角色根（仅预设角色非 null），动作 mixer 绑在它上面 */
  root: THREE.Group | null
  mixer: THREE.AnimationMixer | null
  action: THREE.AnimationAction | null
  duration: number
  playing: boolean
  /** 已真正绑到 action 上的 motionRef，与文档意图区分：只有它变了才重绑 clip */
  boundRef: string
  /** 上次看到的文档播放头值：外部改定格（拖动/撤销）时按它判定要不要落帧 */
  lastTime: number | null
  /** 上次向外壳播报播放头的时间戳（节流） */
  lastEmitMs: number
  /** 归一骨骼名 → 骨骼（首个同名），随 root 重建失效 */
  boneIndex: Map<string, THREE.Bone> | null
  /** 已叠加到骨骼上的姿势微调逆四元数：重算前先撤销，避免静止帧把偏移越乘越大 */
  poseApplied: Map<string, { bone: THREE.Bone; inverse: THREE.Quaternion }>
}

export interface Stage3dActorLayer {
  contentKey: (actor: Stage3dActor) => string
  rebuild: (group: THREE.Group, actor: Stage3dActor) => void
  syncMotion: (group: THREE.Group, actor: Stage3dActor) => void
  /** 物体类实例换色：只染 base 材质，不重建几何 */
  syncColor: (group: THREE.Group, actor: Stage3dActor) => void
  /** 实例不透明度：按材质原始不透明度乘角色 opacity（0–100）；共享模板材质在实例挂载时已克隆归属 */
  syncOpacity: (group: THREE.Group, actor: Stage3dActor) => void
  drop: (actorId: string) => void
  setPlaying: (actorId: string, playing: boolean) => void
  seek: (actorId: string, t: number) => void
  info: (actorId: string) => Stage3dMotionInfo | null
  update: (dt: number, nowMs: number) => void
  dispose: () => void
}

const EMIT_INTERVAL_MS = 120

export function createStage3dActorLayer(opts: {
  onError: (message: string) => void
  onMotionTime?: (id: string, time: number, duration: number) => void
}): Stage3dActorLayer {
  const states = new Map<string, MotionState>()
  const loadTokens = new Map<string, number>()
  let loadSeq = 0
  let disposed = false

  function stateOf(id: string): MotionState {
    let s = states.get(id)
    if (!s) {
      s = {
        token: 0,
        actor: null,
        root: null,
        mixer: null,
        action: null,
        duration: 0,
        playing: false,
        boundRef: '',
        lastTime: null,
        lastEmitMs: 0,
        boneIndex: null,
        poseApplied: new Map(),
      }
      states.set(id, s)
    }
    return s
  }

  function contentKey(actor: Stage3dActor): string {
    // 挂了模型资产的实例优先按资产装载：fbx 与 glb 用不同的加载器，缓存键也跟着格式分开
    if (actor.modelAssetId != null)
      return `${actor.modelKind}:${actor.modelAssetId}`
    if (actor.presetRef && actor.presetKind === 'character')
      return `char:${actor.presetRef}`
    if (actor.presetRef && actor.presetKind)
      return `obj:${actor.presetKind}:${actor.presetRef}`
    return `builtin:${actor.pose}:${actor.color}`
  }

  function clearChildren(group: THREE.Group): void {
    for (const child of [...group.children]) {
      disposeObject(child)
      group.remove(child)
    }
    const mat = group.userData['mat'] as THREE.Material | undefined
    if (mat) mat.dispose()
    delete group.userData['tinted']
  }

  /** 人台占位：预设正文到货前先站一个内置人台，失败时它就成了最终外观 */
  function addMannequin(group: THREE.Group, actor: Stage3dActor): void {
    const mannequin = buildMannequin(actor.color, actor.pose)
    for (const child of [...mannequin.children]) group.add(child)
    group.userData['mat'] = mannequin.userData['mat'] as THREE.Material
    delete group.userData['topY']
  }

  function swapTo(group: THREE.Group, content: THREE.Object3D): void {
    clearChildren(group)
    group.add(content)
  }

  /**
   * 克隆模板共享的材质供本实例独占：不透明度按实例改，直接改模板材质会串到同角色模板的其它实例；
   * 克隆出来的材质撤掉 shared 标记，销毁时随实例一起释放。
   */
  function ownSharedMaterials(root: THREE.Object3D): void {
    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (!mesh.isMesh || !mesh.material) return
      const cloneOne = (mat: THREE.Material): THREE.Material => {
        if (!mat.userData['shared']) return mat
        const copy = mat.clone()
        copy.userData['shared'] = false
        delete copy.userData['baseOpacity']
        delete copy.userData['baseTransparent']
        return copy
      }
      mesh.material = Array.isArray(mesh.material)
        ? mesh.material.map(cloneOne)
        : cloneOne(mesh.material)
    })
  }

  function measureTop(group: THREE.Group): void {
    const box = new THREE.Box3().setFromObject(group)
    if (!box.isEmpty()) group.userData['topY'] = Math.max(0.5, box.max.y + 0.25)
  }

  function bindMotion(actorId: string, s: MotionState): void {
    const actor = s.actor
    const ref = actor?.motionRef
    const root = s.root
    if (!ref || !root) return
    const token = s.token
    // 换动作先摘掉旧绑定：旧 clip 不能在新一段到货前继续推进播放头
    s.playing = false
    s.boundRef = ''
    s.mixer?.stopAllAction()
    s.mixer = null
    s.action = null
    loadStage3dMotionClips(ref)
      .then((clips) => {
        if (disposed || s.token !== token || s.actor?.motionRef !== ref) return
        const clip = clips[0]
        if (!clip || clip.duration <= 0) {
          opts.onError(`动作 ${ref} 没有可用的动画片段`)
          return
        }
        s.mixer?.stopAllAction()
        const bound = bindStage3dMotion(root, clip)
        s.mixer = bound.mixer
        s.action = bound.action
        s.boundRef = ref
        s.duration = clip.duration
        s.playing = false
        const at = clampTime(actor?.motionTime, clip.duration)
        // 定格语义：play 后只落一次 update(0)，是否推进交给 tick 的 playing 开关
        bound.action.play()
        bound.action.time = at
        bound.mixer.update(0)
        applyPoseOffsets(s, true)
        opts.onMotionTime?.(actorId, at, clip.duration)
      })
      .catch((err: unknown) => {
        if (disposed || s.token !== token) return
        opts.onError(
          `动作 ${ref} 加载失败，角色保持当前姿势（${err instanceof Error ? err.message : String(err)}）`,
        )
      })
  }

  function clampTime(t: number | null | undefined, duration: number): number {
    if (typeof t !== 'number' || !Number.isFinite(t) || t < 0) return 0
    return Math.min(t, duration)
  }

  const POSE_DEG = Math.PI / 180

  function poseDelta(values: Stage3dVec3 | undefined): THREE.Quaternion | null {
    const v = values ?? [0, 0, 0]
    if (Math.abs(v[0]) < 1e-4 && Math.abs(v[1]) < 1e-4 && Math.abs(v[2]) < 1e-4)
      return null
    return new THREE.Quaternion().setFromEuler(
      new THREE.Euler(v[0] * POSE_DEG, v[1] * POSE_DEG, v[2] * POSE_DEG, 'XYZ'),
    )
  }

  function boneLookup(s: MotionState): Map<string, THREE.Bone> | null {
    if (!s.root) return null
    if (!s.boneIndex) {
      const map = new Map<string, THREE.Bone>()
      s.root.traverse((obj) => {
        const bone = obj as THREE.Bone
        if (!bone.isBone) return
        const key = normalizeBoneName(bone.name)
        if (key && !map.has(key)) map.set(key, bone)
      })
      s.boneIndex = map
    }
    return s.boneIndex
  }

  /**
   * 把姿势微调叠到当前骨骼姿态上：fresh = 骨骼刚被 mixer 重写过（不必撤销旧偏移），
   * 否则先撤销上一帧偏移再叠新值，保证静止帧反复调用也不会越乘越大。
   */
  function applyPoseOffsets(s: MotionState, fresh: boolean): void {
    if (!fresh) {
      for (const item of s.poseApplied.values()) {
        item.bone.quaternion.multiply(item.inverse)
      }
    }
    s.poseApplied.clear()
    const actor = s.actor
    const lookup = boneLookup(s)
    const adjust = actor?.poseAdjust
    if (!lookup || !adjust) return
    for (const g of STAGE3D_POSE_GROUPS) {
      const delta = poseDelta(adjust[g.key])
      if (!delta) continue
      let bone: THREE.Bone | undefined
      for (const name of g.bones) {
        bone = lookup.get(name)
        if (bone) break
      }
      if (!bone) continue
      bone.quaternion.multiply(delta)
      s.poseApplied.set(bone.uuid, { bone, inverse: delta.clone().invert() })
    }
  }

  /** 落帧并播报播放头：外部定格（拖动、撤销、保存回写）都走这同一条腿 */
  function applySeek(actorId: string, s: MotionState, t: number | null): void {
    if (!s.action || !s.mixer) return
    s.action.time = clampTime(t, s.duration)
    s.mixer.update(0)
    applyPoseOffsets(s, true)
    opts.onMotionTime?.(actorId, s.action.time, s.duration)
  }

  function rebuild(group: THREE.Group, actor: Stage3dActor): void {
    const s = stateOf(actor.id)
    s.actor = actor
    s.token = ++loadSeq
    loadTokens.set(actor.id, s.token)
    s.root = null
    s.mixer = null
    s.action = null
    s.duration = 0
    s.playing = false
    s.boundRef = ''
    s.boneIndex = null
    s.poseApplied.clear()
    // 重建后文档播放头就是新内容的定格基准，不能被 sync 当成「外部改动」再落一次
    s.lastTime = actor.motionTime ?? null
    group.userData['contentKey'] = contentKey(actor)
    const key = contentKey(actor)
    if (key.startsWith('glb:')) {
      addMannequin(group, actor)
      loadGlb(group, actor, s.token)
      return
    }
    if (key.startsWith('fbx:')) {
      addMannequin(group, actor)
      loadImportedCharacter(group, actor, s)
      return
    }
    if (key.startsWith('char:')) {
      addMannequin(group, actor)
      loadCharacter(group, actor, s)
      return
    }
    if (key.startsWith('obj:')) {
      buildObject(group, actor)
      if (actor.motionRef) {
        // 契约层禁止动作挂物体，走到这里说明文档绕过了校验——如实报错而不是静默丢动作
        opts.onError(
          `动作只能施加到 Mixamo 骨架角色，${actor.name} 上的动作已忽略`,
        )
      }
      return
    }
    addMannequin(group, actor)
  }

  function loadGlb(
    group: THREE.Group,
    actor: Stage3dActor,
    token: number,
  ): void {
    const assetId = actor.modelAssetId
    if (assetId == null) return
    new GLTFLoader()
      .loadAsync(`/api/v1/assets/${assetId}/file`)
      .then((gltf) => {
        if (disposed || loadTokens.get(actor.id) !== token) return
        const holder = new THREE.Group()
        holder.add(gltf.scene)
        enableMeshShadows(gltf.scene)
        swapTo(group, holder)
        measureTop(group)
        syncOpacity(group, stateOf(actor.id).actor ?? actor)
      })
      .catch((err: unknown) => {
        if (disposed || loadTokens.get(actor.id) !== token) return
        opts.onError(
          `模型资产 #${assetId} 加载失败，已保留内置人台（${err instanceof Error ? err.message : String(err)}）`,
        )
      })
  }

  /** 骨架装到实例上：派生克隆、记下 root（动作绑定认它）、量出名称浮标高度，文档里已要求的动作补绑一次 */
  function mountCharacter(
    group: THREE.Group,
    actor: Stage3dActor,
    s: MotionState,
    tpl: Stage3dCharacterTemplate,
  ): void {
    const clone = cloneStage3dCharacter(tpl)
    ownSharedMaterials(clone)
    swapTo(group, clone)
    s.root = clone
    s.boneIndex = null
    s.poseApplied.clear()
    measureTop(group)
    syncOpacity(group, s.actor ?? actor)
    applyPoseOffsets(s, true)
    if (s.actor?.motionRef) bindMotion(actor.id, s)
  }

  function loadCharacter(
    group: THREE.Group,
    actor: Stage3dActor,
    s: MotionState,
  ): void {
    const ref = actor.presetRef
    if (!ref) return
    const token = s.token
    loadStage3dCharacter(ref, null)
      .then((tpl) => {
        if (disposed || token !== loadTokens.get(actor.id)) return
        mountCharacter(group, actor, s, tpl)
      })
      .catch((err: unknown) => {
        if (disposed || token !== loadTokens.get(actor.id)) return
        opts.onError(
          `预设角色 ${ref} 加载失败，已保留内置人台（${err instanceof Error ? err.message : String(err)}）`,
        )
      })
  }

  /** 导入的 FBX 角色：正文在项目资产端点上，装载路径与预设角色一致，故同样可施加预设动作 */
  function loadImportedCharacter(
    group: THREE.Group,
    actor: Stage3dActor,
    s: MotionState,
  ): void {
    const assetId = actor.modelAssetId
    if (assetId == null) return
    const token = s.token
    loadStage3dCharacterAsset(assetId, null)
      .then((tpl) => {
        if (disposed || token !== loadTokens.get(actor.id)) return
        mountCharacter(group, actor, s, tpl)
      })
      .catch((err: unknown) => {
        if (disposed || token !== loadTokens.get(actor.id)) return
        opts.onError(
          `角色资产 #${assetId} 加载失败，已保留内置人台（${err instanceof Error ? err.message : String(err)}）`,
        )
      })
  }

  function buildObject(group: THREE.Group, actor: Stage3dActor): void {
    const ref = actor.presetRef
    const kind = actor.presetKind
    if (!ref || (kind !== 'primitive' && kind !== 'prop')) return
    const hasRecipe = hasStage3dObjectRecipe(kind, ref)
    const built = hasRecipe
      ? buildStage3dObject(kind, ref, actor.color)!
      : buildStage3dFallback(actor.color)
    if (!hasRecipe) opts.onError(`物体 ${ref} 没有建模配方，已用占位盒显示`)
    group.userData['tinted'] = built.tinted
    swapTo(group, built.group)
    measureTop(group)
  }

  function syncMotion(group: THREE.Group, actor: Stage3dActor): void {
    const s = stateOf(actor.id)
    s.actor = actor
    const ref = actor.motionRef ?? ''
    const time = actor.motionTime ?? null
    const timeChanged = time !== s.lastTime
    s.lastTime = time
    if (!ref) {
      if (s.boundRef || s.mixer) {
        // 拆动作要回到骨架初始姿势：重克隆一份角色即可（人台占位无骨架可拆，直接清 mixer 引用）
        s.boundRef = ''
        s.mixer = null
        s.action = null
        s.duration = 0
        s.playing = false
        if (s.root) rebuild(group, actor)
      }
      return
    }
    if (s.boundRef === ref) {
      // 同一动作只挪了播放头：落帧即可。重绑会把在播状态清零，拖一次滑杆就是一次整体重置
      if (timeChanged) applySeek(actor.id, s, time)
      return
    }
    if (s.root) bindMotion(actor.id, s)
    // 角色正文还没到货：s.actor.motionRef 已是目标值，到货的 .then 里会补绑
  }

  function syncColor(group: THREE.Group, actor: Stage3dActor): void {
    const tinted = group.userData['tinted'] as
      THREE.MeshStandardMaterial[] | undefined
    if (tinted) tintStage3dObject(tinted, actor.color)
  }

  /** 单份材质的透明度：记住原始不透明度/透明显隐，之后每次按角色倍率相乘（玻璃等半透材质不丢本色） */
  function applyMaterialOpacity(mat: THREE.Material, factor: number): void {
    if (mat.userData['baseOpacity'] === undefined) {
      mat.userData['baseOpacity'] = mat.opacity
      mat.userData['baseTransparent'] = mat.transparent
    }
    const baseOpacity = mat.userData['baseOpacity'] as number
    const baseTransparent = mat.userData['baseTransparent'] as boolean
    const wantTransparent = baseTransparent || factor < 0.999
    mat.opacity = baseOpacity * factor
    if (mat.transparent !== wantTransparent) {
      mat.transparent = wantTransparent
      mat.needsUpdate = true
    }
  }

  function syncOpacity(group: THREE.Group, actor: Stage3dActor): void {
    const raw = Number.isFinite(actor.opacity) ? actor.opacity : 100
    const factor = Math.min(100, Math.max(0, raw)) / 100
    group.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (!mesh.isMesh || !mesh.material) return
      const mats = Array.isArray(mesh.material)
        ? mesh.material
        : [mesh.material]
      for (const m of mats) applyMaterialOpacity(m, factor)
    })
  }

  function info(actorId: string): Stage3dMotionInfo | null {
    const s = states.get(actorId)
    const ref = s?.actor?.motionRef
    if (!s || !ref) return null
    // 换动作在途时旧 action 还在身上，不能让它冒充新动作的进度
    const ready = s.boundRef === ref && !!s.action
    return {
      duration: ready ? s.duration : 0,
      time: ready && s.action ? s.action.time % Math.max(s.duration, 0.001) : 0,
      playing: ready ? s.playing : false,
      ready,
    }
  }

  return {
    contentKey,
    rebuild,
    syncMotion,
    syncColor,
    syncOpacity,
    drop(actorId: string): void {
      const s = states.get(actorId)
      if (s) {
        s.mixer?.stopAllAction()
        s.mixer = null
        s.action = null
      }
      states.delete(actorId)
      loadTokens.delete(actorId)
    },
    setPlaying(actorId: string, playing: boolean): void {
      const s = states.get(actorId)
      if (!s || !s.action) return
      s.playing = playing
    },
    seek(actorId: string, t: number): void {
      const s = states.get(actorId)
      if (s) applySeek(actorId, s, t)
    },
    info,
    update(dt: number, nowMs: number): void {
      for (const [id, s] of states) {
        if (!s.root) continue
        const playing = s.playing && !!s.action && !!s.mixer
        if (playing && s.action && s.mixer) {
          s.mixer.update(dt)
          const t = s.action.time % Math.max(s.duration, 0.001)
          if (nowMs - s.lastEmitMs >= EMIT_INTERVAL_MS) {
            s.lastEmitMs = nowMs
            opts.onMotionTime?.(id, t, s.duration)
          }
        }
        // 播放中骨骼刚被 mixer 重写（fresh），静止帧先撤上一帧偏移再叠新值
        applyPoseOffsets(s, playing)
      }
    },
    dispose(): void {
      disposed = true
      for (const s of states.values()) s.mixer?.stopAllAction()
      states.clear()
      loadTokens.clear()
    },
  }
}
