# M83 — 多轨剪辑器（自由时间轴编辑器与多轨渲染）

> 归档戳：2026-12-24 · 设计冻结
> 状态：独立立项，可单独开工。与 M81「剪辑阶段页」的边界见 §1.3。

## 一、背景与目标

### 1.1 现状

- 合成走单一时间轴：`pipeline/actions/ffmpeg-merge` 按 `params.timeline`（`EditTimeline` 快照）产出成片；合成配置覆盖转场、BGM、SFX、字幕、片头尾 / 水印（`compose-config`）；
- 已有剪辑工程交换导出：`edit-exchange` 支持 FCPXML / EDL / OTIO；
- 已有精确返修：字幕、合成输入（`rework`）；
- **但没有交互式时间轴**：不能增删轨道、拖拽裁剪、叠加画中画 / 多音轨。

### 1.2 目标

1. 多轨时间轴编辑器：视频轨、叠加轨（overlay）、音频轨、字幕 / 文字轨；
2. 以项目 + 集（可选 run）为单位维护剪辑文档；
3. 多轨渲染产出成片，并可导出剪辑工程交换包；
4. 与资产库 / 分镜打通：镜头资产一键入轨；可从既有 `EditTimeline` 快照导入初始文档。

### 1.3 与 M81「剪辑阶段页」的边界

| | M81 剪辑阶段页 | M83 多轨剪辑器（本稿） |
|---|---|---|
| 形态 | 按镜头序列的合成台（单轨序列 + 既有 compose 契约） | 自由时间轴：多轨、裁剪、移动、叠加 |
| 编辑对象 | 镜头顺序 + 转场 / BGM / SFX / 字幕 / 水印 / 画幅 | `edit_documents` 时间轴文档 |
| 渲染 | 既有 `ffmpeg_merge` 单轨 | 新增多轨渲染 |

两者可共用资产与成片，但**文档各异、互不依赖**：M81 未落地不影响本稿开工。

## 二、领域模型

### 2.1 新增表

```text
edit_documents
  id              integer primary key autoincrement
  project_id      integer not null
  episode_id      integer                -- 可选：归属集
  run_id          integer                -- 可选：来源 run
  name            text not null
  fps             integer not null default 25
  width           integer not null
  height          integer not null
  doc             text not null          -- JSON（下方 schema）
  doc_rev         integer not null default 0   -- 乐观并发
  render_status   text not null default 'idle' -- idle|rendering|ready|failed
  render_asset_id integer
  render_error    text
  created_at      integer not null
  updated_at      integer not null
  index(project_id), index(project_id, episode_id)
```

### 2.2 文档 schema（`doc`，版本化，服务端 Zod 校验）

```text
{
  version: 1,
  tracks: [
    {
      id: string,
      kind: 'video' | 'overlay' | 'audio' | 'text',
      name: string,
      muted: boolean,
      locked: boolean,
      clips: [
        {
          id: string,
          assetId: number,              -- 素材真源（assets）
          startSec: number,             -- 轨道内起点
          inSec: number,                -- 素材裁切入点
          outSec: number,               -- 素材裁切出点
          volume?: number,              -- audio: 0-2
          fadeInSec?: number,
          fadeOutSec?: number,
          transition?: { type: string, durSec: number },
          text?: string,                -- text 轨
          style?: object,               -- text 轨字幕样式
          transform?: object            -- overlay: { x, y, w, h, opacity }
        }
      ]
    }
  ]
}
```

- 同轨 clip 不允许重叠；总时长 = 各轨最远结束点；
- `startSec / inSec / outSec` 为帧对齐（按 `fps` 取整）；
- 轨类型优先级：`video` 打底 → `overlay` 叠层 → `text` 字幕 → `audio` 声轨。

### 2.3 与 `EditTimeline` 快照的关系

- `EditTimeline`（`params.timeline`）继续作为合成产物的只读溯源快照；
- `edit_documents` 是剪辑文档的编辑真源；**从快照导入是单向的**（导入后不再跟随快照变化）。

## 三、渲染

- 新服务层 `services/edit-timeline/`：
  - `renderDocument(docId)`：异步渲染（`render_status: rendering → ready / failed`，产物登记为 `assets(kind='video', purpose='edit_render', params={ documentId, docRev })`）；
  - `buildMultiTrackArgs(doc, assetPaths, outPath)`：纯函数构建 `ffmpeg` 的 `filter_complex`（叠加、音量、淡入淡出、转场、字幕烧录）；
  - 复用 `services/ffmpeg`；不修改既有 `ffmpeg-merge` 单轨实现（兼容）。
- 并发/去重：同一文档 `rendering` 时再次请求返回现有作业，不重复起 ffmpeg。
- 进程重启：遗留 `rendering` 的行在启动时置 `failed`（原因：服务重启中断），可重新发起。

## 四、编辑交互（前端）

- 新页面 `views/timeline/`：
  - 时间标尺 + 播放头 + 缩放；轨道头（名称 / 音轨静音 / 锁定）+ 片段块；
  - 片段拖拽移动、拉边裁剪、吸附（镜头边界 / 播放头）；拆分 / 删除 / 复制粘贴；
  - 转场挂在片段边界；音量 / 淡入淡出在音频片段；
  - 预览：按播放头对齐多轨素材（video 播放；overlay / text 用层叠层渲染）；
  - 撤销 / 重做（局部队列，保存时提交 doc）。
- 保存：`PATCH /edit-documents/:id` 携带 `{ doc, rev }`；`rev` 不一致 → 409，前端提示重新拉取。

## 五、接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v1/projects/:id/edit-documents` | 列表（可按 `episodeId` 过滤） |
| POST | `/api/v1/projects/:id/edit-documents` | 新建（空文档或模板） |
| POST | `/api/v1/projects/:id/edit-documents/from-run` | 从 run 的 `params.timeline` 导入初始文档 |
| GET | `/api/v1/edit-documents/:id` | 读文档（含 `docRev` / `renderStatus`） |
| PATCH | `/api/v1/edit-documents/:id` | 保存文档（乐观并发 `rev`） |
| DELETE | `/api/v1/edit-documents/:id` | 删除 |
| POST | `/api/v1/edit-documents/:id/render` | 发起渲染（异步） |
| GET | `/api/v1/edit-documents/:id/render-status` | 渲染状态 / 产物资产 id |
| POST | `/api/v1/edit-documents/:id/edit-exchange` | 导出剪辑工程（FCPXML / EDL / OTIO，扩展 `edit-exchange` 支持多轨文档） |

## 六、分期

| 批 | 内容 | 依赖 | 验收 |
|---|---|---|---|
| M83-1 | `edit_documents` 表 + 文档 schema（Zod）+ CRUD + 乐观并发 | — | 隔离库探针 |
| M83-2 | 从 `params.timeline` 导入初始文档（映射 segments / lines / sfx / bgm / subtitle） | M83-1 | 探针 |
| M83-3 | 多轨渲染：`buildMultiTrackArgs` + 异步作业 + 产物登记 | M83-1 | 探针（ffmpeg 缺失见 §七）+ 实弹 |
| M83-4 | 时间轴编辑前端（录制 / 拖拽 / 裁剪 / 预览 / 撤销重做） | M83-1 | 浏览器走查 |
| M83-5 | 工程交换导出（多轨） + 与资产库 / 分镜的入轨通道 | M83-3、M83-4 | 走查 |

## 七、验证与门禁

- 新探针 `scripts/probe-m83.ts`（隔离库，零网络零计费）：
  - CRUD 与 doc 非法拒收（轨道类型非法 / 同轨重叠 / 时间倒挂）；
  - 乐观并发（`rev` 不一致 → 409）；
  - 从 `params.timeline` 导入映射逐项对账；
  - 多轨渲染：本机 `ffmpeg` 缺失时显式登记 `SKIP`（按仓库三态约定），可用时断言产物资产与时长；
- 既有 `edit-exchange` / `ffmpeg-merge` 回归不变；
- 双端 `tsc` / `vue-tsc`、`check:comments`、`format:check`、`check:schema`。

## 八、明确排除

- 关键帧动画（缩放 / 位移关键帧）——仅保留基础转场与淡入淡出；
- 嵌套序列（子序列）；
- 多人协作编辑；
- 音频混音器（多段增益自动化）——只留片段级 volume / fade。
