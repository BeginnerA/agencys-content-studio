<script setup lang="ts">
/**
 * 项目总控台右栏「下一步建议」卡。
 * - 数据源：GET /projects/:id/next-steps（服务端规则引擎，零 LLM、零计费，≤3 条）
 * - 实时：run.completed / run.failed 触发重拉；不猜测、不自动执行（用户点击才路由）
 * - auto 条目仅作进度提示（虚线底、无按钮）；action 条目 = 文本 + cta 按钮
 * - 空态：不渲染（隐藏容器）
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { projectApi } from '../../lib/api'
import { studioOff, studioOn } from '../../lib/socket'
import type { NextStep } from '../../lib/types'
import ProvenanceBadge from '../common/ProvenanceBadge.vue'

const props = defineProps<{ projectId: number }>()
const router = useRouter()
const steps = ref<NextStep[]>([])

async function reload(): Promise<void> {
  try {
    const { items } = await projectApi.nextSteps(props.projectId)
    steps.value = items
  } catch {
    // 静默：下一步建议为增量能力，失败不影响主流程
    steps.value = []
  }
}

function onSettled(): void {
  void reload()
}

function onClick(s: NextStep): void {
  if (s.route) router.push(s.route)
}

function toneOf(kind: string): string {
  if (kind === 'progress') return 'muted'
  if (kind === 'publish') return 'warn'
  if (kind === 'workbench') return 'ok'
  return 'accent'
}

watch(
  () => props.projectId,
  () => void reload(),
)

onMounted(() => {
  void reload()
  studioOn('run.completed', onSettled)
  studioOn('run.failed', onSettled)
})
onBeforeUnmount(() => {
  studioOff('run.completed', onSettled)
  studioOff('run.failed', onSettled)
})

defineExpose({ reload })
</script>

<template>
  <section
    v-if="steps.length"
    class="panel ns-card"
    role="complementary"
    aria-label="下一步建议"
  >
    <div class="ns-head">
      <span class="ns-title">下一步建议</span>
      <!-- 来源可追溯：规则引擎是本条唯一来源（前端静态标注即事实），强化「仅建议不执行」可见性 -->
      <ProvenanceBadge
        kind="suggest"
        text="规则引擎"
        title="由服务端规则引擎按项目状态推导（零 LLM、零计费）；仅提示不自动执行，点击才会跳转"
      />
    </div>
    <ul class="ns-list">
      <li
        v-for="s in steps"
        :key="s.key"
        class="ns-item"
        :class="{ auto: s.auto }"
      >
        <span class="ns-dot" :class="toneOf(s.kind)" aria-hidden="true" />
        <div class="ns-text">
          <div class="ns-t" :title="s.hint">{{ s.title }}</div>
          <div v-if="s.hint && !s.auto" class="ns-h">{{ s.hint }}</div>
        </div>
        <button
          v-if="!s.auto && s.route"
          type="button"
          class="btn sm ns-btn"
          :title="s.hint"
          @click="onClick(s)"
        >
          {{ s.cta || '查看' }}
        </button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.ns-card {
  margin: 0 0 14px;
  padding: 14px 16px;
}

.ns-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 10px;
}

.ns-title {
  font-size: 15px;
  font-weight: 700;
}

/* 建议条数服务端已收到 3 条，但每条的标题与提示会随栏宽换行，卡高没有上界。
   钳的是列表区而不是整张卡：卡头（含来源标注）常驻，多出来的条目在卡内滚。
   24dvh 让矮屏按比例收，268px 给高屏封顶（约三条常规高度），正常读数下不出现滚动条 */
.ns-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: min(24dvh, 268px);
  overflow-y: auto;
  overscroll-behavior: contain;
}

.ns-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel-2);
}

.ns-item.auto {
  border-style: dashed;
  background: transparent;
}

.ns-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent-h);
}

.ns-dot.warn {
  background: var(--warn);
}

.ns-dot.ok {
  background: var(--ok);
}

.ns-dot.muted {
  background: var(--text-3);
}

.ns-text {
  flex: 1;
  min-width: 0;
}

.ns-t {
  font-size: 13px;
  font-weight: 500;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.ns-h {
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--text-3);
}

.ns-btn {
  flex: none;
  padding: 4px 12px;
  border-radius: 8px;
}
</style>
