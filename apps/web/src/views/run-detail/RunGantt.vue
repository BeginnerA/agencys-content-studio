<script setup lang="ts">
/**
 * 执行时间轴：按 step.startedAt / completedAt 真实时间落位（不是按步骤序号均分）。
 * 并行步骤（引擎并发上限 2）分两行排布，空档按真实间隔留白；无时间戳的步骤不进图，只在计数里体现。
 */
import { computed } from 'vue'
import { fmtSpan, fmtHm, nodeClass, stepDurationMs } from './internals'
import type { RunStep } from '../../lib/types'

const props = defineProps<{ steps: RunStep[]; now: number }>()

const LANES = 2

interface Bar {
  id: number
  title: string
  cls: string
  lane: number
  left: number
  width: number
  dur: string
  span: string
}

const timed = computed(() => {
  const rows = props.steps
    .filter((s) => s.startedAt)
    .map((s) => {
      const start = s.startedAt as number
      // 执行中 / 等待人工审阅都仍在占用时间，终点推到 now（否则等待步会被画成零宽）
      const live = s.status === 'running' || s.status === 'waiting_input'
      const end = s.completedAt ?? (live ? props.now : start)
      return { s, start, end: Math.max(end, start) }
    })
    .sort((a, b) => a.start - b.start)
  return rows
})

const span = computed(() => {
  const rows = timed.value
  if (!rows.length) return null
  const t0 = rows[0]!.start
  const t1 = Math.max(...rows.map((r) => r.end))
  return { t0, t1, ms: Math.max(1, t1 - t0) }
})

/** 贪心分道：先找已空出的道，全部占用则回落 0 道（真重叠时叠压，不伪造顺序） */
const bars = computed<Bar[]>(() => {
  const sp = span.value
  if (!sp) return []
  const laneEnd = new Array<number>(LANES).fill(0)
  return timed.value.map(({ s, start, end }) => {
    let lane = laneEnd.findIndex((e) => e <= start)
    if (lane < 0) lane = 0
    laneEnd[lane] = end
    const ms = Math.max(0, end - start)
    return {
      id: s.id,
      title: s.title,
      cls: nodeClass(s),
      lane,
      left: ((start - sp.t0) / sp.ms) * 100,
      // 极短步骤给最小可见宽度，避免 0.2s 步骤彻底消失
      width: Math.max(0.55, (ms / sp.ms) * 100),
      dur: fmtSpan(stepDurationMs(s, props.now)),
      span: `${fmtHm(start)} → ${fmtHm(end)}`,
    }
  })
})

const running = computed(() =>
  props.steps.some(
    (s) => s.status === 'running' || s.status === 'waiting_input',
  ),
)
const untimed = computed(() => props.steps.length - timed.value.length)
</script>

<template>
  <div class="gantt">
    <div class="gh">
      <span class="lbl">执行时间轴</span>
      <span v-if="span" class="dim mono hms">
        {{ fmtSpan(span.ms) }}
      </span>
      <div class="sp">
        <i><span class="sq ok" />成功</i>
        <i><span class="sq running" />执行中</i>
        <i><span class="sq gate" />待审阅</i>
        <i><span class="sq failed" />失败</i>
        <i><span class="sq skip" />跳过</i>
      </div>
    </div>

    <div v-if="span" class="gtrack" :style="{ height: `${LANES * 13 - 2}px` }">
      <span
        v-for="b in bars"
        :key="b.id"
        class="seg"
        :class="b.cls"
        :style="{
          left: `${b.left}%`,
          width: `${b.width}%`,
          top: `${b.lane * 13}px`,
        }"
        :title="`${b.title} · ${b.dur} · ${b.span}`"
      />
    </div>
    <div v-else class="gnone">尚无步骤时间戳（排队的步骤还没开始计时）</div>

    <div v-if="span" class="seglab mono">
      <span>{{ fmtHm(span.t0) }} 开始</span>
      <span :class="{ now: running }">
        {{ fmtHm(span.t1) }}{{ running ? ' 现在' : ' 结束' }}
      </span>
    </div>
    <div v-if="untimed > 0" class="gnote">另有 {{ untimed }} 步无计时记录</div>
  </div>
</template>

<style scoped>
.gantt {
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel);
}

.gh {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  font-size: 11.5px;
  color: var(--text-2);
}

.lbl {
  color: var(--text-3);
}

.hms {
  font-size: 10.5px;
}

.sp {
  margin-left: auto;
  display: flex;
  gap: 12px;
  font-size: 10.5px;
  color: var(--text-3);
}

.sp i {
  font-style: normal;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.sq {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  display: inline-block;
  background: var(--text-3);
}

.sq.ok {
  background: var(--ok);
}

.sq.running {
  background: var(--run);
}

.sq.gate {
  background: var(--warn);
}

.sq.failed {
  background: var(--bad);
}

.sq.skip {
  background: #3d4a66;
}

.gtrack {
  position: relative;
  border-radius: 6px;
  /* 末段按百分比定位时有 1~3px 舍入溢出，裁掉以免撑出轨道 */
  overflow: hidden;
  background: rgb(148 163 184 / 7%);
}

.seg {
  position: absolute;
  height: 11px;
  border-radius: 3px;
  min-width: 3px;
  background: var(--text-3);
  cursor: default;
}

.seg:hover {
  outline: 1px solid var(--text);
}

.seg.ok {
  background: var(--ok);
  opacity: 0.85;
}

.seg.running {
  background: var(--run);
  animation: gpulse 1.4s infinite;
}

.seg.gate {
  background: var(--warn);
}

.seg.failed {
  background: var(--bad);
}

.seg.skip {
  background: #3d4a66;
}

.seg.cancel {
  background: #2a3550;
}

.seglab {
  display: flex;
  justify-content: space-between;
  margin-top: 6px;
  font-size: 10px;
  color: var(--text-3);
}

.seglab .now {
  color: var(--run);
}

.gnone {
  padding: 12px 0;
  font-size: 11.5px;
  color: var(--text-3);
}

.gnote {
  margin-top: 5px;
  font-size: 10.5px;
  color: var(--text-3);
}

@keyframes gpulse {
  50% {
    opacity: 0.45;
  }
}
</style>
