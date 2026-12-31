<script setup lang="ts">
/**
 * 悬浮操作指南：工具条里的问号入口 + 展开的键位速查卡（与创作画布 HUD 的指南同一套外观）。
 * 卡里写什么由宿主页面的数据模块决定，组件不含任何页面的键位事实；入口只吃点击与 Esc，
 * 不抢宿主画布的指针手势。
 */
import Icon from './Icon.vue'
import type { GuideGroup } from './shortcut-guide'

withDefaults(
  defineProps<{
    groups: GuideGroup[]
    title: string
    subtitle?: string
    /** 卡片弹出方向：入口在容器下沿用 up（如视口左下工具条），在顶栏用 down */
    drop?: 'up' | 'down'
    /** 卡片对齐边：入口靠左用 left（卡向右展开），靠右用 right（卡向左展开） */
    align?: 'left' | 'right'
    triggerTitle?: string
  }>(),
  {
    subtitle: '',
    drop: 'up',
    align: 'left',
    triggerTitle: '操作指南与快捷键',
  },
)
</script>

<template>
  <details
    class="sg"
    data-guide=""
    :class="[`sg-drop-${drop}`, `sg-align-${align}`]"
    @keydown.esc.prevent.stop="
      ($event.currentTarget as HTMLDetailsElement).open = false
    "
  >
    <summary :title="triggerTitle" :aria-label="triggerTitle">
      <Icon name="help" :size="14" />
    </summary>
    <div class="sg-card">
      <div class="sg-head">
        <strong>{{ title }}</strong>
        <span v-if="subtitle">{{ subtitle }}</span>
      </div>
      <section v-for="g in groups" :key="g.title" class="sg-group">
        <h4>{{ g.title }}</h4>
        <dl>
          <div
            v-for="(r, i) in g.rows"
            :key="`${g.title}-${i}`"
            class="sg-row"
            :class="{ 'sg-row-wide': r.wide }"
          >
            <dt>{{ r.label }}</dt>
            <dd>
              <template v-for="(p, j) in r.parts ?? []" :key="j">
                <kbd v-if="p.kbd">{{ p.kbd }}</kbd>
                <span v-else>{{ p.text }}</span>
              </template>
            </dd>
          </div>
        </dl>
      </section>
    </div>
  </details>
</template>

<style scoped>
.sg {
  position: relative;
  font-size: 12px;
  color: var(--text-2);
}

.sg summary {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 24px;
  list-style: none;
  cursor: pointer;
  color: var(--text-2);
  background: transparent;
  border: 0;
  border-radius: 6px;
}

.sg summary::-webkit-details-marker {
  display: none;
}

.sg summary:hover,
.sg[open] summary {
  color: var(--text);
  background: var(--hover);
}

.sg-card {
  position: absolute;
  z-index: 60;
  width: 340px;
  max-width: calc(100vw - 48px);
  max-height: min(520px, calc(100vh - 230px));
  padding: 0;
  overflow-y: auto;
  color: var(--text);
  text-align: left;
  background: var(--panel);
  border: 1px solid var(--border-strong);
  border-radius: 16px;
  box-shadow: var(--shadow-lg);
}

.sg-drop-up .sg-card {
  bottom: calc(100% + 8px);
}

.sg-drop-down .sg-card {
  top: calc(100% + 8px);
}

.sg-align-left .sg-card {
  left: 0;
}

.sg-align-right .sg-card {
  right: 0;
}

.sg-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 12px 14px;
  background: var(--grad-brand);
}

.sg-head strong {
  font-size: 13px;
  letter-spacing: 0.02em;
  color: var(--text);
}

.sg-head span {
  font-size: 11px;
  color: color-mix(in srgb, var(--text) 78%, transparent);
}

.sg-group {
  padding: 10px 14px;
}

.sg-group + .sg-group {
  border-top: 1px solid var(--border);
}

.sg-group h4 {
  margin: 0 0 8px;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.08em;
  color: var(--text-3);
}

.sg-group dl {
  display: grid;
  gap: 7px;
  margin: 0;
}

.sg-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}

.sg-row dt {
  flex-shrink: 0;
  color: var(--text);
}

.sg-row dd {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
  margin: 0;
  color: var(--text-2);
  text-align: right;
}

.sg-row-wide {
  flex-direction: column;
  gap: 3px;
  align-items: flex-start;
}

.sg-row-wide dd {
  text-align: left;
}

.sg-row kbd {
  padding: 1px 6px;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text);
  background: var(--code-bg);
  border: 1px solid var(--border-strong);
  border-bottom-width: 2px;
  border-radius: 5px;
}

@media (pointer: coarse) {
  .sg summary {
    width: 32px;
    height: 30px;
  }
}
</style>
