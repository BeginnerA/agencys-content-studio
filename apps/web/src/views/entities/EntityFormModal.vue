<script setup lang="ts">
import { computed } from 'vue'
import Modal from '../../components/common/Modal.vue'
import Icon from '../../components/common/Icon.vue'
import Select from '../../components/common/Select.vue'
import EntityRefsPanel from '../../components/project/EntityRefsPanel.vue'
import type { EntitiesApi } from './use-entities'
const props = defineProps<{ s: EntitiesApi }>()
const {
  kind,
  cfg,
  projects,
  busy,
  showForm,
  form,
  formErr,
  reportRefsState,
  layeredRows,
  refsTakeover,
  assetOptions,
  assetsLoading,
  uploadEl,
  uploading,
  upNote,
  poolUploadEl,
  poolUploading,
  clones,
  cloneSel,
  onCloneSelChange,
  onPickProject,
  toggleRef,
  save,
  pickUpload,
  onUploadPick,
  pickPoolUpload,
  onPoolUploadPick,
} = props.s

/** 状态变体条目（textarea 每行一条）：分层面板 stateKey 下拉的数据源 */
const formStatesList = computed(() =>
  form.states
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean),
)

/**
 * 勾选区在分层链路接管扁平列时只读：该列由服务端按启用分层行重算，
 * 此处勾选的变化既不会被保存（保存不送该列），也不该让用户误以为改了就算。
 * 接管含三种情形：已有分层行、分层清单读取失败、面板尚未回读完（打开弹层就立刻保存）——
 * 后两种下不写该列是保守方向（宁可让用户在面板里重试，也不用旧快照整列覆盖）。
 * 登记与停用统一在下方分层面板进行。
 */
const layeredReadonly = computed(() => form.id > 0 && refsTakeover.value)

const GENDER_OPTIONS = [
  { value: '', label: '未设定' },
  { value: 'female', label: '女' },
  { value: 'male', label: '男' },
]
const cloneOptions = computed(() => [
  {
    value: '',
    label: clones.value.length
      ? '选克隆音色（clone:{id}）…'
      : '音色库为空（先到 Settings → 音色库复刻）',
  },
  ...clones.value.map((c) => ({
    value: String(c.id),
    label: `${c.name}（${c.providerKey} / ${c.model}）`,
  })),
])
const projectOptions = computed(() => [
  { value: 0, label: '全局（挂全局池参考图）' },
  ...projects.value.map((p) => ({
    value: p.id,
    label: `项目#${p.id} ${p.name}`,
  })),
])
</script>

<template>
  <Modal
    v-if="showForm"
    :title="form.id ? `编辑${cfg.label}「${form.name}」` : `新建${cfg.label}`"
    :width="720"
    @close="showForm = false"
  >
    <!-- 基本信息 -->
    <div class="section">
      <div class="section-title">基本信息</div>
      <div class="frow">
        <label class="fld">
          {{ cfg.nameLabel }} <span class="req">*</span>
          <input v-model="form.name" type="text" :placeholder="cfg.namePh" />
        </label>
        <label class="fld">
          别名（逗号 / 顿号分隔）
          <input
            v-model="form.aliases"
            type="text"
            :placeholder="cfg.aliasPh"
          />
        </label>
      </div>
    </div>

    <!-- 视觉描述 -->
    <div class="section">
      <div class="section-title">视觉描述</div>
      <label class="fld">
        {{ cfg.apLabel }}
        <textarea v-model="form.appearance" rows="3" :placeholder="cfg.apPh" />
      </label>
      <label class="fld">
        必须剔除 negative
        <textarea v-model="form.negative" rows="2" :placeholder="cfg.negPh" />
      </label>
    </div>

    <!-- 声音设定（仅角色） -->
    <div v-if="kind === 'character'" class="section">
      <div class="section-title">声音设定</div>
      <!-- 人设性别：存角色 meta.gender（无新DB列），含配音模板启动时据此从目录候选自动选用同性别声线 -->
      <label class="fld voice-fld">
        <span class="voice-label"
          >人设性别（配音自动选声依据，未设定则需启动时手动确认）</span
        >
        <Select
          v-model="form.gender"
          class="voice-sel gender-sel"
          :options="GENDER_OPTIONS"
        />
      </label>
      <!-- [B③] 声线描述：自然语言短语，仅供展示/审计，不进 TTS 声链 -->
      <label class="fld voice-fld">
        <span class="voice-label">声线描述（人设参考，不下发 TTS）</span>
        <textarea
          v-model="form.voiceDesc"
          rows="2"
          placeholder="如：软糯童声 / 成年男声、低沉沙哑"
          class="voice-ta"
        />
      </label>
      <label class="fld voice-fld">
        <span class="voice-label"
          >音色令牌 / 克隆（进 TTS 声线链 L2，选填）</span
        >
        <div class="voice-row">
          <textarea
            v-model="form.voice"
            rows="2"
            placeholder="供应商音色令牌，如 Cherry / 网关 模型:音色（留空走默认降级）"
            class="voice-ta"
          />
          <!-- 选克隆音色：选中写入 clone:{id}（服务端换克隆端点并覆盖为克隆绑定模型）；选首项仅清除克隆令牌 -->
          <Select
            v-model="cloneSel"
            :options="cloneOptions"
            class="voice-sel"
            @change="onCloneSelChange"
          />
        </div>
      </label>
    </div>

    <!-- 状态与简介 -->
    <div class="section">
      <div class="section-title">状态与简介</div>
      <label v-if="kind === 'character'" class="fld">
        状态变体 states（每行一条；格式「剧情节点：状态短语」；节点优先用「第N场
        / 第N集」定位词，出图逐镜自动命中）
        <textarea
          v-model="form.states"
          rows="2"
          placeholder="如：第5场受伤：额头绷带"
        />
      </label>
      <label class="fld">
        简介 summary
        <input
          v-model="form.summary"
          type="text"
          :placeholder="cfg.summaryPh"
        />
      </label>
    </div>

    <div class="refbox">
      <div class="rhead">
        <span>{{ cfg.refLabel }}</span>
        <span v-if="!form.id" class="muted">
          归属：
          <Select
            v-model="form.projectId"
            :options="projectOptions"
            style="width: 200px"
            @change="onPickProject"
          />
        </span>
        <span v-else class="muted"
          >归属：{{
            form.projectId
              ? `项目#${form.projectId}（不可改）`
              : '全局（挂全局池参考图，不可改）'
          }}</span
        >
        <button
          v-if="form.id"
          class="btn tiny"
          type="button"
          style="margin-left: auto"
          :disabled="uploading"
          @click="pickUpload"
        >
          <Icon name="plus" :size="12" />
          {{
            uploading
              ? '上传中…'
              : form.projectId
                ? '上传新图'
                : '上传入池并挂接'
          }}
        </button>
        <!-- 新建全局态：无实体可挂，文件直传全局素材池，入池后在下方缩略图勾选 -->
        <button
          v-else-if="!form.projectId"
          class="btn tiny"
          type="button"
          style="margin-left: auto"
          :disabled="poolUploading"
          @click="pickPoolUpload"
        >
          <Icon name="plus" :size="12" />
          {{ poolUploading ? '上传中…' : '上传到全局池' }}
        </button>
        <input
          ref="uploadEl"
          type="file"
          accept="image/*"
          class="hidden-file"
          @change="onUploadPick"
        />
        <input
          ref="poolUploadEl"
          type="file"
          accept="image/*"
          multiple
          class="hidden-file"
          @change="onPoolUploadPick"
        />
      </div>
      <div v-if="upNote" class="up-note">{{ upNote }}</div>
      <template>
        <div v-if="assetsLoading" class="muted" style="font-size: 12px">
          图片加载中…
        </div>
        <div
          v-else-if="!assetOptions.length"
          class="muted"
          style="font-size: 12px"
        >
          {{
            form.projectId
              ? '该项目暂无图片资产（先出图或导入素材）'
              : '全局素材池暂无图片（可「上传到全局池」/ 上传新图，或全局素材批量生成）'
          }}
        </div>
        <div v-else class="thumbs">
          <button
            v-for="a in assetOptions"
            :key="a.id"
            class="thumb"
            :class="{ on: form.refIds.includes(a.id) }"
            :title="
              layeredReadonly
                ? `${a.name}（该列由参考分层链路接管：请在下方分层面板登记/停用）`
                : a.name
            "
            :disabled="layeredReadonly"
            @click="toggleRef(a.id)"
          >
            <img
              :src="a.urls.thumb ?? a.urls.file"
              :alt="a.name"
              loading="lazy"
            />
            <span v-if="form.refIds.includes(a.id)" class="ck"
              ><Icon name="check" :size="11" :stroke-width="2.6"
            /></span>
          </button>
        </div>
        <div class="muted" style="font-size: 11.5px">
          已选 {{ form.refIds.length }} 张（点击切换；建议覆盖主要角度/光线）
          <template v-if="!form.projectId"
            >；全局实体仅可挂全局素材池图片</template
          >
        </div>
      </template>
    </div>

    <!-- 参考分层管理：仅已落库实体可分层登记（新建需先保存） -->
    <EntityRefsPanel
      v-if="form.id"
      :key="form.id"
      :entity-id="form.id"
      :entity-name="form.name"
      :states="formStatesList"
      :project-id="form.projectId"
      :assets="assetOptions"
      @flat="reportRefsState($event)"
    />
    <div v-if="form.id && refsTakeover" class="muted layer-hint">
      <template v-if="layeredRows > 0">
        该实体已有
        {{ layeredRows }}
        条分层登记：扁平参考列由服务端按启用分层行重算，
      </template>
      <template v-else>
        分层登记清单还没读到（正在读取或读取失败，面板内有服务端原文）：本轮保存不会写扁平参考列，
      </template>
      上方勾选区仅供查看当前挂接情况，勾选改动不会被保存；
      登记、停用与删除请在下方分层面板逐行操作。
    </div>

    <div v-if="formErr" class="err-text">{{ formErr }}</div>
    <template #footer>
      <button class="btn" @click="showForm = false">取消</button>
      <button class="btn primary" :disabled="busy" @click="save">
        {{ busy ? '保存中…' : '保存' }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.up-note {
  color: var(--ok);
  font-size: 12px;
}

.hidden-file {
  display: none;
}

/* ---- 分组 ---- */
.section {
  margin-bottom: 4px;
}

.section + .section {
  padding-top: 12px;
  border-top: 1px solid var(--border);
}

.section-title {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-3);
  letter-spacing: 0.5px;
  text-transform: uppercase;
  margin-bottom: 10px;
}

/* ---- 两栏行 ---- */
.frow {
  display: flex;
  gap: 12px;
}

.frow .fld {
  flex: 1;
}

/* ---- 声音行：textarea + select 并排 ---- */
.voice-fld {
  margin-bottom: 0;
}

.voice-label {
  display: block;
  margin-bottom: 5px;
}

.voice-row {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}

.voice-row .voice-ta {
  flex: 1;
  min-width: 0;
}

.voice-row .voice-sel {
  flex: none;
  width: 220px;
  margin-top: 5px;
  font-size: 12.5px;
}

/* 人设性别下拉：独立一行，宽度贴合选项文案 */
.gender-sel {
  width: 160px;
  margin-top: 5px;
  font-size: 12.5px;
}

/* ---- 参考图 ---- */
.refbox {
  margin-top: 4px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.rhead {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 12.5px;
  color: var(--text-2);
}

.thumbs {
  display: flex;
  gap: 7px;
  overflow-x: auto;
  padding: 3px 2px 7px;
}

.thumb {
  position: relative;
  flex: none;
  width: 58px;
  height: 74px;
  padding: 0;
  border-radius: 7px;
  overflow: hidden;
  border: 2px solid var(--border);
  background: var(--panel-2);
  cursor: pointer;
  transition: border-color 0.15s;
}

.thumb img {
  width: 100%;
  height: 100%;
  /* 同素材卡：横版定妆照 contain 免裁 */
  object-fit: contain;
  display: block;
}

.thumb:hover {
  border-color: rgb(99 102 241 / 55%);
}

/* 已有分层登记时勾选区只读：保留可见与选中态，但去掉「可点」的手感 */
.thumb:disabled {
  cursor: default;
  opacity: 0.75;
}

.thumb:disabled:not(.on):hover {
  border-color: var(--border);
}

.thumb.on {
  border-color: var(--accent);
}

.thumb .ck {
  position: absolute;
  right: 2px;
  bottom: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--accent);
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.btn.tiny {
  padding: 3px 10px;
  font-size: 12px;
  border-radius: 7px;
}

.layer-hint {
  font-size: 11.5px;
  line-height: 1.5;
}
</style>
