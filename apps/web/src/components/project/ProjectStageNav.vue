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

// 不在这条产物链上、但同属本项目的工作台。配置面不放进来：它只从项目总览的「管理」菜单进，
// 轨道上再挂一枚会让同一页有两个同级入口。
const TOOLS: Array<{
  key: string
  label: string
  icon: string
  title: string
  path: (id: number) => string
}> = [
  {
    key: 'stage3d',
    label: '3D 导演台',
    icon: 'cube',
    title: '摆位、布光、定机位，从任意机位渲染预演图',
    path: (id) => `/projects/${id}/stage3d`,
  },
  {
    key: 'timeline',
    label: '多轨时间轴',
    icon: 'layers',
    title: '自由时间轴、多轨渲染与剪辑工程导出',
    path: (id) => `/projects/${id}/timeline`,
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
    <span class="stage-divider" aria-hidden="true" />
    <div class="stage-tools" role="group" aria-label="项目工作台">
      <RouterLink
        v-for="t in TOOLS"
        :key="t.key"
        class="stage-tool"
        :to="t.path(projectId)"
        :title="t.title"
      >
        <Icon :name="t.icon" :size="13" />
        {{ t.label }}
      </RouterLink>
    </div>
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

/* 工作台不是产物链上的一步，弱一档：无编号、无描边、退到轨道尾端 */
.stage-tools {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-wrap: wrap;
}

.stage-tool {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border-radius: 7px;
  color: var(--text-3);
  font-size: 12px;
  white-space: nowrap;
  transition:
    background 0.16s,
    color 0.16s;
}

.stage-tool:hover {
  background: var(--hover);
  color: var(--text);
  text-decoration: none;
}

/* 工作台页自身不带阶段高亮，靠这一档说明「你现在在这个工具面上」 */
.stage-tool.router-link-exact-active {
  background: var(--accent-weak);
  color: var(--text);
}

@media (pointer: coarse), (max-width: 600px) {
  .stage-step,
  .stage-home,
  .stage-tool {
    min-height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .stage-home,
  .stage-step,
  .stage-tool {
    transition: none;
  }
}
</style>
