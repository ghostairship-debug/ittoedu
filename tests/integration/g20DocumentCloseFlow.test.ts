// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { closeDocumentFlow, type DocumentClosePorts } from '../../src/main/workbench/documentCloseFlow'
import { testDocumentHosts } from '../helpers/closeTestDocuments'

const hosts = testDocumentHosts()
const directories: string[] = []
afterEach(async () => {
  await hosts.close()
  for (const directory of directories.splice(0)) await fs.rm(directory, { recursive: true, force: true })
})
async function setup() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-close-dialog-')); directories.push(directory)
  const filename = path.join(directory, '课例.md'); await fs.writeFile(filename, '原稿')
  const host = hosts.track(new DocumentHostService(path.join(directory, 'recovery'))), opened = await host.open(filename)
  const edit = async (text: string) => {
    const snapshot = await host.internalAPI.read(opened.documentId)
    return host.internalAPI.dispatch({ documentId: snapshot.documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision,
      operationId: crypto.randomUUID(), actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: text } } })
  }
  await edit('未保存的修改')
  const ports: DocumentClosePorts = {
    read: () => host.internalAPI.read(opened.documentId), hasTaskReferences: () => false,
    chooseDirty: async () => 'save', save: () => host.saveToPath(opened.documentId),
    closeIfIdle: (snapshot, discardDirty) => host.closeIdleDocument(snapshot.documentId, snapshot, discardDirty, ports.hasTaskReferences),
  }
  return { directory, filename, host, opened, edit, ports }
}

it('detaches a referenced document after one preservation and keeps idle save and cancel behavior', async () => {
  const { ports, host, opened, filename } = await setup()
  let active = true
  const preparations: Array<[string, boolean | undefined]> = []
  ports.hasTaskReferences = () => active
  ports.prepareRenderer = async (mode, finalize) => { preparations.push([mode, finalize]); return true }
  ports.chooseDirty = async () => { throw new Error('A referenced tab can detach without a save prompt') }
  expect(await closeDocumentFlow(ports)).toBe(true)
  expect(preparations).toEqual([['preserve', true]])
  expect(await host.open(filename)).toMatchObject({ documentId: opened.documentId, epoch: opened.epoch, dirty: true })
  active = false
  ports.chooseDirty = async () => 'cancel'
  expect(await closeDocumentFlow(ports)).toBe(false)
  ports.chooseDirty = async () => 'save'
  const save = ports.save; ports.save = async () => null
  expect(await closeDocumentFlow(ports)).toBe(false)
  expect(await host.internalAPI.read(opened.documentId)).toMatchObject({ dirty: true, undoDepth: 1 })
  ports.save = save
  expect(await closeDocumentFlow(ports)).toBe(true)
  expect((await host.open(filename)).model).toMatchObject({ source: '未保存的修改' })
})

it('discard is fenced to the exact revision and preserves edits made while the dialog was open', async () => {
  const { ports, host, opened, edit, filename } = await setup()
  ports.chooseDirty = async () => { await edit('确认期间新增内容'); return 'discard' }
  await expect(closeDocumentFlow(ports)).rejects.toThrow('确认关闭期间文档又有更改')
  expect(await host.internalAPI.read(opened.documentId)).toMatchObject({ dirty: true, undoDepth: 2, model: { source: '确认期间新增内容' } })
  expect(await fs.readFile(filename, 'utf8')).toBe('原稿')
  ports.chooseDirty = async () => 'discard'
  expect(await closeDocumentFlow(ports)).toBe(true)
  expect((await host.open(filename)).model).toMatchObject({ source: '原稿' })
})


it('M25 discard-only still confirms a clean canonical document and cannot accidentally save a failed local draft', async () => {
  const { ports, host, opened, filename } = await setup()
  ports.discardOnly = true
  ports.chooseDirty = async () => 'cancel'
  expect(await closeDocumentFlow(ports)).toBe(false)
  expect((await host.internalAPI.read(opened.documentId)).dirty).toBe(true)
  ports.chooseDirty = async () => 'save'
  expect(await closeDocumentFlow(ports)).toBe(false)
  expect(await fs.readFile(filename, 'utf8')).toBe('原稿')
  ports.chooseDirty = async () => 'discard'
  expect(await closeDocumentFlow(ports)).toBe(true)
  expect((await host.open(filename)).model).toMatchObject({ source: '原稿' })
})
