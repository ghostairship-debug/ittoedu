// @vitest-environment node
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import type { BrowserWindow } from 'electron'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { exportHtmlDocument } from '../../src/main/workbench/htmlImport/exportHtmlDocument'
const dialog = vi.hoisted(() => ({ showSaveDialog: vi.fn() }))
vi.mock('electron', () => ({ dialog }))
import { writeHtmlFile, writeBinaryExportFile, writeWebPackageFile } from '../../src/main/fileDialogs'

it.each(['created', 'edited', 'cancelled'])('protects the HTML target while staging the export (%s)', async mode => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'html-export-target-'))
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }))
  const filename = path.join(root, 'page.html')
  if (mode !== 'created') await fs.writeFile(filename, 'original')
  dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: filename })
  const controller = new AbortController(), text = '<h1>export</h1>'
  const host = {
    registry: { listIdentities: () => [] },
    captureHtmlExport: async () => ({ filename: 'source.html', text,
      closure: { html: text, localReferences: [], diagnostics: [], remoteReferences: [] } }),
  } as unknown as DocumentHostService
  const write = fs.writeFile
  const staging = vi.spyOn(fs, 'writeFile').mockImplementationOnce(async (...args) => {
    await write(...args)
    if (mode === 'cancelled') controller.abort()
    else await write(filename, 'other version', { flag: mode === 'created' ? 'wx' : 'w' })
  })
  onTestFinished(() => { staging.mockRestore() })
  const result = exportHtmlDocument({} as BrowserWindow, host, { type: 'html-document', documentId: 'doc',
    epoch: 'one', revision: 1, bindingVersion: null, readerProfile: 'uncompressed' }, { signal: controller.signal, started() {} })
  if (mode === 'cancelled') await expect(result).resolves.toBeNull()
  else await expect(result).rejects.toMatchObject({ code: 'HTML_EXPORT_TARGET_EXISTS' })
  expect(await fs.readFile(filename, 'utf8')).toBe(mode === 'cancelled' ? 'original' : 'other version')
  expect(await fs.readdir(root)).toEqual(['page.html'])
})

it('retains existing export files on native cancel or failed atomic replace, cleans temporary bytes and replaces only complete output', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-export-files-'))
  try {
    const filename = path.join(directory, 'original.html'); await fs.writeFile(filename, 'original complete content')
    dialog.showSaveDialog.mockResolvedValue({ canceled: true, filePath: filename })
    expect(await writeHtmlFile({} as BrowserWindow, 'name.html', 'new')).toBeNull()
    expect(await writeBinaryExportFile({} as BrowserWindow, 'name.pptx', 'pptx', new Uint8Array([1]))).toBeNull()
    expect(await writeWebPackageFile({} as BrowserWindow, 'name.zip', new Uint8Array([0x50, 0x4b, 3, 4]))).toBeNull()
    expect(await fs.readFile(filename, 'utf8')).toBe('original complete content')
    dialog.showSaveDialog.mockResolvedValue({ canceled: false, filePath: filename })
    const rename = vi.spyOn(fs, 'rename').mockRejectedValueOnce(Object.assign(new Error('fixture locked target'), { code: 'EBUSY' }))
    await expect(writeHtmlFile({} as BrowserWindow, 'name.html', 'new complete content')).rejects.toMatchObject({ code: 'HTML_EXPORT_FAILED' })
    rename.mockRestore()
    expect(await fs.readFile(filename, 'utf8')).toBe('original complete content'); expect(await fs.readdir(directory)).toEqual(['original.html'])
    await writeHtmlFile({} as BrowserWindow, 'name.html', 'new complete content')
    expect(await fs.readFile(filename, 'utf8')).toBe('new complete content'); expect(await fs.readdir(directory)).toEqual(['original.html'])
  } finally { vi.restoreAllMocks(); if (!path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('invalid fixture'); await fs.rm(directory, { recursive: true, force: true }) }
})
