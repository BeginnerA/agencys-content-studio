/**
 * 分辨率值域单源与消费形态门禁（零网络、零计费、只读临时库）。
 *
 * 治的三类错位：
 * 1. **第二份值域**：宿主曾在声明枚举、覆盖候选、校验正则、前端下拉四处各抄一份档名数组，
 *    kit 背书表加了 `4k` 而白名单没加 → 实发值域与入参域分裂，用户选不到的档照样被下发。
 *    本探针把「值域只有一个出口」钉成运行时相等 + 源码棘轮。示例文本里的档名可就地豁免
 *    （行内写 `tier-literal-ok` 加理由），豁免面可 grep，不像批量压制那样会吞掉后来的抄写。
 * 2. **大小写当不同档**：`480P` 与 `480p` 过去在火山是两次不同的计费结果（前者被静默升档到 720p）。
 *    入口一律先归一成 canonical 小写档再判定，落库与候选同形；像素串 `1280x720` 不算档位。
 * 3. **登记了没人消费的档位**：LocalAI / ComfyUI 只认 `WxH`，OpenAI / Google 请求体压根不读
 *    resolution；过去账上照样写 `720p`，于是「档位」与「产物」各说各话。现在按消费形态分流，
 *    不按档位消费的端点不列候选、不登记档位，只在步骤日志留一条诊断。
 * 4. **像素串各写一方言**：`WxH` 的解析在合成、拼接、设置校验、热调、预检、ffprobe 回显各处
 *    各抄一份正则，位数量词与全角 `×` 支持互不相同——同一串在一个入口合法、另一个入口报非法。
 *    方言现在只在接入层一处（形状取自 kit，偶数与「比例缩写不算尺寸」留在宿主），余下都是调用方。
 *
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { isolatedEnv, makeChecker, quotedSource, REPO_ROOT } from './probe-lib'

const { cleanup } = isolatedEnv('resolution-domain', { bridge: ['templates', 'prompts'] })
process.env.PROBE_RD_KEY = 'probe-resolution-domain-offline-secret-key-4f2a'
const { createLogger } = await import('../src/logger')
const log = createLogger('probe-resolution-domain')
const checker = makeChecker(log)
const check = checker.check
const skip = checker.skip

const shell: Record<string, unknown> = await import('../src/adapters/video-capabilities')
const contract: Record<string, unknown> = await import('../src/services/creation-chat/contract')
const runParams: { validateRunParams: (raw: unknown) => { params: { video?: Record<string, unknown>; image?: Record<string, unknown> }; errors: string[] } } = await import('../src/services/run-params')
const projectSettings: { validateProjectSettings: (raw: unknown) => string[] } = await import('../src/services/project-settings')
const videoTier: { reconcileVideoTiers: (p: string, m: string | undefined, q: { duration?: number; resolution?: string }) => { resolution?: string; adjustments: unknown[]; diagnostic: string | null } } = await import('../src/services/video-tier')

const CAPS_RESOLUTIONS = shell.CAPS_RESOLUTIONS as readonly string[] | undefined
const canonicalizeResolution = shell.canonicalizeResolution as ((raw?: string | null) => string | null) | undefined
const resolveVideoResolutionConsumption = shell.resolveVideoResolutionConsumption as ((p: string) => string) | undefined
const parseTierSpelling = shell.parseTierSpelling as ((raw?: string | null) => string | null) | undefined
const RESOLUTION_DOMAIN_HINT = shell.RESOLUTION_DOMAIN_HINT as string | undefined
const isPixelSizeForm = shell.isPixelSizeForm as ((raw?: string | null) => boolean) | undefined
const parsePixelSize = shell.parsePixelSize as ((raw?: string | null) => { width: number; height: number } | null) | undefined
const parseComposePixelSize = shell.parseComposePixelSize as ((raw?: string | null) => { width: number; height: number } | null) | undefined
const parseVendorPixelSize = shell.parseVendorPixelSize as ((raw?: string | null) => { width: number; height: number } | null) | undefined
const requireComposePixelSize = shell.requireComposePixelSize as ((raw: string) => { width: number; height: number }) | undefined

// ══════════════════════════ 节 1：值域同源 ══════════════════════════
async function sectionDomain(): Promise<void> {
  check(!!CAPS_RESOLUTIONS && CAPS_RESOLUTIONS.length > 0, `档位值域出口 CAPS_RESOLUTIONS 可从宿主接入层取得（${CAPS_RESOLUTIONS ? CAPS_RESOLUTIONS.length : '缺失'} 档）`)
  check(typeof canonicalizeResolution === 'function', '宿主接入层导出宽容档形解析 canonicalizeResolution')
  const creationResolutions = contract.CREATION_VIDEO_RESOLUTIONS as readonly string[] | undefined
  check(!!creationResolutions && !!CAPS_RESOLUTIONS && JSON.stringify(creationResolutions) === JSON.stringify(CAPS_RESOLUTIONS), `创作声明枚举与 kit 值域逐项相等（宿主 ${creationResolutions?.join('|') ?? '缺失'} / 值域 ${CAPS_RESOLUTIONS?.join('|') ?? '缺失'}）`)
  check(!!creationResolutions && creationResolutions.every((r) => r === r.toLowerCase()), '声明枚举内不存在大写档名（大小写不再当不同档）')

  const { videoCapabilitiesSchema } = await import('../src/services/creation-chat/preflight')
  const confirmationSchema = contract.confirmationSchema as { safeParse: (v: unknown) => { success: boolean; data?: { resolution?: string } } } | undefined
  check(typeof videoCapabilitiesSchema?.safeParse === 'function' && typeof confirmationSchema?.safeParse === 'function', '声明与确认两级 schema 均可取到')
  if (!videoCapabilitiesSchema || !confirmationSchema || !CAPS_RESOLUTIONS) {
    skip('值域出口未就位，后续枚举级断言未执行')
    return
  }
  const base = { model: 'probe-model', verified: true as const, modes: ['i2v'], durations: [5], aspectRatios: ['9:16'] }
  const declared = (resolution: unknown) => videoCapabilitiesSchema.safeParse({ ...base, resolution })
  check(declared('768P').success && declared('768P').data?.resolution === '768p', `实例声明接受等价写法 768P 并落 canonical 形态（收到 ${JSON.stringify(declared('768P').data?.resolution)}）`)
  check(declared('720').success && declared('720').data?.resolution === '720p', '实例声明接受裸高度 720')
  check(!declared('1280x720').success, '像素串不被当成档位声明（1280x720 拒绝）')
  check(!declared('360p').success, '值域外档名拒绝（360p）')
  check(declared(undefined).success, '实例声明允许缺 resolution：该不该缺由通道消费形态判定，不在 schema 里一刀切必填')
  const confirmBase = { planRevision: 1, planHash: 'a'.repeat(64), idempotencyKey: `probe-${'k'.repeat(24)}` }
  const confirm = (resolution: string) => confirmationSchema.safeParse({ ...confirmBase, resolution })
  check(confirm('480P').success && confirm('480P').data?.resolution === '480p', `确认请求接受等价写法 480P 并归一到 ${CAPS_RESOLUTIONS[0]}（收到 ${JSON.stringify(confirm('480P').data?.resolution)}）`)
  check(!confirm('360p').success, '确认请求仍拒绝值域外档名（360p）')
}

// ══════════════════════════ 节 2：档形解析与写侧归一 ══════════════════════════
async function sectionSpelling(): Promise<void> {
  if (!canonicalizeResolution || !parseTierSpelling) {
    skip('档形解析出口未就位，等价类断言未执行')
    return
  }
  const cases: Array<[string, string | null]> = [
    ['480P', '480p'],
    ['480p', '480p'],
    ['480', '480p'],
    [' 720P ', '720p'],
    ['1280x720', '720p'],
    ['720x1280', '720p'],
    ['3840×2160', '4k'],
    ['2K', '2k'],
    ['1920x1080', '1080p'],
    ['bogus', null],
    ['360p', null],
    ['1768p', null],
    ['', null],
  ]
  for (const [raw, want] of cases) {
    check(canonicalizeResolution(raw) === want, `canonicalizeResolution(${JSON.stringify(raw)}) = ${want ?? 'null'}（实得 ${JSON.stringify(canonicalizeResolution(raw))}）`)
  }
  // 档形出口只认档名写法：像素串留给像素语义，否则同一键的两套含义会在写侧被悄悄合并
  const tierOnly: Array<[string, string | null]> = [
    ['720P', '720p'],
    ['720', '720p'],
    ['2K', '2k'],
    ['1280x720', null],
    ['3840×2160', null],
    ['1080P', '1080p'],
    ['999p', null],
  ]
  for (const [raw, want] of tierOnly) {
    check(parseTierSpelling(raw) === want, `parseTierSpelling(${JSON.stringify(raw)}) = ${want ?? 'null'}（档位键不收像素串，实得 ${JSON.stringify(parseTierSpelling(raw))}）`)
  }

  const okCase = runParams.validateRunParams({ video: { resolution: '1080P' } })
  check(okCase.errors.length === 0 && okCase.params.video?.resolution === '1080p', `运行参数把 1080P 归一为 1080p 后放行（errors=${okCase.errors.length}，值=${JSON.stringify(okCase.params.video?.resolution)}）`)
  const whCase = runParams.validateRunParams({ video: { resolution: '1920x1080' } })
  const whHint = whCase.errors.join(' ')
  check(whCase.errors.length > 0, '运行参数的分辨率键仍拒绝像素串（像素尺寸属合成输出域，不在此键）')
  check(/WxH|像素/.test(whHint), `像素串拒绝文案给出可行动出路（收到：${whHint || '无错误'}）`)
  const outCase = runParams.validateRunParams({ video: { resolution: '360p' } })
  check(outCase.errors.length > 0 && (!RESOLUTION_DOMAIN_HINT || outCase.errors.join(' ').includes(RESOLUTION_DOMAIN_HINT)), `值域外档名拒绝且提示由值域派生（提示含 ${JSON.stringify(RESOLUTION_DOMAIN_HINT ?? '未导出')}）`)

  const settings = projectSettings.validateProjectSettings
  check(settings({ video: { resolution: '480P' } }).length === 0, '项目设置接受等价档形 480P')
  const pxOnTierKey = settings({ video: { resolution: '1080x1920' } })
  check(pxOnTierKey.length > 0 && pxOnTierKey.join(' ').includes('output_size'), `项目设置的画质档键拒收像素串并指路合成落盘键（同键双域已拆，实得 ${pxOnTierKey.join(' / ') || '放行'}）`)
  check(settings({ video: { output_size: '1080x1920' } }).length === 0, '项目设置接受新登记的合成落盘尺寸键 output_size')
  check(settings({ video: { resolution: '2k' } }).length === 0, '项目设置接受值域内的 2k（此前只有三档白名单选不到）')
  const badSettings = settings({ video: { resolution: '999p' } })
  check(badSettings.length > 0 && badSettings.join(' ').includes('480p'), `项目设置拒绝越界档名并在提示里列出当前值域（收到：${badSettings.join(' ') || '无错误'}）`)
}

// ══════════════════════════ 节 3：消费形态分流 ══════════════════════════
async function sectionConsumption(): Promise<void> {
  if (!resolveVideoResolutionConsumption || !canonicalizeResolution || !CAPS_RESOLUTIONS) {
    skip('消费形态出口未就位，分流断言未执行')
    return
  }
  const table: Array<[string, string]> = [
    ['minimax_video', 'tier'],
    ['volcengine_video', 'tier'],
    ['kling_video', 'tier'],
    ['aliyun_bailian_video', 'tier'],
    ['localai_video', 'wh'],
    ['comfyui_video', 'wh'],
    ['openai_video', 'ignored'],
    ['google_video', 'ignored'],
  ]
  for (const [provider, want] of table) {
    check(resolveVideoResolutionConsumption(provider) === want, `${provider} 的分辨率消费形态 = ${want}（实得 ${resolveVideoResolutionConsumption(provider)}）`)
  }
  check(resolveVideoResolutionConsumption('probe_unknown_video') === 'tier', '表外供应商按档位处理（不把未知说成不消费）')

  const { resolveVideoInstanceCapabilities } = await import('../src/services/creation-chat/preflight')
  const localai = resolveVideoInstanceCapabilities('localai_video', 'probe-local', {})
  check(localai.kind === 'endorsed' && localai.caps.resolution === null, `不按档位消费的端点不登记默认档（localai 实得 ${JSON.stringify(localai.kind === 'unverified' ? localai.error.code : localai.caps.resolution)}）`)
  check(localai.kind !== 'unverified' && localai.modelCaps?.resolutions.length === 0 && localai.modelCaps?.defaultResolution === null, 'localai 背书档位集为空（画质候选无从列出，也不该列）')
  const minimax = resolveVideoInstanceCapabilities('minimax_video', 'MiniMax-H3', {})
  check(minimax.kind === 'endorsed' && minimax.caps.resolution === '768p', `minimax 背书默认档为 canonical 小写形态（实得 ${JSON.stringify(minimax.kind === 'endorsed' ? minimax.caps.resolution : minimax.kind)}）`)
  check(minimax.kind === 'endorsed' && JSON.stringify(minimax.modelCaps.resolutions) === JSON.stringify(['768p', '2k']), `minimax H3 档位集 canonical 化（实得 ${minimax.kind === 'endorsed' ? minimax.modelCaps.resolutions.join('|') : minimax.kind}）`)
  const wrongTier = resolveVideoInstanceCapabilities('minimax_video', 'MiniMax-H3', {
    creationCapabilities: { model: 'MiniMax-H3', verified: true, modes: ['i2v'], durations: [5], aspectRatios: ['9:16'], resolution: '480p' },
  })
  check(wrongTier.kind === 'declared' && wrongTier.issue?.code === 'capabilities_unverified' && /768p\/2k/.test(wrongTier.issue?.message ?? ''), `声明越界提示用 canonical 档名（收到：${wrongTier.kind === 'declared' ? (wrongTier.issue?.message ?? '无') : wrongTier.kind}）`)
  const uppercaseDeclared = resolveVideoInstanceCapabilities('minimax_video', 'MiniMax-H3', {
    creationCapabilities: { model: 'MiniMax-H3', verified: true, modes: ['i2v'], durations: [5], aspectRatios: ['9:16'], resolution: '2K' },
  })
  check(uppercaseDeclared.kind === 'declared' && uppercaseDeclared.issue === null && uppercaseDeclared.caps.resolution === '2k', '历史大写声明读侧即归一，不再被误判越界（2K → 2k）')

  // 缺 resolution 按通道形态分流：档位通道缺档是缺口（响亮拒绝），像素通道缺档是事实（放行且不记档）
  const bare = { verified: true, modes: ['t2v'], durations: [5], aspectRatios: ['9:16'] }
  const missingTier = resolveVideoInstanceCapabilities('probe_unknown_video', 'probe-x', { creationCapabilities: { model: 'probe-x', ...bare } })
  check(missingTier.kind === 'declared' && missingTier.issue?.code === 'capabilities_unverified', `按档位消费的通道声明缺 resolution 响亮拒绝（实得 ${missingTier.kind}/${missingTier.kind === 'declared' ? (missingTier.issue?.code ?? '无 issue') : '—'}）`)
  const missingPixel = resolveVideoInstanceCapabilities('localai_video', 'probe-local', { creationCapabilities: { model: 'probe-local', ...bare } })
  check(missingPixel.kind === 'declared' && missingPixel.issue === null && missingPixel.caps.resolution === null, `像素通道声明可不带 resolution：放行且不虚构档位（实得 ${missingPixel.kind}/${missingPixel.kind === 'declared' ? JSON.stringify(missingPixel.caps.resolution) : '—'}）`)

  // 登记表形态与线上字面量形态必须是同一档的双射：归一不该换档，换档必须被看见
  const { mapResolution } = shell
  const pairs: Array<[string, string, readonly string[]]> = [
    ['volcengine_video', 'doubao-seedance-2-0', ['480p', '720p']],
    ['aliyun_bailian_video', 'wan3.0-video', ['480p', '720p', '1080p']],
  ]
  for (const [provider, model, tiers] of pairs) {
    const drift = tiers.filter((t) => canonicalizeResolution((mapResolution as (p: string, r?: string, m?: string) => string)(provider, t, model)) !== t)
    check(drift.length === 0, `${provider}/${model} 线上字面量归一后仍是所选档（漂移：${drift.join('|') || '无'}）`)
    const legacy = tiers.filter((t) => canonicalizeResolution((mapResolution as (p: string, r?: string, m?: string) => string)(provider, t.toUpperCase(), model)) !== t)
    check(legacy.length === 0, `${provider}/${model} 大写旧写法不再换档（漂移：${legacy.join('|') || '无'}）`)
  }

  // MiniMax H3 族逐型号：官方 model 是封闭 enum，档位表在依赖包内登记，此处按表逐值对账、不另抄型号清单
  const { MINIMAX_H3_MODEL_IDS } = await import('@agencys/ai-provider-kit')
  const minimaxTiers = new Map<string, readonly string[]>()
  for (const id of MINIMAX_H3_MODEL_IDS) {
    const r = resolveVideoInstanceCapabilities('minimax_video', id, {})
    check(r.kind === 'endorsed', `${id} 有平台背书档位（实得 ${r.kind}）`)
    const tiers = r.kind === 'endorsed' ? r.modelCaps.resolutions : []
    minimaxTiers.set(id, tiers)
    const drift = tiers.filter((t) => canonicalizeResolution((mapResolution as (p: string, x?: string, m?: string) => string)('minimax_video', t, id)) !== t)
    check(drift.length === 0, `${id} 线上字面量归一后仍是所选档（漂移：${drift.join('|') || '无'}）`)
    const legacy = tiers.filter((t) => canonicalizeResolution((mapResolution as (p: string, x?: string, m?: string) => string)('minimax_video', t.toUpperCase(), id)) !== t)
    check(legacy.length === 0, `${id} 大写旧写法不再换档（漂移：${legacy.join('|') || '无'}）`)
  }
  const twoKOf = (id: string) => (mapResolution as (p: string, x?: string, m?: string) => string)('minimax_video', '2K', id)
  const withTwoK = MINIMAX_H3_MODEL_IDS.filter((id) => minimaxTiers.get(id)?.includes('2k'))
  const withoutTwoK = MINIMAX_H3_MODEL_IDS.filter((id) => !minimaxTiers.get(id)?.includes('2k'))
  check(
    withTwoK.every((id) => twoKOf(id) === '2K'),
    `有 2k 档的型号照发 2K（漏发：${withTwoK.filter((id) => twoKOf(id) !== '2K').join(' / ') || '无'}）`,
  )
  check(withoutTwoK.length > 0 && withoutTwoK.every((id) => twoKOf(id) === '768P'), `无 2k 档的型号收到 2K 意图收敛 768P，不把厂商必拒的档发出去（越界：${withoutTwoK.filter((id) => twoKOf(id) !== '768P').join(' / ') || '无'}）`)
  const maxCaps = resolveVideoInstanceCapabilities('minimax_video', 'MiniMax-H3-Max', {})
  check(maxCaps.kind === 'endorsed' && !maxCaps.modelCaps.durations.includes(4) && maxCaps.modelCaps.durations.includes(5), 'Max 时长下界 5s（4 秒不进背书档）')
  const stray = resolveVideoInstanceCapabilities('minimax_video', 'MiniMax-H3-Pro', {})
  check(stray.kind === 'unverified', `表外 H3 变体不沿用兄弟型号的档位（实得 ${stray.kind}）`)

  const localaiTier = videoTier.reconcileVideoTiers('localai_video', 'probe-local', { duration: 5, resolution: '720p' })
  check(localaiTier.resolution === '720p', 'localai 不改用户给的值（原值透传，改值与否由诊断说明）')
  check(/像素|WxH/.test(localaiTier.diagnostic ?? '') && /档位/.test(localaiTier.diagnostic ?? ''), `localai 收到档位形态时响亮上报「不按档位消费」（诊断：${localaiTier.diagnostic ?? '无'}）`)
  const openaiTier = videoTier.reconcileVideoTiers('openai_video', 'probe-sora', { duration: 5, resolution: '1080p' })
  check(/不会下发|不消费/.test(openaiTier.diagnostic ?? ''), `请求体不读分辨率的端点留诊断，账上不装作发了档位（诊断：${openaiTier.diagnostic ?? '无'}）`)
  const minimaxTier = videoTier.reconcileVideoTiers('minimax_video', 'MiniMax-H3', { duration: 5, resolution: '768p' })
  check(minimaxTier.diagnostic === null && minimaxTier.resolution === '768P' && minimaxTier.adjustments.length === 1, `按档位消费的端点仍走实发对账且无多余诊断（实发 ${minimaxTier.resolution}，台账 ${minimaxTier.adjustments.length} 条）`)
}

// ══════════════════════════ 节 4：启动表单候选不再撒假档 ══════════════════════════
async function sectionPrefill(): Promise<void> {
  const { resolveVideoResolutionConsumption: consumption } = shell
  if (typeof consumption !== 'function') {
    skip('消费形态出口未就位，预填候选断言未执行')
    return
  }
  const { initDb, db } = await import('../src/db')
  const { apiConfigs, projects } = await import('../src/db/schema')
  const { eq } = await import('drizzle-orm')
  const { resolveRunPrefill } = await import('../src/services/run-prefill')
  await initDb()
  const t = Date.now()
  const [proj] = await db
    .insert(projects)
    .values({
      name: 'probe-resolution-domain',
      genre: 'drama_short',
      brief: null,
      templateKey: 'mengbao-episode',
      status: 'active',
      settings: '{}',
      tags: '[]',
      createdAt: t,
      updatedAt: t,
    } as never)
    .returning({ id: projects.id })
  const pid = (proj as { id: number }).id
  const seedVideo = async (providerKey: string, model: string): Promise<void> => {
    await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, 'video'))
    await db.insert(apiConfigs).values({
      name: `rd-${providerKey}`,
      providerKey,
      serviceType: 'video',
      apiKeyRef: 'env:PROBE_RD_KEY',
      baseUrl: 'http://localhost:0/offline',
      model,
      extra: '{}',
      pricing: '{}',
      isActive: 1,
      isDefault: 1,
      priority: 0,
      createdAt: t,
      updatedAt: t,
    } as never)
  }

  await seedVideo('volcengine_video', 'doubao-seedance-2-0')
  // 预填的档位候选只由「模板是否含视频步骤」与后端实例背书决定，样本取在册短剧模板（genre 与本项目一致）
  const volc = (await resolveRunPrefill(pid, 'mengbao-episode')).overrides.video
  check(volc?.consumption === 'tier' && JSON.stringify(volc?.selectableResolutions) === JSON.stringify(['480p', '720p', '1080p', '4k']), `火山候选 = 背书档位（实得 ${volc?.selectableResolutions.join('|') ?? 'null'}）`)
  check(volc?.defaultResolution === '720p', `火山推荐默认落在候选内（实得 ${JSON.stringify(volc?.defaultResolution)}）`)

  await seedVideo('minimax_video', 'MiniMax-H3')
  const mm = (await resolveRunPrefill(pid, 'mengbao-episode')).overrides.video
  check(JSON.stringify(mm?.selectableResolutions) === JSON.stringify(['768p', '2k']), `背书档位与旧输入白名单无交集时如实给出该家档位，不再回落成一套选不到的假档（实得 ${mm?.selectableResolutions.join('|') ?? 'null'}）`)
  check(mm?.defaultResolution === '768p', `minimax 默认档由值域真源给出（实得 ${JSON.stringify(mm?.defaultResolution)}）`)

  await seedVideo('localai_video', 'probe-local')
  const la = (await resolveRunPrefill(pid, 'mengbao-episode')).overrides.video
  check(la?.consumption === 'wh' && (la?.selectableResolutions.length ?? -1) === 0 && la?.defaultResolution === null, `像素端点不给档位候选（consumption=${la?.consumption}，候选 ${la?.selectableResolutions.length ?? 'null'} 项）`)
  check(!!la && !('resolutions' in la), '预填只给一份档位候选，不再并存「展示档位」与「可选档位」两套口径')

  await seedVideo('mystery_video', 'probe-x')
  check((await resolveRunPrefill(pid, 'mengbao-episode')).overrides.video === null, '未登记模型仍不背书（fail-closed 不变）')
  await db.delete(apiConfigs).where(eq(apiConfigs.serviceType, 'video'))
  await db.delete(projects).where(eq(projects.id, pid))
}

// ══════════════════════════ 节 5：棘轮（第二份值域不复活） ══════════════════════════
/** 把注释与块注释就地抹白（保留换行），使文档串里的示例档名不参与匹配、行号不漂移 */
function blankComments(src: string): string {
  const blank = (m: string): string => m.replace(/[^\n]/g, ' ')
  return src
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1')
}

/** 第二份档位值域的两种现役形态：档名文本（数组元素 / 联合类型 / 下拉值 / 提示串）、档名交替（校验正则） */
const TIER_TOKEN = /\b(?:480|720|768|1080)[pP]\b/
const TIER_ALTERNATION = /\b(?:480|720|768|1080)\s*\|\s*(?:480|720|768|1080)/
const TIER_CLASS_ARRAY = /\[\s*(?:['"][1-4][kK]['"]\s*,|['"][1-4][kK]['"]\s*\])/

/**
 * 就地豁免标记：某行的档名是「示例文本本身的数据」（如一句话任务的示例句），不是第二份值域。
 * 与注释指针门禁同一约定——标记后必须紧跟理由，光写标记不写理由不豁免。
 */
const TIER_LITERAL_OK = /tier-literal-ok\s+\S/

function findDomainCopies(raw: string): string[] {
  const src = blankComments(raw)
  const rawLines = raw.split('\n')
  const hits: string[] = []
  src.split('\n').forEach((line, i) => {
    if (TIER_LITERAL_OK.test(rawLines[i] ?? '')) return
    if (TIER_TOKEN.test(line)) hits.push(`L${i + 1} 档名文本：${line.trim().slice(0, 100)}`)
    else if (TIER_ALTERNATION.test(line)) hits.push(`L${i + 1} 校验正则枚举档位：${line.trim().slice(0, 100)}`)
    else if (TIER_CLASS_ARRAY.test(line)) hits.push(`L${i + 1} 档名数组抄写：${line.trim().slice(0, 100)}`)
  })
  return hits
}

function listSources(dir: string, exts: string[]): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...listSources(full, exts))
    else if (exts.some((e) => name.endsWith(e))) out.push(full)
  }
  return out
}

async function sectionRatchet(): Promise<void> {
  // 探测器负例自证：命中/不命中都要有样本，否则「0 命中」可能只是探测器恒假
  check(findDomainCopies(`const A = ['480p', '720p']`).length > 0, '变异样本「档名数组」被判为第二份值域')
  check(
    findDomainCopies(`const ok = /^(480|720|1080)p$/.test(s)`).some((h) => h.includes('校验正则')),
    '变异样本「档位交替正则」被判为第二份值域',
  )
  check(findDomainCopies(`const u = '768P'`).length > 0, '变异样本「大写档名」同样命中（大小写抄写也算）')
  check(
    findDomainCopies(`const tiers = ['2k', '4k']`).some((h) => h.includes('档名数组抄写')),
    '变异样本「纯档名数组（无 p 形）」也被命中',
  )
  const clean = [`// 合成基线 1080p：px = val/100 × 1080`, `.card { width: 720px; height: 1080px }`, `const size = '1280x720'`, `const quota = 64 * 1024 // 512KB`, `const key = 'employee_ref'`, `const PREVIEW_SCALE = FRAME_H / 1080`, `<Modal :width="480" title="扩写" />`, `const ANALYSIS_FRAME_WIDTH = 768`].join('\n')
  check(findDomainCopies(clean).length === 0, `反例样本（注释/CSS 像素/像素串/容量数/裸高度数字/弹窗宽度）不命中：${findDomainCopies(clean).join(' | ') || '零命中'}`)
  // 豁免标记自身也要有正反两向：漏实现（恒放行）与过宽（无理由也豁免）都得被看见
  check(findDomainCopies(`const H = '例：第 3 集，720p' // tier-literal-ok 示例句里的档名是用户输入数据`).length === 0, '带理由的示例豁免生效（该行不再算第二份值域）')
  check(findDomainCopies(`const A = ['480p', '720p'] // tier-literal-ok`).length > 0, '只写标记不写理由不豁免（抄值域仍可被拦）')

  const roots = [join(REPO_ROOT, 'apps', 'server', 'src'), join(REPO_ROOT, 'apps', 'web', 'src')]
  for (const root of roots) {
    const files = listSources(root, ['.ts', '.vue'])
    check(files.length > 20, `${relative(REPO_ROOT, root)} 扫描面命中 ${files.length} 个文件（目录改名不会静默零命中）`)
    const offenders: string[] = []
    for (const file of files) {
      const hits = findDomainCopies(readFileSync(file, 'utf8'))
      if (hits.length) offenders.push(`${relative(REPO_ROOT, file)} ${hits[0]}`)
    }
    check(offenders.length === 0, `${relative(REPO_ROOT, root)} 无第二份档位值域（命中 ${offenders.length} 处：${offenders.slice(0, 4).join(' ; ') || '无'}）`)
  }
  // 值域出口必须真的被引用，否则「同源」只是注释
  const preflightSrc = readFileSync(join(REPO_ROOT, 'apps', 'server', 'src', 'services', 'creation-chat', 'preflight.ts'), 'utf8')
  const preflightCode = blankComments(preflightSrc)
  check(/\bresolveVideoResolutionConsumption\s*\(/.test(preflightCode), '预检按消费形态分流（调用了 resolveVideoResolutionConsumption）')
  check(!/\[\s*c\.resolution\s*\]/.test(preflightCode), '画质候选不再由单档抄写拼出（旧形态 [c.resolution] 不得复活）')
}

// ══════════════════════════ 节 6：像素串方言同源 ══════════════════════════
/**
 * 第二份像素串方言的形状：正则里「数字类 + `x`/`×` 分隔 + 数字类」。数字类写成 `\\d` 或 `[0-9]`
 * 都算（量词、捕获组、`\s*` 允许在两侧 12 字符内），字符串式 RegExp 同形命中。
 * 只看 `\d`/`[0-9]` 转义本身，所以 CSS 的 `10px`、`sha256`、`Math.max(0, x - 1)` 不会误报。
 */
const WH_DIALECT = /(?:\\d|\[0-9\])[^/\n]{0,12}[x×][^/\n]{0,12}(?:\\d|\[0-9\])/

/** 就地豁免：某行的「数字 x 数字」是别的数据域的形（如画幅标签缩写），标记后必须紧跟理由 */
const WH_DIALECT_OK = /wh-dialect-ok\s+\S/

function findPixelDialects(raw: string): string[] {
  const rawLines = raw.split('\n')
  const hits: string[] = []
  blankComments(raw)
    .split('\n')
    .forEach((line, i) => {
      if (WH_DIALECT_OK.test(rawLines[i] ?? '')) return
      if (WH_DIALECT.test(line)) hits.push(`L${i + 1} 自写像素串方言：${line.trim().slice(0, 100)}`)
    })
  return hits
}

/**
 * `WxH` 的形状判定样本：合法侧覆盖等价写法（全角 `×`、空格、大写 X），非法侧必须把
 * 「画幅比缩写」（`9x16`）和「别的分隔符」挡在外面——它们混进来就等于把比例存成输出尺寸。
 */
const PIXEL_FORMS: Array<[string, boolean]> = [
  ['1080x1920', true],
  ['832x1248', true],
  [' 1080 × 1920 ', true],
  ['1920X1080', true],
  ['10x10', true],
  ['720p', false],
  ['4k', false],
  ['9x16', false],
  ['16x9', false],
  ['1080', false],
  ['1080-1920', false],
  ['1080x1920x60', false],
  ['1024*1024', false],
  ['0x1920', false],
  ['', false],
]

async function sectionPixel(): Promise<void> {
  check(typeof parsePixelSize === 'function' && typeof parseComposePixelSize === 'function' && typeof parseVendorPixelSize === 'function' && typeof requireComposePixelSize === 'function', '像素串有唯一解析出口（parsePixelSize / parseComposePixelSize / parseVendorPixelSize / requireComposePixelSize 都在接入层）')
  if (!parsePixelSize || !parseComposePixelSize || !parseVendorPixelSize || !isPixelSizeForm || !requireComposePixelSize) {
    skip('像素串出口未就位，形级别断言未执行')
    return
  }
  for (const [raw, want] of PIXEL_FORMS) {
    const got = parsePixelSize(raw)
    check((got !== null) === want, `像素串形态判定 ${JSON.stringify(raw)} → ${want ? '合法' : '不合法'}（实得 ${got ? `${got.width}x${got.height}` : 'null'}）`)
    check(isPixelSizeForm(raw) === (got !== null), `${JSON.stringify(raw)} 的形态判定与取数出口一致（isPixelSizeForm=${isPixelSizeForm(raw)}）`)
    if (want) check(parseTierSpelling?.(raw) === null, `合法像素串 ${JSON.stringify(raw)} 不被当成档位收下`)
  }
  check(parseComposePixelSize('1080x1920')?.height === 1920, '合成输出域接受偶数像素串（1080x1920）')
  check(parseComposePixelSize('1081x1920') === null, `合成输出域拒绝奇数宽（实得 ${JSON.stringify(parseComposePixelSize('1081x1920'))}）`)
  check(parseComposePixelSize('1080x1919') === null, '合成输出域拒绝奇数高（1080x1919）')
  check(parseComposePixelSize('9x16') === null, '合成输出域不收画幅比缩写（9x16 不是像素尺寸）')
  const vendor = parseVendorPixelSize('1024*1024')
  check(vendor?.width === 1024 && vendor?.height === 1024, `供应商侧乘号写法在读侧归一（1024*1024 → ${vendor ? `${vendor.width}x${vendor.height}` : 'null'}）`)
  check(parseVendorPixelSize('832x1248') !== null, '供应商侧同样接受常规 x 写法（归一不替换原方言）')
  check(parseVendorPixelSize('9*16') === null, '乘号归一不放宽「每侧至少两位」下界（9*16 仍非像素尺寸）')

  const compose = await import('../src/services/creation/gen/params')
  const thrown = (fn: () => unknown): string => {
    try {
      fn()
      return ''
    } catch (e) {
      return e instanceof Error ? e.message : String(e)
    }
  }
  const oddMsg = thrown(() => compose.parseResolution('1081x1920'))
  check(/偶数/.test(oddMsg), `合成参数对奇数宽高响亮拒绝（收到：${oddMsg || '未抛错'}）`)
  const shapeMsg = thrown(() => compose.parseResolution('1080'))
  check(/WxH/.test(shapeMsg), `合成参数对非像素串给出形示例（收到：${shapeMsg || '未抛错'}）`)
  check(compose.parseResolution(' 1080 × 1920 ')?.width === 1080, '合成参数与出口共用同一方言（全角 × 与空格不再各说各话）')

  const settings = projectSettings.validateProjectSettings
  check(settings({ image: { size: '9x16' } }).length === 1, `画幅比缩写不被当图片尺寸存进设置（实得 ${settings({ image: { size: '9x16' } }).length} 条）`)
  check(settings({ image: { size: '832*1248' } }).length === 1, '设置面仍只认 x 写法：乘号容错只发生在读供应商配置处')
  const oddOnCompose = settings({ video: { output_size: '1081x1920' } })
  check(
    oddOnCompose.some((m) => /偶数/.test(m)),
    `设置面对奇数落盘尺寸报「需为偶数」而非笼统格式错（收到：${oddOnCompose.join(' / ') || '无错误'}）`,
  )
  const tierOnCompose = settings({ video: { output_size: '720p' } })
  check(
    tierOnCompose.some((m) => /resolution/.test(m)),
    `落盘尺寸键收到画质档位时指回画质档键（两键互指，实得 ${tierOnCompose.join(' / ') || '无错误'}）`,
  )
  const hot = runParams.validateRunParams({ image: { size: '1080x1920' } })
  check(hot.errors.length === 0 && hot.params.image?.size === '1080x1920', `热调白名单与设置面同一方言校验（实得 errors=${hot.errors.length}）`)

  // 方言抄写棘轮：命中与不命中都要有变异样本，否则「零命中」可能只是探测器恒假
  check(findPixelDialects(`const m = /^(\\d+)x(\\d+)$/.exec(s)`).length > 0, '变异样本「数字类 + x + 数字类」被判为第二份像素方言')
  check(findPixelDialects(`if (/^\\d{2,5}\\s*[x×]\\s*\\d{2,5}$/i.test(v)) return null`).length > 0, '变异样本「全角 × 与空格的自写方言」也被命中')
  check(findPixelDialects(`const ok = /^[0-9]{3,4}x[0-9]{3,4}$/.test(t)`).length > 0, '变异样本「字符类 [0-9] 换写」同样命中（换个写法绕不过棘轮）')
  check(findPixelDialects(`const re = new RegExp('^(\\\\d+)x(\\\\d+)$')`).length > 0, '变异样本「字符串形式的 RegExp 方言」也被命中')
  const whClean = [`const re = /^\\d{4}-\\d{2}-\\d{2}$/`, `const px = 1080`, `.card { padding: 10px 11px; width: 720px }`, `sha256: text('sha256'),`, `const left = Math.max(0, x - 1)`, `const ratio = '9:16'`, `const color = '0x' + hex.slice(1)`, `// 例：resolution 写 1080x1920`, `const tier = '720p'`].join('\n')
  check(findPixelDialects(whClean).length === 0, `反例样本（日期/CSS 像素/裸数字/减法/比例冒号/十六进制/注释/档名）不命中：${findPixelDialects(whClean).join(' | ') || '零命中'}`)
  check(findPixelDialects(`const slug = /^\\d+x\\d+$/.test(t) // wh-dialect-ok 画幅标签的缩写形，不是像素尺寸域`).length === 0, '带理由的就地豁免生效（该行的数字 x 数字不算方言抄写）')
  check(findPixelDialects(`const m = /^(\\d+)x(\\d+)$/.exec(s) // wh-dialect-ok`).length > 0, '只写标记不写理由不豁免（抄方言仍可被拦）')

  const roots = [join(REPO_ROOT, 'apps', 'server', 'src'), join(REPO_ROOT, 'apps', 'web', 'src')]
  for (const root of roots) {
    const files = listSources(root, ['.ts', '.vue'])
    check(files.length > 20, `${relative(REPO_ROOT, root)} 像素方言扫描面命中 ${files.length} 个文件（目录改名不会静默零命中）`)
    const offenders: string[] = []
    for (const file of files) {
      const hits = findPixelDialects(readFileSync(file, 'utf8'))
      if (hits.length) offenders.push(`${relative(REPO_ROOT, file)} ${hits[0]}`)
    }
    check(offenders.length === 0, `${relative(REPO_ROOT, root)} 无第二份像素串方言（命中 ${offenders.length} 处：${offenders.slice(0, 5).join(' ; ') || '无'}）`)
  }

  // 拒绝文案也得单点：两处各写一份时，改一处就让另一处的使用者继续看到旧说法
  const REJECT_MSG = '宽高需为正偶数'
  const msgOwners: string[] = []
  for (const root of roots) {
    for (const file of listSources(root, ['.ts', '.vue'])) {
      if (readFileSync(file, 'utf8').includes(REJECT_MSG)) msgOwners.push(relative(REPO_ROOT, file))
    }
  }
  check(msgOwners.length === 1, `合成域奇数拒绝文案单点声明（命中 ${msgOwners.length} 个文件：${msgOwners.join(' , ') || '无'}）`)

  check(requireComposePixelSize('1080x1920').width === 1080, '单点拒绝出口放行合法偶数尺寸（1080x1920 → 1080）')
  check(thrown(() => requireComposePixelSize('1081x1920')).includes('宽高需为正偶数'), `奇数宽走「改一个数字」这条出路（实得 ${thrown(() => requireComposePixelSize('1081x1920'))}）`)
  check(thrown(() => requireComposePixelSize('720p')).includes('需 WxH'), `档位串走「改格式」这条出路（实得 ${thrown(() => requireComposePixelSize('720p'))}）`)
  for (const rel of ['src/pipeline/actions/ffmpeg-merge/index.ts', 'src/services/creation/gen/params.ts']) {
    const code = blankComments(readFileSync(join(REPO_ROOT, 'apps', 'server', rel), 'utf8'))
    check(/\brequireComposePixelSize\s*\(/.test(code), `${rel} 调用单点拒绝出口（内联拒绝不得复活）`)
  }
}

// ══════════════════════════ 节 7：一键两义拆键 ══════════════════════════
/**
 * `settings.video.resolution` 过去同时承载两种语义：发给供应商的画质档位，以及合成落盘的像素尺寸。
 * 于是项目里存 `1080x1920` 会被当档位原样下发给只认档位的通道，存 `720p` 又会被合成侧当尺寸读。
 * 现在合成域另有其键 `settings.video.output_size`（与 `image.size` 同形），档位键只收档位；
 * 合成读侧对「把像素串写在档位键上」的存量保持兼容，读序单点声明在 output-size 模块。
 */
type MergeSizeInput = { approved?: string; stepValue?: unknown; videoCfg?: Record<string, unknown> }
let resolveMergeOutputSize: ((input: MergeSizeInput) => string) | undefined
try {
  const mod: Record<string, unknown> = await import('../src/pipeline/actions/ffmpeg-merge/output-size')
  resolveMergeOutputSize = mod.resolveMergeOutputSize as ((input: MergeSizeInput) => string) | undefined
} catch {
  resolveMergeOutputSize = undefined
}

const settingsErrs = (video: Record<string, unknown>): string[] => projectSettings.validateProjectSettings({ video })

async function sectionKeysplit(): Promise<void> {
  // 写侧：档位键不再代收像素串，且报错要给出路（点名合成键），否则用户只知道「非法」不知道改哪
  const pxOnTierKey = settingsErrs({ resolution: '1080x1920' })
  check(pxOnTierKey.length > 0 && pxOnTierKey.some((e) => e.includes('output_size')), `档位键收到像素串被点名指向合成键（实得 ${pxOnTierKey.join('；') || '放行'}）`)
  check(settingsErrs({ resolution: '720p' }).length === 0, '档位键照常收 canonical 档（720p）')
  check(settingsErrs({ resolution: '720P' }).length === 0, '档位键收等价写法并归形（720P 不判非法）')
  check(
    settingsErrs({ resolution: '1081x1920' }).some((e) => e.includes('output_size')),
    '档位键对奇数像素串也不代收（不给「改偶数」提示，因为它压根不收像素）',
  )
  check(settingsErrs({ resolution: 'bogus' }).length > 0, '档位键仍拒值域外档名（拆键没把闸门拆成恒真）')

  // 写侧：合成键只收偶数像素串
  check(settingsErrs({ output_size: '1080x1920' }).length === 0, '合成键收偶数像素串（1080x1920）')
  const oddOut = settingsErrs({ output_size: '1081x1920' })
  check(
    oddOut.some((e) => e.includes('偶数')),
    `合成键拒绝奇数边长并说清规则（实得 ${oddOut.join('；') || '放行'}）`,
  )
  const tierOut = settingsErrs({ output_size: '720p' })
  check(
    tierOut.some((e) => e.includes('resolution')),
    `合成键拒绝档位并点名档位键（实得 ${tierOut.join('；') || '放行'}）`,
  )
  check(settingsErrs({ output_size: 'bogus' }).length > 0, '合成键仍拒非像素串（新键不是橡皮图章）')

  // 读侧：读序单点
  check(typeof resolveMergeOutputSize === 'function', '合成输出尺寸读序有单点出口（resolveMergeOutputSize 已就位）')
  if (resolveMergeOutputSize) {
    const pick = resolveMergeOutputSize
    check(pick({ stepValue: '1280x720', videoCfg: { output_size: '1080x1920' } }) === '1280x720', `步级 resolution 优先于设置里的合成键（实得 ${pick({ stepValue: '1280x720', videoCfg: { output_size: '1080x1920' } })}）`)
    check(pick({ approved: '720x1280', stepValue: '1280x720', videoCfg: { output_size: '1920x1080' } }) === '720x1280', '严格批准的尺寸最高优先')
    check(pick({ videoCfg: { output_size: '832x480', resolution: '1080x1920' } }) === '832x480', '合成键优先于存量写在档位键上的像素串')
    check(pick({ videoCfg: { resolution: '1080x1920' } }) === '1080x1920', '存量把像素写在档位键上的项目照旧出原尺寸（读侧兼容，不静默改画幅）')
    check(pick({ videoCfg: { resolution: '720p' } }) === '1080x1920', `档位不被当合成尺寸用（回落默认而非抛非法，实得 ${pick({ videoCfg: { resolution: '720p' } })}）`)
    check(pick({}) === '1080x1920', '无任何来源时用出厂默认尺寸')
    check(pick({ videoCfg: { resolution: '1081x1920' } }) === '1081x1920', '存量奇数像素串不静默改成偶数（交给拒绝出口报偶数规则）')
    check(pick({ stepValue: '', videoCfg: { output_size: '' } }) === '1080x1920', '空串视为未设置（回落默认，不把空串喂给编码器）')
    // 接线核验：出口存在不等于被用
    const mergeIdx = blankComments(readFileSync(join(REPO_ROOT, 'apps', 'server', 'src', 'pipeline', 'actions', 'ffmpeg-merge', 'index.ts'), 'utf8'))
    check(/\bresolveMergeOutputSize\s*\(/.test(mergeIdx), '合成动作调用单点读序出口（内联读序不得复活）')
    check(!mergeIdx.includes("'1080x1920'"), '合成动作不再自带默认尺寸字面量（默认随读序出口单点声明）')
    const outSizeSrc = readFileSync(join(REPO_ROOT, 'apps', 'server', 'src', 'pipeline', 'actions', 'ffmpeg-merge', 'output-size.ts'), 'utf8')
    check((outSizeSrc.match(/'1080x1920'/g) ?? []).length === 1, `默认尺寸只声明一次（实得 ${(outSizeSrc.match(/'1080x1920'/g) ?? []).length} 处）`)
  } else {
    skip('合成读序出口未就位，读序与接线断言未执行')
  }

  // 热调面同步：新键可覆盖、旧键给出路
  const rpOk = runParams.validateRunParams({ video: { output_size: '1080x1920' } })
  check(rpOk.errors.length === 0 && rpOk.params.video?.['output_size'] === '1080x1920', `热调可覆盖合成尺寸（实得 errors=${rpOk.errors.length} 值=${JSON.stringify(rpOk.params.video?.['output_size'] ?? null)}）`)
  check(runParams.validateRunParams({ video: { output_size: '720p' } }).errors.length > 0, '热调的合成键只收像素串（档位不收）')
  const rpTier = runParams.validateRunParams({ video: { resolution: '1080x1920' } })
  check(
    rpTier.errors.some((e) => e.includes('output_size')),
    `热调档位键收到像素时点名新键（实得 ${rpTier.errors.join('；') || '放行'}）`,
  )
  check(runParams.validateRunParams({ video: { resolution: '480P' } }).errors.length === 0, '热调档位键仍收等价档名并归形')
}

/**
 * 模板 `defaults` 块的校验闸：与项目 settings 同一批字段判定，只是块名不同。
 * 落点在 loader 的文本校验里（保存 / 发布 / Agent 合成 / CI 都走这条），因此
 * 报错前缀必须是 `defaults.` —— 模板 YAML 里没有 `settings` 这段，指错地方等于让人白找。
 */
const tplYaml = (defaultsBlock: string): string => ['key: probe-tplgate-fixture', 'name: 探针夹具', 'steps:', '  - key: s1', '    action: literal', '    inputs: {}', 'defaults:', defaultsBlock].join('\n')

async function sectionTplGate(): Promise<void> {
  const loader: { validateTemplateText: (t: string, k?: string) => { errors: string[] } } = await import('../src/pipeline/loader')
  const defaultsErrs = (block: string): string[] => loader.validateTemplateText(tplYaml(block), 'probe-tplgate-fixture').errors

  const pxOnTier = defaultsErrs('  video:\n    resolution: 1080x1920')
  check(pxOnTier.some((e) => e.includes('defaults.video.resolution')) && pxOnTier.some((e) => e.includes('output_size')), `模板档位键收到像素串：按 defaults 路径点名合成键（实得 ${pxOnTier.join('；') || '放行'}）`)
  check(defaultsErrs('  video:\n    resolution: 720p').length === 0, `模板照常收档位（实得 ${defaultsErrs('  video:\n    resolution: 720p').join('；') || '放行'}）`)
  check(defaultsErrs('  video:\n    output_size: 1080x1920').length === 0, `模板合成键收偶数像素串（实得 ${defaultsErrs('  video:\n    output_size: 1080x1920').join('；') || '放行'}）`)
  const odd = defaultsErrs('  video:\n    output_size: 1081x1920')
  check(
    odd.some((e) => e.includes('偶数')),
    `模板合成键拒绝奇数边长（实得 ${odd.join('；') || '放行'}）`,
  )
  check(defaultsErrs('  video:\n    resolution: bogus').length > 0, '模板闸门不是橡皮图章（值域外档名照样拒）')
  check(defaultsErrs('  llm:\n    temperature: hot').length > 0, '闸门面覆盖整张白名单，不止 video 组')
  check(defaultsErrs('  continuity:\n    max_render_chars: 1200').length === 0, '未登记的 defaults 块放行（出厂连续性模板不受牵连）')
  check(defaultsErrs('  video: not-an-object').length > 0, 'defaults.video 写成标量照样报错')

  // 落点唯一：判定在 loader 的文本校验里调一次，脚本侧不得再抄一份规则
  const loaderSrc = blankComments(readFileSync(join(REPO_ROOT, 'apps', 'server', 'src', 'pipeline', 'loader.ts'), 'utf8'))
  const calls = (loaderSrc.match(/\bvalidateSettingsBlock\s*\(/g) ?? []).length
  check(calls === 1, `defaults 校验在 loader 只落一处（实得 ${calls} 处）`)
  const ciSrc = readFileSync(join(REPO_ROOT, 'apps', 'server', 'scripts', 'validate-templates.ts'), 'utf8')
  check(!/\bvalidateSettingsBlock\s*\(/.test(ciSrc), 'CI 校验器不自建第二道 defaults 闸，靠 loader 复用')

  // 出厂模板必须在新闸下全绿，否则这道闸等于把现网包判红
  const tplDir = join(REPO_ROOT, 'workspace', 'templates')
  const files = readdirSync(tplDir).filter((f) => /^[\w-]+\.ya?ml$/.test(f))
  check(files.length > 0, `出厂模板可读（实得 ${files.length} 份）`)
  const shipped: string[] = []
  for (const f of files) {
    for (const e of loader.validateTemplateText(readFileSync(join(tplDir, f), 'utf8'), f.replace(/\.ya?ml$/, '')).errors) {
      if (e.includes('defaults.')) shipped.push(`${f}: ${e}`)
    }
  }
  check(shipped.length === 0, `出厂模板 defaults 全过新闸（实得 ${shipped.length} 条：${shipped.slice(0, 3).join(' / ') || '无'}）`)
}

await (async () => {
  const sections = ['domain', 'spelling', 'consumption', 'prefill', 'ratchet', 'pixel', 'keysplit', 'tplgate'] as const
  const runners: Record<string, () => Promise<void>> = {
    domain: sectionDomain,
    spelling: sectionSpelling,
    consumption: sectionConsumption,
    prefill: sectionPrefill,
    ratchet: sectionRatchet,
    pixel: sectionPixel,
    keysplit: sectionKeysplit,
    tplgate: sectionTplGate,
  }
  const { runSections } = await import('./probe-lib')
  await runSections({ log, title: 'RESOLUTION-DOMAIN', checker, sections, runners, cleanup })
})()
