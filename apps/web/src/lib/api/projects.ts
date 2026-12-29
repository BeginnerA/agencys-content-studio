import { api, type Items } from './core'
import type {
  Asset,
  Batch,
  BatchDetail,
  BudgetGuard,
  Episode,
  NextStep,
  OneLinerClarifyBody,
  OneLinerResult,
  Project,
  ProjectDetail,
  ProjectListResult,
  PromptItem,
  PromptOrigin,
  PrefillResult,
  RecommendResult,
  Run,
  SeriesInfo,
  TemplateDetail,
  TemplateEdits,
  TemplateMeta,
  TemplateValidation,
} from '../types'

export const projectApi = {
  /** 项目列表（?status=active|archived，默认 active；summary 为全量计数） */
  list: (params = '') =>
    api.get<ProjectListResult>(`/api/v1/projects${params}`),
  create: (body: {
    name: string
    genre: string
    brief: string
    template_key?: string
    tags?: string[]
  }) => api.post<Project>('/api/v1/projects', body),
  detail: (id: number) =>
    api.get<{ project: ProjectDetail; budgetGuard?: BudgetGuard }>(
      `/api/v1/projects/${id}`,
    ),
  update: (
    id: number,
    body: {
      name?: string
      brief?: string
      genre?: string
      template_key?: string
      status?: 'active' | 'archived'
      /** 读-合并写：调用方先展开既有 settings 再覆盖目标键（如 style_preset_ids） */
      settings?: Record<string, unknown>
      /** 标签（覆盖式写入） */
      tags?: string[]
    },
  ) =>
    api.patch<{ project: Record<string, unknown> }>(
      `/api/v1/projects/${id}`,
      body,
    ),
  /** 资产列表（?limit/offset/kind/purpose/tag；total 为过滤条件下总数） */
  assets: (id: number, params = '') =>
    api.get<{ items: Asset[]; total: number }>(
      `/api/v1/projects/${id}/assets${params}`,
    ),
  runs: (id: number) => api.get<Items<Run>>(`/api/v1/runs?project_id=${id}`),
  /** 归档（逻辑删，可从「已归档」列表恢复） */
  archive: (id: number) =>
    api.del<{ ok: boolean; mode: string }>(`/api/v1/projects/${id}`),
  /** 彻底删除（事务清库 + 删磁盘文件，不可恢复；有未完成运行时服务端 409 拦截）。
   * 默认不带归属确认——非本界面创建时服务端 409 project_not_owned 并按安全默认先归档，
   * 由调用方走二次确认后再以 confirmForeign=true 重试（见 lib/delete-ownership） */
  purge: (id: number, confirmForeign = false) =>
    api.del<{ ok: boolean; mode: string; purged: Record<string, number> }>(
      `/api/v1/projects/${id}?purge=1${confirmForeign ? '&confirm_foreign=1' : ''}`,
    ),
  /** 恢复归档项目 */
  restore: (id: number) =>
    api.patch<{ project: Record<string, unknown> }>(`/api/v1/projects/${id}`, {
      status: 'active',
    }),
  /** 下一步建议（规则引擎，零 LLM、零计费，≤ 3 条） */
  nextSteps: (id: number) =>
    api.get<{ items: NextStep[] }>(`/api/v1/projects/${id}/next-steps`),
  /**
   * 「一句话任务」解析：自然语言 → 结构化 run 输入候选（至多一次文本模型补全，零执行、不建 run）。
   * 业务态在返回的 outcome 里；启动仍由调用方拿 parsed.input 走既有启动表单与既有启动闸。
   */
  oneLiner: (id: number, text: string, clarify?: OneLinerClarifyBody) =>
    api.post<OneLinerResult>(`/api/v1/projects/${id}/one-liner`, {
      text,
      ...(clarify ? { clarify } : {}),
    }),
}

export const templateApi = {
  /** 模板清单（全量，含 conversationOnly 标记；选择器自行过滤，展示方直接用）
   *  params 透传 `?origin=builtin|custom|conversation`；total 为过滤前条数 */
  list: (params = '') =>
    api.get<Items<TemplateMeta> & { total: number }>(
      `/api/v1/templates${params}`,
    ),
  detail: (key: string) =>
    api.get<{ template: TemplateDetail; yaml: string }>(
      `/api/v1/templates/${encodeURIComponent(key)}`,
    ),
  /** 运行入参预填候选（G6 历史 run/brief + G8 视频合法档位；只读、零计费）；
   *  draft=当前表单草稿标量，仅影响声线块的人设试算（手播出镜人物即得推荐，不等历史 run） */
  prefill: (projectId: number, key: string, draft?: Record<string, unknown>) =>
    api.get<PrefillResult>(
      `/api/v1/templates/${encodeURIComponent(key)}/prefill?project_id=${projectId}${
        draft && Object.keys(draft).length
          ? `&draft=${encodeURIComponent(JSON.stringify(draft))}`
          : ''
      }`,
    ),
  /** 自然语言→模板推荐（embedding 零成本，失败回落关键词；只读、零计费） */
  recommend: (text: string, top = 3) =>
    api.get<RecommendResult>(
      `/api/v1/templates/recommend?text=${encodeURIComponent(text)}&top=${top}`,
    ),
  /** 纯校验不落盘（编辑器防抖调用） */
  validate: (yaml: string, key?: string) =>
    api.post<TemplateValidation>('/api/v1/templates/validate', { yaml, key }),
  create: (key: string, yaml: string) =>
    api.post<{ ok: boolean; template: TemplateDetail; warnings: string[] }>(
      '/api/v1/templates',
      { key, yaml },
    ),
  update: (key: string, yaml: string) =>
    api.put<{ ok: boolean; template: TemplateDetail; warnings: string[] }>(
      `/api/v1/templates/${encodeURIComponent(key)}`,
      { yaml },
    ),
  remove: (key: string) =>
    api.del<{ ok: boolean }>(`/api/v1/templates/${encodeURIComponent(key)}`),
  /** 设计态编辑草案：edits 白名单应用 → YAML 序列化（不落盘）→ { yaml, validation, editsApplied } */
  editDraft: (key: string, edits: TemplateEdits) =>
    api.post<{
      yaml: string
      validation: TemplateValidation
      editsApplied: number
    }>(`/api/v1/templates/${encodeURIComponent(key)}/edit-draft`, { edits }),
  /** 编辑落盘为新模板（原文件零触碰；newKey 缺省 <原key>-edit，冲突自动后缀）→ { templateKey, validation } */
  editSave: (key: string, edits: TemplateEdits, newKey?: string) =>
    api.post<{
      templateKey: string
      validation: TemplateValidation
      editsApplied: number
    }>(`/api/v1/templates/${encodeURIComponent(key)}/edit-save`, {
      edits,
      newKey,
    }),
}

/** 提示词文件（workspace/prompts 内相对路径，子目录用 / 分隔） */
export const promptApi = {
  /** 提示词清单；params 透传 `?origin=role|builtin|custom`，total 为过滤前条数 */
  list: (params = '') =>
    api.get<Items<PromptItem> & { total: number }>(`/api/v1/prompts${params}`),
  /** 单项读取：builtin 为服务端内置身份（据此锁定只读），origin 为来源分类（据此写徽标措辞） */
  get: (name: string) =>
    api.get<{
      name: string
      content: string
      builtin: boolean
      origin: PromptOrigin
    }>(`/api/v1/prompts/${encodePromptPath(name)}`),
  /** 仅创建空文件：同名已存在 → 409 prompt_exists（覆盖走 put） */
  create: (name: string) =>
    api.post<{ ok: boolean; name: string; size: number }>('/api/v1/prompts', {
      path: name,
    }),
  put: (name: string, content: string) =>
    api.put<{ ok: boolean; name: string; size: number }>(
      `/api/v1/prompts/${encodePromptPath(name)}`,
      { content },
    ),
  remove: (name: string) =>
    api.del<{ ok: boolean }>(`/api/v1/prompts/${encodePromptPath(name)}`),
}

/** 相对路径逐段编码（保留 / 分隔，中文名可用） */
function encodePromptPath(name: string): string {
  return name
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
}

export const batchApi = {
  create: (projectId: number, body: Record<string, unknown>) =>
    api.post<{ batch: Batch; runIds: number[] }>(
      `/api/v1/projects/${projectId}/batches`,
      body,
    ),
  list: (params = '') => api.get<Items<Batch>>(`/api/v1/batches${params}`),
  detail: (id: number) => api.get<BatchDetail>(`/api/v1/batches/${id}`),
  cancel: (id: number) =>
    api.post<{ batch: Batch }>(`/api/v1/batches/${id}/cancel`),
  /** 删除批次（含批内全部运行记录；仅终态可删，产物资产与成本记录保留）；
   * 批内存在非本界面创建的记录时服务端 409 batch_not_owned，二次确认后带 confirmForeign=true 重试 */
  remove: (id: number, confirmForeign = false) =>
    api.del<{
      ok: boolean
      batchId: number
      runs: number
      steps: number
      tasks: number
    }>(`/api/v1/batches/${id}${confirmForeign ? '?confirm_foreign=1' : ''}`),
  /** 批量导出（有产物 run 逐个全量打包；无产物记 skipped） */
  exportAll: (id: number) =>
    api.post<{
      items: Array<{ runId: number; assetId: number; name: string }>
      skipped: Array<{ runId: number; reason: string }>
    }>(`/api/v1/batches/${id}/exports`),
}

// ===== 剧集实体（series → episodes 两级，一项目一剧） =====

export const seriesApi = {
  /** 项目剧 + 集列表（无剧 → { series: null, episodes: [] }） */
  get: (projectId: number) =>
    api.get<{ series: SeriesInfo | null; episodes: Episode[] }>(
      `/api/v1/projects/${projectId}/series`,
    ),
  /** 建剧（生成 1..N 集行；已有剧 → 409 series_exists） */
  create: (
    projectId: number,
    body: {
      name: string
      total_episodes: number
      content_asset_id?: number | null
    },
  ) =>
    api.post<{ series: SeriesInfo; episodes: Episode[] }>(
      `/api/v1/projects/${projectId}/series`,
      body,
    ),
  /** 集数调整（扩容追集 / 缩容删尾部空集；被删集有 run / 资产 → 409 episode_in_use） */
  updateTotal: (seriesId: number, totalEpisodes: number) =>
    api.patch<{ series: SeriesInfo; episodes: Episode[] }>(
      `/api/v1/series/${seriesId}`,
      { total_episodes: totalEpisodes },
    ),
  /** 删剧（任集关联 run / 资产 → 409 series_in_use） */
  remove: (seriesId: number) =>
    api.del<{ ok: boolean }>(`/api/v1/series/${seriesId}`),
  /** 单集更新（title / status locked|planning|done / content_asset_id） */
  updateEpisode: (
    episodeId: number,
    body: {
      title?: string | null
      status?: string
      content_asset_id?: number | null
    },
  ) => api.patch<{ episode: Episode }>(`/api/v1/episodes/${episodeId}`, body),
  /** 删集（保留 run 与资产，仅删集行） */
  removeEpisode: (episodeId: number) =>
    api.del<{ ok: boolean }>(`/api/v1/episodes/${episodeId}`),
}
