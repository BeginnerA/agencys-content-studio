/// <reference types="node" />
/**
 * 画布学习实例 seed · 短剧实战画布构建器（07 两级合成 / 08 三级合成全集 / 09 季级四级合成）。
 *
 * 从 seed-learning-canvases.ts 拆分而来：07-09 三张大规模画布共用这里的构建流程。
 *
 * 素材与基础画布一致，全部是真的：镜头位用实拍动态素材，缺素材时由实拍照片派生真实运镜短片；
 * 配音是本机中文语音合成的可听语音；字幕是按「镜头时长与朗读时长取大」排好时序的 SRT；BGM 是真实音乐。
 * 合成链在 seed 期间逐层真跑（本机 ffmpeg，零外部计费）：场次层的画面与配音输入用锁版钉成真实素材，
 * 跑出场次片后，幕片 / 集片 / 季总片吃的是上一层的真实产物，所以多级链的每一级都有成片可播。
 *
 * 声音的边界要说清：画布合成节点的声音只来自 audio 端口连入的配音与 spec.bgmAssetId 指向的音乐，
 * 下层影片自带的人声轨不会随画面一起带上去。所以人声与烧录字幕都留在场次层，往上各级只加 BGM。
 */
import {
  addAssetNode,
  addEntityNode,
  addGen,
  addText,
  api,
  group,
  link,
  pinOf,
  setSeq,
  setViewport,
  shotAsset,
  snapshot,
  subtitleAsset,
  voiceAsset,
  type Assets,
  type CanvasPlan,
  type ComposeStep,
  type Entities,
  type NodeIds,
} from './seed-learning-api'
import type { ShotSpec } from './seed-learning-media'

/** 三张画布共用的说明尾部：付费节点与成片层的读法一致，不逐张重述 */
const RUNTIME_NOTE = [
  '',
  '读这张画布的两种方式：',
  '· 合成节点已经跑出成片（选中节点 → 右侧「结果」直接播放）：它的画面与配音输入被锁版钉住了真实素材；',
  '· 图片 / 视频 / 配音 / LLM 节点已铺好连线但还没跑过：点运行会按连线取上游产物，付费通道需先在「设置 → AI 配置」配好。',
].join('\n')

/** 07 · 短剧实战：《元气小杨的一天》第1集（多场次 · 两级合成） */
export async function buildCanvas7(cid: number, assets: Assets, entities: Entities): Promise<CanvasPlan> {
  const pid = assets.projectId
  const n: NodeIds = {}
  // —— 五句台词：文本节点的正文即朗读文本，也即该段字幕（声、字、幕同源，不会各说各话）——
  const line1 = '清晨，城市刚醒。小杨的咖啡店亮起了第一盏灯。'
  const line2 = '（拉花成形）完美！今天也要元气满满呀。'
  const line3 = '老板，老样子——还有，听说你要上新品？'
  const line4 = '黄昏，打烊时分，新品终于定稿——明天，会有惊喜吗？'
  const line5 = '（看向镜头）明天新品首发，第一个来的，我请。'
  const shots = {
    a1: await shotAsset(pid, { label: '吧台做咖啡', seconds: 4, shape: 'portrait', photo: 'counter', move: 'in', clipKeys: ['counter', 'pour', 'beans'] }),
    a2: await shotAsset(pid, { label: '拉花特写', seconds: 3, shape: 'portrait', photo: 'cup', move: 'in', clipKeys: ['latte', 'sip', 'hands'] }),
    a3: await shotAsset(pid, { label: '店内交谈', seconds: 4, shape: 'portrait', photo: 'friends', move: 'out', clipKeys: ['table', 'window', 'hands'] }),
    b1: await shotAsset(pid, { label: '推门而出', seconds: 4, shape: 'portrait', photo: 'cafe', move: 'out', clipKeys: [] }),
    b2: await shotAsset(pid, { label: '黄昏回眸', seconds: 3, shape: 'portrait', photo: 'dusk', move: 'in', clipKeys: ['street', 'night'] }),
  }
  const voices = {
    a1: await voiceAsset(pid, line1, '开场旁白'),
    a2: await voiceAsset(pid, line2, '小杨·拉花'),
    a3: await voiceAsset(pid, line3, '阿乐·点单'),
    b1: await voiceAsset(pid, line4, '转折旁白'),
    b2: await voiceAsset(pid, line5, '小杨·钩子'),
  }
  const srtA = await subtitleAsset(pid, '场次A店内', [
    { line: line1, clip: shots.a1, voice: voices.a1 },
    { line: line2, clip: shots.a2, voice: voices.a2 },
    { line: line3, clip: shots.a3, voice: voices.a3 },
  ])
  const srtB = await subtitleAsset(pid, '场次B结尾', [
    { line: line4, clip: shots.b1, voice: voices.b1 },
    { line: line5, clip: shots.b2, voice: voices.b2 },
  ])
  n.s = await addText(cid, 40, 40, '📖 使用说明', [
    '学习目标：用画布完整排一集竖屏短剧，体验「两级合成」与全链路分组嵌套。',
    '',
    '① 结构：素材/实体 → 分镜图 → 镜头视频 → 场次合成A/B → 总合成；',
    '② 两级合成：场次合成（compose）的产物再作为总合成节点的 video 输入（compose → compose 连线）。',
    '   这张画布两级都已跑出成片：场次层的画面与配音锁版钉的是真实素材，总合成吃的是上一层的真实场次片；',
    '③ 场次合成开 align + 字幕 asset + 烧录：align 让第 i 段画面对第 i 段配音，字幕按实际段长重钉时间轴，',
    '   中文烧进画面。align 与转场互斥（对齐后段长已定，转场会打断配对），所以场次层不设转场；',
    '④ 总合成只拼两场场次片：加 fade 转场与本集 BGM，不再叠字幕（画面里已有场次层烧好的字）；',
    '⑤ 声音的边界：合成节点的声音只来自 audio 端口连入的配音与 spec.bgmAssetId 的音乐，',
    '   下层影片自带的人声不会随画面带上去，所以人声与字幕都放在场次层，往上各级只有 BGM 底；',
    '⑥ 实体（小杨 / 阿乐 / 咖啡馆 / 黄昏街道）挂的是实拍定妆照，保证角色与场景跨镜头一致；seq 为全片生产顺序；',
    '⑦ 交付层：竖版封面图与 LLM 发布文案——分镜图与封面要先跑图片通道才有产物，',
    '   镜头视频的 first_frame 已锁版成实拍照片，不跑分镜也能直接出片。',
    RUNTIME_NOTE,
  ].join('\n'))
  // —— 素材与实体（跨镜头一致性）——
  n.entX = await addEntityNode(cid, 40, 560, '角色 · 小杨', entities.xiaoyang)
  n.entC = await addEntityNode(cid, 40, 880, '场景 · 咖啡馆', entities.cafeScene)
  n.entA = await addEntityNode(cid, 40, 1200, '角色 · 阿乐', entities.ale)
  n.aDusk = await addAssetNode(cid, 40, 1520, '场景参考 · 黄昏街道（实拍）', assets.photos.dusk)
  n.bgm = await addAssetNode(cid, 40, 1840, 'BGM · 真实音乐（总合成注入）', assets.bgm)
  n.srtA = await addAssetNode(cid, 40, 2160, '字幕 · 场次A SRT（subtitle=asset）', srtA)
  n.srtB = await addAssetNode(cid, 40, 2440, '字幕 · 场次B SRT（subtitle=asset）', srtB)
  // —— 场次A · 咖啡店内（清晨）：3 镜头 + 3 配音 ——
  n.t1 = await addText(cid, 440, 420, '旁白 · 开场', line1)
  n.t2 = await addText(cid, 440, 740, '台词 · 小杨', line2)
  n.t3 = await addText(cid, 440, 1060, '台词 · 阿乐', line3)
  n.img1 = await addGen(cid, 840, 420, '分镜1 · 吧台做咖啡', { genKind: 'image', prompt: '竖屏短剧分镜：小杨在咖啡店吧台后制作手冲咖啡，清晨暖光，前景咖啡机虚化，电影感', size: '1024x1536' })
  n.img2 = await addGen(cid, 840, 740, '分镜2 · 拉花特写', { genKind: 'image', prompt: '竖屏特写：咖啡杯中拉花成形，热气升腾，木质桌面与暖光', size: '1024x1536' })
  n.img3 = await addGen(cid, 840, 1060, '分镜3 · 店内交谈中景', { genKind: 'image', prompt: '竖屏中景：小杨与阿乐在吧台前交谈，小杨微笑看向镜头，晨光侧逆光，生活质感', size: '1024x1536' })
  n.au1 = await addGen(cid, 1240, 420, '配音 · 开场旁白', { genKind: 'audio', prompt: '', speed: 1 })
  n.au2 = await addGen(cid, 1240, 740, '配音 · 小杨', { genKind: 'audio', prompt: '', speed: 1 })
  n.au3 = await addGen(cid, 1240, 1060, '配音 · 阿乐', { genKind: 'audio', prompt: '', speed: 1 })
  n.v1 = await addGen(cid, 1640, 420, '镜头1 · 吧台全景推近（首帧已锁版）', { genKind: 'video', prompt: '镜头从全景缓慢推近吧台，人影与蒸汽摇曳', duration: 4, resolution: '720p', aspectRatio: '9:16', pin: { [String(n.img1)]: assets.photos.counter.id } })
  n.v2 = await addGen(cid, 1640, 740, '镜头2 · 拉花微距（首帧已锁版）', { genKind: 'video', prompt: '拉花特写微距，蒸汽升腾，轻微手持晃动', duration: 3, resolution: '720p', aspectRatio: '9:16', pin: { [String(n.img2)]: assets.photos.cup.id } })
  n.v3 = await addGen(cid, 1640, 1060, '镜头3 · 交谈与微笑（首帧已锁版）', { genKind: 'video', prompt: '小杨与阿乐交谈，小杨抬头看向镜头微笑，镜头轻移', duration: 4, resolution: '720p', aspectRatio: '9:16', pin: { [String(n.img3)]: assets.photos.friends.id } })
  n.ca = await addGen(cid, 2040, 740, '场次合成A · 店内片（已出片：对齐+字幕烧录）', {
    genKind: 'compose', prompt: '', align: true, subtitle: 'asset', subtitleAssetId: srtA, burnSubtitles: true, fit: 'pad', fps: 30,
  })
  // —— 场次B · 黄昏街道（钩子结尾）：2 镜头 + 2 配音 ——
  n.t4 = await addText(cid, 440, 1920, '旁白 · 转折', line4)
  n.t5 = await addText(cid, 440, 2240, '台词 · 小杨 · 钩子', line5)
  n.img4 = await addGen(cid, 840, 1920, '分镜4 · 推门而出', { genKind: 'image', prompt: '竖屏分镜：小杨推开咖啡店玻璃门走上黄昏街道，逆光背影，门口风铃晃动', size: '1024x1536' })
  n.img5 = await addGen(cid, 840, 2240, '分镜5 · 回眸定格', { genKind: 'image', prompt: '竖屏特写：小杨站在黄昏街头回眸看向镜头，眼神明亮，背景街灯虚化', size: '1024x1536' })
  n.au4 = await addGen(cid, 1240, 1920, '配音 · 转折旁白', { genKind: 'audio', prompt: '', speed: 1 })
  n.au5 = await addGen(cid, 1240, 2240, '配音 · 钩子台词', { genKind: 'audio', prompt: '', speed: 1 })
  n.v4 = await addGen(cid, 1640, 1920, '镜头4 · 跟拍推门（首帧已锁版）', { genKind: 'video', prompt: '跟拍小杨推门走出，风铃晃动，黄昏逆光', duration: 4, resolution: '720p', aspectRatio: '9:16', pin: { [String(n.img4)]: assets.photos.cafe.id } })
  n.v5 = await addGen(cid, 1640, 2240, '镜头5 · 回眸收尾（首帧已锁版）', { genKind: 'video', prompt: '回眸定格，镜头缓推，氛围收尾', duration: 3, resolution: '720p', aspectRatio: '9:16', pin: { [String(n.img5)]: assets.photos.dusk.id } })
  n.cb = await addGen(cid, 2040, 2080, '场次合成B · 结尾片（已出片：对齐+字幕烧录）', {
    genKind: 'compose', prompt: '', align: true, subtitle: 'asset', subtitleAssetId: srtB, burnSubtitles: true, fit: 'pad', fps: 30,
  })
  // —— 交付层：总合成 / 封面 / 运营文案 ——
  n.cf = await addGen(cid, 2440, 1400, '总合成 · 第1集成片（已出片：拼场次+BGM）', {
    genKind: 'compose', prompt: '', transition: 'fade', transitionDuration: 0.8,
    bgmAssetId: assets.bgm.id, bgmVolume: 0.4, bgmFade: true, fit: 'crop', fps: 30,
  })
  n.cover = await addGen(cid, 2440, 420, '封面 · 竖版短剧封面', { genKind: 'image', prompt: '竖版短剧封面：元气少女小杨倚在咖啡店吧台边微笑，暖色店招灯箱，上方留白标题区，高级质感', size: '1024x1536' })
  n.t6 = await addText(cid, 2440, 1760, '材料 · 卖点与受众', '短剧《元气小杨的一天》第1集：咖啡店新品首发，结尾钩子「第一个来的我请」；受众 18-30 城市青年；平台：短视频。')
  n.t7 = await addText(cid, 2440, 2080, '指令 · 发布文案', '为短剧第1集写发布文案：不超过 80 字，含标题、2-3 个话题标签与互动引导。')
  n.l1 = await addGen(cid, 2440, 2440, 'LLM · 发布文案生成', { genKind: 'llm', prompt: '', temperature: 0.8, maxTokens: 1500 })
  // —— 连线（场次A）——
  await link(cid, n.entX, n.img1, 'reference')
  await link(cid, n.entC, n.img1, 'reference')
  await link(cid, n.entC, n.img2, 'reference')
  await link(cid, n.entX, n.img3, 'reference')
  await link(cid, n.entA, n.img3, 'reference')
  await link(cid, n.img1, n.v1, 'first_frame')
  await link(cid, n.img2, n.v2, 'first_frame')
  await link(cid, n.img3, n.v3, 'first_frame')
  await link(cid, n.t1, n.au1, 'prompt')
  await link(cid, n.t2, n.au2, 'prompt')
  await link(cid, n.t3, n.au3, 'prompt')
  await link(cid, n.v1, n.ca, 'video')
  await link(cid, n.v2, n.ca, 'video')
  await link(cid, n.v3, n.ca, 'video')
  await link(cid, n.au1, n.ca, 'audio')
  await link(cid, n.au2, n.ca, 'audio')
  await link(cid, n.au3, n.ca, 'audio')
  // —— 连线（场次B）——
  await link(cid, n.entX, n.img4, 'reference')
  await link(cid, n.aDusk, n.img4, 'reference')
  await link(cid, n.entX, n.img5, 'reference')
  await link(cid, n.img4, n.v4, 'first_frame')
  await link(cid, n.img5, n.v5, 'first_frame')
  await link(cid, n.t4, n.au4, 'prompt')
  await link(cid, n.t5, n.au5, 'prompt')
  await link(cid, n.v4, n.cb, 'video')
  await link(cid, n.v5, n.cb, 'video')
  await link(cid, n.au4, n.cb, 'audio')
  await link(cid, n.au5, n.cb, 'audio')
  // —— 连线（交付层，含 compose → compose 两级合成）——
  await link(cid, n.ca, n.cf, 'video')
  await link(cid, n.cb, n.cf, 'video')
  await link(cid, n.entX, n.cover, 'reference')
  await link(cid, n.entC, n.cover, 'reference')
  await link(cid, n.t6, n.l1, 'text')
  await link(cid, n.t7, n.l1, 'prompt')
  // —— 序号（全片生产顺序）——
  const seqPlan: Array<[number, number]> = [
    [n.img1, 1], [n.img2, 2], [n.img3, 3], [n.img4, 4], [n.img5, 5],
    [n.v1, 6], [n.v2, 7], [n.v3, 8], [n.v4, 9], [n.v5, 10],
    [n.ca, 11], [n.cb, 12], [n.cf, 13],
  ]
  for (const [id, s] of seqPlan) await setSeq(id, s)
  // —— 分组（嵌套：剧集父组 ⊃ 场次分镜/配音/合成 六个子组）——
  const gA1 = await group(cid, '分镜 · 店内', 'blue', [n.img1, n.img2, n.img3, n.v1, n.v2, n.v3])
  const gA2 = await group(cid, '配音 · 店内', 'green', [n.t1, n.t2, n.t3, n.au1, n.au2, n.au3])
  const gA3 = await group(cid, '场内片合成', 'red', [n.ca])
  const gB1 = await group(cid, '分镜 · 黄昏街道', 'blue', [n.img4, n.img5, n.v4, n.v5])
  const gB2 = await group(cid, '配音 · 结尾钩子', 'green', [n.t4, n.t5, n.au4, n.au5])
  const gB3 = await group(cid, '结尾片合成', 'red', [n.cb])
  await group(cid, '《元气小杨的一天》第1集（嵌套父组）', 'amber', undefined, [gA1, gA2, gA3, gB1, gB2, gB3])
  await group(cid, '素材与实体（实拍照片 / 定妆 / 音乐 / 字幕）', 'gray', [n.entX, n.entC, n.entA, n.aDusk, n.bgm, n.srtA, n.srtB])
  await group(cid, '交付与运营', 'purple', [n.cover, n.cf, n.t6, n.t7, n.l1])
  await snapshot(cid, '教学快照 · 第1集初始版')
  await setViewport(cid, 0.4)
  // 第 1 层锁版跑场次片，第 2 层吃第 1 层的真实产物出本集成片（无需再锁版）
  const layerA: ComposeStep = {
    node: n.ca,
    pin: pinOf([
      { videoNode: n.v1, audioNode: n.au1, clip: shots.a1, voice: voices.a1, line: line1 },
      { videoNode: n.v2, audioNode: n.au2, clip: shots.a2, voice: voices.a2, line: line2 },
      { videoNode: n.v3, audioNode: n.au3, clip: shots.a3, voice: voices.a3, line: line3 },
    ]),
  }
  const layerB: ComposeStep = {
    node: n.cb,
    pin: pinOf([
      { videoNode: n.v4, audioNode: n.au4, clip: shots.b1, voice: voices.b1, line: line4 },
      { videoNode: n.v5, audioNode: n.au5, clip: shots.b2, voice: voices.b2, line: line5 },
    ]),
  }
  return { layers: [[layerA, layerB], [{ node: n.cf }]] }
}

/** 08 · 短剧实战·全集：4 场次 → 2 幕 → 全集（三级合成链 + 锁版 pin + 双快照 + 编辑链） */
export async function buildCanvas8(cid: number, assets: Assets, entities: Entities): Promise<CanvasPlan> {
  const pid = assets.projectId
  const n: NodeIds = {}
  // —— 八个场次段落：文案正文 = 朗读文本 = 字幕文本；镜头位与首帧底图一一对应 ——
  const parts = {
    p1: { line: '清晨，小杨推开店门——吧台上，配方本不见了。', shot: { label: '推门停顿', seconds: 4, shape: 'portrait', photo: 'cafe', move: 'out', clipKeys: ['door', 'window', 'street'] } as ShotSpec, frame: 'cafe' as const },
    p2: { line: '别急，昨晚最后走的人，说不定看见了什么。', shot: { label: '吧台低语', seconds: 4, shape: 'portrait', photo: 'counter', move: 'in', clipKeys: ['table', 'counter', 'hands'] } as ShotSpec, frame: 'counter' as const },
    p3: { line: '监控？昨晚打烊后我明明锁了门……', shot: { label: '屏幕蓝光', seconds: 3, shape: 'portrait', photo: 'camera', move: 'in', clipKeys: [] } as ShotSpec, frame: 'camera' as const },
    p4: { line: '等等，柜台边缘有张纸条——「街角见」。', shot: { label: '纸条书写', seconds: 3, shape: 'portrait', photo: 'notes', move: 'in', clipKeys: ['writing'] } as ShotSpec, frame: 'notes' as const },
    p5: { line: '黄昏，两人循着线索走向街角。', shot: { label: '跟拍前行', seconds: 4, shape: 'portrait', photo: 'dusk', move: 'in', clipKeys: ['street', 'window', 'door'] } as ShotSpec, frame: 'dusk' as const },
    p6: { line: '是他？那个总在窗边画画的年轻人！', shot: { label: '夜色街灯', seconds: 3, shape: 'portrait', photo: 'night', move: 'out', clipKeys: ['night', 'window', 'street'] } as ShotSpec, frame: 'night' as const },
    p7: { line: '夜里回到店里，配方本静静躺回吧台，夹着一页感谢信。', shot: { label: '推近配方本', seconds: 4, shape: 'portrait', photo: 'notes', move: 'in', clipKeys: ['writing', 'table'] } as ShotSpec, frame: 'notes' as const },
    p8: { line: '（读信，笑）原来他只想给生病的妈妈烤一个生日蛋糕……下周，我们教他。', shot: { label: '收尾定格', seconds: 4, shape: 'portrait', photo: 'friends', move: 'out', clipKeys: ['table', 'sip', 'hands'] } as ShotSpec, frame: 'friends' as const },
  }
  const shotRef = {} as Record<keyof typeof parts, Awaited<ReturnType<typeof shotAsset>>>
  const voiceRef = {} as Record<keyof typeof parts, Awaited<ReturnType<typeof voiceAsset>>>
  for (const key of Object.keys(parts) as Array<keyof typeof parts>) {
    shotRef[key] = await shotAsset(pid, parts[key].shot)
    voiceRef[key] = await voiceAsset(pid, parts[key].line, parts[key].shot.label)
  }
  const srtOf = async (name: string, keys: Array<keyof typeof parts>): Promise<number> =>
    subtitleAsset(pid, name, keys.map((k) => ({ line: parts[k].line, clip: shotRef[k], voice: voiceRef[k] })))
  const srt1 = await srtOf('场次1清晨', ['p1', 'p2'])
  const srt2 = await srtOf('场次2推理', ['p3', 'p4'])
  const srt3 = await srtOf('场次3追踪', ['p5', 'p6'])
  const srt4 = await srtOf('场次4反转', ['p7', 'p8'])
  n.s = await addText(cid, -1160, 40, '📖 使用说明', [
    '学习目标：四场次短剧全集生产 —— 三级合成链、字幕与转场分层、BGM 注入、锁版与双快照。',
    '',
    '① 结构：素材/实体 → 分镜图 → 镜头视频 → 场次合成×4 → 幕片×2 → 全集成片（compose 逐级链）；',
    '② 三级合成链已逐级跑出成片：c1..c4（场次片）→ m1/m2（幕片）→ f（全集）。',
    '   场次层的画面与配音锁版钉真实素材；幕层与全集层吃的是上一层的真实产物，不再锁版；',
    '③ 字幕放在场次层（subtitle=asset + 烧录）：画布合成节点的声音只来自 audio 端口的配音与 BGM，',
    '   下层影片自带的人声不会随画面带上去，所以人声与字幕留在场次层，往上各级只加转场与 BGM，',
    '   也避免在同一画面上重复烧两行字。auto 模式（读配音自带文本自动排字幕）见「04 · 配音 + 合成」的对照节点；',
    '④ 转场放在不启对齐的层：场次层 align 与转场互斥，幕层用 fadeblack、全集层用 fade；',
    '⑤ 幕片与全集各自注入 BGM（spec.bgmAssetId / bgmVolume / bgmFade）：两枚幕片用诙谐那首，全集成片用本集主题音乐——每一级都是独立渲染，不会把两遍音乐叠在一起；',
    '⑥ 锁版 pin 的两处示例：镜头8 的 first_frame 锁定实拍「咖啡馆图」（无视分镜8 当前产物）；',
    '   编辑链的 inpaint 源图锁定同一张实拍图——扩图节点还没跑，不锁就接不上；',
    '⑦ 双快照：v1 结构就绪 / v2 调声后（镜头8 的配音语速+情绪改写），可在快照面板对比与恢复；',
    '⑧ 分镜图与封面要先跑图片通道才有产物；镜头视频已锁首帧，直接点运行也能出片。',
    RUNTIME_NOTE,
  ].join('\n'))
  // —— 素材与实体（跨镜头一致性）——
  n.entX = await addEntityNode(cid, -1160, 620, '角色 · 小杨', entities.xiaoyang)
  n.entA = await addEntityNode(cid, -1160, 940, '角色 · 阿乐', entities.ale)
  n.entC = await addEntityNode(cid, -1160, 1260, '场景 · 咖啡馆', entities.cafeScene)
  n.entD = await addEntityNode(cid, -1160, 1580, '场景 · 黄昏街道', entities.duskStreet)
  n.aCafe = await addAssetNode(cid, -760, 620, '素材 · 咖啡馆实拍（锁版目标）', assets.photos.cafe)
  n.aDusk = await addAssetNode(cid, -760, 940, '素材 · 黄昏街景（实拍）', assets.photos.dusk)
  n.aMask = await addAssetNode(cid, -760, 1260, '蒙版 · 与底图同尺寸的涂抹区', assets.maskImg)
  n.bgm = await addAssetNode(cid, -760, 1580, 'BGM · 本集主题音乐（全集成片注入）', assets.bgm)
  n.bgm2 = await addAssetNode(cid, -760, 2220, 'BGM · 诙谐（两枚幕片注入）', assets.bgmComic)
  n.aSrt = await addAssetNode(cid, -760, 1900, '字幕 · 场次1 SRT（subtitle=asset）', srt1)
  // —— 场次1 · 清晨咖啡馆（悬念开场）——
  n.t1 = await addText(cid, 80, 400, '旁白 · 开场', parts.p1.line)
  n.t2 = await addText(cid, 80, 720, '台词 · 阿乐', parts.p2.line)
  n.img1 = await addGen(cid, 480, 400, '分镜1 · 空吧台', { genKind: 'image', prompt: '竖屏分镜：清晨咖啡馆，小杨推门而入，目光落向空荡的吧台，晨光斜射，氛围微妙紧张', size: '1024x1536' })
  n.img2 = await addGen(cid, 480, 720, '分镜2 · 吧台低语', { genKind: 'image', prompt: '竖屏中景：小杨与阿乐在吧台前低声讨论，咖啡热气升腾，浅景深', size: '1024x1536' })
  n.au1 = await addGen(cid, 880, 400, '配音 · 开场旁白', { genKind: 'audio', prompt: '', speed: 0.95 })
  n.au2 = await addGen(cid, 880, 720, '配音 · 阿乐（紧张）', { genKind: 'audio', prompt: '', speed: 1.05, emotion: '紧张——语速略快，尾音压低' })
  n.v1 = await addGen(cid, 1280, 400, '镜头1 · 推门停顿（首帧已锁版）', { genKind: 'video', prompt: '推门进场，小杨停顿半秒，镜头缓推至空吧台', duration: 4, resolution: '720p', aspectRatio: '9:16', pin: { [String(n.img1)]: assets.photos[parts.p1.frame].id } })
  n.v2 = await addGen(cid, 1280, 720, '镜头2 · 低语对话（首帧已锁版）', { genKind: 'video', prompt: '两人对话中景，轻微手持晃动，气氛渐紧', duration: 4, resolution: '720p', aspectRatio: '9:16', pin: { [String(n.img2)]: assets.photos[parts.p2.frame].id } })
  n.c1 = await addGen(cid, 1680, 560, '场次合成1 · 清晨片（已出片：对齐+字幕烧录）', { genKind: 'compose', prompt: '', align: true, subtitle: 'asset', subtitleAssetId: srt1, burnSubtitles: true, fit: 'pad', fps: 30 })
  // —— 场次2 · 店内推理 ——
  n.t3 = await addText(cid, 2280, 400, '台词 · 小杨', parts.p3.line)
  n.t4 = await addText(cid, 2280, 720, '台词 · 阿乐 · 发现', parts.p4.line)
  n.img3 = await addGen(cid, 2680, 400, '分镜3 · 查看监控', { genKind: 'image', prompt: '竖屏分镜：小杨俯身查看柜台下的旧监控屏，屏幕蓝光映在脸上', size: '1024x1536' })
  n.img4 = await addGen(cid, 2680, 720, '分镜4 · 纸条特写', { genKind: 'image', prompt: '竖屏特写：阿乐捏起柜台边缘的纸条，纸条上是手写小字「街角见」', size: '1024x1536' })
  n.au3 = await addGen(cid, 3080, 400, '配音 · 小杨（疑惑）', { genKind: 'audio', prompt: '', speed: 0.95 })
  n.au4 = await addGen(cid, 3080, 720, '配音 · 阿乐 · 发现', { genKind: 'audio', prompt: '', speed: 0.98 })
  n.v3 = await addGen(cid, 3480, 400, '镜头3 · 屏幕蓝光（首帧已锁版）', { genKind: 'video', prompt: '俯身查看监控，镜头从背后缓推，蓝光闪烁', duration: 3, resolution: '720p', aspectRatio: '9:16', pin: { [String(n.img3)]: assets.photos[parts.p3.frame].id } })
  n.v4 = await addGen(cid, 3480, 720, '镜头4 · 纸条微距（首帧已锁版）', { genKind: 'video', prompt: '纸条微距推近，手写小字逐渐清晰', duration: 3, resolution: '720p', aspectRatio: '9:16', pin: { [String(n.img4)]: assets.photos[parts.p4.frame].id } })
  n.c2 = await addGen(cid, 3880, 560, '场次合成2 · 推理片（已出片：对齐+字幕烧录）', { genKind: 'compose', prompt: '', align: true, subtitle: 'asset', subtitleAssetId: srt2, burnSubtitles: true, fit: 'pad', fps: 30 })
  // —— 场次3 · 街头追踪 ——
  n.t5 = await addText(cid, 80, 1500, '旁白 · 转折', parts.p5.line)
  n.t6 = await addText(cid, 80, 1820, '台词 · 小杨 · 辨认', parts.p6.line)
  n.img5 = await addGen(cid, 480, 1500, '分镜5 · 走向街角', { genKind: 'image', prompt: '竖屏分镜：小杨与阿乐并肩走在黄昏街道，走向街角，暮色暖橙', size: '1024x1536' })
  n.img6 = await addGen(cid, 480, 1820, '分镜6 · 路灯辨认', { genKind: 'image', prompt: '竖屏中景：街角路灯下，一个年轻背影正翻着本子，小杨在远处辨认', size: '1024x1536' })
  n.au5 = await addGen(cid, 880, 1500, '配音 · 转折旁白', { genKind: 'audio', prompt: '', speed: 1 })
  n.au6 = await addGen(cid, 880, 1820, '配音 · 小杨（焦急）', { genKind: 'audio', prompt: '', speed: 1.1, emotion: '焦急——呼吸感，断句急促' })
  n.v5 = await addGen(cid, 1280, 1500, '镜头5 · 跟拍前行（首帧已锁版）', { genKind: 'video', prompt: '跟拍两人快步前行，暮色光斑流动', duration: 4, resolution: '720p', aspectRatio: '9:16', pin: { [String(n.img5)]: assets.photos[parts.p5.frame].id } })
  n.v6 = await addGen(cid, 1280, 1820, '镜头6 · 路灯下定格（首帧已锁版）', { genKind: 'video', prompt: '长焦望向路灯下的背影，轻微变焦试探', duration: 3, resolution: '720p', aspectRatio: '9:16', pin: { [String(n.img6)]: assets.photos[parts.p6.frame].id } })
  n.c3 = await addGen(cid, 1680, 1660, '场次合成3 · 追踪片（已出片：对齐+字幕烧录）', { genKind: 'compose', prompt: '', align: true, subtitle: 'asset', subtitleAssetId: srt3, burnSubtitles: true, fit: 'pad', fps: 30 })
  // —— 场次4 · 夜归反转 ——
  n.t7 = await addText(cid, 2280, 1500, '旁白 · 反转', parts.p7.line)
  n.t8 = await addText(cid, 2280, 1820, '台词 · 小杨 · 钩子', parts.p8.line)
  n.img7 = await addGen(cid, 2680, 1500, '分镜7 · 配方本归来', { genKind: 'image', prompt: '竖屏分镜：夜晚咖啡馆，吧台上配方本与一页信纸静静摆放，暖灯聚焦', size: '1024x1536' })
  n.img8 = await addGen(cid, 2680, 1820, '分镜8 · 读信微笑', { genKind: 'image', prompt: '竖屏中景：小杨与阿乐并肩读信，相视而笑，夜灯暖光', size: '1024x1536' })
  n.au7 = await addGen(cid, 3080, 1500, '配音 · 反转旁白', { genKind: 'audio', prompt: '', speed: 0.95 })
  n.au8 = await addGen(cid, 3080, 1820, '配音 · 钩子台词', { genKind: 'audio', prompt: '', speed: 1 })
  n.v7 = await addGen(cid, 3480, 1500, '镜头7 · 推近配方本（首帧已锁版）', { genKind: 'video', prompt: '从店内全景缓推至吧台上的配方本与信纸', duration: 4, resolution: '720p', aspectRatio: '9:16', pin: { [String(n.img7)]: assets.photos[parts.p7.frame].id } })
  n.v8 = await addGen(cid, 3480, 1820, '镜头8 · 收尾定格（首帧锁版为咖啡馆实拍）', { genKind: 'video', prompt: '两人读信相视而笑，镜头缓拉开，暖光收尾', duration: 4, resolution: '720p', aspectRatio: '9:16', pin: { [String(n.img8)]: assets.photos.cafe.id } })
  n.c4 = await addGen(cid, 3880, 1660, '场次合成4 · 反转片（已出片：对齐+字幕烧录）', { genKind: 'compose', prompt: '', align: true, subtitle: 'asset', subtitleAssetId: srt4, burnSubtitles: true, fit: 'pad', fps: 30 })
  // —— 后期总装：幕片 → 全集 → 交付 ——
  n.cover = await addGen(cid, 4380, 40, '封面 · 竖版悬疑封面', { genKind: 'image', prompt: '竖版短剧封面：《被偷走的配方》小杨与阿乐并肩站在夜晚咖啡馆门前，手举暖灯，上方留白标题区，悬疑而温暖', size: '1024x1536' })
  n.m1 = await addGen(cid, 4380, 560, '幕片1 · 第一幕（已出片：场次1+2 转场+BGM）', { genKind: 'compose', prompt: '', transition: 'fadeblack', transitionDuration: 0.6, bgmAssetId: assets.bgmComic.id, bgmVolume: 0.45, bgmFade: true, fit: 'crop', fps: 30 })
  n.m2 = await addGen(cid, 4380, 880, '幕片2 · 第二幕（已出片：场次3+4 转场+BGM）', { genKind: 'compose', prompt: '', transition: 'fadeblack', transitionDuration: 0.6, bgmAssetId: assets.bgmComic.id, bgmVolume: 0.45, bgmFade: true, fit: 'crop', fps: 30 })
  n.f = await addGen(cid, 4780, 720, '全集成片 · 三级链终点（已出片：两幕+本集 BGM）', {
    genKind: 'compose', prompt: '', transition: 'fade', transitionDuration: 0.8,
    bgmAssetId: assets.bgm.id, bgmVolume: 0.35, bgmFade: true, fit: 'crop', fps: 30,
  })
  n.t9 = await addText(cid, 4380, 1320, '材料 · 卖点与受众', '短剧《被偷走的配方》（《元气小杨的一天》第2集）：悬疑轻喜，四场次两幕结构；卖点：反转温情结局；受众 18-30 城市青年。')
  n.t10 = await addText(cid, 4380, 1640, '指令 · 发布文案', '为短剧第2集写发布文案：不超过 80 字，含标题、2-3 个话题标签与互动引导。')
  n.l1 = await addGen(cid, 4780, 1480, 'LLM · 发布文案生成', { genKind: 'llm', prompt: '', temperature: 0.9, maxTokens: 2000 })
  // —— 编辑链实验区（outpaint → inpaint，两级编辑）——
  n.eo = await addGen(cid, 80, 2560, '扩图 · outpaint（1.5x，源图为实拍咖啡馆）', { genKind: 'image', prompt: '向四周扩展画面，补全店内两侧货架与吊灯，保持光影一致', size: '1024x1024', edit: { mode: 'outpaint', expand: { xScale: 1.5, yScale: 1.5 } } })
  n.ei = await addGen(cid, 480, 2560, '重绘 · inpaint（已配蒙版，源图已锁版）', {
    genKind: 'image', prompt: '把吧台空位补上一本复古配方笔记', size: '1024x1024',
    edit: { mode: 'inpaint', maskAssetId: assets.maskImg },
    pin: { [String(n.eo)]: assets.photos.cafe.id },
  })
  // —— 连线（场次1）——
  await link(cid, n.entX, n.img1, 'reference')
  await link(cid, n.entC, n.img1, 'reference')
  await link(cid, n.entX, n.img2, 'reference')
  await link(cid, n.entA, n.img2, 'reference')
  await link(cid, n.entC, n.img2, 'reference')
  await link(cid, n.img1, n.v1, 'first_frame')
  await link(cid, n.img2, n.v2, 'first_frame')
  await link(cid, n.t1, n.au1, 'prompt')
  await link(cid, n.t2, n.au2, 'prompt')
  await link(cid, n.v1, n.c1, 'video')
  await link(cid, n.v2, n.c1, 'video')
  await link(cid, n.au1, n.c1, 'audio')
  await link(cid, n.au2, n.c1, 'audio')
  // —— 连线（场次2）——
  await link(cid, n.entX, n.img3, 'reference')
  await link(cid, n.entC, n.img3, 'reference')
  await link(cid, n.entA, n.img4, 'reference')
  await link(cid, n.entC, n.img4, 'reference')
  await link(cid, n.img3, n.v3, 'first_frame')
  await link(cid, n.img4, n.v4, 'first_frame')
  await link(cid, n.t3, n.au3, 'prompt')
  await link(cid, n.t4, n.au4, 'prompt')
  await link(cid, n.v3, n.c2, 'video')
  await link(cid, n.v4, n.c2, 'video')
  await link(cid, n.au3, n.c2, 'audio')
  await link(cid, n.au4, n.c2, 'audio')
  // —— 连线（场次3）——
  await link(cid, n.entX, n.img5, 'reference')
  await link(cid, n.entA, n.img5, 'reference')
  await link(cid, n.entD, n.img5, 'reference')
  await link(cid, n.entX, n.img6, 'reference')
  await link(cid, n.entD, n.img6, 'reference')
  await link(cid, n.img5, n.v5, 'first_frame')
  await link(cid, n.img6, n.v6, 'first_frame')
  await link(cid, n.t5, n.au5, 'prompt')
  await link(cid, n.t6, n.au6, 'prompt')
  await link(cid, n.v5, n.c3, 'video')
  await link(cid, n.v6, n.c3, 'video')
  await link(cid, n.au5, n.c3, 'audio')
  await link(cid, n.au6, n.c3, 'audio')
  // —— 连线（场次4）——
  await link(cid, n.entX, n.img7, 'reference')
  await link(cid, n.entC, n.img7, 'reference')
  await link(cid, n.entX, n.img8, 'reference')
  await link(cid, n.entA, n.img8, 'reference')
  await link(cid, n.entC, n.img8, 'reference')
  await link(cid, n.img7, n.v7, 'first_frame')
  await link(cid, n.img8, n.v8, 'first_frame')
  await link(cid, n.t7, n.au7, 'prompt')
  await link(cid, n.t8, n.au8, 'prompt')
  await link(cid, n.v7, n.c4, 'video')
  await link(cid, n.v8, n.c4, 'video')
  await link(cid, n.au7, n.c4, 'audio')
  await link(cid, n.au8, n.c4, 'audio')
  // —— 连线（后期总装：三级 compose 链 + 封面 + 文案）——
  await link(cid, n.c1, n.m1, 'video')
  await link(cid, n.c2, n.m1, 'video')
  await link(cid, n.c3, n.m2, 'video')
  await link(cid, n.c4, n.m2, 'video')
  await link(cid, n.m1, n.f, 'video')
  await link(cid, n.m2, n.f, 'video')
  await link(cid, n.entX, n.cover, 'reference')
  await link(cid, n.entA, n.cover, 'reference')
  await link(cid, n.entC, n.cover, 'reference')
  await link(cid, n.t9, n.l1, 'text')
  await link(cid, n.t10, n.l1, 'prompt')
  // —— 连线（编辑链：素材 → outpaint → inpaint）——
  await link(cid, n.aCafe, n.eo, 'source')
  await link(cid, n.eo, n.ei, 'source')
  // —— 序号（全片生产顺序 1-23）——
  const seqPlan: Array<[number, number]> = [
    [n.img1, 1], [n.img2, 2], [n.img3, 3], [n.img4, 4], [n.img5, 5], [n.img6, 6], [n.img7, 7], [n.img8, 8],
    [n.v1, 9], [n.v2, 10], [n.v3, 11], [n.v4, 12], [n.v5, 13], [n.v6, 14], [n.v7, 15], [n.v8, 16],
    [n.c1, 17], [n.c2, 18], [n.c3, 19], [n.c4, 20], [n.m1, 21], [n.m2, 22], [n.f, 23],
  ]
  for (const [id, s] of seqPlan) await setSeq(id, s)
  // —— 分组（三个嵌套结构：两幕父组 + 后期总装父组）——
  const gS1 = await group(cid, '场次1 · 配方失踪', 'blue', [n.t1, n.t2, n.img1, n.img2, n.au1, n.au2, n.v1, n.v2, n.c1])
  const gS2 = await group(cid, '场次2 · 店内推理', 'blue', [n.t3, n.t4, n.img3, n.img4, n.au3, n.au4, n.v3, n.v4, n.c2])
  const gS3 = await group(cid, '场次3 · 街头追踪', 'blue', [n.t5, n.t6, n.img5, n.img6, n.au5, n.au6, n.v5, n.v6, n.c3])
  const gS4 = await group(cid, '场次4 · 夜归反转', 'blue', [n.t7, n.t8, n.img7, n.img8, n.au7, n.au8, n.v7, n.v8, n.c4])
  await group(cid, '第一幕 · 疑云（场次1-2）', 'amber', undefined, [gS1, gS2])
  await group(cid, '第二幕 · 追寻（场次3-4）', 'amber', undefined, [gS3, gS4])
  const gPost1 = await group(cid, '幕片合成（三级链中段）', 'red', [n.m1, n.m2])
  const gPost2 = await group(cid, '全集与交付', 'red', [n.f, n.cover, n.t9, n.t10, n.l1])
  await group(cid, '后期总装（嵌套父组）', 'purple', undefined, [gPost1, gPost2])
  await group(cid, '素材与实体（实拍 / 定妆 / 蒙版 / 音乐 / 字幕）', 'gray', [n.s, n.entX, n.entA, n.entC, n.entD, n.aCafe, n.aDusk, n.aMask, n.bgm, n.bgm2, n.aSrt])
  await group(cid, '编辑增强实验（outpaint → inpaint）', 'teal', [n.eo, n.ei])
  // —— 双快照：v1 结构就绪 → 调声（au8）→ v2（供对比/恢复教学）——
  await snapshot(cid, '教学快照 · v1 全集结构就绪')
  await api('PATCH', `/nodes/${n.au8}`, { spec: { genKind: 'audio', prompt: '', speed: 1.15, emotion: '坚定——语速稍快，尾音上扬' } })
  await snapshot(cid, '教学快照 · v2 调声后（对比 v1）')
  await setViewport(cid, 0.25)
  const sceneStep = (node: number, keys: Array<keyof typeof parts>, videoNodes: number[], audioNodes: number[]): ComposeStep => ({
    node,
    pin: pinOf(keys.map((k, i) => ({ videoNode: videoNodes[i]!, audioNode: audioNodes[i]!, clip: shotRef[k], voice: voiceRef[k], line: parts[k].line }))),
  })
  return {
    layers: [
      [
        sceneStep(n.c1, ['p1', 'p2'], [n.v1, n.v2], [n.au1, n.au2]),
        sceneStep(n.c2, ['p3', 'p4'], [n.v3, n.v4], [n.au3, n.au4]),
        sceneStep(n.c3, ['p5', 'p6'], [n.v5, n.v6], [n.au5, n.au6]),
        sceneStep(n.c4, ['p7', 'p8'], [n.v7, n.v8], [n.au7, n.au8]),
      ],
      [{ node: n.m1 }, { node: n.m2 }],
      [{ node: n.f }],
    ],
  }
}

/** 09 单镜头迷你场次（季级实战的重复单元）：文案→配音 / 分镜→镜头 / 镜头+配音 → 场次合成 */
interface MiniScene {
  /** 文案节点 */
  t: number
  /** 分镜图节点（付费通道，留给用户跑） */
  img: number
  /** 配音节点（付费通道，产物已被锁版换成真实朗读） */
  au: number
  /** 镜头视频节点（first_frame 已锁版为实拍照片） */
  v: number
  /** 场次合成节点（seed 期间已出片） */
  c: number
}

interface MiniSceneSpec {
  x: number
  y: number
  /** 该场台词：文本节点正文 = 朗读文本 = 字幕文本 */
  line: string
  textTitle: string
  imgTitle: string
  imgPrompt: string
  auTitle: string
  speed: number
  emotion?: string
  vTitle: string
  vPrompt: string
  compTitle: string
  /** 镜头位素材（真实动态画面） */
  shot: ShotSpec
  /** 分镜首帧锁版底图（实拍照片键） */
  frame: keyof Assets['photos']
  /** 分镜图的参考实体节点 */
  refs: number[]
}

async function addMiniScene(cid: number, assets: Assets, s: MiniSceneSpec): Promise<{ scene: MiniScene; step: ComposeStep }> {
  const pid = assets.projectId
  const clip = await shotAsset(pid, s.shot)
  const voice = await voiceAsset(pid, s.line, s.shot.label)
  const srtId = await subtitleAsset(pid, s.shot.label, [{ line: s.line, clip, voice }])
  const t = await addText(cid, s.x, s.y, s.textTitle, s.line)
  const imgN = await addGen(cid, s.x + 400, s.y, s.imgTitle, { genKind: 'image', prompt: s.imgPrompt, size: '1024x1536' })
  const auN = await addGen(cid, s.x + 800, s.y, s.auTitle, {
    genKind: 'audio',
    prompt: '',
    speed: s.speed,
    ...(s.emotion ? { emotion: s.emotion } : {}),
  })
  const vN = await addGen(cid, s.x + 1200, s.y, s.vTitle, {
    genKind: 'video', prompt: s.vPrompt, duration: s.shot.seconds, resolution: '720p', aspectRatio: '9:16',
    pin: { [String(imgN)]: assets.photos[s.frame].id },
  })
  const cN = await addGen(cid, s.x + 1600, s.y, s.compTitle, { genKind: 'compose', prompt: '', align: true, subtitle: 'asset', subtitleAssetId: srtId, burnSubtitles: true, fit: 'pad', fps: 30 })
  for (const r of s.refs) await link(cid, r, imgN, 'reference')
  await link(cid, t, auN, 'prompt')
  await link(cid, imgN, vN, 'first_frame')
  await link(cid, vN, cN, 'video')
  await link(cid, auN, cN, 'audio')
  return {
    scene: { t, img: imgN, au: auN, v: vN, c: cN },
    step: { node: cN, pin: pinOf([{ videoNode: vN, audioNode: auN, clip, voice, line: s.line }]) },
  }
}

/** 09 · 季级实战：2 集 → 10 场次 → 四级合成（场次 → 幕 → 集 → 季） */
export async function buildCanvas9(cid: number, assets: Assets, entities: Entities): Promise<CanvasPlan> {
  const n: NodeIds = {}
  n.s = await addText(cid, -1200, 40, '📖 使用说明', [
    '学习目标：从「一集」升级到「一季」——多集结构、更深合成层级与更大场次规模。',
    '',
    '① 三档规模升级（对照 08 画布）：场次 10 > 4、幕 5 > 2、集 2 > 1、合成链 4 级 > 3 级；',
    '② 多集系列：第1集（6 场次 3 幕）与第2集（4 场次 2 幕）各自独立成链，最终在季总片汇合；',
    '③ 四级合成已逐级跑出成片：场次合成 ×10 → 幕片 ×5 → 集片 ×2 → 季总片。',
    '   只有最底层需要锁版（画面与配音钉真实素材），往上各级吃的都是上一层的真实产物；',
    '④ 字幕与配音放在场次层，幕 / 集 / 季各级只加转场：画布合成节点的声音来自 audio 端口的配音与 BGM，',
    '   下层影片自带的人声不会随画面带上去（人声与字幕的取舍同「08 · 短剧实战·全集」的说明）；',
    '⑤ 幕片 / 集片 / 季总片各自注入 BGM（spec.bgmAssetId / bgmVolume / bgmFade）：幕片与集片用主题音乐，季总片换另一首——',
    '   每一级都是独立渲染的一次混音，不会把上下层的音乐叠在一起；',
    '⑥ 嵌套加深：场次组 ⊂ 幕组 ⊂ 集组（三层嵌套；08 为两层），组内折叠后结构一目了然；',
    '⑦ 分镜图与季封面要先跑图片通道才有产物；10 个镜头节点的首帧都已锁版成实拍照片，直接点运行也能出片。',
    RUNTIME_NOTE,
  ].join('\n'))
  // —— 素材与实体（跨集一致性）——
  n.entX = await addEntityNode(cid, -1200, 640, '角色 · 小杨', entities.xiaoyang)
  n.entA = await addEntityNode(cid, -1200, 960, '角色 · 阿乐', entities.ale)
  n.entY = await addEntityNode(cid, -1200, 1280, '角色 · 小宇（本季新角色）', entities.xiaoyu)
  n.entC = await addEntityNode(cid, -1200, 1600, '场景 · 咖啡馆', entities.cafeScene)
  n.entD = await addEntityNode(cid, -1200, 1920, '场景 · 黄昏街道', entities.duskStreet)
  n.bgm = await addAssetNode(cid, -1200, 2300, 'BGM · 主题音乐（幕片与集片注入）', assets.bgm)
  n.bgm2 = await addAssetNode(cid, -1200, 2460, 'BGM · 另一首（季总片注入）', assets.bgmAlt)
  n.aCafe = await addAssetNode(cid, -1200, 2780, '素材 · 咖啡馆实拍（首帧锁版来源）', assets.photos.cafe)
  // —— 第1集《特殊的学徒》6 场次 / 第2集《生日快乐》4 场次 ——
  const sceneSpecs: MiniSceneSpec[] = [
    {
      x: 80, y: 400, textTitle: '台词 · 小宇（请求）', imgTitle: '分镜1 · 街角请求', auTitle: '配音 · 小宇（请求）',
      line: '小杨姐……我想学做蛋糕。下周是妈妈的生日，我想亲手做一个给她。', speed: 1.0, emotion: '紧张——语速略快，气声明显',
      imgPrompt: '竖屏分镜：黄昏街角，小宇背着画板鼓起勇气拦住刚打烊的小杨，紧张又期待，暮色暖橙',
      vTitle: '镜头1 · 街角对话（首帧已锁版）', vPrompt: '跟拍小宇文涩开口，暮色光斑流动，镜头轻推近',
      compTitle: '场次合成1 · 请求片（已出片）',
      shot: { label: '街角请求', seconds: 4, shape: 'portrait', photo: 'dusk', move: 'in', clipKeys: ['street', 'window', 'night'] },
      frame: 'dusk', refs: [n.entX, n.entY, n.entD],
    },
    {
      x: 2080, y: 400, textTitle: '台词 · 小杨（应允）', imgTitle: '分镜2 · 吧台应允', auTitle: '配音 · 小杨（温和）',
      line: '好啊——不过做蛋糕没那么简单。明天打烊后，来店里。', speed: 0.95,
      imgPrompt: '竖屏中景：咖啡馆吧台前，小杨笑着点头应允，阿乐在一旁鼓掌，暖灯氛围',
      vTitle: '镜头2 · 店内交谈（首帧已锁版）', vPrompt: '吧台对话中景，暖光摇曳，镜头轻摇',
      compTitle: '场次合成2 · 应允片（已出片）',
      shot: { label: '吧台应允', seconds: 4, shape: 'portrait', photo: 'counter', move: 'in', clipKeys: ['counter', 'table', 'hands'] },
      frame: 'counter', refs: [n.entX, n.entC],
    },
    {
      x: 80, y: 1000, textTitle: '台词 · 阿乐（打趣）', imgTitle: '分镜3 · 奶油乱飞', auTitle: '配音 · 阿乐（打趣）',
      line: '手腕要稳，别甩出去——哈哈，奶油都上墙了！', speed: 1.05, emotion: '打趣——语调上扬，带笑',
      imgPrompt: '竖屏特写：厨房里小宇手忙脚乱打发奶油，奶油飞溅到围裙，阿乐大笑',
      vTitle: '镜头3 · 厨房手忙脚乱（首帧已锁版）', vPrompt: '厨房轻喜剧节奏，镜头随奶油飞溅轻甩',
      compTitle: '场次合成3 · 磨练片（已出片）',
      shot: { label: '奶油打发', seconds: 4, shape: 'portrait', photo: 'dessert', move: 'in', clipKeys: [] },
      frame: 'dessert', refs: [n.entY, n.entC],
    },
    {
      x: 2080, y: 1000, textTitle: '台词 · 小宇（沮丧）', imgTitle: '分镜4 · 烤糊的蛋糕', auTitle: '配音 · 小宇（沮丧）',
      line: '又糊了……我是不是特别笨？', speed: 0.9, emotion: '沮丧——语速慢，气息低',
      imgPrompt: '竖屏近景：烤盘上焦黑的蛋糕胚冒着焦烟，小宇低头垂肩，灯光转冷',
      vTitle: '镜头4 · 烤箱前的沉默（首帧已锁版）', vPrompt: '固定机位，焦烟缓缓升起，人物沉默',
      compTitle: '场次合成4 · 失败片（已出片）',
      shot: { label: '烤糊的蛋糕', seconds: 3, shape: 'portrait', photo: 'dessert', move: 'out', clipKeys: [] },
      frame: 'dessert', refs: [n.entY, n.entC],
    },
    {
      x: 80, y: 1600, textTitle: '旁白 · 深夜', imgTitle: '分镜5 · 深夜练习', auTitle: '配音 · 深夜旁白',
      line: '深夜的咖啡馆还亮着灯——失败率的尽头，是越来越稳的手腕。', speed: 0.95,
      imgPrompt: '竖屏分镜：深夜咖啡馆后厨暖灯下，小宇独自反复练习打发，小杨在门口默默注视',
      vTitle: '镜头5 · 深夜灯光（首帧已锁版）', vPrompt: '从窗外夜街推近到灯火通明的咖啡馆窗户，缓慢推进',
      compTitle: '场次合成5 · 深夜片（已出片）',
      shot: { label: '深夜练习', seconds: 4, shape: 'portrait', photo: 'night', move: 'in', clipKeys: ['night', 'writing'] },
      frame: 'night', refs: [n.entY, n.entC],
    },
    {
      x: 2080, y: 1600, textTitle: '台词 · 小杨（鼓励）', imgTitle: '分镜6 · 成功的蛋糕胚', auTitle: '配音 · 小杨（鼓励）',
      line: '看，这次发得刚刚好——明天，就是正式的了。', speed: 1.0,
      imgPrompt: '竖屏特写：金黄的蛋糕胚出炉，小宇与小杨相视而笑，晨光透窗',
      vTitle: '镜头6 · 出炉瞬间（首帧已锁版）', vPrompt: '出炉瞬间轻推，热气升腾，晨光渐亮',
      compTitle: '场次合成6 · 渐成片（已出片）',
      shot: { label: '出炉瞬间', seconds: 3, shape: 'portrait', photo: 'cup', move: 'in', clipKeys: [] },
      frame: 'cup', refs: [n.entX, n.entY, n.entC],
    },
    {
      x: 80, y: 2200, textTitle: '旁白 · 前夜', imgTitle: '分镜7 · 布置现场', auTitle: '配音 · 前夜旁白',
      line: '生日前一晚，三个人把咖啡馆布置成了小小的生日现场。', speed: 0.95,
      imgPrompt: '竖屏分镜：夜晚咖啡馆挂起暖白小灯与手写横幅，三人踩着凳子在布置',
      vTitle: '镜头7 · 挂起小灯（首帧已锁版）', vPrompt: '仰拍视角：暖灯串渐次点亮，镜头缓摇',
      compTitle: '场次合成7 · 前夜片（已出片）',
      shot: { label: '布置现场', seconds: 4, shape: 'portrait', photo: 'cafe', move: 'out', clipKeys: [] },
      frame: 'cafe', refs: [n.entC, n.entY],
    },
    {
      x: 2080, y: 2200, textTitle: '台词 · 小宇（专注）', imgTitle: '分镜8 · 装饰蛋糕', auTitle: '配音 · 小宇（专注）',
      line: '妈妈喜欢草莓……中间这朵奶油花，是我画过的第一张画。', speed: 0.95,
      imgPrompt: '竖屏特写：小宇手挤奶油花，蛋糕上摆满草莓，专注的侧脸被暖灯勾勒',
      vTitle: '镜头8 · 裱花特写（首帧已锁版）', vPrompt: '微距拍裱花过程，奶油花逐渐成形',
      compTitle: '场次合成8 · 装饰片（已出片）',
      shot: { label: '纸杯蛋糕特写', seconds: 4, shape: 'portrait', photo: 'dessert', move: 'in', clipKeys: ['cake'] },
      frame: 'dessert', refs: [n.entY, n.entC],
    },
    {
      x: 80, y: 2800, textTitle: '台词 · 小杨（神秘）', imgTitle: '分镜9 · 妈妈进门', auTitle: '配音 · 小杨（神秘）',
      line: '阿姨，这边请——有个人，等您很久了。', speed: 1.0,
      imgPrompt: '竖屏分镜：咖啡馆门口，小杨引着一位女士进门，小宇在烛光后紧张站立',
      vTitle: '镜头9 · 推门瞬间（首帧已锁版）', vPrompt: '门铃响起，镜头从烛光蛋糕摇向门口，轻微晃动',
      compTitle: '场次合成9 · 惊喜片（已出片）',
      shot: { label: '推门瞬间', seconds: 3, shape: 'portrait', photo: 'cafe', move: 'in', clipKeys: ['door', 'window', 'street'] },
      frame: 'cafe', refs: [n.entX, n.entC],
    },
    {
      x: 2080, y: 2800, textTitle: '台词 · 妈妈（哽咽）', imgTitle: '分镜10 · 拥抱定格', auTitle: '配音 · 妈妈（哽咽）',
      line: '傻孩子……这是妈妈这些年，收到过最好的生日蛋糕。', speed: 0.9, emotion: '哽咽——气息断续，尾音发颤',
      imgPrompt: '竖屏中景：烛光中妈妈红着眼眶抱住小宇，小杨与阿乐在旁微笑，暖光收尾',
      vTitle: '镜头10 · 拥抱定格（首帧已锁版）', vPrompt: '环绕半圈后定格合成合影，灯光渐暖',
      compTitle: '场次合成10 · 结局片（已出片）',
      shot: { label: '生日拥抱', seconds: 4, shape: 'portrait', photo: 'friends', move: 'out', clipKeys: ['birthday'] },
      frame: 'friends', refs: [n.entY, n.entC],
    },
  ]
  const scenes: MiniScene[] = []
  const sceneSteps: ComposeStep[] = []
  for (const spec of sceneSpecs) {
    const { scene, step } = await addMiniScene(cid, assets, spec)
    scenes.push(scene)
    sceneSteps.push(step)
  }
  // —— 四级链中后段：幕片 ×5 → 集片 ×2 → 季总片 ——
  const mTitle = (label: string) => `幕片 · ${label}（已出片：两场转场+BGM）`
  // 幕片与集片各自注入主题音乐：每一级都是独立渲染，音乐只属于本级这一次混音
  const actBgm = { bgmAssetId: assets.bgm.id, bgmVolume: 0.45, bgmFade: true }
  const m11 = await addGen(cid, 4080, 400, mTitle('第1集第一幕（场次1-2）'), { genKind: 'compose', prompt: '', transition: 'fadeblack', transitionDuration: 0.6, ...actBgm, fit: 'crop', fps: 30 })
  const m12 = await addGen(cid, 4080, 1000, mTitle('第1集第二幕（场次3-4）'), { genKind: 'compose', prompt: '', transition: 'fadeblack', transitionDuration: 0.6, ...actBgm, fit: 'crop', fps: 30 })
  const m13 = await addGen(cid, 4080, 1600, mTitle('第1集第三幕（场次5-6）'), { genKind: 'compose', prompt: '', transition: 'fadeblack', transitionDuration: 0.6, ...actBgm, fit: 'crop', fps: 30 })
  const m21 = await addGen(cid, 4080, 2200, mTitle('第2集第一幕（场次1-2）'), { genKind: 'compose', prompt: '', transition: 'fadeblack', transitionDuration: 0.6, ...actBgm, fit: 'crop', fps: 30 })
  const m22 = await addGen(cid, 4080, 2800, mTitle('第2集第二幕（场次3-4）'), { genKind: 'compose', prompt: '', transition: 'fadeblack', transitionDuration: 0.6, ...actBgm, fit: 'crop', fps: 30 })
  const epBgm = { bgmAssetId: assets.bgm.id, bgmVolume: 0.4, bgmFade: true }
  const ep1 = await addGen(cid, 4480, 1000, '集片 · 第1集成片（已出片：三幕联排+BGM）', { genKind: 'compose', prompt: '', transition: 'fade', transitionDuration: 0.5, ...epBgm, fit: 'crop', fps: 30 })
  const ep2 = await addGen(cid, 4480, 2500, '集片 · 第2集成片（已出片：两幕联排+BGM）', { genKind: 'compose', prompt: '', transition: 'fade', transitionDuration: 0.5, ...epBgm, fit: 'crop', fps: 30 })
  n.season = await addGen(cid, 4880, 1750, '季总片 · 四级链终点（已出片：两集联播+季 BGM）', {
    genKind: 'compose', prompt: '', transition: 'fade', transitionDuration: 1,
    bgmAssetId: assets.bgmAlt.id, bgmVolume: 0.35, bgmFade: true, fit: 'crop', fps: 30,
  })
  n.cover = await addGen(cid, 4880, 400, '季封面 · 竖版', { genKind: 'image', prompt: '竖版季封面：《元气小杨的一天》第1季——咖啡馆暖灯下三人合影，蛋糕与烛光，上方留白标题区，治愈质感', size: '1024x1536' })
  n.trailer = await addGen(cid, 4880, 760, '下季预告 · 钩子', { genKind: 'video', prompt: '竖版预告：镜头掠过墙上的三人合影，缓缓定格在一把空椅子上，灯光渐暗', duration: 4, resolution: '720p', aspectRatio: '9:16' })
  n.tm = await addText(cid, 4880, 2300, '材料 · 全季卖点与受众', '短剧《元气小杨的一天》第1季（第1-2集）：两集连播，治愈系成长故事；卖点：师徒线 + 生日惊喜反转；受众 18-30 城市青年；平台：短视频。')
  n.tp = await addText(cid, 4880, 2620, '指令 · 季宣发文案', '为本季写宣发文案：不超过 100 字，含季标题、2-3 个话题标签与追更引导。')
  n.l1 = await addGen(cid, 4880, 2940, 'LLM · 季宣发文案生成', { genKind: 'llm', prompt: '', temperature: 0.9, maxTokens: 2000 })
  // —— 连线（四级合成链：场次 → 幕 → 集 → 季）——
  const s = scenes
  await link(cid, s[0]!.c, m11, 'video')
  await link(cid, s[1]!.c, m11, 'video')
  await link(cid, s[2]!.c, m12, 'video')
  await link(cid, s[3]!.c, m12, 'video')
  await link(cid, s[4]!.c, m13, 'video')
  await link(cid, s[5]!.c, m13, 'video')
  await link(cid, s[6]!.c, m21, 'video')
  await link(cid, s[7]!.c, m21, 'video')
  await link(cid, s[8]!.c, m22, 'video')
  await link(cid, s[9]!.c, m22, 'video')
  await link(cid, m11, ep1, 'video')
  await link(cid, m12, ep1, 'video')
  await link(cid, m13, ep1, 'video')
  await link(cid, m21, ep2, 'video')
  await link(cid, m22, ep2, 'video')
  await link(cid, ep1, n.season, 'video')
  await link(cid, ep2, n.season, 'video')
  // —— 连线（季级交付：封面 / 预告 / 宣发文案）——
  await link(cid, n.entX, n.cover, 'reference')
  await link(cid, n.entY, n.cover, 'reference')
  await link(cid, n.entC, n.cover, 'reference')
  await link(cid, n.entC, n.trailer, 'reference')
  await link(cid, n.tm, n.l1, 'text')
  await link(cid, n.tp, n.l1, 'prompt')
  // —— 序号（全季生产顺序 1-38）——
  const seqPlan: Array<[number, number]> = [
    ...s.map((x, i) => [x.img, i + 1] as [number, number]),
    ...s.map((x, i) => [x.v, i + 11] as [number, number]),
    ...s.map((x, i) => [x.c, i + 21] as [number, number]),
    [m11, 31], [m12, 32], [m13, 33], [m21, 34], [m22, 35],
    [ep1, 36], [ep2, 37], [n.season, 38],
  ]
  for (const [id, seq] of seqPlan) await setSeq(id, seq)
  // —— 分组（三层嵌套：场次 ⊂ 幕 ⊂ 集；季级交付独立成组）——
  const groupTitles = [
    '第1集 · 场次1 · 街角请求', '第1集 · 场次2 · 店内应允', '第1集 · 场次3 · 第一次打发',
    '第1集 · 场次4 · 第一炉失败', '第1集 · 场次5 · 深夜练习', '第1集 · 场次6 · 渐入佳境',
    '第2集 · 场次1 · 生日前夜', '第2集 · 场次2 · 精心装饰', '第2集 · 场次3 · 生日惊喜', '第2集 · 场次4 · 拥抱与约定',
  ]
  const gScenes = await Promise.all(
    s.map((x, i) => group(cid, groupTitles[i]!, 'blue', [x.t, x.img, x.au, x.v, x.c])),
  )
  const gM11 = await group(cid, '第1集 · 第一幕 · 请求（场次1-2）', 'amber', undefined, [gScenes[0]!, gScenes[1]!])
  const gM12 = await group(cid, '第1集 · 第二幕 · 磨练（场次3-4）', 'amber', undefined, [gScenes[2]!, gScenes[3]!])
  const gM13 = await group(cid, '第1集 · 第三幕 · 渐成（场次5-6）', 'amber', undefined, [gScenes[4]!, gScenes[5]!])
  const gM21 = await group(cid, '第2集 · 第一幕 · 准备（场次1-2）', 'amber', undefined, [gScenes[6]!, gScenes[7]!])
  const gM22 = await group(cid, '第2集 · 第二幕 · 惊喜（场次3-4）', 'amber', undefined, [gScenes[8]!, gScenes[9]!])
  await group(cid, '第1集《特殊的学徒》（嵌套：集 ⊃ 幕 ⊃ 场次）', 'teal', undefined, [gM11, gM12, gM13])
  await group(cid, '第2集《生日快乐》（嵌套：集 ⊃ 幕 ⊃ 场次）', 'teal', undefined, [gM21, gM22])
  await group(cid, '幕片合成（四级链 · 第2级）', 'red', [m11, m12, m13, m21, m22])
  await group(cid, '集片 · 季总装（四级链 · 第3-4级）', 'purple', [ep1, ep2, n.season, n.cover, n.trailer, n.tm, n.tp, n.l1])
  await group(cid, '素材与实体（跨集一致性）', 'gray', [n.s, n.entX, n.entA, n.entY, n.entC, n.entD, n.bgm, n.bgm2, n.aCafe])
  // —— 双快照：v1 季结构就绪 → 调声（第1集场次6 的配音）→ v2（供对比/恢复教学）——
  await snapshot(cid, '教学快照 · v1 季结构就绪')
  await api('PATCH', `/nodes/${s[5]!.au}`, { spec: { genKind: 'audio', prompt: '', speed: 1.08, emotion: '欣慰——语速缓和，尾音带笑意' } })
  await snapshot(cid, '教学快照 · v2 调声后（对比 v1）')
  await setViewport(cid, 0.22)
  return {
    layers: [
      sceneSteps,
      [{ node: m11 }, { node: m12 }, { node: m13 }, { node: m21 }, { node: m22 }],
      [{ node: ep1 }, { node: ep2 }],
      [{ node: n.season }],
    ],
  }
}
