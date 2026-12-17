<script setup lang="ts">
import { onMounted } from 'vue'
import Modal from '../../components/common/Modal.vue'
import { useAgentLoop } from './use-agent-loop'

const props = defineProps<{ projectId: number }>()
const emit = defineEmits<{ done: [runId: number]; close: [] }>()

const {
  goal,
  maxStepsInput,
  err,
  submitting,
  maxStepsError,
  canSubmit,
  budgetText,
  budgetTone,
  loadBudget,
  submit,
} = useAgentLoop({ projectId: props.projectId })

onMounted(() => void loadBudget())

function requestClose(): void {
  if (submitting.value) return
  emit('close')
}

async function onSubmit(): Promise<void> {
  const runId = await submit()
  if (runId !== null) emit('done', runId)
}
</script>

<template>
  <Modal title="自主循环" :width="600" @close="requestClose">
    <p class="desc muted">
      填写一句目标描述，由模型在循环内自行选择工具并观察真实返回，直到交付终态产物或命中步数上限、预算闸；循环可能持续数分钟，并产生模型调用费用。
    </p>

    <label class="fld">
      <span>目标描述 <span class="req">*</span></span>
      <textarea
        v-model="goal"
        rows="4"
        required
        aria-label="目标描述"
        placeholder="例如：为这个项目做一条 30 秒左右的短视频，配好旁白和画面"
      />
    </label>

    <label class="fld">
      <span>最大步数上限（可选）</span>
      <input
        v-model="maxStepsInput"
        type="number"
        min="1"
        max="50"
        step="1"
        inputmode="numeric"
        aria-label="最大步数上限"
        placeholder="留空沿用服务端默认步数上限"
      />
    </label>
    <div v-if="maxStepsError" class="field-err">{{ maxStepsError }}</div>
    <div v-else class="field-hint muted">
      只能填写 1–50 的整数；留空由服务端按默认步数上限执行。
    </div>

    <div class="budget-note" :class="budgetTone" role="status">
      {{ budgetText }}
    </div>

    <div v-if="err" class="err-text" role="alert">{{ err }}</div>

    <template #footer>
      <button class="btn" :disabled="submitting" @click="requestClose">
        取消
      </button>
      <button class="btn primary" :disabled="!canSubmit" @click="onSubmit">
        {{ submitting ? '启动中…' : '启动自主循环' }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.desc {
  margin: 0 0 14px;
  line-height: 1.6;
}

.field-err {
  color: var(--bad);
  font-size: 12px;
  margin: -6px 0 12px;
}

.field-hint {
  margin: -6px 0 12px;
  line-height: 1.5;
}

.budget-note {
  padding: 9px 12px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--panel-2);
  color: var(--text-2);
  font-size: 12px;
  line-height: 1.6;
  margin: 4px 0 10px;
}

.budget-note.warn {
  border-color: rgb(245 158 11 / 45%);
  background: var(--warn-weak);
  color: var(--warn);
}

.budget-note.bad {
  border-color: rgb(248 113 113 / 45%);
  background: var(--bad-weak);
  color: var(--bad);
}
</style>
