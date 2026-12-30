// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { wordSources } from '../../src/shared/workbench/wordSources'

function inspect(bytes: Uint8Array) {
  const result = inspectOfficeContent(bytes, 'docx')
  if (result.format !== 'docx') throw new Error('Expected Word')
  return result
}

describe('Plain Word text edits with line breaks', () => {
  it.each([
    { oldText: 'Answer | ', remaining: 'second' },
    { oldText: ' | Answer', remaining: 'first' },
  ])('preserves the unselected $remaining jump when removing a matching label by range', async ({ oldText, remaining }) => {
    const created = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
      { type: 'paragraph', text: 'Answer | Answer' },
    ] })
    const linked = await applyOfficeContent(created.bytes, { format: 'docx', operation: 'edit', edits: [
      { type: 'hyperlink', index: 0, from: 0, to: 6, url: 'https://example.org/first' },
      { type: 'hyperlink', index: 0, from: 9, to: 15, url: 'https://example.org/second' },
    ] })
    const saved = await applyOfficeContent(linked.bytes, { format: 'docx', operation: 'edit', edits: [
      { type: 'replaceText', oldText, text: '' },
    ] })
    expect(inspect(saved.bytes).paragraphs[0].runs?.filter(run => run.text))
      .toMatchObject([{ text: 'Answer', hyperlink: 'https://example.org/' + remaining }])
  })

  it('does not reattach a deleted link to a label formed by adjacent text', async () => {
    const { bytes } = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
      { type: 'paragraph', text: '课前｜前测｜测验' },
    ] })
    const saved = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [
      { type: 'hyperlink', index: 0, from: 3, to: 5, url: 'https://example.org/pretest' },
      { type: 'replaceText', oldText: '｜前测｜', text: '' },
    ] })
    expect(inspect(saved.bytes).paragraphs[0].text).toBe('课前测验')
    const reopened = new OfficePackage(saved.bytes)
    expect(descendants(reopened.xml(reopened.main()), NS.word, 'hyperlink')).toHaveLength(0)
  })

  it.each(['paragraph', 'replaceText'] as const)('keeps inline links when rewriting both sides via %s', async type => {
    const created = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
      { type: 'paragraph', text: 'See Reading now' },
      { type: 'paragraph', text: 'Reading | Practice' },
    ] })
    const pkg = new OfficePackage(created.bytes), doc = pkg.xml(pkg.main())
    const menu = descendants(doc, NS.word, 'p')[1]
    const start = doc.createElementNS(NS.word, 'w:bookmarkStart'), end = doc.createElementNS(NS.word, 'w:bookmarkEnd')
    start.setAttributeNS(NS.word, 'w:name', 'Menu'); start.setAttributeNS(NS.word, 'w:id', '3')
    end.setAttributeNS(NS.word, 'w:id', '3')
    menu.insertBefore(start, descendants(menu, NS.word, 'r')[0]); menu.appendChild(end)
    pkg.write(pkg.main())
    const url = 'https://example.org/read', other = 'https://example.org/practice'
    const saved = await applyOfficeContent(pkg.save(), { format: 'docx', operation: 'edit', edits: [
      { type: 'hyperlink', index: 0, from: 4, to: 11, url },
      { type: 'hyperlink', index: 1, from: 0, to: 7, url },
      { type: 'hyperlink', index: 1, from: 10, to: 18, url: other },
      type === 'paragraph' ? { type, index: 0, text: 'Try Reading soon' } : { type, oldText: 'See Reading now', text: 'Try Reading soon' },
      type === 'paragraph' ? { type, index: 1, text: 'Try Practice and Reading' } : { type, oldText: 'Reading | Practice', text: 'Try Practice and Reading' },
    ] })
    const { paragraphs } = inspect(saved.bytes)
    expect(paragraphs.map(p => p.text)).toEqual(['Try Reading soon', 'Try Practice and Reading'])
    expect(paragraphs.map(p => p.runs?.filter(r => r.hyperlink).map(r => [r.text, r.hyperlink])))
      .toEqual([[['Reading', url]], [['Practice', other], ['Reading', url]]])
    const reopened = new OfficePackage(saved.bytes)
    const markers = descendants(reopened.xml(reopened.main()), NS.word, '*')
      .filter(n => ['hyperlink', 'bookmarkStart', 'bookmarkEnd'].includes(n.localName))
    expect(markers.map(n => n.localName)).toEqual(['hyperlink', 'bookmarkStart', 'hyperlink', 'hyperlink', 'bookmarkEnd'])
  })

  it('keeps paragraph references unique after Enter and a paste spanning two original paragraphs', async () => {
    const original = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
      { type: 'paragraph', text: '周五出发' }, { type: 'paragraph', text: '东门集合' },
    ] })
    const pkg = new OfficePackage(original.bytes), xml = pkg.xml(pkg.main())
    const word14 = 'http://schemas.microsoft.com/office/word/2010/wordml'
    descendants(xml, NS.word, 'p').forEach((p, index) => {
      p.setAttributeNS(word14, 'w14:paraId', '11AB345' + index)
      p.setAttributeNS(word14, 'w14:textId', '22AB345' + index)
    })
    pkg.write(pkg.main())
    const split = await applyOfficeContent(pkg.save(), { format: 'docx', operation: 'edit', edits: [{
      type: 'replaceRange', start: { paragraph: 0, offset: 2 }, end: { paragraph: 0, offset: 2 },
      paragraphs: [{ runs: [] }, { runs: [] }],
    }] })
    const first = { kind: 'paragraph' as const, paraId: '11AB3450' }
    expect(wordSources(inspect(split.bytes)).value(first)).toBe('周五')

    const pasted = await applyOfficeContent(split.bytes, { format: 'docx', operation: 'edit', edits: [{
      type: 'replaceRange', start: { paragraph: 0, offset: 2 }, end: { paragraph: 2, offset: 2 },
      paragraphs: [{ runs: [] }, { runs: [{ text: '上午' }] }, { runs: [{ text: '南门' }] }],
    }] })
    const reopened = inspect(pasted.bytes), sources = wordSources(reopened)
    expect(reopened.paragraphs.map(p => p.text)).toEqual(['周五', '上午', '南门集合'])
    expect(sources.value(first)).toBe('周五')
    expect(sources.value({ kind: 'paragraph', paraId: '11AB3451' })).toBe('南门集合')
    const saved = new OfficePackage(pasted.bytes)
    expect(descendants(saved.xml(saved.main()), NS.word, 'p')[1].hasAttributeNS(word14, 'textId')).toBe(false)
  })

  it('keeps later paragraph addresses, original styles and one leading page break when adding answer lines', async () => {
    const original = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
      { type: 'paragraph', pageBreakBefore: true, alignment: 'center', runs: [
        { text: '甲', bold: true }, { text: '乙', italic: true }, { text: '丙', color: '228811' },
      ] },
      { type: 'paragraph', text: '手改保留' },
      { type: 'paragraph', text: '____' },
    ] })
    const pkg = new OfficePackage(original.bytes), xml = pkg.xml(pkg.main())
    const word14 = 'http://schemas.microsoft.com/office/word/2010/wordml'
    descendants(xml, NS.word, 'p')[0].setAttributeNS(word14, 'w14:paraId', '11AB3456')
    pkg.write(pkg.main())
    const result = await applyOfficeContent(pkg.save(), { format: 'docx', operation: 'edit', edits: [
      { type: 'paragraph', index: 0, text: '甲\r\n乙\n丙' },
      { type: 'paragraph', index: 2, text: '\n____\n\n____' },
    ] })
    const { paragraphs } = inspect(result.bytes)
    expect(paragraphs.map(p => p.text)).toEqual(['甲', '乙', '丙', '手改保留', '', '____', '', '____'])
    expect(paragraphs.slice(0, 3).map(p => p.style)).toMatchObject([
      { alignment: 'center', bold: true, pageBreakBefore: true }, { alignment: 'center', italic: true }, { color: '228811' },
    ])
    const saved = new OfficePackage(result.bytes), body = saved.xml(saved.main())
    expect(descendants(body, NS.word, 'pageBreakBefore')).toHaveLength(1)
    expect(descendants(body, NS.word, 'p').filter(p => p.hasAttributeNS(word14, 'paraId'))).toHaveLength(1)
  })

  it('supports unique text, new paragraphs and single-paragraph table cells, keeping blank lines editable', async () => {
    const created = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
      { type: 'paragraph', text: '前😀后' }, { type: 'table', rows: [['一', '同伴']] },
    ] })
    const result = await applyOfficeContent(created.bytes, { format: 'docx', operation: 'edit', edits: [
      { type: 'replaceText', oldText: '😀', text: '😁\r\n答' },
      { type: 'insertParagraph', after: 1, text: '三\n四' },
      { type: 'tableCell', table: 0, row: 0, column: 0, text: '一\n\n二\n' },
    ] })
    expect(inspect(result.bytes).paragraphs.map(p => p.text)).toEqual(['前😁', '答后', '三', '四', '一', '', '二', '', '同伴'])
    const changed = await applyOfficeContent(result.bytes, { format: 'docx', operation: 'edit', edits: [
      { type: 'paragraph', index: 5, text: '补记' },
    ] })
    expect(inspect(changed.bytes).tables[0]).toEqual([['一\n补记\n二\n', '同伴']])
    await expect(applyOfficeContent(result.bytes, { format: 'docx', operation: 'edit', edits: [
      { type: 'tableCell', table: 0, row: 0, column: 0, text: '整格覆盖' },
    ] })).rejects.toThrow('多个段落')
  })

  it('suggests spacing instead of splitting a linked paragraph or duplicating its relationship', async () => {
    const created = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '参考' }] })
    const linked = await applyOfficeContent(created.bytes, { format: 'docx', operation: 'edit', edits: [
      { type: 'hyperlink', index: 0, from: 0, to: 2, url: 'https://example.com' },
    ] })
    await expect(applyOfficeContent(linked.bytes, { format: 'docx', operation: 'edit', edits: [
      { type: 'paragraph', index: 0, text: '参考\n' },
    ] })).rejects.toThrow('spaceAfter')
    expect(inspect(linked.bytes).paragraphs[0].runs?.[0].hyperlink).toBe('https://example.com')
  })
})
