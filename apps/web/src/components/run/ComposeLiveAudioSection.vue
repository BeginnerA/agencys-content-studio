<script setup lang="ts">
/**
 * 合成设置 · 镜头原声档位节（自 ComposeSettingsModal.vue 拆出，避免弹窗本体撞行数红线）
 *
 * 使用者在这里显式声明成片音轨是否并入逐镜原声（写 run.input._compose.live_audio）：
 * 默认档与「从未设置」的出货命令逐字节同形，所以关闭既可写成显式声明，也可清除声明回落缺省。
 * 档位枚举、默认档与中文文案只从 lib/types/compose 读取（服务端 compose-config 的镜像），
 * 本组件不持有第二份档位字面量；提交经父级共享 wrap（busy 互斥 / notice / emit changed 同源）。
 */
import { ref, watch } from 'vue'
import { composeApi } from '../../lib/api'
import {
  LIVE_AUDIO_DEFAULT_MODE,
  LIVE_AUDIO_OPTIONS,
  type LiveAudioMode,
} from '../../lib/types/compose'
import {
  echoLiveAudioMode,
  isLiveAudioDeclared,
  liveAudioClearNotice,
  liveAudioClearPatch,
  liveAudioHint,
  liveAudioNotice,
  liveAudioPatch,
} from './compose-live-audio'
import Icon from '../common/Icon.vue'
import Select from '../common/Select.vue'

const props = defineProps<{
  runId: number
  busy: boolean
  wrap: (fn: () => Promise<void>, okMsg: string) => Promise<void>
  /** 父级拉取 config 后下发（undefined = 从未设置或已清除；键名读取只在 compose-live-audio 的单点助手里） */
  liveAudio: LiveAudioMode | undefined
}>()

const mode = ref<LiveAudioMode>(LIVE_AUDIO_DEFAULT_MODE)
/** run 级是否已显式持久化该档位（决定「清除声明」按钮可用态） */
const persisted = ref(false)

watch(
  () => props.liveAudio,
  (v) => {
    mode.value = echoLiveAudioMode(v)
    persisted.value = isLiveAudioDeclared(v)
  },
  { immediate: true },
)

/** 保存当前档位：只写配置，不触发执行（重新合成后进成片） */
function save() {
  void props.wrap(async () => {
    await composeApi.updateConfig(props.runId, liveAudioPatch(mode.value))
    persisted.value = true
  }, liveAudioNotice(mode.value))
}

/** 清除整键声明：回落服务端缺省，与从未设置同效 */
function clear() {
  void props.wrap(async () => {
    await composeApi.updateConfig(props.runId, liveAudioClearPatch())
    persisted.value = false
    mode.value = LIVE_AUDIO_DEFAULT_MODE
  }, liveAudioClearNotice())
}
</script>

<template>
  <div class="bg-sec">
    <div class="bg-row">
      <span class="st-lb"><Icon name="music" :size="12" /> 镜头原声</span>
      <Select
        v-model="mode"
        class="st-sel"
        :options="LIVE_AUDIO_OPTIONS"
        :disabled="busy"
      />
      <button class="btn sm" :disabled="busy || !persisted" @click="clear">
        清除声明
      </button>
    </div>
    <div class="bg-row">
      <span class="muted bg-lb-tip">{{ liveAudioHint(mode) }}</span>
    </div>
    <div class="bg-row">
      <button class="btn sm primary" :disabled="busy" @click="save">
        <Icon name="check" :size="12" /> 保存镜头原声设置
      </button>
      <span class="muted bg-lb-tip">
        {{ persisted ? '已显式声明' : '未声明（按默认档出货）' }}
      </span>
    </div>
  </div>
</template>

<style scoped>
/* 共享布局类自带一份（父级同名规则仅命中子组件根元素，内部元素需子级作用域） */
.bg-sec {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.bg-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.bg-lb-tip {
  margin-left: 8px;
  font-weight: 400;
  font-size: 11.5px;
}

.st-lb {
  min-width: 44px;
  font-size: 12px;
  color: var(--text-2);
}

.st-sel {
  /* 覆盖全局下拉 width:100%：按内容宽收缩 */
  width: auto;
  max-width: 140px;
  font-size: 12.5px;
}

.st-sel :deep(.u-select-trigger) {
  padding: 3px 8px;
}
</style>
