<script setup lang="ts">
/** 步骤行（Inspector 步骤 Tab）：状态点 + 标题 + actionKey + 耗时，点击在左栏展开该步工作台。 */
import { computed } from 'vue'
import Icon from '../../components/common/Icon.vue'
import { stepStatus } from '../../lib/format'
import { fmtSpan, nodeClass, skipInfo, stepDurationMs } from './internals'
import type { RunStep } from '../../lib/types'

const props = defineProps<{
  s: RunStep
  selected: boolean
  now: number
  /** 上一步状态：决定上半段连线是否已「走过」（首步传 null） */
  prev?: RunStep['status'] | null
}>()
defineEmits<{ select: [] }>()

/**
 * 顺序连线的段色语义（上段看上游、下段看本步）：
 * 已走过（绿）/ 正在推进（靛）/ 卡在人工审阅（黄）/ 断点（红）/ 未开始（灰）。
 */
function segClass(st: RunStep['status'] | null | undefined): string {
  if (st === 'succeeded' || st === 'skipped') return 'ok'
  if (st === 'running') return 'run'
  if (st === 'waiting_input') return 'gate'
  if (st === 'failed') return 'bad'
  return ''
}

const dur = computed(() => fmtSpan(stepDurationMs(props.s, props.now)))
const skip = computed(() => skipInfo(props.s))
/**
 * 等人动作的行（待审阅）：整行淡底拉出，不必在 13 行里逐行扫颜色点。
 * 失败行不铺底：失败常是成片全丢，整屏高亮反而失去区分度，红点 + 红字已够。
 */
const attn = computed(() => props.s.status === 'waiting_input')
/** 行内后缀：跳过原因 / 失败 / 待审阅 / 执行中（不靠颜色猜状态） */
const tail = computed(() => {
  if (skip.value) return `· ${skip.value.text}`
  if (props.s.status === 'failed') return `· ${stepStatus(props.s.status).text}`
  if (props.s.status === 'waiting_input') return '· 待审阅'
  if (props.s.status === 'running') return '· 执行中'
  return ''
})
/** 行内被省略的中文标题 + 后缀，悬停可看全（不靠猜） */
const full = computed(() =>
  [props.s.title, props.s.actionKey, tail.value].filter(Boolean).join(' '),
)
</script>

<template>
  <button
    type="button"
    class="srow"
    :class="{
      on: selected,
      dim: s.status === 'pending',
      attn: attn,
    }"
    :title="full"
    :aria-current="selected ? 'true' : undefined"
    @click="$emit('select')"
  >
    <!-- 顺序连线：上段接上一节点、下段接下一节点，点是中间节点（点两侧留空隙不被线穿过） -->
    <span class="seg up" :class="segClass(prev)" aria-hidden="true" />
    <span class="seg dn" :class="segClass(s.status)" aria-hidden="true" />
    <span class="d" :class="nodeClass(s)" />
    <span class="tt">
      <span class="ttx">{{ s.title }}</span>
      <span class="k">{{ s.actionKey }}</span>
    </span>
    <span
      v-if="tail"
      class="tail"
      :class="{
        badk: s.status === 'failed',
        gatek: s.status === 'waiting_input' || s.status === 'running',
      }"
      >{{ tail }}</span
    >
    <span class="du mono">{{ dur }}</span>
    <span v-if="s.status === 'waiting_input'" class="cta">审阅</span>
    <Icon v-else name="chevron-right" :size="11" class="op" />
  </button>
</template>

<style scoped>
.srow {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 10px 8px 10px 2px;
  font-size: 13px;
  font-family: inherit;
  color: var(--text);
  text-align: left;
  background: transparent;
  border: none;
  border-bottom: 1px solid rgb(148 163 184 / 7%);
  cursor: pointer;
}

.srow:hover {
  background: rgb(255 255 255 / 3%);
}

/* 待审阅：整行淡底，让要处理的行从一长串里跳出来 */
.srow.attn {
  background: rgb(245 158 11 / 9%);
}

.srow.on {
  background: var(--accent-weak);
  box-shadow: inset 2px 0 0 var(--accent);
}

.srow.dim {
  opacity: 0.6;
}

/* 顺序连线：一条贯穿步骤清单的竖线（x 对齐状态点中心），首步无上段、末步无下段 */
.seg {
  position: absolute;
  left: 6px;
  width: 2px;
  border-radius: 1px;
  transform: translateX(-50%);
  pointer-events: none;
  background: var(--seg-line, rgb(148 163 184 / 26%));
}

.seg.up {
  top: 0;
  bottom: calc(50% + 5px);
}

.seg.dn {
  top: calc(50% + 5px);
  bottom: 0;
}

.srow:first-child .seg.up,
.srow:last-child .seg.dn {
  display: none;
}

.seg.ok {
  --seg-line: rgb(34 197 94 / 45%);
}

.seg.run {
  --seg-line: rgb(129 140 248 / 75%);
}

.seg.gate {
  --seg-line: rgb(251 191 36 / 62%);
}

.seg.bad {
  --seg-line: rgb(248 113 113 / 62%);
}

/* 状态点：与时间线节点同源语义色（nodeClass 返回值） */
.d {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
  background: var(--text-3);
}

.d.ok {
  background: var(--ok);
}

.d.running {
  background: var(--run);
  animation: rowpulse 1.2s infinite;
}

.d.gate {
  background: var(--warn);
}

.d.failed {
  background: var(--bad);
}

.d.skip {
  background: #3d4a66;
}

.d.cancel {
  background: var(--text-3);
}

.tt {
  display: flex;
  /* 标题先让步：长标题截断，actionKey 保留（整串一起省略会把 key 切掉） */
  align-items: baseline;
  gap: 7px;
  flex: 1 1 auto;
  min-width: 0;
}

.ttx {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.k {
  flex: none;
  font-size: 10px;
  font-family: var(--mono);
  color: var(--text-3);
}

/* 状态说明独立成列：标题让位、状态不被省略号吃掉 */
.tail {
  flex: none;
  font-size: 11px;
  color: var(--text-3);
  white-space: nowrap;
}

.gatek {
  color: var(--warn);
}

.badk {
  color: var(--bad);
}

/* 待审阅行的显式入口：不再靠一个默认隐藏的 chevron 暗示可点 */
.cta {
  flex: none;
  font-size: 11px;
  color: var(--warn);
  white-space: nowrap;
}

.du {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--text-3);
  flex: none;
}

.op {
  color: var(--text-3);
  opacity: 0;
  transition: opacity 0.12s;
  flex: none;
}

.srow:hover .op,
.srow.on .op {
  opacity: 1;
}

@keyframes rowpulse {
  50% {
    opacity: 0.45;
  }
}
</style>
