/**
 * 流水线共享契约。
 * 模板 = YAML 外置文件；引擎 = 状态机；action = 注册表执行器。
 */

// ---------- 模板定义（loader 解析产物） ----------

/** 数值输入值域（闭区间；缺哪端即该侧无界） */
export interface InputRange {
  min?: number
  max?: number
}

export interface TemplateInputDef {
  key: string
  label?: string
  kind: 'text' | 'files' | 'int' | 'float' | 'bool' | 'select' | 'multi_select' | 'date' | 'publications'
  required: boolean
  accept?: string[]
  /** select / multi_select 的候选项列表（这两种 kind 必填且为非空字符串数组） */
  options?: string[]
  /** 候选项显示名（与 options 逐位对齐，仅供 UI 展示中文含义；存储/校验仍用 options 原值） */
  option_labels?: string[]
  /**
   * 数值输入的值域（仅 int/float 可用；闭区间，两端可只写其一）。
   * 加载期校验声明自洽（default 必须落在值域内），启动前越界即拒绝、不夹取——
   * 与 select 候选项收敛同口径：非法输入响亮报错，而不是悄悄改成别的值。
   */
  range?: InputRange
  /** 启动时用户未传则回填（落库前完成；UI 表单预填同源；multi_select 默认为字符串数组） */
  default?: string | number | boolean | string[]
  /**
   * 条件显隐（表单 + 启动校验共用一条规则）：表达式沿用步骤 when 的 input.* 语法
   * （`input.x == lit` / `input.x exists|empty` / true|false）。求值为假的输入不参与必填与类型校验，
   * 并在启动时从 run 输入里剔除——切模式后残留的旧值不会漏进运行。
   */
  visible_when?: string
  /**
   * 启动时自动取值（仅在用户未填时生效，显式值优先）：
   * - date_compact：优先取本模板内 kind=date 的 publish_date 输入的紧凑日期（2026-12-09 → 20261209），缺省取当天；
   * - timestamp：epoch 秒。
   */
  auto?: 'date_compact' | 'timestamp'
}

/** 日期输入（kind=date）存储格式：YYYY-MM-DD（loader/refs/run-create 三处消费共用，防正则漂移） */
export const DATE_INPUT_RE = /^\d{4}-\d{2}-\d{2}$/

/** 日历级合法性（闰年/大小月）：正则过形后真 Date 回读校验 */
export function isValidDateInput(s: unknown): boolean {
  if (typeof s !== 'string' || !DATE_INPUT_RE.test(s)) return false
  const [y, m, d] = s.split('-').map(Number)
  const dt = new Date(Date.UTC(y!, m! - 1, d!))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m! - 1 && dt.getUTCDate() === d
}

/** 值域越界判定（闭区间；缺端即无界） */
export function rangeViolation(range: InputRange, v: number): boolean {
  if (range.min !== undefined && v < range.min) return true
  if (range.max !== undefined && v > range.max) return true
  return false
}

/** 值域短文案（`5~30` / `≥5` / `≤30`）：报错文案、模板目录与表单提示共用同一格式 */
export function formatInputRange(range: InputRange): string {
  const { min, max } = range
  if (min !== undefined && max !== undefined) return `${min}~${max}`
  if (min !== undefined) return `≥${min}`
  return `≤${max}`
}

/**
 * 整串引用形态（refs 解析器与各写侧闸门共用的唯一判据，防正则漂移）：
 * `input.<key>` / `steps.<key>.asset(s)` / `assets purpose=<p>`。
 * 判定不碰数据库，纯文本层（loader / 设置闸门 / 探针）都可直接消费。
 */
export const FULL_REF_RE = /^(input\.[\w-]+|steps\.[\w-]+\.(?:asset|assets)|assets purpose=[\w-]+)$/

export function isRefShape(v: unknown): v is string {
  return typeof v === 'string' && FULL_REF_RE.test(v)
}

/** `input.<key>` 单形态取键：其余引用形态（步骤产物、项目资产）返回 null——它们要执行期数据才解得开 */
export function inputRefKey(v: string): string | null {
  const m = /^input\.([\w-]+)$/.exec(v)
  return m ? m[1]! : null
}

export interface TemplateGate {
  mode: 'required'
  /** 支持 {input.x} / {x:03d} 内插 */
  message: string
  /** 声明后挂起态显示「跳过」按钮（免审放行、产物保留） */
  skip_label?: string
  /** 拒绝后保留产物并停止；缺省仍沿用历史整步重跑语义。 */
  reject?: 'stop'
  /** 条件门：不满足 → 步骤自动 succeeded（免审直过、不挂起） */
  when?: string | string[]
}

export interface TemplateBatch {
  /** 待批量字段（ctx.input 中的资产/JSON 字段） */
  field: string
  maxConcurrent?: number
  retry?: number
}

export interface TemplateStepDef {
  key: string
  action: string
  title: string
  /** 值可为字面量或引用串（input.x / steps.x.asset(s) / assets purpose=p） */
  inputs: Record<string, unknown>
  params?: Record<string, unknown>
  gate?: TemplateGate
  batch?: TemplateBatch
  output?: { purpose: string }
  /** 条件表达式（数组=AND）；不满足 → skipped */
  when?: string | string[]
  /** OR 组：与 when 并存时 = when 全满足 且 when_any 任一满足 */
  when_any?: string[]
  /** 显式前置依赖 keys；缺省=[前一步骤 key]；[] = 无依赖 */
  after?: string[]
  /** 显式允许可选上游全部跳过后继续；缺省保留历史跳过传播。 */
  after_skipped?: 'continue'
}

export interface Template {
  key: string
  version: number
  name: string
  description?: string
  genre: string
  /** 展示元数据：场景分组（produce/plan/operate，仅 UI 分组用，不参与执行） */
  scene?: string
  /** 展示元数据：推荐下游模板 key 列表（完成态「下一步」建议） */
  next?: string[]
  inputs: TemplateInputDef[]
  /**
   * 跨字段「至少填一项」的输入键组（如照片与视频片段二选一）。
   * 单键 required 表达不了这种取舍：两项都写 required 会把只给照片的用法挡死，
   * 都不写又能什么都不传就启动、到合成步骤才失败。组内全部为空时启动即拒绝。
   */
  require_any?: string[]
  /** 模板级默认参数；project.settings 同名键覆盖 */
  defaults?: Record<string, unknown>
  steps: TemplateStepDef[]
}

export interface TemplateMeta {
  key: string
  name: string
  description?: string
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
  /** 对话专用内部模板（含轻松创作模板）：仅由对话页确认或 Agent 直执行装配调度，手动启动/排程/建项目选它都无法运行。
   *  由 GET /templates 依 isCreationTemplate 真源注入（历史轻松创作模板名单 + 各 YAML 顶层 `visibility: conversation`，见 loader.templateFlags）；
   *  所有「选择器」按此过滤，展示反查方忽略。 */
  conversationOnly?: boolean
  /** [内置保护] 系统出厂内置模板：用户只读，不可修改/删除；真源 = 各出厂 YAML 顶层 `builtin: true` 标记（经 loader.templateFlags 派生）。
   *  由 GET /templates 注入，前端据此锁定编辑/删除入口，服务端 PUT/DELETE 据此拒绝。 */
  builtin?: boolean
}

// ---------- 执行产物 ----------

/** action 统一返回：产物资产 id（顺序即下游消费顺序） */
export interface StepResult {
  assetIds: number[]
  /** 智能复用溯源：镜头 → 对象库既有资产（无本步任务），落 output 供工作台在改选后仍能列回候选 */
  reuseByShot?: Record<string, number>
  /** 动作内部判定本步不执行（如合规检查被关闭）：engine 置 skipped，reason 写入 output 痕迹 */
  skipped?: { reason: string }
}

/** 步骤级错误：engine 捕获 → step failed + run failed */
export class StepError extends Error {}

/** 引用解析失败：错误含引用路径 */
export class RefResolveError extends StepError {
  constructor(ref: string, reason: string) {
    super(`引用解析失败 [${ref}]：${reason}`)
    this.name = 'RefResolveError'
  }
}

/** run 被取消：引擎在步骤边界抛出，用于中止执行链 */
export class RunCancelledError extends Error {
  constructor() {
    super('run 已取消')
    this.name = 'RunCancelledError'
  }
}

/**
 * run 记录已被物理删除：执行链遇即收口——链按终态退出（一次性日志），
 * 不回写 failed、不发事件、不再被唤醒重启，防「删后链继续跑 → 每轮抛错刷屏」的循环。
 * 消息与 requireRun 原查询失败文案逐字一致，保持既有错误面兼容。
 */
export class RunGoneError extends Error {
  constructor(runId: number) {
    super(`run ${runId} 不存在`)
    this.name = 'RunGoneError'
  }
}
