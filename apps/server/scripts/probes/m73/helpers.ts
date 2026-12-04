/**
 * 多阶段质量核验探针的测试辅助。
 *
 * 把「断言即抛错」的测试体包进 checker.check(true/false, ...)，
 * 让每个测试都折算成一条 PASS 或 FAIL 断言，
 * 而不会中断其余区段的执行。
 */
import type { Checker } from '../../probe-lib'

export async function test(checker: Checker, name: string, body: () => void | Promise<void>) {
  try {
    await body()
    checker.check(true, name)
  } catch (e) {
    checker.check(false, `${name}: ${(e as Error).message}`)
  }
}
