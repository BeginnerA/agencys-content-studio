import { createRouter, createWebHistory } from 'vue-router'

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/create',
      name: 'workspace',
      component: () => import('./views/workspace/home.vue'),
    },
    {
      path: '/create/:id(\\d+)',
      name: 'workspace-detail',
      component: () => import('./views/workspace/detail.vue'),
    },
    {
      path: '/',
      name: 'projects',
      component: () => import('./views/projects/index.vue'),
    },
    {
      path: '/projects/:id(\\d+)',
      name: 'project',
      component: () => import('./views/project-detail/index.vue'),
    },
    {
      path: '/projects/:id(\\d+)/library',
      name: 'project-library',
      component: () => import('./views/asset-library/index.vue'),
    },
    {
      // 旧深链兼容：创作画布已收进项目资产库页作为画布视图（?view=canvas）
      path: '/creation',
      redirect: (to) => {
        const raw = to.query['project']
        const pid = typeof raw === 'string' && /^\d+$/.test(raw) ? raw : null
        if (!pid) return { path: '/' }
        const query: Record<string, string> = {}
        for (const [k, v] of Object.entries(to.query)) {
          if (k !== 'project' && typeof v === 'string' && v !== '') query[k] = v
        }
        query['view'] = 'canvas'
        return { path: `/projects/${pid}/library`, query }
      },
    },
    {
      path: '/projects/:id(\\d+)/stage3d',
      name: 'project-stage3d',
      component: () => import('./views/stage3d/index.vue'),
    },
    {
      path: '/projects/:id(\\d+)/stage3d/:sid(\\d+)',
      name: 'project-stage3d-editor',
      component: () => import('./views/stage3d/editor.vue'),
    },
    {
      path: '/projects/:id(\\d+)/timeline',
      name: 'project-timeline',
      component: () => import('./views/timeline/index.vue'),
    },
    {
      path: '/projects/:id(\\d+)/timeline/:docId(\\d+)',
      name: 'project-timeline-editor',
      component: () => import('./views/timeline/editor.vue'),
    },
    {
      path: '/projects/:id(\\d+)/script',
      name: 'project-script',
      component: () => import('./views/project-stages/ScriptStage.vue'),
    },
    {
      path: '/projects/:id(\\d+)/storyboard',
      name: 'project-storyboard',
      component: () => import('./views/project-stages/StoryboardStage.vue'),
    },
    {
      path: '/projects/:id(\\d+)/edit',
      name: 'project-edit',
      component: () => import('./views/project-stages/EditStage.vue'),
    },
    {
      path: '/projects/:id(\\d+)/settings',
      name: 'project-settings',
      component: () => import('./views/project-settings/index.vue'),
    },
    {
      path: '/runs/:id(\\d+)',
      name: 'run',
      component: () => import('./views/run-detail/index.vue'),
    },
    {
      path: '/batches/:id(\\d+)',
      name: 'batch',
      component: () => import('./views/batch-detail/index.vue'),
    },
    {
      path: '/stats',
      name: 'stats',
      component: () => import('./views/stats/index.vue'),
    },
    {
      path: '/templates',
      name: 'templates',
      component: () => import('./views/templates/index.vue'),
    },
    {
      path: '/canvas',
      name: 'canvas',
      component: () => import('./views/canvas/index.vue'),
    },
    {
      path: '/memories',
      name: 'memories',
      component: () => import('./views/memories/index.vue'),
    },
    {
      path: '/entities',
      name: 'entities',
      component: () => import('./views/entities/index.vue'),
    },
    {
      path: '/style-presets',
      name: 'style-presets',
      component: () => import('./views/style-presets/index.vue'),
    },
    {
      path: '/bgm-library',
      name: 'bgm-library',
      component: () => import('./views/bgm-library/index.vue'),
    },
    // [迁移] AI 配置已从独立菜单并入「设置」；/settings 保留为向后兼容深链，重定向到设置页的「AI 配置」Tab
    {
      path: '/settings',
      redirect: (to) => ({
        path: '/system',
        query: { tab: 'ai', ...to.query },
      }),
    },
    {
      path: '/system',
      name: 'system',
      component: () => import('./views/system-settings/index.vue'),
    },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})
