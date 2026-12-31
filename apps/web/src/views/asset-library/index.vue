<script setup lang="ts">
import { computed } from 'vue'
import Icon from '../../components/common/Icon.vue'
import ProjectStageNav from '../../components/project/ProjectStageNav.vue'
import AssetLibraryListView from './AssetLibraryListView.vue'
import CreationCanvasPane from '../creation/CreationCanvasPane.vue'
import { useLibraryShell } from './use-library-shell'

const shell = useLibraryShell()
const { projectId, episode, view, project, projectErr, loadProject, viewLink } =
  shell
const isCanvas = computed(() => view.value === 'canvas')

const sub = computed(() =>
  view.value === 'canvas'
    ? '制作资产库 · 画布视图：排版、连线与就地生成'
    : '制作资产库 · 分类浏览、按集筛选与批量导出',
)
</script>

<template>
  <div class="page lib-page" :class="{ 'is-canvas': isCanvas }">
    <template v-if="isCanvas">
      <div v-if="projectErr" class="lib-banner bad lib-canvas-err" role="alert">
        <Icon name="alert" :size="15" />
        <span class="banner-text">项目信息加载失败：{{ projectErr }}</span>
        <button type="button" class="btn sm" @click="loadProject">重试</button>
      </div>
      <CreationCanvasPane />
    </template>
    <template v-else>
      <ProjectStageNav
        :project-id="projectId"
        stage="library"
        :episode="episode"
      />
      <div class="page-h">
        <h1>{{ project?.name ?? '制作资产库' }}</h1>
        <span class="sub">{{ sub }}</span>
        <div class="view-switch" role="group" aria-label="视图切换">
          <RouterLink
            class="btn sm"
            :class="{ primary: view === 'list' }"
            :to="viewLink('list')"
            :aria-current="view === 'list' ? 'page' : undefined"
            title="列表视图：分类浏览、按集筛选与批量导出"
          >
            <Icon name="doc" :size="14" /> 列表视图
          </RouterLink>
          <RouterLink
            class="btn sm"
            :class="{ primary: view === 'canvas' }"
            :to="viewLink('canvas')"
            :aria-current="view === 'canvas' ? 'page' : undefined"
            title="画布视图：在画布上排版、连线与就地生成"
          >
            <Icon name="flow" :size="14" /> 画布视图
          </RouterLink>
        </div>
      </div>

      <div v-if="projectErr" class="lib-banner bad" role="alert">
        <Icon name="alert" :size="15" />
        <span class="banner-text">项目信息加载失败：{{ projectErr }}</span>
        <button type="button" class="btn sm" @click="loadProject">重试</button>
      </div>

      <AssetLibraryListView :shell="shell" />
    </template>
  </div>
</template>

<style scoped>
.lib-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.lib-page.is-canvas {
  position: relative;
  gap: 0;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}
.lib-page .page-h {
  margin-bottom: 2px;
}
.view-switch {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 6px;
}
.view-switch .btn {
  text-decoration: none;
}
.lib-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 10px;
  border: 1px solid var(--border-strong);
  font-size: 12.5px;
}
.lib-banner.bad {
  border-color: rgb(248 113 113 / 38%);
  background: var(--bad-weak);
  color: var(--bad);
}
.lib-banner .banner-text {
  flex: 1;
  min-width: 0;
  color: var(--text);
  line-height: 1.5;
  word-break: break-word;
}
.lib-canvas-err {
  position: absolute;
  top: 80px;
  left: 50%;
  z-index: 30;
  max-width: min(680px, calc(100% - 32px));
  box-shadow: var(--shadow);
  transform: translateX(-50%);
  backdrop-filter: blur(12px);
}
/* 列表视图照画布视图同一形状收进一屏：定高 + 下限，而不是拿视口高度当开关。
   硬闸门（min-height: N）在笔记本上是断崖——视口差 1px 就从「列表内部滚」整页退回
   「滚动条在全局」，而 1080p 屏 125%～175% 缩放的 CSS 视口高实测落在 520～770px。
   下限之上整页不动；低于下限只溢出这段差值，常驻区块与列表窗仍按定高分配。
   520 = 常驻区块约 340px + 列表窗至少还能放两行；再矮就宁可让页面滚。
   44 = 布局层 .main 的上下内边距，页面滚动真源仍是它 */
.lib-page:not(.is-canvas) {
  height: calc(100dvh - 44px);
  min-height: 520px;
}
/* 矮屏档：页壳间距让给列表。锁定后列表窗 = 视口 - 44 - 常驻区块（阶段导航/页头/
   工具条/搜索行/批量条/分页/剧集栏共约 340px），每省 1px 都落在列表上 */
@media (max-height: 720px) {
  .lib-page {
    gap: 8px;
  }
  .lib-page .page-h {
    margin-bottom: 0;
  }
}
</style>
