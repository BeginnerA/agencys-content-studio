/**
 * 画幅比例单一真源：创作方案契约、合成配置校验与项目 settings 写侧闸门共用这一份枚举。
 * 前端镜像见 apps/web/src/lib/aspect.ts；新增比例只改本文件并同步该镜像。
 */
export const ASPECT_RATIOS = ['9:16', '16:9', '1:1', '4:5', '4:3', '3:4', '21:9'] as const
export type AspectRatio = (typeof ASPECT_RATIOS)[number]

export function isAspectRatio(v: unknown): v is AspectRatio {
  return typeof v === 'string' && (ASPECT_RATIOS as readonly string[]).includes(v)
}
