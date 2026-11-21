import { registerAction } from '../../../pipeline/action-registry'
import { dialogueSubtitle } from './dialogue-subtitle'

/** 轻松创作专属 action：只被 conversationOnly 模板（easy-dialogue）消费，实现归产品所有，
 *  由组合根经 bootstrap-actions 注册进基座注册表。key 是模板契约的一部分，不得改名。 */
export function registerCreationChatActions(): void {
  registerAction('dialogue_subtitle', dialogueSubtitle)
}
