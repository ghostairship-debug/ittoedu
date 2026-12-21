// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { createXlsx } from '../../src/main/workbench/office/xlsxContent'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { applyOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { operateWorkspaceLinks, readWorkspaceSource } from '../../src/main/workbench/workspaceLinks'
import * as versions from '../../src/main/workbench/workspaceVersions'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { WorkspaceLinkInspection } from '../../src/shared/workbench/workspaceLinks'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

it('does not silently follow a project moved to a new destination during the input flush', async () => {
  const { host, read, folder, original } = await fixture()
  host.setDocumentInputPreparer(async id => {
    host.setDocumentInputPreparer(undefined)
    await host.saveGlx(id, path.join(folder, '另一份.glx'))
  })
  await expect(read()).rejects.toThrow('工程位置已改变')
  expect((await read()).version).toBe(resourceContentSha256(original))
})

vi.mock('electron', () => ({ app: {} }))

const name = '演示.glx'
const book = '原件/名单.xlsx'
const xlsx = (value: number) => createXlsx({ operation: 'create', format: 'xlsx', sheets: [{ name: '人数', rows: [[value]] }] })

async function fixture(password?: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-originals-'))
  const folder = path.join(root, 'workspace')
  await fs.mkdir(folder)
  const host = new DocumentHostService(path.join(root, 'data'))
  onTestFinished(async () => {
    vi.restoreAllMocks()
    await closeTestDocuments(host)
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const { files } = host
  const { workspaceId, rootEntryId } = await files.registerRoot(folder)
  const original = await xlsx(12)
  const draft = await host.createGlx(createGlxModel({ title: '演示', files: {
    [book]: original,
    '.guoling/bindings.json': Buffer.from(JSON.stringify({ links: [{ id: 'read', from: { path: book, field: 'A1', sheet: '人数' },
      to: { path: 'index.html', field: '总数' } }] })),
  } }), password)
  const filename = path.join(folder, name)
  await host.saveGlx(draft.documentId, filename)
  const archived = await fs.readFile(filename)
  const project = createGlxProjectSession(host.registry.get(draft.documentId), { actor: 'human' })
  const embedded = { projectId: project.snapshot().manifest.projectId, assetId: book, name: '名单.xlsx' }
  const read = (commit?: string) => readWorkspaceSource(files, workspaceId, name, undefined, embedded, commit)
  const close = () => host.operate({ type: 'close', documentId: draft.documentId, discardDirty: true })
  const choices = () => operateWorkspaceLinks(files, { type: 'workspace-links', workspaceId, request: { action: 'project-workbooks' } })
  const inspect = async (): Promise<WorkspaceLinkInspection> => {
    const list = await files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
    const entry = list.entries.find(file => file.name === name)
    if (entry?.status !== 'accessible') throw new Error('文件不可用')
    return await operateWorkspaceLinks(files, { type: 'workspace-links', workspaceId,
      request: { action: 'inspect', entryId: entry.entryId } }) as WorkspaceLinkInspection
  }
  const commit = 'a'.repeat(40)
  // Supply just the historical blob at the version-store boundary. The same
  // encrypted bytes are decoded by the production pinned-read path.
  vi.spyOn(versions, 'openWorkspaceVersion').mockImplementation(async (_files, id, selected) => {
    expect([id, selected]).toEqual([workspaceId, commit])
    return { paths: [name], read: async file => { expect(file).toBe(name); return archived } }
  })
  return { host, files, workspaceId, project, read, close, choices, inspect, original, embedded, folder, commit, filename }
}

it('uses the live workbook for reverse lookup, keeps pinned reads independent, and reads the saved project after close', async () => {
  const { files, workspaceId, project, read, close, choices, inspect, original, embedded, folder, commit } = await fixture()
  const doc = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '12' }] })
  const source = { path: name, embedded, sheet: '人数', cell: 'A1', mode: 'live' } as const
  const linked = applyOfficeFields(doc.bytes, { type: 'bind', source, value: '12', paragraphId: 'p0', start: 0,
    text: '12', adoptedVersion: resourceContentSha256(original) })
  await fs.writeFile(path.join(folder, '通知.docx'), linked.bytes)
  const current = project.snapshot(), edited = await xlsx(32)
  current.files[book] = edited
  current.bindings.workbookMoves = [{ path: book, edits: [{ type: 'insertRows', index: 1, count: 2, sheet: '人数' }] }]
  await project.commit(current, project.revision)
  expect(await choices()).toMatchObject([{ embedded, path: name }])
  expect((await read()).version).toBe(resourceContentSha256(edited))
  expect((await read()).workbookMoves).toEqual(current.bindings.workbookMoves[0].edits)
  expect((await read(commit)).version).toBe(resourceContentSha256(original))
  const snapshots = vi.spyOn(files, 'readOpenGlx')
  expect((await inspect()).references).toMatchObject([{ source: name, destination: '通知.docx', state: 'changed', embedded }])
  expect(snapshots).toHaveBeenCalledTimes(1)
  await expect(readWorkspaceSource(files, workspaceId, name, undefined, { ...embedded, projectId: 'other' })).rejects.toThrow('工程已变化')
  await close()
  expect((await read()).version).toBe(resourceContentSha256(original))
  expect((await inspect()).references[0].state).toBe('current')
}, 15000)

it('uses an unlocked session only for its current path and never for a protected archived or closed copy', async () => {
  const { host, read, choices, close, inspect, commit, filename } = await fixture('工作区授权')
  expect((await read()).name).toBe('名单.xlsx')
  await expect(read(commit)).rejects.toMatchObject({ code: 'passphrase-required' })
  await close()
  await expect(read()).rejects.toMatchObject({ code: 'passphrase-required' })
  await expect(inspect()).rejects.toMatchObject({ code: 'passphrase-required' })
  expect(await choices()).toEqual([])
  await host.open(filename, '工作区授权')
  expect((await read()).name).toBe('名单.xlsx')
})
