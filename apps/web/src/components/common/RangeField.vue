<script setup lang="ts">
/**
 * 站内滑杆：把 <input type="range"> 的系统皮肤换成令牌重绘的轨道（强调色填充 + 同色系圆点），
 * 形状与试听条那条进度轨同源——同一套色、同一枚圆点，只有可点高度放宽到 14px（表单里是要
 * 反复调值的控件，4px 的线让人瞄不准）。
 * 本体仍是原生 range，不自己画一套：方向键 / Home / End / PageUp、拖拽、读屏播报这些原生契约
 * 全白拿，自绘一套就得自己补键盘与 ARIA，还容易补漏。
 * 宽度交给宿主——子件根元素带得上宿主的作用域标记，宿主沿用既有的 `input[type='range']`
 * 规则即可命中，不必为它开一条 `:deep()` 的跨文件名字契约。
 */
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    modelValue: number
    min?: number
    max?: number
    step?: number
    disabled?: boolean
  }>(),
  { min: 0, max: 100, step: 1, disabled: false },
)

const emit = defineEmits<{ 'update:modelValue': [v: number] }>()

/** 填充比例由在册区间自己算，不让宿主再传一遍（传漏一次就是一条没有进度的轨道） */
const pct = computed(() => {
  const span = props.max - props.min
  if (!Number.isFinite(span) || span <= 0) return 0
  const v = Number(props.modelValue)
  if (!Number.isFinite(v)) return 0
  return Math.min(100, Math.max(0, ((v - props.min) / span) * 100))
})

/** 空值写进元素会被浏览器自己退回 min，这里先按 min 摊平，键上读数与轨道填充同口径 */
const shown = computed(() => {
  const v = Number(props.modelValue)
  return Number.isFinite(v) ? v : props.min
})

function onInput(e: Event) {
  const raw = (e.target as HTMLInputElement).value
  // 清空态（极端情况下元素给空串）按 min 上抛，不把 NaN 塞回宿主的状态
  emit('update:modelValue', raw === '' ? props.min : Number(raw))
}
</script>

<template>
  <input
    class="rng"
    type="range"
    :min="min"
    :max="max"
    :step="step"
    :value="shown"
    :disabled="disabled"
    :style="{ '--rng-p': pct + '%' }"
    @input="onInput"
  />
</template>

<style scoped>
.rng {
  --rng-p: 0%;
  -webkit-appearance: none;
  appearance: none;
  box-sizing: border-box;
  min-width: 40px;
  height: 14px;
  margin: 0;
  background: transparent;
  cursor: pointer;
}

.rng:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* 轨道：已过的部分给强调色，未过的部分用槽面色，一条声明画完两段（与试听条同一写法） */
.rng::-webkit-slider-runnable-track {
  height: 4px;
  border-radius: 999px;
  background: linear-gradient(
    90deg,
    var(--accent) var(--rng-p),
    var(--chip-bg) var(--rng-p)
  );
}

.rng::-moz-range-track {
  height: 4px;
  border-radius: 999px;
  background: linear-gradient(
    90deg,
    var(--accent) var(--rng-p),
    var(--chip-bg) var(--rng-p)
  );
}

.rng::-moz-range-progress {
  height: 4px;
  border-radius: 999px;
  background: var(--accent);
}

/* 圆点比轨道高，webkit 按轨道盒顶部对齐，负 margin 把它压回轨道中心 */
.rng::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 10px;
  height: 10px;
  margin-top: -3px;
  border: none;
  border-radius: 50%;
  background: var(--text);
  box-shadow: 0 0 0 3px var(--accent-weak);
}

.rng::-moz-range-thumb {
  width: 10px;
  height: 10px;
  border: none;
  border-radius: 50%;
  background: var(--text);
  box-shadow: 0 0 0 3px var(--accent-weak);
}

.rng:hover:not(:disabled)::-webkit-slider-thumb {
  box-shadow: 0 0 0 4px var(--accent-weak);
}

.rng:hover:not(:disabled)::-moz-range-thumb {
  box-shadow: 0 0 0 4px var(--accent-weak);
}
</style>
