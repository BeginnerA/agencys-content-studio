/**
 * 画布学习实例 seed —— 创建演示项目「画布学习实例」及 9 个复杂画布（含短剧实战、三级合成与季级四级合成）。
 *
 * 目的：给用户一套可直接在 UI 中打开、把玩、运行的画布教学实例，
 * 覆盖全部节点类型（asset/gen/text/entity/run 中除 run 外全部）、
 * 全部端口（reference/first_frame/last_frame/source/prompt/text/video/audio）、
 * gen 子类型（image/video/audio/compose/llm）、edit（inpaint/outpaint）、
 * 多级合成（compose → compose 链，08 到三级、09 到季级四级）、分组（含嵌套三层）、seq 故事板序号、快照、视口。
 *
 * 素材全部是真的：照片从 Pexels / Unsplash 取实拍图，镜头用实拍动态素材、缺素材时由实拍照片
 * 派生真实运镜，配音是本机中文语音合成的可听语音，BGM 是真实音乐，字幕是按镜头时长排好时序的 SRT。
 * 合成链的输入用锁版（spec.pin）钉住这些真实素材，所以 seed 结束时合成节点已经跑出真成片——
 * 打开画布就能播放，不必先付费跑一遍上游模型。付费节点（图片 / 视频 / 配音 / LLM）只铺好连线，
 * 交给用户点运行；seed 全程不触发任何计费调用。
 *
 * 方式：纯 HTTP API 驱动（服务需已启动，默认 http://127.0.0.1:3001）。
 * 幂等：同名项目 / 实体 / 素材（sha256 去重）/ 画布复用；画布已有节点则跳过填充。
 *
 * 运行：pnpm --filter @acs/server exec tsx scripts/seed-learning-canvases.ts
 * 可用环境变量 CSTUDIO_BASE_URL 覆盖服务地址；ACS_SEED_REBUILD=1 先清空画布再重铺（清空前自动留快照）；
 * ACS_SEED_ONLY=08,09 只重铺名单内的画布，其余不动。
 *
 * 结构（本文件为编排入口 + 01-06 基础画布构建器）：
 *   - seed-learning-api.ts：HTTP 工具 + 领域操作 + 素材上挂 + 逐层执行与验收
 *   - seed-learning-media.ts：真实素材层（下载 / ffmpeg 派生 / 本机中文朗读）
 *   - seed-learning-canvases-drama.ts：07-09 短剧实战 / 全集 / 季级画布构建器
 */
/// <reference types="node" />
import {
  addAssetNode,
  addEntityNode,
  addGen,
  addText,
  API,
  api,
  attachEntityRefs,
  auditCanvas,
  BASE,
  ensureCanvas,
  ensureEntity,
  ensureProject,
  group,
  link,
  log,
  musicAsset,
  photoAsset,
  pinOf,
  PROJECT_NAME,
  runComposeLayers,
  setSeq,
  setViewport,
  shotAsset,
  snapshot,
  subtitleAsset,
  uploadMedia,
  voiceAsset,
  type Assets,
  type CanvasAudit,
  type CanvasPlan,
  type Entities,
  type LayerOutcome,
  type MediaRef,
  type NodeIds,
} from './seed-learning-api'
import { makeMaskPng } from './seed-learning-media'
import { buildCanvas7, buildCanvas8, buildCanvas9 } from './seed-learning-canvases-drama'

// ---------- 六个基础教学画布（01-06 基础串联；07-09 见 seed-learning-canvases-drama.ts） ----------

/** 01 · 入门：文本 → 图片生成 */
async function buildCanvas1(cid: number): Promise<CanvasPlan> {
  const n: NodeIds = {}
  n.s = await addText(cid, 40, 40, '📖 使用说明', [
    '学习目标：认识最基本的「提示词 → 图片」链路。',
    '',
    '① 左侧两个文本节点是画面描述，经 prompt 端口（橙色连线）喂给右侧图片生成节点；',
    '② 选中生成节点 → 右侧检查器可改尺寸等参数，点「运行」出图（可选 ×1~×4 变体），出图后右侧「结果」列表里可逐张采纳；',
    '③ 两个生成节点带 seq 序号（故事板角标），用于排序与导出命名，不参与执行；',
    '④ 试试：拖动节点、框选多个节点一起移动、Ctrl+滚轮缩放、滚轮平移。',
    '',
    '运行前提：这个项目要配好图片生成实例，否则点运行会报通道不可用。本张画布不含素材节点，没有需要等待的上游。',
  ].join('\n'))
  n.t1 = await addText(cid, 40, 400, '提示词 · 镜头1', '清晨的咖啡馆，木质桌面上冒着热气的拿铁，阳光透过落地窗形成柔和逆光，浅景深，电影感光影，写实摄影风格')
  n.t2 = await addText(cid, 40, 720, '提示词 · 镜头2', '清晨咖啡馆全景，暖色木质装修，窗外街道微亮，晨雾与光束穿过玻璃，安静氛围，广角镜头，写实摄影风格')
  n.g1 = await addGen(cid, 460, 380, '镜头1 · 拿铁特写', { genKind: 'image', prompt: '', size: '1024x1024' })
  n.g2 = await addGen(cid, 460, 700, '镜头2 · 咖啡馆全景', { genKind: 'image', prompt: '', size: '1024x1024' })
  await link(cid, n.t1, n.g1, 'prompt')
  await link(cid, n.t2, n.g2, 'prompt')
  await setSeq(n.g1, 1)
  await setSeq(n.g2, 2)
  await group(cid, '① 提示词', 'gray', [n.t1, n.t2])
  await group(cid, '② 图片生成', 'amber', [n.g1, n.g2])
  await setViewport(cid, 0.9)
  return { layers: [] }
}

/** 02 · 参考图：多参考 / 局部重绘 / 扩图 */
async function buildCanvas2(cid: number, assets: Assets): Promise<CanvasPlan> {
  const n: NodeIds = {}
  const cafe = assets.photos.cafe
  const camera = assets.photos.camera
  n.s = await addText(cid, 40, 40, '📖 使用说明', [
    '学习目标：参考图进、生成图出，以及编辑节点（局部重绘 / 扩图）。',
    '',
    '① 素材节点里是实拍照片，经 reference 端口（紫色）给生成节点当参考（图片节点≤6 张、视频≤2 张）；',
    '② 链式参考：第二个图片节点的参考来自第一个节点的产物。第一个还没跑，所以这里用锁版把一张实拍图钉成它的输入',
    '   （检查器「锁版」里能看到钉住的是哪张图）——不花钱也能直接点运行，看链路怎么走；',
    '③ 局部重绘节点已经带好蒙版（与底图同尺寸的涂抹区），运行前可在检查器里重涂自己的区域；',
    '④ 扩图（outpaint）在 spec.edit.expand 里设扩展比例，这里向四周各扩 1.5 倍；',
    '⑤ 试试：删掉一条连线再重新拖接、把参考图节点拖到别的生成节点旁、在检查器里换锁版钉住的素材。',
  ].join('\n'))
  n.a1 = await addAssetNode(cid, 40, 400, '参考图 · 咖啡馆内景（实拍）', cafe)
  n.a2 = await addAssetNode(cid, 40, 760, '参考图 · 复古胶片相机（实拍）', camera)
  n.g1 = await addGen(cid, 460, 380, '多参考 · 场景变体', { genKind: 'image', prompt: '融合两张参考图的元素，生成同一场景的三种构图变体', size: '1024x1024' })
  // 锁版键 = 上游节点 id，值 = 钉住的资产 id；入边在下面建，两边齐了锁版才生效
  n.g2 = await addGen(cid, 460, 720, '链式参考 · 二次细化（输入已锁版）', {
    genKind: 'image', prompt: '在参考图基础上细化细节、统一色调与光照', size: '1024x1024',
    pin: { [String(n.g1)]: camera.id },
  })
  n.e1 = await addGen(cid, 880, 380, '局部重绘 · inpaint（已带蒙版）', { genKind: 'image', prompt: '把画面里的拿铁杯替换成玻璃水杯', size: '1024x1024', edit: { mode: 'inpaint', maskAssetId: assets.maskImg } })
  n.e2 = await addGen(cid, 880, 720, '扩图 · outpaint（输入已锁版）', {
    genKind: 'image', prompt: '向画面四周扩展，补全窗外街道与天空', size: '1024x1024',
    edit: { mode: 'outpaint', expand: { xScale: 1.5, yScale: 1.5 } },
    pin: { [String(n.g1)]: cafe.id },
  })
  await link(cid, n.a1, n.g1, 'reference')
  await link(cid, n.a2, n.g1, 'reference')
  await link(cid, n.g1, n.g2, 'reference')
  await link(cid, n.a1, n.e1, 'source')
  await link(cid, n.g1, n.e2, 'source')
  await setSeq(n.g1, 1)
  await setSeq(n.g2, 2)
  await group(cid, '参考素材（实拍照片）', 'gray', [n.a1, n.a2])
  await group(cid, '生成链（链式参考）', 'purple', [n.g1, n.g2])
  await group(cid, '编辑区（重绘 / 扩图）', 'red', [n.e1, n.e2])
  await setViewport(cid, 0.85)
  return { layers: [] }
}

/** 03 · 视频：首尾帧与运镜 */
async function buildCanvas3(cid: number, assets: Assets, entities: Entities): Promise<CanvasPlan> {
  const n: NodeIds = {}
  n.s = await addText(cid, 40, 40, '📖 使用说明', [
    '学习目标：视频生成节点的三种输入方式。',
    '',
    '① first_frame / last_frame（首帧 / 尾帧）：各接 1 张实拍照片，控制镜头起点与终点——这里的两张分别是白天的咖啡馆与黄昏的城市，出片会真实地从白天过渡到黄昏；',
    '② reference（参考图 ≤2）：不锁首尾帧，只给风格 / 角色参考；',
    '③ prompt 端口：接文本节点的运镜与动作描述；',
    '④ 实体节点（角色 · 小杨）可直接当参考——它的参考图是实拍定妆照，这是角色跨镜头一致性的关键；',
    '⑤ 视频节点 spec 可设 duration（秒）、resolution、aspectRatio。',
    '',
    '运行前提：视频生成按秒计费，本张画布的两个视频节点都留给用户自己点运行，脚本不会触发。',
  ].join('\n'))
  n.t1 = await addText(cid, 40, 400, '运镜描述', '镜头从咖啡杯特写缓慢推向窗外街景，晨光逐渐变暖，轻微手持晃动感')
  n.a1 = await addAssetNode(cid, 40, 740, '首帧 · 咖啡馆内景（实拍）', assets.photos.cafe)
  n.a2 = await addAssetNode(cid, 40, 1060, '尾帧 · 黄昏城市（实拍）', assets.photos.dusk)
  n.ent1 = await addEntityNode(cid, 40, 1380, '角色 · 小杨（实体，实拍定妆照）', entities.xiaoyang)
  n.v1 = await addGen(cid, 460, 400, '视频1 · 首尾帧过渡', { genKind: 'video', prompt: '', duration: 5, resolution: '720p', aspectRatio: '16:9' })
  n.v2 = await addGen(cid, 460, 820, '视频2 · 角色参考 + 运镜', { genKind: 'video', prompt: '小杨推门走进咖啡馆，镜头平移跟随，自然光', duration: 5, resolution: '720p', aspectRatio: '16:9' })
  await link(cid, n.t1, n.v1, 'prompt')
  await link(cid, n.a1, n.v1, 'first_frame')
  await link(cid, n.a2, n.v1, 'last_frame')
  await link(cid, n.a1, n.v2, 'reference')
  await link(cid, n.ent1, n.v2, 'reference')
  await setSeq(n.v1, 1)
  await setSeq(n.v2, 2)
  await group(cid, '视频生成', 'orange', [n.v1, n.v2])
  await group(cid, '文本与素材（实拍）', 'gray', [n.t1, n.a1, n.a2, n.ent1])
  await setViewport(cid, 0.7)
  return { layers: [] }
}

/** 04 · 配音 + 合成：成片流水线 */
async function buildCanvas4(cid: number, assets: Assets): Promise<CanvasPlan> {
  const n: NodeIds = {}
  const pid = assets.projectId
  const line1 = '清晨的第一缕阳光落在咖啡杯上，新的一天开始了。'
  const line2 = '她推开门，熟悉的风铃声响起——老地方，老味道。'
  const shotA = await shotAsset(pid, { label: '拿铁推镜', seconds: 4, shape: 'landscape', photo: 'cup', move: 'in', clipKeys: ['latte', 'pour', 'sip'] })
  const shotB = await shotAsset(pid, { label: '推门入店', seconds: 5, shape: 'landscape', photo: 'cafe', move: 'out', clipKeys: ['door', 'window', 'street'] })
  const vo1 = await voiceAsset(pid, line1, '第1句')
  const vo2 = await voiceAsset(pid, line2, '第2句')
  const srtId = await subtitleAsset(pid, '成片04', [
    { line: line1, clip: shotA, voice: vo1 },
    { line: line2, clip: shotB, voice: vo2 },
  ])
  n.s = await addText(cid, 40, 40, '📖 使用说明', [
    '学习目标：audio（配音）与 compose（合成）节点，以及锁版如何把一条合成链变成「打开就能播」。',
    '',
    '① 文本节点经 prompt 连到 audio 节点即生成配音，可设 voice / speed / emotion；',
    '② compose 多入单出：video 口接画面（≤4）、audio 口接配音（≤4），连线顺序即配对顺序；',
    '③ align=true → video[i] ↔ audio[i] 按顺序对齐（段时长取较长者）；',
    '④ 合成（本机 ffmpeg）不产生外部计费，可以反复跑；',
    '⑤ BGM 不走连线：在 compose 检查器里选本项目的音频资产，左下「BGM」组里是真实音乐。',
    '',
    '本张画布已经跑出成片：「成片 · 锁版直跑」把两段镜头与两段中文配音锁版钉成真实素材，seed 时直接合成，',
    '右侧「结果」里能播放，字幕是烧进画面的中文。',
    '「对照 · 需要真跑上游」没有锁版，所以现在显示「引用节点暂无成功产物」——这是先跑上游再合成的常态。',
    '跑完画面与配音节点后再点它，会吃真实产物；它的字幕模式是 auto，即按配音节点的朗读文本自动排字幕',
    '（auto 读的是音频资产里记录的朗读文本：跑配音节点产出的音频带这段文本，从本地导入的音频没有，',
    '所以上面那条成片用的是 asset 模式——重钉一份排好时序的 SRT）。',
  ].join('\n'))
  n.t1 = await addText(cid, 40, 460, '旁白 · 第1句', line1)
  n.t2 = await addText(cid, 40, 760, '旁白 · 第2句', line2)
  n.bgm = await addAssetNode(cid, 40, 1060, 'BGM · 真实音乐（mp3）', assets.bgm)
  n.sh1 = await addAssetNode(cid, 460, 1060, '锁版素材 · 镜头1（实拍画面）', shotA)
  n.sh2 = await addAssetNode(cid, 460, 1240, '锁版素材 · 镜头2（实拍画面）', shotB)
  n.v1 = await addGen(cid, 460, 440, '画面1 · 拿铁特写', { genKind: 'video', prompt: '拿铁咖啡特写，热气升腾，镜头缓慢推近', duration: 4, resolution: '720p', aspectRatio: '16:9' })
  n.v2 = await addGen(cid, 460, 720, '画面2 · 推门入店', { genKind: 'video', prompt: '小杨推门走进咖啡馆，风铃晃动，镜头平移跟随', duration: 5, resolution: '720p', aspectRatio: '16:9' })
  n.au1 = await addGen(cid, 880, 440, '配音 · 第1句', { genKind: 'audio', prompt: '', speed: 1 })
  n.au2 = await addGen(cid, 880, 720, '配音 · 第2句', { genKind: 'audio', prompt: '', speed: 1 })
  n.c1 = await addGen(cid, 880, 1020, '成片 · 锁版直跑（烧录中文字幕）', {
    genKind: 'compose', prompt: '',
    transition: 'dissolve', transitionDuration: 0.5,
    align: true, subtitle: 'asset', subtitleAssetId: srtId, burnSubtitles: true, fit: 'pad', fps: 30,
    bgmAssetId: assets.bgm.id, bgmVolume: 0.35, bgmFade: true,
  })
  n.c2 = await addGen(cid, 1300, 560, '对照 · 需要真跑上游（字幕走 auto）', {
    genKind: 'compose', prompt: '',
    transition: 'dissolve', transitionDuration: 0.5,
    align: true, subtitle: 'auto', burnSubtitles: true, fit: 'pad', fps: 30,
    bgmAssetId: assets.bgm.id, bgmVolume: 0.35, bgmFade: true,
  })
  await link(cid, n.t1, n.au1, 'prompt')
  await link(cid, n.t2, n.au2, 'prompt')
  await link(cid, n.v1, n.c1, 'video')
  await link(cid, n.v2, n.c1, 'video')
  await link(cid, n.au1, n.c1, 'audio')
  await link(cid, n.au2, n.c1, 'audio')
  await link(cid, n.v1, n.c2, 'video')
  await link(cid, n.v2, n.c2, 'video')
  await link(cid, n.au1, n.c2, 'audio')
  await link(cid, n.au2, n.c2, 'audio')
  await setSeq(n.v1, 1)
  await setSeq(n.v2, 2)
  await setSeq(n.c1, 3)
  await group(cid, '文案', 'gray', [n.t1, n.t2])
  await group(cid, '画面（付费生成）', 'blue', [n.v1, n.v2])
  await group(cid, '配音（付费生成）', 'green', [n.au1, n.au2])
  await group(cid, '合成', 'red', [n.c1, n.c2])
  await group(cid, '锁版素材与 BGM（spec.bgmAssetId 指向音乐）', 'pink', [n.bgm, n.sh1, n.sh2])
  await snapshot(cid, '教学快照 · 初始版')
  await setViewport(cid, 0.6)
  return {
    layers: [[{ node: n.c1, pin: pinOf([{ videoNode: n.v1, audioNode: n.au1, clip: shotA, voice: vo1, line: line1 }, { videoNode: n.v2, audioNode: n.au2, clip: shotB, voice: vo2, line: line2 }]) }]],
    // 对照节点刻意不锁版：它的未就绪状态本身就是「先跑上游」的教学内容
    blocked: [n.c2],
  }
}

/** 05 · LLM 文本处理链 */
async function buildCanvas5(cid: number): Promise<CanvasPlan> {
  const n: NodeIds = {}
  n.s = await addText(cid, 40, 40, '📖 使用说明', [
    '学习目标：llm 节点的「材料 + 指令 → 产物 → 再加工」。',
    '',
    '① text 端口（青色）：多段文本材料（≤4）作为 LLM 的上下文输入；',
    '② prompt 端口（橙色）：指令。可来自文本节点，也可来自上游 LLM 的产物；',
    '③ LLM 产物是文本资产：可继续喂下游 LLM（改写链），也能直接给图片节点当提示词；',
    '④ 这条链必须按顺序跑：先 LLM1，再 LLM2，最后图片节点。上游还没出产物时，下游的问题清单会列出',
    '   「提示词来源 #N 暂无文本或为空」——这是链式依赖的正常状态，不是连线接错了。',
    '   注意：跑完 LLM1 后，LLM2 的角标可能仍提示这一条（画布上的就绪判定只看文本节点），',
    '   此时直接点运行即可——执行时读的是 LLM1 产物的正文，以实际运行结果为准；',
    '⑤ 运行 LLM 前需在「设置 → AI 配置」配好 LLM 实例；锁版钉不住这条链（锁版换的是素材资产，换不了文本），',
    '   所以 LLM 节点必须真跑。检查器可调 temperature / maxTokens。',
  ].join('\n'))
  n.t1 = await addText(cid, 40, 480, '素材 · 产品卖点', '手冲咖啡豆：云南高海拔产区、日晒处理、果香明亮、回甘持久、限量 200 包。')
  n.t2 = await addText(cid, 40, 780, '素材 · 用户评价', '用户A：果香明显，酸度轻盈，早上来一杯很提神。用户B：包装好看，送人很有面子，回购第三次了。')
  n.t3 = await addText(cid, 40, 1080, '指令 · 标题生成', '根据材料提炼 5 个短视频标题：每条不超过 15 字，带情绪钩子，避免夸张词。')
  n.l1 = await addGen(cid, 460, 700, 'LLM1 · 标题生成', { genKind: 'llm', prompt: '', temperature: 0.9, maxTokens: 2000 })
  n.l2 = await addGen(cid, 880, 500, 'LLM2 · 风格改写', { genKind: 'llm', prompt: '把上游生成的标题改写成种草文案：口语化、带 2-3 个表情符号和话题标签' })
  n.g1 = await addGen(cid, 880, 900, '图片 · 用 LLM 文案出图', { genKind: 'image', prompt: '', size: '1024x1024' })
  await link(cid, n.t1, n.l1, 'text')
  await link(cid, n.t2, n.l1, 'text')
  await link(cid, n.t3, n.l1, 'prompt')
  await link(cid, n.l1, n.l2, 'prompt')
  await link(cid, n.l2, n.g1, 'prompt')
  await group(cid, '输入材料', 'gray', [n.t1, n.t2, n.t3])
  await group(cid, 'LLM 链', 'purple', [n.l1, n.l2])
  await group(cid, '产物复用', 'amber', [n.g1])
  await setViewport(cid, 0.8)
  // 三个节点都依赖已配置的模型通道，且必须顺序执行——seed 不跑付费调用，故全部登记为刻意未就绪
  return { layers: [], blocked: [n.l1, n.l2, n.g1] }
}

/** 06 · 综合实战：嵌套分组 + 全要素 */
async function buildCanvas6(cid: number, assets: Assets, entities: Entities): Promise<CanvasPlan> {
  const n: NodeIds = {}
  const pid = assets.projectId
  const line1 = '小杨走进咖啡馆，对着镜头微笑：今天也要元气满满呀。'
  const line2 = '朋友举起咖啡杯：干杯，为我们的小店！'
  const shotA = await shotAsset(pid, { label: '窗边晨光', seconds: 5, shape: 'landscape', photo: 'cafe', move: 'in', clipKeys: [] })
  const shotB = await shotAsset(pid, { label: '碰杯瞬间', seconds: 4, shape: 'landscape', photo: 'friends', move: 'out', clipKeys: ['toast'] })
  const vo1 = await voiceAsset(pid, line1, '小杨')
  const vo2 = await voiceAsset(pid, line2, '朋友')
  const srtId = await subtitleAsset(pid, '成片06', [
    { line: line1, clip: shotA, voice: vo1 },
    { line: line2, clip: shotB, voice: vo2 },
  ])
  n.s = await addText(cid, 40, 40, '📖 使用说明', [
    '学习目标：把前面所有能力串成一条完整流水线，并体验分组嵌套、锁版与快照。',
    '',
    '① 嵌套分组：外层「第一幕」包住「画面」「配音」「素材」三个子组；组可折叠、改名、换色；',
    '② 实体节点（角色小杨 / 场景咖啡馆）的参考图是实拍定妆照，作为生成输入保证跨镜头一致；',
    '③ 画面链：图片 →（首帧/尾帧）→ 视频。图片与视频节点都做了锁版，所以不用先付费跑上游，',
    '   直接点视频节点也能出片（首尾帧是真实照片）；',
    '④ 成片节点用 asset 字幕模式重钉一份排好时序的 SRT 并烧录，seed 时已合成出真成片，可在结果里播放；',
    '⑤ 右上角「快照」：已存了一份初始快照，随便折腾后可以一键恢复。',
  ].join('\n'))
  n.ent1 = await addEntityNode(cid, 40, 1080, '角色 · 小杨（实拍定妆照）', entities.xiaoyang)
  n.ent2 = await addEntityNode(cid, 40, 1400, '场景 · 咖啡馆（实拍定妆照）', entities.cafeScene)
  n.a1 = await addAssetNode(cid, 40, 1720, '参考 · 黄昏城市（实拍）', assets.photos.dusk)
  n.t1 = await addText(cid, 40, 460, '台词 · 小杨', line1)
  n.t2 = await addText(cid, 40, 780, '台词 · 朋友', line2)
  n.srt = await addAssetNode(cid, 40, 2040, '字幕 · 按时序排好的 SRT（subtitle=asset 用）', srtId)
  n.sh1 = await addAssetNode(cid, 40, 2340, '锁版素材 · 镜头1（实拍画面）', shotA)
  n.sh2 = await addAssetNode(cid, 40, 2640, '锁版素材 · 镜头2（实拍画面）', shotB)
  n.img1 = await addGen(cid, 460, 440, '分镜1 · 窗边喝咖啡', { genKind: 'image', prompt: '小杨坐在窗边搅拌拿铁，暖色晨光，写实电影感', size: '1024x1024' })
  n.img2 = await addGen(cid, 460, 760, '分镜2 · 黄昏特写', { genKind: 'image', prompt: '特写：木质桌上的拿铁，窗外黄昏，浅景深', size: '1024x1024' })
  n.img3 = await addGen(cid, 460, 1080, '分镜3 · 碰杯瞬间', { genKind: 'image', prompt: '小杨与朋友碰杯的瞬间，笑容灿烂，暖调', size: '1024x1024' })
  n.v1 = await addGen(cid, 880, 440, '视频1 · 环绕镜头（首尾帧已锁版）', {
    genKind: 'video', prompt: '镜头缓慢环绕，从拿铁推向窗边的小杨', duration: 5, resolution: '720p', aspectRatio: '16:9',
    pin: { [String(n.img1)]: assets.photos.cup.id, [String(n.img2)]: assets.photos.dusk.id },
  })
  n.v2 = await addGen(cid, 880, 760, '视频2 · 碰杯慢镜头（首帧已锁版）', {
    genKind: 'video', prompt: '碰杯动作慢镜头，光线温暖', duration: 5, resolution: '720p', aspectRatio: '16:9',
    pin: { [String(n.img3)]: assets.photos.friends.id },
  })
  n.au1 = await addGen(cid, 880, 1080, '配音 · 小杨', { genKind: 'audio', prompt: '', speed: 1 })
  n.au2 = await addGen(cid, 880, 1380, '配音 · 朋友', { genKind: 'audio', prompt: '', speed: 1 })
  n.c1 = await addGen(cid, 1300, 740, '成片 · 对齐 + SRT 字幕烧录（已合成）', {
    genKind: 'compose', prompt: '',
    transition: 'fade', transitionDuration: 0.6,
    align: true, subtitle: 'asset', subtitleAssetId: srtId, burnSubtitles: true, fit: 'crop', fps: 30,
    bgmAssetId: assets.bgm.id, bgmVolume: 0.3, bgmFade: true,
  })
  await link(cid, n.ent1, n.img1, 'reference')
  await link(cid, n.ent2, n.img1, 'reference')
  await link(cid, n.a1, n.img2, 'reference')
  await link(cid, n.ent1, n.img3, 'reference')
  await link(cid, n.img1, n.v1, 'first_frame')
  await link(cid, n.img2, n.v1, 'last_frame')
  await link(cid, n.img3, n.v2, 'first_frame')
  await link(cid, n.t1, n.au1, 'prompt')
  await link(cid, n.t2, n.au2, 'prompt')
  await link(cid, n.v1, n.c1, 'video')
  await link(cid, n.v2, n.c1, 'video')
  await link(cid, n.au1, n.c1, 'audio')
  await link(cid, n.au2, n.c1, 'audio')
  await setSeq(n.img1, 1)
  await setSeq(n.img2, 2)
  await setSeq(n.img3, 3)
  await setSeq(n.v1, 4)
  await setSeq(n.v2, 5)
  await setSeq(n.c1, 6)
  const gShots = await group(cid, '画面', 'blue', [n.img1, n.img2, n.img3, n.v1, n.v2])
  const gVoices = await group(cid, '配音', 'green', [n.au1, n.au2])
  const gSource = await group(cid, '素材（实拍照片 / 定妆实体 / 镜头 / 字幕）', 'gray', [n.ent1, n.ent2, n.a1, n.t1, n.t2, n.srt, n.sh1, n.sh2])
  await group(cid, '第一幕（嵌套父组）', 'amber', undefined, [gShots, gVoices, gSource])
  await group(cid, '成片', 'red', [n.c1])
  await snapshot(cid, '教学快照 · 初始版')
  await setViewport(cid, 0.55)
  return {
    layers: [[{ node: n.c1, pin: pinOf([{ videoNode: n.v1, audioNode: n.au1, clip: shotA, voice: vo1, line: line1 }, { videoNode: n.v2, audioNode: n.au2, clip: shotB, voice: vo2, line: line2 }]) }]],
  }
}

// ---------- 素材准备（一次铺好，九张画布共用） ----------

const PHOTO_KEYS = ['cafe', 'counter', 'dusk', 'night', 'camera', 'cup', 'woman', 'man', 'youth', 'dessert', 'notes', 'friends'] as const

/** 实拍照片 + 真实音乐 + 与底图同尺寸的涂抹蒙版；返回九张画布共用的素材索引 */
async function prepareAssets(pid: number): Promise<Assets> {
  log('取实拍照片（Pexels / Unsplash，命中缓存不重下）…')
  const photos = {} as Assets['photos']
  for (const key of PHOTO_KEYS) {
    photos[key] = await photoAsset(pid, key, key)
  }
  const first = (Object.values(photos) as MediaRef[])[0]!
  log(`  照片就绪 ${PHOTO_KEYS.length} 张：咖啡馆 #${first.id} 等（宽高与时长为实测值）`)

  // 蒙版没有实拍来源：它是用户在蒙版编辑器里涂抹出来的区域，脚本按底图尺寸造一张同规格的二值图，
  // 尺寸对齐才不会让局部重绘的输出规格跟着蒙版漂移
  const cafe = photos.cafe
  const mask = makeMaskPng(cafe.width ?? 1024, cafe.height ?? 768)
  const maskImg = await uploadMedia(pid, '涂抹蒙版-与咖啡馆底图同尺寸.png', mask, 'image/png', 'mask')
  log(`  蒙版就绪 #${maskImg}（${cafe.width}x${cafe.height}，跟随底图）`)

  log('取真实背景音乐（Mixkit 免版税）…')
  const bgm = await musicAsset(pid, 'warm', '轻快')
  const bgmAlt = await musicAsset(pid, 'calm', '舒缓')
  const bgmComic = await musicAsset(pid, 'comic', '诙谐')
  log(`  音乐就绪：#${bgm.id}（${bgm.durationSec?.toFixed(1) ?? '?'}s）、#${bgmAlt.id}（${bgmAlt.durationSec?.toFixed(1) ?? '?'}s）、#${bgmComic.id}（${bgmComic.durationSec?.toFixed(1) ?? '?'}s）`)
  return { projectId: pid, photos, maskImg, bgm, bgmAlt, bgmComic }
}

/** 定妆照挂接：角色与场景实体都挂实拍照片（并集挂接，重跑幂等） */
async function attachEntityPhotos(assets: Assets, entities: Entities): Promise<void> {
  log('挂实体定妆照（实拍照片，已入库资产直接挂接）…')
  const refs: Array<[number, MediaRef[]]> = [
    [entities.xiaoyang, [assets.photos.woman, assets.photos.cafe]],
    [entities.cafeScene, [assets.photos.cafe, assets.photos.counter]],
    [entities.ale, [assets.photos.man, assets.photos.dusk]],
    [entities.duskStreet, [assets.photos.dusk, assets.photos.night]],
    [entities.xiaoyu, [assets.photos.youth, assets.photos.night]],
  ]
  for (const [entityId, list] of refs) {
    await attachEntityRefs(entityId, list)
  }
}

// ---------- 主流程 ----------

type Builder = { name: string; build: (cid: number) => Promise<CanvasPlan>; needAssets: boolean }

async function main(): Promise<void> {
  // 服务可达性检查（给友好报错）
  try {
    await api('GET', '/projects?status=active')
  } catch (err) {
    console.error(`无法连接服务 ${API}，请先启动 server（pnpm dev:server）。原因：${(err as Error).message}`)
    process.exit(1)
  }

  log(`服务地址：${API}`)
  const pid = await ensureProject()
  // 项目简介说明画布数量与素材的真实程度（幂等：每次写同值）
  await api('PATCH', `/projects/${pid}`, {
    brief: '内置 9 个画布示例（含短剧实战、三级与季级四级合成链），覆盖节点类型 / 端口连线 / 编辑 / 多级合成 / 锁版 / 分组嵌套 / 快照。' +
      '素材是真实下载的实拍照片、实拍短片与音乐、本机合成的中文配音、按时序排好的字幕；合成链已锁版并跑出真成片，打开即可播放。' +
      '付费节点（图片 / 视频 / 配音 / LLM）已铺好连线，按需要自己点运行。',
  })

  log('准备实体（角色 / 场景）…')
  const entities: Entities = {
    xiaoyang: await ensureEntity(pid, 'character', '小杨', {
      summary: '24 岁女生，咖啡与摄影爱好者，本学习实例的固定主角',
      appearance: '齐肩黑短发，圆框眼镜，米色针织衫，笑容温暖',
    }),
    cafeScene: await ensureEntity(pid, 'scene', '清晨咖啡馆', {
      summary: '木质暖色调小咖啡馆，落地窗，门口挂风铃',
      appearance: '暖色木质装修，窗边高脚凳，晨光斜射，浅米色墙面',
    }),
    ale: await ensureEntity(pid, 'character', '阿乐', {
      summary: '小杨的常客朋友，率直热心，短剧第1集的对话搭子',
      appearance: '寸头短发，浅灰卫衣，笑起来露虎牙',
    }),
    duskStreet: await ensureEntity(pid, 'scene', '黄昏街道', {
      summary: '咖啡馆门外的街道，傍晚暖橙天色，街灯初亮',
      appearance: '暮色街道，暖橙天空，玻璃橱窗反光，氛围安静',
    }),
    xiaoyu: await ensureEntity(pid, 'character', '小宇', {
      summary: '第1季新角色：想为妈妈亲手做生日蛋糕的年轻人，拜小杨为师',
      appearance: '清瘦少年，深蓝连帽衫，背着旧画板，眼神倔强又温柔',
    }),
  }

  const assets = await prepareAssets(pid)
  await attachEntityPhotos(assets, entities)

  const builders: Builder[] = [
    { name: '01 · 入门：文本 → 图片生成', build: (cid) => buildCanvas1(cid), needAssets: false },
    { name: '02 · 参考图：多参考 / 局部重绘 / 扩图', build: (cid) => buildCanvas2(cid, assets), needAssets: true },
    { name: '03 · 视频：首尾帧与运镜', build: (cid) => buildCanvas3(cid, assets, entities), needAssets: true },
    { name: '04 · 配音 + 合成：成片流水线', build: (cid) => buildCanvas4(cid, assets), needAssets: true },
    { name: '05 · LLM 文本处理链', build: (cid) => buildCanvas5(cid), needAssets: false },
    { name: '06 · 综合实战：嵌套分组与全要素', build: (cid) => buildCanvas6(cid, assets, entities), needAssets: true },
    { name: '07 · 短剧实战：《元气小杨的一天》第1集', build: (cid) => buildCanvas7(cid, assets, entities), needAssets: true },
    { name: '08 · 短剧实战·全集：4 场次 → 2 幕 → 三级合成', build: (cid) => buildCanvas8(cid, assets, entities), needAssets: true },
    { name: '09 · 季级实战：2 集 → 10 场次 → 四级合成', build: (cid) => buildCanvas9(cid, assets, entities), needAssets: true },
  ]

  // ACS_SEED_ONLY=08,09 只重铺名字以这些前缀开头的画布，其余保持盘上现状（调试局部改动时不必重跑全链）
  const onlyNames = (process.env.ACS_SEED_ONLY ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '')

  const rows: Array<{ name: string; id: number; outcome?: LayerOutcome; audit?: CanvasAudit; expectedComposed: number; skipped: boolean }> = []
  const defects: string[] = []

  for (const b of builders) {
    if (onlyNames.length > 0 && !onlyNames.some((p) => b.name.startsWith(p))) {
      log(`- 按 ACS_SEED_ONLY 过滤，未重铺「${b.name}」（盘上仍是上一次的内容）`)
      continue
    }
    const { id, needFill } = await ensureCanvas(pid, b.name)
    if (!needFill) {
      log(`= 画布 #${id}「${b.name}」已存在且非空，跳过（要重铺请加 ACS_SEED_REBUILD=1）`)
      rows.push({ name: b.name, id, expectedComposed: 0, skipped: true })
      continue
    }
    const plan = await b.build(id)
    const doc = await api('GET', `/canvases/${id}`)
    log(`✓ 画布 #${id}「${b.name}」：${doc.nodes.length} 节点 / ${doc.edges.length} 连线 / ${doc.groups.length} 分组`)

    // 逐层合成：只有 compose 节点会被执行（本机 ffmpeg，零外部计费），付费节点一律留给用户点运行
    const expectedComposed = plan.layers.reduce((s, l) => s + l.length, 0)
    const outcome = expectedComposed > 0 ? await runComposeLayers(id, plan.layers) : undefined
    if (outcome) {
      log(`  合成：${outcome.succeeded}/${expectedComposed} 个节点出片${outcome.failed.length ? `，${outcome.failed.length} 个未出片` : ''}`)
      for (const f of outcome.failed) defects.push(`画布 #${id}「${b.name}」合成节点 #${f.nodeId} ${f.status}：${f.error ?? '无错误信息'}`)
    }
    const audit = await auditCanvas(id, plan.blocked ?? [])
    if (audit.specErrors.length > 0) {
      for (const e of audit.specErrors) defects.push(`画布 #${id}「${b.name}」节点 #${e.id} spec 非法：${e.error}`)
    }
    if (audit.unexpected.length > 0) {
      for (const u of audit.unexpected) defects.push(`画布 #${id}「${b.name}」节点 #${u.id}「${u.title}」意外未就绪：${u.problems.join('；')}`)
    }
    if (outcome && audit.composed < expectedComposed) {
      defects.push(`画布 #${id}「${b.name}」已出片合成节点 ${audit.composed} 个，少于预期 ${expectedComposed} 个`)
    }
    log(`  验收：节点 ${audit.nodes} / 连线 ${audit.edges} / 分组 ${audit.groups} / 已出片 ${audit.composed} / 刻意留白 ${audit.expected.length} / 意外未就绪 ${audit.unexpected.length} / 坏 spec ${audit.specErrors.length}`)
    rows.push({ name: b.name, id, outcome, audit, expectedComposed, skipped: false })
  }

  log('')
  log(`完成！项目「${PROJECT_NAME}」(#${pid}) 下共 ${rows.length} 个画布：`)
  for (const r of rows) {
    const composed = r.audit?.composed ?? 0
    log(`  ${r.name}  →  出片 ${composed}${r.skipped ? '（已存在，跳过）' : ''}  ${BASE}/projects/${pid}/library?view=canvas&canvas=${r.id}`)
  }

  if (defects.length > 0) {
    console.error(`\n[seed] 验收未过，${defects.length} 项缺陷：`)
    for (const d of defects) console.error(`  ✗ ${d}`)
    process.exit(1)
  }
  const totalComposed = rows.reduce((s, r) => s + (r.audit?.composed ?? 0), 0)
  log(`验收通过：坏 spec 0 / 意外未就绪 0 / 真实成片 ${totalComposed} 段（合成走本机 ffmpeg，外部计费 0 次）`)
}

main().catch((err) => {
  console.error(`[seed] 失败：${(err as Error).message}`)
  process.exit(1)
})
