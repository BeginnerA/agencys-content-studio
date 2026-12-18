<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import Icon from '../../components/common/Icon.vue'
import { balanceApi } from '../../lib/api'
import { fmtBalanceAmount, fmtTime } from '../../lib/format'
import type {
  BalanceCapabilityItem,
  BalanceQueryResult,
  BalanceReadingView,
} from '../../lib/types'
import type { SettingsApi } from './use-settings'

const props = defineProps<{ s: SettingsApi }>()
const { credentials, editingCred, showCredForm, openNewCred, removeCred } =
  props.s
type Cred = (typeof credentials.value)[number]

// 多语句 handler 抽为单函数：prettier 在 semi:false 下会删模板属性里的分隔分号，产生非法 JS
function editCred(cr: Cred) {
  editingCred.value = cr
  showCredForm.value = true
}

// 余额是「这条密钥对应账户」的旁证，读数与在途状态都留在本面板，不进设置页的全局状态机
const caps = ref<Record<number, BalanceCapabilityItem>>({})
const results = ref<Record<number, BalanceQueryResult>>({})
const busy = ref<Record<number, boolean>>({})
const errs = ref<Record<number, string>>({})
const capsErr = ref('')

async function loadCaps() {
  try {
    const r = await balanceApi.capabilities()
    const out: Record<number, BalanceCapabilityItem> = {}
    for (const it of r.items) out[it.credentialId] = it
    caps.value = out
    capsErr.value = ''
  } catch (e) {
    caps.value = {}
    capsErr.value =
      e instanceof Error ? e.message : '余额能力面读取失败，稍后重进本页重试'
  }
}

function canQuery(cr: Cred): boolean {
  const cap = caps.value[cr.id]
  return !!cap && cap.state === 'queryable' && cr.hasKey && !busy.value[cr.id]
}

/** 按钮被禁用时把原因挂在悬停说明上，不让用户对着一个灰按钮猜为什么查不了 */
function balanceTip(cr: Cred): string {
  const cap = caps.value[cr.id]
  if (!cap) return capsErr.value || '正在确认这个厂商有没有余额查询接口'
  if (!cr.hasKey) return '先给这条保管条目填入 API Key 才能查询'
  if (cap.state !== 'queryable') return cap.reason
  return '现查该厂商账户余额（只读；厂商的余额接口不产生调用费）'
}

/** 已查过的读数条目；未查过返回空数组（卡片上不预留空块） */
function readingsOf(cr: Cred): BalanceReadingView[] {
  return results.value[cr.id]?.readings ?? []
}

/** 查得到通道但一条读数都没有时（厂商答「无从判断」），把后端给的原因摊开，不留白 */
function blankReason(cr: Cred): string {
  const r = results.value[cr.id]
  if (!r || r.readings.length) return ''
  return r.reason || '未取到读数'
}

async function queryBalance(cr: Cred) {
  if (!canQuery(cr)) return
  busy.value = { ...busy.value, [cr.id]: true }
  errs.value = { ...errs.value, [cr.id]: '' }
  try {
    const r = await balanceApi.query(cr.id)
    results.value = { ...results.value, [cr.id]: r }
  } catch (e) {
    errs.value = {
      ...errs.value,
      [cr.id]: e instanceof Error ? e.message : '余额查询失败',
    }
  } finally {
    busy.value = { ...busy.value, [cr.id]: false }
  }
}

onMounted(loadCaps)
// 条目增删改名或补填 Key 后重取能力面：展示态是按条目算的，旧判定会指着已不存在的条目
watch(
  () => credentials.value.map((c) => `${c.id}:${c.name}:${c.hasKey}`).join('|'),
  loadCaps,
)
</script>

<template>
  <!-- 密钥保管（厂商/网关）：API Key 统一增删改，实例共享；密钥仅存本地 secrets.json -->
  <section class="creds-page">
    <div class="creds-head">
      <div class="ch-left">
        <h2 class="ch-title">
          <Icon name="key" :size="15" /> 密钥保管（厂商/网关）
        </h2>
        <p class="ch-sub">
          每个厂商或网关只需配置一次 API
          Key，所有模型实例共享；可自由添加自建网关条目。
        </p>
      </div>
      <button class="btn primary sm" @click="openNewCred()">
        <Icon name="plus" :size="13" /> 添加密钥
      </button>
    </div>

    <p v-if="capsErr" class="ch-warn warn">{{ capsErr }}</p>

    <div v-if="!credentials.length" class="empty">
      暂无保管条目——点击右上角「添加密钥」新建厂商/网关的 API Key
    </div>

    <div v-else class="cred-grid">
      <div
        v-for="cr in credentials"
        :key="cr.id"
        class="cred-card"
        :class="{ 'no-key': !cr.hasKey }"
      >
        <div class="cc-head">
          <span class="cc-name">{{ cr.name }}</span>
          <span class="cc-tag" :class="cr.source">{{
            cr.source === 'seed' ? '内置' : '自建'
          }}</span>
        </div>
        <div class="cc-keyrow">
          <span v-if="cr.hasKey" class="cc-key mono">{{
            cr.apiKeyMasked
          }}</span>
          <span v-else class="cc-key warn">未配置 Key</span>
        </div>
        <div class="cc-meta">
          <span class="muted">{{ cr.configCount }} 个实例</span>
          <span v-if="cr.vendor" class="muted mono">{{ cr.vendor }}</span>
        </div>
        <div class="cc-acts">
          <button class="btn sm" @click="editCred(cr)">
            {{ cr.hasKey ? '修改' : '配置 Key' }}
          </button>
          <button
            class="btn sm"
            :disabled="!canQuery(cr)"
            :title="balanceTip(cr)"
            @click="queryBalance(cr)"
          >
            <Icon name="dollar" :size="12" />
            {{ busy[cr.id] ? '查询中' : '查余额' }}
          </button>
          <button
            class="btn sm danger"
            :disabled="cr.configCount > 0"
            :title="
              cr.configCount > 0
                ? '仍有 ' + cr.configCount + ' 个实例引用，先解除绑定才能删除'
                : '删除该条目（连同本地密钥）'
            "
            @click="removeCred(cr)"
          >
            <Icon name="trash" :size="12" /> 删除
          </button>
        </div>

        <p v-if="errs[cr.id]" class="cb-err">{{ errs[cr.id] }}</p>
        <div v-if="readingsOf(cr).length || blankReason(cr)" class="cc-bal">
          <div
            v-for="rd in readingsOf(cr)"
            :key="rd.providerKey"
            class="cb-block"
          >
            <div class="cb-top">
              <span class="cb-ch">{{ rd.channelName }}</span>
              <span class="cb-stamp muted"
                >厂商口径 {{ fmtTime(Date.parse(rd.asOf)) }}</span
              >
            </div>
            <div v-if="rd.amounts.length" class="cb-items">
              <div
                v-for="a in rd.amounts"
                :key="a.slot"
                class="cb-item"
                :class="{ key: rd.primary?.slot === a.slot }"
              >
                <span class="cb-label">{{ a.label }}</span>
                <span
                  class="cb-num mono"
                  :class="{ neg: a.value < 0 }"
                  v-text="fmtBalanceAmount(a.value, a.unit)"
                />
                <span
                  v-if="a.expiresAt"
                  class="cb-exp muted"
                  v-text="'至 ' + fmtTime(Date.parse(a.expiresAt))"
                />
              </div>
            </div>
            <p v-else class="cb-none muted">
              {{ rd.note || '未取到可读数值' }}
            </p>
            <p
              v-if="rd.note && rd.amounts.length"
              class="cb-note"
              :class="rd.source === 'live' ? 'muted' : 'bad'"
              v-text="rd.note"
            />
          </div>
          <p v-if="blankReason(cr)" class="cb-none muted">
            {{ blankReason(cr) }}
          </p>
        </div>
      </div>
    </div>

    <p class="creds-note muted">
      删除内置条目后不会在重启时重新出现；之后重新「添加密钥」填相同厂商标识即可恢复并再次填入
      Key。自建条目删除后彻底移除。
    </p>
    <p class="creds-note muted">
      「查余额」只在点击时向厂商账户接口发一次只读请求，不写本机库、不参与预算；
      厂商侧余额数据本身可能滞后数小时，以卡片上的「厂商口径」时点为准。
    </p>
  </section>
</template>

<style scoped>
/* ---------- 页头 ---------- */
.creds-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  margin: 14px 0 12px;
}

.ch-title {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 14.5px;
  font-weight: 600;
  color: var(--text);
  margin: 0 0 3px;
}

.ch-sub {
  font-size: 12px;
  color: var(--text-3);
  margin: 0;
}

.ch-warn {
  font-size: 12px;
  margin: 0 0 10px;
}

/* ---------- 密钥保管卡片 ---------- */
.cred-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 10px;
}

.cred-card {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  background: var(--bg);
}

.cred-card.no-key {
  border-color: var(--warn);
  border-style: dashed;
}

.cc-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.cc-name {
  font-weight: 600;
  font-size: 13px;
  color: var(--text);
}

.cc-tag {
  font-size: 10.5px;
  padding: 1px 7px;
  border-radius: 999px;
  background: rgb(148 163 184 / 14%);
  color: var(--text-3);
  flex: none;
}

.cc-tag.user {
  background: rgb(139 92 246 / 18%);
  color: #a78bfa;
}

.cc-keyrow {
  min-height: 16px;
}

.cc-key {
  font-size: 11.5px;
  color: var(--text-3);
}

.cc-key.warn {
  color: var(--warn);
}

.cc-meta {
  display: flex;
  gap: 10px;
  font-size: 11.5px;
}

.cc-acts {
  display: flex;
  gap: 8px;
  margin-top: 2px;
}

.cred-card .btn {
  align-self: flex-start;
}

.cred-card .btn.danger:not(:disabled) {
  color: var(--bad);
}

/* ---------- 余额读数 ---------- */
.cb-err {
  font-size: 11.5px;
  color: var(--bad);
  margin: 2px 0 0;
}

.cc-bal {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 4px;
  padding-top: 8px;
  border-top: 1px dashed var(--border);
}

.cb-block {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.cb-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.cb-ch {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text);
}

.cb-stamp {
  font-size: 10.5px;
  flex: none;
}

.cb-items {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.cb-item {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-3);
}

.cb-item .cb-label {
  flex: 1 1 auto;
  min-width: 0;
}

.cb-item .cb-num {
  flex: none;
  color: var(--text);
}

.cb-item.key .cb-label,
.cb-item.key .cb-num {
  color: var(--text);
  font-weight: 600;
}

.cb-item .cb-num.neg {
  color: var(--bad);
}

.cb-exp {
  font-size: 10.5px;
  flex: none;
}

.cb-none,
.cb-note {
  font-size: 11px;
  margin: 0;
  line-height: 1.45;
}

.cb-note.bad {
  color: var(--bad);
}

.creds-note {
  font-size: 11.5px;
  margin: 12px 0 0;
}
</style>
