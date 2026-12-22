/**
 * 流水线画布全景项目路由门禁（不触库、不出网）：
 * 全景项目由 URL 的 project 查询参数单一驱动，避免旧项目数据残留与重复拉取。
 *
 * 断言：
 * - 真 import 纯函数，核对缺失/有效/非规范/非数字/不在册/非单值六分支的回落结果与提示原因；
 * - 全景项目源取 route.query.project，不存在与查询参数平行的局部项目 ref；
 * - 选择器与切页深链均经路由 replace，项目归一参数写回查询串；
 * - 非法参数回落先清旧数据再 replace，项目册未就绪与无目标项目分支同样清旧数据；
 * - 首次进入的强制刷新只限 !wasOv 路径，其余进入路径共用 overviewSyncedPid 守卫，切换分支重置保留。
 *
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, runSections, REPO_ROOT } from './probe-lib'

const { cleanup } = isolatedEnv('canvas-overview')
const { createLogger } = await import('../src/logger')
const log = createLogger('probe-canvas-overview')
const checker = makeChecker(log)
const check = checker.check

const CANVAS = join(REPO_ROOT, 'apps', 'web', 'src', 'views', 'canvas', 'index.vue')

await runSections({
  log,
  title: 'CANVAS-OVERVIEW',
  checker,
  cleanup,
  sections: ['behavior', 'structure'],
  runners: {
    behavior: async () => {
      const { resolveOverviewProject } = await import('../../web/src/views/canvas/overview-target')
      const list = [{ id: 80 }, { id: 86 }, { id: 104 }] as unknown as Parameters<typeof resolveOverviewProject>[1]
      const rows = [
        { name: '缺省', raw: undefined as unknown, id: 80, needsNormalize: false, rawText: '', reason: '' },
        { name: '有效', raw: '86', id: 86, needsNormalize: false, rawText: '86', reason: '' },
        { name: '非规范', raw: '086', id: 86, needsNormalize: true, rawText: '086', reason: '格式未归一' },
        { name: '非数字', raw: 'abc', id: 80, needsNormalize: true, rawText: 'abc', reason: '非数字' },
        { name: '不在册', raw: '999', id: 80, needsNormalize: true, rawText: '999', reason: '不在项目列表' },
        { name: '非单值', raw: ['80'] as unknown, id: 80, needsNormalize: true, rawText: '', reason: '参数非单值' },
      ]
      const got = rows.map((r) => ({ ...r, got: resolveOverviewProject(r.raw, list) }))
      const tableOk = got.every((r) => r.got.id === r.id && r.got.needsNormalize === r.needsNormalize && r.got.rawText === r.rawText)
      check(tableOk, `真调用六分支回落表一致（${got.map((r) => `${r.name}:${r.got.id}/${r.got.needsNormalize}/${JSON.stringify(r.got.rawText)}`).join(' | ')}）`)

      const reasonOk = got.every((r) => r.got.reason === r.reason)
      check(reasonOk, `真调用六分支提示原因可区分（${got.map((r) => `${r.name}:${r.got.reason || '空'}`).join(' | ')}）`)
    },
    structure: async () => {
      const src = readFileSync(CANVAS, 'utf8')

      const querySourceOk = src.includes("from './overview-target'") && src.includes('resolveOverviewProject(route.query.project, projects.value).id') && !/\bconst\s+projectId\s*=\s*ref\s*</.test(src) && /tab\.value\s*===\s*'overview'\s*\?\s*overviewProjectId\.value/.test(src)
      check(querySourceOk, '全景项目以 route.query.project 为单一真源且无平行局部 ref')

      const selectorRouteOk = /router\.replace\(\{\s*query:\s*\{\s*overview:\s*'1',\s*project:\s*String\(id\)/.test(src) && /watch\(\(\)\s*=>\s*route\.query,\s*syncFromQuery\)/.test(src) && /query:\s*\{\s*overview:\s*'1',[\s\S]{0,160}?project:\s*String\(pid\)/.test(src)
      check(selectorRouteOk, '选择器与切页深链均经路由 replace 写回 overview+project')

      const normalizeBlock = /if \(res\.needsNormalize\) \{[\s\S]*?void router\.replace\(\{ query \}\)/.exec(src)?.[0] ?? ''
      const normalizeClearsFirst = normalizeBlock.includes('overviewSyncedPid = undefined') && normalizeBlock.includes('overview.value = null') && normalizeBlock.indexOf('overview.value = null') < normalizeBlock.indexOf('console.warn')
      const blankGuardOk = /if \(!projectsLoaded\.value\) \{[\s\S]{0,260}?overview\.value = null[\s\S]{0,80}?return/.test(src) && /if \(res\.id == null\) \{[\s\S]{0,160}?overview\.value = null/.test(src)
      check(normalizeClearsFirst && blankGuardOk, '非法参数回落与未就绪/无目标分支都在 replace 前同步清旧项目数据')

      const resets = (src.match(/overviewSyncedPid = undefined/g) ?? []).length
      const guardPathsOk = src.includes('function syncOverviewTarget(force: boolean): void') && src.includes('if (force || overviewSyncedPid !== res.id) {') && /const wasOv = tab\.value === 'overview'[\s\S]{0,260}?syncOverviewTarget\(!wasOv\)/.test(src) && /if \(tab\.value === 'overview'\) syncOverviewTarget\(false\)/.test(src) && !/syncOverviewTarget\(\s*true\s*\)/.test(src) && resets >= 4
      check(guardPathsOk, `强制刷新只限真实首次进入，其余路径共用 overviewSyncedPid 守卫（分支重置 ${resets} 处保留）`)
    },
  },
})
