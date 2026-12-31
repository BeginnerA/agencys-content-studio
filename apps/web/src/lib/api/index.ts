/**
 * lib/api 统一出口（拆分：api.ts → api/ 按域拆分，导入面零改动）。
 * 各域实现见同级 core/projects/runs/assets/config/canvas/insights.ts；本文件仅 re-export，
 * 冻结拆分前 api.ts 的公开签名（值经 `export {}`、纯类型经 `export type {}`）。
 */
export { ApiError, api } from './core'

export {
  projectApi,
  templateApi,
  promptApi,
  batchApi,
  seriesApi,
} from './projects'

export {
  runApi,
  taskApi,
  stepApi,
  composeApi,
  shotApi,
  novelApi,
  qualityApi,
  consistencyApi,
} from './runs'
export type {
  QualityScoreView,
  QualityScoreBody,
  CharacterConsistencyEntity,
  EntityEvalResult,
} from './runs'

export { entityRefsApi, imageCapsApi } from './entityRefs'
export type {
  EntityRefView,
  EntityRefRole,
  EntityRefsSnapshot,
  SelectionPreview,
  SelectedRefView,
  ImageCaps,
} from './entityRefs'

export {
  assetApi,
  searchApi,
  memoryApi,
  entityApi,
  uploadEntityRefImage,
  globalAssetApi,
  stylePresetApi,
  uploadFiles,
} from './assets'

export {
  configApi,
  vendorApi,
  balanceApi,
  brandAssetApi,
  voiceCloneApi,
} from './config'

export { canvasApi, creationApi } from './canvas'
export type { AddNodeBody, CanvasNodePatch } from './canvas'
export type { CanvasDocNode } from '../types'

// 对话式「一句话成片」
export { creationChatApi, newRequestKey } from './creation-chat'
// 对话工作区（持续对话创作）
export { workspaceApi } from './workspace'
// 画布创作 Agent（直接操作当前画布的对话式助手）
export { canvasAgentApi } from './canvas-agent'

export {
  statsApi,
  exportApi,
  editExchangeApi,
  publicationApi,
  settingsApi,
  systemApi,
  scheduleApi,
  complianceApi,
  budgetApi,
  rolesApi,
} from './insights'
export type {
  RoleConfigItem,
  SystemHealthView,
  SystemUpdateView,
  UpdatePhase,
} from './insights'
export type { EditExchangeFormat, EditExchangeFormatsResult } from './insights'

export { workflowApi } from './workflows'
export type { WorkflowCreateBody, WorkflowPatchBody } from './workflows'

export { assetVersionApi, entityVersionApi, canvasLockApi } from './versions'

export { subtitleReworkApi, ReworkApiError } from './rework'
export { qcApi } from './qc'

// 连续性
export { continuityApi, freezeBody } from './continuity'
export type { FreezeRequestBody } from './continuity'

// 制作资产库与集关联
export { assetsLibraryApi, episodeLinksApi } from './assets-library'
export type { AssetLibraryQueryInput } from './assets-library'

// 3D 导演台
export {
  stage3dApi,
  stage3dLibraryApi,
  stage3dLibraryAssetUrl,
} from './stage3d'
// 导演台 Agent（直接操作当前舞台的对话式助手）
export { stage3dAgentApi } from './stage3d-agent'

// 多轨剪辑器
export { timelineApi } from './timeline'

// 本地曲库维护（音乐库页）
export { bgmLibraryApi } from './bgm-library'
