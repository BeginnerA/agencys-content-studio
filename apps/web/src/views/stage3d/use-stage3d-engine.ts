/**
 * 3D 导演台 Three.js 引擎：场景渲染、灯光/地面、机位预演、变换 gizmo 与机位出图。
 * Vue 外壳只持有文档状态；本模块按文档增量同步场景对象，并把选择 / 变换事件回传外壳写回文档。
 * 角色实例的外观与动作由素材装载层（use-stage3d-actor-layer）负责，本模块只管把它挂进场景。
 */
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js'
import type {
  Stage3dActor,
  Stage3dDoc,
  Stage3dPoseGroupKey,
  Stage3dVec3,
} from '../../lib/types'
import { buildCameraMarker, disposeObject } from './stage3d-builders'
import {
  cameraMovePose,
  STAGE3D_CAMERA_MOVE_DURATION,
  type Stage3dCameraPose,
} from './stage3d-camera-moves'
import {
  createStage3dActorLayer,
  type Stage3dMotionInfo,
} from './use-stage3d-actor-layer'
import { createStage3dPoseOverlay } from './stage3d-pose-overlay'
import { attachStage3dPoseDrag } from './stage3d-pose-drag'

export type { Stage3dMotionInfo }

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
  onMotionTime?: (id: string, time: number, duration: number) => void
  onCameraMoveEnd?: () => void
  /** 画布上拖动关节点改姿势：回传部位与新的三轴角度 */
  onPoseAdjust?: (
    actorId: string,
    group: Stage3dPoseGroupKey,
    angles: Stage3dVec3,
  ) => void
  onError?: (message: string) => void
}

export interface Stage3dEngine {
  setDoc: (doc: Stage3dDoc) => void
  setSelection: (sel: Stage3dSelection) => void
  setTransformMode: (mode: Stage3dTransformMode) => void
  setCameraView: (on: boolean) => void
  setViewAspect: (aspect: number) => void
  setPip: (on: boolean) => void
  /** 姿势编辑的骨架叠加层：传角色 id 显示，传 null 隐藏 */
  setPoseOverlay: (actorId: string | null) => void
  resetView: () => void
  setMotionPlaying: (actorId: string, playing: boolean) => void
  seekMotion: (actorId: string, t: number) => void
  getMotionInfo: (actorId: string) => Stage3dMotionInfo | null
  /** 运镜预览：从当前机位姿态出发按预设路径播 durationSec 秒（不改文档）；无可用机位返回 false */
  startCameraMove: (moveId: string, durationSec?: number) => boolean
  stopCameraMove: () => void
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
  // three r188 起 PCFSoftShadowMap 已移除，设了只会在控制台刷一条降级警告，直接声明实际生效的 PCF
  renderer.shadowMap.type = THREE.PCFShadowMap
  // 线性色调映射让「曝光」只做亮度倍率，不改材质原有的对比关系；默认文档的曝光 1.05 取自即梦面板
  renderer.toneMapping = THREE.LinearToneMapping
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
  // 运镜预览状态：播放期间每帧用 base + 预设路径覆盖出图相机，不改文档
  let cameraMove: {
    id: string
    t: number
    duration: number
    base: Stage3dCameraPose
  } | null = null

  const actorGroups = new Map<string, THREE.Group>()
  const cameraMarkers = new Map<string, THREE.Group>()
  const layer = createStage3dActorLayer({
    onError: (message) => cb.onError?.(message),
    onMotionTime: (id, time, duration) => cb.onMotionTime?.(id, time, duration),
  })

  const poseOverlay = createStage3dPoseOverlay(scene)

  // 画布拖关节：叠加层可见时按住关节点直接改姿势，拖拽期间轨道旋转让位
  const poseDrag = attachStage3dPoseDrag({
    container,
    canvas,
    overlay: poseOverlay,
    camera: previewCamera,
    setOrbit: (on) => {
      orbit.enabled = on && !cameraView
    },
    getBaseAngles: (group) => {
      const id = poseOverlay.getActor()
      const actor = id ? doc?.actors.find((a) => a.id === id) : null
      return actor ? ([...actor.poseAdjust[group]] as Stage3dVec3) : [0, 0, 0]
    },
    onAdjust: (group, angles) => {
      const id = poseOverlay.getActor()
      if (id) cb.onPoseAdjust?.(id, group, angles)
    },
  })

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

  function syncActors(next: Stage3dDoc): void {
    const alive = new Set(next.actors.map((a) => a.id))
    for (const [id, group] of actorGroups) {
      if (alive.has(id)) continue
      actorsRoot.remove(group)
      if (transform.object === group) transform.detach()
      disposeObject(group)
      layer.drop(id)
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
      group.visible = actor.visible !== false
      if (group.userData['contentKey'] !== layer.contentKey(actor)) {
        if (transform.object === group) transform.detach()
        layer.rebuild(group, actor)
      }
      layer.syncMotion(group, actor)
      layer.syncColor(group, actor)
      layer.syncOpacity(group, actor)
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
      if (cam.roll) marker.rotateZ(cam.roll * DEG)
    }
  }

  function syncEnvironment(next: Stage3dDoc): void {
    scene.background = new THREE.Color(next.environment.background)
    const exposure = Number.isFinite(next.environment.exposure)
      ? next.environment.exposure
      : 1
    renderer.toneMappingExposure = Math.max(0, exposure)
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
      const opacity = Math.min(100, Math.max(0, ground.opacity ?? 100))
      const wantTransparent = opacity < 100
      if (mat.transparent !== wantTransparent) {
        mat.transparent = wantTransparent
        mat.depthWrite = !wantTransparent
        mat.needsUpdate = true
      }
      mat.opacity = opacity / 100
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
        d.castShadow = l.shadow !== false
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

  /** 把机位姿态（位置 / 注视点 / 视野 / 倾斜）落到出图相机：取景视角、小窗预演与拍照共用 */
  function applyShotCamera(cam: Stage3dCameraPose): void {
    shotCamera.fov = cam.fov
    shotCamera.position.set(cam.position[0], cam.position[1], cam.position[2])
    shotCamera.lookAt(cam.lookAt[0], cam.lookAt[1], cam.lookAt[2])
    // lookAt 先把朝向摆正（up=+Y），再绕本地 Z 轴（视线方向）转 roll 得到倾斜画面
    if (cam.roll) shotCamera.rotateZ(cam.roll * DEG)
    shotCamera.updateProjectionMatrix()
  }

  function syncShotCamera(next: Stage3dDoc): void {
    const active =
      next.cameras.find((c) => c.id === next.activeCameraId) ?? next.cameras[0]
    if (active) applyShotCamera(active)
  }

  function isActorLocked(id: string): boolean {
    return !!doc?.actors.find((a) => a.id === id)?.locked
  }

  function isCameraLocked(id: string): boolean {
    return !!doc?.cameras.find((c) => c.id === id)?.locked
  }

  function selectionLocked(): boolean {
    if (!selection) return false
    return selection.kind === 'actor'
      ? isActorLocked(selection.id)
      : isCameraLocked(selection.id)
  }

  function syncSelection(): void {
    if (!selection || cameraView || selectionLocked()) {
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
    // 刚在关节点上起手（哪怕没拖动）：这次按下归姿势拖拽，不做选择也不清空选择
    if (poseDrag.takeSuppressSelect()) return
    const moved = Math.hypot(e.clientX - downX, e.clientY - downY)
    if (moved >= 4) return
    if (transform.dragging) return
    const rect = canvas.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return
    ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1
    ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1
    raycaster.setFromCamera(ndc, previewCamera)
    for (const hit of raycaster.intersectObjects(actorsRoot.children, true)) {
      const id = findAncestorData(hit.object, 'actorId')
      if (id && !isActorLocked(id)) {
        cb.onSelect({ kind: 'actor', id })
        return
      }
    }
    for (const hit of raycaster.intersectObjects(camerasRoot.children, true)) {
      const id = findAncestorData(hit.object, 'cameraId')
      if (id && !isCameraLocked(id)) {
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
    const prevOverlayVisible = poseOverlay.isVisible()
    transformHelper.visible = false
    camerasRoot.visible = false
    poseOverlay.setVisible(false)
    shotCamera.aspect = rect.w / Math.max(1, rect.h)
    shotCamera.updateProjectionMatrix()
    renderer.setScissorTest(true)
    renderer.setViewport(rect.x, glY, rect.w, rect.h)
    renderer.setScissor(rect.x, glY, rect.w, rect.h)
    renderer.render(scene, shotCamera)
    renderer.setScissorTest(false)
    transformHelper.visible = prevHelperVisible
    camerasRoot.visible = prevCamerasVisible
    poseOverlay.setVisible(prevOverlayVisible)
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
      if (group.visible === false) continue
      const topY = (group.userData['topY'] as number | undefined) ?? 2.15
      labelVec.set(group.position.x, group.position.y + topY, group.position.z)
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
  let lastTickMs = performance.now()
  function tick(): void {
    if (disposed) return
    raf = requestAnimationFrame(tick)
    const now = performance.now()
    // 单帧步长封顶 0.1s：切后台回来不拿巨大的 dt 把动作直接快进
    const dt = Math.min(0.1, Math.max(0, (now - lastTickMs) / 1000))
    lastTickMs = now
    layer.update(dt, now)
    poseOverlay.update(actorGroups, cameraView)
    if (cameraMove) {
      cameraMove.t = Math.min(cameraMove.duration, cameraMove.t + dt)
      const u = cameraMove.duration > 0 ? cameraMove.t / cameraMove.duration : 1
      applyShotCamera(cameraMovePose(cameraMove.id, cameraMove.base, u))
      if (u >= 1) {
        cameraMove = null
        if (doc) syncShotCamera(doc)
        cb.onCameraMoveEnd?.()
      }
    }
    if (!cameraView) orbit.update()
    if (cameraView) {
      renderCameraView()
    } else {
      renderer.setViewport(0, 0, viewW, viewH)
      renderer.render(scene, previewCamera)
      if (pipEnabled) renderPip()
    }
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
      if (!cameraMove) syncShotCamera(next)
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
      if (on) poseOverlay.setVisible(false)
      orbit.enabled = !on
      if (on) transform.detach()
      else syncSelection()
      if (doc && !cameraMove) syncShotCamera(doc)
    },
    setViewAspect(aspect: number): void {
      viewAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9
      shotCamera.aspect = viewAspect
      shotCamera.updateProjectionMatrix()
    },
    setPip(on: boolean): void {
      pipEnabled = on
    },
    setPoseOverlay(actorId: string | null): void {
      poseOverlay.setActor(actorId)
    },
    resetView(): void {
      previewCamera.position.set(4, 2.6, 6)
      orbit.target.set(0, 1, 0)
      orbit.update()
    },
    setMotionPlaying(actorId: string, playing: boolean): void {
      layer.setPlaying(actorId, playing)
    },
    seekMotion(actorId: string, t: number): void {
      layer.seek(actorId, t)
    },
    getMotionInfo(actorId: string): Stage3dMotionInfo | null {
      return layer.info(actorId)
    },
    startCameraMove(
      moveId: string,
      durationSec = STAGE3D_CAMERA_MOVE_DURATION,
    ): boolean {
      const active =
        doc?.cameras.find((c) => c.id === doc?.activeCameraId) ??
        doc?.cameras[0]
      if (!active) return false
      const duration =
        Number.isFinite(durationSec) && durationSec > 0
          ? durationSec
          : STAGE3D_CAMERA_MOVE_DURATION
      cameraMove = {
        id: moveId,
        t: 0,
        duration,
        base: {
          position: [
            active.position[0],
            active.position[1],
            active.position[2],
          ],
          lookAt: [active.lookAt[0], active.lookAt[1], active.lookAt[2]],
          fov: active.fov,
          roll: active.roll,
        },
      }
      return true
    },
    stopCameraMove(): void {
      if (!cameraMove) return
      cameraMove = null
      if (doc) syncShotCamera(doc)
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
      if (active) applyShotCamera(active)
      shotCamera.aspect = width / height
      shotCamera.updateProjectionMatrix()
      const prevHelperVisible = transformHelper.visible
      const prevCamerasVisible = camerasRoot.visible
      const prevOverlayVisible = poseOverlay.isVisible()
      transformHelper.visible = false
      camerasRoot.visible = false
      poseOverlay.setVisible(false)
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
      poseOverlay.setVisible(prevOverlayVisible)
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
      layer.dispose()
      cancelAnimationFrame(raf)
      ro.disconnect()
      poseDrag.dispose()
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointerup', onPointerUp)
      transform.detach()
      transform.dispose()
      orbit.dispose()
      for (const group of [...actorsRoot.children, ...camerasRoot.children])
        disposeObject(group)
      disposeObject(groundRoot)
      poseOverlay.dispose()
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
