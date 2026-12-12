<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import Modal from '../common/Modal.vue'
import FieldHelp from '../common/FieldHelp.vue'
import type { ApiProvider, VendorCredential } from '../../lib/types'
import { vendorApi } from '../../lib/api'

// credential=null 为新建模式（填厂商标识）；非空为编辑模式（厂商标识不可改）
const props = defineProps<{
  credential: VendorCredential | null
  /** 供应商目录：按 vendor 取各能力的内置端点，供「自定义端点」覆盖前对照 */
  providers: ApiProvider[]
}>()
const emit = defineEmits<{ saved: []; close: [] }>()

const isCreate = computed(() => props.credential == null)
const vendor = ref('')
const name = ref('')
const apiKey = ref('')
const baseUrl = ref('')
const err = ref('')
const busy = ref(false)

watch(
  () => props.credential,
  (cr) => {
    vendor.value = cr?.vendor ?? ''
    name.value = cr?.name ?? ''
    baseUrl.value = cr?.baseUrl ?? ''
    apiKey.value = ''
    err.value = ''
  },
  { immediate: true },
)

/** 能力顺序与简称：同一厂商按能力内置不同端点，逐条列出便于对照 */
const SVC_ORDER = ['llm', 'image', 'video', 'audio', 'music'] as const
type SvcKey = (typeof SVC_ORDER)[number]
const SVC_LABEL: Record<SvcKey, string> = {
  llm: '文本',
  image: '图像',
  video: '视频',
  audio: '语音',
  music: '音乐',
}

/** 该厂商在目录里已启用的能力，按内置端点归并成「文本 / 图像 → 端点」若干行 */
const endpointRefs = computed(() => {
  const vendorId = (
    isCreate.value ? vendor.value : (props.credential?.vendor ?? '')
  )
    .trim()
    .toLowerCase()
  if (!vendorId) return []
  const grouped = new Map<string, SvcKey[]>()
  for (const p of props.providers) {
    const url = (p.defaultUrl ?? '').trim()
    if (!p.isActive || !url) continue
    if ((p.vendor ?? '').toLowerCase() !== vendorId) continue
    const keys = grouped.get(url) ?? []
    if (!keys.includes(p.serviceType)) keys.push(p.serviceType)
    grouped.set(url, keys)
  }
  const byOrder = (k: SvcKey) => SVC_ORDER.indexOf(k)
  return [...grouped.entries()]
    .sort(
      (a, b) => Math.min(...a[1].map(byOrder)) - Math.min(...b[1].map(byOrder)),
    )
    .map(([url, keys]) => ({
      url,
      caps: [...keys]
        .sort((x, y) => byOrder(x) - byOrder(y))
        .map((k) => SVC_LABEL[k])
        .join(' / '),
    }))
})

async function submit() {
  if (
    isCreate.value &&
    !/^[a-z0-9][a-z0-9_-]{0,31}$/i.test(vendor.value.trim())
  ) {
    err.value =
      '厂商标识必填：字母/数字/下划线/连字符，1–32 位（如 my-gateway）'
    return
  }
  if (!name.value.trim()) {
    err.value = '请填写显示名'
    return
  }
  if (isCreate.value && !apiKey.value.trim()) {
    err.value = '新建条目必须填写 API Key'
    return
  }
  busy.value = true
  err.value = ''
  try {
    const body: Record<string, unknown> = {
      vendor: (props.credential?.vendor ?? vendor.value).trim(),
      name: name.value.trim(),
    }
    if (baseUrl.value.trim()) body.base_url = baseUrl.value.trim()
    else if (!isCreate.value) body.base_url = null
    if (apiKey.value.trim()) body.api_key = apiKey.value.trim()
    if (isCreate.value) await vendorApi.create(body)
    else await vendorApi.update(props.credential!.id, body)
    emit('saved')
    emit('close')
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Modal
    :title="credential ? `密钥保管：${credential.name}` : '添加密钥保管条目'"
    :width="480"
    @close="emit('close')"
  >
    <label v-if="isCreate" class="fld">
      厂商标识（vendor）
      <FieldHelp text="唯一标识，建后不可改；与内置厂商重名会合并为一条" />
      <input v-model="vendor" type="text" placeholder="如：my-gateway" />
    </label>
    <label class="fld">
      显示名
      <input v-model="name" type="text" placeholder="如：阿里百炼" />
    </label>
    <label class="fld">
      API Key
      <input
        v-model="apiKey"
        type="password"
        :placeholder="
          !isCreate && credential?.hasKey
            ? '留空保持不变（已配置 ' + credential.apiKeyMasked + '）'
            : '粘贴明文 key（仅存本地 secrets.json）'
        "
      />
    </label>
    <div v-if="endpointRefs.length" class="url-ref">
      <div class="ur-h">该厂商内置端点</div>
      <div v-for="e in endpointRefs" :key="e.url" class="ur-row">
        <span class="ur-caps">{{ e.caps }}</span>
        <span class="ur-url mono">{{ e.url }}</span>
      </div>
    </div>
    <label class="fld">
      自定义端点（可选）
      <FieldHelp
        text="留空即用各能力内置端点；填写后覆盖该厂商全部能力，只有个别能力走别的网关时应在实例里填"
      />
      <input
        v-model="baseUrl"
        type="text"
        placeholder="留空使用各能力内置端点"
      />
    </label>
    <div v-if="err" class="err-text">{{ err }}</div>
    <template #footer>
      <button class="btn" @click="emit('close')">取消</button>
      <button class="btn primary" :disabled="busy" @click="submit">
        {{ busy ? '保存中…' : '保存' }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.fld {
  display: block;
  margin-bottom: 12px;
  font-size: 12px;
  color: var(--text-2);
}

.url-ref {
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
  padding: 8px 10px;
  margin-bottom: 12px;
}

.ur-h {
  font-size: 11.5px;
  color: var(--text-3);
  margin-bottom: 5px;
}

.ur-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: 11.5px;
}

.ur-row + .ur-row {
  margin-top: 3px;
}

.ur-caps {
  flex: none;
  width: 78px;
  color: var(--text-2);
}

.ur-url {
  color: var(--text-3);
  word-break: break-all;
}
</style>
