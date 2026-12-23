// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { compileDelivery } from '../../../src/core/delivery'
import { recordReadings, textTarget } from '../../../src/core/v2/guolingLinkageTargets'
import { bindingAtPoint, connectedReading } from '../../../src/renderer/glx/GlxBindingsHtml'
import { externalTextField, type EditorHit } from '../../../src/renderer/glx/glxSourceEditing'
import { markJsxRows } from '../../../src/shared/html/modules/glxJsxRows'
import { modelToProjectData } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { precomputeWorkbook, publicReadings, workbookScript } from '../../../src/core/delivery/workbook'
import { executeGlxOffice } from '../../../src/main/workbench/glx/GlxOffice'
import { freezeReadings } from '../../../src/main/workbench/glx/GlxFrozenReadings'
import { applyOfficeContent } from '../../../src/main/workbench/office/OfficeContentService'
import { glxOfficeSession, projectModel, workbook } from '../../helpers/glxOfficeSession'

const page = 'B.html', path = '原件/实报.xlsx', sheet = '渠道', doc = '原件/实报.docx', ppt = '原件/实报.pptx'
const trial = { id: 'what-if', path, sheet, input: 'B7', initial: 0, minimum: 0, maximum: 3, outputs: ['D7'], pages: [page] }
const createBook = (value: number) => applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
  sheets: [{ name: sheet, rows: [...Array.from({ length: 6 }, () => ['内部备注']), ['渠道', value, 25, { formula: 'B7*2' }]] }] })

it('uses the imported JSON row span to open a linked field, independent of JSX display order and equal labels', () => {
  const html = '<script type="module" src="./App.tsx"></script>'
  const app = 'import rows from "./rows.json";export default function App(){return <ul id="list">' +
    '{rows.map(row=><li key={row.id} data-id={row.id}>{row.name}</li>)}</ul>}'
  const token = /data-guoling-jsx-site="([^"]+)"/.exec(markJsxRows('App.tsx', app))![1]
  const data = '[{"id":"b","name":"同名"},{"id":"a","name":"同名"}]'
  const targetField = '$[id="b"].name'
  const project = modelToProjectData(projectModel({ [page]: html, 'App.tsx': app, 'rows.json': data }))
  project.bindings.links.push({ id: 'score', from: { path, sheet, field: 'D7' }, to: { path: 'rows.json', field: targetField } })
  const hit = (key: string) => ({ path: [{ name: 'li', index: 1 }], text: '同名', jsxSite: { token, key, depth: 1 } } as EditorHit)
  expect(connectedReading(project, page, hit('b'))).toMatchObject({ redirect: true, seed: { targetPath: 'rows.json', targetField } })
  expect(connectedReading(project, page, hit('a'))).toBeUndefined()
  expect(externalTextField(page, html, project.files, hit('a'))?.field?.replace('手改'))
    .toBe('[{"id":"b","name":"同名"},{"id":"a","name":"手改"}]')
  project.files['rows.json'] = data.replace('"a"', '"b"')
  expect(connectedReading(project, page, hit('b'))).toBeUndefined()
})

it('edits the input behind a chart, keyed records and a caption while retaining the formula and unrelated equal values', async () => {
  const html = '<svg><rect aria-describedby="score"/><text id="score">4</text></svg><output id="result">4</output><p>4</p>' +
    '<script>const series=[{id:"east",n:4},{id:"west",n:4}];document.querySelector("rect").setAttribute("width",series[0].n)</script>'
  const data = '{"sales":[{"id":"east","n":4},{"id":"west","n":4}]}'
  const jsonKey = '$.sales[id="east"].n'
  const jsKey = recordReadings(page, html).find(f => f.key.includes('east'))!.key
  const from = { path, sheet, field: 'D7' }
  const draft = await glxOfficeSession({ [page]: html, 'data.json': data, [path]: (await createBook(2)).bytes },
    { links: ['score', 'result', jsKey, jsonKey].map((field, i) => ({ id: 'v' + i, from, to: { path: i === 3 ? 'data.json' : page, field } })) })
  const hit = { path: [{ name: 'rect' }], readingIds: ['score'] } as EditorHit
  expect(bindingAtPoint(draft.snapshot(), page, hit)).toEqual({ targetPath: page, targetField: 'score' })
  expect(bindingAtPoint(draft.snapshot(), page, { ...hit, readingIds: ['score', 'result'] })).toBeUndefined()
  const label = { path: [{ id: 'result', name: 'output' }], text: '4' } as EditorHit
  expect(connectedReading(draft.snapshot(), page, label)).toMatchObject({ label: '渠道!D7', redirect: true })
  expect(connectedReading(draft.snapshot(), page, { ...hit, text: '4' })?.redirect).toBe(false)
  const list = '<ul id="rows"></ul><script>const data=[{id:1,name:"4"},{id:2,name:"4"}];' +
    'document.getElementById("rows").innerHTML=data.map(item=>`<li data-id="${item.id}">${item.name}</li>`).join("")</script>'
  const sample = draft.snapshot()
  sample.files[page] = list
  const key = recordReadings(page, list).find(item => item.key.includes('id:2'))!.key
  sample.bindings.links = [{ id: 'list', from, to: { path: page, field: key } }]
  const record = { path: [{ name: 'li' }], text: '4', list: { host: 'rows', tag: 'li', attribute: 'id', key: '2', textIndex: 0 } } as EditorHit
  expect(connectedReading(sample, page, record)).toMatchObject({ label: '渠道!D7', redirect: true })
  expect(connectedReading(sample, page, { ...record, list: { ...record.list!, key: '1' } })).toBeUndefined()
  expect(textTarget('data.json', jsonKey, '{"sales":[{"id":"west","n":4},{"id":"east","n":7}]}').current).toBe(7)
  expect(() => textTarget('data.json', jsonKey, data.replace('west', 'east'))).toThrow()
  await draft.edit(path, [{ sheet, cell: 'B7', value: 3 }])
  const cold = await draft.save()
  expect(cold.files['data.json']).toBe(data.replace('"n":4', '"n":6'))
  expect(cold.files[page]).toContain('id:"west",n:4')
  const info = (await draft.read(path)).inspection
  expect(info?.format === 'xlsx' && info.sheets[0].cells.find(c => c.cell === 'D7')?.formula).toContain('B7*2')
  const { window } = new JSDOM((await compileDelivery(cold, { workbook })).html, { runScripts: 'dangerously' })
  try {
    expect(window.document.querySelector('rect')?.getAttribute('width')).toBe('6')
    expect(['#score', '#result', 'p'].map(selector => window.document.querySelector(selector)?.textContent)).toEqual(['6', '6', '4'])
  } finally { window.close() }
}, 20000)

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
