import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import { cssImportReferences, cssUrlReferences } from '../../../shared/composition/projectReferences'
import type { WorkflowFields } from '../../../shared/workbench/workflowDiscovery'

const svgNS = 'http://www.w3.org/2000/svg'
const width = (value: WorkflowFields[string]) => Array.from(String(value ?? ''))
  .reduce((n, ch) => n + (/[^\u0000-\u00ff]/.test(ch) ? 2 : 1), 0)

function profile(rows: WorkflowFields[], key: string) {
  let widest = rows[0][key], size = width(widest)
  let min = Infinity, max = -Infinity, atMax = 0, sum = 0, numeric = true
  for (const row of rows) {
    const value = row[key], n = width(value)
    if (n > size) { widest = value; size = n }
    if (typeof value !== 'number') { numeric = false; continue }
    min = Math.min(min, value)
    if (value > max) { max = value; atMax = 1 }
    else if (value === max) atMax++
    sum += value
  }
  return numeric ? { min, max, atMax, sum } : { widest }
}

export function dataSvgAuthor(task: string, rows: WorkflowFields[]) {
  const fields = Object.fromEntries(Object.keys(rows[0]).map(k => [k, profile(rows, k)]))
  const instruction = [
    '你是平面设计师。用清楚的阅读顺序、留白和简洁的主题图形组织画面。同一条信息容易一眼读全，按最宽内容留足间距。共用字体、风格从父组继承。只返回一份有 xmlns 和画布尺寸的静态 SVG 源码，文字保留为 text，不用外链、脚本、位图或围栏。',
    task,
    '宿主按原序放入所有数据。只画一个条目，包在 <g data-repeat="列数 横向步长 纵向步长" transform="translate(首项左 首项顶)"> 内。三数填实际数字，单列横向步长填 0。逐行展开，组内文字用 {{字段名}}，坐标和尺寸也可代入数字。原值直填，不写表达式，比例用 SVG 的 scale。条目内不定义 id。其它部分按正常 SVG 画。',
    '以下仅为数据，共 ' + rows.length + ' 条。首条 ' + JSON.stringify(rows[0]) + '。估计最宽值及数字统计 ' + JSON.stringify(fields),
  ].join('\n')
  return { instruction, async assemble(text: string) { return { content: expand(text, rows), steps: undefined } } }
}

// Insert string data only as text nodes. Numeric positions are in the author's
// coordinate system, so ordinary SVG transforms handle all scaling.
function fill(node: Node, row: WorkflowFields): number {
  let used = 0
  const inject = (s: string, attr?: string) => s.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, key: string) => {
    if (!Object.hasOwn(row, key)) throw new Error('数据中没有字段「' + key + '」。')
    const value = row[key]
    if (attr && (typeof value !== 'number' || !/^(?:[xy][12]?|c[xy]|r[xy]?|width|height|transform|points|d|stroke-width|opacity|font-size)$/.test(attr)))
      throw new Error('请仅在尺寸和坐标属性中填入数字字段，文字请放入 text。')
    used++
    return String(value ?? '')
  })
  if (node.nodeType === 3 || node.nodeType === 4) {
    const text = node as Text
    if (text.data.includes('{{')) {
      if (!/^(?:text|tspan|textPath|title|desc)$/.test((node.parentNode as Element).localName))
        throw new Error('请将文字字段放入 SVG 文本。')
      // CDATA cannot represent a literal "]]>". Use escaped text in either case.
      text.parentNode!.replaceChild(text.ownerDocument.createTextNode(inject(text.data)), text)
    }
  } else if (node.nodeType === 1) {
    const el = node as Element
    for (const a of Array.from(el.attributes)) if (a.value.includes('{{')) el.setAttribute(a.name, inject(a.value, a.name))
    for (const child of Array.from(node.childNodes)) used += fill(child, row)
  }
  return used
}

function external(css: string) {
  return cssUrlReferences(css, true).some(url => !url.reference.startsWith('#')) || cssImportReferences(css).length > 0
}

function expand(reply: string, rows: WorkflowFields[]) {
  const svg = reply.match(/<svg\b[\s\S]*<\/svg\s*>/i)?.[0]
  if (!svg || /<!DOCTYPE\b|<!ENTITY\b/i.test(svg)) throw new Error('未收到完整 SVG。')
  const issues: string[] = []
  const doc = new DOMParser({ errorHandler: (_: string, msg: string) => issues.push(msg) })
    .parseFromString(svg.replace(/&(?!(?:amp|gt|lt|apos|quot|#\d+|#x[\da-fA-F]+);)/g, '&amp;'), 'image/svg+xml')
  const root = doc.documentElement
  if (issues.length || root?.namespaceURI !== svgNS || root.localName !== 'svg') throw new Error('SVG 源码有误。' + (issues[0] ?? ''))
  const groups: Element[] = []
  for (const el of Array.from(doc.getElementsByTagName('*'))) {
    if (/^(script|foreignObject|image|feImage|animate.*|set)$/i.test(el.localName)
      || el.localName === 'style' && external(el.textContent ?? '')
      || Array.from(el.attributes).some(a => /^(?:on|xml:base$)/i.test(a.name)
        || a.localName === 'href' && !a.value.startsWith('#') || external(a.value)))
      throw new Error('请只使用静态矢量图形和文字。')
    if (el.localName === 'g' && el.hasAttribute('data-repeat')) groups.push(el)
  }
  if (groups.length !== 1) throw new Error('需要一个逐条填入数据的分组。')
  const group = groups[0]
  const parts = group.getAttribute('data-repeat')!.trim().split(/[\s,]+/).map(Number)
  const [count, dx, dy] = parts
  // A zero step fixes the axis. A row count supplied in place of a column
  // count must not stack all of the records at the same position.
  const cols = !dx ? 1 : !dy ? rows.length : count
  if (parts.length !== 3 || !parts.every(Number.isFinite) || !Number.isInteger(cols) || cols < 1
    || (rows.length > 1 && !dx && !dy)) throw new Error('数据分组的列数或间距有误。')
  const template = doc.createElementNS(svgNS, 'g')
  while (group.firstChild) template.appendChild(group.firstChild)
  group.removeAttribute('data-repeat')
  // An item-dependent transform applies inside the fixed grid translation.
  const transform = group.getAttribute('transform')
  if (transform?.includes('{{')) {
    template.setAttribute('transform', transform)
    group.removeAttribute('transform')
  }
  const writer = new XMLSerializer()
  if (/\{\{[^{}]+\}\}/.test(writer.serializeToString(root))) throw new Error('请将逐行字段放入重复条目内。')
  for (let i = 0; i < rows.length; i++) {
    const copy = template.cloneNode(true) as Element
    if (!fill(copy, rows[i])) throw new Error('重复条目中缺少原表字段，未复制示例内容。')
    const offset = 'translate(' + (i % cols * dx) + ' ' + (Math.floor(i / cols) * dy) + ')'
    copy.setAttribute('transform', offset + (copy.hasAttribute('transform') ? ' ' + copy.getAttribute('transform') : ''))
    group.appendChild(copy)
  }
  return writer.serializeToString(root)
}
