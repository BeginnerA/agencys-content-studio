// 多轨剪辑器领域类型（与后端 services/edit-timeline/doc.ts 的 Zod 契约对齐）

export type EditTrackKind = 'video' | 'overlay' | 'audio' | 'text'

export interface EditTransition {
  type: string
  durSec: number
}

export interface EditTransform {
  x: number
  y: number
  w: number
  h: number
  opacity: number
}

export interface EditTextStyle {
  fontSize?: number
  color?: string
  outlineColor?: string
  outlineWidth?: number
  align?: 'top' | 'center' | 'bottom'
  /** 自由摆放时文字块中心的归一化坐标（画布宽/高 0..1）；缺省走 align 的默认位置 */
  x?: number
  y?: number
}

export interface EditClip {
  id: string
  assetId: number | null
  startSec: number
  inSec: number
  outSec: number
  volume?: number
  fadeInSec?: number
  fadeOutSec?: number
  transition?: EditTransition
  text?: string
  style?: EditTextStyle
  transform?: EditTransform
}

export interface EditTrack {
  id: string
  kind: EditTrackKind
  name: string
  muted: boolean
  locked: boolean
  clips: EditClip[]
}

export interface EditDoc {
  version: 1
  tracks: EditTrack[]
}

export type EditRenderStatus = 'idle' | 'rendering' | 'ready' | 'failed'

export interface EditDocumentSummary {
  id: number
  projectId: number
  episodeId: number | null
  runId: number | null
  name: string
  fps: number
  width: number
  height: number
  docRev: number
  renderStatus: EditRenderStatus
  renderAssetId: number | null
  renderError: string | null
  /** 成片产物对应的文档版本（params.docRev）；无成片或旧产物未记版本为 null */
  renderDocRev: number | null
  /** 成片是否已落后于当前文档版本 */
  renderStale: boolean
  /** 卡片封面资产 id（服务端派生）：已渲染产物优先，否则时间轴上最早的一帧画面素材；无画面可取为 null */
  coverAssetId: number | null
  trackCount: number
  clipCount: number
  totalSec: number
  createdAt: number
  updatedAt: number
}

export interface EditDocumentView extends EditDocumentSummary {
  doc: EditDoc
}

export interface EditRenderStatusView {
  id: number
  renderStatus: EditRenderStatus
  renderAssetId: number | null
  renderError: string | null
  docRev: number
  renderDocRev: number | null
  renderStale: boolean
}

export interface EditExchangeResult {
  asset: {
    id: number
    name: string
    urls: { file: string; thumb: string | null }
    [key: string]: unknown
  }
  format: 'fcpxml' | 'edl' | 'otio'
  documentId: number
  docRev: number
  totalSec: number
}
