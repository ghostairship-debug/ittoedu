import { parseExpressionAt, type AnyNode } from 'acorn'
import { csvCellEdit, replaceCsvTable } from './csvCellSource'
import { htmlColorDeclarations, inspectHtmlSource, flattenHtmlSourceNodes, sameHtmlSourceAddress, type HtmlSourceNode } from './htmlSourceStructure'
import { scanHtmlSource } from './htmlSourceScanner'
import type { HtmlSourceEditCommand } from './sourceEditCommands'
import { patchCompositionInlineStyle } from '../composition/inlineStyle'
import { createHtmlSourceLocator, escapeHtmlAttribute, escapeHtmlText } from './htmlSourceLocator'
import { patchHtmlAuthoringRecords, readHtmlAuthoringRecords, type HtmlAuthoringRecords } from './htmlAuthoringRecords'
import type { ComponentAuthorGeometry } from './preview/contracts'
import { equalComponentValue } from '../componentValue'
import { elementAttributeNames, elementTextNode, selectedHtmlElement } from './htmlElementProperties'

type Splice = { from: number; to: number; text: string }
export type HtmlSourceEditResult =
  | { ok: true; source: string; changed: boolean; changes: Array<{ from: number; to: number; inserted: number }> }
  | { ok: false; reason: 'source-changed' | 'not-editable'; message: string }

function applySplices(source: string, edits: Splice[]): string {
  const sorted = [...edits].sort((a, b) => b.from - a.from || b.to - a.to)
  for (let index = 0; index < sorted.length; index++) {
    const edit = sorted[index]!
    if (edit.from < 0 || edit.to > source.length || edit.from > edit.to
      || (index > 0 && edit.to > sorted[index - 1]!.from)) throw new Error('源码修改区间交叠')
    source = source.slice(0, edit.from) + edit.text + source.slice(edit.to)
  }
  return source
}

function attributeSplices(source: string, target: HtmlSourceNode, patch: Record<string, string | null>): Splice[] {
  const tag = scanHtmlSource(source).tokens.find(token => token.kind === 'start-tag' && token.span.start === target.address?.from)
  if (!tag) throw new Error('元素源码已变化')
  const edits: Splice[] = [], additions: string[] = []
  for (const [name, value] of Object.entries(patch)) {
    if (!/^[^\s"'>/=\x00]+$/.test(name)) throw new Error(`HTML 属性名无效：${name}`)
    const matches = tag.attributes?.filter(attribute => attribute.name === name.toLowerCase()) ?? []
    if (matches.length > 1) throw new Error(`属性 ${name} 在源文中重复，请使用源码编辑`)
    const attribute = matches[0]
    if (attribute) {
      let end = attribute.valueSpan?.end ?? attribute.span.end
      if (attribute.quote) end++
      if (value === null) {
        let from = attribute.span.start
        while (from > tag.span.start && /\s/.test(source[from - 1]!)) from--
        edits.push({ from, to: end, text: '' })
      } else if (attribute.valueSpan) {
        edits.push({ from: attribute.valueSpan.start, to: attribute.valueSpan.end,
          text: escapeHtmlAttribute(value, attribute.quote) })
      } else {
        edits.push({ from: attribute.span.end, to: attribute.span.end, text: `="${escapeHtmlAttribute(value, '"')}"` })
      }
    } else if (value !== null) additions.push(`${name}="${escapeHtmlAttribute(value, '"')}"`)
  }
  if (additions.length) {
    const insertion = source[tag.span.end - 2] === '/' ? tag.span.end - 2 : tag.span.end - 1
    edits.push({ from: insertion, to: insertion, text: ` ${additions.join(' ')}` })
  }
  return edits
}

// The source inspector already verified JSON. Locate just the requested value
// so a caption edit cannot reformat embedded assets or round unrelated IDs.
function jsonRange(raw: string, path: readonly (string | number)[]) {
  if (!path.length) return { start: 0, end: raw.length }
  let node: AnyNode = parseExpressionAt(raw, 0, { ecmaVersion: 'latest' })
  for (const key of path) {
    if (typeof key === 'number' && node.type === 'ArrayExpression' && node.elements[key]) {
      node = node.elements[key]!
    } else if (typeof key === 'string' && node.type === 'ObjectExpression') {
      const entry: AnyNode | undefined = node.properties.findLast(p =>
        p.type === 'Property' && p.key.type === 'Literal' && p.key.value === key)
      if (entry?.type !== 'Property') throw new Error('JSON 数据属性已不存在')
      node = entry.value
    } else throw new Error('JSON 数据位置已不存在')
  }
  return node
}

/** Produce a precise source patch; the caller retains the document's existing transaction and save owner. */
export function applyHtmlSourceEdit(source: string, command: HtmlSourceEditCommand): HtmlSourceEditResult {
  if (command.type === 'batch') {
    let updated = source
    const changes: Array<{ from: number; to: number; inserted: number }> = []
    const remaining = command.commands.map(leaf => structuredClone(leaf))
    for (let i = 0; i < remaining.length; i++) {
      const before = updated
      const result = applyHtmlSourceEdit(before, remaining[i]!)
      if (!result.ok) return result
      updated = result.source
      changes.push(...result.changes)
      let from = 0, tail = 0
      while (from < before.length && from < updated.length && before[from] === updated[from]) from++
      while (tail < before.length - from && tail < updated.length - from && before[before.length - tail - 1] === updated[updated.length - tail - 1]) tail++
      const to = before.length - tail, delta = updated.length - before.length
      for (const leaf of remaining.slice(i + 1)) {
        for (const address of [leaf.target, ...('parent' in leaf ? [leaf.parent] : [])]) {
          if (address.from >= to) { address.from += delta; address.to += delta }
          else if (address.from <= from && address.to >= to) address.to += delta
          else if (address.to > from) return { ok: false, reason: 'source-changed', message: '同次操作的源码目标重叠，请重新选择。' }
        }
      }
    }
    return { ok: true, source: updated, changed: updated !== source, changes }
  }
  const structure = inspectHtmlSource(source)
  const nodes = flattenHtmlSourceNodes(structure.roots)
  const target = nodes.find(node => sameHtmlSourceAddress(node.address, command.target))
  const fail = (message: string, reason: 'source-changed' | 'not-editable' = 'not-editable'): HtmlSourceEditResult => ({ ok: false, reason, message })
  let edits: Splice[] = []
  try {
    if (command.type === 'swatch') {
      const variable = htmlColorDeclarations(structure.rules).find(item => sameHtmlSourceAddress(item.address, command.target))
      if (!variable) return fail('该颜色声明已变化，请重新选择。', 'source-changed')
      edits = [{ from: variable.address.from, to: variable.address.to, text: command.color }]
    } else if (command.type === 'stylesheet') {
      const rule = structure.rules.find(rule => sameHtmlSourceAddress(rule.address, command.target))
      if (!rule) return fail('样式规则已变化', 'source-changed')
      edits = [{ from: rule.address.from, to: rule.address.to, text: patchCompositionInlineStyle(rule.declarations, command.patch) }]
    } else if (command.type === 'data') {
      const data = structure.data.find(data => sameHtmlSourceAddress(data.address, command.target))
      if (!data) return fail('该数据不能可靠定位，请使用源码编辑')
      const raw = source.slice(data.address.from, data.address.to)
      const table = data.csv ?? (data.plain ? { escaped: false } : undefined)
      if (table && !command.path.length) {
        edits = [{ from: data.address.from, to: data.address.to, text: replaceCsvTable(command.value, table) }]
      } else if (table) {
        const cell = csvCellEdit(raw, table.escaped, command.path, command.value)
        edits = [{ from: data.address.from + cell.from, to: data.address.from + cell.to, text: cell.text }]
      } else {
        const newline = raw.includes('\r\n') ? '\r\n' : '\n'
        const indent = raw.match(/\n([\t ]+)\S/)?.[1]
        const { start, end } = jsonRange(raw, command.path)
        let updated = JSON.stringify(command.value, null, indent)
        // Do not turn JSON strings into an executable closing script tag.
        updated = updated.replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
        if (newline === '\r\n') updated = updated.replace(/\n/g, newline)
        edits = [{ from: data.address.from + start, to: data.address.from + end, text: updated }]
      }
    } else {
      if (!target?.address) return fail('源码目标已变化，请重新选择', 'source-changed')
      if (command.type === 'text') {
        if (target.kind !== 'text') return fail('请修改真实文字节点，程序结果请从源码修改')
        let value = escapeHtmlText(command.text)
        if (source.slice(target.address.from, target.address.to).includes('\r\n')
          || (source.includes('\r\n') && !/(^|[^\r])\n/.test(source))) value = value.replace(/\r?\n/g, '\r\n')
        edits = [{ from: target.address.from, to: target.address.to, text: value }]
      } else if (command.type === 'attributes' || command.type === 'style') {
        if (target.address.kind !== 'element') return fail('该节点没有 HTML 属性')
        const patch = command.type === 'style' ? { style: patchCompositionInlineStyle(target.attributes.style ?? '', command.patch) } : command.patch
        if (command.type !== 'style' || Object.hasOwn(target.attributes, 'style') || patch.style)
          edits = attributeSplices(source, target, patch)
      } else if (command.type === 'remove') {
        if (['html', 'head', 'body'].includes(target.name)) return fail('文档根结构须保留，请使用源码编辑')
        edits = [{ from: target.address.from, to: target.address.to, text: '' }]
      } else if (command.type === 'move') {
        const documentRoot = command.parent.kind === 'document' && command.parent.from === 0 && command.parent.to === source.length
          ? nodes.find(node => node.name === 'body' && !node.address) : undefined
        const bodyChildren = documentRoot?.children.filter(node => node.address) ?? []
        const parent = documentRoot ? { ...documentRoot, address: command.parent, contentSpan: {
          from: bodyChildren[0]?.address?.from ?? 0, to: bodyChildren.at(-1)?.address?.to ?? source.length,
        } }
          : nodes.find(node => sameHtmlSourceAddress(node.address, command.parent))
        if (!parent?.contentSpan || parent.sourceOnly || parent.kind === 'source') return fail('目标容器没有可定位的静态内容区间')
        if (['html', 'head', 'body'].includes(target.name)) return fail('不能移动文档根结构')
        if (parent.address!.from >= target.address.from && parent.address!.to <= target.address.to) return fail('不能将节点移入自己的后代')
        const siblings = parent.children.filter(node => node.key !== target.key)
        if (command.index > siblings.length) return fail('移动位置超出容器范围')
        const insertion = siblings[command.index]?.address?.from ?? parent.contentSpan.to
        if (insertion >= target.address.from && insertion <= target.address.to) return { ok: true, source, changed: false, changes: [] }
        const original = source.slice(target.address.from, target.address.to)
        edits = [{ from: target.address.from, to: target.address.to, text: '' }, { from: insertion, to: insertion, text: original }]
      }
    }
    const updated = applySplices(source, edits)
    return { ok: true, source: updated, changed: updated !== source,
      changes: [...edits].sort((a, b) => b.from - a.from || b.to - a.to).map(edit => ({ from: edit.from, to: edit.to, inserted: edit.text.length })) }
  } catch (error) { return fail(error instanceof Error ? error.message : String(error)) }
}

export function exitGeometryStyleProperty(geometry: ComponentAuthorGeometry | undefined, name: string): void {
  if (!geometry) return
  if (name === 'width') delete geometry.width
  if (name === 'height') delete geometry.height
  if (name === 'translate') { delete geometry.translateX; delete geometry.translateY }
  if (name === 'scale') { delete geometry.scaleX; delete geometry.scaleY }
  if (name === 'rotate') delete geometry.rotation
}

/** Project the picked element only. Source and child markup remain available through read. */
export function htmlElementDetails(source: string, range: { from: number; to: number }) {
  const node = selectedHtmlElement(source, range)
  if (!node) return
  const names = elementAttributeNames(node.name), text = elementTextNode(node)
  let value = text?.value
  let records: HtmlAuthoringRecords
  // A malformed author data region can still be repaired with the original source tools.
  try { records = readHtmlAuthoringRecords(source) } catch { return }
  const locator = createHtmlSourceLocator(source)
  const authorOverrides = Object.entries(records).flatMap(([key, record]) => {
    const match = locator.locateAuthorRecord(record, key)
    if (match?.elementSpan.start !== range.from || match.elementSpan.end !== range.to) return []
    const { style, geometry } = record.overrides
    if (text?.address && match.valueSpan?.start === text.address.from && match.valueSpan.end === text.address.to)
      value = record.overrides.text ?? value
    return style || geometry ? [{ style, geometry }] : []
  })
  return {
    tag: node.name, id: node.attributes.id, class: node.attributes.class, style: node.attributes.style,
    attributes: Object.fromEntries(names.filter(name => Object.hasOwn(node.attributes, name)).map(name => [name, node.attributes[name]])),
    editableAttributes: names, text: value, ...(authorOverrides.length ? { authorOverrides } : {}),
    childElements: node.children.filter(child => child.kind !== 'text').length,
  }
}

/** The inspector and the assistant both reconcile existing author overrides with edited source. */
export function prepareHtmlSourceEdit(source: string, command: HtmlSourceEditCommand): HtmlSourceEditResult {
  const edit = applyHtmlSourceEdit(source, command)
  if (!edit.ok) return edit
  const records = readHtmlAuthoringRecords(source)
  if (!Object.keys(records).length) return edit
  const beforeSource = createHtmlSourceLocator(source), afterSource = createHtmlSourceLocator(edit.source)
  const commands = command.type === 'batch' ? command.commands : [command]
  let changedRecords = false
  for (const [key, record] of Object.entries(records)) {
    const before = beforeSource.locateAuthorRecord(record, key)
    if (!before) continue
    const content = commands.find(command => command.type === 'text' && before.valueSpan
      && command.target.from === before.valueSpan.start && command.target.to === before.valueSpan.end)
    const styles = commands.filter(command => (command.type === 'style' || command.type === 'attributes')
      && command.target.from === before.elementSpan.start && command.target.to === before.elementSpan.end)
    const moved = commands.some(command => command.type === 'move'
      && command.target.from <= before.elementSpan.start && command.target.to >= before.elementSpan.end)
    if (!content && !styles.length && !moved) continue
    const after = afterSource.locateAuthorRecord(record, key, true)
    if (!after) continue
    const overrides = { ...record.overrides, ...(record.overrides.style ? { style: { ...record.overrides.style } } : {}),
      ...(record.overrides.geometry ? { geometry: { ...record.overrides.geometry } } : {}) }
    if (content?.type === 'text') delete overrides.text
    for (const style of styles) if (style.type === 'style') {
      for (const name of Object.keys(style.patch)) {
        if (overrides.style) delete overrides.style[name]
        exitGeometryStyleProperty(overrides.geometry, name)
      }
    } else if (style.type === 'attributes' && Object.hasOwn(style.patch, 'src')) delete overrides.src
    let path = record.binding.path, scope = record.scope
    if (moved) {
      path = after.path.map((step, index) => {
        const original = record.binding.path[index], oldSource = before.path[index]
        const sameParent = oldSource?.tag === step.tag && equalComponentValue(oldSource?.attributes ?? {}, step.attributes ?? {})
        const last = index === after.path.length - 1 ? record.binding.path.at(-1) : undefined
        const sameTarget = last && (last.attributes?.['data-cw-author-key'] === key || last.attributes?.id === step.attributes?.id)
        const attributes = sameTarget ? last.attributes : sameParent ? original?.attributes : step.attributes
        return { tag: step.tag, index: step.index, ...(attributes ? { attributes } : {}) }
      })
      if (record.binding.path.at(-1)?.attributes?.['data-cw-author-key'] === key) {
        path = path.map((step, index) => ({ tag: step.tag, index: step.index,
          ...(index === path.length - 1 ? { attributes: { 'data-cw-author-key': key } } : {}) }))
      }
      scope = { ...record.scope }
      for (const name of new Set([...Object.keys(before.scope), ...Object.keys(after.scope)])) {
        if (before.scope[name] === after.scope[name]) continue
        if (after.scope[name] === undefined) delete scope[name]; else scope[name] = after.scope[name]!
      }
    }
    // A request matching the raw source may still remove a visible override.
    if (!edit.changed && equalComponentValue(record.overrides, overrides)) continue
    records[key] = { ...record, ...(scope ? { scope } : {}),
      binding: { ...record.binding, path, baseline: after.value }, overrides }
    changedRecords = true
  }
  const changes = [...edit.changes]
  const updated = changedRecords ? patchHtmlAuthoringRecords(edit.source, records, {}, changes) : edit.source
  return { ok: true, source: updated, changed: updated !== source, changes }
}
