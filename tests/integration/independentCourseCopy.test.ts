// @vitest-environment node
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import ExcelJS from 'exceljs'
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { openGlx } from '../../src/core/glx/container'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { importGlxMedia } from '../../src/main/workbench/glx/GlxInsert'
import { saveIndependentCourseCopy } from '../../src/main/workbench/independentCourseCopy'
import { editGlxWorkbook } from '../helpers/glxOffice'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const selected = vi.hoisted(() => ({ path: '', profile: '' }))
vi.mock('electron', () => ({ app: { getPath: () => selected.profile },
  dialog: { showSaveDialog: async () => ({ canceled: !selected.path, filePath: selected.path }) } }))

it('saves the current workbook and its interactive program as an independent GLX without saving or rebinding the original', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-independent-'))
  selected.profile = path.join(root, 'profile')
  const original = path.join(root, '原件.glx')

  const host = new DocumentHostService(path.join(root, 'journal'))
  try {
    const book = new ExcelJS.Workbook()
    const sheet = book.addWorksheet('实报')
    sheet.addRow([1, 3, { formula: 'A1*B1', result: 3 }])
    sheet.getCell('A1').dataValidation = { type: 'whole', operator: 'between', formulae: [0, 2] }
    const bytes = new Uint8Array(await book.xlsx.writeBuffer())

    const source = '实报.xlsx'
    const model = createGlxModel({ title: '课堂', files: {
      [source]: bytes, '归档.xlsx': bytes,
      'index.html': Buffer.from('<main>本期试算 <output id="total">3</output></main>'),
      '.guoling/bindings.json': Buffer.from(JSON.stringify({
        links: [{ id: 'total', from: { path: source, sheet: '实报', field: 'C1' }, to: { path: 'index.html', field: 'total' } }],
        trials: [{ id: 'trial', path: source, sheet: '实报', input: 'A1', minimum: 0, maximum: 2, outputs: ['C1'] }],
      })),
    } })
    const { documentId, epoch, revision } = await host.createGlx(model, 'test-password')
    const mediaPath = path.join(root, '开场.mp4'), mediaBytes = Buffer.alloc(131073, 27)
    await fs.writeFile(mediaPath, mediaBytes)
    await importGlxMedia(host.registry.get(documentId), mediaPath, { epoch, baseRevision: revision, pageId: 'start' })
    await fs.unlink(mediaPath)
    await host.saveGlx(documentId, original)
    await editGlxWorkbook(host, documentId, source, [{ sheet: '实报', cell: 'B1', value: 7 }])
    const before = await host.internalAPI.read(documentId)
    const copy = () => saveIndependentCourseCopy({} as BrowserWindow, host, documentId, epoch)
    selected.path = ''
    await expect(copy()).resolves.toBeNull()
    selected.path = original
    await expect(copy()).rejects.toMatchObject({ code: 'PROJECT_SAVE_TARGET_EXISTS' })
    selected.path = path.join(root, '独立')
    const saved = await copy()
    expect(saved).toEqual({ path: selected.path + '.glx', detached: 0 })
    await expect(readGlxModel(saved!.path)).rejects.toThrow()
    const container = await openGlx(saved!.path, 'test-password')
    try {
      expect(container.meta?.revision).toBe(0)
      expect(container.key.header.fileId).not.toBe(host.glx(documentId).key.header.fileId)
      expect(container.key.dek.equals(host.glx(documentId).key.dek)).toBe(false)
      const opened = await readGlxModel(saved!.path, container.key)
      const project = modelToProjectData(opened)
      expect(project.manifest.projectId).not.toBe(modelToProjectData(model).manifest.projectId)
      expect(project.files['index.html']).toContain('本期试算 <output id="total">7</output>')
      expect(project.bindings).toEqual(modelToProjectData(model).bindings)
      const ref = Object.values(opened.resources.glx!.media)[0]
      expect(Buffer.from(await container.readEntry(ref.storageRef))).toEqual(mediaBytes)
      const xlsx = await new ExcelJS.Workbook().xlsx.load(Uint8Array.from(opened.resources.assets[source]).buffer)
      expect(xlsx.getWorksheet('实报')!.getCell('B1').value).toBe(7)
    } finally { await container.close() }
    const initial = await readGlxModel(original, host.glx(documentId).key)
    expect(modelToProjectData(initial).files['index.html']).toContain('id="total">3</output>')
    const live = await host.internalAPI.read(documentId)
    expect(live).toMatchObject({ epoch, dirty: true, undoDepth: before.undoDepth, revision: before.revision, binding: { path: original } })
    expect(live.model).toEqual(before.model)
  } finally {
    await closeTestDocuments(host)
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
}, 30000)
