/**
 * 「新建模板」勾选示例时落盘的起始内容（与最小骨架二选一）。
 *
 * 只演示结构与写法：字段释义的真源是「字段速查」弹层（lib/template-dict.ts），这里不重抄，
 * 免得两处说法漂移。两处刻意的选择：
 * - 用 params.prompt_inline 而不是 prompt_tpl——后者会引用并不存在的提示词文件，保存即冒
 *   「引用缺失」告警；指令写在自己模板里，改文字就能换产出风格。
 * - 每个条件步引用的输入键都在 inputs 里声明过（加载器静态校验 when 与 visible_when 的引用，
 *   引用未声明的输入直接判错）。
 * - 反过来也成立：声明的每条输入都在某步有真实作用点（步 inputs / params / 条件 / 闸门文案）。
 *   只声明不引用的字段会在保存时被告警点名，因为它在表单里是一格填了没用的装饰。
 * 本模块零依赖，便于服务端回归探针用 node:vm 直接装载并喂给真校验闸。
 */
export function sampleTemplateYaml(key: string): string {
  return `key: ${key}
version: 1
name: ${key}
description: 示例模板：把注释标出的地方改成你自己的，就能跑自己的流程。
genre: talking_head
scene: produce
next: [review-restock]

# ── 启动表单：使用者点「启动流水线」时先填的东西 ──
# 下面 10 个字段用到 8 种类型（合法类型共 9 种，publications 只在复盘回灌里用，这里不示例），
# 用不到的整项删掉即可；只有 idea 必填。
# 删字段时记得连引用它的步骤入参一起删：反过来（留着字段却没人引用）保存时会被点名为
# 「没有任何步骤引用它」——那种字段在启动表单里只是装饰，使用者填了不改变任何产物。
# select / multi_select 还能配 option_labels（存英文、显示中文），写法见「字段速查」。
inputs:
  - key: idea
    label: 主题（一句话即可）
    kind: text
    required: true
  - key: platform
    label: 目标平台
    kind: select
    options: [抖音, 视频号, B站]
    default: 抖音
  - key: tags
    label: 内容标签（可多选）
    kind: multi_select
    options: [干货, 剧情, 测评]
    default: [干货]
  - key: duration_sec
    label: 目标秒数
    kind: int
    default: 45
  - key: voice_rate
    label: 配音语速倍率（1 = 原速）
    kind: float
    default: 1.1
  - key: publish_date
    label: 计划发布日期
    kind: date
  - key: refs
    label: 参考图（可留空）
    kind: files
    accept: [image/*]
  - key: confirm
    label: 初稿先人工审一遍（关掉 = 免审直出）
    kind: bool
    default: true
  - key: with_images
    label: 要不要配图
    kind: bool
    default: true
  - key: image_style
    label: 配图风格
    kind: select
    options: [实拍, 插画, 3D]
    default: 插画
    visible_when: input.with_images == true

# ── 默认参数：只有 llm / image / audio / video 四个槽 ──
# 项目设置与运行时「本集参数覆盖」会盖掉这里的值。配音与视频槽按需再补。
defaults:
  llm: { temperature: 0.7, max_tokens: 12000 }
  image: { size: "1536x1024" }

steps:
  # 第 1 步：把主题写成稿。inputs 里每个键的值会作为「输入资料」小节附在指令后面喂给模型，
  # 所以要在指令里点名某个值时，写「参考输入资料里的 tags」即可，不必（也不能）用 {tags} 占位。
  - key: draft
    action: ai_text
    title: 写初稿
    inputs:
      idea: input.idea
      platform: input.platform
      duration_sec: input.duration_sec
      tags: input.tags
    params:
      prompt_inline: 按输入资料里的 idea（主题）、platform（目标平台）、duration_sec（目标秒数）、tags（内容标签）写一篇口播稿：时长照 duration_sec 秒控制，先给三句钩子，再给三段正文。
      output_purpose: script
      # name_tpl 才是真会替换占位的地方（{x} 取本次启动输入的值）：产物名按平台区分，重跑不同平台不会互相盖掉。
      name_tpl: "draft-{platform}.md"
    # 人工闸：被闸这步的产物已产出并保留，批准后才继续后续步骤；驳回可附修改意见重跑；gate.when 让它可以被上面的开关关掉。
    gate:
      mode: required
      message: 初稿写好了，看完批准就进入下一步；驳回可写修改意见。
      when: input.confirm == true
      skip_label: 免审直出

  # 第 2 步：把稿子拆成镜头清单。when 让整步在「不配图」时直接跳过，不生成也不花钱。
  - key: shots
    action: ai_text
    title: 拆分镜
    when: input.with_images == true
    after: [draft]
    inputs:
      draft: steps.draft.asset
      style: input.image_style
    params:
      prompt_inline: 把输入资料里的这篇稿子拆成 3 到 5 个镜头，每镜给画面描述与时长；画面统一走 style 那一项指定的风格。
      output_purpose: storyboard
      output_format: storyboard-json
      name_tpl: "shots.json"

  # 第 3 步：逐镜出图。batch.field 指向 inputs 里那个列表字段名，单张失败自动重试一次。
  # ref_images 是「按文件名=角色名」上传的参考图，留空即不锁长相——用户传了图就要让图真的进模型。
  - key: images
    action: ai_image
    title: 逐镜出图
    when: input.with_images == true
    after: [shots]
    inputs:
      shots: steps.shots.asset
      ref_images: input.refs
    batch: { field: shots, max_concurrent: 1, retry: 1 }

  # 第 4 步：把稿子切成逐句台词（lines-json），配音要按句读，不能直接吃整篇稿。
  - key: cast_lines
    action: ai_text
    title: 分段台词
    after: [draft]
    inputs:
      draft: steps.draft.asset
    params:
      prompt_inline: 把输入资料里的稿子改写成逐句口播台词，每句独立成条、不要旁白说明，单句尽量短。
      output_purpose: lines
      output_format: lines-json
      name_tpl: "lines.json"

  # 第 5 步：逐句配音。params 也能引用启动输入（这里把用户的语速倍率直接交给配音），
  # 不写就会退回「音频」槽里的实例配置——声明了 voice_rate 却不接，它就只是一格装饰。
  - key: voice
    action: tts
    title: 逐句配音
    after: [cast_lines]
    inputs:
      lines: steps.cast_lines.asset
    params: { speed: input.voice_rate, retry: 1 }

  # 第 6 步：把这轮的写法沉淀成项目记忆，不调模型、不产生费用。
  # output 只是展示标记，入库用途看 params.output_purpose。
  - key: remember
    action: memory_write
    title: 沉淀写法样本
    after: [draft]
    inputs:
      content: steps.draft.asset
    params: { type: style, name: style-sample-latest, scope: project }
    output: { purpose: text }
`
}
