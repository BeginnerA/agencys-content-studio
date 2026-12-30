/**
 * 用户消息附带的参考素材：轮次记录里只存资产编号，缩略图与统一查看器都要完整资产字段，
 * 按编号向资产详情接口取齐。缓存跨轮次共用，同一资产被多轮重复引用时不再重复请求。
 *
 * 参考素材的类型由服务端限定为图片 / 视频 / 音频（其余类型在上传入口即被拒绝），
 * 因此占位图标只覆盖这三类；音频没有缩略图端点，一律走图标占位。
 * 资产被移入回收站或彻底删除后详情接口 404：登记为失效并降级成不可点的占位条目，
 * 保留编号是为了让「这条消息带过几个参考」仍然数得出来。
 */
import { computed, reactive, watch, type ComputedRef } from 'vue'
import { assetApi } from '../../lib/api'
import type { Asset } from '../../lib/types'

export interface AttachmentChip {
  id: number
  name: string
  kind: string
  /** 缩略图地址；空串表示该条没有可显示的图（未取回 / 音频 / 封面加载失败） */
  thumb: string
  /** 无缩略图时的类型占位图标 */
  icon: string
  loading: boolean
  gone: boolean
}

const KIND_ICON: Record<string, string> = {
  image: 'photo',
  video: 'play',
  audio: 'speaker-wave',
}

const resolved = reactive(new Map<number, Asset>())
const failed = reactive(new Set<number>())
const thumbBad = reactive(new Set<number>())
const inflight = new Set<number>()

export function useAttachmentAssets(ids: () => number[]): {
  chips: ComputedRef<AttachmentChip[]>
  previewAssets: ComputedRef<Asset[]>
  /** 缩略图请求失败（视频封面生成不出来时服务端 404）：记住结论，避免重渲染再打一遍 */
  markThumbBad: (id: number) => void
} {
  function ensure(): void {
    for (const id of ids()) {
      if (resolved.has(id) || inflight.has(id)) continue
      inflight.add(id)
      void assetApi
        .detail(id)
        .then((res) => {
          resolved.set(id, res.asset)
        })
        .catch(() => {
          // 未取回不等于已删除：网络抖动也走这里，留待编号集合变化时再试一次
          failed.add(id)
        })
        .finally(() => {
          inflight.delete(id)
        })
    }
  }

  watch(() => ids().join(','), ensure, { immediate: true })

  const chips = computed<AttachmentChip[]>(() =>
    ids().map((id) => {
      const asset = resolved.get(id) ?? null
      const kind = asset?.kind ?? ''
      return {
        id,
        kind,
        name: asset?.name || `参考 #${id}`,
        thumb: asset?.urls.thumb && !thumbBad.has(id) ? asset.urls.thumb : '',
        icon: KIND_ICON[kind] ?? 'doc',
        // 加载中与已失效互斥：两者同真会让一枚死条目带出在途脉冲
        loading: !asset && !failed.has(id),
        gone: !asset && failed.has(id),
      }
    }),
  )

  // 查看器只在取回的资产之间左右切换：失效条目没有可播的文件，塞进去只会得到一屏报错
  const previewAssets = computed<Asset[]>(() =>
    ids()
      .map((id) => resolved.get(id))
      .filter((a): a is Asset => !!a),
  )

  function markThumbBad(id: number): void {
    thumbBad.add(id)
  }

  return { chips, previewAssets, markThumbBad }
}
