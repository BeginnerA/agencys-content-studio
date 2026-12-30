<script setup lang="ts">
/**
 * 3D 导演台编辑器：左侧场景树 / 中部 WebGL 视口 / 右侧属性面板。
 * 舞台文档（doc）是唯一真源：所有属性编辑都改 doc，由引擎增量同步到三维场景。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import ColorField from '../../components/common/ColorField.vue'
import Icon from '../../components/common/Icon.vue'
import Select from '../../components/common/Select.vue'
import type { Stage3dActor, Stage3dLight } from '../../lib/types'
import {
  LIGHT_DEFAULT_INTENSITY,
  useStage3dEditor,
  type Stage3dAspectKey,
} from './use-stage3d-editor'
import {
  createStage3dEngine,
  fitAspectRect,
  type Stage3dEngine,
  type Stage3dTransformMode,
} from './use-stage3d-engine'
import { useStage3dShortcuts } from './use-stage3d-shortcuts'

const ed = useStage3dEditor()
const {
  projectId,
  doc,
  name,
  models,
  loading,
  err,
  notice,
  noticeBad,
  saving,
  rendering,
  uploading,
  selection,
  transformMode,
  cameraView,
  aspect,
  aspectOptions,
  aspectMeta,
  lastRender,
  dirty,
  canUndo,
  canRedo,
  selectedActor,
  selectedCamera,
  activeCamera,
  load,
  save,
  renderPhoto,
  undo,
  redo,
  addActor,
  removeActor,
  duplicateActor,
  removeSelected,
  addCamera,
  removeCamera,
  setActiveCamera,
  usePreviewAsCamera,
  addLight,
  removeLight,
  addActorModel,
  uploadModels,
  vecHelper,
  setNotice,
} = ed

const viewportEl = ref<HTMLDivElement | null>(null)
const canvasEl = ref<HTMLCanvasElement | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)
let engine: Stage3dEngine | null = null
let vpObserver: ResizeObserver | null = null
const vpSize = ref({ w: 0, h: 0 })

// 机位取景框与引擎渲染矩形共用 fitAspectRect，框内即实际出图范围
const frameBoxStyle = computed(() => {
  const r = fitAspectRect(
    vpSize.value.w,
    vpSize.value.h,
    aspectMeta.value.ratio,
  )
  return {
    left: `${r.x}px`,
    top: `${r.y}px`,
    width: `${r.w}px`,
    height: `${r.h}px`,
  }
})

const MODEL_OPTIONS = () => [
  { value: '', label: '内置人台' },
  ...models.value.map((m) => ({ value: String(m.id), label: m.name })),
]
const POSE_OPTIONS: Array<{
  value: Stage3dActor['pose']
  label: string
}> = [
  { value: 'stand', label: '站立' },
  { value: 'custom', label: '展开' },
]
const LIGHT_TYPE_OPTIONS: Array<{
  value: Stage3dLight['type']
  label: string
}> = [
  { value: 'ambient', label: '环境光' },
  { value: 'directional', label: '方向光' },
  { value: 'point', label: '点光' },
]

function initEngine(): void {
  if (engine || !viewportEl.value || !canvasEl.value) return
  engine = createStage3dEngine(viewportEl.value, canvasEl.value, {
    onSelect: (sel) => {
      selection.value = sel
    },
    onActorTransform: (id, transform) => {
      const actor = doc.value?.actors.find((a) => a.id === id)
      if (actor) actor.transform = transform
    },
    onCameraPosition: (id, position) => {
      const cam = doc.value?.cameras.find((c) => c.id === id)
      if (cam) cam.position = position
    },
    onError: (msg) => setNotice(msg, true),
  })
  if (doc.value) engine.setDoc(doc.value)
  engine.setTransformMode(transformMode.value)
  engine.setSelection(selection.value)
  engine.setCameraView(cameraView.value)
  engine.setViewAspect(aspectMeta.value.ratio)
  const vp = viewportEl.value
  if (vp && !vpObserver) {
    vpSize.value = { w: vp.clientWidth, h: vp.clientHeight }
    vpObserver = new ResizeObserver(() => {
      vpSize.value = { w: vp.clientWidth, h: vp.clientHeight }
    })
    vpObserver.observe(vp)
  }
}

async function boot(): Promise<void> {
  await load()
  if (!err.value) initEngine()
}

function setMode(mode: Stage3dTransformMode): void {
  // 机位只有位置参与运动，旋转 / 缩放对机位无意义
  if (selection.value?.kind === 'camera' && mode !== 'translate') return
  transformMode.value = mode
}

useStage3dShortcuts({
  dirty,
  selection,
  undo,
  redo,
  removeSelected,
  setMode,
})

onMounted(() => void boot())
onBeforeUnmount(() => {
  vpObserver?.disconnect()
  vpObserver = null
  engine?.dispose()
  engine = null
})

watch(
  doc,
  (d) => {
    if (engine && d) engine.setDoc(d)
  },
  { deep: true },
)
watch(selection, (sel) => {
  engine?.setSelection(sel)
  // 机位只支持平移（朝向由 lookAt 决定），选中机位时把 gizmo 切回移动
  if (sel?.kind === 'camera' && transformMode.value !== 'translate')
    transformMode.value = 'translate'
})
watch(transformMode, (m) => engine?.setTransformMode(m))
watch(cameraView, (on) => engine?.setCameraView(on))
watch(
  () => aspectMeta.value.ratio,
  (ratio) => engine?.setViewAspect(ratio),
)

function onAspectChange(value: Stage3dAspectKey): void {
  const hit = aspectOptions.find((o) => o.value === value)
  if (hit) aspect.value = value
}

function onSave(): void {
  void save()
}

function onPhoto(): void {
  if (engine) void renderPhoto(engine)
}

function onAddCamera(): void {
  if (engine) addCamera(engine)
}

function onUsePreview(): void {
  const cam = selectedCamera.value
  if (engine && cam) usePreviewAsCamera(cam.id, engine)
}

function onPickFiles(ev: Event): void {
  const input = ev.target as HTMLInputElement
  const files = [...(input.files ?? [])]
  input.value = ''
  void uploadModels(files)
}

function onModelChange(actor: Stage3dActor, value: string): void {
  addActorModel(actor, value)
}

function onLightType(light: Stage3dLight, value: Stage3dLight['type']): void {
  light.type = value
  light.intensity = LIGHT_DEFAULT_INTENSITY[value]
  if (light.type !== 'ambient' && !light.position) light.position = [3, 5, 4]
  if (light.type === 'ambient') delete light.position
}

function onLightPos(light: Stage3dLight, idx: number, ev: Event): void {
  const raw = Number((ev.target as HTMLInputElement).value)
  if (!Number.isFinite(raw)) return
  const pos: [number, number, number] = light.position
    ? [light.position[0], light.position[1], light.position[2]]
    : [3, 5, 4]
  pos[idx] = raw
  light.position = pos
}

function onNum(target: [number, number, number], idx: number, ev: Event): void {
  const raw = Number((ev.target as HTMLInputElement).value)
  if (Number.isFinite(raw)) vecHelper(target, idx, raw)
}
</script>

<template>
  <div class="s3d-editor">
    <header class="s3d-bar panel">
      <RouterLink :to="`/projects/${projectId}/stage3d`" class="btn sm">
        <Icon name="arrow-left" :size="13" /> 舞台列表
      </RouterLink>
      <input
        v-model="name"
        class="name-input"
        type="text"
        maxlength="100"
        aria-label="舞台名称"
        placeholder="舞台名称"
      />
      <span v-if="dirty" class="dirty" title="有未保存的修改">未保存</span>
      <div class="seg" role="group" aria-label="变换模式">
        <button
          type="button"
          :class="{ on: transformMode === 'translate' }"
          title="移动选中对象（W）"
          @click="setMode('translate')"
        >
          移动
        </button>
        <button
          type="button"
          :class="{ on: transformMode === 'rotate' }"
          :disabled="selection?.kind === 'camera'"
          title="旋转选中对象（E）"
          @click="setMode('rotate')"
        >
          旋转
        </button>
        <button
          type="button"
          :class="{ on: transformMode === 'scale' }"
          :disabled="selection?.kind === 'camera'"
          title="缩放选中对象（R）"
          @click="setMode('scale')"
        >
          缩放
        </button>
      </div>
      <div class="seg" role="group" aria-label="撤销重做">
        <button
          type="button"
          :disabled="!canUndo"
          title="撤销（Ctrl+Z）"
          aria-label="撤销"
          @click="undo"
        >
          <Icon name="undo" :size="13" />
        </button>
        <button
          type="button"
          :disabled="!canRedo"
          title="重做（Ctrl+Shift+Z）"
          aria-label="重做"
          @click="redo"
        >
          <Icon name="redo" :size="13" />
        </button>
      </div>
      <button
        type="button"
        class="btn sm"
        :class="{ primary: cameraView }"
        :title="cameraView ? '回到可自由旋转的编辑视角' : '从当前机位观察取景'"
        @click="cameraView = !cameraView"
      >
        <Icon name="eye" :size="13" />
        {{ cameraView ? '回到编辑视角' : '机位视角' }}
      </button>
      <span class="cur-cam muted"
        >当前机位：{{ activeCamera?.name ?? '无' }}</span
      >
      <div class="bar-right">
        <Select
          class="aspect-select"
          :model-value="aspect"
          :options="aspectOptions"
          aria-label="出图画幅"
          @change="onAspectChange"
        />
        <button
          type="button"
          class="btn sm"
          :disabled="saving || !dirty"
          @click="onSave"
        >
          <Icon name="check" :size="13" /> {{ saving ? '保存中…' : '保存' }}
        </button>
        <button
          type="button"
          class="btn sm primary"
          :disabled="rendering"
          :title="`从当前机位按 ${aspectMeta.label} 渲染静帧并登记为图片资产`"
          @click="onPhoto"
        >
          <Icon name="photo" :size="13" /> {{ rendering ? '出图中…' : '拍照' }}
        </button>
      </div>
    </header>

    <div v-if="err" class="err-text s3d-err">
      {{ err }}
      <button type="button" class="btn sm" @click="boot">重试</button>
    </div>

    <div v-else-if="loading && !doc" class="empty">加载中…</div>

    <div v-else-if="doc" class="s3d-main">
      <!-- 左：场景树与模型库 -->
      <aside class="s3d-side left panel" aria-label="场景树">
        <section class="sec">
          <div class="sec-head">
            <span><Icon name="cube" :size="13" /> 角色</span>
            <button type="button" class="btn sm" @click="addActor">
              <Icon name="plus" :size="12" /> 添加角色
            </button>
          </div>
          <div v-if="doc.actors.length === 0" class="muted tip">
            暂无角色，点击「添加角色」放置内置人台
          </div>
          <button
            v-for="a in doc.actors"
            :key="a.id"
            type="button"
            class="row"
            :class="{
              on: selection?.kind === 'actor' && selection.id === a.id,
            }"
            @click="selection = { kind: 'actor', id: a.id }"
          >
            <span class="dot" :style="{ background: a.color }" />
            <span class="row-name">{{ a.name }}</span>
            <span
              class="row-x"
              role="button"
              tabindex="0"
              title="删除角色"
              @click.stop="removeActor(a.id)"
              @keydown.enter.stop="removeActor(a.id)"
            >
              <Icon name="x" :size="12" />
            </span>
          </button>
        </section>

        <section class="sec">
          <div class="sec-head">
            <span><Icon name="video" :size="13" /> 机位</span>
            <button type="button" class="btn sm" @click="onAddCamera">
              <Icon name="plus" :size="12" /> 添加机位
            </button>
          </div>
          <button
            v-for="c in doc.cameras"
            :key="c.id"
            type="button"
            class="row"
            :class="{
              on: selection?.kind === 'camera' && selection.id === c.id,
            }"
            @click="selection = { kind: 'camera', id: c.id }"
          >
            <span
              class="dot cam"
              :class="{ active: c.id === doc.activeCameraId }"
            />
            <span class="row-name">{{ c.name }}</span>
            <span v-if="c.id === doc.activeCameraId" class="row-tag">当前</span>
            <span
              v-else
              class="row-x"
              role="button"
              tabindex="0"
              title="设为当前机位"
              @click.stop="setActiveCamera(c.id)"
              @keydown.enter.stop="setActiveCamera(c.id)"
            >
              <Icon name="flag" :size="12" />
            </span>
            <span
              class="row-x"
              role="button"
              tabindex="0"
              title="删除机位"
              @click.stop="removeCamera(c.id)"
              @keydown.enter.stop="removeCamera(c.id)"
            >
              <Icon name="x" :size="12" />
            </span>
          </button>
        </section>

        <section class="sec">
          <div class="sec-head">
            <span><Icon name="layers" :size="13" /> 模型库（GLB）</span>
            <button
              type="button"
              class="btn sm"
              :disabled="uploading"
              @click="fileInput?.click()"
            >
              {{ uploading ? '上传中…' : '上传 GLB' }}
            </button>
          </div>
          <input
            ref="fileInput"
            type="file"
            accept=".glb"
            multiple
            hidden
            @change="onPickFiles"
          />
          <div v-if="models.length === 0" class="muted tip">
            尚无模型，角色默认使用内置人台
          </div>
          <div v-for="m in models" :key="m.id" class="model-row">
            <Icon name="cube" :size="12" /> {{ m.name }}
          </div>
          <div class="muted tip">
            渲染图在「机位视角」下点顶部「拍照」生成，直接进入资产库「图片」分类，可拖入画布与分镜。快捷键：W
            移动 / E 旋转 / R 缩放 · Delete 删除 · Ctrl+Z 撤销。
          </div>
        </section>
      </aside>

      <!-- 中：WebGL 视口 -->
      <div ref="viewportEl" class="s3d-viewport">
        <canvas ref="canvasEl" class="s3d-canvas" />
        <div v-if="cameraView" class="frame-mask" aria-hidden="true">
          <div class="frame-box" :style="frameBoxStyle" />
        </div>
        <div v-if="cameraView && activeCamera" class="view-badge">
          机位视角 · {{ activeCamera.name }}（fov {{ activeCamera.fov }}° ·
          {{ aspect }}）
        </div>
        <a
          v-if="lastRender"
          class="last-render"
          :href="`/api/v1/assets/${lastRender.id}/file`"
          target="_blank"
          rel="noopener"
          title="打开最近渲染图"
        >
          <img :src="lastRender.url" alt="最近渲染图" />
          <span>最近渲染：{{ lastRender.name }}</span>
        </a>
      </div>

      <!-- 右：属性面板 -->
      <aside class="s3d-side right panel" aria-label="属性">
        <!-- 角色属性 -->
        <section v-if="selectedActor" class="sec props">
          <div class="sec-head">
            <span><Icon name="cube" :size="13" /> 角色属性</span>
          </div>
          <label class="fld">
            <span>名称</span>
            <input v-model="selectedActor.name" type="text" maxlength="80" />
          </label>
          <label class="fld">
            <span>模型</span>
            <Select
              :model-value="
                selectedActor.modelAssetId == null
                  ? ''
                  : String(selectedActor.modelAssetId)
              "
              :options="MODEL_OPTIONS()"
              @change="onModelChange(selectedActor, $event)"
            />
          </label>
          <label class="fld">
            <span>颜色</span>
            <ColorField v-model="selectedActor.color" />
          </label>
          <label class="fld">
            <span>姿态</span>
            <Select v-model="selectedActor.pose" :options="POSE_OPTIONS" />
          </label>
          <div class="fld">
            <span>位置（米）</span>
            <div class="vec">
              <input
                v-for="i in 3"
                :key="`ap${i}`"
                type="number"
                step="0.1"
                :aria-label="`位置 ${['X', 'Y', 'Z'][i - 1]}`"
                :value="selectedActor.transform.position[i - 1]"
                @change="onNum(selectedActor.transform.position, i - 1, $event)"
              />
            </div>
          </div>
          <div class="fld">
            <span>旋转（度）</span>
            <div class="vec">
              <input
                v-for="i in 3"
                :key="`ar${i}`"
                type="number"
                step="5"
                :aria-label="`旋转 ${['X', 'Y', 'Z'][i - 1]}`"
                :value="selectedActor.transform.rotation[i - 1]"
                @change="onNum(selectedActor.transform.rotation, i - 1, $event)"
              />
            </div>
          </div>
          <div class="fld">
            <span>缩放</span>
            <div class="vec">
              <input
                v-for="i in 3"
                :key="`as${i}`"
                type="number"
                step="0.1"
                min="0.05"
                :aria-label="`缩放 ${['X', 'Y', 'Z'][i - 1]}`"
                :value="selectedActor.transform.scale[i - 1]"
                @change="onNum(selectedActor.transform.scale, i - 1, $event)"
              />
            </div>
          </div>
          <div class="btn-row">
            <button
              type="button"
              class="btn sm"
              title="复制一个同款角色并偏移放置"
              @click="duplicateActor(selectedActor.id)"
            >
              <Icon name="copy" :size="13" /> 复制角色
            </button>
            <button
              type="button"
              class="btn sm danger"
              @click="removeActor(selectedActor.id)"
            >
              <Icon name="trash" :size="13" /> 删除角色
            </button>
          </div>
        </section>

        <!-- 机位属性 -->
        <section v-else-if="selectedCamera" class="sec props">
          <div class="sec-head">
            <span><Icon name="video" :size="13" /> 机位属性</span>
          </div>
          <label class="fld">
            <span>名称</span>
            <input v-model="selectedCamera.name" type="text" maxlength="80" />
          </label>
          <div class="fld">
            <span>位置（米）</span>
            <div class="vec">
              <input
                v-for="i in 3"
                :key="`cp${i}`"
                type="number"
                step="0.1"
                :aria-label="`机位位置 ${['X', 'Y', 'Z'][i - 1]}`"
                :value="selectedCamera.position[i - 1]"
                @change="onNum(selectedCamera.position, i - 1, $event)"
              />
            </div>
          </div>
          <div class="fld">
            <span>朝向目标</span>
            <div class="vec">
              <input
                v-for="i in 3"
                :key="`cl${i}`"
                type="number"
                step="0.1"
                :aria-label="`朝向目标 ${['X', 'Y', 'Z'][i - 1]}`"
                :value="selectedCamera.lookAt[i - 1]"
                @change="onNum(selectedCamera.lookAt, i - 1, $event)"
              />
            </div>
          </div>
          <label class="fld">
            <span>视野 fov（10–120°）</span>
            <input
              v-model.number="selectedCamera.fov"
              type="number"
              min="10"
              max="120"
              step="1"
            />
          </label>
          <div class="btn-row">
            <button
              type="button"
              class="btn sm"
              :disabled="selectedCamera.id === doc.activeCameraId"
              @click="setActiveCamera(selectedCamera.id)"
            >
              <Icon name="flag" :size="13" /> 设为当前机位
            </button>
            <button
              type="button"
              class="btn sm"
              title="把当前编辑视角的相机位置与目标写入此机位"
              @click="onUsePreview"
            >
              <Icon name="eye" :size="13" /> 用当前视角更新
            </button>
          </div>
          <button
            type="button"
            class="btn sm danger"
            @click="removeCamera(selectedCamera.id)"
          >
            <Icon name="trash" :size="13" /> 删除机位
          </button>
        </section>

        <!-- 环境属性（未选中对象时） -->
        <section v-else class="sec props">
          <div class="sec-head">
            <span><Icon name="sliders" :size="13" /> 环境</span>
          </div>
          <label class="fld">
            <span>背景色</span>
            <ColorField v-model="doc.environment.background" />
          </label>
          <label class="fld inline">
            <span>显示地面</span>
            <input v-model="doc.environment.ground.visible" type="checkbox" />
          </label>
          <label class="fld">
            <span>地面颜色</span>
            <ColorField v-model="doc.environment.ground.color" />
          </label>
          <label class="fld inline">
            <span>显示网格</span>
            <input v-model="doc.environment.ground.grid" type="checkbox" />
          </label>
          <div class="sec-head lights-head">
            <span><Icon name="sparkles" :size="13" /> 灯光</span>
          </div>
          <div
            v-for="(l, idx) in doc.environment.lighting"
            :key="`l-${idx}`"
            class="light-row"
          >
            <div class="light-top">
              <Select
                :model-value="l.type"
                :options="LIGHT_TYPE_OPTIONS"
                aria-label="灯光类型"
                @change="onLightType(l, $event)"
              />
              <ColorField v-model="l.color" swatch aria-label="灯光颜色" />
              <input
                v-model.number="l.intensity"
                type="number"
                min="0"
                max="20"
                step="0.1"
                aria-label="灯光强度"
                class="intensity"
              />
              <button
                type="button"
                class="btn sm"
                title="删除灯光"
                @click="removeLight(idx)"
              >
                <Icon name="x" :size="12" />
              </button>
            </div>
            <div v-if="l.type !== 'ambient'" class="vec">
              <input
                v-for="i in 3"
                :key="`lp${i}`"
                type="number"
                step="0.5"
                :aria-label="`灯光位置 ${['X', 'Y', 'Z'][i - 1]}`"
                :value="l.position?.[i - 1] ?? 0"
                @change="onLightPos(l, i - 1, $event)"
              />
            </div>
          </div>
          <div class="btn-row">
            <button type="button" class="btn sm" @click="addLight('ambient')">
              + 环境光
            </button>
            <button
              type="button"
              class="btn sm"
              @click="addLight('directional')"
            >
              + 方向光
            </button>
            <button type="button" class="btn sm" @click="addLight('point')">
              + 点光
            </button>
          </div>
          <div class="muted tip">
            选中左侧角色或机位可编辑其属性；未选中时显示环境设置。
          </div>
        </section>
      </aside>
    </div>

    <div
      v-if="notice"
      class="s3d-notice"
      :class="{ bad: noticeBad }"
      role="status"
    >
      <Icon :name="noticeBad ? 'alert' : 'check'" :size="14" />
      <span class="notice-text">{{ notice }}</span>
      <button type="button" class="btn sm" @click="notice = ''">
        <Icon name="x" :size="12" /> 关闭
      </button>
    </div>
  </div>
</template>

<style scoped src="./editor.css" />
