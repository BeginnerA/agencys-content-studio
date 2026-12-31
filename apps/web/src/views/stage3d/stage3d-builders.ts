/**
 * 3D 导演台的场景构建原语：资源释放、阴影开关、内置人台与机位标记。
 * 引擎与素材库装载层共用——素材实例会共享模板几何/材质，释放必须走这里的 disposeObject。
 */
import * as THREE from 'three'

/**
 * 释放一棵子树的几何与材质。
 * 预设素材库的角色克隆与模板共享同一份几何/材质，被标了 shared 的一律跳过——
 * 释放共享资源会让同模板的其余实例在下一帧重新上传，且先释放的实例会把后入场者拖垮。
 */
export function disposeObject(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh
    if (mesh.geometry && !mesh.geometry.userData['shared'])
      mesh.geometry.dispose()
    const mat = (
      mesh as unknown as { material?: THREE.Material | THREE.Material[] }
    ).material
    if (Array.isArray(mat)) {
      for (const m of mat) if (!m.userData['shared']) m.dispose()
    } else if (mat && !mat.userData['shared']) mat.dispose()
  })
}

export function enableMeshShadows(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      obj.castShadow = true
      obj.receiveShadow = true
    }
  })
}

/** 内置人台：胶囊躯干 + 球头 + 四肢，占位与上传失败兜底共用 */
export function buildMannequin(
  color: string,
  pose: 'stand' | 'custom',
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

export function buildCameraMarker(color: string): THREE.Group {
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
