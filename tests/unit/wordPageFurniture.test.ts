// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { strToU8 } from 'fflate'
import { XMLSerializer } from '@xmldom/xmldom'
import { EditorState, TextSelection } from 'prosemirror-state'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { sectionElements } from '../../src/main/workbench/office/docxLinksAndPages'
import { applyWordCopiedFormat, copyWordFormat } from '../../src/renderer/documentFiles/office/wordFormatClipboard'
import { toWordEditorDocument, wordParagraphs } from '../../src/renderer/documentFiles/office/wordEditorModel'
import type { DocxAdvancedEdit } from '../../src/shared/workbench/docxAdvancedEditing'

const serializer = new XMLSerializer()
function inspect(bytes: Uint8Array) { const result = inspectOfficeContent(bytes, 'docx'); if (result.format !== 'docx') throw new Error('Expected Word'); return result }
const story = (bytes: Uint8Array, section: number, kind: 'header' | 'footer' = 'header') => inspect(bytes).sections![section].stories!.find(story => story.kind === kind && story.variant === 'default')!
const edit = (bytes: Uint8Array, ...edits: DocxAdvancedEdit[]) => applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits })
const sectionsOf = (pkg: OfficePackage) => sectionElements(descendants(pkg.xml(pkg.main()), NS.word, 'body')[0])
const headerXml = `<w:hdr xmlns:w="${NS.word}" xmlns:probe="urn:word-page-test"><w:p probe:keep="paragraph"><w:pPr><w:jc w:val="center"/><probe:setting keep="true"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Original header</w:t></w:r></w:p></w:hdr>`
const footerXml = `<w:ftr xmlns:w="${NS.word}"><w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:t xml:space="preserve">Footer </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE  \\* MERGEFORMAT </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:rPr><w:noProof/></w:rPr><w:t>7</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`
async function fixture(stories = true, explicitLast = false) {
  const original = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: ['First section', 'Second section', 'Third section'].map(text => ({ type: 'paragraph' as const, text })) })
  const pkg = new OfficePackage(original.bytes), xml = pkg.xml(pkg.main()), body = descendants(xml, NS.word, 'body')[0], end = children(body, NS.word, 'sectPr')[0]
  for (const paragraph of children(body, NS.word, 'p').slice(0, 2)) {
    let properties = children(paragraph, NS.word, 'pPr')[0]
    if (!properties) { properties = xml.createElementNS(NS.word, 'w:pPr'); paragraph.insertBefore(properties, paragraph.firstChild) }
    properties.appendChild(end.cloneNode(true))
  }
  const sections = sectionsOf(pkg), marker = xml.createElementNS('urn:word-page-test', 'probe:section'); marker.setAttribute('keep', 'yes'); sections[1].appendChild(marker)
  if (stories) {
    const rels = pkg.xml('word/_rels/document.xml.rels'), types = pkg.xml('[Content_Types].xml')
    for (const [kind, source] of [['header', headerXml], ['footer', footerXml]]) {
      const part = `word/${kind}-probe.xml`, id = `rId${kind}Probe`
      pkg.setBinary(part, strToU8(source))
      const relation = rels.createElementNS(NS.relationship, 'Relationship'); relation.setAttribute('Id', id); relation.setAttribute('Type', `${NS.officeRelationship}/${kind}`); relation.setAttribute('Target', `${kind}-probe.xml`); rels.documentElement.appendChild(relation)
      const type = types.createElementNS(types.documentElement.namespaceURI!, 'Override'); type.setAttribute('PartName', '/' + part); type.setAttribute('ContentType', `application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml`); types.documentElement.appendChild(type)
      for (const section of explicitLast ? [sections[0], sections[2]] : [sections[0]]) { const ref = xml.createElementNS(NS.word, `w:${kind}Reference`); ref.setAttributeNS(NS.word, 'w:type', 'default'); ref.setAttributeNS(NS.officeRelationship, 'r:id', id); section.insertBefore(ref, section.firstChild) }
    }
    pkg.write('word/_rels/document.xml.rels'); pkg.write('[Content_Types].xml')
  }
  pkg.setBinary('customXml/opaque.bin', Uint8Array.from([9, 0, 255])); pkg.write(pkg.main()); return pkg.save()
}
function referencePart(pkg: OfficePackage, section: number, kind = 'header') {
  const ref = children(sectionsOf(pkg)[section], NS.word, `${kind}Reference`).find(ref => ref.getAttributeNS(NS.word, 'type') === 'default')!
  return pkg.relationships(pkg.main()).get(ref.getAttributeNS(NS.officeRelationship, 'id')!)!
}

describe('Word section stories, columns and copied format', () => {
  it.each([false, true])('isolates the first section and preserves inherited or explicitly shared later stories: %s', async explicitLast => {
    const bytes = await fixture(true, explicitLast), before = new OfficePackage(bytes)
    const originalRelations = descendants(before.xml('word/_rels/document.xml.rels'), NS.relationship, 'Relationship').map(node => serializer.serializeToString(node))
    expect([0, 1, 2].map(index => story(bytes, index).text)).toEqual(['Original header', 'Original header', 'Original header'])
    const result = await edit(bytes, { type: 'sectionStory', section: 0, kind: 'header', variant: 'default', text: 'Updated header' })
    expect([0, 1, 2].map(index => story(result.bytes, index).text)).toEqual(['Updated header', 'Original header', 'Original header'])
    const after = new OfficePackage(result.bytes), part = referencePart(after, 0)
    expect(part).not.toBe('word/header-probe.xml'); expect(referencePart(after, 1)).toBe('word/header-probe.xml')
    expect(after.parts['word/header-probe.xml']).toEqual(before.parts['word/header-probe.xml']); expect(after.parts['word/footer-probe.xml']).toEqual(before.parts['word/footer-probe.xml'])
    expect(after.parts['customXml/opaque.bin']).toEqual(before.parts['customXml/opaque.bin'])
    expect(descendants(after.xml('word/_rels/document.xml.rels'), NS.relationship, 'Relationship').slice(0, originalRelations.length).map(node => serializer.serializeToString(node))).toEqual(originalRelations)
    expect(descendants(after.xml(part), 'urn:word-page-test', 'setting')[0].getAttribute('keep')).toBe('true')
    expect(descendants(after.xml(part), NS.word, 'p')[0].getAttributeNS('urn:word-page-test', 'keep')).toBe('paragraph')
  })

  it('edits an inherited middle story while earlier and following sections keep their effective contents', async () => {
    const bytes = await fixture(), result = await edit(bytes, { type: 'sectionStory', section: 1, kind: 'header', variant: 'default', text: 'Middle only' })
    expect(story(bytes, 1).inherited).toBe(true)
    expect([0, 1, 2].map(index => story(result.bytes, index).text)).toEqual(['Original header', 'Middle only', 'Original header'])
    const pkg = new OfficePackage(result.bytes)
    expect(referencePart(pkg, 0)).toBe('word/header-probe.xml'); expect(referencePart(pkg, 2)).toBe('word/header-probe.xml')
  })

  it('keeps subsequent sections empty when creating the first section header from an absent story', async () => {
    const bytes = await fixture(false), result = await edit(bytes, { type: 'sectionStory', section: 0, kind: 'header', variant: 'default', text: 'New first header' })
    expect([0, 1, 2].map(index => story(result.bytes, index).text)).toEqual(['New first header', '', ''])
    const pkg = new OfficePackage(result.bytes)
    expect(referencePart(pkg, 0)).not.toBe(referencePart(pkg, 1)); expect(story(result.bytes, 1).pageNumber).toBe(false)
  })

  it('keeps a native complex PAGE field unchanged while text changes and uses a native field for page-number insertion', async () => {
    const bytes = await fixture(), before = new OfficePackage(bytes), paragraph = descendants(before.xml('word/footer-probe.xml'), NS.word, 'p')[0]
    const originalField = children(paragraph, NS.word, 'r').slice(1).map(node => serializer.serializeToString(node))
    expect(story(bytes, 0, 'footer')).toMatchObject({ text: 'Footer ', pageNumber: true, editable: true })
    const changed = await edit(bytes, { type: 'sectionStory', section: 0, kind: 'footer', variant: 'default', text: 'Revised footer ' })
    const after = new OfficePackage(changed.bytes), newParagraph = descendants(after.xml(referencePart(after, 0, 'footer')), NS.word, 'p')[0]
    expect(children(newParagraph, NS.word, 'r').slice(1).map(node => serializer.serializeToString(node))).toEqual(originalField)
    expect(story(changed.bytes, 1, 'footer').text).toBe('Footer ')
    const added = await edit(changed.bytes, { type: 'sectionStory', section: 1, kind: 'header', variant: 'default', pageNumber: true })
    const addedPkg = new OfficePackage(added.bytes), field = descendants(addedPkg.xml(referencePart(addedPkg, 1)), NS.word, 'fldSimple')[0]
    expect(field.getAttributeNS(NS.word, 'instr')?.trim()).toBe('PAGE'); expect(story(added.bytes, 1).pageNumber).toBe(true); expect(story(added.bytes, 2).pageNumber).toBe(false)
    const removed = await edit(added.bytes, { type: 'sectionStory', section: 1, kind: 'header', variant: 'default', pageNumber: false })
    expect(story(removed.bytes, 1).pageNumber).toBe(false); expect(story(removed.bytes, 1).text).toBe('Original header')
  })

  it('preserves complex stories and inactive first/even variants instead of rebuilding their content', async () => {
    const pkg = new OfficePackage(await fixture()), xml = pkg.xml('word/header-probe.xml'), paragraph = descendants(xml, NS.word, 'p')[0]
    const run = xml.createElementNS(NS.word, 'w:r'); run.appendChild(xml.createElementNS(NS.word, 'w:drawing')); paragraph.appendChild(run); pkg.write('word/header-probe.xml')
    const bytes = pkg.save(), copy = Uint8Array.from(bytes)
    expect(story(bytes, 0)).toMatchObject({ editable: false, present: true })
    await expect(edit(bytes, { type: 'sectionStory', section: 0, kind: 'header', variant: 'default', text: 'Do not replace' })).rejects.toThrow('原结构已保留')
    await expect(edit(bytes, { type: 'sectionStory', section: 0, kind: 'footer', variant: 'first', text: 'Do not enable' })).rejects.toThrow('未启用首页不同')
    expect(bytes).toEqual(copy)
  })

  it('writes native equal-width columns for one section and retains other section and unknown properties', async () => {
    const bytes = await fixture(), before = new OfficePackage(bytes), originalSections = sectionsOf(before).map(node => serializer.serializeToString(node))
    const result = await edit(bytes, { type: 'sectionColumns', section: 1, count: 3, space: 8, separator: true })
    expect(inspect(result.bytes).sections![1].columns).toMatchObject({ count: 3, space: 8.01, separator: true, editable: true })
    const after = new OfficePackage(result.bytes), sections = sectionsOf(after)
    expect(serializer.serializeToString(sections[0])).toBe(originalSections[0]); expect(serializer.serializeToString(sections[2])).toBe(originalSections[2])
    expect(descendants(sections[1], 'urn:word-page-test', 'section')[0].getAttribute('keep')).toBe('yes')
    const cols = children(sections[1], NS.word, 'cols')[0]; expect(cols.getAttributeNS(NS.word, 'space')).toBe('454')
    cols.setAttributeNS(NS.word, 'w:equalWidth', '0'); const column = cols.ownerDocument.createElementNS(NS.word, 'w:col'); column.setAttributeNS(NS.word, 'w:w', '2500'); cols.appendChild(column); after.write(after.main())
    const custom = after.save(); expect(inspect(custom).sections![1].columns?.editable).toBe(false)
    await expect(edit(custom, { type: 'sectionColumns', section: 1, count: 2 })).rejects.toThrow('自定义栏宽')
  })

  it('copies supported text and paragraph formats in one request while preserving text and hyperlink identity', async () => {
    const created = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: 'Source' }, { type: 'paragraph', text: 'Target text' }] })
    const source = await applyOfficeContent(created.bytes, { format: 'docx', operation: 'edit', edits: [
      { type: 'textStyle', index: 0, from: 0, to: 6, style: { bold: true, fontFamily: '宋体', fontSize: 16, color: '336699' } },
      { type: 'paragraphStyle', index: 0, style: { alignment: 'center', lineSpacing: 1.5, indentLeft: 12 } },
      { type: 'hyperlink', index: 1, from: 0, to: 6, url: 'https://example.com/kept' },
    ] })
    let state = EditorState.create({ doc: toWordEditorDocument(inspect(source.bytes)) }), paragraphs = wordParagraphs(state.doc)
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, paragraphs[0].from, paragraphs[0].to)))
    const copied = copyWordFormat(state)!
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, paragraphs[1].from, paragraphs[1].from + 6)))
    const edits = applyWordCopiedFormat(state, copied)
    expect(edits.every(edit => ['textStyle', 'paragraphStyle'].includes(edit.type))).toBe(true)
    const changed = await applyOfficeContent(source.bytes, { format: 'docx', operation: 'edit', edits }), result = inspect(changed.bytes)
    expect(result.paragraphs.map(paragraph => paragraph.text)).toEqual(['Source', 'Target text'])
    expect(result.paragraphs[1].style).toMatchObject({ alignment: 'center', lineSpacing: 1.5, indentLeft: 12 })
    expect(result.paragraphs[1].runs!.find(run => run.text === 'Target')).toMatchObject({ hyperlink: 'https://example.com/kept', style: { bold: true, fontFamily: '宋体', fontSize: 16, color: '336699' } })
    expect(result.paragraphs[1].runs!.find(run => run.text === ' text')?.style.fontSize).toBeUndefined()
  })
})
