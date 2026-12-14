/**
 * 「按建议重新规划」的一次性预填通道：写入后跳到首页，由首页挂载时取出并填入输入台。
 * 只承载文字，不自动发送、不创建会话；sessionStorage 不可用时静默降级（跳出即可，不阻断）。
 */
const KEY = 'acs:easy-create:idea-prefill'

export function setIdeaPrefill(text: string): void {
  try {
    sessionStorage.setItem(KEY, text)
  } catch {
    /* 无存储能力：放弃预填，导航照常 */
  }
}

/** 读取并立即清除，保证同一条预填只生效一次 */
export function takeIdeaPrefill(): string {
  try {
    const v = sessionStorage.getItem(KEY) ?? ''
    if (v) sessionStorage.removeItem(KEY)
    return v
  } catch {
    return ''
  }
}
