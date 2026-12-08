/**
 * 轻量词法扫描（共享模块，无副作用）：把 TypeScript 源码切成「代码视图 + 字符串 token 清单」。
 *
 * 为什么需要它：按正则删注释会同时误伤两类文本——字符串里长得像注释的片段（`'//x'`）被抹掉，
 * 注释里长得像代码的片段（文档串引用旧写法）被当成现役代码。前者让行号漂移、后者让门禁误报，
 * 所以判定前先过这里拿 code 视图，行号与换行位置保持不变。
 *
 * 消费方四个探针，各自要的正面不同：
 * - probe-arch.ts：依赖方向 / 注册点 / 清理范围等结构规则（用 code 视图）；
 * - probes/arch/gate-assembly.ts：假通过判定只看代码行（用 code 视图）；
 * - probe-budget-alerts.ts：用量表写入点与检阈调用点盘点（code 视图抓 insert(表对象)，
 *   strings 清单抓直接写表名的 SQL 形态）；
 * - probe-web-logic.ts：前端模块依赖面白名单扫描（用 code 视图，桩化未声明的 import）。
 * 探针入口自带顶层 void main() 副作用，不可被复用，故共享件只能住在本文件。
 */

/** 字符串字面量 token：start = 开引号在源文件中的偏移（用于换算真实行号），content = 引号内原文 */
export interface StringToken { start: number; content: string }

/** 出现在这些关键字之后的 `/` 是正则字面量开头，而不是除号 */
export const REGEX_PREFIX_KEYWORDS = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'case', 'do', 'else', 'yield', 'await', 'void', 'delete', 'throw', 'new'])

/**
 * 轻量词法扫描（非完整 parser，只区分代码 / 注释 / 字符串 / 模板字符串 / 正则字面量）：
 * - 注释在返回的 code 视图里原位替换为空格（保留换行），注释文本不参与匹配、行号不漂移；
 * - 字符串与模板字符串整体提取为 token，字符串内部嵌套的引号不会被误当作新的字符串边界；
 * - 正则字面量整体跳过（按前一显著字符区分正则与除号），正则里的引号不会破坏字符串边界；
 * - 模板字符串的 ${} 插值按花括号深度回到代码态处理，支持嵌套模板。
 * code 视图与源文件等长、换行位置一致，token.start 可直接换算源文件行号。
 */
export function lexSource(src: string): { code: string; strings: StringToken[] } {
  const out = src.split('')
  const strings: StringToken[] = []
  type Mode = 'code' | 'line-comment' | 'block-comment' | 'sq' | 'dq' | 'tpl' | 'regex'
  let mode: Mode = 'code'
  let tokenStart = 0
  let prev = '' // 代码态最后一个显著字符；'x' 代表「刚结束一个字面量」（其后只能是除号）
  const tplBraces: number[] = [] // 模板字符串 ${} 插值的花括号深度栈
  let inClass = false // 正则 [...] 字符类内部（类内的 / 不结束正则）
  const blank = (i: number): void => {
    if (src[i] !== '\n' && src[i] !== '\r') out[i] = ' '
  }
  // 前一显著字符是表达式前缀（或行首/关键字）时，`/` 开启正则；否则视为除号
  const regexAllowed = (i: number): boolean => {
    if (prev === '') return true
    if (/[=(,:[!&|?{};+\-*%<>~^]/.test(prev)) return true
    let j = i - 1
    while (j >= 0 && /\s/.test(out[j]!)) j--
    const end = j + 1
    while (j >= 0 && /[A-Za-z0-9_$]/.test(out[j]!)) j--
    return REGEX_PREFIX_KEYWORDS.has(out.slice(j + 1, end).join(''))
  }
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!
    const next = src[i + 1]
    switch (mode) {
      case 'line-comment':
        blank(i)
        if (c === '\n') mode = 'code'
        break
      case 'block-comment':
        blank(i)
        if (c === '*' && next === '/') { blank(i + 1); i++; mode = 'code' }
        break
      case 'sq':
      case 'dq': {
        const q = mode === 'sq' ? "'" : '"'
        if (c === '\\') { i++; break } // 转义：下一字符原样保留
        if (c === q || c === '\n') {
          // 闭引号正常结束；遇换行视为未终结字符串，就地结算（换行保留在代码视图）
          strings.push({ start: tokenStart, content: src.slice(tokenStart + 1, i) })
          mode = 'code'
          prev = 'x'
        }
        break
      }
      case 'tpl':
        if (c === '\\') { i++; break }
        if (c === '`') {
          strings.push({ start: tokenStart, content: src.slice(tokenStart + 1, i) })
          mode = 'code'
          prev = 'x'
        } else if (c === '$' && next === '{') {
          tplBraces.push(0)
          i++
          mode = 'code'
          prev = '{'
        }
        break
      case 'regex':
        if (c === '\\') { i++; break }
        if (c === '[') inClass = true
        else if (c === ']') inClass = false
        else if (c === '/' && !inClass) {
          while (i + 1 < src.length && /[a-z]/.test(src[i + 1]!)) i++ // 跳过 g/i/m 等标志位
          mode = 'code'
          prev = 'x'
        } else if (c === '\n') mode = 'code' // 未终结正则（合法代码不会出现）：按除号退场
        break
      case 'code':
        if (c === '/' && next === '/') { blank(i); blank(i + 1); i++; mode = 'line-comment'; break }
        if (c === '/' && next === '*') { blank(i); blank(i + 1); i++; mode = 'block-comment'; break }
        if (c === '/' && regexAllowed(i)) { mode = 'regex'; inClass = false; break }
        if (c === "'" || c === '"') { tokenStart = i; mode = c === "'" ? 'sq' : 'dq'; break }
        if (c === '`') { tokenStart = i; mode = 'tpl'; break }
        if (tplBraces.length > 0) {
          const top = tplBraces.length - 1
          if (c === '{') tplBraces[top] = tplBraces[top]! + 1
          else if (c === '}') {
            if (tplBraces[top] === 0) { tplBraces.pop(); mode = 'tpl'; break } // 插值结束，回到模板态
            tplBraces[top] = tplBraces[top]! - 1
          }
        }
        if (!/\s/.test(c)) prev = c
        break
    }
  }
  return { code: out.join(''), strings }
}
