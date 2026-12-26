// 对话工作区（持续对话创作）API 响应契约，与后端 creation-workspaces 路由对齐
import type { BudgetGuard } from './creation-diagnosis'

export interface WorkspaceEvent {
  seq: number
  type: string
  payload: Record<string, unknown>
  createdAt: number
}

export interface WorkspaceAssetRef {
  id: number
  kind: string
  name: string
  purpose?: string | null
}

export interface WorkspaceShot {
  id?: string
  image_prompt?: string
  motion_prompt?: string
  duration?: number
  lines?: string[]
  [key: string]: unknown
}

export interface WorkspaceManifest {
  primary_asset_id?: number
  assets?: WorkspaceAssetRef[]
  shots?: WorkspaceShot[]
  change_note?: string
  run_id?: number | null
  summary?: string
}

export interface WorkspacePending {
  kind: 'ask' | 'approval' | 'gate'
  callId: string
  question?: string
  options?: string[]
  allow_free_text?: boolean
  reason?: string
  targets?: Array<{
    shot_id: string
    field: string
    from: string
    to: string
  }>
  notes?: string[]
  /** 模板审阅闸：待审阅的运行、步骤标题/提示语、可预览的产物资产编号与已写入的驳回意见 */
  runId?: number
  stepKey?: string
  title?: string
  message?: string
  previewAssetIds?: number[]
  note?: string
}

export interface WorkspaceTurn {
  id: number
  requestKey: string
  userContent: string
  attachments: number[]
  status: string
  summary: string | null
  error: string | null
  createdAt: number
  startedAt: number | null
  completedAt: number | null
  pending: WorkspacePending | null
  events: WorkspaceEvent[]
}

export interface WorkspaceVersion {
  id: number
  versionNo: number
  parentVersionId: number | null
  runId: number | null
  title: string | null
  summary: string | null
  changeNote: string | null
  assetIds: number[]
  manifest: WorkspaceManifest
  createdAt: number
}

export interface WorkspaceDetail {
  runtimeVersion: number
  session: {
    id: number
    projectId: number
    status: string
    activeTurnId: number | null
    currentVersionId: number | null
    createdAt: number
    updatedAt: number
  }
  project?: {
    id: number
    name: string
    brief: string | null
    status: string
  } | null
  turns: WorkspaceTurn[]
  versions: WorkspaceVersion[]
  currentVersionId: number | null
  /** 只读预算态；旧版身份桩没有这一格，消费方按缺省不渲染 */
  budgetGuard?: BudgetGuard
}

export interface WorkspaceListItem {
  id: number
  projectId: number
  title: string
  brief: string | null
  status: string
  versionCount: number
  coverAssetId?: number | null
  createdAt: number
  updatedAt: number
}
