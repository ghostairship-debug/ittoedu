// @vitest-environment node
import { expect, it } from 'vitest'
import { glxOfficeSession, openReadings, roster } from '../helpers/glxOfficeSession'
import { readGlxWorkbook, workspaceEmbeddedWorkbooks } from '../../src/main/workbench/workspaceEmbeddedReferences'
import { workbookAnchorReader, workbookAnchorWriter } from '../../src/main/workbench/office/workbookAnchor'

const path = '记录.xlsx', sheet = '原表'
const fixture = async () => glxOfficeSession({ [path]: await roster(),
  'index.html': '<output id="one">42</output><output id="two">43</output>',
}, { publicCells: [{ path, sheet, cells: ['B2', 'B3'] }],
  links: ['one', 'two'].map((id, i) => ({ id, from: { path, sheet, field: 'B' + (i + 2) }, to: { path: 'index.html', field: id } })) })

it('follows an original worksheet through a rename when another sheet takes the old name', async () => {
  const scope = await fixture()
  await scope.edit(path, [{ type: 'sheetRename', sheet, name: '改名' }, { type: 'sheetAdd', name: sheet },
    { sheet: '改名', cell: 'B2', value: 45 }])
  const readings = async () => (await openReadings(scope.snapshot())).sheet(sheet).cell('B2')
  expect(await readings()).toBe(45)
  expect(scope.snapshot().bindings.links[0].from.sheet).toBe('改名')
  await scope.history('undo')
  expect(await readings()).toBe(42)
  await scope.history('redo')
  await scope.edit(path, [{ sheet: '改名', cell: 'B2', value: 48 }, { sheet, cell: 'B2', value: 888 }])
  expect((await scope.save()).files['index.html']).toContain('id="one">48')
  expect(await readings()).toBe(48)
})

it('follows the selected cells across insertions on either side of a rename and restores them in one undo', async () => {
  const scope = await fixture()
  await scope.edit(path, [{ type: 'insertRows', sheet, index: 3, count: 1 },
    { sheet, cell: 'A3', value: '丙' }, { sheet, cell: 'B3', value: 999 },
    { type: 'sheetRename', sheet, name: '改名' },
    { type: 'insertColumns', sheet: '改名', index: 2, count: 1 }, { sheet: '改名', cell: 'C4', value: 52 }])
  const saved = await scope.save(), api = (await openReadings(saved)).sheet(sheet)
  expect([api.cell('B2'), api.cell('B3')]).toEqual([42, 52])
  expect(saved.bindings.publicCells).toMatchObject([{ sheet: '改名', sheetAlias: sheet, cells: ['C2', 'C4'], aliases: { C2: 'B2', C4: 'B3' } }])
  await scope.edit(path, [{ sheet: '改名', cell: 'C4', value: 53 }])
  expect(scope.snapshot().files['index.html']).toContain('id="two">53')
  await scope.history('undo')
  expect((await scope.history('undo')).files['index.html']).toContain('id="two">43')
})

it('retains earlier moves through value-only saves and refuses anchors that no longer belong to a branch', async () => {
  const scope = await fixture()
  await scope.edit(path, [{ type: 'insertRows', sheet, index: 3, count: 1 }, { sheet, cell: 'B3', value: 999 }])
  const initial = await scope.save()
  const [embedded] = workspaceEmbeddedWorkbooks(scope.session)
  const book = readGlxWorkbook({ snapshot: () => initial }, embedded)
  const anchor = workbookAnchorWriter(book.workbookMoves)({ sheet, cell: 'B3' })
  const source = { path: '活动.glx', embedded, anchor, sheet, cell: 'B3', mode: 'live' as const }
  for (const value of [57, 58]) {
    await scope.edit(path, [{ sheet, cell: 'B4', value }])
    const saved = await scope.save()
    expect((await openReadings(saved)).sheet(sheet).cell('B3')).toBe(value)
    expect(workbookAnchorReader(readGlxWorkbook({ snapshot: () => saved }, embedded).workbookMoves)(source)).toEqual({ sheet, cell: 'B3' })
  }
  expect(() => workbookAnchorReader([{ type: 'insertRows', sheet, index: 4, count: 1 }])(source)).toThrow('重新选择')
})

it.each(['无关表', '原表'])('prevents a new worksheet %s from stealing the deleted selection even if identifiers are recycled', async name => {
  const scope = await fixture()
  const revision = scope.session.revision
  await expect(scope.edit(path, [{ type: 'sheetDelete', sheet }, { type: 'sheetAdd', name },
    { sheet: name, cell: 'A1', value: '班级' }, { sheet: name, cell: 'B1', value: '人数' },
    { sheet: name, cell: 'A2', value: '甲' }, { sheet: name, cell: 'B2', value: 999 },
    { sheet: name, cell: 'A3', value: '乙' }, { sheet: name, cell: 'B3', value: 1000 }])).rejects.toThrow('删除')
  expect(scope.session.revision).toBe(revision)
  expect((await openReadings(await scope.save())).sheet(sheet).cell('B2')).toBe(42)
  await scope.edit(path, [{ sheet, cell: 'B2', value: 51 }])
  expect(scope.snapshot().files['index.html']).toContain('id="one">51')
})
