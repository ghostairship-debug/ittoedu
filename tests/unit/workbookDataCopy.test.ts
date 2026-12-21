// @vitest-environment node
import { expect, it } from 'vitest'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { glxOfficeSession, openReadings } from '../helpers/glxOfficeSession'

it('keeps identical published prices distinct after a row move and protects newer local data against a stale writer', async () => {
  const path = '报价.xlsx', sheet = '场次'
  const book = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: sheet, rows: [
    ['入口', '票价', '人数', '金额', '备注', '内部', '邻区票价'], ['东门', 20, 3, { formula: 'B2*C2' }, '', 99, 20],
  ] }] })
  const scope = await glxOfficeSession({ [path]: book.bytes }, {
    links: [], publicCells: [{ path, sheet, cells: ['B2', 'D2', 'G2'] }],
  })
  const writer = await scope.gateway()
  await writer.call(path)
  await scope.edit(path, [{ type: 'insertRows', sheet, index: 2, count: 1 },
    { sheet, cell: 'B2', value: 999 }, { sheet, cell: 'B3', value: 21 }])
  const before = scope.session.revision
  const stale = await writer.tool('office.edit', { path: 'project:' + path, content: { format: 'xlsx',
    edits: [{ sheet, cell: 'B2', value: 18 }, { sheet, cell: 'D2', value: 100 }] } })
  expect(stale).toMatchObject({ kind: 'error', message: expect.stringContaining('原件已改变') })
  expect(scope.session.revision).toBe(before)
  await writer.call(path)
  await writer.call(path, { edits: [{ sheet, cell: 'G3', value: 26 }] })
  const api = (await openReadings(await scope.save())).sheet(sheet)
  expect(['B2', 'D2', 'G2'].map(a => api.cell(a))).toEqual([21, 63, 26])
  expect(() => api.cell('F2')).toThrow('未开放单元格 F2')
}, 30000)
