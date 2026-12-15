/**
 * 视频档位真源接入层：档位表 / 归一规则 / `WxH` 像素串的形状住在 @agencys/ai-provider-kit
 * （catalog/video-caps），本文件只做两件事——把值域与解析出口原样转出去（宿主各处不得再手抄档名数组
 * 或自写像素串正则），以及在转出口之上派生宿主自己要用的几件小事：档形判定、合成输出域约束、
 * 提示文案（提示与值域同源才不会各说各话）。
 */
export {
  resolveVideoCaps,
  clampDuration,
  mapResolution,
  normalizeVideoRequestParams,
  localAIVideoDurationDiagnostic,
  CAPS_RESOLUTIONS,
  canonicalizeResolution,
  resolveVideoResolutionConsumption,
  type VideoResolutionConsumption,
  type VideoModelCaps,
  type VideoParamAdjustment,
  type NormalizedVideoRequestParams,
  type CapsMode,
  type CapsAspect,
  type CapsResolution,
} from '@agencys/ai-provider-kit'
import {
  canonicalizeResolution,
  CAPS_RESOLUTIONS,
  parseResolutionWH,
  type CapsResolution,
} from '@agencys/ai-provider-kit'

/**
 * 像素串（`1080x1920` / 全角 `×` / 带空格）——合成输出域的形态，不是档位。
 * 形状由 kit 判，宿主只加一条**下界**：`9x16` 这类画幅比缩写同样是「数字 x 数字」，
 * 不设下界就会被当成合法尺寸存进设置并下发供应商。上界取现网写过的最长形（五位），
 * 只挡明显不是尺寸的输入，真正的像素区间约束在供应商侧。
 */
const PIXEL_SIDE_MIN = 10
const PIXEL_SIDE_MAX = 99999

export interface PixelSize {
  width: number
  height: number
}

/** 像素串取数：解析不出（含档位、比例缩写、别的分隔符）即 null */
export function parsePixelSize(raw?: string | null): PixelSize | null {
  const wh = parseResolutionWH(raw)
  if (!wh) return null
  const inDomain = (n: number): boolean => n >= PIXEL_SIDE_MIN && n <= PIXEL_SIDE_MAX
  return inDomain(wh.width) && inDomain(wh.height) ? wh : null
}

/** 像素串形态判定（档位键与画质键的分流依据）：与取数出口同一条规则，不留第二份判断 */
export function isPixelSizeForm(raw?: string | null): boolean {
  return parsePixelSize(raw) !== null
}

/**
 * 合成输出尺寸（落盘 ffmpeg 的 `scale` / libx264 `yuv420p` 要求宽高为偶数）：
 * 像素串 + 偶数才算可用。偶数约束属编码域，不进 kit 的形状判定。
 */
export function parseComposePixelSize(raw?: string | null): PixelSize | null {
  const wh = parsePixelSize(raw)
  if (!wh) return null
  return wh.width % 2 === 0 && wh.height % 2 === 0 ? wh : null
}

/**
 * 合成域「要么给出可用尺寸、要么响亮拒绝」的单点入口。两条出路必须分开说：
 * 形对但边长是奇数（改一个数字就行）与压根不是像素串（要重写格式）修法不同。
 * 拒绝文案在此声明一次，消费侧只调用不抄写——抄两份就会有一处继续报旧说法。
 */
export function requireComposePixelSize(raw: string): PixelSize {
  const wh = parseComposePixelSize(raw)
  if (wh) return wh
  throw new Error(parsePixelSize(raw) ? `resolution 非法: ${raw}（宽高需为正偶数）` : `resolution 非法: ${raw}（需 WxH 如 1080x1920）`)
}

/**
 * 读供应商配置里的尺寸字段：图像端点（万相系）把 `1024*1024` 写成乘号，读侧归一成 `x` 再判。
 * 归一只发生在这一处——项目设置与热调仍只认 `WxH`，免得两种写法各自入库。
 */
export function parseVendorPixelSize(raw?: string | null): PixelSize | null {
  return parsePixelSize(String(raw ?? '').replace(/\*/g, 'x'))
}

/**
 * 档位键的宽容解析：`720P` / `720` / `2K` 这些等价写法归成 canonical 档，解析不出即 null。
 * 与 canonicalizeResolution 的唯一区别是**拒绝像素串**——`1080x1920` 也能被解析成 `1080p`，
 * 但把它当档位收下就把「输出尺寸」悄悄换成了「请求档位」，两套语义必须在入口就分开。
 */
export function parseTierSpelling(raw?: string | null): CapsResolution | null {
  const s = String(raw ?? '').trim()
  if (!s || isPixelSizeForm(s)) return null
  return canonicalizeResolution(s)
}

/** 值域提示文案（校验失败与输入框 placeholder 共用，避免提示比值域窄或宽） */
export const RESOLUTION_DOMAIN_HINT = CAPS_RESOLUTIONS.join('/')
