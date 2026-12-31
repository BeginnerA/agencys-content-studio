/**
 * 3D 导演台编辑器状态与动作：舞台文档加载 / 保存、角色与机位增删改、灯光与环境编辑、
 * 预设素材库 / 上传模型 / 导入 FBX 角色的放置、渲染图登记。Three.js 场景同步与拾取由 use-stage3d-engine 负责。
 */
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { projectApi, stage3dApi } from '../../lib/api'
import type {
  Asset,
  Stage3dActor,
  Stage3dCamera,
  Stage3dDoc,
  Stage3dLibraryItem,
  Stage3dLight,
  Stage3dModelAsset,
  Stage3dStageView,
  Stage3dVec3,
} from '../../lib/types'
import type {
  Stage3dEngine,
  Stage3dSelection,
  Stage3dTransformMode,
} from './use-stage3d-engine'
import type { Stage3dCameraPreset } from './stage3d-camera-presets'
import { emptyPoseAdjust } from './stage3d-pose'
import {
  LIGHT_DEFAULT_INTENSITY,
  STAGE3D_ACTOR_COLORS,
  STAGE3D_ASPECTS,
  STAGE3D_ENV_PRESETS,
  STAGE3D_ENV_PRESET_OPTIONS,
  type Stage3dAspectKey,
  type Stage3dEnvPresetKey,
} from './stage3d-presets'

const ASPECT_STORAGE_KEY = 'acs.stage3d.aspect'
const MAX_HISTORY = 50
const HISTORY_DEBOUNCE_MS = 350

function readStoredAspect(): Stage3dAspectKey {
  try {
    const saved = localStorage.getItem(ASPECT_STORAGE_KEY)
    const hit = STAGE3D_ASPECTS.find((a) => a.key === saved)
    if (hit) return hit.key
  } catch {
    /* 隐私模式或存储不可用时用默认画幅 */
  }
  return '16:9'
}

function cloneDoc(doc: Stage3dDoc): Stage3dDoc {
  return JSON.parse(JSON.stringify(doc)) as Stage3dDoc
}

function snapshotOf(name: string, doc: Stage3dDoc | null): string {
  return JSON.stringify({ name, doc })
}

/** 灯光指纹：按面板可调字段取两位小数归一，用来判断当前灯光是否仍与某个环境预设一致 */
function lightingKey(lights: Stage3dLight[]): string {
  return JSON.stringify(
    lights.map((l) => [
      l.type,
      l.color.toLowerCase(),
      Math.round(l.intensity * 100) / 100,
      l.shadow !== false,
      (l.position ?? []).map((n) => Math.round(n * 100) / 100),
    ]),
  )
}

export function useStage3dEditor() {
  const route = useRoute()
  const router = useRouter()

  const projectId = computed(() => Number(route.params.id))
  const stageId = computed(() => Number(route.params.sid))

  const stage = ref<Stage3dStageView | null>(null)
  const doc = ref<Stage3dDoc | null>(null)
  const name = ref('')
  const savedSnapshot = ref('')
  const models = ref<Stage3dModelAsset[]>([])
  const renders = ref<Asset[]>([])
  const loadingRenders = ref(false)

  const loading = ref(false)
  const err = ref('')
  const notice = ref('')
  const noticeBad = ref(false)
  const saving = ref(false)
  const rendering = ref(false)
  const uploading = ref(false)
  const importingCharacter = ref(false)

  const selection = ref<Stage3dSelection>(null)
  const transformMode = ref<Stage3dTransformMode>('translate')
  const cameraView = ref(false)
  const aspect = ref<Stage3dAspectKey>(readStoredAspect())
  // 触发器只显示画幅名，像素尺寸走选项副列：整串并排会把工具条右侧动作组挤到第二行
  const aspectOptions = STAGE3D_ASPECTS.map((a) => ({
    value: a.key,
    label: a.label,
    detail: `${a.width}×${a.height}`,
  }))
  const aspectMeta = computed(
    () =>
      STAGE3D_ASPECTS.find((a) => a.key === aspect.value) ?? STAGE3D_ASPECTS[0],
  )

  const lastRender = ref<{ id: number; name: string; url: string } | null>(null)

  const envPreset = computed<Stage3dEnvPresetKey>(() => {
    const env = doc.value?.environment
    if (!env) return 'custom'
    const bg = env.background.toLowerCase()
    const ground = env.ground.color.toLowerCase()
    const lights = lightingKey(env.lighting)
    const hit = STAGE3D_ENV_PRESETS.find(
      (p) =>
        p.background === bg &&
        p.ground === ground &&
        p.groundOpacity === (env.ground.opacity ?? 100) &&
        p.exposure === (env.exposure ?? 1) &&
        lightingKey(p.lighting) === lights,
    )
    return hit?.key ?? 'custom'
  })

  const history = ref<string[]>([])
  const historyIdx = ref(-1)
  let historyTimer: ReturnType<typeof setTimeout> | null = null
  let restoringHistory = false

  const canUndo = computed(() => historyIdx.value > 0)
  const canRedo = computed(() => historyIdx.value < history.value.length - 1)

  function resetHistory(): void {
    if (historyTimer) {
      clearTimeout(historyTimer)
      historyTimer = null
    }
    history.value = doc.value ? [JSON.stringify(doc.value)] : []
    historyIdx.value = doc.value ? 0 : -1
  }

  function commitPendingHistory(): void {
    if (historyTimer) {
      clearTimeout(historyTimer)
      historyTimer = null
    }
    if (!doc.value) return
    const snap = JSON.stringify(doc.value)
    if (snap === history.value[historyIdx.value]) return
    const next = history.value.slice(0, historyIdx.value + 1)
    next.push(snap)
    if (next.length > MAX_HISTORY) next.shift()
    history.value = next
    historyIdx.value = next.length - 1
  }

  function restoreHistory(idx: number): void {
    const snap = history.value[idx]
    if (snap === undefined || !doc.value) return
    historyIdx.value = idx
    restoringHistory = true
    doc.value = JSON.parse(snap) as Stage3dDoc
    const cur = selection.value
    if (cur) {
      const alive =
        cur.kind === 'actor'
          ? doc.value.actors.some((a) => a.id === cur.id)
          : doc.value.cameras.some((c) => c.id === cur.id)
      if (!alive) selection.value = null
    }
    void nextTick(() => {
      restoringHistory = false
    })
  }

  function undo(): void {
    commitPendingHistory()
    if (historyIdx.value <= 0) return
    restoreHistory(historyIdx.value - 1)
  }

  function redo(): void {
    // 防抖窗口内的新改动还没有入栈，此时重做分支已失效
    if (historyTimer) return
    if (historyIdx.value >= history.value.length - 1) return
    restoreHistory(historyIdx.value + 1)
  }

  watch(
    doc,
    () => {
      if (!doc.value || restoringHistory) return
      if (historyTimer) clearTimeout(historyTimer)
      historyTimer = setTimeout(commitPendingHistory, HISTORY_DEBOUNCE_MS)
    },
    { deep: true },
  )

  watch(aspect, (key) => {
    try {
      localStorage.setItem(ASPECT_STORAGE_KEY, key)
    } catch {
      /* 存储不可用时仅本次会话生效 */
    }
  })

  const dirty = computed(
    () =>
      !!doc.value && snapshotOf(name.value, doc.value) !== savedSnapshot.value,
  )
  const selectedActor = computed<Stage3dActor | null>(() => {
    const s = selection.value
    if (!s || s.kind !== 'actor' || !doc.value) return null
    return doc.value.actors.find((a) => a.id === s.id) ?? null
  })
  const selectedCamera = computed<Stage3dCamera | null>(() => {
    const s = selection.value
    if (!s || s.kind !== 'camera' || !doc.value) return null
    return doc.value.cameras.find((c) => c.id === s.id) ?? null
  })
  const activeCamera = computed<Stage3dCamera | null>(() => {
    const d = doc.value
    if (!d) return null
    return (
      d.cameras.find((c) => c.id === d.activeCameraId) ?? d.cameras[0] ?? null
    )
  })

  function setNotice(text: string, bad = false): void {
    notice.value = text
    noticeBad.value = bad
  }

  /** 本项目导演台渲染图列表（拍照登记的资产）；失败保留旧列表，不阻断编辑 */
  async function loadRenders(): Promise<void> {
    loadingRenders.value = true
    try {
      const r = await projectApi.assets(
        projectId.value,
        '?kind=image&purpose=stage3d_render&limit=80',
      )
      renders.value = r.items
    } catch {
      /* 列表拉取失败静默：视口与编辑不受影响 */
    } finally {
      loadingRenders.value = false
    }
  }

  async function load(): Promise<void> {
    if (!Number.isInteger(stageId.value) || stageId.value <= 0) {
      err.value = '舞台 id 非法'
      return
    }
    loading.value = true
    err.value = ''
    try {
      const [sr, mr] = await Promise.all([
        stage3dApi.get(stageId.value),
        stage3dApi
          .models(projectId.value)
          .catch(() => ({ items: [] as Stage3dModelAsset[] })),
      ])
      stage.value = sr.stage
      doc.value = cloneDoc(sr.stage.doc)
      name.value = sr.stage.name
      savedSnapshot.value = snapshotOf(sr.stage.name, sr.stage.doc)
      models.value = mr.items
      resetHistory()
      void loadRenders()
    } catch (e) {
      err.value = e instanceof Error ? e.message : String(e)
    } finally {
      loading.value = false
    }
  }

  /** 保存时把正在播放的动作按当前帧定格进文档：打开舞台复现的就是保存那一刻的姿势 */
  async function save(engine?: Stage3dEngine): Promise<boolean> {
    if (!doc.value || saving.value) return false
    const cleanName = name.value.trim()
    if (!cleanName) {
      setNotice('舞台名称不能为空', true)
      return false
    }
    if (engine) {
      for (const a of doc.value.actors) {
        if (!a.motionRef) continue
        const info = engine.getMotionInfo(a.id)
        if (info?.ready) a.motionTime = Math.round(info.time * 1000) / 1000
      }
    }
    saving.value = true
    try {
      const r = await stage3dApi.update(stageId.value, {
        name: cleanName,
        doc: cloneDoc(doc.value),
      })
      stage.value = r.stage
      name.value = r.stage.name
      savedSnapshot.value = snapshotOf(r.stage.name, r.stage.doc)
      setNotice('舞台已保存')
      return true
    } catch (e) {
      setNotice(`保存失败：${e instanceof Error ? e.message : String(e)}`, true)
      return false
    } finally {
      saving.value = false
    }
  }

  async function renderPhoto(engine: Stage3dEngine): Promise<void> {
    const d = doc.value
    if (!d || rendering.value) return
    const cam = activeCamera.value
    if (!cam) {
      setNotice('至少需要一个机位才能拍照', true)
      return
    }
    rendering.value = true
    try {
      const meta = aspectMeta.value
      const photo = engine.renderPhoto(meta.width, meta.height)
      const r = await stage3dApi.render(stageId.value, {
        cameraId: cam.id,
        dataUrl: photo.dataUrl,
        width: photo.width,
        height: photo.height,
      })
      stage.value = r.stage
      // 登记回执是窄类型，列表接口才给完整资产行：刷新一次让图片页签与预览器数据同形
      void loadRenders()
      lastRender.value = {
        id: r.asset.id,
        name: r.asset.name,
        url: r.asset.urls.thumb ?? r.asset.urls.file,
      }
      setNotice(
        `已登记渲染图「${r.asset.name}」，可在资产库/画布/分镜中作为图片使用`,
      )
    } catch (e) {
      setNotice(`渲染失败：${e instanceof Error ? e.message : String(e)}`, true)
    } finally {
      rendering.value = false
    }
  }

  function pushActor(patch: Partial<Stage3dActor> = {}): void {
    const d = doc.value
    if (!d) return
    if (d.actors.length >= 64) {
      setNotice('角色数量已达上限（64）', true)
      return
    }
    const id = `actor-${Date.now().toString(36)}-${d.actors.length + 1}`
    const actor: Stage3dActor = {
      id,
      name: `角色 ${d.actors.length + 1}`,
      modelAssetId: null,
      modelKind: 'glb',
      entityId: null,
      transform: {
        position: [d.actors.length * 0.9, 0, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
      },
      pose: 'stand',
      color:
        STAGE3D_ACTOR_COLORS[d.actors.length % STAGE3D_ACTOR_COLORS.length]!,
      opacity: 100,
      visible: true,
      locked: false,
      presetRef: null,
      presetKind: null,
      motionRef: null,
      motionTime: null,
      poseAdjust: emptyPoseAdjust(),
      ...patch,
    }
    d.actors.push(actor)
    selection.value = { kind: 'actor', id }
  }

  function addActor(): void {
    pushActor()
  }

  /** 从模型库放置角色：绑定模型资产，名字取文件名去掉扩展名 */
  function addActorFromModel(model: Stage3dModelAsset): void {
    pushActor({
      name: model.name.replace(/\.glb$/i, '').slice(0, 80) || '模型角色',
      modelAssetId: model.id,
    })
  }

  /** 从预设素材库放置：角色按骨架装载、几何体与简模按程序化建模，动作条目不走这里（它是施加项） */
  function addActorFromLibrary(item: Stage3dLibraryItem): void {
    if (item.kind === 'motion') return
    pushActor({
      name: item.name.slice(0, 80),
      presetRef: item.id,
      presetKind: item.kind,
    })
  }

  /** 给预设角色施加/更换动作：落位默认定格首帧，清动作时播放头一并归 null */
  function setActorMotion(
    actorId: string,
    motionRef: string | null,
    motionTime: number | null = 0,
  ): void {
    const a = doc.value?.actors.find((x) => x.id === actorId)
    if (!a) return
    a.motionRef = motionRef
    a.motionTime = motionRef ? motionTime : null
  }

  /** 播放头写回文档（定姿）：非有限值与负数落 0，上限交给契约兜底 */
  function setActorMotionTime(actorId: string, t: number): void {
    const a = doc.value?.actors.find((x) => x.id === actorId)
    if (!a || !a.motionRef) return
    a.motionTime = Number.isFinite(t) && t > 0 ? Math.round(t * 1000) / 1000 : 0
  }

  function removeActor(id: string): void {
    const d = doc.value
    if (!d) return
    d.actors = d.actors.filter((a) => a.id !== id)
    if (selection.value?.kind === 'actor' && selection.value.id === id)
      selection.value = null
  }

  function duplicateActor(id: string): void {
    const d = doc.value
    if (!d) return
    const src = d.actors.find((a) => a.id === id)
    if (!src) return
    if (d.actors.length >= 64) {
      setNotice('角色数量已达上限（64）', true)
      return
    }
    const copy = JSON.parse(JSON.stringify(src)) as Stage3dActor
    copy.id = `actor-${Date.now().toString(36)}-${d.actors.length + 1}`
    copy.name = `${src.name} 副本`.slice(0, 80)
    copy.transform.position[0] =
      Math.round((src.transform.position[0] + 0.6) * 1000) / 1000
    d.actors.push(copy)
    selection.value = { kind: 'actor', id: copy.id }
  }

  function removeSelected(): void {
    const s = selection.value
    if (!s) return
    if (s.kind === 'actor') removeActor(s.id)
    else removeCamera(s.id)
  }

  function addCamera(engine: Stage3dEngine): void {
    const d = doc.value
    if (!d) return
    if (d.cameras.length >= 16) {
      setNotice('机位数量已达上限（16）', true)
      return
    }
    const pose = engine.getPreviewPose()
    const id = `camera-${Date.now().toString(36)}-${d.cameras.length + 1}`
    const cam: Stage3dCamera = {
      id,
      name: `机位 ${d.cameras.length + 1}`,
      position: pose.position,
      lookAt: pose.lookAt,
      fov: 45,
      roll: 0,
      locked: false,
    }
    d.cameras.push(cam)
    d.activeCameraId = id
    selection.value = { kind: 'camera', id }
  }

  /**
   * 按机位预设新建机位：固定姿态直接取实测值（含倾斜），重名时追加序号，新机位设为当前并选中。
   * 角色锚定预设（过肩镜头）必须先在场景里选中前景角色：机位位置 = 角色位置 + 实测偏移；
   * 注视点实测是随点击变化的交互值、不录常量，这里取与机位同高的角色轴心平视（之后可在属性面板再调）。
   */
  function addCameraFromPreset(preset: Stage3dCameraPreset): void {
    const d = doc.value
    if (!d) return
    let pose = preset.pose ?? null
    if (!pose && preset.anchorPose) {
      const actor = selectedActor.value
      if (!actor) {
        setNotice(`「${preset.name}」需要先选中一个角色作为前景角色`, true)
        return
      }
      const a = actor.transform.position
      const off = preset.anchorPose.offset
      const position: Stage3dVec3 = [
        a[0] + off[0],
        a[1] + off[1],
        a[2] + off[2],
      ]
      pose = {
        position,
        lookAt: [a[0], position[1], a[2]],
        fov: preset.anchorPose.fov,
        roll: preset.anchorPose.roll,
      }
    }
    if (!pose) return
    if (d.cameras.length >= 16) {
      setNotice('机位数量已达上限（16）', true)
      return
    }
    const taken = new Set(d.cameras.map((c) => c.name))
    let name = preset.name
    for (let n = 2; taken.has(name); n += 1) name = `${preset.name} ${n}`
    const id = `camera-${Date.now().toString(36)}-${d.cameras.length + 1}`
    const cam: Stage3dCamera = {
      id,
      name,
      position: [pose.position[0], pose.position[1], pose.position[2]],
      lookAt: [pose.lookAt[0], pose.lookAt[1], pose.lookAt[2]],
      fov: pose.fov,
      roll: pose.roll,
      locked: false,
    }
    d.cameras.push(cam)
    d.activeCameraId = id
    selection.value = { kind: 'camera', id }
    setNotice(`已按预设「${preset.name}」新建机位`)
  }

  /** 机位可以删到零：新建舞台本就没有预置机位，拍照与运镜在零机位时各自拒绝，不必留一个占位机位 */
  function removeCamera(id: string): void {
    const d = doc.value
    if (!d) return
    d.cameras = d.cameras.filter((c) => c.id !== id)
    if (d.activeCameraId === id) d.activeCameraId = d.cameras[0]?.id ?? null
    if (selection.value?.kind === 'camera' && selection.value.id === id)
      selection.value = null
  }

  function setActiveCamera(id: string): void {
    if (!doc.value) return
    doc.value.activeCameraId = id
  }

  function usePreviewAsCamera(cameraId: string, engine: Stage3dEngine): void {
    const cam = doc.value?.cameras.find((c) => c.id === cameraId)
    if (!cam) return
    const pose = engine.getPreviewPose()
    cam.position = pose.position
    cam.lookAt = pose.lookAt
    // 编辑视角没有倾斜，写回时一并归零，避免旧倾斜残留在新取景上
    cam.roll = 0
    setNotice(`已用当前编辑视角更新「${cam.name}」`)
  }

  function addLight(type: Stage3dLight['type']): void {
    const d = doc.value
    if (!d) return
    if (d.environment.lighting.length >= 12) {
      setNotice('灯光数量已达上限（12）', true)
      return
    }
    const light: Stage3dLight = {
      type,
      color: '#ffffff',
      intensity: LIGHT_DEFAULT_INTENSITY[type],
      shadow: true,
    }
    if (type !== 'ambient') light.position = [3, 5, 4]
    d.environment.lighting.push(light)
  }

  function removeLight(index: number): void {
    doc.value?.environment.lighting.splice(index, 1)
  }

  /** 切换角色在视口与出图里的可见性：只翻转 visible 标记，不动其它字段 */
  function setActorVisible(id: string, visible: boolean): void {
    const a = doc.value?.actors.find((x) => x.id === id)
    if (a) a.visible = visible
  }

  /** 切换角色锁定：锁定后不挂变换 gizmo，也不能在视口直接点选 */
  function setActorLocked(id: string, locked: boolean): void {
    const a = doc.value?.actors.find((x) => x.id === id)
    if (a) a.locked = locked
  }

  /** 切换机位锁定：锁定后不挂变换 gizmo，也不能在视口直接点选 */
  function setCameraLocked(id: string, locked: boolean): void {
    const cam = doc.value?.cameras.find((c) => c.id === id)
    if (cam) cam.locked = locked
  }

  function applyEnvPreset(key: string): void {
    const d = doc.value
    const preset = STAGE3D_ENV_PRESETS.find((p) => p.key === key)
    if (!d || !preset) return
    d.environment.background = preset.background
    d.environment.ground.color = preset.ground
    d.environment.ground.opacity = preset.groundOpacity
    d.environment.exposure = preset.exposure
    d.environment.lighting = preset.lighting.map((l) => ({
      ...l,
      shadow: l.shadow ?? true,
      ...(l.position
        ? { position: [l.position[0], l.position[1], l.position[2]] }
        : {}),
    }))
  }

  /** 属性面板里换绑模型资产：装载格式跟着正文扩展名走，否则 FBX 正文会被 GLTF 加载器读废 */
  function addActorModel(actor: Stage3dActor, rawId: string): void {
    const n = Number(rawId)
    const asset =
      Number.isInteger(n) && n > 0
        ? models.value.find((m) => m.id === n)
        : undefined
    actor.modelAssetId = asset ? asset.id : null
    actor.modelKind =
      asset && /\.fbx$/i.test(asset.ext ?? asset.name) ? 'fbx' : 'glb'
  }

  async function uploadModels(files: File[]): Promise<void> {
    if (files.length === 0 || uploading.value) return
    uploading.value = true
    try {
      const r = await stage3dApi.uploadModels(projectId.value, files)
      const known = new Map(models.value.map((m) => [m.id, m]))
      for (const item of r.items) known.set(item.id, item)
      models.value = [...known.values()]
      setNotice(`已上传模型：${r.items.map((x) => x.name).join('、')}`)
    } catch (e) {
      setNotice(
        `模型上传失败：${e instanceof Error ? e.message : String(e)}`,
        true,
      )
    } finally {
      uploading.value = false
    }
  }

  /**
   * 角色素材的放置缩放系数：用户选定身高 ÷ 正文按厘米换算的原始身高。
   * 量测值缺失或不成数时按 1 放——宁可原样进站，也不猜一个比例把人台撑歪。
   */
  function characterScale(asset: Stage3dModelAsset): number {
    const params = asset.params ?? {}
    const height = Number(params['heightM'])
    const detected = Number(params['detectedM'])
    if (
      !Number.isFinite(height) ||
      !Number.isFinite(detected) ||
      height <= 0 ||
      detected <= 0
    )
      return 1
    return Math.round((height / detected) * 1000) / 1000
  }

  /** 从「我的素材」放置导入角色：按 FBX 骨架装载，缩放落进 transform（可再手动调） */
  function addActorFromCharacter(asset: Stage3dModelAsset): void {
    const k = characterScale(asset)
    pushActor({
      name: asset.name.replace(/\.fbx$/i, '').slice(0, 80) || '导入角色',
      modelAssetId: asset.id,
      modelKind: 'fbx',
      transform: {
        position: [doc.value ? doc.value.actors.length * 0.9 : 0, 0, 0],
        rotation: [0, 0, 0],
        scale: [k, k, k],
      },
    })
  }

  /**
   * 保存导入角色：把体检过的 FBX 连同量测回执交给服务端登记，成功后把新资产并进素材列表。
   * 返回资产行供弹窗提示，失败抛给调用方显示原因（这里不吞错：弹窗要留在原地让用户改名称/高度）。
   * 只入库不进场——放置是「我的素材」卡片上的另一个动作，保存不该顺手改动场景。
   */
  async function importCharacter(input: {
    file: File
    name: string
    heightM: number
    detectedM: number | null
    bones: number
  }): Promise<Stage3dModelAsset> {
    importingCharacter.value = true
    try {
      const r = await stage3dApi.importCharacter(projectId.value, input)
      const known = new Map(models.value.map((m) => [m.id, m]))
      known.set(r.asset.id, r.asset)
      models.value = [...known.values()]
      setNotice(`已保存角色「${r.asset.name}」到我的素材`)
      return r.asset
    } finally {
      importingCharacter.value = false
    }
  }

  function backToList(): void {
    void router.push(`/projects/${projectId.value}/stage3d`)
  }

  const vecHelper = (arr: Stage3dVec3, idx: number, value: number): void => {
    arr[idx] = Number.isFinite(value) ? value : 0
  }

  return {
    projectId,
    stageId,
    stage,
    doc,
    name,
    models,
    renders,
    loadingRenders,
    loadRenders,
    loading,
    err,
    notice,
    noticeBad,
    saving,
    rendering,
    uploading,
    importingCharacter,
    selection,
    transformMode,
    cameraView,
    aspect,
    aspectOptions,
    aspectMeta,
    envPreset,
    envPresetOptions: STAGE3D_ENV_PRESET_OPTIONS,
    lastRender,
    dirty,
    canUndo,
    canRedo,
    selectedActor,
    selectedCamera,
    activeCamera,
    load,
    save,
    renderPhoto,
    undo,
    redo,
    addActor,
    addActorFromModel,
    addActorFromCharacter,
    importCharacter,
    addActorFromLibrary,
    setActorMotion,
    setActorMotionTime,
    removeActor,
    setActorVisible,
    setActorLocked,
    setCameraLocked,
    duplicateActor,
    removeSelected,
    addCamera,
    addCameraFromPreset,
    removeCamera,
    setActiveCamera,
    usePreviewAsCamera,
    addLight,
    removeLight,
    applyEnvPreset,
    addActorModel,
    uploadModels,
    backToList,
    vecHelper,
    setNotice,
  }
}
