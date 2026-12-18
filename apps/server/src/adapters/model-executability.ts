/**
 * 型号可执行性单一真源：回答「当前供应商适配器能不能执行这个型号」。
 *
 * 组合三类事实，消费方（AI 配置写侧、配置视图、链路预检）只经此出口判定，不再各写一份：
 * - 适配器支持面：视频/图像/音乐供应商须在 kit 适配器注册表在册；已知型号族守卫在此声明
 *   （火山方舟视频适配器只收 Seedance 2.x——与 kit 协议层守卫同措辞，kit 不改由探针钉住）；
 * - 型号退场真源：adapters/model-retirement 的官方下线表（retired 阻断，scheduled/unconfirmed 只提示）；
 * - 型号为空视为交给适配器默认档（如视频适配器的默认 Seedance 2.x），不做族守卫。
 */
import { getVideoAdapter, listImageAdapterKeys, listMusicAdapterKeys, listVideoAdapterKeys } from '@agencys/ai-provider-kit'
import { modelRetirementNotice, modelRetirementOf, modelRetirementStatus } from './model-retirement'

export type ModelExecutabilityCode = 'model_retired' | 'model_unsupported'

export interface ModelExecutability {
  executable: boolean
  code?: ModelExecutabilityCode
  /** 阻断原因（可行动的人话） */
  message?: string
  /** 非阻断提示（计划下线 / 命名空间未证实） */
  notice?: string
}

interface VideoModelFamilyRule {
  prefix: string
  family: string
  hint: string
}

/**
 * 视频适配器的型号族守卫声明（宿主侧镜像 kit 协议层守卫的事实，供保存/预检提前判定）。
 * kit 不改；probe-chain-executability 直读 kit 适配器源码核对前缀一致。
 */
const VIDEO_MODEL_FAMILY_RULES: Readonly<Record<string, VideoModelFamilyRule>> = {
  volcengine_video: {
    prefix: 'doubao-seedance-2',
    family: 'Seedance 2.x 系列（doubao-seedance-2-*）',
    hint: '1.x 已下架',
  },
}

const ADAPTER_REGISTRIES: Readonly<Record<string, () => string[]>> = {
  video: listVideoAdapterKeys,
  image: listImageAdapterKeys,
  music: listMusicAdapterKeys,
}

function adapterSupportIssue(serviceType: string, providerKey: string, model: string): string | null {
  const keysOf = ADAPTER_REGISTRIES[serviceType]
  if (keysOf && !keysOf().includes(providerKey)) {
    return `供应商「${providerKey}」未接入 ${serviceType} 适配器（可用：${keysOf().join(' / ') || '无'}）`
  }
  if (serviceType === 'video') {
    try {
      const adapter = getVideoAdapter(providerKey) as {
        retired?: boolean
        retirement?: { detail?: string; discontinuedOn?: string }
      }
      if (adapter.retired) {
        const detail = adapter.retirement?.detail ?? adapter.retirement?.discontinuedOn ?? '该视频线路已停服'
        return `视频适配器「${providerKey}」已退役：${detail}；请改用其它视频供应商实例`
      }
    } catch {
      // 适配器按要求在册，取实例失败不在族守卫口径内
    }
  }
  const rule = serviceType === 'video' ? VIDEO_MODEL_FAMILY_RULES[providerKey] : undefined
  if (rule && model && !model.startsWith(rule.prefix)) {
    return `「${providerKey}」适配器仅支持 ${rule.family}，当前型号: ${model}（${rule.hint}）。请在「AI 配置」改用适配器支持的型号`
  }
  return null
}

/** 型号可执行性判定（单一真源）。空型号不拦（交给适配器默认档）。 */
export function modelExecutability(
  serviceType: string,
  providerKey: string,
  modelRaw: string | null | undefined,
): ModelExecutability {
  const model = typeof modelRaw === 'string' ? modelRaw.trim() : ''
  const retired = modelRetirementOf(model)
  if (retired?.kind === 'retired') {
    return { executable: false, code: 'model_retired', message: modelRetirementNotice(model) ?? undefined }
  }
  const notice = modelRetirementStatus(model) ? (modelRetirementNotice(model) ?? undefined) : undefined
  const issue = adapterSupportIssue(serviceType, providerKey, model)
  if (issue) {
    return notice
      ? { executable: false, code: 'model_unsupported', message: issue, notice }
      : { executable: false, code: 'model_unsupported', message: issue }
  }
  return notice ? { executable: true, notice } : { executable: true }
}
