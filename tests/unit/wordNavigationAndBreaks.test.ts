// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { strToU8 } from 'fflate'
import { XMLSerializer } from '@xmldom/xmldom'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { sectionElements } from '../../src/main/workbench/office/docxLinksAndPages'
import { toWordEditorDocument } from '../../src/renderer/documentFiles/office/wordEditorModel'
import { currentWordOutlineEntry, wordDocumentOutline } from '../../src/renderer/documentFiles/office/wordDocumentOutline'

const inspect = (bytes: Uint8Array) => { const result = inspectOfficeContent(bytes, 'docx'); if (result.format !== 'docx') throw new Error('Expected Word'); return result }
const bodyOf = (pkg: OfficePackage) => descendants(pkg.xml(pkg.main()), NS.word, 'body')[0]
const properties = (paragraph: Element) => { let value = children(paragraph, NS.word, 'pPr')[0]; if (!value) { value = paragraph.ownerDocument.createElementNS(NS.word, 'w:pPr'); paragraph.insertBefore(value, paragraph.firstChild) }; return value }
const property = (parent: Element, name: string, value: string) => { let node = children(parent, NS.word, name)[0]; if (!node) { node = parent.ownerDocument.createElementNS(NS.word, `w:${name}`); parent.appendChild(node) }; node.setAttributeNS(NS.word, 'w:val', value); return node }
async function fixture() {
  const created = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: ['Alpha😀omega', 'Next paragraph', 'Tail'].map(text => ({ type: 'paragraph' as const, text })) })
  const formatted = await applyOfficeContent(created.bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'textStyle', index: 0, from: 0, to: 5, style: { bold: true, fontFamily: '宋体' } }, { type: 'sectionStory', section: 0, kind: 'header', variant: 'default', text: 'Shared header' }] })
  const pkg = new OfficePackage(formatted.bytes), section = sectionElements(bodyOf(pkg))[0]
  property(section, 'type', 'oddPage')
  let numbering = children(section, NS.word, 'pgNumType')[0]
  if (!numbering) { numbering = section.ownerDocument.createElementNS(NS.word, 'w:pgNumType'); section.appendChild(numbering) }
  numbering.setAttributeNS(NS.word, 'w:start', '7'); numbering.setAttributeNS(NS.word, 'w:fmt', 'decimal')
  descendants(bodyOf(pkg), NS.word, 'p')[0].setAttributeNS('http://schemas.microsoft.com/office/word/2010/wordml', 'w14:paraId', '12ABCDEF')
  pkg.setBinary('customXml/keep.bin', Uint8Array.of(8, 0, 255)); pkg.write(pkg.main()); return pkg.save()
}

describe('Word native outline and safe caret breaks', () => {
  it('navigates headings applied by the ribbon when the built-in style has no explicit outline level', async () => {
    const created = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
      { type: 'paragraph', text: '校园读书节' }, { type: 'paragraph', text: '活动安排', heading: 'heading2' },
    ] })
    const edited = await applyOfficeContent(created.bytes, { format: 'docx', operation: 'edit', edits: [
      { type: 'paragraphStyle', index: 0, style: { heading: 'Heading1' } },
    ] })
    const reopened = new OfficePackage(edited.bytes)
    expect(wordDocumentOutline(toWordEditorDocument(inspect(edited.bytes)))).toEqual([
      { index: 0, level: 0, text: '校园读书节' }, { index: 1, level: 1, text: '活动安排' },
    ])
    property(properties(descendants(bodyOf(reopened), NS.word, 'p')[0]), 'outlineLvl', '9')
    reopened.write(reopened.main())
    expect(inspect(reopened.save()).outline).toEqual([{ index: 1, level: 1 }])
  })

  it('reads localized outline inheritance, direct overrides and cycles without rewriting source style IDs', async () => {
    const created = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: ['自定义三级标题', '普通覆盖段', '循环样式段', '缺值大纲', '一级标题'].map(text => ({ type: 'paragraph' as const, text })) })
    const pkg = new OfficePackage(created.bytes), paragraphs = descendants(bodyOf(pkg), NS.word, 'p')
    pkg.setBinary('word/styles.xml', strToU8(`<w:styles xmlns:w="${NS.word}"><w:style w:type="paragraph" w:default="1" w:styleId="a"><w:name w:val="正文"/></w:style><w:style w:type="paragraph" w:styleId="原三级"><w:pPr><w:outlineLvl w:val="2"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="派生标题"><w:basedOn w:val="原三级"/></w:style><w:style w:type="paragraph" w:styleId="循环甲"><w:basedOn w:val="循环乙"/></w:style><w:style w:type="paragraph" w:styleId="循环乙"><w:basedOn w:val="循环甲"/></w:style></w:styles>`))
    property(properties(paragraphs[0]), 'pStyle', '派生标题'); property(properties(paragraphs[1]), 'pStyle', '派生标题'); property(properties(paragraphs[1]), 'outlineLvl', '9')
    property(properties(paragraphs[2]), 'pStyle', '循环甲')
    properties(paragraphs[3]).appendChild(pkg.xml(pkg.main()).createElementNS(NS.word, 'w:outlineLvl'))
    property(properties(paragraphs[4]), 'outlineLvl', '0'); pkg.write(pkg.main())
    const bytes = pkg.save(), result = inspect(bytes)
    expect(result.outline).toEqual([{ index: 0, level: 2 }, { index: 4, level: 0 }]); expect(result.paragraphs[0].style?.heading).toBeUndefined()
    const outline = wordDocumentOutline(toWordEditorDocument(result))
    expect(outline).toEqual([{ index: 0, level: 2, text: '自定义三级标题' }, { index: 4, level: 0, text: '一级标题' }]); expect(currentWordOutlineEntry(outline, 3)).toBe(0)
    const changed = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraph', index: 0, text: '已更新的自定义标题' }] })
    const after = new OfficePackage(changed.bytes)
    expect(after.parts['word/styles.xml']).toEqual(new OfficePackage(bytes).parts['word/styles.xml'])
    expect(children(properties(descendants(bodyOf(after), NS.word, 'p')[0]), NS.word, 'pStyle')[0].getAttributeNS(NS.word, 'val')).toBe('派生标题')
    expect(inspect(changed.bytes).outline).toEqual(result.outline)
  })

  it('splits at the caret for a new page while keeping the section and complete Unicode/run properties', async () => {
    const bytes = await fixture(), before = new OfficePackage(bytes), serializer = new XMLSerializer(), section = serializer.serializeToString(sectionElements(bodyOf(before))[0])
    const changed = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'insertBreak', index: 0, offset: 7, kind: 'page' }] })
    const result = inspect(changed.bytes), after = new OfficePackage(changed.bytes)
    expect(result.paragraphs.map(paragraph => paragraph.text)).toEqual(['Alpha😀', 'omega', 'Next paragraph', 'Tail'])
    expect(result.paragraphs[1].style?.pageBreakBefore).toBe(true); expect(result.paragraphs[0].runs!.find(run => run.text === 'Alpha')?.style).toMatchObject({ bold: true, fontFamily: '宋体' })
    expect(serializer.serializeToString(sectionElements(bodyOf(after))[0])).toBe(section)
    const paragraphs = descendants(bodyOf(after), NS.word, 'p')
    expect(paragraphs[0].getAttributeNS('http://schemas.microsoft.com/office/word/2010/wordml', 'paraId')).toBe('12ABCDEF')
    expect(paragraphs[1].hasAttributeNS('http://schemas.microsoft.com/office/word/2010/wordml', 'paraId')).toBe(false)
    for (const part of Object.keys(before.parts).filter(part => part !== before.main())) expect(after.parts[part]).toEqual(before.parts[part])
  })

  it.each(['nextPage', 'continuous'] as const)('starts the suffix section as %s, preserves the prefix start type, and keeps future story edits isolated', async kind => {
    const bytes = await fixture(), before = new OfficePackage(bytes), original = sectionElements(bodyOf(before))[0]
    const changed = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'insertBreak', index: 0, offset: 7, kind }] })
    const result = inspect(changed.bytes), after = new OfficePackage(changed.bytes), sections = sectionElements(bodyOf(after))
    expect(result.paragraphs.map(paragraph => paragraph.text)).toEqual(['Alpha😀', 'omega', 'Next paragraph', 'Tail'])
    expect(result.sections).toHaveLength(2); expect(result.sections![0]).toMatchObject({ startType: 'oddPage', startParagraph: 0, endParagraph: 0 }); expect(result.sections![1]).toMatchObject({ startType: kind, startParagraph: 1, endParagraph: 3 })
    expect(new XMLSerializer().serializeToString(sections[0])).toBe(new XMLSerializer().serializeToString(original))
    expect(children(sections[0], NS.word, 'pgNumType')[0].getAttributeNS(NS.word, 'start')).toBe('7'); expect(children(sections[1], NS.word, 'pgNumType')[0].hasAttributeNS(NS.word, 'start')).toBe(false)
    expect(result.sections!.every(section => section.stories!.find(story => story.kind === 'header' && story.variant === 'default')?.text === 'Shared header')).toBe(true)
    expect(toWordEditorDocument(result).firstChild!.attrs.sectionBreakAfter).toBe(kind)
    for (const part of Object.keys(before.parts).filter(part => part !== before.main())) expect(after.parts[part]).toEqual(before.parts[part])
    const headerEdit = await applyOfficeContent(changed.bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'sectionStory', section: 1, kind: 'header', variant: 'default', text: 'Only new section' }] })
    expect(inspect(headerEdit.bytes).sections!.map(section => section.stories!.find(story => story.kind === 'header' && story.variant === 'default')!.text)).toEqual(['Shared header', 'Only new section'])
  })

  it('refuses unknown section settings and protected paragraph boundaries without changing source bytes', async () => {
    const bytes = await fixture(), pkg = new OfficePackage(bytes), xml = pkg.xml(pkg.main()), section = sectionElements(bodyOf(pkg))[0]
    section.appendChild(xml.createElementNS('urn:unmapped-section', 'probe:setting')); pkg.write(pkg.main()); const unknown = pkg.save(), copy = Uint8Array.from(unknown)
    await expect(applyOfficeContent(unknown, { format: 'docx', operation: 'edit', edits: [{ type: 'insertBreak', index: 0, offset: 7, kind: 'continuous' }] })).rejects.toThrow('原结构已保留')
    await expect(applyOfficeContent(unknown, { format: 'docx', operation: 'edit', edits: [{ type: 'insertBreak', index: 0, offset: 7, kind: 'continuous' }] })).rejects.toMatchObject({ name: 'UserFacingError', title: '无法插入分页或分节' })
    expect(unknown).toEqual(copy)
    const marker = xml.createElementNS(NS.word, 'w:bookmarkStart'); marker.setAttributeNS(NS.word, 'w:id', '9'); descendants(bodyOf(pkg), NS.word, 'p')[0].appendChild(marker); pkg.write(pkg.main())
    await expect(applyOfficeContent(pkg.save(), { format: 'docx', operation: 'edit', edits: [{ type: 'insertBreak', index: 0, offset: 7, kind: 'page' }] })).rejects.toThrow('范围标记')
    await expect(applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'insertBreak', index: 0, offset: 6, kind: 'page' }] })).rejects.toThrow('完整字符')
  })
})
