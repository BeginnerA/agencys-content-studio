<script setup lang="ts">
import { computed } from 'vue'
import Icon from '../common/Icon.vue'

export type ProjectStageKey = 'script' | 'library' | 'storyboard' | 'edit'

const props = withDefaults(
  defineProps<{
    projectId: number
    stage: ProjectStageKey | null
    episode?: number | null
    showHome?: boolean
    /** 总览页自身挂轨道时置真：返回入口指回项目列表，否则链接落在本页、点击无效果 */
    homeToList?: boolean
  }>(),
  { episode: null, showHome: true, homeToList: false },
)

const home = computed(() =>
  props.homeToList
    ? { to: '/', label: '项目列表', title: '返回项目列表' }
    : {
        to: `/projects/${props.projectId}`,
        label: '项目',
        title: '返回项目总览',
      },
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

// 不在这条产物链上、但同属本项目的工作台：挂在阶段序列尾部、不编步号，读起来是「同轨的旁路」而非第 5、6 步。
// 配置面不放进来：它只从项目总览的「管理」菜单进，轨道上再挂一枚会让同一页有两个同级入口。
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
    <div class="stage-left">
      <RouterLink
        v-if="showHome"
        class="stage-home"
        :to="home.to"
        :title="home.title"
      >
        <Icon name="arrow-left" :size="14" /> {{ home.label }}
      </RouterLink>
    </div>
    <div class="stage-chain">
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
      <div class="stage-extras" role="group" aria-label="项目工作台">
        <span class="stage-div" aria-hidden="true" />
        <RouterLink
          v-for="t in TOOLS"
          :key="t.key"
          class="stage-tool"
          :to="t.path(projectId)"
          :title="t.title"
        >
          <Icon :name="t.icon" :size="14" />
          {{ t.label }}
        </RouterLink>
      </div>
    </div>
  </nav>
</template>

<style scoped>
.stage-nav {
  /* 第三列留空只为与左列等宽：少了它，胶囊会被左列挤向右侧而不是落在整行正中 */
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
  font-size: 12.5px;
}

.stage-left {
  justify-self: start;
  min-width: 0;
}

.stage-home {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px 4px 4px;
  border-radius: 8px;
  color: var(--text-2);
  font-size: 13px;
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

/* 阶段序列与工作台共用的胶囊外壳：装不下时整枚胶囊自己折行 */
.stage-chain {
  display: flex;
  align-items: center;
  justify-self: center;
  gap: 2px;
  flex-wrap: wrap;
  min-width: 0;
  padding: 4px 6px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 12px;
}

.stage-steps {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-wrap: wrap;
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

.stage-step,
.stage-tool {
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

.stage-step:hover,
.stage-tool:hover {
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

/* 分隔线把「有次序的产物链」和「无次序的工作台」切开，不靠编号也不靠描边。
   它放在工作台组内部：作为胶囊的直接子项时，窄屏折行会把它单独留在上一行末尾。 */
.stage-div {
  flex: none;
  width: 1px;
  height: 16px;
  margin: 0 4px;
  background: var(--border-strong);
}

.stage-extras {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-wrap: wrap;
}

@media (max-width: 1150px) {
  .stage-nav {
    display: flex;
    flex-wrap: wrap;
  }

  /* 窄屏没有三列可居中：胶囊整行铺开，装不下的项在胶囊内部自己折 */
  .stage-chain {
    width: 100%;
    justify-content: flex-start;
  }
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
