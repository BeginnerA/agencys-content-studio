import type { LiveAudioMode } from '../../../services/compose-config'
import { round3 } from './util'
import type { Segment } from './segments'

/**
 * 合成音频策略（唯一判断点）：把「有没有主轨、有没有现场轨（分镜原生音）、谁定时长、BGM 叠在哪」
 * 收敛成一个结论对象，供 args.ts / index.ts 只消费不再各自推导。
 * 适用面只覆盖 run 侧合成（ffmpeg-merge）：画布侧 services/creation/gen/compose-args.ts 另有一套
 * 只混外部 audioPaths 的音频链，不读这里的结论。
 *
 * mode 与时长归属（决定链上哪一路是定长轨）：
 * - dialogue_native：逐镜原声经视频/音频双路 concat 直接占 [outa]，音画同轴由该 concat 保证；
 * - narration：配音 concat 占 [outa]，画面 concat 纯视频，成片长度由视频侧决定（配音 apad 补静）；
 * - live_only：现场轨占 [clipa] 并直接上映射，长度同样由视频侧决定；
 * - live_narration：现场轨与配音 amix(duration=longest) 后 atrim 到含片头尾总长，避免任一路拖尾；
 * - silent：无主轨（BGM 或音效存在时它们自成终混，否则输出不含音频映射）。
 */
export type MergeAudioMode = 'dialogue_native' | 'narration' | 'live_narration' | 'live_only' | 'silent'

/** 主轨在 filter graph 上的标签：配音轨 / 现场轨 / 现场轨与配音混音后的产物 */
export type MergeMainAudioLabel = 'outa' | 'clipa' | 'outa2'

/** 现场轨与 BGM 并存时的叠放位置（over_main = BGM 压在主轨之上） */
export type MergeBgmMix =
  | { mix: 'over_main'; outLabel: 'aout' | 'amain' }
  | { mix: 'standalone' }
  | { mix: 'sfx_only' }

/** 现场轨逐槽取材：可用镜取 [i:a]，不可用镜占等长静音槽（缺静音槽会让后续镜提前，音画错位） */
export type MergeLiveSlot =
  | { source: 'stream'; segIndex: number; durSec: number }
  | { source: 'silence'; durSec: number }

/**
 * 现场轨形态：
 * - montage_all：混剪态 phase-1 归一段必带 a 流且长度已定，全镜直接 concat（不加 volume，保持既有出货面）；
 * - per_shot_ducked：旁白链按需取材——仅 kind==='video'、非循环补齐镜且实测有 a 流才取原声，
 *   其余走静音槽补位，整轨再按固定系数压低（不用 sidechain 压缩滤镜，本机可用性未核）。
 */
export interface MergeLiveTrackSpec {
  shape: 'montage_all' | 'per_shot_ducked'
  slots: MergeLiveSlot[]
  /** null = 不发射 volume 滤镜 */
  volume: number | null
}

export interface MergeAudioPolicy {
  mode: MergeAudioMode
  /** 是否存在主轨（等价于此前散落在合成链各处的「有音频」判定） */
  hasMainAudio: boolean
  /** 是否组装配音逐句轨（对白链的原声不走这条，它由 mode 承载） */
  voiceTrack: boolean
  /** 主轨标签；无主轨 → null */
  mainLabel: MergeMainAudioLabel | null
  /** 现场轨；未请求或无可取材镜 → null */
  live: MergeLiveTrackSpec | null
  /** 现场轨与配音并存 → 二者 amix 产出混音主轨 */
  liveMixesWithMain: boolean
  /** 用户侧是否要求现场轨（要求了却没轨可取时由调用方说明） */
  liveRequested: boolean
  /** BGM 叠放结论；无 BGM → null */
  bgm: MergeBgmMix | null
  /** SFX 终混取哪一路作定长主入料；无主轨且无 BGM → null（SFX 自成终混） */
  sfxMainLabel: MergeMainAudioLabel | 'amain' | 'bgm' | null
  /** 输出组 -map 的音频标签（多画幅 asplit 同源）；无音频 → null */
  outputAudioLabel: string | null
}

/** 旁白链并入现场轨时的固定压低系数（相对配音主轨，1 = 不压低） */
export const LIVE_AUDIO_DUCK_VOLUME = 0.35

export interface MergeAudioPolicyInput {
  segments: Segment[]
  /** 经核验的逐镜原声时序；非空即对白链（长度与镜数一致由本函数校验） */
  nativeAudio: Array<{ videoStart: number; audioStart: number }> | null
  voiceCount: number
  hasAlignPlan: boolean
  xfadeEnabled: boolean
  hasIntro: boolean
  hasOutro: boolean
  strictDelivery: boolean
  /** 混剪态：归一化定长段（自带 a 流） */
  montage: boolean
  /** 混剪保留分镜原声的用户意图 */
  clipAudioRequested: boolean
  /** 旁白链现场轨并入意图（真源在合成配置，默认关闭） */
  liveAudio: LiveAudioMode | undefined
  /**
   * 逐镜是否含音频流（与 segments 同序）：判缺口径与混剪归一化共用——false 才判缺，
   * null/缺项 = 探测不可用，按有流宽容交给链上兜底。未探测（整段缺省）等同于全宽容。
   */
  segHasAudio?: Array<boolean | null>
  hasBgm: boolean
  sfxCount: number
}

/**
 * 解析合成音频策略。对白链的输入合法性一并在此收口：
 * 逐镜原声要求全镜为视频、无配音/对齐/转场/片头尾，否则整条合成中止（不静默改走旁白链）。
 */
export function resolveMergeAudioPolicy(input: MergeAudioPolicyInput): MergeAudioPolicy {
  const { segments, nativeAudio, voiceCount, montage, hasBgm, sfxCount } = input
  if (nativeAudio && (!input.strictDelivery || nativeAudio.length !== segments.length || !segments.length ||
    segments.some((s) => s.kind !== 'video') || voiceCount || input.hasAlignPlan || input.xfadeEnabled || input.hasIntro || input.hasOutro ||
    nativeAudio.some((t) => !Number.isFinite(t.audioStart) || !Number.isFinite(t.videoStart)))) {
    throw new Error('原生对白合成输入不合法，不能混入旁白、转场或片头尾')
  }
  // 现场轨取材范围：混剪态取全部归一镜（归一段必带 a 流）；旁白态只取有原声可依赖的视频镜
  // （图片镜无 a 流，循环补齐镜原声短于画面，实测无 a 流的镜会让整条合成在 graph 初始化即失败）。
  // 混剪态的分镜原声键沿用既有语义，只在混剪态生效；旁白态的并入键只在非混剪态生效。
  const liveRequested = (montage && input.clipAudioRequested === true) || input.liveAudio === 'mix'
  let live: MergeLiveTrackSpec | null = null
  if (liveRequested && !nativeAudio) {
    if (montage) {
      live = { shape: 'montage_all', slots: segments.map((s, i) => ({ source: 'stream', segIndex: i, durSec: s.durSec })), volume: null }
    } else {
      const slots: MergeLiveSlot[] = segments.map((s, i) =>
        s.kind === 'video' && !s.loopFill && input.segHasAudio?.[i] !== false ? { source: 'stream', segIndex: -1, durSec: s.durSec } : { source: 'silence', durSec: s.durSec },
      )
      slots.forEach((slot, i) => {
        if (slot.source === 'stream') slot.segIndex = i
      })
      live = slots.some((slot) => slot.source === 'stream') ? { shape: 'per_shot_ducked', slots, volume: LIVE_AUDIO_DUCK_VOLUME } : null
    }
  }
  const hasLive = live !== null
  const hasVoice = voiceCount > 0 && !nativeAudio
  const liveMixesWithMain = hasLive && hasVoice
  const hasMainAudio = !!nativeAudio || hasVoice || hasLive
  const mainLabel: MergeMainAudioLabel | null = nativeAudio
    ? 'outa'
    : hasLive
      ? liveMixesWithMain
        ? 'outa2'
        : 'clipa'
      : hasVoice
        ? 'outa'
        : null
  const mode: MergeAudioMode = nativeAudio
    ? 'dialogue_native'
    : hasLive && hasVoice
      ? 'live_narration'
      : hasLive
        ? 'live_only'
        : hasVoice
          ? 'narration'
          : 'silent'
  const bgm: MergeBgmMix | null = hasBgm
    ? hasMainAudio
      ? { mix: 'over_main', outLabel: sfxCount > 0 ? 'amain' : 'aout' }
      : sfxCount > 0
        ? { mix: 'sfx_only' }
        : { mix: 'standalone' }
    : null
  const sfxMainLabel: MergeAudioPolicy['sfxMainLabel'] = hasMainAudio ? (hasBgm ? 'amain' : mainLabel) : hasBgm ? 'bgm' : null
  const outputAudioLabel = hasBgm || sfxCount > 0 ? 'aout' : mainLabel
  return {
    mode,
    hasMainAudio,
    voiceTrack: hasVoice,
    mainLabel,
    live,
    liveMixesWithMain,
    liveRequested,
    bgm,
    sfxMainLabel,
    outputAudioLabel,
  }
}

/** 现场轨链（含与配音的并存混音）；返回按 graph 顺序排列的 filter 片段，标签 [clipa]/[outa2] 在此定名 */
export function buildMergeLiveTrackFilters(policy: MergeAudioPolicy, ctx: { introDelay: string; totalAllStr: string }): string[] {
  const spec = policy.live
  if (!spec) return []
  const parts: string[] = []
  const tags: string[] = []
  if (spec.shape === 'montage_all') {
    for (const slot of spec.slots) if (slot.source === 'stream') tags.push(`[${slot.segIndex}:a]`)
  } else {
    // 逐镜裁到自身镜长再补静音，保证静音槽与取材槽首尾相接；镜内原声长于画面由 atrim 收敛
    let silenceIdx = 0
    for (const slot of spec.slots) {
      const d = String(round3(slot.durSec))
      if (slot.source === 'silence') {
        tags.push(`[livez${silenceIdx}]`)
        parts.push(`anullsrc=r=44100:cl=stereo:d=${d},aformat=sample_fmts=fltp:channel_layouts=stereo[livez${silenceIdx}]`)
        silenceIdx++
      } else {
        tags.push(`[live${slot.segIndex}]`)
        parts.push(`[${slot.segIndex}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_dur=${d},atrim=duration=${d}[live${slot.segIndex}]`)
      }
    }
  }
  const volume = spec.volume === null ? '' : `,volume=${spec.volume}`
  parts.push(`${tags.join('')}concat=n=${tags.length}:v=0:a=1${volume}${ctx.introDelay},apad=whole_dur=${ctx.totalAllStr}[clipa]`)
  if (policy.liveMixesWithMain) {
    parts.push(`[clipa][outa]amix=inputs=2:duration=longest:normalize=0,atrim=0:${ctx.totalAllStr}[outa2]`)
  }
  return parts
}
