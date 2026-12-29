<script setup lang="ts">
import { ref, watch } from 'vue'
import Icon from '../../components/common/Icon.vue'
import { templateApi } from '../../lib/api'
import { actionText } from '../../lib/template-dict'
import type { Run } from '../../lib/types'

const props = defineProps<{
  runs: Run[]
  tplName: (key: string) => string
}>()

const waitingStepTitles = ref<Record<string, Record<string, string>>>({})

async function loadWaitingStepTitles(
  rows: Array<{ templateKey: string; currentStepKey: string | null }>,
): Promise<void> {
  const missing = [...new Set(rows.map((r) => r.templateKey))].filter(
    (key) => !waitingStepTitles.value[key],
  )
  if (!missing.length) return
  const loaded = await Promise.all(
    missing.map(async (key) => {
      try {
        const { template } = await templateApi.detail(key)
        return [
          key,
          Object.fromEntries(template.steps.map((s) => [s.key, s.title])),
        ] as const
      } catch {
        return null
      }
    }),
  )
  const next = { ...waitingStepTitles.value }
  for (const item of loaded) if (item) next[item[0]] = item[1]
  waitingStepTitles.value = next
}

watch(
  () => props.runs,
  (rows) => {
    void loadWaitingStepTitles(rows)
  },
  { immediate: true },
)

function waitingStepText(r: {
  templateKey: string
  currentStepKey: string | null
}): string {
  if (!r.currentStepKey) return '—'
  const fromTpl = waitingStepTitles.value[r.templateKey]?.[r.currentStepKey]
  if (fromTpl) return fromTpl
  const mapped = actionText(r.currentStepKey)
  return mapped !== r.currentStepKey ? mapped : '当前步骤'
}
</script>

<template>
  <!-- 待审阅置顶：唯一阻塞项，直达 gate 处理 -->
  <div v-if="runs.length" class="gate-banner panel">
    <div class="gb-h">
      <Icon name="clock" :size="14" />
      有 {{ runs.length }} 个运行等待审阅
    </div>
    <div v-for="r in runs" :key="r.id" class="gb-row">
      <span class="mono">Run #{{ r.id }}</span>
      <span class="muted">{{ tplName(r.templateKey) }}</span>
      <span class="muted" :title="r.currentStepKey ?? ''"
        >停在 {{ waitingStepText(r) }}</span
      >
      <RouterLink class="gb-go" :to="`/runs/${r.id}`">去审阅 →</RouterLink>
    </div>
  </div>
</template>

<style scoped>
.gate-banner {
  margin-bottom: 14px;
  padding: 10px 14px 8px;
  border-color: rgb(245 158 11 / 40%);
  background:
    linear-gradient(180deg, var(--warn-weak), transparent 82%), var(--panel);
}

.gb-h {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
  font-weight: 600;
  color: var(--warn);
}

.gb-row {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 12.5px;
  padding: 3px 0 0 21px;
}

.gb-go {
  margin-left: auto;
  font-size: 12.5px;
}
</style>
