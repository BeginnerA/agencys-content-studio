export interface TemplateInputDef {
  key: string
  label: string
  kind:
    | 'text'
    | 'int'
    | 'float'
    | 'bool'
    | 'select'
    | 'multi_select'
    | 'date'
    | 'files'
    | 'publications'
  required: boolean
  accept?: string[]
  /** select / multi_select 的候选项列表 */
  options?: string[]
  /** 候选项显示名（与 options 逐位对齐，仅供展示中文含义；取值仍用 options 原值） */
  option_labels?: string[]
  /** 数值输入值域（仅 int/float；闭区间，两端可只写其一；越界启动前被服务端拒绝） */
  range?: { min?: number; max?: number }
  default?: string | number | boolean | string[]
  /** 条件显隐（与服务端启动校验同一套 input.* 表达式；求值为假时不渲染、不提交、不参与必填） */
  visible_when?: string
  /** 启动时自动取值（用户留空时生效）：date_compact 取发布日期紧凑值、timestamp 取 epoch 秒 */
  auto?: 'date_compact' | 'timestamp'
}

export interface TemplateGate {
  mode: string
  message: string
  /** 声明后挂起态显示「跳过」按钮（免审放行、产物保留） */
  skip_label?: string
  /** 条件门：不满足 → 步骤自动 succeeded（免审直过不挂起） */
  when?: string | string[]
}

export interface TemplateBatch {
  field: string
  maxConcurrent?: number
  retry?: number
}

export interface TemplateStepDef {
  key: string
  action: string
  title: string
  inputs: Record<string, string>
  params: Record<string, unknown>
  gate?: TemplateGate
  batch?: TemplateBatch
  output?: { purpose?: string }
  when?: string | string[]
  when_any?: string[]
  after?: string[]
}

export interface TemplateMeta {
  key: string
  name: string
  description: string
  genre: string
  version: number
  stepCount: number
  updatedAt: number
  /** 引用体检：存在 params.prompt_tpl 指向的提示词文件缺失 */
  promptsDirty?: boolean
  /** 展示元数据：场景分组（produce/plan/operate） */
  scene?: string
  /** 展示元数据：推荐下游模板 key 列表 */
  next?: string[]
  /** 轻松创作批准链专用（easy-*）：选择器应过滤掉，展示反查方忽略（服务端 isCreationTemplate 真源注入） */
  conversationOnly?: boolean
  /** [内置保护] 系统出厂内置模板：用户只读，不可修改/删除（服务端 isBuiltinTemplate 真源注入）；前端据此锁定编辑/删除 */
  builtin?: boolean
  /** 来源归类（服务端 templateOrigin 单一真源注入）：列表筛选档与来源徽标共用，与上面两个布尔同源于各 YAML 顶层标记 */
  origin?: TemplateOrigin
}

/** 模板来源：对话内部优先于内置；其余按出厂标记二分为内置/自定义 */
export type TemplateOrigin = 'conversation' | 'builtin' | 'custom'

/** POST /templates/validate 响应（纯校验不落盘） */
export interface TemplateValidation {
  ok: boolean
  errors: string[]
  warnings: string[]
  template?: TemplateDetail
}

/** 提示词来源：roles/ 目录下的人设优先归角色；其余按出厂清单二分为内置/自定义 */
export type PromptOrigin = 'role' | 'builtin' | 'custom'

/** GET /prompts 清单项 */
export interface PromptItem {
  name: string
  size: number
  updatedAt: number
  /** [内置保护] 系统出厂内置提示词：用户只读，不可修改/删除（服务端 isBuiltinPrompt 真源注入） */
  builtin?: boolean
  /** 来源分类（服务端 promptOrigin 真源注入）：决定筛选与徽标，与 builtin 只读守卫正交 */
  origin?: PromptOrigin
}

export interface TemplateDetail {
  key: string
  version: number
  name: string
  description: string
  genre: string
  /** 展示元数据：场景分组（produce/plan/operate） */
  scene?: string
  /** 展示元数据：推荐下游模板 key 列表 */
  next?: string[]
  inputs: TemplateInputDef[]
  defaults: Record<string, unknown>
  steps: TemplateStepDef[]
}

// ===== 设计态编辑补丁（POST /templates/:key/edit-draft · edit-save 契约） =====

/** 单步骤编辑（对齐服务端 applyTemplateEdits 白名单；after null = 回落缺省语义，数组 = 显式） */
export interface TemplateEditStep {
  key: string
  after?: string[] | null
  title?: string
  texts?: Record<string, string>
}

export interface TemplateEdits {
  steps: TemplateEditStep[]
}
