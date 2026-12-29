import path from 'node:path'
import { strToU8 } from 'fflate'
import type { DocxComment, OfficeRequest } from '../../../shared/workbench/officeFiles'
import { children, descendants, NS, type OfficePackage, textOf } from './officePackage'
import { docxEditError } from './docxEditErrors'
import { inlinePosition } from './docxImages'

type CommentEdit = Extract<OfficeRequest<'docx', 'edit'>['edits'][number], { type: 'addComment' | 'updateComment' | 'deleteComment' }>
const idOf = (node: Element) => node.getAttributeNS(NS.word, 'id') ?? ''
const element = (doc: Document, name: string) => doc.createElementNS(NS.word, 'w:' + name)
const markers = ['commentRangeStart', 'commentRangeEnd', 'commentReference'] as const

/** Word resolves this part by relationship, even when its filename is nonstandard. */
function commentsPart(pkg: OfficePackage, create = false) {
  const main = pkg.main(), dir = path.posix.dirname(main)
  const relPath = path.posix.join(dir, '_rels', path.posix.basename(main) + '.rels')
  if (!pkg.parts[relPath]) {
    if (!create) return
    pkg.setBinary(relPath, strToU8(`<Relationships xmlns="${NS.relationship}"/>`))
  }
  const rels = pkg.xml(relPath), links = descendants(rels, NS.relationship, 'Relationship')
  const link = links.find(node => node.getAttribute('Type')?.endsWith('/comments'))
  if (link) return pkg.relationships(main).get(link.getAttribute('Id') ?? '')
  if (!create) return
  let part = path.posix.join(dir, 'comments.xml'), n = 1
  while (pkg.parts[part]) part = path.posix.join(dir, `comments${n++}.xml`)
  let id = 1
  while (links.some(node => node.getAttribute('Id') === 'rId' + id)) id++
  const relation = rels.createElementNS(NS.relationship, 'Relationship')
  relation.setAttribute('Id', 'rId' + id)
  relation.setAttribute('Type', NS.officeRelationship + '/comments')
  relation.setAttribute('Target', path.posix.basename(part))
  rels.documentElement.appendChild(relation)
  pkg.write(relPath)
  const types = pkg.xml('[Content_Types].xml'), type = types.createElementNS(types.documentElement.namespaceURI!, 'Override')
  type.setAttribute('PartName', '/' + part)
  type.setAttribute('ContentType', 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml')
  types.documentElement.appendChild(type)
  pkg.write('[Content_Types].xml')
  pkg.setBinary(part, strToU8(`<w:comments xmlns:w="${NS.word}"/>`))
  return part
}

function commentText(comment: Element) {
  return descendants(comment, NS.word, 'p').map(p => descendants(p, NS.word, '*').map(node =>
    node.localName === 't' ? node.textContent : node.localName === 'br' ? '\n' : node.localName === 'tab' ? '\t' : '').join('')).join('\n')
}

export function readDocxComments(pkg: OfficePackage, body: Element, paragraphs: Element[]): DocxComment[] {
  const part = commentsPart(pkg)
  if (!part || !pkg.parts[part]) return []
  const comments = children(pkg.xml(part).documentElement, NS.word, 'comment')
  const indexes = new Map(paragraphs.map((p, i) => [p, i]))
  const points = markers.map(name => {
    const positions = new Map<string, { index: number; offset: number }>()
    for (const marker of descendants(body, NS.word, name)) {
      let parent = marker.parentNode as Element | null
      while (parent && !indexes.has(parent)) parent = parent.parentNode as Element | null
      if (parent) positions.set(idOf(marker), { index: indexes.get(parent)!, offset: inlinePosition(parent, marker).offset })
    }
    return positions
  })
  return comments.map(comment => {
    const id = idOf(comment), date = comment.getAttributeNS(NS.word, 'date')
    const start = points[0].get(id) ?? points[1].get(id) ?? points[2].get(id), end = points[1].get(id) ?? start
    return { id, author: comment.getAttributeNS(NS.word, 'author') ?? '', text: commentText(comment), ...(date && { date }),
      ...(start && end && { index: start.index, from: start.offset, to: end.offset,
        ...(start.index !== end.index && { endIndex: end.index }) }) }
  })
}

function writeText(comment: Element, text: string) {
  const doc = comment.ownerDocument
  const paragraphs = children(comment, NS.word, 'p')
  // Keep the native paragraph identity, including any author and thread metadata.
  const paragraph = paragraphs.at(-1) ?? comment.appendChild(element(doc, 'p'))
  for (const other of paragraphs.slice(0, -1)) comment.removeChild(other)
  for (const child of children(paragraph, NS.word, '*')) if (child.localName !== 'pPr') paragraph.removeChild(child)
  const annotation = paragraph.appendChild(element(doc, 'r'))
  annotation.appendChild(element(doc, 'annotationRef'))
  const run = paragraph.appendChild(element(doc, 'r'))
  for (const [index, line] of text.split(/\r\n?|\n/).entries()) {
    if (index) run.appendChild(element(doc, 'br'))
    const t = run.appendChild(element(doc, 't'))
    t.setAttribute('xml:space', 'preserve')
    t.textContent = line
  }
}

/** Run edges have already been split by the normal Word text editor. */
function anchor(paragraph: Element, id: string, from: number, to: number) {
  const doc = paragraph.ownerDocument
  let offset = 0, first: Element | undefined, last: Element | undefined
  for (const run of descendants(paragraph, NS.word, 'r')) {
    const length = textOf(run, NS.word).length
    if (length && offset === from) first = run
    offset += length
    if (length && offset === to) last = run
  }
  if (from !== to && (!first || !last)) throw docxEditError('未能定位批注文字，请重新选择。')
  const [start, end, reference] = markers.map(name => {
    const node = element(doc, name)
    node.setAttributeNS(NS.word, 'w:id', id)
    return node
  })
  const run = element(doc, 'r')
  run.appendChild(reference)
  const parent = last?.parentNode ?? paragraph
  const next = last?.nextSibling ?? null
  ;(first?.parentNode ?? paragraph).insertBefore(start, first ?? null)
  parent.insertBefore(end, next)
  parent.insertBefore(run, next)
}

export function editDocxComment(pkg: OfficePackage, body: Element, paragraphs: Element[], edit: CommentEdit) {
  const part = commentsPart(pkg, edit.type === 'addComment')
  if (!part || !pkg.parts[part]) throw docxEditError('未找到这份文档的批注，请重新读取原件。')
  const doc = pkg.xml(part), comments = children(doc.documentElement, NS.word, 'comment')
  if (edit.type === 'addComment') {
    const ids = new Set([...comments, ...markers.flatMap(name => descendants(body, NS.word, name))].map(idOf))
    let id = 0
    while (ids.has(String(id))) id++
    const node = doc.documentElement.appendChild(element(doc, 'comment'))
    node.setAttributeNS(NS.word, 'w:id', String(id))
    node.setAttributeNS(NS.word, 'w:author', edit.author ?? '果铃')
    node.setAttributeNS(NS.word, 'w:date', new Date().toISOString())
    writeText(node, edit.text)
    const paragraph = paragraphs[edit.index]
    anchor(paragraph, String(id), edit.from ?? 0, edit.to ?? textOf(paragraph, NS.word).length)
  } else {
    const matching = comments.filter(comment => idOf(comment) === edit.id)
    if (matching.length !== 1) throw docxEditError('无法唯一定位该批注，请重新读取原件。')
    if (edit.type === 'updateComment') writeText(matching[0], edit.text)
    else {
      doc.documentElement.removeChild(matching[0])
      for (const name of markers) for (const marker of descendants(body, NS.word, name)) {
        if (idOf(marker) !== edit.id) continue
        const parent = marker.parentNode as Element
        parent.removeChild(marker)
        if (name === 'commentReference' && parent.localName === 'r' &&
          Array.from(parent.childNodes).every(node => node.nodeType !== 1 || (node as Element).localName === 'rPr'))
          parent.parentNode?.removeChild(parent)
      }
    }
  }
  pkg.write(part)
}
