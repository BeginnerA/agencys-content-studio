/**
 * 端点契约与探针覆盖台账探针 —— 手动执行：
 *   cd apps/server && npx tsx scripts/probe-endpoints-contract.ts [--section=inventory|read|writes]
 *
 * 验的东西（对应「裸奔端点盘点与覆盖」）：
 *   - inventory：把 src/routes 全部 method+path 声明扫成台账面，再用词法扫描出的字符串 token
 *     去认 scripts 下探针实际请求过哪些端点，产出「无探针引用」清单，并把余量钉成基线；
 *     台账自证 covered + gap === declared，新增未覆盖端点会让基线判红。
 *   - read：高风险读面（统计总览/资产·角色·项目列表/发布登记/配置面）走真实 HTTP 产品路径，
 *     断言 200 + 关键字段存在与类型 + 配置面不回显明文密钥。
 *   - writes：写端点只用「不存在 id」形态验其拒绝路径，并前后对账列表长度证明零落库。
 *
 * 隔离策略：isolatedEnv('endpoints-contract') 一次性临时库 + 模板/提示词目录 bridge；
 * 夹具一律经产品写咽喉（POST /projects、/entities、/projects/:id/imports、/publications、
 * /vendor-credentials、/api-configs）生成，不直插 DB。零真实网络（app.request 内存 HTTP）。
 *
 * 台账基线口径：声明面按「方法 + 以 / 开头的路径字面量」计，同文件内 `const` 字面量前缀可静态还原；
 * 请求面只认字符串 token（注释里的端点名不计为覆盖），方法按调用上下文（显式 'POST' 实参、
 * method 初始化字段、post/put/del 型助手名）判定，缺省按 GET。
 * 引号形态不参与判定：单引号、双引号、模板字面量一律同等计入声明面与覆盖面——否则一次格式化
 * （prettier 默认双引号）就会把已覆盖端点掉回余量，伪装成「台账写错」的假红。该不变量由
 * inventory 节钉住：真实路由/探针源码的内存副本整体翻面后逐项对照，另加合成夹具（只写系统 Temp）。
 *
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。断言文案内不嵌三态词元。
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { flipStringQuotes, isolatedEnv, makeChecker, quotedSource, runSections, type Checker } from './probe-lib'
import { lexSource } from './lex-source'

const { cleanup: envCleanup } = isolatedEnv('endpoints-contract', {
  bridge: ['templates', 'prompts'],
})

const SECTIONS = ['inventory', 'read', 'writes'] as const

const HERE = dirname(fileURLToPath(import.meta.url))
const SERVER_ROOT = resolve(HERE, '..')
const ROUTES_DIR = join(SERVER_ROOT, 'src', 'routes')
const SCRIPTS_DIR = join(SERVER_ROOT, 'scripts')

/**
 * 无探针引用端点余量基线（改动端点面或补覆盖后需同步此值；本探针自身请求也计入覆盖）。
 * 补覆盖后此值应下降；新增端点未带探针则上升并判红。
 * 口径提醒：余量按「全部探针源码」静态扫描，同树任何一条线新增探针都会让它下降，
 * 降值前用 HEAD 快照跑同一节取差集（`git archive HEAD apps/server` 解到临时目录 + node_modules junction），
 * 把差集逐条指到具体探针的具体请求，别把别人的补覆盖记进本批改账。
 * 118 = 119 − GET /api-configs/extra-schema（声线生效域探针的 http 分册以真实请求补上覆盖）。
 * 117 = 118 − POST /api-configs/:id/test（同一 http 分册的退场拒绝钉以真实请求补上覆盖，2026-12-12）。
 * 114 = 117 − POST /voice-clones − POST /voice-clones/:id/test − DELETE /api-configs/:id
 * （退场显式化探针的 http 节以真实请求补上覆盖，2026-12-12）。
 * 113 = 114 − PUT /settings/budgets（失败自愈环探针的预算闸分节以真实请求补上覆盖）。
 * 108 = 113 − POST /canvases/:id/advice − POST /entities/ref-gen − POST /eval/consistency/score
 * − POST /style-presets/extract（预算熔断闸行为探针的四枚出网点耗尽态/放行态真实请求）
 * − POST /creation-sessions/:id/retry（方案钳制探针的 422 端点分节真实请求）。
 * 107 = 108 − GET /budget（预算熔断闸行为探针的保留槽只读面分节以真实请求补上覆盖：
 * 无主花费要在预算面上看得见，就必须有人真的按产品路径读它）；逐条差集见审计目录归因日志。
 * 105 = 107 − GET /tasks − POST /creation-sessions/:id/cancel（修复守护探针的缓存闸分节按 run_id
 * 读任务列表，运行归属探针的就地继续终态分节走会话取消端点——两条都以真实请求补上覆盖；
 * 实例扩展参数层级闸那批只重复请求已覆盖的模型配置端点，余量未变）。
 * 102 = 105 − GET /runs/:id/compose/config − GET /runs/:id/rework/compose-input/capability
 * − POST /runs/:id/rework/compose-input/preview（轻松创作历史读侧无盘探针 probe-easy-readside-nodisk
 * 的历史 run 读面分节以真实请求补上覆盖：合成配置回显、合成输入返修能力探测、返修结构化预览）。
 * 101 = 102 − POST /projects/:id/schedules（删除级联探针的影子项目分节以真实请求补上覆盖：
 * 要断言「排产计划随项目整批归零」，就得先让影子项目真的按产品路径建出一条计划，端点顺带走通。
 * 差集只此一条，HEAD 快照同节跑出的余量清单逐条比对无掉回项）。
 * 100 = 101 − GET /creation-sessions/reverse-packs（反推复用探针 probe-m76 的 list 分节以真实请求补上覆盖：
 * 分页参数夹取与总数都发生在路由层，直调领域函数测不到 limit 上界夹取、也测不到 count 与列表是否共用同一
 * 过滤条件，只能按产品路径打端点；同一分节顺带钉住「不带 limit 时 total 等于实际条数」与「软删一行 total 恰好减一」。
 * 差集只此一条——会话列表那条 GET 早已在覆盖面内，本轮未变；HEAD 快照同节跑出的余量清单逐条比对无掉回项）。
 * 99 = 100 − PUT /runs/:id/compose/config（成片音频策略探针 probe-merge-audio-policy 的非法档位拒绝分节以真实
 * 请求补上覆盖：非法档位要在写入咽喉之前被挡下、且响应必须回显键名与可用档位而不是裸 500，只能按产品路径
 * 打这个 PUT。该分节同时钉住非法值不落库——断被拒的档位名不出现在响应里。
 * 差集只此一条：把探针源码整体换成该改动之前的快照重跑同一节，余量回到 100，逐条比对无掉回项）。
 * 96 = 99 − POST /runs/:id/steps/:stepKey/rerun − POST /runs/:id/recompose
 * − POST /runs/:id/steps/:stepKey/rerun-cascade（级联返修收口那轮改动在 probe-creation-diagnosis 的三枚闸门分节里
 * 以真实请求打齐了这三条写端点：单步重跑、重新合成、级联重跑各钉「放行态 / 按链身份拒写态」两例，端点顺带走通。
 * 台账由基线属主同步：补覆盖那轮没带这条改账，HEAD 上该节持续判红。差集只此三条——
 * 三条的声明面自始存在，故总数基线不动；HEAD 快照同节复跑读到 96，逐条比对无掉回项）。
 * 90 = 96 − 六条旧创作写端点（旧称「镜头工作台」：编辑 / 结构编辑 / 选片 / 上传 / 版本清理 / 单镜重生成）：
 * 历史 easy 写面退场分节以真实 HTTP 请求逐一打齐这些入口的 410 拒绝与七表零写，端点顺带走通；
 * 声明面总数不变，覆盖 249 + 余量 90 = 339。
 * 89 = 90 − POST /api-configs/fetch-models（probe-extra-headers 以真实请求覆盖在线列模型路径：实例
 * extra.headers 随列模型请求发出；声明面总数不变，覆盖 257 + 余量 89 = 346）。
 * 85 = 89 − 旧版创作写入口四条（POST /creation-sessions/from-pack、POST /creation-sessions/:id/reverse-pack、
 * POST /creation-sessions/:id/attachments/from-asset、PATCH /creation-sessions/:id/music）：退场显式化探针
 * probe-creation-chat-retired 的 410 拒绝钉以真实 HTTP 请求逐条打齐这些入口，端点顺带进覆盖。同一探针的
 * 「旧版拒绝 / 工作区受理」双分支还打回 POST /creation-sessions/:id/attachments——该端点在 HEAD 由
 * autoheal-branches 与 probe-m41 的附件夹具以 HTTP 请求覆盖，那两处改成服务直调后一度掉出覆盖，由这条补回，
 * 故净减只此四条（HEAD 快照同节复跑与去掉该探针的工作树复跑两条清单逐条比对，除这一条外完全一致）。
 * 84 = 85 − POST /creation-sessions/:id/advance-chain：会话审阅复盘那组分节以真实 HTTP 请求打这条入口的退场拒绝
 * （410 easy_retired、零派生 run、零引擎启动）。此前该请求的路径写成字符串拼接，扫描器拼不出整串才一直没计进
 * 覆盖；改写成模板字面量后同一个请求即被记账，判据本身没有放宽。
 * 同日旧版会话运维修复入口改到路由层统一 retiredWrite 之后，preflight / graduate / rework/plan / rework 四条
 * 只剩路由挂载、服务体不再可达，按旧落点写的整句针已撤销，这四条仍留在余量里——覆盖要按新落点另补真实请求，
 * 这里不虚记。退场入口仍以 410 处理器挂在路由上，声明面总数不变。
 * 83 = 84 − POST /creation-sessions/:id/graduate：probe-m56 的毕业分节原先直调已删除的毕业服务体，改写成以真实
 * HTTP 请求打这条入口的退场形状（410 整句 / 畸形 JSON 仍 400 / 会话不存在仍 404 / 零新增 run 与零引擎启动）后，
 * 同一个请求即被记账——判据未放宽，只是原先没法静态还原的落点换成了路由形态。实测对账：把该路径字面量前面加一个
 * 空格让扫描器认不出整串，台账回到 覆盖 262 + 余量 84 = 346（写侧余量 57）；还原后为 263 + 83 = 346（写侧 56），
 * 差集只这一条，故基线按实跑取值下调一枚。其余三条（preflight / rework/plan / rework）仍无真实请求，留在余量里。
 * 旧版创作会话入口整批退场后 GET /creation-sessions/reverse-packs 这条端点本身被删：它原先记在覆盖侧，
 * 删除后覆盖与余量同时少计同一枚，余量仍 83（上面 100 = 101 − 该端点那条台账就此失效，只作改动痕迹保留）。
 * 77 = 83 + 1 − 7：已提交的 3D 导演台八枚端点（舞台文档 CRUD / 机位渲染图登记 / 模型上传）随提交落盘时未带台账，
 * 其中七枚由 probe-m82 以真实请求覆盖、剩一枚 POST /projects/:id/stage3d-models 仍在余量；同期另有七枚存量
 * 余量端点被探针补上覆盖，故余量净降 6。本轮项目阶段域新增 14 枚端点（资产库导出两枚、集链接两枚、剪辑文档
 * 九枚、项目集列表一枚）全部被探针覆盖，余量零新增。
 * 已提交基线与实跑不符的修正：基线 77 在改动前快照上实跑为 76（声明 369 / 覆盖 293 / 余量 76），
 * 逐条比对清单与基线 77 对应的历史记录无掉回项，属存量基线陈旧，按实跑取值下调一枚。
 * 本轮自动更新三枚端点（GET /system/update、POST /system/update/check、POST /system/update/apply）
 * 均由 probe-updater 的 routes 分节以真实 HTTP 请求覆盖，余量保持 76。
 */
const GAP_BASELINE = 76
/**
 * 声明面总数基线：covered + gap === total 在扫描面漏项时仍能自洽（两侧同时少计），
 * 故总数另钉一条，路由文件读不到或声明形态变化都会判红。
 * 336 = 335 + 「一句话任务」解析端点（POST /projects/:id/one-liner，由 probe-m77 覆盖，余量未升）。
 * 337 = 336 + 自主 Agent 循环端点 POST /agent-loops（由探针 agent-loop 的 HTTP 入口真实请求覆盖，余量未升）。
 * 339 = 337 + GET /vendor-credentials/balance-capabilities + POST /vendor-credentials/:id/balance
 * （厂商账户余额两枚端点，均由 probe-balance 以真实请求覆盖：能力面纯本地读、查询面 fetch 全程打桩，余量未升）。
 * 346 = 339 + 对话工作区七枚端点（准备/列表/详情/事件流/发起轮次/回答/取消，均由 probe-workspace 的 routes
 * 分节以真实 HTTP 请求覆盖；余量不变，声明面总数随新运行时增加）。
 * 347 = 346 + DELETE /creation-workspaces/:id（条目级删除入口，由 probe-workspace 的 delete 分节以真实 HTTP
 * 请求覆盖六种结局：同主回收草稿项目、异主归属闸 409 零写入、带逐个确认后放行、在途轮次 409、轮次名下 run
 * 在产 409、已立项只删对话，外加旧版会话 409 与不存在编号 404；余量不变）。
 * 当前 346 = 347 − GET /creation-sessions/reverse-packs：反推参考包列表端点随旧版创作会话入口整批退场
 * （反推产物改由对话工作区按轮次落库，盘上已无按 key 分页读旧包的消费者，路由声明本身被删掉）。该端点原先
 * 记在覆盖侧，删除后既不计覆盖也不计余量，故只动总数基线、余量基线保持 83。与上方「346 = 339 + 对话工作区
 * 七枚」同号纯属数值巧合——台账按改动顺序追加，不复用旧号。
 * 347 = 346 + POST /creation-workspaces/:id/turns/:turnId/resume（对话工作区断点恢复入口，由 probe-workspace
 * 的 routes 分节以真实 HTTP 请求覆盖：不存在的轮次 404；恢复语义由同探针 resume 分节经服务入口覆盖；余量不变）。
 * 与上方历史行的 347 同号纯属数值巧合，台账按改动顺序追加，不复用旧号。
 * 369 = 347 + 14（项目阶段域新增：GET /projects/:id/assets-library、POST /projects/:id/assets-library/export、
 * POST /episode-links、DELETE /episode-links、GET/POST /projects/:id/edit-documents、
 * POST /projects/:id/edit-documents/from-run、GET/PATCH/DELETE /edit-documents/:id、
 * POST /edit-documents/:id/render、GET /edit-documents/:id/render-status、
 * POST /edit-documents/:id/edit-exchange、GET /projects/:id/episodes，全部由阶段域探针覆盖）
 * + 8（已提交的 3D 导演台端点随提交落盘时未带台账，其一枚仍在余量）；余量 77 = 83 + 1 − 7。
 * 372 = 369 + 3（自动更新三枚端点：GET /system/update、POST /system/update/check、
 * POST /system/update/apply，均由 probe-updater 的 routes 分节以真实 HTTP 请求覆盖，余量不变）。
 * 378 = 372 + 6（音乐库维护页六枚端点：GET /bgm-library、PUT /bgm-library/dir、
 * POST /bgm-library/tracks、PUT /bgm-library/tracks、DELETE /bgm-library/tracks、
 * GET /bgm-library/tracks/file，均由 probe-bgm-library-admin 以 app.request 的真实 HTTP 入口覆盖，
 * 余量仍 76——总数升到 378 而余量基线未动，即六枚全部落在覆盖侧）。
 * 381 = 378 + 3（3D 导演台预设素材库三枚只读端点：GET /stage3d-library、GET /stage3d-library/items、
 * GET /stage3d-library/asset，均由 probe-stage3d-library 的 http 分节以 app.request 的真实 HTTP 入口覆盖，
 * 余量仍 76——总数升三枚而余量基线未动，即三枚全部落在覆盖侧）。
 * 382 = 381 + 1（FBX 角色导入端点 POST /projects/:id/stage3d-characters，由 probe-m82 的 characters 分节以
 * app.request 的真实 HTTP 入口覆盖：二进制与文本两形文件头放行、伪正文与非 .fbx 拒收、量测越界拒收、
 * params 回显、同字节复用资产行、七次拒收零残留行；余量仍 76——总数升一枚而余量基线未动，即该枚落在覆盖侧）。
 * 386 = 382 + 4（画布创作 Agent 四枚端点：GET /canvases/:id/agent、POST /canvases/:id/agent/turns、
 * POST /canvases/:id/agent/turns/:turnId/cancel、GET /canvases/:id/agent/events，均由 probe-canvas-agent
 * 的 routes 分节以 app.request 的真实 HTTP 请求覆盖；余量仍 76——总数升四枚而余量基线未动）。
 * 387 = 386 + 1（画布创作 Agent 执行确认端点 POST /canvases/:id/agent/turns/:turnId/confirm，由
 * probe-canvas-agent 的 confirm 分节以 app.request 的真实 HTTP 请求覆盖放行 / 拒绝 / 坏 callId / 缺字段 /
 * 不存在轮次 / 非等待态；余量仍 76——总数升一枚而余量基线未动）。
 */
const DECLARED_BASELINE = 387

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const

/** 路径归一：去 /api/v1 前缀、去查询串与锚点、模板插值段折成占位段、去尾斜杠 */
function normPath(raw: string): string {
  let p = raw.split('?')[0]!.split('#')[0]!
  p = p.replace(/\$\{[^}]*\}/g, ':seg')
  p = p.replace(/^\/api\/v1/, '')
  if (!p.startsWith('/')) p = '/' + p
  p = p.replace(/\/+$/, '')
  return p || '/'
}

/** 路由模式匹配：`:param` 段匹配任意单段，`*` 段吞掉后续全部 */
function segMatch(pattern: string, actual: string): boolean {
  const a = pattern.split('/')
  const b = actual.split('/')
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]!.startsWith(':')) continue
    if (a[i] === '*') return true
    if (a[i] !== b[i]) return false
  }
  return true
}

interface RouteFace {
  /** 'METHOD /path' -> 声明所在文件名 */
  declared: Map<string, string>
  /** 无法静态还原的声明（原样列出，供台账文案自证扫描面没有静默丢项） */
  unresolved: string[]
}

/** 内存源码副本（对抗针用）：文件标识沿用相对/短名，语义与磁盘扫描一致 */
interface SourceFile {
  file: string
  src: string
}

/** 扫声明面：逐路由文件抓 `.method('<path>' | "<path>" | \`<path>\`)`，同文件 const 字面量用于还原计算式前缀 */
function scanRouteSources(sources: SourceFile[]): RouteFace {
  const declared = new Map<string, string>()
  const unresolved: string[] = []
  for (const { file: f, src } of sources) {
    const consts = new Map<string, string>()
    for (const m of src.matchAll(new RegExp(String.raw`\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*${quotedSource()}`, 'g'))) consts.set(m[1]!, m[2]!)
    for (const m of src.matchAll(new RegExp(String.raw`\.(${HTTP_METHODS.join('|')})\s*\(\s*${quotedSource()}`, 'g'))) {
      const method = m[1]!.toUpperCase()
      const raw = m[2]!
      if (!raw) continue
      const restored = raw.replace(/\$\{([A-Za-z_$][\w$]*)\}/g, (_all, k: string) => consts.get(k) ?? `\${k}`)
      // 只认以 / 开头的路径字面量：`.get('purpose')` 这类 Map/查询串取键不是路由声明
      if (!restored.startsWith('/')) continue
      if (restored.includes('${')) {
        unresolved.push(`${method} ${raw}（${f}）`)
        continue
      }
      const p = normPath(restored)
      declared.set(`${method} ${p}`, f)
    }
  }
  return { declared, unresolved }
}

function scanRouteFace(routesDir: string = ROUTES_DIR): RouteFace {
  return scanRouteSources(
    readdirSync(routesDir)
      .filter((x) => x.endsWith('.ts'))
      .map((f) => ({ file: f, src: readFileSync(join(routesDir, f), 'utf8') })),
  )
}

function listProbeSources(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) listProbeSources(p, out)
    else if (e.isFile() && e.name.endsWith('.ts')) out.push(p)
  }
  return out
}

/** 扫请求面：只取字符串 token（注释不参与），按调用上下文定方法后回配声明面 */
function scanProbeRequestSources(sources: SourceFile[], declared: Map<string, string>): Map<string, Set<string>> {
  const hit = new Map<string, Set<string>>()
  for (const { file, src } of sources) {
    const rel = file.replace(SERVER_ROOT.replace(/\\/g, '/'), '').replace(/\\/g, '/')
    for (const token of lexSource(src).strings) {
      const c = token.content
      const looksPath = (c.startsWith('/api/v1/') || (c.startsWith('/') && c.length > 1)) && !/\s/.test(c) && !/\.(ts|js|md|css|json|png|html)$/.test(c)
      if (!looksPath) continue
      const before = src.slice(Math.max(0, token.start - 90), token.start)
      const after = src.slice(token.start + c.length + 1, token.start + c.length + 140)
      let method = 'GET'
      const am = new RegExp(String.raw`method:\s*${quotedSource('GET|POST|PUT|PATCH|DELETE')}`).exec(after)
      const bm = [...before.matchAll(new RegExp(quotedSource('GET|POST|PUT|PATCH|DELETE'), 'g'))].pop()
      const hint = /\b(post|put|patch|del|delete|create|update|remove)\w*\(\s*(?:app\s*,\s*)?$/.exec(before)
      if (am) method = am[1]!
      else if (bm) method = bm[1]!
      else if (hint) {
        const h = hint[1]!
        method = /^(del|delete|remove)/i.test(h) ? 'DELETE' : h.toUpperCase()
      }
      const path = normPath(c)
      for (const key of declared.keys()) {
        const sp = key.indexOf(' ')
        if (key.slice(0, sp) !== method) continue
        if (!segMatch(key.slice(sp + 1), path)) continue
        if (!hit.has(key)) hit.set(key, new Set())
        hit.get(key)!.add(rel)
      }
    }
  }
  return hit
}

function scanProbeRequests(files: string[], declared: Map<string, string>): Map<string, Set<string>> {
  return scanProbeRequestSources(
    files.map((file) => ({ file, src: readFileSync(file, 'utf8') })),
    declared,
  )
}

/** 本探针自身新增覆盖的端点（逐个正向对照：出现在覆盖集里才算数） */
const SELF_COVERED: Array<[string, string]> = [
  ['GET', '/api-providers'],
  ['GET', '/api-configs'],
  ['GET', '/vendor-credentials'],
  ['GET', '/roles'],
  ['GET', '/roles/defaults'],
  ['GET', '/persona-files'],
  ['GET', '/roles/:key/persona'],
  ['GET', '/stats/usage'],
  ['GET', '/stats/cost-breakdown'],
  ['GET', '/stats/csv/runs'],
  ['GET', '/stats/csv/publications'],
  ['GET', '/stats/csv/usage'],
  ['GET', '/characters/:id'],
  ['GET', '/publications'],
  ['GET', '/publications/trend'],
  ['GET', '/publications/ab-groups'],
  ['GET', '/publications/import/presets'],
  ['PUT', '/characters/:id'],
  ['DELETE', '/characters/:id'],
  ['PUT', '/publications/:id'],
  ['DELETE', '/publications/:id'],
  ['DELETE', '/assets/:id/purge'],
  ['PATCH', '/roles/:key'],
]

/**
 * 诚实性对照：下面这行注释里写着一个探针从未请求过的端点 GET /canvas/overview，
 * 若请求扫描被骗成「注释也算覆盖」，它就进不了余量清单，本节的负向断言即判红。
 */
const UNTOUCHED_PROBE = 'GET /canvas/overview'

const main = async (): Promise<void> => {
  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-endpoints-contract')
  const checker: Checker = makeChecker(log)
  const check = checker.check

  const runInventory = async (): Promise<void> => {
    const face = scanRouteFace()
    const sources: SourceFile[] = listProbeSources(SCRIPTS_DIR).map((file) => ({
      file,
      src: readFileSync(file, 'utf8'),
    }))
    const hit = scanProbeRequestSources(sources, face.declared)
    const declaredKeys = [...face.declared.keys()]
    const covered = declaredKeys.filter((k) => hit.has(k))
    const gap = declaredKeys.filter((k) => !hit.has(k))
    const gapGet = gap.filter((k) => k.startsWith('GET'))
    const gapWrite = gap.filter((k) => !k.startsWith('GET'))

    check(face.declared.size >= 300, `声明面扫描非空（实得 ${face.declared.size} 条 method+path）`)
    check(face.declared.size === DECLARED_BASELINE, `声明面总数钉死基线（期望 ${DECLARED_BASELINE}，实得 ${face.declared.size}）`)
    check(face.unresolved.length === 0, `计算式路径全部静态还原（未还原 ${face.unresolved.length} 条：${face.unresolved.slice(0, 3).join(' / ') || '无'}）`)
    check(covered.length + gap.length === face.declared.size, `台账自证 覆盖 + 余量 = 声明总数（${covered.length} + ${gap.length} = ${face.declared.size}）`)
    check(gap.length === GAP_BASELINE, `无探针引用端点余量钉死基线（期望 ${GAP_BASELINE}，实得 ${gap.length}）`)
    check(gapGet.length + gapWrite.length === gap.length && gapWrite.length > 0, `余量按读/写分栏不丢项也不重叠（读 ${gapGet.length} 条 / 写 ${gapWrite.length} 条）`)
    check(!covered.some((k) => k === UNTOUCHED_PROBE), `注释里出现的端点名不被算作覆盖（${UNTOUCHED_PROBE} 仍在余量内）`)
    for (const [method, path] of SELF_COVERED) {
      const key = `${method} ${path}`
      check(face.declared.has(key) && hit.has(key), `本探针把 ${key} 纳入覆盖（声明存在且被真实请求）`)
    }
    const selfFile = 'scripts/probe-endpoints-contract.ts'
    const credited = covered.filter((k) => [...hit.get(k)!].some((f) => f.endsWith(selfFile)))
    check(credited.length >= SELF_COVERED.length, `本探针自身计入覆盖（实得 ${credited.length} 条，逐条清单见上）`)

    // 格式无关自证：台账必须只认「声明/请求」这一语义形态，不认引号写法。
    // 触发条件是真实事故——服务端脚本无 prettier 配置，一次默认风格格式化把 method 字面量改成双引号，
    // 覆盖面凭空少计 6 条、余量 113→119，红得像台账写错。夹具只写系统 Temp，用完即删。
    const shapeDir = mkdtempSync(join(tmpdir(), 'acs-quote-shape-'))
    try {
      writeFileSync(join(shapeDir, 'routes-fixture.ts'), ['const BASE = "/dq"', 'export function mount(app) {', '  app.put(`${BASE}/by-init/:id`, () => new Response("ok"))', '  app.patch("/dq/by-arg/:id", () => new Response("ok"))', '  app.get("/dq/by-arg/:id", () => new Response("ok"))', '  app.delete("/dq/by-init-sq", () => new Response("ok"))', '  app.get("/dq/comment-only", () => new Response("ok"))', '  return app', '}'].join('\n'))
      const shapeFace = scanRouteFace(shapeDir)
      check(shapeFace.declared.has('PUT /dq/by-init/:id') && shapeFace.declared.has('PATCH /dq/by-arg/:id') && shapeFace.declared.has('GET /dq/comment-only'), `双引号路由声明与双引号 const 前缀同样计入声明面（实得 ${[...shapeFace.declared.keys()].join(' / ') || '空'}）`)
      // 每种引号形态各占一枚独立端点：混用同一端点会让「放宽后回退」的变异无红可判
      writeFileSync(
        join(shapeDir, 'requests-fixture.ts'),
        [
          'const a = await req("/dq/by-init/7", { method: "PUT" })',
          "const c = await req('/dq/by-init-sq', { method: 'DELETE' })",
          '// const z = await req("/dq/comment-only", { method: "GET" })',
          // 位置实参形态放最后：方法判定的后置窗口会越语句取邻近调用的 method 字段（已记为残留风险）
          'const b = await req("PATCH", "/dq/by-arg/3")',
          'void a; void b; void c',
        ].join('\n'),
      )
      const shapeHit = scanProbeRequests([join(shapeDir, 'requests-fixture.ts')], shapeFace.declared)
      check(shapeHit.has('PUT /dq/by-init/:id'), 'method 初始化字段写成双引号仍计入覆盖（格式化不掉台账）')
      check(shapeHit.has('PATCH /dq/by-arg/:id'), '显式方法实参写成双引号仍计入覆盖')
      check(shapeHit.has('DELETE /dq/by-init-sq'), '单引号形态同形回归（放宽引号不破坏既有识别）')
      check(!shapeHit.has('GET /dq/by-arg/:id'), '放宽引号不改方法判定（同路径的 GET 声明不被 PATCH 请求计入）')
      check(!shapeHit.has('GET /dq/comment-only'), '注释里的双引号请求不计覆盖（放宽引号后负例仍有牙）')
    } finally {
      rmSync(shapeDir, { recursive: true, force: true })
    }

    // 对抗针（真实文件内存副本）：把整份路由源码的字符串改成双引号/反引号，声明集必须逐项相同；
    // 同理把全部探针源码改成双引号后，覆盖集必须逐项相同。只比总数会放过「翻面后掉几条、
    // 又凭空多几条」的巧合，这里按 method+path 键与归还原文件逐项对照。
    const sameRouteFace = (a: RouteFace, b: RouteFace): boolean => {
      if (a.declared.size !== b.declared.size || a.unresolved.length !== b.unresolved.length) return false
      for (const [key, file] of a.declared) if (b.declared.get(key) !== file) return false
      return a.unresolved.every((u, i) => b.unresolved[i] === u)
    }
    const hitDiff = (a: Map<string, Set<string>>, b: Map<string, Set<string>>): string[] => {
      const out: string[] = []
      for (const [key, files] of a) {
        const other = b.get(key)
        if (!other) {
          out.push(`${key}（原覆盖 → 副本丢失）`)
          continue
        }
        if ([...files].sort().join('\n') !== [...other].sort().join('\n')) {
          out.push(`${key}（文件归属不同：${[...files].sort().join(',')} ↔ ${[...other].sort().join(',')}）`)
        }
      }
      for (const key of b.keys()) if (!a.has(key)) out.push(`${key}（副本多出覆盖）`)
      return out
    }
    {
      const routeFile = 'characters.ts'
      const src = readFileSync(join(ROUTES_DIR, routeFile), 'utf8')
      const single = scanRouteSources([{ file: routeFile, src }])
      const dq = flipStringQuotes(src, '"')
      const bq = flipStringQuotes(src, '`')
      const own = [...single.declared.values()].filter((f) => f === routeFile).length
      check(own >= 10 && dq.flipped >= own && bq.flipped >= own, `引号翻面夹具有效（${routeFile} 声明 ${own} 条，双引号翻 ${dq.flipped} 条 / 反引号翻 ${bq.flipped} 条）`)
      check(sameRouteFace(single, scanRouteSources([{ file: routeFile, src: dq.src }])), `真实路由文件双引号副本的声明集逐项相同（${single.declared.size} 条 method+path，含归还原文件）`)
      check(sameRouteFace(single, scanRouteSources([{ file: routeFile, src: bq.src }])), `真实路由文件反引号副本的声明集逐项相同（${single.declared.size} 条 method+path，含归还原文件）`)
    }
    {
      for (const quote of ['"', '`'] as const) {
        const converted = sources.map((s) => ({ file: s.file, res: flipStringQuotes(s.src, quote) }))
        const flipped = converted.map(({ file, res }) => ({ file, src: res.src }))
        const totalFlipped = converted.reduce((n, { res }) => n + res.flipped, 0)
        const label = quote === '"' ? '双引号' : '反引号'
        const diff = hitDiff(hit, scanProbeRequestSources(flipped, face.declared))
        check(totalFlipped > 0, `全部探针源码${label}副本夹具确实发生翻面（${totalFlipped} 条字符串）`)
        check(diff.length === 0, `全部探针源码${label}副本的覆盖集逐项相同（${hit.size} 条被引用端点；差异 ${diff.length}：${diff.slice(0, 3).join(' / ') || '无'}）`)
      }
    }

    log.info(`端点台账：声明 ${face.declared.size} / 已覆盖 ${covered.length} / 余量 ${gap.length}（读 ${gapGet.length}、写 ${gapWrite.length}）`)
    const byFile = new Map<string, number>()
    for (const k of gap) byFile.set(face.declared.get(k)!, (byFile.get(face.declared.get(k)!) ?? 0) + 1)
    log.info(
      `余量按路由文件分布：${[...byFile.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([f, n]) => `${f}=${n}`)
        .join(' ')}`,
    )
    log.info(`无探针引用清单（读面全部列出）：${gapGet.join(' , ')}`)
    log.info(`无探针引用清单（写面全部列出）：${gapWrite.join(' , ')}`)
  }

  const { app } = await import('../src/app')
  const { initDb } = await import('../src/db')
  await initDb()

  /** 明文密钥哨兵：只经产品写咽喉进库，读面若回显即判红 */
  const SENTINEL_CFG = 'sk-probe-cfg-7f3a91c4d2e8'
  const SENTINEL_VENDOR = 'sk-probe-vendor-5b210eaac9d7'

  type Resp = { status: number; text: string; data: any; headers: Headers } // eslint-disable-line @typescript-eslint/no-explicit-any
  const req = async (method: string, path: string, body?: unknown, form?: FormData): Promise<Resp> => {
    const init: RequestInit = { method }
    if (form) init.body = form
    else if (body !== undefined) {
      init.headers = { 'content-type': 'application/json' }
      init.body = JSON.stringify(body)
    }
    const res = await app.request('/api/v1' + path, init)
    const text = await res.text()
    let data: any = null // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      data = JSON.parse(text)
    } catch {
      /* 非 JSON 响应保留原文 */
    }
    return { status: res.status, text, data, headers: res.headers }
  }

  /** 夹具主键：由 registry 节经产品写咽喉播种，读面与只读写面共用（单节运行也拿得到） */
  const fixture = { pid: 0, eid: 0, assetId: 0, cfgId: 0 }

  /** 前置夹具节：全部经产品端点写入，不直插 DB；每节之前都会先跑一次 */
  const runRegistry = async (): Promise<void> => {
    const proj = await req('POST', '/projects', {
      name: '端点契约项目',
      template_key: 'quick-video',
      tags: ['probe'],
    })
    check(proj.status === 201, `前置：POST /projects 建项目（实得 ${proj.status}）`)
    fixture.pid = proj.data?.project?.id as number

    const ent = await req('POST', '/entities', {
      kind: 'character',
      name: '端点契约角色',
      project_id: fixture.pid,
      summary: '探针用',
    })
    check(ent.status === 201 || ent.status === 200, `前置：POST /entities 建角色（实得 ${ent.status}）`)
    const listBefore = await req('GET', '/characters')
    fixture.eid = listBefore.data?.items?.[0]?.id as number

    const up = new FormData()
    up.set('purpose', 'reference_image')
    up.set('file', new File([new TextEncoder().encode('probe-endpoints-contract-png')], 'probe.png', { type: 'image/png' }))
    const imp = await req('POST', `/projects/${fixture.pid}/imports`, undefined, up)
    check(imp.status === 201, `前置：POST /projects/:id/imports 导素材（实得 ${imp.status}）`)
    fixture.assetId = imp.data?.items?.[0]?.id as number

    const pub = await req('POST', '/publications', {
      project_id: fixture.pid,
      platform: 'douyin',
      url: 'https://example.com/v/1',
      title: '探针发布',
      ab_group: 'A',
      published_at: Date.now(),
      metrics: { views: 120, likes: 7, comments: 2 },
    })
    check(pub.status === 201, `前置：POST /publications 登记发布（实得 ${pub.status}）`)

    const vc = await req('POST', '/vendor-credentials', {
      vendor: 'probe-vendor',
      name: '探针凭证',
      api_key: SENTINEL_VENDOR,
    })
    check(vc.status === 201, `前置：POST /vendor-credentials 存密钥（实得 ${vc.status}）`)
    const prov = await req('GET', '/api-providers')
    check(prov.status === 200 && Array.isArray(prov.data?.items) && prov.data.items.length > 0, `GET /api-providers 返回 200 且目录非空（实得 ${prov.status} / ${prov.data?.items?.length}）`)
    check(typeof prov.data?.items?.[0]?.key === 'string' && typeof prov.data?.items?.[0]?.name === 'string', '目录项含 key 与 name 字符串字段')
    const imageProvider = (prov.data.items as Array<{ key: string; serviceType?: string }>).find((p) => p.serviceType === 'image') ?? prov.data.items[0]
    const cfg = await req('POST', '/api-configs', {
      provider_key: imageProvider.key as string,
      service_type: 'image',
      name: '探针实例',
      base_url: 'https://probe.invalid/v1',
      api_key: SENTINEL_CFG,
    })
    check(cfg.status === 201, `前置：POST /api-configs 建实例（实得 ${cfg.status}）`)
    fixture.cfgId = cfg.data?.config?.id ?? cfg.data?.id
    check(typeof fixture.cfgId === 'number', `前置：实例 id 可读回（实得 ${JSON.stringify(fixture.cfgId)}）`)
  }

  const runRead = async (): Promise<void> => {
    const pid = fixture.pid
    const eid = fixture.eid
    const assetId = fixture.assetId

    // ---- 配置面：明文密钥不回显 ----
    const cfgList = await req('GET', '/api-configs')
    check(cfgList.status === 200 && Array.isArray(cfgList.data?.items), `GET /api-configs 返回 200 列表（实得 ${cfgList.status}）`)
    check(
      cfgList.data.items.some((x: any) => x.id === fixture.cfgId),
      `列表可按 id 认到刚建实例（实得 id=${fixture.cfgId}）`,
    ) // eslint-disable-line @typescript-eslint/no-explicit-any
    check(!cfgList.text.includes(SENTINEL_CFG), 'GET /api-configs 响应体不含实例明文密钥')
    check(
      cfgList.data.items.some((x: any) => typeof x.apiKeyMasked === 'string' && /^\*{4}/.test(x.apiKeyMasked)), // eslint-disable-line @typescript-eslint/no-explicit-any
      '实例以 apiKeyMasked 星号形态出参（掩码前缀四星）',
    )
    const vcList = await req('GET', '/vendor-credentials')
    check(vcList.status === 200 && Array.isArray(vcList.data?.items), `GET /vendor-credentials 返回 200 列表（实得 ${vcList.status}）`)
    check(!vcList.text.includes(SENTINEL_VENDOR), 'GET /vendor-credentials 响应体不含凭证明文密钥')
    check(
      vcList.data.items.every((x: any) => typeof x.hasKey === 'boolean' && x.apiKey === undefined), // eslint-disable-line @typescript-eslint/no-explicit-any
      '凭证出参带 hasKey 布尔且不含 apiKey 字段',
    )

    // ---- 项目 / 资产 / 角色列表面 ----
    const projects = await req('GET', '/projects')
    check(projects.status === 200 && Array.isArray(projects.data?.items), `GET /projects 返回 200 列表（实得 ${projects.status}）`)
    const pj = projects.data.items.find((x: any) => x.id === pid) // eslint-disable-line @typescript-eslint/no-explicit-any
    check(
      pj && typeof pj.name === 'string' && Number.isInteger(pj.id) && Array.isArray(pj.tags),
      `项目项含 id/name/tags 字段（实得键集 ${Object.keys(pj ?? {})
        .slice(0, 8)
        .join(',')}）`,
    )
    const one = await req('GET', `/projects/${pid}`)
    check(one.status === 200 && one.data?.project?.id === pid, `GET /projects/:id 命中刚建项目（实得 ${one.status}）`)
    const pAss = await req('GET', `/projects/${pid}/assets`)
    check(pAss.status === 200 && Array.isArray(pAss.data?.items) && pAss.data.items.length >= 1, `GET /projects/:id/assets 列出导入素材（实得 ${pAss.status} / ${pAss.data?.items?.length}）`)
    const av = pAss.data.items[0]
    check(Number.isInteger(av.id) && typeof av.kind === 'string' && typeof av.name === 'string' && typeof av.params !== 'string', `素材项含 id/kind/name 且 params 已解析为结构（实得 params=${JSON.stringify(av.params)}）`)
    const missAsset = await req('GET', `/assets/${assetId}`)
    check(missAsset.status === 200 && missAsset.data?.asset?.id === assetId, `GET /assets/:id 单素材详情（实得 ${missAsset.status}）`)

    const chars = await req('GET', '/characters')
    check(chars.status === 200 && Array.isArray(chars.data?.items) && chars.data.items.length >= 1, `GET /characters 返回 200 列表（实得 ${chars.status} / ${chars.data?.items?.length}）`)
    const cv = chars.data.items[0]
    check(Number.isInteger(cv.id) && typeof cv.name === 'string' && typeof cv.kind === 'string' && Array.isArray(cv.refAssets), `角色项含 id/name/kind/refAssets 字段（实得键集 ${Object.keys(cv).slice(0, 8).join(',')}）`)
    const entDetail = await req('GET', `/characters/${eid}`)
    check(entDetail.status === 200 && entDetail.data?.entity?.id === eid, `GET /characters/:id 详情命中（实得 ${entDetail.status}）`)
    const ents = await req('GET', '/entities')
    check(ents.status === 200 && typeof ents.data?.items?.[0]?.id === 'number', `GET /entities 与 /characters 同源列表（实得 ${ents.status}）`)

    // ---- 角色配置面 ----
    const roles = await req('GET', '/roles')
    check(roles.status === 200 && Array.isArray(roles.data?.items), `GET /roles 返回 200 列表（实得 ${roles.status} / ${roles.data?.items?.length}）`)
    const roleKey = roles.data.items[0]?.roleKey ?? roles.data.items[0]?.key
    check(typeof roleKey === 'string' && roleKey.length > 0, `角色项含 roleKey 字符串（实得 ${JSON.stringify(Object.keys(roles.data.items[0] ?? {}))}）`)
    const defaults = await req('GET', '/roles/defaults')
    check(
      defaults.status === 200 && Array.isArray(defaults.data?.items) && defaults.data.items.every((x: any) => typeof x.roleKey === 'string' && typeof x.defaultPersonaFile === 'string'), // eslint-disable-line @typescript-eslint/no-explicit-any
      `GET /roles/defaults 每项含 roleKey 与 defaultPersonaFile（实得 ${defaults.data?.items?.length} 项）`,
    )
    const files = await req('GET', '/persona-files')
    check(files.status === 200 && Array.isArray(files.data?.items) && files.data.items.every((x: unknown) => typeof x === 'string'), `GET /persona-files 返回字符串数组（实得 ${files.data?.items?.length} 项）`)
    const persona = await req('GET', `/roles/${roleKey}/persona`)
    check(persona.status === 200 && persona.data?.roleKey === roleKey && typeof persona.data?.personaFile === 'string', `GET /roles/:key/persona 返回 roleKey+personaFile（实得 ${persona.status}）`)

    // ---- 发布登记面 ----
    const pubs = await req('GET', '/publications')
    check(pubs.status === 200 && Array.isArray(pubs.data?.items) && pubs.data.items.length >= 1, `GET /publications 返回 200 列表（实得 ${pubs.status} / ${pubs.data?.items?.length}）`)
    const pv = pubs.data.items[0]
    check(Number.isInteger(pv.id) && typeof pv.platform === 'string' && typeof pv.url === 'string' && Number.isInteger(pv.createdAt), `发布项含 id/platform/url/createdAt 字段（实得键集 ${Object.keys(pv).join(',')}）`)
    check(!!pubs.data?.summary && typeof pubs.data.summary.views === 'number' && pubs.data.summary.views === 120, `发布汇总 summary.views 与登记值一致（实得 ${pubs.data?.summary?.views}）`)
    const trend = await req('GET', '/publications/trend')
    check(trend.status === 200 && Array.isArray(trend.data?.items) && Number.isInteger(trend.data?.days), `GET /publications/trend 返回 items+days（实得 ${trend.status} / days=${trend.data?.days}）`)
    const ab = await req('GET', '/publications/ab-groups')
    check(ab.status === 200 && Array.isArray(ab.data?.items), `GET /publications/ab-groups 返回 items 数组（实得 ${ab.status} / ${ab.data?.items?.length}）`)
    const presets = await req('GET', '/publications/import/presets')
    check(presets.status === 200, `GET /publications/import/presets 返回 200（实得 ${presets.status}）`)
    check(!!presets.data && typeof presets.data.presets === 'object' && !Array.isArray(presets.data.presets), `预设集合按名称键控出对象而非数组（实得 ${Object.prototype.toString.call(presets.data?.presets)}）`)
    check(Object.keys(presets.data?.presets ?? {}).length === 0, `隔离库初态无任何导入预设（实得键 ${JSON.stringify(Object.keys(presets.data?.presets ?? {}))}）`)

    // ---- 统计面 ----
    const ov = await req('GET', `/stats/overview?project_id=${pid}&days=7`)
    check(ov.status === 200, `GET /stats/overview 返回 200（实得 ${ov.status}）`)
    check(!!ov.data?.runs && Array.isArray(ov.data?.activity) && ov.data.activity.length === 7 && !!ov.data?.publications, `概览含 runs/activity/publications 三块且活跃度按 days 补齐（实得 activity=${ov.data?.activity?.length}）`)
    const usage = await req('GET', '/stats/usage?group_by=kind')
    check(usage.status === 200 && Array.isArray(usage.data?.items) && !!usage.data?.totals, `GET /stats/usage 返回 items+totals（实得 ${usage.status}）`)
    check(
      usage.data.items.every((x: any) => typeof x.key === 'string' && typeof x.count === 'number' && typeof x.cost === 'number'), // eslint-disable-line @typescript-eslint/no-explicit-any
      `用量每项含 key/count/cost 类型（实得 ${JSON.stringify(usage.data.items.map((x: any) => x.key))}）`, // eslint-disable-line @typescript-eslint/no-explicit-any
    )
    const usageBad = await req('GET', '/stats/usage?group_by=nope')
    check(usageBad.status === 400 && usageBad.data?.error?.code === 'bad_group_by', `GET /stats/usage 非法 group_by 拒 400（实得 ${usageBad.status}/${usageBad.data?.error?.code}）`)
    const brk = await req('GET', '/stats/cost-breakdown')
    check(brk.status === 200 && ['byProviderModel', 'byProject', 'byKind'].every((k) => Array.isArray(brk.data?.[k]?.items) && !!brk.data?.[k]?.totals), `成本分解三维度各自出 items+totals（实得键集 ${Object.keys(brk.data ?? {}).join(',')}）`)
    const csvRuns = await req('GET', '/stats/csv/runs')
    check(csvRuns.status === 200 && (csvRuns.headers.get('content-type') ?? '').startsWith('text/csv'), `GET /stats/csv/runs 以 text/csv 出参（实得 ${csvRuns.headers.get('content-type')}）`)
    check(csvRuns.text.split('\n')[0] === 'id,project_id,template_key,status,batch_id,batch_seq,error,created_at,completed_at', `runs CSV 表头逐字不变（实得 ${csvRuns.text.split('\n')[0]}）`)
    const csvPubs = await req('GET', '/stats/csv/publications')
    check(csvPubs.status === 200 && csvPubs.text.split('\n')[0] === 'id,project_id,platform,title,ab_group,url,published_at,views,likes,comments,favorites,shares,note', `publications CSV 表头逐字不变（实得 ${csvPubs.text.split('\n')[0]}）`)
    const pubHeader = csvPubs.text.split('\n')[0]!.split(',')
    const pubRow = csvPubs.text.split('\n')[1]!.split(',')
    const col = (name: string): string => pubRow[pubHeader.indexOf(name)] ?? ''
    check(col('views') === '120' && col('likes') === '7' && col('comments') === '2', `publications CSV 指标列按表头对位落值（实得 views=${col('views')} likes=${col('likes')} comments=${col('comments')}）`)
    check(col('platform') === 'douyin' && col('ab_group') === 'A' && col('title') === '探针发布', `publications CSV 身份列落值正确（实得 ${col('platform')}/${col('ab_group')}/${col('title')}）`)
    const csvUsage = await req('GET', '/stats/csv/usage')
    check(csvUsage.status === 200 && csvUsage.text.split('\n')[0] === 'key,count,quantity,cost,unpriced', `usage CSV 表头逐字不变（实得 ${csvUsage.text.split('\n')[0]}）`)
    check(
      csvUsage.text.split('\n').some((l) => l.startsWith('TOTAL,')),
      'usage CSV 末尾含 TOTAL 汇总行',
    )
  }

  const runWrites = async (): Promise<void> => {
    const before = {
      chars: (await req('GET', '/characters')).data?.items?.length as number,
      pubs: (await req('GET', '/publications')).data?.items?.length as number,
      projects: (await req('GET', '/projects')).data?.items?.length as number,
    }
    const misses = [
      ['PUT', '/characters/999999', { name: '不该被建出来' }],
      ['DELETE', '/characters/999999', undefined],
      ['PUT', '/publications/999999', { platform: 'douyin' }],
      ['DELETE', '/publications/999999', undefined],
      ['DELETE', '/assets/999999/purge', undefined],
      ['PATCH', '/roles/probe-missing-role', { personaFile: 'roles/none.md' }],
    ] as const
    for (const [method, path, body] of misses) {
      const r = await req(method, path, body)
      check(r.status === 404, `${method} ${path} 不存在目标 → 404（实得 ${r.status} / ${r.data?.error?.code ?? r.text.slice(0, 30)}）`)
      check(typeof r.data?.error?.code === 'string' && r.data.error.code.endsWith('not_found'), `${method} ${path} 的 404 出 *_not_found 成因码（实得 ${JSON.stringify(r.data?.error?.code)}）`)
    }
    const after = {
      chars: (await req('GET', '/characters')).data?.items?.length as number,
      pubs: (await req('GET', '/publications')).data?.items?.length as number,
      projects: (await req('GET', '/projects')).data?.items?.length as number,
    }
    check(before.chars >= 1 && before.pubs >= 1 && before.projects >= 1, `夹具在位后才做零副作用对账（实得 角色 ${before.chars} / 发布 ${before.pubs} / 项目 ${before.projects}）`)
    check(after.chars === before.chars && after.pubs === before.pubs && after.projects === before.projects, `只读形态写端点零副作用（角色 ${before.chars}→${after.chars}，发布 ${before.pubs}→${after.pubs}，项目 ${before.projects}→${after.projects}）`)
    const charsText = (await req('GET', '/characters')).text
    check(charsText.includes('端点契约角色') && !charsText.includes('不该被建出来'), '被拒的 PUT 既没新增行也没把夹具改掉（原角色仍在、目标名不在列表内）')
  }

  const runners = {
    inventory: runInventory,
    read: runRead,
    writes: runWrites,
  }

  await runSections({
    log,
    title: 'Endpoints-Contract',
    checker,
    sections: SECTIONS,
    runners,
    registry: runRegistry,
    cleanup: envCleanup,
  })
}

void main()
