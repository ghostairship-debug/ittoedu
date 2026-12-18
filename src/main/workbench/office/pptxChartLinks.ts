import type { OfficeContentInspection, OfficeDiagnostic, OfficeRequest } from '../../../shared/workbench/officeFiles'
import { chartTextWriter } from './officeChartFacts'
import { children, descendants, NS, OfficePackage } from './officePackage'
import { paragraphText } from './pptxParagraphs'

type Inspection = Extract<OfficeContentInspection, { format: 'pptx' }>
type Request = OfficeRequest<'pptx', 'create' | 'edit'>
type Link = { token: string; source: string; value: string; start: number }
type Target = { slide: number; type?: string; shape?: string; shapeId?: string; paragraph?: number; run?: number; row?: number; column?: number }

const namespace = 'urn:guoling:pptx:chart-text'
const uri = '{1BD5959A-C523-4BAA-9F08-B2358C0F0407}'

function ancestor(element: Element, ns: string, name: string) {
  for (let node: Node | null = element; node?.nodeType === 1; node = node.parentNode) {
    if ((node as Element).namespaceURI === ns && (node as Element).localName === name) return node as Element
  }
}

/** Only split the run containing the requested value, preserving its formatting and links. */
function bindRun(run: Element, links: Link[]) {
  const original = children(run, NS.drawing, 't')[0].textContent ?? ''
  const emit = (text: string, link?: Link) => {
    if (!text) return
    const piece = run.cloneNode(true) as Element, doc = run.ownerDocument
    const t = children(piece, NS.drawing, 't')[0]
    t.textContent = text
    if (/^\s|\s$/.test(text)) t.setAttribute('xml:space', 'preserve')
    if (link) {
      const props = children(piece, NS.drawing, 'rPr')[0] ?? piece.insertBefore(doc.createElementNS(NS.drawing, 'a:rPr'), t)
      const list = children(props, NS.drawing, 'extLst')[0] ?? props.appendChild(doc.createElementNS(NS.drawing, 'a:extLst'))
      const ext = list.appendChild(doc.createElementNS(NS.drawing, 'a:ext'))
      ext.setAttribute('uri', uri)
      const field = ext.appendChild(doc.createElementNS(namespace, 'gl:chartText'))
      field.setAttribute('source', link.source)
      field.setAttribute('token', link.token)
      field.setAttribute('last', link.value)
    }
    run.parentNode!.insertBefore(piece, run)
  }
  let cursor = 0
  for (const link of links.sort((a, b) => a.start - b.start)) {
    emit(original.slice(cursor, link.start))
    emit(link.value, link)
    cursor = link.start + link.value.length
  }
  emit(original.slice(cursor))
  run.parentNode!.removeChild(run)
}

function textRoots(pkg: OfficePackage, part: string, target: Target) {
  const { type, shapeId, shape, paragraph, run, row, column } = target
  const objects = descendants(pkg.xml(part), NS.slide, type === 'tableCell' ? 'graphicFrame' : 'sp')
  const object = objects.find(node => {
    if (type === 'notes') return descendants(node, NS.slide, 'ph')[0]?.getAttribute('type') === 'body'
    const id = descendants(node, NS.slide, 'cNvPr')[0]
    return shapeId !== undefined ? id?.getAttribute('id') === shapeId : id?.getAttribute('name') === shape
  })
  if (!object) return []
  let body = children(object, NS.slide, 'txBody')[0]
  if (type === 'tableCell') {
    const line = descendants(object, NS.drawing, 'tr')[row!]
    const cell = line && children(line, NS.drawing, 'tc')[column!]
    body = cell && children(cell, NS.drawing, 'txBody')[0]
  }
  if (!body) return []
  const paragraphs = children(body, NS.drawing, 'p')
  if (paragraph === undefined) return paragraphs
  const p = paragraphs[paragraph]
  if (!p) return []
  return run === undefined ? [p] : children(p, NS.drawing, 'r').slice(run, run + 1)
}

// References can be on other slides or in their speaker notes.
export function inspectChartLinks(pkg: OfficePackage, inspection: Inspection) {
  const charts = inspection.slides.flatMap(slide => slide.shapes.flatMap(shape => shape.chart ?? []))
  if (!charts.length) return
  const counts = new Map<string, number>()
  for (const { part, notesPart } of inspection.slides) for (const file of [part, notesPart]) {
    if (!file) continue
    for (const field of descendants(pkg.xml(file), namespace, 'chartText')) {
      if ((field.parentNode as Element).getAttribute('uri') !== uri) continue
      const source = field.getAttribute('source') ?? ''
      const chart = source.slice(0, source.lastIndexOf('#'))
      counts.set(chart, (counts.get(chart) ?? 0) + 1)
    }
  }
  for (const chart of charts) if (counts.has(chart.part)) chart.linkedTextCount = counts.get(chart.part)
}

/** Called after a linked write. Ordinary text and chartText:true remain one-shot writes. */
export function syncChartLinks(pkg: OfficePackage, request: Request, inspection: Inspection, diagnostics: OfficeDiagnostic[]) {
  const sources = new Map<string, string>()
  for (const slide of inspection.slides) for (const { chart } of slide.shapes) if (chart) {
    for (const item of chart.series) sources.set(item.name.trim(), chart.part + '#' + item.index)
  }
  // Reuse the exact same resolver as the visible text. Its diagnostics were already
  // emitted at write time. Stale references below report their actual location.
  const write = chartTextWriter(inspection, [])
  function resolve(template: string, slide: number) {
    const links: Link[] = []
    let shift = 0
    const text = write(template.replace(/\r\n/g, '\n'), slide, (token, name, value, offset) => {
      links.push({ token, source: sources.get(name)!, value, start: offset + shift })
      shift += value.length - token.length
    })
    return { text, links }
  }
  function review(slide: number, where: string, reason: string) {
    diagnostics.push({ code: 'chart-text-review', location: 'slide ' + slide + '/' + where,
      message: '第 ' + (slide + 1) + ' 页 ' + where + ' ' + reason + '，已保留原文，请复核。' })
  }

  // Resolve all locations before splitting any runs. A batch uses the observed run indices.
  const pending = new Map<Element, Link[]>()
  function bind(target: Target, template?: string) {
    if (!template?.includes('{{')) return
    const { text, links } = resolve(template, target.slide)
    if (!links.length) return
    const slide = inspection.slides[target.slide], notes = target.type === 'notes'
    const part = notes ? slide.notesPart : slide.part
    const cell = target.type === 'tableCell' ? ' [' + target.row + ',' + target.column + ']' : ''
    const where = notes ? '讲者备注' : (target.shape ?? 'shape ' + target.shapeId) + cell
    const roots = part ? textRoots(pkg, part, target) : []
    const shown = roots.map(paragraphText).join('\n')
    const phrase = target.type === 'replacePhrase'
    const start = phrase ? shown.indexOf(text) : 0
    if (!part || (phrase ? start < 0 || start !== shown.lastIndexOf(text) : shown !== text)) {
      review(target.slide, where, '无法唯一定位 ' + links.map(link => link.token).join('、'))
      return
    }
    let offset = -1, linked = 0
    for (const root of roots) {
      offset++
      for (const node of descendants(root, NS.drawing, '*')) {
        if (node.localName === 'br') { offset++; continue }
        if (node.localName !== 't') continue
        const run = node.parentNode as Element, end = offset + (node.textContent?.length ?? 0)
        if (run.localName === 'r') {
          const local = links.filter(link => link.start + start >= offset && link.start + start + link.value.length <= end)
          if (!phrase || local.length) {
            // Explicit new bindings supersede old ones only within this selection.
            for (const marker of descendants(run, namespace, 'chartText')) {
              const ext = marker.parentNode as Element
              if (ext.getAttribute('uri') === uri) { ext.parentNode!.removeChild(ext); pkg.write(part) }
            }
            if (!phrase) pending.delete(run)
            if (local.length) {
              // A later phrase can rebind the same visible number. Keep one copy
              // of the text, with the final binding, and retain neighboring links.
              const add = local.map(link => ({ ...link, start: link.start + start - offset }))
              const previous = pending.get(run)?.filter(old => !add.some(next =>
                next.start < old.start + old.value.length && old.start < next.start + next.value.length))
              pending.set(run, [...(previous ?? []), ...add])
              linked += local.length
              pkg.write(part)
            }
          }
        }
        offset = end
      }
    }
    if (linked < links.length) review(target.slide, where, '引用跨越文字格式或自动域，未建立完整关联')
  }

  const edited = new Set<string>()
  if (request.operation === 'create') {
    request.slides.forEach((page, slide) => {
      bind({ slide, shape: 'title' }, page.title)
      bind({ slide, shape: 'body' }, page.body?.join('\n'))
      bind({ slide, type: 'notes' }, page.notes)
      page.table?.rows.forEach((cells, row) => cells.forEach((text, column) =>
        bind({ slide, type: 'tableCell', shape: 'evidence-table', row, column }, text)))
      page.highlights?.forEach(({ value, label }, i) => {
        bind({ slide, shape: 'highlight-' + (i + 1) }, value)
        bind({ slide, shape: 'label-' + (i + 1) }, label)
      })
      page.labels?.forEach(({ text }, i) => bind({ slide, shape: 'annotation-' + (i + 1) }, text))
    })
  } else {
    for (const edit of request.edits) {
      // Recalculating the embedded workbook can change other series on this same chart.
      if (edit.type === 'chartValue' || edit.type === 'chartRefresh') edited.add(edit.chartPart)
      else if ('text' in edit) bind(edit, edit.text)
      else if (edit.type === 'replacePhrase') bind(edit, edit.to)
    }
  }
  for (const [run, links] of pending) bindRun(run, links)
  if (!edited.size) return

  for (const { index, part, notesPart } of inspection.slides) for (const file of [part, notesPart]) {
    if (!file) continue
    for (const field of descendants(pkg.xml(file), namespace, 'chartText')) {
      const source = field.getAttribute('source') ?? '', token = field.getAttribute('token') ?? ''
      if (!edited.has(source.slice(0, source.lastIndexOf('#')))) continue
      const run = ancestor(field, NS.drawing, 'r'), shape = ancestor(field, NS.slide, 'sp') ?? ancestor(field, NS.slide, 'graphicFrame')
      if (!run || !shape || (field.parentNode as Element).getAttribute('uri') !== uri) continue
      const id = descendants(shape, NS.slide, 'cNvPr')[0]
      let where = file === notesPart ? '讲者备注' : 'shape ' + id?.getAttribute('id') + ' ' + id?.getAttribute('name')
      const cell = ancestor(run, NS.drawing, 'tc'), row = cell && ancestor(cell, NS.drawing, 'tr')
      if (cell && row) where += ' [' + descendants(shape, NS.drawing, 'tr').indexOf(row) + ',' + children(row, NS.drawing, 'tc').indexOf(cell) + ']'
      const t = children(run, NS.drawing, 't')[0], last = field.getAttribute('last')
      const next = resolve(token, index).links[0]
      if (!next || next.source !== source || next.token !== token) {
        review(index, where, token + ' 的数据来源已变化或不可用')
      } else if (!t || t.textContent !== last) {
        review(index, where, token + ' 已被改写，当前图表值为 ' + next.value)
      } else if (next.value !== last) {
        t.textContent = next.value
        field.setAttribute('last', next.value)
        pkg.write(file)
      }
    }
  }
}
