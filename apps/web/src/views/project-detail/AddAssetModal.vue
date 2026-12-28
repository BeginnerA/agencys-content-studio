<script setup lang="ts">
import { ref } from 'vue'
import Modal from '../../components/common/Modal.vue'
import Icon from '../../components/common/Icon.vue'
import Select from '../../components/common/Select.vue'
import type { ProjectDetailApi } from './use-project-detail'

const props = defineProps<{ s: ProjectDetailApi }>()
const {
  showAddAsset,
  addAssetTab,
  uploadPurpose,
  uploadFilesSel,
  uploading,
  uploadErr,
  onUploadChange,
  doUpload,
  fetchUrl,
  fetching,
  fetchErr,
  doFetchSource,
} = props.s

/** 原生 file input 藏在主题化按钮后面（浏览器默认控件在暗色面板里是一块亮斑） */
const fileInput = ref<HTMLInputElement | null>(null)

const TABS = [
  { key: 'file', label: '上传文件', icon: 'upload' },
  { key: 'url', label: '从 URL 抓取', icon: 'link' },
] as const

const PURPOSE_OPTIONS = [
  { value: 'source', label: '素材 source（设定/参考底稿）' },
  { value: 'reference_character', label: '角色参考 reference_character' },
  { value: 'brief', label: '题材简报 brief' },
  { value: 'archive', label: '归档 archive' },
]

/** 说明写成整串常量：模板里的字面文本换行会被 Vue 压成一个空格，落在中文句中就是看得见的白缝 */
const UPLOAD_HINT = '入库按 sha256 去重，同一文件重复上传不会多占一份。'
const FETCH_HINT =
  '服务端抓取正文（超时 15s / ≤5MB / 内网地址已拦截）；提取不足 200 字符视为反爬页失败，请改用文件导入。'
const FETCH_DISCLAIMER =
  '⚠ 版权提示：抓取内容仅供个人素材整理，请遵守目标站点服务条款与版权规定，由抓取者承担相应责任。'
</script>

<template>
  <Modal
    v-if="showAddAsset"
    title="添加素材"
    :width="520"
    @close="showAddAsset = false"
  >
    <div class="seg" role="tablist" aria-label="入库方式">
      <button
        v-for="t in TABS"
        :key="t.key"
        type="button"
        role="tab"
        class="seg-btn"
        :class="{ on: addAssetTab === t.key }"
        :aria-selected="addAssetTab === t.key"
        @click="addAssetTab = t.key"
      >
        <Icon :name="t.icon" :size="13" /> {{ t.label }}
      </button>
    </div>

    <template v-if="addAssetTab === 'file'">
      <label class="fld">
        用途
        <Select v-model="uploadPurpose" :options="PURPOSE_OPTIONS" />
      </label>
      <div class="fld">
        文件（可多选）
        <div class="pick">
          <button
            type="button"
            class="btn sm"
            :disabled="uploading"
            @click="fileInput?.click()"
          >
            <Icon name="upload" :size="12" /> 选择文件
          </button>
          <input
            ref="fileInput"
            type="file"
            multiple
            class="hide"
            @change="onUploadChange"
          />
          <span v-if="uploadFilesSel.length" class="picked">
            已选 {{ uploadFilesSel.length }} 个
          </span>
          <span v-else class="muted">未选文件</span>
        </div>
      </div>
      <ul v-if="uploadFilesSel.length" class="files">
        <li v-for="f in uploadFilesSel" :key="f.name + f.size">
          {{ f.name }}
        </li>
      </ul>
      <p class="muted hint">{{ UPLOAD_HINT }}</p>
      <div v-if="uploadErr" class="err-text">{{ uploadErr }}</div>
    </template>

    <template v-else>
      <label class="fld">
        网页地址
        <input
          v-model="fetchUrl"
          type="url"
          placeholder="https://example.com/article"
          :disabled="fetching"
          @keydown.enter.prevent="doFetchSource"
        />
      </label>
      <p class="muted hint">{{ FETCH_HINT }}</p>
      <div class="disclaimer">{{ FETCH_DISCLAIMER }}</div>
      <div v-if="fetchErr" class="err-text">{{ fetchErr }}</div>
    </template>

    <template #footer>
      <button
        class="btn"
        :disabled="addAssetTab === 'url' ? fetching : uploading"
        @click="showAddAsset = false"
      >
        取消
      </button>
      <button
        v-if="addAssetTab === 'file'"
        class="btn primary"
        :disabled="uploading || !uploadFilesSel.length"
        @click="doUpload"
      >
        {{ uploading ? '上传中…' : '上传入库' }}
      </button>
      <button
        v-else
        class="btn primary"
        :disabled="fetching || !fetchUrl.trim()"
        @click="doFetchSource"
      >
        {{ fetching ? '抓取中…' : '抓取入库' }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
/* 二选一的入库通道：一条轨道两枚胶囊，选中态靠底色而非描边 */
.seg {
  display: inline-flex;
  gap: 3px;
  margin-bottom: 14px;
  padding: 3px;
  background: var(--panel-2);
  border: 1px solid var(--border);
  border-radius: 9px;
}

.seg-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 12px;
  border: none;
  border-radius: 7px;
  background: none;
  color: var(--text-2);
  font-size: 12.5px;
  white-space: nowrap;
  transition:
    background 0.16s,
    color 0.16s;
}

.seg-btn:hover {
  color: var(--text);
}

.seg-btn.on {
  background: var(--accent-weak);
  color: var(--text);
}

.pick {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 6px;
}

.hide {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  border: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
}

.picked {
  font-size: 12px;
  color: var(--text-2);
}

.files {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin: 0 0 10px;
  padding: 0;
  list-style: none;
}

.files li {
  max-width: 100%;
  padding: 2px 7px;
  background: var(--chip-bg);
  border: 1px solid var(--border);
  border-radius: 6px;
  color: var(--text-2);
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
}

.disclaimer {
  margin-top: 10px;
  padding: 8px 10px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--warn, #b45309);
  background: rgb(245 158 11 / 10%);
  border: 1px solid rgb(245 158 11 / 28%);
  border-radius: 8px;
}

@media (prefers-reduced-motion: reduce) {
  .seg-btn {
    transition: none;
  }
}
</style>
