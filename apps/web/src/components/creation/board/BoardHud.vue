<script setup lang="ts">
/**
 * 创作画布 · 左下视图控制条与操作指南。
 * 指针工具、适应视口、缩放与连线显示收进一条悬浮胶囊；操作指南另挂圆形问号按钮向上展开。
 * 不拦截视口手势（pointerdown / dblclick / keydown 全部 stop）；状态真源仍在父级。
 */
import Icon from '../../common/Icon.vue'
import type { BoardTool, EdgeStyle } from './internals'

const EDGE_LABEL: Record<EdgeStyle, string> = {
  curve: '曲线',
  straight: '直线',
  hidden: '隐藏',
}
/** 按钮图标随当前档切换：曲线档画贝塞尔、直线档画直线、隐藏档连线打叉 */
const EDGE_ICON: Record<EdgeStyle, string> = {
  curve: 'edge-curve',
  straight: 'edge-straight',
  hidden: 'edge-hidden',
}
const EDGE_ORDER: EdgeStyle[] = ['curve', 'straight', 'hidden']

const props = defineProps<{
  zoom: number
  zoomBy: (f: number) => void
  fitView: () => void
  tool: BoardTool
  setTool: (t: BoardTool) => void
  edgeStyle: EdgeStyle
  setEdgeStyle: (s: EdgeStyle) => void
}>()

function cycleEdge(): void {
  const next =
    EDGE_ORDER[(EDGE_ORDER.indexOf(props.edgeStyle) + 1) % EDGE_ORDER.length]
  props.setEdgeStyle(next ?? 'curve')
}
</script>

<template>
  <div
    class="cb-hud"
    role="toolbar"
    aria-label="画布视图控制"
    @pointerdown.stop
    @dblclick.stop
    @keydown.stop
  >
    <div class="cb-pill" role="group" aria-label="指针与缩放">
      <button
        type="button"
        class="cb-hbtn"
        :class="{ on: tool === 'select' }"
        :aria-pressed="tool === 'select'"
        title="选择工具：框选与拖动节点（V）"
        aria-label="选择工具"
        @click="setTool('select')"
      >
        <Icon name="pointer" :size="15" />
      </button>
      <button
        type="button"
        class="cb-hbtn"
        :class="{ on: tool === 'pan' }"
        :aria-pressed="tool === 'pan'"
        title="平移工具：左键拖动画布（H）"
        aria-label="平移工具"
        @click="setTool('pan')"
      >
        <Icon name="move" :size="15" />
      </button>
      <button
        type="button"
        class="cb-hbtn"
        title="适应全部节点（F）"
        aria-label="适应全部节点"
        @click="fitView"
      >
        <Icon name="fit" :size="15" />
      </button>
      <span class="cb-sep" aria-hidden="true" />
      <button
        type="button"
        class="cb-hbtn"
        title="缩小"
        aria-label="缩小"
        @click="zoomBy(1 / 1.25)"
      >
        <Icon name="zoom-out" :size="14" />
      </button>
      <button
        type="button"
        class="cb-pct"
        title="恢复 100% 缩放"
        aria-label="恢复 100% 缩放"
        @click="zoomBy(1 / zoom)"
      >
        {{ Math.round(zoom * 100) }}%
      </button>
      <button
        type="button"
        class="cb-hbtn"
        title="放大"
        aria-label="放大"
        @click="zoomBy(1.25)"
      >
        <Icon name="zoom-in" :size="14" />
      </button>
    </div>

    <div class="cb-pill" role="group" aria-label="连线显示">
      <button
        type="button"
        class="cb-hbtn"
        :title="`连线显示：${EDGE_LABEL[edgeStyle]}（点击切换曲线 / 直线 / 隐藏）`"
        :aria-label="`连线显示：${EDGE_LABEL[edgeStyle]}，点击切换`"
        @click="cycleEdge"
      >
        <Icon :name="EDGE_ICON[edgeStyle]" :size="15" />
      </button>
    </div>

    <details
      class="cb-help"
      @keydown.esc.prevent="
        ($event.currentTarget as HTMLDetailsElement).open = false
      "
    >
      <summary title="操作指南与快捷键" aria-label="操作指南与快捷键">
        <Icon name="help" :size="16" />
      </summary>
      <div class="help-card">
        <div class="help-head">
          <strong>画布操作</strong>
          <span>鼠标 + 快捷键速查</span>
        </div>

        <section class="help-group">
          <h4>视图</h4>
          <dl>
            <div class="help-row">
              <dt>框选节点</dt>
              <dd><kbd>空白处</kbd><span>左键拖动</span></dd>
            </div>
            <div class="help-row">
              <dt>平移画布</dt>
              <dd>
                <kbd>空格</kbd><span>+</span><kbd>拖动</kbd><span>/ 中键 /</span
                ><kbd>H</kbd>
              </dd>
            </div>
            <div class="help-row">
              <dt>指针工具</dt>
              <dd>
                <span>左下角切换</span><kbd>V</kbd><span>/</span><kbd>H</kbd>
              </dd>
            </div>
            <div class="help-row">
              <dt>连线显示</dt>
              <dd><span>左下角连线按钮切换 曲线 / 直线 / 隐藏</span></dd>
            </div>
            <div class="help-row">
              <dt>小地图</dt>
              <dd><span>右下角缩略图，点击或拖拽定位</span></dd>
            </div>
            <div class="help-row">
              <dt>缩放 / 适应</dt>
              <dd><span>滚轮 /</span><kbd>F</kbd></dd>
            </div>
          </dl>
        </section>

        <section class="help-group">
          <h4>节点</h4>
          <dl>
            <div class="help-row help-row-wide">
              <dt>新建节点</dt>
              <dd>
                左侧竖栏一键新建常用类型，或<kbd>双击空白</kbd>弹出完整新建节点菜单
              </dd>
            </div>
            <div class="help-row">
              <dt>复制 / 成组</dt>
              <dd><kbd>Ctrl+D</kbd><span>/</span><kbd>Ctrl+G</kbd></dd>
            </div>
            <div class="help-row">
              <dt>撤销 / 重做</dt>
              <dd><kbd>Ctrl+Z</kbd><span>/</span><kbd>Ctrl+Shift+Z</kbd></dd>
            </div>
          </dl>
        </section>

        <section class="help-group">
          <h4>选择与联动</h4>
          <dl>
            <div class="help-row">
              <dt>多选 / 全选</dt>
              <dd><kbd>Shift+单击</kbd><span>/</span><kbd>Ctrl+A</kbd></dd>
            </div>
            <div class="help-row">
              <dt>删除 / 取消</dt>
              <dd><kbd>Del</kbd><span>/</span><kbd>Esc</kbd></dd>
            </div>
            <div class="help-row help-row-wide">
              <dt>选中联动</dt>
              <dd>
                <span class="link-dot link-next"></span>流动紫虚线 = 下一步
                <span class="link-dot link-prev"></span>淡紫 = 上一步
              </dd>
            </div>
          </dl>
        </section>
      </div>
    </details>
  </div>
</template>

<style scoped>
.cb-hud {
  position: absolute;
  left: 16px;
  bottom: 16px;
  z-index: 5;
  display: flex;
  align-items: flex-end;
  gap: 8px;
  pointer-events: none;
}

.cb-hud > * {
  pointer-events: auto;
}

.cb-pill {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px;
  background: color-mix(in srgb, var(--panel) 94%, transparent);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: var(--shadow);
  backdrop-filter: blur(12px);
}

.cb-hbtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: none;
  border-radius: 9px;
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  transition:
    background 0.15s ease,
    color 0.15s ease;
}

.cb-hbtn:hover {
  background: var(--hover);
  color: var(--text);
}

.cb-hbtn.on {
  background: var(--accent-weak);
  color: var(--text);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 42%, transparent);
}

.cb-sep {
  width: 1px;
  height: 18px;
  margin: 0 3px;
  background: var(--border);
}

.cb-pct {
  min-width: 50px;
  height: 32px;
  padding: 0 6px;
  border: none;
  border-radius: 9px;
  background: transparent;
  color: var(--text-2);
  font: inherit;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition:
    background 0.15s ease,
    color 0.15s ease;
}

.cb-pct:hover {
  background: var(--hover);
  color: var(--text);
}

.cb-help {
  position: relative;
  font-size: 12px;
  color: var(--text-2);
}

.cb-help summary {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  list-style: none;
  cursor: pointer;
  color: var(--text-2);
  background: color-mix(in srgb, var(--panel) 94%, transparent);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: var(--shadow);
  backdrop-filter: blur(12px);
  transition:
    background 0.15s ease,
    color 0.15s ease,
    border-color 0.15s ease;
}

.cb-help summary::-webkit-details-marker {
  display: none;
}

.cb-help summary:hover,
.cb-help[open] summary {
  color: var(--text);
  border-color: var(--border-strong);
}

.help-card {
  position: absolute;
  left: 0;
  bottom: calc(100% + 10px);
  width: 340px;
  max-width: calc(100cqw - 32px);
  max-height: calc(100cqh - 96px);
  padding: 0;
  overflow-y: auto;
  color: var(--text);
  background: var(--panel);
  border: 1px solid var(--border-strong);
  border-radius: 16px;
  box-shadow: var(--shadow-lg);
}

.help-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 12px 14px;
  background: var(--grad-brand);
}

.help-head strong {
  font-size: 13px;
  letter-spacing: 0.02em;
  color: var(--text);
}

.help-head span {
  font-size: 11px;
  color: color-mix(in srgb, var(--text) 78%, transparent);
}

.help-group {
  padding: 10px 14px;
}

.help-group + .help-group {
  border-top: 1px solid var(--border);
}

.help-group h4 {
  margin: 0 0 8px;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.08em;
  color: var(--text-3);
}

.help-group dl {
  display: grid;
  gap: 7px;
  margin: 0;
}

.help-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}

.help-row dt {
  flex-shrink: 0;
  color: var(--text);
}

.help-row dd {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
  margin: 0;
  color: var(--text-2);
  text-align: right;
}

.help-row-wide {
  flex-direction: column;
  gap: 3px;
  align-items: flex-start;
}

.help-row-wide dd {
  gap: 4px;
  text-align: left;
}

.help-row kbd {
  padding: 1px 6px;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text);
  background: var(--code-bg);
  border: 1px solid var(--border-strong);
  border-bottom-width: 2px;
  border-radius: 5px;
}

.link-dot {
  display: inline-block;
  width: 14px;
  height: 0;
  margin: 0 2px;
  vertical-align: middle;
  border-top: 2px dashed var(--accent-h);
}

.link-prev {
  border-top-color: color-mix(in srgb, var(--accent-h) 45%, transparent);
}

@container canvas-viewport (max-width: 420px) {
  .cb-hud {
    left: 10px;
    bottom: 10px;
  }

  .cb-pct {
    min-width: 44px;
  }
}

@media (pointer: coarse) {
  .cb-hbtn,
  .cb-pct {
    width: 44px;
    height: 44px;
  }

  .cb-help summary {
    width: 44px;
    height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .cb-hbtn,
  .cb-pct,
  .cb-help summary {
    transition: none;
  }
}
</style>
