/**
 * 扫描面下限判定（纯函数，零副作用）——注释门禁的非空哨兵判据单点。
 *
 * 为什么单独成模块：判据要在两处被同一份代码使用——门禁运行时、以及钉住门禁行为的探针。
 * 放在门禁脚本里会让「import 它」顺带跑完整套扫描并以 process.exit 结束进程，探针无法只取判定。
 *
 * 两条判据缺一不可：
 *   1) 逐目录非空：任一扫描目录命中 0 个文件即失联。只看总量时，一个目录整体消失（被改名、
 *      被移动、构建产物清空）会被其余目录的量掩盖——总量仍够，门禁却已经把「没扫到」报成「没违规」。
 *   2) 总量下限：目录还在但内容被大面积清空时，逐目录仍各有命中，只有总量能发现。
 *
 * @param perDirCounts 每个扫描目录命中的文件数（键为目录名，便于把失联目录直接写进判据文案）
 * @param minTotal 总量下限；调用方负责保证它不低于默认值（环境变量只允许调高，见门禁脚本）
 * @returns 判红理由清单，空数组表示扫描面健康
 */

/** 扫描面文件数默认下限：明显低于当前规模，只做「目录断了」的量级警报。 */
export const DEFAULT_SCAN_FLOOR = 500

export function scanFloorViolations(perDirCounts: Record<string, number>, minTotal: number = DEFAULT_SCAN_FLOOR): string[] {
  const entries = Object.entries(perDirCounts)
  const out: string[] = []
  for (const [dir, n] of entries) {
    if (n === 0) out.push(`目录 ${dir} 命中 0 个文件（扫描根被改名/移动/清空时会静默零命中）`)
  }
  const total = entries.reduce((sum, [, n]) => sum + n, 0)
  if (total < minTotal) out.push(`命中总数 ${total} < 阈值 ${minTotal}`)
  return out
}
