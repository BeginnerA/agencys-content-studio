<script setup lang="ts">
import { computed } from 'vue'
import Icon from '../../components/common/Icon.vue'
import type { CreationMusic, CreationPreflight } from '../../lib/types'

/**
 * 确认卡「背景音乐」三档单选：库内自动选曲（免费）/ AI 生成配乐（供应商计费）/ 不配乐。
 * 判据全部来自服务端 musicPreview，前端不另算可用性；改档立即写服务端并重算 planHash。
 * 仅 musicPreview 非 null 时由父组件渲染，存量方案不受打扰。
 */
const props = defineProps<{
  preview: NonNullable<CreationPreflight['musicPreview']>
  mode: CreationMusic | undefined
  busy: boolean
}>()
const emit = defineEmits<{ (e: 'pick', mode: CreationMusic): void }>()

// 服务端透出的生乐实例摘要；null（无实例）与 available=false 都按不可选处理
const gen = computed(() => props.preview.generated)

// 当前档：方案已写的档优先，缺省回落服务端预检给出的档（两者都来自服务端，前端不猜）
const current = (): CreationMusic => props.mode ?? props.preview.mode
const libraryBlocked = (): boolean => props.preview.library.count === 0
const generatedBlocked = (): boolean => gen.value?.available !== true
// 未计价 = 实例可用但服务端确实没给单价；无实例不等于「未计价」，不显示徽标
const unpriced = (): boolean =>
  !!gen.value && gen.value.available && gen.value.unitPrice === null
const genLine = computed(
  () =>
    `${gen.value?.provider ?? '未注明供应商'} / ${gen.value?.model ?? '未注明模型'}`,
)

function pick(mode: CreationMusic): void {
  if (!props.busy && mode !== current()) emit('pick', mode)
}

// 原生 radio 点击即改 DOM checked，而 vnode 上的 checked 由已持久化的档推导；服务端拒绝时方案不变，
// Vue 对比属性无变化不会回写，勾选会停在未生效的档上。故点击后先把勾选还原到已持久化的档，
// 成功路径由 mode 变更引起的重渲染落到新档；失败路径保持原档（错误提示由父组件展示）。
function revertChecked(el: HTMLInputElement): void {
  el.checked = false
  const scope = el.closest('[role="radiogroup"]')
  const persisted = scope?.querySelector<HTMLInputElement>(
    `input[name="${el.name}"][value="${current()}"]`,
  )
  if (persisted) persisted.checked = true
}

// 三档共用同一组原生 radio 属性；禁用态在此统一派生，模板只负责展示。
// aria-label 只放档名：说明与拒绝文案随 label 可见即可，避免读屏把整段说明当控件名播报。
function radio(mode: CreationMusic, blocked: boolean, label: string) {
  return {
    type: 'radio',
    name: 'ec-music',
    value: mode,
    checked: current() === mode,
    disabled: blocked || props.busy,
    'aria-label': label,
    onChange: (ev: Event) => {
      revertChecked(ev.target as HTMLInputElement)
      pick(mode)
    },
  }
}
</script>

<template>
  <section class="ec-music">
    <h3 class="ec-music-title"><Icon name="music" :size="13" /> 背景音乐</h3>
    <p class="ec-music-hint">
      改档会立即写入方案并重跑预检，需重新确认后才会开始制作。
    </p>
    <div role="radiogroup" aria-label="背景音乐">
      <label class="ec-music-opt">
        <input v-bind="radio('library', libraryBlocked(), '库内自动选曲')" />
        <span class="ec-music-body">
          <span class="ec-music-name">库内自动选曲</span>
          <span class="ec-music-sub">
            免费 · 候选 {{ preview.library.count }} 段<template
              v-if="preview.library.unlicensed > 0"
              >（其中 {{ preview.library.unlicensed }} 段无授权标注）</template
            >
          </span>
          <span v-if="libraryBlocked()" class="ec-music-blocked">
            曲库为空——可在对话里挂一段音频作参考（需重新规划才进方案）、改用 AI
            生成配乐，或选择不配乐。
          </span>
        </span>
      </label>

      <label class="ec-music-opt">
        <input v-bind="radio('generated', generatedBlocked(), 'AI 生成配乐')" />
        <span class="ec-music-body">
          <span class="ec-music-name">
            AI 生成配乐
            <span v-if="unpriced()" class="ec-music-badge">未计价</span>
          </span>
          <span v-if="gen && gen.available" class="ec-music-sub">
            {{ genLine
            }}<template v-if="gen.unitPrice !== null"
              >（约 ¥{{ gen.unitPrice }}/秒，按成片时长预估）</template
            >
          </span>
          <span v-else class="ec-music-blocked"
            >请在 AI 配置启用音乐实例，或改用库内配乐 / 不配乐</span
          >
          <span v-if="unpriced()" class="ec-music-sub"
            >价格未知：确认方案时需显式接受未计价项。</span
          >
        </span>
      </label>

      <label class="ec-music-opt">
        <input v-bind="radio('off', false, '不配乐')" />
        <span class="ec-music-body">
          <span class="ec-music-name">不配乐</span>
          <span class="ec-music-sub">成片只有旁白与画面音。</span>
        </span>
      </label>
    </div>
  </section>
</template>

<style scoped>
/* 与 .ec-gate / .ec-res / .ec-brand 同族版式：单面板内平铺三档行，触控区 ≥44px，颜色只用系统令牌 */
.ec-music {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 9px 11px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--panel-2);
  font-size: 13px;
  line-height: 1.5;
  color: var(--text);
}

.ec-music-title {
  margin: 0;
  font-weight: 600;
}

.ec-music-title .ic {
  color: var(--accent-h);
  vertical-align: -2px;
}

/* 说明文字统一字号行高，只靠颜色区分语义：常态弱化，拒绝文案用错误色 */
.ec-music-hint,
.ec-music-sub,
.ec-music-blocked {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--text-3);
}

.ec-music-blocked {
  color: var(--bad);
}

.ec-music-opt {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  min-height: 44px;
  padding: 8px 0;
  cursor: pointer;
}

/* 档位之间只用分隔线分隔，不再套第二层带边框的盒子 */
.ec-music-opt + .ec-music-opt {
  border-top: 1px solid var(--border);
}

.ec-music-opt input {
  width: 16px;
  height: 16px;
  flex: none;
  margin: 2px 0 0;
  accent-color: var(--accent);
}

/* 禁用档整行不可点：除原生 radio 置灰外，光标也不给可点击暗示 */
.ec-music-opt:has(input:disabled) {
  cursor: not-allowed;
}

.ec-music-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.ec-music-name {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.ec-music-badge {
  border: 1px solid var(--warn);
  color: var(--warn);
  border-radius: 4px;
  padding: 0 4px;
  font-size: 11px;
  line-height: 1.5;
}
</style>
