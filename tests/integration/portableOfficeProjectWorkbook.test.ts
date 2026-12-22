// @vitest-environment node
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { createGlxModel, createGlxBytes } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { documentHost } from '../../src/main/workbench/documentHost'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { previewOfficeCopy, saveIndependentCourseCopy } from '../../src/main/workbench/independentCourseCopy'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { readGlxWorkbook, workspaceEmbeddedWorkbooks } from '../../src/main/workbench/workspaceEmbeddedReferences'
import { authorizeWorkspaceFilesRoot } from '../../src/main/workbench/workspaceFilesDesktopService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { workbookAnchorWriter } from '../../src/main/workbench/office/workbookAnchor'
import { editGlxWorkbook } from '../helpers/glxOffice'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const selected = vi.hoisted(() => ({ path: '', profile: '' }))
vi.mock('electron', () => ({ app: { getPath: () => selected.profile, isPackaged: false, getAppPath: () => selected.profile },
  shell: {}, dialog: { showSaveDialog: async () => ({ canceled: false, filePath: selected.path }) } }))


function withBooks(files: Record<string, Uint8Array>) {
  const blocks = Object.keys(files).filter(name => /\.xlsx$/i.test(name)).map((path, index) => ({
    path, id: 'book' + index, pageId: 'start', frame: { x: index * 320, y: 0, w: 320, h: 240, z: index + 1 },
  }))
  return createGlxModel({ title: '报名', files: { ...files,
    '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks, cameras: [], states: [] })) } })
}

it('shares only the selected external workbook in a copy or in the live project, with one undo and a cold reopen', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'portable-project-book-'))
  selected.profile = path.join(root, 'profile')
  const docs = documentHost()
  try {
    const directory = path.join(root, '课堂')
    await fs.mkdir(directory)
    const file = (name: string) => path.join(directory, name)
    await authorizeWorkspaceFilesRoot(directory)

    const name = '统计.xlsx', sheet = '报名', cell = 'A1'
    const files: Record<string, Uint8Array> = {}
    for (const label of ['甲', '乙']) {
      const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{ name: sheet, rows: [[18, label]] }] })
      files[label + '/' + name] = bytes
    }
    const initialA = await docs.createGlx(withBooks(files))
    const [first, second] = workspaceEmbeddedWorkbooks({ snapshot: () => modelToProjectData(initialA.model) })
    const shifted = await editGlxWorkbook(docs, initialA.documentId, first.assetId, [
      { type: 'insertRows', sheet, index: 1, count: 1 }, { sheet, cell, value: 18 },
    ])
    await fs.writeFile(file('A.glx'), await createGlxBytes(shifted))
    const originals: Record<string, Uint8Array> = {}
    async function place(format: 'docx' | 'pptx') {
      const text = '甲 18，乙 18，待核 18'
      let { bytes } = await applyOfficeContent(undefined, format === 'docx'
        ? { operation: 'create', format, blocks: [{ type: 'paragraph', text }] }
        : { operation: 'create', format, slides: [{ title: '甲 18' }] })
      const [p] = inspectOfficeFields(bytes).paragraphs
      const sources = format === 'docx' ? [first, second, first] : [first]
      for (const [i, embedded] of sources.entries()) {
        const anchor = i === 2 ? { sheet, cell, from: 1, prefix: 'different-branch' } : { sheet, cell, from: 0 }
        bytes = applyOfficeFields(bytes, { type: 'bind', paragraphId: p.id, start: [2, 7, 13][i], text: '18', value: '18',
          source: { path: 'A.glx', embedded, anchor, sheet, cell, mode: 'live' } }).bytes
      }

      const name = '通知.' + format
      originals[name] = bytes
      return name
    }
    const word = await place('docx'), slides = await place('pptx')
    await fs.writeFile(file('B.glx'), await createGlxBytes(withBooks(originals)))
    const { documentId, epoch } = await docs.open(file('B.glx'))
    const { groups, skipped, revision } = await previewOfficeCopy(docs, documentId, epoch, directory)
    expect(groups.map(item => item.embedded)).toEqual([first, second])
    expect(groups[0].consumers.map(item => item.count)).toEqual([1, 1])
    expect(groups[0].consumers[0].locations[0]).toContain('报名!A2')
    expect(skipped).toMatchObject([{ count: 1, reason: expect.stringContaining('无法确认') }])
    selected.path = file('联动副本.glx')
    const receipt = await saveIndependentCourseCopy({} as BrowserWindow, docs, documentId, epoch,
      { directory, revision, selected: [groups[0].id] })
    expect(receipt).toMatchObject({ converted: 2, remaining: 2 })
    const original = await docs.internalAPI.read(documentId)
    expect(inspectOfficeFields(original.model.resources.assets[word]).fields).toHaveLength(3)

    // A separate, unsaved edit must survive the conversion and its undo.
    const originalData = modelToProjectData(original.model)
    const page = originalData.deck.pages[0].path
    const scope = { documentId, epoch, baseRevision: revision }
    await operateGlx(docs, undefined!, { ...scope, type: 'source', path: page, source: '<p>刚改的标题</p>' })
    const embed = { ...scope, type: 'embed-office-links', directory, selected: [groups[0].id] }
    await expect(operateGlx(docs, undefined!, embed)).rejects.toThrow('工程已更新')
    const before = await docs.internalAPI.read(documentId)
    await operateGlx(docs, undefined!, { ...embed, baseRevision: before.revision })
    const after = await docs.internalAPI.read(documentId)
    expect(after).toMatchObject({ dirty: true, binding: original.binding, undoDepth: before.undoDepth + 1 })
    const live = modelToProjectData(after.model)
    expect(live.manifest.projectId).toBe(originalData.manifest.projectId)
    expect(live.files[page]).toBe('<p>刚改的标题</p>')
    expect(live.bindings.links.map(link => link.to.path).sort()).toEqual([word, slides].sort())
    expect(inspectOfficeFields(after.model.resources.assets[word]).fields)
      .toMatchObject([{ source: { embedded: second } }, { source: { embedded: first } }])
    const history = async (type: 'undo' | 'redo') => {
      const baseRevision = docs.registry.get(documentId).readIdentity().revision
      const result = await docs.internalAPI.dispatch({ documentId, epoch, baseRevision, actor: 'human',
        operationId: 'external-' + type, mutation: { type } })
      if ('code' in result) throw new Error(result.message)
    }
    await history('undo')
    const restored = modelToProjectData((await docs.internalAPI.read(documentId)).model)
    expect(restored.files[page]).toBe('<p>刚改的标题</p>')
    expect(restored.files[name]).toBeUndefined()
    expect(restored.bindings.links).toEqual([])
    expect(inspectOfficeFields(restored.files[word] as Uint8Array).fields).toHaveLength(3)
    await history('redo')
    await docs.internalAPI.save(documentId)
    await fs.rename(file('A.glx'), file('已移走.glx'))
    const cold = new DocumentHostService(path.join(root, 'cold'))
    try {
      const reopened = await cold.open(file('B.glx'))
      const data = modelToProjectData(reopened.model)
      expect(data.bindings.links).toEqual(live.bindings.links)
      expect(data.manifest.projectId).toBe(originalData.manifest.projectId)
      const edited = await editGlxWorkbook(cold, reopened.documentId, name, [{ sheet, cell: 'A2', value: 27 }])
      expect(inspectOfficeFields(edited.resources.assets[word]).paragraphs[0].text).toBe('甲 27，乙 18，待核 18')
      expect(inspectOfficeFields(edited.resources.assets[slides]).paragraphs[0].text).toBe('甲 27')
    } finally { await closeTestDocuments(cold) }

    const { model: copied, documentId: copyId } = await docs.open(selected.path)
    const project = modelToProjectData(copied)
    const books = Object.keys(project.files).filter(name => /\.xlsx$/i.test(name))
    expect(books).toEqual([name])
    expect(project.files[name]).toEqual(shifted.resources.assets[first.assetId])
    for (const id of [word, slides]) expect(project.bindings.links.filter(link => link.to.path === id).map(link => link.from))
      .toEqual([{ path: name, sheet, field: 'A2' }])
    expect(inspectOfficeFields(copied.resources.assets[word]).fields).toMatchObject([{ source: { embedded: second } }, { source: { embedded: first } }])
    const changed = await editGlxWorkbook(docs, copyId, name, [{ sheet, cell: 'A2', value: 24 }])
    expect(inspectOfficeFields(changed.resources.assets[word]).paragraphs[0].text).toBe('甲 24，乙 18，待核 18')
    expect(inspectOfficeFields(changed.resources.assets[slides]).paragraphs[0].text).toBe('甲 24')
    expect(inspectOfficeFields((await docs.internalAPI.read(documentId)).model.resources.assets[word]).paragraphs[0].text)
      .toBe('甲 18，乙 18，待核 18')
  } finally { await closeTestDocuments(docs); await fs.rm(root, { recursive: true, force: true }) }
}, 30_000)

it('keeps the right class when the linked GLX already contains two equal readings after a source insertion', async ({ onTestFinished }) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'portable-adopted-book-'))
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }))
  selected.profile = path.join(root, 'profile')
  selected.path = path.join(root, '联动副本.glx')
  const sheet = '名单', name = '名单.xlsx', cell = 'B3'
  const docs = new DocumentHostService(selected.profile)
  onTestFinished(() => closeTestDocuments(docs))
  const [xlsx, docx] = await Promise.all([
    applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{ name: sheet, rows: [['班级', '人数'], ['乙', 23]] }] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [{ type: 'paragraph', text: '乙班23人' }] }),
  ])

  const initial = await docs.createGlx(withBooks({ [name]: xlsx.bytes }))
  const changed = await editGlxWorkbook(docs, initial.documentId, name, [
    { type: 'insertRows', sheet, index: 2, count: 1 }, { sheet, cell: 'A2', value: '甲' }, { sheet, cell: 'B2', value: 23 },
  ])
  const reader = { snapshot: () => modelToProjectData(changed) }
  const [embedded] = workspaceEmbeddedWorkbooks(reader)
  const book = readGlxWorkbook(reader, embedded)
  const origin = { path: 'A.glx', embedded, mode: 'live' } as const
  const anchor = workbookAnchorWriter(book.workbookMoves)({ sheet, cell })
  const { bytes } = applyOfficeFields(docx.bytes, { type: 'bind', paragraphId: 'p0', start: 2, text: '23', value: '23',
    source: { ...origin, sheet, cell, anchor } })

  const word = '通知.docx'
  const model = { ...changed, resources: { ...changed.resources, assets: { ...changed.resources.assets, [word]: bytes } } }
  const { documentId, epoch } = await docs.createGlx(model)
  // No workspace is available. The workbook and the correct anchor basis must travel with B.
  const { groups, revision } = await previewOfficeCopy(docs, documentId, epoch)
  expect(groups).toMatchObject([{ kind: 'embedded', consumers: [{ locations: [expect.stringContaining('名单!B3')] }] }])
  await saveIndependentCourseCopy({} as BrowserWindow, docs, documentId, epoch, { revision, selected: [groups[0].id] })

  const copy = await docs.open(selected.path)
  expect(modelToProjectData(copy.model).bindings.links.map(item => item.from)).toMatchObject([{ sheet, field: 'B3' }])
  for (const [address, value, expected] of [['B2', 21, '乙班23人'], ['B3', 25, '乙班25人']] as const) {
    const updated = await editGlxWorkbook(docs, copy.documentId, name, [{ sheet, cell: address, value }])
    expect(inspectOfficeFields(updated.resources.assets[word]).paragraphs[0].text).toBe(expected)
  }
}, 20_000)
