// ===== Escape 响应层栈 =====
// 多个覆盖层同时打开时（如「启动流水线」弹窗上再开资产预览器），
// 文档级 Esc 监听会互相叠加，一次按键把两层一起关闭。
// 参与本栈的覆盖层在文档级 keydown 中先用 isTop() 仲裁，仅最顶层消费 Esc。
//
// 入栈的三层（可叠放、内容承载量大的覆盖层）：components/common/Modal.vue（各对话框经它承载，
// 因此自动入栈）、components/common/CommandPalette.vue、components/asset/previewer/use-asset-previewer.ts。
// 不入栈的四处（贴场控件与画布交互态，Esc 只处理自己、不参与层级仲裁）：
// components/common/ActionMenu.vue、components/common/DatePicker.vue、components/common/SearchSelect.vue
// 三者在面板展开时 stopPropagation 后自行收起（不连带关宿主弹窗）；
// components/creation/board/use-board-interactions.ts 的 Esc 是取消连线/框选或清空选中，本身不是覆盖层。
// 判据：新增长内容覆盖层要防连带关闭就必须走本栈；只收起自己的贴场控件留在这四处即可。

const layers: object[] = []

export interface EscLayer {
  /** 入栈（组件挂载时调用） */
  hold: () => void
  /** 出栈（组件卸载时调用） */
  release: () => void
  /** 是否位于栈顶（仅栈顶层应响应 Escape） */
  isTop: () => boolean
}

/** 注册一个 Esc 响应层（后挂载者位于栈顶） */
export function registerEscLayer(): EscLayer {
  const token: object = {}
  return {
    hold: () => {
      layers.push(token)
    },
    release: () => {
      const i = layers.indexOf(token)
      if (i >= 0) layers.splice(i, 1)
    },
    isTop: () => layers.length > 0 && layers[layers.length - 1] === token,
  }
}
