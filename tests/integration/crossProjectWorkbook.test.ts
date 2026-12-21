// @vitest-environment node
import { expect, it } from 'vitest'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { glxOfficeSession, openReadings } from '../helpers/glxOfficeSession'
import { createXlsx } from '../../src/main/workbench/office/xlsxContent'
import { workbookAnchorReader, workbookAnchorWriter } from '../../src/main/workbench/office/workbookAnchor'
import { readGlxWorkbook, savedWorkspaceProject, workspaceEmbeddedWorkbooks } from '../../src/main/workbench/workspaceEmbeddedReferences'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'

it('follows the saved original through divergent GLX histories, keeps a pinned revision and isolates a namesake', async () => {
  const sheet = '报名', path = '本期/实报.xlsx', other = '独立/实报.xlsx'
  const bytes = await createXlsx({ operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows: [['班级', '预计', '实报'], ['甲', 30, 21], ['乙', 32, 25]] }] })
  const scope = await glxOfficeSession({ [path]: bytes, [other]: bytes }, {
    links: [], publicCells: [path, other].map(path => ({ path, sheet, cells: ['C3'] })),
  })
  const insert = { type: 'insertRows', sheet, index: 2, count: 1 } as const
  await scope.edit(path, [insert])
  await scope.save()
  const filename = join(scope.root, '工程.glx')
  const history = await readFile(filename)
  const original = await savedWorkspaceProject(history)
  const [embedded, sibling] = workspaceEmbeddedWorkbooks(original)
  expect(embedded.assetId).toBe(path)
  expect(sibling.name).toBe(embedded.name)
  const base = readGlxWorkbook(original, embedded)
  expect(base.workbookMoves).toEqual([insert])
  const cell = { sheet, cell: 'C4' }
  const anchor = workbookAnchorWriter(base.workbookMoves)(cell)
  const ref = { ...cell, path: '工程.glx', mode: 'live' as const, embedded, anchor }
  const follow = async (source: string | Uint8Array, targetSheet: string, targetCell: string, value: number) => {
    const reader = await savedWorkspaceProject(source)
    const book = readGlxWorkbook(reader, embedded)
    const target = workbookAnchorReader(book.workbookMoves)(ref)
    expect(target).toEqual({ sheet: targetSheet, cell: targetCell })
    const result = inspectOfficeContent(book.bytes, 'xlsx')
    if (result.format !== 'xlsx') throw new Error('工作簿缺失')
    expect(result.sheets.find(s => s.name === target.sheet)?.cells.find(c => c.cell === target.cell)?.value).toBe(value)
    expect(readGlxWorkbook(reader, sibling).workbookMoves).toBeUndefined()
    const readings = await openReadings(reader.snapshot())
    expect(readings.sheet('报名').cell('C3')).toBe(value)
    expect(readings.sheet('报名', 1).cell('C3')).toBe(25)
    return book
  }
  await scope.edit(path, [{ type: 'insertColumns', sheet, index: 2, count: 1 },
    { type: 'sheetRename', sheet, name: '本期' }, { sheet: '本期', cell: 'D4', value: 27 }])
  await scope.save()
  expect((await follow(filename, '本期', 'D4', 27)).workbookMoves).toHaveLength(3)
  await follow(history, sheet, 'C4', 25)
  await scope.history('undo')
  await scope.edit(path, [{ ...insert, count: 2 }, { sheet, cell: 'C6', value: 31 }])
  await scope.save()
  await follow(filename, sheet, 'C6', 31)
  await follow(history, sheet, 'C4', 25)
  const replacement = await glxOfficeSession({ [path]: bytes }, { links: [], publicCells: [{ path, sheet, cells: ['C3'] }] })
  expect(() => readGlxWorkbook(replacement.session, embedded)).toThrow('来源工程已变化')
}, 30000)
