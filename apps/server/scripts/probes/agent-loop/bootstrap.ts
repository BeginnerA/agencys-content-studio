/**
 * 自主 Agent 循环探针的隔离层：临时根目录与离线端点常量。
 *
 * 本模块的所有副作用必须先于任何 src 运行时导入发生：入口把 `./bootstrap` 列为首条静态导入，
 * 区段模块只在 runner 里按需动态载入，因此载入时隔离根目录已生效。
 */
import { cpSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, REPO_ROOT } from '../../probe-lib'

const { cleanup, tmp } = isolatedEnv('agent-loop', { bridge: ['prompts'] })
cpSync(join(REPO_ROOT, 'workspace', 'templates'), join(tmp, 'workspace', 'templates'), { recursive: true })
process.env.PROBE_AGENT_LOOP_KEY = 'probe-offline-secret-key-agent-loop'
process.env.MONTAGE_BGM_DIR = join(tmp, 'bgm-library')
mkdirSync(process.env.MONTAGE_BGM_DIR, { recursive: true })

export const SECTIONS = ['e2e', 'feedback', 'tooling', 'plan', 'capability', 'budget', 'loop', 'manual', 'default-first'] as const
/** 离线端点桩的前缀：桩只放行此前缀，其余出网一律抛错 */
export const OFFLINE = 'http://localhost:0/offline'
export { cleanup, tmp }
