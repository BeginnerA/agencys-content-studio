import { registerAction, registerChainAction } from '../../../pipeline/action-registry'
import { registerRunSettingsResolver } from '../../../pipeline/run-settings'
import { frozenSettings } from '../recipe'
import { strictTts } from './strict-tts'
import { strictSubtitle } from './strict-subtitle'
import { dialogueSubtitle } from './dialogue-subtitle'
import { creationImage } from './creation-image'
import { creationVideo } from './creation-video'
import { creationMerge } from './creation-merge'

/** 轻松创作专属 action：按显式运行链分派，由组合根经 bootstrap-actions 注册进基座注册表。
 *  key 是模板契约的一部分，不得改名。 */
export function registerCreationChatActions(): void {
  registerAction('dialogue_subtitle', dialogueSubtitle)
  registerChainAction('tts', 'easy', strictTts)
  registerChainAction('subtitle', 'easy', strictSubtitle)
  registerChainAction('ai_image', 'easy', creationImage)
  registerChainAction('ai_video', 'easy', creationVideo)
  registerChainAction('ffmpeg_merge', 'easy', creationMerge)
  registerRunSettingsResolver('easy', frozenSettings)
}
