// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { createGlxBytes, createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { buildToc, type ProjectData } from '../../src/core/v2/guolingProject'
import { projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyProjectEditToSession, createGlxProjectSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const block = (id: string, pageId: string) => ({ id, pageId, path: 'content.html', shared: true,
  frame: { x: 40, y: 60, w: 280, h: 140, z: 1 } })

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-disk-identity-'))
  const journal = path.join(root, 'journal'), filename = path.join(root, 'retained.glx')
  let host = new DocumentHostService(journal)
  const external = new DocumentHostService(path.join(root, 'other-editor'))
  onTestFinished(async () => {
    await closeTestDocuments(external)
    await closeTestDocuments(host)
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const model = createGlxModel({ title: 'Retained work', files: {
    'index.html': Buffer.from('<h1>Retained page</h1>'), 'content.html': Buffer.from('<p>Keep content</p>'),
  } })
  const project = modelToProjectData(model)
  // Page and block IDs are independent. Deleting a block named like its page
  // must not retarget references, drop the page or change its stable ID.
  project.canvas.blocks.push(block('content', 'start'), block('start', 'start'))
  project.canvas.cameras.push({ id: 'focus', pageId: 'start', blockId: 'content', name: '说明' })
  await fs.writeFile(filename, await createGlxBytes(projectDataToGlxModel(project, model)))
  const opened = await host.open(filename)
  const { documentId } = opened
  const current = () => host.registry.get(documentId).read()
  async function restart() {
    await host.glx(documentId).close(false)
    host = new DocumentHostService(journal)
    const restored = await host.restoreGlx(documentId)
    expect(restored.documentId).toBe(documentId)
    expect(restored.epoch).not.toBe(opened.epoch)
    expect(await host.open(filename)).toMatchObject({ documentId, epoch: restored.epoch })
    return restored
  }
  // An external editor works on its own copy. Sync the published file in
  // place because Windows can deny renaming over a second open GLX handle.
  const externalFile = path.join(root, 'other-editor.glx')
  async function changeDisk(change: (data: ProjectData) => void) {
    await fs.copyFile(filename, externalFile)
    const other = await external.open(externalFile)
    const port = createGlxProjectSession(external.registry.get(other.documentId), { actor: 'human' })
    const draft = port.snapshot()
    change(draft)
    await port.commit(draft, port.revision)
    await external.saveGlx(other.documentId)
    await external.operate({ type: 'close', documentId: other.documentId })
    await fs.writeFile(filename, await fs.readFile(externalFile))
  }
  async function reconcile() {
    const before = current()
    if (before.binding.kind !== 'file') throw new Error('Missing GLX file binding')
    const observation = await host.observeFile(documentId, before.binding.version)
    expect(observation.version).not.toBe(before.binding.version)
    if (!observation.model) throw new Error('Expected external GLX revision')
    const observed = modelToProjectData(observation.model)
    expect(observed.manifest.projectId).toBe(project.manifest.projectId)
    const adopted = await host.reconcileFile({ documentId, epoch: before.epoch, baseRevision: before.revision,
      bindingVersion: observation.bindingVersion, version: observation.version, choice: 'disk' })
    expect(adopted).toMatchObject({ documentId, epoch: before.epoch, dirty: false, undoDepth: before.undoDepth + 1 })
    const data = modelToProjectData(adopted.model)
    expect(data).toEqual(observed)
    expect(data.deck.pages[0]).toEqual(project.deck.pages[0])
    expect(data.canvas.cameras).toEqual(project.canvas.cameras)
    expect(data.files['content.html']).toBe('<p>Keep content</p>')
    return data
  }
  return { get host() { return host }, documentId, opened, current, restart, changeDisk, reconcile,
    async undo() {
      const { epoch, revision } = current()
      expect(await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision,
        actor: 'human', operationId: randomUUID(), mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
      return modelToProjectData(current().model)
    } }
}

it('restores the same bound document with a fresh epoch and retains its history across an external edit', async () => {
  const f = await fixture()
  await applyProjectEditToSession(f.host.registry.get(f.documentId), {
    operationId: 'delete-block', expectedRevision: f.opened.revision, operations: [{ op: 'block.remove', blockId: 'start' }],
  }, { actor: 'human' })
  await f.host.saveGlx(f.documentId)
  const restored = await f.restart()
  expect(restored).toMatchObject({ undoDepth: 1, dirty: false })
  const previous = modelToProjectData(restored.model)
  expect(previous.canvas.blocks).toEqual([block('content', 'start')])
  await f.changeDisk(data => { data.manifest.title = 'Externally retitled' })
  const data = await f.reconcile()
  expect(data.manifest.title).toBe('Externally retitled')
  expect(data.canvas).toEqual(previous.canvas)
  expect(f.current().undoDepth).toBe(2)
  expect(await f.undo()).toEqual(previous)
  expect(await f.undo()).toEqual(modelToProjectData(f.opened.model))
}, 30_000)

it('preserves page identities as external edits remove and add same-named blocks', async () => {
  const f = await fixture()
  await f.changeDisk(data => {
    data.manifest.title = 'Updated externally'
    data.canvas.blocks = data.canvas.blocks.filter(item => item.id !== 'start')
  })
  const removed = await f.reconcile()
  expect(removed.manifest.title).toBe('Updated externally')
  expect(removed.canvas.blocks).toEqual([block('content', 'start')])
  const newPage = { id: 'new-page', path: 'other.html', title: '新页面', width: 1280, height: 720 }
  await f.changeDisk(data => {
    data.files[newPage.path] = '<h2>第二页</h2>'
    data.deck.pages.push(newPage)
    data.deck.toc = buildToc(data.deck.pages)
    data.canvas.blocks.push(block('new-page', 'new-page'))
  })
  const added = await f.reconcile()
  expect(added.deck.pages[1]).toEqual(newPage)
  expect(added.canvas.blocks[1]).toEqual(block('new-page', 'new-page'))
  await f.changeDisk(data => { data.canvas.blocks = data.canvas.blocks.filter(item => item.id !== 'new-page') })
  const after = await f.reconcile()
  expect(after.deck).toEqual(added.deck)
  expect(after.files[newPage.path]).toBe('<h2>第二页</h2>')
  expect(after.canvas.blocks).toEqual(removed.canvas.blocks)
  expect(await f.undo()).toEqual(added)
}, 30_000)
