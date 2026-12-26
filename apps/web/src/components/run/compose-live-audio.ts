/**
 * 镜头原声档位的界面逻辑（合成设置弹窗的唯一实现）
 *
 * 档位枚举、默认档与中文文案的真源都在 lib/types/compose（服务端 compose-config 的镜像），
 * 本模块只做「回显 → 本地选择 → 写入 payload」三段映射，不持有第二份档位字面量，
 * 也不发请求：请求由弹窗既有的操作封装统一承担，便于成功/失败文案与并发态同源。
 *
 * 写成可 import 的纯函数，是为了让服务端合成音频策略探针能直接对账默认档与 payload
 * 键名（探针 import 这里与文案表，而不是把档位再抄一遍）。
 */
import {
  LIVE_AUDIO_DEFAULT_MODE,
  LIVE_AUDIO_MODES,
  LIVE_AUDIO_OPTIONS,
  type LiveAudioMode,
} from '../../lib/types/compose'
import type { ComposeConfig } from '../../lib/types/compose'

/** 配置回显 → 档位：缺省与未知值都落到默认档（写入侧由服务端枚举校验拒绝，读侧只降级不报错） */
export function echoLiveAudioMode(raw: unknown): LiveAudioMode {
  return (LIVE_AUDIO_MODES as readonly unknown[]).includes(raw)
    ? (raw as LiveAudioMode)
    : LIVE_AUDIO_DEFAULT_MODE
}

/** 本地选择 → 写入 payload（wire 键名在此单点声明；默认档也显式提交，不靠「不写」表达关闭） */
export function liveAudioPatch(
  mode: LiveAudioMode,
): Pick<ComposeConfig, 'live_audio'> {
  return { live_audio: mode }
}

/**
 * 服务端回显对象 → 已声明的档位（读取侧同样在这一处碰键名）。
 * 未设置与显式清除都归一到 undefined，界面据此把「清除声明」置灰。
 */
export function pickLiveAudio(
  cfg: Pick<ComposeConfig, 'live_audio'> | null | undefined,
): LiveAudioMode | undefined {
  return cfg?.live_audio ?? undefined
}

/** 配置里是否存在显式声明：未设置与显式清除（null）都算未声明，此时界面显示默认档、清除按钮置灰 */
export function isLiveAudioDeclared(raw: unknown): boolean {
  return (LIVE_AUDIO_MODES as readonly unknown[]).includes(raw)
}

/** 当前档位的后果说明（下拉框旁的那句提示，取自文案表，缺项时返回空串而不是兜底文案） */
export function liveAudioHint(mode: LiveAudioMode): string {
  return LIVE_AUDIO_OPTIONS.find((o) => o.value === mode)?.hint ?? ''
}

/** 档位名（文案表唯一读取口；未知档位退回到原值，不另造中文） */
export function liveAudioLabel(mode: LiveAudioMode): string {
  return LIVE_AUDIO_OPTIONS.find((o) => o.value === mode)?.label ?? String(mode)
}

/** 保存成功文案：档位名取自文案表，避免界面出现第二套 off/mix 叫法 */
export function liveAudioNotice(mode: LiveAudioMode): string {
  return `镜头原声已设为「${liveAudioLabel(mode)}」（重新合成后生效）`
}

/** 清除声明后的文案：说明回落到哪一档，档位名同样取自文案表 */
export function liveAudioClearNotice(): string {
  return `镜头原声声明已清除，回落「${liveAudioLabel(LIVE_AUDIO_DEFAULT_MODE)}」`
}

/** 清除整键声明的 payload（回落服务端缺省，与未设置同效） */
export function liveAudioClearPatch(): Pick<ComposeConfig, 'live_audio'> {
  return { live_audio: null }
}
