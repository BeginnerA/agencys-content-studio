/**
 * 项目级配音情绪映射（settings.audio.emotion_map）的界面侧读写口径。
 *
 * 每句台词的情绪由创作时的情绪提示决定；这里只维护「基调词 → 网关枚举值」的项目级覆盖：
 * 同名基调词压过音频实例里的默认映射，未列出的键沿用实例值。音频实例未声明情绪参数名时，
 * 映射本身不会生效（协议字段名只由实例声明）。
 *
 * 目录音频设置里还有同块兄弟键（provider / voice / speed），合并时只动 emotion_map 一项；
 * 留空或清除覆盖即删掉该项，回落音频实例默认映射。
 */

export const PROJECT_EMOTION_MAP_KEY = 'emotion_map'

export type EmotionMapParse =
  | { ok: true; map: Record<string, string> | null }
  | { ok: false; error: string }

/** 解析界面输入的 JSON 文本：留空 = 清除项目覆盖；否则须为「基调词 → 非空字符串」的纯对象 */
export function parseEmotionMapText(raw: string): EmotionMapParse {
  const s = raw.trim()
  if (!s) return { ok: true, map: null }
  let parsed: unknown
  try {
    parsed = JSON.parse(s)
  } catch {
    return { ok: false, error: 'JSON 语法错误：请检查双引号与括号配对' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '需为 { "基调词": "网关枚举值" } 形式的对象' }
  }
  const map: Record<string, string> = {}
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    const key = k.trim()
    if (!key) return { ok: false, error: '基调词不能为空' }
    if (typeof v !== 'string' || !v.trim()) {
      return { ok: false, error: `「${key}」的值需为非空字符串` }
    }
    map[key] = v.trim()
  }
  return { ok: true, map: Object.keys(map).length > 0 ? map : null }
}

/** 项目设置里已保存的情绪映射（缺失/损坏/空对象 → null，表示未设项目覆盖） */
export function readProjectEmotionMap(
  settings: Record<string, unknown> | null | undefined,
): Record<string, string> | null {
  const audio = settings?.['audio']
  if (!audio || typeof audio !== 'object' || Array.isArray(audio)) return null
  const raw = (audio as Record<string, unknown>)[PROJECT_EMOTION_MAP_KEY]
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const map: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string') map[k] = v
  }
  return Object.keys(map).length > 0 ? map : null
}

/**
 * 把项目级映射写入 settings.audio.emotion_map（原地改 settings，与面板其它卡共用同一保存出口）：
 * - 只动 audio.emotion_map，audio 块里的 provider / voice / speed 等兄弟键原样保留；
 * - map 为 null 时删掉该键；audio 块删空后连同 audio 键一起删掉。
 */
export function applyProjectEmotionMap(
  settings: Record<string, unknown>,
  map: Record<string, string> | null,
): void {
  const cur = settings['audio']
  const audio: Record<string, unknown> =
    cur && typeof cur === 'object' && !Array.isArray(cur)
      ? { ...(cur as Record<string, unknown>) }
      : {}
  if (map === null) delete audio[PROJECT_EMOTION_MAP_KEY]
  else audio[PROJECT_EMOTION_MAP_KEY] = map
  if (Object.keys(audio).length > 0) settings['audio'] = audio
  else delete settings['audio']
}
