// @vitest-environment node
import ExcelJS from 'exceljs'
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { applyGuolingLinkage } from '../../src/core/v2/guolingLinkage'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { OfficePackage } from '../../src/main/workbench/office/officePackage'
import { projectXlsxCalculation } from '../../src/main/workbench/office/xlsxContent'
import { calculateXlsxHeadless } from '../../src/main/workbench/office/xlsxHeadlessCalculation'
import { inspectProgramDataRows } from '../../src/shared/html/programDataRows'

it('links one editable value to the selected Excel cell, freezes the latest value on unlink and restores the link on undo', async () => {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('登记')
  sheet.getCell('A1').value = 4
  sheet.getCell('A2').value = 7
  sheet.getCell('A3').value = 8
  const path = '原件/库存.xlsx'
  const project = modelToProjectData(createGlxModel({ title: '库存', files: {
    [path]: new Uint8Array(await book.xlsx.writeBuffer()),
    'index.html': Buffer.from('<p>纸 <output id="paper">4</output></p><p>笔 <output id="pen">7</output></p>'),
  } }))
  project.bindings.publicCells = [{ path, sheet: '登记', cells: ['A1', 'A2'] }]
  const session = new ProjectEditSession(project)
  const binding = { id: 'stock', from: { path, sheet: '登记', field: 'A2' }, to: { path: 'index.html', field: 'pen' } }
  session.edit({ operationId: 'link', expectedRevision: 0, operations: [{ op: 'binding.link', binding }] })
  const read = () => {
    const { window } = new JSDOM(String(session.snapshot().files['index.html']))
    try { return [...window.document.querySelectorAll('output')].map(node => Number(node.textContent)) }
    finally { window.close() }
  }
  const update = async (value: number) => applyGuolingLinkage(session, { path, expectedRevision: session.revision,
    content: { format: 'xlsx', edits: [{ sheet: '登记', cell: 'A2', value }] } },
  { workbook: projectEmbeddedWorkbook, office: projectEmbeddedOffice })
  expect(read()).toEqual([4, 7])
  await update(0)
  expect(read()).toEqual([4, 0])
  const reader = await compileDelivery(session.snapshot(), { workbook: {
    project: bytes => projectXlsxCalculation(new OfficePackage(bytes)), calculate: calculateXlsxHeadless } })
  const { window } = new JSDOM(reader.html, { runScripts: 'dangerously' })
  try {
    const values = window.workbook.sheet('登记')
    expect(values.cell('A1')).toBe(4)
    expect(values.cell('A2')).toBe(0)
    expect(() => values.cell('A3')).toThrow('未开放')
  } finally { window.close() }
  session.edit({ operationId: 'unlink', expectedRevision: session.revision, operations: [{ op: 'binding.unlink', bindingId: 'stock' }] })
  await update(12)
  expect(read()).toEqual([4, 0])
  expect(session.undo()).toBe(true)
  expect(session.undo()).toBe(true)
  expect(session.snapshot().bindings.links).toContainEqual(expect.objectContaining({ id: 'stock' }))
  await update(9)
  expect(read()).toEqual([4, 9])
})

it('keeps a parameter called window separate from a global data source', () => {
  expect(inspectProgramDataRows('function f(window){window.a=[{units:2}]}', undefined, 'module')).toEqual([])
})
