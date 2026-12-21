import { randomInt, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { EmbeddedOfficeField, EmbeddedOfficeFieldEdit, EmbeddedOfficeFieldInfo } from '../../../shared/workbench/embeddedOffice'
import { compareOfficeFields } from '../../../shared/workbench/officeFieldRecovery'
import { isWordSource, officeExcelSourceSchema, officeFieldSourceSchema, officeWorkbookKey, type OfficeExcelCell, type OfficeField, type OfficeFieldEdit,
  type OfficeFieldInspection, type OfficeFieldParagraph, type OfficeFieldSource, type OfficeRangeCell } from '../../../shared/workbench/officeFields'
import { wordBody } from './docxContent'
import { children, descendants, NS, OfficePackage, textOf } from './officePackage'
import { objects, orderedSlides } from './pptxContent'
import { paragraphText } from './pptxParagraphs'
import { pptxFieldExtension as extension, tagPrefix } from './workspaceFieldsMarker'
import { officeTableRange, pptxParagraphCells, wordTableLabels } from './workspaceFieldsTable'
export { hasOfficeFields } from './workspaceFieldsMarker'

// The target and its reference travel together. No file paths, paragraph indexes
// or visible text are used to relocate a field after the initial selection.
const cell = { id: z.string().min(1), lastValue: z.string() }
const external = z.object({ ...cell, source: officeFieldSourceSchema, adoptedVersion: z.string().optional() })
const metadata = z.union([external, z.strictObject({ ...cell, kind: z.literal('internal') })])
type Metadata = z.infer<typeof metadata>
type Paragraph = { part: string; node: Element; info: OfficeFieldParagraph }
type LocatedField = { part: string; info: EmbeddedOfficeField; data: Metadata; texts: Element[]; markers: Element[] }
type WorkspaceField = LocatedField & { data: z.infer<typeof external> }

function paragraphsOf(pkg: OfficePackage): { format: OfficeFieldInspection['format']; paragraphs: Paragraph[] } {
  const paragraphs: Paragraph[] = []
  if (pkg.xml(pkg.main()).documentElement.namespaceURI === NS.word) {
    const { main, body } = wordBody(pkg)
    const tableLabels = wordTableLabels(body)
    descendants(body, NS.word, 'p').forEach((node, paragraph) => {
      if (descendants(node, NS.word, 'p').length) return // Nested text boxes have their own paragraphs.
      paragraphs.push({ part: main, node, info: { id: 'p' + paragraph, paragraph, label: tableLabels.get(node) ?? `第 ${paragraph + 1} 段`, text: textOf(node, NS.word) } })
    })
    return { format: 'docx', paragraphs }
  }
  orderedSlides(pkg).forEach(({ part, sourceIndex }, slide) => {
    const shapes = objects(pkg, part)
    const kinds = new Map<string, Set<string>>()
    for (const shape of shapes) {
      const existing = kinds.get(shape.shapeId) ?? new Set<string>()
      existing.add(shape.kind)
      kinds.set(shape.shapeId, existing)
    }
    for (const shape of shapes) {
      const shapeId = shape.shapeId
      const identity = kinds.get(shapeId)!.size > 1 ? shapeId + ':' + shape.kind : shapeId
      const cells = shape.kind === 'table' ? pptxParagraphCells(shape.node) : undefined
      const lines = cells ? descendants(shape.node, NS.drawing, 'p') : shape.paragraphs
      lines.forEach((node, paragraph) => {
        const tableCell = cells?.get(node)
        const label = tableCell
          ? `第 ${sourceIndex + 1} 页 · 表格第 ${tableCell.row + 1} 行第 ${tableCell.column + 1} 列`
          : `第 ${sourceIndex + 1} 页 · ${shape.name || '对象 ' + shapeId} · 第 ${paragraph + 1} 段`
        paragraphs.push({ part, node, info: { id: `${part}#${identity}:${paragraph}`, slide, shapeId, shapeName: shape.name,
          paragraph, label, text: paragraphText(node), ...(tableCell && { tableCell }) } })
      })
    }
  })
  return { format: 'pptx', paragraphs }
}

function markerOf(node: Element) {
  if (node.localName === 'sdt') {
    const props = children(node, NS.word, 'sdtPr')[0]
    return props && children(props, NS.word, 'tag')[0]
  }
  if (node.localName === 'r' && node.namespaceURI === NS.drawing) return descendants(node, extension, 'cell')[0]
}

function readMarker(marker: Element): Metadata | undefined {
  const raw = marker.namespaceURI === NS.word ? marker.getAttributeNS(NS.word, 'val') : marker.getAttribute('ref')
  if (!raw?.startsWith(tagPrefix)) return
  try { return metadata.parse(JSON.parse(raw.slice(tagPrefix.length))) }
  catch { return } // Leave unknown extensions and malformed references untouched.
}

function setMarker(marker: Element, data: Metadata) {
  const value = tagPrefix + JSON.stringify(data)
  if (marker.namespaceURI === NS.word) marker.setAttributeNS(NS.word, 'w:val', value)
  else marker.setAttribute('ref', value)
}

function locate(pkg: OfficePackage) {
  const { format, paragraphs } = paragraphsOf(pkg)
  const fields: LocatedField[] = []
  const ids = new Set<string>()
  for (const { part, node, info } of paragraphs) {
    const ns = node.namespaceURI!
    let offset = 0, previous: LocatedField | undefined
    for (const child of children(node, ns, '*')) {
      const texts = descendants(child, ns, 't')
      const value = texts.map(t => t.textContent ?? '').join('')
      const start = offset
      offset += child.localName === 'br' && ns === NS.drawing ? 1 : value.length
      const marker = markerOf(child), data = marker && readMarker(marker)
      if (!data || !marker) { previous = undefined; continue }
      if (ns === NS.drawing && previous && previous.data.id === data.id) {
        // One selected phrase can occupy several differently styled runs.
        previous.markers.push(marker)
        previous.texts.push(...texts)
        previous.info.value += value
        previous.info.conflict = previous.info.value !== data.lastValue
        continue
      }
      ids.add(data.id)
      const field = { ...('source' in data ? data : { lastValue: data.lastValue }),
        ...(info.tableCell && { tableCell: { row: info.tableCell.row, column: info.tableCell.column } }),
        id: data.id, paragraphId: info.id, start, value, conflict: !texts.length || value !== data.lastValue }
      previous = { part, data, markers: [marker], texts, info: field }
      fields.push(previous)
    }
  }
  // A pasted marker needs a local handle for unlinking, but neither occurrence
  // can serve as another document's stable source. Reserve literal ids first.
  const firstById = new Map<string, EmbeddedOfficeField>()
  for (const { data: { id }, info } of fields) {
    const first = firstById.get(id)
    if (!first) { firstById.set(id, info); continue }
    first.duplicateId = info.duplicateId = true
    let n = 2
    while (ids.has(id + '-' + n)) n++
    info.id = id + '-' + n
    ids.add(info.id)
  }
  const linked = new Set(fields.map(f => f.info.paragraphId))
  const visible = paragraphs.map(p => p.info).filter(p => p.text.trim() || linked.has(p.id))
  const fieldInfo: EmbeddedOfficeFieldInfo = { paragraphs: visible, fields: fields.map(f => f.info) }
  return { format, paragraphs, fields, fieldInfo }
}

function workspaceInspection({ format, fieldInfo }: ReturnType<typeof locate>): OfficeFieldInspection {
  return { format, paragraphs: fieldInfo.paragraphs, fields: fieldInfo.fields.filter((f): f is OfficeField => !!f.source) }
}

export function inspectOfficeFields(input: Uint8Array | OfficePackage): OfficeFieldInspection {
  return workspaceInspection(locate(input instanceof OfficePackage ? input : new OfficePackage(input)))
}

function writeText(node: Element, value: string) {
  if (node.textContent === value) return
  node.textContent = value
  if (/^\s|\s$/.test(value)) node.setAttribute('xml:space', 'preserve')
}

function updateValue(texts: Element[], value: string) {
  if (/[\u0000-\u001f]/.test(value)) throw new Error('关联值包含换行或控制字符，请选择单行读数。')
  let rest = Array.from(value)
  for (const [i, t] of texts.entries()) {
    const size = i === texts.length - 1 ? rest.length : Array.from(t.textContent ?? '').length
    writeText(t, rest.slice(0, size).join(''))
    rest = rest.slice(size)
  }
}

/** Split only text runs touched by the selection. Clone styles, never pictures,
 * chart fields, or protected structures that happen to share their paragraph. */
function selectRuns({ node, info }: Paragraph, start: number, text: string) {
  const ns = node.namespaceURI!, end = start + text.length
  if (!Number.isInteger(start) || start < 0 || !text || info.text.slice(start, end) !== text ||
    /[\r\n\t]|^[\udc00-\udfff]|[\ud800-\udbff]$/.test(text)) throw new Error('原文或选区已变化，请重新选择一段里的文字。')
  if (ns === NS.word && ['fldChar', 'instrText', 'fldSimple'].some(name => descendants(node, ns, name).length)) {
    throw new Error('此段含 Word 自动域，请选择普通文字段落。')
  }
  const runs: Element[] = []
  let offset = 0
  for (const run of children(node, ns, '*')) {
    const original = textOf(run, ns), from = Math.max(0, start - offset), to = Math.min(original.length, end - offset)
    const inside = offset > start && offset < end
    offset += run.localName === 'br' && ns === NS.drawing ? 1 : original.length
    if (from >= to && !inside) continue
    if (run.localName !== 'r' || markerOf(run) || descendants(run, 'urn:guoling:pptx:chart-text', 'chartText').length ||
      Array.from(run.childNodes).some(child => child.nodeType === 1 && !['rPr', 't'].includes((child as Element).localName))) {
      throw new Error('选区含已有引用或其他对象，请只选普通文字，已有字段可先解除关联。')
    }
    if (from >= to) continue
    const piece = (value: string) => {
      const copy = run.cloneNode(false) as Element
      const props = children(run, ns, 'rPr')[0]
      if (props) copy.appendChild(props.cloneNode(true))
      const t = children(run, ns, 't')[0].cloneNode(false) as Element
      writeText(t, value)
      copy.appendChild(t)
      node.insertBefore(copy, run)
      return copy
    }
    if (from) piece(original.slice(0, from))
    runs.push(piece(original.slice(from, to)))
    if (to < original.length) piece(original.slice(to))
    node.removeChild(run)
  }
  if (!runs.length || runs.map(r => textOf(r, ns)).join('') !== text) throw new Error('无法定位所选文字，请重新选择。')
  return runs
}

function bind(node: Element, runs: Element[], data: Metadata) {
  const doc = node.ownerDocument
  if (node.namespaceURI === NS.word) {
    const control = node.insertBefore(doc.createElementNS(NS.word, 'w:sdt'), runs[0])
    const props = control.appendChild(doc.createElementNS(NS.word, 'w:sdtPr'))
    setMarker(props.appendChild(doc.createElementNS(NS.word, 'w:tag')), data)
    props.appendChild(doc.createElementNS(NS.word, 'w:id')).setAttributeNS(NS.word, 'w:val', String(randomInt(1, 0x7fffffff)))
    const content = control.appendChild(doc.createElementNS(NS.word, 'w:sdtContent'))
    for (const run of runs) content.appendChild(run)
  } else {
    for (const run of runs) {
      const props = children(run, NS.drawing, 'rPr')[0] ?? run.insertBefore(doc.createElementNS(NS.drawing, 'a:rPr'), run.firstChild)
      const list = children(props, NS.drawing, 'extLst')[0] ?? props.appendChild(doc.createElementNS(NS.drawing, 'a:extLst'))
      const ext = list.appendChild(doc.createElementNS(NS.drawing, 'a:ext'))
      ext.setAttribute('uri', extension)
      setMarker(ext.appendChild(doc.createElementNS(extension, 'gl:cell')), data)
    }
  }
}

function unlink(marker: Element) {
  if (marker.namespaceURI === NS.word) {
    const control = marker.parentNode!.parentNode as Element
    const content = children(control, NS.word, 'sdtContent')[0]
    if (!content) throw new Error('此内容控件缺少正文，已保留原件。')
    while (content.firstChild) control.parentNode!.insertBefore(content.firstChild, control)
    control.parentNode!.removeChild(control)
  } else {
    const ext = marker.parentNode as Element
    const list = ext.parentNode!
    list.removeChild(ext)
    if (!list.hasChildNodes()) list.parentNode!.removeChild(list)
  }
}

function bindSelection(pkg: OfficePackage, paragraphs: Paragraph[], selection: { paragraphId: string; start: number; text: string }, data: Metadata,
  preserveText = false) {
  const matches = paragraphs.filter(p => p.info.id === selection.paragraphId)
  if (matches.length !== 1) throw new Error('原段落已不存在或无法唯一定位，请重新选择。')
  if (matches[0].info.tableCell?.continuation) throw new Error('合并单元格请关联左上角单元格的文字。')
  const p = matches[0], runs = selectRuns(p, selection.start, selection.text)
  bind(p.node, runs, data)
  if (!preserveText) updateValue(runs.flatMap(run => children(run, p.node.namespaceURI!, 't')), data.lastValue)
  pkg.write(p.part)
}

function tableRuns(paragraph: Element) {
  const ns = paragraph.namespaceURI!, prefix = ns === NS.word ? 'w:' : 'a:'
  const create = (name: string) => paragraph.ownerDocument.createElementNS(ns, prefix + name)
  const runs = children(paragraph, ns, 'r')
  if (!runs.length) {
    const end = children(paragraph, ns, 'endParaRPr')[0]
    const run = paragraph.insertBefore(create('r'), end ?? null)
    // Empty PowerPoint cells often carry the font only on a:endParaRPr.
    if (end) {
      const props = run.appendChild(create('rPr'))
      for (const attr of Array.from(end.attributes)) props.setAttributeNS(attr.namespaceURI, attr.name, attr.value)
      for (const child of children(end, ns, '*')) props.appendChild(child.cloneNode(true))
    }
    runs.push(run)
  }
  for (const run of runs) if (!children(run, ns, 't').length) run.appendChild(create('t'))
  return runs
}

function bindRange(pkg: OfficePackage, current: ReturnType<typeof locate>, edit: Extract<OfficeFieldEdit | EmbeddedOfficeFieldEdit, { type: 'bindRange' }>) {
  if (current.format !== edit.target.format) throw new Error('目标表格与当前文件格式不一致。')
  const linked = new Map<string, string>()
  for (const { info } of current.fields) {
    if (info.conflict) linked.set(info.paragraphId, '目标格的关联文字已手动修改')
    else if (!linked.has(info.paragraphId)) linked.set(info.paragraphId, '目标格已有关联')
  }
  const links = new Map<Element, string>()
  for (const { info, node } of current.paragraphs) {
    const reason = linked.get(info.id)
    if (reason) links.set(node, reason)
  }
  const { part, cells } = officeTableRange(pkg, edit, links)
  const workspace = 'source' in edit ? edit : undefined
  return cells.map(({ item, paragraph }) => {
    if (item.reason || !paragraph || !item.value) return item
    const anchor = workspace?.anchors?.[item.cell]
    const source = workspace && officeExcelSourceSchema.parse({ ...workspace.source, cell: item.cell, ...(anchor && { anchor }) })
    if (edit.preview) return item
    if (source?.embedded && !source.anchor) throw new Error('缺少工程工作簿的单元格位置，请重新预览。')
    const runs = tableRuns(paragraph)
    item.fieldId = randomUUID()
    bind(paragraph, runs, source ? { id: item.fieldId, source, lastValue: item.value, adoptedVersion: workspace.adoptedVersion }
      : { id: item.fieldId, kind: 'internal', lastValue: item.value })
    updateValue(runs.flatMap(run => children(run, paragraph.namespaceURI!, 't')), item.value)
    pkg.write(part)
    return item
  })
}

// A linked presentation can be rewritten by another editor, losing both the
// field extensions and native object identifiers. Distinguish that case from
// unlinking text in the original object. Never identify a shape by its order.
function returnedShapes(pkg: OfficePackage) {
  const slides = orderedSlides(pkg)
  const pages = slides.map(s => s.slideId)
  const parts = slides.map(s => s.part)
  const byPart = new Map<string, ReturnType<typeof objects>>()
  return (p: OfficeFieldParagraph) => {
    if (p.slide === undefined || !p.shapeName || p.tableCell) return
    const page = pages[p.slide], part = parts[p.slide]
    if (!page || !part || pages.indexOf(page) !== pages.lastIndexOf(page)) return
    const shapes = byPart.get(part) ?? objects(pkg, part)
    byPart.set(part, shapes)
    const named = shapes.filter(shape => shape.name === p.shapeName)
    const shape = named[0]
    if (named.length !== 1 || !shape || shape.kind !== 'shape' || shape.groupPath.length || shape.shapeId !== p.shapeId) return
    if (shape.paragraphs.filter(node => paragraphText(node) === p.text).length !== 1) return
    const identity = descendants(shape.node, NS.slide, 'cNvPr')[0]
    const created = identity && descendants(identity, 'http://schemas.microsoft.com/office/drawing/2014/main', 'creationId')[0]?.getAttribute('id')
    const transform = descendants(shape.node, NS.drawing, 'xfrm')[0]
    const off = transform && children(transform, NS.drawing, 'off')[0], size = transform && children(transform, NS.drawing, 'ext')[0]
    if (!off || !size) return
    const box = [off.getAttribute('x'), off.getAttribute('y'), size.getAttribute('cx'), size.getAttribute('cy')]
    if (box.some(n => !n || !Number.isFinite(Number(n)))) return
    return { page, created, box: box.map(Number) }
  }
}

/** Recreate tags from the selected baseline only. The caller supplies locations,
 * never references or values to write. Preserve edits even when the selected
 * text disagrees with the last adopted value stored in the original tag. */
function recoverFields(pkg: OfficePackage, current: ReturnType<typeof locate>, edit: Extract<OfficeFieldEdit | EmbeddedOfficeFieldEdit, { type: 'recover' }>) {
  const baseline = new OfficePackage(edit.baseline)
  const previous = inspectOfficeFields(baseline)
  const { missing } = compareOfficeFields(previous, workspaceInspection(current))
  const lost = new Map(missing.map(item => [item.field.id, item]))
  const seen = new Set(current.fields.map(f => f.info.id))
  function matchingLocations() {
    const oldShape = returnedShapes(baseline), newShape = returnedShapes(pkg)
    return missing.flatMap(({ field, candidates }) => {
      const match = candidates[0]
      if (candidates.length !== 1 || !match || field.conflict || match.conflict || seen.has(field.id)) return []
      const before = previous.paragraphs.find(p => p.id === field.paragraphId)
      const after = current.paragraphs.find(p => p.info.id === match.paragraphId)
      if (!before || !after || before.text !== after.info.text || field.start !== match.start) return []
      const from = oldShape(before), to = newShape(after.info)
      if (!from || !to || from.page !== to.page || to.created || (!from.created && before.shapeId === after.info.shapeId)) return []
      // Office rounds positions and extents on save. One twip is 635 EMU.
      if (from.box.some((v, i) => Math.abs(v - to.box[i]) > 635)) return []
      // An uneditable run must not prevent the rest of the file being adopted.
      try { selectRuns({ ...after, node: after.node.cloneNode(true) as Element }, match.start, match.text) }
      catch { return [] }
      return [match]
    })
  }
  for (const choice of 'choices' in edit ? edit.choices : matchingLocations()) {
    const item = lost.get(choice.id)
    if (seen.has(choice.id) || !item || !item.candidates.some(c =>
      c.paragraphId === choice.paragraphId && c.start === choice.start && c.text === choice.text))
      throw new Error('原关联或所选位置已变化，请重新比对后再恢复。')
    seen.add(choice.id)
    const { id, source, adoptedVersion, lastValue } = item.field
    bindSelection(pkg, current.paragraphs, choice, { id, source, adoptedVersion, lastValue }, true)
  }
}

/** Embedded references belong to the GLX, never to a made-up file path. The
 * document carries only the anchor and last displayed value for conflict checks. */
export function projectEmbeddedFields(pkg: OfficePackage, edit?: EmbeddedOfficeFieldEdit): EmbeddedOfficeFieldInfo {
  const current = locate(pkg)
  const { format, paragraphs, fields, fieldInfo } = current
  if (!edit) return fieldInfo
  if (edit.type === 'recover') {
    recoverFields(pkg, current, edit)
    return pkg.changed.size ? locate(pkg).fieldInfo : fieldInfo
  }
  if (edit.type === 'bindRange') {
    // Only the GLX owns the source. Pass the grid and readings alone even
    // when a caller reused an object from a standalone Office selection.
    const { type, target, rows, preview } = edit
    const range = bindRange(pkg, current, { type, target, rows, preview })
    return { ...(pkg.changed.size ? locate(pkg).fieldInfo : fieldInfo), range }
  }
  const internal = (id: string, lastValue: string) => ({ kind: 'internal' as const, id, lastValue })
  function replace(field: LocatedField, value: string) {
    if (!field.info.source && field.info.lastValue === value) return
    if (field.info.value !== value) updateValue(field.texts, value)
    for (const marker of field.markers) setMarker(marker, internal(field.info.id, value))
    pkg.write(field.part)
  }
  function detach(field: LocatedField) {
    field.markers.forEach(unlink)
    pkg.write(field.part)
  }
  if (edit.type === 'bind') {
    if (fields.some(f => f.info.id === edit.id)) throw new Error('这份文档中已有同一关联，请重新选择。')
    bindSelection(pkg, paragraphs, edit, internal(edit.id, edit.value))
  } else if (edit.type === 'externalize') {
    // In a new workspace an old relative path can point at an unrelated file.
    // Validate the entire requested set before detaching any unselected tags.
    const byId = new Map(fields.map(field => [field.info.id, field]))
    const selected = new Map<LocatedField, z.infer<typeof external>>()
    for (const [id, link] of Object.entries(edit.links)) {
      const field = byId.get(id)
      if (!field) throw new Error('文稿中找不到要取出的关联「' + id + '」，请重新核对原件。')
      if (field.info.duplicateId) throw new Error('文稿中关联标识「' + id + '」重复，无法确定要取出的位置。')
      if (field.info.source) throw new Error('「' + id + '」是外部关联，不能作为工程内部字段取出。')
      const data = external.parse({ id, lastValue: field.data.lastValue, source: link.source, adoptedVersion: link.adoptedVersion })
      if (format !== 'pptx' && isWordSource(data.source)) throw new Error('Word 文字目前只能关联到演示文稿。')
      selected.set(field, data)
    }
    for (const field of fields) {
      const data = selected.get(field)
      if (!data) { detach(field); continue }
      for (const marker of field.markers) setMarker(marker, data)
      pkg.write(field.part)
    }
  } else if (edit.type === 'convertMany') {
    const selected = fields.filter(field => Object.hasOwn(edit.values, field.info.id))
    if (!selected.length || selected.length !== Object.keys(edit.values).length)
      throw new Error('部分关联已移除，请重新读取文档。')
    const origin = selected[0].info.source
    const key = origin && officeWorkbookKey(origin)
    if (selected.some(({ info }) => info.conflict || info.source?.mode !== 'live' || isWordSource(info.source) || officeWorkbookKey(info.source) !== key))
      throw new Error('只可批量转换同一 Excel 工作簿的实时关联，请逐项核对手改、固定版本或不同文件的关联。')
    for (const field of selected) replace(field, edit.values[field.info.id])
  } else if (edit.type === 'refresh' || edit.type === 'extract') {
    for (const field of fields) {
      const { id, source, conflict } = field.info
      if (source) continue
      if (edit.type === 'extract') detach(field)
      else if (!conflict && Object.hasOwn(edit.values, id)) replace(field, edit.values[id])
    }
  } else {
    const field = fields.find(f => f.info.id === edit.id)
    if (!field) throw new Error('原关联已不存在，请重新选择。')
    if (edit.type === 'unlink') detach(field)
    else if (field.info.conflict) throw new Error('此处已手动修改，请先断开关联，保留当前文字后再关联。')
    else replace(field, edit.value)
  }
  return pkg.changed.size ? locate(pkg).fieldInfo : fieldInfo
}

function sameSource(a: OfficeFieldSource, b: OfficeFieldSource) {
  if (a.mode !== b.mode || a.path !== b.path || a.commit !== b.commit) return false
  if (!isWordSource(a)) return !isWordSource(b) && a.sheet === b.sheet && a.cell === b.cell &&
    officeWorkbookKey(a) === officeWorkbookKey(b) && a.embedded?.name === b.embedded?.name &&
    a.anchor?.sheet === b.anchor?.sheet && a.anchor?.cell === b.anchor?.cell &&
    a.anchor?.from === b.anchor?.from && a.anchor?.prefix === b.anchor?.prefix
  if (!isWordSource(b)) return false
  if (a.target.kind === 'paragraph') return b.target.kind === 'paragraph' && a.target.paraId === b.target.paraId
  if (a.target.kind === 'field') return b.target.kind === 'field' && a.target.id === b.target.id
  return b.target.kind === 'title'
}

/** A single candidate for the existing Office draft owner. Refresh values are
 * resolved by the host for explicitly addressed ids only. No source I/O here. */
export function applyOfficeFields(bytes: Uint8Array, edit: OfficeFieldEdit) {
  const pkg = new OfficePackage(bytes)
  const current = locate(pkg)
  const fields = current.fields.filter((f): f is WorkspaceField => 'source' in f.data)
  const conflicts: string[] = []
  let range: OfficeRangeCell[] | undefined
  function selectedSource(input: OfficeFieldSource) {
    const source = officeFieldSourceSchema.parse(input)
    if (isWordSource(source) && current.format !== 'pptx') throw new Error('Word 文字目前只能关联到演示文稿。')
    return source
  }
  function refresh({ info, data, texts, markers, part }: WorkspaceField, value: string | undefined, adoptedVersion?: string,
    source = data.source, cell?: OfficeExcelCell) {
    if (value !== undefined && info.conflict) { conflicts.push(info.id); value = undefined; adoptedVersion = data.adoptedVersion }
    // Address, reading and source version advance together. Updating just the
    // address on a manual override would apply the same shift twice next time.
    if (value !== undefined && cell && !isWordSource(source)) source = { ...source, sheet: cell.sheet, cell: cell.cell }
    const lastValue = value ?? data.lastValue
    if (lastValue === data.lastValue && sameSource(source, data.source)
      && (adoptedVersion === undefined || adoptedVersion === data.adoptedVersion)) return
    if (lastValue !== data.lastValue) updateValue(texts, lastValue)
    for (const marker of markers) setMarker(marker, { ...data, source, lastValue, adoptedVersion })
    pkg.write(part)
  }
  if (edit.type === 'bind') {
    const source = selectedSource(edit.source)
    bindSelection(pkg, current.paragraphs, edit, { id: randomUUID(), source, lastValue: edit.value, adoptedVersion: edit.adoptedVersion })
  } else if (edit.type === 'bindRange') {
    range = bindRange(pkg, current, edit)
  } else if (edit.type === 'recover') {
    recoverFields(pkg, current, edit)
  } else if (edit.type === 'unlink' || edit.type === 'unlinkMany') {
    const ids = new Set(edit.type === 'unlink' ? [edit.id] : edit.fieldIds)
    const selected = fields.filter(field => ids.has(field.info.id))
    if (!selected.length || selected.length !== ids.size) throw new Error('原关联已不存在，请重新选择。')
    for (const { markers, part } of selected) {
      markers.forEach(unlink)
      pkg.write(part)
    }
  } else if (edit.type === 'relocate') {
    const ids = new Set(edit.fieldIds)
    const selected = fields.filter(field => ids.has(field.info.id))
    const key = (path: string) => process.platform === 'win32' ? path.toLowerCase() : path
    if (!selected.length || selected.length !== ids.size || selected.some(({ data }) => key(data.source.path) !== key(edit.from)))
      throw new Error('所选字段或原路径已变化，请重新核对关联。')
    if (selected.some(({ data }) => data.source.mode === 'pinned')) throw new Error('固定版本保留历史路径，不能随文件移动。')
    // A move changes only the address, never the reading or its provenance.
    for (const field of selected) refresh(field, undefined, field.data.adoptedVersion,
      selectedSource({ ...field.data.source, path: edit.to }))
  } else if (edit.type === 'refresh') {
    for (const field of fields) {
      const { id } = field.info
      if (field.data.source.mode !== 'pinned' && Object.hasOwn(edit.values, id))
        refresh(field, edit.values[id], edit.adoptedVersions?.[id], field.data.source, edit.cells?.[id])
    }
  } else {
    const field = fields.find(f => f.info.id === edit.id)
    if (!field) throw new Error('原关联已不存在，请重新选择。')
    if (edit.type === 'mode') {
      const { commit: _commit, ...source } = field.data.source
      refresh(field, edit.value, edit.adoptedVersion ?? field.data.adoptedVersion, { ...source, mode: edit.mode }, edit.cell)
    } else {
      if (field.info.conflict) conflicts.push(field.info.id)
      else refresh(field, edit.value, edit.adoptedVersion, selectedSource(edit.source))
    }
  }
  const changed = pkg.changed.size > 0
  return { bytes: changed ? pkg.save() : bytes, changed, inspection: changed ? inspectOfficeFields(pkg) : workspaceInspection(current), conflicts,
    ...(range && { range }) }
}
