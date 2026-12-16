/**
 * 两枚创作开关「全局默认层」的界面读取口径（与服务端 switch-defaults 服务对齐，跨包同值由探针钉死）。
 *
 * - 全局键名不带下划线前缀：下划线前缀是 projects.settings 内部键的专用记号，
 *   这两枚是平台 settings KV 的键（GET/PUT /api/v1/settings/:key 读写）。
 * - 三态判定：true→开 / false→关 / 其余（缺失、null、脏值）→跟随（项目=跟随全局，全局=跟随内置默认）。
 * - 生效优先级 = 项目显式值 > 全局默认 > 内置默认；内置默认与未配置全局前的旧读侧逐位一致
 *   （自愈=关、记忆注入=开）。
 */

export const AUTO_HEAL_GLOBAL_KEY = 'auto_heal'
export const MEMORY_CONTEXT_GLOBAL_KEY = 'memory_context'

export type SwitchMode = 'inherit' | 'on' | 'off'
export type SwitchSource = 'default' | 'global' | 'project'

/** 内置默认（与服务端 switch-defaults 同口径）：自愈关（自动重投会真花钱）；记忆开（注入零计费） */
export const AUTO_HEAL_HARD_DEFAULT = false
export const MEMORY_CONTEXT_HARD_DEFAULT = true

/** 三态视图：严格布尔才是显式值，脏值按未设置处理（写侧闸门已拒非布尔，脏值只来自旧数据） */
export function switchModeOf(value: unknown): SwitchMode {
  if (value === true) return 'on'
  if (value === false) return 'off'
  return 'inherit'
}

/** 全局 settings 行值（{ enabled: boolean } 或损坏）→ 显式开关值；null = 未配置，落内置默认 */
export function parseGlobalSwitchValue(raw: unknown): boolean | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const v = (raw as { enabled?: unknown }).enabled
    if (typeof v === 'boolean') return v
  }
  return null
}

/** 合成生效值与来源：界面「当前生效 / 来源」标注与服务端解析同一优先级 */
export function resolveSwitchEffective(
  mode: SwitchMode,
  globalValue: boolean | null,
  hardDefault: boolean,
): { enabled: boolean; source: SwitchSource } {
  if (mode !== 'inherit') return { enabled: mode === 'on', source: 'project' }
  if (globalValue !== null) return { enabled: globalValue, source: 'global' }
  return { enabled: hardDefault, source: 'default' }
}

/**
 * 全局默认卡的提交判定（fail-safe 单点）：loaded=false（还没读到配置或读失败）返回 undefined 表示
 * 拦截提交——此刻界面停在「跟随内置默认」初值，若放行就是把一次瞬时读失败写成 null 抹掉真实存在
 * 的全局配置（自愈开关抹掉＝静默关掉真花钱的重投）。读取成功后才按三态出载荷：
 * 跟随内置默认写 null（服务端按未配置解析回落内置默认），开/关写 { enabled }。
 */
export function globalPutPayload(
  loaded: boolean,
  mode: SwitchMode,
): undefined | null | { enabled: boolean } {
  if (!loaded) return undefined
  return mode === 'inherit' ? null : { enabled: mode === 'on' }
}
