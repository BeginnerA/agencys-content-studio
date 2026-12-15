/**
 * 项目级「规划参考项目记忆」开关的读写口径（键名与服务端项目设置服务声明同源）。
 *
 * 服务端语义是「只有显式 false 才关闭」：未设该键 = 默认把项目记忆注入规划提示词。
 * 因此界面关闭要写 **false**，不能写 null 或漏传——项目设置的合并规则是
 * 「键未出现 = 保留旧值、显式 null = 删除键」，两者都会让界面显示已关而规划照旧注入。
 * 判定用严格布尔取反，与服务端 `=== false` 一一对应；脏值（字符串等）按服务端口径视为未关闭。
 */

export const MEMORY_CONTEXT_SETTING_KEY = '_memory_context'

export function readMemoryContextEnabled(
  settings: Record<string, unknown> | null | undefined,
): boolean {
  return settings?.[MEMORY_CONTEXT_SETTING_KEY] !== false
}
