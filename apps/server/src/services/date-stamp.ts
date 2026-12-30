/**
 * 本地日期的中文锚点串：`YYYY-MM-DD（周X）`。
 * 给模型和联网检索补「今天是哪一天」：模型没有时钟，相对日期（今天／明天／下周一）不换算就会被编成别的日子；
 * 本地日期口径与模板自动取值（date_compact）一致，保证「今天」在提示词与默认值两处不会差一天。
 */
const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const

export function todayStamp(now: Date = new Date()): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}（${WEEKDAY_LABELS[now.getDay()]}）`
}
