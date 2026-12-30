/**
 * 项目详情的「删除运行 / 批次」域（自 use-project-detail 拆出，同名解构保持装配面不变）：
 * 仅终态可删、不可恢复；产物资产与成本记录保留（服务端口径）。
 * 删除先不带归属确认；服务端判定非本界面创建（409 *_not_owned）时由
 * deleteWithOwnershipRetry 弹第二道针对性确认，确认后才带放行参数重试。
 */
import type { Ref } from 'vue'
import { batchApi, runApi } from '../../lib/api'
import { confirmDialog } from '../../lib/confirm'
import {
  BATCH_FOREIGN_MESSAGE,
  RUN_FOREIGN_MESSAGE,
  deleteWithOwnershipRetry,
} from '../../lib/delete-ownership'
import { runStatus } from '../../lib/format'
import type { Batch, Run } from '../../lib/types'
import type SeriesBoard from '../../components/project/SeriesBoard.vue'

const RUN_TERMINAL = [
  'completed',
  'completed_awaiting_delivery',
  'failed',
  'cancelled',
]

export function useRunBatchDeletion(deps: {
  seriesRef: Ref<InstanceType<typeof SeriesBoard> | null>
  coreErr: Ref<string>
  loadCore: (opts?: { silent?: boolean }) => Promise<void>
}) {
  /** 行级删除可用性（与服务端守卫同口径；waiting_input 不算终态） */
  function runDeletable(r: Run): boolean {
    return RUN_TERMINAL.includes(r.status)
  }

  async function deleteRunRow(r: Run) {
    const ok = await confirmDialog({
      title: '删除运行',
      message: `删除 Run #${r.id}（${runStatus(r.status).text}）的运行记录？步骤与子任务一并删除，不可恢复；产物素材与成本记录保留。`,
      confirmText: '删除运行',
      danger: true,
    })
    if (!ok) return
    try {
      await deleteWithOwnershipRetry(
        (confirmed) => runApi.remove(r.id, confirmed),
        RUN_FOREIGN_MESSAGE,
      )
      deps.seriesRef.value?.reload(true)
      await deps.loadCore({ silent: true })
    } catch (e) {
      deps.coreErr.value = e instanceof Error ? e.message : String(e)
    }
  }

  async function deleteBatchRow(b: Batch) {
    const ok = await confirmDialog({
      title: '删除批次',
      message: `删除批次「${b.name}」及其批内全部 ${b.total} 个运行记录？不可恢复；产物素材与成本记录保留。`,
      confirmText: '删除批次',
      danger: true,
    })
    if (!ok) return
    try {
      await deleteWithOwnershipRetry(
        (confirmed) => batchApi.remove(b.id, confirmed),
        BATCH_FOREIGN_MESSAGE,
      )
      deps.seriesRef.value?.reload(true)
      await deps.loadCore({ silent: true })
    } catch (e) {
      deps.coreErr.value = e instanceof Error ? e.message : String(e)
    }
  }

  return { runDeletable, deleteRunRow, deleteBatchRow }
}
