/**
 * 「无项目归属的花费」在界面侧的唯一声明处（成本面板与预算面板共用）。
 *
 * 出网点拿不到项目归属时，花费记在台账保留槽而不是丢弃：它照常计入全局合计与全局预算判定，
 * 但在项目维度里它不是一个项目。服务端已按同一哨兵键给出 unattributed 位，这里兜住
 * 只有键、没有布尔位的配置面（预算表按项目 id 索引，手改配置能写进哨兵键）。
 * 文案不出现内部术语与负数编号，避免被读成「存在编号为负的项目」。
 */
export const RESERVED_USAGE_PROJECT_ID = -1

export const UNATTRIBUTED_USAGE_LABEL = '无项目归属'

/** 是否无主桶：服务端标记优先，缺标记时按哨兵键判定——两条通道不得各写一份比较。 */
export function isUnattributedUsage(
  key: string | number,
  unattributed?: boolean,
): boolean {
  return (
    unattributed === true || String(key) === String(RESERVED_USAGE_PROJECT_ID)
  )
}

/** 项目维度的显示名：无主桶走标签，真实项目走编号。 */
export function projectUsageLabel(
  key: string | number,
  unattributed?: boolean,
): string {
  return isUnattributedUsage(key, unattributed)
    ? UNATTRIBUTED_USAGE_LABEL
    : `项目 #${key}`
}

/** 项目维度里的真实项目数（排除无主桶），供「N 个项目」这类计数文案使用。 */
export function attributedCount(
  items: Array<{ key: string; unattributed?: boolean }>,
): number {
  return items.filter((it) => !isUnattributedUsage(it.key, it.unattributed))
    .length
}
