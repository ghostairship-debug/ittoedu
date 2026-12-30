// @vitest-environment node
import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { editXlsx } from '../../src/main/workbench/office/xlsxContent'
import { rememberOfficeTargets, resolveOfficeEdit, type OfficeTargets } from '../../src/main/workbench/office/resolveOfficeEdit'
import { officeAgentEditContentSchema, type OfficeRequest } from '../../src/shared/workbench/officeFiles'

const deck: OfficeRequest<'pptx', 'create'> = { format: 'pptx', operation: 'create', chartText: 'linked', slides: [
  { title: '总计 {{A.sum}}', chart: { type: 'column', categories: ['甲', '乙', '丙'], series: [{ name: 'A', values: [4, 0, 1] }] } },
  { title: '比较', body: ['甲 {{A[甲]}}，乙 {{A[2]}}，常量 4', '均值 {{A.mean}}'],
    notes: '最高 {{A.maxLabel}}\n变化 {{A.delta}}', highlights: [{ value: '{{A.median}} 秒', label: '共 {{A.count}} 次' }],
    labels: [{ text: '差 {{A.delta}}', x: 12, y: 460, w: 120, h: 44 }] },
] }

function read(bytes: Uint8Array) {
  const data = inspectOfficeContent(bytes, 'pptx')
  if (data.format !== 'pptx') throw Error(data.format)
  const [source, slide] = data.slides
  const shape = (name: string) => slide.shapes.find(s => s.name === name)!
  const update = (point: number, value: number) =>
    ({ type: 'chartValue', slide: 0, shapeId: source.shapes.find(s => s.chart)!.shapeId, series: 0, point, value })
  const edit = async (edits: unknown[], chartText?: 'linked' | boolean) => {
    const observed: OfficeTargets = {}
    rememberOfficeTargets(observed, data)
    const request = await resolveOfficeEdit(officeAgentEditContentSchema.parse({ format: 'pptx', chartText, edits }), observed.slides)
    if (request.format !== 'pptx') throw Error(request.format)
    return applyOfficeContent(bytes, { ...request, operation: 'edit' })
  }
  return { source, slide, shape, update, edit }
}

it('keeps an appended copy of a linked number literal unless the writer explicitly binds it', async () => {
  const made = await applyOfficeContent(undefined, { ...deck, slides: [deck.slides[0], { title: '{{A.sum}}' }] })
  const a = read(made.bytes)
  const title = { type: 'text', slide: 1, shapeId: a.shape('title').shapeId }
  const literal = read((await a.edit([{ ...title, text: '5\n5' }])).bytes)
  expect(literal.source.shapes.find(s => s.chart)!.chart!.linkedTextCount).toBe(2)
  const refreshed = await literal.edit([literal.update(0, 8)], 'linked')
  expect(refreshed.diagnostics).toEqual([])
  expect(read(refreshed.bytes).shape('title').text).toBe('9\n5')

  const linked = read((await a.edit([{ ...title, text: '{{A.sum}}\n{{A.sum}}' }], 'linked')).bytes)
  expect(read((await linked.edit([linked.update(0, 8)], 'linked')).bytes).shape('title').text).toBe('9\n9')
  await expect(linked.edit([{ ...title, text: '只留第一行' }])).rejects.toThrow(/引用/)
})

it('keeps the original chart fields when inserting or removing an explanation above them', async () => {
  const made = await applyOfficeContent(undefined, { ...deck, slides: [deck.slides[0], {
    title: '读数', body: ['实到人数', '总计 {{A.sum}}'], notes: '补充说明\n最高 {{A.maxLabel}}',
  }] })
  const a = read(made.bytes)
  const body = { type: 'text', slide: 1, shapeId: a.shape('body').shapeId }
  const added = read((await a.edit([{ ...body, text: '实到人数\n含补报\n总计 5' }])).bytes)
  const updated = await added.edit([added.update(1, 8)], 'linked')
  expect(updated.diagnostics).toEqual([])
  const b = read(updated.bytes)
  expect(b.shape('body').text).toBe('实到人数\n含补报\n总计 13')
  const shortened = read((await b.edit([
    { ...body, text: '实到人数\n总计 13' },
    { type: 'notes', slide: 1, text: '最高 乙' },
  ])).bytes)
  const refreshed = await shortened.edit([shortened.update(1, 1)], 'linked')
  expect(refreshed.diagnostics).toEqual([])
  const c = read(refreshed.bytes)
  expect(c.shape('body').text).toBe('实到人数\n总计 6')
  expect(c.slide.notes).toBe('最高 甲')
})

it('shortens the whole shape and table cell to one paragraph before binding and refreshing', async () => {
  const made = await applyOfficeContent(undefined, { ...deck, slides: [deck.slides[0], {
    title: '读数', body: ['旧值', '说明'], table: { rows: [['项目', '数值'], ['总计', '旧值']] },
  }] })
  const a = read(made.bytes)
  const cell = { type: 'tableCell', slide: 1, shapeId: a.shape('evidence-table').shapeId, row: 1, column: 1 }
  const b = read((await a.edit([{ ...cell, text: '旧值\n说明' }])).bytes)
  expect(b.shape('body').runs).toHaveLength(2)
  expect(b.shape('evidence-table').cells?.[1][1]).toBe('旧值\n说明')
  const changed = await b.edit([
    { type: 'text', slide: 1, shapeId: b.shape('body').shapeId, text: '{{A.sum}}' },
    { ...cell, text: '{{A.sum}}' },
  ], 'linked')
  expect(changed.diagnostics).toEqual([])
  const c = read(changed.bytes)
  expect(c.shape('body').runs).toHaveLength(1)
  expect(c.shape('body').text).toBe('5')
  expect(c.shape('evidence-table').cells?.[1][1]).toBe('5')
  const refreshed = read((await c.edit([c.update(0, 8)], 'linked')).bytes)
  expect(refreshed.shape('body').text).toBe('9')
  expect(refreshed.shape('evidence-table').cells?.[1][1]).toBe('9')
})

it('persists linked values and refreshes only the marked text from the last values of the batch', async () => {
  const made = await applyOfficeContent(undefined, deck)
  expect(made.diagnostics).toEqual([])
  const a = read(made.bytes)
  const changed = await a.edit([a.update(0, 2), a.update(1, 9)], 'linked')
  expect(changed.diagnostics).toEqual([])
  const b = read(changed.bytes)
  expect(b.source.shapes.find(s => s.name === 'title')!.text).toBe('总计 12')
  expect(b.shape('body').text).toBe('甲 2，乙 9，常量 4\n均值 4')
  expect(b.shape('highlight-1').text).toBe('2 秒')
  expect(b.shape('label-1').text).toBe('共 3 次')
  expect(b.shape('annotation-1').text).toBe('差 -1')
  expect(b.slide.notes).toBe('最高 乙\n变化 -1')
  const again = await b.edit([b.update(0, 11)], 'linked')
  expect(again.diagnostics).toEqual([])
  expect(read(again.bytes).slide.notes).toBe('最高 甲\n变化 -10')
})

it('reconnects swapped workbook rows before editing the named class, including notes and manual overrides', async () => {
  const made = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create', chartText: 'linked', slides: [
    { title: '两班共 {{实到.sum}} 人', chart: { type: 'column', categories: ['一班', '二班'], series: [{ name: '实到', values: [41, 41] }] } },
    { title: '现场', body: ['一班 {{实到[一班]}}，二班 {{实到[二班]}}'], notes: '合计 {{实到.sum}}' },
  ] })
  const a = read(made.bytes)
  const manual = await a.edit([{ type: 'runText', slide: 1, shapeId: a.shape('body').shapeId, paragraph: 0, run: 3, text: '待确认' }])
  const file = new OfficePackage(manual.bytes)
  const chart = a.source.shapes.find(s => s.chart)!.chart!
  expect(chart.linkedTextCount).toBe(4)
  const path = chart.embeddedWorkbook!
  const swapped = await applyOfficeContent(file.parts[path], { format: 'xlsx', operation: 'edit', edits: [
    { sheet: 'Sheet1', cell: 'A2', value: '二班' }, { sheet: 'Sheet1', cell: 'A3', value: '一班' },
    { sheet: 'Sheet1', cell: 'B2', value: 37 },
  ] })
  file.setBinary(path, swapped.bytes)
  const b = read(file.save())
  const refreshed = await applyOfficeContent(file.save(), { format: 'pptx', operation: 'edit', chartText: 'linked', edits: [{
    type: 'chartRefresh', slide: 0, part: b.source.part, partVersion: b.source.partVersion,
    chartPart: chart.part, chartVersion: chart.partVersion, shapeId: b.source.shapes.find(s => s.chart)!.shapeId,
  }] })
  const c = read(refreshed.bytes)
  expect(c.source.shapes.find(s => s.chart)!.chart!.series[0].categories).toEqual(['二班', '一班'])
  expect(c.slide.notes).toBe('合计 78')
  const d = read((await c.edit([c.update(1, 49)], 'linked')).bytes)
  expect(d.shape('body').text).toBe('一班 49，二班 待确认')
  expect(d.slide.notes).toBe('合计 86')
})

it('protects hand edits and keeps native run formatting, literal text and object geometry', async () => {
  const a = read((await applyOfficeContent(undefined, deck)).bytes)
  const shapeId = a.shape('body').shapeId
  const manual = await a.edit([
    { type: 'transform', slide: 1, shapeId, x: 109 },
    { type: 'runText', slide: 1, shapeId, paragraph: 0, run: 1, text: '手写值' },
    { type: 'textStyle', slide: 1, shapeId, paragraph: 0, run: 3, style: { bold: true, color: 'BD3742' } },
    { type: 'notes', slide: 1, text: '教师批注 4' },
  ])
  const b = read(manual.bytes)
  const result = await b.edit([b.update(0, 1), b.update(1, 10)], 'linked')
  const c = read(result.bytes)
  expect(c.shape('body').text).toBe('甲 手写值，乙 10，常量 4\n均值 4')
  expect(c.shape('body').frame).toEqual(b.shape('body').frame)
  expect(c.shape('body').runs[0][3]).toMatchObject({ text: '10', style: { bold: true, color: 'BD3742' } })
  expect(c.slide.notes).toBe('教师批注 4')
  expect(result.diagnostics).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: 'chart-text-review', location: 'slide 1/shape ' + shapeId + ' body', message: expect.stringContaining('{{A[甲]}}') }),
    expect.objectContaining({ code: 'chart-text-review', location: 'slide 1/讲者备注' }),
  ]))
})

it('requires linked mode for both recording and refresh, including references authored during edits', async () => {
  const initial = read((await applyOfficeContent(undefined, { ...deck, chartText: true })).bytes)
  const plain = read((await initial.edit([initial.update(0, 3)], 'linked')).bytes)
  expect(plain.shape('body').text).toContain('甲 4')
  const linked = await plain.edit([
    { type: 'replacePhrase', slide: 1, shapeId: plain.shape('body').shapeId, from: '甲 4', to: '甲 {{A[甲]}}' },
    { type: 'notes', slide: 1, text: '共有 {{A.sum}}' },
  ], 'linked')
  expect(linked.diagnostics).toEqual([])
  const a = read(linked.bytes)
  const b = read((await a.edit([a.update(0, 8)], true)).bytes)
  expect(b.shape('body').text).toContain('甲 3')
  expect(b.slide.notes).toBe('共有 4')
  const changed = await b.edit([b.update(0, 11)], 'linked')
  expect(changed.diagnostics).toEqual([])
  const c = read(changed.bytes)
  expect(c.shape('body').text).toContain('甲 11，乙 0，常量 4')
  expect(c.slide.notes).toBe('共有 12')
  expect(c.shape('annotation-1').text).toBe('差 -3')
})

it('binds adjacent edits in one existing run and lets the later binding own the same displayed value', async () => {
  const a = read((await applyOfficeContent(undefined, { ...deck, chartText: true })).bytes)
  const phrase = (from: string, to: string) => ({ type: 'replacePhrase', slide: 1, shapeId: a.shape('body').shapeId, from, to })
  const edited = await a.edit([
    phrase('甲 4', '甲 {{A.max}}'), phrase('乙 0', '乙 {{A[乙]}}'), phrase('甲 4', '甲 {{A[甲]}}'),
  ], 'linked')
  expect(edited.diagnostics).toEqual([])
  const b = read(edited.bytes)
  expect(b.shape('body').text).toBe(a.shape('body').text)
  const c = read((await b.edit([b.update(0, 2), b.update(1, 9)], 'linked')).bytes)
  expect(c.shape('body').text).toContain('甲 2，乙 9，常量 4')
})

it('preserves stale linked values after an external source rename and reports their exact locations', async () => {
  const made = await applyOfficeContent(undefined, deck)
  const pkg = new OfficePackage(made.bytes)
  const part = read(made.bytes).source.shapes.find(s => s.chart)!.chart!.part
  const ns = 'http://schemas.openxmlformats.org/drawingml/2006/chart'
  const series = descendants(pkg.xml(part), ns, 'ser')[0]
  descendants(descendants(series, ns, 'tx')[0], ns, 'v')[0].textContent = '更名'
  pkg.write(part)
  const a = read(pkg.save())
  const changed = await a.edit([a.update(0, 9)], 'linked')
  const b = read(changed.bytes)
  expect(b.source.shapes.find(s => s.chart)?.chart?.series[0].values[0].value).toBe(9)
  expect(b.shape('body').text).toBe(a.shape('body').text)
  expect(b.slide.notes).toBe(a.slide.notes)
  expect(changed.diagnostics).toContainEqual(expect.objectContaining({
    code: 'chart-text-review', location: 'slide 1/讲者备注', message: expect.stringContaining('{{A.delta}}'),
  }))
})

it('refreshes linked cells in a native table and identifies the manually adjusted cell', async () => {
  const made = await applyOfficeContent(undefined, { ...deck, slides: [deck.slides[0], {
    title: '证据', table: { rows: [['名称', '读数'], ['甲', '{{A[甲]}}'], ['总数', '{{A.sum}}'], ['变化', '待填']] },
  }] })
  expect(made.diagnostics).toEqual([])
  const a = read(made.bytes)
  const table = a.shape('evidence-table')
  expect(table.cells?.[1][1]).toBe('4')
  const cell = (row: number, text: string) => ({ slide: 1, shapeId: table.shapeId, type: 'tableCell', row, column: 1, text })
  const b = read((await a.edit([cell(1, '人工 99'), cell(3, '{{A.delta}}')], 'linked')).bytes)
  const changed = await b.edit([b.update(0, 8)], 'linked')
  expect(read(changed.bytes).shape('evidence-table').cells).toEqual([
    ['名称', '读数'], ['甲', '人工 99'], ['总数', '9'], ['变化', '-7'],
  ])
  expect(changed.diagnostics).toContainEqual(expect.objectContaining({
    code: 'chart-text-review', location: 'slide 1/shape ' + table.shapeId + ' evidence-table [1,1]',
  }))
})

it('follows formula changes in a second series of the edited chart', async () => {
  const made = await applyOfficeContent(undefined, { ...deck, slides: [
    { title: '输入', chart: { type: 'column', categories: ['甲', '乙'],
      series: [{ name: '输入', values: [2, 3] }, { name: '双倍', values: [4, 6] }] } },
    { title: '{{双倍[甲]}}', notes: '合计 {{双倍.sum}}' },
  ] })
  const pkg = new OfficePackage(made.bytes)
  const embedded = read(made.bytes).source.shapes.find(s => s.chart)!.chart!.embeddedWorkbook!
  const book = new OfficePackage(pkg.parts[embedded])
  editXlsx(book, { format: 'xlsx', operation: 'edit', edits: [{ sheet: 'Sheet1', cell: 'C2', value: { formula: 'B2*2' } }] })
  pkg.setBinary(embedded, book.save())
  const a = read(pkg.save())
  const changed = await a.edit([a.update(0, 7)], 'linked')
  expect(changed.diagnostics).toEqual([])
  const b = read(changed.bytes)
  expect(b.shape('title').text).toBe('14')
  expect(b.slide.notes).toBe('合计 20')
})
