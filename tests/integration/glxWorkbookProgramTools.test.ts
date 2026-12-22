// @vitest-environment node
import ExcelJS from 'exceljs'
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { glxOfficeSession, openReadings, workbook } from '../helpers/glxOfficeSession'
import { launchTestChromium } from '../helpers/launchTestChromium'

const sheet = '报名'
const first = '来源/一班.xlsx'
const second = '来源/二班.xlsx'
const path = 'index.html'
const html = '<!doctype html><h1>是否成行</h1><output></output><button>试算</button><script>'
  + 'const book = workbook.sheet("报名"), answer = document.querySelector("output");'
  + 'answer.textContent=book.cell("C1");document.querySelector("button").onclick=()=>answer.textContent=book.trial({A1:4}).C1'
  + '</script>'

async function book(value: number) {
  const data = new ExcelJS.Workbook()
  const sh = data.addWorksheet(sheet)
  sh.addRow([2, value, { formula: 'IF(A1>=B1,"成行","暂缓")', result: '无效缓存' }, '未公开名单'])
  sh.getCell('A1').dataValidation = { type: 'whole', operator: 'between', formulae: [0, 4] }
  return new Uint8Array(await data.xlsx.writeBuffer())
}

it('edits the source workbook and the free program without putting a table or the full workbook in the reader', async () => {
  const h = await glxOfficeSession({ [path]: html, [first]: await book(2) }, {
    links: [], publicCells: [{ path: first, sheet, cells: ['C1'] }],
    trials: [{ id: 'count', path: first, sheet, input: 'A1', minimum: 0, maximum: 4, outputs: ['C1'] }],
  })
  const { call, tool } = await h.gateway()
  expect((await openReadings(h.snapshot())).sheet(sheet).cell('C1')).toBe('成行')
  await call(first)
  await call(first, { edits: [{ sheet, cell: 'B1', value: 3 }] })
  expect((await openReadings(h.snapshot())).sheet(sheet).cell('C1')).toBe('暂缓')
  expect((await openReadings(await h.history('undo'))).sheet(sheet).cell('C1')).toBe('成行')
  await h.history('redo')
  expect(await tool('file.patch', { source: 'project', path, oldText: '是否成行', newText: '周五能出发吗' }))
    .toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const opened = await h.save()
  const { sheet: read } = await openReadings(opened)
  expect(read(sheet).trial({ A1: 4 })).toEqual({ C1: '成行' })
  expect(() => read(sheet).cell('A1')).toThrow('未开放')
  expect(() => read(sheet).trial({ A1: 5 })).toThrow(RangeError)
  expect(opened.canvas.blocks).toEqual([])
  const compiled = await compileDelivery(opened, { workbook })
  expect(compiled.html).not.toMatch(/<table|一班\.xlsx|未公开名单|无效缓存|IF\(A1/i)
  const browser = await launchTestChromium()
  try {
    const reader = await browser.newPage()
    await reader.setContent(compiled.html)
    expect(await reader.locator('h1').textContent()).toBe('周五能出发吗')
    expect(await reader.locator('output').textContent()).toBe('暂缓')
    await reader.locator('button').click()
    expect(await reader.locator('output').textContent()).toBe('成行')
  } finally { await browser.close() }
}, 30000)

it('appends a second workbook, edits it by path and preserves independent same-name readings after reopen', async () => {
  const program = '<output></output><script>document.querySelector("output").textContent=workbook.sheet("报名",1).cell("B1")</script>'
  const h = await glxOfficeSession({ [path]: program, [first]: await book(2), [second]: await book(3) },
    { links: [], publicCells: [{ path: first, sheet, cells: ['B1'] }] })
  const project = h.snapshot()
  project.bindings.publicCells!.push({ path: second, sheet, cells: ['B1'] })
  await h.session.commit(project, h.session.revision)
  const { call } = await h.gateway()
  const observed = await call(second)
  expect(observed.path).toBe('project:' + second)
  await call(second, { edits: [{ sheet, cell: 'B1', value: 4 }] })
  const check = async (p: typeof project, expected: number) => {
    const reader = await openReadings(p)
    expect(reader.sheet(sheet).cell('B1')).toBe(2)
    expect(reader.sheet(sheet, 1).cell('$B$1')).toBe(expected)
    expect(() => reader.sheet(sheet, 2)).toThrow('未开放')
    expect(reader.sheet(sheet)).not.toHaveProperty('trial')
    expect(p.files[path]).toBe(program)
  }
  await check(await h.save(), 4)
  await check(await h.history('undo'), 3)
  const single = await openReadings(await h.history('undo'))
  expect(() => single.sheet(sheet, 1)).toThrow('未开放')
  await check(await h.history('redo'), 3)
}, 20000)

it('retains published data and the authored script after removing the visible table', async () => {
  const script = '<script>document.title=String(workbook.sheet("报名").cell("B1"))</script>'
  const h = await glxOfficeSession({ [path]: script, [first]: await book(2) },
    { links: [], publicCells: [{ path: first, sheet, cells: ['B1'] }] })
  const { tool } = await h.gateway()
  const edit = (operationId: string, op: object) => tool('project.edit', { operationId, expectedRevision: h.session.revision, operations: [op] })
  expect(await edit('place', { op: 'block.place', block: { id: 'table', path: first, pageId: 'start',
    frame: { x: 0, y: 0, w: 550, h: 220, z: 0 } } })).toMatchObject({ kind: 'read' })
  const placed = await compileDelivery(h.snapshot(), { workbook })
  expect(JSDOM.fragment(placed.html).querySelector('[data-block="table"] > table td')?.textContent).toBe('2')
  expect(await edit('remove', { op: 'block.remove', blockId: 'table' })).toMatchObject({ kind: 'read' })
  const opened = await h.save()
  const removed = await compileDelivery(opened, { workbook })
  expect(JSDOM.fragment(removed.html).querySelector('table')).toBeNull()
  expect(opened.files[path]).toBe(script)
  const api = (await openReadings(opened)).sheet(sheet)
  expect(api.cell('B1')).toBe(2)
  expect(() => api.cell('D1')).toThrow('未开放')
  expect(api).not.toHaveProperty('trial')
})
