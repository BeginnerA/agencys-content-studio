/**
 * 已退场轻松创作模板名单探针（零付费、离线、隔离空工作区）。
 *
 * 覆盖行为：
 *   - 永久退场名单对三个历史模板键返回真，对未知键返回假；
 *   - 对话专用模板判定在模板 YAML 已不在磁盘时仍对三个退场键返回真（退场名单不读盘）；
 *   - 非退场的普通模板键在无 YAML 环境下返回假；
 *   - 模板来源归类在无 YAML 环境下仍把三个退场键归为对话内部（不因缺文件漂成自定义）；
 *   - 判定实现中退场名单分支排在 YAML 标记读取之前（短路顺序钉住，防止删 YAML 后先读盘炸）；
 *   - 临时工作区拷入真实模板集后，全量逐键满足：对话专用判定 === YAML 顶层 visibility 标记。
 *
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT, isolatedEnv, makeChecker, runSections } from './probe-lib'

const { tmp, cleanup } = isolatedEnv('retired-easy')

const MODULE_PATH = join(REPO_ROOT, 'apps', 'server', 'src', 'services', 'creation-chat', 'retired-easy-templates.ts')
const REAL_TEMPLATES_DIR = join(REPO_ROOT, 'workspace', 'templates')

async function main(): Promise<void> {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-retired-easy-templates')
  const checker = makeChecker(log)
  const { check } = checker
  const { RETIRED_EASY_TEMPLATE_KEYS, isCreationTemplate, isRetiredEasyTemplate } = await import('../src/services/creation-chat/retired-easy-templates')
  const { templateOrigin } = await import('../src/pipeline/builtin-assets')
  const { invalidateTemplate, listTemplates, templateFlags } = await import('../src/pipeline/loader')

  const run = async (): Promise<void> => {
    const keys = ['easy-video', 'easy-dialogue', 'easy-video-review'] as const
    check(RETIRED_EASY_TEMPLATE_KEYS.length === keys.length && keys.every((k, i) => RETIRED_EASY_TEMPLATE_KEYS[i] === k), `退场名单恰为三键且顺序稳定（实际 ${RETIRED_EASY_TEMPLATE_KEYS.join('、')}）`)
    for (const key of keys) {
      check(isRetiredEasyTemplate(key), `退场名单识别历史键 ${key}`)
      check(isCreationTemplate(key), `无模板 YAML 时对话专用判定仍识别退场键 ${key}`)
      check(templateOrigin(key) === 'conversation', `无模板 YAML 时退场键 ${key} 的来源归类仍为对话内部`)
    }
    check(!isRetiredEasyTemplate('quick-video'), '退场名单不误判普通模板键')
    check(!isRetiredEasyTemplate('easy-video-unknown'), '退场名单不按前缀误判未知键')
    check(!isCreationTemplate('quick-video'), '无模板 YAML 时普通模板键不被判为对话专用')

    const source = readFileSync(MODULE_PATH, 'utf8')
    const body = /export function isCreationTemplate\(key: string\): boolean \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? ''
    const retiredAt = body.indexOf('isRetiredEasyTemplate(key)')
    const flagsAt = body.indexOf('templateFlags(')
    check(retiredAt >= 0 && flagsAt > retiredAt, '对话专用判定先查退场名单、后读 YAML 标记（短路顺序已钉住）')

    // 全量逐键对账：把真实模板文件只读拷入隔离工作区（不写真实 workspace），清缓存后走 listTemplates 全量扫描。
    const isolatedTemplatesDir = join(tmp, 'workspace', 'templates')
    mkdirSync(isolatedTemplatesDir, { recursive: true })
    for (const name of readdirSync(REAL_TEMPLATES_DIR)) {
      if (!/\.ya?ml$/i.test(name)) continue
      writeFileSync(join(isolatedTemplatesDir, name), readFileSync(join(REAL_TEMPLATES_DIR, name)))
    }
    invalidateTemplate()
    const metas = listTemplates()
    check(metas.length > 0, `真实模板集拷贝后 listTemplates 非空（实际 ${metas.length} 份）`)
    for (const meta of metas) {
      check(isCreationTemplate(meta.key) === templateFlags(meta.key).conversationOnly, `对话专用判定与 YAML 标记逐键一致：${meta.key}`)
    }
  }

  await runSections({
    log,
    title: 'RETIRED-EASY-TEMPLATES',
    checker,
    cleanup,
    sections: ['retired-easy-templates'],
    runners: { 'retired-easy-templates': run },
  })
}

void main()
