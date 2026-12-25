/**
 * 旧版轻松创作会话（旧 creation-chat 同步链路）入口退场的统一拒绝语。
 * 新对话工作区已接手创作入口；旧会话创建与写接口一律 410 easy_retired，保留读入口供历史产物查看。
 */
import { CreationError } from './contract'

export const OLD_CREATION_RETIRED_CODE = 'easy_retired'

/** 会话创建入口（新会话不再产生旧版会话） */
export const OLD_CREATION_CREATE_RETIRED_MESSAGE =
  '轻松创作批准链已下线，旧版会话创建入口不再受理，请使用智能创作对话工作区；历史产物仍可查看'

/** 旧版会话内容写入口（消息 / 附件引用 / 配乐 / 反向参考包保存等） */
export const OLD_CREATION_WRITE_RETIRED_MESSAGE =
  '轻松创作批准链已下线，旧版会话写入口不再受理，请使用智能创作对话工作区；历史产物仍可查看'

/** 会话侧审阅闸随旧版写入口一起退场：拒绝改由路由层统一发出，句式就是上面那条「写入口」句，本模块不再单独导出。
 *  确认开工与续跑的退场句式仍在 execution.ts 内联声明；执行侧其余入口（所属运行 / 任务级重试 / 派发闸）也各自就近声明，
 *  这些句子都由既有探针按原句钉住，故此处不重复导出。 */

export function retiredOldCreation(message: string): never {
  throw new CreationError(OLD_CREATION_RETIRED_CODE, message, 410)
}
