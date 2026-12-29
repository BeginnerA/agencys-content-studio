<script setup lang="ts">
/**
 * 成本聚合增强面板（B6）
 * 三维度分解：按 provider:model / 按项目 / 按 kind
 */
import { computed, onMounted, ref } from 'vue'
import { projectApi, statsApi } from '../../lib/api'
import type { CostBreakdown, CostItem } from '../../lib/types'
import { fmtCost, fmtQty } from '../../lib/format'
import {
  UNATTRIBUTED_USAGE_LABEL,
  attributedCount,
  pickUsageProjectName,
  projectUsageLabel,
} from '../../lib/usage-scope'

const loading = ref(true)
const err = ref('')
const data = ref<CostBreakdown | null>(null)
const days = ref(30)
const DAY_OPTIONS = [7, 30, 90] as const
const projectNames = ref<Record<string, string>>({})

/**
 * 本地清单映射只是兜底面：项目清单接口按界面规则隐藏 draft 影子项目，
 * 而成本行的名称主通道是服务端在 cost-breakdown 里直接带出的 projectName。
 * 读不到就留旧值（首屏可能为空），行仍按编号回落，成本表不因清单接口失败而空掉。
 */
async function loadNames(): Promise<void> {
  try {
    const map: Record<string, string> = {}
    for (const p of (await projectApi.list()).items) map[String(p.id)] = p.name
    projectNames.value = map
  } catch {
    // 见上：名称缺失不是错误，拒绝文案与编号回落都由标签真源负责
  }
}

async function load() {
  loading.value = true
  err.value = ''
  try {
    const from = Date.now() - days.value * 86_400_000
    data.value = await statsApi.costBreakdown(`?from=${from}`)
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void load()
  void loadNames()
})

function setDays(d: number) {
  days.value = d
  void load()
}

function maxCost(items: CostItem[]): number {
  return Math.max(1, ...items.map((i) => i.cost))
}

/**
 * 项目维度行：无主桶（台账保留槽）显示成「无项目归属」，
 * 不能渲染成「项目 #-1」——库里没有、也不该有编号为负的项目；
 * 名称按「服务端带名 > 本地清单映射 > 编号回落」的优先级链（真源在 usage-scope 单点），
 * draft 影子项目靠服务端带名出真名，不再永远显示「项目 #编号」。
 */
const projectRows = computed<Array<CostItem & { label: string }>>(() =>
  (data.value?.byProject.items ?? []).map((it) => ({
    ...it,
    label: projectUsageLabel(
      it.key,
      it.unattributed,
      pickUsageProjectName(it.projectName, projectNames.value[String(it.key)]),
    ),
  })),
)
const projectCount = computed(() =>
  attributedCount(data.value?.byProject.items ?? []),
)
const orphanCount = computed(
  () => projectRows.value.length - projectCount.value,
)
const orphanHint = computed(() =>
  orphanCount.value
    ? ` · 另有 ${orphanCount.value} 项花费${UNATTRIBUTED_USAGE_LABEL}`
    : '',
)
</script>

<template>
  <div class="cost-panel">
    <div v-if="err" class="err-text">{{ err }}</div>
    <div v-if="loading" class="empty">加载中…</div>

    <template v-if="data && !loading">
      <!-- 工具栏 -->
      <div class="cost-toolbar">
        <div class="seg" role="group">
          <button
            v-for="d in DAY_OPTIONS"
            :key="d"
            :class="{ on: days === d }"
            @click="setDays(d)"
          >
            {{ d }} 天
          </button>
        </div>
        <span class="cost-total mono"
          >合计 <strong>{{ fmtCost(data.totals.cost) }}</strong> 元</span
        >
        <span v-if="data.totals.unpriced" class="unpriced-badge muted"
          >{{ data.totals.unpriced }} 条未计价</span
        >
      </div>

      <!-- 按 provider:model -->
      <div class="panel block">
        <div class="bh">
          <span class="bt">按模型</span>
          <span class="muted"
            >{{ data.byProviderModel.items.length }} 个模型</span
          >
        </div>
        <div class="tbl-scroll">
          <table class="tbl">
            <thead>
              <tr>
                <th>provider:model</th>
                <th>调用</th>
                <th>成本</th>
                <th>占比</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="it in data.byProviderModel.items" :key="it.key">
                <td class="mono key">{{ it.key }}</td>
                <td class="mono">{{ fmtQty(it.count) }}</td>
                <td class="mono">{{ fmtCost(it.cost) }}</td>
                <td>
                  <div class="mini-bar">
                    <div
                      class="mini-fill"
                      :style="{
                        width:
                          (it.cost / maxCost(data.byProviderModel.items)) *
                            100 +
                          '%',
                      }"
                    />
                  </div>
                </td>
              </tr>
              <tr v-if="!data.byProviderModel.items.length">
                <td colspan="4">
                  <div class="empty" style="padding: 12px 0">窗口内无用量</div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- 按项目 -->
      <div class="panel block">
        <div class="bh">
          <span class="bt">按项目</span>
          <span class="muted">{{ projectCount }} 个项目{{ orphanHint }}</span>
        </div>
        <div class="tbl-scroll">
          <table class="tbl">
            <thead>
              <tr>
                <th>项目 / 归属</th>
                <th>调用</th>
                <th>成本</th>
                <th>占比</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="it in projectRows" :key="it.key">
                <td>{{ it.label }}</td>
                <td class="mono">{{ fmtQty(it.count) }}</td>
                <td class="mono">{{ fmtCost(it.cost) }}</td>
                <td>
                  <div class="mini-bar">
                    <div
                      class="mini-fill"
                      :style="{
                        width: (it.cost / maxCost(projectRows)) * 100 + '%',
                      }"
                    />
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- 按 kind -->
      <div class="panel block">
        <div class="bh">
          <span class="bt">按类型</span>
          <span class="muted">{{ data.byKind.items.length }} 种类型</span>
        </div>
        <div class="kind-chips">
          <div v-for="it in data.byKind.items" :key="it.key" class="kind-chip">
            <span class="kc-label">{{ it.key }}</span>
            <span class="kc-cost mono">{{ fmtCost(it.cost) }}</span>
            <span class="kc-qty muted">{{ fmtQty(it.count) }} 次</span>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.cost-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.seg {
  display: inline-flex;
  gap: 3px;
  background: var(--panel-2);
  border: 1px solid var(--border);
  border-radius: 9px;
  padding: 3px;
}
.seg button {
  border: none;
  background: none;
  color: var(--text-2);
  font-size: 12px;
  padding: 4px 12px;
  border-radius: 7px;
  cursor: pointer;
  transition: all 0.15s;
}
.seg button:hover {
  color: var(--text);
  background: var(--hover);
}
.seg button.on {
  background: var(--accent-weak);
  color: #a5b4fc;
  box-shadow: inset 0 0 0 1px rgb(99 102 241 / 45%);
}
.cost-total {
  font-size: 14px;
}
.cost-total strong {
  font-size: 16px;
  color: var(--accent);
}
.unpriced-badge {
  font-size: 11px;
  background: var(--warn-weak);
  padding: 2px 8px;
  border-radius: 999px;
}
.block {
  padding: 12px 16px 16px;
  margin-bottom: 16px;
}
.bh {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
.bt {
  font-weight: 600;
  font-size: 14px;
}
/* 模型数与项目数都只多不少：两张表各钳一条卡内窗口，
   合计行与下方卡片留在首屏，多余行在窗口里滚。
   36dvh 让矮屏按比例收，320px 给高屏封顶，免得整屏只剩一张表在滚。
   滚动条槽宽 10px 且真占位：滚动区外扩进卡片右内边距再补同宽右内边距，列宽逐位不变 */
.tbl-scroll {
  max-height: min(36dvh, 320px);
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  margin-right: -10px;
  padding-right: 10px;
}
/* 表头钉在窗口顶边；border-collapse 下吸顶表头的下沿边框不跟随，改用内阴影描边 */
.tbl-scroll th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--panel);
  border-bottom-color: transparent;
  box-shadow: inset 0 -1px 0 var(--border);
}
.key {
  font-size: 12px;
  word-break: break-all;
}
.mini-bar {
  width: 80px;
  height: 6px;
  background: var(--chip-bg);
  border-radius: 999px;
  overflow: hidden;
}
.mini-fill {
  height: 100%;
  background: var(--accent);
  border-radius: 999px;
  transition: width 0.3s ease-out;
}
.kind-chips {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.kind-chip {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  background: var(--panel-2);
  border: 1px solid var(--border);
  border-radius: 10px;
}
.kc-label {
  font-weight: 600;
  font-size: 13px;
}
.kc-cost {
  font-size: 14px;
  font-weight: 700;
  color: var(--accent);
}
.kc-qty {
  font-size: 11px;
}
.muted {
  color: var(--text-3);
}
</style>
