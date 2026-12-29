<script setup lang="ts">
/**
 * 角色人设文件编辑器：注册角色并排卡片网格，每张卡就地覆盖该角色的默认 personaFile。
 * 数据来源：GET /roles（含数据库覆盖与代码默认合并）；候选文件：GET /persona-files。
 * 保存走 PATCH /roles/:key（upsert 到 role_configs 表）。
 */
import { ref, onMounted } from 'vue'
import Icon from '../common/Icon.vue'
import SearchSelect from '../common/SearchSelect.vue'
import ViewModeToggle from '../common/ViewModeToggle.vue'
import { rolesApi, type RoleConfigItem } from '../../lib/api'
import { useViewMode } from '../../lib/view-mode'

/** 卡片脚注：保存回执（ok）与失败原因（bad）都必须可见，失败不自动消失 */
type Hint = { tone: 'ok' | 'bad'; text: string }

const roles = ref<RoleConfigItem[]>([])
const personaFiles = ref<string[]>([])
const defaults = ref<Record<string, string>>({})
const loading = ref(true)
const loadError = ref('')
const saving = ref<Record<string, boolean>>({})
const hints = ref<Record<string, Hint | undefined>>({})
const viewMode = useViewMode('agencys.view.roles', 'card')

async function load() {
  loading.value = true
  loadError.value = ''
  try {
    const [rolesRes, filesRes, defaultsRes] = await Promise.all([
      rolesApi.list(),
      rolesApi.listPersonaFiles(),
      rolesApi.getDefaults(),
    ])
    roles.value = rolesRes.items
    personaFiles.value = filesRes.items
    defaults.value = Object.fromEntries(
      defaultsRes.items.map((d) => [d.roleKey, d.defaultPersonaFile]),
    )
  } catch (err) {
    roles.value = []
    loadError.value = err instanceof Error ? err.message : '角色列表加载失败'
  } finally {
    loading.value = false
  }
}

async function save(roleKey: string, personaFile: string) {
  saving.value = { ...saving.value, [roleKey]: true }
  hints.value = { ...hints.value, [roleKey]: undefined }
  try {
    await rolesApi.update(roleKey, personaFile)
    hints.value = { ...hints.value, [roleKey]: { tone: 'ok', text: '已保存' } }
    window.setTimeout(() => {
      if (hints.value[roleKey]?.text === '已保存') {
        hints.value = { ...hints.value, [roleKey]: undefined }
      }
    }, 2000)
  } catch (err) {
    hints.value = {
      ...hints.value,
      [roleKey]: {
        tone: 'bad',
        text: err instanceof Error ? err.message : '保存失败',
      },
    }
  } finally {
    saving.value = { ...saving.value, [roleKey]: false }
  }
}

function isOverridden(roleKey: string, currentFile: string): boolean {
  return (
    defaults.value[roleKey] !== undefined &&
    defaults.value[roleKey] !== currentFile
  )
}

/** 卡头字块：取角色名前两个字（中文名缩略即前两字），空名回落 key，不拿问号冒充内容 */
function initials(role: RoleConfigItem): string {
  const chars = Array.from(role.name.trim()).slice(0, 2).join('')
  return chars || role.roleKey.slice(0, 2)
}

onMounted(load)
</script>

<template>
  <div class="role-editor">
    <div class="re-head">
      <div class="re-head-text">
        <h3>角色人设文件</h3>
        <span class="muted">
          每个角色的人设提示词文件引用可在此覆盖默认值（代码注册表中的初始配置）
        </span>
      </div>
      <ViewModeToggle v-model="viewMode" />
    </div>

    <div v-if="loading" class="re-loading">加载中…</div>

    <div v-else-if="!roles.length" class="re-blank">
      <Icon name="alert" :size="15" />
      <span>{{ loadError || '未取到注册角色' }}</span>
      <button class="btn sm" type="button" @click="load">
        <Icon name="refresh" :size="12" />
        重试
      </button>
    </div>

    <div v-else class="re-grid" :class="{ 're-list': viewMode === 'list' }">
      <article v-for="role in roles" :key="role.roleKey" class="re-card">
        <header class="re-top">
          <span class="re-tile" aria-hidden="true">{{ initials(role) }}</span>
          <span class="re-title">
            <span class="re-name">{{ role.name }}</span>
            <code class="re-key">{{ role.roleKey }}</code>
          </span>
          <span
            class="re-state"
            :class="{ ov: isOverridden(role.roleKey, role.personaFile) }"
            :title="
              isOverridden(role.roleKey, role.personaFile)
                ? `已覆盖代码默认值（${defaults[role.roleKey]}）`
                : '正在使用代码注册表里的默认人设文件'
            "
          >
            {{
              isOverridden(role.roleKey, role.personaFile) ? '已覆盖' : '默认'
            }}
          </span>
        </header>

        <p class="re-blurb muted" :title="role.blurb">
          {{ role.blurb }}
        </p>

        <div class="re-edit">
          <!-- 字段名走 SearchSelect 的 aria-label（组件不透出输入框 id），这里只做可见说明，不用无主的 label 假称关联 -->
          <span class="re-label">人设文件引用</span>
          <SearchSelect
            :model-value="role.personaFile"
            :options="personaFiles"
            :creatable="false"
            :disabled="!!saving[role.roleKey]"
            aria-label="人设文件引用"
            placeholder="搜索并选择 .md 文件"
            @update:model-value="role.personaFile = $event"
          />
          <div class="re-foot">
            <span
              v-if="hints[role.roleKey]"
              class="re-hint"
              :class="hints[role.roleKey]!.tone"
              >{{ hints[role.roleKey]!.text }}</span
            >
            <span
              v-else
              class="re-hint default-hint"
              :title="`代码默认：${defaults[role.roleKey] || '未配置'}`"
              >代码默认：{{ defaults[role.roleKey] || '未配置' }}</span
            >
            <button
              class="btn primary sm"
              type="button"
              :disabled="!!saving[role.roleKey]"
              @click="save(role.roleKey, role.personaFile)"
            >
              {{ saving[role.roleKey] ? '保存中…' : '保存' }}
            </button>
          </div>
        </div>
      </article>
    </div>
  </div>
</template>

<style scoped>
/* 卡片网格按内容取高，滚动由设置页那条内滚窗承接；这里只保证说明行与网格竖排 */
.role-editor {
  display: flex;
  flex-direction: column;
}

.re-head,
.re-loading,
.re-blank {
  flex: none;
}

.re-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}

.re-head-text {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.re-head h3 {
  margin: 0;
  font-size: 14px;
}

.re-loading {
  padding: 24px;
  text-align: center;
  color: var(--text-3);
  font-size: 13px;
}

.re-blank {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 30px 24px;
  color: var(--text-3);
  font-size: 13px;
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius);
}

.re-blank .btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

/* 并排卡片：与素材库同一套自适应网格（窄屏自动退成一列）。
   轨道下限取 min(272px, 100%)：窄容器下不硬撑出 272px 的列，折成一列时才不会溢出容器。
   grid-auto-rows: max-content：自定行轨会先平分撑满余量再做对齐，卡片便凭空被拉长；
   按内容取行高才保住原形状 */
.re-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(272px, 100%), 1fr));
  grid-auto-rows: max-content;
  gap: 14px;
}

/* 列表态：单列铺满，卡内改为「信息左 / 编辑区右」两栏；窄屏回落为上下堆叠 */
.re-list {
  grid-template-columns: 1fr;
  gap: 10px;
}

.re-list .re-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 300px;
  grid-template-rows: auto 1fr;
  column-gap: 18px;
  row-gap: 4px;
  align-items: start;
}

.re-list .re-top {
  grid-column: 1;
  grid-row: 1;
}

.re-list .re-blurb {
  grid-column: 1;
  grid-row: 2;
  min-height: 0;
  -webkit-line-clamp: 2;
  line-clamp: 2;
}

.re-list .re-edit {
  grid-column: 2;
  grid-row: 1 / span 2;
  margin-top: 0;
  padding-top: 0;
  padding-left: 16px;
  border-top: none;
  border-left: 1px solid var(--border);
}

@media (max-width: 760px) {
  .re-list .re-card {
    display: flex;
    flex-direction: column;
  }

  .re-list .re-edit {
    margin-top: 4px;
    padding-top: 10px;
    padding-left: 0;
    border-top: 1px solid var(--border);
    border-left: none;
  }
}

.re-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 14px 15px 13px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  transition:
    border-color 0.16s ease,
    box-shadow 0.16s ease;
}

/* 卡体本身不是点击位（可操作面只有下拉与保存），所以只抬边框与投影，不做整卡位移 */
.re-card:hover {
  border-color: var(--border-strong);
  box-shadow: var(--shadow);
}

.re-card:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-weak);
}

.re-top {
  display: flex;
  align-items: center;
  gap: 10px;
}

.re-tile {
  flex: none;
  width: 36px;
  height: 36px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-sm);
  background: var(--accent-weak);
  color: var(--accent-h);
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.5px;
}

.re-title {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 1px;
}

.re-name {
  font-size: 13.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.re-key {
  font-size: 11px;
  font-family: var(--mono);
  color: var(--text-3);
}

.re-state {
  flex: none;
  margin-left: auto;
  font-size: 11px;
  line-height: 18px;
  padding: 0 8px;
  border-radius: 999px;
  background: var(--chip-bg);
  color: var(--text-2);
}

.re-state.ov {
  background: var(--warn-weak);
  color: var(--warn);
}

.re-blurb {
  font-size: 12px;
  line-height: 1.5;
  /* 定高三行：卡内编辑区因此能在同一水平线对齐，长短介绍不再把按钮顶到各处 */
  min-height: calc(12px * 1.5 * 3);
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  overflow: hidden;
}

.re-edit {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: auto;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}

.re-label {
  font-size: 11.5px;
  color: var(--text-3);
}

.re-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 26px;
}

.re-hint {
  flex: 1;
  min-width: 0;
  font-size: 11.5px;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.re-hint.ok {
  color: var(--ok);
}

.re-hint.bad {
  color: var(--bad);
}

.default-hint {
  font-family: var(--mono);
  opacity: 0.7;
}

@media (prefers-reduced-motion: reduce) {
  .re-card {
    transition: none;
  }
}
</style>
