<script setup lang="ts">
/**
 * 3D 导演台左侧素材面板：顶部五页签（角色 / 动作 / 物体 / 图片 / 机位）+ 搜索框 + 分类筛选 + 双列素材卡。
 * 角色页 = 我的角色 + 预设素材库角色；动作页 = 素材库动作与播放头控制条（见 Stage3dMotionsTab）；
 * 物体页 = 我的 GLB 模型 + 素材库几何体 / 简模 + 内置人台；
 * 图片页 = 拍照登记的渲染图（点击进站内统一预览器）；机位页 = 当前视角新建与机位卡。
 * 素材库清单在本组件开页时拉一次：角色 / 几何体 / 简模体量小直接全量，动作分页交给子组件。
 */
import { computed, onMounted, ref, watch } from 'vue'
import Icon from '../../components/common/Icon.vue'
import { stage3dLibraryApi, stage3dLibraryAssetUrl } from '../../lib/api'
import type {
  Asset,
  Stage3dActor,
  Stage3dCamera,
  Stage3dLibraryItem,
  Stage3dLibraryStatus,
  Stage3dModelAsset,
} from '../../lib/types'
import type { Stage3dMotionInfo, Stage3dSelection } from './use-stage3d-engine'
import Stage3dMotionsTab from './Stage3dMotionsTab.vue'

const props = defineProps<{
  actors: Stage3dActor[]
  cameras: Stage3dCamera[]
  activeCameraId: string | null
  selection: Stage3dSelection
  models: Stage3dModelAsset[]
  renders: Asset[]
  uploading: boolean
  loadingRenders: boolean
  /** 当前选中的预设角色（动作只吃这一类实例） */
  motionActor: Stage3dActor | null
  motionInfo: Stage3dMotionInfo | null
  motionName: string | null
}>()

const emit = defineEmits<{
  'add-actor': []
  'add-model': [model: Stage3dModelAsset]
  'add-library': [item: Stage3dLibraryItem]
  'apply-motion': [item: Stage3dLibraryItem]
  'play-motion': [playing: boolean]
  'seek-motion': [t: number]
  'clear-motion': []
  upload: [files: File[]]
  'select-actor': [id: string]
  'remove-actor': [id: string]
  'add-camera': []
  'select-camera': [id: string]
  'set-active-camera': [id: string]
  'remove-camera': [id: string]
  'preview-render': [asset: Asset]
  'reload-renders': []
}>()

type TabKey = 'actors' | 'motions' | 'models' | 'images' | 'cameras'
type ActorFilter = 'all' | 'mine'
type ModelFilter = 'all' | 'primitive' | 'prop' | 'mine'

const TABS: Array<{ key: TabKey; icon: string; label: string }> = [
  { key: 'actors', icon: 'user', label: '角色' },
  { key: 'motions', icon: 'film', label: '动作' },
  { key: 'models', icon: 'cube', label: '物体' },
  { key: 'images', icon: 'photo', label: '图片' },
  { key: 'cameras', icon: 'camera', label: '机位' },
]

const ACTOR_FILTERS: Array<{ value: ActorFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'mine', label: '我的' },
]

const MODEL_FILTERS: Array<{ value: ModelFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'primitive', label: '几何体' },
  { value: 'prop', label: '简模' },
  { value: 'mine', label: '我的' },
]

const tab = ref<TabKey>('actors')
const actorFilter = ref<ActorFilter>('all')
const modelFilter = ref<ModelFilter>('all')
const keyword = ref('')
const brokenRender = ref<Record<number, boolean>>({})
const brokenCover = ref<Record<string, boolean>>({})
const fileInput = ref<HTMLInputElement | null>(null)

const libStatus = ref<Stage3dLibraryStatus | null>(null)
const libErr = ref('')
const characters = ref<Stage3dLibraryItem[]>([])
const primitives = ref<Stage3dLibraryItem[]>([])
const propItems = ref<Stage3dLibraryItem[]>([])

// 搜索框是跨页签共用的，切页签后旧关键字会把新页签筛空
watch(tab, () => {
  keyword.value = ''
})

const kw = computed(() => keyword.value.trim().toLowerCase())

function matchKw(...texts: Array<string | null | undefined>): boolean {
  const q = kw.value
  if (!q) return true
  return texts.some((t) => (t ?? '').toLowerCase().includes(q))
}

const filteredActors = computed(() =>
  props.actors.filter((a) => matchKw(a.name)),
)
const filteredModels = computed(() =>
  props.models.filter((m) => matchKw(m.name, m.name.replace(/\.glb$/i, ''))),
)
const filteredRenders = computed(() =>
  props.renders.filter((r) => matchKw(r.name)),
)
const filteredCameras = computed(() =>
  props.cameras.filter((c) => matchKw(c.name)),
)
const filteredCharacters = computed(() =>
  characters.value.filter((i) => matchKw(i.name, i.nameEn)),
)
const filteredPrimitives = computed(() =>
  primitives.value.filter((i) => matchKw(i.name, i.nameEn)),
)
const filteredProps = computed(() =>
  propItems.value.filter((i) => matchKw(i.name, i.nameEn)),
)

const libReady = computed(() => !!libStatus.value?.ready)
/** 未就绪时的说明文案（含获取失败兜底）；就绪则为空串 */
const libHint = computed(() => {
  if (libErr.value) return `素材库状态获取失败：${libErr.value}`
  if (!libStatus.value) return '正在读取预设素材库…'
  return libStatus.value.reason ?? ''
})

const actorLibraryVisible = computed(() => actorFilter.value === 'all')
const modelMineVisible = computed(
  () => modelFilter.value === 'all' || modelFilter.value === 'mine',
)
const modelPrimitiveVisible = computed(
  () => modelFilter.value === 'all' || modelFilter.value === 'primitive',
)
const modelPropVisible = computed(
  () => modelFilter.value === 'all' || modelFilter.value === 'prop',
)

function renderThumb(asset: Asset): string | null {
  if (brokenRender.value[asset.id]) return null
  return asset.urls.thumb ?? asset.urls.file
}

function libCover(item: Stage3dLibraryItem): string | null {
  if (!item.cover || brokenCover.value[item.id]) return null
  return stage3dLibraryAssetUrl(item.id, 'cover')
}

function actorSub(actor: Stage3dActor): string {
  if (actor.modelAssetId != null) return '模型'
  if (actor.presetKind === 'character') return '预设角色'
  if (actor.presetKind === 'primitive') return '几何体'
  if (actor.presetKind === 'prop') return '简模'
  if (actor.entityId != null) return '预设'
  return '角色'
}

function heightSub(item: Stage3dLibraryItem): string {
  return item.heightM ? `${item.heightM.toFixed(2)} m` : '角色'
}

function modelLabel(model: Stage3dModelAsset): string {
  return model.name.replace(/\.glb$/i, '') || model.name
}

function markRenderBroken(id: number): void {
  brokenRender.value = { ...brokenRender.value, [id]: true }
}

function markCoverBroken(id: string): void {
  brokenCover.value = { ...brokenCover.value, [id]: true }
}

function onPickFiles(ev: Event): void {
  const input = ev.target as HTMLInputElement
  const files = [...(input.files ?? [])]
  input.value = ''
  if (files.length > 0) emit('upload', files)
}

async function bootLibrary(): Promise<void> {
  try {
    const [st, ch, pr, pp] = await Promise.all([
      stage3dLibraryApi.status(),
      stage3dLibraryApi.items({ kind: 'character', limit: 100 }),
      stage3dLibraryApi.items({ kind: 'primitive', limit: 100 }),
      stage3dLibraryApi.items({ kind: 'prop', limit: 100 }),
    ])
    libStatus.value = st
    characters.value = ch.items
    primitives.value = pr.items
    propItems.value = pp.items
  } catch (e) {
    libErr.value = e instanceof Error ? e.message : String(e)
  }
}

onMounted(() => void bootLibrary())
</script>

<template>
  <aside class="s3d-left panel" aria-label="场景与素材">
    <nav class="s3d-tabs" aria-label="素材页签">
      <button
        v-for="t in TABS"
        :key="t.key"
        type="button"
        class="s3d-tab"
        :class="{ on: tab === t.key }"
        :title="t.label"
        :aria-label="t.label"
        :aria-current="tab === t.key ? 'true' : undefined"
        @click="tab = t.key"
      >
        <Icon :name="t.icon" :size="20" />
      </button>
    </nav>

    <div class="s3d-search">
      <Icon name="search" :size="14" />
      <input
        v-model="keyword"
        type="search"
        aria-label="搜索素材"
        placeholder="搜索素材"
      />
    </div>

    <div class="s3d-scroll">
      <!-- 角色：我的角色 + 素材库角色 -->
      <template v-if="tab === 'actors'">
        <div class="s3d-chips flow" role="group" aria-label="角色筛选">
          <button
            v-for="f in ACTOR_FILTERS"
            :key="f.value"
            type="button"
            class="s3d-chip"
            :class="{ on: actorFilter === f.value }"
            :aria-pressed="actorFilter === f.value"
            @click="actorFilter = f.value"
          >
            <span class="s3d-chip-label">{{ f.label }}</span>
          </button>
        </div>

        <section class="s3d-group">
          <div class="group-head"><span>我的</span></div>
          <button type="button" class="add-btn" @click="emit('add-actor')">
            <Icon name="plus" :size="15" /> 添加角色
          </button>
          <div v-if="filteredActors.length > 0" class="card-grid">
            <div
              v-for="a in filteredActors"
              :key="a.id"
              class="asset-card"
              :class="{
                on: selection?.kind === 'actor' && selection.id === a.id,
              }"
            >
              <button
                type="button"
                class="card-btn"
                :title="`选中角色「${a.name}」`"
                @click="emit('select-actor', a.id)"
              >
                <span class="card-thumb">
                  <Icon
                    :name="a.modelAssetId != null ? 'cube' : 'user'"
                    :size="26"
                    :style="{ color: a.color }"
                  />
                </span>
                <span class="card-title">{{ a.name }}</span>
                <span class="card-sub">{{ actorSub(a) }}</span>
              </button>
              <div class="card-acts">
                <button
                  type="button"
                  class="card-act danger"
                  title="删除角色"
                  aria-label="删除角色"
                  @click.stop="emit('remove-actor', a.id)"
                >
                  <Icon name="x" :size="12" />
                </button>
              </div>
            </div>
          </div>
          <div v-else-if="actors.length > 0" class="group-hint">
            没有匹配的角色
          </div>
        </section>

        <section v-if="actorLibraryVisible" class="s3d-group">
          <div class="group-head"><span>角色库</span></div>
          <div v-if="!libReady" class="group-hint">{{ libHint }}</div>
          <div v-else-if="filteredCharacters.length === 0" class="group-hint">
            {{
              characters.length === 0
                ? '素材库里没有角色条目'
                : '没有匹配的角色'
            }}
          </div>
          <div v-else class="card-grid">
            <div v-for="c in filteredCharacters" :key="c.id" class="asset-card">
              <button
                type="button"
                class="card-btn"
                :title="`放置预设角色「${c.name}」`"
                @click="emit('add-library', c)"
              >
                <span class="card-thumb">
                  <img
                    v-if="libCover(c)"
                    :src="libCover(c)!"
                    alt=""
                    loading="lazy"
                    @error="markCoverBroken(c.id)"
                  />
                  <Icon v-else name="user" :size="24" />
                </span>
                <span class="card-title">{{ c.name }}</span>
                <span class="card-sub">{{ heightSub(c) }}</span>
              </button>
            </div>
          </div>
        </section>
      </template>

      <!-- 动作：素材库动作清单 + 选中角色的播放头控制条 -->
      <Stage3dMotionsTab
        v-else-if="tab === 'motions'"
        :status="libStatus"
        :load-error="libErr"
        :query="kw"
        :actor="motionActor"
        :motion-name="motionName"
        :info="motionInfo"
        @apply="(it: Stage3dLibraryItem) => emit('apply-motion', it)"
        @play="(p: boolean) => emit('play-motion', p)"
        @seek="(t: number) => emit('seek-motion', t)"
        @clear="emit('clear-motion')"
      />

      <!-- 物体：我的 GLB 模型 + 素材库几何体 / 简模 -->
      <template v-else-if="tab === 'models'">
        <div class="s3d-chips flow" role="group" aria-label="物体筛选">
          <button
            v-for="f in MODEL_FILTERS"
            :key="f.value"
            type="button"
            class="s3d-chip"
            :class="{ on: modelFilter === f.value }"
            :aria-pressed="modelFilter === f.value"
            @click="modelFilter = f.value"
          >
            <span class="s3d-chip-label">{{ f.label }}</span>
          </button>
        </div>

        <section v-if="modelMineVisible" class="s3d-group">
          <div class="group-head"><span>我的</span></div>
          <button
            type="button"
            class="add-btn"
            :disabled="uploading"
            title="上传 GLB 模型"
            @click="fileInput?.click()"
          >
            <Icon name="plus" :size="15" />
            {{ uploading ? '上传中…' : '添加物体' }}
          </button>
          <input
            ref="fileInput"
            type="file"
            accept=".glb"
            multiple
            hidden
            @change="onPickFiles"
          />
          <div v-if="filteredModels.length === 0" class="group-hint">
            {{
              models.length === 0
                ? '尚无模型，上传 GLB 后点击卡片即可放置为角色'
                : '没有匹配的模型'
            }}
          </div>
          <div v-else class="card-grid">
            <div v-for="m in filteredModels" :key="m.id" class="asset-card">
              <button
                type="button"
                class="card-btn"
                :title="`放置模型「${m.name}」`"
                @click="emit('add-model', m)"
              >
                <span class="card-thumb">
                  <Icon name="cube" :size="24" />
                </span>
                <span class="card-title">{{ modelLabel(m) }}</span>
                <span class="card-sub">物体</span>
              </button>
            </div>
          </div>
        </section>

        <section v-if="modelPrimitiveVisible" class="s3d-group">
          <div class="group-head"><span>几何体</span></div>
          <div class="card-grid">
            <div class="asset-card">
              <button
                type="button"
                class="card-btn"
                title="放置内置人台"
                @click="emit('add-actor')"
              >
                <span class="card-thumb">
                  <Icon name="user" :size="24" />
                </span>
                <span class="card-title">内置人台</span>
                <span class="card-sub">几何体</span>
              </button>
            </div>
            <div v-for="p in filteredPrimitives" :key="p.id" class="asset-card">
              <button
                type="button"
                class="card-btn"
                :title="`放置几何体「${p.name}」`"
                @click="emit('add-library', p)"
              >
                <span class="card-thumb">
                  <img
                    v-if="libCover(p)"
                    :src="libCover(p)!"
                    alt=""
                    loading="lazy"
                    @error="markCoverBroken(p.id)"
                  />
                  <Icon v-else name="cube" :size="24" />
                </span>
                <span class="card-title">{{ p.name }}</span>
                <span class="card-sub">几何体</span>
              </button>
            </div>
          </div>
          <div v-if="!libReady && primitives.length === 0" class="group-hint">
            {{ libHint }}
          </div>
        </section>

        <section v-if="modelPropVisible" class="s3d-group">
          <div class="group-head"><span>简模</span></div>
          <div v-if="!libReady" class="group-hint">{{ libHint }}</div>
          <div v-else-if="filteredProps.length === 0" class="group-hint">
            {{
              propItems.length === 0 ? '素材库里没有简模条目' : '没有匹配的简模'
            }}
          </div>
          <div v-else class="card-grid">
            <div v-for="p in filteredProps" :key="p.id" class="asset-card">
              <button
                type="button"
                class="card-btn"
                :title="`放置简模「${p.name}」`"
                @click="emit('add-library', p)"
              >
                <span class="card-thumb">
                  <img
                    v-if="libCover(p)"
                    :src="libCover(p)!"
                    alt=""
                    loading="lazy"
                    @error="markCoverBroken(p.id)"
                  />
                  <Icon v-else name="cube" :size="24" />
                </span>
                <span class="card-title">{{ p.name }}</span>
                <span class="card-sub">简模</span>
              </button>
            </div>
          </div>
        </section>
      </template>

      <!-- 图片：拍照登记的渲染图 -->
      <template v-else-if="tab === 'images'">
        <section class="s3d-group">
          <div class="group-head">
            <span>渲染图</span>
            <button
              type="button"
              class="head-btn"
              :disabled="loadingRenders"
              title="刷新渲染图"
              aria-label="刷新渲染图"
              @click="emit('reload-renders')"
            >
              <Icon name="refresh" :size="13" />
            </button>
          </div>
          <div v-if="renders.length === 0" class="empty-box">
            <span class="empty-ic"><Icon name="photo" :size="24" /></span>
            <p>
              还没有渲染图。在「机位视角」下点顶部「拍照」，出图会登记到这里。
            </p>
          </div>
          <div v-else-if="filteredRenders.length === 0" class="group-hint">
            没有匹配的渲染图
          </div>
          <div v-else class="card-grid">
            <div v-for="r in filteredRenders" :key="r.id" class="asset-card">
              <button
                type="button"
                class="card-btn"
                :title="`放大查看「${r.name}」`"
                @click="emit('preview-render', r)"
              >
                <span class="card-thumb">
                  <img
                    v-if="renderThumb(r)"
                    :src="renderThumb(r)!"
                    :alt="r.name"
                    loading="lazy"
                    @error="markRenderBroken(r.id)"
                  />
                  <Icon v-else name="photo" :size="24" />
                </span>
                <span class="card-title">{{ r.name }}</span>
                <span class="card-sub">渲染图</span>
              </button>
            </div>
          </div>
          <div v-if="renders.length > 0" class="group-hint">
            渲染图可直接作为图片资产用于画布与分镜
          </div>
        </section>
      </template>

      <!-- 机位：当前视角新建 + 机位卡 -->
      <template v-else>
        <section class="s3d-group">
          <div class="group-head"><span>全部</span></div>
          <div class="card-grid">
            <div class="asset-card">
              <button
                type="button"
                class="card-btn"
                title="按当前视角添加机位"
                @click="emit('add-camera')"
              >
                <span class="card-thumb"
                  ><Icon name="camera" :size="26"
                /></span>
                <span class="card-title">当前视角</span>
                <span class="card-sub">机位</span>
              </button>
            </div>
            <div
              v-for="c in filteredCameras"
              :key="c.id"
              class="asset-card"
              :class="{
                on: selection?.kind === 'camera' && selection.id === c.id,
              }"
            >
              <button
                type="button"
                class="card-btn"
                :title="`选中机位「${c.name}」`"
                @click="emit('select-camera', c.id)"
              >
                <span
                  class="card-thumb"
                  :class="{ active: c.id === activeCameraId }"
                >
                  <Icon name="video" :size="24" />
                </span>
                <span class="card-title">{{ c.name }}</span>
                <span
                  class="card-sub"
                  :class="{ current: c.id === activeCameraId }"
                >
                  {{ c.id === activeCameraId ? '当前机位' : '机位' }}
                </span>
              </button>
              <div class="card-acts">
                <button
                  v-if="c.id !== activeCameraId"
                  type="button"
                  class="card-act"
                  title="设为当前机位"
                  aria-label="设为当前机位"
                  @click.stop="emit('set-active-camera', c.id)"
                >
                  <Icon name="flag" :size="12" />
                </button>
                <button
                  type="button"
                  class="card-act danger"
                  title="删除机位"
                  aria-label="删除机位"
                  @click.stop="emit('remove-camera', c.id)"
                >
                  <Icon name="x" :size="12" />
                </button>
              </div>
            </div>
          </div>
          <div v-if="cameras.length === 0" class="group-hint">
            暂无机位，点「当前视角」新建一个
          </div>
          <div
            v-else-if="filteredCameras.length === 0 && kw"
            class="group-hint"
          >
            没有匹配的机位
          </div>
          <div class="group-hint">
            亮点为当前机位，拍照与镜头预览小窗都按它的取景出图
          </div>
        </section>
      </template>

      <div class="s3d-shortcuts">
        快捷键：W 移动 / E 旋转 / R 缩放 · Delete 删除选中 · Ctrl+Z 撤销
      </div>
    </div>
  </aside>
</template>

<style scoped src="./stage3d-left-panel.css" />
<style scoped src="./stage3d-chips.css" />
