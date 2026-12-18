// ===== 厂商账户余额（只读旁证，与后端 routes/vendor-credentials 的余额视图对齐）=====

/**
 * 界面取舍态：能不能查余额由供应商目录与依赖包能力矩阵判定，宿主只决定
 * 「放按钮 / 给说明 / 不作声」，这里不做第二份厂商名单。
 */
export type BalanceSurfaceState =
  'queryable' | 'needs_other_key' | 'no_api' | 'no_balance_concept' | 'unlisted'

/** 账户主语义：cash 是钱，其余是次数 / 额度类量纲 */
export type BalanceKind =
  'cash' | 'resource_pack' | 'quota' | 'usage_window' | 'consumed'

/** 单位口径：币种或非货币量纲——「剩余 500」必须能分辨是 500 秒还是 500 次 */
export type BalanceUnit =
  | 'CNY'
  | 'USD'
  | 'count'
  | 'token'
  | 'characters'
  | 'seconds'
  | 'percent'
  | 'quota'

/** 一个语义槽位；同一账号可出多槽（赠送 / 充值分开，资源包逐包一槽再加合计） */
export interface BalanceAmount {
  slot: string
  /** 厂商原值：欠费可为负，界面不得夹到 0 或四舍五入 */
  value: number
  unit: BalanceUnit
  /** 厂商口径的中文可读名 */
  label: string
  expiresAt?: string
}

/** GET /vendor-credentials/balance-capabilities 的逐条目行（纯本地读，零出网） */
export interface BalanceCapabilityItem {
  credentialId: number
  vendor: string
  name: string
  hasKey: boolean
  state: BalanceSurfaceState
  /** state 非 queryable 时给使用者看得懂的原因 */
  reason: string
  /** 需要出网的查询目标；同厂商共用一个账户端点时已合并 */
  channels: Array<{
    providerKey: string
    serviceType: string
    channelName: string
    kind: BalanceKind | null
  }>
}

/** 一次出网后的单通道读数（厂商原始响应不入此视图） */
export interface BalanceReadingView {
  providerKey: string
  serviceType: string
  channelName: string
  kind: BalanceKind | null
  /** 该显示哪一个槽；多币种判不出来即为 null，由界面退回逐项展示 */
  primary: BalanceAmount | null
  amounts: BalanceAmount[]
  /** 厂商口径的数据时点（可能滞后于本机采集时刻） */
  asOf: string
  fetchedAt: string
  source: 'live' | 'unsupported' | 'failed'
  note: string
}

/** POST /vendor-credentials/:id/balance 的返回 */
export interface BalanceQueryResult {
  credentialId: number
  vendor: string
  state: BalanceSurfaceState
  reason: string
  readings: BalanceReadingView[]
}
