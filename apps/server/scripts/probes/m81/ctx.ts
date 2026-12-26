/** 画布读模型探针共享上下文：入口一次性构造，各分节按需动态 import 业务模块。 */
import type { makeJreq } from '../voice-effective/lib'

export interface M81ProbeCtx {
  check: (cond: boolean, msg: string) => void
  jreq: ReturnType<typeof makeJreq>
  app: typeof import('../../../src/app').app
  db: typeof import('../../../src/db').db
  pidOf: (name: string) => Promise<number>
  mkProject: (name: string, settings?: Record<string, unknown>) => Promise<{ status: number; body: any }>
  mkEntity: (name: string, projectId: number | null) => Promise<number>
  mkFileAsset: (projectId: number, name: string) => Promise<{ id: number; name: string; relPath: string | null; ext?: string | null }>
  mkLooseAsset: (projectId: number, name: string) => Promise<{ id: number }>
  T0: number
  getEgress: () => number
}
