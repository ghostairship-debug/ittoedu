import { docxEditError } from './docxEditErrors'
import path from 'node:path'
import { strToU8 } from 'fflate'
import { XMLSerializer } from '@xmldom/xmldom'
import type { DocxAdvancedEdit, DocxSectionColumns, DocxSectionStory } from '../../../shared/workbench/docxAdvancedEditing'
import { children, descendants, NS, OfficePackage, textOf } from './officePackage'
import { readDocxSections, sectionElements } from './docxLinksAndPages'

type StoryKind = DocxSectionStory['kind']
type StoryVariant = DocxSectionStory['variant']
type ResolvedStory = { part: string; id: string; inherited: boolean }
const xmlns = 'http://www.w3.org/2000/xmlns/'
const enabled = (node?: Element) => !!node && !['0', 'false', 'off'].includes(node.getAttributeNS(NS.word, 'val') ?? '')
const relationsPath = (part: string) => path.posix.join(path.posix.dirname(part), '_rels', path.posix.basename(part) + '.rels')
const pageCode = (value: string) => /^\s*PAGE(?:\s+\\\*\s+MERGEFORMAT)?\s*$/i.test(value)
const storyNotice = '此页眉页脚包含多段、绘图、范围标记或复杂域，原结构已保留；请使用 AI 专业操作或原软件修改。'
function basicChildren(node: Element, allowed: string[]) {
  return Array.from(node.childNodes).every(child => child.nodeType === 3 ? !child.textContent?.trim()
    : child.nodeType === 1 && (child as Element).namespaceURI === NS.word && allowed.includes((child as Element).localName))
}
function explicitReference(section: Element, kind: StoryKind, variant: StoryVariant) {
  const refs = children(section, NS.word, kind + 'Reference')
  if (refs.some(ref => !['default', 'first', 'even'].includes(ref.getAttributeNS(NS.word, 'type') ?? ''))) throw docxEditError('页眉页脚引用类型无法可靠识别，原结构已保留。')
  const matches = refs.filter(ref => ref.getAttributeNS(NS.word, 'type') === variant)
  if (matches.length > 1) throw docxEditError('同一节包含重复页眉页脚引用，原结构已保留。')
  return matches[0]
}
function resolveStory(pkg: OfficePackage, sections: Element[], index: number, kind: StoryKind, variant: StoryVariant): ResolvedStory | undefined {
  for (let previous = index; previous >= 0; previous--) {
    const reference = explicitReference(sections[previous], kind, variant)
    if (!reference) continue
    const id = reference.getAttributeNS(NS.officeRelationship, 'id') ?? '', relPart = relationsPath(pkg.main())
    const relation = pkg.parts[relPart] && descendants(pkg.xml(relPart), NS.relationship, 'Relationship').find(node => node.getAttribute('Id') === id)
    const part = pkg.relationships(pkg.main()).get(id)
    if (!relation || !relation.getAttribute('Type')?.endsWith('/' + kind) || !part || !pkg.parts[part]) throw docxEditError('页眉页脚关联部件不可用，原引用已保留。')
    const root = pkg.xml(part).documentElement
    if (root.namespaceURI !== NS.word || root.localName !== (kind === 'header' ? 'hdr' : 'ftr')) throw docxEditError('页眉页脚部件类型不匹配，原引用已保留。')
    return { part, id, inherited: previous !== index }
  }
  return undefined
}
function evenHeaders(pkg: OfficePackage) {
  const relPart = relationsPath(pkg.main())
  if (!pkg.parts[relPart]) return false
  const relation = descendants(pkg.xml(relPart), NS.relationship, 'Relationship').find(node => node.getAttribute('Type')?.endsWith('/settings'))
  const part = relation && pkg.relationships(pkg.main()).get(relation.getAttribute('Id') ?? '')
  return !!part && !!pkg.parts[part] && enabled(descendants(pkg.xml(part), NS.word, 'evenAndOddHeaders')[0])
}

/** A basic story is one paragraph of text, optionally followed by one PAGE field.
 * Existing properties and the complete PAGE field are retained while text changes. */
function basicStory(root: Element) {
  if (!basicChildren(root, ['p']) || children(root, NS.word, 'p').length !== 1) throw docxEditError(storyNotice)
  const paragraph = children(root, NS.word, 'p')[0]
  if (!basicChildren(paragraph, ['pPr', 'r', 'fldSimple']) || children(paragraph, NS.word, 'pPr').length > 1) throw docxEditError(storyNotice)
  const texts: Element[] = [], fieldNodes: Element[] = []
  let phase: 'none' | 'instruction' | 'result' | 'done' = 'none', instruction = ''
  for (const child of children(paragraph, NS.word, '*')) {
    if (child.localName === 'pPr') continue
    if (child.localName === 'fldSimple') {
      if (phase !== 'none' || !pageCode(child.getAttributeNS(NS.word, 'instr') ?? '') || !basicChildren(child, ['r']) || children(child, NS.word, 'r').some(run => !basicChildren(run, ['rPr', 't']))) throw docxEditError(storyNotice)
      fieldNodes.push(child); phase = 'done'; continue
    }
    if (!basicChildren(child, ['rPr', 't', 'instrText', 'fldChar'])) throw docxEditError(storyNotice)
    const content = children(child, NS.word, '*').filter(node => node.localName !== 'rPr'), field = content.find(node => node.localName === 'fldChar')
    if (field) {
      if (content.length !== 1 || !basicChildren(field, [])) throw docxEditError(storyNotice)
      const type = field.getAttributeNS(NS.word, 'fldCharType')
      if (type === 'begin' && phase === 'none') phase = 'instruction'
      else if (type === 'separate' && phase === 'instruction' && pageCode(instruction)) phase = 'result'
      else if (type === 'end' && (phase === 'result' || phase === 'instruction') && pageCode(instruction)) phase = 'done'
      else throw docxEditError(storyNotice)
      fieldNodes.push(child); continue
    }
    if (phase === 'instruction') {
      if (content.some(node => node.localName !== 'instrText')) throw docxEditError(storyNotice)
      instruction += content.map(node => node.textContent ?? '').join(''); fieldNodes.push(child)
    } else if (phase === 'result') {
      if (content.some(node => node.localName !== 't')) throw docxEditError(storyNotice)
      fieldNodes.push(child)
    } else {
      if (content.some(node => node.localName !== 't') || phase === 'done' && content.some(node => node.textContent)) throw docxEditError(storyNotice)
      if (phase === 'none') texts.push(...content)
    }
  }
  if (phase === 'instruction' || phase === 'result') throw docxEditError(storyNotice)
  return { paragraph, texts, fieldNodes, text: texts.map(node => node.textContent ?? '').join(''), pageNumber: fieldNodes.length > 0 }
}

function readColumns(section: Element): DocxSectionColumns {
  const node = children(section, NS.word, 'cols')[0]
  const count = Number(node?.getAttributeNS(NS.word, 'num') || 1), space = Math.round(Number(node?.getAttributeNS(NS.word, 'space') || 720) * 25.4 / 1440 * 100) / 100
  const editable = !node || basicChildren(node, []) && !['0', 'false', 'off'].includes(node.getAttributeNS(NS.word, 'equalWidth') ?? '') &&
    Array.from(node.attributes).every(attr => attr.namespaceURI === xmlns || attr.namespaceURI === NS.word && ['num', 'space', 'sep', 'equalWidth'].includes(attr.localName)) && Number.isInteger(count) && count >= 1 && count <= 45 && Number.isFinite(space) && space >= 0
  return { count, space, separator: ['1', 'true', 'on'].includes(node?.getAttributeNS(NS.word, 'sep') ?? ''), editable,
    ...(!editable ? { message: '原件采用自定义栏宽或扩展分栏设置，当前保留其布局；请通过 AI 专业操作或原软件调整。' } : {}) }
}
export function readDocxPageFurniture(pkg: OfficePackage, body: Element) {
  const sections = sectionElements(body), even = evenHeaders(pkg)
  return sections.map((section, index) => ({ columns: readColumns(section), stories: (['header', 'footer'] as const).flatMap(kind => (['default', 'first', 'even'] as const).map(variant => {
    const active = variant === 'default' || (variant === 'first' ? enabled(children(section, NS.word, 'titlePg')[0]) : even)
    try {
      const source = resolveStory(pkg, sections, index, kind, variant), parsed = source ? basicStory(pkg.xml(source.part).documentElement) : undefined
      return { kind, variant, active, present: !!source, inherited: source?.inherited ?? false, editable: active,
        text: parsed?.text ?? '', pageNumber: parsed?.pageNumber ?? false,
        ...(!active ? { message: variant === 'first' ? '本节未启用首页不同，当前保留该设置。' : '原件未启用奇偶页不同，当前保留该设置。' } : {}) } satisfies DocxSectionStory
    } catch (error) {
      let text = ''
      try { const source = resolveStory(pkg, sections, index, kind, variant); if (source) text = textOf(pkg.xml(source.part), NS.word).slice(0, 3000) } catch { /* Keep broken references untouched. */ }
      return { kind, variant, active, present: true, inherited: false, editable: false, text, pageNumber: false, message: error instanceof Error ? error.message : storyNotice } satisfies DocxSectionStory
    }
  })) }))
}

function setReference(section: Element, kind: StoryKind, variant: StoryVariant, id: string) {
  let reference = explicitReference(section, kind, variant)
  if (!reference) {
    reference = section.ownerDocument.createElementNS(NS.word, `w:${kind}Reference`); reference.setAttributeNS(NS.word, 'w:type', variant)
    section.insertBefore(reference, children(section, NS.word, '*').find(child => kind === 'header' ? child.localName !== 'headerReference' : !['headerReference', 'footerReference'].includes(child.localName)) ?? null)
  }
  reference.setAttributeNS(NS.officeRelationship, 'r:id', id)
}
function cloneStory(pkg: OfficePackage, kind: StoryKind, source?: ResolvedStory) {
  const main = pkg.main(), directory = path.posix.dirname(source?.part ?? main)
  let number = 1, part: string
  do { part = path.posix.join(directory, `${kind}-guoling-${number++}.xml`) } while (pkg.parts[part])
  const xml = source ? new XMLSerializer().serializeToString(pkg.xml(source.part)) : `<w:${kind === 'header' ? 'hdr' : 'ftr'} xmlns:w="${NS.word}"><w:p/></w:${kind === 'header' ? 'hdr' : 'ftr'}>`
  pkg.setBinary(part, strToU8(xml))
  if (source && pkg.parts[relationsPath(source.part)]) pkg.setBinary(relationsPath(part), pkg.parts[relationsPath(source.part)])
  const relPart = relationsPath(main)
  if (!pkg.parts[relPart]) pkg.setBinary(relPart, strToU8(`<Relationships xmlns="${NS.relationship}"/>`))
  const rels = pkg.xml(relPart), ids = new Set(descendants(rels, NS.relationship, 'Relationship').map(node => node.getAttribute('Id')))
  let ordinal = 1; while (ids.has(`rIdStory${ordinal}`)) ordinal++
  const id = `rIdStory${ordinal}`, relation = rels.createElementNS(NS.relationship, 'Relationship')
  relation.setAttribute('Id', id); relation.setAttribute('Type', `${NS.officeRelationship}/${kind}`); relation.setAttribute('Target', path.posix.relative(path.posix.dirname(main), part)); rels.documentElement.appendChild(relation); pkg.write(relPart)
  const types = pkg.xml('[Content_Types].xml'), entry = types.createElementNS(types.documentElement.namespaceURI!, 'Override')
  entry.setAttribute('PartName', '/' + part); entry.setAttribute('ContentType', `application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml`); types.documentElement.appendChild(entry); pkg.write('[Content_Types].xml')
  return { part, id, inherited: false }
}
function replaceStoryText(parsed: ReturnType<typeof basicStory>, value: string) {
  if (parsed.text === value) return
  const setText = (node: Element, text: string) => { node.textContent = text; node.setAttribute('xml:space', 'preserve') }
  if (!parsed.texts.length) {
    const xml = parsed.paragraph.ownerDocument, run = xml.createElementNS(NS.word, 'w:r'), text = xml.createElementNS(NS.word, 'w:t')
    setText(text, value); run.appendChild(text); parsed.paragraph.insertBefore(run, parsed.fieldNodes[0] ?? null); return
  }
  let start = 0, suffix = 0
  while (start < parsed.text.length && start < value.length && parsed.text[start] === value[start]) start++
  while (suffix < parsed.text.length - start && suffix < value.length - start && parsed.text[parsed.text.length - suffix - 1] === value[value.length - suffix - 1]) suffix++
  const end = parsed.text.length - suffix, replacement = value.slice(start, value.length - suffix)
  let offset = 0, inserted = false
  parsed.texts.forEach((node, index) => {
    const original = node.textContent ?? '', finish = offset + original.length
    if (finish > start && offset < end || start === end && !inserted && (finish > start || index === parsed.texts.length - 1)) {
      setText(node, original.slice(0, Math.max(0, start - offset)) + (inserted ? '' : replacement) + original.slice(Math.max(0, end - offset))); inserted = true
    }
    offset = finish
  })
}
export function applyDocxSectionStory(pkg: OfficePackage, body: Element, edit: Extract<DocxAdvancedEdit, { type: 'sectionStory' }>) {
  const sections = sectionElements(body), section = sections[edit.section]
  if (!section) throw docxEditError('页面节不存在，请刷新后重试。')
  const inspection = readDocxPageFurniture(pkg, body)[edit.section].stories.find(story => story.kind === edit.kind && story.variant === edit.variant)!
  if (!inspection.editable) throw docxEditError(inspection.message ?? storyNotice)
  if ((edit.text === undefined || edit.text === inspection.text) && (edit.pageNumber === undefined || edit.pageNumber === inspection.pageNumber)) return
  const source = resolveStory(pkg, sections, edit.section, edit.kind, edit.variant)
  // Isolate this section. The first following linked section must keep its old
  // effective story, including the formerly absent/empty story case.
  const following = sections[edit.section + 1]
  if (following && !explicitReference(following, edit.kind, edit.variant)) {
    const old = source ?? cloneStory(pkg, edit.kind)
    setReference(following, edit.kind, edit.variant, old.id)
  }
  const next = cloneStory(pkg, edit.kind, source), parsed = basicStory(pkg.xml(next.part).documentElement)
  if (edit.text !== undefined) replaceStoryText(parsed, edit.text)
  if (edit.pageNumber === false) for (const node of parsed.fieldNodes) node.parentNode!.removeChild(node)
  if (edit.pageNumber === true && !parsed.pageNumber) {
    const xml = parsed.paragraph.ownerDocument, field = xml.createElementNS(NS.word, 'w:fldSimple'), run = xml.createElementNS(NS.word, 'w:r'), text = xml.createElementNS(NS.word, 'w:t')
    field.setAttributeNS(NS.word, 'w:instr', ' PAGE '); field.setAttributeNS(NS.word, 'w:dirty', 'true'); text.textContent = '1'; run.appendChild(text); field.appendChild(run); parsed.paragraph.appendChild(field)
  }
  pkg.write(next.part); setReference(section, edit.kind, edit.variant, next.id)
}
export function applyDocxSectionColumns(body: Element, edit: Extract<DocxAdvancedEdit, { type: 'sectionColumns' }>) {
  const section = sectionElements(body)[edit.section]
  if (!section) throw docxEditError('页面节不存在，请刷新后重试。')
  const current = readColumns(section)
  if (!current.editable) throw docxEditError(current.message ?? '此节包含尚不可安全调整的栏布局，原布局已保留。')
  const page = readDocxSections(body)[edit.section], gap = edit.space ?? current.space
  if (gap * (edit.count - 1) >= page.width - page.margins.left - page.margins.right) throw docxEditError('栏间距总和必须小于正文宽度。')
  let cols = children(section, NS.word, 'cols')[0]
  if (!cols) {
    cols = body.ownerDocument.createElementNS(NS.word, 'w:cols')
    section.insertBefore(cols, children(section, NS.word, '*').find(node => ['formProt', 'vAlign', 'noEndnote', 'titlePg', 'textDirection', 'bidi', 'rtlGutter', 'docGrid', 'printerSettings', 'sectPrChange'].includes(node.localName)) ?? null)
  }
  for (const [key, value] of Object.entries({ num: String(edit.count), space: String(Math.round(gap * 1440 / 25.4)), equalWidth: '1', sep: (edit.separator ?? current.separator) ? '1' : '0' })) cols.setAttributeNS(NS.word, `w:${key}`, value)
}
