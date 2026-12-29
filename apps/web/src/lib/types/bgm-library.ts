// 本地曲库（BGM 音乐库）维护页契约，与后端 routes/bgm-library.ts + services/bgm-library-admin.ts 的响应对齐。
// 曲库是磁盘目录 + 同名侧车文件，不是 assets 表行，所以这里没有 id —— 曲目一律按文件名定位。

export type BgmDirSource = 'settings' | 'env' | 'none'

export interface BgmLibraryTrack {
  name: string
  size: number
  modifiedAt: number
  hasSidecar: boolean
  /** 侧车存在但不是合法 JSON：选曲会静默回退文件名提示，页面要把它显形 */
  sidecarInvalid: boolean
  /** null = 探不出正时长（ffprobe 缺席或文件不可解码，两者由 ffprobeAvailable 分辨） */
  durationSec: number | null
  mood: string[]
  style: string[]
  stems: string | null
  bpm: number | null
  desc: string | null
  licenseSource: string | null
  licenseOrderId: string | null
  licenseScope: string | null
  licenseExpires: string | null
  licensed: boolean
}

export interface BgmLibraryStats {
  total: number
  licensed: number
  unlicensed: number
  withMood: number
  withoutMood: number
  undecodable: number
  totalDurationSec: number
}

/** 词表由服务端下发（等于选曲侧真正认的那一套），前端不另抄一份枚举 */
export interface BgmLibraryVocab {
  moods: string[]
  styles: string[]
  stems: string[]
  exts: string[]
}

export interface BgmLibraryList {
  ok: boolean
  dir: string | null
  dirSource: BgmDirSource
  suggestedDir: string
  exists: boolean
  ffprobeAvailable: boolean
  vocab: BgmLibraryVocab
  tracks: BgmLibraryTrack[]
  stats: BgmLibraryStats
}

export interface BgmLicenseInput {
  source?: string | null
  order_id?: string | null
  scope?: string | null
  expires?: string | null
}

/** 侧车保存请求：只带想改的字段，未带的键在服务端原样保留（含人工维护的额外键） */
export interface BgmSidecarBody {
  mood?: string[]
  style?: string[]
  stems?: string | null
  bpm?: number | null
  desc?: string | null
  license?: BgmLicenseInput | null
}

export interface BgmSidecarResult {
  ok: boolean
  name: string
  meta: {
    mood: string[]
    raw_moods: string[]
    style: string[]
    stems: string | null
    bpm: number | null
    desc: string | null
  } | null
  sidecarHash: string
  note: string
}
