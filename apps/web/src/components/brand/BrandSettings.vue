<script setup lang="ts">
/**
 * 品牌设置（三处复用同一表单）
 * - scope='platform'：平台品牌（settings.brand）——字幕样式 + 水印/片头/片尾上传/预览/参数/清除
 * - scope='project'：项目品牌（projects.settings.brand）——表单填「平台被项目覆盖后的生效值」，
 *   保存只写与平台真正偏离的字段，未偏离的字段继续跟随全局；界面单列全局来源与参数
 * - scope='run'：run 级覆盖（_compose.brand）——水印/片头尾三态（继承/禁用/自定义）+ 显示继承值与来源
 * 字幕字体是内置常用字族下拉（SUB_FONT_OPTIONS，与合成设置的字幕节共用一张表），
 * 选中值原样写进 ASS 的 FontName；不在表内的存量手填值保留为可选顶置项。
 * 全部操作不触发执行（提示「重新合成后生效」）；成功后 emit changed。
 */
import { computed, ref, watch } from 'vue'
import { brandAssetApi } from '../../lib/api'
import type { BrandConfig } from '../../lib/types'
import ColorField from '../common/ColorField.vue'
import Icon from '../common/Icon.vue'
import VideoPlayer from '../common/VideoPlayer.vue'
import Select from '../common/Select.vue'
import { SUB_DEFAULTS, WM_POSITIONS, layerSummary } from './brand-form-helpers'
import type { LayerKind } from './brand-form-helpers'
import { useBrandForm } from './use-brand-form'
import { useBrandAssets } from './use-brand-assets'
import { useBrandRun } from './use-brand-run'
import { useBrandPlatform } from './use-brand-platform'
import { useBrandActions } from './use-brand-actions'

const props = defineProps<{
  scope: 'platform' | 'project' | 'run'
  projectId?: number
  runId?: number
}>()
const emit = defineEmits<{
  changed: []
  preview: [data: { brand: BrandConfig; wmFile: string }]
}>()

const loading = ref(true)
const busy = ref(false)
const err = ref('')
const notice = ref('')

/** 操作封装：busy → 执行 → notice + emit changed / 失败 err */
async function wrap(fn: () => Promise<void>, okMsg: string) {
  if (busy.value) return
  busy.value = true
  err.value = ''
  notice.value = ''
  try {
    await fn()
    notice.value = okMsg
    emit('changed')
  } catch (e) {
    err.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}

// ---------- 公共表单状态（水印参数 + 片头尾开关 + 字幕样式）——拆至：./use-brand-form ----------
const form = useBrandForm()
const {
  wmEnabled,
  wmPosition,
  wmOpacity,
  wmWidth,
  wmMargin,
  introEnabled,
  outroEnabled,
  complianceEnabled,
  complianceCheckEnabled,
  subOn,
  subFont,
  subSize,
  subColor,
  subOutlineColor,
  subOutline,
  subShadow,
  subMarginV,
  subAlign,
  subBold,
  subPersisted,
  fontOpts,
  collectSub,
  fillCommon,
} = form

// 角标以合规检查为前提：关掉检查时角标同步取消勾选（存量「检查关 + 角标开」的配置载入后也归一为未启用）
watch(complianceCheckEnabled, (on) => {
  if (!on) complianceEnabled.value = false
})

// ---------- 项目素材资产（拆至：./use-brand-assets） ----------
const assets = useBrandAssets(props)
const { imgAssets, vidAssets, assetName, assetFileUrl, refreshProjectAssets } =
  assets

const SUB_ALIGN_OPTIONS = [
  { value: 2, label: '底部居中' },
  { value: 5, label: '中部居中' },
  { value: 8, label: '顶部居中' },
]
const fontSelectOptions = computed(() =>
  fontOpts.value.map((o) => ({ value: o.v, label: o.t })),
)
const wmPositionOptions = computed(() =>
  WM_POSITIONS.map((p) => ({ value: p.v, label: p.t })),
)
const imgAssetOptions = computed(() => [
  { value: 0, label: '不使用项目资产（跟随全局来源）' },
  ...imgAssets.value.map((a) => ({ value: a.id, label: `#${a.id} ${a.name}` })),
])
const imgAssetRunOptions = computed(() => [
  { value: 0, label: '继承项目/平台素材' },
  ...imgAssets.value.map((a) => ({ value: a.id, label: `#${a.id} ${a.name}` })),
])
const vidAssetOptions = computed(() => [
  { value: 0, label: '不使用项目资产（跟随全局来源）' },
  ...vidAssets.value.map((a) => ({ value: a.id, label: `#${a.id} ${a.name}` })),
])

// ---------- 平台文件路径（platform/project 预览 + 表单联动共用） ----------
const wmFile = ref('')
const introFile = ref('')
const outroFile = ref('')

// ---------- platform scope（拆至：./use-brand-platform） ----------
const platform = useBrandPlatform({ wrap, form, wmFile, introFile, outroFile })
const {
  platformBrand,
  previewTs,
  previewBroken,
  applyPlatformBrand,
  onPreviewErr,
  loadPlatform,
  savePlatformSlot,
  savePlatformSubtitle,
  savePlatformCompliance,
} = platform

// ---------- run scope（拆至：./use-brand-run） ----------
const run = useBrandRun(
  props,
  { wmPosition, wmOpacity, wmWidth, wmMargin },
  { wrap, imgAssets },
)
const {
  wmMode,
  introMode,
  outroMode,
  wmAssetIdRun,
  inheritBrand,
  loadRun,
  saveRunWatermark,
  saveRunClip,
  runWmBtnText,
  clipModeOf,
  setClipMode,
} = run

/** 上层摘要行：project 看平台层，run 看平台+项目合并层（措辞与缺省判据同一份） */
const globalLine = (kind: LayerKind) =>
  layerSummary('全局', platformBrand.value, kind)
const inheritLine = (kind: LayerKind) =>
  layerSummary('继承', inheritBrand.value, kind, assetName)

// ---------- 品牌操作（project 载入 / 上传·清除 / 保存 + 预览实时联动）另拆至 ./use-brand-actions ----------
const {
  wmAssetId,
  introAssetId,
  outroAssetId,
  fileInput,
  pendingSlot,
  pickFile,
  onFilePicked,
  clearSlot,
  saveProjectSlot,
  saveProjectSubtitle,
  saveProjectCompliance,
  wmParamsDisabled,
} = useBrandActions({
  props,
  emit,
  loading,
  err,
  busy,
  wrap,
  form,
  assets,
  platform,
  run,
  wmFile,
  introFile,
  outroFile,
})
</script>

<template>
  <div class="bs">
    <div v-if="loading" class="muted">加载中…</div>
    <template v-else>
      <!-- ===== 字幕样式（platform / project） ===== -->
      <section v-if="scope !== 'run'" class="bs-sec">
        <div class="bs-h">
          <Icon name="pencil" :size="12" />
          <span>字幕样式</span>
          <span v-if="scope === 'platform'" class="muted bs-tip"
            >平台默认（项目与单次运行可覆盖）；未配置时用默认基线（字号
            {{ SUB_DEFAULTS.size }}% 短边 / 底边距
            {{ SUB_DEFAULTS.marginV }}%）</span
          >
          <span v-else class="muted bs-tip"
            >启用即项目覆盖（单次运行还可再覆盖）；未启用即跟随{{
              globalLine('subtitle')
            }}</span
          >
        </div>
        <label class="bs-ck">
          <input v-model="subOn" type="checkbox" :disabled="busy" />
          <span class="muted">启用自定义字幕样式</span>
        </label>
        <div class="st-grid" :class="{ off: !subOn }">
          <div class="bs-row">
            <span class="bs-lb">字体</span>
            <Select
              v-model="subFont"
              class="bs-sel grow"
              :options="fontSelectOptions"
              :disabled="busy || !subOn"
            />
          </div>
          <div class="bs-row">
            <span class="bs-lb">字号</span>
            <input
              v-model.number="subSize"
              type="number"
              class="bs-num"
              min="0.8"
              max="6"
              step="0.1"
              :disabled="busy || !subOn"
            />
            <span class="muted">%</span>
            <span class="bs-lb bs-lb-2">描边</span>
            <input
              v-model.number="subOutline"
              type="number"
              class="bs-num"
              min="0"
              max="0.5"
              step="0.01"
              :disabled="busy || !subOn"
            />
            <span class="muted">%</span>
            <span class="bs-lb bs-lb-2">阴影</span>
            <input
              v-model.number="subShadow"
              type="number"
              class="bs-num"
              min="0"
              max="8"
              step="1"
              :disabled="busy || !subOn"
            />
          </div>
          <div class="bs-row">
            <span class="bs-lb">字色</span>
            <ColorField
              v-model="subColor"
              swatch
              class="bs-color"
              aria-label="字色"
              :disabled="busy || !subOn"
            />
            <span class="muted mono">{{ subColor.toUpperCase() }}</span>
            <span class="bs-lb bs-lb-2">描边色</span>
            <ColorField
              v-model="subOutlineColor"
              swatch
              class="bs-color"
              aria-label="描边色"
              :disabled="busy || !subOn"
            />
            <span class="muted mono">{{ subOutlineColor.toUpperCase() }}</span>
          </div>
          <div class="bs-row">
            <span class="bs-lb">底边距</span>
            <input
              v-model.number="subMarginV"
              type="number"
              class="bs-num"
              min="0"
              max="10"
              step="0.5"
              :disabled="busy || !subOn"
            />
            <span class="muted">%</span>
            <span class="bs-lb bs-lb-2">对齐</span>
            <Select
              v-model="subAlign"
              class="bs-sel"
              :options="SUB_ALIGN_OPTIONS"
              :disabled="busy || !subOn"
            />
            <label class="bs-ck bs-ck-in">
              <input
                v-model="subBold"
                type="checkbox"
                :disabled="busy || !subOn"
              />
              <span class="muted">加粗</span>
            </label>
          </div>
        </div>
        <div class="bs-row">
          <button
            class="btn sm"
            :class="{ primary: subOn }"
            :disabled="busy || (!subOn && !subPersisted)"
            @click="
              scope === 'platform'
                ? savePlatformSubtitle()
                : saveProjectSubtitle()
            "
          >
            <Icon name="check" :size="12" />
            {{ subOn ? '保存样式' : '清除样式（用默认/继承）' }}
          </button>
          <span class="muted bs-tip">保存后重新合成生效</span>
        </div>
      </section>

      <!-- ===== 水印 ===== -->
      <section class="bs-sec">
        <div class="bs-h">
          <Icon name="imageplus" :size="12" />
          <span>水印</span>
          <span class="muted bs-tip">
            {{
              scope === 'platform'
                ? '平台水印（推荐 PNG 透明底；项目与单次运行可覆盖来源）'
                : scope === 'project'
                  ? '未选项目素材即跟随全局（选中即项目覆盖；单次运行还可再覆盖）'
                  : '单次运行覆盖（叠加于字幕之上，呈现最顶层）'
            }}
          </span>
        </div>

        <!-- 来源：平台上传 -->
        <template v-if="scope === 'platform'">
          <div class="bs-row">
            <img
              v-if="wmFile && !previewBroken.watermark"
              class="bs-wm"
              :src="brandAssetApi.fileUrl('watermark', previewTs.watermark)"
              alt="水印预览"
              @error="onPreviewErr('watermark')"
              @load="previewBroken.watermark = false"
            />
            <span v-if="wmFile" class="muted bs-file" :title="wmFile">{{
              wmFile
            }}</span>
            <span v-else class="muted">未上传水印图片</span>
            <span class="grow" />
            <button
              class="btn sm"
              :disabled="busy"
              @click="pickFile('watermark')"
            >
              <Icon name="upload" :size="12" />
              {{ wmFile ? '替换' : '上传图片' }}
            </button>
            <button
              v-if="wmFile"
              class="btn sm danger"
              :disabled="busy"
              @click="clearSlot('watermark')"
            >
              <Icon name="trash" :size="12" /> 清除
            </button>
          </div>
        </template>

        <!-- 来源：项目资产 -->
        <template v-else-if="scope === 'project'">
          <div class="bs-row">
            <img
              v-if="wmAssetId > 0 && !previewBroken.watermark"
              class="bs-wm"
              :src="assetFileUrl(wmAssetId)"
              alt="水印预览"
              @error="onPreviewErr('watermark')"
              @load="previewBroken.watermark = false"
            />
            <span class="bs-lb">素材</span>
            <Select
              v-model="wmAssetId"
              class="bs-sel grow"
              :options="imgAssetOptions"
              :disabled="busy"
            />
            <button
              class="btn sm"
              :disabled="busy"
              @click="pickFile('watermark')"
            >
              <Icon name="upload" :size="12" /> 上传图片
            </button>
          </div>
          <div class="muted bs-tip">{{ globalLine('watermark') }}</div>
        </template>

        <!-- 来源：run 三态覆盖 -->
        <template v-else>
          <div
            class="bs-row bs-radios"
            role="radiogroup"
            aria-label="水印覆盖模式"
          >
            <label class="bs-radio"
              ><input
                v-model="wmMode"
                type="radio"
                value="inherit"
                :disabled="busy"
              />
              继承</label
            >
            <label class="bs-radio"
              ><input
                v-model="wmMode"
                type="radio"
                value="off"
                :disabled="busy"
              />
              禁用</label
            >
            <label class="bs-radio"
              ><input
                v-model="wmMode"
                type="radio"
                value="custom"
                :disabled="busy"
              />
              自定义</label
            >
          </div>
          <div class="muted bs-tip">{{ inheritLine('watermark') }}</div>
          <div v-if="wmMode === 'custom'" class="bs-row">
            <span class="bs-lb">素材</span>
            <Select
              v-model="wmAssetIdRun"
              class="bs-sel grow"
              :options="imgAssetRunOptions"
              :disabled="busy"
            />
          </div>
        </template>

        <!-- 参数（三 scope 共用；run 仅自定义时可编辑） -->
        <div
          class="bs-row"
          :class="{ dim: scope === 'run' && wmMode !== 'custom' }"
        >
          <span class="bs-lb">位置</span>
          <Select
            v-model="wmPosition"
            class="bs-sel"
            :options="wmPositionOptions"
            :disabled="wmParamsDisabled"
          />
          <span class="bs-lb bs-lb-2">透明度</span>
          <input
            v-model.number="wmOpacity"
            type="number"
            class="bs-num"
            min="5"
            max="100"
            step="5"
            :disabled="wmParamsDisabled"
          />
          <span class="muted">%</span>
          <span class="bs-lb bs-lb-2">宽度</span>
          <input
            v-model.number="wmWidth"
            type="number"
            class="bs-num"
            min="3"
            max="50"
            step="1"
            :disabled="wmParamsDisabled"
          />
          <span class="muted">%</span>
          <span class="bs-lb bs-lb-2">边距</span>
          <input
            v-model.number="wmMargin"
            type="number"
            class="bs-num"
            min="0"
            max="200"
            step="4"
            :disabled="wmParamsDisabled"
          />
          <span class="muted">px</span>
        </div>

        <div class="bs-row">
          <label class="bs-ck" v-if="scope !== 'run'">
            <input v-model="wmEnabled" type="checkbox" :disabled="busy" />
            <span class="muted">启用（需有素材来源才生效）</span>
          </label>
          <span class="grow" />
          <button
            v-if="scope === 'platform'"
            class="btn sm primary"
            :disabled="busy"
            @click="savePlatformSlot('watermark')"
          >
            <Icon name="check" :size="12" /> 保存水印设置
          </button>
          <button
            v-else-if="scope === 'project'"
            class="btn sm primary"
            :disabled="busy"
            @click="saveProjectSlot('watermark')"
          >
            <Icon name="check" :size="12" /> 保存项目水印
          </button>
          <button
            v-else
            class="btn sm"
            :class="{ primary: wmMode !== 'inherit' }"
            :disabled="busy"
            @click="saveRunWatermark"
          >
            <Icon name="check" :size="12" /> {{ runWmBtnText }}
          </button>
        </div>
      </section>

      <!-- ===== 片头 / 片尾（结构同构，逐槽渲染） ===== -->
      <section
        v-for="slot in ['intro', 'outro'] as const"
        :key="slot"
        class="bs-sec"
      >
        <div class="bs-h">
          <Icon :name="slot === 'intro' ? 'film' : 'flag'" :size="12" />
          <span>{{ slot === 'intro' ? '片头' : '片尾' }}</span>
          <span class="muted bs-tip">
            {{
              scope === 'platform'
                ? '平台视频（拼接于正片前后；时长 ffprobe，音轨丢弃）'
                : scope === 'project'
                  ? '未选项目素材即跟随全局（选中即项目覆盖）'
                  : '单次运行覆盖（继承 / 禁用 / 强制启用）'
            }}
          </span>
        </div>

        <!-- 来源：平台上传 -->
        <template v-if="scope === 'platform'">
          <div class="bs-row">
            <VideoPlayer
              v-if="
                (slot === 'intro' ? introFile : outroFile) &&
                !previewBroken[slot]
              "
              class="bs-video"
              compact
              :src="brandAssetApi.fileUrl(slot, previewTs[slot])"
              :label="`预览${slot === 'intro' ? '片头' : '片尾'}`"
              @fail="onPreviewErr(slot)"
            />
            <span
              v-if="slot === 'intro' ? introFile : outroFile"
              class="muted bs-file"
              :title="introFile || outroFile"
            >
              {{ slot === 'intro' ? introFile : outroFile }}
            </span>
            <span v-else class="muted"
              >未上传{{ slot === 'intro' ? '片头' : '片尾' }}视频</span
            >
            <span class="grow" />
            <button class="btn sm" :disabled="busy" @click="pickFile(slot)">
              <Icon name="upload" :size="12" />
              {{
                (slot === 'intro' ? introFile : outroFile) ? '替换' : '上传视频'
              }}
            </button>
            <button
              v-if="slot === 'intro' ? introFile : outroFile"
              class="btn sm danger"
              :disabled="busy"
              @click="clearSlot(slot)"
            >
              <Icon name="trash" :size="12" /> 清除
            </button>
          </div>
        </template>

        <!-- 来源：项目资产 -->
        <template v-else-if="scope === 'project'">
          <div class="bs-row">
            <span class="bs-lb">素材</span>
            <Select
              v-if="slot === 'intro'"
              v-model="introAssetId"
              class="bs-sel grow"
              :options="vidAssetOptions"
              :disabled="busy"
            />
            <Select
              v-else
              v-model="outroAssetId"
              class="bs-sel grow"
              :options="vidAssetOptions"
              :disabled="busy"
            />
            <button class="btn sm" :disabled="busy" @click="pickFile(slot)">
              <Icon name="upload" :size="12" /> 上传视频
            </button>
          </div>
          <div class="muted bs-tip">{{ globalLine(slot) }}</div>
        </template>

        <!-- 来源：run 三态覆盖 -->
        <template v-else>
          <div
            class="bs-row bs-radios"
            role="radiogroup"
            :aria-label="`${slot === 'intro' ? '片头' : '片尾'}覆盖模式`"
          >
            <label class="bs-radio"
              ><input
                type="radio"
                :checked="clipModeOf(slot) === 'inherit'"
                :disabled="busy"
                @change="setClipMode(slot, 'inherit')"
              />
              继承</label
            >
            <label class="bs-radio"
              ><input
                type="radio"
                :checked="clipModeOf(slot) === 'off'"
                :disabled="busy"
                @change="setClipMode(slot, 'off')"
              />
              禁用</label
            >
            <label class="bs-radio"
              ><input
                type="radio"
                :checked="clipModeOf(slot) === 'on'"
                :disabled="busy"
                @change="setClipMode(slot, 'on')"
              />
              强制启用</label
            >
          </div>
          <div class="muted bs-tip">{{ inheritLine(slot) }}</div>
        </template>

        <div class="bs-row">
          <label class="bs-ck" v-if="scope !== 'run'">
            <input
              v-if="slot === 'intro'"
              v-model="introEnabled"
              type="checkbox"
              :disabled="busy"
            />
            <input
              v-else
              v-model="outroEnabled"
              type="checkbox"
              :disabled="busy"
            />
            <span class="muted">启用（需有素材来源才生效）</span>
          </label>
          <span class="grow" />
          <button
            v-if="scope === 'platform'"
            class="btn sm primary"
            :disabled="busy"
            @click="savePlatformSlot(slot)"
          >
            <Icon name="check" :size="12" /> 保存{{
              slot === 'intro' ? '片头' : '片尾'
            }}设置
          </button>
          <button
            v-else-if="scope === 'project'"
            class="btn sm primary"
            :disabled="busy"
            @click="saveProjectSlot(slot)"
          >
            <Icon name="check" :size="12" /> 保存项目{{
              slot === 'intro' ? '片头' : '片尾'
            }}
          </button>
          <button
            v-else
            class="btn sm"
            :class="{
              primary: (slot === 'intro' ? introMode : outroMode) !== 'inherit',
            }"
            :disabled="busy"
            @click="saveRunClip(slot)"
          >
            <Icon name="check" :size="12" />
            {{
              (slot === 'intro' ? introMode : outroMode) === 'inherit'
                ? '清除覆盖（用继承）'
                : '保存覆盖'
            }}
          </button>
        </div>
      </section>

      <!-- ===== 合规角标（AI生成） ===== -->
      <section v-if="scope !== 'run'" class="bs-sec">
        <div class="bs-h">
          <Icon name="shield" :size="12" />
          <span>合规角标</span>
          <span class="muted bs-tip"
            >{{
              scope === 'platform'
                ? '平台默认（项目与单次运行可覆盖）'
                : '未勾选即跟随全局（勾选即项目覆盖；单次运行还可再覆盖）'
            }}；视频右下角「AI生成」白字角标（GB 45438-2025
            合规要求）；元数据隐式标识恒写不可关</span
          >
        </div>
        <div class="bs-row">
          <label class="bs-ck">
            <input
              v-model="complianceCheckEnabled"
              type="checkbox"
              :disabled="busy"
            />
            <span class="muted">启用合规检查（词库扫描与拦截）</span>
          </label>
          <label class="bs-ck">
            <input
              v-model="complianceEnabled"
              type="checkbox"
              :disabled="busy || !complianceCheckEnabled"
            />
            <span class="muted">启用合规角标（AI生成）</span>
          </label>
          <span v-if="!complianceCheckEnabled" class="muted bs-tip">
            角标需先启用合规检查
          </span>
          <span class="grow" />
          <button
            v-if="scope === 'platform'"
            class="btn sm primary"
            :disabled="busy"
            @click="savePlatformCompliance()"
          >
            <Icon name="check" :size="12" /> 保存合规设置
          </button>
          <button
            v-else
            class="btn sm primary"
            :disabled="busy"
            @click="saveProjectCompliance()"
          >
            <Icon name="check" :size="12" /> 保存项目合规设置
          </button>
        </div>
        <div v-if="scope === 'project'" class="muted bs-tip">
          {{ globalLine('compliance') }}
        </div>
        <div class="muted bs-tip">
          角标保存后重新合成生效；角标以合规检查为前提，关闭合规检查会同时取消角标勾选。合规检查关闭后，后续运行跳过词库扫描与拦截（运行详情「参数」页可对单次运行覆盖）
        </div>
      </section>

      <input
        ref="fileInput"
        type="file"
        class="bs-fileinput"
        :accept="pendingSlot === 'watermark' ? 'image/*' : 'video/*'"
        @change="onFilePicked"
      />

      <div v-if="err" class="err-text">{{ err }}</div>
      <div v-if="notice" class="bs-notice">
        <Icon name="check" :size="12" /> {{ notice }}
      </div>
    </template>
  </div>
</template>

<style scoped src="./brand-settings.css"></style>
