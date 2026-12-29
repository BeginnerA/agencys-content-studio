// ===== 主导航定义（App.vue 侧栏与命令面板共享同一数据源） =====

export interface NavItem {
  to: string
  icon: string
  label: string
}

/**
 * 主导航（顺序即展示顺序；「项目」含全局待审阅角标）。
 * 项目内四阶段（剧本 → 制作资产库 → 分镜 → 剪辑）由项目页的 ProjectStageNav 统一进入；
 * 创作画布是制作资产库页（/projects/:id/library）的画布视图（?view=canvas），与列表视图同页切换；
 * 流水线画布（/canvas）是运行/模板上下文视图；两者都不在主导航单列。
 */
export const NAVS: NavItem[] = [
  { to: '/create', icon: 'chat', label: '轻松创作' },
  { to: '/', icon: 'folder', label: '项目' },
  { to: '/style-presets', icon: 'palette', label: '风格' },
  { to: '/bgm-library', icon: 'music', label: '音乐库' },
  { to: '/templates', icon: 'doc', label: '模板' },
  { to: '/memories', icon: 'sparkles', label: '记忆' },
  { to: '/stats', icon: 'chart', label: '统计' },
  { to: '/system', icon: 'cog', label: '设置' },
]
