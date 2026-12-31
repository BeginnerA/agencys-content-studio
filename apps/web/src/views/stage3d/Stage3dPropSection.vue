<script setup lang="ts">
/** 属性面板的可折叠分组：标题行带展开/收起箭头，右侧可挂操作按钮，正文放表单控件 */
import { ref } from 'vue'
import Icon from '../../components/common/Icon.vue'

const props = withDefaults(
  defineProps<{
    title: string
    defaultOpen?: boolean
  }>(),
  { defaultOpen: true },
)

const open = ref(props.defaultOpen)
</script>

<template>
  <section class="psec">
    <div class="psec-head">
      <button
        type="button"
        class="psec-toggle"
        :aria-expanded="open"
        @click="open = !open"
      >
        <Icon :name="open ? 'chevron-down' : 'chevron-right'" :size="11" />
        <span>{{ title }}</span>
      </button>
      <slot name="extra" />
    </div>
    <div v-if="open" class="psec-body">
      <slot />
    </div>
  </section>
</template>

<style scoped>
.psec {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.psec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.psec-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 0;
  border: 0;
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.psec-toggle:hover {
  color: var(--text);
}

.psec-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
</style>
