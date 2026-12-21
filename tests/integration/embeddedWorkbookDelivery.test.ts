// @vitest-environment node
import { expect, it } from 'vitest'
import { applyLinkagePlan, replaceOriginal, type LinkageProjectSnapshot } from '../../src/core/office/linkage'
import { compileDelivery } from '../../src/core/delivery'
import { glxOfficeSession, openReadings, workbook } from '../helpers/glxOfficeSession'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'

it('publishes only the current authorized readings, not hidden data, formula caches or workbook paths', async () => {
  const path = '内部/report.xlsx', sheet = '活动'
  const { bytes } = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
    sheets: [{ name: sheet, rows: [[23, { formula: 'IF(A1>=24,"已成行","未成行")' }, '上期已关闭的读数']] }] })
  const page = '<main>本步说明</main><script>document.querySelector("main").textContent += window.workbook.sheet("活动").cell("B1")</script>'
  const scope = await glxOfficeSession({ [path]: bytes, 'index.html': page }, {
    links: [], publicCells: [{ path, sheet, cells: ['B1'] }],
  })
  const before = await openReadings(scope.snapshot())
  expect(before.sheet(sheet).cell('B1')).toBe('未成行')
  await scope.edit(path, [{ sheet, cell: 'A1', value: 24 }])
  const saved = await scope.save()
  const { html } = await compileDelivery(saved, { workbook })
  expect(html).not.toMatch(/上期已关闭的读数|未成行|report\.xlsx|workbookVersion|workbookProgram|A1&gt;=24/)
  expect(html).toContain('本步说明')
  expect(html).toContain('已成行')
  const current = (await openReadings(saved)).sheet(sheet)
  expect(current.cell('B1')).toBe('已成行')
  expect(() => current.cell('C1')).toThrow('未开放')
  expect(saved.files['index.html']).toBe(page)
})

it('requires replanning for a new consumer while preserving unrelated human edits', async () => {
  const { bytes } = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: '表', rows: [[1]] }] })
  const next = await applyOfficeContent(bytes, { format: 'xlsx', operation: 'edit', edits: [{ sheet: '表', cell: 'A1', value: 2 }] })
  const asset = { id: 'book', path: '报告.xlsx', workbookVersion: 'one' }
  const view = { assetId: 'book', sheet: '表', range: 'A1' }
  const model: LinkageProjectSnapshot = { assets: { book: asset }, bytes: { book: bytes }, placements: {
    first: { id: 'first', workbook: view }, note: { id: 'note', name: '原题' },
  } }
  const operation = replaceOriginal(model, { ...asset, workbookVersion: 'two' }, next.bytes)
  model.placements.note = { id: 'note', name: '人刚刚改的标题' }
  expect(applyLinkagePlan(model, [operation]).snapshot.placements.note.name).toBe('人刚刚改的标题')
  model.placements.extra = { id: 'extra', workbook: view }
  expect(() => applyLinkagePlan(model, [operation])).toThrow('引用该原件的内容已变化')
})
