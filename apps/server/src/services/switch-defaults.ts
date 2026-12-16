/**
 * 「无人值守失败自愈」与「规划参考项目记忆」两枚开关的两级解析（全局默认 + 项目覆盖）。
 *
 * 分层形态与人物对白严格 ASR 策略（dialogue-asr-policy.ts）一致：
 * 优先级 = 项目显式值 → 全局默认 → 硬默认，生效值连带来源一并返回，界面按来源如实标注。
 *
 * 数据模型：
 * - 全局默认：settings 表（平台 KV）键 `auto_heal` / `memory_context`，JSON `{ enabled: boolean }`；
 *   键缺失或值损坏 = 未配置，落硬默认。全局键名不带下划线前缀——下划线前缀是
 *   projects.settings 内部键的专用记号，这两枚是平台级 KV 键，两套命名空间不互串。
 * - 项目覆盖：projects.settings 顶层内部键 `_auto_heal` / `_memory_context`（真源在项目设置服务），
 *   只有严格布尔才算显式值；脏值按未设置向下继承（写侧白名单闸已拒非布尔，脏值只可能来自旧数据）。
 *
 * 硬默认与全局层出现前的现网行为逐位一致：自愈=关（项目显式 true 才开）；
 * 记忆注入=开（显式 false 才关）。未配置全局时，本模块的解析结果与旧单级读侧完全相同。
 */
import { eq } from 'drizzle-orm'
import { db } from '../db'
import { projects, settings } from '../db/schema'
import { AUTO_HEAL_SETTING_KEY, MEMORY_CONTEXT_SETTING_KEY } from './project-settings'

export const AUTO_HEAL_GLOBAL_KEY = 'auto_heal'
export const MEMORY_CONTEXT_GLOBAL_KEY = 'memory_context'

export type SwitchSource = 'default' | 'global' | 'project'

export interface ResolvedSwitch {
  enabled: boolean
  /** 生效来源：硬默认 / 全局设置 / 项目覆盖（供 UI 与日志如实标注） */
  source: SwitchSource
}

/** 两枚开关的硬默认：自愈关（自动重投会真花钱，默认不动）；记忆开（注入零计费，默认带上） */
export const AUTO_HEAL_HARD_DEFAULT = false
export const MEMORY_CONTEXT_HARD_DEFAULT = true

function parseJsonObject(text: unknown): Record<string, unknown> {
  if (typeof text !== 'string' || !text.trim()) return {}
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** 项目 settings 内部键的三态视图：严格 true/false 为显式值，其余（缺失/null/脏值/非对象）= 未显式设置 */
export function readProjectSwitchValue(settingsRaw: unknown, projectKey: string): boolean | null {
  const obj = typeof settingsRaw === 'string' || settingsRaw == null ? parseJsonObject(settingsRaw) : settingsRaw
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
  const v = (obj as Record<string, unknown>)[projectKey]
  return typeof v === 'boolean' ? v : null
}

/** 全局 KV 值（settings 行原文 JSON 文本）→ enabled 或 null（缺失/损坏/非布尔 = 未配置） */
export function parseGlobalSwitchValue(raw: unknown): boolean | null {
  const obj = parseJsonObject(raw)
  const v = obj.enabled
  return typeof v === 'boolean' ? v : null
}

/** 读全局默认行；无行、读失败或值损坏一律按未配置（null）回落，绝不因解析失败改变生效值 */
export async function readGlobalSwitchEnabled(globalKey: string): Promise<boolean | null> {
  try {
    const rows = await db
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, globalKey))
      .limit(1)
    const raw = rows[0]?.value
    if (typeof raw !== 'string' || !raw) return null
    return parseGlobalSwitchValue(raw)
  } catch {
    return null
  }
}

/** 纯合成：项目显式值 → 全局值 → 硬默认（三级优先级单点收口，读侧与界面共用同一判定） */
export function resolveSwitchFromParts(projectValue: boolean | null, globalValue: boolean | null, hardDefault: boolean): ResolvedSwitch {
  if (projectValue !== null) return { enabled: projectValue, source: 'project' }
  if (globalValue !== null) return { enabled: globalValue, source: 'global' }
  return { enabled: hardDefault, source: 'default' }
}

/** 自愈两级判定（纯函数）：调用方已备好项目 settings 原文与全局值时使用（运行收尾事务内不重复读库） */
export function resolveAutoHealSwitch(projectSettings: unknown, globalValue: boolean | null): ResolvedSwitch {
  return resolveSwitchFromParts(readProjectSwitchValue(projectSettings, AUTO_HEAL_SETTING_KEY), globalValue, AUTO_HEAL_HARD_DEFAULT)
}

/** 自愈两级判定（按项目 id 读库版） */
export async function resolveAutoHealPolicy(projectId: number | null | undefined): Promise<ResolvedSwitch> {
  const [projectValue, globalValue] = await Promise.all([readProjectSwitchByProjectId(projectId, AUTO_HEAL_SETTING_KEY), readGlobalSwitchEnabled(AUTO_HEAL_GLOBAL_KEY)])
  return resolveSwitchFromParts(projectValue, globalValue, AUTO_HEAL_HARD_DEFAULT)
}

/** 记忆注入两级判定（纯函数） */
export function resolveMemoryContextSwitch(projectSettings: unknown, globalValue: boolean | null): ResolvedSwitch {
  return resolveSwitchFromParts(readProjectSwitchValue(projectSettings, MEMORY_CONTEXT_SETTING_KEY), globalValue, MEMORY_CONTEXT_HARD_DEFAULT)
}

/** 记忆注入两级判定（按项目 id 读库版） */
export async function resolveMemoryContextPolicy(projectId: number): Promise<ResolvedSwitch> {
  const [projectValue, globalValue] = await Promise.all([readProjectSwitchByProjectId(projectId, MEMORY_CONTEXT_SETTING_KEY), readGlobalSwitchEnabled(MEMORY_CONTEXT_GLOBAL_KEY)])
  return resolveSwitchFromParts(projectValue, globalValue, MEMORY_CONTEXT_HARD_DEFAULT)
}

async function readProjectSwitchByProjectId(projectId: number | null | undefined, projectKey: string): Promise<boolean | null> {
  if (projectId == null || !Number.isFinite(projectId)) return null
  try {
    const rows = await db
      .select({ settings: projects.settings })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1)
    return readProjectSwitchValue(rows[0]?.settings, projectKey)
  } catch {
    return null
  }
}
