<script setup lang="ts">
/**
 * 「新建节点」菜单（双击画布空白处弹出，锚点在指针位置）：
 * 完整目录 = 节点类型 + 更多子菜单 + 工作流模板 / 资产库 / 本地上传；
 * 导轨上的快捷图标是同一批动作的一键入口，节点落点由父级决定（双击处 / 视口中心）。
 * 位置在挂载后按容器实测收进可视区；右侧空间不足时子菜单翻到左侧展开。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from '../../components/common/Icon.vue'
import type { NodePreset } from './use-canvas-commands'

const props = defineProps<{
  /** 锚点：相对宿主容器（.cb-stage）的像素坐标 */
  x: number
  y: number
  canAdd: boolean
  canSendRun: boolean
}>()

const emit = defineEmits<{
  add: [preset: NodePreset]
  picker: [kind: 'image' | 'video' | 'audio' | 'entity']
  stage3d: []
  upload: []
  overview: []
  snaps: []
  trash: []
  sendRun: []
  close: []
}>()

const root = ref<HTMLElement | null>(null)
const pos = ref({ left: props.x, top: props.y })
const subwrap = ref<HTMLElement | null>(null)
const submenu = ref<HTMLElement | null>(null)
const submenuOpen = ref(false)
const subPos = ref({ left: 0, top: 0 })

const addReason = computed(() => (props.canAdd ? '' : '请先新建或选择画布'))
const sendReason = computed(() =>
  props.canAdd && props.canSendRun
    ? '选择工作流模板并预填画布产物'
    : !props.canAdd
      ? addReason.value
      : '画布暂无可送去运行的素材产物',
)

/** 动作先行、菜单由父级在处理动作时关闭（先关会清掉双击落点） */
function act(fn: () => void): void {
  submenuOpen.value = false
  fn()
}
function add(preset: NodePreset): void {
  if (!props.canAdd) return
  act(() => emit('add', preset))
}
function picker(kind: 'image' | 'video' | 'audio' | 'entity'): void {
  if (!props.canAdd) return
  act(() => emit('picker', kind))
}
function upload(): void {
  if (!props.canAdd) return
  act(() => emit('upload'))
}
function sendRun(): void {
  if (!props.canAdd || !props.canSendRun) return
  act(() => emit('sendRun'))
}
function stage3d(): void {
  if (!props.canAdd) return
  act(() => emit('stage3d'))
}
function tool(fn: () => void): void {
  act(fn)
}

function onOutside(event: Event): void {
  const el = root.value
  if (el && event.target instanceof Node && !el.contains(event.target)) {
    emit('close')
  }
}
function onKey(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  onEsc()
}
function onEsc(): void {
  if (submenuOpen.value) {
    submenuOpen.value = false
    return
  }
  emit('close')
}

/** 挂载后实测收进容器可视区；容器比菜单还矮时贴顶并允许内部滚动 */
async function clampIntoHost(): Promise<void> {
  await nextTick()
  const m = root.value
  const host = m?.parentElement
  if (!m || !host) return
  const mw = m.offsetWidth
  const mh = m.offsetHeight
  const left = Math.max(12, Math.min(props.x, host.clientWidth - mw - 12))
  const top = Math.max(12, Math.min(props.y, host.clientHeight - mh - 12))
  pos.value = { left, top }
}

/**
 * 子菜单用 fixed 挂视口坐标：留在菜单滚动容器里，展开时会被 overflow 裁切，
 * 还会把 scrollWidth 撑出去顶出一条横向滚动条。
 * 落位一律取布局盒数值（自身 pos + offsetTop/offsetWidth）而不是 getBoundingClientRect：
 * 菜单入场有缩放动画，动画期间矩形是被变换过的虚值，照它落位会偏出几像素。
 */
function subAnchor(): {
  menuLeft: number
  menuRight: number
  rowTop: number
} | null {
  const m = root.value
  const wrap = subwrap.value
  const host = m?.parentElement
  if (!m || !wrap || !host) return null
  const hr = host.getBoundingClientRect()
  const menuLeft = hr.left + pos.value.left
  return {
    menuLeft,
    menuRight: menuLeft + m.offsetWidth,
    rowTop: hr.top + pos.value.top + wrap.offsetTop,
  }
}
function openSub(): void {
  if (submenuOpen.value) return
  submenuOpen.value = true
  void refineSub()
}
async function refineSub(): Promise<void> {
  await nextTick()
  const s = submenu.value
  const a = subAnchor()
  if (!a || !s) return
  let left = a.menuRight - 2
  if (left + s.offsetWidth > window.innerWidth - 8) {
    left = a.menuLeft - s.offsetWidth + 2
  }
  const top = Math.max(
    8,
    Math.min(a.rowTop - 6, window.innerHeight - s.offsetHeight - 8),
  )
  subPos.value = { left, top }
}
function closeSub(): void {
  submenuOpen.value = false
}

onMounted(() => {
  document.addEventListener('pointerdown', onOutside, true)
  window.addEventListener('keydown', onKey)
  void clampIntoHost()
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onOutside, true)
  window.removeEventListener('keydown', onKey)
})
watch([() => props.x, () => props.y], () => {
  submenuOpen.value = false
  void clampIntoHost()
})
</script>

<template>
  <div
    ref="root"
    class="nm-menu"
    role="menu"
    aria-label="新建节点"
    :style="{ left: pos.left + 'px', top: pos.top + 'px' }"
    @scroll="closeSub"
    @keydown.stop
    @keydown.esc.stop.prevent="onEsc"
  >
    <div class="nm-head">新建节点</div>

    <button
      type="button"
      role="menuitem"
      class="nm-row"
      :disabled="!canAdd"
      :title="canAdd ? '新建文本节点' : addReason"
      @click="add('text')"
    >
      <Icon name="type" :size="16" />
      <span>文本</span>
    </button>
    <button
      type="button"
      role="menuitem"
      class="nm-row"
      :disabled="!canAdd"
      :title="canAdd ? '新建图片生成节点' : addReason"
      @click="add('image')"
    >
      <Icon name="photo" :size="16" />
      <span>图片</span>
    </button>
    <button
      type="button"
      role="menuitem"
      class="nm-row"
      :disabled="!canAdd"
      :title="canAdd ? '新建视频生成节点' : addReason"
      @click="add('video')"
    >
      <Icon name="video" :size="16" />
      <span>视频</span>
    </button>
    <button
      type="button"
      role="menuitem"
      class="nm-row"
      :disabled="!canAdd"
      :title="canAdd ? '新建音频生成节点' : addReason"
      @click="add('audio')"
    >
      <Icon name="speaker-wave" :size="16" />
      <span>音频</span>
    </button>
    <button
      type="button"
      role="menuitem"
      class="nm-row"
      :disabled="!canAdd"
      :title="canAdd ? '新建音视频合成节点' : addReason"
      @click="add('compose')"
    >
      <Icon name="film" :size="16" />
      <span>音视频合成</span>
    </button>
    <button
      type="button"
      role="menuitem"
      class="nm-row"
      :disabled="!canAdd"
      :title="canAdd ? '从主体库选择实体加入画布' : addReason"
      @click="picker('entity')"
    >
      <Icon name="users" :size="16" />
      <span>主体</span>
    </button>
    <button
      type="button"
      role="menuitem"
      class="nm-row"
      :disabled="!canAdd"
      :title="canAdd ? '选择或新建 3D 导演台舞台并加入画布' : addReason"
      @click="stage3d"
    >
      <Icon name="cube" :size="16" />
      <span>3D 导演台</span>
    </button>

    <div
      ref="subwrap"
      class="nm-subwrap"
      @mouseenter="openSub"
      @mouseleave="closeSub"
    >
      <button
        type="button"
        role="menuitem"
        class="nm-row has-sub"
        :class="{ on: submenuOpen }"
        :aria-expanded="submenuOpen"
        aria-haspopup="menu"
        @click="submenuOpen ? closeSub() : openSub()"
      >
        <Icon name="more" :size="16" />
        <span>更多</span>
        <Icon name="chevron-right" :size="13" class="nm-caret" />
      </button>
      <div
        v-if="submenuOpen"
        ref="submenu"
        class="nm-submenu"
        :style="{ left: subPos.left + 'px', top: subPos.top + 'px' }"
        role="menu"
        aria-label="更多节点类型与工具"
      >
        <button
          type="button"
          role="menuitem"
          class="nm-row"
          :disabled="!canAdd"
          :title="canAdd ? '新建 LLM 文本处理节点' : addReason"
          @click="add('llm')"
        >
          <Icon name="sparkles" :size="16" />
          <span>LLM 文本处理</span>
        </button>
        <button
          type="button"
          role="menuitem"
          class="nm-row"
          title="查看节点状态并定位"
          @click="tool(() => emit('overview'))"
        >
          <Icon name="search" :size="16" />
          <span>节点总览</span>
        </button>
        <button
          type="button"
          role="menuitem"
          class="nm-row"
          title="保存或恢复画布快照"
          @click="tool(() => emit('snaps'))"
        >
          <Icon name="clock" :size="16" />
          <span>文档快照</span>
        </button>
        <button
          type="button"
          role="menuitem"
          class="nm-row"
          title="恢复或彻底删除画布"
          @click="tool(() => emit('trash'))"
        >
          <Icon name="inbox" :size="16" />
          <span>回收站</span>
        </button>
      </div>
    </div>

    <div class="nm-div" role="separator" />

    <button
      type="button"
      role="menuitem"
      class="nm-row"
      :disabled="!canAdd || !canSendRun"
      :title="sendReason"
      @click="sendRun"
    >
      <Icon name="flow" :size="16" />
      <span>工作流模板</span>
    </button>
    <button
      type="button"
      role="menuitem"
      class="nm-row"
      :disabled="!canAdd"
      :title="canAdd ? '打开资产库并选择素材加入画布' : addReason"
      @click="picker('image')"
    >
      <Icon name="folder" :size="16" />
      <span>从资产库选择</span>
    </button>
    <button
      type="button"
      role="menuitem"
      class="nm-row"
      :disabled="!canAdd"
      :title="canAdd ? '从本机选择图片、视频或音频上传' : addReason"
      @click="upload"
    >
      <Icon name="upload" :size="16" />
      <span>本地上传</span>
    </button>
  </div>
</template>

<style scoped>
.nm-menu {
  position: absolute;
  z-index: 16;
  width: 232px;
  max-height: calc(100% - 24px);
  overflow-y: auto;
  padding: 8px;
  background: var(--panel);
  border: 1px solid var(--border-strong);
  border-radius: 18px;
  box-shadow: var(--shadow-lg);
  animation: nm-in 0.12s ease;
}

@keyframes nm-in {
  from {
    opacity: 0;
    transform: scale(0.97);
  }
}

.nm-head {
  padding: 5px 10px 7px;
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--text-3);
}

.nm-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 38px;
  padding: 7px 10px;
  border: none;
  border-radius: 10px;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s ease;
}

.nm-row .ic {
  flex: none;
  color: var(--text-2);
}

.nm-row:hover:not(:disabled),
.nm-row:focus-visible,
.nm-row.on {
  background: var(--raised);
}

.nm-row:hover:not(:disabled) .ic,
.nm-row:focus-visible .ic,
.nm-row.on .ic {
  color: var(--accent-h);
}

.nm-row:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

.nm-caret {
  margin-left: auto;
  color: var(--text-3);
}

.nm-div {
  height: 1px;
  margin: 6px 8px;
  background: var(--border);
}

.nm-submenu {
  position: fixed;
  z-index: 17;
  width: 188px;
  padding: 6px;
  background: var(--panel);
  border: 1px solid var(--border-strong);
  border-radius: 16px;
  box-shadow: var(--shadow-lg);
}

@media (pointer: coarse) {
  .nm-row {
    min-height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .nm-menu {
    animation: none;
  }

  .nm-row {
    transition: none;
  }
}
</style>
