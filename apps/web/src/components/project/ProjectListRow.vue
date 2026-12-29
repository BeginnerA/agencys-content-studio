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
  <RouterLink class="prow panel" :to="to()">
    <div class="pmini-cover">
      <img
        v-if="cover()"
        :src="cover()!"
        alt=""
        loading="lazy"
        @error="broken = true"
      />
      <Icon v-else name="photo" :size="18" />
    </div>
    <div class="pmain">
      <div class="ptop">
        <span class="pname" :title="project.name">{{ project.name }}</span>
        <span
          v-if="pendingOf(project.id)"
          class="badge waiting_input"
          :title="`${pendingOf(project.id)} 项待审阅（点击直达）`"
          >待审阅 {{ pendingOf(project.id) }}</span
        >
        <span
          v-if="project.status !== 'active'"
          class="badge"
          :class="projectStatusMeta(project.status).cls"
          >{{ projectStatusMeta(project.status).text }}</span
        >
      </div>
      <div class="pbrief">{{ project.brief || '—' }}</div>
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
      </div>
    </div>
    <div class="prun">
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
        <span class="rid">#{{ latestRunOf(project)!.id }}</span>
        <span class="ptime">{{
          fmtTimeShort(latestRunOf(project)!.updatedAt)
        }}</span>
      </template>
      <span v-else class="muted">尚未运行</span>
    </div>
    <div class="pops">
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
    </div>
  </RouterLink>
</template>

<style scoped>
.prow {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 10px 14px;
  color: inherit;
  text-decoration: none;
  transition:
    border-color 0.15s,
    background 0.15s;
}

.prow:hover {
  border-color: rgb(99 102 241 / 45%);
  background: var(--hover);
  text-decoration: none;
}

.pmini-cover {
  flex: none;
  width: 84px;
  height: 48px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: 8px;
  background: linear-gradient(135deg, var(--img-ph), var(--code-bg));
  color: var(--text-3);
}

.pmini-cover img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.pmain {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.ptop {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.pname {
  font-size: 15px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

.pbrief {
  color: var(--text-2);
  font-size: 12.5px;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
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
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--chip-bg);
  color: var(--text-2);
  font-size: 11.5px;
  white-space: nowrap;
}

.mchip .ic {
  color: var(--text-3);
}

.prun {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 12px;
  white-space: nowrap;
}

.pstatus {
  display: inline-flex;
  align-items: center;
  gap: 6px;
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

.pstatus.completed {
  color: var(--ok);
}

.pstatus.running .sdot {
  background: var(--run);
}

.pstatus.running {
  color: var(--run);
}

.pstatus.failed .sdot {
  background: var(--bad);
}

.pstatus.failed {
  color: var(--bad);
}

.pstatus.queued .sdot,
.pstatus.waiting_input .sdot {
  background: var(--warn);
}

.pstatus.waiting_input {
  color: var(--warn);
}

.pprog {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  width: 120px;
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

.rid {
  font-family: var(--mono);
  color: var(--text-2);
}

.ptime {
  color: var(--text-3);
  font-size: 11.5px;
}

.pops {
  flex: none;
  display: inline-flex;
  gap: 6px;
}

.op {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--panel);
  color: var(--text-3);
  cursor: pointer;
  opacity: 0.72;
  transition:
    opacity 0.15s,
    color 0.15s,
    border-color 0.15s,
    background 0.15s;
}

.prow:hover .op,
.op:focus-visible,
.op:hover:not(:disabled) {
  opacity: 1;
}

.op:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.op:hover:not(:disabled) {
  color: var(--text);
  background: var(--hover);
}

.op.danger:hover:not(:disabled) {
  color: var(--bad);
  border-color: rgb(248 113 113 / 40%);
  background: var(--bad-weak);
}

@media (max-width: 720px) {
  .prow {
    flex-wrap: wrap;
    row-gap: 8px;
  }

  .prun {
    order: 3;
    width: 100%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .prow,
  .op {
    transition: none;
  }
}
</style>
