<script setup lang="ts">
/**
 * 预算态提示（各付费入口的确认面共用）。
 * - 未配置：与轻松创作决策卡同一句明示，并给出预算设置入口；
 * - 已配置：列出实际生效的上限范围，避免只显示一个「已保护」标记造成误解。
 * 数据只来自服务端只读 budgetGuard，本组件不计算额度或用量。
 */
import Icon from './Icon.vue'
import {
  BUDGET_SETTINGS_LINK_LABEL,
  BUDGET_UNCONFIGURED_HEAD,
  BUDGET_UNCONFIGURED_TAIL,
  budgetScopeText,
} from '../../lib/budget-state'
import type { BudgetGuard } from '../../lib/types'

const props = defineProps<{ guard?: BudgetGuard | null }>()
</script>

<template>
  <div
    v-if="props.guard"
    class="bg-note"
    :class="props.guard.configured ? 'ok' : 'warn'"
    role="status"
  >
    <Icon :name="props.guard.configured ? 'shield' : 'alert'" :size="13" />
    <span v-if="!props.guard.configured">
      {{ BUDGET_UNCONFIGURED_HEAD }}
      <RouterLink to="/stats?tab=budget">{{
        BUDGET_SETTINGS_LINK_LABEL
      }}</RouterLink>
      {{ BUDGET_UNCONFIGURED_TAIL }}
    </span>
    <span v-else>
      已配置预算上限（{{
        budgetScopeText(props.guard)
      }}）：提交或启动前会校验额度，超限将被拦截。
    </span>
  </div>
</template>

<style scoped>
.bg-note {
  display: flex;
  gap: 7px;
  align-items: flex-start;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-2);
  background: var(--panel-2);
  border: 1px solid var(--border);
  border-radius: 9px;
  padding: 8px 11px;
}

.bg-note.warn {
  color: var(--warn);
  border-color: rgb(245 158 11 / 30%);
  background: var(--warn-weak);
}

.bg-note.ok {
  color: var(--ok);
  border-color: rgb(34 197 94 / 30%);
  background: var(--ok-weak);
}

.bg-note a {
  color: var(--accent-h);
}
</style>
