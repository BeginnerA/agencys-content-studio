<script setup lang="ts">
/**
 * 3D 导演台右侧「对象」面板：场景对象树（机位含「注视点」子项 / 角色），按名称过滤。
 * 机位子项「注视点」与父行同样选中该机位；角色行带可见性开关；机位行可一键设为当前机位。
 * 折叠态双向交给右列：分隔把手在面板收起时先把它展开再让位给拖拽。
 */
import { computed, ref } from 'vue'
import Icon from '../../components/common/Icon.vue'
import type { Stage3dActor, Stage3dCamera } from '../../lib/types'
import type { Stage3dSelection } from './use-stage3d-engine'

const props = defineProps<{
  actors: Stage3dActor[]
  cameras: Stage3dCamera[]
  activeCameraId: string | null
  selection: Stage3dSelection
}>()

const emit = defineEmits<{
  'select-actor': [id: string]
  'select-camera': [id: string]
  'set-active-camera': [id: string]
  'toggle-actor-visible': [id: string]
  'toggle-actor-locked': [id: string]
  'toggle-camera-locked': [id: string]
}>()

const collapsed = defineModel<boolean>('collapsed', { default: false })
const camerasOpen = ref(true)
const actorsOpen = ref(true)
const keyword = ref('')
const collapsedCams = ref<Record<string, boolean>>({})

const kw = computed(() => keyword.value.trim().toLowerCase())

const filteredCameras = computed(() =>
  props.cameras.filter(
    (c) => !kw.value || c.name.toLowerCase().includes(kw.value),
  ),
)

const filteredActors = computed(() =>
  props.actors.filter(
    (a) => !kw.value || a.name.toLowerCase().includes(kw.value),
  ),
)

function actorIcon(actor: Stage3dActor): string {
  return actor.modelAssetId != null ? 'cube' : 'user'
}

function isCamCollapsed(id: string): boolean {
  return !!collapsedCams.value[id]
}

function toggleCam(id: string): void {
  collapsedCams.value = {
    ...collapsedCams.value,
    [id]: !collapsedCams.value[id],
  }
}

function isCamSelected(id: string): boolean {
  return props.selection?.kind === 'camera' && props.selection.id === id
}

function isActorSelected(id: string): boolean {
  return props.selection?.kind === 'actor' && props.selection.id === id
}
</script>

<template>
  <aside class="s3d-objects panel" :class="{ collapsed }" aria-label="对象">
    <div class="obj-head">
      <span class="obj-title"><Icon name="layers" :size="13" /> 对象</span>
      <button
        type="button"
        class="panel-toggle"
        :title="collapsed ? '展开对象面板' : '收起对象面板'"
        :aria-label="collapsed ? '展开对象面板' : '收起对象面板'"
        :aria-expanded="!collapsed"
        @click="collapsed = !collapsed"
      >
        <Icon :name="collapsed ? 'chevron-right' : 'chevron-down'" :size="12" />
      </button>
    </div>

    <template v-if="!collapsed">
      <div class="obj-search">
        <Icon name="search" :size="12" />
        <input
          v-model="keyword"
          type="search"
          aria-label="搜索对象"
          placeholder="搜索对象"
        />
      </div>

      <div class="obj-tree">
        <!-- 机位 -->
        <section class="obj-group">
          <button
            type="button"
            class="group-toggle"
            :aria-expanded="camerasOpen"
            @click="camerasOpen = !camerasOpen"
          >
            <Icon
              :name="camerasOpen ? 'chevron-down' : 'chevron-right'"
              :size="11"
            />
            <Icon name="video" :size="12" />
            <span class="group-label">机位</span>
            <span class="group-count">{{ filteredCameras.length }}</span>
          </button>
          <template v-if="camerasOpen">
            <div v-for="c in filteredCameras" :key="c.id" class="cam-item">
              <div
                class="obj-row"
                :class="{ on: isCamSelected(c.id) && isCamCollapsed(c.id) }"
              >
                <button
                  type="button"
                  class="obj-caret"
                  :title="isCamCollapsed(c.id) ? '展开注视点' : '收起注视点'"
                  :aria-label="
                    isCamCollapsed(c.id) ? '展开注视点' : '收起注视点'
                  "
                  :aria-expanded="!isCamCollapsed(c.id)"
                  @click="toggleCam(c.id)"
                >
                  <Icon
                    :name="
                      isCamCollapsed(c.id) ? 'chevron-right' : 'chevron-down'
                    "
                    :size="10"
                  />
                </button>
                <button
                  type="button"
                  class="obj-row-main"
                  @click="emit('select-camera', c.id)"
                >
                  <Icon name="video" :size="12" />
                  <span class="obj-name">{{ c.name }}</span>
                </button>
                <button
                  type="button"
                  class="obj-act lock"
                  :class="{ locked: c.locked }"
                  :title="c.locked ? '解锁机位' : '锁定机位'"
                  :aria-label="c.locked ? '解锁机位' : '锁定机位'"
                  :aria-pressed="c.locked"
                  @click.stop="emit('toggle-camera-locked', c.id)"
                >
                  <Icon :name="c.locked ? 'lock' : 'lock-open'" :size="12" />
                </button>
                <span v-if="c.id === activeCameraId" class="obj-tag">当前</span>
                <button
                  v-else
                  type="button"
                  class="obj-act"
                  title="设为当前机位"
                  aria-label="设为当前机位"
                  @click.stop="emit('set-active-camera', c.id)"
                >
                  <Icon name="flag" :size="12" />
                </button>
              </div>
              <button
                v-if="!isCamCollapsed(c.id)"
                type="button"
                class="obj-row sub"
                :class="{ on: isCamSelected(c.id) }"
                :aria-current="isCamSelected(c.id) ? 'true' : undefined"
                @click="emit('select-camera', c.id)"
              >
                <Icon name="compass" :size="12" />
                <span class="obj-name">注视点</span>
              </button>
            </div>
            <div v-if="cameras.length === 0" class="obj-hint">
              暂无机位，从左侧「机位」页签添加
            </div>
            <div v-else-if="filteredCameras.length === 0" class="obj-hint">
              没有匹配的机位
            </div>
          </template>
        </section>

        <!-- 角色 -->
        <section class="obj-group">
          <button
            type="button"
            class="group-toggle"
            :aria-expanded="actorsOpen"
            @click="actorsOpen = !actorsOpen"
          >
            <Icon
              :name="actorsOpen ? 'chevron-down' : 'chevron-right'"
              :size="11"
            />
            <Icon name="user" :size="12" />
            <span class="group-label">角色</span>
            <span class="group-count">{{ filteredActors.length }}</span>
          </button>
          <template v-if="actorsOpen">
            <div
              v-for="a in filteredActors"
              :key="a.id"
              class="obj-row"
              :class="{
                on: isActorSelected(a.id),
                off: a.visible === false,
              }"
            >
              <button
                type="button"
                class="obj-row-main"
                @click="emit('select-actor', a.id)"
              >
                <Icon
                  :name="actorIcon(a)"
                  :size="12"
                  :style="{ color: a.color }"
                />
                <span class="obj-name">{{ a.name }}</span>
              </button>
              <button
                type="button"
                class="obj-act lock"
                :class="{ locked: a.locked }"
                :title="a.locked ? '解锁角色' : '锁定角色'"
                :aria-label="a.locked ? '解锁角色' : '锁定角色'"
                :aria-pressed="a.locked"
                @click.stop="emit('toggle-actor-locked', a.id)"
              >
                <Icon :name="a.locked ? 'lock' : 'lock-open'" :size="12" />
              </button>
              <button
                type="button"
                class="obj-act eye"
                :class="{ off: a.visible === false }"
                :title="a.visible === false ? '显示角色' : '隐藏角色'"
                :aria-label="a.visible === false ? '显示角色' : '隐藏角色'"
                :aria-pressed="a.visible !== false"
                @click.stop="emit('toggle-actor-visible', a.id)"
              >
                <Icon name="eye" :size="12" />
              </button>
            </div>
            <div v-if="actors.length === 0" class="obj-hint">
              暂无角色，从左侧「角色」页签添加
            </div>
            <div v-else-if="filteredActors.length === 0" class="obj-hint">
              没有匹配的角色
            </div>
          </template>
        </section>
      </div>
    </template>
  </aside>
</template>

<style scoped>
.s3d-objects {
  /* 高度配比由右列容器写成自定义属性（拖分隔把手改的就是它）；属性缺失时退回内容高度 */
  flex: 0 1 var(--s3d-objects-split, auto);
  /* 保底像素也从右列容器取（与分隔把手的夹紧算式同源），但列整体比「对象保底 + 属性保底」
     还矮时让位：否则这块下限会把属性面板压成只剩一个头，而把手那边已经报到了上限 */
  min-height: min(var(--s3d-objects-min), calc(100% - var(--s3d-props-keep)));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: var(--radius);
  font-size: 12.5px;
}

.s3d-objects.collapsed {
  flex: none;
  min-height: 0;
}

.obj-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 8px 6px 6px 10px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-2);
}

.obj-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.panel-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  transition:
    background 0.16s,
    color 0.16s;
}

.panel-toggle:hover {
  color: var(--text);
  background: var(--hover);
}

.obj-search {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 34px;
  margin: 0 10px 8px;
  padding: 0 11px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--code-bg);
  color: var(--text-3);
}

.obj-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--text);
  font-size: 12.5px;
}

.obj-search input::placeholder {
  color: var(--text-3);
}

.obj-tree {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 10px 10px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.obj-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.group-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 4px 2px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}

.group-toggle:hover {
  color: var(--text);
}

.group-label {
  flex: 1;
}

.group-count {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.cam-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.obj-row {
  display: flex;
  align-items: center;
  gap: 2px;
  width: 100%;
  padding: 2px 4px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--text-2);
  font-size: 12.5px;
  text-align: left;
  transition:
    background 0.16s,
    border-color 0.16s,
    color 0.16s;
}

.obj-row:hover {
  background: var(--hover);
  color: var(--text);
}

.obj-row.on {
  border-color: var(--accent);
  background: var(--accent-weak);
  color: var(--text);
}

.obj-row.off .obj-name {
  color: var(--text-3);
}

.obj-row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 3px 4px;
  border: 0;
  background: transparent;
  color: inherit;
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}

.obj-caret {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 22px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
}

.obj-caret:hover {
  color: var(--text);
  background: var(--hover);
}

.obj-act {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
}

.obj-act:hover {
  color: var(--text);
  background: var(--hover);
}

.obj-act.off {
  opacity: 0.45;
}

.obj-act.lock {
  opacity: 0.5;
}

.obj-act.lock.locked {
  opacity: 1;
  color: var(--warn);
}

.obj-tag {
  flex: none;
  margin-right: 4px;
  font-size: 10.5px;
  padding: 1px 5px;
  border-radius: 5px;
  background: var(--warn-weak);
  color: var(--warn);
}

.obj-row.sub {
  width: calc(100% - 22px);
  margin-left: 22px;
  padding: 5px 8px;
  gap: 7px;
  cursor: pointer;
}

.obj-row.sub.on {
  border-color: var(--accent);
  background: var(--accent-weak);
  color: var(--text);
}

.obj-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.obj-hint {
  padding: 2px 10px;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--text-3);
}

@media (max-width: 1080px) {
  .s3d-objects {
    flex: none;
    /* 堆叠档里整列按内容取高，百分比那一项无从解析，保底只按下限本身 */
    min-height: var(--s3d-objects-min);
  }

  .obj-tree {
    overflow-y: visible;
  }
}
</style>
