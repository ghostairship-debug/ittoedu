// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import { compileDelivery } from '../../../src/core/delivery'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { applyOfficeContent } from '../../../src/main/workbench/office/OfficeContentService'
import { OfficePackage } from '../../../src/main/workbench/office/officePackage'
import { projectXlsxCalculation } from '../../../src/main/workbench/office/xlsxContent'
import { calculateXlsxHeadless } from '../../../src/main/workbench/office/xlsxHeadlessCalculation'
import { testDocumentHosts } from '../../helpers/closeTestDocuments'

it('publishes only explicitly selected workbook cells to the offline reader after undo, redo and cold open', async () => {
  const root = await mkdtemp(join(tmpdir(), 'glx-reader-cells-'))
  const hosts = testDocumentHosts(), runId = 'publish'
  const host = hosts.track(new DocumentHostService(join(root, 'host')))
  onTestFinished(async () => {
    await host.tools.stop(runId)
    await hosts.close()
    await rm(root, { recursive: true, force: true })
  })
  const path = 'originals/报名登记.xlsx', sheet = '报名'
  const { bytes } = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
    sheets: [{ name: sheet, rows: [['场次', 'private-contact', '余位'], ['第一场', 37, 13]] }] })
  await writeFile(join(root, 'source.xlsx'), bytes)
  const { documentId, epoch } = await host.createGlx(createGlxModel({ title: '登记' }))
  await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { workspaceRoot: root, permission: 'workspace' } })
  const session = host.registry.get(documentId)
  const draft = () => modelToProjectData(session.read().model)
  const edit = (operationId: string, operations: object[]) => host.tools.execute(runId, operationId,
    { name: 'project.edit', input: { operationId, expectedRevision: session.readIdentity().revision, operations } })
  const publish = (cells: string[]) => ({ op: 'workbook.publish', path, sheet, cells })
  const applied = { kind: 'read', data: { documentId, status: 'applied' } }
  expect(await host.tools.execute(runId, 'copy', { name: 'file.write',
    input: { source: 'project', mode: 'create', from: 'source.xlsx', path } })).toMatchObject(applied)
  expect(await edit('place', [{ op: 'block.place', block: { path, id: 'signup', pageId: 'start',
    frame: { x: 10, y: 20, w: 300, h: 150, z: 1 } } }])).toMatchObject(applied)
  const workbook = { project: (data: Uint8Array) => projectXlsxCalculation(new OfficePackage(data)), calculate: calculateXlsxHeadless }
  await expect(compileDelivery(draft(), { workbook })).rejects.toThrow(/报名登记\.xlsx.*单元格/)
  expect(await edit('count', [publish(['B2'])])).toMatchObject(applied)
  const cells = ['B2', 'XFD1048576', 'C2', 'C1', 'A2', 'A1']
  expect(await edit('labels', [publish([...cells, 'A1'])])).toMatchObject(applied)
  const history = (type: 'undo' | 'redo') => session.execute({ documentId, epoch, baseRevision: session.readIdentity().revision,
    operationId: type, actor: 'human', mutation: { type } })
  await history('undo')
  expect(draft().bindings.publicCells?.flatMap(view => view.cells)).toEqual(['B2'])
  await history('redo')
  const file = join(root, '登记.glx')
  await host.saveGlx(documentId, file)
  const cold = hosts.track(new DocumentHostService(join(root, 'cold')))
  const project = modelToProjectData((await cold.open(file)).model)
  expect(project.bindings.publicCells?.flatMap(view => view.cells)).toEqual(cells)
  const { html } = await compileDelivery(project, { workbook })
  expect(html).not.toContain('private-contact')
  const { window } = new JSDOM(html, { runScripts: 'dangerously' })
  try {
    const published = window.workbook.sheet(sheet)
    expect(published.cell('A1')).toBe('场次')
    expect(published.cell('B2')).toBe(37)
    expect(() => published.cell('B1')).toThrow()
    const table = window.document.querySelector<HTMLTableElement>('[data-block="signup"] > table')!
    expect(table.caption?.textContent).toBe(sheet)
    expect(Array.from(table.rows, row => Array.from(row.cells, cell => cell.textContent))).toEqual([
      ['', 'A', 'B', 'C', 'XFD'],
      ['1', '场次', '', '余位', ''],
      ['2', '第一场', '37', '13', ''],
      ['1048576', '', ''],
    ])
    expect(table.rows[3].cells[1].colSpan).toBe(3)
    expect(table.rows[2].cells[2].title).toBe('B2')
  } finally { window.close() }
}, 30000)
