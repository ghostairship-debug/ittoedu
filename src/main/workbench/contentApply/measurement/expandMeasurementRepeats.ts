import { serializeOuter, type DefaultTreeAdapterTypes } from 'parse5'
import type { HtmlAssemblyDiagnostic } from '../../../../core/contentApply/assembly/htmlAssembly'

type Element = DefaultTreeAdapterTypes.Element
const isElement = (node: DefaultTreeAdapterTypes.ChildNode): node is Element => 'tagName' in node
const repeat = 'data-guoling-repeat'
const index = 'data-guoling-index'
const controls = new Set(['a', 'area', 'audio', 'button', 'canvas', 'details', 'dialog', 'embed', 'form', 'iframe',
  'input', 'label', 'link', 'object', 'script', 'select', 'style', 'summary', 'template', 'textarea', 'video'])

// Repeat passive cells only. An operation, control or referenced identity
// cannot be copied without also deciding what each new occurrence owns.
function cellIssue(node: Element): string | undefined {
  if (node.tagName.includes('-') || controls.has(node.tagName))
    return `<${node.tagName}> 不能作为静态格重复`
  for (const { name } of node.attrs) {
    if (name === index) {
      if (node.childNodes.some(child => !('value' in child) || child.value.trim())) return `${index} 需要空元素`
    } else if (/^(?:id|name|tabindex|contenteditable|data-layout-ref|data-action|data-operation|data-.*-id)$|^on[a-z]|^data-guoling-/.test(name))
      return `格内含有 ${name}，不能重复复制标识、交互或嵌套声明`
  }
  for (const child of node.childNodes) if (isElement(child)) {
    const issue = cellIssue(child)
    if (issue) return issue
  }
}

function cell(node: Element, number: number): Element {
  if (node.attrs.some(attr => attr.name === index)) return {
    ...node, attrs: node.attrs.filter(attr => attr.name !== index),
    childNodes: [{ nodeName: '#text', value: String(number), parentNode: node }],
  }
  return { ...node, childNodes: node.childNodes.map(child => isElement(child) ? cell(child, number) : child) }
}

/** Resolve a cycle once, before measuring or assigning source paths. The
 * resulting ordinary HTML is also the source of independent editable cells. */
export function expandMeasurementRepeats(html: string, document: DefaultTreeAdapterTypes.Document) {
  const diagnostics: HtmlAssemblyDiagnostic[] = []
  if (!/data-guoling-repeat/i.test(html)) return { sourceHtml: html, diagnostics }
  const edits: { start: number; end: number; content: string }[] = []
  const visit = (node: Element, sourcePath: number[]) => {
    const raw = node.attrs.find(attr => attr.name === repeat)?.value.trim()
    if (raw === undefined) {
      node.childNodes.forEach((child, i) => { if (isElement(child)) visit(child, [...sourcePath, i]) })
      return
    }
    const warn = (reason: string) => diagnostics.push({ level: 'warning', code: 'html-repeat-retained', sourcePath,
      message: `${repeat} 未展开，已保留原内容。${reason}。` })
    const count = Number(raw), cycle = node.childNodes.filter(isElement)
    // The number controls materialized DOM and editable object allocation.
    if (!/^\d+$/.test(raw) || count < 1 || count > 1000) return warn('总格数应为 1 至 1000 的整数')
    if (!cycle.length || node.childNodes.some(child => child.nodeName === '#text' && 'value' in child && child.value.trim()))
      return warn('请用直接子元素表示一轮，每格一个元素')
    const location = node.sourceCodeLocation
    if (!location?.startTag || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return warn('请使用 HTML 容器')
    for (const item of cycle) {
      const issue = cellIssue(item)
      if (issue) return warn(issue)
    }
    const style = node.attrs.find(attr => attr.name === 'style')?.value ?? ''
    node.attrs = node.attrs.filter(attr => attr.name !== repeat && attr.name !== 'style')
    node.attrs.push({ name: 'style', value: `display:grid;grid-template-columns:repeat(${count},minmax(0,1fr));${style}` })
    node.childNodes = Array.from({ length: count }, (_, i) => cell(cycle[i % cycle.length]!, i + 1))
    edits.push({ start: location.startOffset, end: location.endOffset, content: serializeOuter(node) })
  }
  const body = document.childNodes.find(isElement)?.childNodes.find(node => isElement(node) && node.tagName === 'body')
  if (body && isElement(body)) visit(body, [])
  for (const edit of edits.sort((a, b) => b.start - a.start)) html = html.slice(0, edit.start) + edit.content + html.slice(edit.end)
  return { sourceHtml: html, diagnostics }
}
