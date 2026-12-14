/**
 * 探针（参考图驱动：asset-ref / 能力声明 / 首帧匹配 / 降级路径 / 契约参数位）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-m6.ts [--section=asset-ref|capability|match|degrade|contract]
 *
 * 隔离策略：CSTUDIO_ROOT / CSTUDIO_DATA / CSTUDIO_WORKSPACE 指向一次性临时目录
 * （独立 studio.db + workspace），不触碰开发库（同 probe-m3/m4）。零网络、零计费。
 *
 * section（默认 all）：
 *   asset-ref  资产图 → data URI：mime 链 / 8MB 守卫 / 缺文件与非图报错 / step 级缓存（删源文件复测）
 *   capability 适配器能力声明矩阵：图片 7 家 / 视频 5 家（声明必须与实现一致）
 *   match      buildFirstFrameIndex（shotId 匹配，非图/损坏行跳过）+ pickPromptText（prompt_field 回退链）
 *   degrade    none 家请求形态：referenceImages / firstFrameUrl 均不注入（降级路径的请求面覆盖）
 *   contract   端点解析与参数位：gemini 参考图透传 + apiKey 解析；pollinations 首/尾帧字段就位
 *
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..', '..') // apps/server/scripts -> 仓库根

// ---- 隔离环境：必须在任何 src 模块加载前设置 ----
// 清理历史残留：libsql 在 Windows 下不释放文件句柄（close 后仍 EBUSY）——本进程退出时 db 文件必留；
// 本次运行在创建自己的目录前清掉旧的（占用中则跳过，自动收敛为最多一份）。
import { sweepStaleProbeTempDirs, writeProbePidSentinel } from './probe-lib'

const TMP_PREFIX = 'acs-probe-m6-'
// 清理历史残留（跳过存活并行探针目录，避免并行 --jobs≥2 下嵌套回归子探针与顶层同名探针互删 SQLite 库）
sweepStaleProbeTempDirs(TMP_PREFIX)
const TMP = mkdtempSync(join(tmpdir(), TMP_PREFIX))
writeProbePidSentinel(TMP)
process.env.CSTUDIO_ROOT = REPO_ROOT
process.env.CSTUDIO_DATA = join(TMP, 'data')
process.env.CSTUDIO_WORKSPACE = join(TMP, 'workspace')
mkdirSync(process.env.CSTUDIO_DATA, { recursive: true })
mkdirSync(process.env.CSTUDIO_WORKSPACE, { recursive: true })

const SECTIONS = ['asset-ref', 'capability', 'match', 'degrade', 'contract'] as const

async function main(): Promise<void> {
  // src 模块全部动态加载（环境变量已隔离）
  const { db, initDb, sqlite } = await import('../src/db')
  const { createLogger } = await import('../src/logger')
  const { apiConfigs, assets, projects } = await import('../src/db/schema')

  const log = createLogger('probe-m6')
  let failed = 0
  const check = (cond: boolean, msg: string): void => {
    if (cond) log.info(`  PASS  ${msg}`)
    else {
      failed += 1
      log.error(`  FAIL  ${msg}`)
    }
  }
  const errOf = async (fn: () => Promise<unknown>): Promise<unknown> => {
    try {
      await fn()
      return null
    } catch (err) {
      return err
    }
  }

  // ---- setup：隔离库 + 种子（api_configs 三家 / 密钥 env / 项目行） ----
  await initDb()
  process.env.PROBE_M6_KEY = 'probe-m6-key'
  const t0 = Date.now()
  const cfg = (providerKey: string, serviceType: string, isDefault: number, priority: number) => ({
    providerKey,
    serviceType,
    name: `probe-${providerKey}`,
    baseUrl: 'http://127.0.0.1:9', // 仅解析用，不发起请求（零网络）
    apiKeyRef: 'env:PROBE_M6_KEY',
    extra: '{}',
    pricing: '{}',
    priority,
    isDefault,
    isActive: 1,
    createdAt: t0,
    updatedAt: t0,
  })
  await db.insert(apiConfigs).values([
    cfg('gemini_image', 'image', 1, 0),
    cfg('openai_image', 'image', 0, 5),
    cfg('openai_video', 'video', 1, 0),
  ])
  const pid = (
    await db
      .insert(projects)
      .values({ name: 'M6 探针项目', genre: 'other', templateKey: 'mengbao-episode', settings: '{}', tags: '[]', createdAt: t0, updatedAt: t0 })
      .returning()
  )[0]!.id

  // ================= 分节 =====================

  const sectionAssetRef = async (): Promise<void> => {
    const { MAX_REF_IMAGE_BYTES, assetToDataUri } = await import('../src/services/asset-ref')
    const { absPathOf, ensureProjectDirs, registerAsset, relPathOf } = await import('../src/services/storage')
    ensureProjectDirs(pid)

    // 小 PNG：PNG 魔数 8 字节（转换不校验内容，仅验证链路）
    const pngBytes = Buffer.from('89504e470d0a1a0a', 'hex')
    const rel = relPathOf(pid, 'shot_image', 'probe-ref.png')
    writeFileSync(absPathOf(rel), pngBytes)
    const a1 = await registerAsset(pid, {
      kind: 'image',
      purpose: 'shot_image',
      name: 'probe-ref.png',
      relPath: rel,
      mime: 'image/png',
      ext: 'png',
      fileSize: pngBytes.byteLength,
    })

    const uri1 = await assetToDataUri(a1.id, pid)
    check(uri1.startsWith('data:image/png;base64,'), `URI 前缀 data:image/png;base64,（${uri1.slice(0, 30)}…）`)
    check(uri1 === `data:image/png;base64,${pngBytes.toString('base64')}`, 'base64 载荷与源文件一致')

    // mime 链：行 mime 缺失 + ext='png' → 扩展名推断
    const a2 = await registerAsset(pid, {
      kind: 'image',
      purpose: 'shot_image',
      name: 'probe-ref-2.png',
      relPath: rel,
      ext: 'png',
      fileSize: pngBytes.byteLength,
    })
    check((await assetToDataUri(a2.id, pid)).startsWith('data:image/png;base64,'), 'mime 缺失 + ext=png → image/png')

    // mime/ext 均空 → 从 relPath 后缀推断
    const a3 = await registerAsset(pid, { kind: 'image', purpose: 'shot_image', name: 'probe-ref-3.png', relPath: rel, fileSize: pngBytes.byteLength })
    check((await assetToDataUri(a3.id, pid)).startsWith('data:image/png;base64,'), 'mime/ext 均空 → relPath 后缀推断')

    // 8MB 守卫
    const big = Buffer.alloc(MAX_REF_IMAGE_BYTES + 1, 0)
    const bigRel = relPathOf(pid, 'shot_image', 'probe-big.png')
    writeFileSync(absPathOf(bigRel), big)
    const a4 = await registerAsset(pid, { kind: 'image', purpose: 'shot_image', name: 'probe-big.png', relPath: bigRel, mime: 'image/png', ext: 'png' })
    const e4 = await errOf(() => assetToDataUri(a4.id, pid))
    check(e4 instanceof Error && /超上限 8MB/.test(e4.message), `8MB 守卫抛错（${e4 instanceof Error ? e4.message : '未抛'}）`)

    // 缺文件（relPath 指向不存在）
    const missingRel = relPathOf(pid, 'shot_image', 'not-exist.png')
    const a5 = await registerAsset(pid, { kind: 'image', purpose: 'shot_image', name: 'not-exist.png', relPath: missingRel, mime: 'image/png', ext: 'png' })
    const e5 = await errOf(() => assetToDataUri(a5.id, pid))
    check(e5 instanceof Error, `缺文件抛错（${e5 instanceof Error ? (e5 as Error).message.slice(0, 60) : '未抛'}）`)

    // 非图 kind='text'
    const textBytes = new TextEncoder().encode('hello m6')
    const textRel = relPathOf(pid, 'script', 'probe-note.md')
    writeFileSync(absPathOf(textRel), textBytes)
    const a6 = await registerAsset(pid, { kind: 'text', purpose: 'script', name: 'probe-note.md', relPath: textRel, mime: 'text/markdown', ext: 'md' })
    const e6 = await errOf(() => assetToDataUri(a6.id, pid))
    check(e6 instanceof Error && /非图片/.test(e6.message), `非图抛错（${e6 instanceof Error ? e6.message : '未抛'}）`)

    // [审计·跨项目隔离 chokepoint] 归属校验：a1 属 pid，用其它项目 id 请求 → 拒绝（先于读盘）
    const pidOther = (
      await db
        .insert(projects)
        .values({ name: 'M6 跨项目探针', genre: 'other', templateKey: 'mengbao-episode', settings: '{}', tags: '[]', createdAt: t0, updatedAt: t0 })
        .returning()
    )[0]!.id
    const eCross = await errOf(() => assetToDataUri(a1.id, pidOther))
    check(
      eCross instanceof Error && /不属于项目/.test(eCross.message) && /跨项目引用被拒/.test(eCross.message),
      `跨项目引用被拒（${eCross instanceof Error ? eCross.message : '未抛'}）`,
    )

    // 缓存：成功转换 → 删源文件 → 带同一 cache 再调 → 成功且同值（证明未重复读盘）
    const cache = new Map<number, string>()
    const c1 = await assetToDataUri(a1.id, pid, cache)
    rmSync(absPathOf(rel))
    const c2 = await assetToDataUri(a1.id, pid, cache)
    check(c1 === c2 && c2 === uri1 && c2.startsWith('data:image/png'), '缓存命中：删源文件后仍返回同值（未重复读盘）')
  }

  const sectionCapability = async (): Promise<void> => {
    const { getImageAdapter, ProviderNotReadyError } = await import('../src/adapters/provider')
    const { getVideoAdapter, VideoProviderNotReadyError } = await import('../src/adapters/video')
    const img = (k: string): string => getImageAdapter(k).referenceImages ?? 'none'
    check(
      ['gemini_image', 'volcengine_image', 'aliyun_bailian_image', 'openai_image'].every((k) => img(k) === 'base64'),
      `图片 base64 组：gemini / volcengine / aliyun_bailian / openai（${['gemini_image', 'volcengine_image', 'aliyun_bailian_image', 'openai_image'].map((k) => `${k}=${img(k)}`).join(' ')}）`,
    )
    // 网关旧键（siliconflow_image / pollinations_image）已从适配器注册表下线：网关不是供应商，图像协议线统一 openai_image。
    // 旧 key 的兼容通道在端点解析入口的主机别名表（见 degrade 节），不适用于注册表直接键查询。
    const eSilImg = await errOf(async () => img('siliconflow_image'))
    const ePolImg = await errOf(async () => img('pollinations_image'))
    check(
      eSilImg instanceof ProviderNotReadyError && ePolImg instanceof ProviderNotReadyError,
      `图片注册表无网关旧键：siliconflow_image / pollinations_image 均抛 ProviderNotReadyError（实得 ${eSilImg instanceof Error ? eSilImg.constructor.name : '未抛'} / ${ePolImg instanceof Error ? ePolImg.constructor.name : '未抛'}）`,
    )
    // 型号级目录只登记有出处的原生事实：官方主机 + gpt-image 族收图；中转/网关主机的型号一律未核实（不跨主机借用额度）
    const { effectiveImageRefCap, resolveImageModelCaps } = await import('@agencys/ai-provider-kit')
    const native = resolveImageModelCaps('gpt-image-2', 'https://api.openai.com/v1')
    check(native?.refImages === 'base64', `目录：gpt-image-2 在官方主机已核实收图（实得 ${native?.refImages ?? 'null'}）`)
    check(resolveImageModelCaps('gpt-image-2', 'https://gen.pollinations.ai') === null, '同型号非官方主机 → 未核实（事实不跨主机借用）')
    check(resolveImageModelCaps('black-forest-labs/flux.1-schnell', 'https://gen.pollinations.ai') === null, '目录：网关 flux 型号行已随网关目录退场 → 未核实')
    check(effectiveImageRefCap('base64', native) === 'base64', '合成：已核实型号 + base64 通道 → base64')
    check(effectiveImageRefCap('base64', null) === 'unknown', '合成：型号未核实 → unknown（按通道尝试，不静默丢图）')
    check(effectiveImageRefCap('none', native) === 'none', '合成：传输层无通道 → none（型号事实无从谈起）')
    const vid = (k: string): string => getVideoAdapter(k).firstFrame ?? 'none'
    check(
      ['minimax_video', 'aliyun_bailian_video'].every((k) => vid(k) === 'base64'),
      '视频 base64 组：minimax / aliyun_bailian',
    )
    check(
      ['base64', 'as-reference'].includes(vid('volcengine_video')),
      `volcengine_video 首帧 ∈ {base64, as-reference}（实际 ${vid('volcengine_video')}；实弹对表后可收紧）`,
    )
    check(vid('openai_video') === 'none', '视频 none 组：openai_video（协议线无首帧通道）')
    // 视频网关旧键是私有协议线，整体退场且不设别名（旧实例直连会在端点解析即失败，而非静默换协议）
    const eSilVid = await errOf(async () => vid('siliconflow_video'))
    const ePolVid = await errOf(async () => vid('pollinations_video'))
    check(
      eSilVid instanceof VideoProviderNotReadyError && ePolVid instanceof VideoProviderNotReadyError,
      `视频注册表无网关旧键：siliconflow_video / pollinations_video 均抛 VideoProviderNotReadyError（实得 ${eSilVid instanceof Error ? eSilVid.constructor.name : '未抛'} / ${ePolVid instanceof Error ? ePolVid.constructor.name : '未抛'}）`,
    )
    // 提示词语言闸：只认英文的型号收到中文提示词必须给出可执行错误（否则静默产出无关画面）
    const { promptLanguageIssue } = await import('../src/services/image-caps')
    const enOnly = { supportsRefs: false, refStatus: 'none' as const, maxRefs: 4, supportsNegativePrompt: false, model: 'black-forest-labs/flux.1-schnell', promptLanguage: 'en-only' as const, notes: [], routingError: null }
    check(promptLanguageIssue('一只红苹果放在白色桌面上', enOnly) !== null, '语言闸：en-only 型号 + 中文提示词 → 拦截并给出可执行错误')
    check(promptLanguageIssue('a red apple on a white table', enOnly) === null, '语言闸：en-only 型号 + 英文提示词 → 放行')
    const unknownLang = { ...enOnly, model: 'qwen-image-3.0', promptLanguage: 'unknown' as const }
    check(promptLanguageIssue('一只红苹果放在白色桌面上', unknownLang) === null, '语言闸：未登记型号 + 中文提示词 → 不拦截（宁可漏拦不误杀）')
    check(
      promptLanguageIssue('A woman in her early 30s sitting on a beige fabric sofa, warm indoor light.\n角色：主播，外貌：30岁亚洲女性，黑色长发，酒红色针织衫。', enOnly) === null,
      '语言闸：英文为主 + 中文锚定尾巴 → 放行（实测混合提示词仍正确出图，不误杀锚定注入）',
    )
    // 语言闸跟着「本轮真正发出去的型号」走：ai-image 把同一个 model 交给 buildImageRequest，请求侧覆盖值优先于实例配置值。
    // 若 caps 反过来读实例配置，实例配 flux + 模板指定别的型号时会误拦中文，反向组合时又会漏拦。
    const { resolveImageCaps } = await import('../src/services/image-caps')
    const capsOverride = await resolveImageCaps('aliyun_bailian_image', 'google/gemini-nano-banana-2.1')
    check(
      capsOverride.model === 'google/gemini-nano-banana-2.1' && capsOverride.promptLanguage === 'unknown',
      `caps.model 取请求侧覆盖值（实际 model=${capsOverride.model}、语言档=${capsOverride.promptLanguage}）`,
    )
    const capsFluxOverride = await resolveImageCaps('aliyun_bailian_image', 'black-forest-labs/flux.2-pro')
    check(
      capsFluxOverride.model === 'black-forest-labs/flux.2-pro' && capsFluxOverride.promptLanguage === 'en-only',
      `caps 语言闸按覆盖型号判定 flux 族（实际 model=${capsFluxOverride.model}、语言档=${capsFluxOverride.promptLanguage}）`,
    )
  }

  const sectionMatch = async (): Promise<void> => {
    const { buildFirstFrameIndex, pickPromptText } = await import('../src/pipeline/actions/ai-video')
    const t = Date.now()
    const mk = async (kind: string, params: string | null): Promise<number> =>
      (
        await db
          .insert(assets)
          .values({ projectId: pid, kind, name: `m6-${kind}-${t}-${Math.random().toString(36).slice(2, 6)}.bin`, tags: '[]', params, createdAt: t, updatedAt: t })
          .returning()
      )[0]!.id
    const i1 = await mk('image', JSON.stringify({ shotId: 's01' }))
    const i2 = await mk('image', JSON.stringify({ shotId: 's02' }))
    const v3 = await mk('video', JSON.stringify({ shotId: 's03' }))
    const broken = await mk('image', '{损坏')

    const index = await buildFirstFrameIndex([i1, i2, v3, broken])
    check(index.size === 2, `size=2（实际 ${index.size}）`)
    check(index.get('s01') === i1 && index.get('s02') === i2, '映射正确（s01→image#1 / s02→image#2）')
    check(index.get('s03') === undefined, '非图行跳过（s03 未映射）')
    check((await buildFirstFrameIndex([])).size === 0, '空入参 → 空 Map')

    check(pickPromptText({ image_prompt: 'A' }, ['motion_prompt', 'image_prompt']) === 'A', '回退：无 motion_prompt → image_prompt')
    check(pickPromptText({ motion_prompt: 'M', image_prompt: 'A' }, ['motion_prompt', 'image_prompt']) === 'M', '优先：motion_prompt 非空 → M')
    check(pickPromptText({ motion_prompt: '  ', image_prompt: '' }, ['motion_prompt', 'image_prompt']) === '', '双空 → 空串')
  }

  const sectionDegrade = async (): Promise<void> => {
    const { buildImageRequest, getImageAdapter, ProviderNotReadyError } = await import('../src/adapters/provider')
    const { buildVideoRequest } = await import('../src/adapters/video')
    // 兼容通道只覆盖端点解析入口：适配器注册表直查旧网关键仍然抛错（键面已下线）
    const eImg = await errOf(async () => getImageAdapter('pollinations_image'))
    check(eImg instanceof ProviderNotReadyError, `注册表直查 pollinations_image 抛错（实得 ${eImg instanceof Error ? eImg.constructor.name : '未抛'}）`)
    const r1 = await buildImageRequest({ prompt: 'p', provider: 'pollinations_image' })
    check(r1.adapter.provider === 'openai_image', `旧网关 key 经主机别名归一至 OpenAI 协议行解析（实际 ${r1.adapter.provider}）`)
    check(r1.request.referenceImages === undefined, '未传参考图 → 请求面不带 referenceImages（降级请求面）')
    const r2 = await buildVideoRequest({ prompt: 'p', provider: 'openai_video' })
    check(r2.request.firstFrameUrl === undefined && r2.request.lastFrameUrl === undefined, 'none 家 openai_video 不带首/尾帧入参时请求面无帧字段（降级请求面）')
  }

  const sectionContract = async (): Promise<void> => {
    const { buildImageRequest } = await import('../src/adapters/provider')
    const { buildVideoRequest } = await import('../src/adapters/video')
    const uri = 'data:image/png;base64,AAAA'
    const r1 = await buildImageRequest({ prompt: 'p', provider: 'gemini_image', referenceImages: [uri] })
    check(r1.adapter.provider === 'gemini_image', `adapter.provider=gemini_image（实际 ${r1.adapter.provider}）`)
    check(r1.request.referenceImages?.length === 1 && r1.request.referenceImages[0] === uri, 'request.referenceImages 就位（透传）')
    check(r1.request.apiKey === 'probe-m6-key', `apiKey 经 env:PROBE_M6_KEY 解析（${r1.request.apiKey ? '有值' : '空'}）`)
    check(r1.request.baseUrl === 'http://127.0.0.1:9', 'baseUrl 取实例配置')

    const r2 = await buildVideoRequest({ prompt: 'p', provider: 'openai_video', firstFrameUrl: uri, lastFrameUrl: uri })
    check(r2.request.firstFrameUrl === uri && r2.request.lastFrameUrl === uri, 'buildVideoRequest 首/尾帧参数位透传（VideoGenRequest 契约；none 家请求位仍在，是否生效由协议层决定）')
  }

  // ================= 分发 =================

  const runners: Record<string, () => Promise<void>> = {
    'asset-ref': sectionAssetRef,
    capability: sectionCapability,
    match: sectionMatch,
    degrade: sectionDegrade,
    contract: sectionContract,
  }
  const arg = process.argv.find((a) => a.startsWith('--section='))
  const wanted = arg ? arg.slice('--section='.length) : 'all'
  if (wanted !== 'all' && !(SECTIONS as readonly string[]).includes(wanted)) {
    log.error(`未知 section：${wanted}（已实现：${SECTIONS.join(' / ')}；all = 全部）`)
    process.exitCode = 1
    return
  }

  try {
    for (const name of (wanted === 'all' ? SECTIONS : [wanted]) as readonly string[]) {
      console.log(`\n──── section: ${name} ────`)
      await runners[name]!()
    }
  } catch (err) {
    failed += 1
    console.error(`\n探针异常终止: ${(err as Error).stack ?? err}`)
  } finally {
    console.log(`\n==== M6 探针结果: ${failed > 0 ? `${failed} 项失败` : '全部通过'} ====`)
    try {
      sqlite.close() // 释放 db 连接（Windows 下句柄可能仍被 libsql 持有 → 失败不阻断）
    } catch {
      /* 已关闭或未初始化 */
    }
    try {
      rmSync(TMP, { recursive: true, force: true })
    } catch {
      console.log(`临时目录未完全清理（Windows libsql 句柄；下次运行自动清理）: ${TMP}`)
    }
    process.exitCode = failed > 0 ? 1 : 0
  }
}

void main()
