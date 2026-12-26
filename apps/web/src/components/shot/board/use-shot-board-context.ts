/**
 * 镜头卡上下文：台词正文（run 内 cast_lines 产物）与角色/场景缩略（资产库实体引用）
 * —— 两条数据都只做展示增强：读取失败静默降级，卡片回退为台词 id / 首字占位
 */
import { onBeforeUnmount, ref, watch } from 'vue'
import { assetApi, assetsLibraryApi, runApi } from '../../../lib/api'
import type { ShotBoardShot } from '../../../lib/types'

export interface ShotLineInfo {
  id: string
  speaker: string
  text: string
}

export interface ShotRefChip {
  kind: 'character' | 'scene'
  name: string
  thumb: string | null
}

const MAX_PAGES = 50

export function useShotBoardContext(deps: {
  props: { runId: number; projectId: number }
}) {
  const { props } = deps
  const lineMap = ref<Record<string, ShotLineInfo>>({})
  const thumbMap = ref<Record<string, string>>({})
  let lineSeq = 0
  let thumbSeq = 0

  async function loadLines(): Promise<void> {
    const runId = props.runId
    const my = ++lineSeq
    lineMap.value = {}
    if (!runId) return
    try {
      const detail = await runApi.detail(runId)
      if (my !== lineSeq) return
      const step = detail.steps.find((s) => s.stepKey === 'cast_lines')
      const assetIds = step?.output?.['asset_ids']
      const assetId = Array.isArray(assetIds) ? Number(assetIds[0]) : NaN
      if (!Number.isInteger(assetId) || assetId <= 0) return
      const { asset } = await assetApi.detail(assetId)
      const res = await fetch(asset.urls.file)
      if (!res.ok) return
      const doc = (await res.json()) as {
        lines?: Array<Record<string, unknown>>
      }
      if (my !== lineSeq) return
      const next: Record<string, ShotLineInfo> = {}
      for (const r of Array.isArray(doc.lines) ? doc.lines : []) {
        const id =
          typeof r.id === 'string'
            ? r.id
            : typeof r.id === 'number'
              ? String(r.id)
              : ''
        if (!id) continue
        next[id] = {
          id,
          speaker: typeof r.speaker === 'string' ? r.speaker : '',
          text: typeof r.text === 'string' ? r.text : '',
        }
      }
      lineMap.value = next
    } catch {
      // 降级：无台词映射时卡片只显示台词 id
    }
  }

  async function loadThumbs(): Promise<void> {
    const pid = props.projectId
    const my = ++thumbSeq
    thumbMap.value = {}
    if (!pid || pid <= 0) return
    try {
      const next: Record<string, string> = {}
      for (const category of ['character', 'scene'] as const) {
        let page = 1
        let total = 0
        let seen = 0
        do {
          const res = await assetsLibraryApi.get(pid, { category, page })
          if (my !== thumbSeq) return
          total = res.total
          if (!res.items.length) break
          seen += res.items.length
          for (const item of res.items) {
            const url = item.asset?.urls.thumb ?? item.asset?.urls.file ?? null
            if (!url) continue
            if (!(item.name in next)) next[item.name] = url
            for (const a of item.aliases) {
              if (a && !(a in next)) next[a] = url
            }
          }
          page += 1
        } while (seen < total && page <= MAX_PAGES)
      }
      thumbMap.value = next
    } catch {
      // 降级：无缩略图时卡片显示首字占位
    }
  }

  function shotLinesOf(shot: ShotBoardShot): ShotLineInfo[] {
    const raw = shot.raw['lines']
    if (!Array.isArray(raw)) return []
    const ids = raw.filter(
      (x): x is string => typeof x === 'string' && x.trim() !== '',
    )
    const map = lineMap.value
    return ids.map((id) => map[id] ?? { id, speaker: '', text: '' })
  }

  function shotRefsOf(shot: ShotBoardShot): ShotRefChip[] {
    const out: ShotRefChip[] = []
    const chars = shot.raw['characters']
    if (Array.isArray(chars)) {
      for (const c of chars) {
        if (typeof c !== 'string' || c.trim() === '') continue
        out.push({
          kind: 'character',
          name: c,
          thumb: thumbMap.value[c] ?? null,
        })
      }
    }
    const loc = shot.raw['location']
    if (typeof loc === 'string' && loc.trim() !== '') {
      out.push({ kind: 'scene', name: loc, thumb: thumbMap.value[loc] ?? null })
    }
    return out
  }

  watch(
    () => [props.runId, props.projectId] as const,
    () => {
      void loadLines()
      void loadThumbs()
    },
    { immediate: true },
  )

  onBeforeUnmount(() => {
    lineSeq += 1
    thumbSeq += 1
  })

  return { shotLinesOf, shotRefsOf }
}
