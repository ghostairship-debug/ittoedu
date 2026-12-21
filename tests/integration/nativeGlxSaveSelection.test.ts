// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
const selected = vi.hoisted(() => ({ path: '', profile: '' }))
vi.mock('electron', () => ({ app: { getPath: () => selected.profile },
  dialog: { showSaveDialog: async () => ({ canceled: false, filePath: selected.path }) } }))
import { saveDocumentWithDialog } from '../../src/main/workbench/documentSaveDialog'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { createGlxModel, createBlankGlxBytes, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) {
  if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('fixture outside temp')
  await fs.rm(root, { recursive: true, force: true, maxRetries: 4 })
} })

it.each([false, true])('does not transfer overwrite approval to an existing .glx sibling (saveAs=%s)', async saveAs => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'native-glx-dialog-')); roots.push(root)
  selected.profile = path.join(root, 'profile')
  const title = async (filename: string) => modelToProjectData(await readGlxModel(filename)).manifest.title
  const target = path.join(root, 'lesson.glx'), old = path.join(root, 'lesson.h5lesson')
  await fs.writeFile(target, await createBlankGlxBytes('另一个工程'))
  await fs.writeFile(old, await createBlankGlxBytes('原旧文件'))
  const host = new DocumentHostService(path.join(root, 'journal'))
  try {
    const created = await host.createGlx(createGlxModel({ title: '新工程' }))
    const save = () => saveDocumentWithDialog({} as BrowserWindow, host, created.documentId, saveAs)
    selected.path = old
    await expect(save()).rejects.toThrow()
    expect(await title(target)).toBe('另一个工程')
    expect(await title(old)).toBe('原旧文件')
    expect(host.registry.get(created.documentId).read().binding.kind).toBe('untitled')
    selected.path = target
    expect(await save()).toMatchObject({ binding: { kind: 'file', path: target }, dirty: false })
    expect(await title(target)).toBe('新工程')
    expect(await title(old)).toBe('原旧文件')
  } finally { await closeTestDocuments(host) }
})
