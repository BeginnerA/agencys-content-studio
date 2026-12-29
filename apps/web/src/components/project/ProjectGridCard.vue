<script setup lang="ts">
import { ref } from 'vue'
import Icon from '../common/Icon.vue'
import { pendingOf } from '../../lib/pending'
import { runStatus, fmtTimeShort, projectStatusMeta } from '../../lib/format'
import { projectGenreText } from '../../lib/scene'
import type { Project } from '../../lib/types'
import {
  latestRunOf,
  projectCoverUrl,
  stepPercent,
  tagSummaryOf,
} from './project-card-helpers'

const props = defineProps<{
  project: Project
  archived: boolean
  restoring: boolean
  templateLabel: string
}>()

const emit = defineEmits<{
  restore: [project: Project]
  danger: [project: Project]
}>()

const broken = ref(false)

const to = () =>
  pendingOf(props.project.id) > 0
    ? {
        path: `/projects/${props.project.id}`,
        query: { tab: 'runs', filter: 'waiting' },
      }
    : `/projects/${props.project.id}`

function cover(): string | null {
  return broken.value ? null : projectCoverUrl(props.project)
}
</script>

<template>
  <RouterLink class="pcard panel" :to="to()">
    <div class="pcover">
      <img
        v-if="cover()"
        :src="cover()!"
        alt=""
        loading="lazy"
        @error="broken = true"
      />
      <div v-else class="pcover-ph">
        <Icon name="photo" :size="28" />
      </div>
      <span
        v-if="pendingOf(project.id)"
        class="badge waiting_input pcover-badge"
        :title="`${pendingOf(project.id)} 项待审阅（点击直达）`"
        >待审阅 {{ pendingOf(project.id) }}</span
      >
      <span
        v-else-if="project.status !== 'active'"
        class="badge pcover-badge"
        :class="projectStatusMeta(project.status).cls"
        >{{ projectStatusMeta(project.status).text }}</span
      >
      <span class="pcover-ops">
        <button
          v-if="archived"
          class="op"
          title="恢复为进行中"
          :disabled="restoring"
          @click.stop.prevent="emit('restore', project)"
        >
          <Icon name="refresh" :size="13" />
        </button>
        <button
          class="op danger"
          title="归档 / 彻底删除"
          @click.stop.prevent="emit('danger', project)"
        >
          <Icon name="trash" :size="13" />
        </button>
      </span>
    </div>

    <div class="pbody">
      <div class="pname" :title="project.name">{{ project.name }}</div>
      <div class="pbrief" :title="project.brief">
        {{ project.brief || '—' }}
      </div>
      <div class="meta">
        <span class="mchip">
          <Icon name="doc" :size="12" />{{ projectGenreText(project.genre) }}
        </span>
        <span class="mchip">
          <Icon name="flow" :size="12" />{{ templateLabel }}
        </span>
        <span class="mchip">
          <Icon name="folder" :size="12" />{{ project.assetCount }} 资产
        </span>
        <span
          v-for="t in tagSummaryOf(project).shown"
          :key="t"
          class="mchip tag"
          :title="t"
          >{{ t }}</span
        >
        <span v-if="tagSummaryOf(project).more" class="mchip more"
          >+{{ tagSummaryOf(project).more }}</span
        >
      </div>
    </div>

    <div class="pfoot">
      <template v-if="latestRunOf(project)">
        <span class="pstatus" :class="latestRunOf(project)!.status">
          <span class="sdot" aria-hidden="true" />
          {{ runStatus(latestRunOf(project)!.status).text }}
        </span>
        <span
          v-if="
            latestRunOf(project)!.status === 'running' &&
            latestRunOf(project)!.stepTotal
          "
          class="pprog"
        >
          <span class="pprog-track">
            <span
              class="pprog-fill"
              :style="{ width: `${stepPercent(latestRunOf(project)!)}%` }"
            />
          </span>
          <span class="pprog-text"
            >{{ latestRunOf(project)!.stepDone }}/{{
              latestRunOf(project)!.stepTotal
            }}
            步</span
          >
        </span>
        <span class="pright">
          <span class="rid">#{{ latestRunOf(project)!.id }}</span>
          <span class="ptime">{{
            fmtTimeShort(latestRunOf(project)!.updatedAt)
          }}</span>
        </span>
      </template>
      <template v-else>
        <span class="pstatus idle">
          <span class="sdot" aria-hidden="true" />待开始
        </span>
        <span class="pright muted">尚未运行</span>
      </template>
    </div>
  </RouterLink>
</template>

<style scoped>
.pcard {
  display: flex;
  flex-direction: column;
  padding: 0;
  overflow: hidden;
  color: inherit;
  text-decoration: none;
  border-radius: var(--radius);
  transition:
    transform 0.15s,
    box-shadow 0.15s,
    border-color 0.15s;
}

.pcard:hover {
  transform: translateY(-2px);
  box-shadow: var(--shadow-lg);
  border-color: rgb(99 102 241 / 45%);
  text-decoration: none;
}

.pcover {
  position: relative;
  aspect-ratio: 2.3 / 1;
  background: var(--img-ph);
  overflow: hidden;
}

.pcover img {
  display: block;
  width: 100%;
  height: 100%;
  /* 完整显示不裁剪：比例不符时留衬底，封面里可能有被裁掉的构图信息 */
  object-fit: contain;
}

.pcover-ph {
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  color: var(--text-3);
  background: linear-gradient(135deg, var(--img-ph), var(--code-bg));
}

.pcover-badge {
  position: absolute;
  top: 10px;
  left: 10px;
  background-color: rgb(15 23 42 / 78%);
}

.pcover-ops {
  position: absolute;
  top: 10px;
  right: 10px;
  display: inline-flex;
  gap: 6px;
  opacity: 0;
  transition: opacity 0.15s;
}

.pcard:hover .pcover-ops,
.pcover-ops:focus-within {
  opacity: 1;
}

@media (hover: none) {
  .pcover-ops {
    opacity: 1;
  }
}

.pbody {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1;
  padding: 12px 14px 10px;
}

.pname {
  font-size: 16px;
  font-weight: 600;
  line-height: 1.4;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.pbrief {
  color: var(--text-2);
  font-size: 12.5px;
  line-height: 1.55;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
  min-height: 2.6em;
}

.meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.mchip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 180px;
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--chip-bg);
  color: var(--text-2);
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mchip .ic {
  color: var(--text-3);
}

.mchip.tag {
  color: var(--text-2);
  background: var(--chip-bg);
}

.mchip.more {
  color: var(--text-3);
}

.pfoot {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 14px 11px;
  border-top: 1px dashed var(--border-strong);
  font-size: 12px;
  min-height: 42px;
}

.pstatus {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  font-weight: 500;
  color: var(--text-2);
}

.sdot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-3);
}

.pstatus.completed .sdot {
  background: var(--ok);
}

.pstatus.running .sdot {
  background: var(--run);
}

.pstatus.failed .sdot {
  background: var(--bad);
}

.pstatus.queued .sdot,
.pstatus.waiting_input .sdot {
  background: var(--warn);
}

.pstatus.completed {
  color: var(--ok);
}

.pstatus.failed {
  color: var(--bad);
}

.pstatus.running {
  color: var(--run);
}

.pstatus.waiting_input {
  color: var(--warn);
}

.pprog {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 70px;
}

.pprog-track {
  flex: 1;
  height: 4px;
  border-radius: 999px;
  background: rgb(148 163 184 / 16%);
  overflow: hidden;
}

.pprog-fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--grad-brand);
}

.pprog-text {
  flex: none;
  color: var(--text-2);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

.pright {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
  white-space: nowrap;
  color: var(--text-3);
  font-size: 11.5px;
}

.rid {
  font-family: var(--mono);
  color: var(--text-2);
}

.op {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border-radius: 7px;
  border: 1px solid var(--border-strong);
  background: rgb(10 14 25 / 76%);
  color: var(--text-2);
  cursor: pointer;
  transition:
    color 0.15s,
    border-color 0.15s,
    background 0.15s;
}

.op:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.op:hover:not(:disabled) {
  color: var(--text);
  background: var(--raised);
}

.op.danger:hover:not(:disabled) {
  color: var(--bad);
  border-color: rgb(248 113 113 / 40%);
  background: var(--bad-weak);
}

@media (prefers-reduced-motion: reduce) {
  .pcard,
  .pcover-ops,
  .op {
    transition: none;
  }
}
</style>
