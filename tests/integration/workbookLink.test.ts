// @vitest-environment node
import ExcelJS from 'exceljs'
import { expect, it } from 'vitest'
import { applyLinkagePlan, planEmbeddedWorkbookEdit, prepareWorkbook, SourceLinkConflict } from '../../src/core/office/linkage'
import { projectEmbeddedWorkbook as run } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { glxOfficeSession, openReadings } from '../helpers/glxOfficeSession'
import { changeLink, linkedWorkbook, reading } from '../helpers/workbookLinkage'

async function workbook(target: number, removeResult = false) {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('实报')
  sheet.addRow([2, target, { formula: 'A1*2', result: -1 }])
  sheet.getCell('A1').dataValidation = { type: 'whole', operator: 'between', formulae: [0, 3] }
  if (!removeResult) sheet.getCell('D1').value = { formula: 'IF(C1>=B1,"成行","暂缓")', result: '旧' }
  return new Uint8Array(await book.xlsx.writeBuffer())
}

it('shares a single XLSX across two placements and an interactive reader through undo, redo and cold reopen', async () => {
  const path = '统计/报名明细.xlsx', sheet = '实报'
  const scope = await glxOfficeSession({ [path]: await workbook(5), 'index.html': '<main>按报名试算</main>' }, {
    links: [], publicCells: [{ path, sheet, cells: ['B1', 'D1'] }],
    trials: [{ path, sheet, id: 'rate', input: 'A1', minimum: 0, maximum: 3, outputs: ['C1', 'D1'] }],
  })
  const project = scope.snapshot()
  project.canvas.blocks = ['first', 'second'].map((id, z) => ({
    id, path, shared: true, pageId: 'start', frame: { x: z * 320, y: 0, w: 320, h: 180, z },
  }))
  await scope.session.commit(project, scope.session.revision)
  const depth = scope.owner.read().undoDepth
  const check = async (source: typeof project, threshold: number, status: string) => {
    const api = (await openReadings(source)).sheet(sheet)
    expect(api.cell('B1')).toBe(threshold)
    expect(api.cell('D1')).toBe(status)
    expect(api.trial({ A1: 2 })).toMatchObject({ C1: 4, D1: status })
    expect(source.canvas.blocks.map(b => b.path)).toEqual([path, path])
    expect(source.files['index.html']).toBe('<main>按报名试算</main>')
  }
  await check(project, 5, '暂缓')
  await scope.edit(path, [{ sheet, cell: 'B1', value: 4 }])
  expect(scope.owner.read().undoDepth).toBe(depth + 1)
  await check(await scope.save(), 4, '成行')
  await check(await scope.history('undo'), 5, '暂缓')
  await check(await scope.history('redo'), 4, '成行')
}, 30000)

it('protects local edits and trial outputs during linked source refresh, pinning and independent copying', async () => {
  const { model, assetId } = await linkedWorkbook(await workbook(5), { sheet: '实报', input: 'A1', range: 'C1:D1' }, ['B1'], 'A1:B1')
  const manual = await changeLink(model, { action: 'mode', mode: 'manual' })
  expect(manual.assets[assetId].workspaceLink?.mode).toBe('manual')
  const broken = await workbook(4, true)
  await expect(changeLink(manual, { action: 'refresh', bytes: broken })).rejects.toThrow('D1')
  const refreshed = await changeLink(manual, { action: 'refresh', bytes: await workbook(4) })
  expect(JSON.parse(reading(refreshed).values).columns.D1[2]).toBe('成行')
  const local = applyLinkagePlan(manual, (await planEmbeddedWorkbookEdit(manual, 'grid', { format: 'xlsx',
    edits: [{ sheet: '实报', cell: 'B1', value: 7 }] }, run)).edits).snapshot
  expect(local.assets[assetId].workspaceLink?.version).toBe(manual.assets[assetId].workbookVersion)
  const bytes = await workbook(3)
  await expect(changeLink(local, { action: 'refresh', bytes })).rejects.toBeInstanceOf(SourceLinkConflict)
  const pinned = await changeLink(local, { action: 'link', path: '新表.xlsx', mode: 'pinned', commit: 'abc', bytes, overwrite: true })
  expect(pinned.assets[assetId].workspaceLink).toMatchObject({ mode: 'pinned', path: '新表.xlsx', commit: 'abc' })
  await expect(changeLink(pinned, { action: 'refresh', bytes: broken })).rejects.toThrow('固定')
  const copy = await prepareWorkbook(pinned, { bytes: pinned.bytes[assetId] }, run)
  expect(applyLinkagePlan(pinned, copy.edits).snapshot.assets[copy.id].workspaceLink).toBeUndefined()
  const unlinked = await changeLink(pinned, { action: 'unlink' })
  expect(unlinked.assets[assetId].workspaceLink).toBeUndefined()
  expect(JSON.parse(reading(unlinked).values).cells.B1).toBe(3)
}, 30000)
