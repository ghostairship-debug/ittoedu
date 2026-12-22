// @vitest-environment node
import ExcelJS from 'exceljs'
import { JSDOM } from 'jsdom'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import type { DocumentSession } from '../../src/core/documents/DocumentSession'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyProjectEditToSession, createGlxProjectSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { executeGlxOffice } from '../../src/main/workbench/glx/GlxOffice'
import { exportGlxOriginal } from '../../src/main/workbench/glx/GlxDelivery'
import { OfficePackage } from '../../src/main/workbench/office/officePackage'
import { projectXlsxCalculation } from '../../src/main/workbench/office/xlsxContent'
import { calculateXlsxHeadless } from '../../src/main/workbench/office/xlsxHeadlessCalculation'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const shared = '报名.xlsx', independent = '报名 副本.xlsx'
const sheet = '报名'

async function edit(owner: DocumentSession, id: string, value: number) {
  const session = createGlxProjectSession(owner, { actor: 'human' })
  const block = session.snapshot().canvas.blocks.find(item => item.id === id)!
  const expectedRevision = session.revision
  await executeGlxOffice(session, 'office.edit', { path: block.path, content: {
    format: 'xlsx', edits: [{ sheet, cell: 'B2', value }],
  } }, { expectedRevision })
  expect(session.revision).toBe(expectedRevision + 1)
}

async function check(owner: DocumentSession, expected: [number, number, number]) {
  const project = modelToProjectData(owner.read().model)
  expect(project.canvas.blocks.map(item => item.path)).toEqual([shared, shared, independent])
  const { html } = await compileDelivery(project, { workbook: {
    project: bytes => projectXlsxCalculation(new OfficePackage(bytes)), calculate: calculateXlsxHeadless,
  } })
  const { window } = new JSDOM(html)
  try {
    for (const [index, id] of ['first', 'other', 'copy'].entries()) {
      const table = window.document.querySelector('[data-block="' + id + '"] table')!
      expect(table.querySelector('caption')?.textContent).toBe(sheet)
      expect(table.querySelector('th[scope="col"]')?.textContent).toBe('B')
      expect(table.querySelector('th[scope="row"]')?.textContent).toBe('2')
      expect(table.querySelector('td')?.textContent).toBe(String(expected[index]))
      expect(table.querySelectorAll('td')).toHaveLength(1)
    }
  } finally { window.close() }
}

it('keeps two shared views and an independent workbook editable and extractable after a GLX-only handoff', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-shared-workbook-'))
  const host = new DocumentHostService(path.join(directory, 'host'))
  const cold = new DocumentHostService(path.join(directory, 'cold'))
  try {
    const book = new ExcelJS.Workbook()
    book.addWorksheet(sheet).addRows([['班级', '人数'], ['乙班', 23]])
    const model = createGlxModel({ title: '报名', entry: 'index.html', files: {
      'index.html': Buffer.from('<h1>报名人数</h1>'),
      [shared]: new Uint8Array(await book.xlsx.writeBuffer()),
      '.guoling/bindings.json': Buffer.from(JSON.stringify({ links: [], publicCells: [{ path: shared, sheet, cells: ['B2'] }] })),
    } })
    const { documentId, epoch, revision } = await host.createGlx(model)
    const owner = host.registry.get(documentId)
    await applyProjectEditToSession(owner, { operationId: 'place', expectedRevision: revision, operations: [
      { op: 'block.place', block: { id: 'first', pageId: 'start', path: shared, shared: true,
        frame: { x: 10, y: 100, w: 340, h: 240, z: 1 } } },
      { op: 'block.duplicate', blockId: 'first', newBlockId: 'other' },
      { op: 'block.move', blockId: 'other', x: 380, y: 100 },
      { op: 'block.duplicate', blockId: 'first', newBlockId: 'copy', copyPath: independent },
      { op: 'block.move', blockId: 'copy', x: 750, y: 100 },
    ] }, { actor: 'human' })
    await edit(owner, 'other', 27)
    await check(owner, [27, 27, 23])
    for (const type of ['undo', 'redo'] as const) {
      expect(await owner.execute({ documentId, epoch, operationId: type, actor: 'human',
        baseRevision: owner.readIdentity().revision, mutation: { type } })).toMatchObject({ status: 'applied' })
      if (type === 'undo') await check(owner, [23, 23, 23])
    }
    const filename = path.join(directory, '报名.glx')
    await host.saveGlx(documentId, filename)
    await host.operate({ type: 'close', documentId })
    const reopened = await cold.open(filename)
    const live = cold.registry.get(reopened.documentId)
    await check(live, [27, 27, 23])
    await edit(live, 'copy', 19)
    await check(live, [27, 27, 19])
    for (const [original, expected] of [[shared, 27], [independent, 19]] as const) {
      const output = path.join(directory, original)
      await exportGlxOriginal(live, live.read(), original, output)
      const extracted = new ExcelJS.Workbook()
      await extracted.xlsx.readFile(output)
      expect(extracted.getWorksheet(sheet)!.getCell('B2').value).toBe(expected)
      expect(extracted.getWorksheet(sheet)!.getCell('A2').value).toBe('乙班')
    }
  } finally {
    await closeTestDocuments(cold)
    await closeTestDocuments(host)
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 })
  }
}, 30_000)
