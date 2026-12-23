/**
 * 断点续跑确认弹窗的任务状态文案判据（由 probe-web-logic 的「续跑确认」分节调用，本身不是探针）。
 *
 * 要拦的改坏：确认弹窗把服务端任务状态原样插进中文文案，或消费点绕过 format.taskStatus
 * 自行拼一份状态字典，用户会在确认费用前看到 failed / processing 这类裸英文枚举；
 * 同时未识别状态必须继续可见回落成原值，不能静默吞掉任务条目的状态。
 *
 * 加载手法沿用字典分节：探针把 node:vm 装载函数传进来，依赖桩全部显式登记；
 * confirm.ts 经桩住 vue / api / continuity-entry 后停在 confirmDialog，直接截获 message 文本断言。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT } from './probe-lib'
import type { Checker } from './probe-lib'
import type { WebModuleLoader } from './web-dict-audit'
import { lexSource } from './lex-source'

interface StatusMeta {
  text: string
  cls: string
}

interface FormatModule {
  taskStatus: (s: string) => StatusMeta
}

interface ConfirmModule {
  confirmState: {
    active: { opts: { title: string; message: string } } | null
    queue: unknown[]
  }
  confirmRunResume: (id: number, isCurrent: () => boolean) => Promise<unknown>
  settleConfirm: (ok: boolean) => void
}

const readWeb = (rel: string): string => readFileSync(join(REPO_ROOT, 'apps', 'web', 'src', rel), 'utf8')

export function makeConfirmSection(check: Checker['check'], load: WebModuleLoader): () => Promise<void> {
  return async () => {
    const templateDict = load<Record<string, unknown>>('lib/template-dict.ts')
    const formatMod = load<FormatModule>('lib/format.ts', { stubs: { './template-dict': templateDict } })

    const loadConfirm = (status: string): ConfirmModule =>
      load<ConfirmModule>('lib/confirm.ts', {
        stubs: {
          vue: { reactive: <T>(value: T): T => value },
          './api/runs': {
            runApi: {
              detail: async (id: number) => ({
                run: { id, projectId: 7, status: 'failed' },
                resumeConfigDrift: [],
                resumeNeedsVerification: false,
                resumeUnpriced: [],
                resumeTasks: [
                  {
                    id: 1,
                    kind: 'video',
                    label: '视频任务 #1',
                    status,
                    attempts: 1,
                    has_task_id: true,
                    has_result_asset: false,
                    resubmittable: true,
                    poll_only: false,
                    error: null,
                  },
                ],
              }),
            },
          },
          './api/continuity': {
            continuityApi: {
              preview: async () => {
                throw new Error('本用例不进入承接预览分支')
              },
              freeze: async () => {
                throw new Error('本用例不进入冻结分支')
              },
            },
            freezeBody: (value: unknown) => value,
          },
          './continuity-entry': {
            resumePlanOf: () => ({ kind: 'inherit' }),
            resumeRun: async () => {
              throw new Error('确认弹窗未放行时不应提交续跑')
            },
            resumeTarget: () => ({}),
          },
          './format': formatMod,
        },
      })

    const captureMessage = async (status: string): Promise<{ active: boolean; message: string }> => {
      const mod = loadConfirm(status)
      const pending = mod.confirmRunResume(41, () => true)
      for (let i = 0; i < 6; i += 1) await Promise.resolve()
      const active = mod.confirmState.active
      const message = active?.opts.message ?? ''
      if (active) mod.settleConfirm(false)
      await pending
      return { active: !!active, message }
    }

    const cases: Array<[string, string]> = [
      ['failed', '失败'],
      ['processing', '生成中'],
      ['pending', '等待'],
      ['cancelled', '已取消'],
    ]
    for (const [status, expected] of cases) {
      const got = await captureMessage(status)
      check(got.active && got.message.includes(expected) && !got.message.includes(status), `确认弹窗把任务状态 ${status} 渲染为人话「${expected}」且不泄漏英文枚举（message=${JSON.stringify(got.message)}）`)
    }

    const unknown = await captureMessage('weird_state')
    check(unknown.active && unknown.message.includes('weird_state'), `未识别任务状态按原值可见回落，不静默吞字段（message=${JSON.stringify(unknown.message)}）`)

    const confirmCode = lexSource(readWeb(join('lib', 'confirm.ts'))).code
    check(confirmCode.includes("from './format'") && confirmCode.includes('taskStatus(') && !confirmCode.includes('TASK_TEXT'), '确认弹窗复用 format.taskStatus 真源渲染状态，不在本文件内联状态字典')
  }
}
