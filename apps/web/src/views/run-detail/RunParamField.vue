<script setup lang="ts">
/**
 * 参数热调的单字段渲染器：按 lib/run-params-ui 的控件选型出控件，并把「改了会怎样」写在控件下方。
 * 值一律以字符串承载（清空由父级换算成「清除覆盖」，数字字段由父级提交前转 Number）。
 * 候选与成因由父级算好传入（本组件不取数、不判服务端契约），因此同一套控件可复用于「高级」区。
 */
import { computed, ref, watch } from 'vue'
import FieldHelp from '../../components/common/FieldHelp.vue'
import SearchSelect from '../../components/common/SearchSelect.vue'
import Select from '../../components/common/Select.vue'
import { CUSTOM_CHOICE, renderPlanOf } from '../../lib/run-params-ui'
import type { FieldCtx, ParamFieldUi } from '../../lib/run-params-ui'

const props = defineProps<{
  field: ParamFieldUi
  ctx: FieldCtx
  modelValue: string
}>()
const emit = defineEmits<{ 'update:modelValue': [string] }>()

/** 用户显式选了「其他」但还没填值时，输入框要留在界面上（空值本身无法区分「未选」与「选了其他」） */
const forcedCustom = ref(false)

const trimmed = computed(() => (props.modelValue ?? '').trim())
/** 控件取舍交给 run-params-ui 的纯判据：本组件只渲染，不再各写一份「该出哪些控件」 */
const plan = computed(() =>
  renderPlanOf(props.ctx, props.modelValue, forcedCustom.value),
)
const numericInput = computed(() => props.field.numeric === true)
const selectOptions = computed(() => {
  const out: Array<{ value: string; label: string }> = [
    { value: '', label: props.ctx.blank },
  ]
  if (plan.value.keepValue)
    out.push({
      value: plan.value.keepValue,
      label: `${plan.value.keepValue}（当前值，不在候选）`,
    })
  for (const c of props.ctx.choices)
    out.push({ value: c.value, label: c.label })
  if (props.ctx.allowCustom)
    out.push({ value: CUSTOM_CHOICE, label: '其他（手动填写）' })
  return out
})

watch(trimmed, (v) => {
  if (v && props.ctx.choices.some((c) => c.value === v))
    forcedCustom.value = false
})

function onPick(raw: string): void {
  if (raw === CUSTOM_CHOICE) {
    forcedCustom.value = true
    emit('update:modelValue', '')
    return
  }
  forcedCustom.value = false
  emit('update:modelValue', raw)
}
</script>

<template>
  <div class="pf">
    <span class="pf-l">
      {{ field.label }}
      <FieldHelp :text="field.help" :label="`${field.label}的说明`" />
    </span>

    <!-- 该字段此刻没有可覆盖的对象：只说成因，不给填了也不生效的输入框 -->
    <p v-if="ctx.lock" class="pf-lock">{{ ctx.lock }}</p>

    <template v-else-if="field.control === 'model'">
      <SearchSelect
        :model-value="modelValue"
        :options="ctx.suggest"
        :blank-label="ctx.blank"
        :placeholder="ctx.placeholder || '搜索或手填型号'"
        :aria-label="field.label"
        @update:model-value="emit('update:modelValue', String($event))"
      />
    </template>

    <template v-else-if="field.control === 'voice'">
      <input
        :value="modelValue"
        type="text"
        :list="`pp-voice-${field.key}`"
        :placeholder="ctx.placeholder || '从候选选择或手输声线'"
        @input="
          emit(
            'update:modelValue',
            String(($event.target as HTMLInputElement).value),
          )
        "
      />
      <datalist :id="`pp-voice-${field.key}`">
        <option
          v-for="c in ctx.datalist"
          :key="c.value"
          :value="c.value"
          :label="c.label"
        />
      </datalist>
    </template>

    <template v-else-if="field.control === 'seconds'">
      <input
        :value="modelValue"
        type="number"
        :min="ctx.min"
        :max="ctx.max"
        :step="ctx.step ?? 1"
        :placeholder="ctx.placeholder"
        @input="
          emit(
            'update:modelValue',
            String(($event.target as HTMLInputElement).value),
          )
        "
      />
    </template>

    <template v-else>
      <Select
        v-if="plan.select"
        :model-value="plan.selectValue"
        :options="selectOptions"
        @change="onPick"
      />
      <input
        v-if="plan.input"
        :value="modelValue"
        :type="numericInput ? 'number' : 'text'"
        :min="numericInput ? ctx.min : undefined"
        :max="numericInput ? ctx.max : undefined"
        :step="numericInput ? (ctx.step ?? 0.1) : undefined"
        :placeholder="ctx.placeholder"
        @input="
          emit(
            'update:modelValue',
            String(($event.target as HTMLInputElement).value),
          )
        "
      />
    </template>

    <p v-if="ctx.note" class="pf-n">{{ ctx.note }}</p>
  </div>
</template>

<style scoped>
.pf {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.pf-l {
  font-size: 11.5px;
  color: var(--text-2);
}

.pf .u-select {
  font-size: 12px;
  color: var(--text);
  min-width: 0;
}

.pf :deep(.u-select-trigger) {
  background: var(--panel-2);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 5px 8px;
  font-size: 12px;
  color: var(--text);
}

.pf :deep(.u-select-trigger:hover) {
  border-color: rgb(99 102 241 / 45%);
}

.pf :deep(.u-select-trigger:focus-visible),
.pf .u-select.is-open :deep(.u-select-trigger) {
  border-color: var(--accent);
  box-shadow: none;
}

.pf input {
  background: var(--panel-2);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 5px 8px;
  font-size: 12px;
  color: var(--text);
  font-family: inherit;
  min-width: 0;
  width: 100%;
}

.pf input:focus {
  outline: none;
  border-color: var(--accent);
}

.pf-n {
  margin: 0;
  font-size: 11px;
  line-height: 1.45;
  color: var(--text-3);
}

.pf-lock {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--warn);
  background: var(--warn-weak);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 6px 9px;
}
</style>
