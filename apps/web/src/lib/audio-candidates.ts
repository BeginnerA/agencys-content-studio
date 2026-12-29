import type { Asset } from './types'

export const BGM_BINDING_ROW_LABEL = '历史合成绑定行'
export const BGM_BINDING_ROW_EXPLAIN =
  '该行是历史合成绑定时生成的复制行，不是原始音频素材；当前选择保持不变，不会被自动改选'

/**
 * 平台「音乐库」页入口（合成侧共用文案）：本弹窗能选的是项目内音频素材，而自动选曲是从曲库目录挑一支复制进项目，
 * 所以「想换曲子」的真正维护面在那一页。收在一处，免得每个弹窗各抄一句说法不同的指引。
 */
export const BGM_LIBRARY_ENTRY = {
  to: '/bgm-library',
  label: '音乐库',
  hint: '自动选曲从平台曲库目录挑曲子并复制进项目；增删曲目、补情绪标签与授权溯源都在该页维护',
}

/** 合成绑定行：purpose=bgm 且 params.source_asset_id 为合法正整数回指的投影行，不是可选的原始音频素材 */
export function isBgmBindingAsset(
  asset: Pick<Asset, 'purpose' | 'params'> | null | undefined,
): boolean {
  const sid = asset?.params?.['source_asset_id']
  const isBgmTag = asset?.purpose === 'bgm'
  if (!isBgmTag) return false
  return typeof sid === 'number' && Number.isSafeInteger(sid) && sid > 0
}

/** 音频候选统一过滤：排除 BGM 绑定行，并保留被隐藏的绑定行数用于空态说明 */
export function filterAudioCandidates(items: readonly Asset[]): {
  candidates: Asset[]
  hiddenBgmBindings: number
} {
  const candidates = items.filter((a) => !isBgmBindingAsset(a))
  return { candidates, hiddenBgmBindings: items.length - candidates.length }
}

/** 音频候选为空时的明示文案（区分只有历史绑定行与本来没有原始音频） */
export function audioCandidatesEmptyHint(hiddenBgmBindings: number): string {
  return hiddenBgmBindings > 0
    ? '项目内只有历史合成绑定行，它们不是可选原始音频——请先上传或生成原始音频后再选择'
    : '项目内暂无可选原始音频——请先上传或生成原始音频后再选择'
}
