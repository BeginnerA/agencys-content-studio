import { computed, ref } from 'vue'
import type { ComputedRef } from 'vue'
import { shotApi } from '../../lib/api'

export function useReviewShotPicker(deps: {
  dialogue: ComputedRef<boolean>
  stopsOnReject: ComputedRef<boolean>
}) {
  const { dialogue, stopsOnReject } = deps
  /** 可驳回镜头（有成功/失败任务），勾选范围即实际重跑范围；对白终审与 stop 闸不重做，不给选择器 */
  const gateShots = ref<{ id: string; thumb: string | null }[]>([])
  const selectedShots = ref<string[]>([])
  const hasShotPicker = computed(
    () => gateShots.value.length > 0 && !dialogue.value && !stopsOnReject.value,
  )
  const allShotsSelected = computed(
    () =>
      gateShots.value.length > 0 &&
      selectedShots.value.length === gateShots.value.length,
  )

  function toggleShot(id: string): void {
    selectedShots.value = selectedShots.value.includes(id)
      ? selectedShots.value.filter((x) => x !== id)
      : [...selectedShots.value, id]
  }

  function toggleAllShots(): void {
    selectedShots.value = allShotsSelected.value
      ? []
      : gateShots.value.map((s) => s.id)
  }

  let shotRequest = 0
  async function loadGateShots(
    stepKey: string,
    runId: number | undefined,
  ): Promise<void> {
    const token = ++shotRequest
    gateShots.value = []
    selectedShots.value = []
    if (!stepKey || !runId || dialogue.value || stopsOnReject.value) return
    try {
      const board = await shotApi.board(runId, stepKey)
      if (token !== shotRequest) return
      gateShots.value = board.shots
        .filter(
          (s) => s.task?.status === 'succeeded' || s.task?.status === 'failed',
        )
        .map((s) => ({
          id: s.shotId,
          thumb:
            (
              s.versions.find((v) => v.id === s.selectedAssetId) ??
              s.versions[0]
            )?.urls.thumb ?? null,
        }))
    } catch {
      // 清单加载失败退回整阶段驳回（既有语义），不阻断审阅
      if (token === shotRequest) gateShots.value = []
    }
  }

  return {
    gateShots,
    selectedShots,
    hasShotPicker,
    allShotsSelected,
    toggleShot,
    toggleAllShots,
    loadGateShots,
  }
}
