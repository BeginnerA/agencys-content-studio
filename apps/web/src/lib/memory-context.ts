/**
 * 项目级「规划参考项目记忆」开关的读写口径（键名与服务端项目设置服务声明同源）。
 *
 * 服务端读侧是两级链（项目显式值 > 全局默认 > 内置默认，见服务端 switch-defaults 服务）：
 * 本模块的 `readMemoryContextEnabled` 只是**项目内部键的单级两值视图**——显式 false 才关，
 * 未设置/null（删键）表达的是「跟随全局」，不是关闭。界面三态读写与生效合成用 lib/switch-defaults。
 * 判定用严格布尔取反，与服务端单级读侧 `=== false` 一一对应；脏值（字符串等）视为未显式设置。
 */

export const MEMORY_CONTEXT_SETTING_KEY = '_memory_context'

export function readMemoryContextEnabled(
  settings: Record<string, unknown> | null | undefined,
): boolean {
  return settings?.[MEMORY_CONTEXT_SETTING_KEY] !== false
}
