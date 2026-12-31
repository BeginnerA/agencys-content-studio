/**
 * 「新建模板 → 示例模板」起始内容的回归判据（由 probe-web-logic 的「示例」分节调用，本身不是探针）。
 *
 * 要拦的改坏有两类，都不会在写的时候暴露：
 * - 示例是手写的 YAML，任何一处越过加载器的静态校验（条件步引用了没声明的输入、默认值落在候选项之外、
 *   步骤依赖指向下游），使用者点「创建」就被服务端一句 template_invalid 挡回来，而界面不会告诉他原因；
 * - 示例自己跑不起来：产物名占位指向没声明的输入，运行期抛「run.input 无键 x」；指令正文里的花括号
 *   不会被替换，模型只会看到占位本身——两种都等于把新手教进死路。
 * 判据全部喂真校验闸（与创建按钮背后同一个函数），不另写一套宽松校验。
 *
 * 装载手法沿用字典与显隐分节：探针把自己的 node:vm 装载函数传进来，被测模块本身零 import。
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT, type Checker } from './probe-lib'
import type { WebModuleLoader } from './web-dict-audit'
import type { TemplateValidation } from '../src/pipeline/loader'

interface SampleModule {
  sampleTemplateYaml(key: string): string
}

const SAMPLE_KEY = 'demo-sample'

/** 隔离目录里没有出厂模板文件，next 指向出厂模板时加载器只会告警；这条按环境噪声单独登记 */
const isNextNoise = (w: string): boolean => w.startsWith('next 引用的模板不存在')
/** 示例改用 params.prompt_inline 自带指令，正是为了不在保存时冒这条告警 */
const isPromptNoise = (w: string): boolean => w.includes('prompt_tpl')

export function makeSampleSection(
  check: Checker['check'],
  load: WebModuleLoader,
  validate: (text: string, key: string) => TemplateValidation,
): () => Promise<void> {
  return async () => {
    const mod = load<SampleModule>('lib/template-sample.ts')
    const yaml = mod.sampleTemplateYaml(SAMPLE_KEY)

    check(yaml.includes(`key: ${SAMPLE_KEY}`), '示例按传入的标识写 key 行，不是硬编码某一个模板名')
    check(mod.sampleTemplateYaml('other-key').includes('key: other-key'), '换标识再调用得到对应内容（两次调用互不残留）')

    const res = validate(yaml, SAMPLE_KEY)
    check(res.ok === true && res.errors.length === 0, `示例整份过加载器真校验闸、零错误（实际错误：${res.errors.join('；') || '无'}）`)
    check(res.warnings.filter(isPromptNoise).length === 0, '示例不含缺失的提示词引用（保存界面不会冒「引用缺失」角标）')
    check(
      res.warnings.filter((w) => !isNextNoise(w)).length === 0,
      `除 next 指向出厂模板这一条环境噪声外零告警（实际告警：${res.warnings.join('；') || '无'}）`,
    )

    const steps = res.template?.steps ?? []
    check(
      steps.some((s) => s.gate !== undefined) && steps.some((s) => s.when !== undefined) && steps.some((s) => s.batch !== undefined),
      '示例把人工闸、条件步、批量逐项三种写法都演过一遍（新手照抄的就是这三样）',
    )

    const kinds = new Set<string>((res.template?.inputs ?? []).map((d) => d.kind))
    const missingKinds = ['text', 'int', 'float', 'bool', 'select', 'multi_select', 'date', 'files'].filter((k) => !kinds.has(k))
    check(missingKinds.length === 0, `启动表单八种常用字段类型在示例里各有出处（缺：${missingKinds.join('、') || '无'}）`)
    check(
      (res.template?.inputs ?? []).some((d) => (d.visible_when ?? '').trim().length > 0),
      '示例演示了条件显隐（启动表单确实按 visible_when 过滤字段，不写进示例就没人知道有这功能）',
    )

    const declaredKeys = new Set((res.template?.inputs ?? []).map((d) => d.key))
    const danglingNames: string[] = []
    const bracesInPrompt: string[] = []
    for (const s of steps) {
      // 占位替换只发生在文件名这一路，取值基准是本次启动输入（模板声明的 inputs 键），不是步 inputs 的解析结果
      for (const m of String((s.params ?? {})['name_tpl'] ?? '').matchAll(/\{([\w-]+)(?::\d+d)?\}/g)) {
        if (!declaredKeys.has(m[1]!)) danglingNames.push(`${s.key}→{${m[1]}}`)
      }
      // 指令正文原样送模型：花括号不会被替换，写进示例就是教新手往提示词里留残缺占位
      for (const m of String((s.params ?? {})['prompt_inline'] ?? '').matchAll(/\{([\w-]+)(?::\d+d)?\}/g)) {
        bracesInPrompt.push(`${s.key}→{${m[1]}}`)
      }
    }
    check(
      steps.length > 0 && danglingNames.length === 0,
      `产物名占位的键都在声明的 inputs 里（运行期按启动输入取值，缺位直接抛错；悬空占位：${danglingNames.join('、') || '无'}）`,
    )
    check(
      steps.length > 0 && bracesInPrompt.length === 0,
      `指令正文不靠占位传值（prompt_inline 原样送模型，花括号不会被替换；出现处：${bracesInPrompt.join('、') || '无'}）`,
    )
    check(
      steps.some((s) => /\{[\w-]+(?::\d+d)?\}/.test(String((s.params ?? {})['name_tpl'] ?? ''))),
      '示例真演示过一次产物名占位（删到一处不剩，上面两条判据就只是空转）',
    )

    const nextKeys = [...yaml.matchAll(/^next:\s*\[([^\]]*)\]/gm)]
      .flatMap((m) => (m[1] ?? '').split(','))
      .map((s) => s.trim())
      .filter(Boolean)
    const missingNext = nextKeys.filter((k) => !existsSync(join(REPO_ROOT, 'workspace/templates', `${k}.yaml`)))
    check(
      nextKeys.length > 0 && missingNext.length === 0,
      `next 推荐的下游模板在出厂目录里真存在（缺失：${missingNext.join('、') || '无'}）`,
    )

    /* ---- 负例：证明上面的绿不是闸没看见，而是闸真的在管这份文本 ---- */

    const brokenSwitch = yaml.replace('key: with_images', 'key: with_images_renamed')
    check(brokenSwitch !== yaml, '负例夹具改到了开关字段的标识行（不是空改一遍原文再自我确认）')
    const brokenSwitchRes = validate(brokenSwitch, SAMPLE_KEY)
    check(
      brokenSwitchRes.ok === false && brokenSwitchRes.errors.some((e) => e.includes('with_images')),
      `被条件步与显隐引用的开关字段一改标识就判红（实际：${brokenSwitchRes.errors.join('；') || '零错误——静态引用校验失效'}）`,
    )

    const brokenDefault = yaml.replace('default: 插画', 'default: 水墨')
    check(brokenDefault !== yaml, '负例夹具改到了配图风格的默认值行')
    check(validate(brokenDefault, SAMPLE_KEY).ok === false, '默认值落在候选项之外即判红（示例里的候选项与默认值真被闸对着看）')
  }
}
