/**
 * 画布工作台顶栏的选项与菜单装配：
 * 项目 / 画布 / 集下拉选项、钉住信息、资产库与设置链接，以及导出与更多菜单。
 * 模板只负责布局与事件绑定；所有动作仍调用既有画布命令与项目阶段路由。
 */
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { ActionMenuItem } from '../../components/common/ActionMenu.vue'
import type { CanvasViewState } from './use-canvas-view'

export type CanvasTopBarDeps = Pick<
  CanvasViewState,
  | 'canvasNameInput'
  | 'projSel'
  | 'projects'
  | 'renamingCanvas'
  | 'canvasNameDraft'
  | 'saveCanvasName'
  | 'canvases'
  | 'canvasSel'
  | 'canvasId'
  | 'episode'
  | 'setEpisode'
  | 'startRenameCanvas'
  | 'projectId'
  | 'createCanvas'
  | 'duplicateCanvas'
  | 'removeCanvas'
  | 'openTrash'
  | 'openSnaps'
  | 'doc'
  | 'listErr'
  | 'canUndo'
  | 'undoTitle'
  | 'onUndo'
  | 'canRedo'
  | 'redoTitle'
  | 'onRedo'
  | 'runAssetIds'
  | 'openSendRun'
  | 'draftBusy'
  | 'openDraft'
  | 'batchBusy'
  | 'failedGenIds'
  | 'rerunFailed'
  | 'nodes'
  | 'arrangeAll'
  | 'exportBusy'
  | 'onExportZip'
  | 'imageBusy'
  | 'onExportSvg'
  | 'onExportPng'
  | 'hasLiveTasks'
  | 'cancelAllBusy'
  | 'onCancelAllTasks'
  | 'showOverview'
  | 'openAdvice'
>

const NODE_KIND_ORDER: Array<[string, string]> = [
  ['asset', '资产'],
  ['gen', '生成'],
  ['text', '文本'],
  ['entity', '实体'],
  ['variant', '形象'],
  ['run', '运行'],
  ['stage3d', '3D 导演台'],
]

export function useCanvasTopbar(cv: CanvasTopBarDeps) {
  const route = useRoute()
  const router = useRouter()

  const pid = computed(() => cv.projectId ?? cv.doc?.canvas.projectId ?? null)

  const episodeOptions = computed(() => {
    const list = cv.doc?.episodes ?? []
    const cur = cv.episode
    if (cur != null && !list.some((e) => e.episodeId === cur)) {
      return [
        ...list,
        {
          episodeId: cur,
          number: null as number | null,
          title: null,
          nodeCount: 0,
        },
      ]
    }
    return list
  })

  function onEpisodeChange(raw: string): void {
    const n = Number(raw)
    cv.setEpisode(raw !== '' && Number.isInteger(n) && n > 0 ? n : null)
  }

  const projectOptions = computed(() =>
    cv.projects.length
      ? cv.projects.map((p) => ({ value: String(p.id), label: p.name }))
      : [],
  )
  const canvasOptions = computed(() =>
    cv.canvases.length
      ? cv.canvases.map((c) => ({ value: String(c.id), label: c.name }))
      : [],
  )
  const episodeSelectOptions = computed(() => [
    { value: '', label: '全集' },
    ...episodeOptions.value.map((ep) => ({
      value: String(ep.episodeId),
      label:
        ep.number != null
          ? `第 ${ep.number} 集（${ep.nodeCount}）`
          : `剧集 #${ep.episodeId}`,
    })),
  ])

  const statsTitle = computed(() => {
    const by = cv.doc?.stats?.byKind ?? {}
    const parts = NODE_KIND_ORDER.filter(([k]) => (by[k] ?? 0) > 0).map(
      ([k, l]) => `${l} ${by[k]}`,
    )
    return parts.length ? `节点分布：${parts.join(' · ')}` : '画布节点数'
  })

  const pinnedAspect = computed(() => cv.doc?.canvas.pinned?.aspectRatio ?? '')
  const pinnedStyleCount = computed(
    () => cv.doc?.canvas.pinned?.stylePresetIds?.length ?? 0,
  )

  function queryWithoutView(): Record<string, string> {
    const query: Record<string, string> = {}
    for (const [k, v] of Object.entries(route.query)) {
      if (typeof v === 'string' && v !== '' && k !== 'view') query[k] = v
    }
    return query
  }
  const libraryLink = computed(() => {
    const projectId = pid.value
    if (projectId == null) return '/'
    return { path: `/projects/${projectId}/library`, query: queryWithoutView() }
  })
  const projectSettingsLink = computed(() => {
    const projectId = pid.value
    if (projectId == null) return '/'
    return {
      path: `/projects/${projectId}/settings`,
      query: queryWithoutView(),
    }
  })

  const sendRunTitle = computed(() => {
    if (!cv.doc) return '请先选择画布'
    if (!cv.runAssetIds.length) return '画布暂无可送去运行的素材产物'
    return '将画布素材预填到运行表单，确认后再运行'
  })

  const exportItems = computed<ActionMenuItem[]>(() => [
    {
      id: 'zip',
      label: '打包产物 ZIP',
      icon: 'download',
      detail: '包含产物文件与清单',
      action: cv.onExportZip,
    },
    {
      id: 'png',
      label: '导出布局图 PNG',
      icon: 'photo',
      detail: '2 倍清晰度',
      action: cv.onExportPng,
    },
    {
      id: 'svg',
      label: '导出布局图 SVG',
      icon: 'photo',
      detail: '可缩放的矢量布局图',
      action: cv.onExportSvg,
    },
    {
      id: 'draft',
      label: cv.draftBusy ? '生成草案中…' : '导出模板草案',
      icon: 'doc',
      separator: true,
      detail: '生成 YAML 草案并校验',
      disabled: cv.draftBusy,
      action: cv.openDraft,
    },
  ])

  const moreItems = computed<ActionMenuItem[]>(() => {
    const items: ActionMenuItem[] = [
      {
        id: 'advice',
        label: 'AI 编排建议',
        icon: 'sparkles',
        detail: '查看建议，不自动执行',
        disabled: !cv.doc,
        action: cv.openAdvice,
      },
    ]
    if (cv.hasLiveTasks) {
      items.push({
        id: 'stop-all',
        label: cv.cancelAllBusy ? '停止中…' : '停止全部任务',
        icon: 'stop',
        danger: true,
        disabled: cv.cancelAllBusy,
        action: cv.onCancelAllTasks,
      })
    }
    items.push(
      {
        id: 'arrange-layered',
        label: '按连接关系分层',
        icon: 'arrange',
        detail: '上下游分层排列，可撤销',
        separator: true,
        disabled: !cv.doc || cv.batchBusy || !cv.nodes.length,
        action: () => cv.arrangeAll('layered'),
      },
      {
        id: 'arrange-grid',
        label: '按故事板序号排列',
        icon: 'flow',
        detail: '优先按序号排列为网格',
        disabled: !cv.doc || cv.batchBusy || !cv.nodes.length,
        action: () => cv.arrangeAll('grid'),
      },
      {
        id: 'arrange-force',
        label: '力导向排列',
        icon: 'wand',
        detail: '按连线关系自动调整疏密',
        disabled: !cv.doc || cv.batchBusy || !cv.nodes.length,
        action: () => cv.arrangeAll('force'),
      },
      {
        id: 'new',
        label: '新建画布',
        icon: 'plus',
        separator: true,
        disabled: cv.projectId == null,
        action: cv.createCanvas,
      },
      {
        id: 'rename',
        label: '重命名画布',
        icon: 'pencil',
        disabled: !cv.doc,
        action: cv.startRenameCanvas,
      },
      {
        id: 'duplicate',
        label: '复制整张画布',
        icon: 'copy',
        detail: '保留节点与连线',
        disabled: !cv.doc,
        action: cv.duplicateCanvas,
      },
      {
        id: 'snapshots',
        label: '文档快照',
        icon: 'clock',
        detail: '保存或恢复画布状态',
        disabled: !cv.doc,
        action: cv.openSnaps,
      },
      {
        id: 'trash',
        label: '回收站',
        icon: 'inbox',
        disabled: cv.projectId == null,
        action: cv.openTrash,
      },
      {
        id: 'delete',
        label: '删除当前画布',
        icon: 'trash',
        detail: '移入回收站，可恢复',
        danger: true,
        disabled: !cv.doc,
        action: cv.removeCanvas,
      },
    )
    const projectId = pid.value
    if (projectId != null) {
      const q = queryWithoutView()
      const epQ = q['episode'] ? { episode: q['episode'] } : {}
      items.push(
        {
          id: 'project-overview',
          label: '项目总览',
          icon: 'folder',
          separator: true,
          action: () =>
            router.push({ path: `/projects/${projectId}`, query: epQ }),
        },
        {
          id: 'stage-script',
          label: '剧本阶段',
          icon: 'doc',
          action: () =>
            router.push({ path: `/projects/${projectId}/script`, query: epQ }),
        },
        {
          id: 'stage-library',
          label: '资产库列表',
          icon: 'list',
          action: () =>
            router.push({ path: `/projects/${projectId}/library`, query: epQ }),
        },
        {
          id: 'stage-storyboard',
          label: '分镜阶段',
          icon: 'film',
          action: () =>
            router.push({
              path: `/projects/${projectId}/storyboard`,
              query: epQ,
            }),
        },
        {
          id: 'stage-edit',
          label: '剪辑阶段',
          icon: 'video',
          action: () =>
            router.push({ path: `/projects/${projectId}/edit`, query: epQ }),
        },
        {
          id: 'stage-stage3d',
          label: '3D 导演台',
          icon: 'cube',
          action: () =>
            router.push({ path: `/projects/${projectId}/stage3d`, query: epQ }),
        },
        {
          id: 'stage-timeline',
          label: '多轨时间轴',
          icon: 'layers',
          action: () =>
            router.push({
              path: `/projects/${projectId}/timeline`,
              query: epQ,
            }),
        },
        {
          id: 'project-settings',
          label: '项目设置',
          icon: 'cog',
          action: () =>
            router.push({
              path: `/projects/${projectId}/settings`,
              query: epQ,
            }),
        },
      )
    }
    return items
  })

  return {
    projectOptions,
    canvasOptions,
    episodeSelectOptions,
    onEpisodeChange,
    statsTitle,
    pinnedAspect,
    pinnedStyleCount,
    libraryLink,
    projectSettingsLink,
    sendRunTitle,
    exportItems,
    moreItems,
  }
}
