<script setup lang="ts">
/**
 * 创作画布节点层（由 board/index.vue 装配：节点卡 v-for + 端口 + 状态徽标）
 * —— 指针事件转发父级处理（node-pointerdown / out-pointerdown），保持原交互语义
 */
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import type { CanvasDocNode } from '../../../lib/types'
import { fmtDur, KIND_TEXT, variantCaption } from '../../../lib/format'
import Icon from '../../common/Icon.vue'
import NodeVariants from './NodeVariants.vue'
import NodeStage3dBody from './NodeStage3dBody.vue'
import {
  PORT_TEXT,
  inputPortsOf,
  hasOutPort,
  genIcon,
  isAudio,
  isLlm,
  isTextAsset,
  specLine,
  promptTitle,
  textBody,
  kindText,
  entityThumb,
  assetThumb,
  variantThumb,
  galleryThumbs,
  stage3dEditorLink,
  metaText,
  stText,
  stCls,
  runText,
  runCls,
} from './internals'

const router = useRouter()
const props = defineProps<{
  renderNodes: CanvasDocNode[]
  selectedIds: number[]
  /** 选中联动：out/inn = 选中节点的下游/上游节点集；rel = 选中边的两端节点集 */
  links: { out: Set<number>; inn: Set<number>; rel: Set<number> }
  hotPort: string | null
  nodeStyle: (n: CanvasDocNode) => Record<string, string>
  setNodeEl: (id: number, el: unknown) => void
}>()
const emit = defineEmits<{
  'node-pointerdown': [ev: PointerEvent, n: CanvasDocNode]
  'out-pointerdown': [ev: PointerEvent, n: CanvasDocNode]
  'variant-add': [p: { entityId: number; referenceId: number }]
}>()

// 卡片局部展开态：资产卡详情档、角色卡形象列表（不入文档、不随撤销栈）
const assetDetailIds = ref<number[]>([])
const entityOpenIds = ref<number[]>([])

function toggleIn(list: number[], id: number): number[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id]
}
function toggleAssetDetail(id: number): void {
  assetDetailIds.value = toggleIn(assetDetailIds.value, id)
}
function toggleEntityOpen(id: number): void {
  entityOpenIds.value = toggleIn(entityOpenIds.value, id)
}
function entityCover(n: CanvasDocNode): string | null {
  const head = entityThumb(n)
  if (head) return head
  for (const v of n.entity?.variants ?? []) {
    const u = assetThumb(v.asset)
    if (u) return u
  }
  return null
}
function assetMeta(a: CanvasDocNode['asset']): string {
  if (!a) return '资产缺失'
  const parts: string[] = [KIND_TEXT[a.kind] ?? a.kind]
  if (a.width && a.height) parts.push(`${a.width}×${a.height}`)
  if (a.duration) parts.push(fmtDur(a.duration))
  return parts.join(' · ')
}
function genTaskText(n: CanvasDocNode): string {
  const cnt = n.tasks?.length ?? 0
  return cnt ? `任务 ${cnt}${cnt >= 5 ? '+' : ''}` : ''
}
function variantLine(n: CanvasDocNode): string {
  return n.variant ? variantCaption(n.variant) : '形象缺失'
}
function variantCover(n: CanvasDocNode): string | null {
  return variantThumb(n) ?? assetThumb(n.asset)
}
function addVariantOf(n: CanvasDocNode, referenceId: number): void {
  if (!n.entity) return
  emit('variant-add', { entityId: n.entity.id, referenceId })
}
function onCardDblClick(n: CanvasDocNode): void {
  if (n.kind !== 'stage3d') return
  const link = stage3dEditorLink(n)
  if (link) void router.push(link)
}

// ---- 节点卡类名（选中态按 props.selectedIds 判定，与 board/index.vue 的选择真源同源）----
function cardCls(n: CanvasDocNode): Record<string, boolean> {
  const runSt = n.run?.status
  return {
    asset: n.kind === 'asset',
    'asset-detail': n.kind === 'asset' && assetDetailIds.value.includes(n.id),
    gen: n.kind === 'gen',
    entity: n.kind === 'entity',
    variant: n.kind === 'variant',
    stage3d: n.kind === 'stage3d',
    'entity-open': n.kind === 'entity' && entityOpenIds.value.includes(n.id),
    sel: props.selectedIds.includes(n.id),
    'rel-out': props.links.out.has(n.id),
    'rel-in': props.links.inn.has(n.id),
    rel: props.links.rel.has(n.id),
    busy:
      n.status === 'processing' ||
      n.status === 'pending' ||
      runSt === 'running' ||
      runSt === 'queued' ||
      runSt === 'waiting_input',
    bad: n.status === 'failed' || runSt === 'failed',
    ok: n.status === 'succeeded' || runSt === 'completed',
  }
}
</script>

<template>
  <div
    v-for="n in renderNodes"
    :key="n.id"
    :ref="(el) => setNodeEl(n.id, el)"
    class="cnode"
    :class="cardCls(n)"
    :style="nodeStyle(n)"
    :title="n.title"
    @pointerdown="emit('node-pointerdown', $event, n)"
    @dblclick.stop="onCardDblClick(n)"
  >
    <span
      v-for="(p, i) in inputPortsOf(n)"
      :key="p"
      class="port in"
      :class="{ hot: hotPort === `${n.id}:${p}` }"
      :data-in-port="p"
      :data-node-id="n.id"
      :data-port="p"
      :style="{ top: `${46 + i * 22}px` }"
      :title="`输入：${PORT_TEXT[p] ?? p}`"
      @pointerdown.stop
      @dblclick.stop
    />
    <span
      v-if="hasOutPort(n)"
      class="port out"
      :title="'拖拽到目标节点的输入端口以连线'"
      @pointerdown="emit('out-pointerdown', $event, n)"
      @dblclick.stop
    />

    <template v-if="n.kind === 'asset'">
      <div v-if="assetDetailIds.includes(n.id)" class="cn-head">
        <span v-if="n.seq != null" class="cn-seq">#{{ n.seq }}</span>
        <Icon
          :name="n.asset?.kind === 'video' ? 'video' : 'photo'"
          :size="13"
        />
        <span class="cn-title">{{ n.title }}</span>
        <button
          type="button"
          class="cn-toggle"
          title="收起详情"
          aria-label="收起资产详情"
          @pointerdown.stop
          @dblclick.stop
          @click.stop="toggleAssetDetail(n.id)"
        >
          <Icon name="chevron-down" :size="13" class="flip" />
        </button>
      </div>
      <div class="cn-media" :class="{ detail: assetDetailIds.includes(n.id) }">
        <img
          v-if="assetThumb(n.asset)"
          :src="assetThumb(n.asset)!"
          draggable="false"
          alt=""
          loading="lazy"
        />
        <span v-else class="cn-ph">
          <Icon
            :name="
              n.asset?.kind === 'video'
                ? 'video'
                : n.asset?.kind === 'audio'
                  ? 'speaker-wave'
                  : 'photo'
            "
            :size="20"
          />
          <em>{{ n.asset ? n.asset.name : '资产缺失' }}</em>
        </span>
      </div>
      <template v-if="assetDetailIds.includes(n.id)">
        <div class="cn-meta">{{ assetMeta(n.asset) }}</div>
        <div v-if="n.asset && n.asset.name !== n.title" class="cn-meta">
          {{ n.asset.name }}
        </div>
        <div v-if="n.asset?.prompt" class="cn-prompt" :title="n.asset.prompt">
          {{ n.asset.prompt }}
        </div>
      </template>
      <div v-else class="cn-foot">
        <span v-if="n.seq != null" class="cn-seq">#{{ n.seq }}</span>
        <Icon name="photo" :size="11" />
        <span class="cn-title">{{ n.title }}</span>
        <button
          type="button"
          class="cn-toggle"
          title="展开详情"
          aria-label="展开资产详情"
          @pointerdown.stop
          @dblclick.stop
          @click.stop="toggleAssetDetail(n.id)"
        >
          <Icon name="chevron-down" :size="13" />
        </button>
      </div>
      <div
        v-if="n.readiness && !n.readiness.ready"
        class="cn-warn"
        :title="n.readiness.problems.join('；')"
      >
        <Icon name="alert" :size="11" />
        {{ n.readiness.problems.length }} 项未就绪
      </div>
    </template>

    <template v-else-if="n.kind === 'text'">
      <div class="cn-head">
        <span v-if="n.seq != null" class="cn-seq">#{{ n.seq }}</span>
        <Icon name="doc" :size="13" />
        <span class="cn-title">{{ n.title }}</span>
      </div>
      <div class="cn-prompt">{{ textBody(n) }}</div>
      <div
        v-if="n.readiness && !n.readiness.ready"
        class="cn-warn"
        :title="n.readiness.problems.join('；')"
      >
        <Icon name="alert" :size="11" />
        {{ n.readiness.problems.length }} 项未就绪
      </div>
    </template>

    <template v-else-if="n.kind === 'entity'">
      <div class="cn-head">
        <span v-if="n.seq != null" class="cn-seq">#{{ n.seq }}</span>
        <Icon name="users" :size="13" />
        <span class="cn-title">{{ n.title }}</span>
        <span v-if="n.entity" class="cn-kind">{{
          kindText(n.entity.kind)
        }}</span>
        <button
          v-if="n.entity && n.entity.variants.length"
          type="button"
          class="cn-toggle"
          :title="
            entityOpenIds.includes(n.id)
              ? '收起形象列表'
              : `展开形象列表（${n.entity.variants.length}）`
          "
          :aria-label="
            entityOpenIds.includes(n.id) ? '收起形象列表' : '展开形象列表'
          "
          :aria-expanded="entityOpenIds.includes(n.id)"
          @pointerdown.stop
          @dblclick.stop
          @click.stop="toggleEntityOpen(n.id)"
        >
          <Icon
            name="chevron-down"
            :size="13"
            :class="{ flip: entityOpenIds.includes(n.id) }"
          />
        </button>
      </div>
      <div v-if="entityCover(n)" class="cn-media">
        <img :src="entityCover(n)!" draggable="false" alt="" loading="lazy" />
      </div>
      <div class="cn-meta">形象 {{ n.entity?.variants.length ?? 0 }} 个</div>
      <NodeVariants
        v-if="entityOpenIds.includes(n.id) && n.entity"
        :variants="n.entity.variants"
        @add="(rid) => addVariantOf(n, rid)"
      />
      <div
        v-if="n.readiness && !n.readiness.ready"
        class="cn-warn"
        :title="n.readiness.problems.join('；')"
      >
        <Icon name="alert" :size="11" />
        {{ n.readiness.problems.length }} 项未就绪
      </div>
    </template>

    <template v-else-if="n.kind === 'variant'">
      <div class="cn-head">
        <span v-if="n.seq != null" class="cn-seq">#{{ n.seq }}</span>
        <Icon name="users" :size="13" />
        <span class="cn-title">{{ n.title }}</span>
        <span v-if="n.variant && !n.variant.enabled" class="cn-kind off"
          >已停用</span
        >
      </div>
      <div
        class="cn-media"
        :class="{ 'variant-off': n.variant && !n.variant.enabled }"
      >
        <img
          v-if="variantCover(n)"
          :src="variantCover(n)!"
          draggable="false"
          alt=""
          loading="lazy"
        />
        <span v-else class="cn-ph">
          <Icon name="users" :size="20" />
          <em>{{ n.variant ? '形象图缺失' : '形象缺失' }}</em>
        </span>
      </div>
      <div class="cn-meta" :title="variantLine(n)">{{ variantLine(n) }}</div>
      <div
        v-if="n.readiness && !n.readiness.ready"
        class="cn-warn"
        :title="n.readiness.problems.join('；')"
      >
        <Icon name="alert" :size="11" />
        {{ n.readiness.problems.length }} 项未就绪
      </div>
    </template>

    <NodeStage3dBody v-else-if="n.kind === 'stage3d'" :node="n" />

    <template v-else-if="n.kind === 'run'">
      <div class="cn-head">
        <span v-if="n.seq != null" class="cn-seq">#{{ n.seq }}</span>
        <Icon name="play_circle" :size="13" />
        <span class="cn-title">{{ n.title }}</span>
        <span v-if="runText(n)" class="badge" :class="runCls(n)">{{
          runText(n)
        }}</span>
      </div>
      <div class="cn-meta mono">{{ n.run?.templateKey ?? '运行缺失' }}</div>
      <div v-if="n.run" class="cn-meta mono">
        步骤 {{ n.run.steps.succeeded }}/{{ n.run.steps.total }}
      </div>
    </template>

    <template v-else>
      <div class="cn-head">
        <span v-if="n.seq != null" class="cn-seq">#{{ n.seq }}</span>
        <Icon :name="genIcon(n)" :size="13" />
        <span class="cn-title">{{ n.title }}</span>
        <span v-if="n.adoptedTaskId != null" class="cn-adopted">已采纳</span>
        <span v-if="stText(n)" class="badge" :class="stCls(n)">{{
          stText(n)
        }}</span>
      </div>
      <div class="cn-prompt" :title="promptTitle(n)">{{ specLine(n) }}</div>
      <div v-if="assetThumb(n.asset)" class="cn-media">
        <img
          :src="assetThumb(n.asset)!"
          draggable="false"
          alt=""
          loading="lazy"
        />
      </div>
      <div v-else-if="isAudio(n)" class="cn-media cn-audio">
        <Icon name="speaker-wave" :size="18" />
        <em>音频</em>
      </div>
      <div
        v-else-if="isTextAsset(n) || (isLlm(n) && n.status === 'succeeded')"
        class="cn-media cn-audio"
      >
        <Icon name="doc" :size="18" />
        <em>文本产物</em>
      </div>
      <div v-if="galleryThumbs(n).length" class="cn-gallery" title="其他结果">
        <img
          v-for="(u, i) in galleryThumbs(n)"
          :key="i"
          :src="u"
          draggable="false"
          alt=""
          loading="lazy"
        />
      </div>
      <div
        v-if="n.readiness && !n.readiness.ready"
        class="cn-warn"
        :title="n.readiness.problems.join('；')"
      >
        <Icon name="alert" :size="11" />
        {{ n.readiness.problems.length }} 项未就绪
      </div>
      <div v-else-if="metaText(n) || genTaskText(n)" class="cn-meta mono">
        {{ [metaText(n), genTaskText(n)].filter(Boolean).join(' · ') }}
      </div>
      <div
        v-if="n.latestTask?.errorMsg"
        class="cn-err"
        :title="n.latestTask.errorMsg"
      >
        {{ n.latestTask.errorMsg }}
      </div>
    </template>
  </div>
</template>

<style scoped>
/* ---- 节点卡 ---- */
.cnode {
  position: absolute;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 9px 11px;
  border: 1px solid var(--border);
  border-left: 3px solid var(--border-strong);
  border-radius: 10px;
  background: var(--panel);
  color: var(--text);
  cursor: grab;
  transition:
    border-color 0.15s,
    box-shadow 0.15s;
  touch-action: none;
}

/* gen 节点输入端口固定排在 top:46+i*22（最多 4 个 → 底部 ~123px）；
   待生成/失败态无缩略图时卡片会塌到内容高度导致端口溢出卡外，
   故常备与 DEFAULT_H 同值的预留高度，保证端口始终落在卡内（边锚点取卡垂直中心，不受此影响） */
.cnode.gen {
  min-height: 140px;
}

.cnode:hover {
  border-color: rgb(148 163 184 / 55%);
  box-shadow: 0 6px 16px rgb(0 0 0 / 22%);
}

/* 选中联动（层级：sel > rel-out > rel > rel-in > hover；hover 不覆盖关联环） */
.cnode.rel-in {
  border-color: rgb(139 92 246 / 60%);
  box-shadow: 0 0 0 2px rgb(139 92 246 / 15%);
}

.cnode.rel {
  border-color: var(--accent-h);
  box-shadow: 0 0 0 2px rgb(139 92 246 / 28%);
}

.cnode.rel-out {
  border-color: var(--accent-h);
  box-shadow: 0 0 0 2px rgb(139 92 246 / 38%);
}

.cnode.sel {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent);
}

.cnode.stage3d {
  border-left-color: var(--accent-h);
}

.cnode.busy {
  border-left-color: var(--run);
  animation: cb-pulse 1.6s ease-in-out infinite;
}

.cnode.ok {
  border-left-color: var(--ok);
}

.cnode.bad {
  border-left-color: var(--bad);
}

@keyframes cb-pulse {
  50% {
    box-shadow: 0 0 0 3px rgb(129 140 248 / 16%);
  }
}

.cn-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--text-2);
}

.cn-title {
  flex: 1;
  min-width: 0;
  font-weight: 600;
  font-size: 12.5px;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cn-head .badge {
  flex: none;
}

/* 故事板序号徽标（ seq） */
.cn-seq {
  flex: none;
  font-size: 10.5px;
  font-weight: 700;
  color: var(--accent-h);
  background: rgb(99 102 241 / 14%);
  border-radius: 5px;
  padding: 1px 5px;
  font-variant-numeric: tabular-nums;
}

/* 实体类型徽标 */
.cn-kind {
  flex: none;
  font-size: 10px;
  color: var(--text-3);
  border: 1px solid var(--border);
  border-radius: 5px;
  padding: 0 5px;
}

.cn-kind.off {
  color: var(--warn);
  border-color: var(--warn);
}

/* 采纳徽标（与任务状态徽标区分：仅标记采纳选片） */
.cn-adopted {
  flex: none;
  font-size: 10px;
  font-weight: 600;
  color: var(--ok);
  border: 1px solid var(--ok);
  border-radius: 5px;
  padding: 0 5px;
}

/* 卡片内展开/收起按钮（命中须阻断拖拽与双击新建） */
.cn-toggle {
  flex: none;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
}

.cn-toggle:hover {
  background: var(--hover);
  color: var(--text);
}

.flip {
  transform: rotate(180deg);
}

.cn-prompt {
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--text-3);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-all;
}

.cn-media {
  height: 88px;
  border-radius: 7px;
  overflow: hidden;
  background: var(--bg);
  border: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: center;
}

.cn-media img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

/* 资产卡详情档：大图预览保留完整比例 */
.cn-media.detail {
  height: 168px;
}

.cn-media.detail img {
  object-fit: contain;
}

.cn-media.variant-off {
  opacity: 0.5;
}

/* 生成卡结果画廊缩略 */
.cn-gallery {
  display: flex;
  gap: 4px;
}

.cn-gallery img {
  width: 42px;
  height: 32px;
  object-fit: cover;
  display: block;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: var(--bg);
}

/* 音频占位（无缩略图） */
.cn-audio {
  flex-direction: column;
  gap: 5px;
  color: var(--text-3);
}

.cn-audio em {
  font-size: 10.5px;
  font-style: normal;
}

.cn-ph {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  color: var(--text-3);
}

.cn-ph em {
  font-size: 10.5px;
  font-style: normal;
  max-width: 180px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cn-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text-3);
  min-width: 0;
}

.cn-warn {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--warn);
}

.cn-meta {
  font-size: 10.5px;
  color: var(--text-3);
}

.cn-err {
  font-size: 10.5px;
  color: var(--bad);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ---- 端口 ---- */
.port {
  position: absolute;
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: var(--panel-2);
  border: 2px solid rgb(148 163 184 / 70%);
  z-index: 2;
}

.port.in {
  left: -7px;
  cursor: crosshair;
}

.port.in:hover,
.port.in.hot {
  border-color: var(--accent-h);
  background: var(--accent-h);
  transform: scale(1.25);
}

.port.out {
  right: -7px;
  top: 50%;
  margin-top: -5px;
  cursor: crosshair;
}

.port.out:hover {
  border-color: var(--ok);
  background: var(--ok);
  transform: scale(1.25);
}
</style>
