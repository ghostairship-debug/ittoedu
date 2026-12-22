// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { compileDelivery } from '../../../src/core/delivery'
import { precomputeWorkbook, publicReadings, workbookScript } from '../../../src/core/delivery/workbook'
import { executeGlxOffice } from '../../../src/main/workbench/glx/GlxOffice'
import { freezeReadings } from '../../../src/main/workbench/glx/GlxFrozenReadings'
import { applyOfficeContent } from '../../../src/main/workbench/office/OfficeContentService'
import { glxOfficeSession, workbook } from '../../helpers/glxOfficeSession'

const page = 'B.html', path = '原件/实报.xlsx', sheet = '渠道', doc = '原件/实报.docx', ppt = '原件/实报.pptx'
const trial = { id: 'what-if', path, sheet, input: 'B7', initial: 0, minimum: 0, maximum: 3, outputs: ['D7'], pages: [page] }
const createBook = (value: number) => applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
  sheets: [{ name: sheet, rows: [...Array.from({ length: 6 }, () => ['内部备注']), ['渠道', value, 25, { formula: 'B7*2' }]] }] })

it('copies only each web source’s published values and trial series, including pre-insertion aliases, without its XLSX', async () => {
  const second = 'A.html', extra = 'C.html', live = '原件/随表.xlsx'
  const book = (await createBook(2)).bytes
  const aliases = { B7: 'B6', D7: 'D6' }
  const draft = await glxOfficeSession({
    [page]: '<p>实报</p>', [second]: '<p>对照</p>', [extra]: '<p>未复制</p>', [path]: book, [live]: book,
  }, { links: [], publicCells: [
    { path, sheet, cells: ['B7', 'D7'], pages: [page], aliases },
    { path, sheet, cells: ['C7'], pages: [second] },
    { path, sheet, cells: ['A1'], pages: [extra] },
    { path: live, sheet, cells: ['A1'] },
  ], trials: [{ ...trial, aliases }] })
  const source = draft.snapshot()
  const frozen = await freezeReadings(source, [second, page], new Set([page, second, live]))
  expect(source.bindings).toEqual(draft.snapshot().bindings)
  expect(frozen.bindings.publicCells?.map(row => row.frozen)).toEqual([{ B7: 2, D7: 4 }, { C7: 25 }])
  expect(frozen.bindings.trials?.[0].frozen?.columns).toEqual({ D6: [0, 2, 4, 6] })
  const sheets = await precomputeWorkbook({ ...frozen, files: {} })
  const reader = (name: string) =>
    Function('const window = {};' + workbookScript(sheets, name) + ';return window.workbook')().sheet(sheet)
  expect(reader(page).cell('D6')).toBe(4)
  expect(reader(page).trial({ B6: 0 })).toEqual({ D6: 0 })
  expect(() => reader(page).cell('C7')).toThrow()
  expect(reader(second).cell('C7')).toBe(25)
  expect(reader(second).trial).toBeUndefined()
  expect(workbookScript(sheets, extra)).toBe('')
  const repeat = await freezeReadings({ ...frozen, files: {} }, [page], new Set([page]))
  expect(repeat.bindings.publicCells?.map(row => row.frozen)).toEqual([{ B7: 2, D7: 4 }])
}, 20000)

it('B7 updates actual Excel, Word, both PPT references and the popup in one revision, leaving offline trials independent', async () => {
  const [book, prose, deck] = await Promise.all([createBook(1),
    applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '渠道 1 家' }] }),
    applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [{ title: '共 1 家' }, { title: '摘自文稿' }] })])
  const from = { path, sheet, field: 'B7' }
  const draft = await glxOfficeSession({
    [page]: '<dialog open><output id="actual">本期 1 家</output></dialog>',
    'data.json': '{"n":"1家"}', [path]: book.bytes, [doc]: prose.bytes, [ppt]: deck.bytes,
  }, { links: [
    { id: 'popup', from, to: { path: page, field: 'actual', prefix: '本期 ', suffix: ' 家' } },
    { id: 'json', from, to: { path: 'data.json', field: 'n', suffix: '家' } },
  ], publicCells: [{ path, sheet, cells: ['B7', 'D7'], pages: [page] }], trials: [trial] })
  const source = { path, sheet, cell: 'B7', mode: 'live' }
  const word = await draft.bind(doc, '1', source)
  await draft.bind(ppt, '1', source)
  await draft.bind(ppt, '摘自文稿', { path: doc, mode: 'live', kind: 'docx', target: { kind: 'field', id: word.id } })
  const check = async (value: number, popup = value) => {
    expect(draft.snapshot().files[page]).toContain('本期 ' + popup + ' 家')
    expect(draft.snapshot().files['data.json']).toBe('{"n":"' + value + '家"}')
    const data = (await draft.read(path)).inspection
    expect(data?.format === 'xlsx' && data.sheets[0].cells.find(c => c.cell === 'B7')?.value).toBe(value)
    expect((await draft.links(doc)).paragraphs.map(p => p.text)).toContain('渠道 ' + value + ' 家')
    expect((await draft.links(ppt)).paragraphs.map(p => p.text)).toEqual(expect.arrayContaining([
      '共 ' + value + ' 家', '渠道 ' + value + ' 家',
    ]))
  }
  const previous = draft.session.revision
  await draft.edit(path, [{ sheet, cell: 'B7', value: 2 }])
  expect(draft.session.revision).toBe(previous + 1)
  await check(2)
  await draft.history('undo')
  await check(1)
  await draft.history('redo')
  await check(2)
  const cold = await draft.save()
  const offline = await compileDelivery(cold, { workbook })
  expect(offline.html).not.toMatch(/内部备注|\.xlsx|B7\*2/)
  const { window } = new JSDOM(offline.html, { runScripts: 'dangerously' })
  try {
    expect(window.document.querySelector('dialog output')?.textContent).toBe('本期 2 家')
    const reader = window.workbook.sheet(sheet)
    expect(reader.initial).toBe(0)
    expect(reader.trial({ B7: 0 })).toEqual({ D7: 0 })
    expect(reader.trial({ B7: 3 })).toEqual({ D7: 6 })
    for (const B7 of ['', null, -1, 4, 0.5]) expect(() => reader.trial({ B7 })).toThrow()
    expect(reader.restore()).toEqual({ B7: 2, D7: 4 })
    expect(reader.cell('D7')).toBe(4)
    expect(() => reader.cell('C7')).toThrow()
  } finally { window.close() }
  cold.bindings.links.find(link => link.id === 'popup')!.from.field = 'C7'
  cold.files[page] = String(cold.files[page]).replace('本期 2 家', '本期 25 家')
  await draft.session.commit(cold, draft.session.revision)
  await draft.edit(path, [{ sheet, cell: 'B7', value: 3 }])
  await check(3, 25)
}, 45000)

it('scopes same-name books by web source and detaches just the trial through row insertion and a cold open', async () => {
  const other = '原件/另一份.xlsx', second = 'A.html'
  const draft = await glxOfficeSession({
    [page]: '<p>实报</p>', [second]: '<p>对照</p>', [path]: (await createBook(2)).bytes, [other]: (await createBook(32)).bytes,
  }, { links: [], publicCells: [
    { path, sheet, cells: ['B7', 'D7'], pages: [page] },
    { path, sheet, cells: ['C7'], pages: [second] },
    { path: other, sheet, cells: ['B7'] },
  ], trials: [trial] })
  const before = draft.snapshot()
  expect(publicReadings(before, page).map(s => [s.path, s.occurrence])).toEqual([[path, 0], [other, 1]])
  const sheets = await precomputeWorkbook(before, workbook)
  const read = (path?: string) => Function('const window = {};' + workbookScript(sheets, path) + ';return window.workbook')()
  expect(read().sheet(sheet).cell('B7')).toBe(32)
  expect(read(page).sheet(sheet, 1).cell('B7')).toBe(32)
  expect(() => read(page).sheet(sheet).cell('C7')).toThrow()
  expect(read(second).sheet(sheet).cell('C7')).toBe(25)
  expect(read(second).sheet(sheet).trial).toBeUndefined()
  expect(() => read(second).sheet(sheet).cell('B7')).toThrow()
  const { data } = await executeGlxOffice(draft.session, 'office.inspect', { path, freezeTrial: trial.id }, { nativeEditor: true })
  expect(data.frozenTrial).toEqual({ cells: { B7: 2, D7: 4 }, columns: { D7: [0, 2, 4, 6] } })
  before.bindings.trials![0].frozen = data.frozenTrial
  before.bindings.publicCells!.shift()
  before.canvas.blocks.push({ id: 'report', pageId: 'start', path, shared: true, frame: { x: 0, y: 0, w: 300, h: 200, z: 0 },
    officeView: { format: 'xlsx', sheet, range: 'B7:D7' } })
  await draft.session.commit(before, data.revision)
  await draft.edit(path, [{ type: 'insertRows', sheet, index: 2, count: 1 }, { sheet, cell: 'B8', value: 3 }])
  const cold = await draft.save()
  expect(cold.canvas.blocks[0].officeView).toMatchObject({ range: 'B8:D8' })
  expect(cold.bindings.publicCells![0]).toMatchObject({ cells: ['C8'], aliases: { C8: 'C7' } })
  expect(cold.bindings.trials![0].input).toBe('B7')
  // The view uses the physical address while a pre-insertion script keeps
  // the published alias. Frozen B7/D7 must not reappear in the live view.
  delete cold.bindings.publicCells![0].pages
  const live = new JSDOM((await compileDelivery(cold, { workbook })).html)
  try {
    expect([...live.window.document.querySelectorAll<HTMLElement>('table.workbook td[title]')].map(c => [c.title, c.textContent]))
      .toEqual([['C8', '25']])
  } finally { live.window.close() }
  cold.bindings.publicCells = []
  delete cold.bindings.workbookMoves
  cold.canvas.blocks = []
  delete cold.files[path]
  const { window } = new JSDOM((await compileDelivery(cold)).html, { runScripts: 'dangerously' })
  try {
    const reader = window.workbook.sheet(sheet)
    expect(reader.trial({ B7: 3 })).toEqual({ D7: 6 })
    expect(reader.restore()).toEqual({ B7: 2, D7: 4 })
  } finally { window.close() }
}, 45000)
