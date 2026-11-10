# 断点续跑就地继续实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把断点续跑从「派生新 run」改为「在原 run 内继续」：配置漂移重钉、连续性重冻结、普通失败恢复都保持同一 run id；只有模板变化、批次取消、存在派生后继等无法安全就地恢复的情况才阻断，历史孤儿派生 run 仍按原逻辑认领。

**Architecture:** 新增 `apps/server/src/services/run-resume.ts` 承载同 run 续跑原语（后继守卫、CAS 认领、步骤/任务重置、输入与批准锚点就地刷新、质量派生数据清理、提交后启动）。普通续跑路由与轻松创作 `retryCreation` 都改为「单事务 claim + reset → 提交后启动」，删除派生复制函数。前端确认面改同一 run 文案，并把 `resumeTasks[].resubmittable` 作为 `verified_failed_task_ids` 上送；返回的 run id 未变化时只刷新详情、不导航。

**Tech Stack:** Node 22 + TypeScript（Hono、Drizzle ORM、libsql、zod v4）、Vue 3 + Vite、tsx 探针（`node --import tsx`）。

**Spec:** `docs/records/断点续跑就地继续-design.md`

## Global Constraints

- 不改数据库结构，不写迁移；续跑审计全部落在既有 `run.input._resumeLog`。
- 所有可安全恢复的续跑必须留在原 run；`POST /runs/:id/resume` 响应 `mode` 仅 `same_run`（正常）或 `derived`（历史孤儿认领）。
- 已成功步骤/任务/产物/用量在续跑后必须原样保留；只有 `failed/cancelled/pending/running/waiting_input` 步骤与未成功任务被重置。
- 任何可能重复计费的重新提交都必须有显式确认：无 taskId 的受理状态不明任务走 `confirm_ambiguous`；有 taskId 的终态失败任务只在 `verified_failed_task_ids` 中重投。
- 探针先红：每个任务先改/写断言并运行到预期失败，再写实现；断言必须走真实服务调用或真实纯函数，不直插预置状态绕过守卫。
- 探针禁止真实网络与真实模型；`engine.startRun` 全程打桩，记录调用 id 而不执行。
- 不提交 Git（由用户在里程碑统一提交）；不运行 prettier；不安装任何依赖；临时文件只放 `.superpowers/tmp-audit/`。
- 注释、错误文案、测试名必须自解释；禁止 `M号`、`intg`、阶段码、裸 `§`、`line`、切片等外部编号指针。
- 单文件不超过 800 行；新增 `run-resume.ts` 控制在 300 行以内。
- 命令统一在 `apps/server` / `apps/web` 内用 `node --import tsx` 或 `node_modules/.bin/*`，不调用 pnpm。

---

## File Structure

| 文件 | 动作 | 职责 |
| --- | --- | --- |
| `apps/server/src/services/continuity/targets.ts` | 修改 | `effectiveInput` 剔除 `_resumeLog`，保证审计日志不进入连续性输入哈希 |
| `apps/server/src/services/run-resume.ts` | 新建 | 同 run 续跑原语：错误类型、后继守卫、重投资格、CAS 认领、重置、提交后启动 |
| `apps/server/src/services/batch.ts` | 修改 | `recountBatch(batchId, ex = db)` 允许事务内重算 |
| `apps/server/src/routes/runs.ts` | 修改 | 普通续跑改同 run；删除派生复制；GET 增加 `resumeMode`/`resumeTasks`；全 run 受理状态闸 |
| `apps/server/src/services/creation-chat/execution.ts` | 修改 | `retryCreation` 同 run：claim+reset+刷新批准锚点，删除建新 run 与步骤/任务复制 |
| `apps/server/src/services/creation-chat/projection.ts` | 修改 | `uncertainTasks` 增加 `status`；`recovery` 增加 `resubmitTasks` |
| `apps/server/scripts/probes/m70/resume.ts` | 修改 | 全部续跑断言改同 run；新增 `_resumeLog` 哈希排除测试 |
| `apps/server/scripts/probes/m70/lifecycle.ts` | 修改 | L24/L25 改同 run |
| `apps/server/scripts/probes/m75/chain-resume.ts` | 修改 | 链 run 重跑改同 run；孤儿认领补 `mode='derived'` |
| `apps/server/scripts/probes/m44/recovery.ts` | 修改 | 对话恢复与配置漂移改同 run；前端恢复探针补同 id 不导航、核验重投 |
| `apps/server/scripts/probe-m49.ts` | 修改 | G2/G4 改同 run 断言 |
| `apps/server/scripts/probe-m42.ts` | 修改 | 轻松创作恢复与配置漂移改同 run |
| `apps/web/src/lib/types/base.ts` | 修改 | `RunDetail` 增加 `resumeMode`/`resumeTasks` |
| `apps/web/src/lib/api/runs.ts` | 修改 | 续跑请求体增加 `verified_failed_task_ids`；响应增加 `mode` |
| `apps/web/src/lib/continuity-entry.ts` | 修改 | `ResumeRunRequest` 增加 `verifiedFailedTaskIds` 并写入请求体 |
| `apps/web/src/lib/confirm.ts` | 修改 | 同 run 文案；列出可重投任务并发送 ids |
| `apps/web/src/views/run-detail/use-run-detail.ts` | 修改 | 仅 run id 变化时导航 |
| `apps/web/src/views/canvas/index.vue` | 修改 | 仅 run id 变化时导航 |
| `apps/web/src/views/easy-create/CreationProgress.vue` | 修改 | 有编号失败任务的可选核验重投勾选 |
| `apps/web/src/lib/types/creation-chat.ts` | 修改 | `CreationUncertainTask` 增加 `status`；`recovery` 增加 `resubmitTasks` |
| `docs/getting-started.md` / `docs/acceptance.md` / `docs/milestones.md` | 修改 | 描述当前续跑行为为「原 run 内继续」 |

---

## Task 1: 审计日志不污染连续性输入哈希

**Files:**
- Modify: `apps/server/src/services/continuity/targets.ts:77-86`
- Test: `apps/server/scripts/probes/m70/resume.ts`（新增 9.5 用例）

**Interfaces:**
- Consumes: `effectiveInput(template, unit, raw): Record<string, unknown>`；`resolveUnit(projectId, episodeId, ex)`；`loadTemplate(key)`。
- Produces: `effectiveInput` 对含 `_resumeLog` 的输入返回与不含时逐键相同的对象。

- [ ] **Step 1: 写失败测试**

在 `apps/server/scripts/probes/m70/resume.ts` 的 `9.4 inherit 决策元数据...` 用例之后、`引文漂移...` 用例之前插入：

```ts
  await t('9.5 审计日志不进入连续性输入哈希：_resumeLog 被 effectiveInput 剔除', async () => {
    const { f } = await setupStory()
    const { resolveUnit } = await import('../../../src/services/continuity/scope')
    const { effectiveInput } = await import('../../../src/services/continuity/targets')
    const tpl = loadTemplate('m70-fixture-episode')
    const unit = await resolveUnit(f.projectId, f.episodes[2]!, db)
    const base = { brief: '审计日志排除', episode_number: 3, with_continuity: true, continuity_context: [1] }
    const withLog = { ...base, _resumeLog: [{ at: 1, source: 'run_detail', mode: 'same_run' }] }
    assert.deepEqual(effectiveInput(tpl, unit, withLog), effectiveInput(tpl, unit, base))
    assert.equal(effectiveInput(tpl, unit, withLog)['_resumeLog'], undefined)
  })
```

- [ ] **Step 2: 运行测试确认失败**

Run:

```bash
cd apps/server
node --import tsx scripts/probe-m70.ts --section=resume
```

Expected: `9.5` 失败，差异中可见 `_resumeLog: [ ... ]`（其他续跑用例此时仍按旧行为通过，属预期）。

- [ ] **Step 3: 实现剔除**

`apps/server/src/services/continuity/targets.ts` 的 `effectiveInput` 内，在 `delete input['continuity_context']` 下一行加入：

```ts
  // 同 run 续跑的审计日志不是执行输入：参与 inputHash 会让第二次续跑被自己的历史误判为来源漂移。
  delete input['_resumeLog']
```

- [ ] **Step 4: 运行测试确认通过**

Run:

```bash
cd apps/server
node --import tsx scripts/probe-m70.ts --section=resume
```

Expected: `9.5` 通过；除后续任务尚未改写的同 run 断言外无新增失败。

- [ ] **Step 5: 类型检查**

Run:

```bash
cd apps/server
node_modules/.bin/tsc --noEmit
```

Expected: 0 error。

---

## Task 2: 同 run 续跑原语与普通续跑路由

**Files:**
- Create: `apps/server/src/services/run-resume.ts`
- Modify: `apps/server/src/services/batch.ts:213-225`
- Modify: `apps/server/src/routes/runs.ts:219-464`
- Test: `apps/server/scripts/probes/m70/resume.ts`
- Test: `apps/server/scripts/probes/m70/lifecycle.ts:558-598`
- Test: `apps/server/scripts/probe-m49.ts:118-149`

**Interfaces:**
- Consumes: `prepareContinuityResume(ex, sourceRunId, request)` 返回 `ResumeDecision`；`bindContinuityResume(ex, run, decision)`；`continuityRerunInput(raw, approval)`；`findAdoptableOrphan(src)`/`adoptDerivedRun`/`rebindCreationSession`/`activatePausedWorkflow`；`engine.startRun`/`engine.isRunning`；`checkBudget`。
- Produces:
  - `class InPlaceResumeError extends Error { code: string; status: 400 | 404 | 409 | 422 }`
  - `isResubmittableTask(t): boolean`
  - `assertResumeTasksEligible(ex, runId, verifiedIds): Promise<void>`
  - `assertNoDerivedSuccessor(ex, runId): Promise<void>`
  - `claimRunForResume(ex, runId): Promise<PipelineRun>`
  - `resetRunForResume(ex, run, opts: InPlaceResumeOptions): Promise<void>`
  - `startResumedRunInPlace(run: PipelineRun): Promise<void>`
  - `POST /runs/:id/resume` 普通分支返回 `{ run, mode: 'same_run' }`，孤儿认领返回 `{ run, mode: 'derived' }`。

### 2.1 先改探针（红）

- [ ] **Step 1: 改 `m70/resume.ts` 头部注释**

把 1-15 行中「新 run 落库」「派生 run 复制」「off：genTasks 迁移 + 字幕剥离」等表述改为：

```ts
/**
 * 探针：普通断点续跑与未知费用闸（resume 节）
 * - 真实端点 POST /runs/:id/resume 全程必测（helper 不替代端点旁路），9.1 五场景各自独立 fixture；
 * - 所有可恢复场景都留在原 run：run id 不变、成功步骤/任务/产物复用、失败步骤重置 pending；
 * - inherit：源目标步已成功 / 崩溃（输出已持久、步骤未提交）→ 原 run 内保留终态 + 消费证据继承 + 零模型调用，
 *   continuity_inherit 元数据可跨多次续跑传递；
 * - rerun：目标步需重跑且无新包 → 409 continuity_gaps_unaccepted 零写入；携 resume 包批准
 *   → 原 run 输入换挂新包且同事务认领台账；源快照/输入漂移 → 409 continuity_context_changed；
 * - 未知费用闸：undecided（unknown/dispatching）消费遗留必须精确 consent（exact useId + 包内
 *   duplicateCostAcceptance + accept_possible_duplicate_cost），缺任一 → 409 continuity_outcome_unknown；
 * - 故障注入：bind 阶段 before_publish fault 与 claim CAS 输家 → 事务回滚，run 仍 failed、台账不残留；
 * - off：原 run 内重置失败步骤，_subtitleEdits 与其他输入原样保留；
 * - 9.5：_resumeLog 不进入连续性输入哈希。
 * 隔离：临时 SQLite（bootstrap 每次新建），fixtures 模板仅写临时目录；fetch 全程桩死；不启动媒体生成；
 * 节级 engine.startRun 桩（不真实执行任何 run）。
 */
```

- [ ] **Step 2: 改写 `9.1① inherit` 用例**

把 9.1① 中从 `const fresh = await runById(body.run.id)` 到用例结尾替换为：

```ts
    assert.equal(body.run.id, src.runId, 'inherit 续跑必须留在原 run')
    const fresh = await runById(src.runId)
    assert.equal(fresh.status, 'queued')
    assert.equal(fresh.resumedFromRunId, null)
    // 继承不重新执行目标步：终态保留 + 持久产物复用 + 元数据指向实际产生的原 run/step
    const step = await stepOf(src.runId, 'write_script')
    assert.equal(step.status, 'succeeded')
    const output = stepOutput(step.output)
    assert.deepEqual(output['asset_ids'], [src.assetId])
    const meta = output['continuity_inherit'] as Record<string, unknown> | undefined
    assert.ok(meta, '目标步必须带 continuity_inherit 元数据')
    assert.equal(meta['originalRunId'], src.runId)
    assert.equal(meta['originalStepId'], src.stepId)
    assert.equal(typeof meta['useId'], 'number')
    // 输入槽位原样保留旧包资产；with_continuity 不被静默关闭
    const input = runInput(fresh)
    assert.deepEqual(input['continuity_context'], [src.approval.document.assetId])
    assert.equal(input['with_continuity'], true)
    assert.equal(fresh.templateSnapshot, (await runById(src.runId)).templateSnapshot)
    // 零模型调用（fake.calls 不变）
    assert.equal(ef.calls(), callsBefore)
    // 旧 context 绑定不挪：台账行仍绑定本 run，且本 run 只有这一条 context 行
    const row = await contextRow(src.approval.contextId)
    assert.equal(row.status, 'bound')
    assert.equal(row.runId, src.runId)
    assert.equal((await db.select().from(records).where(and(eq(records.runId, src.runId), eq(records.rowType, 'context')))).length, 1)
    assert.equal(await countRuns(f.projectId), runsBefore)
    assert.deepEqual(engineGuard.calls, [src.runId])
    // 再次续跑：仍留在同一 run，useId 逐字传递
    await db.update(pipelineRuns).set({ status: 'failed', updatedAt: Date.now() }).where(eq(pipelineRuns.id, src.runId))
    resetEngineCalls()
    const again = await withContinuityIO(ef.io, () => post(resumeUrl(src.runId), {}))
    assert.equal(again.status, 202)
    const againBody = await again.json() as { run: { id: number } }
    assert.equal(againBody.run.id, src.runId)
    const step2 = await stepOf(src.runId, 'write_script')
    assert.equal(step2.status, 'succeeded')
    const inherited = stepOutput(step2.output)['continuity_inherit'] as Record<string, unknown>
    assert.equal(inherited['originalRunId'], src.runId)
    assert.equal(inherited['originalStepId'], src.stepId)
    assert.equal(inherited['useId'], (output['continuity_inherit'] as Record<string, unknown>)['useId'])
    assert.equal(ef.calls(), callsBefore)
    assert.equal(await countRuns(f.projectId), runsBefore)
    assert.deepEqual(engineGuard.calls, [src.runId])
```

- [ ] **Step 3: 改写 `9.1⑤`**

```ts
    const body = await res.json() as { run: { id: number } }
    assert.equal(body.run.id, src.runId)
    const step = await stepOf(src.runId, 'write_script')
    assert.equal(step.status, 'succeeded')
    assert.deepEqual(stepOutput(step.output)['asset_ids'], [src.assetId])
    assert.ok(stepOutput(step.output)['continuity_inherit'])
    assert.equal(ef.calls(), callsBefore)
    const [asset] = await db.select().from(assets).where(eq(assets.id, src.assetId))
    assert.equal(asset!.runId, src.runId)
    assert.deepEqual(engineGuard.calls, [src.runId])
```

- [ ] **Step 4: 改写 `9.1③`**

```ts
    assert.equal(body.run.id, src.runId, 'rerun 续跑必须留在原 run')
    const fresh = await runById(src.runId)
    assert.equal(fresh.status, 'queued')
    assert.equal(fresh.resumedFromRunId, null)
    const input = runInput(fresh)
    assert.deepEqual(input['continuity_context'], [approval.document.assetId])
    assert.equal(input['with_continuity'], true)
    // 目标步回 pending（将重新执行，走 continuity llm 链）
    const step = await stepOf(src.runId, 'write_script')
    assert.equal(step.status, 'pending')
    // 同事务认领：台账行 bound 且指向本 run
    const row = await contextRow(approval.contextId)
    assert.equal(row.status, 'bound')
    assert.equal(row.runId, src.runId)
    assert.equal(await countRuns(f.projectId), runsBefore)
    assert.deepEqual(engineGuard.calls, [src.runId])
    // 已 queued 的 run 再 resume：状态闸 400 bad_status
    const dup = await withContinuityIO(ef.io, () => post(resumeUrl(src.runId), { continuity_approval: approval }))
    assert.equal(dup.status, 400)
    assert.equal(await errCode(dup), 'bad_status')
```

- [ ] **Step 5: 改写 `9.1④` 与 `9.1④b`**

`9.1④` 末尾：

```ts
    const okBody = await ok.json() as { run: { id: number } }
    assert.equal(okBody.run.id, src.runId)
    const row = await contextRow(approval.contextId)
    assert.equal(row.status, 'bound')
    assert.equal(row.runId, src.runId)
    assert.equal(await countRuns(f.projectId), runsBefore)
```

`9.1④b` 末尾：

```ts
    assert.equal(res.status, 202)
    assert.equal(await countRuns(f.projectId), runsBefore)
    assert.deepEqual(engineGuard.calls, [src.runId])
```

- [ ] **Step 6: 改写 `9.2` 故障注入与 CAS 用例**

故障注入用例末尾：

```ts
    assert.notEqual(res.status, 202)
    // 事务回滚：run 仍 failed、无新行、台账仍 frozen 且未指向任何 run
    assert.equal((await runById(src.runId)).status, 'failed')
    assert.equal(await countRuns(f.projectId), runsBefore)
    const row = await contextRow(approval.contextId)
    assert.equal(row.status, 'frozen')
    assert.equal(row.runId, null)
    assert.equal(engineGuard.calls.length, 0)
    // 清除故障后重试成功（同一 run 自愈）
    const retry = await withContinuityIO(ef.io, () => post(resumeUrl(src.runId), { continuity_approval: approval }))
    assert.equal(retry.status, 202)
    const retryBody = await retry.json() as { run: { id: number } }
    assert.equal(retryBody.run.id, src.runId)
    assert.equal((await contextRow(approval.contextId)).runId, src.runId)
```

CAS 输家用例末尾：

```ts
    assert.equal(res.status, 409)
    assert.equal(await errCode(res), 'continuity_context_claimed')
    assert.equal((await runById(src.runId)).status, 'failed')
    assert.equal(await countRuns(f.projectId), runsBefore)
    assert.equal((await contextRow(approval.contextId)).runId, dummy!.id)
    assert.equal(engineGuard.calls.length, 0)
```

- [ ] **Step 7: 改写 `9.4 off`、快照边界、inherit 元数据**

`9.4 off` 从 `const fresh = await runById(body.run.id)` 到用例结尾：

```ts
    assert.equal(body.run.id, src.runId, 'off 续跑必须留在原 run')
    const fresh = await runById(src.runId)
    // 原字段保留（含字幕修订指针），无新 run 的剥离语义
    const input = runInput(fresh)
    assert.equal(input['brief'], '第三集普通源')
    assert.deepEqual(input['_subtitleEdits'], { baseline: '旧指针' })
    assert.equal(input['with_continuity'], undefined)
    assert.equal(input['continuity_context'], undefined)
    assert.equal(fresh.templateSnapshot, (await runById(src.runId)).templateSnapshot)
    // failed 步重置续跑；成功任务保留
    const step = await stepOf(src.runId, 'write_script')
    assert.equal(step.status, 'pending')
    assert.equal(step.input, null)
    assert.equal(step.attempts, 0)
    const tasks = await db.select().from(genTasks).where(eq(genTasks.runId, src.runId))
    assert.equal(tasks.length, 2)
    const pendingTask = tasks.find(x => x.status === 'pending')!
    assert.ok(pendingTask)
    assert.equal(pendingTask.stepId, step.id)
    assert.equal(pendingTask.attempts, 0)
    assert.equal(pendingTask.errorMsg, null)
    const succeededTask = tasks.find(x => x.status === 'succeeded')!
    assert.ok(succeededTask)
    assert.equal(succeededTask.stepId, step.id)
    assert.equal((await db.select().from(records).where(eq(records.runId, src.runId))).length, 0)
    assert.equal(await countRuns(f.projectId), runsBefore)
    assert.deepEqual(engineGuard.calls, [src.runId])
```

快照边界用例中两处 id 断言：

```ts
    assert.equal(legacyBody.run.id, legacy.runId)
    assert.equal((await runById(legacy.runId)).templateSnapshot, null)
    assert.deepEqual(engineGuard.calls, [legacy.runId])
```

inherit 元数据用例：

```ts
    const body = await res.json() as { run: { id: number } }
    assert.equal(body.run.id, src.runId)
    const step = await stepOf(src.runId, 'write_script')
```

- [ ] **Step 8: 改写 `m70/lifecycle.ts` L24/L25**

L24 末尾：

```ts
    assert.equal(body.run.id, runId)
    assert.equal(body.run.resumedFromRunId, null)
    for (const rid of [r1, r2]) {
      const [row] = await db.select().from(records).where(eq(records.id, rid))
      assert.equal(row!.status, 'unknown', '同意只放行本次续跑，遗留台账行不得被顺带翻转')
    }
    assert.ok(engineGuard.calls.includes(runId))
```

L25：

```ts
    assert.equal(body.run.id, runId)
    assert.equal(body.run.resumedFromRunId, null)
    assert.equal(body.run.input['with_continuity'], true)
    assert.equal((await db.select({ id: records.id }).from(records).where(eq(records.runId, runId))).length, 0)
    const [sameStep] = await db.select().from(pipelineSteps).where(and(eq(pipelineSteps.runId, runId), eq(pipelineSteps.stepKey, 'write_script')))
    assert.equal(sameStep!.status, 'succeeded')
```

- [ ] **Step 9: 改写 `probe-m49.ts` G2+G4**

把 `resume:` 段 123-148 行替换为：

```ts
    const first = await callResume(scene.run.id)
    check(first.status === 202, `G2 resume 首跑：202 受理（实际 HTTP ${first.status}）`)
    const body = await first.json() as { run: { id: number }; mode?: string }
    check(body.run.id === scene.run.id && body.mode === 'same_run', 'G2 resume 首跑：在原 run 内继续，不派生新 run')
    const { db, genTasks, pipelineRuns } = scene
    const { pipelineSteps } = await import('../src/db/schema')
    const { eq, and, asc } = await import('drizzle-orm')
    const [same] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, scene.run.id))
    check(same!.resumedFromRunId === null, 'G2 resume 首跑：原 run 不写派生关系')
    const steps = await db.select().from(pipelineSteps).where(eq(pipelineSteps.runId, scene.run.id)).orderBy(asc(pipelineSteps.seq))
    check(steps.length === 2 && steps[0]!.status === 'succeeded' && steps[1]!.status === 'pending',
      `G4 就地重置：原 run 步骤数不变且终态保留/失败重置正确（实际 ${steps.map((s) => s.status).join('/')}）`)
    const [taskSucceeded] = await db.select().from(genTasks).where(and(eq(genTasks.runId, scene.run.id), eq(genTasks.kind, 'text')))
    const [taskPending] = await db.select().from(genTasks).where(and(eq(genTasks.runId, scene.run.id), eq(genTasks.kind, 'audio')))
    check(taskSucceeded?.resultAssetId === 4242, 'G4 就地重置：succeeded 子任务保留 resultAssetId（复用不二次计费）')
    check(taskPending?.status === 'pending' && taskPending.attempts === 0 && taskPending.stepId === steps[1]!.id,
      'G4 就地重置：非终态子任务归零并留在原 step')
    // 已 queued 的 run 二次 resume → 400 bad_status（不再有「活跃派生」概念）
    const second = await callResume(scene.run.id)
    const secondBody = await second.json() as { error?: { code?: string } }
    check(second.status === 400 && secondBody.error?.code === 'bad_status',
      `G2 防双击：同 run 已受理后二次 resume 由状态闸拦截（${second.status}/${secondBody.error?.code}）`)
    // 再次失败后允许继续在原 run 续跑
    await db.update(pipelineRuns).set({ status: 'failed' }).where(eq(pipelineRuns.id, scene.run.id))
    const third = await callResume(scene.run.id)
    const thirdBody = await third.json() as { run?: { id?: number } }
    check(third.status === 202 && thirdBody.run?.id === scene.run.id, `G2 再次失败后仍在原 run 续跑（实际 HTTP ${third.status}）`)
```

### 2.2 实现

- [ ] **Step 10: 先运行探针确认红**

Run:

```bash
cd apps/server
node --import tsx scripts/probe-m70.ts --section=resume
node --import tsx scripts/probe-m70.ts --section=lifecycle
node --import tsx scripts/probe-m49.ts
```

Expected: 多数续跑断言失败在「返回新 run id / 原 run 仍 failed / 步骤被复制」等旧行为上；9.5 已绿。记录失败清单。

- [ ] **Step 11: 修改 `recountBatch` 支持事务执行器**

`apps/server/src/services/batch.ts` 213 行：

```ts
export async function recountBatch(batchId: number, ex: Executor = db): Promise<void> {
  const runs = await ex.select({ status: pipelineRuns.status }).from(pipelineRuns).where(eq(pipelineRuns.batchId, batchId))
  await ex
    .update(batches)
    .set({
      total: runs.length,
      finished: runs.filter((r) => TERMINAL.includes(r.status)).length,
      succeeded: runs.filter((r) => r.status === 'completed').length,
      failed: runs.filter((r) => r.status === 'failed').length,
      updatedAt: Date.now(),
    })
    .where(eq(batches.id, batchId))
}
```

并在文件顶部加入：

```ts
import type { Executor } from './continuity/contract'
```

- [ ] **Step 12: 新建 `apps/server/src/services/run-resume.ts`**

```ts
/**
 * 同 run 断点续跑原语：能安全恢复的失败都回到原 run，不再派生新 run。
 *
 * 事务由调用方持有（prepare → claim → reset 同一事务），提交后由调用方调用
 * startResumedRunInPlace 启动；engine.startRun 绝不放进事务内。
 */
import { and, desc, eq, inArray, ne } from 'drizzle-orm'
import { db } from '../db'
import {
  batches,
  characterConsistencyResults,
  creationSessions,
  genTasks,
  pipelineRuns,
  pipelineSteps,
  qualityGates,
  qualityIssues,
  qualityScores,
  repairRuns,
  type PipelineRun,
} from '../db/schema'
import type { Executor } from './continuity/contract'
import { bindContinuityResume, continuityRerunInput, type ResumeDecision } from './continuity/resume'
import { isAmbiguousSubmitted } from './creation-chat/recipe'
import { activatePausedWorkflow } from './creation-chat/run-link'
import { notifyRunSettled, recountBatch } from './batch'
import { engine } from '../pipeline/engine'
import type { CreationRecipe } from './creation-chat/recipe'

const RESUME_LOG_KEY = '_resumeLog'

export class InPlaceResumeError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: 400 | 404 | 409 | 422,
    message: string,
  ) {
    super(message)
    this.name = 'InPlaceResumeError'
  }
}

/** 可核验重投：供应商侧终态失败，或「已提交但无回执」的受理状态不明任务。 */
export function isResubmittableTask(t: {
  status: string
  attempts: number
  taskId: string | null
  resultAssetId: number | null
}): boolean {
  return t.status === 'failed' || t.status === 'cancelled' || isAmbiguousSubmitted(t)
}

/** 只保留最近 10 条续跑审计，避免 run.input 无限增长。 */
export function appendResumeLog(
  input: Record<string, unknown>,
  entry: Record<string, unknown>,
): Record<string, unknown> {
  const prior = Array.isArray(input[RESUME_LOG_KEY])
    ? (input[RESUME_LOG_KEY] as Record<string, unknown>[])
    : []
  return { ...input, [RESUME_LOG_KEY]: [...prior, entry].slice(-10) }
}

/** 核验重投名单必须属于本 run 且确实可重投；成功或在途任务一律 422。 */
export async function assertResumeTasksEligible(
  ex: Executor,
  runId: number,
  verifiedIds: number[],
): Promise<void> {
  if (!verifiedIds.length) return
  const rows = await ex
    .select()
    .from(genTasks)
    .where(and(eq(genTasks.runId, runId), inArray(genTasks.id, verifiedIds)))
  const byId = new Map(rows.map((t) => [t.id, t]))
  for (const id of verifiedIds) {
    const task = byId.get(id)
    if (!task) throw new InPlaceResumeError('bad_task', 422, `任务 #${id} 不属于该运行，不能核验重投`)
    if (!isResubmittableTask(task)) {
      throw new InPlaceResumeError('bad_task', 422, `任务 #${id} 已成功或仍在途，重新提交会重复计费`)
    }
  }
}

/** 历史派生后继（任意状态）都必须阻断：任务已迁到后继 run，在祖先上续跑会重新付费。 */
export async function assertNoDerivedSuccessor(ex: Executor, runId: number): Promise<void> {
  const [successor] = await ex
    .select({ id: pipelineRuns.id })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.resumedFromRunId, runId))
    .limit(1)
  if (successor) {
    throw new InPlaceResumeError(
      'already_resumed',
      409,
      `该运行已有派生后继 run #${successor.id}；续跑应在链上最新的运行上进行`,
    )
  }
}

/** failed/cancelled → queued 的条件更新；批次已取消不复活。 */
export async function claimRunForResume(ex: Executor, runId: number): Promise<PipelineRun> {
  const [src] = await ex.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId)).limit(1)
  if (!src) throw new InPlaceResumeError('not_found', 404, `run ${runId} 不存在`)
  if (src.batchId !== null) {
    const [batch] = await ex
      .select({ status: batches.status })
      .from(batches)
      .where(eq(batches.id, src.batchId))
      .limit(1)
    if (!batch || batch.status === 'cancelled') {
      throw new InPlaceResumeError('batch_cancelled', 409, '所属批次已取消或不可用；请新建批次恢复制作')
    }
  }
  const t = Date.now()
  const [run] = await ex
    .update(pipelineRuns)
    .set({ status: 'queued', error: null, completedAt: null, currentStepKey: null, updatedAt: t })
    .where(and(eq(pipelineRuns.id, runId), inArray(pipelineRuns.status, ['failed', 'cancelled'])))
    .returning()
  if (!run) {
    throw new InPlaceResumeError('already_resuming', 409, '该运行已被其他恢复请求受理，请刷新后查看')
  }
  return run
}

export interface InPlaceResumeOptions {
  verifiedFailedTaskIds: number[]
  continuity: ResumeDecision
  source: 'run_detail' | 'creation_retry'
  previousError: string | null
  configRepin?: {
    recipe: CreationRecipe
    previousRecipeHash: string
    drift: Array<{ service: string; from: string; to: string | null }>
  }
}

/** 重置步骤/任务、就地改写输入与批准锚点、清理派生评估、重开批次、绑定连续性。 */
export async function resetRunForResume(
  ex: Executor,
  run: PipelineRun,
  opts: InPlaceResumeOptions,
): Promise<void> {
  const t = Date.now()
  const steps = await ex.select().from(pipelineSteps).where(eq(pipelineSteps.runId, run.id))
  const kept = new Set(
    steps.filter((s) => s.status === 'succeeded' || s.status === 'skipped').map((s) => s.id),
  )
  const resetIds = steps.filter((s) => !kept.has(s.id)).map((s) => s.id)
  if (resetIds.length) {
    await ex
      .update(pipelineSteps)
      .set({
        status: 'pending',
        input: null,
        output: null,
        error: null,
        completedAt: null,
        attempts: 0,
        updatedAt: t,
      })
      .where(inArray(pipelineSteps.id, resetIds))
  }
  const tasks = await ex.select().from(genTasks).where(eq(genTasks.runId, run.id))
  const verified = new Set(opts.verifiedFailedTaskIds)
  for (const task of tasks) {
    if (task.stepId !== null && kept.has(task.stepId)) continue
    if (task.status === 'succeeded') continue
    const resubmit = verified.has(task.id)
    await ex
      .update(genTasks)
      .set({
        status: 'pending',
        attempts: 0,
        errorMsg: null,
        completedAt: null,
        ...(resubmit ? { taskId: null, resultAssetId: null } : {}),
        updatedAt: t,
      })
      .where(eq(genTasks.id, task.id))
  }
  let input = JSON.parse(run.input) as Record<string, unknown>
  const previousContextAssetId = Array.isArray(input['continuity_context'])
    ? input['continuity_context'][0]
    : undefined
  if (opts.continuity.kind === 'rerun') {
    input = continuityRerunInput(input, opts.continuity.approval)
  }
  if (opts.configRepin) {
    input['recipe'] = JSON.stringify(opts.configRepin.recipe)
    const [session] = await ex
      .select({ id: creationSessions.id })
      .from(creationSessions)
      .where(eq(creationSessions.runId, run.id))
      .orderBy(desc(creationSessions.id))
      .limit(1)
    if (session) {
      await ex
        .update(creationSessions)
        .set({ approvedPlan: JSON.stringify(opts.configRepin.recipe), updatedAt: t })
        .where(eq(creationSessions.id, session.id))
    }
  }
  input = appendResumeLog(input, {
    at: t,
    source: opts.source,
    mode: 'same_run',
    continuity: {
      kind: opts.continuity.kind,
      ...(opts.continuity.kind === 'rerun'
        ? {
            contextAssetId: opts.continuity.approval.document.assetId,
            contextId: opts.continuity.approval.contextId,
            ...(typeof previousContextAssetId === 'number' ? { previousContextAssetId } : {}),
          }
        : {}),
    },
    ...(opts.configRepin
      ? {
          configRepin: {
            previousRecipeHash: opts.configRepin.previousRecipeHash,
            services: opts.configRepin.drift,
          },
        }
      : {}),
    ...(opts.verifiedFailedTaskIds.length
      ? { verified_failed_task_ids: opts.verifiedFailedTaskIds }
      : {}),
    previous_error: opts.previousError,
  })
  const [updated] = await ex
    .update(pipelineRuns)
    .set({ input: JSON.stringify(input), updatedAt: t })
    .where(eq(pipelineRuns.id, run.id))
    .returning()
  await bindContinuityResume(ex, updated ?? run, opts.continuity)
  // 这些是「针对已失败半成品」的派生评估，重跑后继续展示会与新结果矛盾；review_findings 是用户资产，保留。
  await ex.delete(qualityGates).where(eq(qualityGates.runId, run.id))
  await ex.delete(qualityIssues).where(eq(qualityIssues.runId, run.id))
  await ex.delete(qualityScores).where(eq(qualityScores.runId, run.id))
  await ex.delete(characterConsistencyResults).where(eq(characterConsistencyResults.runId, run.id))
  await ex
    .update(repairRuns)
    .set({ status: 'cancelled', stopReason: 'source_run_resumed', updatedAt: t })
    .where(
      and(
        eq(repairRuns.sourceRunId, run.id),
        inArray(repairRuns.status, ['proposed', 'approved', 'running']),
      ),
    )
  if (run.batchId !== null) {
    await ex
      .update(batches)
      .set({ status: 'running', updatedAt: t })
      .where(and(eq(batches.id, run.batchId), ne(batches.status, 'cancelled')))
    await recountBatch(run.batchId, ex)
  }
}

/** 提交后启动：先激活暂停链；批次 run 交给批次泵以尊重批内并发上限。 */
export async function startResumedRunInPlace(run: PipelineRun): Promise<void> {
  if (run.workflowId !== null) await activatePausedWorkflow(run.workflowId)
  if (run.batchId !== null) {
    await notifyRunSettled(run.id)
    return
  }
  engine.startRun(run.id)
}
```

- [ ] **Step 13: 替换路由普通续跑分支**

`apps/server/src/routes/runs.ts` 顶部增加导入：

```ts
import {
  InPlaceResumeError,
  assertNoDerivedSuccessor,
  assertResumeTasksEligible,
  claimRunForResume,
  isResubmittableTask,
  resetRunForResume,
  startResumedRunInPlace,
} from '../services/run-resume'
```

把 273-338 行（从状态校验到 `return c.json({ run: toRunView(newRun) }, 202)`）替换为：

```ts
  if (!['failed', 'cancelled'].includes(src.status)) {
    throw new HttpError(400, 'bad_status', `仅 failed/cancelled 可续跑（当前 ${src.status}）；如需重跑请直接新建 run`)
  }
  const verifiedFailedTaskIds = parseVerifiedFailedTaskIds(rawBody)
  // 受理状态不明的付费请求对任何 run 都必须先核验（不再只限对话调度来源）。
  const ambiguous = await findAmbiguousTaskIds(runId)
  if (ambiguous.length && !confirmAmbiguous) {
    throw new HttpError(409, 'needs_verification', `存在受理状态不明的付费请求（任务 #${ambiguous.join('、#')}），可能已在供应商侧计费；请先核验，确认后携带 confirm_ambiguous=true 再续跑`)
  }
  // 闸门复查刷新全局上限：startRun 同步读缓存，陈旧缓存会把本应 defer 的 run 拉起
  await refreshGlobalConcurrency()
  // 历史孤儿派生认领保持原逻辑：认领既有 run，零计费、不新建
  const orphan = await findAdoptableOrphan(src)
  if (orphan) {
    const adopted = await db.transaction(async (tx) => {
      const fresh = await adoptDerivedRun(tx, orphan, src)
      if (creationSession) await rebindCreationSession(tx, creationSession, src.id, fresh.id, 'resume-adopt')
      return fresh
    })
    await activatePausedWorkflow(adopted.workflowId)
    if (adopted.status === 'queued' && !engine.isRunning(adopted.id)) engine.startRun(adopted.id)
    await linkEpisode(adopted.projectId, adopted.input, adopted.id)
    return c.json({ run: toRunView(adopted), mode: 'derived' }, 202)
  }
  // 历史派生后继（终态或在途）都阻断：任务已迁走，在祖先上续跑会重复付费
  await assertNoDerivedSuccessor(db, runId)
  // 预算闸门：续跑重新提交失败步骤 = 新付费承诺
  const budgetHit = await checkBudget({ projectId: src.projectId })
  if (budgetHit) throw new HttpError(409, budgetHit.code, budgetHit.message)
  const request = parseResumeContinuityRequest(rawBody)
  let resumed: PipelineRun
  try {
    resumed = await db.transaction(async (tx) => {
      const decision = await prepareContinuityResume(tx, src.id, request)
      await assertResumeTasksEligible(tx, src.id, verifiedFailedTaskIds)
      const run = await claimRunForResume(tx, src.id)
      await resetRunForResume(tx, run, {
        verifiedFailedTaskIds,
        continuity: decision,
        source: 'run_detail',
        previousError: src.error,
      })
      return run
    })
  } catch (err) {
    if (err instanceof ContinuityError) throw new HttpError(err.status, err.code, err.message)
    if (err instanceof InPlaceResumeError) throw new HttpError(err.status, err.code, err.message)
    throw err
  }
  await startResumedRunInPlace(resumed)
  await linkEpisode(resumed.projectId, resumed.input, resumed.id)
  return c.json({ run: toRunView(resumed), mode: 'same_run' }, 202)
```

- [ ] **Step 14: 删除派生复制函数并新增解析器**

删除 `insertResumedRunAndSteps`（341-412 行）与不再使用的 `stripResumeSubtitleEdits`、`ne`、`notInArray` 导入。

在 `parseResumeFlags` 之后新增：

```ts
/** 核验重投名单：正整数、最多 100 个、去重；类型非法 400，空体视为未携带。 */
function parseVerifiedFailedTaskIds(raw: string): number[] {
  if (!raw.trim()) return []
  let body: Record<string, unknown>
  try {
    body = JSON.parse(raw) as Record<string, unknown>
  } catch {
    return []
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return []
  const value = body['verified_failed_task_ids']
  if (value === undefined || value === null) return []
  if (
    !Array.isArray(value) ||
    value.length > 100 ||
    value.some((id) => typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)
  ) {
    throw new HttpError(400, 'bad_input', 'verified_failed_task_ids 需为不超过 100 个的正整数任务 id')
  }
  return [...new Set(value as number[])]
}
```

- [ ] **Step 15: 轻松创作委派分支合并请求名单与确认推导名单**

把 246-253 行替换为：

```ts
    const verifiedFailedTaskIds = parseVerifiedFailedTaskIds(rawBody)
    if (confirmAmbiguous) {
      const tRows = await db
        .select({ id: genTasks.id, status: genTasks.status, attempts: genTasks.attempts, taskId: genTasks.taskId, resultAssetId: genTasks.resultAssetId })
        .from(genTasks)
        .where(eq(genTasks.runId, runId))
      for (const t of tRows) {
        if (isAmbiguousSubmitted(t) && !verifiedFailedTaskIds.includes(t.id)) verifiedFailedTaskIds.push(t.id)
      }
    }
```

并把 `retryCreation` 返回解构改为：

```ts
      const { runId: resumedRunId, mode } = await retryCreation(s.id, {
        runId,
        planHash: s.planHash,
        planRevision: s.planRevision,
        idempotencyKey: randomUUID(),
        verifiedFailedTaskIds,
        acceptConfigDrift,
      })
      const newRun = await findRun(resumedRunId)
```

响应改为：

```ts
      return c.json({ run: toRunView(newRun), mode }, 202)
```

- [ ] **Step 16: 运行探针确认绿**

Run:

```bash
cd apps/server
node --import tsx scripts/probe-m70.ts --section=resume
node --import tsx scripts/probe-m70.ts --section=lifecycle
node --import tsx scripts/probe-m49.ts
```

Expected: 三节全部通过。

- [ ] **Step 17: 类型检查与注释门禁**

Run:

```bash
cd apps/server
node_modules/.bin/tsc --noEmit
node --import tsx scripts/check-comment-pointers.ts
```

Expected: 0 error。

---

## Task 3: 轻松创作 `retryCreation` 同 run

**Files:**
- Modify: `apps/server/src/services/creation-chat/execution.ts:149-242`
- Test: `apps/server/scripts/probes/m44/recovery.ts:44-135`
- Test: `apps/server/scripts/probe-m42.ts:189-264`

**Interfaces:**
- Consumes: Task 2 的 `claimRunForResume`、`resetRunForResume`、`isResubmittableTask`、`startResumedRunInPlace`。
- Produces: `retryCreation(id, raw): Promise<{ runId: number; mode: 'same_run' }>`；`runId` 恒等于请求中的 `runId`。

- [ ] **Step 1: 改写 m44 场景 B**

```ts
    // 场景 B：转写已落原始响应、仅校验未过 → 不被当作结果不明，原 run 内恢复且零联网零重发。
    {
      const f = await seedDialogueRun(plan)
      await setupDialogue({ db, pipelineSteps, genTasks }, plan, f, { status: 'failed', attempts: 1, resultAssetId: f.recipe.sources[0]!.id })
      const before = netCalls
      const res = await retryCreation(f.session.id, { runId: f.run.id, planRevision: f.session.planRevision, planHash: f.session.planHash, idempotencyKey: 'm44-rec-b' })
      const [sameRun] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, f.run.id))
      const videoTasks = await db.select().from(genTasks).where(and(eq(genTasks.runId, f.run.id), eq(genTasks.kind, 'video')))
      const [asrTask] = await db.select().from(genTasks).where(and(eq(genTasks.runId, f.run.id), eq(genTasks.kind, 'asr')))
      check(res.runId === f.run.id && res.mode === 'same_run' && starts === 1 && netCalls === before, '已捕获原始响应的失败转写在同一运行内恢复，不重发请求')
      check(sameRun!.status === 'queued' && videoTasks.filter((t) => t.status === 'succeeded' && t.resultAssetId === f.recipe.sources[0]!.id).length === 4 && asrTask!.status === 'pending' && asrTask!.resultAssetId === f.recipe.sources[0]!.id, '同一运行复用已成功视频、转写回待办并保留已捕获产物')
    }
```

顶部 drizzle 导入改为 `import { and, eq } from 'drizzle-orm'`。

- [ ] **Step 2: 改写 m44 漂移矩阵**

把 119-130 行替换为：

```ts
      if (mode.startsWith('price')) {
        const body = await accepted.json() as { run?: { id: number }; runId?: number }
        const sameId = body.runId ?? body.run?.id ?? -1
        check(accepted.status === 202 && sameId === f.run.id && starts === startsBefore + 1, `${mode}：明确接受后在原运行内继续`)
        const [sameRun] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, f.run.id))
        const recipe = recipeOf(sameRun)!
        check(recipe.asr?.unitPrice === 0.09 && recipe.asr.configHash !== f.recipe.asr!.configHash, `${mode}：原 run 冻结当前 ASR 价格和配置指纹`)
        await assertRecipeSources(sameRun!, recipe)
        const input = JSON.parse(sameRun!.input) as Record<string, unknown>
        const log = input['_resumeLog'] as Array<{ configRepin?: { previousRecipeHash?: string } }>
        check(JSON.parse(String(input['recipe'])).asr.unitPrice === 0.09 && log.length === 1 && typeof log[0]!.configRepin?.previousRecipeHash === 'string', `${mode}：原 run 输入已重钉且审计记录旧 recipe 哈希`)
        const [sessionRow] = await db.select().from(creationSessions).where(eq(creationSessions.id, f.session.id))
        check(JSON.parse(String(sessionRow!.approvedPlan)).asr.unitPrice === 0.09, `${mode}：会话批准锚点已同步刷新`)
      } else {
        check(accepted.status !== 202 && starts === startsBefore, `${mode}：没有可用严格 ASR 时即使确认也不启动`)
      }
```

- [ ] **Step 3: 改写 m42 断言**

- 193 行：`check(runA2.id === runA.id && runA2.templateKey === 'easy-video-review' && started === 3, '审阅会话断点恢复 → 仍在原 run，模板不变（原实现会误拦）')`
- 203 行：`check((await retryCreation(b.sessionId, { ... })).runId === runB.id, '原 easy-video 失败会话仍在原 run 恢复（模板未变，零破坏）')`
- 224 行：`check(resumeC.status === 202 && bodyC.run?.id === runC.id, 'C：干净失败创作 run 专业 resume 委派 retryCreation，在原 run 内继续（免跳会话）')`
- 227 行：`check(resumeC2.status === 409 && String((await resumeC2.json() as { error?: { code?: string } }).error?.code) === 'busy', 'C：同 run 已 queued 后再 resume → 409 busy（状态闸）')`
- 255-259 行：

```ts
        const driftRun = (await resumeDrift.json()) as { run?: { id?: number } }
        check(resumeDrift.status === 202 && driftRun.run?.id === runC5.id, '配置漂移：显式 accept_config_drift 后在原运行内继续（202）')
        const [newRunRow] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, runC5.id))
        const newImg = recipeOf(newRunRow!)!.endpoints.image!
        check(newImg.configHash !== imgPin.configHash && newImg.model === 'probe-img-drifted', '原 run 已按当前配置重钉端点快照（configHash 刷新、model=probe-img-drifted）')
        const driftAnchorErr = await errOf(() => assertRecipeSources(newRunRow!, recipeOf(newRunRow!)!))
        check(driftAnchorErr === null, '配置漂移续跑：原 run 通过执行期 assertRecipeSources 真源锚点校验（approvedPlan 已随重钉同步）')
        const driftLog = JSON.parse(newRunRow!.input)['_resumeLog'] as Array<{ configRepin?: { previousRecipeHash?: string } }>
        check(driftLog.length === 1 && typeof driftLog[0]!.configRepin?.previousRecipeHash === 'string', '配置漂移续跑：旧 recipe 哈希写入 _resumeLog')
```

- [ ] **Step 4: 运行探针确认红**

Run:

```bash
cd apps/server
node --import tsx scripts/probe-m44.ts --section=recovery
node --import tsx scripts/probe-m42.ts
```

Expected: 断言失败于「返回新 run id / 新 run 才有的任务复制 / 原 run input 未改写」。

- [ ] **Step 5: 替换 `retryCreation`**

`apps/server/src/services/creation-chat/execution.ts` 顶部增加：

```ts
import {
  claimRunForResume,
  isResubmittableTask,
  resetRunForResume,
  startResumedRunInPlace,
} from '../run-resume'
```

删除 `createRunRow` 导入（若不再使用）。把 149-242 行整体替换为：

```ts
export async function retryCreation(
  id: number,
  raw: unknown,
): Promise<{ runId: number; mode: 'same_run' }> {
  const request = retryCreationSchema.parse(raw)
  const result = await creationWrite(async () => {
    const s = await sessionRow(id)
    const history = parseJson<RetryLink[]>(s.runHistory, [])
    const prior = history.find((r) => r.key === request.idempotencyKey)
    if (prior) {
      if (prior.from !== request.runId) throw new CreationError('idempotency_conflict', '恢复请求键冲突', 409)
      return { runId: prior.to, mode: 'same_run' as const, start: false, run: null }
    }
    if (s.runId !== request.runId || s.planHash !== request.planHash || s.planRevision !== request.planRevision) {
      throw new CreationError('stale_run', '运行或方案已变化，请刷新', 409)
    }
    await activeProject(s.projectId)
    const [src] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, request.runId))
    if (!src || !['failed', 'cancelled'].includes(src.status) || engine.isRunning(src.id)) {
      throw new CreationError('busy', '请等待在途任务结束后恢复', 409)
    }
    const recipe = recipeOf(src)!
    await assertRecipeSources(src, recipe)
    const previousRecipeHash = recipeHashOf(src)
    const drift: Array<{ service: string; from: string; to: string | null }> = []
    let recipeRewritten = false
    const eps = recipe.endpoints as Record<string, EndpointSnapshot | undefined>
    for (const [service, pin] of Object.entries(recipe.endpoints)) {
      if (!pin) continue
      try {
        await resolveEndpoint(service as 'audio' | 'image' | 'video', pin.provider, pin)
      } catch {
        if (!request.acceptConfigDrift) {
          throw new CreationError('configuration_changed', '已批准实例不可用或配置已变化；确认接受改用当前配置（模型/价格可能不同）后可就地续跑', 409)
        }
        const next = await rePinEndpoint(service as 'audio' | 'image' | 'video', pin)
        if (next.model !== pin.model || next.unitPrice !== pin.unitPrice) {
          drift.push({ service, from: pin.model ?? pin.provider, to: next.model ?? next.provider })
        }
        eps[service] = next
        if (service === 'audio' && recipe.voice) {
          const ep = await resolveAudioEndpoint(pin.provider, { configId: pin.configId })
          const resolved = resolveTtsVoice(ep.providerKey, ep.model, ep.voice || recipe.voice)
          if (resolved.issue) throw new CreationError('voice_incompatible', resolved.issue, 422)
          if (resolved.voice) recipe.voice = resolved.voice
        }
        recipeRewritten = true
      }
    }
    if (recipe.asr) {
      try {
        await resolveStrictAsrEndpoint(recipe.asr)
      } catch {
        if (!request.acceptConfigDrift) {
          throw new CreationError('configuration_changed', '严格 ASR 实例不可用或配置已变化；确认接受改用当前配置后可就地续跑', 409)
        }
        const next = await snapshotStrictAsr()
        if (next.model !== recipe.asr.model || next.unitPrice !== recipe.asr.unitPrice) {
          drift.push({ service: 'asr', from: recipe.asr.model, to: next.model })
        }
        recipe.asr = next
        recipeRewritten = true
      }
    }
    if (recipe.templateHash !== hashJson(loadTemplate(src.templateKey))) {
      throw new CreationError('template_changed', '模板已变化，请复制需求重新规划', 409)
    }
    const tasks = await db.select().from(genTasks).where(eq(genTasks.runId, src.id))
    const resubmittable = new Map(tasks.filter((t) => isResubmittableTask(t)).map((t) => [t.id, t]))
    if (request.verifiedFailedTaskIds.some((tid) => !resubmittable.has(tid))) {
      throw new CreationError('bad_task', '核验任务不属于当前可重投任务', 422)
    }
    // 既无外部任务号又无已捕获产物的请求才需人工核验；已有缓存产物的失败任务确定性复用，不重复付费。
    if (
      tasks.some(
        (t) =>
          t.status !== 'succeeded' &&
          t.attempts > 0 &&
          !t.taskId &&
          !t.resultAssetId &&
          !request.verifiedFailedTaskIds.includes(t.id),
      )
    ) {
      throw new CreationError('needs_verification', '存在受理状态不明的请求，请先在供应商侧核验，不能自动重复提交', 409)
    }
    const pf = parseJson<CreationPreflight>(s.preflight, {} as CreationPreflight)
    if (pf.estimate.unpriced.length && !request.acceptUnpriced) {
      throw new CreationError('unpriced', '恢复仍有未计价项，请显式接受', 409)
    }
    const budget = await checkBudget({ projectId: s.projectId, estimatedCost: remainingCost(recipe, tasks) })
    if (budget) throw new CreationError(budget.code, budget.message, 409)
    const outcome = await db.transaction(async (tx) => {
      const [project] = await tx.select().from(projects).where(and(eq(projects.id, s.projectId), isNull(projects.deletedAt)))
      if (!project) throw new CreationError('project_deleted', '项目已删除', 409)
      const claim = await tx
        .update(creationSessions)
        .set({ status: 'starting' })
        .where(and(eq(creationSessions.id, id), eq(creationSessions.runId, src.id), eq(creationSessions.status, 'started')))
        .returning()
      if (!claim.length) throw new CreationError('conflict', '会话已被恢复，请刷新', 409)
      const run = await claimRunForResume(tx, src.id)
      await resetRunForResume(tx, run, {
        verifiedFailedTaskIds: request.verifiedFailedTaskIds,
        continuity: { kind: 'off' },
        source: 'creation_retry',
        previousError: src.error,
        ...(recipeRewritten
          ? { configRepin: { recipe, previousRecipeHash, drift } }
          : {}),
      })
      history.push({ from: src.id, to: src.id, key: request.idempotencyKey })
      await tx
        .update(creationSessions)
        .set({ status: 'started', runId: src.id, runHistory: JSON.stringify(history), updatedAt: Date.now() })
        .where(eq(creationSessions.id, id))
      await tx.insert(creationMessages).values({
        sessionId: id,
        role: 'assistant',
        content: '已从断点恢复并在原运行内继续；成功任务与产物将复用。有外部任务编号的未完成视频仅恢复查询，除非你明确核实失败并授权重新提交。',
        payload: JSON.stringify({
          kind: 'retry',
          runId: src.id,
          inPlace: true,
          verifiedFailedTaskIds: request.verifiedFailedTaskIds,
          ...(recipeRewritten ? { configDrift: drift } : {}),
        }),
        createdAt: Date.now(),
      })
      return { run: (await tx.select().from(pipelineRuns).where(eq(pipelineRuns.id, src.id)))[0]!, start: true }
    })
    return { runId: src.id, mode: 'same_run' as const, ...outcome }
  })
  if (result.start && result.run) await startResumedRunInPlace(result.run)
  return { runId: result.runId, mode: 'same_run' }
}

/** 旧 recipe 的内容哈希（写审计用）：仅摘要，不复制整份快照。 */
function recipeHashOf(run: { input: string }): string {
  const raw = JSON.parse(run.input) as Record<string, unknown>
  const text = typeof raw['recipe'] === 'string' ? raw['recipe'] : JSON.stringify(raw['recipe'] ?? null)
  return createHash('sha256').update(text).digest('hex')
}
```

顶部增加 `import { createHash } from 'node:crypto'`。若 `resetRunForResume` 内部已按 `creationSessions.runId` 刷新 `approvedPlan`，会话更新行里不要再写 `approvedPlan`，避免两处写同值——保持只有 reset 一处。

- [ ] **Step 6: 运行探针确认绿**

Run:

```bash
cd apps/server
node --import tsx scripts/probe-m44.ts --section=recovery
node --import tsx scripts/probe-m42.ts
```

Expected: 两节全部通过。

- [ ] **Step 7: 类型检查**

Run:

```bash
cd apps/server
node_modules/.bin/tsc --noEmit
```

Expected: 0 error。

---

## Task 4: 运行详情暴露续跑模式与可核验任务

**Files:**
- Modify: `apps/server/src/routes/runs.ts:81-138`
- Test: `apps/server/scripts/probes/m75/chain-resume.ts`

**Interfaces:**
- Consumes: Task 2 的 `isResubmittableTask`；`findAdoptableOrphan(run)`。
- Produces: `GET /runs/:id` 增加 `resumeMode: 'same_run' | 'derived' | null`、`resumeTasks: Array<{ id, kind, label, status, attempts, has_task_id, has_result_asset, resubmittable, error }>`；`ambiguousTaskIds` 对所有 failed/cancelled run 计算。

- [ ] **Step 1: 改写 m75 三个用例**

用例一替换 59-88 行：

```ts
    const newRunId = Number(resumed.data.run.id)
    assert.equal(newRunId, fx.firstRunId, '重跑应留在原 run')
    assert.equal(resumed.data.mode, 'same_run')

    const same = await runOf(fx.firstRunId)
    assert.equal(same.workflow_id, fx.workflowId, '原 run 保持 workflow_id')
    assert.equal(same.workflow_seq, 0, '原 run 保持段序')
    assert.equal(same.chain_kind, 'route', '原 run 保持链种')
    assert.equal(same.resumed_from_run_id, null, '同 run 续跑不写派生关系')

    const session = await sessionOf(fx.sessionId)
    assert.equal(session.run_id, fx.firstRunId, '会话 runId 保持原 run')
    assert.equal(session.workflow_id, fx.workflowId, '会话仍属同一编排链')
    assert.equal(session.status, 'started', `会话应保持制作中（实得 ${session.status}）`)
    const history = JSON.parse(session.run_history ?? '[]') as Array<{ from?: number; to?: number }>
    assert.equal(history.some((h) => h.from === fx.firstRunId && h.to !== fx.firstRunId), false, '同 run 续跑不产生跨 run 历史')
    const kinds = await messageKinds(fx.sessionId)
    assert.equal(kinds.some((p) => p['kind'] === 'resume-link'), false, '同 run 续跑不落跨 run 关联消息')
    assert.equal(await workflowStatus(fx.workflowId), 'active', '重跑后链应恢复 active 以便继续推进')
    assert.ok(startCalls.includes(fx.firstRunId), '原 run 应被重新拉起')

    const detail = await call('GET', `/runs/${fx.firstRunId}`)
    assert.equal(detail.status, 200, `运行详情应 200，实得 ${detail.status}：${detail.body}`)
    assert.equal(detail.data.creationSessionId, fx.sessionId, `运行详情应能解析到会话（实得 ${detail.data.creationSessionId}）`)
    assert.equal(detail.data.run.workflowId, fx.workflowId, '详情应暴露链归属（workflowId）')
    assert.equal(detail.data.run.workflowSeq, 0, '详情应暴露段序（workflowSeq）')
    assert.equal(detail.data.run.chainKind, 'route', '详情应暴露链种（chainKind）')
```

用例二在 `assert.equal(Number(resumed.data.run.id), orphanId, ...)` 后加：

```ts
    assert.equal(resumed.data.mode, 'derived', '孤儿认领应标记 derived')
```

用例三替换 132-136 行：

```ts
    const confirmed = await call('POST', `/runs/${fx.firstRunId}/resume`, { confirm_ambiguous: true })
    assert.equal(confirmed.status, 202, `确认核验后应 202，实得 ${confirmed.status}：${confirmed.body}`)
    assert.equal(Number(confirmed.data.run.id), fx.firstRunId, '确认核验后仍留在原 run')
    const same = await runOf(fx.firstRunId)
    assert.equal(same.workflow_id, fx.workflowId, '同 run 续跑仍保留链归属')
    assert.equal(same.chain_kind, 'route', '同 run 续跑仍保留链种')
```

- [ ] **Step 2: 运行探针确认红**

Run:

```bash
cd apps/server
node --import tsx scripts/probe-m75.ts --section=chain-resume
```

Expected: 用例一/三失败于「返回新 run」；`mode` 字段缺失。

- [ ] **Step 3: 修改 GET 详情**

把 91-102 行的会话反查与 ambiguous 计算替换为：

```ts
  const creationSessionId = (await findCreationSessionForRun(run))?.id ?? null
  const resumableStatus = ['failed', 'cancelled'].includes(run.status)
  const tRows = resumableStatus
    ? await db
        .select({
          id: genTasks.id,
          kind: genTasks.kind,
          status: genTasks.status,
          attempts: genTasks.attempts,
          taskId: genTasks.taskId,
          resultAssetId: genTasks.resultAssetId,
          errorMsg: genTasks.errorMsg,
        })
        .from(genTasks)
        .where(eq(genTasks.runId, run.id))
    : []
  const ambiguousTaskIds = tRows.filter(isAmbiguousSubmitted).map((t) => t.id)
  const resumeNeedsVerification = ambiguousTaskIds.length > 0
  const resumeTasks = tRows
    .filter((t) => t.status !== 'succeeded')
    .map((t) => ({
      id: t.id,
      kind: t.kind,
      label: resumeTaskLabel(t),
      status: t.status,
      attempts: t.attempts,
      has_task_id: t.taskId !== null,
      has_result_asset: t.resultAssetId !== null,
      resubmittable: isResubmittableTask(t),
      error: t.errorMsg,
    }))
  const resumeMode = resumableStatus
    ? (await findAdoptableOrphan(run))
      ? 'derived'
      : 'same_run'
    : null
```

返回体增加：

```ts
    resumeMode,
    resumeTasks,
```

在 `findAmbiguousTaskIds` 附近新增：

```ts
/** 续跑任务标签：供应商任务号与镜头号不在详情面重算，按类型 + 主键自解释。 */
function resumeTaskLabel(t: { id: number; kind: string }): string {
  const kind =
    ({ video: '视频', image: '图像', audio: '音频', asr: '转写', text: '文本' } as Record<string, string>)[t.kind] ?? t.kind
  return `${kind}任务 #${t.id}`
}
```

- [ ] **Step 4: 运行探针确认绿**

Run:

```bash
cd apps/server
node --import tsx scripts/probe-m75.ts --section=chain-resume
```

Expected: 全部通过。

- [ ] **Step 5: 类型检查**

Run:

```bash
cd apps/server
node_modules/.bin/tsc --noEmit
```

Expected: 0 error。

---

## Task 5: 前端同 run 确认与核验重投

**Files:**
- Modify: `apps/web/src/lib/types/base.ts`
- Modify: `apps/web/src/lib/api/runs.ts`
- Modify: `apps/web/src/lib/continuity-entry.ts`
- Modify: `apps/web/src/lib/confirm.ts`
- Modify: `apps/web/src/views/run-detail/use-run-detail.ts:348-363`
- Modify: `apps/web/src/views/canvas/index.vue:399-414`
- Modify: `apps/web/src/lib/types/creation-chat.ts`
- Modify: `apps/server/src/services/creation-chat/projection.ts:167-172, 208-219`
- Modify: `apps/web/src/views/easy-create/CreationProgress.vue`
- Test: `apps/server/scripts/probes/m44/recovery.ts:140-320`

**Interfaces:**
- Consumes: Task 4 的 `resumeMode`/`resumeTasks`；Task 2 的 `verified_failed_task_ids` 与 `mode`。
- Produces: 确认面发送 `verified_failed_task_ids`；同 run 返回不导航；轻松创作面板可勾选有编号失败任务。

- [ ] **Step 1: 扩展类型与 API**

`apps/web/src/lib/types/base.ts` 在 `RunDetail` 前新增：

```ts
/** 断点续跑可核验重投任务（与 GET /runs/:id 的 resumeTasks 契约一致）。 */
export interface ResumeTaskItem {
  id: number
  kind: string
  label: string
  status: string
  attempts: number
  has_task_id: boolean
  has_result_asset: boolean
  resubmittable: boolean
  error: string | null
}
```

`RunDetail` 内增加：

```ts
  resumeMode?: 'same_run' | 'derived' | null
  resumeTasks?: ResumeTaskItem[]
```

`apps/web/src/lib/api/runs.ts`：

```ts
export interface RunResumeBody extends Record<string, unknown> {
  continuity_approval?: Approval
  unknown_use_id?: number
  accept_possible_duplicate_cost?: true
  /** 用户已核实供应商侧失败、授权重新提交的任务 id。 */
  verified_failed_task_ids?: number[]
}
```

`runApi.resume` 返回类型改为：

```ts
  resume: (id: number, body?: RunResumeBody) =>
    api.post<{ run: Run; mode: 'same_run' | 'derived' }>(
      `/api/v1/runs/${id}/resume`,
      body ?? {},
    ),
```

`apps/web/src/lib/continuity-entry.ts` 的 `ResumeRunRequest` 增加：

```ts
  /** 用户已核实失败、允许重新提交的任务 id（有编号任务默认仅恢复查询） */
  verifiedFailedTaskIds?: number[]
```

`resumeRunBody` 在 `const body` 后加入：

```ts
  if (req.verifiedFailedTaskIds?.length) {
    body['verified_failed_task_ids'] = req.verifiedFailedTaskIds
  }
```

- [ ] **Step 2: 改确认文案与请求体**

`apps/web/src/lib/confirm.ts`：

基础 notes 改为：

```ts
  const notes = [
    `将在运行 #${id} 内从失败步骤继续，已完成步骤与产物保留；后续制作可能产生费用。`,
  ]
```

`inherit` 备注保持（但改为「同一运行」）：

```ts
      '源运行已持久继承前集承接包：本次免费复用同一继承证据，不重新冻结；仍在同一运行内继续。',
```

`rerun` 的面板不可冻结错误文案保持；`notes` 最后一条改为：

```ts
    notes.push(`本次续跑将用批准的承接包更新连续性输入，仍在运行 #${id} 内继续（冻结免费，实际制作可能产生费用）。`)
```

在 `const ok = await confirmDialog(...)` 之前插入：

```ts
  const resubmittable = (detail.resumeTasks ?? []).filter((t) => t.resubmittable)
  if (resubmittable.length) {
    notes.push(
      `以下任务已提交但失败，重新提交可能再次产生费用：${resubmittable
        .map((t) => `${t.label}（${t.status}；${t.error ?? '无错误信息'}）`)
        .join('；')}。`,
    )
  }
```

在 `resumeRun` 调用参数中增加：

```ts
      verifiedFailedTaskIds: resubmittable.map((t) => t.id),
```

- [ ] **Step 3: 同 id 不导航**

`apps/web/src/views/run-detail/use-run-detail.ts`：

```ts
      const res = await confirmRunResume(runId, isCurrent)
      if (res && isCurrent() && res.run.id !== runId)
        void router.push(`/runs/${res.run.id}`)
```

`apps/web/src/views/canvas/index.vue`：

```ts
    const res = await confirmRunResume(id, isCurrent)
    if (res && isCurrent() && res.run.id !== id) goRun(res.run.id)
```

- [ ] **Step 4: 服务端投影增加 status 与可重投清单**

`apps/server/src/services/creation-chat/projection.ts` 的 `uncertainTasks` map 返回增加：

```ts
      status: t.status,
```

`recovery` 增加：

```ts
      resubmitTasks: uncertainTasks
        .filter((t) => t.hasExternalId && ['failed', 'cancelled'].includes(t.status))
        .map((t) => ({ id: t.id, label: t.label })),
```

`apps/web/src/lib/types/creation-chat.ts`：

```ts
export interface CreationUncertainTask {
  id: number
  kind: string
  provider: string
  hasExternalId: boolean
  label: string
  status: string
}
```

`CreationProgress.recovery` 增加：

```ts
  resubmitTasks?: Array<{ id: number; label: string }>
```

- [ ] **Step 5: CreationProgress 增加可选核验勾选**

`apps/web/src/views/easy-create/CreationProgress.vue` 脚本：

```ts
const resubmitVerifiedIds = ref<number[]>([])
const resubmitTasks = computed(() => recovery.value?.resubmitTasks ?? [])
```

在 watch 重置块中加入：

```ts
    resubmitVerifiedIds.value = []
```

新增：

```ts
function toggleVerified(id: number): void {
  const i = resubmitVerifiedIds.value.indexOf(id)
  if (i >= 0) resubmitVerifiedIds.value.splice(i, 1)
  else resubmitVerifiedIds.value.push(id)
}
```

`onRetry` 改为：

```ts
async function onRetry(): Promise<void> {
  if (canRetry.value)
    await props.s.retry(
      [...new Set([...resubmitIds.value, ...resubmitVerifiedIds.value])],
      acceptUnpriced.value,
      acceptConfigDrift.value,
    )
}
```

模板中「有编号未完成任务默认恢复查询」段落之后插入：

```vue
    <div v-if="resubmitTasks.length" class="ec-recovery-verify">
      <p class="muted">
        以下 {{ resubmitTasks.length }} 个有编号任务已在供应商侧失败；
        勾选即授权重新提交（可能再次计费）。
      </p>
      <label v-for="task in resubmitTasks" :key="task.id" class="check-row">
        <input
          type="checkbox"
          :checked="resubmitVerifiedIds.includes(task.id)"
          @change="toggleVerified(task.id)"
        />
        {{ task.label }}（已核实失败）
      </label>
    </div>
```

- [ ] **Step 6: 改 m44 前端恢复探针**

在 `probeRecoveryClient` 中：

1. `rd` 初始值增加：

```ts
  let rd = {
    run: { id: 41, status: 'failed' },
    steps: [],
    creationSessionId: 7,
    resumeConfigDrift: drift,
    continuityResume: { kind: 'off' },
    resumeMode: 'same_run',
    resumeTasks: [
      { id: 7, kind: 'video', label: '视频任务 #7', status: 'failed', attempts: 1, has_task_id: true, has_result_asset: false, resubmittable: true, error: '供应商失败' },
    ],
  } as unknown as RunDetail
```

2. 在「明确接受才传配置确认」检查之后加：

```ts
    check(
      Array.isArray(posts[0]!.verified_failed_task_ids) &&
        (posts[0]!.verified_failed_task_ids as number[]).includes(7),
      '有编号且已失败的任务在确认后作为核验重投名单上送',
    )
```

3. 在两个页面恢复循环中，导航检查之后追加同 id 分支（放在 `finally` 前）：

```ts
        const resumeStub = runApi.resume
        runApi.resume = async () => ({ run: { ...rd.run, id: 41 }, mode: 'same_run' })
        try {
          action = page.resumeRun(); await tick(); confirm.settleConfirm(true); await action
          check(navigations.length === 1, `${entry}：返回同一 run 不重复导航`)
        } finally {
          runApi.resume = resumeStub
        }
```

4. SFC 断言块增加：

```ts
      detail.progress!.uncertainTasks = [
        { id: 7, kind: 'video', provider: 'fixture', hasExternalId: true, label: '视频任务 #7', status: 'failed' },
      ]
      detail.progress!.recovery = {
        ...detail.progress!.recovery!,
        resubmitTasks: [{ id: 7, label: '视频任务 #7' }],
      }
      seed()
      ui.resubmitVerifiedIds.value = [7]
      const retry0 = s.retry
      let merged: number[] = []
      s.retry = async (ids) => { merged = ids; return 42 }
      try {
        await ui.onRetry()
        check(merged.includes(7), '恢复面板将已核实失败的有编号任务并入重投名单')
      } finally {
        s.retry = retry0
      }
```

- [ ] **Step 7: 运行探针确认红→绿**

Run:

```bash
cd apps/server
node --import tsx scripts/probe-m44.ts --section=recovery
```

Expected（实现前）：`resumeTasks` 未上送、同 id 仍导航、`resubmitVerifiedIds` 不存在。实现后全部通过。

- [ ] **Step 8: 前端类型检查**

Run:

```bash
cd apps/web
node_modules/.bin/vue-tsc --noEmit
```

Expected: 0 error。

---

## Task 6: 文档回写与全量回归

**Files:**
- Modify: `docs/getting-started.md`（断点续跑段落）
- Modify: `docs/acceptance.md`（M4 / M22 / M49 行）
- Modify: `docs/milestones.md`（M2 / M49 行）

**Interfaces:**
- Consumes: 前 5 个任务完成后的实际行为。
- Produces: 文档与实现一致；全量探针、类型检查、注释门禁通过。

- [ ] **Step 1: 回写文档**

`docs/getting-started.md`：检索「断点续跑」，把「新建续跑运行 / 派生 run」改为：

```markdown
断点续跑在原运行内继续：成功步骤与产物保留，失败步骤重置；配置漂移需显式接受后按当前配置重钉端点，
连续性目标步需重跑时携带批准的承接包。只有模板已变化、所属批次已取消或存在历史派生后继时才阻断。
```

`docs/acceptance.md`：M4 第 2 条、M22「派生新 run」、M49 续跑描述按同一口径改写；保留历史记录段落不动。

`docs/milestones.md`：M2/M49 增加一句：

```markdown
断点续跑改为原 run 内继续；历史孤儿派生 run 仅做认领，不再新建。
```

- [ ] **Step 2: 全量探针回归**

Run:

```bash
cd apps/server
node --import tsx scripts/run-probes.ts --fail-fast
```

Expected: 全部通过。若出现非本次改动导致的既有失败，记录文件与首个失败断言，不得放宽判据。

- [ ] **Step 3: 服务端类型检查与注释门禁**

Run:

```bash
cd apps/server
node_modules/.bin/tsc --noEmit
node --import tsx scripts/check-comment-pointers.ts
```

Expected: 0 error。

- [ ] **Step 4: 前端类型检查与构建**

Run:

```bash
cd apps/web
node_modules/.bin/vue-tsc --noEmit
node_modules/.bin/vite build
```

Expected: 0 error，构建成功。

- [ ] **Step 5: 接口与行为终验清单**

逐项确认真实输出，而不是凭记忆勾选：

```text
[ ] POST /runs/:id/resume 普通续跑返回同一个 run.id 且 mode='same_run'
[ ] 配置漂移接受后 run.input.recipe 与 creationSessions.approvedPlan 同步刷新，_resumeLog 记录旧哈希
[ ] 连续性 rerun 后 continuity_context 换成新包，台账 runId 仍为本 run
[ ] 有 taskId 的终态失败任务只有列入 verified_failed_task_ids 才清空 taskId/resultAssetId
[ ] 已成功任务、产物、用量记录在续跑后不变
[ ] 批次取消 409 batch_cancelled；派生后继 409 already_resumed；并发 409 already_resuming
[ ] 质量门禁/问题/评分/一致性结果被清理，review_findings 保留
[ ] GET /runs/:id 的 resumeMode/resumeTasks 与 POST 行为一致
[ ] 前端返回同一 run 只刷新详情不导航；有编号失败任务可勾选重投
```

- [ ] **Step 6: 真实链路验收（需单独确认费用）**

在 run #144 所属项目验证前，先向用户说明会产生供应商费用并取得明确同意。流程：轻松创作进度勾选已失败视频任务 → 恢复 → 确认仍是 run #144 → 成功产物复用、失败步骤继续执行。

未取得确认前不得执行该步骤，也不得把本步骤标记为完成。

---

## 自审记录

- **Spec 覆盖**：设计 §2.2 决策表逐行对应 Task 2/3；§3.1-§3.6 对应 Task 2 的 claim/reset/`_resumeLog` 与 Task 1；§4 副作用对应 `resetRunForResume` 与 `startResumedRunInPlace`；§5.1-§5.4 对应 Task 2/3；§6 API 对应 Task 4；§7 前端对应 Task 5；§8 探针对应 Task 2/3/4/5；§10 验收对应 Task 6。
- **无占位符**：所有代码步骤给出完整实现或完整替换块；探针步骤给出完整断言。
- **类型一致**：`InPlaceResumeOptions`、`isResubmittableTask`、`ResumeTaskItem`、`verified_failed_task_ids`、`mode` 在服务端与前端使用同一命名与形状。
- **执行约束**：不提交 Git；不运行 prettier；真实链路验收单列并需用户费用确认。
