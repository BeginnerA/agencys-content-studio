/**
 * 真仓桥接模板残渣入口清扫的行为钉（自 probe-voice-effective 的 pure 节拆出，判据逐条保留）：
 * 往出厂模板目录铺四类夹具——已死 PID 双扩展名件、本 PID 存活件、用户自起 probe- 前缀件——
 * 跑入口清扫后逐类核验，再自删本件、二次清扫后核验本实例名下归零。
 *
 * 「不误删」基线只统计出厂集合：并发复跑本探针时，目录里会短暂出现其它存活实例的 PID 哨兵件
 * （chain/pin/echo 等，对方退出即自删），它们属并发瞬态而非不变量——把瞬态算进基线会让
 * every(∈after) 在对方退出的窗口里假红。哨兵命名空间（acs-probe-residue- / probe- 前缀）
 * 整体排除在基线外，出厂面的 20 份件仍逐一钉住，防空集恒真的 length>0 前置保留。
 */
import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BRIDGED_RESIDUE_PREFIX, RESIDUE_FILE_RE, sweepBridgedTemplateResidue } from './probe-lib'
import { REAL_TEMPLATES_DIR, VOICE_TPL } from './voice-chain-fixtures'

/** 清扫不变量的统计面：yaml/yml 且不属于任何探针哨兵命名空间（出厂模板都不带这两个前缀） */
function factoryNames(dir: string): string[] {
  return readdirSync(dir).filter((n) => /\.ya?ml$/.test(n) && !n.startsWith(BRIDGED_RESIDUE_PREFIX) && !n.startsWith('probe-'))
}

/** 文件名是否出自本实例：PID 哨兵件按 PID 段、死命名空间夹具按本进程随机 tag、用户对照件按全名 */
function ownedByThisRun(n: string): boolean {
  const m = RESIDUE_FILE_RE.exec(n)
  if (m) return m[1] === String(process.pid)
  if (n.startsWith(VOICE_TPL.deadNs)) return n.includes(VOICE_TPL.sweepTag)
  return n === `${VOICE_TPL.sweepUser}.yaml` || n === `${VOICE_TPL.sweepUser}.yml`
}

export function pinSweepBehaviour(check: (cond: boolean, msg: string) => void): void {
  const residueA = join(REAL_TEMPLATES_DIR, VOICE_TPL.sweepA)
  const residueB = join(REAL_TEMPLATES_DIR, VOICE_TPL.sweepB)
  const liveFile = join(REAL_TEMPLATES_DIR, `${VOICE_TPL.sweepLive}.yaml`)
  const userFile = join(REAL_TEMPLATES_DIR, `${VOICE_TPL.sweepUser}.yaml`)
  const factoryBefore = factoryNames(REAL_TEMPLATES_DIR)
  writeFileSync(residueA, 'name: 清扫夹具A\nversion: 1\nsteps: []\n', 'utf8')
  writeFileSync(residueB, 'name: 清扫夹具B\nversion: 1\nsteps: []\n', 'utf8')
  writeFileSync(liveFile, 'name: 存活并行夹具\nversion: 1\nsteps: []\n', 'utf8')
  writeFileSync(userFile, 'name: 用户自起名模板\nversion: 1\nsteps: []\n', 'utf8')
  sweepBridgedTemplateResidue()
  check(!existsSync(residueA) && !existsSync(residueB), '入口清扫收回已死进程的同款残渣（双扩展名形态都覆盖）')
  check(existsSync(liveFile), '存活进程（本 PID）的同款文件不被清扫——并行探针起跑互删被堵死')
  check(existsSync(userFile), '用户自起 probe- 前缀名的正常模板不被清扫（清扫只认 PID 哨兵命名）')
  const factoryAfter = new Set(factoryNames(REAL_TEMPLATES_DIR))
  check(factoryBefore.length > 0 && factoryBefore.every((n) => factoryAfter.has(n)), `入口清扫不误删任何出厂模板（基线取存活无关的出厂集合，在场 ${factoryAfter.size} 份，含 quick-video）`)
  rmSync(liveFile, { force: true })
  rmSync(userFile, { force: true })
  sweepBridgedTemplateResidue()
  const ownLeft = readdirSync(REAL_TEMPLATES_DIR).filter(ownedByThisRun)
  check(ownLeft.length === 0, `二次清扫收口：本实例铺过的哨兵件与对照件在自删+清扫后名下归零（在场 ${ownLeft.length} 枚即泄漏）`)
}
