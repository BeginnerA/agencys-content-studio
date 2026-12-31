/**
 * 3D 导演台画布姿势拖拽：在骨架叠加层可见时，按住某个关节圆点拖动即可改该部位的三轴角度。
 * 映射固定为「左右拖＝转身、上下拖＝前后倾、按住 Shift 拖＝侧倾」，与属性面板三轴同名同向；
 * 拖拽期间关闭轨道旋转（在容器捕获阶段抢先置位，轨道控制器在画布上收到事件时已被跳过）。
 */
import type * as THREE from 'three'
import type { Stage3dPoseGroupKey, Stage3dVec3 } from '../../lib/types'
import type { Stage3dPoseOverlay } from './stage3d-pose-overlay'

/** 每像素对应的角度（度）：0.35 在常见视口高度上拖满半屏约转 90° */
const DEG_PER_PX = 0.35

export interface Stage3dPoseDragDeps {
  container: HTMLElement
  canvas: HTMLCanvasElement
  overlay: Stage3dPoseOverlay
  camera: THREE.Camera
  /** 引擎按机位视角等状态决定轨道是否真的可开 */
  setOrbit: (on: boolean) => void
  /** 取拖拽起点时该部位的三轴角度（来自舞台文档） */
  getBaseAngles: (groupKey: Stage3dPoseGroupKey) => Stage3dVec3
  onAdjust: (groupKey: Stage3dPoseGroupKey, angles: Stage3dVec3) => void
}

export interface Stage3dPoseDrag {
  isDragging: () => boolean
  /** 上一次按下是否命中关节：命中时外壳要跳过常规点选，避免拖完把角色 deselect 掉 */
  takeSuppressSelect: () => boolean
  dispose: () => void
}

function clampAngle(v: number): number {
  return Math.max(-180, Math.min(180, Math.round(v * 10) / 10))
}

export function attachStage3dPoseDrag(
  deps: Stage3dPoseDragDeps,
): Stage3dPoseDrag {
  const { container, canvas, overlay, camera } = deps
  let drag: {
    groupKey: Stage3dPoseGroupKey
    startX: number
    startY: number
    base: Stage3dVec3
  } | null = null
  let suppressSelect = false

  function onContainerPointerDown(e: PointerEvent): void {
    suppressSelect = false
    // 视口容器里还叠着工具条等 UI，只有落在画布上的按下才参与关节拖拽
    if (e.button !== 0 || e.target !== canvas) return
    const rect = canvas.getBoundingClientRect()
    const hit = overlay.pickJoint(e.clientX, e.clientY, rect, camera)
    if (!hit) return
    drag = {
      groupKey: hit.groupKey,
      startX: e.clientX,
      startY: e.clientY,
      base: deps.getBaseAngles(hit.groupKey),
    }
    suppressSelect = true
    deps.setOrbit(false)
    canvas.setPointerCapture(e.pointerId)
    canvas.style.cursor = 'grabbing'
  }

  function onCanvasPointerMove(e: PointerEvent): void {
    if (!drag) {
      const rect = canvas.getBoundingClientRect()
      canvas.style.cursor = overlay.pickJoint(
        e.clientX,
        e.clientY,
        rect,
        camera,
      )
        ? 'grab'
        : ''
      return
    }
    const dx = (e.clientX - drag.startX) * DEG_PER_PX
    const dy = (e.clientY - drag.startY) * DEG_PER_PX
    const next: Stage3dVec3 = [...drag.base] as Stage3dVec3
    if (e.shiftKey) {
      next[2] = clampAngle(drag.base[2] + dx)
    } else {
      next[0] = clampAngle(drag.base[0] + dy)
      next[1] = clampAngle(drag.base[1] + dx)
    }
    deps.onAdjust(drag.groupKey, next)
  }

  function endDrag(e: PointerEvent): void {
    if (!drag) return
    drag = null
    deps.setOrbit(true)
    canvas.style.cursor = ''
    if (canvas.hasPointerCapture(e.pointerId))
      canvas.releasePointerCapture(e.pointerId)
  }

  container.addEventListener('pointerdown', onContainerPointerDown, true)
  canvas.addEventListener('pointermove', onCanvasPointerMove)
  canvas.addEventListener('pointerup', endDrag)
  canvas.addEventListener('pointercancel', endDrag)

  return {
    isDragging(): boolean {
      return drag !== null
    },
    takeSuppressSelect(): boolean {
      const v = suppressSelect
      suppressSelect = false
      return v
    },
    dispose(): void {
      container.removeEventListener('pointerdown', onContainerPointerDown, true)
      canvas.removeEventListener('pointermove', onCanvasPointerMove)
      canvas.removeEventListener('pointerup', endDrag)
      canvas.removeEventListener('pointercancel', endDrag)
    },
  }
}
