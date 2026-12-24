import { selectAll } from 'css-select'
import { adapter, type Htmlparser2TreeAdapterMap as Dom } from 'parse5-htmlparser2-tree-adapter'
import { escapeHtmlText } from './htmlSourceEscaping'
import { parseHtmlSourceWithAdapter } from './htmlSourceParser'
import type { LiveTarget } from './liveTarget'

const reading = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?\s*([%％]?)$/i

/** An output linked to a table value can display a category and a live
 * reading together. Edit the category at its source so the next calculation
 * keeps the new caption, including any chart made from that same row. */
export function tableOutputLabel(source: string, target: LiveTarget) {
  const { tag, selector, text: value, index, isolated } = target
  if (tag !== 'output' || !value || !isolated || index !== 0) return
  const doc = parseHtmlSourceWithAdapter(source, adapter)
  let outputs: Dom['element'][]
  try { outputs = selectAll<Dom['node'], Dom['element']>(selector, doc) }
  catch { return }
  if (outputs.length !== 1 || outputs[0].name !== 'output' || outputs[0].children.length) return
  const id = outputs[0].attribs.for?.trim()
  if (!id || /\s/.test(id)) return
  const matches = selectAll<Dom['node'], Dom['element']>('[id]', doc).filter(el => el.attribs.id === id)
  if (matches.length !== 1) return
  const cell = matches[0], row = cell.parent
  if (!row || !adapter.isElementNode(row) || row.name !== 'tr' || !/^(td|th)$/.test(cell.name) ||
      cell.children.length !== 1 || cell.children[0].type !== 'text') return
  const sourceReading = reading.exec(cell.children[0].data.trim())
  if (!sourceReading) return
  const labels: { from: number; to: number; suffix: string }[] = []
  for (const other of row.children) {
    if (other === cell || !adapter.isElementNode(other) || !/^(td|th)$/.test(other.name)) continue
    const text = other.children[0]
    if (other.children.length !== 1 || text.type !== 'text' || text.startIndex == null || text.endIndex == null) continue
    const name = text.data.trim()
    if (!name || !value.startsWith(name)) continue
    const suffix = value.slice(name.length)
    if (/^\s/.test(suffix) && reading.exec(suffix.trim())?.[1] === sourceReading[1])
      labels.push({ from: text.startIndex, to: text.endIndex, suffix })
  }
  if (labels.length !== 1) return
  const { from, to, suffix } = labels[0]
  return {
    from, to, value, override: false, linkedNumber: true,
    program: { record: '表格原文', key: '行标签（保留读数）' },
    replace(next: string) {
      if (next === value) return source
      const label = next.slice(0, -suffix.length)
      if (!next.endsWith(suffix) || !label.trim())
        throw new Error('请保留表格读数，只修改前面的标签。')
      return source.slice(0, from) + escapeHtmlText(label) + source.slice(to)
    },
  }
}
