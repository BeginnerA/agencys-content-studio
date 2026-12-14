/**
 * run 物理删除标记（删除列入→链收口之间的一次性标记，有界集合）。
 * 背景：删除入口在删行前摘除调度态后，在途执行链的动作还会继续跑一段并调用 ctx.log——
 * 此时 run 行与日志文件都已删除，追加落盘只会造出无人可清的孤儿日志文件。
 * 纪律：打标唯一经 engine.detachForDeletion 调用（且仅在链确在途时）；出集唯一经 runChain 的
 * finally（在途链必达该处，故集合有界）。取消不入集——取消不等于删除，产物与日志照常保留可查。
 * 单独成文件而非内联 engine：engine.ts 已贴拆分审计 800 行红线，标记面消费方只有两处。
 */
const releasedForDeletion = new Set<number>()
/** 执行链在途登记：runChain 进入即加、finally 必删；与 active 不同——取消不摘本集（链仍停在动作里活着） */
const chainInFlight = new Set<number>()

export function noteChainStart(runId: number): void { chainInFlight.add(runId) }
export function noteChainEnd(runId: number): void { chainInFlight.delete(runId); releasedForDeletion.delete(runId) }
/** 删除入口调用：链在途才打标（无链则无写入者，打标将无人消费） */
export function markReleasedForDeletion(runId: number): void { if (chainInFlight.has(runId)) releasedForDeletion.add(runId) }
/**
 * 只读谓词：run 是否「已列入删除、链未收口」。消费面两处——
 * 步骤上下文的运行日志对此窗内的 run 停止文件追加：日志文件已随记录删除，再追加只会造出无人可清的孤儿文件；
 * gen_tasks 单点登记闸对此窗内的 run 拒绝登记：归属记录已消失的任务行仍会被照常执行并计入用量，登记等于伪造可消费任务。
 */
export function isReleasedForDeletion(runId: number): boolean { return releasedForDeletion.has(runId) }
