<script setup lang="ts">
import { computed } from 'vue'
import Icon from '../../components/common/Icon.vue'
import { PROJECT_GENRES } from '../../lib/scene'
import type { useEasyCreate } from './use-creation-chat'

const props = defineProps<{
  s: ReturnType<typeof useEasyCreate>
  confirmed: boolean
}>()

// 「将创建的项目」：默认智能填写，确认前可逐项覆盖；点开始制作才真正立项
const proj = computed(() => props.s.state.detail?.session.project ?? null)
const showProject = computed(() => !!proj.value?.isDraft && !props.confirmed)
// [简化] 不提供「默认模板」设置项：轻松创作出片模板由服务端 recipe 固定，项目默认模板已按载体自动派生，
// 需要调整可到项目编辑页修改（此页用户无专业模板心智，下拉只是噪声）。
/** 任一字段的本地编辑都要置 dirty，阻止后续服务端回读冲掉正在输入的内容 */
function touchProject(): void {
  props.s.projectDraft.dirty = true
}
</script>

<template>
  <div v-if="showProject && proj" class="project">
    <div class="bl">
      <Icon name="folder" :size="13" /> 将创建的项目
      <span class="bl-hint muted"
        >默认已按方案智能填写 ——
        点「开始制作」时才立项，在此之前不进项目列表；任何一项都可改</span
      >
    </div>
    <div class="pj-grid">
      <label class="pj-f"
        ><span>名称</span>
        <input
          v-model="s.projectDraft.name"
          type="text"
          :maxlength="60"
          placeholder="项目名称"
          @input="touchProject"
        />
      </label>
      <label class="pj-f"
        ><span>载体</span>
        <select v-model="s.projectDraft.genre" @change="touchProject">
          <option v-for="g in PROJECT_GENRES" :key="g.value" :value="g.value">
            {{ g.label }}
          </option>
        </select>
      </label>
      <label class="pj-f pj-wide"
        ><span>标签</span>
        <input
          v-model="s.projectDraft.tagsText"
          type="text"
          placeholder="多个标签用逗号分隔，≤ 6 个"
          @input="touchProject"
        />
      </label>
      <label class="pj-f pj-wide"
        ><span>简介</span>
        <textarea
          v-model="s.projectDraft.brief"
          rows="2"
          :maxlength="500"
          placeholder="项目简介（默认取方案摘要）"
          @input="touchProject"
        />
      </label>
    </div>
    <p class="pj-note muted">
      <Icon name="alert" :size="11" />
      确认时才会创建项目并出现在项目列表；非法值（如超字数）会回落平台校验的合理值并在对话中说明，不阻断制作。
    </p>
  </div>
</template>

<style scoped>
/* ---------- 将创建的项目（立项预览 + 可覆盖） ---------- */
.project {
  background: var(--panel-2);
  border: 1px solid var(--border);
  border-radius: 11px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.project > .bl {
  display: flex;
  align-items: baseline;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--text-2);
  font-weight: 600;
}

.project > .bl .ic {
  color: var(--accent-h);
  align-self: center;
}

.bl-hint {
  font-size: 11px;
  font-weight: 400;
  line-height: 1.5;
}

.pj-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 9px 12px;
}

.pj-wide {
  grid-column: 1 / -1;
}

.pj-f {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.pj-f > span {
  font-size: 11.5px;
  color: var(--text-3);
}

.pj-f input,
.pj-f select,
.pj-f textarea {
  font-size: 12.5px;
  border-radius: 8px;
}

.pj-f textarea {
  resize: vertical;
  line-height: 1.6;
}

.pj-note {
  margin: 0;
  font-size: 11.5px;
  display: flex;
  gap: 5px;
  align-items: flex-start;
  line-height: 1.5;
}

.pj-note .ic {
  color: var(--warn);
  flex: none;
  margin-top: 2px;
}

@media (max-width: 560px) {
  .pj-grid {
    grid-template-columns: 1fr;
  }
}
</style>
