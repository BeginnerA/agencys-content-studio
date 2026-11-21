import './pipeline/actions'
import { registerCreationChatActions } from './services/creation-chat/actions'

let done = false

/** 组合根：把基座通用实现与产品专属实现装进同一张注册表。
 *  服务启动、以及任何直接取 action / 对账注册清单的探针都必须先调用它。幂等，重复调用不重复注册。 */
export function bootstrapActions(): void {
  if (done) return
  registerCreationChatActions()
  done = true
}
