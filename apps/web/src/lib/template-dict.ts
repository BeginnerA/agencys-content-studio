/**
 * 模板配置字典：把 YAML 模板字段翻译成普通使用者能看懂的说明。
 * 纯展示层数据（不参与引擎执行），供「字段速查」弹层与说明书视图消费。
 * ACTION_TEXT/ACTION_DESC 的键集与 server `apps/server/src/pipeline/loader.ts` 的
 * KNOWN_ACTIONS、KIND_TEXT 的键集与同文件 inputs kind 合法集、「启动表单 inputs」组的
 * 条目名与 `apps/server/src/pipeline/types.ts` 的 TemplateInputDef 字段名，由
 * `apps/server/scripts/web-dict-audit.ts`（probe-web-logic 的「字典」分节）对账：
 * 现行动作必须逐一有词条，字典多出的键只能落在 loader.RETIRED_ACTIONS 名单内，
 * 任一侧增删而未同步另一侧即判红（不再依赖手工提醒）。
 * 已退场动作的词条是有意保留的：历史 run 的模板快照与步骤行仍带这些 action key，
 * 运行详情要按中文名回显这些步骤；词条只服务展示，不代表该动作还能被新模板声明或派发执行。
 */

export interface HelpItem {
  name: string
  desc: string
  example?: string
  /** 加载期强校验项：缺了模板直接报错，速查表上打「必填」标记 */
  req?: boolean
}

export interface HelpGroup {
  title: string
  note?: string
  items: HelpItem[]
}

/** 全部可注册 action 的通俗名（步骤列表/流程徽标旁展示；键集须与 loader.KNOWN_ACTIONS 相等） */
export const ACTION_TEXT: Record<string, string> = {
  manual_ingest: '素材导入',
  publication_ingest: '发布记录入库',
  literal: '文本直落',
  ai_text: 'AI 写文本',
  ai_image: 'AI 出图',
  ai_video: 'AI 生成视频',
  tts: '配音合成',
  subtitle: '字幕生成',
  dialogue_subtitle: '对白逐镜转写',
  ffmpeg_merge: '合成成片',
  text_split: '文本切分',
  video_analyze: '视频解析',
  image_analyze: '图片反推',
  memory_write: '写入记忆',
  memory_recall: '召回记忆',
  memory_summary: '记忆压缩',
  character_sync: '角色建档',
  entity_sync: '场景道具建档',
  compliance_check: '合规检查',
  research: '材料准备',
  adapt_audit: '改编忠实度回查',
}

/** action 一句话用途（速查表「动作字典」组） */
const ACTION_DESC: Record<string, string> = {
  manual_ingest: '到 Web 里粘贴文本或上传素材，人工准备物料',
  publication_ingest:
    '把启动时勾选的平台发布记录装配成复盘文档，免导 CSV（复盘回灌专用）',
  literal:
    '不调模型，直接把给定文本或引用的上游内容落成一个素材（画布接模板时最常用的桥接件）',
  ai_text: '按提示词文件生成文稿、台词、分镜文案等文本',
  ai_image: '按分镜或提示词生成图片；批量步骤通常是「每个分镜一张图」',
  ai_video: '为分镜生成视频片段；支持首帧参考图保持视觉一致',
  tts: '把台词逐句合成配音（声线可在角色库或默认参数里定）',
  subtitle: '对白切句估时，产出可烧录的字幕文件（SRT）',
  dialogue_subtitle:
    '逐镜拿真实音轨做语音转写产字幕，比按台词估时更准（需批准方案里带转写配置）',
  ffmpeg_merge: '把画面 + 配音 + 字幕合成一条成片 mp4',
  text_split: '长文（如小说）按章切分，产出章节资产',
  video_analyze:
    '读一条视频：抽帧 + 音轨转写，反推分镜与文案（复刻既有片子时用）',
  image_analyze:
    '逐张反推图片的主体/风格/构图/色板，产出可直接投产的出图提示词',
  memory_write: '把这一步的内容沉淀到长期记忆，供以后创作参考',
  memory_recall: '从长期记忆里检索参考内容，注入后续生成',
  memory_summary:
    '把长内容压缩成摘要写进长期记忆（层级：项目 / 系列 / 单集 / 自定义）',
  character_sync: '角色档案 + 定妆照入库，保证跨集角色不漂移',
  entity_sync: '场景 / 道具档案与参考图入库，供出图时锚定',
  compliance_check:
    '先扫本地违禁词库，再（可选）让模型复审，产出合规报告并标记产物',
  research:
    '双模式备料：手动把上传素材合并成一份汇编，或按赛事联网检索并逐条标注来源',
  adapt_audit: '对照章节原文回查改编有没有漏掉、改掉、多加，产出忠实度报告',
}

export function actionText(a: string): string {
  return ACTION_TEXT[a] ?? TAG_TEXT[a] ?? a
}

/** 系统自写标签键（非 action 键，来自服务端 tag 生产者）：未命中的自由标签由 actionText 原样返回 */
export const TAG_TEXT: Record<string, string> = {
  compose: '合成成片',
}

/** 输入字段类型：中文名 + 说明（说明书视图与速查表共用；键须与服务端 loader inputs kind 合法集同步维护） */
export const KIND_TEXT: Record<string, string> = {
  text: '文本',
  int: '整数',
  float: '小数',
  bool: '开关',
  select: '单选',
  multi_select: '多选',
  date: '日期',
  files: '文件',
  publications: '发布记录',
}

const KIND_DESC: Record<string, string> = {
  text: '一句话或一段话（如：创意、目标平台）',
  int: '整数（如：目标秒数、数量）',
  float: '小数（如：音量比例、倍速）',
  bool: '是 / 否 开关',
  select:
    '从 options 候选项里单选（下拉框，如：风格、分辨率；可用 option_labels 配中文显示名）',
  multi_select:
    '从 options 候选项里多选（如：目标平台、标签；可用 option_labels 配中文显示名）',
  date: '日期（YYYY-MM-DD，日期选择器）',
  files: '图片 / 音频等文件（可用 accept 限定格式）',
  publications: '勾选项目发布记录（复盘回灌专用，无需导 CSV）',
}

/** 分组标题里的数量随字典实际长度取，避免加了动作而标题还停在旧数字 */
const ACTION_COUNT = Object.keys(ACTION_TEXT).length
const KIND_COUNT = Object.keys(KIND_TEXT).length

/** 字段速查弹层的分组内容（新建模板「能配什么」的完整字典） */
export const HELP_GROUPS: HelpGroup[] = [
  {
    title: '模板信息（YAML 最外层）',
    note: '决定模板叫什么、出现在哪里、如何被挑选。除 key 外都可选。',
    items: [
      {
        name: 'key',
        req: true,
        desc: '模板唯一标识，同时是文件名（仅字母 / 数字 / 下划线 / 中划线）；创建后不可修改',
        example: 'quick-video',
      },
      {
        name: 'version',
        desc: '版本号，做了实质修改后 +1（写成数字；仅作标识，不影响运行）',
        example: '1',
      },
      {
        name: 'name',
        desc: '模板显示名，出现在场景卡、项目页等界面；不写则拿 key 当名字',
        example: '快速视频',
      },
      {
        name: 'description',
        desc: '一句话介绍（“适合：… 流程：…”），帮使用者挑选模板',
        example: '适合：一句话创意快速出片',
      },
      {
        name: 'genre',
        desc: '体裁标签，用于展示分类；不写 = other（通用）',
        example:
          'drama_short（短剧）/ talking_head（口播）/ note（图文）/ article（长文）/ other（通用）',
      },
      {
        name: 'scene',
        desc: '出现在「启动流水线」的哪个分组；不写或写了未知值都归到「其他」组',
        example: 'produce 出成品 / plan 做规划 / operate 发布与复盘',
      },
      {
        name: 'next',
        desc: '完成后推荐的下游模板 key 列表（运行页「下一步建议」）；引用了不存在的模板会在保存时告警',
        example: '[review-restock]',
      },
      {
        name: 'visibility',
        desc: '写 conversation = 对话内部模板：仅供创作对话调度（Agent 合成的临时流程即属此类），手动启动 / 排程 / 建项目的选择器里看不到它',
        example: 'conversation',
      },
      {
        name: 'builtin',
        desc: '写 true = 系统出厂内置模板，界面只读、服务端拒绝改删（自己新建的模板不要加）',
        example: 'true',
      },
      {
        name: 'require_any',
        desc: '「至少填一项」的输入键组（如照片与视频片段二选一）：组内全部留空时启动即拒绝。用在两项各自都不必填、但全空又必然跑不成的场景——两个都写 required 会把只给一边的用法挡死，都不写又能什么都不传就启动、到合成步骤才失败',
        example: 'require_any: [photos, clips]',
      },
      {
        name: 'review_variant',
        desc: '历史兼容字段：曾用于轻松创作批准链，指向一个「同结构但带审阅闸门」的变体模板；批准链已下线，出厂模板都不再使用此字段，新建模板一般不用写',
        example: 'quick-video',
      },
    ],
  },
  {
    title: '启动表单 inputs（运行时先让使用者填写）',
    note: '每个列表项 = 一个填写字段；不声明 inputs 则无需填写、直接启动。',
    items: [
      {
        name: 'key',
        req: true,
        desc: '字段标识，下游步骤用 input.<key> 取它的值',
        example: 'idea',
      },
      {
        name: 'label',
        desc: '显示给填写者的问题文字；不写则表单上显示 key',
        example: '创意/选题（一句话即可）',
      },
      {
        name: 'kind',
        req: true,
        desc: `字段类型（${KIND_COUNT} 种），见下方「输入类型」`,
        example: 'text',
      },
      {
        name: 'required',
        desc: '是否必填（true / false）；不写 = false，留空也能启动',
        example: 'true',
      },
      {
        name: 'accept',
        desc: 'kind 为 files 时限定文件格式（可选）',
        example: '[image/*]',
      },
      {
        name: 'options',
        desc: 'kind 为 select / multi_select 时的候选项列表（这两种必填，须为非空且不重复的字符串数组；其他 kind 写了直接报错）',
        example: '[抖音, 小红书, 视频号]',
      },
      {
        name: 'option_labels',
        desc: '候选项的中文显示名（可选，与 options 逐位对齐；仅供下拉展示，存储/校验仍用原值）',
        example: '[缓推, 缓拉, 交替]',
      },
      {
        name: 'default',
        desc: '默认值，类型须与 kind 一致（multi_select 默认值为数组，需均在 options 内；date 需为合法日期；可选）',
        example: '抖音',
      },
      {
        name: 'range',
        desc: '数值输入的值域（仅 kind 为 int / float 可用，闭区间，如 {min: 1, max: 45}）：只认 min / max 两个键，两端至少写一个、可只写其一；kind 为 int 时边界本身也得是整数，且下限不得大于上限——写错模板加载即报错。default 必须落在值域内；启动前越界直接拒绝，不自动夹取（留空的字段先按 default / auto 回填，仍留空则不判越界）',
        example: '{min: 1, max: 45}',
      },
      {
        name: 'visible_when',
        desc: '条件显隐：表达式为假的字段在启动表单里直接隐藏，不参与必填与类型校验，切模式后残留的旧值也会在启动前被剔除。写法同「条件表达式」，但只能引用 input.*（引用步骤产物条数会报错）',
        example: 'input.data_mode == auto',
      },
      {
        name: 'auto',
        desc: '使用者留空时启动自动取值（手填值优先）：date_compact = 优先取「发布日期」输入转成的紧凑数字（2026-12-09 → 20261209），没有则取当天；timestamp = 当前秒级时间戳。多用于期号与产物文件名',
        example: 'auto: date_compact',
      },
    ],
  },
  {
    title: '默认参数 defaults',
    note: '生成参数走 llm / image / audio / video 四个槽（另有 continuity 一个上限项）；项目设置与运行表单的「本集参数覆盖」可以覆盖它。供应商与模型不写在模板里——由「AI 配置」的默认实例决定，模板只表达画幅 / 时长 / 档位这类通道需求。',
    items: [
      {
        name: 'llm',
        desc: '文本生成的默认参数',
        example: 'temperature: 0.7, max_tokens: 12000',
      },
      {
        name: 'image',
        desc: '出图的默认尺寸等（供应商不在模板钉）',
        example: 'size: "1536x1024"',
      },
      {
        name: 'audio',
        desc: '配音的默认语速等（声线跟随音频实例配置）',
        example: 'speed: 1.08',
      },
      {
        name: 'video',
        desc: '视频生成的默认档位、画幅与每镜兜底时长',
        example: 'duration: 5, resolution: "720p", aspect_ratio: "9:16"',
      },
      {
        name: 'input.<key>（引用输入）',
        desc: 'video / audio 的部分数字默认位可整串写 input.<输入键>，让默认值跟随使用者填的那个输入（输入留空即取它自己的默认值，改一处不必再改这里）。可写的位由服务端登记，写在不支持的位上、或引用未声明与非数字的输入，保存与发布都会报错并点名可写的位',
        example: 'video: { duration: input.max_sec_per_segment }',
      },
      {
        name: 'continuity',
        desc: '仅承接连续性的目标模板读取：max_render_chars 下调本模板提示词的渲染字数上限，只能低于系统硬上限 24000（写大了按硬上限收）',
        example: 'max_render_chars: 12000',
      },
    ],
  },
  {
    title: '流水线步骤 steps（按顺序做哪些事）',
    note: 'steps 必填且至少一步；每个列表项 = 一个步骤，按声明顺序从上往下跑（可用 after 调整依赖）。步骤里 key / action / inputs 三项必写。',
    items: [
      {
        name: 'key',
        req: true,
        desc: '步骤标识（同一模板内不可重复）；下游用 steps.<key>.asset 或 .assets 引用它的产物',
        example: 'draft',
      },
      {
        name: 'action',
        req: true,
        desc: `这一步具体做什么——${ACTION_COUNT} 种动作见「动作字典」，写了未注册的动作模板加载即报错`,
        example: 'ai_text',
      },
      {
        name: 'inputs',
        req: true,
        desc: '这一步吃哪些输入（必须是对象，可以给空对象）。值支持 input. / steps. / assets purpose= 三种引用与固定值，见「引用与内插」',
        example: 'idea: input.idea',
      },
      {
        name: 'title',
        desc: '步骤显示名，出现在时间线与工作台上；不写则用 key',
        example: '快脚本',
      },
      {
        name: 'params',
        desc: '这一步的专属参数，见「步骤 params 常用键」；值可写引用串（与步骤 inputs 同一套：input.<key> / steps.<前序步骤>.asset|assets / assets purpose=<purpose>），执行前解析为实际值。引用写法同样受加载期校验：input.<key> 必须已在模板声明、steps.<key> 必须是排在前面的步骤，写错在保存 / 加载模板时就报错，不会等到跑起来才发现',
        example: 'prompt_tpl: quick-script.md',
      },
      {
        name: 'gate',
        desc: '人工审阅闸门：这一步的动作跑完之后挂起，等你在 Web 上批准 / 驳回 / 跳过——不是执行前拦截。挂起期间后续步骤一律不启动，所以要把一次付费调用挡在门外，闸得设在它前一步（跑完便宜的提示词、拦住后面的出图）。必写 mode: required 与 message（提示语，支持内插）',
        example: 'mode: required, message: 请审阅脚本…',
      },
      {
        name: 'gate.when',
        desc: '闸门生效条件：不满足就直接免审直过（步骤照常执行、不挂起）；写法见「条件表达式」',
        example: 'input.confirm == true',
      },
      {
        name: 'gate.skip_label',
        desc: '写了才在挂起态显示「跳过」按钮（免审放行、已有产物保留）；不写就没有跳过入口',
        example: '暂跳过审阅',
      },
      {
        name: 'gate.reject',
        desc: '驳回行为：写 stop = 驳回后保留产物并停止整条流水线；缺省沿用「驳回后整步重跑」。停止型闸门不允许再配 skip_label',
        example: 'reject: stop',
      },
      {
        name: 'batch',
        desc: '批量展开：field 指向一个数组输入（必填），逐项分别执行；max_concurrent 并发数（≥1 整数，缺省 2）；retry 失败重试次数（≥0 整数）',
        example: '{ field: shots, max_concurrent: 2, retry: 1 }',
      },
      {
        name: 'when',
        desc: '条件执行：全部条件满足才跑，不满足则该步记为「跳过」；写成数组 = 且关系。写法见「条件表达式」',
        example: 'input.confirm == true',
      },
      {
        name: 'when_any',
        desc: '条件执行（或组）：数组里任一条件满足即可。与 when 同时写时 = when 全满足 且 when_any 任一满足',
        example: '["steps.a.count > 0", "steps.b.count > 0"]',
      },
      {
        name: 'after',
        desc: '声明依赖哪些上游步骤 key（只能引用排在前面的步骤）；不写 = 紧随上一步；[] = 无依赖、可并行',
        example: '[recall]',
      },
      {
        name: 'after_skipped',
        desc: '写 continue = 允许「可选的上游被跳过」时本步照常被调度；不写则沿用历史语义：上游被跳过会一路传播下去，本步也跟着跳过',
        example: 'after_skipped: continue',
      },
      {
        name: 'output',
        desc: '步骤产物标记，供画布视图与说明书展示（如标成 final_video）。注意：真正决定入库用途标记的是各动作读的 params.output_purpose，合成成片的 final_video 由动作自己写死',
        example: 'purpose: final_video',
      },
    ],
  },
  {
    title: '引用与内插（步骤 inputs / params 的值怎么写）',
    note: '步骤的 inputs 与 params 共用这一套引用形态：整串写引用时取上游的值；引用不到未成功的步骤会报错，上游被跳过或零产物则宽容解析成空数组。',
    items: [
      {
        name: 'input.<key>',
        desc: '取启动表单里该字段的值；选填字段没填时解析为空，由动作自行跳过',
        example: 'idea: input.idea',
      },
      {
        name: 'steps.<key>.asset',
        desc: '取前序步骤产物里的第一个（返回的仍是数组，便于统一消费）',
        example: 'script: steps.draft.asset',
      },
      {
        name: 'steps.<key>.assets',
        desc: '取前序步骤的全部产物资产（批量步骤的逐项结果）',
        example: 'shots: steps.images.assets',
      },
      {
        name: 'assets purpose=<purpose>',
        desc: '跨 run 复用：取本项目内所有该用途、未删除的资产（按更新时间升序）',
        example: 'refs: assets purpose=character_ref',
      },
      {
        name: '固定值',
        desc: '不是引用形态的内容原样透传（字符串 / 数字 / 数组 / 对象都支持，数组与对象逐元素递归解析）',
        example: 'count: 3',
      },
      {
        name: '内插 {input.x}',
        desc: '写在普通文本里做拼接，真会替换的只有两处：产物文件名 name_tpl 与人工闸提示语 gate.message。{x:03d} 补零到三位；占位对应的输入缺失会直接报错（防残缺文件名）。提示词正文不内插——指令原样送模型，花括号只会留在稿子里，取值靠步骤 inputs 带进去的「输入资料」小节',
        example: 'name_tpl: ep{episode_number:03d}-成片.md',
      },
    ],
  },
  {
    title: '条件表达式（when / when_any / gate.when / visible_when 的写法）',
    note: '步骤条件与输入项显隐共用这一套写法。只支持下面几种形式；写错形态模板加载即报错，不会静默当成真。数组形式的 when = 且关系，when_any = 或关系；输入项的 visible_when 只认 input.* 引用。',
    items: [
      {
        name: 'input.<key> exists',
        desc: '该启动输入填了东西（非空、非空数组）才成立',
        example: 'input.brief exists',
      },
      {
        name: 'input.<key> empty',
        desc: '该启动输入没填（不存在 / 空串 / 空数组都算空）',
        example: 'input.refs empty',
      },
      {
        name: 'input.<key> == / != 值',
        desc: '与字面量比较；值支持数字、true/false、裸词（带空格或符号的字面量不支持）',
        example: 'input.platform == 抖音',
      },
      {
        name: 'steps.<key>.count 比较',
        desc: '按前序步骤的产物条数判断，运算符支持 == != >= <= > <',
        example: 'steps.shots.count >= 3',
      },
      {
        name: 'true / false',
        desc: '恒真 / 恒假（临时停用某一步时写 false）',
        example: 'false',
      },
    ],
  },
  {
    title: '步骤 params 常用键',
    note: 'params 是自由对象，各动作认的键不同；下面是最常用的几个。',
    items: [
      {
        name: 'prompt_tpl',
        desc: '用 prompts 目录下的哪个提示词文件；文件不存在时保存只告警、运行才失败。ai_text 步骤要与 prompt_inline 二选一必填',
        example: 'quick-script.md',
      },
      {
        name: 'prompt_inline',
        desc: '直接内联指令文本（不引用提示词文件），画布上的文本节点映射到模板时用；与 prompt_tpl 二选一',
        example: 'prompt_inline: 按下面的选题写一条 30 秒口播稿',
      },
      {
        name: 'max_input_chars',
        desc: '仅 ai_text：注入提示词的素材内容超长时按此字符数截断',
        example: 'max_input_chars: 8000',
      },
      {
        name: 'name_tpl',
        desc: '产物文件名模板，可带 {input.x} / {x:03d} 内插；不写则由动作按步骤名兜底',
        example: 'ep{episode_number:03d}-分镜.json',
      },
      {
        name: 'output_purpose',
        desc: '本步产物入库的用途标记，决定它能否被 assets purpose= 回捞与在交付包里的归类。ai_text / literal 缺省 text，ai_image 缺省 shot_image，text_split 缺省 chapters，adapt_audit 缺省 audit_report；tts / subtitle / 合成等动作自己定，写这里无效',
        example: 'output_purpose: storyboard',
      },
      {
        name: 'output_format',
        desc: '仅 ai_text：让产物按结构化 JSON 落盘而不是 Markdown，下游按同名契约解析；缺省 markdown',
        example: 'output_format: storyboard-json',
      },
      {
        name: 'continuity_role',
        desc: '仅 ai_text：标记这一步是「承接连续性包」的剧本步（episode_script），且该步不得配 batch；启用连续性的运行只允许一个这样的步骤',
        example: 'continuity_role: episode_script',
      },
    ],
  },
  {
    title: `动作字典 action（${ACTION_COUNT} 种可复用的步骤动作）`,
    note: '模板由这些既有动作组合而成——新增模板通常不需要写代码。',
    items: Object.entries(ACTION_TEXT).map(([k, v]) => ({
      name: k,
      desc: ACTION_DESC[k] ?? v,
      example: v,
    })),
  },
  {
    title: `输入类型 kind（${KIND_COUNT} 种输入字段类型）`,
    items: Object.entries(KIND_TEXT).map(([k, v]) => ({
      name: k,
      desc: KIND_DESC[k] ?? v,
      example: v,
    })),
  },
]

/* ------------------------------------------------------------------ */
/* 速查表搜索筛选（纯函数：弹层渲染与回归探针共用同一套判据）              */
/* ------------------------------------------------------------------ */

export interface HelpGroupMatch {
  group: HelpGroup
  /** 该组里命中的条目（保持字典原顺序） */
  items: HelpItem[]
}

export interface HelpFilterResult {
  /** 命中分组；零命中的分组不出现在列表里 */
  groups: HelpGroupMatch[]
  /** 本次筛出的条目数 */
  hits: number
  /** 字典条目总数（与是否筛选无关，用于「共 N 条说明」） */
  total: number
}

/** 一条说明可被搜到的文本面：字段名、说明正文、示例 */
function itemHaystack(it: HelpItem): string {
  return `${it.name} ${it.desc} ${it.example ?? ''}`.toLowerCase()
}

/**
 * 关键词 + 分组筛选。三条行为契约：
 * 1. 空白分词后逐词须全部命中同一条目（搜「gate when」不会捞出只提 gate 的项）；
 * 2. 关键词命中分组标题或分组说明时整组放行（搜「动作」该看得到动作字典全表）；
 * 3. 空关键词 = 不筛内容，只按 groupTitle 收窄（无 groupTitle 则返回全量）。
 */
export function filterHelp(
  groups: HelpGroup[],
  query: string,
  groupTitle?: string,
): HelpFilterResult {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const matched: HelpGroupMatch[] = []
  let hits = 0
  let total = 0
  for (const g of groups) {
    total += g.items.length
    if (groupTitle && g.title !== groupTitle) continue
    const head = `${g.title} ${g.note ?? ''}`.toLowerCase()
    const wholeGroup = terms.length > 0 && terms.every((t) => head.includes(t))
    const items =
      wholeGroup || terms.length === 0
        ? g.items
        : g.items.filter((it) =>
            terms.every((t) => itemHaystack(it).includes(t)),
          )
    if (items.length === 0) continue
    matched.push({ group: g, items })
    hits += items.length
  }
  return { groups: matched, hits, total }
}

export interface HighlightSlice {
  text: string
  hit: boolean
}

/** 把文本按关键词切成「命中 / 未命中」片段（大小写不敏感，多词命中区重叠时合并） */
export function splitHighlight(text: string, query: string): HighlightSlice[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const lower = text.toLowerCase()
  const spans: Array<[number, number]> = []
  for (const term of terms) {
    let from = 0
    for (;;) {
      const at = lower.indexOf(term, from)
      if (at < 0) break
      spans.push([at, at + term.length])
      from = at + term.length
    }
  }
  if (spans.length === 0) return [{ text, hit: false }]
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1])
  const merged: Array<{ start: number; end: number }> = []
  for (const [start, end] of spans) {
    const last = merged[merged.length - 1]
    if (last && start <= last.end) last.end = Math.max(last.end, end)
    else merged.push({ start, end })
  }
  const slices: HighlightSlice[] = []
  let cursor = 0
  for (const { start, end } of merged) {
    if (start > cursor)
      slices.push({ text: text.slice(cursor, start), hit: false })
    slices.push({ text: text.slice(start, end), hit: true })
    cursor = end
  }
  if (cursor < text.length)
    slices.push({ text: text.slice(cursor), hit: false })
  return slices
}

/** 分组筛选下拉/筹码用的元信息：标题 + 该组条目数（未筛时的命中数） */
export function helpGroupStats(
  groups: HelpGroup[],
): Array<{ title: string; count: number }> {
  return groups.map((g) => ({ title: g.title, count: g.items.length }))
}
