import type { Project } from '../../lib/types/base'

/** 全景项目 query 解析：仅缺失时保留默认首项且不改写 URL；参数存在但不合法时给出归一目标 */
export function resolveOverviewProject(
  raw: unknown,
  list: Project[],
): {
  id: number | null
  needsNormalize: boolean
  rawText: string
  reason: string
} {
  const first = list[0]?.id ?? null
  if (raw === undefined) {
    return { id: first, needsNormalize: false, rawText: '', reason: '' }
  }
  const text = typeof raw === 'string' ? raw : ''
  const id = /^\d+$/.test(text) ? Number(text) : null
  if (id != null && list.some((p) => p.id === id)) {
    const canonical = String(id)
    return {
      id,
      needsNormalize: text !== canonical,
      rawText: text,
      reason: text !== canonical ? '格式未归一' : '',
    }
  }
  return {
    id: first,
    needsNormalize: true,
    rawText: text,
    reason:
      typeof raw !== 'string'
        ? '参数非单值'
        : id == null
          ? '非数字'
          : '不在项目列表',
  }
}
