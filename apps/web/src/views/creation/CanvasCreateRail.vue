<script setup lang="ts">
/**
 * 画布左侧悬浮新建轨道。
 * 主图标直接新建对应节点；四宫格加号展开完整「新建节点」菜单（含更多子菜单与资产库 / 上传入口）。
 * 所有入口都落到现有能力：节点由父级经画布命令创建，3D 导演台是项目既有页面。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import Icon from '../../components/common/Icon.vue'
import type { NodePreset } from './use-canvas-commands'

const props = defineProps<{
  canAdd: boolean
  canSendRun: boolean
  projectId: number | null
  episode: number | null
}>()

const emit = defineEmits<{
  add: [preset: NodePreset]
  picker: [kind: 'image' | 'video' | 'audio' | 'entity']
  upload: []
  overview: []
  snaps: []
  trash: []
  sendRun: []
}>()

const router = useRouter()
const root = ref<HTMLElement | null>(null)
const menuOpen = ref(false)
const submenuOpen = ref(false)

const addReason = computed(() => (props.canAdd ? '' : '请先新建或选择画布'))
const sendReason = computed(() =>
  props.canAdd && props.canSendRun
    ? '选择工作流模板并预填画布产物'
    : !props.canAdd
      ? addReason.value
      : '画布暂无可送去运行的素材产物',
)
const stage3dLink = computed(() => {
  if (props.projectId == null) return null
  return {
    path: `/projects/${props.projectId}/stage3d`,
    query: props.episode != null ? { episode: String(props.episode) } : {},
  }
})

function closeMenu(): void {
  menuOpen.value = false
  submenuOpen.value = false
}
function toggleMenu(): void {
  if (menuOpen.value) closeMenu()
  else menuOpen.value = true
}
function add(preset: NodePreset): void {
  if (!props.canAdd) return
  closeMenu()
  emit('add', preset)
}
function picker(kind: 'image' | 'video' | 'audio' | 'entity'): void {
  if (!props.canAdd) return
  closeMenu()
  emit('picker', kind)
}
function upload(): void {
  if (!props.canAdd) return
  closeMenu()
  emit('upload')
}
function quickSendRun(): void {
  if (!props.canAdd || !props.canSendRun) return
  closeMenu()
  emit('sendRun')
}
function goStage3d(): void {
  if (!stage3dLink.value) return
  closeMenu()
  void router.push(stage3dLink.value)
}
function openOverview(): void {
  closeMenu()
  emit('overview')
}
function openSnaps(): void {
  closeMenu()
  emit('snaps')
}
function openTrash(): void {
  closeMenu()
  emit('trash')
}

function onOutside(event: Event): void {
  if (!menuOpen.value) return
  if (event.target instanceof Node && root.value?.contains(event.target)) return
  closeMenu()
}
function onKey(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !menuOpen.value) return
  onEsc()
}
function onEsc(): void {
  if (!menuOpen.value) return
  if (submenuOpen.value) {
    submenuOpen.value = false
    return
  }
  closeMenu()
}

watch(menuOpen, (open) => {
  if (!open) submenuOpen.value = false
})

onMounted(() => {
  document.addEventListener('pointerdown', onOutside, true)
  window.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onOutside, true)
  window.removeEventListener('keydown', onKey)
})
</script>

<template>
  <div
    ref="root"
    class="cb-rail-wrap"
    @keydown.stop
    @keydown.esc.stop.prevent="onEsc"
  >
    <nav class="cb-rail" aria-label="新建节点与素材">
      <button
        type="button"
        class="cb-rail-btn"
        :disabled="!canAdd"
        :title="canAdd ? '文本节点' : addReason"
        aria-label="新建文本节点"
        @click="add('text')"
      >
        <Icon name="type" :size="18" />
      </button>
      <button
        type="button"
        class="cb-rail-btn"
        :disabled="!canAdd"
        :title="canAdd ? '图片生成' : addReason"
        aria-label="新建图片生成节点"
        @click="add('image')"
      >
        <Icon name="photo" :size="18" />
      </button>
      <button
        type="button"
        class="cb-rail-btn"
        :disabled="!canAdd"
        :title="canAdd ? '视频生成' : addReason"
        aria-label="新建视频生成节点"
        @click="add('video')"
      >
        <Icon name="video" :size="18" />
      </button>
      <button
        type="button"
        class="cb-rail-btn"
        :disabled="!canAdd"
        :title="canAdd ? '音频配音' : addReason"
        aria-label="新建音频生成节点"
        @click="add('audio')"
      >
        <Icon name="speaker-wave" :size="18" />
      </button>
      <button
        type="button"
        class="cb-rail-btn"
        :disabled="!canAdd"
        :title="canAdd ? '音视频合成' : addReason"
        aria-label="新建音视频合成节点"
        @click="add('compose')"
      >
        <Icon name="film" :size="18" />
      </button>
      <button
        type="button"
        class="cb-rail-btn"
        :disabled="!canAdd"
        :title="canAdd ? '从主体库选择并加入画布' : addReason"
        aria-label="从主体库选择"
        @click="picker('entity')"
      >
        <Icon name="users" :size="18" />
      </button>

      <span class="cb-rail-div" aria-hidden="true" />

      <RouterLink
        v-if="stage3dLink"
        class="cb-rail-btn"
        :to="stage3dLink"
        title="打开 3D 导演台"
        aria-label="打开 3D 导演台"
      >
        <Icon name="cube" :size="18" />
      </RouterLink>
      <button
        v-else
        type="button"
        class="cb-rail-btn"
        disabled
        title="进入项目后可使用 3D 导演台"
        aria-label="3D 导演台不可用"
      >
        <Icon name="cube" :size="18" />
      </button>

      <button
        type="button"
        class="cb-rail-btn"
        :class="{ on: menuOpen }"
        :aria-expanded="menuOpen"
        aria-haspopup="menu"
        title="新建节点：展开全部类型与入口"
        aria-label="新建节点"
        @click="toggleMenu"
      >
        <Icon name="grid-plus" :size="18" />
      </button>

      <span class="cb-rail-div" aria-hidden="true" />

      <button
        type="button"
        class="cb-rail-btn"
        :disabled="!canAdd"
        :title="canAdd ? '从资产库选择' : addReason"
        aria-label="从资产库选择"
        @click="picker('image')"
      >
        <Icon name="folder" :size="18" />
      </button>
      <button
        type="button"
        class="cb-rail-btn"
        :disabled="!canAdd"
        :title="canAdd ? '本地上传文件' : addReason"
        aria-label="本地上传文件"
        @click="upload"
      >
        <Icon name="upload" :size="18" />
      </button>
    </nav>

    <Transition name="cb-menu">
      <div v-if="menuOpen" class="cb-create" role="menu" aria-label="新建节点">
        <div class="cb-create-head">新建节点</div>

        <button
          type="button"
          role="menuitem"
          class="cb-create-row"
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
          class="cb-create-row"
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
          class="cb-create-row"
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
          class="cb-create-row"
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
          class="cb-create-row"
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
          class="cb-create-row"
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
          class="cb-create-row"
          :disabled="!stage3dLink"
          :title="stage3dLink ? '打开 3D 导演台' : '进入项目后可使用 3D 导演台'"
          @click="goStage3d"
        >
          <Icon name="cube" :size="16" />
          <span>3D 导演台</span>
        </button>

        <div
          class="cb-subwrap"
          @mouseenter="submenuOpen = true"
          @mouseleave="submenuOpen = false"
        >
          <button
            type="button"
            role="menuitem"
            class="cb-create-row has-sub"
            :class="{ on: submenuOpen }"
            :aria-expanded="submenuOpen"
            aria-haspopup="menu"
            @click="submenuOpen = !submenuOpen"
          >
            <Icon name="more" :size="16" />
            <span>更多</span>
            <Icon name="chevron-right" :size="13" class="cb-row-caret" />
          </button>
          <Transition name="cb-menu">
            <div
              v-if="submenuOpen"
              class="cb-submenu"
              role="menu"
              aria-label="更多节点类型与工具"
            >
              <button
                type="button"
                role="menuitem"
                class="cb-create-row"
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
                class="cb-create-row"
                title="查看节点状态并定位"
                @click="openOverview"
              >
                <Icon name="search" :size="16" />
                <span>节点总览</span>
              </button>
              <button
                type="button"
                role="menuitem"
                class="cb-create-row"
                title="保存或恢复画布快照"
                @click="openSnaps"
              >
                <Icon name="clock" :size="16" />
                <span>文档快照</span>
              </button>
              <button
                type="button"
                role="menuitem"
                class="cb-create-row"
                title="恢复或彻底删除画布"
                @click="openTrash"
              >
                <Icon name="inbox" :size="16" />
                <span>回收站</span>
              </button>
            </div>
          </Transition>
        </div>

        <div class="cb-create-div" role="separator" />

        <button
          type="button"
          role="menuitem"
          class="cb-create-row"
          :disabled="!canAdd || !canSendRun"
          :title="sendReason"
          @click="quickSendRun"
        >
          <Icon name="flow" :size="16" />
          <span>工作流模板</span>
        </button>
        <button
          type="button"
          role="menuitem"
          class="cb-create-row"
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
          class="cb-create-row"
          :disabled="!canAdd"
          :title="canAdd ? '从本机选择图片、视频或音频上传' : addReason"
          @click="upload"
        >
          <Icon name="upload" :size="16" />
          <span>本地上传</span>
        </button>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.cb-rail-wrap {
  position: absolute;
  left: 16px;
  top: 50%;
  z-index: 15;
  transform: translateY(-50%);
}

.cb-rail {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  width: 52px;
  padding: 6px;
  background: color-mix(in srgb, var(--panel) 94%, transparent);
  border: 1px solid var(--border);
  border-radius: 26px;
  box-shadow: var(--shadow-lg);
  backdrop-filter: blur(14px);
}

.cb-rail-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  padding: 0;
  border: none;
  border-radius: 12px;
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  text-decoration: none;
  transition:
    background 0.15s ease,
    color 0.15s ease;
}

.cb-rail-btn:hover:not(:disabled),
.cb-rail-btn:focus-visible {
  background: var(--raised);
  color: var(--text);
  text-decoration: none;
}

.cb-rail-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.cb-rail-btn.on {
  background: var(--accent-weak);
  color: var(--text);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 45%, transparent);
}

.cb-rail-div {
  width: 22px;
  height: 1px;
  margin: 4px 0;
  background: var(--border);
}

.cb-create {
  position: absolute;
  left: calc(100% + 12px);
  top: 50%;
  transform: translateY(-50%);
  width: 232px;
  padding: 8px;
  background: var(--panel);
  border: 1px solid var(--border-strong);
  border-radius: 18px;
  box-shadow: var(--shadow-lg);
}

.cb-create-head {
  padding: 5px 10px 7px;
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--text-3);
}

.cb-create-row {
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

.cb-create-row .ic {
  flex: none;
  color: var(--text-2);
}

.cb-create-row:hover:not(:disabled),
.cb-create-row:focus-visible,
.cb-create-row.on {
  background: var(--raised);
}

.cb-create-row:hover:not(:disabled) .ic,
.cb-create-row:focus-visible .ic,
.cb-create-row.on .ic {
  color: var(--accent-h);
}

.cb-create-row:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

.cb-row-caret {
  margin-left: auto;
  color: var(--text-3);
}

.cb-create-div {
  height: 1px;
  margin: 6px 8px;
  background: var(--border);
}

.cb-subwrap {
  position: relative;
}

.cb-submenu {
  position: absolute;
  left: calc(100% - 2px);
  top: -6px;
  z-index: 1;
  width: 188px;
  padding: 6px;
  background: var(--panel);
  border: 1px solid var(--border-strong);
  border-radius: 16px;
  box-shadow: var(--shadow-lg);
}

.cb-menu-enter-active,
.cb-menu-leave-active {
  transition:
    opacity 0.14s ease,
    transform 0.14s ease;
}

.cb-menu-enter-from,
.cb-menu-leave-to {
  opacity: 0;
  transform: translateY(-50%) translateX(-4px);
}

.cb-submenu.cb-menu-enter-from,
.cb-submenu.cb-menu-leave-to {
  transform: translateX(-4px);
}

@media (max-height: 640px) {
  .cb-rail-wrap {
    top: 72px;
    transform: none;
  }

  .cb-create {
    top: 0;
    transform: none;
  }
}

@media (pointer: coarse) {
  .cb-rail-btn {
    width: 44px;
    height: 44px;
  }

  .cb-create-row {
    min-height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .cb-rail-btn,
  .cb-create-row,
  .cb-menu-enter-active,
  .cb-menu-leave-active {
    transition: none;
  }
}
</style>
