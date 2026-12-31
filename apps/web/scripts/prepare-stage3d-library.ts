/**
 * 3D 导演台预设素材库就绪脚本——把外部抓取目录归一化成站内只读素材库。
 *
 *   pnpm --filter @acs/server exec tsx ../web/scripts/prepare-stage3d-library.ts -- --from "D:/work/模型数据"
 *
 * 源目录形状（每个条目一个子目录，内含封面图 + 模型数据.json +（角色/动作另有）FBX）：
 *   角色模型/NN_名称/{封面.png, 模型数据.json, 名称.fbx}
 *   动作模型/NNN_动作名（细分）/{封面.png, 模型数据.json, 名称.fbx}
 *   物体模型/几何体/NN_名称/{封面.webp, 模型数据.json}
 *   物体模型/简模物体/NNN_名称/{封面.webp, 模型数据.json}
 * 几何体与简模物体没有模型文件：它们是导演台客户端按参数现生成的几何，本脚本只搬封面与尺寸。
 *
 * 产物落 workspace/stage3d-library/（已 gitignore，不入库）：
 *   catalog.json          清单唯一真源：id / 名称 / 分组 / 相对路径 / 实测尺寸与时长
 *   models/<id>.fbx       角色与动作骨架（厘米制，运行时按 0.01 缩到米制）
 *   covers/<id>.<ext>     卡片封面
 * catalog 里的 id 全是 ASCII，服务端只按 id 反查表取文件，任何情况下不拼调用方给的路径。
 *
 * 每个 FBX 都用 three 的 FBXLoader 实跑一遍解析：解析失败即判红退出，避免把坏件留给运行时；
 * 角色量骨架骨数与净身高，动作量 clip 时长与被驱动的骨数——骨名能否落到角色骨架上在这里逐条判定，
 * 不靠抽样推断（动作库有 744 条，抽样只能证明抽到的那几条）。
 *
 * 退出码：0 = 完成；1 = 失败（源目录缺失 / 条目形状不符 / FBX 解析失败）。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as THREE from 'three'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const DEFAULT_OUT = join(REPO_ROOT, 'workspace', 'stage3d-library')
/** 源目录里 FBX 与封面之外只有一个元数据文件；厘米制模型换算米制的固定系数 */
const CM_TO_M = 0.01

type LibKind = 'character' | 'motion' | 'primitive' | 'prop'

interface LibItem {
  id: string
  kind: LibKind
  order: number
  name: string
  nameEn: string
  desc: string
  group: string
  groupKey: string
  model: string | null
  cover: string | null
  bytes: number | null
  coverBytes: number | null
  durationSec: number | null
  heightM: number | null
  bones: number | null
  bonesDriven: number | null
  bonesUnbound: number | null
}

interface GroupRow {
  key: string
  label: string
  count: number
}

/** 动作按名字里的动词归组：先具体后泛化，首个命中即定型（「格斗待机」归搏击而不是待机） */
const MOTION_GROUPS: Array<{ key: string; label: string; words: string[] }> = [
  {
    key: 'hit',
    label: '受击反应',
    words: ['受击', '击昏', '重击', '轻击', '闪避', '推搡', '绊倒', '失衡', '摇晃', '死亡', '倒下', '中弹', '挨打', '被打', '阵亡', '受创', '被击', '摔', '砸', '扫腿', '踉跄', '扔出', '吐口水', '抽搐', '电击'],
  },
  { key: 'dance', label: '舞蹈', words: ['舞', '嘻哈', '街舞', '拉丁', '恰恰', '芭蕾', '华尔兹', '迪斯科', '蹦迪', '猫步', '摇摆', '编舞', '热舞'] },
  {
    key: 'sport',
    label: '运动搏击',
    words: ['足球', '篮球', '排球', '乒乓', '羽毛球', '网球', '高尔夫', '保龄球', '棒球', '铲球', '守门员', '游泳', '泳池', '跳水', '举重', '哑铃', '引体', '俯卧撑', '仰卧起坐', '深蹲', '跳绳', '拉伸', '瑜伽', '太极', '打坐', '冥想', '滑板', '轮滑', '滑雪', '滑冰', '骑行', '单车', '射箭', '射击', '投掷', '铅球', '格斗', '拳击', '搏击', '卷腹', '踢', '拳'],
  },
  {
    key: 'emotion',
    label: '情绪表达',
    words: ['叫喊', '喊', '吼', '欢呼', '庆祝', '胜利', '祈祷', '感谢', '道歉', '抱歉', '交谈', '谈话', '争论', '吵架', '商量', '密谋', '阴谋', '开会', '讨论', '思考', '张望', '环顾', '观察', '审视', '打量', '凝视', '惊讶', '惊', '生气', '愤怒', '悲伤', '哭', '失望', '沮丧', '开心', '高兴', '笑', '得意', '自信', '傲慢', '轻蔑', '挑衅', '威胁', '紧张', '害怕', '恐惧', '慌乱', '难以置信', '否定', '同意', '赞', '尴尬', '羞', '困', '哈欠', '伸懒腰', '放松', '孤独', '郁闷', '烦躁', '抓狂', '崩溃', '期待', '好奇', '专注', '认真', '震惊', '伤心', '无聊', '不耐烦', '犹豫', '焦虑', '无奈', '叹气', '悄悄话', '吹口哨', '飞吻', '比心', '鼓掌', '兴奋', '痛苦', '如释重负', '集中', '注意', '思索', '讽刺'],
  },
  {
    key: 'daily',
    label: '日常动作',
    words: ['吃', '喝', '咬', '咽', '嚼', '举杯', '倒水', '电话', '手机', '短信', '打字', '键盘', '电脑', '阅读', '看书', '翻页', '写字', '记录', '听音乐', '耳机', '打扫', '扫地', '拖地', '擦拭', '洗', '晾', '熨', '整理', '收拾', '搬', '开箱', '扔', '丢', '拾', '捡起', '烹饪', '炒菜', '切菜', '洗碗', '梳头', '照镜', '化妆', '刷牙', '洗脸', '穿衣', '脱', '系鞋带', '背包', '拎', '缝', '织', '熨烫', '折叠'],
  },
  {
    key: 'gesture',
    label: '手势指示',
    words: ['手势', '指向', '指', '挥', '招', '敬礼', '握拳', '摊手', '抱臂', '托腮', '挠', '叉腰', '伸手', '递', '递交', '接过', '拿', '持', '握', '端', '捧', '抱', '开门', '关门', '推门', '拧', '按', '敲', '拍', '摸', '抓', '举', '抬', '挥手', '摆手', '点头', '摇头', '耸肩', '鞠躬', '行礼', '看向', '望', '盯', '瞥', '示意'],
  },
  {
    key: 'move',
    label: '位移',
    words: ['横移', '行走', '走动', '步行', '走', '跑', '奔', '冲', '慢跑', '跳', '跃', '下落', '落地', '楼梯', '台阶', '弧线', '位移', '步态', '转', '回', '前进', '后退', '侧步', '潜行', '蹑', '踩', '蹬', '踮', '翻', '爬', '攀', '滑', '跨', '急停', '起步', '停步', '转向', '跺', '阔步', '移动'],
  },
  {
    key: 'stance',
    label: '姿态造型',
    words: ['造型', '站姿', '坐姿', '蹲姿', '卧姿', '跪姿', '倚靠', '靠', '待机', '站立', '站', '坐', '蹲', '跪', '卧', '躺', '起身', '站起', '姿态', '定格', '亮相', '摆', '姿势', '盘腿', '翘腿', '支撑', '俯身', '弯腰', '背手', '双手', '半跪', '丁字步', '走秀', '谢幕'],
  },
]
const MOTION_FALLBACK = { key: 'other', label: '其他' }

/** 主名（括号前的部分）先判：括号里是这条动作的细分描述，命中的动词通常不代表类别 */
function classifyMotion(name: string): { key: string; label: string } {
  const stem = name.split('（')[0]!
  for (const haystack of [stem, name]) {
    for (const g of MOTION_GROUPS) {
      for (const w of g.words) {
        if (haystack.includes(w)) return { key: g.key, label: g.label }
      }
    }
  }
  return MOTION_FALLBACK
}

function argValue(flag: string): string | null {
  const argv = process.argv.slice(2)
  const i = argv.indexOf(flag)
  if (i < 0) return null
  return argv[i + 1] ?? null
}

/** 元数据里同一语义在角色/动作/物体三套表里键名不同，按候选键顺序取第一个非空串 */
function pickStr(raw: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = raw[k]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return ''
}

function pickNum(raw: Record<string, unknown>, keys: string[]): number | null {
  for (const k of keys) {
    const v = raw[k]
    if (typeof v === 'number' && Number.isFinite(v)) return v
    if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) return Number(v)
  }
  return null
}

function readMeta(dir: string): Record<string, unknown> {
  const p = join(dir, '模型数据.json')
  if (!existsSync(p)) throw new Error(`缺少元数据：${p}`)
  const parsed = JSON.parse(readFileSync(p, 'utf8')) as unknown
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`元数据不是对象：${p}`)
  return parsed as Record<string, unknown>
}

function onlyFile(dir: string, ext: string): string | null {
  const hits = readdirSync(dir).filter((f) => f.toLowerCase().endsWith(ext))
  if (hits.length === 0) return null
  if (hits.length > 1) throw new Error(`${dir} 下有 ${hits.length} 个 ${ext} 文件，形状与预期不符`)
  return join(dir, hits[0]!)
}

const fbxLoader = new FBXLoader()

function parseFbx(abs: string): THREE.Group {
  const buf = readFileSync(abs)
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
  try {
    return fbxLoader.parse(ab, '')
  } catch (e) {
    throw new Error(`FBX 解析失败 ${abs}：${e instanceof Error ? e.message : String(e)}`)
  }
}

/** 角色骨架的骨名集合：动作 clip 的轨道名要落在这张表里，否则重定向后骨骼不动 */
function skeletonBoneNames(group: THREE.Group): Set<string> {
  const names = new Set<string>()
  group.traverse((o) => {
    if ((o as THREE.Bone).isBone) names.add(o.name)
  })
  return names
}

function skinnedBoneCount(group: THREE.Group): number {
  let best = 0
  group.traverse((o) => {
    const skinned = o as THREE.SkinnedMesh
    if (skinned.isSkinnedMesh) best = Math.max(best, new Set(skinned.skeleton.bones.map((b) => b.name)).size)
  })
  return best
}

function bboxHeightM(group: THREE.Group): number {
  const box = new THREE.Box3().setFromObject(group)
  if (box.isEmpty()) return 0
  return (box.max.y - box.min.y) * CM_TO_M
}

/** 动作文件里的有效动画轨道：零轨道的 clip 是 FBX 元数据带出的空壳，不能当动作 */
function motionClips(group: THREE.Group): THREE.AnimationClip[] {
  return (group.animations ?? []).filter((c) => c.tracks.length > 0)
}

function clipDurationSec(clips: THREE.AnimationClip[]): number {
  return clips.reduce((acc, c) => Math.max(acc, c.duration), 0)
}

function clipBoneNames(clips: THREE.AnimationClip[]): Set<string> {
  const names = new Set<string>()
  for (const c of clips) {
    for (const t of c.tracks) {
      const dot = t.name.lastIndexOf('.')
      if (dot > 0) names.add(t.name.slice(0, dot))
    }
  }
  return names
}

function copyInto(srcAbs: string, outAbs: string): number {
  mkdirSync(dirname(outAbs), { recursive: true })
  copyFileSync(srcAbs, outAbs)
  return statSync(outAbs).size
}

function listDirs(root: string): string[] {
  if (!existsSync(root)) throw new Error(`源目录缺失：${root}`)
  return readdirSync(root)
    .map((d) => join(root, d))
    .filter((d) => statSync(d).isDirectory())
    .sort()
}

function orderOf(dirPath: string, raw: Record<string, unknown>): number {
  const fromMeta = pickNum(raw, ['序号', 'panel_order'])
  if (fromMeta != null) return fromMeta
  const m = /^(\d+)/.exec(dirPath.split(/[\\/]/).pop() ?? '')
  return m ? Number(m[1]) : 0
}

function main(): void {
  const srcDir = argValue('--from')
  const outDir = resolve(argValue('--out') ?? DEFAULT_OUT)
  if (!srcDir) {
    console.error('用法：prepare-stage3d-library -- --from <素材源目录> [--out <库目录>]')
    process.exit(1)
  }
  const src = resolve(srcDir)
  if (!existsSync(src)) {
    console.error(`源目录不存在：${src}`)
    process.exit(1)
  }
  const started = Date.now()
  const items: LibItem[] = []
  const skeletonUnion = new Set<string>()
  const failures: string[] = []

  // 角色先过一遍：骨名并集是后续动作「能不能驱动」的参照表
  for (const dir of listDirs(join(src, '角色模型'))) {
    const raw = readMeta(dir)
    const fbx = onlyFile(dir, '.fbx')
    const cover = onlyFile(dir, '.png') ?? onlyFile(dir, '.webp')
    if (!fbx) {
      failures.push(`角色缺 FBX：${dir}`)
      continue
    }
    const base = Number(pickStr(raw, ['序号']) || '0') || items.length + 1
    const id = `char-${String(base).padStart(2, '0')}`
    const group = parseFbx(fbx)
    const bones = skeletonBoneNames(group)
    for (const n of bones) skeletonUnion.add(n)
    const modelRel = `models/${id}.fbx`
    const coverRel = cover ? `covers/${id}${extname(cover).toLowerCase()}` : null
    items.push({
      id,
      kind: 'character',
      order: orderOf(dir, raw),
      name: pickStr(raw, ['name']) || dir.split(/[\\/]/).pop()!,
      nameEn: pickStr(raw, ['name_en', 'name_fallback']),
      desc: pickStr(raw, ['description_fallback', 'description']),
      group: '人偶体型',
      groupKey: 'body',
      model: modelRel,
      cover: coverRel,
      bytes: copyInto(fbx, join(outDir, modelRel)),
      coverBytes: cover ? copyInto(cover, join(outDir, coverRel!)) : null,
      durationSec: null,
      heightM: Math.round(bboxHeightM(group) * 1000) / 1000,
      bones: Math.max(skinnedBoneCount(group), bones.size),
      bonesDriven: null,
      bonesUnbound: null,
    })
  }
  console.log(`角色：${items.length} 具，骨架骨名并集 ${skeletonUnion.size} 个`)

  let motionDone = 0
  for (const dir of listDirs(join(src, '动作模型'))) {
    const raw = readMeta(dir)
    const fbx = onlyFile(dir, '.fbx')
    const cover = onlyFile(dir, '.png') ?? onlyFile(dir, '.webp')
    if (!fbx) {
      failures.push(`动作缺 FBX：${dir}`)
      continue
    }
    const base = Number(pickStr(raw, ['序号']) || '0') || items.length + 1
    const id = `mo-${String(base).padStart(3, '0')}`
    const name = pickStr(raw, ['name']) || dir.split(/[\\/]/).pop()!
    const group = parseFbx(fbx)
    const clips = motionClips(group)
    if (clips.length === 0) failures.push(`动作零有效轨道：${dir}`)
    const driven = clipBoneNames(clips)
    let unbound = 0
    for (const n of driven) if (!skeletonUnion.has(n)) unbound++
    const modelRel = `models/${id}.fbx`
    const coverRel = cover ? `covers/${id}${extname(cover).toLowerCase()}` : null
    const g = classifyMotion(name)
    items.push({
      id,
      kind: 'motion',
      order: orderOf(dir, raw),
      name,
      nameEn: pickStr(raw, ['name_en', 'name_fallback']),
      desc: pickStr(raw, ['description_fallback', 'description']),
      group: g.label,
      groupKey: g.key,
      model: modelRel,
      cover: coverRel,
      bytes: copyInto(fbx, join(outDir, modelRel)),
      coverBytes: cover ? copyInto(cover, join(outDir, coverRel!)) : null,
      durationSec: Math.round(clipDurationSec(clips) * 100) / 100,
      heightM: null,
      bones: driven.size,
      bonesDriven: driven.size - unbound,
      bonesUnbound: unbound,
    })
    motionDone++
    if (motionDone % 150 === 0) console.log(`  动作已处理 ${motionDone} 条（${Math.round((Date.now() - started) / 1000)}s）`)
  }

  for (const [sub, kind, groupFallback] of [
    ['几何体', 'primitive', '几何体'],
    ['简模物体', 'prop', '其他'],
  ] as Array<[string, LibKind, string]>) {
    for (const dir of listDirs(join(src, '物体模型', sub))) {
      const raw = readMeta(dir)
      const cover = onlyFile(dir, '.webp') ?? onlyFile(dir, '.png')
      const slug = pickStr(raw, ['slug'])
      if (!slug) {
        failures.push(`物体缺 slug：${dir}`)
        continue
      }
      const id = `${kind === 'primitive' ? 'prim' : 'prop'}-${slug}`
      const category = pickStr(raw, ['category']) || groupFallback
      items.push({
        id,
        kind,
        order: orderOf(dir, raw),
        name: pickStr(raw, ['name']) || slug,
        nameEn: slug.replace(/_/g, ' '),
        desc: '',
        group: kind === 'primitive' ? '几何体' : category,
        groupKey: kind === 'primitive' ? 'primitive' : pickStr(raw, ['category_slug']) || category,
        model: null,
        cover: cover ? `covers/${id}${extname(cover).toLowerCase()}` : null,
        bytes: null,
        coverBytes: cover ? copyInto(cover, join(outDir, `covers/${id}${extname(cover).toLowerCase()}`)) : null,
        durationSec: null,
        heightM: pickNum(raw, ['default_height_m']),
        bones: null,
        bonesDriven: null,
        bonesUnbound: null,
      })
    }
  }

  if (failures.length > 0) {
    console.error(`素材形状异常 ${failures.length} 处：`)
    for (const f of failures.slice(0, 20)) console.error(`  - ${f}`)
    process.exit(1)
  }

  const groups: Record<string, GroupRow[]> = {}
  for (const kind of ['character', 'motion', 'primitive', 'prop'] as LibKind[]) {
    const rows = new Map<string, GroupRow>()
    for (const it of items) {
      if (it.kind !== kind) continue
      const row = rows.get(it.groupKey) ?? { key: it.groupKey, label: it.group, count: 0 }
      row.count++
      rows.set(it.groupKey, row)
    }
    groups[kind] = [...rows.values()].sort((a, b) => b.count - a.count)
  }

  const byId = new Set<string>()
  for (const it of items) {
    if (byId.has(it.id)) {
      console.error(`id 重复：${it.id}`)
      process.exit(1)
    }
    byId.add(it.id)
  }

  mkdirSync(outDir, { recursive: true })
  const catalog = {
    version: 1,
    preparedAt: new Date().toISOString(),
    sourceDir: src.replace(/\\/g, '/'),
    counts: Object.fromEntries(['character', 'motion', 'primitive', 'prop'].map((k) => [k, items.filter((i) => i.kind === k).length])),
    groups,
    items: items.sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.order - b.order || a.id.localeCompare(b.id))),
  }
  const tmp = join(outDir, 'catalog.json.tmp')
  writeFileSync(tmp, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8')
  rmSync(join(outDir, 'catalog.json'), { force: true })
  copyFileSync(tmp, join(outDir, 'catalog.json'))
  rmSync(tmp, { force: true })

  const totalModelBytes = items.reduce((acc, i) => acc + (i.bytes ?? 0), 0)
  const totalCoverBytes = items.reduce((acc, i) => acc + (i.coverBytes ?? 0), 0)
  const unboundTotal = items.reduce((acc, i) => acc + (i.bonesUnbound ?? 0), 0)
  const durations = items.filter((i) => i.durationSec != null).map((i) => i.durationSec!)
  console.log(`完成：${items.length} 条目 → ${outDir.replace(/\\/g, '/')}`)
  console.log(`  角色 ${groups.character.length ? groups.character[0]!.count : 0} / 动作 ${groups.motion.reduce((a, g) => a + g.count, 0)} / 几何体 ${groups.primitive.reduce((a, g) => a + g.count, 0)} / 简模 ${groups.prop.reduce((a, g) => a + g.count, 0)}`)
  console.log(`  模型 ${Math.round((totalModelBytes / 1024 / 1024) * 10) / 10} MB，封面 ${Math.round((totalCoverBytes / 1024 / 1024) * 10) / 10} MB`)
  console.log(`  动作时长 ${Math.min(...durations).toFixed(2)}–${Math.max(...durations).toFixed(2)}s；未绑定骨数合计 ${unboundTotal}`)
  console.log(`  动作分组：${groups.motion.map((g) => `${g.label} ${g.count}`).join(' / ')}`)
  console.log(`  物体分组：${groups.prop.map((g) => `${g.label} ${g.count}`).join(' / ')}`)
  console.log(`  耗时 ${Math.round((Date.now() - started) / 1000)}s`)
}

main()
