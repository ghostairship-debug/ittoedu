import type { DefaultTreeAdapterTypes } from 'parse5'
import type { ProjectData } from '../../core/v2/guolingProject'
import { escapeHtmlText } from '../../shared/html/htmlSourceEscaping'
import { parseHtmlSourceDocument } from '../../shared/html/htmlSourceParser'
import { inlineTextWrites, textReplacement } from '../../shared/html/v2/documentWrites'
import type { GlxSourceChange } from '../../shared/workbench/glxDesktop'
import { copyPath } from './glxCopyPath'
import { duplicatePages, type Operations, type Page } from './glxPageOperations'

type Slot = { label: string; value: string; prefix: string; suffix: string; from: number; to: number }
type Part = { path: string; blockId?: string; label: string; source: string; slots: Slot[] }
export type TemplateFields = Record<string, string>
export const layouts = ['参考本页', '封面', '概念', '例题', '揭示'] as const
export type Layout = typeof layouts[number]

/** Keep static runs separate, including repeated labels either side of a tag.
 * Never evaluate a program to collect templates, or rewrite its calculated fields. */
function staticSlots(source: string) {
  const slots: Slot[] = []
  function visit(node: DefaultTreeAdapterTypes.ChildNode, label = '正文') {
    if ('tagName' in node) {
      if (/^(head|template|script|style|noscript|iframe|object|title|textarea|xmp|plaintext|noembed|noframes|defs|desc)$/.test(node.tagName)) return
      const role = /^h[1-6]$/.test(node.tagName) ? '标题' : /^(button|summary)$/.test(node.tagName) ? '按钮' : label
      for (const child of node.childNodes) visit(child, role)
    } else if (node.nodeName === '#text' && 'value' in node && node.sourceCodeLocation && node.value.trim()) {
      const { startOffset: from, endOffset: to } = node.sourceCodeLocation
      const text = node.value
      slots.push({ label, value: text.trim(), from, to,
        prefix: text.slice(0, text.length - text.trimStart().length), suffix: text.slice(text.trimEnd().length) })
    }
  }
  for (const node of parseHtmlSourceDocument(source).childNodes) visit(node)
  if (!slots.length || !/<script\b|\son\w+\s*=/i.test(source)) return slots
  const writes = inlineTextWrites(source, 'interactive').filter(textReplacement)
  return slots.filter(slot => !writes.some(({ target }) => target.start <= slot.from && slot.from < target.end))
}

const presets = {
  封面: '<p>主题单元</p><h1>在这里输入标题</h1><p>一句话介绍今天的主题</p>',
  概念: '<h1>核心概念</h1><p>用一句话说明它的含义。</p><aside>举一个生活中的例子。</aside>',
  例题: '<h1>例题</h1><p>在这里输入题目。</p><aside>先想一想解题思路。</aside><details><summary>查看解法</summary><p>写出步骤与答案。</p></details>',
  揭示: '<p>先猜一猜</p><h1>会发生什么？</h1><details><summary>揭晓答案</summary><aside>写下结果与原因。</aside></details>',
}

function presetSource(layout: keyof typeof presets) {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
body{margin:0;background:#f6f4ed;color:#183b43;font:4.4vmin/1.55 system-ui,sans-serif}
article{box-sizing:border-box;min-height:100vh;padding:8vmin 9vw;display:flex;flex-direction:column;justify-content:center;gap:4vmin;overflow-wrap:anywhere;white-space:pre-line}
h1,p{margin:0}h1{font-size:9.2vmin;line-height:1.2}aside{padding:3vmin;border-left:.65vmin solid #dc7331;background:white}
summary{cursor:pointer;font-weight:700;color:#13665d}details>*+*{margin-top:2vmin}
</style><body><article>${presets[layout]}</article></body></html>`
}

export function templateParts(project: ProjectData, page: Page, layout: Layout): Part[] {
  if (layout !== '参考本页') {
    const source = presetSource(layout)
    return [{ path: copyPath(project, 'page.html'), label: layout, source, slots: staticSlots(source) }]
  }
  const cache = new Map<string, Slot[]>()
  const parts: Part[] = []
  function add(path: string, label: string, blockId?: string) {
    const source = project.files[path]
    if (typeof source !== 'string' || !/\.(?:html?|svg)$/i.test(path)) return
    const slots = cache.get(path) ?? staticSlots(source)
    cache.set(path, slots)
    if (slots.length) parts.push({ path, blockId, label, source, slots })
  }
  // A shared page is duplicated inside its program. Document-wide text
  // slots include other pages and cannot be applied to that one new row.
  if (!page.view) add(page.path, '页底稿')
  for (const b of project.canvas.blocks) {
    if (b.pageId === page.id && !b.global && !b.locked) add(b.path, b.name || b.path, b.id)
  }
  return parts
}

export function slotKey(part: Part, slot: Slot) {
  return JSON.stringify([part.blockId, slot.from])
}

function fill(part: Part, fields: TemplateFields) {
  let offset = 0, filled = ''
  const { source } = part
  for (const slot of part.slots) {
    const value = fields[slotKey(part, slot)]
    if (value === undefined || value === slot.value) continue
    filled += source.slice(offset, slot.from) + escapeHtmlText(slot.prefix + value + slot.suffix)
    offset = slot.to
  }
  return filled + source.slice(offset)
}

export function templateDraft(project: ProjectData, page: Page, layout: Layout, parts: Part[], fields: TemplateFields, title: string) {
  const changes: GlxSourceChange[] = []
  const files = { ...project.files }
  const blocks = [...project.canvas.blocks]
  const operations: Operations = []
  let next: Page
  if (layout === '参考本页') {
    const { operations: duplicate, copies: [pageId] } = duplicatePages(project, [page.id], title)
    operations.push(...duplicate)
    next = { ...page, title, id: pageId }
    for (const part of parts) {
      const after = fill(part, fields)
      if (after === part.source) continue
      changes.push({ path: part.path, before: part.source, after, copy: { pageId, blockId: part.blockId } })
      // Put only the changed instances into the inert thumbnail projection.
      const path = copyPath({ ...project, files }, part.path)
      files[path] = after
      if (!part.blockId) next.path = path
      else {
        const i = blocks.findIndex(b => b.id === part.blockId)
        blocks[i] = { ...blocks[i], path }
      }
    }
  } else {
    const { width, height, chapter, chapterPath } = page
    const path = parts[0].path
    next = { id: crypto.randomUUID(), title, path, width, height, chapter, chapterPath }
    files[path] = fill(parts[0], fields)
    operations.push({ op: 'page.add', page: next, index: project.deck.pages.indexOf(page) + 1 })
    changes.push({ path, after: files[path] })
  }
  const preview = { ...project, canvas: { ...project.canvas, blocks }, files }
  const displayPage = layout === '参考本页' ? { ...next, id: page.id } : next
  return { operations, changes, preview, displayPage, pageId: next.id }
}
