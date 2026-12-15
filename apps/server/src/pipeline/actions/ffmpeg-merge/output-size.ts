/**
 * 合成落盘尺寸的读序（唯一声明处）。四个来源按精确度递减排优先级：
 * 严格批准的尺寸 → 步级 `params.resolution` → `settings.video.output_size`
 * → 存量写在 `settings.video.resolution` 上的像素串 → 出厂默认。
 *
 * 画质档位（`720p` 这类）不会被当成本文件的尺寸用：它是发给供应商的画质档，与合成输出尺寸
 * 是两个值域，拆键前同挤在 `video.resolution` 里，于是「存了档位」等于「合成拿不到尺寸」。
 */
import { parsePixelSize } from '../../../adapters/video-capabilities'

/** 无任何来源时的合成尺寸（竖屏全高清） */
export const DEFAULT_MERGE_OUTPUT_SIZE = '1080x1920'

export interface MergeOutputSizeInput {
  /** 严格合成批准链给出的尺寸（批准即定稿，优先级最高） */
  approved?: string
  /** 步级 `params.resolution` */
  stepValue?: unknown
  /** `ctx.settings.video` */
  videoCfg?: Record<string, unknown>
}

const nonEmpty = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)

/** 取本次合成的输出尺寸字符串（形状与偶数由调用侧的拒绝出口把关，这里只管来源优先级） */
export function resolveMergeOutputSize(input: MergeOutputSizeInput): string {
  const approved = nonEmpty(input.approved)
  if (approved) return approved
  const step = nonEmpty(input.stepValue)
  if (step) return step
  const fromCfg = nonEmpty(input.videoCfg?.['output_size'])
  if (fromCfg) return fromCfg
  // 旧项目把输出尺寸写在档位键上：能解析成像素串就沿用，写成档位则继续回落而不是拿档位当尺寸
  const legacy = nonEmpty(input.videoCfg?.['resolution'])
  if (legacy && parsePixelSize(legacy)) return legacy
  return DEFAULT_MERGE_OUTPUT_SIZE
}
