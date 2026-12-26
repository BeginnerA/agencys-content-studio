// 3D 导演台领域类型（与后端 services/stage3d/doc.ts 的 Zod 契约对齐）

export type Stage3dVec3 = [number, number, number]

export interface Stage3dLight {
  type: 'ambient' | 'directional' | 'point'
  color: string
  intensity: number
  position?: Stage3dVec3
}

export interface Stage3dActor {
  id: string
  name: string
  modelAssetId: number | null
  entityId: number | null
  transform: {
    position: Stage3dVec3
    rotation: Stage3dVec3
    scale: Stage3dVec3
  }
  pose: 'stand' | 'custom'
  color: string
}

export interface Stage3dCamera {
  id: string
  name: string
  position: Stage3dVec3
  lookAt: Stage3dVec3
  fov: number
}

export interface Stage3dDoc {
  version: 1
  environment: {
    background: string
    ground: { visible: boolean; color: string; grid: boolean }
    lighting: Stage3dLight[]
  }
  actors: Stage3dActor[]
  cameras: Stage3dCamera[]
  activeCameraId: string | null
}

export interface Stage3dStageView {
  id: number
  projectId: number
  name: string
  doc: Stage3dDoc
  coverAssetId: number | null
  actorCount: number
  cameraCount: number
  activeCameraId: string | null
  createdAt: number
  updatedAt: number
}

export interface Stage3dRenderResult {
  asset: {
    id: number
    projectId: number
    kind: string
    purpose: string | null
    name: string
    mime: string | null
    ext: string | null
    fileSize: number | null
    width: number | null
    height: number | null
    params: Record<string, unknown> | null
    urls: { file: string; thumb: string | null }
  }
  stage: Stage3dStageView
}

export interface Stage3dModelAsset {
  id: number
  projectId: number
  kind: string
  purpose: string | null
  name: string
  ext: string | null
  fileSize: number | null
  urls: { file: string; thumb: string | null }
}
