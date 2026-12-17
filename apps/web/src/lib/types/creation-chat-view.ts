/** 输入物化描述的前端只读视图（与后端 inputSpecItemSchema 对齐：kind + 对应载荷） */
export interface InputSpecView {
  kind: 'text' | 'number' | 'boolean' | 'asset' | 'assets' | 'default' | 'prev'
  value?: string | number | boolean
  assetId?: number
  assetIds?: number[]
  ref?: string
  source?: string
}

/** Agent 调度决策视图（服务端归一后下发的只读展示形态，与后端 agentDecisionSchema 对齐） */
export interface AgentDecisionView {
  mode: 'easy' | 'template' | 'chain' | 'synth'
  roleKey: string
  team: Array<{ roleKey: string; stage: string }>
  confidence: number
  rationale: string
  templateRun?: {
    templateKey: string
    catalogSnapshot?: { key: string; version: number }
    inputSpec?: Record<string, InputSpecView>
  } | null
  chain?: Array<{
    templateKey: string
    title: string
    inputSpec?: Record<string, InputSpecView>
  }> | null
  synth?: {
    name: string
    templateKey: string
    stepCount: number
    inputSpec?: Record<string, InputSpecView>
  } | null
  escalateTo?: { templateKey: string; reason: string } | null
  capabilityNotes?: string[]
}

/** 服务端下发的面板卡片描述（key = 前端组件注册表键；props = 渲染分支最小标记） */
export interface SideCardView {
  key: string
  props: Record<string, unknown>
}
