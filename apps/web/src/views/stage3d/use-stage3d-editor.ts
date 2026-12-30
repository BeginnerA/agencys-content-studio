/**
 * 3D 导演台编辑器状态与动作：舞台文档加载 / 保存、角色与机位增删改、灯光与环境编辑、
 * GLB 模型上传与渲染图登记。Three.js 场景同步与拾取由 use-stage3d-engine 负责。
 */
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { stage3dApi } from '../../lib/api'
import type {
  Stage3dActor,
  Stage3dCamera,
  Stage3dDoc,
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

const ACTOR_COLORS = [
  '#8b5cf6',
  '#22c55e',
  '#f59e0b',
  '#38bdf8',
  '#f472b6',
  '#f97316',
]

/** 出图画幅预设：机位取景框按选定画幅显示，拍照按对应像素尺寸渲染 */
export const STAGE3D_ASPECTS = [
  {
    key: '16:9',
    label: '16:9 横屏 · 1280×720',
    ratio: 16 / 9,
    width: 1280,
    height: 720,
  },
  {
    key: '9:16',
    label: '9:16 竖屏 · 720×1280',
    ratio: 9 / 16,
    width: 720,
    height: 1280,
  },
  {
    key: '1:1',
    label: '1:1 方图 · 1024×1024',
    ratio: 1,
    width: 1024,
    height: 1024,
  },
] as const

export type Stage3dAspectKey = (typeof STAGE3D_ASPECTS)[number]['key']

/** 灯光强度默认值按类型区分：点光按平方衰减，需要比方向光高一档才可见 */
export const LIGHT_DEFAULT_INTENSITY: Record<Stage3dLight['type'], number> = {
  ambient: 0.6,
  directional: 1.5,
  point: 10,
}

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

  const loading = ref(false)
  const err = ref('')
  const notice = ref('')
  const noticeBad = ref(false)
  const saving = ref(false)
  const rendering = ref(false)
  const uploading = ref(false)

  const selection = ref<Stage3dSelection>(null)
  const transformMode = ref<Stage3dTransformMode>('translate')
  const cameraView = ref(false)
  const aspect = ref<Stage3dAspectKey>(readStoredAspect())
  const aspectOptions = STAGE3D_ASPECTS.map((a) => ({
    value: a.key,
    label: a.label,
  }))
  const aspectMeta = computed(
    () =>
      STAGE3D_ASPECTS.find((a) => a.key === aspect.value) ?? STAGE3D_ASPECTS[0],
  )

  const lastRender = ref<{ id: number; name: string; url: string } | null>(null)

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
    } catch (e) {
      err.value = e instanceof Error ? e.message : String(e)
    } finally {
      loading.value = false
    }
  }

  async function save(): Promise<boolean> {
    if (!doc.value || saving.value) return false
    const cleanName = name.value.trim()
    if (!cleanName) {
      setNotice('舞台名称不能为空', true)
      return false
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

  function addActor(): void {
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
      entityId: null,
      transform: {
        position: [d.actors.length * 0.9, 0, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
      },
      pose: 'stand',
      color: ACTOR_COLORS[d.actors.length % ACTOR_COLORS.length]!,
    }
    d.actors.push(actor)
    selection.value = { kind: 'actor', id }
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
    }
    d.cameras.push(cam)
    d.activeCameraId = id
    selection.value = { kind: 'camera', id }
  }

  function removeCamera(id: string): void {
    const d = doc.value
    if (!d) return
    if (d.cameras.length <= 1) {
      setNotice('至少保留一个机位', true)
      return
    }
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
    }
    if (type !== 'ambient') light.position = [3, 5, 4]
    d.environment.lighting.push(light)
  }

  function removeLight(index: number): void {
    doc.value?.environment.lighting.splice(index, 1)
  }

  function addActorModel(actor: Stage3dActor, rawId: string): void {
    const n = Number(rawId)
    actor.modelAssetId = Number.isInteger(n) && n > 0 ? n : null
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
    loading,
    err,
    notice,
    noticeBad,
    saving,
    rendering,
    uploading,
    selection,
    transformMode,
    cameraView,
    aspect,
    aspectOptions,
    aspectMeta,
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
    removeActor,
    duplicateActor,
    removeSelected,
    addCamera,
    removeCamera,
    setActiveCamera,
    usePreviewAsCamera,
    addLight,
    removeLight,
    addActorModel,
    uploadModels,
    backToList,
    vecHelper,
    setNotice,
  }
}
