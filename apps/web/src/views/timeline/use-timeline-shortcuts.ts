/**
 * 多轨剪辑器键盘层：把编辑动作按成 window 上的一个监听，输入框（工程名 / 轨名 / 字幕正文）
 * 里一律放行给浏览器，不抢打字；焦点在展开的操作指南卡里时整层让路，卡片自己吃空格 / 回车 / Esc。
 * 导出面板的 Esc 只关面板，不顺手清选中。
 */
import { onBeforeUnmount, onMounted, type Ref } from 'vue'
import { keysYieldToGuide } from '../../components/common/shortcut-guide'

export interface TimelineShortcutRefs {
  fps: { readonly value: number }
  playhead: { readonly value: number }
  totalSec: { readonly value: number }
  /** 所选片段起点（秒）；没选中返回 null，Enter 用它把播放头挪到片段开头 */
  selectedClipStart: () => number | null
  exportOpen: Ref<boolean>
  save: () => unknown
  undo: () => void
  redo: () => void
  copySelected: () => void
  pasteAtPlayhead: () => void
  deleteSelected: () => void
  togglePlay: () => void
  seek: (sec: number) => void
  zoomBy: (factor: number) => void
  fitZoom: () => void
  splitAtPlayhead: () => void
  clearSelection: () => void
}

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  const tag = el.tagName
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    el.isContentEditable
  )
}

export function useTimelineShortcuts(ctx: TimelineShortcutRefs): void {
  function onKeyDown(e: KeyboardEvent): void {
    if (isTypingTarget(e.target)) return
    if (keysYieldToGuide(e.target, e.key)) return
    const mod = e.ctrlKey || e.metaKey
    const key = e.key.toLowerCase()
    if (mod && key === 's') {
      e.preventDefault()
      void ctx.save()
      return
    }
    if (mod && key === 'z') {
      e.preventDefault()
      if (e.shiftKey) ctx.redo()
      else ctx.undo()
      return
    }
    if (mod && key === 'y') {
      e.preventDefault()
      ctx.redo()
      return
    }
    if (mod && key === 'c') {
      e.preventDefault()
      ctx.copySelected()
      return
    }
    if (mod && key === 'v') {
      e.preventDefault()
      ctx.pasteAtPlayhead()
      return
    }
    if (mod) return
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault()
      ctx.deleteSelected()
      return
    }
    if (e.key === ' ') {
      e.preventDefault()
      ctx.togglePlay()
      return
    }
    if (e.key === 'Escape') {
      if (ctx.exportOpen.value) {
        ctx.exportOpen.value = false
        return
      }
      ctx.clearSelection()
      return
    }
    if (e.key === 'Enter') {
      const start = ctx.selectedClipStart()
      if (start === null) return
      e.preventDefault()
      ctx.seek(start)
      return
    }
    if (e.key === '+' || e.key === '=') {
      e.preventDefault()
      ctx.zoomBy(1.25)
      return
    }
    if (e.key === '-' || e.key === '_') {
      e.preventDefault()
      ctx.zoomBy(0.8)
      return
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      const step = e.shiftKey ? 1 : 1 / ctx.fps.value
      ctx.seek(ctx.playhead.value + (e.key === 'ArrowRight' ? step : -step))
      return
    }
    if (e.key === 'Home') {
      e.preventDefault()
      ctx.seek(0)
      return
    }
    if (e.key === 'End') {
      e.preventDefault()
      ctx.seek(ctx.totalSec.value)
      return
    }
    if (key === 's') {
      e.preventDefault()
      ctx.splitAtPlayhead()
      return
    }
    if (key === 'f') {
      e.preventDefault()
      ctx.fitZoom()
    }
  }

  onMounted(() => window.addEventListener('keydown', onKeyDown))
  onBeforeUnmount(() => window.removeEventListener('keydown', onKeyDown))
}
