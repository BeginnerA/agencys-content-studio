<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import MarkdownIt, { type Token } from 'markdown-it'

const props = defineProps<{ source: string; compact?: boolean }>()

const root = ref<HTMLElement | null>(null)
const md = new MarkdownIt({ html: false, linkify: true, breaks: true })
type LinkOpenRule = NonNullable<typeof md.renderer.rules.link_open>
type CodeInlineRule = NonNullable<typeof md.renderer.rules.code_inline>

const COPY_ICON =
  '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.25 7.5V6.108c0-1.135.845-2.098 1.976-2.192.373-.03.748-.057 1.123-.08M15.75 18H18a2.25 2.25 0 0 0 2.25-2.25V6.108c0-1.135-.845-2.098-1.976-2.192a48.42 48.42 0 0 0-1.123-.08M15.75 18.75v-1.875a3.375 3.375 0 0 0-3.375-3.375h-1.5a1.125 1.125 0 0 1-1.125-1.125v-1.5A3.375 3.375 0 0 0 6.375 7.5H5.25m11.9-3.664A2.25 2.25 0 0 0 15 2.25h-1.5a2.25 2.25 0 0 0-2.15 1.586m5.8 0c.065.21.1.433.1.664v.75h-6V4.5c0-.231.035-.454.1-.664M6.75 7.5H4.875c-.621 0-1.125.504-1.125 1.125v12c0 .621.504 1.125 1.125 1.125h9.75c.621 0 1.125-.504 1.125-1.125V16.5a9 9 0 0 0-9-9Z" /></svg>'
const CHECK_ICON =
  '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4.5 12.75 6 6 9-13.5" /></svg>'

function copyButtonHtml(id: string, inline: boolean): string {
  const label = inline ? '复制这条提示词' : '复制本段提示词'
  return `<button type="button" class="md-copy-btn${inline ? ' md-copy-btn-inline' : ''}" data-copy-target="${id}" title="${label}" aria-label="${label}"><span class="md-copy-ic md-copy-ic-copy">${COPY_ICON}</span><span class="md-copy-ic md-copy-ic-check">${CHECK_ICON}</span><span class="md-copy-label" aria-live="polite">复制</span></button>`
}

// 正文里的外部链接（如素材来源）指向站外页面，在同屏打开会把当前视图带走
const defaultLinkOpen: LinkOpenRule =
  md.renderer.rules.link_open ??
  ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options))
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const token = tokens[idx]
  if (token && /^https?:\/\//i.test(String(token.attrGet('href') ?? ''))) {
    token.attrSet('target', '_blank')
    token.attrSet('rel', 'noopener noreferrer')
  }
  return defaultLinkOpen(tokens, idx, options, env, self)
}

// 行内提示词（如「**生成提示词**：`...`」）在行内代码后追加复制按钮；按钮文本由 meta 携带
const defaultCodeInline: CodeInlineRule =
  md.renderer.rules.code_inline ??
  ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options))
md.renderer.rules.code_inline = (tokens, idx, options, env, self) => {
  const html = defaultCodeInline(tokens, idx, options, env, self)
  const meta = tokens[idx]?.meta as { promptCopyId?: string } | undefined
  return meta?.promptCopyId
    ? `${html}${copyButtonHtml(meta.promptCopyId, true)}`
    : html
}

// 每个复制按钮对应一段纯文本；渲染时从 token 直接抽出，不依赖 DOM 排版
const copyTexts = new Map<string, string>()
const buttonTimers = new Map<HTMLButtonElement, number>()

function inlinePlainText(token: Token): string {
  let out = ''
  for (const child of token.children ?? []) {
    if (
      child.type === 'text' ||
      child.type === 'code_inline' ||
      child.type === 'image'
    )
      out += child.content
    else if (child.type === 'softbreak' || child.type === 'hardbreak')
      out += '\n'
  }
  return out
}

function sectionPlainText(tokens: Token[]): string {
  const blocks: string[] = []
  for (const token of tokens) {
    if (token.type === 'inline') {
      const text = inlinePlainText(token).trim()
      if (text) blocks.push(text)
    } else if (token.type === 'fence' || token.type === 'code_block') {
      const text = token.content.trim()
      if (text) blocks.push(text)
    }
  }
  return blocks.join('\n\n')
}

// 提示词反推结果按章节列出正 / 负向提示词：标题含「提示词」的章节挂复制按钮，免去整段选中
function promptHeadingLevel(tokens: Token[], i: number): number | null {
  const open = tokens[i]
  if (open?.type !== 'heading_open') return null
  const level = Number(open.tag.slice(1))
  if (level < 2) return null
  const inline = tokens[i + 1]
  const content = inline?.type === 'inline' ? inline.content : ''
  if (
    !content.includes('提示词') &&
    !/(?:positive|negative)\s+prompt/i.test(content)
  )
    return null
  return level
}

function annotateInlinePrompts(tokens: Token[], nextId: () => string): void {
  for (const token of tokens) {
    if (token.type !== 'inline' || !token.children) continue
    let inStrong = false
    let strongText = ''
    let labeled = false
    for (const child of token.children) {
      if (child.type === 'strong_open') {
        inStrong = true
        strongText = ''
      } else if (child.type === 'strong_close') {
        inStrong = false
        if (strongText.includes('提示词')) labeled = true
      } else if (inStrong && child.type === 'text') {
        strongText += child.content
      } else if (child.type === 'code_inline' && labeled) {
        labeled = false
        const text = child.content.trim()
        if (!text) continue
        const id = nextId()
        copyTexts.set(id, text)
        const meta =
          child.meta && typeof child.meta === 'object'
            ? (child.meta as Record<string, unknown>)
            : {}
        meta.promptCopyId = id
        child.meta = meta
      }
    }
  }
}

function renderWithPromptCopy(source: string): string {
  copyTexts.clear()
  let seq = 0
  const nextId = (): string => `md-copy-${++seq}`
  const env = {}
  const tokens = md.parse(source, env)
  annotateInlinePrompts(tokens, nextId)
  const out: string[] = []
  let i = 0
  while (i < tokens.length) {
    const level = promptHeadingLevel(tokens, i)
    if (level === null) {
      let j = i + 1
      while (j < tokens.length && promptHeadingLevel(tokens, j) === null) j++
      out.push(md.renderer.render(tokens.slice(i, j), md.options, env))
      i = j
      continue
    }
    let close = i + 1
    while (close < tokens.length && tokens[close]?.type !== 'heading_close')
      close++
    let end = close + 1
    while (end < tokens.length) {
      const token = tokens[end]
      if (token?.type === 'heading_open') {
        const nextLevel = Number(token.tag.slice(1))
        if (nextLevel <= level || promptHeadingLevel(tokens, end) !== null)
          break
      }
      end++
    }
    const headingHtml = md.renderer
      .render(tokens.slice(i, close + 1), md.options, env)
      .trimEnd()
    const bodyTokens = tokens.slice(close + 1, end)
    const bodyText = sectionPlainText(bodyTokens)
    if (!bodyText) {
      out.push(headingHtml + '\n')
      i = end
      continue
    }
    const bodyHtml = md.renderer.render(bodyTokens, md.options, env)
    const id = nextId()
    copyTexts.set(id, bodyText)
    const closeTag = `</${tokens[i]!.tag}>`
    const button = copyButtonHtml(id, false)
    const withButton = headingHtml.endsWith(closeTag)
      ? `${headingHtml.slice(0, -closeTag.length)}${button}${closeTag}\n`
      : `${headingHtml}${button}\n`
    out.push(withButton)
    out.push(
      `<div class="md-prompt-body" data-md-copy="${id}">${bodyHtml}</div>`,
    )
    i = end
  }
  return out.join('')
}

async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 剪贴板 API 不可用时继续走传统复制通道
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.top = '-9999px'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}

function applyButtonState(
  button: HTMLButtonElement,
  state: 'idle' | 'ok' | 'bad',
): void {
  const label = button.querySelector<HTMLElement>('.md-copy-label')
  if (label)
    label.textContent =
      state === 'ok' ? '已复制' : state === 'bad' ? '复制失败' : '复制'
  button.classList.toggle('ok', state === 'ok')
  button.classList.toggle('bad', state === 'bad')
}

async function onRootClick(e: MouseEvent): Promise<void> {
  const target = e.target as HTMLElement | null
  const button = target?.closest<HTMLButtonElement>('.md-copy-btn')
  if (!button || !root.value?.contains(button)) return
  const id = button.dataset.copyTarget
  if (!id) return
  let text = copyTexts.get(id) ?? ''
  if (!text) {
    const body = root.value.querySelector<HTMLElement>(`[data-md-copy="${id}"]`)
    text = (body?.innerText ?? body?.textContent ?? '').trim()
  }
  if (!text) return
  const ok = await writeClipboard(text)
  if (!button.isConnected) return
  const prev = buttonTimers.get(button)
  if (prev) window.clearTimeout(prev)
  applyButtonState(button, ok ? 'ok' : 'bad')
  const timer = window.setTimeout(() => {
    buttonTimers.delete(button)
    if (button.isConnected) applyButtonState(button, 'idle')
  }, 2000)
  buttonTimers.set(button, timer)
}

onBeforeUnmount(() => {
  for (const timer of buttonTimers.values()) window.clearTimeout(timer)
  buttonTimers.clear()
})

const html = computed(() => {
  if (!props.source) return ''
  const body = renderWithPromptCopy(props.source)
  return props.compact
    ? body.replace(/<h[1-6][^>]*>.*?<\/h[1-6]>/gs, (m) => {
        const inner = m.replace(/<h[1-6][^>]*>(.*?)<\/h[1-6]>/s, '$1')
        const cls = inner.includes('md-copy-btn')
          ? 'md-h md-copy-heading'
          : 'md-h'
        return `<div class="${cls}">${inner}</div>`
      })
    : body
})
</script>

<template>
  <div ref="root" class="md" v-html="html" @click="onRootClick"></div>
</template>

<style scoped>
.md {
  font-size: 13.5px;
  line-height: 1.8;
  word-break: break-word;
  color: #cfd8e8;
}

.md :deep(h1),
.md :deep(h2),
.md :deep(h3) {
  margin: 16px 0 8px;
  font-weight: 700;
  color: var(--text);
  line-height: 1.4;
}

.md :deep(h1) {
  font-size: 18px;
  padding-bottom: 6px;
  border-bottom: 1px solid rgb(148 163 184 / 12%);
}

.md :deep(h2) {
  font-size: 16px;
}

.md :deep(h3) {
  font-size: 14.5px;
}

.md :deep(p) {
  margin: 6px 0;
}

.md :deep(ul),
.md :deep(ol) {
  padding-left: 22px;
  margin: 6px 0;
}

.md :deep(li) {
  margin: 3px 0;
}

.md :deep(code) {
  font-family: var(--mono);
  background: rgb(148 163 184 / 14%);
  border-radius: 4px;
  padding: 1px 5px;
  font-size: 12px;
  color: #f1b8d8;
}

.md :deep(pre) {
  background: var(--bg);
  color: #c7d3e6;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 12px;
  overflow-x: auto;
}

.md :deep(pre code) {
  background: none;
  color: inherit;
  padding: 0;
}

.md :deep(blockquote) {
  border-left: 3px solid rgb(99 102 241 / 50%);
  margin: 8px 0;
  padding: 2px 12px;
  color: var(--text-2);
}

.md :deep(hr) {
  border: none;
  border-top: 1px dashed var(--border-strong);
  margin: 14px 0;
}

.md :deep(img) {
  max-width: 100%;
  border-radius: 8px;
}

.md :deep(strong) {
  color: #f3f6fc;
}

.md :deep(a) {
  color: var(--accent-h);
}

.md :deep(table) {
  border-collapse: collapse;
  margin: 8px 0;
}

.md :deep(th),
.md :deep(td) {
  border: 1px solid var(--border);
  padding: 4px 10px;
  font-size: 12.5px;
}

.md-h {
  font-weight: 600;
  margin: 10px 0 4px;
}

.md-h:not(:first-child) {
  border-top: 1px dashed var(--border);
  padding-top: 8px;
}

/* 提示词章节：标题右侧复制按钮（正文包在 data-md-copy 容器里供按钮取文本） */
.md :deep(.md-copy-heading) {
  position: relative;
  padding-right: 94px;
}

.md :deep(.md-copy-btn) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: rgb(148 163 184 / 10%);
  color: var(--text-2);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  user-select: none;
  cursor: pointer;
  transition:
    background 0.15s,
    color 0.15s,
    border-color 0.15s;
}

.md :deep(.md-copy-heading .md-copy-btn) {
  position: absolute;
  right: 0;
  top: 50%;
  transform: translateY(-50%);
}

.md :deep(.md-copy-btn-inline) {
  height: 22px;
  padding: 0 7px;
  margin-left: 6px;
  font-size: 11px;
  vertical-align: middle;
}

.md :deep(.md-copy-btn:hover) {
  color: #fff;
  border-color: var(--accent);
  background: rgb(99 102 241 / 22%);
}

.md :deep(.md-copy-btn:focus-visible) {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.md :deep(.md-copy-btn.ok) {
  color: var(--ok);
  border-color: rgb(34 197 94 / 45%);
}

.md :deep(.md-copy-btn.bad) {
  color: var(--bad);
  border-color: rgb(248 113 113 / 45%);
}

.md :deep(.md-copy-ic) {
  display: inline-flex;
}

.md :deep(.md-copy-ic-check) {
  display: none;
}

.md :deep(.md-copy-btn.ok .md-copy-ic-copy) {
  display: none;
}

.md :deep(.md-copy-btn.ok .md-copy-ic-check) {
  display: inline-flex;
}
</style>
