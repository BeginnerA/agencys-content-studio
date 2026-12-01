import type { Asset } from '../../../db/schema'
import type { AlignPlan } from './align'
import type { Segment } from './segments'

export interface MergeDialogueTiming {
  videoDuration: number
  audioDuration: number
  videoStart: number
  audioStart: number
}

export interface MergeDialogueClip {
  timing: MergeDialogueTiming
  [key: string]: unknown
}

export interface MergeMusicPin {
  configId: number
  configHash: string
  provider: string
  model: string
  unitPrice: number | null
}

export interface MergeApprovedPolicy {
  readonly dialogue: boolean
  readonly estimatedDialogue: boolean
  readonly resolution: string
  readonly strictBgmAssetId: number | null
  readonly musicMode: 'library' | 'generated' | 'off' | null
  readonly musicPin: MergeMusicPin | null
  readonly musicStyle: string
  segments(rows: Asset[]): Segment[]
  dialogueClips(rows: Asset[]): Promise<MergeDialogueClip[]>
  verifyDialogueSubtitle(args: {
    subtitle: Asset | undefined
    srtRelPath: string | null
    voiceCount: number
    subtitleCount: number
    clips: MergeDialogueClip[]
    projectId: number
  }): void
  voicePlan(voices: Asset[]): AlignPlan
  assertSrt(path: string, plan: AlignPlan, voices: Asset[]): void
  assertOutput(path: string): void
  inspectOutput(path: string): void
}

export interface FfmpegMergePolicy {
  approved?: MergeApprovedPolicy
}