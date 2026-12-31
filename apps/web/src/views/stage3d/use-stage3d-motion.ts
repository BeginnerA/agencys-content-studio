/**
 * 3D 导演台动作控制条与引擎 / 文档之间的桥：播放进度只从引擎回执镜像，
 * 文档只在「拖动定格」与「清除动作」两处被写，播放中的推进不落文档（保存时由 save 定格）。
 * 换动作在途窗口一律报未就绪（引擎侧 boundRef 对齐才算 ready），旧进度读数不冒充新动作。
 */
import { computed, ref, watch, type Ref } from 'vue'
import { stage3dLibraryApi } from '../../lib/api'
import type {
  Stage3dActor,
  Stage3dDoc,
  Stage3dLibraryItem,
} from '../../lib/types'
import type {
  Stage3dEngine,
  Stage3dMotionInfo,
  Stage3dSelection,
} from './use-stage3d-engine'

export function createStage3dMotionBridge(opts: {
  doc: Ref<Stage3dDoc | null>
  selection: Ref<Stage3dSelection>
  selectedActor: () => Stage3dActor | null
  getEngine: () => Stage3dEngine | null
  setNotice: (text: string, bad?: boolean) => void
  setActorMotion: (
    actorId: string,
    motionRef: string | null,
    motionTime?: number | null,
  ) => void
  setActorMotionTime: (actorId: string, t: number) => void
}) {
  const motionInfo = ref<Stage3dMotionInfo | null>(null)
  const motionLabels = ref<Record<string, string>>({})

  // 动作只吃预设角色实例：选中其他对象时控制条数据整组退场
  const motionActor = computed<Stage3dActor | null>(() => {
    const a = opts.selectedActor()
    return a && a.presetKind === 'character' ? a : null
  })
  const motionName = computed(() => {
    const refId = motionActor.value?.motionRef
    return refId ? (motionLabels.value[refId] ?? null) : null
  })

  function refresh(): void {
    const a = motionActor.value
    motionInfo.value = a?.motionRef
      ? (opts.getEngine()?.getMotionInfo(a.id) ?? null)
      : null
  }

  function onMotionTime(id: string): void {
    const sel = opts.selection.value
    if (sel?.kind === 'actor' && sel.id === id) refresh()
  }

  // 换角色 / 换动作 / 播放头被文档改动（撤销、载入旧档）都从这里重同步读数
  watch(
    [
      opts.selection,
      () => motionActor.value?.motionRef,
      () => motionActor.value?.motionTime,
    ],
    () => refresh(),
  )

  /** 文档里已有的动作 id 补齐中文名：整份动作清单按上限分页扫一遍（纯元数据 JSON，量很小） */
  async function ensureLabels(): Promise<void> {
    const refs = [
      ...new Set(
        (opts.doc.value?.actors ?? [])
          .map((a) => a.motionRef)
          .filter((x): x is string => !!x),
      ),
    ]
    if (refs.every((r) => motionLabels.value[r])) return
    try {
      const map = { ...motionLabels.value }
      let offset = 0
      for (let guard = 0; guard < 8; guard += 1) {
        const r = await stage3dLibraryApi.items({
          kind: 'motion',
          limit: 500,
          offset,
        })
        for (const it of r.items) map[it.id] = it.name
        offset += r.items.length
        if (r.items.length === 0 || offset >= r.total) break
      }
      motionLabels.value = map
    } catch {
      /* 标签拿不到时控制条退显条目 id，不影响播放 */
    }
  }

  function applyMotion(item: Stage3dLibraryItem): void {
    const a = motionActor.value
    if (!a) {
      opts.setNotice('先选中一个预设角色，再施加动作', true)
      return
    }
    motionLabels.value = { ...motionLabels.value, [item.id]: item.name }
    opts.setActorMotion(a.id, item.id, 0)
    // 引擎要等文档同步后才换绑新 clip，在途窗口按「加载中」处理
    motionInfo.value = null
  }

  function setPlaying(playing: boolean): void {
    const a = motionActor.value
    const engine = a ? opts.getEngine() : null
    if (!a || !engine) return
    engine.setMotionPlaying(a.id, playing)
    refresh()
  }

  function seek(t: number): void {
    const a = motionActor.value
    if (!a) return
    opts.getEngine()?.seekMotion(a.id, t)
    opts.setActorMotionTime(a.id, t)
  }

  function clear(): void {
    const a = motionActor.value
    if (!a) return
    opts.setActorMotion(a.id, null)
    motionInfo.value = null
  }

  return {
    motionInfo,
    motionActor,
    motionName,
    onMotionTime,
    ensureLabels,
    applyMotion,
    setPlaying,
    seek,
    clear,
  }
}
