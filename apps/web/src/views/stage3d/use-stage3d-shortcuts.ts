/**
 * 3D 导演台编辑器快捷键与离开保护：W/E/R 切换变换模式、Delete 删除选中、Esc 取消选中、
 * Ctrl+Z / Ctrl+Shift+Z 撤销重做；浏览器关闭与站内路由离开时对未保存修改二次确认。
 */
import { onBeforeUnmount, onMounted, type Ref } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { confirmDialog } from '../../lib/confirm'
import type {
  Stage3dSelection,
  Stage3dTransformMode,
} from './use-stage3d-engine'

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  )
}

export interface Stage3dShortcutRefs {
  dirty: { readonly value: boolean }
  selection: Ref<Stage3dSelection>
  undo: () => void
  redo: () => void
  removeSelected: () => void
  setMode: (mode: Stage3dTransformMode) => void
}

export function useStage3dShortcuts(ctx: Stage3dShortcutRefs): void {
  function onKeydown(e: KeyboardEvent): void {
    if (isEditableTarget(e.target)) return
    const mod = e.ctrlKey || e.metaKey
    const key = e.key.toLowerCase()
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
    if (mod || e.altKey) return
    if (key === 'w') ctx.setMode('translate')
    else if (key === 'e') ctx.setMode('rotate')
    else if (key === 'r') ctx.setMode('scale')
    else if (key === 'delete' || key === 'backspace') {
      e.preventDefault()
      ctx.removeSelected()
    } else if (key === 'escape') {
      ctx.selection.value = null
    }
  }

  function onBeforeUnload(e: BeforeUnloadEvent): void {
    if (!ctx.dirty.value) return
    e.preventDefault()
    e.returnValue = ''
  }

  onBeforeRouteLeave(async () => {
    if (!ctx.dirty.value) return true
    return await confirmDialog({
      title: '离开未保存的舞台',
      message: '当前舞台有未保存的修改，离开后这些修改将丢失。',
      confirmText: '离开',
      danger: true,
    })
  })

  onMounted(() => {
    window.addEventListener('keydown', onKeydown)
    window.addEventListener('beforeunload', onBeforeUnload)
  })
  onBeforeUnmount(() => {
    window.removeEventListener('keydown', onKeydown)
    window.removeEventListener('beforeunload', onBeforeUnload)
  })
}
