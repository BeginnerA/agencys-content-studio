<script setup lang="ts">
/**
 * 反推结果复用操作条：挂在方案卡（视频反推）与图片反推成果卡上。
 * 两个动作都零模型计费：保存归档当前反推结果；「用此反推开新创作」建 deferred 草稿并带入
 * 参考素材 + 反推提示词 + 分镜蓝本，详情页补充要求后再点「生成方案」才真正规划。
 */
import { computed } from 'vue'
import Icon from '../../components/common/Icon.vue'
import { useReverseReuse } from './use-reverse-reuse'
import type { useEasyCreate } from './use-creation-chat'

const props = defineProps<{ s: ReturnType<typeof useEasyCreate> }>()

const { busy, note, error, saveSession, saveAndApply } = useReverseReuse()
const sessionId = computed(() => props.s.state.detail?.session.id ?? 0)

async function onSave(): Promise<void> {
  await saveSession(sessionId.value)
}

async function onReuse(): Promise<void> {
  await saveAndApply(sessionId.value)
}
</script>

<template>
  <div class="rr" aria-label="反推结果复用">
    <div class="rr-actions">
      <button
        class="btn sm"
        type="button"
        :disabled="busy || !sessionId"
        @click="onSave"
      >
        <Icon :name="busy ? 'refresh' : 'layers'" :size="13" />
        保存为参考包
      </button>
      <button
        class="btn sm ok"
        type="button"
        :disabled="busy || !sessionId"
        @click="onReuse"
      >
        <Icon name="sparkles" :size="13" />
        用此反推开新创作
      </button>
    </div>
    <p class="rr-tip muted">
      带入参考素材、反推提示词与分镜蓝本；新会话补充要求后再点「生成方案」。保存与带入均不计费。
    </p>
    <p v-if="note" class="rr-note" role="status">
      <Icon name="check" :size="12" /> {{ note }}
    </p>
    <p v-if="error" class="rr-err" role="alert">
      <Icon name="alert" :size="12" /> {{ error }}
    </p>
  </div>
</template>

<style scoped>
.rr {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 11px 13px;
  border: 1px dashed rgb(99 102 241 / 35%);
  border-radius: 11px;
  background: rgb(99 102 241 / 5%);
}
.rr-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.rr-tip {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.6;
}
.rr-note,
.rr-err {
  margin: 0;
  display: flex;
  gap: 5px;
  align-items: flex-start;
  font-size: 12px;
  line-height: 1.6;
}
.rr-note {
  color: var(--ok, #34d399);
}
.rr-err {
  color: var(--bad);
}
.rr-note .ic,
.rr-err .ic {
  flex: none;
  margin-top: 2px;
}
</style>
