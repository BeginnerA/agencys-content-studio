/**
 * 规划期项目记忆注入开关的界面判据（由 probe-web-logic 的「记忆开关」分节调用，本身不是探针）。
 *
 * 要拦的改坏：这个开关是「服务端读、界面写」的跨包内部键，两侧各写一份键名或各判一次真值时，
 * 界面会静默失效——项目设置合并规则是「键未出现=保留旧值、显式 null=删除键」，
 * 而注入读侧只在值严格等于 false 时关停；于是「关掉」若被实现成删键或漏传，
 * 界面显示已关、规划请求照样带上项目记忆，且没有任何报错。
 *
 * 加载手法沿用字典分节：探针把自己的 node:vm 装载函数传进来。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT } from './probe-lib'
import type { Checker } from './probe-lib'
import type { WebModuleLoader } from './web-dict-audit'
import { lexSource } from './lex-source'

interface MemoryModule {
  MEMORY_CONTEXT_SETTING_KEY: string
  readMemoryContextEnabled: (settings: Record<string, unknown> | null | undefined) => boolean
}

const readWeb = (rel: string): string => readFileSync(join(REPO_ROOT, 'apps', 'web', 'src', rel), 'utf8')
const readServer = (rel: string): string => readFileSync(join(REPO_ROOT, 'apps', 'server', 'src', rel), 'utf8')

export function makeMemorySection(check: Checker['check'], load: WebModuleLoader): () => Promise<void> {
  return async () => {
    const mod = load<MemoryModule>('lib/memory-context.ts')
    const enabled = mod.readMemoryContextEnabled

    // 真值口径必须与服务端注入读侧逐位一致：只有显式 false 才关停
    check(enabled(undefined) === true, 'settings 缺失 → 视为开启（与服务端「未设即注入」同源）')
    check(enabled({}) === true, '未登记该键 → 开启（既有项目零变化）')
    check(enabled({ _auto_heal: true }) === true, '兄弟内部键不串档')
    check(enabled({ _memory_context: false }) === false, '显式 false → 关闭')
    check(enabled({ _memory_context: true }) === true, '显式 true → 开启')
    check(enabled({ _memory_context: null }) === true, 'null（清除键）→ 开启：删键不等于关停，界面不许用 null 表达关闭')
    check(enabled({ _memory_context: 'false' }) === true, '脏值按服务端「严格 false 才关」放行，不额外解释字符串')

    const serverSettings = lexSource(readServer(join('services', 'project-settings.ts'))).code
    const serverKey = /export const MEMORY_CONTEXT_SETTING_KEY = '([^']+)'/.exec(serverSettings)?.[1]
    check(!!serverKey && mod.MEMORY_CONTEXT_SETTING_KEY === serverKey, `界面键名与服务端声明同值（web=${mod.MEMORY_CONTEXT_SETTING_KEY} / server=${serverKey ?? '未取到'}）`)
    check(/SETTINGS_UI_KEYS[^;]*MEMORY_CONTEXT_SETTING_KEY/.test(serverSettings), '该键已登记进界面写权清单（陈旧缓存回写不会冲掉开关）')
    check(/TOP_LEVEL_VALIDATORS[\s\S]{0,400}\[MEMORY_CONTEXT_SETTING_KEY\]:\s*boolField\(/.test(serverSettings), '该键过顶层开关白名单闸（写进非布尔值会被拒，不留未登记键缝隙）')

    const panelRaw = readWeb(join('views', 'project-detail', 'CreationPanel.vue'))
    const panel = lexSource(panelRaw).code
    check(panel.includes("from '../../lib/memory-context'"), '创作面板从共用模块取键名与判定（不在组件里另写一份）')
    check(!panel.includes('_memory_context'), '创作面板不再出现裸键名（键名只在一处声明）')
    check(/settings\[MEMORY_CONTEXT_SETTING_KEY\] = memoryMode\.value === 'on'/.test(panel), '开关值直接落布尔表达式：关闭态写成 false，不是漏传或另算一份')
    check(!/settings\[MEMORY_CONTEXT_SETTING_KEY\]\s*=[^;\n]*\bnull\b/.test(panel), '保存表达式里不出现 null（null 会删键，读侧把删键当默认开启）')
    check(!/delete\s+settings\[MEMORY_CONTEXT_SETTING_KEY\]/.test(panel), '不用 delete 删键关掉（同样会被读侧当成默认开启）')
    // 接线判据落在模板面上（词法视图只留脚本，模板里的点击绑定要按原文取）
    check(/@click="saveMemoryContext"/.test(panelRaw), '界面上有真实可点的保存入口（写了函数没接线同样判红）')
    check(/v-model="memoryMode"/.test(panelRaw) && /role="radiogroup"/.test(panelRaw), '开关以成组单选呈现（与同区另两张卡同一契约）')
  }
}
