/**
 * 声明输入的消费面分析：一份模板的 inputs 声明里，哪些键从头到尾没有任何取值点。
 *
 * 为什么需要它：模板说明书（inputs 声明）就是模型填参数的唯一依据。声明了却没人读的键，
 * 模型照说明书填 → 值被丢进行为没人认领的角落 → 用户以为改了、实际没改。二选一（require_any）
 * 里混进这种键更糟：只填那一侧能过启动校验，跑到需要值的步骤才炸，白烧一次付费调用。
 *
 * 引用点与执行期共用同一套解析函数（refs / types），判定口径不会与引擎分叉：
 *   steps[].inputs、steps[].params 的整串 `input.<key>` 引用，以及其中任意字符串叶位的 `{x}` / `{input.x}` 内插
 *   steps[].when、steps[].when_any、steps[].gate.when、inputs[].visible_when 表达式里的 `input.<key>`
 *   steps[].gate.message 与 defaults 轴里的引用位
 * 宁可少报不可误报：内插扫描覆盖所有字符串叶位（含执行期并不内插的字段），代码直读名单整体豁免，
 * 因此这里判「无消费点」是保守结论——被点名的键一定真的没人读它。
 */
import { inputRefKey } from './types'
import type { Template } from './types'
import { interpolatedInputKeys, whenExprInputKeys } from './refs'

/**
 * 代码侧按名直读运行输入的键：动作与服务层自行解析 run.input 取用，YAML 里不会出现引用点。
 * 前四个是动作直读（with_continuity 决定 ai_text 走哪条链，episode_number 进合成入料与手动入库，
 * lang 决定配音语种，publish_date 参与内插自动取值）；continuity_context 是承接包槽位——创建与续跑
 * 路径按名校验它必须恰指批准包资产、值由冻结流程覆写，声明它只为让未知键白名单放行这次覆写。
 * 探针双向对账：名单里的键必须在服务端源码里以字面量出现（陈名即判红，名单不能变成免检通道）；
 * 漏登记的直读键由出厂模板零命中断言拦下（出厂模板里出现「YAML 无引用又不在名单」的键即判红）。
 */
export const CODE_READ_INPUT_KEYS: readonly string[] = [
  'continuity_context',
  'episode_number',
  'lang',
  'publish_date',
  'with_continuity',
]

/** 递归收集一个值节点（字符串 / 数组 / 对象）里被引用的输入键 */
function collectValueRefs(node: unknown, into: Set<string>): void {
  if (typeof node === 'string') {
    const whole = inputRefKey(node)
    if (whole) into.add(whole)
    for (const key of interpolatedInputKeys(node)) into.add(key)
    return
  }
  if (Array.isArray(node)) {
    for (const item of node) collectValueRefs(item, into)
    return
  }
  if (node && typeof node === 'object') {
    for (const value of Object.values(node)) collectValueRefs(value, into)
  }
}

function collectWhenRefs(expr: string | string[] | undefined, into: Set<string>): void {
  if (!expr) return
  const list = Array.isArray(expr) ? expr : [expr]
  for (const one of list) {
    for (const key of whenExprInputKeys(one)) into.add(key)
  }
}

/** 模板里所有被步骤与默认值引用到的输入键（不含代码直读部分） */
export function referencedInputKeys(tpl: Template): Set<string> {
  const keys = new Set<string>()
  for (const def of tpl.inputs) collectWhenRefs(def.visible_when, keys)
  for (const step of tpl.steps) {
    collectValueRefs(step.inputs, keys)
    collectValueRefs(step.params, keys)
    collectWhenRefs(step.when, keys)
    collectWhenRefs(step.when_any, keys)
    collectWhenRefs(step.gate?.when, keys)
    if (step.gate?.message) collectValueRefs(step.gate.message, keys)
  }
  collectValueRefs(tpl.defaults, keys)
  return keys
}

/**
 * 声明了却没有消费点的输入键（按声明顺序返回）：YAML 无引用点、且不在代码直读名单里。
 * 空数组 = 这份说明书的每一条都真的有人读。
 */
export function unconsumedInputKeys(tpl: Template): string[] {
  const referenced = referencedInputKeys(tpl)
  const direct = new Set<string>(CODE_READ_INPUT_KEYS)
  return tpl.inputs.filter((def) => !referenced.has(def.key) && !direct.has(def.key)).map((def) => def.key)
}
