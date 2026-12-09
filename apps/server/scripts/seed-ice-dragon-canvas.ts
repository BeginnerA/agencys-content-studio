/// <reference types="node" />
/**
 * 「冰晶王座与白龙之环」· 重制作画画布 seed。
 *
 * 目的：在既有项目里用**真实已产出素材**（8 段镜头视频 / 8 条旁白配音 / 8 张分镜图 / 已批准字幕 / 已完成运行）
 * 搭一张可立刻执行的复杂画布，覆盖创作画布的全部表达面：
 * - 节点五型：asset / gen / text / entity / run；
 * - gen 五类：image / video / audio / compose / llm；
 * - 端口八种：reference / first_frame / last_frame / source / prompt / text / video / audio；
 * - 三级合成链：场次片 ×4 → 幕片 ×2 → 成片（compose 逐级串接）；
 * - 字幕三模式同层对照：none / auto（自动生成并烧录）/ asset（重钉已批准字幕的截片段）；
 * - 锁版 pin：下游镜头视频的首帧被锁定为一张已验收分镜图，无需先跑上游即可执行；
 * - 编辑链：outpaint 扩图（源图来自真实分镜图资产）；
 * - 分组嵌套三层、seq 故事板序号、快照、视口。
 *
 * 成本边界：三级合成链与三模式对照全部由本地 ffmpeg 完成，执行零计费；
 * 「AI 重制链」与「交付层」节点会调用图像/视频/语音/大模型端点，属**已就绪但需付费**，本脚本不触发执行。
 *
 * 方式：纯 HTTP API 驱动（服务需已启动，默认 http://127.0.0.1:3001），可用 CSTUDIO_BASE_URL 覆盖。
 * 幂等：项目按名定位（找不到即报错，不新建）；实体按名复用并并集挂参考图；
 * 截断字幕按同名资产复用；画布按名复用，已有节点则跳过填充。
 *
 * 运行：pnpm --filter @acs/server exec tsx scripts/seed-ice-dragon-canvas.ts
 */
import {
  addAssetNode,
  addEntityNode,
  addGen,
  addText,
  api,
  ensureCanvas,
  group,
  link,
  log,
  setSeq,
  setViewport,
  snapshot,
  uploadMedia,
  type NodeIds,
} from './seed-learning-api'

const PROJECT_NAME = '冰晶王座与白龙之环'
const CANVAS_NAME = '重制工坊 · 三级合成与全端口实战'
const BASE_URL = process.env.CSTUDIO_BASE_URL ?? 'http://127.0.0.1:3001'

/** 八镜旁白（镜序 → 文本），从项目配音资产的提示词字段读出，保证画布文案与成片一致 */
interface Shot {
  imageId: number
  videoId: number
  voiceId: number
  line: string
}

// ---------- 项目素材装载 ----------

async function listAssets(projectId: number, purpose: string): Promise<any[]> {
  const r = await api('GET', `/projects/${projectId}/assets?purpose=${purpose}&limit=200`)
  return (r.items as any[]).slice().sort((a, b) => a.id - b.id)
}

/** 按旁白文本把配音与镜头对齐：分镜顺序即配音生成顺序，两者都以台词首句为准绳 */
async function loadShots(projectId: number): Promise<Shot[]> {
  const images = await listAssets(projectId, 'shot_image')
  const videos = await listAssets(projectId, 'shot_video')
  const voices = await listAssets(projectId, 'voice')
  if (images.length < 8 || videos.length < 8 || voices.length < 8) {
    throw new Error(
      `项目素材不足 8 镜（分镜图 ${images.length} / 镜头视频 ${videos.length} / 配音 ${voices.length}）——本画布以八镜成片为骨架`,
    )
  }
  const pick = <T extends { id: number }>(rows: T[], n: number): T[] => {
    const byNewest = rows.slice(-n)
    return byNewest.slice().sort((a, b) => a.id - b.id)
  }
  const img8 = pick(images, 8)
  const vid8 = pick(videos, 8)
  const voi8 = pick(voices, 8)
  return voi8.map((v, i) => ({
    imageId: img8[i]!.id,
    videoId: vid8[i]!.id,
    voiceId: v.id,
    line: typeof v.prompt === 'string' && v.prompt.trim() ? v.prompt.trim() : `镜 ${i + 1}`,
  }))
}

// ---------- 画布通用工具（seed-learning-api 未覆盖的部分）----------

async function addRunNode(cid: number, x: number, y: number, title: string, runId: number): Promise<number> {
  const r = await api('POST', `/canvases/${cid}/nodes`, { kind: 'run', runId, x, y, title })
  return r.node.id as number
}

/** 实体按名复用；已存在则并集挂参考图，避免重复建档导致参考图被覆盖 */
async function upsertEntity(
  projectId: number,
  kind: string,
  name: string,
  refAssetIds: number[],
  extra: Record<string, unknown>,
): Promise<number> {
  const list = await api('GET', `/entities?project_id=${projectId}&kind=${kind}`)
  const found = (list.items as any[]).find((e) => e.name === name)
  if (found) {
    if (refAssetIds.length > 0) await api('POST', `/entities/${found.id}/ref-assets`, { asset_ids: refAssetIds })
    return found.id as number
  }
  const r = await api('POST', '/entities', { kind, name, project_id: projectId, ref_asset_ids: refAssetIds, ...extra })
  log(`  已创建实体【${kind}】${name} #${r.entity.id}`)
  return r.entity.id as number
}

/** 已批准字幕取前两条，作为「重钉已有字幕」模式的输入（时长与文案逐字保留，仅段数适配） */
async function ensureCutSubtitleAsset(projectId: number, srtAssetId: number): Promise<number> {
  const name = '字幕截取 · 镜1-2（源自已批准字幕）.srt'
  const existing = await api('GET', `/projects/${projectId}/assets?limit=500`)
  const hit = (existing.items as any[]).find((a) => a.name === name)
  if (hit) return hit.id as number

  const res = await fetch(`${BASE_URL}/api/v1/assets/${srtAssetId}/file`)
  if (!res.ok) throw new Error(`读取已批准字幕 #${srtAssetId} 失败：${res.status}`)
  const raw = await res.text()
  const cues = raw
    .replace(/^\uFEFF/, '')
    .split(/\r?\n\r?\n/)
    .map((b) => b.trim())
    .filter((b) => /^\d+\r?\n\d{2}:\d{2}:\d{2},\d{3} --> \d{2}:\d{2}:\d{2},\d{3}/.test(b))
    .slice(0, 2)
    if (cues.length < 2) throw new Error(`已批准字幕 #${srtAssetId} 不足两条 cue，无法构造重钉演示`)
  const body = ['1', ...cues[0]!.split(/\r?\n/).slice(1), '', '2', ...cues[1]!.split(/\r?\n/).slice(1), ''].join('\n')
  return uploadMedia(projectId, name, Buffer.from(body, 'utf8'), 'text/plain; charset=utf-8', 'subtitle')
}

// ---------- 画布构建 ----------

async function buildCanvas(cid: number, projectId: number, shots: Shot[], sourceIds: {
  sourceVideo: number
  finalVideos: number[]
  srt: number
  script: number
  storyboard: number
  lines: number
  runId: number | null
}): Promise<void> {
  const n: NodeIds = {}

  // —— 使用说明 ——
  n.guide = await addText(cid, 40, 40, '📖 这张画布怎么跑', [
    `${PROJECT_NAME}：40 秒竖屏奇幻短片，八镜冷蓝冰雪质感。本画布把已产出的八镜素材重新编排成一条可立刻执行的合成链，并挂一段待开工的 AI 重制链。`,
    '',
    '【立刻能跑 · 零计费】三级合成链全部吃真实资产：镜条素材 → 场次片 ×4 → 幕片 ×2 → 成片。',
    '  执行顺序：选中场次片节点点「运行」→ 四条都出片后再跑幕片 → 最后跑成片。',
    '  合成走本地 ffmpeg，不计任何模型费用；未跑上游时下游显示「暂无成功产物」属正常。',
    '',
    '【需要计费】AI 重制链与交付层的图像 / 视频 / 语音 / 文本生成节点已就绪但会调用付费端点，跑之前先用顶栏「成本预估」看金额。',
    '  镜头视频的首帧已锁版到一张已验收分镜图，因此不必先跑分镜图节点也能出片。',
    '',
    '【字幕三模式】场次片用自动生成并烧录；右侧对照区把同一组镜 1-2 分别按 无字幕 / 自动生成 / 重钉已批准字幕 三种模式各建一个合成节点。',
    '【成片未接背景音乐】项目里只有旁白配音，没有音乐资产；需要配乐时在成片节点指定 BGM 资产即可。',
    '',
    '【把玩】拖动节点、框选多节点、Ctrl+滚轮缩放、端口拖拽连线、双击空白新建节点、右侧检查器就地改参数。',
  ].join('\n'))

  // —— 原作锚点（对照基线，run 节点 + 成片对照）——
  n.aSrc = await addAssetNode(cid, -1560, 420, '原片 · 冰龙特效参考视频', sourceIds.sourceVideo)
  n.aRun = sourceIds.runId
    ? await addRunNode(cid, -1560, 760, '已批准成片 · 内嵌运行', sourceIds.runId)
    : await addText(cid, -1560, 760, '已批准成片 · 无可用运行', '项目内暂无运行记录，可忽略此占位说明。')
  n.aFinalA = await addAssetNode(cid, -1560, 1100, '成片版本甲 · 四十年竖屏', sourceIds.finalVideos[0] ?? sourceIds.sourceVideo)
  if (sourceIds.finalVideos[1]) {
    n.aFinalB = await addAssetNode(cid, -1560, 1440, '成片版本乙 · 重合成对照', sourceIds.finalVideos[1])
  }
  n.aSrt = await addAssetNode(cid, -1140, 420, '已批准字幕 · 八条 cue', sourceIds.srt)
  n.aScript = await addAssetNode(cid, -1140, 760, '已批准脚本', sourceIds.script)
  n.aBoard = await addAssetNode(cid, -1140, 1100, '已批准分镜', sourceIds.storyboard)
  n.aLines = await addAssetNode(cid, -1140, 1440, '已批准台词', sourceIds.lines)

  // —— 镜条素材（八镜 × 图/视频/配音）——
  const shotRowY = (i: number): number => 420 + i * 340
  const imIds: number[] = []
  const vdIds: number[] = []
  const vcIds: number[] = []
  for (let i = 0; i < 8; i += 1) {
    const s = shots[i]!
    const no = i + 1
    imIds.push(await addAssetNode(cid, 40, shotRowY(i), `分镜图 · 镜${no}`, s.imageId))
    vdIds.push(await addAssetNode(cid, 460, shotRowY(i), `镜头视频 · 镜${no}`, s.videoId))
    vcIds.push(await addAssetNode(cid, 880, shotRowY(i), `旁白 · 镜${no}`, s.voiceId))
    await setSeq(vdIds[i]!, no)
  }

  // —— 三级合成链：场次片 ×4 ——
  const composeBase = { fps: 30, fit: 'pad' }
  const ccIds: number[] = []
  for (let k = 0; k < 4; k += 1) {
    const y = (shotRowY(k * 2) + shotRowY(k * 2 + 1)) / 2
    const cc = await addGen(cid, 1740, y, `场次片 · 镜${k * 2 + 1}-${k * 2 + 2}（对齐+字幕烧录）`, {
      genKind: 'compose',
      prompt: '',
      ...composeBase,
      align: true,
      subtitle: 'auto',
      burnSubtitles: true,
    })
    ccIds.push(cc)
    await link(cid, vdIds[k * 2]!, cc, 'video')
    await link(cid, vdIds[k * 2 + 1]!, cc, 'video')
    await link(cid, vcIds[k * 2]!, cc, 'audio')
    await link(cid, vcIds[k * 2 + 1]!, cc, 'audio')
    await setSeq(cc, 11 + k)
  }
  // —— 三级合成链：幕片 ×2 ——
  n.mm1 = await addGen(cid, 2200, 1080, '幕片上 · 亮相与登基（转场淡出淡入）', {
    genKind: 'compose',
    prompt: '',
    fps: 30,
    fit: 'crop',
    transition: 'fadeblack',
    transitionDuration: 0.6,
  })
  n.mm2 = await addGen(cid, 2200, 2120, '幕片下 · 龙环与举光（转场交叉溶解）', {
    genKind: 'compose',
    prompt: '',
    fps: 30,
    fit: 'crop',
    transition: 'dissolve',
    transitionDuration: 0.7,
  })
  await link(cid, ccIds[0]!, n.mm1, 'video')
  await link(cid, ccIds[1]!, n.mm1, 'video')
  await link(cid, ccIds[2]!, n.mm2, 'video')
  await link(cid, ccIds[3]!, n.mm2, 'video')
  await setSeq(n.mm1, 21)
  await setSeq(n.mm2, 22)
  // —— 三级合成链：成片 ——
  n.master = await addGen(cid, 2660, 1600, '成片 · 竖屏 720×1280（幕片串接）', {
    genKind: 'compose',
    prompt: '',
    fps: 30,
    fit: 'crop',
    resolution: '720x1280',
    transition: 'fade',
    transitionDuration: 0.8,
  })
  await link(cid, n.mm1, n.master, 'video')
  await link(cid, n.mm2, n.master, 'video')
  await setSeq(n.master, 31)

  // —— 字幕三模式对照（同一组镜 1-2 素材）——
  n.cutSrt = await ensureCutSubtitleAsset(projectId, sourceIds.srt)
  n.aCutSrt = await addAssetNode(cid, 1740, 3060, '字幕片段 · 镜1-2 重钉输入', n.cutSrt)
  n.xNone = await addGen(cid, 2200, 2760, '对照 · 无字幕', {
    genKind: 'compose', prompt: '', ...composeBase, align: true, subtitle: 'none',
  })
  n.xAuto = await addGen(cid, 2200, 3060, '对照 · 自动生成并烧录', {
    genKind: 'compose', prompt: '', ...composeBase, align: true, subtitle: 'auto', burnSubtitles: true,
  })
  n.xAsset = await addGen(cid, 2200, 3360, '对照 · 重钉已批准字幕（截片段）', {
    genKind: 'compose', prompt: '', ...composeBase, align: true, subtitle: 'asset',
    subtitleAssetId: n.cutSrt, burnSubtitles: true,
  })
  for (const target of [n.xNone, n.xAuto, n.xAsset]) {
    await link(cid, vdIds[0]!, target, 'video')
    await link(cid, vdIds[1]!, target, 'video')
    await link(cid, vcIds[0]!, target, 'audio')
    await link(cid, vcIds[1]!, target, 'audio')
  }

  // —— 实体一致性（跨镜锚定，参考图取自项目真实分镜图）——
  const eWoman = await upsertEntity(projectId, 'character', '白衣女子', [shots[0]!.imageId, shots[4]!.imageId], {
    summary: '冰晶王座的登基者，银白长发、白色长裙，压唇示意后举起发光物。',
    appearance: '银白长发垂落，白色长裙带薄纱，肤冷白，眼瞳泛蓝光，气质沉静克制。',
    negative: '暖色调、现代服饰、笑容夸张',
  })
  const eDragon = await upsertEntity(projectId, 'character', '白色巨龙', [shots[2]!.imageId, shots[6]!.imageId], {
    summary: '自光柱中昂首升起的白龙，龙身盘成环，与白衣女子相对。',
    appearance: '通体霜白鳞片，长角与鬃毛，双眼亮蓝，翼展巨大，体型修长。',
    negative: '暗黑魔物质感、红色眼睛、蜥蜴短颈',
  })
  const eThrone = await upsertEntity(projectId, 'scene', '冰晶王座', [shots[1]!.imageId], {
    summary: '冰雕王座与发光冰晶柱构成的登基殿堂，冷蓝辉光。',
    appearance: '半透明冰蓝王座，座面雕有龙纹，四周冰晶柱散发冷光，地面覆霜。',
    negative: '石质 throne、火焰、暖黄灯光',
  })
  n.eWoman = await addEntityNode(cid, 40, 3680, '角色 · 白衣女子', eWoman)
  n.eDragon = await addEntityNode(cid, 40, 4020, '角色 · 白色巨龙', eDragon)
  n.eThrone = await addEntityNode(cid, 40, 4360, '场景 · 冰晶王座', eThrone)

  // —— AI 重制链（就绪但计费）——
  n.tDir = await addText(cid, 460, 3680, '分镜指令 · 重制镜三', '把「白色巨龙在光柱里昂首升起」重制为更冷的竖屏镜头：光柱自天顶落下，龙身鳞片反射冰蓝辉光，雪尘悬浮，cinematic 3D 动画奇幻风')
  n.tMove = await addText(cid, 460, 4020, '镜头运动 · 重制镜三', '镜头从龙爪处缓慢上摇至龙首，穿过雪尘，最后停在昂首侧影')
  n.gImg = await addGen(cid, 920, 3680, '分镜图 · 重制镜三（计费）', { genKind: 'image', prompt: '', size: '1024x1536' })
  n.gVid = await addGen(cid, 1740, 4020, '镜头视频 · 重制镜三（计费 · 首帧锁版）', {
    genKind: 'video',
    prompt: '',
    duration: 5,
    resolution: '720p',
    aspectRatio: '9:16',
    pin: { [String(n.gImg)]: shots[2]!.imageId },
  })
  n.gVo = await addGen(cid, 920, 4360, '旁白配音 · 重制镜三（计费）', {
    genKind: 'audio', prompt: shots[2]!.line, speed: 0.95, emotion: '肃穆——语速沉稳，尾音轻微上扬',
  })
  n.aTailFrame = await addAssetNode(cid, 1300, 4180, '尾帧素材 · 镜二分镜图', shots[1]!.imageId)
  await link(cid, n.eWoman, n.gImg, 'reference')
  await link(cid, n.eDragon, n.gImg, 'reference')
  await link(cid, n.eThrone, n.gImg, 'reference')
  await link(cid, n.tDir, n.gImg, 'prompt')
  await link(cid, n.gImg, n.gVid, 'first_frame')
  await link(cid, n.aTailFrame, n.gVid, 'last_frame')
  await link(cid, n.tMove, n.gVid, 'prompt')
  await setSeq(n.gImg, 41)
  await setSeq(n.gVid, 42)

  // —— 编辑链：扩图（源图来自真实分镜图）——
  n.aEditSrc = await addAssetNode(cid, 920, 4700, '扩图源图 · 镜一分镜图', shots[0]!.imageId)
  n.gOut = await addGen(cid, 1340, 4700, '扩图 · 补全殿堂两侧（计费）', {
    genKind: 'image',
    prompt: '向两侧延展冰晶殿堂空间，补全成对冰柱与霜面地面，保持冷蓝辉光与雪尘氛围',
    size: '1024x1536',
    edit: { mode: 'outpaint', expand: { xScale: 1.4, yScale: 1.1 } },
  })
  await link(cid, n.aEditSrc, n.gOut, 'source')

  // —— 交付层：封面、宣发文案与旁白改写 ——
  n.tCover = await addText(cid, 460, 4700, '封面指令', '竖屏奇幻短片封面：白衣女子立于盘成环状的白龙之前，冰晶王座在冷蓝光柱中，上方留出标题空白区，高级质感')
  n.gCover = await addGen(cid, 920, 5040, '封面图 · 竖版（计费）', { genKind: 'image', prompt: '', size: '1024x1536' })
  n.tMat = await addText(cid, 2200, 3680, '材料 · 剧情梗概', '银白长发白衣女子压唇示意，坐上冰雕王座；白色巨龙在光柱中昂首升起，龙首与她相对，双眼亮起蓝光；龙身盘成环，她站在环中，龙口张开的那一刻她举起了光。全片 40 秒，冷蓝与冰白色调。')
  n.tCmd = await addText(cid, 2200, 4020, '指令 · 平台简介', '为这支奇幻短片写一段平台简介：不超过 90 字，含一句钩子与 3 个话题标签，不要剧透结尾。')
  n.gLlm = await addGen(cid, 2660, 3860, '文本生成 · 平台简介（按量计费）', {
    genKind: 'llm', prompt: '', temperature: 0.8, maxTokens: 1200,
  })
  n.tLines = await addText(
    cid, 2200, 4360, '旁白全文 · 八镜',
    shots.map((s, i) => `${i + 1}. ${s.line}`).join('\n'),
  )
  n.tArt = await addText(cid, 2200, 4700, '美术设定 · 冷蓝冰雪', '色调：冷蓝主光 + 冰白高光 + 深蓝阴影；质感：半透明冰晶、霜面地面、悬浮雪尘；光：自天顶落下的光柱，边缘体积光。')
  n.tRewrite = await addText(cid, 2200, 5040, '指令 · 旁白改写', '把八镜旁白改写为更凝练的诗化解说：每镜一句，每句不超过 14 字，保留登基→龙升→环抱→举光四拍递进。')
  n.gLlmLines = await addGen(cid, 2660, 4700, '文本生成 · 旁白改写（按量计费）', {
    genKind: 'llm', prompt: '', temperature: 0.7, maxTokens: 900,
  })
  await link(cid, n.eWoman, n.gCover, 'reference')
  await link(cid, n.eDragon, n.gCover, 'reference')
  await link(cid, n.tCover, n.gCover, 'prompt')
  await link(cid, n.tMat, n.gLlm, 'text')
  await link(cid, n.tCmd, n.gLlm, 'prompt')
  await link(cid, n.tLines, n.gLlmLines, 'text')
  await link(cid, n.tArt, n.gLlmLines, 'text')
  await link(cid, n.tRewrite, n.gLlmLines, 'prompt')
  await setSeq(n.gCover, 43)

  // —— 分组（嵌套三层：三级合成链父组 ⊃ 镜条素材 ⊃ 单场素材）——
  const gShotRows: number[] = []
  for (let k = 0; k < 4; k += 1) {
    gShotRows.push(
      await group(cid, `镜${k * 2 + 1}-${k * 2 + 2} 素材`, 'blue', [
        imIds[k * 2]!, vdIds[k * 2]!, vcIds[k * 2]!,
        imIds[k * 2 + 1]!, vdIds[k * 2 + 1]!, vcIds[k * 2 + 1]!,
      ]),
    )
  }
  const gShots = await group(cid, '镜条素材 · 八镜（图 / 视频 / 旁白）', 'gray', undefined, gShotRows)
  const gStage = await group(cid, '场次片 · 四级对齐合成', 'green', ccIds)
  const gAct = await group(cid, '幕片 · 串接与转场', 'amber', [n.mm1, n.mm2])
  await group(cid, '三级合成链（父组）', 'purple', [n.master], [gShots, gStage, gAct])
  const anchorIds = [n.aSrc, n.aRun, n.aFinalA, n.aSrt, n.aScript, n.aBoard, n.aLines]
  if (n.aFinalB != null) anchorIds.push(n.aFinalB)
  await group(cid, '原作锚点（对照基线）', 'gray', anchorIds)
  await group(cid, '字幕三模式对照', 'red', [n.xNone, n.xAuto, n.xAsset, n.aCutSrt])
  await group(cid, '实体一致性锚点', 'blue', [n.eWoman, n.eDragon, n.eThrone])
  await group(cid, 'AI 重制链（需计费）', 'amber', [n.tDir, n.tMove, n.gImg, n.gVid, n.gVo, n.aTailFrame, n.aEditSrc, n.gOut])
  await group(cid, '交付层 · 封面与文案（需计费）', 'purple', [
    n.tCover, n.gCover, n.tMat, n.tCmd, n.gLlm, n.tLines, n.tArt, n.tRewrite, n.gLlmLines,
  ])

  await snapshot(cid, '结构就绪 · 合成链未执行')
  await setViewport(cid, 0.28)
}

// ---------- 主流程 ----------

async function main(): Promise<void> {
  const list = await api('GET', '/projects?status=active')
  const project = (list.items as any[]).find((p) => p.name === PROJECT_NAME)
  if (!project) throw new Error(`未找到项目「${PROJECT_NAME}」——本脚本只服务该项目，不代为新建`)
  const projectId = project.id as number
  log(`目标项目 #${projectId}（${PROJECT_NAME}）`)

  const shots = await loadShots(projectId)
  log(`八镜素材就位：镜1「${shots[0]!.line}」… 镜8「${shots[7]!.line}」`)

  const [srtRows, scriptRows, boardRows, linesRows, srcRows, finalRows] = await Promise.all([
    listAssets(projectId, 'subtitle'),
    listAssets(projectId, 'script'),
    listAssets(projectId, 'storyboard'),
    listAssets(projectId, 'lines'),
    listAssets(projectId, 'source'),
    listAssets(projectId, 'final_video'),
  ])
  const runs = await api('GET', `/runs?project_id=${projectId}&status=completed`)
  const doneRun = (runs.items as any[])[0]

  const sourceIds = {
    sourceVideo: srcRows[0]?.id ?? finalRows[0]?.id,
    finalVideos: finalRows.map((r) => r.id),
    srt: srtRows[0]?.id,
    script: scriptRows[0]?.id,
    storyboard: boardRows[0]?.id,
    lines: linesRows[0]?.id,
    runId: doneRun?.id ?? null,
  }
  if (!sourceIds.sourceVideo || !sourceIds.srt || !sourceIds.script || !sourceIds.storyboard || !sourceIds.lines) {
    throw new Error('项目缺少原片 / 字幕 / 脚本 / 分镜 / 台词资产，无法搭对照基线区')
  }

  const canvas = await ensureCanvas(projectId, CANVAS_NAME)
  if (!canvas.needFill) {
    const doc = await api('GET', `/canvases/${canvas.id}`)
    log(`画布 #${canvas.id} 已有 ${doc.nodes.length} 节点 / ${doc.edges.length} 边，跳过填充`)
    await report(canvas.id, doc)
    return
  }
  log(`填充画布 #${canvas.id}`)
  await buildCanvas(canvas.id, projectId, shots, sourceIds)
  const doc = await api('GET', `/canvases/${canvas.id}`)
  await report(canvas.id, doc)
}

/** 读模型自检：坏 spec、悬空边、断边计数，外加零成本节点的执行预检清单 */
async function report(cid: number, doc: any): Promise<void> {
  const nodes = doc.nodes as any[]
  const edges = doc.edges as any[]
  const badSpec = nodes.filter((x) => x.specError)
  const dangling = edges.filter((e) => !nodes.some((x) => x.id === e.from) || !nodes.some((x) => x.id === e.to))
  const kinds = new Map<string, number>()
  for (const x of nodes) kinds.set(x.kind, (kinds.get(x.kind) ?? 0) + 1)
  const genKinds = new Map<string, number>()
  for (const x of nodes.filter((y) => y.kind === 'gen')) {
    const g = x.spec?.genKind ?? '?'
    genKinds.set(g, (genKinds.get(g) ?? 0) + 1)
  }
  const ports = new Map<string, number>()
  for (const e of edges) ports.set(e.port, (ports.get(e.port) ?? 0) + 1)

  log(`节点 ${nodes.length}（${[...kinds].map(([k, v]) => `${k} ${v}`).join(' / ')}）`)
  log(`生成子类型 ${[...genKinds].map(([k, v]) => `${k} ${v}`).join(' / ')}`)
  log(`连线 ${edges.length}（${[...ports].map(([k, v]) => `${k} ${v}`).join(' / ')}）`)
  log(`分组 ${(doc.groups as any[]).length} · 快照已建 · 视口 ${JSON.stringify(doc.canvas.viewport)}`)
  log(`坏 spec ${badSpec.length} · 悬空边 ${dangling.length}`)

  const preview = await api('POST', `/canvases/${cid}/run-preview`, {})
  const t = preview.total
  log(`执行预检：就绪 ${t.ready} / 阻塞 ${t.blocked} · 已知成本 ${t.amount} · 未计价节点 ${t.unpriced}`)
  const composeFree = preview.nodes.filter((x: any) => x.genKind === 'compose')
  log(`零成本合成节点 ${composeFree.filter((x: any) => x.ready).length}/${composeFree.length} 就绪`)
  const blocked = preview.nodes.filter((x: any) => !x.ready)
  for (const b of blocked) log(`  未就绪 · ${b.title}（${b.genKind}）：${b.problems.join('；')}`)
  console.log(`\n打开画布：${BASE_URL.replace(/:3001\b/, ':5173')}/creation?project=${doc.canvas.projectId}&canvas=${cid}`)
}

main().catch((err) => {
  console.error(`[seed] 失败：${(err as Error).message}`)
  process.exit(1)
})
