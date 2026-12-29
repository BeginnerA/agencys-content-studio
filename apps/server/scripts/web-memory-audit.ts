/**
 * 规划期项目记忆注入开关（两级链后）的界面判据（由 probe-web-logic 的「记忆开关」分节调用，本身不是探针）。
 *
 * 要拦的改坏：这个开关是「服务端读、界面写」的跨包内部键，两侧各写一份键名或各判一次真值时，
 * 界面会静默失效——项目设置合并规则是「键未出现=保留旧值、显式 null=删除键」，
 * 两级生效是「项目显式值 > 全局默认 > 内置默认」；于是三态若被实现错——
 * 「关闭」写成删键（会读成跟随全局）、或「跟随全局」写成 false（覆盖掉全局）——
 * 界面显示与规划请求各说各话，且没有任何报错。本分节把三态写侧、全局读侧与生效合成全部钉住。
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

interface SwitchDefaultsModule {
  AUTO_HEAL_GLOBAL_KEY: string
  MEMORY_CONTEXT_GLOBAL_KEY: string
  AUTO_HEAL_HARD_DEFAULT: boolean
  MEMORY_CONTEXT_HARD_DEFAULT: boolean
  switchModeOf: (value: unknown) => 'inherit' | 'on' | 'off'
  parseGlobalSwitchValue: (raw: unknown) => boolean | null
  resolveSwitchEffective: (mode: 'inherit' | 'on' | 'off', globalValue: boolean | null, hardDefault: boolean) => { enabled: boolean; source: 'default' | 'global' | 'project' }
  globalPutPayload: (loaded: boolean, mode: 'inherit' | 'on' | 'off') => undefined | null | { enabled: boolean }
}

const readWeb = (rel: string): string => readFileSync(join(REPO_ROOT, 'apps', 'web', 'src', rel), 'utf8')
const readServer = (rel: string): string => readFileSync(join(REPO_ROOT, 'apps', 'server', 'src', rel), 'utf8')

export function makeMemorySection(check: Checker['check'], load: WebModuleLoader): () => Promise<void> {
  return async () => {
    const mod = load<MemoryModule>('lib/memory-context.ts')
    const enabled = mod.readMemoryContextEnabled

    // 项目内部键的两值视图：与服务端单级读侧逐位一致——只有显式 false 才关停
    check(enabled(undefined) === true, 'settings 缺失 → 视图为开（该键的单级口径）')
    check(enabled({}) === true, '未登记该键 → 开（既有项目零变化）')
    check(enabled({ _auto_heal: true }) === true, '兄弟内部键不串档')
    check(enabled({ _memory_context: false }) === false, '显式 false → 关闭')
    check(enabled({ _memory_context: true }) === true, '显式 true → 开启')
    check(enabled({ _memory_context: null }) === true, 'null（清除键）→ 视图为开：删键=跟随全局，两级生效由 switch-defaults 合成')
    check(enabled({ _memory_context: 'false' }) === true, '脏值按服务端「严格 false 才关」放行，不额外解释字符串')

    // 两级链判定模块（界面侧真执行）：三态读、全局值解析、生效合成
    const sw = load<SwitchDefaultsModule>('lib/switch-defaults.ts')
    check(sw.switchModeOf(true) === 'on' && sw.switchModeOf(false) === 'off', '严格布尔才是显式值（开/关）')
    check(sw.switchModeOf(undefined) === 'inherit' && sw.switchModeOf(null) === 'inherit', '缺失与 null（删键）都是跟随，不是关闭')
    check(sw.switchModeOf('true') === 'inherit', '脏值不表态：按未显式设置向下继承')
    check(sw.parseGlobalSwitchValue({ enabled: false }) === false && sw.parseGlobalSwitchValue({ enabled: true }) === true, '全局值 { enabled } 布尔如实解析')
    check(sw.parseGlobalSwitchValue(undefined) === null && sw.parseGlobalSwitchValue({ enabled: 'x' }) === null && sw.parseGlobalSwitchValue([1]) === null, '全局缺失/损坏 → 未配置（落内置默认）')
    check(sw.AUTO_HEAL_HARD_DEFAULT === false && sw.MEMORY_CONTEXT_HARD_DEFAULT === true, '内置默认口径：自愈关、记忆开（与未配置全局前的现网行为一致）')
    // 优先级与未配置全局时的逐位一致（等价于旧的单级读侧）
    check(sw.resolveSwitchEffective('on', false, true).enabled === true && sw.resolveSwitchEffective('off', true, true).enabled === false, '项目显式值压过全局默认')
    check(sw.resolveSwitchEffective('inherit', true, false).enabled === true && sw.resolveSwitchEffective('inherit', false, true).enabled === false, '项目未覆盖时全局默认生效')
    check(sw.resolveSwitchEffective('inherit', null, true).enabled === true && sw.resolveSwitchEffective('inherit', null, false).enabled === false && sw.resolveSwitchEffective('inherit', null, true).source === 'default', '全局也未配置时落内置默认：与旧单级读侧逐位一致')
    check(sw.resolveSwitchEffective('on', null, false).source === 'project' && sw.resolveSwitchEffective('inherit', true, false).source === 'global', '生效来源如实回报（供界面标注）')

    // 全局卡提交判定（真执行）：读失败必须拦，绝不允许把「未回填」写成 null 抹掉真实配置
    check(sw.globalPutPayload(false, 'inherit') === undefined && sw.globalPutPayload(false, 'on') === undefined && sw.globalPutPayload(false, 'off') === undefined, '读取未成功时任何档位都不出载荷（提交被拦截，不落 null）')
    check(sw.globalPutPayload(true, 'inherit') === null, '读取成功后跟随内置默认才写 null（清除全局键）')
    const payloadOn = sw.globalPutPayload(true, 'on')
    const payloadOff = sw.globalPutPayload(true, 'off')
    check(!!payloadOn && payloadOn.enabled === true && !!payloadOff && payloadOff.enabled === false, '读取成功后开/关写严格 { enabled }')

    const serverSettings = lexSource(readServer(join('services', 'project-settings.ts'))).code
    const serverKey = /export const MEMORY_CONTEXT_SETTING_KEY = '([^']+)'/.exec(serverSettings)?.[1]
    check(!!serverKey && mod.MEMORY_CONTEXT_SETTING_KEY === serverKey, `界面键名与服务端声明同值（web=${mod.MEMORY_CONTEXT_SETTING_KEY} / server=${serverKey ?? '未取到'}）`)
    check(/SETTINGS_UI_KEYS[^;]*MEMORY_CONTEXT_SETTING_KEY/.test(serverSettings), '该键已登记进界面写权清单（陈旧缓存回写不会冲掉开关）')
    check(/TOP_LEVEL_VALIDATORS[\s\S]{0,400}\[MEMORY_CONTEXT_SETTING_KEY\]:\s*boolField\(/.test(serverSettings), '该键过顶层开关白名单闸（写进非布尔值会被拒，不留未登记键缝隙）')

    // 跨包对账：全局键名与内置默认在服务端策略模块单点声明，界面侧同值（各文件不得另贴字面量）
    const serverSwitchRaw = readServer(join('services', 'switch-defaults.ts'))
    const serverSwitch = lexSource(serverSwitchRaw).code
    const serverAutoGlobal = /export const AUTO_HEAL_GLOBAL_KEY = '([^']+)'/.exec(serverSwitch)?.[1]
    const serverMemGlobal = /export const MEMORY_CONTEXT_GLOBAL_KEY = '([^']+)'/.exec(serverSwitch)?.[1]
    check(!!serverAutoGlobal && sw.AUTO_HEAL_GLOBAL_KEY === serverAutoGlobal, `自愈全局键名跨包同值（web=${sw.AUTO_HEAL_GLOBAL_KEY} / server=${serverAutoGlobal ?? '未取到'}）`)
    check(!!serverMemGlobal && sw.MEMORY_CONTEXT_GLOBAL_KEY === serverMemGlobal, `记忆全局键名跨包同值（web=${sw.MEMORY_CONTEXT_GLOBAL_KEY} / server=${serverMemGlobal ?? '未取到'}）`)
    check(!sw.AUTO_HEAL_GLOBAL_KEY.startsWith('_') && !sw.MEMORY_CONTEXT_GLOBAL_KEY.startsWith('_'), '全局键名不带下划线前缀（前缀是项目内部键专用记号）')
    check(/export const AUTO_HEAL_HARD_DEFAULT = false/.test(serverSwitch) && /export const MEMORY_CONTEXT_HARD_DEFAULT = true/.test(serverSwitch), '服务端策略模块单点声明两枚内置默认')

    const panelRaw = readWeb(join('views', 'project-settings', 'CreationPanel.vue'))
    const panel = lexSource(panelRaw).code
    check(panel.includes("from '../../lib/memory-context'"), '创作面板从共用模块取键名与判定（不在组件里另写一份）')
    check(panel.includes("from '../../lib/switch-defaults'"), '创作面板的两级判定取自共用模块（不在组件里另写优先级）')
    check(!panel.includes('_memory_context'), '创作面板不再出现裸键名（键名只在一处声明）')
    // 断言与引号/换行排版无关：格式化器把单行赋值拆成多行时判据不得随之失效
    check(/if \(memoryMode\.value === 'inherit'\)\s*settings\[MEMORY_CONTEXT_SETTING_KEY\]\s*=\s*null/.test(panel), '跟随全局＝写显式 null 清键（复用服务端合并语义，不是漏传）')
    check(/else\s+settings\[MEMORY_CONTEXT_SETTING_KEY\]\s*=\s*memoryMode\.value === 'on'/.test(panel), '开/关落严格布尔：关闭态写成 false，不是删键')
    // 接线判据落在模板面上（词法视图只留脚本，模板里的点击绑定要按原文取）
    check(/@click="saveMemoryContext"/.test(panelRaw), '界面上有真实可点的保存入口（写了函数没接线同样判红）')
    check(/v-model="memoryMode"/.test(panelRaw) && /role="radiogroup"/.test(panelRaw), '开关以成组单选呈现（与同区另两张卡同一契约）')
    check((panelRaw.match(/value="inherit"/g) ?? []).length >= 2, '自愈与记忆两张卡都提供「跟随全局」档（三态而不是两态）')

    // 全局默认卡（系统设置「创作」标签）：走真实 settings 端点写全局层，且不许出现裸键名
    const cardRaw = readWeb(join('views', 'system-settings', 'CreationDefaults.vue'))
    const card = lexSource(cardRaw).code
    check(card.includes("from '../../lib/switch-defaults'"), '全局卡的两级判定取自共用模块（键名与解析不在组件里另写）')
    check(!card.includes("'auto_heal'") && !card.includes("'memory_context'"), '全局卡不出现裸全局键名（键名只在共用模块声明）')
    // 载荷判定收口在共用模块（组件不得另写三态表达式），组件层只接线：拦截分支+失败回填+重读入口
    check(/const payload = globalPutPayload\(loaded\.value, mode\)/.test(card), '全局卡提交载荷取自共用判定（不在组件里另写三态）')
    check(/if \(payload === undefined\)/.test(card), '全局卡保存入口真检拦截分支（未读取成功直接返回，不发 PUT）')
    check(/settingsApi\.put\(\s*key,\s*payload\s*\)/.test(card), '拦截放行后走真实 settings PUT 端点写全局层')
    check(/catch[\s\S]{0,300}loaded\.value\s*=\s*false[\s\S]{0,120}loadErr\.value\s*=/.test(card), '读取失败置失败态并留错误原文（不许静默吞成可提交视图）')
    check(/loaded\.value\s*=\s*true/.test(card), '读取成功才放开可提交态')
    check(/v-else-if="loadErr"/.test(cardRaw) && /@click="load"/.test(cardRaw), '失败态在卡体之前呈现且带真实重读入口（错误面前不渲染可提交表单）')
    check((cardRaw.match(/将转为失败自动重投/g) ?? []).length >= 1 && /旧版界面的「关闭」不落任何配置留痕/.test(cardRaw), '自愈全局卡如实标注旧「关闭」无留痕的计费翻转面（老项目开全局即静默转重投）')
    check(/save\(\s*AUTO_HEAL_GLOBAL_KEY/.test(card) && /save\(\s*MEMORY_CONTEXT_GLOBAL_KEY/.test(card), '两张全局卡各自接真实保存出口')
    check(/开启即真实计费/.test(cardRaw) || /重投照常计费/.test(cardRaw), '自愈全局卡带资金后果提示（开启即自动重投=真实计费）')

    // 可达性判据：卡片必须挂在用户点得到的入口后面（v-if 激活渲染而不是藏进死分支）
    const sysIndex = readWeb(join('views', 'system-settings', 'index.vue'))
    check(sysIndex.includes("import CreationDefaults from './CreationDefaults.vue'"), '系统设置页真实引入全局卡组件')
    check(/v-if="activeTab === 'creation'"[\s\S]{0,4000}<CreationDefaults\s*\/>/.test(sysIndex), '全局卡渲染在「创作」标签的 v-if 容器内（激活即挂载，非 display:none 死分支）')
    check(/key: 'creation'/.test(sysIndex) && /@click="activeTab = t\.key"/.test(sysIndex), '「创作」标签在标签清单里且点击即切换（入口真实可达）')
    // 创作面板随「配置项迁到独立设置页」搬出项目详情页，可达性判据跟着搬到新载体上，强度不降
    const projSettingsRaw = readWeb(join('views', 'project-settings', 'index.vue'))
    const projSettings = lexSource(projSettingsRaw).code
    check(projSettings.includes("import CreationPanel from './CreationPanel.vue'"), '项目设置页真实引入创作面板')
    check(/<template v-else>[\s\S]{0,1600}<CreationPanel :project-id="projectId" \/>/.test(projSettingsRaw), '创作面板随项目数据加载完成即渲染（挂在 loading 的 else 分支，无额外隐藏门）')
    check(/<h2>创作开关<\/h2>[\s\S]{0,400}<CreationPanel :project-id="projectId" \/>/.test(projSettingsRaw), '创作面板落在「创作开关」小节标题下（页内定位可达）')
    const routerSrc = readWeb('router.ts')
    check(/name: 'project-settings'/.test(routerSrc) && routerSrc.includes('./views/project-settings/index.vue'), '设置页有真实路由且组件指向该页（面板挂在可直达的地址上）')
    const projIndexRaw = readWeb(join('views', 'project-detail', 'index.vue'))
    check(projIndexRaw.includes("id: 'settings'") && projIndexRaw.includes('/projects/${projectId}/settings'), '项目总览页留了进设置页的真实入口（不是只挂路由等人手输地址）')

    // 真出口对账：界面写的键最终落到哪个端点（判据必须与 lib/api 与服务端路由同值）
    const apiInsights = lexSource(readWeb(join('lib', 'api', 'insights.ts'))).code
    check(/settingsApi[\s\S]{0,400}`\/api\/v1\/settings\/\$\{encodeURIComponent\(key\)\}`/.test(apiInsights), 'settingsApi.put 真实出口是 PUT /api/v1/settings/:key（全局卡写的就是它）')
    const apiProjects = lexSource(readWeb(join('lib', 'api', 'projects.ts'))).code
    check(/update:[\s\S]{0,600}`\/api\/v1\/projects\/\$\{id\}`/.test(apiProjects), 'projectApi.update 真实出口是 PATCH /api/v1/projects/:id（项目三态写的就是它）')
    // 面板内项目编号取自 props，判据接受 projectId 与 props.projectId 两种写法（改名不改链路）
    check(/if \(busy\.value\) return[\s\S]{0,500}await projectApi\.detail\((?:props\.)?projectId\)[\s\S]{0,500}await projectApi\.update\((?:props\.)?projectId, \{ settings \}\)/.test(panel), '创作面板保存链完整：读回→合并→PATCH（不是本地自嗨）')
  }
}
