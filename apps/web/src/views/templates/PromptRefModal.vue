<script setup lang="ts">
/** 模板页弹出的提示词查看器：自定义可编辑保存，内置只读（内置身份取服务端单项读取的真源）。 */
import { computed, ref, watch } from 'vue'
import Modal from '../../components/common/Modal.vue'
import { promptApi } from '../../lib/api'
import { confirmDialog } from '../../lib/confirm'
import { msg } from './internals'
import type { PromptOrigin } from '../../lib/types'

const props = defineProps<{ name: string }>()
const emit = defineEmits<{ close: [] }>()

const loading = ref(true)
const loadErr = ref('')
const content = ref('')
const baseline = ref('')
const builtin = ref(false)
const origin = ref<PromptOrigin>('custom')
const saving = ref(false)
const saveErr = ref('')
const savedFlash = ref(false)

const dirty = computed(() => !loading.value && content.value !== baseline.value)

/** 只读徽章与提示的分类措辞：出厂角色人设走「角色」，其余出厂提示词走「内置」；只读判据仍是 builtin */
const kindWord = computed(() => (origin.value === 'role' ? '角色' : '内置'))

watch(
  () => props.name,
  async (name) => {
    loading.value = true
    loadErr.value = ''
    saveErr.value = ''
    savedFlash.value = false
    builtin.value = false
    origin.value = 'custom'
    content.value = ''
    baseline.value = ''
    try {
      const r = await promptApi.get(name)
      content.value = r.content
      baseline.value = r.content
      builtin.value = r.builtin === true
      origin.value = r.origin
    } catch (e) {
      loadErr.value = msg(e)
    } finally {
      loading.value = false
    }
  },
  { immediate: true },
)

async function save() {
  if (builtin.value || saving.value || !dirty.value) return
  saving.value = true
  saveErr.value = ''
  try {
    await promptApi.put(props.name, content.value)
    baseline.value = content.value
    savedFlash.value = true
  } catch (e) {
    saveErr.value = msg(e)
  } finally {
    saving.value = false
  }
}

async function requestClose() {
  if (dirty.value) {
    const ok = await confirmDialog({
      title: '放弃未保存修改',
      message: `提示词「${props.name}」的修改尚未保存，确定关闭？`,
      confirmText: '放弃并关闭',
    })
    if (!ok) return
  }
  emit('close')
}
</script>

<template>
  <Modal :title="`提示词 · ${name}`" :width="760" @close="requestClose">
    <div class="phead">
      <span class="mono pname">{{ name }}</span>
      <span
        v-if="builtin"
        class="badge"
        :title="
          kindWord === '角色'
            ? '出厂角色人设·只读，改动会影响该角色的产出风格'
            : '系统内置提示词·只读，不可修改/删除'
        "
        >{{ kindWord }}·只读</span
      >
      <span
        v-else-if="!loading && !loadErr"
        class="badge"
        :class="dirty ? 'queued' : 'succeeded'"
        >{{ dirty ? '未保存' : '已同步' }}</span
      >
    </div>
    <div v-if="loadErr" class="err-text">{{ loadErr }}</div>
    <div v-if="loading" class="empty" style="padding: 40px 0">加载中…</div>
    <template v-else-if="!loadErr">
      <textarea
        v-model="content"
        class="ptext"
        spellcheck="false"
        :readonly="builtin"
        :aria-label="`${name} 提示词内容`"
      ></textarea>
      <div class="muted note">
        <template v-if="builtin"
          >{{
            kindWord
          }}提示词只读；如需定制请在提示词页新建自定义文件，并在模板中改引用。</template
        >
        <template v-else-if="savedFlash && !dirty"
          >已保存，下一个新运行立即生效。</template
        >
        <template v-else>保存后下一个新运行立即生效。</template>
      </div>
      <div v-if="saveErr" class="err-text">{{ saveErr }}</div>
    </template>
    <template #footer>
      <button class="btn" @click="requestClose">关闭</button>
      <button
        v-if="!builtin && !loadErr"
        class="btn primary"
        :disabled="saving || !dirty"
        @click="save"
      >
        {{ saving ? '保存中…' : '保存' }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.phead {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}

.pname {
  font-size: 12.5px;
  color: var(--text-2);
}

.ptext {
  width: 100%;
  min-height: 46vh;
  resize: vertical;
  background: var(--code-bg);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 10px 12px;
  font-family: var(--mono);
  font-size: 12.5px;
  line-height: 1.65;
}

.ptext:read-only {
  color: var(--text-2);
}

.note {
  margin-top: 8px;
  font-size: 11.5px;
}
</style>
