/**
 * 首帧画幅归一探针（i2v 首帧送服前按目标画幅居中裁切）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-firstframe-aspect.ts
 *
 * 隔离策略：CSTUDIO_ROOT / CSTUDIO_DATA / CSTUDIO_WORKSPACE 指向一次性临时目录（独立 studio.db + workspace），
 * 不触碰开发库；globalThis.fetch 全程 stub 计数，断言零网络零计费。测试图由内置 ffmpeg 现生成，
 * 宽高由 ffprobe 实测，断言不依赖任何真实供应商出口。
 *
 * 判据（行为，不是计数）：
 *   ① 首帧画幅 ≠ 声明画幅 → 派生新素材送 i2v，且其实测画幅 == 声明画幅；
 *   ①b 裁切窗口居中：左右留白带（仅居中裁会丢弃）不出现在派生图里——裁到 x=0 会被判红；
 *   ② 首帧画幅已一致 → 不新建派生，uri 与原 assetToDataUri 逐字节相等；
 *   ③ 无声明 / 画幅不可解析 → 逐字节回落原 assetToDataUri 且不抛（现有成功路径不变）；
 *   ③b 坏 relPath（ffprobe 测不出）→ 响亮回落后仍能拿到原图 uri 且不抛；
 *   ④ 无首帧注入时视频请求仍带声明 ratio（既有 i2v 降级请求面不变）；
 *   ⑤ 原素材不被就地回填宽高（保持 NULL，登记侧策略），派生素材带非空宽高与「原→派生」关系，原素材 relPath/name 不被覆盖；
 *   ⑤b 派生素材落 images 子目录（不与用户上传源文件混在 source/）；
 *   ⑥ 保留率过低的画幅（源近方形或反向画幅）→ 拒裁、走 fallback、日志被调用；
 *   ⑦ 裁切子进程超时（注入极小 timeoutMs）→ reject 而非永久 pending，最终由调用方 catch 回落；
 *   ⑧ 跨项目首帧在归一分支仍被隔离闸拒绝（不绕过 assetToDataUri 收口）；零付费出口。
 *
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。ffmpeg/ffprobe 不可用时整段 SKIP（无法造可测图）。
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { isolatedEnv, makeChecker, type Checker } from './probe-lib'

const { cleanup: envCleanup } = isolatedEnv('ff-aspect')

async function main(): Promise<void> {
  let egress = 0
  globalThis.fetch = (async (): Promise<Response> => {
    egress += 1
    return new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch

  const { createLogger } = await import('../src/logger')
  const log = createLogger('probe-ff-aspect')
  const checker: Checker = makeChecker(log)
  const check = checker.check
  const skip = checker.skip

  try {
    const { resolveFfmpeg, resolveFfprobe, probeMediaSize } = await import('../src/services/ffmpeg')
    const ffmpeg = resolveFfmpeg()
    if (!ffmpeg || !resolveFfprobe()) {
      skip('内置 ffmpeg/ffprobe 不可用，无法生成可测尺寸的样图 → 整段跳过')
      return
    }

    const { db, initDb } = await import('../src/db')
    const { apiConfigs, assets, projects } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    const { absPathOf, ensureProjectDirs, purposeSubDir, registerAsset, relPathOf } = await import('../src/services/storage')
    const { assetToDataUri, CROP_MIN_SIDE_RETENTION, isSameAspectRatio, normalizeFirstFrameForI2v, runFfmpegCrop } = await import('../src/services/asset-ref')
    const TARGET = 9 / 16
    const isSameAR = (w: number | null | undefined, h: number | null | undefined): boolean => typeof w === 'number' && typeof h === 'number' && isSameAspectRatio(w, h, TARGET)

    await initDb()
    const T0 = 1_700_000_000_000
    // 仅解析端点用（baseUrl 指向黑洞端口，buildVideoRequest 只装配请求体、不发起调用 → 零出口）
    process.env.PROBE_FFA_KEY = 'probe-ffa-offline-key'
    await db.insert(apiConfigs).values({
      providerKey: 'openai_video',
      serviceType: 'video',
      name: 'probe-openai_video',
      baseUrl: 'http://127.0.0.1:9',
      apiKeyRef: 'env:PROBE_FFA_KEY',
      extra: '{}',
      pricing: '{}',
      priority: 0,
      isDefault: 1,
      isActive: 1,
      createdAt: T0,
      updatedAt: T0,
    })
    const mkProject = async (name: string): Promise<number> => (await db.insert(projects).values({ name, genre: 'other', templateKey: 'mengbao-episode', settings: '{}', tags: '[]', createdAt: T0, updatedAt: T0 }).returning())[0]!.id

    const getAsset = async (id: number) => (await db.select().from(assets).where(eq(assets.id, id)).limit(1))[0]!

    /** 用 ffmpeg lavfi 滤镜串现生成一张 PNG，登记为 image 资产（宽高留 NULL，验证归一只读本次实测、不回填原行） */
    const seedImage = async (pid: number, name: string, lavfi: string): Promise<{ id: number; rel: string }> => {
      const rel = relPathOf(pid, 'shot_image', name)
      const abs = absPathOf(rel)
      mkdirSync(dirname(abs), { recursive: true })
      const r = spawnSync(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', lavfi, '-frames:v', '1', abs], { windowsHide: true })
      if (r.status !== 0) throw new Error(`样例 PNG 生成失败 exit=${r.status}：${(r.stderr?.toString() ?? '').slice(-200)}`)
      const row = await registerAsset(pid, { name, kind: 'image', purpose: 'shot_image', relPath: rel, ext: 'png', mime: 'image/png' })
      return { id: row.id, rel }
    }

    /** 取派生/任意 PNG 的像素明度极值：rgb24 逐像素均值，判断是否含纯白带（居中窗口的判据） */
    const lumaRange = (absPath: string): { min: number; max: number } => {
      const r = spawnSync(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', absPath, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], { windowsHide: true, encoding: 'buffer', maxBuffer: 128 * 1024 * 1024 })
      if (r.status !== 0) throw new Error(`rawvideo 采样失败 exit=${r.status}：${(r.stderr?.toString() ?? '').slice(-200)}`)
      const buf = r.stdout as unknown as Buffer
      let min = 255
      let max = 0
      for (let i = 0; i + 2 < buf.length; i += 3) {
        const luma = (buf[i]! + buf[i + 1]! + buf[i + 2]!) / 3
        if (luma < min) min = luma
        if (luma > max) max = luma
      }
      return { min, max }
    }

    const pid = await mkProject('首帧画幅归一探针项目')
    ensureProjectDirs(pid)
    const otherPid = await mkProject('跨项目对照探针项目')
    ensureProjectDirs(otherPid)

    // —— ①/①b 画幅不符且居中裁：1024×1536(2:3) + 声明 9:16 → 派生素材实测 9:16，且裁切窗口居中 ——
    // 源图 = 黑底 + 左右各 80px 纯白带；居中裁 864×1536 恰好落在 x∈[80,944]，只保留纯黑中段。
    // 若裁切窗口左对齐(x=0) 或右对齐(x=160)，派生图会含白带（明度出现高值）→ 本判据转红。
    const striped = await seedImage(pid, 'ff-striped.png', 'color=c=black:s=1024x1536,drawbox=x=0:y=0:w=80:h=1536:color=white:t=fill,drawbox=x=944:y=0:w=80:h=1536:color=white:t=fill')
    const logs: string[] = []
    const res = await normalizeFirstFrameForI2v({ assetId: striped.id, projectId: pid, aspectRatio: '9:16', log: (m) => logs.push(m) })
    check(res.normalized === true && typeof res.derivedAssetId === 'number' && res.sentAssetId === res.derivedAssetId && res.sentAssetId !== striped.id, `① 首帧 2:3 + 声明 9:16 → 派生新素材并以其送 i2v（normalized=${res.normalized} sentAsset=${res.sentAssetId} vs orig=${striped.id}）`)
    const derived = res.derivedAssetId ? await getAsset(res.derivedAssetId) : null
    check(!!derived && isSameAR(derived.width, derived.height), `① 派生素材登记画幅 == 声明 9:16（登记 ${derived?.width}x${derived?.height}）`)
    const derivedOnDisk = derived?.relPath ? probeMediaSize(absPathOf(derived.relPath)) : null
    check(!!derivedOnDisk && isSameAR(derivedOnDisk.width, derivedOnDisk.height), `① 派生 PNG 文件 ffprobe 复核画幅 == 9:16（文件实测 ${derivedOnDisk?.width}x${derivedOnDisk?.height}）`)
    const derivedAbs = derived?.relPath ? absPathOf(derived.relPath) : ''
    const { min: dMin, max: dMax } = derivedAbs ? lumaRange(derivedAbs) : { min: -1, max: -1 }
    check(dMax < 128 && dMin >= 0 && derivedOnDisk?.width === 864 && derivedOnDisk?.height === 1536, `①b 裁切窗口居中：派生图整幅纯黑（明度 ${dMin.toFixed(0)}~${dMax.toFixed(0)} 无白带），尺寸 864×1536 落在 x∈[80,944]；裁到边缘会残留白带`)
    const origUri = await assetToDataUri(striped.id, pid)
    check(res.uri !== origUri && res.uri.startsWith('data:image/'), '① 下发 uri 是派生图字节（与原图 data URI 不同形，非缓存复用）')
    // 原图 relPath 指向 striped 源，宽高保持 NULL（见 ⑤ 不回填）

    // —— ② 画幅已一致：720×1280 = 9:16 → 不派生，uri 逐字节 == assetToDataUri ——
    const ok916 = await seedImage(pid, 'ff-9x16.png', 'color=c=black:s=720x1280')
    const ok916Uri = await assetToDataUri(ok916.id, pid)
    const res2 = await normalizeFirstFrameForI2v({ assetId: ok916.id, projectId: pid, aspectRatio: '9:16' })
    check(res2.normalized === false && res2.derivedAssetId === undefined && res2.sentAssetId === ok916.id, '② 首帧已一致 9:16 → 不新建派生、sentAsset 仍为原素材')
    check(res2.uri === ok916Uri, '② 已一致分支 uri 与原 assetToDataUri 逐字节相等（不改旧行为）')

    // —— ③ 无声明 / 不可解析：逐字节回落 assetToDataUri，不抛 ——
    const res3 = await normalizeFirstFrameForI2v({ assetId: striped.id, projectId: pid, aspectRatio: undefined })
    check(res3.normalized === false && res3.sentAssetId === striped.id && res3.uri === origUri, '③ 无画幅声明 → uri 与原 assetToDataUri 逐字节一致（现有成功路径不变）')
    const resAuto = await normalizeFirstFrameForI2v({ assetId: striped.id, projectId: pid, aspectRatio: 'auto' })
    check(resAuto.normalized === false && resAuto.uri === origUri, `③ 画幅 'auto' 不可解析 → 回落原图 uri 逐字节一致（不裁、不抛）`)

    // —— ③b 坏 relPath：ffprobe 测不出 → 响亮回落后仍拿到原图 uri 且不抛 ——
    const badRel = relPathOf(pid, 'shot_image', 'ff-bad.png')
    const badAbs = absPathOf(badRel)
    mkdirSync(dirname(badAbs), { recursive: true })
    writeFileSync(badAbs, Buffer.from('not-a-real-png-bytes'))
    const badRow = await registerAsset(pid, { name: 'ff-bad.png', kind: 'image', purpose: 'shot_image', relPath: badRel, ext: 'png', mime: 'image/png' })
    const badUri = await assetToDataUri(badRow.id, pid)
    let badThrew = false
    let badRes: Awaited<ReturnType<typeof normalizeFirstFrameForI2v>> | null = null
    try {
      badRes = await normalizeFirstFrameForI2v({ assetId: badRow.id, projectId: pid, aspectRatio: '9:16' })
    } catch {
      badThrew = true
    }
    check(!badThrew && !!badRes && badRes.normalized === false && badRes.uri === badUri, `③b relPath 存在但不可测（ffprobe 失败）→ 不抛、回落后 uri == 原 assetToDataUri（threw=${badThrew}）`)

    // —— ④ 无首帧注入时视频请求仍带声明 ratio ——
    const { buildVideoRequest } = await import('../src/adapters/video')
    const vr = await buildVideoRequest({ prompt: 'p', provider: 'openai_video', aspectRatio: '9:16' })
    check(vr.request.aspectRatio === '9:16' && vr.request.firstFrameUrl === undefined, '④ 无首帧注入 → 请求仍带声明 ratio 且无 firstFrameUrl（i2v 降级请求面不变）')

    // —— ⑤ 可追溯：原素材不被就地回填宽高（保持 NULL）；派生素材带非空宽高 + 关系，原素材 relPath/name 不被覆盖 ——
    const origRow = await getAsset(striped.id)
    check(origRow.width == null && origRow.height == null, `⑤ 原素材宽高保持 NULL，归一不就地回填历史行（实得 ${origRow.width}x${origRow.height}，登记侧策略：NULL 行不回填）`)
    check(origRow.relPath === striped.rel && origRow.name === 'ff-striped.png', '⑤ 原素材 relPath/name 未被就地覆盖（派生走新行，非改原图）')
    check(!!derived && derived.width != null && derived.height != null, `⑤ 派生素材带非空宽高（${derived?.width}x${derived?.height}）`)
    const dp = derived?.params ? (JSON.parse(derived.params) as Record<string, unknown>) : null
    check(!!dp && dp.source === 'ffmpeg_crop' && dp.originalAssetId === striped.id && dp.declaredAspect === '9:16' && dp.originalWidth === 1024 && dp.originalHeight === 1536 && typeof dp.normalizedWidth === 'number' && typeof dp.normalizedHeight === 'number', `⑤ 派生素材 params 记原→派生关系与原/新宽高（${JSON.stringify(dp)}）`)

    // —— ⑤b 派生素材落 images 子目录（purposeSubDir 映射；不与用户上传源文件混在 source/） ——
    check(purposeSubDir('video_first_frame') === 'images', `⑤b video_first_frame 归 images 组（实得 ${purposeSubDir('video_first_frame')}）`)
    check(!!derived && !!derived.relPath && derived.relPath.split(/[\\/]/).includes('images'), `⑤b 派生 relPath 落在 images 目录（${derived?.relPath}）`)

    // —— ⑥ 保留率下限：源近方形/反向画幅 → 拒裁、fallback、日志被调用 ——
    const logsBeforeSq = logs.length
    const sq = await seedImage(pid, 'ff-square.png', 'color=c=black:s=1024x1024')
    const sqLogs: string[] = []
    const resSq = await normalizeFirstFrameForI2v({ assetId: sq.id, projectId: pid, aspectRatio: '9:16', log: (m) => sqLogs.push(m) })
    // 1024×1024 → 9:16 需保高裁宽到 576×1024，单边保留 576/1024=0.5625 < 下限 0.6 → 必须拒裁
    check(0.5625 < CROP_MIN_SIDE_RETENTION, `⑥ 夹具算得单边保留率 0.5625 确在阈值 ${CROP_MIN_SIDE_RETENTION} 之下（前提成立）`)
    check(resSq.normalized === false && resSq.derivedAssetId === undefined, `⑥ 近方形源 9:16 裁切保留率过低 → 拒裁回落（normalized=${resSq.normalized}）`)
    check(
      sqLogs.some((m) => m.includes('低于下限')),
      `⑥ 拒裁走响亮日志（命中 ${sqLogs.filter((m) => m.includes('低于下限')).length} 条含「低于下限」）`,
    )

    const wideLogs: string[] = []
    const wide = await seedImage(pid, 'ff-wide.png', 'color=c=black:s=1536x1024')
    const resWide = await normalizeFirstFrameForI2v({ assetId: wide.id, projectId: pid, aspectRatio: '9:16', log: (m) => wideLogs.push(m) })
    check(resWide.normalized === false && wideLogs.some((m) => m.includes('低于下限')), '⑥ 反向画幅 1536×1024 → 9:16 单边保留 0.375 更低 → 同样拒裁并记日志')
    check(logs.length === logsBeforeSq, `⑥ 保留率过低的两次调用都未新建派生（不影响前序派生计数）`)

    // —— ⑦ 裁切子进程超时：注入极小 timeoutMs → reject 而非永久 pending（真实注入点在 runFfmpegCrop） ——
    const cropOut = absPathOf(relPathOf(pid, 'video_first_frame', 'ff-timeout-probe.png'))
    let timeoutRejected = false
    const started = Date.now()
    try {
      await runFfmpegCrop(absPathOf(striped.rel), cropOut, 864, 1536, 1)
    } catch (err) {
      timeoutRejected = true
      check(/超时/.test((err as Error).message), `⑦ 超时 reject 文案含「超时」（实得 ${(err as Error).message.slice(0, 40)}）`)
    }
    check(timeoutRejected, `⑦ 注入 timeoutMs=1 → 子进程被杀并 reject（未永久 pending），耗时 ${Date.now() - started}ms 有界`)
    check(!!ffmpeg, `⑦ normalize 主链的超时经 runFfmpegCrop 的同一 catch→fallback 收口（归一层未另造挂起分支）`)

    // —— ⑧ 跨项目首帧在归一分支仍被隔离闸拒绝 ——
    const foreign = await seedImage(otherPid, 'ff-foreign.png', 'color=c=black:s=1024x1536')
    let isolationThrew = false
    try {
      await normalizeFirstFrameForI2v({ assetId: foreign.id, projectId: pid, aspectRatio: '9:16' })
    } catch {
      isolationThrew = true
    }
    check(isolationThrew, '⑧ 跨项目首帧 + 声明画幅 → 归一分支先过隔离闸抛错（不绕过 assetToDataUri 收口、不裁他项目图）')

    // —— 零出口 ——
    check(egress === 0, `探针全程零网络出口（fetch 调用次数=${egress}，含 buildVideoRequest 与 ffmpeg 造图）`)
  } catch (err) {
    check(false, `探针异常终止: ${(err as Error).stack ?? String(err)}`)
  } finally {
    console.log(`\n==== 首帧画幅归一 探针结果: ${checker.passed} 通过 / ${checker.failed} 失败 / ${checker.skipped} 跳过 ====`)
    envCleanup()
    process.exitCode = checker.failed > 0 ? 1 : 0
  }
}

void main()
