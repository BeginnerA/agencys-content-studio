/**
 * 模板输入的「条件显隐」判定（渲染与提交前的可见性，服务端启动校验用同一套语义）。
 *
 * 支持与步骤 when 相同的 input.* 语法：
 *   input.x exists | input.x empty | input.x == lit | input.x != lit | true | false
 * 字面量规则与服务端一致：true/false、数字、裸词；数值按严格相等比较（'3' 不等于 3）。
 * 表达式无法识别时按「可见」兜底——加载器已拒绝坏表达式，页面不应因它整表消失。
 *
 * 零依赖（不 import 任何模块），供表单组件与 node:vm 装载的回归探针共用。
 */

export interface VisibleInputDef {
  key: string
  visible_when?: string
}

function isEmptyValue(v: unknown): boolean {
  return (
    v === undefined ||
    v === null ||
    v === '' ||
    (Array.isArray(v) && v.length === 0)
  )
}

function parseLiteral(s: string): string | number | boolean | undefined {
  if (s === 'true') return true
  if (s === 'false') return false
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s)
  if (/^[\w-]+$/.test(s)) return s
  return undefined
}

export function inputVisible(
  def: VisibleInputDef,
  values: Record<string, unknown>,
): boolean {
  const expr = (def.visible_when ?? '').trim()
  if (!expr) return true
  if (expr === 'true') return true
  if (expr === 'false') return false

  let m = /^input\.([\w-]+)\s+(exists|empty)$/.exec(expr)
  if (m) {
    const empty = isEmptyValue(values[m[1]!])
    return m[2] === 'empty' ? empty : !empty
  }

  m = /^input\.([\w-]+)\s*(==|!=)\s*(\S+)$/.exec(expr)
  if (m) {
    const lit = parseLiteral(m[3]!)
    if (lit === undefined) return true
    const eq = values[m[1]!] === lit
    return m[2] === '==' ? eq : !eq
  }

  return true
}

/** 可见输入键集（表单渲染与提交共用；顺序沿用模板声明序） */
export function visibleInputKeys(
  inputs: ReadonlyArray<VisibleInputDef>,
  values: Record<string, unknown>,
): string[] {
  return inputs.filter((d) => inputVisible(d, values)).map((d) => d.key)
}
