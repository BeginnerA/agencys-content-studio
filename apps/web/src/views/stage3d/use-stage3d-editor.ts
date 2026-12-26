/**
 * 3D 导演台编辑器状态与动作：舞台文档加载 / 保存、角色与机位增删改、灯光与环境编辑、
 * GLB 模型上传与渲染图登记。Three.js 场景同步与拾取由 use-stage3d-engine 负责。
 */
import { computed, ref } from 'vue'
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

  const lastRender = ref<{ id: number; name: string; url: string } | null>(null)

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
      const photo = engine.renderPhoto(1280, 720)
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
      intensity: type === 'ambient' ? 0.6 : 1.5,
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
    lastRender,
    dirty,
    selectedActor,
    selectedCamera,
    activeCamera,
    load,
    save,
    renderPhoto,
    addActor,
    removeActor,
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
