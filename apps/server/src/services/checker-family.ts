/**
 * 检查器族归属：判断「某一行问题是哪个阶段的检查器族写出来的」。
 *
 * 落库的 checker 值不必等于检查器注册名——质检报告按检查键各落一行（qc.duration_vs_timeline），
 * 注册项因此用 emits 声明自己会写出的前缀集合。两处消费同一判据：阶段执行前的按检查器清理
 * （stage-check）与全量触发收尾的不适用阶段清场（gate-retention）。写在一起是为了让这两处
 * 不会各留一份前缀匹配、在改注册表时漂移。
 *
 * 本模块只判定归属，不判定新旧：宽前缀（末段质检的 'qc.'）会命中别的阶段上一轮写下的行，
 * 所以「是不是本轮产出」还要调用方叠自己的写入时刻条件。
 */

/** 注册表里参与族归属的最小形状（stage-check 的 CHECKERS 条目即符合，无需反向依赖）。 */
export interface FamilySource {
  stage: string
  name: string
  emits?: readonly string[]
}

/** 给定阶段集合会写出的检查器族前缀集合（未声明 emits 的注册项按注册名计入）。 */
export function familiesWrittenBy(registry: readonly FamilySource[], stages: readonly string[]): string[] {
  const families = new Set<string>()
  for (const entry of registry) {
    if (!stages.includes(entry.stage)) continue
    for (const family of entry.emits ?? [entry.name]) families.add(family)
  }
  return [...families]
}

/** 一行问题的检查器是否属于给定族集合（前缀匹配）。 */
export function familyOwnsChecker(families: readonly string[], checker: string): boolean {
  return families.some((family) => checker.startsWith(family))
}
