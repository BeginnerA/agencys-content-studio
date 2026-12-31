<script setup lang="ts">
/**
 * 3D 导演台左侧素材面板：顶部四页签（角色 / 物体 / 图片 / 机位）+ 搜索框 + 分类筛选 + 双列素材卡。
 * 角色页 = 我的角色（导入的 FBX 角色资源）+ 预设素材库角色（添加角色走「导入角色」弹窗，见 Stage3dImportCharacterModal）；
 * 物体页 = 我的 GLB 模型 + 素材库几何体 / 简模 + 内置人台；
 * 图片页 = 拍照登记的渲染图（点击进站内统一预览器）；机位页（当前视角新建 + 机位预设 + 运镜）见 Stage3dCamerasTab。
 * 已放置在场景里的角色与机位只在右侧「对象」面板显示，这里只列可放置的素材与预设。
 */
import { computed, onMounted, ref, watch } from 'vue'
import Icon from '../../components/common/Icon.vue'
import { stage3dLibraryApi, stage3dLibraryAssetUrl } from '../../lib/api'
import type {
  Asset,
  Stage3dLibraryItem,
  Stage3dLibraryStatus,
  Stage3dModelAsset,
} from '../../lib/types'
import Stage3dCamerasTab from './Stage3dCamerasTab.vue'
import Stage3dImportCharacterModal from './Stage3dImportCharacterModal.vue'
import type { Stage3dCameraPreset } from './stage3d-camera-presets'
import type { Stage3dCameraMovePreset } from './stage3d-camera-moves'

const props = defineProps<{
  models: Stage3dModelAsset[]
  renders: Asset[]
  uploading: boolean
  loadingRenders: boolean
  /** 正在预览的运镜预设 id（null = 未在预览） */
  cameraMoveId: string | null
  /** 导入角色的保存通道（编辑器侧持有，素材列表要在它内部同步） */
  importCharacter: (input: {
    file: File
    name: string
    heightM: number
    detectedM: number | null
    bones: number
  }) => Promise<Stage3dModelAsset>
}>()

const emit = defineEmits<{
  'add-actor': []
  'add-model': [model: Stage3dModelAsset]
  'add-character': [asset: Stage3dModelAsset]
  'add-library': [item: Stage3dLibraryItem]
  upload: [files: File[]]
  'add-camera': []
  'add-camera-preset': [preset: Stage3dCameraPreset]
  'play-camera-move': [preset: Stage3dCameraMovePreset]
  'preview-render': [asset: Asset]
  'reload-renders': []
}>()

type TabKey = 'actors' | 'models' | 'images' | 'cameras'
type ActorFilter = 'all' | 'mine'
type ModelFilter = 'all' | 'primitive' | 'prop' | 'mine'

const TABS: Array<{ key: TabKey; icon: string; label: string }> = [
  { key: 'actors', icon: 'user', label: '角色' },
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
const showImportCharacter = ref(false)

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

/** 导入的 FBX 角色与上传的 GLB 物体同为 kind='model'，按 purpose 分流到角色页与物体页 */
const myCharacters = computed(() =>
  props.models.filter((m) => m.purpose === 'stage3d_character'),
)
const filteredMyCharacters = computed(() =>
  myCharacters.value.filter((m) => matchKw(m.name)),
)
const filteredModels = computed(() =>
  props.models
    .filter((m) => m.purpose !== 'stage3d_character')
    .filter((m) => matchKw(m.name)),
)
const filteredRenders = computed(() =>
  props.renders.filter((r) => matchKw(r.name)),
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

function heightSub(item: Stage3dLibraryItem): string {
  return item.heightM ? `${item.heightM.toFixed(2)} m` : '角色'
}

function modelLabel(model: Stage3dModelAsset): string {
  return model.name.replace(/\.glb$/i, '') || model.name
}

/** 导入角色卡：名称去 .fbx 后缀，副标题回显保存时选定的身高 */
function charLabel(asset: Stage3dModelAsset): string {
  return asset.name.replace(/\.fbx$/i, '') || asset.name
}

function charSub(asset: Stage3dModelAsset): string {
  const h = Number(asset.params?.['heightM'])
  return Number.isFinite(h) && h > 0 ? `${h.toFixed(2)} m` : '角色'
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
          <button
            type="button"
            class="add-btn"
            title="导入一个 Mixamo 骨架的 FBX 角色"
            @click="showImportCharacter = true"
          >
            <Icon name="plus" :size="15" /> 添加角色
          </button>
          <div v-if="filteredMyCharacters.length > 0" class="card-grid">
            <div
              v-for="m in filteredMyCharacters"
              :key="m.id"
              class="asset-card"
            >
              <button
                type="button"
                class="card-btn"
                :title="`放置角色「${m.name}」`"
                @click="emit('add-character', m)"
              >
                <span class="card-thumb"><Icon name="user" :size="24" /></span>
                <span class="card-title">{{ charLabel(m) }}</span>
                <span class="card-sub">{{ charSub(m) }}</span>
              </button>
            </div>
          </div>
          <div v-else class="group-hint">
            {{
              myCharacters.length === 0
                ? '还没有导入的角色，点上方「添加角色」选一个 Mixamo 骨架的 FBX。'
                : '没有匹配的角色素材'
            }}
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

      <!-- 机位：机位卡 / 机位预设 / 运镜，筛词由面板顶部的搜索框共用 -->
      <Stage3dCamerasTab
        v-else
        :camera-move-id="cameraMoveId"
        :query="kw"
        @add-camera="emit('add-camera')"
        @add-camera-preset="
          (p: Stage3dCameraPreset) => emit('add-camera-preset', p)
        "
        @play-camera-move="
          (p: Stage3dCameraMovePreset) => emit('play-camera-move', p)
        "
      />

      <div class="s3d-shortcuts">鼠标与快捷键速查：视口左下角「?」操作指南</div>
    </div>

    <Stage3dImportCharacterModal
      v-if="showImportCharacter"
      :save="importCharacter"
      @close="showImportCharacter = false"
    />
  </aside>
</template>

<style scoped src="./stage3d-cards.css" />
<style scoped src="./stage3d-left-panel.css" />
<style scoped src="./stage3d-chips.css" />
