/**
 * 3D 导演台 Three.js 引擎：场景渲染、灯光/地面、内置人台与 GLB 模型、机位预演、变换 gizmo 与机位出图。
 * Vue 外壳只持有文档状态；本模块按文档增量同步场景对象，并把选择 / 变换事件回传外壳写回文档。
 */
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import type { Stage3dActor, Stage3dDoc, Stage3dVec3 } from '../../lib/types'

export type Stage3dSelection = { kind: 'actor' | 'camera'; id: string } | null
export type Stage3dTransformMode = 'translate' | 'rotate' | 'scale'

export interface Stage3dLabelPoint {
  id: string
  name: string
  x: number
  y: number
}

export interface Stage3dEngineCallbacks {
  onSelect: (sel: Stage3dSelection) => void
  onActorTransform: (id: string, transform: Stage3dActor['transform']) => void
  onCameraPosition: (id: string, position: Stage3dVec3) => void
  onLabels?: (points: Stage3dLabelPoint[]) => void
  onError?: (message: string) => void
}

export interface Stage3dEngine {
  setDoc: (doc: Stage3dDoc) => void
  setSelection: (sel: Stage3dSelection) => void
  setTransformMode: (mode: Stage3dTransformMode) => void
  setCameraView: (on: boolean) => void
  setViewAspect: (aspect: number) => void
  setPip: (on: boolean) => void
  resetView: () => void
  getPreviewPose: () => { position: Stage3dVec3; lookAt: Stage3dVec3 }
  renderPhoto: (
    width?: number,
    height?: number,
  ) => { dataUrl: string; width: number; height: number }
  dispose: () => void
}

const DEG = Math.PI / 180

export interface Stage3dRect {
  x: number
  y: number
  w: number
  h: number
}

/** 视口内居中内接指定宽高比的矩形；外壳取景框与引擎渲染矩形共用同一算法，保证所见即出图 */
export function fitAspectRect(
  viewW: number,
  viewH: number,
  aspect: number,
): Stage3dRect {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9
  let w = Math.max(1, viewW)
  let h = w / safeAspect
  if (h > viewH) {
    h = Math.max(1, viewH)
    w = h * safeAspect
  }
  const rw = Math.round(w)
  const rh = Math.round(h)
  return {
    x: Math.max(0, Math.round((viewW - rw) / 2)),
    y: Math.max(0, Math.round((viewH - rh) / 2)),
    w: rw,
    h: rh,
  }
}

/** 导演视角下的镜头预览小窗：贴视口右上角，按画幅比缩放，过矮时以半高为限 */
export function pipRect(
  viewW: number,
  viewH: number,
  aspect: number,
): Stage3dRect {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9
  const margin = 12
  let w = Math.min(320, Math.max(160, Math.round(viewW * 0.28)))
  let h = w / safeAspect
  const maxH = Math.max(90, Math.round(viewH * 0.5))
  if (h > maxH) {
    h = maxH
    w = h * safeAspect
  }
  const rw = Math.round(w)
  const rh = Math.round(h)
  return {
    x: Math.max(0, viewW - rw - margin),
    y: margin,
    w: rw,
    h: rh,
  }
}

function v3(a: Stage3dVec3): THREE.Vector3 {
  return new THREE.Vector3(a[0], a[1], a[2])
}

function r2(n: number): number {
  return Math.round(n * 1000) / 1000
}

function disposeObject(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh
    if (mesh.geometry) mesh.geometry.dispose()
    const mat = (
      mesh as unknown as { material?: THREE.Material | THREE.Material[] }
    ).material
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose())
    else if (mat) mat.dispose()
  })
}

function enableMeshShadows(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      obj.castShadow = true
      obj.receiveShadow = true
    }
  })
}

function buildMannequin(
  color: string,
  pose: Stage3dActor['pose'],
): THREE.Group {
  const g = new THREE.Group()
  const mat = new THREE.MeshStandardMaterial({
    color,
    roughness: 0.72,
    metalness: 0.06,
  })
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.26, 0.72, 6, 16), mat)
  body.position.y = 1.08
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.19, 20, 16), mat)
  head.position.y = 1.76
  const legGeo = new THREE.CylinderGeometry(0.09, 0.08, 0.74, 12)
  const legL = new THREE.Mesh(legGeo, mat)
  legL.position.set(-0.13, 0.37, 0)
  const legR = new THREE.Mesh(legGeo, mat)
  legR.position.set(0.13, 0.37, 0)
  const armGeo = new THREE.CylinderGeometry(0.07, 0.06, 0.62, 12)
  const armL = new THREE.Mesh(armGeo, mat)
  armL.position.set(-0.36, 1.2, 0)
  armL.rotation.z = pose === 'custom' ? 1.2 : 0.16
  const armR = new THREE.Mesh(armGeo, mat)
  armR.position.set(0.36, 1.2, 0)
  armR.rotation.z = pose === 'custom' ? -1.2 : -0.16
  g.add(body, head, legL, legR, armL, armR)
  enableMeshShadows(g)
  g.userData.mat = mat
  return g
}

function buildCameraMarker(color: string): THREE.Group {
  const g = new THREE.Group()
  const geo = new THREE.ConeGeometry(0.14, 0.38, 4)
  geo.rotateX(-Math.PI / 2)
  const mat = new THREE.MeshStandardMaterial({
    color,
    roughness: 0.5,
    metalness: 0.2,
  })
  const cone = new THREE.Mesh(geo, mat)
  g.add(cone)
  enableMeshShadows(g)
  g.userData.mat = mat
  return g
}

export function createStage3dEngine(
  container: HTMLElement,
  canvas: HTMLCanvasElement,
  cb: Stage3dEngineCallbacks,
): Stage3dEngine {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    preserveDrawingBuffer: true,
  })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFSoftShadowMap
  const dpr = renderer.getPixelRatio()

  const scene = new THREE.Scene()
  const previewCamera = new THREE.PerspectiveCamera(45, 1, 0.05, 500)
  previewCamera.position.set(4, 2.6, 6)
  const shotCamera = new THREE.PerspectiveCamera(45, 1, 0.05, 500)

  const groundRoot = new THREE.Group()
  const lightsRoot = new THREE.Group()
  const actorsRoot = new THREE.Group()
  const camerasRoot = new THREE.Group()
  scene.add(groundRoot, lightsRoot, actorsRoot, camerasRoot)

  const orbit = new OrbitControls(previewCamera, canvas)
  orbit.target.set(0, 1, 0)
  orbit.enableDamping = true
  orbit.dampingFactor = 0.08
  orbit.update()

  const transform = new TransformControls(previewCamera, canvas)
  const transformHelper = transform.getHelper()
  scene.add(transformHelper)
  const tcEvents = transform as unknown as {
    addEventListener: (
      name: string,
      fn: (e: { value?: unknown }) => void,
    ) => void
  }
  tcEvents.addEventListener('dragging-changed', (e) => {
    orbit.enabled = !e.value
  })
  tcEvents.addEventListener('objectChange', () => {
    const obj = transform.object
    if (!obj) return
    const actorId = obj.userData['actorId']
    if (typeof actorId === 'string') {
      cb.onActorTransform(actorId, {
        position: [r2(obj.position.x), r2(obj.position.y), r2(obj.position.z)],
        rotation: [
          r2(obj.rotation.x / DEG),
          r2(obj.rotation.y / DEG),
          r2(obj.rotation.z / DEG),
        ],
        scale: [r2(obj.scale.x), r2(obj.scale.y), r2(obj.scale.z)],
      })
      return
    }
    const cameraId = obj.userData['cameraId']
    if (typeof cameraId === 'string') {
      cb.onCameraPosition(cameraId, [
        r2(obj.position.x),
        r2(obj.position.y),
        r2(obj.position.z),
      ])
    }
  })

  let doc: Stage3dDoc | null = null
  let selection: Stage3dSelection = null
  let cameraView = false
  let pipEnabled = false
  let viewAspect = 16 / 9
  let viewW = 1
  let viewH = 1
  let labelClock = 0
  let labelsInView = false
  let disposed = false
  let loadSeq = 0

  const actorGroups = new Map<string, THREE.Group>()
  const cameraMarkers = new Map<string, THREE.Group>()
  const modelLoadTokens = new Map<string, number>()

  function applyActorTransform(group: THREE.Group, actor: Stage3dActor): void {
    const t = actor.transform
    group.position.set(t.position[0], t.position[1], t.position[2])
    group.rotation.set(
      t.rotation[0] * DEG,
      t.rotation[1] * DEG,
      t.rotation[2] * DEG,
    )
    group.scale.set(t.scale[0] || 1, t.scale[1] || 1, t.scale[2] || 1)
  }

  function loadActorModel(group: THREE.Group, actor: Stage3dActor): void {
    const assetId = actor.modelAssetId
    const token = ++loadSeq
    modelLoadTokens.set(actor.id, token)
    group.userData['loadingAssetId'] = assetId
    if (assetId == null) return
    const loader = new GLTFLoader()
    loader
      .loadAsync(`/api/v1/assets/${assetId}/file`)
      .then((gltf) => {
        if (disposed || modelLoadTokens.get(actor.id) !== token) return
        const holder = new THREE.Group()
        holder.add(gltf.scene)
        enableMeshShadows(gltf.scene)
        // 载入的模型与内置人台共用同一变换组：只替换子内容，保留 group 的 actorId 与变换
        for (const child of [...group.children]) {
          disposeObject(child)
          group.remove(child)
        }
        group.add(holder)
        group.userData['modelLoadedMarker'] = token
      })
      .catch((err: unknown) => {
        if (disposed || modelLoadTokens.get(actor.id) !== token) return
        cb.onError?.(
          `模型资产 #${assetId} 加载失败，已保留内置人台（${err instanceof Error ? err.message : String(err)}）`,
        )
      })
  }

  function actorContentKey(actor: Stage3dActor): string {
    // GLB 模型的外观由资产决定（颜色/姿态只作用于内置人台），避免改色触发模型重载
    return actor.modelAssetId != null
      ? `glb:${actor.modelAssetId}`
      : `builtin:${actor.pose}:${actor.color}`
  }

  function rebuildActorContent(group: THREE.Group, actor: Stage3dActor): void {
    for (const child of [...group.children]) {
      disposeObject(child)
      group.remove(child)
    }
    const mat = group.userData['mat'] as THREE.Material | undefined
    if (mat) mat.dispose()
    const mannequin = buildMannequin(actor.color, actor.pose)
    for (const child of [...mannequin.children]) group.add(child)
    group.userData['mat'] = mannequin.userData['mat'] as THREE.Material
    group.userData['contentKey'] = actorContentKey(actor)
    if (actor.modelAssetId != null) loadActorModel(group, actor)
  }

  function syncActors(next: Stage3dDoc): void {
    const alive = new Set(next.actors.map((a) => a.id))
    for (const [id, group] of actorGroups) {
      if (alive.has(id)) continue
      actorsRoot.remove(group)
      if (transform.object === group) transform.detach()
      disposeObject(group)
      actorGroups.delete(id)
    }
    for (const actor of next.actors) {
      let group = actorGroups.get(actor.id)
      if (!group) {
        group = new THREE.Group()
        group.userData['actorId'] = actor.id
        actorGroups.set(actor.id, group)
        actorsRoot.add(group)
      }
      group.name = actor.name
      const contentKey = actorContentKey(actor)
      if (group.userData['contentKey'] !== contentKey) {
        if (transform.object === group) transform.detach()
        rebuildActorContent(group, actor)
      }
      applyActorTransform(group, actor)
    }
  }

  function syncCameras(next: Stage3dDoc): void {
    const alive = new Set(next.cameras.map((c) => c.id))
    for (const [id, marker] of cameraMarkers) {
      if (alive.has(id)) continue
      camerasRoot.remove(marker)
      if (transform.object === marker) transform.detach()
      disposeObject(marker)
      cameraMarkers.delete(id)
    }
    for (const cam of next.cameras) {
      let marker = cameraMarkers.get(cam.id)
      const color = cam.id === next.activeCameraId ? '#fbbf24' : '#60a5fa'
      if (!marker) {
        marker = buildCameraMarker(color)
        marker.userData['cameraId'] = cam.id
        cameraMarkers.set(cam.id, marker)
        camerasRoot.add(marker)
      } else {
        const mat = marker.userData['mat'] as
          THREE.MeshStandardMaterial | undefined
        mat?.color.set(color)
      }
      marker.name = cam.name
      marker.position.set(cam.position[0], cam.position[1], cam.position[2])
      marker.lookAt(cam.lookAt[0], cam.lookAt[1], cam.lookAt[2])
    }
  }

  function syncEnvironment(next: Stage3dDoc): void {
    scene.background = new THREE.Color(next.environment.background)
    const ground = next.environment.ground
    if (groundRoot.children.length === 0) {
      const planeGeo = new THREE.PlaneGeometry(24, 24)
      planeGeo.rotateX(-Math.PI / 2)
      const plane = new THREE.Mesh(
        planeGeo,
        new THREE.MeshStandardMaterial({
          color: ground.color,
          roughness: 0.95,
        }),
      )
      plane.position.y = -0.002
      plane.name = 'ground-plane'
      plane.receiveShadow = true
      const grid = new THREE.GridHelper(24, 24, 0x667085, 0x3b4252)
      grid.name = 'ground-grid'
      grid.position.y = 0.001
      groundRoot.add(plane, grid)
    }
    const plane = groundRoot.getObjectByName('ground-plane') as
      THREE.Mesh | undefined
    const grid = groundRoot.getObjectByName('ground-grid')
    if (plane) {
      const mat = plane.material as THREE.MeshStandardMaterial
      mat.color.set(ground.color)
      plane.visible = ground.visible
    }
    if (grid) grid.visible = ground.visible && ground.grid
  }

  function syncLights(next: Stage3dDoc): void {
    for (const child of [...lightsRoot.children]) {
      lightsRoot.remove(child)
      const shadow = (child as { shadow?: { dispose: () => void } }).shadow
      shadow?.dispose()
      disposeObject(child)
    }
    for (const l of next.environment.lighting) {
      let light: THREE.Light
      if (l.type === 'ambient') {
        light = new THREE.AmbientLight(l.color, l.intensity)
      } else if (l.type === 'directional') {
        const d = new THREE.DirectionalLight(l.color, l.intensity)
        const p = l.position ?? [4, 6, 5]
        d.position.set(p[0], p[1], p[2])
        // 方向光投影出硬地面上的角色阴影，正交投影范围覆盖整块 24m 地面
        d.castShadow = true
        d.shadow.mapSize.set(2048, 2048)
        d.shadow.camera.left = -14
        d.shadow.camera.right = 14
        d.shadow.camera.top = 14
        d.shadow.camera.bottom = -14
        d.shadow.camera.near = 0.5
        d.shadow.camera.far = 80
        d.shadow.camera.updateProjectionMatrix()
        d.shadow.bias = -0.0005
        light = d
      } else {
        const p = new THREE.PointLight(l.color, l.intensity, 0, 2)
        const pos = l.position ?? [2, 3, 2]
        p.position.set(pos[0], pos[1], pos[2])
        light = p
      }
      lightsRoot.add(light)
    }
  }

  function syncShotCamera(next: Stage3dDoc): void {
    const active =
      next.cameras.find((c) => c.id === next.activeCameraId) ?? next.cameras[0]
    if (!active) return
    shotCamera.fov = active.fov
    shotCamera.position.set(
      active.position[0],
      active.position[1],
      active.position[2],
    )
    shotCamera.lookAt(active.lookAt[0], active.lookAt[1], active.lookAt[2])
    shotCamera.updateProjectionMatrix()
  }

  function syncSelection(): void {
    if (!selection || cameraView) {
      transform.detach()
      return
    }
    const target =
      selection.kind === 'actor'
        ? actorGroups.get(selection.id)
        : cameraMarkers.get(selection.id)
    if (target) transform.attach(target)
    else transform.detach()
  }

  function resize(): void {
    const w = Math.max(1, container.clientWidth)
    const h = Math.max(1, container.clientHeight)
    viewW = w
    viewH = h
    renderer.setSize(w, h, false)
    previewCamera.aspect = w / h
    previewCamera.updateProjectionMatrix()
    shotCamera.aspect = viewAspect
    shotCamera.updateProjectionMatrix()
  }
  const ro = new ResizeObserver(() => resize())
  ro.observe(container)
  resize()

  // 拾取：仅区分「点击」（位移 < 4px）与 orbit 拖拽；gizmo 拖拽中不触发选择
  let downX = 0
  let downY = 0
  const raycaster = new THREE.Raycaster()
  const ndc = new THREE.Vector2()
  function onPointerDown(e: PointerEvent): void {
    downX = e.clientX
    downY = e.clientY
  }
  function onPointerUp(e: PointerEvent): void {
    if (cameraView) return
    const moved = Math.hypot(e.clientX - downX, e.clientY - downY)
    if (moved >= 4) return
    if (transform.dragging) return
    const rect = canvas.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return
    ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1
    ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1
    raycaster.setFromCamera(ndc, previewCamera)
    const actorHits = raycaster.intersectObjects(actorsRoot.children, true)
    if (actorHits.length > 0) {
      const id = findAncestorData(actorHits[0]!.object, 'actorId')
      if (id) {
        cb.onSelect({ kind: 'actor', id })
        return
      }
    }
    const camHits = raycaster.intersectObjects(camerasRoot.children, true)
    if (camHits.length > 0) {
      const id = findAncestorData(camHits[0]!.object, 'cameraId')
      if (id) {
        cb.onSelect({ kind: 'camera', id })
        return
      }
    }
    cb.onSelect(null)
  }
  canvas.addEventListener('pointerdown', onPointerDown)
  canvas.addEventListener('pointerup', onPointerUp)

  // 机位视角按画幅比在画布内居中渲染，画幅外由外壳取景遮罩遮住，所见即出图范围
  function renderCameraView(): void {
    const rect = fitAspectRect(viewW, viewH, viewAspect)
    const glY = viewH - rect.y - rect.h
    shotCamera.aspect = rect.w / Math.max(1, rect.h)
    shotCamera.updateProjectionMatrix()
    renderer.setScissorTest(true)
    renderer.setViewport(rect.x, glY, rect.w, rect.h)
    renderer.setScissor(rect.x, glY, rect.w, rect.h)
    renderer.render(scene, shotCamera)
    renderer.setScissorTest(false)
  }
  // 导演视角下的镜头预览小窗：复用机位相机与当前画幅，渲染期间隐藏编辑辅助件
  function renderPip(): void {
    const rect = pipRect(viewW, viewH, viewAspect)
    const glY = viewH - rect.y - rect.h
    const prevHelperVisible = transformHelper.visible
    const prevCamerasVisible = camerasRoot.visible
    transformHelper.visible = false
    camerasRoot.visible = false
    shotCamera.aspect = rect.w / Math.max(1, rect.h)
    shotCamera.updateProjectionMatrix()
    renderer.setScissorTest(true)
    renderer.setViewport(rect.x, glY, rect.w, rect.h)
    renderer.setScissor(rect.x, glY, rect.w, rect.h)
    renderer.render(scene, shotCamera)
    renderer.setScissorTest(false)
    transformHelper.visible = prevHelperVisible
    camerasRoot.visible = prevCamerasVisible
    shotCamera.aspect = viewAspect
    shotCamera.updateProjectionMatrix()
  }

  // 角色名称浮标：把每个角色的头顶位置投影到视口像素坐标，节流回传外壳绘制
  const labelVec = new THREE.Vector3()
  function emitLabels(): void {
    if (!cb.onLabels) return
    if (cameraView) {
      if (labelsInView) {
        labelsInView = false
        cb.onLabels([])
      }
      return
    }
    const points: Stage3dLabelPoint[] = []
    for (const [id, group] of actorGroups) {
      labelVec.set(group.position.x, group.position.y + 2.15, group.position.z)
      labelVec.project(previewCamera)
      if (labelVec.z < -1 || labelVec.z > 1) continue
      const x = (labelVec.x * 0.5 + 0.5) * viewW
      const y = (-labelVec.y * 0.5 + 0.5) * viewH
      if (x < -40 || x > viewW + 40 || y < -40 || y > viewH + 40) continue
      points.push({ id, name: group.name, x: Math.round(x), y: Math.round(y) })
    }
    labelsInView = true
    cb.onLabels(points)
  }

  let raf = 0
  function tick(): void {
    if (disposed) return
    raf = requestAnimationFrame(tick)
    if (!cameraView) orbit.update()
    if (cameraView) {
      renderCameraView()
    } else {
      renderer.setViewport(0, 0, viewW, viewH)
      renderer.render(scene, previewCamera)
      if (pipEnabled) renderPip()
    }
    const now = performance.now()
    if (now - labelClock >= 100) {
      labelClock = now
      emitLabels()
    }
  }
  tick()

  const engine: Stage3dEngine = {
    setDoc(next: Stage3dDoc): void {
      doc = next
      syncEnvironment(next)
      syncLights(next)
      syncActors(next)
      syncCameras(next)
      syncShotCamera(next)
      if (selection) {
        const stillThere =
          selection.kind === 'actor'
            ? next.actors.some((a) => a.id === selection!.id)
            : next.cameras.some((c) => c.id === selection!.id)
        if (!stillThere) {
          selection = null
          transform.detach()
        }
      }
      syncSelection()
    },
    setSelection(sel: Stage3dSelection): void {
      selection = sel
      syncSelection()
    },
    setTransformMode(mode: Stage3dTransformMode): void {
      transform.setMode(mode)
    },
    setCameraView(on: boolean): void {
      cameraView = on
      camerasRoot.visible = !on
      transformHelper.visible = !on
      orbit.enabled = !on
      if (on) transform.detach()
      else syncSelection()
      if (doc) syncShotCamera(doc)
    },
    setViewAspect(aspect: number): void {
      viewAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9
      shotCamera.aspect = viewAspect
      shotCamera.updateProjectionMatrix()
    },
    setPip(on: boolean): void {
      pipEnabled = on
    },
    resetView(): void {
      previewCamera.position.set(4, 2.6, 6)
      orbit.target.set(0, 1, 0)
      orbit.update()
    },
    getPreviewPose(): { position: Stage3dVec3; lookAt: Stage3dVec3 } {
      return {
        position: [
          r2(previewCamera.position.x),
          r2(previewCamera.position.y),
          r2(previewCamera.position.z),
        ],
        lookAt: [r2(orbit.target.x), r2(orbit.target.y), r2(orbit.target.z)],
      }
    },
    renderPhoto(
      width = 1280,
      height = 720,
    ): { dataUrl: string; width: number; height: number } {
      const active =
        doc?.cameras.find((c) => c.id === doc?.activeCameraId) ??
        doc?.cameras[0]
      if (active) {
        shotCamera.fov = active.fov
        shotCamera.position.set(
          active.position[0],
          active.position[1],
          active.position[2],
        )
        shotCamera.lookAt(active.lookAt[0], active.lookAt[1], active.lookAt[2])
      }
      shotCamera.aspect = width / height
      shotCamera.updateProjectionMatrix()
      const prevHelperVisible = transformHelper.visible
      const prevCamerasVisible = camerasRoot.visible
      transformHelper.visible = false
      camerasRoot.visible = false
      renderer.setScissorTest(false)
      renderer.setPixelRatio(1)
      renderer.setSize(width, height, false)
      renderer.setViewport(0, 0, width, height)
      renderer.render(scene, shotCamera)
      const dataUrl = renderer.domElement.toDataURL('image/png')
      renderer.setPixelRatio(dpr)
      resize()
      transformHelper.visible = prevHelperVisible
      camerasRoot.visible = prevCamerasVisible
      if (cameraView) {
        renderCameraView()
      } else {
        renderer.setViewport(0, 0, viewW, viewH)
        renderer.render(scene, previewCamera)
        if (pipEnabled) renderPip()
      }
      return { dataUrl, width, height }
    },
    dispose(): void {
      disposed = true
      cancelAnimationFrame(raf)
      ro.disconnect()
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointerup', onPointerUp)
      transform.detach()
      transform.dispose()
      orbit.dispose()
      for (const group of [...actorsRoot.children, ...camerasRoot.children])
        disposeObject(group)
      disposeObject(groundRoot)
      for (const child of [...lightsRoot.children]) {
        const shadow = (child as { shadow?: { dispose: () => void } }).shadow
        shadow?.dispose()
      }
      disposeObject(lightsRoot)
      renderer.dispose()
    },
  }

  function findAncestorData(
    obj: THREE.Object3D | null,
    key: string,
  ): string | null {
    let cur: THREE.Object3D | null = obj
    while (cur) {
      const v = cur.userData[key]
      if (typeof v === 'string') return v
      cur = cur.parent
    }
    return null
  }

  return engine
}
