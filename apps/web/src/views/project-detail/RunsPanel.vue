<script setup lang="ts">
import Icon from '../../components/common/Icon.vue'
import Select from '../../components/common/Select.vue'
import {
  runStatus,
  fmtTimeShort,
  fmtMs,
  fmtCost,
  batchStatus,
  inputSummary,
} from '../../lib/format'
import type { Batch, Run } from '../../lib/types'
import type { ProjectDetailApi } from './use-project-detail'
import WaitingRunsBanner from './WaitingRunsBanner.vue'

const props = defineProps<{ s: ProjectDetailApi }>()
const {
  router,
  activeTab,
  runs,
  batches,
  coreErr,
  RUN_FILTERS,
  RUN_LIMIT,
  BATCH_LIMIT,
  PAGE_SIZE,
  runFilter,
  rowPage,
  waitingRuns,
  topRows,
  rowPageCount,
  expanded,
  toggleBatch,
  pagedRows,
  expandedChains,
  isChainHead,
  chainHistory,
  toggleChain,
  tplName,
  errOf,
  runCosts,
  runDeletable,
  deleteRunRow,
  deleteBatchRow,
} = props.s

const runFilterOptions = RUN_FILTERS.map((f) => ({
  value: f.v,
  label: f.t,
}))

/** 步骤圆点：按真实步骤状态计数铺点（最多 16 枚，超出只保留文字摘要） */
function dotsOf(run: Run): string[] {
  const p = run.stepProgress
  if (!p || p.total <= 0) return []
  const out: string[] = []
  for (let i = 0; i < p.succeeded; i++) out.push('ok')
  for (let i = 0; i < p.skipped; i++) out.push('skip')
  for (let i = 0; i < p.cancelled; i++) out.push('cancel')
  for (let i = 0; i < p.failed; i++) out.push('bad')
  const rest = Math.max(0, p.total - p.done)
  for (let i = 0; i < rest; i++)
    out.push(run.status === 'running' ? 'run' : 'pending')
  return out.slice(0, 16)
}

function progressText(run: Run): string {
  const parts: string[] = []
  if (run.summary?.stepCount) parts.push(`共 ${run.summary.stepCount} 步`)
  else if (run.stepProgress?.total && run.status !== 'running')
    parts.push(`共 ${run.stepProgress.total} 步`)
  if (run.status === 'running' && run.stepProgress?.total)
    parts.push(`${run.stepProgress.done}/${run.stepProgress.total} 步`)
  if (run.summary?.durationMs) parts.push(fmtMs(run.summary.durationMs))
  const cost = runCosts.value[run.id]
  if (cost !== undefined) parts.push(fmtCost(cost))
  if (!parts.length && run.status === 'running') parts.push('执行中…')
  return parts.join(' · ')
}

/** 时间列两行：起点 +（有终态时）终点；同一天只补 HH:mm */
function timeStart(run: Run): string {
  return fmtTimeShort(run.startedAt ?? run.createdAt)
}

function timeEnd(run: Run): string {
  if (!run.completedAt) return ''
  const s = timeStart(run)
  const e = fmtTimeShort(run.completedAt)
  return s.slice(0, 5) === e.slice(0, 5) ? e.slice(6) : e
}

function batchSummary(b: Batch): string {
  const parts = [`${b.finished}/${b.total} 完成`]
  if (b.failed) parts.push(`失败 ${b.failed}`)
  else if (b.succeeded) parts.push(`成功 ${b.succeeded}`)
  return parts.join(' · ')
}
</script>

<template>
  <section
    v-show="activeTab === 'runs'"
    class="runs-wrap"
    role="tabpanel"
    aria-labelledby="ptab-runs"
  >
    <WaitingRunsBanner :runs="waitingRuns" :tpl-name="tplName" />

    <div v-if="coreErr" class="err-text">{{ coreErr }}</div>

    <!-- 批次与运行：单表合并（批次行可展开批内运行；子运行并入批次行下） -->
    <div class="panel block">
      <div class="bh">
        <span class="bt">批次与运行</span>
        <span class="muted">{{ topRows.length }} 条记录</span>
        <Select
          v-model="runFilter"
          class="filter"
          :options="runFilterOptions"
          aria-label="按状态筛选运行"
        />
      </div>
      <div class="tbl-scroll">
        <table class="tbl">
          <thead>
            <tr>
              <th>批次 / 运行</th>
              <th>状态</th>
              <th>模板</th>
              <th>进度 · 耗时 · 费用</th>
              <th>时间</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="row in pagedRows" :key="row.key">
              <!-- 批次行：点击展开/收起批内运行，「详情」进批次页 -->
              <tr
                v-if="row.kind === 'batch'"
                class="rrow batch"
                @click="toggleBatch(row.batch.id)"
              >
                <td>
                  <button
                    class="bexp"
                    type="button"
                    :aria-expanded="expanded.has(row.batch.id)"
                    :aria-label="`展开或收起批次「${row.batch.name}」的批内运行`"
                    :title="
                      expanded.has(row.batch.id)
                        ? '收起批内运行'
                        : '展开批内运行'
                    "
                  >
                    <Icon name="chevron-right" :size="12" :stroke-width="2.2" />
                    <span class="bname">{{ row.batch.name }}</span>
                  </button>
                </td>
                <td>
                  <span
                    class="rstat"
                    :class="batchStatus(row.batch.status).cls"
                  >
                    <span class="rdot" aria-hidden="true" />
                    {{ batchStatus(row.batch.status).text }}
                  </span>
                </td>
                <td>
                  <span class="tpl-chip">{{
                    tplName(row.batch.templateKey)
                  }}</span>
                </td>
                <td class="sum">{{ batchSummary(row.batch) }}</td>
                <td class="rtime">
                  <span>更新 {{ fmtTimeShort(row.batch.updatedAt) }}</span>
                </td>
                <td @click.stop>
                  <div class="ops">
                    <button
                      v-if="row.batch.status !== 'running'"
                      class="btn xs danger-ghost"
                      title="删除批次及其批内全部运行记录（产物素材保留）"
                      @click="deleteBatchRow(row.batch)"
                    >
                      删除
                    </button>
                    <RouterLink class="go" :to="`/batches/${row.batch.id}`"
                      >详情</RouterLink
                    >
                  </div>
                </td>
              </tr>

              <!-- 批内子运行：缩进 + 批内序号，点击进运行详情 -->
              <tr
                v-else-if="row.kind === 'child'"
                class="rrow child"
                @click="router.push(`/runs/${row.run.id}`)"
              >
                <td class="mono cid">└ #{{ row.run.id }}</td>
                <td>
                  <span class="rstat" :class="runStatus(row.run.status).cls">
                    <span class="rdot" aria-hidden="true" />
                    {{ runStatus(row.run.status).text }}
                  </span>
                </td>
                <td class="muted tpl-chip">
                  批内 #{{ row.run.batchSeq ?? '—' }}
                </td>
                <td class="sum">
                  <span
                    v-if="errOf(row.run)"
                    class="em"
                    :title="row.run.error ?? ''"
                    >{{ errOf(row.run) }}</span
                  >
                  <span v-else class="muted">{{
                    inputSummary(row.run.input)
                  }}</span>
                </td>
                <td class="rtime">
                  <span>{{ timeStart(row.run) }}</span>
                  <span v-if="timeEnd(row.run)" class="muted"
                    >→ {{ timeEnd(row.run) }}</span
                  >
                </td>
                <td @click.stop>
                  <div class="ops">
                    <button
                      v-if="runDeletable(row.run)"
                      class="btn xs danger-ghost"
                      title="删除该运行记录（产物素材保留）"
                      @click="deleteRunRow(row.run)"
                    >
                      删除
                    </button>
                    <RouterLink class="go" :to="`/runs/${row.run.id}`"
                      >详情</RouterLink
                    >
                  </div>
                </td>
              </tr>

              <!-- 续跑历史子行：被取代的旧 run（产物已按引用并入 head，删除仅清记录） -->
              <tr
                v-else-if="row.kind === 'resume-child'"
                class="rrow child"
                @click="router.push(`/runs/${row.run.id}`)"
              >
                <td class="mono cid">└ #{{ row.run.id }}</td>
                <td>
                  <span class="rstat" :class="runStatus(row.run.status).cls">
                    <span class="rdot" aria-hidden="true" />
                    {{ runStatus(row.run.status).text }}
                  </span>
                </td>
                <td class="muted tpl-chip">续跑记录</td>
                <td class="sum">
                  <span
                    v-if="errOf(row.run)"
                    class="em"
                    :title="row.run.error ?? ''"
                    >{{ errOf(row.run) }}</span
                  >
                  <span v-else class="muted">{{
                    inputSummary(row.run.input)
                  }}</span>
                </td>
                <td class="rtime">
                  <span>{{ timeStart(row.run) }}</span>
                  <span v-if="timeEnd(row.run)" class="muted"
                    >→ {{ timeEnd(row.run) }}</span
                  >
                </td>
                <td @click.stop>
                  <div class="ops">
                    <button
                      v-if="runDeletable(row.run)"
                      class="btn xs danger-ghost"
                      title="删除该运行记录（产物素材保留）"
                      @click="deleteRunRow(row.run)"
                    >
                      删除
                    </button>
                    <RouterLink class="go" :to="`/runs/${row.run.id}`"
                      >详情</RouterLink
                    >
                  </div>
                </td>
              </tr>

              <!-- 独立运行行（续跑链 head 可展开历史） -->
              <tr
                v-else-if="row.kind === 'run'"
                class="rrow run"
                @click="router.push(`/runs/${row.run.id}`)"
              >
                <td class="mono rid-cell">
                  <button
                    v-if="isChainHead(row.run)"
                    class="bexp cexp"
                    type="button"
                    :aria-expanded="expandedChains.has(row.run.id)"
                    :aria-label="`展开或收起 #${row.run.id} 的历史续跑记录`"
                    :title="
                      expandedChains.has(row.run.id)
                        ? '收起历史续跑'
                        : '展开历史续跑'
                    "
                    @click.stop="toggleChain(row.run.id)"
                  >
                    <Icon name="chevron-right" :size="12" :stroke-width="2.2" />
                  </button>
                  <span class="rid">#{{ row.run.id }}</span>
                </td>
                <td>
                  <div class="st-col">
                    <span class="rstat" :class="runStatus(row.run.status).cls">
                      <span class="rdot" aria-hidden="true" />
                      {{ runStatus(row.run.status).text }}
                    </span>
                    <button
                      v-if="isChainHead(row.run)"
                      class="resume-note"
                      type="button"
                      title="同一创作任务的断点续跑历史（已折叠，点击展开）"
                      @click.stop="toggleChain(row.run.id)"
                    >
                      已重跑 {{ chainHistory(row.run.id).length }} 次
                    </button>
                  </div>
                </td>
                <td>
                  <span class="tpl-chip">{{
                    tplName(row.run.templateKey)
                  }}</span>
                </td>
                <td class="sum-cell">
                  <span
                    v-if="errOf(row.run)"
                    class="em"
                    :title="row.run.error ?? ''"
                    >{{ errOf(row.run) }}</span
                  >
                  <template v-else>
                    <div
                      v-if="dotsOf(row.run).length"
                      class="dots"
                      aria-hidden="true"
                    >
                      <span
                        v-for="(d, i) in dotsOf(row.run)"
                        :key="i"
                        class="sdot"
                        :class="d"
                      />
                    </div>
                    <div class="sum">{{ progressText(row.run) }}</div>
                  </template>
                </td>
                <td class="rtime">
                  <span>{{ timeStart(row.run) }}</span>
                  <span v-if="timeEnd(row.run)" class="muted"
                    >→ {{ timeEnd(row.run) }}</span
                  >
                </td>
                <td @click.stop>
                  <div class="ops">
                    <button
                      v-if="runDeletable(row.run)"
                      class="btn xs danger-ghost"
                      title="删除该运行记录（产物素材保留）"
                      @click="deleteRunRow(row.run)"
                    >
                      删除
                    </button>
                    <RouterLink class="go" :to="`/runs/${row.run.id}`"
                      >详情</RouterLink
                    >
                  </div>
                </td>
              </tr>

              <!-- 加载窗口提示行 -->
              <tr v-else-if="row.kind === 'note'">
                <td colspan="6">
                  <div class="note">
                    {{ row.text }}
                    <RouterLink :to="`/batches/${row.batchId}`"
                      >批次详情 →</RouterLink
                    >
                  </div>
                </td>
              </tr>
            </template>
            <tr v-if="!pagedRows.length">
              <td colspan="6">
                <div class="empty" style="padding: 24px 0">
                  {{
                    runs.length || batches.length
                      ? '该筛选条件下暂无记录'
                      : '尚未运行——点右上「启动流水线」开始'
                  }}
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="topRows.length > PAGE_SIZE" class="pager">
        <button class="btn sm" :disabled="rowPage <= 1" @click="rowPage--">
          上一页
        </button>
        <span class="muted mono">第 {{ rowPage }} / {{ rowPageCount }} 页</span>
        <button
          class="btn sm"
          :disabled="rowPage >= rowPageCount"
          @click="rowPage++"
        >
          下一页
        </button>
      </div>
      <div v-if="runs.length >= RUN_LIMIT" class="muted trunc">
        仅显示最近 {{ RUN_LIMIT }} 次运行（接口上限）
      </div>
      <div v-if="batches.length >= BATCH_LIMIT" class="muted trunc">
        仅显示最近 {{ BATCH_LIMIT }} 个批次（接口上限）
      </div>
    </div>
  </section>
</template>

<style scoped>
.runs-wrap {
  min-width: 0;
}

/* ---------- 区块 ---------- */
.block {
  padding: 14px 16px 14px;
  margin-bottom: 14px;
}

.bh {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 6px;
}

.bt {
  font-weight: 700;
  font-size: 15px;
}

.filter {
  margin-left: auto;
  width: 110px;
  font-size: 12px;
}

.filter :deep(.u-select-trigger) {
  padding: 4px 8px;
  border-radius: 8px;
}

/* 列表窗口钳高：整页已定高，这一栏仍会被分页行（单页 20 条 × 行高实测约 55）
   与批次展开出来的子运行行顶到一千多像素，把同栏的剧集地图和右栏整块挤出首屏。
   44dvh 让矮屏（缩放后的笔记本）按比例收，430px 给高屏封顶，免得一屏只剩表格；
   钳高后多出的行走内滚，翻页条留在窗口外不受影响。
   横向滚动是窄列下表格本来就需要的，两条轴都显式写出，不靠一侧把另一侧带成 auto */
.tbl-scroll {
  overflow-x: auto;
  overflow-y: auto;
  max-height: min(44dvh, 430px);
  overscroll-behavior: contain;
}

/* 纵向滚动落在这里之后，表头要钉在同一滚动容器的顶边，否则滚几行列名就没了。
   边框下沿的线在 collapse 模型里不跟随 sticky（滚起来会掉在原始位置），
   改用内阴影描边、原边框只留占位 */
.tbl-scroll thead th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--panel);
  border-bottom-color: transparent;
  box-shadow: inset 0 -1px 0 var(--border);
}

.tbl th {
  white-space: nowrap;
}

.rrow {
  cursor: pointer;
}

/* ---------- 批次行（可展开）/ 批内子运行行 ---------- */
.rrow.batch td {
  background: rgb(148 163 184 / 6%);
}

.rrow.batch:hover td {
  background: var(--hover);
}

.bexp {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
  color: inherit;
  cursor: pointer;
}

.bexp .ic {
  color: var(--text-3);
  transition: transform 0.15s ease-out;
}

.bexp[aria-expanded='true'] .ic {
  transform: rotate(90deg);
}

.bname {
  font-weight: 600;
}

.child .cid {
  padding-left: 26px;
}

.rid-cell {
  white-space: nowrap;
}

.rid {
  font-family: var(--mono);
  font-size: 13px;
  color: var(--text);
}

.cexp {
  vertical-align: middle;
  margin-right: 2px;
}

.st-col {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.rstat {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-2);
  white-space: nowrap;
}

.rdot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-3);
}

.rstat.completed {
  color: var(--ok);
}

.rstat.completed .rdot {
  background: var(--ok);
}

.rstat.running {
  color: var(--run);
}

.rstat.running .rdot {
  background: var(--run);
}

.rstat.failed {
  color: var(--bad);
}

.rstat.failed .rdot {
  background: var(--bad);
}

.rstat.waiting_input,
.rstat.queued,
.rstat.partial_failed {
  color: var(--warn);
}

.rstat.waiting_input .rdot,
.rstat.queued .rdot,
.rstat.partial_failed .rdot {
  background: var(--warn);
}

.resume-note {
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
  font-size: 11px;
  color: var(--text-3);
  cursor: pointer;
  text-align: left;
}

.resume-note:hover {
  color: var(--accent-h);
}

.tpl-chip {
  display: inline-block;
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--chip-bg);
  color: var(--text-2);
  font-size: 11.5px;
  white-space: nowrap;
}

.sum-cell {
  max-width: 300px;
}

.sum {
  max-width: 300px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}

.dots {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 4px;
}

.sdot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-3);
  opacity: 0.55;
}

.sdot.ok {
  background: var(--ok);
  opacity: 1;
}

.sdot.bad {
  background: var(--bad);
  opacity: 1;
}

.sdot.run {
  background: var(--run);
  opacity: 1;
}

.sdot.skip,
.sdot.cancel {
  background: var(--text-3);
  opacity: 0.8;
}

.rtime {
  display: flex;
  flex-direction: column;
  gap: 1px;
  font-size: 11.5px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  color: var(--text-2);
}

.ops {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.go {
  font-size: 12px;
  color: var(--accent-h);
  white-space: nowrap;
}

.go:hover {
  text-decoration: underline;
}

.note {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 0;
  font-size: 12.5px;
  color: var(--text-3);
}

.em {
  color: var(--bad);
}

@media (prefers-reduced-motion: reduce) {
  .bexp .ic {
    transition: none;
  }
}

.pager {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  padding-top: 10px;
}

.trunc {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--border);
}

/* 行内删除（弱呈现 danger，避免整表唛头）：默认藏，悬停/聚焦行才出现 */
.danger-ghost {
  padding: 1px 7px;
  font-size: 11.5px;
  color: var(--bad);
  border: 1px solid rgb(239 68 68 / 35%);
  background: none;
  border-radius: 6px;
  opacity: 0;
  transition: opacity 0.15s;
}

.rrow:hover .danger-ghost,
.rrow:focus-within .danger-ghost,
.danger-ghost:focus-visible {
  opacity: 1;
}

@media (hover: none) {
  .danger-ghost {
    opacity: 1;
  }
}

.danger-ghost:hover {
  background: rgb(239 68 68 / 8%);
}

@media (prefers-reduced-motion: reduce) {
  .danger-ghost {
    transition: none;
  }
}
</style>
