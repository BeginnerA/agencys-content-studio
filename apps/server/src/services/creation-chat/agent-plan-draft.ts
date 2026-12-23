/**
 * 方案草稿构建：Agent 提交方案后的「形状层归一 + 一次性全量诊断」，供工具回执与草稿影子资产使用。
 *
 * - 归一只做一件事：按方案校验器声明的键集白名单挑选本次载荷的键（严格契约下多余键会被整份拒绝，
 *   宿主把「已符合的那部分」原样带出来，便于模型在同一份 JSON 上继续改）；不改写任何取值。
 * - 诊断一次收全部违规：形状层与跨字段不变量分别取回后并成一段回执，不做「首个错误即返回」。
 *   判定值域仍由 creation-plan/contract 单点持有，本模块只读不改判定语义。
 */
import { creationPlanShapeSchema, creationPlanSchema, planInvariantAudit, isDialoguePlan, DIALOGUE_RETIRED_CODE, DIALOGUE_RETIRED_MESSAGE, type ParsedPlanShape } from './contract'
import { jsonSchemaKeySets, PLAN_SHAPE_SCHEMA, planContractReport } from './agent-plan-shape'

export { planContractReport }

export interface PlanDraft {
  /** 本次载荷是否先过了形状层：过了才有可复放/可改的草稿，宿主才会落影子资产 */
  structured: boolean
  /** 白名单归一后的方案 JSON（形状层已过时给出；否则为 null） */
  planJson: string | null
  /** 归一后的方案值（全量校验通过时给出，供预检直接复放） */
  plan: ParsedPlanShape | null
  /** 一次性收齐的全部违规项（形状层违规 + 跨字段不变量违规） */
  issues: unknown[]
  /** 本次已成立的跨字段不变量名（回执与成功体共用，让模型不必回头猜哪些不用改） */
  heldInvariants: string[]
  /** 写给模型看的拒绝回执中文（含已符合项与最小合法骨架；无违规时为空串） */
  receipt: string
  /** 领域级入口拒绝（如已退场的人物对白通道）：非 null 时调用方须按该码/文案直接拒绝，不得落草稿或预检 */
  rejection: { code: string; message: string; status: 410 } | null
}

/** 方案载荷的白名单键集：只取校验器声明的键，与形状声明逐字同源 */
function declaredKeys(): string[] {
  return jsonSchemaKeySets(PLAN_SHAPE_SCHEMA)[''] ?? []
}

function pickDeclared(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const keys = new Set(declaredKeys())
  const out: Record<string, unknown> = {}
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) if (keys.has(key)) out[key] = raw
  return out
}

/**
 * 构建方案草稿诊断。任何输入都不抛异常：不合契约时返回全量违规与回执，合契约时返回可复放的方案值。
 */
/** 不变量清点：判定语义全在契约里，这里只取结论；异常一律吞成「本轮不报」，不让回执构建把工具打挂 */
function auditInvariants(plan: ParsedPlanShape): { failing: string[]; held: string[] } {
  try {
    const audit = planInvariantAudit(plan)
    return {
      failing: audit.filter((inv) => inv.applies && inv.messages.length).map((inv) => `${inv.label}：${inv.messages.join('；')}`),
      held: audit.filter((inv) => inv.applies && inv.messages.length === 0).map((inv) => inv.label),
    }
  } catch {
    return { failing: [], held: [] }
  }
}

export function buildPlanDraft(rawPlan: unknown): PlanDraft {
  if (isDialoguePlan(rawPlan)) {
    const rejection = { code: DIALOGUE_RETIRED_CODE, message: DIALOGUE_RETIRED_MESSAGE, status: 410 as const }
    return { structured: false, planJson: null, plan: null, issues: [{ code: rejection.code, message: rejection.message }], heldInvariants: [], receipt: rejection.message, rejection }
  }
  const shape = creationPlanShapeSchema.safeParse(rawPlan)
  if (!shape.success) {
    const issues = [...shape.error.issues]
    return { structured: false, planJson: null, plan: null, issues, heldInvariants: [], receipt: planContractReport(rawPlan, issues), rejection: null }
  }
  const normalized = pickDeclared(shape.data) ?? {}
  const full = creationPlanSchema.safeParse(normalized)
  const issues = full.success ? [] : [...full.error.issues]
  const held = auditInvariants(normalized as ParsedPlanShape).held
  const planJson = JSON.stringify(normalized, null, 1)
  return {
    structured: true,
    planJson,
    plan: full.success ? (full.data as ParsedPlanShape) : null,
    issues,
    heldInvariants: held,
    receipt: issues.length ? planContractReport(rawPlan, issues) : '',
    rejection: null,
  }
}
