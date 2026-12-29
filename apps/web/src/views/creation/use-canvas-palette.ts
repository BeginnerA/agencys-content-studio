/** 创作画布素材面板的行为层：拖入建节点（指针）+ Enter 建节点（键盘）+ 预览；依赖显式注入。 */
import { ref } from 'vue'
import { assetApi } from '../../lib/api'
import type { Asset, EntityItem } from '../../lib/types'
import type { CanvasState } from './use-canvas-state'
import type { CanvasCommands } from './use-canvas-commands'
import type { CanvasDocument } from './use-canvas-doc'
import type { CanvasTarget } from './use-canvas-target'

type Dependencies = Pick<CanvasState, 'canvasId' | 'boardRef' | 'toast'> &
  Pick<CanvasCommands, 'addNodesCommand' | 'onDropFiles' | 'onDropAsset'> &
  Pick<CanvasDocument, 'loadDoc'> &
  Pick<CanvasTarget, 'fileInput' | 'palette' | 'loadPalette'>

export function useCanvasPalette(deps: Dependencies) {
  const {
    canvasId,
    boardRef,
    addNodesCommand,
    toast,
    loadDoc,
    fileInput,
    palette,
    loadPalette,
    onDropFiles,
    onDropAsset,
  } = deps

  // ===== 素材面板 =====
  function paletteDragStart(ev: DragEvent, a: Asset): void {
    ev.dataTransfer?.setData('text/acs-asset-id', String(a.id))
    if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'copy'
  }

  /** 实体 Tab：类型标签 + 拖入画布建 entity 节点 */
  const ENT_KIND_TEXT: Record<EntityItem['kind'], string> = {
    character: '角色',
    scene: '场景',
    prop: '道具',
  }
  function paletteEntityDragStart(ev: DragEvent, e: EntityItem): void {
    ev.dataTransfer?.setData('text/acs-entity-id', String(e.id))
    if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'copy'
  }
  async function onDropEntity(p: {
    entityId: number
    x: number
    y: number
  }): Promise<void> {
    const cid = canvasId.value
    if (cid == null) return
    try {
      await addNodesCommand(
        cid,
        [{ kind: 'entity', entityId: p.entityId, x: p.x, y: p.y }],
        '新建实体节点',
      )
      toast('已加入实体节点')
      void loadDoc(true)
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err))
    }
  }

  function pickFiles(): void {
    fileInput.value?.click()
  }
  async function onFilePicked(ev: Event): Promise<void> {
    const input = ev.target as HTMLInputElement
    const files = Array.from(input.files ?? [])
    input.value = ''
    if (!files.length) return
    const at = boardRef.value?.centerWorld() ?? { x: 160, y: 120 }
    await onDropFiles({ files, x: at.x, y: at.y })
  }

  // ===== 双击预览（面板只读预览；顶栏删除入口沿用预览器默认关闭）=====
  const previewAssets = ref<Asset[]>([])
  const previewIdx = ref<number | null>(null)
  // 预览期间可改名 / 改标签 / 抓正文新登记资产，脏标记决定关窗后是否重拉面板列表
  let previewDirty = false

  function closePreview(): void {
    previewIdx.value = null
    previewAssets.value = []
    if (!previewDirty) return
    previewDirty = false
    void loadPalette()
  }

  /** 素材卡片复用面板已加载的列表作为左右切换序列，不再取详情 */
  function openAssetPreview(a: Asset): void {
    const i = palette.value.findIndex((x) => x.id === a.id)
    if (i < 0) return
    previewAssets.value = palette.value
    previewIdx.value = i
  }

  /** 实体卡片只带 id/name/urls，缺预览器判定舞台所需的 kind/mime，按参考图 id 取详情 */
  async function openEntityPreview(e: EntityItem): Promise<void> {
    if (!e.refAssetIds.length) {
      toast('该实体还没有参考图')
      return
    }
    const settled = await Promise.allSettled(
      e.refAssetIds.map((id) => assetApi.detail(id).then((r) => r.asset)),
    )
    const assets = settled.flatMap((r) =>
      r.status === 'fulfilled' ? [r.value] : [],
    )
    if (!assets.length) {
      toast('参考图加载失败')
      return
    }
    previewAssets.value = assets
    previewIdx.value = 0
  }

  function onPreviewChanged(updated: Asset): void {
    previewDirty = true
    previewAssets.value = previewAssets.value.map((a) =>
      a.id === updated.id ? updated : a,
    )
  }

  function onPreviewAppended(): void {
    previewDirty = true
  }

  // ===== 键盘入口（卡片聚焦后 Enter 添加、Shift+Enter 预览；空格同 Enter）=====
  let addSeq = 0
  /** 无落点坐标时取视口中心；连按会叠在同一处，按次数错开一格 */
  function centerDropAt(): { x: number; y: number } {
    const at = boardRef.value?.centerWorld() ?? { x: 160, y: 120 }
    const stagger = (addSeq++ % 5) * 26
    return { x: at.x + stagger, y: at.y + stagger }
  }

  /** 卡片是按钮：不吞默认动作的话空格会滚动面板列表、Enter 会走原生激活 */
  function paletteCardAction(ev: KeyboardEvent): 'add' | 'preview' | null {
    if (ev.key !== 'Enter' && ev.key !== ' ') return null
    ev.preventDefault()
    // 长按会连发 repeat 事件：只认首次按下，避免一口气建一串节点
    if (ev.repeat) return null
    return ev.shiftKey ? 'preview' : 'add'
  }

  function onAssetCardKey(ev: KeyboardEvent, a: Asset): void {
    const action = paletteCardAction(ev)
    if (action === 'preview') openAssetPreview(a)
    if (action === 'add') void onDropAsset({ assetId: a.id, ...centerDropAt() })
  }

  function onEntityCardKey(ev: KeyboardEvent, e: EntityItem): void {
    const action = paletteCardAction(ev)
    if (action === 'preview') void openEntityPreview(e)
    if (action === 'add')
      void onDropEntity({ entityId: e.id, ...centerDropAt() })
  }

  return {
    paletteDragStart,
    ENT_KIND_TEXT,
    paletteEntityDragStart,
    onDropEntity,
    pickFiles,
    onFilePicked,
    onAssetCardKey,
    onEntityCardKey,
    previewAssets,
    previewIdx,
    closePreview,
    openAssetPreview,
    openEntityPreview,
    onPreviewChanged,
    onPreviewAppended,
  }
}

export type CanvasPalette = ReturnType<typeof useCanvasPalette>
