<script setup lang="ts">
/**
 * 3D 导演台左侧面板的「机位」页签：当前视角新建 + 机位预设封面卡 + 运镜预览。
 * 已添加的机位只在右侧「对象」面板显示与选中，这里不列场景里的机位实例。
 */
import { computed, ref } from 'vue'
import Icon from '../../components/common/Icon.vue'
import {
  STAGE3D_CAMERA_PRESETS,
  stage3dCameraPresetCoverUrl,
  type Stage3dCameraPreset,
} from './stage3d-camera-presets'
import {
  STAGE3D_CAMERA_MOVES,
  STAGE3D_CAMERA_MOVE_DURATION,
  type Stage3dCameraMovePreset,
} from './stage3d-camera-moves'

const props = defineProps<{
  cameraMoveId: string | null
  /** 面板顶部的搜索词（已按小写去空白归一） */
  query: string
}>()

const emit = defineEmits<{
  'add-camera': []
  'add-camera-preset': [preset: Stage3dCameraPreset]
  'play-camera-move': [preset: Stage3dCameraMovePreset]
}>()

function matchKw(...texts: Array<string | null | undefined>): boolean {
  const q = props.query
  if (!q) return true
  return texts.some((t) => (t ?? '').toLowerCase().includes(q))
}

const filteredCameraPresets = computed(() =>
  STAGE3D_CAMERA_PRESETS.filter((p) => matchKw(p.name)),
)
const filteredCameraMoves = computed(() =>
  STAGE3D_CAMERA_MOVES.filter((p) => matchKw(p.name, p.desc)),
)

const CAMERA_MOVE_MODE_LABEL: Record<Stage3dCameraMovePreset['mode'], string> =
  {
    fixed_target: '固定注视点',
    fixed_camera: '固定机位',
  }

/** 视角封面取不到（静态资源缺失）时回落成图标，不留一块空图框 */
const brokenCovers = ref<Record<string, boolean>>({})

function cameraPresetTitle(preset: Stage3dCameraPreset): string {
  return preset.anchorPose
    ? `按预设「${preset.name}」新建机位（需先选中一个角色作前景角色）`
    : `按预设「${preset.name}」新建机位`
}
</script>

<template>
  <section class="s3d-group">
    <div class="group-head"><span>全部</span></div>
    <div class="card-grid">
      <div class="asset-card">
        <button
          type="button"
          class="card-btn"
          title="按当前视角添加机位"
          @click="emit('add-camera')"
        >
          <span class="card-thumb"><Icon name="camera" :size="26" /></span>
          <span class="card-title">当前视角</span>
          <span class="card-sub">机位</span>
        </button>
      </div>
      <div v-for="p in filteredCameraPresets" :key="p.id" class="asset-card">
        <button
          type="button"
          class="card-btn"
          :title="cameraPresetTitle(p)"
          @click="emit('add-camera-preset', p)"
        >
          <span class="card-thumb view">
            <img
              v-if="!brokenCovers[p.id]"
              :src="stage3dCameraPresetCoverUrl(p.id)"
              :alt="`${p.name}视角`"
              loading="lazy"
              @error="brokenCovers[p.id] = true"
            />
            <Icon v-else name="video" :size="24" />
          </span>
          <span class="card-title">{{ p.name }}</span>
          <span class="card-sub">选择拍摄对象</span>
        </button>
      </div>
    </div>
    <div v-if="filteredCameraPresets.length === 0" class="group-hint">
      没有匹配的机位预设
    </div>
    <div class="group-hint">
      卡片图即该预设的取景效果；过肩镜头需先选中一个角色作前景角色
    </div>
  </section>

  <section class="s3d-group">
    <div class="group-head"><span>运镜</span></div>
    <div v-if="filteredCameraMoves.length > 0" class="card-grid">
      <div
        v-for="m in filteredCameraMoves"
        :key="m.id"
        class="asset-card"
        :class="{ on: props.cameraMoveId === m.id }"
      >
        <button
          type="button"
          class="card-btn"
          :title="
            props.cameraMoveId === m.id
              ? `停止预览运镜「${m.name}」`
              : `播放运镜「${m.name}」预览：${m.desc}`
          "
          @click="emit('play-camera-move', m)"
        >
          <span class="card-thumb">
            <Icon name="film" :size="24" />
          </span>
          <span class="card-title">{{ m.name }}</span>
          <span class="card-sub">{{ CAMERA_MOVE_MODE_LABEL[m.mode] }}</span>
        </button>
      </div>
    </div>
    <div v-else class="group-hint">没有匹配的运镜</div>
    <div class="group-hint">
      运镜为预览：从当前机位按预设路径播 {{ STAGE3D_CAMERA_MOVE_DURATION }}
      秒（不改机位姿态），再点一次停止
    </div>
  </section>
</template>

<style scoped src="./stage3d-cards.css" />
