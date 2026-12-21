// @vitest-environment node
import ExcelJS from 'exceljs'
import { expect, it } from 'vitest'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

it('offers only visible readings on the requested worksheet and requires a fresh preview before binding', async () => {
  const path = '统计.xlsx', name = '公告.docx'
  const workbook = new ExcelJS.Workbook()
  const sheet = '本期 人数', other = '下期 人数'
  for (const label of [sheet, other]) {
    const table = workbook.addWorksheet(label)
    table.addRows([['入口', '人数', '备注'], ['西门', label === sheet ? 20 : 26, '内部数据'], ['东门', 0, '内部数据']])
    table.getColumn(3).hidden = true
    if (label === other) table.getRow(2).hidden = true
  }
  workbook.addWorksheet('未公开', { state: 'hidden' }).addRow(['内部编号'])
  const word = await applyOfficeContent(undefined, { format: 'docx', operation: 'create',
    blocks: [{ type: 'paragraph', text: '本期 20 人，上期 20 人' }] })
  const scope = await glxOfficeSession({ [path]: new Uint8Array(await workbook.xlsx.writeBuffer()), [name]: word.bytes })
  const preview = async (sheet: string) => {
    const result = (await scope.read(name, { links: { path, sheet } })).links
    if (!result || !('workbook' in result)) throw new Error('缺少 Excel 来源')
    return result
  }
  const listing = await preview(sheet)
  expect(listing.workbook.sheets).toEqual([sheet, other])
  expect(listing.workbook.cells).toContainEqual({ cell: 'B2', value: '20' })
  expect(listing.workbook.cells.some(c => c.cell === 'C2')).toBe(false)
  const alternate = await preview(other)
  expect(alternate.workbook.cells.some(c => c.cell === 'B2')).toBe(false)
  expect(alternate.workbook.cells).toContainEqual({ cell: 'B3', value: '0' })
  await expect(preview('未公开')).rejects.toThrow('已隐藏')
  const source = { mode: 'live', path, sheet, cell: 'B2' }
  const request = { action: 'bind', paragraphId: 'p0', text: '20', start: 3, source }
  await expect(scope.field(name, { ...request, source: { ...source, sheet: other } })).rejects.toThrow('可见')
  await scope.edit(path, [{ sheet, cell: 'B2', value: 25 }])
  await expect(scope.field(name, { ...request, sourceVersion: listing.sourceVersion })).rejects.toThrow('来源已改变')
  expect(scope.snapshot().bindings.links).toHaveLength(0)
  const updated = await scope.field(name, { ...request, sourceVersion: (await preview(sheet)).sourceVersion })
  expect(updated.links!.paragraphs[0].text).toBe('本期 25 人，上期 20 人')
  const id = updated.links!.fields[0].id
  await scope.field(name, { action: 'relink', id, source: { ...source, sheet: other, cell: 'B3' } })
  expect((await scope.links(name)).paragraphs[0].text).toBe('本期 0 人，上期 20 人')
}, 30000)
