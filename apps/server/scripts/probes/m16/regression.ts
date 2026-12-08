/** regression：probe:m15 子进程全绿（内含 m2a/m4/m14）+ 新列兼容抽样（断言体逐字搬自原 probe-m16.ts）
 * 子探针退码走 runSubProbeWithRerun：非零退出码但零条 FAIL 且跑出过断言时复跑一次，二次仍非零才判红。 */
import { join } from 'node:path'
import { runSubProbeWithRerun } from '../../probe-lib'
import type { M16Ctx } from './ctx'

export async function run(ctx: M16Ctx): Promise<void> {
  const { check, mkTask, db, genTasks, and, eq, isNull, PID, A1, REPO_ROOT } = ctx
  // 兼容抽样：普通任务（run/step 归属，canvasNodeId null）读写不受新列影响
  const tRun = await mkTask(PID, { runId: 778899, stepId: 3, status: 'succeeded', resultAssetId: A1 })
  const hit = await db.select().from(genTasks).where(and(eq(genTasks.runId, 778899), isNull(genTasks.canvasNodeId)))
  check(hit.length === 1 && hit[0]?.id === tRun, '兼容抽样：既有 run 任务查询（canvasNodeId is null）命中')

  const { spawnSync } = await import('node:child_process')
  const childEnv = { ...process.env }
  delete childEnv.CSTUDIO_ROOT
  delete childEnv.CSTUDIO_DATA
  delete childEnv.CSTUDIO_WORKSPACE
  // 直接以 tsx 运行前序探针脚本（runner 收敛后无 probe:<id> 包脚本，经 process.execPath 与 run-probes 同款启动式）
  const script = join(REPO_ROOT, 'apps', 'server', 'scripts', 'probe-m15.ts')
  const spawnOnce = () => {
    const r = spawnSync(process.execPath, ['--import', 'tsx', script], {
      cwd: join(REPO_ROOT, 'apps', 'server'),
      env: childEnv,
      encoding: 'utf8',
      timeout: 15 * 60_000,
    })
    return { status: r.status, stdout: r.stdout, stderr: r.stderr }
  }
  // 退码噪声复跑判据只有一处实现（probe-lib 的 isExitNoise）：非零退码且零失败且跑出过断言时复跑一次
  const done = runSubProbeWithRerun(spawnOnce)
  const out = done.output
  const tail = out
    .split('\n')
    .filter((l) => l.includes('探针结果') || l.includes('FAIL'))
    .slice(-3)
    .join(' | ')
  check(done.green, `probe:m15 全绿${done.attempts > 1 ? `（复跑 ${done.attempts - 1} 次）` : ''}（内含 m2a/m4/m14 零漂移；exit=${String(done.status)}${done.green ? '' : `；${tail || out.slice(-300).trim()}`}）`)
}
