// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createGlxBytes, createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { createGlxProjectSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import type { DocumentEvent } from '../../src/shared/workbench/document'
import { DocumentProjection } from '../../src/renderer/documents/DocumentProjection'
import { documentHostAPI } from '../helpers/documentHostAPI'

async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-glx-start-'))
  const host = new DocumentHostService(path.join(directory, 'journal'))
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 4 })
  })
  return { directory, host, api: documentHostAPI(host) }
}

it('connects an empty workbench without creating a course; explicit New still opens one', async () => {
  const { host, api } = await fixture()
  expect(await api.list()).toEqual([])
  expect(await api.recoverable()).toEqual([])
  const created = await host.createGlx(createGlxModel({ title: 'New' }))
  expect((await api.list()).map(doc => doc.documentId)).toEqual([created.documentId])
  expect(modelToProjectData(created.model).manifest.title).toBe('New')
})

it('attaches an already opened course without creating a second document', async () => {
  const { host, api } = await fixture()
  const existing = await host.createGlx(createGlxModel({ title: 'Existing' }))
  const projection = await DocumentProjection.attach(api, existing.documentId)
  onTestFinished(() => projection.dispose())
  expect(projection.read().committed).toMatchObject({ documentId: existing.documentId, epoch: existing.epoch })
  expect(host.registry.list()).toHaveLength(1)
})

it.each([false, true])('uses the current GLX revision when a document changes before attachment (%s)', async changed => {
  const { directory, host, api } = await fixture()
  const file = path.join(directory, 'course.glx'), bytes = new Uint8Array([7, 2, 3])
  await fs.writeFile(file, await createGlxBytes(createGlxModel({ title: 'Disk title', files: { 'assets/media.bin': bytes } })))
  const receipt = await api.open(file)
  const project = createGlxProjectSession(host.registry.get(receipt.documentId), { actor: 'human' })
  async function edit(title: string) {
    const draft = project.snapshot()
    draft.manifest.title = title
    await project.commit(draft, project.revision)
  }
  // Deliver real host events captured between open and subscription installation.
  const buffered: DocumentEvent[] = []
  const unbuffer = host.subscribeEvents(event => buffered.push(event))
  try { if (changed) await edit('Updated before attaching') }
  finally { unbuffer() }
  const read = vi.spyOn(api, 'read')
  const projection = await DocumentProjection.attach({ ...api, subscribe(listener) {
    const stop = api.subscribe(listener)
    buffered.forEach(listener)
    return stop
  } }, receipt.documentId, undefined, receipt)
  onTestFinished(() => projection.dispose())
  expect(read).toHaveBeenCalledTimes(changed ? 1 : 0)
  const current = projection.read().committed!
  expect(current).toMatchObject({ documentId: receipt.documentId, dirty: changed })
  expect(modelToProjectData(current.model).manifest.title).toBe(changed ? 'Updated before attaching' : 'Disk title')
  expect(current.model.resources.assets['assets/media.bin']).toEqual(bytes)
  await edit('Writable after attaching')
  expect(modelToProjectData((await projection.drain()).model).manifest.title).toBe('Writable after attaching')
})
