/**
 * 3D 导演台姿势编辑的骨架叠加层：在选中角色的主要关节上画圆点与骨连线，关闭深度测试始终置顶。
 * 只在「姿势」页签打开时显示；机位视角、镜头预览小窗与出图期间由引擎临时隐藏。
 */
import * as THREE from 'three'
import type { Stage3dPoseGroupKey } from '../../lib/types'
import {
  STAGE3D_SKELETON_BONE_NAMES,
  normalizeBoneName,
  stage3dPoseGroupForBone,
} from './stage3d-pose'

/** 关节圆点在屏幕像素上的拾取半径：圆点本身很小，按视觉可点中的范围放宽 */
const PICK_RADIUS_PX = 16

export interface Stage3dPosePick {
  /** 该关节所属的可调部位（四肢末端归到主动骨骼的部位） */
  groupKey: Stage3dPoseGroupKey
}

export interface Stage3dPoseOverlay {
  /** 传角色 id 显示，传 null 隐藏 */
  setActor: (actorId: string | null) => void
  /** 当前叠加的角色 id（隐藏时为 null） */
  getActor: () => string | null
  /** 每帧按当前角色骨骼世界坐标刷新连线与圆点 */
  update: (actorGroups: Map<string, THREE.Group>, cameraView: boolean) => void
  /** 把屏幕坐标最近的关节圆点解析成可调部位；没命中返回 null */
  pickJoint: (
    clientX: number,
    clientY: number,
    rect: DOMRect,
    camera: THREE.Camera,
  ) => Stage3dPosePick | null
  isVisible: () => boolean
  setVisible: (visible: boolean) => void
  dispose: () => void
}

export function createStage3dPoseOverlay(
  scene: THREE.Scene,
): Stage3dPoseOverlay {
  const root = new THREE.Group()
  root.name = 'pose-overlay'
  root.visible = false
  scene.add(root)

  let actorId: string | null = null
  let line: THREE.LineSegments | null = null
  let dots: THREE.InstancedMesh | null = null
  let bones: THREE.Bone[] = []
  let pairs: Array<[number, number]> = []

  const lineMat = new THREE.LineBasicMaterial({
    color: 0x5eead4,
    transparent: true,
    opacity: 0.85,
    depthTest: false,
    depthWrite: false,
  })
  const dotMat = new THREE.MeshBasicMaterial({
    color: 0x99f6e4,
    depthTest: false,
    depthWrite: false,
  })
  const worldVec = new THREE.Vector3()
  const pickVec = new THREE.Vector3()
  const matrix = new THREE.Matrix4()

  /** 关节骨沿父链上溯到第一个登记过的主动骨骼名，四肢末端（小臂 / 手 / 小腿…）归到其部位 */
  function groupOfBone(bone: THREE.Bone): Stage3dPoseGroupKey | null {
    let cur: THREE.Object3D | null = bone
    while (cur) {
      const hit = stage3dPoseGroupForBone(normalizeBoneName(cur.name))
      if (hit) return hit
      cur = cur.parent
    }
    return null
  }

  function clearMeshes(): void {
    if (line) {
      root.remove(line)
      line.geometry.dispose()
      line = null
    }
    if (dots) {
      root.remove(dots)
      dots.geometry.dispose()
      dots = null
    }
    bones = []
    pairs = []
  }

  function build(nextBones: THREE.Bone[]): void {
    clearMeshes()
    bones = nextBones
    const indexByBone = new Map<THREE.Object3D, number>()
    bones.forEach((b, i) => indexByBone.set(b, i))
    const nextPairs: Array<[number, number]> = []
    bones.forEach((bone, i) => {
      let parent = bone.parent
      while (parent) {
        const pi = indexByBone.get(parent)
        if (pi !== undefined) {
          nextPairs.push([i, pi])
          break
        }
        parent = parent.parent
      }
    })
    pairs = nextPairs
    const lineGeo = new THREE.BufferGeometry()
    lineGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(pairs.length * 6), 3),
    )
    line = new THREE.LineSegments(lineGeo, lineMat)
    line.frustumCulled = false
    line.renderOrder = 20
    root.add(line)
    dots = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.025, 10, 8),
      dotMat,
      bones.length,
    )
    dots.frustumCulled = false
    dots.renderOrder = 21
    root.add(dots)
  }

  function collectBones(group: THREE.Object3D): THREE.Bone[] {
    const out: THREE.Bone[] = []
    group.traverse((obj) => {
      const bone = obj as THREE.Bone
      if (!bone.isBone) return
      if (STAGE3D_SKELETON_BONE_NAMES.has(normalizeBoneName(bone.name))) {
        out.push(bone)
      }
    })
    return out
  }

  return {
    setActor(next: string | null): void {
      actorId = next
      if (!next) root.visible = false
    },
    getActor(): string | null {
      return actorId
    },
    pickJoint(clientX, clientY, rect, camera): Stage3dPosePick | null {
      if (!root.visible || bones.length === 0) return null
      if (rect.width === 0 || rect.height === 0) return null
      let best: Stage3dPosePick | null = null
      let bestDist = PICK_RADIUS_PX
      for (const bone of bones) {
        bone.getWorldPosition(pickVec)
        pickVec.project(camera)
        if (pickVec.z < -1 || pickVec.z > 1) continue
        const px = rect.left + (pickVec.x * 0.5 + 0.5) * rect.width
        const py = rect.top + (-pickVec.y * 0.5 + 0.5) * rect.height
        const dist = Math.hypot(px - clientX, py - clientY)
        if (dist > bestDist) continue
        const groupKey = groupOfBone(bone)
        if (!groupKey) continue
        bestDist = dist
        best = { groupKey }
      }
      return best
    },
    isVisible(): boolean {
      return root.visible
    },
    setVisible(visible: boolean): void {
      root.visible = visible
    },
    update(actorGroups: Map<string, THREE.Group>, cameraView: boolean): void {
      if (!actorId || cameraView) {
        root.visible = false
        return
      }
      const group = actorGroups.get(actorId)
      if (!group || group.visible === false) {
        root.visible = false
        return
      }
      const nextBones = collectBones(group)
      if (nextBones.length === 0) {
        root.visible = false
        return
      }
      const same =
        nextBones.length === bones.length &&
        nextBones.every((b, i) => b === bones[i])
      if (!same) build(nextBones)
      if (line && dots) {
        const currentLine = line
        const currentDots = dots
        const attr = currentLine.geometry.getAttribute(
          'position',
        ) as THREE.BufferAttribute
        pairs.forEach(([i, pi], k) => {
          bones[i]!.getWorldPosition(worldVec)
          attr.setXYZ(k * 2, worldVec.x, worldVec.y, worldVec.z)
          bones[pi]!.getWorldPosition(worldVec)
          attr.setXYZ(k * 2 + 1, worldVec.x, worldVec.y, worldVec.z)
        })
        attr.needsUpdate = true
        bones.forEach((bone, i) => {
          bone.getWorldPosition(worldVec)
          matrix.makeTranslation(worldVec.x, worldVec.y, worldVec.z)
          currentDots.setMatrixAt(i, matrix)
        })
        currentDots.instanceMatrix.needsUpdate = true
      }
      root.visible = true
    },
    dispose(): void {
      clearMeshes()
      scene.remove(root)
      lineMat.dispose()
      dotMat.dispose()
    },
  }
}
