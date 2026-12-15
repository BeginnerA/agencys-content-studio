/**
 * 视频档位对账（零副作用读侧）：供应商适配器构造请求体时会按背书档静默归一时长/分辨率，
 * 归一规则与宿主共用 kit 同一函数，故宿主在下发前先算出实发值、把请求改成实发值——
 * 供应商收到的与账上登记（资产溯源 / 用量秒数）的才是同一个数，成本与产物溯源不再分叉。
 * 不夹取的轨（LocalAI 原值透传、ComfyUI 由工作流自定）只出诊断，不改值。
 */
import {
  isPixelSizeForm,
  localAIVideoDurationDiagnostic,
  normalizeVideoRequestParams,
  parseTierSpelling,
  RESOLUTION_DOMAIN_HINT,
  resolveVideoResolutionConsumption,
  type VideoParamAdjustment,
} from '../adapters/video-capabilities'

export interface VideoTierReconcile {
  /** 实发时长（秒）：下发与登记共用同一个值 */
  duration: number | undefined
  /** 实发分辨率 */
  resolution: string | undefined
  /** 逐字段改写台账（无改写为空数组） */
  adjustments: VideoParamAdjustment[]
  /** 越界或键语义错位但不改值的轨道诊断语（多条以「；」拼接）；无诊断项为 null */
  diagnostic: string | null
}

/**
 * 画质键语义诊断：值形（档位 / WxH 像素）与该通道消费方式不匹配时响亮上报。
 * 只报不改——改成哪一档或哪个尺寸要用户决定，静默换语义会让账上登记的与实际产物各说各话。
 */
export function resolutionConsumptionDiagnostic(providerKey: string, raw?: string | null): string | null {
  const value = String(raw ?? '').trim()
  if (!value) return null
  const consumption = resolveVideoResolutionConsumption(providerKey)
  if (consumption === 'tier' && isPixelSizeForm(value)) {
    return `画质参数 ${value} 是像素尺寸，但该通道按档位消费画质（${RESOLUTION_DOMAIN_HINT}）：将原样下发，供应商侧可能拒绝或忽略`
  }
  if (consumption === 'wh' && parseTierSpelling(value)) {
    return `画质参数 ${value} 是档位，但该通道只接受 WxH 像素尺寸：实际输出尺寸由本地运行时裁定，档位不会生效`
  }
  if (consumption === 'ignored') {
    return `画质参数 ${value} 不会下发：该通道请求体不读分辨率，产物规格由模型或服务端默认裁定`
  }
  return null
}

export function reconcileVideoTiers(
  providerKey: string,
  model: string | undefined,
  params: { duration?: number; resolution?: string },
): VideoTierReconcile {
  const normalized = normalizeVideoRequestParams(providerKey, model, params)
  const notes = [
    providerKey === 'localai_video' ? localAIVideoDurationDiagnostic(params.duration) : null,
    resolutionConsumptionDiagnostic(providerKey, params.resolution),
  ].filter((n): n is string => !!n)
  return {
    duration: normalized.duration,
    resolution: normalized.resolution,
    adjustments: normalized.adjustments,
    diagnostic: notes.length ? notes.join('；') : null,
  }
}

/** 改写台账的人类可读一行（步骤日志面向用户，不外露内部字段名） */
export function tierAdjustmentNote(adj: VideoParamAdjustment): string {
  const field = adj.field === 'duration' ? '时长' : '分辨率'
  return `${field} ${adj.requested ?? '未给'} → ${adj.applied}（${adj.reason}）`
}
