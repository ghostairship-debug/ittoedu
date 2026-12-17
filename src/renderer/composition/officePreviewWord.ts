import { DOMSerializer } from 'prosemirror-model'
import type { OfficeView } from '../../shared/contracts/component-platform/project'
import type { DocxInlineImage } from '../../shared/workbench/docxAdvancedEditing'
import type { DocxEquation } from '../../shared/workbench/officeFiles'
import { wordEquation } from '../documentFiles/office/wordEquation'
import { createDocxListCounter } from '../../shared/workbench/docxFormatting'
import { toWordEditorDocument, wordEditorSchema, type WordInspection } from '../documentFiles/office/wordEditorModel'
import { readWordHtmlHyperlink } from '../documentFiles/office/wordHtmlFormatting'

const style = `<style>
body{box-sizing:border-box;margin:0 auto;padding:clamp(12px,4vw,32px);max-width:200mm;background:white;color:#172d3f;font:11pt/1.6 "Microsoft YaHei",sans-serif;overflow-wrap:anywhere}
p,h1,h2,h3{margin:0 0 .7em;white-space:pre-wrap;min-height:1.2em}h1{font-size:1.6em}h2{font-size:1.3em}h3{font-size:1.1em}
img{display:inline-block;vertical-align:middle;max-width:100%}a{color:#1665ac;text-underline-offset:2px}
table{border-collapse:collapse;table-layout:fixed;width:100%;margin:1em 0}td,th{border:1px solid #c9d2de;padding:.45em;vertical-align:top}td>:last-child,th>:last-child{margin-bottom:0}
.office-word-list-bullet,.office-word-list-decimal{position:relative}
.office-word-list-bullet:before,.office-word-list-decimal:before{content:"•";position:absolute;right:calc(100% + .5em);text-indent:0;white-space:nowrap}
.office-word-list-decimal:before{content:attr(data-word-number) "."}
</style>`

/** Insert from the end so that generated MathML never counts as Word text. */
function insertObjects(p: HTMLElement, objects: (DocxInlineImage | DocxEquation)[], report?: (notice: string) => void) {
  const doc = p.ownerDocument
  for (const object of objects.sort((a, b) => a.offset - b.offset || (a.order ?? 0) - (b.order ?? 0)).reverse()) {
    let content: HTMLElement
    if ('dataUrl' in object) {
      const img = doc.createElement('img')
      img.src = object.dataUrl
      img.alt = object.alt || object.name
      img.style.width = object.width + 'mm'
      img.style.aspectRatio = object.width + ' / ' + object.height
      content = img
    } else content = wordEquation(doc, object, report)
    if (!object.offset) { p.prepend(content); continue }
    const walker = doc.createTreeWalker(p, NodeFilter.SHOW_TEXT)
    let remaining = object.offset, run = walker.nextNode() as Text | null
    while (run && remaining > run.length) { remaining -= run.length; run = walker.nextNode() as Text | null }
    if (!run) p.append(content)
    else run.splitText(remaining).before(content)
  }
}

export function wordBodyHtml(inspection: WordInspection, view: Extract<OfficeView, { format: 'docx' }>, report?: (message: string) => void) {
  const { paragraphs } = inspection
  const first = (view.start ?? 1) - 1, last = (view.end ?? paragraphs.length) - 1
  if ((view.start !== undefined || view.end !== undefined) && (first < 0 || first > last || last >= paragraphs.length))
    throw new Error('指定段落超出 Word 正文，请重新选择显示范围。')
  const doc = document.implementation.createHTMLDocument()
  const model = toWordEditorDocument(inspection)
  doc.body.append(DOMSerializer.fromSchema(wordEditorSchema).serializeFragment(model.content, { document: doc }))
  const counter = createDocxListCounter()
  for (const node of doc.body.querySelectorAll<HTMLElement>('[data-paragraph-index]')) {
    const index = Number(node.dataset.paragraphIndex)
    const { images, equations, style, numbering } = paragraphs[index]
    // Count preceding list items even when their text will not be published.
    if (style?.list && style.list !== 'none') {
      const level = style.listLevel ?? 0
      const value = counter(numbering?.level === level ? numbering
        : { numId: numbering?.numId ?? style.list, level, start: 1 }, style.list === 'decimal')
      if (style.list === 'decimal') node.dataset.wordNumber = String(value)
    }
    if (index < first || index > last) { node.remove(); continue }
    for (const attr of ['role', 'contenteditable', 'aria-readonly', 'aria-label', 'aria-multiline', 'title', 'data-section-break']) node.removeAttribute(attr)
    if (images?.length || equations?.length) insertObjects(node, [...images ?? [], ...equations ?? []], report)
  }
  for (const link of doc.body.querySelectorAll<HTMLElement>('[data-hyperlink]')) {
    const href = readWordHtmlHyperlink(link.dataset.hyperlink ?? null)
    const replacement = doc.createElement('a')
    if (href) replacement.href = href
    replacement.append(...link.childNodes)
    link.replaceWith(replacement)
  }
  const tableWidths = inspection.body?.flatMap(block => block.type === 'table' && block.simple ? [block.columnSizing?.widths] : [])
  for (const [index, table] of [...doc.body.querySelectorAll('table')].entries()) {
    const widths = tableWidths?.[index]
    if (!widths?.length) continue
    const total = widths.reduce((sum, n) => sum + n, 0)
    const group = doc.createElement('colgroup')
    for (const width of widths) {
      const col = doc.createElement('col')
      col.style.width = (100 * width / total) + '%'
      group.append(col)
    }
    table.prepend(group)
  }
  for (const container of doc.body.querySelectorAll('section,table')) {
    if (!container.querySelector('[data-paragraph-index]')) { container.remove(); continue }
    if (container.tagName === 'SECTION') {
      const notice = container.querySelector('small')
      report?.(notice?.textContent ?? '部分 Word 对象仅展示文字，完整内容保留在原件中。')
      notice?.remove()
    } else if (!container.querySelector('[rowspan]')) {
      for (const row of container.querySelectorAll('tr')) if (!row.querySelector('[data-paragraph-index]')) row.remove()
    }
  }
  return style + '</head><body data-office-view="docx">' + doc.body.innerHTML + '</body>'
}
