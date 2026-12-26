import { ref, watch } from 'vue'

export type ViewMode = 'card' | 'list'

/** 列表显示方式偏好：持久化到 localStorage（不可用时静默降级为默认值） */
export function useViewMode(key: string, fallback: ViewMode = 'card') {
  const mode = ref<ViewMode>(fallback)
  try {
    const saved = localStorage.getItem(key)
    if (saved === 'card' || saved === 'list') mode.value = saved
  } catch {
    /* 隐私模式等场景忽略 */
  }
  watch(mode, (val) => {
    try {
      localStorage.setItem(key, val)
    } catch {
      /* 持久化失败不影响切换 */
    }
  })
  return mode
}
