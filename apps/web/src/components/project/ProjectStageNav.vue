<script setup lang="ts">
import Icon from '../common/Icon.vue'

export type ProjectStageKey = 'script' | 'library' | 'storyboard' | 'edit'

const props = withDefaults(
  defineProps<{
    projectId: number
    stage: ProjectStageKey | null
    episode?: number | null
    showHome?: boolean
  }>(),
  { episode: null, showHome: true },
)

const STAGES: Array<{
  key: ProjectStageKey
  label: string
  icon: string
  path: (id: number) => string
}> = [
  {
    key: 'script',
    label: '剧本',
    icon: 'doc',
    path: (id) => `/projects/${id}/script`,
  },
  {
    key: 'library',
    label: '制作资产库',
    icon: 'folder',
    path: (id) => `/projects/${id}/library`,
  },
  {
    key: 'storyboard',
    label: '分镜',
    icon: 'film',
    path: (id) => `/projects/${id}/storyboard`,
  },
  {
    key: 'edit',
    label: '剪辑',
    icon: 'video',
    path: (id) => `/projects/${id}/edit`,
  },
]

function stageLink(stage: (typeof STAGES)[number]) {
  const query: Record<string, string> = {}
  if (props.episode != null) query.episode = String(props.episode)
  return { path: stage.path(props.projectId), query }
}
</script>

<template>
  <nav class="stage-nav" aria-label="项目阶段导航">
    <template v-if="showHome">
      <RouterLink
        class="stage-home"
        :to="`/projects/${projectId}`"
        title="返回项目总览"
      >
        <Icon name="arrow-left" :size="13" /> 项目总览
      </RouterLink>
      <span class="stage-divider" aria-hidden="true" />
    </template>
    <ol class="stage-steps">
      <li v-for="(s, i) in STAGES" :key="s.key" class="stage-step-item">
        <span v-if="i > 0" class="stage-sep" aria-hidden="true">
          <Icon name="chevron-right" :size="12" />
        </span>
        <RouterLink
          class="stage-step"
          :class="{ active: stage === s.key }"
          :to="stageLink(s)"
          :aria-current="stage === s.key ? 'page' : undefined"
        >
          <span class="stage-no">{{ i + 1 }}</span>
          <Icon :name="s.icon" :size="14" />
          {{ s.label }}
        </RouterLink>
      </li>
    </ol>
  </nav>
</template>

<style scoped>
.stage-nav {
  display: flex;
  align-items: center;
  gap: 8px 10px;
  flex-wrap: wrap;
  padding: 7px 10px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 12px;
  font-size: 12.5px;
}

.stage-home {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  padding: 4px 7px;
  border-radius: 7px;
  color: var(--text-2);
  white-space: nowrap;
  transition:
    background 0.15s,
    color 0.15s;
}

.stage-home:hover {
  color: var(--text);
  background: var(--hover);
  text-decoration: none;
}

.stage-divider {
  flex: none;
  width: 1px;
  height: 18px;
  background: var(--border-strong);
}

.stage-steps {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-wrap: wrap;
  flex: 1;
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
}

.stage-step-item {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.stage-step {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border: 1px solid transparent;
  border-radius: 8px;
  color: var(--text-2);
  font-weight: 500;
  white-space: nowrap;
  transition:
    background 0.15s,
    color 0.15s,
    border-color 0.15s;
}

.stage-step:hover {
  background: var(--hover);
  color: var(--text);
  text-decoration: none;
}

.stage-step.active {
  background: var(--accent-weak);
  border-color: rgb(99 102 241 / 45%);
  color: var(--text);
}

.stage-no {
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--chip-bg);
  color: var(--text-2);
  font-size: 10.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.stage-step.active .stage-no {
  background: var(--accent);
  color: #fff;
}

.stage-sep {
  display: grid;
  place-items: center;
  color: var(--text-3);
}

@media (pointer: coarse), (max-width: 600px) {
  .stage-step,
  .stage-home {
    min-height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .stage-home,
  .stage-step {
    transition: none;
  }
}
</style>
