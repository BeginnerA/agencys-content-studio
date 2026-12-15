/**
 * 视频档位对账（零副作用读侧）：供应商适配器构造请求体时会按背书档静默归一时长/分辨率，
 * 归一规则与宿主共用 kit 同一函数，故宿主在下发前先算出实发值、把请求改成实发值——
 * 供应商收到的与账上登记（资产溯源 / 用量秒数）的才是同一个数，成本与产物溯源不再分叉。
 * 不夹取的轨（LocalAI 原值透传、ComfyUI 由工作流自定）只出诊断，不改值。
 */
import {
  localAIVideoDurationDiagnostic,
  normalizeVideoRequestParams,
  type VideoParamAdjustment,
} from '../adapters/video-capabilities'

export interface VideoTierReconcile {
  /** 实发时长（秒）：下发与登记共用同一个值 */
  duration: number | undefined
  /** 实发分辨率 */
  resolution: string | undefined
  /** 逐字段改写台账（无改写为空数组） */
  adjustments: VideoParamAdjustment[]
  /** 越界但不改值的轨道诊断语；其余轨道为 null */
  diagnostic: string | null
}

export function reconcileVideoTiers(
  providerKey: string,
  model: string | undefined,
  params: { duration?: number; resolution?: string },
): VideoTierReconcile {
  const normalized = normalizeVideoRequestParams(providerKey, model, params)
  return {
    duration: normalized.duration,
    resolution: normalized.resolution,
    adjustments: normalized.adjustments,
    diagnostic: providerKey === 'localai_video' ? localAIVideoDurationDiagnostic(params.duration) : null,
  }
}

/** 改写台账的人类可读一行（步骤日志面向用户，不外露内部字段名） */
export function tierAdjustmentNote(adj: VideoParamAdjustment): string {
  const field = adj.field === 'duration' ? '时长' : '分辨率'
  return `${field} ${adj.requested ?? '未给'} → ${adj.applied}（${adj.reason}）`
}
