<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import Icon from '../../components/common/Icon.vue'
import { fmtTime } from '../../lib/format'
import { pickSelectedVersion } from './selected-version'
import { shotLabel } from './shot-utils'
import type { Asset, WorkspaceDetail } from '../../lib/types'

const props = defineProps<{
  detail: WorkspaceDetail
  assets: Asset[]
  selectedVersionId: number | null
  focusShotId?: string | null
}>()

const emit = defineEmits<{
  (e: 'select-version', versionId: number): void
  (e: 'open-asset', assetId: number): void
}>()

const versions = computed(() => props.detail.versions)
const selected = computed(() =>
  pickSelectedVersion(props.detail, props.selectedVersionId),
)
const manifest = computed(() => selected.value?.manifest ?? {})
const shots = computed(() => manifest.value.shots ?? [])

const versionsOpen = ref(true)
const shotsOpen = ref(shots.value.length > 0 && shots.value.length <= 6)
const assetsOpen = ref(true)

// 镜头清单默认缩略：只留瓦片与镜号，展开才显示提示词/动态/台词；展开态切版本即清空
const expandedShots = ref<Record<string, boolean>>({})
watch(
  () => selected.value?.id,
  () => {
    shotsOpen.value = shots.value.length > 0 && shots.value.length <= 6
    expandedShots.value = {}
  },
)

const shotEls = new Map<string, HTMLElement>()
function setShotRef(label: string, el: unknown): void {
  if (el instanceof HTMLElement) shotEls.set(label, el)
  else shotEls.delete(label)
}

// 从中间分镜条点镜头过来 = 要看这一镜：整节打开并自动展开该镜
watch(
  () => props.focusShotId,
  (id) => {
    if (!id) return
    shotsOpen.value = true
    expandedShots.value[id] = true
    void nextTick(() => {
      shotEls.get(id)?.scrollIntoView({ block: 'nearest' })
    })
  },
)
</script>

<template>
  <aside class="wb panel" aria-label="创作工作台">
    <section class="wsec" aria-label="版本时间线">
      <button
        class="sec-head"
        type="button"
        :aria-expanded="versionsOpen"
        @click="versionsOpen = !versionsOpen"
      >
        <Icon name="layers" :size="15" />
        <span>版本时间线</span>
        <Icon
          class="sec-chev"
          :class="{ open: versionsOpen }"
          name="chevron-down"
          :size="14"
        />
      </button>
      <div v-if="versionsOpen" class="sec-body">
        <div v-if="!versions.length" class="wb-empty">
          <Icon name="sparkles" :size="20" />
          <p>还没有结果</p>
          <p class="wb-empty-s">
            在左侧描述你想做的视频，助手完成后会在这里列出每个版本与分镜。
          </p>
        </div>
        <div v-else class="vlist">
          <button
            v-for="v in [...versions].reverse()"
            :key="v.id"
            class="vitem"
            :class="{
              active: v.id === selected?.id,
              current: v.id === detail.currentVersionId,
            }"
            type="button"
            @click="emit('select-version', v.id)"
          >
            <span class="vdot" aria-hidden="true" />
            <span class="vmain">
              <span class="vtop">
                <span class="vno mono">v{{ v.versionNo }}</span>
                <span v-if="v.id === detail.currentVersionId" class="vbadge"
                  >当前版本</span
                >
                <span class="vtime mono">{{ fmtTime(v.createdAt) }}</span>
              </span>
              <span v-if="v.summary || v.changeNote" class="vsum">{{
                v.summary || v.changeNote
              }}</span>
              <span
                v-if="v.id === selected?.id && v.summary && v.changeNote"
                class="vchange"
                >变更：{{ v.changeNote }}</span
              >
            </span>
          </button>
        </div>
      </div>
    </section>

    <section v-if="shots.length" class="wsec" aria-label="镜头清单">
      <button
        class="sec-head"
        type="button"
        :aria-expanded="shotsOpen"
        @click="shotsOpen = !shotsOpen"
      >
        <Icon name="video" :size="15" />
        <span>镜头清单（{{ shots.length }}）</span>
        <Icon
          class="sec-chev"
          :class="{ open: shotsOpen }"
          name="chevron-down"
          :size="14"
        />
      </button>
      <ul v-if="shotsOpen" class="shot-list">
        <li
          v-for="(shot, i) in shots"
          :key="`${shotLabel(shot, i)}-${i}`"
          :ref="(el) => setShotRef(shotLabel(shot, i), el)"
          class="shot-card"
          :class="{ focus: focusShotId === shotLabel(shot, i) }"
        >
          <span class="shot-thumb" :class="`tint-${i % 4}`">
            <Icon name="video" :size="15" />
          </span>
          <div class="shot-body">
            <div class="shot-head">
              <span class="shot-id">镜头 {{ shotLabel(shot, i) }}</span>
              <span v-if="shot.duration" class="shot-dur mono"
                >{{ shot.duration }}s</span
              >
              <button
                class="shot-toggle"
                type="button"
                :aria-expanded="
                  expandedShots[shotLabel(shot, i)] ? 'true' : 'false'
                "
                :aria-label="`${
                  expandedShots[shotLabel(shot, i)] ? '收起' : '展开'
                }镜头 ${shotLabel(shot, i)}`"
                @click="
                  expandedShots[shotLabel(shot, i)] =
                    !expandedShots[shotLabel(shot, i)]
                "
              >
                <Icon
                  class="st-chev"
                  :class="{ open: expandedShots[shotLabel(shot, i)] }"
                  name="chevron-down"
                  :size="13"
                />
              </button>
            </div>
            <template v-if="expandedShots[shotLabel(shot, i)]">
              <p v-if="shot.image_prompt" class="shot-prompt">
                {{ shot.image_prompt }}
              </p>
              <p v-if="shot.motion_prompt" class="shot-motion">
                <span class="shot-k">动态</span>{{ shot.motion_prompt }}
              </p>
              <p v-if="shot.lines?.length" class="shot-lines">
                <span class="shot-k">台词</span>{{ shot.lines.join(' / ') }}
              </p>
            </template>
          </div>
        </li>
      </ul>
    </section>

    <section v-if="assets.length" class="wsec" aria-label="版本资产">
      <button
        class="sec-head"
        type="button"
        :aria-expanded="assetsOpen"
        @click="assetsOpen = !assetsOpen"
      >
        <Icon name="folder" :size="15" />
        <span>版本资产（{{ assets.length }}）</span>
        <Icon
          class="sec-chev"
          :class="{ open: assetsOpen }"
          name="chevron-down"
          :size="14"
        />
      </button>
      <div v-if="assetsOpen" class="alist">
        <button
          v-for="a in assets"
          :key="a.id"
          class="asset-row"
          type="button"
          title="在内置查看器中打开"
          @click="emit('open-asset', a.id)"
        >
          <span class="asset-kind">{{ a.kind }}</span>
          <span class="asset-name">{{ a.name }}</span>
          <span class="asset-id mono">#{{ a.id }}</span>
        </button>
      </div>
    </section>
  </aside>
</template>

<style scoped src="./shot-tint.css"></style>

<style scoped>
.wb {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px 12px;
  min-height: 0;
  overflow-y: auto;
}

.wsec {
  display: flex;
  flex-direction: column;
}

.sec-head {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 8px 6px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
  transition:
    background 0.16s ease-out,
    color 0.16s ease-out;
}

.sec-head:hover {
  background: var(--hover);
}

.sec-head .ic {
  flex: none;
}

.sec-head > .ic:nth-child(1) {
  color: var(--accent-h);
}

.sec-chev {
  margin-left: auto;
  color: var(--text-3);
  transform: rotate(-90deg);
  transition: transform 0.16s ease-out;
}

.sec-chev.open {
  transform: rotate(0deg);
}

.sec-body {
  display: flex;
  flex-direction: column;
}

.wb-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 6px;
  padding: 26px 12px;
  color: var(--accent-h);
}

.wb-empty p {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-2);
}

.wb-empty .wb-empty-s {
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-3);
  max-width: 220px;
}

/* ---------- 版本时间线 ---------- */
.vlist {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 2px 0 6px;
}

.vitem {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  width: 100%;
  padding: 8px 10px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: inherit;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.16s ease-out,
    background 0.16s ease-out;
}

.vitem:hover {
  border-color: var(--border);
  background: var(--hover);
}

.vitem.active {
  border-color: color-mix(in srgb, var(--accent) 48%, transparent);
  background: var(--accent-weak);
}

.vdot {
  flex: none;
  width: 8px;
  height: 8px;
  margin-top: 5px;
  border-radius: 50%;
  background: var(--border-strong);
}

.vitem.current .vdot {
  background: var(--ok);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 20%, transparent);
}

.vmain {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.vtop {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.vno {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--text);
}

.vbadge {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--ok-weak);
  border: 1px solid color-mix(in srgb, var(--ok) 32%, transparent);
  color: var(--ok);
  font-size: 10.5px;
  line-height: 1;
  white-space: nowrap;
}

.vtime {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--text-3);
  white-space: nowrap;
}

.vsum {
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-2);
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.vchange {
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--text-3);
  word-break: break-word;
}

/* ---------- 镜头清单 ---------- */
.shot-list {
  list-style: none;
  margin: 0;
  padding: 2px 0 6px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.shot-card {
  display: flex;
  gap: 10px;
  padding: 9px 10px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel-2);
  transition:
    border-color 0.16s ease-out,
    background 0.16s ease-out,
    box-shadow 0.16s ease-out;
}

.shot-card.focus {
  border-color: color-mix(in srgb, var(--warn) 65%, transparent);
  background: color-mix(in srgb, var(--warn) 8%, var(--panel-2));
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--warn) 25%, transparent);
}

.shot-thumb {
  flex: none;
  width: 58px;
  height: 42px;
  border-radius: 7px;
  border: 1px solid var(--border);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--text);
  overflow: hidden;
}

.shot-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.shot-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.shot-id {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
}

.shot-dur {
  flex: none;
  margin-left: auto;
  font-size: 10.5px;
  color: var(--text-3);
}

.shot-toggle {
  flex: none;
  width: 20px;
  height: 20px;
  margin: -4px -4px -4px auto;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  transition:
    color 0.16s ease-out,
    background 0.16s ease-out;
}

.shot-toggle:hover {
  color: var(--text);
  background: var(--hover);
}

/* 时长已经把右侧让出来了，两个 auto 会把空隙对半分 */
.shot-dur + .shot-toggle {
  margin-left: 0;
}

.st-chev {
  transform: rotate(-90deg);
  transition: transform 0.16s ease-out;
}

.st-chev.open {
  transform: rotate(0deg);
}

.shot-prompt {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--text-2);
  word-break: break-word;
}

.shot-motion,
.shot-lines {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--text-3);
  word-break: break-word;
}

.shot-k {
  display: inline-block;
  margin-right: 5px;
  padding: 0 4px;
  border-radius: 4px;
  background: var(--chip-bg);
  color: var(--text-2);
  font-size: 10.5px;
}

/* ---------- 版本资产 ---------- */
.alist {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 2px 0 6px;
}

.asset-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 5px 8px;
  border: none;
  border-radius: 7px;
  background: transparent;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  text-decoration: none;
  color: var(--text-2);
  font-size: 12px;
  transition:
    background 0.16s ease-out,
    color 0.16s ease-out;
}

.asset-row:hover {
  background: var(--hover);
  color: var(--text);
}

.asset-kind {
  flex: none;
  padding: 0 6px;
  border-radius: 4px;
  background: var(--chip-bg);
  color: var(--text-3);
  font-size: 11px;
}

.asset-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.asset-id {
  flex: none;
  color: var(--text-3);
}

@media (prefers-reduced-motion: reduce) {
  .sec-head,
  .sec-chev,
  .vitem,
  .shot-card,
  .shot-toggle,
  .st-chev,
  .asset-row {
    transition: none;
  }
}
</style>
