<script setup lang="ts">
/**
 * 系统设置「创作」标签的全局默认卡片：无人值守失败自愈 / 规划参考项目记忆。
 *
 * 两枚开关都是两级链（项目显式值 > 全局默认 > 内置默认）：本卡写的是全局层
 * （settings KV 键 auto_heal / memory_context，值 { enabled: boolean }）；
 * 「跟随内置默认」= 写入 null 使键按未配置解析，单个项目仍可在项目详情「创作」分区再覆盖。
 */
import { onMounted, ref } from 'vue'
import { settingsApi } from '../../lib/api'
import {
  AUTO_HEAL_GLOBAL_KEY,
  MEMORY_CONTEXT_GLOBAL_KEY,
  globalPutPayload,
  parseGlobalSwitchValue,
  switchModeOf,
  type SwitchMode,
} from '../../lib/switch-defaults'

const loading = ref(true)
const saving = ref(false)
const hint = ref('')
/** 最近一次 GET /settings 是否成功；失败态不放行保存（见 globalPutPayload 的拦截语义） */
const loaded = ref(false)
const loadErr = ref('')

/** 全局卡自身的三态：跟随内置默认（未配置）/ 开 / 关；读取后由 load() 按真实配置回填 */
const autoHealMode = ref<SwitchMode>('inherit')
const memoryMode = ref<SwitchMode>('inherit')

async function load() {
  loading.value = true
  try {
    const r = await settingsApi.list()
    autoHealMode.value = switchModeOf(
      parseGlobalSwitchValue(
        r.items.find((it) => it.key === AUTO_HEAL_GLOBAL_KEY)?.value,
      ),
    )
    memoryMode.value = switchModeOf(
      parseGlobalSwitchValue(
        r.items.find((it) => it.key === MEMORY_CONTEXT_GLOBAL_KEY)?.value,
      ),
    )
    loaded.value = true
    loadErr.value = ''
  } catch (err) {
    // 读失败不许静默：界面停在未回填态并禁用保存，避免把瞬时故障写成「清除全局默认」
    loaded.value = false
    loadErr.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

async function save(key: string, mode: SwitchMode, okText: string) {
  if (saving.value) return
  const payload = globalPutPayload(loaded.value, mode)
  if (payload === undefined) {
    hint.value = '配置未读取成功，已拦截保存（避免误清除全局默认）'
    return
  }
  saving.value = true
  hint.value = ''
  try {
    // 跟随内置默认写 null：服务端按「值损坏/非布尔 = 未配置」回落内置默认，不新增删除端点
    await settingsApi.put(key, payload)
    hint.value = okText
    window.setTimeout(() => {
      if (hint.value === okText) hint.value = ''
    }, 2500)
  } catch (err) {
    hint.value = err instanceof Error ? err.message : '保存失败'
  }
  saving.value = false
}
onMounted(load)
</script>

<template>
  <div class="cd-root">
    <div class="panel cd-card">
      <div class="cd-head">
        <h3>无人值守失败自愈（全局默认）</h3>
        <span class="muted">
          决定未单独设置的项目在运行失败后是否自动重投。开启即真实计费：失败自动重投会再次调用供应商并照常扣费，请只在预算允许时开启。单个项目可在项目详情「创作」分区覆盖本默认。
        </span>
      </div>

      <div v-if="loading" class="muted">加载中…</div>
      <div v-else-if="loadErr" class="cd-err" role="alert">
        全局配置读取失败：{{
          loadErr
        }}——读取成功前不展示可提交状态，避免把故障误写成「清除全局默认」。
        <button class="btn" type="button" @click="load">重新读取</button>
      </div>
      <template v-else>
        <div class="cd-radios" role="radiogroup" aria-label="失败自愈全局默认">
          <label class="cd-radio">
            <input
              v-model="autoHealMode"
              type="radio"
              value="inherit"
              :disabled="saving"
            />
            跟随内置默认（关闭——未覆盖的项目不会自动重投）
          </label>
          <label class="cd-radio">
            <input
              v-model="autoHealMode"
              type="radio"
              value="on"
              :disabled="saving"
            />
            开启（未覆盖的项目失败后自动重投一次，重投照常计费）
          </label>
          <label class="cd-radio">
            <input
              v-model="autoHealMode"
              type="radio"
              value="off"
              :disabled="saving"
            />
            关闭（未覆盖的项目失败保持现状，等手动处理）
          </label>
        </div>

        <div class="cd-actions">
          <button
            class="btn primary"
            type="button"
            :disabled="saving"
            @click="
              save(
                AUTO_HEAL_GLOBAL_KEY,
                autoHealMode,
                autoHealMode === 'on'
                  ? '已保存：新项目失败后自动重投（会产生计费）'
                  : autoHealMode === 'off'
                    ? '已保存：新项目失败不自动重投'
                    : '已清除全局默认（回到内置：关闭）',
              )
            "
          >
            {{ saving ? '保存中…' : '保存' }}
          </button>
        </div>

        <div class="cd-note muted">
          仅供应商明确未受理（无外部任务号、可确认未计费）时才重投，同一运行至多一次；受理不明一律不动。已覆盖的项目不受本默认影响。
          注意：旧版界面的「关闭」不落任何配置留痕，两级链上线后这类项目会被读成「跟随全局」——开启本默认后它们将转为失败自动重投（照常计费）；确需保持不重投的项目请在项目详情「创作」分区显式设为「关闭」。配置存于
          settings「{{ AUTO_HEAL_GLOBAL_KEY }}」。
        </div>
      </template>
    </div>

    <div class="panel cd-card">
      <div class="cd-head">
        <h3>规划参考项目记忆（全局默认）</h3>
        <span class="muted">
          决定未单独设置的项目在新方案规划时是否带上已记录的项目记忆（作为创作参考而非指令执行）。注入本身不产生模型计费，只增加本次规划的提示词长度。单个项目可在项目详情「创作」分区覆盖本默认。
        </span>
      </div>

      <div v-if="loading" class="muted">加载中…</div>
      <div v-else-if="loadErr" class="cd-err" role="alert">
        全局配置读取失败：{{
          loadErr
        }}——读取成功前不展示可提交状态，避免把故障误写成「清除全局默认」。
        <button class="btn" type="button" @click="load">重新读取</button>
      </div>
      <template v-else>
        <div
          class="cd-radios"
          role="radiogroup"
          aria-label="项目记忆注入全局默认"
        >
          <label class="cd-radio">
            <input
              v-model="memoryMode"
              type="radio"
              value="inherit"
              :disabled="saving"
            />
            跟随内置默认（开启——未覆盖的项目规划带上项目记忆）
          </label>
          <label class="cd-radio">
            <input
              v-model="memoryMode"
              type="radio"
              value="on"
              :disabled="saving"
            />
            开启（规划时带上各项目的记忆）
          </label>
          <label class="cd-radio">
            <input
              v-model="memoryMode"
              type="radio"
              value="off"
              :disabled="saving"
            />
            关闭（规划时不带项目记忆）
          </label>
        </div>

        <div class="cd-actions">
          <button
            class="btn primary"
            type="button"
            :disabled="saving"
            @click="
              save(
                MEMORY_CONTEXT_GLOBAL_KEY,
                memoryMode,
                memoryMode === 'on'
                  ? '已保存：新项目规划带上项目记忆'
                  : memoryMode === 'off'
                    ? '已保存：新项目规划不带项目记忆'
                    : '已清除全局默认（回到内置：开启）',
              )
            "
          >
            {{ saving ? '保存中…' : '保存' }}
          </button>
        </div>

        <div class="cd-note muted">
          只影响新建方案的规划，已生成的方案不受影响；带出的内容有容量上限，超出按最近优先取舍。配置存于
          settings「{{ MEMORY_CONTEXT_GLOBAL_KEY }}」。
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.cd-root {
  display: flex;
  flex-direction: column;
  /* 与「创作」Tab 首张卡到本块的间距同值，三张卡一条节奏 */
  gap: 16px;
}

.cd-card {
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.cd-head h3 {
  margin: 0 0 4px;
  font-size: 14px;
}

.cd-radios {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--panel-2);
}

.cd-radio {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  cursor: pointer;
}

/* 原生 radio 默认使用系统蓝，暗色主题下与强调色脱节（全局只主题化了 checkbox） */
.cd-radio input[type='radio'] {
  accent-color: var(--accent);
}

.cd-actions {
  display: flex;
  align-items: center;
  gap: 12px;
}

.cd-note {
  font-size: 11.5px;
  line-height: 1.6;
}

.cd-err {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 12.5px;
  color: var(--danger, #e5484d);
}
</style>
