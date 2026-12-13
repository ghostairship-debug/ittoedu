// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { CourseV10DocumentBridge } from '../../src/renderer/documents/CourseV10DocumentBridge'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { documentHostAPI } from '../helpers/documentHostAPI'

const fixtures: { directory: string; bridge: CourseV10DocumentBridge }[] = []
afterEach(async () => {
  for (const { directory, bridge } of fixtures.splice(0)) {
    bridge.dispose()
    if (!path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Fixture outside temporary directory')
    await fs.rm(directory, { recursive: true, force: true })
  }
})

it('connects an empty workbench without creating a course; explicit New still opens one', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-empty-start-'))
  const host = new DocumentHostService(directory), bridge = new CourseV10DocumentBridge()
  fixtures.push({ directory, bridge })
  const bootstrap = vi.spyOn(host, 'bootstrapCourse')
  const api = documentHostAPI(host)
  await bridge.connect(api)
  expect(bootstrap).not.toHaveBeenCalled()
  expect(await api.list()).toEqual([])
  expect(bridge.read()).toMatchObject({ documents: [], activeDocumentId: null, project: null })
  expect(await api.recoverable()).toEqual([])
  await bridge.create()
  expect(bridge.read().documents).toHaveLength(1)
  expect(bridge.read().activeDocumentId).toBeTruthy()
  expect((await api.list())[0].model.kind).toBe('course-v10')
})

it('attaches an already opened course without creating a second document', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-existing-start-'))
  const host = new DocumentHostService(directory), bridge = new CourseV10DocumentBridge()
  fixtures.push({ directory, bridge })
  const existing = await host.bootstrapCourse()
  const bootstrap = vi.spyOn(host, 'bootstrapCourse')
  await bridge.connect(documentHostAPI(host))
  expect(bootstrap).not.toHaveBeenCalled()
  expect(bridge.read().activeDocumentId).toBe(existing.documentId)
  expect(host.registry.list()).toHaveLength(1)
})

it.each([false, true])('opens the GLX receipt and refreshes only when its session changes before attachment (%s)', async changed => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-open-snapshot-'))
  const host = new DocumentHostService(directory), bridge = new CourseV10DocumentBridge()
  fixtures.push({ directory, bridge })
  const project = createBlankCourseProjectV10('Disk title'), file = path.join(directory, 'course.glx')
  project.assets.media = { id: 'media', path: 'assets/media.bin', mimeType: 'application/octet-stream' }
  const bytes = new Uint8Array([7, 2, 3])
  await fs.writeFile(file, new CourseV10Driver().serialize({ kind: 'course-v10', project, resources: { assets: { media: bytes }, components: {} } }))
  const api = documentHostAPI(host), read = vi.fn(api.read)
  await bridge.connect({ ...api, read, open: async filename => {
    const receipt = await api.open(filename)
    if (changed && receipt.model.kind === 'course-v10') {
      const update = await api.dispatch({ documentId: receipt.documentId, epoch: receipt.epoch, baseRevision: receipt.revision,
        operationId: 'edit-while-opening', actor: 'human', mutation: { type: 'command',
          command: captureComponentOperation(receipt.model.project, [{ type: 'project.title.set', title: 'Updated before attaching' }]) } })
      expect(update.status).toBe('applied')
    }
    return receipt
  } })
  const opened = await bridge.open(file)
  expect(opened.activated).toBe(true)
  expect(read).toHaveBeenCalledTimes(changed ? 1 : 0)
  expect(bridge.read().snapshot).toMatchObject({ documentId: opened.documentId, dirty: changed,
    model: { project: { title: changed ? 'Updated before attaching' : 'Disk title' }, resources: { assets: { media: bytes } } } })
  expect(await bridge.edit([{ type: 'project.title.set', title: 'Writable after attaching' }])).toMatchObject({ status: 'applied' })
  expect(bridge.read().project?.title).toBe('Writable after attaching')
})
