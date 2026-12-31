# agencys-content-studio · 百工工作室

> 本地优先的 AI 内容创作工作室 —— 用模板化流水线，把一句话想法变成可发布的成片。

百工工作室是一个跑在个人电脑上的内容创作平台（本地单机 Web 应用：数据库与密钥文件只存本机；仅在调用你配置的云端 AI 供应商时，必要的提示词/参考素材与鉴权信息才会发送给该供应商，选用本地模型则全程离线）。内置 17 个创作模板，覆盖「选题 → 生产 → 平台适配 → 发布 → 复盘回灌」内容全链路；统一管理角色、场景与素材资产；对接云端与本地 AI 供应商（LLM / 图像 / 视频 / 语音）；支持一键打包绿色便携版，分发给没有任何开发环境的人使用。

## 功能特性

**三种创作方式**

- **智能创作**（原轻松创作）：项目内独立智能 Agent——一句话描述想法，由 LLM 意图路由**自动调度全部专业模板**（命中即直调/编排多段链），未命中模板时合成临时流程执行；注册制角色（策划/编剧/分镜师/运营）智能编队署名、右侧面板按上下文动态呈现。对话可带参考图 / 参考视频附件，待批准时一次批准即开工，事件流实时透出进度，单轮可中止；成片在运行详情页继续精修（候选版本选片、字幕/合成入参精确返修、参数热调）。历史 easy 批准链已下线，旧会话仅可查看产物
- **模板流水线**：按「我想做什么」选场景卡启动，DAG 并行调度、人工闸门（批准 / 驳回 / 免审放行）、断点续跑、单步重跑、批量运行，支持多模板编排串链与段间自动级联。新增体裁 = 新增一份 YAML，零代码、保存即生效
- **创作画布**：素材自由摆放 + 引用连线 + 就地生成（文生图 / 图生图 / 文生视频 / 图生视频 / TTS / LLM / 视频合成），支持局部重绘、消除、扩图与变体抽卡；成片可一键导出 FCPXML / EDL / OTIO 多轨剪辑工程

**平台能力**

- **统一资产**：角色 / 场景 / 道具实体库、参考图链、风格预设、版本与追溯、回收站、跨项目全局素材池、图像质量检测
- **输入源扩展**：小说导入（txt / md / docx / epub）自动分集改编、URL 素材抓取、长视频解析（抽帧 + ASR + 时间轴）与视频反推
- **品牌与分发**：平台 / 项目 / 运行三层品牌配置（字幕 / 水印 / 片头片尾）、多画幅、发布包导出；AIGC 合规标识——元数据隐式标识（GB 45438-2025 六字段）恒写不可关，「AI生成」显式角标默认开（开关在平台 / 项目设置 → 品牌），发布包附 AI生成内容说明.txt；素材混剪成片、开场标题字卡、短剧商业化结构设计
- **成本与用量**：逐次调用的用量与单价快照、预算闸门、计费幂等；密钥保管条目可现查厂商账户余额（只读旁证，点一次查一次、不写库）；发布登记与数据复盘回灌

**AI 供应商**

- LLM / 图像 / 视频 / 语音四通道，每通道可建多个实例；OpenAI 兼容协议，在线拉取模型、一键连通测试
- 本地模型：LocalAI 零代码接入（复用 OpenAI 兼容实例）、ComfyUI 适配；本地向量记忆基于 ONNX，完全离线
- 密钥仅存本地 `data/secrets.json`（0600），不入库、不进 git

## 快速开始

环境要求：**Node 22+**、**pnpm**。

```bash
git clone https://gitee.com/agencys/agencys-content-studio.git   # GitHub 镜像：https://github.com/BeginnerA/agencys-content-studio.git
cd agencys-content-studio
pnpm install            # 自动下载内置 ffmpeg / ffprobe（约 150MB）
cp .env.example .env    # 填入 AGENT_LLM_API_KEY
pnpm dev
```

启动后：

- Web 工作台：<http://127.0.0.1:5273>
- 服务端 API：<http://127.0.0.1:3001>

首次启动自动建库（SQLite）并初始化供应商目录。其余供应商密钥在「设置 → AI 配置」页录入即可，无需改代码。

## 文档

| 文档 | 内容 |
|---|---|
| [上手指南](docs/getting-started.md) | 四步跑通第一条流水线 + 场景对照表 + 闭环链路 |
| [模板详表](docs/templates.md) | 19 个内置模板的场景、要点与典型工作流链 |
| [AI 配置](docs/ai-config.md) | 四通道供应商配置、记忆与本地模型 |
| [本地模型接线](docs/local-zero-code-wiring.md) | LocalAI / ComfyUI 接入说明 |
| [回归测试](docs/testing.md) | 全链路回归路径与探针说明 |
| [便携包](docs/portable-packaging.md) | 绿色便携版构建与分发指南 |
| [里程碑速览](docs/milestones.md) | 各版本能力明细与验证命令 |
| [验收快照](docs/acceptance.md) | 历史验收记录 |
| [设计留档](docs/records/README.md) | 里程碑设计文档索引 |

## 开发

```bash
pnpm build              # 双端构建
pnpm typecheck          # 双端类型检查
pnpm ci:check           # 一键门禁：typecheck → check:schema → web:build → check:comments → @acs/web format:check → @acs/server format:check → check:scrollbars → validate:templates → probe:ci
pnpm probe:ci           # 全量探针（默认并发 4 且带 --strict-skip，121 枚 / 9670 项断言 / 跳过 19，墙钟约 16–21 分钟随负载）
pnpm validate:templates # 模板校验
```

- **推送前钩子**：`.githooks/pre-push` 跑静态七环（typecheck / check:schema / @acs/web format:check / @acs/server format:check / check:scrollbars / check:comments / validate:templates，不含前端构建与探针），需一次性启用：`git config core.hooksPath .githooks`

- **探针三态**：断言除通过/失败外还有跳过（`SKIP`），前置缺失（缺字体、缺 git、模型未就绪）走显式跳过登记，不再写成恒真断言冒充通过；一枚探针只跑出跳过项时，`pnpm probe:all` 默认只在汇总里单列警示不算红，`pnpm probe:ci` 带 `--strict-skip` 把它判红，零断言且零跳过始终判红。模板校验的出厂对账闸另打 `GATE1=ACTIVE` / `GATE1=SKIPPED(原因)` 供管道分辨「生效」与「跳过」。

- **便携包**：`pnpm package:portable` 产出 `dist-portable/百工工作室-便携版/`（自带 Node 运行时与全部依赖），对方解压双击「启动.bat」即用；内置密钥 / 数据库防泄漏与冒烟自检。现成下载 → [GitHub Release v0.4.0](https://github.com/BeginnerA/agencys-content-studio/releases/tag/v0.4.0)
- **协议适配层**：`@agencys/ai-provider-kit` 以 Git 标签依赖（当前 `#v2.7.0`）由 `pnpm install` 自动从 Gitee 拉取；升级 = 在 kit 仓库打新标签后改标签号重装，本地联调可临时改 `file:` 引用（勿提交本地路径）

## 目录结构

| 路径 | 说明 |
|---|---|
| `apps/server` | Hono API + 流水线引擎 + 供应商适配层 |
| `apps/web` | Vue3 工作台 |
| `docs/` | 活文档（见上表） |
| `docs/records/` | 里程碑设计留档（冻结快照） |
| `workspace/templates/` | 流水线模板 YAML（在线编辑，保存即生效） |
| `workspace/prompts/` | LLM 提示词模板 |
| `data/` | SQLite 数据库、密钥文件、本地模型（运行时生成） |

## License

[Apache-2.0](LICENSE)
