// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import sharp from 'sharp'
import { AgentFileOutcomeUnknown } from '../../src/core/tools/AgentFileTools'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import * as journal from '../../src/main/workbench/documentJournal'
import { saveFileArtifactAs } from '../../src/main/workbench/fileArtifactSaveAs'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { MediaFileDraft } from '../../src/renderer/documentFiles/media/mediaFileDraft'
import type { OfficeContentRequest } from '../../src/shared/workbench/officeFiles'
import type { FileArtifactSaveAsRequest } from '../../src/shared/workbench/fileArtifactSaveAs'
import { makeGlb } from './fixtures/makeGlb'

const desktop = vi.hoisted(() => ({
  host: undefined as DocumentHostService | undefined,
  authorize: vi.fn<typeof import('../../src/main/workbench/workspaceFilesDesktopService').assertAuthorizedWorkspacePath>(filename => fs.realpath(filename)),
  showSaveDialog: vi.fn<() => Promise<{ canceled: boolean; filePath?: string }>>(),
}))
vi.mock('electron', () => ({ dialog: { showSaveDialog: desktop.showSaveDialog }, app: {}, net: {} }))
vi.mock('../../src/main/workbench/documentHost', () => ({ documentHost: () => desktop.host }))
vi.mock('../../src/main/workbench/workspaceFilesDesktopService', () => ({ assertAuthorizedWorkspacePath: desktop.authorize }))
const roots: string[] = []
afterEach(async () => {
  desktop.showSaveDialog.mockReset()
  desktop.authorize.mockReset()
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true })
})

async function workspace() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'artifact-save-as-'))
  roots.push(directory)
  desktop.host = new DocumentHostService(path.join(directory, 'owner'))
  return { directory: await fs.realpath(directory), host: desktop.host }
}

it.each(['docx', 'xlsx', 'pptx'] as const)('copies the current %s draft and keeps subsequent saves on the new path', async format => {
  const { directory, host } = await workspace()
  const source = path.join(directory, `source.${format}`), target = path.join(directory, `copy.${format}`)
  const initial: OfficeContentRequest = format === 'docx' ? { format, operation: 'create', blocks: [{ type: 'paragraph', text: 'Original' }] }
    : format === 'xlsx' ? { format, operation: 'create', sheets: [{ name: 'Sheet1', rows: [['Original']] }] }
      : { format, operation: 'create', slides: [{ title: 'Original' }] }
  const edit = (text: string): Extract<OfficeContentRequest, { operation: 'edit' }> => format === 'docx' ? { format, operation: 'edit', edits: [{ type: 'paragraph', index: 0, text }] }
    : format === 'xlsx' ? { format, operation: 'edit', edits: [{ sheet: 'Sheet1', cell: 'A1', value: text }] }
      : { format, operation: 'edit', edits: [{ slide: 0, shape: 'title', text }] }
  await fs.writeFile(source, (await applyOfficeContent(undefined, initial)).bytes)
  const office = new OfficeFileService(host)
  const original = await office.bindWorking(source, true)
  const draft = await office.edit(original, edit('Unsaved draft'))
  const request: FileArtifactSaveAsRequest = { kind: 'office', binding: draft.binding, openPaths: [source] }
  desktop.showSaveDialog.mockResolvedValueOnce({ canceled: true })
  await expect(saveFileArtifactAs({} as never, request)).resolves.toBeNull()
  expect(office.isDraftDirty(source)).toBe(true)
  desktop.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target })
  const copy = await saveFileArtifactAs({} as never, request)
  if (copy?.kind !== 'office') throw new Error('expected Office save receipt')
  expect(copy.snapshot).toMatchObject({ binding: { path: target }, draftDirty: false })
  expect(JSON.stringify(inspectOfficeContent(await fs.readFile(target), format))).toContain('Unsaved draft')
  expect(JSON.stringify(inspectOfficeContent(await fs.readFile(source), format))).toContain('Original')
  const continued = await office.edit(copy.snapshot.binding, edit('Continued in copy'))
  await office.saveWorking(continued.binding)
  expect(JSON.stringify(inspectOfficeContent(await fs.readFile(target), format))).toContain('Continued in copy')
  expect(JSON.stringify(inspectOfficeContent(await fs.readFile(source), format))).toContain('Original')
}, 20_000)

it('rescues the shared Office draft as a copy after a disk conflict without replacing the external original', async () => {
  const { directory, host } = await workspace()
  const source = path.join(directory, '通知.docx'), target = path.join(directory, '另存.docx')
  const original = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
    { type: 'paragraph', text: '周一' }, { type: 'paragraph', text: '东门' },
  ] })
  await fs.writeFile(source, original.bytes)
  const office = new OfficeFileService(host), opened = await office.bindWorking(source, true)
  const human = await office.edit(opened, { format: 'docx', operation: 'edit', edits: [
    { type: 'paragraph', index: 0, text: '周二' },
  ] }, { actor: 'human' })
  const draft = await office.edit(human.binding, { format: 'docx', operation: 'edit', edits: [
    { type: 'paragraph', index: 1, text: '南门' },
  ] }, { actor: 'ai' })
  const external = await applyOfficeContent(original.bytes, { format: 'docx', operation: 'edit', edits: [
    { type: 'paragraph', index: 0, text: '外部改为周三' },
  ] })
  await fs.writeFile(source, external.bytes)
  await expect(office.saveWorking(draft.binding)).rejects.toThrow('磁盘文件已改变')
  await host.artifacts.bind(source)
  const request: FileArtifactSaveAsRequest = { kind: 'office', binding: draft.binding, openPaths: [source] }
  // An existing file reached by adding the extension has no overwrite confirmation.
  const occupied = path.join(directory, '已有文件')
  await fs.writeFile(occupied + '.docx', original.bytes)
  desktop.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: occupied })
  await expect(saveFileArtifactAs({} as never, request)).rejects.toThrow()
  expect(office.isDraftDirty(source)).toBe(true)
  await expect(office.saveWorking(draft.binding)).rejects.toThrow('磁盘原件已改变')
  desktop.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target })
  const copy = await saveFileArtifactAs({} as never, request)
  expect(copy).toMatchObject({ kind: 'office', snapshot: { binding: { path: target }, draftDirty: false } })
  expect(inspectOfficeContent(await fs.readFile(target), 'docx')).toMatchObject({ paragraphs: [{ text: '周二' }, { text: '南门' }] })
  expect(inspectOfficeContent(await fs.readFile(source), 'docx')).toMatchObject({ paragraphs: [{ text: '外部改为周三' }, { text: '东门' }] })
}, 20_000)

it('distinguishes the original, an open target and an incompatible extension before writing a copy', async () => {
  const { directory, host } = await workspace()
  const source = path.join(directory, '原图.png'), other = path.join(directory, '另一个窗口.png')
  await fs.writeFile(source, await sharp({ create: { width: 80, height: 40, channels: 3, background: '#ffffff' } }).png().toBuffer())
  const binding = await host.artifacts.bind(source)
  for (const [filePath, message] of [[source, '所选文件就是原件。'], [other, '目标文件已在工作台打开。'],
    [path.join(directory, '副本.jpg'), '此文件应保存为 .png。']] as const) {
    desktop.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath })
    await expect(saveFileArtifactAs({} as never, {
      kind: 'media', binding, openPaths: [source, other], operations: [{ type: 'image.rotate', degrees: 90 }],
    })).rejects.toMatchObject({ name: 'DesktopOperationError', title: '另存为未完成', message, suggestion: expect.stringContaining('请') })
  }
  await expect(sharp(source).metadata()).resolves.toMatchObject({ width: 80, height: 40 })
  await expect(fs.stat(other)).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each(['png', 'docx', 'pptx'] as const)('keeps a newer %s target when Save As waits for file access', async format => {
  const { directory, host } = await workspace()
  const source = path.join(directory, 'source.' + format), target = path.join(directory, 'copy.' + format)
  const content = async (value: number) => {
    if (format === 'png') return sharp({ create: { width: value, height: 40, channels: 3, background: '#ffffff' } }).png().toBuffer()
    const text = 'Class ' + value
    return (await applyOfficeContent(undefined, format === 'docx'
      ? { format, operation: 'create', blocks: [{ type: 'paragraph', text }] }
      : { format, operation: 'create', slides: [{ title: text }] })).bytes
  }
  const officeText = async (filename: string) => {
    if (format === 'png') throw new Error('expected an Office file')
    const file = inspectOfficeContent(await fs.readFile(filename), format)
    if (file.format === 'docx') return file.paragraphs[0].text
    if (file.format === 'pptx') return file.slides[0].shapes.find(shape => shape.name === 'title')?.text
  }
  await fs.writeFile(source, await content(80))
  await fs.writeFile(target, await content(90))
  const external = await content(120)
  const office = new OfficeFileService(host)
  const request: FileArtifactSaveAsRequest = format === 'png'
    ? { kind: 'media', binding: await host.artifacts.bind(source), openPaths: [source], operations: [{ type: 'image.rotate', degrees: 90 }] }
    : { kind: 'office', openPaths: [source], binding: (await office.edit(await office.bindWorking(source, true), format === 'docx'
      ? { format, operation: 'edit', edits: [{ type: 'paragraph', index: 0, text: 'Unsaved draft' }] }
      : { format, operation: 'edit', edits: [{ slide: 0, shape: 'title', text: 'Unsaved draft' }] })).binding }
  desktop.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target })
  let saving!: ReturnType<typeof saveFileArtifactAs>
  await host.fileCoordinator.withFileOperation(async () => {
    const queued = vi.spyOn(host.fileCoordinator, 'withFileAccess')
    try {
      saving = saveFileArtifactAs({} as never, request)
      await vi.waitFor(() => expect(queued).toHaveBeenCalled(), { interval: 5 })
      await fs.writeFile(target, external)
    } finally { queued.mockRestore() }
  })
  await expect.soft(saving.then(result => result?.kind)).rejects.toThrow(/改变|变化|已更新/)
  if (request.kind === 'media') {
    expect(await sharp(target).metadata()).toMatchObject({ width: 120, height: 40 })
    expect(await sharp(source).metadata()).toMatchObject({ width: 80, height: 40 })
  } else {
    expect(await officeText(target)).toBe('Class 120')
    expect(office.isDraftDirty(source)).toBe(true)
    expect(await officeText(source)).toBe('Class 80')
  }
  // A fresh selection approves the new target and still has the user's pending edits.
  desktop.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target })
  await expect(saveFileArtifactAs({} as never, request)).resolves.toMatchObject({ kind: request.kind, snapshot: { binding: { path: target } } })
  if (request.kind === 'media') expect(await sharp(target).metadata()).toMatchObject({ width: 40, height: 80 })
  else expect(await officeText(target)).toBe('Unsaved draft')
}, 20_000)

it('keeps an external replacement published during the last target version read', async () => {
  const { directory, host } = await workspace()
  const image = (width: number) => sharp({ create: { width, height: 40, channels: 3, background: '#ffffff' } }).png().toBuffer()
  const source = path.join(directory, 'photo.png'), target = path.join(directory, 'copy.png')
  const external = path.join(directory, 'external.png')
  await fs.writeFile(source, await image(80))
  await fs.writeFile(target, await image(90))
  await fs.writeFile(external, await image(120))
  const binding = await host.artifacts.bind(source)
  desktop.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target })
  let staged = false, replaced = false
  const chmod = fs.chmod.bind(fs), readVersion = journal.readDocumentFileVersion
  const staging = vi.spyOn(fs, 'chmod').mockImplementation(async (...args) => {
    await chmod(...args)
    if (path.basename(String(args[0])).startsWith('.copy.png.')) staged = true
  })
  const reading = vi.spyOn(journal, 'readDocumentFileVersion').mockImplementation(async (...args) => {
    const version = await readVersion(...args)
    if (staged && !replaced && args[0] === target) {
      await fs.rename(external, target)
      replaced = true
    }
    return version
  })
  try {
    await expect(saveFileArtifactAs({} as never, {
      kind: 'media', binding, openPaths: [source], operations: [{ type: 'image.rotate', degrees: 90 }],
    }).then(result => result?.kind)).rejects.toThrow(/改变|变化|已更新/)
    expect(replaced).toBe(true)
    expect(await sharp(target).metadata()).toMatchObject({ width: 120, height: 40 })
  } finally { reading.mockRestore(); staging.mockRestore() }
})

const photo = (background: string, width = 80, height = 40) =>
  sharp({ create: { width, height, channels: 3, background } }).png().toBuffer()
async function pixels(filename: string) {
  const { info, data } = await sharp(await fs.readFile(filename)).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  return [info.width, info.height, ...data.subarray(0, 3)]
}
const rotate = { type: 'image.rotate', degrees: 90 } as const

async function rotatedDraft(original?: Uint8Array) {
  const { directory, host } = await workspace()
  const source = path.join(directory, 'original.png')
  await fs.writeFile(source, original ?? await photo('blue'))
  const binding = await host.artifacts.bind(source)
  const media = host.artifacts.media
  let error: unknown
  const failure = (cause: unknown): never => { error = cause; throw cause }
  const draft = new MediaFileDraft(await media.open(binding), {
    preview: (key, operations) => media.preview(key, operations),
    release: key => media.release(key),
    reload: key => media.open(key),
    save: (key, operations) => media.save(key, operations).catch(failure),
    saveAs: async (binding, operations) => {
      const result = await saveFileArtifactAs({} as never, { kind: 'media', binding, operations: [...operations], openPaths: [source] }).catch(failure)
      return result?.kind === 'media' ? result.snapshot : null
    },
  })
  await draft.apply(rotate)
  expect(draft.read().preview.content).toMatchObject({ width: 40, height: 80 })
  return { directory, host, source, binding, draft, lastError: () => error }
}

it('keeps the moved image session and undoes the flip on the opened pixels after an external change', async () => {
  const original = await sharp(await photo('blue')).composite([{ input: await photo('lime', 80, 20), top: 20, left: 0 }]).png().toBuffer()
  const { host, directory, draft } = await rotatedDraft(original)
  const folder = await host.files.registerRoot(directory)
  const entries = await host.files.listChildren({ workspaceId: folder.workspaceId, directoryEntryId: folder.rootEntryId })
  const entry = entries.entries.find(row => row.name === 'original.png')
  if (entry?.status !== 'accessible') throw Error('Missing test image')
  const updated = host.artifacts.subscribeBindings(event => draft.rebind(event.binding))
  const rename = await host.files.rename({ workspaceId: folder.workspaceId, operationId: 'move-image',
    sourceEntryId: entry.entryId, name: 'renamed.png' })
  updated()
  expect(rename.status).toBe('success')
  const source = path.join(directory, 'renamed.png'), target = path.join(directory, 'copy.png')
  expect(draft.read().base.binding.path).toBe(source)
  await fs.writeFile(source, await photo('red'))
  await draft.apply({ type: 'image.flip', direction: 'horizontal' })
  expect(draft.read().operations).toHaveLength(2)
  await draft.undo()
  expect(draft.read()).toMatchObject({ operations: [rotate], previewReady: true, error: null })
  desktop.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target })
  expect(await draft.save(true)).toMatchObject({ binding: { path: target } })
  expect(await pixels(source)).toEqual([80, 40, 255, 0, 0])
  expect(await pixels(target)).toEqual([40, 80, 0, 255, 0])
})

it('can still save the displayed preview after a competing edit at original-save acknowledgement', async () => {
  const { host, directory, source, draft, lastError } = await rotatedDraft()
  const changed = vi.spyOn(host.files, 'acknowledgeDocumentSave').mockImplementationOnce(async () => {
    await fs.writeFile(source, await photo('red'))
    return false
  })
  try { expect(await draft.save()).toBeNull() } finally { changed.mockRestore() }
  expect(lastError()).toBeInstanceOf(AgentFileOutcomeUnknown)
  const target = path.join(directory, 'rescued.png')
  desktop.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target })
  expect(await draft.save(true)).toMatchObject({ binding: { path: target } })
  expect(await pixels(target)).toEqual([40, 80, 0, 0, 255])
  expect(await pixels(source)).toEqual([80, 40, 255, 0, 0])
})

it.each(['changes', 'moves'])('rescues only the authorized image preview after the original %s', async mode => {
  const { directory, host, source, binding, draft, lastError } = await rotatedDraft()
  const copies = path.join(directory, 'copies'), target = path.join(copies, 'C.png')
  await fs.mkdir(copies)
  const { WorkspaceFilesDesktopService } = await vi.importActual<typeof import('../../src/main/workbench/workspaceFilesDesktopService')>(
    '../../src/main/workbench/workspaceFilesDesktopService')
  const access = new WorkspaceFilesDesktopService(host.files)
  await access.authorizeSelectedFile(source)
  desktop.authorize.mockImplementation((...args) => access.assertAuthorizedPath(...args))
  const moved = path.join(directory, 'moved.png')
  if (mode === 'moves') await fs.rename(source, moved)
  else await fs.writeFile(source, await photo('red'))
  expect(await draft.save()).toBeNull()
  expect(draft.captureCopyDraft().operations).toEqual([rotate])
  desktop.showSaveDialog.mockResolvedValue({ canceled: false, filePath: target })
  // Permission to open the original alone does not grant its directory.
  expect(await draft.save(true)).toBeNull()
  expect(lastError()).toMatchObject({ name: 'DesktopOperationError', message: '所选文件夹不可用。' })
  await expect(fs.stat(target)).rejects.toMatchObject({ code: 'ENOENT' })
  await access.authorizeRoot(copies)
  await expect(access.assertAuthorizedPath(directory)).rejects.toThrow()
  await expect(saveFileArtifactAs({} as never, { kind: 'media', binding, openPaths: [source],
    operations: [{ type: 'image.flip', direction: 'horizontal' }] })).rejects.toThrow()
  await expect(fs.stat(target)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await draft.save(true)).toMatchObject({ binding: { path: target } })
  expect(draft.captureCopyDraft().operations).toEqual([])
  expect(await pixels(target)).toEqual([40, 80, 0, 0, 255])
  if (mode === 'moves') {
    await expect(fs.stat(source)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await pixels(moved)).toEqual([80, 40, 0, 0, 255])
  } else expect(await pixels(source)).toEqual([80, 40, 255, 0, 0])
})

it.each(['original', 'new', 'overwrite'])('retains the image draft if another editor replaces the %s file before readback', async mode => {
  const { directory, source, binding, draft, lastError } = await rotatedDraft()
  const target = mode === 'original' ? source : path.join(directory, 'C.png')
  if (mode === 'overwrite') await fs.writeFile(target, await photo('white'))
  if (mode !== 'original') desktop.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target })
  const external = path.join(directory, 'external.png')
  await fs.writeFile(external, await photo('red', 40, 80))
  const method = mode === 'new' ? 'link' : 'rename'
  const publish = fs[method].bind(fs), replace = fs.rename.bind(fs)
  let published: number[] | undefined
  const write = vi.spyOn(fs, method).mockImplementation(async (from, to) => {
    await publish(from, to)
    if (to === target) {
      published = await pixels(target)
      await replace(external, target)
    }
  })
  try {
    const result = await draft.save(mode !== 'original')
    expect(published).toEqual([40, 80, 0, 0, 255])
    expect(await pixels(target)).toEqual([40, 80, 255, 0, 0])
    expect(result).toBeNull()
    expect(lastError()).toBeInstanceOf(AgentFileOutcomeUnknown)
    expect(draft.captureCopyDraft()).toEqual({ binding, operations: [rotate] })
  } finally { write.mockRestore() }
})

it('copies an edited image at native size while leaving its source untouched', async () => {
  const { directory, host } = await workspace()
  const source = path.join(directory, 'source.png'), target = path.join(directory, 'copy.png')
  await fs.writeFile(source, await sharp({ create: { width: 80, height: 40, channels: 3, background: '#ffffff' } }).png().toBuffer())
  const binding = await host.artifacts.bind(source)
  desktop.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target })
  await expect(saveFileArtifactAs({} as never, {
    kind: 'media', binding, openPaths: [source], operations: [{ type: 'image.rotate', degrees: 90 }],
  })).resolves.toMatchObject({ kind: 'media', snapshot: { binding: { path: target }, content: { width: 40, height: 80 } } })
  await expect(sharp(source).metadata()).resolves.toMatchObject({ width: 80, height: 40 })
})

it('saves a moved GLB node to a separate editable copy and supplies the missing extension', async () => {
  const { directory, host } = await workspace()
  const source = path.join(directory, '双翼.GLB'), target = path.join(directory, '移动副本')
  await fs.writeFile(source, makeGlb())
  const binding = await host.artifacts.bind(source)
  desktop.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target })
  const result = await saveFileArtifactAs({} as never, {
    kind: 'media', binding, openPaths: [source], operations: [{ type: 'glb.move', node: 1, translation: [1, 2, 0] }],
  })
  if (result?.kind !== 'media') throw new Error('expected a media copy')
  expect(result.snapshot).toMatchObject({ binding: { path: target + '.glb' }, content: { kind: 'glb', mimeType: 'model/gltf-binary' } })
  const inspectNodes = async (file: string) => {
    const bytes = await fs.readFile(file)
    return JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12))).nodes
  }
  await host.artifacts.media.save(result.snapshot.binding, [{ type: 'glb.move', node: 0, translation: [-1, 0, 1] }])
  const [original, copy] = await Promise.all([inspectNodes(source), inspectNodes(target + '.glb')])
  expect(original).toMatchObject([{ translation: [-2.5, 0, 1] }, { translation: [3, 1.25, 0] }])
  expect(copy).toMatchObject([{ translation: [-1, 0, 1] }, { translation: [1, 2, 0] }])
})
