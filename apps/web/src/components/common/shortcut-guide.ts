/**
 * 操作指南卡的数据契约：一行 = 左侧动作名 + 右侧一串片段（kbd 渲染成键帽，text 渲染连接词与说明）。
 * 键位事实由各页面自己的数据模块持有，视图只负责挂载入口，避免同一套快捷键在模板里各写一遍。
 */
export interface GuidePart {
  kbd?: string
  text?: string
}

export interface GuideRow {
  label: string
  parts?: GuidePart[]
  /** 说明较长时占满整行，不再与键帽列抢右侧宽度 */
  wide?: boolean
}

export interface GuideGroup {
  title: string
  rows: GuideRow[]
}

export const K = (kbd: string): GuidePart => ({ kbd })
export const T = (text: string): GuidePart => ({ text })

export const row = (label: string, ...parts: GuidePart[]): GuideRow => ({
  label,
  parts,
})

/** 纯文字说明行（没有键帽可指的动作，例如「运镜只是预览」这类边界） */
export const noteRow = (label: string, text: string): GuideRow => ({
  label,
  parts: [T(text)],
  wide: true,
})

/**
 * 页面级键盘层的让路判据：展开中的指南卡是临时浮层，按键整层归它（空格 / 回车开合、Esc 收起）；
 * 卡片收起后焦点还停在入口上，这时只把空格与回车留给原生开合，其余键照常走页面动作。
 * 标记 `data-guide` 由 ShortcutGuide 的根节点带上。
 */
export function keysYieldToGuide(
  target: EventTarget | null,
  key: string,
): boolean {
  if (!(target instanceof Element)) return false
  const host = target.closest('[data-guide]')
  if (!host) return false
  if (host.hasAttribute('open')) return true
  const k = key.toLowerCase()
  return target.tagName === 'SUMMARY' && (k === ' ' || k === 'enter')
}
