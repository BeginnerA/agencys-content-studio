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

/**
 * 项目维度的显示名：无主桶走归属标签，真实项目优先用项目名。
 * 名称由调用方从项目清单带入；取不到（归档、已删、清单未加载）才回落编号，
 * 回落形状与旧版一致，避免出现第三种「空白行」。
 */
export function projectUsageLabel(
  key: string | number,
  unattributed?: boolean,
  name?: string | null,
): string {
  if (isUnattributedUsage(key, unattributed)) return UNATTRIBUTED_USAGE_LABEL
  const label = name?.trim()
  return label ? label : `项目 #${key}`
}

/**
 * 项目名的选取优先级链（界面侧单点）：服务端带名（trim 后非空才算有）> 本地项目清单映射 > undefined。
 * 成本分解响应的服务端带名覆盖全部台账项目（含清单接口隐藏的 draft 影子项目），是主通道；
 * 本地清单只兜服务端没带名的形状（旧服务端响应、并发窗口内新增行）。
 * 两路都拿不到返回 undefined，由 projectUsageLabel 回落编号——空白名称不允许当有效名直通界面。
 */
export function pickUsageProjectName(
  serverName?: string | null,
  localName?: string | null,
): string | undefined {
  const fromServer = serverName?.trim()
  if (fromServer) return fromServer
  const fromLocal = localName?.trim()
  return fromLocal || undefined
}

/** 项目维度里的真实项目数（排除无主桶），供「N 个项目」这类计数文案使用。 */
export function attributedCount(
  items: Array<{ key: string; unattributed?: boolean }>,
): number {
  return items.filter((it) => !isUnattributedUsage(it.key, it.unattributed))
    .length
}
