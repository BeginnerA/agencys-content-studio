<script setup lang="ts">
/**
 * 创作画布小地图（节点缩略 + 当前视口矩形；点击/拖拽定位视口）
 * —— 坐标经 SVG CTM 逆映射回世界坐标，直接调用父级 centerOn；不拦截画布手势
 */
import { computed, ref } from 'vue'
import type { CanvasDocNode } from '../../../lib/types'
import { DEFAULT_H, NODE_W } from './internals'

const props = defineProps<{
  nodes: CanvasDocNode[]
  selectedIds: number[]
  nodeHeights: Record<number, number>
  pan: { x: number; y: number }
  zoom: number
  viewW: number
  viewH: number
  centerOn: (x: number, y: number) => void
}>()

const svgEl = ref<SVGSVGElement | null>(null)

function nodeH(n: CanvasDocNode): number {
  return props.nodeHeights[n.id] ?? DEFAULT_H
}

const viewRect = computed(() => {
  const z = props.zoom || 1
  return {
    x: -props.pan.x / z,
    y: -props.pan.y / z,
    w: Math.max(1, props.viewW / z),
    h: Math.max(1, props.viewH / z),
  }
})

/** 节点与视口并集外包 + 8% 留白（按长边计，小画布也不至于贴边） */
const vb = computed(() => {
  const v = viewRect.value
  let minX = v.x
  let minY = v.y
  let maxX = v.x + v.w
  let maxY = v.y + v.h
  for (const n of props.nodes) {
    minX = Math.min(minX, n.x)
    minY = Math.min(minY, n.y)
    maxX = Math.max(maxX, n.x + NODE_W)
    maxY = Math.max(maxY, n.y + nodeH(n))
  }
  const span = Math.max(maxX - minX, maxY - minY, 1)
  const pad = span * 0.08
  return {
    x: minX - pad,
    y: minY - pad,
    w: Math.max(1, maxX - minX) + pad * 2,
    h: Math.max(1, maxY - minY) + pad * 2,
  }
})

function worldAt(ev: PointerEvent): { x: number; y: number } | null {
  const svg = svgEl.value
  const ctm = svg?.getScreenCTM()
  if (!svg || !ctm) return null
  const pt = svg.createSVGPoint()
  pt.x = ev.clientX
  pt.y = ev.clientY
  const w = pt.matrixTransform(ctm.inverse())
  return { x: w.x, y: w.y }
}

let dragging = false
function moveTo(ev: PointerEvent): void {
  const p = worldAt(ev)
  if (p) props.centerOn(p.x, p.y)
}
function onDown(ev: PointerEvent): void {
  if (ev.button !== 0) return
  ev.preventDefault()
  dragging = true
  ;(ev.currentTarget as SVGSVGElement).setPointerCapture(ev.pointerId)
  moveTo(ev)
}
function onMove(ev: PointerEvent): void {
  if (dragging) moveTo(ev)
}
function onUp(ev: PointerEvent): void {
  if (!dragging) return
  dragging = false
  const el = ev.currentTarget as SVGSVGElement
  if (el.hasPointerCapture(ev.pointerId)) el.releasePointerCapture(ev.pointerId)
}
</script>

<template>
  <div
    class="cb-minimap"
    role="group"
    aria-label="画布小地图"
    title="小地图：点击或拖拽定位视口"
    @pointerdown.stop
    @pointermove.stop
    @pointerup.stop
    @pointercancel.stop
    @dblclick.stop
  >
    <svg
      ref="svgEl"
      :viewBox="`${vb.x} ${vb.y} ${vb.w} ${vb.h}`"
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label="画布缩略图，点击或拖拽定位视口"
      @pointerdown="onDown"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointercancel="onUp"
      @dblclick.stop
    >
      <rect
        v-for="n in props.nodes"
        :key="n.id"
        :x="n.x"
        :y="n.y"
        :width="NODE_W"
        :height="nodeH(n)"
        class="mm-node"
        :class="[`k-${n.kind}`, { sel: props.selectedIds.includes(n.id) }]"
      />
      <rect
        :x="viewRect.x"
        :y="viewRect.y"
        :width="viewRect.w"
        :height="viewRect.h"
        class="mm-view"
      />
    </svg>
  </div>
</template>

<style scoped>
.cb-minimap {
  position: absolute;
  right: 16px;
  bottom: 68px;
  z-index: 4;
  width: 148px;
  height: 98px;
  padding: 4px;
  box-sizing: border-box;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: color-mix(in srgb, var(--panel) 92%, transparent);
  box-shadow: var(--shadow);
  backdrop-filter: blur(12px);
}

.cb-minimap svg {
  display: block;
  width: 100%;
  height: 100%;
  cursor: crosshair;
  touch-action: none;
}

.mm-node {
  fill: var(--text-3);
  fill-opacity: 0.6;
}

.mm-node.k-asset {
  fill: var(--ok);
}

.mm-node.k-gen {
  fill: var(--accent-h);
}

.mm-node.k-entity,
.mm-node.k-variant {
  fill: var(--warn);
}

.mm-node.k-run {
  fill: var(--run);
}

.mm-node.k-text {
  fill: var(--text-2);
}

.mm-node.k-stage3d {
  fill: var(--accent-h);
}

.mm-node.sel {
  fill: var(--accent);
  fill-opacity: 1;
  stroke: var(--accent);
  stroke-width: 1.5;
  vector-effect: non-scaling-stroke;
}

.mm-view {
  fill: color-mix(in srgb, var(--accent) 12%, transparent);
  stroke: var(--accent);
  stroke-width: 1.5;
  vector-effect: non-scaling-stroke;
  pointer-events: none;
}

@container canvas-viewport (max-width: 520px) {
  .cb-minimap {
    display: none;
  }
}
</style>
