// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { createBlankOfficeFile } from '../../src/main/workbench/office/createBlankOfficeFile'
import { operateOfficeDocument } from '../../src/main/workbench/officeDocumentDesktopService'
import { readPptxPreview } from '../../src/main/workbench/officePreviewDesktopService'
import { lessonDesktopRequestSchema } from '../../src/shared/lessonDesktopContract'
import type { OfficeFormat } from '../../src/shared/workbench/officeFiles'

const desktop = vi.hoisted(() => ({
  showSaveDialog: vi.fn<() => Promise<{ canceled: boolean; filePath?: string }>>(),
  host: undefined as DocumentHostService | undefined,
}))
vi.mock('electron', () => ({ dialog: { showSaveDialog: desktop.showSaveDialog }, app: {}, net: {} }))
vi.mock('../../src/main/workbench/documentHost', () => ({ documentHost: () => desktop.host }))
vi.mock('../../src/main/workbench/workspaceFilesDesktopService', () => ({ assertAuthorizedWorkspacePath: (filename: string) => fs.realpath(filename) }))

let root: string, directory: string
beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'office-blank-')))
  directory = path.join(root, 'workspace')
  await fs.mkdir(directory)
  desktop.host = new DocumentHostService(path.join(root, 'owner'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  desktop.showSaveDialog.mockReset()
  await fs.rm(root, { recursive: true, force: true })
})
const create = (format: OfficeFormat, openPaths: string[] = []) => createBlankOfficeFile({} as never, {
  operation: 'create-office', directory, format, name: '草稿', openPaths,
})

it.each(['docx', 'xlsx', 'pptx'] as const)('creates one empty %s through the file owner and cold-opens it with the desktop reader', async format => {
  const child = path.join(directory, '文档')
  await fs.mkdir(child)
  const target = path.join(child, '空白.' + format)
  desktop.showSaveDialog.mockResolvedValue({ canceled: false, filePath: format === 'docx' ? target.slice(0, -5) : target })
  const receipt = await create(format)
  expect(desktop.showSaveDialog).toHaveBeenCalledWith({}, expect.objectContaining({ defaultPath: path.join(directory, '草稿.' + format) }))
  expect(receipt.createdFile).toEqual({ name: '空白.' + format, path: target, kind: 'file' })
  desktop.host = new DocumentHostService(path.join(root, 'reopen'))
  const snapshot = format === 'pptx'
    ? await readPptxPreview({ type: 'pptx-preview.open', path: target, draft: true })
    : await operateOfficeDocument({ type: 'office-document.open', path: target, draft: true })
  expect(snapshot?.inspection?.format).toBe(format)
  expect(snapshot?.bytes.slice(0, 2)).toEqual(Uint8Array.from([80, 75]))
  const content = snapshot?.inspection
  if (content?.format === 'docx') expect(content.paragraphs).toEqual([expect.objectContaining({ text: '', editable: true })])
  if (content?.format === 'xlsx') expect(content.sheets).toEqual([expect.objectContaining({ name: 'Sheet1', cells: [] })])
  if (content?.format === 'pptx') expect(content.slides).toEqual([expect.objectContaining({ shapes: [] })])
}, 45000)

it('rejects untrusted paths, mismatched extensions and open tabs, and respects cancellation', async () => {
  expect(lessonDesktopRequestSchema.safeParse({ operation: 'create-office', directory, format: 'txt', openPaths: [] }).success).toBe(false)
  const filename = path.join(directory, 'new.docx')
  desktop.showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: filename })
    .mockResolvedValueOnce({ canceled: false, filePath: filename })
    .mockResolvedValueOnce({ canceled: false, filePath: path.join(root, 'outside.docx') })
    .mockResolvedValueOnce({ canceled: false, filePath: filename })
  await expect(create('docx')).resolves.toEqual({ cancelled: true })
  await expect(create('xlsx')).rejects.toThrow('Excel')
  await expect(create('docx')).rejects.toThrow('未在所选位置写入')
  await expect(create('docx', [filename])).rejects.toThrow('未覆盖')
  expect(await fs.readdir(directory)).toEqual([])
  await expect(fs.stat(path.join(root, 'outside.docx'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('refuses an existing file even when the dialog omitted the extension', async () => {
  const target = path.join(directory, '原件.docx')
  await fs.writeFile(target, 'original')
  desktop.showSaveDialog.mockResolvedValue({ canceled: false, filePath: target.slice(0, -5) })
  await expect(create('docx')).rejects.toThrow('未覆盖')
  expect(await fs.readFile(target, 'utf8')).toBe('original')
  expect(await fs.readdir(directory)).toEqual(['原件.docx'])
}, 30000)

it.each([false, true])('does not overwrite a file created after preflight, copy fallback %s', async fallback => {
  const target = path.join(directory, '同步.docx')
  desktop.showSaveDialog.mockResolvedValue({ canceled: false, filePath: target })
  const originalLink = fs.link
  vi.spyOn(fs, 'link').mockImplementationOnce(async (temporary, destination) => {
    expect(destination).toBe(target)
    await fs.writeFile(target, 'late arrival', { flag: 'wx' })
    if (fallback) throw Object.assign(new Error('links unsupported'), { code: 'ENOTSUP' })
    return originalLink(temporary, destination)
  })
  await expect(create('docx')).rejects.toThrow('未覆盖')
  expect(await fs.readFile(target, 'utf8')).toBe('late arrival')
  expect(await fs.readdir(directory)).toEqual(['同步.docx'])
}, 30000)
