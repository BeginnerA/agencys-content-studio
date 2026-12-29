import { api, LONG_TIMEOUT_MS, ApiError, type Items } from './core'
import type {
  ExportAssetLite,
  ImportPreview,
  ImportResult,
  Overview,
  Publication,
  RunAssetLite,
  UsageSummary,
} from '../types'

export const statsApi = {
  overview: (params = '') =>
    api.get<Overview>(`/api/v1/stats/overview${params}`),
  usage: (params = '') => api.get<UsageSummary>(`/api/v1/stats/usage${params}`),
  costBreakdown: (params = '') =>
    api.get<import('../types').CostBreakdown>(
      `/api/v1/stats/cost-breakdown${params}`,
    ),
  // B7 CSV 导出 URL（直接下载）
  csvRuns: (params = '') => `/api/v1/stats/csv/runs${params}`,
  csvPublications: (params = '') => `/api/v1/stats/csv/publications${params}`,
  csvUsage: (params = '') => `/api/v1/stats/csv/usage${params}`,
  // B7 趋势对比
  compare: (params = '') =>
    api.get<import('../types').CompareResult>(`/api/v1/stats/compare${params}`),
}

export const exportApi = {
  /** 导出产物生成：同步渲染/打包（长任务）→ 走 LONG */
  create: (runId: number, body: Record<string, unknown>) =>
    api.post<{ asset: ExportAssetLite }>(
      `/api/v1/runs/${runId}/exports`,
      body,
      LONG_TIMEOUT_MS,
    ),
  list: (params = '') =>
    api.get<Items<ExportAssetLite>>(`/api/v1/exports${params}`),
  runAssets: (runId: number) =>
    api.get<Items<RunAssetLite>>(`/api/v1/runs/${runId}/assets`),
  /** 下载导出包（复用资产文件端点；download=1 触发浏览器下载） */
  fileUrl: (assetId: number, download = false) =>
    `/api/v1/assets/${assetId}/file${download ? '?download=1' : ''}`,
  // B8 平台预设
  presets: () =>
    api.get<{ items: import('../types').ExportPreset[]; defaults: string[] }>(
      '/api/v1/exports/presets',
    ),
  savePresets: (items: import('../types').ExportPreset[]) =>
    api.put<{ items: import('../types').ExportPreset[] }>(
      '/api/v1/exports/presets',
      { items },
    ),
  // 平台导出规格单一真源目录（供「从目录补全」）
  catalog: () =>
    api.get<{ items: import('../types').PlatformCatalogEntry[] }>(
      '/api/v1/exports/presets/catalog',
    ),
  // 从目录补全缺失平台预设（仅填缺失，不覆盖已配；platforms 缺省 = 全目录）
  seed: (platforms?: string[]) =>
    api.post<{ items: import('../types').ExportPreset[]; added: number }>(
      '/api/v1/exports/presets/seed',
      platforms?.length ? { platforms } : {},
    ),
}

// ===== 剪辑工程交换导出（FCPXML / EDL / OTIO）=====

export type EditExchangeFormat = 'fcpxml' | 'edl' | 'otio'

export interface EditExchangeFormatsResult {
  final_video: boolean
  timeline_source: 'stored' | 'recomputed' | null
  available: boolean
  formats: Array<{ format: EditExchangeFormat; enabled: boolean }>
  reason?: string
}

export const editExchangeApi = {
  /** 能力探测：成片存在=全开；无 timeline 且不可重算=置灰带提示 */
  formats: (runId: number) =>
    api.get<EditExchangeFormatsResult>(
      `/api/v1/runs/${runId}/edit-exchange/formats`,
    ),
  /** 生成剪辑工程交换包（→ archive 资产；下载复用 fileUrl） */
  create: (runId: number, format: EditExchangeFormat, includeMedia = true) =>
    api.post<{
      asset: ExportAssetLite
      timeline_source: 'stored' | 'recomputed'
      format: EditExchangeFormat
    }>(`/api/v1/runs/${runId}/edit-exchange`, {
      format,
      include_media: includeMedia,
    }),
  /** 下载导出包（复用资产文件端点） */
  fileUrl: (assetId: number, download = true) =>
    `/api/v1/assets/${assetId}/file${download ? '?download=1' : ''}`,
}

// 导入端点基址（core 未导出 BASE；模块级本地常量，参照 creation-chat.ts 先例）
const BASE = '/api/v1'

export const publicationApi = {
  list: (params = '') =>
    api.get<{
      items: Publication[]
      summary: { views: number; interactions: number }
    }>(`/api/v1/publications${params}`),
  create: (body: Record<string, unknown>) =>
    api.post<{ publication: Publication }>('/api/v1/publications', body),
  update: (id: number, body: Record<string, unknown>) =>
    api.put<{ publication: Publication }>(`/api/v1/publications/${id}`, body),
  remove: (id: number) =>
    api.del<{ ok: boolean }>(`/api/v1/publications/${id}`),
  // 批量导入 / 趋势 / A/B 分组
  batch: (items: Array<Record<string, unknown>>) =>
    api.post<{ count: number; items: Publication[] }>(
      '/api/v1/publications/batch',
      { items },
    ),
  trend: (params = '') =>
    api.get<{ items: import('../types').PublicationTrendItem[]; days: number }>(
      `/api/v1/publications/trend${params}`,
    ),
  abGroups: (params = '') =>
    api.get<{ items: import('../types').AbGroupItem[] }>(
      `/api/v1/publications/ab-groups${params}`,
    ),
  // 平台数据文件导入（multipart 直传，不走 JSON 封装）
  importFile: async (
    file: File,
    payload: {
      projectId: number
      platform: string
      mapping: Record<string, number>
      dryRun: boolean
      preset?: string
    },
  ): Promise<ImportPreview | ImportResult> => {
    const form = new FormData()
    form.append('file', file, file.name)
    form.append('platform', payload.platform)
    if (Object.keys(payload.mapping).length > 0)
      form.append('mapping', JSON.stringify(payload.mapping))
    if (payload.preset) form.append('preset', payload.preset)
    let res: Response
    try {
      res = await fetch(
        `${BASE}/publications/import?project_id=${payload.projectId}&dry_run=${payload.dryRun ? 1 : 0}`,
        { method: 'POST', body: form },
      )
    } catch {
      throw new ApiError(0, 'network', '无法连接服务')
    }
    if (!res.ok) {
      let code = 'http_error'
      let message = `HTTP ${res.status}`
      try {
        const data = (await res.json()) as {
          error?: { code?: string; message?: string }
        }
        if (data?.error?.code) {
          code = data.error.code
          message = data.error.message ?? message
        }
      } catch {
        /* 非 JSON 错误体 */
      }
      throw new ApiError(res.status, code, message)
    }
    return (await res.json()) as ImportPreview | ImportResult
  },
  importPresets: () =>
    api.get<{
      presets: Record<
        string,
        { platform: string; mapping: Record<string, number> }
      >
    }>(`${BASE}/publications/import/presets`),
  saveImportPreset: (body: {
    name: string
    platform: string
    mapping: Record<string, number>
  }) => api.put<{ ok: boolean }>(`${BASE}/publications/import/presets`, body),
}

// ===== 本机运行实况（设置 → 关于 的只读探测，服务端无写入） =====

export interface SystemHealthView {
  ok: boolean
  db: string
  /** 合成/字幕/返修都依赖它，缺失时这些入口会在执行期失败 */
  ffmpeg: 'ok' | 'missing'
  ffmpegPath: string | null
  workspace: string
  /** 服务端自身版本号（apps/server/package.json） */
  version: string
  ts: number
}

export type UpdatePhase =
  'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'error'

export interface SystemUpdateView {
  currentVersion: string
  /** 只有便携包支持自动下载与换入；开发环境仅能查看是否有新发布 */
  portable: boolean
  phase: UpdatePhase
  latestVersion: string | null
  releaseUrl: string | null
  releaseNotes: string | null
  assetName: string | null
  assetSize: number | null
  downloadedBytes: number
  error: string | null
  lastCheckAt: number | null
  canApply: boolean
}

export const systemApi = {
  /** 短超时：服务未起时「关于」页要立刻落到未取到态，而不是把页面吊在请求上 */
  health: () => api.get<SystemHealthView>('/api/v1/health', 5_000),
  updateStatus: () => api.get<SystemUpdateView>('/api/v1/system/update', 5_000),
  /** 手动检查：便携版发现新版本后会在后台自动下载，随后轮询 updateStatus 看进度 */
  updateCheck: () =>
    api.post<SystemUpdateView>(
      '/api/v1/system/update/check',
      undefined,
      30_000,
    ),
  /** 写入待应用标记并重启服务端；启动器换入新版本后会重新拉起 */
  updateApply: () =>
    api.post<{ ok: boolean; version: string; restarting: boolean }>(
      '/api/v1/system/update/apply',
      undefined,
      10_000,
    ),
}

export const settingsApi = {
  list: () =>
    api.get<{
      items: Array<{ key: string; value: unknown; updatedAt: number }>
    }>('/api/v1/settings'),
  /** value 即 PUT body（JSON） */
  put: (key: string, value: unknown) =>
    api.put<{ ok: boolean; key: string; updatedAt: number }>(
      `/api/v1/settings/${encodeURIComponent(key)}`,
      value,
    ),
}

// ===== 角色人设配置 =====

export interface RoleConfigItem {
  roleKey: string
  name: string
  blurb: string
  personaFile: string
}

export const rolesApi = {
  /** 列出所有注册角色及其当前 personaFile 配置 */
  list: () => api.get<{ items: RoleConfigItem[] }>('/api/v1/roles'),
  /** 列出可用的 persona 文件（PROMPTS_DIR 内 .md） */
  listPersonaFiles: () => api.get<{ items: string[] }>('/api/v1/persona-files'),
  /** 获取代码注册表中的默认 personaFile */
  getDefaults: () =>
    api.get<{
      items: Array<{
        roleKey: string
        name: string
        defaultPersonaFile: string
      }>
    }>('/api/v1/roles/defaults'),
  /** 更新角色 personaFile 覆盖 */
  update: (roleKey: string, personaFile: string) =>
    api.patch<{ ok: boolean; roleKey: string; personaFile: string }>(
      `/api/v1/roles/${encodeURIComponent(roleKey)}`,
      { personaFile },
    ),
}

// ===== 排产计划 + 预算 =====

export const scheduleApi = {
  list: (params = '') =>
    api.get<{ items: import('../types').Schedule[] }>(
      `/api/v1/schedules${params}`,
    ),
  calendar: (params = '') =>
    api.get<{ items: import('../types').ScheduleCalendarItem[] }>(
      `/api/v1/schedules/calendar${params}`,
    ),
  detail: (id: number) =>
    api.get<{ schedule: import('../types').Schedule }>(
      `/api/v1/schedules/${id}`,
    ),
  create: (projectId: number, body: Record<string, unknown>) =>
    api.post<{ schedule: import('../types').Schedule }>(
      `/api/v1/projects/${projectId}/schedules`,
      body,
    ),
  cancel: (id: number) =>
    api.post<{ schedule: import('../types').Schedule }>(
      `/api/v1/schedules/${id}/cancel`,
      {},
    ),
  reset: (id: number) =>
    api.post<{ schedule: import('../types').Schedule }>(
      `/api/v1/schedules/${id}/reset`,
      {},
    ),
  remove: (id: number) => api.del<{ ok: boolean }>(`/api/v1/schedules/${id}`),
  // 节奏展开预览（纯日期数学，不建库，先看日期再确认）
  cadencePreview: (body: {
    start_at: number
    count: number
    cadence: import('../types').Cadence
  }) =>
    api.post<import('../types').CadencePreviewResult>(
      '/api/v1/schedules/cadence-preview',
      body,
    ),
  // 批量建排产（逐条未来校验，名称带 #序）
  cadenceCreate: (
    projectId: number,
    body: {
      start_at: number
      count: number
      cadence: import('../types').Cadence
      input_template: Array<Record<string, unknown>>
      name_prefix?: string
      template_key?: string
      note?: string
    },
  ) =>
    api.post<{
      created: import('../types').Schedule[]
      skipped: number
    }>(`/api/v1/projects/${projectId}/schedules/cadence`, body),
}

// ===== G12.2/G12.3 合规词库增删改查 + 补充建议 =====

export const complianceApi = {
  // 规则明细（带磁盘行号，供改删定位）；q/category/level 过滤，total 恒为过滤前条数
  listRules: (
    filters: { q?: string; category?: string; level?: string } = {},
  ) => {
    const qs = Object.entries(filters)
      .filter(([, v]) => v !== undefined && v !== '')
      .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
      .join('&')
    return api.get<import('../types').ComplianceRulesList>(
      `/api/v1/compliance/rules/list${qs ? `?${qs}` : ''}`,
    )
  },
  // 从既有复审结论聚合候选新词（Tier B 零新计费；projectId 缺省 = 全域）
  suggest: (projectId?: number) =>
    api.get<{ items: import('../types').SuggestedRule[] }>(
      `/api/v1/compliance/suggest${projectId ? `?project_id=${projectId}` : ''}`,
    ),
  // 新增规则（手工录入与建议采纳共用）：重复/清洗后为空计入 skipped
  addRules: (
    rules: Array<{
      category: string
      word: string
      level: string
      maxCount?: number
    }>,
  ) =>
    api.post<import('../types').ComplianceAddResult>(
      '/api/v1/compliance/rules',
      {
        rules,
      },
    ),
  // 改那一行；expect 回传该行当前的类别与词，与磁盘不符服务端判 409（词库被手改过就不按位置硬写）
  updateRule: (
    lineNo: number,
    patch: {
      category: string
      word: string
      level: 'block' | 'warn'
      maxCount: number
    },
    expect: { category: string; word: string },
  ) =>
    api.put<import('../types').ComplianceMutateResult>(
      `/api/v1/compliance/rules/${lineNo}`,
      { ...patch, expect },
    ),
  deleteRule: (lineNo: number, expect: { category: string; word: string }) =>
    api.del<import('../types').ComplianceMutateResult>(
      `/api/v1/compliance/rules/${lineNo}`,
      { expect },
    ),
  // 词库被删空/改乱时的收口出口：用代码内置基准地板重建文件
  resetBuiltin: () =>
    api.post<import('../types').ComplianceAddResult>(
      '/api/v1/compliance/rules/reset-builtin',
    ),
}

export const budgetApi = {
  overview: () =>
    api.get<import('../types').BudgetOverviewResult>('/api/v1/budget'),
  save: (cfg: import('../types').BudgetConfig) =>
    api.put<{ budget: import('../types').BudgetConfig }>('/api/v1/budget', cfg),
  alerts: (params = '') =>
    api.get<{ items: import('../types').BudgetAlert[] }>(
      `/api/v1/budget/alerts${params}`,
    ),
  check: (projectId: number, estimatedCost = 0) =>
    api.post<{
      allowed: boolean
      reason: { code: string; message: string } | null
    }>('/api/v1/budget/check', {
      project_id: projectId,
      estimated_cost: estimatedCost,
    }),
}
