/**
 * 3D 导演台预设物体的程序化建模：几何体 13 种 + 简模道具 71 种，按即梦简模口径用基本体拼出。
 *
 * 上游抓取件只给了物体清单（slug、中文名、默认高度、封面），没有一份网格正文——即梦的简模本就是
 * 编辑器里用基本体拼出来、再按参数调尺寸的，所以这里按同名同形重写一遍，封面只作对照不做纹理。
 *
 * 尺寸一律按默认高度的真实米数落定（源目录的 default_height_m），落点锁在 Y=0 地面：
 * 需要更大/更小用舞台的缩放，不再重复一套参数层——参数一旦进文档，每个道具都得维护一份可编辑字段表。
 *
 * 色调 base 跟随角色实例的 color（同一款椅子在不同舞台里可以染成不同颜色），其余色调是部件本色。
 */
import * as THREE from 'three'

type Tone =
  | 'base'
  | 'dark'
  | 'metal'
  | 'glass'
  | 'wood'
  | 'kraft'
  | 'fabric'
  | 'rubber'
  | 'stone'
  | 'foliage'
  | 'flower'
  | 'light'

interface Part {
  /** b=立方 s=球 c=圆柱(顶半径,底半径,高) k=圆锥 t=圆环(主半径,管半径) */
  g: 'b' | 's' | 'c' | 'k' | 't'
  s: number[]
  p: [number, number, number]
  rot?: [number, number, number]
  t?: Tone
}

const TONE_COLORS: Record<Tone, string> = {
  base: '#8b5cf6',
  dark: '#3a4150',
  metal: '#9aa4b2',
  glass: '#2b3648',
  wood: '#a8794f',
  kraft: '#c79a63',
  fabric: '#6b7688',
  rubber: '#22262e',
  stone: '#8d8f94',
  foliage: '#4a7c52',
  flower: '#d8709b',
  light: '#e6e9ef',
}

const TONE_ROUGH: Record<Tone, number> = {
  base: 0.7,
  dark: 0.6,
  metal: 0.35,
  glass: 0.15,
  wood: 0.75,
  kraft: 0.85,
  fabric: 0.9,
  rubber: 0.95,
  stone: 0.85,
  foliage: 0.8,
  flower: 0.75,
  light: 0.5,
}

const b = (
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  t?: Tone,
  rot?: [number, number, number],
): Part => ({ g: 'b', s: [w, h, d], p: [x, y, z], t, rot })
const c = (
  rt: number,
  rb: number,
  h: number,
  x: number,
  y: number,
  z: number,
  t?: Tone,
  rot?: [number, number, number],
): Part => ({ g: 'c', s: [rt, rb, h], p: [x, y, z], t, rot })
const sp = (r: number, x: number, y: number, z: number, t?: Tone): Part => ({
  g: 's',
  s: [r],
  p: [x, y, z],
  t,
})
const k = (
  r: number,
  h: number,
  x: number,
  y: number,
  z: number,
  t?: Tone,
): Part => ({
  g: 'k',
  s: [r, h],
  p: [x, y, z],
  t,
})
const t = (
  r: number,
  tube: number,
  x: number,
  y: number,
  z: number,
  tone?: Tone,
  rot?: [number, number, number],
): Part => ({ g: 't', s: [r, tube], p: [x, y, z], t: tone, rot })

/** 立着的轮子：圆环默认躺在 XY 平面，正好绕 X 方向滚动 */
const wheel = (
  r: number,
  tube: number,
  x: number,
  y: number,
  z: number,
): Part => t(r, tube, x, y, z, 'rubber')

/** 横放的轴（车轴、把手）：圆柱轴向从 Y 转到 X */
const axle = (
  r: number,
  len: number,
  x: number,
  y: number,
  z: number,
  tone: Tone = 'metal',
): Part => c(r, r, len, x, y, z, tone, [0, 0, Math.PI / 2])

const FOUR_LEG = (w: number, h: number, d: number, t0: Tone): Part[] => [
  b(w, h, d, -0.18, h / 2, -0.18, t0),
  b(w, h, d, 0.18, h / 2, -0.18, t0),
  b(w, h, d, -0.18, h / 2, 0.18, t0),
  b(w, h, d, 0.18, h / 2, 0.18, t0),
]

/** 几何体：与即梦几何体面板同序同形，基准 1m 见方 */
const PRIMITIVES: Record<string, Part[]> = {
  cube: [b(1, 1, 1, 0, 0.5, 0)],
  cuboid: [b(1.6, 0.8, 1, 0, 0.4, 0)],
  sphere: [sp(0.5, 0, 0.5, 0)],
  cylinder: [c(0.5, 0.5, 1, 0, 0.5, 0)],
  cone: [k(0.5, 1, 0, 0.5, 0)],
  pyramid: [
    {
      g: 'k',
      s: [0.7, 1, 4],
      p: [0, 0.5, 0],
      t: 'base',
      rot: [0, Math.PI / 4, 0],
    },
  ],
  torus: [t(0.42, 0.16, 0, 0.16, 0, 'base', [-Math.PI / 2, 0, 0])],
  plane: [b(1.8, 0.03, 1.8, 0, 0.015, 0)],
  capsule: [
    c(0.3, 0.3, 0.6, 0, 0.6, 0),
    sp(0.3, 0, 0.9, 0),
    sp(0.3, 0, 0.3, 0),
  ],
  disc: [c(0.6, 0.6, 0.06, 0, 0.03, 0)],
  // 半圆弧：环面躺倒在 XY 平面取上半圈，作为拱形路径件
  semicircle_arc: [
    { g: 't', s: [0.6, 0.05, Math.PI], p: [0, 0.05, 0], t: 'base' },
  ],
  // 半圆柱：轴向转 X 后取 +Y 那半圈，切面正好压在地面上
  half_cylinder: [
    {
      g: 'c',
      s: [0.5, 0.5, 1.4, 20, 0, Math.PI],
      p: [0, 0, 0],
      t: 'base',
      rot: [0, 0, Math.PI / 2],
    },
  ],
  simple_human: [
    b(0.42, 0.62, 0.24, 0, 1.16, 0),
    sp(0.15, 0, 1.6, 0),
    b(0.12, 0.56, 0.12, -0.29, 1.14, 0),
    b(0.12, 0.56, 0.12, 0.29, 1.14, 0),
    b(0.15, 0.78, 0.15, -0.12, 0.39, 0),
    b(0.15, 0.78, 0.15, 0.12, 0.39, 0),
  ],
}

/**
 * 简模道具：键是 catalog 里 prim-/prop- 之后的 slug。
 * 每款给出人一眼认得出的剪影即可——即梦的简模同样是拼块级，不做曲面细节。
 */
const PROPS: Record<string, Part[]> = {
  // —— 家具
  chair: [
    b(0.45, 0.06, 0.45, 0, 0.45, 0, 'wood'),
    b(0.45, 0.45, 0.06, 0, 0.68, -0.2, 'wood'),
    ...FOUR_LEG(0.05, 0.45, 0.05, 'wood'),
  ],
  round_stool: [
    c(0.2, 0.2, 0.06, 0, 0.45, 0, 'wood'),
    c(0.04, 0.04, 0.38, 0, 0.24, 0, 'metal'),
    c(0.17, 0.17, 0.04, 0, 0.02, 0, 'metal'),
  ],
  armchair: [
    b(0.9, 0.34, 0.85, 0, 0.28, 0, 'fabric'),
    b(0.9, 0.52, 0.18, 0, 0.62, -0.34, 'fabric'),
    b(0.14, 0.26, 0.8, -0.38, 0.5, 0, 'fabric'),
    b(0.14, 0.26, 0.8, 0.38, 0.5, 0, 'fabric'),
  ],
  sofa: [
    b(2.0, 0.34, 0.9, 0, 0.28, 0, 'fabric'),
    b(2.0, 0.52, 0.2, 0, 0.62, -0.35, 'fabric'),
    b(0.2, 0.32, 0.9, -0.9, 0.5, 0, 'fabric'),
    b(0.2, 0.32, 0.9, 0.9, 0.5, 0, 'fabric'),
    b(0.76, 0.14, 0.62, -0.34, 0.5, 0.04, 'light'),
    b(0.76, 0.14, 0.62, 0.34, 0.5, 0.04, 'light'),
  ],
  square_table: [
    b(0.92, 0.06, 0.92, 0, 0.72, 0, 'wood'),
    ...legSet(0.38, 0.69, 0.07, 0.38, 'wood'),
  ],
  long_table: [
    b(1.8, 0.06, 0.82, 0, 0.72, 0, 'wood'),
    ...legSet(0.78, 0.69, 0.08, 0.32, 'wood'),
  ],
  round_table: [
    c(0.6, 0.6, 0.06, 0, 0.72, 0, 'wood'),
    c(0.07, 0.07, 0.66, 0, 0.36, 0, 'metal'),
    c(0.34, 0.36, 0.06, 0, 0.03, 0, 'metal'),
  ],
  bed: [
    b(1.6, 0.3, 2.1, 0, 0.2, 0, 'wood'),
    b(1.5, 0.24, 2.0, 0, 0.47, 0, 'light'),
    b(1.6, 0.55, 0.08, 0, 0.55, -1.05, 'wood'),
    b(0.6, 0.14, 0.32, -0.35, 0.66, -0.8, 'fabric'),
    b(0.6, 0.14, 0.32, 0.35, 0.66, -0.8, 'fabric'),
  ],
  bookshelf: [
    b(1.0, 1.8, 0.35, 0, 0.9, 0, 'wood'),
    b(0.9, 0.04, 0.3, 0, 0.5, 0.02, 'light'),
    b(0.9, 0.04, 0.3, 0, 0.98, 0.02, 'light'),
    b(0.9, 0.04, 0.3, 0, 1.46, 0.02, 'light'),
    b(0.3, 0.26, 0.2, -0.22, 0.65, 0.02, 'fabric'),
    b(0.24, 0.3, 0.2, 0.2, 1.15, 0.02, 'flower'),
  ],
  low_cabinet: [
    b(1.1, 0.66, 0.45, 0, 0.36, 0, 'wood'),
    b(1.14, 0.05, 0.49, 0, 0.71, 0, 'stone'),
    b(0.5, 0.5, 0.03, -0.27, 0.36, 0.24, 'base'),
    b(0.5, 0.5, 0.03, 0.27, 0.36, 0.24, 'base'),
  ],
  wardrobe: [
    b(1.2, 2.0, 0.6, 0, 1.0, 0, 'wood'),
    b(0.56, 1.9, 0.03, -0.29, 1.0, 0.31, 'base'),
    b(0.56, 1.9, 0.03, 0.29, 1.0, 0.31, 'base'),
    axle(0.02, 0.16, -0.06, 1.0, 0.34, 'metal'),
  ],
  television: [
    b(0.6, 0.04, 0.28, 0, 0.02, 0, 'dark'),
    b(0.12, 0.24, 0.08, 0, 0.15, 0, 'dark'),
    b(1.2, 0.66, 0.05, 0, 0.6, 0, 'glass'),
  ],
  // 壁挂件：整体抬到常规安装高度，舞台落点仍按地面 Y=0 对齐
  wall_television: [
    b(0.3, 0.2, 0.06, 0, 1.35, -0.06, 'dark'),
    b(1.3, 0.75, 0.06, 0, 1.35, 0, 'glass'),
  ],
  floor_lamp: [
    c(0.18, 0.2, 0.04, 0, 0.02, 0, 'metal'),
    c(0.03, 0.03, 1.3, 0, 0.69, 0, 'metal'),
    c(0.16, 0.24, 0.34, 0, 1.5, 0, 'fabric'),
  ],
  table_lamp: [
    c(0.12, 0.14, 0.06, 0, 0.03, 0, 'metal'),
    c(0.02, 0.02, 0.26, 0, 0.18, 0, 'metal'),
    c(0.1, 0.17, 0.2, 0, 0.42, 0, 'fabric'),
  ],
  rug: [b(2.4, 0.03, 1.6, 0, 0.015, 0, 'fabric')],
  coffee_table: [
    b(1.1, 0.05, 0.62, 0, 0.4, 0, 'wood'),
    b(1.0, 0.04, 0.5, 0, 0.14, 0, 'wood'),
    ...legSet(0.46, 0.38, 0.06, 0.24, 'metal'),
  ],
  side_table: [
    c(0.26, 0.26, 0.05, 0, 0.52, 0, 'wood'),
    c(0.05, 0.05, 0.48, 0, 0.26, 0, 'metal'),
    c(0.2, 0.22, 0.04, 0, 0.02, 0, 'metal'),
  ],

  // —— 建筑
  wall_segment: [
    b(3.0, 2.6, 0.2, 0, 1.3, 0, 'stone'),
    b(3.0, 0.08, 0.26, 0, 2.64, 0, 'light'),
  ],
  column: [
    b(0.64, 0.12, 0.64, 0, 0.06, 0, 'stone'),
    c(0.2, 0.24, 2.5, 0, 1.35, 0, 'stone'),
    b(0.6, 0.14, 0.6, 0, 2.72, 0, 'stone'),
  ],
  stairs: Array.from({ length: 6 }, (_, i) =>
    b(1.4, 0.25, 0.32, 0, 0.125 + i * 0.25, -0.96 + i * 0.32, 'stone'),
  ),
  ramp: [
    b(1.5, 0.1, 2.5, 0, 0.42, 0, 'stone', [Math.atan2(0.8, 2.4) + 0.15, 0, 0]),
    b(0.2, 0.16, 0.4, 0, 0.08, 1.2, 'dark'),
  ],
  platform: [
    b(2.4, 0.3, 2.4, 0, 0.15, 0, 'stone'),
    b(2.5, 0.05, 2.5, 0, 0.32, 0, 'light'),
  ],
  archway: [
    b(0.32, 2.2, 0.32, -1.0, 1.1, 0, 'stone'),
    b(0.32, 2.2, 0.32, 1.0, 1.1, 0, 'stone'),
    b(2.5, 0.4, 0.38, 0, 2.4, 0, 'stone'),
  ],
  door: [
    b(1.1, 2.1, 0.14, 0, 1.05, 0, 'wood'),
    b(0.9, 1.9, 0.05, 0, 1.0, 0.06, 'kraft'),
    axle(0.03, 0.1, 0.32, 1.0, 0.12, 'metal'),
  ],
  fence: [
    b(3.0, 0.08, 0.08, 0, 0.96, 0, 'wood'),
    b(3.0, 0.08, 0.08, 0, 0.56, 0, 'wood'),
    b(0.12, 1.1, 0.12, -1.4, 0.55, 0, 'wood'),
    b(0.12, 1.1, 0.12, 0, 0.55, 0, 'wood'),
    b(0.12, 1.1, 0.12, 1.4, 0.55, 0, 'wood'),
  ],
  ladder: [
    b(0.06, 2.4, 0.06, -0.28, 1.2, 0, 'wood'),
    b(0.06, 2.4, 0.06, 0.28, 1.2, 0, 'wood'),
    ...Array.from({ length: 7 }, (_, i) =>
      b(0.56, 0.05, 0.05, 0, 0.3 + i * 0.32, 0, 'wood'),
    ),
  ],
  statue: [
    b(0.72, 0.7, 0.72, 0, 0.35, 0, 'stone'),
    c(0.2, 0.3, 0.9, 0, 1.15, 0, 'stone'),
    sp(0.18, 0, 1.75, 0, 'stone'),
    b(0.14, 0.62, 0.14, 0.3, 1.32, 0.1, 'stone', [0.4, 0, -0.3]),
  ],
  window: [
    b(1.34, 1.34, 0.14, 0, 1.35, 0, 'wood'),
    b(1.1, 1.1, 0.06, 0, 1.35, 0.05, 'glass'),
    b(1.1, 0.05, 0.08, 0, 1.35, 0.07, 'wood'),
    b(0.05, 1.1, 0.08, 0, 1.35, 0.07, 'wood'),
  ],
  railing: [
    b(3.0, 0.09, 0.12, 0, 1.0, 0, 'metal'),
    b(3.0, 0.05, 0.08, 0, 0.16, 0, 'metal'),
    ...Array.from({ length: 7 }, (_, i) =>
      b(0.05, 0.84, 0.05, -1.35 + i * 0.45, 0.58, 0, 'metal'),
    ),
  ],

  // —— 自然
  small_tree: [
    c(0.12, 0.18, 1.3, 0, 0.65, 0, 'wood'),
    sp(1.1, 0, 2.2, 0, 'foliage'),
    sp(0.7, 0.6, 1.9, 0.3, 'foliage'),
  ],
  large_tree: [
    c(0.26, 0.46, 2.7, 0, 1.35, 0, 'wood'),
    sp(2.0, 0, 4.7, 0, 'foliage'),
    sp(1.4, 1.5, 4.1, 0.4, 'foliage'),
    sp(1.2, -1.2, 4.4, -0.7, 'foliage'),
  ],
  rock: [
    sp(0.55, 0, 0.42, 0, 'stone'),
    sp(0.32, 0.5, 0.24, 0.3, 'stone'),
    sp(0.24, -0.45, 0.18, -0.25, 'stone'),
  ],
  bush: [
    sp(0.5, 0, 0.45, 0, 'foliage'),
    sp(0.34, 0.5, 0.32, 0.15, 'foliage'),
    sp(0.3, -0.42, 0.28, -0.2, 'foliage'),
  ],
  potted_plant: [
    c(0.22, 0.28, 0.36, 0, 0.18, 0, 'kraft'),
    soil(0, 0.38, 0),
    c(0.02, 0.02, 0.5, 0, 0.6, 0, 'foliage'),
    sp(0.3, 0, 0.95, 0, 'foliage'),
    sp(0.2, 0.26, 0.82, 0.12, 'foliage'),
  ],
  stump: [c(0.34, 0.4, 0.6, 0, 0.3, 0, 'wood')],
  flower_bed: [
    b(1.7, 0.42, 1.7, 0, 0.21, 0, 'wood'),
    b(1.5, 0.1, 1.5, 0, 0.44, 0, 'dark'),
    sp(0.12, -0.4, 0.55, -0.35, 'flower'),
    sp(0.12, 0.42, 0.55, 0.3, 'flower'),
    sp(0.1, 0.1, 0.53, -0.45, 'foliage'),
  ],

  // —— 街道
  sedan: [
    b(1.85, 0.5, 4.3, 0, 0.62, 0),
    b(1.66, 0.46, 2.0, 0, 1.06, -0.2, 'glass'),
    b(1.88, 0.16, 4.1, 0, 0.4, 0, 'dark'),
    ...carWheels(0.85, 0.34, 1.35),
  ],
  truck: [
    b(2.3, 1.4, 1.6, 0, 1.15, 1.3),
    b(2.05, 0.55, 0.1, 0, 1.62, 2.1, 'glass'),
    b(2.3, 1.0, 3.2, 0, 0.95, -1.2, 'dark'),
    ...carWheels(1.05, 0.5, 1.5),
  ],
  bicycle: [
    wheel(0.34, 0.04, 0, 0.34, 0.6),
    wheel(0.34, 0.04, 0, 0.34, -0.6),
    b(0.05, 0.05, 1.0, 0, 0.8, 0, 'metal', [0.35, 0, 0]),
    b(0.05, 0.62, 0.05, 0, 0.62, 0.55, 'metal'),
    b(0.05, 0.6, 0.05, 0, 0.6, -0.5, 'metal', [0.2, 0, 0]),
    b(0.5, 0.05, 0.05, 0, 0.95, -0.62, 'metal'),
    b(0.24, 0.06, 0.14, 0, 0.96, 0.18, 'dark'),
  ],
  motorcycle: [
    wheel(0.32, 0.1, 0, 0.32, 0.62),
    wheel(0.32, 0.1, 0, 0.32, -0.62),
    b(0.46, 0.34, 0.9, 0, 0.78, 0.05),
    b(0.4, 0.14, 0.66, 0, 0.88, -0.5, 'dark'),
    axle(0.04, 0.62, 0, 0.72, 0.55, 'metal'),
    b(0.6, 0.05, 0.05, 0, 1.05, 0.6, 'metal'),
    b(0.06, 0.66, 0.06, 0.16, 0.72, 0.55, 'metal'),
    b(0.06, 0.66, 0.06, -0.16, 0.72, 0.55, 'metal'),
  ],
  street_lamp: [
    c(0.08, 0.14, 0.06, 0, 0.03, 0, 'metal'),
    c(0.06, 0.08, 3.5, 0, 1.78, 0, 'metal'),
    b(0.7, 0.09, 0.09, 0.32, 3.52, 0, 'metal'),
    b(0.5, 0.16, 0.3, 0.6, 3.44, 0, 'light'),
  ],
  bench: [
    b(1.8, 0.08, 0.46, 0, 0.45, 0, 'wood'),
    b(1.8, 0.42, 0.08, 0, 0.7, -0.2, 'wood'),
    b(0.1, 0.45, 0.42, -0.78, 0.22, 0, 'metal'),
    b(0.1, 0.45, 0.42, 0.78, 0.22, 0, 'metal'),
  ],
  trash_bin: [
    c(0.28, 0.32, 0.85, 0, 0.43, 0, 'metal'),
    c(0.33, 0.33, 0.07, 0, 0.89, 0, 'dark'),
  ],
  traffic_cone: [
    c(0.19, 0.19, 0.04, 0, 0.02, 0, 'dark'),
    k(0.17, 0.62, 0, 0.35, 0),
    c(0.12, 0.13, 0.08, 0, 0.42, 0, 'light'),
  ],
  water_barrier: [
    b(2.0, 0.86, 0.5, 0, 0.48, 0),
    b(2.0, 0.12, 0.22, 0, 0.96, 0, 'light'),
    b(0.5, 0.12, 0.8, -0.65, 0.06, 0, 'dark'),
    b(0.5, 0.12, 0.8, 0.65, 0.06, 0, 'dark'),
  ],
  road_sign: [
    c(0.05, 0.05, 2.1, 0, 1.05, 0, 'metal'),
    b(0.82, 0.82, 0.07, 0, 2.1, 0),
    b(0.62, 0.62, 0.03, 0, 2.1, 0.05, 'light'),
  ],
  fire_hydrant: [
    c(0.26, 0.28, 0.08, 0, 0.04, 0, 'metal'),
    c(0.17, 0.19, 0.6, 0, 0.38, 0),
    sp(0.16, 0, 0.72, 0),
    axle(0.07, 0.16, 0, 0.5, 0.18, 'metal'),
    axle(0.07, 0.16, 0, 0.5, -0.18, 'metal'),
  ],
  oil_drum: [
    c(0.3, 0.3, 0.9, 0, 0.45, 0),
    c(0.32, 0.32, 0.06, 0, 0.26, 0, 'dark'),
    c(0.32, 0.32, 0.06, 0, 0.64, 0, 'dark'),
  ],
  crate: [
    b(0.7, 0.65, 0.7, 0, 0.325, 0, 'wood'),
    b(0.74, 0.09, 0.74, 0, 0.16, 0, 'kraft'),
    b(0.74, 0.09, 0.74, 0, 0.5, 0, 'kraft'),
  ],

  // —— 厨房
  refrigerator: [
    b(0.75, 1.85, 0.75, 0, 0.925, 0, 'metal'),
    b(0.71, 0.04, 0.03, 0, 1.16, 0.38, 'dark'),
    axle(0.02, 0.44, 0.26, 0.9, 0.4, 'dark'),
    axle(0.02, 0.44, 0.26, 1.5, 0.4, 'dark'),
  ],
  stove: [
    b(0.75, 0.85, 0.65, 0, 0.425, 0, 'metal'),
    b(0.79, 0.05, 0.69, 0, 0.88, 0, 'dark'),
    c(0.09, 0.09, 0.03, -0.18, 0.92, -0.14, 'light'),
    c(0.09, 0.09, 0.03, 0.18, 0.92, -0.14, 'light'),
    c(0.07, 0.07, 0.03, -0.18, 0.92, 0.16, 'light'),
    c(0.07, 0.07, 0.03, 0.18, 0.92, 0.16, 'light'),
  ],
  kitchen_sink: [
    b(1.0, 0.85, 0.6, 0, 0.425, 0, 'wood'),
    b(1.1, 0.05, 0.66, 0, 0.88, 0, 'stone'),
    b(0.62, 0.16, 0.42, 0, 0.95, 0, 'metal'),
    c(0.03, 0.03, 0.32, 0, 1.06, -0.22, 'metal'),
    b(0.04, 0.04, 0.24, 0, 1.21, -0.11, 'metal'),
  ],
  kitchen_counter: [
    b(1.8, 0.85, 0.62, 0, 0.425, 0, 'wood'),
    b(1.9, 0.07, 0.7, 0, 0.88, 0, 'stone'),
  ],
  kitchen_island: [
    b(1.6, 0.86, 0.9, 0, 0.43, 0, 'wood'),
    b(1.8, 0.08, 1.0, 0, 0.9, 0, 'stone'),
    b(1.5, 0.04, 0.06, 0, 0.72, 0.46, 'metal'),
  ],
  microwave: [
    b(0.62, 0.32, 0.46, 0, 0.16, 0, 'metal'),
    b(0.42, 0.24, 0.03, -0.08, 0.16, 0.24, 'glass'),
    b(0.12, 0.24, 0.03, 0.22, 0.16, 0.24, 'dark'),
  ],
  wall_cabinet: [
    b(1.2, 0.7, 0.36, 0, 1.65, 0, 'wood'),
    b(0.55, 0.62, 0.04, -0.29, 1.65, 0.19, 'base'),
    b(0.55, 0.62, 0.04, 0.29, 1.65, 0.19, 'base'),
  ],

  // —— 卫浴
  toilet: [
    c(0.2, 0.24, 0.42, 0, 0.21, 0.05, 'light'),
    b(0.44, 0.06, 0.56, 0, 0.43, 0.04, 'light'),
    b(0.46, 0.52, 0.24, 0, 0.52, -0.34, 'light'),
  ],
  washbasin: [
    c(0.16, 0.2, 0.7, 0, 0.35, 0, 'light'),
    c(0.28, 0.24, 0.16, 0, 0.78, 0, 'light'),
    c(0.03, 0.03, 0.2, 0, 0.92, -0.12, 'metal'),
  ],
  bathtub: [
    b(0.88, 0.55, 1.8, 0, 0.275, 0, 'light'),
    b(0.72, 0.42, 1.62, 0, 0.38, 0, 'dark'),
  ],
  shower: [
    b(1.15, 0.1, 1.15, 0, 0.05, 0, 'light'),
    b(1.15, 1.95, 0.04, 0, 1.05, -0.55, 'glass'),
    b(0.04, 1.95, 1.15, -0.55, 1.05, 0, 'glass'),
    c(0.03, 0.03, 1.9, 0.42, 1.0, 0.42, 'metal'),
    c(0.13, 0.13, 0.05, 0.42, 1.98, 0.42, 'metal'),
  ],
  washing_machine: [
    b(0.7, 0.9, 0.65, 0, 0.45, 0, 'light'),
    t(0.2, 0.05, 0, 0.46, 0.34, 'metal'),
    c(0.19, 0.19, 0.03, 0, 0.46, 0.33, 'glass', [Math.PI / 2, 0, 0]),
    b(0.62, 0.08, 0.03, 0, 0.83, 0.33, 'dark'),
  ],

  // —— 日用
  cardboard_box: [
    b(0.56, 0.5, 0.56, 0, 0.25, 0, 'kraft'),
    b(0.56, 0.04, 0.28, 0, 0.52, -0.14, 'kraft'),
    b(0.56, 0.04, 0.28, 0, 0.52, 0.14, 'kraft'),
  ],
  suitcase: [
    b(0.56, 0.7, 0.26, 0, 0.37, 0),
    b(0.52, 0.03, 0.28, 0, 0.4, 0, 'dark'),
    b(0.24, 0.06, 0.05, 0, 0.75, 0, 'metal'),
  ],
  mug: [
    c(0.042, 0.038, 0.095, 0, 0.048, 0, 'base'),
    t(0.03, 0.008, 0.055, 0.05, 0, 'base'),
  ],
  mirror: [
    b(0.52, 0.04, 0.32, 0, 0.02, 0, 'metal'),
    c(0.02, 0.02, 0.4, 0, 0.22, 0, 'metal'),
    b(0.6, 0.86, 0.05, 0, 0.86, 0, 'metal'),
    b(0.52, 0.78, 0.03, 0, 0.86, 0.03, 'glass'),
  ],
  pendant_lamp: [
    c(0.01, 0.01, 0.55, 0, 1.18, 0, 'dark'),
    c(0.06, 0.3, 0.3, 0, 0.76, 0, 'metal'),
    sp(0.07, 0, 0.62, 0, 'light'),
  ],
  ceiling_fan: [
    c(0.03, 0.03, 0.28, 0, 1.09, 0, 'metal'),
    c(0.13, 0.13, 0.14, 0, 0.9, 0, 'metal'),
    b(0.72, 0.03, 0.2, 0.46, 0.88, 0, 'wood'),
    b(0.72, 0.03, 0.2, -0.46, 0.88, 0, 'wood'),
    b(0.2, 0.03, 0.72, 0, 0.88, 0.46, 'wood'),
    b(0.2, 0.03, 0.72, 0, 0.88, -0.46, 'wood'),
  ],

  // —— 办公
  desk: [
    b(1.42, 0.06, 0.72, 0, 0.72, 0, 'wood'),
    b(0.08, 0.69, 0.08, -0.62, 0.345, -0.28, 'metal'),
    b(0.08, 0.69, 0.08, -0.62, 0.345, 0.28, 'metal'),
    b(0.08, 0.69, 0.08, 0.62, 0.345, -0.28, 'metal'),
    b(0.44, 0.44, 0.6, 0.42, 0.5, 0, 'wood'),
  ],
  monitor: [
    b(0.3, 0.03, 0.2, 0, 0.02, 0, 'metal'),
    b(0.08, 0.2, 0.05, 0, 0.12, 0, 'metal'),
    b(0.62, 0.37, 0.04, 0, 0.42, 0, 'dark'),
    b(0.58, 0.33, 0.02, 0, 0.42, 0.03, 'glass'),
  ],
  laptop: [
    b(0.35, 0.016, 0.25, 0, 0.01, 0, 'metal'),
    b(0.3, 0.004, 0.17, 0, 0.02, 0.02, 'dark'),
    b(0.35, 0.23, 0.014, 0, 0.12, -0.12, 'metal', [-0.24, 0, 0]),
    b(0.31, 0.19, 0.006, 0, 0.125, -0.112, 'glass', [-0.24, 0, 0]),
  ],
}

/** 桌类四腿：腿距与腿高由调用方给，避免每款重抄四条 */
function legSet(
  spreadX: number,
  h: number,
  thick: number,
  spreadZ: number,
  tone: Tone,
): Part[] {
  return [
    b(thick, h, thick, -spreadX, h / 2, -spreadZ, tone),
    b(thick, h, thick, spreadX, h / 2, -spreadZ, tone),
    b(thick, h, thick, -spreadX, h / 2, spreadZ, tone),
    b(thick, h, thick, spreadX, h / 2, spreadZ, tone),
  ]
}

/** 车辆四轮：x=轮距半宽，r=轮半径，z=轴距半长 */
function carWheels(x: number, r: number, z: number): Part[] {
  const flat = Math.PI / 2
  return [
    c(r, r, 0.22, -x, r, z, 'rubber', [0, 0, flat]),
    c(r, r, 0.22, x, r, z, 'rubber', [0, 0, flat]),
    c(r, r, 0.22, -x, r, -z, 'rubber', [0, 0, flat]),
    c(r, r, 0.22, x, r, -z, 'rubber', [0, 0, flat]),
  ]
}

/** 花盆里的土面（比盆口略小的一薄片） */
function soil(x: number, y: number, z: number): Part {
  return c(0.2, 0.2, 0.04, x, y, z, 'dark')
}

/** catalog id 形如 prim-cube / prop-chair，取尾段作为配方键 */
function slugOf(ref: string): string {
  const i = ref.indexOf('-')
  return i >= 0 ? ref.slice(i + 1) : ref
}

export interface Stage3dObjectBuild {
  group: THREE.Group
  /** 配方里被染成实例色的材质，改色时只动这些、不重建网格 */
  tinted: THREE.MeshStandardMaterial[]
}

function materialFor(
  tone: Tone | undefined,
  color: string,
  out: THREE.MeshStandardMaterial[],
  tinted: THREE.MeshStandardMaterial[],
): THREE.MeshStandardMaterial {
  const key = tone ?? 'base'
  let mat = out.find((m) => m.userData['tone'] === key)
  if (!mat) {
    mat = new THREE.MeshStandardMaterial({
      color: key === 'base' ? color : TONE_COLORS[key],
      roughness: TONE_ROUGH[key],
      metalness: key === 'metal' ? 0.55 : key === 'glass' ? 0.2 : 0.05,
    })
    if (key === 'glass') {
      mat.transparent = true
      mat.opacity = 0.55
    }
    mat.userData['tone'] = key
    out.push(mat)
    if (key === 'base') tinted.push(mat)
  }
  return mat
}

function geometryFor(part: Part): THREE.BufferGeometry | null {
  switch (part.g) {
    case 'b':
      return new THREE.BoxGeometry(part.s[0]!, part.s[1]!, part.s[2]!)
    case 's':
      return new THREE.SphereGeometry(part.s[0]!, 24, 18)
    // 圆柱第六参给扇形角（半圆柱），默认整圈
    case 'c': {
      const seg = part.s[3] ?? 24
      const theta = part.s[5] ?? Math.PI * 2
      if (theta < Math.PI * 2) {
        return new THREE.CylinderGeometry(
          part.s[0]!,
          part.s[1]!,
          part.s[2]!,
          seg,
          1,
          false,
          part.s[4] ?? 0,
          theta,
        )
      }
      return new THREE.CylinderGeometry(part.s[0]!, part.s[1]!, part.s[2]!, seg)
    }
    case 'k':
      return new THREE.ConeGeometry(part.s[0]!, part.s[1]!, part.s[2] ?? 24)
    case 't':
      return new THREE.TorusGeometry(
        part.s[0]!,
        part.s[1]!,
        12,
        28,
        part.s[2] ?? Math.PI * 2,
      )
    default:
      return null
  }
}

/** 按配方拼出物体；几何按部件各自新建（同规格部件不共享几何，交给引擎的 disposeObject 逐件释放） */
function buildFromParts(parts: Part[], color: string): Stage3dObjectBuild {
  const group = new THREE.Group()
  const mats: THREE.MeshStandardMaterial[] = []
  const tinted: THREE.MeshStandardMaterial[] = []
  for (const part of parts) {
    const geo = geometryFor(part)
    if (!geo) continue
    const mesh = new THREE.Mesh(geo, materialFor(part.t, color, mats, tinted))
    mesh.position.set(part.p[0], part.p[1], part.p[2])
    if (part.rot) mesh.rotation.set(part.rot[0], part.rot[1], part.rot[2])
    mesh.castShadow = true
    mesh.receiveShadow = true
    group.add(mesh)
  }
  return { group, tinted }
}

/** 物体类条目 id 是否有配方（无配方的 id 由调用方退回占位盒，绝不静默空物件） */
export function hasStage3dObjectRecipe(
  kind: 'primitive' | 'prop',
  ref: string,
): boolean {
  const slug = slugOf(ref)
  return kind === 'primitive' ? !!PRIMITIVES[slug] : !!PROPS[slug]
}

export function buildStage3dObject(
  kind: 'primitive' | 'prop',
  ref: string,
  color: string,
): Stage3dObjectBuild | null {
  const slug = slugOf(ref)
  const parts = kind === 'primitive' ? PRIMITIVES[slug] : PROPS[slug]
  if (!parts) return null
  return buildFromParts(parts, color)
}

/** 没有配方的物体兜底：一个 0.6m 见方的占位盒，宁可难看也不要看不见 */
export function buildStage3dFallback(color: string): Stage3dObjectBuild {
  return buildFromParts([b(0.6, 0.6, 0.6, 0, 0.3, 0, 'base')], color)
}

/** 换实例色：只改 base 色调材质，几何与变换一律不动 */
export function tintStage3dObject(
  tinted: THREE.MeshStandardMaterial[],
  color: string,
): void {
  for (const mat of tinted) mat.color.set(color)
}
