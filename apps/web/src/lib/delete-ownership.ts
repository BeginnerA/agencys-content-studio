/**
 * 删除归属护栏的前端二段确认（run / 项目彻底删除 / 批次共用）。
 *
 * 语义：删除先不带归属确认参数；服务端判定该记录不是本界面创建（409 *_not_owned）时，
 * 弹一道针对性的二次危险确认——用户真的要删这条「来历不是本浏览器」的记录才重试放行。
 * 首删即放行（无条件带参）会把护栏变成摆设；拒绝时不弹第二道、只透传服务端长文案
 * 同样失衡，故确认文案由本模块统一给出（不使用内部参数名与错误码术语）。
 */
import { ApiError } from './api/core'
import { confirmDialog } from './confirm'

/** 命中护栏拒绝的错误码后缀（run_not_owned / project_not_owned / batch_not_owned） */
function isNotOwned(e: unknown): e is ApiError {
  return (
    e instanceof ApiError && e.status === 409 && e.code.endsWith('_not_owned')
  )
}

/**
 * 先以未确认形态执行 op；被归属护栏拒绝时弹二次确认，同意则带 confirmed=true 重试。
 * 用户在二次确认里取消 → 抛可读的取消说明（不静默、不复活服务端参数文案）。
 */
export async function deleteWithOwnershipRetry<T>(
  op: (confirmed: boolean) => Promise<T>,
  secondMessage: string,
  secondConfirmText = '仍然删除',
): Promise<T> {
  try {
    return await op(false)
  } catch (e) {
    if (!isNotOwned(e)) throw e
    const ok = await confirmDialog({
      title: '删除二次确认',
      message: secondMessage,
      confirmText: secondConfirmText,
      danger: true,
    })
    if (!ok) {
      throw new ApiError(409, 'delete_cancelled', '已取消：该记录未被删除。')
    }
    return op(true)
  }
}

/** 运行记录被拦下的二次确认文案（面向用户，不含内部术语；须点明「无创建来源标记」这一确认原因） */
export const RUN_FOREIGN_MESSAGE =
  '这条运行记录没有创建来源标记，或标记与当前页面不一致——它可能是历史数据或其它工具建入的。为防止误删，服务端默认拦截彻底删除。确认仍然删除它？删除后运行记录不可恢复，产物素材与成本记录保留。'

/** 批次被拦下的二次确认文案 */
export const BATCH_FOREIGN_MESSAGE =
  '这个批次里有运行记录没有创建来源标记，或标记与当前页面不一致（可能是历史数据或其它工具建入）。为防止误删，服务端默认拦截整批删除。确认仍然删除整个批次？删除后不可恢复，产物素材与成本记录保留。'

/** 项目彻底删除被拦下的二次确认文案（服务端已按安全默认先归档） */
export const PROJECT_FOREIGN_MESSAGE =
  '这个项目没有创建来源标记，或标记与当前页面不一致（可能是历史数据或其它工具建入），服务端已按安全默认仅归档（可恢复），未执行彻底删除。确认该项目全部数据（运行、素材、磁盘文件等）都可以永久删除？此操作不可恢复。'

/**
 * 创作记录被拦下的二次确认文案。
 * 与运行记录不同：服务端在弹这道确认前什么都没删（拒绝路径零写入），
 * 所以这里要说清「确认后才会真正删除」，且删除范围含这条记录名下的临时项目。
 */
export const CREATION_FOREIGN_MESSAGE =
  '这条创作记录的临时项目没有创建来源标记，或标记与当前页面不一致（可能是历史数据或其它工具建入）。为防止误删，服务端已拒绝本次删除，这条记录原样保留。确认仍然删除？删除后这条创作记录与它名下的临时项目（对话、版本、已生成的素材）一并清除，不可恢复。'
