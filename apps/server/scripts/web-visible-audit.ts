/**
 * 模板输入的「条件显隐」判据（由 probe-web-logic 的「可见性」分节调用，本身不是探针）。
 *
 * 与服务端 validateRunInput 共用同一条 input.* 表达式语法：
 * 页面藏了哪个字段、提交时跳过哪条必填，必须和服务端剔除哪个键是同一套判定，
 * 否则会出现「页面不让填、提交却说必填」或「页面藏了、值却漏进运行」。
 *
 * 加载手法沿用字典分节：探针把自己的 node:vm 装载函数传进来，模块本身零 import。
 */
import type { Checker } from './probe-lib'
import type { WebModuleLoader } from './web-dict-audit'

interface VisibleModule {
  inputVisible(def: { key: string; visible_when?: string }, values: Record<string, unknown>): boolean
}

export function makeVisibleSection(check: Checker['check'], load: WebModuleLoader): () => Promise<void> {
  return async () => {
    const mod = load<VisibleModule>('lib/template-visible.ts')
    const visible = mod.inputVisible

    check(visible({ key: 'a' }, {}) === true, '未声明 visible_when → 可见（既有模板零变化）')
    check(visible({ key: 'a', visible_when: 'input.mode == manual' }, { mode: 'manual' }) === true, '== 命中 → 可见')
    check(visible({ key: 'a', visible_when: 'input.mode == manual' }, { mode: 'auto' }) === false, '== 不命中 → 隐藏')
    check(visible({ key: 'a', visible_when: 'input.mode != manual' }, { mode: 'auto' }) === true, '!= 取反')

    check(visible({ key: 'a', visible_when: 'input.match exists' }, { match: '意甲 A vs B' }) === true, 'exists：有值 → 可见')
    check(visible({ key: 'a', visible_when: 'input.match exists' }, { match: '' }) === false, 'exists：空串视为空（与服务端严格口径一致，不 trim）')
    check(visible({ key: 'a', visible_when: 'input.match exists' }, { match: '  ' }) === true, 'exists：纯空白串仍算存在（与服务端同口径）')
    check(visible({ key: 'a', visible_when: 'input.files exists' }, { files: [] }) === false, 'exists：空数组视为空')
    check(visible({ key: 'a', visible_when: 'input.match empty' }, {}) === true, 'empty：缺键 → 可见')

    check(visible({ key: 'a', visible_when: 'input.ep == 3' }, { ep: 3 }) === true, '数值字面量按严格相等命中')
    check(visible({ key: 'a', visible_when: 'input.ep == 3' }, { ep: '3' }) === false, '字符串 "3" 不等于数值 3（与服务端一致）')

    check(visible({ key: 'a', visible_when: 'true' }, {}) === true, '字面 true → 可见')
    check(visible({ key: 'a', visible_when: 'false' }, {}) === false, '字面 false → 隐藏')

    // 加载器已拒绝坏表达式；万一绕过，页面按可见渲染（fail-open），不整表消失
    check(visible({ key: 'a', visible_when: 'steps.s1.count == 1' }, {}) === true, '无法识别的表达式 → 按可见兜底')
  }
}