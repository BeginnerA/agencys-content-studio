/**
 * 探针 scratch 临时目录清扫的行为钉：铺四类夹具——已死 PID 的 scratch 件、本 PID 存活的 scratch 件、
 * 宽限期内刚建未写哨兵的新建件、外来命名空间件——跑清扫后逐类核验，再自删本件夹具、二次清扫核验本名下归零。
 *
 * 「不误删」基线只统计非探针命名空间（排除 acs-probe- 哨兵域）：并发探针自己的临时目录属瞬态，
 * 不纳入基线；既有非探针目录必须原样保留，并保留防空集恒真的 length > 0 前置。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { PROBE_PID_SENTINEL, PROBE_TMP_PREFIX, createProbeScratchDir, sweepStaleProbeTempDirs } from './probe-lib'

function deadPid(): number {
  const r = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' })
  const pid = Number(r.stdout.trim())
  return Number.isInteger(pid) && pid > 0 ? pid : 2147483646
}

export function pinTempSweepBehaviour(check: (cond: boolean, msg: string) => void): void {
  const tmp = tmpdir()
  const pinTag = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  const baselineBefore = readdirSync(tmp).filter((n) => !n.startsWith(PROBE_TMP_PREFIX))

  const liveScratch = createProbeScratchDir(`temp-pin-live-${pinTag}`)
  const factoryOverdue = createProbeScratchDir(`temp-pin-overdue-${pinTag}`)
  const dead = deadPid()
  writeFileSync(join(factoryOverdue.dir, PROBE_PID_SENTINEL), String(dead), 'utf8')
  const deadScratchDir = mkdtempSync(join(tmp, `${PROBE_TMP_PREFIX}scratch-${pinTag}-dead-`))
  writeFileSync(join(deadScratchDir, PROBE_PID_SENTINEL), String(dead), 'utf8')
  const freshDir = mkdtempSync(join(tmp, `${PROBE_TMP_PREFIX}scratch-${pinTag}-fresh-`))
  const foreignDir = mkdtempSync(join(tmp, `acs-foreign-pin-${pinTag}-`))

  const liveSentinel = existsSync(join(liveScratch.dir, PROBE_PID_SENTINEL)) ? readFileSync(join(liveScratch.dir, PROBE_PID_SENTINEL), 'utf8').trim() : ''
  check(existsSync(liveScratch.dir) && basename(liveScratch.dir).startsWith(`${PROBE_TMP_PREFIX}scratch-`) && liveSentinel === String(process.pid), 'scratch 工厂：目录落入 acs-probe- 命名空间且建后立即写入本进程 PID 哨兵')

  sweepStaleProbeTempDirs(PROBE_TMP_PREFIX)

  check(!existsSync(factoryOverdue.dir) && !existsSync(deadScratchDir), '清扫收回已死 PID 的 scratch 目录（工厂产出与手工死哨兵件都覆盖）')
  check(existsSync(liveScratch.dir), '清扫保留本 PID 存活的 scratch 目录（并行探针不互删）')
  check(existsSync(freshDir), '清扫保留宽限期内刚建未写哨兵的新建 scratch 目录（竞态保护）')
  check(existsSync(foreignDir), '清扫不触碰外来命名空间目录（只扫 acs-probe-，不替别人做全局清扫）')
  const baselineAfter = new Set(readdirSync(tmp))
  check(baselineBefore.length > 0 && baselineBefore.every((n) => baselineAfter.has(n)), `清扫不误删非探针命名空间既有目录（基线 ${baselineBefore.length} 项，length>0 防空集恒真）`)

  liveScratch.release()
  rmSync(freshDir, { recursive: true, force: true })
  rmSync(foreignDir, { recursive: true, force: true })
  sweepStaleProbeTempDirs(PROBE_TMP_PREFIX)
  const ownLeft = readdirSync(tmp).filter((n) => n.includes(pinTag))
  check(ownLeft.length === 0, `二次清扫收口：本实例铺过的 scratch 夹具名下归零（在场 ${ownLeft.length} 枚即泄漏）`)
  for (const name of ownLeft) {
    try {
      rmSync(join(tmp, name), { recursive: true, force: true })
    } catch {
      /* 极限清理兜底，不作为判据 */
    }
  }
}
