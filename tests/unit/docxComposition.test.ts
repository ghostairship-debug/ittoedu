// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { officeCreateContentSchema } from '../../src/shared/workbench/officeFiles'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'

async function create(content: unknown) {
  const request = officeCreateContentSchema.parse(content)
  return (await applyOfficeContent(undefined, { ...request, operation: 'create' })).bytes
}
function read(bytes: Uint8Array) {
  const result = inspectOfficeContent(bytes, 'docx')
  if (result.format !== 'docx') throw new Error('Expected Word')
  return result
}

describe('Native print layout at Word creation', () => {
  it('uses native Word styles for title paragraphs and numbered heading blocks', async () => {
    const result = read(await create({ format: 'docx', blocks: [
      { type: 'paragraph', style: 'Title', text: '招生简章' },
      { type: 'heading', level: 1, runs: [{ text: '报名时间' }] },
      { type: 'paragraph', text: '周五截止' },
      { type: 'paragraph', heading: 'heading2', style: 'Title', text: '报名方式' },
    ] }))
    expect(result.paragraphs.map(p => [p.text, p.style?.heading])).toEqual([
      ['招生简章', 'Title'], ['报名时间', 'Heading1'], ['周五截止', undefined], ['报名方式', 'Heading2'],
    ])
    expect(officeCreateContentSchema.safeParse({ format: 'docx', blocks: [
      { type: 'heading', level: 4, text: '超出支持的层级' },
    ] }).success).toBe(false)
  })

  it('separates a table from its summary and budgets that gap only where the text adjoins it', async () => {
    const table = { type: 'table', rows: Array.from({ length: 12 }, () => ['编号', '']) }
    const total = { type: 'paragraph', runs: [{ text: '合计', bold: true }, { text: ' 12 项' }] }
    const fit = async (blocks: unknown[]) => read(await create({ format: 'docx', page: { fitOnePage: true }, blocks }))
    const summary = await fit([table, total])
    expect(summary.paragraphs.at(-1)?.style?.spaceBefore).toBe(6)
    const introduction = await fit([total, table])
    const height = (doc: typeof summary) => doc.body!.find(b => b.type === 'table')!.minRowHeightsMm![0]!
    expect(height(summary)).toBeLessThan(height(introduction))

    const separated = read(await create({ format: 'docx', page: {}, blocks: [
      table, { type: 'paragraph', text: '\n\n备注' },
      table, { type: 'paragraph', text: '新页', pageBreakBefore: true },
    ] }))
    expect(separated.paragraphs.slice(24, 27).map(p => p.text)).toEqual(['', '', '备注'])
    expect(separated.paragraphs.every(p => !p.style?.spaceBefore)).toBe(true)
    expect(separated.paragraphs.at(-1)?.style?.pageBreakBefore).toBe(true)
  })

  it('turns plain and styled line breaks into independently editable paragraphs, preserving blanks, indentation and block boundaries', async () => {
    const bytes = await create({ format: 'docx', page: {}, blocks: [
      { type: 'paragraph', text: ' 石屏   松亭\n   │\r\n 入口\r', fontSize: 10, alignment: 'center', spaceAfter: 6 },
      { type: 'paragraph', pageBreakBefore: true, writingLines: 1, runs: [
        { text: '路线\r', bold: true }, { text: '\n鹿坡\n\n入口', italic: true }, { text: ' 结束', color: '228811' },
      ] },
    ] })
    const result = read(bytes)
    expect(result.paragraphs.slice(0, 8).map(p => p.text)).toEqual([' 石屏   松亭', '   │', ' 入口', '', '路线', '鹿坡', '', '入口 结束'])
    expect(result.paragraphs[1].style).toMatchObject({ fontSize: 10, alignment: 'center', spaceAfter: 0 })
    expect(result.paragraphs[3].style?.spaceAfter).toBe(6)
    expect(result.paragraphs[4].style).toMatchObject({ bold: true, pageBreakBefore: true })
    expect(result.paragraphs[5].style?.pageBreakBefore).toBeUndefined()
    expect(result.paragraphs[7].runs).toMatchObject([{ text: '入口', style: { italic: true } }, { text: ' 结束', style: { color: '228811' } }])
    expect(result.tables).toEqual([[['']]])
    const edited = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraph', index: 5, text: '石屏' }] })
    expect(read(edited.bytes).paragraphs[5]).toMatchObject({ text: '石屏', style: { italic: true } })
  })

  it('adds writing lines only on request and keeps them editable independently of the question and following table', async () => {
    const bytes = await create({ format: 'docx', page: {}, blocks: [
      { type: 'paragraph', text: '姓名：____', writingLines: 0 },
      { type: 'paragraph', text: '哪片叶子有锯齿？', writingLines: 2 },
      { type: 'table', rows: [['观察日期', '天气']] },
    ] })
    const result = read(bytes), lines = result.body![2]
    if (lines.type !== 'table') throw new Error('Expected native answer rows')
    expect(result.paragraphs[0].text).toBe('姓名：____')
    expect(result.paragraphs[1].text).toBe('哪片叶子有锯齿？')
    expect(result.tables).toEqual([[[''], ['']], [['观察日期', '天气']]])
    for (const row of lines.cellProperties!) {
      expect(row[0].height).toBeCloseTo(14, 1)
      expect(row[0]).toMatchObject({ heightRule: 'atLeast', borders: { bottom: { style: 'single' }, left: { style: 'none' } } })
    }
    const edited = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [
      { type: 'tableCell', table: lines.index, row: 0, column: 0, text: '第一片叶缘有细小的锯齿。' },
      { type: 'tableRowHeight', table: lines.index, row: 1, minHeightMm: 24 },
    ] })
    const reopened = read(edited.bytes)
    expect(reopened.tables).toEqual([[['第一片叶缘有细小的锯齿。'], ['']], [['观察日期', '天气']]])
    const area = reopened.body![2]
    if (area.type !== 'table') throw new Error('Expected edited rows')
    expect(area.minRowHeightsMm![1]).toBeCloseTo(24, 1)
  })

  it('shares the available page height across blank records and writing lines without changing names or explicit sizing', async () => {
    const blocks = [
      { type: 'paragraph', text: '姓名：________', fontSize: 10 },
      { type: 'table', minRowHeightsMm: [9, 0], paddingMm: 1, rows: [
        ['日期', '记录'], ['例', ''], ...Array.from({ length: 7 }, (_, i) => [String(i), { text: '' }]),
      ] },
      { type: 'paragraph', runs: [{ text: '____' }, { text: '____' }] },
      { type: 'paragraph', text: '结论', writingLines: 2 },
    ]
    const render = async (page: object) => read(await create({ format: 'docx', page, blocks }))
    const plain = await render({})
    const fitted = await render({ fitOnePage: true })
    expect(fitted.tables).toEqual(plain.tables)
    expect(fitted.paragraphs.map(p => p.text)).toEqual(plain.paragraphs.map(p => p.text))
    expect(fitted.paragraphs[0]).toEqual(plain.paragraphs[0])
    expect(fitted.paragraphs.find(p => p.text === '________')?.style?.spaceBefore).toBeGreaterThan(0)
    const rows = (doc: typeof fitted) => doc.body!.filter(b => b.type === 'table').map(t => t.minRowHeightsMm!)
    const [records, lines] = rows(fitted)
    expect(records.slice(0, 2)).toEqual(rows(plain)[0].slice(0, 2))
    expect(records[2]).toBeGreaterThan(14)
    expect([...records.slice(2), ...lines]).toEqual(Array(9).fill(records[2]))
    const landscape = await render({ fitOnePage: true, orientation: 'landscape' })
    expect(rows(landscape)[0][2]).toBeLessThan(records[2]!)
    expect(rows(landscape)[1][0]).toBeGreaterThanOrEqual(14)
  })

  it('allows overflow when explicit minima exceed one page and never shortens a requested writing line', async () => {
    const blocks = [
      { type: 'table', rows: [['甲', ''], ['乙', '']], minRowHeightsMm: [135, 135] },
      { type: 'paragraph', text: '说明', writingLines: 2 },
      { type: 'paragraph', text: '________' },
    ]
    const fitted = read(await create({ format: 'docx', page: { fitOnePage: true }, blocks }))
    const plain = read(await create({ format: 'docx', page: {}, blocks }))
    expect(fitted.body).toEqual(plain.body)
    expect(fitted.paragraphs).toEqual(plain.paragraphs)
  })

  it('keeps equal columns editable, with a single shared cutting edge and space for longer answers', async () => {
    const bytes = await create({ format: 'docx', page: {}, blocks: [{
      type: 'table', borders: 'columns', paddingMm: 3, minRowHeightsMm: [0, 28],
      rows: [
        [{ text: '甲\n\n先问', bold: true, fontSize: 16, alignment: 'center', fill: '000000', color: 'FFFFFF' }, '乙'],
        ['记录', ''],
      ],
    }] })
    const result = read(bytes), table = result.body![0]
    if (table.type !== 'table') throw new Error('Expected table')
    expect(result.sections![0].margins.left).toBeCloseTo(12, 1)
    expect(table.columnSizing?.editable).toBe(true)
    for (const width of table.columnSizing!.widths) expect(width).toBeCloseTo(93, 1)
    expect(table.cellProperties![0][0]).toMatchObject({
      fill: '000000', borders: { right: { style: 'dashed' }, bottom: { style: 'none' }, left: { style: 'none' } },
    })
    expect(table.cellProperties![1][1]).toMatchObject({ heightRule: 'atLeast', borders: { left: { style: 'dashed' } } })
    expect(table.cellProperties![1][1].height).toBeCloseTo(28, 1)
    expect(result.paragraphs[0].style).toMatchObject({ alignment: 'center', fontSize: 16, bold: true, color: 'FFFFFF' })
    const edited = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [
      { type: 'paragraph', index: table.rows[0][0][2], text: '先问对方个位上可能是几' },
      { type: 'tableColumnWidths', table: 0, widths: [90, 96] },
    ] })
    const reopened = read(edited.bytes)
    expect(reopened.tables[0]).toEqual([['甲\n\n先问对方个位上可能是几', '乙'], ['记录', '']])
    expect(reopened.body![0]).toMatchObject({ columnSizing: { editable: true } })
    expect(reopened.paragraphs[2].runs![0].style).toMatchObject({ fontSize: 16, color: 'FFFFFF' })
  })

  it('uses black native heading styles, optional run overrides and the actual landscape text width', async () => {
    const bytes = await create({ format: 'docx', page: { orientation: 'landscape', marginMm: 15, fontSize: 12 }, blocks: [
      { type: 'paragraph', heading: 'heading1', text: '巡鸟记录' },
      { type: 'paragraph', fontSize: 11, spaceAfter: 3, lineSpacing: 1.25, runs: [{ text: '观察' }, { text: '方向', fontSize: 14, color: '225511' }] },
      { type: 'table', columnWeights: [1, 2], rows: [['方向', '声音']] },
    ] })
    const result = read(bytes), table = result.body![2]
    if (table.type !== 'table') throw new Error('Expected table')
    expect(result.sections![0].orientation).toBe('landscape')
    expect(table.columnSizing!.widths[0]).toBeCloseTo(89, 1)
    expect(table.columnSizing!.widths[1]).toBeCloseTo(178, 1)
    expect(result.paragraphs[0].style).toMatchObject({ heading: 'Heading1', keepNext: true })
    expect(result.paragraphs[1].style).toMatchObject({ spaceAfter: 3, lineSpacing: 1.25 })
    expect(result.paragraphs[1].runs).toMatchObject([{ style: { fontSize: 11 } }, { style: { fontSize: 14, color: '225511' } }])
    const styles = new OfficePackage(bytes).xml('word/styles.xml')
    const heading = descendants(styles, NS.word, 'style').find(node => node.getAttributeNS(NS.word, 'styleId') === 'Heading1')!
    expect(descendants(heading, NS.word, 'color')[0].getAttributeNS(NS.word, 'val')).toBe('000000')
  })

  it('leaves legacy margins, paragraph spacing, percentage tables and blank lines intact without print options', async () => {
    const result = read(await create({ format: 'docx', blocks: [
      { type: 'paragraph', text: '记录' }, { type: 'table', rows: [['甲\r\n\r\n乙']] },
    ] }))
    expect(result.sections![0].margins.left).toBe(25.4)
    expect(result.paragraphs[0].style?.spaceAfter).toBe(8)
    expect(result.body![1]).toMatchObject({ columnSizing: { convertible: true, editable: false } })
    expect(result.tables[0][0][0]).toBe('甲\n\n乙')
  })
})
