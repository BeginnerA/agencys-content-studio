# M82 — 3D 导演台（3D 预演与机位）

> 归档戳：2026-12-24 · 设计冻结
> 状态：独立立项，可单独开工。与 M81 画布重构解耦——本稿只经「资产 / 参考图」通道与其它面相交。

## 一、背景与目标

### 1.1 背景

对标平台把「3D 导演台」作为资产库的一个分类（即梦示例画布中 1 个条目，角色 3D 模型 `pippit-role.glb`）。本仓目前没有任何 3D 能力：无 `three` 依赖、无 GLB 处理、无舞台文档。

创作者拍镜头前缺一个「摆位 → 布光 → 定机位 → 出预演图」的三维台面；现状只能靠文字提示词反复抽卡，角色位置、机位与透视完全不可控。

### 1.2 目标

1. 浏览器内可交互的 3D 舞台：摆放角色模型 / 道具 / 地面，设置相机与灯光；
2. 从任意机位渲染静帧（「拍照」），自动登记为项目资产；
3. 渲染图可直接进入资产库、画布节点，并作为分镜的参考图 / 首帧输入；
4. 一个舞台是一份项目内可保存、可复用的文档。

### 1.3 非目标（明确排除）

- 角色骨骼动画 / 蒙皮动画 / 物理仿真；
- 视频级 / 序列帧批量渲染；
- 文生 3D 或供应商 3D 生成（模型来自内置人台或 GLB 导入）；
- 与画布节点执行强绑（只经资产 / 参考图通道对接）。

## 二、领域模型

### 2.1 概念

| 概念 | 说明 | 真源 |
|---|---|---|
| 舞台 | 一份 3D 场景文档 | `stage3d_scenes`（新增） |
| 角色实例 | 舞台上的一个 3D 角色（模型 + 变换 + 姿态） | 舞台 `doc.actors` |
| 机位 | 一台相机（位置 / 朝向 / fov / 名称） | 舞台 `doc.cameras` |
| 模型资产 | GLB 文件 | `assets`（`kind='model'`，新增枚举值） |
| 渲染图 | 从某机位拍出的静帧 | `assets`（`kind='image'`，`purpose='stage3d_render'`） |

### 2.2 新增表

```text
stage3d_scenes
  id            integer primary key autoincrement
  project_id    integer not null
  name          text not null
  doc           text not null          -- JSON（下方 schema）
  cover_asset_id integer               -- 列表封面（最近一次渲染图）
  created_at    integer not null
  updated_at    integer not null
  index(project_id)
```

`doc`（版本化，服务端 Zod 校验）：

```text
{
  version: 1,
  environment: {
    background: '#rrggbb',
    ground: { visible: boolean, color: '#rrggbb', grid: boolean },
    lighting: [{ type: 'ambient'|'directional'|'point', color, intensity, position?: [x,y,z] }]
  },
  actors: [{
    id: string,
    name: string,
    modelAssetId: number | null,   // null → 内置人台
    entityId: number | null,       // 可选：绑到 characters 行（角色卡）
    transform: { position: [x,y,z], rotation: [x,y,z], scale: [x,y,z] },
    pose: 'stand' | 'custom',
    color: string
  }],
  cameras: [{
    id: string, name: string,
    position: [x,y,z], lookAt: [x,y,z], fov: number
  }],
  activeCameraId: string | null
}
```

- 模型资产：`assets.kind` 新增 `'model'`（`ext='glb'`），校验白名单同步；
- 内置人台：无模型资产时用基础几何体（胶囊 / 方块）做人台，零额外资源；
- 渲染图：`purpose='stage3d_render'`，`params` 记 `{ stageId, cameraId, stageUpdatedAt }` 供追溯。

## 三、服务端

新增 `services/stage3d/`：

- `listStages(projectId)` / `createStage(projectId, name)` / `getStage(sid)` / `updateStage(sid, patch)`（`doc` 全量校验，非法拒收 400）/ `deleteStage(sid)`；
- `registerStageRender(projectId, sid, cameraId, { dataUrl 或二进制 })`：经既有资产登记能力落盘 → `assets(kind='image', purpose='stage3d_render')`，并刷新 `cover_asset_id`；
- 不产生任何供应商调用与用量。

新增路由 `routes/stage3d.ts`：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v1/projects/:id/stage3d-scenes` | 舞台列表（含封面） |
| POST | `/api/v1/projects/:id/stage3d-scenes` | 新建舞台 |
| GET | `/api/v1/stage3d-scenes/:sid` | 舞台文档 |
| PATCH | `/api/v1/stage3d-scenes/:sid` | 改 doc / 改名 |
| DELETE | `/api/v1/stage3d-scenes/:sid` | 删除 |
| POST | `/api/v1/stage3d-scenes/:sid/renders` | 登记渲染图 → 返回资产 id |

## 四、前端

- Web 新增依赖 `three`（唯一新增依赖；含 GLTFLoader / OrbitControls / TransformControls）。
- 路由与页面：`views/stage3d/` 列表页 + 编辑器页（Vue 外壳承载 WebGL 画布）：
  - 场景树（角色 / 机位 / 道具）、属性面板；
  - 变换 gizmo（移动 / 旋转 / 缩放）；
  - 机位管理：新增 / 切换 / 编辑（位置、朝向、fov）；当前机位渲染取景框；
  - 「拍照」按钮 → `renderer.domElement.toBlob()` → 调 renders 接口登记资产。
- 资产入口：资产库新增「3D 导演台」分类（与 M81 资产库对接；M81 未落地时可走独立入口）。

## 五、与其它面的关系

| 面 | 关系 |
|---|---|
| 资产库（M81） | 新增「3D 导演台」分类；渲染图进「图片」类 |
| 画布（M81） | 渲染图作为资产卡可直接拖入节点 |
| 分镜（M81） | 镜头卡可把渲染图钉为参考 / 首帧 |
| 执行通道（M81） | 不参与生成步骤：`stage3d_render` 只是资产输入 |

## 六、分期

| 批 | 内容 | 依赖 | 验收 |
|---|---|---|---|
| M82-1 | 舞台文档模型（Zod）+ CRUD API + `assets.kind='model'` | — | 隔离库探针 |
| M82-2 | WebGL 舞台：渲染、相机、光照、内置人台 | M82-1 | 浏览器走查 |
| M82-3 | 变换 gizmo、机位管理、多机位 | M82-2 | 浏览器走查 |
| M82-4 | 渲染出图落库 + 资产入口 + GLB 上传 | M82-1 | 探针 + 走查 |
| M82-5 | 与画布 / 分镜的资产通道 | M82-4 | 走查 |

## 七、验证与门禁

- 新探针 `scripts/probe-m82.ts`（隔离库，零网络零计费）：舞台 CRUD、doc 非法拒收、渲染图登记后的资产元数据（kind / purpose / params）、`kind='model'` 过滤；
- 前端引入 `three` 后 `vite build` 通过、包体增量记录；
- 双端 `tsc` / `vue-tsc`、`check:comments`、`format:check`、`check:schema`。

## 八、明确排除

- 角色骨骼动画 / 蒙皮 / 物理仿真；
- 视频级或序列帧批量渲染；
- 文生 3D / 供应商 3D 生成；
- 3D 模型库管理（只做 GLB 上传 + 内置人台）。
