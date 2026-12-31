/**
 * 示例项目灌数脚本（手动执行，写入本机真实库与真实工作区）：
 *   cd apps/server && npx tsx scripts/seed-demo-project.ts
 *
 * 素材源：即梦公开案例《轮到屠夫害怕了》（北方农村杀年猪题材，1920x1080 / 30fps / 297.9s）。
 * 媒资全部由本机 ffmpeg 从该片切出，放在 .superpowers/tmp-audit/demo-media/ 下：
 *   frames/01..30.jpg 逐镜首帧，clips/s01..s10.mp4 头十镜切条，audio/l*.mp3 台词原声，
 *   final/ep01-final.mp4 拼接后的整集成片，refs/*.jpg 角色·场景·道具裁图。
 *   3D 模型取 Khronos glTF-Sample-Models 的 CC0 资源（即梦侧没有可下载的 3D 资产）。
 * 台词是从每镜烧录字幕条上读出来的原文，未改写。
 *
 * 写面选择：能走产品入口的一律走入口（进程内 app.request 打真实路由，或直接调 storage 服务函数）；
 * 只有产品没有入口的既有事实——run 与步骤的执行历史、生成任务、资产归属列、集级最新 run——才直接写库。
 * 写完统一回戳时间：分镜文本必须早于成片，否则镜头工作台会按「分镜比成片新」判成待重合成。
 *
 * 落库前用产品自己的校验器过一遍分镜 / 台词 / 字幕 / 剪辑工程 / 3D 舞台文档，
 * 任一不合契约就中止——灌进去的数据必须能被界面正常读写，不是只让行插进去。
 *
 * 重复保护：同名项目已存在即中止，不覆盖也不追加。
 */
import fs from 'node:fs'
import path from 'node:path'
import { eq } from 'drizzle-orm'

const REPO = path.resolve(import.meta.dirname, '..', '..', '..')
const MEDIA = path.join(REPO, '.superpowers/tmp-audit/demo-media')
const GLB_DIR = path.join(REPO, '.superpowers/tmp-audit/glb')

const PROJECT_NAME = '示例片·轮到屠夫害怕了'
const SERIES_NAME = '杀年猪（示例剧集）'
const FPS = 30
const WIDTH = 1920
const HEIGHT = 1080
/** 资产与步骤时间戳起点（往回两小时，让这条 run 看起来是先前跑完的） */
const BASE = Date.now() - 2 * 3600_000
const RUN_STARTED = BASE - 60_000
/** 风格锚定：拼进每镜 image_prompt 尾段，与真实画面口径一致 */
const STYLE = '国产短片质感，北方农村腊月，低照度自然光，冷青色调加油灯橘黄，胶片颗粒，16:9 画幅'

interface Shot {
  /** 镜头号（同时是分镜 shotId 与资产 params.shotId） */
  id: string
  ep: number
  /** 烧录字幕原文，空串 = 该镜无台词 */
  sub: string
  /** 画面事实（逐帧核对过） */
  visual: string
  /** 运动描述（图生视频提示词） */
  motion: string
  cast: string[]
  loc: string
  act: string
  /** 仅头十镜切过条：真实帧数 */
  frames?: number
}

const SHOTS: Shot[] = [
  { id: 's01', ep: 1, sub: '大爷我噶了几十年猪', visual: '屠夫背身持刀立在栅栏前，左前景一口大铁锅冒白汽，栅栏内一头黑猪', motion: '镜头缓推，屠夫挥刀比划，锅中白汽上涌', cast: ['屠夫', '黑猪'], loc: '猪圈', act: '屠夫自陈杀猪资历，口气笃定', frames: 172 },
  { id: 's02', ep: 1, sub: '装啥邪门', visual: '棚下屠夫正面瞪向右侧抬头的黑猪', motion: '屠夫转身瞪猪，黑猪缓缓抬头对视', cast: ['屠夫', '黑猪'], loc: '猪圈', act: '屠夫骂猪装神弄鬼', frames: 730 },
  { id: 's03', ep: 1, sub: '胡老哥猪还没杀你跑啥', visual: '院门口屠夫一把拽住端木盆要走的胡老哥', motion: '胡老哥侧身要走，屠夫伸手拽住其胳膊', cast: ['屠夫', '胡老哥'], loc: '院门雪道', act: '屠夫拦住欲走的帮工', frames: 114 },
  { id: 's04', ep: 1, sub: '这猪到底养多久了', visual: '越肩镜头，屠夫揪住胡老哥衣领质问', motion: '屠夫上前揪领，两人距离压近', cast: ['屠夫', '胡老哥'], loc: '院中', act: '屠夫追问猪龄', frames: 266 },
  { id: 's05', ep: 1, sub: '养足十年的猪', visual: '反打，胡老哥侧脸回答', motion: '胡老哥偏头答话，眼神躲闪', cast: ['胡老哥'], loc: '院中', act: '胡老哥答养了十年', frames: 193 },
  { id: 's06', ep: 1, sub: '可它硬抬头盯人', visual: '院中两人对峙，胡老哥抬手指向猪圈方向', motion: '胡老哥抬手指出，屠夫顺手指方向回头', cast: ['屠夫', '胡老哥'], loc: '院中', act: '胡老哥说猪会抬头盯人', frames: 209 },
  { id: 's07', ep: 1, sub: '', visual: '黑猪低头拱木食槽，栅栏上系着褪色红布', motion: '黑猪拱槽进食后抬头，朝向镜头', cast: ['黑猪'], loc: '猪圈', act: '黑猪在栏内拱食', frames: 120 },
  { id: 's08', ep: 1, sub: '', visual: '土墙前胡老哥笑着与屠夫低语', motion: '胡老哥凑近耳语，两人相视而笑', cast: ['屠夫', '胡老哥'], loc: '院墙', act: '胡老哥咬耳朵', frames: 332 },
  { id: 's09', ep: 1, sub: '明我叫人捆了放血', visual: '屠夫摊开双手交代安排', motion: '屠夫摊手说明，手掌下压定调', cast: ['屠夫'], loc: '院中', act: '屠夫定下捆猪放血', frames: 132 },
  { id: 's10', ep: 1, sub: '行今晚闹起来', visual: '屠夫举起食指指点', motion: '屠夫竖起食指上下点，镜头微微前压', cast: ['屠夫'], loc: '院中', act: '屠夫敲定今晚动手', frames: 184 },
  { id: 's11', ep: 2, sub: '呸我就说那老东西眼花瞎白话嘛', visual: '屠夫扶着栅栏看卧在稻草上的黑猪', motion: '屠夫呸了一声，俯身贴近栅栏', cast: ['屠夫', '黑猪'], loc: '猪圈', act: '屠夫斥胡老哥眼花白话' },
  { id: 's12', ep: 2, sub: '', visual: '黑猪头部大特写，黄眼正对镜头', motion: '黑猪眨眼，头部极缓推近', cast: ['黑猪'], loc: '猪圈', act: '黑猪直视镜头' },
  { id: 's13', ep: 2, sub: '', visual: '少女侧躺炕上，黑猪把头拱到她脸旁，窗格透进冷蓝光', motion: '猪鼻轻触少女面颊，少女呼吸起伏', cast: ['屠夫家女儿', '黑猪'], loc: '土屋炕房', act: '黑猪拱到少女脸旁' },
  { id: 's14', ep: 2, sub: '哪家耗子一口啃断这么粗的辫子', visual: '油灯下少女高举一束断辫哭喊，妇人扶住她肩', motion: '少女举辫晃动，妇人按住其肩', cast: ['屠夫家女儿', '屠夫家婆娘'], loc: '土屋炕房', act: '少女哭诉辫子被咬断' },
  { id: 's15', ep: 2, sub: '啊', visual: '屠夫手提点亮的油灯推门进屋', motion: '门被推开，灯光随步伐晃动扫过墙面', cast: ['屠夫'], loc: '土屋炕房', act: '屠夫提灯进门' },
  { id: 's16', ep: 2, sub: '谁敢背着我请崔小苟', visual: '妇人搂住哭泣的少女', motion: '妇人收紧手臂拍背安抚', cast: ['屠夫家婆娘', '屠夫家女儿'], loc: '土屋炕房', act: '妇人搂住女儿' },
  { id: 's17', ep: 2, sub: '怕是叫那黑猪勾了魂', visual: '屠夫提灯拽住少女胳膊往门外拉', motion: '屠夫发力拽胳膊，少女身体后坠', cast: ['屠夫', '屠夫家女儿'], loc: '土屋炕房', act: '屠夫要把少女拉出门' },
  { id: 's18', ep: 2, sub: '', visual: '木门横插的粗门闩特写', motion: '门闩被手按住，门板轻微震动', cast: [], loc: '院门', act: '门闩被插上' },
  { id: 's19', ep: 2, sub: '别往嘴里塞头发', visual: '妇人护住女儿，屠夫提灯伸手指向她们', motion: '屠夫手指前伸，妇人张臂挡在女儿身前', cast: ['屠夫', '屠夫家婆娘', '屠夫家女儿'], loc: '土屋炕房', act: '屠夫质问，妇人护女' },
  { id: 's20', ep: 2, sub: '这猪大白天咋这么仰脖子盯人呢', visual: '妇人俯身给炕上的少女敷额', motion: '妇人把布巾按上额头，少女闭眼', cast: ['屠夫家婆娘', '屠夫家女儿'], loc: '土屋炕房', act: '妇人照料炕上的女儿' },
  { id: 's21', ep: 3, sub: '哥俩今帮我摁住这老猪', visual: '妇人双手掰开少女嘴查看，唇边一缕断发', motion: '妇人掰开嘴检查，少女摇头躲避', cast: ['屠夫家婆娘', '屠夫家女儿'], loc: '土屋炕房', act: '妇人查看少女口中异物' },
  { id: 's22', ep: 3, sub: '二哥这猪成精了', visual: '屠夫面对两名帮工说话，脚边盘着一卷麻绳', motion: '屠夫边说边比划，帮工点头', cast: ['屠夫', '胡老哥', '二哥'], loc: '院中', act: '屠夫安排帮工摁猪' },
  { id: 's23', ep: 3, sub: '我自己杀', visual: '三名男子并排扶栏，圈里黑猪仰脖朝人', motion: '三人同时俯身扶栏，黑猪仰脖盯人', cast: ['屠夫', '胡老哥', '二哥', '黑猪'], loc: '猪圈', act: '三人看猪，猪仰脖对峙' },
  { id: 's24', ep: 3, sub: '', visual: '屠夫弯腰贴近栅栏，与抬头的黑猪鼻尖相对', motion: '屠夫缓缓弯腰，猪头不动，鼻尖距离收紧', cast: ['屠夫', '黑猪'], loc: '猪圈', act: '屠夫与猪鼻尖相对' },
  { id: 's25', ep: 3, sub: '瞧见没拴得好好的', visual: '穿浅灰袄的二哥弯腰后退', motion: '二哥连退两步，重心后倾', cast: ['二哥'], loc: '猪圈', act: '二哥害怕后退' },
  { id: 's26', ep: 3, sub: '', visual: '一人跑远，屠夫独自站在前景，脚边盘着麻绳', motion: '背景人影跑出画面，屠夫原地不动', cast: ['屠夫', '二哥'], loc: '院中', act: '帮工跑掉，屠夫留下' },
  { id: 's27', ep: 3, sub: '', visual: '夜里炕房两人俯身照看躺着的人，炕头油灯橘黄', motion: '灯焰轻晃，两人俯身动作幅度很小', cast: ['屠夫家婆娘', '屠夫家女儿'], loc: '土屋炕房', act: '夜里照看躺着的人' },
  { id: 's28', ep: 3, sub: '', visual: '夜色木门框内，屠夫提灯立在门槛朝外看', motion: '屠夫提灯跨步停在门槛，灯前后摆', cast: ['屠夫'], loc: '院门', act: '屠夫夜里立门槛外望' },
  { id: 's29', ep: 3, sub: '', visual: '木墩上平放宽刃杀猪刀，刀身带水渍与暗色血痕', motion: '镜头缓移过刀身，反光滑动', cast: [], loc: '院中', act: '杀猪刀搁在木墩上' },
  { id: 's30', ep: 3, sub: '', visual: '雪院中妇人立在左侧，屠夫提灯从右侧走近', motion: '屠夫提灯走近，妇人原地转身迎向灯光', cast: ['屠夫', '屠夫家婆娘'], loc: '院门雪道', act: '两人在雪院碰面' },
]

/** 秒 → `MM:SS` 标签，四舍五入到秒 */
function clockLabel(sec: number): string {
  const total = Math.round(sec)
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

/**
 * 集状态用词与服务端一致：`locked` 是建剧时给新集的初始态，界面渲染成「未起作」，不是「已锁稿」；
 * 界面只给 planning/done 专门词，所以写完正文、尚未开拍的集用 planning。
 */
const EPISODE_STATUS_LABEL: Record<string, string> = { locked: '未起作', planning: '规划中', done: '已完成' }

/**
 * 分集骨架。区间不手写：每集起止按本集镜头时长累加得出，与分镜 JSON 的 duration、时间轴的 clip 边界同一条口径，
 * 改任何一处时长估算，剧本页的「覆盖 …」跟着变，不会出现标注和分镜对不上。
 */
export const EPISODES = (() => {
  const seeds = [
    { number: 1, title: '黑猪盯人', status: 'done', shots: SHOTS.slice(0, 10), note: '杀年猪前夜，屠夫与帮工争执猪龄，黑猪连续抬头盯人。' },
    { number: 2, title: '断辫', status: 'planning', shots: SHOTS.slice(10, 20), note: '少女辫子被啃断、往嘴里塞头发，屠夫怀疑黑猪勾魂。' },
    { number: 3, title: '成精', status: 'planning', shots: SHOTS.slice(20, 30), note: '帮工退缩，屠夫独自与猪对峙，刀已上墩。' },
  ]
  let cursor = 0
  return seeds.map((ep) => {
    const start = cursor
    cursor += ep.shots.reduce((n, s) => n + shotDurationSec(s), 0)
    return { ...ep, range: `${clockLabel(start)}–${clockLabel(cursor)}` }
  })
})()

/** 头十镜里真正带台词的镜号（其余两镜无字幕，也没切台词原声条） */
const VOICE_SHOTS = ['s01', 's02', 's03', 's04', 's05', 's06', 's09', 's10']
/** 切条实测时长（秒），用于台词 est_ms 与音轨裁剪上界 */
const VOICE_SECONDS: Record<string, number> = { s01: 5.773, s02: 24.372, s03: 3.84, s04: 8.908, s05: 6.478, s06: 7.001, s09: 4.441, s10: 6.165 }
/** 说话人判定：屠夫质问/安排为主线，胡老哥只在前段答话 */
const SPEAKERS: Record<string, string> = { s01: '屠夫', s02: '屠夫', s03: '屠夫', s04: '屠夫', s05: '胡老哥', s06: '胡老哥', s09: '屠夫', s10: '胡老哥', s11: '胡老哥', s14: '屠夫家女儿', s15: '屠夫家女儿', s16: '屠夫', s17: '屠夫', s19: '屠夫', s20: '胡老哥', s21: '屠夫', s22: '屠夫', s23: '屠夫', s25: '二哥' }
/**
 * 剪辑工程的文字轨文案：逐镜叙事要点，不复用 `sub`。
 * 原片字幕是烧进画面像素里的，文字轨若再用同一句台词并落在同一位置，预览与渲染就会出现两行一样的字幕叠在一起；
 * 所以这条轨按「顶部看点花字」承载（align: top），台词文本交给音频轨与剧本页。
 */
export const CAPTIONS: Record<string, string> = {
  s01: '杀了几十年猪，头回遇上',
  s02: '猪抬头，人不敢动',
  s03: '帮工要走，被一把拽住',
  s04: '追问：这猪养了几年',
  s05: '答：整十年',
  s06: '怪处：白天眼神不对',
  s09: '定下：捆猪放血',
  s10: '敲定：今晚动手',
}
export const TEXT_TRACK_NAME = '顶部花字'

/**
 * 灯杆模型定标：Khronos CC0 的 Lantern.glb（Unity 导出，非米制）实测 POSITION 包围盒
 * min=[-7.74, -12.83, -2.32] / max=[7.74, 12.83, 2.32]，高 25.66 单位，且竖向以原点居中——底面在局部 y=-12.83，不贴着原点。
 * 导演台按米制摆景（内置人台高 1.7m），1:1 放入就是一根 25m 的巨杆横在机位前把演员全部挡住；缩到 0.074 后灯杆高约 1.9m。
 * 贴地要把底面抬回地面：0.074 × 12.83 ≈ 0.95，所以位置 y 取 LANTERN_FIT_LIFT；取 0 会让半根杆子沉进地面。
 */
export const LANTERN_FIT_SCALE = 0.074
export const LANTERN_FIT_LIFT = 0.95

interface EntitySeed {
  kind: 'character' | 'scene' | 'prop'
  name: string
  aliases: string[]
  summary: string
  appearance: string
  gender?: 'female' | 'male' | null
  states: string[]
  voiceDesc?: string
  refs: Array<{ role: 'base' | 'state' | 'view'; key?: string; src: string }>
}

const ENTITIES: EntitySeed[] = [
  {
    kind: 'character',
    name: '屠夫',
    aliases: ['大爷', '杀猪匠'],
    gender: 'male',
    states: ['提灯', '握刀'],
    summary: '北方农村杀猪匠，养足十年的黑猪反常盯人，他执意今夜动手。',
    appearance: '年长男性，花白胡茬，深色对襟棉袄，腰系麻绳，手里不离杀猪刀或油灯。',
    voiceDesc: '中年男性，沙哑低沉，北方口音，语速偏慢',
    refs: [
      { role: 'base', src: 'refs/char-butcher.jpg' },
      { role: 'state', key: '提灯', src: 'refs/char-butcher-lamp.jpg' },
    ],
  },
  {
    kind: 'character',
    name: '胡老哥',
    aliases: ['老胡'],
    gender: 'male',
    states: ['端木盆'],
    summary: '屠夫的邻居兼帮工，主张猪成精不敢下手，多次想走。',
    appearance: '中年男性，深蓝灰棉袄，戴旧毡帽，常端一只木盆。',
    voiceDesc: '中年男性，带哭腔与颤音',
    refs: [{ role: 'base', src: 'refs/char-hu.jpg' }],
  },
  {
    kind: 'character',
    name: '二哥',
    aliases: [],
    gender: 'male',
    states: [],
    summary: '被拉来摁猪的帮工，看见猪仰脖盯人后退缩跑开。',
    appearance: '壮年男性，浅灰布袄，黑色棉裤。',
    refs: [],
  },
  {
    kind: 'character',
    name: '屠夫家女儿',
    aliases: ['闺女', '妹儿'],
    gender: 'female',
    states: ['炕上', '哭诉'],
    summary: '辫子被啃断、神志不清的少女，被父亲疑为勾魂。',
    appearance: '少女，花布棉袄，辫子齐根断掉，脸色发青。',
    voiceDesc: '少女音，尖亮带哭腔',
    refs: [
      { role: 'base', src: 'refs/char-girl.jpg' },
      { role: 'state', key: '炕上', src: 'refs/char-girl-kang.jpg' },
    ],
  },
  {
    kind: 'character',
    name: '屠夫家婆娘',
    aliases: ['婆娘'],
    gender: 'female',
    states: ['护女'],
    summary: '护住女儿与屠夫对峙的中年妇人。',
    appearance: '中年妇人，靛蓝棉袄盘头巾，手上常搭一块湿布巾。',
    voiceDesc: '中年妇人，急促压低嗓',
    refs: [{ role: 'base', src: 'refs/char-mother.jpg' }],
  },
  {
    kind: 'character',
    name: '黑猪',
    aliases: ['老猪'],
    gender: null,
    states: ['盯人', '被捆'],
    summary: '养足十年的种猪，白天也仰脖直视人，被视为成精。',
    appearance: '体型巨大的黑猪，毛色油亮，黄眼，耳朵有裂口，颈上系褪色红布。',
    refs: [
      { role: 'base', src: 'refs/char-blackpig.jpg' },
      { role: 'view', key: '棚下', src: 'frames/07.jpg' },
    ],
  },
  {
    kind: 'scene',
    name: '猪圈',
    aliases: [],
    states: [],
    summary: '院东木栅猪圈，栏内稻草与木食槽，栅栏系褪色红布。',
    appearance: '粗木栅栏、冻泥地、稻草堆、旧木食槽，棚顶漏光。',
    refs: [{ role: 'base', src: 'refs/scene-pen.jpg' }],
  },
  {
    kind: 'scene',
    name: '土屋炕房',
    aliases: ['炕房'],
    states: [],
    summary: '土坯房内一铺南炕，炕头放油灯，窗格透冷蓝光。',
    appearance: '黄泥墙、花格窗、土炕、炕席与旧棉被、墙上挂农具。',
    refs: [{ role: 'base', src: 'refs/scene-kang.jpg' }],
  },
  {
    kind: 'scene',
    name: '院门雪道',
    aliases: [],
    states: [],
    summary: '临街木栅门与扫出一半的雪地通道，通向外院。',
    appearance: '积雪、木门槛、粗门闩、墙根堆柴，夜色里只有一盏灯。',
    refs: [{ role: 'base', src: 'refs/scene-yard.jpg' }],
  },
  {
    kind: 'prop',
    name: '杀猪刀',
    aliases: ['宽刃刀'],
    states: [],
    summary: '屠夫用了几十年的宽刃杀猪刀，片尾架上木墩。',
    appearance: '宽刃厚背长刀，刀身带水渍与暗色血痕，木柄。',
    refs: [{ role: 'base', src: 'refs/prop-knife.jpg' }],
  },
  {
    kind: 'prop',
    name: '洋油灯',
    aliases: ['马灯'],
    states: [],
    summary: '夜里唯一的移动光源，屠夫提它进出炕房。',
    appearance: '锡壶身玻璃罩洋油灯，灯芯偏黄，熏黑顶部。',
    refs: [{ role: 'base', src: 'refs/prop-lamp.jpg' }],
  },
  {
    kind: 'prop',
    name: '麻绳',
    aliases: [],
    states: [],
    summary: '捆猪用的粗麻绳，平时盘在屠夫脚边。',
    appearance: '拇指粗的黄麻绳，盘成圆卷，末端散丝。',
    refs: [{ role: 'base', src: 'refs/prop-rope.jpg' }],
  },
  {
    kind: 'prop',
    name: '门闩',
    aliases: [],
    states: [],
    summary: '横插的粗木门闩，入夜后把院子封死。',
    appearance: '整根去皮松木横闩，铁环固定，端面磨亮。',
    refs: [{ role: 'base', src: 'refs/prop-bolt.jpg' }],
  },
]

function shotById(id: string): Shot {
  const found = SHOTS.find((s) => s.id === id)
  if (!found) throw new Error(`未知镜头 ${id}`)
  return found
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000
}

/** 分镜时长：切过条的镜按真实帧数换算，其余按字幕字数估（界面上可改） */
function shotDurationSec(s: Shot): number {
  if (s.frames !== undefined) return round3(s.frames / FPS)
  return Math.max(3, round3(s.sub.length * 0.42))
}

function imagePrompt(s: Shot): string {
  return `${s.visual}；场景「${s.loc}」；人物：${s.cast.length > 0 ? s.cast.join('、') : '无人物出镜'}。${STYLE}`
}

function motionPrompt(s: Shot): string {
  return `${s.motion}；保持画幅与光源方向不变`
}

function speakerOf(s: Shot): string {
  return SPEAKERS[s.id] ?? s.cast[0] ?? '屠夫'
}

/** ---- 内容产物（六页共用的同一份真数据） ---- */

/** 剧级总览：剧本页没选集时读的正文就是这一份，建剧时绑定（建完没有改绑入口） */
export function seriesOverviewMarkdown(): string {
  const durOf = (shots: Shot[]): number => shots.reduce((n, s) => n + shotDurationSec(s), 0)
  const total = EPISODES.reduce((n, ep) => n + durOf(ep.shots), 0)
  const voiced = SHOTS.filter((s) => s.sub)
  return [`# ${SERIES_NAME}`, '', `> ${EPISODES.length} 集 / ${SHOTS.length} 镜 / 预计 ${clockLabel(total)} · 素材取自即梦公开案例《轮到屠夫害怕了》，台词为原片烧录字幕原文。`, '', '## 分集', '', ...EPISODES.map((ep) => `- 第 ${ep.number} 集「${ep.title}」｜${ep.range}｜${ep.shots.length} 镜约 ${durOf(ep.shots).toFixed(1)}s｜${EPISODE_STATUS_LABEL[ep.status] ?? ep.status}｜${ep.note}`), '', '## 人物', '', ...ENTITIES.filter((x) => x.kind === 'character').map((x) => `- ${x.name}：${x.summary}`), '', '## 场景与道具', '', ...ENTITIES.filter((x) => x.kind !== 'character').map((x) => `- ${x.kind === 'scene' ? '场景' : '道具'} ${x.name}：${x.summary}`), '', '## 示例数据边界', '', '- 第 1 集是做实的一集：逐镜首帧、镜头切条、台词原声、成片、分镜 / 台词 / 字幕 / 剪辑工程 / 3D 场景都有真实文件，可直接改可再渲染。', `- 第 2、3 集只有分镜文本与按字幕字数估的时长（每字 0.42s，下限 3s），没有生成画面，分镜页切到这两集会看到「无镜头」。`, `- 全片 ${voiced.length} 镜带台词，其余为无对白空镜。`].join(
    '\n',
  )
}

export function scriptMarkdown(ep: (typeof EPISODES)[number]): string {
  const out = [`# ${String(ep.number).padStart(3, '0')} ${ep.title}`, '', `> 示例片《轮到屠夫害怕了》第 ${ep.number} 集 · 素材取自即梦公开案例 · 覆盖 ${ep.range} · ${ep.shots[0]!.id}–${ep.shots.at(-1)!.id} 共 ${ep.shots.length} 镜`, '', '## 剧情梗概', '', ep.note, '', '## 分场', '']
  for (const s of ep.shots) {
    out.push(`### ${s.id} ${s.loc}`, '')
    if (s.cast.length > 0) out.push(`出场：${s.cast.join('、')}`, '')
    out.push(`△ ${s.visual}`, `△ ${s.act}`)
    if (s.sub) out.push('', `${speakerOf(s)}：${s.sub}`)
    out.push('')
  }
  return out.join('\n')
}

export function storyboardJson(ep: (typeof EPISODES)[number]): string {
  const shots = ep.shots.map((s) => ({
    id: s.id,
    image_prompt: imagePrompt(s),
    motion_prompt: motionPrompt(s),
    lines: s.sub ? [{ id: `l${s.id.slice(1)}`, speaker: speakerOf(s), text: s.sub }] : [],
    duration: shotDurationSec(s),
    characters: s.cast.filter((n) => ENTITIES.some((e) => e.kind === 'character' && e.name === n)),
    location: s.loc,
    action: s.act,
  }))
  return JSON.stringify({ version: 1, episode: ep.number, title: ep.title, shots }, null, 2)
}

function linesJson(): string {
  const lines = VOICE_SHOTS.map((id) => {
    const s = shotById(id)
    const speaker = speakerOf(s)
    return {
      id: `l${id.slice(1)}`,
      speaker,
      text: s.sub,
      est_ms: Math.round(VOICE_SECONDS[id]! * 1000),
      voice_hint: ENTITIES.find((e) => e.name === speaker)?.voiceDesc ?? '中年男性，沙哑低沉，北方口音',
      emotion_hint: id === 's02' ? '恼怒' : id === 's06' ? '发怵' : id === 's10' ? '将信将疑' : '平静叙事',
    }
  })
  return JSON.stringify({ lines }, null, 2)
}

function charactersJson(): string {
  const characters = ENTITIES.filter((e) => e.kind === 'character').map((e) => ({
    name: e.name,
    aliases: e.aliases,
    summary: e.summary,
    appearance: e.appearance,
    negative: '现代服饰，城市背景，多余手指，文字水印',
    voice_desc: e.voiceDesc,
    states: e.states,
    ref_prompt: `${e.appearance}，角色定妆照，纯背景，正面与侧面双视图，${STYLE}`,
  }))
  return JSON.stringify({ characters }, null, 2)
}

function srtContent(slots: Ep1Slot[]): string {
  const stamp = (sec: number): string => {
    const total = Math.round(sec * 1000)
    const pad = (n: number, w = 2): string => String(n).padStart(w, '0')
    return `${pad(Math.floor(total / 3600_000))}:${pad(Math.floor((total % 3600_000) / 60_000))}:${pad(Math.floor((total % 60_000) / 1000))},${pad(total % 1000, 3)}`
  }
  return slots
    .filter((x) => x.shot.sub !== '')
    .map((c, i) => `${i + 1}\n${stamp(c.startSec)} --> ${stamp(c.startSec + c.durSec)}\n${c.shot.sub}\n`)
    .join('\n')
}

/** ---- 头一集时间轴：整数微秒累加，保证轨道首尾相接且落在 30fps 网格上 ---- */

interface Ep1Slot {
  shot: Shot
  startSec: number
  durSec: number
}

function ep1Slots(): Ep1Slot[] {
  let cursorUs = 0
  return SHOTS.filter((s) => s.ep === 1).map((s) => {
    const durUs = Math.round((s.frames! * 1_000_000) / FPS)
    const slot = { shot: s, startSec: cursorUs / 1_000_000, durSec: durUs / 1_000_000 }
    cursorUs += durUs
    return slot
  })
}

async function run(): Promise<void> {
  const { initDb, db } = await import('../src/db')
  const { app } = await import('../src/app')
  const schema = await import('../src/db/schema')
  const { importFiles, writeTextAsset, absPathOf } = await import('../src/services/storage')
  const { generatedAssetName } = await import('../src/services/asset-naming')
  const { probeMediaDuration, probeMediaSize } = await import('../src/services/ffmpeg')
  const { loadTemplate } = await import('../src/pipeline/loader')
  const { validateTextOutput } = await import('../src/pipeline/actions/text-output')
  const { parseEditDoc, docTotalSec, docClipCount } = await import('../src/services/edit-timeline/doc')
  const { parseStage3dDoc } = await import('../src/services/stage3d/doc')

  for (const rel of ['frames/01.jpg', 'clips/s01.mp4', 'audio/l01.mp3', 'final/ep01-final.mp4', 'refs/char-butcher.jpg']) {
    if (!fs.existsSync(path.join(MEDIA, rel))) throw new Error(`素材缺失：${path.join(MEDIA, rel)}`)
  }
  if (!fs.existsSync(path.join(GLB_DIR, 'Lantern.glb'))) throw new Error(`3D 模型缺失：${path.join(GLB_DIR, 'Lantern.glb')}`)

  await initDb()
  const dup = await db.select({ id: schema.projects.id }).from(schema.projects).where(eq(schema.projects.name, PROJECT_NAME)).limit(1)
  if (dup.length > 0) throw new Error(`项目「${PROJECT_NAME}」已存在（#${dup[0]!.id}）；本脚本不覆盖既有数据，要重灌请先手动删除该项目`)

  const template = loadTemplate('mengbao-episode')
  let ts = BASE
  const clock = (): number => (ts += 1000)

  async function api<T>(method: string, route: string, body?: unknown): Promise<T> {
    const res = await app.request(`/api/v1${route}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`${method} ${route} → ${res.status} ${text.slice(0, 500)}`)
    return JSON.parse(text) as T
  }

  async function apiForm<T>(route: string, form: FormData): Promise<T> {
    const res = await app.request(`/api/v1${route}`, { method: 'POST', body: form })
    const text = await res.text()
    if (!res.ok) throw new Error(`POST ${route} → ${res.status} ${text.slice(0, 500)}`)
    return JSON.parse(text) as T
  }

  /** 产品写入路径一律落 Date.now()，示例数据需要可预期的先后关系，故写完统一回戳 */
  async function stampAsset(id: number, at: number, patch: Record<string, unknown> = {}): Promise<void> {
    await db
      .update(schema.assets)
      .set({ createdAt: at, updatedAt: at + 500, ...patch })
      .where(eq(schema.assets.id, id))
  }

  async function relPathOf(assetId: number): Promise<string> {
    const rows = await db.select({ relPath: schema.assets.relPath }).from(schema.assets).where(eq(schema.assets.id, assetId)).limit(1)
    const rel = rows[0]?.relPath
    if (!rel) throw new Error(`资产 #${assetId} 无落盘路径`)
    return absPathOf(rel)
  }

  async function readAssetText(assetId: number): Promise<string> {
    return fs.readFileSync(await relPathOf(assetId), 'utf8')
  }

  console.log(`素材目录：${MEDIA}`)

  // ---- 1. 项目 ----
  const { project } = await api<{ project: { id: number } }>('POST', '/projects', {
    name: PROJECT_NAME,
    template_key: 'mengbao-episode',
    genre: 'drama_short',
    brief: '六页联调示例：剧本 / 制作资产库 / 分镜 / 剪辑 / 3D 导演台 / 多轨时间轴。素材取自即梦公开案例《轮到屠夫害怕了》（北方农村杀年猪），台词为原片烧录字幕原文。全部数据可直接编辑，不需要重新生成。',
    tags: ['示例数据', '即梦公开案例'],
  })
  const pid = project.id
  console.log(`项目 #${pid}`)

  // ---- 2. 剧集骨架 ----
  // 剧级正文只在建剧时可绑定（服务端 PATCH /series/:id 仅接受 total_episodes），所以总览先落盘再建剧
  const overviewAsset = await writeTextAsset(pid, {
    name: '000-剧集总览.md',
    content: seriesOverviewMarkdown(),
    purpose: 'script',
    tags: ['示例数据'],
  })
  await stampAsset(overviewAsset.id, clock())
  const { series, episodes } = await api<{ series: { id: number }; episodes: Array<{ id: number; number: number }> }>('POST', `/projects/${pid}/series`, {
    name: SERIES_NAME,
    total_episodes: EPISODES.length,
    content_asset_id: overviewAsset.id,
  })
  const epIdOf = new Map(episodes.map((e) => [e.number, e.id]))

  // ---- 3. run 骨架：步骤行按模板全量建，未执行的落 skipped ----
  const executed = new Set(['ingest_docs', 'write_script', 'cast_lines', 'char_profile', 'sync_characters', 'make_storyboard', 'voice', 'subtitle', 'gen_frames', 'gen_motion', 'compose_video'])
  const insertedRun = await db
    .insert(schema.pipelineRuns)
    .values({
      projectId: pid,
      templateKey: 'mengbao-episode',
      chainKind: 'route',
      status: 'completed',
      currentStepKey: 'compose_video',
      input: JSON.stringify({
        brief: '屠夫要杀养了十年的黑猪，猪白天也仰脖盯人；断辫、塞头发之后，他自己也怕了。',
        episode_number: 1,
        motion: true,
        i2v: true,
        with_voice: true,
        with_character_refs: 'auto',
        with_deep_review: false,
        with_set_refs: false,
        with_storyboard_review: false,
        with_narrative_doc: false,
        with_edit_review: false,
        with_continuity: false,
        bgm_mode: 'none',
        // 素材来自即梦公开案例，台词字幕已烧进画面像素；合成缺省会再把 .srt 烧一遍，
        // 成片就会出现两行重复字幕，所以这条 run 显式关掉烧录（界面「成片字幕」开关可切回，.srt 仍单独生成）
        _compose: { subtitleBurn: false },
      }),
      templateSnapshot: JSON.stringify(template),
      startedAt: RUN_STARTED,
      completedAt: BASE + 8 * 60_000,
      createdAt: RUN_STARTED,
      updatedAt: BASE + 8 * 60_000,
    })
    .returning()
  const runId = insertedRun[0]!.id

  const stepIdByKey = new Map<string, number>()
  for (const [i, def] of template.steps.entries()) {
    const done = executed.has(def.key)
    const start = RUN_STARTED + i * 40_000
    const end = start + 30_000
    const rows = await db
      .insert(schema.pipelineSteps)
      .values({
        runId,
        seq: i + 1,
        stepKey: def.key,
        actionKey: def.action,
        title: def.title,
        status: done ? 'succeeded' : 'skipped',
        attempts: done ? 1 : 0,
        startedAt: start,
        completedAt: end,
        createdAt: start,
        updatedAt: end,
        output: done ? undefined : JSON.stringify({ asset_ids: [], skipped: { reason: 'when_condition', at: end } }),
      })
      .returning()
    stepIdByKey.set(def.key, rows[0]!.id)
  }
  const stepId = (key: string): number => stepIdByKey.get(key)!
  console.log(`run #${runId}：模板 ${template.steps.length} 步，本条 run 执行 ${executed.size} 步`)

  // ---- 4. 文本产物 ----
  const slots = ep1Slots()
  const scriptAssetByEp = new Map<number, number>()
  for (const ep of EPISODES) {
    const isFirst = ep.number === 1
    const asset = await writeTextAsset(pid, {
      name: `${String(ep.number).padStart(3, '0')}-剧本.md`,
      content: scriptMarkdown(ep),
      purpose: 'script',
      stepId: isFirst ? stepId('write_script') : undefined,
      runId: isFirst ? runId : null,
      tags: ['示例数据'],
    })
    scriptAssetByEp.set(ep.number, asset.id)
    await stampAsset(asset.id, clock())
    await api('PATCH', `/episodes/${epIdOf.get(ep.number)}`, { title: ep.title, status: ep.status, content_asset_id: asset.id })
    console.log(`第 ${ep.number} 集「${ep.title}」剧本 → asset#${asset.id}`)
  }

  const ingestAsset = await writeTextAsset(pid, {
    name: '000-立项素材.md',
    content: ['# 立项素材', '', '原片：即梦公开案例《轮到屠夫害怕了》，作者「睡前说」，1920x1080 / 30fps / 297.934s，共 30 镜。', '本示例片只用该片的画面与原声，未额外调用任何付费生成通道。', '', '## 分集', '', ...EPISODES.map((e) => `- 第 ${e.number} 集「${e.title}」：${e.note}`), '', '## 人物', '', ...ENTITIES.filter((x) => x.kind === 'character').map((x) => `- ${x.name}：${x.summary}`), '', '## 场景与道具', '', ...ENTITIES.filter((x) => x.kind !== 'character').map((x) => `- [${x.kind === 'scene' ? '场景' : '道具'}] ${x.name}：${x.summary}`)].join('\n'),
    purpose: 'brief',
    stepId: stepId('ingest_docs'),
    runId,
    tags: ['示例数据'],
  })
  await stampAsset(ingestAsset.id, clock())

  const sbAsset = await writeTextAsset(pid, {
    name: '001-分镜.json',
    content: storyboardJson(EPISODES[0]!),
    purpose: 'storyboard',
    format: 'storyboard-json',
    stepId: stepId('make_storyboard'),
    runId,
    tags: ['示例数据'],
  })
  await stampAsset(sbAsset.id, clock())

  const sb2Asset = await writeTextAsset(pid, {
    name: '002-分镜.json',
    content: storyboardJson(EPISODES[1]!),
    purpose: 'storyboard',
    format: 'storyboard-json',
    tags: ['示例数据'],
  })
  await stampAsset(sb2Asset.id, clock())

  const sb3Asset = await writeTextAsset(pid, {
    name: '003-分镜.json',
    content: storyboardJson(EPISODES[2]!),
    purpose: 'storyboard',
    format: 'storyboard-json',
    tags: ['示例数据'],
  })
  await stampAsset(sb3Asset.id, clock())

  const linesAsset = await writeTextAsset(pid, {
    name: '001-台词.json',
    content: linesJson(),
    purpose: 'lines',
    format: 'lines-json',
    stepId: stepId('cast_lines'),
    runId,
    tags: ['示例数据'],
  })
  await stampAsset(linesAsset.id, clock())

  const profileAsset = await writeTextAsset(pid, {
    name: '001-角色档案.json',
    content: charactersJson(),
    purpose: 'characters',
    format: 'characters-json',
    stepId: stepId('char_profile'),
    runId,
    tags: ['示例数据'],
  })
  await stampAsset(profileAsset.id, clock())

  const srtAsset = await writeTextAsset(pid, {
    name: '001-字幕.srt',
    content: srtContent(slots),
    purpose: 'subtitle',
    format: 'srt',
    stepId: stepId('subtitle'),
    runId,
    tags: ['示例数据'],
  })
  await stampAsset(srtAsset.id, clock())

  for (const [id, fmt] of [
    [sbAsset.id, 'storyboard-json'],
    [sb2Asset.id, 'storyboard-json'],
    [sb3Asset.id, 'storyboard-json'],
    [linesAsset.id, 'lines-json'],
    [profileAsset.id, 'characters-json'],
    [srtAsset.id, 'srt'],
  ] as Array<[number, string]>) {
    const count = validateTextOutput(await readAssetText(id), fmt)
    if (count === 0) throw new Error(`文本产物 #${id} 用 ${fmt} 解析出 0 条`)
    console.log(`文本产物 asset#${id} ${fmt} → ${count} 条`)
  }

  // ---- 5. 媒资入库（首帧 / 镜头 / 配音 / 成片 / 参考图） ----
  const ep1Shots = slots.map((x) => x.shot)
  const firstFrameId = new Map<string, number>()
  const clipId = new Map<string, number>()
  const voiceId = new Map<string, number>()
  for (const s of ep1Shots) {
    // 显示名与产线 ai-image 同一套派生（提示词片段-图片），镜头号留在参数里而非名字前缀
    const name = `${generatedAssetName({ kindLabel: '图片', fallbackId: s.id, text: imagePrompt(s) })}.jpg`
    const rows = await importFiles(pid, [{ name, data: new Uint8Array(fs.readFileSync(path.join(MEDIA, 'frames', `${s.id.slice(1)}.jpg`))) }], { purpose: 'first_frame', stepId: stepId('gen_frames') })
    firstFrameId.set(s.id, rows[0]!.id)
  }
  for (const s of ep1Shots) {
    // 显示名与产线 ai-video 同一套派生（运动提示片段-视频）
    const name = `${generatedAssetName({ kindLabel: '视频', fallbackId: s.id, text: motionPrompt(s) })}.mp4`
    const rows = await importFiles(pid, [{ name, data: new Uint8Array(fs.readFileSync(path.join(MEDIA, 'clips', `${s.id}.mp4`))) }], { purpose: 'shot_video', stepId: stepId('gen_motion') })
    clipId.set(s.id, rows[0]!.id)
  }
  for (const id of VOICE_SHOTS) {
    const lineId = `l${id.slice(1)}`
    // 显示名与产线 tts 同一套派生（台词片段-配音），不在示例里另立一套命名口径
    const name = `${generatedAssetName({ kindLabel: '配音', fallbackId: lineId, text: shotById(id).sub })}.mp3`
    const rows = await importFiles(pid, [{ name, data: new Uint8Array(fs.readFileSync(path.join(MEDIA, 'audio', `${lineId}.mp3`))) }], { purpose: 'voice', stepId: stepId('voice') })
    voiceId.set(id, rows[0]!.id)
  }
  // 显示名走合成节点同一套派生，取集标题；产线 ffmpeg 合并只留时间戳文件名，示例里要能一眼看出是哪一集
  const finalName = `${generatedAssetName({ kindLabel: '成片', fallbackId: EPISODES[0]!.number, text: EPISODES[0]!.title })}.mp4`
  const finalRows = await importFiles(pid, [{ name: finalName, data: new Uint8Array(fs.readFileSync(path.join(MEDIA, 'final', 'ep01-final.mp4'))) }], { purpose: 'final_video', stepId: stepId('compose_video') })
  const finalAssetId = finalRows[0]!.id

  const refAssetId = new Map<string, number>()
  const refGroups: Array<{ purpose: string; srcs: string[] }> = [
    { purpose: 'reference_character', srcs: ['refs/char-butcher.jpg', 'refs/char-butcher-lamp.jpg', 'refs/char-hu.jpg', 'refs/char-girl.jpg', 'refs/char-girl-kang.jpg', 'refs/char-mother.jpg', 'refs/char-blackpig.jpg'] },
    { purpose: 'reference_scene', srcs: ['refs/scene-yard.jpg', 'refs/scene-kang.jpg', 'refs/scene-pen.jpg'] },
    { purpose: 'reference_prop', srcs: ['refs/prop-lamp.jpg', 'refs/prop-rope.jpg', 'refs/prop-knife.jpg', 'refs/prop-bolt.jpg'] },
  ]
  for (const g of refGroups) {
    const files: Array<{ name: string; data: Uint8Array }> = []
    for (const rel of g.srcs) {
      const buf = fs.readFileSync(path.join(MEDIA, rel))
      files.push({ name: path.basename(rel), data: new Uint8Array(buf) })
    }
    for (const r of await importFiles(pid, files, { purpose: g.purpose })) {
      refAssetId.set(path.basename(r.name, path.extname(r.name)), r.id)
    }
  }
  refAssetId.set('07', firstFrameId.get('s07')!)
  console.log(`媒资：首帧 ${firstFrameId.size} / 镜头 ${clipId.size} / 配音 ${voiceId.size} / 成片 #${finalAssetId} / 参考图 ${refGroups.reduce((n, g) => n + g.srcs.length, 0)} 张`)

  // ---- 6. 实体与分层参考图 ----
  const entityId = new Map<string, number>()
  let refRows = 0
  for (const e of ENTITIES) {
    const res = await api<{ entity: { id: number } }>('POST', '/entities', {
      kind: e.kind,
      name: e.name,
      project_id: pid,
      aliases: e.aliases,
      summary: e.summary,
      appearance: e.appearance,
      states: e.kind === 'character' ? e.states : undefined,
      gender: e.gender ?? undefined,
      voice_desc: e.voiceDesc,
      create_only: true,
    })
    entityId.set(e.name, res.entity.id)
    for (const r of e.refs) {
      const key = path.basename(r.src, path.extname(r.src))
      const aid = refAssetId.get(key)
      if (aid === undefined) throw new Error(`参考图未入库：${r.src}`)
      await api('POST', `/entities/${res.entity.id}/references`, { role: r.role, assetId: aid, stateKey: r.key, viewKey: r.key, note: `示例片·${r.role}参考` })
      refRows += 1
    }
  }
  const charNames = ENTITIES.filter((e) => e.kind === 'character').map((e) => e.name)
  const charRefCount = ENTITIES.filter((e) => e.kind === 'character').reduce((n, e) => n + e.refs.length, 0)
  const charLogAsset = await writeTextAsset(pid, {
    name: 'character-log.md',
    content: JSON.stringify({ scope: 'project', created: charNames, updated: [], refAttached: charRefCount }, null, 2),
    purpose: 'character_log',
    stepId: stepId('sync_characters'),
    runId,
    params: { created: charNames.length, updated: 0, refAttached: charRefCount, scope: 'project' },
    tags: ['characters'],
  })
  await stampAsset(charLogAsset.id, clock())
  console.log(`实体 ${entityId.size} 个（角色 ${charNames.length} / 场景 ${ENTITIES.filter((x) => x.kind === 'scene').length} / 道具 ${ENTITIES.filter((x) => x.kind === 'prop').length}），分层参考图 ${refRows} 条`)

  // ---- 7. 出现集数 ----
  for (const ep of EPISODES) {
    const names = new Set<string>()
    for (const s of ep.shots) {
      for (const n of s.cast) names.add(n)
      names.add(s.loc)
    }
    for (const name of names) {
      const id = entityId.get(name)
      if (id !== undefined) await api('POST', '/episode-links', { episode_id: epIdOf.get(ep.number), target_kind: 'entity', target_id: id })
    }
  }
  for (const [n, assetId] of [
    [1, sbAsset.id],
    [1, finalAssetId],
    [2, sb2Asset.id],
    [3, sb3Asset.id],
  ] as Array<[number, number]>) {
    await api('POST', '/episode-links', { episode_id: epIdOf.get(n), target_kind: 'asset', target_id: assetId })
  }
  console.log('出现集数挂接完成')

  // ---- 8. 生成任务 + 资产度量与归属回补 ----
  const taskOf = new Map<string, number>()
  for (const [stepKey, kind, idMap] of [
    ['gen_frames', 'image', firstFrameId],
    ['gen_motion', 'video', clipId],
  ] as Array<[string, string, Map<string, number>]>) {
    for (const [shotId, assetId] of idMap) {
      const s = shotById(shotId)
      const at = RUN_STARTED + (Number(shotId.slice(1)) - 1) * 20_000
      const rows = await db
        .insert(schema.genTasks)
        .values({
          projectId: pid,
          runId,
          stepId: stepId(stepKey),
          kind,
          prompt: kind === 'image' ? imagePrompt(s) : s.motion,
          params: JSON.stringify({ shotId, stepKey, source: 'jimeng-showcase' }),
          status: 'succeeded',
          attempts: 1,
          resultAssetId: assetId,
          createdAt: at,
          updatedAt: at + 15_000,
          completedAt: at + 15_000,
        })
        .returning()
      taskOf.set(`${stepKey}:${shotId}`, rows[0]!.id)
    }
  }

  for (const [shotId, assetId] of firstFrameId) {
    const s = shotById(shotId)
    const size = probeMediaSize(await relPathOf(assetId))
    await stampAsset(assetId, clock(), {
      runId,
      taskId: taskOf.get(`gen_frames:${shotId}`),
      width: size?.width ?? null,
      height: size?.height ?? null,
      prompt: imagePrompt(s),
      tags: JSON.stringify(['示例数据', '即梦公开案例']),
      params: JSON.stringify({ shotId, source: 'jimeng-showcase', source_file: `${shotId.slice(1)}.jpg` }),
    })
  }
  for (const [shotId, assetId] of clipId) {
    const s = shotById(shotId)
    const slot = slots.find((x) => x.shot.id === shotId)!
    const size = probeMediaSize(await relPathOf(assetId))
    await stampAsset(assetId, clock(), {
      runId,
      taskId: taskOf.get(`gen_motion:${shotId}`),
      width: size?.width ?? null,
      height: size?.height ?? null,
      duration: Math.round(slot.durSec),
      prompt: s.motion,
      tags: JSON.stringify(['示例数据', '即梦公开案例']),
      params: JSON.stringify({ shotId, source: 'jimeng-showcase', source_file: `${shotId}.mp4`, frames: s.frames, fps: FPS, start_sec: round3(slot.startSec) }),
    })
  }
  for (const [shotId, assetId] of voiceId) {
    const s = shotById(shotId)
    const probed = probeMediaDuration(await relPathOf(assetId))
    const sec = probed ?? VOICE_SECONDS[shotId]!
    await stampAsset(assetId, clock(), {
      runId,
      duration: Math.round(sec),
      prompt: s.sub,
      tags: JSON.stringify(['示例数据', '原片台词']),
      params: JSON.stringify({ lineId: `l${shotId.slice(1)}`, shotId, speaker: speakerOf(s), source: 'jimeng-showcase', text: s.sub, duration_sec: round3(sec) }),
    })
  }
  for (const [key, assetId] of refAssetId) {
    if (key === '07') continue
    const size = probeMediaSize(await relPathOf(assetId))
    await stampAsset(assetId, clock(), {
      width: size?.width ?? null,
      height: size?.height ?? null,
      tags: JSON.stringify(['示例数据', '即梦公开案例']),
      params: JSON.stringify({ source: 'jimeng-showcase' }),
    })
  }
  console.log(`生成任务 ${taskOf.size} 条，资产度量与归属已回补`)

  // ---- 9. 成片参数 + 步骤产物落库 ----
  const finalDur = probeMediaDuration(await relPathOf(finalAssetId)) ?? slots.reduce((n, x) => n + x.durSec, 0)
  await stampAsset(finalAssetId, BASE + 6 * 60_000, {
    runId,
    width: WIDTH,
    height: HEIGHT,
    duration: Math.round(finalDur),
    prompt: EPISODES[0]!.note,
    tags: JSON.stringify(['示例数据', '即梦公开案例']),
    params: JSON.stringify({
      inputs: {
        shots: [sbAsset.id],
        images: [],
        motion_clips: ep1Shots.map((s) => clipId.get(s.id)!),
        voices: VOICE_SHOTS.map((id) => voiceId.get(id)!),
        subtitle: [srtAsset.id],
        shots_source: sbAsset.id,
        bgm_mode: 'none',
      },
      fps: FPS,
      resolution: `${WIDTH}x${HEIGHT}`,
      duration: round3(finalDur),
      duration_per_shot: 4,
      fit_voice: true,
      transition: 'none',
      cover: true,
      source: 'jimeng-showcase',
    }),
  })

  async function setStepOut(id: number, output: Record<string, unknown>, input?: Record<string, unknown>): Promise<void> {
    await db
      .update(schema.pipelineSteps)
      .set({ output: JSON.stringify(output), ...(input ? { input: JSON.stringify(input) } : {}) })
      .where(eq(schema.pipelineSteps.id, id))
  }
  const composeInput = { shots: [sbAsset.id], images: [], motion_clips: ep1Shots.map((s) => clipId.get(s.id)!), voices: VOICE_SHOTS.map((id) => voiceId.get(id)!), subtitle: [srtAsset.id], bgm_mode: 'none' }
  await setStepOut(stepId('ingest_docs'), { asset_ids: [ingestAsset.id] })
  await setStepOut(stepId('write_script'), { asset_ids: [scriptAssetByEp.get(1)!] })
  await setStepOut(stepId('cast_lines'), { asset_ids: [linesAsset.id] })
  await setStepOut(stepId('char_profile'), { asset_ids: [profileAsset.id] })
  await setStepOut(stepId('sync_characters'), { asset_ids: [charLogAsset.id] })
  await setStepOut(stepId('make_storyboard'), { asset_ids: [sbAsset.id] })
  await setStepOut(stepId('voice'), { asset_ids: VOICE_SHOTS.map((id) => voiceId.get(id)!) })
  await setStepOut(stepId('subtitle'), { asset_ids: [srtAsset.id] })
  await setStepOut(stepId('gen_frames'), { asset_ids: ep1Shots.map((s) => firstFrameId.get(s.id)!) }, { shots: [sbAsset.id] })
  await setStepOut(stepId('gen_motion'), { asset_ids: ep1Shots.map((s) => clipId.get(s.id)!) }, { shots: [sbAsset.id] })
  await setStepOut(stepId('compose_video'), { asset_ids: [finalAssetId] }, composeInput)
  await db
    .update(schema.pipelineRuns)
    .set({ summary: JSON.stringify({ stepCount: template.steps.length, executedCount: executed.size, durationMs: BASE + 8 * 60_000 - RUN_STARTED, episode: 1, shots: ep1Shots.length }) })
    .where(eq(schema.pipelineRuns.id, runId))
  await db
    .update(schema.episodes)
    .set({ latestRunId: runId })
    .where(eq(schema.episodes.id, epIdOf.get(1)!))
  console.log(`步骤产物落库，成片时长 ${round3(finalDur)}s`)

  // ---- 10. 3D 导演台 ----
  const glbForm = new FormData()
  const glbBuf = fs.readFileSync(path.join(GLB_DIR, 'Lantern.glb'))
  glbForm.append('file', new File([new Uint8Array(glbBuf)], 'Lantern.glb', { type: 'model/gltf-binary' }))
  const { items: modelItems } = await apiForm<{ items: Array<{ id: number }> }>(`/projects/${pid}/stage3d-models`, glbForm)
  const lanternModelId = modelItems[0]!.id

  const rosters: Array<Array<{ name: string; pos: [number, number, number]; ry?: number; model?: number; color?: string; s?: number }>> = [
    [
      { name: '屠夫', pos: [0, 0, 0], color: '#6b7280' },
      { name: '胡老哥', pos: [1.25, 0, -0.35], ry: -0.45, color: '#4b5563' },
      { name: '黑猪', pos: [-0.9, 0, -0.6], ry: 0.6, color: '#1f2937' },
      { name: '洋油灯', pos: [-1.9, LANTERN_FIT_LIFT, 0.7], model: lanternModelId, color: '#f59e0b', s: LANTERN_FIT_SCALE },
    ],
    [
      { name: '屠夫家女儿', pos: [0, 0, -0.2], color: '#f472b6' },
      { name: '屠夫家婆娘', pos: [0.95, 0, 0.35], ry: -0.4, color: '#60a5fa' },
      { name: '屠夫', pos: [-1.15, 0, 0.85], ry: 0.9, color: '#6b7280' },
      { name: '洋油灯', pos: [1.9, LANTERN_FIT_LIFT, -0.6], model: lanternModelId, color: '#f59e0b', s: LANTERN_FIT_SCALE },
    ],
  ]
  const scenes = [
    {
      name: '猪圈·黑猪抬头',
      environment: {
        background: '#141a26',
        ground: { visible: true, color: '#2b2f38', grid: true },
        lighting: [
          { type: 'ambient', color: '#8ea0c0', intensity: 0.45 },
          { type: 'directional', color: '#cfd8ff', intensity: 1.4, position: [3, 6, 4] },
          { type: 'point', color: '#ffb46b', intensity: 1.2, position: [-1.2, 1.3, 0.8] },
        ],
      },
      cameras: [
        { id: 'cam-wide', name: '全景·越肩', position: [3.2, 1.7, 4.6], lookAt: [0, 1, 0], fov: 38 },
        { id: 'cam-pen', name: '猪栏正面', position: [0, 1.5, 5.2], lookAt: [0, 1.1, 0], fov: 30 },
      ],
      activeCameraId: 'cam-wide',
    },
    {
      name: '炕房·断辫',
      environment: {
        background: '#10141c',
        ground: { visible: true, color: '#33291f', grid: false },
        lighting: [
          { type: 'ambient', color: '#6b7a99', intensity: 0.3 },
          { type: 'directional', color: '#9fb0d8', intensity: 0.6, position: [-4, 5, 3] },
          { type: 'point', color: '#ff9a4d', intensity: 1.6, position: [1.5, 1.1, -0.5] },
        ],
      },
      cameras: [
        { id: 'cam-two', name: '双人中景', position: [0.2, 1.6, 4.4], lookAt: [0.3, 1, 0], fov: 42 },
        { id: 'cam-kang', name: '炕头特写', position: [1.2, 1.2, 1.8], lookAt: [0, 0.9, -0.2], fov: 28 },
      ],
      activeCameraId: 'cam-two',
    },
  ]
  const stageIds: number[] = []
  for (const [i, sc] of scenes.entries()) {
    const actors = rosters[i]!.map((a, n) => {
      const s = a.s ?? 1
      return {
        id: `actor-${n + 1}`,
        name: a.name,
        modelAssetId: a.model ?? null,
        entityId: entityId.get(a.name) ?? null,
        transform: { position: a.pos, rotation: [0, a.ry ?? 0, 0], scale: [s, s, s] },
        pose: a.model !== undefined ? 'custom' : 'stand',
        color: a.color ?? '#8b5cf6',
      }
    })
    const doc = { version: 1, environment: sc.environment, actors, cameras: sc.cameras, activeCameraId: sc.activeCameraId }
    const check = parseStage3dDoc(doc)
    if (!check.ok) throw new Error(`3D 场景「${sc.name}」不合契约：${check.issues.slice(0, 3).join(' / ')}`)
    const { stage } = await api<{ stage: { id: number } }>('POST', `/projects/${pid}/stage3d-scenes`, { name: sc.name, doc })
    stageIds.push(stage.id)
    console.log(`3D 场景 #${stage.id}「${sc.name}」演员 ${actors.length} / 机位 ${sc.cameras.length}`)
  }

  // ---- 11. 多轨时间轴 ----
  const slotOf = new Map(slots.map((x) => [x.shot.id, x]))
  const usOf = (sec: number): number => Math.round(sec * 1_000_000)
  const secOf = (us: number): number => us / 1_000_000

  const videoClips = ep1Shots.map((s) => {
    const x = slotOf.get(s.id)!
    const clip: Record<string, unknown> = { id: `v-${s.id}`, assetId: clipId.get(s.id)!, startSec: x.startSec, inSec: 0, outSec: x.durSec }
    if (s.id === 's02') clip.transition = { type: 'fadeblack', durSec: 0.5 }
    if (s.id === 's09') clip.transition = { type: 'dissolve', durSec: 0.6 }
    return clip
  })
  const overlayStart = slotOf.get('s03')!.startSec
  // 源图是 860x900 的黑猪特写（比 0.956），框子必须同比例，否则画面被拉扁；
  // 位置让开顶部花字条与画面下方烧录的原片字幕带，落在右侧竖幅空白处。
  const overlayClip = {
    id: 'ov-blackpig',
    assetId: refAssetId.get('char-blackpig')!,
    startSec: overlayStart,
    inSec: 0,
    outSec: secOf(usOf(slotOf.get('s06')!.startSec) - usOf(overlayStart)),
    transform: { x: 1560, y: 380, w: 325, h: 340, opacity: 0.9 },
  }
  const textClips = VOICE_SHOTS.map((id) => {
    const x = slotOf.get(id)!
    return { id: `t-${id}`, assetId: null, startSec: x.startSec, inSec: 0, outSec: x.durSec, text: CAPTIONS[id], style: { fontSize: 40, color: '#ffffff', outlineColor: '#000000', outlineWidth: 3, align: 'top' } }
  })
  const audioClips = VOICE_SHOTS.map((id) => {
    const x = slotOf.get(id)!
    const clip: Record<string, unknown> = { id: `a-${id}`, assetId: voiceId.get(id)!, startSec: x.startSec, inSec: 0, outSec: x.durSec, volume: 1 }
    if (id === VOICE_SHOTS[0]) clip.fadeInSec = 0.2
    return clip
  })
  const editDoc = {
    version: 1,
    tracks: [
      { id: 'track-video', kind: 'video', name: '主画面', muted: false, locked: false, clips: videoClips },
      { id: 'track-overlay', kind: 'overlay', name: '画中画·黑猪特写', muted: false, locked: false, clips: [overlayClip] },
      { id: 'track-text', kind: 'text', name: TEXT_TRACK_NAME, muted: false, locked: false, clips: textClips },
      { id: 'track-audio', kind: 'audio', name: '台词原声', muted: false, locked: false, clips: audioClips },
    ],
  }
  const docCheck = parseEditDoc(editDoc, { fps: FPS })
  if (!docCheck.ok || !docCheck.doc) throw new Error(`剪辑工程不合契约：${docCheck.issues.slice(0, 4).join(' / ')}`)
  // 时间值会被规范到 6 位小数（「按帧取整」的唯一实现点），所以断言打在规范后的文档上而不是提交值上
  const settled = docCheck.doc
  const onGrid = (v: number): boolean => Math.abs(v * FPS - Math.round(v * FPS)) < 1e-3
  for (const track of settled.tracks) {
    let cursor = 0
    for (const clip of [...track.clips].sort((a, b) => a.startSec - b.startSec)) {
      const end = clip.startSec + clip.outSec - clip.inSec
      if (!onGrid(clip.startSec) || !onGrid(end)) throw new Error(`轨道「${track.name}」的 ${clip.id} 边界不在 ${FPS}fps 帧格上`)
      if (track.kind === 'video' && Math.abs(clip.startSec - cursor) > 1e-4) throw new Error(`主画面轨 ${clip.id} 起点 ${clip.startSec}s 与上一镜结束 ${cursor}s 不相接`)
      cursor = Math.max(cursor, end)
    }
  }
  const docTotal = docTotalSec(settled)
  const filmTotal = slots.reduce((n, x) => n + x.durSec, 0)
  if (Math.abs(docTotal - filmTotal) > 0.01) throw new Error(`剪辑工程总时长 ${round3(docTotal)}s 与成片 ${round3(filmTotal)}s 不一致`)
  console.log(`剪辑工程契约通过：${docClipCount(settled)} 条 clip · 总时长 ${round3(docTotal)}s · 边界全部落在 ${FPS}fps 帧格`)
  const { document: editDocument } = await api<{ document: { id: number } }>('POST', `/projects/${pid}/edit-documents`, {
    name: '001-剪辑工程',
    episodeId: epIdOf.get(1),
    runId,
    fps: FPS,
    width: WIDTH,
    height: HEIGHT,
    doc: editDoc,
  })

  // ---- 12. 封面 ----
  await api('PATCH', `/projects/${pid}`, { cover_asset_id: firstFrameId.get('s01') })

  const assetCount = (await db.select({ id: schema.assets.id }).from(schema.assets).where(eq(schema.assets.projectId, pid))).length
  console.log('\n灌数完成')
  console.log(`项目 #${pid} ${PROJECT_NAME}（剧 ${series.id}）`)
  console.log(`资产 ${assetCount} 条 · 生成任务 ${taskOf.size} 条 · run #${runId} · 剪辑工程 #${editDocument.id} · 3D 场景 ${stageIds.join(' / ')} · 模型 #${lanternModelId}`)
  console.log(`六页：/projects/${pid}/script · /library · /storyboard · /edit · /stage3d · /timeline`)
}

// 直接执行才灌数；被别的脚本 import 时只暴露常量，避免导入即写库
if (process.argv[1] && import.meta.filename === path.resolve(process.argv[1])) {
  await run().catch((err) => {
    console.error('灌数失败：', err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
