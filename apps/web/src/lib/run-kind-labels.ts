/** 没有 YAML 模板实体的运行种类显示名（模板列表查不到时的统一兜底，只在此处登记） */
export const RUN_KIND_LABELS: Readonly<Record<string, string>> = {
  'agent-loop': '自主循环',
}

/**
 * 运行/模板显示名：优先取模板元数据里的名称，其次取内置运行种类显示名，最后回退原始 key。
 * 所有页面共用这一条优先级链，不在各页各写一份映射。
 */
export function templateDisplayName(
  key: string,
  metas: ReadonlyArray<{ key: string; name: string }>,
): string {
  return metas.find((t) => t.key === key)?.name ?? RUN_KIND_LABELS[key] ?? key
}
