// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { saveFileArtifactAs } from '../../src/main/workbench/fileArtifactSaveAs'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { operateOfficeDocument } from '../../src/main/workbench/officeDocumentDesktopService'
import { readPptxPreview } from '../../src/main/workbench/officePreviewDesktopService'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { authorizeSelectedFile, authorizeWorkspaceFilesRoot } from '../../src/main/workbench/workspaceFilesDesktopService'

const desktop = vi.hoisted(() => ({
  host: undefined as DocumentHostService | undefined,
  showSaveDialog: vi.fn<() => Promise<{ canceled: boolean; filePath: string }>>(),
}))
vi.mock('electron', () => ({ dialog: { showSaveDialog: desktop.showSaveDialog }, app: {}, net: {} }))
vi.mock('../../src/main/workbench/documentHost', () => ({ documentHost: () => desktop.host }))

async function word(text: string) {
  return (await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text }] })).bytes
}
function checkText(bytes: Uint8Array, text: string) {
  expect(inspectOfficeContent(bytes, 'docx')).toMatchObject({ paragraphs: [{ text }] })
}
async function workspace() {
  const home = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'office-recovery-')))
  onTestFinished(async () => {
    desktop.showSaveDialog.mockReset()
    await fs.rm(home, { recursive: true, force: true })
  })
  const root = join(home, 'workspace')
  await fs.mkdir(root)
  desktop.host = new DocumentHostService(join(home, 'owner'))
  await authorizeWorkspaceFilesRoot(root)
  return { home, root, host: desktop.host }
}
async function openedDraft(location: 'workspace' | 'selected-file' = 'workspace') {
  const { home, root, host } = await workspace()
  const source = join(location === 'workspace' ? root : home, 'source.docx')
  await fs.writeFile(source, await word('Original'))
  if (location === 'selected-file') await authorizeSelectedFile(source)
  const office = new OfficeFileService(host)
  const { binding } = await office.edit(await office.bindWorking(source, true), { format: 'docx', operation: 'edit',
    edits: [{ type: 'paragraph', index: 0, text: 'Unsaved draft' }] }, { actor: 'human' })
  function saveAs(filePath: string) {
    desktop.showSaveDialog.mockResolvedValue({ canceled: false, filePath })
    return saveFileArtifactAs({} as never, { kind: 'office', binding, openPaths: [source] })
  }
  return { home, root, source, office, binding, saveAs }
}

it('reloads the changed PowerPoint original after Save As fails on the completed filename', async () => {
  const { root } = await workspace()
  const source = join(root, 'source.pptx'), target = join(root, 'target.pptx')
  const slides = async (title: string) => (await applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [{ title }] })).bytes
  const title = (bytes: Uint8Array) => {
    const result = inspectOfficeContent(bytes, 'pptx')
    if (result.format !== 'pptx') throw new Error('expected a presentation')
    return result.slides[0].shapes.find(shape => shape.name === 'title')?.text
  }
  await fs.writeFile(source, await slides('Opened'))
  await fs.writeFile(target, await slides('Existing target'))
  const { binding } = await readPptxPreview({ type: 'pptx-preview.open', path: source, draft: true })
  await fs.writeFile(source, await slides('New edition'))
  desktop.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: join(root, 'target') })
  await expect(saveFileArtifactAs({} as never, { kind: 'office', binding, openPaths: [source] })).rejects.toThrow()
  const reloaded = await readPptxPreview({ type: 'pptx-preview.reload', binding })
  expect(title(reloaded.bytes)).toBe('New edition')
  expect(reloaded.draftDirty).toBe(false)
  expect(title(await fs.readFile(target))).toBe('Existing target')
})

it('keeps an undone recovered Word draft when the original was replaced externally', async () => {
  const { home, root, source } = await openedDraft()
  const restart = async () => {
    await desktop.host!.artifacts.preserveOfficeDrafts()
    await desktop.host!.artifacts.releaseOfficeDrafts(false, true)
    desktop.host = new DocumentHostService(join(home, 'owner'))
    await authorizeWorkspaceFilesRoot(root)
  }
  const open = async () => (await operateOfficeDocument({ type: 'office-document.open', path: source, draft: true }))!
  await restart()
  await fs.writeFile(source, await word('External replacement'))
  const recovered = await open()
  checkText(recovered.bytes, 'Unsaved draft')
  const undone = (await operateOfficeDocument({ type: 'office-document.undo', binding: recovered.binding }))!
  checkText(undone.bytes, 'Original')
  expect(undone.draftDirty).toBe(true)
  await expect(operateOfficeDocument({ type: 'office-document.save', binding: undone.binding })).rejects.toThrow('不能覆盖')
  await expect(operateOfficeDocument({ type: 'office-document.close', path: source, discard: false })).rejects.toThrow('未保存')
  await restart()
  const reopened = await open()
  checkText(reopened.bytes, 'Original')
  expect(reopened).toMatchObject({ draftDirty: true, history: { redoDepth: 1 } })
  const copy = join(root, 'rescued.docx')
  desktop.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: copy })
  await saveFileArtifactAs({} as never, { kind: 'office', binding: reopened.binding, openPaths: [source] })
  checkText(await fs.readFile(copy), 'Original')
  checkText(await fs.readFile(source), 'External replacement')
})

it.runIf(process.platform === 'win32')('saves the edited Word copy at K.docx without writing back to K.docx', async () => {
  const { root, host } = await workspace()
  const source = join(root, 'K.docx'), target = join(root, 'K.docx')
  const office = new OfficeFileService(host)
  await fs.writeFile(source, await word('Original'))
  const { binding } = await office.edit(await office.bindWorking(source, true), { format: 'docx', operation: 'edit',
    edits: [{ type: 'paragraph', index: 0, text: 'Copy only' }] })
  desktop.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target })
  const saved = await saveFileArtifactAs({} as never, { kind: 'office', binding, openPaths: [source] })
  expect(saved).toMatchObject({ kind: 'office', snapshot: { binding: { path: target }, draftDirty: false } })
  checkText(await fs.readFile(source), 'Original')
  checkText(await fs.readFile(target), 'Copy only')
})

it.runIf(process.platform === 'win32')('honors a confirmed overwrite after the closed target changed case', async () => {
  const { root, saveAs, source } = await openedDraft()
  const prior = join(root, 'Before.docx'), target = join(root, 'before.docx')
  await fs.writeFile(prior, await word('Old version'))
  await desktop.host!.artifacts.bind(prior)
  await fs.rename(prior, target)
  expect(await saveAs(target)).toMatchObject({ kind: 'office', snapshot: { draftDirty: false } })
  checkText(await fs.readFile(target), 'Unsaved draft')
  checkText(await fs.readFile(source), 'Original')
})

it('reserves an absent target for its active and retained Word draft', async () => {
  const { root, home, host } = await workspace()
  const source = join(root, 'source.docx'), target = join(root, 'target.docx'), moved = join(root, 'moved.docx')
  const office = new OfficeFileService(host)
  await fs.writeFile(target, await word('Target'))
  await office.edit(await office.bindWorking(target, true), { format: 'docx', operation: 'edit',
    edits: [{ type: 'paragraph', index: 0, text: 'Recovered target' }] })
  await fs.rename(target, moved)
  await fs.writeFile(source, await word('Source'))
  const task = await office.edit(await office.bindWorking(source, true), { format: 'docx', operation: 'edit',
    edits: [{ type: 'paragraph', index: 0, text: 'Source edits' }] })
  const folder = await host.files.registerRoot(root)
  const copy = (operationId: string) => office.saveTaskDraft(task.binding, { operationId, workspaceId: folder.workspaceId,
    targetDirectoryId: folder.rootEntryId, name: 'target.docx' }, {})
  await expect(copy('active')).rejects.toThrow('已打开')
  await office.closeWorking(source, true)
  await host.artifacts.preserveOfficeDrafts()
  await host.artifacts.releaseOfficeDrafts(false, true)
  const current = await office.bindWorking(source, true)
  desktop.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target })
  await expect(saveFileArtifactAs({} as never, { kind: 'office', binding: current, openPaths: [source] }))
    .rejects.toMatchObject({ message: expect.stringContaining('待恢复') })
  await expect(fs.stat(target)).rejects.toMatchObject({ code: 'ENOENT' })
  await fs.rename(moved, target)
  const cold = new OfficeFileService(new DocumentHostService(join(home, 'owner')))
  checkText(await cold.readWorking(await cold.bindWorking(target, true)), 'Recovered target')
}, 20_000)

it('undoes an edit and saves a clean copy of a moved original', async () => {
  const { root } = await workspace()
  const source = join(root, 'original.docx'), moved = join(root, 'moved.docx'), copy = join(root, 'copy.docx')
  await fs.writeFile(source, await word('Original'))
  const opened = await operateOfficeDocument({ type: 'office-document.open', path: source, draft: true })
  const edited = await operateOfficeDocument({ type: 'office-document.edit', binding: opened!.binding,
    content: { format: 'docx', edits: [{ type: 'paragraph', index: 0, text: 'Revision' }] } })
  await fs.rename(source, moved)
  const undone = await operateOfficeDocument({ type: 'office-document.undo', binding: edited!.binding })
  expect(undone).toMatchObject({ draftDirty: false, history: { redoDepth: 1 } })
  desktop.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: copy })
  await saveFileArtifactAs({} as never, { kind: 'office', binding: undone!.binding, openPaths: [source] })
  checkText(await fs.readFile(copy), 'Original')
  checkText(await fs.readFile(moved), 'Original')
  await expect(fs.stat(source)).rejects.toMatchObject({ code: 'ENOENT' })
}, 20_000)

it.each(['xlsx', 'pptx'] as const)('flushes a pending %s edit after an external move before Save As', async format => {
  const { root } = await workspace()
  const source = join(root, 'original.' + format), moved = join(root, 'moved.' + format), copy = join(root, 'copy.' + format)
  const original = await applyOfficeContent(undefined, format === 'xlsx'
    ? { format, operation: 'create', sheets: [{ name: 'Sample', rows: [['Place', 'Count'], ['North', 12]] }] }
    : { format, operation: 'create', slides: [{ title: 'Original' }] })
  await fs.writeFile(source, original.bytes)
  const opened = format === 'xlsx'
    ? await operateOfficeDocument({ type: 'office-document.open', path: source, draft: true })
    : await readPptxPreview({ type: 'pptx-preview.open', path: source, draft: true })
  await fs.rename(source, moved)
  const binding = opened!.binding
  const edited = format === 'xlsx'
    ? await operateOfficeDocument({ type: 'office-document.edit', binding, content: { format, edits: [{ sheet: 'Sample', cell: 'B2', value: 16 }] } })
    : await readPptxPreview({ type: 'pptx-preview.commit', binding, bytes: new Uint8Array((await applyOfficeContent(opened!.bytes, {
      format, operation: 'edit', edits: [{ slide: 0, shape: 'title', text: 'Revised' }],
    })).bytes) })
  expect(edited?.draftDirty).toBe(true)
  desktop.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: copy })
  await saveFileArtifactAs({} as never, { kind: 'office', binding: edited!.binding, openPaths: [source] })
  const value = async (file: string) => {
    const data = inspectOfficeContent(await fs.readFile(file), format)
    if (data.format === 'xlsx') return data.sheets[0].cells.find(cell => cell.cell === 'B2')?.value
    if (data.format === 'pptx') return data.slides[0].shapes.find(shape => shape.name === 'title')?.text
  }
  expect(await value(copy)).toBe(format === 'xlsx' ? 16 : 'Revised')
  expect(await value(moved)).toBe(format === 'xlsx' ? 12 : 'Original')
  await expect(fs.stat(source)).rejects.toMatchObject({ code: 'ENOENT' })
}, 20_000)

it('rescues an individually selected Word draft after a move without authorizing its parent directory', async () => {
  const { home, root, source, office, binding, saveAs } = await openedDraft('selected-file')
  const moved = join(root, 'moved.docx'), copy = join(root, 'copy.docx')
  await fs.rename(source, moved)
  const outside = join(home, 'outside.docx')
  await expect(saveAs(outside)).rejects.toThrow()
  await expect(fs.stat(outside)).rejects.toMatchObject({ code: 'ENOENT' })
  // Adding an extension did not give the picker permission to overwrite moved.docx.
  await expect(saveAs(join(root, 'moved'))).rejects.toThrow()
  checkText(await office.readWorking(binding), 'Unsaved draft')
  await expect(saveAs(copy)).resolves.toMatchObject({ kind: 'office', snapshot: { binding: { path: copy }, draftDirty: false } })
  checkText(await fs.readFile(copy), 'Unsaved draft')
  checkText(await fs.readFile(moved), 'Original')
  await expect(fs.stat(source)).rejects.toMatchObject({ code: 'ENOENT' })
}, 20_000)

it.each(['save', 'save as'] as const)('keeps the Word draft when another editor replaces the result of %s before readback', async action => {
  const { root, source, office, binding, saveAs } = await openedDraft()
  const target = action === 'save' ? source : join(root, 'copy.docx')
  const external = join(root, 'external.docx')
  await fs.writeFile(external, await word('External version'))
  const rename = fs.rename.bind(fs), publish = (action === 'save' ? fs.rename : fs.link).bind(fs)
  let replaced = false
  const hook = vi.spyOn(fs, action === 'save' ? 'rename' : 'link').mockImplementation(async (from, to) => {
    await publish(from, to)
    if (to === target && !replaced) {
      await rename(external, target)
      replaced = true
    }
  })
  let outcome: unknown
  try {
    const result = action === 'save' ? office.saveWorking(binding) : saveAs(target)
    outcome = await result.then(() => 'saved', error => error)
  } finally { hook.mockRestore() }
  expect(replaced).toBe(true)
  checkText(await fs.readFile(target), 'External version')
  expect(outcome).toMatchObject({ code: 'tool-outcome-unknown' })
  expect(office.isDraftDirty(source)).toBe(true)
  checkText(await office.readWorking(binding), 'Unsaved draft')
  // The pending history entry from a replaced save must not block a later open.
  await office.closeWorking(source, true)
  const reopened = await office.bindWorking(target, true)
  await office.history(reopened)
  checkText(await office.readWorking(reopened), 'External version')
}, 20_000)
