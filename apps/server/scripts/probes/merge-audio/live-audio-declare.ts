/**
 * 合成音频策略探针 · 界面声明分节（declare）
 *
 * 判据分四层：
 * 1. 跨包镜像逐字段对账（双向）：服务端 compose-config 的档位枚举与默认行为，对前端 lib/types/compose
 *    的档位镜像、默认档常量、中文文案表；两侧各做一次「内存里加一枚幽灵档位」的方向针，确认漏改一侧的
 *    人被指向另一侧的文件，还原后同一断言回到零差集，且全程不落盘（真源文件字节比对）。
 * 2. 端到端：按产品路径 PUT 提交界面 payload → 读回 run.input → 合成配置解析 → 出货命令含现场轨链；
 *    默认档（显式声明与未声明）必须与改前金样逐字节同形，「出货默认不变」这条阳性对照不被削弱。
 * 3. 接线：合成动作的现场轨入料读的是 run.input 解析结果，不是内联档位常量。
 * 4. 单点：中文档位名与后果说明全仓只有一个文件；界面组件不重复声明 wire 键名。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { eq } from 'drizzle-orm'
import { REPO_ROOT, type Checker } from '../../probe-lib'
import { lexSource } from '../../lex-source'

/** 幽灵档位只在本分节内存里出现，用于证明方向针有牙；取值刻意不含中文，避免被当成第二套档位文案 */
const GHOST = '__probe_ghost_mode__'

interface DeclareDeps {
  SCENARIOS: Record<string, Record<string, unknown>>
  GOLDEN_ARGS_SHA: Record<string, string>
  argsSha: (r: { args: string[]; cwd: string | undefined; totalAll: number; derived: unknown }) => string
  fcOf: (r: { args: string[] }) => string
}

/** 递归列出受检源码文件（跨包文案扫描面：双端 src 与探针脚本本体，不含构建产物） */
function listSources(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!['node_modules', 'dist'].includes(e.name)) listSources(join(dir, e.name), out)
    } else if (/\.(ts|vue|js)$/.test(e.name)) {
      out.push(join(dir, e.name))
    }
  }
  return out
}

const rel = (p: string) => join(REPO_ROOT, p)
const codeOf = (p: string) => lexSource(readFileSync(rel(p), 'utf8')).code

export async function runLiveAudioDeclare(checker: Checker, deps: DeclareDeps): Promise<void> {
  const check = (ok: boolean, msg: string) => checker.check(ok, msg)
  const { SCENARIOS, GOLDEN_ARGS_SHA, argsSha, fcOf } = deps
  const { buildComposeArgs } = await import('../../../src/pipeline/actions/ffmpeg-merge/args')
  const { resolveMergeAudioPolicy } = await import('../../../src/pipeline/actions/ffmpeg-merge/audio-policy')
  const serverCfg = await import('../../../src/services/compose-config')
  const webTypes = await import('../../../../web/src/lib/types/compose')
  const webLogic = await import('../../../../web/src/components/run/compose-live-audio')
  const serverModes = serverCfg.LIVE_AUDIO_MODES as unknown as string[]
  const webModes = webTypes.LIVE_AUDIO_MODES as unknown as string[]
  const webOptions = webTypes.LIVE_AUDIO_OPTIONS as unknown as Array<{ value: string; label: string; hint: string }>
  const defaultMode = webTypes.LIVE_AUDIO_DEFAULT_MODE as string

  /** 逐字段差集：missing = 服务端有而前端镜像没有；extra = 前端镜像有而服务端没有 */
  const parity = () => {
    const sSet = new Set(serverModes)
    const wSet = new Set(webModes)
    const rows = new Set(webOptions.map((o) => o.value))
    return {
      missing: serverModes.filter((m) => !wSet.has(m)),
      extra: webModes.filter((m) => !sSet.has(m)),
      missingLabel: serverModes.filter((m) => !rows.has(m)),
      orphanLabel: [...rows].filter((v) => !sSet.has(v)),
    }
  }

  // ---------- 1) 跨包镜像逐字段对账 ----------
  const p0 = parity()
  check(serverModes.length >= 2 && webModes.length >= 2, `两侧档位枚举均非空且达规模下限（server ${serverModes.length} / web ${webModes.length}）`)
  check(p0.missing.length === 0 && p0.extra.length === 0, `档位集合两侧严格相等，比元素不比书写顺序（缺 ${p0.missing.length}：${p0.missing.join('、') || '无'}；多 ${p0.extra.length}：${p0.extra.join('、') || '无'}）`)
  check(new Set(webModes).size === webModes.length, `前端镜像不含重复档位（${webModes.length} 枚 / 去重 ${new Set(webModes).size} 枚）`)

  // 默认档与「会出货现场轨」的档位都从服务端判定函数算出，探针不抄 off/mix 字面量
  const policyOf = (liveAudio: string | undefined) =>
    resolveMergeAudioPolicy({
      segments: [{ id: 1, path: 'c1.mp4', kind: 'video', durSec: 4 } as never],
      nativeAudio: null,
      voiceCount: 1,
      hasAlignPlan: false,
      xfadeEnabled: false,
      hasIntro: false,
      hasOutro: false,
      strictDelivery: false,
      montage: false,
      clipAudioRequested: false,
      liveAudio: liveAudio as never,
      hasBgm: false,
      sfxCount: 0,
    })
  const noTrack = serverModes.filter((m) => policyOf(m).live === null)
  const withTrack = serverModes.filter((m) => policyOf(m).live !== null)
  check(noTrack.length === 1 && withTrack.length === 1, `服务端档位按是否产出现场轨分成两档且各一枚（不出 ${noTrack.length}、出 ${withTrack.length}；无第三档静默生效）`)
  check(defaultMode === noTrack[0], `前端镜像的默认档等于服务端不产出现场轨的那一档（web=${defaultMode} / server=${noTrack[0] ?? '无'}）`)
  check(policyOf(undefined).live === null, '未设置与默认档在策略判定上同效（都不出现场轨）')
  const built = (over: Record<string, unknown>) => buildComposeArgs({ ...SCENARIOS.narration, ...over } as never)
  check(argsSha(built({ liveAudio: defaultMode })) === GOLDEN_ARGS_SHA.narration, '按前端默认档常量出货的命令与改前金样逐字节同形（出货默认未被顺手改成混音）')
  check(webLogic.echoLiveAudioMode(undefined) === defaultMode && webLogic.isLiveAudioDeclared(undefined) === false, '界面回显把未设置呈现为默认档，且不谎报成「已显式声明」')
  check(webLogic.isLiveAudioDeclared(null) === false && webLogic.isLiveAudioDeclared(GHOST) === false, '清除态（null）与未知值都不算显式声明（否则清除按钮会在未声明态可用）')

  // 文案逐条：每条档位都要有名字与后果说明，且不得凭空多出服务端没有的档位
  const labels = webOptions.map((o) => o.label)
  const hints = webOptions.map((o) => o.hint)
  check(webOptions.length === serverModes.length, `文案表条数与档位枚数闭合（表 ${webOptions.length} / 档位 ${serverModes.length}）`)
  check(p0.missingLabel.length === 0 && p0.orphanLabel.length === 0, `每条档位都有文案且无孤儿（缺 ${p0.missingLabel.length}：${p0.missingLabel.join('、') || '无'}；多 ${p0.orphanLabel.length}：${p0.orphanLabel.join('、') || '无'}）`)
  check(labels.every((x) => x.length > 0) && hints.every((x) => x.length >= 12), `每档都有非空档位名与可读后果说明（名 ${labels.filter((x) => x.length > 0).length}/${labels.length} 条、说明最短 ${Math.min(...hints.map((x) => x.length))} 字）`)
  check(new Set(labels).size === labels.length && new Set(hints).size === hints.length, `档位名与后果说明互不重复（名 ${new Set(labels).size}/${labels.length}、说明 ${new Set(hints).size}/${hints.length}）`)
  check(
    webOptions.every((o) => /[一-鿿]/.test(o.label) && o.label.length >= 3 && !serverModes.includes(o.label)),
    '档位名是中文使用者语言、非单字，且不等于内部枚举取值（off/mix 这类字面量不得出现在界面上）',
  )
  const patchKeys = Object.keys(webLogic.liveAudioPatch(defaultMode as never))
  check(patchKeys.length === 1 && patchKeys[0] === 'live_audio', `界面只提交这一枚配置键（实际 ${patchKeys.length}：${patchKeys.join('、') || '无'}）`)
  check(Object.keys(webLogic.liveAudioClearPatch()).length === 1, '清除声明只提交这一枚键的整键清除（不顺带改写其他合成参数）')

  // ---------- 2) 方向针：两侧各加一枚幽灵档位，看漏改的一侧被指向哪边 ----------
  const guardFiles = ['apps/server/src/services/compose-config.ts', 'apps/web/src/lib/types/compose.ts', 'apps/web/src/components/run/compose-live-audio.ts']
  const bytesBefore = guardFiles.map((f) => readFileSync(rel(f)))
  const hits = { server: '未跑', web: '未跑' }
  try {
    serverModes.push(GHOST)
    const g1 = parity()
    hits.server = `缺${g1.missing.length}/多${g1.extra.length}/缺文案${g1.missingLabel.length}/多文案${g1.orphanLabel.length}`
    check(g1.missing.length === 1 && g1.missing[0] === GHOST && g1.extra.length === 0, `服务端加档位 → 同一断言恰好 1 处缺失并指向 apps/web/src/lib/types/compose 的档位镜像（${hits.server}）`)
    check(g1.missingLabel.length === 1 && g1.orphanLabel.length === 0, `服务端加档位 → 文案对账同样恰好 1 处缺失并指向同一文件的文案表（漏加档位名的人被指向 web 侧）`)
    serverModes.pop()
    const r1 = parity()
    check(r1.missing.length === 0 && r1.extra.length === 0, '幽灵档位从服务端移除后同一断言回到零差集（还原生效，不是常驻红）')

    webModes.push(GHOST)
    webOptions.push({ value: GHOST, label: GHOST, hint: GHOST })
    const g2 = parity()
    hits.web = `缺${g2.missing.length}/多${g2.extra.length}/缺文案${g2.missingLabel.length}/多文案${g2.orphanLabel.length}`
    check(g2.extra.length === 1 && g2.extra[0] === GHOST && g2.missing.length === 0, `前端镜像加档位 → 同一断言恰好 1 处多余并指向服务端 compose-config 的档位枚举（${hits.web}）`)
    check(g2.orphanLabel.length === 1 && g2.missingLabel.length === 0, `前端镜像加档位 → 文案对账恰好 1 条孤儿并指向服务端缺该档（凭空造档位的人被指向 server 侧）`)
    webModes.pop()
    webOptions.pop()
    const r2 = parity()
    check(r2.extra.length === 0 && r2.orphanLabel.length === 0, '幽灵档位从前端镜像移除后同一断言回到零差集（两次变异互不污染）')
  } finally {
    while (serverModes.includes(GHOST)) serverModes.pop()
    while (webModes.includes(GHOST)) webModes.pop()
    while (webOptions.some((o) => o.value === GHOST)) webOptions.pop()
  }
  check(
    bytesBefore.every((b, i) => b.equals(readFileSync(rel(guardFiles[i]!)))),
    `三次内存变异全程未落盘（${guardFiles.length} 个真源文件字节一致）`,
  )
  console.log(`DECLARE-PARITY 基线差集=0 服务端变异[${hits.server}] web变异[${hits.web}]`)

  // ---------- 3) 端到端：界面 payload → 真实写入入口 → 落库 → 出货命令 ----------
  const { db, initDb } = await import('../../../src/db')
  const schema = await import('../../../src/db/schema')
  const { app } = await import('../../../src/app')
  await initDb()
  const now = Date.now()
  const [proj] = await db.insert(schema.projects).values({ name: 'live-audio-declare', genre: 'other', status: 'active', settings: '{}', tags: '[]', createdAt: now, updatedAt: now }).returning()
  const [run] = await db
    .insert(schema.pipelineRuns)
    .values({ projectId: proj!.id, templateKey: 'narration-video', chainKind: 'declare', templateSnapshot: '{}', status: 'completed', currentStepKey: null, input: JSON.stringify({}), startedAt: now, completedAt: now, createdAt: now, updatedAt: now })
    .returning()
  /** 前端 payload 原样打到产品端点，再从 run.input 走合成动作的读取路径拼出货命令 */
  const shipFromUi = async (patch: unknown) => {
    const res = await app.request(`/api/v1/runs/${run!.id}/compose/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) })
    const [row] = await db.select({ input: schema.pipelineRuns.input }).from(schema.pipelineRuns).where(eq(schema.pipelineRuns.id, run!.id))
    const cfg = serverCfg.readComposeConfig(row!.input)
    return { res, cfg, built: built({ liveAudio: cfg.live_audio }) }
  }
  const on = await shipFromUi(webLogic.liveAudioPatch(withTrack[0] as never))
  check(on.res.status === 200 && on.cfg.live_audio === withTrack[0], `界面提交的档位被写入入口接受并落库（status ${on.res.status} / 读回 ${String(on.cfg.live_audio)}）`)
  check(argsSha(on.built) !== GOLDEN_ARGS_SHA.narration && fcOf(on.built).includes('[live0]'), '声明混音档后出货命令偏离金样并含逐镜原声链（界面声明真到达出货命令）')
  check(webLogic.echoLiveAudioMode(on.cfg.live_audio) === withTrack[0] && webLogic.isLiveAudioDeclared(on.cfg.live_audio) === true, '已声明 run 的回显落回所选档（重开弹窗不会把混音显示成默认档）')
  const off = await shipFromUi(webLogic.liveAudioPatch(defaultMode as never))
  check(off.res.status === 200 && off.cfg.live_audio === defaultMode, `显式声明默认档写入并读回（${String(off.cfg.live_audio)}）`)
  check(argsSha(off.built) === GOLDEN_ARGS_SHA.narration, '显式声明默认档 → 出货命令与改前金样逐字节同形（补齐声明面，不改出货默认）')
  const cleared = await shipFromUi(webLogic.liveAudioClearPatch())
  check(cleared.res.status === 200 && cleared.cfg.live_audio === undefined, '界面清除声明 → 整键回落未设置（读侧不留隐式 null）')
  check(argsSha(cleared.built) === GOLDEN_ARGS_SHA.narration && fcOf(cleared.built) === fcOf(off.built), '清除后与默认档出货命令同形（声明/未声明/清除三条路径收敛到同一出货面）')

  // ---------- 4) 接线与单点 ----------
  const actionCode = codeOf('apps/server/src/pipeline/actions/ffmpeg-merge/index.ts')
  const wired = /liveAudio:\s*composeCfg\.live_audio\b/.test(actionCode)
  check(wired && /const composeCfg = readComposeConfig\(ctx\.run\.input\)/.test(actionCode), '合成动作的现场轨入料读 run.input 解析结果（单一接线，未内联档位常量）')
  check(!/liveAudio:\s*['"]/.test(actionCode), '合成动作源码不含内联档位字面量（换成常量接线即判红，上一条同时失效）')
  const sfcFiles = ['apps/web/src/components/run/ComposeSettingsModal.vue', 'apps/web/src/components/run/ComposeLiveAudioSection.vue']
  const sfcLeaks = sfcFiles.filter((f) => codeOf(f).includes('live_audio'))
  check(sfcLeaks.length === 0, `界面组件不重复声明 wire 键名（键名只在 payload 构造函数里，泄漏文件 ${sfcLeaks.length}：${sfcLeaks.join('、') || '无'}）`)
  const sectionCode = codeOf('apps/web/src/components/run/ComposeLiveAudioSection.vue')
  check(sectionCode.includes("from './compose-live-audio'") && sectionCode.includes('LIVE_AUDIO_OPTIONS'), '档位节从真源 import 枚举与助手函数（不自带第二份档位表）')
  const scanFiles = ['apps/web/src', 'apps/server/src', 'apps/server/scripts'].flatMap((d) => listSources(rel(d)))
  const offenders: string[] = []
  for (const text of [...labels, ...hints]) {
    const hitFiles = scanFiles.filter((f) => readFileSync(f, 'utf8').includes(text))
    if (hitFiles.length !== 1 || !hitFiles[0]!.endsWith(join('lib', 'types', 'compose.ts'))) {
      const shown = hitFiles.slice(0, 3).map((f) => relative(REPO_ROOT, f))
      offenders.push(`${text.slice(0, 10)}→${hitFiles.length}处${hitFiles.length <= 3 ? `(${shown.join('|')})` : ''}`)
    }
  }
  check(offenders.length === 0, `中文档位名与后果说明全仓单点（扫描 ${scanFiles.length} 个源码文件，违例 ${offenders.length}：${offenders.join('、') || '无'}）`)
}
